// A walkable Reach day, for a company that has none yet.
//
// Reach has ten masters that depend on each other, and a rep whose beat is missing one of them
// sees an empty screen with nothing to explain it. Building them by hand is nine screens in a
// fixed order; this is that order, once, as code.
//
// **Everything it writes is prefixed `DM`** — territory `DM-T`, rep `DM-R1`, shops `DM-S1…`, and
// so on — so a company can find every demo row with one filter and remove it when the real data
// arrives. It never writes a row that is not prefixed, except where a row is a link between two
// prefixed rows.
//
// **Repeat-safe.** Every id is derived from the tenant and a fixed key, every insert is
// `ON CONFLICT DO NOTHING`, and nothing is deleted. Running it twice changes nothing and says
// so. There is exactly one statement that updates: it gives a shop the beat an earlier version
// of this script forgot to give it, reaching only ids this script derives itself and only where
// the column is still empty, so it can neither touch a row a person made nor move a shop
// somebody has already placed.
//
// It does **not** create the login or the role: a login is a real person's account and a role is
// a decision about what they may do. Both are made on the screens, and this script is told which
// login to attach.
//
// Run:
//   docker compose run --rm --no-deps seed node scripts/demo-reach.mjs \
//     --company "Nilkamal" --rep-login someone@example.com --town Rohtak
import pg from 'pg';
import { createHash } from 'node:crypto';
import { DEFAULT_DAY_OBJECTIVES } from '../packages/engines/tour-plan.mjs';

const argv = process.argv.slice(2);
const arg = (name, fallback = null) => {
  const at = argv.indexOf('--' + name);
  return at === -1 ? fallback : argv[at + 1];
};
const COMPANY = arg('company');
const REP_LOGIN = arg('rep-login');
const TOWN = arg('town', 'Rohtak');
if (!COMPANY || !REP_LOGIN) {
  console.error(
    'usage: node scripts/demo-reach.mjs --company "<name>" --rep-login <email> [--town <town>]',
  );
  process.exit(2);
}

// A stable id for a key inside one company, so a second run finds the same rows.
const idFor = (tenantId, key) => {
  const hex = createHash('sha1').update(`demo-reach:${tenantId}:${key}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    '4' + hex.slice(13, 16),
    ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16) + hex.slice(17, 20),
    hex.slice(20, 32),
  ].join('-');
};

const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
let written = 0;
const say = (what, count) => {
  if (count) {
    written += count;
    console.log(`  + ${count} ${what}`);
  }
};

try {
  const company = (
    await db.query('SELECT id, name FROM tenants WHERE lower(name)=lower($1)', [COMPANY])
  ).rows[0];
  if (!company) {
    const all = (await db.query('SELECT name FROM tenants ORDER BY name')).rows.map((r) => r.name);
    throw Error(`No company called "${COMPANY}". There is: ${all.join(', ')}`);
  }
  const t = company.id;
  const id = (key) => idFor(t, key);

  // The login this rep will use. It has to exist already, and belong to this company.
  const login = (
    await db.query(
      'SELECT id, email, role_id FROM app_users WHERE tenant_id=$1 AND lower(email)=lower($2)',
      [t, REP_LOGIN],
    )
  ).rows[0];
  if (!login)
    throw Error(
      `No login "${REP_LOGIN}" in ${company.name}. Create the user on the Users screen first, ` +
        'give it the field rep role, and let it finish its first sign-in.',
    );

  // One login belongs to one rep: `field_reps_user_idx` says so. Without this check the rep
  // insert would be swallowed by `ON CONFLICT DO NOTHING` and the failure would surface three
  // statements later as a foreign key error about beat assignments, which says nothing useful.
  const taken = (
    await db.query(
      'SELECT code, name FROM field_reps WHERE tenant_id=$1 AND user_id=$2 AND deleted_at IS NULL',
      [t, login.id],
    )
  ).rows[0];
  if (taken && taken.code !== 'DM-R1')
    throw Error(
      `"${login.email}" is already the login of field rep ${taken.code} (${taken.name}). ` +
        'A login belongs to one rep. Use a different login, or clear it from that rep first.',
    );

  console.log(`Company: ${company.name}`);
  console.log(`Rep login: ${login.email}`);

  await db.query('BEGIN');
  await db.query("SELECT set_config('app.tenant_id', $1, true)", [t]);

  // ---------- The unit and the things on a shelf ----------
  say(
    'unit',
    (
      await db.query(
        `INSERT INTO units(id,tenant_id,code,name,decimals) VALUES($1,$2,'DM-NOS','Numbers',0)
         ON CONFLICT DO NOTHING`,
        [id('unit'), t],
      )
    ).rowCount,
  );
  const ITEMS = [
    ['DM-I1', 'Comfispine 5 Soft 1829x915x127'],
    ['DM-I2', 'Comfispine 5 Soft 1829x1219x127'],
    ['DM-I3', 'Ortho Plus Coir Mat 1981x1829x152'],
    ['DM-I4', 'Polaris Coir Mattress 1981x1829x152'],
    ['DM-I5', 'Atithi Foldable Foam 1829x762x51'],
    ['DM-I6', 'Trendzzz Foam Mattress 1829x915x102'],
  ];
  let n = 0;
  for (const [code, name] of ITEMS)
    n += (
      await db.query(
        `INSERT INTO items(id,tenant_id,code,name,item_type,make_buy,base_unit_id)
         VALUES($1,$2,$3,$4,'FG','MAKE',$5) ON CONFLICT DO NOTHING`,
        [id('item:' + code), t, code, name, id('unit')],
      )
    ).rowCount;
  say('items', n);

  // ---------- Field setup, in the order the screens demand ----------
  say(
    'territory',
    (
      await db.query(
        `INSERT INTO territories(id,tenant_id,code,name) VALUES($1,$2,'DM-T',$3)
         ON CONFLICT DO NOTHING`,
        [id('territory'), t, `${TOWN} (demo)`],
      )
    ).rowCount,
  );
  say(
    'rep grade',
    (
      await db.query(
        `INSERT INTO rep_grades(id,tenant_id,code,name) VALUES($1,$2,'DM-G','Demo grade')
         ON CONFLICT DO NOTHING`,
        [id('grade'), t],
      )
    ).rowCount,
  );

  // Two work types. **`needs_location` is false on both on purpose**: a day that cannot start
  // without a satellite fix is a day that cannot start on an emulator, in a basement, or in a
  // market with a tin roof. A company that wants the fix enforced turns it on itself.
  n = 0;
  for (const [code, name] of [
    ['DM-FIELD', 'Field working'],
    ['DM-OFFICE', 'Office day'],
  ])
    n += (
      await db.query(
        `INSERT INTO work_types(id,tenant_id,code,name,needs_location,counts_present)
         VALUES($1,$2,$3,$4,false,true) ON CONFLICT DO NOTHING`,
        [id('work:' + code), t, code, name],
      )
    ).rowCount;
  say('work types', n);

  n = 0;
  // The comp-off type carries the flag, with no annual quota: every day in it is earned by
  // working a holiday or a weekly off, which is what `earned_from_off_days` means. Only one
  // type a company may hold it, so the demo must not add a second.
  for (const [code, name, quota, earned] of [
    ['DM-CL', 'Casual leave', 12, false],
    ['DM-SL', 'Sick leave', 8, false],
    ['DM-CO', 'Comp-off', 0, true],
  ])
    n += (
      await db.query(
        `INSERT INTO leave_types(id,tenant_id,code,name,annual_quota,earned_from_off_days)
         VALUES($1,$2,$3,$4,$5,$6)
         ON CONFLICT DO NOTHING`,
        [id('leave:' + code), t, code, name, quota, earned],
      )
    ).rowCount;
  say('leave types', n);

  // The handover's fourteen day objectives, read from the one place that holds them, under the
  // DM prefix every demo row carries. A company adds or deactivates its own in Setup; this is
  // what a demo starts with so a plan has something to choose from on its first day.
  //
  // `scripts/reach-defaults.mjs` plants the same fourteen names for a real company under their
  // plain codes, and a company that has had both ended up with every objective twice in the
  // picker -- "Retailer visit" and "Retailer visit", neither of them wrong and nobody able to
  // tell them apart. Whichever ran first is the company's list; the second one leaves it alone.
  //
  // The question is "has the other script already planted this list", asked by ITS fourteen
  // codes. Asking "does any objective exist at all" was wrong and the regression caught it: the
  // browser suite makes objectives of its own in this same company before either seeder runs, so
  // one stray row left a demo company with no list to pick from and nothing on screen to explain
  // it. A company's own hand-made objective must not block the starting list either.
  n = 0;
  const liveCodes = async (codes) =>
    (
      await db.query(
        `SELECT count(*)::int AS n FROM tour_objectives
          WHERE tenant_id=$1 AND deleted_at IS NULL AND code = ANY($2::text[])`,
        [t, codes],
      )
    ).rows[0].n;
  const mineAlready = await liveCodes(DEFAULT_DAY_OBJECTIVES.map((o) => 'DM-OBJ-' + o.code));
  const theirsAlready = await liveCodes(DEFAULT_DAY_OBJECTIVES.map((o) => o.code));
  for (const [i, o] of mineAlready || theirsAlready ? [] : DEFAULT_DAY_OBJECTIVES.entries())
    n += (
      await db.query(
        `INSERT INTO tour_objectives(id,tenant_id,code,name,for_field,for_desk,sort_order)
         VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
        [
          id('objective:DM-OBJ-' + o.code),
          t,
          'DM-OBJ-' + o.code,
          o.name,
          o.forField,
          o.forDesk,
          (i + 1) * 10,
        ],
      )
    ).rowCount;
  say('day objectives', n);
  if (theirsAlready && !mineAlready)
    console.log(
      `  = this company already has its own ${theirsAlready} day objectives, so none were added`,
    );

  say(
    'field rep',
    (
      await db.query(
        `INSERT INTO field_reps(id,tenant_id,code,name,grade_id,territory_id,user_id,hq_town)
         VALUES($1,$2,'DM-R1','Demo Rep',$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
        [id('rep'), t, id('grade'), id('territory'), login.id, TOWN],
      )
    ).rowCount,
  );

  // ---------- The shape of a customer ----------
  say(
    'customer type',
    (
      await db.query(
        `INSERT INTO customer_types(id,tenant_id,code,name,checkin_radius_m,on_beat_plan,
            needs_approval,kyc_before_order,order_route)
         VALUES($1,$2,'DM-RET','Retailer (demo)',500,true,false,false,'NONE')
         ON CONFLICT DO NOTHING`,
        [id('type'), t],
      )
    ).rowCount,
  );

  // Three questions at the door, so a check-out has something to ask.
  //
  // RCH-11: the first of them is the client's "Outcome" chip row from `RepCheckout.html`, and it
  // is here rather than in a migration on purpose. The check-out form is configurable per kind
  // of shop — `visit_form_fields` and `visit_form_rules` are the same matrix the customer form
  // uses — so a fixed set of outcome buttons needs no column, no route and no code: it is a
  // `select` with four options, and the phone draws it as chips because that is what `Choice`
  // does with a select. A company that wants five outcomes changes a master, not a release.
  n = 0;
  for (const [key, label, input, order, options] of [
    [
      'dm_outcome',
      'How did the call go',
      'select',
      1,
      // `choicesOf` splits on a pipe, which is why this is not a comma: an outcome such as
      // "No order, follow up" has a comma in it and would otherwise become two choices.
      'Order booked|No order, follow up|Collection only|Counter closed',
    ],
    ['dm_shelf_share', 'Shelf share %', 'number', 2, ''],
    ['dm_stock_out', 'Stock out today', 'text', 3, ''],
  ]) {
    n += (
      await db.query(
        `INSERT INTO visit_form_fields(id,tenant_id,field_key,name,input,section,display_order,options)
         VALUES($1,$2,$3,$4,$5,'At the counter',$6,$7) ON CONFLICT DO NOTHING`,
        [id('vfield:' + key), t, key, label, input, order, options],
      )
    ).rowCount;
    n += (
      await db.query(
        `INSERT INTO visit_form_rules(id,tenant_id,type_id,field_id,requirement)
         VALUES($1,$2,$3,$4,'R') ON CONFLICT DO NOTHING`,
        [id('vrule:' + key), t, id('type'), id('vfield:' + key)],
      )
    ).rowCount;
  }
  say('check-out questions', n);

  // ---------- The shops, and the round they sit on ----------
  // The round comes first, because a shop on the beat plan carries the beat it belongs to and
  // `trade_customers.beat_id` has a foreign key. Built the other way round the shops were
  // inserted with no beat at all: the round still walked, because that is `beat_outlets`, but
  // the register said "not on a beat" and -- worse -- the customer screen refused to save any
  // edit to them, because the type is on the beat plan and the form had nothing to offer.
  // Two records of one fact, disagreeing.
  say(
    'beat',
    (
      await db.query(
        `INSERT INTO beats(id,tenant_id,code,name,territory_id,run_days)
         VALUES($1,$2,'DM-B1',$3,$4,'MON,TUE,WED,THU,FRI,SAT,SUN') ON CONFLICT DO NOTHING`,
        [id('beat'), t, `${TOWN} round (demo)`, id('territory')],
      )
    ).rowCount,
  );

  // RCH-11 added the number, because the outlet screen's Call button only appears for a shop
  // that has one and the demo therefore could not show it at all.
  //
  // **These cannot be dialled, and that is the point.** Demo data is loaded onto live systems;
  // a rep tapping Call on a plausible-looking number would ring a real stranger. An Indian
  // mobile number begins with 6, 7, 8 or 9, so a subscriber number of zeroes is not a number
  // anybody can be allocated and the call fails instead of connecting.
  const SHOPS = [
    ['DM-S1', 'Sharma Store', 28.8955, 76.6066, '+91 00000 00001'],
    ['DM-S2', 'Verma Kirana', 28.8962, 76.6081, '+91 00000 00002'],
    ['DM-S3', 'Gupta Traders', 28.8971, 76.6049, '+91 00000 00003'],
    ['DM-S4', 'Singh Provision', 28.8948, 76.6094, '+91 00000 00004'],
    ['DM-S5', 'Mittal Mart', 28.8939, 76.6058, '+91 00000 00005'],
    ['DM-S6', 'Bansal Home Needs', 28.8984, 76.6072, '+91 00000 00006'],
  ];
  n = 0;
  for (const [code, name, lat, lon, phone] of SHOPS)
    n += (
      await db.query(
        // `geo_tagged_at` is not decoration: the table insists that a shop with coordinates
        // knows when they were put there, so a location can never look fresher than it is.
        `INSERT INTO trade_customers(id,tenant_id,code,name,type_id,territory_id,beat_id,town,phone,
            latitude,longitude,geo_source,geo_tagged_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'PIN',now()) ON CONFLICT DO NOTHING`,
        [
          id('shop:' + code),
          t,
          code,
          name,
          id('type'),
          id('territory'),
          id('beat'),
          TOWN,
          phone,
          lat,
          lon,
        ],
      )
    ).rowCount;
  say('shops', n);

  n = 0;
  let order = 0;
  for (const [code] of SHOPS) {
    order += 1;
    n += (
      await db.query(
        // Not `ON CONFLICT`: this table's unique constraint is deferrable, which Postgres will
        // not accept as a conflict arbiter. The guard has to be a `WHERE NOT EXISTS` instead.
        `INSERT INTO beat_outlets(tenant_id,beat_id,customer_id,sequence)
         SELECT $1,$2,$3,$4
          WHERE NOT EXISTS (SELECT 1 FROM beat_outlets o
                             WHERE o.beat_id=$2 AND o.customer_id=$3)`,
        [t, id('beat'), id('shop:' + code), order],
      )
    ).rowCount;
  }
  say('shops on the round', n);

  // Shops this seeder planted before it knew to give them their beat. `ON CONFLICT DO NOTHING`
  // never touches a row that already exists, so an earlier run's shops would stay unsaveable
  // for ever. This is the one statement in the script that updates, and it is held to the
  // narrowest thing that fixes the fault: only ids this seeder derives itself, only where the
  // column is still empty, and only to the beat it just made. It cannot reach a row a person
  // created, and it cannot move a shop somebody has already put on a different beat.
  say(
    'shops given the beat they were missing',
    (
      await db.query(
        `UPDATE trade_customers SET beat_id=$2, updated_at=now()
          WHERE tenant_id=$1 AND beat_id IS NULL AND deleted_at IS NULL
            AND id = ANY($3::uuid[])`,
        [t, id('beat'), SHOPS.map(([code]) => id('shop:' + code))],
      )
    ).rowCount,
  );

  say(
    'beat assignment',
    (
      await db.query(
        `INSERT INTO beat_assignments(id,tenant_id,beat_id,rep_id,from_date)
         VALUES($1,$2,$3,$4,date_trunc('month', current_date)::date) ON CONFLICT DO NOTHING`,
        [id('assignment'), t, id('beat'), id('rep')],
      )
    ).rowCount,
  );

  // ---------- What a shop is sold, which is also the shelf sheet ----------
  n = 0;
  let rate = 2000;
  for (const [code] of ITEMS) {
    rate += 350;
    n += (
      await db.query(
        `INSERT INTO price_list_items(id,tenant_id,type_id,item_id,rate,gst_pct,from_date)
         VALUES($1,$2,$3,$4,$5,18.00,DATE '2020-01-01') ON CONFLICT DO NOTHING`,
        [id('price:' + code), t, id('type'), id('item:' + code), rate],
      )
    ).rowCount;
  }
  say('price list rows', n);

  // ---------- One document to collect ----------
  say(
    'KYC type',
    (
      await db.query(
        `INSERT INTO kyc_types(id,tenant_id,code,name,number_check)
         VALUES($1,$2,'DM-GST','GST certificate','gstin') ON CONFLICT DO NOTHING`,
        [id('kyctype'), t],
      )
    ).rowCount,
  );
  say(
    'KYC rule',
    (
      await db.query(
        `INSERT INTO kyc_rules(id,tenant_id,type_id,kyc_type_id,requirement)
         VALUES($1,$2,$3,$4,'O') ON CONFLICT DO NOTHING`,
        [id('kycrule'), t, id('type'), id('kyctype')],
      )
    ).rowCount,
  );

  // ---------- The round, approved, this month and next ----------
  //
  // Approved, because a plan that is still a draft puts nothing on a phone.
  //
  // **Next month as well, deliberately.** Run on the 30th, a this-month-only plan gives the rep
  // exactly one day and the demo is dead by morning. This was found by running it on the 30th.
  let plans = 0;
  let days = 0;
  for (const [key, monthSql] of [
    ['plan', "date_trunc('month', current_date)"],
    ['plan:next', "date_trunc('month', current_date) + interval '1 month'"],
  ]) {
    plans += (
      await db.query(
        `INSERT INTO tour_plans(id,tenant_id,rep_id,plan_month,status,note,submitted_at,
            submitted_by,decided_at,decided_by,decision_reason)
         VALUES($1,$2,$3,(${monthSql})::date,'APPROVED','Demo round',now(),$4,now(),$4,'')
         ON CONFLICT DO NOTHING`,
        [id(key), t, id('rep'), login.id],
      )
    ).rowCount;
    // From today for this month, from the 1st for next month — a plan never holds a day that
    // has already gone.
    days += (
      await db.query(
        `INSERT INTO tour_plan_days(tenant_id,plan_id,work_date,beat_id,town,outlet_count,
            objective,source)
         SELECT $1,$2,d::date,$3,$4,$5,'Demo round','MANUAL'
           FROM generate_series(
                greatest((${monthSql})::date, current_date),
                ((${monthSql}) + interval '1 month - 1 day')::date,
                interval '1 day') AS d
          WHERE NOT EXISTS (SELECT 1 FROM tour_plan_days x
                             WHERE x.plan_id=$2 AND x.work_date=d::date)`,
        [t, id(key), id('beat'), TOWN, SHOPS.length],
      )
    ).rowCount;
  }
  say('tour plans', plans);
  say('planned days', days);

  // ---------- What it promised to leave behind ----------
  //
  // The script's whole claim is "a walkable day". A shop whose type is on the beat plan but
  // which carries no beat is not walkable and, worse, cannot be edited at all: the customer
  // screen refuses to save one, so a person who opens it to grade or correct a shop meets a
  // wall. That is exactly what the first version of this script left on a live system, and
  // nothing noticed, because every insert had succeeded. So it is asked, not assumed, and a
  // failure rolls the whole run back rather than reporting rows written.
  const stranded = (
    await db.query(
      `SELECT x.code FROM trade_customers x JOIN customer_types t ON t.id=x.type_id
        WHERE x.tenant_id=$1 AND x.deleted_at IS NULL AND t.on_beat_plan AND x.beat_id IS NULL
        ORDER BY x.code`,
      [t],
    )
  ).rows.map((r) => r.code);
  if (stranded.length)
    throw Error(
      `${stranded.length} customer(s) are on the beat plan with no beat: ${stranded.join(', ')}. ` +
        'The customer screen cannot save an edit to any of them, so this is not a walkable day.',
    );

  await db.query('COMMIT');

  if (written === 0) console.log('\nEverything was already present. Nothing was written.');
  else console.log(`\n${written} rows written.`);
  console.log(
    '\nThe demo rows all start with DM. To find them later:\n' +
      "  SELECT code FROM trade_customers WHERE code LIKE 'DM-%';",
  );
  console.log(
    '\nStill to do on the screens: give that login the field rep role, and check that the\n' +
      'rep can see today in Reach → Tour plan → Plans.',
  );
} catch (error) {
  await db.query('ROLLBACK').catch(() => {});
  console.error('\n' + error.message);
  process.exitCode = 1;
} finally {
  await db.end();
}
