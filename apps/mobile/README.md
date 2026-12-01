# RARE OS Field — the rep's app (RCH-8)

An Expo / React Native app, as `04_TECH_STACK.md` and the Reach milestone plan both ask for. It
installs on a phone; it is not served from this origin and none of it ships in the containers.

## Why it is not an npm workspace

`expo` declares its own command line and bundler (`@expo/cli`, Metro, `postcss`, `image-size`) as
ordinary dependencies, so in the root tree they would count as **production dependencies of the
API image**, which they are not. `scripts/audit.mjs` audits production dependencies at `low` with
no exception path at all, and rightly so.

So the field app keeps its own `package.json` and its own `package-lock.json`, and
`scripts/audit.mjs` audits that tree separately — same discipline, applied to the phone. Leaving
the workspace does not mean leaving the gate: a missing lockfile there is a failure, not a pass.

Both trees are clean. The two advisories this tree would otherwise carry are **fixed by
overrides rather than excused**, which is what `ACCEPTED_FIELD_APP` exists not to be used for:

| Advisory              | What it is                                                                                                            | Fix                  |
| --------------------- | --------------------------------------------------------------------------------------------------------------------- | -------------------- |
| `GHSA-g3hv-75wg-m249` | denial of service in `minimatch`, through `@expo/fingerprint`                                                         | `minimatch ^11.0.9`  |
| `GHSA-ghv9-86vm-4v8m` | **critical** command injection in `cross-spawn` 7.0.x, through `@expo/spawn-async` and `@react-native/dev-middleware` | `cross-spawn ^7.1.2` |

The second one appeared in the advisory database after RCH-10 shipped, with the tree unchanged —
the dependency gate turned red on a commit that touched none of it. That is the gate doing its
job, and it is why `docs/` says to re-measure rather than trust an advisory count written down
last month.

## Running it

```sh
npm run mobile:install          # from the repo root, once
EXPO_PUBLIC_API_URL=http://192.168.1.x:4000 npm run mobile:start
```

`EXPO_PUBLIC_API_URL` must be the machine's address **on the network the phone is on** — not
`localhost`, which on a phone means the phone. Without it the app talks to production.

Then open Expo Go on the handset and scan the code. Keycloak has to allow the `exp://` address
the development server prints, which `scripts/seed.mjs` arranges outside production.

## How it is built

| Part                                  | What it is                                                                                                            |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `packages/engines/sync-queue.mjs`     | **Every rule** about what goes first, what waits, what is retried, what has stopped. Pure, 23 tests.                  |
| `packages/engines/field-payloads.mjs` | Exactly what each kind of work sends. Checked against the routes by `tests/field-payloads.test.mjs`.                  |
| `src/sync.ts`                         | The hands. Reads the queue, asks the engine what may go, puts it on the wire, hands the answer back. Decides nothing. |
| `src/db.ts`                           | SQLite: the outbox and the day. Never a token.                                                                        |
| `src/auth.ts`                         | Keycloak, the direct access grant (RCH-10). The refresh token lives in the OS keystore; the password is never stored. |
| `src/net.ts`                          | The few screens that genuinely need a network, and say so.                                                            |
| `packages/engines/stock.mjs`          | **Every rule** about a shelf: the four answers, what is refused, what the counts mean. Pure, 11 tests.                |
| `packages/engines/alerts.mjs`         | The inbox. Reads the day and the queue; **stores nothing**, so no alert can go stale. Pure, 13 tests.                 |
| `packages/engines/words.mjs`          | One catalogue of the words a rep reads, English and Hindi. The other engines' label maps are views of it.             |
| `app/`                                | The screens, by `expo-router`.                                                                                        |

The app has **no write path of its own**: it calls the same routes the desk app does. Only two
routes are its own — `GET reach/device/day` (the whole day in one request, because eight requests
on a weak line is eight chances to hold half a day) and `POST reach/device/heartbeat` (counts,
never content).

## RCH-9: three more things done standing at a counter

| Screen             | Right               | What moved                                                      |
| ------------------ | ------------------- | --------------------------------------------------------------- |
| Stock and display  | `reach.stock`       | new: route, tables and migration 037                            |
| Collect a document | `reach.kyc_collect` | the upload route left `reach.kyc`, which **decides** a document |
| Tag the shop       | `reach.tag`         | the tag route left `reach.manage`, the whole field-master edit  |

The two moves are the point. A rep photographing a GST certificate could not be given the right
that **approves** one, and a rep tagging the shop they are standing in could not be given the
right that edits every territory and rep grade. Both deciding rights now depend on the collecting
ones, so nobody who could already upload or tag has lost anything.

A shelf audit is the only kind of work that **waits for two things** — the photo taken on arrival
and the call it belongs to — which is why `dependsOn` takes a list and `parentsOf` returns one.

**A range gap is never stored.** The client's design says "logged as a range gap"; the word
logged is the trap. It is read out of the answers every time, against the price list of the day,
so dropping an item from the list makes yesterday's gap stop existing — which is the truth.

## RCH-11: why the rep is at this counter

RCH-8 to RCH-10 built the acts. Walking the client's 73-screen prototype against the build showed
what was still missing, and it was not another act — it was **the reason**. A rep arrived at a name
on a list with no answer to "why this shop, what am I meant to do here, what happened last time".

| Screen             | What it answers                                                             |
| ------------------ | --------------------------------------------------------------------------- |
| `stop/[id].tsx`    | Navigate, Call, History, the plan's objective, the stop's place, the scheme |
| `stop/skip.tsx`    | the shop was shut — with one of six reasons, and the rep's own location     |
| `stop/history.tsx` | this counter before: the calls, and the times nobody got in                 |
| `inbox.tsx`        | nine alerts, read from the day and the queue, stored nowhere                |

Three things are worth knowing before changing any of it.

**The distance is one function.** `fenceVerdict` is what the outlet screen shows before a check-in
and what the server writes afterwards. They cannot disagree, because there is nothing to disagree
with.

**The inbox has no table and no route.** A stored alert outlives the thing that made it true, and
then somebody has to write the code that deletes it. `alertsFrom` reads what the phone already
holds, so an alert that has stopped being true has stopped existing. It also means the inbox works
with no network, which a fetched one would not.

**Today's round comes from the server, not from the outbox.** The outbox keeps settled work for
seven days, so counting check-ins out of it made yesterday's call at a shop also on today's round
read as today's. The day carries `visited` and `skipped`; the phone adds only what it still holds.

## Hindi

`Me → Language`. `packages/engines/words.mjs` holds every word the app **decides** by — the shelf
answers, the skip reasons, the alerts, the actions — in both languages, and the other engines read
it rather than keeping copies. The explanatory prose on the screens is still English, which that
module says plainly; `missingIn('hi')` reports what is untranslated and counts company terminology
apart from a genuine gap. The choice belongs to the rep: `clearDay` leaves settings alone, so
signing out does not forget it.

## What is offline and what is not

The day's work — start the day, photo, check in, order, collect, check out, end the day — is
queued on the phone and survives being closed, exactly as the plan's acceptance requires.

The month's register, leave, a missed punch and the tour plan are **not** queued, and that is a
decision rather than an omission: queueing a write means a reference column, a unique index and a
migration so a retry cannot duplicate it. Applying for leave twice because a bus went through a
tunnel is worse than being told to try again where there is signal.

## Testing it

| What                                               | Where                                                       |
| -------------------------------------------------- | ----------------------------------------------------------- |
| The queue's rules                                  | `tests/sync-queue.test.mjs` — 23 tests, no phone needed     |
| The payload shapes, against the real routes        | `tests/field-payloads.test.mjs` — the dry run, milliseconds |
| The shelf's rules                                  | `tests/stock.test.mjs` — 11 tests, no phone needed          |
| The whole beat, offline then arriving exactly once | `tests/reach-device.spec.ts` — in the regression stack      |
| The inbox, and that nothing in it can go stale     | `tests/alerts.test.mjs` — 13 tests, no phone needed         |
| The words, and what is still untranslated          | `tests/words.test.mjs` — 8 tests                            |
| The screens on a real handset                      | `docs/REACH_TEST_GUIDE_HINGLISH.md`                         |
