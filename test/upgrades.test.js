// Attachments, pointing, turn hand-off for absent players, winners, rematches, and a real
// server restart in the middle of a game that brings the table back from a player's snapshot.
// Run: npm test

const { spawn } = require('child_process');
const path = require('path');
const { io } = require('socket.io-client');

const PORT = 3998;
const URL = `http://localhost:${PORT}`;
let failures = 0;
const ok = (cond, msg) => {
  if (cond) console.log('  ✓', msg);
  else {
    failures++;
    console.log('  ✗', msg);
  }
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function client(name) {
  const s = io(URL, { auth: { clientId: 'upgrade-client-' + name + '-xxxxxxxxxxxx', name }, transports: ['websocket'], reconnectionDelay: 200, reconnectionDelayMax: 400 });
  s.state = null;
  s.feed = [];
  s.arrows = [];
  s.snaps = [];
  s.restarting = false;
  s.on('state', (st) => (s.state = st));
  s.on('feed', (e) => s.feed.push(...e));
  s.on('feed:reset', (e) => (s.feed = e));
  s.on('arrows', (a) => s.arrows.push(a));
  s.on('snap', (x) => s.snaps.push(x));
  s.on('server:restarting', () => (s.restarting = true));
  s.call = (ev, ...args) => new Promise((r) => s.emit(ev, ...args, r));
  s.act = (a) => s.call('act', a);
  return s;
}

function startServer(env = {}) {
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], { env: { ...process.env, PORT, MOCK_CARDS: '1', TABLE_SECRET: 'test-secret', ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((r) => srv.stdout.on('data', (d) => d.toString().includes('running') && r(srv)));
}
const stopServer = (srv) => new Promise((r) => {
  srv.on('exit', r);
  srv.kill('SIGTERM');
});

async function main() {
  let srv = await startServer();
  const clients = [];
  try {
    const precons = await (await fetch(URL + '/api/precons')).json();
    const deck = await (await fetch(URL + '/api/precons/' + precons[0].fileName)).json();
    const a = client('Ana');
    const b = client('Ben');
    clients.push(a, b);
    await wait(300);
    const { code } = await a.call('room:create', { name: 'Upgrade pod', maxPlayers: 4 });
    await a.call('room:join', { code });
    await b.call('room:join', { code });
    await a.call('room:deck', deck);
    await b.call('room:deck', deck);
    await a.call('room:start');
    await wait(150);
    const A = a.state.you;
    const B = b.state.you;
    for (const s of [a, b]) await s.act({ type: 'keep' });
    await wait(50);

    console.log('Attachments');
    const hand = a.state.game.players[A].zones.hand;
    const [h1, h2, h3] = hand;
    await a.act({ type: 'move', ids: [h1.id, h2.id, h3.id], to: 'battlefield', xy: { [h1.id]: [400, 200], [h2.id]: [600, 200], [h3.id]: [800, 200] } });
    await wait(60);
    ok((await a.act({ type: 'attach', ids: [h2.id], to: h1.id })).ok, 'attached one card to another');
    await wait(60);
    let bf = a.state.game.players[A].zones.battlefield;
    let host = bf.find((c) => c.id === h1.id);
    let gear = bf.find((c) => c.id === h2.id);
    ok(gear.att === h1.id && gear.x === host.x && gear.y === host.y - 22, 'attached card sits just above its host');
    ok(bf.findIndex((c) => c.id === h2.id) < bf.findIndex((c) => c.id === h1.id), 'attached card is drawn behind its host');
    await a.act({ type: 'attach', ids: [h3.id], to: h1.id });
    await a.act({ type: 'pos', xy: { [h1.id]: [500, 300] } });
    await wait(60);
    bf = a.state.game.players[A].zones.battlefield;
    host = bf.find((c) => c.id === h1.id);
    const g2 = bf.find((c) => c.id === h2.id);
    const g3 = bf.find((c) => c.id === h3.id);
    ok(host.x === 500 && g2.x === 500 && g3.x === 500 && g2.y < host.y && g3.y < host.y, 'moving the host carries both attachments');
    await a.act({ type: 'pos', xy: { [h3.id]: [900, 50] } });
    await wait(60);
    ok(!a.state.game.players[A].zones.battlefield.find((c) => c.id === h3.id).att, 'dragging an attachment away detaches it');
    await a.act({ type: 'move', ids: [h1.id], to: 'graveyard' });
    await wait(60);
    ok(!a.state.game.players[A].zones.battlefield.find((c) => c.id === h2.id).att, 'host leaving the battlefield frees its attachments');
    ok((await b.act({ type: 'attach', ids: [h2.id], to: h3.id })).error, 'you cannot attach someone else’s cards');

    console.log('Repeated card ids');
    const peeked = new Promise((r) => a.once('peek', r));
    await a.act({ type: 'peek', n: 3 });
    const top = (await peeked).cards[1].id;
    const libBefore = a.state.game.players[A].zones.library;
    await a.act({ type: 'libraryOrder', ids: [top, top], pos: 'top' });
    ok((await a.act({ type: 'shuffle' })).ok, 'shuffling still works after a request names a card twice');
    await wait(60);
    ok(a.state.game.players[A].zones.library === libBefore, 'naming a card twice does not duplicate it');

    console.log('Pointing');
    a.arrows = [];
    b.arrows = [];
    ok((await a.act({ type: 'point', from: [h2.id], to: { pid: B } })).ok, 'pointed a card at a player');
    await wait(60);
    ok(b.arrows.length === 1 && b.arrows[0].from[0] === h2.id && b.arrows[0].to.pid === B, 'everyone receives the arrow');
    ok(b.feed.some((e) => e.point && /pointed %c at %p/.test(e.msg)), 'the log records it');
    await b.act({ type: 'move', ids: [b.state.game.players[B].zones.hand[0].id], to: 'battlefield' });
    await wait(60);
    const theirs = b.state.game.players[B].zones.battlefield[0];
    ok((await a.act({ type: 'point', from: [], to: { card: theirs.id } })).ok, 'targeted an opponent’s card from the hand');
    ok((await a.act({ type: 'point', from: [], to: { card: 'nope' } })).error, 'a missing target is refused');

    console.log('Turns when someone is away');
    const active = a.state.game.active;
    const other = active === A ? b : a;
    const away = active === A ? a : b;
    if (other.state.room.hostId !== other.state.you) ok((await other.act({ type: 'passTurn' })).error, 'a player can’t end someone else’s turn while they’re here');
    away.disconnect();
    await wait(150);
    ok((await other.act({ type: 'passTurn' })).ok, 'anyone can end the turn of a player who left');
    await wait(60);
    ok(other.state.game.active === other.state.you, 'turn moved on to the player who is here');
    const back = client(away === a ? 'Ana' : 'Ben');
    clients.push(back);
    await wait(200);
    await back.call('room:join', { code });
    await wait(100);
    const a2 = away === a ? back : a;
    const b2 = away === b ? back : b;

    console.log('Restart mid-game');
    // let the periodic snapshot reach everyone
    for (let i = 0; i < 40 && !(a2.snaps.length && b2.snaps.length); i++) await wait(250);
    ok(a2.snaps.length > 0 && b2.snaps.length > 0, 'players receive sealed snapshots');
    const snap0 = a2.snaps[a2.snaps.length - 1];
    ok(typeof snap0.data === 'string' && !snap0.data.includes('Upgrade pod'), 'snapshots are not readable by players');
    a2.snaps = [];
    const lifeBefore = a2.state.game.players[A].life - 7;
    await a2.act({ type: 'life', delta: -7 });
    await wait(80);
    const handBefore = a2.state.game.players[A].zones.hand.map((c) => c.id).join(',');
    const bfBefore = JSON.stringify(a2.state.game.players[A].zones.battlefield);
    await stopServer(srv);
    ok(a2.restarting, 'players are told the server is restarting');
    const last = a2.snaps[a2.snaps.length - 1];
    ok(last && last.code === code, 'a final snapshot arrives before shutdown');
    srv = await startServer();
    await wait(800);
    const gone = await a2.call('room:join', { code });
    ok(gone.error && gone.gone, 'the new server doesn’t know the table yet');
    const tampered = last.data.slice(0, 60) + (last.data[60] === 'A' ? 'B' : 'A') + last.data.slice(61);
    ok((await a2.call('room:restore', { data: tampered })).error, 'an altered snapshot is refused');
    const restored = await a2.call('room:restore', { data: last.data });
    ok(restored.ok && restored.code === code, 'the table is rebuilt from the snapshot');
    ok((await b2.call('room:restore', { data: last.data })).ok, 'a second restore of the same table is harmless');
    await a2.call('room:join', { code });
    await b2.call('room:join', { code });
    await wait(150);
    const g = a2.state.game;
    ok(g && g.players[A].life === lifeBefore, `life total survived the restart (${g && g.players[A].life})`);
    ok(g.players[A].zones.hand.map((c) => c.id).join(',') === handBefore, 'hand survived the restart');
    ok(JSON.stringify(g.players[A].zones.battlefield) === bfBefore, 'battlefield (positions, attachments) survived');
    ok(b2.state.game.players[A].zones.hand.every((c) => !c.ref), 'hidden information is still hidden');
    ok(a2.feed.some((e) => e.kind === 'system' && /brought back/.test(e.text)), 'everyone is told the table came back');
    ok((await a2.act({ type: 'draw', n: 1 })).ok, 'play continues after the restart');

    const other3 = await startOther();
    async function startOther() {
      const s = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], { env: { ...process.env, PORT: 3997, MOCK_CARDS: '1', TABLE_SECRET: 'another-secret' }, stdio: ['ignore', 'pipe', 'inherit'] });
      await new Promise((r) => s.stdout.on('data', (d) => d.toString().includes('running') && r()));
      return s;
    }
    const stranger = io('http://localhost:3997', { auth: { clientId: 'upgrade-client-stranger-xxxxxxxx', name: 'X' }, transports: ['websocket'] });
    await wait(200);
    const foreign = await new Promise((r) => stranger.emit('room:restore', { data: last.data }, r));
    ok(foreign.error, 'a snapshot from another server is refused');
    stranger.disconnect();
    other3.kill();

    console.log('Winner and rematch');
    await b2.act({ type: 'concede' });
    await wait(80);
    ok(a2.state.game.winner === A, 'last player standing wins');
    ok(a2.feed.some((e) => e.kind === 'system' && /wins the game/.test(e.text)), 'win announced');
    const host2 = a2.state.room.hostId === A ? a2 : b2;
    const nonHost = host2 === a2 ? b2 : a2;
    ok((await nonHost.call('room:rematch')).error, 'only the host starts a rematch');
    ok((await host2.call('room:rematch')).ok, 'host starts a rematch');
    await wait(120);
    const rg = a2.state.game;
    ok(rg && !rg.winner && rg.players[A].life === 40 && rg.players[B].life === 40 && rg.players[A].zones.hand.length === 7, 'rematch is a fresh game with the same decks');
    ok(!rg.players[B].conceded, 'everyone is back in');
  } finally {
    for (const s of clients) s.disconnect();
    srv.kill();
  }
  console.log(failures ? `\n${failures} check(s) failed` : '\nAll upgrade checks passed');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
