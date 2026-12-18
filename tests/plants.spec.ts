import { loadTestEnvironment } from './helpers/test-environment.mjs';
import { completeTestMfa } from './helpers/mfa';
import { openScreen } from './helpers/nav';
import { test, expect } from '@playwright/test';
import { randomUUID, randomBytes } from 'node:crypto';
const env = loadTestEnvironment();
test('plants: creation, assignment, revocation, isolation and shared login', async ({
  page,
  browser,
  request,
}) => {
  test.setTimeout(240000);
  const suffix = Date.now().toString();
  const d: any = {
    suffix,
    companyA: randomUUID(),
    companyB: randomUUID(),
    ownerEmail: 'plants.owner.' + suffix + '@example.test',
    staffEmail: 'plants.staff.' + suffix + '@example.test',
    password: 'Plants-' + randomBytes(10).toString('hex') + '!',
  };
  async function login(p: any, email: string, password: string) {
    await p.goto('/api/auth/login');
    await p.locator('#username').fill(email);
    await p.locator('#password').fill(password);
    await p.locator('#kc-login').click();
    await completeTestMfa(p, email);
    await expect(
      p.getByRole('heading', {
        name: /Your operations start here.|Company management|Select your company/,
      }),
    ).toBeVisible();
  }
  await login(page, env.SEED_ADMIN_EMAIL, env.SEED_ADMIN_PASSWORD);
  let csrf = (await (await page.request.get('/api/me')).json()).csrfToken;
  const call = (path: string, method = 'GET', data?: unknown) =>
    page.request.fetch('/api/' + path, {
      method,
      headers: { Origin: env.APP_URL, 'X-CSRF-Token': csrf },
      data,
    });
  async function ok(path: string, method = 'GET', data?: unknown) {
    const r = await call(path, method, data);
    const result = await r.json();
    expect(r.ok(), JSON.stringify(result)).toBe(true);
    return result;
  }
  async function open(company: string) {
    await ok('platform/companies/' + company + '/open', 'POST', {});
    csrf = (await (await page.request.get('/api/me')).json()).csrfToken;
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Your operations start here.' })).toBeVisible();
  }
  for (const [id, name, code] of [
    [d.companyA, 'Review Alpha Foods', 'REVA' + d.suffix],
    [d.companyB, 'Review Beta Products', 'REVB' + d.suffix],
  ])
    await ok('platform/companies', 'POST', {
      requestId: id,
      name,
      code,
      contactEmail: d.ownerEmail,
      adminName: 'Review Company Admin',
      adminEmail: d.ownerEmail,
    });
  await page.getByRole('button', { name: 'Companies', exact: true }).click();
  await page.getByRole('button', { name: 'Open company Review Alpha Foods', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Your operations start here.' })).toBeVisible();
  csrf = (await (await page.request.get('/api/me')).json()).csrfToken;
  expect((await (await page.request.get('/api/me')).json()).user.platform_access).toBe(true);
  await page.getByRole('button', { name: 'Plants', exact: true }).click();
  let plants = (await ok('plants')).items;
  for (const [key, name, code, location] of [
    ['jaipur', 'Jaipur Plant', 'JPR', 'Jaipur, Rajasthan'],
    ['delhi', 'Delhi Plant', 'DEL', 'Delhi'],
  ]) {
    let plant = plants.find((x: any) => x.code === code);
    if (!plant) {
      await page.getByRole('button', { name: 'Create plant', exact: true }).click();
      await page.getByLabel('Plant code', { exact: true }).fill(code);
      await page.getByLabel('Plant name', { exact: true }).fill(name);
      await page.getByLabel('Location', { exact: true }).fill(location);
      await page.getByRole('button', { name: 'Save plant', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'New plant', exact: true })).not.toBeVisible();
      plant = (await ok('plants')).items.find((x: any) => x.code === code);
    }
    d[key] = plant.id;
  }
  expect(
    (
      await call('plants', 'POST', {
        code: 'jpr',
        name: 'Duplicate plant',
        location: 'Jaipur',
        timezone: 'Asia/Kolkata',
      })
    ).status(),
  ).toBe(409);
  expect(
    (
      await call('plants', 'POST', {
        code: 'BADTZ',
        name: 'Invalid timezone',
        location: 'Jaipur',
        timezone: 'Mars/Invalid',
      })
    ).status(),
  ).toBe(400);
  await page.getByRole('button', { name: 'Edit plant Jaipur Plant', exact: true }).click();
  await page.getByLabel('Location', { exact: true }).fill('Jaipur, updated location');
  await page.getByRole('button', { name: 'Save plant', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Edit plant', exact: true })).not.toBeVisible();
  expect((await ok('plants/' + d.jaipur)).location).toBe('Jaipur, updated location');
  await page.getByLabel('Plant search').fill('Delhi');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'Delhi Plant', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Jaipur Plant', exact: true })).toHaveCount(0);
  const first = await ok('plants?limit=1');
  expect(first.items).toHaveLength(1);
  expect(first.nextCursor).toBeTruthy();
  const second = await ok('plants?limit=1&after=' + first.nextCursor);
  expect(second.items).toHaveLength(1);
  expect(second.items[0].id).not.toBe(first.items[0].id);
  expect(second.nextCursor).toBeNull();

  async function role(name: string, permissions: string[]) {
    let r = (await ok('roles?q=' + encodeURIComponent(name))).items.find(
      (x: any) => x.name === name,
    );
    if (!r) r = await ok('roles', 'POST', { name, permissions });
    return r.id;
  }
  d.roleA = await role('Jaipur Viewer', ['dashboard.read', 'sites.read']);
  async function user(roleId: string) {
    let u = (await ok('users?q=' + encodeURIComponent(d.staffEmail))).items.find(
      (x: any) => x.email === d.staffEmail,
    );
    if (!u) {
      await ok('users', 'POST', {
        requestId: randomUUID(),
        name: 'Review Limited User',
        email: d.staffEmail,
        roleId,
      });
      u = (await ok('users?q=' + encodeURIComponent(d.staffEmail))).items[0];
    }
    return u.id;
  }
  d.staffA = await user(d.roleA);
  await page.getByRole('button', { name: 'Users', exact: true }).click();
  await page
    .getByRole('button', { name: 'Plant access for Review Limited User', exact: true })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Plant access: Review Limited User' });
  await dialog.getByLabel('Jaipur Plant (JPR)', { exact: true }).check();
  await dialog.getByLabel('Delhi Plant (DEL)', { exact: true }).uncheck();
  await dialog.getByRole('button', { name: 'Save plant access' }).click();
  await expect(dialog).not.toBeVisible();
  await open(d.companyB);
  let beta = (await ok('plants')).items.find((x: any) => x.code === 'MUM');
  if (!beta)
    beta = await ok('plants', 'POST', {
      code: 'MUM',
      name: 'Mumbai Plant',
      location: 'Mumbai, Maharashtra',
      timezone: 'Asia/Kolkata',
    });
  d.mumbai = beta.id;
  d.roleB = await role('Overview Only', ['dashboard.read']);
  d.staffB = await user(d.roleB);
  await open(d.companyA);
  const assigned = await ok('users/' + d.staffA + '/plants');
  expect(
    (
      await call('users/' + d.staffA + '/plants', 'PUT', {
        version: assigned.version,
        plantIds: [d.mumbai],
      })
    ).status(),
  ).toBe(400);
  const grant = await ok('users/' + d.staffA + '/plants');
  await ok('users/' + d.staffA + '/plants', 'PUT', {
    version: grant.version,
    plantIds: [d.jaipur],
  });
  expect(
    (
      await call('users/' + d.staffA + '/plants', 'PUT', { version: grant.version, plantIds: [] })
    ).status(),
  ).toBe(409);
  async function finishInvite(email: string, p: any) {
    const messages = await (
      await request.get(env.MAILPIT_URL + '/api/v1/messages?limit=200')
    ).json();
    let link = '';
    for (const m of messages.messages
      .filter((m: any) => m.To?.some((t: any) => t.Address === email))
      .reverse()) {
      const content = await (await request.get(env.MAILPIT_URL + '/api/v1/message/' + m.ID)).json();
      const match = content.HTML.match(/href="([^"]*login-actions\/action-token[^"]*)"/);
      if (match) {
        link = match[1].replaceAll('&amp;', '&');
        break;
      }
    }
    expect(link).toBeTruthy();
    await p.goto(link);
    const proceed = p.getByRole('link', { name: /click here to proceed/i });
    if (await proceed.isVisible()) await proceed.click();
    await p.locator('#password-new').fill(d.password);
    await p.locator('#password-confirm').fill(d.password);
    await p.getByRole('button', { name: /submit/i }).click();
    await completeTestMfa(p, email);
    await expect(
      p.getByRole('link', { name: /back to application/i }).or(p.locator('#username')),
    ).toBeVisible();
  }
  const staff = await browser.newContext(),
    sp = await staff.newPage();
  if (!d.staffPasswordSet) {
    await finishInvite(d.staffEmail, sp);
    d.staffPasswordSet = true;
  }
  await login(sp, d.staffEmail, d.password);
  await sp
    .getByRole('button', { name: 'Review Alpha Foods (REVA' + d.suffix + ')', exact: true })
    .click();
  await expect(sp.getByRole('heading', { name: 'Your operations start here.' })).toBeVisible();
  await sp.getByRole('button', { name: 'Plants', exact: true }).click();
  await expect(sp.getByRole('cell', { name: 'Jaipur Plant', exact: true })).toBeVisible();
  await expect(sp.getByRole('cell', { name: 'Delhi Plant', exact: true })).toHaveCount(0);
  await expect(sp.getByRole('button', { name: 'Create plant', exact: true })).toHaveCount(0);
  let sm = await (await sp.request.get('/api/me')).json();
  const sc = (path: string, method = 'GET', data?: unknown) =>
    sp.request.fetch('/api/' + path, {
      method,
      headers: { Origin: env.APP_URL, 'X-CSRF-Token': sm.csrfToken },
      data,
    });
  expect((await sc('plants/' + d.delhi)).status()).toBe(404);
  expect((await sc('plants/' + d.mumbai)).status()).toBe(404);
  expect((await sc('platform/companies/' + d.companyB + '/open', 'POST', {})).status()).toBe(403);
  expect((await sc('roles')).status()).toBe(403);
  expect(
    (
      await sc('plants', 'POST', {
        code: 'DENY',
        name: 'Denied Plant',
        location: 'Test',
        timezone: 'Asia/Kolkata',
      })
    ).status(),
  ).toBe(403);
  const g = await ok('users/' + d.staffA + '/plants');
  await ok('users/' + d.staffA + '/plants', 'PUT', { version: g.version, plantIds: [] });
  expect((await sc('plants/' + d.jaipur)).status()).toBe(404);
  const g2 = await ok('users/' + d.staffA + '/plants');
  await ok('users/' + d.staffA + '/plants', 'PUT', { version: g2.version, plantIds: [d.jaipur] });
  expect((await sc('plants/' + d.jaipur)).status()).toBe(200);
  const plant = await ok('plants/' + d.jaipur);
  const edit = {
    name: plant.name,
    location: plant.location,
    timezone: plant.timezone,
    active: false,
    version: plant.version,
  };
  await ok('plants/' + d.jaipur, 'PATCH', edit);
  expect((await sc('plants/' + d.jaipur)).status()).toBe(404);
  expect((await call('plants/' + d.jaipur, 'PATCH', edit)).status()).toBe(409);
  await ok('plants/' + d.jaipur, 'PATCH', { ...edit, active: true, version: plant.version + 1 });
  await sp.screenshot({ path: '.local/plants-limited.png', fullPage: true });
  await sp.getByRole('button', { name: 'Switch company', exact: true }).click();
  await sp
    .getByRole('button', { name: 'Review Beta Products (REVB' + d.suffix + ')', exact: true })
    .click();
  await expect(sp.getByRole('heading', { name: 'Your operations start here.' })).toBeVisible();
  await expect(sp.getByRole('button', { name: 'Plants', exact: true })).toHaveCount(0);
  expect((await sp.request.get('/api/plants')).status()).toBe(403);
  expect(
    (
      await sp.request.post('/api/roles', {
        headers: { Origin: env.APP_URL, 'X-CSRF-Token': sm.csrfToken },
        data: {},
      })
    ).status(),
  ).toBe(403);
  const owner = await browser.newContext(),
    op = await owner.newPage();
  if (!d.ownerPasswordSet) {
    await finishInvite(d.ownerEmail, op);
    d.ownerPasswordSet = true;
  }
  await login(op, d.ownerEmail, d.password);
  await op
    .getByRole('button', { name: 'Review Alpha Foods (REVA' + d.suffix + ')', exact: true })
    .click();
  await expect(op.getByRole('heading', { name: 'Your operations start here.' })).toBeVisible();
  expect((await (await op.request.get('/api/plants')).json()).items).toHaveLength(2);
  const audit = await ok('audit');
  expect(audit.items.some((x: any) => x.action === 'user.plants_assigned' && x.actor_subject)).toBe(
    true,
  );
  await page.getByRole('button', { name: 'Plants', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'Delhi Plant', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Jaipur Plant', exact: true })).toBeVisible();
  await page.screenshot({ path: '.local/plants-admin.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: '.local/plants-mobile.png', fullPage: true });
  // ---- a depot is not a plant (migration 055) -----------------------------------------------
  // Last, deliberately. This block adds a third site to the company and there is no way to remove
  // one, so running it earlier would break every count above it -- the assertion that the owner
  // sees exactly two plants caught exactly that. The viewport is put back first: the mobile
  // screenshot above left it at 390 wide.
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole('button', { name: 'Plants', exact: true }).click();
  await page.getByLabel('Plant search').fill('');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await page.getByRole('button', { name: 'Create plant', exact: true }).click();
  await page.getByLabel('Plant code', { exact: true }).fill('DEP');
  await page.getByLabel('Plant name', { exact: true }).fill('Alpha Depot');
  await page.getByLabel('Location', { exact: true }).fill('Surat');
  // Not { exact: true }: a <select> wrapped in its <label> takes its accessible name from the
  // label's whole text, which includes every option, so an exact match on "Type" finds nothing.
  // That is why the rest of the suite reaches the plant picker as getByLabel('Plant') too.
  await page.locator('.company-form').getByLabel('Type').selectOption('depot');
  await page.getByRole('button', { name: 'Save plant', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'New plant', exact: true })).not.toBeVisible();
  const everySite = await ok('plants?limit=100');
  const depot = everySite.items.find((x: any) => x.code === 'DEP');
  expect(depot.kind).toBe('depot');
  // Ordered by code, not by id. The old ORDER BY s.id was UUID order, so a check on the order would
  // have passed or failed at random. The company's own three codes are named; anything the seed or
  // another spec left in this company is not counted, only required to be in its place.
  const mine = (codes: string[]) => codes.filter((c) => ['DEL', 'DEP', 'JPR'].includes(c));
  const everyCode = everySite.items.map((x: any) => x.code);
  expect(everyCode).toEqual([...everyCode].sort());
  expect(mine(everyCode)).toEqual(['DEL', 'DEP', 'JPR']);
  // The filter a plant-only screen uses, and its mirror.
  const onlyPlants = await ok('plants?limit=100&kind=plant');
  const plantCodes = onlyPlants.items.map((x: any) => x.code);
  expect(mine(plantCodes)).toEqual(['DEL', 'JPR']);
  expect(plantCodes).not.toContain('DEP');
  const onlyDepots = await ok('plants?limit=100&kind=depot');
  expect(onlyDepots.items.map((x: any) => x.code)).toContain('DEP');
  // Neither filter invents or loses a site.
  expect(onlyPlants.total + onlyDepots.total).toBe(everySite.total);

  // The network compares plants against each other, so a depot has no place in it: it makes
  // nothing, so it has no constraint, and at Nilkamal 66 depot rows of dashes buried the four
  // plants that do. The API is the rule; the screen below only has to show it.
  const network = await ok('network');
  const networkCodes = network.plants.map((x: any) => x.code);
  expect(mine(networkCodes)).toEqual(['DEL', 'JPR']);
  expect(networkCodes).not.toContain('DEP');
  // Paging still holds under the (code, id) keyset: one row at a time, in code order, no row
  // repeated and none skipped.
  const walked: string[] = [];
  for (let after: string | null = null; ; ) {
    const onePage: any = await ok('plants?limit=1' + (after ? '&after=' + after : ''));
    walked.push(...onePage.items.map((x: any) => x.code));
    after = onePage.nextCursor;
    if (!after) break;
  }
  expect(walked).toEqual(everyCode);
  expect(new Set(walked).size).toBe(walked.length);
  // A kind the schema does not know is refused rather than silently ignored -- ignoring it would
  // hand a scheduling screen the full list of depots again.
  expect((await call('plants?kind=warehouse')).status()).toBe(400);
  expect(
    (
      await call('plants', 'POST', {
        code: 'BADKIND',
        name: 'Bad kind',
        location: 'Nowhere',
        timezone: 'Asia/Kolkata',
        kind: 'warehouse',
      })
    ).status(),
  ).toBe(400);
  // A plant with no machines, routings or orders can still be reclassified: the depot that was
  // created by mistake has to be fixable.
  const delhi = await ok('plants/' + d.delhi);
  await ok('plants/' + d.delhi, 'PATCH', {
    name: delhi.name,
    location: delhi.location,
    timezone: delhi.timezone,
    active: delhi.active,
    kind: 'depot',
    version: delhi.version,
  });
  expect((await ok('plants/' + d.delhi)).kind).toBe('depot');
  await ok('plants/' + d.delhi, 'PATCH', {
    name: delhi.name,
    location: delhi.location,
    timezone: delhi.timezone,
    active: delhi.active,
    kind: 'plant',
    version: delhi.version + 1,
  });
  expect((await ok('plants/' + d.delhi)).kind).toBe('plant');

  // The screens themselves. This is the fault the API change exists to fix: the picker used to list
  // every site in UUID order and select whichever came first, so Scheduler could open on a
  // warehouse and report "No schedule published yet" about a site that can never have one.
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Your operations start here.' })).toBeVisible();
  await page.getByRole('button', { name: 'Availability', exact: true }).click();
  const picker = page.locator('.plant-picker select');
  // A scheduling screen offers plants only, and never opens on a depot.
  await openScreen(page, 'Release Schedule');
  await expect(picker).toBeVisible();
  await expect(picker.locator('option')).toHaveCount(2);
  await expect(picker.locator('option', { hasText: 'Alpha Depot' })).toHaveCount(0);
  expect(await picker.locator('option:checked').textContent()).not.toContain('Depot');
  // Calendars is a masters screen, but a calendar is a plant's working time and a depot has none:
  // its only use is to let the scheduler run, and a depot is refused the work that would need one.
  // It was left out of the plant-only list at first, and a calendar was built against a warehouse
  // where nothing could ever read it.
  await openScreen(page, 'Calendars');
  await expect(picker).toBeVisible();
  await expect(picker.locator('option')).toHaveCount(2);
  await expect(picker.locator('option', { hasText: 'Alpha Depot' })).toHaveCount(0);

  // The network table itself: every plant has a row, the depot has none.
  await openScreen(page, 'Network');
  await expect(page.locator('[data-plant="DEL"]')).toBeVisible();
  await expect(page.locator('[data-plant="JPR"]')).toBeVisible();
  await expect(page.locator('[data-plant="DEP"]')).toHaveCount(0);

  // A demand screen offers every location, because a depot is where demand happens -- grouped, so a
  // planner can see at a glance which four of them make anything.
  await openScreen(page, 'Demand History');
  await expect(picker).toBeVisible();
  await expect(picker.locator('option')).toHaveCount(3);
  await expect(picker.locator('option', { hasText: 'Alpha Depot' })).toHaveCount(1);
  expect(
    await picker.locator('optgroup').evaluateAll((g) => g.map((x) => x.getAttribute('label'))),
  ).toEqual(['Plants', 'Depots and warehouses']);
  // Select the depot here, then go back to a screen that cannot use one. The selection is held by
  // the module, so without the replacement the picker would show blank while the screen below
  // queried a warehouse.
  await picker.selectOption({ label: 'Alpha Depot (DEP)' });
  await expect(picker).toHaveValue(depot.id);
  await openScreen(page, 'Release Schedule');
  await expect(picker.locator('option')).toHaveCount(2);
  await expect(picker).not.toHaveValue(depot.id);
  expect(await picker.locator('option:checked').textContent()).not.toContain('Depot');

  // Migration 056, the other direction: no screen offers a depot here any more, but the API must
  // refuse one on its own. The rule is a database trigger, so this also proves the refusal survives
  // the trip back -- a Postgres error the filter failed to read would arrive as a 503, which would
  // claim the service was broken when in fact the request was answered.
  const refused = await call(`plants/${depot.id}/resources`, 'POST', {
    code: 'DEPPRESS',
    name: 'Press at a warehouse',
    machine_count: '1',
  });
  expect(refused.status(), JSON.stringify(await refused.json())).toBe(409);
  const refusal = await refused.json();
  expect(refusal.error.code).toBe('SITE_IS_A_DEPOT');
  expect(refusal.error.message).toMatch(/does not manufacture/);
  expect((await ok(`plants/${depot.id}/resources`)).items).toHaveLength(0);
  // And what a depot is FOR still works on it. This is the half that `active=false` would have
  // taken away, which is why that was not the fix.
  expect((await ok(`plants/${depot.id}/demand-history`)).items).toEqual([]);
  expect((await ok(`plants/${depot.id}/stock`)).items).toEqual([]);
  await staff.close();
  await owner.close();
  // The regression runner destroys this entire disposable database and identity store.
});
