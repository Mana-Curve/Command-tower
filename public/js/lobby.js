// Lobby (open tables, start/join a table, your decks) and the pre-game room where everyone picks decks.

import { $, esc, html, toast, toastErr, artOf, copyText, plural, modal, api, shortName, askText, TOWER_SVG } from './util.js';
import { net } from './net.js';
import { store } from './store.js';
import { deckTile, openImport, openDeckView, pickDeck, identityPips } from './decks.js';
import { makeFeed } from './feed.js';

const SEATS = ['W', 'U', 'B', 'R', 'G', 'C'];
const cssUrl = (u) => (u ? `url('${esc(u)}')` : 'none'); // inside HTML attributes
const cssProp = (u) => (u ? `url("${String(u).replace(/["\\]/g, '\\$&').replace(/[\r\n]/g, '')}")` : 'none'); // for style.setProperty

export const FOOT = `<footer class="site-foot"><div class="wrap"><p>Card data and images come from Scryfall. Commander precon lists come from MTGJSON. Command Tower is unofficial Fan Content permitted under the Wizards of the Coast Fan Content Policy. Not approved or endorsed by Wizards. Portions of the materials used are property of Wizards of the Coast. ©Wizards of the Coast LLC.</p></div></footer>`;

export function header(active) {
  const el = html(`<header class="top"><a class="brand" href="/" data-link>${TOWER_SVG}<span>Command Tower</span></a><nav class="nav"><a href="/" data-link class="${active === 'lobby' ? 'on' : ''}">Tables</a><a href="/decks" data-link class="${active === 'decks' ? 'on' : ''}">Decks</a></nav><label class="me" title="Your name at the table"><span class="av"></span><input id="me-name" class="input" maxlength="24" placeholder="Your name" autocomplete="nickname" aria-label="Your name"></label></header>`);
  const input = el.querySelector('#me-name');
  const av = el.querySelector('.av');
  const initial = () => (av.textContent = (input.value.trim()[0] || '?').toUpperCase());
  input.value = store.name;
  initial();
  input.oninput = initial;
  input.onchange = () => {
    store.name = input.value.trim();
    net.call('name', store.name);
  };
  return el;
}

// ---------------- open tables ----------------
function tableCard(r) {
  const full = r.players >= r.maxPlayers;
  const seats = [];
  for (let i = 0; i < r.maxPlayers; i++) {
    const s = (r.seats || [])[i];
    if (s) {
      seats.push(`<div class="tseat" style="--seat:var(--${s.color})"><span class="av" style="background-image:${cssUrl(s.art)}">${s.art ? '' : esc((s.name[0] || '?').toUpperCase())}</span><div><b>${esc(s.name)}</b><small>${esc(s.commander ? shortName(s.commander) : 'Choosing a deck')}</small></div></div>`);
    } else seats.push('<div class="tseat open">Open seat</div>');
  }
  const firstArt = (r.seats || []).map((s) => s.art).find(Boolean);
  const status = r.inGame ? `<span class="pill live">${r.players}/${r.maxPlayers} · Playing</span>` : `<span class="pill open">${r.players}/${r.maxPlayers} · Open</span>`;
  const action = !r.inGame && !full ? `<button class="btn warm" data-join="${esc(r.id)}">Join</button>` : `<button class="btn" data-watch="${esc(r.id)}">Spectate</button>`;
  return `<article class="tcard" style="--art:${cssUrl(firstArt)}"><div class="tc-top"><span class="fmt">Commander</span>${status}</div><div class="tc-seats">${seats.join('')}</div><div class="tc-foot"><div><h3>${esc(r.name)}</h3><small>Hosted by ${esc(r.host || 'someone')}${r.spectators ? ` · ${plural(r.spectators, 'watcher')}` : ''}</small></div>${action}</div></article>`;
}

function openCreate(go, opts = {}) {
  if (!store.name) {
    $('#me-name')?.focus();
    return toastErr('Add your name at the top first so friends know who you are.');
  }
  const body = html(`<form class="form" id="create">
    <label class="field"><span>Table name</span><input class="input" name="name" maxlength="40" autofocus></label>
    <div class="two"><label class="field"><span>Seats</span><select class="input" name="seats">${[2, 3, 4, 5, 6].map((n) => `<option ${n === 4 ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
    <label class="field"><span>Starting life</span><input class="input" name="life" type="number" value="40" min="1" max="999"></label></div>
    <label class="check"><input type="checkbox" name="listed" checked> Show it in open tables</label>
  </form>`);
  body.name.value = `${store.name}’s table`;
  const foot = html('<div><button class="btn ghost" type="button">Cancel</button> <button class="btn warm" type="button">Start table</button></div>');
  const m = modal({ title: 'Start a table', body, foot });
  const submit = async () => {
    const f = body;
    const res = await net.call('room:create', { name: f.name.value.trim(), maxPlayers: +f.seats.value, startingLife: +f.life.value, listed: f.listed.checked });
    if (res.error) return toastErr(res.error);
    m.close();
    go('/t/' + res.code);
  };
  body.onsubmit = (e) => {
    e.preventDefault();
    submit();
  };
  foot.lastElementChild.onclick = submit;
  foot.firstElementChild.onclick = () => m.close();
}

async function playtest(go) {
  if (!store.name) {
    $('#me-name')?.focus();
    return toastErr('Add your name at the top first.');
  }
  const res = await net.call('room:create', { name: `${store.name}’s playtest`, maxPlayers: 1, startingLife: 40, listed: false });
  if (res.error) return toastErr(res.error);
  // sit down with your last deck already chosen, so a playtest is one click from starting
  try {
    sessionStorage.setItem('ct.autoDeck', res.code);
  } catch {}
  go('/t/' + res.code);
}

let showcaseCache = null;

export function renderLobby(root, { go }) {
  root.innerHTML = '';
  root.classList.add('site');
  root.append(header('lobby'));
  const hero = html(`<section class="hero">
    <div class="hero-arts" aria-hidden="true"></div>
    <div class="wrap hero-in">
      <span class="pill" style="font-size:13px;padding:5px 14px"><span class="dot"></span> Your private Commander table</span>
      <h1>Gather your pod<span class="l2 goldtext">Play Commander tonight</span></h1>
      <p class="sub">Start a table, send your friends the link, and play in the browser with real cards. Bring your own decks or pick any precon.</p>
      <div class="cta">
        <button class="btn warm big" data-a="create">Start a table</button>
        <button class="btn big" data-a="solo">Playtest solo</button>
        <form class="joinbox" id="joincode"><input class="input" name="code" maxlength="5" placeholder="CODE" autocapitalize="characters" aria-label="Table code"><button class="btn primary" type="submit">Join</button></form>
      </div>
      <div class="stats"></div>
    </div>
    <div class="credit"></div>
  </section>`);
  root.append(hero);
  const main = html(`<main class="wrap" style="padding-bottom:56px">
    <div class="rejoin-slot"></div>
    <div class="label-row"><h2>Open tables</h2><span class="count tcount"></span><span class="line"></span></div>
    <section class="tables"></section>
    <div class="label-row"><h2>Your decks</h2><span class="count dcount"></span><span class="line"></span><div class="acts"><button class="btn small" data-a="precon">Browse precons</button><button class="btn small primary" data-a="import">Add a deck</button></div></div>
    <section class="decks-area"></section>
  </main>`);
  root.append(main);
  root.append(html(FOOT));

  // hero art: your commanders first, then famous ones
  const arts = hero.querySelector('.hero-arts');
  const credit = hero.querySelector('.credit');
  const drawArts = (show) => {
    const mine = store
      .decks()
      .map((d) => d.commanders[0])
      .filter((c) => c && artOf(c))
      .map((c) => ({ name: c.name, art: artOf(c), artist: c.artist }));
    const own = mine.filter((c, i, a) => a.findIndex((x) => x.name === c.name) === i).slice(0, 4);
    const pick = [...own, ...shuffle((show || []).filter((c) => !own.some((o) => o.name === c.name)))].slice(0, 4);
    arts.innerHTML = [0, 1, 2, 3].map((i) => `<div style="--seat:var(--${SEATS[i]});${pick[i] ? `background-image:${cssUrl(pick[i].art)}` : ''}"></div>`).join('');
    const named = pick.filter((c) => c.artist);
    credit.textContent = named.length ? 'Art: ' + named.map((c) => `${shortName(c.name)} by ${c.artist}`).join(' · ') : '';
  };
  drawArts(showcaseCache);
  if (!showcaseCache) api('/api/showcase').then((s) => {
    showcaseCache = s;
    if (hero.isConnected) drawArts(s);
  }).catch(() => {});

  // closed the tab by accident? offer the way back
  const last = store.lastRoom;
  if (last) {
    const slot = main.querySelector('.rejoin-slot');
    slot.innerHTML = `<div class="rejoin glass"><span class="dot"></span><div><b>Still playing?</b><span class="muted">You were at ${last.name ? esc(last.name) : 'table ' + esc(last.code)}.</span></div><span style="flex:1"></span><button class="btn warm" data-a="rejoin">Back to the table</button><button class="btn ghost icon" data-a="forget" aria-label="Dismiss">✕</button></div>`;
    slot.onclick = (e) => {
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (a === 'rejoin') go('/t/' + last.code);
      if (a === 'forget') {
        store.lastRoom = null;
        slot.innerHTML = '';
      }
    };
  }

  const stats = hero.querySelector('.stats');
  const tables = main.querySelector('.tables');
  const drawTables = (rooms) => {
    const playing = rooms.reduce((n, r) => n + r.players, 0);
    stats.innerHTML = `<span>${plural(rooms.length, 'table')} open</span><span class="g"><span class="dot"></span> ${playing} ${playing === 1 ? 'player' : 'players'} seated</span>`;
    main.querySelector('.tcount').textContent = rooms.length ? plural(rooms.length, 'table') : '';
    tables.innerHTML = rooms.length
      ? rooms.map(tableCard).join('')
      : `<div class="empty" style="grid-column:1/-1"><strong>No open tables right now</strong>Start one and send your friends the link.</div>`;
  };
  drawTables(net.rooms);
  const off = net.on('rooms', drawTables);
  net.call('rooms:list').then((r) => Array.isArray(r) && drawTables(r));
  tables.onclick = (e) => {
    const j = e.target.closest('[data-join]');
    const w = e.target.closest('[data-watch]');
    if (j) go('/t/' + j.dataset.join);
    if (w) go('/t/' + w.dataset.watch + '?watch');
  };

  hero.querySelector('[data-a=create]').onclick = () => openCreate(go);
  hero.querySelector('[data-a=solo]').onclick = () => playtest(go);
  hero.querySelector('#joincode').onsubmit = (e) => {
    e.preventDefault();
    const code = e.target.code.value.trim().toUpperCase();
    if (code.length === 5) go('/t/' + code);
    else toastErr('Table codes are 5 letters and numbers.');
  };

  const area = main.querySelector('.decks-area');
  const drawDecks = () => {
    const list = store.decks();
    main.querySelector('.dcount').textContent = list.length ? plural(list.length, 'deck') : '';
    area.innerHTML = `<div class="decks-strip">${list.slice(0, 11).map((d) => deckTile(d)).join('')}<button class="deck add" data-a="import"><span class="plus">+</span>Add a deck<span class="faint" style="font-weight:500;font-size:12px">Paste a list, a link, or a precon</span></button></div>`;
  };
  drawDecks();
  area.onclick = (e) => {
    const b = e.target.closest('[data-deck]');
    if (b) openDeckView(store.deck(b.dataset.deck), { onChange: () => (drawDecks(), drawArts(showcaseCache)) });
    if (e.target.closest('[data-a=import]')) openImport({ onSaved: () => (drawDecks(), drawArts(showcaseCache)) });
  };
  main.querySelector('.label-row [data-a=import]').onclick = () => openImport({ onSaved: drawDecks });
  main.querySelector('[data-a=precon]').onclick = () => openImport({ tab: 'precon', onSaved: drawDecks });
  return () => {
    off();
    root.classList.remove('site');
  };
}

function shuffle(a) {
  a = a.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ---------------- pre-game room ----------------
export function renderRoom(root, { go }) {
  root.innerHTML = '';
  root.classList.add('site');
  root.append(header(''));
  const band = html(`<section class="room-hero"><div class="wrap"><div class="room-head"></div></div></section>`);
  root.append(band);
  const main = html(`<main class="wrap room"><div class="room-main"></div></main>`);
  const feed = makeFeed({ withToggle: false });
  main.append(feed);
  root.append(main);
  const box = main.querySelector('.room-main');
  const head = band.querySelector('.room-head');

  async function chooseDeck() {
    pickDeck({
      currentId: store.lastDeck,
      onPick: async (deck) => {
        if (!deck) return;
        store.lastDeck = deck.id;
        const res = await net.call('room:deck', deck);
        if (res.error) toastErr(res.error);
      },
    });
  }

  function draw() {
    const st = net.state;
    const focused = document.activeElement;
    if (focused && box.contains(focused) && /INPUT|SELECT/.test(focused.tagName)) {
      focused.addEventListener('blur', () => setTimeout(draw, 0), { once: true });
      return;
    }
    if (!st) {
      box.innerHTML = '<div class="muted" style="padding:40px 0"><span class="spinner"></span> Joining table…</div>';
      return;
    }
    const { room, you } = st;
    const me = room.members.find((m) => m.id === you);
    const isHost = room.hostId === you;
    const players = room.members.filter((m) => m.role === 'player');
    const watchers = room.members.filter((m) => m.role === 'spectator');
    const link = `${location.origin}/t/${room.id}`;
    const host = room.members.find((m) => m.id === room.hostId);
    const bandArt = [me, host, ...players].map((m) => m && m.deck && m.deck.commanders[0] && (m.deck.commanders[0].art || m.deck.commanders[0].img)).find(Boolean);
    band.style.setProperty('--art', cssProp(bandArt));
    const canShare = !!navigator.share && matchMedia('(pointer: coarse)').matches;
    head.innerHTML = `<div style="display:grid;gap:8px"><span class="pill" style="justify-self:start">${room.listed ? 'Listed in open tables' : 'Private table'} · ${room.startingLife} life</span><div class="title-row"><h1></h1>${isHost ? '<button class="btn ghost small" data-a="rename" title="Rename the table">Rename</button>' : ''}</div></div><span class="code" title="Table code">${esc(room.id)}</span><span style="flex:1"></span><button class="btn primary" data-a="copy">${canShare ? 'Share invite link' : 'Copy invite link'}</button><button class="btn ghost" data-a="leave">Leave table</button>`;
    head.querySelector('h1').textContent = room.name;
    document.title = `${room.name} · Command Tower`;

    const seatsHtml = [];
    for (let i = 0; i < room.maxPlayers; i++) {
      const p = players.find((m) => m.seat === i);
      const c = SEATS[i];
      if (!p) {
        seatsHtml.push(`<div class="seat open" style="--seat:var(--${c})"><div class="body" style="justify-items:center"><span class="pip hollow" style="width:22px;height:22px"></span><span class="placeholder">Open seat</span>${me && me.role === 'spectator' ? '<button class="btn small primary" data-a="sit" style="justify-self:center">Take this seat</button>' : '<span class="faint" style="font-size:13px">Waiting for a player</span>'}</div></div>`);
        continue;
      }
      const cmd = p.deck && p.deck.commanders[0];
      const art = cmd ? cmd.art || cmd.img : '';
      const mine = p.id === you;
      seatsHtml.push(`<div class="seat" style="--seat:var(--${c});--art:${cssUrl(art)}" ${cmd && cmd.artist ? `title="Art by ${esc(cmd.artist)}"` : ''}>
        <span class="bar-top"></span>
        ${art ? '' : `<div class="noart">${mine ? 'Pick a deck' : 'No deck yet'}</div>`}
        ${p.ready ? '<span class="pill open ready">Ready</span>' : ''}
        <div class="body">
          <div class="who"><span class="pip" data-c="${c}"></span><span class="pn">${esc(p.name)}</span>${p.id === room.hostId ? '<span class="crown" title="Host">♛</span>' : ''}${p.connected ? '' : '<span class="faint" style="font-weight:500;font-size:12px">away</span>'}</div>
          <div class="dk">${p.deck ? `${identityPips(cmd ? cmd.identity : [])} <span>${esc(p.deck.name)} · ${p.deck.count} cards</span>` : 'No deck chosen yet'}</div>
          ${mine ? `<div class="row"><button class="btn small ${p.deck ? '' : 'primary'}" data-a="deck">${p.deck ? 'Change deck' : 'Choose deck'}</button>${p.deck ? `<button class="btn small ${p.ready ? '' : 'primary'}" data-a="ready">${p.ready ? 'Not ready' : 'Ready'}</button>` : ''}<button class="btn small ghost" data-a="stand">Watch</button></div>` : isHost ? '<button class="btn small ghost" data-a="kick" data-pid="' + esc(p.id) + '">Remove</button>' : ''}
        </div></div>`);
    }
    let auto = null;
    try {
      auto = sessionStorage.getItem('ct.autoDeck');
    } catch {}
    if (auto === room.id) {
      try {
        sessionStorage.removeItem('ct.autoDeck');
      } catch {}
      const deck = (store.lastDeck && store.deck(store.lastDeck)) || store.decks()[0];
      if (me && me.role === 'player' && !me.deck && deck) net.call('room:deck', deck);
    }
    const allHaveDecks = players.length > 0 && players.every((p) => p.deck);
    box.innerHTML = `
      <p class="muted" style="margin:0 0 18px">Send the invite link to your friends. Everyone picks a deck, then the host starts the game.</p>
      <div class="seats">${seatsHtml.join('')}</div>
      ${watchers.length ? `<p class="muted" style="margin-top:14px">Watching: ${esc(watchers.map((m) => m.name).join(', '))}</p>` : ''}
      ${isHost
        ? `<div class="host-tools glass">
            <label class="field"><span>Seats</span><select class="input" data-s="maxPlayers">${[1, 2, 3, 4, 5, 6].map((n) => `<option ${n === room.maxPlayers ? 'selected' : ''} ${n < players.length ? 'disabled' : ''}>${n}</option>`).join('')}</select></label>
            <label class="field"><span>Starting life</span><input class="input" type="number" min="1" max="999" data-s="startingLife" value="${room.startingLife}"></label>
            <label class="check" style="min-height:42px"><input type="checkbox" data-s="listed" ${room.listed ? 'checked' : ''}> Listed in open tables</label>
            <span style="flex:1"></span>
            <button class="btn warm big" data-a="start" ${allHaveDecks ? '' : 'disabled'}>Start game</button>
          </div>
          ${!allHaveDecks ? `<p class="faint" style="margin-top:10px">The game can start once everyone seated has picked a deck${players.length === 1 ? ' (you can also play solo to test a deck)' : ''}.</p>` : ''}`
        : `<p class="muted" style="margin-top:20px">${esc(host?.name || 'The host')} will start the game.</p>`}`;

    band.onclick = box.onclick = async (e) => {
      const b = e.target.closest('[data-a]');
      if (!b) return;
      const a = b.dataset.a;
      if (a === 'copy') {
        if (navigator.share && matchMedia('(pointer: coarse)').matches) {
          try {
            return await navigator.share({ title: room.name, text: `Join my Commander table: ${room.name}`, url: link });
          } catch (err) {
            if (err && err.name === 'AbortError') return;
          }
        }
        (await copyText(link)) ? toast('Invite link copied. Send it to your friends.') : toast(link, { ms: 12000 });
      }
      if (a === 'rename') {
        const name = await askText('Rename the table', { value: room.name, label: 'Table name', max: 40 });
        if (name && name.trim()) net.call('room:settings', { name: name.trim() });
      }
      if (a === 'leave') go('/');
      if (a === 'deck') chooseDeck();
      if (a === 'ready') net.call('room:ready', !me.ready);
      if (a === 'stand') net.call('room:role', 'spectator');
      if (a === 'sit') {
        const r = await net.call('room:role', 'player');
        if (r.error) toastErr(r.error);
      }
      if (a === 'kick') net.call('room:kick', b.dataset.pid);
      if (a === 'start') {
        const r = await net.call('room:start');
        if (r.error) toastErr(r.error);
      }
    };
    box.querySelectorAll('[data-s]').forEach((inp) => {
      inp.onchange = () => {
        const k = inp.dataset.s;
        const v = inp.type === 'checkbox' ? inp.checked : inp.value;
        net.call('room:settings', { [k]: v });
      };
    });
  }
  draw();
  const offs = [net.on('state', draw)];
  return () => {
    offs.forEach((f) => f());
    feed.destroy();
    root.classList.remove('site');
  };
}
