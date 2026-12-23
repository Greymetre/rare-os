// Loads the Nilkamal real-data test pack (all four mattress plants, 16-Dec-2026) into ONE existing
// company. Reference: `Nilkamal_RealData_Test_Pack_AllPlants_16Dec2026/00_READ_ME_FIRST_Vaibhav.md`.
// Input is that pack's `02_Normalised_Data` folder, whose CSVs already carry the ten import traps
// handled and every problem row tagged in `dq_flags`.
//
// This loader is ADDITIVE and single-tenant on purpose. The older scripts/load-nilkamal.mjs wipes
// every company to reproduce the frozen demo; that must never run on a server that carries other
// clients' data. Here, every statement is scoped to the one tenant named by --company, the tenant
// is looked up and never created, and nothing outside it is read or written.
//
// Run: docker compose run --rm --no-deps -v "$PWD/.local/nk-realdata:/data:ro" \
//        -v "$PWD/scripts/load-nilkamal-realdata.mjs:/app/scripts/load-nilkamal-realdata.mjs:ro" seed \
//        node scripts/load-nilkamal-realdata.mjs /data/02_Normalised_Data --company NILKAMAL_RD
// On a server add --on-server. The pack is client data under NDA: keep it off Git and off any
// third-party service.
import path from 'node:path';
import crypto from 'node:crypto';
import pg from 'pg';
import { applySections } from './nilkamal-sections.mjs';
import { mergeStock, stockQuantity } from './nilkamal-stock.mjs';
import { readCsv } from './nilkamal-csv.mjs';
import { tablesByModule, describeRows } from './schema-modules.mjs';

// ---------------------------------------------------------------- arguments

const [dir, ...flags] = process.argv.slice(2);
const flag = (n) => flags.includes(n);
const value = (n) => {
  const i = flags.indexOf(n);
  return i < 0 ? '' : (flags[i + 1] ?? '');
};
const company = value('--company');
const appUrl = process.env.APP_URL ?? '';
const local = /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(appUrl);

if (!dir || !company)
  throw Error(
    'Usage: node scripts/load-nilkamal-realdata.mjs <02_Normalised_Data> --company <CODE> [--replace-company-data] [--on-server]',
  );
// A server needs a second, explicit flag, as the older loader does. A dry run is exempt: it never
// opens the database, so it is safe to read the pack anywhere, including on a laptop with no
// APP_URL set at all.
if (!local && !flag('--on-server') && !flag('--dry-run'))
  throw Error(`Refused: APP_URL is ${appUrl || 'not set'}. On a server add --on-server.`);

// The extract date the pack tells us to plan on. Dates load as they are: unlike the frozen demo
// loader, nothing is shifted, because the pack's own answer key is stated against this date.
const AS_OF = '2026-08-06';
// Verbally supplied by Nilkamal; file A1 was never received. It is an assumption, not data.
const PURCHASE_LEAD_TIME_DAYS = 10;
// All 47,708 routing rows carry zero setup. Changeover comes from the machine master instead.
const UNTIMED_PLACEHOLDER_SECONDS = 0.001;

// The pack supplies no capacity master at all: "Work-centre/capacity master: shifts, hours,
// efficiency -- MISSING" (05_Reference_Analysis/Data_Assessment_29Jul2026.md, row B2). The oracle's
// answers are nevertheless stated against 24 h x 3 shifts x 85%, so that is what this loader writes,
// and the Assumption Register says in so many words that it is an assumption, not client data.
//
// Seven working days rather than six is not a choice either. The oracle's Reference_Conclusions
// row 23 states the capacity formula outright -- "machines x 24 h x 365 x 85% (e.g. Quilting
// 2 machines = 14,892 h/yr)", tolerance "Exact" -- and 2 x 24 x 365 x 0.85 is 14,892 to the hour.
// 365 days means every day is a working day. Its network figure agrees: "Quilting 44% network,
// 33,659 h idle" over 8 quilting machines is 163.2 h a day, so capacity of 60,105 h is 368 days.
// A six-day week would give about 315 days and 51,400 h, nowhere near either number.
//
// Without a default calendar no plant can be scheduled at all: loadPlantModel in
// packages/schema/schedule-db.mjs stops a plant that has none before the engine runs and records
// every open order as unscheduled, which reads on screen as a routing gap it is not.
const WORKING_DAYS = '1111111';
const SHIFTS = [
  ['A', '06:00', '14:00'],
  ['B', '14:00', '22:00'],
  // Crosses midnight. shiftSpan() in packages/engines/plant-model.mjs reads end <= start that way,
  // and the three spans then tile 24 hours exactly without overlapping.
  ['C', '22:00', '06:00'],
];
// The 85% of "24 h x 3 shifts x 85%" belongs to the machine, not to the calendar: capacity per day
// is dayMinutes x machines x efficiency / 100. The column's own default is 100, which would have
// quietly overstated every plant by a sixth.
const MACHINE_EFFICIENCY_PCT = 85;

// ---------------------------------------------------------------- reading

const CODE_RE = /^[A-Za-z0-9][A-Za-z0-9_./-]{0,39}$/;
const UNIT_RE = /^[A-Z0-9][A-Z0-9_.-]{0,19}$/;

const table = (name) => readCsv(path.join(dir, `${name}.csv`));
const num = (v) => {
  const n = Number(String(v ?? '').replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
};
const day = (v) => {
  const s = String(v ?? '').trim();
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
};
const uuid = () => crypto.randomUUID();
const col = (rows, f) => rows.map(f);

// Everything the load could not take is counted here and printed at the end, never dropped in
// silence. The pack's whole point is that the tool says "not supplied" instead of inventing.
const skipped = [];
const note = (what, rows, detail = '') => skipped.push({ what, rows, detail });

// ---------------------------------------------------------------- the model

console.log(`Reading ${dir} …`);
const rawItems = table('item_master');
const rawRouting = table('routing');
const rawMachines = table('machine_master');
const rawBom = table('bom');
const rawStock = table('stock_all_locations');
const rawStockMb52 = table('stock_plant_mb52_tranche1_SUPERSEDED');
const rawPo = table('open_purchase_orders');
const rawSo = table('open_sales_orders');
const rawProd = table('production_orders_open');
const rawSales = table('sales_invoice_lines');
const rawLocations = table('locations_lookup');

// ---- units -------------------------------------------------------------
// SAP base units as exported. One of them, `"2`, is not a unit code we can hold.
const unitRows = [...new Set(rawItems.map((r) => r.base_uom.toUpperCase()).filter(Boolean))].sort();
const units = unitRows.filter((u) => UNIT_RE.test(u));
const badUnits = unitRows.filter((u) => !UNIT_RE.test(u));
if (badUnits.length) note('units rejected (code shape)', badUnits.length, badUnits.join(', '));

// ---- sites ---------------------------------------------------------------
// The four mattress plants make things; the other locations only hold stock and sell. Demand is
// all-India, so every depot that appears in the invoice history has to exist as a site.
const PLANTS = ['1111', '1116', '1131', '1132'];
const named = new Map(rawLocations.map((r) => [r.code, r]));
const depotCodes = new Set(rawSales.map((r) => r.plant_or_depot).filter(Boolean));
const siteCodes = [...new Set([...named.keys(), ...depotCodes])].filter((c) => CODE_RE.test(c));
const unnamed = siteCodes.filter((c) => !named.has(c));
if (unnamed.length)
  note(
    'sites loaded without a name (no row in locations_lookup)',
    unnamed.length,
    `code used as the name: ${unnamed.join(', ')}`,
  );
const sites = siteCodes.map((code) => ({
  id: uuid(),
  code,
  // Never invent a label for a location the pack does not name.
  name: named.get(code)?.name || code,
  location: named.get(code)?.zone || '',
  // `sites.kind` (migration 055) is what stops a warehouse from being offered as a plant. Only
  // these four have routings, machines and production orders in the pack; the rest are depots,
  // stores and warehouses, and the screens that schedule or report work leave them out while the
  // demand and stock screens keep showing them. The list is PLANTS, not "whatever turned out to
  // have a routing": a plant whose routings failed to import is still a plant.
  kind: PLANTS.includes(code) ? 'plant' : 'depot',
}));
const siteId = new Map(sites.map((s) => [s.code, s.id]));

// One default calendar per plant. A depot gets none: it manufactures nothing, so it has no working
// time to state, and migration 056 would refuse it work anyway.
const calendars = PLANTS.map((code) => ({ id: uuid(), site: siteId.get(code) })).filter(
  (c) => c.site,
);
const calendarShifts = calendars.flatMap((c) =>
  SHIFTS.map(([name, start, finish], i) => ({ cal: c.id, seq: i + 1, name, start, finish })),
);

// ---- items ---------------------------------------------------------------
// Our items are tenant-scoped: one material code is one item, whichever plants carry it. That is
// also what the pack asks for, since BOM and routing have to be shared across plants by code.
const TYPE = {
  FERT: ['FG', 'MAKE'],
  HALB: ['SFG', 'MAKE'],
  ROH: ['RM', 'BUY'],
  HIBE: ['RM', 'BUY'],
  ERSA: ['RM', 'BUY'],
  VERP: ['RM', 'BUY'],
  UNBW: ['RM', 'BUY'],
  MOLD: ['RM', 'BUY'],
  ZNBW: ['RM', 'BUY'],
  ZCOM: ['RM', 'BUY'],
};
const itemBy = new Map();
const badCodes = [];
const unknownTypes = new Set();
let unitConflicts = 0;
for (const r of rawItems) {
  const code = r.material;
  if (!code) continue;
  if (!CODE_RE.test(code)) {
    badCodes.push(code);
    continue;
  }
  const kind = TYPE[r.material_type];
  if (!kind) {
    unknownTypes.add(r.material_type);
    continue;
  }
  const unit = r.base_uom.toUpperCase();
  if (!units.includes(unit)) continue;
  const seen = itemBy.get(code);
  if (!seen) {
    itemBy.set(code, {
      id: uuid(),
      code,
      name: (r.description || code).slice(0, 120),
      type: kind[0],
      make_buy: kind[1],
      unit,
      plants: new Set([r.plant]),
    });
  } else {
    seen.plants.add(r.plant);
    // A material that is FERT at one plant and HALB at another is made either way; keep the
    // first reading and say how many differed rather than choosing silently.
    if (seen.unit !== unit) unitConflicts++;
  }
}
const items = [...itemBy.values()];
if (badCodes.length)
  note(
    'items rejected (code shape: % + " or space)',
    new Set(badCodes).size,
    [...new Set(badCodes)].slice(0, 8).join(', '),
  );
if (unknownTypes.size)
  note(
    'items rejected (material type not mapped)',
    unknownTypes.size,
    [...unknownTypes].join(', '),
  );
if (unitConflicts)
  note('items whose base unit differs between plants', unitConflicts, 'first reading kept');

// Which plants produce a material: used to decide where a shared routing has to exist.
const producedAt = new Map();
for (const r of rawItems) {
  if (r.material_type !== 'FERT' && r.material_type !== 'HALB') continue;
  if (!itemBy.has(r.material)) continue;
  if (!producedAt.has(r.material)) producedAt.set(r.material, new Set());
  producedAt.get(r.material).add(r.plant);
}

// ---- resources -------------------------------------------------------------
// Changeover comes from the machine master, never from routing: all routing rows carry zero setup.
//
// The machine master names its stations in words ("Quilting"); routing addresses them by SAP work
// centre ("BQU02"). The pack supplies the bridge itself, so none of it is guessed: its seed
// builder, 06_Demo_Seed_Reference/build_seed_v7.py line 29, lists the sixteen station codes
// against operation numbers 10..160, and 06_Demo_Seed_Reference/machine_master.json lists the
// sixteen stations in that same order, position for position. A work centre's own plant letter
// varies (H Hosur, B Barjora, BH Bhiwandi, G Gurugram) but its last four characters are always
// one of these sixteen, at every plant, with nothing left over.
const STATION_CODES = [
  'BA02', // Bonnel Coiler & Assembly
  'PA02', // Pocket Coiler & Assembly
  'CL02', // Clinching
  'BO02', // Bonding
  'CU02', // Cutting
  'PD02', // Padding
  'QU02', // Quilting
  'EM02', // Embroidery
  'DE02', // Decorative
  'SE02', // Serging
  'HM02', // Handle Maker
  'PP02', // Panel Preparations
  'QP02', // Quilt pannel pasting
  'TE02', // Tape edge
  'RP02', // Roll Pack
  'IP02', // Inspection & Packing
];
// Station name -> code, taken from the machine master's own order at the first plant we meet.
const stationCode = new Map();
{
  const order = [];
  for (const r of rawMachines) if (!order.includes(r.work_station)) order.push(r.work_station);
  if (order.length !== STATION_CODES.length)
    throw Error(
      `The machine master holds ${order.length} stations; the pack's code table holds ${STATION_CODES.length}. The bridge between the two is no longer safe — re-read build_seed_v7.py before loading.`,
    );
  order.forEach((name, i) => stationCode.set(name, STATION_CODES[i]));
}
const resources = [];
const resourceId = new Map(); // `${plant}|${station code}` -> id
for (const r of rawMachines) {
  const site = siteId.get(r.plant);
  if (!site) continue;
  const code = stationCode.get(r.work_station);
  const id = uuid();
  resources.push({
    id,
    site,
    code,
    name: r.work_station.slice(0, 120),
    machines: Math.max(1, Math.round(num(r.machines) ?? 1)),
    changeover: Math.min(1440, Math.max(0, num(r.changeover_min) ?? 0)),
  });
  resourceId.set(`${r.plant}|${code}`, id);
}

// ---- BOMs -------------------------------------------------------------
// Our boms table is tenant-scoped, so sharing a BOM across plants by material code is what the
// schema already does. Where plants disagree on a parent, the longest explosion is kept.
const bomByParent = new Map();
let bomLinesDropped = 0;
for (const r of rawBom) {
  if (!itemBy.has(r.parent_material) || !itemBy.has(r.component)) {
    bomLinesDropped++;
    continue;
  }
  const qty = num(r.component_qty);
  if (qty === null || qty <= 0) {
    bomLinesDropped++;
    continue;
  }
  const key = `${r.parent_material}|${r.plant}`;
  if (!bomByParent.has(key)) bomByParent.set(key, { parent: r.parent_material, lines: [] });
  bomByParent.get(key).lines.push({ component: r.component, qty });
}
const bomChosen = new Map();
let bomPlantConflicts = 0;
for (const { parent, lines } of bomByParent.values()) {
  const seen = bomChosen.get(parent);
  if (!seen) bomChosen.set(parent, lines);
  else {
    bomPlantConflicts++;
    if (lines.length > seen.length) bomChosen.set(parent, lines);
  }
}
if (bomLinesDropped)
  note('BOM lines dropped (parent or component not an item, or no quantity)', bomLinesDropped);
if (bomPlantConflicts)
  note(
    'BOM parents defined at more than one plant',
    bomPlantConflicts,
    'longest explosion kept; our BOMs are shared across plants by code',
  );

// ---- routings -------------------------------------------------------------
// THE key design decision of this pack: a routing is shared across plants by material code.
// Own-plant-only routing covers 6-11% of volume at three of the four plants; borrowing lifts it
// to 48-75%. The operation rows stay exactly as exported; only where they apply changes.
const opsByMaterialPlant = new Map();
let untimedOps = 0;
let opsNoResource = 0;
for (const r of rawRouting) {
  if (!itemBy.has(r.material)) continue;
  const seconds = num(r.value_2_cycle_seconds);
  const minutes = num(r.cycle_min_per_unit_derived);
  // 25,152 rows hold 0.001 s, a placeholder. Those operations are untimed: they keep their place
  // in the sequence and their resource, and contribute no run time.
  const untimed = seconds === UNTIMED_PLACEHOLDER_SECONDS || minutes === null || minutes <= 0;
  if (untimed) untimedOps++;
  const key = `${r.material}|${r.plant}`;
  if (!opsByMaterialPlant.has(key)) opsByMaterialPlant.set(key, []);
  opsByMaterialPlant.get(key).push({
    sequence: Math.max(1, Math.round(num(r.operation_no) ?? num(r.counter) ?? 1)),
    // The plant letter in front varies; the last four characters are the station.
    station: r.work_center.slice(-4),
    text: (r.operation_text || r.work_center || 'Operation').slice(0, 120),
    minutes: untimed ? 0 : minutes,
    sourcePlant: r.plant,
  });
}
// Prefer a material's own plant, then Barjora (the best master data), then any plant.
const routingSource = new Map();
for (const [key, ops] of opsByMaterialPlant) {
  const [material, plant] = key.split('|');
  if (!routingSource.has(material)) routingSource.set(material, new Map());
  routingSource.get(material).set(plant, ops);
}
const routings = [];
let borrowed = 0;
let ownPlant = 0;
for (const [material, byPlant] of routingSource) {
  const makers = producedAt.get(material) ?? new Set(byPlant.keys());
  for (const plant of makers) {
    const site = siteId.get(plant);
    if (!site) continue;
    const from =
      (byPlant.has(plant) && plant) ||
      (byPlant.has('1116') && '1116') ||
      [...byPlant.keys()].sort()[0];
    const ops = byPlant.get(from);
    if (!ops?.length) continue;
    if (from === plant) ownPlant++;
    else borrowed++;
    const id = uuid();
    routings.push({
      id,
      site,
      item: material,
      borrowedFrom: from === plant ? '' : from,
      ops: ops.map((o, i) => {
        const res = resourceId.get(`${plant}|${o.station}`);
        if (!res) opsNoResource++;
        return { ...o, sequence: o.sequence || i + 1, resource: res ?? null };
      }),
    });
  }
}
if (untimedOps)
  note(
    'routing operations untimed (0.001 s placeholder, not a cycle time)',
    untimedOps,
    'left out: an operation with no run time cannot be stored as a measurement',
  );
if (opsNoResource)
  note('routing operations whose work centre is not in the machine master', opsNoResource);

// ---- stock -------------------------------------------------------------
// Quantity is Unrestricted, never Total Value, which is zero on every row. Which of the pack's
// two extracts answers for a plant and material is a rule, and it lives in `nilkamal-stock.mjs`
// with its reasons and its tests: A4 speaks first, the 22-Jul MB52 only fills A4's silences.
// Without it every component came back with no stock record at all, and LIVE held all 179
// operations of the published shift for materials.
const merged = mergeStock({
  a4: rawStock.map((r) => ({
    plant: r.plant_or_location,
    material: r.material,
    storageLocation: r.storage_location,
    qty: stockQuantity(r.unrestricted_qty),
  })),
  mb52: rawStockMb52.map((r) => ({
    plant: r.plant,
    material: r.material,
    storageLocation: r.storage_location,
    qty: stockQuantity(r.unrestricted_qty),
  })),
  knownPlant: (p) => siteId.has(p),
  knownItem: (m) => itemBy.has(m),
});

const stockLocationId = new Map();
const stockLocations = merged.locations.map((l) => {
  const id = uuid();
  stockLocationId.set(`${l.plant}|${l.code}`, id);
  return { id, site: siteId.get(l.plant), code: l.code, name: l.name };
});
const stockRows = merged.rows.map((r) => ({
  location: stockLocationId.get(`${r.plant}|${r.location}`),
  item: r.item,
  qty: r.qty,
  // The movement says which extract it came from. Until 21 Dec 2026 every row was labelled
  // "MB52 unrestricted stock", including the 7,585 that came from A4, so the ledger's own answer
  // to "where did this number come from" was wrong on most of its rows.
  reference: r.source === 'MB52' ? 'MB52 unrestricted stock (22-Jul)' : 'A4 unrestricted stock',
}));

if (merged.counts.a4Dropped)
  note('A4 stock rows dropped (location, material or quantity unusable)', merged.counts.a4Dropped);
if (merged.counts.mb52Dropped)
  note('MB52 stock rows dropped (plant or material unknown)', merged.counts.mb52Dropped);
if (merged.counts.fromMb52)
  note(
    'positions taken from the 22-Jul MB52 extract, because A4 names none for that plant and material',
    merged.counts.fromMb52,
    `${merged.counts.mb52Materials} material(s), two weeks older than the rest of this load`,
  );
if (merged.counts.a4ZeroOnly)
  note(
    'plant-material pairs A4 reports only at zero, loaded as a position that is known and empty',
    merged.counts.a4ZeroOnly,
    'the screens say "none in stock" about these, not "cannot validate" — that is the client\'s own answer, not a gap in it',
  );

// ---- suppliers and open purchase orders ----------------------------------
const suppliers = new Map();
const poLines = [];
let poDropped = 0;
for (const r of rawPo) {
  const site = siteId.get(r.plant);
  const due = day(r.delivery_date);
  const ordered = day(r.po_creation_date) ?? day(r.document_date);
  const qty = num(r.balance_qty);
  if (!site || !itemBy.has(r.material) || !due || !ordered || !qty || qty <= 0) {
    poDropped++;
    continue;
  }
  if (!CODE_RE.test(r.po_number) || !CODE_RE.test(r.vendor)) {
    poDropped++;
    continue;
  }
  if (!suppliers.has(r.vendor))
    suppliers.set(r.vendor, {
      id: uuid(),
      code: r.vendor,
      name: (r.vendor_name || r.vendor).slice(0, 120),
    });
  poLines.push({
    site,
    po: r.po_number,
    vendor: r.vendor,
    line: Math.max(1, Math.min(9999, Math.round(num(r.po_item) ?? 1))),
    item: r.material,
    qty,
    due,
    ordered,
  });
}
if (poDropped)
  note('open purchase order lines dropped (missing date, quantity or match)', poDropped);
const poByNo = new Map();
for (const l of poLines) {
  const key = `${l.site}|${l.po}`;
  if (!poByNo.has(key))
    poByNo.set(key, {
      id: uuid(),
      site: l.site,
      po: l.po,
      vendor: l.vendor,
      ordered: l.ordered,
      lines: [],
    });
  const head = poByNo.get(key);
  if (l.ordered < head.ordered) head.ordered = l.ordered;
  if (!head.lines.some((x) => x.line === l.line)) head.lines.push(l);
}

// ---- customers and the open sales order book -----------------------------
// 74 of 76 lines carry no delivery date. A promise date is not invented: those lines stay out and
// are reported, which is why order OTIF cannot be computed on this data.
const customers = new Map();
const soLines = [];
let soNoDate = 0;
let soDropped = 0;
for (const r of rawSo) {
  const site = siteId.get(r.plant);
  const ordered = day(r.order_date);
  const promise = day(r.delivery_date);
  const qty = num(r.balance_qty) ?? num(r.order_qty);
  if (!site || !itemBy.has(r.material) || !ordered || !qty || qty <= 0) {
    soDropped++;
    continue;
  }
  if (!promise) {
    soNoDate++;
    continue;
  }
  if (!CODE_RE.test(r.order_no) || !CODE_RE.test(r.customer_code)) {
    soDropped++;
    continue;
  }
  if (!customers.has(r.customer_code))
    customers.set(r.customer_code, {
      id: uuid(),
      code: r.customer_code,
      name: (r.customer_name || r.customer_code).slice(0, 120),
      city: (r.city || '').slice(0, 80),
    });
  soLines.push({
    site,
    order: r.order_no,
    customer: r.customer_code,
    line: Math.max(1, Math.min(9999, Math.round(num(r.line_no) ?? 1))),
    item: r.material,
    qty,
    ordered,
    promise: promise < ordered ? ordered : promise,
  });
}
if (soNoDate)
  note(
    'open sales order lines with no delivery date',
    soNoDate,
    'left out: a promise date is not invented, so order OTIF cannot be computed',
  );
if (soDropped) note('open sales order lines dropped (missing field or match)', soDropped);
const soByNo = new Map();
for (const l of soLines) {
  const key = `${l.site}|${l.order}`;
  if (!soByNo.has(key))
    soByNo.set(key, {
      id: uuid(),
      site: l.site,
      order: l.order,
      customer: l.customer,
      ordered: l.ordered,
      promise: l.promise,
      lines: [],
    });
  const head = soByNo.get(key);
  if (l.promise > head.promise) head.promise = l.promise;
  if (!head.lines.some((x) => x.line === l.line)) head.lines.push(l);
}

// ---- open production orders ----------------------------------------------
// 85.7% of the book was due before 01-Apr-2026 and was probably never closed in SAP. Only the
// orders still due on or after the extract date are loaded as live supply; the rest are counted.
const prodOrders = [];
let stale = 0;
let prodDropped = 0;
for (const r of rawProd) {
  const site = siteId.get(r.plant);
  const due = day(r.basic_finish);
  const qty = num(r.target_qty);
  if (!site || !itemBy.has(r.material) || !due || !qty || qty <= 0 || !CODE_RE.test(r.order_no)) {
    prodDropped++;
    continue;
  }
  if (due < AS_OF) {
    stale++;
    continue;
  }
  const start = day(r.basic_start);
  prodOrders.push({
    site,
    order: r.order_no,
    item: r.material,
    qty,
    start: start && start <= due ? start : null,
    due,
    type: (r.order_type || '').slice(0, 20),
  });
}
note(
  'open production orders left out as stale (due before the extract date)',
  stale,
  'listed as an exception, never loaded as live supply',
);
if (prodDropped) note('open production orders dropped (missing field or match)', prodDropped);

// ---- demand history -------------------------------------------------------
// All-India: 287,653 invoice lines over 64 depot codes, summed to one row per site, item and day.
const demand = new Map();
let demandDropped = 0;
let returnLines = 0;
for (const r of rawSales) {
  const site = siteId.get(r.plant_or_depot);
  const when = day(r.invoice_date);
  const qty = num(r.total_qty);
  if (!site || !itemBy.has(r.material) || !when || qty === null) {
    demandDropped++;
    continue;
  }
  if (qty < 0) returnLines++;
  const key = `${site}|${r.material}|${when}`;
  demand.set(key, (demand.get(key) ?? 0) + qty);
}
// A day whose returns outweigh its sales nets below zero, and quantity cannot be negative. Holding
// such a day at zero would quietly inflate the history: on this pack it adds 7,233 units, 1.03%,
// against an answer key that calls the total exact.
//
// So a leftover return is carried back to the day before it, for the same depot and material,
// because that is what a return is: a sale already counted is being given back. What no earlier
// sale can absorb is a return of something sold before the history window opens. That cannot be
// stored, so it is reported instead of being rounded away.
let nettedBack = 0;
let unplaceableReturns = 0;
const bySeries = new Map();
for (const [key, qty] of demand) {
  const [site, item, when] = key.split('|');
  const series = `${site}|${item}`;
  if (!bySeries.has(series)) bySeries.set(series, []);
  bySeries.get(series).push({ site, item, when, qty });
}
const demandRows = [];
for (const days of bySeries.values()) {
  // Newest first, so a negative moves to the day before it.
  days.sort((a, b) => (a.when < b.when ? 1 : a.when > b.when ? -1 : 0));
  let carry = 0;
  for (const d of days) {
    const net = d.qty + carry;
    if (net < 0) {
      if (d.qty >= 0) nettedBack++;
      d.qty = 0;
      carry = net;
    } else {
      d.qty = net;
      carry = 0;
    }
  }
  if (carry < 0) unplaceableReturns += -carry;
  demandRows.push(...days);
}
if (nettedBack) note('demand days whose returns were carried back to an earlier day', nettedBack);
if (unplaceableReturns)
  note(
    'returned units no earlier sale can absorb',
    Math.round(unplaceableReturns),
    'returns of goods sold before the history window opens; quantity cannot be negative, so they are reported, not stored',
  );
if (demandDropped) note('invoice lines dropped (depot, material or date unknown)', demandDropped);
note('invoice lines that are returns (netted against sales)', returnLines);

// ---------------------------------------------------------------- rows to write
// Derived before anything is written, so --dry-run can report exactly what a real run would load.

const bomHeads = [...bomChosen.entries()].map(([parent, lines]) => ({ id: uuid(), parent, lines }));
const bomLineRows = bomHeads.flatMap((b) =>
  b.lines.map((l, i) => ({ bom: b.id, line: i + 1, component: l.component, qty: l.qty })),
);
const opRows = routings.flatMap((r) => {
  const seen = new Set();
  return (
    r.ops
      // No resource: the work centre is not in the machine master. No minutes: the row held the
      // 0.001 s placeholder, and an operation with no run time cannot be stored, so it is left out
      // rather than written as a zero that would read like a measurement.
      .filter((o) => o.resource && o.minutes > 0)
      // SAP can export the same operation number twice for one material (different routing group).
      // The first reading wins; a second would break the one-sequence-per-routing rule.
      .filter((o) => !seen.has(o.sequence) && seen.add(o.sequence))
      .map((o) => ({
        routing: r.id,
        sequence: o.sequence,
        code: o.station,
        text: o.text,
        resource: o.resource,
        minutes: o.minutes,
      }))
  );
});
// A routing header with no operation left says nothing; it would read as "routed" on screen.
const routingsWithOps = new Set(opRows.map((o) => o.routing));
const emptyRoutings = routings.length - routingsWithOps.size;
if (emptyRoutings)
  note(
    'routing headers dropped (every operation untimed or off the machine master)',
    emptyRoutings,
    'a header with no operation would read as "routed" on screen',
  );
const routingRows = routings.filter((r) => routingsWithOps.has(r.id));
const supplierRows = [...suppliers.values()];
const poHeads = [...poByNo.values()];
const poLineRows = poHeads.flatMap((h) => h.lines.map((l) => ({ ...l, po: h.id })));
const customerRows = [...customers.values()];
const soHeads = [...soByNo.values()];
const soLineRows = soHeads.flatMap((h) => h.lines.map((l) => ({ ...l, head: h.id })));

// What the tool is standing on that the data did not supply. Each plant carries the same set,
// because the Assumption Register is read per plant.
const ASSUMPTIONS = [
  [
    'PURCHASE-LEAD-TIME',
    `Purchase lead time ${PURCHASE_LEAD_TIME_DAYS} days for every bought item. Supplied verbally by Nilkamal; file A1 (per-item lead time, MOQ, lot size) was never received.`,
  ],
  [
    'ROUTING-SHARED',
    'Routing is shared across plants by material code. Own-plant routing covers 6-11% of volume at Hosur, Bhiwandi and Farooknagar; borrowing lifts it to 48-75%.',
  ],
  [
    'CHANGEOVER-FROM-MACHINE-MASTER',
    'Changeover minutes come from the machine master. All 47,708 routing rows carry zero setup time, so routing cannot supply it.',
  ],
  [
    'UNTIMED-OPERATIONS',
    'Routing rows holding 0.001 s are a placeholder, not a cycle time. An operation with no run time is left out rather than stored as a zero, so a routing can cover only part of its material.',
  ],
  [
    'STALE-ORDERS-EXCLUDED',
    'Open production orders due before the extract date are not loaded as live supply. 85.7% of the SAP book was probably never closed (TECO).',
  ],
  [
    'NO-COSTED-BOM',
    'No costed BOM exists (file A3 was never received). Everything is in units, not rupees, except MB52 stock value.',
  ],
  [
    'ORDER-OTIF-NOT-COMPUTABLE',
    'The open sales order book is 76 lines and 74 carry no delivery date. Order OTIF cannot be computed; qualified demand comes from invoice history.',
  ],
  [
    'CAPACITY-BASIS',
    `Capacity is 24 hours a day in three 8-hour shifts, seven days a week, at ${MACHINE_EFFICIENCY_PCT}% machine efficiency. No work-centre capacity master was supplied (file B2: shifts, hours and efficiency are all missing), so none of this was measured. It is the basis the reference analysis was computed on, kept so the two agree.`,
  ],
  [
    'PLANNING-DATE-FIXED',
    `Planning runs on ${AS_OF}, the date the main tranche was extracted, not on today.`,
  ],
];
const BARJORA_ONLY = [
  [
    'LEAD-TIME-NOT-MEASURABLE',
    'Release-to-finish lead time cannot be measured at this plant: the export has no actual-finish column.',
  ],
];
const HOSUR_ONLY = [
  [
    'ROUTING-COVERAGE-CAVEAT',
    "Routing covers 48% of this plant's produced volume even after borrowing. The busiest-station reading is a direction, not a measurement.",
  ],
];

// Filled in by the write below; report() is defined out here and reads them.
let cleared = 0;
let granted = 0;

const n = (x) => x.toLocaleString('en-IN');
// Per plant, because the oracle's test log is read screen by screen AND plant by plant.
const PLANT_NAMES = {
  1111: 'Hosur',
  1116: 'Barjora',
  1131: 'Bhiwandi',
  1132: 'Farooknagar',
};
const perPlant = () => {
  const lines = ['  plant         routings  own  borrowed   ops   stock  prod orders  demand rows'];
  for (const plant of PLANTS) {
    const site = siteId.get(plant);
    if (!site) continue;
    const mine = routingRows.filter((r) => r.site === site);
    const mineIds = new Set(mine.map((r) => r.id));
    const ops = opRows.filter((o) => mineIds.has(o.routing)).length;
    const locs = new Set(stockLocations.filter((l) => l.site === site).map((l) => l.id));
    lines.push(
      [
        `  ${plant} ${(PLANT_NAMES[plant] ?? '').padEnd(12)}`,
        String(mine.length).padStart(5),
        String(mine.filter((r) => !r.borrowedFrom).length).padStart(5),
        String(mine.filter((r) => r.borrowedFrom).length).padStart(9),
        String(ops).padStart(7),
        String(stockRows.filter((s) => locs.has(s.location)).length).padStart(7),
        String(prodOrders.filter((o) => o.site === site).length).padStart(12),
        String(demandRows.filter((d) => d.site === site).length).padStart(13),
      ].join(''),
    );
  }
  return lines;
};
const report = (headline) =>
  [
    '',
    headline,
    `  cleared first        ${n(cleared)} rows of this company's old data (identity and access kept)`,
    `  sites                ${n(sites.length)}  (${n(
      sites.filter((s) => s.kind === 'plant').length,
    )} plants + ${n(
      sites.filter((s) => s.kind === 'depot').length,
    )} depots and stores, written as sites.kind)`,
    `  units                ${n(units.length)}`,
    `  items                ${n(items.length)}  (one per material code, shared across plants)`,
    `  resources            ${n(resources.length)}  (16 work stations x 4 plants)`,
    `  calendars            ${n(calendars.length)}  (24 h in 3 shifts, 7 days, ${MACHINE_EFFICIENCY_PCT}% efficiency)`,
    `  BOMs                 ${n(bomHeads.length)}  (${n(bomLineRows.length)} lines)`,
    `  routings             ${n(routingRows.length)}  (${n(routingRows.filter((r) => !r.borrowedFrom).length)} own plant, ${n(routingRows.filter((r) => r.borrowedFrom).length)} borrowed by material code)`,
    `  routing operations   ${n(opRows.length)}`,
    `  stock locations      ${n(stockLocations.length)}`,
    `  opening stock rows   ${n(stockRows.length)}`,
    `  suppliers            ${n(supplierRows.length)}`,
    `  open POs             ${n(poHeads.length)}  (${n(poLineRows.length)} lines)`,
    `  open sales orders    ${n(soHeads.length)}  (${n(soLineRows.length)} lines)`,
    `  production orders    ${n(prodOrders.length)}  (live supply only)`,
    `  demand history       ${n(demandRows.length)} rows from ${n(rawSales.length)} invoice lines`,
    `  demand units         ${n(Math.round(demandRows.reduce((t, d) => t + d.qty, 0)))}  (the pack's answer key says 699,533 net of returns)`,
    `  assumptions          ${n(ASSUMPTIONS.length)} per plant, plus 1 at Barjora and 1 at Hosur`,
    `  plant access         ${n(granted)} user-site rows given back (clearing took the old ones)`,
    '',
    'Per plant:',
    ...perPlant(),
    '',
    'Not loaded, and why:',
    ...skipped.map((s) => `  ${s.what}: ${n(s.rows)}${s.detail ? ` — ${s.detail}` : ''}`),
    '',
    `Planning is fixed on ${AS_OF}. Compare these counts with the pack's _load_report.json and`,
    "the oracle's Plant_Fact_Sheet before filling in Screen_Test_Log.",
  ].join('\n');

if (flag('--dry-run')) {
  console.log(report('Dry run: nothing was written. A real run would load:'));
  process.exit(0);
}

// ---------------------------------------------------------------- writing

const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
const q = (text, params) => db.query(text, params);
// Big arrays go to Postgres in pieces, so one statement never carries 200,000 parameters.
async function bulk(sql, rows, build, size = 4000) {
  for (let i = 0; i < rows.length; i += size) await q(sql, build(rows.slice(i, i + size)));
}

try {
  await q('BEGIN');
  await q('SELECT pg_advisory_xact_lock(421122)');

  const tenant = (await q('SELECT id,name FROM tenants WHERE code=$1', [company])).rows[0];
  if (!tenant)
    throw Error(
      `No company with code ${company}. Create it first (Platform → Companies); this loader never creates one.`,
    );
  const T = tenant.id;
  await q("SELECT set_config('app.tenant_id',$1,true)", [T]);

  // Refuse to load on top of data that is already there, unless told to replace it. Only ever
  // this one tenant's rows: no statement in this script mentions another.
  //
  // What gets cleared is worked out from the schema, not from a list kept by hand. A hand-written
  // list is the thing that goes stale: a later migration adds a table, nobody remembers to add it
  // here, and the load leaves rows behind that point at items and sites this run has replaced.
  // `trade_order_lines` is exactly that case already -- it references `items`, so clearing the
  // masters without clearing it leaves a broken foreign key behind.
  //
  // So: every table that carries a tenant_id is cleared, except the ones below, which are what
  // makes the company a company rather than what it holds.
  // What a company is born with: every function a trigger on `tenants` runs when a company is
  // created. A reload clears those rows like any other, so it has to run the same functions again.
  // `tests/loader.test.mjs` reads the migrations and fails if a trigger exists that is not here.
  const BORN_WITH = ['seed_shopfloor_reasons'];

  const KEEP = new Set([
    'tenants', // the company row itself
    'app_users', // the people who can sign in, the admin among them
    'roles',
    'role_permissions',
    'platform_admins',
    'mfa_exemptions', // an exemption is granted against a person, not against this data
    'audit_log', // the history of what was done, including this load
    'platform_audit',
  ]);
  const tenantTables = (
    await q(
      `SELECT table_name FROM information_schema.columns
       WHERE table_schema='public' AND column_name='tenant_id'
         AND table_name IN (SELECT table_name FROM information_schema.tables
                            WHERE table_schema='public' AND table_type='BASE TABLE')
       GROUP BY table_name ORDER BY table_name`,
    )
  ).rows
    .map((r) => r.table_name)
    .filter((t) => !KEEP.has(t));

  const counts = [];
  for (const t of tenantTables) {
    const n = Number(
      (await q(`SELECT count(*)::int AS n FROM ${t} WHERE tenant_id=$1`, [T])).rows[0].n,
    );
    if (n) counts.push({ table: t, rows: n });
  }
  // Named by module, not by table. `trade_customers 6` does not tell the person at the keyboard
  // that they are about to clear the Reach demo out of a company they are loading planning data
  // into -- which is exactly what happened on 17 December, to a live module, in silence.
  const byTable = counts.length ? await tablesByModule() : null;
  if (counts.length && !flag('--replace-company-data'))
    throw Error(
      `Company ${company} already holds data:\n${describeRows(counts, byTable)}\n` +
        `Add --replace-company-data to clear this company only, or load into an empty company. ` +
        `Clearing takes every module listed above, not only the one being loaded.`,
    );
  if (counts.length) {
    // Said out loud before it happens, by module, for the same reason the refusal is: the person
    // who typed --replace-company-data knows which module they are loading, not which ones the
    // company already holds.
    console.log(`Clearing this company's existing rows:\n${describeRows(counts, byTable)}`);
    // Replication role off, so the order of these deletes does not have to satisfy every foreign
    // key. Each one still names this tenant and only this tenant.
    await q("SET LOCAL session_replication_role = 'replica'");
    for (const t of tenantTables)
      cleared += (await q(`DELETE FROM ${t} WHERE tenant_id=$1`, [T])).rowCount ?? 0;
    await q("SET LOCAL session_replication_role = 'origin'");

    // Clearing is not creating. The clear-set above is derived from the schema, which is right --
    // but it therefore also takes the rows a company is *born with*, and nothing here puts those
    // back. `shopfloor_reasons` is seeded by a trigger on `tenants`, so a fresh company gets its
    // fifteen reasons and a reloaded one got none: an operator could not report a rejection or a
    // lot taken out of turn, because there was no reason to name. The same mistake as the working
    // calendar, which this loader also wiped and did not make.
    //
    // Re-seeding is the company's own definition run again, not a copy of it kept here. The
    // function matches by code, so a reason the company renamed keeps its wording and one it
    // switched off stays off -- `shopfloor_reasons` has no delete in the product at all, because
    // a reason already named in a written report must never leave the list, so `active=false` is
    // the only way out and the row is still there to be matched. Checked on a throwaway database:
    // fifteen after a reload, no duplicates, the edit and the switched-off row both survived.
    // Any later trigger on `tenants` must be re-run here too -- `tests/loader.test.mjs` fails if
    // one is added and this list is not.
    for (const seed of BORN_WITH) await q(`SELECT ${seed}($1)`, [T]);
  }

  console.log('Writing …');
  await bulk(
    "INSERT INTO sites(id,tenant_id,code,name,location,timezone,kind) SELECT s.id,$1,s.c,s.n,s.l,'Asia/Kolkata',s.k FROM unnest($2::uuid[],$3::text[],$4::text[],$5::text[],$6::text[]) AS s(id,c,n,l,k)",
    sites,
    (p) => [
      T,
      col(p, (s) => s.id),
      col(p, (s) => s.code),
      col(p, (s) => s.name),
      col(p, (s) => s.location),
      col(p, (s) => s.kind),
    ],
  );
  // The plant working time. Nothing above it can be scheduled without this.
  await q(
    `INSERT INTO calendars(id,tenant_id,site_id,code,name,working_days,is_default)
     SELECT c.id,$1,c.site,'NK24X3','24 hours, three shifts',$2,true
     FROM unnest($3::uuid[],$4::uuid[]) AS c(id,site)`,
    [T, WORKING_DAYS, calendars.map((c) => c.id), calendars.map((c) => c.site)],
  );
  await q(
    `INSERT INTO calendar_shifts(id,tenant_id,calendar_id,sequence,name,start_time,end_time,break_minutes)
     SELECT gen_random_uuid(),$1,s.cal,s.seq,s.name,s.start::time,s.finish::time,0
     FROM unnest($2::uuid[],$3::smallint[],$4::text[],$5::text[],$6::text[]) AS s(cal,seq,name,start,finish)`,
    [
      T,
      calendarShifts.map((s) => s.cal),
      calendarShifts.map((s) => s.seq),
      calendarShifts.map((s) => s.name),
      calendarShifts.map((s) => s.start),
      calendarShifts.map((s) => s.finish),
    ],
  );
  await q(
    'INSERT INTO units(id,tenant_id,code,name,decimals) SELECT gen_random_uuid(),$1,u,u,3 FROM unnest($2::text[]) AS u',
    [T, units],
  );
  await bulk(
    `INSERT INTO items(id,tenant_id,code,name,item_type,make_buy,base_unit_id)
     SELECT i.id,$1,i.code,i.name,i.kind,i.mb,u.id
     FROM unnest($2::uuid[],$3::text[],$4::text[],$5::text[],$6::text[],$7::text[]) AS i(id,code,name,kind,mb,unit)
     JOIN units u ON u.tenant_id=$1 AND u.code=i.unit`,
    items,
    (p) => [
      T,
      col(p, (i) => i.id),
      col(p, (i) => i.code),
      col(p, (i) => i.name),
      col(p, (i) => i.type),
      col(p, (i) => i.make_buy),
      col(p, (i) => i.unit),
    ],
  );
  await bulk(
    `INSERT INTO resources(id,tenant_id,site_id,code,name,resource_type,machine_count,changeover_minutes,efficiency_pct)
     SELECT r.id,$1,r.site,r.c,r.n,'MACHINE',r.m,r.co,$8
     FROM unnest($2::uuid[],$3::uuid[],$4::text[],$5::text[],$6::int[],$7::numeric[]) AS r(id,site,c,n,m,co)`,
    resources,
    (p) => [
      T,
      col(p, (r) => r.id),
      col(p, (r) => r.site),
      col(p, (r) => r.code),
      col(p, (r) => r.name),
      col(p, (r) => r.machines),
      col(p, (r) => r.changeover),
      MACHINE_EFFICIENCY_PCT,
    ],
  );

  // The shop floor's groups. A work centre with no section is invisible to every operator, so
  // these are built from the same list the demo uses rather than typed in by hand on each plant --
  // and built here, so a reload rebuilds them instead of quietly dropping them.
  const sectioned = await applySections(q, { tenantId: T, uuid });
  for (const r of sectioned)
    console.log(
      `  ${r.plant}: ${r.sectionsCreated} sections made, ${r.sectionsAlready} already there, ` +
        `${r.placed} work centres placed` +
        (r.unplaced.length ? `, NO SECTION FOR: ${r.unplaced.join(', ')}` : ''),
    );
  const orphans = sectioned.flatMap((r) => r.unplaced);
  if (orphans.length)
    console.log(
      `  ^ ${new Set(orphans).size} work centre code(s) have no section. Operators will not see ` +
        `them. Add them to SECTIONS in scripts/nilkamal-sections.mjs.`,
    );

  await bulk(
    `INSERT INTO boms(id,tenant_id,item_id,revision,effective_from)
     SELECT b.id,$1,i.id,'SAP','2024-01-01' FROM unnest($2::uuid[],$3::text[]) AS b(id,parent)
     JOIN items i ON i.tenant_id=$1 AND i.code=b.parent`,
    bomHeads,
    (p) => [T, col(p, (b) => b.id), col(p, (b) => b.parent)],
  );
  await bulk(
    `INSERT INTO bom_lines(id,tenant_id,bom_id,line_no,component_item_id,quantity,unit_id)
     SELECT gen_random_uuid(),$1,l.bom,l.n,i.id,l.qty,i.base_unit_id
     FROM unnest($2::uuid[],$3::int[],$4::text[],$5::numeric[]) AS l(bom,n,component,qty)
     JOIN items i ON i.tenant_id=$1 AND i.code=l.component`,
    bomLineRows,
    (p) => [
      T,
      col(p, (l) => l.bom),
      col(p, (l) => l.line),
      col(p, (l) => l.component),
      col(p, (l) => l.qty),
    ],
  );

  await bulk(
    `INSERT INTO routings(id,tenant_id,site_id,item_id,revision,effective_from)
     SELECT r.id,$1,r.site,i.id,'SAP','2024-01-01'
     FROM unnest($2::uuid[],$3::uuid[],$4::text[]) AS r(id,site,item)
     JOIN items i ON i.tenant_id=$1 AND i.code=r.item`,
    routingRows,
    (p) => [T, col(p, (r) => r.id), col(p, (r) => r.site), col(p, (r) => r.item)],
  );
  await bulk(
    `INSERT INTO routing_operations(id,tenant_id,routing_id,sequence,operation_code,description,resource_id,run_minutes_per_unit)
     SELECT gen_random_uuid(),$1,o.r,o.s,o.c,o.d,o.res,o.m
     FROM unnest($2::uuid[],$3::int[],$4::text[],$5::text[],$6::uuid[],$7::numeric[]) AS o(r,s,c,d,res,m)`,
    opRows,
    (p) => [
      T,
      col(p, (o) => o.routing),
      col(p, (o) => o.sequence),
      col(p, (o) => o.code),
      col(p, (o) => o.text),
      col(p, (o) => o.resource),
      col(p, (o) => o.minutes),
    ],
  );

  await bulk(
    `INSERT INTO stock_locations(id,tenant_id,site_id,code,name,location_type,nettable)
     SELECT l.id,$1,l.site,l.c,l.n,'STORES',true FROM unnest($2::uuid[],$3::uuid[],$4::text[],$5::text[]) AS l(id,site,c,n)`,
    stockLocations,
    (p) => [
      T,
      col(p, (l) => l.id),
      col(p, (l) => l.site),
      col(p, (l) => l.code),
      col(p, (l) => l.name),
    ],
  );
  await bulk(
    `INSERT INTO stock_movements(id,tenant_id,movement_no,site_id,location_id,item_id,movement_type,quantity,entered_quantity,entered_unit_id,movement_date,reference)
     SELECT gen_random_uuid(),$1,next_number('stock_movement'),l.site_id,s.loc,i.id,'OPENING',s.qty,s.qty,i.base_unit_id,$6::date,s.ref
     FROM unnest($2::uuid[],$3::text[],$4::numeric[],$5::text[]) WITH ORDINALITY AS s(loc,item,qty,ref,n)
     JOIN stock_locations l ON l.tenant_id=$1 AND l.id=s.loc
     JOIN items i ON i.tenant_id=$1 AND i.code=s.item
     ORDER BY s.n`,
    stockRows,
    (p) => [
      T,
      col(p, (s) => s.location),
      col(p, (s) => s.item),
      col(p, (s) => s.qty),
      col(p, (s) => s.reference),
      AS_OF,
    ],
    2000,
  );

  await bulk(
    `INSERT INTO suppliers(id,tenant_id,code,name,lead_time_days)
     SELECT s.id,$1,s.c,s.n,$5 FROM unnest($2::uuid[],$3::text[],$4::text[]) AS s(id,c,n)`,
    supplierRows,
    (p) => [
      T,
      col(p, (s) => s.id),
      col(p, (s) => s.code),
      col(p, (s) => s.name),
      PURCHASE_LEAD_TIME_DAYS,
    ],
  );
  await bulk(
    `INSERT INTO purchase_orders(id,tenant_id,site_id,po_no,supplier_id,order_date)
     SELECT p.id,$1,p.site,p.po,s.id,p.ordered
     FROM unnest($2::uuid[],$3::uuid[],$4::text[],$5::text[],$6::date[]) AS p(id,site,po,vendor,ordered)
     JOIN suppliers s ON s.tenant_id=$1 AND s.code=p.vendor`,
    poHeads,
    (p) => [
      T,
      col(p, (x) => x.id),
      col(p, (x) => x.site),
      col(p, (x) => x.po),
      col(p, (x) => x.vendor),
      col(p, (x) => x.ordered),
    ],
  );
  await bulk(
    `INSERT INTO purchase_order_lines(id,tenant_id,po_id,line_no,item_id,unit_id,unit_factor,quantity,due_date)
     SELECT gen_random_uuid(),$1,l.po,l.n,i.id,i.base_unit_id,1,l.qty,l.due
     FROM unnest($2::uuid[],$3::int[],$4::text[],$5::numeric[],$6::date[]) AS l(po,n,item,qty,due)
     JOIN items i ON i.tenant_id=$1 AND i.code=l.item`,
    poLineRows,
    (p) => [
      T,
      col(p, (l) => l.po),
      col(p, (l) => l.line),
      col(p, (l) => l.item),
      col(p, (l) => l.qty),
      col(p, (l) => l.due),
    ],
  );

  if (customerRows.length)
    await bulk(
      `INSERT INTO customers(id,tenant_id,code,name,customer_type,city)
       SELECT c.id,$1,c.c,c.n,'DISTRIBUTOR',c.city FROM unnest($2::uuid[],$3::text[],$4::text[],$5::text[]) AS c(id,c,n,city)`,
      customerRows,
      (p) => [
        T,
        col(p, (c) => c.id),
        col(p, (c) => c.code),
        col(p, (c) => c.name),
        col(p, (c) => c.city),
      ],
    );
  if (soHeads.length) {
    await bulk(
      `INSERT INTO sales_orders(id,tenant_id,site_id,order_no,customer_id,order_date,promise_date)
       SELECT o.id,$1,o.site,o.no,c.id,o.ordered,o.promise
       FROM unnest($2::uuid[],$3::uuid[],$4::text[],$5::text[],$6::date[],$7::date[]) AS o(id,site,no,cust,ordered,promise)
       JOIN customers c ON c.tenant_id=$1 AND c.code=o.cust`,
      soHeads,
      (p) => [
        T,
        col(p, (x) => x.id),
        col(p, (x) => x.site),
        col(p, (x) => x.order),
        col(p, (x) => x.customer),
        col(p, (x) => x.ordered),
        col(p, (x) => x.promise),
      ],
    );
    await bulk(
      `INSERT INTO sales_order_lines(id,tenant_id,order_id,line_no,item_id,quantity,promise_date)
       SELECT gen_random_uuid(),$1,l.o,l.n,i.id,l.qty,l.promise
       FROM unnest($2::uuid[],$3::int[],$4::text[],$5::numeric[],$6::date[]) AS l(o,n,item,qty,promise)
       JOIN items i ON i.tenant_id=$1 AND i.code=l.item`,
      soLineRows,
      (p) => [
        T,
        col(p, (l) => l.head),
        col(p, (l) => l.line),
        col(p, (l) => l.item),
        col(p, (l) => l.qty),
        col(p, (l) => l.promise),
      ],
    );
  }

  await bulk(
    `INSERT INTO production_orders(id,tenant_id,site_id,order_no,item_id,quantity,start_date,due_date,order_type,reference)
     SELECT gen_random_uuid(),$1,o.site,o.no,i.id,o.qty,o.start,o.due,o.kind,'SAP open production order'
     FROM unnest($2::uuid[],$3::text[],$4::text[],$5::numeric[],$6::date[],$7::date[],$8::text[]) AS o(site,no,item,qty,start,due,kind)
     JOIN items i ON i.tenant_id=$1 AND i.code=o.item`,
    prodOrders,
    (p) => [
      T,
      col(p, (o) => o.site),
      col(p, (o) => o.order),
      col(p, (o) => o.item),
      col(p, (o) => o.qty),
      col(p, (o) => o.start),
      col(p, (o) => o.due),
      col(p, (o) => o.type),
    ],
  );

  await bulk(
    `INSERT INTO demand_history(tenant_id,site_id,item_id,demand_date,quantity)
     SELECT $1,d.site,i.id,d.day,d.qty FROM unnest($2::uuid[],$3::text[],$4::date[],$5::numeric[]) AS d(site,item,day,qty)
     JOIN items i ON i.tenant_id=$1 AND i.code=d.item
     ON CONFLICT (tenant_id,site_id,item_id,demand_date) DO UPDATE SET quantity=demand_history.quantity+excluded.quantity`,
    demandRows,
    (p) => [
      T,
      col(p, (d) => d.site),
      col(p, (d) => d.item),
      col(p, (d) => d.when),
      col(p, (d) => d.qty),
    ],
    5000,
  );

  // The clock the pack tells us to plan on, so nothing reads as months late.
  await q(
    'INSERT INTO planning_state(tenant_id,as_of_date) VALUES($1,$2) ON CONFLICT (tenant_id) DO UPDATE SET as_of_date=excluded.as_of_date',
    [T, AS_OF],
  );
  // Every plant plans the same way; the four mattress plants get a policy row.
  await bulk(
    "INSERT INTO plant_planning(tenant_id,site_id,club_window_days,lead_time_basis,profile_day) SELECT $1,s,1,'PLANNED_LOAD',7 FROM unnest($2::uuid[]) AS s",
    PLANTS.map((p) => siteId.get(p)).filter(Boolean),
    (p) => [T, p],
  );

  for (const plant of PLANTS) {
    const site = siteId.get(plant);
    if (!site) continue;
    const rows = [
      ...ASSUMPTIONS,
      ...(plant === '1116' ? BARJORA_ONLY : []),
      ...(plant === '1111' ? HOSUR_ONLY : []),
    ];
    await q(
      'INSERT INTO planning_assumptions(tenant_id,site_id,code,note) SELECT $1,$2,a.c,a.n FROM unnest($3::text[],$4::text[]) AS a(c,n)',
      [T, site, rows.map((r) => r[0]), rows.map((r) => r[1])],
    );
  }

  // Site ids are made fresh on every load, so clearing took every plant assignment with it. The
  // company's own people -- the admin among them -- would sign in and see no plant at all. They get
  // every site back; narrowing it down again is an ordinary job for the admin in the app.
  granted = (
    await q(
      `INSERT INTO user_sites(tenant_id,user_id,site_id)
       SELECT $1,u.id,s.id FROM app_users u CROSS JOIN sites s
       WHERE u.tenant_id=$1 AND s.tenant_id=$1 AND u.active
       ON CONFLICT DO NOTHING`,
      [T],
    )
  ).rowCount;

  await q(
    "INSERT INTO audit_log(tenant_id,action,entity_type,entity_id,details) VALUES($1::uuid,'realdata.loaded','company',$1::text,$2)",
    [
      T,
      JSON.stringify({
        source: 'scripts/load-nilkamal-realdata.mjs',
        pack: 'Nilkamal_RealData_Test_Pack_AllPlants_16Dec2026',
        as_of: AS_OF,
        plants: PLANTS,
      }),
    ],
  );
  await q('COMMIT');

  console.log(
    report(
      `Loaded into company "${tenant.name}" (${company}); no other company was read or written.`,
    ),
  );
} catch (e) {
  await q('ROLLBACK');
  throw e;
} finally {
  await db.end();
}
