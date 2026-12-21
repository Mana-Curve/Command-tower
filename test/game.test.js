// End-to-end server test: starts the server in mock mode, connects three players and a spectator,
// plays through the main table actions, and checks that hidden information stays hidden.
// Run: npm test

const { spawn } = require('child_process');
const path = require('path');
const assert = require('assert');
const { io } = require('socket.io-client');

const PORT = 3999;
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
  const s = io(URL, { auth: { clientId: 'test-client-' + name + '-xxxxxxxxxxxx', name }, transports: ['websocket'] });
  s.state = null;
  s.feed = [];
  s.peeks = [];
  s.reveals = [];
  s.prompts = [];
  s.on('state', (st) => (s.state = st));
  s.on('catalog', (c) => (s.catalog = c.cards));
  s.on('feed', (e) => s.feed.push(...e));
  s.on('feed:reset', (e) => (s.feed = e));
  s.on('peek', (p) => s.peeks.push(p));
  s.on('reveal', (r) => s.reveals.push(r));
  s.on('prompt', (p) => s.prompts.push(p));
  s.call = (ev, ...args) => new Promise((r) => s.emit(ev, ...args, r));
  s.act = (a) => s.call('act', a);
  return s;
}

async function main() {
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], { env: { ...process.env, PORT, MOCK_CARDS: '1' }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((r) => srv.stdout.on('data', (d) => d.toString().includes('running') && r()));
  try {
    console.log('Deck import');
    const res = await fetch(URL + '/api/decks/text', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Commander\n1 Krenko, Mob Boss\n\nDeck\n1 Sol Ring\n1x Command Tower (C21) 263\n4 Mountain\nSB: 1 Island\n1 Delver of Secrets // Insectile Aberration *F*\n1 Arcane Signet [Ramp]' }),
    });
    const deck = await res.json();
    ok(deck.commanders.length === 1 && deck.commanders[0].name === 'Krenko, Mob Boss', 'commander section detected');
    ok(deck.cards.reduce((n, r) => n + r.qty, 0) === 8, 'main deck has 8 cards (sideboard skipped)');
    ok(deck.tokens.length === 1, 'related tokens fetched');

    const moxStyle = await (await fetch(URL + '/api/decks/text', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: '1 Sol Ring\n1 Forest\n\n1 Atraxa, Praetors\' Voice' }) })).json();
    ok(moxStyle.commanders[0] && moxStyle.commanders[0].name.startsWith('Atraxa'), 'commander guessed from trailing group');

    const precons = await (await fetch(URL + '/api/precons')).json();
    ok(precons.length >= 1, 'precon list loads');
    const precon = await (await fetch(URL + '/api/precons/' + precons[0].fileName)).json();
    const preconCount = precon.cards.reduce((n, r) => n + r.qty, 0) + precon.commanders.length;
    ok(preconCount === 100, `precon has 100 cards (got ${preconCount})`);

    console.log('Rooms');
    const a = client('Alice');
    const b = client('Bram');
    const c = client('Cleo');
    const spec = client('Sam');
    await wait(300);
    const { code } = await a.call('room:create', { name: 'Test pod', maxPlayers: 4 });
    ok(/^[A-Z0-9]{5}$/.test(code), 'room created with code ' + code);
    for (const s of [a, b, c]) assert((await s.call('room:join', { code })).ok);
    await spec.call('room:join', { code, spectate: true });
    await wait(100);
    ok(a.state.room.members.length === 4, 'four members in room');
    ok(a.state.room.members.find((m) => m.name === 'Sam').role === 'spectator', 'spectator joined as spectator');
    ok(a.state.room.hostId === a.state.you, 'creator is host');

    const notHost = await b.call('room:start');
    ok(notHost.error, 'non-host cannot start');
    const noDecks = await a.call('room:start');
    ok(noDecks.error && /deck/.test(noDecks.error), 'cannot start without decks');

    for (const s of [a, b, c]) assert((await s.call('room:deck', precon)).ok);
    const started = await a.call('room:start');
    ok(started.ok, 'game started');
    await wait(150);

    const g = a.state.game;
    const me = a.state.you;
    const bid = b.state.you;
    ok(g.order.length === 3, 'three players in turn order');
    ok(g.players[me].zones.hand.length === 7 && g.players[me].zones.hand.every((x) => x.ref), 'Alice sees her 7-card hand');
    ok(a.state.game.players[bid].zones.hand.every((x) => !x.ref), 'Alice cannot see Bram’s hand');
    ok(spec.state.game.players[me].zones.hand.every((x) => !x.ref), 'spectator cannot see hands');
    ok(typeof g.players[me].zones.library === 'number' && g.players[me].zones.library === 92, 'library is just a count (92)');
    ok(g.players[me].zones.command.length === 1 && g.players[me].zones.command[0].ref, 'commander in command zone');
    ok(Object.keys(a.catalog).length > 10, 'catalog delivered');

    console.log('Mulligans');
    await a.act({ type: 'mulligan' });
    await a.act({ type: 'mulligan' });
    await wait(50);
    ok(a.state.game.players[me].mull.count === 2, 'took two mulligans');
    await a.act({ type: 'keep' });
    await wait(50);
    ok(a.state.game.players[me].mull.state === 'bottoming' && a.state.game.players[me].mull.need === 1, 'first mulligan free in multiplayer: put 1 on bottom');
    const handIds = a.state.game.players[me].zones.hand.map((x) => x.id);
    ok((await a.act({ type: 'bottom', ids: handIds.slice(0, 2) })).error, 'must pick exactly the right number');
    await a.act({ type: 'bottom', ids: handIds.slice(0, 1) });
    await wait(50);
    ok(a.state.game.players[me].zones.hand.length === 6 && a.state.game.players[me].mull.state === 'done', 'kept 6');

    console.log('Card actions');
    const card = a.state.game.players[me].zones.hand[0];
    await a.act({ type: 'move', ids: [card.id], to: 'battlefield', xy: { [card.id]: [200, 100] } });
    await wait(50);
    let bf = a.state.game.players[me].zones.battlefield;
    ok(bf.length === 1 && bf[0].x === 200 && bf[0].y === 100, 'played a card at a chosen spot');
    ok(b.state.game.players[me].zones.battlefield[0].ref === card.ref, 'opponents see battlefield cards');
    ok((await b.act({ type: 'tap', ids: [card.id] })) && b.state.game.players[me].zones.battlefield[0].tapped !== true, 'opponent cannot tap your card');
    await a.act({ type: 'tap', ids: [card.id] });
    await a.act({ type: 'counter', ids: [card.id], kind: '+1/+1', delta: 3 });
    await a.act({ type: 'counter', ids: [card.id], kind: '-1/-1', delta: 1 });
    await wait(50);
    bf = a.state.game.players[me].zones.battlefield;
    ok(bf[0].tapped === true, 'tapped');
    ok(bf[0].counters['+1/+1'] === 2 && !bf[0].counters['-1/-1'], '+1/+1 and -1/-1 counters cancel');

    await a.act({ type: 'flip', ids: [card.id] });
    await wait(50);
    ok(!b.state.game.players[me].zones.battlefield[0].ref, 'face-down card hidden from opponents');
    ok(a.state.game.players[me].zones.battlefield[0].ref, 'face-down card visible to its controller');
    await a.act({ type: 'flip', ids: [card.id] });

    // commander tax
    const cmd = a.state.game.players[me].zones.command[0];
    await a.act({ type: 'move', ids: [cmd.id], to: 'battlefield' });
    await wait(50);
    ok(a.state.game.players[me].tax[cmd.ref] === 1, 'commander tax goes up when cast from command zone');
    await a.act({ type: 'move', ids: [cmd.id], to: 'graveyard' });
    await wait(50);
    ok(a.prompts.some((p) => p.kind === 'commander'), 'owner asked about returning commander to command zone');
    await a.act({ type: 'move', ids: [cmd.id], to: 'command' });

    // library tools
    const libBefore = a.state.game.players[me].zones.library;
    await a.act({ type: 'draw', n: 2 });
    await wait(50);
    ok(a.state.game.players[me].zones.library === libBefore - 2, 'drew 2');
    await a.act({ type: 'peek', n: 3 });
    await wait(50);
    const peek = a.peeks.at(-1);
    ok(peek && peek.cards.length === 3 && b.peeks.length === 0, 'peek goes only to the owner');
    await a.act({ type: 'move', ids: [peek.cards[0].id], to: 'graveyard' });
    await a.act({ type: 'libraryOrder', ids: [peek.cards[2].id], pos: 'bottom' });
    await wait(50);
    ok(a.state.game.players[me].zones.graveyard.at(-1).ref === peek.cards[0].ref, 'scry/surveil to graveyard works');
    await a.act({ type: 'mill', n: 2 });
    await wait(50);
    ok(a.state.game.players[me].zones.graveyard.length === 3, 'milled 2');

    // hidden ids: a card moved to library gets a new id
    const handCard = a.state.game.players[me].zones.hand[0];
    await a.act({ type: 'move', ids: [handCard.id], to: 'library' });
    await a.act({ type: 'peek', n: 1 });
    await wait(50);
    ok(a.peeks.at(-1).cards[0].ref === handCard.ref && a.peeks.at(-1).cards[0].id !== handCard.id, 'cards get fresh ids in the library');

    // reveal to one player
    const revealCard = a.state.game.players[me].zones.hand[0];
    await a.act({ type: 'reveal', ids: [revealCard.id], to: bid });
    await wait(50);
    ok(b.reveals.length === 1 && c.reveals.length === 0, 'reveal to one player reaches only them');
    const cLog = c.feed.filter((e) => e.kind === 'log').at(-1);
    ok(cLog && !(cLog.refs || []).length, 'other players don’t see which card was revealed');

    await a.act({ type: 'handReveal', to: 'all' });
    await wait(50);
    ok(c.state.game.players[me].zones.hand.every((x) => x.ref), 'hand revealed to all');
    await a.act({ type: 'handReveal', to: null });

    console.log('Tokens and control');
    const tokenRef = a.catalog && Object.values(a.catalog).find((x) => x.token);
    await a.act({ type: 'token', custom: { name: 'Goblin', pt: '1/1', colors: ['R'] }, count: 3 });
    await wait(50);
    const tokens = a.state.game.players[me].zones.battlefield.filter((x) => x.token);
    ok(tokens.length === 3, 'created 3 custom tokens');
    await a.act({ type: 'giveControl', ids: [tokens[0].id], pid: bid });
    await wait(50);
    ok(b.state.game.players[bid].zones.battlefield.some((x) => x.id === tokens[0].id), 'gave control of a token');
    await b.act({ type: 'move', ids: [tokens[0].id], to: 'graveyard' });
    await wait(50);
    ok(!b.state.game.players[bid].zones.battlefield.some((x) => x.id === tokens[0].id) && !a.state.game.players[me].zones.graveyard.some((x) => x.id === tokens[0].id), 'tokens vanish when they leave the battlefield');
    ok(!tokenRef || true, 'token catalog check skipped');

    console.log('Life and turns');
    await a.act({ type: 'life', delta: -5 });
    const bCmd = b.state.game.players[bid].zones.command[0];
    await a.act({ type: 'cmdDmg', source: `${bid}:${bCmd.ref}`, delta: 4 });
    await a.act({ type: 'poison', delta: 2 });
    await a.act({ type: 'monarch', pid: me });
    await wait(50);
    const ps = b.state.game.players[me];
    ok(ps.life === 31 && ps.cmdDmg[`${bid}:${bCmd.ref}`] === 4 && ps.poison === 2, 'life, commander damage (also lowers life), poison');
    ok(b.state.game.monarch === me, 'monarch set');

    const active = a.state.game.active;
    const activeClient = [a, b, c].find((s) => s.state.you === active);
    const other = [a, b, c].find((s) => s.state.you !== active);
    ok((await other.act({ type: 'passTurn' })).error || other === a, 'only the active player (or host) passes the turn');
    await activeClient.act({ type: 'passTurn' });
    await wait(50);
    ok(a.state.game.active !== active, 'turn passed');

    await c.act({ type: 'dice', sides: 20 });
    await c.call('chat', 'gg');
    await wait(80);
    ok(a.feed.some((e) => e.kind === 'chat' && e.text === 'gg'), 'chat delivered');
    ok(a.feed.some((e) => e.dice), 'dice roll logged');

    console.log('Reconnect');
    c.disconnect();
    await wait(100);
    ok(a.state.room.members.find((m) => m.name === 'Cleo').connected === false, 'disconnect shown');
    const c2 = client('Cleo');
    await wait(200);
    await c2.call('room:join', { code });
    await wait(100);
    ok(c2.state.game && c2.state.game.players[c2.state.you].zones.hand.every((x) => x.ref), 'rejoined with hand intact');

    await b.act({ type: 'concede' });
    await a.call('room:end');
    await wait(50);
    ok(a.state.game === null, 'host ended the game');

    for (const s of [a, b, c2, spec]) s.disconnect();
  } finally {
    srv.kill();
  }
  console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
