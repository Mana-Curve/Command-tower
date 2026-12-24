// Rooms and the Commander table: server-authoritative state, hidden information,
// every action a player can take, and the shared chat + game log.

const crypto = require('crypto');
const snapshots = require('./snapshots');

const BOARD = { W: 1200, H: 480, CW: 80, CH: 112 };
const SEATS = ['W', 'U', 'B', 'R', 'G', 'C'];
const ZONES = ['library', 'hand', 'battlefield', 'graveyard', 'exile', 'command'];
const PHASES = ['untap', 'upkeep', 'draw', 'main1', 'combat', 'main2', 'end'];
const PLAYER_COUNTERS = ['energy', 'experience', 'rad', 'tickets'];
const ATTACH_STEP = 22; // how far an attached card peeks out above its host
const FEED_MAX = 400;

const uid = (n = 9) => crypto.randomBytes(n).toString('base64url').slice(0, n);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const int = (v, d = 0) => (Number.isFinite(+v) ? Math.trunc(+v) : d);
const str = (v, max = 200) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function roomCode(existing) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (;;) {
    let c = '';
    for (let i = 0; i < 5; i++) c += alphabet[crypto.randomInt(alphabet.length)];
    if (!existing.has(c)) return c;
  }
}

// ---------- card data coming from browsers: keep only what we render ----------
const IMG_OK = /^(https:\/\/(cards|c1|c2|img|svgs)\.scryfall\.(io|com)\/|\/mock\/)/;
function cleanImg(u) {
  return typeof u === 'string' && IMG_OK.test(u) && u.length < 400 ? u : undefined;
}
function sanitizeCard(c) {
  if (!c || typeof c !== 'object') return null;
  const out = {
    id: str(c.id, 64),
    name: str(c.name, 140),
    mana: str(c.mana, 60) || undefined,
    type: str(c.type, 140),
    text: str(c.text, 1500) || undefined,
    power: c.power != null ? str(c.power, 6) : undefined,
    toughness: c.toughness != null ? str(c.toughness, 6) : undefined,
    loyalty: c.loyalty != null ? str(c.loyalty, 6) : undefined,
    cmc: Number.isFinite(+c.cmc) ? +c.cmc : 0,
    colors: Array.isArray(c.colors) ? c.colors.filter((x) => SEATS.includes(x)).slice(0, 5) : [],
    identity: Array.isArray(c.identity) ? c.identity.filter((x) => SEATS.includes(x)).slice(0, 5) : [],
    layout: str(c.layout, 30) || undefined,
    img: cleanImg(c.img),
    imgSmall: cleanImg(c.imgSmall),
    art: cleanImg(c.art),
    artist: str(c.artist, 80) || undefined,
    canCommand: !!c.canCommand,
    token: !!c.token,
    custom: !!c.custom,
  };
  if (Array.isArray(c.faces) && c.faces.length === 2) {
    out.faces = c.faces.map((f) => ({
      name: str(f && f.name, 140),
      mana: str(f && f.mana, 60) || undefined,
      type: str(f && f.type, 140),
      text: str(f && f.text, 1000) || undefined,
      power: f && f.power != null ? str(f.power, 6) : undefined,
      toughness: f && f.toughness != null ? str(f.toughness, 6) : undefined,
      loyalty: f && f.loyalty != null ? str(f.loyalty, 6) : undefined,
      img: cleanImg(f && f.img),
      imgSmall: cleanImg(f && f.imgSmall),
      art: cleanImg(f && f.art),
    }));
  }
  if (!out.id || !out.name) return null;
  for (const k of Object.keys(out)) if (out[k] === undefined || out[k] === false) delete out[k];
  return out;
}

function sanitizeDeck(d) {
  if (!d || typeof d !== 'object') return null;
  const commanders = (Array.isArray(d.commanders) ? d.commanders : []).slice(0, 3).map(sanitizeCard).filter(Boolean);
  const list = [];
  let count = commanders.length;
  for (const row of Array.isArray(d.cards) ? d.cards : []) {
    const card = sanitizeCard(row && row.card);
    const qty = clamp(int(row && row.qty, 1), 1, 99);
    if (!card) continue;
    if (count + qty > 300) break;
    list.push({ qty, card });
    count += qty;
  }
  const tokens = (Array.isArray(d.tokens) ? d.tokens : []).slice(0, 60).map(sanitizeCard).filter(Boolean);
  if (!list.length && !commanders.length) return null;
  return { name: str(d.name, 80) || 'Deck', commanders, cards: list, tokens, count };
}

// =====================================================================
class Room {
  constructor(manager, opts, id) {
    this.manager = manager;
    this.id = id || roomCode(manager.rooms);
    this.gamesPlayed = 0;
    this.dirty = true; // changed since the last snapshot
    this.name = str(opts.name, 40) || 'Commander table';
    this.maxPlayers = clamp(int(opts.maxPlayers, 4), 1, 6);
    this.startingLife = clamp(int(opts.startingLife, 40), 1, 999);
    this.listed = opts.listed !== false;
    this.hostId = opts.hostId;
    this.createdAt = Date.now();
    this.lastActive = Date.now();
    this.members = new Map(); // pid -> member
    this.game = null;
    this.feed = [];
    this.catalogVersion = 0;
    this.sockets = new Set();
    this._timer = null;
  }

  // ---------- membership ----------
  join(pid, name, asSpectator) {
    let m = this.members.get(pid);
    if (m) {
      m.name = name || m.name;
      return m;
    }
    const players = [...this.members.values()].filter((x) => x.role === 'player');
    const role = !asSpectator && !this.game && players.length < this.maxPlayers ? 'player' : 'spectator';
    m = { id: pid, name, role, seat: null, deck: null, ready: false, connected: true, joinedAt: Date.now() };
    if (role === 'player') m.seat = this.freeSeat();
    this.members.set(pid, m);
    this.system(`${name} ${role === 'player' ? 'sat down' : 'is watching'}`);
    if (!this.hostId || !this.members.has(this.hostId)) this.hostId = pid;
    return m;
  }

  freeSeat() {
    const taken = new Set([...this.members.values()].map((m) => m.seat));
    for (let i = 0; i < SEATS.length; i++) if (!taken.has(i)) return i;
    return null;
  }

  leave(pid) {
    const m = this.members.get(pid);
    if (!m) return;
    if (this.game && this.game.ps[pid] && !this.game.ps[pid].conceded) {
      // keep their seat in a running game so they can come back
      m.connected = false;
      this.system(`${m.name} left the table (their seat is kept)`);
    } else {
      this.members.delete(pid);
      this.system(`${m.name} left`);
    }
    if (this.hostId === pid) {
      const next = [...this.members.values()].find((x) => x.connected && x.id !== pid);
      if (next) {
        this.hostId = next.id;
        this.system(`${next.name} is now the host`);
      }
    }
  }

  setRole(pid, role) {
    const m = this.members.get(pid);
    if (!m || this.game) return 'You can’t switch seats during a game.';
    if (role === 'player') {
      const players = [...this.members.values()].filter((x) => x.role === 'player').length;
      if (m.role !== 'player' && players >= this.maxPlayers) return 'All seats are taken.';
      m.role = 'player';
      if (m.seat == null) m.seat = this.freeSeat();
    } else {
      m.role = 'spectator';
      m.seat = null;
      m.ready = false;
    }
  }

  connectedCount() {
    return [...this.members.values()].filter((m) => m.connected).length;
  }

  summary() {
    const players = [...this.members.values()].filter((m) => m.role === 'player');
    return {
      id: this.id,
      name: this.name,
      players: players.length,
      maxPlayers: this.maxPlayers,
      spectators: this.members.size - players.length,
      inGame: !!this.game,
      host: this.members.get(this.hostId)?.name || '',
      createdAt: this.createdAt,
      seats: players
        .sort((a, b) => a.seat - b.seat)
        .map((p) => {
          const c = p.deck && p.deck.commanders[0];
          return { name: p.name, color: SEATS[p.seat] || 'C', commander: c ? c.name : '', art: c ? c.art || (c.faces && c.faces[0].art) || c.img : '' };
        }),
    };
  }

  // ---------- feed (chat + log) ----------
  push(entry) {
    entry.id = uid(8);
    entry.t = Date.now();
    this.feed.push(entry);
    this.dirty = true;
    if (this.feed.length > FEED_MAX) this.feed.splice(0, this.feed.length - FEED_MAX);
    for (const s of this.sockets) {
      if (!entry.visibleTo || entry.visibleTo.includes(s.data.pid)) s.emit('feed', [entry]);
    }
    this.lastActive = Date.now();
  }
  system(text) {
    this.push({ kind: 'system', text: str(text, 300) });
  }
  chat(pid, text) {
    text = str(text, 500);
    if (!text) return;
    this.push({ kind: 'chat', who: pid, text });
  }
  log(pid, msg, extra = {}) {
    this.push({ kind: 'log', who: pid, msg, ...extra });
  }
  feedFor(pid) {
    return this.feed.filter((e) => !e.visibleTo || e.visibleTo.includes(pid)).slice(-200);
  }

  // ---------- broadcasting ----------
  changed() {
    this.lastActive = Date.now();
    this.dirty = true;
    if (this._timer) return;
    this._timer = setTimeout(() => {
      this._timer = null;
      this.broadcast();
    }, 12);
  }
  broadcast() {
    for (const s of this.sockets) this.sendState(s);
    this.manager.lobbyChanged();
  }
  sendState(s) {
    const pid = s.data.pid;
    if (this.game && s.data.catalogVersion !== this.catalogVersion) {
      s.emit('catalog', { version: this.catalogVersion, cards: this.game.catalog });
      s.data.catalogVersion = this.catalogVersion;
    }
    s.emit('state', this.viewFor(pid));
  }

  viewFor(viewer) {
    const members = [...this.members.values()].map((m) => ({
      id: m.id,
      name: m.name,
      role: m.role,
      seat: m.seat,
      color: m.seat != null ? SEATS[m.seat] : null,
      ready: m.ready,
      connected: m.connected,
      deck: m.deck
        ? {
            name: m.deck.name,
            count: m.deck.count,
            commanders: m.deck.commanders.map((c) => ({ id: c.id, name: c.name, art: c.art || (c.faces && c.faces[0].art), img: c.img || (c.faces && c.faces[0].img), identity: c.identity, artist: c.artist })),
          }
        : null,
    }));
    return {
      you: viewer,
      room: {
        id: this.id,
        name: this.name,
        hostId: this.hostId,
        maxPlayers: this.maxPlayers,
        startingLife: this.startingLife,
        listed: this.listed,
        members,
      },
      game: this.game ? this.game.viewFor(viewer) : null,
      board: BOARD,
    };
  }

  // ---------- game lifecycle ----------
  start(byPid) {
    if (byPid !== this.hostId) return 'Only the host can start the game.';
    const players = [...this.members.values()].filter((m) => m.role === 'player').sort((a, b) => a.seat - b.seat);
    if (!players.length) return 'Nobody is seated.';
    const noDeck = players.filter((p) => !p.deck);
    if (noDeck.length) return `Waiting on a deck from ${noDeck.map((p) => p.name).join(', ')}.`;
    this.game = new Game(this, players);
    this.catalogVersion++;
    players.forEach((p) => (p.ready = false));
    this.system(`Game ${++this.gamesPlayed > 1 ? this.gamesPlayed + ' ' : ''}started. ${this.members.get(this.game.active).name} goes first.`);
    this.changed();
  }

  endGame(byPid, { quiet = false } = {}) {
    if (byPid !== this.hostId) return 'Only the host can end the game.';
    if (!this.game) return;
    this.game = null;
    // drop players who left during the game
    for (const m of [...this.members.values()]) if (!m.connected) this.members.delete(m.id);
    if (!quiet) this.system('The game ended. Pick decks and start another when you’re ready.');
    this.changed();
  }

  // Same players, same decks, fresh shuffle.
  rematch(byPid) {
    if (byPid !== this.hostId) return 'Only the host can start a rematch.';
    if (this.game) this.endGame(byPid, { quiet: true });
    return this.start(byPid);
  }

  // A seat whose player has been away for a while: hand the host role to someone who is here.
  ensureHost() {
    const h = this.members.get(this.hostId);
    if (h && h.connected) return;
    const here = [...this.members.values()].filter((m) => m.connected);
    const next = here.find((m) => m.role === 'player') || here[0];
    if (next && next.id !== this.hostId) {
      this.hostId = next.id;
      this.system(`${next.name} is now the host`);
      this.changed();
    }
  }

  // After a disconnect: free a pre-game seat, or keep a seat in a running game and pass the host role on.
  scheduleDrop(pid, ms = 60e3) {
    const m = this.members.get(pid);
    if (!m) return;
    clearTimeout(m._dropTimer);
    m._dropTimer = setTimeout(() => {
      if (m.connected || this.members.get(pid) !== m) return;
      if (!this.game || !this.game.ps[pid]) {
        this.leave(pid);
      } else {
        this.system(`${m.name} disconnected (their seat is kept)`);
      }
      this.ensureHost();
      this.changed();
    }, ms);
    if (m._dropTimer.unref) m._dropTimer.unref();
  }

  // ---------- snapshots: a running table, so it can come back after a server restart ----------
  toSnapshot() {
    const dict = {};
    const ref = (c) => {
      if (c && c.id) dict[c.id] = c;
      return c && c.id;
    };
    const members = [...this.members.values()].map((m) => ({
      id: m.id,
      name: m.name,
      role: m.role,
      seat: m.seat,
      ready: m.ready,
      deck: m.deck
        ? { name: m.deck.name, count: m.deck.count, commanders: m.deck.commanders.map(ref), cards: m.deck.cards.map((r) => ({ qty: r.qty, id: ref(r.card) })), tokens: m.deck.tokens.map(ref) }
        : null,
    }));
    let game = null;
    if (this.game) {
      for (const c of Object.values(this.game.catalog)) ref(c);
      game = this.game.toJSON();
    }
    return {
      v: 1,
      t: Date.now(),
      id: this.id,
      name: this.name,
      maxPlayers: this.maxPlayers,
      startingLife: this.startingLife,
      listed: this.listed,
      hostId: this.hostId,
      createdAt: this.createdAt,
      gamesPlayed: this.gamesPlayed,
      members,
      dict,
      game,
      feed: this.feed.slice(-150),
    };
  }

  static fromSnapshot(manager, s) {
    const room = new Room(manager, { name: s.name, maxPlayers: s.maxPlayers, startingLife: s.startingLife, listed: s.listed, hostId: s.hostId }, s.id);
    room.createdAt = s.createdAt || Date.now();
    room.gamesPlayed = s.gamesPlayed || 0;
    const dict = s.dict || {};
    const card = (id) => (dict[id] ? sanitizeCard(dict[id]) : null);
    for (const m of s.members || []) {
      let deck = null;
      if (m.deck) {
        deck = {
          name: str(m.deck.name, 80) || 'Deck',
          count: int(m.deck.count),
          commanders: (m.deck.commanders || []).map(card).filter(Boolean),
          cards: (m.deck.cards || []).map((r) => ({ qty: clamp(int(r.qty, 1), 1, 99), card: card(r.id) })).filter((r) => r.card),
          tokens: (m.deck.tokens || []).map(card).filter(Boolean),
        };
      }
      room.members.set(m.id, { id: m.id, name: str(m.name, 24) || 'Planeswalker', role: m.role === 'player' ? 'player' : 'spectator', seat: Number.isInteger(m.seat) ? m.seat : null, deck, ready: !!m.ready, connected: false, joinedAt: Date.now() });
    }
    room.feed = Array.isArray(s.feed) ? s.feed.slice(-150) : [];
    if (s.game) room.game = Game.fromJSON(room, s.game, dict);
    room.catalogVersion = 1;
    return room;
  }
}

// =====================================================================
class Game {
  constructor(room, players) {
    this.room = room;
    this.order = players.map((p) => p.id);
    this.cards = new Map();
    this.zones = {};
    this.ps = {};
    this.catalog = {};
    this.round = 1;
    this.turns = 0;
    this.phase = 'main1';
    this.monarch = null;
    this.initiative = null;
    this.startedAt = Date.now();
    this.first = this.order[crypto.randomInt(this.order.length)];
    this.active = this.first;
    this.winner = null;
    for (const p of players) this.setupPlayer(p);
  }

  toJSON() {
    return {
      order: this.order,
      cards: [...this.cards.values()],
      zones: this.zones,
      ps: this.ps,
      catalog: Object.keys(this.catalog),
      round: this.round,
      turns: this.turns,
      phase: this.phase,
      monarch: this.monarch,
      initiative: this.initiative,
      startedAt: this.startedAt,
      first: this.first,
      active: this.active,
      winner: this.winner,
    };
  }

  static fromJSON(room, j, dict) {
    const g = Object.create(Game.prototype);
    g.room = room;
    g.order = j.order.map(String);
    g.cards = new Map(j.cards.map((c) => [c.id, c]));
    g.zones = j.zones;
    g.ps = j.ps;
    g.catalog = {};
    for (const id of j.catalog || []) {
      const c = dict[id] && sanitizeCard(dict[id]);
      if (c) g.catalog[id] = c;
    }
    for (const k of ['round', 'turns', 'phase', 'monarch', 'initiative', 'startedAt', 'first', 'active', 'winner']) g[k] = j[k] ?? null;
    g.round = int(g.round, 1) || 1;
    g.turns = int(g.turns, 0);
    if (!PHASES.includes(g.phase)) g.phase = 'main1';
    if (!g.order.includes(g.active)) g.active = g.order[0];
    // sanity: every id in a zone must be a known card
    for (const pid of g.order) {
      if (!g.zones[pid] || !g.ps[pid]) throw new Error('Snapshot is missing a player.');
      for (const z of ZONES) g.zones[pid][z] = (g.zones[pid][z] || []).filter((id) => g.cards.has(id));
    }
    return g;
  }

  addToCatalog(card) {
    if (!card || this.catalog[card.id]) return;
    this.catalog[card.id] = card;
    this.room.catalogVersion++;
  }

  newCard(ref, owner, zone, extra = {}) {
    const c = { id: uid(10), ref, owner, ctrl: owner, zone, x: 0, y: 0, tapped: false, faceDown: false, back: false, counters: {}, note: '', ...extra };
    this.cards.set(c.id, c);
    return c;
  }

  setupPlayer(m) {
    const pid = m.id;
    const z = (this.zones[pid] = { library: [], hand: [], battlefield: [], graveyard: [], exile: [], command: [] });
    this.ps[pid] = {
      life: this.room.startingLife,
      poison: 0,
      cmdDmg: {},
      counters: {},
      tax: {},
      mull: { count: 0, state: 'deciding', need: 0 },
      topRevealed: false,
      handReveal: null,
      conceded: false,
      prefs: { autoUntap: true, autoDraw: true },
      turnsTaken: 0,
    };
    const deck = m.deck;
    for (const card of [...deck.commanders, ...deck.cards.map((r) => r.card), ...deck.tokens]) {
      if (!this.catalog[card.id]) this.catalog[card.id] = card;
    }
    for (const cmd of deck.commanders) z.command.push(this.newCard(cmd.id, pid, 'command', { cmdr: true }).id);
    for (const row of deck.cards) for (let i = 0; i < row.qty; i++) z.library.push(this.newCard(row.card.id, pid, 'library').id);
    shuffle(z.library);
    this.draw(pid, 7, true);
  }

  // ---------- visibility ----------
  canSee(viewer, c) {
    if (c.zone === 'library') return false;
    if (c.faceDown) return viewer === (c.zone === 'battlefield' ? c.ctrl : c.owner);
    if (c.zone === 'hand') {
      if (viewer === c.owner) return true;
      const hr = this.ps[c.owner].handReveal;
      return hr === 'all' || hr === viewer;
    }
    return true;
  }
  publicRef(c) {
    return c.zone !== 'library' && c.zone !== 'hand' && !c.faceDown;
  }

  cardView(viewer, c) {
    const v = { id: c.id };
    if (this.canSee(viewer, c)) v.ref = c.ref;
    if (c.zone === 'battlefield') {
      v.x = c.x;
      v.y = c.y;
      if (c.tapped) v.tapped = true;
      if (c.owner !== c.ctrl) v.owner = c.owner;
      if (c.att) v.att = c.att;
    }
    if (c.faceDown) v.faceDown = true;
    if (c.back) v.back = true;
    if (c.token) v.token = true;
    if (c.cmdr) v.cmdr = true;
    if (c.note) v.note = c.note;
    if (Object.keys(c.counters).length) v.counters = c.counters;
    return v;
  }

  viewFor(viewer) {
    const players = {};
    for (const pid of this.order) {
      const z = this.zones[pid];
      const p = this.ps[pid];
      const zones = {};
      for (const name of ZONES) {
        if (name === 'library') continue;
        zones[name] = z[name].map((id) => this.cardView(viewer, this.cards.get(id)));
      }
      zones.library = z.library.length;
      if (p.topRevealed && z.library.length) zones.libraryTop = { id: z.library[0], ref: this.cards.get(z.library[0]).ref };
      players[pid] = {
        life: p.life,
        poison: p.poison,
        cmdDmg: p.cmdDmg,
        counters: p.counters,
        tax: p.tax,
        mull: p.mull,
        topRevealed: p.topRevealed,
        handReveal: p.handReveal,
        conceded: p.conceded,
        prefs: viewer === pid ? p.prefs : undefined,
        zones,
      };
    }
    return {
      order: this.order,
      active: this.active,
      first: this.first,
      round: this.round,
      phase: this.phase,
      monarch: this.monarch,
      initiative: this.initiative,
      startedAt: this.startedAt,
      winner: this.winner,
      catalogVersion: this.room.catalogVersion,
      players,
    };
  }

  // ---------- helpers ----------
  name(pid) {
    return this.room.members.get(pid)?.name || 'Someone';
  }
  isPlayer(pid) {
    return !!this.ps[pid];
  }
  removeFromZone(c) {
    const arr = this.zones[c.zone === 'battlefield' ? c.ctrl : c.owner][c.zone];
    const i = arr.indexOf(c.id);
    if (i >= 0) arr.splice(i, 1);
  }
  rekey(c) {
    // a card entering a hidden, shuffled zone gets a fresh id so nobody can follow it
    this.cards.delete(c.id);
    c.id = uid(10);
    this.cards.set(c.id, c);
    return c.id;
  }
  label(c, wasPublic) {
    // how this card is named in the log
    if (wasPublic || this.publicRef(c)) return { msg: '%c', refs: [c.ref] };
    return { msg: c.faceDown ? 'a face-down card' : 'a card', refs: [] };
  }

  autoPlace(pid, card) {
    const { W, H, CW, CH } = BOARD;
    const data = this.catalog[card.ref] || {};
    const isLand = /\bLand\b/.test(data.type || '') && !card.faceDown;
    const bands = isLand ? [H - CH - 12, H - CH - 100] : [14, 132, 240];
    const others = this.zones[pid].battlefield.map((id) => this.cards.get(id)).filter((c) => c && c.id !== card.id);
    for (const y of bands) {
      for (let x = 14; x <= W - CW - 10; x += 28) {
        const clash = others.some((o) => Math.abs(o.x - x) < CW * 0.86 && Math.abs(o.y - y) < CH * 0.7);
        if (!clash) return [x, y];
      }
    }
    const n = others.length;
    return [clamp(40 + (n % 12) * 22, 0, W - CW), clamp(bands[0] + (n % 5) * 12, 0, H - CH)];
  }

  // ---------- attachments (Auras, Equipment): they sit just behind their host and move with it ----------
  attachmentsOf(host) {
    if (!host || host.zone !== 'battlefield') return [];
    return this.zones[host.ctrl].battlefield.map((id) => this.cards.get(id)).filter((c) => c && c.att === host.id);
  }

  layoutAttachments(host) {
    const arr = this.zones[host.ctrl].battlefield;
    const list = this.attachmentsOf(host);
    for (const c of list) arr.splice(arr.indexOf(c.id), 1);
    arr.splice(arr.indexOf(host.id), 0, ...list.map((c) => c.id));
    const n = list.length;
    list.forEach((c, i) => {
      const k = n - i; // the last one sits closest to the host
      const up = host.y - ATTACH_STEP * k;
      c.x = host.x;
      c.y = up >= 0 ? up : clamp(host.y + ATTACH_STEP * k, 0, BOARD.H - BOARD.CH);
    });
  }

  // bring a card (and whatever is attached to it) to the front
  raise(c) {
    const arr = this.zones[c.ctrl].battlefield;
    const group = this.attachmentsOf(c).map((o) => o.id);
    for (const id of [...group, c.id]) {
      const i = arr.indexOf(id);
      if (i >= 0) arr.splice(i, 1);
    }
    arr.push(...group, c.id);
  }

  checkWinner() {
    if (this.winner || this.order.length < 2) return;
    const left = this.order.filter((x) => !this.ps[x].conceded);
    if (left.length === 1) {
      this.winner = left[0];
      this.room.system(`${this.name(left[0])} wins the game!`);
    }
  }

  // Move one card. Returns the card (with possibly a new id) or null if it ceased to exist.
  moveOne(actor, c, to, opts = {}) {
    const from = c.zone;
    const fromPid = from === 'battlefield' ? c.ctrl : c.owner;
    const wasPublic = this.publicRef(c);
    if (from === 'battlefield') {
      // whatever was attached to this card stays where it is; this card lets go of its host
      for (const o of this.attachmentsOf(c)) delete o.att;
      delete c.att;
    }
    this.removeFromZone(c);
    if (from === 'battlefield' && to !== 'battlefield') {
      c.tapped = false;
      c.counters = {};
      c.note = '';
      c.back = false;
      c.ctrl = c.owner;
      if (c.token) {
        this.cards.delete(c.id);
        return { card: null, from, wasPublic };
      }
    }
    if (from !== to && to !== 'battlefield' && to !== 'exile') c.faceDown = false;
    if (opts.faceDown != null && (to === 'battlefield' || to === 'exile')) c.faceDown = !!opts.faceDown;
    c.zone = to;
    if (to === 'battlefield') {
      const ctrl = opts.pid && this.isPlayer(opts.pid) ? opts.pid : from === 'battlefield' ? c.ctrl : actor;
      c.ctrl = ctrl;
      if (opts.xy) {
        c.x = clamp(int(opts.xy[0]), 0, BOARD.W - BOARD.CW);
        c.y = clamp(int(opts.xy[1]), 0, BOARD.H - BOARD.CH);
      } else if (from !== 'battlefield') {
        [c.x, c.y] = this.autoPlace(ctrl, c);
      }
      this.zones[ctrl].battlefield.push(c.id);
      if (c.cmdr && from === 'command') {
        const p = this.ps[c.owner];
        p.tax[c.ref] = (p.tax[c.ref] || 0) + 1;
      }
    } else {
      const arr = this.zones[c.owner][to];
      if (to === 'library') {
        this.rekey(c);
        if (opts.pos === 'bottom') arr.push(c.id);
        else if (Number.isInteger(opts.index)) arr.splice(clamp(opts.index, 0, arr.length), 0, c.id);
        else arr.unshift(c.id);
      } else if (to === 'hand' && Number.isInteger(opts.index)) {
        arr.splice(clamp(opts.index, 0, arr.length), 0, c.id);
      } else {
        arr.push(c.id);
      }
    }
    return { card: c, from, fromPid, wasPublic };
  }

  draw(pid, n, silent) {
    const z = this.zones[pid];
    let drawn = 0;
    for (let i = 0; i < n && z.library.length; i++) {
      const c = this.cards.get(z.library[0]);
      this.moveOne(pid, c, 'hand');
      drawn++;
    }
    if (!silent) this.room.log(pid, drawn === 1 ? 'drew a card' : `drew ${drawn} cards`);
    if (drawn < n && !silent) this.room.log(pid, 'tried to draw from an empty library');
    return drawn;
  }

  shuffleLibrary(pid) {
    const z = this.zones[pid];
    for (const id of [...z.library]) {
      const c = this.cards.get(id);
      const i = z.library.indexOf(id);
      z.library[i] = this.rekey(c);
    }
    shuffle(z.library);
    for (const s of this.room.sockets) if (s.data.pid === pid) s.emit('peekClose');
  }

  nextPlayer(from) {
    const n = this.order.length;
    let i = this.order.indexOf(from);
    for (let k = 0; k < n; k++) {
      i = (i + 1) % n;
      const pid = this.order[i];
      if (!this.ps[pid].conceded) return pid;
    }
    return from;
  }

  beginTurn(pid) {
    const p = this.ps[pid];
    this.active = pid;
    p.turnsTaken++;
    this.turns++;
    if (p.prefs.autoUntap) {
      for (const id of this.zones[pid].battlefield) this.cards.get(id).tapped = false;
    }
    this.phase = 'upkeep';
    const skipDraw = this.order.length === 2 && pid === this.first && p.turnsTaken === 1;
    if (p.prefs.autoDraw && !skipDraw) {
      this.draw(pid, 1, true);
      this.phase = 'main1';
    }
    this.room.log(pid, `started their turn${p.prefs.autoUntap ? ', untapped' : ''}${p.prefs.autoDraw && !skipDraw ? ' and drew a card' : ''}`, { turn: true });
  }

  // ---------- actions ----------
  act(actor, a) {
    const h = this['a_' + a.type];
    if (!h) return 'Unknown action.';
    const playerOnly = !['dice', 'coin'].includes(a.type);
    if (playerOnly && !this.isPlayer(actor)) return 'Spectators can’t do that.';
    const err = h.call(this, actor, a);
    if (!err) this.room.changed();
    return err;
  }

  own(actor, ids, { zones } = {}) {
    if (!Array.isArray(ids)) ids = [ids];
    const out = [];
    for (const id of new Set(ids.slice(0, 200).map(String))) {
      const c = this.cards.get(String(id));
      if (!c) continue;
      const controller = c.zone === 'battlefield' ? c.ctrl : c.owner;
      if (controller !== actor) continue;
      if (zones && !zones.includes(c.zone)) continue;
      out.push(c);
    }
    return out;
  }

  a_move(actor, a) {
    const to = a.to;
    if (!ZONES.includes(to)) return 'Unknown zone.';
    const cs = this.own(actor, a.ids);
    if (!cs.length) return 'You can only move cards you control.';
    const xy = a.xy && typeof a.xy === 'object' ? a.xy : {};
    const moved = [];
    for (const c of cs) {
      const oldId = c.id;
      const res = this.moveOne(actor, c, to, { xy: xy[oldId], pid: a.pid, pos: a.pos, index: Number.isInteger(a.index) ? a.index : undefined, faceDown: a.faceDown });
      moved.push({ ...res, oldId });
      if (res.card && res.card.cmdr && ['graveyard', 'exile', 'hand', 'library'].includes(to) && res.from !== to) {
        for (const s of this.room.sockets) if (s.data.pid === res.card.owner) s.emit('prompt', { kind: 'commander', id: res.card.id, ref: res.card.ref, zone: to });
      }
    }
    this.logMoves(actor, moved, to, a);
  }

  logMoves(actor, moved, to, a) {
    const zoneName = { library: 'library', hand: 'hand', battlefield: 'the battlefield', graveyard: 'graveyard', exile: 'exile', command: 'the command zone' };
    // group by source zone for compact log lines
    const groups = new Map();
    for (const m of moved) {
      if (m.from === to && to === 'battlefield' && (!a.pid || m.fromPid === a.pid)) continue; // plain repositioning
      if (m.from === to && to !== 'battlefield' && to !== 'library') continue; // reordering a hand or pile
      const k = m.from;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(m);
    }
    for (const [from, list] of groups) {
      const pub = list.filter((m) => m.card && (m.wasPublic || this.publicRef(m.card)));
      const hiddenCount = list.length - pub.length - list.filter((m) => !m.card).length;
      const tokensGone = list.filter((m) => !m.card).length;
      const parts = [];
      const refs = [];
      for (const m of pub) {
        parts.push('%c');
        refs.push(m.card.ref);
      }
      if (hiddenCount) parts.push(hiddenCount === 1 ? 'a card' : `${hiddenCount} cards`);
      if (tokensGone && !parts.length) parts.push(tokensGone === 1 ? 'a token' : `${tokensGone} tokens`);
      const what = parts.join(', ');
      let msg;
      const dest = to === 'library' ? (a.pos === 'bottom' ? 'the bottom of their library' : 'the top of their library') : to === 'battlefield' ? zoneName.battlefield : `their ${zoneName[to]}`;
      if (to === 'battlefield' && from === 'hand') msg = `played ${what}`;
      else if (to === 'battlefield' && from === 'command') msg = `cast ${what} from the command zone`;
      else if (to === 'battlefield' && a.pid && a.pid !== actor) msg = `gave control of ${what} to %p`;
      else if (from === 'hand' && to === 'graveyard') msg = `discarded ${what}`;
      else if (from === 'library' && to === 'hand') msg = `put ${what} from their library into their hand`;
      else if (tokensGone && !pub.length && !hiddenCount) msg = `removed ${what}`;
      else msg = `moved ${what} from ${from === 'battlefield' ? 'the battlefield' : 'their ' + zoneName[from]} to ${dest}`;
      if (a.faceDown && to === 'battlefield') msg += ' face down';
      this.room.log(actor, msg, { refs, pids: a.pid ? [a.pid] : undefined });
    }
  }

  // the top card of your library, straight to a zone (used when dragging off the library)
  a_moveTop(actor, a) {
    const z = this.zones[actor];
    if (!z.library.length) return 'Your library is empty.';
    if (!['battlefield', 'graveyard', 'exile', 'command', 'hand'].includes(a.to)) return 'Unknown zone.';
    const c = this.cards.get(z.library[0]);
    const res = this.moveOne(actor, c, a.to, { xy: Array.isArray(a.xy) ? a.xy : undefined, pid: a.pid, faceDown: a.faceDown });
    this.logMoves(actor, [res], a.to, a);
  }

  a_pos(actor, a) {
    const xy = a.xy && typeof a.xy === 'object' ? a.xy : {};
    const cs = this.own(actor, Object.keys(xy), { zones: ['battlefield'] });
    const moving = new Set(cs.map((c) => c.id));
    for (const c of cs) {
      const [x, y] = xy[c.id] || [];
      const nx = clamp(int(x), 0, BOARD.W - BOARD.CW);
      const ny = clamp(int(y), 0, BOARD.H - BOARD.CH);
      // attachments that weren't moved along with their host follow it
      for (const o of this.attachmentsOf(c)) {
        if (moving.has(o.id)) continue;
        o.x = clamp(o.x + nx - c.x, 0, BOARD.W - BOARD.CW);
        o.y = clamp(o.y + ny - c.y, 0, BOARD.H - BOARD.CH);
      }
      c.x = nx;
      c.y = ny;
      // dragging an attached card away from its host detaches it
      if (c.att && !moving.has(c.att)) delete c.att;
    }
    for (const c of cs) if (!c.att) this.raise(c);
  }

  a_attach(actor, a) {
    const host = this.own(actor, [a.to], { zones: ['battlefield'] })[0];
    if (!host) return 'Attach it to a card you control.';
    const cs = this.own(actor, a.ids, { zones: ['battlefield'] }).filter((c) => c.id !== host.id);
    if (!cs.length) return 'Pick a different card to attach to.';
    // one level only: if the host was attached to something, it lets go
    if (host.att && cs.some((c) => c.id === host.att)) delete host.att;
    for (const c of cs) {
      for (const o of this.attachmentsOf(c)) o.att = host.id;
      c.att = host.id;
    }
    if (host.att) {
      const outer = this.cards.get(host.att);
      delete host.att;
      if (outer) this.layoutAttachments(outer);
    }
    this.layoutAttachments(host);
    const label = (c) => (c.faceDown ? 'a face-down card' : '%c');
    const refs = [...cs.filter((c) => !c.faceDown).map((c) => c.ref), ...(host.faceDown ? [] : [host.ref])];
    this.room.log(actor, `attached ${cs.map(label).join(', ')} to ${label(host)}`, { refs });
  }

  a_detach(actor, a) {
    const cs = this.own(actor, a.ids, { zones: ['battlefield'] }).filter((c) => c.att);
    if (!cs.length) return;
    for (const c of cs) {
      const host = this.cards.get(c.att);
      delete c.att;
      c.x = clamp(c.x + Math.round(BOARD.CW * 0.7), 0, BOARD.W - BOARD.CW);
      if (host) {
        c.y = host.y;
        this.layoutAttachments(host);
      }
      this.raise(c);
    }
    const pub = cs.filter((c) => !c.faceDown);
    this.room.log(actor, `unattached ${pub.length ? pub.map(() => '%c').join(', ') : 'a card'}`, { refs: pub.map((c) => c.ref) });
  }

  // Point at something: a card on any battlefield or a player. Purely a signal: arrows for everyone, a line in the log.
  a_point(actor, a) {
    const from = this.own(actor, Array.isArray(a.from) ? a.from : [], { zones: ['battlefield'] }).slice(0, 12);
    const t = a.to && typeof a.to === 'object' ? a.to : {};
    let target;
    let what;
    const targetRefs = [];
    const pids = [];
    if (t.card) {
      const c = this.cards.get(String(t.card));
      if (!c || c.zone !== 'battlefield') return 'That card isn’t on the battlefield anymore.';
      if (from.some((f) => f.id === c.id)) return;
      target = { card: c.id };
      what = c.faceDown ? 'a face-down card' : '%c';
      if (!c.faceDown) targetRefs.push(c.ref);
      if (c.ctrl !== actor) {
        what += ' (%p)';
        pids.push(c.ctrl);
      }
    } else if (this.isPlayer(t.pid)) {
      target = { pid: t.pid };
      what = t.pid === actor ? 'themselves' : '%p';
      if (t.pid !== actor) pids.push(t.pid);
    } else return 'Pick a target.';
    for (const s of this.room.sockets) s.emit('arrows', { by: actor, from: from.map((c) => c.id), to: target });
    const many = from.length > 3;
    const src = many ? `${from.length} cards` : from.map((c) => (c.faceDown ? 'a face-down card' : '%c')).join(', ');
    const srcRefs = many ? [] : from.filter((c) => !c.faceDown).map((c) => c.ref);
    const attacking = this.phase === 'combat' && this.active === actor && target.pid && target.pid !== actor && from.length;
    const msg = attacking ? `is attacking ${what} with ${src}` : from.length ? `pointed ${src} at ${what}` : `is targeting ${what}`;
    this.room.log(actor, msg, { refs: [...srcRefs, ...targetRefs], pids, point: true });
  }

  a_tap(actor, a) {
    const cs = this.own(actor, a.ids, { zones: ['battlefield'] });
    if (!cs.length) return;
    const value = typeof a.value === 'boolean' ? a.value : !cs[0].tapped;
    const changed = cs.filter((c) => c.tapped !== value);
    changed.forEach((c) => (c.tapped = value));
    if (changed.length && !a.quiet) {
      const pub = changed.filter((c) => !c.faceDown);
      const refs = pub.slice(0, 6).map((c) => c.ref);
      const extra = changed.length - refs.length;
      const what = [...refs.map(() => '%c'), extra ? `${extra} more` : ''].filter(Boolean).join(', ');
      this.room.log(actor, `${value ? 'tapped' : 'untapped'} ${what}`, { refs });
    }
  }

  a_untapAll(actor) {
    for (const id of this.zones[actor].battlefield) this.cards.get(id).tapped = false;
    this.room.log(actor, 'untapped everything');
  }

  a_flip(actor, a) {
    const cs = this.own(actor, a.ids, { zones: ['battlefield', 'exile'] });
    for (const c of cs) {
      const wasDown = c.faceDown;
      c.faceDown = !c.faceDown;
      this.room.log(actor, wasDown ? 'turned %c face up' : 'turned a card face down', { refs: wasDown ? [c.ref] : [] });
    }
  }

  a_transform(actor, a) {
    const cs = this.own(actor, a.ids, { zones: ['battlefield', 'hand', 'graveyard', 'exile', 'command'] });
    for (const c of cs) {
      const data = this.catalog[c.ref];
      if (!data || !data.faces) continue;
      c.back = !c.back;
      if (this.publicRef(c)) this.room.log(actor, `transformed %c`, { refs: [c.ref] });
    }
  }

  a_counter(actor, a) {
    const kind = str(a.kind, 18) || '+1/+1';
    const delta = clamp(int(a.delta, 1), -99, 99);
    const cs = this.own(actor, a.ids, { zones: ['battlefield', 'exile', 'graveyard', 'command'] }).filter((c) => delta > 0 || c.counters[kind]);
    if (!cs.length) return;
    for (const c of cs) {
      const next = (c.counters[kind] || 0) + delta;
      if (next <= 0) delete c.counters[kind];
      else c.counters[kind] = Math.min(next, 999);
      // +1/+1 and -1/-1 counters cancel out
      const p = c.counters['+1/+1'] || 0;
      const m = c.counters['-1/-1'] || 0;
      if (p && m) {
        const k = Math.min(p, m);
        c.counters['+1/+1'] = p - k;
        c.counters['-1/-1'] = m - k;
        if (!c.counters['+1/+1']) delete c.counters['+1/+1'];
        if (!c.counters['-1/-1']) delete c.counters['-1/-1'];
      }
    }
    if (cs.length && !a.quiet) {
      const c = cs[0];
      this.room.log(actor, `${delta > 0 ? 'put' : 'removed'} ${Math.abs(delta)} ${kind} counter${Math.abs(delta) === 1 ? '' : 's'} ${delta > 0 ? 'on' : 'from'} ${c.faceDown ? 'a face-down card' : '%c'}${cs.length > 1 ? ` and ${cs.length - 1} more` : ''}`, { refs: c.faceDown ? [] : [c.ref] });
    }
  }

  a_note(actor, a) {
    const cs = this.own(actor, a.ids, { zones: ['battlefield'] });
    for (const c of cs) c.note = str(a.text, 40);
  }

  a_clone(actor, a) {
    const cs = this.own(actor, a.ids, { zones: ['battlefield', 'hand', 'graveyard', 'exile', 'command'] });
    for (const src of cs.slice(0, 10)) {
      const c = this.newCard(src.ref, actor, 'battlefield', { token: true, ctrl: actor });
      c.x = clamp((src.zone === 'battlefield' ? src.x : 300) + 26, 0, BOARD.W - BOARD.CW);
      c.y = clamp((src.zone === 'battlefield' ? src.y : 150) + 18, 0, BOARD.H - BOARD.CH);
      if (src.zone !== 'battlefield') [c.x, c.y] = this.autoPlace(actor, c);
      this.zones[actor].battlefield.push(c.id);
      this.room.log(actor, 'created a token copy of %c', { refs: [src.ref] });
    }
  }

  a_token(actor, a, cardsModule) {
    let ref = str(a.ref, 64);
    if (a.custom) {
      const name = str(a.custom.name, 40) || 'Token';
      const pt = str(a.custom.pt, 9);
      const [power, toughness] = pt.includes('/') ? pt.split('/').map((s) => s.trim()) : [undefined, undefined];
      const colors = Array.isArray(a.custom.colors) ? a.custom.colors.filter((x) => SEATS.slice(0, 5).includes(x)) : [];
      const type = str(a.custom.type, 60) || (power != null ? 'Token Creature' : 'Token');
      ref = 'custom-' + crypto.createHash('sha1').update([name, pt, type, colors.join('')].join('|')).digest('hex').slice(0, 12);
      this.addToCatalog({ id: ref, name, type, power, toughness, colors, identity: colors, text: str(a.custom.text, 200) || undefined, token: true, custom: true });
    } else if (!this.catalog[ref]) {
      const fromCache = a._lookup && a._lookup(ref);
      if (!fromCache) return 'That token isn’t available. Search for it again.';
      this.addToCatalog(fromCache);
    }
    const n = clamp(int(a.count, 1), 1, 30);
    const base = Array.isArray(a.xy) ? a.xy : null;
    for (let i = 0; i < n; i++) {
      const c = this.newCard(ref, actor, 'battlefield', { token: true });
      if (base) {
        c.x = clamp(int(base[0]) + i * 14, 0, BOARD.W - BOARD.CW);
        c.y = clamp(int(base[1]) + i * 10, 0, BOARD.H - BOARD.CH);
      } else [c.x, c.y] = this.autoPlace(actor, c);
      if (a.tapped) c.tapped = true;
      this.zones[actor].battlefield.push(c.id);
    }
    this.room.log(actor, `created ${n === 1 ? '' : n + ' × '}%c`, { refs: [ref] });
  }

  a_addCard(actor, a) {
    const ref = str(a.ref, 64);
    if (!this.catalog[ref]) {
      const fromCache = a._lookup && a._lookup(ref);
      if (!fromCache) return 'That card isn’t available. Search for it again.';
      this.addToCatalog(fromCache);
    }
    const to = a.to === 'battlefield' ? 'battlefield' : 'hand';
    const c = this.newCard(ref, actor, 'hand');
    this.zones[actor].hand.push(c.id);
    if (to === 'battlefield') this.moveOne(actor, c, 'battlefield');
    this.room.log(actor, `brought %c into the game from outside it (${to === 'battlefield' ? 'battlefield' : 'hand'})`, { refs: [ref] });
  }

  a_draw(actor, a) {
    this.draw(actor, clamp(int(a.n, 1), 1, 30));
  }

  a_shuffle(actor) {
    this.shuffleLibrary(actor);
    this.room.log(actor, 'shuffled their library');
  }

  a_mill(actor, a) {
    const n = clamp(int(a.n, 1), 1, 100);
    const z = this.zones[actor];
    const refs = [];
    for (let i = 0; i < n && z.library.length; i++) {
      const c = this.cards.get(z.library[0]);
      this.moveOne(actor, c, a.to === 'exile' ? 'exile' : 'graveyard', { faceDown: a.to === 'exile' ? !!a.faceDown : undefined });
      if (!c.faceDown) refs.push(c.ref);
    }
    const verb = a.to === 'exile' ? 'exiled the top' : 'milled';
    this.room.log(actor, `${verb} ${refs.length || n} card${n === 1 ? '' : 's'}${refs.length ? ': ' + refs.map(() => '%c').join(', ') : a.faceDown ? ' face down' : ''}`, { refs });
  }

  a_peek(actor, a) {
    const z = this.zones[actor];
    const all = a.n === 'all';
    const n = all ? z.library.length : clamp(int(a.n, 1), 1, 60);
    const ids = z.library.slice(0, n);
    for (const s of this.room.sockets) {
      if (s.data.pid !== actor) continue;
      s.emit('peek', { mode: all ? 'search' : 'top', cards: ids.map((id) => ({ id, ref: this.cards.get(id).ref })) });
    }
    this.room.log(actor, all ? 'is searching their library' : `looked at the top ${n} card${n === 1 ? '' : 's'} of their library`);
    return null;
  }

  a_libraryOrder(actor, a) {
    const z = this.zones[actor];
    const ids = [...new Set(Array.isArray(a.ids) ? a.ids : [])].filter((id) => z.library.includes(id));
    const rest = z.library.filter((id) => !ids.includes(id));
    if (a.pos === 'bottom') z.library = [...rest, ...ids];
    else z.library = [...ids, ...rest];
    if (ids.length && !a.quiet) this.room.log(actor, `put ${ids.length} card${ids.length === 1 ? '' : 's'} on the ${a.pos === 'bottom' ? 'bottom' : 'top'} of their library`);
  }

  a_revealTop(actor, a) {
    const p = this.ps[actor];
    p.topRevealed = typeof a.value === 'boolean' ? a.value : !p.topRevealed;
    this.room.log(actor, p.topRevealed ? 'is playing with the top card of their library revealed' : 'stopped revealing the top of their library');
  }

  a_reveal(actor, a) {
    const cs = this.own(actor, a.ids, { zones: ['hand', 'library', 'battlefield', 'exile'] });
    if (!cs.length) return;
    const to = a.to === 'all' || !this.isPlayer(a.to) ? 'all' : a.to;
    const refs = cs.map((c) => c.ref);
    const visibleTo = to === 'all' ? undefined : [actor, to];
    for (const s of this.room.sockets) {
      if (s.data.pid === actor) continue;
      if (to !== 'all' && s.data.pid !== to) continue;
      s.emit('reveal', { from: actor, refs });
    }
    this.room.log(actor, `revealed ${refs.map(() => '%c').join(', ')}${to === 'all' ? '' : ' to %p'}`, { refs, pids: to === 'all' ? undefined : [to], visibleTo });
    if (to !== 'all') {
      const others = [...new Set([...this.order, ...this.room.members.keys()])].filter((p) => p !== actor && p !== to);
      if (others.length) this.room.log(actor, `revealed ${cs.length} card${cs.length === 1 ? '' : 's'} to %p`, { pids: [to], visibleTo: others });
    }
  }

  a_revealTopOnce(actor) {
    const z = this.zones[actor];
    if (!z.library.length) return 'Your library is empty.';
    return this.a_reveal(actor, { ids: [z.library[0]], to: 'all' });
  }

  a_handReveal(actor, a) {
    const p = this.ps[actor];
    const to = a.to === 'all' ? 'all' : this.isPlayer(a.to) && a.to !== actor ? a.to : null;
    p.handReveal = to;
    if (to === 'all') this.room.log(actor, 'is playing with their hand revealed');
    else if (to) this.room.log(actor, 'is showing their hand to %p', { pids: [to] });
    else this.room.log(actor, 'hid their hand again');
  }

  a_life(actor, a) {
    const p = this.ps[actor];
    const before = p.life;
    if (a.value != null) p.life = clamp(int(a.value), -999, 9999);
    else p.life = clamp(p.life + clamp(int(a.delta), -999, 999), -999, 9999);
    if (p.life !== before) this.room.log(actor, `life ${before} → ${p.life}`, { life: true });
  }

  a_poison(actor, a) {
    const p = this.ps[actor];
    p.poison = clamp(p.poison + clamp(int(a.delta), -20, 20), 0, 99);
    this.room.log(actor, `now has ${p.poison} poison counter${p.poison === 1 ? '' : 's'}`);
  }

  a_cmdDmg(actor, a) {
    const p = this.ps[actor];
    const key = str(a.source, 100);
    const [srcPid, ref] = key.split(':');
    if (!this.isPlayer(srcPid) || !this.catalog[ref]) return 'Unknown commander.';
    const delta = clamp(int(a.delta), -40, 40);
    const before = p.cmdDmg[key] || 0;
    const next = clamp(before + delta, 0, 999);
    if (next === before) return;
    if (next) p.cmdDmg[key] = next;
    else delete p.cmdDmg[key];
    if (a.adjustLife !== false) p.life = clamp(p.life - (next - before), -999, 9999);
    this.room.log(actor, `has taken ${next} commander damage from %c (%p)`, { refs: [ref], pids: [srcPid] });
  }

  a_pcounter(actor, a) {
    const kind = PLAYER_COUNTERS.includes(a.kind) ? a.kind : null;
    if (!kind) return 'Unknown counter.';
    const p = this.ps[actor];
    const next = clamp((p.counters[kind] || 0) + clamp(int(a.delta), -50, 50), 0, 999);
    if (next) p.counters[kind] = next;
    else delete p.counters[kind];
    this.room.log(actor, `now has ${next} ${kind}`);
  }

  a_tax(actor, a) {
    const p = this.ps[actor];
    const ref = str(a.ref, 64);
    if (!this.catalog[ref]) return;
    p.tax[ref] = clamp((p.tax[ref] || 0) + clamp(int(a.delta), -5, 5), 0, 50);
    this.room.log(actor, `set commander tax for %c to {${p.tax[ref] * 2}}`, { refs: [ref] });
  }

  a_monarch(actor, a) {
    const target = a.pid === null ? null : this.isPlayer(a.pid) ? a.pid : actor;
    const key = a.kind === 'initiative' ? 'initiative' : 'monarch';
    this[key] = target;
    if (target) this.room.log(actor, `${key === 'monarch' ? 'made %p the monarch' : 'gave %p the initiative'}`, { pids: [target] });
    else this.room.log(actor, `cleared the ${key}`);
  }

  a_giveControl(actor, a) {
    if (!this.isPlayer(a.pid)) return 'Pick a player.';
    const cs = this.own(actor, a.ids, { zones: ['battlefield'] });
    if (!cs.length) return;
    const moved = [];
    for (const c of cs) {
      const xy = [c.x, c.y];
      const res = this.moveOne(actor, c, 'battlefield', { pid: a.pid, xy });
      moved.push(res);
    }
    this.room.log(actor, `gave control of ${cs.map((c) => (c.faceDown ? 'a face-down card' : '%c')).join(', ')} to %p`, { refs: cs.filter((c) => !c.faceDown).map((c) => c.ref), pids: [a.pid] });
  }

  a_passTurn(actor) {
    const activeAway = this.room.members.get(this.active)?.connected === false;
    if (actor !== this.active && actor !== this.room.hostId && !activeAway) return 'It’s not your turn.';
    const next = this.nextPlayer(this.active);
    const order = this.order.filter((p) => !this.ps[p].conceded);
    if (order.indexOf(next) <= order.indexOf(this.active)) this.round++;
    if (actor !== this.active) this.room.log(actor, `ended ${this.name(this.active)}’s turn for them`);
    this.beginTurn(next);
  }

  a_phase(actor, a) {
    if (actor !== this.active) return 'Only the active player changes the phase.';
    if (!PHASES.includes(a.phase)) return;
    this.phase = a.phase;
  }

  a_prefs(actor, a) {
    const p = this.ps[actor];
    if (typeof a.autoUntap === 'boolean') p.prefs.autoUntap = a.autoUntap;
    if (typeof a.autoDraw === 'boolean') p.prefs.autoDraw = a.autoDraw;
  }

  a_mulligan(actor) {
    const p = this.ps[actor];
    if (p.mull.state !== 'deciding') return 'You’ve already kept your hand.';
    const z = this.zones[actor];
    for (const id of [...z.hand]) this.moveOne(actor, this.cards.get(id), 'library');
    this.shuffleLibrary(actor);
    p.mull.count++;
    this.draw(actor, 7, true);
    this.room.log(actor, `took a mulligan (${p.mull.count})`);
  }

  a_keep(actor) {
    const p = this.ps[actor];
    if (p.mull.state !== 'deciding') return;
    const free = this.order.length > 2 ? 1 : 0;
    const need = Math.max(0, p.mull.count - free);
    if (need > 0) {
      p.mull.state = 'bottoming';
      p.mull.need = Math.min(need, this.zones[actor].hand.length);
    } else {
      p.mull.state = 'done';
      this.room.log(actor, `kept ${this.zones[actor].hand.length} cards`);
    }
  }

  a_bottom(actor, a) {
    const p = this.ps[actor];
    if (p.mull.state !== 'bottoming') return;
    const cs = this.own(actor, a.ids, { zones: ['hand'] });
    if (cs.length !== p.mull.need) return `Pick exactly ${p.mull.need} card${p.mull.need === 1 ? '' : 's'}.`;
    for (const c of cs) this.moveOne(actor, c, 'library', { pos: 'bottom' });
    p.mull.state = 'done';
    p.mull.need = 0;
    this.room.log(actor, `kept ${this.zones[actor].hand.length} cards after putting ${cs.length} on the bottom`);
  }

  a_concede(actor) {
    const p = this.ps[actor];
    if (p.conceded) return;
    p.conceded = true;
    this.room.log(actor, 'conceded');
    if (this.active === actor) this.beginTurn(this.nextPlayer(actor));
    this.checkWinner();
  }

  a_dice(actor, a) {
    const sides = [2, 4, 6, 8, 10, 12, 20, 100].includes(int(a.sides)) ? int(a.sides) : 6;
    const count = clamp(int(a.count, 1), 1, 10);
    const rolls = Array.from({ length: count }, () => crypto.randomInt(sides) + 1);
    const msg = sides === 2 ? `flipped a coin: ${rolls.map((r) => (r === 1 ? 'heads' : 'tails')).join(', ')}` : `rolled ${count > 1 ? count : 'a'} d${sides}: ${rolls.join(', ')}${count > 1 ? ` (total ${rolls.reduce((x, y) => x + y, 0)})` : ''}`;
    this.room.log(actor, msg, { dice: true });
  }

  a_randomPlayer(actor) {
    const alive = this.order.filter((p) => !this.ps[p].conceded);
    const pick = alive[crypto.randomInt(alive.length)];
    this.room.log(actor, 'picked a random player: %p', { pids: [pick], dice: true });
  }
}

// =====================================================================
class Manager {
  constructor(io) {
    this.io = io;
    this.rooms = new Map();
    this._lobbyTimer = null;
    setInterval(() => this.sweep(), 5 * 60e3).unref();
    setInterval(() => this.flushSnapshots(), 5e3).unref();
  }
  create(opts) {
    const room = new Room(this, opts);
    this.rooms.set(room.id, room);
    this.lobbyChanged();
    return room;
  }
  get(code) {
    return this.rooms.get(String(code || '').toUpperCase().trim());
  }
  list() {
    return [...this.rooms.values()]
      .filter((r) => r.listed && r.connectedCount() > 0)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((r) => r.summary());
  }
  lobbyChanged() {
    if (this._lobbyTimer) return;
    this._lobbyTimer = setTimeout(() => {
      this._lobbyTimer = null;
      this.io.to('lobby').emit('rooms', this.list());
    }, 300);
  }
  sweep() {
    const now = Date.now();
    for (const [id, r] of this.rooms) {
      if (r.connectedCount() === 0 && now - r.lastActive > 45 * 60e3) this.rooms.delete(id);
    }
    this.lobbyChanged();
  }

  // Hand everyone at a table a sealed copy of it. Runs every few seconds for tables that changed
  // (at most every 12s each), and for every table right before the server shuts down.
  flushSnapshots(force = false) {
    const now = Date.now();
    for (const r of this.rooms.values()) {
      if (!r.sockets.size || !r.members.size) continue;
      if (!force && (!r.dirty || now - (r.lastSnap || 0) < 12e3)) continue;
      r.dirty = false;
      r.lastSnap = now;
      let data;
      try {
        data = snapshots.seal(r.toSnapshot());
      } catch (e) {
        console.error('[snapshot]', r.id, e);
        continue;
      }
      for (const s of r.sockets) s.emit('snap', { code: r.id, t: now, data });
    }
  }

  // Rebuild a table from a snapshot a player handed back. Returns the room (existing or restored).
  restore(data) {
    const snap = snapshots.open(data); // throws if it was altered or sealed under another key
    if (!snap || snap.v !== 1 || !/^[A-Z0-9]{5}$/.test(snap.id)) throw new Error('That snapshot isn’t readable.');
    if (Date.now() - snap.t > 36 * 3600e3) throw new Error('That table is too old to bring back.');
    const existing = this.rooms.get(snap.id);
    if (existing) return existing;
    const room = Room.fromSnapshot(this, snap);
    this.rooms.set(room.id, room);
    room.restoredAt = Date.now();
    room.system('The server restarted. This table was brought back exactly as it was.');
    for (const m of room.members.values()) room.scheduleDrop(m.id, 3 * 60e3);
    room.lastSnap = 0;
    this.lobbyChanged();
    return room;
  }
}

module.exports = { Manager, Room, Game, BOARD, SEATS, sanitizeDeck, sanitizeCard, uid };
