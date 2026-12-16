// AV-13.2 the lot slip: the piece of paper that travels with a lot through the floor. Pure rules
// — what gets a slip, what each slip says, and how slips fall onto printed sheets.
//
// A slip is **derived, never stored**. Everything on it is read back out of the approved shift
// revision that AV-13.1 froze, joined to the order and the item it came from. Printing records
// nothing, so a slip printed twice is the same slip, and a slip can never drift from the
// revision the floor is working to. (Reprints after a re-plan *are* recorded — that is AV-13.4,
// where the thing being tracked is "this lot was split and the old paper is now wrong", which is
// a fact about the plan and not about a printer.)

export const SLIPS_PER_SHEET = 4;

// Said to whoever asked to print, naming what to do rather than what failed.
export function slipProblems({ approval = null, slips = [] } = {}) {
  const problems = [];
  if (!approval) {
    problems.push('Approve a shift before printing its lot slips.');
    return problems;
  }
  if (!slips.length)
    problems.push(
      'No lot in this revision is released to a machine, so there is no slip to print.',
    );
  return problems;
}

// Where a lot goes, start to finish: the stations of every operation on its **parent** lot, in
// routing order, the same station named once however many operations it does.
//
// The material gate is deliberately not applied here. The gate decides which lot an operator is
// offered today; the route is where the lot is going, and an operator holding the paper should
// read the whole journey whether or not today's components are settled.
export function routeOf(jobs, parentLot) {
  const stations = new Map();
  for (const job of jobs)
    if (job.parent_lot === parentLot) stations.set(Number(job.sequence), job.resource_name);
  return [...stations.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, name]) => name)
    .join(' › ');
}

// One slip per lot, in the order the shift works them.
//
// Held lots get no paper. A slip is an instruction to work a lot, and AV-13.1 already keeps a
// held lot off every machine list; printing it would put a contradiction in somebody's hand.
// A planned start comes back from Postgres as a `Date`, and `String(date)` begins with the
// weekday -- so comparing two of them as text puts "Thu Dec 17" before "Wed Dec 16". The order
// then depends on which day of the week the plan happens to fall on, which is why it was right
// yesterday and wrong today. Compared as time, and an unreadable one sorts first rather than
// landing anywhere.
const startedAt = (value) => {
  const at = Date.parse(String(value ?? ''));
  return Number.isFinite(at) ? at : 0;
};

export function buildSlips(jobs = []) {
  const ordered = [...jobs].sort(
    (a, b) =>
      startedAt(a.planned_start) - startedAt(b.planned_start) ||
      String(a.lot_id).localeCompare(String(b.lot_id)) ||
      Number(a.sequence) - Number(b.sequence),
  );
  const slips = new Map();
  for (const job of ordered) {
    if (job.material_released !== true) continue;
    if (slips.has(job.lot_id)) continue;
    slips.set(job.lot_id, {
      lotId: job.lot_id,
      parentLot: job.parent_lot,
      // A lot whose ID is not its own parent is the remaining half of a lot somebody already
      // started. The slip has to say so, or the two halves get handed on as if each were whole.
      segment: job.lot_id !== job.parent_lot,
      sku: job.item_code,
      description: job.item_name,
      family: job.item_family || '',
      quantity: Number(job.quantity),
      orderNo: job.order_no,
      orderType: job.order_type || '',
      due: job.due_date,
      route: routeOf(jobs, job.parent_lot),
    });
  }
  return [...slips.values()];
}

// Four A6 slips to an A4 sheet. The last sheet is short rather than padded: a blank quarter is
// obvious to whoever is cutting, and a filler slip would not be.
export function slipSheets(slips = [], perSheet = SLIPS_PER_SHEET) {
  const sheets = [];
  for (let i = 0; i < slips.length; i += perSheet) sheets.push(slips.slice(i, i + perSheet));
  return sheets;
}

// What the footer of every slip on a sheet says. Kept with the rules because "which revision"
// is the whole point of the line: paper outlives the plan that produced it, and an operator
// holding a slip from an older revision needs to be able to see that at a glance.
export function slipFooter(approval, printedAt) {
  return `Printed ${printedAt} from the approved schedule · revision ${approval.revision}`;
}
