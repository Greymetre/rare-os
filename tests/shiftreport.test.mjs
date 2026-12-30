// AV-13.5 the two readings of a shift. Every case here is a floor situation: a machine nobody
// gave work to, a machine that has said nothing since the shift began, a lot half made, a
// planner who signs and then has four more entries land under their signature.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SILENT_MINUTES,
  carryOver,
  confirmProblems,
  confirmationState,
  laneList,
  liveFloor,
  lotProgress,
  operationState,
  reconciles,
  shiftReport,
  toMake,
} from '../packages/engines/shiftreport.mjs';
import { tallies } from '../packages/engines/report.mjs';

const T = (hhmm) => `2026-12-14T${hhmm}:00.000Z`;
const NOW = Date.parse(T('10:00'));
const SHIFT_START = T('06:00');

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
// WO1 cuts then packs; WO2 cuts on the second cutting machine.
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
const machines = [
  { id: 'cut', name: 'Cutting', section_name: 'Cutting', machine_count: 2 },
  { id: 'pack', name: 'Packing', section_name: 'Finishing', machine_count: 1 },
];
const entry = (lotId, sequence, good, reject = 0, over = {}) => ({
  lot_id: lotId,
  sequence,
  resource_id: 'cut',
  machine: 1,
  good_quantity: good,
  reject_quantity: reject,
  reported_at: T('09:50'),
  ...over,
});
const lane = (rows, resourceId, machine) =>
  rows.find((r) => r.resourceId === resourceId && r.machine === machine);
const floor = (over = {}) =>
  liveFloor({
    lanes: laneList(machines),
    jobs: baseline(),
    totals: tallies([]),
    sessions: [],
    stops: [],
    entries: [],
    shiftStart: SHIFT_START,
    now: NOW,
    ...over,
  });

test('AV-13.5 every lane is on the screen, including the one nobody gave work to', () => {
  const lanes = laneList(machines);
  assert.equal(lanes.length, 3, 'two cutting machines and one packing machine');
  const out = floor();
  assert.equal(out.lanes.length, 3);
  // All three lanes here have work, so add a machine nobody was given anything to do: its
  // emptiness is a fact the supervisor wants on the screen, not an absence to notice.
  const extra = floor({
    lanes: laneList([...machines, { id: 'weld', name: 'Welding', machine_count: 1 }]),
  });
  assert.equal(lane(extra.lanes, 'weld', 1).state, 'no_work');
  assert.equal(lane(extra.lanes, 'weld', 1).jobs, 0);
});

test('AV-13.5 a lane that has said nothing since the shift began is silent, not idle', () => {
  const quiet = floor();
  assert.equal(lane(quiet.lanes, 'cut', 1).state, 'silent');
  assert.equal(lane(quiet.lanes, 'cut', 1).silentFor, 240, 'four hours since the shift started');

  // Five minutes into the shift the same lane has said nothing and is not yet a problem.
  const young = floor({ now: Date.parse(T('06:05')) });
  assert.equal(lane(young.lanes, 'cut', 1).state, 'idle');
  assert.ok(lane(young.lanes, 'cut', 1).silentFor < SILENT_MINUTES);
});

test('AV-13.5 a running lane that reported recently is running, and silence is measured from it', () => {
  const out = floor({
    entries: [entry('WO1', 10, 20, 0, { reported_at: T('09:45') })],
    totals: tallies([entry('WO1', 10, 20)]),
    sessions: [{ id: 's1', lot_id: 'WO1', resource_id: 'cut', machine: 1, started_at: T('09:30') }],
  });
  const row = lane(out.lanes, 'cut', 1);
  assert.equal(row.state, 'running');
  assert.equal(row.lotId, 'WO1');
  assert.equal(row.runningFor, 30);
  assert.equal(row.silentFor, 15);
  assert.equal(row.good, 20);
});

test('AV-13.5 a stopped machine is down even when it is also silent and also behind', () => {
  const out = floor({
    stops: [
      {
        event_no: 7,
        resource_id: 'cut',
        machine: 1,
        reason: 'Die change',
        started_at: T('09:00'),
        returned_at: null,
      },
    ],
  });
  const row = lane(out.lanes, 'cut', 1);
  assert.equal(row.state, 'down', 'a lane somebody has already reported down is not "silent"');
  assert.equal(row.stop.eventNo, 7);
  assert.equal(row.downFor, 60);
  assert.equal(out.counts.down, 1);
  assert.equal(out.counts.silent, 2, 'the other two lanes are still silent');
  // Worst first: the down lane is the first row on the screen.
  assert.equal(out.lanes[0].state, 'down');
});

test('AV-13.5 a lane whose work is all made is finished, not idle', () => {
  const entries = [entry('WO2', 10, 40, 0, { machine: 2 })];
  const out = floor({ entries, totals: tallies(entries) });
  assert.equal(lane(out.lanes, 'cut', 2).state, 'done');
  assert.equal(lane(out.lanes, 'cut', 2).open, 0);
});

test('AV-13.5 a lot is behind when any of its operations is past its planned finish', () => {
  const out = lotProgress({ jobs: baseline(), totals: tallies([]), now: NOW });
  assert.equal(out.counts.lots, 2);
  assert.equal(out.counts.behind, 2, 'both lots are past 07:30 at ten o’clock');
  const wo1 = out.lots.find((l) => l.parentLot === 'WO1');
  assert.equal(wo1.operations, 2);
  assert.equal(wo1.completed, 0);
  assert.equal(wo1.onPlan, false);
});

test('AV-13.5 the three states are exhaustive and add back to the plan', () => {
  const cases = [
    { label: 'nothing reported', entries: [] },
    { label: 'one operation part made', entries: [entry('WO1', 10, 25)] },
    { label: 'one operation finished', entries: [entry('WO1', 10, 58, 2)] },
    {
      label: 'a whole lot through',
      entries: [entry('WO1', 10, 60), entry('WO1', 20, 60)],
    },
    {
      label: 'more reported than planned',
      entries: [entry('WO1', 10, 70)],
    },
  ];
  for (const c of cases) {
    const report = shiftReport({ jobs: baseline(), totals: tallies(c.entries) });
    assert.ok(reconciles(report.totals), `${c.label}: the figures must add up`);
    assert.equal(
      report.totals.planned,
      report.rows.length,
      `${c.label}: every released operation is one row`,
    );
    for (const row of report.rows)
      assert.ok(
        ['completed', 'partly_done', 'not_started'].includes(row.state),
        `${c.label}: ${row.lotId}/${row.sequence} is in no state at all`,
      );
  }
});

test('AV-13.5 an operation nothing has reached is not "finished" on an empty plan', () => {
  const jobs = baseline();
  const totals = tallies([]);
  // WO1/20 packs what WO1/10 cuts, and nothing has been cut. "0 of 0" is not done.
  assert.equal(toMake(jobs, totals, jobs[1]), 60, 'with nothing upstream the plan figure stands');
  assert.equal(operationState(jobs, totals, jobs[1]), 'not_started');
});

test('AV-13.5 an operation is finished at what reached it, not at what was planned', () => {
  const jobs = baseline();
  // 58 good and 2 rejects came off the cut: rejects do not travel, so packing owes 58.
  const totals = tallies([entry('WO1', 10, 58, 2)]);
  assert.equal(operationState(jobs, totals, jobs[0]), 'completed');
  assert.equal(toMake(jobs, totals, jobs[1]), 58);
  const half = tallies([entry('WO1', 10, 58, 2), entry('WO1', 20, 30)]);
  assert.equal(operationState(jobs, half, jobs[1]), 'partly_done');
  const all = tallies([entry('WO1', 10, 58, 2), entry('WO1', 20, 58)]);
  assert.equal(operationState(jobs, all, jobs[1]), 'completed');
});

test('AV-13.5 held work is listed apart and counted in no state', () => {
  const jobs = [
    ...baseline(),
    job({ lot_id: 'WO3', parent_lot: 'WO3', material_released: false, gate_reason: 'Resin short' }),
  ];
  const report = shiftReport({ jobs, totals: tallies([]) });
  assert.equal(report.totals.planned, 3, 'the held lot is not an operation of this plan');
  assert.equal(report.held.length, 1);
  assert.equal(report.held[0].reason, 'Resin short');
  assert.ok(reconciles(report.totals));
});

test('AV-13.5 what the next shift inherits is what is left, not what was planned', () => {
  const entries = [entry('WO1', 10, 60), entry('WO2', 10, 25, 0, { machine: 2 })];
  const carry = carryOver({ jobs: baseline(), totals: tallies(entries) });
  assert.equal(carry.totals.operations, 2, 'the pack and the rest of WO2');
  assert.equal(carry.totals.lots, 2);
  assert.equal(carry.totals.quantity, 60 + 15, 'the whole pack, and the 15 WO2 still owes');
  assert.ok(!carry.rows.some((r) => r.lotId === 'WO1' && r.sequence === 10));
});

test('AV-13.5 a confirmation goes stale when the floor reports again, it is not rewritten', () => {
  assert.deepEqual(confirmationState(null, 12), { state: 'none', since: 0 });
  const signed = { entries: 12, completed: 3 };
  assert.deepEqual(confirmationState(signed, 12), { state: 'confirmed', since: 0 });
  assert.deepEqual(confirmationState(signed, 16), { state: 'stale', since: 4 });
  // The figures signed at the time stay exactly as they were read.
  assert.equal(signed.completed, 3);
});

test('AV-13.5 confirming is refused on an empty plan, on figures that do not add up, and twice over', () => {
  const report = shiftReport({ jobs: baseline(), totals: tallies([entry('WO1', 10, 60)]) });
  assert.deepEqual(confirmProblems({ report, confirmation: null, entries: 1 }), []);

  const empty = shiftReport({ jobs: [], totals: tallies([]) });
  assert.match(confirmProblems({ report: empty, entries: 0 })[0], /nothing to confirm/i);

  const broken = {
    ...report,
    totals: { ...report.totals, completed: report.totals.completed + 1 },
  };
  assert.match(confirmProblems({ report: broken, entries: 1 })[0], /do not add up/i);

  const again = confirmProblems({ report, confirmation: { entries: 1 }, entries: 1 });
  assert.match(again[0], /already confirmed/i);
  // One more entry and the same planner may sign again.
  assert.deepEqual(confirmProblems({ report, confirmation: { entries: 1 }, entries: 2 }), []);
});

// The shift report is read by somebody deciding where a shift's time went, so each row says how
// long its own operation actually took. The number comes from the runs, never from the plan.
test('each shift report row says how long its operation took', () => {
  const jobs = baseline();
  const report = shiftReport({
    jobs,
    totals: tallies([]),
    sessions: [
      {
        id: 's1',
        lot_id: 'WO1',
        sequence: 10,
        started_at: '2026-12-29T06:05:00.000Z',
        ended_at: '2026-12-29T06:35:00.000Z',
      },
      // Still running: the row must not claim a duration for work nobody has finished.
      { id: 's2', lot_id: 'WO1', sequence: 20, started_at: '2026-12-29T07:00:00.000Z' },
    ],
  });
  const at = (lot, sequence) => report.rows.find((r) => r.lotId === lot && r.sequence === sequence);
  assert.equal(at('WO1', 10).minutes, 30);
  assert.equal(at('WO1', 10).endedAt, '2026-12-29T06:35:00.000Z');
  assert.equal(at('WO1', 20).running, true);
  assert.equal(at('WO1', 20).endedAt, null);
  // An operation that was never run says nothing, rather than reporting no time taken.
  assert.equal(at('WO2', 10).minutes, null);
  assert.equal(at('WO2', 10).runs, 0);
});

// A report asked the old way -- no sessions at all -- must still answer, because the screens are
// not the only caller: `confirmShift` reads the same shape to count a shift's operations.
test('a shift report built without any runs still answers', () => {
  const report = shiftReport({ jobs: baseline(), totals: tallies([]) });
  assert.ok(report.rows.length > 0);
  for (const row of report.rows) {
    assert.equal(row.minutes, null);
    assert.equal(row.running, false);
  }
});
