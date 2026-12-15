import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STALE,
  changesAnything,
  describeMove,
  moveProblems,
  movesAreQuestions,
  resequence,
} from '../packages/engines/moverequest.mjs';

const open = { movedOrder: 'A', targetOrder: 'C', position: 'before', state: 'open' };
const against = { revision: 4, events: 7, runNo: 11 };

test('a shift that has reported nothing has nothing to protect', () => {
  assert.equal(movesAreQuestions(0), false);
  assert.equal(movesAreQuestions('0'), false);
  // One entry is enough: somebody is holding a half-finished operation.
  assert.equal(movesAreQuestions(1), true);
  assert.equal(movesAreQuestions('7'), true);
});

test('the re-sequencing is one rule, used by the commit and by the replay', () => {
  assert.deepEqual(resequence(['A', 'B', 'C'], 'C', 'A', 'before'), ['C', 'A', 'B']);
  assert.deepEqual(resequence(['A', 'B', 'C'], 'C', 'A', 'after'), ['A', 'C', 'B']);
  assert.deepEqual(resequence(['A', 'B', 'C'], 'A', 'C', 'after'), ['B', 'C', 'A']);
  // The target left the schedule between the asking and the answering.
  assert.equal(resequence(['A', 'B'], 'A', 'C', 'before'), null);
});

test('a move that changes nothing is not a move', () => {
  // A is already immediately before C, so asking for it again asks for the order it has.
  assert.equal(changesAnything(['B', 'A', 'C'], open), false);
  // A is before C here too, but not next to it: closing the gap moves B past A.
  assert.equal(changesAnything(['A', 'B', 'C'], open), true);
});

test('an unanswerable request says which fact made it unanswerable', () => {
  assert.deepEqual(moveProblems({ request: null }), [
    'That move request was not found at this plant.',
  ]);
  assert.deepEqual(moveProblems({ request: { ...open, state: 'accepted' } }), [
    'That request has already been answered.',
  ]);
  assert.match(
    moveProblems({ request: open, ids: ['B', 'C'] })[0],
    /^A is no longer in the schedule/,
  );
  assert.match(
    moveProblems({ request: open, ids: ['A', 'B'] })[0],
    /^C is no longer in the schedule/,
  );
  assert.match(
    moveProblems({ request: open, ids: ['B', 'A', 'C'] })[0],
    /^A is already before C\. There is nothing to approve\./,
  );
  assert.deepEqual(moveProblems({ request: open, ids: ['A', 'B', 'C'] }), []);
});

test('the proposal on the screen is refused if any of the three numbers has moved', () => {
  const ids = ['A', 'B', 'C'];
  assert.deepEqual(moveProblems({ request: open, against, read: against, ids }), []);
  for (const moved of ['revision', 'events', 'runNo'])
    assert.deepEqual(
      moveProblems({ request: open, against, read: { ...against, [moved]: 99 }, ids }),
      [STALE],
      moved,
    );
  // The numbers arrive from a client as strings and are the same numbers.
  assert.deepEqual(
    moveProblems({
      request: open,
      against,
      read: { revision: '4', events: '7', runNo: '11' },
      ids,
    }),
    [],
  );
});

test('the question reads as the planner asked it, not as positions', () => {
  assert.equal(describeMove(open), 'A before C');
  assert.equal(describeMove({ ...open, position: 'after' }), 'A after C');
});
