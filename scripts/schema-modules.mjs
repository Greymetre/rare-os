// Which module a table belongs to, read from the migration that created it.
//
// The loader refuses a company that already holds data and lists what it found. It used to list
// bare table names, so the refusal read `trade_customers 6` -- which says nothing at all to
// anybody who has not got the schema in their head, and in particular does not say "the Reach
// demo, which clearing will take with it". That is not a small difference: on 17 December a
// Nilkamal load into the one live company cleared Reach's data and orphaned its photos, and the
// warning that could have stopped it was printed, read, and understood by nobody.
//
// The module is not kept in a second list here. Every table is created by exactly one migration,
// and the migrations are named after their subject, so the repository already knows the answer;
// only the grouping of subjects into modules is written down, and `tests/loader.test.mjs` fails if
// a migration arrives whose subject no module claims.
import { readdir, readFile } from 'node:fs/promises';

// In order: the first pattern a migration's subject matches names its module. Access and company
// migrations are listed by name because their subjects are varied and there are no more of them
// coming; the other three are named by what the subject starts with, so a new `reach_` or
// `shift_` migration is claimed without anybody editing this.
export const MODULES = [
  [
    'Company, users and access',
    /^(foundation|access_management|companies|shared_identity_guard|membership_lookup_indexes|first_login_status|plants_platform_access|invitation_audit_lookup|action_permissions|admin_mfa|mfa_exemptions|remove_user|page_totals)$/,
  ],
  ['Reach (field sales)', /^(reach|expense|attendance|tour|outlet)_/],
  ['Shop floor', /^(shopfloor|shift|operation|machine|replan|slip)_/],
  [
    'Availability (planning)',
    /^(availability|item|plant|bom|demand|stock|material|purchase|nilkamal|schedule|planning|decisions|insert|materials|execution|raw|site|depot)/,
  ],
];

// The subject of a migration file: `034_reach_trade.sql` -> `reach_trade`.
export const subjectOf = (file) => file.replace(/^\d+_/, '').replace(/\.sql$/, '');

// The module that claims a subject, or null when none does. Null is a question for a person, not
// a default: a table nobody has placed is exactly the table a loader must not clear quietly.
export function moduleOfSubject(subject) {
  for (const [name, pattern] of MODULES) if (pattern.test(subject)) return name;
  return null;
}

// Every table the migrations create, with the module of the migration that created it. Tables are
// created once, so the first migration naming one owns it.
export async function tablesByModule(dir = 'db/migrations') {
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  const byTable = new Map();
  for (const file of files) {
    const sql = await readFile(`${dir}/${file}`, 'utf8');
    for (const m of sql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?([a-z_]+)/gi))
      if (!byTable.has(m[1]))
        byTable.set(m[1], { file, module: moduleOfSubject(subjectOf(file)) ?? 'Not yet placed' });
  }
  return byTable;
}

// The refusal's own sentence: what was found, named by module, in the order MODULES lists them so
// the reading is the same every time.
export function describeRows(rows, byTable) {
  const order = [...MODULES.map(([name]) => name), 'Not yet placed'];
  const groups = new Map();
  for (const { table, rows: n } of rows) {
    const module = byTable.get(table)?.module ?? 'Not yet placed';
    if (!groups.has(module)) groups.set(module, []);
    groups.get(module).push(`${table} ${n}`);
  }
  return order
    .filter((name) => groups.has(name))
    .map((name) => `  ${name}: ${groups.get(name).join(', ')}`)
    .join('\n');
}
