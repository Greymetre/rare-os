import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CLAIM_STATUSES,
  FLAG_REASONS,
  HALF_AT_WORK,
  LINE_REASONS,
  NOT_AT_WORK,
  autoApprove,
  canDecide,
  claimTotals,
  lineAmount,
  money,
  needsFinance,
  nextStage,
  periodOf,
  placeClass,
  policyFor,
  policyIsOpen,
  rateFor,
  rateKeyFor,
} from '../packages/engines/expense.mjs';
import { permissions, requiredPermissions } from '../packages/schema/permissions.mjs';

// The client's own numbers, from question 9 of the milestone plan: a bike at 3.5 a kilometre and
// a car at 9; a daily allowance of 250 at headquarters, 400 out of it and 600 away overnight;
// lodging capped by grade; a phone bill capped at 500 a fortnight; a receipt above 200.
const CATEGORIES = {
  km: { id: 'c-km', code: 'KM', basis: 'KM', receipt_above: null },
  da: { id: 'c-da', code: 'DA', basis: 'DAILY', receipt_above: null },
  stay: { id: 'c-stay', code: 'STAY', basis: 'NIGHTLY', receipt_above: 200 },
  phone: { id: 'c-phone', code: 'PHONE', basis: 'ACTUAL', receipt_above: 200 },
};

const RATES = [
  { category_id: 'c-km', key: 'BIKE', rate: 3.5, cap: null },
  { category_id: 'c-km', key: 'CAR', rate: 9, cap: null },
  { category_id: 'c-da', key: 'HQ', rate: 250, cap: null },
  { category_id: 'c-da', key: 'EX_HQ', rate: 400, cap: null },
  { category_id: 'c-da', key: 'OUTSTATION', rate: 600, cap: null },
  { category_id: 'c-stay', key: 'E1', rate: 2500, cap: 2500 },
  { category_id: 'c-stay', key: 'E2', rate: 1800, cap: 1800 },
  { category_id: 'c-phone', key: '', rate: null, cap: 500 },
];

const priceOf = (over = {}) => {
  const {
    category = CATEGORIES.da,
    line = {},
    dayStatus = 'PRESENT',
    place = { place: 'EX_HQ', town: 'Hisar', source: 'PLAN' },
    hasReceipt = false,
    grade = 'E1',
    vehicle = '',
    halfShare = undefined,
  } = over;
  const key = rateKeyFor({ basis: category.basis, vehicle, place: place?.place, grade });
  return lineAmount({
    line,
    category,
    rate: rateFor({ rates: RATES, categoryId: category.id, key }),
    dayStatus,
    place,
    hasReceipt,
    halfShare,
  });
};

test('the milestone acceptance: a day the register says the rep was not at work earns no daily allowance', () => {
  for (const status of NOT_AT_WORK) {
    const row = priceOf({ dayStatus: status });
    assert.equal(row.allowed, 0, `${status} earned a daily allowance`);
    assert.ok(row.reasons.includes('NOT_AT_WORK'));
  }
  // And the same line on a day that was worked earns the full rate for where it was spent.
  assert.equal(priceOf({ dayStatus: 'PRESENT' }).allowed, 400);
  assert.equal(priceOf({ dayStatus: 'LATE' }).allowed, 400);
  // Every reason the engine can give is a sentence a screen can print as it is.
  for (const reason of Object.keys(LINE_REASONS))
    assert.equal(typeof LINE_REASONS[reason], 'string');
});

test('half a day at work is neither a full day nor an absence, and the policy says what it costs', () => {
  // AS-R33 from the client's own rate table: a half day pays the half-day share, 50%.
  const half = priceOf({ dayStatus: 'HALF_DAY' });
  assert.equal(half.allowed, 200);
  // The rate shown is still the day's rate and the units say why the money is not that. Showing
  // a halved rate instead would leave a rep arguing with a number nothing on the policy matches.
  assert.equal(half.rate, 400);
  assert.equal(half.units, 0.5);
  assert.ok(half.reasons.includes('HALF_DAY'));
  // It is emphatically not an absence. The build read it as neither and so paid the lot.
  assert.ok(!half.reasons.includes('NOT_AT_WORK'));
  assert.ok(!NOT_AT_WORK.includes(HALF_AT_WORK));

  // The share is the policy's to set, and both ends of the range are real answers. Nought still
  // says HALF_DAY rather than NOT_AT_WORK: the rep was at work, this company just pays nothing
  // for half of one, and an approver reading the line can tell those two apart.
  const nothing = priceOf({ dayStatus: 'HALF_DAY', halfShare: 0 });
  assert.equal(nothing.allowed, 0);
  assert.deepEqual(nothing.reasons, ['HALF_DAY']);
  assert.equal(priceOf({ dayStatus: 'HALF_DAY', halfShare: 1 }).allowed, 400);
  assert.equal(priceOf({ dayStatus: 'HALF_DAY', halfShare: 0.25 }).allowed, 100);

  // Postgres hands a numeric back as a string, and '0.5000' times 400 is not 200.
  assert.equal(priceOf({ dayStatus: 'HALF_DAY', halfShare: '0.5000' }).allowed, 200);

  // A share that does not divide evenly lands on the paisa rather than drifting.
  const third = priceOf({
    dayStatus: 'HALF_DAY',
    halfShare: 0.3333,
    place: { place: 'HQ', town: 'Rohtak', source: 'PLAN' },
  });
  assert.equal(third.allowed, 83.33);

  // An unreadable share behaves as an unset one, which is the column's own default and the
  // client's rule. A share outside 0..1 is clamped: half a day can never earn more than a whole.
  for (const junk of [null, undefined, '', 'x', NaN])
    assert.equal(priceOf({ dayStatus: 'HALF_DAY', halfShare: junk }).allowed, 200, String(junk));
  assert.equal(priceOf({ dayStatus: 'HALF_DAY', halfShare: 1.5 }).allowed, 400);
  assert.equal(priceOf({ dayStatus: 'HALF_DAY', halfShare: -1 }).allowed, 0);

  // The limits that already applied still apply. Asking for less than the share allows is paid
  // at what was asked.
  assert.equal(priceOf({ dayStatus: 'HALF_DAY', line: { claimed_amount: 100 } }).allowed, 100);

  // And the share touches the daily allowance only. A rep who worked half a day still rode every
  // kilometre they rode, and still slept every night they slept.
  const km = priceOf({
    dayStatus: 'HALF_DAY',
    category: CATEGORIES.km,
    vehicle: 'BIKE',
    line: { km: 40 },
    place: null,
  });
  assert.equal(km.allowed, 140);
  assert.equal(km.units, 40);
  assert.ok(!km.reasons.includes('HALF_DAY'));
});

test('a date before the rep joined earns no allowance, because there was no rep to allow it to', () => {
  // RCH-2 settles NOT_ON_ROSTER ahead of every other reading of a day. This file has to agree
  // with it: read as an ordinary unsettled day, a backdated line drew a full day's rate.
  assert.ok(NOT_AT_WORK.includes('NOT_ON_ROSTER'));
  const row = priceOf({ dayStatus: 'NOT_ON_ROSTER' });
  assert.equal(row.allowed, 0);
  assert.equal(row.computed, 0);
  assert.deepEqual(row.reasons, ['NOT_AT_WORK']);
});

test('a date that has not arrived earns no allowance, and says so in its own words', () => {
  // The register used to call a future date ABSENT, so this line was already worth nothing — by
  // the wrong sentence. Now that RCH-2 can say TO_COME, the amount must not move and the reason
  // must not say the rep was away from a day that has not happened.
  assert.ok(!NOT_AT_WORK.includes('TO_COME'), 'TO_COME is not one of the five');
  const row = priceOf({ dayStatus: 'TO_COME' });
  assert.equal(row.allowed, 0);
  assert.equal(row.computed, 0);
  assert.deepEqual(row.reasons, ['NOT_YET']);
  // Every reason a line can carry is a sentence a screen prints as it is.
  assert.equal(typeof LINE_REASONS.NOT_YET, 'string');
  assert.ok(LINE_REASONS.NOT_YET.length > 0);
});

test('the milestone acceptance: a line over the limit is capped, and says so, rather than refused', () => {
  const row = priceOf({
    category: CATEGORIES.stay,
    line: { nights: 2, claimed_amount: 6000 },
    grade: 'E2',
  });
  // Two nights at 1800 is 3600, but the policy caps the line at 1800.
  assert.equal(row.computed, 3600);
  assert.equal(row.allowed, 1800);
  assert.equal(row.capped, true);
  assert.ok(row.reasons.includes('CAPPED'));
  // What was asked for is still on the line. An approver sees both numbers.
  assert.equal(row.claimed, 6000);
});

test('the milestone acceptance: one person cannot approve a claim as both manager and finance', () => {
  const claim = { status: 'SUBMITTED', rep_user_id: 'rep', manager_by: null };
  // A manager who is not the rep may pass it.
  assert.equal(
    canDecide({ claim, stage: 'MANAGER', actorId: 'boss', repUserId: 'rep' }).allowed,
    true,
  );
  // The rep may not, at either stage.
  assert.equal(
    canDecide({ claim, stage: 'MANAGER', actorId: 'rep', repUserId: 'rep' }).allowed,
    false,
  );

  const passed = { status: 'MANAGER_OK', manager_by: 'boss' };
  // Finance may approve it — unless finance is the same person who passed it as its manager.
  assert.equal(
    canDecide({ claim: passed, stage: 'FINANCE', actorId: 'cashier', repUserId: 'rep' }).allowed,
    true,
  );
  const blocked = canDecide({ claim: passed, stage: 'FINANCE', actorId: 'boss', repUserId: 'rep' });
  assert.equal(blocked.allowed, false);
  assert.match(blocked.reason, /somebody else/);
});

test('finance is a second signature on an amount, not on every amount', () => {
  const above = 5000;

  // Over the line: the manager's pass is the middle of the claim.
  assert.equal(needsFinance({ allowed: 5000.01, financeAbove: above }), true);
  // At the line and under it: the manager's pass is the end of it.
  assert.equal(needsFinance({ allowed: 5000, financeAbove: above }), false);
  assert.equal(needsFinance({ allowed: 180, financeAbove: above }), false);
  assert.equal(needsFinance({ allowed: 0, financeAbove: above }), false);

  // Nought is the old behaviour kept on purpose: no amount is small enough to skip finance.
  // A company that wants both desks on everything sets nought and nothing about it changes.
  for (const small of [0, 1, 180, 99999])
    assert.equal(needsFinance({ allowed: small, financeAbove: 0 }), true);

  // A threshold that is missing is not a threshold of nothing. An unset setting must not quietly
  // approve every claim at the manager's desk, so it reads as nought: everything goes to finance.
  for (const absent of [null, undefined, '', 'x', NaN])
    assert.equal(needsFinance({ allowed: 10, financeAbove: absent }), true);

  // Postgres hands numeric back as text. Comparing '5000.00' as a string would put a 600-rupee
  // claim above a 5,000-rupee limit, so both sides go through `money` first.
  assert.equal(needsFinance({ allowed: 600, financeAbove: '5000.00' }), false);
  assert.equal(needsFinance({ allowed: '600', financeAbove: '5000.00' }), false);
  assert.equal(needsFinance({ allowed: '6000', financeAbove: '5000.00' }), true);

  // Paise decide the edge, and they are rounded the way money is rounded everywhere else.
  assert.equal(needsFinance({ allowed: 5000.004, financeAbove: 5000 }), false);
  assert.equal(needsFinance({ allowed: 5000.005, financeAbove: 5000 }), true);
});

test('a claim walks one way and cannot skip a stage', () => {
  assert.equal(nextStage('SUBMITTED'), 'MANAGER');
  assert.equal(nextStage('MANAGER_OK'), 'FINANCE');
  for (const settled of ['DRAFT', 'APPROVED', 'REJECTED']) assert.equal(nextStage(settled), null);
  // Finance cannot reach a claim a manager has not passed.
  const early = canDecide({ claim: { status: 'SUBMITTED' }, stage: 'FINANCE', actorId: 'cashier' });
  assert.equal(early.allowed, false);
  assert.match(early.reason, /manager has to pass/);
  // A draft is waiting for the rep, not for anybody else.
  assert.equal(
    canDecide({ claim: { status: 'DRAFT' }, stage: 'MANAGER', actorId: 'boss' }).allowed,
    false,
  );
  assert.deepEqual(CLAIM_STATUSES, ['DRAFT', 'SUBMITTED', 'MANAGER_OK', 'APPROVED', 'REJECTED']);
});

test('a policy version governs the dates it was in force for, and a later one does not reach back', () => {
  const policies = [
    { id: 'old', effective_from: '2026-01-01' },
    { id: 'new', effective_from: '2026-12-01' },
  ];
  assert.equal(policyFor({ policies, date: '2026-11-20' }).id, 'old');
  assert.equal(policyFor({ policies, date: '2026-12-01' }).id, 'new');
  // Before any version started, there is nothing to pay against — which is not nought.
  assert.equal(policyFor({ policies, date: '2025-06-01' }), null);
  // A version that has been switched off is not in force.
  assert.equal(
    policyFor({
      policies: [{ id: 'x', effective_from: '2026-01-01', active: false }],
      date: '2026-11-20',
    }),
    null,
  );
});

test('a policy version may be edited until it starts, and never afterwards', () => {
  const today = '2026-11-20';
  assert.equal(policyIsOpen({ effective_from: '2026-12-01' }, today), true);
  // The day it starts, it is already governing that day's claims.
  assert.equal(policyIsOpen({ effective_from: today }, today), false);
  assert.equal(policyIsOpen({ effective_from: '2026-01-01' }, today), false);
  assert.equal(policyIsOpen(null, today), false);
});

test('where the day was spent is read from the plan, not from what the rep typed', () => {
  const hq = 'Rohtak';
  // The plan sent the rep to Hisar; the claim says Hisar too.
  assert.deepEqual(placeClass({ hqTown: hq, plannedTown: 'Hisar', claimedTown: 'Hisar' }), {
    place: 'EX_HQ',
    town: 'Hisar',
    source: 'PLAN',
  });
  // The plan kept the rep at headquarters. Typing a far town on the claim does not earn the
  // higher rate — this is the whole point of preferring the plan.
  const gamed = placeClass({ hqTown: hq, plannedTown: 'Rohtak', claimedTown: 'Hisar' });
  assert.equal(gamed.place, 'HQ');
  assert.equal(gamed.source, 'PLAN');
  // With no plan day, what the rep typed is used, and the answer says so.
  const unplanned = placeClass({ hqTown: hq, plannedTown: '', claimedTown: 'Hisar' });
  assert.equal(unplanned.place, 'EX_HQ');
  assert.equal(unplanned.source, 'CLAIM');
  // Town matching ignores case and stray spaces; a night away outranks the town either way.
  assert.equal(placeClass({ hqTown: hq, plannedTown: ' rohtak ' }).place, 'HQ');
  assert.equal(placeClass({ hqTown: hq, plannedTown: 'Rohtak', nights: 1 }).place, 'OUTSTATION');
});

test('kilometres are priced by the vehicle, and the rate is the policy’s', () => {
  const bike = priceOf({
    category: CATEGORIES.km,
    vehicle: 'BIKE',
    line: { km: 42, claimed_amount: 147 },
  });
  assert.equal(bike.units, 42);
  assert.equal(bike.rate, 3.5);
  assert.equal(bike.allowed, 147);
  const car = priceOf({
    category: CATEGORIES.km,
    vehicle: 'CAR',
    line: { km: 42, claimed_amount: 378 },
  });
  assert.equal(car.allowed, 378);
  // A rate the policy does not set is not nought: nobody can be told what they earn until the
  // company has said so.
  const unknown = priceOf({
    category: CATEGORIES.km,
    vehicle: 'TRUCK',
    line: { km: 42, claimed_amount: 500 },
  });
  assert.equal(unknown.allowed, 0);
  assert.ok(unknown.reasons.includes('NO_RATE'));
});

test('a line is never paid more than was asked for, and a receipt blocks rather than zeroes', () => {
  // The policy would allow 400, but the rep asked for 150.
  const modest = priceOf({ line: { claimed_amount: 150 } });
  assert.equal(modest.computed, 400);
  assert.equal(modest.allowed, 150);

  // A phone bill at actuals, above the receipt limit, with nothing attached.
  const noPaper = priceOf({
    category: CATEGORIES.phone,
    line: { claimed_amount: 320 },
    place: null,
  });
  assert.ok(noPaper.reasons.includes('RECEIPT_MISSING'));
  // The money is still there. A real expense is not hidden behind a missing piece of paper; the
  // claim simply cannot be sent in until it is attached.
  assert.equal(noPaper.allowed, 320);
  const withPaper = priceOf({
    category: CATEGORIES.phone,
    line: { claimed_amount: 320 },
    place: null,
    hasReceipt: true,
  });
  assert.deepEqual(withPaper.reasons, []);
  // Below the limit no receipt is asked for.
  assert.deepEqual(
    priceOf({ category: CATEGORIES.phone, line: { claimed_amount: 180 }, place: null }).reasons,
    [],
  );
});

test('a cap over the whole claim bites the last expense, not an arbitrary one', () => {
  const line = (spend_date, claimed) => ({
    category_id: 'c-phone',
    spend_date,
    claimed,
    allowed: claimed,
    capped: false,
    reasons: [],
  });
  // Three phone bills in one fortnight against a cap of 500.
  const totals = claimTotals({
    lines: [line('2026-11-10', 300), line('2026-11-02', 300), line('2026-11-14', 100)],
    periodCaps: { 'c-phone': 500 },
  });
  const byDate = Object.fromEntries(totals.lines.map((l) => [l.spend_date, l.allowed]));
  assert.equal(byDate['2026-11-02'], 300);
  assert.equal(byDate['2026-11-10'], 200);
  assert.equal(byDate['2026-11-14'], 0);
  assert.equal(totals.claimed, 700);
  assert.equal(totals.allowed, 500);
  assert.equal(totals.disallowed, 200);
  assert.equal(totals.capped, 2);
  // A category with no cap is left alone.
  const free = claimTotals({ lines: [line('2026-11-02', 900)], periodCaps: {} });
  assert.equal(free.allowed, 900);
  assert.equal(free.disallowed, 0);
});

test('a cap over the month is one allowance, not one per fortnight', () => {
  // AS-R35: the phone is capped at 500 **a month**, shared across both fortnights. Claims run
  // by fortnight, and the cap was applied per claim — so the same 500 was granted twice and the
  // company paid 1,000. Neither claim looked wrong: each one was inside its limit, which is what
  // made it invisible.
  const line = (id, spend_date, claimed) => ({
    id,
    category_id: 'c-phone',
    spend_date,
    claimed,
    allowed: claimed,
    capped: false,
    reasons: [],
  });
  // The month: 400 in the first fortnight, 300 asked for in the second.
  const first = [line('a', '2026-11-05', 400)];
  const second = [line('b', '2026-11-20', 300)];
  const cap = { limit: 500, scope: 'MONTH' };

  const later = claimTotals({ lines: second, periodCaps: { 'c-phone': cap }, outsideLines: first });
  // 100 of the month's 500 is left, so that is what the second fortnight may have.
  assert.equal(later.lines[0].allowed, 100);
  assert.ok(later.lines[0].capped);
  assert.deepEqual(later.lines[0].reasons, ['MONTH_CAPPED']);
  // The sentence says the month, not the claim: an approver asking "but this claim is only 300"
  // has to be able to read the answer off the line.
  assert.match(LINE_REASONS.MONTH_CAPPED, /month/);

  // Read from the other side, the earlier fortnight is untouched. That is what makes the two
  // claims agree instead of each believing it has the whole allowance.
  const earlier = claimTotals({
    lines: first,
    periodCaps: { 'c-phone': cap },
    outsideLines: second,
  });
  assert.equal(earlier.lines[0].allowed, 400);
  assert.deepEqual(earlier.lines[0].reasons, []);
  // And the month as a whole never goes over, whichever claim anybody opens.
  assert.equal(earlier.allowed + later.allowed, 500);

  // The other claim's lines are only ever read. Reducing one from here would mean two claims
  // writing the same number, and the one you opened last would win.
  assert.equal(first[0].allowed, 400);
  assert.equal(second[0].allowed, 300);
  assert.equal(first[0].capped, false);

  // The same two fortnights under a cap scoped to the claim: both get the full 500 of room, and
  // the company pays 700. This is the behaviour every version saved before the scope existed
  // asked for, and it has to keep working — a frozen version cannot change its mind.
  const perClaim = { limit: 500, scope: 'CLAIM' };
  assert.equal(
    claimTotals({ lines: second, periodCaps: { 'c-phone': perClaim }, outsideLines: first })
      .lines[0].allowed,
    300,
  );
  // A bare number is that older shape written out, and it means the claim. It must not arrive as
  // an unreadable limit and cap everything to nought — the quietest way to lose money.
  assert.equal(
    claimTotals({ lines: second, periodCaps: { 'c-phone': 500 }, outsideLines: first }).lines[0]
      .allowed,
    300,
  );
  // A cap row with no limit in it is no cap, not a limit of nought.
  assert.equal(
    claimTotals({ lines: second, periodCaps: { 'c-phone': { scope: 'MONTH' } } }).lines[0].allowed,
    300,
  );

  // A month already spent leaves nothing, and says so rather than going quiet.
  const spent = claimTotals({
    lines: second,
    periodCaps: { 'c-phone': cap },
    outsideLines: [line('c', '2026-11-01', 500)],
  });
  assert.equal(spent.lines[0].allowed, 0);
  assert.deepEqual(spent.lines[0].reasons, ['MONTH_CAPPED']);
  // Another category's lines in the month are none of this cap's business.
  const other = claimTotals({
    lines: second,
    periodCaps: { 'c-phone': cap },
    outsideLines: [{ ...line('d', '2026-11-01', 500), category_id: 'c-km' }],
  });
  assert.equal(other.lines[0].allowed, 300);
});

test('a claim counts what it is asking for, what it may have, and what cannot go in yet', () => {
  const totals = claimTotals({
    lines: [
      {
        category_id: 'a',
        spend_date: '2026-11-02',
        claimed: 400,
        allowed: 400,
        capped: false,
        reasons: [],
      },
      {
        category_id: 'a',
        spend_date: '2026-11-03',
        claimed: 600,
        allowed: 0,
        capped: false,
        reasons: ['NOT_AT_WORK'],
      },
      {
        category_id: 'b',
        spend_date: '2026-11-04',
        claimed: 320,
        allowed: 320,
        capped: false,
        reasons: ['RECEIPT_MISSING'],
      },
    ],
  });
  assert.equal(totals.count, 3);
  assert.equal(totals.claimed, 1320);
  assert.equal(totals.allowed, 720);
  assert.equal(totals.disallowed, 600);
  assert.equal(totals.blocked, 1);
});

test('claims come in fortnightly, and the second half runs to the end of whatever month it is', () => {
  assert.deepEqual(periodOf('2026-11-03'), { from: '2026-11-01', to: '2026-11-15' });
  assert.deepEqual(periodOf('2026-11-15'), { from: '2026-11-01', to: '2026-11-15' });
  assert.deepEqual(periodOf('2026-11-16'), { from: '2026-11-16', to: '2026-11-30' });
  assert.deepEqual(periodOf('2026-12-31'), { from: '2026-12-16', to: '2026-12-31' });
  // February, and February in a leap year.
  assert.deepEqual(periodOf('2026-02-20'), { from: '2026-02-16', to: '2026-02-28' });
  assert.deepEqual(periodOf('2024-02-20'), { from: '2024-02-16', to: '2024-02-29' });
  // A company that claims monthly instead.
  assert.deepEqual(periodOf('2026-11-03', { fortnightly: false }), {
    from: '2026-11-01',
    to: '2026-11-30',
  });
  // A date that is not one is not guessed at.
  for (const bad of ['2026-13-01', '2026-02-30', 'yesterday', '', null])
    assert.equal(periodOf(bad), null);
});

test('money rounds to the paisa, so a total is the sum of its lines', () => {
  assert.equal(money(3.5 * 7), 24.5);
  assert.equal(money(0.1 + 0.2), 0.3);
  assert.equal(money('not a number'), 0);
});

test('the expense permissions exist and rest only on permissions that exist', () => {
  const codes = permissions.map((p) => p[0]);
  for (const code of ['reach.expense', 'reach.expense_approve', 'reach.expense_finance'])
    assert.ok(codes.includes(code), `${code} is missing from the catalogue`);
  for (const [code, needs] of Object.entries(requiredPermissions))
    for (const need of needs)
      assert.ok(codes.includes(need), `${code} depends on ${need}, which does not exist`);
  // Making a claim is a rep's own right and must not drag the whole module in behind it, the
  // same way marking your own attendance does not.
  assert.deepEqual(requiredPermissions['reach.expense'] ?? [], []);
});

// ---------- RCH-6 depth, against the 13-Oct expenses build note ----------

test('a claim reaches back only as far as the company allows, and never forwards', () => {
  const category = { basis: 'ACTUAL', receipt_above: null };
  const one = (date, ageDays) =>
    lineAmount({
      line: { spend_date: date, claimed_amount: 400 },
      category,
      today: '2026-03-31',
      ageDays,
    });
  // Inside the window: thirty days back reaches the thirtieth day, counting today as one.
  assert.equal(one('2026-03-02', 30).allowed, 400);
  assert.deepEqual(one('2026-03-02', 30).reasons, []);
  // Outside it: zero and a sentence, never a refusal — what the rep spent is still recorded.
  const old = one('2026-03-01', 30);
  assert.equal(old.allowed, 0);
  assert.deepEqual(old.reasons, ['TOO_OLD']);
  // Nought is "no age limit", which is what every company had before this setting existed.
  assert.equal(one('2025-01-01', 0).allowed, 400);
  // A date that has not happened earns nothing whatever the category is. Before the window,
  // only a daily allowance asked this, so a cab booked for next week was simply paid.
  const ahead = one('2026-04-01', 30);
  assert.equal(ahead.allowed, 0);
  assert.deepEqual(ahead.reasons, ['NOT_YET']);
  // And with no day to read it on, a line is judged exactly as it was before any of this.
  assert.equal(
    lineAmount({ line: { spend_date: '2020-01-01', claimed_amount: 400 }, category }).allowed,
    400,
  );
});

test('spending on a day the register says was not worked is flagged, not taken away', () => {
  const travel = { basis: 'KM', receipt_above: null };
  const rate = { key: 'BIKE', rate: 3.5, cap: null };
  for (const status of NOT_AT_WORK) {
    const line = lineAmount({ line: { km: 20 }, category: travel, rate, dayStatus: status });
    // The fuel was really bought. Whether the company wants to pay for it is a person's call.
    assert.equal(line.allowed, 70, status);
    assert.deepEqual(line.reasons, ['NOT_WORKED_DAY'], status);
    assert.ok(FLAG_REASONS.includes('NOT_WORKED_DAY'));
  }
  // The daily allowance still earns nothing on such a day, which is a different rule and the
  // one the milestone was accepted on. A flag never replaces it.
  const da = lineAmount({
    line: {},
    category: { basis: 'DAILY', receipt_above: null },
    rate: { key: 'HQ', rate: 250, cap: null },
    dayStatus: 'LEAVE',
  });
  assert.equal(da.allowed, 0);
  assert.deepEqual(da.reasons, ['NOT_AT_WORK']);
});

test('one day pays for only so many kilometres, however many lines they arrive on', () => {
  const line = (id, km) => ({
    id,
    category_id: 'TA',
    key: 'BIKE',
    spend_date: '2026-03-10',
    units: km,
    rate: 3.5,
    claimed: km * 3.5,
    allowed: km * 3.5,
    capped: false,
    reasons: [],
  });
  // AS-R31: 150 km a day. Split across two lines of 100, the per-line cap never fires and the
  // fortnight's own limit is nowhere near — which is exactly how 200 km got paid.
  const split = claimTotals({
    lines: [line('a', 100), line('b', 100)],
    dayCaps: { 'TA|BIKE': 150 },
    duplicateCheck: false,
  });
  assert.equal(split.allowed, 525);
  assert.deepEqual(
    split.lines.map((l) => [l.id, l.allowed]),
    [
      ['a', 350],
      ['b', 175],
    ],
  );
  assert.ok(split.lines[1].reasons.includes('DAY_CAPPED'));
  assert.equal(split.lines[1].capped, true);
  // The line entered first keeps what the rep was already shown; the later one is what loses.
  // The id cannot decide this — it is a random uuid, so ordering by it meant a line added at
  // five o'clock could take the day's room off one entered at nine and quietly change its
  // amount. Here the ids run backwards on purpose and the entry moment still decides.
  const typedOrder = claimTotals({
    lines: [
      { ...line('zzz', 100), created_at: '2026-03-10 09:00:00.000000' },
      { ...line('aaa', 80), created_at: '2026-03-10 17:00:00.000000' },
    ],
    dayCaps: { 'TA|BIKE': 150 },
    duplicateCheck: false,
  });
  assert.deepEqual(
    typedOrder.lines.map((l) => [l.id, l.allowed]),
    [
      ['zzz', 350],
      ['aaa', 175],
    ],
  );
  assert.ok(!typedOrder.lines[0].reasons.includes('DAY_CAPPED'));
  assert.ok(typedOrder.lines[1].reasons.includes('DAY_CAPPED'));
  // The next day starts again: a cap on a day is a cap on that day.
  const twoDays = claimTotals({
    lines: [line('a', 150), { ...line('b', 150), spend_date: '2026-03-11' }],
    dayCaps: { 'TA|BIKE': 150 },
    duplicateCheck: false,
  });
  assert.equal(twoDays.allowed, 1050);
  assert.equal(twoDays.capped, 0);
  // A bike's limit is not a car's: the cap is found by the same key the rate was.
  const car = claimTotals({
    lines: [{ ...line('a', 100), key: 'CAR', rate: 9, claimed: 900, allowed: 900 }],
    dayCaps: { 'TA|BIKE': 150 },
    duplicateCheck: false,
  });
  assert.equal(car.allowed, 900);
  // And with no cap set, nothing is capped — the claim costs what it cost before.
  assert.equal(claimTotals({ lines: [line('a', 100), line('b', 100)] }).allowed, 700);
});

test('the same spend twice on one day is pointed out and nothing is taken off for it', () => {
  const line = (id, date, claimed) => ({
    id,
    category_id: 'CAB',
    spend_date: date,
    units: 1,
    rate: null,
    claimed,
    allowed: claimed,
    capped: false,
    reasons: [],
  });
  const totals = claimTotals({
    lines: [
      line('a', '2026-03-10', 240),
      line('b', '2026-03-10', 240),
      line('c', '2026-03-11', 240),
    ],
  });
  // Both copies are marked, not just the second: an approver has to see the pair to judge it.
  assert.deepEqual(
    totals.lines.map((l) => l.reasons.includes('POSSIBLE_DUPLICATE')),
    [true, true, false],
  );
  // The money is untouched. A flag that costs a rep anything has stopped being a flag.
  assert.equal(totals.allowed, 720);
  assert.equal(totals.capped, 0);
  assert.equal(totals.flagged, 2);
  // A different amount on the same day is a different expense, and so is the same amount under
  // a different category.
  const apart = claimTotals({
    lines: [
      line('a', '2026-03-10', 240),
      { ...line('b', '2026-03-10', 241), claimed: 241, allowed: 241 },
    ],
  });
  assert.equal(apart.flagged, 0);
  // Switched off, nothing is marked and the amounts are the same either way.
  const off = claimTotals({
    lines: [line('a', '2026-03-10', 240), line('b', '2026-03-10', 240)],
    duplicateCheck: false,
  });
  assert.equal(off.flagged, 0);
  assert.equal(off.allowed, totals.allowed - 240);
});

test('a small clean claim is approved as it is sent, and a flagged one never is', () => {
  const clean = { count: 2, allowed: 280, blocked: 0, flagged: 0 };
  assert.equal(autoApprove({ totals: clean, upto: 300 }), true);
  // At the limit, not merely under it: the handover says "at or under".
  assert.equal(autoApprove({ totals: { ...clean, allowed: 300 }, upto: 300 }), true);
  assert.equal(autoApprove({ totals: { ...clean, allowed: 300.01 }, upto: 300 }), false);
  // A flag exists so that a person looks at it, so it is the one thing that cannot be skipped.
  assert.equal(autoApprove({ totals: { ...clean, flagged: 1 }, upto: 300 }), false);
  assert.equal(autoApprove({ totals: { ...clean, blocked: 1 }, upto: 300 }), false);
  // An empty claim is not a claim to approve.
  assert.equal(autoApprove({ totals: { ...clean, count: 0 }, upto: 300 }), false);
  // Nought means every claim is signed by somebody, which is what this build did before.
  assert.equal(autoApprove({ totals: { ...clean, allowed: 1 }, upto: 0 }), false);
});

test('every reason a line carries has a sentence, and a flag never reduces an amount', () => {
  // A reason with no sentence reaches a rep as a bare code. The engine owns the list and the
  // screen imports it, so this is the only place the two can fall apart.
  for (const reason of [...FLAG_REASONS, 'TOO_OLD', 'DAY_CAPPED'])
    assert.ok(LINE_REASONS[reason], `${reason} has no sentence`);
  // The flags are flags: neither of them appears anywhere that changes `allowed`.
  const engine = readFileSync(new URL('../packages/engines/expense.mjs', import.meta.url), 'utf8');
  for (const flag of FLAG_REASONS) {
    const near = engine.split(`'${flag}'`).slice(1);
    for (const after of near)
      assert.doesNotMatch(
        after.slice(0, 160),
        /\ballowed\s*=/,
        `${flag} is pushed beside something that changes an amount`,
      );
  }
});
