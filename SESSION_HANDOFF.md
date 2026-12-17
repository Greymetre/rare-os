# Current handoff — 17 December 2026 (real data on LIVE; a depot is now not a plant)

**Done on LIVE.** Pushed as `53e4cb3`, CI #63 green, deployed, and `scripts/set-site-kind.mjs` run
on the server the same day. Verified from the database rather than from the script's own report:
**66 depots, 4 plants** (1111 Hosur, 1116 Barjora, 1131 Bhiwandi, 1132 Gurugram); **0 machines,
0 routings and 0 production orders at any depot**; and **191,813 demand rows still at depots**, out
of 199,082 in all. That last number is the whole argument against `active = false`: it would have
hidden 96% of the loaded demand while the counts on screen still looked right.

Two traps the run itself turned up, both now fixed in the doc and in the script's own error text.
The script must run on a service that connects as the database owner -- `migrate` or `seed`, as the
loader does -- because `tenants` carries row-level security keyed on `app.tenant_id` and the company
lookup necessarily runs before that is set, so on the `api` service no company is visible at all
whatever the code is given. And `--user root` is not needed here: the loader needs it to read the
pack out of `.local`, this script never touches disk.

**What was pushed as `53e4cb3`:** Migration 055 adds `sites.kind` ('plant' | 'depot', default 'plant'), because
looking at the screens after the load showed the plant picker offering all 70 sites as plants and
opening on a warehouse, where Scheduler can only ever say "No schedule published yet". Two faults
were behind it, both in code that two plants had never exercised: the list read `ORDER BY s.id`
(a UUID, so no order at all), and the picker selected `active[0]`.

What changed: the list orders by `(code, id)` with the cursor still the last row's id; `?kind=plant`
gives the short list to screens that cannot work without machines (scheduling, shop floor,
Readiness, Plant planning, Production orders) while demand and stock screens keep every site,
grouped "Plants" then "Depots and warehouses"; the picker never opens on a depot and replaces the
selection when a plant-only screen inherits one; Plants gets a Type field and column; `PATCH` to
depot is refused 409 `SITE_MAKES_THINGS` when the site holds machines, routings or orders;
Readiness counts plants, not sites; and the scheduling engine builds plants only (it was building
all 70). `active=false` was the wrong lever and was rejected: every demand read is
`WHERE site_id=$1`, so hiding depots would have put 97% of the loaded demand out of reach.

**LIVE needs one command after this deploys.** Its 70 sites were loaded before the column existed,
so they all default to 'plant' and the picker will look unchanged until this is run:

```bash
docker compose run --rm --user root api node scripts/set-site-kind.mjs \
  --company NILKAMAL --plants 1111,1116,1131,1132 --on-server --dry-run   # then without --dry-run
```

Anything not named in `--plants` becomes a depot, so a typo there is the real risk; the script
refuses the whole run, before writing, both for a code that names no site and for a site that holds
machines, routings or production orders. The loader writes `kind` itself now, so this is only for
what is already there.

**Migration 056 closes the other direction.** Creating a resource, routing or production order at a
site that is already a depot is refused -- by the database, not by the API: those rows are inserted
in 8 places across 5 schema files plus the importers and both loaders, and guarding each by hand is
how the ninth one ends up uncovered. One function, three triggers (INSERT and UPDATE OF site_id),
and a fourth on `sites` as a backstop under the API's own 409. Stock, demand, customer and purchase
orders are deliberately not guarded -- that is what a depot is for. The refusal reaches the API as a
Postgres error, so the one global filter every route passes maps SQLSTATE `DP001`/`DP002` to a 409;
without that it would read as a 503, which would claim the service was broken when the request was
in fact answered.

**Still open:** the picker asks for `limit=100`, which is fine at 70 and truncates silently past 100.

# Previous handoff — 17 December 2026 (Nilkamal's real SAP data is on LIVE)

**LIVE now carries the real four-plant data.** Pushed as `2bdb7d1`, CI #62 green at `26906b0`
(which also deployed), and loaded on the VPS the same day. The load cleared 27,396 rows of the old
company — the frozen Barjora demo and the small Reach data — and wrote the real thing in one
transaction. A backup was taken first:
`/var/www/rare-os/.local/backups/before-nk-realdata/rare_os.dump` (1.2 MB, starts PGDMP).

Verified from the database itself, not from the loader's own report: **1 company, 3 users all
active (admin among them), 70 sites, 35,504 items, 199,082 demand rows, 699,891 demand units,
planning date fixed at 2026-08-06.** Every count matches what the dry run predicted on both the
laptop and the server.

**The screens have not been looked at.** That is the next job and the only thing standing between
this and "done": numbers being right says nothing about whether Scheduler, Buffer board, Demand
history and Shift schedule are usable at this scale — 35,504 items, 11,059 routings, 84,685
operations and a 70-entry plant picker are all far past anything these screens have met before.

Two things that will look wrong but are not: **the Buffer board will be empty**, because the pack
carries no buffer policy and buffers are something the tool is meant to _recommend_ (Materials →
Recommended Buffers); and **order OTIF cannot be computed**, because 74 of the 76 open sales lines
carry no delivery date. Both are recorded in the Assumption Register.

**Running the loader on the VPS needs two things that are not obvious:** `--user root` on
`docker compose run`, because `/var/www/rare-os/.local` is mode 700 and the container runs
non-root — that directory must NOT be loosened, it holds `.env` overrides and the DB backups — and
the data unpacked at `/var/www/rare-os/.local/nk-realdata/02_Normalised_Data`.

**Also in this push:** `scripts/shopfloor-parity.mjs` (the AV-13 walk-through parity script, which
had been sitting uncommitted), vite 8.4.4 for GHSA-p4f5-76q4-ffq7, and a retry on the Keycloak
image's Maven Central download, which had failed a whole CI run on a 429.

**Still open:** the screens, as above. The camera path on a real tablet is still verified by no
test. The pack's 83-row `Screen_Test_Log` is waiting to be filled in and sent back to the client;
nine of its answer-key numbers already match exactly, and the two that differ are explained in
`docs/NILKAMAL_REALDATA_HINGLISH.md`.

---

# Previous handoff — 16 December 2026 (AV-13.9 — the floor's own work keeps its place)

**Pushed to `main` on 16 December 2026 as `ae8ab49`, together with AV-13.8** — "What the next
shift inherits, and the floor's own work keeping its place". **It adds no migration, no column and
no permission code**, so LIVE should still report 54 migrations. Full regression PASSED on the
pushed tree: 13/13 steps, **45/45 specs in 33.2m, 545 unit tests, 129 screens, 0 rate-limiter
waits**. **CI and the LIVE check for `ae8ab49` have not been read yet** — `gh` is not installed on
this machine, so the user pastes both.

It sits on `b3b723c`. **CI runs #57 (`de6a694`) and
#58 (`b3b723c`) are green**, read from a pasted screenshot — but **LIVE has not been looked at for
AV-13.6**, and the camera path on a real tablet is still verified by no test.

AV-13.9 closes section 3's **point 7** and the part of **point 4** that was genuinely missing. With
that, all seven points of the plan's section 3 are closed.

## What it changes

1. **Work the floor has started is never re-sequenced.** AV-9 already said "released work runs
   first, in release order, and is never moved" — but it read `release_no`, and an operator never
   touches that column: they report against an approved shift (AV-13.3). So an order could carry
   hours of recorded work with no release number, and the next calculation would move it wherever
   it liked: the queue on a lane changing under the hands of the person standing at the machine.
   "Under way" is now two claims on two different facts, kept apart: **started** (the floor
   reported — it _happened_, so it leads, in the order it was started) and then **released** (an
   intention, in release order). Both are in the head of the plan, and the grouping and the
   planner's manual order touch only `rest`, so neither can pull started work out of it. **No new
   table**: which orders have started is summed from the report rows on every calculation, and the
   schedule header says out loud how many orders it did not move.

2. **A move that would change nothing is refused, with the reason.** With started work pinned at the
   head, accepting a move of that order would alter nothing while Accept said "done" — which is
   worse than a refusal, because a planner then stops reading proposals at all. A move _of_ a
   started order and a move _next to_ one are both refused now (400, saying why), and the same rule
   is asked twice: when the move is raised, and again on Accept — the request waits in an inbox, and
   somebody can start that order in the meantime.

3. **The replay pays for a changeover.** `packages/engines/replan.mjs` already was the constrained
   forward pass point 4 described — predecessor structure, lanes, cycle minutes from the approved
   window, outage, entered work, segments — standing beside the scheduler instead of inside it. The
   one real gap was that it moved work to another lane without charging that lane's setup, which is
   a finish time the floor cannot keep. Setup is charged now, and **only on moved work**: a lot
   still in its own place already has the scheduler's changeover inside its approved window (AV-9's
   `allocate`), so charging again would push the lane later every time a proposal was read. Which
   item a lane is making is read from the **approved plan**, not from what the replay has laid so
   far — a segment is often placed _before_ that lane's own work, so "what has been laid" is empty.

## Two faults in the spec, one shape

Once started work is pinned at the head, `items[0].order_ref` no longer says "nothing moved" — it
says "the head is where it always was". Two assertions were written that way and both failed
honestly; full-queue comparisons replaced them. The spec's plant also had only two orders and both
were reported on, which would have left AV-13.7's proposal flow with nothing movable: two orders
nobody touches (`WO3`, `WO4`) were added.

## Two runs lost to the harness, not the feature

Both were the suite describing an app it had changed or outrun, and both were caught by assertions
already in place.

- **A switch the product honours is not a test switch.** MFA enrollment was flaky because the
  sign-in theme slides its card in over 320ms and Playwright will not click something still moving.
  The theme honours `prefers-reduced-motion`, so the suite asked for it — in the project's `use`,
  for every page. But the product honours it everywhere too: the landing page stops its lever
  rotation for a reader who asked for less motion (WCAG 2.2.2), and `foundation.spec.ts` reads that
  rotation. The switch now lives in `tests/helpers/mfa.ts`, the one place every sign-in passes
  through, and a baseline test keeps it out of `playwright.config.ts`.
- **An empty list is not an answer while the app is still loading.** `ui-audit` clicked each module
  and counted `.module-group` straight away, but a module reports its menu to the sidebar only once
  its own master data has answered — after the click. Every module came back "no screen tree" and
  the whole app read as eight one-screen modules: **8 photographs instead of 129**, with "Loading
  planning data…" on screen and no error, so nothing was recorded as a fault. `take()` now takes
  its beat _before_ asking `networkidle`, and an empty sidebar is believed only after a grace. What
  caught it was the floor written for exactly this day: `expect(shot).toBeGreaterThan(80)`.

## Still to do

- **The LIVE check for AV-13.6**, which adds no migration: LIVE should still report 54 migrations,
  and the check is that the screens still open. **The camera path is verified by no test** and has
  to be looked at by hand on a real tablet.
- **CI and LIVE for `ae8ab49`** — the run has to be read, and LIVE checked for 54 migrations and
  the Shift schedule and Scheduler screens still opening on Barjora.

---

# Current handoff — 16 December 2026 (AV-13.8 — what the next shift inherits)

**Local, not pushed, and it adds no migration, no column and no permission code.** Full regression
PASSED on 16 December 2026: 13/13 steps, 45/45 specs in 33.5m, 536 unit tests, 129 screens.

It sits on top of `b3b723c`. **CI runs #57 (`de6a694`, 37m 28s) and #58 (`b3b723c`, 37m 5s) are
green**, read from a pasted screenshot — but **LIVE has not been looked at for AV-13.6**, and the
camera path on a real tablet is still verified by no test.

AV-13.8 closes the half of the plan's section 3, point 6 that AV-13.5 left open. AV-13.5 began
saying what a shift left unfinished and stopped there: approving the next shift copied the
published plan, and that plan was built hours earlier with every order planned whole. So the floor
could be handed a plan asking for sixty when twenty were made that morning, and the only thing
between an operator and making the same work twice was somebody reading one screen and retyping it
into another.

## What it changes

1. **Approving a shift reconciles the plan with what the shift before it made.** An operation that
   was finished is not offered again; one that was half made comes back for what is left; a
   quantity never falls to or below zero, because a row asking a machine for nothing is a row
   somebody has to learn to ignore. Rejects count as work done — an operation that cut twenty good
   and spoiled five put twenty-five pieces through the machine, and what the five cost is the
   remake list's question (AV-13.3), not a number hidden in a plan.

2. **It matches on the parent lot and the step, never on the lot id — and that is why it needs no
   rescheduling.** A re-plan splits a lot into `WO1` and `WO1~R1` mid-shift (AV-13.4), but a
   segment is a device for getting through one shift: the production order behind it is still
   open, so the next publication plans that order whole, under its own name. Matching on the parent
   adds the two halves back together. Matching on the lot id would leave the segment homeless, and
   giving it a place would mean re-running the plant's calendar inside a running shift — moving
   work an operator has already started. **Section 3's point 4 is therefore still untouched.**

3. **"What does it still owe" and "what may it touch" stay two questions.** Packing that made 30 of
   an order of 60 is asked for 30. The shift report may say a smaller number is left to carry,
   because cutting passed only its good pieces on and the ones it spoiled do not travel — that cap
   is `inputQuantity`'s rule, applied at the machine every time the lane is read (AV-13.3). Writing
   it into the plan here would be one rule kept in two places.

4. **One shift is never subtracted twice.** "The shift before" means the last approval of a
   _different_ shift. Approving again mid-shift writes the next revision of a shift that is already
   running, whose reports are read across every one of its revisions (AV-13.4); subtracting them
   here as well would ask the floor to make the same work twice. The spec approves one shift twice
   and asserts both revisions draw the same quantities.

5. **Nothing changes silently.** What was dropped, what was reduced and what is still open but
   absent from the new plan are each named in a sentence on the screen that carries the Approve
   button — before it is pressed, not in the revision afterwards. Open work the plan does not
   contain is **not** carried: the cause is usually an order closed or taken out of the
   publication, and that is the planner's to fix.

6. **No table, no column, no permission.** What the last shift made is its reports; a stored
   "carried forward" figure would be a second record of one fact and would drift at the first
   correction. A baseline test refuses such a column in every migration. Approving a shift was
   already `shopfloor.confirm`'s.

Files: `packages/engines/handover.mjs` (+`.d.mts`, pure), `previousShift` and the merge in
`packages/schema/shift-db.mjs`, the note in `apps/web/src/shift.tsx`, the handover figures in the
audit entry in `apps/api/src/shift.controller.ts`, `tests/handover.test.mjs` (13), a baseline test,
and an AV-13.8 section in `tests/availability-shift.spec.ts` (now titled AV-13.1 to AV-13.8).

## Two faults this run found that had nothing to do with AV-13.8

Both were green in CI the day before and red today, and both were the calendar.

- **A `Date` compared as text sorts by the weekday.** `planned_start` arrives from Postgres as a
  `Date`, and `String(date)` begins with the day name, so `"Thu Dec 17"` sorts before
  `"Wed Dec 16"`. Three engines (`slip`, `report`, `shiftreport`) ordered a plan that way, so a lot
  whose work crosses midnight took its slip quantity off the wrong operation — on the days of the
  week whose names happen to sort the wrong way. Tue→Wed is fine; Wed→Thu is not, and today is the
  16th. All three now compare time, a baseline test forbids the text comparison, and
  `tests/slip.test.mjs` pins the day-boundary case.
- **A fixture counted the month's days when claims come fortnightly.** `reach-expense` needs three
  past days inside one claim period. It had been fixed once already for the 1st and 2nd of a month,
  but periods run 1–15 and 16–end, so on the 16th the period was a day old and two of the days it
  wanted were in the future — which the API rightly refuses. It now reads the period and works in
  the one before when fewer than three of its days have passed.

**A dependency gate also had to be cleared to run any of this.** A new advisory landed on `semver`
(GHSA-rfgr-cjwv-66j6, ReDoS) in the **production** tree under `bullmq`. Production advisories are
never accepted here, so `bullmq` was bumped 6.3.6 → 6.7.14, which npm names as the fix and which is
not a major. `node scripts/audit.mjs` now reports no production advisories.

## Still to do

- **Section 3's point 4** — a constrained forward-pass replay that understands recorded work and
  remaining-work segments, without touching the old path.
- **Section 3's point 7** — released work must not silently re-sequence; an accepted proposal's
  evaluation clock and record snapshot frozen.
- **The LIVE check for AV-13.6**, which adds no migration: LIVE should still report 54 migrations,
  and the check is that the screens still open. **The camera path is verified by no test** and has
  to be looked at by hand on a real tablet.

---

# Current handoff — 15 December 2026 (AV-13.6 — the tablet this floor screen runs on)

**Pushed to `main` on 15 December 2026 as `de6a694`.** It sits on top of `ca8eba1` (AV-13.7, migration
054), which is **verified**: Foundation checks **#55** green on `ca8eba1` (39m 26s) and **#56**
green on `1f56787` (38m 39s), and LIVE reports **54** migrations with `054_schedule_move_requests.sql`
newest. Both screens it touched were opened on LIVE: Scheduler (76 orders on run #5, the move
arrows on every row, and **no** move inbox — correct, since nothing is waiting and the read did not
fail) and Execution Loop ("No work has been released yet", so no completion form). Nothing on LIVE
can show more than that yet: that plant has no approved shift and no machines. AV-13.6 adds **no migration and no permission code**: it is one shared client file,
one screen, the stylesheet, and the tests. **CI and LIVE for `de6a694` have not been read yet**
(`gh` is not installed here, so the user pastes both). Nothing in it touches the database, so LIVE
should still report **54** migrations — the check there is that the screens still open.

AV-13.6 is the plan's row "tablet layout + offline tolerance". Everything before it made the floor
screen _correct_; this makes it usable on the thing it actually runs on — a 1280×800 tablet, held
at arm's length, often through a glove, on a plant network that drops behind a stack of mattresses.

## What it changes

1. **A dropped request now says whether anything was sent.** `fetch` rejects only when the request
   never completed; an HTTP error is a _response_ and never lands there. Untouched, that rejection
   reached the operator as the browser's own "Failed to fetch", which answers neither of the two
   questions they have. The two cases get two different answers, and they cannot be merged:
   - the tablet itself was offline, so the request never left — _"nothing was sent. Try again when
     the signal comes back."_
   - the tablet was online and the server did not answer, so it may have arrived and only the reply
     been lost — _"refresh this screen before trying again — what you sent may already have gone
     through."_

   Promising "nothing was sent" in the second case would talk somebody into reporting the same lot
   twice. Both `useApi` and `download` carry the guard, and a baseline test counts that every
   `fetch` in the client has one and that the "nothing was sent" wording only ever appears behind
   the offline check.

2. **Three ways a lot gets into the screen, and the second two are not a fallback nobody planned
   for.** The camera is first, but reading a QR code is the _browser's_ capability, not ours — a
   kiosk browser, a denied permission or a broken camera is an ordinary Tuesday in a plant. Where
   it does not work the screen does not report what failed; it says what still works: the open lots
   **on this machine** (a lost slip no longer stops the lane), and, behind a fold, typing the id.
   The fold is there because that is the rarest of the three and the only one that opens a keyboard.
   A lane whose work is all finished offers an empty list and a disabled button — a finished lane
   must not look like it has work waiting.

3. **44 px, measured rather than assumed.** `.floor-touch` raises every button, summary, input and
   select on the operator's screen to at least 44 px — the smallest target both platform guidelines
   call reliable. It is scoped to that screen on purpose: raising it everywhere would add a third to
   the height of every dense planning table, which is read sitting down with a mouse. The spec
   measures the bounding box of every visible control at 1280×800 rather than trusting the rule.

4. **The lens holds its box before any camera opens**, so tapping it does not move every other
   control out from under the operator's thumb.

## Two faults the screens caught, not the tests

- **The fold looked like a line of text.** `display: flex` on a `<summary>` drops the browser's own
  disclosure triangle. With a mouse a stray pointer still finds it; on a tablet at arm's length the
  third way of entering a lot simply disappears. The marker is put back by hand and turns with the
  fold.
- **`getByRole('group', { name })` found nothing.** Chromium gives a `<details>` no accessible name
  of its own — the `<summary>` sits inside it as a plain node. The failed run's page snapshot said
  so outright, which is the second time this project has got its answer from that file rather than
  from the error. The spec locates the fold by class.

## What the suite does not certify

The camera path itself is **not verified by any test**. There is no camera on a CI machine and QR
decoding is the browser's, so the spec deliberately removes the capability and drives the path a
plant without it will take. The camera has to be looked at by hand on a real tablet.

## State of the checks

- `npm run verify:quick` — green. 520/520 unit tests (one new baseline guard, 32 in that file),
  formatting, application types, browser-spec types, dependency gate, builds.
- `npm run test:regression -- --grep "AV-13.1 to AV-13.5"` — **PASSED**, report
  `.local/regression/mxolwwy1-62e70493`. An earlier scoped run **FAILED** on the `<details>`
  locator above; that is the run the fix came from.
- Full `npm run test:regression` — **PASSED**, report `.local/regression/mxom32sf-79b8d592`:
  13/13 steps, **45/45** browser specs in 33.5m, **520/520** unit tests, **129** screens
  photographed, 1 wait for the rate limiter. This is the run that matters: `api-client.ts` is on
  every screen in the product and the stylesheet is global.
- The screen was looked at: `.local/.../screenshots/ui-av13-6-tablet.png`.

## Still to do

- Section 3's remaining points. **5 is already done** and earlier handoffs were wrong to list it:
  `shift.mjs` carries the AV-8 gate result onto `shift_jobs` as `material_released` + `gate_reason`,
  and `laneOperations` filters on it, so a held lot never reaches a machine. What is left is:
  - **4** — a constrained forward pass that replays recorded work. AV-13.4's `replan.mjs` is a
    _replay of frozen rows under three rules_, deliberately not the scheduler. The plan's full
    ambition (routed units, predecessor structure, machine counts, cycle minutes, setup, segments,
    as `sfConstrained` does) is not built.
  - **6** — the shift clock: shift windows derived from `calendar_shifts` for carry-over and
    "open the next shift". Breaking the schedule itself into shifts is explicitly out of scope.
  - **7** — to be confirmed, not claimed: released work must not re-sequence silently, now extended
    to per-operation reported work, and an accepted proposal's evaluation clock and record snapshot
    must freeze. AV-13.4 holds running lanes still and moves work only forward; whether the freeze
    half is covered has not been checked.
- The plan's six open client questions, in `docs/AV13_SHOPFLOOR_PLAN_HINGLISH.md` section 6.

## AV-13.7 — the order's own figures, and a move that asks (pushed 15 Dec as `ca8eba1`)

**Pushed to `main` on 15 December 2026 as `ca8eba1`.** It sits on top of `d846a68` (AV-13.4 +
AV-13.5, migrations 050–053, CI #53/#54 green and verified on LIVE the same day). It adds **one
migration, 054** — 54 in all. **CI and LIVE for `ca8eba1` have not been read yet** (`gh` is not
installed here, so the user pastes both).

It is section 3 of `docs/AV13_SHOPFLOOR_PLAN_HINGLISH.md`, points **2** and **3** — the two items
of that section that were still half done.

## Point 2 — what an order made is read, not typed

AV-9 asked a person for two numbers when a work order was closed: how many came off, and how many
work minutes it took. Since AV-13.3 the floor reports both of those itself, so the pair was one
fact with two records, and they part company at the first correction.

Now, where the floor has reported an order, both are read off its own reports:

- **What was made** is the good of the order's **last** operation, not the sum of every step. A lot
  that passes three machines is reported three times; summing them is the same mistake AV-13.5 had
  to label on its own screen ("Good, all steps").
- **Minutes** come from **closed** runs only. A run still open is work in progress, so an order with
  an open run cannot be closed at all — a completion says the work is over.
- **A figure typed over the people who did the work is refused**, not quietly accepted. Both
  figures are refused on their own account: the screen sends neither once the floor has reported,
  so either one arriving is a screen nobody read again.
- **The cycle-time self-audit reads the floor too**, so one person's round number cannot become
  every future order's routing standard.

One new rule came out of testing it rather than planning it: **a completion with no recorded
working time is not a fast one.** AV-9 let somebody type `0`; reading the minutes off the runs made
a zero _arrive on its own_, from a run started and ended in the same moment. Divided by its
quantity that is a cycle time of nothing, and the audit would pull the plant's standard towards
zero. `auditRows` now skips it exactly as it already skipped a completion with no quantity.

No table was added. The reports are already the record.

## Point 3 — a move on a shift that has started is a proposal

`POST plants/:id/decisions/move` used to do the whole thing in one request: re-sequence, save,
record the decision. That is right for a plant that has not started working — nobody is holding a
half-finished operation, so nothing is taken away from anybody.

From the **first reported entry** of the current shift it stops being right, so the move is raised
as a request in the planner's own inbox and changes the plan only when a person accepts it.

- **The gate is the entry count, not the clock.** "The current shift" is the latest approved
  revision — AV-13.4's own definition — and approving a new shift puts the count back to nothing,
  so moves commit freely again. Nothing is decided on `ends_at`: this project does not give a
  verdict on the wall clock.
- **The question is stored; the proposal is not.** `schedule_move_requests` holds which order, next
  to which, on which side, and the baseline it was asked against. What it costs is replayed from
  the live schedule on every read.
- **Accept is handed back three numbers** — shift revision, entry count, calculation number — and
  refuses outright if any has moved. What is on the planner's screen would otherwise be a plan for
  a floor that has since changed.
- **Dismiss needs a reason.** "No" without one is how an inbox becomes a bin.
- **One open question per order**, settled by a partial unique index rather than a read before the
  write. Two different orders may both be waiting; accepting either starts a recalculation, which
  makes the other stale, so the planner is asked again rather than told a half-truth.
- **`replan_requests` was not touched.** Its `downtime_event_id` is NOT NULL and its query inner
  joins `downtime_events`; making that column nullable to borrow the table would throw a real
  guarantee away to save a `CREATE TABLE`.
- **No new permission code.** The person who may move an order is the person who may accept a move
  (`schedule.plan`); reading the inbox is `planning.read`.

## Four things the screens caught, not the tests

1. **The inbox was in the wrong place.** I first rendered it only where `focus !== 'schedule'` —
   the decisions tab. But the arrows that raise these questions are on the **Scheduler** tab, so a
   planner would have been told "this is a proposal" and then shown nothing. It now renders
   wherever there are requests.
2. **A read nobody could take is not an empty inbox.** A refused fetch used to leave the panel
   hidden, which reads as "no moves waiting". The panel now says so instead — the AV-13.5 rule, on
   the screen that raises the question.
3. **The accepted move stays on the list**, said as what it became ("Accepted as decision #41")
   rather than removed, so a planner can see a move was answered and not merely lost.
4. **Accept did not look like the main action.** Copied from `replan.tsx`, it relied on that
   screen's `.filters button` styling, which does not exist — so on the Scheduler it rendered as a
   plain box while the secondary **Close** beside it looked stronger. It now uses this screen's own
   `button primary`, the same class as **Publish run #11**. Only the screenshot showed this; the
   test finds the button by its name and passed either way.

## Four pre-existing faults found on the way

1. **`availability-execution.spec.ts:232` only passed in company.** It quoted calculation **#1** as
   a superseded run. That held only because other specs had already pushed the tenant's counter
   past it; run that spec on its own and #1 _is_ the current run, the release is accepted, and the
   refusal never happens. It now asks for a recalculation first and quotes the run that was
   genuinely replaced. Found by running the spec alone against a clean tree, which is also how it
   was proved not to be AV-13.7's doing.
2. **A new table breaks twenty-one specs through their cleanup.** `schedule_move_requests`
   references `shift_approvals` and `planning_decisions`, so every `DELETE FROM` chain that reaches
   either had to delete it first. Six specs were updated. This is the same lesson as the starting
   list in RCH-11 and it cost a 17-minute run to relearn.
3. **`scripts/test-db.mjs:824` writes `decision_no` 1 by hand, and the shift spec left one
   behind.** `planning_decisions` is unique per **tenant**, not per plant. AV-13.7 step 2 is the
   first thing in that spec to record a decision, and its cleanup chain had no
   `DELETE FROM planning_decisions` — so the row survived and the database step collided with it.
   The full suite hides this completely: other specs record decisions and clean them up, so the
   counter is long past 1 by then. Run the shift spec alone and the very first decision **is** #1.
   The spec now clears `planning_decisions` and `plant_sequence`, which is what it writes.
4. **A proposal comparison raced the wall clock.** AV-13.4's spec asserted that two reads of the
   same question return the same `changes` — including `now`, the moment each replay ran, which
   differs between two reads by definition. It was really asserting that both reads landed inside
   one second, and the first time they straddled one it failed (`09:04:03` against `09:04:04`).
   It now compares the move itself and leaves `now` out. Same lesson as RCH-4's SHORT visit: no
   verdict on the wall clock.

## State of the checks

- `npm run verify:quick` — **clean**, 519/519 unit tests (500 before AV-13.5; +6 for the move
  rules, +1 for the untimed completion, plus AV-13.7 step 1's).
- `npm run test:regression -- --grep "AV-9 execution|AV-13.1 to AV-13.5"` — **PASSED**, 2/2, for
  point 2.
- **Full regression PASSED on the final code** — 13/13 steps, **45/45 browser specs in 33.5
  minutes**, 519/519 unit tests, 129 screens, 1 rate-limiter wait. Report:
  `.local/regression/mxohdbr5-efb7dd80`.
- An earlier full run (`mxofltw9-134496bc`) also passed, but three changes landed after it — the
  Accept button's class, the shift spec's cleanup and the clock fix — so it does not certify what
  is here now. The run above does.
- `npm run test:regression -- --grep "AV-13.1 to AV-13.5"` — **PASSED**, 13/13 steps, after both
  fixes above.
- `AV-7 decisions` timed out on the **sign-in link** in one scoped run, 15 s on
  `/sign in securely/i`, before any code of this change was reached — the Keycloak-under-load
  flakiness already in the notes, not a finding. It passed in the full run.

## Still to do

- CI and LIVE for `ca8eba1` (both unread; `gh` is not installed, so the user pastes them). LIVE
  should reach **54** migrations, the newest being `054_schedule_move_requests.sql`.
- **AV-13.6** — the tablet layout and offline tolerance.
- Section 3's remaining points: **4** (a constrained forward pass that replays recorded work), **5**
  (the material gate reaching the operator's list) and **6** (the shift clock).
- The plan's six open client questions.

# Previous handoff — 15 December 2026 (AV-13.5 — live floor, shift report, confirmation)

**Pushed to `main` on 15 December 2026 as `91d6a13`.** The commit before it was `e03a7cd`
(AV-13.1–13.3, CI #52). It carries AV-13.4 and AV-13.5 and **four migrations, 050, 051, 052 and
053** — 53 in all. They are applied to the local database; **CI and LIVE have not been checked
yet** (`gh` is not installed here, so the user pastes both).

## Verified

**Full regression PASSED on 15 December 2026** — 13/13 steps, **45/45 browser specs in 32.8
minutes**, **500/500 unit tests**, **129 screens photographed** (127 before; Live floor and Shift
report are the two new ones). Report: `.local/regression/mxoaxmgi-94543709`.

It took two full runs to get there, and both failures were the rate limiter rather than anything
in AV-13.5 — but neither was a flake, and neither was fixed by waiting.

1. **The shift report showed "Nobody has confirmed this shift yet" beside "Shift confirmed at 4
   entries."** The confirm succeeded; the refetch straight after it was answered 429, and the
   screen kept showing what it had before. On that screen a shift gets signed twice, or signed by
   somebody who believes they are the first. The panel now claims no state at all when its read
   failed: badge **NOT READ**, a line saying everything below is from before, and Confirm
   disabled. A baseline guard holds it.
2. **`ui-audit` recorded the limiter's banner as a broken screen.** The walk photographs 129
   screens through one sign-in — far faster than a person could click — so it spends a session's
   whole 180-a-minute quota, and the limiter is right to refuse it. A picture of the limiter is
   not a picture of the screen, so the audit now waits the window out and takes the photograph it
   came for, twice at most, and says how many waits it needed (1 in this run). A third refusal is
   still recorded as the fault it would be.

The spec's own share: this one test now drives five milestones through a single sign-in. Its API
calls already waited a 429 out (`withRateLimitRetry`); the browser's fetches could not. Each
browser section now reads the server's own `RateLimit` header first and waits for the window to
turn if the quota is nearly spent — what the server says, not a guess.

## What AV-13.5 adds

`053_shift_confirmations.sql` records the planner's signature on a shift — and only that. Every
figure on both screens is derived from `operation_reports` on every read; the table stores that
somebody **read** a report and said yes, plus one number: how many reporting entries the shift
had at that moment.

- **Two readings, one shift.** `live-floor` is read while the shift runs, `shift-report` at the
  end. Both come from one query, or one question would have two answers.
- **Sorted by need, not by machine number.** Down, then silent (nothing reported for 30
  minutes), then running, then idle, then finished, then no work. A lane already reported down is
  never also called silent. Silence is measured from the lane's last entry, or from the start of
  the shift if it has said nothing at all — so a lane is not a problem five minutes in.
- **The three states are exhaustive**: planned = completed + partly done + not started. The
  engine holds the rule (`reconciles`), the screen refuses to print figures that do not add up,
  and the table's `CHECK` repeats the arithmetic in the database.
- **A confirmation goes stale, it is never rewritten.** A later entry makes the signature a
  statement about a shift that no longer exists, and the screen says so ("1 entry has been
  reported since"). `GRANT` is `SELECT, INSERT` only; confirming again writes another row.
- **It belongs to the shift, not the revision** — a mid-shift re-plan does not erase the fact
  that figures were agreed. `approval_id` only records which revision was current at the time.
- **Carry-over writes nothing.** What the next shift inherits is derived; opening the next shift
  is approving its schedule (AV-13.1), and this list only says what that schedule must contain.
- **Reading is supervise/confirm/read; signing is `shopfloor.confirm` alone.** No new permission
  code — a supervisor closes runs, they do not say the figures may go upstream.

Files: `db/migrations/053_shift_confirmations.sql`, `packages/engines/shiftreport.mjs` (+`.d.mts`),
`packages/schema/shiftreport-db.mjs` (+`.d.mts`), `apps/api/src/floor.controller.ts`,
`apps/web/src/floor.tsx`, `tests/shiftreport.test.mjs` (13 tests), a baseline guard, and the
AV-13.5 block of `tests/availability-shift.spec.ts`.

## Three faults this milestone found in work that was already "done"

1. **A split lot's remainder could not be scanned.** AV-13.4 names it `WO1~R1`, prints that on a
   slip and puts it on a machine's list — but the scanner's `lotCode` guard rejected `~`, so the
   second half of every split lot was work the floor could see and never report. Fixed in
   `apps/api/src/report.controller.ts`, with a baseline guard on both the segment name and the
   accepted character set.
2. **Pressing ↻ Refresh silently changed the plant.** The whole content region of `main.tsx` sits
   behind `!busy && !error && overview &&`, so refreshing unmounts the module, the chosen plant
   is lost, and the picker falls to the first plant in the list. A planner refreshed the shift
   report and started reading another plant's figures. The chosen plant now lives in the shell
   beside `availabilityTab`, and the spec asserts it survives a refresh.
3. **"Good 118" read as 118 mattresses.** It is the sum over every routing operation, so one lot
   through three machines is counted three times — the plan doc warned about exactly this and the
   screen had no word for it. The tiles now say "Good, all steps" / "Reject, all steps" with a
   line underneath; the pieces are in the lots table.

Smaller things the screenshots caught: "Down · 0 min" now reads "just now"; a silent lane no
longer prints its time in two neighbouring columns; "1 operation(s) on 1 lot(s)" is a sentence.

## What is verified, and what is not

- `npm run verify:quick` clean. **500/500 unit tests.**
- Scoped regression **PASSED** twice (13/13 steps).
- **The full regression has NOT passed since AV-13.5 was added.** The one attempt was stopped
  part-way with the shift spec already failed. Nothing here is finished until it passes.
- Nothing is pushed. Nothing has been applied to LIVE.

## Still to do

1. **Nothing is pushed.** AV-13.4 and AV-13.5 are both green and waiting on the user's word.
2. Then AV-13.6: tablet layout (1280×800, touch ≥44 px), camera + manual + simulated scan
   fallback, a clear message when the network drops.
3. LIVE's Barjora floor is still unusable on purpose: nobody holds `shopfloor.report` and nobody
   is posted to a section. That stands until the user says otherwise.

---

# Current handoff — 14 December 2026 (AV-13.4 — breakdown → proposal → Accept, Claude Code)

**Not pushed. Local only, at the user's instruction.** AV-13.4 is complete in three steps and
carries **three migrations, 050, 051 and 052**. Everything below the first divider is already
live.

## What it does

**Step 1 — a machine stops.** `050_machine_stops.sql` gives AV-9's `downtime_events` a clock
rather than adding a table: `started_at`, `expected_return_at`, `returned_at`,
`confirmed_by`/`confirmed_at` and a `reason_id` from the `shopfloor_reasons` master. `minutes`
becomes nullable, because a stop with a clock stores no duration — the minutes the scheduler
plans around are derived in the one query it already read (`schedule-db.mjs`), so AV-6 to AV-9
do not move and the old typed-minutes row still works.

- **An expected return is a guess; a recorded return is a fact.** A lane with an open stop
  refuses Start however long ago the machine was expected back. `laneStop` never reads
  `expected_return_at`, and a baseline test greps its body to keep it so.
- **Reporting is not confirming.** The operator reports, somebody else confirms, and the person
  who reported a stop cannot confirm it.
- **One open stop per lane** is a partial unique index; a stop against the whole resource is one
  row with `machine` null, and its own lane (0) in that index.

**Step 2 — the planner is asked, not told.** Confirming a stop raises a `replan_requests` row:
the question, never the answer. It stores the revision the floor was working to and how many
entries the shift had reported. The **proposal is not stored** — it is replayed from the approved
revision, the reports and the open stops every time it is read.

- **Accept carries a staleness check.** The planner sends back the revision and the entry count
  their proposal was drawn against; if either has moved, Accept is refused. Accepting writes the
  next revision (AV-13.1: a revision is never edited); dismissing needs a reason.
- **The replay is not the scheduler.** `packages/engines/replan.mjs` walks the frozen rows and
  leaves AV-6…AV-9 untouched. A running lane keeps its work; work moves later and never earlier;
  a drift under a minute is not a change; two lots on one machine at one time is refused by the
  engine and again before the write.
- **Half a made lot becomes a segment** `~R1`: what was made stays on the machine that made it
  with its own window, the remainder goes to a machine that is running, and the two add back to
  what the operation could actually make. AV-13.3's `upstreamReady` already waits for _every_
  lane of an operation, so "both parts finish before the parent advances" needed no new rule.

**Step 3 — the paper.** `052_slip_reprints.sql` records that a lot's slip was **reissued** at a
revision, and why. AV-13.2's rule is untouched: a slip is still derived and printing still records
nothing. Only three things change paper, because a slip carries a lot, a quantity and a route and
has never carried a machine: a new segment, a changed quantity, and a lot this revision no longer
has — whose slip has to be _collected_, not printed.

Two new screens: **Re-plan requests** (planner) and the **Paper the last re-plan made wrong**
panel on Shift schedule. No new permission code in any of the three steps.

## Two real bugs this found, both worth knowing

1. **A re-plan planned work that cannot exist.** The replay planned the downstream operation at
   the plan's quantity (60) when the operation before it had passed 58 good. Rejects do not
   travel; the new plan now carries what the operation can actually make, except where nothing
   has reached it yet, which is the zero-of-zero case AV-13.3 already had to name.
2. **Reports were read by revision, so a re-plan lost them.** `report-db.mjs` now reads entries
   and sessions across every revision of the same shift. Without it, accepting a proposal would
   have offered an operator a lot they finished an hour ago. It also fixes the same hole in plain
   re-approval.

Both were found by the regression, not by the unit tests.

## After deploying

Nothing by hand. All three migrations are additive, the `down` reasons were already seeded per
company by AV-13.3's trigger, and no permission code was added. LIVE's floor is still unusable
for the reason below — nobody at Barjora holds `shopfloor.report` and nobody is posted to a
section — and that decision still stands.

## Verification

Full regression **PASSED** on 14 December 2026: 13/13 steps, 45/45 browser specs in 32.9 minutes,
486/486 unit tests, 127 screens photographed. Not certified by local tests: live SMTP delivery,
production rollback, offsite operations.

The browser spec walks the whole milestone end to end: a stop reported and confirmed, Start
refused, a return recorded, a proposal read, a stale Accept refused, a proposal accepted, a lot
packed in part, that machine stopped, the split proposed and accepted, and the corrected paper
reissued from the planner's screen.

What the screens taught, which the API could not: the stops table printed `0.01 min` (the engine
keeps two decimals for the planner; the screen now says `just now` / `12 min` / `2 h 05 min`), and
the supervisor's Machine column wanted the machine's name rather than its code.

## Still to do

AV-13.5 (Live floor, shift report, confirmation) and AV-13.6 (tablet layout, offline tolerance).
The plan is `docs/AV13_SHOPFLOOR_PLAN_HINGLISH.md` — **read its section 3 before section 4**.

---

# Previous handoff — 14 December 2026 (AV-13.1, AV-13.2 and AV-13.3) — LIVE as `e03a7cd`

**This change is the shop floor's first three reporting milestones.** It carries **two
migrations, 048 and 049**. Everything below the first divider is older and describes work that is
already live; read this section for what is new.

AV-13.0 (sections and operator postings) went live on 9 December as `19cbdcd` with 47 migrations.
This change adds:

- **AV-13.1 — the approved shift.** `048_shift_approvals.sql`: `shift_approvals` (revision, the
  run it was copied from, the shift window) and `shift_jobs` (the copied operations). The floor
  works to a frozen **copy**, not to the planner's live calculation, because a published run's
  schedule rows are deleted once it is neither the plant's latest publication nor inside the
  retention window — an approval that merely pointed at the run would lose an operator's job
  mid-shift. A revision is never edited: approving again writes the next one. SELECT and INSERT
  grants only.
- **AV-13.2 — lot slips and their QR.** No migration: a slip is derived from the approved
  revision every time it is drawn, so it cannot drift from the plan. An A4 sheet of four A6
  slips, sized in millimetres. The code carries **the lot ID and nothing else**. The encoder is
  ours (`packages/engines/qr.mjs`, QR version 2-L, byte mode, mask 0); `jsqr` is a **devDependency**
  used only to prove an _independent_ decoder reads what we print, and a baseline test refuses it
  in the production tree.
- **AV-13.3 — the scan gate and per-operation start/end.** `049_operation_reports.sql`:
  `shopfloor_reasons` (a master, with a starting list seeded per company by a trigger on
  `tenants`), `report_sessions` (the clock) and `operation_reports` (the ledger). **No tally
  column anywhere** — how much of an operation is done is summed from the report rows on read.
  One open run per lane is a partial unique index, not an application check. Records are
  append-only: `operation_reports` has no UPDATE or DELETE grant, and `report_sessions` takes
  `GRANT UPDATE (ended_at)` on that single column. Remake requests and out-of-sequence starts are
  **views** over what was reported, with no status of their own — accepting a remake is a
  decision, and a decision is a new fact, which is AV-13.4.

Three new screens, all under Availability → Shop floor: **Shift schedule**, **My machine**
(operator) and **Remakes & exceptions** (supervisor), plus the **Shop floor reasons** master.

## After deploying

Nothing has to be run by hand. The reason list seeds itself for every company, the permission
codes already existed (`shopfloor.report`, `shopfloor.supervise`, `shopfloor.confirm`,
`shopfloor.read`), and `scripts/seed.mjs` grants every permission to each company's system role on
every deploy.

**But the floor still cannot be used on LIVE**, for the reason recorded on 10 December: nobody at
Barjora holds `shopfloor.report` and nobody is posted to a section. In this order — a role
carrying `shopfloor.report`, a person in it, and that person given access to the Barjora plant.
The user's decision stands: leave LIVE empty until they ask.

## Verification

Full regression **PASSED** on 14 December 2026: 13/13 steps, 45/45 browser specs in 32.9 minutes,
454/454 unit tests, 125 screens photographed. Not certified by local tests: live SMTP delivery,
production rollback, offsite operations.

It took four full runs. All three failures were real bugs, and two of them are worth knowing
about because they will catch the next person:

1. A master is registered in **two** files — `packages/schema/masters.mjs` (the registry) and
   `packages/schema/masters-db.mjs` (the SQL its screen reads through). A kind in the first and
   not the second passes every other check and then answers 500 on its own screen. The UI audit
   caught it; `tests/masters.test.mjs` now refuses it.
2. `removable` is a Reach property here — `reach-foundation` asserts
   `kind.removable === (kind.module === 'Reach')`. An Availability master is deactivated, not
   deleted, which is also the right rule for a reason named in a report that has already been
   written.

## Still to do

AV-13.4 (breakdown → re-plan proposal → planner Accept), AV-13.5 (Live floor, shift report,
confirmation) and AV-13.6 (tablet layout, offline tolerance). The plan is
`docs/AV13_SHOPFLOOR_PLAN_HINGLISH.md` — **read its section 3 before section 4**: a milestone that
only adds tables and screens will pass its own tests and still break AV-6 to AV-9. Six questions
for the client are open in the plan's section 6, including whether the seeded reason lists are the
ones Nilkamal actually uses.

---

# Handoff — 30 November 2026 (RCH-9 and RCH-10, Claude Code)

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

# RCH-11 — the rep knows why they are at this counter

RCH-8 to RCH-10 built the acts: start the day, call on a shop, take an order, audit the shelf,
collect a document, tag the shop, check out. Walking the client's own prototype
(`02_Mobile_App_Prototype`, 73 screens) against the build turned up what was still missing, and
it was not another act. It was **the reason**. A rep arrived at a name on a list with no answer to
"why this shop, what am I meant to do here, and what happened last time".

Of the 20 Field Rep screens in that prototype, 13 were complete, 2 were half, and 5 were out of
scope by the plan's own page 5. This milestone closes the two halves and the shared screens.

## Skip with a reason — the one thing with no storage at all

The design has offered **"Skip with a reason"** beside "Check in here" since it was drawn, and
there was nowhere for the answer to go. That absence was not neutral: the plan said twelve stops,
the visits said nine, and nothing anywhere said what became of the other three. **A beat shut for
a festival read on every screen as a rep who did not bother.**

`db/migrations/038_reach_skips.sql` is that storage, and three decisions are written into it.

- **The reason is a fixed set, not free text.** The whole point of recording a skip is to count
  them: "shop closed" forty times in one town is a beat walked on the wrong day, and that is a
  finding. The same forty as typed sentences is something nobody reads. `SKIP_REASONS` in
  `packages/engines/visit.mjs` and the column's `CHECK` are **asserted to be the same set**, so a
  rep is never offered a button the database will refuse.
- **A skip is a record, never a decision.** No status, no approval, no supersession. `GRANT
SELECT, INSERT` and nothing more — the same rule as `visits`, and `scripts/test-db.mjs` now
  proves the application genuinely cannot update or delete one.
- **A visit beats a skip, and that is calculated.** A rep who is turned away at eleven and gets in
  at four has called on the shop. Nothing is withdrawn and nothing is rewritten: `roundSummary`
  reads the two together every time.

**No new right.** It sits under `reach.visit`, because saying "this shop was shut" is part of
recording the round and every new right is one more thing somebody must grant by hand on a live
system before a rep can do a job they were already allowed to do. The last three milestones each
shipped with that debt.

## The alerts inbox stores nothing

The design has a shared **Alerts inbox**. The obvious build is a notifications table; that is the
wrong way round here, and the reason is the rule the whole of Reach rests on — **a verdict is
calculated, never stored.**

A stored alert outlives the thing that made it true. "Three shops with nothing recorded" is still
sitting in a table at nine the next morning after the rep closed them at five. Then somebody
writes the code that deletes it, and that code is where inboxes go wrong: an inbox that is
sometimes stale is an inbox a rep stops reading, and once they stop reading it the one that
mattered goes unread too.

So `packages/engines/alerts.mjs` is pure, there is **no table and no route**, and it runs on the
phone over the day it already downloaded and the queue in its own storage. It therefore works
with no network, which an inbox fetched from a server would not. Nine alerts, in three
severities; the badge counts only the ones a rep must act on, because a badge that is never zero
is a badge nobody looks at.

## What needed no new data at all

Four of the client's asks turned out to be columns the database already had and the day was not
carrying, and two were functions that already existed:

| Ask                          | What it needed                                                          |
| ---------------------------- | ----------------------------------------------------------------------- |
| **Navigate**                 | nothing — the coordinates already travelled with the day                |
| **Call**                     | `trade_customers.phone`, one column in the day's query                  |
| **Why it's on today's plan** | `tour_plan_days.objective` and `customer_types.visit_norm_per_month`    |
| **Scheme to pitch**          | `schemesFor`, already written for pricing, filtered to the round        |
| **How far away you are**     | `fenceVerdict` — **the same function the server writes the visit with** |
| **The three month tiles**    | `adherenceFor` and `registerFor`, which the desk app already reads      |

The last two are the point. The distance a rep reads before checking in and the distance the
server stores afterwards are **one function**, so they cannot disagree. The month's figures on the
phone and on a manager's screen are **one calculation**, so they cannot either.

## A real bug found on the way

The phone worked today's round out from its own outbox. The outbox keeps settled work for seven
days, so **yesterday's check-in at a shop that is also on today's round made today's stop read as
done.** The day payload now carries `visited` and `skipped` from the server's own records, and the
phone adds only what it is still holding for a shop actually on today's round.

## Hindi

`packages/engines/words.mjs` is one catalogue of the words a rep reads, in English and Hindi, and
`STATE_LABELS` and `SKIP_LABELS` are now **views of it rather than second copies**. The toggle is
on Me, as the design has it, and the choice belongs to the rep rather than the session — signing
out does not forget it.

What is deliberately **not** translated: the explanatory prose on the screens, some two hundred
sentences of it. Turning that into keys before anybody has written the Hindi is churn that has to
be re-read when the Hindi arrives. `missingIn('hi')` reports what is still English and tells a
genuine gap apart from **company terminology** — "plan adherence" and "outlet strike" are phrases
a company says its own way, and guessing them reads worse to a client than leaving them.

## Check-out outcomes needed no code

The design's **Outcome** chip row is a `select` question with four options in the check-out form,
which has been configurable per kind of shop since RCH-4. `scripts/demo-reach.mjs` now seeds it.
A company that wants five outcomes changes a master, not a release. If the client later wants to
report on outcome as a first-class column, that is a migration and a decision — not this.

## Files

| File                                                            | What it is                                                                         |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `db/migrations/038_reach_skips.sql`                             | `visit_skips`: fixed reasons, the fix, `client_ref`, append-only                   |
| `packages/engines/alerts.mjs`                                   | the inbox, pure, stores nothing                                                    |
| `packages/engines/words.mjs`                                    | one catalogue of a rep's words, English and Hindi                                  |
| `packages/engines/visit.mjs`                                    | `SKIP_REASONS`, `reviewSkip`, `roundSummary`                                       |
| `apps/api/src/reach-visit.controller.ts`                        | `POST reach/visits/skip`                                                           |
| `apps/api/src/reach-device.controller.ts`                       | the shop's history; `schemes`, `standing`, `plan`, `visited`, `skipped` on the day |
| `apps/mobile/app/stop/[id].tsx`                                 | the outlet screen the design asks for                                              |
| `apps/mobile/app/stop/skip.tsx`, `history.tsx`, `app/inbox.tsx` | three new screens                                                                  |
| `apps/web/src/reach-visit.tsx`                                  | the board shows who was not called on, and why                                     |

## State of the checks

340 unit tests (21 new: `tests/alerts.test.mjs` 13, `tests/words.test.mjs` 8, plus skip rules in
`visit.test.mjs` and the dry run). `tests/reach-device.spec.ts` carries **twelve** pieces of work
through a beat with no network, and now also proves a skip survives a repeat, that a visited shop
cannot be recorded as missed, that an unexplained "something else" is refused, that the shop's
history reads both ways, and that the skip reaches the desk.

**The dry run was written first and was red**, as RCH-8's lesson says it must be. So was the
RCH-11 security suite, until the route existed.

## Still not built

Survey, Market intel, Leads, Lead detail and the performance half of "Me and performance" remain
out of scope by the plan's own page 5. **Ask RARE** and the **voice visit report** wait on the AI
layer decision — `stored_files` has no audio purpose and no audio content type, so both are a
migration behind that answer as well.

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
town), a customer type, **three** questions at the door — one of them the outcome chips of
RCH-11 — six shops with coordinates **and numbers**, a beat and its order, the beat assignment, a
six-item price list, one KYC document, and an **approved** tour plan for this month **and next**.

The numbers exist so the outlet screen's Call button can be shown at all, and **none of them can
be dialled**: demo data is loaded onto live systems, and a rep tapping Call on a plausible number
would ring a real stranger. An Indian mobile number begins with 6, 7, 8 or 9, so a subscriber
number of zeroes is one nobody can be allocated. `tests/security-baseline.test.mjs` fails if any
of them ever drifts into the real range.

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
