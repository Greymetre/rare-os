// AV-13.5 reading the floor as it runs and the shift as it ends, and recording the planner's
// confirmation. The rules are in `../engines/shiftreport.mjs`; this file fetches and writes.

import { tallies } from '../engines/report.mjs';
import {
  carryOver,
  confirmProblems,
  confirmationState,
  laneList,
  liveFloor,
  lotProgress,
  reconciles,
  shiftReport,
} from '../engines/shiftreport.mjs';
import { currentApproval, machinesOf, shiftRevisionIds } from './report-db.mjs';
import { openStopRows } from './stop-db.mjs';

async function jobsOf(db, approvalId) {
  return (
    await db.query(
      `SELECT parent_lot, lot_id, sequence, operation_code, resource_id, machine,
              production_order_id, quantity, planned_start, planned_finish,
              material_released, gate_reason
         FROM shift_jobs WHERE approval_id = $1`,
      [approvalId],
    )
  ).rows;
}

// Entries carry the lane they were reported on, because the live floor's question -- when did
// this machine last say anything -- is about the machine, not about the lot.
async function entriesOf(db, approvalIds) {
  return (
    await db.query(
      `SELECT s.lot_id, s.sequence, s.resource_id, s.machine, r.good_quantity, r.reject_quantity,
              r.reported_at
         FROM operation_reports r JOIN report_sessions s ON s.id = r.session_id
        WHERE s.approval_id = ANY($1::uuid[])
        ORDER BY r.reported_at`,
      [approvalIds],
    )
  ).rows;
}

// Every run of the revision, closed ones included. The live floor wants the open ones and filters
// for them itself (`!s.ended_at`); the shift report wants the closed ones, because how long an
// operation took is the sum of the runs that are over. One read serves both, so the two can never
// disagree about which runs exist.
async function runsOf(db, approvalIds) {
  return (
    await db.query(
      `SELECT s.id, s.lot_id, s.sequence, s.resource_id, s.machine, s.started_at, s.ended_at,
              coalesce(u.name,'') AS started_by_name
         FROM report_sessions s LEFT JOIN app_users u ON u.id = s.started_by
        WHERE s.approval_id = ANY($1::uuid[])
        ORDER BY s.started_at`,
      [approvalIds],
    )
  ).rows;
}

export async function latestConfirmation(db, siteId, approval) {
  return (
    (
      await db.query(
        `SELECT c.*, coalesce(u.name,'') AS confirmed_by_name
           FROM shift_confirmations c LEFT JOIN app_users u ON u.id = c.confirmed_by
          WHERE c.site_id = $1 AND c.shift_date = $2::date AND c.shift_sequence = $3
          ORDER BY c.confirmed_at DESC LIMIT 1`,
        [siteId, approval.shift_date, approval.shift_sequence],
      )
    ).rows[0] ?? null
  );
}

// Everything the two screens read, in one place: both are views of the same shift, and two
// queries that could disagree about what is running would be two answers to one question.
async function readShift(db, siteId) {
  const approval = await currentApproval(db, siteId);
  if (!approval) return null;
  const ids = await shiftRevisionIds(db, approval.id);
  const [jobs, entries, sessions, stops, machines] = await Promise.all([
    jobsOf(db, approval.id),
    entriesOf(db, ids),
    runsOf(db, ids),
    openStopRows(db, siteId),
    machinesOf(db, siteId),
  ]);
  return { approval, jobs, entries, sessions, stops, machines, totals: tallies(entries) };
}

export async function floorNow(db, siteId, { now = Date.now() } = {}) {
  const shift = await readShift(db, siteId);
  if (!shift)
    return {
      approval: null,
      lanes: [],
      counts: null,
      lots: [],
      lotCounts: null,
      problems: ['No shift has been approved for this plant yet. Ask the planner to approve one.'],
    };
  const floor = liveFloor({
    lanes: laneList(shift.machines),
    jobs: shift.jobs,
    totals: shift.totals,
    sessions: shift.sessions,
    stops: shift.stops,
    entries: shift.entries,
    shiftStart: shift.approval.starts_at,
    now,
  });
  const lots = lotProgress({ jobs: shift.jobs, totals: shift.totals, now });
  return {
    approval: shift.approval,
    lanes: floor.lanes,
    counts: floor.counts,
    lots: lots.lots,
    lotCounts: lots.counts,
    problems: [],
  };
}

export async function shiftReportOf(db, siteId) {
  const shift = await readShift(db, siteId);
  if (!shift)
    return {
      approval: null,
      rows: [],
      totals: null,
      problems: ['No shift has been approved for this plant yet.'],
    };
  const report = shiftReport({ jobs: shift.jobs, totals: shift.totals, sessions: shift.sessions });
  const carry = carryOver({ jobs: shift.jobs, totals: shift.totals });
  const confirmation = await latestConfirmation(db, siteId, shift.approval);
  return {
    approval: shift.approval,
    ...report,
    carry,
    entries: shift.entries.length,
    confirmation,
    confirmationState: confirmationState(confirmation, shift.entries.length),
    reconciles: reconciles(report.totals),
    problems: [],
  };
}

// The signature. What is written is that somebody read these figures and said yes -- the figures
// themselves are derived, and stay derived.
export async function confirmShift(db, actor, siteId, note = '') {
  const shift = await readShift(db, siteId);
  if (!shift) return { problems: ['No shift has been approved for this plant yet.'] };
  const report = shiftReport({ jobs: shift.jobs, totals: shift.totals, sessions: shift.sessions });
  const confirmation = await latestConfirmation(db, siteId, shift.approval);
  const problems = confirmProblems({
    report,
    confirmation,
    entries: shift.entries.length,
  });
  if (problems.length) return { problems };

  const no = (await db.query("SELECT next_number('shift_confirmation') AS n")).rows[0].n;
  try {
    const row = (
      await db.query(
        `INSERT INTO shift_confirmations(id,tenant_id,site_id,confirmation_no,approval_id,
           shift_date,shift_sequence,entries,operations,completed,partly_done,not_started,
           good_quantity,reject_quantity,note,confirmed_by)
         VALUES(gen_random_uuid(),current_setting('app.tenant_id')::uuid,$1,$2,$3,$4::date,$5,
                $6,$7,$8,$9,$10,$11,$12,$13,$14)
         RETURNING id, confirmation_no`,
        [
          siteId,
          no,
          shift.approval.id,
          shift.approval.shift_date,
          shift.approval.shift_sequence,
          shift.entries.length,
          report.totals.planned,
          report.totals.completed,
          report.totals.partlyDone,
          report.totals.notStarted,
          report.totals.good,
          report.totals.reject,
          String(note ?? '').slice(0, 200),
          actor.id ?? null,
        ],
      )
    ).rows[0];
    return {
      id: row.id,
      confirmationNo: Number(row.confirmation_no),
      entries: shift.entries.length,
      totals: report.totals,
      message: `Shift confirmed at ${shift.entries.length} entries: ${report.totals.completed} completed, ${report.totals.partlyDone} partly done, ${report.totals.notStarted} not started. Ready for upload.`,
    };
  } catch (e) {
    if (e?.code === '23505')
      return {
        problems: ['Somebody confirmed this shift at these very figures. Refresh and read theirs.'],
      };
    throw e;
  }
}

export async function confirmationHistory(db, siteId, limit = 20) {
  return (
    await db.query(
      `SELECT c.id, c.confirmation_no, to_char(c.shift_date,'YYYY-MM-DD') AS shift_date,
              c.shift_sequence, c.entries, c.operations, c.completed, c.partly_done,
              c.not_started, c.good_quantity, c.reject_quantity, c.note, c.confirmed_at,
              coalesce(u.name,'') AS confirmed_by_name, a.revision
         FROM shift_confirmations c
         LEFT JOIN app_users u ON u.id = c.confirmed_by
         JOIN shift_approvals a ON a.id = c.approval_id
        WHERE c.site_id = $1 ORDER BY c.confirmed_at DESC LIMIT $2`,
      [siteId, limit],
    )
  ).rows;
}
