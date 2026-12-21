// Compares our shop-floor engines with the Nilkamal v16.14 operator-views demo (09-Dec-2026
// handover), on the demo's own Shift A walk-through.
//
// The Nilkamal rule is that every Availability milestone mirrors the demo and proves it with a
// parity check, and AV-13's plan names this one in section 5: run the sixteen-event walk-through
// and match its figures -- planned 12 = completed 1 + partly done 4 + not started 7, good 75,
// scrap 1. The demo computes those from its own book; this script hands the same approved jobs
// and the same operator entries to `packages/engines`, and prints what the two make of them.
//
// The demo runs in a plain `vm` with a stub DOM, exactly as its own checks do, so this needs no
// browser and touches no database. Nothing from the demo is written into the repository: the
// handover folder is client material and stays where it is.
//
//   node scripts/shopfloor-parity.mjs <handover folder>
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { operationKey, reported, tallies } from '../packages/engines/report.mjs';
import { lotProgress, shiftReport } from '../packages/engines/shiftreport.mjs';
import { SECTIONS } from './nilkamal-sections.mjs';

const handover = process.argv[2];
if (!handover) throw Error('Usage: node scripts/shopfloor-parity.mjs <handover folder>');
const html = path.resolve(handover, 'Demo_Build', 'RARE_OS_Nilkamal_v16_14_17Nov2026.html');

// The demo's own harness, in ESM: the page's first script block, run in a context whose DOM does
// nothing. `renderAll` is stubbed out after boot for the same reason the demo's checks stub it --
// drawing is not what is being compared.
function boot(file) {
  const page = readFileSync(file, 'utf8');
  const source = page
    .slice(page.indexOf('<script>') + 8, page.indexOf('</script>'))
    .replace(/CTX\.signedIn = !!CTX\.user;\s*renderAll\(\);\s*$/, 'CTX.signedIn = false;');
  const el = {
    focus() {},
    scrollIntoView() {},
    style: {},
    classList: { add() {}, remove() {}, toggle() {} },
    appendChild() {},
    setAttribute() {},
    addEventListener() {},
    insertAdjacentHTML() {},
    querySelector() {
      return this;
    },
    querySelectorAll() {
      return [];
    },
  };
  const store = new Map();
  const context = {
    document: {
      createElement: () => ({ ...el }),
      head: el,
      body: el,
      getElementById: () => el,
      querySelector: () => el,
      querySelectorAll: () => [],
      addEventListener() {},
    },
    localStorage: {
      setItem: (k, v) => store.set(k, v),
      getItem: (k) => store.get(k) ?? null,
      removeItem: (k) => store.delete(k),
    },
    navigator: {},
    location: {},
    setTimeout() {},
    clearTimeout() {},
    console,
    Date,
    Math,
    JSON,
    Intl,
    performance: { now: () => 0 },
  };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(source, context, { timeout: 60000 });
  const run = (code) => vm.runInContext(code, context, { timeout: 300000 });
  run('renderAll=()=>{}');
  return run;
}

const run = boot(html);
run('sfLoadFixture()');
// Sixteen events is the whole walk-through: approve, the slips, the WIP it starts from, the
// operator entries, the machine going down and the shift closing.
run('for (let i = 0; i < 16; i++) sfNextEvent()');

const demo = run(`(() => {
  const book = sfBook(), report = sfReport(), shift = sfShift();
  return {
    shift,
    jobs: book.approved.jobs,
    records: book.records,
    ends: book.events.filter((e) => e.type === 'end' && e.time >= shift.start && e.time <= shift.end),
    report: {
      planned: report.planned,
      completed: report.completed,
      partial: report.partial,
      notStarted: report.notStarted,
      good: report.confirmation.reduce((n, x) => n + x.good, 0),
      scrap: report.confirmation.reduce((n, x) => n + x.scrap, 0),
      rejections: report.rejections,
    },
    lots: report.lots,
  };
})()`);

// The demo's shift report is about the lots **released and planned to start before the shift
// ends**, and it judges each of them on every operation of its route, not only the ones inside
// the window. Both halves of that are mirrored here rather than guessed at.
const inShift = demo.jobs.filter((j) => j.released && j.start < demo.shift.end);
const parents = new Set(inShift.map((j) => j.parent));
const ours = demo.jobs
  .filter((j) => parents.has(j.parent))
  .map((j) => ({
    lot_id: j.lotId,
    parent_lot: j.parent,
    sequence: j.pos,
    operation_code: j.op,
    quantity: j.qty,
    material_released: j.released === true,
    planned_start: new Date(j.start),
    planned_finish: new Date(j.finish),
    resource_id: j.st,
    machine: Number(String(j.machine).split('/')[1] ?? 1),
    demoKey: j.key,
  }));

// Two tallies, because the demo keeps two questions apart and so do we. What an operation has
// *ever* been given decides whether it is finished (the fixture's opening WIP counts); what came
// off the machines *during this shift* is what the shift is confirmed on. Both go through our own
// `tallies`, so the figures below are this engine's reading of the demo's entries and not a second
// sum of the demo's own.
const sequenceOf = new Map(ours.map((j) => [j.demoKey, j.sequence]));
const everTotals = tallies(
  ours
    .filter((j) => demo.records[j.demoKey])
    .map((j) => ({
      lot_id: j.lot_id,
      sequence: j.sequence,
      good_quantity: demo.records[j.demoKey].good,
      reject_quantity: demo.records[j.demoKey].reject,
    })),
);
const shiftTotals = tallies(
  demo.ends.map((e) => ({
    lot_id: e.lotId,
    sequence: sequenceOf.get(e.key),
    good_quantity: e.good,
    reject_quantity: e.reject,
  })),
);

// A lot the demo calls "partly done" is one that has an entry against any of its operations and
// is not finished; "not started" is one with no entry at all. Our own engine answers the same
// question per operation (`operationState`) and per lot (`lotProgress` -> `done`), so the lot
// states are read off those rather than restated here.
const progress = lotProgress({ jobs: ours, totals: everTotals, now: demo.shift.end });
// What this shift is confirmed on, read by the same engine that draws the Shift report screen.
// Every operation of those lots is handed over, not only the ones planned to start inside the
// window: the walk-through reports two operations **ahead of** their planned start, and an entry
// is recorded against the operation it was made on, not against the hour the plan expected it.
// Our own approval holds the shift's jobs for exactly that reason.
const confirmed = shiftReport({ jobs: ours, totals: shiftTotals });
const startedLots = new Set(
  ours
    .filter((j) => reported(everTotals, j) > 0 || demo.records[j.demoKey])
    .map((j) => j.parent_lot),
);
const done = new Set(progress.lots.filter((l) => l.done).map((l) => l.parentLot));
const mine = {
  planned: progress.lots.length,
  completed: done.size,
  partial: [...startedLots].filter((id) => !done.has(id)).length,
  notStarted: progress.lots.filter((l) => !startedLots.has(l.parentLot)).length,
  good: confirmed.totals.good,
  scrap: confirmed.totals.reject,
};
// Read back through our own engine, so the figures above are not the only thing being compared:
// the operation states have to add up to the plan, which is the rule the screen is built on.
const operations = shiftReport({ jobs: ours, totals: everTotals });

const rows = [
  ['lots planned in the shift', demo.report.planned, mine.planned],
  ['lots completed', demo.report.completed, mine.completed],
  ['lots partly done', demo.report.partial, mine.partial],
  ['lots not started', demo.report.notStarted, mine.notStarted],
  ['good entered in the shift', demo.report.good, mine.good],
  ['scrap entered in the shift', demo.report.scrap, mine.scrap],
];
let bad = 0;

// The seven sections, before any figure. Our `scripts/nilkamal-sections.mjs` copies the demo's
// SF_SECTIONS, and a copy is only as good as the check that it still matches. If the demo ever
// renames a group or moves a work centre, this is where it surfaces -- not months later on a
// tablet where an operator cannot find their lane.
{
  const theirs = run('JSON.stringify(SF_SECTIONS)');
  const demoSections = JSON.parse(theirs).map(([name, codes]) => ({ name, codes }));
  const ours = SECTIONS.map((x) => ({ name: x.name, codes: x.codes }));
  const show = (list) => list.map((x) => `${x.name} [${x.codes.join(' ')}]`);
  const same = JSON.stringify(show(demoSections)) === JSON.stringify(show(ours));
  console.log(
    `Sections: demo ${demoSections.length}, ours ${ours.length} -- ${same ? 'identical, in the same order' : 'DIFFER'}`,
  );
  if (!same) {
    bad += 1;
    for (let i = 0; i < Math.max(demoSections.length, ours.length); i++) {
      const a = show(demoSections)[i] ?? '(none)';
      const b = show(ours)[i] ?? '(none)';
      if (a !== b) console.log(`  ${i + 1}. demo: ${a}\n     ours: ${b}`);
    }
  }
}

console.log(
  `Shift A walk-through — ${new Date(demo.shift.start).toISOString()} to ${new Date(demo.shift.end).toISOString()}`,
);
console.log(''.padEnd(34) + 'demo'.padStart(8) + 'ours'.padStart(8));
for (const [label, a, b] of rows) {
  const same = a === b;
  if (!same) bad += 1;
  console.log(
    label.padEnd(34) +
      String(a).padStart(8) +
      String(b).padStart(8) +
      (same ? '' : '   <-- differs'),
  );
}
console.log(
  `\nThe three lot states add back to the plan: ${
    mine.completed + mine.partial + mine.notStarted === mine.planned ? 'yes' : 'NO'
  }`,
);
console.log(
  `Our operation reading of the same revision: ${operations.totals.planned} planned = ` +
    `${operations.totals.completed} completed + ${operations.totals.partlyDone} partly done + ` +
    `${operations.totals.notStarted} not started` +
    (operations.totals.completed + operations.totals.partlyDone + operations.totals.notStarted ===
    operations.totals.planned
      ? ''
      : '   <-- does not add up'),
);
console.log(
  `Entries this shift: good ${mine.good}, scrap ${mine.scrap}. ` +
    `"Good" is a sum over routing operations of the same lots, not finished mattresses.`,
);
console.log(`Rejections by machine and reason: ${JSON.stringify(demo.report.rejections)}`);
if (shiftTotals.size === 0) console.log('No entries fell inside the shift window.');
if (bad) {
  console.error(`\n${bad} figure(s) differ.`);
  process.exit(1);
}
console.log('\nEvery figure matches the demo.');
