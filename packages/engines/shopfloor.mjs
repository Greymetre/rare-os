// Pure shop floor rules: who the floor roles are, what each one lands on, and which lanes a
// person may see. No database access; unit tested directly.
//
// The four roles are a permission set, not a column. One person can hold more than one code, so
// the role is the highest one they hold: a planner who also supervises is still a planner, and
// lands on the planning dashboard rather than the floor.

// Highest first. A role is the first code in this list that the person holds.
const ROLE_BY_CODE = [
  ['shopfloor.confirm', 'planner'],
  ['shopfloor.supervise', 'supervisor'],
  ['shopfloor.report', 'operator'],
  ['shopfloor.read', 'head'],
];

// Where each role starts, straight from the client's v16.14 note: planner on the existing
// dashboard, operator at their own machine, supervisor and plant head on the live floor.
const LANDING = { planner: 'dashboard', operator: 'machine', supervisor: 'floor', head: 'floor' };

const held = (permissions) =>
  permissions instanceof Set ? permissions : new Set(permissions ?? []);

export function floorRole(permissions) {
  const codes = held(permissions);
  return ROLE_BY_CODE.find(([code]) => codes.has(code))?.[1] ?? null;
}

export function landingView(role) {
  return LANDING[role] ?? null;
}

// The Availability screen each landing stands for. The planner is deliberately absent: their
// landing is the workspace overview, which is not an Availability screen, and the shell already
// opens there. Until this existed the rule above reached the API and stopped: every floor login
// opened on Overview, and an operator had to find My machine themselves on a tablet.
const LANDING_SCREEN = { machine: 'My machine', floor: 'Live floor' };

export function landingScreen(permissions) {
  return LANDING_SCREEN[landingView(floorRole(permissions)) ?? ''] ?? null;
}

// The plant head may open every floor screen and change nothing. Saying so once here keeps the
// rule out of fourteen screens, each of which would hide a button and forget one.
export function readOnlyFloor(role) {
  return role === 'head';
}

// Route order, lowest position first. Two sections may share a position, so the code decides the
// tie: without a tie-break the order would change between two reads of the same plant.
export function orderedSections(sections) {
  return [...(sections ?? [])].sort(
    (a, b) =>
      Number(a.position ?? 0) - Number(b.position ?? 0) ||
      String(a.code ?? '').localeCompare(String(b.code ?? '')),
  );
}

export function sectionProblems(sections) {
  const rows = sections ?? [],
    problems = [];
  if (!rows.length) problems.push('Add at least one section.');
  const seen = new Map();
  for (const row of rows) {
    const code = String(row.code ?? '').trim();
    if (!code) problems.push('Every section needs a code.');
    else if (seen.has(code.toLowerCase()))
      problems.push(`Section code ${code} is used twice in this plant.`);
    else seen.set(code.toLowerCase(), row);
    if (!String(row.name ?? '').trim())
      problems.push(`Section ${code || '(no code)'} needs a name.`);
    const position = Number(row.position);
    if (!Number.isInteger(position) || position < 1 || position > 99)
      problems.push(`Section ${code || '(no code)'} needs a route position between 1 and 99.`);
  }
  return problems;
}

// One lane per machine of a resource, named the way the scheduler already names it. The real key
// is (resource, machine number); `id` is only the label a person reads on a slip or a tablet.
export function lanes(resources, sections = []) {
  const byId = new Map(orderedSections(sections).map((s) => [s.id, s]));
  const out = [];
  for (const [pos, resource] of (resources ?? []).entries()) {
    const section = resource.section_id ? byId.get(resource.section_id) : null;
    const count = Math.max(0, Math.round(Number(resource.machine_count ?? 0)));
    for (let k = 1; k <= count; k++)
      out.push({
        id: `${resource.code}/${k}`,
        name: `${resource.name} M${k}`,
        resourceId: resource.id,
        resourceCode: resource.code,
        machine: k,
        sectionId: section?.id ?? null,
        sectionCode: section?.code ?? null,
        sectionName: section?.name ?? null,
        sectionPosition: section ? Number(section.position) : null,
        order: [section ? Number(section.position) : 100, resource.code ?? '', k, pos],
      });
  }
  return out.sort(
    (a, b) =>
      a.order[0] - b.order[0] ||
      String(a.order[1]).localeCompare(String(b.order[1])) ||
      a.order[2] - b.order[2],
  );
}

// An operator sees their own section and nothing else. Everyone else sees the whole plant: a
// supervisor who could not see a stopped lane in another section could not confirm its stop.
export function visibleLanes(allLanes, { role, sectionId = null } = {}) {
  if (role !== 'operator') return allLanes ?? [];
  if (!sectionId) return [];
  return (allLanes ?? []).filter((lane) => lane.sectionId === sectionId);
}

// What the floor shows this person, in one answer, so a screen never has to assemble the rule.
// A posted section that no longer exists is reported, not silently ignored: the person would
// otherwise see an empty machine list with nothing to explain it.
export function floorAccess({ permissions, posting = null, sections = [], resources = [] } = {}) {
  const role = floorRole(permissions);
  if (!role)
    return { role: null, landing: null, readOnly: true, section: null, lanes: [], problem: null };
  const ordered = orderedSections(sections);
  const section = posting?.section_id
    ? (ordered.find((s) => s.id === posting.section_id) ?? null)
    : null;
  const all = lanes(resources, ordered);
  const visible = visibleLanes(all, { role, sectionId: section?.id ?? null });
  let problem = null;
  if (role === 'operator' && !posting)
    problem = 'You are not posted to a section yet. Ask your supervisor to post you.';
  else if (role === 'operator' && !section)
    problem = 'Your section is no longer on this plant. Ask your supervisor to post you again.';
  else if (role === 'operator' && !visible.length)
    problem = `No machine is assigned to ${section.name}. Ask the planner to set the section on its resources.`;
  return {
    role,
    landing: landingView(role),
    readOnly: readOnlyFloor(role),
    section,
    lanes: visible,
    problem,
  };
}

// Readiness, the same question the plant "data readiness" checklist asks elsewhere: a resource
// with no section has lanes nobody can be posted to, so its work would never reach an operator.
export function sectionReadiness({ sections = [], resources = [] } = {}) {
  const ordered = orderedSections(sections),
    all = lanes(resources, ordered);
  const unplaced = (resources ?? []).filter(
    (r) => !r.section_id && Math.round(Number(r.machine_count ?? 0)) > 0,
  );
  const counts = new Map(ordered.map((s) => [s.id, 0]));
  for (const lane of all)
    if (lane.sectionId) counts.set(lane.sectionId, counts.get(lane.sectionId) + 1);
  return {
    sections: ordered.map((s) => ({ ...s, lanes: counts.get(s.id) ?? 0 })),
    lanes: all.length,
    placedLanes: all.filter((l) => l.sectionId).length,
    unplacedResources: unplaced.map((r) => r.code).sort(),
    empty: ordered.filter((s) => (counts.get(s.id) ?? 0) === 0).map((s) => s.code),
  };
}
