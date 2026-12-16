// A photograph of every screen in the app.
//
// This is not a pass/fail test of behaviour — the other specs do that. It exists because a layout
// fault is invisible to assertions: `.hint` had 94 uses and no rule at all, and every one of those
// screens went green in the regression while rendering as unstyled text flush against a border.
//
// So it walks the sidebar — every module, every group, every screen, discovered rather than
// listed, so a screen added tomorrow is photographed too — and writes a full-page PNG of each.
// `scripts/regression.mjs` copies `.local/*.png` into the run's report folder, which is how the
// pictures get out of the disposable stack.
//
// It asserts only what a photograph can honestly check: that every module in the rail was reached,
// that the walk found the screens it should, and that no screen drew an error instead of itself.
//
// Four things about the real sidebar that this has to respect, each of which broke an earlier
// draft of this file (apps/web/src/main.tsx:334-390):
//
//   1. `/` is a landing page, not a redirect to Keycloak. The sign-in link comes first.
//   2. A module button holds an `aria-hidden` icon span before its label, so `innerText` starts
//      with the glyph and never equals the button's accessible name.
//   3. Only the open module renders `.module-group` at all, and only after its master data has
//      loaded — hence the wait, the same one `tests/helpers/nav.ts` makes.
//   4. **One group is open at a time.** `openGroup` is a single value, so opening a group closes
//      the last one and takes its tabs out of the DOM with it. Every group's screens must be read
//      and photographed while that group is the open one.
import { loadTestEnvironment } from './helpers/test-environment.mjs';
import { completeTestMfa } from './helpers/mfa';
import { test, expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const env = loadTestEnvironment();

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);

test('UI audit: a photograph of every screen', async ({ page }) => {
  test.setTimeout(30 * 60 * 1000);
  mkdirSync('.local', { recursive: true });

  await page.goto('/');
  await page.getByRole('link', { name: /sign in securely/i }).click();
  await page.locator('#username').fill(env.SEED_ADMIN_EMAIL);
  await page.locator('#password').fill(env.SEED_ADMIN_PASSWORD);
  await page.locator('#kc-login').click();
  await completeTestMfa(page, env.SEED_ADMIN_EMAIL);
  await expect(page.getByRole('heading', { name: 'Your operations start here.' })).toBeVisible();

  let shot = 0;
  // A screen that refuses on purpose is not a screen that broke, and the two must not be counted
  // together. This audit signs in as the seed admin, who is deliberately **not** a field rep, so
  // every rep-personal screen — My day, Register, My plan, Plan vs actual, Field app, Visits, My
  // expenses — correctly answers 403 NOT_A_FIELD_REP and says so (reach-attendance.controller.ts).
  // That is the right behaviour, photographed as evidence, not a fault. Anything else is a fault.
  const faults: string[] = [];
  const refusals: string[] = [];
  let waits = 0;
  const take = async (name: string) => {
    shot += 1;
    // This walk photographs every screen in the app through one sign-in, far faster than a person
    // could click, so it spends an ordinary session's whole quota (180 a minute) and the limiter
    // answers 429 — correctly. A screen refused its data is not a screen that broke, and a
    // picture of the limiter is not a picture of the screen. So the audit waits the window out
    // and takes the photograph it came for. Two waits are allowed; a third means something other
    // than pacing is wrong, and then the message is recorded as the fault it is.
    for (let attempt = 0; ; attempt++) {
      // Settle: the screens fetch on mount, and a photograph of a spinner tells nobody anything.
      // The beat comes first and the settle second, in that order: React issues a screen's fetch
      // after the click has painted, so asking whether the network is idle in the same breath as
      // the click asks about a page that has not sent its request yet -- and the answer is a
      // confident "yes" about a screen still showing "Loading…".
      await page.waitForTimeout(300);
      await page.waitForLoadState('networkidle').catch(() => undefined);
      await page.screenshot({
        path: `.local/ui-${String(shot).padStart(3, '0')}-${slug(name)}.png`,
        fullPage: true,
      });
      // The only thing a picture can be wrong about: an error where the screen should be.
      const broken = page.locator('.error[role="alert"]');
      if (!(await broken.count())) return;
      const said = (await broken.first().innerText()).replace(/\s+/g, ' ').trim();
      const waitFor = /Too many requests\. Wait (\d+) seconds/.exec(said);
      if (waitFor && attempt < 2) {
        waits += 1;
        console.warn(`[rate-limit] ${name} was refused its data; waiting ${waitFor[1]}s`);
        await page.waitForTimeout((Number(waitFor[1]) + 1) * 1000);
        // Not `page.reload()`: which screen is open is React state, not a URL, so reloading
        // would quietly photograph the landing page under this screen's name. The banner
        // carries its own Retry; where it does not, the shell's Refresh asks again.
        const retry = broken.first().getByRole('button');
        if (await retry.count()) await retry.first().click();
        else await page.getByRole('button', { name: '↻ Refresh' }).first().click();
        continue;
      }
      const line = `${name}: ${said.slice(0, 160)}`;
      (/is not linked to a field rep/.test(said) ? refusals : faults).push(line);
      return;
    }
  };

  // Every module in the rail. Direct children of the sidebar's nav are the module buttons; a
  // screen's own button is nested inside `.module-tree`, so `>` excludes it. The label is read
  // without the `aria-hidden` icon, because the glyph is not part of the name.
  const railButtons = page.locator('aside nav > button');
  const modules = await railButtons.evaluateAll((els) =>
    els.map((el) =>
      Array.from(el.childNodes)
        .filter((n) => !(n instanceof HTMLElement && n.getAttribute('aria-hidden') === 'true'))
        .map((n) => n.textContent ?? '')
        .join('')
        .trim(),
    ),
  );
  expect(modules.length, 'the seed admin should see every module in the rail').toBeGreaterThan(5);
  console.log(`[ui-audit] ${modules.length} modules: ${modules.join(' · ')}`);

  for (let m = 0; m < modules.length; m += 1) {
    const module = modules[m];
    // By index, not by name: the rail is stable, and the name match is what an icon would spoil.
    await railButtons.nth(m).click();
    await take(`${module}-landing`);

    const groups = page.locator('.module-group');
    // A module reports its menu to the sidebar once its own master data has answered, which is
    // after the click, not with it. An empty sidebar is therefore believed only after the module
    // has had a chance to fill it: reading the count straight away once turned the whole app into
    // eight one-screen modules, 8 photographs instead of 129, because every module was still
    // loading. A module that really has one screen waits here and finds nothing, which costs the
    // walk a few seconds and is the cheaper of the two mistakes.
    await groups
      .first()
      .waitFor({ state: 'attached', timeout: 5000 })
      .catch(() => undefined);
    // A module without a screen tree is one screen, already photographed above.
    if (!(await groups.count())) {
      console.log(`[ui-audit] ${module}: no screen tree`);
      continue;
    }
    // The tree appears once the module's master data has loaded (see helpers/nav.ts).
    await groups
      .first()
      .locator('.module-group-head')
      .waitFor({ state: 'visible', timeout: 20000 });

    const total = await groups.count();
    const seen: string[] = [];
    for (let g = 0; g < total; g += 1) {
      const group = groups.nth(g);
      const head = group.locator('.module-group-head');
      // The heading carries the group's name and, in a `<small>`, the engine behind it. Only the
      // name belongs in a filename: with the subtitle in, every photograph of a group was called
      // "reach-customers-the-register-the-rounds-and-the-" and the screen's own name fell off.
      const label = await head.evaluate((el) => {
        const copy = el.cloneNode(true) as HTMLElement;
        copy.querySelectorAll('small, [aria-hidden="true"]').forEach((n) => n.remove());
        return (copy.textContent ?? '').replace(/\s+/g, ' ').trim();
      });
      // Opening this group closes whichever was open, so its screens are read now, not earlier.
      if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click();
      const tabs = group.getByRole('tab');
      await tabs.first().waitFor({ state: 'visible', timeout: 20000 });
      const screens = (await tabs.allInnerTexts()).map((t) => t.trim()).filter(Boolean);
      for (let s = 0; s < screens.length; s += 1) {
        // Clicking a screen leaves the group open, so the list stays put under us.
        await tabs.nth(s).click();
        await take(`${module}-${label}-${screens[s]}`);
        seen.push(screens[s]);
      }
    }
    console.log(`[ui-audit] ${module}: ${seen.length} screens — ${seen.join(', ')}`);
    expect(seen.length, `${module} has groups, so it must have screens`).toBeGreaterThan(0);
  }

  console.log(`[ui-audit] ${shot} screens photographed`);
  for (const line of refusals) console.log(`[ui-audit] refused on purpose — ${line}`);
  for (const line of faults) console.warn(`[ui-audit] FAULT ON SCREEN — ${line}`);
  // A floor, not a target: it catches a walk that silently stopped finding screens.
  expect(shot, 'the walk should reach the whole app, not a corner of it').toBeGreaterThan(80);
  expect(faults, 'no screen should render an error instead of itself').toEqual([]);
  // Said out loud rather than hidden: the walk is fast enough to spend a session's quota, and
  // how often it had to wait is how close this audit is to outgrowing one sign-in.
  console.log(`[ui-audit] ${shot} screens photographed, ${waits} wait(s) for the rate limiter`);
  // The admin is not a rep, so the rep-personal screens refuse — but only those. If this grows,
  // a screen that should serve an administrator has started refusing one.
  expect(refusals.length, 'only the rep-personal screens may refuse an administrator').toBe(7);
});
