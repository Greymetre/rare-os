// AV-13.4 (step 2) the constrained replay. Every case here is a floor situation, not a function
// call: a machine stops with nothing started on it, with half a lot made on it, with nowhere to
// send the work, and with the lot behind it waiting.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  blockedLanes,
  laneOverlaps,
  rateOf,
  replan,
  segmentName,
} from '../packages/engines/replan.mjs';
import { tallies, upstreamReady, isDone } from '../packages/engines/report.mjs';

const T = (hhmm) => `2026-12-14T${hhmm}:00.000Z`;
const NOW = T('06:45');

// CUT has two machines, PACK one. WO1 cuts on machine 1 and packs after; WO2 cuts on machine 2.
const job = (over = {}) => ({
  parent_lot: 'WO1',
  lot_id: 'WO1',
  sequence: 10,
  operation_code: 'CUT',
  resource_id: 'cut',
  machine: 1,
  production_order_id: 'po1',
  quantity: 60,
  planned_start: T('06:00'),
  planned_finish: T('07:00'),
  material_released: true,
  gate_reason: '',
  ...over,
});
const machines = new Map([
  ['cut', 2],
  ['pack', 1],
]);
const baseline = () => [
  job(),
  job({
    sequence: 20,
    operation_code: 'PACK',
    resource_id: 'pack',
    machine: 1,
    planned_start: T('07:00'),
    planned_finish: T('07:30'),
  }),
  job({
    parent_lot: 'WO2',
    lot_id: 'WO2',
    production_order_id: 'po2',
    machine: 2,
    quantity: 40,
    planned_start: T('06:00'),
    planned_finish: T('06:40'),
  }),
];
const stop = (over = {}) => ({
  resource_id: 'cut',
  machine: 1,
  started_at: T('06:30'),
  expected_return_at: T('08:30'),
  returned_at: null,
  ...over,
});
const entry = (lotId, sequence, good, reject = 0) => ({
  lot_id: lotId,
  sequence,
  good_quantity: good,
  reject_quantity: reject,
});
const find = (rows, lotId, sequence) =>
  rows.find((r) => r.lotId === lotId && r.sequence === sequence);

test('AV-13.4 a replay with nothing stopped moves nothing, and plans nothing in the past', () => {
  const jobs = baseline();
  const out = replan({ jobs, totals: tallies([]), stops: [], machines, now: NOW });
  assert.equal(out.problems.length, 0);
  assert.equal(out.rows.length, 3);
  assert.equal(out.summary.moved + out.summary.split, 0, 'nothing moves and nothing is split');
  for (const row of out.rows) {
    const was = jobs.find((j) => j.lot_id === row.lotId && Number(j.sequence) === row.sequence);
    assert.equal(row.machine, Number(was.machine), 'every lane keeps its work');
    assert.equal(row.quantity, Number(was.quantity));
    // A plan that still says 06:00 at a quarter to seven is a plan nobody can work to.
    assert.ok(
      Date.parse(row.plannedStart) >= Date.parse(NOW),
      `${row.lotId}/${row.sequence} is planned in the past`,
    );
  }
  assert.equal(find(out.rows, 'WO1', 10).plannedStart, NOW);
  assert.equal(find(out.rows, 'WO1', 20).plannedStart, T('07:45'), 'the pack waits for its cut');
  assert.equal(laneOverlaps(out.rows).length, 0);
});

test('AV-13.4 work nobody has started moves to the machine next door', () => {
  const jobs = baseline();
  const out = replan({ jobs, totals: tallies([]), stops: [stop()], machines, now: NOW });
  const cut = find(out.rows, 'WO1', 10);
  assert.equal(cut.machine, 2, 'the free machine of the same resource');
  assert.equal(cut.quantity, 60, 'nothing was made, so nothing is split');
  assert.equal(cut.plannedStart, NOW);
  assert.deepEqual(
    out.changes.map((c) => [c.kind, c.lotId, c.sequence, c.fromMachine, c.toMachine]),
    [
      ['moved', 'WO1', 10, 1, 2],
      ['delayed', 'WO2', 10, 2, 2],
      ['delayed', 'WO1', 20, 1, 1],
    ],
    'the cut moves, and what stood behind it is told it starts later',
  );
  // Work keeps the place the approved plan gave it. WO1 wanted the hour WO2 wanted, so on the
  // machine that took it WO2 now waits behind it -- nobody is quietly overtaken.
  assert.equal(find(out.rows, 'WO2', 10).plannedStart, T('07:45'));
  assert.equal(find(out.rows, 'WO1', 20).plannedStart, T('07:45'));
  assert.equal(laneOverlaps(out.rows).length, 0);
});

test('AV-13.4 half a lot made is a segment, not a rewritten quantity', () => {
  const jobs = baseline();
  const totals = tallies([entry('WO1', 10, 20, 2)]);
  const out = replan({ jobs, totals, stops: [stop()], machines, now: NOW });

  const made = find(out.rows, 'WO1', 10);
  const rest = find(out.rows, 'WO1~R1', 10);
  assert.ok(made && rest, 'both halves are in the proposal');
  assert.equal(made.machine, 1, 'what was made stays on the machine that made it');
  assert.equal(made.quantity, 22, 'good and reject both came off this operation');
  assert.equal(rest.machine, 2);
  assert.equal(rest.quantity, 38);
  assert.equal(made.quantity + rest.quantity, 60, 'a split never invents or loses a unit');
  assert.equal(rest.segment, true);
  assert.equal(made.segment, false);
  // The part already made cannot still be finishing in the future.
  assert.ok(Date.parse(made.plannedFinish) <= Date.parse(NOW));
  // The rest is planned at the per-unit rate the planner approved: 60 units in an hour.
  assert.equal(
    (Date.parse(rest.plannedFinish) - Date.parse(rest.plannedStart)) / 60000,
    38,
    '38 units at one minute each',
  );

  const split = out.changes.find((c) => c.kind === 'split');
  assert.deepEqual(
    { done: split.done, remaining: split.remaining, segment: split.segment },
    { done: 22, remaining: 38, segment: 'WO1~R1' },
  );
});

test('AV-13.4 the operation behind a split waits for both halves', () => {
  // The proposal's own rows, read by AV-13.3's gate: packing may not start until every lane of
  // the cut is finished, and a split made two of them.
  const rows = [
    { parent_lot: 'WO1', lot_id: 'WO1', sequence: 10, quantity: 22 },
    { parent_lot: 'WO1', lot_id: 'WO1~R1', sequence: 10, quantity: 38 },
    { parent_lot: 'WO1', lot_id: 'WO1', sequence: 20, quantity: 60 },
  ];
  const pack = rows[2];
  const half = tallies([entry('WO1', 10, 22)]);
  assert.equal(isDone(rows, half, rows[0]), true);
  assert.equal(upstreamReady(rows, half, pack), false, 'one half done is not the batch');
  const both = tallies([entry('WO1', 10, 22), entry('WO1~R1', 10, 38)]);
  assert.equal(upstreamReady(rows, both, pack), true);
});

test('AV-13.4 a resource with one machine waits for the return instead of moving', () => {
  const jobs = baseline();
  const out = replan({
    jobs,
    totals: tallies([]),
    stops: [stop({ resource_id: 'pack' })],
    machines,
    now: NOW,
  });
  const pack = find(out.rows, 'WO1', 20);
  assert.equal(pack.machine, 1, 'there is nowhere else to send it');
  assert.equal(pack.plannedStart, T('08:30'), 'it starts when the machine is expected back');
  assert.equal(out.changes.find((c) => c.lotId === 'WO1' && c.sequence === 20).kind, 'delayed');
  assert.equal(laneOverlaps(out.rows).length, 0);
});

test('AV-13.4 a stop against the whole resource blocks every machine on it', () => {
  const jobs = baseline();
  const blocked = blockedLanes([stop({ machine: null })], machines, Date.parse(NOW));
  assert.deepEqual([...blocked.keys()].sort(), ['cut|1', 'cut|2']);
  const out = replan({
    jobs,
    totals: tallies([]),
    stops: [stop({ machine: null })],
    machines,
    now: NOW,
  });
  // Both cuts stay where they are -- there is no running machine on that resource -- and both
  // wait for the return.
  for (const lot of ['WO1', 'WO2']) {
    const row = find(out.rows, lot, 10);
    assert.equal(row.plannedStart, T('08:30'));
  }
  assert.equal(laneOverlaps(out.rows).length, 0);
});

test('AV-13.4 an expected return that has already passed plans from now, and still blocks', () => {
  const jobs = baseline();
  const late = stop({ started_at: T('03:00'), expected_return_at: T('04:00') });
  const blocked = blockedLanes([late], machines, Date.parse(NOW));
  assert.equal(
    blocked.get('cut|1'),
    Date.parse(NOW),
    'the lane is not free because the guess ran out',
  );
  const out = replan({ jobs, totals: tallies([]), stops: [late], machines, now: NOW });
  assert.equal(find(out.rows, 'WO1', 10).machine, 2);
});

test('AV-13.4 finished work is history: it keeps its lane and its window', () => {
  const jobs = baseline();
  const totals = tallies([entry('WO1', 10, 60)]);
  const out = replan({ jobs, totals, stops: [stop()], machines, now: NOW });
  const cut = find(out.rows, 'WO1', 10);
  assert.equal(cut.machine, 1);
  assert.equal(cut.plannedStart, T('06:00'));
  assert.equal(cut.quantity, 60);
  assert.equal(find(out.rows, 'WO1~R1', 10), undefined, 'nothing is left to split');
  // And packing keeps its 07:00. The cut came off early, but a re-plan moves work later and
  // never earlier: the slip, the materials and the person were arranged around 07:00.
  assert.equal(find(out.rows, 'WO1', 20).plannedStart, T('07:00'));
});

test('AV-13.4 held work is carried over and takes no lane time', () => {
  const jobs = baseline().concat(
    job({
      parent_lot: 'WO3',
      lot_id: 'WO3',
      production_order_id: 'po3',
      machine: 2,
      material_released: false,
      gate_reason: 'Components short',
      planned_start: T('06:40'),
      planned_finish: T('07:20'),
    }),
  );
  const out = replan({ jobs, totals: tallies([]), stops: [stop()], machines, now: NOW });
  const held = find(out.rows, 'WO3', 10);
  assert.equal(held.materialReleased, false);
  assert.equal(held.gateReason, 'Components short');
  assert.equal(held.plannedStart, T('06:40'), 'a held lot is not re-planned');
  // WO1's cut lands on machine 2 across the held window, and that is not an overlap: the held
  // lot is never offered to a machine.
  assert.equal(find(out.rows, 'WO1', 10).machine, 2);
  assert.equal(laneOverlaps(out.rows).length, 0);
});

test('AV-13.4 two lots on one machine at one time is refused, not proposed', () => {
  const clash = [
    {
      lotId: 'A',
      machine: 1,
      resourceId: 'cut',
      plannedStart: T('06:00'),
      plannedFinish: T('07:00'),
      materialReleased: true,
    },
    {
      lotId: 'B',
      machine: 1,
      resourceId: 'cut',
      plannedStart: T('06:30'),
      plannedFinish: T('07:30'),
      materialReleased: true,
    },
  ];
  assert.equal(laneOverlaps(clash).length, 1);
  assert.equal(laneOverlaps([clash[0], { ...clash[1], machine: 2 }]).length, 0);
});

test('AV-13.4 segments are numbered per operation, and the rate comes from the approved window', () => {
  const jobs = [job(), job({ lot_id: 'WO1~R1', quantity: 10 })];
  assert.equal(segmentName(jobs, jobs[0]), 'WO1~R2');
  assert.equal(
    segmentName([job()], job({ sequence: 20 })),
    'WO1~R1',
    'a different position starts again',
  );
  assert.equal(rateOf(job()) / 60000, 1, 'one minute a unit');
  assert.equal(rateOf(job({ quantity: 0 })), 0);
});

test('AV-13.4 the clock ticking while the planner reads is not a change', () => {
  // Half a minute late is not news. Without this, every proposal drawn a second after the last
  // one would list every unstarted lot as "delayed", and a planner who has to read noise stops
  // reading proposals at all.
  const jobs = [
    job({ planned_start: '2026-12-14T06:44:30.000Z', planned_finish: '2026-12-14T07:44:30.000Z' }),
  ];
  const out = replan({ jobs, totals: tallies([]), stops: [], machines, now: NOW });
  assert.deepEqual(out.changes, []);
  assert.equal(out.rows[0].plannedStart, NOW, 'the row still carries the honest time');
});

test('AV-13.4 a re-plan plans what the operation can make, not what the plan once said', () => {
  // The cut passed 58 good out of 60 and two were rejected. Rejects do not travel, so the pack
  // can never do 60 -- and a new plan that still said 60 would be asking for units that do not
  // exist. The operation in front of it is untouched: this is about what is downstream.
  const jobs = baseline();
  const totals = tallies([entry('WO1', 10, 58, 2), entry('WO2', 10, 40, 0)]);
  const out = replan({ jobs, totals, stops: [], machines, now: NOW });
  const pack = find(out.rows, 'WO1', 20);
  assert.equal(pack.quantity, 58);
  assert.equal(find(out.rows, 'WO1', 10).quantity, 60, 'what was made is still 60 of 60');
  // And a split of that operation adds back to 58, not to 60.
  const half = tallies([entry('WO1', 10, 58, 2), entry('WO1', 20, 20, 0)]);
  const split = replan({
    jobs,
    totals: half,
    stops: [stop({ resource_id: 'pack' })],
    machines: new Map([
      ['cut', 2],
      ['pack', 2],
    ]),
    now: NOW,
  });
  assert.equal(find(split.rows, 'WO1', 20).quantity, 20);
  assert.equal(find(split.rows, 'WO1~R1', 20).quantity, 38);
});

test('AV-13.9 a lane that has to change item is charged for its setup', () => {
  // CUT machine 1 stops at 06:30 with 20 of WO1 made. The remainder moves to machine 2, which is
  // in the middle of WO2 — a different item. A real machine does not take the next item without
  // being changed over, and a proposal that promises a finish without that time is a proposal
  // the floor cannot keep.
  const jobs = baseline().map((j) => ({
    ...j,
    item_id: j.parent_lot === 'WO1' ? 'FG1' : 'FG2',
  }));
  const totals = tallies([entry('WO1', 10, 20)]);
  const stops = [stop()];
  const free = replan({ jobs, totals, stops, machines, now: Date.parse(NOW) });
  const paid = replan({
    jobs,
    totals,
    stops,
    machines,
    changeovers: new Map([['cut', 30]]),
    now: Date.parse(NOW),
  });

  const moved = (out) => out.rows.find((r) => r.segment === true);
  assert.ok(moved(free), 'the remainder is a segment of its own');
  assert.equal(Number(moved(free).machine), 2);
  assert.equal(
    Date.parse(moved(paid).plannedStart) - Date.parse(moved(free).plannedStart),
    30 * 60000,
    'the segment waits the changeover out before it starts',
  );

  // The same item needs no change, so nothing is charged for it.
  const sameItem = jobs.map((j) => ({ ...j, item_id: 'FG1' }));
  const together = replan({
    jobs: sameItem,
    totals,
    stops,
    machines,
    changeovers: new Map([['cut', 30]]),
    now: Date.parse(NOW),
  });
  assert.equal(moved(together).plannedStart, moved(free).plannedStart);
});

test('AV-13.9 a lot that nothing happened to is not charged a second time', () => {
  // The approved window already has the scheduler's changeover inside it (AV-9's `allocate`).
  // Charging again would push a lane nothing happened to later every time the proposal was read,
  // so the setup is paid only on work this proposal moves.
  const jobs = baseline().map((j) => ({
    ...j,
    item_id: j.parent_lot === 'WO1' ? 'FG1' : 'FG2',
  }));
  const of = (changeover) =>
    replan({
      jobs,
      totals: tallies([]),
      stops: [],
      machines,
      changeovers: new Map([['cut', changeover]]),
      now: Date.parse(NOW),
    }).rows.map((r) => [r.lotId, r.sequence, r.plannedStart]);
  assert.deepEqual(of(30), of(0));
});
