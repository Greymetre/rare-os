// RCH-1 Customers and Beats. The rules a customer type, a form question, a beat and a beat
// assignment must pass, whether they arrive from a form or from a spreadsheet.
import { readFileSync } from 'node:fs';
import { DEFAULT_DAY_OBJECTIVES } from '../packages/engines/tour-plan.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { MASTER_KINDS, validateFields, validateMaster } from '../packages/schema/masters.mjs';
import {
  IMPORT_KINDS,
  readImport,
  templateCsv,
  validateRows,
} from '../packages/schema/imports.mjs';
import { permissions, requiredPermissions } from '../packages/schema/permissions.mjs';
import { choicesOf, customerForm, formSections } from '../packages/engines/customer-form.mjs';
import { visitNorm } from '../packages/engines/visit.mjs';

const SETUP_KINDS = ['customer_types', 'customer_form_fields', 'customer_form_rules'];
const BEAT_KINDS = ['beats', 'beat_assignments'];
const errorsOf = (kind, raw) =>
  validateMaster(kind, raw).errors.map((e) => `${e.column}: ${e.message}`);

test('a day list is read in any order and any case, and kept in week order', () => {
  const field = [{ name: 'run_days', label: 'Days', type: 'weekdays', required: true }];
  const read = (v) => validateFields(field, { run_days: v });
  assert.equal(read(' thu , mon ').value.run_days, 'MON,THU');
  assert.equal(read('sunday saturday').value.run_days, 'SAT,SUN');
  // The same round written two ways is one value, so a replayed import changes nothing.
  assert.equal(read('FRI,TUE').value.run_days, read('tue fri').value.run_days);
  assert.match(read('MON,FUNDAY').errors[0].message, /FUN is not a day/);
  assert.match(read('').errors[0].message, /required/);
});

test('a form field key is lowercased and kept to letters, numbers and underscores', () => {
  const field = [{ name: 'field_key', label: 'Field key', type: 'key', required: true }];
  const read = (v) => validateFields(field, { field_key: v });
  assert.equal(read(' Trade_Name ').value.field_key, 'trade_name');
  for (const bad of ['1first', 'has space', 'has-dash', 'has.dot', ''])
    assert.ok(read(bad).errors.length, bad);
});

test('customer types: the handover defaults load, and every bound is enforced', () => {
  const ok = validateMaster('customer_types', { code: 'DIST', name: 'Distributor' });
  assert.deepEqual(ok.errors, []);
  // What a type is when nothing is said about it: visited, tagged, on a beat, no approval.
  assert.deepEqual(
    [
      ok.value.tier,
      ok.value.geo_required,
      ok.value.checkin_radius_m,
      ok.value.visit_norm_per_month,
      ok.value.on_beat_plan,
      ok.value.needs_approval,
      ok.value.order_route,
      ok.value.loyalty,
    ],
    [1, true, 100, 4, true, false, 'NONE', false],
  );
  assert.match(
    errorsOf('customer_types', { code: 'X', name: 'X', checkin_radius_m: '5' })[0],
    /10 to 5000/,
  );
  assert.match(
    errorsOf('customer_types', { code: 'X', name: 'X', order_route: 'POST' })[0],
    /one of: ERP, DISTRIBUTOR, NONE/,
  );
  assert.match(
    errorsOf('customer_types', { code: 'X', name: 'X', hold_days: '400' })[0],
    /0 to 365/,
  );
  assert.match(
    errorsOf('customer_types', { code: 'X', name: 'X', prefix: 'way too long a prefix' })[0],
    /at most 10/,
  );
});

test('a choice question has to carry its choices', () => {
  const base = { field_key: 'shop_type', name: 'Shop type', input: 'select' };
  assert.match(errorsOf('customer_form_fields', base)[0], /needs its choices/);
  assert.deepEqual(
    validateMaster('customer_form_fields', { ...base, options: 'Exclusive|General' }).errors,
    [],
  );
  // Any other input is fine without them.
  assert.deepEqual(validateMaster('customer_form_fields', { ...base, input: 'text' }).errors, []);
  const defaults = validateMaster('customer_form_fields', {
    field_key: 'trade_name',
    name: 'Trade name',
    input: 'text',
  }).value;
  assert.deepEqual([defaults.section, defaults.display_order], ['Details', 100]);
  assert.match(
    errorsOf('customer_form_fields', { field_key: 'x', name: 'X', input: 'colour' })[0],
    /must be one of/,
  );
});

test('the form-by-type matrix says asked-and-required, asked, or not asked', () => {
  const ok = validateMaster('customer_form_rules', { type: 'DIST', field: 'gstin' });
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.value.requirement, 'O');
  assert.equal(MASTER_KINDS.customer_form_rules.key(ok.value), 'dist|gstin');
  for (const requirement of ['R', 'O', 'X'])
    assert.deepEqual(
      validateMaster('customer_form_rules', { type: 'DIST', field: 'gstin', requirement }).errors,
      [],
    );
  assert.match(
    errorsOf('customer_form_rules', { type: 'DIST', field: 'gstin', requirement: 'MAYBE' })[0],
    /one of: R, O, X/,
  );
  assert.deepEqual(
    errorsOf('customer_form_rules', {}).map((e) => e.split(':')[0]),
    ['type', 'field'],
  );
});

test('a beat runs weekly on its days, or fortnightly in one half of the fortnight', () => {
  const weekly = validateMaster('beats', {
    code: 'EAST-B1',
    name: 'North round',
    territory: 'EAST-T1',
    run_days: 'mon,thu',
  });
  assert.deepEqual(weekly.errors, []);
  assert.deepEqual(
    [weekly.value.frequency, weekly.value.week_parity, weekly.value.run_days],
    ['WEEKLY', 'ALL', 'MON,THU'],
  );
  // A weekly beat has no half of the fortnight to choose.
  assert.match(
    errorsOf('beats', {
      code: 'B',
      name: 'B',
      territory: 'T',
      run_days: 'MON',
      week_parity: 'ODD',
    })[0],
    /runs every week/,
  );
  // And a fortnightly one must choose.
  assert.match(
    errorsOf('beats', {
      code: 'B',
      name: 'B',
      territory: 'T',
      run_days: 'MON',
      frequency: 'FORTNIGHTLY',
    })[0],
    /Choose ODD or EVEN/,
  );
  assert.deepEqual(
    validateMaster('beats', {
      code: 'B',
      name: 'B',
      territory: 'T',
      run_days: 'TUE',
      frequency: 'FORTNIGHTLY',
      week_parity: 'EVEN',
    }).errors,
    [],
  );
  assert.deepEqual(
    errorsOf('beats', { code: 'B', name: 'B' }).map((e) => e.split(':')[0]),
    ['territory', 'run_days'],
  );
});

test('a beat assignment is dated, and may be left open', () => {
  const open = validateMaster('beat_assignments', {
    beat: 'EAST-B1',
    rep: 'FS-1',
    from_date: '2026-04-01',
  });
  assert.deepEqual(open.errors, []);
  assert.equal(open.value.to_date, null, 'an open spell runs until someone takes it over');
  assert.equal(MASTER_KINDS.beat_assignments.key(open.value), 'east-b1|2026-04-01');
  assert.match(
    errorsOf('beat_assignments', {
      beat: 'B',
      rep: 'R',
      from_date: '2026-04-01',
      to_date: '2026-03-31',
    })[0],
    /Until cannot be earlier than From/,
  );
  assert.deepEqual(
    errorsOf('beat_assignments', {}).map((e) => e.split(':')[0]),
    ['beat', 'rep', 'from_date'],
  );
});

test('Setup owns the customer shape; the field team owns the beats', () => {
  for (const kind of SETUP_KINDS) {
    assert.equal(MASTER_KINDS[kind].permission, 'reach.setup', kind);
    assert.equal(MASTER_KINDS[kind].module, 'Reach', kind);
  }
  for (const kind of BEAT_KINDS) {
    assert.equal(MASTER_KINDS[kind].permission, 'reach.manage', kind);
    assert.equal(MASTER_KINDS[kind].module, 'Reach', kind);
  }
  for (const kind of [...SETUP_KINDS, ...BEAT_KINDS]) {
    assert.equal(MASTER_KINDS[kind].readPermission, 'reach.read', kind);
    assert.equal(MASTER_KINDS[kind].softDelete, true, kind);
  }
});

test("each new master's own template imports cleanly, six customer types included", () => {
  for (const kind of [...SETUP_KINDS, ...BEAT_KINDS]) {
    const rows = readImport(kind, templateCsv(kind));
    assert.equal(rows.length, IMPORT_KINDS[kind].example.length, kind);
    for (const row of rows)
      assert.deepEqual(
        IMPORT_KINDS[kind].validate(row.data).errors,
        [],
        `${kind} line ${row.line}`,
      );
  }
  // The customer-types template is the handover's own six, with its radius and hold values.
  const types = readImport('customer_types', templateCsv('customer_types')).map(
    (r) => IMPORT_KINDS.customer_types.validate(r.data).value,
  );
  assert.deepEqual(
    types.map((t) => t.code),
    ['DIST', 'KEY', 'DLR', 'RET', 'INST', 'INF'],
  );
  assert.deepEqual(
    types.map((t) => t.checkin_radius_m),
    [100, 150, 75, 75, 200, 200],
  );
  assert.deepEqual(
    types.map((t) => t.hold_days),
    [30, 15, null, null, 60, null],
  );
  // Only the channel types walk a beat; key accounts, institutions and influencers do not.
  assert.deepEqual(
    types.filter((t) => t.on_beat_plan).map((t) => t.code),
    ['DIST', 'DLR', 'RET'],
  );
});

test('the RCH-1 permissions exist and rest on the ones they need', () => {
  const codes = new Set(permissions.map(([code]) => code));
  for (const code of ['reach.approve', 'reach.setup']) assert.ok(codes.has(code), code);
  assert.deepEqual(requiredPermissions['reach.approve'], ['reach.read']);
  // Changing the shape of every customer form is more than maintaining one record.
  assert.deepEqual(requiredPermissions['reach.setup'], ['reach.read', 'reach.manage']);
});

// The questions a type asks, turned into the descriptors the shared validators understand.
const FIELDS = [
  { field_key: 'gstin', name: 'GSTIN', input: 'gstin', section: 'Statutory', display_order: 20 },
  {
    field_key: 'trade_name',
    name: 'Trade name',
    input: 'text',
    section: 'Identity',
    display_order: 10,
  },
  {
    field_key: 'shop_type',
    name: 'Shop type',
    input: 'select',
    section: 'Identity',
    display_order: 30,
    options: ' Exclusive | Multi-brand |General ',
    default_value: 'general',
  },
  {
    field_key: 'has_godown',
    name: 'Has a godown',
    input: 'bool',
    section: 'Identity',
    display_order: 40,
    default_value: 'yes',
  },
];
const asked = (requirements) =>
  customerForm(FIELDS.map((f) => ({ ...f, requirement: requirements[f.field_key] ?? 'X' })));

test('a question is asked of nobody until it is placed on a type', () => {
  assert.deepEqual(asked({}), [], 'no rule means not asked');
  assert.deepEqual(
    asked({ trade_name: 'R', gstin: 'X' }).map((f) => f.field_key),
    ['trade_name'],
    'a field marked X is not asked',
  );
});

test('the form reads by section, then by the order the company gave', () => {
  const form = asked({ trade_name: 'O', shop_type: 'O', has_godown: 'O', gstin: 'R' });
  assert.deepEqual(
    form.map((f) => `${f.section}/${f.field_key}`),
    ['Identity/trade_name', 'Identity/shop_type', 'Identity/has_godown', 'Statutory/gstin'],
  );
  assert.deepEqual(
    formSections(form).map((s) => [s.section, s.fields.length]),
    [
      ['Identity', 3],
      ['Statutory', 1],
    ],
  );
  // R marks the question required; everything else is optional.
  assert.deepEqual(
    form.filter((f) => f.required).map((f) => f.field_key),
    ['gstin'],
  );
});

test('a type may word a shared question its own way', () => {
  const [field] = customerForm([
    { ...FIELDS[1], requirement: 'R', label_override: 'Name on the board' },
  ]);
  assert.equal(field.label, 'Name on the board');
  assert.equal(field.descriptor.label, 'Name on the board', 'the error message uses it too');
});

test('choices are trimmed, and a default answer is matched against them', () => {
  assert.deepEqual(choicesOf(FIELDS[2]), ['Exclusive', 'Multi-brand', 'General']);
  assert.deepEqual(choicesOf({ options: '' }), []);
  const [, shopType, godown] = asked({ trade_name: 'O', shop_type: 'O', has_godown: 'O' });
  // 'general' was written in lower case; the real choice is used, so the stored answer is valid.
  assert.equal(shopType.descriptor.default, 'General');
  assert.equal(godown.descriptor.default, true, 'yes becomes a real boolean');
  // A default that is no longer on the list is dropped rather than stored as a stale choice.
  const [stale] = customerForm([{ ...FIELDS[2], requirement: 'O', default_value: 'Franchise' }]);
  assert.equal('default' in stale.descriptor, false);
});

test('every input a form offers has a validator behind it', () => {
  const inputs = MASTER_KINDS.customer_form_fields.fields.find((f) => f.name === 'input').options;
  for (const input of inputs) {
    const [field] = customerForm([
      {
        field_key: 'probe',
        name: 'Probe',
        input,
        section: 'Details',
        display_order: 1,
        options: 'A|B',
        requirement: 'O',
      },
    ]);
    assert.ok(field.descriptor.type, `${input} has no validator`);
    // The descriptor has to be something validateFields can actually run.
    assert.deepEqual(validateFields([field.descriptor], {}).errors, [], input);
  }
});

// ---------- RCH-12: how often a shop is called on ----------

test('a graded shop is called on by its class; an ungraded one by its outlet type', () => {
  const settings = {
    visit_norm_class_a: 4,
    visit_norm_class_b: 2,
    visit_norm_class_c: 1,
    visit_norm_class_d: 0,
  };
  // The class beats the type. The handover is explicit about this: grading a counter is how a
  // company says this shop is worth more calls than its type alone would earn it.
  assert.deepEqual(visitNorm({ outletClass: 'A', typeNorm: 2, settings }), {
    norm: 4,
    from: 'CLASS',
    outletClass: 'A',
  });
  // Nought is a real answer, not a missing one: a D counter is not called on by a norm at all,
  // and must not quietly fall back to its type's number.
  assert.deepEqual(visitNorm({ outletClass: 'D', typeNorm: 2, settings }), {
    norm: 0,
    from: 'CLASS',
    outletClass: 'D',
  });
  // Ungraded falls back to the type, which is how every shop behaved before grading existed.
  assert.deepEqual(visitNorm({ outletClass: null, typeNorm: 2, settings }), {
    norm: 2,
    from: 'TYPE',
    outletClass: null,
  });
  // Graded, but the company has never set that class's number: the type still answers.
  assert.deepEqual(visitNorm({ outletClass: 'B', typeNorm: 3, settings: {} }), {
    norm: 3,
    from: 'TYPE',
    outletClass: 'B',
  });
  // Neither says anything. The answer is "nobody has said", not nought: a shop owed no calls
  // and a shop nobody has decided about read very differently on a beat plan.
  assert.deepEqual(visitNorm({ outletClass: null, typeNorm: null, settings }), {
    norm: null,
    from: 'NONE',
    outletClass: null,
  });
  // Case and spacing come off a CSV, so they are not a reason to drop the grade.
  assert.equal(visitNorm({ outletClass: ' c ', typeNorm: 9, settings }).from, 'CLASS');
  assert.equal(visitNorm({ outletClass: ' c ', typeNorm: 9, settings }).norm, 1);
  // A grade the list does not hold is not a grade. It falls back rather than inventing a norm.
  assert.equal(visitNorm({ outletClass: 'E', typeNorm: 9, settings }).from, 'TYPE');
});

test('a day objective is split by whether the day walks a round', () => {
  // The master carries both flags, and a row that is for neither is no use to anybody: it could
  // never be picked on any day. The import template ships as the shape of the file, so this
  // checks it validates and that both kinds of day have something to pick.
  const checked = validateRows(
    'tour_objectives',
    readImport('tour_objectives', templateCsv('tour_objectives')),
  );
  for (const row of checked) {
    assert.deepEqual(row.errors, [], `line ${row.line}: ${JSON.stringify(row.errors)}`);
    assert.ok(
      row.value.for_field || row.value.for_desk,
      `${row.value.code} is an objective for neither a field day nor a desk day`,
    );
  }
  assert.ok(
    checked.some((r) => r.value.for_field),
    'no example objective is for a field day',
  );
  assert.ok(
    checked.some((r) => r.value.for_desk),
    'no example objective is for a desk day',
  );
});

test("the handover's fourteen day objectives, both kinds covered, written from one place", () => {
  // The list a company starts with. It used to live in the demo seeder and be pinned by a regex
  // over that script's text; now two seeders plant it -- the demo and a real company being set
  // up -- so it lives in the engine and this reads the value itself.
  assert.equal(
    DEFAULT_DAY_OBJECTIVES.length,
    14,
    `the handover lists fourteen day objectives, there are ${DEFAULT_DAY_OBJECTIVES.length}`,
  );
  assert.equal(
    new Set(DEFAULT_DAY_OBJECTIVES.map((o) => o.code)).size,
    14,
    'two day objectives share a code',
  );
  for (const o of DEFAULT_DAY_OBJECTIVES) {
    assert.ok(o.forField || o.forDesk, `${o.code} is for neither kind of day`);
    assert.ok(o.name && o.name.length > 2, `${o.code} has no name a person would read`);
  }
  // Without this the office, training and review days the auto-fill plans have no purpose to
  // offer and the picker on them comes up empty.
  assert.ok(
    DEFAULT_DAY_OBJECTIVES.some((o) => o.forDesk),
    'no objective can be the purpose of an office or review day',
  );
  assert.ok(
    DEFAULT_DAY_OBJECTIVES.some((o) => o.forField),
    'no objective can be the purpose of a day on the round',
  );

  // Both seeders read that list rather than carrying a copy, which is the whole reason it moved.
  for (const script of ['demo-reach.mjs', 'reach-defaults.mjs']) {
    const source = readFileSync(new URL('../scripts/' + script, import.meta.url), 'utf8');
    assert.match(
      source,
      /import \{ DEFAULT_DAY_OBJECTIVES \} from '\.\.\/packages\/engines\/tour-plan\.mjs'/,
      `${script} does not read the shared list`,
    );
    assert.match(source, /DEFAULT_DAY_OBJECTIVES\.entries\(\)/, `${script} does not plant them`);
    assert.doesNotMatch(
      source,
      /'Retailer visit'/,
      `${script} carries its own copy of the objectives`,
    );
  }
});

test('the demo seeder leaves no shop on a beat plan without a beat', () => {
  // Two tables record one fact. `beat_outlets` is the walking order; `trade_customers.beat_id`
  // is which beat the shop belongs to, and the customer screen refuses to save a shop whose
  // type is on the beat plan and whose beat is empty. The first version of this script wrote
  // only the first of the two, so on a live system all six demo shops walked a round the
  // register said they were not on, and **no edit to any of them could be saved** -- which is
  // how it was found, by somebody trying to grade one.
  const source = readFileSync(new URL('../scripts/demo-reach.mjs', import.meta.url), 'utf8');

  // The beat has to exist before the shops, because `trade_customers.beat_id` has a foreign
  // key. Ordering is the whole of the fix, so it is the thing pinned.
  const beat = source.indexOf("'DM-B1'");
  const shops = source.indexOf('INSERT INTO trade_customers(');
  assert.ok(beat > 0 && shops > 0, 'the beat or the shops are not where this test can read them');
  assert.ok(beat < shops, 'the shops are inserted before the beat they belong to');
  assert.match(
    source,
    /INSERT INTO trade_customers\(id,tenant_id,code,name,type_id,territory_id,beat_id/,
  );

  // An earlier run's shops already exist, and `ON CONFLICT DO NOTHING` never touches them, so
  // the fix has to reach back. That one update must stay narrow: only ids this script derives,
  // only where the column is empty.
  const repair = /UPDATE trade_customers SET beat_id[\s\S]*?`,/.exec(source)?.[0] ?? '';
  assert.ok(repair, 'nothing repairs the shops an earlier run left without a beat');
  assert.match(repair, /beat_id IS NULL/);
  assert.match(repair, /id = ANY\(\$3::uuid\[\]\)/);

  // And it asks the database whether it kept its promise rather than assuming it did: every
  // insert had succeeded the first time too.
  assert.match(source, /t\.on_beat_plan AND x\.beat_id IS NULL/);
  assert.match(source, /are on the beat plan with no beat/);
  // The check has to run before the work is kept, or it reports a fault it has already saved.
  assert.ok(
    source.indexOf('on the beat plan with no beat') < source.indexOf("db.query('COMMIT')"),
    'the seeder commits before checking what it left behind',
  );
});

test('neither script plants a second copy of the other one\u2019s list', () => {
  // Two scripts plant the same fourteen objectives -- the demo under `DM-OBJ-` codes, a real
  // company under their plain ones. A company that had both ended up with every objective twice
  // in the picker: "Retailer visit" and "Retailer visit", neither wrong and nobody able to tell
  // them apart. Whichever runs first owns the list; the other has to leave it alone, and it has
  // to be both of them, or the reverse order brings the fault straight back.
  for (const script of ['demo-reach.mjs', 'reach-defaults.mjs']) {
    const source = readFileSync(new URL('../scripts/' + script, import.meta.url), 'utf8');
    // The question is asked by CODE, over both sets of fourteen. The first attempt asked the
    // coarser "does any objective exist at all", which looked right and was not: the browser
    // suite makes objectives of its own in the same company before either seeder runs, so one
    // stray row left the company with no list and nothing on screen to explain it.
    assert.match(
      source,
      /code = ANY\(\$2::text\[\]\)/,
      `${script} must ask by code, not by whether any objective exists`,
    );
    assert.doesNotMatch(
      source,
      /SELECT (1|count\(\*\)::int AS n) FROM tour_objectives WHERE tenant_id=\$1 AND deleted_at IS NULL'/,
      `${script} still asks whether ANY objective exists`,
    );
    for (const codes of [
      /DEFAULT_DAY_OBJECTIVES\.map\(\(o\) => 'DM-OBJ-' \+ o\.code\)/,
      /DEFAULT_DAY_OBJECTIVES\.map\(\(o\) => o\.code\)/,
    ])
      assert.match(source, codes, `${script} does not look for both sets of codes`);
    // Asking is not enough; the answer has to stop the loop, and on either set.
    assert.match(
      source,
      /\|\|[^?]*\?\s*\[\]\s*:\s*DEFAULT_DAY_OBJECTIVES\.entries\(\)/,
      `${script} asks whether the list exists and plants its own anyway`,
    );
    // Only live rows count. Counting soft-deleted ones would let a list somebody removed on
    // purpose block the replacement; ignoring the flag would bring the removed rows back.
    assert.match(source, /deleted_at IS NULL AND code = ANY/, `${script} ignores soft deletes`);
  }
});

test('the step that checks the defaults script shows what it said when it fails', () => {
  // This step failed a whole run with nothing printed but "exit 1", because holding the output
  // in a variable to keep it out of a pipeline also kept it off the screen. A green check needs
  // the script's own exit code; a red one needs the script's own words.
  const source = readFileSync(new URL('../scripts/regression.mjs', import.meta.url), 'utf8');
  const step = /'Reach defaults are written once and never overturned'[\s\S]*?\n {2}\]\);/.exec(
    source,
  )[0];
  assert.doesNotMatch(step, /\| grep -q "\w[^"]*";/, 'a bare piped grep hides how the script died');
  assert.match(step, /echo "\$out"; exit 1/, 'a failure must print what the script said');
  assert.match(step, /expected: \$1/, 'and name the sentence it was looking for');
  // The sentence names the demo seeder on purpose: "already there" was also true of the
  // objectives the browser suite leaves behind, and counting those is what made this step wrong.
  assert.match(step, /14 day objectives from the demo seeder were already there/);
});

test('setting up a real company writes its settings down rather than leaving them to a default', () => {
  // An empty reach_settings table is not "no settings": the API falls back to the code's
  // defaults, so the company is served whatever this build happens to say today. The day a
  // default moves, a company that never chose the old one is silently given the new one. This
  // script is what turns today's answers into that company's own.
  const source = readFileSync(new URL('../scripts/reach-defaults.mjs', import.meta.url), 'utf8');
  assert.match(source, /INSERT INTO reach_settings\(tenant_id,/);
  // It writes every column, so no setting is left to drift behind the others.
  assert.match(source, /Object\.keys\(SETTING_DEFAULTS\)/);
  // A row that is already there is somebody's decision on the Setup screen. Only the one number
  // the run was asked for may move, and nothing else is overwritten.
  assert.match(source, /const hadRow = current\.version > 0/);
  assert.match(source, /UPDATE reach_settings SET expense_auto_approve_upto=\$2/);
  assert.doesNotMatch(source, /ON CONFLICT \(tenant_id\) DO UPDATE/);
  assert.doesNotMatch(source, /\bDELETE\b/);
  // Zero is an answer, not a missing value: it turns automatic approval off.
  assert.match(source, /autoApproveUpto < 0/);
  assert.match(source, /--dry-run/);
});
