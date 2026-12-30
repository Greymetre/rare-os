import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';

const root = process.cwd();
const read = (path) => readFileSync(join(root, path), 'utf8');

// The same file with its comments taken out. Assertions of the form "this word appears nowhere"
// have to run over this and not over the raw text: the comment that explains a rule contains
// the very words the rule forbids, so a regex over the whole file fails on a file that is
// correct. That has now happened three times in this suite, in three different milestones.
const code = (path) =>
  read(path)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');

// The same idea for SQL, where a comment starts with `--` and `code()` above leaves it alone.
// This is the fourth time an assertion of the form "this word appears nowhere" has failed on a
// migration that is correct and a comment that explains why.
const ddl = (path) => read(path).replace(/--.*$/gm, '');

function sourceFiles() {
  const roots = ['apps', 'packages', 'scripts', 'db', 'infra', '.github'];
  const allowed = new Set([
    '',
    '.cjs',
    '.css',
    '.ftl',
    '.html',
    '.java',
    '.js',
    '.json',
    '.mjs',
    '.sh',
    '.sql',
    '.ts',
    '.tsx',
    '.yaml',
    '.yml',
  ]);
  const files = [];
  function walk(path) {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      // `ios` and `android` are written by `expo prebuild` when somebody builds the field app
      // natively. They are gitignored, so they are not what this test means by **tracked**
      // source — and they carry the Hermes engine, a JavaScript interpreter whose binaries
      // match every "dynamic evaluation" pattern here by their nature. Scanning them turns this
      // suite red on any machine that has ever made a native build, which trains people to
      // ignore it.
      // `vendor` is the same case. A React Native app checked out under this tree installs a
      // whole Ruby bundle there through CocoaPods, and the autoconf scripts in it use `eval` the
      // way autoconf scripts always have. No tracked file in this repository lives under a
      // `vendor` directory, so skipping the name costs this scan nothing and keeps the suite
      // green on a machine that has one of those apps beside it.
      if (['dist', 'node_modules', '.local', 'ios', 'android', 'vendor'].includes(entry.name))
        continue;
      const full = join(path, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && allowed.has(extname(entry.name))) files.push(full);
    }
  }
  for (const path of roots) walk(join(root, path));
  for (const path of [
    'compose.yaml',
    'compose.hostinger.yaml',
    'package.json',
    'package-lock.json',
  ])
    files.push(join(root, path));
  return files;
}

test('tracked source has no high-confidence secret or executable-code patterns', () => {
  const findings = [];
  const patterns = [
    ['private key', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
    ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
    ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
    ['dynamic evaluation', /(?:^|[^\w.])(?:eval|new Function)\s*\(/m],
  ];
  for (const file of sourceFiles()) {
    const content = readFileSync(file, 'utf8');
    for (const [name, pattern] of patterns)
      if (pattern.test(content)) findings.push(`${relative(root, file)}: ${name}`);
  }
  assert.deepEqual(findings, []);
  assert.doesNotMatch(
    read('apps/web/src/main.tsx') + read('apps/web/src/security.tsx'),
    /dangerouslySetInnerHTML/,
  );
});

test('database privilege boundaries retain RLS and hardened security-definer functions', () => {
  const migrations = readdirSync(join(root, 'db/migrations'))
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .map((name) => read(`db/migrations/${name}`))
    .join('\n');
  assert.match(migrations, /ENABLE ROW LEVEL SECURITY/);
  assert.doesNotMatch(migrations, /GRANT\s+ALL\b[^;]*\bTO\s+rare_(?:app|keycloak)\b/i);
  const functions = [
    ...migrations.matchAll(
      /CREATE(?:\s+OR\s+REPLACE)?\s+FUNCTION\s+([a-z_][a-z0-9_]*)[^;]*?SECURITY DEFINER\s+SET search_path=public,pg_temp/gi,
    ),
  ].map((match) => match[1]);
  assert.ok(functions.length >= 6, 'expected all privileged helper functions to be found');
  for (const name of new Set(functions))
    assert.match(migrations, new RegExp(`REVOKE ALL ON FUNCTION[^;]*\\b${name}\\(`, 'i'));
});

test('RCH-0 uploads and field data keep their boundaries in the source itself', () => {
  const migration = read('db/migrations/029_reach_foundation.sql');
  const reachTables = [
    'territories',
    'rep_grades',
    'leave_types',
    'field_reps',
    'holidays',
    'stored_files',
  ];
  // Removal is a stamp, so the runtime role must never hold DELETE on field data.
  const grants = [...migration.matchAll(/GRANT ([^;]*?) ON ([^;]*?) TO rare_app/gi)];
  assert.ok(grants.length, 'the migration grants nothing to the runtime role');
  for (const [, privileges, tables] of grants)
    if (reachTables.some((t) => tables.includes(t)))
      assert.doesNotMatch(privileges, /\bDELETE\b/i, `DELETE granted on ${tables.trim()}`);
  // Every one of them is row-level scoped to a company, and keeps removed rows out of its
  // uniqueness rule so a removed code can be used again.
  assert.match(migration, /ENABLE ROW LEVEL SECURITY/);
  for (const table of reachTables)
    assert.ok(
      new RegExp(`'${table}'`).test(migration),
      `${table} is not in the row-level-security list`,
    );
  // The path a file is read from is derived from its own checksum and checked every time, and the
  // bytes are never put in the database.
  const store = read('apps/api/src/file-store.ts');
  assert.match(store, /isStorageKey\(key\)/);
  assert.match(store, /full\.startsWith\(root \+ sep\)/);
  assert.doesNotMatch(store, /req\.(?:query|params|headers|body)/);
  assert.doesNotMatch(migration, /content bytea/);
  // What may be stored is decided from the bytes, with an allowlist, a size cap and a pixel cap.
  const rules = read('packages/engines/file-bytes.mjs');
  for (const required of [
    'FILE_TYPE_MISMATCH',
    'UNSUPPORTED_FILE_TYPE',
    'FILE_TOO_LARGE',
    'IMAGE_TOO_LARGE',
  ])
    assert.ok(rules.includes(required), `upload rules are missing ${required}`);
  // Uploads arrive as bytes on one route only, typed and capped.
  assert.match(
    read('apps/api/src/main.ts'),
    /app\.use\('\/api\/files', raw\(\{ type: UPLOAD_TYPES, limit: MAX_FILE_BYTES \}\)\)/,
  );
  // A file is served with the type it was stored as, never sniffed, and a PDF is a download.
  const controller = read('apps/api/src/reach.controller.ts');
  assert.match(controller, /'X-Content-Type-Options', 'nosniff'/);
  assert.match(controller, /shown \? 'inline' : 'attachment'/);
  // Only the application's user writes to the volume. The directory is setgid and group-readable
  // so the backup job can read it as a member of that group rather than as root, and the backup
  // job's mount is read-only, so it cannot change a photo.
  assert.match(read('infra/docker/Dockerfile'), /chmod 2750 \/var\/lib\/rare-os\/files/);
  const opsImage = read('infra/ops/Ops.Dockerfile');
  assert.match(opsImage, /addgroup -g 1000 appdata/);
  assert.match(opsImage, /addgroup ops appdata/);
  assert.match(opsImage, /USER ops/);
  const ops = read('compose.yaml');
  assert.match(ops, /volumes: \[opsstate:\/state, 'filedata:\/files:ro'\]/);
  assert.doesNotMatch(ops, /filedata:\/files(?!:ro)/);
});

test('RCH-1 customers, tags and rounds keep their boundaries in the source itself', () => {
  const migration = read('db/migrations/030_reach_customers.sql');
  const keepers = [
    'reach_settings',
    'customer_types',
    'customer_form_fields',
    'customer_form_rules',
    'beats',
    'trade_customers',
    'beat_assignments',
    'customer_geo_log',
  ];
  // A customer, a decision and a tag are records to keep: the runtime role never gets DELETE on
  // them. A beat's stops are the one exception, because a round has to stay a clean 1..n.
  for (const [, privileges, tables] of migration.matchAll(
    /GRANT ([^;]*?) ON ([^;]*?) TO rare_app/gi,
  ))
    if (keepers.some((t) => new RegExp(`\\b${t}\\b`).test(tables)))
      assert.doesNotMatch(privileges, /\bDELETE\b/i, `DELETE granted on ${tables.trim()}`);
  assert.match(migration, /GRANT SELECT, INSERT, UPDATE, DELETE ON beat_outlets TO rare_app/);
  for (const table of [...keepers, 'beat_outlets'])
    assert.ok(new RegExp(`'${table}'`).test(migration), `${table} is not row-level scoped`);
  // A position in a round is unique, and the check is deferred only so a re-order can swap past
  // itself inside one transaction — it is never dropped.
  assert.match(migration, /beat_outlets_order_uniq UNIQUE \(tenant_id, beat_id, sequence\)/);
  assert.match(migration, /DEFERRABLE INITIALLY IMMEDIATE/);
  // One pending move per shop, so two reps cannot queue conflicting re-tags.
  assert.match(migration, /customer_geo_log_pending_idx[\s\S]{0,160}WHERE status = 'PENDING'/);

  const controller = read('apps/api/src/reach-customers.controller.ts');
  // A coordinate off the planet is a typo somebody has to see, not a number to round.
  assert.match(controller, /function coordinate\(/);
  assert.match(controller, /coordinate\(raw\.latitude, 'Latitude', 90\)/);
  assert.match(controller, /coordinate\(raw\.longitude, 'Longitude', 180\)/);
  // Filters are an allowlist, so a hand-made link cannot widen what a reader sees.
  assert.match(controller, /STATUSES\.includes\(status\)/);
  assert.match(controller, /GEO_FILTERS\.includes\(geo\)/);
  assert.match(controller, /GEO_SOURCES\.includes\(raw\.source\)/);
  // Deciding is its own permission, and a rejection has to carry a reason.
  for (const required of [
    "mutate(req, 'reach.approve'",
    "mutate(req, 'reach.setup'",
    "mutate(req, 'reach.delete'",
    'REASON_REQUIRED',
  ])
    assert.ok(controller.includes(required), `the controller is missing ${required}`);
  // Answers are judged against the type's own form, and an unasked key is refused rather than
  // stored where no screen would ever show it.
  assert.match(read('packages/schema/customers-db.mjs'), /This customer type is not asked for/);
});

test('RCH-2 attendance keeps every record it writes, and a rep marks only their own day', () => {
  const migration = read('db/migrations/031_reach_attendance.sql');
  const tables = ['work_types', 'shifts', 'attendance_days', 'leave_requests', 'attendance_edits'];
  // A punch, a leave decision and a correction are all records of what happened. Nothing here is
  // ever deleted — it is cancelled or superseded — so the runtime role gets no DELETE at all.
  for (const [, privileges, granted] of migration.matchAll(
    /GRANT ([^;]*?) ON ([^;]*?) TO rare_app/gi,
  ))
    assert.doesNotMatch(privileges, /\bDELETE\b/i, `DELETE granted on ${granted.trim()}`);
  for (const table of tables)
    assert.ok(new RegExp(`'${table}'`).test(migration), `${table} is not row-level scoped`);

  // One day per rep, and one correction in flight per day, so two writes cannot race into each
  // other and leave a register nobody can explain.
  assert.match(
    migration,
    /CREATE UNIQUE INDEX attendance_days_rep_date_idx ON attendance_days\(tenant_id, rep_id, work_date\)/,
  );
  assert.match(migration, /attendance_edits_pending_idx[\s\S]{0,160}WHERE status = 'PENDING'/);
  // A correction has to change something, and a rejection has to say why.
  assert.match(
    migration,
    /CHECK \(requested_start_at IS NOT NULL OR requested_end_at IS NOT NULL\)/,
  );
  for (const table of ['leave_requests', 'attendance_edits'])
    assert.ok(
      migration.includes("CHECK (status <> 'REJECTED' OR decision_reason <> '')"),
      `${table} allows a rejection with no reason`,
    );

  const controller = read('apps/api/src/reach-attendance.controller.ts');
  // The rep is read from the signed-in login. A rep id in a request body is never trusted, so
  // nobody can mark, withdraw or correct somebody else's day.
  assert.match(controller, /repForUser\(db, actor\.id\)/);
  assert.doesNotMatch(controller, /body\(req, \[[^\]]*'rep_id'/);
  assert.match(controller, /You may only withdraw your own request/);
  assert.match(controller, /You may only read your own attendance/);
  // Marking a day, deciding leave and changing setup are three different rights.
  for (const required of [
    "mutate(req, 'reach.attend'",
    "mutate(req, 'reach.leave'",
    "mutate(req, 'reach.setup'",
    "access(req, 'reach.read')",
  ])
    assert.ok(controller.includes(required), `the controller is missing ${required}`);
  // A coordinate off the planet is a typo somebody has to see, not a number to round.
  assert.match(controller, /coordinate\(raw\.latitude, 'Latitude', 90\)/);
  assert.match(controller, /coordinate\(raw\.longitude, 'Longitude', 180\)/);
  assert.match(controller, /GEO_SOURCES\.includes\(source\)/);
  assert.match(controller, /LEAVE_DECISIONS\.includes\(status\)/);
  // One request can ask for at most a year, so it cannot walk a company's whole history.
  assert.match(controller, /MAX_SPAN_DAYS = 366/);
  // The export is served as a file and never sniffed as something a browser would run.
  assert.match(controller, /'X-Content-Type-Options', 'nosniff'/);
  assert.match(controller, /Content-Disposition[\s\S]{0,40}attachment/);

  // The register is calculated, never stored: the punch table keeps no status column to drift
  // away from the evidence it was derived from.
  const punchTable = /CREATE TABLE attendance_days[\s\S]*?\n\);/i.exec(migration)?.[0] ?? '';
  assert.ok(punchTable, 'attendance_days is not declared in the migration');
  assert.doesNotMatch(punchTable, /\bstatus\b/i);

  // A day that has not arrived is not an absence. The cut is strictly after today, and the
  // direction matters in both ways: `>=` would take today off the day board, which exists to
  // say who has not come in yet, and dropping the check entirely puts a month of absences on
  // every rep's phone on the first of it.
  const attendanceEngine = read('packages/engines/attendance.mjs');
  assert.match(
    attendanceEngine,
    /return today && String\(date\) > String\(today\) \? \{ \.\.\.base, status: 'TO_COME' \} : base;/,
  );
  assert.doesNotMatch(attendanceEngine, /String\(date\) >= String\(today\)/);
  assert.match(attendanceEngine, /DAY_STATUSES = \[[\s\S]*?'TO_COME',\n\];/);
  // Told nothing, the engine judges every day. The date has to come from the company's own zone,
  // so both readers of the register ask the database for it rather than trusting the server's
  // own clock, and the day board takes the clock and the date from the same query so a board
  // asked at five past midnight cannot mix one day's time with another day's date.
  const attendanceDb = read('packages/schema/attendance-db.mjs');
  assert.match(attendanceDb, /todayFor\(db, settings\),\n  \]\);/);
  assert.match(attendanceDb, /joinedOn: rep\.joined_on,\n      today,/);
  assert.match(attendanceDb, /to_char\(now\(\) AT TIME ZONE \$1,'YYYY-MM-DD'\) AS d/);
  assert.match(attendanceDb, /today: now\.d,/);
  // The payout file has a column for them, or its counts no longer add up to `days` and the
  // difference reads as absence to whoever opens it.
  assert.match(attendanceDb, /to_come: register\.totals\.TO_COME/);
  assert.match(attendanceDb, /'not_on_roster',\n  'to_come',\n  'worked_off_day',\n  'paid_days',/);
  // AR-ATT1 and the comp-off, which were both missing until the handover was cross-checked.
  //
  // A day off that was worked must outrank the day off it displaced, or the only evidence that
  // the company owes a day back is lost — and because the whole register is recalculated on
  // read, it is lost retrospectively, for every month already gone.
  //
  // Read the list out first and assert against that, never against the whole file with a lazy
  // `[\s\S]*?` between the two names: the engine mentions WORKED_OFF_DAY in three other places,
  // so such a pattern matches happily with the entry deleted from the list. The same shape of
  // hole let a broken settings panel pass its own guard.
  const dayStatuses = /DAY_STATUSES = \[[\s\S]*?\n\];/.exec(attendanceEngine)?.[0] ?? '';
  assert.ok(dayStatuses, 'DAY_STATUSES is not declared where this test can read it');
  assert.match(dayStatuses, /'WORKED_OFF_DAY',/);
  for (const displaced of ["'HOLIDAY'", "'WEEK_OFF'"])
    assert.ok(
      dayStatuses.indexOf("'WORKED_OFF_DAY'") < dayStatuses.indexOf(displaced),
      `a worked off-day must outrank ${displaced}`,
    );
  assert.match(
    attendanceEngine,
    /if \(\(holiday \|\| weekOff\) && punch && punch\.start_time && punch\.counts_present !== false\) \{/,
  );
  // It is paid like the worked day it was. The comp-off is the separate half of what is owed.
  assert.match(
    attendanceEngine,
    /row\.status === 'PRESENT' \|\| row\.status === 'LATE' \|\| row\.status === 'WORKED_OFF_DAY'/,
  );
  // Which leave type collects the earned days is a flag on the type, never the code `CO`: a
  // company names its own leave types, and a partial unique index is what stops two of them
  // being credited with the same day.
  const compOff = read('db/migrations/042_attendance_comp_off.sql');
  assert.match(compOff, /ADD COLUMN earned_from_off_days boolean NOT NULL DEFAULT false/);
  assert.match(
    compOff,
    /CREATE UNIQUE INDEX leave_types_earned_idx ON leave_types\(tenant_id\)\s*\n\s*WHERE earned_from_off_days AND deleted_at IS NULL/,
  );
  assert.doesNotMatch(attendanceDb, /code\s*===\s*'CO'/);
  assert.match(attendanceDb, /type\.earned_from_off_days \? earned : 0/);
  // The balance counts them with the register, not with a rule of its own, so the two screens
  // cannot disagree about whether a given Sunday was worked.
  assert.match(
    attendanceDb,
    /const earned = monthlyRegister\(\{[\s\S]*?\}\)\.totals\.WORKED_OFF_DAY;/,
  );
  assert.match(attendanceDb, /left: half\(quota \+ credited - taken - pending\)/);

  // AR-ATT1: the reminder is counted from the shift START plus its grace. Measured from the end
  // — which is what this build did — it arrives after everyone has gone home, which is a report
  // and not a reminder. Both readers must agree, so the engine's rule and the Overview's SQL are
  // pinned together, and the old column name must be gone from the code entirely.
  assert.match(
    attendanceEngine,
    /export function notStartedAfter\(shift, afterMinutes\)[\s\S]*?return startsAt \+ Number\(shift\?\.grace_minutes \?\? 0\) \+ Number\(afterMinutes \?\? 0\);/,
  );
  assert.match(
    attendanceDb,
    /notStartedAfter\(shiftOf\(rep\), settings\.not_started_after_minutes\)/,
  );
  const overviewDb = read('packages/schema/reach-overview-db.mjs');
  assert.match(
    overviewDb,
    /\(\(\$1::date \+ s\.starts_at\) AT TIME ZONE \$4\)\s*\n\s*\+ \(\(coalesce\(s\.grace_minutes,0\) \+ \$3\) \|\| ' minutes'\)::interval < now\(\)/,
  );
  assert.doesNotMatch(overviewDb, /s\.ends_at\) AT TIME ZONE \$4\) \+ \(\$3/);
  for (const file of [
    'packages/schema/attendance-db.mjs',
    'packages/schema/reach-overview-db.mjs',
    'packages/schema/customers-db.mjs',
    'apps/api/src/reach-attendance.controller.ts',
    'apps/web/src/reach-attendance.tsx',
  ])
    assert.doesNotMatch(read(file), /absent_after_minutes/, `${file} still reads the old setting`);

  // Applying for leave makes the two checks the handover asks for and this build did not. Both
  // are the register's own arithmetic — `leaveCost` is `leaveDays`, which settles holidays and
  // weekly offs — so the refusal a rep sees agrees with the balance on the screen behind it.
  const attendanceController = read('apps/api/src/reach-attendance.controller.ts');
  assert.match(
    attendanceController,
    /const cost = await leaveCost\(db, rep, \{ from, to, halfDay \}\);/,
  );
  assert.match(attendanceController, /if \(cost === 0\)\n\s*invalid\(\[/);
  assert.match(attendanceController, /if \(line && hasQuota && cost > line\.left\)/);
  assert.match(
    attendanceDb,
    /export async function leaveCost\(db, rep, \{ from, to, halfDay = false \}\)/,
  );

  // And the same date earns no allowance, by its own sentence rather than the absence one.
  const expenseEngine = read('packages/engines/expense.mjs');
  assert.doesNotMatch(expenseEngine, /NOT_AT_WORK = \[[^\]]*'TO_COME'/);
  assert.match(expenseEngine, /dayStatus === DAY_TO_COME \) \{|dayStatus === DAY_TO_COME\) \{/);
  assert.match(expenseEngine, /reasons\.push\('NOT_YET'\)/);

  // One settings row holds every Reach setting, so a partial save must not blank its neighbours.
  assert.match(
    read('packages/schema/customers-db.mjs'),
    /value\[c\] === undefined \? current\[c\] : value\[c\]/,
  );
});

test('RCH-3 tour plans are built by the rep who walks them, and nothing is deleted', () => {
  const migration = read('db/migrations/032_reach_tour_plan.sql');
  const tables = ['tour_plans', 'tour_plan_days', 'tour_plan_changes', 'visits'];
  // A plan, the decision taken on it, a change request and a visit are all records of what was
  // intended or what happened. Nothing here is ever deleted, so the runtime role gets no DELETE.
  for (const [, privileges, granted] of migration.matchAll(
    /GRANT ([^;]*?) ON ([^;]*?) TO rare_app/gi,
  ))
    assert.doesNotMatch(privileges, /\bDELETE\b/i, `DELETE granted on ${granted.trim()}`);
  for (const table of tables)
    assert.ok(new RegExp(`'${table}'`).test(migration), `${table} is not row-level scoped`);

  // One plan per rep per month, and one change in flight per day, so two writes cannot race into
  // each other and leave a month nobody can explain.
  assert.match(
    migration,
    /CREATE UNIQUE INDEX tour_plans_rep_month_idx ON tour_plans\(tenant_id, rep_id, plan_month\)/,
  );
  assert.match(migration, /tour_plan_changes_pending_idx[\s\S]{0,160}WHERE status = 'PENDING'/);
  // A month is one value, not a pair of dates to keep in step.
  assert.match(migration, /CHECK \(plan_month = date_trunc\('month', plan_month\)::date\)/);
  // Sending a month back or rejecting a change without saying why teaches the rep nothing.
  assert.match(migration, /CHECK \(status <> 'SENT_BACK' OR decision_reason <> ''\)/);
  assert.match(migration, /CHECK \(status <> 'REJECTED' OR decision_reason <> ''\)/);

  const engine = read('packages/engines/tour-plan.mjs');
  // Adherence is counted up to yesterday. A planned day that has not finished is not a day
  // anybody missed, and it is not scored out of either.
  assert.match(
    engine,
    /if \(today && String\(date\) >= String\(today\)\) return \{ \.\.\.row, status: 'TO_COME' \};/,
  );
  assert.match(engine, /ADHERENCE_STATUSES = \[[\s\S]*?'TO_COME',[\s\S]*?\];/);
  assert.doesNotMatch(engine, /COUNTED_STATUSES = \[[^\]]*'TO_COME'/);
  // The strike rate is measured over the same days, or one number is fixed and its neighbour
  // left to sag every morning.
  assert.match(engine, /const judged = rows\.filter\(\(r\) => r\.status !== 'TO_COME'\)/);

  const layer = read('packages/schema/tour-db.mjs');
  // "Today" is the company's own day, not the server's. A server an hour ahead would otherwise
  // start judging a day the reps have not reached.
  assert.match(layer, /todayFor\(db, settings\)/);
  assert.match(layer, /today,\n\s*\}\),/);

  const controller = read('apps/api/src/reach-tour.controller.ts');
  // The rep is read from the signed-in login. A rep id in a request body is never trusted, so
  // nobody builds, submits or moves a day on somebody else's month.
  assert.match(controller, /repForUser\(db, actor\.id\)/);
  assert.doesNotMatch(controller, /body\(req, \[[^\]]*'rep_id'/);
  assert.match(controller, /A tour plan is built by the rep who walks it/);
  assert.match(controller, /You may only read your own tour plan/);
  // Building a month, deciding one and changing the numbers it is judged by are three rights.
  for (const required of [
    "mutate(req, 'reach.plan'",
    "mutate(req, 'reach.plan_approve'",
    "mutate(req, 'reach.setup'",
    "access(req, 'reach.read')",
  ])
    assert.ok(controller.includes(required), `the controller is missing ${required}`);
  // A month stops being editable the moment it is submitted, and after approval a day moves by
  // request. Both are refused in the controller, not only hidden in the screens.
  assert.match(controller, /EDITABLE\.includes\(plan!\.status\)/);
  assert.match(controller, /Only an approved month moves a day by request/);
  // Every decision and every status is checked against a list the code declares.
  assert.match(controller, /PLAN_DECISIONS\.includes\(status\)/);
  assert.match(controller, /CHANGE_DECISIONS\.includes\(status\)/);
  // One request can ask for at most a year, so it cannot walk a company's whole history.
  assert.match(controller, /MAX_SPAN_DAYS = 366/);
  // A rep cannot plan a round they do not hold, and cannot name a town the round does not pass
  // through: the town is taken from the beat, never from the request body.
  assert.match(controller, /That round is not one this rep holds in this month/);
  assert.doesNotMatch(controller, /body\(req, \[[^\]]*'town'/);

  // Plan versus actual is calculated, never stored: the plan tables keep no verdict column to
  // drift away from the evidence it came from. This is what lets leave approved after the plan
  // was built stop a day counting as missed.
  for (const table of ['tour_plans', 'tour_plan_days']) {
    const declared =
      new RegExp(`CREATE TABLE ${table}[\\s\\S]*?\\n\\);`, 'i').exec(migration)?.[0] ?? '';
    assert.ok(declared, `${table} is not declared in the migration`);
    for (const word of ['FOLLOWED', 'PARTIAL', 'DEVIATED', 'MISSED', 'adherence'])
      assert.ok(!declared.includes(word), `${table} stores ${word}, which must be calculated`);
  }

  // A check-in from outside a shop's radius is recorded and flagged, never refused: rejecting it
  // loses a real visit and teaches the salesman to distrust the app.
  assert.match(migration, /out_of_fence boolean NOT NULL DEFAULT false/);

  // ---------- What a planned day is for ----------
  //
  // Every planned day used to be a field day, because a day was a beat and nothing else. Two of
  // the handover's rules cannot be stated without a type on the day, and both were missing: a
  // desk day counts as followed, and a month owes at least one joint working day (AS-R24).
  const dayTypes = read('db/migrations/044_tour_day_type.sql');
  assert.match(
    dayTypes,
    /ADD COLUMN day_type text NOT NULL DEFAULT 'FIELD'\s*\n\s*CHECK \(day_type IN \('FIELD','JOINT','OFFICE','TRAINING','MEETING','LEAVE'\)\)/,
  );
  // A day that walks no round promises no outlets. Said in the table as well as in the code,
  // because an office day carrying twelve outlets is a number somebody will eventually read.
  assert.match(
    dayTypes,
    /tour_plan_days_outlets_need_field[\s\S]{0,200}day_type IN \('FIELD','JOINT'\) OR \(beat_id IS NULL AND outlet_count = 0\)/,
  );
  assert.match(dayTypes, /tour_plan_changes_outlets_need_field/);
  // Out with somebody means somebody on the roster, and only on a joint day.
  assert.match(
    dayTypes,
    /tour_plan_days_joint_with_type[\s\S]{0,120}joint_with IS NULL OR day_type = 'JOINT'/,
  );
  assert.match(
    dayTypes,
    /tour_plan_days_joint_with_rep[\s\S]{0,160}REFERENCES field_reps\(tenant_id, id\)/,
  );
  assert.match(dayTypes, /plan_joint_days_min integer NOT NULL DEFAULT 1/);

  const tourEngine = read('packages/engines/tour-plan.mjs');
  const dayTypeList = /DAY_TYPES = \[[\s\S]*?\];/.exec(tourEngine)?.[0] ?? '';
  assert.ok(dayTypeList, 'DAY_TYPES is not declared where this test can read it');
  for (const type of ['FIELD', 'JOINT', 'OFFICE', 'TRAINING', 'MEETING', 'LEAVE'])
    assert.match(dayTypeList, new RegExp(`'${type}'`));
  // A joint day is a field day. Left out of the share, the one kind of day the company asks a
  // minimum of would be the one kind that costs a rep their field-day percentage.
  assert.match(tourEngine, /FIELD_DAY_TYPES = \['FIELD', 'JOINT'\]/);
  // The share is measured by what the day is for, not by whether a beat happens to hang off it.
  assert.match(
    tourEngine,
    /\(days \?\? \[\]\)\.filter\(\(d\) => isFieldDay\(d\.day_type\) && d\.beat_id\)/,
  );
  // A desk day counts as followed, with the single exception the handover names — and the
  // future cut comes first, or a month could be banked on days that have not happened.
  assert.match(
    tourEngine,
    /if \(planned && DESK_DAY_TYPES\.includes\(dayType\)\) \{[\s\S]{0,400}?if \(today && String\(date\) >= String\(today\)\) return \{ \.\.\.desk, status: 'TO_COME' \};[\s\S]{0,200}?if \(verdict && verdict\.status === 'ABSENT'\) return \{ \.\.\.desk, status: 'MISSED', percent: 0 \};[\s\S]{0,120}?return \{ \.\.\.desk, status: 'FOLLOWED', percent: 100 \};/,
  );
  assert.match(tourEngine, /DESK_DAY_TYPES = \['OFFICE', 'TRAINING', 'MEETING'\]/);
  // AR-TP2's three days: a review meeting on the first working day, office on the last Saturday
  // the rep actually works, and one joint day.
  assert.match(tourEngine, /deskDay\(meetingOn, 'MEETING', 'Monthly review meeting'\)/);
  assert.match(tourEngine, /weekdayOf\(date\) === 'SAT'/);
  assert.match(tourEngine, /byDate\.get\(jointOn\)\.day_type = 'JOINT'/);

  // The type survives the round trip: it is written, read back, and carried through a change
  // request. A column nothing writes to is worse than no column, because the screen above it
  // looks like it works.
  const tourDb = read('packages/schema/tour-db.mjs');
  assert.match(tourDb, /day_type=EXCLUDED\.day_type/);
  assert.match(tourDb, /d\.day_type, d\.joint_with/);
  assert.match(tourDb, /dayType: change\.day_type \?\? 'FIELD'/);
  assert.match(tourDb, /previous\?\.day_type \?\? 'FIELD'/);
  // A desk day is stored with no round, whatever the screen sent up with it — and that has to
  // hold in BOTH writers. The two functions carry the same three lines, so a pattern matched
  // against the whole file is satisfied by either one of them and says nothing about the other:
  // breaking the change-request writer alone would have passed. Each function is read out and
  // asked separately.
  for (const fn of ['savePlanDay', 'requestDayChange']) {
    const body =
      new RegExp(`export async function ${fn}\\([\\s\\S]*?\\n\\}`).exec(tourDb)?.[0] ?? '';
    assert.ok(body, `${fn} is not declared where this test can read it`);
    assert.match(body, /walks \? \(beatId \?\? null\) : null/, `${fn} keeps a round on a desk day`);
    assert.match(body, /walks \? \(town \?\? ''\) : ''/, `${fn} keeps a town on a desk day`);
    assert.match(
      body,
      /walks && beatId \? \(outletCount \?\? 0\) : 0/,
      `${fn} keeps outlets on a desk day`,
    );
  }
});

test('RCH-12 grades a shop without storing its norm, and a day objective is picked, not typed', () => {
  const grade = read('db/migrations/045_outlet_class_and_objectives.sql');
  // A grade is optional: every shop that existed before grading is ungraded, and ungraded is a
  // real state, not a blank waiting to be filled. A NOT NULL with a default would have graded
  // the whole register overnight.
  assert.match(
    grade,
    /ADD COLUMN outlet_class text\s*\n\s*CHECK \(outlet_class IS NULL OR outlet_class IN \('A','B','C','D'\)\)/,
  );
  assert.doesNotMatch(grade, /outlet_class text NOT NULL/);
  // The norm per class is a number on the settings, not on the shop. Storing it on the shop
  // would freeze today's answer onto every row and leave the company unable to change it.
  for (const klass of ['a', 'b', 'c', 'd'])
    assert.match(
      grade,
      new RegExp(`visit_norm_class_${klass} integer NOT NULL DEFAULT \\d+`),
      `the class ${klass.toUpperCase()} norm is not a setting`,
    );
  assert.doesNotMatch(grade, /trade_customers ADD COLUMN visit_norm/);
  // The objectives are a master: soft-deleted, tenant-scoped, and with no DELETE granted.
  assert.match(grade, /CREATE TABLE tour_objectives/);
  assert.match(
    grade,
    /CREATE POLICY tenant_scope ON tour_objectives[\s\S]{0,400}nullif\(current_setting\('app\.tenant_id', true\), ''\)::uuid[\s\S]{0,200}WITH CHECK/,
  );
  assert.match(grade, /GRANT SELECT, INSERT, UPDATE ON tour_objectives TO rare_app/);
  assert.doesNotMatch(grade, /GRANT[^;]*DELETE[^;]*tour_objectives/);

  // The class beats the type, and nought from a class is an answer, not a missing value. The
  // engine is where this lives, so a screen cannot quietly resolve it a different way.
  const visitEngine = read('packages/engines/visit.mjs');
  const norm = /export function visitNorm\([\s\S]*?\n\}/.exec(visitEngine)?.[0] ?? '';
  assert.ok(norm, 'visitNorm is not declared where this test can read it');
  assert.match(norm, /return \{ norm, from: 'CLASS', outletClass: grade \}/);
  // The class is only skipped when the company has said nothing at all for it. Treating 0 as
  // nothing is the bug this guards: a class D shop owed no calls would fall back to its type.
  assert.match(norm, /value !== undefined && value !== null && value !== ''/);
  assert.doesNotMatch(norm, /if \(value\)/);
  // Both readers resolve it through the engine. The phone's own bootstrap is the one that
  // matters most: a norm resolved on the server and a different one on the handset is worse
  // than no norm at all.
  for (const file of ['packages/schema/visit-db.mjs', 'packages/schema/device-db.mjs'])
    assert.match(
      read(file),
      /visitNorm\(\{/,
      `${file} does not resolve the norm through the engine`,
    );

  // A day's purpose is a row in the company's list, and the name is copied onto the day so a
  // plan still reads correctly after the list is edited. Both writers carry the column.
  const tourDb = read('packages/schema/tour-db.mjs');
  for (const fn of ['savePlanDay', 'requestDayChange']) {
    const body =
      new RegExp(`export async function ${fn}\\([\\s\\S]*?\\n\\}`).exec(tourDb)?.[0] ?? '';
    assert.ok(body, `${fn} is not declared where this test can read it`);
    assert.match(body, /objective_id/, `${fn} does not write the day's objective`);
    assert.match(body, /objectiveId \?\? null/, `${fn} does not pass the day's objective through`);
  }
  // The list is split, and the split is enforced on the API, not only hidden on the screen.
  const tourApi = read('apps/api/src/reach-tour.controller.ts');
  const resolver = /async function objectiveFor\([\s\S]*?\n\}/.exec(tourApi)?.[0] ?? '';
  assert.ok(resolver, 'objectiveFor is not declared where this test can read it');
  assert.match(resolver, /walks \? !row\.for_field : !row\.for_desk/);
  assert.match(resolver, /column: 'objective_id'/);
  // Both routes run it. Accepting an objective on one route and not the other is how a desk
  // objective would end up on a field day.
  assert.equal(
    (tourApi.match(/await objectiveFor\(db, askedObjective, dayType\)/g) ?? []).length,
    2,
    'a route accepts an objective without checking it against the day type',
  );

  // AR-TP3 and AR-TP4: both are counted in SQL and both name a right that opens their screen.
  const overview = read('packages/engines/reach-overview.mjs');
  const overviewDb = read('packages/schema/reach-overview-db.mjs');
  for (const kind of ['VISIT_OFF_PLAN', 'LEAVE_ON_FIELD_DAY']) {
    assert.match(overview, new RegExp(`${kind}: \\{`), `${kind} is not a proposal`);
    assert.match(overview, new RegExp(`${kind}: 'reach\\.[a-z_]+'`), `${kind} needs no right`);
    assert.match(overviewDb, new RegExp(`AS "${kind}"`), `${kind} is never counted`);
  }
  // A clash on a day already gone by is the adherence board's business, and a day somebody is
  // already moving is not a clash anybody needs told of. Dropping either turns this proposal
  // into a permanent number nobody can clear.
  const clash =
    /\(SELECT count\(\*\)::int FROM leave_requests l[\s\S]*?AS "LEAVE_ON_FIELD_DAY"/.exec(
      overviewDb,
    )?.[0] ?? '';
  assert.ok(clash, 'the leave-on-a-field-day count is not where this test can read it');
  assert.match(clash, /d\.work_date >= \$1::date/);
  assert.match(clash, /ch\.status='PENDING'/);
  assert.match(clash, /d\.day_type IN \('FIELD','JOINT'\) AND d\.beat_id IS NOT NULL/);
});

test('RCH-4 records every call, never refuses one for being far away, and never duplicates it', () => {
  const migration = read('db/migrations/033_reach_visits.sql');
  // The report form is setup like any other master; the visit itself was granted by 032. Nothing
  // in either file may be deleted by the runtime role.
  for (const [, privileges, granted] of migration.matchAll(
    /GRANT ([^;]*?) ON ([^;]*?) TO rare_app/gi,
  ))
    assert.doesNotMatch(privileges, /\bDELETE\b/i, `DELETE granted on ${granted.trim()}`);
  for (const table of ['visit_form_fields', 'visit_form_rules'])
    assert.ok(new RegExp(`'${table}'`).test(migration), `${table} is not row-level scoped`);

  // The two indexes that make a retry on a bad line safe rather than hopeful.
  assert.match(
    migration,
    /CREATE UNIQUE INDEX visits_open_idx ON visits\(tenant_id, rep_id, customer_id\)\s*\n\s*WHERE checked_out_at IS NULL/,
  );
  assert.match(
    migration,
    /CREATE UNIQUE INDEX visits_client_ref_idx ON visits\(tenant_id, client_ref\)\s*\n\s*WHERE client_ref <> ''/,
  );
  // Time does not run backwards, and a place can only be recorded for a visit that has ended.
  assert.match(migration, /CHECK \(checked_out_at IS NULL OR checked_out_at >= checked_in_at\)/);
  assert.match(migration, /visits_out_needs_checkout/);

  // There is nothing in this migration that can refuse a check-in for being far from the shop.
  // `out_of_fence` is evidence, not a gate: no constraint may test it. The prose is stripped
  // first, because this file argues the point in words as well as in SQL.
  const sqlOnly = migration.replace(/--.*$/gm, '');
  assert.doesNotMatch(sqlOnly, /CHECK\s*\([^)]*out_of_fence/i);
  assert.doesNotMatch(sqlOnly, /CHECK\s*\([^)]*distance_m/i);

  // How a visit reads is calculated: no status, no duration and no "report complete" column.
  for (const column of ['status', 'duration', 'report_complete', 'minutes'])
    assert.ok(
      !new RegExp(`ADD COLUMN ${column}\\b`, 'i').test(migration),
      `visits stores ${column}, which must be calculated`,
    );

  const controller = read('apps/api/src/reach-visit.controller.ts');
  // The rep is read from the signed-in login. A rep id in a request body is never trusted.
  assert.match(controller, /repForUser\(db, actor\.id\)/);
  assert.doesNotMatch(controller, /body\(req, \[[^\]]*'rep_id'/);
  assert.match(controller, /You may only check out of your own visit/);
  assert.match(controller, /You may only correct your own report/);
  assert.match(controller, /You may only read your own visits/);
  // Calling on a shop, reading everyone's day and changing the setup are three rights.
  for (const required of [
    "mutate(req, 'reach.visit'",
    "mutate(req, 'reach.setup'",
    "access(req, 'reach.read')",
  ])
    assert.ok(controller.includes(required), `the controller is missing ${required}`);
  // A coordinate off the planet is a typo somebody has to see, not a number to round.
  assert.match(controller, /coordinate\(raw\.latitude, 'Latitude', 90\)/);
  assert.match(controller, /coordinate\(raw\.longitude, 'Longitude', 180\)/);
  assert.match(controller, /GEO_SOURCES\.includes\(source\)/);
  // One request can ask for at most a year, so it cannot walk a company's whole history.
  assert.match(controller, /MAX_SPAN_DAYS = 366/);
  // The export is served as a file and never sniffed as something a browser would run.
  assert.match(controller, /'X-Content-Type-Options', 'nosniff'/);
  assert.match(controller, /Content-Disposition[\s\S]{0,40}attachment/);
  // A repeat is answered with the visit that already exists rather than refused.
  assert.match(controller, /repeated: true/);
  // An answer the form never asked for is refused rather than stored.
  assert.match(read('packages/schema/visit-db.mjs'), /validateAnswers\(form, raw\)/);
});

test('RCH-5 holds an order rather than refusing it, and never stores what it works out', () => {
  const migration = read('db/migrations/034_reach_trade.sql');
  // An order, a bill, a collection and a KYC decision are records of what happened. None of
  // them may be deleted by the runtime role; they are cancelled, never removed.
  for (const [, privileges, granted] of migration.matchAll(
    /GRANT ([^;]*?) ON ([^;]*?) TO rare_app/gi,
  ))
    assert.doesNotMatch(privileges, /\bDELETE\b/i, `DELETE granted on ${granted.trim()}`);
  for (const table of [
    'kyc_types',
    'kyc_rules',
    'kyc_documents',
    'price_list_items',
    'trade_schemes',
    'trade_orders',
    'trade_order_lines',
    'trade_invoices',
    'trade_invoice_lines',
    'trade_receipts',
    'invoice_series',
  ])
    assert.ok(new RegExp(`'${table}'`).test(migration), `${table} is not row-level scoped`);

  // The two numbering authorities are told apart by the table itself, not by a convention: a
  // bill this module raised has a series and a recorded one never does.
  assert.match(migration, /CHECK \(\(source = 'RAISED'\) = \(series_id IS NOT NULL\)\)/);
  assert.match(
    migration,
    /CHECK \(source <> 'RAISED' OR \(taxable IS NOT NULL AND gst IS NOT NULL\)\)/,
  );
  // One number per company, prefix and year, and a counter that only ever goes up: a cancelled
  // bill keeps its number used, which is what a gapless series means in practice.
  assert.match(
    migration,
    /CREATE UNIQUE INDEX invoice_series_key_idx ON invoice_series\(tenant_id, lower\(prefix\), fy\)/,
  );
  assert.match(migration, /next_no integer NOT NULL DEFAULT 1 CHECK \(next_no >= 1\)/);
  // One bill number may only be recorded once.
  assert.match(
    migration,
    /CREATE UNIQUE INDEX trade_invoices_no_idx ON trade_invoices\(tenant_id, lower\(invoice_no\)\)/,
  );
  // Every document uploaded inside one transaction needs its own moment, or "the newest one"
  // is undecidable and a re-upload after a rejection never takes effect.
  assert.match(migration, /uploaded_at timestamptz NOT NULL DEFAULT clock_timestamp\(\)/);

  // Nothing a screen works out may be stored. A column for any of these would be a second
  // version of the truth that somebody has to remember to rewrite.
  const sqlOnly = migration.replace(/--.*$/gm, '');
  for (const column of [
    'outstanding',
    'credit_hold',
    'on_hold',
    'kyc_status',
    'dso',
    'ageing_bucket',
    'age_days',
  ])
    assert.ok(
      !new RegExp(`\\b${column}\\s+(numeric|integer|boolean|text|date)`, 'i').test(sqlOnly),
      `the schema stores ${column}, which must be calculated`,
    );
  // Nothing in this migration can refuse an order for credit or for paperwork: a hold is
  // recorded on the order, never enforced by a constraint.
  assert.doesNotMatch(sqlOnly, /CHECK\s*\([^)]*credit_limit[^)]*total/i);
  assert.doesNotMatch(sqlOnly, /CHECK\s*\([^)]*hold_reasons[^)]*=\s*'\{\}'/i);

  const controller = read('apps/api/src/reach-trade.controller.ts');
  // The rep is the signed-in login. A rep id in a request body is never read, so nobody takes
  // an order or banks a collection in somebody else's name.
  assert.match(controller, /repForUser\(db, actor\.id\)/);
  assert.doesNotMatch(controller, /body\(req, \[[^\]]*'rep_id'/);
  assert.match(controller, /You may only read your own orders/);
  assert.match(controller, /You may only cancel your own order/);
  assert.match(controller, /You may only cancel your own receipt/);
  // An order past the limit is taken and held, not refused.
  assert.match(controller, /taken and held/);
  // Both ways a bill arrives sit behind one right, so granting nobody that right means no bill
  // is ever raised here and every one arrives from an ERP. There is no setting to deploy.
  for (const required of [
    "mutate(req, 'reach.invoice'",
    "mutate(req, 'reach.order'",
    "mutate(req, 'reach.collect'",
    "mutate(req, 'reach.kyc'",
    "mutate(req, 'reach.credit'",
    "mutate(req, 'reach.setup'",
    "access(req, 'reach.read')",
  ])
    assert.ok(controller.includes(required), `the controller is missing ${required}`);
  // Releasing a hold and deciding a document are decisions, and each one carries its reason.
  assert.match(controller, /text\(raw\.reason, 'Reason', 1, 300\)/);
  // A recorded bill may never claim this module's own numbering authority.
  assert.match(controller, /INVOICE_SOURCES = \['MANUAL', 'IMPORT', 'ERP'\]/);
  // One request may ask for at most a year, and a basket is a basket.
  assert.match(controller, /MAX_SPAN_DAYS = 366/);
  assert.match(controller, /MAX_LINES = 200/);
  // Money finer than a paisa is refused rather than silently rounded.
  assert.match(controller, /cannot be finer than a paisa/);
  // Lines sent with a recorded bill have to agree with what the bill says it came to.
  assert.match(controller, /The lines come to/);

  const db = read('packages/schema/trade-db.mjs');
  // The number is read and advanced in one statement, so two people billing at the same moment
  // cannot be handed the same one.
  assert.match(
    db,
    /ON CONFLICT \(tenant_id,lower\(prefix\),fy\)\s*\n?\s*DO UPDATE SET next_no = invoice_series\.next_no \+ 1/,
  );
  assert.doesNotMatch(db, /SELECT next_no[\s\S]{0,200}UPDATE invoice_series SET next_no/);
  // The newest document is decided by a stable order, not by whichever row came back first.
  assert.match(db, /ORDER BY (d\.)?uploaded_at DESC, (d\.)?id DESC/);

  // The hold reasons the engine can give are the ones the catalogue knows about.
  const engine = read('packages/engines/trade.mjs');
  for (const reason of ['OVER_LIMIT', 'OVERDUE', 'KYC', 'APPROVAL', 'INACTIVE'])
    assert.ok(new RegExp(`${reason}:`).test(engine), `HOLD_REASONS is missing ${reason}`);
  // Rates keep four decimals so a bulk list quoting 0.3333 a piece does not lose its precision
  // on the way to a total; only the amounts a rate produces are rounded to the paisa.
  assert.match(engine, /const unitRate = \(value\) => \{[\s\S]{0,160}10000\) \/ 10000/);
  assert.match(engine, /const price = unitRate\(rate\)/);
});

test('RCH-6 freezes a policy once it governs, and stores no amount at all', () => {
  const migration = read('db/migrations/035_reach_expenses.sql');
  // A claim, a decision and a policy version are records of what happened or what somebody was
  // paid against. Nothing here may be removed by the runtime role.
  for (const [, privileges, granted] of migration.matchAll(
    /GRANT ([^;]*?) ON ([^;]*?) TO rare_app/gi,
  ))
    assert.doesNotMatch(privileges, /\bDELETE\b/i, `DELETE granted on ${granted.trim()}`);
  for (const table of [
    'expense_categories',
    'expense_policies',
    'expense_policy_rates',
    'expense_claims',
    'expense_lines',
  ])
    assert.ok(new RegExp(`'${table}'`).test(migration), `${table} is not row-level scoped`);

  // Nothing a screen works out may be stored. A column for any of these would be a second
  // version of the truth, and the first one somebody forgets to rewrite.
  const sqlOnly = migration.replace(/--.*$/gm, '');
  for (const column of ['allowed', 'approved_amount', 'computed', 'policy_amount', 'payable'])
    assert.ok(
      !new RegExp(`\\b${column}\\s+numeric`, 'i').test(sqlOnly),
      `the schema stores ${column}, which must be calculated`,
    );
  // What the rep asked for is kept; what the policy makes of it is not.
  assert.match(sqlOnly, /claimed_amount numeric/);

  // The milestone's own acceptance, in the table rather than only in the controller.
  assert.match(
    sqlOnly,
    /CHECK \(manager_by IS NULL OR finance_by IS NULL OR manager_by <> finance_by\)/,
  );
  // Finance cannot have seen a claim a manager never passed, and a refusal has to say why.
  assert.match(sqlOnly, /CHECK \(finance_by IS NULL OR manager_by IS NOT NULL\)/);
  assert.match(sqlOnly, /CHECK \(status <> 'REJECTED' OR reject_reason <> ''\)/);
  // One claim per rep per period, and two versions cannot begin on the same day.
  assert.match(migration, /CREATE UNIQUE INDEX expense_claims_period_idx/);
  assert.match(migration, /CREATE UNIQUE INDEX expense_policies_from_idx/);

  const controller = read('apps/api/src/reach-expense.controller.ts');
  // The rule the whole module rests on, enforced where today's date is visible.
  assert.match(controller, /has to start after today/);
  assert.match(controller, /POLICY_IN_FORCE/);
  assert.ok(
    (controller.match(/policyIsOpen\(policy, today\)/g) ?? []).length >= 2,
    'a started version must be refused on both the version and its rates',
  );
  // The rep is the signed-in login; a rep id in a body is never read.
  assert.match(controller, /repForUser\(db, actor\.id\)/);
  assert.doesNotMatch(controller, /body\(req, \[[^\]]*'rep_id'/);
  assert.match(controller, /You may only change your own claim/);
  assert.match(controller, /You may only read your own claims/);
  // The two desks are two rights, and one person cannot use both on one claim.
  for (const required of [
    "mutate(req, 'reach.expense'",
    "mutate(req, 'reach.setup'",
    "stage === 'MANAGER' ? 'reach.expense_approve' : 'reach.expense_finance'",
    'NOT_YOURS_TO_DECIDE',
  ])
    assert.ok(controller.includes(required), `the controller is missing ${required}`);
  // **Which desk a claim goes to next is the server's answer, never the caller's.** The route
  // works `toFinance` out from the saved setting and the priced claim; a `to_finance` the
  // browser sent would let a rep approve their own spending by asking nicely. `body()` is an
  // allow-list, so the field cannot arrive — this pins that it is never added to one.
  const decide = /@Post\('reach\/expense\/claims\/:id\/decide'\)[\s\S]*?\n  \}/.exec(controller);
  assert.ok(decide, 'the decide route should still be here');
  assert.match(decide[0], /needsFinance\(\{/, 'the threshold decides where a passed claim goes');
  assert.match(
    decide[0],
    /financeAbove: settings\.expense_finance_above/,
    'the threshold is the saved setting, not a number from the request',
  );
  assert.match(
    decide[0],
    /allowed: priced\.allowed/,
    'the threshold is read against what the policy allows, not what was claimed',
  );
  assert.doesNotMatch(
    decide[0],
    /body\(req, \[[^\]]*'to_finance'|raw\.to_finance/,
    'which desk is next must never come from the request body',
  );

  // One request may ask for at most a year, and a claim is a page of lines.
  assert.match(controller, /MAX_SPAN_DAYS = 366/);
  assert.match(controller, /MAX_LINES = 200/);
  // The payout file is served as a file and never sniffed as something a browser would run.
  assert.match(controller, /'X-Content-Type-Options', 'nosniff'/);
  // Only what finance approved is paid out.
  assert.match(controller, /status: 'APPROVED'/);

  const engine = read('packages/engines/expense.mjs');
  // A day the register settles as "not at work" earns no daily allowance. NOT_ON_ROSTER leads
  // the list: a date before the rep joined is the strongest of the five, and leaving it out let
  // a backdated line draw a full day's rate.
  assert.match(
    engine,
    /NOT_AT_WORK = \['NOT_ON_ROSTER', 'ABSENT', 'LEAVE', 'WEEK_OFF', 'HOLIDAY'\]/,
  );
  // A half day is settled by the register and is not in that list: it earns the policy's share,
  // not the whole allowance and not nothing.
  assert.doesNotMatch(engine, /NOT_AT_WORK = \[[^\]]*'HALF_DAY'/);
  assert.match(engine, /const half = basis === 'DAILY' && dayStatus === HALF_AT_WORK/);
  assert.match(engine, /result\.units = half \? units\(shareOf\(halfShare\)\) : 1/);
  // The share is clamped, so half a day can never be worth more than a whole one.
  assert.match(engine, /Math\.min\(Math\.max\(n, 0\), 1\)/);
  // A cap has a scope. A monthly one is shared by both fortnights, and the other fortnight's
  // lines are read to take up room — never written, or two claims would set the same number and
  // whichever was opened last would win.
  assert.match(engine, /const monthly = capScope\(cap\) === 'MONTH'/);
  // Read the branch itself rather than a window of characters after it: a loose window reaches
  // past the `continue` into the branch that *is* allowed to write, and then the guard is only
  // testing how long the comment is.
  const notMine = /if \(!mine\) \{([\s\S]*?)continue;/.exec(engine);
  assert.ok(notMine, "the monthly cap has no branch for another claim's lines");
  assert.doesNotMatch(notMine[1], /line\.allowed =/);
  assert.doesNotMatch(notMine[1], /line\.capped =/);
  assert.match(notMine[1], /spent = money\(spent \+ Math\.min/);
  // Anything that is not MONTH is the claim, which is what every row saved before the scope
  // existed meant. A frozen version cannot be made to change its answer.
  assert.match(engine, /cap\.scope === 'MONTH' \? 'MONTH' : 'CLAIM'/);
  // The plan's town outranks the one the rep typed, or a day at headquarters could be claimed
  // as a day in the next district.
  assert.match(engine, /const fromPlan = String\(plannedTown/);
  // Over the limit is capped, never refused.
  assert.match(engine, /reasons\.push\('CAPPED'\)/);

  const layer = read('packages/schema/expense-db.mjs');
  // The half-day share comes from the version that governed the line's own date. Read from
  // settings instead, one edit today would reprice what was approved last fortnight — which is
  // the whole reason a policy version is dated and frozen.
  assert.match(layer, /halfShare: policy\?\.da_half_share/);
  assert.doesNotMatch(layer, /halfShare: settings/);
  // Postgres hands a numeric back as a string, and the engine multiplies this by a rate.
  assert.match(layer, /da_half_share: Number\(r\.da_half_share\)/);
  // The scope travels from the rate row that governed the line's own date, and an unreadable
  // one is the claim rather than the month.
  assert.match(layer, /scope: rate\.period_cap_scope === 'MONTH' \? 'MONTH' : 'CLAIM'/);
  // A rejected claim is dead and holds none of the month's allowance.
  assert.match(layer, /cl\.status<>'REJECTED'/);
  // The month's other lines are read for one rep only, and never for the claim being priced.
  assert.match(layer, /WHERE cl\.rep_id=\$1 AND l\.claim_id<>\$2/);
  // The rates of a version are replaced as a set, and nothing is deleted doing it — the grant
  // refuses a DELETE here outright, so this is the only shape that works.
  assert.doesNotMatch(layer, /DELETE FROM expense_/);
  assert.match(layer, /ON CONFLICT \(tenant_id,policy_id,category_id,key\) DO UPDATE/);
});

test('RCH-6 depth: the window, the flags, the daily cap and the unsigned claim', () => {
  const sql = read('db/migrations/046_expense_depth.sql');
  // Where each number lives is the whole argument of this module. A number that changes an
  // amount goes on the policy version, which is frozen once it starts; a number that changes a
  // route goes in settings. Putting the daily cap in settings would let somebody move what was
  // approved last fortnight by typing in a box today.
  assert.match(sql, /ALTER TABLE expense_policy_rates ADD COLUMN day_units_cap numeric/);
  assert.doesNotMatch(sql, /reach_settings ADD COLUMN[^;]*day_units_cap/);
  for (const key of [
    'expense_auto_approve_upto',
    'expense_line_age_days',
    'expense_duplicate_check',
  ])
    assert.match(
      sql,
      new RegExp(`ALTER TABLE reach_settings ADD COLUMN ${key}`),
      `${key} is not a setting`,
    );
  // The handover's submit-within is 5 and this build shipped 15. Only the default moves: an
  // UPDATE here would shorten a live window under reps who are entitled to today's.
  assert.match(sql, /ALTER COLUMN expense_window_days SET DEFAULT 5/);
  assert.doesNotMatch(sql, /UPDATE reach_settings SET expense_window_days/);
  // Nothing new is granted and no table is made, so no new right can have slipped in.
  assert.doesNotMatch(sql, /\bGRANT\b/);
  assert.doesNotMatch(sql, /CREATE TABLE/);

  const engine = read('packages/engines/expense.mjs');
  // A flag is a flag. The amount is untouched and only a person decides what to do about it —
  // which is the difference between this build and one that quietly refuses a rep's fuel.
  const flags = /export const FLAG_REASONS = \[([\s\S]*?)\];/.exec(engine)?.[1] ?? '';
  assert.ok(flags, 'the flag reasons are not where this test can read them');
  for (const flag of ['NOT_WORKED_DAY', 'POSSIBLE_DUPLICATE'])
    assert.ok(flags.includes(flag), `${flag} is not counted as a flag`);
  // Auto-approval skips a signature, never a flag and never a missing receipt.
  const auto = /export function autoApprove\([\s\S]*?\n\}/.exec(engine)?.[0] ?? '';
  assert.ok(auto, 'autoApprove is not where this test can read it');
  assert.match(auto, /totals\.blocked[\s\S]{0,80}totals\.flagged/);
  assert.match(auto, /limit <= 0\) return false/);
  // Which of two lines on one day loses the day's allowance. It is the one entered later, and
  // it has to be read from when it was entered: ordering by id looked settled and was not,
  // because an id is a random uuid — so a line added in the evening could take the room from
  // one added in the morning and change an amount the rep had already been shown.
  const order = /const enteredFirst = \(a, b\) =>[\s\S]*?;\n/.exec(engine)?.[0] ?? '';
  assert.ok(order, 'the line order is not where this test can read it');
  assert.match(order, /created_at/);
  assert.ok(
    order.indexOf('created_at') < order.indexOf('a.id'),
    'the id decides the order before the moment the line was entered does',
  );
  // And it has to reach the engine, or the comparator silently falls back to the id again.
  assert.match(read('packages/schema/expense-db.mjs'), /AS created_at/);

  // The claim window is asked of every category, not only the daily allowance: a cab booked for
  // next Tuesday and a four-month-old hotel bill are both things a claim cannot answer for.
  // The closing brace of the whole function, not the one that ends its argument list: the
  // signature here is a destructured object, so `\n}` alone stops four lines in.
  const line = /export function lineAmount\([\s\S]*?\n\}\n/.exec(engine)?.[0] ?? '';
  assert.ok(line, 'lineAmount is not where this test can read it');
  const window = line.slice(line.indexOf('const spendDate'), line.indexOf("'TOO_OLD'"));
  assert.ok(window, 'the claim window is not where this test can read it');
  assert.match(window, /if \(today && spendDate\)/);
  assert.doesNotMatch(window, /basis === 'DAILY'/);

  // The approval is written through the same route an approver uses, with nobody against it,
  // so the claim's own history says plainly that no person signed it.
  const api = read('apps/api/src/reach-expense.controller.ts');
  const submit = /async submit\(@Req\(\) req: Request\) \{[\s\S]*?\n  \}/.exec(api)?.[0] ?? '';
  assert.ok(submit, 'the submit route is not where this test can read it');
  assert.match(submit, /autoApprove\(\{ totals: priced, upto: autoUpto \}\)/);
  assert.match(submit, /decideClaim\(db, null, \{/);
  assert.match(submit, /expense\.claim_auto_approved/);
  // The limit is read from the saved settings and never from the request: `body()` is an
  // allow-list, and a claim that carried its own approval limit would approve itself.
  assert.match(submit, /settings\.expense_auto_approve_upto/);
  assert.doesNotMatch(submit, /raw\.expense_auto_approve_upto/);
  // And the table has to let that row exist. Its old check paired the signer and the moment so
  // tightly that an approval nobody signed was a database error, which is how the first
  // automatic approval came back as a 500. The pairing is replaced, never simply dropped: a
  // name recorded at no time at all is still refused, because that is a half-written decision
  // rather than a true one.
  assert.match(sql, /DROP CONSTRAINT/);
  assert.match(sql, /\(manager_by IS NULL\) = \(manager_at IS NULL\)/);
  assert.match(
    sql,
    /ADD CONSTRAINT expense_claims_manager_decided_at\s*\n\s*CHECK \(manager_by IS NULL OR manager_at IS NOT NULL\)/,
  );
  // Finance still cannot have seen a claim the manager stage never settled — asked of the
  // moment now, so an auto-passed claim sent on to finance is not refused for having no name.
  assert.match(
    sql,
    /ADD CONSTRAINT expense_claims_finance_after_manager\s*\n\s*CHECK \(finance_by IS NULL OR manager_at IS NOT NULL\)/,
  );
  // A dropped constraint this migration cannot find is an error, not a skip: a half-applied
  // migration would leave a table that refuses the rule the code above it now relies on.
  assert.equal((sql.match(/RAISE EXCEPTION/g) ?? []).length, 3);

  // AR-CUS1, and the setting that had a column, a default, a validator and a field on the
  // settings screen with nothing in the build reading it.
  const overviewDb = read('packages/schema/reach-overview-db.mjs');
  assert.match(overviewDb, /settings\.kyc_reminder_days/);
  assert.match(overviewDb, /AS "KYC_BLOCKING_ORDERS"/);
  assert.match(overviewDb, /AS "CLAIM_NOT_SENT"/);
  const blocked =
    /\(SELECT count\(\*\)::int FROM trade_customers c[\s\S]*?AS "KYC_BLOCKING_ORDERS"/.exec(
      overviewDb,
    )?.[0] ?? '';
  assert.ok(blocked, 'the blocked-shop count is not where this test can read it');
  // Only a type that actually needs papers to order, only a document the type requires, and
  // only where nothing is verified. Drop any one and this becomes a number nobody can clear.
  assert.match(blocked, /t\.kyc_before_order/);
  assert.match(blocked, /r\.requirement='R'/);
  assert.match(blocked, /d\.status='VERIFIED'/);
  assert.match(blocked, /\$5 \|\| ' days'/);
  // An empty draft is the shell the screen opens, not a claim anybody is out of pocket for.
  const unsent =
    /\(SELECT count\(\*\)::int FROM expense_claims c[\s\S]*?AS "CLAIM_NOT_SENT"/.exec(
      overviewDb,
    )?.[0] ?? '';
  assert.match(unsent, /EXISTS \(SELECT 1 FROM expense_lines l/);
  assert.match(unsent, /c\.period_to < \$1::date/);
});

test('RCH-7 counts what is there and has no way to change any of it', () => {
  const layer = read('packages/schema/reach-overview-db.mjs');
  // The milestone's own acceptance, made structural: this file cannot write. If it cannot write,
  // a proposal cannot act, and a tile cannot be a stored number that has drifted.
  for (const write of ['INSERT INTO', 'UPDATE ', 'DELETE FROM', 'TRUNCATE'])
    assert.ok(!layer.includes(write), `the overview reader contains a ${write.trim()}`);

  const controller = read('apps/api/src/reach-overview.controller.ts');
  // `mutate` is the only way this codebase writes behind a permission, so its absence is the
  // plainest statement that nothing here changes anything.
  assert.ok(!controller.includes('mutate('), 'the overview controller writes');
  assert.doesNotMatch(controller, /@(Post|Put|Patch|Delete)\(/);
  // Reading the module needs the right to read it; its audit trail needs the audit right.
  assert.match(controller, /access\(req, 'reach\.read'\)/);
  assert.match(controller, /access\(req, 'audit\.read'\)/);
  // One request may ask for at most a year of trail, and a page of it at a time.
  assert.match(controller, /MAX_SPAN_DAYS = 366/);
  assert.match(controller, /MAX_AUDIT_ROWS = 200/);

  const engine = read('packages/engines/reach-overview.mjs');
  // A proposal pointing at a screen somebody cannot open is noise, so every one names the right
  // it needs and the overview filters on it.
  assert.match(engine, /PROPOSAL_RIGHTS/);
  assert.match(engine, /if \(permissions && needs && !permissions\.includes\(needs\)\) continue/);
  // Nothing counted is nothing proposed: the system says nothing rather than reassuring anybody.
  assert.match(engine, /if \(!count\) continue/);
  // The queue total is the sum of the rows beneath it, which is the acceptance in one line.
  assert.match(engine, /total: waiting\.reduce/);
  // Going live is read from the data, never from somebody having ticked a box.
  assert.doesNotMatch(engine, /acknowledged|dismissed|marked_done/i);
});

test('RCH-8 lets a phone in on its own token, and never twice on the same work', () => {
  const auth = read('apps/api/src/device-auth.ts');
  // A device token is its own client. Without this, a browser's token would be a permanent
  // field login and "sign every phone out" would be impossible.
  assert.match(auth, /DEVICE_CLIENT_ID = 'rare-os-mobile'/);
  assert.match(auth, /audience: DEVICE_CLIENT_ID/);
  assert.match(auth, /algorithms: \['RS256'\]/);
  assert.match(auth, /issuer: authUrl \+ realm/);
  // `azp` as well as the audience, so a token merely listing this client cannot be spent here.
  assert.match(auth, /p\.azp !== DEVICE_CLIENT_ID/);
  // The same revocation record a browser session checks. A long-lived field login without this
  // would be a door with no lock.
  assert.match(auth, /rare:revoked:sid:/);
  assert.match(auth, /rare:revoked:subject:/);
  // A second factor cannot be asked for mid-request, so an account that needs one is refused
  // rather than quietly let past it.
  assert.match(auth, /requiresMfa\(subject\)/);
  assert.match(auth, /MFA_NOT_SUPPORTED_ON_DEVICE/);
  // One login, one company: a phone has no company picker, so two memberships is a refusal and
  // never a guess about whose books the day belongs in.
  assert.match(auth, /memberships\.length !== 1/);

  // A phone is never a platform administrator.
  const core = read('apps/api/src/core.ts');
  assert.match(core, /platformCompanyVersion: undefined as number \| undefined/);

  // CSRF is skipped for bearer requests and for nothing else.
  const api = read('apps/api/src/main.ts');
  assert.match(api, /if \(isDeviceRequest\(req\)\) return next\(\);/);
  // The one unauthenticated route the app needs says where to sign in and nothing more.
  assert.doesNotMatch(api, /mobileConfig[\s\S]{0,200}(clientSecret|OIDC_CLIENT_SECRET)/);

  // Exactly once, where a repeat would otherwise become a second record.
  const migration = read('db/migrations/036_reach_sync.sql');
  for (const table of ['trade_orders', 'trade_receipts', 'stored_files'])
    assert.match(
      migration,
      new RegExp(
        `CREATE UNIQUE INDEX ${table}_client_ref_idx[\\s\\S]{0,120}WHERE client_ref <> ''`,
      ),
      `${table} may hold two rows for one device reference`,
    );
  // A heartbeat is contact, not content. Read the table definition itself, not the comments
  // around it, and check that nothing from a rep's actual work can be written to it.
  const deviceTable = /CREATE TABLE device_syncs \(([\s\S]*?)\n\);/.exec(migration);
  assert.ok(deviceTable, 'device_syncs is not defined where it was expected');
  assert.doesNotMatch(deviceTable[1], /amount|payload|report|lines|latitude|longitude|photo/i);
  assert.match(migration, /GRANT SELECT, INSERT, UPDATE ON device_syncs TO rare_app/);
  assert.doesNotMatch(migration, /GRANT[^;]*DELETE[^;]*device_syncs/);

  // The engine sends a reference only where the route reads one. The write routes refuse unknown
  // fields, so getting this wrong would block a rep's whole morning behind a 400.
  const engine = read('packages/engines/sync-queue.mjs');
  assert.match(
    engine,
    /payload: spec\.ref \? \{ \.\.\.payload, client_ref: clientRef \} : \{ \.\.\.payload \}/,
  );
  // A refusal the server understood is never retried; an unknown outcome always is.
  assert.match(engine, /status >= 400 && status < 500 && status !== 408 && status !== 429/);
  // Nothing is ever dropped: every item ends in one of three named states.
  assert.match(engine, /OUTBOX_STATES = \['QUEUED', 'SENT', 'BLOCKED'\]/);
  // An unresolved local id is named, never sent.
  assert.match(engine, /missing\.push\(value\)/);

  // ---- The field app is an installed app, so none of it is served or shipped here ----

  // The desk app keeps "not even our own page may ask" for a camera or a location. When the
  // field app was a page in this origin that had to be widened for one path; now that it is an
  // installed app it does not, and the strict policy stands alone again.
  const nginx = read('infra/docker/nginx.conf');
  assert.match(
    nginx,
    /add_header Permissions-Policy "camera=\(\), microphone=\(\), geolocation=\(\)" always;/,
  );
  assert.doesNotMatch(nginx, /camera=\(self\)|geolocation=\(self\)/);
  // Nothing of the field app is served from this origin any more, so there is no service worker
  // to go stale and no second single-page app to keep headers in step with.
  assert.doesNotMatch(nginx, /location \/mobile\//);
  assert.doesNotMatch(nginx, /sw\.js/);

  // Nor does any of it reach the containers. This is the whole reason the app is not an npm
  // workspace: Expo's bundler and command line are build tooling, and calling them production
  // dependencies of the API image would have been a lie that the dependency gate then had to be
  // bent around.
  const dockerfile = read('infra/docker/Dockerfile');
  assert.doesNotMatch(dockerfile, /apps\/mobile/);

  const root = JSON.parse(read('package.json'));
  assert.ok(
    !root.workspaces.includes('apps/*') && !root.workspaces.includes('apps/mobile'),
    'the field app is back inside the npm workspaces, which puts Expo in the container tree',
  );
  const rootLock = read('package-lock.json');
  assert.doesNotMatch(rootLock, /node_modules\/(expo|react-native)[/"]/);

  // Leaving the workspace must not mean leaving the gate. The field app has its own lockfile and
  // the gate audits it on its own terms; a missing lockfile is a failure there, never a pass,
  // because an unaudited tree must never read as a clean one.
  const audit = read('scripts/audit.mjs');
  assert.match(audit, /const FIELD_APP = 'apps\/mobile'/);
  assert.match(audit, /existsSync\(`\$\{FIELD_APP\}\/package-lock\.json`\)/);
  assert.match(audit, /ACCEPTED_FIELD_APP/);
  assert.ok(
    read('apps/mobile/package-lock.json').length > 0,
    'the field app has no lockfile, so its dependencies are not audited',
  );
  // Nothing in the production half can ever be excused, in either tree.
  const productionHalf = audit.slice(
    audit.indexOf('// ---------- What ships ----------'),
    audit.indexOf('// ---------- Everything, build toolchain included ----------'),
  );
  assert.doesNotMatch(productionHalf, /ACCEPTED/);

  // ---- The phone's own secrets ----

  const clientAuth = read('apps/mobile/src/auth.ts');
  // RCH-10: the sign-in is inside the app, by the company's decision, so this client uses the
  // direct grant and not Authorization Code with PKCE. The browser path is not merely unused —
  // the standard flow is turned off on the client, so there is exactly one way in.
  assert.match(clientAuth, /grant_type: 'password'/);
  assert.match(clientAuth, /offline_access/);
  const seed = read('scripts/seed.mjs');
  assert.match(seed, /directAccessGrantsEnabled: true/);
  assert.match(seed, /standardFlowEnabled: false/);
  assert.match(seed, /redirectUris: \[\]/);
  // **The one rule that makes collecting a password here defensible: it is never stored.** The
  // password is a parameter of `signIn` and reaches one request body. Nothing writes it, so no
  // keystore key, no database column and no log line can ever hold it.
  const authCode = code('apps/mobile/src/auth.ts');
  assert.doesNotMatch(authCode, /setItemAsync\([^)]*password/i);
  assert.doesNotMatch(authCode, /PASSWORD_KEY|rare\.password|storePassword/i);
  const signInScreen = code('apps/mobile/app/sign-in.tsx');
  assert.doesNotMatch(signInScreen, /SecureStore|AsyncStorage|setItemAsync/);
  // The refresh token lives in the operating system's keystore, which is the one real security
  // improvement that came with leaving the browser: in the page version it had to sit in
  // IndexedDB, where any script in the page could read it.
  assert.match(clientAuth, /expo-secure-store/);
  assert.match(clientAuth, /SecureStore\.setItemAsync\(REFRESH_KEY/);
  // Signing out reaches the server, so the token is dead and not merely forgotten.
  assert.match(clientAuth, /token_type_hint: 'refresh_token'/);
  // And it must not be able to throw away work the rep has not sent. Checked at the import lines
  // rather than in prose — a regex over the whole file matches the comment that explains the
  // rule, which is how this assertion was wrong the first time it was written. The module's own
  // imports are the real guarantee: it cannot reach the outbox, so it cannot clear it by
  // accident or by a later edit.
  const authImports = [...clientAuth.matchAll(/^import .*? from '([^']+)';$/gm)].map((m) => m[1]);
  assert.deepEqual(
    authImports.filter((from) => from.startsWith('.')),
    ['./config'],
    'the field app auth module can now reach something other than its own configuration',
  );

  // The database holds the day and the outbox. It must never hold a token: a database file is
  // not a keystore, and WAL copies would outlive a sign-out.
  const store = code('apps/mobile/src/db.ts');
  assert.doesNotMatch(store, /refresh|access_token|accessToken|bearer/i);
  // Losing a row here loses a real order, so a pass is written in one transaction.
  assert.match(store, /withExclusiveTransactionAsync/);

  // CI has to install the field app's tree by its own line, because the root `npm ci` does not
  // reach a package that is not a workspace. Without it the typecheck cannot resolve
  // `expo/tsconfig.base` and every file fails with "Cannot use JSX" — which is exactly what
  // happened on the first push, where a local run was green because the tree was already
  // installed on the machine. A green run on a developer's machine means nothing about CI
  // unless both install it.
  const workflow = read('.github/workflows/ci.yml');
  assert.match(
    workflow,
    /npm --prefix apps\/mobile ci/,
    'CI does not install the field app, so its typecheck cannot read its own tsconfig',
  );
  // And the scanner must skip its node_modules the way it skips the root's, or it reads 500
  // installed packages instead of the lockfile that describes them.
  assert.match(workflow, /--skip-dirs \/workspace\/apps\/mobile\/node_modules/);
  // The regression's first step runs against the real working tree, not the frozen copy, so it
  // needs that tree to exist and says so in one sentence rather than a hundred.
  const regression = read('scripts/regression.mjs');
  assert.match(regression, /npm run mobile:install/);

  // The app talks to one server, named at build time, and never carries a client secret.
  const config = code('apps/mobile/src/config.ts');
  assert.doesNotMatch(config, /secret|password|client_secret/i);
});

test('RCH-9 separates collecting from deciding, and stores no verdict about a shelf', async () => {
  const permissions = read('packages/schema/permissions.mjs');
  const { requiredPermissions } = await import('../packages/schema/permissions.mjs');

  // The three acts exist, and each is grantable.
  for (const code of ['reach.stock', 'reach.kyc_collect', 'reach.tag'])
    assert.match(permissions, new RegExp(`'${code.replace('.', '\\.')}'`), code);

  // **The whole point of the split.** Collecting a document is not deciding one, and tagging a
  // shop is not editing every field master. If either of these is ever reversed, a rep ends up
  // approving their own KYC upload or holding the master-data edit.
  const trade = read('apps/api/src/reach-trade.controller.ts');
  assert.match(trade, /mutate\(req, 'reach\.kyc_collect'/);
  assert.match(trade, /mutate\(req, 'reach\.kyc',[\s\S]{0,400}?decide/);
  const customers = read('apps/api/src/reach-customers.controller.ts');
  assert.match(customers, /mutate\(req, 'reach\.tag'/);

  // Deciding depends on collecting, which is what makes the move take nothing away from anyone
  // who could already upload or tag.
  assert.match(permissions, /'reach\.kyc': \['reach\.read', 'reach\.kyc_collect'\]/);
  assert.match(permissions, /'reach\.manage': \['reach\.read', 'reach\.tag'\]/);
  // The three new rights stand alone: a rep who audits a shelf is not thereby given every other
  // rep's round. Read from the module, not with a regex over the file — the same key appears in
  // `permissionScreens`, and a pattern over the whole source matches that instead.
  for (const code of ['reach.stock', 'reach.kyc_collect', 'reach.tag'])
    assert.equal(requiredPermissions[code], undefined, `${code} must not require anything`);

  // Nothing about a shelf is stored as a judgement. A `gap`, `range_gap` or `out_of_stock`
  // column would be a verdict written down, and it would outlive the price list that made it
  // true — the rule this whole system is built on.
  const migration = read('db/migrations/037_reach_stock.sql');
  assert.doesNotMatch(ddl('db/migrations/037_reach_stock.sql'), /gap|out_of_stock|range/i);
  // Written once, read afterwards. The application may not rewrite an audit.
  assert.match(migration, /GRANT SELECT, INSERT ON stock_checks TO rare_app;/);
  assert.match(migration, /GRANT SELECT, INSERT ON stock_check_items TO rare_app;/);
  assert.doesNotMatch(migration, /GRANT[^;]*UPDATE[^;]*stock_check/);
  assert.doesNotMatch(migration, /GRANT[^;]*DELETE[^;]*stock_check/);
  // Row-level security, like every other tenant table.
  for (const table of ['stock_checks', 'stock_check_items'])
    assert.match(migration, new RegExp(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`), table);

  // Exactly-once for all three, by a reference the device minted, with the partial index that
  // lets every web-written row keep an empty one.
  for (const table of ['stock_checks', 'kyc_documents', 'customer_geo_log'])
    assert.match(
      migration,
      new RegExp(`${table}\\(tenant_id, client_ref\\)\\s*\\n?\\s*WHERE client_ref <> ''`),
      `${table} needs a partial unique index on its reference`,
    );

  // The shelf sheet the phone downloads carries no price. Holding `reach.stock` must never
  // disclose what a shop pays, which is a different right.
  const device = read('apps/api/src/reach-device.controller.ts');
  assert.match(device, /may\('reach\.stock'\)/);
  const shelfBlock = /const shelf = may\('reach\.stock'\)[\s\S]*?: \[\];/.exec(device);
  assert.ok(shelfBlock, 'the shelf sheet should be built behind reach.stock');
  assert.doesNotMatch(shelfBlock[0], /rate|gst/i);
});

test('RCH-11 records a skipped shop as a fact, judges it nowhere, and adds no new right', async () => {
  const { SKIP_REASONS } = await import('../packages/engines/visit.mjs');
  const migration = read('db/migrations/038_reach_skips.sql');
  const sql = ddl('db/migrations/038_reach_skips.sql');

  // The six reasons the engine offers are exactly the six the column accepts. If these ever
  // drift, a rep is offered a choice the database refuses, and the refusal arrives as a blocked
  // item at the end of the day.
  const accepted = /reason text NOT NULL CHECK \(reason IN\s*\(([^)]*)\)\)/.exec(sql);
  assert.ok(accepted, 'the reason column should constrain itself to a fixed set');
  const inColumn = [...accepted[1].matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]);
  assert.deepEqual(
    inColumn.slice().sort(),
    SKIP_REASONS.slice().sort(),
    'the skip reasons in the engine and in the column must be the same set',
  );

  // A skip is a record, not a decision. A status, an approval or a supersession column would
  // make it one, and then a rep's statement about a closed shop would be something a manager
  // edits rather than something a manager reads.
  assert.doesNotMatch(sql, /\bstatus\b/i, 'a skip has no status');
  assert.doesNotMatch(sql, /approved|rejected|decision|superseded/i, 'a skip is not decided');

  // Written once, read afterwards, exactly like a visit. Nothing may rewrite what a rep said.
  assert.match(migration, /GRANT SELECT, INSERT ON visit_skips TO rare_app;/);
  assert.doesNotMatch(sql, /GRANT[^;]*UPDATE[^;]*visit_skips/);
  assert.doesNotMatch(sql, /GRANT[^;]*DELETE[^;]*visit_skips/);
  assert.match(migration, /ALTER TABLE visit_skips FORCE ROW LEVEL SECURITY/);

  // Exactly-once, by the reference the device minted, with the partial index that leaves every
  // row written from the desk with an empty one.
  assert.match(
    migration,
    /visit_skips\(tenant_id, client_ref\)\s*\n?\s*WHERE client_ref <> ''/,
    'a skip needs a partial unique index on its reference',
  );

  // **No new right.** Saying a shop was shut is part of recording the round. A right of its own
  // would be one more thing to grant by hand on a live system before a rep could do a job they
  // were already allowed to do, and the last three milestones each shipped with that debt.
  assert.doesNotMatch(sql, /INSERT INTO permissions/i, '038 must introduce no permission');

  const visits = read('apps/api/src/reach-visit.controller.ts');
  const skipRoute = /@Post\('reach\/visits\/skip'\)[\s\S]*?\n  \}/.exec(visits);
  assert.ok(skipRoute, 'the skip route should live with the rest of the visit routes');
  const route = skipRoute[0];

  // The rep is the signed-in login, never a field in the body, so nobody records a skip in
  // somebody else's name. The same rule as a check-in.
  assert.match(route, /mutate\(req, 'reach\.visit'/);
  assert.doesNotMatch(route, /'rep_id'/, 'the skip route must not read a rep id from the body');

  // A skip is never refused for being far from the shop, for the same reason a check-in is not:
  // the distance is evidence, and refusing the record loses the only account of the day there
  // is. The route measures and stores it; it must not fail on it.
  assert.doesNotMatch(
    route,
    /out_of_fence[\s\S]{0,120}?fail\(/,
    'being out of the fence must never refuse a skip',
  );
  // Measured where a check-in measures it — in the database layer, by the shared engine — so a
  // skip and a visit can never disagree about the distance between the same two points.
  const skipWrite = /export async function skipStop\([\s\S]*?\n\}/.exec(
    read('packages/schema/visit-db.mjs'),
  );
  assert.ok(skipWrite, 'a skip should be written by its own function in the visit layer');
  assert.match(
    skipWrite[0],
    /fenceVerdict\(\{ customer, at, radius: customer\.checkin_radius_m \}\)/,
  );
  // The only refusal in the whole route: a shop already called on today, because that is the one
  // case where the two records would contradict each other.
  const refusals = [...route.matchAll(/fail\(\s*\d+,\s*'([A-Z_]+)'/g)].map((m) => m[1]);
  assert.deepEqual(
    refusals.sort(),
    ['ALREADY_VISITED', 'RECORD_NOT_FOUND'],
    `a skip should refuse only an unknown shop and one already visited, not ${refusals.join(', ')}`,
  );

  // A rep reads their own round. Reading anybody else's needs reach.read, which is the rule the
  // visit routes already follow and the one an outlet history must not quietly break.
  // RCH-11. The demo shops carry a number so the outlet screen's Call button can be shown, and
  // **none of them can be dialled.** Demo data is loaded onto live systems; a rep tapping Call
  // on a plausible number would ring a real stranger. An Indian mobile number begins with 6, 7,
  // 8 or 9, so a subscriber number of zeroes is one nobody can be allocated.
  const seeder = read('scripts/demo-reach.mjs');
  const shops = /const SHOPS = \[([\s\S]*?)\];/.exec(seeder);
  assert.ok(shops, 'the demo shops should be a list this test can read');
  const numbers = [...shops[1].matchAll(/'(\+[0-9 ]+)'/g)].map((m) => m[1]);
  assert.equal(numbers.length, 6, 'every demo shop needs a number, or Call cannot be shown');
  for (const number of numbers) {
    const dialled = number.replace(/[^0-9+]/g, '');
    assert.match(number, /^\+91 /, `${number} should be written as an Indian number`);
    assert.doesNotMatch(
      dialled,
      /^\+91[6-9]/,
      `${number} is in India's real mobile range — a rep tapping Call would ring a stranger`,
    );
  }

  const history = /@Get\('reach\/device\/customer\/:customerId\/history'\)[\s\S]*?\n  \}/.exec(
    read('apps/api/src/reach-device.controller.ts'),
  );
  assert.ok(history, "a shop's history should be served from the device controller");
  assert.match(history[0], /access\(req, 'reach\.visit'\)/);
  assert.match(history[0], /repForUser|this\.me\(/, 'a history is read as the signed-in rep');
});

test('production gateways and images retain baseline VAPT hardening', () => {
  const nginx = read('infra/docker/nginx.conf');
  for (const required of [
    'server_tokens off',
    'X-Content-Type-Options nosniff',
    'X-Frame-Options DENY',
    'Permissions-Policy',
    "object-src 'none'",
    "frame-ancestors 'none'",
  ])
    assert.ok(nginx.includes(required), `nginx is missing ${required}`);

  const caddy = read('infra/docker/Caddyfile');
  for (const required of [
    '-Server',
    'Strict-Transport-Security',
    'X-Content-Type-Options nosniff',
    'X-Frame-Options DENY',
    '@management path /admin /admin/* /metrics /metrics/* /health /health*',
  ])
    assert.ok(caddy.includes(required), `Caddy is missing ${required}`);

  const appImage = read('infra/docker/Dockerfile');
  assert.match(
    appImage,
    /FROM node:24-alpine3\.23 AS runtime[\s\S]*?apk upgrade --no-cache[\s\S]*?USER node[\s\S]*?HEALTHCHECK/,
  );
  assert.match(
    appImage,
    /FROM alpine:3\.23 AS web[\s\S]*?apk upgrade --no-cache[\s\S]*?USER nginx[\s\S]*?HEALTHCHECK/,
  );
  const postgresImage = read('infra/docker/Postgres.Dockerfile');
  assert.match(
    postgresImage,
    /FROM postgres:16-alpine3\.23[\s\S]*apk upgrade --no-cache[\s\S]*rm -f \/usr\/local\/bin\/gosu[\s\S]*USER postgres/,
  );
  const caddyImage = read('infra/docker/Caddy.Dockerfile');
  assert.match(
    caddyImage,
    /FROM caddy:2\.11\.4-alpine[\s\S]*apk upgrade --no-cache[\s\S]*USER caddy/,
  );

  const identityImage = read('infra/keycloak/Dockerfile');
  assert.match(identityImage, /netty-handler-4\.1\.137\.Final\.jar/);
  assert.match(identityImage, /sha256sum -c/);
  assert.match(identityImage, /USER 1000[\s\S]*HEALTHCHECK/);

  const compose = read('compose.yaml');
  assert.doesNotMatch(compose, /privileged:\s*true|network_mode:\s*host|docker\.sock/);
  assert.ok((compose.match(/no-new-privileges:true/g) || []).length >= 1);
  for (const port of compose.matchAll(/ports:\s*\[([^\]]+)\]/g))
    assert.match(port[1], /127\.0\.0\.1:/, `non-loopback base port: ${port[0]}`);
  const production = read('compose.hostinger.yaml');
  assert.match(production, /caddy:[\s\S]*ports: \['80:8080', '443:8443'\]/);
  assert.doesNotMatch(
    production,
    /(?:db|redis|keycloak|api|web):[\s\S]{0,160}ports:\s*\['(?:0\.0\.0\.0:)?(?:5432|6379|8080|4000|80):/,
  );

  const imageScan = read('scripts/security-scan-containers.sh');
  assert.match(imageScan, /ghcr\.io\/aquasecurity\/trivy:0\.74\.0/);
  assert.match(imageScan, /--severity HIGH,CRITICAL/);
  assert.match(imageScan, /--exit-code 1/);
  assert.match(imageScan, /rare-os-api:latest rare-os-web:latest rare-os-ops:latest/);
  assert.match(imageScan, /--platform/);
  assert.match(imageScan, /rare-os-postgres:latest rare-os-keycloak:latest rare-os-caddy:latest/);
});

test('API bootstrap keeps bounded parsing, secure sessions, CSRF and strict token validation', () => {
  const api = read('apps/api/src/main.ts');
  for (const required of [
    "status === 413 ? 'PAYLOAD_TOO_LARGE'",
    'bodyParser: false',
    "json({ limit: '64kb' })",
    "urlencoded({ extended: false, limit: '64kb' })",
    'app.use(helmet())',
    "sameSite: 'lax'",
    'req.headers.origin !== appUrl',
    "req.headers['x-csrf-token'] !== req.session.csrf",
    "algorithms: ['RS256']",
    'issuer: authUrl + realm',
    "audience: 'rare-os-web'",
  ])
    assert.ok(api.includes(required), `API bootstrap is missing ${required}`);
  assert.doesNotMatch(api, /console\.error\([^)]*(?:password|token|secret)/i);
});

test('the collections register adds no right, and shows a rep nobody else’s money', () => {
  const trade = read('apps/api/src/reach-trade.controller.ts');

  // **No new right.** Reading back what you banked is part of banking it. A right of its own
  // would be one more thing to grant by hand on a live system, and there are sixteen waiting
  // already.
  const perms = read('packages/schema/permissions.mjs');
  assert.doesNotMatch(perms, /reach\.collect_read|reach\.collections/, 'no new collections right');

  const list = /@Get\('reach\/trade\/receipts'\)[\s\S]*?\n  \}/.exec(trade);
  assert.ok(list, 'the collections list should live with the rest of the trade routes');
  const csv = /@Get\('reach\/trade\/collections\.csv'\)[\s\S]*?\n  \}/.exec(trade);
  assert.ok(csv, 'the collections file should live beside the list it is built from');

  // A register is read by two jobs: the rep who banked the money looks back over their own, and
  // the back office reads everybody's to reconcile. Those are different rights, so both routes
  // name both. Gated on `reach.collect` alone, the screen was invisible to Finance and to a
  // Field manager — the only people it was built for.
  for (const [name, route] of [
    ['list', list[0]],
    ['file', csv[0]],
  ])
    assert.match(
      route,
      /access\(req, 'reach\.collect\|reach\.read'\)/,
      `the ${name} must be readable by whoever banks a collection and whoever reads the module`,
    );

  // **Reading is what widened, not recording.** Banking money stays on `reach.collect` alone,
  // and `reach.read` must never buy its way into a write. This is the assertion that matters:
  // the one above is a convenience, this one is the boundary.
  const record = /@Post\('reach\/trade\/customer\/:id\/receipt'\)[\s\S]*?\n  \}/.exec(trade);
  assert.ok(record, 'recording a collection should still have its own route');
  assert.match(record[0], /mutate\(req, 'reach\.collect'/, 'recording stays on reach.collect');
  assert.doesNotMatch(
    record[0],
    /reach\.collect\|/,
    'reading a register must never widen the right to record one',
  );

  // The gate reads an alternative itself rather than each caller doing it by hand, and nothing
  // is left comparing a whole `a|b` string against one code — which would silently refuse both.
  const core = read('apps/api/src/core.ts');
  assert.match(core, /const anyOf = \(permission\) =>|anyOf = \(permission: string\)/);
  assert.doesNotMatch(
    core,
    /permissions\.includes\(permission\)/,
    'the gate must compare each alternative, not the whole string',
  );

  // Both read the same rule about whose money they may see, and the rule itself refuses a rep
  // who names somebody else rather than quietly answering with their own.
  for (const [name, route] of [
    ['list', list[0]],
    ['csv', csv[0]],
  ])
    assert.match(route, /readableRep\(db, actor, wanted, '/, `the ${name} must narrow by rep`);
  const narrow = /async function readableRep\([\s\S]*?\n\}/.exec(trade);
  assert.ok(narrow, 'the narrowing rule should be written once');
  assert.match(narrow[0], /actor\.permissions\.includes\('reach\.read'\)/);
  assert.match(narrow[0], /wanted !== own\?\.id\) fail\(403/, 'asking for another rep is refused');

  // The file is the whole span or none of it. A quietly shortened CSV reconciled against a bank
  // statement is a wrong answer that looks like a right one.
  assert.match(csv[0], /limit: MAX_CSV_ROWS/, 'the file must not take the default page size');
  assert.match(csv[0], /total > MAX_CSV_ROWS[\s\S]{0,160}?fail\(/, 'too many rows must refuse');

  // The totals come from the database grouping the whole span, not from the rows on the page,
  // and the two rules that make them (cancelled counts for nothing, every mode is named) live
  // in the engine so the screen and the file cannot each have their own arithmetic.
  const listFn = /export async function listReceipts\([\s\S]*?\n\}/.exec(
    read('packages/schema/trade-db.mjs'),
  );
  assert.ok(listFn, 'collections should be listed by their own function in the trade layer');
  assert.match(listFn[0], /GROUP BY r\.status, r\.mode/, 'totals are grouped over the span');
  assert.match(listFn[0], /collectionSummary\(groups\)/, 'and shaped by the engine, not by SQL');
});

test('AV-13.0 a section belongs to one plant, and a posting cannot outlive its plant access', () => {
  const sql = read('db/migrations/047_shopfloor_sections.sql');

  // A section groups resources, not operation codes. An operation code in this build belongs to a
  // routing, so grouping by it would move a lane into another section the moment somebody edits a
  // routing; the operator standing at that lane would lose it from their list.
  assert.match(sql, /ALTER TABLE resources\s+ADD COLUMN section_id uuid/);
  assert.doesNotMatch(
    sql,
    /CREATE TABLE plant_section_operations/,
    'sections must not be keyed by operation code',
  );

  // The foreign key carries site_id, so plant A's resource cannot borrow plant B's section. A key
  // on (tenant_id, section_id) alone would let it, and nothing on screen would say so.
  assert.match(
    sql,
    /ADD FOREIGN KEY \(tenant_id, site_id, section_id\) REFERENCES plant_sections\(tenant_id, site_id, id\)/,
  );
  assert.match(sql, /UNIQUE \(tenant_id, site_id, id\)/, 'that key needs this unique index');

  // Inventing a machine table here would let the floor and the schedule disagree about how many
  // lanes a resource has. A machine stays (resource, machine number), as the scheduler names it.
  assert.doesNotMatch(sql, /CREATE TABLE (machines|lanes)\b/);

  // A posting depends on plant access: take the access away and the posting goes with it, rather
  // than leaving somebody posted to a section of a plant they can no longer open.
  assert.match(
    sql,
    /FOREIGN KEY \(tenant_id, user_id, site_id\) REFERENCES user_sites\(tenant_id, user_id, site_id\) ON DELETE CASCADE/,
  );
  // One person, one section, per plant: the operator view has no meaning for two sections at once.
  assert.match(sql, /PRIMARY KEY \(tenant_id, user_id, site_id\)/);

  // Route position is not unique: a plant that cannot renumber cannot insert a section between two.
  assert.doesNotMatch(sql, /UNIQUE[^;]*position/);

  for (const table of ['plant_sections', 'user_sections'])
    assert.match(sql, new RegExp(`'${table}'`), `${table} must be in the RLS loop`);

  // The four floor roles are a permission set. Each code is created here so a later milestone can
  // hang its mutations off one, instead of inventing a role column the audit log cannot explain.
  for (const code of [
    'shopfloor.sections',
    'shopfloor.read',
    'shopfloor.report',
    'shopfloor.supervise',
    'shopfloor.confirm',
  ])
    assert.match(sql, new RegExp(`'${code}'`), `${code} is not created`);

  // And they are live, or the role screen cannot grant what the API already demands.
  const catalog = read('packages/schema/permissions.mjs');
  for (const code of ['shopfloor.sections', 'shopfloor.read', 'shopfloor.report'])
    assert.match(catalog, new RegExp(`'${code}',?\\n`), `${code} is missing from the catalog`);

  // Reporting without reading is a tablet showing nothing, so the floor codes require the read.
  const required = /export const requiredPermissions = \{[\s\S]*?\n\};/.exec(catalog)[0];
  for (const code of ['shopfloor.report', 'shopfloor.supervise', 'shopfloor.confirm'])
    assert.match(
      required,
      new RegExp(`'${code}': \\['shopfloor\\.read'\\]`),
      `${code} must require shopfloor.read`,
    );

  // And reading without a plant is the same empty tablet one step earlier: every floor screen
  // asks which plant first, and that list is `sites.read`. A role saved without it answered My
  // machine with "You do not have permission for this action" on LIVE, 29 December 2026.
  assert.match(
    required,
    /'shopfloor\.read': \['sites\.read'\]/,
    'shopfloor.read must require sites.read',
  );
  const plants = read('apps/api/src/plants.controller.ts');
  assert.match(
    plants,
    /@Get\('plants'\)[\s\S]{0,200}?access\(req, 'sites\.read'\)/,
    'the plant list is what shopfloor.read depends on; if it moves, the dependency must too',
  );
});

test('AV-13.0 the floor rule lives in the engine, and an empty machine list says why', () => {
  const engine = read('packages/engines/shopfloor.mjs');
  const db = read('packages/schema/shopfloor-db.mjs');
  const controller = read('apps/api/src/shopfloor.controller.ts');

  // The engine holds the rule; the database layer and the controller only read and write. A screen
  // that assembled "which lanes may I see" itself would be one place for the rule to go stale.
  assert.doesNotMatch(engine, /db\.query|await /, 'the engine must not touch the database');
  assert.match(db, /from '\.\.\/engines\/shopfloor\.mjs'/);
  assert.match(db, /floorAccess\(\{ permissions, posting, sections, resources \}\)/);
  const screen = read('apps/web/src/shopfloor.tsx');
  assert.doesNotMatch(
    screen,
    /sectionId === |lane\.sectionId/,
    'the screen must not filter lanes itself',
  );

  // Every route that checks a version has to accept the field it checks. The status route listed
  // only "active", so the whitelist refused the body with 400 before the check was reached, and
  // `version(req)` passed the request where the helper wants the number — it can only ever answer
  // "Record version is missing". Together they made Edit and Deactivate impossible to use.
  assert.doesNotMatch(controller, /version\(req\)/, 'version() takes the value, not the request');
  const routes = controller.split(/\n  @(?=Get|Post|Put|Patch|Delete)/).slice(1);
  let checked = 0;
  for (const route of routes) {
    if (!route.includes('sameVersion(')) continue;
    checked += 1;
    const whitelist = /body\(req, \[([^\]]*)\]\)/.exec(route);
    assert.ok(
      whitelist && whitelist[1].includes("'version'"),
      'a route that checks a version must accept it: ' + route.slice(0, route.indexOf('\n')),
    );
  }
  // Both of them: editing a section and switching one off.
  assert.equal(checked, 2);

  // A refusal the server files against a field is printed under that field only. Printing it
  // above the form as well put the same sentence on screen twice, the second copy behind the
  // open dialog, which is how the browser suite found it.
  assert.match(screen, /setError\(Object\.keys\(named\)\.length \? '' : e\.message\)/);

  // An operator with no posting sees no lanes. Returning the whole plant instead would be the one
  // failure nobody reports: the work would get done, by the wrong section.
  const visible = /export function visibleLanes\([\s\S]*?\n\}/.exec(engine)[0];
  assert.match(visible, /if \(!sectionId\) return \[\]/);

  // Every empty list carries its reason, because "no machines" alone leaves the operator stuck
  // with nobody to ask.
  const access = /export function floorAccess\([\s\S]*?\n\}/.exec(engine)[0];
  for (const reason of [
    /not posted to a section/,
    /no longer on this plant/,
    /No machine is assigned/,
  ])
    assert.match(access, reason);

  // Posting somebody whose role cannot report is refused with the fix named, not with "invalid".
  assert.match(db, /cannot report work\. Give their role/);
  // And switching a section off while lanes or people still point at it names them.
  assert.match(controller, /is still in use/);
  assert.match(controller, /Move them first/);
});

test('AV-13.1 an approved shift is a copy, written once, that a later calculation cannot move', () => {
  const sql = read('db/migrations/048_shift_approvals.sql');

  // The whole reason this table exists. A schedule lives with its planning run, and
  // `prunedSchedules` keeps only the LATEST publication of a plant, so once a newer calculation
  // is published the old run is protected by nothing but the retention window -- and the next
  // few calculations push it out of that too. A view would lose the operator's job mid-shift;
  // a copy cannot. The browser spec drives both steps and watches the rows disappear.
  assert.match(read('packages/schema/schedule-db.mjs'), /DISTINCT ON \(site_id\) run_id/);
  assert.match(sql, /CREATE TABLE shift_jobs/);
  assert.match(sql, /planned_start timestamptz NOT NULL/);
  assert.match(sql, /planned_finish timestamptz NOT NULL/);
  assert.match(sql, /quantity numeric\(18,4\) NOT NULL/);

  // A revision is a record of what was agreed. Nothing updates it, so an entry recorded against
  // revision 3 still points at rows that exist after revision 4 is approved.
  assert.match(sql, /GRANT SELECT, INSERT ON shift_approvals TO rare_app;/);
  assert.match(sql, /GRANT SELECT, INSERT ON shift_jobs TO rare_app;/);
  assert.doesNotMatch(
    sql,
    /GRANT[^;]*UPDATE[^;]*ON shift_(approvals|jobs)/,
    'an approved revision is never edited',
  );
  assert.doesNotMatch(
    sql,
    /GRANT[^;]*DELETE[^;]*ON shift_(approvals|jobs)/,
    'an approved revision is never deleted',
  );
  assert.match(sql, /UNIQUE \(tenant_id, site_id, revision\)/);

  // A held lot has to say why, and a released one must not carry a stale reason: both halves, or
  // the screen shows "Released" beside an expedite warning nobody cleared.
  assert.match(
    sql,
    /CHECK \(\(material_released AND gate_reason = ''\) OR \(NOT material_released AND gate_reason <> ''\)\)/,
  );

  // No section column: a job's section is read through its resource, the one answer AV-13.0 keeps,
  // so moving a machine group cannot leave the floor and the schedule disagreeing.
  // Matched on a column declaration, not on the word: the header comment explains the decision by
  // naming resources.section_id, and a looser test would fail on its own explanation.
  assert.doesNotMatch(
    sql,
    /^\s*section_id\s+uuid/m,
    'a job reads its section through its resource',
  );

  // No reporting counter. The demo's staleness check counts reporting events, and reporting
  // arrives in AV-13.3; a counter invented now would pin a shape that milestone has to choose.
  assert.doesNotMatch(sql, /entry_count|event_count|events_seen/);

  for (const table of ['shift_approvals', 'shift_jobs'])
    assert.match(sql, new RegExp(`'${table}'`), `${table} must be in the RLS loop`);
});

test('AV-13.1 the material gate reaches the operator, and the rule for it lives in the engine', () => {
  const engine = read('packages/engines/shift.mjs');
  const db = read('packages/schema/shift-db.mjs');
  const screen = read('apps/web/src/shift.tsx');

  assert.doesNotMatch(engine, /db\.query|await /, 'the engine must not touch the database');
  assert.match(db, /from '\.\.\/engines\/shift\.mjs'/);

  // A buffer being refilled is released on purpose: its components are on the floor today. An
  // order the readiness run never reached is held, because "no answer" is not "clear".
  assert.match(engine, /RELEASED = new Set\(\['clear', 'replenish'\]\)/);
  assert.match(engine, /'Planner material review required'/);

  // The gate decides what a machine is offered. A screen that filtered its own list would be a
  // second place for the rule to go stale, and the API would still hand out held lots.
  assert.match(engine, /export function laneJobs/);
  assert.match(engine, /j\.materialReleased &&/);
  assert.doesNotMatch(screen, /materialReleased|material_check/, 'the screen must not re-judge');

  // The floor works to the published plan, never to the planner's live draft.
  assert.match(db, /FROM schedule_publications/);
  assert.doesNotMatch(db, /current_run_id/, 'an approval must not read the draft calculation');

  // Approving writes the next revision; it never rewrites the one before it.
  assert.doesNotMatch(db, /UPDATE shift_(approvals|jobs)/);
  assert.match(db, /coalesce\(max\(revision\),0\) AS r/);
  // Two planners at once: the unique index decides, and the loser is told in a sentence.
  assert.match(db, /e\?\.code === '23505'/);
  assert.match(db, /Somebody else approved this plant just now/);
});

// `loaded()` is async: it throws a 404 for a missing row, so its result is a promise. Called
// without `await`, the promise is truthy, no 404 is ever raised, and the next line reads a
// property of `undefined` -- which reaches the caller as a 500 "temporarily unavailable" instead
// of "not found in your company". The habit of annotating the result `: any` is what hides it
// from the type checker, so the type checker cannot be the guard here. AV-13.1 shipped exactly
// this bug and only the browser suite found it.
test('every loaded() call is awaited', () => {
  const offenders = [];
  for (const file of sourceFiles().filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))) {
    const text = code(relative(root, file));
    for (const [line, n] of text.split('\n').map((l, i) => [l, i + 1])) {
      if (!/(?<![\w.])loaded\s*\(/.test(line)) continue;
      if (/function loaded|export .*loaded/.test(line)) continue;
      // `return loaded(...)` and `=> loaded(...)` hand the promise to a caller that awaits it,
      // so the 404 still reaches the client. The broken shapes are the ones that *use* the
      // result on the spot: `const x = loaded(...)`, or a bare call whose refusal is dropped.
      if (!/(await|return|=>)\s+loaded\s*\(/.test(line))
        offenders.push(`${relative(root, file)}:${n}`);
    }
  }
  assert.deepEqual(offenders, [], 'loaded() returns a promise; await it');
});

test('AV-13.2 a lot slip is derived paper, and its code carries only the lot ID', () => {
  const qr = code('packages/engines/qr.mjs');
  const rules = code('packages/engines/slip.mjs');
  const db = code('packages/schema/slip-db.mjs');
  const screen = code('apps/web/src/slips.tsx');
  const api = code('apps/api/src/shift.controller.ts');
  const css = read('apps/web/src/styles.css');
  const pkg = JSON.parse(read('package.json'));

  // Rules in the engine, I/O outside it.
  assert.doesNotMatch(qr, /db\.query|await |fetch\(/, 'the QR engine must be pure');
  assert.doesNotMatch(rules, /db\.query|await /, 'the slip engine must be pure');

  // The scanned value is the lot and nothing else. A code that carried a link would be a code
  // that leaves the building, and AV-13.3 matches what the scanner read against a lot ID.
  assert.match(screen, /qrMatrix\(lotId\)/);
  assert.doesNotMatch(qr, /https?:\/\/|JSON\.stringify/, 'a QR code here is a lot ID, not a link');
  assert.match(screen, /qrPath\(/, 'the screen draws the engine grid, it does not compute one');

  // Nothing is written by printing: a slip is read back out of the approved revision every
  // time, so it can never drift from the plan the floor is working to. (Reprint *records* are
  // AV-13.4, where the fact being tracked is a split lot, not a printer.)
  assert.doesNotMatch(db, /INSERT|UPDATE|DELETE/, 'printing records nothing in AV-13.2');
  const migrations = readdirSync(join(root, 'db/migrations')).filter((f) => /slip/i.test(f));
  // AV-13.4 step 3 added the one table a slip may have: a record that a lot's paper was
  // **reissued** after a re-plan. It holds no slip -- no SKU, no route, no copy of the paper --
  // because the slip itself is still derived from the revision every time it is drawn.
  assert.deepEqual(migrations, ['052_slip_reprints.sql'], 'a slip is derived; nothing stores one');
  assert.doesNotMatch(
    ddl('db/migrations/052_slip_reprints.sql'),
    /\b(sku|description|item_code|item_name|order_no|route text)\b/i,
    'a reprint record is about paper, not a copy of it',
  );

  // Reading the board is not drawing paper. A plant head holds `shopfloor.read` and must not be
  // able to hand an operator an instruction.
  assert.match(api, /plants\/:plantId\/shift-approvals\/:approvalId\/slips/);
  assert.match(api, /'shopfloor\.confirm\|shopfloor\.supervise'/);
  assert.doesNotMatch(
    code('packages/schema/permissions.mjs'),
    /shopfloor\.(slips|print)/,
    'paper needed no permission code of its own',
  );

  // The gate is judged once, in AV-13.1's engine. A screen that filtered its own list would be
  // a second place for it to go stale.
  assert.doesNotMatch(screen, /material_released|materialReleased/, 'the screen must not re-judge');

  // The sheet is an exact A4 and the slips exact A6 quarters of it, in millimetres -- a slip
  // sized in pixels is a slip whose size depends on the browser's zoom.
  assert.match(css, /@page \{\s*size: A4 portrait;\s*margin: 0;\s*\}/);
  const sheet = /\.slip-sheet \{([^}]*)\}/.exec(css);
  assert.ok(sheet, 'the printed sheet needs a rule of its own');
  assert.match(sheet[1], /width: 210mm/);
  assert.match(sheet[1], /height: 297mm/);
  assert.match(sheet[1], /grid-template-columns: 1fr 1fr/);
  assert.match(sheet[1], /grid-template-rows: 1fr 1fr/);
  assert.match(css, /@media print/);

  // Printing hides every other child of the body, so the preview has to be one of them.
  assert.match(screen, /createPortal\(/);
  assert.match(screen, /document\.body/);

  // The independent decoder proves the encoder is standard-conformant. It is a test tool and
  // must never be shipped.
  assert.ok(pkg.devDependencies?.jsqr, 'the independent QR decoder belongs in devDependencies');
  assert.ok(!pkg.dependencies?.jsqr, 'a decoder must never reach the production tree');
});

test('AV-13.3 a report is the record, and nothing on the floor keeps a second copy of it', () => {
  const rules = code('packages/engines/report.mjs');
  const db = code('packages/schema/report-db.mjs');
  const api = code('apps/api/src/report.controller.ts');
  const screen = code('apps/web/src/report.tsx');
  const sql = ddl('db/migrations/049_operation_reports.sql');
  const rights = code('packages/schema/permissions.mjs');

  // Rules in the engine, I/O outside it. Every quantity the floor reads -- what is still open,
  // what the upstream step passed down, whether an operation is finished -- is worked out here
  // and nowhere else.
  assert.doesNotMatch(rules, /db\.query|await |fetch\(/, 'the reporting engine must be pure');
  assert.match(db, /from '\.\.\/engines\/report\.mjs'/, 'the I/O layer asks the engine');

  // One fact, one record. There is no reported-quantity column to keep in step with the report
  // rows: an operation's progress is added up from them every time it is read.
  assert.doesNotMatch(sql, /ALTER TABLE shift_jobs/, 'AV-13.1 rows are frozen, not extended');
  assert.doesNotMatch(
    sql,
    /good_total|reported_quantity|completed_quantity|remaining_quantity/,
    'a tally column would be a second record of a fact the report rows already hold',
  );
  assert.doesNotMatch(
    screen,
    /reduce\(|plannedQuantity -|inputQuantity -/,
    'the screen prints the engine’s numbers; it does not add any up itself',
  );

  // A record is not revised. The session may be closed and nothing else, which is a grant and
  // not an application rule, so no route and no bug can rewrite what an operator reported.
  assert.match(sql, /GRANT UPDATE \(ended_at\) ON report_sessions/);
  assert.doesNotMatch(
    sql,
    /GRANT [^;]*UPDATE[^;()]*ON report_sessions/,
    'report_sessions takes a column-level UPDATE grant only',
  );
  assert.doesNotMatch(
    sql,
    /GRANT [^;]*(UPDATE|DELETE)[^;]*ON operation_reports/,
    'a report is appended; it is never edited or withdrawn',
  );
  assert.doesNotMatch(db, /UPDATE operation_reports|DELETE FROM/, 'reports are append-only');
  assert.match(
    db,
    /UPDATE report_sessions SET ended_at=now\(\) WHERE id=\$1 AND ended_at IS NULL/,
    'closing a run must lose the race rather than close it twice',
  );

  // One lane, one run in progress -- settled by a partial unique index, because two tablets on
  // one machine is a race and an application check would lose it.
  assert.match(
    sql,
    /CREATE UNIQUE INDEX report_sessions_one_open_per_lane_idx[\s\S]*?WHERE ended_at IS NULL/,
  );
  assert.match(db, /e\?\.code === '23505'/, 'the loser of that race is told in a sentence');

  // A rejection needs a reason, and a reason needs a rejection. The database holds both halves,
  // so a report can never arrive with a quantity and no cause.
  assert.match(sql, /CHECK \(\(reject_quantity > 0\) = \(reject_reason_id IS NOT NULL\)\)/);
  assert.match(sql, /CHECK \(good_quantity \+ reject_quantity > 0\)/);

  // Collecting a rejection is not deciding what to do about it. A remake request is a view over
  // the report rows with no status of its own: releasing a remake is a decision, and AV-13.4 is
  // where a decision about re-planning is taken.
  const migrations = readdirSync(join(root, 'db/migrations'));
  assert.ok(
    !migrations.some((file) => /remake/i.test(file)),
    'a remake request is derived; AV-13.3 adds no table for it',
  );
  assert.doesNotMatch(sql, /CREATE TABLE remake_requests|CREATE TABLE sequence_exceptions/);
  assert.match(rules, /export function remakeRequests/);
  assert.doesNotMatch(
    code('packages/engines/report.mjs'),
    /remake[\s\S]{0,400}status/i,
    'a derived list has no status to hold',
  );

  // A scan is a question. It writes nothing, so a camera that reads the same slip five times
  // leaves nothing behind, and `start` asks the same question again against the state of that
  // moment rather than trusting the answer.
  const scan = /export async function checkScan[\s\S]*?\n}/.exec(db);
  assert.ok(scan, 'the scan check needs a function of its own');
  assert.doesNotMatch(scan[0], /INSERT|UPDATE|DELETE/, 'checking a scan records nothing');
  assert.match(db, /const scan = scanResult\(/, 'start re-asks the engine, it is not told');

  // The rights that already existed are the rights used. Reporting invented no permission code,
  // and reading the floor is not reporting on it.
  assert.match(api, /'shopfloor\.report'/);
  assert.match(api, /'shopfloor\.supervise\|shopfloor\.read'/);
  assert.doesNotMatch(
    rights,
    /shopfloor\.(scan|start|finish|operate)/,
    'AV-13.3 needed no new permission code',
  );
  for (const route of ['machine-board/scan', 'machine-board/start', 'machine-board/end'])
    assert.ok(api.includes(route), `the ${route} route is missing`);

  // A reason is taken out of use, never removed. A code named in a report that has already been
  // written has to keep reading, so the table carries no soft-delete columns and the registry
  // gives the kind no delete permission -- which is also the rule the rest of this app follows:
  // removable masters belong to Reach.
  assert.doesNotMatch(sql, /deleted_at|delete_reason/, 'a reason is deactivated, not deleted');
  const reasonKind = /shopfloor_reasons: \{[\s\S]*?\n  \},/.exec(
    code('packages/schema/masters.mjs'),
  );
  assert.ok(reasonKind, 'the reason master must be in the registry');
  assert.doesNotMatch(reasonKind[0], /softDelete|deletePermission/);
  assert.match(reasonKind[0], /immutable: true/, 'what a reason is used for cannot be edited');

  // Every company gets the starting reason list, not just the ones that existed the day the
  // migration ran. A one-off INSERT over `tenants` left the next company with an empty list,
  // and an operator with an empty list cannot report a rejection at all -- which is how the
  // first regression run of this milestone failed, on a stack that migrates and then seeds.
  assert.match(sql, /CREATE TRIGGER tenants_shopfloor_reasons AFTER INSERT ON tenants/);
  assert.match(sql, /CREATE FUNCTION seed_shopfloor_reasons/);
  assert.match(sql, /SELECT seed_shopfloor_reasons\(id\) FROM tenants;/, 'and backfill the rest');
  assert.doesNotMatch(
    sql,
    /INSERT INTO shopfloor_reasons[^;]*FROM tenants/,
    'the starting list is seeded per company, never once across the companies of one day',
  );

  // An operator holds no masters right, so the machine list they pick from cannot be the
  // masters list.
  assert.match(api, /plants\/:plantId\/machines/);
  const machines = /@Get\('plants\/:plantId\/machines'\)[\s\S]*?\n  \}/.exec(api);
  assert.ok(machines, 'the machine list needs a route of its own');
  assert.doesNotMatch(machines[0], /masters\.read/, 'an operator must not need masters.read');
});

test('AV-13.4 a stopped machine stays stopped until somebody says it is back', () => {
  const rules = code('packages/engines/stop.mjs');
  const db = code('packages/schema/stop-db.mjs');
  const report = code('packages/engines/report.mjs');
  const api = code('apps/api/src/report.controller.ts');
  const sql = ddl('db/migrations/050_machine_stops.sql');
  const scheduleDb = code('packages/schema/schedule-db.mjs');

  assert.doesNotMatch(rules, /db\.query|await |fetch\(/, 'the stop engine must be pure');

  // The rule the milestone rests on. `laneStop` decides whether a lane may run, and it must not
  // so much as read the expected return: a guess that clears a machine is a guess that stops
  // anybody reporting the next breakdown.
  const lane = /export function laneStop[\s\S]*?\n}\n/.exec(rules);
  assert.ok(lane, 'laneStop must exist');
  assert.doesNotMatch(lane[0], /expected_return/, 'only a recorded return reopens a lane');
  assert.match(lane[0], /!s\.returned_at/);

  // And Start asks it first, before anything about the lot.
  const start = /export function startProblems[\s\S]*?\n}\n/.exec(report);
  assert.ok(start, 'startProblems must exist');
  assert.ok(
    start[0].indexOf('if (stop)') < start[0].indexOf('if (!job)'),
    'a stopped machine is answered before the lot is looked at',
  );

  // Minutes are the clock, not a number anybody typed or stored. The column may now be empty,
  // nothing new stores a duration, and the one query the scheduler reads derives it.
  assert.match(sql, /ALTER COLUMN minutes DROP NOT NULL/);
  assert.doesNotMatch(sql, /ADD COLUMN [a-z_]*minutes/, 'a stop stores no duration of its own');
  assert.match(
    scheduleDb,
    /coalesce\(minutes, extract\(epoch FROM \(expected_return_at - started_at\)\)/,
  );

  // One open stop per lane, settled by the database, with the whole machine group as a lane of
  // its own so "the compressor is down" and "machine 3 is down" cannot collide.
  assert.match(
    sql,
    /CREATE UNIQUE INDEX downtime_events_one_open_per_lane_idx[\s\S]*?coalesce\(machine, 0\)[\s\S]*?WHERE started_at IS NOT NULL AND returned_at IS NULL/,
  );
  assert.match(db, /e\?\.code === '23505'/);

  // Reporting a stop is the operator's; confirming it is somebody else's, and it is what asks
  // the planner to act. No new permission code for either.
  assert.match(api, /machine-board\/stop/);
  assert.match(api, /machine-board\/return/);
  assert.match(api, /'shopfloor\.supervise'/);
  assert.doesNotMatch(
    code('packages/schema/permissions.mjs'),
    /shopfloor\.(stop|breakdown|downtime)/,
    'AV-13.4 needed no permission code of its own',
  );

  // A reason comes from the master, never free text -- a stop nobody can count by cause is a
  // stop nobody fixes. The old column stays and carries the chosen reason's name.
  assert.match(sql, /ADD COLUMN reason_id uuid/);
  assert.match(sql, /REFERENCES shopfloor_reasons\(tenant_id, id\)/);
});

test('AV-13.4 a re-plan is a question and an answer, never a stored plan', () => {
  const sql = ddl('db/migrations/051_replan_requests.sql');
  const engine = code('packages/engines/replan.mjs');
  const db = code('packages/schema/replan-db.mjs');
  const api = code('apps/api/src/replan.controller.ts');
  const reportDb = code('packages/schema/report-db.mjs');

  assert.doesNotMatch(engine, /db\.query|await |fetch\(/, 'the replay must be pure');
  // The ordinary scheduler is not touched by any of this. AV-6 to AV-9 answer a different
  // question -- what should this plant make, and in what order -- and re-running them mid-shift
  // would re-sequence work an operator has already started.
  assert.doesNotMatch(engine, /scheduler\.mjs/, 'the replay is not the scheduler');
  assert.doesNotMatch(code('packages/engines/scheduler.mjs'), /replan/i);

  // The proposal is replayed on every read and stored nowhere: no column holds a plan.
  assert.doesNotMatch(sql, /json|proposal|plan_row|segment/i, 'the request stores the question');
  assert.match(db, /proposalFor/);
  assert.match(api, /proposalFor\(db, plant\.id, id\(requestId\)\)/);

  // Written once, answered once. UPDATE reaches the five columns an answer consists of; the
  // baseline it was raised against can never be rewritten, which is the whole value of it.
  assert.match(sql, /GRANT SELECT, INSERT ON replan_requests TO rare_app;/);
  assert.match(
    sql,
    /GRANT UPDATE \(state, decided_by, decided_at, accepted_approval_id, dismiss_reason\)/,
  );
  assert.doesNotMatch(sql, /DELETE[^;]*ON replan_requests/);
  assert.match(
    sql,
    /CREATE UNIQUE INDEX replan_requests_one_open_per_event_idx[\s\S]*?WHERE state = 'open'/,
  );

  // The staleness check is the safety of Accept: the planner agrees to a plan they were shown,
  // and that plan was drawn against one revision and one entry count.
  assert.match(db, /Number\(revision\) !== proposal\.against\.revision/);
  assert.match(db, /Number\(events\) !== proposal\.against\.events/);
  assert.match(api, /'shopfloor\.confirm'/);

  // Reports belong to the shift, not to the revision that happened to be current when they were
  // made -- or an accepted re-plan would ask the floor to make what it has already made.
  assert.match(reportDb, /export async function shiftRevisionIds/);
  assert.match(reportDb, /WHERE s\.approval_id = ANY\(\$1::uuid\[\]\)/);

  // Two lots on one machine at one time is the one mistake an operator cannot work around, so
  // the engine refuses it and the write refuses it again.
  assert.match(engine, /export function laneOverlaps/);
  assert.match(db, /laneOverlaps\(proposal\.rows\)\.length/);

  // A segment's name is printed on a slip and typed back in at a machine. The scanner has to
  // accept every character the slip can carry, or the second half of a split lot is work the
  // floor can see and never report.
  assert.match(engine, /\$\{job\.parent_lot\}~R\$\{highest \+ 1\}/);
  assert.match(
    code('apps/api/src/report.controller.ts'),
    /\^\[A-Za-z0-9\]\[A-Za-z0-9_\.\/~-\]\{0,59\}\$/,
    'a re-planned segment must be scannable and typeable',
  );

  // And AV-13.4 needed no permission code of its own, either.
  assert.doesNotMatch(
    code('packages/schema/permissions.mjs'),
    /shopfloor\.(replan|propose|accept)/,
    'the planner who approves a shift is the planner who accepts a re-plan',
  );
});

test('AV-13.4 a reprint records the paper, not the printer', () => {
  const sql = ddl('db/migrations/052_slip_reprints.sql');
  const engine = code('packages/engines/reprint.mjs');
  const db = code('packages/schema/reprint-db.mjs');
  const api = code('apps/api/src/shift.controller.ts');

  assert.doesNotMatch(engine, /db\.query|await |fetch\(/, 'the comparison must be pure');

  // AV-13.2's rule is untouched: printing a slip still records nothing, and a slip is still
  // derived from the revision every time it is drawn.
  assert.doesNotMatch(code('packages/schema/slip-db.mjs'), /INSERT INTO/);
  assert.doesNotMatch(code('packages/engines/slip.mjs'), /reprint/i);
  assert.match(db, /slipSheet\(db, preview\.approval\.id\)/, 'the paper comes from the revision');

  // What is recorded is a reissue, once per lot per revision, and it cannot be rewritten.
  assert.match(sql, /UNIQUE \(tenant_id, approval_id, lot_id\)/);
  assert.match(sql, /GRANT SELECT, INSERT ON slip_reprints TO rare_app;/);
  assert.doesNotMatch(sql, /GRANT UPDATE[^;]*slip_reprints/);
  assert.doesNotMatch(sql, /DELETE[^;]*ON slip_reprints/);

  // A slip carries a lot, a quantity and a route -- never a machine or a time. So moving work
  // between the machines of one resource changes no paper, and the four kinds are the only ones
  // the database will accept.
  assert.match(sql, /kind IN \('new', 'quantity', 'route', 'withdrawn'\)/);
  assert.doesNotMatch(engine, /machine/i, 'a machine number was never on the paper');

  // Reading is the floor's; reissuing is the planner's or the supervisor's -- the same right
  // that prints a slip in the first place, and no new code for it.
  assert.match(api, /'shopfloor\.confirm\|shopfloor\.supervise\|shopfloor\.read'/);
  assert.match(api, /mutate\(req, 'shopfloor\.confirm\|shopfloor\.supervise'/);
  assert.doesNotMatch(code('packages/schema/permissions.mjs'), /shopfloor\.(reprint|paper)/);
});

test('AV-13.5 a confirmation records that somebody read the figures, not the figures themselves', () => {
  const sql = ddl('db/migrations/053_shift_confirmations.sql');
  const engine = code('packages/engines/shiftreport.mjs');
  const db = code('packages/schema/shiftreport-db.mjs');
  const api = code('apps/api/src/floor.controller.ts');

  assert.doesNotMatch(engine, /db\.query|await |fetch\(/, 'the two readings must be pure');

  // Both screens are derived on every read. Nothing caches a count of what the floor made, or
  // the next time somebody reports a quantity there would be two answers to one question.
  assert.doesNotMatch(db, /UPDATE shift_confirmations|INSERT INTO shift_jobs/);
  assert.doesNotMatch(sql, /CREATE TABLE live_floor|CREATE TABLE shift_report/i);
  // Derived on every read from the shift's own rows and from nothing stored. The argument list
  // itself is not pinned: it grew once -- the runs, so every operation can say how long it took
  // -- and a guard that pinned the old list went red for a change that kept the rule it guards.
  assert.match(db, /shiftReport\(\{[^}]*jobs: shift\.jobs[^}]*totals: shift\.totals[^}]*\}\)/);

  // Signed or not signed: a signature that can be edited afterwards is not one. Re-confirming
  // writes another row, so what somebody signed at 14:05 stays readable afterwards.
  assert.match(sql, /GRANT SELECT, INSERT ON shift_confirmations TO rare_app;/);
  assert.doesNotMatch(sql, /GRANT UPDATE[^;]*shift_confirmations/);
  assert.doesNotMatch(sql, /DELETE[^;]*ON shift_confirmations/);

  // The entry count is the whole staleness mechanism: an entry reported afterwards makes the
  // signature a statement about a shift that no longer exists, and the screen says so.
  assert.match(sql, /UNIQUE \(tenant_id, site_id, shift_date, shift_sequence, entries\)/);
  assert.match(engine, /export function confirmationState/);
  assert.match(engine, /Number\(entries\) - Number\(confirmation\.entries \?\? 0\)/);

  // Every operation of the revision is in exactly one of three states, and the three add back
  // to the plan. The database refuses a row whose parts do not, because a report nobody can add
  // up is believed anyway.
  assert.match(sql, /CHECK \(operations = completed \+ partly_done \+ not_started\)/);
  assert.match(engine, /export function reconciles/);
  assert.match(db, /reconciles\(report\.totals\)/);

  // A confirmation belongs to the shift, not to the revision: a re-plan mid-shift would
  // otherwise erase the fact that the figures were agreed.
  assert.match(sql, /shift_date date NOT NULL/);
  assert.match(sql, /shift_sequence smallint NOT NULL/);
  assert.match(db, /latestConfirmation\(db, siteId, approval\)[\s\S]*?shift_date = \$2::date/);

  // A reading that could not be taken is not a reading saying "no". If the screen kept saying
  // "nobody has confirmed this shift yet" when the answer is simply unknown, a shift would be
  // signed twice, or signed by somebody who believed they were the first.
  const web = code('apps/web/src/floor.tsx');
  assert.match(web, /const unread = Boolean\(error\) && Boolean\(data\)/);
  assert.match(web, /unread \? 'unknown' :/);
  assert.match(web, /state === 'unknown' \|\|/, 'nothing is signed from a reading nobody took');

  // Reading the floor is the supervisor's and the planner's; signing the shift off is the
  // planner's alone -- a supervisor closes runs, they do not say the figures may go upstream.
  assert.match(api, /'shopfloor\.supervise\|shopfloor\.confirm\|shopfloor\.read'/);
  assert.match(api, /mutate\(req, 'shopfloor\.confirm'/);
  assert.doesNotMatch(
    code('packages/schema/permissions.mjs'),
    /shopfloor\.(sign|close|upload)/,
    'AV-13.5 needed no permission code of its own',
  );
});

test('AV-13.7 a completion is read off the floor, not typed over it', () => {
  const engine = code('packages/engines/completion.mjs');
  const db = code('packages/schema/completion-db.mjs');
  const execution = code('packages/schema/execution-db.mjs');
  const api = code('apps/api/src/execution.controller.ts');

  assert.doesNotMatch(engine, /db\.query|await |fetch\(/, 'the completion rules must be pure');

  // AV-13.7 adds no table. The reports are already the record (AV-13.3), and a second place to
  // keep what an order made is exactly the fault this removes.
  const migrations = readdirSync(join(root, 'db/migrations'));
  assert.ok(
    !migrations.some((file) => /completion/i.test(file)),
    'what an order made is derived; AV-13.7 step 1 adds no table for it',
  );

  // What left the order is what came off its **last** operation. Summing every step would count
  // one lot three times -- the same mistake AV-13.5 had to label on its own screen.
  assert.match(engine, /export function lastOperation/);
  assert.match(engine, /Number\(e\.sequence\) === last/);
  assert.match(execution, /sum\(r\.good_quantity\) FILTER \(WHERE j\.sequence = l\.seq\)/);

  // Minutes come from closed runs only: a run still open is work in progress, and counting it
  // would say a machine spent time it has not finished spending.
  assert.match(engine, /if \(from === null \|\| to === null \|\| to < from\) continue;/);
  assert.match(execution, /FILTER \(WHERE s\.ended_at IS NOT NULL\)/);

  // Nothing is read through a single approval: reports belong to the shift, not to the revision
  // current when Start was pressed, so an order across two shifts has one set of reports.
  assert.doesNotMatch(db, /current_run_id|ORDER BY a\.revision/);
  assert.match(db, /WHERE j\.production_order_id = \$1/);

  // A figure typed over the people who did the work is refused, not quietly accepted.
  assert.match(engine, /export function completionProblems/);
  assert.match(api, /completionProblems\(\{/);
  assert.match(api, /invalid\(problems\.map/);

  // And the self-audit that rewrites a plant's cycle times reads the floor's own figures, so one
  // person's round number cannot become every future order's standard.
  assert.match(execution, /coalesce\(fr\.minutes, o\.elapsed_work_minutes\) AS elapsed/);
  assert.match(execution, /coalesce\(fe\.good, o\.completed_quantity\) AS quantity/);

  // A completion with no recorded working time is not a fast one. Reading the minutes off the
  // runs made that reachable without anybody typing it, so the audit skips it as it already
  // skipped a completion with no quantity -- otherwise it would pull the standard towards zero.
  assert.match(
    code('packages/engines/execution.mjs'),
    /if \(!\(c\.quantity > 0\) \|\| !\(Number\(c\.elapsed\) > 0\)\) continue;/,
  );
});

test('AV-13.7 a planner re-sequencing a shift that has started is asking, not telling', () => {
  const engine = code('packages/engines/moverequest.mjs');
  const db = code('packages/schema/moverequest-db.mjs');
  const api = code('apps/api/src/schedule.controller.ts');
  const sql = ddl('db/migrations/054_schedule_move_requests.sql');
  const table = /CREATE TABLE schedule_move_requests \([\s\S]*?\n\);/.exec(sql)?.[0] ?? '';

  assert.doesNotMatch(engine, /db\.query|await |fetch\(/, 'the move rules must be pure');

  // The gate is the entry count, not the clock: a shift with nothing reported has nobody holding
  // a half-finished operation, so there a move is still simply the plan.
  assert.match(engine, /export function movesAreQuestions/);
  assert.match(api, /if \(movesAreQuestions\(floor\.events\)\)/);

  // The question is stored; the proposal is not. A stored plan is a second record of one fact and
  // is wrong the moment anybody reports anything.
  assert.ok(table, 'migration 054 creates the move request table');
  assert.doesNotMatch(
    table,
    /proposal|impact|manual_order|plan_order|from_position|to_position/,
    'the move request stores the question, never the answer',
  );

  // Raised once, answered once, and the baseline can never be rewritten: UPDATE reaches only the
  // five columns an answer consists of, and DELETE reaches nothing.
  assert.match(sql, /GRANT SELECT, INSERT ON schedule_move_requests TO rare_app;/);
  assert.match(
    sql,
    /GRANT UPDATE \(state, decided_by, decided_at, accepted_decision_id, dismiss_reason\)/,
  );
  assert.doesNotMatch(sql, /GRANT[^;]*DELETE[^;]*schedule_move_requests/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /CREATE UNIQUE INDEX schedule_move_requests_one_open_per_order_idx/);

  // Accept is handed back the three numbers the planner read, and refuses if any has moved.
  assert.match(engine, /Number\(read\.revision\) !== Number\(against\.revision\)/);
  assert.match(engine, /Number\(read\.events\) !== Number\(against\.events\)/);
  assert.match(engine, /Number\(read\.runNo\) !== Number\(against\.runNo\)/);
  assert.match(db, /const stale = moveProblems\(\{\s*request: proposal\.request/);
  // AV-13.9: and the same question is asked again at Accept about the floor, because a request
  // can sit in an inbox while somebody starts the very order it is about.
  assert.match(db, /started: startedRefs\(proposal\.dc\)/);

  // A read nobody could take is not an empty inbox -- the AV-13.5 rule, on the screen that raises
  // these questions: a planner told their move is a proposal must not then be shown no proposal.
  const web = code('apps/web/src/schedule.tsx');
  assert.match(web, /setMoves\(\{ unread: true, items: \[\] \}\)/);
  assert.match(web, /this is not a list of none/);
  // And the inbox is wherever the arrows are: hiding it on one tab hides it from the person who
  // asked the question.
  assert.doesNotMatch(web, /focus !== 'schedule' && moves/);

  // Saying no needs a reason: "no" without one is how a planner's inbox becomes a bin.
  assert.match(db, /Say why this move is not being made/);

  // And it needs no permission code of its own -- the person who may move an order is the person
  // who may accept a move, and reading the inbox is the schedule's own read.
  assert.match(api, /async moveRequests\([\s\S]*?access\(req, 'planning\.read'\)/);
  assert.match(api, /async acceptMoveRequest\([\s\S]*?mutate\(req, 'schedule\.plan'/);
  assert.match(api, /async dismissMoveRequest\([\s\S]*?mutate\(req, 'schedule\.plan'/);
  assert.doesNotMatch(
    code('packages/schema/permissions.mjs'),
    /schedule\.(propose|accept|request)/,
    'answering a move proposal is the right that already takes decisions',
  );
});

test('AV-13.6 a request that never left the tablet is not reported as one that did', () => {
  const client = code('apps/web/src/api-client.ts');

  // Every `fetch` in the shared client has to answer for a request that never completed. One
  // without the guard reaches the screen as the browser's own "Failed to fetch", which tells the
  // operator nothing about whether what they just did was recorded.
  const calls = client.match(/await fetch\(/g) ?? [];
  const guards = client.match(/error\.offline = true;/g) ?? [];
  assert.equal(
    guards.length,
    calls.length,
    'every fetch in the client reports a dropped request in the operator’s words',
  );
  assert.ok(calls.length > 0, 'the client still calls fetch');

  // "Nothing was sent" is a promise, and it is honest only when the tablet itself was offline:
  // with the tablet online and the server unreachable the request may have arrived and only the
  // answer been lost, and somebody told nothing was sent would report the same lot twice.
  const claims = client.match(/NO_NETWORK/g) ?? [];
  const checked = client.match(/navigator\.onLine === false \? NO_NETWORK/g) ?? [];
  assert.equal(
    claims.length,
    checked.length + 1,
    'the "nothing was sent" message is only ever used behind the offline check',
  );

  // A dropped request throws. Swallowing it hands the screen an empty answer, which reads exactly
  // like a successful one with nothing in it.
  assert.doesNotMatch(
    client,
    /catch \{[\s\S]{0,200}?return (\{|undefined|null)/,
    'a dropped request is raised, never returned as an empty answer',
  );
});

test('AV-13.8 the next shift inherits what the last one made, and no table records it', () => {
  const engine = code('packages/engines/handover.mjs');
  const db = code('packages/schema/shift-db.mjs');
  const web = code('apps/web/src/shift.tsx');

  assert.doesNotMatch(engine, /db\.query|await |fetch\(/, 'the handover rules must be pure');

  // AV-13.8 adds no table and no column. What the last shift made is its reports (AV-13.3); a
  // stored "carried forward" quantity would be a second record of the same fact, and it would
  // drift the first moment an entry was corrected.
  const migrations = readdirSync(join(root, 'db/migrations'));
  for (const file of migrations)
    assert.doesNotMatch(
      ddl(`db/migrations/${file}`),
      /carried_forward|carry_over|shift_handover/i,
      `${file} must not store what the handover computes`,
    );

  // The whole of why this needs no rescheduling: a segment is a device for getting through one
  // shift, and the order behind it is planned whole in the next publication. Matching on the
  // parent lot and the step adds the halves of a split lot back together; matching on the lot id
  // would leave the segment homeless and the parent asking for the full quantity again.
  assert.match(engine, /const key = \(parentLot, sequence\) =>/);
  assert.match(engine, /key\(job\.parent_lot, job\.sequence\)/);
  assert.match(
    engine,
    /inPlan = new Set\(jobs\.map\(\(j\) => key\(j\.parentLot, j\.sequence\)\)\)/,
  );

  // A quantity may never go below zero or be credited twice, whatever the floor reported.
  assert.match(engine, /Math\.max\(0, \(made\.get\(k\) \?\? 0\) - \(spent\.get\(k\) \?\? 0\)\)/);
  assert.match(engine, /const used = Math\.min\(credit, quantity\)/);

  // Approving again mid-shift writes the next revision of a shift whose reports are already read
  // across every revision (AV-13.4). Subtracting them here as well would ask the floor to make
  // the same work twice, so "the shift before" excludes the one being approved.
  assert.match(db, /WHERE site_id=\$1 AND NOT \(shift_date=\$2::date AND shift_sequence=\$3\)/);
  assert.match(db, /ORDER BY revision DESC LIMIT 1/);

  // Nothing changes silently. The planner reads what the merge did on the screen that carries the
  // Approve button, before pressing it -- not in the revision afterwards.
  assert.match(db, /carried = \{/);
  assert.match(db, /sentences: handoverSentences\(merged\)/);
  assert.match(web, /Read against the shift before/);
  assert.match(web, /carried\.sentences\.map/);

  // Open work the new plan does not contain is named, and approving does not quietly carry it:
  // the cause is an order closed or dropped from the publication, which is the planner's to fix.
  assert.match(engine, /export function openLastShift/);
  assert.match(engine, /still has \$\{m\.open\} to make and is not in this plan at all/);

  // AV-13.8 needed no permission code of its own: approving a shift was already the planner's.
  assert.match(code('apps/api/src/shift.controller.ts'), /mutate\(req, 'shopfloor\.confirm'/);
  assert.doesNotMatch(code('packages/schema/permissions.mjs'), /shopfloor\.(carry|handover)/);
});

test('a planned start is ordered as time, never as the text of a Date', () => {
  // `String(new Date(...))` begins with the weekday, so comparing two of them as text puts
  // "Thu Dec 17" before "Wed Dec 16". Three engines sorted a plan that way, and the fault showed
  // up only on the days of the week whose names happen to sort the wrong way: the slip for a lot
  // that runs over midnight took its quantity from the wrong operation. Nothing may go back.
  for (const file of [
    'packages/engines/slip.mjs',
    'packages/engines/report.mjs',
    'packages/engines/shiftreport.mjs',
    'packages/engines/shift.mjs',
    'packages/engines/reprint.mjs',
    'packages/engines/handover.mjs',
  ])
    assert.doesNotMatch(
      code(file),
      /String\([a-z]+\.planned_?[Ss]tart[^)]*\)\.localeCompare/,
      `${file} must order a planned start by time, not by the text of a Date`,
    );
  assert.match(code('packages/engines/slip.mjs'), /startedAt\(a\.planned_start\)/);
  assert.match(code('packages/engines/report.mjs'), /startedAt\(a\.planned_start\)/);
  assert.match(code('packages/engines/shiftreport.mjs'), /startedAt\(a\.plannedStart\)/);
});

test('AV-13.9 work the floor has started is not re-sequenced, and the replay pays for a setup', () => {
  const scheduler = code('packages/engines/scheduler.mjs');
  const scheduleDb = code('packages/schema/schedule-db.mjs');
  const replan = code('packages/engines/replan.mjs');
  const move = code('packages/engines/moverequest.mjs');
  const moveDb = code('packages/schema/moverequest-db.mjs');

  // AV-13.9 adds no table and no column. Which orders the floor has started is summed from the
  // report rows every time, like every other floor figure since AV-13.3.
  for (const file of readdirSync(join(root, 'db/migrations')))
    assert.doesNotMatch(
      ddl(`db/migrations/${file}`),
      /started_on_floor|floor_started_at|is_started/i,
      `${file} must not store what the reports already say`,
    );

  // The head of the plan is two different claims, kept apart: what happened, then what was
  // intended. Started work is ordered by when it started, released work by its release number.
  assert.match(scheduler, /const under = units\.filter\(\(u\) => startedAt\(u\) !== null\)/);
  assert.match(scheduler, /under\.sort\(\(a, b\) => startedAt\(a\) - startedAt\(b\)/);
  assert.match(scheduler, /running: under\.concat\(released\)/);
  // `rest` is the only list the grouping and the planner's manual order ever touch, so neither
  // can pull started work out of the head.
  assert.match(
    scheduler,
    /rest: units\.filter\(\(u\) => startedAt\(u\) === null && u\.releaseNo == null\)/,
  );
  assert.match(
    scheduler,
    /const \{ running, rest, started: startedCount \} = runningFirst\(routed, started\)/,
  );

  // Every preview on the Scheduler screen reads the same floor as the calculation, or a planner
  // accepts a plan the plant would never produce.
  assert.match(scheduleDb, /export async function loadStartedWork/);
  assert.match(scheduleDb, /started: startedBySite\.get\(siteId\) \?\? new Map\(\)/);
  assert.match(
    scheduleDb,
    /started: \(await loadStartedWork\(db, siteId\)\)\.get\(siteId\) \?\? new Map\(\)/,
  );
  // And it is said out loud rather than left for the planner to notice.
  assert.match(scheduleDb, /run first, in the order they were started/);

  // A move of started work would change nothing and report that it had, which is worse than a
  // refusal: the planner stops reading the next proposal.
  assert.match(move, /started\?\.has\?\.\(request\.movedOrder\)/);
  assert.match(move, /started\?\.has\?\.\(request\.targetOrder\)/);
  assert.match(moveDb, /const started = startedRefs\(dc\)/);

  // The replay pays for a lane it has to change over, and only on work it moves: a lot that
  // stays where it is already carries the scheduler's changeover inside its approved window.
  assert.match(replan, /const switching = moved && !\(laneItems\.get\(lane\)\?\.has/);
  assert.doesNotMatch(
    replan,
    /const switching = [^\n]*lastItem/,
    'the lane item is read from the approved plan, not from the order rows happen to be laid in',
  );
});

test('reduced motion is asked for on the sign-in page, never for the whole suite', () => {
  // The sign-in theme's 320ms card animation made MFA enrollment flaky, and asking the browser
  // for `prefers-reduced-motion` fixes it -- but the product honours that switch everywhere, so
  // setting it in the project's `use` silenced the landing page's lever rotation and failed the
  // test that reads it. A test switch that turns product behaviour off is not a test switch.
  assert.doesNotMatch(
    code('playwright.config.ts'),
    /reducedMotion:\s*'reduce'/,
    'the suite must not ask every page for reduced motion',
  );
  assert.match(code('tests/helpers/mfa.ts'), /emulateMedia\(\{ reducedMotion: 'reduce' \}\)/);
});

test('the real-data loader can only ever touch the one company it was told to load', () => {
  // scripts/load-nilkamal.mjs reproduces the frozen demo and does it by deleting every company,
  // which is correct on a laptop and ruinous on the server that carries Reach's live data. The
  // real-data loader is the one meant to run there, so its single-tenant promise is held here
  // rather than in a comment: without the client pack these scripts cannot run in CI at all.
  const loader = code('scripts/load-nilkamal-realdata.mjs');

  // Every delete names one tenant through a parameter. Not a list, not an inequality, not a join.
  const deletes = [...loader.matchAll(/DELETE FROM [^`'"]+/g)].map((m) => m[0]);
  assert.ok(deletes.length > 0, 'the loader clears a company it reloads');
  for (const statement of deletes)
    assert.match(
      statement,
      /WHERE tenant_id=\$1$/,
      `every delete is scoped to the one tenant, but found: ${statement}`,
    );
  assert.doesNotMatch(loader, /tenant_id=ANY/, 'no delete may address a set of companies');
  assert.doesNotMatch(loader, /tenant_id\s*<>/, 'no delete may address "every other company"');
  assert.doesNotMatch(loader, /DELETE FROM tenants/, 'the loader never removes a company');
  assert.doesNotMatch(
    loader,
    /replace-all-companies/,
    'the whole point of this loader is that it has no such flag',
  );

  // The company has to exist already, so creating one is somebody's deliberate act in the app.
  assert.doesNotMatch(loader, /INSERT INTO tenants/, 'the loader never creates a company');
  assert.match(loader, /SELECT id,name FROM tenants WHERE code=\$1/);

  // And it refuses to start without being told which company, on a server, or on top of data.
  assert.match(loader, /if \(!dir \|\| !company\)/);
  assert.match(loader, /flag\('--on-server'\)/);
  assert.match(loader, /flag\('--replace-company-data'\)/);

  // What a reload clears is worked out from the schema, never from a list kept by hand: a later
  // migration adds a table, nobody remembers this file, and the load leaves rows behind that point
  // at items and sites it has just replaced. `trade_order_lines` was already that case.
  assert.match(
    loader,
    /information_schema\.columns[\s\S]*column_name='tenant_id'/,
    'the clear set is read from the schema, so a new table is covered without anybody remembering',
  );
  // The people who can sign in are not data. Clearing a company must never take the admin with it.
  for (const kept of ['tenants', 'app_users', 'roles', 'role_permissions', 'audit_log'])
    assert.match(
      loader,
      new RegExp(`'${kept}',`),
      `${kept} must stay in the keep list, or a reload signs everybody out of their own company`,
    );
});

test('the site-kind script writes one column of one company and nothing else', () => {
  // scripts/set-site-kind.mjs exists because migration 055 defaults every existing row to 'plant'.
  // It is the one script whose normal operating mode is "everything you did not name becomes a
  // depot", and a depot is hidden from every screen that schedules or reports work -- so a typo in
  // --plants is a way to make a working plant disappear. Those promises are held here.
  const script = code('scripts/set-site-kind.mjs');

  // It writes one column, on one table, in one company.
  const writes = [...script.matchAll(/UPDATE [a-z_]+ SET [^`]*?WHERE [^`]+/g)].map((m) => m[0]);
  assert.ok(writes.length > 0, 'the script sets a kind');
  for (const statement of writes) {
    assert.match(
      statement,
      /^UPDATE sites SET kind='(plant|depot)'/,
      `only sites.kind: ${statement}`,
    );
    assert.match(statement, /WHERE tenant_id=\$1/, `one company only: ${statement}`);
  }
  for (const forbidden of [/DELETE FROM/, /INSERT INTO/, /DROP /, /ALTER TABLE/])
    assert.doesNotMatch(script, forbidden, `the script only ever updates: ${forbidden}`);
  assert.doesNotMatch(script, /tenant_id\s*<>/, 'never "every other company"');

  // It refuses to start without being told both halves of the question, and on a server without the
  // explicit flag the loader also demands.
  assert.match(script, /if \(!company \|\| !plants\.length\)/);
  assert.match(script, /flag\('--on-server'\)/);

  // A --plants code that names no site is a typo, and it must stop the run before any write: if it
  // did not, the sites that code was meant to protect would become depots.
  const guard = script.indexOf('missing.length');
  const firstWrite = script.indexOf('UPDATE sites SET kind=');
  assert.ok(guard > 0 && firstWrite > 0, 'both the guard and the write are present');
  assert.ok(
    guard < firstWrite,
    'an unknown plant code has to be refused before anything is written, not after',
  );

  // And a site that is manufacturing is not reclassified quietly: hiding it would strand its
  // machines, routings and orders with no screen left to reach them.
  assert.match(script, /FROM resources WHERE site_id=s\.id/);
  assert.match(script, /FROM routings WHERE site_id=s\.id/);
  assert.match(script, /FROM production_orders WHERE site_id=s\.id/);
  assert.ok(
    script.indexOf('stranded.length') < firstWrite,
    'that refusal also has to come before the write',
  );
});

test('a depot cannot be given things to make, and the rule is in the database', () => {
  // Migration 055 stopped the screens offering a depot where machines are needed. 056 is the other
  // direction: creating a resource, routing or production order at a site that is already a depot.
  // Eight places across five schema files insert those rows, plus the importers and both loaders,
  // so the rule is written once where every path has to pass rather than eight times by hand --
  // the same reason the real-data loader derives its clear set from the schema.
  const sql = code('db/migrations/056_depot_makes_nothing.sql');

  // The whole manufacturing boundary is guarded, on creation and on being moved.
  for (const table of ['resources', 'routings', 'production_orders'])
    assert.match(
      sql,
      new RegExp(
        `CREATE TRIGGER \\w+ BEFORE INSERT OR UPDATE OF site_id ON ${table}\\s+FOR EACH ROW EXECUTE FUNCTION site_must_manufacture\\(\\)`,
      ),
      `${table} has to refuse a depot on insert and on having its site changed`,
    );

  // And nothing else is. A depot holds stock and sees demand; guarding those would undo the whole
  // reason it is kept as a site.
  for (const allowed of ['stock', 'demand_history', 'customer_orders', 'purchase_orders'])
    assert.doesNotMatch(
      sql,
      new RegExp(`ON ${allowed}\\b`),
      `${allowed} must stay open to a depot`,
    );

  // Only 'depot' refuses. A site_id that matches nothing is the foreign key's fault to report.
  assert.match(sql, /IF site_kind = 'depot' THEN/);
  assert.doesNotMatch(sql, /IS DISTINCT FROM 'plant'/);

  // The reverse invariant, as a backstop under the API's own 409.
  assert.match(sql, /CREATE TRIGGER \w+ BEFORE UPDATE OF kind ON sites/);
  assert.match(sql, /NEW\.kind = 'depot' AND OLD\.kind <> 'depot'/);

  // A refusal the API cannot read is a 503, which would be a lie: the service is fine and the
  // request was answered. Both codes have to be mapped, in the one filter every route passes.
  const filter = code('apps/api/src/main.ts');
  for (const state of ['DP001', 'DP002'])
    assert.match(sql, new RegExp(`ERRCODE = '${state}'`), `${state} is raised`);
  assert.match(filter, /sqlState === 'DP001' \|\| sqlState === 'DP002'/);
  assert.match(filter, /res\.status\(409\)/);
  assert.match(filter, /SITE_IS_A_DEPOT/);
});

test('the real-data loader gives every plant the working time the oracle was computed on', async () => {
  // The pack has no capacity master at all, and the loader used to write none: it cleared
  // `calendars` on a reload and never put one back. A plant with no default calendar never reaches
  // the scheduling engine -- loadPlantModel stops it and books the whole order list as unscheduled
  // -- so all four plants read as "nothing can be scheduled here" on live data, and the screen
  // blamed routing for it. This test is the reason that cannot come back quietly.
  const loader = code('scripts/load-nilkamal-realdata.mjs');
  const { validateShifts, calendarDayMinutes } = await import(
    '../packages/engines/plant-model.mjs'
  );

  // One default calendar per plant, and its shifts, are written by the load itself.
  assert.match(loader, /INSERT INTO calendars\(id,tenant_id,site_id,code,name,working_days/);
  assert.match(loader, /INSERT INTO calendar_shifts\(/);
  assert.match(
    loader,
    /const calendars = PLANTS\.map/,
    'a calendar belongs to a plant; a depot manufactures nothing and states no working time',
  );
  assert.match(loader, /const WORKING_DAYS = '1111111';/);

  // The shift times are not taken on trust: the product's own validator runs on them, so an edit
  // that leaves a gap, an overlap or a short day fails here instead of on the client's screen.
  const shifts = [...loader.matchAll(/\['([A-Z])', '(\d\d:\d\d)', '(\d\d:\d\d)'\]/g)].map((m) => ({
    name: m[1],
    start_time: m[2],
    end_time: m[3],
    break_minutes: 0,
  }));
  assert.equal(shifts.length, 3, 'three shifts, as the oracle assumes');
  assert.deepEqual(validateShifts(shifts), [], 'the loader shifts must be a valid calendar');
  assert.equal(
    calendarDayMinutes(shifts),
    24 * 60,
    'three 8-hour shifts have to tile the whole day, or capacity is understated',
  );

  // 85% is the machine's, not the calendar's. The column defaults to 100, which would overstate
  // every plant by a sixth while looking like a value somebody chose.
  assert.match(loader, /const MACHINE_EFFICIENCY_PCT = 85;/);
  assert.match(loader, /INSERT INTO resources\([^)]*efficiency_pct\)/);
  assert.match(loader, /MACHINE_EFFICIENCY_PCT,/);

  // None of it was measured, so the register has to say so in the client's own words.
  assert.match(loader, /'CAPACITY-BASIS',/);
  assert.match(loader, /No work-centre capacity master was supplied/);

  // Nothing in this file may hold a hand-written list of tables to clear again: the one that was
  // here is what made `calendars` look handled when it was only being emptied.
  assert.doesNotMatch(
    loader,
    /const \w*TABLES = \[/,
    'the clear set is read from the schema; a second list by hand is how the calendar went missing',
  );

  // And the screen must stop calling a missing calendar a missing routing.
  assert.match(
    code('apps/web/src/schedule.tsx'),
    /h\.day_minutes > 0[\s\S]{0,120}no working calendar/,
    'the no-routing wording is only true once the engine has actually run',
  );
});
