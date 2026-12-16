import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SLIPS_PER_SHEET,
  buildSlips,
  routeOf,
  slipFooter,
  slipProblems,
  slipSheets,
} from '../packages/engines/slip.mjs';

// One frozen job of an approved revision, as `shift_jobs` joined to its order and item.
const job = (over = {}) => ({
  parent_lot: 'WO1',
  lot_id: 'WO1',
  sequence: 10,
  resource_name: 'Cutting',
  quantity: '60',
  planned_start: '2026-12-10T06:00:00.000Z',
  material_released: true,
  gate_reason: '',
  item_code: 'FG1',
  item_name: 'Pocket spring mattress',
  item_family: 'Mattress',
  order_no: 'WO1',
  order_type: 'PCMT',
  due_date: '2026-12-12',
  ...over,
});

test('a lot gets one slip however many operations it has', () => {
  const slips = buildSlips([
    job({ sequence: 10, resource_name: 'Cutting' }),
    job({ sequence: 20, resource_name: 'Quilting' }),
    job({ sequence: 30, resource_name: 'Packing' }),
  ]);
  assert.equal(slips.length, 1);
  assert.equal(slips[0].lotId, 'WO1');
  assert.equal(slips[0].quantity, 60);
  assert.equal(slips[0].sku, 'FG1');
  assert.equal(slips[0].description, 'Pocket spring mattress');
  assert.equal(slips[0].family, 'Mattress');
  assert.equal(slips[0].orderType, 'PCMT');
  assert.equal(slips[0].due, '2026-12-12');
  assert.equal(slips[0].segment, false);
});

test('a lot held for materials gets no paper at all', () => {
  const slips = buildSlips([
    job({ lot_id: 'WO1', parent_lot: 'WO1' }),
    job({
      lot_id: 'WO2',
      parent_lot: 'WO2',
      order_no: 'WO2',
      material_released: false,
      gate_reason: 'Cannot validate materials',
    }),
  ]);
  assert.deepEqual(
    slips.map((s) => s.lotId),
    ['WO1'],
  );
});

test('the route is every station of the parent lot in routing order, named once', () => {
  const jobs = [
    job({ sequence: 30, resource_name: 'Packing' }),
    job({ sequence: 10, resource_name: 'Cutting' }),
    job({ sequence: 20, resource_name: 'Quilting' }),
    // The same station twice in a routing is still one step on the paper.
    job({ sequence: 40, resource_name: 'Packing' }),
    // Another lot's stations must not leak into this route.
    job({ lot_id: 'WO2', parent_lot: 'WO2', sequence: 10, resource_name: 'Taping' }),
  ];
  assert.equal(routeOf(jobs, 'WO1'), 'Cutting › Quilting › Packing › Packing');
  assert.equal(routeOf(jobs, 'WO2'), 'Taping');
});

test('the route shows the whole journey even where the material gate holds an operation', () => {
  // The gate decides what a machine is offered today. It is not an edit to the routing, so the
  // paper in an operator's hand still has to say where the lot goes next.
  const jobs = [
    job({ sequence: 10, resource_name: 'Cutting' }),
    job({ sequence: 20, resource_name: 'Quilting', material_released: false }),
  ];
  assert.equal(routeOf(jobs, 'WO1'), 'Cutting › Quilting');
  assert.equal(buildSlips(jobs)[0].route, 'Cutting › Quilting');
});

test('a split lot says so, and names the batch it has to rejoin', () => {
  const slips = buildSlips([job({ lot_id: 'WO1~R1', parent_lot: 'WO1' })]);
  assert.equal(slips[0].segment, true);
  assert.equal(slips[0].parentLot, 'WO1');
  assert.equal(slips[0].lotId, 'WO1~R1');
});

test('slips are printed in the order the shift works them', () => {
  const slips = buildSlips([
    job({ lot_id: 'C', parent_lot: 'C', planned_start: '2026-12-10T09:00:00.000Z' }),
    job({ lot_id: 'A', parent_lot: 'A', planned_start: '2026-12-10T06:00:00.000Z' }),
    job({ lot_id: 'B', parent_lot: 'B', planned_start: '2026-12-10T07:30:00.000Z' }),
  ]);
  assert.deepEqual(
    slips.map((s) => s.lotId),
    ['A', 'B', 'C'],
  );
});

test('four slips to an A4 sheet, and the last sheet is short rather than padded', () => {
  const slips = Array.from({ length: 6 }, (_, i) => ({ lotId: 'L' + i }));
  const sheets = slipSheets(slips);
  assert.equal(SLIPS_PER_SHEET, 4);
  assert.equal(sheets.length, 2);
  assert.equal(sheets[0].length, 4);
  assert.equal(sheets[1].length, 2);
  assert.deepEqual(slipSheets([]), []);
});

test('nothing to print is said as what to do next', () => {
  assert.deepEqual(slipProblems({ approval: null, slips: [] }), [
    'Approve a shift before printing its lot slips.',
  ]);
  const held = slipProblems({ approval: { revision: 1 }, slips: [] });
  assert.equal(held.length, 1);
  assert.match(held[0], /released to a machine/);
  assert.deepEqual(slipProblems({ approval: { revision: 1 }, slips: [{ lotId: 'A' }] }), []);
});

test('every slip of one printing carries the same revision and stamp', () => {
  const footer = slipFooter({ revision: 3 }, '2026-12-10 07:15');
  assert.match(footer, /revision 3$/);
  assert.match(footer, /^Printed 2026-12-10 07:15 from the approved schedule/);
});

test('a slip takes its quantity from the earliest operation in time, not in weekday order', () => {
  // Postgres hands a planned start back as a `Date`, whose text begins with the weekday. Sorted
  // as text, "Thu Dec 17" lands before "Wed Dec 16", so a lot that runs over midnight gets its
  // slip quantity off the wrong operation -- and only on the days of the week where the names
  // happen to sort the wrong way, which is how this survived a green suite.
  const slips = buildSlips([
    job({ sequence: 20, quantity: '58', planned_start: new Date('2026-12-17T02:00:00.000Z') }),
    job({ sequence: 10, quantity: '60', planned_start: new Date('2026-12-16T22:00:00.000Z') }),
  ]);
  assert.equal(slips.length, 1);
  assert.equal(slips[0].quantity, 60);

  // And the same two rows the other way round: the earliest is the earliest whichever order they
  // arrive in.
  const other = buildSlips([
    job({ sequence: 10, quantity: '60', planned_start: new Date('2026-12-17T02:00:00.000Z') }),
    job({ sequence: 20, quantity: '58', planned_start: new Date('2026-12-16T22:00:00.000Z') }),
  ]);
  assert.equal(other[0].quantity, 58);
});
