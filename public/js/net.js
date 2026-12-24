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
      // While the connection is down (or the server is waking up) requests wait for it to come back,
      // and only then start the clock.
      const send = () => {
        const t = setTimeout(() => resolve({ error: 'The server didn’t answer. Try again.' }), 15000);
        this.socket.emit(ev, ...args, (res) => {
          clearTimeout(t);
          resolve(res || {});
        });
      };
      if (this.socket.connected) send();
      else this.socket.once('connect', send);
    });
  },
  async act(a) {
    const res = await this.call('act', a);
    if (res.error) toastErr(res.error);
    return res;
  },
};

// ---------- table snapshots: a sealed copy of the table, kept in case the server restarts ----------
const SNAP = 'ct.snap.';
const KEEP_SNAPS = 2;
function saveSnap(code, t, data) {
  try {
    localStorage.setItem(SNAP + code, t + '|' + data);
  } catch {
    // storage full: drop the older tables and try once more
    pruneSnaps(0);
    try {
      localStorage.setItem(SNAP + code, t + '|' + data);
    } catch {}
  }
  pruneSnaps(KEEP_SNAPS);
}
function pruneSnaps(keep) {
  try {
    const all = Object.keys(localStorage)
      .filter((k) => k.startsWith(SNAP))
      .map((k) => ({ k, t: +String(localStorage.getItem(k)).split('|')[0] || 0 }))
      .sort((a, b) => b.t - a.t);
    for (const { k } of all.slice(keep)) localStorage.removeItem(k);
  } catch {}
}
function readSnap(code) {
  try {
    const v = localStorage.getItem(SNAP + code);
    if (!v) return null;
    const i = v.indexOf('|');
    return { t: +v.slice(0, i), data: v.slice(i + 1) };
  } catch {
    return null;
  }
}

// Join a table; if the server lost it in a restart, hand back our sealed copy and join the rebuilt one.
async function joinOrRestore(code, spectate) {
  let res = await net.call('room:join', { code, spectate });
  if (res.error && res.gone) {
    const snap = readSnap(code);
    if (snap) {
      const r = await net.call('room:restore', { data: snap.data });
      if (r.ok) {
        res = await net.call('room:join', { code, spectate });
        if (res.ok) res.restored = true;
      }
    }
  }
  return res;
}

// the build this page was loaded from (/v/<build>/js/net.js)
const MY_BUILD = (import.meta.url.match(/\/v\/([^/]+)\//) || [])[1] || null;

export function connect() {
  // Start with long-polling and upgrade to WebSocket when the network allows it, so players
  // behind networks that block WebSockets can still join.
  const socket = io({ auth: { clientId: store.clientId, name: store.name || 'Planeswalker' }, transports: ['polling', 'websocket'], reconnectionDelayMax: 4000 });
  net.socket = socket;
  const conn = document.getElementById('conn');
  const setConn = (text, show) => {
    conn.textContent = text;
    conn.hidden = !show;
  };
  let connectedBefore = false;
  let restarting = false;
  socket.on('connect', () => {
    setConn('Reconnecting…', false);
    restarting = false;
    if (connectedBefore && net.room) {
      const code = net.room;
      joinOrRestore(code).then((r) => {
        if (r.error && net.room === code) net.emitLocal('roomGone', r.error);
      });
    }
    connectedBefore = true;
  });
  socket.on('disconnect', () => setConn(restarting ? 'Command Tower is restarting. Your table will be right back…' : 'Reconnecting…', true));
  socket.on('connect_error', () => setConn(restarting ? 'Command Tower is restarting. Your table will be right back…' : 'Reconnecting…', true));
  socket.on('server:restarting', () => {
    restarting = true;
    setConn('Command Tower is restarting. Your table will be right back…', true);
  });
  socket.on('fatal', (m) => toastErr(m));
  socket.on('hello', ({ pid, build }) => {
    net.pid = pid;
    // a new version went live: load it (once), so everyone runs the same code as the server
    if (build && MY_BUILD && build !== MY_BUILD) {
      try {
        if (sessionStorage.getItem('ct.reloadedFor') === build) return;
        sessionStorage.setItem('ct.reloadedFor', build);
      } catch {}
      setConn('Updating to the latest version…', true);
      setTimeout(() => location.reload(), 600);
    }
  });
  socket.on('snap', ({ code, t, data }) => {
    if (typeof data === 'string' && /^[A-Z0-9]{5}$/.test(code)) saveSnap(code, t, data);
  });
  socket.on('arrows', (a) => net.emitLocal('arrows', a));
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
    const lr = store.lastRoom;
    if (lr && lr.code === st.room.id && lr.name !== st.room.name) store.lastRoom = { ...lr, name: st.room.name, t: Date.now() };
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
  const res = await joinOrRestore(net.room, spectate);
  if (res.error) {
    net.room = null;
    if (store.lastRoom && store.lastRoom.code === String(code).toUpperCase()) store.lastRoom = null;
    return res;
  }
  store.lastRoom = { code: net.room, t: Date.now(), name: '' };
  return res;
}

export async function leaveRoom() {
  const code = net.room;
  // stepping away mid-game keeps your seat, so keep the way back too
  const seated = net.state && net.state.game && net.state.game.players[net.state.you] && !net.state.game.players[net.state.you].conceded && !net.state.game.winner;
  if (!seated) store.lastRoom = null;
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
