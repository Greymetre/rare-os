import test from 'node:test';
import assert from 'node:assert/strict';
import { clock } from '../apps/web/src/schedule-clock.ts';

// A plant working round the clock in three blocks: 06:00-14:00, 14:00-22:00, 22:00-06:00. The last
// block crosses midnight, which is the normal case on a mattress line, not an error.
const NIGHT = [
  { offset: 0, minutes: 480, start: 360 },
  { offset: 480, minutes: 480, start: 840 },
  { offset: 960, minutes: 480, start: 1320 },
];
const nightHeader = (dates) => ({ day_minutes: 1440, dates, shifts: NIGHT });

// A plant working one morning shift, 06:00-14:00. Nothing here crosses midnight.
const DAY = [{ offset: 0, minutes: 480, start: 360 }];
const dayHeader = (dates) => ({ day_minutes: 480, dates, shifts: DAY });

// ---- a time past midnight belongs to the next day ----

test('the tail of a night shift is printed on the next day, not on the day it started', () => {
  // The LIVE case of 22 Dec 2026: plant 1111 released at 06:00 on the 7th and the Scheduler
  // printed the finish as "2026-08-07 04:20" -- three hours before the release it had just shown.
  // The stored timestamp was right; the screen dropped the day when it wrapped the clock.
  const h = nightHeader(['2026-08-07', '2026-08-08']);
  assert.equal(clock(h, 0), '2026-08-07 06:00');
  assert.equal(clock(h, 1340), '2026-08-08 04:20');
});

test('a finish is never printed before its own start', () => {
  const h = nightHeader(['2026-08-07', '2026-08-08', '2026-08-09']);
  // Every minute of two working days, each compared with the minute before it.
  let previous = null;
  for (let m = 0; m <= 2880; m += 7) {
    const at = new Date(`${clock(h, m).replace(' ', 'T')}:00Z`).getTime();
    assert.ok(!Number.isNaN(at), `minute ${m} did not print a readable time`);
    if (previous !== null) assert.ok(at >= previous, `minute ${m} went backwards in time`);
    previous = at;
  }
});

test('the extra day is a calendar day, not the next working day', () => {
  // Friday the 7th, then the plant is closed for the weekend and the next working day is Monday
  // the 10th. A job finishing after midnight finishes on SATURDAY morning. Stepping the index of
  // `dates` would say Monday -- a date two days after the work actually ended.
  const h = nightHeader(['2026-08-07', '2026-08-10']);
  assert.equal(clock(h, 1340), '2026-08-08 04:20');
});

test('a second working day carries its own tail forward', () => {
  const h = nightHeader(['2026-08-07', '2026-08-08', '2026-08-09']);
  assert.equal(clock(h, 1440), '2026-08-08 06:00');
  assert.equal(clock(h, 1440 + 1340), '2026-08-09 04:20');
});

// ---- a plant that never works past midnight reads exactly as it did before ----

test('a single morning shift is unchanged', () => {
  const h = dayHeader(['2026-08-07', '2026-08-08']);
  assert.equal(clock(h, 0), '2026-08-07 06:00');
  assert.equal(clock(h, 240), '2026-08-07 10:00');
  assert.equal(clock(h, 480), '2026-08-08 06:00');
});

// ---- the clock minute is whole, and missing input says so ----

test('a fractional minute is rounded the way the engine rounds it', () => {
  const h = dayHeader(['2026-08-07']);
  assert.equal(clock(h, 4.2), '2026-08-07 06:04');
  assert.equal(clock(h, 4.6), '2026-08-07 06:05');
});

test('nothing to show is shown as nothing', () => {
  const h = dayHeader(['2026-08-07']);
  assert.equal(clock(h, null), '—');
  assert.equal(clock(h, undefined), '—');
  assert.equal(clock(null, 10), '—');
  assert.equal(clock({ day_minutes: 0, dates: ['2026-08-07'], shifts: DAY }, 10), '—');
});

test('a minute past the end of the axis still prints a time', () => {
  // The axis is clamped to its last day rather than inventing dates far ahead. The point of this
  // test is that the clamp does not throw and does not print an empty date beside a real time.
  const h = nightHeader(['2026-08-07']);
  const printed = clock(h, 10 * 1440);
  assert.match(printed, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
});
