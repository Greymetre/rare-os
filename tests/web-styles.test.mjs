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
import { MASTER_KINDS } from '../packages/schema/masters.mjs';
import { LINE_REASONS } from '../packages/engines/expense.mjs';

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

test('a dropdown on a stacked form reads like the text boxes beside it', () => {
  // A browser gives a <select> its own smaller font and no focus ring. The app's base rules
  // name `input` and not `select`, so the first dropdown added to one of these forms came out
  // visibly smaller than the field above it and could not be seen by keyboard. The rule is the
  // principle, not the one screen: wherever the stylesheet sizes these forms' text boxes, the
  // dropdowns have to be sized with them.
  const base = /(^|\n)[^{}]*\binput\b[^{}]*\{[^}]*font:\s*inherit/.test(css);
  assert.ok(base, 'the base rules no longer give an input its font, so this guard is stale');
  // Several rules name this selector, so every one of them is read and the font has to be in
  // one of them: pinning only the first would break the next time the rules are reordered.
  const blocks = [...css.matchAll(/\.company-form select[^{}]*\{([^}]*)\}/g)].map((m) => m[1]);
  assert.ok(
    blocks.some((b) => /font:\s*inherit/.test(b)),
    'a dropdown on a company form is left at the browser size',
  );
  assert.match(
    css,
    /\.company-form select:focus-visible \{[^}]*outline:/,
    'a dropdown on a company form cannot be seen when it has the keyboard',
  );
});

test('every master the API offers has a place on a screen', () => {
  // A master kind with no screen is a table only an import can reach. The kinds live in the
  // schema and the lists live on the screens, so nothing but a test holds the two together:
  // tour_objectives shipped its API, its import and its seed rows before anybody noticed the
  // Reach screen had no tab for it.
  const listed = new Set();
  // Availability's own menu sits beside the screen, in a file without JSX, so that the rule the
  // sidebar is drawn by can be tested on its own; the kinds it names are still part of the answer.
  for (const screen of ['reach.tsx', 'availability.tsx', 'availability-menu.ts'])
    for (const m of readFileSync(join(SRC, screen), 'utf8').matchAll(/'([a-z_]+)'/g))
      listed.add(m[1]);
  const kinds = Object.keys(MASTER_KINDS);
  assert.ok(kinds.length > 20, `only ${kinds.length} master kinds were found`);
  for (const kind of kinds)
    assert.ok(listed.has(kind), `${kind} is a master with no tab on any screen`);
});

test('a settings screen sends every number its route demands', () => {
  // These routes replace the whole set at once: a key left out of the body is not "unchanged",
  // it is a 400. So the moment a new number joins a route's bounds, the screen that saves that
  // route has to send it too, or the Save button stops working for everybody. This is how a new
  // tour-plan number got through — the screen had it, an old caller did not, and the refusal
  // arrived before the permission check, which turned a 403 test into a 400.
  const routes = [
    ['reach-customers.controller.ts', 'reach-customers.tsx', "'reach/settings'"],
    ['reach-tour.controller.ts', 'reach-tour.tsx', "'reach/tour/settings'"],
    ['reach-attendance.controller.ts', 'reach-attendance.tsx', "'reach/attendance/settings'"],
  ];
  let checked = 0;
  for (const [controller, screen, route] of routes) {
    const api = readFileSync(join('apps/api/src', controller), 'utf8');
    const bounds = /const bounds = \{([\s\S]*?)\n    \} as const;/.exec(api)?.[1];
    assert.ok(bounds, `${controller} no longer declares its bounds where this test can read it`);
    const keys = [...bounds.matchAll(/^\s*([a-z_]+): \[/gm)].map((m) => m[1]);
    assert.ok(keys.length, `${controller} declares no bounded settings`);
    const ui = readFileSync(join(SRC, screen), 'utf8');
    const call = new RegExp(`call\\(${route}, 'PUT', \\{([\\s\\S]*?)\\n    \\}\\)`).exec(ui)?.[1];
    assert.ok(call, `${screen} no longer saves ${route} where this test can read it`);
    for (const key of keys) {
      assert.ok(call.includes(`${key}:`), `${screen} does not send ${key}, which ${route} demands`);
      checked += 1;
    }
  }
  assert.ok(checked > 8, `only ${checked} settings were checked`);
});

test('a screen prints the engine’s own sentences, and a flag does not read as a deduction', () => {
  // The expense screen kept its own copy of the reasons a line can carry, and the copy had
  // already fallen a reason behind — which reaches a rep as a bare code where a sentence
  // should be. The engine owns them; a screen imports them.
  const screen = readFileSync(join(SRC, 'reach-expense.tsx'), 'utf8');
  assert.match(screen, /import \{[^}]*LINE_REASONS[^}]*\} from '.*engines\/expense\.mjs'/);
  for (const reason of Object.keys(LINE_REASONS))
    assert.ok(
      !new RegExp(`^\\s*${reason}:\\s*'`, 'm').test(screen),
      `the screen keeps its own sentence for ${reason}`,
    );

  // A flag says "please look"; a deduction says "this is why you were paid less". They sit in
  // the same cell, so they cannot look the same. `.badge` was the first attempt and was wrong
  // twice over: it is set never to wrap, so a sentence in one stretched the row off the
  // screen, and it is the same grey as every other label on the page.
  assert.match(screen, /className="line-flag"/);
  const rule = /\.line-flag \{([^}]*)\}/.exec(css)?.[1] ?? '';
  assert.ok(rule, '.line-flag has no rule of its own');
  assert.match(rule, /display:\s*block/, 'a flag shares a line with the deduction beside it');
  assert.match(rule, /white-space:\s*normal/, 'a long flag cannot wrap');
  assert.match(rule, /background:/, 'a flag is not told apart from the text beside it');
});

test('an edit form reads back every field it will send, so saving cannot wipe one', () => {
  // The customer form sends `outlet_class` on every save but never read it back when opening an
  // existing shop. A graded shop therefore opened saying "Not graded", and saving anything else
  // on the form silently wiped its grade. A field a form posts is a field it owns: if it does
  // not load the current value, every save overwrites it with whatever the blank form had.
  const source = readFileSync(
    new URL('../apps/web/src/reach-customers.tsx', import.meta.url),
    'utf8',
  );
  // The keys of an object literal, counting only the top level of it.
  const keysOf = (from) => {
    const open = source.indexOf('{', from);
    let depth = 0;
    const keys = [];
    for (let i = open; i < source.length; i += 1) {
      const ch = source[i];
      if (ch === '{' || ch === '[' || ch === '(') depth += 1;
      else if (ch === '}' || ch === ']' || ch === ')') {
        depth -= 1;
        if (depth === 0) return keys;
      } else if (depth === 1 && /[A-Za-z_]/.test(ch) && !/[\w.'"]/.test(source[i - 1])) {
        const word = /^(\w+)\s*:/.exec(source.slice(i));
        if (word) keys.push(word[1]);
      }
    }
    return keys;
  };

  const sent = keysOf(source.indexOf('const payload: any = '));
  assert.ok(sent.includes('outlet_class'), 'the save payload is not where this test can read it');
  const loaded = keysOf(source.indexOf('row\n            ? {'));
  assert.ok(loaded.includes('version'), 'the edit form is not where this test can read it');

  // `code` and `type` are only settable while creating, and the form says so; everything else
  // the payload carries has to come back from the row.
  const missing = sent.filter((key) => !loaded.includes(key));
  assert.deepEqual(
    missing,
    [],
    `the customer form posts ${missing.join(', ')} but never loads ${
      missing.length === 1 ? 'it' : 'them'
    }, so editing a saved customer blanks ${missing.length === 1 ? 'that field' : 'those fields'}`,
  );
});
