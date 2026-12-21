// Command Tower — web server: static site, deck/card API, and the realtime table over Socket.IO.

const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');

const cards = require('./cards');
const decks = require('./decks');
const { Manager, sanitizeDeck } = require('./game');

const PORT = process.env.PORT || 3000;
const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 2e6, pingInterval: 20000, pingTimeout: 25000 });
const manager = new Manager(io);

app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));

// ---------- tiny per-IP rate limit for the card/deck API ----------
const buckets = new Map();
function limited(req, res, next) {
  const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;
  const now = Date.now();
  const b = buckets.get(ip) || { n: 0, t: now };
  if (now - b.t > 60e3) {
    b.n = 0;
    b.t = now;
  }
  b.n++;
  buckets.set(ip, b);
  if (b.n > 90) return res.status(429).json({ error: 'Too many requests. Wait a minute and try again.' });
  next();
}
setInterval(() => buckets.clear(), 10 * 60e3).unref();

const wrap = (fn) => async (req, res) => {
  try {
    res.json(await fn(req));
  } catch (e) {
    console.warn('[api]', req.path, e.message);
    res.status(400).json({ error: e.message || 'Something went wrong.' });
  }
};

app.post('/api/decks/text', limited, wrap((req) => decks.resolveText(String(req.body.text || '').slice(0, 30000), String(req.body.name || '').slice(0, 80))));
app.post('/api/decks/url', limited, wrap((req) => decks.resolveUrl(req.body.url)));
app.get('/api/precons', limited, wrap(() => decks.listPrecons()));
app.get('/api/precons/:file', limited, wrap((req) => decks.getPrecon(req.params.file)));
app.get('/api/search', limited, wrap(async (req) => ({ cards: await cards.search(req.query.q, { tokens: req.query.tokens === '1' }) })));
// Commander art for the lobby backdrop (from Scryfall, cached for a day)
const SHOWCASE = ["Atraxa, Praetors' Voice", 'The Ur-Dragon', 'Edgar Markov', 'Miirym, Sentinel Wyrm', 'Kenrith, the Returned King', 'Muldrotha, the Gravetide', 'Korvold, Fae-Cursed King', 'Tiamat', 'Lathril, Blade of the Elves', 'Wilhelt, the Rotcleaver', 'Kaalia of the Vast', 'Chulane, Teller of Tales', "Yuriko, the Tiger's Shadow", 'Prosper, Tome-Bound', 'Meren of Clan Nel Toth', 'Krenko, Mob Boss'];
let showcase = null;
let showcaseAt = 0;
app.get('/api/showcase', limited, wrap(async () => {
  if (!showcase || Date.now() - showcaseAt > 24 * 3600e3) {
    const { found } = await cards.collection(SHOWCASE.map((name) => ({ name })));
    showcase = found
      .map((f) => f.card)
      .map((c) => ({ id: c.id, name: c.name, art: c.art || (c.faces && c.faces[0].art), artist: c.artist || '', identity: c.identity || [] }))
      .filter((c) => c.art);
    showcaseAt = Date.now();
  }
  return showcase;
}));
app.get('/api/health', (req, res) => res.json({ ok: true, rooms: manager.rooms.size, mock: cards.MOCK }));

// Mana Curve (your deck-builder app) shares its Supabase project so players can import their saved decks.
// The publishable key is meant to be public; row-level security keeps each person's decks private.
const MANA_CURVE = {
  url: process.env.MANA_CURVE_SUPABASE_URL || 'https://qzbkatrulyxszpxscxfe.supabase.co',
  key: process.env.MANA_CURVE_SUPABASE_KEY || 'sb_publishable_3vdnkiFH_vb0tGl1UiQRCg_d-QAtiBC',
};
app.get('/api/config', (req, res) => {
  const local = `${req.protocol}://${req.get('host')}/mock-supabase`;
  res.json({ manaCurve: cards.MOCK ? { url: local, key: 'sb_publishable_mock' } : MANA_CURVE });
});

if (cards.MOCK) {
  app.get('/mock/:kind.svg', (req, res) => {
    res.type('image/svg+xml').set('Cache-Control', 'public, max-age=86400').send(cards.mockSvg(req.params.kind, req.query));
  });
  // A stand-in for Mana Curve's Supabase project, for offline testing: test@manacurve.app / password123
  const mockDecks = [
    { id: 'mc-1', title: 'Aesi landfall', saved_at: '2026-12-18T20:00:00Z', data: { id: 'mc-1', title: 'Aesi landfall', commanderName: 'Kenrith, the Returned King', commanderImageUrl: '/mock/card.svg?n=Kenrith&t=Legendary+Creature&c=U', bracket: 4, cards: [{ name: 'Kenrith, the Returned King', quantity: 1, zone: 'commander' }, { name: 'Sol Ring', quantity: 1, zone: 'main' }, { name: 'Cultivate', quantity: 1, zone: 'main' }, { name: 'Harmonize', quantity: 1, zone: 'main' }, { name: 'Forest', quantity: 20, zone: 'main' }, { name: 'Island', quantity: 16, zone: 'main' }, { name: 'Counterspell', quantity: 1, zone: 'sideboard' }], savedAt: '2026-12-18T20:00:00Z' } },
    { id: 'mc-2', title: 'Goblin swarm', saved_at: '2026-12-17T20:00:00Z', data: { id: 'mc-2', title: 'Goblin swarm', commanderName: 'Krenko, Mob Boss', bracket: 3, cards: [{ name: 'Krenko, Mob Boss', quantity: 1, zone: 'commander' }, { name: 'Goblin Guide', quantity: 1, zone: 'main' }, { name: 'Mountain', quantity: 30, zone: 'main' }], savedAt: '2026-12-17T20:00:00Z' } },
  ];
  app.post('/mock-supabase/auth/v1/token', (req, res) => {
    if (req.query.grant_type === 'refresh_token') return req.body.refresh_token === 'mock-refresh' ? res.json({ access_token: 'mock-access', refresh_token: 'mock-refresh', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { email: 'test@manacurve.app' } }) : res.status(400).json({ error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' });
    if (req.body.email === 'test@manacurve.app' && req.body.password === 'password123') return res.json({ access_token: 'mock-access', refresh_token: 'mock-refresh', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { email: 'test@manacurve.app' } });
    res.status(400).json({ code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials' });
  });
  app.get('/mock-supabase/rest/v1/saved_decks', (req, res) => {
    if (req.get('authorization') !== 'Bearer mock-access' || !req.get('apikey')) return res.status(401).json({ message: 'JWT expired' });
    let list = mockDecks;
    const idFilter = /^eq\.(.+)$/.exec(req.query.id || '');
    if (idFilter) list = list.filter((d) => d.id === idFilter[1]);
    res.json(list);
  });
}

const pub = path.join(__dirname, '..', 'public');
// Every deploy gets its own version stamp. The page loads its code from /v/<stamp>/..., so a new deploy
// reaches every browser at once, while unchanged code can be cached for good.
const fs = require('fs');
const BUILD = (process.env.RENDER_GIT_COMMIT || '').slice(0, 10) || crypto.createHash('sha1').update(String(Date.now())).digest('hex').slice(0, 10);
const indexHtml = fs
  .readFileSync(path.join(pub, 'index.html'), 'utf8')
  .replace('href="/css/app.css"', `href="/v/${BUILD}/css/app.css"`)
  .replace('src="/js/main.js"', `src="/v/${BUILD}/js/main.js"`);
const sendIndex = (req, res) => res.set('Cache-Control', 'no-cache').type('html').send(indexHtml);
app.get(['/', '/index.html', '/t/:code', '/decks', '/decks/*'], sendIndex);
app.use('/v/:build', (req, res, next) => {
  if (req.params.build !== BUILD) return res.redirect(302, req.originalUrl.replace(/^\/v\/[^/]+/, `/v/${BUILD}`));
  next();
}, express.static(pub, { index: false, maxAge: '365d', immutable: true }));
app.use(express.static(pub, {
  index: false,
  setHeaders(res, file) {
    res.setHeader('Cache-Control', file.endsWith('.woff2') ? 'public, max-age=2592000, immutable' : 'no-cache');
  },
}));

// ---------- realtime ----------
const pidFor = (clientId) => 'p' + crypto.createHash('sha256').update('ct:' + clientId).digest('hex').slice(0, 12);
const cleanName = (n) => String(n || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 24);

io.on('connection', (socket) => {
  const clientId = String(socket.handshake.auth?.clientId || '');
  if (clientId.length < 16 || clientId.length > 80) {
    socket.emit('fatal', 'Missing client id. Reload the page.');
    return socket.disconnect(true);
  }
  socket.data.pid = pidFor(clientId);
  socket.data.name = cleanName(socket.handshake.auth?.name) || 'Planeswalker';
  socket.data.room = null;
  socket.join('lobby');
  socket.emit('hello', { pid: socket.data.pid });
  socket.emit('rooms', manager.list());

  const ack = (cb, payload) => typeof cb === 'function' && cb(payload);
  const current = () => (socket.data.room ? manager.get(socket.data.room) : null);

  function leaveCurrent() {
    const room = current();
    if (!room) return;
    room.sockets.delete(socket);
    socket.data.room = null;
    socket.join('lobby');
    const stillHere = [...room.sockets].some((s) => s.data.pid === socket.data.pid);
    if (!stillHere) room.leave(socket.data.pid);
    room.changed();
  }

  socket.on('name', (name, cb) => {
    socket.data.name = cleanName(name) || socket.data.name;
    const room = current();
    if (room && room.members.has(socket.data.pid)) {
      room.members.get(socket.data.pid).name = socket.data.name;
      room.changed();
    }
    ack(cb, { ok: true });
  });

  socket.on('rooms:list', (cb) => ack(cb, manager.list()));

  socket.on('room:create', (opts = {}, cb) => {
    const room = manager.create({ ...opts, hostId: socket.data.pid });
    ack(cb, { code: room.id });
  });

  socket.on('room:join', ({ code, spectate } = {}, cb) => {
    const room = manager.get(code);
    if (!room) return ack(cb, { error: 'That table doesn’t exist anymore. Check the code or start a new one.' });
    if (socket.data.room && socket.data.room !== room.id) leaveCurrent();
    socket.leave('lobby');
    socket.data.room = room.id;
    socket.data.catalogVersion = -1;
    room.sockets.add(socket);
    const m = room.join(socket.data.pid, socket.data.name, !!spectate);
    if (!m.connected) {
      m.connected = true;
      room.system(`${m.name} is back`);
    }
    clearTimeout(m._dropTimer);
    socket.emit('feed:reset', room.feedFor(socket.data.pid));
    room.changed();
    room.sendState(socket);
    ack(cb, { ok: true, code: room.id });
  });

  socket.on('room:leave', (cb) => {
    leaveCurrent();
    socket.emit('rooms', manager.list());
    ack(cb, { ok: true });
  });

  socket.on('room:deck', (deck, cb) => {
    const room = current();
    const m = room && room.members.get(socket.data.pid);
    if (!m) return ack(cb, { error: 'Join a table first.' });
    if (room.game && room.game.ps[m.id]) return ack(cb, { error: 'You can’t swap decks mid-game.' });
    const clean = deck ? sanitizeDeck(deck) : null;
    if (deck && !clean) return ack(cb, { error: 'That deck looks empty.' });
    m.deck = clean;
    m.ready = false;
    if (clean) room.system(`${m.name} picked ${clean.name}`);
    room.changed();
    ack(cb, { ok: true });
  });

  socket.on('room:ready', (ready, cb) => {
    const room = current();
    const m = room && room.members.get(socket.data.pid);
    if (!m) return ack(cb, { error: 'Join a table first.' });
    m.ready = !!ready && !!m.deck;
    room.changed();
    ack(cb, { ok: true });
  });

  socket.on('room:role', (role, cb) => {
    const room = current();
    if (!room) return ack(cb, { error: 'Join a table first.' });
    const err = room.setRole(socket.data.pid, role === 'player' ? 'player' : 'spectator');
    room.changed();
    ack(cb, err ? { error: err } : { ok: true });
  });

  socket.on('room:settings', (opts = {}, cb) => {
    const room = current();
    if (!room || room.hostId !== socket.data.pid) return ack(cb, { error: 'Only the host can change table settings.' });
    if (opts.name) room.name = String(opts.name).slice(0, 40);
    if (opts.maxPlayers) room.maxPlayers = Math.max(1, Math.min(6, parseInt(opts.maxPlayers, 10) || 4));
    if (opts.startingLife) room.startingLife = Math.max(1, Math.min(999, parseInt(opts.startingLife, 10) || 40));
    if (typeof opts.listed === 'boolean') room.listed = opts.listed;
    room.changed();
    ack(cb, { ok: true });
  });

  socket.on('room:kick', (pid, cb) => {
    const room = current();
    if (!room || room.hostId !== socket.data.pid) return ack(cb, { error: 'Only the host can do that.' });
    const m = room.members.get(pid);
    if (!m || pid === socket.data.pid) return ack(cb, { error: 'Pick someone else.' });
    if (room.game && room.game.ps[pid]) {
      room.game.ps[pid].conceded = true;
      if (room.game.active === pid) room.game.beginTurn(room.game.nextPlayer(pid));
    }
    room.members.delete(pid);
    for (const s of [...room.sockets]) {
      if (s.data.pid === pid) {
        room.sockets.delete(s);
        s.data.room = null;
        s.join('lobby');
        s.emit('kicked');
      }
    }
    room.system(`${m.name} was removed by the host`);
    room.changed();
    ack(cb, { ok: true });
  });

  socket.on('room:start', (cb) => {
    const room = current();
    if (!room) return ack(cb, { error: 'Join a table first.' });
    const err = room.start(socket.data.pid);
    ack(cb, err ? { error: err } : { ok: true });
  });

  socket.on('room:end', (cb) => {
    const room = current();
    if (!room) return ack(cb, { error: 'Join a table first.' });
    const err = room.endGame(socket.data.pid);
    ack(cb, err ? { error: err } : { ok: true });
  });

  socket.on('chat', (text, cb) => {
    const room = current();
    if (!room) return ack(cb, { error: 'Join a table first.' });
    room.chat(socket.data.pid, text);
    ack(cb, { ok: true });
  });

  socket.on('act', (a, cb) => {
    const room = current();
    if (!room || !room.game) return ack(cb, { error: 'No game is running.' });
    if (!a || typeof a !== 'object' || typeof a.type !== 'string') return ack(cb, { error: 'Bad action.' });
    a._lookup = (id) => cards.cached(String(id));
    try {
      const err = room.game.act(socket.data.pid, a);
      ack(cb, err ? { error: err } : { ok: true });
    } catch (e) {
      console.error('[act]', a.type, e);
      ack(cb, { error: 'That didn’t work. Try again.' });
    }
  });

  socket.on('disconnect', () => {
    const room = current();
    if (!room) return;
    room.sockets.delete(socket);
    const pid = socket.data.pid;
    const stillHere = [...room.sockets].some((s) => s.data.pid === pid);
    if (stillHere) return;
    const m = room.members.get(pid);
    if (!m) return;
    m.connected = false;
    room.changed();
    clearTimeout(m._dropTimer);
    m._dropTimer = setTimeout(() => {
      if (m.connected) return;
      if (!room.game || !room.game.ps[pid]) {
        room.leave(pid);
        room.changed();
      } else {
        room.system(`${m.name} disconnected (their seat is kept)`);
      }
    }, 60e3);
  });
});

server.listen(PORT, () => {
  console.log(`Command Tower is running on http://localhost:${PORT}${cards.MOCK ? '  (mock card data)' : ''}`);
});
