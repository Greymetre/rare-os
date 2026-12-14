import { loadTestEnvironment } from './helpers/test-environment.mjs';
import { completeTestMfa } from './helpers/mfa';
import { identityToken, withRateLimitRetry } from './helpers/api';
import { test, expect } from '@playwright/test';
import { openScreen } from './helpers/nav';
import { execFileSync } from 'node:child_process';
// A third-party decoder that knows nothing about our encoder. The exit condition for AV-13.2 is
// that an *independent* reader gets the lot ID off the printed slip, so this must not be ours.
import jsQR from 'jsqr';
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
const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

// AV-13.1: the approved shift, and AV-13.2: the paper it is printed on.
//
// One question matters more than the rest here: does the floor keep working to the plan it was
// given after the planner recalculates and publishes again? A schedule is deleted with its run —
// `prunedSchedules` keeps only the latest publication — so an approval that merely pointed at the
// run would lose the operator's job mid-shift. This spec publishes twice on purpose and then
// reads the first revision back.
//
// The other two: a revision is never edited, so approving again writes the next one and leaves
// the earlier entries pointing at rows that still exist; and a lot whose materials are not
// settled is kept with its reason and never offered to a machine.
// AV-13.2 rides on the same setup rather than building a second plant, a second calendar and a
// second pair of orders: the revision AV-13.1 already froze is exactly the data a slip is made
// of -- one released lot and one held one -- and the browser suite is close enough to its time
// guard that a duplicate setup is a cost with nothing bought.
test('AV-13.1 to AV-13.3 the approved shift, its paper, and what a machine reports against it', async ({
  page,
  browser,
  request,
}) => {
  test.setTimeout(420000);
  const suffix = Date.now().toString().slice(-6),
    p = 'F' + suffix,
    headId = randomUUID(),
    operatorId = randomUUID(),
    supervisorId = randomUUID(),
    headEmail = `shift.head.${suffix}@example.test`,
    operatorEmail = `shift.operator.${suffix}@example.test`,
    supervisorEmail = `shift.supervisor.${suffix}@example.test`;
  const made: { roles: string[]; identities: string[]; contexts: any[] } = {
    roles: [],
    identities: [],
    contexts: [],
  };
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
  const upload = async (kind: string, csv: string) => {
    const batch = await (
      await call('imports/' + kind, 'POST', csv, {
        'Content-Type': 'text/csv',
        'X-File-Name': `${kind}-${suffix}-${Math.random().toString(36).slice(2)}.csv`,
      })
    ).json();
    let staged: any;
    await expect
      .poll(
        async () => {
          staged = await ok('imports/' + batch.id);
          return staged.status;
        },
        { timeout: 60000, intervals: [1000, 2000] },
      )
      .toBe('validated');
    expect(staged.error_rows, JSON.stringify(staged.messages ?? [])).toBe(0);
    await ok(`imports/${staged.id}/commit`, 'POST', { version: staged.version });
    await expect
      .poll(async () => (await ok('imports/' + staged.id)).status, {
        timeout: 60000,
        intervals: [1000, 2000],
      })
      .toBe('committed');
  };
  let lastRun = 0;
  const recalculated = async () => {
    let status: any;
    await expect
      .poll(
        async () => {
          status = await ok('planning/status');
          return status.upToDate && Number(status.current?.run_no) > lastRun;
        },
        { timeout: 90000, intervals: [1000, 2000] },
      )
      .toBe(true);
    lastRun = Number(status.current.run_no);
    return status;
  };
  async function sessionFor(email: string, userId: string, password: string) {
    const identityId = sql(`SELECT identity_id FROM app_users WHERE id='${userId}'`);
    made.identities.push(identityId);
    expect(
      (
        await request.put(
          env.AUTH_URL + '/admin/realms/rare-os/users/' + identityId + '/reset-password',
          { headers: kcHeaders, data: { type: 'password', value: password, temporary: false } },
        )
      ).ok(),
    ).toBe(true);
    expect(
      (
        await request.put(env.AUTH_URL + '/admin/realms/rare-os/users/' + identityId, {
          headers: kcHeaders,
          data: { emailVerified: true, requiredActions: [] },
        })
      ).ok(),
    ).toBe(true);
    const context = await browser.newContext();
    made.contexts.push(context);
    const up = await context.newPage();
    await up.goto(env.APP_URL + '/api/auth/login');
    await up.locator('#username').fill(email);
    await up.locator('#password').fill(password);
    await up.locator('#kc-login').click();
    await completeTestMfa(up, email);
    await expect(up.locator('.main > header')).toBeVisible();
    const um = await (await up.request.get('/api/me')).json();
    return (path: string, method = 'GET', data?: unknown) =>
      up.request.fetch('/api/' + path, {
        method,
        headers: { Origin: env.APP_URL, 'X-CSRF-Token': um.csrfToken },
        data,
      });
  }

  const plant = p + 'P1',
    other = p + 'P2';
  let plantId = '',
    otherId = '';
  try {
    // ---------- A plant that can actually be scheduled ----------
    await ok('units', 'POST', { code: p + 'NOS', name: 'Numbers', decimals: 0 });
    for (const [code, type, makeBuy] of [
      ['FG1', 'FG', 'MAKE'],
      ['FG2', 'FG', 'MAKE'],
      ['RM1', 'RM', 'BUY'],
    ] as const)
      await ok('masters/items', 'POST', {
        code: p + code,
        name: 'Item ' + code,
        item_type: type,
        make_buy: makeBuy,
        base_unit: p + 'NOS',
      });
    for (const code of [plant, other]) {
      const id = (
        await ok('plants', 'POST', {
          code,
          name: 'Plant ' + code,
          location: 'Test',
          timezone: 'Asia/Kolkata',
        })
      ).id;
      if (code === plant) plantId = id;
      else otherId = id;
      // Two shifts on purpose: the second runs past midnight, which is the normal case on a
      // mattress line and the one an "ends after it starts" rule gets wrong.
      await ok(`plants/${id}/calendars`, 'POST', {
        code: p + 'DAY',
        name: 'Two shifts',
        working_days: '1111111',
        is_default: true,
        shifts: [
          { name: 'A', start_time: '06:00', end_time: '14:00', break_minutes: '0' },
          { name: 'C', start_time: '22:00', end_time: '06:00', break_minutes: '0' },
        ],
        holidays: [],
      });
    }
    for (const [code, machines] of [
      ['CUT', '1'],
      ['PACK', '2'],
    ] as const)
      await ok(`plants/${plantId}/resources`, 'POST', {
        code: p + code,
        name: code,
        resource_type: 'MACHINE',
        machine_count: machines,
        efficiency_pct: '100',
        changeover_minutes: '0',
      });
    const op = (sequence: string, code: string, run: string) => ({
      sequence,
      operation_code: code,
      description: code,
      resource: p + code,
      setup_minutes: '0',
      run_minutes_per_unit: run,
    });
    for (const [item, ops] of [
      ['FG1', [op('10', 'CUT', '2'), op('20', 'PACK', '1')]],
      ['FG2', [op('10', 'CUT', '1')]],
    ] as const)
      await ok(`plants/${plantId}/routings`, 'POST', {
        item: p + item,
        revision: 'V1',
        effective_from: '2020-01-01',
        effective_to: '',
        operations: ops,
      });
    // FG1 has a bill of materials and its component is in stock, so it is clear. FG2 has none,
    // which is not "no components" but "nobody can say" — the one a planner must look at.
    await ok('boms', 'POST', {
      parent_item: p + 'FG1',
      revision: 'V1',
      effective_from: '2020-01-01',
      effective_to: '',
      base_quantity: '1',
      lines: [{ component_item: p + 'RM1', quantity: '1', unit: '', scrap_pct: '0' }],
    });
    await ok(`plants/${plantId}/stock-locations`, 'POST', {
      code: p + 'STORE',
      name: 'Main store',
      location_type: 'STORES',
      nettable: true,
    });
    await upload(
      'stock_movements',
      [
        'plant,location,item,movement_type,quantity,unit,movement_date,reference,reason,external_ref',
        `${plant},${p}STORE,${p}RM1,OPENING,10000,,${day(-1)},Count,,${p}-OPEN-RM1`,
      ].join('\n'),
    );
    await upload(
      'production_orders',
      [
        'plant,order_no,item,quantity,start_date,due_date,order_type,reference',
        `${plant},${p}-WO1,${p}FG1,60,,${day(2)},PCMT,`,
        `${plant},${p}-WO2,${p}FG2,40,,${day(2)},PCMT,`,
      ].join('\n'),
    );

    await ok('planning/runs', 'POST', {});
    const first = await recalculated();
    await ok(`plants/${plantId}/schedule/publish`, 'POST', {
      runNo: first.current.run_no,
      note: 'Shift plan',
    });

    // ---------- Approving through the screen ----------
    await page.getByRole('button', { name: 'Availability', exact: true }).click();
    await openScreen(page, 'Shift schedule');
    await page.getByLabel('Plant').selectOption({ label: `Plant ${plant} (${plant})` });
    await expect(page.getByText('No shift has been approved for this plant yet.')).toBeVisible();
    await expect(page.getByText(`Published calculation #${first.current.run_no}`)).toBeVisible();
    // The gate is visible before anything is frozen: the planner is told which lot is held and
    // why, while the operator's list will simply not offer it.
    await expect(page.getByText(`Held for materials: ${p}-WO2`)).toBeVisible();

    await page.getByLabel('Shift date').fill(day(0));
    // By role, not by label: a <label> that wraps a <select> counts the option text as its own,
    // so an exact label match never finds the control. The accessible name stays just 'Shift'.
    await page
      .getByRole('combobox', { name: 'Shift', exact: true })
      .selectOption({ label: 'A (06:00–14:00)' });
    await page.getByRole('button', { name: 'Approve this shift' }).click();
    await expect(page.getByText(/approved as revision 1\./)).toBeVisible();

    // ---------- What was frozen ----------
    const list = await ok(`plants/${plantId}/shift-approvals`);
    expect(list.items.length).toBe(1);
    const revisionOne = list.items[0];
    expect(revisionOne.revision).toBe(1);
    expect(revisionOne.shift_name).toBe('A');
    expect(Number(revisionOne.run_no)).toBe(Number(first.current.run_no));

    const frozen = await ok(`plants/${plantId}/shift-approvals/${revisionOne.id}`);
    // FG1 has two operations, FG2 one: three rows, one lot each way round.
    expect(frozen.jobs.length).toBe(3);
    const wo1 = frozen.jobs.filter((j: any) => j.lot_id === `${p}-WO1`);
    const wo2 = frozen.jobs.filter((j: any) => j.lot_id === `${p}-WO2`);
    expect(wo1.map((j: any) => j.operation_code).sort()).toEqual(['CUT', 'PACK']);
    // Until a re-plan splits remaining work, a lot is its own parent.
    expect(wo1.every((j: any) => j.parent_lot === j.lot_id)).toBe(true);
    expect(wo1.every((j: any) => j.material_released === true)).toBe(true);
    expect(wo1.every((j: any) => j.gate_reason === '')).toBe(true);
    expect(wo2.length).toBe(1);
    expect(wo2[0].material_released).toBe(false);
    expect(wo2[0].gate_reason).toBe('Cannot validate materials');
    // A machine is named the way the scheduler names it, and quantity comes from the order.
    expect(wo1.every((j: any) => Number(j.machine) >= 1)).toBe(true);
    expect(Number(wo1[0].quantity)).toBe(60);
    expect(Number(wo2[0].quantity)).toBe(40);

    const plannedStarts = frozen.jobs.map((j: any) => j.planned_start).sort();

    // ---------- The freeze ----------
    // The reason an approval is a copy and not a pointer. A published run's schedule rows are
    // kept only while that run is still the plant's latest publication (`prunedSchedules`
    // keeps `DISTINCT ON (site_id)`). Publish a newer calculation and the old run loses that
    // protection; it then survives only until it falls out of the retention window, which
    // `recalculateAll` trims to the newest KEEP_RUNS = 5 runs. So: publish run two, then
    // calculate five more times, and run one's operations are deleted out from under anybody
    // still pointing at them. The floor's frozen shift must not be one of them.
    await ok('planning/runs', 'POST', {});
    const second = await recalculated();
    expect(Number(second.current.run_no)).toBeGreaterThan(Number(first.current.run_no));
    await ok(`plants/${plantId}/schedule/publish`, 'POST', {
      runNo: second.current.run_no,
      note: 'Replanned',
    });
    const runId = sql(
      `SELECT id FROM planning_runs WHERE run_no=${Number(first.current.run_no)} LIMIT 1`,
    );
    // Still there while it is only superseded: deletion is the retention window's doing, not
    // publishing's. Asserting this first keeps the next assertion honest about what removed it.
    expect(sql(`SELECT count(*) FROM schedule_operations WHERE run_id='${runId}'`)).toBe('3');
    for (let i = 0; i < 5; i += 1) {
      await ok('planning/runs', 'POST', {});
      await recalculated();
    }
    expect(sql(`SELECT count(*) FROM schedule_operations WHERE run_id='${runId}'`)).toBe('0');
    // Run two is the published plan, so it is kept however many calculations follow it.
    const publishedId = sql(
      `SELECT id FROM planning_runs WHERE run_no=${Number(second.current.run_no)} LIMIT 1`,
    );
    expect(
      Number(sql(`SELECT count(*) FROM schedule_operations WHERE run_id='${publishedId}'`)),
    ).toBeGreaterThan(0);

    const stillThere = await ok(`plants/${plantId}/shift-approvals/${revisionOne.id}`);
    expect(stillThere.jobs.length).toBe(3);
    expect(stillThere.jobs.map((j: any) => j.planned_start).sort()).toEqual(plannedStarts);
    expect(Number(stillThere.approval.revision)).toBe(1);

    // ---------- A second revision leaves the first standing ----------
    await ok(`plants/${plantId}/shift-approvals`, 'POST', { date: day(0), shift: 1 });
    const two = await ok(`plants/${plantId}/shift-approvals`);
    expect(two.items.map((i: any) => i.revision)).toEqual([2, 1]);
    expect(Number(two.items[0].run_no)).toBe(Number(second.current.run_no));
    const unchanged = await ok(`plants/${plantId}/shift-approvals/${revisionOne.id}`);
    expect(unchanged.jobs.map((j: any) => j.planned_start).sort()).toEqual(plannedStarts);

    // ---------- A night shift ends on the next day ----------
    const night = await ok(`plants/${plantId}/shift-approvals`, 'POST', { date: day(0), shift: 2 });
    expect(night.revision).toBe(3);
    const nightRow = (await ok(`plants/${plantId}/shift-approvals`)).items[0];
    expect(nightRow.shift_name).toBe('C');
    expect(String(nightRow.starts_at).slice(0, 10)).toBe(day(0));
    expect(String(nightRow.ends_at).slice(0, 10)).toBe(day(1));
    expect(new Date(nightRow.ends_at).getTime()).toBeGreaterThan(
      new Date(nightRow.starts_at).getTime(),
    );

    // ---------- Refusals that name what to fix ----------
    // Out of range never reaches the calendar; in range but absent is a different sentence, and
    // the second one is the one a planner actually hits after somebody edits the calendar.
    await rejected(
      `plants/${plantId}/shift-approvals`,
      'POST',
      { date: day(0), shift: 0 },
      400,
      /Choose a shift from the plant calendar/,
    );
    await rejected(
      `plants/${plantId}/shift-approvals`,
      'POST',
      { date: day(0), shift: 7 },
      400,
      /not on this plant/,
    );
    await rejected(
      `plants/${plantId}/shift-approvals`,
      'POST',
      { date: 'tomorrow', shift: 1 },
      400,
      /must be a date/,
    );
    // The other plant has a calendar but no schedule of its own, so there is nothing to freeze.
    await rejected(
      `plants/${otherId}/shift-approvals`,
      'POST',
      { date: day(0), shift: 1 },
      400,
      /No schedule has been published/,
    );
    // A revision of this plant cannot be read through another plant's path.
    await rejected(
      `plants/${otherId}/shift-approvals/${revisionOne.id}`,
      'GET',
      undefined,
      404,
      /not found in this plant/,
    );

    // ---------- AV-13.2 the lot slips of a revision ----------
    // Revision one is the one whose jobs this spec already knows, so it is the one printed.
    const sheet = await ok(`plants/${plantId}/shift-approvals/${revisionOne.id}/slips`);
    expect(sheet.problems).toEqual([]);
    // Two lots were frozen; only WO1 is released to a machine, so only WO1 gets paper. A held
    // lot is named instead, with its reason: printing an instruction for a lot no machine is
    // offered would put a contradiction in somebody's hand.
    expect(sheet.slips.map((s: any) => s.lotId)).toEqual([`${p}-WO1`]);
    expect(sheet.held.map((h: any) => h.lotId)).toEqual([`${p}-WO2`]);
    expect(sheet.held[0].reason).toBe('Cannot validate materials');
    const slip = sheet.slips[0];
    expect(slip.sku).toBe(p + 'FG1');
    expect(slip.description).toBe('Item FG1');
    expect(slip.quantity).toBe(60);
    expect(slip.orderNo).toBe(`${p}-WO1`);
    expect(slip.orderType).toBe('PCMT');
    expect(slip.segment).toBe(false);
    // FG1 is cut then packed, so the paper names both stations in routing order.
    expect(slip.route).toBe('CUT › PACK');

    // ---------- The printed sheet ----------
    // Revisions are listed newest first and there are three, so revision one is the last row.
    await page.getByRole('button', { name: 'Print slips' }).last().click();
    const preview = page.locator('.slip-preview');
    await expect(preview).toBeVisible();
    await expect(preview.locator('.slip-sheet')).toHaveCount(1);
    await expect(preview.locator('.slip')).toHaveCount(1);
    await expect(preview.getByText(`No slip for ${p}-WO2`)).toBeVisible();
    await expect(preview.getByText(`${p}-WO1`).first()).toBeVisible();
    await expect(preview.getByText('CUT › PACK')).toBeVisible();
    await expect(preview.getByText(/revision 1$/)).toBeVisible();

    // A4 bounds, in millimetres, at the CSS reference of 96 dots to the inch. A sheet that is
    // nearly A4 is a sheet whose four quarters are not A6, and the cut lines stop meaning
    // anything the moment somebody puts it through a guillotine.
    const mm = (value: number) => (value * 96) / 25.4;
    const sheetBox = (await preview.locator('.slip-sheet').boundingBox())!;
    expect(Math.abs(sheetBox.width - mm(210))).toBeLessThan(1);
    expect(Math.abs(sheetBox.height - mm(297))).toBeLessThan(1);
    const slipBox = (await preview.locator('.slip').boundingBox())!;
    expect(Math.abs(slipBox.width - sheetBox.width / 2)).toBeLessThan(1);
    expect(Math.abs(slipBox.height - sheetBox.height / 2)).toBeLessThan(1);

    // The ui-audit walk photographs every screen it can reach through the menu, and this one is
    // behind a button and ends up on paper. A print layout is exactly the kind of thing that
    // satisfies every assertion above and still comes out of a printer wrong, so the sheet is
    // photographed here and collected into the regression report beside the other screens.
    // The viewport is widened to the whole sheet first. The preview is `position: fixed`, so a
    // sheet taller than the window cannot be scrolled into shot: Playwright captures the window
    // and fills the rest from the page underneath, which puts the app's own footer across the
    // bottom of what looks like a printed page. The first photograph taken here did exactly
    // that and read as a layout fault that was not there.
    const viewport = page.viewportSize()!;
    await page.setViewportSize({ width: 900, height: 1200 });
    await preview
      .locator('.slip-sheet')
      .screenshot({ path: '.local/ui-av13-2-lot-slip-sheet.png' });
    await page.setViewportSize(viewport);

    // ---------- The exit condition: an independent decoder reads the printed code ----------
    // The code is rasterised from the slip as it is rendered, not from the engine's own grid, so
    // what is decoded here is what a camera would be pointed at.
    const image = await preview
      .locator('.slip svg')
      .first()
      .evaluate(async (node) => {
        const xml = new XMLSerializer().serializeToString(node);
        const picture = new Image();
        await new Promise((done, failed) => {
          picture.onload = done;
          picture.onerror = failed;
          picture.src = 'data:image/svg+xml;base64,' + btoa(xml);
        });
        const size = 264; // 33 modules of quiet zone and code, eight pixels each.
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const context = canvas.getContext('2d')!;
        context.fillStyle = '#fff';
        context.fillRect(0, 0, size, size);
        context.drawImage(picture, 0, 0, size, size);
        const data = context.getImageData(0, 0, size, size).data;
        let bits = '';
        for (let i = 0; i < data.length; i += 4) bits += data[i] < 128 ? '1' : '0';
        return { size, bits };
      });
    const pixels = new Uint8ClampedArray(image.size * image.size * 4);
    for (let i = 0; i < image.bits.length; i += 1) {
      const shade = image.bits[i] === '1' ? 0 : 255;
      pixels[i * 4] = pixels[i * 4 + 1] = pixels[i * 4 + 2] = shade;
      pixels[i * 4 + 3] = 255;
    }
    expect(jsQR(pixels, image.size, image.size)?.data).toBe(`${p}-WO1`);

    await preview.getByRole('button', { name: 'Close preview' }).click();
    await expect(preview).toHaveCount(0);

    // ---------- Who may approve ----------
    const headRole = (
      await ok('roles', 'POST', {
        name: 'Shift head ' + suffix,
        permissions: ['dashboard.read', 'sites.read', 'shopfloor.read'],
      })
    ).id;
    const operatorRole = (
      await ok('roles', 'POST', {
        name: 'Shift operator ' + suffix,
        permissions: ['dashboard.read', 'sites.read', 'shopfloor.read', 'shopfloor.report'],
      })
    ).id;
    const supervisorRole = (
      await ok('roles', 'POST', {
        name: 'Shift supervisor ' + suffix,
        permissions: ['dashboard.read', 'sites.read', 'shopfloor.read', 'shopfloor.supervise'],
      })
    ).id;
    made.roles.push(headRole, operatorRole, supervisorRole);
    await ok('users', 'POST', {
      requestId: headId,
      name: 'Shift Head',
      email: headEmail,
      roleId: headRole,
    });
    await ok('users', 'POST', {
      requestId: operatorId,
      name: 'Shift Operator',
      email: operatorEmail,
      roleId: operatorRole,
    });
    await ok('users', 'POST', {
      requestId: supervisorId,
      name: 'Shift Supervisor',
      email: supervisorEmail,
      roleId: supervisorRole,
    });
    for (const userId of [headId, operatorId, supervisorId]) {
      const grant = await ok('users/' + userId + '/plants');
      await ok('users/' + userId + '/plants', 'PUT', {
        version: grant.version,
        plantIds: [plantId],
      });
    }

    const asHead = await sessionFor(headEmail, headId, 'ShiftHead-2026!');
    // A plant head reads the approved plan and changes nothing: that is the whole of their role.
    expect((await asHead(`plants/${plantId}/shift-board?date=${day(0)}&shift=1`)).status()).toBe(
      200,
    );
    expect((await asHead(`plants/${plantId}/shift-approvals`)).status()).toBe(200);
    expect(
      (
        await asHead(`plants/${plantId}/shift-approvals`, 'POST', { date: day(0), shift: 1 })
      ).status(),
    ).toBe(403);

    const asOperator = await sessionFor(operatorEmail, operatorId, 'ShiftOperator-2026!');
    expect(
      (
        await asOperator(`plants/${plantId}/shift-approvals`, 'POST', { date: day(0), shift: 1 })
      ).status(),
    ).toBe(403);
    // Approving stayed at three revisions: neither refusal wrote one.
    expect((await ok(`plants/${plantId}/shift-approvals`)).items.length).toBe(3);

    // ---------- Who may print (AV-13.2) ----------
    // Paper is an instruction handed to an operator, so drawing it is not the same right as
    // reading the board. A plant head reads every revision and may print none of them.
    const slipPath = `plants/${plantId}/shift-approvals/${revisionOne.id}/slips`;
    expect((await asHead(slipPath)).status()).toBe(403);
    expect((await asOperator(slipPath)).status()).toBe(403);
    const asSupervisor = await sessionFor(supervisorEmail, supervisorId, 'ShiftSupervisor-2026!');
    // The supervisor is on the floor and reprints a lost slip without a planner.
    expect((await asSupervisor(slipPath)).status()).toBe(200);
    // Still through their own plant only.
    expect(
      (await asSupervisor(`plants/${otherId}/shift-approvals/${revisionOne.id}/slips`)).status(),
    ).toBe(404);

    // ---------- AV-13.3 scanning, starting and reporting at a machine ----------
    // FG2 had no bill of materials, which is why WO2 was held. Give it one and the gate opens.
    // That is deliberate: the out-of-sequence path cannot be tested with one startable lot on
    // the lane, because there is no turn to be out of.
    await ok('boms', 'POST', {
      parent_item: p + 'FG2',
      revision: 'V1',
      effective_from: '2020-01-01',
      effective_to: '',
      base_quantity: '1',
      lines: [{ component_item: p + 'RM1', quantity: '1', unit: '', scrap_pct: '0' }],
    });
    await ok('planning/runs', 'POST', {});
    const third = await recalculated();
    await ok(`plants/${plantId}/schedule/publish`, 'POST', {
      runNo: third.current.run_no,
      note: 'Both lots clear',
    });
    const live = await ok(`plants/${plantId}/shift-approvals`, 'POST', { date: day(0), shift: 1 });
    const liveJobs = (await ok(`plants/${plantId}/shift-approvals/${live.id}`)).jobs;
    expect(liveJobs.length).toBe(3);
    expect(liveJobs.every((j: any) => j.material_released === true)).toBe(true);
    const cutId = sql(`SELECT id FROM resources WHERE code='${p}CUT'`);
    const packId = sql(`SELECT id FROM resources WHERE code='${p}PACK'`);
    const packJob = liveJobs.find((j: any) => j.operation_code === 'PACK');
    expect(packJob.lot_id).toBe(`${p}-WO1`);
    // CUT has one machine, so both cutting operations are on lane 1 and compete for it.
    expect(
      liveJobs
        .filter((j: any) => j.operation_code === 'CUT')
        .every((j: any) => Number(j.machine) === 1),
    ).toBe(true);

    // Everything below is done as the operator, through their own session: the right to report
    // is the operator's, and a flow that only works for an administrator is not the flow.
    const opCall = (path: string, method = 'GET', data?: unknown) =>
      withRateLimitRetry(() => asOperator(path, method, data));
    async function asOp(path: string, method = 'GET', data?: unknown) {
      const r = await opCall(path, method, data);
      const body = await r.json();
      expect(r.ok(), `${method} ${path}: ${JSON.stringify(body)}`).toBe(true);
      return body;
    }
    async function opRefused(path: string, method: string, data: unknown, text: RegExp) {
      const r = await opCall(path, method, data);
      const body = await r.json();
      expect(r.status(), JSON.stringify(body)).toBe(400);
      expect(body.error.message).toMatch(text);
    }

    // The machine list an operator picks from is not the masters list: they hold no masters
    // right, and this answer carries nothing but a name, a section and a lane count.
    const mine = await asOp(`plants/${plantId}/machines`);
    expect(mine.items.map((m: any) => m.name).sort()).toEqual(['CUT', 'PACK']);
    expect(Number(mine.items.find((m: any) => m.name === 'CUT').machine_count)).toBe(1);
    expect(Number(mine.items.find((m: any) => m.name === 'PACK').machine_count)).toBe(2);

    const cutLane = `plants/${plantId}/machine-board?resource=${cutId}&machine=1`;
    const packLane = `plants/${plantId}/machine-board?resource=${packId}&machine=${Number(packJob.machine)}`;
    const scan = (resource: string, machine: number, lot: string, reason?: string) =>
      asOp(`plants/${plantId}/machine-board/scan`, 'POST', { resource, machine, lot, reason });

    const opening = await asOp(cutLane);
    expect(Number(opening.approval.revision)).toBe(Number(live.revision));
    expect(opening.jobs.map((j: any) => j.lotId).sort()).toEqual([`${p}-WO1`, `${p}-WO2`].sort());
    expect(opening.jobs.every((j: any) => j.status === 'waiting' && j.upstreamReady)).toBe(true);
    expect(opening.running).toBe(null);
    // The cutting operations are the first of their lots, so each may work its whole quantity.
    expect(opening.jobs.find((j: any) => j.lotId === `${p}-WO1`).inputQuantity).toBe(60);
    expect(opening.jobs.find((j: any) => j.lotId === `${p}-WO2`).inputQuantity).toBe(40);

    // ---------- The gates, before anything is started ----------
    // A lot that is not on this lane at all.
    expect((await scan(cutId, 1, `${p}-WO9`)).message).toMatch(
      /not released to this machine and section/,
    );
    // Packing is waiting for the whole cut batch, not for the first piece of it. Zero of zero is
    // arithmetically "finished", and answering that here would send the operator looking for a
    // lot that nobody has cut yet.
    const waiting = await asOp(packLane);
    expect(waiting.jobs.map((j: any) => j.lotId)).toEqual([`${p}-WO1`]);
    expect(waiting.jobs[0].upstreamReady).toBe(false);
    expect(waiting.jobs[0].inputQuantity).toBe(0);
    expect(waiting.jobs[0].status).toBe('waiting');
    const packScan = await scan(packId, Number(packJob.machine), `${p}-WO1`);
    expect(packScan.ok).toBe(false);
    expect(packScan.message).toMatch(/whole batch from the previous operation/);
    await opRefused(
      `plants/${plantId}/machine-board/start`,
      'POST',
      { resource: packId, machine: Number(packJob.machine), lot: `${p}-WO1` },
      // The scan's own sentence, not the start check's: Start re-asks the scan first, so what
      // an operator is told is the same thing whichever button they pressed.
      /[Ww]hole batch from the previous operation/,
    );
    // A lane number the machine does not have is the wrong screen, not an empty one.
    expect(
      (await asOp(`plants/${plantId}/machine-board?resource=${cutId}&machine=5`)).problems,
    ).toEqual(['CUT has 1 machine(s). Choose one of those.']);

    // ---------- Out of the planner's order, with a reason ----------
    const inTurn = opening.next.lotId;
    const outOfTurn = inTurn === `${p}-WO1` ? `${p}-WO2` : `${p}-WO1`;
    const asked = await scan(cutId, 1, outOfTurn);
    expect(asked.ok).toBe(false);
    expect(asked.needsReason).toBe(true);
    expect(asked.message).toMatch(/Out of sequence/);
    await opRefused(
      `plants/${plantId}/machine-board/start`,
      'POST',
      { resource: cutId, machine: 1, lot: outOfTurn },
      /Out of sequence/,
    );
    // A reason that is not on the master list is not a reason.
    await opRefused(
      `plants/${plantId}/machine-board/start`,
      'POST',
      { resource: cutId, machine: 1, lot: outOfTurn, reason: 'SEQ_BECAUSE' },
      /Out of sequence/,
    );
    const jumped = await asOp(`plants/${plantId}/machine-board/start`, 'POST', {
      resource: cutId,
      machine: 1,
      lot: outOfTurn,
      reason: 'SEQ_RUSH',
    });
    expect(jumped.outOfSequence).toBe(true);
    expect(jumped.message).toMatch(/sequence exception recorded/);

    // ---------- One lane, one run ----------
    await opRefused(
      `plants/${plantId}/machine-board/start`,
      'POST',
      { resource: cutId, machine: 1, lot: inTurn },
      /End the run already open on this machine first/,
    );
    const running = await asOp(cutLane);
    expect(running.running.lot_id).toBe(outOfTurn);
    expect(running.jobs.find((j: any) => j.lotId === outOfTurn).status).toBe('running');

    // ---------- What may be reported off a run ----------
    const end = (data: Record<string, unknown>) =>
      asOp(`plants/${plantId}/machine-board/end`, 'POST', {
        resource: cutId,
        machine: 1,
        ...data,
      });
    await opRefused(
      `plants/${plantId}/machine-board/end`,
      'POST',
      { resource: cutId, machine: 1, good: '0', reject: '0' },
      /Enter what came off this run/,
    );
    await opRefused(
      `plants/${plantId}/machine-board/end`,
      'POST',
      { resource: cutId, machine: 1, good: '9999', reject: '0' },
      /within the \d+ still open/,
    );
    await opRefused(
      `plants/${plantId}/machine-board/end`,
      'POST',
      { resource: cutId, machine: 1, good: '5', reject: '1' },
      /Choose a rejection reason/,
    );
    await opRefused(
      `plants/${plantId}/machine-board/end`,
      'POST',
      { resource: cutId, machine: 1, good: '5', reject: '0', reason: 'REJ_STITCH' },
      /rejection reason belongs with a rejected quantity/,
    );
    // Part of the batch leaves the operation open, which is the whole point of reporting
    // incrementally: a shift that ends mid-lot has recorded what it actually made.
    const part = await end({ good: '10', reject: '0' });
    expect(part.status).toBe('paused');
    const jumpedQuantity = outOfTurn === `${p}-WO1` ? 60 : 40;
    expect(part.open).toBe(jumpedQuantity - 10);
    await opRefused(
      `plants/${plantId}/machine-board/end`,
      'POST',
      { resource: cutId, machine: 1, good: '1', reject: '0' },
      /Nothing is running on this machine/,
    );
    const paused = await asOp(cutLane);
    expect(paused.running).toBe(null);
    const pausedRow = paused.jobs.find((j: any) => j.lotId === outOfTurn);
    expect(pausedRow.status).toBe('paused');
    expect(pausedRow.good).toBe(10);
    expect(pausedRow.open).toBe(jumpedQuantity - 10);

    // ---------- Cutting both lots to the end, with two pieces rejected ----------
    // One helper, because the rest is the same three taps each time: scan, start (with a reason
    // when the plan wanted another lot first), report.
    async function cut(lot: string, good: number, reject: number, reason = '') {
      const answer = await scan(cutId, 1, lot);
      await asOp(`plants/${plantId}/machine-board/start`, 'POST', {
        resource: cutId,
        machine: 1,
        lot,
        reason: answer.needsReason ? 'SEQ_SUPERVISOR' : '',
      });
      return await end({ good: String(good), reject: String(reject), reason });
    }
    const wo1Cut = await cut(`${p}-WO1`, outOfTurn === `${p}-WO1` ? 48 : 58, 2, 'REJ_STITCH');
    expect(wo1Cut.status).toBe('done');
    const wo2Cut = await cut(`${p}-WO2`, outOfTurn === `${p}-WO2` ? 30 : 40, 0);
    expect(wo2Cut.status).toBe('done');
    const cutDone = await asOp(cutLane);
    expect(cutDone.jobs.every((j: any) => j.status === 'done')).toBe(true);
    expect(cutDone.next).toBe(null);
    const wo1Row = cutDone.jobs.find((j: any) => j.lotId === `${p}-WO1`);
    expect(wo1Row.good).toBe(58);
    expect(wo1Row.reject).toBe(2);
    // Scanning a finished lot says so, rather than offering it again.
    expect((await scan(cutId, 1, `${p}-WO1`)).message).toMatch(/already finished/);

    // ---------- Rejects do not travel ----------
    // Packing may now start, and it may work the 58 that were cut well — not the 60 the plan
    // asked for. Nobody wrote 58 anywhere: it is the good quantity of the operation before.
    const ready = await asOp(packLane);
    const packRow = ready.jobs[0];
    expect(packRow.upstreamReady).toBe(true);
    expect(packRow.plannedQuantity).toBe(60);
    expect(packRow.inputQuantity).toBe(58);
    expect(packRow.open).toBe(58);
    expect((await scan(packId, Number(packJob.machine), `${p}-WO1`)).ok).toBe(true);

    // ---------- What the supervisor is left with ----------
    const asSupervisorLog = await (
      await withRateLimitRetry(() => asSupervisor(`plants/${plantId}/report-log`))
    ).json();
    expect(asSupervisorLog.remakes.length).toBe(1);
    expect(asSupervisorLog.remakes[0].lotId).toBe(`${p}-WO1`);
    expect(asSupervisorLog.remakes[0].quantity).toBe(2);
    expect(asSupervisorLog.remakes[0].reason).toBe('Stitch defect');
    expect(asSupervisorLog.remakes[0].reportedBy).toBe('Shift Operator');
    // Two starts were taken out of turn: the rush one and whichever the helper had to jump.
    expect(asSupervisorLog.exceptions.length).toBeGreaterThanOrEqual(1);
    expect(asSupervisorLog.exceptions.some((e: any) => e.reason === 'Rush order approved')).toBe(
      true,
    );
    // Nothing was released and no order was touched: a remake request is a reading of the
    // rejection, not a decision about it. The decision is a later milestone.
    expect(
      sql(
        `SELECT count(*) FROM production_orders WHERE site_id='${plantId}' AND order_no LIKE '${p}%'`,
      ),
    ).toBe('2');

    // ---------- Who may report ----------
    // The plant head reads the floor and reports nothing on it.
    expect((await asHead(cutLane)).status()).toBe(200);
    for (const [path, data] of [
      [`plants/${plantId}/machine-board/scan`, { resource: cutId, machine: 1, lot: `${p}-WO1` }],
      [`plants/${plantId}/machine-board/start`, { resource: cutId, machine: 1, lot: `${p}-WO1` }],
      [`plants/${plantId}/machine-board/end`, { resource: cutId, machine: 1, good: '1' }],
    ] as const)
      expect((await asHead(path, 'POST', data)).status(), path).toBe(403);
    // A machine of this plant read through another plant is not this operator's board.
    expect(
      (await asOperator(`plants/${otherId}/machine-board?resource=${cutId}&machine=1`)).status(),
    ).toBe(404);
    // And a plant the administrator may read, but which this machine does not belong to, says so
    // rather than showing an empty shift.
    expect(
      (await ok(`plants/${otherId}/machine-board?resource=${cutId}&machine=1`)).problems,
    ).toEqual(['That machine is not in this plant.']);

    // ---------- The operator's screen ----------
    // A green API is not a usable screen. This walks the one an operator actually taps.
    await openScreen(page, 'My machine');
    await page
      .getByRole('combobox', { name: 'Machine', exact: true })
      .selectOption({ label: 'CUT' });
    await expect(page.getByRole('heading', { name: 'My machine' })).toBeVisible();
    await expect(page.getByText(`REVISION ${live.revision}`)).toBeVisible();
    const myRows = page.locator('table tbody tr');
    await expect(myRows).toHaveCount(2);
    await expect(page.getByRole('cell', { name: `${p}-WO1`, exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: '58', exact: true }).first()).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Finished', exact: true }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Check this lot' })).toBeVisible();
    await page.screenshot({ path: '.local/ui-av13-3-my-machine.png', fullPage: true });

    await openScreen(page, 'Remakes & exceptions');
    await expect(page.getByRole('heading', { name: 'Remake requests' })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Stitch defect' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Started out of sequence' })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Rush order approved' }).first()).toBeVisible();
    await page.screenshot({ path: '.local/ui-av13-3-remakes.png', fullPage: true });
  } finally {
    for (const context of made.contexts) await context?.close();
    for (const identityId of made.identities)
      if (identityId)
        await request.delete(env.AUTH_URL + '/admin/realms/rare-os/users/' + identityId, {
          headers: kcHeaders,
        });
    sql(
      `DELETE FROM user_sites WHERE user_id IN ('${headId}','${operatorId}','${supervisorId}');
       DELETE FROM app_users WHERE id IN ('${headId}','${operatorId}','${supervisorId}');`,
    );
    for (const roleId of made.roles)
      sql(
        `DELETE FROM role_permissions WHERE role_id='${roleId}'; DELETE FROM roles WHERE id='${roleId}';`,
      );
    const items = `SELECT id FROM items WHERE code LIKE '${p}%'`,
      sites = `SELECT id FROM sites WHERE code LIKE '${p}%'`;
    sql(`DELETE FROM shift_jobs WHERE approval_id IN (SELECT id FROM shift_approvals WHERE site_id IN (${sites}));
      DELETE FROM shift_approvals WHERE site_id IN (${sites});
      DELETE FROM schedule_publications WHERE site_id IN (${sites});
      DELETE FROM plant_planning WHERE site_id IN (${sites});
      DELETE FROM planning_results WHERE item_id IN (${items});
      DELETE FROM stock_movements WHERE site_id IN (${sites});
      DELETE FROM stock_balances WHERE location_id IN (SELECT id FROM stock_locations WHERE site_id IN (${sites}));
      DELETE FROM stock_locations WHERE site_id IN (${sites});
      DELETE FROM production_orders WHERE site_id IN (${sites});
      DELETE FROM bom_lines WHERE bom_id IN (SELECT id FROM boms WHERE item_id IN (${items}));
      DELETE FROM boms WHERE item_id IN (${items});
      DELETE FROM routing_operations WHERE routing_id IN (SELECT id FROM routings WHERE site_id IN (${sites}));
      DELETE FROM routings WHERE site_id IN (${sites});
      DELETE FROM resources WHERE site_id IN (${sites});
      DELETE FROM calendar_shifts WHERE calendar_id IN (SELECT id FROM calendars WHERE site_id IN (${sites}));
      DELETE FROM calendars WHERE site_id IN (${sites});`);
  }
});
