import type { KindInfo } from './master-table';

// The module's own menu: the two engines of the handover with their screens, then everything the
// demo keeps in its Masters module. Pure, so the shell can draw it in the sidebar.
//
// It sits in a file of its own, without JSX, for the same reason the schedule's clock does: a rule
// the screens are drawn by is worth a test of its own, and the shell needs one answer from it that
// the module itself never asks -- which rights open Availability at all. The sidebar used to carry
// its own hand-written list for that, and when AV-13 gave the shop floor a group the list was not
// touched, so an operator holding `shopfloor.report` could be posted to a section and still never
// see the module their one screen lives in. `availabilityDoor` is derived from these same lists, so
// a screen added with a new right opens the door by itself.

const ORDER = ['items', 'suppliers', 'item_suppliers', 'customers', 'unit_conversions'];
// Masters that belong to the floor rather than to planning. They sit in the Shop floor group
// and carry its permission, so a supervisor keeps the reason lists without being handed the
// planning masters -- the same split Reach already makes for its field masters.
const FLOOR_MASTERS = ['shopfloor_reasons'];

const labelsOf = (kinds: KindInfo[], list: string[]) =>
  list.map((k) => kinds.find((x) => x.kind === k)?.label).filter(Boolean) as string[];

// The four groups, each screen with the permission its screen needs, so a menu never offers what a
// person cannot open. Masters the catalogue names are added where they belong; with no catalogue
// yet (the door asks this question before anything is loaded) the static screens answer alone, and
// every right a catalogue entry could carry is already named by one of them.
function screens(kinds: KindInfo[]) {
  // The menu follows the Nilkamal simulation handover (21-Sep-2026): Availability is two engines,
  // Scheduling & Execution (TOC / DBR) and Materials Planning (DDMRP), with the demo's own screen
  // names. Everything the demo keeps in its Masters module sits in the third group here.
  const SCHEDULING: [string, string][] = [
    ['Overview', 'planning.read'],
    ['Capacity & Changeover', 'masters.read'],
    ['Product Routing', 'masters.read'],
    ['Changeover Simulator', 'planning.read'],
    ['Scheduler', 'planning.read'],
    ['Resource Load Graph', 'planning.read'],
    ['Buffer Board & Exceptions', 'planning.read'],
    ['Gantt View', 'planning.read'],
    ['Lead Time Reality', 'planning.read'],
    ['Release Schedule', 'planning.read'],
    ['Insert an order', 'planning.read'],
    ['Order OTIF', 'planning.read'],
    ['Execution Loop', 'planning.read'],
    ['Master-Data Audit', 'planning.read'],
    ['Work Orders & Downtime', 'planning.read'],
    ['Club / date scenarios', 'planning.read'],
    ['Pending Orders to Plan', 'planning.read'],
  ];
  const MATERIALS: [string, string][] = [
    ['Materials Overview', 'planning.read'],
    ['Stock & Service', 'inventory.read'],
    ['Recommended Buffers', 'planning.read'],
    ['Planning Priorities', 'planning.read'],
    ['Workbench', 'planning.read'],
    ['Demand History', 'orders.read'],
    ['Buffer vs MTO', 'planning.read'],
    ['Month Shape', 'planning.read'],
    ['Target Mode', 'planning.read'],
    ['Events & Seasons', 'planning.read'],
    ['Scheme Intake', 'planning.read'],
    ['Space Mode', 'planning.read'],
    ['Material expedites', 'planning.read'],
    ['Proposed Orders', 'purchase.read'],
    ['Alerts', 'planning.read'],
    ['Parts & Buffer Profiles', 'planning.read'],
    ['Buffers & POs', 'purchase.read'],
    ['Assumptions', 'planning.read'],
  ];
  // AV-13: the shop floor is its own group because its reader is not the planner. An operator
  // opens one screen on a tablet in a section; a planner never does.
  const SHOPFLOOR: [string, string][] = [
    ['Shift schedule', 'shopfloor.confirm|shopfloor.read'],
    ['Live floor', 'shopfloor.supervise|shopfloor.confirm|shopfloor.read'],
    ['My machine', 'shopfloor.report'],
    ['Machine stops', 'shopfloor.supervise|shopfloor.read'],
    ['Re-plan requests', 'shopfloor.confirm|shopfloor.read'],
    ['Shift report', 'shopfloor.supervise|shopfloor.confirm|shopfloor.read'],
    ['Remakes & exceptions', 'shopfloor.supervise|shopfloor.read'],
    ['Shop floor sections', 'shopfloor.sections|shopfloor.read'],
    ['Section postings', 'shopfloor.sections'],
    ...labelsOf(kinds, FLOOR_MASTERS).map(
      (label) => [label, 'shopfloor.sections|shopfloor.read'] as [string, string],
    ),
  ];
  const MASTERS: [string, string][] = [
    ['Readiness', 'masters.read'],
    ['Units', 'masters.read'],
    ...labelsOf(kinds, ORDER).map((label) => [label, 'masters.read'] as [string, string]),
    ['Calendars', 'masters.read'],
    ['BOMs', 'masters.read'],
    ['Stock locations', 'masters.read'],
    ['Stock', 'inventory.read'],
    ['Customer orders', 'orders.read'],
    ['Production orders', 'orders.read'],
    ['Purchase orders', 'purchase.read'],
    ['Plant planning', 'planning.read'],
    ['Network', 'planning.read'],
    ['Imports', 'masters.read'],
    ['File import', 'masters.read'],
  ];
  return { SCHEDULING, MATERIALS, SHOPFLOOR, MASTERS };
}

// Every right that opens at least one Availability screen, written the way a route and the sidebar
// both read an alternative: `a|b` means either will do. A right that opens a screen must open the
// module too, or the screen is behind a door its holder cannot reach.
export const availabilityDoor = [
  ...new Set(
    Object.values(screens([]))
      .flat()
      .flatMap(([, p]) => p.split('|')),
  ),
].join('|');

export const opensAvailability = (permissions: string[]) =>
  availabilityDoor.split('|').some((p) => permissions.includes(p));

export function availabilityMenu(permissions: string[], kinds: KindInfo[]) {
  const has = (p: string) => p.split('|').some((one) => permissions.includes(one));
  const { SCHEDULING, MATERIALS, SHOPFLOOR, MASTERS } = screens(kinds);
  const allowed = (list: [string, string][]) => list.filter(([, p]) => has(p)).map(([t]) => t);
  // Screens that work on one plant show the plant picker above them.
  const companyWide = new Set<string>([
    'Units',
    'BOMs',
    'Imports',
    'File import',
    'Network',
    'Parts & Buffer Profiles',
    ...labelsOf(kinds, ORDER),
    ...labelsOf(kinds, FLOOR_MASTERS),
  ]);
  // Screens that only mean something where there are machines. The TOC/DBR engine schedules work
  // and the shop floor reports it, so neither can run at a warehouse; readiness, plant planning and
  // production orders are the three masters screens in the same position. Everything else -- the
  // whole DDMRP side, stock, customer and purchase orders -- works at a depot too, because a depot
  // holds stock and sees demand, so those keep the full site list.
  const plantOnly = new Set<string>([
    ...SCHEDULING.map(([t]) => t),
    ...SHOPFLOOR.map(([t]) => t),
    'Readiness',
    'Plant planning',
    'Production orders',
    // A calendar states a plant's working time, and a depot has none: its one use is to let the
    // scheduler run, and migration 056 refuses a depot the work that would need one. Left out of
    // this list at first, which let a calendar be built against a warehouse where it could never
    // be read.
    'Calendars',
  ]);
  // A group with nothing in it is left out rather than drawn empty: the sidebar makes a group's
  // heading a button that opens its first screen, and an empty heading opened no screen at all.
  const groups: [string, string, string[]][] = (
    [
      ['Scheduling & Execution', 'TOC / DBR engine', allowed(SCHEDULING)],
      ['Materials Planning', 'DDMRP engine', allowed(MATERIALS)],
      ['Shop floor', 'who reports which lane', allowed(SHOPFLOOR)],
      ['Masters & setup', 'one dataset behind every screen', allowed(MASTERS)],
    ] as [string, string, string[]][]
  ).filter(([, , list]) => list.length > 0);
  return { groups, companyWide, plantOnly, order: ORDER };
}
