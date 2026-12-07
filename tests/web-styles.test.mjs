// Every class the web app asks for exists.
//
// This file exists because of one fault repeated a dozen times, and nobody saw it for months:
// a screen writes `className="hint"` and the stylesheet never declares `.hint`. Nothing breaks,
// nothing warns, the build is green — the element simply renders unstyled, and the page looks
// like somebody forgot to finish it. Which is exactly what the client said.
//
// What was found the day this was written:
//
//   * `.hint`        — **94 uses, no rule at all.** Every explanatory line in the app.
//   * `.panel-body`  — 30 uses, none. `.panel` carries no padding of its own, so every panel's
//                      content sat flush against its border.
//   * `.field-error` — 26 uses, none. Validation messages rendered as ordinary text.
//   * `.filters`     — 17 uses, none. Filter toolbars had no layout.
//   * `.tiles`, `.tile-value`, `.tile-label` — 14 tile rows across 7 Reach screens, rendering
//                      as a stack of small blue text with the number welded to its label.
//
// Every one of them is a string comparison, and this file makes them string comparisons.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DAY_STATUSES } from '../packages/engines/attendance.mjs';
import { ADHERENCE_STATUSES } from '../packages/engines/tour-plan.mjs';
import { VISIT_STATUSES } from '../packages/engines/visit.mjs';

const SRC = 'apps/web/src';
// Comments are stripped first. The block above names `.hint`, `.panel-body` and the rest while
// explaining them, and a pattern read over the raw file counts those mentions as declarations —
// so the test passed while the rule was missing, which is the exact fault it exists to catch.
// The security baseline has been bitten by this four times in three milestones; it is written
// down here so it is five and not six.
const css = readFileSync(join(SRC, 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const declared = new Set([...css.matchAll(/\.([a-zA-Z][\w-]*)/g)].map((m) => m[1]));

const screens = readdirSync(SRC).filter((f) => f.endsWith('.tsx'));

test('every class a screen writes as a literal is declared in the stylesheet', () => {
  // Only `className="..."`: a plain list of names, which is where all of the faults above were.
  // Names built by concatenation are checked separately below, because a regex cannot tell a
  // class fragment from the ternary that chooses it.
  // A class can also be a handle for a test to grab, with no style of its own. That is a
  // legitimate use and it is listed here by name, with the test that holds it, so the next
  // reader does not go looking for a missing rule — and so the list cannot quietly grow.
  const hooks = new Map([['import-detail', 'tests/availability-foundation.spec.ts']]);

  const missing = new Map();
  for (const file of screens)
    for (const [, list] of readFileSync(join(SRC, file), 'utf8').matchAll(/className="([^"]*)"/g))
      for (const name of list.split(/\s+/).filter(Boolean))
        if (!declared.has(name) && !hooks.has(name)) {
          if (!missing.has(name)) missing.set(name, new Set());
          missing.get(name).add(file);
        }

  const report = [...missing]
    .sort()
    .map(([name, files]) => `  .${name} — used in ${[...files].sort().join(', ')}`);
  assert.deepEqual(
    report,
    [],
    'these class names are written by a screen and declared nowhere, so they render ' +
      'unstyled:\n' +
      report.join('\n'),
  );
});

test('every status a pill can be given has a colour of its own', () => {
  // Reach builds pills as `status-pill tour-followed`, `attendance-absent`, `visit-done`, from
  // the engines' own status sets. Only `visit-open` ever had a rule, so a missed day and a
  // public holiday were the same grey — and a pill that cannot be told from its neighbour is
  // decoration rather than information.
  const families = {
    attendance: DAY_STATUSES,
    tour: ADHERENCE_STATUSES,
    plan: ['DRAFT', 'SUBMITTED', 'APPROVED', 'SENT_BACK'],
    visit: VISIT_STATUSES,
  };
  const missing = [];
  for (const [family, statuses] of Object.entries(families))
    for (const status of statuses) {
      const name = `${family}-${status.toLowerCase()}`;
      if (!declared.has(name)) missing.push(`.status-pill.${name}`);
    }
  assert.deepEqual(missing, [], `these pills fall back to grey:\n  ${missing.join('\n  ')}`);
});

test('a settings panel lays its fields out as a form, instead of running them together', () => {
  // The fault this catches is the same shape as the ones above — a rule that exists and is not
  // asked for — and it was found on LIVE rather than here. `.company-form` is what stacks a
  // label over its input and gives the panel its padding. Five settings panels were a plain
  // `.panel`, so the question, the box, the help line and the Save button all flowed inline and
  // wrapped into each other. Three fields made it obvious; two had hidden it for months.
  //
  // The exemption is a settings panel that is a *table* rather than a form — `Buffer settings`
  // is one, and `.company-form input` is full width, which would wreck the input in its toolbar.
  //
  // The first version of this guard asked whether the panel held a `<label`, and it let
  // `Tour plan settings` through: that screen builds its fields with a helper defined outside
  // the panel, so there is no literal label inside it. Looking for a field is looking for the
  // wrong thing. A settings screen is a form; the question is only whether it is a table instead.
  const wrong = [];
  for (const file of screens) {
    const lines = readFileSync(join(SRC, file), 'utf8').split('\n');
    lines.forEach((line, i) => {
      const open = /^(\s*)<section className="([^"]*\bpanel\b[^"]*)"/.exec(line);
      if (!open) return;
      const indent = open[1].length;
      const classes = open[2];
      let end = lines.length;
      for (let j = i + 1; j < lines.length; j++)
        if (lines[j].startsWith(' '.repeat(indent) + '</section>')) {
          end = j;
          break;
        }
      const body = lines.slice(i, end).join('\n');
      const heading = /<h2>([^<]*)<\/h2>/.exec(body.split('\n').slice(0, 6).join('\n'));
      if (!heading || !heading[1].trim().toLowerCase().endsWith('settings')) return;
      if (body.includes('<table')) return;
      if (!classes.includes('company-form')) wrong.push(`${file}:${i + 1} — ${heading[1]}`);
    });
  }
  assert.deepEqual(
    wrong,
    [],
    'these settings panels are not a form, so label, input, hint and button run ' +
      'together on one line:\n  ' +
      wrong.join('\n  '),
  );
});

test('the stylesheet declares nothing for the tile markup it used to miss', () => {
  // Named rather than left to the sweep above, because these three are what a reader of the
  // bug report will look for.
  for (const name of ['tiles', 'tile', 'tile-value', 'tile-label', 'hint', 'panel-body'])
    assert.ok(declared.has(name), `.${name} is not declared`);
});
