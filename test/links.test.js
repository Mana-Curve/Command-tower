// Archidekt links: sideboard, maybeboard and excluded categories stay out of the deck. Run: npm test
process.env.MOCK_CARDS = '1';
const assert = require('assert');
const { resolveUrl } = require('../server/decks');
const row = (name, ...categories) => ({ quantity: 1, categories, card: { oracleCard: { name } } });
let status = 200;
global.fetch = async () => ({
  ok: status === 200,
  status,
  json: async () => ({
    name: 'Test',
    categories: [{ name: 'Commander', isPremier: true, includedInDeck: true }, { name: 'Sideboard', includedInDeck: true }, { name: 'Maybeboard', includedInDeck: false }, { name: 'Cut', includedInDeck: false }, { name: 'Ramp', includedInDeck: true }],
    cards: [row('Krenko, Mob Boss', 'Commander'), row('Sol Ring', 'Ramp'), row('Arcane Signet', 'Ramp', 'Cut'), row('Goblin Guide', 'Sideboard', 'Ramp'), row('Cultivate', 'Maybeboard'), row('Harmonize', 'Cut', 'Ramp'), row('Mountain')],
  }),
});
(async () => {
  const d = await resolveUrl('https://archidekt.com/decks/123/test');
  assert.deepStrictEqual(d.commanders.map((c) => c.name), ['Krenko, Mob Boss']);
  assert.deepStrictEqual(d.cards.map((r) => r.card.name).sort(), ['Arcane Signet', 'Mountain', 'Sol Ring']);
  status = 404;
  await assert.rejects(resolveUrl('https://moxfield.com/decks/abc'), /can’t find that deck/);
  status = 403;
  await assert.rejects(resolveUrl('https://moxfield.com/decks/abc'), /Paste a list/);
  console.log('All link checks passed');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
