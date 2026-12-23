// A reloaded company must end up holding what a new company holds.
//
// `scripts/load-nilkamal-realdata.mjs` works out what to clear from the schema -- every table
// carrying a tenant_id, minus a short KEEP set. That is the right way round: a hand-written
// clear-list goes stale the moment a migration adds a table. But it has a consequence that is
// easy to miss, and has now been missed twice. The clear takes the rows a company is *born*
// with as well, and nothing in the loader puts those back:
//
//   * the working calendar, wiped on 17 Dec 2026 and not remade, which stopped all four plants
//     reaching the scheduler and made the screen say "no routing" about code that never ran;
//   * `shopfloor_reasons`, seeded by a trigger on `tenants`, found empty on LIVE on 18 Dec 2026 --
//     so an operator could not have reported a rejection or an out-of-sequence start at all.
//
// The calendar is written by the loader now. The reasons are re-seeded by calling the company's
// own seeding function again. This test is about the *next* one: a migration that adds another
// `AFTER INSERT ON tenants` trigger gets its seeding function into the loader, or this fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const read = (p) => readFileSync(join(root, p), 'utf8');
const ddl = (p) => read(p).replace(/--.*$/gm, '');

// Every function a trigger on `tenants` runs when a company is created, reduced to the seeding
// function it ultimately calls. The trigger function is a one-line wrapper by convention
// (`PERFORM seed_x(NEW.id)`), so the name worth re-running is the one inside it.
function seedingFunctions() {
  const found = new Set();
  for (const file of readdirSync(join(root, 'db/migrations')).sort()) {
    const sql = ddl(join('db/migrations', file));
    for (const [, fn] of sql.matchAll(
      /AFTER\s+INSERT\s+ON\s+tenants\s+FOR\s+EACH\s+ROW\s+EXECUTE\s+FUNCTION\s+(\w+)\s*\(/gi,
    )) {
      const body = sql.match(
        new RegExp(
          `CREATE\\s+FUNCTION\\s+${fn}\\s*\\([^)]*\\)[\\s\\S]*?\\$\\$([\\s\\S]*?)\\$\\$`,
          'i',
        ),
      );
      const inner = body && body[1].match(/PERFORM\s+(\w+)\s*\(/i);
      found.add(inner ? inner[1] : fn);
    }
  }
  return found;
}

test('the loader re-seeds everything a company is born with', () => {
  const loader = read('scripts/load-nilkamal-realdata.mjs');
  const list = loader.match(/const BORN_WITH = \[([^\]]*)\]/);
  assert.ok(list, 'scripts/load-nilkamal-realdata.mjs must declare BORN_WITH');
  const named = new Set([...list[1].matchAll(/'([^']+)'/g)].map((m) => m[1]));

  const expected = seedingFunctions();
  assert.ok(expected.size > 0, 'no trigger on tenants found -- the regex above has gone stale');
  for (const fn of expected)
    assert.ok(
      named.has(fn),
      `A trigger on tenants seeds a new company with ${fn}(), but a reload clears those rows ` +
        `and never calls it again. Add '${fn}' to BORN_WITH in scripts/load-nilkamal-realdata.mjs.`,
    );

  // And the names in the list are actually run, not merely listed. A list nobody reads is worse
  // than no list: the loader carried a dead PLANNING_TABLES array for exactly that reason.
  assert.match(
    loader,
    /for \(const seed of BORN_WITH\) await q\(/,
    'BORN_WITH is declared but never executed',
  );
});

test('every function the loader re-seeds exists in a migration', () => {
  const loader = read('scripts/load-nilkamal-realdata.mjs');
  const named = [...loader.matchAll(/const BORN_WITH = \[([^\]]*)\]/g)]
    .flatMap((m) => [...m[1].matchAll(/'([^']+)'/g)])
    .map((m) => m[1]);
  const all = readdirSync(join(root, 'db/migrations'))
    .sort()
    .map((f) => ddl(join('db/migrations', f)))
    .join('\n');
  for (const fn of named)
    assert.match(
      all,
      new RegExp(`CREATE\\s+FUNCTION\\s+${fn}\\s*\\(`, 'i'),
      `BORN_WITH names ${fn}(), which no migration creates`,
    );
});

test('the loader still reads both stock extracts, through the rule that decides between them', () => {
  // A4 alone is what held all 179 operations of Barjora's published shift: it is authoritative
  // about locations and silent about components. Going back to one extract would put the floor
  // back where it was, and nothing on a screen would say why.
  const loader = read('scripts/load-nilkamal-realdata.mjs');
  assert.match(loader, /table\('stock_all_locations'\)/, 'the loader no longer reads A4');
  assert.match(
    loader,
    /table\('stock_plant_mb52_tranche1_SUPERSEDED'\)/,
    'the loader no longer reads the MB52 extract that carries component stock',
  );
  assert.match(
    loader,
    /mergeStock\(\{/,
    'the loader builds stock without the rule that decides which extract answers',
  );
  // And what it loads is what the rule returned, not a second list built beside it.
  assert.match(loader, /merged\.rows\.map\(/, 'stock rows no longer come from mergeStock');
  assert.match(
    loader,
    /merged\.locations\.map\(/,
    'stock locations no longer come from mergeStock',
  );
});

test('the stock top-up script only ever inserts, and only what the rule chose', () => {
  // This one runs against a company that is already live, whose stock ledger is append-only and
  // whose balances are maintained by a trigger. An UPDATE or a DELETE here would edit a posted
  // movement, which the ledger's own comment forbids, and a second INSERT for a pair already held
  // would double the position instead of correcting it.
  const script = read('scripts/add-missing-stock.mjs');
  const sql = script.replace(/\/\/.*$/gm, '');
  assert.ok(
    !/\b(UPDATE|DELETE\s+FROM|TRUNCATE)\b/i.test(sql),
    'scripts/add-missing-stock.mjs writes something other than an insert',
  );
  assert.match(
    script,
    /positionsToAdd\(\{/,
    'the top-up no longer skips the positions the company already holds',
  );
  // And the two guards that keep it off the wrong database and out of an accidental write.
  assert.match(script, /--on-server/, 'the server gate is gone');
  assert.match(script, /dryRun[\s\S]*ROLLBACK/, 'a dry run no longer rolls back');
});

// A refusal nobody can read is a refusal nobody acts on. On 17 Dec a load into the one live
// company cleared Reach, and the warning that should have stopped it listed table names.
test('what the loader found is named by module, and every table has one', async () => {
  const { tablesByModule, describeRows, subjectOf, moduleOfSubject } = await import(
    '../scripts/schema-modules.mjs'
  );
  const byTable = await tablesByModule(join(root, 'db/migrations'));
  assert.ok(byTable.size > 100, `only ${byTable.size} tables were found in the migrations`);
  // A table nobody has placed would be reported under "Not yet placed", which is a question for a
  // person. There should be none today, and a new migration that invents a subject must be added
  // to MODULES rather than silently joining the planning module.
  const unplaced = [...byTable].filter(([, v]) => v.module === 'Not yet placed');
  assert.deepEqual(unplaced, [], `tables whose migration no module claims: ${unplaced.join(', ')}`);
  for (const file of readdirSync(join(root, 'db/migrations')).filter((f) => f.endsWith('.sql')))
    assert.ok(moduleOfSubject(subjectOf(file)), `no module claims ${file}`);
  // The three modules a reload can destroy are told apart, and each keeps its own counts.
  const said = describeRows(
    [
      { table: 'trade_customers', rows: 6 },
      { table: 'items', rows: 35504 },
      { table: 'operation_reports', rows: 2 },
    ],
    byTable,
  );
  assert.match(said, /Reach \(field sales\): trade_customers 6/);
  assert.match(said, /Availability \(planning\): items 35504/);
  assert.match(said, /Shop floor: operation_reports 2/);
  // And the loader says it that way, in both places: the refusal and the clearing it then does.
  const loader = read('scripts/load-nilkamal-realdata.mjs');
  assert.equal(
    [...loader.matchAll(/describeRows\(counts/g)].length,
    2,
    'the loader no longer names modules in both the refusal and the clearing',
  );
  assert.ok(
    !/already holds data \(\$\{counts\.join/.test(loader),
    'the loader still lists bare table names',
  );
});
