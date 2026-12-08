// RCH-2: what a day of work counts as.
//
// The register is never stored. Present, Late, Half day, Leave, Absent, Week-off and Holiday are
// worked out here from the evidence every time they are asked for, so correcting a punch, moving
// a holiday or changing a shift re-reads history correctly instead of leaving last month saying
// something the evidence no longer supports.
//
// Clock times arrive as 'HH:MM' in the company's own time, already converted by the caller. The
// engine never touches a timezone: given UTC timestamps it would have to guess whose midnight a
// working day belongs to, and that guess is the caller's to make once, in SQL.

export const WEEK_DAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];

export const DAY_STATUSES = [
  // Not a verdict on how somebody worked: it says the company had not hired them yet. It is
  // first because it outranks every other reading of the day — a date before a rep joined is
  // not a holiday they took, a week off they were owed, or an absence they have to explain.
  'NOT_ON_ROSTER',
  // Called in on a holiday or a weekly off. Second because it outranks both of the days it
  // displaces: the rep did not take the day off they were owed, so reading it as that day would
  // lose the only evidence that the company owes them one back.
  'WORKED_OFF_DAY',
  'HOLIDAY',
  'WEEK_OFF',
  'LEAVE',
  'PRESENT',
  'LATE',
  'HALF_DAY',
  'OPEN',
  'ABSENT',
  // A date that has not arrived. Last because it is the weakest reading of a day: a future
  // holiday is still a holiday and a future Sunday is still a week off. It exists because the
  // only other thing an empty future day could be read as is an absence, and nobody can be
  // absent from a day that has not happened.
  'TO_COME',
];

// Minutes since midnight. Accepts 'HH:MM' and the 'HH:MM:SS' Postgres hands back for a time.
export function minutesOfDay(clock) {
  if (typeof clock !== 'string') return null;
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(clock.trim());
  if (!m) return null;
  const hours = Number(m[1]),
    minutes = Number(m[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

// How long was worked. An end before the start is read as a shift running past midnight rather
// than as bad data, because a rep who ends at 00:30 did not work a negative day.
export function workedMinutes(start, end) {
  const from = minutesOfDay(start),
    to = minutesOfDay(end);
  if (from === null || to === null) return null;
  return to >= from ? to - from : 1440 - from + to;
}

// AR-ATT1: the minute of the day after which a rep who has not punched in is worth chasing.
//
// Measured from the shift *start* plus its grace, not from the shift end. The difference is the
// whole purpose of the alert: on a 09:30 shift with 15 minutes of grace and an hour allowed, a
// manager hears about it at 10:45 and can still save the day. Measured from the end — which is
// what this build did, with a default of 120 minutes — the same alert arrives around 19:30, by
// which time it is not a reminder but a report of something already lost.
//
// Returns null when the shift has no usable start, because a reminder nobody can time is worse
// than none: it would otherwise fire against minute zero and chase everyone, every day.
export function notStartedAfter(shift, afterMinutes) {
  const startsAt = minutesOfDay(shift?.starts_at);
  if (startsAt === null) return null;
  return startsAt + Number(shift?.grace_minutes ?? 0) + Number(afterMinutes ?? 0);
}

// An ISO date as UTC milliseconds, or null. Read in UTC so the answer never depends on where
// this runs, and round-tripped back to text because Date.UTC silently rolls a bad date forward:
// month 13 would otherwise become next January, and 31 February would become March.
function parseDate(date) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date ?? ''));
  if (!m) return null;
  const at = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(at)) return null;
  return new Date(at).toISOString().slice(0, 10) === m[0] ? at : null;
}

// MON..SUN for an ISO date.
export function weekdayOf(date) {
  const at = parseDate(date);
  if (at === null) return null;
  // getUTCDay is 0 for Sunday; the week here starts on Monday.
  return WEEK_DAYS[(new Date(at).getUTCDay() + 6) % 7];
}

const offDays = (shift) =>
  String(shift?.week_off ?? '')
    .split(',')
    .map((d) => d.trim().toUpperCase())
    .filter(Boolean);

// What one date counts as for one rep.
//
// Order matters, and it runs most-certain first: a holiday is a holiday whoever turned up, a
// week-off is not an absence, approved leave settles the day without asking about a punch, and
// only then does the punch decide. A rep who is both late and short is marked for the shortfall,
// the more serious of the two, but `late` still reports the arrival so the day board can say so.
export function dayStatus({
  date,
  punch = null,
  shift = null,
  holiday = null,
  leave = null,
  joinedOn = null,
  today = null,
}) {
  const base = {
    date,
    status: 'ABSENT',
    late: null,
    workedMinutes: null,
    holiday: null,
    leave: null,
  };

  // Before the rep joined there is nothing to judge. Counting those days as absences is how a
  // rep who started on the fifteenth reads as fourteen days of absence in their first month,
  // and the number is wrong in the direction that costs somebody their pay.
  //
  // A joining date nobody has filled in means the rule is off, not that everybody joined today.
  // A punch dated before it is a master-data problem; the minutes are still carried so the day
  // detail can show the work rather than swallow it, but the day is not scored.
  if (joinedOn && String(date) < String(joinedOn))
    return {
      ...base,
      status: 'NOT_ON_ROSTER',
      workedMinutes: punch ? workedMinutes(punch.start_time, punch.end_time) : null,
    };

  const weekday = weekdayOf(date);
  const weekOff = Boolean(weekday && offDays(shift).includes(weekday));

  // A day off that was worked anyway. It is neither the day off it was meant to be nor an
  // ordinary present day: the company owes a day back for it, and `leaveBalance` counts these
  // to find out how many. Settled before the holiday and the week off because both of those
  // describe a day nobody worked, which this is not.
  //
  // Only a *closed* punch earns it, which is the handover's rule: a comp-off is granted for the
  // whole day however long was worked, so there is nothing to judge until somebody punches out,
  // and a punch still open is better described by OPEN below. A work type that does not count as
  // attendance earns nothing here for the same reason it credits nothing anywhere else.
  if ((holiday || weekOff) && punch && punch.start_time && punch.counts_present !== false) {
    // Still running. It has to say so rather than fall back to the day off it displaced,
    // because the regularisation queue is built from exactly these days: read as a week off, a
    // rep who punched in on Sunday and forgot to punch out could never get the day corrected,
    // and so could never be given the comp-off they earned. `late` is null because a day off
    // has no time anybody was due to arrive by.
    if (!punch.end_time) return { ...base, status: 'OPEN', late: null };
    return {
      ...base,
      status: 'WORKED_OFF_DAY',
      holiday: holiday ? (holiday.name ?? '') : '',
      workedMinutes: workedMinutes(punch.start_time, punch.end_time),
    };
  }

  if (holiday) return { ...base, status: 'HOLIDAY', holiday: holiday.name ?? '' };

  if (weekOff) return { ...base, status: 'WEEK_OFF' };

  if (leave && leave.status === 'APPROVED')
    return {
      ...base,
      status: leave.half_day ? 'HALF_DAY' : 'LEAVE',
      leave: leave.leave_type ?? '',
    };

  // Nothing happened on this day. That is an absence only if the day is behind us.
  //
  // The cut is *after* today, not from today, and the difference is the whole point of the day
  // board: today with no punch yet is exactly what "who has not come" means, and the board's
  // own reminder timer decides when that becomes worth chasing. Tomorrow with no punch is not a
  // reading of anything. Left as ABSENT it put twenty-four absences on a rep's phone on the
  // seventh of the month and inflated the `absent` column of any payroll run asked for a span
  // that had not finished.
  //
  // A holiday, a week off and approved leave are all settled above and keep outranking this: a
  // date already known to be off work is better described as that than as a blank. Only a plain
  // working day with nothing on it reaches here.
  if (!punch || !punch.start_time)
    return today && String(date) > String(today) ? { ...base, status: 'TO_COME' } : base;

  // A work type that does not count as attendance records the day without crediting it.
  if (punch.counts_present === false)
    return {
      ...base,
      status: 'ABSENT',
      workedMinutes: workedMinutes(punch.start_time, punch.end_time),
    };

  const graceAt =
    shift && minutesOfDay(shift.starts_at) !== null
      ? minutesOfDay(shift.starts_at) + Number(shift.grace_minutes ?? 0)
      : null;
  const startedAt = minutesOfDay(punch.start_time);
  const late = graceAt === null ? null : startedAt > graceAt;

  // Started but never ended. The day cannot be judged until someone corrects it.
  if (!punch.end_time) return { ...base, status: 'OPEN', late };

  const worked = workedMinutes(punch.start_time, punch.end_time);
  const floor = Number(shift?.min_minutes ?? 0);
  const half = Number(shift?.half_day_minutes ?? 0);

  let status = 'PRESENT';
  if (shift && worked < floor) status = 'ABSENT';
  else if (shift && worked < half) status = 'HALF_DAY';
  else if (late) status = 'LATE';

  return { ...base, status, late, workedMinutes: worked };
}

// ---------- What a spell of leave actually costs ----------

// A rep who takes Friday to Monday off, with Sunday a week off, has spent three days of leave,
// not four. The register has always read it that way — `dayStatus` settles a holiday and a week
// off *before* it looks at the leave — so counting plain calendar days against the balance made
// the two disagree about the same spell. This is the register's own rule, written once so the
// balance cannot drift from it again.
//
// A half day is half a day whatever the calendar says; it is only ever a single date, which the
// route checks before the spell is stored.
export function leaveDays({ from, to, halfDay = false, shift = null, holidays = [] }) {
  const dates = datesBetween(from, to);
  if (!dates.length) return 0;
  if (halfDay) return 0.5;
  const holidayOn = new Set(
    (holidays ?? []).map((h) => String(h?.holiday_date ?? h?.date ?? h ?? '')),
  );
  const off = offDays(shift);
  return dates.filter((date) => !holidayOn.has(date) && !off.includes(weekdayOf(date))).length;
}

// Every ISO date from `from` to `to`, inclusive.
export function datesBetween(from, to) {
  const start = parseDate(from),
    end = parseDate(to);
  if (start === null || end === null || end < start) return [];
  const out = [];
  for (let at = start; at <= end; at += 86400000) out.push(new Date(at).toISOString().slice(0, 10));
  return out;
}

const byDate = (rows, key = 'work_date') => {
  const map = new Map();
  for (const row of rows ?? []) map.set(String(row[key]), row);
  return map;
};

// Approved leave is held as spells, so a date is looked up by range rather than by key.
const leaveOn = (leaves, date) =>
  (leaves ?? []).find(
    (l) => String(l.from_date) <= date && date <= String(l.to_date) && l.status === 'APPROVED',
  ) ?? null;

// The register for one rep over a span of dates, plus the counts a payroll run needs.
//
// `paidDays` is the number this exists to produce: a full day for present and late, half for a
// half day, and leave only when the leave type is paid. Week-offs and holidays are not counted
// as worked days here; what a company pays for those is a payroll rule, not an attendance one.
export function monthlyRegister({
  from,
  to,
  punches = [],
  shift = null,
  holidays = [],
  leaves = [],
  joinedOn = null,
  today = null,
}) {
  const punchOn = byDate(punches);
  const holidayOn = byDate(holidays, 'holiday_date');

  const rows = datesBetween(from, to).map((date) =>
    dayStatus({
      date,
      punch: punchOn.get(date) ?? null,
      shift,
      holiday: holidayOn.get(date) ?? null,
      leave: leaveOn(leaves, date),
      joinedOn,
      today,
    }),
  );

  const totals = Object.fromEntries(DAY_STATUSES.map((s) => [s, 0]));
  for (const row of rows) totals[row.status] += 1;

  // What one day is worth to a payroll run. A present or late day is whole, a half day is half,
  // and leave is worth a day only when its type is paid. Week-offs and holidays are worth nothing
  // here on purpose: whether a company pays for those is a payroll rule, not an attendance one.
  const credit = (row) => {
    // A day off that was worked is a whole worked day. The comp-off it earns is a separate
    // entitlement, spent later through the leave balance, not a second day of pay here.
    if (row.status === 'PRESENT' || row.status === 'LATE' || row.status === 'WORKED_OFF_DAY')
      return 1;
    const spell = row.leave ? leaveOn(leaves, row.date) : null;
    if (row.status === 'LEAVE') return spell && spell.paid !== false ? 1 : 0;
    if (row.status === 'HALF_DAY') return spell && spell.paid === false ? 0 : 0.5;
    return 0;
  };

  return {
    rows,
    totals,
    // Days with a punch that nobody has closed; the regularisation queue is built from these.
    open: rows.filter((r) => r.status === 'OPEN').map((r) => r.date),
    paidDays: Math.round(rows.reduce((sum, row) => sum + credit(row), 0) * 2) / 2,
  };
}
