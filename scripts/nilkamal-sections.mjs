// Nilkamal's seven shop-floor sections, and which work centre belongs to each.
//
// This is client data, not a product rule. The product lets any company define its own sections on
// the Masters screen, and `packages/engines/shopfloor.mjs` holds the rules that read them. What is
// written here is only Nilkamal's answer, taken from the v16.14 demo so that our floor groups work
// exactly as the demo the client signed off:
//
//   Nilkamal_v16_14_Operator_Views_Vaibhav_09Dec2026/_working/v16_14_shopfloor_17Nov2026/
//     source/shopfloor.js  ->  const SF_SECTIONS = [...]
//
// The demo derives an operator's section from the operation code (`sfSection(op)` is a lookup in
// that list), so the mapping is data, not a decision somebody has to make per plant. All four
// plants carry the same sixteen work centres, and these seven groups cover all sixteen exactly:
// no code is missing and none appears twice. `scripts/shopfloor-parity.mjs` checks this list
// against the demo's own, so the two cannot drift apart silently.
//
// Positions are the demo's order, which is route order: springs and foam first, then quilting,
// panels, tape edge, and inspection last.

export const SECTIONS = [
  { position: 1, code: 'SPRING', name: 'Spring unit', codes: ['BA02', 'PA02', 'CL02'] },
  { position: 2, code: 'FOAM', name: 'Foam', codes: ['CU02', 'BO02', 'PD02'] },
  {
    position: 3,
    code: 'QUILT',
    name: 'Quilting and decorative',
    codes: ['QU02', 'EM02', 'DE02', 'SE02', 'HM02'],
  },
  { position: 4, code: 'PANEL', name: 'Panel preparation', codes: ['PP02'] },
  { position: 5, code: 'PASTE', name: 'Quilt panel pasting', codes: ['QP02'] },
  { position: 6, code: 'TAPE', name: 'Tape edge', codes: ['TE02'] },
  { position: 7, code: 'PACK', name: 'Inspection and packing', codes: ['RP02', 'IP02'] },
];

// Which section a work centre belongs to, or null. Case is ignored because the pack's own codes
// have arrived in both cases before.
export function sectionOf(workCentreCode) {
  const want = String(workCentreCode ?? '').toUpperCase();
  return SECTIONS.find((s) => s.codes.some((c) => c.toUpperCase() === want)) ?? null;
}

// What a set of work centre codes would be grouped into. Pure: no database, no ids.
//
// `unplaced` is the part worth reading. A work centre this list has never heard of is not an error
// to swallow -- it means the client's machine master has grown and somebody has to say which
// section it belongs to. Leaving it quietly without a section would hide it from every operator,
// which is the same failure as a lane nobody can see.
export function sectionPlan(workCentreCodes = []) {
  const codes = [...new Set(workCentreCodes.map((c) => String(c ?? '').trim()).filter(Boolean))];
  const placed = new Map();
  const unplaced = [];
  for (const code of codes) {
    const section = sectionOf(code);
    if (section) placed.set(code, section.code);
    else unplaced.push(code);
  }
  return {
    sections: SECTIONS,
    placed,
    unplaced: unplaced.sort(),
    // A section with nothing in it is not a fault -- a plant need not run every group -- but it is
    // worth printing, because it is usually the first sign that a code was renamed upstream.
    empty: SECTIONS.filter((s) => ![...placed.values()].includes(s.code)).map((s) => s.code),
  };
}

// ---------------------------------------------------------------- writing

// Give every plant of one company its seven sections, and put each work centre in the right one.
//
// Written to be run twice without thinking: a section that is already there is left alone, and a
// resource already in the right section is simply set to the same value. That matters because this
// runs from two places -- the real-data loader, so a reload rebuilds the groups
// (`rare-os-clearing-is-not-creating`: a table the loader clears is not a table it fills), and
// `scripts/set-plant-sections.mjs`, so a company already loaded can be given its sections without
// wiping and reloading everything it holds.
//
// `q` is the caller's query function, so this joins whatever transaction the caller has open.
export async function applySections(q, { tenantId, uuid }) {
  const plants = (
    await q(
      `SELECT id, code FROM sites WHERE tenant_id=$1 AND kind='plant' AND active ORDER BY code`,
      [tenantId],
    )
  ).rows;

  const report = [];
  for (const plant of plants) {
    const existing = new Map(
      (
        await q(
          `SELECT id, lower(code) AS code FROM plant_sections WHERE tenant_id=$1 AND site_id=$2`,
          [tenantId, plant.id],
        )
      ).rows.map((r) => [r.code, r.id]),
    );

    const fresh = SECTIONS.filter((s) => !existing.has(s.code.toLowerCase()));
    for (const s of fresh) {
      const id = uuid();
      await q(
        `INSERT INTO plant_sections(id,tenant_id,site_id,code,name,position) VALUES($1,$2,$3,$4,$5,$6)`,
        [id, tenantId, plant.id, s.code, s.name, s.position],
      );
      existing.set(s.code.toLowerCase(), id);
    }

    const codes = (
      await q(`SELECT code FROM resources WHERE tenant_id=$1 AND site_id=$2 AND active`, [
        tenantId,
        plant.id,
      ])
    ).rows.map((r) => r.code);
    const plan = sectionPlan(codes);

    let placed = 0;
    for (const [workCentre, sectionCode] of plan.placed) {
      placed += (
        await q(
          `UPDATE resources SET section_id=$1, version=version+1, updated_at=now()
            WHERE tenant_id=$2 AND site_id=$3 AND lower(code)=lower($4)
              AND section_id IS DISTINCT FROM $1`,
          [existing.get(sectionCode.toLowerCase()), tenantId, plant.id, workCentre],
        )
      ).rowCount;
    }

    report.push({
      plant: plant.code,
      sectionsCreated: fresh.length,
      sectionsAlready: SECTIONS.length - fresh.length,
      placed,
      unplaced: plan.unplaced,
    });
  }
  return report;
}
