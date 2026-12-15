// AV-13.4 (step 1) reading and writing machine stops. Rules live in `../engines/stop.mjs`;
// this file fetches and inserts, and decides nothing.

import { confirmProblems, returnProblems, stopProblems } from '../engines/stop.mjs';

const WITH_NAMES = `SELECT d.id, d.event_no, d.resource_id, d.machine, d.reason, d.reason_id,
         d.started_at, d.expected_return_at, d.returned_at, d.confirmed_at, d.confirmed_by,
         d.logged_by AS started_by, d.minutes, d.state,
         r.name AS resource, r.code AS resource_code,
         coalesce(u.name,'') AS started_by_name, coalesce(c.name,'') AS confirmed_by_name
    FROM downtime_events d
    JOIN resources r ON r.id=d.resource_id
    LEFT JOIN app_users u ON u.id=d.logged_by
    LEFT JOIN app_users c ON c.id=d.confirmed_by`;

// Every stop still open at this plant. Only rows with a clock: an AV-9 row is a record of
// minutes already lost, not a machine that is standing still now.
export async function openStopRows(db, siteId) {
  return (
    await db.query(
      `${WITH_NAMES} WHERE d.site_id=$1 AND d.started_at IS NOT NULL AND d.returned_at IS NULL
        ORDER BY d.started_at`,
      [siteId],
    )
  ).rows;
}

export async function stopRow(db, siteId, stopId) {
  return (await db.query(`${WITH_NAMES} WHERE d.id=$1 AND d.site_id=$2`, [stopId, siteId])).rows[0];
}

// Reporting a stop. The expected return is written as a moment, not a duration, because that is
// what everybody downstream asks for -- the planner, the supervisor's overdue flag, and the
// minutes the scheduler derives.
// `reasons` is handed in rather than read here: `report-db.mjs` needs this file's open stops, so
// the dependency between the two runs one way only.
export async function reportStop(
  db,
  actor,
  siteId,
  { resourceId, machine, reasonCode, minutes },
  reasons = [],
) {
  const stops = await openStopRows(db, siteId);
  const problems = stopProblems({
    stops,
    resourceId,
    machine,
    reasonCode,
    expectedMinutes: minutes,
    reasons,
  });
  if (problems.length) return { problems };
  const reason = reasons.find((r) => r.code === reasonCode);
  const no = (await db.query("SELECT next_number('downtime') AS n")).rows[0].n;
  try {
    const row = (
      await db.query(
        `INSERT INTO downtime_events
           (id,tenant_id,site_id,event_no,resource_id,machine,event_date,reason,reason_id,
            logged_by,started_at,expected_return_at)
         VALUES(gen_random_uuid(),current_setting('app.tenant_id')::uuid,$1,$2,$3,$4,
                current_date,$5,$6,$7,now(),now() + ($8 || ' minutes')::interval)
         RETURNING id, event_no`,
        [
          siteId,
          no,
          resourceId,
          machine,
          reason.name,
          reason.id,
          actor.id,
          String(Number(minutes)),
        ],
      )
    ).rows[0];
    return {
      id: row.id,
      eventNo: Number(row.event_no),
      message: `DT-${Number(row.event_no)} reported. This machine cannot start a lot until its return is recorded.`,
    };
  } catch (e) {
    // The partial unique index on open stops. Two operators at one machine is a race, and the
    // database is what settles it.
    if (e?.code === '23505')
      return { problems: ['This machine was reported down just now. Refresh and read it.'] };
    throw e;
  }
}

// A supervisor confirming. Nothing about the machine changes: what changes is that the planner
// is now being asked to look at the schedule.
export async function confirmStop(db, actor, siteId, stopId) {
  const stop = await stopRow(db, siteId, stopId);
  const problems = confirmProblems({ stop, actorId: actor.id });
  if (problems.length) return { problems };
  const done = await db.query(
    'UPDATE downtime_events SET confirmed_by=$2,confirmed_at=now(),updated_at=now() WHERE id=$1 AND confirmed_at IS NULL AND returned_at IS NULL',
    [stop.id, actor.id],
  );
  if (!done.rowCount)
    return { problems: ['That stop changed while you were reading it. Refresh and try again.'] };
  return {
    id: stop.id,
    eventNo: Number(stop.event_no),
    message: `DT-${Number(stop.event_no)} confirmed.`,
  };
}

// Recording the return. The event closes here, which is what takes it out of the plan: the
// scheduler reads open events only.
export async function recordReturn(db, actor, siteId, { resourceId, machine }) {
  const stops = await openStopRows(db, siteId);
  const stop =
    stops.find(
      (s) =>
        s.resource_id === resourceId &&
        (s.machine === null || Number(s.machine) === Number(machine)),
    ) ?? null;
  const problems = returnProblems({ stop });
  if (problems.length) return { problems };
  const done = await db.query(
    "UPDATE downtime_events SET returned_at=now(),state='closed',updated_at=now() WHERE id=$1 AND returned_at IS NULL RETURNING extract(epoch FROM (returned_at - started_at))/60 AS minutes",
    [stop.id],
  );
  if (!done.rowCount)
    return { problems: ['That machine was already recorded back. Refresh and read it.'] };
  const down = Math.round(Number(done.rows[0].minutes));
  return {
    id: stop.id,
    eventNo: Number(stop.event_no),
    downMinutes: down,
    message: `DT-${Number(stop.event_no)} closed after ${down} minute(s). This machine can start a lot again.`,
  };
}
