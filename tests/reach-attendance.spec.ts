// RCH-2 Attendance and Leave. Its own acceptance is: a rep who punches at 09:45 reads as Late,
// one who ends at 13:00 reads as Half day, and on an approved leave day the punch is not asked
// about at all. Around that: the day board, leave and its balance, corrections, the payroll
// export, and the boundaries — a rep marks their own day and nobody else's, and what one company
// may see of another.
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

// A Wednesday, well in the past, so "today" can never drift onto it while the suite runs.
const WED = '2026-03-18';
const MON = '2026-03-16';
const SUN = '2026-03-15';

test('RCH-2 attendance and leave: the register, the day board, corrections and boundaries', async ({
  page,
  browser,
  request,
}) => {
  test.setTimeout(600000);
  const suffix = Date.now().toString().slice(-6),
    p = 'A' + suffix,
    repUserId = randomUUID(),
    repEmail = `fieldrep.${suffix}@example.test`,
    otherCompany = randomUUID();
  let repRole = '',
    headRole = '',
    tenantId = '',
    repIdentity = '',
    repContext: any,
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

  const call = (
    path: string,
    method = 'GET',
    data?: unknown,
    headers: Record<string, string> = {},
  ) =>
    withRateLimitRetry(() =>
      page.request.fetch('/api/' + path, {
        method,
        headers: { Origin: env.APP_URL, 'X-CSRF-Token': me.csrfToken, ...headers },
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

  try {
    settingsBefore = (await ok('reach/settings')).settings;
    // Kept for cleanup: `sql` runs as the owner and ignores row-level security, so anything it
    // deletes has to name the company itself or it would reach into every other one.
    tenantId = me.user.tenant_id;
    expect(tenantId, 'the signed-in company is needed to clean up safely').toMatch(
      /^[0-9a-f-]{36}$/,
    );

    // ---------- The ground a register stands on ----------
    const territory = (
      await ok('masters/territories', 'POST', { code: p + 'T', name: 'Dry territory' })
    ).id;
    const grade = (
      await ok('masters/rep_grades', 'POST', { code: p + 'G', name: 'Officer', rank: 1 })
    ).id;
    // 09:30 start, ten minutes of grace, half a day under four hours, nothing under an hour.
    await ok('masters/shifts', 'POST', {
      code: p + 'S',
      name: 'General shift',
      starts_at: '09:30',
      ends_at: '18:00',
      grace_minutes: 10,
      half_day_minutes: 240,
      min_minutes: 60,
      week_off: 'SUN',
    });
    await ok('masters/work_types', 'POST', {
      code: p + 'W',
      name: 'Field working',
      needs_location: true,
      counts_present: true,
    });
    // An office day needs no location, which is what lets this test punch without a device fix.
    await ok('masters/work_types', 'POST', {
      code: p + 'O',
      name: 'Office day',
      needs_location: false,
      counts_present: true,
    });
    await ok('masters/leave_types', 'POST', {
      code: p + 'CL',
      name: 'Casual leave',
      paid: true,
      annual_quota: '12',
    });

    // The rep, and the login that is them. A login is always created holding a role, so the
    // rep's own role — the right to mark a day and nothing more — is made first.
    repRole = (
      await ok('roles', 'POST', {
        name: 'Field rep ' + suffix,
        permissions: ['dashboard.read', 'reach.attend'],
      })
    ).id;
    await ok('users', 'POST', {
      requestId: repUserId,
      name: 'Field Rep',
      email: repEmail,
      roleId: repRole,
    });
    const rep = (
      await ok('masters/field_reps', 'POST', {
        code: p + 'R',
        name: 'Kiran Field',
        grade: p + 'G',
        territory: p + 'T',
        user: repEmail,
        shift: p + 'S',
      })
    ).id;

    // Applying for leave and asking for a correction are a rep's own acts, so the rep's session
    // is opened before the register work that depends on them.
    headRole = (
      await ok('roles', 'POST', {
        name: 'Field head ' + suffix,
        permissions: ['dashboard.read', 'reach.read', 'reach.attend', 'reach.leave'],
      })
    ).id;
    repIdentity = sql(`SELECT identity_id FROM app_users WHERE id='${repUserId}'`);
    expect(
      (
        await request.put(
          env.AUTH_URL + '/admin/realms/rare-os/users/' + repIdentity + '/reset-password',
          {
            headers: kcHeaders,
            data: { type: 'password', value: 'Reach-Rep-2026!', temporary: false },
          },
        )
      ).ok(),
    ).toBe(true);
    expect(
      (
        await request.put(env.AUTH_URL + '/admin/realms/rare-os/users/' + repIdentity, {
          headers: kcHeaders,
          data: { emailVerified: true, requiredActions: [] },
        })
      ).ok(),
    ).toBe(true);

    repContext = await browser.newContext();
    const repPage = await repContext.newPage();
    await repPage.goto('/');
    await repPage.getByRole('link', { name: /sign in securely/i }).click();
    await repPage.locator('#username').fill(repEmail);
    await repPage.locator('#password').fill('Reach-Rep-2026!');
    await repPage.locator('#kc-login').click();
    await completeTestMfa(repPage, repEmail);
    await expect(repPage.locator('.main > header')).toBeVisible();
    const repMe = await (await repPage.request.get('/api/me')).json();
    const asRep = (path: string, method = 'GET', data?: unknown) =>
      withRateLimitRetry(() =>
        repPage.request.fetch('/api/' + path, {
          method,
          headers: { Origin: env.APP_URL, 'X-CSRF-Token': repMe.csrfToken },
          data,
        }),
      );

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

    // ---------- The milestone's own acceptance ----------
    // Punches are written straight to the table so the clock can be exact; everything that reads
    // them goes through the API.
    const punch = (date: string, start: string, end: string | null) =>
      sql(
        `INSERT INTO attendance_days(id,tenant_id,rep_id,work_date,work_type_id,started_at,ended_at)
         SELECT gen_random_uuid(), r.tenant_id, r.id, '${date}',
                (SELECT id FROM work_types WHERE code='${p}O'),
                '${date} ${start}+05:30'::timestamptz,
                ${end ? `'${date} ${end}+05:30'::timestamptz` : 'NULL'}
         FROM field_reps r WHERE r.id='${rep}'`,
      );

    punch(WED, '09:45', '13:00');
    let register = await ok(`reach/attendance/register?from=${WED}&to=${WED}&rep=${rep}`);
    expect(register.rows[0].status).toBe('HALF_DAY');
    expect(register.rows[0].workedMinutes).toBe(195);
    // The shortfall decides the day, but the arrival is still reported.
    expect(register.rows[0].late).toBe(true);
    expect(register.paidDays).toBe(0.5);

    sql(`UPDATE attendance_days SET ended_at='${WED} 18:00+05:30'::timestamptz
         WHERE rep_id='${rep}' AND work_date='${WED}'`);
    register = await ok(`reach/attendance/register?from=${WED}&to=${WED}&rep=${rep}`);
    expect(register.rows[0].status).toBe('LATE');
    expect(register.paidDays).toBe(1);

    // ---------- Leave settles the day ----------
    const leaveTypeId = sql(`SELECT id FROM leave_types WHERE code='${p}CL'`);
    const leave = await okRep('reach/attendance/leave', 'POST', {
      leave_type_id: leaveTypeId,
      from_date: WED,
      to_date: WED,
      half_day: false,
      reason: 'Family',
    });
    // Asking twice for the same days is refused, whoever asks.
    await rejectedRep(
      'reach/attendance/leave',
      'POST',
      { leave_type_id: leaveTypeId, from_date: WED, to_date: WED, reason: 'again' },
      409,
      /already have leave/i,
    );

    register = await ok(`reach/attendance/register?from=${WED}&to=${WED}&rep=${rep}`);
    expect(register.rows[0].status, 'a request that is only pending changes nothing').toBe('LATE');

    await ok(`reach/attendance/leave/${leave.id}/decide`, 'POST', {
      status: 'APPROVED',
      reason: '',
      version: 1,
    });
    register = await ok(`reach/attendance/register?from=${WED}&to=${WED}&rep=${rep}`);
    expect(register.rows[0].status, 'approved leave settles the day, punch or no punch').toBe(
      'LEAVE',
    );
    expect(register.paidDays).toBe(1);

    // Refusing needs a reason; approving does not.
    await rejected(
      `reach/attendance/leave/${leave.id}/decide`,
      'POST',
      { status: 'REJECTED', reason: '', version: 2 },
      400,
      /reason/i,
    );
    // And a decision cannot be taken twice.
    await rejected(
      `reach/attendance/leave/${leave.id}/decide`,
      'POST',
      { status: 'APPROVED', reason: '', version: 2 },
      409,
      /already decided|changed elsewhere/i,
    );

    // ---------- Holidays and week-offs ----------
    await ok('masters/holidays', 'POST', {
      holiday_date: WED,
      name: 'Dry Run Day',
      holiday_type: 'NATIONAL',
    });
    // Two rules meet on this one date, and they have to be separated to be proved. WED carries
    // approved leave AND a closed punch, so the punch is lifted out for a moment: with nobody
    // at work, a holiday outranks the leave, and the rep does not spend a day on a day the
    // company gave them.
    const wedPunch = sql(
      `SELECT started_at||'|'||ended_at FROM attendance_days
       WHERE rep_id='${rep}' AND work_date='${WED}'`,
    );
    sql(`DELETE FROM attendance_days WHERE rep_id='${rep}' AND work_date='${WED}'`);
    register = await ok(`reach/attendance/register?from=${WED}&to=${WED}&rep=${rep}`);
    expect(register.rows[0].status, 'a holiday outranks approved leave').toBe('HOLIDAY');

    // Put it back, and the day is none of those three things. Somebody worked a holiday they
    // had already been given off: it is paid like the worked day it was, and a day is owed
    // back. Read as HOLIDAY — which is what this build did — both of those disappear.
    sql(
      `INSERT INTO attendance_days(id,tenant_id,rep_id,work_date,work_type_id,started_at,ended_at)
       SELECT gen_random_uuid(), r.tenant_id, r.id, '${WED}',
              (SELECT id FROM work_types WHERE code='${p}O'),
              split_part('${wedPunch}','|',1)::timestamptz,
              split_part('${wedPunch}','|',2)::timestamptz
       FROM field_reps r WHERE r.id='${rep}'`,
    );
    register = await ok(`reach/attendance/register?from=${WED}&to=${WED}&rep=${rep}`);
    expect(register.rows[0].status, 'a holiday that was worked is not a holiday taken').toBe(
      'WORKED_OFF_DAY',
    );
    expect(register.paidDays).toBe(1);

    register = await ok(`reach/attendance/register?from=${SUN}&to=${SUN}&rep=${rep}`);
    expect(register.rows[0].status, 'Sunday is a week off, not an absence').toBe('WEEK_OFF');

    // ---------- A day that was started and never ended ----------
    punch(MON, '09:00', null);
    register = await ok(`reach/attendance/register?from=${MON}&to=${MON}&rep=${rep}`);
    expect(register.rows[0].status).toBe('OPEN');
    expect(register.open).toEqual([MON]);

    // ---------- Corrections ----------
    const fix = await okRep('reach/attendance/corrections', 'POST', {
      work_date: MON,
      start_time: '09:00',
      end_time: '18:00',
      reason: 'Phone battery died',
    });
    await rejectedRep(
      'reach/attendance/corrections',
      'POST',
      { work_date: MON, start_time: '10:00', reason: 'again' },
      409,
      /already waiting/i,
    );
    // A day that has not happened cannot be corrected.
    await rejectedRep(
      'reach/attendance/corrections',
      'POST',
      { work_date: '2099-01-01', start_time: '09:00', reason: 'time travel' },
      400,
      /future/i,
    );
    const queued = await ok('reach/attendance/corrections?status=PENDING');
    const mine = queued.items.find((c: any) => c.id === fix.id);
    expect([mine.previous_start, mine.requested_start, mine.requested_end]).toEqual([
      '09:00',
      '09:00',
      '18:00',
    ]);

    await ok(`reach/attendance/corrections/${fix.id}/decide`, 'POST', {
      status: 'APPROVED',
      reason: '',
    });
    register = await ok(`reach/attendance/register?from=${MON}&to=${MON}&rep=${rep}`);
    expect(register.rows[0].status, 'the corrected day now settles').toBe('PRESENT');
    expect(register.rows[0].workedMinutes).toBe(540);

    // ---------- The day board ----------
    const board = await ok(`reach/attendance/board?date=${WED}`);
    const onBoard = board.rows.find((r: any) => r.code === p + 'R');
    expect(onBoard.status).toBe('WORKED_OFF_DAY');
    expect(onBoard.remind, 'nobody is chased on a day they worked').toBe(false);

    // ---------- Payroll ----------
    const csv = await call(`reach/attendance/payroll.csv?from=${MON}&to=${WED}`);
    expect(csv.headers()['content-type']).toMatch(/text\/csv/);
    expect(csv.headers()['x-content-type-options']).toBe('nosniff');
    expect(csv.headers()['content-disposition']).toMatch(/attachment/);
    const lines = (await csv.text()).trim().split('\r\n');
    expect(lines[0]).toBe(
      'code,name,days,present,late,half_day,leave,absent,week_off,holiday,open,not_on_roster,to_come,worked_off_day,paid_days',
    );
    const row = lines.find((l) => l.startsWith(p + 'R'));
    // Mon present, Tue absent, Wed a holiday that was worked: the same three days the register
    // showed. This rep has no joining date on file, so none of the three is off the roster, and
    // all three are behind us, so none is still to come either. Two paid days, not one — the
    // holiday the rep worked through used to be paid as nothing at all.
    expect(row).toMatch(new RegExp(`^${p}R,Kiran Field,3,1,0,0,0,1,0,0,0,0,0,1,2$`));

    // ---------- A day that has not arrived is not a day anybody missed ----------
    // Every fixture above is pinned to March 2026 so the clock cannot drift onto it. This part
    // is the opposite: the whole question is where today is, so it uses the real one, and it
    // learns it from the API rather than from this process — the date that matters is the one in
    // the company's own timezone, and the two are not the same date twice a day.
    //
    // What was wrong: a span running past today came back with those days marked ABSENT. The
    // phone's "My month" asks for the whole month from the first of it, so on the seventh a rep
    // read "Absent 24" about their own month, the payroll export counted the same days in its
    // `absent` column, and a day board asked for a future evening flagged every rep as overdue.
    const liveBoard = await ok('reach/attendance/board');
    const todayIso = liveBoard.date;
    expect(todayIso, 'the board says which date it is answering about').toMatch(
      /^\d{4}-\d{2}-\d{2}$/,
    );
    const plusDays = (iso: string, days: number) =>
      new Date(Date.parse(iso + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);

    // Today is still read live. That is the day board's whole job — it exists to say who has not
    // come in yet — so the cut has to be after today and not from it.
    const todayRow = liveBoard.rows.find((r: any) => r.code === p + 'R');
    expect(todayRow, 'the rep is on the board for today').toBeTruthy();
    expect(todayRow.status, 'today is judged, whatever it turns out to be').not.toBe('TO_COME');

    const aheadFrom = plusDays(todayIso, 1),
      aheadTo = plusDays(todayIso, 10);
    const ahead = await ok(`reach/attendance/register?from=${aheadFrom}&to=${aheadTo}&rep=${rep}`);
    expect(ahead.rows.length).toBe(10);
    // Nothing in the next ten days is an absence, and nothing is an unclosed punch either.
    expect(ahead.totals.ABSENT, 'no day that has not happened is an absence').toBe(0);
    expect(ahead.totals.OPEN).toBe(0);
    // A week off and a holiday keep outranking the new status, so the set is checked rather than
    // a count asserted: which of the ten are Sundays depends on the day the suite is run.
    for (const r of ahead.rows)
      expect(['TO_COME', 'WEEK_OFF', 'HOLIDAY', 'LEAVE'], r.date).toContain(r.status);
    expect(ahead.totals.TO_COME, 'ten days cannot all be Sundays and holidays').toBeGreaterThan(0);
    expect(ahead.paidDays, 'and none of them is owed any pay yet').toBe(0);

    // The day board for one of those dates. Chosen from what the register just said rather than
    // assumed, because the rep's week off and the company's holidays both move.
    const openAhead = ahead.rows.find((r: any) => r.status === 'TO_COME');
    const aheadBoard = await ok(`reach/attendance/board?date=${openAhead.date}`);
    const aheadRow = aheadBoard.rows.find((r: any) => r.code === p + 'R');
    expect(aheadRow.status).toBe('TO_COME');
    // This is the assertion that would have failed every evening: the reminder is worked out
    // from the clock now against the shift's end, so a future date used to be overdue the moment
    // the current day's shift was over.
    expect(aheadRow.remind, 'nobody is chased for a day that has not arrived').toBe(false);

    // And the payout file. The column exists for the same reason `not_on_roster` does: without
    // it the counts no longer add up to `days`, and the difference reads as absence.
    const aheadCsv = await call(`reach/attendance/payroll.csv?from=${aheadFrom}&to=${aheadTo}`);
    const aheadRowCsv = (await aheadCsv.text())
      .trim()
      .split('\r\n')
      .find((l) => l.startsWith(p + 'R'))!;
    const cols = aheadRowCsv.split(',');
    const num = (i: number) => Number(cols[i]);
    expect(num(2), 'days').toBe(10);
    expect(num(7), 'absent').toBe(0);
    expect(num(12), 'to_come').toBeGreaterThan(0);
    expect(num(13), 'worked_off_day').toBe(0);
    expect(num(14), 'paid_days').toBe(0);
    // present..worked_off_day, every day in the span accounted for exactly once.
    expect(
      [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13].reduce((sum, i) => sum + num(i), 0),
      'the counts have to add up to the days in the span',
    ).toBe(10);

    // ---------- The balance counts working days, and holds what is waiting ----------
    // Two numbers used to be wrong here, both of them against the rep.
    // The year is named rather than left to the clock. The balance is the one read in this file
    // that is scoped to a year, and these fixtures live in March 2026: asked bare, it would go
    // on answering about whatever year the machine running it thinks it is, and the first run
    // after new year would fail with nothing in the build changed.
    const year = WED.slice(0, 4);
    const balanceOf = async (code: string) =>
      (await okRep('reach/attendance/leave?year=' + year)).balance.find(
        (b: any) => b.code === code,
      );

    // The approved spell on WED is the one made further up. WED has since been declared a
    // holiday, and the register stopped calling it leave the moment it was — so the balance
    // has to stop charging for it too, or the two disagree about the same date and the rep
    // pays for a day the company gave them.
    let cl = await balanceOf(p + 'CL');
    expect(cl.annual_quota).toBe(12);
    expect(cl.taken, 'a day that became a holiday is not leave on either screen').toBe(0);
    expect(cl.left).toBe(12);

    // Friday to Monday, with Sunday a week off on this shift. Four dates, three days of leave.
    // Counted off a plain calendar it used to be four, which is a day a year taken from anyone
    // whose leave happens to span a weekend.
    const FRI = '2026-03-20';
    const NEXT_MON = '2026-03-23';
    const waiting = await okRep('reach/attendance/leave', 'POST', {
      leave_type_id: leaveTypeId,
      from_date: FRI,
      to_date: NEXT_MON,
      half_day: false,
      reason: 'Wedding',
    });

    cl = await balanceOf(p + 'CL');
    // Nobody has decided it, so it is not taken — but it is not free either. A rep who could
    // see their whole quota while four days sat with a manager could ask for them twice, and
    // the second request was approved against a balance that had already gone.
    expect(cl.taken, 'nothing has been approved').toBe(0);
    expect(cl.pending, 'Sunday is a week off, so the spell is three days and not four').toBe(3);
    expect(cl.left, 'what is waiting is held against the balance').toBe(9);

    // Approving it moves the same three days from waiting to taken; the total does not move,
    // because a decision is not a cost.
    await ok(`reach/attendance/leave/${waiting.id}/decide`, 'POST', {
      status: 'APPROVED',
      reason: '',
      version: 1,
    });
    cl = await balanceOf(p + 'CL');
    expect(cl.taken).toBe(3);
    expect(cl.pending).toBe(0);
    expect(cl.left).toBe(9);

    // And the register, asked about the same four dates, charges the same three.
    const spell = await ok(`reach/attendance/register?from=${FRI}&to=${NEXT_MON}&rep=${rep}`);
    expect(spell.totals.LEAVE).toBe(cl.taken);
    expect(spell.rows.map((r: any) => r.status)).toEqual(['LEAVE', 'LEAVE', 'WEEK_OFF', 'LEAVE']);

    // ---------- A day off that was worked, and the two checks on applying for leave ----------
    // All four of these come from the 27-Oct handover's v14 note and none of them was built.
    //
    // SUN is 2026-03-15, a Sunday, and this shift's week off. Worked, it is neither the week
    // off it was meant to be nor an ordinary present day: the company owes a day back for it,
    // and before this the only record that it happened was a row in a table nothing read.
    await ok('masters/leave_types', 'POST', {
      code: p + 'CO',
      name: 'Comp-off',
      paid: true,
      annual_quota: '0',
      earned_from_off_days: true,
    });
    const offBefore = await balanceOf(p + 'CO');
    expect(offBefore.annual_quota, 'every day in it is earned, none is granted').toBe(0);
    // One already: WED is the holiday this rep worked through, further up. The balance finds it
    // without being told, because it counts with the register rather than with a rule of its
    // own — so a day that reads `W+` on the month is a day owed back, always and everywhere.
    expect(offBefore.earned, 'the worked holiday is already owed back').toBe(1);
    expect(offBefore.left).toBe(1);

    const sundayBefore = await ok(`reach/attendance/register?from=${SUN}&to=${SUN}&rep=${rep}`);
    expect(sundayBefore.rows[0].status).toBe('WEEK_OFF');

    punch(SUN, '10:00', '16:00');
    const sunday = await ok(`reach/attendance/register?from=${SUN}&to=${SUN}&rep=${rep}`);
    expect(sunday.rows[0].status, 'a Sunday that was worked is not a Sunday off').toBe(
      'WORKED_OFF_DAY',
    );
    expect(sunday.rows[0].workedMinutes).toBe(360);
    // Paid like the worked day it was. The comp-off is the other half of what is owed, not a
    // substitute for the pay.
    expect(sunday.paidDays).toBe(1);

    const offAfter = await balanceOf(p + 'CO');
    expect(offAfter.earned, 'a worked week off is owed back as surely as a worked holiday').toBe(2);
    expect(offAfter.left).toBe(2);
    // And it lands in the one type that was flagged, not in every type with a balance.
    expect((await balanceOf(p + 'CL')).earned).toBe(0);

    // The payout file carries the count for the same reason `not_on_roster` and `to_come` do:
    // without a column of its own the day vanishes into the difference and reads as absence.
    const offCsv = await call(`reach/attendance/payroll.csv?from=${SUN}&to=${SUN}`);
    const offCols = (await offCsv.text())
      .trim()
      .split('\r\n')
      .find((l) => l.startsWith(p + 'R'))!
      .split(',');
    expect(Number(offCols[13]), 'worked_off_day').toBe(1);
    expect(Number(offCols[8]), 'and it is no longer counted as a week off').toBe(0);

    // Now the comp-off can be spent, and only as far as it goes. One day is there to take.
    const coTypeId = sql(`SELECT id FROM leave_types WHERE code='${p}CO'`);
    await rejectedRep(
      'reach/attendance/leave',
      'POST',
      {
        leave_type_id: coTypeId,
        from_date: '2026-03-24',
        to_date: '2026-03-26',
        half_day: false,
        reason: 'three days off two comp-offs',
      },
      400,
      /you have 2 left/i,
    );

    // The balance check holds against what is already waiting, not only what was approved: CL
    // has 9 left of 12 after the three approved above, so ten is refused and nine is not.
    await rejectedRep(
      'reach/attendance/leave',
      'POST',
      {
        leave_type_id: leaveTypeId,
        from_date: '2026-04-06',
        to_date: '2026-04-17',
        half_day: false,
        reason: 'eleven working days against nine left',
      },
      400,
      /you have 9 left/i,
    );

    // A spell every day of which is already a holiday or a week off costs nothing, moves no
    // balance and still takes a manager's decision. It is not leave, so it is not stored.
    // 2026-03-28 and 2026-03-29 are the Saturday and Sunday... on this shift only Sunday is
    // off, so the all-off case is the Sunday alone.
    await rejectedRep(
      'reach/attendance/leave',
      'POST',
      {
        leave_type_id: leaveTypeId,
        from_date: '2026-03-29',
        to_date: '2026-03-29',
        half_day: false,
        reason: 'a Sunday',
      },
      400,
      /already a holiday or a weekly off/i,
    );
    // Nothing of it was written: the balance is where it was.
    expect((await balanceOf(p + 'CL')).left).toBe(9);

    // A span wider than a year is refused rather than silently truncated.
    await rejected(
      'reach/attendance/register?from=2020-01-01&to=2026-01-01',
      'GET',
      undefined,
      400,
      /at most/i,
    );
    await rejected(
      'reach/attendance/register?from=2026-03-20&to=2026-03-10',
      'GET',
      undefined,
      400,
      /cannot be before/i,
    );
    await rejected(
      'reach/attendance/register?from=not-a-date&to=2026-03-10',
      'GET',
      undefined,
      400,
      /YYYY-MM-DD/,
    );

    // ---------- Validation at the edge ----------
    await rejected(
      'reach/attendance/start',
      'POST',
      { work_type_id: randomUUID(), latitude: 999, longitude: 0 },
      400,
      /Latitude/,
    );
    await rejected(
      'reach/attendance/start',
      'POST',
      { work_type_id: randomUUID(), source: 'GUESS' },
      400,
      /source/i,
    );
    await rejected(
      'reach/attendance/corrections',
      'POST',
      { work_date: MON, start_time: '9am', reason: 'x' },
      400,
      /HH:MM/,
    );
    await rejected(
      'reach/attendance/corrections',
      'POST',
      { work_date: MON, reason: 'nothing asked for' },
      400,
      /start time, an end time, or both/,
    );

    // ---------- Settings ----------
    await rejected(
      'reach/attendance/settings',
      'PUT',
      {
        attendance_fence_m: 5,
        not_started_after_minutes: 120,
        selfie_required: true,
        timezone: 'Asia/Kolkata',
        version: settingsBefore.version,
      },
      400,
      /whole number from 10/,
    );
    await rejected(
      'reach/attendance/settings',
      'PUT',
      {
        attendance_fence_m: 200,
        not_started_after_minutes: 120,
        selfie_required: true,
        timezone: 'Mars/Olympus',
        version: settingsBefore.version,
      },
      400,
      /valid timezone/,
    );
    // Saving the attendance settings must not blank the customer ones beside them in the row.
    const beforeSave = (await ok('reach/settings')).settings;
    await ok('reach/attendance/settings', 'PUT', {
      attendance_fence_m: 350,
      not_started_after_minutes: 90,
      selfie_required: false,
      timezone: 'Asia/Kolkata',
      version: beforeSave.version,
    });
    const afterSave = (await ok('reach/settings')).settings;
    expect(afterSave.attendance_fence_m).toBe(350);
    expect(
      [afterSave.gps_verified_m, afterSave.retag_approval_m, afterSave.duplicate_within_m],
      'the customer settings survived an attendance save',
    ).toEqual([
      beforeSave.gps_verified_m,
      beforeSave.retag_approval_m,
      beforeSave.duplicate_within_m,
    ]);

    // ---------- A rep marks their own day, and nobody else's ----------
    // The rep starts their own day through the real route. The office work type needs no fix.
    const officeType = sql(`SELECT id FROM work_types WHERE code='${p}O'`);
    const started = await asRep('reach/attendance/start', 'POST', {
      work_type_id: officeType,
      source: 'TYPED',
    });
    expect(started.status(), await started.text()).toBe(201);
    // Starting twice is refused.
    const again = await asRep('reach/attendance/start', 'POST', {
      work_type_id: officeType,
      source: 'TYPED',
    });
    expect(again.status()).toBe(409);

    const myDay = await (await asRep('reach/attendance/my-day')).json();
    expect(myDay.rep.code).toBe(p + 'R');
    expect(myDay.day.end_time).toBe(null);
    const ended = await asRep('reach/attendance/end', 'POST', {
      source: 'TYPED',
      version: myDay.day.version,
    });
    expect(ended.status(), await ended.text()).toBe(201);
    expect(
      (
        await asRep('reach/attendance/end', 'POST', { source: 'TYPED', version: myDay.day.version })
      ).status(),
    ).toBe(409);

    // Without reach.read a rep may read their own register, and nothing of anyone else's.
    expect((await asRep(`reach/attendance/register?from=${MON}&to=${WED}`)).status()).toBe(200);
    expect(
      (await asRep(`reach/attendance/register?from=${MON}&to=${WED}&rep=${rep}`)).status(),
      'the rep asking for their own id by hand is still themselves',
    ).toBe(200);
    // The day board is everyone's, so it needs reach.read.
    expect((await asRep('reach/attendance/board')).status()).toBe(403);
    // Deciding is not something a rep does.
    expect(
      (
        await asRep(`reach/attendance/leave/${leave.id}/decide`, 'POST', {
          status: 'APPROVED',
          reason: '',
          version: 3,
        })
      ).status(),
    ).toBe(403);
    expect(
      (
        await asRep(`reach/attendance/corrections/${fix.id}/decide`, 'POST', {
          status: 'APPROVED',
          reason: '',
        })
      ).status(),
    ).toBe(403);
    expect(
      (await asRep('reach/attendance/payroll.csv?from=2026-03-01&to=2026-03-31')).status(),
    ).toBe(403);
    expect(
      (
        await asRep('reach/attendance/settings', 'PUT', {
          attendance_fence_m: 400,
          not_started_after_minutes: 90,
          selfie_required: false,
          timezone: 'Asia/Kolkata',
          version: 99,
        })
      ).status(),
    ).toBe(403);

    // A request sent without the CSRF token is refused however good the session is.
    const forged = await repPage.request.fetch('/api/reach/attendance/start', {
      method: 'POST',
      headers: { Origin: env.APP_URL },
      data: { work_type_id: officeType, source: 'TYPED' },
    });
    expect(forged.status()).toBe(403);

    // ---------- The screens ----------
    await repPage.getByRole('button', { name: 'Reach', exact: true }).click();
    await openScreen(repPage, 'My day');
    await expect(repPage.getByRole('heading', { name: 'My day' })).toBeVisible();
    await expect(repPage.getByText('Your day is finished. Thank you.')).toBeVisible();
    // A rep without reach.read is not offered the day board at all.
    await expect(repPage.getByRole('button', { name: 'Today', exact: true })).toHaveCount(0);

    await openScreen(repPage, 'Register');
    await expect(repPage.getByRole('heading', { name: 'Register' })).toBeVisible();
    // Payroll is a manager's export, so a rep is not offered it.
    await expect(repPage.getByRole('link', { name: 'Payroll CSV' })).toHaveCount(0);

    // The admin, who may read everything, sees the board and the whole register.
    await page.getByRole('button', { name: 'Reach', exact: true }).click();
    await openScreen(page, 'Today');
    await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
    await expect(page.getByRole('cell', { name: new RegExp(p + 'R') })).toBeVisible();

    // ---------- One company sees nothing of another ----------
    sql(
      `INSERT INTO tenants(id,name,code) VALUES('${otherCompany}','RCH2 isolation ${suffix}','RC2${suffix}')`,
    );
    const hiddenRows = sql(
      `SELECT count(*) FROM attendance_days WHERE tenant_id='${otherCompany}'`,
    );
    expect(hiddenRows).toBe('0');
    // Every attendance table is row-level scoped, so a company id that is not the caller's can
    // never be read through the application role.
    for (const table of [
      'attendance_days',
      'leave_requests',
      'attendance_edits',
      'shifts',
      'work_types',
    ]) {
      expect(
        sql(`SELECT relrowsecurity FROM pg_class WHERE relname='${table}'`),
        `${table} is not row-level scoped`,
      ).toBe('t');
    }
  } finally {
    // Cleanup must never hide the failure that brought us here, so each step stands alone.
    const tidy = (what: string, run: () => void) => {
      try {
        run();
      } catch (e: any) {
        console.warn(`cleanup (${what}) did not finish: ${e.message}`);
      }
    };
    await repContext?.close().catch(() => {});
    // Settings are one row for the whole company. A company that had never saved them reads
    // version 0, and the next spec in the run expects to find it that way, so the row this test
    // created is taken away again rather than restored.
    if (settingsBefore && settingsBefore.version === 0)
      tidy('drop settings row', () =>
        sql(`DELETE FROM reach_settings WHERE tenant_id='${tenantId}'`),
      );
    else if (settingsBefore)
      await call('reach/attendance/settings', 'PUT', {
        attendance_fence_m: settingsBefore.attendance_fence_m,
        not_started_after_minutes: settingsBefore.not_started_after_minutes,
        selfie_required: settingsBefore.selfie_required,
        timezone: settingsBefore.timezone,
        version: (await (await call('reach/settings')).json()).settings.version,
      }).catch(() => {});
    if (repIdentity)
      await request
        .delete(env.AUTH_URL + '/admin/realms/rare-os/users/' + repIdentity, { headers: kcHeaders })
        .catch(() => {});
    // The rep points at the login, and the login's role cannot be blanked, so the link goes
    // first, then the login, then the roles nothing holds any more.
    tidy('unlink rep', () =>
      sql(`UPDATE field_reps SET user_id=NULL WHERE user_id='${repUserId}'`),
    );
    tidy('remove login', () =>
      sql(`DELETE FROM user_sites WHERE user_id='${repUserId}';
           DELETE FROM app_users WHERE id='${repUserId}';`),
    );
    for (const role of [repRole, headRole].filter(Boolean))
      tidy('remove role', () =>
        sql(
          `DELETE FROM role_permissions WHERE role_id='${role}'; DELETE FROM roles WHERE id='${role}';`,
        ),
      );
    // Everything this spec set up, in the order the foreign keys allow. Left behind, these
    // masters make the readiness checklist other milestones assert on read as already set up.
    tidy('remove attendance records', () =>
      sql(`DELETE FROM attendance_edits WHERE rep_id IN (SELECT id FROM field_reps WHERE tenant_id='${tenantId}' AND code LIKE '${p}%');
           DELETE FROM leave_requests WHERE rep_id IN (SELECT id FROM field_reps WHERE tenant_id='${tenantId}' AND code LIKE '${p}%');
           DELETE FROM attendance_days WHERE rep_id IN (SELECT id FROM field_reps WHERE tenant_id='${tenantId}' AND code LIKE '${p}%');`),
    );
    tidy('remove field masters', () =>
      sql(`DELETE FROM field_reps WHERE tenant_id='${tenantId}' AND code LIKE '${p}%';
           DELETE FROM shifts WHERE tenant_id='${tenantId}' AND code LIKE '${p}%';
           DELETE FROM work_types WHERE tenant_id='${tenantId}' AND code LIKE '${p}%';
           DELETE FROM leave_types WHERE tenant_id='${tenantId}' AND code LIKE '${p}%';
           DELETE FROM holidays WHERE tenant_id='${tenantId}' AND name='Dry Run Day';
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
