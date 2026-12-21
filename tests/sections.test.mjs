// Nilkamal's shop-floor section mapping, and the one thing it must never do quietly.
//
// A work centre with no section is invisible to every operator: `visibleLanes` in
// packages/engines/shopfloor.mjs shows an operator only their own section's lanes, so an unplaced
// lane is shown to nobody at all. That is why `sectionPlan` reports `unplaced` rather than
// dropping it, and why the loader prints those codes instead of finishing quietly.
//
// The mapping itself is copied from the v16.14 demo (`SF_SECTIONS` in its `source/shopfloor.js`).
// The demo folder is client material and is not in Git, so CI cannot read it -- that comparison
// lives in `scripts/shopfloor-parity.mjs`, run locally. What is checked here is the shape the
// mapping must keep whatever anyone edits it to.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SECTIONS, sectionOf, sectionPlan } from '../scripts/nilkamal-sections.mjs';

test('seven sections, each usable as a master record', () => {
  assert.equal(SECTIONS.length, 7);
  for (const s of SECTIONS) {
    // The same rules migration 047 puts on the table, so a bad edit fails here and not on a
    // database three steps later.
    assert.match(s.code, /^[A-Za-z0-9][A-Za-z0-9_./-]{0,39}$/, `code ${s.code}`);
    assert.ok(s.name.length >= 1 && s.name.length <= 120, `name ${s.name}`);
    assert.ok(Number.isInteger(s.position) && s.position >= 1 && s.position <= 99);
    assert.ok(s.codes.length > 0, `${s.code} groups nothing`);
  }
  assert.equal(new Set(SECTIONS.map((s) => s.code.toLowerCase())).size, 7, 'codes must be unique');
  assert.equal(new Set(SECTIONS.map((s) => s.position)).size, 7, 'positions must be unique');
});

test('no work centre belongs to two sections', () => {
  const all = SECTIONS.flatMap((s) => s.codes.map((c) => c.toUpperCase()));
  const seen = new Set();
  const twice = all.filter((c) => (seen.has(c) ? true : (seen.add(c), false)));
  assert.deepEqual(twice, [], 'a work centre in two sections would put one lane in two places');
});

test('the mapping covers the pack exactly: all sixteen work centres, nothing left over', () => {
  // The sixteen codes every Nilkamal plant carries, read off the live system on 18 Dec 2026.
  const pack = [
    'BA02',
    'BO02',
    'CL02',
    'CU02',
    'DE02',
    'EM02',
    'HM02',
    'IP02',
    'PA02',
    'PD02',
    'PP02',
    'QP02',
    'QU02',
    'RP02',
    'SE02',
    'TE02',
  ];
  const plan = sectionPlan(pack);
  assert.deepEqual(plan.unplaced, [], 'every work centre in the pack must have a section');
  assert.equal(plan.placed.size, 16);
  assert.deepEqual(plan.empty, [], 'every section must have at least one of the pack in it');
  const mapped = SECTIONS.flatMap((s) => s.codes)
    .map((c) => c.toUpperCase())
    .sort();
  assert.deepEqual(mapped, [...pack].sort(), 'the mapping must name these and no others');
});

test('an unknown work centre is reported, never silently dropped', () => {
  const plan = sectionPlan(['QU02', 'ZZ99', 'NEW01']);
  assert.deepEqual(plan.unplaced, ['NEW01', 'ZZ99']);
  assert.equal(plan.placed.get('QU02'), 'QUILT');
  assert.equal(plan.placed.has('ZZ99'), false);
});

test('case and blanks do not decide where a lane goes', () => {
  assert.equal(sectionOf('qu02')?.code, 'QUILT');
  assert.equal(sectionOf(' TE02 '.trim())?.code, 'TAPE');
  assert.equal(sectionOf(''), null);
  assert.equal(sectionOf(null), null);
  const plan = sectionPlan(['qu02', 'QU02', '', null, '  ']);
  assert.equal(plan.placed.size, 2, 'different spellings are different rows, both placed');
  assert.deepEqual(plan.unplaced, [], 'blanks are not unplaced work centres');
});
