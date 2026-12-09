// The two things a live company is missing the day Reach's depth arrives: a list of day
// objectives to pick from, and a settings row of its own.
//
// **Why a settings row at all.** `reachSettings` falls back to the code's defaults when a
// company has never saved any, so an empty `reach_settings` table is not "no settings" — it is
// "whatever this build happens to say today". That is fine until a default moves: the company
// never chose 300, never chose 30, and would never be told they had changed. Writing the row
// once turns today's defaults into this company's own answers, and a later build changing its
// mind cannot move them. Nothing a company has already saved is touched.
//
// **Why the objectives.** AS-R30's picker reads `tour_objectives`, and a company with none sees
// an empty list. A day can still be asked for without one — the resolver takes null — but the
// feature is half there. These fourteen are the handover's own list and the same ones the demo
// writes, read from `packages/engines/tour-plan.mjs` so the two cannot drift.
//
// **Repeat-safe.** Every id is derived from the tenant and the objective's code, every insert
// is `ON CONFLICT DO NOTHING`, and the settings row is written only when there is none. Running
// it twice changes nothing and says so. It never deletes and never deactivates.
//
// Run, on the VPS, from /var/www/rare-os:
//   docker compose run --rm --no-deps seed node scripts/reach-defaults.mjs --company "<name>"
//
// To choose a different automatic-approval limit in the same breath (0 turns it off, so every
// claim is signed by somebody however small):
//   ... --company "<name>" --auto-approve 0
//
// Add --dry-run to be told what it would write without writing any of it.
import pg from 'pg';
import { createHash } from 'node:crypto';
import { DEFAULT_DAY_OBJECTIVES } from '../packages/engines/tour-plan.mjs';
import { SETTING_DEFAULTS, reachSettings } from '../packages/schema/customers-db.mjs';

// Somebody reading this through `| head` or `| grep -q` closes the pipe partway, and a write to
// a closed pipe is an error event nobody is listening for -- which took the whole script down
// mid-sentence. Swallowed, not exited on: a reader walking away is not a reason to abandon a
// transaction that is open, so the run finishes, commits, and reports its own exit code with
// nobody listening. Exiting here instead would have rolled the work back and still said 0.
// Any other write error is a real one and is left to be thrown.
process.stdout.on('error', (error) => {
  if (error.code !== 'EPIPE') throw error;
});

const argv = process.argv.slice(2);
const arg = (name, fallback = null) => {
  const at = argv.indexOf('--' + name);
  return at === -1 ? fallback : argv[at + 1];
};
const COMPANY = arg('company');
const DRY_RUN = argv.includes('--dry-run');
const AUTO_APPROVE = arg('auto-approve');
if (!COMPANY) {
  console.error(
    'usage: node scripts/reach-defaults.mjs --company "<name>" [--auto-approve <amount>] [--dry-run]',
  );
  process.exit(2);
}
// Read before anything is opened, so a typo is a refusal and not a half-run.
let autoApproveUpto = null;
if (AUTO_APPROVE !== null) {
  autoApproveUpto = Number(AUTO_APPROVE);
  if (!Number.isFinite(autoApproveUpto) || autoApproveUpto < 0 || autoApproveUpto > 100000) {
    console.error(
      `--auto-approve must be an amount from 0 to 100000, not "${AUTO_APPROVE}". ` +
        'Zero means every claim is signed by somebody, however small.',
    );
    process.exit(2);
  }
}

// A stable id for a key inside one company, so a second run finds the same rows.
const idFor = (tenantId, key) => {
  const hex = createHash('sha1').update(`reach-defaults:${tenantId}:${key}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    '4' + hex.slice(13, 16),
    ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16) + hex.slice(17, 20),
    hex.slice(20, 32),
  ].join('-');
};

const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();

try {
  const company = (
    await db.query('SELECT id, name FROM tenants WHERE lower(name)=lower($1)', [COMPANY])
  ).rows[0];
  if (!company) {
    const all = (await db.query('SELECT name FROM tenants ORDER BY name')).rows.map((r) => r.name);
    throw Error(`No company called "${COMPANY}". There is: ${all.join(', ')}`);
  }
  const t = company.id;
  console.log(`Company: ${company.name}`);
  if (DRY_RUN) console.log('Dry run: nothing will be written.\n');

  await db.query('BEGIN');
  await db.query("SELECT set_config('app.tenant_id', $1, true)", [t]);

  // ---------- The day objectives ----------
  //
  // The demo seeder plants the same fourteen names under `DM-OBJ-` codes, and a company that has
  // had both ended up with every objective twice in the picker -- "Retailer visit" and "Retailer
  // visit", neither of them wrong and nobody able to tell them apart. Whichever ran first is the
  // company's list; this leaves it alone rather than adding a second one beside it.
  //
  // Asked by the two sets of codes, not by "does any objective exist at all". That coarser
  // question looked right and the regression caught it: the browser suite makes objectives of its
  // own in this company first, so one stray row would have left a live company with no list. A
  // company's own hand-made objective must not block its starting list either.
  const liveCodes = async (codes) =>
    (
      await db.query(
        `SELECT count(*)::int AS n FROM tour_objectives
          WHERE tenant_id=$1 AND deleted_at IS NULL AND code = ANY($2::text[])`,
        [t, codes],
      )
    ).rows[0].n;
  const fromDemo = await liveCodes(DEFAULT_DAY_OBJECTIVES.map((o) => 'DM-OBJ-' + o.code));
  const mine = await liveCodes(DEFAULT_DAY_OBJECTIVES.map((o) => o.code));
  let objectives = 0;
  for (const [i, o] of fromDemo || mine ? [] : DEFAULT_DAY_OBJECTIVES.entries()) {
    if (DRY_RUN) {
      objectives += 1;
      continue;
    }
    objectives += (
      await db.query(
        `INSERT INTO tour_objectives(id,tenant_id,code,name,for_field,for_desk,sort_order)
         VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
        [idFor(t, 'objective:' + o.code), t, o.code, o.name, o.forField, o.forDesk, (i + 1) * 10],
      )
    ).rowCount;
  }
  if (objectives) console.log(`  + ${objectives} day objectives`);
  else if (fromDemo)
    console.log(
      `  = ${fromDemo} day objectives from the demo seeder were already there, so none were added`,
    );
  else console.log(`  = ${mine} day objectives were already there, so none were added`);

  // ---------- The settings row ----------
  //
  // Read through the same function the API reads through, so what is written is exactly what
  // the company is being served today. A row that exists is a decision somebody made on the
  // Setup screen, and this script does not overturn it — except for the one number it was
  // asked to set.
  const current = await reachSettings(db);
  const hadRow = current.version > 0;
  const columns = Object.keys(SETTING_DEFAULTS);
  let wrote = null;

  if (!hadRow) {
    const settled = { ...SETTING_DEFAULTS };
    if (autoApproveUpto !== null) settled.expense_auto_approve_upto = autoApproveUpto;
    if (!DRY_RUN)
      await db.query(
        `INSERT INTO reach_settings(tenant_id,${columns.join(',')})
         VALUES($1,${columns.map((_, i) => '$' + (i + 2)).join(',')})`,
        [t, ...columns.map((c) => settled[c])],
      );
    wrote = settled;
    console.log(`  + settings row, holding the ${columns.length} values this company is served`);
  } else if (
    autoApproveUpto !== null &&
    Number(current.expense_auto_approve_upto) !== autoApproveUpto
  ) {
    // The row is somebody's decision. Only the number this run was asked for moves, and the
    // version goes up so a screen open elsewhere is told its copy is stale.
    if (!DRY_RUN)
      await db.query(
        `UPDATE reach_settings SET expense_auto_approve_upto=$2,
                version=version+1, updated_at=now()
          WHERE tenant_id=$1`,
        [t, autoApproveUpto],
      );
    console.log(
      `  ~ automatic approval moved from ${current.expense_auto_approve_upto} to ${autoApproveUpto}`,
    );
    wrote = { ...current, expense_auto_approve_upto: autoApproveUpto };
  } else {
    console.log('  = settings were already saved; nothing was overturned');
  }

  if (DRY_RUN) await db.query('ROLLBACK');
  else await db.query('COMMIT');

  // ---------- What the company is now served ----------
  const now = wrote ?? current;
  const limit = Number(now.expense_auto_approve_upto);
  console.log('\nExpenses, as this company now reads them:');
  console.log(
    limit > 0
      ? `  automatic approval   a clean claim of ${limit} or less is approved as it is sent,\n` +
          '                       and reaches no desk at all. A claim carrying any flag or any\n' +
          '                       missing receipt is never approved this way.'
      : '  automatic approval   off. Every claim is signed by somebody, however small.',
  );
  console.log(
    `  claim reaches back   ${now.expense_line_age_days} days` +
      (Number(now.expense_line_age_days) > 0 ? '' : ' (no limit)'),
  );
  console.log(`  sent in within       ${now.expense_window_days} days of the period closing`);
  console.log(
    `  duplicates           ${now.expense_duplicate_check ? 'pointed out to the approver' : 'not checked'}`,
  );
  console.log('\nAll four are on Reach → Setup → Expenses, and a change there needs no deploy.');
  if (DRY_RUN) console.log('\nNothing was written. Run it again without --dry-run.');
} catch (error) {
  await db.query('ROLLBACK').catch(() => {});
  console.error('\n' + error.message);
  process.exitCode = 1;
} finally {
  await db.end();
}
