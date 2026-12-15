import test from 'node:test';
import assert from 'node:assert/strict';
import {
  confirmProblems,
  laneStop,
  openStops,
  plannedMinutes,
  returnProblems,
  stopMinutes,
  stopProblems,
} from '../packages/engines/stop.mjs';

const CUT = '11111111-1111-1111-1111-111111111111';
const PACK = '22222222-2222-2222-2222-222222222222';
const REASONS = [
  { id: 'r1', code: 'DOWN_ELECTRICAL', name: 'Electrical fault', kind: 'down', active: true },
  { id: 'r2', code: 'DOWN_OLD', name: 'Retired', kind: 'down', active: false },
  { id: 'r3', code: 'REJ_STITCH', name: 'Stitch defect', kind: 'reject', active: true },
];
const stop = (over = {}) => ({
  id: 's1',
  event_no: 7,
  resource_id: CUT,
  machine: 1,
  reason: 'Electrical fault',
  started_at: '2026-12-14T06:00:00.000Z',
  expected_return_at: '2026-12-14T07:00:00.000Z',
  returned_at: null,
  confirmed_at: null,
  ...over,
});

test('a lane is stopped by its own stop, and by one against the whole machine group', () => {
  const mine = stop();
  assert.equal(laneStop([mine], { resourceId: CUT, machine: 1 })?.id, 's1');
  assert.equal(laneStop([mine], { resourceId: CUT, machine: 2 }), null);
  assert.equal(laneStop([mine], { resourceId: PACK, machine: 1 }), null);
  // The compressor is down: every machine on that resource is out, whichever lane asks.
  const group = stop({ machine: null });
  for (const machine of [1, 2, 9])
    assert.equal(laneStop([group], { resourceId: CUT, machine })?.id, 's1', `machine ${machine}`);
  // A machine that is back stops nothing.
  assert.equal(
    laneStop([stop({ returned_at: '2026-12-14T06:40:00.000Z' })], { resourceId: CUT, machine: 1 }),
    null,
  );
});

test('the expected return passing does not reopen the lane', () => {
  // Two hours after it was expected back, and still down. This is the rule the whole milestone
  // rests on: a guess cannot clear a machine, only a recorded return can.
  const late = Date.parse('2026-12-14T09:00:00.000Z');
  const s = stop();
  assert.ok(laneStop([s], { resourceId: CUT, machine: 1 }), 'still stopped');
  const [row] = openStops([s], late);
  assert.equal(row.overdue, true, 'but it is flagged, so somebody asks');
  assert.equal(row.downMinutes, 180);
});

test('how long a machine was down is the clock, never a stored number', () => {
  const now = Date.parse('2026-12-14T06:45:00.000Z');
  assert.equal(stopMinutes(stop(), now), 45, 'still down: until now');
  assert.equal(stopMinutes(stop({ returned_at: '2026-12-14T06:30:00.000Z' }), now), 30);
  // What the planner plans around is the guess while it is open, and the fact once it is closed.
  assert.equal(plannedMinutes(stop()), 60);
  assert.equal(plannedMinutes(stop({ returned_at: '2026-12-14T06:30:00.000Z' })), 30);
  // An AV-9 row has no clock at all and keeps its typed minutes.
  const old = { minutes: '40', started_at: null, expected_return_at: null, returned_at: null };
  assert.equal(stopMinutes(old, now), 40);
  assert.equal(plannedMinutes(old), 40);
});

test('reporting a stop needs a reason from the list and a length worth planning around', () => {
  const ok = { stops: [], resourceId: CUT, machine: 1, reasons: REASONS };
  assert.deepEqual(stopProblems({ ...ok, reasonCode: 'DOWN_ELECTRICAL', expectedMinutes: 60 }), []);
  assert.deepEqual(stopProblems({ ...ok, reasonCode: '', expectedMinutes: 60 }), [
    'Choose what stopped the machine.',
  ]);
  // A reason of the wrong kind, and one taken out of use, are both not reasons.
  for (const code of ['REJ_STITCH', 'DOWN_OLD', 'DOWN_NOTHING'])
    assert.deepEqual(stopProblems({ ...ok, reasonCode: code, expectedMinutes: 60 }), [
      'Choose what stopped the machine.',
    ]);
  for (const minutes of [0, -5, 1.5, 'soon'])
    assert.deepEqual(
      stopProblems({ ...ok, reasonCode: 'DOWN_ELECTRICAL', expectedMinutes: minutes }),
      ['Say how long the machine is expected to be down, in whole minutes.'],
    );
  assert.match(
    stopProblems({ ...ok, reasonCode: 'DOWN_ELECTRICAL', expectedMinutes: 5000 })[0],
    /at most three days/,
  );
});

test('one lane, one open stop', () => {
  const problems = stopProblems({
    stops: [stop()],
    resourceId: CUT,
    machine: 1,
    reasonCode: 'DOWN_ELECTRICAL',
    expectedMinutes: 30,
    reasons: REASONS,
  });
  assert.deepEqual(problems, ['This machine is already reported down. Record its return first.']);
  // And a group stop says which it is, because the operator is looking at one machine.
  assert.match(
    stopProblems({
      stops: [stop({ machine: null })],
      resourceId: CUT,
      machine: 1,
      reasonCode: 'DOWN_ELECTRICAL',
      expectedMinutes: 30,
      reasons: REASONS,
    })[0],
    /whole machine group/,
  );
});

test('confirming is somebody else’s act, and only once', () => {
  assert.deepEqual(confirmProblems({ stop: stop(), actorId: 'u2' }), []);
  assert.deepEqual(confirmProblems({ stop: null }), ['That stop was not found on this machine.']);
  assert.deepEqual(confirmProblems({ stop: stop({ confirmed_at: '2026-12-14T06:10:00.000Z' }) }), [
    'This stop is already confirmed.',
  ]);
  assert.deepEqual(confirmProblems({ stop: stop({ returned_at: '2026-12-14T06:30:00.000Z' }) }), [
    'That machine is already back. There is nothing to confirm.',
  ]);
  // The person who reported it cannot be the person who confirms it: confirming is what asks
  // the planner to re-plan, and a formality is not an ask.
  assert.deepEqual(confirmProblems({ stop: stop({ started_by: 'u1' }), actorId: 'u1' }), [
    'A stop is confirmed by somebody other than the person who reported it.',
  ]);
});

test('a return needs something to return from, and happens once', () => {
  assert.deepEqual(returnProblems({ stop: stop() }), []);
  assert.deepEqual(returnProblems({ stop: null }), ['Nothing is reported down on this machine.']);
  assert.deepEqual(returnProblems({ stop: stop({ returned_at: '2026-12-14T06:30:00.000Z' }) }), [
    'That machine is already back.',
  ]);
});

test('the supervisor’s list is longest down first, and says what is unconfirmed', () => {
  const now = Date.parse('2026-12-14T07:00:00.000Z');
  const rows = openStops(
    [
      stop({ id: 'a', started_at: '2026-12-14T06:50:00.000Z' }),
      stop({ id: 'b', machine: 2, started_at: '2026-12-14T05:00:00.000Z' }),
      stop({ id: 'c', returned_at: '2026-12-14T06:00:00.000Z' }),
      { id: 'd', minutes: 40, started_at: null },
    ],
    now,
  );
  assert.deepEqual(
    rows.map((r) => r.id),
    ['b', 'a'],
    'closed stops and AV-9 rows without a clock are not open stops',
  );
  assert.equal(rows[0].downMinutes, 120);
  assert.equal(rows[0].confirmedAt, null);
});
