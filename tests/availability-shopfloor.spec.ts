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

// AV-13.0: the shop floor's sections, and who stands in each one.
//
// The whole point of a section is that an operator at a tablet sees their own lanes and nobody
// else's. So the questions worth asking here are the ones that would let the wrong person report
// the wrong lane: can a section be borrowed by another plant, can somebody who cannot report be
// posted anyway, and does an operator with no posting fall back to seeing everything.
test('AV-13.0 shop floor sections: route order, lanes, postings, the four roles and boundaries', async ({
  page,
  browser,
  request,
}) => {
  test.setTimeout(420000);
  const suffix = Date.now().toString().slice(-6),
    p = 'S' + suffix,
    operatorId = randomUUID(),
    headId = randomUUID(),
    operatorEmail = `operator.${suffix}@example.test`,
    headEmail = `planthead.${suffix}@example.test`;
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
    expect(r.ok(), JSON.stringify(body)).toBe(true);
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
  // Signs a user in and returns a fetch bound to their session.
  async function sessionFor(email: string, userId: string, password: string) {
    const identityId = sql(`SELECT identity_id FROM app_users WHERE id='${userId}'`);
    made.identities.push(identityId);
    expect(
      (
        await request.put(
          env.AUTH_URL + '/admin/realms/rare-os/users/' + identityId + '/reset-password',
          {
            headers: kcHeaders,
            data: { type: 'password', value: password, temporary: false },
          },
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
    return {
      page: up,
      fetch: (path: string, method = 'GET', data?: unknown) =>
        up.request.fetch('/api/' + path, {
          method,
          headers: { Origin: env.APP_URL, 'X-CSRF-Token': um.csrfToken },
          data,
        }),
    };
  }

  const plantOne = p + 'P1',
    plantTwo = p + 'P2';
  try {
    const plants: Record<string, string> = {};
    for (const code of [plantOne, plantTwo])
      plants[code] = (
        await ok('plants', 'POST', {
          code,
          name: 'Plant ' + code,
          location: 'Test',
          timezone: 'Asia/Kolkata',
        })
      ).id;
    const resource = (plant: string, code: string, name: string, machines: number) =>
      ok(`plants/${plants[plant]}/resources`, 'POST', {
        code: p + code,
        name,
        resource_type: 'MACHINE',
        machine_count: machines,
        efficiency_pct: '100',
        changeover_minutes: '0',
      });
    await resource(plantOne, 'QU', 'Quilting', 2);
    await resource(plantOne, 'TE', 'Tape edge', 3);
    await resource(plantOne, 'IP', 'Inspection and packing', 1);
    await resource(plantTwo, 'OT', 'Other plant line', 1);

    // ---------- Sections through the screen ----------
    await page.getByRole('button', { name: 'Availability', exact: true }).click();
    await openScreen(page, 'Shop floor sections');
    await page.getByLabel('Plant').selectOption({ label: `Plant ${plantOne} (${plantOne})` });
    await expect(page.getByText('This plant has no sections yet.', { exact: false })).toBeVisible();

    const addSection = async (code: string, name: string, position: string) => {
      await page.getByRole('button', { name: 'Add a section' }).click();
      await page.getByLabel('Section code').fill(code);
      await page.getByLabel('Name').fill(name);
      await page.getByLabel('Route position').fill(position);
      await page.getByRole('button', { name: 'Save' }).click();
      await expect(page.getByText(`Section ${code} created.`)).toBeVisible();
    };
    // Gaps on purpose: a plant that cannot renumber cannot put a section between two.
    await addSection(p + 'QUILT', 'Quilting and decorative', '30');
    await addSection(p + 'TAPE', 'Tape edge', '10');
    await addSection(p + 'PACK', 'Inspection and packing', '20');

    // Route order is the position, lowest first — not the order they were typed.
    await expect(page.locator('table').first().locator('tbody tr td:nth-child(2)')).toHaveText([
      p + 'TAPE',
      p + 'PACK',
      p + 'QUILT',
    ]);

    // The same code twice in one plant is refused, and the message names the code.
    await page.getByRole('button', { name: 'Add a section' }).click();
    await page.getByLabel('Section code').fill(p + 'tape');
    await page.getByLabel('Name').fill('Tape edge again');
    await page.getByLabel('Route position').fill('11');
    await page.getByRole('button', { name: 'Save' }).click();
    // Printed once, under the field it belongs to. It used to appear twice: the same
    // sentence under Section code and again above the form, behind the open dialog.
    await expect(
      page
        .getByRole('dialog', { name: 'Add a section' })
        .getByText(/is already used in this plant/),
    ).toBeVisible();
    await expect(page.getByText(/is already used in this plant/)).toHaveCount(1);
    await page.getByRole('button', { name: 'Close' }).click();

    // ---------- Editing a section ----------
    // The Edit button is the only way a plant renames a band or moves it in the route, and it was
    // not covered: the route rejected its own version field, so every save failed with 400.
    const packRow = page
      .locator('table')
      .first()
      .locator('tbody tr', { hasText: p + 'PACK' });
    await packRow.getByRole('button', { name: 'Edit' }).click();
    const editDialog = page.getByRole('dialog', { name: `Section ${p}PACK` });
    // The code is what the routing and the slips point at, so it cannot be retyped.
    await expect(editDialog.getByLabel('Section code')).toBeDisabled();
    await editDialog.getByLabel('Name').fill('Inspection, packing and despatch');
    await editDialog.getByLabel('Route position').fill('40');
    await editDialog.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText(`Section ${p}PACK saved.`)).toBeVisible();

    // The new position takes effect in the route order, not just in the row.
    await expect(page.locator('table').first().locator('tbody tr td:nth-child(2)')).toHaveText([
      p + 'TAPE',
      p + 'QUILT',
      p + 'PACK',
    ]);
    await expect(packRow).toContainText('Inspection, packing and despatch');

    // And it moves back, so a plant that renumbers in the wrong direction is not stuck.
    await packRow.getByRole('button', { name: 'Edit' }).click();
    await editDialog.getByLabel('Route position').fill('20');
    await editDialog.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText(`Section ${p}PACK saved.`)).toBeVisible();
    await expect(page.locator('table').first().locator('tbody tr td:nth-child(2)')).toHaveText([
      p + 'TAPE',
      p + 'PACK',
      p + 'QUILT',
    ]);

    // Two administrators editing the same band: the second one is told to refresh. Both carry
    // the same version, which is how it happens — not an invented number one below the current
    // one, which on a band nobody had edited yet would ask for version 0 and read as "missing".
    const packNow = (await ok(`plants/${plants[plantOne]}/sections`)).items.find(
      (s: any) => s.code === p + 'PACK',
    );
    const asPack = { code: packNow.code, name: packNow.name, position: packNow.position };
    await ok(`sections/${packNow.id}`, 'PUT', { ...asPack, version: packNow.version });
    await rejected(
      `sections/${packNow.id}`,
      'PUT',
      { ...asPack, version: packNow.version },
      409,
      /changed elsewhere/,
    );

    // ---------- Lanes ----------
    const sections = await ok(`plants/${plants[plantOne]}/sections`);
    const byCode = Object.fromEntries(sections.items.map((s: any) => [s.code, s]));
    expect(sections.lanes).toBe(6);
    expect(sections.placedLanes).toBe(0);
    expect(sections.unplacedResources).toEqual([p + 'IP', p + 'QU', p + 'TE']);
    expect(sections.empty).toEqual([p + 'TAPE', p + 'PACK', p + 'QUILT']);

    const resources = Object.fromEntries(
      (await ok(`plants/${plants[plantOne]}/resources`)).items.map((r: any) => [r.code, r.id]),
    );
    const place = (code: string, sectionCode: string) =>
      ok(`plants/${plants[plantOne]}/resources/${resources[p + code]}/section`, 'PATCH', {
        section_id: byCode[p + sectionCode].id,
      });
    await place('QU', 'QUILT');
    await place('TE', 'TAPE');
    await place('IP', 'PACK');
    const placed = await ok(`plants/${plants[plantOne]}/sections`);
    expect(placed.placedLanes).toBe(6);
    expect(placed.unplacedResources).toEqual([]);
    expect(placed.empty).toEqual([]);
    expect(Object.fromEntries(placed.items.map((s: any) => [s.code, s.lanes]))).toEqual({
      [p + 'TAPE']: 3,
      [p + 'PACK']: 1,
      [p + 'QUILT']: 2,
    });

    // A resource cannot borrow a section of another plant, and the other plant's resource is not
    // even addressable through this plant's route.
    await rejected(
      `plants/${plants[plantOne]}/resources/${resources[p + 'QU']}/section`,
      'PATCH',
      { section_id: randomUUID() },
      400,
      /active section of this plant/,
    );
    const otherResource = (await ok(`plants/${plants[plantTwo]}/resources`)).items[0].id;
    await rejected(
      `plants/${plants[plantOne]}/resources/${otherResource}/section`,
      'PATCH',
      { section_id: byCode[p + 'TAPE'].id },
      404,
      /not found in this plant/,
    );

    // Readiness now answers for the floor too, in the same checklist as the rest of the plant.
    const readiness = await ok(`plants/${plants[plantOne]}/readiness`);
    const sectionRow = readiness.items.find((i: any) => i.key === 'sections');
    expect(sectionRow.status).toBe('ready');
    expect(sectionRow.detail).toContain('6 machine lane');
    const plantTwoReadiness = await ok(`plants/${plants[plantTwo]}/readiness`);
    expect(plantTwoReadiness.items.find((i: any) => i.key === 'sections').status).toBe('missing');

    // ---------- Postings ----------
    // An operator role, and a plant-head role that can read the floor and change nothing.
    const operatorRole = (
      await ok('roles', 'POST', {
        name: 'Floor operator ' + suffix,
        permissions: ['dashboard.read', 'sites.read', 'shopfloor.read', 'shopfloor.report'],
      })
    ).id;
    const headRole = (
      await ok('roles', 'POST', {
        name: 'Plant head ' + suffix,
        permissions: ['dashboard.read', 'sites.read', 'shopfloor.read'],
      })
    ).id;
    made.roles.push(operatorRole, headRole);
    await ok('users', 'POST', {
      requestId: operatorId,
      name: 'Floor Operator',
      email: operatorEmail,
      roleId: operatorRole,
    });
    await ok('users', 'POST', {
      requestId: headId,
      name: 'Plant Head',
      email: headEmail,
      roleId: headRole,
    });
    for (const userId of [operatorId, headId]) {
      const grant = await ok('users/' + userId + '/plants');
      await ok('users/' + userId + '/plants', 'PUT', {
        version: grant.version,
        plantIds: [plants[plantOne]],
      });
    }

    await openScreen(page, 'Section postings');
    await page.getByLabel('Plant').selectOption({ label: `Plant ${plantOne} (${plantOne})` });
    // The plant head appears, but with no section to choose: posting somebody who cannot report
    // would put a tablet in front of a person who cannot press Start.
    const headRow = page.getByRole('row').filter({ hasText: 'Plant Head' });
    await expect(headRow).toContainText('No');
    await expect(headRow).toContainText('Not posted');
    await expect(headRow.getByRole('combobox')).toHaveCount(0);
    await page
      .getByRole('row')
      .filter({ hasText: 'Floor Operator' })
      .getByRole('combobox')
      .selectOption({ label: `10. Tape edge` });
    await expect(page.getByText('Floor Operator posted to Tape edge.')).toBeVisible();

    // The API refuses the same posting for the plant head, and says what to fix.
    await rejected(
      `plants/${plants[plantOne]}/section-postings/${headId}`,
      'PUT',
      { section_id: byCode[p + 'TAPE'].id },
      400,
      /cannot report work\. Give their role/,
    );

    // ---------- What each role sees ----------
    const operator = await sessionFor(operatorEmail, operatorId, 'Operator-Test-2026!');
    const asOperator = async (path: string) => {
      const r = await operator.fetch(path);
      const body = await r.json();
      expect(r.ok(), JSON.stringify(body)).toBe(true);
      return body;
    };
    const floor = await asOperator(`plants/${plants[plantOne]}/floor/me`);
    expect(floor.role).toBe('operator');
    expect(floor.landing).toBe('machine');
    expect(floor.readOnly).toBe(false);
    expect(floor.section.code).toBe(p + 'TAPE');
    expect(floor.problem).toBe(null);
    // Their own three lanes, named the way the schedule names them, and nothing from Quilting.
    expect(floor.lanes.map((l: any) => l.id)).toEqual([p + 'TE/1', p + 'TE/2', p + 'TE/3']);
    expect(floor.lanes[0].machine).toBe(1);
    expect(floor.lanes.every((l: any) => l.sectionCode === p + 'TAPE')).toBe(true);
    // An operator cannot maintain the master or post anybody, and cannot reach the other plant.
    expect((await operator.fetch(`plants/${plants[plantOne]}/section-postings`)).status()).toBe(
      403,
    );
    expect(
      (
        await operator.fetch(`plants/${plants[plantOne]}/sections`, 'POST', {
          code: p + 'NOPE',
          name: 'x',
          position: '40',
        })
      ).status(),
    ).toBe(403);
    expect((await operator.fetch(`plants/${plants[plantTwo]}/floor/me`)).status()).toBe(404);

    // ---------- The reporting screen obeys the same section as the floor screen ----------
    // `/floor/me` filtered the lanes from the start; the reporting path did not. It listed every
    // machine in the plant and every mutation took whichever one it was handed, so an operator
    // posted to Tape edge could start, finish or stop a lot on a Quilting machine and the shift
    // report carried it under their name. Seen on LIVE at Barjora, 29 December 2026.
    const listed = await asOperator(`plants/${plants[plantOne]}/machines`);
    expect(listed.items.map((m: any) => m.code)).toEqual([p + 'TE']);
    // Every mutation asks again rather than trusting that list: the list is a convenience, the
    // lane is the right. The quilting machine is refused on each of them, by code and by message.
    const otherLane = { resource: resources[p + 'QU'], machine: 1 };
    for (const [path, payload] of [
      [`plants/${plants[plantOne]}/machine-board/scan`, { ...otherLane, lot: `${p}-WO1` }],
      [`plants/${plants[plantOne]}/machine-board/start`, { ...otherLane, lot: `${p}-WO1` }],
      [`plants/${plants[plantOne]}/machine-board/end`, { ...otherLane, good: 1, reject: 0 }],
      [
        `plants/${plants[plantOne]}/machine-board/stop`,
        { ...otherLane, reason: 'BREAKDOWN', minutes: 30 },
      ],
      [`plants/${plants[plantOne]}/machine-board/return`, otherLane],
    ] as [string, any][]) {
      const refused = await operator.fetch(path, 'POST', payload);
      expect(refused.status(), path).toBe(403);
      expect((await refused.json()).error.message, path).toMatch(/not in your section/);
    }
    // Reading that machine's board is refused too: a lane nobody may report on is not a lane to
    // read the next lot off either.
    expect(
      (
        await operator.fetch(
          `plants/${plants[plantOne]}/machine-board?resource=${resources[p + 'QU']}&machine=1`,
        )
      ).status(),
    ).toBe(403);
    // Their own machine still answers, so the refusal is the section and not the screen.
    const ownBoard = await asOperator(
      `plants/${plants[plantOne]}/machine-board?resource=${resources[p + 'TE']}&machine=1`,
    );
    expect(ownBoard.lane.code).toBe(p + 'TE');
    expect(ownBoard.lane.section_name).toBe('Tape edge');

    // ---------- The operator's own screen, in the operator's own browser ----------
    // Being allowed to report is not the same as being able to reach the screen. The shell draws a
    // module only for the rights written beside its name, and that list knew nothing of the shop
    // floor: an operator who could be posted and could report found no Availability in the sidebar
    // at all, so My machine stood behind a door their one permission never opened. Checked in the
    // browser because the door, the module's menu and the screen are three separate files.
    // The door also opens by itself. The engine has always said where each role lands, but that
    // answer reached the API and stopped: every login opened on Overview, so an operator's first
    // act on a tablet was to go find their own screen. Asserted before anything is clicked.
    await expect(operator.page.locator('.engine-name strong')).toHaveText('Shop floor');
    await expect(
      operator.page.getByRole('tab', { name: 'My machine', exact: true }),
    ).toHaveAttribute('aria-selected', 'true');
    await operator.page.getByRole('button', { name: 'Availability', exact: true }).click();
    await openScreen(operator.page, 'My machine');
    await expect(operator.page.locator('.engine-name strong')).toHaveText('Shop floor');
    // Their menu is the floor and nothing of the planner's, and the three groups they hold no
    // screen in are left out rather than drawn as headings that open nothing.
    await expect(operator.page.locator('.module-group-head')).toHaveCount(1);
    await expect(operator.page.getByRole('tab', { name: 'Scheduler', exact: true })).toHaveCount(0);

    // The catalogue behind that menu is a menu question too, not a data read: an operator may ask
    // it and is answered with the one master the floor keeps, while the planning masters stay shut.
    // It used to name `dashboard.read` alone, which refused the question to the very login whose
    // menu depends on it.
    const catalogue = await asOperator('masters');
    expect(catalogue.kinds.map((k: any) => k.kind)).toEqual(['shopfloor_reasons']);
    expect((await operator.fetch('masters/items')).status()).toBe(403);

    const head = await sessionFor(headEmail, headId, 'Planthead-Test-2026!');
    const headFloor = await (await head.fetch(`plants/${plants[plantOne]}/floor/me`)).json();
    expect(headFloor.role).toBe('head');
    expect(headFloor.landing).toBe('floor');
    expect(headFloor.readOnly).toBe(true);
    // The plant head sees the whole plant and changes nothing.
    expect(headFloor.lanes).toHaveLength(6);
    expect(headFloor.section).toBe(null);
    // A head is not posted anywhere, so their landing is the floor rather than one machine -- and
    // the shell opens it for them too, without a click.
    await expect(head.page.getByRole('tab', { name: 'Live floor', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );

    // Taking the posting away leaves no lanes and says why, rather than falling back to the plant.
    await ok(`plants/${plants[plantOne]}/section-postings/${operatorId}`, 'DELETE');
    const unposted = await asOperator(`plants/${plants[plantOne]}/floor/me`);
    expect(unposted.lanes).toEqual([]);
    expect(unposted.problem).toMatch(/not posted to a section/);

    // ---------- A section in use cannot be switched off ----------
    await ok(`plants/${plants[plantOne]}/section-postings/${operatorId}`, 'PUT', {
      section_id: byCode[p + 'TAPE'].id,
    });
    const tape = (await ok(`plants/${plants[plantOne]}/sections`)).items.find(
      (s: any) => s.code === p + 'TAPE',
    );
    const refusal = await rejected(
      `sections/${tape.id}/status`,
      'PATCH',
      { active: false, version: tape.version },
      409,
      /still in use/,
    );
    expect(refusal.message).toContain(p + 'TE');
    expect(refusal.message).toContain('1 person(s) posted');

    // Move everybody out and it switches off; a stale version is refused.
    await ok(`plants/${plants[plantOne]}/section-postings/${operatorId}`, 'DELETE');
    await ok(`plants/${plants[plantOne]}/resources/${resources[p + 'TE']}/section`, 'PATCH', {
      section_id: null,
    });
    // This copy of the band goes stale the way it does on the floor: somebody else renames it
    // after the copy was read. TAPE had never been edited, so version - 1 asked for version 0.
    await ok(`sections/${tape.id}`, 'PUT', {
      code: tape.code,
      name: 'Tape edge and side stitch',
      position: tape.position,
      version: tape.version,
    });
    await rejected(
      `sections/${tape.id}/status`,
      'PATCH',
      { active: false, version: tape.version },
      409,
      /changed elsewhere/,
    );
    const tapeNow = (await ok(`plants/${plants[plantOne]}/sections`)).items.find(
      (s: any) => s.code === p + 'TAPE',
    );
    await ok(`sections/${tape.id}/status`, 'PATCH', { active: false, version: tapeNow.version });
    const afterOff = await ok(`plants/${plants[plantOne]}/sections`);
    expect(afterOff.items.find((s: any) => s.code === p + 'TAPE').active).toBe(false);
    expect(afterOff.unplacedResources).toEqual([p + 'TE']);
  } finally {
    for (const context of made.contexts) await context?.close();
    for (const identityId of made.identities)
      if (identityId)
        await request.delete(env.AUTH_URL + '/admin/realms/rare-os/users/' + identityId, {
          headers: kcHeaders,
        });
    sql(
      `DELETE FROM user_sections WHERE user_id IN ('${operatorId}','${headId}');
       DELETE FROM user_sites WHERE user_id IN ('${operatorId}','${headId}');
       DELETE FROM app_users WHERE id IN ('${operatorId}','${headId}');`,
    );
    for (const roleId of made.roles)
      sql(
        `DELETE FROM role_permissions WHERE role_id='${roleId}'; DELETE FROM roles WHERE id='${roleId}';`,
      );
  }
});
