// Give an already-loaded company the stock positions its load never wrote, without reloading it.
//
// The real-data loader read only `stock_all_locations.csv` (A4) until 21 Dec 2026. A4 is
// authoritative about where stock sits but carries no position for the components a mattress is
// built from, so on LIVE every one of Barjora's 122 open-order components had no stock record at
// all, every order's material check came back "Cannot validate materials", and all 179 operations
// of the published shift were held. The rule that fixes it lives in `nilkamal-stock.mjs`: A4
// speaks first, the 22-Jul MB52 extract only fills A4's silences.
//
// Reloading the company would apply that rule, and would also take the shift windows that were
// entered by hand (Bhiwandi's two shifts, Farooknagar's two twelve-hour ones) and the published
// calculation with it. This script exists so the fix can reach a live company without that.
//
// It only ever INSERTS. A plant and item that already has any stock movement is skipped whole --
// not topped up, not corrected -- because a second OPENING would silently double the position.
// That also makes the script safe to run twice: the second run has nothing left to add.
//
//   docker compose run --rm --no-deps -v "$PWD/.local/nk-realdata:/data:ro" seed \
//     node scripts/add-missing-stock.mjs /data/02_Normalised_Data --company NILKAMAL_RD --on-server
//   ... add --dry-run to see what it would write and write nothing.
//
// Stock is not a verdict: nothing on any screen changes until planning is re-run and re-published.
import path from 'node:path';
import crypto from 'node:crypto';
import pg from 'pg';
import { mergeStock, positionsToAdd, stockQuantity } from './nilkamal-stock.mjs';
import { readCsv } from './nilkamal-csv.mjs';

const [dir, ...flags] = process.argv.slice(2);
const flag = (n) => flags.includes(n);
const value = (n) => {
  const i = flags.indexOf(n);
  return i < 0 ? '' : (flags[i + 1] ?? '');
};
const company = value('--company');
const dryRun = flag('--dry-run');
const appUrl = process.env.APP_URL ?? '';
const local = /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(appUrl);

if (!dir || !company)
  throw Error(
    'Usage: node scripts/add-missing-stock.mjs <02_Normalised_Data> --company <CODE> [--dry-run] [--on-server]',
  );
// Same gate as the loader: a server needs the second flag. A dry run still opens the database here
// -- it has to, because "missing" is a fact about the company, not about the pack -- so the gate
// applies to it too.
if (!local && !flag('--on-server'))
  throw Error(`Refused: APP_URL is ${appUrl || 'not set'}. On a server add --on-server.`);

// The extract date the pack plans on, matching the load these rows belong to.
const AS_OF = '2026-08-06';
const uuid = () => crypto.randomUUID();
const num = (v) => {
  const n = Number(String(v ?? '').replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
};
const table = (name) => readCsv(path.join(dir, `${name}.csv`));

const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
const q = (text, params) => db.query(text, params);

try {
  await q('BEGIN');
  // `tenants` carries row-level security, so this has to run on a connection that can see it --
  // the migrate/seed role, not `api`, which sees no company at all.
  const tenant = (await q('SELECT id, name FROM tenants WHERE name=$1 OR id::text=$1', [company]))
    .rows[0];
  if (!tenant) {
    // Say what IS visible. On this connection an empty list means row-level security is hiding
    // every company, which is a different problem from a misspelt name and needs a different fix.
    const seen = (await q('SELECT name FROM tenants ORDER BY name')).rows.map((r) => r.name);
    throw Error(
      `No company matched ${company}. ` +
        (seen.length
          ? `This connection sees: ${seen.join(', ')}.`
          : 'This connection sees no company at all -- run it on the migrate or seed service, not as `api`.'),
    );
  }
  const T = tenant.id;
  await q("SELECT set_config('app.tenant_id',$1,true)", [T]);

  const siteId = new Map(
    (await q('SELECT code, id FROM sites WHERE tenant_id=$1 AND active', [T])).rows.map((r) => [
      r.code,
      r.id,
    ]),
  );
  const itemCodes = new Set(
    (await q('SELECT code FROM items WHERE tenant_id=$1', [T])).rows.map((r) => r.code),
  );
  if (!siteId.size || !itemCodes.size)
    throw Error(`Company ${tenant.name} has no sites or no items. Load it before topping it up.`);

  console.log(`Reading ${dir} …`);
  const merged = mergeStock({
    a4: table('stock_all_locations').map((r) => ({
      plant: r.plant_or_location,
      material: r.material,
      storageLocation: r.storage_location,
      qty: stockQuantity(r.unrestricted_qty),
    })),
    mb52: table('stock_plant_mb52_tranche1_SUPERSEDED').map((r) => ({
      plant: r.plant,
      material: r.material,
      storageLocation: r.storage_location,
      qty: stockQuantity(r.unrestricted_qty),
    })),
    knownPlant: (p) => siteId.has(p),
    knownItem: (m) => itemCodes.has(m),
  });

  // What the company already holds. A location is matched case-insensitively, as its unique index
  // is on lower(code); a position is matched on plant and item, whatever location it sits in.
  const locationId = new Map(
    (
      await q(
        `SELECT s.code AS plant, l.code, l.id FROM stock_locations l
           JOIN sites s ON s.tenant_id=l.tenant_id AND s.id=l.site_id
          WHERE l.tenant_id=$1`,
        [T],
      )
    ).rows.map((r) => [`${r.plant}|${r.code.toLowerCase()}`, r.id]),
  );
  const held = new Set(
    (
      await q(
        `SELECT DISTINCT s.code AS plant, i.code AS item FROM stock_movements m
           JOIN sites s ON s.tenant_id=m.tenant_id AND s.id=m.site_id
           JOIN items i ON i.tenant_id=m.tenant_id AND i.id=m.item_id
          WHERE m.tenant_id=$1`,
        [T],
      )
    ).rows.map((r) => `${r.plant}|${r.item}`),
  );

  const newLocations = merged.locations
    .filter((l) => !locationId.has(`${l.plant}|${l.code.toLowerCase()}`))
    .map((l) => ({
      id: uuid(),
      site: siteId.get(l.plant),
      plant: l.plant,
      code: l.code,
      name: l.name,
    }));
  for (const l of newLocations) locationId.set(`${l.plant}|${l.code.toLowerCase()}`, l.id);

  const toAdd = positionsToAdd({ rows: merged.rows, held });
  const skipped = merged.rows.length - toAdd.length;

  const plants = [...new Set(merged.rows.map((r) => r.plant))].sort();
  console.log(`\nCompany ${tenant.name}`);
  console.log('  plant   already held   to add   of those from MB52   new locations');
  for (const p of plants) {
    const mine = merged.rows.filter((r) => r.plant === p);
    const add = toAdd.filter((r) => r.plant === p);
    console.log(
      `  ${p.padEnd(6)}${String(mine.length - add.length).padStart(12)}` +
        `${String(add.length).padStart(9)}` +
        `${String(add.filter((r) => r.source === 'MB52').length).padStart(21)}` +
        `${String(newLocations.filter((l) => l.plant === p).length).padStart(16)}`,
    );
  }
  console.log(
    `\n  ${merged.rows.length} merged position(s) in the pack, ${skipped} already held, ` +
      `${toAdd.length} to add (${toAdd.filter((r) => r.source === 'MB52').length} from the 22-Jul MB52 extract).`,
  );
  if (merged.counts.a4ZeroOnly)
    console.log(
      `  ${merged.counts.a4ZeroOnly} plant-material pair(s) A4 reports only at zero get no row: ` +
        `an OPENING movement cannot be zero, so these still read as "no position".`,
    );

  if (dryRun) {
    await q('ROLLBACK');
    console.log('\nDry run: nothing was written.');
  } else {
    if (newLocations.length)
      await q(
        `INSERT INTO stock_locations(id,tenant_id,site_id,code,name,location_type,nettable)
         SELECT l.id,$1,l.site,l.c,l.n,'STORES',true
           FROM unnest($2::uuid[],$3::uuid[],$4::text[],$5::text[]) AS l(id,site,c,n)`,
        [
          T,
          newLocations.map((l) => l.id),
          newLocations.map((l) => l.site),
          newLocations.map((l) => l.code),
          newLocations.map((l) => l.name),
        ],
      );
    for (let i = 0; i < toAdd.length; i += 2000) {
      const part = toAdd.slice(i, i + 2000);
      await q(
        `INSERT INTO stock_movements(id,tenant_id,movement_no,site_id,location_id,item_id,movement_type,quantity,entered_quantity,entered_unit_id,movement_date,reference)
         SELECT gen_random_uuid(),$1,next_number('stock_movement'),l.site_id,s.loc,i.id,'OPENING',s.qty,s.qty,i.base_unit_id,$6::date,s.ref
           FROM unnest($2::uuid[],$3::text[],$4::numeric[],$5::text[]) WITH ORDINALITY AS s(loc,item,qty,ref,n)
           JOIN stock_locations l ON l.tenant_id=$1 AND l.id=s.loc
           JOIN items i ON i.tenant_id=$1 AND i.code=s.item
          ORDER BY s.n`,
        [
          T,
          part.map((r) => locationId.get(`${r.plant}|${r.location.toLowerCase()}`)),
          part.map((r) => r.item),
          part.map((r) => r.qty),
          part.map((r) =>
            r.source === 'MB52' ? 'MB52 unrestricted stock (22-Jul)' : 'A4 unrestricted stock',
          ),
          AS_OF,
        ],
      );
    }
    await q('COMMIT');
    console.log(
      `\nWrote ${newLocations.length} location(s) and ${toAdd.length} opening position(s).` +
        `\nNothing on any screen changes yet: re-run planning for this company and publish the shift,` +
        `\nbecause a material verdict is calculated at that moment and not stored before it.`,
    );
  }
} catch (e) {
  await q('ROLLBACK').catch(() => {});
  throw e;
} finally {
  await db.end();
}
