# Current handoff — 30 November 2026 (RCH-9 and RCH-10, Claude Code)

**RCH-9 is new in this change and is NOT pushed.** It closes the three things the 27 October
handover's designs have and the build did not: _Stock and display_ on the phone, and _KYC_ and
_tag outlet_ on the phone. It carries **migration 037** and three new rights. See the RCH-9
section at the end of this file; everything above it describes RCH-8, which is live.

---

# RCH-8 — 26 November 2026 (the field app, Claude Code)

RCH-6 and RCH-7 went live on 24 November as `bcfd67d` with 35 migrations. This change adds
**RCH-8, the field app**, with migration 036. It is **live**: pushed as `aee728e`, corrected by
`419e86c`, and deployed to the VPS by CI run #32 on 26 November.

RCH-8 was the last milestone in the plan. With it, Reach RCH-0 to RCH-8 is complete.

## Read this first: the app was built twice

It was first built as a **PWA**, on the ground that a bare Expo install carried 16 advisories,
5 of them high, which the dependency gate would never accept. That measurement was taken on
**Expo SDK 54**, which was already old. On current Expo the same tree carries **no high
advisories at all** — and with one `overrides` entry it carries none of any severity.

So the PWA was the wrong call, taken from a stale number, and the app is now what the handover
asks for: an **Expo / React Native app**, `expo-router`, offline-first on a local SQLite with an
outbox sync, exactly as `04_TECH_STACK.md` words it.

The PWA is not lost. It is committed on the branch **`rch8-pwa-archive`** — it passed its own
acceptance and a full regression, and roughly half of it (the queue engine, the migration, the
device door, the server routes) is reused unchanged.

**The lesson worth keeping: a measurement has a date on it.** Re-measure before letting an old
number override a plan.

## What the dependency gate now does, and why the app left the workspace

`expo` declares its own command line and bundler as ordinary dependencies, so inside the npm
workspaces they counted as **production dependencies of the API image**, which they are not. The
gate audits production at `low` with no exception path, correctly, and there is no honest way to
describe Metro as something that ships in a container.

So `apps/mobile` is **no longer an npm workspace**. It has its own `package.json` and its own
`package-lock.json`, and `scripts/audit.mjs` grew a third section that audits that tree on its
own terms. Leaving the workspace does not mean leaving the gate:

- the root tree has **no Expo in it at all** (`npm audit --omit=dev`: clean);
- the field app's tree is audited separately (clean);
- **a missing lockfile there fails the gate** rather than passing it — an unaudited tree must
  never read as a clean one. This was tested by removing the lockfile and confirming exit 1.

The one advisory the app's tree would otherwise carry — `GHSA-g3hv-75wg-m249`, a denial of
service in `minimatch` reached through `@expo/fingerprint` — is **fixed** by an override to
`^11.0.9`, not excused. `ACCEPTED_FIELD_APP` is empty, which is the normal state.

A side effect worth having: 502 packages left the container build.

## What RCH-8 adds

**Server side (all of this is reused from the archived branch, unchanged):**

- `db/migrations/036_reach_sync.sql` — `client_ref` on `trade_orders`, `trade_receipts` and
  `stored_files` with **partial** unique indexes (`WHERE client_ref <> ''`), the `device_syncs`
  table, and `visits.file_id`.
- `apps/api/src/device-auth.ts` — a device token is its own Keycloak client, verified on audience
  **and** `azp`, against the same revocation records a browser session checks.
- `apps/api/src/reach-device.controller.ts` — `GET reach/device/day` (the whole day in one
  request), `POST reach/device/heartbeat` (counts, never content), `GET reach/device/seen`.
- `packages/engines/sync-queue.mjs` — every queue rule, pure, 23 tests.

**New in this build:**

- `packages/engines/field-payloads.mjs` + `tests/field-payloads.test.mjs` — **the dry run.**
  Each kind of work's payload is checked against the `body(req, [...])` list of the route that
  receives it, read from the controller source. It found a real fault while being written: the
  receipt route takes `latitude` and `longitude` but **no `accuracy_m`**, so the obvious
  `{ ...fix }` would have blocked every collection a rep took. 12 tests, 4 milliseconds.
- `apps/mobile/` — the Expo app. `expo-sqlite` for the outbox and the day, `expo-secure-store`
  for the refresh token (the keystore, not a database file — the one real security gain from
  leaving the browser), `expo-auth-session` for Authorization Code with PKCE, `expo-location`,
  `expo-image-picker` and `expo-image-manipulator` for the fix and the photo.
- `tests/reach-device.spec.ts` — replaces the PWA's Playwright spec. It signs a phone in through
  the real Keycloak client with PKCE, builds a whole beat with **the engine and payload builders
  that ship**, writes the queue out and reads it back, then drains it against the real routes and
  checks that all seven pieces of work arrive and that deliberate repeats produce one row each.
- `scripts/seed.mjs` — the mobile client's redirect is now `rareos://*`, with `exp://*` added
  **only outside production** (that is Expo Go's address while developing). `webOrigins` is empty:
  a native app sends no Origin.

**Removed:** the nginx `/mobile/` location, the service worker, the proxied Keycloak token
endpoint, and the Dockerfile's copy of the built PWA. The server-level
`camera=(), microphone=(), geolocation=()` now stands alone again, so `foundation.spec.ts:36`
passes without the scoping workaround the PWA needed.

## The screens

The client's designs give the Field Rep workspace 20 screens. This build has the ones the plan
asks for, under the client's own visual language (indigo `#20264a`, paper `#f2f1ec`, action
orange `#b8571c`, 44 px touch targets, from their `MOBILE_README.md`):

| Prototype screen                                                  | Here               |
| ----------------------------------------------------------------- | ------------------ |
| Start my day, Rep today                                           | `(tabs)/today.tsx` |
| Today's beat                                                      | `(tabs)/beat.tsx`  |
| Outlet, Visit hub, Check in                                       | `stop/[id].tsx`    |
| Take order                                                        | `stop/order.tsx`   |
| (collection — in the v17 reference, not the 73)                   | `stop/collect.tsx` |
| Check out                                                         | `stop/close.tsx`   |
| Tour plan                                                         | `(tabs)/plan.tsx`  |
| Change request                                                    | `change.tsx`       |
| My month                                                          | `month.tsx`        |
| Leave                                                             | `leave.tsx`        |
| Fix a punch                                                       | `regularise.tsx`   |
| (the queue — not in the 73; the app cannot be trusted without it) | `queue.tsx`        |
| Me and performance (the "Me" half only)                           | `(tabs)/me.tsx`    |

**Deliberately not built:** Survey, Market intel, Leads, Lead detail, and the performance half of
"Me and performance". The Reach plan names surveys, competitor intelligence, market signals,
leads and pipeline, and targets and achievement among the things that are **not** in this plan.

**Still missing, and it needs server work first:** _Stock and display_ (`RepStock`). There is no
stock-capture route or table anywhere in the build — not on the web either — so it is new product
work, not a screen. Also absent from the phone: **KYC and tag outlet**, which the client's
`MOBILE_README.md` points to as the newer reference. Those routes exist and work on the desk app;
only the phone screens are missing.

## Offline, and what is not

The day's work is queued and survives the app being closed: start the day, photo, check in, order,
collect, check out, end the day. That is the plan's acceptance and it is what the spec exercises.

The month, leave, a missed punch and the tour plan **read and write online**, and say so plainly
when there is no line. That is a decision: queueing a write means a reference column, a unique
index and a migration so a retry cannot duplicate it. Applying for leave twice because a bus went
through a tunnel is worse than being told to try again where there is signal.

## Where it runs

Expo Go, on a real handset, from the repo root:

```sh
npm run mobile:install
EXPO_PUBLIC_API_URL=http://<this-machine-on-the-phone's-wifi>:4000 npm run mobile:start
```

Not `localhost` — on a phone that means the phone. Without the variable the app talks to
production, which is the safe direction: it fails loudly at sign-in rather than quietly talking to
a laptop that is not there.

**It is not on a store.** That needs Apple and Google developer accounts and a build service, and
it is its own piece of work. An internal APK is the other route.

## State of the checks

- `npm run verify:quick` — **287 unit tests pass**, both dependency trees clean, builds fine.
- `expo-doctor` — **20/20**.
- `tests/field-payloads.test.mjs` — 12 tests. Proved it can fail, by reintroducing the
  `accuracy_m` fault and watching it go red with the route's own accepted list in the message.
- `scripts/audit.mjs` — proved the new section can fail, by removing the field app's lockfile
  (exit 1) and by resolving a known-vulnerable package into a scratch tree (5 advisories found
  through the new `cwd` path).
- Full regression: **green on CI run #32** — every step, including the browser suite and
  `tests/reach-device.spec.ts`, in 33m 29s. It was not re-run on this machine for the final
  commit, because Docker Desktop was down here; CI is what proves it.

### The one thing that was green locally and red on CI

Run #31 failed with a hundred lines of `TS17004: Cannot use JSX unless the --jsx flag is
provided`, whose real cause was one line further up: `TS6053: File 'expo/tsconfig.base' not
found`. CI installed only the root tree, and **the field app is not a workspace**, so its own
tree was never installed.

Locally it passed because `scripts/regression.mjs` runs its first step with `cwd = root` — the
real working tree, where the field app had been installed by hand. A green regression here says
nothing about CI unless both install that tree. `ci.yml` now has its own
`npm --prefix apps/mobile ci`, `regression.mjs` fails with that sentence if the tree is missing,
and `tests/security-baseline.test.mjs` goes red if either guard is removed.

Simulating `npm ci` then found a second fault: `react-dom` floated to 19.3.1, whose peer is
`react ^19.3.1`, while SDK 58 pins `react 19.3.0`. `npm install` only warns; `npm ci` refuses.
`react-dom` is pinned to `19.3.0`.

## What the client has to be told

The handover asks for Expo and now gets Expo, so there is nothing to explain there any more. Two
things do need saying:

1. **The app is not on a store yet.** It installs through Expo Go today.
2. **Stock and display, KYC and tag outlet are not on the phone.** The first needs new server
   work; the other two exist on the desk app and need phone screens.

## Nothing new to grant

Using the app from a phone is deliberately **not** a separate right. A rep whose login is linked
to a field rep record signs in and works. The RCH-6 hand-grants still stand — see
`docs/ROLE_PERMISSIONS_HINGLISH.md` and the project status memory.

---

# RCH-9 — stock and display, KYC and tag outlet

**Not pushed.** Migration **037**, three new rights, one new engine, one new controller, three new
phone screens and one new desk screen.

## What the client asked for, and where it is written

`02_Mobile_App_Prototype/screens/RepStock.html` is the whole specification for the shelf: the
items this counter is sold, four answers against each — **In stock / Low / Out / Not kept** — a
shelf photo, one save. `MOBILE_README.md:49` is where KYC and tag outlet come from: _"The web v17
Customers tab has its own phone-frame field app (check-in with geo radius, order, collect, KYC,
tag outlet, check-out report); treat that as the newer reference."_

## The two things that were wrong before a line was written

Both routes for KYC and tag already existed, and **neither could be given to a rep as it stood.**

- Uploading a KYC document was gated by `reach.kyc` — the right that **verifies or rejects** one.
  A rep given it to photograph a GST certificate could have approved their own upload.
- Tagging a shop was gated by `reach.manage` — the **whole field-master edit**.

So three rights now exist, each one act, all three standing alone like `reach.order` does:
`reach.stock`, `reach.kyc_collect`, `reach.tag`. The two deciding rights **depend on** the new
collecting ones (`reach.kyc` → `reach.kyc_collect`, `reach.manage` → `reach.tag`), which is what
makes the move take nothing away from anyone who could already upload or tag. The catalogue goes
from 69 to 72; `scripts/seed.mjs` cross-joins every permission onto system roles, so Main Admin
picks them up on deploy.

**The hand-grant list grows by three.** A `Field rep` role needs `Visit → stock and display`,
`Visit → collect a KYC document` and `Visit → tag where the shop is`.

## A range gap is calculated, never stored

The design says a not-kept item is "logged as a range gap". It is not logged. `gapsIn` reads it
out of the answers every time, against the price list of the day, so dropping an item from the
price list makes yesterday's gap stop existing — which is true, and a stored gap would not be.
`tests/security-baseline.test.mjs` asserts the migration has no `gap`, `range` or `out_of_stock`
column at all.

The desk screen counts **out of stock** and **not kept** apart and never adds them: the first is a
lost sale at a counter that carries the item, the second is a counter that does not.

## The queue learned to wait for two things

A shelf audit is the first kind of work that depends on **two** earlier items — the photo taken
on arrival and the call it belongs to. `dependsOn` now takes a list, `parentOf` became
`parentsOf`, `readyToSend` requires every parent, and `cascadeBlocks` names whichever parent
actually failed. Three tests cover it, including an audit saved without a photo, which waits for
no photo.

All three new kinds carry a device reference, so migration 037 adds `client_ref` with a partial
unique index to `stock_checks`, **and to `kyc_documents` and `customer_geo_log`**. The tag's
reference is read **before** the `RETAG_PENDING` rule, deliberately: the same tag twice is one
tag, while a different request to move a shop that already has one waiting is a real conflict a
rep must see.

## Files

- `db/migrations/037_reach_stock.sql` — `stock_checks`, `stock_check_items`, three `client_ref`
  columns, RLS on both new tables, and `SELECT, INSERT` only — an audit is never rewritten.
- `packages/engines/stock.mjs` + `tests/stock.test.mjs` — 11 tests.
- `apps/api/src/reach-stock.controller.ts` — two routes for the phone, two for the desk.
- `apps/mobile/app/stop/{stock,kyc,tag}.tsx` and the visit hub's links.
- `apps/web/src/reach-stock.tsx` — **Reach → Field work → Shelf audits**.
- The shelf sheet and the asked-for documents now travel with `GET reach/device/day`, because a
  rep in a market cannot fetch a price list. The sheet carries **no rate and no tax**.

## State of the checks

- `npm run verify:quick` — **307 unit tests pass**, both dependency trees clean, builds fine.
- The dry run (`tests/field-payloads.test.mjs`) covers all three new routes, and was **proved
  able to fail** by sending a `quantity` on a shelf audit and a `visit_id` on a KYC document:
  both went red naming the route's own accepted list.
- `tests/security-baseline.test.mjs` grew an RCH-9 suite, **proved able to fail** by putting the
  upload route back on `reach.kyc`.
- `tests/reach-device.spec.ts` — the beat is now **eleven** pieces of work, not seven.

## Still not built

**Survey, Market intel, Leads, Lead detail** and the performance half of "Me and performance"
remain out of scope by the plan's own page 5. Nothing else from the client's designs is missing
from the phone now.

---

# RCH-10 — the sign-in moved inside the app

**By the company's decision, asked for twice:** _"agar koi user mobile app use kar raha hai to wo
url par redirect nahi hoga, uska sara kaam mobile app me hi hoga, login se lekar sare kaam."_ The
objection was raised first and then the work was done as asked.

## What changed

Authorization Code with **PKCE**, opening Keycloak's own page in a browser view → the **direct
access grant**: the app collects the email and password and posts them to the token endpoint
itself. `expo-auth-session` is uninstalled.

On the Keycloak client: `directAccessGrantsEnabled: true`, **`standardFlowEnabled: false`**,
`redirectUris: []`. Turning the standard flow **off** is the part that matters — the browser path
is not merely unused, it is unavailable, so there is one door and not two.

## What it costs, written down rather than rediscovered

- The app is now on the path a password takes. It is **never stored**: a parameter of `signIn`,
  one request body, and the screen clears it the moment it has been used.
- **A federated identity provider — Google, Microsoft, a customer's own SSO — cannot be used from
  the phone at all.** That is a browser redirect by definition.
- **Forgot password** stays on the desk app, and the screen says so.
- MFA still works. Keycloak accepts `totp` on this grant, and the screen asks for a six-digit code
  **only** when the server says one is needed.

## What holds it in place

`tests/security-baseline.test.mjs` asserts the grant, the three client flags, and the one rule
that makes collecting a password here defensible: **nothing writes it** — no `setItemAsync`
carrying a password, no password key, and no storage API in the sign-in screen at all.
`tests/reach-device.spec.ts` asserts that the browser path is closed on that client, that a wrong
password comes back `invalid_grant`, and that the **web** client will not open on a password alone.

---

# A company with no Reach data: `scripts/demo-reach.mjs`

Reach has ten masters that depend on each other, and a rep whose round is missing one of them sees
an **empty screen with nothing to explain it**. Building them by hand is nine screens in a fixed
order. This script is that order, once, as code.

```sh
docker compose run --rm --no-deps seed node scripts/demo-reach.mjs \
  --company "Nilkamal" --rep-login someone@example.com --town Rohtak
```

It makes: territory, rep grade, two work types, a field rep (with its login and headquarters
town), a customer type, two questions at the door, six shops, a beat and its order, the beat
assignment, a six-item price list, one KYC document, and an **approved** tour plan for this month
**and next**.

- **Every row is prefixed `DM`**, so a company can find and remove all of it when real data
  arrives.
- **Repeat-safe**: fixed ids, inserts only, nothing updated or deleted. A second run writes
  nothing and says so. The regression runs it twice for exactly that reason.
- It does **not** create the login or the role. A login is a real person's account and a role is a
  decision about who may do what; both are made on the screens.

Three faults it found while being written, all of them things a hand-built round would also hit:
`trade_customers` insists a shop with coordinates also records **when** they were tagged;
`beat_outlets` has a **deferrable** unique constraint, which Postgres will not accept as an
`ON CONFLICT` arbiter; and **one login belongs to one rep** — without a check for that, the real
failure surfaced three statements later as a foreign key error about beat assignments.

Running it on the 30th found a fourth: a this-month-only plan gives the rep a single day and the
demo is dead by morning. It now plans next month as well.
