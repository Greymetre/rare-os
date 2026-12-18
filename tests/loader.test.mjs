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
