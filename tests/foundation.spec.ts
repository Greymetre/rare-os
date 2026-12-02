import { loadTestEnvironment } from './helpers/test-environment.mjs';
import { completeTestMfa } from './helpers/mfa';
import { permissions as catalog } from '../packages/schema/permissions.mjs';
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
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
      '-c',
      query,
    ],
    { encoding: 'utf8' },
  );
async function login(page: any) {
  await page.goto('/');
  await page.getByRole('link', { name: /sign in securely/i }).click();
  await page.locator('#username').fill(env.SEED_ADMIN_EMAIL);
  await page.locator('#password').fill(env.SEED_ADMIN_PASSWORD);
  await page.locator('#kc-login').click();
  await completeTestMfa(page, env.SEED_ADMIN_EMAIL);
  await expect(page.getByRole('heading', { name: 'Your operations start here.' })).toBeVisible();
}
test('unauthenticated access, callback validation and HTTP attack surface', async ({ request }) => {
  const page = await request.get('/');
  expect(page.status()).toBe(200);
  const pageHeaders = page.headers();
  expect(pageHeaders['x-content-type-options']).toBe('nosniff');
  expect(pageHeaders['x-frame-options']).toBe('DENY');
  expect(pageHeaders['referrer-policy']).toBe('same-origin');
  expect(pageHeaders['permissions-policy']).toContain('camera=()');
  expect(pageHeaders['content-security-policy']).toContain("object-src 'none'");
  expect(pageHeaders['content-security-policy']).toContain("frame-ancestors 'none'");

  const r = await request.get('/api/me');
  expect(r.status()).toBe(401);
  const denied = await r.json();
  expect(denied.error.code).toBe('LOGIN_REQUIRED');
  expect(JSON.stringify(denied)).not.toMatch(/(?:stack|node_modules| at \/)/i);
  expect(r.headers()['x-content-type-options']).toBe('nosniff');
  expect(r.headers()['x-powered-by']).toBeUndefined();
  expect(r.headers()['cache-control']).toBe('no-store');

  expect((await request.post('/api/auth/logout')).status()).toBe(403);
  expect(
    (
      await request.post('/api/auth/logout', {
        headers: { Origin: 'https://attacker.invalid', 'X-CSRF-Token': 'forged' },
      })
    ).status(),
  ).toBe(403);
  expect((await request.fetch('/', { method: 'TRACE' })).status()).toBe(405);

  const malformed = await request.post('/api/auth/backchannel-logout', {
    headers: { 'Content-Type': 'application/json' },
    data: '{',
  });
  expect(malformed.status()).toBe(400);
  const oversized = await request.post('/api/auth/backchannel-logout', {
    headers: { 'Content-Type': 'application/json' },
    data: JSON.stringify({ logout_token: 'x'.repeat(70 * 1024) }),
  });
  expect(oversized.status()).toBe(413);

  const canonical = await request.get('/api/auth/login', {
    headers: { Host: 'attacker.invalid' },
    maxRedirects: 0,
  });
  expect(canonical.status()).toBe(302);
  expect(canonical.headers().location).toBe(env.APP_URL + '/api/auth/login');
  const cb = await request.get('/api/auth/callback?state=forged&code=fake');
  expect(cb.url()).toContain('authError=expired');
});
test('real Keycloak login, seed UI, worker, permission denial, expiry and logout', async ({
  page,
}) => {
  await login(page);
  await expect(page.getByText('Connected', { exact: true })).toBeVisible();
  // Regression stacks run on localhost, so the development label must still appear here.
  await expect(page.locator('.main > header .environment')).toHaveText('LOCAL');
  const me = await (await page.request.get('/api/me')).json();
  expect(me.user.permissions).toHaveLength(catalog.length);
  const cookie = (await page.context().cookies()).find((x) => x.name === 'rare.sid');
  expect(cookie?.httpOnly).toBe(true);
  expect(cookie?.sameSite).toBe('Lax');
  await page.getByRole('button', { name: 'Users', exact: true }).click();
  await expect(page.getByRole('cell', { name: env.SEED_ADMIN_EMAIL })).toBeVisible();
  await page.getByRole('button', { name: 'Roles & permissions', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Permission catalog' })).toBeVisible();
  await page.getByLabel('Filter permissions').fill('purchase.approve');
  await expect(
    page.getByText('Approve or reject purchase proposals', { exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Availability', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Planning data readiness' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Imports', exact: true })).toBeVisible();
  expect((await page.request.get('/api/audit?limit=101')).status()).toBe(400);
  expect((await page.request.get('/api/audit?cursor=invalid')).status()).toBe(400);
  sql(
    "DELETE FROM role_permissions WHERE role_id='20000000-0000-4000-8000-000000000001' AND permission_code='audit.read'",
  );
  try {
    expect((await page.request.get('/api/audit')).status()).toBe(403);
  } finally {
    sql(
      "INSERT INTO role_permissions(tenant_id,role_id,permission_code) VALUES('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','audit.read') ON CONFLICT DO NOTHING",
    );
  }
  sql("UPDATE app_users SET active=false WHERE id='30000000-0000-4000-8000-000000000001'");
  try {
    expect((await page.request.get('/api/me')).status()).toBe(401);
  } finally {
    sql("UPDATE app_users SET active=true WHERE id='30000000-0000-4000-8000-000000000001'");
  }
  const rejected = await page.request.post('/api/auth/logout', {
    headers: { Origin: env.APP_URL, 'X-CSRF-Token': 'wrong' },
  });
  expect(rejected.status()).toBe(403);
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('link', { name: /sign in securely/i })).toBeVisible();
  expect((await page.request.get('/api/me')).status()).toBe(401);
});
test('responsive dashboard and real-browser screenshots', async ({ page }) => {
  await login(page);
  await expect(page.getByText('Connected', { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.screenshot({ path: '.local/dashboard-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('heading', { name: 'Your operations start here.' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: '.local/dashboard-mobile.png', fullPage: true });
  // Use the real long permissions catalog to catch header scrolling regressions.
  await page.getByRole('button', { name: 'Roles & permissions', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Permission catalog' })).toBeVisible();
  await expect(page.locator('.permission-grid code')).toHaveCount(catalog.length);
  for (const viewport of [
    { width: 1440, height: 700 },
    { width: 390, height: 650 },
  ]) {
    await page.setViewportSize(viewport);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(100);
    await expect.poll(async () => (await page.locator('.main > header').boundingBox())!.y).toBe(0);
    await expect(
      page.locator('.main > header').getByRole('button', { name: 'Sign out' }),
    ).toBeInViewport();
  }
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('link', { name: /sign in securely/i })).toBeVisible();
});

test('the four levers take turns, can be pinned, and cannot lie about what is built', async ({
  page,
}) => {
  // The strip used to highlight Availability alone, hardcoded since the first commit because it
  // was the only module there was. By the time Reach went live the login page had been out of
  // date for weeks and nobody noticed, because nothing asserted it. This is that assertion.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const lit = page.locator('.lever-list .active');
  const copy = page.locator('.lever-text');
  const state = page.locator('.lever-state');

  // It begins at the first lever and moves on by itself.
  await expect(lit).toHaveText('Range');
  await expect.poll(async () => lit.innerText(), { timeout: 9000 }).toBe('Availability');

  // Clicking one stops the rotation: text that rewrites itself needs a way to stop it.
  await page.getByRole('button', { name: 'Reach', exact: true }).click();
  await expect(lit).toHaveText('Reach');
  await expect(page.getByRole('button', { name: 'Reach', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.waitForTimeout(6000);
  await expect(lit).toHaveText('Reach');

  // Each lever says something of its own, in two lines, and claims Live or Coming.
  const claims = new Map<string, string>();
  const said = new Set<string>();
  for (const name of ['Range', 'Availability', 'Reach', 'Engagement']) {
    await page.getByRole('button', { name, exact: true }).click();
    await expect(lit).toHaveText(name);
    const text = await copy.innerText();
    expect(text.split('\n').filter(Boolean).length, `${name} should describe itself`).toBe(2);
    said.add(text);
    // `innerText` is the rendered text, and the pill is uppercased by CSS, so this reads "LIVE".
    claims.set(name, (await state.innerText()).trim().toLowerCase());
  }
  expect(said.size, 'every lever needs its own copy, not a shared line').toBe(4);

  // The same strip is on every Keycloak page, from a template of its own, so the words exist
  // twice: in the app's bundle and in template.ftl. They have to say the same thing. The strip
  // was wrong for weeks in both places at once; two copies is how it would now go wrong in one.
  await page.getByRole('link', { name: /sign in securely/i }).click();
  await page.waitForURL(/\/realms\/rare-os\//, { timeout: 20000 });
  const kcStrip = page.locator('.rare-levers');
  await expect(kcStrip).toBeVisible();
  for (const [name, claim] of claims) {
    await kcStrip.getByRole('button', { name, exact: true }).click();
    await expect(kcStrip.locator('.rare-lever-list button.active')).toHaveText(name);
    expect(
      (await kcStrip.locator('.rare-lever-state').innerText()).trim().toLowerCase(),
      `the sign-in page calls ${name} something the app does not`,
    ).toBe(claim);
    expect(said.has(await kcStrip.locator('.rare-lever-text').innerText())).toBe(true);
  }
  // Keycloak reaches the password page through the same shared template, and there is no point
  // fixing the sign-in page alone — the client found this one on the forgot-password screen.
  await page.getByRole('link', { name: /forgot password/i }).click();
  await expect(page.locator('.rare-levers')).toBeVisible();

  // The claim has to match the build. A lever marked Live must be a module an administrator can
  // actually open; one marked Coming must not be. When Range or Engagement ships, this fails
  // until both pages are told — which is the whole point of checking it here.
  await login(page);
  const rail = await page.locator('aside nav > button').evaluateAll((els) =>
    els.map((el) =>
      Array.from(el.childNodes)
        .filter((n) => !(n instanceof HTMLElement && n.getAttribute('aria-hidden') === 'true'))
        .map((n) => n.textContent ?? '')
        .join('')
        .trim(),
    ),
  );
  for (const [name, claim] of claims)
    expect(
      rail.includes(name),
      `${name} is marked "${claim}" but the rail ${
        rail.includes(name) ? 'does' : 'does not'
      } offer it`,
    ).toBe(claim === 'live');
});

test('gateway outage explains retry and recovers', async ({ page }) => {
  await page.route('**/api/me', (route) =>
    route.fulfill({ status: 502, contentType: 'text/html', body: 'Bad Gateway' }),
  );
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('The server is temporarily unavailable.');
  await page.unroute('**/api/me');
  await page.getByRole('button', { name: 'Retry connection', exact: true }).click();
  await expect(page.getByRole('alert')).not.toBeVisible();
  await expect(page.getByRole('link', { name: /sign in securely/i })).toBeVisible();
});
