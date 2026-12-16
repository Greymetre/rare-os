// AV-13.8 what the next shift inherits. Every case here is a handover somebody on a real floor
// would recognise: a step the night shift finished, one it got halfway through, a lot that was
// split in two and half made in each half, and an order that was closed while a machine was
// still on it.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  handover,
  handoverSentences,
  madeLastShift,
  openLastShift,
} from '../packages/engines/handover.mjs';
import { tallies } from '../packages/engines/report.mjs';

// A row of the shift that has just ended, as `shift_jobs` keeps it.
const was = (lotId, sequence, quantity, extra = {}) => ({
  parent_lot: extra.parent_lot ?? lotId,
  lot_id: lotId,
  sequence,
  operation_code: `OP${sequence}`,
  resource_id: extra.resource_id ?? 'r1',
  machine: extra.machine ?? 1,
  production_order_id: extra.production_order_id ?? 'po1',
  quantity,
  material_released: extra.material_released ?? true,
});

// A row the new publication drew, as `buildJobs` hands it over.
const next = (lotId, sequence, quantity, extra = {}) => ({
  parentLot: extra.parentLot ?? lotId,
  lotId,
  sequence,
  operationCode: `OP${sequence}`,
  resourceId: 'r1',
  machine: 1,
  productionOrderId: 'po1',
  quantity,
  startDate: '2026-12-16',
  startMinute: 360,
  finishDate: '2026-12-16',
  finishMinute: 420,
  materialReleased: true,
  gateReason: '',
});

const entry = (lotId, sequence, good, reject = 0) => ({
  lot_id: lotId,
  sequence,
  good_quantity: good,
  reject_quantity: reject,
});

test('a step the last shift finished is not offered again', () => {
  const result = handover({
    jobs: [next('WO1', 10, 60), next('WO1', 20, 60)],
    before: [was('WO1', 10, 60)],
    totals: tallies([entry('WO1', 10, 58, 2)]),
  });
  assert.deepEqual(
    result.jobs.map((j) => [j.lotId, j.sequence, j.quantity]),
    [['WO1', 20, 60]],
  );
  assert.equal(result.dropped.length, 1);
  assert.equal(result.dropped[0].made, 60);
  assert.equal(result.reduced.length, 0);
});

test('a step it half made comes back for what is left, not for the whole order', () => {
  const result = handover({
    jobs: [next('WO1', 10, 60)],
    before: [was('WO1', 10, 60)],
    totals: tallies([entry('WO1', 10, 25)]),
  });
  assert.equal(result.jobs.length, 1);
  assert.equal(result.jobs[0].quantity, 35);
  assert.deepEqual(result.reduced, [
    { lotId: 'WO1', sequence: 10, operationCode: 'OP10', was: 60, now: 35, made: 25 },
  ]);
});

test('rejects count as work done, because the pieces were cut either way', () => {
  // Twenty good and five spoiled is twenty-five pieces through the machine. Asking the next
  // shift for the remaining forty **and** the five again would be asking for sixty-five out of
  // an order of sixty. What the spoiled five cost is the remake list's question (AV-13.3).
  const result = handover({
    jobs: [next('WO1', 10, 60)],
    before: [was('WO1', 10, 60)],
    totals: tallies([entry('WO1', 10, 20, 5)]),
  });
  assert.equal(result.jobs[0].quantity, 35);
});

test('a lot split mid-shift adds its halves back together under the parent', () => {
  // AV-13.4 split WO1 step 10 across two lanes: 30 on WO1, 30 on WO1~R1. The order behind both
  // is still open, so the new publication plans WO1 whole, at 60. Matching on the parent lot is
  // what makes 18 + 22 reduce that one operation to 20; matching on the lot id would leave the
  // segment homeless and WO1 asking for all sixty again.
  const result = handover({
    jobs: [next('WO1', 10, 60)],
    before: [
      was('WO1', 10, 30),
      was('WO1~R1', 10, 30, { parent_lot: 'WO1', resource_id: 'r2', machine: 2 }),
    ],
    totals: tallies([entry('WO1', 10, 18), entry('WO1~R1', 10, 22)]),
  });
  assert.equal(result.jobs[0].quantity, 20);
  assert.equal(result.reduced[0].made, 40);
});

test('work that was made but is no longer in the plan is named, not swallowed', () => {
  const result = handover({
    jobs: [next('WO2', 10, 40)],
    before: [was('WO1', 10, 60)],
    totals: tallies([entry('WO1', 10, 15)]),
  });
  assert.equal(result.jobs.length, 1);
  assert.equal(result.jobs[0].quantity, 40);
  assert.equal(result.missing.length, 1);
  assert.deepEqual(
    { parentLot: result.missing[0].parentLot, open: result.missing[0].open },
    { parentLot: 'WO1', open: 45 },
  );
  assert.equal(result.totals.missingQuantity, 45);
});

test('held work is nobody owed work: the gate answers again in the new plan', () => {
  const result = handover({
    jobs: [next('WO2', 10, 40)],
    before: [was('WO1', 10, 60, { material_released: false })],
    totals: tallies([]),
  });
  assert.deepEqual(result.missing, []);
  assert.equal(result.totals.missingQuantity, 0);
});

test('more made than planned does not turn into a negative quantity', () => {
  const result = handover({
    jobs: [next('WO1', 10, 60)],
    before: [was('WO1', 10, 60)],
    totals: tallies([entry('WO1', 10, 75)]),
  });
  assert.deepEqual(result.jobs, []);
  assert.equal(result.dropped[0].made, 60);
});

test('a credit is spent once, even when the new plan draws the step twice', () => {
  const result = handover({
    jobs: [next('WO1', 10, 30), next('WO1~R1', 10, 30, { parentLot: 'WO1' }), next('WO1', 20, 60)],
    before: [was('WO1', 10, 60)],
    totals: tallies([entry('WO1', 10, 40)]),
  });
  const quantities = result.jobs.map((j) => [j.lotId, j.sequence, j.quantity]);
  assert.deepEqual(quantities, [
    ['WO1~R1', 10, 20],
    ['WO1', 20, 60],
  ]);
  assert.equal(result.totals.dropped, 1);
  assert.equal(result.totals.reduced, 1);
});

test('nothing reported means the published plan is approved untouched', () => {
  const jobs = [next('WO1', 10, 60), next('WO1', 20, 60)];
  const result = handover({ jobs, before: [was('WO1', 10, 60)], totals: tallies([]) });
  assert.deepEqual(result.jobs, jobs);
  assert.deepEqual(result.dropped, []);
  assert.deepEqual(result.reduced, []);
  // Step 10 is open, but the new plan contains it, so there is nothing to warn about.
  assert.equal(result.totals.missing, 0);
});

test('the first shift a plant ever approves has nothing behind it', () => {
  const jobs = [next('WO1', 10, 60)];
  const result = handover({ jobs });
  assert.deepEqual(result.jobs, jobs);
  assert.deepEqual(result.totals, {
    planned: 1,
    kept: 1,
    dropped: 0,
    reduced: 0,
    missing: 0,
    missingQuantity: 0,
  });
});

test('what was made is summed per step, with rejects, and only for released rows', () => {
  const made = madeLastShift(
    [
      was('WO1', 10, 30),
      was('WO1~R1', 10, 30, { parent_lot: 'WO1' }),
      was('WO2', 10, 40, { material_released: false }),
    ],
    tallies([entry('WO1', 10, 10, 1), entry('WO1~R1', 10, 5), entry('WO2', 10, 9)]),
  );
  assert.equal(made.size, 1);
  assert.equal([...made.values()][0], 16);
});

test('what is still open lists the lots it was spread over', () => {
  const open = openLastShift(
    [was('WO1', 10, 30), was('WO1~R1', 10, 30, { parent_lot: 'WO1' })],
    tallies([entry('WO1', 10, 30), entry('WO1~R1', 10, 10)]),
  );
  assert.equal(open.length, 1);
  assert.deepEqual(open[0].lots, ['WO1', 'WO1~R1']);
  assert.equal(open[0].open, 20);
});

test('the planner reads sentences, not a count', () => {
  const lines = handoverSentences(
    handover({
      jobs: [next('WO1', 10, 60), next('WO1', 20, 60)],
      before: [was('WO1', 10, 60), was('WO1', 20, 60), was('WO3', 10, 20)],
      totals: tallies([entry('WO1', 10, 60), entry('WO1', 20, 25), entry('WO3', 10, 5)]),
    }),
  );
  assert.equal(lines.length, 3);
  assert.match(lines[0], /WO1 step 20 \(OP20\): 25 of 60 was made last shift/);
  assert.match(lines[0], /asks for 35/);
  assert.match(lines[1], /WO1 step 10 \(OP10\) was finished last shift/);
  assert.match(lines[2], /WO3 step 10 \(OP10\) still has 15 to make and is not in this plan/);
  assert.deepEqual(handoverSentences(null), []);
});
