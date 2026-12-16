// RCH-6 Expenses. Its own acceptance is three sentences from the milestone plan: a day on leave
// earns no daily allowance; a line over the limit is capped rather than refused; and one person
// cannot approve a claim as both its manager and finance.
//
// Around that: the rule the whole module rests on — a policy version may only start in the
// future and is frozen once it has — the town coming from the tour plan rather than from what a
// rep typed, the receipt that blocks a claim instead of zeroing a line, the payout file, and the
// boundaries: a rep reads their own claims and nobody else's, and what one company sees of
// another.
import { loadTestEnvironment } from './helpers/test-environment.mjs';
import { completeTestMfa } from './helpers/mfa';
import { identityToken, withRateLimitRetry } from './helpers/api';
import { test, expect } from '@playwright/test';
import { openScreen } from './helpers/nav';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const env = loadTestEnvironment();
const sql = (query: string) =>
  execFileSync(
    'docker',
    [
      'compose',
      'exec',
      '-T',
      'db',
      'psql',
      '-U',
      'rare_owner',
      '-d',
      'rare_os',
      '-v',
      'ON_ERROR_STOP=1',
      '-At',
      '-c',
      query,
    ],
    { encoding: 'utf8' },
  ).trim();

test('RCH-6 expenses: the policy version, the leave day, the cap, the two desks and the boundaries', async ({
  page,
  browser,
  request,
}) => {
  test.setTimeout(600000);
  const suffix = Date.now().toString().slice(-6),
    p = 'X' + suffix,
    repUserId = randomUUID(),
    financeUserId = randomUUID(),
    repEmail = `exprep.${suffix}@example.test`,
    financeEmail = `expfin.${suffix}@example.test`,
    otherCompany = randomUUID();
  let repRole = '',
    financeRole = '',
    tenantId = '',
    repIdentity = '',
    financeIdentity = '',
    repContext: any,
    financeContext: any,
    settingsBefore: any = null;

  const token = await identityToken(request, env);
  const kcHeaders = { Authorization: 'Bearer ' + token };

  await page.goto('/');
  await page.getByRole('link', { name: /sign in securely/i }).click();
  await page.locator('#username').fill(env.SEED_ADMIN_EMAIL);
  await page.locator('#password').fill(env.SEED_ADMIN_PASSWORD);
  await page.locator('#kc-login').click();
  await completeTestMfa(page, env.SEED_ADMIN_EMAIL);
  await expect(page.locator('.main > header')).toBeVisible();
  const me = await (await page.request.get('/api/me')).json();

  const call = (path: string, method = 'GET', data?: unknown) =>
    withRateLimitRetry(() =>
      page.request.fetch('/api/' + path, {
        method,
        headers: { Origin: env.APP_URL, 'X-CSRF-Token': me.csrfToken },
        data,
      }),
    );
  async function ok(path: string, method = 'GET', data?: unknown) {
    const r = await call(path, method, data);
    const body = await r.json();
    expect(r.ok(), `${method} ${path}: ${JSON.stringify(body)}`).toBe(true);
    return body;
  }
  async function rejected(
    path: string,
    method: string,
    data: unknown,
    status: number,
    text: RegExp,
  ) {
    const r = await call(path, method, data);
    const body = await r.json();
    expect(r.status(), JSON.stringify(body)).toBe(status);
    expect(body.error.message).toMatch(text);
    return body.error;
  }

  // A login the spec creates, signed in, with its own request helper.
  async function signIn(email: string, password: string) {
    const context = await browser.newContext();
    const session = await context.newPage();
    await session.goto('/');
    await session.getByRole('link', { name: /sign in securely/i }).click();
    await session.locator('#username').fill(email);
    await session.locator('#password').fill(password);
    await session.locator('#kc-login').click();
    await completeTestMfa(session, email);
    await expect(session.locator('.main > header')).toBeVisible();
    const who = await (await session.request.get('/api/me')).json();
    const as = (path: string, method = 'GET', data?: unknown) =>
      withRateLimitRetry(() =>
        session.request.fetch('/api/' + path, {
          method,
          headers: { Origin: env.APP_URL, 'X-CSRF-Token': who.csrfToken },
          data,
        }),
      );
    return { context, session, as };
  }

  async function makeLogin(userId: string, name: string, email: string, roleId: string) {
    await ok('users', 'POST', { requestId: userId, name, email, roleId });
    const identity = sql(`SELECT identity_id FROM app_users WHERE id='${userId}'`);
    expect(
      (
        await request.put(
          env.AUTH_URL + '/admin/realms/rare-os/users/' + identity + '/reset-password',
          {
            headers: kcHeaders,
            data: { type: 'password', value: 'Reach-Expense-2026!', temporary: false },
          },
        )
      ).ok(),
    ).toBe(true);
    expect(
      (
        await request.put(env.AUTH_URL + '/admin/realms/rare-os/users/' + identity, {
          headers: kcHeaders,
          data: { emailVerified: true, requiredActions: [] },
        })
      ).ok(),
    ).toBe(true);
    return identity;
  }

  try {
    settingsBefore = (await ok('reach/settings')).settings;
    tenantId = me.user.tenant_id;
    expect(tenantId, 'the signed-in company is needed to clean up safely').toMatch(
      /^[0-9a-f-]{36}$/,
    );
    const today = (await ok('reach/expense/setup')).today;

    // ---------- The ground a claim stands on ----------
    await ok('masters/territories', 'POST', { code: p + 'T', name: 'Expense territory' });
    await ok('masters/rep_grades', 'POST', { code: p + 'E1', name: 'Senior', rank: 1 });
    await ok('masters/work_types', 'POST', {
      code: p + 'F',
      name: 'Field working',
      needs_location: false,
      counts_present: true,
    });
    await ok('masters/leave_types', 'POST', {
      code: p + 'CL',
      name: 'Casual leave',
      paid: true,
      annual_quota: '12',
      carry_forward: false,
      requires_approval: true,
    });
    // The rep is based at Rohtak. That is what makes a day at Hisar a day out of headquarters.
    const repId = (
      await ok('masters/field_reps', 'POST', {
        code: p + 'R',
        name: 'Kiran Road',
        grade: p + 'E1',
        territory: p + 'T',
        hq_town: 'Rohtak',
      })
    ).id;

    // The client's own categories and numbers, from question 9 of the milestone plan.
    const cats: Record<string, string> = {};
    for (const [code, name, basis, receipt] of [
      [p + 'KM', 'Travel by road', 'KM', ''],
      [p + 'DA', 'Daily allowance', 'DAILY', ''],
      // Lodging asks for no receipt here, so the cap can be read on its own. The receipt rule
      // is shown on the phone bill below, where it is the only thing happening to the line.
      [p + 'STAY', 'Lodging', 'NIGHTLY', ''],
      [p + 'PHONE', 'Phone bill', 'ACTUAL', '200'],
    ] as const)
      cats[basis] = (
        await ok('masters/expense_categories', 'POST', {
          code,
          name,
          basis,
          receipt_above: receipt,
        })
      ).id;

    // A second category claimed at actuals. `cats` is keyed by basis, so this one is kept apart:
    // it carries the cap scoped to the **month** while the phone bill above keeps the cap scoped
    // to the claim, and neither can hide a mistake in the other.
    const monthlyCategory = (
      await ok('masters/expense_categories', 'POST', {
        code: p + 'DATA',
        name: 'Data card',
        basis: 'ACTUAL',
        receipt_above: '',
      })
    ).id;

    // ---------- The rule the module rests on ----------
    // A version cannot start today, nor any earlier day: it would already be governing claims.
    await rejected(
      'reach/expense/policies',
      'POST',
      { code: p + 'P0', name: 'Today', effective_from: today },
      400,
      /has to start after today/,
    );

    // A version is created to start tomorrow, its rates typed, and then its start date is moved
    // back into the past directly in the database — the only way to have a version in force
    // during a test that cannot wait a day. Everything after this reads it as frozen.
    const policyId = (
      await ok('reach/expense/policies', 'POST', {
        code: p + 'P1',
        name: 'Road policy',
        // Deliberately not the 50% default, so that a version which inherits this share can be
        // told apart from one that quietly fell back to the default.
        da_half_share: 0.4,
        effective_from: new Date(Date.parse(today + 'T00:00:00Z') + 86400000)
          .toISOString()
          .slice(0, 10),
      })
    ).id;
    await ok(`reach/expense/policies/${policyId}/rates`, 'PUT', {
      rates: [
        // AS-R31: 150 km a day, counted in kilometres and not in money so the number stays
        // true when the rate beside it moves.
        { category_id: cats.KM, key: 'BIKE', rate: '3.5000', day_units_cap: '150' },
        { category_id: cats.KM, key: 'CAR', rate: '9.0000' },
        { category_id: cats.DAILY, key: 'HQ', rate: '250.00' },
        { category_id: cats.DAILY, key: 'EX_HQ', rate: '400.00' },
        { category_id: cats.DAILY, key: 'OUTSTATION', rate: '600.00' },
        { category_id: cats.NIGHTLY, key: p + 'E1', rate: '2500.00', cap: '2500.00' },
        { category_id: cats.ACTUAL, key: '', cap: '500.00', period_cap: '500.00' },
        // AS-R35's own rule: 500 a month, shared by both fortnights.
        {
          category_id: monthlyCategory,
          key: '',
          period_cap: '500.00',
          period_cap_scope: 'MONTH',
        },
      ],
    });
    // A rate row that sets neither a rate nor a limit says nothing at all.
    await rejected(
      `reach/expense/policies/${policyId}/rates`,
      'PUT',
      { rates: [{ category_id: cats.KM, key: 'BUS' }] },
      400,
      /has to set a rate, a limit/,
    );
    // A daily limit with no rate to pay it at can only ever mean "nothing more today", which
    // is not a thing anybody means to type.
    await rejected(
      `reach/expense/policies/${policyId}/rates`,
      'PUT',
      { rates: [{ category_id: cats.KM, key: 'BUS', day_units_cap: '50' }] },
      400,
      /sets no rate to pay them at/,
    );
    // A period has to be one this module knows how to measure.
    await rejected(
      `reach/expense/policies/${policyId}/rates`,
      'PUT',
      {
        rates: [{ category_id: cats.KM, key: 'BUS', period_cap: '100', period_cap_scope: 'YEAR' }],
      },
      400,
      /over the claim or over the month/,
    );
    // And a scope with no limit under it is a setting somebody will later read as a rule.
    await rejected(
      `reach/expense/policies/${policyId}/rates`,
      'PUT',
      { rates: [{ category_id: cats.KM, key: 'BUS', rate: '2', period_cap_scope: 'MONTH' }] },
      400,
      /no limit for the period/,
    );
    sql(`UPDATE expense_policies SET effective_from='2026-01-01' WHERE id='${policyId}'`);

    // Now it is in force, and the module refuses to let anybody touch it.
    const frozen = await ok(`reach/expense/policies/${policyId}`);
    expect(frozen.open).toBe(false);
    // Numeric comes back from Postgres as a string. The engine multiplies this by a rate, so a
    // string here would make a half day cost whatever JavaScript decided '0.4000' meant.
    expect(frozen.da_half_share).toBe(0.4);
    // A share is a fraction of a day. More than a whole one would pay more for half a day than
    // for all of it.
    await rejected(
      'reach/expense/policies',
      'POST',
      { code: p + 'PX', name: 'Over', effective_from: '2027-09-01', da_half_share: 1.5 },
      400,
      /share between 0 and 1/,
    );
    await rejected(
      `reach/expense/policies/${policyId}/rates`,
      'PUT',
      { rates: [{ category_id: cats.KM, key: 'BIKE', rate: '99' }] },
      409,
      /cannot be changed/,
    );
    await rejected(
      `reach/expense/policies/${policyId}`,
      'PUT',
      {
        name: 'Renamed',
        effective_from: '2026-01-01',
        active: true,
        version: frozen.version,
      },
      409,
      /cannot be changed/,
    );
    // A new version is how a rate changes, and it starts from the old one's numbers.
    const nextPolicy = await ok('reach/expense/policies', 'POST', {
      code: p + 'P2',
      name: 'From next month',
      effective_from: '2027-06-01',
      copy_from: policyId,
    });
    expect(nextPolicy.copied).toBe(8);
    // The half-day share crosses over with the rates. A company copying last month to change one
    // rate has not changed its mind about what half a day is worth, and a silent drop back to
    // 50% would be exactly the kind of quiet wrong number this rule was added to remove.
    expect((await ok(`reach/expense/policies/${nextPolicy.id}`)).da_half_share).toBe(0.4);
    // A version that starts from nothing and says nothing gets the client's own rule, 50%.
    const fresh = await ok('reach/expense/policies', 'POST', {
      code: p + 'P5',
      name: 'From scratch',
      effective_from: '2027-08-01',
    });
    expect((await ok(`reach/expense/policies/${fresh.id}`)).da_half_share).toBe(0.5);
    // Two versions cannot begin on the same day: no date would have one answer.
    await rejected(
      'reach/expense/policies',
      'POST',
      { code: p + 'P3', name: 'Clash', effective_from: '2027-06-01' },
      409,
      /already a policy version/,
    );

    // ---------- Two logins: the rep, and finance ----------
    repRole = (
      await ok('roles', 'POST', {
        name: 'Expense rep ' + suffix,
        permissions: ['dashboard.read', 'reach.expense'],
      })
    ).id;
    financeRole = (
      await ok('roles', 'POST', {
        name: 'Expense finance ' + suffix,
        permissions: ['dashboard.read', 'reach.read', 'reach.expense_finance'],
      })
    ).id;
    repIdentity = await makeLogin(repUserId, 'Expense Rep', repEmail, repRole);
    financeIdentity = await makeLogin(financeUserId, 'Expense Finance', financeEmail, financeRole);
    sql(`UPDATE field_reps SET user_id='${repUserId}' WHERE id='${repId}'`);

    const repLogin = await signIn(repEmail, 'Reach-Expense-2026!');
    repContext = repLogin.context;
    const asRep = repLogin.as;
    async function okRep(path: string, method = 'GET', data?: unknown) {
      const r = await asRep(path, method, data);
      const body = await r.json();
      expect(r.ok(), `${method} ${path} as rep: ${JSON.stringify(body)}`).toBe(true);
      return body;
    }
    async function rejectedRep(
      path: string,
      method: string,
      data: unknown,
      status: number,
      text: RegExp,
    ) {
      const r = await asRep(path, method, data);
      const body = await r.json();
      expect(r.status(), JSON.stringify(body)).toBe(status);
      expect(body.error.message).toMatch(text);
    }

    // ---------- The days behind the claim ----------
    // Three dates in the current claim period: one worked out of headquarters, one on approved
    // leave, one worked at headquarters.
    // This fixture needs **three dates inside one claim period that are all in the past**: one
    // worked away from headquarters, one on approved leave, one at home. It used to take the
    // first three days of the current period, which is wrong on the first and second of a month
    // — the second and third of the month are then still to come, and the API rightly refuses an
    // expense dated in the future. It failed on 1 December with nothing in the build changed.
    //
    // That fix counted days of the **month**, and claims do not come in months: the client's
    // answer to question 10 is fortnightly, the 1st to the 15th and the 16th to the end. So the
    // same fault came back on 16 December, when the current period was one day old and the two
    // days after it were still to come. Counting the month's days cannot see that; counting the
    // period's days can.
    //
    // So the period is read rather than assumed, and if it has not got three days behind it the
    // fixture works in the one before — the day before this period began is the last day of it,
    // and every day of that one is past. `my-claim` takes a date and derives the period from it,
    // which is what makes this a fixture fix and not a change to any rule.
    const opening = await okRep('reach/expense/my-claim');
    const todayIso = String(opening.today);
    const daysBehind = (from: string) =>
      Math.round(
        (Date.parse(todayIso + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400000,
      );
    const running = (await okRep('reach/expense/my-claim?date=' + todayIso)).period;
    // The date whose claim period this fixture works in. Three days are needed, so the period
    // must have begun at least two days ago.
    const claimDate =
      daysBehind(running.from) >= 2
        ? todayIso
        : new Date(Date.parse(running.from + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
    // **Every** read of the claim has to name that date, not just the first. Reading `my-claim`
    // bare asks for the period containing today, which on the first of a month is a different,
    // empty claim — and then `priced` is null and the failure points at the assertion rather
    // than at the question that was asked.
    const myClaim = () => okRep('reach/expense/my-claim?date=' + claimDate);
    const period = (await myClaim()).period;
    const day = (offset: number) =>
      new Date(Date.parse(period.from + 'T00:00:00Z') + offset * 86400000)
        .toISOString()
        .slice(0, 10);
    const away = day(0),
      onLeave = day(1),
      atHome = day(2);

    const workType = sql(
      `SELECT id FROM work_types WHERE tenant_id='${tenantId}' AND code='${p}F'`,
    );
    for (const date of [away, atHome])
      sql(
        `INSERT INTO attendance_days(id,tenant_id,rep_id,work_date,work_type_id,started_at,ended_at)
         VALUES('${randomUUID()}','${tenantId}','${repId}','${date}','${workType}',
                ('${date}'::date + time '09:30') AT TIME ZONE 'Asia/Kolkata',
                ('${date}'::date + time '18:00') AT TIME ZONE 'Asia/Kolkata')`,
      );
    const leaveType = sql(
      `SELECT id FROM leave_types WHERE tenant_id='${tenantId}' AND code='${p}CL'`,
    );
    sql(
      `INSERT INTO leave_requests(id,tenant_id,rep_id,leave_type_id,from_date,to_date,reason,status,decided_at)
       VALUES('${randomUUID()}','${tenantId}','${repId}','${leaveType}','${onLeave}','${onLeave}','Family','APPROVED',now())`,
    );

    // The tour plan sent the rep to Hisar on the first day and kept them at Rohtak on the third.
    await ok('masters/beats', 'POST', {
      code: p + 'B1',
      name: 'Hisar round',
      territory: p + 'T',
      run_days: 'MON,TUE,WED,THU,FRI,SAT,SUN',
    });
    const planId = randomUUID();
    sql(
      `INSERT INTO tour_plans(id,tenant_id,rep_id,plan_month,status,submitted_at,decided_at)
       VALUES('${planId}','${tenantId}','${repId}','${period.from.slice(0, 7)}-01','APPROVED',now(),now())`,
    );
    const beatId = sql(`SELECT id FROM beats WHERE tenant_id='${tenantId}' AND code='${p}B1'`);
    for (const [date, town] of [
      [away, 'Hisar'],
      [onLeave, 'Hisar'],
      [atHome, 'Rohtak'],
    ])
      sql(
        `INSERT INTO tour_plan_days(tenant_id,plan_id,work_date,beat_id,town,outlet_count)
         VALUES('${tenantId}','${planId}','${date}','${beatId}','${town}',6)`,
      );

    // ---------- The milestone acceptance ----------
    const line = (input: Record<string, unknown>) =>
      okRep('reach/expense/my-claim/lines', 'POST', input);
    // The reasons that moved the money, without the flags that did not. A flag is a thing for
    // a person to look at and changes no amount, so a section about an amount reads past it.
    const FLAGS = ['NOT_WORKED_DAY', 'POSSIBLE_DUPLICATE'];
    const took = (l: any) => (l.reasons ?? []).filter((r: string) => !FLAGS.includes(r));

    const dayOut = await line({
      category_id: cats.DAILY,
      spend_date: away,
      claimed_amount: 400,
      town: 'Hisar',
    });
    expect(dayOut.allowed).toBe(400);
    expect(dayOut.reasons).toEqual([]);

    // The first acceptance case: a day the register says the rep was not at work earns nothing.
    const leaveLine = await line({
      category_id: cats.DAILY,
      spend_date: onLeave,
      claimed_amount: 400,
      town: 'Hisar',
    });
    expect(leaveLine.allowed).toBe(0);
    expect(leaveLine.reasons).toEqual(['NOT_AT_WORK']);

    // The town comes from the plan, not from what the rep typed: a day the plan kept at
    // headquarters earns the headquarters rate however far away the claim says it was.
    const gamed = await line({
      category_id: cats.DAILY,
      spend_date: atHome,
      claimed_amount: 400,
      town: 'Hisar',
    });
    expect(gamed.allowed).toBe(250);

    // The second acceptance case: over the limit is capped, with both numbers kept.
    const stay = await line({
      category_id: cats.NIGHTLY,
      spend_date: away,
      nights: 2,
      claimed_amount: 6000,
    });
    expect(stay.allowed).toBe(2500);
    expect(stay.reasons).toEqual(['CAPPED']);

    const road = await line({
      category_id: cats.KM,
      spend_date: away,
      km: 42,
      vehicle: 'BIKE',
      claimed_amount: 147,
    });
    expect(road.allowed).toBe(147);

    // An expense cannot be dated in the future, and a category nobody set a rate for is not nought.
    const tomorrow = new Date(Date.parse(today + 'T00:00:00Z') + 86400000)
      .toISOString()
      .slice(0, 10);
    await rejectedRep(
      'reach/expense/my-claim/lines',
      'POST',
      { category_id: cats.DAILY, spend_date: tomorrow, claimed_amount: 100 },
      400,
      /future/,
    );
    const noRate = await line({
      category_id: cats.KM,
      spend_date: away,
      km: 10,
      vehicle: 'OTHER',
      claimed_amount: 90,
    });
    expect(noRate.allowed).toBe(0);
    expect(noRate.reasons).toEqual(['NO_RATE']);

    // ---------- The receipt blocks, it does not zero ----------
    const phone = await line({
      category_id: cats.ACTUAL,
      spend_date: away,
      claimed_amount: 320,
    });
    expect(phone.reasons).toEqual(['RECEIPT_MISSING']);
    // The money is still there. A real expense is not hidden behind a missing piece of paper.
    expect(phone.allowed).toBe(320);

    let mine = await myClaim();
    expect(mine.priced.blocked).toBe(1);
    await rejectedRep(
      'reach/expense/my-claim/submit',
      'POST',
      { claim_id: mine.claim.id, version: mine.claim.version },
      409,
      /needs a receipt/,
    );

    // The line is corrected rather than argued with: below the limit, no receipt is asked for.
    const phoneLine = mine.priced.lines.find((l: any) => l.id === phone.id);
    await okRep(`reach/expense/lines/${phone.id}`, 'PATCH', {
      category_id: cats.ACTUAL,
      spend_date: away,
      claimed_amount: 180,
      version: phoneLine.version,
    });

    // A line typed by mistake comes off, and its record is kept.
    mine = await myClaim();
    const strayLine = mine.priced.lines.find((l: any) => l.id === noRate.id);
    await okRep(`reach/expense/lines/${noRate.id}/remove`, 'PATCH', {
      reason: 'Wrong vehicle',
      version: strayLine.version,
    });
    expect(sql(`SELECT deleted_reason FROM expense_lines WHERE id='${noRate.id}'`)).toBe(
      'Wrong vehicle',
    );

    mine = await myClaim();
    expect(mine.priced.blocked).toBe(0);
    // Asked for: 400 away + 400 on leave + 400 at home + 6000 lodging + 147 road + 180 phone.
    expect(mine.priced.claimed).toBe(7527);
    // Allowed: 400 away + 0 on leave (the register) + 250 at home (the plan) + 2500 lodging
    // (capped) + 147 road + 180 phone.
    expect(mine.priced.allowed).toBe(3477);
    expect(mine.priced.disallowed).toBe(4050);

    // ---------- The two desks ----------
    // This claim allows 3,477, which is under the 5,000 a company is given to start with, so
    // under the shipped default a manager's approval would be the end of it. The two-desk path
    // is what this section is about, so the threshold is set to nought first — which is also
    // the setting that says "both desks on everything, however small", and is therefore worth
    // walking end to end rather than only asserting in a unit test.
    const beforeDesks = (await ok('reach/expense/setup')).settings;
    await ok('reach/expense/settings', 'PUT', {
      expense_fortnightly: beforeDesks.expense_fortnightly,
      expense_window_days: beforeDesks.expense_window_days,
      expense_finance_above: 0,
      // Nought here too: this section is about what two desks do, and a claim approved as it
      // was sent would never reach either of them.
      expense_auto_approve_upto: 0,
      // No age limit while the rest of this file runs: several sections deliberately reach
      // months back to prove things about periods, and a window judging them would make those
      // sections fail for a reason they are not about. The window gets its own proof below.
      expense_line_age_days: 0,
      expense_duplicate_check: beforeDesks.expense_duplicate_check,
      version: beforeDesks.version,
    });

    await okRep('reach/expense/my-claim/submit', 'POST', {
      claim_id: mine.claim.id,
      version: mine.claim.version,
    });
    const claimId = mine.claim.id;
    let claim = await ok(`reach/expense/claims/${claimId}`);
    expect(claim.status).toBe('SUBMITTED');
    // A claim that has gone in cannot be added to.
    await rejectedRep(
      'reach/expense/my-claim/lines',
      'POST',
      { category_id: cats.DAILY, spend_date: away, claimed_amount: 10 },
      409,
      /already been sent in/,
    );

    // Finance cannot reach a claim a manager has not passed.
    const financeLogin = await signIn(financeEmail, 'Reach-Expense-2026!');
    financeContext = financeLogin.context;
    const asFinance = financeLogin.as;
    const early = await asFinance(`reach/expense/claims/${claimId}/decide`, 'POST', {
      stage: 'FINANCE',
      approve: true,
      version: claim.version,
    });
    expect(early.status()).toBe(409);
    expect((await early.json()).error.message).toMatch(/manager has to pass/);

    // The admin passes it as its manager.
    await ok(`reach/expense/claims/${claimId}/decide`, 'POST', {
      stage: 'MANAGER',
      approve: true,
      note: 'Seen',
      version: claim.version,
    });
    claim = await ok(`reach/expense/claims/${claimId}`);
    expect(claim.status).toBe('MANAGER_OK');

    // The third acceptance case: the same person cannot now approve it as finance.
    await rejected(
      `reach/expense/claims/${claimId}/decide`,
      'POST',
      { stage: 'FINANCE', approve: true, version: claim.version },
      409,
      /somebody else has to approve it/,
    );
    // The screen is told the same thing, so it never offers the button.
    expect(claim.stages.find((s: any) => s.stage === 'FINANCE').allowed).toBe(false);

    // Somebody else approves it, and sending it back needs a reason.
    const noReason = await asFinance(`reach/expense/claims/${claimId}/decide`, 'POST', {
      stage: 'FINANCE',
      approve: false,
      reason: '',
      version: claim.version,
    });
    expect(noReason.status()).toBe(400);
    const approved = await asFinance(`reach/expense/claims/${claimId}/decide`, 'POST', {
      stage: 'FINANCE',
      approve: true,
      note: 'Paid with October',
      version: claim.version,
    });
    expect(approved.ok(), JSON.stringify(await approved.json())).toBe(true);
    claim = await ok(`reach/expense/claims/${claimId}`);
    expect(claim.status).toBe('APPROVED');
    // The approved amount is read again from the policy and has not moved.
    expect(claim.priced.allowed).toBe(3477);

    // ---------- The register and the payout ----------
    const register = await ok(
      `reach/expense/register?from=${period.from}&to=${period.to}&rep=${repId}`,
    );
    expect(register.totals.claims).toBe(1);
    expect(register.rows[0].allowed).toBe(3477);

    const csvResponse = await call(`reach/expense/payout.csv?from=${period.from}&to=${period.to}`);
    expect(csvResponse.headers()['x-content-type-options']).toBe('nosniff');

    // ---------- A small claim is finished by its manager ----------
    // Finance is a second signature, and the handover asks for it on an amount rather than on
    // every amount. Two desks on a 180-rupee auto fare is not control, it is a queue — and on a
    // company whose finance desk has nobody in it, it is a dead end: the claim clears the
    // manager and then waits for a person who does not exist. Proven here end to end, because
    // the rule living in the engine is not the same as the route reading the setting.
    const setup = (await ok('reach/expense/setup')).settings;
    await ok('reach/expense/settings', 'PUT', {
      expense_fortnightly: setup.expense_fortnightly,
      // No deadline, so the period before this one can still be sent in whatever day of the
      // month this runs on. On the 31st the previous fortnight closed 16 days ago, and the
      // 15-day default would refuse it — the kind of date fragility this file has been bitten
      // by before.
      expense_window_days: 0,
      expense_finance_above: 5000,
      expense_auto_approve_upto: 0,
      expense_line_age_days: 0,
      expense_duplicate_check: setup.expense_duplicate_check,
      version: setup.version,
    });

    // The day before this period began: in the fortnight before, and certainly in the past.
    const earlier = day(-1);
    const small = await okRep('reach/expense/my-claim?date=' + earlier);
    expect(small.period.to).toBe(earlier);
    await okRep('reach/expense/my-claim/lines', 'POST', {
      category_id: cats.ACTUAL,
      spend_date: earlier,
      claimed_amount: 180,
      note: 'Auto to the depot',
    });

    // ---------- Half a day's work earns half a day's allowance ----------
    // AS-R33. The build paid the full daily allowance on a half day: the register knew the day
    // was half — payroll has always counted it as 0.5 of a paid day — but this module only asked
    // whether the rep was at work at all, and a day that is half present is not absent.
    //
    // Half-day leave is the shortest honest way to make the register say HALF_DAY: RCH-2 settles
    // it from the leave itself, with no shift timing involved. The rep was at work for the other
    // half of the day, so the day is neither a full allowance nor nothing.
    sql(
      `INSERT INTO leave_requests(id,tenant_id,rep_id,leave_type_id,from_date,to_date,half_day,
                                  reason,status,decided_at)
       VALUES('${randomUUID()}','${tenantId}','${repId}','${leaveType}','${earlier}','${earlier}',
              true,'Half day for the bank','APPROVED',now())`,
    );
    const halfDay = await okRep('reach/expense/my-claim/lines', 'POST', {
      category_id: cats.DAILY,
      spend_date: earlier,
      claimed_amount: 250,
      // No plan day here, so the town is the one the rep typed — and it is headquarters.
      town: 'Rohtak',
    });
    // 40% of the headquarters rate of 250, which is this policy version's own share and not the
    // 50% default: proof the number travelled from the version that governed the date.
    expect(halfDay.allowed).toBe(100);
    // And it says HALF_DAY, not NOT_AT_WORK. The two are different things and an approver
    // reading the line has to be able to tell a half day from an absence.
    expect(halfDay.reasons).toEqual(['HALF_DAY']);

    const smallClaim = await okRep('reach/expense/my-claim?date=' + earlier);
    expect(smallClaim.priced.allowed).toBe(280);
    const halfLine = smallClaim.priced.lines.find((l: any) => l.category_id === cats.DAILY);
    expect(halfLine.day_status).toBe('HALF_DAY');
    // The rate shown is still the day's full rate, with the units saying why the money is not
    // that. A halved rate would leave the rep arguing with a number the policy does not contain.
    expect(halfLine.rate).toBe(250);
    expect(halfLine.units).toBe(0.4);
    expect(halfLine.allowed).toBe(100);
    await okRep('reach/expense/my-claim/submit', 'POST', {
      claim_id: smallClaim.claim.id,
      version: smallClaim.claim.version,
    });

    const smallId = smallClaim.claim.id;
    let settled = await ok(`reach/expense/claims/${smallId}`);
    expect(settled.status).toBe('SUBMITTED');
    const passed = await ok(`reach/expense/claims/${smallId}/decide`, 'POST', {
      stage: 'MANAGER',
      approve: true,
      version: settled.version,
    });
    // The manager is told the claim is done, not that it has been handed on.
    expect(passed.message).toMatch(/approved/i);
    expect(passed.message).not.toMatch(/finance/i);

    settled = await ok(`reach/expense/claims/${smallId}`);
    expect(settled.status).toBe('APPROVED');
    // Nobody signed for it at the finance desk, because nobody was asked to.
    expect(settled.finance_by ?? null).toBe(null);
    // And finance cannot now add a signature to a claim that is already finished.
    await rejected(
      `reach/expense/claims/${smallId}/decide`,
      'POST',
      { stage: 'FINANCE', approve: true, version: settled.version },
      409,
      /not waiting for a decision/,
    );

    // The threshold is read against what the policy allows, not what was asked for. A line that
    // claims well over the limit but is capped under it is still a small claim. 280 is the auto
    // fare plus the half day — the half-day share survives approval and is read again from the
    // frozen version, which is the whole reason the amount can be calculated rather than stored.
    expect(settled.priced.allowed).toBe(280);
    expect(settled.priced.lines.find((l: any) => l.day_status === 'HALF_DAY').allowed).toBe(100);
    expect(csvResponse.headers()['content-disposition']).toMatch(/attachment/);
    const csv = await csvResponse.text();
    expect(csv.split('\r\n')[0].split(',')).toEqual(
      expect.arrayContaining(['rep', 'period_from', 'claimed', 'allowed', 'manager', 'finance']),
    );
    expect(csv).toContain(p + 'R');
    expect(csv).toContain('3477');

    // ---------- A monthly cap is one allowance, not one per fortnight ----------
    // AS-R35: the phone is capped at 500 **a month**, shared across both fortnights. Claims run
    // by fortnight and the cap was applied across one claim, so the same 500 was granted twice
    // and the company paid 1,000. Neither claim looked wrong on its own, and no screen added the
    // two together — which is why this is proved across two claims rather than inside one.
    //
    // A whole month in the past, so both of its fortnights are behind us whatever day the suite
    // runs on. The 5th and the 20th fall either side of the fortnight line by definition.
    //
    // **Two** months back, not one, and that is not caution for its own sake. The small claim
    // above sits on `day(-1)`, the day before this period began. On the first half of a month
    // that day is the last day of the month before — so one month back would land this section's
    // second fortnight on the claim that section already submitted and had approved, and adding
    // a line to it would rightly be refused. It would have passed on the 16th and failed on the
    // 7th, which is the date fragility this file has been bitten by twice already. Two months
    // back cannot collide with anything here: no other date in this spec reaches further back
    // than the day before the current period.
    const monthStart = (iso: string) => Date.parse(iso.slice(0, 8) + '01T00:00:00Z');
    const lastMonth = new Date(monthStart(period.from) - 86400000).toISOString().slice(0, 10);
    const pastMonth = new Date(monthStart(lastMonth) - 86400000).toISOString().slice(0, 7);
    const firstHalf = `${pastMonth}-05`;
    const secondHalf = `${pastMonth}-20`;

    // `my-claim` reports the period whether or not a claim exists yet — the claim itself is
    // created by the first line, so `claim` is null until then. The line's own answer carries the
    // claim it landed in, which is what the two fortnights are told apart by below.
    const firstPeriod = await okRep('reach/expense/my-claim?date=' + firstHalf);
    expect(firstPeriod.period.from).toBe(`${pastMonth}-01`);
    expect(firstPeriod.claim).toBeNull();
    const monthEarly = await okRep('reach/expense/my-claim/lines', 'POST', {
      category_id: monthlyCategory,
      spend_date: firstHalf,
      claimed_amount: 400,
    });
    expect(monthEarly.allowed).toBe(400);
    // Nothing was taken off. These two months back have no attendance behind them, so every
    // line here now also carries the not-worked flag — which is correct and is proved on its
    // own below. This section is about the cap, so it reads the reasons that moved the money.
    expect(took(monthEarly)).toEqual([]);

    const secondPeriod = await okRep('reach/expense/my-claim?date=' + secondHalf);
    expect(secondPeriod.period.from).toBe(`${pastMonth}-16`);
    const monthLate = await okRep('reach/expense/my-claim/lines', 'POST', {
      category_id: monthlyCategory,
      spend_date: secondHalf,
      claimed_amount: 300,
    });
    // Genuinely two claims. Were these one claim the old per-claim rule would have caught the
    // overspend by itself and the rest of this section would prove nothing.
    expect(monthLate.claim.id).not.toBe(monthEarly.claim.id);
    // 100 of the month's 500 is left, and the line says which period ran out.
    expect(monthLate.allowed).toBe(100);
    expect(took(monthLate)).toEqual(['MONTH_CAPPED']);
    // And the flag really is there, on a line the cap also bit: the two are independent.
    expect(monthLate.reasons).toContain('NOT_WORKED_DAY');

    // Reading the second fortnight does not change the first. Two claims writing the same number
    // is how whichever one you opened last would win.
    expect((await okRep('reach/expense/my-claim?date=' + firstHalf)).priced.allowed).toBe(400);

    // And a cap scoped to the claim still means the claim. The phone bill is capped 500 a claim
    // on this version, so each fortnight may have 400 of it and the month comes to 800 — which
    // is exactly what every version saved before the scope existed promised, and a frozen
    // version is not allowed to change its mind.
    for (const [date, note] of [
      [firstHalf, 'Phone, first half'],
      [secondHalf, 'Phone, second half'],
    ]) {
      const phone = await okRep('reach/expense/my-claim/lines', 'POST', {
        category_id: cats.ACTUAL,
        spend_date: date,
        claimed_amount: 400,
        note,
      });
      expect(phone.allowed, `phone on ${date}`).toBe(400);
    }

    // ---------- RCH-6 depth: flags, the daily cap, the window, and a claim nobody signs ----------
    // Three months back, so neither period here can collide with the current claim, the small
    // claim on the day before it, or the two fortnights the monthly cap uses two months back.
    const olderMonth = new Date(monthStart(`${pastMonth}-01`) - 86400000).toISOString().slice(0, 7);
    // A day with no attendance at all, and a day the register says was worked. Different
    // fortnights, so they are different claims and the clean one stays clean.
    const flagDay = `${olderMonth}-10`;
    const cleanDay = `${olderMonth}-20`;
    sql(
      `INSERT INTO attendance_days(id,tenant_id,rep_id,work_date,work_type_id,started_at,ended_at)
       VALUES('${randomUUID()}','${tenantId}','${repId}','${cleanDay}','${workType}',
              ('${cleanDay}'::date + time '09:30') AT TIME ZONE 'Asia/Kolkata',
              ('${cleanDay}'::date + time '18:00') AT TIME ZONE 'Asia/Kolkata')`,
    );

    // AS-R31. 150 km a day on this version. Split across two lines the per-line cap never fires
    // and the fortnight's own limit is nowhere near, which is exactly how 180 km got paid.
    const firstRide = await okRep('reach/expense/my-claim/lines', 'POST', {
      category_id: cats.KM,
      spend_date: flagDay,
      vehicle: 'BIKE',
      km: 100,
      claimed_amount: 350,
    });
    const secondRide = await okRep('reach/expense/my-claim/lines', 'POST', {
      category_id: cats.KM,
      spend_date: flagDay,
      vehicle: 'BIKE',
      km: 80,
      claimed_amount: 280,
    });
    const flagClaim = await okRep('reach/expense/my-claim?date=' + flagDay);
    const rides = flagClaim.priced.lines
      .filter((l: any) => l.category_id === cats.KM)
      .sort((a: any, b: any) => Number(b.units) - Number(a.units));
    expect(rides.map((l: any) => l.allowed)).toEqual([350, 175]);
    // Only the second one lost anything, and it says which rule took it.
    expect(rides[0].reasons).not.toContain('DAY_CAPPED');
    expect(rides[1].reasons).toContain('DAY_CAPPED');
    // Travel on a day the register says was not worked is flagged and **paid**. The fuel was
    // really bought; whether the company wants to pay for it is a person's call, not a rule's.
    for (const ride of rides) expect(ride.reasons).toContain('NOT_WORKED_DAY');
    // What the rep was told as each line was saved. The first ride had the whole day to itself,
    // so it was allowed the lot; the second was told its 280 had become 175 before the rep left
    // the screen, which is the point of pricing the claim on every add rather than the line alone.
    expect(firstRide.allowed).toBe(350);
    expect(secondRide.allowed).toBe(175);
    expect(secondRide.reasons).toContain('DAY_CAPPED');

    // AR-EXP2. The same category, the same day and the same amount, twice. Both copies are
    // marked, because an approver has to see the pair to judge it, and neither loses a rupee.
    for (const note of ['Parking, morning', 'Parking, again'])
      await okRep('reach/expense/my-claim/lines', 'POST', {
        category_id: cats.ACTUAL,
        spend_date: flagDay,
        claimed_amount: 120,
        note,
      });
    const withDupes = await okRep('reach/expense/my-claim?date=' + flagDay);
    const parking = withDupes.priced.lines.filter((l: any) => l.category_id === cats.ACTUAL);
    expect(parking).toHaveLength(2);
    expect(parking.every((l: any) => l.reasons.includes('POSSIBLE_DUPLICATE'))).toBe(true);
    expect(parking.map((l: any) => l.allowed)).toEqual([120, 120]);
    // 350 + 175 + 120 + 120. The flags cost nothing; only the daily cap did.
    expect(withDupes.priced.allowed).toBe(765);
    expect(withDupes.priced.flagged).toBe(4);

    // AS-R37, the claim window, which is a different question from the deadline for sending a
    // claim in. These lines are three months old, so a thirty-day window zeroes every one of
    // them — and putting the window back brings the amounts back, because nothing was stored.
    const windowSetup = (await ok('reach/expense/setup')).settings;
    const setAge = async (days: number, upto: number) =>
      ok('reach/expense/settings', 'PUT', {
        expense_fortnightly: windowSetup.expense_fortnightly,
        expense_window_days: 0,
        expense_finance_above: 5000,
        expense_auto_approve_upto: upto,
        expense_line_age_days: days,
        expense_duplicate_check: windowSetup.expense_duplicate_check,
        version: (await ok('reach/expense/setup')).settings.version,
      });
    await setAge(30, 0);
    const tooOld = await okRep('reach/expense/my-claim?date=' + flagDay);
    expect(tooOld.priced.allowed).toBe(0);
    expect(tooOld.priced.lines.every((l: any) => l.reasons.includes('TOO_OLD'))).toBe(true);
    await setAge(0, 100000);
    expect((await okRep('reach/expense/my-claim?date=' + flagDay)).priced.allowed).toBe(765);

    // AS-R38. The limit is now far above both claims, so the amount cannot be what tells them
    // apart — only the flags can. A flag exists so that a person looks at it, and that is the
    // one thing an automatic approval must never skip.
    const flagged = await okRep('reach/expense/my-claim?date=' + flagDay);
    const flagSubmit = await okRep('reach/expense/my-claim/submit', 'POST', {
      claim_id: flagged.claim.id,
      version: flagged.claim.version,
    });
    expect(flagSubmit.auto ?? false).toBe(false);
    expect((await ok(`reach/expense/claims/${flagged.claim.id}`)).status).toBe('SUBMITTED');

    // The same company, the same limit, a clean claim: approved as it is sent, and it reaches
    // no desk at all.
    await okRep('reach/expense/my-claim/lines', 'POST', {
      category_id: cats.KM,
      spend_date: cleanDay,
      vehicle: 'BIKE',
      km: 20,
      claimed_amount: 70,
    });
    const cleanClaim = await okRep('reach/expense/my-claim?date=' + cleanDay);
    expect(cleanClaim.priced.flagged).toBe(0);
    expect(cleanClaim.priced.allowed).toBe(70);
    const autoSent = await okRep('reach/expense/my-claim/submit', 'POST', {
      claim_id: cleanClaim.claim.id,
      version: cleanClaim.claim.version,
    });
    expect(autoSent.auto).toBe(true);
    expect(autoSent.message).toMatch(/approved as it was sent/);
    const autoClaim = await ok(`reach/expense/claims/${cleanClaim.claim.id}`);
    expect(autoClaim.status).toBe('APPROVED');
    // Nobody signed it, and that is the record: an automatic approval is findable afterwards
    // precisely because no person's name is against it. The moment is still there — that is what
    // makes it a decision at all, and the table's own check now says so in those words.
    expect(autoClaim.manager_by ?? null).toBe(null);
    expect(autoClaim.manager_at).toBeTruthy();
    expect(autoClaim.finance_by ?? null).toBe(null);
    expect(autoClaim.manager_note).toMatch(/Approved automatically/);
    await setAge(0, 0);

    // ---------- Boundaries ----------
    // A rep reads their own claims and nobody else's.
    await rejectedRep(
      `reach/expense/claims?from=${period.from}&to=${period.to}&rep=${randomUUID()}`,
      'GET',
      undefined,
      403,
      /only read your own claims/,
    );
    const own = await okRep(`reach/expense/claims?from=${period.from}&to=${period.to}`);
    expect(own.items.every((c: any) => c.rep === p + 'R')).toBe(true);
    expect(own.canPass).toBe(false);
    expect(own.canApprove).toBe(false);
    // Nor may a rep decide anything, nor read the register, nor touch the policy.
    await rejectedRep(
      `reach/expense/claims/${claimId}/decide`,
      'POST',
      { stage: 'MANAGER', approve: true, version: claim.version },
      403,
      /permission|not allowed|forbidden/i,
    );
    expect(
      (await asRep(`reach/expense/register?from=${period.from}&to=${period.to}`)).status(),
    ).toBe(403);
    expect((await asRep('reach/expense/setup')).status()).toBe(403);
    expect((await asRep('masters/expense_categories')).status()).toBe(403);
    // Unknown fields are refused outright rather than dropped.
    await rejectedRep(
      'reach/expense/my-claim/lines',
      'POST',
      { category_id: cats.DAILY, spend_date: away, claimed_amount: 10, rep_id: repId },
      400,
      /Unsupported field/,
    );
    // A window wider than a year is refused rather than served slowly.
    await rejected(
      `reach/expense/claims?from=2020-01-01&to=${today}`,
      'GET',
      undefined,
      400,
      /at most 366 days/,
    );

    // ---------- The screens ----------
    await page.getByRole('button', { name: 'Reach', exact: true }).click();
    await openScreen(page, 'Expense policy');
    await expect(page.getByRole('heading', { name: 'Expense policy' })).toBeVisible();
    // Exact: the row's own cell, not the actions cell whose button is labelled "Open policy …".
    await expect(page.getByRole('cell', { name: p + 'P1', exact: true })).toBeVisible();
    await expect(page.getByText('In force · frozen')).toBeVisible();

    await openScreen(page, 'Expense register');
    await expect(page.getByRole('heading', { name: 'Expense register' })).toBeVisible();
    await page.getByLabel('From', { exact: true }).fill(period.from);
    await page.getByLabel('To', { exact: true }).fill(period.to);
    await expect(page.getByRole('cell', { name: new RegExp(p + 'R') }).first()).toBeVisible();

    await openScreen(page, 'Expense claims');
    await expect(page.getByRole('heading', { name: 'Expense claims' })).toBeVisible();

    // The rep's own screen, in the rep's own session.
    await repLogin.session.getByRole('button', { name: 'Reach', exact: true }).click();
    await openScreen(repLogin.session, 'My expenses');
    await expect(repLogin.session.getByRole('heading', { name: 'My expenses' })).toBeVisible();
    await expect(repLogin.session.getByText('Policy allows')).toBeVisible();
    // The register and the claims queue are not this rep's to see, so they are not in the menu.
    await expect(repLogin.session.getByRole('button', { name: 'Expense register' })).toHaveCount(0);
    await expect(repLogin.session.getByRole('button', { name: 'Expense claims' })).toHaveCount(0);

    // ---------- One company sees nothing of another ----------
    sql(
      `INSERT INTO tenants(id,name,code) VALUES('${otherCompany}','RCH6 isolation ${suffix}','RC6${suffix}')`,
    );
    for (const table of [
      'expense_categories',
      'expense_policies',
      'expense_policy_rates',
      'expense_claims',
      'expense_lines',
    ]) {
      expect(
        sql(`SELECT relrowsecurity FROM pg_class WHERE relname='${table}'`),
        `${table} is not row-level scoped`,
      ).toBe('t');
      expect(
        sql(
          `SELECT count(*) FROM information_schema.role_table_grants
           WHERE grantee='rare_app' AND table_name='${table}' AND privilege_type='DELETE'`,
        ),
        `${table} grants DELETE to the application role`,
      ).toBe('0');
      expect(sql(`SELECT count(*) FROM ${table} WHERE tenant_id='${otherCompany}'`)).toBe('0');
    }
    // The table itself refuses one person at both desks, whatever the controller does.
    expect(
      sql(`SELECT count(*) FROM pg_constraint WHERE conrelid='expense_claims'::regclass
           AND contype='c' AND pg_get_constraintdef(oid) LIKE '%manager_by <> finance_by%'`),
    ).toBe('1');
    // And two versions cannot begin on the same day.
    expect(
      sql(`SELECT indisunique FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid
           WHERE c.relname='expense_policies_from_idx'`),
    ).toBe('t');
  } finally {
    const tidy = (what: string, run: () => void) => {
      try {
        run();
      } catch (e: any) {
        console.warn(`cleanup (${what}) did not finish: ${e.message}`);
      }
    };
    await repContext?.close().catch(() => {});
    await financeContext?.close().catch(() => {});
    if (settingsBefore && settingsBefore.version === 0)
      tidy('drop settings row', () =>
        sql(`DELETE FROM reach_settings WHERE tenant_id='${tenantId}'`),
      );
    for (const identity of [repIdentity, financeIdentity])
      if (identity)
        await request
          .delete(env.AUTH_URL + '/admin/realms/rare-os/users/' + identity, { headers: kcHeaders })
          .catch(() => {});
    tidy('unlink rep', () =>
      sql(`UPDATE field_reps SET user_id=NULL WHERE user_id='${repUserId}'`),
    );
    tidy('remove logins', () =>
      sql(`DELETE FROM user_sites WHERE user_id IN ('${repUserId}','${financeUserId}');
           DELETE FROM app_users WHERE id IN ('${repUserId}','${financeUserId}');`),
    );
    for (const role of [repRole, financeRole])
      if (role)
        tidy('remove role', () =>
          sql(
            `DELETE FROM role_permissions WHERE role_id='${role}'; DELETE FROM roles WHERE id='${role}';`,
          ),
        );
    const reps = `SELECT id FROM field_reps WHERE tenant_id='${tenantId}' AND code LIKE '${p}%'`;
    tidy('remove the claims', () =>
      sql(`DELETE FROM expense_lines WHERE claim_id IN (SELECT id FROM expense_claims WHERE rep_id IN (${reps}));
           DELETE FROM expense_claims WHERE rep_id IN (${reps});`),
    );
    tidy('remove the policy', () =>
      sql(`DELETE FROM expense_policy_rates WHERE tenant_id='${tenantId}' AND policy_id IN (SELECT id FROM expense_policies WHERE tenant_id='${tenantId}' AND code LIKE '${p}%');
           DELETE FROM expense_policies WHERE tenant_id='${tenantId}' AND code LIKE '${p}%';
           DELETE FROM expense_categories WHERE tenant_id='${tenantId}' AND code LIKE '${p}%';`),
    );
    tidy('remove the days behind it', () =>
      sql(`DELETE FROM attendance_days WHERE rep_id IN (${reps});
           DELETE FROM leave_requests WHERE rep_id IN (${reps});
           DELETE FROM tour_plan_days WHERE plan_id IN (SELECT id FROM tour_plans WHERE rep_id IN (${reps}));
           DELETE FROM tour_plans WHERE rep_id IN (${reps});`),
    );
    tidy('remove field masters', () =>
      sql(`DELETE FROM beats WHERE tenant_id='${tenantId}' AND code LIKE '${p}%';
           DELETE FROM field_reps WHERE tenant_id='${tenantId}' AND code LIKE '${p}%';
           DELETE FROM leave_types WHERE tenant_id='${tenantId}' AND code LIKE '${p}%';
           DELETE FROM work_types WHERE tenant_id='${tenantId}' AND code LIKE '${p}%';
           DELETE FROM rep_grades WHERE tenant_id='${tenantId}' AND code LIKE '${p}%';
           DELETE FROM territories WHERE tenant_id='${tenantId}' AND code LIKE '${p}%';`),
    );
    tidy('remove other company', () =>
      sql(
        `DELETE FROM shopfloor_reasons WHERE tenant_id='${otherCompany}'; DELETE FROM tenants WHERE id='${otherCompany}'`,
      ),
    );
  }
});
