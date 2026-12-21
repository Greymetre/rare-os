import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  approvalProblems,
  buildJobs,
  clockOf,
  gateReason,
  jobSummary,
  laneJobs,
  minutesOfClock,
  released,
  shiftWindow,
  stampOf,
} from '../packages/engines/shift.mjs';

// 06:00-14:00 with a 30 minute break, then 14:00-22:00 with a 30 minute break.
const BLOCKS = [
  { offset: 0, minutes: 450, start: 360 },
  { offset: 450, minutes: 450, start: 840 },
];
const DAY_MINUTES = 900;
const DATES = ['2026-07-27', '2026-07-28', '2026-07-29'];

test('a lot is released only when its materials are settled, and a held one says why', () => {
  assert.equal(released('clear'), true);
  // A buffer being refilled still has its components on the floor today.
  assert.equal(released('replenish'), true);
  assert.equal(released('expedite'), false);
  assert.equal(released('unknown'), false);
  assert.equal(released(null), false);

  assert.equal(gateReason('clear'), '');
  assert.equal(gateReason('replenish'), '');
  assert.equal(gateReason('expedite'), 'Expedite or quote later');
  assert.equal(gateReason('unknown'), 'Cannot validate materials');
  // An order the readiness run never reached is held, not quietly released.
  assert.equal(gateReason(null), 'Planner material review required');
  assert.equal(gateReason('something new'), 'Planner material review required');
});

test('a working minute lands on the right day and the right clock time', () => {
  assert.deepEqual(clockOf(BLOCKS, DAY_MINUTES, 0), { day: 0, minuteOfDay: 360 });
  // The last minute of the first shift, before the second begins.
  assert.deepEqual(clockOf(BLOCKS, DAY_MINUTES, 449), { day: 0, minuteOfDay: 809 });
  // The first minute of the second shift jumps to its own clock start, not to 13:29.
  assert.deepEqual(clockOf(BLOCKS, DAY_MINUTES, 450), { day: 0, minuteOfDay: 840 });
  // A minute past the end of a day is the next working day, which need not be the next date.
  assert.deepEqual(clockOf(BLOCKS, DAY_MINUTES, 900), { day: 1, minuteOfDay: 360 });
  assert.equal(clockOf([], DAY_MINUTES, 0), null);
  assert.equal(clockOf(BLOCKS, 0, 0), null);
});

test('a minute past the end of the planned axis has no date, and is not invented', () => {
  assert.deepEqual(stampOf(BLOCKS, DAY_MINUTES, DATES, 450), {
    date: '2026-07-27',
    minuteOfDay: 840,
  });
  assert.deepEqual(stampOf(BLOCKS, DAY_MINUTES, DATES, 900), {
    date: '2026-07-28',
    minuteOfDay: 360,
  });
  // Day 3 of a three-day axis: the run never planned it.
  assert.equal(stampOf(BLOCKS, DAY_MINUTES, DATES, 2700), null);
});

test('a night shift ends on the next day instead of ending before it began', () => {
  const day = shiftWindow('2026-07-28', {
    name: 'A',
    sequence: 1,
    start_time: '06:00:00',
    end_time: '14:00:00',
  });
  assert.equal(day.overnight, false);
  assert.equal(day.startMinute, 360);
  assert.equal(day.endDate, '2026-07-28');

  const night = shiftWindow('2026-07-28', {
    name: 'C',
    sequence: 3,
    start_time: '22:00:00',
    end_time: '06:00:00',
  });
  assert.equal(night.overnight, true);
  assert.equal(night.endDate, '2026-07-29');
  assert.equal(night.endMinute, 360);

  // A shift that runs the full day round to the same time is a night shift too, not a zero one.
  const round = shiftWindow('2026-07-28', {
    name: 'Full',
    sequence: 4,
    start_time: '06:00:00',
    end_time: '06:00:00',
  });
  assert.equal(round.overnight, true);
  assert.equal(round.endDate, '2026-07-29');

  assert.equal(minutesOfClock('24:00'), null);
  assert.equal(minutesOfClock('06:70'), null);
  assert.equal(minutesOfClock(''), null);
  assert.equal(shiftWindow('2026-07-28', null), null);
});

test('each reason to refuse an approval names the one thing to fix', () => {
  // Nothing set up at all gives the two root causes and not a third repeating one of them:
  // "that shift is not on the calendar" would be noise when the calendar has no shifts.
  const all = approvalProblems({ run: null, shifts: [], operations: [], window: null });
  assert.equal(all.length, 2);
  assert.match(all[0], /No schedule has been published/);
  assert.match(all[1], /calendar has no shifts/);

  const noOps = approvalProblems({
    run: { id: 'r' },
    shifts: [{ sequence: 1 }],
    operations: [],
    window: { date: '2026-07-28' },
  });
  assert.deepEqual(noOps, ['The published schedule has no scheduled operations to approve.']);

  // A shift number the calendar does not have is its own sentence, not a silent empty list.
  const wrongShift = approvalProblems({
    run: { id: 'r' },
    shifts: [{ sequence: 1 }],
    operations: [{}],
    window: null,
  });
  assert.equal(wrongShift.length, 1);
  assert.match(wrongShift[0], /not on this plant/);

  assert.deepEqual(
    approvalProblems({
      run: { id: 'r' },
      shifts: [{ sequence: 1 }],
      operations: [{}],
      window: { date: '2026-07-28' },
    }),
    [],
  );
});

const PLANT = { blocks: BLOCKS, dayMinutes: DAY_MINUTES, dayDates: DATES };
const ORDERS = [
  { production_order_id: 'o1', order_no: 'PO-1', quantity: '10', material_check: 'clear' },
  { production_order_id: 'o2', order_no: 'PO-2', quantity: '4', material_check: 'expedite' },
  { production_order_id: 'o3', order_no: 'PO-3', quantity: '6', material_check: null },
];
const OPS = [
  {
    production_order_id: 'o2',
    sequence: 0,
    operation_code: 'QU02',
    resource_id: 'r1',
    machine: 1,
    start_min: 10,
    finish_min: 40,
  },
  {
    production_order_id: 'o1',
    sequence: 1,
    operation_code: 'TE02',
    resource_id: 'r2',
    machine: 2,
    start_min: 460,
    finish_min: 500,
  },
  {
    production_order_id: 'o1',
    sequence: 0,
    operation_code: 'QU02',
    resource_id: 'r1',
    machine: 1,
    start_min: 0,
    finish_min: 30,
  },
  {
    production_order_id: 'o3',
    sequence: 0,
    operation_code: 'QU02',
    resource_id: 'r1',
    machine: 2,
    start_min: 5,
    finish_min: 25,
  },
];

test('a job carries its lot, its lane and its clock times, in schedule order', () => {
  const jobs = buildJobs({ operations: OPS, orders: ORDERS, plant: PLANT });
  assert.equal(jobs.length, 4);
  // Earliest first; the lot id breaks a tie on the same minute.
  assert.deepEqual(
    jobs.map((j) => `${j.lotId}/${j.sequence}`),
    ['PO-1/0', 'PO-3/0', 'PO-2/0', 'PO-1/1'],
  );
  const first = jobs[0];
  // The lot id and the parent are the same until a re-plan splits remaining work.
  assert.equal(first.parentLot, 'PO-1');
  assert.equal(first.lotId, 'PO-1');
  assert.equal(first.startDate, '2026-07-27');
  assert.equal(first.startMinute, 360);
  assert.equal(first.finishMinute, 390);
  assert.equal(first.quantity, 10);

  // The second shift of the first day, not the second day.
  const tape = jobs.find((j) => j.operationCode === 'TE02');
  assert.equal(tape.startDate, '2026-07-27');
  assert.equal(tape.startMinute, 850);
});

test('a gated lot is kept with its reason, and an unreached one is held too', () => {
  const jobs = buildJobs({ operations: OPS, orders: ORDERS, plant: PLANT });
  const held = jobs.filter((j) => !j.materialReleased);
  assert.deepEqual(
    held.map((j) => [j.lotId, j.gateReason]),
    [
      ['PO-3', 'Planner material review required'],
      ['PO-2', 'Expedite or quote later'],
    ],
  );
  for (const j of jobs.filter((x) => x.materialReleased)) assert.equal(j.gateReason, '');
});

test('an operation whose order is not in the run is dropped, not guessed at', () => {
  const jobs = buildJobs({
    operations: [...OPS, { ...OPS[0], production_order_id: 'gone' }],
    orders: ORDERS,
    plant: PLANT,
  });
  assert.equal(jobs.length, 4);
  assert.equal(buildJobs({ operations: OPS, orders: ORDERS, plant: null }).length, 0);
});

test('a machine is offered only the lots it may actually start', () => {
  const jobs = buildJobs({ operations: OPS, orders: ORDERS, plant: PLANT });
  // Lane r1/1 holds PO-1 op 0 (released) and PO-2 op 0 (gated).
  const lane = laneJobs(jobs, { resourceId: 'r1', machine: 1 });
  assert.deepEqual(
    lane.map((j) => j.lotId),
    ['PO-1'],
  );
  // The gated one is in the snapshot, so the planner can see it; it is never in the lane list.
  assert.ok(jobs.some((j) => j.lotId === 'PO-2' && j.resourceId === 'r1' && j.machine === 1));

  // A window cuts the list without changing what is held back.
  assert.equal(
    laneJobs(jobs, { resourceId: 'r1', machine: 1, from: '2026-07-28 00:00' }).length,
    0,
  );
  assert.equal(
    laneJobs(jobs, { resourceId: 'r2', machine: 2, to: '2026-07-27 14:00' }).length,
    0,
    'the tape edge job starts at 14:10 and is outside a window that ends at 14:00',
  );
  assert.equal(laneJobs(jobs, { resourceId: 'r2', machine: 2 }).length, 1);
  // The machine number is part of the lane: r1/2 is a different machine from r1/1.
  assert.deepEqual(
    laneJobs(jobs, { resourceId: 'r1', machine: 2 }).map((j) => j.lotId),
    [],
  );
});

test('the summary counts reconcile with the rows it summarises', () => {
  const jobs = buildJobs({ operations: OPS, orders: ORDERS, plant: PLANT });
  const s = jobSummary(jobs);
  assert.equal(s.jobs, 4);
  assert.equal(s.lots, 3);
  assert.equal(s.released + s.held, s.jobs);
  assert.equal(s.held, 2);
  assert.deepEqual(s.heldLots, ['PO-2', 'PO-3']);
  // r1/1, r1/2, r2/2.
  assert.equal(s.lanes, 3);
  assert.deepEqual(jobSummary([]), {
    jobs: 0,
    lots: 0,
    released: 0,
    held: 0,
    heldLots: [],
    lanes: 0,
  });
});

// ---- a clock minute is a whole minute -------------------------------------
// LIVE, 21 Dec 2026. Barjora's stock finally let 75 of 179 operations reach a machine, and the
// very first Approve failed with nothing on screen but "The service is temporarily unavailable".
// The database had refused `invalid input syntax for type integer: "364.2"`: the schedule axis
// counts real cycle minutes, so a job can begin at 06:04:12, and `make_interval(mins=>...)` --
// and the column behind it -- take whole minutes. Nothing had ever reached that insert at this
// plant, because every operation was held for materials and a held plant approves nothing.

test('a job that starts between two minutes is given a whole clock minute', () => {
  const at = clockOf(BLOCKS, DAY_MINUTES, 4.2);
  assert.equal(at.minuteOfDay, 364, '06:04:12 belongs to 06:04');
  assert.ok(Number.isInteger(at.minuteOfDay));
  // Rounded, not truncated, so the shift list and the Scheduler screen -- which prints the same
  // minute with Math.round -- never disagree about when a lot starts.
  assert.equal(clockOf(BLOCKS, DAY_MINUTES, 4.6).minuteOfDay, 365);
  assert.equal(clockOf(BLOCKS, DAY_MINUTES, 449.9).minuteOfDay, 810);
  // The jump to the next block's own clock start survives a fractional minute.
  assert.equal(clockOf(BLOCKS, DAY_MINUTES, 450.4).minuteOfDay, 840);
  const next = clockOf(BLOCKS, DAY_MINUTES, 900.3);
  assert.deepEqual(next, { day: 1, minuteOfDay: 360 });
});

test('every minute a shift freezes is a whole number, and no finish lands before its start', () => {
  const fractional = [
    {
      production_order_id: 'o1',
      sequence: 0,
      operation_code: 'QU02',
      resource_id: 'r1',
      machine: 1,
      start_min: 4.2,
      finish_min: 364.75,
    },
    // A sub-minute operation: start and finish may round to the same minute, but never backwards.
    {
      production_order_id: 'o2',
      sequence: 0,
      operation_code: 'TE02',
      resource_id: 'r2',
      machine: 1,
      start_min: 120.4,
      finish_min: 120.6,
    },
  ];
  const jobs = buildJobs({ operations: fractional, orders: ORDERS, plant: PLANT });
  assert.equal(jobs.length, 2);
  for (const j of jobs) {
    assert.ok(
      Number.isInteger(j.startMinute),
      `startMinute ${j.startMinute} is not a whole minute`,
    );
    assert.ok(
      Number.isInteger(j.finishMinute),
      `finishMinute ${j.finishMinute} is not a whole minute`,
    );
    assert.ok(
      j.finishDate > j.startDate || j.finishMinute >= j.startMinute,
      'a rounded finish must not land before its own start',
    );
  }
  assert.equal(jobs[0].startMinute, 364);
  assert.equal(jobs[0].finishMinute, 725);
  assert.equal(jobs[1].startMinute, 480);
  assert.equal(jobs[1].finishMinute, 481);
});
