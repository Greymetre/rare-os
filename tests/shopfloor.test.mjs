import test from 'node:test';
import assert from 'node:assert/strict';
import {
  floorAccess,
  floorRole,
  landingView,
  lanes,
  orderedSections,
  readOnlyFloor,
  sectionProblems,
  sectionReadiness,
  visibleLanes,
} from '../packages/engines/shopfloor.mjs';

// The seven Barjora sections of the v16.14 package, in route order.
const SECTIONS = [
  { id: 'S1', code: 'SPRING', name: 'Spring unit', position: 1 },
  { id: 'S2', code: 'FOAM', name: 'Foam', position: 2 },
  { id: 'S3', code: 'QUILT', name: 'Quilting and decorative', position: 3 },
  { id: 'S4', code: 'PANEL', name: 'Panel preparation', position: 4 },
  { id: 'S5', code: 'PASTE', name: 'Quilt panel pasting', position: 5 },
  { id: 'S6', code: 'TAPE', name: 'Tape edge', position: 6 },
  { id: 'S7', code: 'PACK', name: 'Inspection and packing', position: 7 },
];

const resource = (id, code, name, machine_count, section_id = null) => ({
  id,
  code,
  name,
  machine_count,
  section_id,
});

const RESOURCES = [
  resource('R-QU', 'QU02', 'Quilting', 2, 'S3'),
  resource('R-TE', 'TE02', 'Tape edge', 3, 'S6'),
  resource('R-IP', 'IP02', 'Inspection and packing', 1, 'S7'),
];

test('a floor role is the highest permission a person holds, not a column', () => {
  assert.equal(floorRole(['shopfloor.read', 'shopfloor.report']), 'operator');
  assert.equal(floorRole(['shopfloor.read', 'shopfloor.supervise']), 'supervisor');
  assert.equal(floorRole(['shopfloor.read']), 'head');
  assert.equal(floorRole([]), null);
  assert.equal(floorRole(['schedule.plan']), null);
  // A planner who also supervises is still a planner: the higher code wins.
  assert.equal(
    floorRole(
      new Set(['shopfloor.read', 'shopfloor.report', 'shopfloor.supervise', 'shopfloor.confirm']),
    ),
    'planner',
  );
});

test('each role lands where the client said, and only the plant head is read-only', () => {
  assert.equal(landingView('planner'), 'dashboard');
  assert.equal(landingView('operator'), 'machine');
  assert.equal(landingView('supervisor'), 'floor');
  assert.equal(landingView('head'), 'floor');
  assert.equal(landingView(null), null);
  assert.equal(readOnlyFloor('head'), true);
  for (const role of ['planner', 'supervisor', 'operator'])
    assert.equal(readOnlyFloor(role), false);
});

test('sections order by route position, and a shared position breaks the tie on code', () => {
  const tied = [
    { id: 'B', code: 'BETA', name: 'Beta', position: 3 },
    { id: 'A', code: 'ALPHA', name: 'Alpha', position: 3 },
    { id: 'Z', code: 'ZERO', name: 'Zero', position: 1 },
  ];
  assert.deepEqual(
    orderedSections(tied).map((s) => s.code),
    ['ZERO', 'ALPHA', 'BETA'],
  );
  // Twice over the same list: an unstable order would show a different answer on the second read.
  assert.deepEqual(orderedSections(tied), orderedSections(orderedSections(tied)));
});

test('section validation names the row that is wrong', () => {
  assert.deepEqual(sectionProblems(SECTIONS), []);
  assert.deepEqual(sectionProblems([]), ['Add at least one section.']);
  const bad = [
    { id: '1', code: 'TAPE', name: 'Tape edge', position: 1 },
    { id: '2', code: 'tape', name: 'Tape edge again', position: 2 },
    { id: '3', code: 'PACK', name: '', position: 0 },
  ];
  assert.deepEqual(sectionProblems(bad), [
    'Section code tape is used twice in this plant.',
    'Section PACK needs a name.',
    'Section PACK needs a route position between 1 and 99.',
  ]);
});

test('a lane is one machine of a resource, keyed the way the scheduler keys it', () => {
  const all = lanes(RESOURCES, SECTIONS);
  assert.equal(all.length, 6);
  assert.deepEqual(
    all.map((l) => l.id),
    ['QU02/1', 'QU02/2', 'TE02/1', 'TE02/2', 'TE02/3', 'IP02/1'],
  );
  const first = all[0];
  assert.equal(first.name, 'Quilting M1');
  // The label is for people; the key the schedule agrees on is the resource and the machine number.
  assert.equal(first.resourceId, 'R-QU');
  assert.equal(first.machine, 1);
  assert.equal(first.sectionName, 'Quilting and decorative');
  // Lanes come out in route order, not in the order the resources were read.
  assert.deepEqual(
    lanes([...RESOURCES].reverse(), SECTIONS).map((l) => l.id),
    all.map((l) => l.id),
  );
});

test('a resource with no machines contributes no lane', () => {
  assert.deepEqual(lanes([resource('R-X', 'XX02', 'Idle bench', 0, 'S3')], SECTIONS), []);
});

test('an operator sees only their own section; everyone else sees the plant', () => {
  const all = lanes(RESOURCES, SECTIONS);
  assert.deepEqual(
    visibleLanes(all, { role: 'operator', sectionId: 'S6' }).map((l) => l.id),
    ['TE02/1', 'TE02/2', 'TE02/3'],
  );
  // No posting means no lanes at all, never the whole plant by accident.
  assert.deepEqual(visibleLanes(all, { role: 'operator', sectionId: null }), []);
  for (const role of ['planner', 'supervisor', 'head'])
    assert.equal(visibleLanes(all, { role, sectionId: 'S6' }).length, 6);
});

test('floor access answers role, landing and lanes in one read', () => {
  const access = floorAccess({
    permissions: ['shopfloor.read', 'shopfloor.report'],
    posting: { section_id: 'S6' },
    sections: SECTIONS,
    resources: RESOURCES,
  });
  assert.equal(access.role, 'operator');
  assert.equal(access.landing, 'machine');
  assert.equal(access.readOnly, false);
  assert.equal(access.section.code, 'TAPE');
  assert.equal(access.problem, null);
  assert.deepEqual(
    access.lanes.map((l) => l.id),
    ['TE02/1', 'TE02/2', 'TE02/3'],
  );
});

test('an empty machine list always says why it is empty', () => {
  const unposted = floorAccess({
    permissions: ['shopfloor.read', 'shopfloor.report'],
    sections: SECTIONS,
    resources: RESOURCES,
  });
  assert.deepEqual(unposted.lanes, []);
  assert.match(unposted.problem, /not posted to a section/);

  // Posted to a section that has since been removed from the plant.
  const stale = floorAccess({
    permissions: ['shopfloor.read', 'shopfloor.report'],
    posting: { section_id: 'GONE' },
    sections: SECTIONS,
    resources: RESOURCES,
  });
  assert.match(stale.problem, /no longer on this plant/);

  // Posted correctly, but no resource carries that section.
  const unplaced = floorAccess({
    permissions: ['shopfloor.read', 'shopfloor.report'],
    posting: { section_id: 'S1' },
    sections: SECTIONS,
    resources: RESOURCES,
  });
  assert.deepEqual(unplaced.lanes, []);
  assert.match(unplaced.problem, /No machine is assigned to Spring unit/);
});

test('someone with no floor permission gets no floor', () => {
  const none = floorAccess({
    permissions: ['schedule.plan'],
    sections: SECTIONS,
    resources: RESOURCES,
  });
  assert.deepEqual(none, {
    role: null,
    landing: null,
    readOnly: true,
    section: null,
    lanes: [],
    problem: null,
  });
});

test('readiness counts lanes per section and names resources nobody can be posted to', () => {
  const readiness = sectionReadiness({
    sections: SECTIONS,
    resources: [
      ...RESOURCES,
      resource('R-CU', 'CU02', 'Foam cutting', 2),
      resource('R-Z', 'ZZ02', 'Spare', 0),
    ],
  });
  assert.equal(readiness.lanes, 8);
  assert.equal(readiness.placedLanes, 6);
  // A resource with no section but real machines is the gap; one with no machines is not.
  assert.deepEqual(readiness.unplacedResources, ['CU02']);
  assert.deepEqual(readiness.empty, ['SPRING', 'FOAM', 'PANEL', 'PASTE']);
  assert.deepEqual(
    readiness.sections.filter((s) => s.lanes).map((s) => [s.code, s.lanes]),
    [
      ['QUILT', 2],
      ['TAPE', 3],
      ['PACK', 1],
    ],
  );
});
