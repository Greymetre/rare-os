// AV-13.3 what an operator may do at a machine: scan a lot slip, start it, and report what came
// off. Pure rules — no database, no clock of its own, no idea what a session row looks like.
//
// Nothing here is a stored total. How much of an operation is done, whether a lane is running,
// what is still open: every one of those is computed from the entries each time it is asked for.
// A floor that stored its own tallies would have two records of one fact, and they drift the
// first time an entry is corrected.

const number = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

// Entries are summed per operation, and an operation is identified the way `shift_jobs` keys it.
export const operationKey = (lotId, sequence) => `${lotId}|${Number(sequence)}`;
const keyOf = (job) => operationKey(job.lot_id, job.sequence);

// { 'LOT|10': { good, reject } } from the raw entry rows.
export function tallies(entries = []) {
  const totals = new Map();
  for (const entry of entries) {
    const key = operationKey(entry.lot_id, entry.sequence);
    const sum = totals.get(key) ?? { good: 0, reject: 0 };
    sum.good += number(entry.good_quantity);
    sum.reject += number(entry.reject_quantity);
    totals.set(key, sum);
  }
  return totals;
}

export function reported(totals, job) {
  const sum = totals.get(keyOf(job)) ?? { good: 0, reject: 0 };
  return sum.good + sum.reject;
}

// The operations of the same lot that come before this one. A lot's operations are its parent's,
// because a re-planned segment carries its parent's route.
function previousOperations(jobs, job) {
  return jobs.filter(
    (x) => x.parent_lot === job.parent_lot && Number(x.sequence) < Number(job.sequence),
  );
}

// How much this operation may work on.
//
// The first operation of a lot may work the whole lot. A later one may work only what the
// operation before it passed as **good** — rejects do not travel. The exception is a lot whose
// work at one position is split across lanes: each lane then keeps the quantity the plan gave
// it, because the upstream good is shared between them and capping each by the whole would
// double-count it.
export function inputQuantity(jobs, totals, job) {
  const previous = previousOperations(jobs, job);
  if (!previous.length) return number(job.quantity);
  const last = Math.max(...previous.map((x) => Number(x.sequence)));
  const upstream = previous.filter((x) => Number(x.sequence) === last);
  const good = upstream.reduce((sum, x) => sum + (totals.get(keyOf(x))?.good ?? 0), 0);
  const siblings = jobs.filter(
    (x) => x.parent_lot === job.parent_lot && Number(x.sequence) === Number(job.sequence),
  );
  return siblings.length > 1 ? number(job.quantity) : Math.min(number(job.quantity), good);
}

export function openQuantity(jobs, totals, job) {
  return inputQuantity(jobs, totals, job) - reported(totals, job);
}

export function isDone(jobs, totals, job) {
  return reported(totals, job) >= inputQuantity(jobs, totals, job);
}

// Upstream passed nothing good, so this operation has nothing to work on. Arithmetically that
// is also "finished" -- zero of zero -- but saying so to an operator is a lie about why their
// lot is not startable, and the thing to fix is upstream, not here.
export function nothingToWork(jobs, totals, job) {
  return inputQuantity(jobs, totals, job) <= 0 && reported(totals, job) <= 0;
}

// The whole batch, not the first piece of it. A downstream machine may not start until **every**
// lane of the operation before it has finished, because the lot travels as one batch and half a
// batch arriving early is how a plant ends up with work in progress nobody is counting.
export function upstreamReady(jobs, totals, job) {
  const previous = previousOperations(jobs, job);
  if (!previous.length) return true;
  const last = Math.max(...previous.map((x) => Number(x.sequence)));
  // `isDone` alone was the same zero-of-zero lie `nothingToWork` exists to refuse, one step
  // further up: an upstream that was itself passed nothing reads as finished, so the chain read
  // as ready and the word "upstream" went missing exactly where the chain was driest -- seen at
  // Barjora on 23 Dec 2026, where seven released lots at Quilting all said "Waiting" with nothing
  // to make, and only the one whose upstream could actually have worked said why.
  //
  // An upstream that finished a real batch and passed nothing good is a different state and is
  // deliberately left ready here, so the operator gets the more exact sentence below it. A
  // two-operation route cannot tell the two apart; the third one can.
  return previous
    .filter((x) => Number(x.sequence) === last)
    .every((x) => isDone(jobs, totals, x) && !nothingToWork(jobs, totals, x));
}

export function operationStatus(jobs, totals, job, openSessions = []) {
  if (openSessions.some((s) => operationKey(s.lot_id, s.sequence) === keyOf(job))) return 'running';
  // Before `isDone`, because zero of zero satisfies it. An operation that has been passed
  // nothing is waiting, not finished -- and a lane whose only operation read as finished was a
  // lane that offered the operator no next lot at all.
  if (nothingToWork(jobs, totals, job)) return 'waiting';
  if (isDone(jobs, totals, job)) return 'done';
  return reported(totals, job) > 0 ? 'paused' : 'waiting';
}

// How long an operation actually took, measured from its own runs rather than stored anywhere.
//
// An operation can be run more than once: reporting part of a batch leaves it open and somebody
// starts it again on the next shift or the next hour. So the minutes are the sum of every run
// that has closed, the start is the earliest run's, and the end is the latest closed run's.
//
// A run that is still open contributes no minutes and leaves `endedAt` null. That is deliberate:
// a figure that grows on its own while nobody has reported anything is not a measurement of work,
// and "how long did this take" has no answer until somebody says it is over. `open` is there so a
// screen can say "running" instead of printing a misleading zero.
export function runTimes(sessions = []) {
  const byOperation = new Map();
  for (const session of sessions) {
    const key = operationKey(session.lot_id, session.sequence);
    const from = instant(session.started_at);
    const to = instant(session.ended_at);
    const row = byOperation.get(key) ?? { from: null, to: null, minutes: 0, runs: 0, open: false };
    row.runs += 1;
    if (from !== null && (row.from === null || from < row.from)) row.from = from;
    if (to === null) row.open = true;
    else {
      if (row.to === null || to > row.to) row.to = to;
      // A run that ends before it began is a clock the floor cannot have produced; it is left out
      // of the total rather than subtracted from it.
      if (from !== null && to >= from) row.minutes += (to - from) / 60000;
    }
    byOperation.set(key, row);
  }
  const times = new Map();
  for (const [key, row] of byOperation)
    times.set(key, {
      startedAt: row.from === null ? null : new Date(row.from).toISOString(),
      endedAt: row.to === null ? null : new Date(row.to).toISOString(),
      minutes: Math.round(row.minutes * 100) / 100,
      runs: row.runs,
      open: row.open,
    });
  return times;
}

// What one operation's row carries about its own clock. No run at all is not zero minutes: it is
// no answer, so every field stays null and the screen prints a dash rather than "0 min".
export function timesOf(times, job) {
  const row = times.get(keyOf(job)) ?? null;
  return {
    startedAt: row?.startedAt ?? null,
    endedAt: row?.endedAt ?? null,
    minutes: row ? row.minutes : null,
    runs: row?.runs ?? 0,
    running: row?.open ?? false,
  };
}

// The jobs of one lane, off a revision that has already been frozen.
//
// AV-13.1's `laneJobs` answers the same question about the shape `buildJobs` produces, before
// the rows are written. This one answers it about the rows as `shift_jobs` stores them. They are
// kept apart rather than one being made to read both shapes, because the pre-freeze shape is the
// planner's preview and this one is the floor's instruction, and a single function quietly
// serving both is how a preview starts deciding what an operator may touch. The rule they share
// -- a held lot is never offered to a machine -- is tested on each.
export function laneOperations(jobs = [], { resourceId, machine } = {}) {
  return jobs.filter(
    (j) =>
      j.material_released === true &&
      j.resource_id === resourceId &&
      Number(j.machine) === Number(machine),
  );
}

// A planned start comes back from Postgres as a `Date`, and `String(date)` begins with the
// weekday -- so comparing two of them as text puts "Thu Dec 17" before "Wed Dec 16". The order
// then depends on which day of the week the plan happens to fall on, which is why it was right
// yesterday and wrong today. Compared as time, and an unreadable one sorts first rather than
// landing anywhere.
// Unlike `startedAt` below, this one says null rather than 0 when it cannot read the value:
// a duration built on 1970 would be a number, and a wrong one.
const instant = (value) => {
  const at = Date.parse(String(value ?? ''));
  return Number.isFinite(at) ? at : null;
};

const startedAt = (value) => {
  const at = Date.parse(String(value ?? ''));
  return Number.isFinite(at) ? at : 0;
};

// The lane's list, in the scheduler's order, with everything an operator needs to choose.
export function laneBoard(jobs, laneJobs, totals, openSessions = [], sessions = []) {
  const times = runTimes(sessions);
  return laneJobs
    .slice()
    .sort(
      (a, b) =>
        startedAt(a.planned_start) - startedAt(b.planned_start) ||
        String(a.lot_id).localeCompare(String(b.lot_id)) ||
        Number(a.sequence) - Number(b.sequence),
    )
    .map((job) => ({
      lotId: job.lot_id,
      parentLot: job.parent_lot,
      sequence: Number(job.sequence),
      operationCode: job.operation_code,
      plannedQuantity: number(job.quantity),
      inputQuantity: inputQuantity(jobs, totals, job),
      open: openQuantity(jobs, totals, job),
      good: totals.get(keyOf(job))?.good ?? 0,
      reject: totals.get(keyOf(job))?.reject ?? 0,
      plannedStart: job.planned_start,
      status: operationStatus(jobs, totals, job, openSessions),
      upstreamReady: upstreamReady(jobs, totals, job),
      ...timesOf(times, job),
    }));
}

// The one the scheduler wants worked next on this lane: the earliest that is not finished.
export function nextOnLane(jobs, laneJobs, totals, openSessions = []) {
  return (
    laneBoard(jobs, laneJobs, totals, openSessions).find((row) => row.status !== 'done') ?? null
  );
}

const activeCode = (reasons, kind, code) =>
  reasons.find(
    (r) =>
      r.kind === kind &&
      r.active !== false &&
      String(r.code).toLowerCase() === String(code ?? '').toLowerCase(),
  ) ?? null;

// Where a lot that is not on this lane actually is. The board already holds the answer -- every
// job of the shift is in `jobs` -- so a refusal that says only "not this machine" is withholding
// what the operator needs while they stand at the wrong lane with the slip in their hand.
//
// Seen on LIVE, 30 Dec 2026: Inspection & Packing has two machines, lot 15627620's job was on 1,
// the scan happened on 2, and the sentence named neither.
//
// Only released jobs are considered: a held job is not somewhere to walk to. The lowest unfinished
// sequence is the one named, because that is the next thing the lot needs. `lanes` carries the
// names, which the engine has no way to know -- without it the caller gets null and keeps the
// older, vaguer sentence rather than printing a bare uuid.
export function lotWhereabouts(jobs = [], totals = new Map(), lotId = '', lanes = []) {
  let next = null;
  for (const job of jobs) {
    if (job.lot_id !== lotId || job.material_released !== true) continue;
    if (isDone(jobs, totals, job) && !nothingToWork(jobs, totals, job)) continue;
    if (next === null || Number(job.sequence) < Number(next.sequence)) next = job;
  }
  if (!next) return null;
  const lane = lanes.find((l) => l.id === next.resource_id) ?? null;
  if (!lane) return null;
  return {
    sequence: Number(next.sequence),
    operationCode: next.operation_code ?? '',
    lane: `${lane.name} · ${next.machine}`,
    section: lane.section_name ?? '',
  };
}

// Scanning a slip at a machine. The answer is always a sentence the operator can act on, and
// `needsReason` is a separate state from a refusal: the scan was understood, and the floor is
// being asked to say why this lot is being taken out of turn.
export function scanResult({
  jobs = [],
  laneJobs = [],
  totals = new Map(),
  openSessions = [],
  scannedLotId = '',
  reasonCode = '',
  reasons = [],
  stop = null,
  lanes = [],
} = {}) {
  const wanted = String(scannedLotId ?? '').trim();
  if (!wanted) return { ok: false, message: 'Scan a lot slip, or type the lot ID printed on it.' };
  // AV-13.4: a reported stop blocks the lane the moment it is reported, before anything is
  // looked up about the lot. The operator is told about the machine, not about their slip.
  if (stop)
    return { ok: false, message: 'This machine is reported down. Record its return first.' };
  // `nothingToWork` is held open on purpose: it satisfies `isDone` arithmetically, and a lot
  // filtered out here would be answered with "already finished" when in truth nothing has
  // reached it yet. It is let through so the checks below can name the real state.
  const open = laneJobs.filter(
    (x) => x.lot_id === wanted && (!isDone(jobs, totals, x) || nothingToWork(jobs, totals, x)),
  );
  const job = open[0] ?? null;
  if (!job) {
    if (laneJobs.some((x) => x.lot_id === wanted))
      return {
        ok: false,
        message: 'Blocked: every operation for that lot on this machine is already finished.',
      };
    // Nothing of this lot is on this lane at all, so anything found below is somewhere else by
    // definition -- no need to exclude the current machine from the search.
    const where = lotWhereabouts(jobs, totals, wanted, lanes);
    return {
      ok: false,
      message: where
        ? `Blocked: that lot is not released to this machine. Its next operation is ${where.sequence} · ${where.operationCode} on ${where.lane}${where.section ? `, in the ${where.section} section` : ''}.`
        : 'Blocked: that lot is not released to this machine and section.',
    };
  }
  // Order matters, and it is the opposite of the obvious one. An operation whose upstream has
  // not started yet has nothing to work *and* is waiting for the batch, both true at once; the
  // sentence that helps is the one about the batch. "Nothing to work" is kept for the case the
  // upstream really has finished and passed nothing good, which is a different problem on a
  // different machine.
  if (!upstreamReady(jobs, totals, job))
    return { ok: false, message: 'Waiting for the whole batch from the previous operation.' };
  if (nothingToWork(jobs, totals, job))
    return {
      ok: false,
      message:
        'Blocked: the previous operation passed no good quantity, so there is nothing to work.',
    };

  const next = nextOnLane(jobs, laneJobs, totals, openSessions);
  const outOfTurn = next
    ? next.lotId !== job.lot_id || next.sequence !== Number(job.sequence)
    : false;
  if (outOfTurn) {
    const reason = activeCode(reasons, 'sequence', reasonCode);
    if (!reason)
      return {
        ok: false,
        needsReason: true,
        message: 'Out of sequence. Choose a reason before starting this lot.',
      };
    return {
      ok: true,
      lotId: job.lot_id,
      sequence: Number(job.sequence),
      sequenceReasonId: reason.id,
      message: `Matched ${job.lot_id} · sequence exception recorded on Start.`,
    };
  }
  return {
    ok: true,
    lotId: job.lot_id,
    sequence: Number(job.sequence),
    sequenceReasonId: null,
    message: `Matched ${job.lot_id}.`,
  };
}

// Starting the lot that was scanned. The scan is re-checked rather than trusted: between the
// scan and the tap, another operator may have finished the upstream batch, started this lane, or
// the planner may have approved a new revision.
export function startProblems({
  jobs = [],
  laneJobs = [],
  totals = new Map(),
  openSessions = [],
  job = null,
  stop = null,
} = {}) {
  const problems = [];
  // AV-13.4: first, because a stopped machine cannot run anything whatever the lot says. The
  // expected return passing does not lift this -- only a recorded return does.
  if (stop) {
    problems.push('This machine is reported down. Record its return first.');
    return problems;
  }
  if (!job) {
    problems.push('That lot is not released to this machine and section.');
    return problems;
  }
  // One situation, one sentence: these are ordered so the first true thing is the thing to fix,
  // and each returns rather than stacking a second description of the same state on top.
  if (!upstreamReady(jobs, totals, job)) {
    problems.push('The whole batch from the previous operation is still open.');
    return problems;
  }
  if (nothingToWork(jobs, totals, job)) {
    problems.push('The previous operation passed no good quantity, so there is nothing to work.');
    return problems;
  }
  if (isDone(jobs, totals, job)) {
    problems.push('This operation is already finished.');
    return problems;
  }
  if (openSessions.some((s) => operationKey(s.lot_id, s.sequence) === keyOf(job)))
    problems.push('This lot is already running on this machine.');
  else if (openSessions.length) problems.push('End the run already open on this machine first.');
  return problems;
}

// Reporting what came off. Quantities are not forced to whole numbers: the unit decides, and a
// plant that makes mattresses and a plant that makes metres of fabric both report here.
export function endProblems({
  jobs = [],
  totals = new Map(),
  job = null,
  session = null,
  good = 0,
  reject = 0,
  reasonCode = '',
  reasons = [],
} = {}) {
  const problems = [];
  if (!session) {
    problems.push('Nothing is running on this machine. Scan a lot slip and start it first.');
    return problems;
  }
  const g = Number(good);
  const r = Number(reject);
  if (!Number.isFinite(g) || !Number.isFinite(r) || g < 0 || r < 0)
    problems.push('Enter the good and rejected quantities as numbers that are not negative.');
  else if (g + r <= 0) problems.push('Enter what came off this run before ending it.');
  else {
    const open = openQuantity(jobs, totals, job);
    if (g + r > open)
      problems.push(`Enter quantities within the ${open} still open on this operation.`);
  }
  if (r > 0 && !activeCode(reasons, 'reject', reasonCode))
    problems.push('Choose a rejection reason from the list.');
  if (r <= 0 && reasonCode) problems.push('A rejection reason belongs with a rejected quantity.');
  return problems;
}

// What a planner is being asked to remake. Read from the entries, not stored: a rejected
// quantity and its reason are already a record, and writing "a remake is wanted" beside it
// would be the same fact twice. Accepting one is a decision, and a decision is a new fact --
// which is a later milestone, and why nothing here says accepted or declined.
export function remakeRequests(entries = []) {
  return entries
    .filter((entry) => number(entry.reject_quantity) > 0)
    .map((entry) => ({
      reportId: entry.id,
      lotId: entry.lot_id,
      parentLot: entry.parent_lot,
      sequence: Number(entry.sequence),
      operationCode: entry.operation_code,
      quantity: number(entry.reject_quantity),
      reason: entry.reject_reason_name ?? '',
      reportedAt: entry.reported_at,
      reportedBy: entry.reported_by_name ?? '',
    }));
}

// The exceptions a supervisor should look at: lots started out of the scheduler's order. Also a
// view -- the session already carries the reason it was started out of turn.
export function sequenceExceptions(sessions = []) {
  return sessions
    .filter((s) => s.sequence_reason_id)
    .map((s) => ({
      sessionId: s.id,
      lotId: s.lot_id,
      sequence: Number(s.sequence),
      reason: s.sequence_reason_name ?? '',
      startedAt: s.started_at,
      startedBy: s.started_by_name ?? '',
    }));
}
