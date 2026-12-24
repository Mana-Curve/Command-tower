// Deck import: plain-text decklists (Moxfield, Archidekt, MTGO, Arena, EDHREC exports),
// Moxfield / Archidekt links, and Commander precons from MTGJSON.

const cards = require('./cards');

const UA = { 'User-Agent': 'CommandTower/1.0 (private Commander table for friends)', Accept: 'application/json' };

// ---------- text parsing ----------
const HEADER = /^(commanders?|command zone|commander zone|deck|main ?deck|mainboard|main|library|sideboard|side ?board|side|maybeboard|maybe|considering|tokens?|companions?|about|attractions|stickers|planes|schemes)$/i;

function sectionFor(word) {
  const w = word.toLowerCase().replace(/\s+/g, '');
  if (w.startsWith('command')) return 'commander';
  if (w.startsWith('side')) return 'side';
  if (w.startsWith('maybe') || w === 'considering') return 'maybe';
  if (w.startsWith('token')) return 'token';
  if (w.startsWith('companion')) return 'side';
  if (['about', 'attractions', 'stickers', 'planes', 'schemes'].includes(w)) return 'skip';
  return 'main';
}

function parseDecklist(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const out = { name: '', entries: [], groups: [] };
  let section = 'main';
  let group = [];
  const flush = () => {
    if (group.length) out.groups.push(group);
    group = [];
  };
  for (let raw of lines) {
    let line = raw.trim();
    if (!line) {
      flush();
      continue;
    }
    // "Name My Deck" (Arena "About" block)
    const nameMatch = line.match(/^name\s+(.+)$/i);
    if (nameMatch && section === 'skip') {
      out.name = nameMatch[1].trim();
      continue;
    }
    // headers like "Commander", "// Commander", "Commander:", "Commander (1)"
    const headerText = line.replace(/^(\/\/|#)\s*/, '').replace(/\s*\(\d+\)\s*$/, '').replace(/:$/, '').trim();
    if (HEADER.test(headerText)) {
      flush();
      section = sectionFor(headerText);
      continue;
    }
    if (/^(\/\/|#)/.test(line)) continue; // comment
    let entrySection = section;
    if (/^SB:\s*/i.test(line)) {
      entrySection = 'side';
      line = line.replace(/^SB:\s*/i, '');
    }
    // Archidekt-style tags: [Commander{top}], [Maybeboard], ^Have,#37d67a^
    const tags = [...line.matchAll(/\[([^\]]*)\]/g)].map((m) => m[1].toLowerCase());
    line = line.replace(/\^[^^]*\^/g, '').trim();
    if (tags.some((t) => /commander/.test(t))) entrySection = 'commander';
    else if (tags.some((t) => /maybeboard|considering/.test(t))) entrySection = 'maybe';
    else if (tags.some((t) => /sideboard/.test(t))) entrySection = 'side';
    if (/\*CMDR\*/i.test(line)) entrySection = 'commander';
    line = line.replace(/\*[A-Z]+\*/gi, '').trim();
    // Deckstats-style set code: [C21]
    let set = null;
    let num = null;
    const bracketSet = tags.length === 1 && /^[a-z0-9]{3,5}$/i.test(tags[0]) ? tags[0] : null;
    line = line.replace(/\s*\[[^\]]*\]/g, '').trim();
    const m = line.match(/^(\d+)\s*[xX]?\s+(.+)$/);
    let qty = 1;
    let name = line;
    if (m) {
      qty = parseInt(m[1], 10);
      name = m[2];
    }
    // "(C21) 263" or "(C21)"
    const setMatch = name.match(/\s+\(([A-Za-z0-9]{2,6})\)(?:\s+([A-Za-z0-9★\-\/]+))?\s*$/);
    if (setMatch) {
      set = setMatch[1].toLowerCase();
      num = setMatch[2] || null;
      name = name.slice(0, setMatch.index).trim();
    } else if (bracketSet) {
      set = bracketSet;
    }
    name = name.replace(/\s+/g, ' ').trim();
    if (!name || qty <= 0 || qty > 250) continue;
    const entry = { qty, name, set, num, section: entrySection };
    out.entries.push(entry);
    group.push(entry);
  }
  flush();
  return out;
}

// ---------- resolution ----------
function identFor(e) {
  if (e.sid) return { id: e.sid };
  if (e.set && e.num) return { set: e.set, collector_number: e.num };
  return { name: e.name };
}

async function resolveEntries(entries, { name = '' } = {}) {
  const wanted = entries.filter((e) => e.section === 'main' || e.section === 'commander');
  if (!wanted.length) throw new Error('No cards found in that list. Paste one card per line, like "1 Sol Ring".');
  if (wanted.length > 400) throw new Error('That list is too long for a Commander deck.');

  // first pass: exact identifiers
  const idents = wanted.map(identFor);
  const uniq = new Map();
  idents.forEach((id) => uniq.set(JSON.stringify(id), id));
  let { found, notFound } = await cards.collection([...uniq.values()]);
  const resolved = new Map(found.map((f) => [JSON.stringify(f.ident), f.card]));

  // second pass: set/number misses retry by name, "A // B" retry by front face
  const retry = [];
  for (const ident of notFound) {
    const entry = wanted[idents.findIndex((i) => JSON.stringify(i) === JSON.stringify(ident))];
    if (!entry) continue;
    const alt = ident.set || ident.id ? { name: entry.name } : entry.name.includes('//') ? { name: entry.name.split('//')[0].trim() } : null;
    if (alt) retry.push({ ident, alt });
  }
  if (retry.length) {
    const second = await cards.collection(retry.map((r) => r.alt));
    for (const f of second.found) {
      for (const r of retry) if (JSON.stringify(r.alt) === JSON.stringify(f.ident)) resolved.set(JSON.stringify(r.ident), f.card);
    }
  }
  // third pass: fuzzy match the stragglers (typos, alternate names), capped
  const missing = [...uniq.values()].filter((id) => !resolved.has(JSON.stringify(id)));
  for (const ident of missing.slice(0, 15)) {
    const entry = wanted[idents.findIndex((i) => JSON.stringify(i) === JSON.stringify(ident))];
    try {
      const card = await cards.fuzzyNamed(entry.name.split('//')[0].trim());
      if (card) resolved.set(JSON.stringify(ident), card);
    } catch {}
  }

  const commanders = [];
  const main = new Map();
  const notFoundNames = [];
  wanted.forEach((e, i) => {
    const card = resolved.get(JSON.stringify(idents[i]));
    if (!card) {
      notFoundNames.push(e.name);
      return;
    }
    if (e.section === 'commander') {
      if (!commanders.some((c) => c.id === card.id)) commanders.push(card);
      return;
    }
    const prev = main.get(card.id);
    if (prev) prev.qty += e.qty;
    else main.set(card.id, { qty: e.qty, card });
  });

  // No commander section: look for a small group of commander-capable cards at the start or end
  let commanderGuessed = false;
  if (!commanders.length) {
    const groups = entries.groupsForGuess || [];
    const candidates = [groups[groups.length - 1], groups[0]].filter((g) => g && g.length >= 1 && g.length <= 2 && groups.length > 1);
    for (const g of candidates) {
      const gc = g.map((e) => resolved.get(JSON.stringify(identFor(e)))).filter(Boolean);
      if (gc.length === g.length && gc.every((c) => c.canCommand) && g.every((e) => e.qty === 1)) {
        gc.forEach((c) => {
          commanders.push(c);
          main.delete(c.id);
        });
        commanderGuessed = true;
        break;
      }
    }
  }

  const deck = {
    name: name || (commanders[0] ? commanders.map((c) => c.name.split(' // ')[0]).join(' & ') : 'Imported deck'),
    commanders,
    cards: [...main.values()],
    notFound: [...new Set(notFoundNames)],
    commanderGuessed,
  };
  deck.tokens = await tokensFor(deck);
  return deck;
}

async function tokensFor(deck) {
  const ids = new Set();
  for (const c of [...deck.commanders, ...deck.cards.map((x) => x.card)]) for (const t of c.tokenIds || []) ids.add(t);
  if (!ids.size) return [];
  try {
    const list = await cards.byIds([...ids].slice(0, 60));
    return list.filter(Boolean);
  } catch {
    return [];
  }
}

async function resolveText(text, name) {
  const parsed = parseDecklist(text);
  const entries = parsed.entries;
  entries.groupsForGuess = parsed.groups;
  return resolveEntries(entries, { name: name || parsed.name });
}

// ---------- links ----------
async function getJson(url) {
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw Object.assign(new Error(`${new URL(url).hostname} answered ${res.status}`), { status: res.status });
  return res.json();
}

async function fromMoxfield(id) {
  let data;
  try {
    data = await getJson(`https://api2.moxfield.com/v3/decks/all/${id}`);
  } catch (e) {
    console.warn('[moxfield]', e.message);
    if (e.status === 404) throw new Error('Moxfield can’t find that deck. Check the link, and that the deck is public.');
    throw new Error('Moxfield doesn’t let other sites read its links. Open the deck there, choose Export → Copy as plain text, then use “Paste a list” here.');
  }
  const boards = data.boards || {};
  const entries = [];
  const add = (board, section) => {
    const list = (boards[board] && boards[board].cards) || data[board] || {};
    for (const v of Object.values(list)) {
      const c = v.card || {};
      if (c.name) entries.push({ qty: v.quantity || 1, name: c.name, sid: c.scryfall_id, section });
    }
  };
  add('commanders', 'commander');
  add('companions', 'side');
  add('mainboard', 'main');
  return resolveEntries(entries, { name: data.name });
}

async function fromArchidekt(id) {
  const data = await getJson(`https://archidekt.com/api/decks/${id}/`);
  const excluded = new Set((data.categories || []).filter((c) => c.includedInDeck === false).map((c) => c.name));
  const premier = new Set((data.categories || []).filter((c) => c.isPremier).map((c) => c.name));
  const entries = [];
  for (const row of data.cards || []) {
    const cats = row.categories || [];
    // the first category is where the card sits; Archidekt counts the sideboard separately from the deck
    if (cats.length && (excluded.has(cats[0]) || /^(sideboard|maybeboard|companions?)$/i.test(cats[0]))) continue;
    const c = row.card || {};
    const name = (c.oracleCard && c.oracleCard.name) || c.name;
    if (!name) continue;
    const isCmd = cats.some((x) => /commander/i.test(x) || premier.has(x));
    entries.push({ qty: row.quantity || 1, name, sid: c.uid, section: isCmd ? 'commander' : 'main' });
  }
  return resolveEntries(entries, { name: data.name });
}

async function resolveUrl(url) {
  let u;
  try {
    u = new URL(String(url).trim());
  } catch {
    throw new Error('That doesn’t look like a link. Paste the full address of a Moxfield or Archidekt deck.');
  }
  const host = u.hostname.replace(/^www\./, '');
  if (host === 'moxfield.com') {
    const m = u.pathname.match(/\/decks\/([A-Za-z0-9_\-]+)/);
    if (!m) throw new Error('Couldn’t find a deck id in that Moxfield link.');
    return fromMoxfield(m[1]);
  }
  if (host === 'archidekt.com') {
    const m = u.pathname.match(/\/decks\/(\d+)/);
    if (!m) throw new Error('Couldn’t find a deck id in that Archidekt link.');
    return fromArchidekt(m[1]);
  }
  throw new Error('Links from Moxfield and Archidekt work. For other sites, export the list as text and paste it.');
}

// ---------- precons (MTGJSON) ----------
let preconList = null;
let preconListAt = 0;
const preconCache = new Map();

const MOCK_PRECONS = [
  { fileName: 'MockAtraxa', name: 'Mock: Atraxa Superfriends', code: 'MCK', releaseDate: '2026-11-14' },
  { fileName: 'MockKrenko', name: 'Mock: Krenko Goblins', code: 'MCK', releaseDate: '2026-08-01' },
  { fileName: 'MockEdgar', name: 'Mock: Edgar Vampires', code: 'MCK', releaseDate: '2025-02-01' },
];

async function listPrecons() {
  if (cards.MOCK) return MOCK_PRECONS;
  if (preconList && Date.now() - preconListAt < 12 * 3600e3) return preconList;
  const data = await getJson('https://mtgjson.com/api/v5/DeckList.json');
  preconList = (data.data || [])
    .filter((d) => /commander deck/i.test(d.type || ''))
    .map((d) => ({ fileName: d.fileName, name: d.name, code: d.code, releaseDate: d.releaseDate }))
    .sort((a, b) => (b.releaseDate || '').localeCompare(a.releaseDate || ''));
  preconListAt = Date.now();
  return preconList;
}

function mockPreconText(fileName) {
  const commander = { MockAtraxa: "Atraxa, Praetors' Voice", MockKrenko: 'Krenko, Mob Boss', MockEdgar: 'Edgar Markov' }[fileName] || 'Kenrith';
  const lines = [`Commander`, `1 ${commander}`, '', 'Deck', '1 Sol Ring', '1 Command Tower', '1 Arcane Signet', '1 Delver of Secrets', '1 Cultivate', '1 Swords to Plowshares', '1 Counterspell'];
  const names = ['Llanowar Elves', 'Elvish Mystic', 'Beast Whisperer', 'Guardian Angel', 'Sea Drake', 'Night Stalker', 'Fire Imp', 'Grizzly Bears', 'Serra Angel', 'Hill Giant', 'Wind Drake', 'Gray Ogre', 'Goblin Guide', 'Mind Stone', 'Fellwar Stone', 'Temple of Mystery', 'Evolving Wilds', 'Exotic Orchard', 'Path of Ancestry', 'Rampant Growth', 'Harmonize', 'Wrath of God', 'Lightning Bolt', 'Demonic Tutor'];
  names.forEach((n) => lines.push('1 ' + n));
  lines.push('14 Forest', '14 Island', '14 Swamp', '13 Mountain', '13 Plains');
  return lines.join('\n');
}

async function getPrecon(fileName) {
  if (!/^[A-Za-z0-9_\-]{1,80}$/.test(fileName)) throw new Error('Unknown precon.');
  if (preconCache.has(fileName)) return preconCache.get(fileName);
  const list = await listPrecons();
  const meta = list.find((d) => d.fileName === fileName);
  if (!meta) throw new Error('Unknown precon.');
  let deck;
  if (cards.MOCK) {
    deck = await resolveText(mockPreconText(fileName), meta.name);
  } else {
    const data = (await getJson(`https://mtgjson.com/api/v5/decks/${fileName}.json`)).data || {};
    const entries = [];
    const add = (arr, section) => {
      for (const c of arr || []) {
        if (!c || !c.name) continue;
        entries.push({ qty: c.count || 1, name: c.name, sid: c.identifiers && c.identifiers.scryfallId, section });
      }
    };
    add(data.commander, 'commander');
    add(data.mainBoard, 'main');
    deck = await resolveEntries(entries, { name: meta.name });
  }
  deck.precon = { code: meta.code, releaseDate: meta.releaseDate, fileName };
  preconCache.set(fileName, deck);
  return deck;
}

module.exports = { parseDecklist, resolveText, resolveUrl, listPrecons, getPrecon };
