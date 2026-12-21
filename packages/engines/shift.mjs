// AV-13.1 the approved shift: turning a published calculation into the frozen list of jobs a
// floor is asked to do. Pure rules — no database, no clock of its own.

import { READINESS_LABELS } from './decisions.mjs';

// A production order whose materials are not settled must not reach an operator's machine list.
// 'replenish' is released on purpose: the components are there, a buffer is merely being refilled.
const RELEASED = new Set(['clear', 'replenish']);

// Said to the planner, not to the operator: the operator's list simply does not offer the lot.
export function gateReason(materialCheck) {
  if (RELEASED.has(materialCheck)) return '';
  return READINESS_LABELS[materialCheck] ?? 'Planner material review required';
}

export function released(materialCheck) {
  return RELEASED.has(materialCheck);
}

// A working minute of the schedule axis -> which working day it falls in and the clock minute of
// that day. `blocks` is schedule_plants.shifts: [{ offset, minutes, start }], where offset is the
// working minutes of the day before this block and start is its clock minute of day. Breaks are
// already out of `minutes`, so a job's clock time inside a shift ignores where the break sits —
// the same approximation the Gantt already makes.
export function clockOf(blocks, dayMinutes, minute) {
  if (!blocks?.length || !(dayMinutes > 0)) return null;
  const m = Math.max(0, minute);
  const day = Math.floor(m / dayMinutes);
  const within = m - day * dayMinutes;
  const block = blocks.find((b) => within < b.offset + b.minutes) ?? blocks[blocks.length - 1];
  // A clock minute is a whole minute. The schedule axis is not: an operation lasting 364.2 minutes
  // of real cycle time puts a job at 06:04:12, and on 21 Dec 2026 that number reached
  // `make_interval(mins=>...)`, which takes an integer, and Approve failed on LIVE with nothing on
  // screen but "The service is temporarily unavailable". It had never been reached before because
  // every operation of that plant was held for materials, and a held plant approves nothing.
  //
  // Rounded to the nearest minute, the same way the Scheduler screen prints the time, so the two
  // never disagree by a minute about when a lot starts. Rounding is monotonic, so a finish can
  // never land before its own start.
  return { day, minuteOfDay: Math.round(block.start + (within - block.offset)) };
}

// Day index -> the date on the run's axis. Past the end of the axis there is no date: a job that
// far out is not in this shift anyway, and inventing one would put work on a day nobody planned.
export function stampOf(blocks, dayMinutes, dayDates, minute) {
  const at = clockOf(blocks, dayMinutes, minute);
  if (!at) return null;
  const date = dayDates?.[at.day];
  return date ? { date, minuteOfDay: at.minuteOfDay } : null;
}

// The window of one shift on one date. A shift whose end time is at or before its start time runs
// past midnight, so it ends on the next day — a night shift is the normal case on a mattress line,
// not an error.
export function shiftWindow(date, shift) {
  if (!date || !shift) return null;
  const start = minutesOfClock(shift.start_time);
  const end = minutesOfClock(shift.end_time);
  if (start === null || end === null) return null;
  const overnight = end <= start;
  return {
    date,
    name: shift.name,
    sequence: Number(shift.sequence),
    startDate: date,
    startMinute: start,
    endDate: overnight ? nextDate(date) : date,
    endMinute: end,
    overnight,
  };
}

export function minutesOfClock(value) {
  const m = /^(\d{2}):(\d{2})/.exec(String(value ?? ''));
  if (!m) return null;
  const hours = Number(m[1]);
  const minutes = Number(m[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

export function nextDate(date) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

// Why this plant cannot have a shift approved yet. Each sentence names the one thing to fix,
// because "cannot approve" alone leaves a planner with nobody to ask.
export function approvalProblems({ run = null, shifts = [], operations = [], window = null } = {}) {
  const problems = [];
  if (!run) problems.push('No schedule has been published for this plant yet. Publish one first.');
  if (!shifts.length)
    problems.push("This plant's calendar has no shifts. Add a shift to the calendar first.");
  if (run && !operations.length)
    problems.push('The published schedule has no scheduled operations to approve.');
  if (shifts.length && !window) problems.push('That shift is not on this plant’s calendar.');
  return problems;
}

// The frozen list. One row per operation of the published calculation, with the lot it belongs to
// and whether its materials let it reach a machine. The whole plan is kept, not only the shift's
// own hours: the shift report and the re-plan both have to see what came before and after.
export function buildJobs({ operations = [], orders = [], plant = null } = {}) {
  if (!plant) return [];
  const byOrder = new Map(orders.map((o) => [o.production_order_id, o]));
  const jobs = [];
  for (const op of operations) {
    const order = byOrder.get(op.production_order_id);
    if (!order) continue;
    const start = stampOf(plant.blocks, plant.dayMinutes, plant.dayDates, Number(op.start_min));
    const finish = stampOf(plant.blocks, plant.dayMinutes, plant.dayDates, Number(op.finish_min));
    if (!start || !finish) continue;
    const check = order.material_check ?? null;
    jobs.push({
      parentLot: order.order_no,
      lotId: order.order_no,
      sequence: Number(op.sequence),
      operationCode: op.operation_code,
      resourceId: op.resource_id,
      machine: Number(op.machine),
      productionOrderId: op.production_order_id,
      quantity: Number(order.quantity),
      startDate: start.date,
      startMinute: start.minuteOfDay,
      finishDate: finish.date,
      finishMinute: finish.minuteOfDay,
      materialReleased: released(check),
      gateReason: gateReason(check),
    });
  }
  return jobs.sort(
    (a, b) =>
      a.startDate.localeCompare(b.startDate) ||
      a.startMinute - b.startMinute ||
      a.lotId.localeCompare(b.lotId) ||
      a.sequence - b.sequence,
  );
}

// What one machine is asked to do inside a window. Held lots are not offered at all — the whole
// point of carrying the gate this far.
export function laneJobs(jobs = [], { resourceId, machine, from = null, to = null } = {}) {
  return jobs.filter(
    (j) =>
      j.materialReleased &&
      j.resourceId === resourceId &&
      Number(j.machine) === Number(machine) &&
      (!from || at(j.startDate, j.startMinute) >= from) &&
      (!to || at(j.startDate, j.startMinute) < to),
  );
}

export function at(date, minuteOfDay) {
  return `${date} ${String(Math.floor(minuteOfDay / 60)).padStart(2, '0')}:${String(
    minuteOfDay % 60,
  ).padStart(2, '0')}`;
}

// What the planner is shown before approving and after: counts that have to reconcile with the
// rows underneath them, so a wrong one is visible rather than merely wrong.
export function jobSummary(jobs = []) {
  const lots = new Set(jobs.map((j) => j.parentLot));
  const held = jobs.filter((j) => !j.materialReleased);
  return {
    jobs: jobs.length,
    lots: lots.size,
    released: jobs.length - held.length,
    held: held.length,
    heldLots: [...new Set(held.map((j) => j.parentLot))].sort(),
    lanes: new Set(jobs.map((j) => `${j.resourceId}/${j.machine}`)).size,
  };
}
