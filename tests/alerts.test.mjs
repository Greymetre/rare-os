// RCH-11: the inbox that stores nothing.
//
// The point of these tests is not that each alert appears. It is that each alert appears **only**
// while the thing it reports is true, because an inbox with one stale line in it is an inbox a
// rep stops reading — and then the line that matters goes unread as well.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALERT_KINDS,
  ALERT_SEVERITY,
  alertBadge,
  alertsFrom,
} from '../packages/engines/alerts.mjs';

const stop = (id, extra = {}) => ({ customer_id: id, latitude: 28.9, longitude: 76.6, ...extra });

// A rep with three shops, the day running, everything accounted for and nothing owing.
const quietDay = () => ({
  date: '2026-12-01',
  day: { start_time: '09:20', end_time: null },
  stops: [stop('a'), stop('b'), stop('c')],
  open_visits: [],
  outstanding: { a: 0, b: 0, c: 0 },
  plan: { month: '2026-12', status: 'APPROVED' },
});

const codesIn = (alerts) => alerts.map((a) => a.code);

test('RCH-11 every alert this engine can raise has words and a screen to go to', () => {
  for (const [code, kind] of Object.entries(ALERT_KINDS)) {
    assert.ok(ALERT_SEVERITY.includes(kind.severity), `${code} has an unknown severity`);
    assert.ok(kind.title && kind.title.length > 4, `${code} has no title`);
    assert.ok(kind.detail && kind.detail.length > 10, `${code} has no detail`);
    assert.ok(kind.screen, `${code} goes nowhere`);
  }
});

test('RCH-11 a day where everything is done and sent raises only the end-of-day nudge', () => {
  const alerts = alertsFrom({
    day: quietDay(),
    visits: [{ customer_id: 'a' }, { customer_id: 'b' }, { customer_id: 'c' }],
    skips: [],
    queue: { waiting: 0, blocked: 0 },
  });
  assert.deepEqual(codesIn(alerts), ['DAY_NOT_ENDED']);
  // Nothing here needs deciding, so the badge is clear.
  assert.equal(alertBadge(alerts), 0);
});

test('RCH-11 a finished and closed day raises nothing at all', () => {
  const day = quietDay();
  day.day.end_time = '18:40';
  const alerts = alertsFrom({
    day,
    visits: [{ customer_id: 'a' }, { customer_id: 'b' }, { customer_id: 'c' }],
  });
  assert.deepEqual(alerts, []);
});

test('RCH-11 an unstarted day comes first, and only when there is a round to walk', () => {
  const day = quietDay();
  day.day = null;
  assert.equal(codesIn(alertsFrom({ day }))[0], 'DAY_NOT_STARTED');
  // A rep with no round today — leave, an office day, a month with no plan laid out — is not
  // nagged about starting one.
  const noRound = { ...quietDay(), day: null, stops: [], outstanding: {} };
  assert.equal(codesIn(alertsFrom({ day: noRound })).includes('DAY_NOT_STARTED'), false);
});

test('RCH-11 "nothing recorded" counts only the stops nobody explained', () => {
  const day = quietDay();
  // One visited, one skipped with a reason, one left alone.
  const alerts = alertsFrom({
    day,
    visits: [{ customer_id: 'a' }],
    skips: [{ customer_id: 'b', reason: 'CLOSED' }],
  });
  const untouched = alerts.find((a) => a.code === 'ROUND_UNTOUCHED');
  assert.ok(untouched, 'one stop was neither called on nor explained');
  assert.equal(untouched.count, 1);
  // Explain the third as well and the alert stops existing. Nothing had to be deleted.
  const explained = alertsFrom({
    day,
    visits: [{ customer_id: 'a' }],
    skips: [
      { customer_id: 'b', reason: 'CLOSED' },
      { customer_id: 'c', reason: 'OWNER_ABSENT' },
    ],
  });
  assert.equal(codesIn(explained).includes('ROUND_UNTOUCHED'), false);
});

test('RCH-11 a round nobody has started is not reported as a round nobody explained', () => {
  // Before the day starts every stop is untouched, and saying so is noise that buries the one
  // line that matters.
  const day = quietDay();
  day.day = null;
  const codes = codesIn(alertsFrom({ day }));
  assert.ok(codes.includes('DAY_NOT_STARTED'));
  assert.equal(codes.includes('ROUND_UNTOUCHED'), false);
});

test('RCH-11 waiting work is a problem with a network and normal without one', () => {
  const day = quietDay();
  const visits = [{ customer_id: 'a' }, { customer_id: 'b' }, { customer_id: 'c' }];
  const online = alertsFrom({ day, visits, queue: { waiting: 4, blocked: 0 }, online: true });
  assert.ok(codesIn(online).includes('QUEUE_WAITING'));
  assert.equal(online.find((a) => a.code === 'QUEUE_WAITING').count, 4);
  // Offline, the queue holding work is the app keeping its promise, not a fault to report.
  const offline = alertsFrom({ day, visits, queue: { waiting: 4, blocked: 0 }, online: false });
  assert.equal(codesIn(offline).includes('QUEUE_WAITING'), false);
});

test('RCH-11 refused work is always a decision, online or not', () => {
  const day = quietDay();
  for (const online of [true, false]) {
    const alerts = alertsFrom({ day, queue: { waiting: 0, blocked: 2 }, online });
    const blocked = alerts.find((a) => a.code === 'QUEUE_BLOCKED');
    assert.ok(blocked, `blocked work must be reported when online=${online}`);
    assert.equal(blocked.severity, 'DECIDE');
    assert.equal(blocked.count, 2);
  }
});

test('RCH-11 an unapproved month is told apart from a month nobody laid out', () => {
  const draft = { ...quietDay(), plan: { month: '2026-12', status: 'DRAFT' } };
  const one = alertsFrom({ day: draft }).find((a) => a.code === 'PLAN_NOT_APPROVED');
  assert.ok(one);
  assert.equal(one.status, 'DRAFT');
  // No plan at all and no round: the same sentence, because to the rep it is the same morning.
  const none = alertsFrom({ day: { ...quietDay(), plan: null, stops: [], outstanding: {} } });
  assert.equal(none.find((a) => a.code === 'PLAN_NOT_APPROVED').status, 'NONE');
  // An approved month says nothing.
  assert.equal(codesIn(alertsFrom({ day: quietDay() })).includes('PLAN_NOT_APPROVED'), false);
});

test('RCH-11 money owing and shops with no location are counted, not listed', () => {
  const day = quietDay();
  day.outstanding = { a: 12000, b: 0, c: 3000 };
  day.stops = [stop('a'), stop('b'), { customer_id: 'c', latitude: null, longitude: null }];
  const alerts = alertsFrom({ day });
  const owing = alerts.find((a) => a.code === 'OWING');
  assert.equal(owing.count, 2);
  assert.equal(owing.total, 15000);
  assert.equal(alerts.find((a) => a.code === 'NOT_TAGGED').count, 1);
});

test('RCH-11 the inbox reads in severity order, and the badge counts only decisions', () => {
  const day = quietDay();
  day.day = null;
  day.outstanding = { a: 5000, b: 0, c: 0 };
  const alerts = alertsFrom({ day, queue: { waiting: 1, blocked: 1 }, online: true });
  const ranks = alerts.map((a) => ALERT_SEVERITY.indexOf(a.severity));
  assert.deepEqual(
    ranks,
    ranks.slice().sort((x, y) => x - y),
    'alerts must read worst-first',
  );
  // Two things to do now: the day was never started, and work was refused.
  assert.equal(alertBadge(alerts), 2);
});

test('RCH-11 an open call is a decision, because the clock is running on it', () => {
  const day = quietDay();
  day.open_visits = [{ id: 'v1', customer_id: 'a' }];
  const alerts = alertsFrom({ day, visits: [{ customer_id: 'a' }] });
  const open = alerts.find((a) => a.code === 'OPEN_VISIT');
  assert.equal(open.severity, 'DECIDE');
  assert.equal(open.count, 1);
});

test('RCH-11 no day at all produces an empty inbox rather than a crash', () => {
  // The first launch, and every launch before the first network. The screen has to draw.
  assert.deepEqual(alertsFrom(), []);
  assert.deepEqual(alertsFrom({ day: null }), []);
  assert.equal(alertBadge(), 0);
});
