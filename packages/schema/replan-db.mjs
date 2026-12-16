// AV-13.4 (step 2) reading and writing the planner's re-plan requests. The replay's rules live
// in `../engines/replan.mjs`; this file fetches, inserts and decides nothing.

import { randomUUID } from 'node:crypto';
import { laneOverlaps, replan } from '../engines/replan.mjs';
import { tallies } from '../engines/report.mjs';
import { shiftRevisionIds } from './report-db.mjs';
import { openStopRows } from './stop-db.mjs';

// The staleness counter: how many entries this shift has had reported, across its revisions.
// Counting entries rather than keeping a version column is deliberate -- AV-13.1 refused to
// invent a counter before reporting existed, and now that the rows are here they are the count.
export async function reportedEvents(db, approvalIds) {
  if (!approvalIds.length) return 0;
  return Number(
    (
      await db.query(
        `SELECT count(*)::int AS n FROM operation_reports r
           JOIN report_sessions s ON s.id = r.session_id
          WHERE s.approval_id = ANY($1::uuid[])`,
        [approvalIds],
      )
    ).rows[0].n,
  );
}

async function jobsOf(db, approvalId) {
  return (
    await db.query(
      // AV-13.9 the item comes with the job, because a lane that changes item loses its setup
      // time and the replay has to pay for it.
      `SELECT j.parent_lot, j.lot_id, j.sequence, j.operation_code, j.resource_id, j.machine,
              j.production_order_id, j.quantity, j.planned_start, j.planned_finish,
              j.material_released, j.gate_reason, o.item_id
         FROM shift_jobs j JOIN production_orders o ON o.id = j.production_order_id
        WHERE j.approval_id = $1`,
      [approvalId],
    )
  ).rows;
}

async function entriesOf(db, approvalIds) {
  return (
    await db.query(
      `SELECT s.lot_id, s.sequence, r.good_quantity, r.reject_quantity
         FROM operation_reports r JOIN report_sessions s ON s.id = r.session_id
        WHERE s.approval_id = ANY($1::uuid[])`,
      [approvalIds],
    )
  ).rows;
}

async function laneRows(db, siteId) {
  const rows = (
    await db.query(
      'SELECT id, machine_count, changeover_minutes FROM resources WHERE site_id = $1',
      [siteId],
    )
  ).rows;
  return {
    machines: new Map(rows.map((r) => [r.id, Number(r.machine_count)])),
    changeovers: new Map(rows.map((r) => [r.id, Number(r.changeover_minutes ?? 0)])),
  };
}

const REQUEST = `SELECT q.*, a.revision AS current_revision,
         d.event_no, d.reason, d.machine, d.started_at, d.expected_return_at, d.returned_at,
         r.name AS resource_name, u.name AS raised_by_name, w.name AS decided_by_name,
         c.revision AS accepted_revision
    FROM replan_requests q
    JOIN downtime_events d ON d.id = q.downtime_event_id
    JOIN resources r ON r.id = d.resource_id
    JOIN shift_approvals a ON a.id = q.baseline_approval_id
    LEFT JOIN shift_approvals c ON c.id = q.accepted_approval_id
    LEFT JOIN app_users u ON u.id = q.raised_by
    LEFT JOIN app_users w ON w.id = q.decided_by`;

export async function requestRows(db, siteId, { open = false, limit = 50 } = {}) {
  return (
    await db.query(
      `${REQUEST} WHERE q.site_id = $1 ${open ? "AND q.state = 'open'" : ''}
        ORDER BY q.raised_at DESC LIMIT $2`,
      [siteId, limit],
    )
  ).rows;
}

export async function requestRow(db, siteId, requestId) {
  return (await db.query(`${REQUEST} WHERE q.id = $1 AND q.site_id = $2`, [requestId, siteId]))
    .rows[0];
}

// Raising the question. This is called when a supervisor confirms a stop, and it is the only
// thing a confirmation does to the plan: it asks. Nothing is re-planned until a planner accepts.
export async function raiseReplan(db, actor, siteId, { downtimeEventId, approval }) {
  if (!approval) return { problems: ['No shift has been approved for this plant yet.'] };
  const events = await reportedEvents(db, await shiftRevisionIds(db, approval.id));
  const no = (await db.query("SELECT next_number('replan') AS n")).rows[0].n;
  try {
    const row = (
      await db.query(
        `INSERT INTO replan_requests(id,tenant_id,site_id,request_no,downtime_event_id,
           baseline_approval_id,baseline_revision,baseline_events,raised_by)
         VALUES(gen_random_uuid(),current_setting('app.tenant_id')::uuid,$1,$2,$3,$4,$5,$6,$7)
         RETURNING id, request_no`,
        [siteId, no, downtimeEventId, approval.id, approval.revision, events, actor.id ?? null],
      )
    ).rows[0];
    return { id: row.id, requestNo: Number(row.request_no), baselineEvents: events };
  } catch (e) {
    // The partial unique index: one open question per stop. Confirming is already single-writer,
    // so this is the case where a stop was confirmed, dismissed and confirmed again.
    if (e?.code === '23505') return { problems: ['This stop has already asked for a re-plan.'] };
    throw e;
  }
}

// The proposal. Replayed every time it is asked for, never stored: a kept proposal is a second
// record of a plan, and it is wrong the moment anybody reports anything.
export async function proposalFor(db, siteId, requestId, { now = new Date() } = {}) {
  const request = await requestRow(db, siteId, requestId);
  if (!request) return null;
  const approval = (
    await db.query(
      `SELECT a.id, a.revision, a.shift_name, a.starts_at, a.ends_at,
              to_char(a.shift_date,'YYYY-MM-DD') AS shift_date
         FROM shift_approvals a WHERE a.site_id = $1 ORDER BY a.revision DESC LIMIT 1`,
      [siteId],
    )
  ).rows[0];
  if (!approval) return { request, problems: ['No shift is approved for this plant.'] };

  const ids = await shiftRevisionIds(db, approval.id);
  const [jobs, entries, stops, lanes, events] = await Promise.all([
    jobsOf(db, approval.id),
    entriesOf(db, ids),
    openStopRows(db, siteId),
    laneRows(db, siteId),
    reportedEvents(db, ids),
  ]);
  const proposal = replan({
    jobs,
    totals: tallies(entries),
    stops,
    machines: lanes.machines,
    changeovers: lanes.changeovers,
    now,
  });
  return {
    request,
    // What the planner is being shown this against. Accept has to be handed both numbers back.
    against: { revision: Number(approval.revision), events },
    approval,
    stops: stops.length,
    ...proposal,
  };
}

const STALE =
  'That proposal is out of date: the floor has moved on since it was drawn. Read the new one.';

// Accepting. The staleness check is the whole safety of this route: the planner is agreeing to a
// plan they were shown, and that plan was drawn against one revision and one entry count.
export async function acceptProposal(db, actor, siteId, requestId, { revision, events }) {
  const proposal = await proposalFor(db, siteId, requestId);
  if (!proposal) return { problems: ['That re-plan request was not found at this plant.'] };
  if (proposal.request.state !== 'open')
    return { problems: ['That request has already been answered.'] };
  if (proposal.problems?.length) return { problems: proposal.problems };
  if (Number(revision) !== proposal.against.revision || Number(events) !== proposal.against.events)
    return { problems: [STALE] };
  if (!proposal.changes.length)
    return { problems: ['This proposal changes nothing. There is nothing to approve.'] };
  // Belt and braces: the engine already refuses an overlapping plan, and the one mistake an
  // operator cannot work around is not worth trusting to a single check.
  if (laneOverlaps(proposal.rows).length)
    return { problems: ['That proposal puts two lots on one machine at one time.'] };

  const id = randomUUID();
  const next =
    Number(
      (
        await db.query(
          'SELECT coalesce(max(revision),0) AS r FROM shift_approvals WHERE site_id = $1',
          [siteId],
        )
      ).rows[0].r,
    ) + 1;
  try {
    await db.query(
      `INSERT INTO shift_approvals(id,tenant_id,site_id,revision,shift_date,shift_sequence,
         shift_name,starts_at,ends_at,run_id,run_no,approved_by)
       SELECT $1,tenant_id,site_id,$2,shift_date,shift_sequence,shift_name,starts_at,ends_at,
              run_id,run_no,$3
         FROM shift_approvals WHERE id = $4`,
      [id, next, actor.id ?? null, proposal.approval.id],
    );
  } catch (e) {
    if (e?.code === '23505') return { problems: [STALE] };
    throw e;
  }
  const rows = proposal.rows;
  await db.query(
    `INSERT INTO shift_jobs(tenant_id,approval_id,parent_lot,lot_id,sequence,operation_code,
       resource_id,machine,production_order_id,quantity,planned_start,planned_finish,
       material_released,gate_reason)
     SELECT $1,$2,p,l,s,o,r::uuid,m,po::uuid,q,st::timestamptz,fi::timestamptz,rel,g
       FROM unnest($3::text[],$4::text[],$5::int[],$6::text[],$7::text[],$8::int[],$9::text[],
                   $10::numeric[],$11::text[],$12::text[],$13::boolean[],$14::text[])
            AS t(p,l,s,o,r,m,po,q,st,fi,rel,g)`,
    [
      actor.tenant_id,
      id,
      rows.map((j) => j.parentLot),
      rows.map((j) => j.lotId),
      rows.map((j) => j.sequence),
      rows.map((j) => j.operationCode),
      rows.map((j) => j.resourceId),
      rows.map((j) => j.machine),
      rows.map((j) => j.productionOrderId),
      rows.map((j) => j.quantity),
      rows.map((j) => j.plannedStart),
      rows.map((j) => j.plannedFinish),
      rows.map((j) => j.materialReleased),
      rows.map((j) => j.gateReason),
    ],
  );
  const done = await db.query(
    `UPDATE replan_requests SET state='accepted',decided_by=$2,decided_at=now(),
            accepted_approval_id=$3
      WHERE id=$1 AND state='open'`,
    [requestId, actor.id ?? null, id],
  );
  if (!done.rowCount) return { problems: ['That request was answered while you were reading it.'] };
  return {
    id: requestId,
    approvalId: id,
    revision: next,
    requestNo: Number(proposal.request.request_no),
    summary: proposal.summary,
    message: `Revision ${next} approved from this proposal.`,
  };
}

// Dismissing. A refusal with a reason, because "no" on its own is how a floor learns that
// reporting a stop achieves nothing.
export async function dismissRequest(db, actor, siteId, requestId, reason) {
  const request = await requestRow(db, siteId, requestId);
  if (!request) return { problems: ['That re-plan request was not found at this plant.'] };
  if (request.state !== 'open') return { problems: ['That request has already been answered.'] };
  const said = String(reason ?? '').trim();
  if (!said) return { problems: ['Say why the schedule is being left as it is.'] };
  const done = await db.query(
    `UPDATE replan_requests SET state='dismissed',decided_by=$2,decided_at=now(),dismiss_reason=$3
      WHERE id=$1 AND state='open'`,
    [requestId, actor.id ?? null, said.slice(0, 200)],
  );
  if (!done.rowCount) return { problems: ['That request was answered while you were reading it.'] };
  return {
    id: requestId,
    requestNo: Number(request.request_no),
    message: `Request ${Number(request.request_no)} left as it is.`,
  };
}
