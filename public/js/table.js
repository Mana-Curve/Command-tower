// The game table: battlefields, hand, zones, life and commander damage, drag and drop,
// context menus, library tools, tokens, mulligans, turns, and keyboard shortcuts.

import { $, $$, esc, html, faceHtml, cardIndex, shortName, artOf, toast, toastErr, modal, menu, closeMenu, askNumber, askText, confirmBox, topModal, api, debounce, plural, TOWER_SVG, copyText, ico } from './util.js';
import { net, nameOf, seatOf, member } from './net.js';
import { store } from './store.js';
import { makeFeed } from './feed.js';
import { moment, floatLife, embers, manaColors } from './fx.js';
import { showPreview, hidePreview, checkPreview } from './preview.js';

const PHASES = [
  ['untap', 'Untap'],
  ['upkeep', 'Upkeep'],
  ['draw', 'Draw'],
  ['main1', 'Main'],
  ['combat', 'Combat'],
  ['main2', 'Main 2'],
  ['end', 'End'],
];
const COUNTER_KINDS = ['+1/+1', '-1/-1', 'loyalty', 'charge', 'shield', 'stun', 'time', 'lore', 'oil', 'quest'];
const isTyping = () => /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '');

export function renderTable(root, { go }) {
  let st = net.state;
  let g = st.game;
  let me = st.you;
  const sel = new Set();
  const picks = new Set(); // mulligan bottom picks
  let hovered = null; // id of hovered card that I control
  let lifePending = 0;
  let lifeTimer = null;
  let BOARD = st.board;
  const boardScale = new WeakMap();
  const cleanups = [];

  const cat = () => net.catalog;
  const cardOf = (ref) => (ref ? net.catalog[ref] || cardIndex.get(ref) : null);
  const P = (pid) => g.players[pid];
  const isPlayer = () => !!g.players[me];
  const spectating = () => !isPlayer();
  const act = (a) => net.act(a);

  // ---------- skeleton ----------
  root.innerHTML = '';
  const el = html(`<div class="game" data-mat="${esc(store.settings().mat || 'art')}">
    <div class="bar">
      <a class="brand" href="/" data-link title="Back to the lobby">${TOWER_SVG}<span>Command Tower</span></a>
      <span class="tname"></span>
      <div class="turn"></div>
      <div class="tools">
        <button class="btn small" data-t="tokens" title="Create tokens or bring in a card">Tokens</button>
        <button class="btn small" data-t="dice" title="Dice, coins, random player">Dice</button>
        <button class="btn small icon" data-t="more" title="More" aria-label="More">${ico('ellipsis')}</button>
        <button class="btn small side-toggle" data-t="side">Chat</button>
      </div>
    </div>
    <div class="play">
      <div class="opps"></div>
      <div class="mine mat"><div class="boardwrap" data-drop="bf"><div class="board"><div class="lands-line"></div></div><div class="bfhint">Your battlefield</div></div></div>
      <div class="bottom">
        <div class="me-panel"></div>
        <div class="cmdzone" data-drop="command"><span class="lbl">Command</span></div>
        <div class="mulligan-wrap"><span class="dl hand-label">Hand</span><div class="hand" data-drop="hand"></div></div>
        <div class="piles">
          <div class="pile" data-drop="library" data-pile="library"><span class="lbl">Library</span></div>
          <div class="pile" data-drop="graveyard" data-pile="graveyard"><span class="lbl">Graveyard</span></div>
          <div class="pile" data-drop="exile" data-pile="exile"><span class="lbl">Exile</span></div>
        </div>
      </div>
    </div>
  </div>`);
  const feed = makeFeed();
  el.append(feed);
  document.body.dataset.mat = store.settings().mat || 'art';
  const arrowSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  arrowSvg.setAttribute('class', 'arrows');
  arrowSvg.setAttribute('aria-hidden', 'true');
  el.append(arrowSvg);
  const pickBar = html('<div class="pick-bar" role="status"><span class="pick-dot"></span><span class="pick-text"></span><button class="btn small" type="button">Cancel</button></div>');
  const hint = html('<div class="rotate-hint"><span>Turn your phone sideways for a bigger table.</span><button class="btn small" style="margin-left:auto">OK</button></div>');
  hint.querySelector('button').onclick = () => hint.classList.add('dismissed');
  el.append(hint);
  root.append(el);
  const oppsEl = $('.opps', el);
  const mineWrap = $('.mine .boardwrap', el);
  const mineBoard = $('.mine .board', el);
  const handEl = $('.hand', el);
  const cmdEl = $('.cmdzone', el);
  const mePanel = $('.me-panel', el);
  const piles = { library: $('[data-pile=library]', el), graveyard: $('[data-pile=graveyard]', el), exile: $('[data-pile=exile]', el) };

  const patch = (node, str) => {
    if (node._h !== str) {
      node._h = str;
      node.innerHTML = str;
      return true;
    }
    return false;
  };

  // ---------- card elements ----------
  function badgeHtml(counters) {
    if (!counters) return '';
    const out = [];
    for (const [k, n] of Object.entries(counters)) {
      if (k === '+1/+1') out.push(`<span class="badge plus">+${n}/+${n}</span>`);
      else if (k === '-1/-1') out.push(`<span class="badge minus">−${n}/−${n}</span>`);
      else if (k === 'loyalty') out.push(`<span class="badge loyalty">◆ ${n}</span>`);
      else out.push(`<span class="badge">${esc(k)} ${n}</span>`);
    }
    return out.length ? `<div class="badges">${out.join('')}</div>` : '';
  }

  function ptHtml(v, card) {
    if (!card || !v.counters) return '';
    const f = v.back && card.faces ? card.faces[1] : card.faces ? card.faces[0] : card;
    const plus = (v.counters['+1/+1'] || 0) - (v.counters['-1/-1'] || 0);
    if (!plus || f.power == null || isNaN(+f.power) || isNaN(+f.toughness)) return '';
    return `<span class="pt">${+f.power + plus}/${+f.toughness + plus}</span>`;
  }

  function cardInner(v, { small } = {}) {
    const card = cardOf(v.ref);
    const showFace = v.ref && !v.faceDown;
    let s = showFace ? faceHtml(card, { back: v.back, small }) : '<div class="face"></div>';
    if (v.faceDown && v.ref) s += '<span class="badge" style="position:absolute;left:3px;top:3px;font-size:9px;z-index:2">face down</span>';
    if (v.cmdr) s += '<span class="cmdr-mark"></span>';
    s += badgeHtml(v.counters);
    if (showFace) s += ptHtml(v, card);
    if (v.note) s += `<span class="note">${esc(v.note)}</span>`;
    return s;
  }

  function updateCardEl(e, v, ctx) {
    const sig = [v.ref, v.back, v.faceDown, JSON.stringify(v.counters || 0), v.note, v.cmdr, ctx.small, ctx.zone].join('|');
    if (e._sig !== sig) {
      e._sig = sig;
      e.innerHTML = cardInner(v, ctx);
      e.classList.toggle('back', !v.ref || !!v.faceDown);
    }
    if (v.ref) e.dataset.ref = v.ref;
    else delete e.dataset.ref;
    if (v.back) e.dataset.back = '1';
    else delete e.dataset.back;
    e.dataset.zone = ctx.zone;
    e.dataset.pid = ctx.pid;
    e.classList.toggle('sel', ctx.zone === 'battlefield' && ctx.pid === me && sel.has(v.id));
    e.classList.remove('pending');
  }

  // Keyed sync of card elements. Boards keep DOM order stable (z-index handles stacking) so
  // cards glide when they move; the hand reorders DOM to match the data.
  function syncList(container, views, ctx, { place, order = !place } = {}) {
    const existing = new Map();
    for (const c of container.children) if (c.classList.contains('card') && c.dataset.id) existing.set(c.dataset.id, c);
    let prev = null;
    let firstCard = container.querySelector(':scope > .card');
    views.forEach((v, i) => {
      let e = existing.get(v.id);
      const fresh = !e;
      if (fresh) {
        e = document.createElement('div');
        e.className = 'card nomove';
        e.dataset.id = v.id;
      }
      existing.delete(v.id);
      updateCardEl(e, v, ctx);
      if (place) place(e, v, i);
      if (fresh && !order) container.append(e);
      else if (order) {
        if (prev) {
          if (prev.nextElementSibling !== e) prev.after(e);
        } else if (firstCard !== e) {
          if (firstCard) container.insertBefore(e, firstCard);
          else container.append(e);
        }
        firstCard = prev ? firstCard : e;
      }
      if (fresh) {
        if (place && booted) e.classList.add('fresh');
        requestAnimationFrame(() => requestAnimationFrame(() => e.classList.remove('nomove')));
        if (place && booted) setTimeout(() => e.classList.remove('fresh'), 560);
      }
      prev = e;
    });
    for (const e of existing.values()) e.remove();
  }

  function placeOnBoard(e, v, i) {
    e.style.transform = `translate(${v.x}px, ${v.y}px)${v.tapped ? ' rotate(90deg)' : ''}`;
    e.style.zIndex = i + 2;
    e.classList.toggle('tapped', !!v.tapped);
  }

  // ---------- board fitting ----------
  // Fit a board into its box. Opponents' boards zoom in on the cards they actually have
  // (up to ~1.9×), so a sparse early-game board is still readable.
  function fit(wrap) {
    const board = wrap.querySelector('.board');
    if (!board) return;
    const w = wrap.clientWidth;
    const h = wrap.clientHeight;
    if (!w || !h) return;
    let s = Math.min(w / BOARD.W, h / BOARD.H);
    let ox = (w - BOARD.W * s) / 2;
    let oy = (h - BOARD.H * s) / 2;
    const zp = wrap.dataset.zoom;
    const cards = zp && g && g.players[zp] ? g.players[zp].zones.battlefield : null;
    if (cards && cards.length) {
      let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
      for (const c of cards) {
        x1 = Math.min(x1, c.x - 16);
        y1 = Math.min(y1, c.y - 16);
        x2 = Math.max(x2, c.x + BOARD.CH + 16);
        y2 = Math.max(y2, c.y + BOARD.CH + 16);
      }
      const sc = Math.min(w / (x2 - x1), h / (y2 - y1));
      const z = Math.min(Math.max(s, sc), s * 1.9);
      if (z > s * 1.04) {
        s = z;
        ox = w / 2 - ((x1 + x2) / 2) * s;
        oy = h / 2 - ((y1 + y2) / 2) * s;
      }
    }
    const t = `translate(${ox.toFixed(1)}px, ${oy.toFixed(1)}px) scale(${s.toFixed(4)})`;
    if (board.style.transform !== t) board.style.transform = t;
    board.style.setProperty('--inv', Math.min(1.75, Math.max(1, 0.72 / s)).toFixed(3));
    boardScale.set(wrap, s);
  }
  const ro = new ResizeObserver((entries) => {
    for (const en of entries) {
      if (en.target.classList.contains('boardwrap')) fit(en.target);
      if (en.target === handEl) sizeHand();
      if (en.target === oppsEl || en.target === playEl) queue();
    }
  });
  const playEl = $('.play', el);
  ro.observe(playEl);
  ro.observe(mineWrap);
  ro.observe(handEl);
  ro.observe(oppsEl);
  cleanups.push(() => ro.disconnect());

  // ---------- rendering ----------
  let raf = 0;
  let booted = false;
  const queue = () => {
    if (!raf) raf = requestAnimationFrame(() => {
      raf = 0;
      render();
    });
  };

  function render() {
    st = net.state;
    if (!st || !st.game) return;
    g = st.game;
    me = st.you;
    BOARD = st.board;
    el.classList.toggle('spectating', spectating());
    renderBar();
    renderOpps();
    if (!spectating()) {
      renderMine();
      renderBottom();
    }
    watchCommanders();
    renderVictory();
    if (liveArrows.size) requestAnimationFrame(layoutArrows);
    checkPreview();
  }

  // ---------- big moments ----------
  // When a commander leaves the command zone for a battlefield, everyone at the table sees it arrive.
  const inCommand = new Map(); // card id -> true while it waits in a command zone
  const showMoments = () => store.settings().moments !== false;
  function watchCommanders() {
    const landed = [];
    for (const [pid, p] of Object.entries(g.players)) {
      for (const c of p.zones.battlefield) if (c.cmdr && inCommand.has(c.id)) landed.push([pid, c]);
    }
    inCommand.clear();
    for (const p of Object.values(g.players)) for (const c of p.zones.command) if (c.cmdr) inCommand.set(c.id, true);
    if (!booted || !showMoments()) return;
    for (const [pid, c] of landed) {
      const card = cardIndex.get(c.ref);
      if (!card || c.faceDown) continue;
      moment({ big: true, art: artOf(card), kicker: pid === me ? 'You cast' : `${nameOf(pid)} casts`, title: shortName(card.name), color: seatVar(pid), colors: manaColors(card.identity), ms: 2600 });
    }
  }

  // ---------- game over ----------
  let victoryEl = null;
  let victoryDismissed = null;
  function renderVictory() {
    const key = g.winner ? g.winner + ':' + g.startedAt : null;
    if (!key || victoryDismissed === key) {
      if (victoryEl) victoryEl.remove();
      victoryEl = null;
      return;
    }
    const isHost = st.room.hostId === me;
    const mins = Math.max(1, Math.round((Date.now() - g.startedAt) / 60000));
    const won = g.winner === me;
    const art = artFor(g.winner);
    const sig = [key, isHost].join('|');
    if (victoryEl && victoryEl._sig === sig) return;
    if (victoryEl) victoryEl.remove();
    victoryEl = html(`<div class="victory" role="dialog" aria-label="Game over"><div class="vic-card" style="--seat:${seatVar(g.winner)};--art:${cssUrl(art)}">
      <div class="vic-art"></div>
      <div class="vic-body">
        <div class="vic-crown" aria-hidden="true"></div>
        <h2>${won ? 'You win' : esc(nameOf(g.winner)) + ' wins'}</h2>
        <p>${plural(g.round, 'round')} · ${mins} ${mins === 1 ? 'minute' : 'minutes'}</p>
        <div class="vic-acts">${isHost ? '<button class="btn warm big" data-v="rematch">Rematch</button><button class="btn big" data-v="end">Back to the table</button>' : `<span class="muted">${esc(nameOf(st.room.hostId))} can start a rematch.</span>`}<button class="btn ghost" data-v="close">Look at the board</button></div>
      </div></div></div>`);
    victoryEl._sig = sig;
    victoryEl.onclick = async (e) => {
      const v = e.target.closest('[data-v]')?.dataset.v;
      if (v === 'close') {
        victoryDismissed = key;
        return renderVictory();
      }
      if (v === 'rematch' || v === 'end') {
        e.target.disabled = true;
        const r = await net.call(v === 'rematch' ? 'room:rematch' : 'room:end');
        if (r.error) toastErr(r.error);
      }
    };
    el.append(victoryEl);
    const winner = member(g.winner);
    const lead = winner && winner.deck && winner.deck.commanders[0];
    const sky = document.createElement('canvas');
    victoryEl.prepend(sky);
    embers(sky, { colors: [...manaColors(lead && lead.identity), '#ffe9b0'], drift: 70 });
    embers(victoryEl.insertBefore(document.createElement('canvas'), sky), { colors: ['#e2b857', '#ffe9b0'], burst: 160 });
  }

  function seatVar(pid) {
    return `var(--${seatOf(pid)})`;
  }
  // a player's commander art: their playmat and avatar
  function artFor(pid) {
    const m = member(pid);
    const c = m && m.deck && m.deck.commanders[0];
    return c ? c.art || c.img || '' : '';
  }
  const cssUrl = (u) => (u ? `url('${esc(u)}')` : 'none'); // inside HTML attributes
  const cssProp = (u) => (u ? `url("${String(u).replace(/["\\]/g, '\\$&').replace(/[\r\n]/g, '')}")` : 'none'); // for style.setProperty
  function avatar(pid) {
    const art = artFor(pid);
    return `<span class="av" style="--seat:${seatVar(pid)};background-image:${cssUrl(art)}">${art ? '' : esc((nameOf(pid)[0] || '?').toUpperCase())}</span>`;
  }
  // brief red/green pulse when a life total changes
  const lastLife = {};
  function flashLife(container, pid, life) {
    const prev = lastLife[pid];
    lastLife[pid] = life;
    if (prev == null || prev === life) return;
    const n = container.querySelector('.life');
    if (!n) return;
    n.classList.remove('up', 'down');
    void n.offsetWidth;
    n.classList.add(life < prev ? 'down' : 'up');
    floatLife(pid, n, life - prev);
  }

  function renderBar() {
    $('.tname', el).textContent = st.room.name;
    const active = g.active;
    const mine = active === me;
    const phaseHtml = `<div class="phases">${PHASES.map(([k, label]) => `<button data-phase="${k}" class="${g.phase === k ? 'on' : ''}" ${mine ? '' : 'disabled'}>${label}</button>`).join('')}</div>`;
    const away = activeAway();
    const skip = !mine && away && isPlayer() ? '<button class="btn small" data-t="pass" title="They left the table. Anyone can end their turn.">Skip their turn</button>' : '';
    patch($('.turn', el), `<span class="who ${mine ? 'is-me' : ''}">${avatar(active)}${mine ? 'Your turn' : esc(nameOf(active)) + '’s turn'}${away ? '<span class="rnd">away</span>' : `<span class="rnd">Round ${g.round}</span>`}</span>${phaseHtml}${mine ? '<button class="btn small warm" data-t="pass">End turn</button>' : skip}`);
    if (lastActive && lastActive !== active && active === me && !g.winner) {
      if (showMoments()) moment({ art: artFor(me), kicker: `Round ${g.round}`, title: 'Your turn', color: seatVar(me), ms: 1700 });
      chime();
    }
    lastActive = active;
    updateTitle();
  }
  let lastActive = null;
  function activeAway() {
    const m = member(g.active);
    return !!m && m.connected === false;
  }

  // ---------- your-turn chime, tab title, unread chat ----------
  let audio = null;
  const wakeAudio = () => {
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      if (audio.state === 'suspended') audio.resume();
    } catch {}
  };
  el.addEventListener('pointerdown', wakeAudio, { once: true, capture: true });
  addEventListener('keydown', wakeAudio, { once: true });
  function chime() {
    if (store.settings().sound === false || !audio) return;
    try {
      const t0 = audio.currentTime + 0.02;
      [[659.25, 0], [880, 0.13], [1318.5, 0.26]].forEach(([f, d]) => {
        const o = audio.createOscillator();
        const v = audio.createGain();
        o.type = 'sine';
        o.frequency.value = f;
        v.gain.setValueAtTime(0.0001, t0 + d);
        v.gain.exponentialRampToValueAtTime(0.12, t0 + d + 0.02);
        v.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.9);
        o.connect(v).connect(audio.destination);
        o.start(t0 + d);
        o.stop(t0 + d + 1);
      });
    } catch {}
  }
  const baseTitle = 'Command Tower';
  let unread = 0;
  function sideClosed() {
    const t = $('.side-toggle', el);
    return t && getComputedStyle(t).display !== 'none' && !el.classList.contains('side-open');
  }
  function updateTitle() {
    if (!g) return;
    const parts = [];
    if (unread) parts.push(`(${unread})`);
    if (g.active === me && document.hidden && !g.winner) parts.push('Your turn ·');
    document.title = [...parts, st.room.name, '·', baseTitle].join(' ');
    const t = $('.side-toggle', el);
    if (t) t.innerHTML = unread && sideClosed() ? `Chat <span class="unread">${unread > 9 ? '9+' : unread}</span>` : 'Chat';
  }
  const onVisible = () => {
    if (!document.hidden && !sideClosed()) unread = 0;
    updateTitle();
  };
  document.addEventListener('visibilitychange', onVisible);
  cleanups.push(() => {
    document.removeEventListener('visibilitychange', onVisible);
    document.title = baseTitle;
  });
  cleanups.push(net.on('feed', ({ reset, entries }) => {
    if (reset) return;
    for (const e of entries) {
      if (e.kind === 'chat' && e.who !== me && (document.hidden || sideClosed())) unread++;
      // dice, coins and random picks pop up for everyone, even with the log hidden
      if (e.dice) {
        let pi = 0;
        const text = String(e.msg || '').replace(/%p/g, () => nameOf((e.pids || [])[pi++]));
        toast(`${e.who === me ? 'You' : nameOf(e.who)} ${text}`, { ms: 5000 });
      }
    }
    updateTitle();
  }));

  function lifeOf(pid) {
    return P(pid).life + (pid === me ? lifePending : 0);
  }

  function cmdDmgChips(pid) {
    const p = P(pid);
    return Object.entries(p.cmdDmg || {})
      .map(([key, n]) => {
        const [src, ref] = key.split(':');
        const c = cardOf(ref);
        return `<span class="cd ${n >= 21 ? 'lethal' : ''}" title="${esc(c ? c.name : 'Commander')} (${esc(nameOf(src))})" data-ref="${esc(ref)}"><span class="pip" data-c="${seatOf(src)}"></span>${n}</span>`;
      })
      .join('');
  }

  function statusMarks(pid) {
    let s = '';
    if (g.monarch === pid) s += '<span class="token-mark" title="The monarch">Monarch</span>';
    if (g.initiative === pid) s += '<span class="token-mark" title="Has the initiative">Initiative</span>';
    return s;
  }

  function counterStats(p) {
    let s = '';
    if (p.poison) s += `<span class="stat" title="Poison counters">${ico('skull')} <b>${p.poison}</b></span>`;
    for (const [k, n] of Object.entries(p.counters || {})) s += `<span class="stat">${esc(k)} <b>${n}</b></span>`;
    return s;
  }

  function oppOrder() {
    const order = g.order;
    if (spectating()) return order;
    const i = order.indexOf(me);
    return [...order.slice(i + 1), ...order.slice(0, i)];
  }

  // Split the play area between opponents and you so opponents' cards come out as large as possible
  // without starving your own battlefield. Short screens (phones on their side) get slim opponent strips.
  const shortScreen = matchMedia('(max-height: 560px)');
  function layoutRows(n) {
    const play = $('.play', el);
    const compact = shortScreen.matches && !spectating() && n > 0;
    el.classList.toggle('compact-opps', compact);
    if (spectating()) {
      play.style.gridTemplateRows = 'minmax(0, 1fr)';
      oppsEl.style.gridTemplateColumns = `repeat(${bestCols(n)}, minmax(0, 1fr))`;
      return;
    }
    if (n === 0) {
      play.style.gridTemplateRows = '0 minmax(0, 1fr) var(--bottom-h, 176px)';
      return;
    }
    if (compact) {
      oppsEl.style.gridTemplateColumns = `repeat(${Math.min(n, 3)}, minmax(0, 1fr))`;
      play.style.gridTemplateRows = 'auto minmax(0, 1fr) var(--bottom-h, 108px)';
      return;
    }
    const bottomH = parseFloat(getComputedStyle(el).getPropertyValue('--bottom-h')) || 176;
    const H = play.clientHeight - 16 - 16 - bottomH;
    const W = play.clientWidth - 16;
    if (H <= 0 || W <= 0) return;
    const any = oppsEl.querySelector('.opp');
    const chrome = any ? (any.querySelector('.ph')?.offsetHeight || 40) + (any.querySelector('.pf')?.offsetHeight || 34) : 76;
    const cap = n <= 2 ? 0.5 : 0.56;
    let best = { s: 0, cols: n, rows: 1 };
    for (let cols = 1; cols <= n; cols++) {
      const rows = Math.ceil(n / cols);
      const sW = ((W - (cols - 1) * 8) / cols) / BOARD.W;
      const sH = ((cap * H - (rows - 1) * 8) / rows - chrome) / BOARD.H;
      const sc = Math.min(sW, sH);
      if (sc > best.s + 0.002) best = { s: sc, cols, rows };
    }
    const need = best.rows * (best.s * BOARD.H + chrome) + (best.rows - 1) * 8;
    const share = Math.max(0.28, Math.min(cap, need / H));
    oppsEl.style.gridTemplateColumns = `repeat(${best.cols}, minmax(0, 1fr))`;
    play.style.gridTemplateRows = `minmax(0, ${Math.round(share * 1000)}fr) minmax(0, ${Math.round((1 - share) * 1000)}fr) var(--bottom-h, 176px)`;
  }

  function renderOpps() {
    const list = oppOrder();
    const n = list.length;
    layoutRows(n);
    const existing = new Map([...oppsEl.children].map((c) => [c.dataset.pid, c]));
    list.forEach((pid) => {
      let o = existing.get(pid);
      if (!o) {
        o = html(`<section class="opp mat" data-pid="${esc(pid)}"><div class="ph" data-player="${esc(pid)}"></div><div class="boardwrap" data-drop="bf" data-pid="${esc(pid)}" data-zoom="${esc(pid)}"><div class="board"></div></div><div class="pf"></div></section>`);
        ro.observe(o.querySelector('.boardwrap'));
        requestAnimationFrame(() => fit(o.querySelector('.boardwrap')));
      }
      existing.delete(pid);
      const idx = list.indexOf(pid);
      if (oppsEl.children[idx] !== o) oppsEl.insertBefore(o, oppsEl.children[idx] || null);
      const p = P(pid);
      const m = member(pid) || {};
      o.style.setProperty('--seat', seatVar(pid));
      o.style.setProperty('--mat-img', cssProp(artFor(pid)));
      o.classList.toggle('active', g.active === pid);
      o.classList.toggle('out', !!p.conceded);
      const life = lifeOf(pid);
      patch(o.querySelector('.ph'), `${avatar(pid)}<span class="nm"><span class="pn">${esc(m.name || 'Player')}</span>${pid === st.room.hostId ? `<span class="crown" title="Host">${ico('crown')}</span>` : ''}${m.connected === false ? '<span class="off">away</span>' : ''}${p.conceded ? '<span class="off">conceded</span>' : ''}</span><span class="life ${life <= 10 ? 'low' : ''}" title="Life">${life}</span>${statusMarks(pid)}${counterStats(p)}${cmdDmgChips(pid)}<span style="flex:1"></span><button class="btn small ghost icon" data-expand="${esc(pid)}" title="Look at this battlefield up close" aria-label="Expand">${ico('maximize-2')}</button>`);
      flashLife(o.querySelector('.ph'), pid, life);
      const z = p.zones;
      const backs = Math.min(z.hand.length, 10);
      const revealedHand = z.hand.some((c) => c.ref);
      const cz = z.command.map((c) => `<div class="card" data-ref="${esc(c.ref || '')}">${c.ref ? faceHtml(cardOf(c.ref), { small: true }) : '<div class="face"></div>'}</div>${c.ref && p.tax[c.ref] ? `<span class="tax">+${p.tax[c.ref] * 2}</span>` : ''}`).join('');
      patch(o.querySelector('.pf'), `<span class="zchip ${revealedHand ? 'click' : ''}" ${revealedHand ? `data-view="hand" data-vp="${esc(pid)}"` : ''} title="Hand"><span class="opp-hand">${Array.from({ length: backs }, () => '<span class="card back"><span class="face"></span></span>').join('')}</span><span class="zs">Hand</span><b class="hn">${z.hand.length}</b>${revealedHand ? ' shown' : ''}</span><span class="zchip" title="Library"><span class="zl">Library</span><span class="zs">Lib</span> <b>${z.library}</b></span>${z.libraryTop ? `<span class="zchip" data-ref="${esc(z.libraryTop.ref)}">Top: <b>${esc(shortName(cardOf(z.libraryTop.ref)?.name))}</b></span>` : ''}<span class="zchip click" data-view="graveyard" data-vp="${esc(pid)}" title="Graveyard"><span class="zl">Graveyard</span><span class="zs">GY</span> <b>${z.graveyard.length}</b></span><span class="zchip click" data-view="exile" data-vp="${esc(pid)}" title="Exile"><span class="zl">Exile</span><span class="zs">Ex</span> <b>${z.exile.length}</b></span><span class="cz">${cz}</span>`);
      syncList(o.querySelector('.board'), z.battlefield, { zone: 'battlefield', pid, small: true }, { place: placeOnBoard });
      fit(o.querySelector('.boardwrap'));
    });
    for (const o of existing.values()) o.remove();
  }

  // pick the column count that shows opponents' cards the largest
  function bestCols(n) {
    if (n <= 1) return 1;
    const W = oppsEl.clientWidth || innerWidth;
    const H = oppsEl.clientHeight || innerHeight * 0.4;
    let best = 1;
    let bestS = 0;
    for (let cols = 1; cols <= n; cols++) {
      const rows = Math.ceil(n / cols);
      const cw = W / cols - 8;
      const ch = H / rows - 70; // header and footer of each panel
      const s = Math.min(cw / BOARD.W, ch / BOARD.H);
      if (s > bestS + 0.001) {
        bestS = s;
        best = cols;
      }
    }
    return best;
  }

  function renderMine() {
    const p = P(me);
    const mineEl = $('.mine', el);
    mineEl.style.setProperty('--seat', seatVar(me));
    mineEl.style.setProperty('--mat-img', cssProp(artFor(me)));
    mineEl.classList.toggle('active', g.active === me);
    const bf = p.zones.battlefield;
    for (const id of [...sel]) if (!bf.some((c) => c.id === id)) sel.delete(id);
    syncList(mineBoard, bf, { zone: 'battlefield', pid: me }, { place: placeOnBoard });
    $('.bfhint', el).hidden = bf.length > 0;
    if (!boardScale.has(mineWrap)) fit(mineWrap);
  }

  function sizeHand() {
    const n = handEl.querySelectorAll('.card').length;
    const h = Math.max(60, Math.min(168, handEl.clientHeight - 24));
    const w = Math.round(h * 0.716);
    const avail = handEl.clientWidth - 24;
    let ov = 6;
    if (n > 1 && n * w + (n - 1) * 6 > avail) ov = Math.max(-w * 0.78, (avail - n * w) / (n - 1));
    handEl.style.setProperty('--hw', w + 'px');
    handEl.style.setProperty('--hh', Math.round(h) + 'px');
    handEl.style.setProperty('--ov', ov.toFixed(1) + 'px');
  }

  function renderBottom() {
    const p = P(me);
    const z = p.zones;
    mePanel.dataset.player = me;
    mePanel.style.setProperty('--seat', seatVar(me));
    mePanel.style.setProperty('--mat-img', cssProp(artFor(me)));
    const life = lifeOf(me);
    patch(mePanel, `<div class="nm">${avatar(me)}${esc(nameOf(me))}${statusMarks(me)}</div>
      <div class="lifebox"><button class="btn" data-life="-1" title="Lose 1 life (Shift: 5)" aria-label="Lose life">−</button><span class="life ${life <= 10 ? 'low' : ''}" data-t="setlife" title="Click to set your life">${life}</span><button class="btn" data-life="1" title="Gain 1 life (Shift: 5)" aria-label="Gain life">+</button></div>
      <div class="mini"><button class="btn" data-t="poison" title="Poison counters">${ico('skull')} ${p.poison}</button><button class="btn" data-t="cmddmg" title="Commander damage you’ve taken">Cmdr dmg${Object.values(p.cmdDmg || {}).length ? ' ' + Math.max(...Object.values(p.cmdDmg)) : ''}</button><button class="btn" data-t="pcounters" title="Energy, experience, monarch…">More</button></div>
      ${counterStats({ counters: p.counters }) ? `<div class="mini">${counterStats({ counters: p.counters })}</div>` : ''}`);
    flashLife(mePanel, me, P(me).life);
    $('.hand-label', el).textContent = `Hand · ${z.hand.length}`;

    // command zone
    const cmds = z.command;
    const czHtml = '<span class="lbl">Command</span>';
    patch(cmdEl, czHtml + cmds.map((c) => `<div class="slot" data-slot="${esc(c.id)}"><div class="card-holder"></div>${c.ref ? `<div class="tax" title="Commander tax"><button data-tax="-1" data-ref="${esc(c.ref)}" aria-label="Lower tax">−</button>{${(p.tax[c.ref] || 0) * 2}}<button data-tax="1" data-ref="${esc(c.ref)}" aria-label="Raise tax">+</button></div>` : ''}</div>`).join('') + (cmds.length ? '' : '<div class="slot faint" style="font-size:12px;padding:16px 4px 0">Empty</div>'));
    cmds.forEach((c) => {
      const holder = cmdEl.querySelector(`[data-slot="${CSS.escape(c.id)}"] .card-holder`);
      if (!holder) return;
      let e = holder.querySelector('.card');
      if (!e) {
        e = document.createElement('div');
        e.className = 'card';
        e.dataset.id = c.id;
        e.style.width = '60px';
        e.style.height = '84px';
        holder.append(e);
      }
      updateCardEl(e, c, { zone: 'command', pid: me, small: true });
    });

    // hand
    syncList(handEl, z.hand, { zone: 'hand', pid: me });
    handEl.querySelectorAll('.card').forEach((e) => e.classList.toggle('pick', picks.has(e.dataset.id)));
    let empty = handEl.querySelector('.hand-empty');
    if (!z.hand.length && !empty) handEl.append(html('<span class="hand-empty">Your hand is empty</span>'));
    if (z.hand.length && empty) empty.remove();
    sizeHand();

    // mulligan banner
    const wrap = $('.mulligan-wrap', el);
    let banner = wrap.querySelector('.banner');
    const mull = p.mull;
    if (mull.state === 'done') banner && banner.remove();
    else {
      if (!banner) {
        banner = html('<div class="banner"></div>');
        wrap.append(banner);
      }
      if (mull.state === 'deciding') {
        const free = g.order.length > 2;
        patch(banner, `<div><div class="t">Opening hand</div><div class="s">${mull.count ? plural(mull.count, 'mulligan') + ' taken' : free ? 'Your first mulligan is free' : 'London mulligan'}</div></div><button class="btn small" data-t="mulligan">Mulligan</button><button class="btn small primary" data-t="keep">Keep ${z.hand.length}</button>`);
      } else {
        patch(banner, `<div><div class="t">Put ${plural(mull.need, 'card')} on the bottom</div><div class="s">Click cards in your hand to choose · ${picks.size} of ${mull.need}</div></div><button class="btn small primary" data-t="bottom" ${picks.size === mull.need ? '' : 'disabled'}>Put on bottom</button>`);
      }
    }

    // piles
    const lib = z.library;
    const top = z.libraryTop;
    patch(piles.library, `<span class="lbl">Library</span><div class="stackcard">${lib ? top ? `<div class="card" data-ref="${esc(top.ref)}" style="width:60px;height:84px">${faceHtml(cardOf(top.ref), { small: true })}</div>` : '<div class="card back" data-libtop style="width:60px;height:84px"><div class="face"></div></div>' : '<div class="empty-slot" style="width:60px;height:84px">Empty</div>'}</div><span class="count">${lib}</span>`);
    for (const name of ['graveyard', 'exile']) {
      const list = z[name];
      const t = list[list.length - 1];
      patch(piles[name], `<span class="lbl">${name === 'graveyard' ? 'Graveyard' : 'Exile'}</span><div class="stackcard">${t ? `<div class="card ${t.ref ? '' : 'back'}" data-id="${esc(t.id)}" data-zone="${name}" data-pid="${esc(me)}" ${t.ref ? `data-ref="${esc(t.ref)}"` : ''} style="width:60px;height:84px">${t.ref ? faceHtml(cardOf(t.ref), { small: true }) : '<div class="face"></div>'}</div>` : '<div class="empty-slot" style="width:60px;height:84px">Empty</div>'}</div><span class="count">${list.length}</span>`);
    }
  }

  // ---------- helpers for actions ----------
  function myCard(id) {
    const p = P(me);
    if (!p) return null;
    for (const zone of ['battlefield', 'hand', 'graveyard', 'exile', 'command']) {
      const c = p.zones[zone].find((x) => x.id === id);
      if (c) return { ...c, zone };
    }
    return null;
  }
  function targets(id) {
    // a click on a selected battlefield card acts on the whole selection
    if (sel.has(id) && sel.size > 1) return [...sel];
    return [id];
  }
  function moveTo(ids, to, extra = {}) {
    ids.forEach((id) => {
      const e = el.querySelector(`.card[data-id="${CSS.escape(id)}"]`);
      if (e && (to !== 'battlefield' || !mineBoard.contains(e))) e.classList.add('pending');
    });
    ids.forEach((id) => sel.delete(id));
    return act({ type: 'move', ids, to, ...extra }).then((res) => {
      if (res.error) $$('.pending', el).forEach((x) => x.classList.remove('pending'));
      return res;
    });
  }
  function otherPlayers() {
    return g.order.filter((p) => p !== me);
  }
  function cardName(id) {
    const c = myCard(id);
    const card = c && cardOf(c.ref);
    return card ? shortName(card.name) : 'card';
  }

  // ---------- menus ----------
  function counterMenu(ids) {
    const items = COUNTER_KINDS.map((k) => ({ label: `${k === 'loyalty' ? 'Loyalty' : k[0].toUpperCase() + k.slice(1)} counter`, action: () => act({ type: 'counter', ids, kind: k, delta: 1 }) }));
    items.push({
      label: 'Other counter…',
      action: async () => {
        const kind = await askText('Add a counter', { label: 'Counter name', max: 18, placeholder: 'e.g. bounty' });
        if (kind) act({ type: 'counter', ids, kind: kind.toLowerCase(), delta: 1 });
      },
    });
    items.push({
      label: 'Add several…',
      action: async () => {
        const n = await askNumber('How many +1/+1 counters?', { value: 2, min: 1, max: 99 });
        if (n) act({ type: 'counter', ids, kind: '+1/+1', delta: n });
      },
    });
    const c = myCard(ids[0]);
    const existing = Object.keys((c && c.counters) || {});
    if (existing.length) {
      items.push('-', { header: 'Remove one' });
      for (const k of existing) items.push({ label: `${k} counter`, action: () => act({ type: 'counter', ids, kind: k, delta: -1 }) });
    }
    return items;
  }

  function moveMenu(ids, fromZone) {
    const items = [];
    if (fromZone !== 'hand') items.push({ label: 'Hand', kbd: 'H', action: () => moveTo(ids, 'hand') });
    if (fromZone !== 'battlefield') items.push({ label: 'Battlefield', action: () => moveTo(ids, 'battlefield') });
    if (fromZone !== 'battlefield') items.push({ label: 'Battlefield face down', action: () => moveTo(ids, 'battlefield', { faceDown: true }) });
    items.push({ label: 'Top of library', action: () => moveTo(ids, 'library') });
    items.push({ label: 'Bottom of library', action: () => moveTo(ids, 'library', { pos: 'bottom' }) });
    items.push({ label: 'Shuffle into library', action: async () => {
      await moveTo(ids, 'library');
      act({ type: 'shuffle' });
    } });
    if (fromZone !== 'graveyard') items.push({ label: 'Graveyard', kbd: 'G', action: () => moveTo(ids, 'graveyard') });
    if (fromZone !== 'exile') items.push({ label: 'Exile', kbd: 'X', action: () => moveTo(ids, 'exile') });
    items.push({ label: 'Exile face down', action: () => moveTo(ids, 'exile', { faceDown: true }) });
    if (fromZone !== 'command') items.push({ label: 'Command zone', action: () => moveTo(ids, 'command') });
    return items;
  }

  function revealMenu(ids) {
    return [{ label: 'Everyone', action: () => act({ type: 'reveal', ids, to: 'all' }) }, ...otherPlayers().map((pid) => ({ label: nameOf(pid), action: () => act({ type: 'reveal', ids, to: pid }) }))];
  }

  function cardMenu(id, x, y) {
    const c = myCard(id);
    if (!c) return;
    const card = cardOf(c.ref);
    const ids = c.zone === 'battlefield' ? targets(id) : [id];
    const many = ids.length > 1 ? ` (${ids.length})` : '';
    const items = [];
    if (card) items.push({ header: shortName(card.name) + many });
    if (c.zone === 'battlefield') {
      items.push({ label: c.tapped ? 'Untap' : 'Tap', kbd: 'T', action: () => act({ type: 'tap', ids }) });
      items.push({ label: c.faceDown ? 'Turn face up' : 'Turn face down', kbd: 'F', action: () => act({ type: 'flip', ids }) });
      if (card && card.faces) items.push({ label: 'Transform', action: () => act({ type: 'transform', ids }) });
      items.push({ label: 'Counters', sub: counterMenu(ids) });
      items.push({ label: 'Point at…', kbd: 'A', action: () => startPoint(ids) });
      items.push({ label: 'Attach to…', action: () => startAttach(ids) });
      if (ids.some((x) => myCard(x)?.att)) items.push({ label: 'Unattach', action: () => act({ type: 'detach', ids }) });
      items.push({ label: c.note ? 'Edit note…' : 'Add note…', action: async () => {
        const text = await askText('Note on this card', { value: c.note || '', label: 'Shown on the card for everyone (e.g. “chosen: red”, “attacking Sam”)', max: 40 });
        if (text != null) act({ type: 'note', ids, text });
      } });
      items.push({ label: 'Create token copy', kbd: 'C', action: () => act({ type: 'clone', ids }) });
      if (otherPlayers().length) items.push({ label: 'Give control to', sub: otherPlayers().map((pid) => ({ label: nameOf(pid), action: () => act({ type: 'giveControl', ids, pid }) })) });
      items.push('-', { label: 'Move to', sub: moveMenu(ids, 'battlefield') });
      if (c.cmdr) items.push({ label: 'Return to command zone', action: () => moveTo(ids, 'command') });
    } else if (c.zone === 'hand') {
      items.push({ label: 'Play', kbd: 'double-click', action: () => moveTo(ids, 'battlefield') });
      if (card && card.faces) items.push({ label: 'Play back face', action: async () => {
        await act({ type: 'transform', ids });
        moveTo(ids, 'battlefield');
      } });
      items.push({ label: 'Play face down', action: () => moveTo(ids, 'battlefield', { faceDown: true }) });
      items.push({ label: 'Discard', action: () => moveTo(ids, 'graveyard') });
      items.push({ label: 'Point at a target…', kbd: 'A', action: () => startPoint([]) });
      items.push({ label: 'Reveal to', sub: revealMenu(ids) });
      items.push('-', { label: 'Move to', sub: moveMenu(ids, 'hand') });
    } else if (c.zone === 'command') {
      items.push({ label: 'Cast', kbd: 'double-click', action: () => moveTo(ids, 'battlefield') });
      items.push({ label: 'Commander tax +2', action: () => act({ type: 'tax', ref: c.ref, delta: 1 }) });
      items.push({ label: 'Commander tax −2', action: () => act({ type: 'tax', ref: c.ref, delta: -1 }) });
      items.push('-', { label: 'Move to', sub: moveMenu(ids, 'command') });
    } else {
      items.push({ label: 'Move to', sub: moveMenu(ids, c.zone) });
      if (c.zone === 'exile' && c.faceDown) items.push({ label: 'Turn face up', action: () => act({ type: 'flip', ids }) });
      items.push({ label: 'Create token copy', action: () => act({ type: 'clone', ids }) });
    }
    menu(x, y, items);
  }

  function libraryMenu(x, y) {
    const p = P(me);
    menu(x, y, [
      { header: `Library · ${p.zones.library} cards` },
      { label: 'Draw a card', kbd: 'D', action: () => act({ type: 'draw', n: 1 }) },
      { label: 'Draw several…', action: async () => {
        const n = await askNumber('Draw cards', { value: 2, min: 1, max: 30 });
        if (n) act({ type: 'draw', n });
      } },
      { label: 'Shuffle', kbd: 'S', action: () => act({ type: 'shuffle' }) },
      '-',
      { label: 'Look at the top…', action: async () => {
        const n = await askNumber('Look at the top cards (scry, surveil…)', { value: 3, min: 1, max: 60 });
        if (n) act({ type: 'peek', n });
      } },
      { label: 'Search library', action: () => act({ type: 'peek', n: 'all' }) },
      { label: 'Reveal the top card', action: () => act({ type: 'revealTopOnce' }) },
      { label: p.topRevealed ? 'Stop revealing the top card' : 'Play with the top card revealed', action: () => act({ type: 'revealTop' }) },
      '-',
      { label: 'Mill…', action: async () => {
        const n = await askNumber('Mill cards', { value: 1, min: 1, max: 100 });
        if (n) act({ type: 'mill', n });
      } },
      { label: 'Exile from the top…', action: async () => {
        const n = await askNumber('Exile cards from the top', { value: 1, min: 1, max: 100 });
        if (n) act({ type: 'mill', n, to: 'exile' });
      } },
      { label: 'Exile the top card face down', action: () => act({ type: 'mill', n: 1, to: 'exile', faceDown: true }) },
    ]);
  }

  function pileMenu(zone, x, y) {
    const list = P(me).zones[zone];
    const ids = list.map((c) => c.id);
    menu(x, y, [
      { header: `${zone === 'graveyard' ? 'Graveyard' : 'Exile'} · ${list.length} cards` },
      { label: 'View all', action: () => openZone(me, zone) },
      { label: zone === 'graveyard' ? 'Exile the whole graveyard' : 'Put all into graveyard', disabled: !ids.length, action: () => moveTo(ids, zone === 'graveyard' ? 'exile' : 'graveyard') },
      { label: 'Shuffle all into library', disabled: !ids.length, action: async () => {
        await moveTo(ids, 'library');
        act({ type: 'shuffle' });
      } },
    ]);
  }

  function moreMenu(x, y) {
    const items = [];
    if (isPlayer()) {
      const hr = P(me).handReveal;
      items.push({ label: 'Untap everything', kbd: 'U', action: () => act({ type: 'untapAll' }) });
      items.push({ label: 'Shuffle library', kbd: 'S', action: () => act({ type: 'shuffle' }) });
      items.push({ label: hr ? 'Hide my hand again' : 'Show my hand to', sub: hr ? undefined : [{ label: 'Everyone', action: () => act({ type: 'handReveal', to: 'all' }) }, ...otherPlayers().map((pid) => ({ label: nameOf(pid), action: () => act({ type: 'handReveal', to: pid }) }))], action: hr ? () => act({ type: 'handReveal', to: null }) : undefined });
      items.push('-');
    }
    if (isPlayer()) items.push({ label: 'Create tokens…', action: openTokens });
    items.push({ label: 'Dice and coins', action: () => diceMenu(x, y) });
    items.push({ label: 'Copy invite link', action: async () => ((await copyText(`${location.origin}/t/${st.room.id}`)) ? toast('Invite link copied') : toast(`${location.origin}/t/${st.room.id}`)) });
    items.push({ label: 'Settings and shortcuts', action: openSettings });
    if ((st.room.hostId === me || activeAway()) && g.active !== me && isPlayer()) items.push({ label: `End ${nameOf(g.active)}’s turn`, action: () => act({ type: 'passTurn' }) });
    if (isPlayer() && !P(me).conceded) items.push({ label: 'Concede', action: async () => (await confirmBox('Concede?', 'Your board stays visible but you’ll be skipped in turn order.', { ok: 'Concede', danger: true })) && act({ type: 'concede' }) });
    if (st.room.hostId === me) items.push({ label: 'End the game for everyone', action: async () => {
      if (await confirmBox('End the game?', 'Everyone goes back to the table to pick decks for the next game.', { ok: 'End game', danger: true })) {
        const r = await net.call('room:end');
        if (r.error) toastErr(r.error);
      }
    } });
    items.push('-', { label: 'Leave the table', action: () => go('/') });
    menu(x, y, items);
  }

  function diceMenu(x, y) {
    menu(x, y, [
      { label: 'Flip a coin', action: () => act({ type: 'dice', sides: 2 }) },
      { label: 'Roll a d6', action: () => act({ type: 'dice', sides: 6 }) },
      { label: 'Roll 2d6', action: () => act({ type: 'dice', sides: 6, count: 2 }) },
      { label: 'Roll a d20', action: () => act({ type: 'dice', sides: 20 }) },
      { label: 'Roll other…', sub: [4, 8, 10, 12, 100].map((s) => ({ label: `d${s}`, action: () => act({ type: 'dice', sides: s }) })) },
      '-',
      { label: 'Pick a random player', disabled: spectating(), action: () => act({ type: 'randomPlayer' }) },
    ]);
  }

  function playerCounterMenu(x, y) {
    const p = P(me);
    const ctr = (k) => ({ label: `${k[0].toUpperCase() + k.slice(1)} (${p.counters[k] || 0})`, sub: [{ label: '+1', action: () => act({ type: 'pcounter', kind: k, delta: 1 }) }, { label: '−1', action: () => act({ type: 'pcounter', kind: k, delta: -1 }) }] });
    menu(x, y, [
      ctr('energy'),
      ctr('experience'),
      ctr('rad'),
      ctr('tickets'),
      '-',
      { label: g.monarch === me ? 'Stop being the monarch' : 'Become the monarch', action: () => act({ type: 'monarch', kind: 'monarch', pid: g.monarch === me ? null : me }) },
      { label: g.initiative === me ? 'Drop the initiative' : 'Take the initiative', action: () => act({ type: 'monarch', kind: 'initiative', pid: g.initiative === me ? null : me }) },
    ]);
  }

  // ---------- modals ----------
  function openZone(pid, zone) {
    const own = pid === me;
    const body = html('<div class="zone-grid"></div>');
    const titleFor = () => `${own ? 'Your' : nameOf(pid) + '’s'} ${zone} (${(P(pid).zones[zone] || []).length})`;
    const m = modal({ title: titleFor(), body, size: 'wide' });
    const draw = () => {
      if (!net.state || !net.state.game) return m.close();
      const list = [...(P(pid).zones[zone] || [])].reverse();
      m.setTitle(titleFor());
      body.innerHTML = list.length
        ? list.map((c) => `<div class="zc"><div class="card ${c.ref ? '' : 'back'}" data-id="${esc(c.id)}" ${c.ref ? `data-ref="${esc(c.ref)}"` : ''}>${c.ref ? faceHtml(cardOf(c.ref)) : '<div class="face"></div>'}</div>${own ? `<div class="acts"><button data-mv="hand">Hand</button><button data-mv="battlefield">Battlefield</button><button data-mv="menu">More…</button></div>` : ''}</div>`).join('')
        : '<div class="empty">Nothing here.</div>';
    };
    draw();
    const off = net.on('state', draw);
    const close = m.close;
    m.close = () => {
      off();
      close();
    };
    body.onclick = (e) => {
      if (!own) return;
      const b = e.target.closest('[data-mv]');
      const cardEl = e.target.closest('.zc')?.querySelector('.card');
      if (!b || !cardEl) return;
      const id = cardEl.dataset.id;
      if (b.dataset.mv === 'menu') {
        const r = b.getBoundingClientRect();
        menu(r.left, r.bottom, [...moveMenu([id], zone), { label: 'Create token copy', action: () => act({ type: 'clone', ids: [id] }) }]);
      } else moveTo([id], b.dataset.mv);
    };
  }

  let peekModal = null;
  function openPeek({ mode, cards }) {
    peekModal && peekModal.close();
    let list = cards.slice();
    const search = mode === 'search';
    const body = html(`<div>${search ? '<input class="input" type="search" placeholder="Filter by name or type" style="margin-bottom:14px">' : '<p class="muted" style="margin:0 0 14px">The first card is the top of your library. Reorder with the arrows, send cards away, then put the rest back.</p>'}<div class="zone-grid peek-grid"></div></div>`);
    const grid = body.querySelector('.zone-grid');
    const filter = body.querySelector('input');
    const foot = html(search
      ? '<div><button class="btn" data-f="close">Close without shuffling</button> <button class="btn primary" data-f="shuffle">Shuffle and close</button></div>'
      : '<div><button class="btn" data-f="bottom">Put the rest on the bottom</button> <button class="btn primary" data-f="top">Put the rest back on top</button></div>');
    const m = modal({ title: search ? 'Search your library' : `Top ${plural(cards.length, 'card')} of your library`, body, foot, size: search || cards.length > 6 ? 'full' : 'wide', dismissable: false });
    peekModal = m;
    // closing with the close button counts as "put the rest back on top" for a look, and "close without shuffling" for a search
    const close = m.close;
    m.close = () => {
      peekModal = null;
      close();
    };
    const draw = () => {
      const q = filter ? filter.value.trim().toLowerCase() : '';
      const rows = list.map((c, i) => ({ c, i })).filter(({ c }) => {
        if (!q) return true;
        const card = cardOf(c.ref);
        return card && (card.name.toLowerCase().includes(q) || (card.type || '').toLowerCase().includes(q));
      });
      grid.innerHTML = rows.length
        ? rows.map(({ c, i }) => `<div class="zc" data-id="${esc(c.id)}">${search ? '' : `<div class="pos"><button data-a="left" ${i === 0 ? 'disabled' : ''} aria-label="Move up">${ico('chevron-left')}</button><span>${i === 0 ? 'Top' : '#' + (i + 1)}</span><button data-a="right" ${i === list.length - 1 ? 'disabled' : ''} aria-label="Move down">${ico('chevron-right')}</button></div>`}<div class="card" data-ref="${esc(c.ref)}">${faceHtml(cardOf(c.ref))}</div><div class="acts"><button data-a="hand">Hand</button><button data-a="battlefield">Play</button>${search ? '' : '<button data-a="bottom" title="Bottom of library">Bottom</button>'}<button data-a="menu" aria-label="More">${ico('ellipsis')}</button></div></div>`).join('')
        : `<div class="empty">${list.length ? 'No cards match.' : 'No cards left to look at.'}</div>`;
    };
    draw();
    if (filter) filter.oninput = debounce(draw, 100);
    const take = (id) => {
      list = list.filter((c) => c.id !== id);
      draw();
    };
    grid.onclick = (e) => {
      const b = e.target.closest('[data-a]');
      const row = e.target.closest('.zc');
      if (!b || !row) return;
      const id = row.dataset.id;
      const i = list.findIndex((c) => c.id === id);
      const a = b.dataset.a;
      if (a === 'left' || a === 'right') {
        const j = a === 'left' ? i - 1 : i + 1;
        [list[i], list[j]] = [list[j], list[i]];
        return draw();
      }
      if (a === 'hand' || a === 'battlefield') {
        moveTo([id], a);
        return take(id);
      }
      if (a === 'bottom') {
        act({ type: 'libraryOrder', ids: [id], pos: 'bottom', quiet: true });
        return take(id);
      }
      const r = b.getBoundingClientRect();
      menu(r.left, r.bottom, [
        { label: 'Graveyard', action: () => (moveTo([id], 'graveyard'), take(id)) },
        { label: 'Exile', action: () => (moveTo([id], 'exile'), take(id)) },
        { label: 'Exile face down', action: () => (moveTo([id], 'exile', { faceDown: true }), take(id)) },
        { label: 'Battlefield face down', action: () => (moveTo([id], 'battlefield', { faceDown: true }), take(id)) },
        { label: 'Bottom of library', action: () => (act({ type: 'libraryOrder', ids: [id], pos: 'bottom', quiet: true }), take(id)) },
        '-',
        { label: 'Reveal to everyone', action: () => act({ type: 'reveal', ids: [id], to: 'all' }) },
      ]);
    };
    foot.onclick = async (e) => {
      const f = e.target.closest('[data-f]')?.dataset.f;
      if (!f) return;
      if (f === 'shuffle') await act({ type: 'shuffle' });
      if ((f === 'top' || f === 'bottom') && list.length) await act({ type: 'libraryOrder', ids: list.map((c) => c.id), pos: f });
      m.close();
    };
  }

  function openCmdDamage() {
    const body = html('<div></div>');
    const m = modal({ title: 'Commander damage you’ve taken', body });
    const draw = () => {
      if (!net.state || !net.state.game) return m.close();
      const p = P(me);
      const rows = [];
      for (const pid of otherPlayers()) {
        const mem = member(pid);
        const cmds = (P(pid).zones.command.concat(P(pid).zones.battlefield, P(pid).zones.graveyard, P(pid).zones.exile)).filter((c) => c.cmdr && c.ref);
        const refs = [...new Set([...cmds.map((c) => c.ref), ...((mem && mem.deck && mem.deck.commanders) || []).map((c) => c.id)])];
        for (const ref of refs) rows.push({ pid, ref });
      }
      body.innerHTML = rows.length
        ? `<div class="cd-list">${rows.map(({ pid, ref }) => {
            const c = cardOf(ref);
            const key = `${pid}:${ref}`;
            const n = p.cmdDmg[key] || 0;
            return `<div class="cd-row"><div class="thumb" style="background-image:url('${esc(artOf(c))}')" data-ref="${esc(ref)}"></div><div><div style="font-weight:700">${esc(c ? shortName(c.name) : 'Commander')}</div><div class="muted" style="font-size:13px"><span class="pip" data-c="${seatOf(pid)}" style="width:9px;height:9px"></span> ${esc(nameOf(pid))}${n >= 21 ? ' · <b style="color:var(--danger)">lethal</b>' : ''}</div></div><div class="row"><button class="btn small icon" data-k="${esc(key)}" data-d="-1">−</button><span class="val">${n}</span><button class="btn small icon" data-k="${esc(key)}" data-d="1">+</button></div></div>`;
          }).join('')}</div><label class="check" style="margin-top:16px"><input type="checkbox" checked data-adjust> Also change my life total</label>`
        : '<div class="empty">No opposing commanders.</div>';
    };
    draw();
    const off = net.on('state', draw);
    const close = m.close;
    m.close = () => {
      off();
      close();
    };
    body.onclick = (e) => {
      const b = e.target.closest('[data-k]');
      if (!b) return;
      const adjust = body.querySelector('[data-adjust]');
      act({ type: 'cmdDmg', source: b.dataset.k, delta: +b.dataset.d * (e.shiftKey ? 5 : 1), adjustLife: adjust ? adjust.checked : true });
    };
  }

  function openTokens() {
    const body = html(`<div>
      <div class="tabs"><button data-t="game" class="on">In this game</button><button data-t="search">Search tokens</button><button data-t="custom">Make your own</button><button data-t="card">Any card</button></div>
      <div class="row" style="margin-bottom:6px"><label class="field" style="width:110px"><span>How many</span><input class="input" type="number" min="1" max="30" value="1" data-count></label><label class="check" style="margin-top:22px"><input type="checkbox" data-tapped> Enters tapped</label></div>
      <div class="pane"></div></div>`);
    const m = modal({ title: 'Create tokens', body, size: 'wide' });
    const pane = body.querySelector('.pane');
    const count = () => Math.max(1, Math.min(30, parseInt(body.querySelector('[data-count]').value, 10) || 1));
    const tapped = () => body.querySelector('[data-tapped]').checked;
    const grid = (cards, label = 'Create') => `<div class="tok-grid">${cards.map((c) => `<button data-ref="${esc(c.id)}" data-tok="${esc(c.id)}" title="${label} ${esc(c.name)}"><div class="card">${faceHtml(c)}</div><span>${esc(shortName(c.name))}</span></button>`).join('')}</div>`;
    const searchUI = (tokens) => {
      pane.innerHTML = `<form class="row" style="margin-top:10px"><input class="input" type="search" placeholder="${tokens ? 'e.g. Treasure, Zombie, 1/1 Soldier' : 'Any card name'}" style="flex:1" autofocus><button class="btn" type="submit">Search</button></form><div class="res"></div>`;
      const form = pane.querySelector('form');
      const res = pane.querySelector('.res');
      form.onsubmit = async (e) => {
        e.preventDefault();
        const q = form.querySelector('input').value.trim();
        if (!q) return;
        res.innerHTML = '<p class="muted"><span class="spinner"></span> Searching Scryfall…</p>';
        try {
          const { cards } = await api('/api/search?' + new URLSearchParams({ q, tokens: tokens ? '1' : '0' }));
          cards.forEach((c) => cardIndex.set(c.id, c));
          res.innerHTML = cards.length ? (tokens ? grid(cards) : `<p class="muted" style="margin:10px 0 0">Click a card to put it into your hand. Hold Shift to put it onto the battlefield.</p>${grid(cards, 'Add')}`) : '<p class="muted">Nothing found. Try a different name.</p>';
          res.dataset.mode = tokens ? 'token' : 'card';
        } catch (err) {
          res.innerHTML = `<div class="notice">${esc(err.message)}</div>`;
        }
      };
      setTimeout(() => form.querySelector('input').focus(), 30);
    };
    const tab = (t) => {
      $$('.tabs button', body).forEach((b) => b.classList.toggle('on', b.dataset.t === t));
      if (t === 'game') {
        const toks = Object.values(cat()).filter((c) => c.token);
        pane.innerHTML = toks.length ? grid(toks) : '<div class="empty" style="margin-top:12px"><strong>No tokens yet</strong>Tokens your deck makes show up here. Search for any token in the next tab.</div>';
        pane.dataset.mode = 'token';
      } else if (t === 'search') searchUI(true);
      else if (t === 'card') searchUI(false);
      else {
        pane.innerHTML = `<form class="form" style="margin-top:10px"><div class="two" style="display:grid;grid-template-columns:2fr 1fr;gap:12px"><label class="field"><span>Name</span><input class="input" name="name" placeholder="Goblin" maxlength="40" required></label><label class="field"><span>Power/toughness</span><input class="input" name="pt" placeholder="1/1" maxlength="9"></label></div><label class="field"><span>Type and abilities (optional)</span><input class="input" name="type" placeholder="Token Creature — Goblin" maxlength="60"></label><div class="row">${['W', 'U', 'B', 'R', 'G'].map((c) => `<label class="check"><input type="checkbox" name="c" value="${c}"><span class="pip" data-c="${c}"></span></label>`).join('')}</div><div><button class="btn primary" type="submit">Create</button></div></form>`;
        pane.querySelector('form').onsubmit = (e) => {
          e.preventDefault();
          const f = e.target;
          const colors = [...f.querySelectorAll('[name=c]:checked')].map((x) => x.value);
          act({ type: 'token', custom: { name: f.name.value, pt: f.pt.value, type: f.type.value, colors }, count: count(), tapped: tapped() });
          m.close();
        };
      }
    };
    body.querySelector('.tabs').onclick = (e) => {
      const b = e.target.closest('[data-t]');
      if (b) tab(b.dataset.t);
    };
    pane.onclick = (e) => {
      const b = e.target.closest('[data-tok]');
      if (!b) return;
      const mode = b.closest('.res')?.dataset.mode || 'token';
      if (mode === 'card') act({ type: 'addCard', ref: b.dataset.tok, to: e.shiftKey ? 'battlefield' : 'hand' });
      else act({ type: 'token', ref: b.dataset.tok, count: count(), tapped: tapped() });
      m.close();
    };
    tab('game');
  }

  function openSettings() {
    const s = store.settings();
    const prefs = (isPlayer() && P(me).prefs) || { autoUntap: true, autoDraw: true };
    const body = html(`<div class="form">
      ${isPlayer() ? `<label class="check"><input type="checkbox" data-p="autoUntap" ${prefs.autoUntap ? 'checked' : ''}> Untap my permanents when my turn starts</label>
      <label class="check"><input type="checkbox" data-p="autoDraw" ${prefs.autoDraw ? 'checked' : ''}> Draw a card when my turn starts</label>` : ''}
      <label class="check"><input type="checkbox" data-sound ${s.sound === false ? '' : 'checked'}> Play a chime when it’s my turn</label>
      <label class="check"><input type="checkbox" data-moments ${s.moments === false ? '' : 'checked'}> Show big moments when a commander is cast or my turn starts</label>
      <label class="field" style="max-width:260px"><span>Playmats</span><select class="input" data-mat>${[['art', 'Commander art'], ['felt', 'Green felt'], ['plain', 'Plain dark']].map(([v, l]) => `<option value="${v}" ${(s.mat || 'art') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="field" style="max-width:220px"><span>Card preview size</span><select class="input" data-s="previewSize">${[[240, 'Small'], [300, 'Medium'], [380, 'Large'], [460, 'Huge']].map(([v, l]) => `<option value="${v}" ${s.previewSize == v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <h3 style="margin-top:8px">Mouse and keyboard</h3>
      <div class="kbd-list">
        <kbd>Click</kbd><span>Tap or untap a card on your battlefield</span>
        <kbd>Drag</kbd><span>Move cards anywhere — battlefield, hand, library, graveyard, exile, command zone, or an opponent’s board to give control</span>
        <kbd>Drag empty space</kbd><span>Select several cards, then drag or tap them together</span>
        <kbd>Shift + click</kbd><span>Add a card to the selection</span>
        <kbd>Double-click</kbd><span>Play a card from your hand or cast your commander</span>
        <kbd>Right-click</kbd><span>Card and zone menus (tap or long-press on touch screens)</span>
        <kbd>A</kbd><span>Point the card under the mouse (or your selection) at a card or player — during combat, pointing at a player declares an attack</span>
        <kbd>Attach to…</kbd><span>From a card’s menu: Auras and Equipment sit behind their creature and move with it</span>
        <kbd>D</kbd><span>Draw a card</span><kbd>U</kbd><span>Untap everything</span><kbd>S</kbd><span>Shuffle your library</span><kbd>E</kbd><span>End your turn</span>
        <kbd>T F C</kbd><span>Tap, flip face down, or copy the card under the mouse</span>
        <kbd>+ −</kbd><span>Add or remove a +1/+1 counter</span>
        <kbd>G X H</kbd><span>Send the card under the mouse to graveyard, exile, or hand</span>
        <kbd>Enter</kbd><span>Jump to chat</span><kbd>Esc</kbd><span>Cancel pointing, clear selection, close menus</span>
      </div></div>`);
    modal({ title: 'Settings and shortcuts', body, size: 'wide' });
    body.querySelectorAll('[data-p]').forEach((i) => (i.onchange = () => act({ type: 'prefs', [i.dataset.p]: i.checked })));
    body.querySelectorAll('[data-s]').forEach((i) => (i.onchange = () => store.setSetting(i.dataset.s, +i.value || i.value)));
    body.querySelector('[data-moments]').onchange = (e) => store.setSetting('moments', e.target.checked);
    body.querySelector('[data-sound]').onchange = (e) => {
      store.setSetting('sound', e.target.checked);
      if (e.target.checked) {
        wakeAudio();
        chime();
      }
    };
    body.querySelector('[data-mat]').onchange = (e) => {
      store.setSetting('mat', e.target.value);
      el.dataset.mat = document.body.dataset.mat = e.target.value;
    };
  }

  function openBigBoard(pid) {
    const body = html(`<div class="big-board mat" style="--seat:${seatVar(pid)};--mat-img:${cssUrl(artFor(pid))}"><div class="boardwrap" data-zoom="${esc(pid)}" style="position:absolute;inset:0"><div class="board"></div></div></div>`);
    const m = modal({ title: `${nameOf(pid)}’s battlefield`, body, size: 'full' });
    body.style.height = '100%';
    m.body.style.display = 'flex';
    const wrap = body.querySelector('.boardwrap');
    const draw = () => {
      if (!net.state || !net.state.game || !P(pid)) return m.close();
      syncList(wrap.querySelector('.board'), P(pid).zones.battlefield, { zone: 'battlefield', pid }, { place: placeOnBoard });
      fit(wrap);
      let hint = body.querySelector('.bfhint');
      if (!P(pid).zones.battlefield.length && !hint) body.append(html('<div class="bfhint" style="position:absolute;inset:0;display:grid;place-items:center;color:var(--ink3);font-family:var(--sans);font-size:20px">Nothing on the battlefield yet</div>'));
      if (P(pid).zones.battlefield.length && hint) hint.remove();
    };
    const bro = new ResizeObserver(() => fit(wrap));
    bro.observe(wrap);
    requestAnimationFrame(draw);
    const off = net.on('state', draw);
    const close = m.close;
    m.close = () => {
      off();
      bro.disconnect();
      close();
    };
  }

  function showReveal({ from, refs }) {
    const body = html(`<div class="reveal-row">${refs.map((r) => `<div class="card" data-ref="${esc(r)}">${faceHtml(cardOf(r))}</div>`).join('')}</div>`);
    modal({ title: `${nameOf(from)} revealed ${plural(refs.length, 'card')}`, body, size: refs.length > 2 ? 'wide' : '' });
  }

  // ---------- life ----------
  function changeLife(d) {
    lifePending += d;
    queue();
    clearTimeout(lifeTimer);
    lifeTimer = setTimeout(async () => {
      const delta = lifePending;
      if (!delta) return;
      const res = await act({ type: 'life', delta });
      lifePending -= delta;
      if (res.error) queue();
    }, 650);
  }

  // ---------- arrows: pointing at cards and players ----------
  // Arrows run from the cards (or the player) doing the pointing to the target, in the pointer's seat
  // colour, for everyone at the table. They follow the cards if the layout changes and fade after a few seconds.
  const liveArrows = new Set();
  function anchorEl(t) {
    if (t.card) {
      const c = el.querySelector(`.board .card[data-id="${CSS.escape(t.card)}"]`);
      if (c && c.getClientRects().length) return c;
      // the card's board isn't on screen (slim strips on phones): aim at its controller instead
      const owner = g && g.order.find((pid) => g.players[pid].zones.battlefield.some((x) => x.id === t.card));
      return owner ? anchorEl({ pid: owner }) : null;
    }
    if (t.pid) {
      const box = el.querySelector(`[data-player="${CSS.escape(t.pid)}"]`);
      return box && (box.querySelector('.av') || box);
    }
    return null;
  }
  function centerOf(e) {
    if (!e) return null;
    const r = e.getBoundingClientRect();
    if (!r.width && !r.height) return null;
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, r: Math.min(r.width, r.height) / 2 };
  }
  function arrowSvgPath(a, b, { live = false } = {}) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 12) return '';
    // bow the line upwards a little so several arrows to one target fan out
    let nx = -dy / len;
    let ny = dx / len;
    if (ny > 0) {
      nx = -nx;
      ny = -ny;
    }
    const bend = Math.min(90, len * 0.22);
    const cx = (a.x + b.x) / 2 + nx * bend;
    const cy = (a.y + b.y) / 2 + ny * bend;
    // stop at the edge of the target, not its centre
    const hx = b.x - cx;
    const hy = b.y - cy;
    const hl = Math.hypot(hx, hy) || 1;
    const ux = hx / hl;
    const uy = hy / hl;
    const stop = live ? 0 : Math.min(b.r * 0.55, 26);
    const tx = b.x - ux * stop;
    const ty = b.y - uy * stop;
    const size = 17;
    const bx = tx - ux * size;
    const by = ty - uy * size;
    const px = -uy * size * 0.58;
    const py = ux * size * 0.58;
    const d = `M${a.x.toFixed(1)} ${a.y.toFixed(1)} Q${cx.toFixed(1)} ${cy.toFixed(1)} ${bx.toFixed(1)} ${by.toFixed(1)}`;
    const head = `${tx.toFixed(1)},${ty.toFixed(1)} ${(bx + px).toFixed(1)},${(by + py).toFixed(1)} ${(bx - px).toFixed(1)},${(by - py).toFixed(1)}`;
    return `<path class="under" d="${d}"/><path class="ln" pathLength="1" d="${d}"/><polygon points="${head}"/><circle cx="${a.x.toFixed(1)}" cy="${a.y.toFixed(1)}" r="5.5"/>`;
  }
  function layoutArrow(ar) {
    const to = centerOf(anchorEl(ar.a.to));
    const froms = ar.a.from.length ? ar.a.from.map((id) => centerOf(anchorEl({ card: id }))) : [centerOf(anchorEl({ pid: ar.a.by }))];
    ar.g.innerHTML = to ? froms.filter(Boolean).map((f) => arrowSvgPath(f, to)).join('') : '';
  }
  function layoutArrows() {
    for (const ar of liveArrows) layoutArrow(ar);
  }
  function showArrows(a) {
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    g.setAttribute('class', 'arrow fresh');
    g.style.setProperty('--c', `var(--${seatOf(a.by)})`);
    arrowSvg.append(g);
    const ar = { a, g };
    liveArrows.add(ar);
    layoutArrow(ar);
    setTimeout(() => g.classList.remove('fresh'), 450);
    const target = anchorEl(a.to);
    const ring = a.to.card ? target : target && target.closest('[data-player]');
    if (ring) {
      ring.classList.remove('targeted');
      void ring.offsetWidth;
      ring.classList.add('targeted');
      setTimeout(() => ring.classList.remove('targeted'), 2600);
    }
    setTimeout(() => {
      g.classList.add('out');
      setTimeout(() => {
        g.remove();
        liveArrows.delete(ar);
      }, 450);
    }, 5200);
  }
  addEventListener('resize', layoutArrows);
  cleanups.push(() => removeEventListener('resize', layoutArrows));

  // ---------- picking a target (pointing, attaching) ----------
  let pick = null;
  let swallowClick = false;
  function startPick(opts) {
    endPick();
    closeMenu();
    hidePreview();
    pick = { ...opts, g: document.createElementNS('http://www.w3.org/2000/svg', 'g') };
    pick.g.setAttribute('class', 'arrow live');
    pick.g.style.setProperty('--c', `var(--${seatOf(me)})`);
    arrowSvg.append(pick.g);
    el.classList.add('picking', 'pick-' + opts.kind);
    pickBar.querySelector('.pick-text').textContent = opts.prompt;
    el.append(pickBar);
  }
  function endPick() {
    if (!pick) return;
    pick.g.remove();
    pickBar.remove();
    el.classList.remove('picking', 'pick-point', 'pick-attach');
    $$('.pick-ok', el).forEach((x) => x.classList.remove('pick-ok'));
    pick = null;
  }
  function pickTargetAt(target) {
    const cardEl = target.closest('.board .card[data-id]');
    if (cardEl) return { card: cardEl.dataset.id, pid: cardEl.dataset.pid, el: cardEl };
    const pl = target.closest('[data-player]');
    if (pl) return { pid: pl.dataset.player, el: pl };
    return null;
  }
  pickBar.querySelector('button').onclick = () => endPick();
  el.addEventListener('pointermove', (e) => {
    if (!pick) return;
    const t = pickTargetAt(e.target);
    $$('.pick-ok', el).forEach((x) => x !== t?.el && x.classList.remove('pick-ok'));
    if (t && pick.accept(t)) t.el.classList.add('pick-ok');
    const cursor = { x: e.clientX, y: e.clientY, r: 0 };
    const froms = pick.from.length ? pick.from.map((id) => centerOf(anchorEl({ card: id }))) : [centerOf(anchorEl({ pid: me }))];
    pick.g.innerHTML = froms.filter(Boolean).map((f) => arrowSvgPath(f, cursor, { live: true })).join('');
  });
  el.addEventListener('pointerdown', (e) => {
    if (!pick || e.target.closest('.pick-bar')) return;
    e.preventDefault();
    e.stopPropagation();
    swallowClick = true;
    const t = pickTargetAt(e.target);
    const p = pick;
    if (t && p.accept(t)) {
      endPick();
      p.onPick(t);
    } else if (!t || e.button === 2) {
      swallowContext = e.button === 2;
      endPick();
    }
    else toast(p.kind === 'attach' ? 'Pick one of your cards on the battlefield.' : 'Pick a card on the battlefield or a player.');
  }, true);
  el.addEventListener('click', (e) => {
    if (swallowClick) {
      swallowClick = false;
      e.stopPropagation();
      e.preventDefault();
    }
  }, true);
  let swallowContext = false;
  el.addEventListener('contextmenu', (e) => {
    if (pick || swallowContext) {
      e.preventDefault();
      e.stopPropagation();
      swallowContext = false;
      endPick();
    }
  }, true);

  function startPoint(fromIds) {
    const from = fromIds.filter((id) => myCard(id)?.zone === 'battlefield');
    const what = from.length > 1 ? plural(from.length, 'card') : from.length ? cardName(from[0]) : '';
    startPick({
      kind: 'point',
      from,
      prompt: from.length ? `Point ${what} at a card or a player` : 'Pick a target: any card on the battlefield, or a player',
      accept: (t) => !(t.card && from.includes(t.card)),
      onPick: (t) => act({ type: 'point', from, to: t.card ? { card: t.card } : { pid: t.pid } }),
    });
  }
  function startAttach(ids) {
    startPick({
      kind: 'attach',
      from: ids,
      prompt: `Attach ${ids.length > 1 ? plural(ids.length, 'card') : cardName(ids[0])} to which of your cards?`,
      accept: (t) => t.card && t.pid === me && !ids.includes(t.card),
      onPick: (t) => act({ type: 'attach', ids, to: t.card }),
    });
  }

  // ---------- pointer interaction: click, drag, select, long-press ----------
  let drag = null;
  let lastClick = { id: null, t: 0 };

  function dropTargetAt(x, y) {
    const t = document.elementFromPoint(x, y);
    return t ? t.closest('[data-drop]') : null;
  }

  function sourceOf(cardEl) {
    // returns { zone, pid, id } for cards I can pick up
    if (!cardEl) return null;
    if (cardEl.hasAttribute('data-libtop') || cardEl.closest('[data-pile=library]')) return { zone: 'library', pid: me };
    const id = cardEl.dataset.id;
    const zone = cardEl.dataset.zone;
    const pid = cardEl.dataset.pid;
    if (!id || pid !== me || !zone) return null;
    return { zone, pid, id };
  }

  function onPointerDown(e) {
    if (spectating() || (e.button !== 0 && e.pointerType === 'mouse')) return;
    if (e.target.closest('button, input, .menu, .modal')) return;
    if (topModal()) return;
    const cardEl = e.target.closest('.card');
    const inMine = e.target.closest('.mine .boardwrap');
    const src = sourceOf(cardEl);
    if (!src && inMine && !cardEl) return startSelect(e);
    if (!src) return;
    closeMenu();
    const rect = cardEl.getBoundingClientRect();
    drag = { src, el: cardEl, x0: e.clientX, y0: e.clientY, rect, started: false, pointerType: e.pointerType, shift: e.shiftKey || e.metaKey || e.ctrlKey };
    if (e.pointerType !== 'mouse') {
      drag.long = setTimeout(() => {
        if (drag && !drag.started) {
          const d = drag;
          drag = null;
          openContext(d.src, d.el, d.x0, d.y0, true);
        }
      }, 480);
    }
    addEventListener('pointermove', onPointerMove);
    addEventListener('pointerup', onPointerUp, { once: true });
    addEventListener('pointercancel', onPointerCancel, { once: true });
  }

  function onPointerCancel() {
    if (drag) {
      clearTimeout(drag.long);
      drag.ghost && drag.ghost.remove();
      drag.el && drag.el.classList.remove('dragging');
      $$('.drop-on').forEach((x) => x.classList.remove('drop-on'));
    }
    drag = null;
    document.body.classList.remove('is-dragging');
    removeEventListener('pointermove', onPointerMove);
  }

  function beginDrag() {
    const d = drag;
    d.started = true;
    clearTimeout(d.long);
    hidePreview();
    document.body.classList.add('is-dragging');
    // which cards travel together
    if (d.src.zone === 'battlefield' && sel.has(d.src.id) && sel.size > 1) d.ids = [...sel];
    else d.ids = d.src.id ? [d.src.id] : [];
    const ghost = html(`<div class="drag-ghost"><div class="card ${d.el.classList.contains('back') ? 'back' : ''}">${d.el.innerHTML}</div>${d.ids.length > 1 ? `<span class="count">${d.ids.length}</span>` : ''}</div>`);
    ghost.firstElementChild.style.cssText = `width:${BOARD.CW}px;height:${BOARD.CH}px;`;
    document.body.append(ghost);
    d.ghost = ghost;
    d.baseScale = d.rect.width / BOARD.CW;
    d.fx = (d.x0 - d.rect.left) / d.rect.width;
    d.fy = (d.y0 - d.rect.top) / d.rect.height;
    if (d.src.zone === 'battlefield') d.ids.forEach((id) => mineBoard.querySelector(`.card[data-id="${CSS.escape(id)}"]`)?.classList.add('dragging'));
    else d.el.classList.add('dragging');
  }

  function onPointerMove(e) {
    const d = drag;
    if (!d) return;
    if (!d.started) {
      if (Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 6) return;
      beginDrag();
    }
    const target = dropTargetAt(e.clientX, e.clientY);
    $$('.drop-on').forEach((x) => x !== target && x.classList.remove('drop-on'));
    if (target) target.classList.add('drop-on');
    let s = d.baseScale;
    if (target && target.classList.contains('boardwrap')) s = boardScale.get(target) || s;
    if (d.src.zone === 'library') s = Math.max(s, 0.9);
    d.ghost.style.transform = `translate(${e.clientX - d.fx * BOARD.CW * s}px, ${e.clientY - d.fy * BOARD.CH * s}px) scale(${s})`;
  }

  function onPointerUp(e) {
    removeEventListener('pointermove', onPointerMove);
    const d = drag;
    drag = null;
    if (!d) return;
    clearTimeout(d.long);
    if (!d.started) return handleClick(d, e);
    document.body.classList.remove('is-dragging');
    d.ghost.remove();
    $$('.dragging').forEach((x) => x.classList.remove('dragging'));
    $$('.drop-on').forEach((x) => x.classList.remove('drop-on'));
    const target = dropTargetAt(e.clientX, e.clientY);
    if (!target) return;
    performDrop(d, target, e);
  }

  async function performDrop(d, target, e) {
    const kind = target.dataset.drop;
    let ids = d.ids;
    if (d.src.zone === 'library') {
      // dragging off the library takes the top card
      if (kind === 'library') return;
      if (kind === 'hand') return act({ type: 'draw', n: 1 });
      if (kind === 'bf') {
        const wrap = target;
        const pid = wrap.dataset.pid || me;
        const s = boardScale.get(wrap) || 1;
        const br = wrap.querySelector('.board').getBoundingClientRect();
        const xy = [Math.round((e.clientX - br.left) / s - BOARD.CW / 2), Math.round((e.clientY - br.top) / s - BOARD.CH / 2)];
        return act({ type: 'moveTop', to: 'battlefield', xy, pid: pid !== me ? pid : undefined, faceDown: e.altKey || undefined });
      }
      return act({ type: 'moveTop', to: kind });
    }
    if (kind === 'bf') {
      const wrap = target;
      const pid = wrap.dataset.pid || me;
      const s = boardScale.get(wrap) || 1;
      const boardRect = wrap.querySelector('.board').getBoundingClientRect();
      const vx = (e.clientX - boardRect.left) / s;
      const vy = (e.clientY - boardRect.top) / s;
      if (d.src.zone === 'battlefield' && pid === me) {
        // reposition: move everything by the same offset
        const dx = (e.clientX - d.x0) / s;
        const dy = (e.clientY - d.y0) / s;
        const xy = {};
        for (const id of ids) {
          const c = P(me).zones.battlefield.find((x) => x.id === id);
          if (!c) continue;
          const nx = Math.round(Math.max(0, Math.min(BOARD.W - BOARD.CW, c.x + dx)));
          const ny = Math.round(Math.max(0, Math.min(BOARD.H - BOARD.CH, c.y + dy)));
          xy[id] = [nx, ny];
          const elc = mineBoard.querySelector(`.card[data-id="${CSS.escape(id)}"]`);
          if (elc) {
            elc.classList.add('nomove');
            elc.style.transform = `translate(${nx}px, ${ny}px)${c.tapped ? ' rotate(90deg)' : ''}`;
            elc.style.zIndex = 999;
            requestAnimationFrame(() => requestAnimationFrame(() => elc.classList.remove('nomove')));
          }
        }
        return act({ type: 'pos', xy });
      }
      const xy = {};
      ids.forEach((id, i) => (xy[id] = [Math.round(vx - BOARD.CW / 2 + i * 16), Math.round(vy - BOARD.CH / 2 + i * 10)]));
      if (pid !== me) {
        if (!(await confirmBox('Give control?', `${nameOf(pid)} will control ${ids.length === 1 ? cardName(ids[0]) : plural(ids.length, 'card')}.`, { ok: 'Give control' }))) return;
      }
      return moveTo(ids, 'battlefield', { xy, pid: pid !== me ? pid : undefined, faceDown: e.altKey ? true : undefined });
    }
    if (kind === 'hand') {
      const cards = [...handEl.querySelectorAll('.card')].filter((c) => !ids.includes(c.dataset.id));
      let index = cards.length;
      for (let i = 0; i < cards.length; i++) {
        const r = cards[i].getBoundingClientRect();
        if (e.clientX < r.left + r.width / 2) {
          index = i;
          break;
        }
      }
      return moveTo(ids, 'hand', { index });
    }
    if (kind === 'library') return moveTo(ids, 'library', e.shiftKey ? { pos: 'bottom' } : {});
    if (['graveyard', 'exile', 'command'].includes(kind)) {
      if (d.src.zone === kind) return;
      return moveTo(ids, kind);
    }
  }

  function handleClick(d, e) {
    const { src } = d;
    const now = Date.now();
    const dbl = lastClick.id === (src.id || src.zone) && now - lastClick.t < 380;
    lastClick = { id: src.id || src.zone, t: now };
    if (d.pointerType !== 'mouse' && src.zone !== 'library') {
      // touch: a tap opens the card's menu (with a preview)
      return openContext(src, d.el, d.x0, d.y0, true);
    }
    if (src.zone === 'library') return act({ type: 'draw', n: 1 });
    if (src.zone === 'battlefield') {
      if (d.shift) {
        sel.has(src.id) ? sel.delete(src.id) : sel.add(src.id);
        return queue();
      }
      if (dbl) return; // second click of a double-click already toggled once
      const ids = targets(src.id);
      return act({ type: 'tap', ids });
    }
    if (src.zone === 'hand') {
      const p = P(me);
      if (p.mull.state === 'bottoming') {
        if (picks.has(src.id)) picks.delete(src.id);
        else if (picks.size < p.mull.need) picks.add(src.id);
        return queue();
      }
      if (dbl) return moveTo([src.id], 'battlefield');
      return;
    }
    if (src.zone === 'command' && dbl) return moveTo([src.id], 'battlefield');
    if (src.zone === 'graveyard' || src.zone === 'exile') return openZone(me, src.zone);
  }

  function openContext(src, cardEl, x, y, withPreview) {
    if (withPreview && cardEl && cardEl.dataset.ref) showPreview(cardEl.dataset.ref, { back: cardEl.dataset.back === '1', x: x < innerWidth / 2 ? innerWidth : 0, y: innerHeight / 2 });
    if (src.zone === 'library') return libraryMenu(x, y);
    if ((src.zone === 'graveyard' || src.zone === 'exile') && cardEl.closest('.pile')) return pileMenu(src.zone, x, y);
    cardMenu(src.id, x, y);
  }

  // box selection on my battlefield
  function startSelect(e) {
    const s = boardScale.get(mineWrap) || 1;
    const wrapRect = mineWrap.getBoundingClientRect();
    const boardRect = mineBoard.getBoundingClientRect();
    const box = html('<div class="selbox"></div>');
    let started = false;
    const x0 = e.clientX;
    const y0 = e.clientY;
    const additive = e.shiftKey;
    const move = (ev) => {
      if (!started && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
      if (!started) {
        started = true;
        mineWrap.append(box);
      }
      const l = Math.min(x0, ev.clientX) - wrapRect.left;
      const t = Math.min(y0, ev.clientY) - wrapRect.top;
      box.style.cssText = `left:${l}px;top:${t}px;width:${Math.abs(ev.clientX - x0)}px;height:${Math.abs(ev.clientY - y0)}px`;
    };
    const up = (ev) => {
      removeEventListener('pointermove', move);
      box.remove();
      if (!started) {
        if (sel.size) {
          sel.clear();
          queue();
        }
        return;
      }
      const a = { x1: (Math.min(x0, ev.clientX) - boardRect.left) / s, y1: (Math.min(y0, ev.clientY) - boardRect.top) / s, x2: (Math.max(x0, ev.clientX) - boardRect.left) / s, y2: (Math.max(y0, ev.clientY) - boardRect.top) / s };
      if (!additive) sel.clear();
      for (const c of P(me).zones.battlefield) {
        const w = c.tapped ? BOARD.CH : BOARD.CW;
        const h = c.tapped ? BOARD.CW : BOARD.CH;
        const cx = c.x + BOARD.CW / 2 - w / 2;
        const cy = c.y + BOARD.CH / 2 - h / 2;
        if (cx < a.x2 && cx + w > a.x1 && cy < a.y2 && cy + h > a.y1) sel.add(c.id);
      }
      queue();
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up, { once: true });
  }

  el.addEventListener('pointerdown', onPointerDown);
  el.addEventListener('contextmenu', (e) => {
    if (e.target.closest('input, textarea')) return;
    const cardEl = e.target.closest('.card');
    const src = sourceOf(cardEl);
    const pileEl = e.target.closest('[data-pile]');
    e.preventDefault();
    if (spectating()) return;
    if (pileEl && pileEl.dataset.pile === 'library') return libraryMenu(e.clientX, e.clientY);
    if (pileEl) return pileMenu(pileEl.dataset.pile, e.clientX, e.clientY);
    if (src) return openContext(src, cardEl, e.clientX, e.clientY, false);
    if (e.target.closest('.mine .boardwrap')) {
      return menu(e.clientX, e.clientY, [
        { label: 'Untap everything', kbd: 'U', action: () => act({ type: 'untapAll' }) },
        { label: 'Create tokens…', action: openTokens },
        { label: 'Point at a target…', kbd: 'A', action: () => startPoint([]) },
        sel.size ? { label: `Clear selection (${sel.size})`, action: () => (sel.clear(), queue()) } : null,
      ]);
    }
  });

  // hovered card for keyboard shortcuts
  el.addEventListener('pointerover', (e) => {
    const c = e.target.closest('.card[data-id]');
    hovered = c && c.dataset.pid === me ? c.dataset.id : null;
  });

  // ---------- clicks on buttons ----------
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('button, [data-t], [data-view], [data-pile]');
    // slim opponent strips (phones on their side): tap one to look at that battlefield
    if (!b && el.classList.contains('compact-opps')) {
      const o = e.target.closest('.opp');
      if (o && !e.target.closest('[data-ref]')) return openBigBoard(o.dataset.pid);
    }
    if (!b) return;
    const r = b.getBoundingClientRect();
    if (b.dataset.phase) return act({ type: 'phase', phase: b.dataset.phase });
    if (b.dataset.life) return changeLife(+b.dataset.life * (e.shiftKey ? 5 : 1));
    if (b.dataset.tax) return act({ type: 'tax', ref: b.dataset.ref, delta: +b.dataset.tax });
    if (b.dataset.expand) return openBigBoard(b.dataset.expand);
    if (b.dataset.view) return b.dataset.view === 'hand' ? openHandView(b.dataset.vp) : openZone(b.dataset.vp, b.dataset.view);
    if (b.dataset.pile) {
      if (e.target.closest('.card') || spectating()) return; // cards in piles are handled by the pointer code
      return b.dataset.pile === 'library' ? act({ type: 'draw', n: 1 }) : openZone(me, b.dataset.pile);
    }
    const t = b.dataset.t;
    if (t === 'pass') return act({ type: 'passTurn' });
    if (t === 'tokens') return spectating() ? toast('Spectators can’t create tokens.') : openTokens();
    if (t === 'dice') return diceMenu(r.left, r.bottom + 4);
    if (t === 'more') return moreMenu(r.right - 220, r.bottom + 4);
    if (t === 'side') {
      el.classList.toggle('side-open');
      unread = 0;
      return updateTitle();
    }
    if (t === 'mulligan') {
      picks.clear();
      return act({ type: 'mulligan' });
    }
    if (t === 'keep') return act({ type: 'keep' });
    if (t === 'bottom') {
      const ids = [...picks];
      picks.clear();
      return act({ type: 'bottom', ids });
    }
    if (t === 'setlife') {
      const n = await askNumber('Set your life total', { value: lifeOf(me), min: -999, max: 9999, label: 'Life' });
      if (n != null) {
        lifePending = 0;
        act({ type: 'life', value: n });
      }
      return;
    }
    if (t === 'poison') return menu(r.left, r.top - 90, [{ label: 'Add a poison counter', action: () => act({ type: 'poison', delta: 1 }) }, { label: 'Remove a poison counter', action: () => act({ type: 'poison', delta: -1 }) }]);
    if (t === 'cmddmg') return openCmdDamage();
    if (t === 'pcounters') return playerCounterMenu(r.left, r.top - 260);
  });

  function openHandView(pid) {
    const body = html('<div class="zone-grid"></div>');
    const m = modal({ title: `${nameOf(pid)}’s hand`, body, size: 'wide' });
    const draw = () => {
      if (!net.state || !net.state.game) return m.close();
      const list = P(pid).zones.hand;
      body.innerHTML = list.map((c) => `<div class="zc"><div class="card ${c.ref ? '' : 'back'}" ${c.ref ? `data-ref="${esc(c.ref)}"` : ''}>${c.ref ? faceHtml(cardOf(c.ref)) : '<div class="face"></div>'}</div></div>`).join('') || '<div class="empty">Empty hand.</div>';
    };
    draw();
    const off = net.on('state', draw);
    const close = m.close;
    m.close = () => {
      off();
      close();
    };
  }

  // wheel on my life total
  mePanel.addEventListener('wheel', (e) => {
    if (!e.target.closest('.life')) return;
    e.preventDefault();
    changeLife(e.deltaY < 0 ? 1 : -1);
  }, { passive: false });

  // ---------- keyboard ----------
  function onKey(e) {
    if (isTyping() || topModal() || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      el.classList.add('side-open');
      return feed.focusInput();
    }
    if (e.key === 'Escape') {
      if (pick) return endPick();
      if (sel.size) {
        sel.clear();
        queue();
      }
      el.classList.remove('side-open');
      return;
    }
    if (spectating()) return;
    const k = e.key.toLowerCase();
    const hv = hovered && myCard(hovered);
    const ids = hv ? (hv.zone === 'battlefield' ? targets(hovered) : [hovered]) : [...sel];
    const map = {
      d: () => act({ type: 'draw', n: 1 }),
      u: () => act({ type: 'untapAll' }),
      s: () => act({ type: 'shuffle' }),
      e: () => g.active === me && act({ type: 'passTurn' }),
      t: () => ids.length && act({ type: 'tap', ids: ids.filter((id) => myCard(id)?.zone === 'battlefield') }),
      f: () => ids.length && act({ type: 'flip', ids }),
      c: () => ids.length && act({ type: 'clone', ids }),
      g: () => ids.length && moveTo(ids, 'graveyard'),
      x: () => ids.length && moveTo(ids, 'exile'),
      h: () => ids.length && moveTo(ids, 'hand'),
      a: () => startPoint(ids),
      '+': () => bfIds().length && act({ type: 'counter', ids: bfIds(), kind: '+1/+1', delta: 1 }),
      '=': () => bfIds().length && act({ type: 'counter', ids: bfIds(), kind: '+1/+1', delta: 1 }),
      '-': () => bfIds().length && act({ type: 'counter', ids: bfIds(), kind: '+1/+1', delta: -1 }),
    };
    function bfIds() {
      return ids.filter((id) => myCard(id)?.zone === 'battlefield');
    }
    if (map[k]) {
      e.preventDefault();
      map[k]();
    }
  }
  addEventListener('keydown', onKey);
  cleanups.push(() => removeEventListener('keydown', onKey));

  // ---------- realtime events ----------
  cleanups.push(net.on('state', queue));
  cleanups.push(net.on('catalog', () => {
    // card data changed: force card faces to redraw
    $$('.card', el).forEach((c) => (c._sig = null));
    queue();
  }));
  cleanups.push(net.on('peek', openPeek));
  cleanups.push(net.on('peekClose', () => {
    if (peekModal) {
      peekModal.close();
      peekModal = null;
    }
  }));
  cleanups.push(net.on('reveal', showReveal));
  cleanups.push(net.on('arrows', showArrows));
  cleanups.push(net.on('prompt', (p) => {
    if (p.kind !== 'commander') return;
    const c = cardOf(p.ref);
    toast(`${c ? shortName(c.name) : 'Your commander'} went to your ${p.zone}.`, {
      actions: [{ label: 'Move to command zone', primary: true, onClick: () => act({ type: 'move', ids: [p.id], to: 'command' }) }, { label: 'Leave it' }],
      ms: 9000,
    });
  }));

  render();
  setTimeout(() => (booted = true), 300);
  requestAnimationFrame(() => {
    fit(mineWrap);
    $$('.opp .boardwrap', el).forEach(fit);
    sizeHand();
  });
  if (isPlayer() && P(me).mull.state === 'deciding' && g.turns === 0) toast('Keep your opening hand or take a mulligan. The first player is ' + (g.first === me ? 'you.' : nameOf(g.first) + '.'), { ms: 7000 });

  return () => {
    cleanups.forEach((f) => f());
    feed.destroy();
    cancelAnimationFrame(raf);
    clearTimeout(lifeTimer);
    peekModal = null;
  };
}
