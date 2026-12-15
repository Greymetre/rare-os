// AV-13.4 (step 3) which paper a re-plan made wrong. Every case is a thing somebody has to do
// with a piece of paper: print a new one, replace one, or go and collect one.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  paperChanges,
  reprintSentence,
  reprintSummary,
  toReissue,
} from '../packages/engines/reprint.mjs';
import { buildSlips } from '../packages/engines/slip.mjs';

const job = (over = {}) => ({
  parent_lot: 'WO1',
  lot_id: 'WO1',
  sequence: 10,
  quantity: 60,
  planned_start: '2026-12-14T06:00:00.000Z',
  material_released: true,
  gate_reason: '',
  resource_name: 'CUT',
  order_no: 'WO1',
  order_type: 'MAKE',
  due_date: '2026-12-20',
  item_code: 'FG1',
  item_name: 'Mattress',
  item_family: 'FOAM',
  ...over,
});

test('AV-13.4 a lot that only moved machine needs no new paper', () => {
  // The slip carries a lot, a quantity and a route. It has never carried a machine number, and
  // both machines of a resource are the same station on the route -- so there is nothing on the
  // paper to be wrong. Reprinting it anyway would teach the floor that reprints mean nothing.
  const before = buildSlips([job({ machine: 1 })]);
  const after = buildSlips([job({ machine: 2 })]);
  assert.deepEqual(paperChanges(after, before), []);
});

test('AV-13.4 a split makes two pieces of paper wrong, and names each', () => {
  const before = buildSlips([job()]);
  const after = buildSlips([
    job({ quantity: 22 }),
    job({ lot_id: 'WO1~R1', quantity: 38, planned_start: '2026-12-14T08:00:00.000Z' }),
  ]);
  const changes = paperChanges(after, before);
  assert.deepEqual(
    changes.map((c) => [c.lotId, c.kind, c.wasQuantity, c.nowQuantity]),
    [
      ['WO1', 'quantity', 60, 22],
      ['WO1~R1', 'new', null, 38],
    ],
  );
  assert.equal(changes[1].segment, true, 'the remainder knows it is half a lot');
  assert.match(reprintSentence(changes[0]), /says 60, the plan now says 22/);
  assert.match(reprintSentence(changes[1]), /remainder of WO1, 38 to make/);
  assert.deepEqual(reprintSummary(changes), { total: 2, toPrint: 2, toCollect: 0 });
});

test('AV-13.4 paper for a lot the new revision does not have is collected, not printed', () => {
  const before = buildSlips([job(), job({ parent_lot: 'WO9', lot_id: 'WO9', order_no: 'WO9' })]);
  const after = buildSlips([job()]);
  const changes = paperChanges(after, before);
  assert.deepEqual(
    changes.map((c) => [c.lotId, c.kind, c.nowQuantity]),
    [['WO9', 'withdrawn', null]],
  );
  assert.match(reprintSentence(changes[0]), /Collect the slip for WO9[\s\S]*Nothing to print/);
  assert.deepEqual(reprintSummary(changes), { total: 1, toPrint: 0, toCollect: 1 });
});

test('AV-13.4 a route that changed is a new instruction, even at the same quantity', () => {
  const before = buildSlips([job(), job({ sequence: 20, resource_name: 'PACK' })]);
  const after = buildSlips([job(), job({ sequence: 20, resource_name: 'WRAP' })]);
  const changes = paperChanges(after, before);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].kind, 'route');
  assert.match(reprintSentence(changes[0]), /route has changed to CUT › WRAP/);
});

test('AV-13.4 one change per lot, and the first true thing is the one named', () => {
  // A lot can be new and have a different quantity at once; "new" is what the floor has to act
  // on, because there is no old slip to replace.
  const before = buildSlips([job()]);
  const after = buildSlips([job({ lot_id: 'WO1~R1', quantity: 38 }), job()]);
  const changes = paperChanges(after, before);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].kind, 'new');
});

test('AV-13.4 paper already reissued at this revision is not asked for twice', () => {
  const before = buildSlips([job()]);
  const after = buildSlips([job({ quantity: 22 }), job({ lot_id: 'WO1~R1', quantity: 38 })]);
  const changes = paperChanges(after, before);
  assert.equal(toReissue(changes, []).length, 2);
  assert.deepEqual(
    toReissue(changes, [{ lot_id: 'WO1' }]).map((c) => c.lotId),
    ['WO1~R1'],
  );
  assert.equal(toReissue(changes, [{ lot_id: 'WO1' }, { lot_id: 'WO1~R1' }]).length, 0);
});

test('AV-13.4 the first revision of a shift has overtaken no paper', () => {
  assert.deepEqual(paperChanges(buildSlips([job()]), null), []);
  // A revision whose predecessor printed nothing is a different thing, and does say so.
  assert.equal(paperChanges(buildSlips([job()]), []).length, 1);
  assert.deepEqual(reprintSummary([]), { total: 0, toPrint: 0, toCollect: 0 });
  assert.equal(reprintSentence(null), '');
});

test('AV-13.4 a held lot has no paper to make wrong', () => {
  // AV-13.2 prints nothing for a held lot, so it cannot appear here as withdrawn when the gate
  // closes on it -- it was never in anybody's hand.
  const before = buildSlips([job(), job({ lot_id: 'WO4', parent_lot: 'WO4', order_no: 'WO4' })]);
  const after = buildSlips([
    job(),
    job({
      lot_id: 'WO4',
      parent_lot: 'WO4',
      order_no: 'WO4',
      material_released: false,
      gate_reason: 'Components short',
    }),
  ]);
  assert.deepEqual(
    paperChanges(after, before).map((c) => [c.lotId, c.kind]),
    [['WO4', 'withdrawn']],
    'it was printed before the gate closed, so it does have to be collected',
  );
  assert.deepEqual(paperChanges(after, after), []);
});
