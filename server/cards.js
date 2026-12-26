// Card data: Scryfall lookups (with a polite request queue and an in-memory cache),
// normalization into the small card shape the table uses, and a mock mode for offline work.

const MOCK = process.env.MOCK_CARDS === '1';
const SCRYFALL = 'https://api.scryfall.com';
const HEADERS = {
  'User-Agent': 'CommandTower/1.0 (private Commander table for friends)',
  Accept: 'application/json;q=0.9,*/*;q=0.8',
};

// ---------- polite request queue (Scryfall asks for ~10 requests/second max) ----------
let queue = Promise.resolve();
let lastRequest = 0;
function scheduled(fn) {
  const run = queue.then(async () => {
    const wait = Math.max(0, lastRequest + 110 - Date.now());
    if (wait) await new Promise((r) => setTimeout(r, wait));
    lastRequest = Date.now();
    return fn();
  });
  queue = run.catch(() => {});
  return run;
}

async function sfFetch(path, opts = {}) {
  return scheduled(async () => {
    const res = await fetch(SCRYFALL + path, {
      ...opts,
      headers: { ...HEADERS, ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
      signal: AbortSignal.timeout(15000),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok && res.status !== 404) {
      const msg = body && body.details ? body.details : `Scryfall answered ${res.status}`;
      throw new Error(msg);
    }
    return { status: res.status, body };
  });
}

// ---------- cache ----------
const byId = new Map();
const byName = new Map();
const MAX_CACHE = 30000;
function remember(card) {
  if (!card) return card;
  if (byId.size > MAX_CACHE) {
    byId.clear();
    byName.clear();
  }
  byId.set(card.id, card);
  byName.set(card.name.toLowerCase(), card);
  if (card.faces) byName.set(card.faces[0].name.toLowerCase(), card);
  return card;
}
function cached(id) {
  return byId.get(id) || null;
}

// ---------- normalization ----------
function pickImg(uris) {
  if (!uris) return {};
  return { img: uris.normal || uris.large || uris.small, imgSmall: uris.small || uris.normal, art: uris.art_crop };
}

function canCommand(type, text) {
  const t = (type || '').toLowerCase();
  const x = (text || '').toLowerCase();
  return (
    (t.includes('legendary') && (t.includes('creature') || t.includes('vehicle') || t.includes('spacecraft'))) ||
    x.includes('can be your commander') ||
    t.includes('background')
  );
}

function normalize(sc) {
  if (!sc || sc.object !== 'card') return null;
  const faces = Array.isArray(sc.card_faces) ? sc.card_faces : null;
  const facesHaveImages = faces && faces.every((f) => f.image_uris);
  const front = faces ? faces[0] : sc;
  const base = sc.image_uris ? pickImg(sc.image_uris) : facesHaveImages ? pickImg(faces[0].image_uris) : {};
  const text = faces && !facesHaveImages ? faces.map((f) => f.oracle_text).join('\n//\n') : front.oracle_text || sc.oracle_text || '';
  const type = sc.type_line || front.type_line || '';
  const card = {
    id: sc.id,
    name: sc.name,
    mana: sc.mana_cost ?? front.mana_cost ?? '',
    type,
    text,
    power: front.power ?? sc.power,
    toughness: front.toughness ?? sc.toughness,
    loyalty: front.loyalty ?? sc.loyalty,
    cmc: sc.cmc || 0,
    colors: sc.colors || front.colors || [],
    identity: sc.color_identity || [],
    layout: sc.layout,
    ...base,
    artist: sc.artist || front.artist,
    canCommand: canCommand(front.type_line || type, front.oracle_text || text),
    token: /token|emblem/i.test(sc.layout || '') || /\bToken\b|\bEmblem\b/.test(type),
  };
  if (facesHaveImages) {
    card.faces = faces.map((f) => ({
      name: f.name,
      mana: f.mana_cost || '',
      type: f.type_line || '',
      text: f.oracle_text || '',
      power: f.power,
      toughness: f.toughness,
      loyalty: f.loyalty,
      ...pickImg(f.image_uris),
    }));
  }
  if (Array.isArray(sc.all_parts)) {
    const tokens = sc.all_parts.filter((p) => p.component === 'token' && p.id !== sc.id).map((p) => p.id);
    if (tokens.length) card.tokenIds = [...new Set(tokens)];
  }
  // strip undefined to keep payloads small
  for (const k of Object.keys(card)) if (card[k] === undefined || card[k] === '') delete card[k];
  return card;
}

// ---------- mock mode (no network): generated cards with SVG faces ----------
const MOCK_TYPES = [
  [/^(forest|island|swamp|mountain|plains|wastes)$/i, 'Basic Land — $1'],
  [/(tower|temple|grove|land|tomb|fountain|orchard|passage|sanctum|citadel|vista|strand|catacomb|crypt)$/i, 'Land'],
  [/(ring|signet|talisman|sphere|stone|locket|vault|altar|orb|crown|helm)$/i, 'Artifact'],
  [/(wrath|growth|counterspell|bolt|rites|path|swords|cultivate|tutor|harmonize|order|deny|decree)$/i, 'Instant'],
];
const mockColors = ['W', 'U', 'B', 'R', 'G'];
function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
function mockCard(name, opts = {}) {
  const clean = name.trim();
  const h = hash(clean.toLowerCase());
  let type = 'Creature — Wizard';
  for (const [re, t] of MOCK_TYPES) if (re.test(clean)) type = t.replace('$1', clean);
  if (opts.legendary) type = 'Legendary Creature — Human Advisor';
  if (opts.token) type = 'Token Creature — ' + clean.split(' ').pop();
  const color = /land|artifact/i.test(type) ? [] : [mockColors[h % 5]];
  const id = 'mock-' + h.toString(16);
  const q = new URLSearchParams({ n: clean, t: type, c: color.join('') || 'C' }).toString();
  const card = {
    id,
    name: clean,
    mana: /land/i.test(type) ? '' : `{${(h % 4) + 1}}{${color[0] || 'C'}}`,
    type,
    text: /creature/i.test(type) ? 'Mock card text. Real card data loads from Scryfall when the server can reach it.' : '',
    power: /creature/i.test(type) ? String(h % 5 + 1) : undefined,
    toughness: /creature/i.test(type) ? String((h >> 3) % 5 + 1) : undefined,
    cmc: (h % 4) + 2,
    colors: color,
    identity: (/^(atraxa|the ur-dragon|muldrotha|lathril)/i.exec(clean) || [])[1] ? { atraxa: ['W', 'U', 'B', 'G'], 'the ur-dragon': ['W', 'U', 'B', 'R', 'G'], muldrotha: ['U', 'B', 'G'], lathril: ['B', 'G'] }[/^(atraxa|the ur-dragon|muldrotha|lathril)/i.exec(clean)[1].toLowerCase()] : color,
    layout: opts.token ? 'token' : 'normal',
    img: '/mock/card.svg?' + q,
    imgSmall: '/mock/card.svg?' + q,
    art: '/mock/art.svg?' + q,
    canCommand: opts.legendary || false,
    token: !!opts.token,
  };
  if (/^(delver|huntmaster)/i.test(clean)) {
    card.faces = [
      { name: clean, type, img: card.img, imgSmall: card.imgSmall, art: card.art },
      { name: clean + ' (back)', type: 'Creature — Horror', img: card.img.replace('c=', 'c=B&x='), imgSmall: card.img.replace('c=', 'c=B&x=') },
    ];
  }
  if (/^(Atraxa|Krenko|Edgar|Kenrith|Ur-Dragon|Miirym|Meren|Prosper|Lathril|Wilhelt|Kaalia)/i.test(clean)) {
    card.type = 'Legendary Creature — Commander';
    card.canCommand = true;
  }
  if (/krenko|wilhelt|edgar/i.test(clean)) card.tokenIds = [mockCard('Goblin', { token: true }).id];
  for (const k of Object.keys(card)) if (card[k] === undefined) delete card[k];
  return remember(card);
}

function mockSvg(kind, q) {
  const esc = (s) => String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const fills = { W: '#e8dfc0', U: '#5b8fc4', B: '#6f6475', R: '#c8604f', G: '#5f9a63', C: '#a8a39a' };
  const fill = fills[(q.c || 'C')[0]] || fills.C;
  const h = hash(q.n || '');
  const skies = { W: ['#f6e3b0', '#c98d5a'], U: ['#3d6fb8', '#0e1d3d'], B: ['#5a3d73', '#120b1c'], R: ['#e0663f', '#3a0f12'], G: ['#4f9a6a', '#0d2a1c'], C: ['#8f8aa0', '#1d1a26'] };
  const [sky1, sky2] = skies[(q.c || 'C')[0]] || skies.C;
  const art = (w, hh) => `<defs><linearGradient id="s${h}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${sky1}"/><stop offset="1" stop-color="${sky2}"/></linearGradient><radialGradient id="g${h}" cx=".${30 + (h % 50)}" cy=".3" r=".5"><stop offset="0" stop-color="#fff" stop-opacity=".55"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs><rect width="${w}" height="${hh}" fill="url(#s${h})"/><rect width="${w}" height="${hh}" fill="url(#g${h})"/><path d="M0 ${hh * 0.72} L${w * 0.18} ${hh * 0.5} L${w * 0.34} ${hh * 0.66} L${w * 0.55} ${hh * 0.38} L${w * 0.76} ${hh * 0.62} L${w} ${hh * 0.48} L${w} ${hh} L0 ${hh}Z" fill="#000" opacity=".35"/><path d="M0 ${hh * 0.86} L${w * 0.3} ${hh * 0.7} L${w * 0.62} ${hh * 0.84} L${w} ${hh * 0.72} L${w} ${hh} L0 ${hh}Z" fill="#000" opacity=".45"/><circle cx="${w * (0.3 + (h % 40) / 100)}" cy="${hh * 0.58}" r="${hh * 0.09}" fill="#000" opacity=".5"/>`;
  if (kind === 'art') {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300">${art(400, 300)}</svg>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 488 680"><rect width="488" height="680" rx="24" fill="#111"/><rect x="18" y="18" width="452" height="644" rx="14" fill="${fill}"/><rect x="34" y="34" width="420" height="48" rx="8" fill="#f4efe6"/><text x="48" y="66" font-family="Georgia" font-size="24" font-weight="bold" fill="#111">${esc(q.n).slice(0, 26)}</text><svg x="34" y="92" width="420" height="300" viewBox="0 0 420 300">${art(420, 300)}</svg><rect x="34" y="400" width="420" height="38" rx="6" fill="#f4efe6"/><text x="46" y="426" font-family="Georgia" font-size="19" fill="#111">${esc(q.t).slice(0, 34)}</text><rect x="34" y="446" width="420" height="196" fill="#f4efe6"/><text x="50" y="486" font-family="Georgia" font-size="18" fill="#333">Mock card for offline testing</text></svg>`;
}

// ---------- public API ----------

// identifiers: [{ id } | { name } | { set, collector_number }]
// returns { found: Map(key -> card), notFound: [identifier] }
async function collection(identifiers) {
  const found = [];
  const notFound = [];
  if (MOCK) {
    for (const ident of identifiers) {
      if (ident.id && byId.has(ident.id)) found.push({ ident, card: byId.get(ident.id) });
      else if (ident.name) found.push({ ident, card: mockCard(ident.name) });
      else notFound.push(ident);
    }
    return { found, notFound };
  }
  const todo = [];
  for (const ident of identifiers) {
    const hit = ident.id ? byId.get(ident.id) : ident.name && !ident.set ? byName.get(ident.name.toLowerCase()) : null;
    if (hit) found.push({ ident, card: hit });
    else todo.push(ident);
  }
  for (let i = 0; i < todo.length; i += 75) {
    const batch = todo.slice(i, i + 75);
    const { body } = await sfFetch('/cards/collection', { method: 'POST', body: JSON.stringify({ identifiers: batch }) });
    const data = (body && body.data) || [];
    const pending = [...batch];
    const unmatched = [];
    for (const sc of data) {
      const card = remember(normalize(sc));
      if (!card) continue;
      const idx = pending.findIndex((ident) => matches(ident, sc));
      if (idx >= 0) found.push({ ident: pending.splice(idx, 1)[0], card });
      else unmatched.push(card);
    }
    // Anything Scryfall found under a spelling we didn't predict (accents, alternate names):
    // it returns cards in request order, so hand them to the earliest identifiers still waiting.
    const missingNames = new Set(((body && body.not_found) || []).map((m) => JSON.stringify(m)));
    for (const card of unmatched) {
      const idx = pending.findIndex((ident) => !missingNames.has(JSON.stringify(ident)));
      if (idx >= 0) found.push({ ident: pending.splice(idx, 1)[0], card });
    }
    notFound.push(...pending);
  }
  return { found, notFound };
}

const lc = (s) => String(s || '').toLowerCase();
function matches(ident, sc) {
  if (ident.id) return sc.id === ident.id;
  if (ident.set) return lc(sc.set) === lc(ident.set) && lc(sc.collector_number) === lc(ident.collector_number);
  if (ident.name) {
    const n = lc(ident.name);
    if (lc(sc.name) === n) return true;
    if (Array.isArray(sc.card_faces) && sc.card_faces.some((f) => lc(f.name) === n)) return true;
    return lc(sc.name).startsWith(n + ' // ');
  }
  return false;
}

async function fuzzyNamed(name) {
  if (MOCK) return mockCard(name);
  const hit = byName.get(name.toLowerCase());
  if (hit) return hit;
  const { status, body } = await sfFetch('/cards/named?fuzzy=' + encodeURIComponent(name));
  if (status === 404) return null;
  return remember(normalize(body));
}

async function byIds(ids) {
  const { found } = await collection(ids.map((id) => ({ id })));
  return found.map((f) => f.card);
}

async function search(q, { tokens = false } = {}) {
  q = String(q || '').slice(0, 200).trim();
  if (!q) return [];
  if (MOCK) {
    const names = tokens ? ['Goblin', 'Treasure', 'Soldier', 'Zombie', 'Spirit', 'Clue', 'Food'] : [q, q + ' Adept', q + ' Ring'];
    return names.filter((n) => !tokens || n.toLowerCase().includes(q.toLowerCase()) || q === '*').map((n) => mockCard(n, { token: tokens }));
  }
  const query = tokens ? `(t:token or t:emblem) ${q === '*' ? '' : q}`.trim() : q;
  const { status, body } = await sfFetch(
    '/cards/search?' + new URLSearchParams({ q: query, unique: tokens ? 'art' : 'cards', order: 'name', include_extras: tokens ? 'true' : 'false' })
  );
  if (status === 404 || !body || !body.data) return [];
  return body.data.slice(0, 60).map((sc) => remember(normalize(sc))).filter(Boolean);
}

module.exports = { MOCK, collection, fuzzyNamed, byIds, search, cached, normalize, mockSvg, mockCard };
