// AV-13.2 reading an approved revision back as printable lot slips. The rules are in
// `../engines/slip.mjs` and `../engines/qr.mjs`; this file only fetches.

import { buildSlips, slipProblems } from '../engines/slip.mjs';

// The approval, with the plant whose paper this is.
async function approvalOf(db, approvalId) {
  return (
    await db.query(
      `SELECT a.id, a.site_id, a.revision, a.shift_name, a.run_no,
              to_char(a.shift_date,'YYYY-MM-DD') AS shift_date,
              s.name AS plant_name, s.code AS plant_code
         FROM shift_approvals a JOIN sites s ON s.id=a.site_id
        WHERE a.id=$1`,
      [approvalId],
    )
  ).rows[0];
}

// Every frozen job of the revision, joined to the order and item whose description the slip
// prints. AV-13.1 copied the schedule because a planning run's rows are deleted under it; an
// order and its item are not deleted at all, so reading them live is safe here and keeps a
// corrected item description from being stale on tomorrow's reprint.
async function jobsOf(db, approvalId) {
  return (
    await db.query(
      `SELECT j.parent_lot, j.lot_id, j.sequence, j.quantity, j.planned_start,
              j.material_released, j.gate_reason,
              r.name AS resource_name,
              o.order_no, o.order_type, to_char(o.due_date,'YYYY-MM-DD') AS due_date,
              i.code AS item_code, i.name AS item_name, i.family AS item_family
         FROM shift_jobs j
         JOIN resources r ON r.id=j.resource_id
         JOIN production_orders o ON o.id=j.production_order_id
         JOIN items i ON i.id=o.item_id
        WHERE j.approval_id=$1
        ORDER BY j.planned_start, j.lot_id, j.sequence`,
      [approvalId],
    )
  ).rows;
}

// Everything a print preview needs for one revision. The held lots are returned beside the
// slips rather than dropped silently: whoever is printing should be told which lots they are
// not holding paper for, and why.
export async function slipSheet(db, approvalId) {
  const approval = await approvalOf(db, approvalId);
  if (!approval) return null;
  const jobs = await jobsOf(db, approvalId);
  const slips = buildSlips(jobs);
  const held = [
    ...new Map(
      jobs
        .filter((j) => j.material_released !== true)
        .map((j) => [j.lot_id, { lotId: j.lot_id, reason: j.gate_reason }]),
    ).values(),
  ];
  return { approval, slips, held, problems: slipProblems({ approval, slips }) };
}
