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
test('AV-13.1 to AV-13.8 the approved shift, its paper, what a machine reports, the shift signed off, and what the next one inherits', async ({
  page,
  browser,
  request,
}) => {
  test.setTimeout(540000);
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

    // An empty floor screen has to say the reason it is empty, and it is the reason the API
    // gave. Before anything is approved there is no lane and no job to show; what these screens
    // must not do is explain that with a different, false fact -- that the plant has no
    // machines, or that an approved shift is holding nothing back. This plant has machines, and
    // there is no approved shift at all. Somebody reads these lines and walks somewhere.
    await openScreen(page, 'Live floor');
    await expect(page.getByText('No lane can be read until a shift is approved.')).toBeVisible();
    await expect(page.getByText('This plant has no machines yet.')).toHaveCount(0);
    await openScreen(page, 'My machine');
    await expect(
      page.getByText('No shift has been approved, so nothing is released to this machine.'),
    ).toBeVisible();
    await expect(
      page.getByText('Nothing is released to this machine in the approved shift.'),
    ).toHaveCount(0);
    await openScreen(page, 'Shift schedule');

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
    // A lot that is real but belongs to another lane is told which lane, rather than left to be
    // looked for a machine at a time. From LIVE, 30 Dec 2026: Inspection & Packing had two
    // machines, the job was on one, the scan on the other, and the refusal named neither.
    const elsewhere = await scan(packId, Number(packJob.machine), `${p}-WO2`);
    expect(elsewhere.ok).toBe(false);
    expect(elsewhere.message, elsewhere.message).toMatch(
      /not released to this machine\. Its next operation is \d+ · \S+ on .+ · \d+/,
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
    // A run that is still open has a start and no end, and claims no duration. The screen prints
    // "running" off exactly these three, so an open run must never offer a total to round.
    const openRow = running.jobs.find((j: any) => j.lotId === outOfTurn);
    expect(openRow.running).toBe(true);
    expect(openRow.startedAt).not.toBe(null);
    expect(openRow.endedAt).toBe(null);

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
    // Once the run is closed the operation can say how long it took. The number itself is not
    // asserted: this run lasted milliseconds, and a test that demanded minutes off it would be
    // racing the clock rather than checking the rule. What is asserted is that there is one
    // closed run, that it has both instants, and that they are the right way round.
    expect(pausedRow.running).toBe(false);
    expect(pausedRow.runs).toBe(1);
    expect(typeof pausedRow.minutes).toBe('number');
    expect(pausedRow.minutes).toBeGreaterThanOrEqual(0);
    expect(Date.parse(pausedRow.endedAt)).toBeGreaterThanOrEqual(Date.parse(pausedRow.startedAt));
    // And an operation nobody has touched says nothing rather than "no time taken".
    const untouched = paused.jobs.find((j: any) => j.lotId !== outOfTurn);
    expect(untouched.runs).toBe(0);
    expect(untouched.minutes).toBe(null);
    expect(untouched.startedAt).toBe(null);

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
    // Reporting part of a batch and finishing it later is two runs of one operation. The board
    // counts both, so the screen can say "over 2 runs" instead of passing a sum off as one.
    expect(cutDone.jobs.find((j: any) => j.lotId === outOfTurn).runs).toBe(2);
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

    // ---------- AV-13.4 a machine that stops ----------
    // The lane that still has work on it: WO1 is cut, packing is ready, and nothing is running.
    const packMachine = Number(packJob.machine);
    const stopPath = `plants/${plantId}/machine-board/stop`;
    const returnPath = `plants/${plantId}/machine-board/return`;
    const downBody = (extra: Record<string, string> = {}) => ({
      resource: packId,
      machine: String(packMachine),
      reason: 'DOWN_NEEDLE_BAR',
      minutes: '120',
      ...extra,
    });

    // A cause from the master list, of the right kind, and a guess somebody can plan around.
    await opRefused(stopPath, 'POST', downBody({ reason: 'DOWN_BECAUSE' }), /what stopped/);
    // On the list, but it is a rejection reason: the three kinds are not interchangeable.
    await opRefused(stopPath, 'POST', downBody({ reason: 'REJ_STITCH' }), /what stopped/);
    await opRefused(stopPath, 'POST', downBody({ minutes: '0' }), /whole minutes/);
    await opRefused(stopPath, 'POST', downBody({ minutes: '5000' }), /at most three days/);

    const down = await asOp(stopPath, 'POST', downBody());
    expect(down.message).toMatch(/cannot start a lot until its return is recorded/);
    // Nobody typed a length and nothing stored one. The row carries a clock, and the single
    // query the scheduler reads turns that clock into the minutes it has always planned around.
    expect(
      sql(`SELECT coalesce(minutes::text,'none') FROM downtime_events WHERE id='${down.id}'`),
    ).toBe('none');
    expect(
      sql(`SELECT round(greatest(coalesce(minutes, extract(epoch FROM (expected_return_at - started_at)) / 60), 0))
             FROM downtime_events WHERE id='${down.id}'`),
    ).toBe('120');
    expect(sql(`SELECT state FROM downtime_events WHERE id='${down.id}'`)).toBe('open');

    // Two tablets at one machine. The second one is told, not written.
    await opRefused(stopPath, 'POST', downBody(), /already reported down/);

    // ---------- What a stop costs the lane ----------
    const stoppedBoard = await asOp(packLane);
    expect(Number(stoppedBoard.stop.event_no)).toBe(down.eventNo);
    expect(stoppedBoard.stop.reason).toBe('Needle bar fault');
    const blocked = await scan(packId, packMachine, `${p}-WO1`);
    expect(blocked.ok).toBe(false);
    expect(blocked.message).toMatch(/reported down\. Record its return first/);
    await opRefused(
      `plants/${plantId}/machine-board/start`,
      'POST',
      { resource: packId, machine: packMachine, lot: `${p}-WO1` },
      /reported down\. Record its return first/,
    );
    // The lot is still perfectly good: the machine is what is wrong, so the cut lane is untouched.
    expect((await asOp(cutLane)).stop).toBe(null);

    // ---------- The supervisor's side ----------
    const stopsOf = async (as: typeof asSupervisor) =>
      await (await withRateLimitRetry(() => as(`plants/${plantId}/machine-stops`))).json();
    const listed = await stopsOf(asSupervisor);
    expect(listed.items.length).toBe(1);
    expect(listed.items[0].eventNo).toBe(down.eventNo);
    expect(listed.items[0].reason).toBe('Needle bar fault');
    expect(listed.items[0].machine).toBe(packMachine);
    expect(listed.items[0].reportedBy).toBe('Shift Operator');
    expect(listed.items[0].confirmedAt).toBe(null);
    expect(listed.items[0].overdue).toBe(false);
    // Reporting is the operator's; confirming is not.
    expect(
      (await opCall(`plants/${plantId}/machine-stops/${down.id}/confirm`, 'POST', {})).status(),
    ).toBe(403);
    const confirmPath = `plants/${plantId}/machine-stops/${down.id}/confirm`;
    const confirmed = await (
      await withRateLimitRetry(() => asSupervisor(confirmPath, 'POST', {}))
    ).json();
    expect(confirmed.message).toMatch(new RegExp(`DT-${down.eventNo} confirmed`));
    const twice = await withRateLimitRetry(() => asSupervisor(confirmPath, 'POST', {}));
    expect(twice.status()).toBe(400);
    expect((await twice.json()).error.message).toMatch(/already confirmed/);
    expect((await stopsOf(asSupervisor)).items[0].confirmedBy).toBe('Shift Supervisor');
    // Confirming is not fixing: the lane is still stopped.
    expect((await scan(packId, packMachine, `${p}-WO1`)).ok).toBe(false);

    // ---------- The guess running out is a question, not a return ----------
    // Age the stop by three hours so its own expected return is an hour in the past.
    sql(`UPDATE downtime_events
            SET started_at = now() - interval '3 hours', expected_return_at = now() - interval '1 hour'
          WHERE id='${down.id}'`);
    const overdue = (await stopsOf(asSupervisor)).items[0];
    expect(overdue.overdue).toBe(true);
    expect(overdue.downMinutes).toBeGreaterThanOrEqual(179);
    const stillDown = await scan(packId, packMachine, `${p}-WO1`);
    expect(stillDown.ok).toBe(false);
    expect(stillDown.message).toMatch(/reported down/);

    // ---------- The machine comes back ----------
    const backBody = { resource: packId, machine: String(packMachine) };
    const back = await asOp(returnPath, 'POST', backBody);
    expect(back.downMinutes).toBeGreaterThanOrEqual(179);
    expect(back.message).toMatch(/can start a lot again/);
    await opRefused(returnPath, 'POST', backBody, /Nothing is reported down on this machine/);
    expect(sql(`SELECT state FROM downtime_events WHERE id='${down.id}'`)).toBe('closed');
    // Still no stored duration, now that the clock holds a fact rather than a guess.
    expect(
      sql(`SELECT coalesce(minutes::text,'none') FROM downtime_events WHERE id='${down.id}'`),
    ).toBe('none');
    expect((await stopsOf(asSupervisor)).items.length).toBe(0);
    const reopened = await asOp(packLane);
    expect(reopened.stop).toBe(null);
    expect((await scan(packId, packMachine, `${p}-WO1`)).ok).toBe(true);
    // A machine that is back cannot be confirmed down any more.
    const late = await withRateLimitRetry(() => asSupervisor(confirmPath, 'POST', {}));
    expect(late.status()).toBe(400);
    expect((await late.json()).error.message).toMatch(/already back/);

    // ---------- Who may stop a machine ----------
    // The plant head reads every stop on the floor and records none of them.
    expect((await asHead(`plants/${plantId}/machine-stops`)).status()).toBe(200);
    for (const [path, data] of [
      [stopPath, downBody()],
      [returnPath, backBody],
      [confirmPath, {}],
    ] as const)
      expect((await asHead(path, 'POST', data)).status(), path).toBe(403);
    // And a stop is read through the plant that owns the machine, not through any other: the
    // operator may read stops, but only at the plant they are posted to.
    expect((await asOperator(`plants/${plantId}/machine-stops`)).status()).toBe(200);
    expect((await asOperator(`plants/${otherId}/machine-stops`)).status()).toBe(404);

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

    // ---------- AV-13.6 the tablet this screen is actually used on ----------
    // 1280x800 is the plant tablet. Everything below is measured at that size and the viewport is
    // put back afterwards, because the rest of this spec photographs screens at the default one.
    const deskTop = page.viewportSize()!;
    await page.setViewportSize({ width: 1280, height: 800 });
    // Two collectors, because they answer different questions. A pageerror is a script that threw
    // -- always our fault. A console error can also be the browser reporting a request that could
    // not leave the machine, which is exactly what the offline step below causes on purpose.
    const threw: string[] = [];
    const logged: string[] = [];
    page.on('pageerror', (e) => threw.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') logged.push(m.text());
    });

    // The lens holds its box before any camera opens, so tapping it does not move every other
    // control out from under the operator's thumb.
    await expect(page.getByText('Rear camera · reads the lot id only')).toBeVisible();

    // The camera itself cannot be driven here: there is no camera on a CI machine and reading a
    // QR code is the browser's capability, not ours. What is ours is what a tablet without it is
    // told, and that is the case most plants will actually meet. Taking the capability away makes
    // the test take that path, instead of leaving it to whatever the runner happens to support.
    await page.evaluate(() => {
      delete (window as unknown as Record<string, unknown>).BarcodeDetector;
    });
    await page.getByRole('button', { name: 'Open the rear camera' }).click();
    // And it names what still works rather than what failed.
    await expect(
      page.getByText(
        'This browser cannot read a QR code from the camera. Pick the lot below, or type the id from the slip.',
      ),
    ).toBeVisible();

    // The second way in is the lots this machine is holding. Every lot on CUT is finished by now,
    // so the list offers none -- a finished lane must not look like it has work waiting.
    const pick = page.getByLabel('Or pick the lot on this machine');
    await expect(pick.locator('option')).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Check this lot' })).toBeDisabled();

    // The third way in, for the lot whose slip went missing: typing the id. It is behind a fold,
    // because on a tablet it is the rarest of the three and it is the only one with a keyboard.
    // Located by class, not by role: Chromium gives a <details> no accessible name of its own --
    // the <summary> is exposed inside it as a plain node, so getByRole('group', {name}) finds
    // nothing. The page snapshot in the failed run said so outright.
    const manual = page.locator('details.scan-manual');
    await page.getByText('Type the lot id instead').click();
    await manual.getByLabel('Lot code').fill(`${p}-WO1`);
    await manual.getByRole('button', { name: 'Check this id' }).click();
    await expect(page.getByText(/already finished/)).toBeVisible();

    // Every control an operator taps, measured. 44 px is the smallest target either platform
    // guideline calls reliable, and this screen is used standing, often through a glove.
    const smallTargets: string[] = [];
    for (const control of await page
      .locator('section.floor-touch button, section.floor-touch summary')
      .all()) {
      if (!(await control.isVisible())) continue;
      const box = await control.boundingBox();
      if (box && box.height < 44)
        smallTargets.push(`${((await control.textContent()) ?? '').trim()} — ${box.height}px`);
    }
    expect(smallTargets, 'every control on the operator screen is at least 44 px tall').toEqual([]);
    await page.screenshot({ path: '.local/ui-av13-6-tablet.png', fullPage: true });
    expect(logged, 'the tablet journey logs no error of its own').toEqual([]);

    // Now the network goes. A plant's wifi drops behind a stack of mattresses, and until AV-13.6
    // the operator was shown the browser's own "Failed to fetch" -- which says nothing about the
    // one thing they have to decide: whether what they just did was recorded.
    await page.context().setOffline(true);
    await manual.getByRole('button', { name: 'Check this id' }).click();
    await expect(
      page.getByText(
        'This tablet has no network, so nothing was sent. Try again when the signal comes back.',
      ),
    ).toBeVisible();
    await page.context().setOffline(false);
    // A dropped request is not a crash: nothing threw, offline included.
    expect(threw, 'the tablet journey raises no script error').toEqual([]);
    await page.setViewportSize(deskTop);

    // AV-13.4 on the same screen: the two taps an operator has when the machine stops, and the
    // banner that replaces everything else until somebody records it back.
    await page.getByLabel('What stopped it').selectOption({ label: 'Needle bar fault' });
    await page.getByRole('button', { name: 'Report this machine down' }).click();
    await expect(
      page.getByRole('heading', { name: /This machine is down · DT-\d+/ }),
    ).toBeVisible();
    await expect(page.getByText(/Needle bar fault\. Expected back by/)).toBeVisible();
    await expect(page.getByText(/not yet confirmed/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Report this machine down' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Check this lot' })).toHaveCount(0);
    await page.screenshot({ path: '.local/ui-av13-4-machine-down.png', fullPage: true });

    // What the supervisor is looking at while that lane stands still.
    await openScreen(page, 'Machine stops');
    await expect(page.getByRole('heading', { name: 'Machine stops' })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Needle bar fault' })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'CUT · 1' })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'No', exact: true })).toBeVisible();
    // Said the way a supervisor would say it, not as the engine's two decimals.
    await expect(
      page.getByRole('cell', { name: /^(just now|\d+ min|\d+ h \d\d min)$/ }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Confirm' })).toBeVisible();
    await page.screenshot({ path: '.local/ui-av13-4-machine-stops.png', fullPage: true });

    // And the return, which is the only thing that gives the lane back.
    await openScreen(page, 'My machine');
    await page
      .getByRole('combobox', { name: 'Machine', exact: true })
      .selectOption({ label: 'CUT' });
    await expect(
      page.getByRole('heading', { name: /This machine is down · DT-\d+/ }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'The machine is back' }).click();
    await expect(page.getByRole('button', { name: 'Report this machine down' })).toBeVisible();
    await expect(page.getByRole('heading', { name: /This machine is down/ })).toHaveCount(0);
    await openScreen(page, 'Machine stops');
    await expect(page.getByText('Every machine on this floor is running.')).toBeVisible();

    await openScreen(page, 'Remakes & exceptions');
    await expect(page.getByRole('heading', { name: 'Remake requests' })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Stitch defect' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Started out of sequence' })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Rush order approved' }).first()).toBeVisible();
    await page.screenshot({ path: '.local/ui-av13-3-remakes.png', fullPage: true });

    // ---------- AV-13.4 (step 2) a confirmed stop asks the planner for a new plan ----------
    const otherPack = packMachine === 1 ? 2 : 1;
    const otherPackLane = `plants/${plantId}/machine-board?resource=${packId}&machine=${otherPack}`;
    const inbox = `plants/${plantId}/replan-requests`;

    // The stop confirmed above already asked its question. Confirming is the asking, and the
    // question stays asked even though that machine has since come back: the time it lost is
    // real either way, and only a person decides what to do about it.
    const inboxFirst = await ok(inbox);
    expect(inboxFirst.items.length).toBe(1);
    expect(inboxFirst.items[0].state).toBe('open');
    expect(Number(inboxFirst.items[0].event_no)).toBe(down.eventNo);
    expect(Number(inboxFirst.items[0].baseline_revision)).toBe(Number(live.revision));
    expect(Number(inboxFirst.items[0].baseline_events)).toBeGreaterThan(0);
    expect(inboxFirst.items[0].raised_by_name).toBe('Shift Supervisor');

    // Now a stop on the lane that still has work waiting on it: WO1 is cut and not yet packed.
    const electrical = await asOp(stopPath, 'POST', downBody({ reason: 'DOWN_ELECTRICAL' }));
    const raised = await (
      await withRateLimitRetry(() =>
        asSupervisor(`plants/${plantId}/machine-stops/${electrical.id}/confirm`, 'POST', {}),
      )
    ).json();
    expect(raised.message).toMatch(/Re-plan request \d+ is with the planner/);
    const both = await ok(inbox);
    expect(both.items.length).toBe(2);
    const request = both.items.find((r: any) => Number(r.event_no) === electrical.eventNo);

    // The proposal. Nothing was stored when the stop was confirmed: this is replayed now, from
    // the approved revision, what has been reported, and the lane that is out.
    const proposal = await ok(`${inbox}/${request.id}`);
    expect(proposal.problems).toEqual([]);
    expect(proposal.against.revision).toBe(Number(live.revision));
    expect(
      proposal.changes.map((c: any) => [c.kind, c.lotId, c.sequence, c.fromMachine, c.toMachine]),
    ).toEqual([['moved', `${p}-WO1`, 20, packMachine, otherPack]]);
    // The cutting is finished, so the replay leaves it alone: only what the stop forces moves.
    expect(proposal.summary.unchanged).toBe(2);
    // A proposal is what the floor needs **now**, so both open requests draw the same one. What
    // they must agree on is the move itself; `now` is the moment each replay ran and differs
    // between them by definition. Comparing it asserted that two reads landed in the same second,
    // which is not the claim -- and it failed the first time they straddled one.
    const sameMove = (rows: any[]) => rows.map(({ now: _ran, ...rest }: any) => rest);
    expect(sameMove((await ok(`${inbox}/${inboxFirst.items[0].id}`)).changes)).toEqual(
      sameMove(proposal.changes),
    );

    // ---------- Accepting a proposal the floor has moved past ----------
    // The planner is holding a proposal drawn against one revision and one entry count. Somebody
    // approves a fresh shift while they read it, and Accept must refuse: what is on their screen
    // is a plan for a plant that has changed underneath it.
    const fresh = await ok(`plants/${plantId}/shift-approvals`, 'POST', {
      date: day(0),
      shift: 1,
    });
    expect(Number(fresh.revision)).toBe(Number(live.revision) + 1);
    await rejected(
      `${inbox}/${request.id}/accept`,
      'POST',
      { revision: proposal.against.revision, events: proposal.against.events },
      400,
      /out of date/,
    );
    // Re-approving is not a way of losing what the floor reported, either: the entries belong to
    // the shift, not to the revision that happened to be current when they were made.
    const afterApprove = await asOp(cutLane);
    expect(Number(afterApprove.approval.revision)).toBe(Number(fresh.revision));
    expect(afterApprove.jobs.find((j: any) => j.lotId === `${p}-WO1`).good).toBe(58);
    expect(afterApprove.jobs.every((j: any) => j.status === 'done')).toBe(true);

    const redrawn = await ok(`${inbox}/${request.id}`);
    expect(redrawn.against.revision).toBe(Number(fresh.revision));
    const accepted = await ok(`${inbox}/${request.id}/accept`, 'POST', {
      revision: redrawn.against.revision,
      events: redrawn.against.events,
    });
    expect(Number(accepted.revision)).toBe(Number(fresh.revision) + 1);
    expect(accepted.message).toMatch(/approved from this proposal/);
    // Answered once.
    await rejected(
      `${inbox}/${request.id}/accept`,
      'POST',
      { revision: redrawn.against.revision, events: redrawn.against.events },
      400,
      /already been answered/,
    );
    expect((await ok(inbox)).items.find((r: any) => r.id === request.id).state).toBe('accepted');

    // ---------- What the floor sees after a re-plan ----------
    // The work moved to the machine that is running, and what was already reported is still
    // reported: a re-plan must never ask the floor to make what it has already made.
    const movedTo = await asOp(otherPackLane);
    expect(Number(movedTo.approval.revision)).toBe(Number(accepted.revision));
    expect(movedTo.jobs.map((j: any) => j.lotId)).toEqual([`${p}-WO1`]);
    expect(movedTo.jobs[0].inputQuantity).toBe(58);
    expect(movedTo.jobs[0].upstreamReady).toBe(true);
    expect((await asOp(packLane)).jobs.length).toBe(0);
    expect((await scan(packId, otherPack, `${p}-WO1`)).ok).toBe(true);
    expect((await scan(packId, packMachine, `${p}-WO1`)).message).toMatch(/reported down/);

    // ---------- A proposal that changes nothing, and a refusal with a reason ----------
    await asOp(returnPath, 'POST', backBody);
    const cutDown = await asOp(stopPath, 'POST', {
      resource: cutId,
      machine: '1',
      reason: 'DOWN_CHANGEOVER',
      minutes: '60',
    });
    await withRateLimitRetry(() =>
      asSupervisor(`plants/${plantId}/machine-stops/${cutDown.id}/confirm`, 'POST', {}),
    );
    const quiet = (await ok(inbox)).items.find((r: any) => Number(r.event_no) === cutDown.eventNo);
    const quietProposal = await ok(`${inbox}/${quiet.id}`);
    // Everything that machine was asked to do is already done, so there is nothing to re-plan.
    expect(quietProposal.changes).toEqual([]);
    await rejected(
      `${inbox}/${quiet.id}/accept`,
      'POST',
      { revision: quietProposal.against.revision, events: quietProposal.against.events },
      400,
      /changes nothing/,
    );
    await rejected(`${inbox}/${quiet.id}/dismiss`, 'POST', { reason: '  ' }, 400, /Say why/);
    const left = await ok(`${inbox}/${quiet.id}/dismiss`, 'POST', {
      reason: 'That machine has nothing left to do this shift',
    });
    expect(left.message).toMatch(/left as it is/);
    const answered = (await ok(inbox)).items.find((r: any) => r.id === quiet.id);
    expect(answered.state).toBe('dismissed');
    expect(answered.dismiss_reason).toBe('That machine has nothing left to do this shift');
    // Dismissing writes no revision: the floor keeps working to the one it has.
    expect(Number((await asOp(cutLane)).approval.revision)).toBe(Number(accepted.revision));

    // ---------- Who may answer a re-plan request ----------
    // Reading the inbox is the floor's; answering it is the planner's, and it is the same right
    // that approves a shift in the first place.
    expect((await asSupervisor(inbox)).status()).toBe(200);
    expect((await asHead(inbox)).status()).toBe(200);
    for (const as of [asSupervisor, asHead, asOperator])
      expect(
        (
          await withRateLimitRetry(() =>
            as(`${inbox}/${inboxFirst.items[0].id}/accept`, 'POST', { revision: 1, events: 0 }),
          )
        ).status(),
      ).toBe(403);
    expect(
      (
        await withRateLimitRetry(() =>
          asSupervisor(`${inbox}/${inboxFirst.items[0].id}/dismiss`, 'POST', { reason: 'no' }),
        )
      ).status(),
    ).toBe(403);
    expect((await asOperator(`plants/${otherId}/replan-requests`)).status()).toBe(404);

    // Dismissing answered the question, not the breakdown: that machine is still standing still
    // until the floor records it back.
    expect((await asOp(cutLane)).stop.reason).toBe('Changeover');
    await asOp(returnPath, 'POST', { resource: cutId, machine: '1' });

    // ---------- The planner's screen ----------
    await openScreen(page, 'Re-plan requests');
    await expect(page.getByRole('heading', { name: 'Re-plan requests' })).toBeVisible();
    await expect(
      page.getByRole('cell', { name: `RQ-${Number(request.request_no)}` }),
    ).toBeVisible();
    await expect(
      page.getByRole('cell', { name: `Revision ${accepted.revision} · Main Admin` }),
    ).toBeVisible();
    await expect(
      page.getByRole('cell', {
        name: 'Left as it is · That machine has nothing left to do this shift',
      }),
    ).toBeVisible();
    // The one question still waiting is the one the screen opens on.
    await expect(
      page.getByRole('heading', {
        name: new RegExp(`RQ-${Number(inboxFirst.items[0].request_no)}`),
      }),
    ).toBeVisible();
    await expect(page.getByText(/REVISION \d+ · \d+ ENTRIES/)).toBeVisible();
    await page.screenshot({ path: '.local/ui-av13-4-replan.png', fullPage: true });

    // A planner may also say no, and has to say why.
    await expect(page.getByRole('button', { name: 'Leave it' })).toBeDisabled();
    await page
      .getByLabel('Or leave the schedule as it is, because')
      .fill('The shift ends before it matters');
    await page.getByRole('button', { name: 'Leave it' }).click();
    await expect(page.getByRole('status')).toContainText('left as it is');
    await expect(
      page.getByRole('cell', { name: 'Left as it is · The shift ends before it matters' }),
    ).toBeVisible();
    expect((await ok(inbox)).items.every((r: any) => r.state !== 'open')).toBe(true);

    // ---------- AV-13.4 (step 3) the paper a re-plan made wrong ----------
    // Pack part of the lot, then stop that machine with the rest of it still open. This is the
    // split the whole milestone is built around: half a lot exists, half does not.
    expect((await scan(packId, otherPack, `${p}-WO1`)).ok).toBe(true);
    await asOp(`plants/${plantId}/machine-board/start`, 'POST', {
      resource: packId,
      machine: otherPack,
      lot: `${p}-WO1`,
    });
    const packed = await asOp(`plants/${plantId}/machine-board/end`, 'POST', {
      resource: packId,
      machine: otherPack,
      good: '20',
      reject: '0',
    });
    expect(packed.status).toBe('paused');
    expect(packed.open).toBe(38);

    const packDown = await asOp(stopPath, 'POST', {
      resource: packId,
      machine: String(otherPack),
      reason: 'DOWN_NEEDLE_BAR',
      minutes: '240',
    });
    await withRateLimitRetry(() =>
      asSupervisor(`plants/${plantId}/machine-stops/${packDown.id}/confirm`, 'POST', {}),
    );
    const splitRequest = (await ok(inbox)).items.find(
      (r: any) => Number(r.event_no) === packDown.eventNo,
    );
    const splitProposal = await ok(`${inbox}/${splitRequest.id}`);
    expect(
      splitProposal.changes.map((c: any) => [c.kind, c.lotId, c.segment, c.done, c.remaining]),
    ).toEqual([['split', `${p}-WO1`, `${p}-WO1~R1`, 20, 38]]);
    const splitAccepted = await ok(`${inbox}/${splitRequest.id}/accept`, 'POST', {
      revision: splitProposal.against.revision,
      events: splitProposal.against.events,
    });

    // What was made stays where it was made and reads as finished; the rest is a lot of its own
    // on the machine that is running, and it carries its parent's name.
    const madeHere = await asOp(
      `plants/${plantId}/machine-board?resource=${packId}&machine=${otherPack}`,
    );
    expect(madeHere.jobs.map((j: any) => [j.lotId, j.plannedQuantity, j.good, j.status])).toEqual([
      [`${p}-WO1`, 20, 20, 'done'],
    ]);
    const restOf = await asOp(packLane);
    expect(
      restOf.jobs.map((j: any) => [j.lotId, j.parentLot, j.plannedQuantity, j.status]),
    ).toEqual([[`${p}-WO1~R1`, `${p}-WO1`, 38, 'waiting']]);
    expect(restOf.jobs[0].inputQuantity).toBe(38);

    // ---------- Which paper that made wrong ----------
    const paper = `plants/${plantId}/slip-reprints`;
    const toReissue = await ok(paper);
    expect(Number(toReissue.approval.revision)).toBe(Number(splitAccepted.revision));
    expect(toReissue.previous).toBe(Number(splitProposal.against.revision));
    expect(
      toReissue.items.map((i: any) => [i.lotId, i.kind, i.wasQuantity, i.nowQuantity]),
    ).toEqual([
      [`${p}-WO1`, 'quantity', 58, 20],
      [`${p}-WO1~R1`, 'new', null, 38],
    ]);
    expect(toReissue.items.every((i: any) => i.done === false)).toBe(true);
    expect(toReissue.summary).toEqual({ total: 2, toPrint: 2, toCollect: 0 });
    // The lot that only moved machine in the earlier re-plan is not in this list: a slip has
    // never carried a machine number, so moving work between lanes changes no paper at all.
    expect(toReissue.items.some((i: any) => i.kind === 'route')).toBe(false);

    // Reading the list is the floor's; reissuing is the planner's or the supervisor's.
    expect((await asOperator(paper)).status()).toBe(200);
    expect(
      (await opCall(paper, 'POST', { lots: [`${p}-WO1`] })).status(),
      'an operator does not hand out instructions',
    ).toBe(403);
    await rejected(paper, 'POST', { lots: [] }, 400, /Choose which paper/);
    await rejected(paper, 'POST', { lots: [`${p}-WO9`] }, 400, /nothing to reissue/);

    // ---------- The planner hands out the corrected paper ----------
    await openScreen(page, 'Shift schedule');
    await expect(
      page.getByRole('heading', { name: 'Paper the last re-plan made wrong' }),
    ).toBeVisible();
    await expect(
      page.getByText(new RegExp(`Replace the slip for ${p}-WO1: it says 58, the plan now says 20`)),
    ).toBeVisible();
    await expect(
      page.getByText(new RegExp(`New slip: ${p}-WO1~R1 is the remainder of ${p}-WO1, 38 to make`)),
    ).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Not yet' }).first()).toBeVisible();
    await page.screenshot({ path: '.local/ui-av13-4-reissue.png', fullPage: true });

    // Recording the reissue and drawing the paper are one act: the print preview is what opens.
    await page.getByRole('button', { name: 'Reissue 2 slip(s)' }).click();
    const slips = page.getByRole('dialog', { name: 'Lot slips' });
    await expect(slips).toBeVisible();
    await expect(slips.getByText(`${p}-WO1~R1`, { exact: true })).toBeVisible();
    // Two slips, each carrying the revision in its footer: the one for what was made here and
    // the one for the remainder.
    await expect(slips.getByText(new RegExp(`revision ${splitAccepted.revision}`))).toHaveCount(2);
    await expect(slips.getByText('20 planned')).toBeVisible();
    await expect(slips.getByText('38 planned')).toBeVisible();
    await page.screenshot({ path: '.local/ui-av13-4-reissued-slips.png', fullPage: true });
    await slips.getByRole('button', { name: 'Close preview' }).click();

    // And it is recorded, once: reissuing the same paper again is the same paper.
    const after = await ok(paper);
    expect(after.items.every((i: any) => i.done === true)).toBe(true);
    expect(after.outstanding).toBe(0);
    expect(after.recorded.map((r: any) => r.lot_id).sort()).toEqual(
      [`${p}-WO1`, `${p}-WO1~R1`].sort(),
    );
    expect(after.recorded.every((r: any) => r.printed_by_name === 'Main Admin')).toBe(true);
    const sameAgain = await ok(paper, 'POST', { lots: [`${p}-WO1`, `${p}-WO1~R1`] });
    expect(sameAgain.message).toMatch(/0 slip\(s\) recorded as reissued[\s\S]*2 already were/);

    // ---------- AV-13.5 the floor as it runs, and the shift as it ends ----------
    // The pack machine is still down, nothing has been reported on it since, and half a lot
    // exists. That is the most awkward state this shift reaches, which is why the two readings
    // are taken here rather than on a tidy fixture.
    const floorPath = `plants/${plantId}/live-floor`;
    const reportPath = `plants/${plantId}/shift-report`;

    const nowOnFloor = await ok(floorPath);
    expect(Number(nowOnFloor.approval.revision)).toBe(Number(splitAccepted.revision));
    // Every lane of the plant is on the screen: one cutting machine and two packing ones.
    expect(nowOnFloor.lanes.length).toBe(3);
    expect(nowOnFloor.counts.lanes).toBe(3);
    // Worst first. The machine somebody reported down is the first row, and it is not also
    // called silent: a lane already reported down is a lane somebody knows about.
    expect(nowOnFloor.lanes[0].state).toBe('down');
    expect(nowOnFloor.lanes[0].machine).toBe(otherPack);
    expect(Number(nowOnFloor.lanes[0].stop.eventNo)).toBe(Number(packDown.eventNo));
    expect(nowOnFloor.counts.down).toBe(1);
    expect(
      nowOnFloor.lanes.every((l: any) =>
        ['down', 'silent', 'running', 'idle', 'done', 'no_work'].includes(l.state),
      ),
      'every lane is in exactly one state',
    ).toBe(true);
    // The floor talks in lots, so the whole lot is there too, and the remainder carries its
    // parent's name rather than appearing as a lot nobody ordered.
    expect(nowOnFloor.lots.map((l: any) => l.parentLot).sort()).toEqual(
      [`${p}-WO1`, `${p}-WO2`].sort(),
    );

    const firstReading = await ok(reportPath);
    const addsUp = (r: any) =>
      Number(r.totals.planned) ===
      Number(r.totals.completed) + Number(r.totals.partlyDone) + Number(r.totals.notStarted);
    expect(firstReading.reconciles, JSON.stringify(firstReading.totals)).toBe(true);
    expect(addsUp(firstReading)).toBe(true);
    expect(firstReading.totals.planned).toBe(firstReading.rows.length);
    expect(firstReading.rows.some((r: any) => r.lotId === `${p}-WO1~R1`)).toBe(true);
    // What was made on the stopped machine reads as finished and is not carried; what is left
    // of the lot is exactly what the next shift inherits.
    expect(firstReading.rows.find((r: any) => r.lotId === `${p}-WO1`).state).toBe('completed');
    expect(firstReading.carry.rows.some((r: any) => r.lotId === `${p}-WO1`)).toBe(false);
    expect(firstReading.carry.rows.some((r: any) => r.lotId === `${p}-WO1~R1`)).toBe(true);
    expect(firstReading.confirmationState).toEqual({ state: 'none', since: 0 });

    // Reading the floor is the supervisor's, the planner's and the plant head's. Signing the
    // shift off is the planner's alone: a supervisor closes runs, they do not say the figures
    // may go upstream.
    expect((await asHead(reportPath)).status()).toBe(200);
    expect((await asSupervisor(floorPath)).status()).toBe(200);
    expect((await asSupervisor(`${reportPath}/confirm`, 'POST', { note: '' })).status()).toBe(403);
    expect((await opCall(`${reportPath}/confirm`, 'POST', { note: '' })).status()).toBe(403);
    // And through their own plant only.
    expect((await asSupervisor(`plants/${otherId}/shift-report`)).status()).toBe(404);

    // ---------- The supervisor walks the floor ----------
    // This one test now drives five milestones through a single sign-in, which is more than the
    // 180-a-minute an ordinary session is allowed. Every API call here waits a 429 out
    // (`withRateLimitRetry`), but the browser's own fetches cannot -- and a screen that is
    // refused its reading shows what it had before. So the window is given room first: this call
    // returns only once the session has quota again, and the screens below then fit inside it.
    const roomToRead = async () => {
      const r = await call('dashboard');
      // draft-8, as express-rate-limit writes it: `RateLimit: "default"; r=123; t=45` -- what is
      // left of the quota, and in how many seconds the window turns. The spaces matter: a regex
      // without them matches nothing, and a gate that cannot read the header must say so rather
      // than assume there is room, which is exactly how the first version of this passed while
      // doing nothing at all.
      const header = r.headers()['ratelimit'] ?? '';
      // Two limiters can each append a policy, so read every one and take the tightest: the
      // least quota left, and the longest wait until a window turns.
      const all = (field: string) =>
        [...header.matchAll(new RegExp(`;\\s*${field}=(\\d+)`, 'g'))].map((m) => Number(m[1]));
      const quotas = all('r');
      const resets = all('t');
      const left = quotas.length ? Math.min(...quotas) : NaN;
      const turns = resets.length ? Math.max(...resets) : NaN;
      if (Number.isNaN(left)) {
        console.warn(`[rate-limit] no quota in the RateLimit header: ${JSON.stringify(header)}`);
        return;
      }
      if (left >= 40) return;
      const wait = (Number.isNaN(turns) ? 60 : turns) + 1;
      console.warn(`[rate-limit] ${left} left on this session; waiting ${wait}s`);
      await new Promise((done) => setTimeout(done, wait * 1000));
    };
    await roomToRead();
    await openScreen(page, 'Live floor');
    await expect(page.getByRole('heading', { name: 'Live floor' })).toBeVisible();
    await expect(page.getByText('Machines down')).toBeVisible();
    await expect(page.getByText('Nothing reported in 30 min')).toBeVisible();
    await expect(page.getByRole('cell', { name: /^Down ·/ })).toBeVisible();
    await expect(page.getByText(/^Read at \d{1,2}:\d{2}/)).toBeVisible();
    // Refreshing takes the module off the page for a moment. What the reader chose has to
    // survive it: a planner who presses Refresh and is silently moved to another plant is
    // reading figures that belong to somebody else's floor.
    // Refreshing takes the whole module off the page and puts it back, so for a moment there is
    // no picker and no table. Anything asserted straight after the click reads the screen on its
    // way out and passes on it, and the photograph then keeps a half-loaded page as the evidence
    // that the screen works. `networkidle` does not help: right after the click the page is
    // momentarily idle, so it resolves before the new fetches have even started. The one signal
    // that cannot be early is the screen's own re-read landing.
    const reread = page.waitForResponse(
      (r) => r.url().includes('/live-floor') && r.status() === 200,
    );
    await page.getByRole('button', { name: '↻ Refresh' }).click();
    await reread;
    await expect(page.getByLabel('Plant')).toHaveValue(plantId);
    await expect(page.getByRole('cell', { name: /^Down ·/ })).toBeVisible();
    await page.screenshot({ path: '.local/ui-av13-5-live-floor.png', fullPage: true });

    // ---------- The planner signs the shift off ----------
    await roomToRead();
    await openScreen(page, 'Shift report');
    await expect(page.getByRole('heading', { name: 'Shift report' })).toBeVisible();
    await expect(page.getByText('Operations planned')).toBeVisible();
    // A quantity summed over a route is not a count of things made, and 118 on a screen with no
    // other word for it is read as 118 mattresses.
    await expect(page.getByText('Good, all steps')).toBeVisible();
    await expect(page.getByText(/counted three times/)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Ready for upload' })).toBeVisible();
    await expect(page.getByText('Nobody has confirmed this shift yet.')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'To carry into the next shift' })).toBeVisible();
    await expect(page.getByText(/^1 operation on 1 lot, 38 still to make\./)).toBeVisible();
    // Nothing on this screen says the figures do not add up, because they do.
    await expect(page.getByText(/do not add up/)).toHaveCount(0);
    // Every operation says how long it took. The runs of this shift lasted seconds, so what is
    // checked is that the column is there and that an operation that was actually run reports a
    // duration in words rather than an empty cell -- not what the number is.
    await expect(page.getByRole('columnheader', { name: 'Time taken' })).toBeVisible();
    await expect(
      page.getByRole('cell', { name: /under a minute|\d+ min|^running$/ }).first(),
    ).toBeVisible();
    await page.screenshot({ path: '.local/ui-av13-5-shift-report.png', fullPage: true });

    await page.getByLabel('Note (optional)').fill('Two lots carried to B shift');
    await page.getByRole('button', { name: 'Confirm this shift' }).click();
    await expect(page.getByText(/Shift confirmed at \d+ entries/)).toBeVisible();
    await expect(page.getByText(/Nothing has been reported since/)).toBeVisible();
    await expect(page.getByText('CONFIRMED', { exact: true })).toBeVisible();
    await page.screenshot({ path: '.local/ui-av13-5-confirmed.png', fullPage: true });

    const signed = await ok(reportPath);
    expect(signed.confirmationState).toEqual({ state: 'confirmed', since: 0 });
    expect(signed.confirmation.note).toBe('Two lots carried to B shift');
    expect(signed.confirmation.confirmed_by_name).toBe('Main Admin');
    expect(signed.history.length).toBe(1);
    expect(Number(signed.history[0].operations)).toBe(signed.totals.planned);
    // Confirming again with nothing reported in between is the same confirmation.
    await rejected(`${reportPath}/confirm`, 'POST', { note: '' }, 400, /already confirmed/i);

    // ---------- And then the floor reports again ----------
    // The signature does not quietly follow the shift. It becomes a statement about a shift that
    // no longer exists, and the screen says so instead of printing a figure nobody signed.
    const remainder = `${p}-WO1~R1`;
    expect((await scan(packId, Number(packJob.machine), remainder)).ok).toBe(true);
    await asOp(`plants/${plantId}/machine-board/start`, 'POST', {
      resource: packId,
      machine: Number(packJob.machine),
      lot: remainder,
    });
    await asOp(`plants/${plantId}/machine-board/end`, 'POST', {
      resource: packId,
      machine: Number(packJob.machine),
      good: '10',
      reject: '0',
    });

    const stale = await ok(reportPath);
    expect(stale.confirmationState).toEqual({ state: 'stale', since: 1 });
    expect(stale.reconciles, JSON.stringify(stale.totals)).toBe(true);
    expect(addsUp(stale)).toBe(true);
    expect(stale.rows.find((r: any) => r.lotId === remainder).state).toBe('partly_done');
    // What was signed is still exactly what was signed: nothing was rewritten behind the planner.
    expect(Number(stale.history[0].entries)).toBe(Number(signed.confirmation.entries));
    expect(Number(stale.history[0].completed)).toBe(Number(signed.history[0].completed));

    // The planner left this screen open while the floor reported. Nothing moves under their
    // eyes: the next reading is the one that says the signature is on a shift that has moved
    // on, and they come back to the screen to take it.
    await roomToRead();
    await openScreen(page, 'Live floor');
    await openScreen(page, 'Shift report');
    await expect(page.getByText('1 ENTRY SINCE')).toBeVisible();
    await expect(page.getByText(/1 entry has been reported since/)).toBeVisible();
    await page.screenshot({ path: '.local/ui-av13-5-stale.png', fullPage: true });

    // Reading them again and signing again is allowed, and writes a second row rather than
    // changing the first.
    const signedAgain = await ok(`${reportPath}/confirm`, 'POST', {
      note: 'Read again at 10 packed',
    });
    expect(signedAgain.message).toMatch(/Ready for upload/);
    // ---------- AV-13.7 (step 2) a move on a shift that has started is a proposal ----------
    // This comes before step 1 on purpose: step 1 closes WO2, and a plant with one open order has
    // nothing left to re-sequence. Everything above has been reported against this shift, so
    // re-sequencing the plant now would take a half-finished operation out of somebody's hands.
    // AV-9's move committed on the spot. From here it asks.
    // Two orders nobody has touched. Until AV-13.9 this plant had only the two the floor was
    // working on, and a planner re-sequencing a plant where **every** order is in progress is a
    // situation with no answer: there is nothing left to move. Both are made on FG2, which has a
    // single cutting operation, so neither adds a second packing job to any later assertion.
    // They are not published, so the approved shifts below are drawn from the same calculation
    // they always were.
    await upload(
      'production_orders',
      [
        'plant,order_no,item,quantity,start_date,due_date,order_type,reference',
        `${plant},${p}-WO3,${p}FG2,40,,${day(3)},PCMT,`,
        `${plant},${p}-WO4,${p}FG2,40,,${day(4)},PCMT,`,
      ].join('\n'),
    );
    await ok('planning/runs', 'POST', {});
    const beforeMove = await recalculated();
    const planNow = await ok(`plants/${plantId}/decisions`);
    const queue = (await ok(`plants/${plantId}/schedule`)).items.map((o: any) => o.order_ref);

    // ---------- AV-13.9 the plan does not move work the floor has started ----------
    // AV-9 read "under way" off `release_no`, which an operator never touches: they report
    // against the approved shift. So an order could carry hours of work and still be free to be
    // re-sequenced, which moves a lane's queue under somebody standing at the machine.
    const touched = [`${p}-WO1`, `${p}-WO2`];
    expect(queue.slice(0, touched.length).slice().sort()).toEqual(touched.slice().sort());
    expect(queue.slice(touched.length)).toEqual([`${p}-WO3`, `${p}-WO4`]);
    // And the planner is told, rather than left to notice that the order of work is partly not
    // theirs any more.
    expect(
      ((await ok(`plants/${plantId}/schedule`)).header?.messages ?? []).join(' '),
      'the calculation says what the floor fixed',
    ).toMatch(/2 order\(s\) the floor has already started run first/);

    const headOrder = `${p}-WO3`,
      follower = `${p}-WO4`;

    // Asking to move work the floor has started is refused, not turned into a proposal. The
    // calculation would not move it, so accepting would change nothing and report that it had --
    // and a planner who accepts a proposal that does nothing stops reading the next one.
    for (const [moved, target, says] of [
      [`${p}-WO1`, headOrder, `${p}-WO1 is already being worked on the floor`],
      [follower, `${p}-WO2`, `${p}-WO2 is already being worked on the floor`],
    ] as const)
      await rejected(
        `plants/${plantId}/decisions/move`,
        'POST',
        {
          order: moved,
          target,
          position: 'before',
          runNo: Number(beforeMove.current.run_no),
          version: planNow.version,
        },
        400,
        new RegExp(says.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
      );
    // Nothing was raised by either refusal: a question nobody can answer is not put in an inbox.
    expect((await ok(`plants/${plantId}/move-requests`)).items.length).toBe(0);
    const askMove = {
      order: follower,
      target: headOrder,
      position: 'before',
      runNo: Number(beforeMove.current.run_no),
      version: planNow.version,
    };
    const moveAsk = await ok(`plants/${plantId}/decisions/move`, 'POST', askMove);
    expect(moveAsk.decisionNo).toBe(null);
    expect(moveAsk.message).toMatch(/so the move is a proposal/);
    // And nothing moved. That is the whole of it: the floor keeps the order it is working to.
    // The whole queue is compared, not just its head -- since AV-13.9 the head is the work the
    // floor has started, which would read as "unchanged" however much moved behind it.
    expect((await ok(`plants/${plantId}/schedule`)).items.map((o: any) => o.order_ref)).toEqual(
      queue,
    );

    const movePath = `plants/${plantId}/move-requests`;
    const moveRow = (await ok(movePath)).items.find((m: any) => m.requestNo === moveAsk.requestNo);
    expect(moveRow).toMatchObject({
      movedOrder: follower,
      targetOrder: headOrder,
      position: 'before',
      state: 'open',
    });
    // Asking twice where one order should go is one question, settled by the index rather than by
    // a read before the write.
    await rejected(
      `plants/${plantId}/decisions/move`,
      'POST',
      askMove,
      400,
      /is already with the planner/,
    );

    // Reading the proposal stores nothing, so the numbers it reports are the numbers Accept asks
    // for back.
    const movePlan = await ok(`${movePath}/${moveRow.id}`);
    expect(movePlan.problems).toEqual([]);
    expect(movePlan.to).toBeLessThan(movePlan.from);
    expect(movePlan.against.runNo).toBe(Number(beforeMove.current.run_no));
    expect(movePlan.against.events).toBeGreaterThan(0);
    const readBack = {
      revision: movePlan.against.revision,
      events: movePlan.against.events,
      runNo: movePlan.against.runNo,
    };
    // Each of the three numbers on its own is enough to refuse: a proposal drawn against a floor
    // that has since changed is a plan for a plant that no longer exists.
    for (const moved of ['revision', 'events', 'runNo'] as const)
      await rejected(
        `${movePath}/${moveRow.id}/accept`,
        'POST',
        { ...readBack, [moved]: readBack[moved] + 1 },
        400,
        /has changed since this proposal was drawn/,
      );
    // Not sending one at all is a client that never read the proposal.
    await rejected(
      `${movePath}/${moveRow.id}/accept`,
      'POST',
      { revision: readBack.revision, events: readBack.events },
      400,
      /Send the calculation number you read/,
    );
    // "No" without a reason is how a planner's inbox becomes a bin.
    await rejected(
      `${movePath}/${moveRow.id}/dismiss`,
      'POST',
      { reason: '   ' },
      400,
      /Say why this move is not being made/,
    );
    // Reading the inbox is the schedule's own read and answering it is the right that takes
    // decisions; neither is the floor's.
    expect((await asSupervisor(movePath)).status()).toBe(403);
    expect(
      (await asSupervisor(`${movePath}/${moveRow.id}/accept`, 'POST', readBack)).status(),
    ).toBe(403);

    const moveDone = await ok(`${movePath}/${moveRow.id}/accept`, 'POST', readBack);
    expect(moveDone.decisionNo).toBeGreaterThan(0);
    expect(moveDone.message).toMatch(/accepted as decision/);
    await recalculated();
    // The move happened -- behind the work the floor is on. Since AV-13.9 the head of the plan is
    // what the machines are running, so "first" is no longer the test of whether a move took
    // effect: the test is that the two orders changed places and the head did not move at all.
    const queueAfterMove = (await ok(`plants/${plantId}/schedule`)).items.map(
      (o: any) => o.order_ref,
    );
    expect(queueAfterMove.slice(0, touched.length)).toEqual(queue.slice(0, touched.length));
    expect(queueAfterMove.slice(touched.length)).toEqual([follower, headOrder]);
    // Answered once. Asking the same request again is not a second move.
    await rejected(
      `${movePath}/${moveRow.id}/accept`,
      'POST',
      readBack,
      400,
      /already been answered/,
    );
    const takenMove = (await ok(`plants/${plantId}/decisions`)).items[0];
    expect(takenMove.kind).toBe('move');
    expect(Number(takenMove.details.moveRequestNo)).toBe(moveAsk.requestNo);

    // ---------- The planner's own screen ----------
    // A second question, left open, because the inbox has to be where the arrows are: a planner
    // who moves an order on the Scheduler tab and is then shown nothing has been told their move
    // worked.
    const afterMove = await ok('planning/status');
    const movedPlan = await ok(`plants/${plantId}/decisions`);
    const backAsk = await ok(`plants/${plantId}/decisions/move`, 'POST', {
      order: headOrder,
      target: follower,
      position: 'before',
      runNo: Number(afterMove.current.run_no),
      version: movedPlan.version,
    });
    expect(backAsk.decisionNo).toBe(null);
    await roomToRead();
    await openScreen(page, 'Scheduler');
    await expect(page.getByRole('heading', { name: 'Moves waiting to be accepted' })).toBeVisible();
    await expect(page.getByText(`${headOrder} before ${follower}`)).toBeVisible();
    // The move that was accepted is still on the list, said as what it became rather than removed:
    // a planner has to be able to see that a move was answered, not just that it is gone.
    await expect(page.getByText(`Accepted as decision #${moveDone.decisionNo}`)).toBeVisible();
    await page.getByRole('button', { name: 'Read it' }).click();
    await expect(
      page.getByRole('heading', { name: `Move request ${backAsk.requestNo}:`, exact: false }),
    ).toBeVisible();
    await expect(page.getByText('order(s) change', { exact: false })).toBeVisible();
    await page.screenshot({ path: '.local/ui-av13-7-move-inbox.png', fullPage: true });
    // Saying no on the screen needs the same reason the API asks for.
    await expect(page.getByRole('button', { name: 'Leave it' })).toBeDisabled();
    await page.getByPlaceholder('The shift ends before it matters').fill('The shift ends first');
    await page.getByRole('button', { name: 'Leave it' }).click();
    await expect(page.getByText(/dismissed\. The schedule keeps the order it has\./)).toBeVisible();
    expect(
      (await ok(movePath)).items.find((m: any) => m.requestNo === backAsk.requestNo),
    ).toMatchObject({ state: 'dismissed', dismissReason: 'The shift ends first' });

    // ---------- AV-13.7 (step 1) closing the work order the floor actually ran ----------
    // WO2 was cut and nothing else: 40 good off its only operation. AV-9 used to ask a person for
    // the quantity and the minutes at this point. Now it reads them.
    //
    // The minutes are stated here rather than raced. Scanning, starting and ending a run above
    // took a fraction of a second, so these runs truthfully recorded no working time -- which is
    // a fact about a test, not about a floor, and asserting `> 0` against it would be asserting
    // against the speed of this machine. So the runs are written to say what a real pair would:
    // nothing on all of them, eighteen minutes on the earliest. How many runs WO2 had depends on
    // which lot the sequence put first earlier in this spec, so the total is pinned, not summed.
    sql(
      `UPDATE report_sessions SET started_at = ended_at
         WHERE lot_id LIKE '${p}-WO2%' AND ended_at IS NOT NULL;
       UPDATE report_sessions SET started_at = ended_at - interval '18 minutes'
         WHERE id = (SELECT id FROM report_sessions
                      WHERE lot_id LIKE '${p}-WO2%' AND ended_at IS NOT NULL
                      ORDER BY started_at LIMIT 1);`,
    );
    await ok(`plants/${plantId}/work-orders/release`, 'POST', { order: `${p}-WO2` });
    const seen = (await ok(`plants/${plantId}/execution`)).items.find(
      (x: any) => x.order_no === `${p}-WO2`,
    );
    expect(seen.floor, 'the screen is told where the figures come from').toMatchObject({
      quantity: 40,
      elapsed: 18,
      openRuns: 0,
    });
    // Every report on the order is counted, over all of its operations -- that is what "read
    // from N report(s)" means. What was *made* is the last operation's alone, which is why the
    // quantity above is 40 and not the sum of them.
    expect(seen.floor.entries).toBeGreaterThan(0);
    // A figure typed over the people who did the work is refused, not quietly accepted. Both
    // figures are refused on their own account: the screen sends neither once the floor has
    // reported, so either one arriving is a screen that has not been read again.
    await rejected(
      `plants/${plantId}/work-orders/complete`,
      'POST',
      { order: `${p}-WO2`, date: day(0), quantity: 35, elapsed: 18 },
      400,
      /read from the floor's reports \(40\), not typed/,
    );
    await rejected(
      `plants/${plantId}/work-orders/complete`,
      'POST',
      { order: `${p}-WO2`, date: day(0), quantity: 40, elapsed: 72 },
      400,
      /read from the runs on it \(18\), not typed/,
    );
    const closed = await ok(`plants/${plantId}/work-orders/complete`, 'POST', {
      order: `${p}-WO2`,
      date: day(0),
    });
    expect(closed.figures).toBe('floor');
    expect(closed.message).toMatch(/40 good off CUT/);
    const done = (await ok(`plants/${plantId}/execution`)).items.find(
      (x: any) => x.order_no === `${p}-WO2`,
    );
    expect(Number(done.completed_quantity)).toBe(40);
    expect(Number(done.elapsed_work_minutes)).toBe(Number(seen.floor.elapsed));

    const after135 = await ok(reportPath);
    expect(after135.history.length).toBe(2);
    expect(after135.confirmationState.state).toBe('confirmed');
    expect(Number(after135.history[1].entries)).toBeLessThan(Number(after135.history[0].entries));

    // ---------- AV-13.8 what the next shift inherits from this one ----------
    // The morning is over and the night shift is approved off the same publication. That
    // publication knows nothing about what was made: AV-6..AV-9 planned every order whole, hours
    // ago. Without the merge the night shift is handed the morning's work again at full quantity,
    // and the only thing between an operator and cutting the same sixty twice is somebody reading
    // the day shift's report off one screen and retyping it into another.
    const dayRow = (await ok(`plants/${plantId}/shift-approvals`)).items.find(
      (i: any) => Number(i.shift_sequence) === 1,
    );
    const dayJobs = (await ok(`plants/${plantId}/shift-approvals/${dayRow.id}`)).jobs;
    const night8 = await ok(`plants/${plantId}/shift-approvals`, 'POST', {
      date: day(0),
      shift: 2,
    });
    const carried8 = night8.carried;
    // Every assertion below is given the figures it judged. A handover that comes out wrong is a
    // sentence somebody has to read, so a failure that only says "false" costs a whole run.
    const said = JSON.stringify(carried8);
    expect(carried8.dropped + carried8.reduced, said).toBeGreaterThan(0);
    expect(carried8.sentences.length, said).toBe(
      carried8.dropped + carried8.reduced + carried8.missing,
    );

    // WO2 was cut to the last piece this morning and closed, so the night shift is not offered it
    // again -- not at sixty, and not at zero either. A row asking a machine for nothing is a row
    // somebody on the floor has to work out how to ignore.
    expect(
      carried8.sentences.some(
        (line: string) => line.includes(`${p}-WO2`) && line.includes('was finished last shift'),
      ),
      said,
    ).toBe(true);
    const nightJobs = (await ok(`plants/${plantId}/shift-approvals/${night8.id}`)).jobs;
    const drawn = JSON.stringify(
      nightJobs.map((j: any) => [j.lot_id, j.sequence, Number(j.quantity)]),
    );
    expect(
      nightJobs.some((j: any) => String(j.lot_id).startsWith(`${p}-WO2`)),
      drawn,
    ).toBe(false);
    for (const j of nightJobs) expect(Number(j.quantity), drawn).toBeGreaterThan(0);

    // The operation that was half made comes back for what is left of **its own** work.
    //
    // That is not the same number the shift report printed as "still to carry", and both are
    // right: this one is how much of the order the operation still owes, that one is how much it
    // can actually touch, because cutting passed only its good pieces on and the ones it spoiled
    // do not travel. The second is `inputQuantity`'s rule, applied at the machine every time the
    // lane is read (AV-13.3). Baking it into the plan here would be the same rule written twice,
    // and the second copy goes wrong the first time an entry is corrected.
    // WO1 is an order of 60. Whatever packing got through today, the night shift asks for the
    // rest of it -- read from the reports rather than written down here, because a number typed
    // into a test is a second record of the same fact and goes wrong the same way the plan did.
    const packed8 = nightJobs.find((j: any) => j.operation_code === 'PACK');
    const packedToday = Number(
      sql(`SELECT coalesce(sum(r.good_quantity + r.reject_quantity),0)::int
             FROM operation_reports r
             JOIN report_sessions s ON s.id = r.session_id
             JOIN shift_approvals a ON a.id = s.approval_id
            WHERE a.site_id='${plantId}' AND a.shift_sequence=1
              AND s.sequence=${Number(packed8.sequence)}`),
    );
    expect(
      packedToday,
      'the day shift packed nothing, so there is no handover to read',
    ).toBeGreaterThan(0);
    expect(Number(packed8.quantity), drawn).toBe(60 - packedToday);
    // And the sentence the planner reads says the same number as the plan it describes.
    expect(carried8.sentences.join(' | '), said).toMatch(
      new RegExp(`so this shift asks for ${Number(packed8.quantity)}\\.`),
    );
    // A lot split across two lanes this morning is matched on its parent, so the night plan draws
    // the order under its own name rather than carrying a segment that belongs to one shift.
    expect(
      nightJobs.every((j: any) => !String(j.lot_id).includes('~')),
      drawn,
    ).toBe(true);
    expect(
      nightJobs.reduce((n: number, j: any) => n + Number(j.quantity), 0),
      drawn,
    ).toBeLessThan(dayJobs.reduce((n: number, j: any) => n + Number(j.quantity), 0));

    // Approving again writes the next revision of a shift that may already be running, and that
    // shift's own reports are read across every one of its revisions (AV-13.4). Subtracting them
    // here as well would ask the floor to make the same work twice, so a second approval of the
    // same shift reads the same plan.
    const again8 = await ok(`plants/${plantId}/shift-approvals`, 'POST', {
      date: day(0),
      shift: 2,
    });
    expect(Number(again8.revision)).toBe(Number(night8.revision) + 1);
    expect(again8.carried).toEqual(carried8);
    const row = (j: any) => `${j.lot_id}|${j.sequence}|${Number(j.quantity)}`;
    const again8Jobs = (await ok(`plants/${plantId}/shift-approvals/${again8.id}`)).jobs;
    expect(again8Jobs.map(row).sort()).toEqual(nightJobs.map(row).sort());

    // Nothing changes silently. The planner reads what the merge did on the screen that carries
    // the Approve button, before pressing it -- not in the revision afterwards.
    await roomToRead();
    await openScreen(page, 'Shift schedule');
    await page.getByLabel('Plant').selectOption({ label: `Plant ${plant} (${plant})` });
    await page.getByLabel('Shift date').fill(day(0));
    await page
      .getByRole('combobox', { name: 'Shift', exact: true })
      .selectOption({ label: 'C (22:00–06:00)' });
    await expect(
      page.getByRole('heading', { name: 'Read against the shift before' }),
    ).toBeVisible();
    await expect(
      page.getByText(new RegExp(`so this shift asks for ${Number(packed8.quantity)}\\.`)),
    ).toBeVisible();
    await expect(
      page.getByText(new RegExp(`${p}-WO2 step \\d+ \\([A-Z]+\\) was finished last shift`)),
    ).toBeVisible();
    await page.screenshot({ path: '.local/ui-av13-8-handover.png', fullPage: true });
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
    sql(`DELETE FROM slip_reprints WHERE site_id IN (${sites});
      DELETE FROM shift_confirmations WHERE site_id IN (${sites});
      DELETE FROM schedule_move_requests WHERE site_id IN (${sites});
      DELETE FROM replan_requests WHERE site_id IN (${sites});
      DELETE FROM planning_decisions WHERE site_id IN (${sites});
      DELETE FROM plant_sequence WHERE site_id IN (${sites});
      DELETE FROM shift_jobs WHERE approval_id IN (SELECT id FROM shift_approvals WHERE site_id IN (${sites}));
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
      DELETE FROM downtime_events WHERE site_id IN (${sites});
      DELETE FROM resources WHERE site_id IN (${sites});
      DELETE FROM calendar_shifts WHERE calendar_id IN (SELECT id FROM calendars WHERE site_id IN (${sites}));
      DELETE FROM calendars WHERE site_id IN (${sites});`);
  }
});
