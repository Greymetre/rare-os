// AV-13.4 a machine that has stopped: reporting it, confirming it, and recording its return.
//
// Pure rules. No database, and no clock of its own -- every function that needs "now" is given
// it, so a test can place a stop in the past without waiting for one.
//
// The rule that shapes everything here: **an expected return is a guess, a return is a fact.**
// A lane stays blocked until somebody on the floor records that the machine is back, however
// long ago it was expected. A lane that un-blocks itself on a guess is a lane whose stops stop
// being reported, because the report costs the operator something and buys them nothing.

const MAX_EXPECTED_MINUTES = 72 * 60;

const time = (value) => {
  const t = Date.parse(String(value ?? ''));
  return Number.isFinite(t) ? t : null;
};

// Is this lane stopped? A stop recorded against the whole resource (`machine` null) stops every
// machine on it -- that is what "the compressor is down" means.
export function laneStop(stops = [], { resourceId, machine } = {}) {
  return (
    stops.find(
      (s) =>
        !s.returned_at &&
        s.resource_id === resourceId &&
        (s.machine === null || s.machine === undefined || Number(s.machine) === Number(machine)),
    ) ?? null
  );
}

// How long a stop has lasted, in minutes: until the recorded return if there is one, otherwise
// until now. Never stored -- the clock is the record.
export function stopMinutes(stop, now = Date.now()) {
  const from = time(stop?.started_at);
  if (from === null) return Number(stop?.minutes ?? 0);
  const to = time(stop?.returned_at) ?? (typeof now === 'number' ? now : time(now));
  return Math.max(0, Math.round(((to - from) / 60000) * 100) / 100);
}

// What the planner is asked to plan around while the stop is open: the guess. Once the machine
// is back this is the fact, and the two are deliberately the same function so no screen has to
// choose between them.
export function plannedMinutes(stop) {
  const from = time(stop?.started_at);
  if (from === null) return Number(stop?.minutes ?? 0);
  const to = time(stop?.returned_at) ?? time(stop?.expected_return_at);
  return to === null ? 0 : Math.max(0, Math.round(((to - from) / 60000) * 100) / 100);
}

const activeReason = (reasons, code) =>
  reasons.find(
    (r) =>
      r.kind === 'down' &&
      r.active !== false &&
      String(r.code).toLowerCase() === String(code ?? '').toLowerCase(),
  ) ?? null;

// Reporting a stop.
export function stopProblems({
  stops = [],
  resourceId = '',
  machine = null,
  reasonCode = '',
  expectedMinutes = 0,
  reasons = [],
} = {}) {
  const problems = [];
  const open = laneStop(stops, { resourceId, machine });
  if (open)
    problems.push(
      open.machine === null || open.machine === undefined
        ? 'This whole machine group is already reported down. Record its return first.'
        : 'This machine is already reported down. Record its return first.',
    );
  if (!activeReason(reasons, reasonCode)) problems.push('Choose what stopped the machine.');
  const minutes = Number(expectedMinutes);
  if (!Number.isFinite(minutes) || !Number.isInteger(minutes) || minutes < 1)
    problems.push('Say how long the machine is expected to be down, in whole minutes.');
  else if (minutes > MAX_EXPECTED_MINUTES)
    // Not a limit on how long a machine may be broken -- a limit on how far ahead a guess is
    // worth planning around. A longer stop is reported again when it is better understood.
    problems.push('Expect at most three days. Report a longer stop again as it becomes clearer.');
  return problems;
}

// A supervisor confirming a stop an operator reported. Confirming is what asks the planner to
// look at the schedule, so it is a separate act from reporting, done by a different person.
export function confirmProblems({ stop = null, actorId = null } = {}) {
  const problems = [];
  if (!stop) {
    problems.push('That stop was not found on this machine.');
    return problems;
  }
  if (stop.returned_at) problems.push('That machine is already back. There is nothing to confirm.');
  else if (stop.confirmed_at) problems.push('This stop is already confirmed.');
  else if (actorId && stop.started_by && actorId === stop.started_by)
    // The floor reports, the floor's supervisor confirms. One person doing both makes the
    // confirmation a formality and the re-plan proposal a surprise to everybody else.
    problems.push('A stop is confirmed by somebody other than the person who reported it.');
  return problems;
}

// Recording the return. It needs no reason and no quantity: the machine is back, and how long it
// was out is what the clock already says.
export function returnProblems({ stop = null } = {}) {
  const problems = [];
  if (!stop) {
    problems.push('Nothing is reported down on this machine.');
    return problems;
  }
  if (stop.returned_at) problems.push('That machine is already back.');
  return problems;
}

// What a supervisor sees: every lane that is out, longest first, with whether it has been
// confirmed and whether its own guess has already run out. A stop past its expected return is
// **still a stop** -- the flag is there so somebody asks, not so the lane reopens.
export function openStops(stops = [], now = Date.now()) {
  const moment = typeof now === 'number' ? now : time(now);
  return stops
    .filter((s) => !s.returned_at && s.started_at)
    .map((s) => ({
      id: s.id,
      eventNo: Number(s.event_no),
      resourceId: s.resource_id,
      resource: s.resource ?? '',
      machine: s.machine === null || s.machine === undefined ? null : Number(s.machine),
      reason: s.reason ?? '',
      startedAt: s.started_at,
      expectedReturnAt: s.expected_return_at,
      confirmedAt: s.confirmed_at ?? null,
      confirmedBy: s.confirmed_by_name ?? '',
      reportedBy: s.started_by_name ?? s.logged_by_name ?? '',
      downMinutes: stopMinutes(s, moment),
      overdue: time(s.expected_return_at) !== null && time(s.expected_return_at) < moment,
    }))
    .sort((a, b) => b.downMinutes - a.downMinutes);
}

export { MAX_EXPECTED_MINUTES };
