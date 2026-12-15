// AV-13.7 (step 1) a work order's completion read off the floor instead of typed at the end.
// Every case here is a floor situation: a lot through three machines, a lot a re-plan split in
// two, a run somebody left open, and an order the shop floor never saw.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  completionFigures,
  completionProblems,
  floorCompletion,
  lastOperation,
  madeOnTheFloor,
  minutesOnTheFloor,
} from '../packages/engines/completion.mjs';

const T = (hhmm) => `2026-12-15T${hhmm}:00.000Z`;

// WO1 runs CUT (10), SEW (20), PACK (30). PACK is the end of its route.
const job = (over = {}) => ({
  approval_id: 'a1',
  lot_id: 'WO1',
  parent_lot: 'WO1',
  sequence: 10,
  operation_code: 'CUT',
  quantity: 60,
  ...over,
});
const route = () => [
  job(),
  job({ sequence: 20, operation_code: 'SEW' }),
  job({ sequence: 30, operation_code: 'PACK' }),
];
const entry = (sequence, good, reject = 0, lotId = 'WO1') => ({
  lot_id: lotId,
  sequence,
  good_quantity: good,
  reject_quantity: reject,
  reported_at: T('09:00'),
});
const run = (from, to) => ({ started_at: T(from), ended_at: to === null ? null : T(to) });

test('AV-13.7 what left the order is what came off its last operation, not the sum of them', () => {
  const jobs = route();
  // The same 60 pieces pass three machines. Summing every step would say 178 were made.
  const entries = [entry(10, 60), entry(20, 59, 1), entry(30, 59)];
  assert.equal(lastOperation(jobs), 30);
  assert.equal(madeOnTheFloor(jobs, entries), 59);
  assert.notEqual(
    madeOnTheFloor(jobs, entries),
    entries.reduce((n, e) => n + e.good_quantity, 0),
  );
});

test('AV-13.7 a lot a re-plan split in two is still one lot', () => {
  // AV-13.4 moves the remainder of PACK onto another machine as `WO1~R1`. Both segments are the
  // same operation of the same order, so what left the order is both halves.
  const jobs = [...route(), job({ sequence: 30, operation_code: 'PACK', lot_id: 'WO1~R1' })];
  const entries = [entry(30, 20), entry(30, 38, 0, 'WO1~R1')];
  assert.equal(madeOnTheFloor(jobs, entries), 58);
});

test('AV-13.7 rejects do not leave the order as product', () => {
  const jobs = route();
  assert.equal(madeOnTheFloor(jobs, [entry(30, 55, 5)]), 55);
});

test('AV-13.7 minutes come from closed runs; an open one is work in progress', () => {
  assert.equal(minutesOnTheFloor([run('08:00', '09:30'), run('10:00', '10:15')]), 105);
  assert.equal(minutesOnTheFloor([run('08:00', '09:00'), run('10:00', null)]), 60);
  assert.equal(minutesOnTheFloor([]), 0);
  // A run whose end is before its start is not arithmetic anybody should act on.
  assert.equal(minutesOnTheFloor([run('10:00', '09:00')]), 0);
});

test('AV-13.7 an order the floor never saw keeps AV-9 typed figures', () => {
  const floor = floorCompletion({ jobs: [], entries: [], sessions: [] });
  assert.equal(floor.reported, false);
  assert.deepEqual(completionProblems({ floor, typed: { quantity: 40, elapsed: 90 } }), []);
  const figures = completionFigures({ floor, typed: { quantity: 40, elapsed: 90 } });
  assert.equal(figures.source, 'typed');
  assert.equal(figures.quantity, 40);
  assert.equal(figures.elapsed, 90);
  assert.match(figures.sentence, /Nothing was reported/);
});

test('AV-13.7 where the floor reported, its figures are the ones recorded', () => {
  const floor = floorCompletion({
    jobs: route(),
    entries: [entry(10, 60), entry(30, 58, 2)],
    sessions: [run('08:00', '09:30')],
  });
  assert.equal(floor.reported, true);
  assert.equal(floor.quantity, 58);
  assert.equal(floor.elapsed, 90);
  assert.equal(floor.operationCode, 'PACK');
  const figures = completionFigures({ floor, typed: {} });
  assert.equal(figures.source, 'floor');
  assert.equal(figures.quantity, 58);
  assert.equal(figures.elapsed, 90);
  assert.match(figures.sentence, /58 good off PACK/);
});

test('AV-13.7 a figure typed over the floor is refused, not quietly accepted', () => {
  const floor = floorCompletion({
    jobs: route(),
    entries: [entry(30, 58)],
    sessions: [run('08:00', '09:30')],
  });
  assert.deepEqual(completionProblems({ floor, typed: { quantity: 58, elapsed: 90 } }), []);
  const wrong = completionProblems({ floor, typed: { quantity: 60, elapsed: 90 } });
  assert.equal(wrong.length, 1);
  assert.match(wrong[0], /read from the floor's reports \(58\), not typed/);
  const slow = completionProblems({ floor, typed: { quantity: 58, elapsed: 120 } });
  assert.match(slow[0], /read from the runs on it \(90\), not typed/);
});

test('AV-13.7 an order with a run still open cannot be called finished', () => {
  const floor = floorCompletion({
    jobs: route(),
    entries: [entry(30, 20)],
    sessions: [run('08:00', '09:00'), run('09:00', null)],
  });
  assert.equal(floor.openRuns, 1);
  const problems = completionProblems({ floor, typed: {} });
  assert.match(problems[0], /1 run\(s\).*have not been ended/);
});

test('AV-13.7 the floor cannot report more than the order asked for', () => {
  const floor = floorCompletion({
    jobs: route(),
    entries: [entry(30, 70)],
    sessions: [run('08:00', '09:00')],
  });
  const problems = completionProblems({ floor, typed: {}, ordered: 60 });
  assert.match(problems[0], /reports 70 good, which is more than the 60/);
});

test('AV-13.7 reported but nothing good off the end yet is not a completion', () => {
  const floor = floorCompletion({
    jobs: route(),
    entries: [entry(10, 60)],
    sessions: [run('08:00', '09:00')],
  });
  assert.equal(floor.reported, true);
  assert.equal(floor.quantity, 0);
  assert.match(completionProblems({ floor, typed: {} })[0], /nothing good has come off/);
});
