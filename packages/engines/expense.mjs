// RCH-6: what a rep spent on the road, and what the policy allows of it.
//
// Four ideas shape this file.
//
// **The amount is calculated, never stored** — the same rule the register, the plan, the visit
// and the outstanding are built on. What is kept is what the rep said: the date, the kilometres,
// the nights, the town and the money they are asking for. What the policy makes of that is worked
// out again every time anybody looks.
//
// That is only safe because of the second idea. **A policy version may only start in the future,
// and once it has started it cannot be edited.** Recalculating last fortnight's claim therefore
// always gives last fortnight's answer, and an amount somebody has already approved can never
// move under them. The future-dated rule is not bureaucracy; it is what lets the amount stay
// calculated.
//
// **Attendance and the tour plan decide, not the claim.** A day the register says the rep was not
// at work earns no daily allowance, whatever the claim says. And the town is taken from the plan
// the rep walked, falling back to what they typed only where the plan is silent — otherwise a rep
// could type a far-off town and earn the higher rate for a day spent at headquarters.
//
// **Over the limit is capped, not refused.** The client's answer to question 10. The line is kept
// with what was asked and what is allowed side by side, so an approver sees the difference rather
// than a number that quietly shrank.
//
// Pure: no database, no HTTP.

import { datesBetween } from './attendance.mjs';

// How a category turns a rep's line into money.
export const EXPENSE_BASES = ['KM', 'DAILY', 'NIGHTLY', 'ACTUAL'];
// Where the day was spent. The daily allowance is a different rate for each.
export const PLACE_CLASSES = ['HQ', 'EX_HQ', 'OUTSTATION'];
export const CLAIM_STATUSES = ['DRAFT', 'SUBMITTED', 'MANAGER_OK', 'APPROVED', 'REJECTED'];
// The two stages of approval. They are separate rights and, by rule, separate people.
export const APPROVAL_STAGES = ['MANAGER', 'FINANCE'];

// A day the register settles as "not at work". The plan's own acceptance case is the second of
// these: a day on leave earns no daily allowance.
//
// A week-off and a holiday are here because the register says the rep was not at work on them.
// Note that RCH-2 settles those two before it looks at a punch, so a rep who did work on their
// week-off still reads WEEK_OFF and earns nothing here. That is RCH-2's shape showing through,
// not a decision taken in this file.
//
// NOT_ON_ROSTER is the strongest member of the list and the only one that is not a judgement on
// the rep: it says the company had not hired them on that date. A date before a rep joined
// cannot earn an allowance, and reading it as a plain absence would have let a backdated line
// draw a full day's rate.
export const NOT_AT_WORK = ['NOT_ON_ROSTER', 'ABSENT', 'LEAVE', 'WEEK_OFF', 'HOLIDAY'];

// A day the register settles as half worked. It is deliberately not in NOT_AT_WORK: half a day
// at work is not a day away, and paying nought for it would be as wrong as paying the lot.
export const HALF_AT_WORK = 'HALF_DAY';

// A date that has not arrived. It earns nothing, like the five above, but it is kept out of that
// list on purpose: the sentence those five print is "the rep was not at work that day", and a day
// that has not happened is not a day anybody was away from. Before the register could say so
// such a date read ABSENT, so the amount here is unchanged and only the reason is now true.
export const DAY_TO_COME = 'TO_COME';

// Why a line is not simply what was asked for. Each is a sentence a screen prints as it is.
export const LINE_REASONS = {
  NOT_AT_WORK: 'the register says the rep was not at work that day',
  NOT_YET: 'that date has not arrived yet, so there is no day to allow for',
  HALF_DAY: 'the register says the rep worked half a day, so the policy pays its half-day share',
  NO_RATE: 'the policy sets no rate for this',
  NO_POLICY: 'no policy version was in force on that date',
  CAPPED: 'the policy caps this',
  PERIOD_CAPPED: 'the policy caps this over the whole claim',
  MONTH_CAPPED: 'the policy caps this over the whole month, and the month is already spent',
  RECEIPT_MISSING: 'a receipt is needed above the policy limit',
};

export const money = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
};

// Kilometres and nights are quantities, not money. Four places is more than any odometer gives
// and keeps a rate of 3.5 a kilometre exact.
const units = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 10000) / 10000 : 0;
};

// The policy's half-day share, read as a fraction of a day. Anything unreadable falls back to a
// half, which is both the client's rule and the column's own default, so a share that cannot be
// read behaves exactly as an unset one. The clamp is belt and braces: the column is bounded
// 0..1 in the database, and a share outside that range would pay more for half a day than for a
// whole one.
const shareOf = (value) => {
  // Unset is not nought. `Number(null)` and `Number('')` are both 0, so reading the share with
  // Number alone would have a missing value quietly pay nothing on every half day — the same
  // class of silent wrong number this rule was written to remove. A nought that was actually
  // asked for still means nought.
  if (value === null || value === undefined || value === '') return 0.5;
  const n = Number(value);
  if (!Number.isFinite(n)) return 0.5;
  return Math.min(Math.max(n, 0), 1);
};

const sameTown = (a, b) =>
  String(a ?? '')
    .trim()
    .toLowerCase() ===
  String(b ?? '')
    .trim()
    .toLowerCase();

// ---------- The policy in force ----------

// The policy version that governs one date: the latest one that had started by then.
//
// Later versions are ignored rather than blended. A company that raises the car rate from the
// first of next month has not raised what it owes for last month, and reading the newest version
// for every date is the mistake that makes an approved claim move.
export function policyFor({ policies = [], date }) {
  const started = policies
    .filter((p) => p.active !== false && String(p.effective_from ?? '') <= String(date ?? ''))
    .sort((a, b) => String(b.effective_from).localeCompare(String(a.effective_from)));
  return started[0] ?? null;
}

// Whether a policy version may still be edited. Once it governs a date that has arrived, its
// numbers are the numbers somebody was paid against.
export function policyIsOpen(policy, today) {
  if (!policy) return false;
  return String(policy.effective_from ?? '') > String(today ?? '');
}

// ---------- Where the day was spent ----------

// HQ, out of headquarters, or away overnight.
//
// The plan's town wins where there is one. A rep types the town on their claim, and if that were
// what decided the rate, a day at headquarters could be claimed as a day in the next district.
// Where no plan day exists — an unplanned day is a real thing — what the rep typed is used, and
// the answer says which it was so an approver can see the difference.
export function placeClass({ hqTown, plannedTown = '', claimedTown = '', nights = 0 }) {
  const fromPlan = String(plannedTown ?? '').trim() !== '';
  const town = fromPlan ? plannedTown : claimedTown;
  const away = Number(nights ?? 0) >= 1;
  const place = away ? 'OUTSTATION' : sameTown(town, hqTown) ? 'HQ' : 'EX_HQ';
  return { place, town: String(town ?? '').trim(), source: fromPlan ? 'PLAN' : 'CLAIM' };
}

// ---------- One line ----------

// The rate row a line is measured against. Which dimension the key carries depends on the basis:
// the vehicle for kilometres, where the day was spent for a daily allowance, the rep's grade for
// a night's lodging, and nothing at all for a category claimed at actuals.
export function rateKeyFor({ basis, vehicle = '', place = '', grade = '' }) {
  if (basis === 'KM') return String(vehicle ?? '').toUpperCase();
  if (basis === 'DAILY') return String(place ?? '').toUpperCase();
  if (basis === 'NIGHTLY') return String(grade ?? '').toUpperCase();
  return '';
}

export function rateFor({ rates = [], categoryId, key }) {
  const wanted = String(key ?? '').toUpperCase();
  return (
    rates.find(
      (r) =>
        String(r.category_id) === String(categoryId) &&
        String(r.key ?? '').toUpperCase() === wanted,
    ) ?? null
  );
}

// What one line of a claim comes to.
//
// Three numbers come out of it and all three are shown. `claimed` is what the rep asked for.
// `computed` is what the policy makes of the units before any limit. `allowed` is what survives
// the limits. Showing only the last of the three is how a rep ends up arguing with a total.
export function lineAmount({
  line = {},
  category = null,
  rate = null,
  dayStatus = null,
  place = null,
  hasReceipt = false,
  halfShare = 0.5,
}) {
  const reasons = [];
  const claimed = money(line.claimed_amount);
  const basis = category?.basis ?? 'ACTUAL';
  const km = units(line.km);
  const nights = units(line.nights);

  const result = {
    basis,
    place: place?.place ?? '',
    town: place?.town ?? '',
    town_source: place?.source ?? '',
    key: rate?.key ?? '',
    rate: rate ? money(rate.rate) : null,
    units: 0,
    claimed,
    computed: 0,
    allowed: 0,
    capped: false,
    reasons,
  };

  if (!category) {
    reasons.push('NO_RATE');
    return result;
  }

  // A daily allowance is for a day spent working away. The register settles that, and it settles
  // it before this line is read: this is the milestone's own acceptance case.
  if (basis === 'DAILY' && dayStatus && NOT_AT_WORK.includes(dayStatus)) {
    reasons.push('NOT_AT_WORK');
    return result;
  }

  // And a day in the future is not a day spent working away either. Same amount as above, its
  // own sentence.
  if (basis === 'DAILY' && dayStatus === DAY_TO_COME) {
    reasons.push('NOT_YET');
    return result;
  }

  // A half day is settled by the register, not claimed by the rep, and it is not an absence: the
  // rep was at work, for half of it. So the day earns the policy's share of whatever its work
  // type earns, rather than all of it or none. The reason is pushed whatever happens next, so a
  // screen can say why the line is not a round day even when the policy turns out to have no
  // rate for it.
  const half = basis === 'DAILY' && dayStatus === HALF_AT_WORK;
  if (half) reasons.push('HALF_DAY');

  if (basis === 'KM') result.units = km;
  else if (basis === 'DAILY') result.units = half ? units(shareOf(halfShare)) : 1;
  else if (basis === 'NIGHTLY') result.units = nights;
  else result.units = 1;

  if (basis === 'ACTUAL') {
    result.computed = claimed;
  } else if (!rate) {
    // No rate is not nought. Nobody can be told what they earn until the company has said so.
    reasons.push('NO_RATE');
    return result;
  } else {
    result.computed = money(result.units * money(rate.rate));
  }

  let allowed = result.computed;

  // Over the limit is capped, not refused — the client's answer to question 10.
  const cap = rate && rate.cap !== null && rate.cap !== undefined ? money(rate.cap) : null;
  if (cap !== null && allowed > cap) {
    allowed = cap;
    result.capped = true;
    reasons.push('CAPPED');
  }

  // A category claimed at actuals is never paid more than was asked for, whatever the rate says.
  if (basis !== 'ACTUAL' && claimed > 0 && allowed > claimed) allowed = claimed;

  // A receipt that the policy insists on does not reduce the line; it stops the claim going in.
  // Zeroing it instead would hide a real expense behind a missing piece of paper.
  const above = category.receipt_above === null ? null : money(category.receipt_above);
  if (above !== null && claimed > above && !hasReceipt) reasons.push('RECEIPT_MISSING');

  result.allowed = money(allowed);
  return result;
}

// ---------- The whole claim ----------

// What a cap row says, read tolerantly. A bare number is the shape this input had before a cap
// could be scoped, and it meant "per claim" — so it is read as exactly that rather than being
// allowed to arrive as `undefined` and cap everything to nought.
const capLimit = (cap) => {
  const value = cap !== null && typeof cap === 'object' ? cap.limit : cap;
  return value === null || value === undefined ? null : money(value);
};
const capScope = (cap) =>
  cap !== null && typeof cap === 'object' && cap.scope === 'MONTH' ? 'MONTH' : 'CLAIM';

// A claim's lines, priced, with the limits that only make sense across more than one line
// applied afterwards. A phone bill capped at 500 cannot be judged one line at a time.
//
// A cap has a scope, and the two are genuinely different questions. Per claim, the fortnight
// stands alone. Per month, the two fortnights share one allowance — the handover's rule for the
// phone — and that is what `outsideLines` is for: the same category's lines from the same month
// that belong to the *other* claim. They are already priced, they are never changed here, and
// they do one thing only, which is take up room. Without them each fortnight sat inside its own
// limit and the company quietly paid the cap twice.
export function claimTotals({ lines = [], periodCaps = {}, outsideLines = [] }) {
  const priced = lines.map((l) => ({ ...l }));

  const byCategory = new Map();
  for (const line of priced) {
    const key = String(line.category_id ?? '');
    byCategory.set(key, [...(byCategory.get(key) ?? []), line]);
  }

  // Oldest first, so the cap bites the last expense rather than an arbitrary one. The date alone
  // is not a total order, so the id breaks the tie: the order has to be the same whichever claim
  // is being read, or the two fortnights would disagree about which line the cap fell on.
  const oldestFirst = (a, b) =>
    String(a.line.spend_date ?? '').localeCompare(String(b.line.spend_date ?? '')) ||
    String(a.line.id ?? '').localeCompare(String(b.line.id ?? ''));

  for (const [categoryId, rows] of byCategory) {
    const cap = periodCaps[categoryId];
    const limit = capLimit(cap);
    if (limit === null) continue;
    const monthly = capScope(cap) === 'MONTH';
    const outside = monthly
      ? outsideLines.filter((l) => String(l.category_id ?? '') === categoryId)
      : [];

    let spent = 0;
    const order = [
      ...rows.map((line) => ({ line, mine: true })),
      ...outside.map((line) => ({ line, mine: false })),
    ].sort(oldestFirst);

    for (const { line, mine } of order) {
      const room = money(Math.max(limit - spent, 0));
      if (!mine) {
        // Another claim's line. It cannot be reduced from here — that claim's own read does
        // that — so only the room it leaves behind is carried forward.
        spent = money(spent + Math.min(money(line.allowed), room));
        continue;
      }
      if (line.allowed > room) {
        line.allowed = room;
        line.capped = true;
        const reason = monthly ? 'MONTH_CAPPED' : 'PERIOD_CAPPED';
        if (!line.reasons.includes(reason)) line.reasons.push(reason);
      }
      spent = money(spent + line.allowed);
    }
  }

  const sum = (key) => money(priced.reduce((total, l) => total + Number(l[key] ?? 0), 0));
  return {
    lines: priced,
    count: priced.length,
    claimed: sum('claimed'),
    allowed: sum('allowed'),
    // What the policy took off. An approver reads this one number first.
    disallowed: money(sum('claimed') - sum('allowed')),
    capped: priced.filter((l) => l.capped).length,
    blocked: priced.filter((l) => l.reasons.includes('RECEIPT_MISSING')).length,
  };
}

// ---------- The claim period ----------

// Which fortnight a date falls in. The client's answer to question 10: claims come in fortnightly,
// the first through the fifteenth and the sixteenth through the end of the month.
export function periodOf(date, { fortnightly = true } = {}) {
  const iso = String(date ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || !datesBetween(iso, iso).length) return null;
  const month = iso.slice(0, 7);
  const day = Number(iso.slice(8, 10));
  const last = lastDayOf(month);
  if (!fortnightly) return { from: `${month}-01`, to: last };
  return day <= 15 ? { from: `${month}-01`, to: `${month}-15` } : { from: `${month}-16`, to: last };
}

function lastDayOf(month) {
  const [year, m] = month.split('-').map(Number);
  const next = m === 12 ? `${year + 1}-01-01` : `${year}-${String(m + 1).padStart(2, '0')}-01`;
  const days = datesBetween(`${month}-01`, next);
  return days[days.length - 2];
}

// ---------- Who may act next ----------

// A claim walks one way: the rep submits it, a manager passes it, finance approves it.
//
// The rule the milestone names is the last line of this function. One person may hold both
// rights — a small company often has one person who is both — but they may not use both on the
// same claim. The check is on the person, not on the right, because that is where the risk is.
export function nextStage(status) {
  if (status === 'SUBMITTED') return 'MANAGER';
  if (status === 'MANAGER_OK') return 'FINANCE';
  return null;
}

// Whether a manager's pass is the end of this claim or the middle of it.
//
// Finance is a second signature, and a second signature is worth asking for on an amount, not on
// every amount. Above the threshold the claim goes on to finance; at or below it the manager's
// pass IS the approval. The comparison is on what the policy allows, not on what was claimed,
// because the number finance would be signing for is the allowed one.
//
// Zero means no amount is small enough to skip finance — both desks on everything, which is what
// this build did before the threshold existed. A company that wants that sets zero and nothing
// about it changes.
export function needsFinance({ allowed, financeAbove }) {
  const limit = money(financeAbove);
  return limit <= 0 || money(allowed) > limit;
}

export function canDecide({ claim = {}, stage, actorId, repUserId = null }) {
  const want = nextStage(claim.status);
  if (!want) return { allowed: false, reason: 'This claim is not waiting for a decision.' };
  if (want !== stage)
    return {
      allowed: false,
      reason:
        want === 'MANAGER'
          ? 'A manager has to pass this claim before finance sees it.'
          : 'This claim is waiting for finance, not for a manager.',
    };
  // Nobody approves their own spending, at either stage.
  if (repUserId && String(repUserId) === String(actorId))
    return { allowed: false, reason: 'A claim cannot be approved by the person who made it.' };
  if (stage === 'FINANCE' && claim.manager_by && String(claim.manager_by) === String(actorId))
    return {
      allowed: false,
      reason: 'You passed this claim as its manager, so somebody else has to approve it.',
    };
  return { allowed: true, reason: '' };
}
