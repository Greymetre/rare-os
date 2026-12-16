// AV-13.8 what the next shift inherits from the one before it.
//
// AV-13.5 works out what a shift left open and prints it, and there the list stops: approving the
// next shift copies the published plan and nothing else. So the floor can be handed a plan that
// asks for sixty when twenty were made an hour ago. Reading a list on one screen and retyping it
// into another is the job a plant buys software to stop doing.
//
// Approving a shift now reconciles the copied plan with what the shift before it actually made:
//
//   * an operation the last shift **finished** is not offered again;
//   * an operation it **half** made comes back for what is left, not for the whole order;
//   * work that is still open and that the new plan does not contain at all is **named**, loudly,
//     because the planner is about to approve a plan that does not include it.
//
// **It matches on the parent lot and the step, not on the lot id**, and that is the whole of why
// this needs no rescheduling. A re-plan splits a lot mid-shift into `WO1` and `WO1~R1`
// (AV-13.4), but a segment is a device for getting through one shift: the production order
// behind it is still open, so the next publication plans that order whole, under its own name.
// Matching on the parent means the two halves add up and reduce that one operation. Matching on
// the lot id would leave the segment homeless and the parent asking for the full sixty.
//
// Three things it deliberately does not do. It does not reschedule the plant -- AV-6…AV-9 answer
// a different question, and re-running them mid-shift would re-sequence work an operator has
// already started. It does not touch a frozen revision: AV-13.1's rule stands, and this acts
// before the new one is written. And it carries nothing between two approvals of the **same**
// shift -- approving again writes the next revision of a shift that is already running, whose
// reports are already read across every revision (AV-13.4); subtracting them again would ask the
// floor to make the same work twice.
//
// Pure rules, as everywhere here: no database, and nothing read from the clock.

import { reported } from './report.mjs';

const number = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};
const key = (parentLot, sequence) => `${parentLot}\u0000${Number(sequence)}`;

// What the last shift made at each step of each lot, with every segment of a split lot added
// back together. Rejects count here: an operation that cut sixty and spoiled two has done its
// sixty, and asking the next shift to cut them again would be asking for sixty-two. What the
// rejects cost is a decision for the remake list (AV-13.3), not a quantity hidden in a plan.
export function madeLastShift(jobs = [], totals = new Map()) {
  const made = new Map();
  for (const job of jobs) {
    if (job.material_released !== true) continue;
    const k = key(job.parent_lot, job.sequence);
    made.set(k, (made.get(k) ?? 0) + reported(totals, job));
  }
  return made;
}

// Everything the last shift was given and did not finish, by parent lot and step. Held work is
// not here: it was never offered to a machine, so there is nothing unfinished about it, and the
// new plan carries today's answer from the gate rather than yesterday's.
export function openLastShift(jobs = [], totals = new Map()) {
  const planned = new Map();
  for (const job of jobs) {
    if (job.material_released !== true) continue;
    const k = key(job.parent_lot, job.sequence);
    const row = planned.get(k) ?? {
      parentLot: job.parent_lot,
      sequence: Number(job.sequence),
      operationCode: job.operation_code,
      resourceId: job.resource_id,
      machine: Number(job.machine),
      lots: [],
      planned: 0,
      made: 0,
    };
    row.planned += number(job.quantity);
    row.made += reported(totals, job);
    if (!row.lots.includes(job.lot_id)) row.lots.push(job.lot_id);
    planned.set(k, row);
  }
  return [...planned.values()]
    .map((r) => ({ ...r, open: Math.max(0, r.planned - r.made) }))
    .filter((r) => r.open > 0)
    .sort((a, b) => a.parentLot.localeCompare(b.parentLot) || a.sequence - b.sequence);
}

// The merge. `jobs` is what the published plan drew for the new shift; `before` is the previous
// shift's frozen rows and `totals` its reports.
//
// Nothing is silent. Every row dropped or reduced comes back named, because a plan that quietly
// differs from the published schedule is a plan the planner cannot defend to the person whose
// order moved.
export function handover({ jobs = [], before = [], totals = new Map() } = {}) {
  const made = madeLastShift(before, totals);
  const stillOpen = openLastShift(before, totals);
  const inPlan = new Set(jobs.map((j) => key(j.parentLot, j.sequence)));

  const kept = [];
  const dropped = [];
  const reduced = [];
  // One operation of one lot can be several rows of a plan only through a segment, and segments
  // do not survive a shift. Still, a quantity must never be given away twice, so what has been
  // credited is tracked as it is spent.
  const spent = new Map();

  for (const job of jobs) {
    const k = key(job.parentLot, job.sequence);
    const quantity = number(job.quantity);
    const credit = Math.max(0, (made.get(k) ?? 0) - (spent.get(k) ?? 0));
    if (credit <= 0) {
      kept.push(job);
      continue;
    }
    const used = Math.min(credit, quantity);
    spent.set(k, (spent.get(k) ?? 0) + used);
    const left = quantity - used;
    if (left <= 0) {
      dropped.push({
        lotId: job.lotId,
        sequence: job.sequence,
        operationCode: job.operationCode,
        was: quantity,
        made: used,
      });
      continue;
    }
    reduced.push({
      lotId: job.lotId,
      sequence: job.sequence,
      operationCode: job.operationCode,
      was: quantity,
      now: left,
      made: used,
    });
    kept.push({ ...job, quantity: left });
  }

  // Open work the new plan has never heard of. The usual cause is an order that was closed or
  // taken out of the publication while the floor was still on it, and the planner has to be told
  // rather than left to notice a lane going quiet.
  const missing = stillOpen.filter((r) => !inPlan.has(key(r.parentLot, r.sequence)));

  return {
    jobs: kept,
    dropped,
    reduced,
    missing,
    totals: {
      planned: jobs.length,
      kept: kept.length,
      dropped: dropped.length,
      reduced: reduced.length,
      missing: missing.length,
      missingQuantity: missing.reduce((n, r) => n + number(r.open), 0),
    },
  };
}

// Said as sentences, because this is what the planner reads before pressing Approve. "3 reduced"
// tells them a number; it does not tell them that a machine they are about to hand a plan to has
// already made half of what the plan asks for.
export function handoverSentences(result = null) {
  if (!result) return [];
  const lines = [];
  for (const r of result.reduced)
    lines.push(
      `${r.lotId} step ${r.sequence} (${r.operationCode}): ${r.made} of ${r.was} was made last shift, so this shift asks for ${r.now}.`,
    );
  for (const d of result.dropped)
    lines.push(
      `${d.lotId} step ${d.sequence} (${d.operationCode}) was finished last shift and is not offered again.`,
    );
  for (const m of result.missing)
    lines.push(
      `${m.parentLot} step ${m.sequence} (${m.operationCode}) still has ${m.open} to make and is not in this plan at all. Check the order before approving.`,
    );
  return lines;
}
