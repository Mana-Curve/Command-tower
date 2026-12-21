// Large card preview on hover. Any element with data-ref="<card id>" gets one.
// data-back="1" previews the back face first; double-faced cards show both faces.

import { cardIndex, faceHtml, esc } from './util.js';
import { store } from './store.js';

const box = () => document.getElementById('preview');
let current = null;
let currentEl = null;
let timer = null;
let lastXY = [0, 0];

export function showPreview(ref, { back = false, x = lastXY[0], y = lastXY[1], caption = '' } = {}) {
  const card = cardIndex.get(ref);
  const el = box();
  if (!card || document.body.classList.contains('is-dragging')) return hidePreview();
  const size = store.settings().previewSize || 300;
  el.style.setProperty('--pw', size + 'px');
  const faces = card.faces && card.faces.length === 2 ? (back ? [1, 0] : [0, 1]) : [null];
  el.innerHTML = faces
    .map((i, k) => `<div class="pc" ${k ? 'style="--pw:' + Math.round(size * 0.72) + 'px;width:var(--pw)"' : ''}>${faceHtml(card, { back: i === 1, big: true })}${k === 0 && caption ? `<div class="cap">${esc(caption)}</div>` : ''}</div>`)
    .join('');
  el.hidden = false;
  place(x, y);
  current = ref;
}

function place(x, y) {
  const el = box();
  const r = el.getBoundingClientRect();
  const gap = 24;
  let left = x + gap;
  if (left + r.width > innerWidth - 8) left = x - gap - r.width;
  if (left < 8) left = Math.max(8, innerWidth - r.width - 8);
  let top = y - r.height / 2;
  top = Math.max(8, Math.min(top, innerHeight - r.height - 8));
  el.style.left = left + 'px';
  el.style.top = top + 'px';
}

// hide the preview if the card under it was removed (moved to another zone)
export function checkPreview() {
  if (current && currentEl && !currentEl.isConnected) hidePreview();
}

export function hidePreview() {
  clearTimeout(timer);
  currentEl = null;
  const el = box();
  if (el) el.hidden = true;
  current = null;
}

export function initPreview() {
  document.addEventListener('pointerover', (e) => {
    if (e.pointerType === 'touch') return;
    const t = e.target.closest('[data-ref]');
    if (!t || !t.dataset.ref) return;
    clearTimeout(timer);
    lastXY = [e.clientX, e.clientY];
    timer = setTimeout(() => {
      showPreview(t.dataset.ref, { back: t.dataset.back === '1', x: lastXY[0], y: lastXY[1] });
      currentEl = t;
    }, 90);
  });
  document.addEventListener('pointermove', (e) => {
    lastXY = [e.clientX, e.clientY];
    if (current) place(e.clientX, e.clientY);
  });
  document.addEventListener('pointerout', (e) => {
    const t = e.target.closest('[data-ref]');
    if (!t) return;
    if (e.relatedTarget && t.contains(e.relatedTarget)) return;
    hidePreview();
  });
  document.addEventListener('pointerdown', () => hidePreview(), true);
  addEventListener('scroll', hidePreview, true);
}
