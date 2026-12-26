// Decks: your saved decks, importing (paste or link), the precon browser, and the deck viewer.

import { $, $$, esc, html, api, modal, toast, toastErr, artOf, shortName, faceHtml, indexDeck, plural, copyText, confirmBox, askText, debounce, ico } from './util.js';
import { store, deckCount, deckIdentity } from './store.js';
import { manaCurve, manaCurveText, manaCurveCount } from './manacurve.js';

const FOOT_NOTE = `<footer class="site-foot"><div class="wrap"><p>Card data and images come from Scryfall. Commander precon lists come from MTGJSON. Command Tower is unofficial Fan Content permitted under the Wizards of the Coast Fan Content Policy. Not approved or endorsed by Wizards.</p></div></footer>`;

export function identityPips(ids) {
  if (!ids || !ids.length) return '<span class="ident"><span class="pip" data-c="C"></span></span>';
  return `<span class="ident">${ids.map((c) => `<span class="pip" data-c="${c}"></span>`).join('')}</span>`;
}

// a strip of the deck's color identity
export function identityBar(ids) {
  return `<span class="idbar">${(ids && ids.length ? ids : ['C']).map((c) => `<i data-c="${c}"></i>`).join('')}</span>`;
}

export function deckArt(deck) {
  const cmds = deck.commanders || [];
  if (cmds.length >= 2) return `<div class="art">${cmds.slice(0, 2).map((c) => `<div class="half" style="background-image:url('${esc(artOf(c))}')"></div>`).join('')}</div>`;
  const art = cmds[0] ? artOf(cmds[0]) : deck.cards && deck.cards[0] ? artOf(deck.cards[0].card) : '';
  return `<div class="art" style="background-image:url('${esc(art)}')"></div>`;
}

function sourceTag(deck) {
  if (deck.source === 'manacurve') return '<span class="tag mc">Mana Curve</span>';
  return deck.precon ? '<span class="tag">Precon</span>' : '';
}

export function deckTile(deck, { selected = false } = {}) {
  const artist = deck.commanders && deck.commanders[0] && deck.commanders[0].artist;
  return `<button class="deck ${selected ? 'sel' : ''}" data-deck="${esc(deck.id)}" ${artist ? `title="Art by ${esc(artist)}"` : ''}><div class="pic">${deckArt(deck)}<span class="shine"></span></div>${identityBar(deckIdentity(deck))}<div class="info"><div class="dn">${esc(deck.name)}</div><div class="dm">${identityPips(deckIdentity(deck))}<span>${deckCount(deck)} cards</span>${sourceTag(deck)}</div></div></button>`;
}

const GROUPS = ['Creatures', 'Planeswalkers', 'Battles', 'Instants', 'Sorceries', 'Artifacts', 'Enchantments', 'Lands', 'Other'];
function groupOf(type = '') {
  if (/\bCreature\b/.test(type)) return 'Creatures';
  if (/\bPlaneswalker\b/.test(type)) return 'Planeswalkers';
  if (/\bBattle\b/.test(type)) return 'Battles';
  if (/\bLand\b/.test(type)) return 'Lands';
  if (/\bInstant\b/.test(type)) return 'Instants';
  if (/\bSorcery\b/.test(type)) return 'Sorceries';
  if (/\bArtifact\b/.test(type)) return 'Artifacts';
  if (/\bEnchantment\b/.test(type)) return 'Enchantments';
  return 'Other';
}

export function deckListHtml(deck) {
  const groups = new Map(GROUPS.map((g) => [g, []]));
  for (const r of deck.cards || []) groups.get(groupOf(r.card.type)).push(r);
  let out = '<div class="decklist">';
  if ((deck.commanders || []).length) {
    out += `<div class="grp"><h4>Commander</h4>${deck.commanders.map((c) => `<div class="ln"><span class="q">1</span><span class="cn" data-ref="${esc(c.id)}">${esc(c.name)}</span></div>`).join('')}</div>`;
  }
  for (const [g, list] of groups) {
    if (!list.length) continue;
    // the same card in several printings (16 Plains + 16 Plains) reads as one line
    const byName = new Map();
    for (const r of list) {
      const k = r.card.name;
      if (byName.has(k)) byName.get(k).qty += r.qty;
      else byName.set(k, { ...r });
    }
    const rows = [...byName.values()];
    rows.sort((a, b) => (a.card.cmc || 0) - (b.card.cmc || 0) || a.card.name.localeCompare(b.card.name));
    out += `<div class="grp"><h4>${g} (${rows.reduce((n, r) => n + r.qty, 0)})</h4>${rows.map((r) => `<div class="ln"><span class="q">${r.qty}</span><span class="cn" data-ref="${esc(r.card.id)}">${esc(r.card.name)}</span></div>`).join('')}</div>`;
  }
  if ((deck.tokens || []).length) {
    out += `<div class="grp"><h4>Tokens this deck makes</h4>${deck.tokens.map((c) => `<div class="ln"><span class="q"></span><span class="cn" data-ref="${esc(c.id)}">${esc(c.name)}</span></div>`).join('')}</div>`;
  }
  return out + '</div>';
}

export function deckText(deck) {
  const lines = [];
  if ((deck.commanders || []).length) lines.push('Commander', ...deck.commanders.map((c) => `1 ${c.name}`), '', 'Deck');
  const merged = new Map();
  for (const r of deck.cards || []) merged.set(r.card.name, (merged.get(r.card.name) || 0) + r.qty);
  for (const [name, qty] of merged) lines.push(`${qty} ${name}`);
  return lines.join('\n');
}

// Commander picker, used when an import has no commander section.
function commanderPicker(deck, onChange) {
  const pool = [...(deck.commanders || []), ...(deck.cards || []).map((r) => r.card).filter((c) => c.canCommand)];
  const uniq = [...new Map(pool.map((c) => [c.id, c])).values()];
  const chosen = new Set((deck.commanders || []).map((c) => c.id));
  const el = html(`<div><p class="muted" style="margin:0 0 10px">${uniq.length ? 'Pick your commander. Choose two for partners or a background.' : 'No legendary creatures found in this list. You can still save it and play without a commander.'}</p><div class="cmd-pick"></div></div>`);
  const grid = el.querySelector('.cmd-pick');
  const draw = () => {
    grid.innerHTML = uniq.map((c) => `<button type="button" data-id="${esc(c.id)}" class="${chosen.has(c.id) ? 'on' : ''}"><div class="card" data-ref="${esc(c.id)}">${faceHtml(c, { small: true })}</div><span>${esc(shortName(c.name))}</span></button>`).join('');
  };
  grid.onclick = (e) => {
    const b = e.target.closest('button[data-id]');
    if (!b) return;
    const id = b.dataset.id;
    if (chosen.has(id)) chosen.delete(id);
    else {
      if (chosen.size >= 2) chosen.delete([...chosen][0]);
      chosen.add(id);
    }
    draw();
    onChange([...chosen].map((id) => uniq.find((c) => c.id === id)));
  };
  draw();
  return el;
}

function applyCommanders(deck, cmds) {
  const all = new Map();
  for (const c of deck.commanders || []) all.set(c.id, { qty: 1, card: c });
  for (const r of deck.cards || []) {
    const prev = all.get(r.card.id);
    if (prev) prev.qty += r.qty;
    else all.set(r.card.id, { ...r });
  }
  const ids = new Set(cmds.map((c) => c.id));
  const cards = [];
  for (const [id, r] of all) {
    if (ids.has(id)) {
      if (r.qty > 1) cards.push({ ...r, qty: r.qty - 1 });
    } else cards.push(r);
  }
  return { ...deck, commanders: cmds, cards };
}

// Shows a resolved deck and lets the user confirm commanders and save it.
function reviewDeck(m, deck, onSaved, replaceId) {
  indexDeck(deck);
  let working = deck;
  const body = html(`<div class="form"></div>`);
  const count = () => deckCount(working);
  const nameInput = html(`<label class="field"><span>Deck name</span><input class="input" maxlength="80"></label>`);
  const nameField = nameInput.querySelector('input');
  nameField.value = deck.name || 'Imported deck';
  let nameTouched = false;
  nameField.oninput = () => (nameTouched = true);
  body.append(nameInput);
  if (deck.notFound && deck.notFound.length) {
    const n = html(`<div class="notice"></div>`);
    n.textContent = `Couldn’t find ${plural(deck.notFound.length, 'card')}: ${deck.notFound.join(', ')}. Check the spelling, or add them later by re-importing.`;
    body.append(n);
  }
  const status = html('<div class="notice ok"></div>');
  const refreshStatus = () => {
    const n = count();
    status.className = 'notice ' + (n === 100 ? 'ok' : '');
    status.textContent = `${n} cards${working.commanders.length ? ` with ${working.commanders.map((c) => shortName(c.name)).join(' & ')} as commander` : ', no commander chosen'}.${n !== 100 ? ' Commander decks are usually 100 cards, but you can still play this.' : ''}`;
  };
  body.append(status);
  if (!deck.commanders.length || deck.commanderGuessed) {
    body.append(commanderPicker(deck, (cmds) => {
      working = applyCommanders(deck, cmds);
      if (!nameTouched && !replaceId && cmds.length) nameField.value = cmds.map((c) => shortName(c.name)).join(' & ');
      refreshStatus();
      drawList();
    }));
  }
  const list = html(`<div style="margin-top:6px"></div>`);
  body.append(list);
  const drawList = () => (list.innerHTML = deckListHtml(working));
  drawList();
  refreshStatus();
  m.body.replaceChildren(body);
  const foot = html('<div><button class="btn ghost" type="button">Back</button> <button class="btn primary" type="button">Save deck</button></div>');
  m.el.querySelector('.modal-foot')?.remove();
  const footWrap = html('<div class="modal-foot"></div>');
  footWrap.append(foot);
  m.el.append(footWrap);
  foot.firstElementChild.onclick = () => {
    footWrap.remove();
    m.reset();
  };
  foot.lastElementChild.onclick = () => {
    const saved = store.saveDeck({ ...working, id: replaceId || undefined, name: nameInput.querySelector('input').value.trim() || working.name });
    if (!saved) return;
    toast(`Saved ${saved.name}`);
    m.close();
    onSaved && onSaved(saved);
  };
}

export function openImport({ tab = 'paste', onSaved, text = '', replace = null } = {}) {
  const m = modal({ title: replace ? `Edit ${replace.name}` : 'Add a deck', size: 'wide' });
  m.reset = () => render(tab);
  function render(which) {
    tab = which;
    m.setTitle(replace ? `Edit ${replace.name}` : 'Add a deck');
    const wrap = html(replace ? `<div><div class="pane"></div></div>` : `<div><div class="tabs"><button data-t="paste">Paste a list</button><button data-t="link">From a link</button><button data-t="precon">Precons</button><button data-t="manacurve">Mana Curve</button></div><div class="pane"></div></div>`);
    $$('.tabs button', wrap).forEach((b) => {
      b.classList.toggle('on', b.dataset.t === which);
      b.onclick = () => render(b.dataset.t);
    });
    const pane = wrap.querySelector('.pane');
    m.body.replaceChildren(wrap);
    if (which === 'paste') pastePane(pane);
    else if (which === 'link') linkPane(pane);
    else if (which === 'manacurve') manaCurvePane(pane);
    else preconPane(pane);
  }
  function busy(btn, on, label) {
    btn.disabled = on;
    btn.innerHTML = on ? '<span class="spinner"></span> Finding cards…' : label;
  }
  function pastePane(pane) {
    pane.innerHTML = `<form class="form"><label class="field"><span>Decklist, one card per line. Exports from Moxfield, Archidekt, MTGO, Arena and EDHREC all work.</span><textarea class="input" spellcheck="false" placeholder="Commander&#10;1 Atraxa, Praetors' Voice&#10;&#10;Deck&#10;1 Sol Ring&#10;1 Command Tower&#10;…" autofocus></textarea></label><div class="row"><button class="btn primary" type="submit">Find cards</button><span class="muted" style="font-size:14px">Card data and images come from Scryfall.</span></div></form>`;
    const form = pane.firstElementChild;
    if (text) form.querySelector('textarea').value = text;
    form.onsubmit = async (e) => {
      e.preventDefault();
      const text = form.querySelector('textarea').value;
      if (!text.trim()) return toastErr('Paste a decklist first.');
      const btn = form.querySelector('button');
      busy(btn, true);
      try {
        const deck = await api('/api/decks/text', { text, name: replace ? replace.name : '' });
        deck.source = 'import';
        if (replace) Object.assign(deck, { source: replace.source || 'import', mcId: replace.mcId, mcSavedAt: replace.mcSavedAt, url: replace.url, precon: replace.precon });
        reviewDeck(m, deck, onSaved, replace && replace.id);
      } catch (err) {
        toastErr(err.message);
        busy(btn, false, 'Find cards');
      }
    };
  }
  function linkPane(pane) {
    pane.innerHTML = `<form class="form"><label class="field"><span>Archidekt deck link (the deck must be public)</span><input class="input" type="url" placeholder="https://archidekt.com/decks/…" autofocus></label><div class="row"><button class="btn primary" type="submit">Import</button></div><p class="faint" style="margin:0;font-size:14px">Using Moxfield? It usually blocks links from other sites. Open the deck there, choose Export → Copy as plain text, and use “Paste a list”.</p></form>`;
    const form = pane.firstElementChild;
    form.onsubmit = async (e) => {
      e.preventDefault();
      const url = form.querySelector('input').value.trim();
      if (!url) return;
      const btn = form.querySelector('button');
      busy(btn, true);
      try {
        const deck = await api('/api/decks/url', { url });
        deck.source = 'link';
        deck.url = url;
        reviewDeck(m, deck, onSaved);
      } catch (err) {
        toastErr(err.message);
        busy(btn, false, 'Import');
      }
    };
  }
  function manaCurvePane(pane) {
    const session = manaCurve.session();
    if (!session) {
      pane.innerHTML = `<form class="form mc-signin">
        <div class="mc-head"><span class="mc-logo">MC</span><div><strong>Bring decks from Mana Curve</strong><div class="muted" style="font-size:13px">Sign in with your Mana Curve account to see the decks you’ve saved there.</div></div></div>
        <label class="field"><span>Email</span><input class="input" type="email" name="email" autocomplete="email" required autofocus></label>
        <label class="field"><span>Password</span><input class="input" type="password" name="password" autocomplete="current-password" required></label>
        <div class="row"><button class="btn primary" type="submit">Sign in to Mana Curve</button></div>
        <p class="faint" style="margin:0;font-size:13px">Your password goes straight to Mana Curve’s sign-in service and is never sent to the Command Tower server. Only you can see your decks.</p>
      </form>`;
      const form = pane.firstElementChild;
      form.onsubmit = async (e) => {
        e.preventDefault();
        const btn = form.querySelector('button');
        btn.disabled = true;
        btn.innerHTML = '<span class="spinner"></span> Signing in…';
        try {
          await manaCurve.signIn(form.email.value, form.password.value);
          manaCurvePane(pane);
        } catch (err) {
          toastErr(err.message);
          btn.disabled = false;
          btn.textContent = 'Sign in to Mana Curve';
        }
      };
      return;
    }
    pane.innerHTML = `<div class="form"><div class="row" style="justify-content:space-between"><span class="muted" style="font-size:14px">Signed in to Mana Curve as <b class="mc-email"></b></span><button class="btn small ghost" data-mc="out">Sign out</button></div><input class="input" type="search" placeholder="Search your Mana Curve decks"><div class="precon-list mc-list"><div class="muted"><span class="spinner"></span> Loading your decks…</div></div></div>`;
    pane.querySelector('.mc-email').textContent = session.email;
    const input = pane.querySelector('input');
    const list = pane.querySelector('.mc-list');
    let rows = [];
    const draw = () => {
      const q = input.value.trim().toLowerCase();
      const shown = rows.filter((r) => !q || (r.title || '').toLowerCase().includes(q) || (r.data.commanderName || '').toLowerCase().includes(q));
      list.innerHTML = shown.length
        ? shown.map((r) => `<button data-mc-id="${esc(r.id)}" class="mc-row"><span class="mc-thumb" ${r.data.commanderImageUrl ? `style="background-image:url('${esc(r.data.commanderImageUrl)}')"` : ''}></span><span><b>${esc(r.title || 'Untitled deck')}</b><small>${esc(r.data.commanderName || 'No commander')} · ${manaCurveCount(r)} cards${r.data.bracket ? ` · Bracket ${esc(r.data.bracket)}` : ''}</small></span><span class="yr">${esc(new Date(r.saved_at || r.data.savedAt || Date.now()).toLocaleDateString())}</span></button>`).join('')
        : `<div class="empty">${rows.length ? 'No decks match that search.' : '<strong>No saved decks yet</strong>Save a deck in Mana Curve and it shows up here.'}</div>`;
    };
    manaCurve
      .listDecks()
      .then((r) => {
        rows = r;
        draw();
      })
      .catch((err) => {
        if (err.signedOut) return manaCurvePane(pane);
        list.innerHTML = `<div class="notice">${esc(err.message)}</div>`;
      });
    input.oninput = debounce(draw, 120);
    pane.querySelector('[data-mc=out]').onclick = () => {
      manaCurve.signOut();
      manaCurvePane(pane);
    };
    list.onclick = async (e) => {
      const b = e.target.closest('[data-mc-id]');
      if (!b) return;
      const row = rows.find((r) => r.id === b.dataset.mcId);
      if (!row) return;
      b.querySelector('small').innerHTML = '<span class="spinner"></span> Finding cards…';
      try {
        const deck = await api('/api/decks/text', { text: manaCurveText(row), name: row.title || '' });
        Object.assign(deck, { source: 'manacurve', mcId: row.id, mcSavedAt: row.saved_at || row.data.savedAt });
        const existing = store.decks().find((d) => d.source === 'manacurve' && d.mcId === row.id);
        reviewDeck(m, deck, onSaved, existing && existing.id);
      } catch (err) {
        toastErr(err.message);
        draw();
      }
    };
  }

  function preconPane(pane) {
    pane.innerHTML = `<div class="form"><input class="input" type="search" placeholder="Search precons by name or set" autofocus><div class="precon-list"><div class="muted"><span class="spinner"></span> Loading every Commander precon…</div></div></div>`;
    const input = pane.querySelector('input');
    const list = pane.querySelector('.precon-list');
    let all = [];
    const draw = () => {
      const q = input.value.trim().toLowerCase();
      const rows = all.filter((d) => !q || d.name.toLowerCase().includes(q) || (d.code || '').toLowerCase().includes(q)).slice(0, 250);
      list.innerHTML = rows.length
        ? rows.map((d) => `<button data-f="${esc(d.fileName)}"><span>${esc(d.name)}</span><span class="yr">${esc(d.code || '')} · ${esc((d.releaseDate || '').slice(0, 4))}</span></button>`).join('')
        : '<div class="muted">No precons match that search.</div>';
    };
    api('/api/precons')
      .then((d) => {
        all = d;
        draw();
      })
      .catch((err) => (list.innerHTML = `<div class="notice">${esc(err.message)}. The precon list comes from MTGJSON — try again in a minute.</div>`));
    input.oninput = debounce(draw, 120);
    list.onclick = async (e) => {
      const b = e.target.closest('button[data-f]');
      if (!b) return;
      b.innerHTML = '<span><span class="spinner"></span> Loading deck…</span>';
      try {
        const deck = await api('/api/precons/' + encodeURIComponent(b.dataset.f));
        deck.source = 'precon';
        reviewDeck(m, deck, onSaved);
      } catch (err) {
        toastErr(err.message);
        draw();
      }
    };
  }
  render(tab);
  return m;
}

function deckHero(deck) {
  const c = (deck.commanders || [])[0];
  const art = c ? artOf(c) : '';
  return `<div class="dv-hero" style="--art:${art ? `url('${esc(art)}')` : 'none'}"><div class="meta">${identityPips(deckIdentity(deck))}<span>${deckCount(deck)} cards</span>${sourceTag(deck)}${c && c.artist ? `<span>Art by ${esc(c.artist)}</span>` : ''}</div></div>`;
}

export function openDeckView(deck, { onChange } = {}) {
  indexDeck(deck);
  const body = html(`<div>${deckHero(deck)}${deckListHtml(deck)}</div>`);
  const foot = html(`<div class="row" style="width:100%"><button class="btn ghost danger" data-a="del">Delete</button><span style="flex:1"></span>${deck.source === 'manacurve' && deck.mcId ? '<button class="btn primary" data-a="mcsync">Update from Mana Curve</button>' : ''}<button class="btn" data-a="edit">Edit list</button><button class="btn" data-a="cmd">Change commander</button><button class="btn" data-a="rename">Rename</button><button class="btn" data-a="copy">Copy list</button></div>`);
  const m = modal({ title: deck.name, body, foot, size: 'wide' });
  foot.onclick = async (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'mcsync') {
      const btn = e.target.closest('[data-a]');
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner"></span> Updating…';
      try {
        const row = await manaCurve.getDeck(deck.mcId);
        const fresh = await api('/api/decks/text', { text: manaCurveText(row), name: deck.name });
        deck = store.saveDeck({ ...fresh, id: deck.id, name: deck.name, source: 'manacurve', mcId: deck.mcId, mcSavedAt: row.saved_at || row.data.savedAt });
        m.body.innerHTML = deckHero(deck) + deckListHtml(deck);
        toast(fresh.notFound && fresh.notFound.length ? `Updated. Couldn’t find: ${fresh.notFound.join(', ')}` : `Updated from Mana Curve: ${deckCount(deck)} cards`);
        onChange && onChange();
      } catch (err) {
        toastErr(err.message);
        if (err.signedOut) {
          m.close();
          openImport({ tab: 'manacurve', onSaved: onChange });
        }
      }
      btn.disabled = false;
      btn.textContent = 'Update from Mana Curve';
      return;
    }
    if (a === 'edit') {
      m.close();
      openImport({ tab: 'paste', text: deckText(deck), replace: deck, onSaved: () => onChange && onChange() });
    } else if (a === 'copy') {
      (await copyText(deckText(deck))) ? toast('Decklist copied') : toastErr('Couldn’t copy. Select the list and copy it by hand.');
    } else if (a === 'rename') {
      const name = await askText('Rename deck', { value: deck.name, label: 'Deck name', max: 80 });
      if (name) {
        deck = store.saveDeck({ ...deck, name });
        m.setTitle(deck.name);
        onChange && onChange();
      }
    } else if (a === 'del') {
      if (await confirmBox('Delete deck?', `${deck.name} will be removed from this browser.`, { ok: 'Delete', danger: true })) {
        store.deleteDeck(deck.id);
        m.close();
        onChange && onChange();
      }
    } else if (a === 'cmd') {
      let picked = deck.commanders;
      const pm = modal({ title: 'Change commander', body: commanderPicker({ ...deck, commanderGuessed: true }, (c) => (picked = c)), foot: '<button class="btn primary">Save</button>' });
      pm.foot.firstElementChild.onclick = () => {
        deck = store.saveDeck(applyCommanders(deck, picked));
        pm.close();
        m.body.innerHTML = deckHero(deck) + deckListHtml(deck);
        onChange && onChange();
      };
    }
  };
  return m;
}

// Modal used at a table to choose which deck to play.
export function pickDeck({ currentId, onPick }) {
  const body = html('<div></div>');
  const foot = html('<div class="row" style="width:100%"><button class="btn" data-a="import">Paste or link a deck</button><button class="btn" data-a="precon">Browse precons</button><button class="btn" data-a="manacurve">From Mana Curve</button></div>');
  const m = modal({ title: 'Choose a deck', body, foot, size: 'wide' });
  const draw = () => {
    const decks = store.decks();
    body.innerHTML = decks.length
      ? `<div class="decks-strip">${decks.map((d) => deckTile(d, { selected: d.id === currentId })).join('')}</div>`
      : `<div class="empty"><strong>No decks yet</strong>Paste a decklist, import a link, or grab a precon.</div>`;
  };
  draw();
  body.onclick = (e) => {
    const b = e.target.closest('[data-deck]');
    if (!b) return;
    m.close();
    onPick(store.deck(b.dataset.deck));
  };
  const added = (d) => {
    m.close();
    onPick(d);
  };
  foot.onclick = (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'import') openImport({ tab: 'paste', onSaved: added });
    if (a === 'precon') openImport({ tab: 'precon', onSaved: added });
    if (a === 'manacurve') openImport({ tab: 'manacurve', onSaved: added });
  };
  return m;
}

export function renderDecks(root, { header }) {
  root.innerHTML = '';
  root.classList.add('site');
  root.append(header('decks'));
  const main = html(`<main class="wrap" style="padding-bottom:48px"><div class="row" style="justify-content:space-between;padding:40px 0 8px"><h1>Your decks</h1><div class="row"><button class="btn" data-a="precon">Browse precons</button><button class="btn" data-a="manacurve">From Mana Curve</button><button class="btn primary" data-a="import">Add a deck</button></div></div><p class="muted" style="margin:0 0 24px">Decks are saved in this browser. Bring one to any table.</p><div class="grid"></div></main>`);
  root.append(main);
  root.append(html(FOOT_NOTE));
  const grid = main.querySelector('.grid');
  const draw = () => {
    const decks = store.decks();
    grid.innerHTML = `<div class="decks-strip">${decks.map((d) => deckTile(d)).join('')}<button class="deck add" data-add>${ico('plus')}Add a deck<span class="faint">Paste a list, a link, or a precon</span></button></div>`;
  };
  draw();
  grid.onclick = (e) => {
    const b = e.target.closest('[data-deck]');
    if (b) openDeckView(store.deck(b.dataset.deck), { onChange: draw });
    if (e.target.closest('[data-add]')) openImport({ onSaved: draw });
  };
  main.querySelector('[data-a=import]').onclick = () => openImport({ onSaved: draw });
  main.querySelector('[data-a=precon]').onclick = () => openImport({ tab: 'precon', onSaved: draw });
  main.querySelector('[data-a=manacurve]').onclick = () => openImport({ tab: 'manacurve', onSaved: draw });
  // /decks?list=<decklist> opens the importer with that list filled in (handy for a "Play in Command Tower" link)
  const params = new URLSearchParams(location.search);
  if (params.get('list')) {
    const text = params.get('list').slice(0, 30000);
    history.replaceState({}, '', '/decks');
    openImport({ tab: 'paste', text, onSaved: draw });
  }
  return () => root.classList.remove('site');
}
