// Random-action fuzz: three players fire thousands of random (sometimes invalid) actions.
// Checks the server never throws and that no card is ever lost or duplicated.
const { spawn } = require('child_process');
const path = require('path');
const { io } = require('socket.io-client');
const PORT = 3996;
const URL = `http://localhost:${PORT}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const pick = (a) => a[Math.floor(Math.random() * a.length)];

function client(name) {
  const s = io(URL, { auth: { clientId: 'fuzz-' + name + '-xxxxxxxxxxxxxxxx', name }, transports: ['websocket'] });
  s.on('state', (st) => (s.state = st));
  s.on('peek', (p) => (s.peek = p));
  s.call = (ev, ...a) => new Promise((r) => s.emit(ev, ...a, r));
  return s;
}

(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], { env: { ...process.env, PORT, MOCK_CARDS: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let serverErrors = '';
  srv.stderr.on('data', (d) => (serverErrors += d));
  await new Promise((r) => srv.stdout.on('data', (d) => d.toString().includes('running') && r()));
  const deck = await (await fetch(URL + '/api/precons/MockAtraxa')).json();
  const cs = ['A', 'B', 'C'].map(client);
  await wait(300);
  const { code } = await cs[0].call('room:create', { name: 'fuzz' });
  for (const c of cs) await c.call('room:join', { code });
  for (const c of cs) await c.call('room:deck', deck);
  await cs[0].call('room:start');
  await wait(200);
  const zones = ['library', 'hand', 'battlefield', 'graveyard', 'exile', 'command'];
  const types = ['move', 'move', 'move', 'tap', 'flip', 'transform', 'counter', 'note', 'clone', 'draw', 'shuffle', 'mill', 'peek', 'libraryOrder', 'revealTop', 'reveal', 'handReveal', 'life', 'poison', 'cmdDmg', 'pcounter', 'tax', 'monarch', 'giveControl', 'passTurn', 'phase', 'mulligan', 'keep', 'bottom', 'dice', 'randomPlayer', 'pos', 'moveTop', 'untapAll', 'token', 'attach', 'attach', 'detach', 'point', 'bogus'];
  let errs = 0;
  for (let i = 0; i < 3000; i++) {
    const c = pick(cs);
    const st = c.state;
    if (!st || !st.game) continue;
    const me = st.you;
    const mine = st.game.players[me].zones;
    const all = [...mine.hand, ...mine.battlefield, ...mine.graveyard, ...mine.exile, ...mine.command, ...(c.peek ? c.peek.cards : [])].map((x) => x.id);
    const other = pick(Object.keys(st.game.players));
    const otherCards = st.game.players[other].zones.battlefield.map((x) => x.id);
    const ids = [pick(all), Math.random() < 0.2 ? pick(otherCards) : pick(all), 'nonsense'].filter(Boolean).slice(0, 1 + Math.floor(Math.random() * 2));
    const t = pick(types);
    const a = { type: t, ids, to: pick(zones), n: Math.floor(Math.random() * 5), delta: pick([-3, -1, 1, 2]), kind: pick(['+1/+1', '-1/-1', 'energy', 'loyalty']), pid: pick([other, me, null]), pos: pick(['top', 'bottom']), xy: Math.random() < 0.5 ? { [ids[0]]: [Math.random() * 1400 - 100, Math.random() * 600 - 50] } : [Math.random() * 1200, Math.random() * 480], source: `${other}:${pick(Object.keys(st.game.players[other] ? [] : []).concat(['x']))}`, value: Math.random() < 0.5, sides: pick([2, 6, 20, 7]), phase: pick(['main1', 'combat', 'nope']), text: 'hi', ref: 'mock-x', custom: Math.random() < 0.5 ? { name: 'T', pt: '1/1' } : undefined };
    if (t === 'pos') a.xy = { [ids[0]]: [Math.round(Math.random() * 1100), Math.round(Math.random() * 360)] };
    if (t === 'attach') a.to = pick(mine.battlefield.map((x) => x.id).concat(['nope']));
    if (t === 'point') {
      a.from = ids;
      a.to = Math.random() < 0.5 ? { card: pick(otherCards.concat(['nope'])) } : { pid: other };
    }
    const res = await c.call('act', a);
    if (res && res.error === 'That didn’t work. Try again.') errs++;
  }
  await wait(300);
  // conservation: every non-token card is still somewhere exactly once
  const st = cs[0].state;
  let ok = true;
  for (const pid of st.game.order) {
    const z = st.game.players[pid].zones;
    const owned = z.hand.length + z.library + z.graveyard.length + z.exile.length + z.command.length;
    let onBf = 0;
    for (const q of st.game.order) onBf += st.game.players[q].zones.battlefield.filter((c) => !c.token && (c.owner || q) === pid).length;
    const total = owned + onBf;
    console.log(`player ${pid}: ${total} cards`);
    if (total !== 100) ok = false;
  }
  // attachments always point at a card on the same battlefield
  for (const pid of st.game.order) {
    const bf = st.game.players[pid].zones.battlefield;
    for (const c of bf) if (c.att && !bf.some((h) => h.id === c.att)) ok = false;
  }
  for (const c of cs) c.disconnect();
  srv.kill();
  console.log(errs || serverErrors ? `server errors: ${errs}\n${serverErrors.slice(0, 2000)}` : 'no server errors');
  console.log(ok ? 'card counts conserved' : 'CARD COUNT MISMATCH');
  process.exit(errs || !ok || serverErrors ? 1 : 0);
})();
