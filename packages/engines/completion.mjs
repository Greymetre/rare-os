// AV-13.7 (step 1) what a finished work order actually made, read off the floor's own reports.
//
// AV-9 asks a person to type two numbers when they close a work order: how many were made, and
// how many work minutes it took. That was the only record there was. Since AV-13.3 the floor
// reports every operation on every lane as it happens -- so those two numbers now exist twice,
// typed by somebody at the end and recorded by the people who did the work, and the first
// correction makes them disagree. Two records of one fact is the oldest fault in this codebase.
//
// So where the floor has reported, these are not numbers anybody types. They are read:
//
//   * **made** = the good quantity of the order's **last** routing operation. Not the sum over
//     operations -- a lot through three machines would count three times (AV-13.5's "Good, all
//     steps"). What left the order is what came off the last machine, and a lot split into
//     segments by a re-plan is still one lot: its segments are summed.
//   * **minutes** = the time of the **closed** runs on it. A run still open is work in progress,
//     not work done, and counting it would say a machine spent time it has not finished spending.
//
// Pure rules, as everywhere else: no database, and `now` is handed in.

const number = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};
const ms = (value) => {
  const t = typeof value === 'number' ? value : Date.parse(String(value ?? ''));
  return Number.isFinite(t) ? t : null;
};
// Two numbers of the same thing may be stored to four decimals and still differ in the last
// place. A disagreement worth refusing somebody's work over is a real one.
const APART = 0.0001;
export const sameQuantity = (a, b) => Math.abs(number(a) - number(b)) <= APART;

// The last step of the order's route. A segment carries its parent's route, so segments of one
// lot share a sequence and the highest sequence is the end of the route either way.
export function lastOperation(jobs = []) {
  let last = null;
  for (const job of jobs) {
    const sequence = Number(job.sequence);
    if (!Number.isFinite(sequence)) continue;
    if (last === null || sequence > last) last = sequence;
  }
  return last;
}

// What came off the end of the route, good only. Rejects do not leave the order as product, and
// AV-13.3 already refuses to pass them downstream.
export function madeOnTheFloor(jobs = [], entries = []) {
  const last = lastOperation(jobs);
  if (last === null) return 0;
  const lots = new Set(
    jobs.filter((j) => Number(j.sequence) === last).map((j) => String(j.lot_id)),
  );
  return entries
    .filter((e) => Number(e.sequence) === last && lots.has(String(e.lot_id)))
    .reduce((total, e) => total + number(e.good_quantity), 0);
}

// The minutes the machines actually spent, from the runs that are closed. An open run is counted
// as nothing: it is work somebody is still doing, and a completion is a statement that they are
// not. `completionProblems` is what stops the order being closed underneath them.
export function minutesOnTheFloor(sessions = []) {
  let minutes = 0;
  for (const session of sessions) {
    const from = ms(session.started_at);
    const to = ms(session.ended_at);
    if (from === null || to === null || to < from) continue;
    minutes += (to - from) / 60000;
  }
  return Math.round(minutes * 100) / 100;
}

// Everything the completion screen and the completion route read, in one shape. `reported` is the
// question that decides whose numbers count: has this order reached the floor at all?
export function floorCompletion({ jobs = [], entries = [], sessions = [] } = {}) {
  const last = lastOperation(jobs);
  const openRuns = sessions.filter((s) => !s.ended_at).length;
  return {
    reported: entries.length > 0,
    lastOperation: last,
    operationCode: jobs.find((j) => Number(j.sequence) === last)?.operation_code ?? null,
    quantity: madeOnTheFloor(jobs, entries),
    elapsed: minutesOnTheFloor(sessions),
    entries: entries.length,
    runs: sessions.length,
    openRuns,
  };
}

// A completion is a statement that the work is over. These are the three ways it is not.
export function completionProblems({ floor = null, typed = {}, ordered = null } = {}) {
  const problems = [];
  if (!floor || !floor.reported) return problems;
  if (floor.openRuns)
    problems.push(
      `${floor.openRuns} run(s) on this order have not been ended. Close them at the machine first — a completion says the work is over.`,
    );
  if (floor.quantity <= 0)
    problems.push(
      'The floor has reported on this order but nothing good has come off its last operation yet.',
    );
  if (ordered !== null && number(floor.quantity) > number(ordered) + APART)
    problems.push(
      `The floor reports ${floor.quantity} good, which is more than the ${number(ordered)} this order asked for. Correct the reports before closing it.`,
    );
  // Typed figures are not refused for being absent -- the screen stops sending them once the
  // floor has reported. They are refused for *disagreeing*, because a quantity somebody typed
  // over the top of the people who did the work is exactly the second record this removes.
  if (typed.quantity !== undefined && !sameQuantity(typed.quantity, floor.quantity))
    problems.push(
      `This order's quantity is read from the floor's reports (${floor.quantity}), not typed. Refresh the screen.`,
    );
  if (typed.elapsed !== undefined && !sameQuantity(typed.elapsed, floor.elapsed))
    problems.push(
      `This order's work minutes are read from the runs on it (${floor.elapsed}), not typed. Refresh the screen.`,
    );
  return problems;
}

// What the completion will record, and where each number came from. Said in the answer so a
// planner closing an order can see that they are not being asked to vouch for a figure.
export function completionFigures({ floor = null, typed = {} } = {}) {
  if (floor && floor.reported)
    return {
      quantity: floor.quantity,
      elapsed: floor.elapsed,
      source: 'floor',
      sentence: `${floor.quantity} good off ${floor.operationCode ?? 'the last operation'} and ${floor.elapsed} work minute(s), read from ${floor.entries} report(s) on ${floor.runs} run(s).`,
    };
  return {
    quantity: number(typed.quantity),
    elapsed: number(typed.elapsed),
    source: 'typed',
    sentence: 'Nothing was reported against this order on the floor, so these figures are typed.',
  };
}
