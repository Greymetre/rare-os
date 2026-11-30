// RCH-9: the rules a shelf audit is judged by.
//
// The client's screen is four buttons against each item, a photo and one save. The interesting
// part is not the saving; it is what the answers are allowed to be, and what is read back out of
// them afterwards without being stored.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STOCK_STATES,
  gapsIn,
  isStockState,
  reviewAnswers,
  summarise,
  unanswered,
} from '../packages/engines/stock.mjs';

const offered = [
  { item_id: 'i1', item: 'MFRCFSSFBND78725', item_name: 'Comfispine 5 Soft' },
  { item_id: 'i2', item: 'MFROBNWHTGRN75606', item_name: 'Ortho Bounce 6' },
  { item_id: 'i3', item: 'MFRRGLBLUDSQ78725', item_name: 'Regal Foam M Blu' },
  { item_id: 'i4', item: 'MFRTDZREDSSQ72484', item_name: 'Trendzzz Foam M Red' },
];

test('the four answers of the design, and no fifth', () => {
  assert.deepEqual([...STOCK_STATES], ['IN_STOCK', 'LOW', 'OUT', 'NOT_KEPT']);
  for (const state of STOCK_STATES) assert.equal(isStockState(state), true);
  // The most likely wrong guesses, each of which would otherwise reach the database check.
  for (const wrong of ['IN STOCK', 'in_stock', 'MISSING', '', null, undefined, 'NOT KEPT'])
    assert.equal(isStockState(wrong), false, `${String(wrong)} is not a shelf state`);
});

test('an answer for an item this counter is not offered is refused, not ignored', () => {
  const { lines, problems, ok } = reviewAnswers(offered, [
    { item_id: 'i1', state: 'IN_STOCK' },
    { item_id: 'not-on-this-price-list', state: 'OUT' },
  ]);
  assert.equal(ok, false);
  assert.deepEqual(lines, [{ item_id: 'i1', state: 'IN_STOCK' }]);
  assert.deepEqual(problems, [{ item_id: 'not-on-this-price-list', reason: 'NOT_OFFERED' }]);
});

test('the same item answered twice is a bug, because two answers would read as two shelves', () => {
  const { problems, ok } = reviewAnswers(offered, [
    { item_id: 'i2', state: 'LOW' },
    { item_id: 'i2', state: 'OUT' },
  ]);
  assert.equal(ok, false);
  assert.deepEqual(problems, [{ item_id: 'i2', reason: 'ANSWERED_TWICE' }]);
});

test('a state the design does not offer is named in the refusal', () => {
  const { problems } = reviewAnswers(offered, [{ item_id: 'i3', state: 'MISSING' }]);
  assert.deepEqual(problems, [{ item_id: 'i3', reason: 'UNKNOWN_STATE', state: 'MISSING' }]);
});

test('a check with nothing answered is not a check', () => {
  assert.equal(reviewAnswers(offered, []).ok, false);
  assert.deepEqual(reviewAnswers(offered, []).problems, [
    { item_id: '', reason: 'NOTHING_ANSWERED' },
  ]);
  assert.equal(reviewAnswers(offered, null).ok, false);
});

test('a complete shelf passes and keeps the answers in the order they were given', () => {
  const answers = [
    { item_id: 'i1', state: 'IN_STOCK' },
    { item_id: 'i2', state: 'LOW' },
    { item_id: 'i3', state: 'OUT' },
    { item_id: 'i4', state: 'NOT_KEPT' },
  ];
  const { lines, problems, ok } = reviewAnswers(offered, answers);
  assert.equal(ok, true);
  assert.deepEqual(problems, []);
  assert.deepEqual(lines, answers);
});

test('a rep stopped halfway leaves the rest unanswered, which is not an error', () => {
  const { lines, ok } = reviewAnswers(offered, [{ item_id: 'i1', state: 'IN_STOCK' }]);
  assert.equal(ok, true);
  assert.deepEqual(unanswered(offered, lines), ['i2', 'i3', 'i4']);
});

test('out of stock and not kept are never added together', () => {
  const lines = [
    { item_id: 'i1', state: 'IN_STOCK' },
    { item_id: 'i2', state: 'OUT' },
    { item_id: 'i3', state: 'OUT' },
    { item_id: 'i4', state: 'NOT_KEPT' },
  ];
  const s = summarise(offered, lines);
  assert.equal(s.offered, 4);
  assert.equal(s.answered, 4);
  assert.equal(s.unanswered, 0);
  // Three items are carried by this counter; one is not carried at all.
  assert.equal(s.kept, 3);
  assert.equal(s.out_of_stock, 2);
  assert.equal(s.gaps, 1);
  assert.deepEqual(s.counts, { IN_STOCK: 1, LOW: 0, OUT: 2, NOT_KEPT: 1 });
});

test('a range gap is read out of the answers, with the item named so somebody can act', () => {
  const lines = [
    { item_id: 'i1', state: 'IN_STOCK' },
    { item_id: 'i4', state: 'NOT_KEPT' },
  ];
  assert.deepEqual(gapsIn(offered, lines), [
    { item_id: 'i4', item: 'MFRTDZREDSSQ72484', item_name: 'Trendzzz Foam M Red' },
  ]);
});

test('a gap stops existing when the item leaves the price list, because nothing was stored', () => {
  const lines = [{ item_id: 'i4', state: 'NOT_KEPT' }];
  // The same answers, read against a price list that no longer carries that item.
  const shortened = offered.slice(0, 3);
  assert.equal(gapsIn(offered, lines).length, 1);
  assert.deepEqual(gapsIn(shortened, lines), [{ item_id: 'i4', item: '', item_name: '' }]);
  // And the same answers can no longer be saved at all against the shortened list.
  assert.equal(reviewAnswers(shortened, lines).ok, false);
});

test('an empty shelf of offers answers nothing and counts nothing', () => {
  assert.deepEqual(summarise([], []), {
    offered: 0,
    answered: 0,
    unanswered: 0,
    kept: 0,
    counts: { IN_STOCK: 0, LOW: 0, OUT: 0, NOT_KEPT: 0 },
    out_of_stock: 0,
    gaps: 0,
  });
  assert.deepEqual(gapsIn(null, null), []);
  assert.deepEqual(unanswered(null, null), []);
});
