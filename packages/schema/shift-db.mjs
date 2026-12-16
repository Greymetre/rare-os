// AV-13.1 reading a published calculation and freezing it as an approved shift.
// The rules live in packages/engines/shift.mjs; this file only reads and writes.

import { randomUUID } from 'node:crypto';
import { handover, handoverSentences } from '../engines/handover.mjs';
import { tallies } from '../engines/report.mjs';
import { approvalProblems, buildJobs, jobSummary, shiftWindow } from '../engines/shift.mjs';
import { shiftRevisionIds } from './report-db.mjs';

// A plant's clock is recorded in UTC. Availability has no per-plant timezone yet — Reach solved
// the same thing with a settings column — so the composition is pinned here rather than left to
// whatever timezone the database session happens to carry.
const STAMP = (date, minutes) =>
  `((${date}::date + make_interval(mins=>${minutes})) AT TIME ZONE 'UTC')`;

export async function plantShifts(db, siteId) {
  return (
    await db.query(
      `SELECT x.sequence, x.name, to_char(x.start_time,'HH24:MI') AS start_time,
              to_char(x.end_time,'HH24:MI') AS end_time, x.break_minutes
         FROM calendar_shifts x JOIN calendars c ON c.id=x.calendar_id
        WHERE c.site_id=$1 AND c.active AND c.is_default
        ORDER BY x.sequence`,
      [siteId],
    )
  ).rows;
}

// The plan the floor is asked to work to is the PUBLISHED one, never the planner's draft: a draft
// changes under them while they work.
export async function publishedRun(db, siteId) {
  return (
    (
      await db.query(
        `SELECT p.run_id, p.run_no, p.published_at, u.name AS published_by_name
           FROM schedule_publications p LEFT JOIN app_users u ON u.id=p.published_by
          WHERE p.site_id=$1 ORDER BY p.published_at DESC LIMIT 1`,
        [siteId],
      )
    ).rows[0] ?? null
  );
}

export async function runAxis(db, runId, siteId) {
  const row = (
    await db.query(
      `SELECT day_minutes, shifts,
              (SELECT array_agg(to_char(d,'YYYY-MM-DD')) FROM unnest(day_dates) d) AS day_dates
         FROM schedule_plants WHERE run_id=$1 AND site_id=$2`,
      [runId, siteId],
    )
  ).rows[0];
  if (!row) return null;
  return {
    blocks: row.shifts ?? [],
    dayMinutes: Number(row.day_minutes),
    dayDates: row.day_dates ?? [],
  };
}

export async function runOperations(db, runId, siteId) {
  return (
    await db.query(
      `SELECT production_order_id, sequence, operation_code, resource_id, machine, start_min, finish_min
         FROM schedule_operations WHERE run_id=$1 AND site_id=$2
        ORDER BY start_min, production_order_id, sequence`,
      [runId, siteId],
    )
  ).rows;
}

export async function runOrders(db, runId, siteId) {
  return (
    await db.query(
      `SELECT s.production_order_id, s.material_check, o.order_no, o.quantity
         FROM schedule_orders s JOIN production_orders o ON o.id=s.production_order_id
        WHERE s.run_id=$1 AND s.site_id=$2 AND s.status='scheduled'`,
      [runId, siteId],
    )
  ).rows;
}

// Everything the approval screen needs in one read: what is publishable, which shifts exist, and
// what the last approval froze.
export async function shiftBoard(db, siteId, { date = null, sequence = null } = {}) {
  const [run, shifts, latest] = await Promise.all([
    publishedRun(db, siteId),
    plantShifts(db, siteId),
    latestApproval(db, siteId),
  ]);
  const chosen =
    sequence == null ? shifts[0] : shifts.find((s) => Number(s.sequence) === Number(sequence));
  const window = date && chosen ? shiftWindow(date, chosen) : null;
  const operations = run ? await runOperations(db, run.run_id, siteId) : [];
  const problems = approvalProblems({ run, shifts, operations, window: chosen ? window : null });
  let preview = null;
  let carried = null;
  if (run && operations.length) {
    const [axis, orders] = await Promise.all([
      runAxis(db, run.run_id, siteId),
      runOrders(db, run.run_id, siteId),
    ]);
    const built = buildJobs({ operations, orders, plant: axis });
    // What the merge with the shift before will do, said before Approve rather than after. A
    // planner who learns on the next screen that a third of the plan vanished has been told, not
    // asked.
    if (window) {
      const before = await previousShift(db, siteId, {
        date: window.date,
        sequence: window.sequence,
      });
      const merged = handover({ jobs: built, before: before.jobs, totals: before.totals });
      preview = jobSummary(merged.jobs);
      carried = {
        ...merged.totals,
        shift: before.approval
          ? { date: before.approval.shift_date, name: before.approval.shift_name }
          : null,
        sentences: handoverSentences(merged),
      };
    } else preview = jobSummary(built);
  }
  return { run, shifts, latest, window, problems, preview, carried };
}

export async function latestApproval(db, siteId) {
  return (
    (
      await db.query(
        `SELECT a.*, to_char(a.shift_date,'YYYY-MM-DD') AS shift_date, u.name AS approved_by_name,
                (SELECT count(*)::int FROM shift_jobs j WHERE j.approval_id=a.id) AS jobs,
                (SELECT count(*)::int FROM shift_jobs j WHERE j.approval_id=a.id AND NOT j.material_released) AS held
           FROM shift_approvals a LEFT JOIN app_users u ON u.id=a.approved_by
          WHERE a.site_id=$1 ORDER BY a.revision DESC LIMIT 1`,
        [siteId],
      )
    ).rows[0] ?? null
  );
}

export async function listApprovals(db, siteId, limit = 50) {
  return (
    await db.query(
      `SELECT a.id, a.revision, to_char(a.shift_date,'YYYY-MM-DD') AS shift_date, a.shift_sequence,
              a.shift_name, a.starts_at, a.ends_at, a.run_no, a.approved_at, u.name AS approved_by_name,
              (SELECT count(*)::int FROM shift_jobs j WHERE j.approval_id=a.id) AS jobs
         FROM shift_approvals a LEFT JOIN app_users u ON u.id=a.approved_by
        WHERE a.site_id=$1 ORDER BY a.revision DESC LIMIT $2`,
      [siteId, limit],
    )
  ).rows;
}

export async function approvalDetail(db, approvalId) {
  const approval = (
    await db.query(
      `SELECT a.*, to_char(a.shift_date,'YYYY-MM-DD') AS shift_date, u.name AS approved_by_name
         FROM shift_approvals a LEFT JOIN app_users u ON u.id=a.approved_by WHERE a.id=$1`,
      [approvalId],
    )
  ).rows[0];
  if (!approval) return null;
  const jobs = (
    await db.query(
      `SELECT j.parent_lot, j.lot_id, j.sequence, j.operation_code, j.machine, j.quantity,
              j.planned_start, j.planned_finish, j.material_released, j.gate_reason,
              r.code AS resource_code, r.name AS resource_name, s.name AS section_name
         FROM shift_jobs j
         JOIN resources r ON r.id=j.resource_id
         LEFT JOIN plant_sections s ON s.id=r.section_id
        WHERE j.approval_id=$1 ORDER BY j.planned_start, j.lot_id, j.sequence`,
      [approvalId],
    )
  ).rows;
  return { approval, jobs };
}

// AV-13.8 what the shift before this one was given, and what it made.
//
// "Before" means the last approval of a **different** shift. Approving again mid-shift writes a
// new revision of the shift that is already running, and that shift's reports are read across
// every one of its revisions (AV-13.4) -- subtracting them here as well would ask the floor to
// make the same work twice. The rows read are the newest revision's, since an older revision was
// superseded, while the entries are read across all of them, because an operator reported
// against whichever revision was current when they pressed Save.
export async function previousShift(db, siteId, { date, sequence }) {
  const approval = (
    await db.query(
      `SELECT id, to_char(shift_date,'YYYY-MM-DD') AS shift_date, shift_sequence, shift_name, revision
         FROM shift_approvals
        WHERE site_id=$1 AND NOT (shift_date=$2::date AND shift_sequence=$3)
        ORDER BY revision DESC LIMIT 1`,
      [siteId, date, sequence],
    )
  ).rows[0];
  if (!approval) return { approval: null, jobs: [], totals: new Map() };
  const ids = await shiftRevisionIds(db, approval.id);
  const [jobs, entries] = await Promise.all([
    db
      .query(
        `SELECT parent_lot, lot_id, sequence, operation_code, resource_id, machine,
                production_order_id, quantity, material_released
           FROM shift_jobs WHERE approval_id=$1`,
        [approval.id],
      )
      .then((r) => r.rows),
    db
      .query(
        `SELECT s.lot_id, s.sequence, r.good_quantity, r.reject_quantity
           FROM operation_reports r JOIN report_sessions s ON s.id = r.session_id
          WHERE s.approval_id = ANY($1::uuid[])`,
        [ids],
      )
      .then((r) => r.rows),
  ]);
  return { approval, jobs, totals: tallies(entries) };
}

// Freeze one shift. Every row is copied, because the calculation it came from is deleted once a
// newer publication replaces it and it falls out of the run retention window.
export async function approveShift(db, actor, siteId, { date, sequence }) {
  const shifts = await plantShifts(db, siteId);
  const chosen = shifts.find((s) => Number(s.sequence) === Number(sequence));
  const window = chosen ? shiftWindow(date, chosen) : null;
  const run = await publishedRun(db, siteId);
  const operations = run ? await runOperations(db, run.run_id, siteId) : [];
  const problems = approvalProblems({ run, shifts, operations, window });
  if (problems.length) return { problems };

  const [axis, orders] = await Promise.all([
    runAxis(db, run.run_id, siteId),
    runOrders(db, run.run_id, siteId),
  ]);
  const built = buildJobs({ operations, orders, plant: axis });
  if (!built.length)
    return {
      problems: [
        'Nothing in the published schedule falls on a planned working day, so there is no work to approve.',
      ],
    };

  // AV-13.8 the plan is reconciled with what the shift before it made, so an operation that was
  // finished is not offered twice and a half-made one comes back for what is left.
  const before = await previousShift(db, siteId, {
    date: window.date,
    sequence: window.sequence,
  });
  const merged = handover({ jobs: built, before: before.jobs, totals: before.totals });
  const jobs = merged.jobs;
  if (!jobs.length)
    return {
      problems: [
        'The shift before this one finished everything in the published schedule. Publish a new one before approving.',
      ],
    };

  const id = randomUUID();
  const revision =
    Number(
      (
        await db.query(
          'SELECT coalesce(max(revision),0) AS r FROM shift_approvals WHERE site_id=$1',
          [siteId],
        )
      ).rows[0].r,
    ) + 1;
  try {
    await db.query(
      `INSERT INTO shift_approvals(id,tenant_id,site_id,revision,shift_date,shift_sequence,shift_name,
         starts_at,ends_at,run_id,run_no,approved_by)
       VALUES($1,$2,$3,$4,$5::date,$6,$7,${STAMP('$8', '$9')},${STAMP('$10', '$11')},$12,$13,$14)`,
      [
        id,
        actor.tenant_id,
        siteId,
        revision,
        window.date,
        window.sequence,
        window.name,
        window.startDate,
        window.startMinute,
        window.endDate,
        window.endMinute,
        run.run_id,
        run.run_no,
        actor.id ?? null,
      ],
    );
  } catch (e) {
    // Two planners pressed Approve in the same moment. The unique index is what makes one of them
    // lose; saying so is better than handing back a database error.
    if (e?.code === '23505')
      return { problems: ['Somebody else approved this plant just now. Refresh and read theirs.'] };
    throw e;
  }
  await db.query(
    `INSERT INTO shift_jobs(tenant_id,approval_id,parent_lot,lot_id,sequence,operation_code,resource_id,
       machine,production_order_id,quantity,planned_start,planned_finish,material_released,gate_reason)
     SELECT $1,$2,p,l,s,o,r::uuid,m,po::uuid,q,${STAMP('sd', 'sm')},${STAMP('fd', 'fm')},rel,g
       FROM unnest($3::text[],$4::text[],$5::int[],$6::text[],$7::text[],$8::int[],$9::text[],
                   $10::numeric[],$11::text[],$12::int[],$13::text[],$14::int[],$15::boolean[],$16::text[])
            AS t(p,l,s,o,r,m,po,q,sd,sm,fd,fm,rel,g)`,
    [
      actor.tenant_id,
      id,
      jobs.map((j) => j.parentLot),
      jobs.map((j) => j.lotId),
      jobs.map((j) => j.sequence),
      jobs.map((j) => j.operationCode),
      jobs.map((j) => j.resourceId),
      jobs.map((j) => j.machine),
      jobs.map((j) => j.productionOrderId),
      jobs.map((j) => j.quantity),
      jobs.map((j) => j.startDate),
      jobs.map((j) => j.startMinute),
      jobs.map((j) => j.finishDate),
      jobs.map((j) => j.finishMinute),
      jobs.map((j) => j.materialReleased),
      jobs.map((j) => j.gateReason),
    ],
  );
  return {
    id,
    revision,
    summary: jobSummary(jobs),
    window,
    carried: { ...merged.totals, sentences: handoverSentences(merged) },
  };
}
