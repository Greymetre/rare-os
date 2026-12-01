// RCH-8 the field app, from the server's side of the wire.
//
// Its acceptance is one sentence from the milestone plan, and this spec is that sentence carried
// out as far as a test runner can reach:
//
//   "Airplane mode mein poora beat complete karo — check-in, order, photo. App band karo,
//    kholo, kharab network par jodo — sab kuch exactly ek baar pahunche."
//
// The app is now an installed Expo app, so a browser cannot drive it. What a browser could never
// prove anyway is the part that matters, and that is what this spec proves instead:
//
//   * a phone gets in through its own Keycloak client with the **direct grant**, exactly as
//     `apps/mobile/src/auth.ts` does since RCH-10 — including that the browser path is closed on
//     that client, that a wrong password is refused, and that the web client will not open on a
//     password alone;
//   * a whole beat is built while there is no network at all — RCH-9 added the shelf audit, the
//     document collected at the counter and the tag to it — using the **real queue engine** and
//     the **real payload builders** the app itself uses, so the field names, the ordering and the
//     dependencies under test are the ones that ship;
//   * the queue survives being written out and read back, which is what "close the app and open
//     it" means for data that lives in SQLite;
//   * then the queue is drained against the real routes, and everything arrives, each thing
//     exactly once — including work sent twice on purpose, because the retry that makes a
//     dropped line survivable is only safe if the server recognises a repeat.
//
// What this spec does not cover is the screens. `apps/mobile/src/sync.ts` is the hands that do
// here what the driver below does, and the rules it obeys are in `tests/sync-queue.test.mjs`
// (23 tests) and `tests/field-payloads.test.mjs` (the payload shapes, against these same
// routes). The user interface needs a device or an emulator; see docs/REACH_TEST_GUIDE_HINGLISH.md
// for the walk through Expo Go.
import { loadTestEnvironment } from './helpers/test-environment.mjs';
import { completeTestMfa } from './helpers/mfa';
import { openScreen } from './helpers/nav';
import { withRateLimitRetry } from './helpers/api';
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  applyResult,
  cascadeBlocks,
  idMapOf,
  kindOf,
  queueItem,
  queueSummary,
  readyToSend,
  resolveLinks,
} from '../packages/engines/sync-queue.mjs';
import {
  checkIn,
  checkOut,
  dayEnd,
  dayStart,
  kycDocument,
  order,
  photo,
  receipt,
  stockCheck,
  tagOutlet,
  visitSkip,
} from '../packages/engines/field-payloads.mjs';
import { SKIP_LABELS } from '../packages/engines/visit.mjs';
import { alertsFrom } from '../packages/engines/alerts.mjs';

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

// A one-pixel PNG. The photo path has to carry real bytes, because the server inspects them and
// refuses anything that is not actually an image.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

const base64url = (input: Buffer) =>
  input.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

test('RCH-8 and RCH-9 the field app: a whole beat built with no network, reopened, arriving exactly once', async ({
  page,
  browser,
  request,
}) => {
  test.setTimeout(600000);
  const suffix = Date.now().toString().slice(-6),
    p = 'M' + suffix,
    repUserId = randomUUID(),
    repEmail = `fieldrep.${suffix}@example.test`,
    PASSWORD = 'Reach-Mobile-2026!';
  let tenantId = '',
    repRole = '',
    repIdentity = '',
    repId = '',
    mobile: any = null;

  const token = (
    await (
      await request.post(env.AUTH_URL + '/realms/rare-os/protocol/openid-connect/token', {
        form: {
          grant_type: 'client_credentials',
          client_id: 'rare-os-identity',
          client_secret: env.IDENTITY_CLIENT_SECRET,
        },
      })
    ).json()
  ).access_token;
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

  try {
    tenantId = me.user.tenant_id;
    expect(tenantId, 'the signed-in company is needed to clean up safely').toMatch(
      /^[0-9a-f-]{36}$/,
    );

    // ---------- The ground a day stands on ----------
    await ok('units', 'POST', { code: p + 'NOS', name: 'Pieces', decimals: 0 });
    await ok('masters/items', 'POST', {
      code: p + 'CHAIR',
      name: 'Moulded chair',
      item_type: 'FG',
      make_buy: 'MAKE',
      base_unit: p + 'NOS',
    });
    await ok('masters/territories', 'POST', { code: p + 'T', name: 'Field territory' });
    await ok('masters/rep_grades', 'POST', { code: p + 'G', name: 'Officer', rank: 1 });
    await ok('masters/work_types', 'POST', {
      code: p + 'F',
      name: 'Field working',
      // No location needed to start, so the test does not depend on a headless browser's GPS.
      needs_location: false,
      counts_present: true,
    });
    // A shop that needs no paperwork and has no credit limit, so nothing about this test is
    // about holds — it is about whether the work arrives at all.
    await ok('masters/customer_types', 'POST', {
      code: p + 'RET',
      name: 'Retailer',
      checkin_radius_m: 500,
      on_beat_plan: true,
      needs_approval: false,
      kyc_before_order: false,
      order_route: 'NONE',
    });
    await ok('masters/price_list_items', 'POST', {
      type: p + 'RET',
      item: p + 'CHAIR',
      rate: '240.0000',
      gst_pct: '18.00',
      from_date: '2020-01-01',
    });
    // RCH-9: a document this kind of shop is asked for, so the phone has something real to
    // photograph. Optional (`O`), because `kyc_before_order` is false above and this test is not
    // about holds.
    await ok('masters/kyc_types', 'POST', {
      code: p + 'GST',
      name: 'GST certificate',
      number_check: 'gstin',
    });
    await ok('masters/kyc_rules', 'POST', {
      type: p + 'RET',
      kyc_type: p + 'GST',
      requirement: 'O',
    });
    await ok('masters/beats', 'POST', {
      code: p + 'B1',
      name: 'Field round',
      territory: p + 'T',
      run_days: 'MON,TUE,WED,THU,FRI,SAT,SUN',
    });
    repId = (
      await ok('masters/field_reps', 'POST', {
        code: p + 'R',
        name: 'Kiran Field',
        grade: p + 'G',
        territory: p + 'T',
        hq_town: 'Rohtak',
      })
    ).id;
    await ok('masters/beat_assignments', 'POST', {
      beat: p + 'B1',
      rep: p + 'R',
      from_date: '2026-01-01',
    });
    const shops: string[] = [];
    for (const n of [1, 2])
      shops.push(
        (
          await ok('reach/customers', 'POST', {
            code: `${p}C${n}`,
            type: p + 'RET',
            name: `Field shop ${n}`,
            territory: p + 'T',
            beat: p + 'B1',
            town: 'Rohtak',
          })
        ).id,
      );

    // ---------- A rep who may do the whole day from a phone ----------
    repRole = (
      await ok('roles', 'POST', {
        name: p + ' Field rep',
        permissions: [
          'dashboard.read',
          'reach.attend',
          'reach.visit',
          'reach.order',
          'reach.collect',
          // RCH-9. Three acts at the counter, each its own right. Note what is NOT here:
          // `reach.kyc`, which decides a document, and `reach.manage`, which edits every field
          // master. A rep collects and tags; somebody else decides.
          'reach.stock',
          'reach.kyc_collect',
          'reach.tag',
          // The catalogue's own rule: uploading a photo requires being able to read one back.
          'files.read',
          'files.upload',
        ],
      })
    ).id;
    await ok('users', 'POST', {
      requestId: repUserId,
      name: 'Kiran Field',
      email: repEmail,
      roleId: repRole,
    });
    repIdentity = sql(`SELECT identity_id FROM app_users WHERE id='${repUserId}'`);
    expect(
      (
        await request.put(
          env.AUTH_URL + '/admin/realms/rare-os/users/' + repIdentity + '/reset-password',
          {
            headers: kcHeaders,
            data: { type: 'password', value: PASSWORD, temporary: false },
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
    sql(`UPDATE field_reps SET user_id='${repUserId}' WHERE id='${repId}'`);

    // Today's round, approved. Written directly because this spec is about the phone, not about
    // the planning screens, which RCH-3 already proves.
    const today = sql(`SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date::text`);
    const planId = randomUUID();
    const beatId = sql(`SELECT id FROM beats WHERE tenant_id='${tenantId}' AND code='${p}B1'`);
    sql(`INSERT INTO tour_plans(id,tenant_id,rep_id,plan_month,status,submitted_at,decided_at)
         VALUES('${planId}','${tenantId}','${repId}',date_trunc('month','${today}'::date)::date,'APPROVED',now(),now());
         INSERT INTO tour_plan_days(tenant_id,plan_id,work_date,beat_id,outlet_count)
         VALUES('${tenantId}','${planId}','${today}','${beatId}',2);`);

    // ---------- The phone gets in on its own client ----------
    //
    // RCH-10: the sign-in is inside the app, by the company's decision, so this is the **direct
    // grant** — the app sends the email and the password to the token endpoint itself. There is
    // no browser, no redirect and no authorization code anywhere in this flow, which is what
    // "the rep never leaves the app" means in practice.
    const phone = await browser.newContext();
    mobile = phone;
    const net = phone.request;
    const realm = env.AUTH_URL + '/realms/rare-os/protocol/openid-connect';

    const exchanged = await net.post(realm + '/token', {
      form: {
        grant_type: 'password',
        client_id: 'rare-os-mobile',
        username: repEmail,
        password: PASSWORD,
        scope: 'openid offline_access',
      },
    });
    expect(exchanged.ok(), `the sign-in failed: ${await exchanged.text()}`).toBe(true);
    const tokens = await exchanged.json();
    const deviceToken: string = tokens.access_token;
    // `offline_access` was asked for, so the phone can still send at six in the evening.
    expect(
      tokens.refresh_token,
      'no refresh token: the phone would sign out mid-beat',
    ).toBeTruthy();

    const asPhone = (path: string, method = 'GET', data?: unknown) =>
      withRateLimitRetry(() =>
        net.fetch(env.APP_URL + '/api/' + path, {
          method,
          headers: {
            Authorization: 'Bearer ' + deviceToken,
            ...(data === undefined ? {} : { 'content-type': 'application/json' }),
          },
          ...(data === undefined ? {} : { data }),
        }),
      );

    // ---------- The day comes down in one request ----------
    const dayResponse = await asPhone('reach/device/day');
    expect(dayResponse.ok(), `the day did not load: ${await dayResponse.text()}`).toBe(true);
    const dayPayload = await dayResponse.json();
    expect(dayPayload.rep.code).toBe(p + 'R');
    expect(dayPayload.server_date).toBe(today);
    expect(dayPayload.stops.map((s: any) => s.code)).toEqual([p + 'C1', p + 'C2']);
    // The prices for the one type of shop on this round, and no others.
    expect(dayPayload.prices.length).toBe(1);
    expect(dayPayload.prices[0].item).toBe(p + 'CHAIR');
    // What this login may send, so the app can hide what it cannot.
    expect(dayPayload.permissions).toContain('visit.checkin');
    expect(dayPayload.permissions).toContain('order.place');
    const itemId = dayPayload.prices[0].item_id;
    const shopOne = dayPayload.stops[0].customer_id;
    const shopTwo = dayPayload.stops[1].customer_id;

    // ---------- RCH-9: what the phone needs for the three new acts ----------
    //
    // Both lists travel with the day for the same reason the price list does: a rep in a market
    // with no signal cannot fetch them. The shelf sheet is the price list read without its
    // rates, which is checked here rather than assumed — holding `reach.stock` must never
    // disclose what a shop pays.
    const shelfSheet = dayPayload.shelf.filter(
      (s: any) => s.type_id === dayPayload.stops[0].type_id,
    );
    expect(shelfSheet.length).toBeGreaterThan(0);
    expect(Object.keys(shelfSheet[0]).sort()).toEqual(['item', 'item_id', 'item_name', 'type_id']);
    const askedFor = dayPayload.kyc[dayPayload.stops[0].type_id] ?? [];
    expect(askedFor.length).toBeGreaterThan(0);
    const kycTypeId = askedFor[0].id;
    // A GSTIN the server's own validator accepts; a wrong one is refused, which is the point of
    // sending it from the phone at all.
    const GSTIN = '27AAAAA0000A1Z5';
    for (const kind of ['stock.check', 'kyc.collect', 'outlet.tag'])
      expect(dayPayload.permissions, `the phone is told it may ${kind}`).toContain(kind);

    // ---------- RCH-11: what the outlet screen and the inbox need ----------
    //
    // Four columns and three keys, each answering a question the client's own designs ask and the
    // first build could not. They are asserted here rather than trusted because every one of them
    // is read on a screen a rep uses standing at a counter with no signal: if the day stops
    // carrying them, the screen has nothing to fall back on.
    expect(dayPayload.permissions, 'the phone is told it may skip a shop').toContain('visit.skip');
    for (const key of ['phone', 'objective', 'visit_norm_per_month'])
      expect(
        Object.keys(dayPayload.stops[0]),
        `the outlet screen needs ${key} and the day does not carry it`,
      ).toContain(key);
    // The plan behind the round, so the phone can tell "no shops today" from "nobody approved
    // your month" — the same empty screen with two different answers.
    expect(dayPayload.plan?.status, 'the approved plan is not reported').toBe('APPROVED');
    // The month's three figures, worked out by the same functions the desk app reads.
    expect(dayPayload.standing, 'the month tiles are missing').toBeTruthy();
    expect(dayPayload.standing.month).toBe(today.slice(0, 7));
    expect(typeof dayPayload.standing.days_present).toBe('number');
    // Nothing has happened today yet, so both lists are empty and the inbox says the day has
    // not been started. This is the engine the phone itself runs, on the payload it was handed.
    expect(dayPayload.visited).toEqual([]);
    expect(dayPayload.skipped).toEqual([]);
    const opening = alertsFrom({ day: dayPayload, queue: { waiting: 0, blocked: 0 } });
    expect(
      opening.map((a: any) => a.code),
      `the inbox opened with: ${opening.map((a: any) => a.code).join(', ')}`,
    ).toContain('DAY_NOT_STARTED');

    // ---------- A whole beat, with no network at all ----------
    //
    // Nothing below touches the wire. This is the queue the app would hold at the end of a day
    // out of coverage, built by the same engine and the same payload builders that ship.
    let seq = 0;
    const queue: any[] = [];
    const add = (
      kind: string,
      payload: Record<string, unknown>,
      label: string,
      extra: any = {},
    ) => {
      const item = {
        ...queueItem({
          kind,
          payload,
          localId: extra.localId ?? 'local:' + randomUUID(),
          clientRef: randomUUID(),
          seq: (seq += 1),
        }),
        label,
        ...extra,
      };
      queue.push(item);
      return item;
    };

    const fix = { latitude: 28.8955, longitude: 76.6066, accuracy_m: 12 };

    // RCH-11. The shops are created without coordinates, so nothing in this fixture had a pin to
    // measure a distance against — an untagged shop leaves the distance unknown, which is the
    // documented rule and is covered by `tests/visit.test.mjs`. What that rule cannot show is
    // that the **route** measures when it can, so the second shop is given a pin here, at exactly
    // the coordinates the rep will report from. The distance is then deterministically nil and
    // inside any radius, which is what makes the assertion below mean something.
    //
    // `geo_tagged_at` is set with it because `trade_customers` insists a shop with coordinates
    // also records when they were taken — the same CHECK that caught the demo seeder.
    sql(`UPDATE trade_customers SET latitude=${fix.latitude}, longitude=${fix.longitude},
           geo_source='PIN', geo_tagged_at=now()
         WHERE tenant_id='${tenantId}' AND id='${shopTwo}'`);
    add(
      'attendance.start',
      dayStart({ workTypeId: dayPayload.work_types[0].id, fix }),
      'Day started',
    );
    const shelf = add('file.upload', photo({ purpose: 'shelf', name: 'shelf.png' }), 'Photo');
    const arrival = add(
      'visit.checkin',
      checkIn({ customerId: shopOne, fix, fileId: shelf.localId }),
      'Check-in',
    );
    add(
      'order.place',
      order({
        customerId: shopOne,
        visitId: arrival.localId,
        lines: [{ item_id: itemId, units: 4 }],
      }),
      'Order',
    );
    add(
      'receipt.collect',
      receipt({ customerId: shopOne, amount: 500, mode: 'CASH', fix }),
      'Collection',
    );
    // RCH-9: the shelf. The only kind that waits for two things — the photo taken on arrival and
    // the call itself — and both are still local ids at this moment.
    add(
      'stock.check',
      stockCheck({
        customerId: shopOne,
        visitId: arrival.localId,
        fileId: shelf.localId,
        lines: [{ item_id: itemId, state: 'OUT' }],
      }),
      'Shelf',
    );
    // RCH-9: a document photographed at the counter, waiting on its own photo.
    const paper = add('file.upload', photo({ purpose: 'kyc', name: 'kyc.png' }), 'Document photo');
    add(
      'kyc.collect',
      kycDocument({
        customerId: shopOne,
        kycTypeId: kycTypeId,
        fileId: paper.localId,
        number: GSTIN,
      }),
      'KYC document',
    );
    // RCH-9: where the shop actually is. Waits for nothing.
    add(
      'outlet.tag',
      tagOutlet({ customerId: shopOne, fix, reason: 'moved two doors down' }),
      'Tag',
    );
    add(
      'visit.checkout',
      checkOut({ visitId: arrival.localId, version: 1, answers: {}, fix }),
      'Check-out',
    );
    // RCH-11: the second shop on the round was shut. It waits for nothing — nothing happened at
    // that counter, which is the whole content of the record — and it carries the full fix,
    // because "the shop was closed" said from the doorstep and the same words said from the
    // depot are different statements.
    add(
      'visit.skip',
      visitSkip({
        customerId: shopTwo,
        reason: 'CLOSED',
        note: 'shutter down, neighbour says back Monday',
        fix,
      }),
      'Second shop not called on',
    );
    add('attendance.end', dayEnd({ fix, version: 1 }), 'Day ended');

    // Twelve pieces of work, none of them sent, and the queue says so in the words a rep reads.
    expect(queueSummary(queue).queued).toBe(12);
    expect(queueSummary(queue).sent).toBe(0);
    expect(queueSummary(queue).blocked).toBe(0);

    // ---------- Closing the app and opening it again ----------
    //
    // On a phone the queue is in SQLite, so this is the part that must survive. Written out and
    // read back proves no item depends on anything held in memory — the fault that made an
    // earlier build advance one step per pass and then sit, with nothing blocked and no error.
    const reopened = JSON.parse(JSON.stringify(queue));
    expect(reopened).toEqual(queue);
    expect(reopened.filter((i: any) => i.state === 'QUEUED').length).toBe(12);

    // ---------- The network comes back ----------
    //
    // The engine decides what goes and in what order; this loop only does what it is told, the
    // way `apps/mobile/src/sync.ts` does. One at a time, in the order the rep worked.
    const sent: string[] = [];
    async function drain(items: any[]) {
      let live = cascadeBlocks(items);
      for (let pass = 0; pass < 60; pass += 1) {
        const [next] = readyToSend(live, { now: Date.now(), limit: 1 });
        if (!next) break;
        const spec = kindOf(next.kind)!;
        const resolved = resolveLinks({
          path: spec.path,
          payload: next.payload,
          idMap: idMapOf(live),
        });
        expect(resolved.ready, `${next.kind} was offered with ${resolved.missing} unresolved`).toBe(
          true,
        );

        let response;
        if (spec.binary) {
          const query = new URLSearchParams({
            purpose: String(next.payload.purpose),
            ref: next.clientRef,
            name: String(next.payload.name),
          });
          response = await withRateLimitRetry(() =>
            net.fetch(env.APP_URL + '/api/' + resolved.path + '?' + query.toString(), {
              method: 'POST',
              headers: { Authorization: 'Bearer ' + deviceToken, 'content-type': 'image/png' },
              data: PNG,
            }),
          );
        } else {
          response = await asPhone(resolved.path, spec.method, resolved.payload);
        }

        const body = await response.json().catch(() => null);
        const result = response.ok()
          ? { ok: true, status: response.status(), body: body ?? {} }
          : {
              ok: false,
              status: response.status(),
              code: body?.code ?? body?.error?.code ?? '',
              message: body?.message ?? body?.error?.message ?? '',
            };
        const after = applyResult(next, result, { now: Date.now() });
        sent.push(`${next.kind} → ${response.status()}`);
        live = cascadeBlocks(live.map((i: any) => (i.localId === after.localId ? after : i)));
      }
      return live;
    }

    const drained = await drain(reopened);
    const stopped = drained
      .filter((i: any) => i.state === 'BLOCKED')
      .map((i: any) => `${i.kind}: ${i.lastCode} ${i.lastError}`);
    // Say why, in the message. "5 waiting" sends you back to containers that are already gone.
    expect(stopped, `the queue stopped on: ${stopped.join(' | ')}`).toEqual([]);
    expect(queueSummary(drained).sent, `what went up: ${sent.join(', ')}`).toBe(12);
    expect(queueSummary(drained).queued).toBe(0);

    // ---------- It all arrived, and the links held ----------
    const visitId = sql(
      `SELECT id FROM visits WHERE tenant_id='${tenantId}' AND customer_id='${shopOne}'`,
    );
    expect(visitId, 'the visit did not arrive').toMatch(/^[0-9a-f-]{36}$/);
    // The order was taken while the visit had no identity on the server at all, and it still
    // arrived pointing at the right one.
    expect(
      sql(
        `SELECT visit_id FROM trade_orders WHERE tenant_id='${tenantId}' AND customer_id='${shopOne}'`,
      ),
    ).toBe(visitId);
    expect(
      sql(`SELECT units::int FROM trade_order_lines WHERE tenant_id='${tenantId}' AND order_id IN
           (SELECT id FROM trade_orders WHERE customer_id='${shopOne}')`),
    ).toBe('4');
    // The photo taken at the counter is on the visit, which is what `visits.file_id` is for.
    expect(
      sql(
        `SELECT file_id IS NOT NULL FROM visits WHERE tenant_id='${tenantId}' AND id='${visitId}'`,
      ),
    ).toBe('t');
    expect(
      sql(
        `SELECT amount::int FROM trade_receipts WHERE tenant_id='${tenantId}' AND customer_id='${shopOne}'`,
      ),
    ).toBe('500');
    expect(
      sql(
        `SELECT checked_out_at IS NOT NULL FROM visits WHERE tenant_id='${tenantId}' AND id='${visitId}'`,
      ),
    ).toBe('t');
    expect(
      sql(`SELECT started_at IS NOT NULL AND ended_at IS NOT NULL FROM attendance_days
           WHERE tenant_id='${tenantId}' AND rep_id='${repId}'`),
    ).toBe('t');

    // ---------- RCH-9: the shelf, the document and the tag ----------
    //
    // The shelf audit is the one that proves the two-parent rule end to end: it was saved on the
    // phone when neither the photo nor the visit had any identity on the server, and it arrived
    // pointing at both.
    const checkId = sql(
      `SELECT id FROM stock_checks WHERE tenant_id='${tenantId}' AND customer_id='${shopOne}'`,
    );
    expect(checkId, 'the shelf audit did not arrive').toMatch(/^[0-9a-f-]{36}$/);
    expect(
      sql(`SELECT visit_id FROM stock_checks WHERE tenant_id='${tenantId}' AND id='${checkId}'`),
      'the shelf audit did not find its visit',
    ).toBe(visitId);
    expect(
      sql(
        `SELECT file_id IS NOT NULL FROM stock_checks WHERE tenant_id='${tenantId}' AND id='${checkId}'`,
      ),
      'the shelf audit did not find its photo',
    ).toBe('t');
    expect(
      sql(
        `SELECT state FROM stock_check_items WHERE tenant_id='${tenantId}' AND check_id='${checkId}'`,
      ),
    ).toBe('OUT');

    // The document was collected, not decided. A rep holds `reach.kyc_collect` and nothing more,
    // so what arrives is waiting for somebody else.
    expect(
      sql(
        `SELECT status FROM kyc_documents WHERE tenant_id='${tenantId}' AND customer_id='${shopOne}'`,
      ),
      'a rep decided their own document',
    ).toBe('PENDING');
    expect(
      sql(
        `SELECT number FROM kyc_documents WHERE tenant_id='${tenantId}' AND customer_id='${shopOne}'`,
      ),
    ).toBe(GSTIN);

    // The tag arrived. Whether it applied straight away or went to the approval queue is the
    // server's decision about distance, not this test's business — either is a real outcome.
    expect(
      sql(
        `SELECT count(*) FROM customer_geo_log WHERE tenant_id='${tenantId}' AND customer_id='${shopOne}'`,
      ),
      'the tag did not arrive',
    ).toBe('1');

    // ---------- RCH-11: the shop that was not called on ----------
    //
    // The hole in the round now has a name. Three things are checked, and each one is a rule the
    // migration and the route were written for rather than a column being echoed back.
    const skipId = sql(
      `SELECT id FROM visit_skips WHERE tenant_id='${tenantId}' AND customer_id='${shopTwo}'`,
    );
    expect(skipId, 'the skip did not arrive').toMatch(/^[0-9a-f-]{36}$/);
    expect(
      sql(`SELECT reason FROM visit_skips WHERE tenant_id='${tenantId}' AND id='${skipId}'`),
    ).toBe('CLOSED');
    // Where the rep stood is recorded, which is the only thing that makes "the shop was closed"
    // checkable later.
    expect(
      sql(
        `SELECT latitude IS NOT NULL AND source = 'DEVICE' FROM visit_skips
           WHERE tenant_id='${tenantId}' AND id='${skipId}'`,
      ),
      'the skip did not record where it was taken',
    ).toBe('t');
    // And the distance was measured by the same engine a check-in uses. The rep reported from
    // the shop's own pin, so it is nil and inside the fence — what matters is that it was
    // measured at all, because an unmeasured skip is an unverifiable one.
    expect(
      sql(
        `SELECT distance_m = 0 AND out_of_fence = false FROM visit_skips
           WHERE tenant_id='${tenantId}' AND id='${skipId}'`,
      ),
      'the skip was stored without a measured distance',
    ).toBe('t');
    // The rep is the signed-in login, never a field in the body.
    expect(
      sql(`SELECT rep_id FROM visit_skips WHERE tenant_id='${tenantId}' AND id='${skipId}'`),
    ).toBe(repId);

    // A shop that was called on cannot also be recorded as missed. This is the only refusal the
    // route has, and it exists because the two records would otherwise contradict each other.
    const contradiction = await asPhone('reach/visits/skip', 'POST', {
      customer_id: shopOne,
      reason: 'CLOSED',
      note: '',
      client_ref: randomUUID(),
      latitude: fix.latitude,
      longitude: fix.longitude,
      accuracy_m: fix.accuracy_m,
      source: 'DEVICE',
    });
    expect(contradiction.status(), 'a visited shop was accepted as missed').toBe(409);
    // Read the same way the drain loop above reads a refusal: this API wraps an error, so the
    // code is under `error`, and a bare `body.code` is quietly `undefined` rather than wrong.
    const refusal = await contradiction.json();
    expect(refusal?.code ?? refusal?.error?.code).toBe('ALREADY_VISITED');

    // "Something else" with nothing after it records that a shop was missed and nothing about
    // why, so the engine refuses it and the route says so in words.
    const bare = await asPhone('reach/visits/skip', 'POST', {
      customer_id: shopTwo,
      reason: 'OTHER',
      note: '',
      client_ref: randomUUID(),
    });
    expect(bare.status(), 'an unexplained "something else" was accepted').toBe(400);

    // A reason outside the set is named, not quietly filed as OTHER.
    const nonsense = await asPhone('reach/visits/skip', 'POST', {
      customer_id: shopTwo,
      reason: 'SHUTTERED',
      note: '',
      client_ref: randomUUID(),
    });
    expect(nonsense.status()).toBe(400);
    expect(await nonsense.text()).toContain(SKIP_LABELS.CLOSED);

    // ---------- RCH-11: the shop's own history, as the outlet screen reads it ----------
    const history = await asPhone(`reach/device/customer/${shopTwo}/history`);
    expect(history.ok(), `the history did not load: ${await history.text()}`).toBe(true);
    const past = await history.json();
    expect(past.customer.id).toBe(shopTwo);
    expect(past.skips.length, 'the shop that was shut has no record of it').toBe(1);
    expect(past.skips[0].reason).toBe('CLOSED');
    expect(past.visits.length, 'nobody has called on the second shop').toBe(0);
    // The shop that was called on reads the other way round.
    const visitedHistory = await (await asPhone(`reach/device/customer/${shopOne}/history`)).json();
    expect(visitedHistory.visits.length).toBeGreaterThan(0);
    expect(visitedHistory.skips.length).toBe(0);

    // ---------- Sending the same work twice is free ----------
    //
    // This is the keystone. A retry is only safe if the server recognises a repeat, so the
    // repeats are sent on purpose and the rows are counted.
    const repeated = await drain(
      reopened.map((i: any) => ({
        ...i,
        state: 'QUEUED',
        attempts: 0,
        retryAfter: 0,
        sentAt: null,
      })),
    );
    const blockedOnRepeat = repeated
      .filter((i: any) => i.state === 'BLOCKED')
      .map((i: any) => `${i.kind}: ${i.lastCode} ${i.lastError}`);
    expect(blockedOnRepeat, `a repeat was refused: ${blockedOnRepeat.join(' | ')}`).toEqual([]);

    expect(
      sql(
        `SELECT count(*) FROM trade_orders WHERE tenant_id='${tenantId}' AND customer_id='${shopOne}'`,
      ),
      'the same order arrived twice',
    ).toBe('1');
    expect(
      sql(
        `SELECT count(*) FROM trade_receipts WHERE tenant_id='${tenantId}' AND customer_id='${shopOne}'`,
      ),
      'the same collection arrived twice',
    ).toBe('1');
    expect(
      sql(`SELECT count(*) FROM visits WHERE tenant_id='${tenantId}' AND customer_id='${shopOne}'`),
      'the same check-in became two visits',
    ).toBe('1');
    expect(
      sql(
        `SELECT count(*) FROM attendance_days WHERE tenant_id='${tenantId}' AND rep_id='${repId}'`,
      ),
      'the day was started twice',
    ).toBe('1');
    expect(
      sql(
        `SELECT count(*) FROM stored_files WHERE tenant_id='${tenantId}' AND uploaded_by='${repUserId}'`,
      ),
      'a photo was stored twice',
      // Two photos, not one: the shelf and the document. Both were sent twice.
    ).toBe('2');
    expect(
      sql(
        `SELECT count(*) FROM stock_checks WHERE tenant_id='${tenantId}' AND customer_id='${shopOne}'`,
      ),
      'the same shelf audit arrived twice',
    ).toBe('1');
    expect(
      sql(
        `SELECT count(*) FROM stock_check_items WHERE tenant_id='${tenantId}' AND check_id='${checkId}'`,
      ),
      'the shelf answers were written twice',
    ).toBe('1');
    expect(
      sql(
        `SELECT count(*) FROM kyc_documents WHERE tenant_id='${tenantId}' AND customer_id='${shopOne}'`,
      ),
      'the same document arrived twice',
    ).toBe('1');
    expect(
      sql(
        `SELECT count(*) FROM customer_geo_log WHERE tenant_id='${tenantId}' AND customer_id='${shopOne}'`,
      ),
      'the same tag arrived twice — and a second one would have been refused as RETAG_PENDING, ' +
        'which is why the reference is read before that rule',
    ).toBe('1');
    // RCH-11. The table deliberately allows a rep to record the same shop twice in a day — at
    // eleven and again at four, both true — so nothing in the content tells a retry from a
    // second attempt. Only the reference does, and this is it working.
    expect(
      sql(
        `SELECT count(*) FROM visit_skips WHERE tenant_id='${tenantId}' AND customer_id='${shopTwo}'`,
      ),
      'the same skip arrived twice',
    ).toBe('1');

    // ---------- RCH-9: and a manager can read it on the desk ----------
    //
    // The phone wrote it; this is the other end. Without this the API could be perfect and the
    // screen could still be showing nothing, which is how a rep ends up being told their shelf
    // audit never arrived.
    // The sidebar's groups only exist once a module is open; this test has been living on the
    // API side of the app until now and never opened one.
    await page.getByRole('button', { name: 'Reach', exact: true }).click();
    await openScreen(page, 'Shelf audits');
    await expect(page.getByRole('heading', { name: 'Shelf audits' })).toBeVisible();
    const audits = page.getByRole('button', { name: 'Open' });
    await expect(audits.first()).toBeVisible();
    await audits.first().click();
    // Out of stock and range gaps are shown apart, which is the one thing this screen must not
    // get wrong: they have different owners and different answers.
    await expect(page.getByText('Out of stock', { exact: true })).toBeVisible();
    await expect(page.getByText('Range gaps', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Every answer' })).toBeVisible();
    await page.getByRole('button', { name: /close/i }).first().click();

    // ---------- RCH-11: and the hole in the round is on the desk too ----------
    //
    // A skip that nobody at the desk can see is a record written for nothing. The board is where
    // a manager asks "how did each rep's day go", so that is where it has to appear — in words,
    // with the shop named.
    await openScreen(page, 'Calls today');
    await expect(page.getByRole('heading', { name: 'Calls today' })).toBeVisible();
    await expect(page.getByText('Not called on', { exact: true }).first()).toBeVisible();
    await expect(page.getByText(new RegExp(SKIP_LABELS.CLOSED, 'i')).first()).toBeVisible();

    // ---------- The phone says what it is still carrying ----------
    const beat = await asPhone('reach/device/heartbeat', 'POST', {
      device_ref: 'test-handset',
      platform: 'android',
      app_version: '0.1.0',
      queued: 0,
      blocked: 0,
    });
    expect(beat.ok(), `the heartbeat failed: ${await beat.text()}`).toBe(true);
    expect(sql(`SELECT queued FROM device_syncs WHERE rep_id='${repId}' LIMIT 1`)).toBe('0');

    // ---------- There is exactly one way in, and a wrong password is not it ----------
    //
    // RCH-10 moved the sign-in inside the app. That is only safe if the browser path is closed
    // rather than merely unused: a client that still accepts an authorization code is a second
    // door, and a second door is the one nobody watches.
    const authorize = await net.get(
      realm +
        '/auth?' +
        new URLSearchParams({
          response_type: 'code',
          client_id: 'rare-os-mobile',
          redirect_uri: 'rareos://auth',
          scope: 'openid',
          state: randomUUID(),
        }).toString(),
      { maxRedirects: 0 },
    );
    const offeredALoginForm =
      authorize.ok() && /<form[^>]+action="[^"]*login-actions/.test(await authorize.text());
    expect(
      offeredALoginForm,
      'the field app client still offers the browser sign-in; the standard flow should be off',
    ).toBe(false);

    // A wrong password is refused, and refused as `invalid_grant` — which is the code the app
    // turns into "that email or password is not right" rather than a developer's sentence.
    const wrongPassword = await net.post(realm + '/token', {
      form: {
        grant_type: 'password',
        client_id: 'rare-os-mobile',
        username: repEmail,
        password: PASSWORD + '-not-it',
        scope: 'openid',
      },
    });
    expect(wrongPassword.ok(), 'a wrong password was accepted').toBe(false);
    expect((await wrongPassword.json()).error).toBe('invalid_grant');

    // And the door is on the phone's client alone. The web client is confidential, so the same
    // grant without its secret must not open anything.
    const webDoor = await net.post(realm + '/token', {
      form: {
        grant_type: 'password',
        client_id: 'rare-os-web',
        username: repEmail,
        password: PASSWORD,
        scope: 'openid',
      },
    });
    expect(webDoor.ok(), 'the web client accepted a password grant with no secret').toBe(false);

    // ---------- A device token is not a web session, and the other way round ----------
    const anonymous = await request.get(env.APP_URL + '/api/reach/device/day', {
      headers: { Authorization: 'Bearer not-a-real-token' },
    });
    expect(anonymous.status()).toBe(401);
    // A device token may not open a desk screen that needs a real session.
    const asDesk = await asPhone('users');
    expect([401, 403]).toContain(asDesk.status());
    // The public config route tells a phone only where to sign in. No secret, and no session.
    const config = await (await request.get(env.APP_URL + '/api/mobile/config')).json();
    expect(config.clientId).toBe('rare-os-mobile');
    expect(JSON.stringify(config)).not.toMatch(/secret/i);
  } finally {
    // Each step on its own, so one failure does not hide the rest: a half-cleaned stack is far
    // harder to diagnose than a clean one with a warning.
    const tidy = (what: string, run: () => void) => {
      try {
        run();
      } catch (e: any) {
        console.warn(`cleanup (${what}) did not finish: ${e.message}`);
      }
    };
    if (mobile) await mobile.close().catch(() => undefined);
    if (repIdentity)
      await request
        .delete(env.AUTH_URL + '/admin/realms/rare-os/users/' + repIdentity, { headers: kcHeaders })
        .catch(() => undefined);

    const shopList = `SELECT id FROM trade_customers WHERE tenant_id='${tenantId}' AND code LIKE '${p}%'`;
    const repList = `SELECT id FROM field_reps WHERE tenant_id='${tenantId}' AND code LIKE '${p}%'`;
    // RCH-11. visit_skips carries a foreign key to trade_customers, so leaving it out of the
    // list below does not fail where it is missing: it fails further down, where the delete of
    // trade_customers aborts the whole block and leaves this spec's masters behind in the shared
    // company. The next spec then reads a fully set-up tenant and fails for no visible reason.
    // Any spec that records a skip has to remove it here.
    tidy("remove the day's work", () =>
      sql(`
        DELETE FROM trade_order_lines WHERE tenant_id='${tenantId}' AND order_id IN (SELECT id FROM trade_orders WHERE customer_id IN (${shopList}));
        DELETE FROM trade_orders WHERE tenant_id='${tenantId}' AND customer_id IN (${shopList});
        DELETE FROM trade_receipts WHERE tenant_id='${tenantId}' AND customer_id IN (${shopList});
        DELETE FROM stock_check_items WHERE tenant_id='${tenantId}' AND check_id IN (SELECT id FROM stock_checks WHERE customer_id IN (${shopList}));
        DELETE FROM stock_checks WHERE tenant_id='${tenantId}' AND customer_id IN (${shopList});
        DELETE FROM kyc_documents WHERE tenant_id='${tenantId}' AND customer_id IN (${shopList});
        DELETE FROM customer_geo_log WHERE tenant_id='${tenantId}' AND customer_id IN (${shopList});
        DELETE FROM visits WHERE tenant_id='${tenantId}' AND customer_id IN (${shopList});
        DELETE FROM visit_skips WHERE tenant_id='${tenantId}' AND customer_id IN (${shopList});
        DELETE FROM device_syncs WHERE tenant_id='${tenantId}' AND rep_id IN (${repList});
        DELETE FROM attendance_days WHERE tenant_id='${tenantId}' AND rep_id IN (${repList});
        DELETE FROM tour_plan_days WHERE tenant_id='${tenantId}' AND plan_id IN (SELECT id FROM tour_plans WHERE rep_id IN (${repList}));
        DELETE FROM tour_plans WHERE tenant_id='${tenantId}' AND rep_id IN (${repList});
      `),
    );
    tidy('remove the photos', () =>
      sql(`DELETE FROM stored_files WHERE tenant_id='${tenantId}' AND uploaded_by='${repUserId}'`),
    );
    // The rep record points at the login, and the login points at the role, so they come apart
    // in that order or the database rightly refuses.
    tidy('unlink rep', () =>
      sql(`UPDATE field_reps SET user_id=NULL WHERE user_id='${repUserId}'`),
    );
    tidy('remove login', () =>
      sql(`DELETE FROM user_sites WHERE user_id='${repUserId}';
           DELETE FROM app_users WHERE id='${repUserId}';`),
    );
    if (repRole)
      tidy('remove role', () =>
        sql(
          `DELETE FROM role_permissions WHERE role_id='${repRole}'; DELETE FROM roles WHERE id='${repRole}';`,
        ),
      );
    tidy('remove the masters', () =>
      sql(`
        DELETE FROM beat_outlets WHERE tenant_id='${tenantId}' AND customer_id IN (${shopList});
        DELETE FROM beat_assignments WHERE tenant_id='${tenantId}' AND beat_id IN (SELECT id FROM beats WHERE tenant_id='${tenantId}' AND code LIKE '${p}%');
        DELETE FROM trade_customers WHERE tenant_id='${tenantId}' AND code LIKE '${p}%';
        DELETE FROM beats WHERE tenant_id='${tenantId}' AND code LIKE '${p}%';
        DELETE FROM price_list_items WHERE tenant_id='${tenantId}' AND type_id IN (SELECT id FROM customer_types WHERE tenant_id='${tenantId}' AND code LIKE '${p}%');
        DELETE FROM kyc_rules WHERE tenant_id='${tenantId}' AND type_id IN (SELECT id FROM customer_types WHERE tenant_id='${tenantId}' AND code LIKE '${p}%');
        DELETE FROM kyc_types WHERE tenant_id='${tenantId}' AND code LIKE '${p}%';
        DELETE FROM customer_types WHERE tenant_id='${tenantId}' AND code LIKE '${p}%';
        DELETE FROM field_reps WHERE tenant_id='${tenantId}' AND code LIKE '${p}%';
        DELETE FROM work_types WHERE tenant_id='${tenantId}' AND code LIKE '${p}%';
        DELETE FROM rep_grades WHERE tenant_id='${tenantId}' AND code LIKE '${p}%';
        DELETE FROM territories WHERE tenant_id='${tenantId}' AND code LIKE '${p}%';
        DELETE FROM items WHERE tenant_id='${tenantId}' AND code LIKE '${p}%';
        DELETE FROM units WHERE tenant_id='${tenantId}' AND code LIKE '${p}%';
      `),
    );
  }
});
