// AV-13.7 (step 2) reading and writing the planner's move requests. The rules are in
// `../engines/moverequest.mjs`; this file fetches, inserts and decides nothing.
//
// The proposal is never stored. `moveProposalFor` replays it from the live schedule every time it
// is asked for, which is why reading one is free of consequence and why Accept has to be handed
// back the three numbers the planner read it against.

import { randomUUID } from 'node:crypto';
import { impact, snapshot } from '../engines/decisions.mjs';
import { oidOf } from '../engines/scheduler.mjs';
import { moveProblems, resequence } from '../engines/moverequest.mjs';
import { planningStatus } from './planning-db.mjs';
import { currentApproval, shiftRevisionIds } from './report-db.mjs';
import { reportedEvents } from './replan-db.mjs';
import {
  decisionContext,
  describeImpact,
  recordDecision,
  savePlan,
  scheduleWith,
} from './schedule-db.mjs';

// What the plant's current shift has had reported against it. This pair is the gate and the
// baseline both: a plant with no approved shift has reported nothing, so a move there commits.
export async function shiftEntries(db, siteId) {
  const approval = await currentApproval(db, siteId);
  if (!approval) return { approval: null, events: 0 };
  return {
    approval,
    events: await reportedEvents(db, await shiftRevisionIds(db, approval.id)),
  };
}

const REQUEST = `SELECT q.*, u.name AS raised_by_name, w.name AS decided_by_name,
         d.decision_no AS accepted_decision_no
    FROM schedule_move_requests q
    LEFT JOIN planning_decisions d ON d.id = q.accepted_decision_id
    LEFT JOIN app_users u ON u.id = q.raised_by
    LEFT JOIN app_users w ON w.id = q.decided_by`;

const asRequest = (r) =>
  r && {
    id: r.id,
    requestNo: Number(r.request_no),
    movedOrder: r.moved_order,
    targetOrder: r.target_order,
    position: r.move_position,
    state: r.state,
    baseline: {
      revision: Number(r.baseline_revision),
      events: Number(r.baseline_events),
      runNo: Number(r.baseline_run_no),
    },
    raisedBy: r.raised_by_name ?? null,
    raisedAt: r.raised_at,
    decidedBy: r.decided_by_name ?? null,
    decidedAt: r.decided_at,
    decisionNo: r.accepted_decision_no === null ? null : Number(r.accepted_decision_no),
    dismissReason: r.dismiss_reason,
  };

export async function moveRequestRows(db, siteId, { open = false, limit = 50 } = {}) {
  return (
    await db.query(
      `${REQUEST} WHERE q.site_id = $1 ${open ? "AND q.state = 'open'" : ''}
        ORDER BY q.request_no DESC LIMIT $2`,
      [siteId, limit],
    )
  ).rows.map(asRequest);
}

export async function moveRequestRow(db, siteId, requestId) {
  return asRequest(
    (await db.query(`${REQUEST} WHERE q.site_id = $1 AND q.id = $2`, [siteId, requestId])).rows[0],
  );
}

export async function raiseMove(
  db,
  actor,
  siteId,
  { approval, events, runNo, movedOrder, targetOrder, position },
) {
  const no = (await db.query("SELECT next_number('move_request') AS n")).rows[0].n;
  try {
    const row = (
      await db.query(
        `INSERT INTO schedule_move_requests(id,tenant_id,site_id,request_no,moved_order,
           target_order,move_position,baseline_approval_id,baseline_revision,baseline_events,
           baseline_run_no,raised_by)
         VALUES($1,current_setting('app.tenant_id')::uuid,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         RETURNING id, request_no`,
        [
          randomUUID(),
          siteId,
          no,
          movedOrder,
          targetOrder,
          position,
          approval.id,
          approval.revision,
          events,
          runNo,
          actor.id ?? null,
        ],
      )
    ).rows[0];
    return { id: row.id, requestNo: Number(row.request_no) };
  } catch (e) {
    // The partial unique index: one open question per order.
    if (e?.code === '23505')
      return {
        problems: [`A request to move ${movedOrder} is already with the planner.`],
      };
    throw e;
  }
}

// The proposal, replayed. Nothing here is stored and reading it is free of consequence: it is the
// same plan the planner would see if they asked the schedule itself, with the move applied.
//
// Accepting needs the context this built, not a second one: `decisionContext` is the whole
// schedule and reading it twice in one request is both slow and two chances to disagree. So the
// replay keeps it and the route that only reads the proposal drops it.
export async function moveProposalFor(db, siteId, requestId) {
  const replayed = await replayMove(db, siteId, requestId);
  if (!replayed) return null;
  const { dc: _dropped, ...proposal } = replayed;
  return proposal;
}

// Which orders of the plan the floor has already started, by the name the plan calls them.
export const startedRefs = (dc) =>
  new Set((dc?.units ?? []).filter((u) => dc?.base?.started?.has?.(u.id)).map((u) => oidOf(u)));

async function replayMove(db, siteId, requestId) {
  const request = await moveRequestRow(db, siteId, requestId);
  if (!request) return null;
  const status = await planningStatus(db);
  const dc = await decisionContext(db, siteId);
  const { approval, events } = await shiftEntries(db, siteId);
  const against = {
    revision: Number(approval?.revision ?? 0),
    events,
    runNo: Number(status.current?.run_no ?? 0),
    version: Number(dc?.row?.version ?? 0),
  };
  // A recalculation in flight is not a changed plan, but it is not a readable one either.
  if (!status.upToDate)
    return {
      request,
      against,
      dc,
      problems: ['The schedule is being recalculated. Read this request again in a few seconds.'],
      impact: null,
    };
  const ids = dc ? [...new Set(dc.units.map(oidOf))] : [];
  // AV-13.9. The floor reports against lots, and the plan is sequenced by order, so the orders
  // the floor has started are named here in the plan's own terms before the rules see them.
  const started = startedRefs(dc);
  const problems = moveProblems({ request, against, ids, started });
  if (problems.length) return { request, against, dc, problems, impact: null };
  const manualOrder = resequence(ids, request.movedOrder, request.targetOrder, request.position);
  const after = scheduleWith(dc, {
    ...dc.plan,
    manualOrder,
    groups: dc.plan?.groups ?? [],
    releases: dc.plan?.releases ?? new Map(),
  });
  const imp = impact(snapshot(dc.units, dc.ctx), snapshot(after.units, dc.ctx), request.movedOrder);
  return {
    request,
    against,
    dc,
    problems: [],
    from: ids.indexOf(request.movedOrder) + 1,
    to: [...new Set(after.units.map(oidOf))].indexOf(request.movedOrder) + 1,
    impact: describeImpact(dc, imp),
    manualOrder,
  };
}

// Accepting does exactly what the move route used to do in one request -- saves the plan and
// records the decision -- and refuses outright if any of the three numbers the planner read the
// proposal against has moved since.
export async function acceptMove(db, actor, siteId, requestId, read) {
  const proposal = await replayMove(db, siteId, requestId);
  if (!proposal) return { problems: ['That move request was not found at this plant.'] };
  if (proposal.problems.length) return { problems: proposal.problems };
  // Asked again at Accept, not only when the proposal was drawn: a question can sit in an inbox
  // while somebody starts the very order it is about.
  const stale = moveProblems({
    request: proposal.request,
    against: proposal.against,
    read,
    started: startedRefs(proposal.dc),
  });
  if (stale.length) return { problems: stale };
  const row = proposal.dc.row ?? {};
  await savePlan(db, actor.tenant_id, siteId, {
    manual_order: proposal.manualOrder,
    groups: row.groups ?? [],
    releases: row.releases ?? {},
  });
  const d = await recordDecision(
    db,
    actor,
    siteId,
    proposal.against.runNo,
    'move',
    [proposal.request.movedOrder],
    {
      from: proposal.from,
      to: proposal.to,
      target: proposal.request.targetOrder,
      position: proposal.request.position,
      impact: proposal.impact,
      // Said out loud in the record: this one was asked before it was taken.
      moveRequestNo: proposal.request.requestNo,
    },
  );
  const answered = await answerMove(db, actor, siteId, requestId, {
    state: 'accepted',
    decisionId: d.id,
    reason: '',
  });
  if (!answered) return { problems: ['That request has already been answered.'] };
  return {
    requestNo: proposal.request.requestNo,
    decisionNo: d.no,
    from: proposal.from,
    to: proposal.to,
    impact: proposal.impact,
  };
}

export async function dismissMove(db, actor, siteId, requestId, reason) {
  const request = await moveRequestRow(db, siteId, requestId);
  if (!request) return { problems: ['That move request was not found at this plant.'] };
  if (request.state !== 'open') return { problems: ['That request has already been answered.'] };
  // "No" without a reason is how a planner's inbox becomes a bin.
  if (!reason) return { problems: ['Say why this move is not being made.'] };
  if (reason.length > 200) return { problems: ['Keep the reason to 200 characters or fewer.'] };
  const answered = await answerMove(db, actor, siteId, requestId, {
    state: 'dismissed',
    decisionId: null,
    reason,
  });
  if (!answered) return { problems: ['That request has already been answered.'] };
  return { requestNo: request.requestNo, reason };
}

// One answer, settled by the row itself: the WHERE clause is the race, not a read before it.
async function answerMove(db, actor, siteId, requestId, { state, decisionId, reason }) {
  return (
    (
      await db.query(
        `UPDATE schedule_move_requests
            SET state = $1, decided_by = $2, decided_at = now(),
                accepted_decision_id = $3, dismiss_reason = $4
          WHERE id = $5 AND site_id = $6 AND state = 'open'
          RETURNING id`,
        [state, actor.id ?? null, decisionId, reason, requestId, siteId],
      )
    ).rowCount > 0
  );
}
