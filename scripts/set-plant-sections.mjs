// Give an already-loaded company its shop-floor sections, without reloading anything.
//
// The real-data loader builds these as it writes a company. This script exists for the company
// that is already live: on 18 Dec 2026 an audit found all four Nilkamal plants with zero sections
// and all sixty-four work centres unplaced, so no operator could have been shown a single lane.
// Reloading to fix that would have cleared the whole company to add seven rows per plant.
//
// Writes only `plant_sections` and `resources.section_id`, only inside the company named, and is
// safe to run twice: a section already there is left alone and a work centre already in the right
// section is not touched.
//
//   docker compose run --rm --no-deps seed node scripts/set-plant-sections.mjs --company NILKAMAL_RD
//   ... add --dry-run to see what it would do and write nothing.
import crypto from 'node:crypto';
import pg from 'pg';
import { applySections, sectionPlan } from './nilkamal-sections.mjs';

const flags = process.argv.slice(2);
const value = (n) => {
  const i = flags.indexOf(n);
  return i < 0 ? '' : (flags[i + 1] ?? '');
};
const company = value('--company');
const dryRun = flags.includes('--dry-run');
if (!company)
  throw Error('Usage: node scripts/set-plant-sections.mjs --company <CODE> [--dry-run]');

const uuid = () => crypto.randomUUID();
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
const q = (text, params) => db.query(text, params);

try {
  await q('BEGIN');
  // `tenants` carries row-level security, so this has to run on a connection that can see it --
  // the migrate/seed role, not `api`, which sees no company at all.
  const tenant = (await q('SELECT id, name FROM tenants WHERE name=$1 OR id::text=$1', [company]))
    .rows[0];
  if (!tenant)
    throw Error(`No company matched ${company}. Pass the company name exactly, or its id.`);
  await q("SELECT set_config('app.tenant_id',$1,true)", [tenant.id]);

  const plants = (
    await q(
      `SELECT s.code, s.name,
              (SELECT count(*)::int FROM plant_sections p WHERE p.site_id=s.id) AS sections,
              (SELECT count(*)::int FROM resources r WHERE r.site_id=s.id AND r.active) AS centres,
              (SELECT count(*)::int FROM resources r WHERE r.site_id=s.id AND r.active
                 AND r.section_id IS NULL) AS unplaced
         FROM sites s WHERE s.tenant_id=$1 AND s.kind='plant' AND s.active ORDER BY s.code`,
      [tenant.id],
    )
  ).rows;
  console.log(`Company ${tenant.name}: ${plants.length} plant(s)`);
  for (const p of plants)
    console.log(
      `  before  ${p.code}: ${p.sections} sections, ${p.centres} work centres, ${p.unplaced} without a section`,
    );

  if (dryRun) {
    const codes = (
      await q(
        `SELECT DISTINCT r.code FROM resources r JOIN sites s ON s.id=r.site_id
          WHERE r.tenant_id=$1 AND s.kind='plant' AND r.active ORDER BY r.code`,
        [tenant.id],
      )
    ).rows.map((r) => r.code);
    const plan = sectionPlan(codes);
    console.log(`\nWould make ${plan.sections.length} sections per plant and place:`);
    for (const s of plan.sections)
      console.log(
        `  ${s.position}. ${s.name} (${s.code}): ` +
          (s.codes.filter((c) => plan.placed.has(c)).join(', ') || 'nothing at this company'),
      );
    if (plan.unplaced.length)
      console.log(`\nNO SECTION FOR: ${plan.unplaced.join(', ')} -- these stay invisible.`);
    await q('ROLLBACK');
    console.log('\nDry run: nothing was written.');
  } else {
    const report = await applySections(q, { tenantId: tenant.id, uuid });
    await q('COMMIT');
    console.log('');
    for (const r of report)
      console.log(
        `  after   ${r.plant}: ${r.sectionsCreated} made, ${r.sectionsAlready} already there, ` +
          `${r.placed} work centres placed` +
          (r.unplaced.length ? `, NO SECTION FOR: ${r.unplaced.join(', ')}` : ''),
      );
    const orphans = [...new Set(report.flatMap((r) => r.unplaced))];
    if (orphans.length)
      console.log(
        `\n${orphans.length} work centre code(s) have no section and stay invisible to operators. ` +
          `Add them to SECTIONS in scripts/nilkamal-sections.mjs.`,
      );
    console.log('\nDone. Operators still need a role with shopfloor rights and a posting.');
  }
} catch (e) {
  await q('ROLLBACK').catch(() => {});
  throw e;
} finally {
  await db.end();
}
