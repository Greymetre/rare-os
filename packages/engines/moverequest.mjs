// AV-13.7 (step 2) when a planner's manual move is a commit and when it is a question, and
// whether the answer they are looking at is still true. Pure: no clock, no database.

// The gate. A shift that has reported nothing has nobody holding a half-finished operation, so
// re-sequencing it takes nothing away from anybody and the planner's move is simply the plan.
// From the first reported entry it is no longer only a plan -- it is what people are working to --
// and moving it is a question for a person, not a commit.
export function movesAreQuestions(events) {
  return Number(events) > 0;
}

// The re-sequencing itself, lifted out of the route that used to do it inline so that both the
// commit path and the replayed proposal compute the same order from the same rule.
export function resequence(ids, movedOrder, targetOrder, position) {
  const next = ids.filter((x) => x !== movedOrder);
  const at = next.indexOf(targetOrder);
  if (at < 0) return null;
  next.splice(at + (position === 'after' ? 1 : 0), 0, movedOrder);
  return next;
}

export const STALE =
  'The schedule has changed since this proposal was drawn. Read it again before answering it.';

// Everything that makes an open question unanswerable *now*. `against` is what the floor and the
// calculation say at this moment; `read` is the trio the planner handed back from their screen.
export function moveProblems({
  request,
  against = {},
  read = null,
  ids = null,
  started = null,
} = {}) {
  const problems = [];
  if (!request) return ['That move request was not found at this plant.'];
  if (request.state !== 'open') return ['That request has already been answered.'];
  // AV-13.9. Work the floor has started runs first and the calculation never re-sequences it, so
  // accepting a move of one would change nothing and say it had. A proposal that quietly does
  // nothing is worse than one that is refused: the planner stops believing the next one. The
  // order it is being moved next to matters as much -- "before WO7" means nothing if WO7 is
  // pinned somewhere this move cannot reach.
  if (started?.has?.(request.movedOrder))
    problems.push(
      `${request.movedOrder} is already being worked on the floor. Work that has started runs in the order it was started and is not re-sequenced, so this move would change nothing.`,
    );
  else if (started?.has?.(request.targetOrder))
    problems.push(
      `${request.targetOrder} is already being worked on the floor, so it keeps its place at the head of the plan and nothing can be moved next to it.`,
    );
  if (ids) {
    if (!ids.includes(request.movedOrder))
      problems.push(
        `${request.movedOrder} is no longer in the schedule, so it cannot be moved. Dismiss this request.`,
      );
    else if (!ids.includes(request.targetOrder))
      problems.push(
        `${request.targetOrder} is no longer in the schedule, so there is nothing to move ${request.movedOrder} next to. Dismiss this request.`,
      );
    else if (!changesAnything(ids, request))
      problems.push(
        `${request.movedOrder} is already ${request.position} ${request.targetOrder}. There is nothing to approve.`,
      );
  }
  if (
    read &&
    (Number(read.revision) !== Number(against.revision) ||
      Number(read.events) !== Number(against.events) ||
      Number(read.runNo) !== Number(against.runNo))
  )
    problems.push(STALE);
  return problems;
}

export function changesAnything(ids, { movedOrder, targetOrder, position }) {
  const next = resequence(ids, movedOrder, targetOrder, position);
  return next !== null && next.join('\u0000') !== ids.join('\u0000');
}

// What the question reads as, in the planner's words rather than in positions: positions are the
// answer and they are not known until the proposal is replayed.
export function describeMove({ movedOrder, targetOrder, position }) {
  return `${movedOrder} ${position} ${targetOrder}`;
}
