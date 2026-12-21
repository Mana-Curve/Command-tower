// The realtime connection: one Socket.IO socket, the latest table state, and the feed.

import { store } from './store.js';
import { indexCards, toastErr } from './util.js';

const listeners = new Map();
export const net = {
  socket: null,
  pid: null,
  state: null,
  catalog: {},
  feed: [],
  rooms: [],
  room: null, // code of the table we're at
  on(ev, fn) {
    if (!listeners.has(ev)) listeners.set(ev, new Set());
    listeners.get(ev).add(fn);
    return () => listeners.get(ev).delete(fn);
  },
  emitLocal(ev, data) {
    for (const fn of listeners.get(ev) || []) {
      try {
        fn(data);
      } catch (e) {
        console.error(e);
      }
    }
  },
  call(ev, ...args) {
    return new Promise((resolve) => {
      if (!this.socket) return resolve({ error: 'Not connected yet. Try again in a moment.' });
      // Socket.IO buffers emits until the connection is up, so early calls just wait.
      const t = setTimeout(() => resolve({ error: 'The server didn’t answer. Try again.' }), 10000);
      this.socket.emit(ev, ...args, (res) => {
        clearTimeout(t);
        resolve(res || {});
      });
    });
  },
  async act(a) {
    const res = await this.call('act', a);
    if (res.error) toastErr(res.error);
    return res;
  },
};

export function connect() {
  // Start with long-polling and upgrade to WebSocket when the network allows it, so players
  // behind networks that block WebSockets can still join.
  const socket = io({ auth: { clientId: store.clientId, name: store.name || 'Planeswalker' }, transports: ['polling', 'websocket'] });
  net.socket = socket;
  const conn = document.getElementById('conn');
  let connectedBefore = false;
  socket.on('connect', () => {
    conn.hidden = true;
    if (connectedBefore && net.room) net.call('room:join', { code: net.room }).then((r) => r.error && net.emitLocal('roomGone', r.error));
    connectedBefore = true;
  });
  socket.on('disconnect', () => {
    conn.hidden = false;
  });
  socket.on('connect_error', () => {
    conn.hidden = false;
  });
  socket.on('fatal', (m) => toastErr(m));
  socket.on('hello', ({ pid }) => (net.pid = pid));
  socket.on('rooms', (rooms) => {
    net.rooms = rooms;
    net.emitLocal('rooms', rooms);
  });
  socket.on('catalog', ({ cards }) => {
    net.catalog = cards;
    indexCards(Object.values(cards));
    net.emitLocal('catalog', cards);
  });
  socket.on('state', (st) => {
    if (!net.room || st.room.id !== net.room) return;
    net.state = st;
    net.emitLocal('state', st);
  });
  socket.on('feed:reset', (entries) => {
    net.feed = entries;
    net.emitLocal('feed', { reset: true, entries });
  });
  socket.on('feed', (entries) => {
    net.feed.push(...entries);
    if (net.feed.length > 500) net.feed.splice(0, net.feed.length - 500);
    net.emitLocal('feed', { entries });
  });
  for (const ev of ['peek', 'peekClose', 'reveal', 'prompt']) socket.on(ev, (d) => net.emitLocal(ev, d));
  socket.on('kicked', () => {
    net.room = null;
    net.state = null;
    net.emitLocal('kicked');
  });
}

export async function joinRoom(code, spectate = false) {
  net.room = String(code).toUpperCase();
  net.state = null;
  net.feed = [];
  const res = await net.call('room:join', { code: net.room, spectate });
  if (res.error) {
    net.room = null;
    return res;
  }
  return res;
}

export async function leaveRoom() {
  const code = net.room;
  net.room = null;
  net.state = null;
  net.feed = [];
  if (code) await net.call('room:leave');
}

export function member(pid) {
  return net.state && net.state.room.members.find((m) => m.id === pid);
}
export function nameOf(pid) {
  return (member(pid) || {}).name || 'Someone';
}
export function seatOf(pid) {
  return (member(pid) || {}).color || 'C';
}
