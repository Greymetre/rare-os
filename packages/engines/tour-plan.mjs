// RCH-3: the month a rep intends to walk, and how that intention read afterwards.
//
// Two calculations live here and neither is ever stored.
//
// The first is the auto-fill: a beat already says which weekdays it runs on and, if it is
// fortnightly, which half of the fortnight it belongs to. A month of those rules is a month of
// planned days, so the rep is handed a filled calendar to correct rather than an empty one to
// type. Holidays and week-offs are left out of it, because Attendance already owns them and a
// company that keeps the same holiday in two places eventually disagrees with itself.
//
// The second is adherence: Followed, Partial, Deviated, Missed and Unplanned are read from the
// plan, the visits and the attendance register every time they are asked for. Writing them down
// would mean a visit recorded late, a corrected punch or leave approved after the plan was made
// leaving last month saying something the evidence no longer supports — which is exactly the
// case the milestone asks about: leave approved after a plan is built must not read as a day
// the rep missed.

import { datesBetween, weekdayOf, WEEK_DAYS } from './attendance.mjs';

export { WEEK_DAYS };

export const PLAN_STATUSES = ['DRAFT', 'SUBMITTED', 'APPROVED', 'SENT_BACK'];

// Where a planned day came from. The distinction is kept so a re-run of the auto-fill can
// refresh what it wrote without silently overwriting what a rep typed by hand.
export const DAY_SOURCES = ['AUTO', 'MANUAL'];

// What a planned day is for. The handover's v15 note names all six, and two of its rules cannot
// be written down without them: office, meeting and training days count as followed, and a
// month owes at least one joint working day (AS-R24).
export const DAY_TYPES = ['FIELD', 'JOINT', 'OFFICE', 'TRAINING', 'MEETING', 'LEAVE'];

// The two that walk a round. Everything that counts outlets, checks the outlet cap or measures
// the field-day share asks this and not whether a beat happens to be attached — a joint day is
// a field day the rep did not walk alone, and leaving it out of the share would push reps away
// from the one kind of day the company asks for a minimum of.
export const FIELD_DAY_TYPES = ['FIELD', 'JOINT'];

export const isFieldDay = (type) => FIELD_DAY_TYPES.includes(String(type ?? 'FIELD'));

// Days that are planned work but walk no round. The handover: "Office, meeting and training
// days count as followed unless Attendance says absent." They are not field days, so nothing is
// counted against a round — but they are days the company asked for, so they belong in the
// denominator. Left out, a month half spent in training scored on half of itself.
const DESK_DAY_TYPES = ['OFFICE', 'TRAINING', 'MEETING'];

// AS-R30. The fourteen reasons a day is planned, in the handover's own order, and which kind of
// day each is offered on. A desk day is not offered "order collection" and a day on the round is
// not offered "office work", so the picker asks `for_field` or `for_desk` and shows one or the
// other.
//
// They live here rather than in a seeder because two seeders write them -- the demo company and
// a real one being set up -- and two copies of a list like this drift without anybody noticing.
// They are a company's *starting* list, not a fixed one: Setup adds, renames and deactivates.
export const DEFAULT_DAY_OBJECTIVES = [
  { code: 'RETAIL', name: 'Retailer visit', forField: true, forDesk: false },
  { code: 'DIST', name: 'Distributor visit', forField: true, forDesk: false },
  { code: 'ORDER', name: 'Order collection', forField: true, forDesk: false },
  { code: 'PAY', name: 'Payment collection', forField: true, forDesk: false },
  { code: 'DISPLAY', name: 'Display check', forField: true, forDesk: false },
  { code: 'PROSPECT', name: 'New dealer prospecting', forField: true, forDesk: false },
  { code: 'MEET', name: 'Retailer meet', forField: true, forDesk: false },
  { code: 'TRAIN', name: 'Product training', forField: true, forDesk: true },
  { code: 'COMPLAINT', name: 'Complaint resolution', forField: true, forDesk: false },
  { code: 'SCHEME', name: 'Scheme communication', forField: true, forDesk: false },
  { code: 'REVIEW', name: 'Monthly review meeting', forField: false, forDesk: true },
  { code: 'OFFICE', name: 'Office work', forField: false, forDesk: true },
  { code: 'JOINT', name: 'Joint working', forField: true, forDesk: false },
  { code: 'OTHER', name: 'Others', forField: true, forDesk: true },
];

export const CHANGE_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'];

// Every verdict a date can carry. The first five are the milestone's own words; the last four
// say that the day was never a field day to begin with, so it is not held against anyone.
export const ADHERENCE_STATUSES = [
  'FOLLOWED',
  'PARTIAL',
  'DEVIATED',
  'MISSED',
  'UNPLANNED',
  'LEAVE',
  'HOLIDAY',
  'WEEK_OFF',
  'NOT_ON_ROSTER',
  'NOT_PLANNED',
  // A day that has not finished. Not a verdict and not an excuse: the day is simply not over,
  // so there is nothing to be right or wrong about yet.
  'TO_COME',
];

// The four that say something about how a rep worked a planned field day. Adherence is scored
// out of these alone: a holiday is not a failure, and a day nobody planned is not a success.
export const COUNTED_STATUSES = ['FOLLOWED', 'PARTIAL', 'DEVIATED', 'MISSED'];

// An attendance verdict that settles a date before the plan is even consulted.
// `NOT_ON_ROSTER` is here for the same reason as the other three and one more: the milestone's
// own order is "not on roster, then holiday or weekly off, then approved leave, then the plan".
// Without it a rep who joined mid-month would read `-` on the register and `Missed` on plan vs
// actual for the very same date, and the two screens are not allowed to describe a day
// differently.
const SETTLED = {
  NOT_ON_ROSTER: 'NOT_ON_ROSTER',
  HOLIDAY: 'HOLIDAY',
  WEEK_OFF: 'WEEK_OFF',
  LEAVE: 'LEAVE',
};

// An ISO date as UTC milliseconds, or null. Validity is borrowed from the attendance engine so
// there is one date parser in the system rather than two that disagree about 31 February.
function utcOf(date) {
  const value = String(date ?? '');
  return datesBetween(value, value).length === 1 ? Date.parse(`${value}T00:00:00Z`) : null;
}

// 'YYYY-MM' to the first and last date of that month.
export function monthSpan(month) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(month ?? '').trim());
  if (!m) return null;
  const year = Number(m[1]),
    index = Number(m[2]);
  if (index < 1 || index > 12) return null;
  const from = `${m[1]}-${m[2]}-01`;
  // Day zero of the next month is the last day of this one, which handles February and leap
  // years without a table of month lengths.
  const last = new Date(Date.UTC(year, index, 0)).toISOString().slice(0, 10);
  return { from, to: last };
}

export function monthDates(month) {
  const span = monthSpan(month);
  return span ? datesBetween(span.from, span.to) : [];
}

// The ISO week number of a date: the week owning the Thursday. A fortnightly beat runs in the
// odd or the even weeks of that numbering, so a rep can tell which week they are in by looking
// at any calendar instead of by trusting this system's private arithmetic.
export function isoWeek(date) {
  const at = utcOf(date);
  if (at === null) return null;
  const d = new Date(at);
  const weekday = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - weekday + 3);
  const firstOfYear = Date.UTC(d.getUTCFullYear(), 0, 1);
  return Math.ceil(((d.getTime() - firstOfYear) / 86400000 + 1) / 7);
}

export function weekParityOf(date) {
  const week = isoWeek(date);
  return week === null ? null : week % 2 === 1 ? 'ODD' : 'EVEN';
}

const runDaysOf = (beat) =>
  String(beat?.run_days ?? '')
    .split(',')
    .map((d) => d.trim().toUpperCase())
    .filter(Boolean);

const offDaysOf = (weekOff) =>
  String(weekOff ?? '')
    .split(',')
    .map((d) => d.trim().toUpperCase())
    .filter(Boolean);

// Does this beat run on this date? A weekly beat runs on its days every week; a fortnightly one
// runs on them only in the half of the fortnight it was given. An assignment window, when the
// caller supplies one, keeps a beat out of the months before the rep took it over.
export function beatRunsOn(beat, date) {
  const weekday = weekdayOf(date);
  if (!weekday || !runDaysOf(beat).includes(weekday)) return false;
  if (beat.from_date && String(beat.from_date) > date) return false;
  if (beat.to_date && String(beat.to_date) < date) return false;
  if ((beat.frequency ?? 'WEEKLY') === 'WEEKLY') return true;
  return beat.week_parity === weekParityOf(date);
}

// A month of planned days, proposed from the beats a rep holds.
//
// Holidays and week-offs are skipped rather than planned around: Attendance owns both, and the
// adherence read consults it again later, so a holiday moved after the plan was built still
// takes the day out of the count.
//
// A day two beats both claim is given to the first by code, and the loser is reported as a
// clash. Choosing silently would hide a real conflict in the beat calendar from the only person
// who can fix it.
export function autoFill({ month, beats = [], holidays = [], weekOff = '' }) {
  const dates = monthDates(month);
  if (!dates.length) return { days: [], clashes: [], skipped: [] };

  const holidayOn = new Map((holidays ?? []).map((h) => [String(h.holiday_date), h]));
  const off = offDaysOf(weekOff);
  const ordered = [...beats].sort((a, b) =>
    String(a.code ?? '').toLowerCase() < String(b.code ?? '').toLowerCase() ? -1 : 1,
  );

  const days = [];
  const clashes = [];
  const skipped = [];
  // Every date the company expects work on, whether or not a beat was due. The three days the
  // fill adds below are placed against this and not against the beat calendar: a month whose
  // first working day has no beat still has a first working day.
  const working = [];

  for (const date of dates) {
    if (holidayOn.has(date)) {
      skipped.push({ date, reason: 'HOLIDAY', name: holidayOn.get(date).name ?? '' });
      continue;
    }
    if (off.includes(weekdayOf(date))) {
      skipped.push({ date, reason: 'WEEK_OFF', name: '' });
      continue;
    }
    working.push(date);
    const due = ordered.filter((beat) => beatRunsOn(beat, date));
    if (!due.length) continue;
    const [chosen, ...rest] = due;
    days.push({
      work_date: date,
      day_type: 'FIELD',
      beat_id: chosen.id,
      beat: chosen.code ?? '',
      town: chosen.town ?? '',
      outlet_count: Number(chosen.outlet_count ?? 0),
      objective: chosen.objective ?? '',
      source: 'AUTO',
    });
    for (const other of rest)
      clashes.push({ date, kept: chosen.code ?? '', dropped: other.code ?? '' });
  }

  // Three days the handover's AR-TP2 asks the fill to lay out beyond the beat calendar: a
  // review meeting on the first working day, office on the last Saturday, and one joint day.
  //
  // Each one takes a date the beat calendar may already have claimed, which is the point — the
  // rep is not in two places at once. Taking the day replaces whatever was proposed for it, and
  // because every row here is AUTO, re-running the fill still leaves a rep's own edits alone.
  const byDate = new Map(days.map((d) => [d.work_date, d]));
  const deskDay = (date, type, objective) => {
    const row = {
      work_date: date,
      day_type: type,
      beat_id: null,
      beat: '',
      town: '',
      outlet_count: 0,
      objective,
      source: 'AUTO',
    };
    if (byDate.has(date)) Object.assign(byDate.get(date), row);
    else {
      days.push(row);
      byDate.set(date, row);
    }
    return row;
  };

  const meetingOn = working[0] ?? null;
  if (meetingOn) deskDay(meetingOn, 'MEETING', 'Monthly review meeting');

  // The last Saturday the rep actually works. A company whose week off is Saturday has none,
  // and then there is no office day — inventing one on a Friday would be guessing.
  const officeOn = [...working].reverse().find((date) => weekdayOf(date) === 'SAT') ?? null;
  if (officeOn && officeOn !== meetingOn) deskDay(officeOn, 'OFFICE', 'Office work');

  // One joint day. The handover does not say which, so the rule is ours and is written down
  // here rather than left to whichever date happened to sort first: the first field day from
  // the middle of the month onwards, so the manager's day out lands mid-month and not on a
  // rep's first morning. Falling back to the first field day covers a short month whose second
  // half is all holidays.
  const fieldDays = days.filter((d) => d.day_type === 'FIELD').map((d) => d.work_date);
  const middle = working[Math.floor(working.length / 2)] ?? '';
  const jointOn = fieldDays.find((date) => date >= middle) ?? fieldDays[0] ?? null;
  if (jointOn) byDate.get(jointOn).day_type = 'JOINT';

  days.sort((a, b) => (a.work_date < b.work_date ? -1 : 1));
  return { days, clashes, skipped };
}

// What the company asks of a month before it will accept it. Each check carries its own
// sentence, because a rep who is told "the plan is not acceptable" learns nothing.
//
// These are limits, not laws: every number comes from the Reach settings screen, so a company
// that works a six-day week or walks twenty outlets a day changes them without a release.
export function planChecks({ month, days = [], holidays = [], weekOff = '', settings = {} }) {
  const dates = monthDates(month);
  const holidayOn = new Set((holidays ?? []).map((h) => String(h.holiday_date)));
  const off = offDaysOf(weekOff);
  const working = dates.filter((d) => !holidayOn.has(d) && !off.includes(weekdayOf(d)));

  // A field day is one the rep walks a round on, which is now a question about the day's type
  // and not about whether a beat happens to hang off it. Asked the old way, a joint working day
  // with no beat chosen yet counted as no day at all, and an office day counted as a field day
  // the moment somebody attached a beat to it.
  const planned = (days ?? []).filter((d) => isFieldDay(d.day_type) && d.beat_id);
  const jointDays = (days ?? []).filter((d) => String(d.day_type ?? '') === 'JOINT');
  const maxOutlets = Number(settings.plan_max_outlets ?? 0);
  const minPct = Number(settings.plan_field_days_pct ?? 0);
  const minJoint = Number(settings.plan_joint_days_min ?? 0);
  const fieldPct = working.length ? Math.round((planned.length / working.length) * 100) : 0;
  const over = planned.filter((d) => maxOutlets > 0 && Number(d.outlet_count ?? 0) > maxOutlets);

  const checks = [
    {
      code: 'HAS_DAYS',
      ok: planned.length > 0,
      message: planned.length
        ? `${planned.length} field ${planned.length === 1 ? 'day' : 'days'} planned.`
        : 'This month has no field day on it yet.',
    },
    {
      code: 'FIELD_DAYS',
      ok: fieldPct >= minPct,
      message:
        fieldPct >= minPct
          ? `${fieldPct}% of the working days are field days.`
          : `${fieldPct}% of the ${working.length} working days are field days; this company asks for ${minPct}%.`,
    },
    {
      code: 'OUTLET_CAP',
      ok: over.length === 0,
      message: over.length
        ? `${over.length} ${over.length === 1 ? 'day goes' : 'days go'} past ${maxOutlets} outlets: ${over
            .slice(0, 5)
            .map((d) => d.work_date)
            .join(', ')}.`
        : `No day asks for more than ${maxOutlets} outlets.`,
    },
    // AS-R24. Zero turns it off for a company that does not work jointly, which is why the
    // check reports itself as met rather than disappearing: a check that vanishes leaves a rep
    // wondering whether it passed or was never asked.
    {
      code: 'JOINT_DAYS',
      ok: jointDays.length >= minJoint,
      message: !minJoint
        ? 'This company asks for no joint working days.'
        : jointDays.length >= minJoint
          ? `${jointDays.length} joint working ${jointDays.length === 1 ? 'day' : 'days'} planned.`
          : `${jointDays.length} joint working ${jointDays.length === 1 ? 'day' : 'days'} planned; this company asks for ${minJoint}.`,
    },
  ];

  return {
    checks,
    ready: checks.every((c) => c.ok),
    workingDays: working.length,
    fieldDays: planned.length,
    jointDays: jointDays.length,
    fieldPct,
  };
}

const idsOf = (list) => new Set((list ?? []).map((v) => String(v)));

// How one date read against what was planned for it.
//
// The attendance verdict is consulted first and settles the day on its own when it can: a
// holiday, a week-off or approved leave is not a day anybody missed. This is the rule the
// milestone names — leave approved after the plan was built takes the day out of the count,
// because nothing was written down to contradict it.
//
// After that the visits decide. Visiting enough of the planned round is Followed; visiting some
// of it is Partial; spending the day somewhere else entirely is Deviated; not working it at all
// is Missed. A day with visits and no plan is Unplanned — recorded, never discarded.
export function dayAdherence({
  date,
  planned = null,
  visits = [],
  verdict = null,
  followedPct,
  today = null,
}) {
  const settled = verdict ? SETTLED[verdict.status] : null;
  const base = {
    date,
    status: 'NOT_PLANNED',
    // Every row carries it, so a screen never has to ask the plan a second question to find
    // out why a day it is looking at was counted the way it was.
    dayType: planned ? String(planned.day_type ?? 'FIELD') : '',
    beat: planned?.beat ?? '',
    town: planned?.town ?? '',
    planned: 0,
    visited: 0,
    offPlan: 0,
    percent: null,
  };

  const wanted = idsOf(planned?.outlets);
  const onPlan = (visits ?? []).filter((v) => wanted.has(String(v.customer_id)));
  const offPlan = (visits ?? []).length - onPlan.length;
  const dayType = String(planned?.day_type ?? 'FIELD');

  if (settled)
    return {
      ...base,
      status: settled,
      visited: onPlan.length,
      offPlan,
      leave: verdict.leave ?? '',
    };

  // A day the rep planned to spend at a desk. The handover counts it as followed — they did
  // what the month said they would — with one exception it names itself: unless attendance says
  // they were not there at all. Attendance has already settled a holiday, a week off and
  // approved leave above, so the only verdict that can still contradict an office day is a
  // plain absence, and that is a missed day like any other.
  //
  // The future cut comes first for the same reason it does on a field day: next Friday's review
  // meeting has not been attended yet, and a month read today must not score itself on days
  // that have not happened.
  if (planned && DESK_DAY_TYPES.includes(dayType)) {
    const desk = { ...base, dayType, offPlan, visited: onPlan.length };
    if (today && String(date) >= String(today)) return { ...desk, status: 'TO_COME' };
    if (verdict && verdict.status === 'ABSENT') return { ...desk, status: 'MISSED', percent: 0 };
    return { ...desk, status: 'FOLLOWED', percent: 100 };
  }

  // Leave the rep wrote into the month before applying for it. It is not a field day and it is
  // not a failure; the day is simply not one the plan asked anybody to walk. If the leave was
  // actually approved, the attendance verdict settled it above and this is never reached.
  if (planned && dayType === 'LEAVE') return { ...base, dayType, status: 'LEAVE', offPlan };

  if (!planned || !planned.beat_id)
    return {
      ...base,
      status: (visits ?? []).length ? 'UNPLANNED' : 'NOT_PLANNED',
      offPlan,
    };

  // What the round asked for. The stop list is the truth; the number typed into the plan is the
  // fallback for a beat whose outlets have not been listed yet.
  const target = wanted.size || Number(planned.outlet_count ?? 0);
  const row = { ...base, dayType, planned: target, visited: onPlan.length, offPlan };

  // A day that has not finished yet is not a day anybody missed.
  //
  // The handover states it plainly: adherence is counted **up to yesterday**. Without this, a
  // planned round the rep has not walked yet read MISSED from the moment the date arrived — so
  // every rep's score sagged each morning and recovered through the day, and on the first of a
  // month a full plan read as a month already failed. Tomorrow was worse: the whole rest of the
  // month was missed in advance.
  //
  // Three things about where this sits. After the attendance verdict, because a holiday or
  // approved leave is a fact about the day rather than a judgement of it, and "holiday" tells a
  // manager more than "not over yet". After the no-plan case, because a day nobody planned is
  // Not planned whenever it falls, and that is the thing worth fixing about it. And after the
  // counts, so a manager watching today still sees how far the round has got — what the day
  // does not get is a verdict.
  if (today && String(date) >= String(today)) return { ...row, status: 'TO_COME' };

  if (!(visits ?? []).length) return { ...row, status: 'MISSED', percent: 0 };
  if (!onPlan.length) return { ...row, status: 'DEVIATED', percent: 0 };
  if (!target) return { ...row, status: 'FOLLOWED', percent: 100 };

  const percent = Math.round((onPlan.length / target) * 100);
  return { ...row, status: percent >= Number(followedPct) ? 'FOLLOWED' : 'PARTIAL', percent };
}

// The whole span, day by day, with the one number a manager actually asks for.
//
// `score` is the share of countable days that were followed. Days the company never asked
// anyone to work are not in the denominator, so a month with eight holidays does not read as a
// month a rep half-worked.
export function planAdherence({
  from,
  to,
  days = [],
  visits = [],
  register = [],
  settings = {},
  followedPct,
  today = null,
}) {
  const threshold = Number(followedPct ?? settings.plan_followed_pct ?? 60);
  const plannedOn = new Map((days ?? []).map((d) => [String(d.work_date), d]));
  const verdictOn = new Map((register ?? []).map((r) => [String(r.date), r]));

  const visitsOn = new Map();
  for (const visit of visits ?? []) {
    const key = String(visit.visit_date);
    if (!visitsOn.has(key)) visitsOn.set(key, []);
    visitsOn.get(key).push(visit);
  }

  const rows = datesBetween(from, to).map((date) =>
    dayAdherence({
      date,
      planned: plannedOn.get(date) ?? null,
      visits: visitsOn.get(date) ?? [],
      verdict: verdictOn.get(date) ?? null,
      followedPct: threshold,
      today,
    }),
  );

  const totals = Object.fromEntries(ADHERENCE_STATUSES.map((s) => [s, 0]));
  for (const row of rows) totals[row.status] += 1;

  const counted = COUNTED_STATUSES.reduce((sum, s) => sum + totals[s], 0);
  // The strike rate is measured over the same days adherence is, and for the same reason. Were
  // today's planned stops in the denominator while the rep is still walking them, coverage would
  // sag every morning exactly as the score did — one number fixed and its neighbour left to lie.
  const judged = rows.filter((r) => r.status !== 'TO_COME');
  const plannedOutlets = judged.reduce((sum, r) => sum + r.planned, 0);
  const visitedOutlets = judged.reduce((sum, r) => sum + r.visited, 0);

  return {
    rows,
    totals,
    countedDays: counted,
    score: counted ? Math.round((totals.FOLLOWED / counted) * 100) : null,
    plannedOutlets,
    visitedOutlets,
    coverage: plannedOutlets ? Math.round((visitedOutlets / plannedOutlets) * 100) : null,
    followedPct: threshold,
    // The day the count stopped at. Reported rather than kept to itself: a score is only
    // readable next to the line it was drawn at, and a screen that cannot say "up to yesterday"
    // leaves a manager to work out for themselves why the month is short.
    today,
  };
}
