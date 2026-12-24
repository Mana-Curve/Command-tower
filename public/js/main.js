// Router: lobby (/), decks (/decks), and a table (/t/CODE) which shows the pre-game room or the game.

import { connect, net, joinRoom, leaveRoom } from './net.js';
import { renderLobby, renderRoom, header } from './lobby.js';
import { renderDecks } from './decks.js';
import { renderTable } from './table.js';
import { initPreview, hidePreview } from './preview.js';
import { store } from './store.js';
import { askText, toastErr, toast, closeAllModals, closeMenu } from './util.js';

const app = document.getElementById('app');
let cleanup = null;
let view = null;

function go(path) {
  history.pushState({}, '', path);
  route();
}

function show(name) {
  if (view === name && name !== 'table' && name !== 'room') return;
  if (view === name) return;
  cleanup && cleanup();
  cleanup = null;
  closeAllModals();
  closeMenu();
  hidePreview();
  view = name;
  document.body.dataset.page = name;
  document.title = name === 'decks' ? 'Your decks · Command Tower' : 'Command Tower';
  const ctx = { go, header };
  if (name === 'lobby') cleanup = renderLobby(app, ctx);
  else if (name === 'decks') cleanup = renderDecks(app, ctx);
  else if (name === 'room') cleanup = renderRoom(app, ctx);
  else if (name === 'table') cleanup = renderTable(app, ctx);
  window.scrollTo(0, 0);
}

async function ensureName() {
  if (store.name) return true;
  const name = await askText('What should we call you?', { label: 'Your name at the table', max: 24, placeholder: 'e.g. Sam' });
  if (!name) return false;
  store.name = name;
  await net.call('name', name);
  return true;
}

async function route() {
  const path = location.pathname;
  const m = path.match(/^\/t\/([A-Za-z0-9]{5})\/?$/);
  if (m) {
    const code = m[1].toUpperCase();
    if (net.room !== code) {
      if (net.room) await leaveRoom();
      if (!(await ensureName())) return go('/');
      view = null;
      show('room');
      const res = await joinRoom(code, location.search.includes('watch'));
      if (res.error) {
        toastErr(res.error);
        return go('/');
      }
    }
    show(net.state && net.state.game ? 'table' : 'room');
    return;
  }
  if (net.room) await leaveRoom();
  show(path.startsWith('/decks') ? 'decks' : 'lobby');
}

document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-link]');
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return;
  e.preventDefault();
  go(a.getAttribute('href'));
});
addEventListener('popstate', route);

net.on('state', (st) => {
  if (!net.room) return;
  const want = st.game ? 'table' : 'room';
  if (view !== want) {
    if (view === 'table' && want === 'room') toast('The game ended. You’re back at the table.');
    show(want);
  }
});
net.on('kicked', () => {
  toastErr('The host removed you from the table.');
  go('/');
});
net.on('roomGone', (msg) => {
  toastErr(msg);
  go('/');
});

initPreview();
connect();
route();
