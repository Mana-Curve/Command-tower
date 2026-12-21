// Chat + game log panel, shared by the pre-game room and the table.

import { esc, html, cardIndex, shortName } from './util.js';
import { net, nameOf, seatOf } from './net.js';
import { store } from './store.js';

const SEAT_VAR = (c) => `var(--${c || 'C'})`;

function cardName(ref) {
  const c = cardIndex.get(ref);
  return c ? shortName(c.name) : 'a card';
}

function renderMsg(e) {
  let ri = 0;
  let pi = 0;
  const refs = e.refs || [];
  const pids = e.pids || [];
  return esc(e.msg || '').replace(/%[cp]/g, (m) => {
    if (m === '%c') {
      const ref = refs[ri++];
      return ref ? `<span class="cn" data-ref="${esc(ref)}">${esc(cardName(ref))}</span>` : 'a card';
    }
    const pid = pids[pi++];
    return `<b style="color:${SEAT_VAR(seatOf(pid))}">${esc(nameOf(pid))}</b>`;
  });
}

export function entryHtml(e) {
  if (e.kind === 'chat') return `<div class="fe chat"><span class="who" style="color:${SEAT_VAR(seatOf(e.who))}">${esc(nameOf(e.who))}</span>${esc(e.text)}</div>`;
  if (e.kind === 'system') return `<div class="fe system">${esc(e.text)}</div>`;
  const cls = ['fe', 'log', e.turn ? 'fe-turn' : '', e.dice ? 'dice' : ''].join(' ');
  return `<div class="${cls}"><span class="who">${esc(nameOf(e.who))}</span> ${renderMsg(e)}</div>`;
}

export function makeFeed({ withToggle = true } = {}) {
  const el = html(`<aside class="feed"><div class="feed-head"><strong>Chat</strong>${withToggle ? '<label class="switch"><input type="checkbox"> Game log</label>' : ''}</div><div class="feed-list" aria-live="polite"></div><form class="feed-form"><input class="input" maxlength="500" placeholder="Say something…" aria-label="Chat message" enterkeyhint="send"><button class="btn primary" type="submit">Send</button></form></aside>`);
  const list = el.querySelector('.feed-list');
  const toggle = el.querySelector('input[type=checkbox]');
  if (toggle) {
    toggle.checked = store.settings().showLog;
    el.classList.toggle('hide-log', !toggle.checked);
    toggle.onchange = () => {
      store.setSetting('showLog', toggle.checked);
      el.classList.toggle('hide-log', !toggle.checked);
    };
  }
  const nearBottom = () => list.scrollHeight - list.scrollTop - list.clientHeight < 60;
  const add = (entries, reset) => {
    const stick = reset || nearBottom();
    const htmlStr = entries.map(entryHtml).join('');
    if (reset) list.innerHTML = htmlStr;
    else list.insertAdjacentHTML('beforeend', htmlStr);
    while (list.children.length > 400) list.firstElementChild.remove();
    if (stick) list.scrollTop = list.scrollHeight;
  };
  add(net.feed, true);
  const off = net.on('feed', ({ reset, entries }) => add(reset ? net.feed : entries, reset));
  // names/colours can change once state arrives: redraw once
  let memberKey = '';
  const offCat = net.on('catalog', () => add(net.feed, true));
  const offSt = net.on('state', (st) => {
    const k = st.room.members.map((m) => m.id + m.name + m.color).join('|');
    if (k !== memberKey) {
      memberKey = k;
      add(net.feed, true);
    }
  });
  const offState = () => {
    offCat();
    offSt();
  };
  const form = el.querySelector('form');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const input = form.querySelector('input');
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    await net.call('chat', text);
  };
  el.destroy = () => {
    off();
    offState();
  };
  el.refresh = () => add(net.feed, true);
  el.focusInput = () => form.querySelector('input').focus();
  return el;
}
