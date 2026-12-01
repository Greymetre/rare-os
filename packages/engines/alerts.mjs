// RCH-11: the alerts inbox, which stores nothing.
//
// The client's design has an "Alerts inbox" shared by every workspace. The obvious way to build
// one is a table: something notices a problem, writes a row, and the row is marked read. That is
// the wrong way round for this system, and the reason is the rule the whole of Reach is built on
// — **a verdict is calculated, never stored.**
//
// A stored alert outlives the thing that made it true. "Three shops with nothing recorded" is
// still sitting in a table at nine the next morning after the rep went back at five and closed
// them. Somebody then has to write the code that deletes it, and that code is where alerts go
// wrong: an inbox that is sometimes stale is an inbox a rep stops reading, and once they stop
// reading it, the one that matters goes unread too.
//
// So there is no table and no route. Everything below is read out of what the phone already
// holds — the day it downloaded and the queue sitting in its own storage — every time the screen
// is drawn. An alert that has stopped being true has stopped existing, with nothing to clean up.
//
// Pure: no database, no HTTP, no clock of its own.

import { roundSummary } from './visit.mjs';
// RCH-11: the titles come from the one catalogue, so an alert reads in the rep's own language
// without this file knowing a word of it.
import { say } from './words.mjs';

// The same three levels the rest of Reach uses, from `reach-overview.mjs`. DECIDE is something
// the rep must do now, WARN is something that will cost them if it is left, WATCH is worth
// knowing. The order is the reading order.
export const ALERT_SEVERITY = ['DECIDE', 'WARN', 'WATCH'];

// Every alert this engine can produce, with the words the screen shows. Keeping them here rather
// than in the screen means there is one place to translate, one place to reword, and one place a
// test can walk to be sure nothing is unreachable.
export const ALERT_KINDS = {
  DAY_NOT_STARTED: {
    severity: 'DECIDE',
    title: 'Your day has not been started',
    detail: 'Nothing you record today counts towards attendance until you start your day.',
    screen: 'today',
  },
  OPEN_VISIT: {
    severity: 'DECIDE',
    title: 'A call is still open',
    detail: 'You checked in and have not checked out. The call stays open until you do.',
    screen: 'beat',
  },
  QUEUE_BLOCKED: {
    severity: 'DECIDE',
    title: 'Work on this phone was refused',
    detail: 'The server would not take it, and retrying will not help. Open the queue to see why.',
    screen: 'queue',
  },
  PLAN_NOT_APPROVED: {
    severity: 'WARN',
    title: "This month's plan is not approved",
    detail:
      'Your round comes from an approved plan. Until one is approved there is nothing to walk.',
    screen: 'plan',
  },
  ROUND_UNTOUCHED: {
    severity: 'WARN',
    title: 'Shops with nothing recorded',
    detail:
      'Neither called on nor explained. A reason takes a moment and keeps your coverage honest.',
    screen: 'beat',
  },
  OWING: {
    severity: 'WARN',
    title: 'Shops on today’s round owe money',
    detail: 'As it stood when this phone last had a network.',
    screen: 'beat',
  },
  QUEUE_WAITING: {
    severity: 'WATCH',
    title: 'Work is waiting to be sent',
    detail: 'It is safe on this phone and goes up on its own when a network comes back.',
    screen: 'queue',
  },
  NOT_TAGGED: {
    severity: 'WATCH',
    title: 'Shops with no location on file',
    detail: 'A call at an untagged shop cannot be measured. You can tag it while you are there.',
    screen: 'beat',
  },
  DAY_NOT_ENDED: {
    severity: 'WATCH',
    title: 'Your day is still running',
    detail: 'Every shop is accounted for. Ending the day closes your attendance for today.',
    screen: 'today',
  },
};

const severityRank = (code) => ALERT_SEVERITY.indexOf(ALERT_KINDS[code]?.severity ?? 'WATCH');

// The inbox, in reading order.
//
// Everything is passed in rather than fetched: the day as the phone downloaded it, the calls and
// skips the rep has made (which on a day without network exist only in the outbox), and two
// counts from the queue. `online` is here because two of these read differently with a network
// and without one — work waiting to be sent is a problem when there is signal and simply the
// normal state of affairs when there is not.
export function alertsFrom({
  day = null,
  visits = [],
  skips = [],
  queue = { waiting: 0, blocked: 0 },
  online = true,
  lang = 'en',
} = {}) {
  const found = [];
  const add = (code, extra = {}) => {
    const kind = ALERT_KINDS[code];
    if (!kind) return;
    found.push({
      code,
      severity: kind.severity,
      // The title is translated; the detail stays as written. The title is what a rep reads at a
      // glance on a crowded screen, and the detail is the sentence under it — the catalogue is
      // where the first lives and the second is explanatory prose, which `words.mjs` says plainly
      // it does not hold yet.
      title: say(`alert.${code}`, lang),
      detail: kind.detail,
      severity_words: say(`severity.${kind.severity}`, lang),
      screen: kind.screen,
      ...extra,
    });
  };

  const stops = day?.stops ?? [];
  const started = Boolean(day?.day?.start_time);
  const ended = Boolean(day?.day?.end_time);
  const round = roundSummary({ stops, visits, skips });

  // A day that was never started is the one thing that silently voids everything else, so it is
  // first and it is a DECIDE. It is only worth saying when there is in fact a day to start:
  // a rep on leave is not being nagged.
  if (!started && stops.length) add('DAY_NOT_STARTED');

  const open = day?.open_visits ?? [];
  if (open.length) add('OPEN_VISIT', { count: open.length });

  if (Number(queue.blocked) > 0) add('QUEUE_BLOCKED', { count: Number(queue.blocked) });

  // Not approved, or not there at all. Both mean the same thing to a rep standing in a market
  // with no round on the phone, and saying it in one sentence is kinder than two.
  if (day?.plan && day.plan.status !== 'APPROVED')
    add('PLAN_NOT_APPROVED', { status: day.plan.status });
  else if (day && day.plan === null && !stops.length) add('PLAN_NOT_APPROVED', { status: 'NONE' });

  // Only once the day is running: before that, every stop is untouched and saying so is noise.
  if (started && round.untouched > 0) add('ROUND_UNTOUCHED', { count: round.untouched });

  const owing = Object.entries(day?.outstanding ?? {}).filter(([, amount]) => Number(amount) > 0);
  if (owing.length)
    add('OWING', {
      count: owing.length,
      total: owing.reduce((sum, [, amount]) => sum + Number(amount), 0),
    });

  // Waiting work is only worth a line when the phone could have sent it. Offline, this is not a
  // problem and never worth telling a rep about: it is the app doing exactly what it promised.
  if (online && Number(queue.waiting) > 0) add('QUEUE_WAITING', { count: Number(queue.waiting) });

  const untagged = stops.filter((s) => s.latitude === null || s.latitude === undefined);
  if (untagged.length) add('NOT_TAGGED', { count: untagged.length });

  // The nudge that only makes sense at the end: the round is finished and the clock is still
  // running. Anything less than a finished round has its own alert above.
  if (started && !ended && stops.length && round.untouched === 0) add('DAY_NOT_ENDED');

  return found.sort((a, b) => severityRank(a.code) - severityRank(b.code));
}

// What the badge on the inbox shows. Only the things a rep has to act on are counted: a badge
// that includes "work is waiting to be sent" is a badge that is never zero, and a badge that is
// never zero is a badge nobody looks at.
export function alertBadge(alerts = []) {
  return alerts.filter((a) => a.severity === 'DECIDE').length;
}
