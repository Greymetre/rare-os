// AV-13.7 (step 1) reading a work order's completion off the floor. The rules are in
// `../engines/completion.mjs`; this file fetches.
//
// Everything here is keyed on `shift_jobs.production_order_id`, which AV-13.1 copied onto every
// frozen row for exactly this reason. Nothing is read through a single approval: a shift is
// re-approved and re-planned, and reports belong to the **shift**, not to the revision that
// happened to be current when somebody pressed Start (AV-13.4). An order that ran across two
// shifts and three revisions has one set of reports, and this is all of them.

import { floorCompletion } from '../engines/completion.mjs';

async function jobsOf(db, orderId) {
  return (
    await db.query(
      `SELECT j.approval_id, j.lot_id, j.parent_lot, j.sequence, j.operation_code, j.quantity
         FROM shift_jobs j
        WHERE j.production_order_id = $1 AND j.material_released = true
        ORDER BY j.sequence, j.lot_id`,
      [orderId],
    )
  ).rows;
}

async function entriesOf(db, orderId) {
  return (
    await db.query(
      `SELECT s.lot_id, s.sequence, r.good_quantity, r.reject_quantity, r.reported_at
         FROM operation_reports r
         JOIN report_sessions s ON s.id = r.session_id
         JOIN shift_jobs j
           ON j.approval_id = s.approval_id AND j.lot_id = s.lot_id AND j.sequence = s.sequence
        WHERE j.production_order_id = $1
        ORDER BY r.reported_at`,
      [orderId],
    )
  ).rows;
}

async function sessionsOf(db, orderId) {
  return (
    await db.query(
      `SELECT s.id, s.lot_id, s.sequence, s.resource_id, s.machine, s.started_at, s.ended_at
         FROM report_sessions s
         JOIN shift_jobs j
           ON j.approval_id = s.approval_id AND j.lot_id = s.lot_id AND j.sequence = s.sequence
        WHERE j.production_order_id = $1
        ORDER BY s.started_at`,
      [orderId],
    )
  ).rows;
}

// What the floor says this order made. `reported: false` means it never reached a machine under
// AV-13.3 -- an order released before the shop floor existed, or one the plant runs off-system --
// and then AV-9's typed figures are still the only record there is.
export async function floorFor(db, orderId) {
  const [jobs, entries, sessions] = await Promise.all([
    jobsOf(db, orderId),
    entriesOf(db, orderId),
    sessionsOf(db, orderId),
  ]);
  return {
    ...floorCompletion({ jobs, entries, sessions }),
    openRunRows: sessions
      .filter((s) => !s.ended_at)
      .map((s) => ({ lotId: s.lot_id, sequence: Number(s.sequence), startedAt: s.started_at })),
  };
}
