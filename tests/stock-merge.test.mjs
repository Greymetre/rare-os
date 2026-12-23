// Which stock extract answers for a plant and material (scripts/nilkamal-stock.mjs).
//
// This exists because of a real LIVE failure. The loader read only the pack's A4 extract, which
// is authoritative about locations but carries no position for mattress components. Every
// component therefore had no stock record, the scheduler could not validate any order, and all
// 179 operations of Barjora's published shift were held for materials: sections were in place,
// operators were posted, and still not one lot could reach a machine.
import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { mergeStock, positionsToAdd, stockQuantity } from '../scripts/nilkamal-stock.mjs';

const a4 = (plant, material, qty, storageLocation = 'R001') => ({
  plant,
  material,
  storageLocation,
  qty,
});

test('A4 owns every pair it names, and MB52 only fills the silences', () => {
  const out = mergeStock({
    a4: [a4('1116', 'FG1', 10), a4('1116', 'COMP1', 0)],
    mb52: [
      a4('1116', 'FG1', 999), // A4 named it: ignored
      a4('1116', 'COMP1', 999), // A4 named it at zero: still ignored
      a4('1116', 'COMP2', 50, 'P007'), // A4 says nothing: this is the only record there is
    ],
  });
  assert.deepEqual(
    out.rows.map((r) => [r.item, r.qty, r.source]),
    [
      ['FG1', 10, 'A4'],
      // A4 said zero about this one, so zero is what is written: a position that is known and
      // empty, not the silence that reads as "cannot validate".
      ['COMP1', 0, 'A4'],
      ['COMP2', 50, 'MB52'],
    ],
  );
  assert.equal(out.counts.fromMb52, 1);
  assert.equal(out.counts.mb52Materials, 1);
  assert.equal(out.counts.zeroRows, 1);
});

test('a newer zero is allowed to say the stock is gone, and says it out loud', () => {
  // The whole point of the precedence: A4 is the later extract, so when it reports a pair at
  // zero, MB52's older hundred must not quietly put the stock back.
  const out = mergeStock({ a4: [a4('1111', 'C', 0)], mb52: [a4('1111', 'C', 100)] });
  assert.equal(out.counts.fromMb52, 0);
  assert.equal(out.counts.a4ZeroOnly, 1);
  // Before migration 057 this was an empty list, and the pair reached the database as silence --
  // which every screen reads as "cannot validate", the same words it uses for a pair the client
  // never sent. The whole difference between a question for the client and a shortage to cover
  // was being thrown away here.
  assert.deepEqual(
    out.rows.map((r) => [r.item, r.qty, r.source]),
    [['C', 0, 'A4']],
  );
  assert.equal(out.counts.zeroRows, 1);
});

test('a zero still claims the pair, so the older extract cannot refill it', () => {
  // The zero row must not be mistaken for "A4 said nothing": MB52 stays locked out either way.
  const out = mergeStock({
    a4: [a4('1111', 'C', 0, 'R001')],
    mb52: [a4('1111', 'C', 100, 'P007')],
  });
  assert.equal(
    out.rows.filter((r) => r.source === 'MB52').length,
    0,
    'the older extract put the stock back',
  );
  assert.deepEqual(
    out.locations.map((l) => l.code),
    ['R001'],
    'a location was made for an extract that was ignored',
  );
});

test('a pair A4 never mentions is not counted as a zero', () => {
  const out = mergeStock({ a4: [], mb52: [a4('1131', 'C', 7)] });
  assert.equal(out.counts.a4ZeroOnly, 0);
  assert.equal(out.rows.length, 1);
});

test('a missing quantity is not read as none in stock', () => {
  // `num()` gives null for a blank or unparseable cell. Treating that as 0 would invent an
  // answer, and would also let it claim the pair and lock MB52 out of filling it.
  const out = mergeStock({
    a4: [a4('1116', 'C', null), a4('1116', 'D', -5)],
    mb52: [a4('1116', 'C', 12)],
  });
  assert.equal(out.counts.a4Dropped, 2, 'both the blank and the negative are dropped, and counted');
  assert.deepEqual(
    out.rows.map((r) => [r.item, r.qty, r.source]),
    [['C', 12, 'MB52']],
    'the blank did not claim the pair, so MB52 still answers for it',
  );
});

test('an unknown plant or material is counted on whichever extract it came from', () => {
  const out = mergeStock({
    a4: [a4('9999', 'C', 5), a4('1116', 'NOPE', 5)],
    mb52: [a4('9999', 'C', 5)],
    knownPlant: (p) => p === '1116',
    knownItem: (m) => m !== 'NOPE',
  });
  assert.equal(out.counts.a4Dropped, 2);
  assert.equal(out.counts.mb52Dropped, 1);
  assert.deepEqual(out.rows, []);
});

test('a location is made once per plant and code, and an unusable code becomes NOSLOC', () => {
  const out = mergeStock({
    a4: [a4('1116', 'A', 1, 'R001'), a4('1116', 'B', 2, 'R001'), a4('1116', 'C', 3, 'bad code!')],
    mb52: [a4('1116', 'D', 4, 'R001'), a4('1132', 'E', 5, 'R001')],
  });
  assert.deepEqual(
    out.locations.map((l) => [l.plant, l.code]),
    [
      ['1116', 'R001'],
      ['1116', 'NOSLOC'],
      ['1132', 'R001'],
    ],
  );
  assert.equal(
    out.locations.find((l) => l.code === 'NOSLOC').name,
    'Rows without a storage location',
  );
  // Both extracts share the plant's location rather than each making its own.
  assert.equal(out.rows.filter((r) => r.location === 'R001' && r.plant === '1116').length, 3);
});

test('the same material at two storage locations keeps both positions', () => {
  // Barjora's components sit in several SAP storage locations; summing them here would lose the
  // location the planner walks to, and the engine adds the nettable ones up itself.
  const out = mergeStock({
    a4: [],
    mb52: [a4('1111', 'C', 15, 'P007'), a4('1111', 'C', 103, 'R001'), a4('1111', 'C', 50, 'R002')],
  });
  assert.equal(out.rows.length, 3);
  assert.equal(
    out.rows.reduce((t, r) => t + r.qty, 0),
    168,
  );
  assert.equal(out.counts.mb52Materials, 1, 'one material, three positions');
});

// ---- topping up a company that already holds some of this ------------------
// `scripts/add-missing-stock.mjs` exists so the merged positions can reach a company that is
// already live without reloading it and losing its hand-entered shifts. Everything it writes is
// an append-only OPENING movement, so the one thing it must never do is restate a position.

const pos = (plant, item, location = 'R001', source = 'A4') => ({
  plant,
  location,
  item,
  qty: 10,
  source,
});

test('a position the company already holds is not written again', () => {
  const out = positionsToAdd({
    rows: [pos('1116', 'FOAM'), pos('1116', 'WRAPPER')],
    held: new Set(['1116|FOAM']),
  });
  assert.deepEqual(
    out.map((r) => r.item),
    ['WRAPPER'],
  );
});

test('a second storage location is the same position, not a new one', () => {
  // The pack names the same plant and material at three locations. A company that already holds
  // the pair would end up with four times the stock if location were part of the test, and the
  // planner would be told there is foam that nobody has.
  const out = positionsToAdd({
    rows: [pos('1116', 'FOAM', 'R001'), pos('1116', 'FOAM', 'R002'), pos('1116', 'FOAM', 'R003')],
    held: new Set(['1116|FOAM']),
  });
  assert.equal(out.length, 0);
});

test('holding a material at one plant says nothing about another plant', () => {
  const out = positionsToAdd({
    rows: [pos('1111', 'WRAPPER'), pos('1116', 'WRAPPER')],
    held: new Set(['1111|WRAPPER']),
  });
  assert.deepEqual(
    out.map((r) => r.plant),
    ['1116'],
  );
});

test('a company holding nothing gets every merged position', () => {
  const rows = [pos('1116', 'FOAM'), pos('1116', 'WRAPPER'), pos('1131', 'FOAM')];
  assert.equal(positionsToAdd({ rows, held: new Set() }).length, 3);
  assert.equal(positionsToAdd({ rows }).length, 3, 'no held set at all is not an error');
});

// A zero that is written down has to be a zero somebody reported. Both loaders read the pack with a
// general-purpose `num()` whose answer for an empty cell is 0, because `Number('') === 0`. While a
// zero was dropped that cost nothing; the moment a zero became a position known to be empty it
// would have put the client's name to an answer the client never gave.
test('a blank cell is not a zero, however the loader reads it', () => {
  assert.equal(stockQuantity(''), null);
  assert.equal(stockQuantity('   '), null);
  assert.equal(stockQuantity(null), null);
  assert.equal(stockQuantity('not a number'), null);
  assert.equal(stockQuantity('0'), 0);
  assert.equal(stockQuantity('1,250.5'), 1250.5);
  // And read through it, a blank leaves the pair unclaimed, so the older extract may still answer.
  const out = mergeStock({
    a4: [a4('1116', 'C', stockQuantity(''))],
    mb52: [a4('1116', 'C', stockQuantity('12'))],
  });
  assert.deepEqual(
    out.rows.map((r) => [r.item, r.qty, r.source]),
    [['C', 12, 'MB52']],
  );
  assert.equal(out.counts.a4ZeroOnly, 0);
  assert.equal(out.counts.zeroRows, 0);
});

// And the loaders must actually use it: a second reading of the same cell is how the two drifted.
test('both loaders read a stock quantity through that one rule', () => {
  for (const file of ['scripts/load-nilkamal-realdata.mjs', 'scripts/add-missing-stock.mjs']) {
    const src = readFileSync(new URL('../' + file, import.meta.url), 'utf8');
    assert.equal(
      [...src.matchAll(/qty: stockQuantity\(r\.unrestricted_qty\)/g)].length,
      2,
      `${file} no longer reads both extracts' quantities through stockQuantity`,
    );
    assert.ok(
      !/qty: num\(/.test(src),
      `${file} reads a stock quantity with its own num(), where a blank cell is a zero`,
    );
  }
});
