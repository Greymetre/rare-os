// Say which of a company's sites manufacture.
//
// `sites.kind` arrived with migration 055. Every row that existed before it defaulted to 'plant',
// which is the right default -- a company that has only ever had plants keeps working untouched --
// but it leaves any company whose sites include depots needing to be told once. Nilkamal's real
// data is the case this was written for: 70 sites on LIVE, four of which make mattresses, loaded
// before the column existed.
//
// The loader writes `kind` itself now, so this script is only for sites that are already there. It
// never creates, deletes or renames anything: the one column is all it writes.
//
//   node scripts/set-site-kind.mjs --company NILKAMAL --plants 1111,1116,1131,1132 [--on-server] [--dry-run]
//
// Everything NOT named in --plants becomes a depot, which is why a typo in that list is the thing
// this script guards hardest against: a code that matches no site refuses the whole run, before
// anything is written.
import pg from 'pg';

const flags = process.argv.slice(2);
const flag = (n) => flags.includes(n);
const value = (n) => {
  const i = flags.indexOf(n);
  return i < 0 ? '' : (flags[i + 1] ?? '');
};
const company = value('--company');
const plants = value('--plants')
  .split(',')
  .map((c) => c.trim())
  .filter(Boolean);
const appUrl = process.env.APP_URL ?? '';
const local = /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(appUrl);
const dry = flag('--dry-run');

if (!company || !plants.length)
  throw Error(
    'Usage: node scripts/set-site-kind.mjs --company <CODE> --plants <CODE,CODE,...> [--on-server] [--dry-run]',
  );
// Same rule as the loader: a server needs the second, explicit flag. A dry run here does open the
// database -- it has to, because what it reports is which rows would change -- so it is not exempt.
if (!local && !flag('--on-server'))
  throw Error(`Refused: APP_URL is ${appUrl || 'not set'}. On a server add --on-server.`);

const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
const q = (text, params) => db.query(text, params);

try {
  await q('BEGIN');
  const tenant = (await q('SELECT id,name FROM tenants WHERE code=$1', [company])).rows[0];
  if (!tenant) {
    // Two different faults read the same here, and saying only "no such code" sends anybody who
    // hits the second one hunting for a typo that is not there. `tenants` carries row-level
    // security keyed on `app.tenant_id`, and this lookup necessarily runs before that is set --
    // finding the id to set is what it is for. So on the app's connection (rare_app) no company is
    // visible at all, whatever the code. Listing what IS visible tells the two apart: a list means
    // the code is wrong, an empty one means the connection is.
    const visible = (await q('SELECT code FROM tenants ORDER BY code')).rows.map((r) => r.code);
    throw Error(
      `No company with code ${company} is visible here. ` +
        (visible.length
          ? `Companies on this connection: ${visible.join(', ')}.`
          : 'No company at all is visible, which points at the connection rather than the code: ' +
            '`tenants` has row-level security and the app user sees none of it. Run this on a ' +
            'service that connects as the database owner, e.g. ' +
            '`docker compose run --rm --no-deps migrate node scripts/set-site-kind.mjs ...`.') +
        ' This script never creates a company.',
    );
  }
  const T = tenant.id;
  await q("SELECT set_config('app.tenant_id',$1,true)", [T]);

  const rows = (
    await q(
      `SELECT s.code, s.name, s.kind,
              (SELECT count(*) FROM resources WHERE site_id=s.id)
            + (SELECT count(*) FROM routings WHERE site_id=s.id)
            + (SELECT count(*) FROM production_orders WHERE site_id=s.id) AS work
       FROM sites s WHERE s.tenant_id=$1 ORDER BY s.code`,
      [T],
    )
  ).rows;
  if (!rows.length) throw Error(`Company ${company} (${tenant.name}) has no sites.`);

  // A plant code that names nothing is a typo, and a typo here would turn a working plant into a
  // depot and hide it from every screen that runs it. Refuse before writing, and say which.
  const have = new Set(rows.map((r) => r.code));
  const missing = plants.filter((c) => !have.has(c));
  if (missing.length)
    throw Error(
      `These --plants codes are not sites of ${company}: ${missing.join(', ')}. ` +
        `Nothing was changed. The company's codes are: ${rows.map((r) => r.code).join(', ')}`,
    );

  const wanted = new Set(plants);
  const toDepot = rows.filter((r) => !wanted.has(r.code) && r.kind !== 'depot');
  const toPlant = rows.filter((r) => wanted.has(r.code) && r.kind !== 'plant');

  // The same refusal the Plants screen gives. A site carrying machines, routings or production
  // orders is manufacturing whatever the list says; hiding it would strand that work with no screen
  // left to reach it. Report every one of them, not just the first.
  const stranded = toDepot.filter((r) => Number(r.work) > 0);
  if (stranded.length)
    throw Error(
      `Nothing was changed. These sites would become depots but hold machines, routings or ` +
        `production orders: ${stranded.map((r) => `${r.code} (${r.work})`).join(', ')}. ` +
        `Add them to --plants, or clear that work first.`,
    );

  console.log(`Company ${company} (${tenant.name}): ${rows.length} sites`);
  console.log(`  stay/become plants   ${plants.length}  (${plants.join(', ')})`);
  console.log(`  become depots        ${toDepot.length}`);
  console.log(`  already correct      ${rows.length - toDepot.length - toPlant.length}`);

  if (dry) {
    await q('ROLLBACK');
    console.log('\nDry run: nothing was written.');
  } else {
    const depots = (
      await q(`UPDATE sites SET kind='depot' WHERE tenant_id=$1 AND NOT (code=ANY($2))`, [
        T,
        plants,
      ])
    ).rowCount;
    const made = (
      await q(`UPDATE sites SET kind='plant' WHERE tenant_id=$1 AND code=ANY($2)`, [T, plants])
    ).rowCount;
    await q('COMMIT');
    console.log(`\nWritten. ${depots} sites are depots, ${made} are plants.`);
  }
} catch (e) {
  await q('ROLLBACK').catch(() => {});
  throw e;
} finally {
  await db.end();
}
