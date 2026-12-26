// The flourishes: drifting embers, foil cards, big moments at the table, floating life changes.
// Everything here is decoration. It never takes a click, and it stays off when the device asks for less motion.

import { esc, html } from './util.js';

const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
export const MANA = { W: '#f3e6b0', U: '#4fa6ea', B: '#a886d0', R: '#ee6a4c', G: '#4cbf7a', C: '#c9c2b6' };
export const manaColors = (ids) => ((ids && ids.length ? ids : ['C']).map((c) => MANA[c] || MANA.C));

// ---------- embers ----------
// drift: a slow stream rising through the canvas. burst: one shower from the middle.
export function embers(canvas, { colors = ['#e2b857'], drift = 0, burst = 0 } = {}) {
  const api = { set: (c) => (colors = c), stop() {} };
  if (calm()) return api;
  const ctx = canvas.getContext('2d');
  let w = 0, h = 0, raf = 0, last = 0, seen = true, dead = false;
  const ps = [];
  const size = () => {
    const r = Math.min(devicePixelRatio || 1, 1.5);
    w = canvas.clientWidth;
    h = canvas.clientHeight;
    canvas.width = w * r;
    canvas.height = h * r;
    ctx.setTransform(r, 0, 0, r, 0, 0);
  };
  const pick = () => colors[(Math.random() * colors.length) | 0];
  const rise = (y) => ({ x: Math.random() * w, y, vx: (Math.random() - 0.5) * 10, vy: -12 - Math.random() * 26, g: 0, r: 0.8 + Math.random() * 1.8, t: 0, life: 6 + Math.random() * 8, c: pick(), p: Math.random() * 6 });
  const spark = () => {
    const a = Math.random() * Math.PI * 2, v = 90 + Math.random() * 420;
    return { x: w / 2 + Math.cos(a) * w * 0.12, y: h / 2, vx: Math.cos(a) * v * 1.7, vy: Math.sin(a) * v * 0.7 - 60, g: 130, r: 1 + Math.random() * 2.4, t: 0, life: 0.9 + Math.random() * 1.5, c: pick(), p: 0 };
  };
  const frame = (now) => {
    raf = 0;
    if (dead || !canvas.isConnected) return api.stop();
    const dt = Math.min(0.05, (now - last) / 1000 || 0.016);
    last = now;
    ctx.clearRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'lighter';
    for (let i = ps.length - 1; i >= 0; i--) {
      const p = ps[i];
      p.t += dt;
      if (p.t > p.life || p.y < -10) {
        if (drift) ps[i] = rise(h + 6);
        else ps.splice(i, 1);
        continue;
      }
      p.vy += p.g * dt;
      p.x += (p.vx + Math.sin(p.t * 1.3 + p.p) * 8) * dt;
      p.y += p.vy * dt;
      const k = p.t / p.life;
      ctx.globalAlpha = Math.min(1, k * 6) * (1 - k) * 0.9;
      ctx.fillStyle = p.c;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, 6.3);
      ctx.fill();
    }
    if (ps.length) go();
  };
  const go = () => {
    if (!raf && seen && !dead) raf = requestAnimationFrame(frame);
  };
  size();
  const ro = new ResizeObserver(size);
  ro.observe(canvas);
  const io = new IntersectionObserver((e) => {
    seen = e[0].isIntersecting;
    last = performance.now();
    go();
  });
  io.observe(canvas);
  for (let i = 0; i < drift; i++) ps.push(rise(Math.random() * h));
  for (let i = 0; i < burst; i++) ps.push(spark());
  last = performance.now();
  go();
  api.stop = () => {
    dead = true;
    cancelAnimationFrame(raf);
    ro.disconnect();
    io.disconnect();
  };
  return api;
}

// ---------- foil ----------
// Cards inside `root` that match `sel` tip toward the pointer, and light runs across them.
export function foil(root, sel) {
  if (calm() || matchMedia('(hover: none)').matches) return;
  let cur = null;
  const off = () => {
    if (cur) for (const k of ['--mx', '--my', '--rx', '--ry']) cur.style.removeProperty(k);
    cur = null;
  };
  root.addEventListener('pointermove', (e) => {
    const c = e.target.closest(sel);
    if (c !== cur) off();
    if (!c) return;
    cur = c;
    const b = c.getBoundingClientRect();
    const x = (e.clientX - b.left) / b.width, y = (e.clientY - b.top) / b.height;
    c.style.setProperty('--mx', `${(x * 100).toFixed(1)}%`);
    c.style.setProperty('--my', `${(y * 100).toFixed(1)}%`);
    c.style.setProperty('--ry', `${((x - 0.5) * 16).toFixed(1)}deg`);
    c.style.setProperty('--rx', `${((0.5 - y) * 12).toFixed(1)}deg`);
  });
  root.addEventListener('pointerleave', off);
}

// ---------- big moments: a commander is cast, your turn begins ----------
const waiting = [];
let showing = false;
export function moment(m) {
  if (waiting.length > 2) return;
  waiting.push(m);
  if (!showing) next();
}
function next() {
  const m = waiting.shift();
  showing = !!m;
  if (!m) return;
  const { art = '', kicker = '', title = '', color = '#e2b857', colors = [color], ms = 2400, big = false } = m;
  const el = html(`<div class="moment ${big ? 'big' : ''}" aria-hidden="true" style="--c:${color};--ms:${ms}ms"><canvas></canvas><div class="mo-band"><div class="mo-wash"></div><div class="mo-art"></div><div class="mo-text"><span>${esc(kicker)}</span><b>${esc(title)}</b></div></div></div>`);
  if (art) for (const k of ['.mo-wash', '.mo-art']) el.querySelector(k).style.backgroundImage = `url("${String(art).replace(/["\\\n\r]/g, '')}")`;
  document.body.append(el);
  const em = embers(el.querySelector('canvas'), { colors: [...colors, '#ffe9b0'], burst: big ? 150 : 60 });
  setTimeout(() => {
    em.stop();
    el.remove();
    next();
  }, ms);
}

// ---------- floating life changes ----------
const floats = new Map();
export function floatLife(key, node, by) {
  const old = floats.get(key);
  if (old) {
    by += old.by;
    old.el.remove();
    clearTimeout(old.timer);
  }
  floats.delete(key);
  if (!by) return;
  const r = node.getBoundingClientRect();
  if (!r.width) return;
  const el = html(`<div class="life-float ${by < 0 ? 'down' : 'up'}" aria-hidden="true">${by < 0 ? '−' : '+'}${Math.abs(by)}</div>`);
  el.style.left = `${r.left + r.width / 2}px`;
  // rises above the number, or hangs below it when the number sits at the top of the screen
  el.style.top = `${r.top < 140 ? r.bottom + 52 : r.top}px`;
  document.body.append(el);
  floats.set(key, { el, by, timer: setTimeout(() => { el.remove(); floats.delete(key); }, 1300) });
}
