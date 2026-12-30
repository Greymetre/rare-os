import test from 'node:test';
import assert from 'node:assert/strict';
import {
  endProblems,
  inputQuantity,
  isDone,
  laneBoard,
  laneOperations,
  lotWhereabouts,
  nextOnLane,
  nothingToWork,
  openQuantity,
  operationStatus,
  remakeRequests,
  runTimes,
  scanResult,
  sequenceExceptions,
  startProblems,
  tallies,
  timesOf,
  upstreamReady,
} from '../packages/engines/report.mjs';

const CUT = '11111111-1111-1111-1111-111111111111';
const PACK = '22222222-2222-2222-2222-222222222222';

// A frozen job of an approved revision, as `shift_jobs` holds it.
const job = (over = {}) => ({
  parent_lot: 'WO1',
  lot_id: 'WO1',
  sequence: 10,
  operation_code: 'CUT',
  resource_id: CUT,
  machine: 1,
  quantity: '60',
  planned_start: '2026-12-10T06:00:00.000Z',
  material_released: true,
  ...over,
});

const entry = (over = {}) => ({
  id: 'r1',
  lot_id: 'WO1',
  sequence: 10,
  good_quantity: '0',
  reject_quantity: '0',
  ...over,
});

const session = (over = {}) => ({
  id: 's1',
  lot_id: 'WO1',
  sequence: 10,
  started_at: '2026-12-10T06:05:00.000Z',
  sequence_reason_id: null,
  ...over,
});

const REASONS = [
  { id: 'seq-1', kind: 'sequence', code: 'SEQ_RUSH', name: 'Rush order approved', active: true },
  { id: 'rej-1', kind: 'reject', code: 'REJ_STITCH', name: 'Stitch defect', active: true },
  { id: 'rej-0', kind: 'reject', code: 'REJ_OLD', name: 'Retired', active: false },
];

// A two-operation lot: cut on lane CUT/1, then pack on lane PACK/1.
const ROUTE = [
  job({ sequence: 10, operation_code: 'CUT', resource_id: CUT, machine: 1 }),
  job({
    sequence: 20,
    operation_code: 'PACK',
    resource_id: PACK,
    machine: 1,
    planned_start: '2026-12-10T08:00:00.000Z',
  }),
];

test('the first operation may work the whole lot; a later one only what reached it', () => {
  const none = tallies([]);
  assert.equal(inputQuantity(ROUTE, none, ROUTE[0]), 60);
  // Nothing has been cut, so packing has nothing.
  assert.equal(inputQuantity(ROUTE, none, ROUTE[1]), 0);

  // Fifty good and ten rejected at cutting: rejects do not travel.
  const some = tallies([entry({ good_quantity: '50', reject_quantity: '10' })]);
  assert.equal(inputQuantity(ROUTE, some, ROUTE[1]), 50);
  assert.equal(openQuantity(ROUTE, some, ROUTE[0]), 0);
  assert.equal(openQuantity(ROUTE, some, ROUTE[1]), 50);
});

test('a lot split across two lanes keeps each lane its own planned quantity', () => {
  // Without this, each half would be capped by the whole upstream good and the plan would be
  // counted twice.
  const split = [
    job({ sequence: 10, quantity: '60' }),
    job({ lot_id: 'WO1', sequence: 20, machine: 1, quantity: '30', resource_id: PACK }),
    job({ lot_id: 'WO1~R1', sequence: 20, machine: 2, quantity: '30', resource_id: PACK }),
  ];
  const cut = tallies([entry({ good_quantity: '60' })]);
  assert.equal(inputQuantity(split, cut, split[1]), 30);
  assert.equal(inputQuantity(split, cut, split[2]), 30);
});

test('a downstream machine waits for the whole batch, not the first piece of it', () => {
  const part = tallies([entry({ good_quantity: '20' })]);
  assert.equal(upstreamReady(ROUTE, part, ROUTE[1]), false);
  assert.equal(upstreamReady(ROUTE, part, ROUTE[0]), true, 'the first operation waits for nobody');
  const whole = tallies([entry({ good_quantity: '60' })]);
  assert.equal(upstreamReady(ROUTE, whole, ROUTE[1]), true);
});

test('an operation reads as waiting, running, paused or done from the entries alone', () => {
  const none = tallies([]);
  assert.equal(operationStatus(ROUTE, none, ROUTE[0]), 'waiting');
  assert.equal(operationStatus(ROUTE, none, ROUTE[0], [session()]), 'running');
  const part = tallies([entry({ good_quantity: '20' })]);
  assert.equal(operationStatus(ROUTE, part, ROUTE[0]), 'paused');
  const all = tallies([entry({ good_quantity: '55', reject_quantity: '5' })]);
  assert.equal(operationStatus(ROUTE, all, ROUTE[0]), 'done');
  assert.equal(isDone(ROUTE, all, ROUTE[0]), true);
});

test('"nothing reached this operation" is not the same as "finished"', () => {
  // Zero of zero is arithmetically complete, and telling an operator their lot is finished when
  // upstream rejected everything points them at the wrong machine.
  const scrapped = tallies([entry({ good_quantity: '0', reject_quantity: '60', id: 'r9' })]);
  assert.equal(nothingToWork(ROUTE, scrapped, ROUTE[1]), true);
  const problems = startProblems({
    jobs: ROUTE,
    laneJobs: [ROUTE[1]],
    totals: scrapped,
    job: ROUTE[1],
  });
  assert.deepEqual(problems, [
    'The previous operation passed no good quantity, so there is nothing to work.',
  ]);
});

test('a dry chain says "upstream" however far down the route it is read', () => {
  // Barjora, 23 Dec 2026: seven lots released to Quilting, every one planned and none with
  // anything to make, and only one of them said why. A two-operation route cannot show it --
  // the third operation is where an upstream that was itself passed nothing reads as finished.
  const QUILT = '33333333-3333-3333-3333-333333333333';
  const LONG = [
    ROUTE[0],
    job({ sequence: 20, operation_code: 'QUILT', resource_id: QUILT, machine: 1 }),
    job({ sequence: 30, operation_code: 'PACK', resource_id: PACK, machine: 1 }),
  ];
  const [cut, quilt, pack] = LONG;

  // Nothing reported anywhere. The middle operation is dry, so arithmetic calls it finished.
  const dry = tallies([]);
  assert.equal(isDone(LONG, dry, quilt), true);
  assert.equal(nothingToWork(LONG, dry, quilt), true);
  assert.equal(upstreamReady(LONG, dry, quilt), false);
  assert.equal(upstreamReady(LONG, dry, pack), false, 'a finished-by-zero upstream is not ready');
  assert.deepEqual(
    laneBoard(LONG, [quilt, pack], dry, []).map((r) => [r.status, r.upstreamReady]),
    [
      ['waiting', false],
      ['waiting', false],
    ],
  );

  // The other state, which must keep its own sentence: the first operation worked its whole
  // batch and rejected all of it. Quilting is then the machine with the real answer.
  const scrapped = tallies([entry({ good_quantity: '0', reject_quantity: '60', id: 'r8' })]);
  assert.equal(isDone(LONG, scrapped, cut), true);
  assert.equal(nothingToWork(LONG, scrapped, cut), false);
  assert.equal(upstreamReady(LONG, scrapped, quilt), true);
  assert.deepEqual(startProblems({ jobs: LONG, laneJobs: [quilt], totals: scrapped, job: quilt }), [
    'The previous operation passed no good quantity, so there is nothing to work.',
  ]);
  // Pack is two steps from that answer, so it is sent upstream rather than told about rejects
  // that were never its own operation's to begin with.
  assert.equal(upstreamReady(LONG, scrapped, pack), false);
  assert.deepEqual(startProblems({ jobs: LONG, laneJobs: [pack], totals: scrapped, job: pack }), [
    'The whole batch from the previous operation is still open.',
  ]);
});

test('a scan matches only a lot released to this very lane', () => {
  const totals = tallies([]);
  const lane = [ROUTE[0]];
  assert.match(
    scanResult({ jobs: ROUTE, laneJobs: lane, totals, scannedLotId: 'WO9' }).message,
    /not released to this machine and section/,
  );
  assert.match(
    scanResult({ jobs: ROUTE, laneJobs: lane, totals, scannedLotId: '' }).message,
    /Scan a lot slip/,
  );
  const ok = scanResult({ jobs: ROUTE, laneJobs: lane, totals, scannedLotId: 'WO1' });
  assert.equal(ok.ok, true);
  assert.equal(ok.sequence, 10);
  assert.equal(ok.sequenceReasonId, null);
});

test('a lot taken out of turn needs a reason, and the reason has to be on the list', () => {
  const totals = tallies([]);
  // Two lots on one lane; WO2 is scheduled later.
  const lane = [
    job({ lot_id: 'WO1', parent_lot: 'WO1' }),
    job({
      lot_id: 'WO2',
      parent_lot: 'WO2',
      planned_start: '2026-12-10T10:00:00.000Z',
    }),
  ];
  const first = scanResult({ jobs: lane, laneJobs: lane, totals, scannedLotId: 'WO2' });
  assert.equal(first.ok, false);
  assert.equal(first.needsReason, true);
  assert.match(first.message, /Out of sequence/);

  // A reason that is not a sequence reason, or is retired, is no reason at all.
  for (const code of ['REJ_STITCH', 'REJ_OLD', 'NOT_A_CODE'])
    assert.equal(
      scanResult({
        jobs: lane,
        laneJobs: lane,
        totals,
        scannedLotId: 'WO2',
        reasonCode: code,
        reasons: REASONS,
      }).needsReason,
      true,
      code,
    );

  const allowed = scanResult({
    jobs: lane,
    laneJobs: lane,
    totals,
    scannedLotId: 'WO2',
    reasonCode: 'SEQ_RUSH',
    reasons: REASONS,
  });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.sequenceReasonId, 'seq-1');
  assert.match(allowed.message, /sequence exception recorded on Start/);
  // The lot the scheduler wanted needs no reason at all.
  assert.equal(
    scanResult({ jobs: lane, laneJobs: lane, totals, scannedLotId: 'WO1' }).sequenceReasonId,
    null,
  );
});

test('a scan is refused while the whole upstream batch is still open', () => {
  const part = tallies([entry({ good_quantity: '20' })]);
  const answer = scanResult({
    jobs: ROUTE,
    laneJobs: [ROUTE[1]],
    totals: part,
    scannedLotId: 'WO1',
  });
  assert.equal(answer.ok, false);
  assert.match(answer.message, /whole batch from the previous operation/);
});

test('one lane runs one lot, and the sentence says which end to press', () => {
  const totals = tallies([]);
  const lane = [
    job({ lot_id: 'WO1', parent_lot: 'WO1' }),
    job({ lot_id: 'WO2', parent_lot: 'WO2' }),
  ];
  const other = [session({ lot_id: 'WO2', sequence: 10 })];
  assert.deepEqual(
    startProblems({ jobs: lane, laneJobs: lane, totals, openSessions: other, job: lane[0] }),
    ['End the run already open on this machine first.'],
  );
  const same = [session({ lot_id: 'WO1', sequence: 10 })];
  assert.deepEqual(
    startProblems({ jobs: lane, laneJobs: lane, totals, openSessions: same, job: lane[0] }),
    ['This lot is already running on this machine.'],
  );
  assert.deepEqual(
    startProblems({ jobs: lane, laneJobs: lane, totals, openSessions: [], job: lane[0] }),
    [],
  );
  assert.deepEqual(startProblems({ jobs: lane, laneJobs: lane, totals, job: null }), [
    'That lot is not released to this machine and section.',
  ]);
});

test('an entry has to fit what is still open, and a rejection has to say why', () => {
  const totals = tallies([entry({ good_quantity: '50' })]);
  const open = { jobs: ROUTE, totals, job: ROUTE[0], session: session(), reasons: REASONS };
  assert.deepEqual(endProblems({ ...open, good: 10 }), []);
  assert.match(endProblems({ ...open, good: 11 })[0], /within the 10 still open/);
  assert.match(endProblems({ ...open, good: 0, reject: 0 })[0], /Enter what came off this run/);
  assert.match(endProblems({ ...open, good: -1 })[0], /not negative/);
  assert.match(endProblems({ ...open, good: 5, reject: 2 })[0], /rejection reason/);
  assert.deepEqual(endProblems({ ...open, good: 5, reject: 2, reasonCode: 'REJ_STITCH' }), []);
  // A retired reason is not a reason, and a reason without a rejection is a mistake.
  assert.match(
    endProblems({ ...open, good: 5, reject: 2, reasonCode: 'REJ_OLD' })[0],
    /rejection reason/,
  );
  assert.match(
    endProblems({ ...open, good: 5, reject: 0, reasonCode: 'REJ_STITCH' })[0],
    /belongs with a rejected quantity/,
  );
  // Nothing running at all.
  assert.deepEqual(endProblems({ jobs: ROUTE, totals, job: ROUTE[0], session: null }), [
    'Nothing is running on this machine. Scan a lot slip and start it first.',
  ]);
});

test('a partial entry leaves the operation open, so the batch stays open', () => {
  // The milestone's own exit condition: reporting part of a lot must not finish it.
  const part = tallies([entry({ good_quantity: '20' })]);
  assert.equal(operationStatus(ROUTE, part, ROUTE[0]), 'paused');
  assert.equal(openQuantity(ROUTE, part, ROUTE[0]), 40);
  assert.equal(upstreamReady(ROUTE, part, ROUTE[1]), false);
});

test('the lane board is the scheduler order, and names the next lot', () => {
  const lane = [
    job({ lot_id: 'WO2', parent_lot: 'WO2', planned_start: '2026-12-10T10:00:00.000Z' }),
    job({ lot_id: 'WO1', parent_lot: 'WO1', planned_start: '2026-12-10T06:00:00.000Z' }),
  ];
  const board = laneBoard(lane, lane, tallies([]));
  assert.deepEqual(
    board.map((r) => r.lotId),
    ['WO1', 'WO2'],
  );
  assert.equal(nextOnLane(lane, lane, tallies([])).lotId, 'WO1');
  // Once the first is finished the next one is named instead.
  const done = tallies([entry({ lot_id: 'WO1', good_quantity: '60' })]);
  assert.equal(nextOnLane(lane, lane, done).lotId, 'WO2');
});

test('a remake is read from the rejection, never recorded twice', () => {
  const entries = [
    entry({ id: 'a', good_quantity: '50', reject_quantity: '0' }),
    entry({
      id: 'b',
      good_quantity: '5',
      reject_quantity: '5',
      parent_lot: 'WO1',
      operation_code: 'CUT',
      reject_reason_name: 'Stitch defect',
      reported_at: '2026-12-10T07:00:00.000Z',
      reported_by_name: 'Operator One',
    }),
  ];
  const remakes = remakeRequests(entries);
  assert.equal(remakes.length, 1);
  assert.deepEqual(
    { lotId: remakes[0].lotId, quantity: remakes[0].quantity, reason: remakes[0].reason },
    { lotId: 'WO1', quantity: 5, reason: 'Stitch defect' },
  );
  // Nothing in a remake says accepted or declined: collecting is not deciding.
  assert.equal('status' in remakes[0], false);
  assert.deepEqual(remakeRequests([entries[0]]), []);
});

test('the exceptions a supervisor reviews are the sessions that carried a reason', () => {
  const list = sequenceExceptions([
    session({ id: 's1' }),
    session({
      id: 's2',
      lot_id: 'WO2',
      sequence_reason_id: 'seq-1',
      sequence_reason_name: 'Rush order approved',
    }),
  ]);
  assert.deepEqual(
    list.map((x) => [x.sessionId, x.lotId, x.reason]),
    [['s2', 'WO2', 'Rush order approved']],
  );
});

test('a lane is offered its own released lots and nothing else', () => {
  const jobs = [
    job({ lot_id: 'WO1' }),
    // Held for materials: AV-13.1 keeps it in the revision, and no machine is ever offered it.
    job({ lot_id: 'WO2', parent_lot: 'WO2', material_released: false }),
    // The same machine group, a different lane number.
    job({ lot_id: 'WO3', parent_lot: 'WO3', machine: 2 }),
    // Another machine group entirely.
    job({ lot_id: 'WO4', parent_lot: 'WO4', resource_id: PACK }),
  ];
  assert.deepEqual(
    laneOperations(jobs, { resourceId: CUT, machine: 1 }).map((j) => j.lot_id),
    ['WO1'],
  );
  assert.deepEqual(
    laneOperations(jobs, { resourceId: CUT, machine: '1' }).map((j) => j.lot_id),
    ['WO1'],
    'a machine number arriving as text is the same lane',
  );
  assert.deepEqual(laneOperations(jobs, { resourceId: PACK, machine: 9 }), []);
});

test('an operation whose upstream has not started is told about the batch, not about zero', () => {
  // Both sentences are true of this state: nothing has reached the operation, and the batch
  // before it is still open. Only the second one tells the operator where the work is. The
  // first version of this engine answered with the other one, and it read as "your lot was
  // scrapped" at a machine where nothing had been cut yet.
  const nothing = tallies([]);
  assert.equal(nothingToWork(ROUTE, nothing, ROUTE[1]), true);
  assert.equal(upstreamReady(ROUTE, nothing, ROUTE[1]), false);
  // Zero of zero also satisfies `isDone`, so the scan very nearly answered "already finished"
  // about an operation nothing had reached. Both the status and the scan hold it open.
  assert.equal(operationStatus(ROUTE, nothing, ROUTE[1]), 'waiting');
  assert.equal(
    nextOnLane(ROUTE, [ROUTE[1]], nothing)?.lotId,
    'WO1',
    'a lane whose work has not arrived still offers it',
  );
  const answer = scanResult({
    jobs: ROUTE,
    laneJobs: [ROUTE[1]],
    totals: nothing,
    scannedLotId: 'WO1',
  });
  assert.equal(answer.ok, false);
  assert.match(answer.message, /whole batch from the previous operation/);
  assert.deepEqual(
    startProblems({ jobs: ROUTE, laneJobs: [ROUTE[1]], totals: nothing, job: ROUTE[1] }),
    ['The whole batch from the previous operation is still open.'],
  );
});

// -----------------------------------------------------------------------------------------
// How long an operation took. The floor stores two instants per run and nothing else, so every
// duration on every screen is computed from these -- which is why the edges matter more than
// the arithmetic.

const ran = (over = {}) => session({ ended_at: null, ...over });

test('the minutes of an operation are the sum of its runs, start to last end', () => {
  const times = runTimes([
    ran({ id: 's1', started_at: '2026-12-29T12:57:00.000Z', ended_at: '2026-12-29T13:00:00.000Z' }),
    ran({ id: 's2', started_at: '2026-12-29T14:00:00.000Z', ended_at: '2026-12-29T14:30:00.000Z' }),
  ]);
  const row = times.get('WO1|10');
  assert.equal(row.minutes, 33);
  assert.equal(row.runs, 2);
  assert.equal(row.startedAt, '2026-12-29T12:57:00.000Z');
  // The end is the last run's, not the first's: an operation picked up again in the afternoon
  // did not finish before lunch.
  assert.equal(row.endedAt, '2026-12-29T14:30:00.000Z');
  assert.equal(row.open, false);
});

test('a run still open adds no minutes and leaves the end unsaid', () => {
  const row = runTimes([ran({ started_at: '2026-12-29T15:00:00.000Z' })]).get('WO1|10');
  assert.equal(row.minutes, 0);
  assert.equal(row.endedAt, null);
  assert.equal(row.open, true);
  // And the screen is told it is running, rather than being handed a zero to print.
  assert.equal(timesOf(runTimes([ran({})]), job()).running, true);
});

test('an operation nobody has run has no duration, not a duration of zero', () => {
  const answer = timesOf(runTimes([]), job());
  assert.deepEqual(answer, {
    startedAt: null,
    endedAt: null,
    minutes: null,
    runs: 0,
    running: false,
  });
});

test('a run that ends before it began is left out, never subtracted', () => {
  const times = runTimes([
    ran({ id: 's1', started_at: '2026-12-29T12:00:00.000Z', ended_at: '2026-12-29T12:10:00.000Z' }),
    ran({ id: 's2', started_at: '2026-12-29T14:00:00.000Z', ended_at: '2026-12-29T13:00:00.000Z' }),
  ]);
  // Ten minutes of real work, and a backwards run that contributes nothing rather than -60.
  assert.equal(times.get('WO1|10').minutes, 10);
});

test('an unreadable timestamp is no time at all, never 1970', () => {
  const times = runTimes([ran({ started_at: 'not a date', ended_at: '2026-12-29T13:00:00.000Z' })]);
  const row = times.get('WO1|10');
  // Parsed as 0 this would have read as fifty-six years of work on one lot.
  assert.equal(row.minutes, 0);
  assert.equal(row.startedAt, null);
});

test('the lane board carries each operation own clock', () => {
  const jobs = [job()];
  const rows = laneBoard(
    jobs,
    jobs,
    tallies([]),
    [],
    [ran({ started_at: '2026-12-29T12:57:00.000Z', ended_at: '2026-12-29T13:00:00.000Z' })],
  );
  assert.equal(rows[0].minutes, 3);
  assert.equal(rows[0].runs, 1);
  assert.equal(rows[0].running, false);
  // A board asked without any runs still answers, and says nothing rather than zero.
  assert.equal(laneBoard(jobs, jobs, tallies([]), [])[0].minutes, null);
});

// AV-13.3 / 30 Dec 2026, from LIVE: a resource with two machines, the job on machine 1, the scan
// on machine 2. The refusal named neither machine, so the operator had no way to find the lot
// except by trying lanes. Every one of these lives in `jobs`, which the board already holds.
const LANES = [
  { id: CUT, name: 'Cutting', section_name: 'Foam' },
  { id: PACK, name: 'Inspection & Packing', section_name: 'Inspection and packing' },
];

test('a lot scanned on the wrong lane is told which lane it is actually on', () => {
  const totals = tallies([]);
  // The operator is on a lane that holds no operation of this lot at all.
  const wrong = scanResult({
    jobs: ROUTE,
    laneJobs: [],
    totals,
    scannedLotId: 'WO1',
    lanes: LANES,
  });
  assert.equal(wrong.ok, false);
  assert.equal(
    wrong.message,
    'Blocked: that lot is not released to this machine. Its next operation is 10 · CUT on Cutting · 1, in the Foam section.',
  );

  // Once cutting is finished the lot's next operation is the later one, and the sentence follows
  // the lot rather than the route's first step.
  const cut = tallies([entry({ good_quantity: '60', sequence: 10 })]);
  assert.match(
    scanResult({ jobs: ROUTE, laneJobs: [], totals: cut, scannedLotId: 'WO1', lanes: LANES })
      .message,
    /20 · PACK on Inspection & Packing · 1, in the Inspection and packing section\./,
  );
});

test('the lane is named only when its name is known, and only when the work is released', () => {
  const totals = tallies([]);
  // No lane list: the engine has a uuid and nothing else, and a uuid helps nobody. The older,
  // vaguer sentence is kept rather than printed with a hole in it.
  assert.equal(
    scanResult({ jobs: ROUTE, laneJobs: [], totals, scannedLotId: 'WO1' }).message,
    'Blocked: that lot is not released to this machine and section.',
  );
  // A held job is not somewhere to walk to.
  const held = ROUTE.map((j) => ({ ...j, material_released: false }));
  assert.equal(lotWhereabouts(held, totals, 'WO1', LANES), null);
  assert.equal(
    scanResult({ jobs: held, laneJobs: [], totals, scannedLotId: 'WO1', lanes: LANES }).message,
    'Blocked: that lot is not released to this machine and section.',
  );
  // A lot nobody has heard of stays unnamed too.
  assert.equal(lotWhereabouts(ROUTE, totals, 'WO9', LANES), null);
  // And a lane missing from the list is not guessed at.
  assert.equal(lotWhereabouts(ROUTE, totals, 'WO1', [LANES[1]]), null);
});

test('a lot already finished on this very machine keeps its own sentence', () => {
  // Not "go to another lane": the operator is in the right place and the work is over. The two
  // refusals are different facts and must not collapse into one.
  const done = tallies([entry({ good_quantity: '60', sequence: 10 })]);
  assert.match(
    scanResult({
      jobs: ROUTE,
      laneJobs: [ROUTE[0]],
      totals: done,
      scannedLotId: 'WO1',
      lanes: LANES,
    }).message,
    /every operation for that lot on this machine is already finished/,
  );
});
