// Browser-side storage: who you are, your saved decks, and table preferences.

import { indexDeck, toastErr } from './util.js';

const read = (k, d) => {
  try {
    const v = localStorage.getItem(k);
    return v == null ? d : JSON.parse(v);
  } catch {
    return d;
  }
};
const write = (k, v) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
    return true;
  } catch (e) {
    // make room by dropping saved table snapshots (they're only a safety net), then try once more
    try {
      Object.keys(localStorage).filter((x) => x.startsWith('ct.snap.')).forEach((x) => localStorage.removeItem(x));
      localStorage.setItem(k, JSON.stringify(v));
      return true;
    } catch {}
    toastErr('Your browser’s storage is full. Delete a few decks and try again.');
    return false;
  }
};

function makeId(n = 24) {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return [...a].map((b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');
}

export const store = {
  get clientId() {
    let id = read('ct.clientId', null);
    if (!id) {
      id = makeId(28);
      write('ct.clientId', id);
    }
    return id;
  },
  get name() {
    return read('ct.name', '');
  },
  set name(v) {
    write('ct.name', String(v || '').slice(0, 24));
  },

  decks() {
    const list = read('ct.decks', []);
    list.forEach(indexDeck);
    return list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  },
  deck(id) {
    return this.decks().find((d) => d.id === id) || null;
  },
  saveDeck(deck) {
    const list = read('ct.decks', []);
    const d = { ...deck, id: deck.id || makeId(10), updatedAt: Date.now() };
    delete d.notFound;
    delete d.commanderGuessed;
    const i = list.findIndex((x) => x.id === d.id);
    if (i >= 0) list[i] = d;
    else list.push(d);
    if (!write('ct.decks', list)) return null;
    indexDeck(d);
    return d;
  },
  deleteDeck(id) {
    write('ct.decks', read('ct.decks', []).filter((d) => d.id !== id));
  },

  get lastDeck() {
    return read('ct.lastDeck', null);
  },
  set lastDeck(id) {
    write('ct.lastDeck', id);
  },

  // the table you were last at, so the lobby can offer to take you back after a closed tab
  get lastRoom() {
    const r = read('ct.lastRoom', null);
    return r && Date.now() - r.t < 12 * 3600e3 ? r : null;
  },
  set lastRoom(v) {
    if (v) write('ct.lastRoom', v);
    else {
      try {
        localStorage.removeItem('ct.lastRoom');
      } catch {}
    }
  },

  settings() {
    return { showLog: true, previewSize: 300, autoUntap: true, autoDraw: true, ...read('ct.settings', {}) };
  },
  setSetting(k, v) {
    write('ct.settings', { ...this.settings(), [k]: v });
  },
};

export function deckCount(deck) {
  return (deck.commanders || []).length + (deck.cards || []).reduce((n, r) => n + r.qty, 0);
}

export function deckIdentity(deck) {
  const s = new Set();
  for (const c of deck.commanders || []) for (const x of c.identity || []) s.add(x);
  return ['W', 'U', 'B', 'R', 'G'].filter((x) => s.has(x));
}
