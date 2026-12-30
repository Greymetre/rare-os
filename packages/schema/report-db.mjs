// AV-13.3 reading and writing what the floor reported. The rules are in
// `../engines/report.mjs`; this file fetches, inserts, and never decides.

import {
  endProblems,
  laneBoard,
  laneOperations,
  nextOnLane,
  operationKey,
  remakeRequests,
  scanResult,
  sequenceExceptions,
  startProblems,
  tallies,
} from '../engines/report.mjs';
import { laneStop } from '../engines/stop.mjs';
import { floorRole } from '../engines/shopfloor.mjs';
import { openStopRows } from './stop-db.mjs';
import { randomUUID } from 'node:crypto';

// The revision the floor is working to: the newest approved one for this plant.
export async function currentApproval(db, siteId) {
  return (
    await db.query(
      `SELECT a.id, a.revision, a.shift_name, a.shift_sequence, a.starts_at, a.ends_at,
              to_char(a.shift_date,'YYYY-MM-DD') AS shift_date
         FROM shift_approvals a WHERE a.site_id=$1 ORDER BY a.revision DESC LIMIT 1`,
      [siteId],
    )
  ).rows[0];
}

async function jobsOf(db, approvalId) {
  return (
    await db.query(
      `SELECT parent_lot, lot_id, sequence, operation_code, resource_id, machine,
              production_order_id, quantity, planned_start, planned_finish, material_released
         FROM shift_jobs WHERE approval_id=$1`,
      [approvalId],
    )
  ).rows;
}

// Every revision of the same shift at this plant.
//
// AV-13.4: reports belong to the **shift**, not to the revision that happened to be current when
// they were made. Accepting a re-plan writes a new revision, and the work already reported has to
// keep counting against it -- otherwise the first thing an operator would see after a re-plan is
// a lot they finished an hour ago, offered again.
export async function shiftRevisionIds(db, approvalId) {
  return (
    await db.query(
      `SELECT a.id FROM shift_approvals a
         JOIN shift_approvals b
           ON b.site_id = a.site_id AND b.shift_date = a.shift_date
          AND b.shift_sequence = a.shift_sequence
        WHERE b.id = $1 ORDER BY a.revision`,
      [approvalId],
    )
  ).rows.map((r) => r.id);
}

// Every entry of the shift, with the operation it belongs to. The quantities are summed by
// the engine, not here: a SUM in SQL and a SUM in the engine would be the same rule in two
// places, and only one of them is unit-tested.
async function entriesOf(db, approvalIds) {
  return (
    await db.query(
      `SELECT r.id, r.good_quantity, r.reject_quantity, r.reported_at,
              s.lot_id, s.sequence, j.parent_lot, j.operation_code,
              n.name AS reject_reason_name, u.name AS reported_by_name
         FROM operation_reports r
         JOIN report_sessions s ON s.id=r.session_id
         JOIN shift_jobs j
           ON j.approval_id=s.approval_id AND j.lot_id=s.lot_id AND j.sequence=s.sequence
         LEFT JOIN shopfloor_reasons n ON n.id=r.reject_reason_id
         LEFT JOIN app_users u ON u.id=r.reported_by
        WHERE s.approval_id = ANY($1::uuid[])
        ORDER BY r.reported_at`,
      [approvalIds],
    )
  ).rows;
}

async function sessionsOf(db, approvalIds, { open = false } = {}) {
  return (
    await db.query(
      `SELECT s.id, s.lot_id, s.sequence, s.resource_id, s.machine, s.started_at, s.ended_at,
              s.sequence_reason_id, n.name AS sequence_reason_name, u.name AS started_by_name
         FROM report_sessions s
         LEFT JOIN shopfloor_reasons n ON n.id=s.sequence_reason_id
         LEFT JOIN app_users u ON u.id=s.started_by
        WHERE s.approval_id = ANY($1::uuid[]) ${open ? 'AND s.ended_at IS NULL' : ''}
        ORDER BY s.started_at`,
      [approvalIds],
    )
  ).rows;
}

export async function reasonsOf(db, kind) {
  return (
    await db.query(
      `SELECT id, code, name, kind, active FROM shopfloor_reasons
        WHERE kind=$1 AND active ORDER BY name`,
      [kind],
    )
  ).rows;
}

// The machines an operator may pick. It is not the masters list: an operator holds no
// `masters.read`, and needs nothing from a resource but its name and how many lanes it has.
// Which section this person reports in, or null when the whole plant is theirs. An operator works
// one section and nobody else on the floor does: a supervisor who could not reach a lane in
// another section could not confirm its stop. `sectionId: null` is an operator posted nowhere,
// which is not the same answer as "every lane" and must never collapse into it.
export async function reportingScope(db, siteId, actor) {
  if (floorRole(actor?.permissions ?? []) !== 'operator') return null;
  // A plant with no sections has no section to confine anyone to: every machine is unplaced, so
  // "a machine outside my section" is not a state that plant can be in. Whether such a plant
  // should run a floor at all is a different question, and it is already asked in the readiness
  // checklist; it is not answered here by freezing the floor of a plant halfway through setup.
  const sectioned = await db.query(
    'SELECT 1 FROM plant_sections WHERE site_id=$1 AND active LIMIT 1',
    [siteId],
  );
  if (!sectioned.rowCount) return null;
  const posted = await db.query(
    'SELECT section_id FROM user_sections WHERE site_id=$1 AND user_id=$2',
    [siteId, actor.id],
  );
  return { sectionId: posted.rows[0]?.section_id ?? null };
}

// True when this machine is not one this person may report on. Asked again by every mutation
// rather than trusted from the list: the list is a convenience, the lane is the authorisation.
export async function laneOutsideScope(db, siteId, scope, resourceId) {
  if (!scope) return false;
  if (!scope.sectionId) return true;
  const row = await db.query('SELECT section_id FROM resources WHERE id=$1 AND site_id=$2', [
    resourceId,
    siteId,
  ]);
  return row.rows[0]?.section_id !== scope.sectionId;
}

export async function machinesOf(db, siteId, scope = null) {
  // An operator posted nowhere gets an empty list, not the plant: `floorAccess` already explains
  // that state on the floor screen, and a machine they may not report on has no business here.
  if (scope && !scope.sectionId) return [];
  return (
    await db.query(
      `SELECT r.id, r.code, r.name, r.machine_count, s.name AS section_name
         FROM resources r LEFT JOIN plant_sections s ON s.id=r.section_id
        WHERE r.site_id=$1 AND r.active AND ($2::uuid IS NULL OR r.section_id=$2::uuid)
        ORDER BY s.name NULLS FIRST, r.code`,
      [siteId, scope?.sectionId ?? null],
    )
  ).rows;
}

async function laneOf(db, siteId, resourceId) {
  return (
    await db.query(
      `SELECT r.id, r.code, r.name, r.machine_count, r.section_id, s.name AS section_name
         FROM resources r LEFT JOIN plant_sections s ON s.id=r.section_id
        WHERE r.id=$1 AND r.site_id=$2`,
      [resourceId, siteId],
    )
  ).rows[0];
}

// Everything one machine's screen needs in a single read, so no screen assembles a rule itself.
export async function machineBoard(db, siteId, { resourceId, machine }) {
  const approval = await currentApproval(db, siteId);
  const lane = await laneOf(db, siteId, resourceId);
  // A lane number past the resource's machine count is not an empty board, it is the wrong
  // machine: the operator is reading a screen that can never show their work.
  const wrongLane = lane && Number(machine) > Number(lane.machine_count);
  if (!approval || !lane || wrongLane)
    return {
      approval: approval ?? null,
      lane: lane ?? null,
      jobs: [],
      next: null,
      running: null,
      stop: null,
      problems: [
        !lane
          ? 'That machine is not in this plant.'
          : wrongLane
            ? `${lane.name} has ${lane.machine_count} machine(s). Choose one of those.`
            : 'No shift has been approved for this plant yet. Ask the planner to approve one.',
      ],
    };
  const shift = await shiftRevisionIds(db, approval.id);
  // Every run of this revision, not only the open ones: the board now says how long each
  // operation took, and that cannot be read off a run that is still going. The open ones are the
  // same rows, filtered -- one read where there used to be two, and no chance of the two
  // disagreeing about what is running.
  const [jobs, entries, runs, stops] = await Promise.all([
    jobsOf(db, approval.id),
    entriesOf(db, shift),
    sessionsOf(db, shift),
    openStopRows(db, siteId),
  ]);
  const totals = tallies(entries);
  const mine = laneOperations(jobs, { resourceId, machine });
  const hereRuns = runs.filter(
    (s) => s.resource_id === resourceId && Number(s.machine) === Number(machine),
  );
  const onLane = hereRuns.filter((s) => !s.ended_at);
  return {
    approval,
    lane: { ...lane, machine: Number(machine) },
    jobs: laneBoard(jobs, mine, totals, onLane, hereRuns),
    next: nextOnLane(jobs, mine, totals, onLane),
    running: onLane[0] ?? null,
    stop: laneStop(stops, { resourceId, machine }),
    problems: [],
  };
}

// What a supervisor reads back: the entries of the revision, the remakes they imply, and the
// lots somebody took out of the scheduler's order.
export async function reportLog(db, siteId) {
  const approval = await currentApproval(db, siteId);
  if (!approval) return { approval: null, remakes: [], exceptions: [] };
  const shift = await shiftRevisionIds(db, approval.id);
  const [entries, sessions] = await Promise.all([entriesOf(db, shift), sessionsOf(db, shift)]);
  // The entries themselves are deliberately not returned. The shift report -- planned against
  // completed, partly done and not started -- is AV-13.5's, and it will decide what that reading
  // is. What AV-13.3 owes a supervisor is the two things reporting creates: rejections waiting to
  // be remade, and lots started out of the scheduler's order.
  return {
    approval,
    remakes: remakeRequests(entries),
    exceptions: sequenceExceptions(sessions),
  };
}

// Checking a scanned slip against a lane. Writes nothing: an operator may scan the wrong lot and
// be told so without leaving a trace of having done it.
export async function checkScan(db, siteId, { resourceId, machine, lotId, reasonCode }) {
  const approval = await currentApproval(db, siteId);
  if (!approval) return { ok: false, message: 'No shift has been approved for this plant yet.' };
  const shift = await shiftRevisionIds(db, approval.id);
  // `lanes` is every machine of the plant, not of the operator's section: a refusal that can say
  // where the lot actually is needs the name of a lane they cannot report on, which is exactly
  // the lane they have to walk to.
  const [jobs, entries, open, reasons, stops, lanes] = await Promise.all([
    jobsOf(db, approval.id),
    entriesOf(db, shift),
    sessionsOf(db, shift, { open: true }),
    reasonsOf(db, 'sequence'),
    openStopRows(db, siteId),
    machinesOf(db, siteId),
  ]);
  const totals = tallies(entries);
  const mine = laneOperations(jobs, { resourceId, machine });
  const onLane = open.filter(
    (s) => s.resource_id === resourceId && Number(s.machine) === Number(machine),
  );
  return {
    ...scanResult({
      jobs,
      laneJobs: mine,
      totals,
      openSessions: onLane,
      scannedLotId: lotId,
      reasonCode,
      reasons,
      stop: laneStop(stops, { resourceId, machine }),
      lanes,
    }),
    revision: approval.revision,
  };
}

// Starting a run. The scan is checked again here rather than trusted from the earlier call: in
// between, another operator may have finished the upstream batch or started this very lane.
export async function startRun(db, actor, siteId, { resourceId, machine, lotId, reasonCode }) {
  const approval = await currentApproval(db, siteId);
  if (!approval) return { problems: ['No shift has been approved for this plant yet.'] };
  const shift = await shiftRevisionIds(db, approval.id);
  const [jobs, entries, open, reasons, stops, lanes] = await Promise.all([
    jobsOf(db, approval.id),
    entriesOf(db, shift),
    sessionsOf(db, shift, { open: true }),
    reasonsOf(db, 'sequence'),
    openStopRows(db, siteId),
    machinesOf(db, siteId),
  ]);
  const totals = tallies(entries);
  const mine = laneOperations(jobs, { resourceId, machine });
  const onLane = open.filter(
    (s) => s.resource_id === resourceId && Number(s.machine) === Number(machine),
  );
  const stop = laneStop(stops, { resourceId, machine });
  const scan = scanResult({
    jobs,
    laneJobs: mine,
    totals,
    openSessions: onLane,
    scannedLotId: lotId,
    reasonCode,
    reasons,
    stop,
    lanes,
  });
  if (!scan.ok) return { problems: [scan.message], needsReason: scan.needsReason === true };
  const job = mine.find(
    (x) => operationKey(x.lot_id, x.sequence) === operationKey(scan.lotId, scan.sequence),
  );
  const problems = startProblems({ jobs, laneJobs: mine, totals, openSessions: onLane, job, stop });
  if (problems.length) return { problems };

  const id = randomUUID();
  try {
    await db.query(
      `INSERT INTO report_sessions
         (id,tenant_id,site_id,approval_id,lot_id,sequence,resource_id,machine,started_by,sequence_reason_id)
       VALUES($1,current_setting('app.tenant_id')::uuid,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        id,
        siteId,
        approval.id,
        job.lot_id,
        Number(job.sequence),
        resourceId,
        Number(machine),
        actor.id,
        scan.sequenceReasonId,
      ],
    );
  } catch (e) {
    // The partial unique index on open sessions. Two tablets on one machine is a race the
    // database settles, and the loser is told in a sentence rather than a constraint name.
    if (e?.code === '23505')
      return {
        problems: ['Another run was started on this machine just now. Refresh and read it.'],
      };
    throw e;
  }
  return {
    id,
    revision: approval.revision,
    lotId: job.lot_id,
    sequence: Number(job.sequence),
    outOfSequence: scan.sequenceReasonId !== null,
    message: `Started ${job.lot_id}${scan.sequenceReasonId ? ' · sequence exception recorded' : ''}.`,
  };
}

// Ending a run and recording what came off it. The entry and the closing of the session are one
// transaction (`scoped` holds it), so a run can never be closed with nothing reported against it.
export async function endRun(db, actor, siteId, { resourceId, machine, good, reject, reasonCode }) {
  const approval = await currentApproval(db, siteId);
  if (!approval) return { problems: ['No shift has been approved for this plant yet.'] };
  const shift = await shiftRevisionIds(db, approval.id);
  const [jobs, entries, open, reasons] = await Promise.all([
    jobsOf(db, approval.id),
    entriesOf(db, shift),
    sessionsOf(db, shift, { open: true }),
    reasonsOf(db, 'reject'),
  ]);
  const totals = tallies(entries);
  const session =
    open.find((s) => s.resource_id === resourceId && Number(s.machine) === Number(machine)) ?? null;
  const job = session
    ? jobs.find(
        (x) =>
          operationKey(x.lot_id, x.sequence) === operationKey(session.lot_id, session.sequence),
      )
    : null;
  const problems = endProblems({
    jobs,
    totals,
    job,
    session,
    good,
    reject,
    reasonCode,
    reasons,
  });
  if (problems.length) return { problems };

  const reason = Number(reject) > 0 ? reasons.find((r) => r.code === reasonCode) : null;
  const id = randomUUID();
  await db.query(
    `INSERT INTO operation_reports
       (id,tenant_id,session_id,good_quantity,reject_quantity,reject_reason_id,reported_by)
     VALUES($1,current_setting('app.tenant_id')::uuid,$2,$3,$4,$5,$6)`,
    [id, session.id, Number(good), Number(reject), reason?.id ?? null, actor.id],
  );
  const closed = await db.query(
    'UPDATE report_sessions SET ended_at=now() WHERE id=$1 AND ended_at IS NULL',
    [session.id],
  );
  if (!closed.rowCount)
    return { problems: ['That run was already ended. Refresh and read what was reported.'] };

  // Read the operation back through the engine so the answer is the same rule the screen uses.
  const after = tallies([
    ...entries,
    {
      lot_id: session.lot_id,
      sequence: session.sequence,
      good_quantity: good,
      reject_quantity: reject,
    },
  ]);
  const mine = laneOperations(jobs, { resourceId, machine });
  const row = laneBoard(jobs, mine, after, []).find(
    (x) => operationKey(x.lotId, x.sequence) === operationKey(session.lot_id, session.sequence),
  );
  return {
    id,
    revision: approval.revision,
    lotId: session.lot_id,
    status: row?.status ?? 'paused',
    open: row?.open ?? 0,
    message:
      row?.status === 'done'
        ? `${session.lot_id} finished on this operation.`
        : `${session.lot_id} reported. ${row?.open ?? 0} still open on this operation.`,
  };
}
