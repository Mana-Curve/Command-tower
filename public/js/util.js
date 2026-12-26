// Shared helpers: escaping, DOM, card faces, the card index, modals, menus, toasts, API calls.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const plural = (n, word, many = word + 's') => `${n} ${n === 1 ? word : many}`;
export const SEAT_NAMES = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green', C: 'Colorless' };

export function html(str) {
  const t = document.createElement('template');
  t.innerHTML = str.trim();
  return t.content.firstElementChild;
}

export const TOWER_SVG = `<svg viewBox="0 0 64 64" aria-hidden="true"><path d="M22 56V27l-4-6h28l-4 6v29z" fill="#f2f1ee"/><path d="M26.5 56V42a5.5 5.5 0 0 1 11 0v14z" fill="#111112"/><circle cx="17" cy="12" r="3.4" fill="#e9dfb8"/><circle cx="24.5" cy="8.6" r="3.4" fill="#5c9fd8"/><circle cx="32" cy="7.5" r="3.4" fill="#a593b8"/><circle cx="39.5" cy="8.6" r="3.4" fill="#dd6f5b"/><circle cx="47" cy="12" r="3.4" fill="#57b07a"/></svg>`;

// one icon set (lucide.dev, ISC license): one size, one stroke, colored by the text around it
const ICONS = {
  'x': '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  'ellipsis': '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
  'crown': '<path d="M11.562 3.266a.5.5 0 0 1 .876 0L15.39 8.87a1 1 0 0 0 1.516.294L21.183 5.5a.5.5 0 0 1 .798.519l-2.834 10.246a1 1 0 0 1-.956.734H5.81a1 1 0 0 1-.957-.734L2.02 6.02a.5.5 0 0 1 .798-.519l4.276 3.664a1 1 0 0 0 1.516-.294z"/><path d="M5 21h14"/>',
  'skull': '<path d="m12.5 17-.5-1-.5 1z"/><path d="M15 22a1 1 0 0 0 1-1v-1a2 2 0 0 0 1.56-3.25 8 8 0 1 0-11.12 0A2 2 0 0 0 8 20v1a1 1 0 0 0 1 1z"/><circle cx="15" cy="12" r="1"/><circle cx="9" cy="12" r="1"/>',
  'plus': '<path d="M5 12h14"/><path d="M12 5v14"/>',
  'maximize-2': '<path d="M15 3h6v6"/><path d="m21 3-7 7"/><path d="m3 21 7-7"/><path d="M9 21H3v-6"/>',
  'chevron-left': '<path d="m15 18-6-6 6-6"/>',
  'chevron-right': '<path d="m9 18 6-6-6-6"/>',
};
export const ico = (name) => `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;

// ---------- card index: every card we've seen, by Scryfall id ----------
export const cardIndex = new Map();
export function indexCards(list) {
  for (const c of list || []) if (c && c.id) cardIndex.set(c.id, c);
}
export function indexDeck(deck) {
  if (!deck) return;
  indexCards(deck.commanders);
  indexCards((deck.cards || []).map((r) => r.card));
  indexCards(deck.tokens);
}

export function faceOf(card, back) {
  if (!card) return {};
  if (card.faces && card.faces.length === 2) {
    const f = card.faces[back ? 1 : 0];
    return { ...card, ...f, img: f.img || card.img, imgSmall: f.imgSmall || card.imgSmall };
  }
  return card;
}

function colorKey(card) {
  const cs = card.colors || [];
  if (cs.length > 1) return 'M';
  return cs[0] || 'C';
}

// innerHTML for a card's face (image or a drawn text frame for custom tokens)
export function faceHtml(card, { back = false, small = false, big = false } = {}) {
  if (!card) return '<div class="face"></div>';
  const f = faceOf(card, back);
  const url = small ? f.imgSmall || f.img : f.img || f.imgSmall;
  if (url) return `<div class="face" style="background-image:url('${esc(url)}')"></div>`;
  const pt = f.power != null && f.toughness != null ? `${esc(f.power)}/${esc(f.toughness)}` : f.loyalty ? esc(f.loyalty) : '';
  return `<div class="tf" data-c="${colorKey(f)}"><b>${esc(f.name)}</b><i>${esc(f.type || '')}</i>${big && f.text ? `<p>${esc(f.text)}</p>` : ''}${pt ? `<em>${pt}</em>` : ''}</div>`;
}

export function artOf(card) {
  if (!card) return '';
  return card.art || (card.faces && card.faces[0].art) || card.imgSmall || card.img || '';
}

export function shortName(name) {
  return String(name || '').split(' // ')[0];
}

// ---------- toasts ----------
export function toast(msg, { kind = '', actions = [], ms = 4200 } = {}) {
  const el = html(`<div class="toast ${kind}"><span></span><div class="acts"></div></div>`);
  el.firstElementChild.textContent = msg;
  const close = () => el.remove();
  for (const a of actions) {
    const b = html(`<button class="btn small ${a.primary ? 'primary' : ''}"></button>`);
    b.textContent = a.label;
    b.onclick = () => {
      close();
      a.onClick && a.onClick();
    };
    el.lastElementChild.append(b);
  }
  $('#toasts').append(el);
  if (ms) setTimeout(close, actions.length ? ms * 2 : ms);
  return close;
}
export const toastErr = (msg) => toast(msg, { kind: 'err' });

// ---------- modals ----------
const openModals = [];
export function modal({ title = '', body = '', foot = null, size = '', onClose = null, dismissable = true } = {}) {
  const scrim = html(`<div class="scrim"><div class="modal ${size}" role="dialog" aria-modal="true"><div class="modal-head"><h3></h3><button class="btn ghost icon" aria-label="Close">${ico('x')}</button></div><div class="modal-body"></div></div></div>`);
  const box = scrim.firstElementChild;
  box.querySelector('h3').textContent = title;
  const bodyEl = box.querySelector('.modal-body');
  if (typeof body === 'string') bodyEl.innerHTML = body;
  else if (body) bodyEl.append(body);
  let footEl = null;
  if (foot) {
    footEl = html('<div class="modal-foot"></div>');
    if (typeof foot === 'string') footEl.innerHTML = foot;
    else footEl.append(foot);
    box.append(footEl);
  }
  const api = {
    el: box,
    body: bodyEl,
    foot: footEl,
    close() {
      scrim.remove();
      const i = openModals.indexOf(api);
      if (i >= 0) openModals.splice(i, 1);
      onClose && onClose();
    },
    setTitle(t) {
      box.querySelector('h3').textContent = t;
    },
  };
  box.querySelector('.modal-head .btn').onclick = () => api.close();
  scrim.addEventListener('pointerdown', (e) => {
    if (e.target === scrim && dismissable) api.close();
  });
  $('#overlays').append(scrim);
  openModals.push(api);
  setTimeout(() => {
    const f = box.querySelector('[autofocus]') || box.querySelector('input, textarea, select');
    if (f) f.focus();
  }, 30);
  return api;
}
export function topModal() {
  return openModals[openModals.length - 1] || null;
}
export function closeAllModals() {
  [...openModals].forEach((m) => m.close());
}

export function askNumber(title, { value = 1, min = 0, max = 99, label = 'How many?' } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const body = html(`<form class="form"><label class="field"><span>${esc(label)}</span><input class="input" type="number" inputmode="numeric" min="${min}" max="${max}" value="${value}" autofocus></label></form>`);
    const foot = html('<div><button class="btn ghost" type="button">Cancel</button> <button class="btn primary" type="button">OK</button></div>');
    const m = modal({ title, body, foot, onClose: () => !done && resolve(null) });
    const input = body.querySelector('input');
    setTimeout(() => input.select(), 40);
    const submit = () => {
      const n = parseInt(input.value, 10);
      if (!Number.isFinite(n)) return;
      done = true;
      m.close();
      resolve(Math.max(min, Math.min(max, n)));
    };
    body.onsubmit = (e) => {
      e.preventDefault();
      submit();
    };
    foot.lastElementChild.onclick = submit;
    foot.firstElementChild.onclick = () => m.close();
  });
}

export function askText(title, { value = '', label = '', max = 40, placeholder = '' } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const body = html(`<form class="form"><label class="field"><span>${esc(label)}</span><input class="input" maxlength="${max}" placeholder="${esc(placeholder)}" autofocus></label></form>`);
    body.querySelector('input').value = value;
    const foot = html('<div><button class="btn ghost" type="button">Cancel</button> <button class="btn primary" type="button">Save</button></div>');
    const m = modal({ title, body, foot, onClose: () => !done && resolve(null) });
    const submit = () => {
      done = true;
      m.close();
      resolve(body.querySelector('input').value.trim());
    };
    body.onsubmit = (e) => {
      e.preventDefault();
      submit();
    };
    foot.lastElementChild.onclick = submit;
    foot.firstElementChild.onclick = () => m.close();
  });
}

export function confirmBox(title, text, { ok = 'OK', danger = false } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const body = html(`<p style="margin:0"></p>`);
    body.textContent = text;
    const foot = html(`<div><button class="btn ghost" type="button">Cancel</button> <button class="btn ${danger ? 'danger' : 'primary'}" type="button"></button></div>`);
    foot.lastElementChild.textContent = ok;
    const m = modal({ title, body, foot, onClose: () => !done && resolve(false) });
    foot.lastElementChild.onclick = () => {
      done = true;
      m.close();
      resolve(true);
    };
    foot.firstElementChild.onclick = () => m.close();
  });
}

// ---------- context menus ----------
let menuEl = null;
let subEl = null;
export function closeMenu() {
  menuEl && menuEl.remove();
  subEl && subEl.remove();
  menuEl = subEl = null;
}
function buildMenu(items, x, y, isSub) {
  const el = html('<div class="menu" role="menu"></div>');
  for (const it of items) {
    if (!it) continue;
    if (it === '-') {
      el.append(html('<hr>'));
      continue;
    }
    if (it.header) {
      const h = html('<div class="mh"></div>');
      h.textContent = it.header;
      el.append(h);
      continue;
    }
    const b = html(`<button role="menuitem"><span></span><span class="kbd"></span></button>`);
    b.firstElementChild.textContent = it.label;
    b.lastElementChild.textContent = it.sub ? '›' : it.kbd || '';
    if (it.disabled) b.disabled = true;
    b.onclick = (e) => {
      e.stopPropagation();
      if (it.sub) return openSub(b, it.sub);
      closeMenu();
      it.action && it.action();
    };
    if (it.sub) b.onmouseenter = () => openSub(b, it.sub);
    else if (!isSub) b.onmouseenter = () => {
      subEl && subEl.remove();
      subEl = null;
      $$('.menu button.open').forEach((x) => x.classList.remove('open'));
    };
    el.append(b);
  }
  document.body.append(el);
  const r = el.getBoundingClientRect();
  const W = innerWidth;
  const H = innerHeight;
  el.style.left = Math.max(6, Math.min(x, W - r.width - 6)) + 'px';
  el.style.top = Math.max(6, Math.min(y, H - r.height - 6)) + 'px';
  return el;
}
function openSub(btn, items) {
  subEl && subEl.remove();
  $$('.menu button.open').forEach((x) => x.classList.remove('open'));
  btn.classList.add('open');
  const r = btn.getBoundingClientRect();
  subEl = buildMenu(items, r.right + 2, r.top - 5, true);
  const sr = subEl.getBoundingClientRect();
  if (sr.left < r.right) subEl.style.left = Math.max(6, r.left - sr.width - 2) + 'px';
}
export function menu(x, y, items) {
  closeMenu();
  menuEl = buildMenu(items, x, y, false);
}
addEventListener('pointerdown', (e) => {
  if (menuEl && !e.target.closest('.menu')) closeMenu();
});
addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (menuEl) closeMenu();
    else if (topModal()) topModal().close();
  }
});

// ---------- API ----------
export async function api(path, body) {
  const res = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const data = await res.json().catch(() => ({ error: 'The server sent something unexpected.' }));
  if (!res.ok || data.error) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

export function debounce(fn, ms) {
  let t;
  return (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
}

export function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text).then(() => true, () => false);
  const ta = document.createElement('textarea');
  ta.value = text;
  document.body.append(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {}
  ta.remove();
  return Promise.resolve(ok);
}
