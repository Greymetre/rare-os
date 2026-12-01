// RCH-9: the rules about what is on a shelf.
//
// The whole of this module is here rather than in a controller for the same reason the queue's
// rules are: a shelf audit is judged, not just stored, and a judgement that lives inside a route
// can only be tested by standing a database up. Everything below is pure.
//
// **A range gap is calculated, never stored.** The client's design annotates an item with
// "wants this introduced at counters that never stock it. Logged as a range gap." The word
// "logged" is the trap. If a gap were written down it would survive the thing that made it true:
// drop the item from the price list, or let the shop start stocking it, and yesterday's gap is
// still sitting in a table being reported. So `gapsIn` reads the answers every time, and a gap
// stops existing the moment it stops being true.

// RCH-11: the words themselves now live in one catalogue, so there is one place to translate.
import { say } from './words.mjs';

// The four answers the design offers, in the order it offers them. There is no fifth, and no
// blank: `NOT_KEPT` is a rep saying this counter does not carry the item, which is the answer
// that matters most and the one an empty cell would hide.
export const STOCK_STATES = ['IN_STOCK', 'LOW', 'OUT', 'NOT_KEPT'];

// What each answer means on a shelf, in the words the screen uses. RCH-11 moved the words
// themselves into `words.mjs` so there is one catalogue to translate rather than one per engine;
// this map stays because every existing caller reads it, and it is now a view of that catalogue
// rather than a second copy of it.
export const STATE_LABELS = Object.fromEntries(
  STOCK_STATES.map((state) => [state, say(`stock.${state}`)]),
);

// The same, in a rep's own language.
export const stateLabel = (state, lang = 'en') => say(`stock.${state}`, lang);

export const isStockState = (state) => STOCK_STATES.includes(state);

// Checks a set of answers against the items the company actually prices for this counter.
//
// Three things can be wrong and each has to be told apart, because a phone shows the rep the
// reason: an answer for an item that is not on offer here, the same item answered twice, and an
// answer that is not one of the four. A check with no answers at all is not a check.
//
// Offered items arrive as whatever carries an `item_id`, so the price list's own rows can be
// passed straight in without being reshaped.
export function reviewAnswers(offered, answers) {
  const allowed = new Set((offered ?? []).map((o) => String(o.item_id ?? o.id ?? o)));
  const problems = [];
  const seen = new Set();
  const lines = [];
  for (const answer of answers ?? []) {
    const itemId = String(answer?.item_id ?? '');
    const state = String(answer?.state ?? '');
    if (!allowed.has(itemId)) {
      problems.push({ item_id: itemId, reason: 'NOT_OFFERED' });
      continue;
    }
    if (seen.has(itemId)) {
      problems.push({ item_id: itemId, reason: 'ANSWERED_TWICE' });
      continue;
    }
    if (!isStockState(state)) {
      problems.push({ item_id: itemId, reason: 'UNKNOWN_STATE', state });
      continue;
    }
    seen.add(itemId);
    lines.push({ item_id: itemId, state });
  }
  if (!lines.length && !problems.length) problems.push({ item_id: '', reason: 'NOTHING_ANSWERED' });
  return { lines, problems, ok: problems.length === 0 };
}

// What a rep did not answer. Not an error — a rep may be stopped halfway — but the screen says
// so, and the summary below counts it separately rather than letting it read as a shelf that was
// fully audited.
export function unanswered(offered, lines) {
  const answered = new Set((lines ?? []).map((l) => String(l.item_id)));
  return (offered ?? [])
    .map((o) => String(o.item_id ?? o.id ?? o))
    .filter((itemId) => !answered.has(itemId));
}

// The counts a shelf is read on. `kept` is everything the counter carries in any condition,
// which is the denominator a range gap is a gap against.
export function summarise(offered, lines) {
  const counts = Object.fromEntries(STOCK_STATES.map((s) => [s, 0]));
  for (const line of lines ?? []) if (counts[line.state] !== undefined) counts[line.state] += 1;
  const answered = (lines ?? []).length;
  const kept = counts.IN_STOCK + counts.LOW + counts.OUT;
  return {
    offered: (offered ?? []).length,
    answered,
    unanswered: unanswered(offered, lines).length,
    kept,
    counts,
    // Out of stock on something the counter does carry is a lost sale today. Not kept at all is
    // a different problem with a different owner, so the two are never added together.
    out_of_stock: counts.OUT,
    gaps: counts.NOT_KEPT,
  };
}

// The range gaps: items this counter does not carry at all, named so a person can act on them.
export function gapsIn(offered, lines) {
  const byId = new Map((offered ?? []).map((o) => [String(o.item_id ?? o.id ?? o), o]));
  return (lines ?? [])
    .filter((l) => l.state === 'NOT_KEPT')
    .map((l) => {
      const item = byId.get(String(l.item_id)) ?? {};
      return { item_id: String(l.item_id), item: item.item ?? '', item_name: item.item_name ?? '' };
    });
}
