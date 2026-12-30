// AV-13.5 the two readings a shift gets while it runs and when it ends.
//
// **Live floor** is for the person walking the floor: which lane is standing still, which has
// said nothing for half an hour, which lot is on the machine right now. It is sorted by what
// needs somebody to go and look, not by machine number -- a screen ordered by the plant's
// numbering buries the one lane that matters behind nine that are fine.
//
// **Shift report** is for the planner at the end: planned against what actually came off, which
// has to reconcile. Every operation of the revision is in exactly one of three states --
// completed, partly done, not started -- and the three add back to the plan. A report whose parts
// do not add up is worse than no report, because somebody will believe it.
//
// Pure rules, as everywhere else here: no database, and `now` is handed in.

import {
  inputQuantity,
  isDone,
  nothingToWork,
  operationKey,
  reported,
  runTimes,
  timesOf,
} from './report.mjs';

// Half an hour. A lane with work on it and nothing said for this long is not necessarily in
// trouble -- but it is the only thing a supervisor can act on before the end of the shift, and
// nobody walks a floor asking every machine how it is doing.
export const SILENT_MINUTES = 30;

// A planned start comes back from Postgres as a `Date`, and `String(date)` begins with the
// weekday -- so comparing two of them as text puts "Thu Dec 17" before "Wed Dec 16". The order
// then depends on which day of the week the plan happens to fall on, which is why it was right
// yesterday and wrong today. Compared as time, and an unreadable one sorts first rather than
// landing anywhere.
const startedAt = (value) => {
  const at = Date.parse(String(value ?? ''));
  return Number.isFinite(at) ? at : 0;
};

const number = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};
const ms = (value) => {
  const t = typeof value === 'number' ? value : Date.parse(String(value ?? ''));
  return Number.isFinite(t) ? t : null;
};
const minutesSince = (value, now) => {
  const from = ms(value);
  return from === null ? null : Math.max(0, Math.round((now - from) / 60000));
};

// What one operation may still be asked to make. The same rule the re-plan uses: what reached it,
// except where nothing has reached it yet and the plan's own figure is the honest one.
export function toMake(jobs, totals, job) {
  return nothingToWork(jobs, totals, job) ? number(job.quantity) : inputQuantity(jobs, totals, job);
}

// Completed, partly done, or not started. Exactly one of the three, for every operation.
export function operationState(jobs, totals, job) {
  const made = reported(totals, job);
  if (made <= 0) return 'not_started';
  if (isDone(jobs, totals, job) && !nothingToWork(jobs, totals, job)) return 'completed';
  return made >= toMake(jobs, totals, job) ? 'completed' : 'partly_done';
}

// ---------------------------------------------------------------------------------------------
// Live floor

// Every lane of the plant, whether or not it has work: a machine nobody was given anything to do
// is a fact a supervisor wants on the same screen, not an absence they have to notice.
export function laneList(machines = []) {
  const lanes = [];
  for (const machine of machines)
    for (let n = 1; n <= Math.max(1, Number(machine.machine_count) || 1); n++)
      lanes.push({
        resourceId: machine.id,
        resource: machine.name,
        section: machine.section_name ?? '',
        machine: n,
      });
  return lanes;
}

const ORDER = { down: 0, silent: 1, running: 2, idle: 3, done: 4, no_work: 5 };

// One row per lane, worst first. "Worst" is deliberately not "furthest behind plan": a stopped
// machine and a silent one are things somebody can go and do something about right now, and
// being behind plan is what the shift report is for.
export function liveFloor({
  lanes = [],
  jobs = [],
  totals = new Map(),
  sessions = [],
  stops = [],
  now = Date.now(),
  entries = [],
  shiftStart = null,
} = {}) {
  const moment = ms(now) ?? Date.now();
  const lastEntry = new Map(); // `${resourceId}|${machine}` -> latest reported_at
  for (const entry of entries) {
    const key = `${entry.resource_id}|${Number(entry.machine)}`;
    const at = ms(entry.reported_at);
    if (at !== null) lastEntry.set(key, Math.max(lastEntry.get(key) ?? 0, at));
  }

  const rows = lanes.map((lane) => {
    const key = `${lane.resourceId}|${lane.machine}`;
    const stop =
      stops.find(
        (s) =>
          !s.returned_at &&
          s.resource_id === lane.resourceId &&
          (s.machine === null || s.machine === undefined || Number(s.machine) === lane.machine),
      ) ?? null;
    const mine = jobs.filter(
      (j) =>
        j.material_released === true &&
        j.resource_id === lane.resourceId &&
        Number(j.machine) === lane.machine,
    );
    const running =
      sessions.find(
        (s) =>
          !s.ended_at && s.resource_id === lane.resourceId && Number(s.machine) === lane.machine,
      ) ?? null;
    const open = mine.filter((j) => operationState(jobs, totals, j) !== 'completed');
    // Silence is measured from the last thing this lane said, or from the start of the shift if
    // it has said nothing at all. A lane that has reported nothing since the shift began is
    // exactly what somebody should be walking over to -- and five minutes in, it is not yet.
    const silentFor = minutesSince(lastEntry.get(key) ?? shiftStart, moment);
    const good = mine.reduce(
      (n, j) => n + (totals.get(operationKey(j.lot_id, j.sequence))?.good ?? 0),
      0,
    );
    const reject = mine.reduce(
      (n, j) => n + (totals.get(operationKey(j.lot_id, j.sequence))?.reject ?? 0),
      0,
    );

    // The order of these is the whole screen. A stopped lane is a stopped lane even if it is
    // also silent and also behind; saying "silent" about a machine somebody has already reported
    // down is how a supervisor learns to ignore the column.
    let state = 'idle';
    if (stop) state = 'down';
    else if (!mine.length) state = 'no_work';
    else if (!open.length) state = 'done';
    else if (silentFor !== null && silentFor >= SILENT_MINUTES) state = 'silent';
    else if (running) state = 'running';

    return {
      ...lane,
      state,
      stop: stop ? { eventNo: Number(stop.event_no), reason: stop.reason ?? '' } : null,
      downFor: stop ? minutesSince(stop.started_at, moment) : null,
      lotId: running?.lot_id ?? null,
      runningFor: running ? minutesSince(running.started_at, moment) : null,
      silentFor,
      jobs: mine.length,
      open: open.length,
      good,
      reject,
    };
  });

  rows.sort(
    (a, b) =>
      ORDER[a.state] - ORDER[b.state] ||
      (b.downFor ?? b.silentFor ?? 0) - (a.downFor ?? a.silentFor ?? 0) ||
      a.resource.localeCompare(b.resource) ||
      a.machine - b.machine,
  );

  return {
    lanes: rows,
    counts: {
      down: rows.filter((r) => r.state === 'down').length,
      silent: rows.filter((r) => r.state === 'silent').length,
      running: rows.filter((r) => r.state === 'running').length,
      idle: rows.filter((r) => r.state === 'idle').length,
      lanes: rows.length,
    },
  };
}

// Whole lots, not operations: the floor talks in lots, and a lot that is three operations ahead
// on one machine and untouched on the next is not "half done", it is behind.
export function lotProgress({ jobs = [], totals = new Map(), now = Date.now() } = {}) {
  const moment = ms(now) ?? Date.now();
  const lots = new Map();
  for (const job of jobs) {
    if (job.material_released !== true) continue;
    const state = operationState(jobs, totals, job);
    const late = state !== 'completed' && (ms(job.planned_finish) ?? Infinity) < moment;
    const lot = lots.get(job.parent_lot) ?? {
      parentLot: job.parent_lot,
      operations: 0,
      completed: 0,
      late: 0,
      good: 0,
      reject: 0,
      planned: 0,
    };
    lot.operations += 1;
    lot.completed += state === 'completed' ? 1 : 0;
    lot.late += late ? 1 : 0;
    lot.planned += number(job.quantity);
    lot.good += totals.get(operationKey(job.lot_id, job.sequence))?.good ?? 0;
    lot.reject += totals.get(operationKey(job.lot_id, job.sequence))?.reject ?? 0;
    lots.set(job.parent_lot, lot);
  }
  const rows = [...lots.values()].map((lot) => ({
    ...lot,
    done: lot.completed === lot.operations,
    onPlan: lot.late === 0,
  }));
  return {
    lots: rows.sort((a, b) => b.late - a.late || a.parentLot.localeCompare(b.parentLot)),
    counts: {
      lots: rows.length,
      done: rows.filter((l) => l.done).length,
      onPlan: rows.filter((l) => l.onPlan && !l.done).length,
      behind: rows.filter((l) => !l.onPlan).length,
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Shift report

// Planned against what came off. The three states are exhaustive by construction, and the test
// that says so is the point of the function: a report nobody can add up is believed anyway.
export function shiftReport({ jobs = [], totals = new Map(), sessions = [] } = {}) {
  const times = runTimes(sessions);
  const released = jobs.filter((j) => j.material_released === true);
  const held = jobs.filter((j) => j.material_released !== true);
  const rows = released.map((job) => {
    const made = reported(totals, job);
    const sum = totals.get(operationKey(job.lot_id, job.sequence)) ?? { good: 0, reject: 0 };
    return {
      lotId: job.lot_id,
      parentLot: job.parent_lot,
      segment: job.lot_id !== job.parent_lot,
      sequence: Number(job.sequence),
      operationCode: job.operation_code,
      state: operationState(jobs, totals, job),
      planned: number(job.quantity),
      toMake: toMake(jobs, totals, job),
      good: sum.good,
      reject: sum.reject,
      open: Math.max(0, toMake(jobs, totals, job) - made),
      plannedStart: job.planned_start,
      plannedFinish: job.planned_finish,
      // What the floor's own clock says about this operation, beside what the plan asked for.
      ...timesOf(times, job),
    };
  });
  const of = (state) => rows.filter((r) => r.state === state);
  const sum = (list, field) => list.reduce((n, r) => n + number(r[field]), 0);
  return {
    rows: rows.sort(
      (a, b) =>
        startedAt(a.plannedStart) - startedAt(b.plannedStart) ||
        a.lotId.localeCompare(b.lotId) ||
        a.sequence - b.sequence,
    ),
    held: held.map((j) => ({ lotId: j.lot_id, reason: j.gate_reason ?? '' })),
    totals: {
      planned: rows.length,
      completed: of('completed').length,
      partlyDone: of('partly_done').length,
      notStarted: of('not_started').length,
      heldOperations: held.length,
      plannedQuantity: sum(rows, 'planned'),
      good: sum(rows, 'good'),
      reject: sum(rows, 'reject'),
      open: sum(rows, 'open'),
    },
  };
}

// The arithmetic the planner is entitled to see holding, said as a sentence rather than left for
// them to check. If this ever returns false the screen says so instead of printing the figures.
export function reconciles(totals = {}) {
  return (
    number(totals.planned) ===
    number(totals.completed) + number(totals.partlyDone) + number(totals.notStarted)
  );
}

// What the next shift inherits: every operation that is not finished, with what is left of it.
// Nothing is written by reading this -- opening the next shift is approving a schedule, which is
// AV-13.1's, and this is the list that says what that schedule has to contain.
export function carryOver({ jobs = [], totals = new Map() } = {}) {
  const report = shiftReport({ jobs, totals });
  const rows = report.rows.filter((r) => r.state !== 'completed' && r.open > 0);
  return {
    rows,
    totals: {
      operations: rows.length,
      lots: new Set(rows.map((r) => r.parentLot)).size,
      quantity: rows.reduce((n, r) => n + number(r.open), 0),
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Confirmation

// A confirmation is a person saying "these are the figures" -- and it is only true of the floor
// as it was at that moment. Anything reported afterwards makes it a statement about a shift that
// no longer exists, so it goes stale rather than being quietly corrected. Nothing is recomputed
// behind the planner's back, because the point of the signature is that somebody read it.
export function confirmationState(confirmation = null, entries = 0) {
  if (!confirmation) return { state: 'none', since: 0 };
  const since = Math.max(0, Number(entries) - Number(confirmation.entries ?? 0));
  return { state: since > 0 ? 'stale' : 'confirmed', since };
}

export function confirmProblems({ report = null, confirmation = null, entries = 0 } = {}) {
  const problems = [];
  if (!report || !report.totals.planned) {
    problems.push('There is nothing to confirm: no lot in this revision reaches a machine.');
    return problems;
  }
  if (!reconciles(report.totals)) {
    problems.push('These figures do not add up. Nothing may be confirmed until they do.');
    return problems;
  }
  const state = confirmationState(confirmation, entries);
  if (state.state === 'confirmed')
    problems.push('This shift is already confirmed, and nothing has been reported since.');
  return problems;
}
