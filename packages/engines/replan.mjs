// AV-13.4 (step 2) the constrained replay: what the shift looks like once a lane is standing
// still and part of the work has already been done.
//
// Pure rules. No database, no clock of its own -- `now` is handed in, so a test can place a stop
// and a half-finished lot wherever it likes.
//
// This is a **replay of the approved revision**, not a re-run of the planner's scheduler. The
// scheduler (AV-6 to AV-9) answers a different question -- what should this plant make, in what
// order, from orders and buffers -- and re-running it mid-shift would re-sequence work an
// operator has already started. The ordinary path is left exactly where it is, and this walks the
// frozen rows instead, keeping:
//
//   * the sequence the planner approved (a lane's queue stays in its order),
//   * what has already been reported (a finished operation is history; a half-done one keeps the
//     part that was made and moves only the rest),
//   * every lane that is still running (only the stopped lane's work is touched),
//
// and changing only what the stop forces: the lane that cannot run, and the times behind it.
//
// Two things it will not do, both deliberate:
//   * It does not move work that is not blocked. A proposal that reshuffles a plant because one
//     machine stopped is a proposal nobody accepts, and a planner who stops reading proposals is
//     worse off than one who never had them.
//   * It does not invent a quantity. A split carries the part already reported on one row and the
//     remainder on the other; the two always add back to what was planned.

import { inputQuantity, isDone, nothingToWork, reported } from './report.mjs';

const MAX_LOT_ID = 60; // shift_jobs.lot_id
// A minute. Below this a "change" is the clock ticking while the planner reads, not news.
const WORTH_SAYING = 60 * 1000;

const ms = (value) => {
  const t = typeof value === 'number' ? value : Date.parse(String(value ?? ''));
  return Number.isFinite(t) ? t : null;
};
const iso = (t) => new Date(t).toISOString();
const laneKey = (resourceId, machine) => `${resourceId}|${Number(machine)}`;

// Minutes per unit, taken from the window the planner approved. Nothing here invents a cycle
// time: the baseline already carries one, and a replay that re-derived it from the routing could
// disagree with the plan the floor is holding on paper.
export function rateOf(job) {
  const from = ms(job?.planned_start);
  const to = ms(job?.planned_finish);
  const quantity = Number(job?.quantity) || 0;
  if (from === null || to === null || quantity <= 0) return 0;
  return Math.max(0, (to - from) / quantity);
}

// Which lanes cannot run, and from when they can. A stop against the whole resource (`machine`
// null) is every machine on it. An expected return that has already passed does not open the
// lane -- step 1's rule -- so for planning it is "from now", which is the earliest the work could
// possibly restart.
export function blockedLanes(stops = [], machines = new Map(), now = Date.now()) {
  const moment = ms(now) ?? Date.now();
  const out = new Map(); // laneKey -> free-again epoch ms
  for (const stop of stops) {
    if (stop.returned_at || !stop.started_at) continue;
    const until = Math.max(ms(stop.expected_return_at) ?? moment, moment);
    const count = Number(machines.get(stop.resource_id) ?? 0) || 0;
    const lanes =
      stop.machine === null || stop.machine === undefined
        ? Array.from({ length: Math.max(count, 1) }, (_, i) => i + 1)
        : [Number(stop.machine)];
    for (const machine of lanes) {
      const key = laneKey(stop.resource_id, machine);
      out.set(key, Math.max(out.get(key) ?? 0, until));
    }
  }
  return out;
}

// `PARENT~R1`, `~R2` if the parent has been split here before. The number counts segments of this
// operation, not of the lot: two positions of one lot split on different days are each `~R1`,
// which is what the paper on the floor says.
export function segmentName(jobs, job) {
  const pattern = new RegExp(`^${job.parent_lot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}~R(\\d+)$`);
  let highest = 0;
  for (const x of jobs) {
    if (Number(x.sequence) !== Number(job.sequence)) continue;
    const m = pattern.exec(String(x.lot_id));
    if (m) highest = Math.max(highest, Number(m[1]));
  }
  return `${job.parent_lot}~R${highest + 1}`;
}

// Any two released jobs on one machine whose windows overlap. The proposal is refused if this
// finds anything: two lots on one lane at one time is the one mistake an operator cannot work
// around, because the screen would offer them both and the floor would do neither.
//
// Held jobs are not counted. They are carried into the next revision so the planner keeps the
// reason they are held, but no machine is ever offered them, so they take no lane time.
export function laneOverlaps(rows = []) {
  const lanes = new Map();
  for (const row of rows) {
    if (row.materialReleased === false) continue;
    const key = laneKey(row.resourceId, row.machine);
    if (!lanes.has(key)) lanes.set(key, []);
    lanes.get(key).push(row);
  }
  const clashes = [];
  for (const list of lanes.values()) {
    const sorted = list
      .slice()
      .sort((a, b) => ms(a.plannedStart) - ms(b.plannedStart) || a.lotId.localeCompare(b.lotId));
    for (let i = 1; i < sorted.length; i++)
      if (ms(sorted[i].plannedStart) < ms(sorted[i - 1].plannedFinish))
        clashes.push({ first: sorted[i - 1], second: sorted[i] });
  }
  return clashes;
}

// The replay.
//
// jobs     -- the approved revision's rows, exactly as `shift_jobs` stores them
// totals   -- `tallies()` of what has been reported (AV-13.3)
// stops    -- open machine stops (AV-13.4 step 1)
// machines -- Map resource_id -> how many machines that resource has
// now      -- the replay clock
export function replan({
  jobs = [],
  totals = new Map(),
  stops = [],
  machines = new Map(),
  // AV-13.9: resource id -> minutes a lane loses when it changes to a different item. A caller
  // that passes none gets the plan it got before.
  changeovers = new Map(),
  now = Date.now(),
} = {}) {
  const moment = ms(now) ?? Date.now();
  const blocked = blockedLanes(stops, machines, moment);
  const problems = [];
  const changes = [];
  const rows = [];

  const base = (job, over = {}) => ({
    parentLot: job.parent_lot,
    lotId: job.lot_id,
    sequence: Number(job.sequence),
    operationCode: job.operation_code,
    resourceId: job.resource_id,
    machine: Number(job.machine),
    productionOrderId: job.production_order_id,
    quantity: Number(job.quantity),
    plannedStart: iso(ms(job.planned_start)),
    plannedFinish: iso(ms(job.planned_finish)),
    materialReleased: job.material_released !== false,
    gateReason: job.gate_reason ?? '',
    segment: false,
    ...over,
  });

  // Held work is carried over as it stands: it is not offered to a machine, so it neither moves
  // nor delays anything. The planner keeps the reason it is held, which is the point of AV-13.1
  // carrying the gate this far.
  for (const job of jobs.filter((j) => j.material_released === false)) rows.push(base(job));

  // Everything a machine could be asked to run, in the order the approved plan put it. Sorting by
  // the planned start keeps each lane's queue as the planner left it, and because the baseline is
  // itself a valid schedule, an operation's predecessors are always laid before it.
  const live = jobs
    .filter((j) => j.material_released !== false)
    .slice()
    .sort(
      (a, b) =>
        ms(a.planned_start) - ms(b.planned_start) ||
        Number(a.sequence) - Number(b.sequence) ||
        String(a.lot_id).localeCompare(String(b.lot_id)),
    );

  const freeAt = new Map(); // laneKey -> when this machine is next free
  // What each lane is making, read from the plan the planner approved rather than from the order
  // this replay happens to lay its rows in. A segment is usually laid on its new lane *before*
  // that lane's own work, so asking "what have I put here so far" answers nothing; asking "what
  // does this lane make" answers correctly.
  const laneItems = new Map(); // `${resourceId}|${machine}` -> Set of item ids
  for (const j of jobs) {
    const key = laneKey(j.resource_id, j.machine);
    if (!laneItems.has(key)) laneItems.set(key, new Set());
    laneItems.get(key).add(j.item_id ?? null);
  }
  const finishOf = new Map(); // `${parent}|${sequence}` -> latest finish of every piece of it
  const noteFinish = (parentLot, sequence, at) => {
    const key = `${parentLot}|${Number(sequence)}`;
    finishOf.set(key, Math.max(finishOf.get(key) ?? 0, at));
  };
  const upstreamFinish = (job) => {
    const earlier = live.filter(
      (x) => x.parent_lot === job.parent_lot && Number(x.sequence) < Number(job.sequence),
    );
    if (!earlier.length) return 0;
    const last = Math.max(...earlier.map((x) => Number(x.sequence)));
    return finishOf.get(`${job.parent_lot}|${last}`) ?? 0;
  };

  // The machine of this resource that can take the work soonest, skipping any that is itself
  // stopped. A resource with one machine has nowhere to send it, and the work waits for the
  // return instead -- which is a real answer, not a failure.
  const freeLaneOf = (job) => {
    const count = Number(machines.get(job.resource_id) ?? 0) || 0;
    let best = null;
    for (let machine = 1; machine <= count; machine++) {
      const key = laneKey(job.resource_id, machine);
      if (blocked.has(key)) continue;
      const at = freeAt.get(key) ?? 0;
      if (best === null || at < best.at) best = { machine, at };
    }
    return best;
  };

  for (const job of live) {
    const done = reported(totals, job);
    // What is still to be made.
    //
    // It is what this operation may actually work on, minus what came off it -- rejects do not
    // travel, so an operation behind one that passed 58 good out of 60 has 58 to do and the new
    // plan should say so rather than repeat a number that can no longer happen.
    //
    // The exception is an operation nothing has reached yet: it may work zero of zero, which
    // AV-13.3 already had to stop reading as "finished". There the plan's own quantity is the
    // honest figure, because the batch in front of it has not been made yet.
    const nothingYet = nothingToWork(jobs, totals, job);
    const toMake = nothingYet ? Number(job.quantity) : inputQuantity(jobs, totals, job);
    const remaining = Math.max(0, toMake - done);
    const finished = isDone(jobs, totals, job) && !nothingYet;
    const laneBlocked = blocked.has(laneKey(job.resource_id, job.machine));

    // Finished work is history. It keeps its lane and its window, and the only thing the replay
    // takes from it is when the operation behind it may begin -- which is now, if it was reported
    // early, rather than the time the plan once hoped for.
    if (finished || remaining <= 0) {
      rows.push(base(job));
      noteFinish(job.parent_lot, job.sequence, Math.min(ms(job.planned_finish), moment));
      continue;
    }

    // A lane that is running keeps its work. Its times may still move, because something it
    // depends on moved.
    let machine = Number(job.machine);
    let moved = false;
    if (laneBlocked) {
      const free = freeLaneOf(job);
      if (free) {
        machine = free.machine;
        moved = true;
      }
    }

    const rate = rateOf(job);

    // Part of it has been made. The part that exists stays where it was made, with the window it
    // was made in; only the remainder is re-planned, and it is a segment of its own so both the
    // paper and the operator's list can tell the two apart.
    let split = done > 0 && moved;
    let lotId = job.lot_id;
    if (split) {
      const name = segmentName(jobs, job);
      if (name.length > MAX_LOT_ID) {
        // Nothing is silently renamed or silently merged: the proposal says what it cannot do,
        // and the work stays on the stopped lane where the planner can see it waiting.
        problems.push(
          `${job.lot_id} cannot be split: a segment name would be longer than ${MAX_LOT_ID} characters.`,
        );
        machine = Number(job.machine);
        moved = false;
        split = false;
      } else {
        lotId = name;
        rows.push(
          base(job, {
            quantity: done,
            plannedFinish: iso(Math.min(ms(job.planned_finish), moment)),
          }),
        );
      }
    }

    // A lane that has to change to a different item loses its setup time, and the proposal has
    // to pay for it or it promises a finish the floor cannot make. It is charged **only on work
    // this proposal moves**: the approved window of a lot that stays where it is already has the
    // scheduler's changeover inside it (AV-9's `allocate`), and charging it twice would push a
    // lane that nothing happened to later every time somebody read the proposal.
    const lane = laneKey(job.resource_id, machine);
    const switching = moved && !(laneItems.get(lane)?.has(job.item_id ?? null) ?? false);
    const setup = switching
      ? Math.max(0, Number(changeovers.get(job.resource_id) ?? 0)) * 60000
      : 0;

    // A re-plan moves work later, never earlier. Pulling an untouched lane forward because a
    // gap opened somewhere else is not a smaller plan, it is a different one -- and the lot's
    // materials, its slip and the person who was going to run it were all arranged around the
    // time the planner approved. Work that is being moved anyway starts as soon as it can.
    const start =
      Math.max(
        moment,
        freeAt.get(lane) ?? 0,
        upstreamFinish(job),
        blocked.get(lane) ?? 0,
        moved ? 0 : ms(job.planned_start),
      ) + setup;
    const finish = start + rate * remaining;
    rows.push(
      base(job, {
        lotId,
        quantity: remaining,
        machine,
        plannedStart: iso(start),
        plannedFinish: iso(finish),
        segment: split,
      }),
    );
    freeAt.set(lane, finish);
    noteFinish(job.parent_lot, job.sequence, finish);

    const wasStart = ms(job.planned_start);
    if (split)
      changes.push({
        kind: 'split',
        lotId: job.lot_id,
        segment: lotId,
        sequence: Number(job.sequence),
        operationCode: job.operation_code,
        done,
        remaining,
        fromMachine: Number(job.machine),
        toMachine: machine,
        was: iso(wasStart),
        now: iso(start),
      });
    else if (moved)
      changes.push({
        kind: 'moved',
        lotId: job.lot_id,
        sequence: Number(job.sequence),
        operationCode: job.operation_code,
        fromMachine: Number(job.machine),
        toMachine: machine,
        was: iso(wasStart),
        now: iso(start),
      });
    else if (start - wasStart >= WORTH_SAYING)
      changes.push({
        kind: 'delayed',
        lotId: job.lot_id,
        sequence: Number(job.sequence),
        operationCode: job.operation_code,
        fromMachine: Number(job.machine),
        toMachine: machine,
        was: iso(wasStart),
        now: iso(start),
        minutes: Math.round((start - wasStart) / 60000),
      });
  }

  for (const clash of laneOverlaps(rows))
    problems.push(
      `${clash.second.lotId} would start on machine ${clash.second.machine} before ${clash.first.lotId} finishes on it.`,
    );

  return {
    rows,
    changes,
    problems,
    summary: {
      jobs: rows.length,
      split: changes.filter((c) => c.kind === 'split').length,
      moved: changes.filter((c) => c.kind === 'moved').length,
      delayed: changes.filter((c) => c.kind === 'delayed').length,
      unchanged: rows.length - changes.length,
      lastFinish: rows.length
        ? iso(Math.max(...rows.map((r) => ms(r.plannedFinish))))
        : iso(moment),
    },
  };
}
