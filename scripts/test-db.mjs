import { createHash, randomUUID } from 'node:crypto';
import { permissions } from '../packages/schema/permissions.mjs';
import pg from 'pg';
import assert from 'node:assert/strict';
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
const tenant = '10000000-0000-4000-8000-000000000001',
  other = '10000000-0000-4000-8000-000000000099';
try {
  const counts = await db.query(
    'SELECT (SELECT count(*) FROM app_users)::int users,(SELECT count(*) FROM roles)::int roles,(SELECT count(*) FROM permissions)::int permissions',
  );
  assert.ok(counts.rows[0].users >= 1);
  assert.ok(counts.rows[0].roles >= 1);
  assert.equal(counts.rows[0].permissions, permissions.length);
  console.log('PASS seed: admin/roles preserved, current permission catalog');
  await db.query('BEGIN');
  // Temporary MFA exemption: time-limited, ends automatically, invisible to the runtime role.
  const adminSubject = (await db.query('SELECT identity_id FROM platform_admins LIMIT 1')).rows[0]
    ?.identity_id;
  if (adminSubject) {
    const requires = async () =>
      (await db.query('SELECT identity_requires_mfa($1) AS r', [adminSubject])).rows[0].r;
    assert.equal(await requires(), true);
    await db.query(
      "INSERT INTO mfa_exemptions(identity_id,email,reason,expires_at) VALUES($1,'admin@test','regression',now()+interval '30 days')",
      [adminSubject],
    );
    assert.equal(await requires(), false);
    assert.ok((await db.query('SELECT mfa_exemption_until($1) AS u', [adminSubject])).rows[0].u);
    await db.query(
      "UPDATE mfa_exemptions SET created_at=now()-interval '40 days',expires_at=now()-interval '1 minute' WHERE identity_id=$1",
      [adminSubject],
    );
    assert.equal(await requires(), true, 'an expired exemption requires MFA again');
    await db.query('SAVEPOINT exemption');
    await assert.rejects(
      () =>
        db.query(
          "UPDATE mfa_exemptions SET created_at=now(),expires_at=now()+interval '61 days' WHERE identity_id=$1",
          [adminSubject],
        ),
      (e) => e.code === '23514',
      'exemptions longer than 60 days',
    );
    await db.query('ROLLBACK TO SAVEPOINT exemption');
    await db.query('SET LOCAL ROLE rare_app');
    await db.query('SAVEPOINT exemption');
    await assert.rejects(
      () => db.query('SELECT * FROM mfa_exemptions'),
      (e) => e.code === '42501',
      'runtime cannot read exemptions',
    );
    await db.query('ROLLBACK TO SAVEPOINT exemption');
    await db.query('RESET ROLE');
    await db.query('DELETE FROM mfa_exemptions WHERE identity_id=$1', [adminSubject]);
    console.log(
      'PASS MFA exemption: time-limited (max 60 days), ends automatically, not readable by the runtime',
    );
  }
  await db.query('INSERT INTO tenants(id,name) VALUES($1,$2)', [other, 'Isolation fixture']);
  await db.query(
    "INSERT INTO audit_log(tenant_id,action,entity_type) VALUES($1,'hidden.event','test')",
    [other],
  );
  await db.query(
    "INSERT INTO audit_log(tenant_id,action,entity_type) SELECT $1,'load.fixture','test' FROM generate_series(1,100000)",
    [tenant],
  );
  await db.query('ANALYZE audit_log');
  await db.query('SET LOCAL ROLE rare_app');
  assert.equal((await db.query('SELECT * FROM tenants')).rowCount, 0);
  await db.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
  assert.equal((await db.query('SELECT * FROM tenants')).rowCount, 1);
  assert.equal((await db.query('SELECT * FROM tenants WHERE id=$1', [other])).rowCount, 0);
  assert.equal((await db.query("SELECT * FROM audit_log WHERE action='hidden.event'")).rowCount, 0);
  await db.query('SAVEPOINT denied');
  await assert.rejects(
    () =>
      db.query("INSERT INTO audit_log(tenant_id,action,entity_type) VALUES($1,'bad','test')", [
        other,
      ]),
    (e) => e.code === '42501',
  );
  await db.query('ROLLBACK TO SAVEPOINT denied');
  await db.query('SAVEPOINT deniedrole');
  await assert.rejects(
    () => db.query('DELETE FROM permissions'),
    (e) => e.code === '42501',
  );
  await db.query('ROLLBACK TO SAVEPOINT deniedrole');
  // RCH-11. A skipped shop is a record of what a rep said, superseded by a later record and
  // never rewritten — the same rule as a visit. The grant in migration 038 is SELECT and INSERT
  // only, and this is that grant being what it claims to be rather than what it says.
  for (const [label, query] of [
    ['update', "UPDATE visit_skips SET reason='OTHER'"],
    ['delete', 'DELETE FROM visit_skips'],
  ]) {
    await db.query('SAVEPOINT skipimmutable');
    await assert.rejects(
      () => db.query(query),
      (e) => e.code === '42501',
      `the application can ${label} a recorded skip`,
    );
    await db.query('ROLLBACK TO SAVEPOINT skipimmutable');
  }
  // Removing a user removes the login behind it, but one login can serve several companies and
  // row-level security hides the others. Only this function looks across them, and all it gives
  // back is a count.
  await db.query('RESET ROLE');
  const sharedLogin = 'shared-login-' + randomUUID();
  const otherRole = randomUUID(),
    otherUser = randomUUID(),
    ownUser = randomUUID();
  const ownRole = (await db.query('SELECT id FROM roles WHERE tenant_id=$1 LIMIT 1', [tenant]))
    .rows[0].id;
  await db.query('INSERT INTO roles(id,tenant_id,name) VALUES($1,$2,$3)', [
    otherRole,
    other,
    'Isolation role',
  ]);
  for (const [user, company, role, email] of [
    [otherUser, other, otherRole, 'shared@isolation.test'],
    [ownUser, tenant, ownRole, 'shared@isolation.test'],
  ])
    await db.query(
      'INSERT INTO app_users(id,tenant_id,identity_id,email,name,role_id) VALUES($1,$2,$3,$4,$5,$6)',
      [user, company, sharedLogin, email, 'Shared login', role],
    );
  await db.query('SET LOCAL ROLE rare_app');
  assert.equal(
    (await db.query('SELECT * FROM app_users WHERE identity_id=$1', [sharedLogin])).rowCount,
    1,
    'the other company stays hidden',
  );
  const companiesUsing = async () =>
    (await db.query('SELECT identity_company_count($1) AS n', [sharedLogin])).rows[0].n;
  assert.equal(await companiesUsing(), 2, 'but both companies are counted, so the login stays');
  await db.query('DELETE FROM app_users WHERE id=$1', [ownUser]);
  assert.equal(await companiesUsing(), 1, 'the last company holding it can take the login too');
  console.log(
    'PASS user removal: a login shared with another company is counted across companies, not exposed',
  );
  // AV-0: availability foundation tables keep company isolation and narrow runtime privileges.
  await db.query('RESET ROLE');
  await db.query("SELECT set_config('app.tenant_id','',true)");
  const batch = '20000000-0000-4000-8000-0000000000a1';
  await db.query(
    "INSERT INTO units(id,tenant_id,code,name,decimals) VALUES(gen_random_uuid(),$1,'ISO','Hidden unit',0)",
    [other],
  );
  await db.query(
    'INSERT INTO outbox_events(tenant_id,kind,payload) VALUES($1,\'import.validate\',\'{"secret":"payload"}\')',
    [other],
  );
  await db.query('SET LOCAL ROLE rare_app');
  await db.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
  assert.equal((await db.query("SELECT * FROM units WHERE code='ISO'")).rowCount, 0);
  await db.query(
    "INSERT INTO units(id,tenant_id,code,name,decimals) VALUES(gen_random_uuid(),$1,'ISO','Same code other company',0)",
    [tenant],
  );
  await db.query('SAVEPOINT dupunit');
  await assert.rejects(
    () =>
      db.query(
        "INSERT INTO units(id,tenant_id,code,name,decimals) VALUES(gen_random_uuid(),$1,'ISO','Duplicate',0)",
        [tenant],
      ),
    (e) => e.code === '23505',
  );
  await db.query('ROLLBACK TO SAVEPOINT dupunit');
  const numbers = [];
  for (let i = 0; i < 3; i++)
    numbers.push(Number((await db.query("SELECT next_number('db_test') AS n")).rows[0].n));
  assert.deepEqual(numbers, [1, 2, 3]);
  const sha = 'a'.repeat(64);
  await db.query(
    "INSERT INTO import_batches(id,tenant_id,batch_no,kind,file_name,file_sha256,status,total_rows) VALUES($1,$2,1000001,'units','t.csv',$3,'committed',1)",
    [batch, tenant, sha],
  );
  await db.query(
    'INSERT INTO import_rows(tenant_id,batch_id,line_no,data) VALUES($1,$2,2,\'{"code":"X"}\')',
    [tenant, batch],
  );
  await db.query('SAVEPOINT samefile');
  await assert.rejects(
    () =>
      db.query(
        "INSERT INTO import_batches(id,tenant_id,batch_no,kind,file_name,file_sha256,status,total_rows) VALUES(gen_random_uuid(),$1,1000002,'units','t.csv',$2,'committed',1)",
        [tenant, sha],
      ),
    (e) => e.code === '23505',
  );
  await db.query('ROLLBACK TO SAVEPOINT samefile');
  for (const [name, sql] of [
    ['delete staged rows', 'DELETE FROM import_rows'],
    ['rewrite staged source data', "UPDATE import_rows SET data='{}'"],
    ['delete batches', 'DELETE FROM import_batches'],
  ]) {
    await db.query('SAVEPOINT denied_' + name.replaceAll(' ', '_'));
    await assert.rejects(
      () => db.query(sql),
      (e) => e.code === '42501',
      name,
    );
    await db.query('ROLLBACK TO SAVEPOINT denied_' + name.replaceAll(' ', '_'));
  }
  // AV-1: item masters keep company-scoped references and uniqueness rules in the database itself.
  const isoUnit = (
    await db.query("SELECT id FROM units WHERE code='ISO' AND tenant_id=$1", [tenant])
  ).rows[0].id;
  const denied = async (label, code, sql, params = []) => {
    await db.query('SAVEPOINT av1');
    await assert.rejects(
      () => db.query(sql, params),
      (e) => e.code === code,
      label,
    );
    await db.query('ROLLBACK TO SAVEPOINT av1');
  };
  const hiddenUnit = '20000000-0000-4000-8000-0000000000b9';
  await db.query('RESET ROLE');
  await db.query("SELECT set_config('app.tenant_id','',true)");
  await db.query("INSERT INTO units(id,tenant_id,code,name) VALUES($1,$2,'HID','Hidden')", [
    hiddenUnit,
    other,
  ]);
  await db.query('SET LOCAL ROLE rare_app');
  await db.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
  await denied(
    'item cannot use another company unit',
    '23503',
    "INSERT INTO items(id,tenant_id,code,name,item_type,make_buy,base_unit_id) VALUES(gen_random_uuid(),$1,'X1','x','RM','BUY',$2)",
    [tenant, hiddenUnit],
  );
  const itemId = '20000000-0000-4000-8000-0000000000b1';
  await db.query(
    "INSERT INTO items(id,tenant_id,code,name,item_type,make_buy,base_unit_id) VALUES($1,$2,'DBRM','Raw','RM','BUY',$3)",
    [itemId, tenant, isoUnit],
  );
  const suppliers = [
    '20000000-0000-4000-8000-0000000000b2',
    '20000000-0000-4000-8000-0000000000b3',
  ];
  for (const [n, id] of suppliers.entries())
    await db.query(
      'INSERT INTO suppliers(id,tenant_id,code,name,lead_time_days) VALUES($1,$2,$3,$4,7)',
      [id, tenant, 'DBS' + n, 'Supplier ' + n],
    );
  await db.query(
    'INSERT INTO item_suppliers(id,tenant_id,item_id,supplier_id,purchase_unit_id,preferred) VALUES(gen_random_uuid(),$1,$2,$3,$4,true)',
    [tenant, itemId, suppliers[0], isoUnit],
  );
  await denied(
    'second preferred supplier for one item',
    '23505',
    'INSERT INTO item_suppliers(id,tenant_id,item_id,supplier_id,purchase_unit_id,preferred) VALUES(gen_random_uuid(),$1,$2,$3,$4,true)',
    [tenant, itemId, suppliers[1], isoUnit],
  );
  const box = '20000000-0000-4000-8000-0000000000b4';
  await db.query("INSERT INTO units(id,tenant_id,code,name) VALUES($1,$2,'DBBOX','Box')", [
    box,
    tenant,
  ]);
  await db.query(
    'INSERT INTO unit_conversions(id,tenant_id,from_unit_id,to_unit_id,factor) VALUES(gen_random_uuid(),$1,$2,$3,12)',
    [tenant, box, isoUnit],
  );
  await denied(
    'duplicate company-wide conversion',
    '23505',
    'INSERT INTO unit_conversions(id,tenant_id,from_unit_id,to_unit_id,factor) VALUES(gen_random_uuid(),$1,$2,$3,10)',
    [tenant, box, isoUnit],
  );
  await denied(
    'conversion to the same unit',
    '23514',
    'INSERT INTO unit_conversions(id,tenant_id,from_unit_id,to_unit_id,factor) VALUES(gen_random_uuid(),$1,$2,$2,1)',
    [tenant, box],
  );
  for (const table of ['items', 'suppliers', 'customers', 'item_suppliers', 'unit_conversions'])
    await denied('delete ' + table, '42501', `DELETE FROM ${table}`);
  assert.equal((await db.query("SELECT * FROM units WHERE code='HID'")).rowCount, 0);
  console.log(
    'PASS item masters: company-scoped references, one preferred source, unique conversions, no hard deletes',
  );
  // AV-2: plant model keeps plant/company references, one default calendar and unique line keys.
  const site = '20000000-0000-4000-8000-0000000000c1';
  const hiddenSite = '20000000-0000-4000-8000-0000000000c9';
  await db.query('RESET ROLE');
  await db.query("SELECT set_config('app.tenant_id','',true)");
  await db.query("INSERT INTO sites(id,tenant_id,code,name) VALUES($1,$2,'DBP1','Plant')", [
    site,
    tenant,
  ]);
  await db.query("INSERT INTO sites(id,tenant_id,code,name) VALUES($1,$2,'DBPX','Hidden')", [
    hiddenSite,
    other,
  ]);
  await db.query('SET LOCAL ROLE rare_app');
  await db.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
  await denied(
    'calendar in another company plant',
    '23503',
    "INSERT INTO calendars(id,tenant_id,site_id,code,name,working_days) VALUES(gen_random_uuid(),$1,$2,'X','x','1111100')",
    [tenant, hiddenSite],
  );
  await denied(
    'calendar without working days',
    '23514',
    "INSERT INTO calendars(id,tenant_id,site_id,code,name,working_days) VALUES(gen_random_uuid(),$1,$2,'X','x','0000000')",
    [tenant, site],
  );
  const calendar = '20000000-0000-4000-8000-0000000000c2';
  await db.query(
    "INSERT INTO calendars(id,tenant_id,site_id,code,name,working_days,is_default) VALUES($1,$2,$3,'GEN','General','1111110',true)",
    [calendar, tenant, site],
  );
  await denied(
    'second default calendar in one plant',
    '23505',
    "INSERT INTO calendars(id,tenant_id,site_id,code,name,working_days,is_default) VALUES(gen_random_uuid(),$1,$2,'NIGHT','Night','1111110',true)",
    [tenant, site],
  );
  await db.query(
    "INSERT INTO calendar_shifts(id,tenant_id,calendar_id,sequence,name,start_time,end_time) VALUES(gen_random_uuid(),$1,$2,1,'Day','08:00','16:00')",
    [tenant, calendar],
  );
  await denied(
    'duplicate holiday date',
    '23505',
    "INSERT INTO calendar_holidays(id,tenant_id,calendar_id,holiday_date,name) VALUES(gen_random_uuid(),$1,$2,'2026-10-02','A'),(gen_random_uuid(),$1,$2,'2026-10-02','B')",
    [tenant, calendar],
  );
  const resource = '20000000-0000-4000-8000-0000000000c3';
  await db.query(
    "INSERT INTO resources(id,tenant_id,site_id,code,name,resource_type,machine_count,calendar_id) VALUES($1,$2,$3,'CNC','CNC','MACHINE',2,$4)",
    [resource, tenant, site, calendar],
  );
  for (const [label, machines, efficiency] of [
    ['zero machines', 0, 100],
    ['efficiency above 100', 1, 101],
  ])
    await denied(
      label,
      '23514',
      "INSERT INTO resources(id,tenant_id,site_id,code,name,resource_type,machine_count,efficiency_pct) VALUES(gen_random_uuid(),$1,$2,'R2','x','MACHINE',$3,$4)",
      [tenant, site, machines, efficiency],
    );
  const fg = '20000000-0000-4000-8000-0000000000c4';
  await db.query(
    "INSERT INTO items(id,tenant_id,code,name,item_type,make_buy,base_unit_id) VALUES($1,$2,'DBFG','Finished','FG','MAKE',$3)",
    [fg, tenant, isoUnit],
  );
  const bom = '20000000-0000-4000-8000-0000000000c5';
  await denied(
    'BOM ending before it starts',
    '23514',
    "INSERT INTO boms(id,tenant_id,item_id,revision,effective_from,effective_to) VALUES(gen_random_uuid(),$1,$2,'V0','2026-10-01','2026-09-01')",
    [tenant, fg],
  );
  await db.query(
    "INSERT INTO boms(id,tenant_id,item_id,revision,effective_from) VALUES($1,$2,$3,'V1','2026-10-01')",
    [bom, tenant, fg],
  );
  await denied(
    'duplicate BOM revision (case-insensitive)',
    '23505',
    "INSERT INTO boms(id,tenant_id,item_id,revision,effective_from) VALUES(gen_random_uuid(),$1,$2,'v1','2027-01-01')",
    [tenant, fg],
  );
  await db.query(
    'INSERT INTO bom_lines(id,tenant_id,bom_id,line_no,component_item_id,quantity,unit_id) VALUES(gen_random_uuid(),$1,$2,1,$3,2,$4)',
    [tenant, bom, itemId, isoUnit],
  );
  // A component may repeat on another line (SAP BOMs do); the line number may not.
  await denied(
    'same line number twice in one BOM',
    '23505',
    'INSERT INTO bom_lines(id,tenant_id,bom_id,line_no,component_item_id,quantity,unit_id) VALUES(gen_random_uuid(),$1,$2,1,$3,1,$4)',
    [tenant, bom, itemId, isoUnit],
  );
  await denied(
    '100% scrap',
    '23514',
    'INSERT INTO bom_lines(id,tenant_id,bom_id,line_no,component_item_id,quantity,unit_id,scrap_pct) VALUES(gen_random_uuid(),$1,$2,3,$3,1,$4,100)',
    [tenant, bom, fg, isoUnit],
  );
  const routing = '20000000-0000-4000-8000-0000000000c6';
  await db.query(
    "INSERT INTO routings(id,tenant_id,site_id,item_id,revision,effective_from) VALUES($1,$2,$3,$4,'V1','2026-10-01')",
    [routing, tenant, site, fg],
  );
  await db.query(
    "INSERT INTO routing_operations(id,tenant_id,routing_id,sequence,operation_code,resource_id,run_minutes_per_unit) VALUES(gen_random_uuid(),$1,$2,10,'CUT',$3,1.5)",
    [tenant, routing, resource],
  );
  await denied(
    'duplicate operation sequence',
    '23505',
    "INSERT INTO routing_operations(id,tenant_id,routing_id,sequence,operation_code,resource_id,run_minutes_per_unit) VALUES(gen_random_uuid(),$1,$2,10,'DRILL',$3,1)",
    [tenant, routing, resource],
  );
  await denied(
    'duplicate operation code (case-insensitive)',
    '23505',
    "INSERT INTO routing_operations(id,tenant_id,routing_id,sequence,operation_code,resource_id,run_minutes_per_unit) VALUES(gen_random_uuid(),$1,$2,20,'cut',$3,1)",
    [tenant, routing, resource],
  );
  await denied(
    'zero run time',
    '23514',
    "INSERT INTO routing_operations(id,tenant_id,routing_id,sequence,operation_code,resource_id,run_minutes_per_unit) VALUES(gen_random_uuid(),$1,$2,30,'PACK',$3,0)",
    [tenant, routing, resource],
  );
  for (const table of ['calendars', 'resources', 'boms', 'routings'])
    await denied('delete ' + table, '42501', `DELETE FROM ${table}`);
  // Line tables may be replaced as a set by their header save.
  await db.query('SAVEPOINT av2lines');
  await db.query('DELETE FROM routing_operations WHERE routing_id=$1', [routing]);
  await db.query('ROLLBACK TO SAVEPOINT av2lines');
  assert.equal((await db.query('SELECT * FROM sites WHERE id=$1', [hiddenSite])).rowCount, 0);
  console.log(
    'PASS plant model: plant/company references, one default calendar, unique BOM line numbers and operations, CHECK limits, no header deletes',
  );
  // AV-3: the stock ledger is append-only, balances follow it and never go negative.
  const store = '20000000-0000-4000-8000-0000000000d1';
  const otherStore = '20000000-0000-4000-8000-0000000000d2';
  await db.query(
    "INSERT INTO stock_locations(id,tenant_id,site_id,code,name,location_type) VALUES($1,$2,$3,'DBSTORE','Store','STORES')",
    [store, tenant, site],
  );
  const movement = (no, type, quantity, extra = {}) =>
    db.query(
      'INSERT INTO stock_movements(id,tenant_id,movement_no,site_id,location_id,item_id,movement_type,quantity,entered_quantity,entered_unit_id,movement_date,reason,external_ref,reverses_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,abs($8::numeric),$9,current_date,$10,$11,$12)',
      [
        extra.id ?? randomUUID(),
        tenant,
        no,
        extra.site ?? site,
        extra.location ?? store,
        itemId,
        type,
        quantity,
        isoUnit,
        extra.reason ?? '',
        extra.ref ?? null,
        extra.reverses ?? null,
      ],
    );
  const opening = '20000000-0000-4000-8000-0000000000d3';
  await movement(9001, 'OPENING', 100, { id: opening, ref: 'DB-OPEN-1' });
  const issue = '20000000-0000-4000-8000-0000000000d5';
  await movement(9002, 'ISSUE', -40, { id: issue });
  await db.query('SAVEPOINT av3');
  await assert.rejects(
    () => movement(9003, 'ISSUE', -61),
    (e) => e.code === '23514' && e.constraint === 'stock_not_negative',
    'issue below zero',
  );
  await db.query('ROLLBACK TO SAVEPOINT av3');
  for (const [label, run] of [
    ['issue with a positive quantity', () => movement(9004, 'ISSUE', 5)],
    ['adjustment without a reason', () => movement(9005, 'ADJUSTMENT', 5)],
    ['reversal without the original', () => movement(9006, 'REVERSAL', -5, { reason: 'x' })],
    ['movement number reused', () => movement(9001, 'RECEIPT', 5)],
    [
      'external reference reused in another case',
      () => movement(9007, 'RECEIPT', 5, { ref: 'db-open-1' }),
    ],
    ['location from another plant', () => movement(9008, 'RECEIPT', 5, { site: hiddenSite })],
  ]) {
    await db.query('SAVEPOINT av3');
    await assert.rejects(run, (e) => ['23514', '23505', '23503'].includes(e.code), label);
    await db.query('ROLLBACK TO SAVEPOINT av3');
  }
  await movement(9009, 'REVERSAL', 40, { reverses: issue, reason: 'Issued by mistake' });
  await db.query('SAVEPOINT av3');
  await assert.rejects(
    () => movement(9010, 'REVERSAL', 40, { reverses: issue, reason: 'Twice' }),
    (e) => e.code === '23505',
    'second reversal of one movement',
  );
  await db.query('ROLLBACK TO SAVEPOINT av3');
  const ledger = (
    await db.query(
      'SELECT b.quantity, (SELECT sum(m.quantity) FROM stock_movements m WHERE m.location_id=b.location_id AND m.item_id=b.item_id) AS ledger FROM stock_balances b WHERE b.location_id=$1',
      [store],
    )
  ).rows[0];
  assert.equal(Number(ledger.quantity), Number(ledger.ledger));
  for (const [label, sql] of [
    ['edit a posted movement', 'UPDATE stock_movements SET quantity=1'],
    ['delete a posted movement', 'DELETE FROM stock_movements'],
    ['write balances directly', 'UPDATE stock_balances SET quantity=1000'],
    [
      'insert balances directly',
      `INSERT INTO stock_balances(tenant_id,site_id,location_id,item_id,quantity,last_movement_no) VALUES('${tenant}','${site}','${store}','${fg}',5,1)`,
    ],
    ['delete orders', 'DELETE FROM sales_orders'],
    ['delete order lines', 'DELETE FROM sales_order_lines'],
    ['delete purchase orders', 'DELETE FROM purchase_orders'],
    ['delete demand history', 'DELETE FROM demand_history'],
    ['delete stock locations', 'DELETE FROM stock_locations'],
  ])
    await denied(label, '42501', sql);
  const customer = '20000000-0000-4000-8000-0000000000d4';
  await db.query(
    "INSERT INTO customers(id,tenant_id,code,name,customer_type) VALUES($1,$2,'DBC','Customer','OEM')",
    [customer, tenant],
  );
  await db.query(
    "INSERT INTO sales_orders(id,tenant_id,site_id,order_no,customer_id,order_date,promise_date) VALUES(gen_random_uuid(),$1,$2,'DB-SO-1',$3,'2026-09-01','2026-09-10')",
    [tenant, site, customer],
  );
  await denied(
    'duplicate order number in another case',
    '23505',
    "INSERT INTO sales_orders(id,tenant_id,site_id,order_no,customer_id,order_date,promise_date) VALUES(gen_random_uuid(),$1,$2,'db-so-1',$3,'2026-09-01','2026-09-10')",
    [tenant, site, customer],
  );
  await denied(
    'promise before order date',
    '23514',
    "INSERT INTO sales_orders(id,tenant_id,site_id,order_no,customer_id,order_date,promise_date) VALUES(gen_random_uuid(),$1,$2,'DB-SO-2',$3,'2026-09-10','2026-09-01')",
    [tenant, site, customer],
  );
  await db.query('RESET ROLE');
  await db.query("SELECT set_config('app.tenant_id','',true)");
  await db.query(
    "INSERT INTO stock_locations(id,tenant_id,site_id,code,name,location_type) VALUES($1,$2,$3,'HIDDEN','Hidden','STORES')",
    [otherStore, other, hiddenSite],
  );
  await db.query('SET LOCAL ROLE rare_app');
  await db.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
  assert.equal(
    (await db.query('SELECT * FROM stock_locations WHERE id=$1', [otherStore])).rowCount,
    0,
  );
  await denied(
    'movement into another company location',
    '42501',
    "INSERT INTO stock_movements(id,tenant_id,movement_no,site_id,location_id,item_id,movement_type,quantity,entered_quantity,entered_unit_id,movement_date) VALUES(gen_random_uuid(),$1,9100,$2,$3,$4,'RECEIPT',1,1,$5,current_date)",
    [other, hiddenSite, otherStore, itemId, isoUnit],
  );
  console.log(
    'PASS demand and stock: append-only ledger, balances equal the ledger and never go negative, one reversal, unique references and order numbers, no deletes, company isolation',
  );
  // AV-4: planning inputs leave change markers; results are derived; runs promote in queue order.
  await db.query('DELETE FROM planning_input_events');
  await db.query(
    "INSERT INTO items(id,tenant_id,code,name,item_type,make_buy,base_unit_id) VALUES(gen_random_uuid(),$1,'DBPLAN','Plan','RM','BUY',$2)",
    [tenant, isoUnit],
  );
  assert.ok(
    (await db.query('SELECT count(*)::int AS n FROM planning_input_events')).rows[0].n >= 1,
    'an input change leaves a marker',
  );
  const profile = '20000000-0000-4000-8000-0000000000e1';
  await db.query(
    "INSERT INTO buffer_profiles(id,tenant_id,code,name,red_base_pct,green_pct) VALUES($1,$2,'DBBP','Profile',50,50)",
    [profile, tenant],
  );
  await denied(
    'buffered item without a profile',
    '23514',
    "INSERT INTO item_buffers(id,tenant_id,site_id,item_id,policy) VALUES(gen_random_uuid(),$1,$2,$3,'BUFFER')",
    [tenant, site, itemId],
  );
  await db.query(
    "INSERT INTO item_buffers(id,tenant_id,site_id,item_id,policy,profile_id) VALUES(gen_random_uuid(),$1,$2,$3,'BUFFER',$4)",
    [tenant, site, itemId, profile],
  );
  await denied(
    'second setting for the same plant and item',
    '23505',
    "INSERT INTO item_buffers(id,tenant_id,site_id,item_id,policy) VALUES(gen_random_uuid(),$1,$2,$3,'MTO')",
    [tenant, site, itemId],
  );
  await db.query('INSERT INTO planning_state(tenant_id) VALUES($1) ON CONFLICT DO NOTHING', [
    tenant,
  ]);
  const runs = {};
  for (const n of [7, 5]) {
    runs[n] = randomUUID();
    await db.query(
      "INSERT INTO planning_runs(id,tenant_id,run_no,trigger,input_version) VALUES($1,$2,$3,'auto',0)",
      [runs[n], tenant, 900000 + n],
    );
  }
  const promote = async (n) =>
    (await db.query('SELECT promote_planning_run($1,$2) AS ok', [runs[n], 900000 + n])).rows[0].ok;
  assert.equal(await promote(7), true);
  assert.equal(await promote(5), false, 'an earlier-queued run finishing later is not promoted');
  assert.equal(
    (await db.query('SELECT current_run_id FROM planning_state')).rows[0].current_run_id,
    runs[7],
  );
  await db.query(
    "INSERT INTO planning_results(tenant_id,run_id,site_id,item_id,policy,status,adu,on_hand,open_supply,qualified_demand,spike_demand,outside_horizon) VALUES($1,$2,$3,$4,'BUFFER','planned',1,0,0,0,0,0)",
    [tenant, runs[7], site, itemId],
  );
  for (const [label, sql] of [
    ['rewrite a planning result', 'UPDATE planning_results SET nfp=1'],
    ['delete buffer profiles', 'DELETE FROM buffer_profiles'],
    ['delete buffer settings', 'DELETE FROM item_buffers'],
    ['delete planning runs', 'DELETE FROM planning_runs'],
  ])
    await denied(label, '42501', sql);
  const due = await db.query('SELECT * FROM planning_due(100)');
  assert.deepEqual(
    due.fields.map((f) => f.name),
    ['tenant_id'],
  );
  await db.query('RESET ROLE');
  await db.query("SELECT set_config('app.tenant_id','',true)");
  await db.query('INSERT INTO planning_input_events(tenant_id) VALUES($1)', [other]);
  await db.query('SET LOCAL ROLE rare_app');
  await db.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
  assert.equal(
    (await db.query('SELECT * FROM planning_input_events WHERE tenant_id=$1', [other])).rowCount,
    0,
  );
  console.log(
    'PASS material buffers: input change markers, profile required for buffers, one setting per plant and item, queue-order promotion, derived results not editable, company isolation',
  );
  // AV-5: one pending proposal per plant and item, decisions recorded, receipts immutable.
  const proposal = (no, status = 'PROPOSED', extra = '') =>
    db.query(
      `INSERT INTO purchase_proposals(id,tenant_id,proposal_no,site_id,item_id,supplier_id,purchase_unit_id,unit_factor,quantity,due_date,source,status${extra ? ',' + extra.split('=')[0] : ''})
       VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,$6,1,10,current_date,'SYSTEM',$7${extra ? ",'" + extra.split('=')[1] + "'" : ''})`,
      [tenant, no, site, itemId, suppliers[0], isoUnit, status],
    );
  await proposal(95001);
  await db.query('SAVEPOINT av5');
  await assert.rejects(
    () => proposal(95002),
    (e) => e.code === '23505',
    'second pending proposal',
  );
  await db.query('ROLLBACK TO SAVEPOINT av5');
  await db.query('SAVEPOINT av5');
  await assert.rejects(
    () => proposal(95003, 'REJECTED'),
    (e) => e.code === '23514',
    'rejection without a reason',
  );
  await db.query('ROLLBACK TO SAVEPOINT av5');
  await db.query('SAVEPOINT av5');
  await assert.rejects(
    () => proposal(95004, 'APPROVED'),
    (e) => e.code === '23514',
    'approval without a purchase order',
  );
  await db.query('ROLLBACK TO SAVEPOINT av5');
  await proposal(95005, 'REJECTED', 'decision_note=Too early');
  const po = '20000000-0000-4000-8000-0000000000f1';
  await db.query(
    "INSERT INTO purchase_orders(id,tenant_id,site_id,po_no,supplier_id,order_date) VALUES($1,$2,$3,'DB-PO-5',$4,current_date)",
    [po, tenant, site, suppliers[0]],
  );
  const request = randomUUID();
  const receipt = (no) =>
    db.query(
      'INSERT INTO goods_receipts(id,tenant_id,receipt_no,site_id,po_id,location_id,receipt_date,request_id) VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,current_date,$6)',
      [tenant, no, site, po, store, request],
    );
  await receipt(96001);
  await db.query('SAVEPOINT av5');
  await assert.rejects(
    () => receipt(96002),
    (e) => e.code === '23505',
    'the same request posted twice',
  );
  await db.query('ROLLBACK TO SAVEPOINT av5');
  for (const [label, sql] of [
    ['edit a goods receipt', "UPDATE goods_receipts SET reference='x'"],
    ['delete a goods receipt', 'DELETE FROM goods_receipts'],
    ['delete receipt lines', 'DELETE FROM goods_receipt_lines'],
    ['delete proposals', 'DELETE FROM purchase_proposals'],
  ])
    await denied(label, '42501', sql);
  console.log(
    'PASS purchase loop: one pending proposal per plant and item, decisions need a reason or an order, receipts once per request and never edited',
  );
  // Nilkamal rules (018): production orders, repeated BOM lines, net demand, SAP material codes.
  const markers = async () =>
    Number((await db.query('SELECT count(*) FROM planning_input_events')).rows[0].count);
  const beforeOrders = await markers();
  const production = (no, quantity = 10, start = null, extra = {}) =>
    db.query(
      'INSERT INTO production_orders(id,tenant_id,site_id,order_no,item_id,quantity,start_date,due_date) VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,$6,current_date+3)',
      [tenant, extra.site ?? site, no, itemId, quantity, start],
    );
  await production('WO-15625002');
  assert.ok((await markers()) > beforeOrders, 'a production order is a planning input');
  for (const [label, run] of [
    ['same production order number in another case', () => production('wo-15625002')],
    ['production order without quantity', () => production('WO-2', 0)],
    ['start after finish', () => production('WO-3', 5, '2099-01-01')],
    ['production order in another plant', () => production('WO-4', 5, null, { site: hiddenSite })],
  ]) {
    await db.query('SAVEPOINT nk');
    await assert.rejects(run, (e) => ['23514', '23505', '23503'].includes(e.code), label);
    await db.query('ROLLBACK TO SAVEPOINT nk');
  }
  await denied('delete production orders', '42501', 'DELETE FROM production_orders');
  await db.query(
    'INSERT INTO demand_history(tenant_id,site_id,item_id,demand_date,quantity) VALUES($1,$2,$3,current_date-400,-4)',
    [tenant, site, itemId],
  );
  const sapItem = (code) =>
    db.query(
      "INSERT INTO items(id,tenant_id,code,name,item_type,make_buy,base_unit_id) VALUES(gen_random_uuid(),$1,$2,'SAP item','RM','BUY',$3) RETURNING id",
      [tenant, code, isoUnit],
    );
  const quoted = (await sapItem('TP12GM40"WPOLYMRN')).rows[0].id;
  await db.query('SAVEPOINT nk');
  await assert.rejects(
    () => sapItem("TP12'X"),
    (e) => e.code === '23514',
    'apostrophe in code',
  );
  await db.query('ROLLBACK TO SAVEPOINT nk');
  const parent = (
    await db.query(
      "INSERT INTO items(id,tenant_id,code,name,item_type,make_buy,base_unit_id) VALUES(gen_random_uuid(),$1,'DB-NK-FG','FG','FG','MAKE',$2) RETURNING id",
      [tenant, isoUnit],
    )
  ).rows[0].id;
  const nkBom = (
    await db.query(
      "INSERT INTO boms(id,tenant_id,item_id,revision,effective_from) VALUES(gen_random_uuid(),$1,$2,'V1',current_date) RETURNING id",
      [tenant, parent],
    )
  ).rows[0].id;
  await db.query(
    'INSERT INTO bom_lines(id,tenant_id,bom_id,line_no,component_item_id,quantity,unit_id) VALUES(gen_random_uuid(),$1,$2,1,$3,2.45,$4),(gen_random_uuid(),$1,$2,2,$3,2.45,$4)',
    [tenant, nkBom, quoted, isoUnit],
  );
  console.log(
    'PASS Nilkamal rules: production orders are unique per plant, positive, dated in order, never deleted and planning inputs; net demand may be negative; SAP codes with an inch mark; repeated BOM lines',
  );
  // AV-6: schedules are derived with their run, publications are a permanent record, plant policy has limits.
  const scheduleRun = runs[7];
  await db.query(
    'INSERT INTO schedule_plants(tenant_id,run_id,site_id,start_date,day_minutes,day_dates) VALUES($1,$2,$3,current_date,480,ARRAY[current_date])',
    [tenant, scheduleRun, site],
  );
  await db.query(
    "INSERT INTO schedule_orders(tenant_id,run_id,site_id,production_order_id,position,status,promise_date) VALUES($1,$2,$3,gen_random_uuid(),1,'scheduled',current_date)",
    [tenant, scheduleRun, site],
  );
  await db.query(
    'INSERT INTO schedule_publications(id,tenant_id,site_id,run_id,run_no) VALUES(gen_random_uuid(),$1,$2,$3,900007)',
    [tenant, site, scheduleRun],
  );
  for (const [label, code, sql] of [
    ['rewrite a scheduled order', '42501', 'UPDATE schedule_orders SET position=2'],
    ['rewrite a publication', '42501', "UPDATE schedule_publications SET note='x'"],
    ['delete a publication', '42501', 'DELETE FROM schedule_publications'],
    [
      'order status outside the list',
      '23514',
      `INSERT INTO schedule_orders(tenant_id,run_id,site_id,production_order_id,position,status,promise_date) VALUES('${tenant}','${scheduleRun}','${site}',gen_random_uuid(),2,'maybe',current_date)`,
    ],
    [
      'grouping window above 30 days',
      '23514',
      `INSERT INTO plant_planning(tenant_id,site_id,club_window_days) VALUES('${tenant}','${site}',31)`,
    ],
    [
      'day profile without 31 days',
      '23514',
      `INSERT INTO plant_planning(tenant_id,site_id,day_weights) VALUES('${tenant}','${site}',ARRAY[1,2,3]::numeric[])`,
    ],
    [
      'unknown lead time basis',
      '23514',
      `INSERT INTO plant_planning(tenant_id,site_id,lead_time_basis) VALUES('${tenant}','${site}','GUESS')`,
    ],
    [
      'publication for another plant',
      '23503',
      `INSERT INTO schedule_publications(id,tenant_id,site_id,run_id,run_no) VALUES(gen_random_uuid(),'${tenant}','${hiddenSite}','${scheduleRun}',1)`,
    ],
  ])
    await denied(label, code, sql);
  const beforePolicy = await markers();
  await db.query('INSERT INTO plant_planning(tenant_id,site_id,club_window_days) VALUES($1,$2,2)', [
    tenant,
    site,
  ]);
  assert.ok((await markers()) > beforePolicy, 'plant planning policy is a planning input');
  await db.query('RESET ROLE');
  await db.query("SELECT set_config('app.tenant_id','',true)");
  const otherRun = randomUUID();
  await db.query(
    "INSERT INTO planning_runs(id,tenant_id,run_no,trigger,input_version) VALUES($1,$2,1,'auto',0)",
    [otherRun, other],
  );
  await db.query(
    'INSERT INTO schedule_plants(tenant_id,run_id,site_id,start_date,day_minutes,day_dates) VALUES($1,$2,$3,current_date,480,ARRAY[current_date])',
    [other, otherRun, hiddenSite],
  );
  await db.query('SET LOCAL ROLE rare_app');
  await db.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
  assert.equal(
    (await db.query('SELECT * FROM schedule_plants WHERE run_id=$1', [otherRun])).rowCount,
    0,
  );
  console.log(
    'PASS schedule: derived rows not editable, publications permanent and plant-scoped, plant policy limits, policy is a planning input, company isolation',
  );
  // AV-7: planner decisions are a permanent record; inserted orders are dated lots; odd sizes keep
  // their estimate; the plan of work is a planning input.
  const beforeSeq = await markers();
  await db.query(
    "INSERT INTO plant_sequence(tenant_id,site_id,manual_order,groups,releases) VALUES($1,$2,ARRAY['WO-15625002'],'[]','{}')",
    [tenant, site],
  );
  assert.ok((await markers()) > beforeSeq, 'the plan of work is a planning input');
  await db.query(
    "INSERT INTO planning_decisions(id,tenant_id,site_id,decision_no,kind,orders,run_no,details) VALUES(gen_random_uuid(),$1,$2,1,'insert',ARRAY['INS-1'],1,'{}')",
    [tenant, site],
  );
  const lot = (extra) =>
    `INSERT INTO production_orders(id,tenant_id,site_id,order_no,item_id,quantity,due_date,source,order_ref,lot_no,lot_count,lot_date,rush,rush_before) VALUES(gen_random_uuid(),'${tenant}','${site}',${extra})`;
  await db.query(
    lot(`'INS-1-1','${itemId}',5,current_date+3,'INSERTED','INS-1',1,2,current_date+1,false,null`),
  );
  for (const [label, code, sql] of [
    ['rewrite a decision', '42501', "UPDATE planning_decisions SET kind='move'"],
    ['delete a decision', '42501', 'DELETE FROM planning_decisions'],
    [
      'decision kind outside the list',
      '23514',
      `INSERT INTO planning_decisions(id,tenant_id,site_id,decision_no,kind,run_no) VALUES(gen_random_uuid(),'${tenant}','${site}',2,'guess',1)`,
    ],
    [
      'same decision number twice',
      '23505',
      `INSERT INTO planning_decisions(id,tenant_id,site_id,decision_no,kind,run_no) VALUES(gen_random_uuid(),'${tenant}','${site}',1,'move',1)`,
    ],
    [
      'inserted lot without a lot date',
      '23514',
      lot(`'INS-1-2','${itemId}',5,current_date+3,'INSERTED','INS-1',2,2,null,false,null`),
    ],
    [
      'lot number above the lot count',
      '23514',
      lot(`'INS-1-3','${itemId}',5,current_date+3,'INSERTED','INS-1',3,2,current_date,false,null`),
    ],
    [
      'rush position without rush',
      '23514',
      lot(`'INS-2','${itemId}',5,current_date+3,'INSERTED','INS-2',1,1,current_date,false,'WO-1'`),
    ],
    ['rewrite an estimate', '42501', 'UPDATE estimated_items SET area_ratio=2'],
    ['delete an estimate', '42501', 'DELETE FROM estimated_items'],
    // AV-13.7 step 2: a move request is raised once and answered once. The baseline it was asked
    // against is the whole value of it, so the application cannot reach those columns at all, and
    // no answer can be taken back.
    [
      'rewrite the question a move request asked',
      '42501',
      "UPDATE schedule_move_requests SET moved_order='WO-9'",
    ],
    [
      'rewrite the baseline a move request was drawn against',
      '42501',
      'UPDATE schedule_move_requests SET baseline_events=0',
    ],
    ['delete a move request', '42501', 'DELETE FROM schedule_move_requests'],
  ])
    await denied(label, code, sql);
  await db.query(
    "INSERT INTO estimated_items(tenant_id,item_id,site_id,family,source_item_id,dimensions,source_dimensions,area_ratio,volume_ratio,exact_thickness) VALUES($1,$2,$3,'FAM',$4,ARRAY[75,30,4],ARRAY[72,30,4],1.0416,1.0416,true)",
    [tenant, parent, site, itemId],
  );
  await denied(
    'estimate with two dimensions',
    '23514',
    `INSERT INTO estimated_items(tenant_id,item_id,site_id,family,source_item_id,dimensions,source_dimensions,area_ratio,volume_ratio,exact_thickness) VALUES('${tenant}','${quoted}','${site}','FAM','${itemId}',ARRAY[75,30],ARRAY[72,30,4],1,1,true)`,
  );
  await db.query(
    "INSERT INTO odd_size_families(tenant_id,code,name) VALUES($1,'MFRTDZ','TRENDZZZ')",
    [tenant],
  );
  await db.query('RESET ROLE');
  await db.query("SELECT set_config('app.tenant_id','',true)");
  await db.query(
    "INSERT INTO odd_size_families(tenant_id,code,name) VALUES($1,'HIDDEN','Other company')",
    [other],
  );
  await db.query('SET LOCAL ROLE rare_app');
  await db.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
  assert.deepEqual(
    (await db.query('SELECT code FROM odd_size_families ORDER BY code')).rows.map((r) => r.code),
    ['MFRTDZ'],
  );
  console.log(
    'PASS decisions and inserts: decisions append-only with unique numbers, inserted lots dated and consistent, estimates permanent with 3 dimensions, plan of work is a planning input, company isolation',
  );
  // AV-8: expedite requests are approved by someone else, only a full supplier confirmation is
  // supply, nothing is deleted; order plans are planning inputs.
  const poLine = randomUUID();
  await db.query(
    'INSERT INTO purchase_order_lines(id,tenant_id,po_id,line_no,item_id,unit_id,unit_factor,quantity,due_date) VALUES($1,$2,$3,60,$4,$5,1,90,current_date+6)',
    [poLine, tenant, po, itemId, isoUnit],
  );
  const bundle = randomUUID(),
    requester = randomUUID();
  await db.query(
    "INSERT INTO expedite_bundles(id,tenant_id,site_id,bundle_no,orders,order_key,requested_by) VALUES($1,$2,$3,1,ARRAY['WO-15625002'],'WO-15625002',$4)",
    [bundle, tenant, site, requester],
  );
  const beforeExpedite = await markers();
  const expedite = (no, extra) =>
    `INSERT INTO expedite_actions(id,tenant_id,site_id,action_no,action_key,kind,component_item_id,quantity,required_date,po_line_id,state,requested_by,approved_by,confirmed_date,confirmed_qty,confirmation_ref)
     VALUES(gen_random_uuid(),'${tenant}','${site}',${no},'k${no}',${extra})`;
  await db.query(
    expedite(
      1,
      `'EXPEDITE_PO','${itemId}',10,current_date,'${poLine}','approved','${requester}',gen_random_uuid(),null,null,null`,
    ),
  );
  assert.ok((await markers()) > beforeExpedite, 'expedite actions are planning inputs');
  await db.query(
    "INSERT INTO order_plans(tenant_id,site_id,order_ref,state,original_date,proposed_date) VALUES($1,$2,'WO-15625002','awaiting_confirmation',current_date,current_date+5)",
    [tenant, site],
  );
  for (const [label, code, sql] of [
    [
      'approved by the requester',
      '23514',
      expedite(
        2,
        `'EXPEDITE_PO','${itemId}',10,current_date,'${poLine}','approved','${requester}','${requester}',null,null,null`,
      ),
    ],
    [
      'expedite of an existing PO without its line',
      '23514',
      expedite(
        3,
        `'EXPEDITE_PO','${itemId}',10,current_date,null,'requested',null,null,null,null,null`,
      ),
    ],
    [
      'cannot-validate row with a quantity',
      '23514',
      expedite(
        4,
        `'CANNOT_VALIDATE','${itemId}',10,null,null,'cannot_validate',null,null,null,null,null`,
      ),
    ],
    [
      'confirmation without a supplier reference',
      '23514',
      expedite(
        5,
        `'NEW_PO','${itemId}',10,current_date,null,'confirmed',null,null,current_date,10,null`,
      ),
    ],
    [
      'confirmation above the request',
      '23514',
      expedite(
        6,
        `'NEW_PO','${itemId}',10,current_date,null,'confirmed',null,null,current_date,11,'SUP-1'`,
      ),
    ],
    [
      'unknown action state',
      '23514',
      expedite(7, `'NEW_PO','${itemId}',10,current_date,null,'maybe',null,null,null,null,null`),
    ],
    [
      'pending order without a proposed date',
      '23514',
      `INSERT INTO order_plans(tenant_id,site_id,order_ref,state) VALUES('${tenant}','${site}','WO-X','awaiting_confirmation')`,
    ],
    ['delete an expedite action', '42501', 'DELETE FROM expedite_actions'],
    ['delete an expedite bundle', '42501', 'DELETE FROM expedite_bundles'],
    ['delete an order plan', '42501', 'DELETE FROM order_plans'],
  ])
    await denied(label, code, sql);
  await db.query('RESET ROLE');
  await db.query("SELECT set_config('app.tenant_id','',true)");
  await db.query(
    "INSERT INTO order_plans(tenant_id,site_id,order_ref,state,proposed_date) VALUES($1,$2,'HIDDEN-1','awaiting_confirmation',current_date)",
    [other, hiddenSite],
  );
  await db.query('SET LOCAL ROLE rare_app');
  await db.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
  assert.deepEqual(
    (await db.query('SELECT order_ref FROM order_plans')).rows.map((r) => r.order_ref),
    ['WO-15625002'],
  );
  console.log(
    'PASS materials decisions: approval by someone else, only a full supplier confirmation within the request, pending orders dated, nothing deleted, planning inputs, company isolation',
  );
  // AV-9: the two execution events are consistent, downtime is bounded and a planning input,
  // adopted cycle times are a permanent record.
  const wo = randomUUID();
  await db.query(
    `INSERT INTO production_orders(id,tenant_id,site_id,order_no,item_id,quantity,due_date,execution_state,
       released_date,release_no,planned_minutes) VALUES($1,$2,$3,'DB-WO-9',$4,5,current_date+3,'released',current_date,1,120)`,
    [wo, tenant, site, itemId],
  );
  const execution = (no, extra) =>
    `INSERT INTO production_orders(id,tenant_id,site_id,order_no,item_id,quantity,due_date,${extra.cols})
     VALUES(gen_random_uuid(),'${tenant}','${site}','DB-WOX-${no}','${itemId}',5,current_date+3,${extra.vals})`;
  const beforeDowntime = await markers();
  const resourceId = (await db.query('SELECT id FROM resources WHERE site_id=$1 LIMIT 1', [site]))
    .rows[0]?.id;
  if (resourceId) {
    await db.query(
      `INSERT INTO downtime_events(id,tenant_id,site_id,event_no,resource_id,machine,event_date,minutes,reason,logged_by)
       VALUES(gen_random_uuid(),$1,$2,1,$3,1,current_date,240,'Breakdown',$4)`,
      [tenant, site, resourceId, randomUUID()],
    );
    assert.ok((await markers()) > beforeDowntime, 'downtime is a planning input');
  }
  for (const [label, code, sql] of [
    [
      'released work without a release number',
      '23514',
      execution(1, { cols: 'execution_state,released_date', vals: "'released',current_date" }),
    ],
    [
      'planned work with a release date',
      '23514',
      execution(2, {
        cols: 'execution_state,released_date,release_no',
        vals: "'planned',current_date,2",
      }),
    ],
    [
      'completion without elapsed minutes',
      '23514',
      execution(3, {
        cols: 'execution_state,released_date,release_no,completed_date,completed_quantity',
        vals: "'completed',current_date,3,current_date,5",
      }),
    ],
    [
      'completion before the release',
      '23514',
      execution(4, {
        cols: 'execution_state,released_date,release_no,completed_date,completed_quantity,elapsed_work_minutes',
        vals: "'completed',current_date,4,current_date-1,5,100",
      }),
    ],
    [
      'unknown execution state',
      '23514',
      execution(5, { cols: 'execution_state', vals: "'running'" }),
    ],
    ['unknown production order source', '23514', execution(6, { cols: 'source', vals: "'GUESS'" })],
    ...(resourceId
      ? [
          [
            'downtime longer than a day',
            '23514',
            `INSERT INTO downtime_events(id,tenant_id,site_id,event_no,resource_id,event_date,minutes,reason)
             VALUES(gen_random_uuid(),'${tenant}','${site}',2,'${resourceId}',current_date,1441,'Too long')`,
          ],
          [
            'downtime without a reason',
            '23514',
            `INSERT INTO downtime_events(id,tenant_id,site_id,event_no,resource_id,event_date,minutes,reason)
             VALUES(gen_random_uuid(),'${tenant}','${site}',3,'${resourceId}',current_date,60,'')`,
          ],
          ['delete a downtime event', '42501', 'DELETE FROM downtime_events'],
        ]
      : []),
    ['delete an adopted cycle time', '42501', 'DELETE FROM cycle_time_adoptions'],
    ['rewrite an adopted cycle time', '42501', 'UPDATE cycle_time_adoptions SET drift_pct=0'],
    [
      'execution buffer above 200%',
      '23514',
      `INSERT INTO plant_planning(tenant_id,site_id,execution_buffer_pct) VALUES('${tenant}','${hiddenSite}',201)`,
    ],
  ])
    await denied(label, code, sql);
  // The two events on one order: complete what was released.
  await db.query(
    `UPDATE production_orders SET execution_state='completed',status='CLOSED',completed_date=current_date,
       completed_quantity=5,elapsed_work_minutes=150 WHERE id=$1`,
    [wo],
  );
  assert.equal(
    (await db.query('SELECT status FROM production_orders WHERE id=$1', [wo])).rows[0].status,
    'CLOSED',
  );
  console.log(
    'PASS execution: release and completion stay consistent, downtime bounded and a planning input, adopted cycle times permanent, plant buffer limits',
  );
  // AV-11: events, schemes, targets and space limits are per plant, bounded, and planning inputs.
  const beforeTools = await markers();
  await db.query(
    `INSERT INTO demand_events(id,tenant_id,site_id,code,name,kind,from_date,to_date,uplift_pct,item_ids)
     VALUES(gen_random_uuid(),$1,$2,'DIWALI','Festival','EVENT',current_date,current_date+10,40,ARRAY[$3]::uuid[])`,
    [tenant, site, itemId],
  );
  assert.ok((await markers()) > beforeTools, 'an event is a planning input');
  const beforeScheme = await markers();
  await db.query(
    `INSERT INTO demand_schemes(id,tenant_id,site_id,code,name,item_id,from_date,to_date,expected_units)
     VALUES(gen_random_uuid(),$1,$2,'SCH1','Dealer scheme',$3,current_date,current_date+30,500)`,
    [tenant, site, itemId],
  );
  assert.ok((await markers()) > beforeScheme, 'a scheme is a planning input');
  await db.query(
    "INSERT INTO space_limits(id,tenant_id,site_id,measure,capacity) VALUES(gen_random_uuid(),$1,$2,'UNITS',1000)",
    [tenant, site],
  );
  await db.query(
    `INSERT INTO sales_targets(id,tenant_id,site_id,code,name,from_date,to_date,target_units)
     VALUES(gen_random_uuid(),$1,$2,'T1','October',current_date,current_date+30,5000)`,
    [tenant, site],
  );
  for (const [label, code, sql] of [
    [
      'the same event code twice in a plant',
      '23505',
      `INSERT INTO demand_events(id,tenant_id,site_id,code,name,from_date,to_date,uplift_pct)
       VALUES(gen_random_uuid(),'${tenant}','${site}','diwali','Again',current_date,current_date+1,10)`,
    ],
    [
      'an event window that ends before it starts',
      '23514',
      `INSERT INTO demand_events(id,tenant_id,site_id,code,name,from_date,to_date,uplift_pct)
       VALUES(gen_random_uuid(),'${tenant}','${site}','BACK','Backwards',current_date+5,current_date,10)`,
    ],
    [
      'an uplift that removes more than all the demand',
      '23514',
      `INSERT INTO demand_events(id,tenant_id,site_id,code,name,from_date,to_date,uplift_pct)
       VALUES(gen_random_uuid(),'${tenant}','${site}','GONE','Impossible',current_date,current_date+1,-100)`,
    ],
    [
      'a scheme without units',
      '23514',
      `INSERT INTO demand_schemes(id,tenant_id,site_id,code,name,item_id,from_date,to_date,expected_units)
       VALUES(gen_random_uuid(),'${tenant}','${site}','SCH0','Nothing','${itemId}',current_date,current_date+1,0)`,
    ],
    [
      'an unknown scheme state',
      '23514',
      `INSERT INTO demand_schemes(id,tenant_id,site_id,code,name,item_id,from_date,to_date,expected_units,state)
       VALUES(gen_random_uuid(),'${tenant}','${site}','SCH2','Maybe','${itemId}',current_date,current_date+1,5,'maybe')`,
    ],
    [
      'two space limits for one plant',
      '23505',
      `INSERT INTO space_limits(id,tenant_id,site_id,measure,capacity) VALUES(gen_random_uuid(),'${tenant}','${site}','UNITS',50)`,
    ],
    ['delete an event', '42501', 'DELETE FROM demand_events'],
    ['delete a scheme', '42501', 'DELETE FROM demand_schemes'],
    ['delete a target', '42501', 'DELETE FROM sales_targets'],
  ])
    await denied(label, code, sql);
  await db.query('RESET ROLE');
  await db.query("SELECT set_config('app.tenant_id','',true)");
  await db.query(
    `INSERT INTO demand_events(id,tenant_id,site_id,code,name,from_date,to_date,uplift_pct)
     VALUES(gen_random_uuid(),$1,$2,'HIDDEN','Other company',current_date,current_date+1,10)`,
    [other, hiddenSite],
  );
  await db.query('SET LOCAL ROLE rare_app');
  await db.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
  assert.deepEqual(
    (await db.query('SELECT code FROM demand_events ORDER BY code')).rows.map((r) => r.code),
    ['DIWALI'],
  );
  console.log(
    'PASS planning tools: events and schemes are planning inputs, windows and uplifts bounded, one space limit per plant, nothing deleted, company isolation',
  );

  // AV-12: an uploaded export is kept once per company, its sheets are imported one at a time, and
  // a mapping belongs to the company that saved it.
  const fileId = randomUUID();
  const bytes = Buffer.from('PK\u0003\u0004 not really a zip, but bytes all the same');
  const fileSha = createHash('sha256').update(bytes).digest('hex');
  await db.query(
    `INSERT INTO import_files(id,tenant_id,file_no,file_name,file_format,byte_size,sha256,content,sheets)
     VALUES($1,$2,next_number('import_file'),'MB52.xlsx','xlsx',$3,$4,$5,'[{"name":"MB52"}]')`,
    [fileId, tenant, bytes.length, fileSha, bytes],
  );
  assert.equal(
    (await db.query('SELECT length(content) AS n FROM import_files WHERE id=$1', [fileId])).rows[0]
      .n,
    bytes.length,
    'the file is kept as it arrived',
  );
  await db.query(
    `INSERT INTO import_mappings(id,tenant_id,code,name,kind,sheet,header_row,columns)
     VALUES(gen_random_uuid(),$1,'MB52','SAP stock','stock_movements','MB52',2,'{"item":{"by":"position","index":0}}')`,
    [tenant],
  );
  // The same file may feed two sheets of the same import type, but not the same sheet twice.
  for (const sheet of ['MB52', 'CT'])
    await db.query(
      `INSERT INTO import_batches(id,tenant_id,batch_no,kind,file_name,file_sha256,status,file_id,sheet,header_row)
       VALUES(gen_random_uuid(),$1,next_number('import_batch'),'stock_movements','MB52.xlsx',$2,'committed',$3,$4,2)`,
      [tenant, fileSha, fileId, sheet],
    );
  for (const [label, code, sql] of [
    [
      'the same bytes uploaded twice',
      '23505',
      `INSERT INTO import_files(id,tenant_id,file_no,file_name,file_format,byte_size,sha256,content)
       VALUES(gen_random_uuid(),'${tenant}',next_number('import_file'),'copy.xlsx','xlsx',${bytes.length},'${fileSha}','\\x00')`,
    ],
    [
      'the same file, type and sheet committed twice',
      '23505',
      `INSERT INTO import_batches(id,tenant_id,batch_no,kind,file_name,file_sha256,status,file_id,sheet)
       VALUES(gen_random_uuid(),'${tenant}',next_number('import_batch'),'stock_movements','MB52.xlsx','${fileSha}','committed','${fileId}','MB52')`,
    ],
    [
      'a file format the reader does not know',
      '23514',
      `INSERT INTO import_files(id,tenant_id,file_no,file_name,file_format,byte_size,sha256,content)
       VALUES(gen_random_uuid(),'${tenant}',next_number('import_file'),'x.pdf','pdf',10,repeat('a',64),'\\x00')`,
    ],
    [
      'an empty file',
      '23514',
      `INSERT INTO import_files(id,tenant_id,file_no,file_name,file_format,byte_size,sha256,content)
       VALUES(gen_random_uuid(),'${tenant}',next_number('import_file'),'x.xlsx','xlsx',0,repeat('b',64),'\\x00')`,
    ],
    [
      'two mappings with the same code',
      '23505',
      `INSERT INTO import_mappings(id,tenant_id,code,name,kind,columns)
       VALUES(gen_random_uuid(),'${tenant}','mb52','Again','stock_movements','{}')`,
    ],
    [
      'a header row that is not a row',
      '23514',
      `INSERT INTO import_mappings(id,tenant_id,code,name,kind,header_row,columns)
       VALUES(gen_random_uuid(),'${tenant}','ZERO','Zero','stock_movements',0,'{}')`,
    ],
  ])
    await denied(label, code, sql);
  await db.query('RESET ROLE');
  await db.query("SELECT set_config('app.tenant_id','',true)");
  // The other company's file carries its own number: next_number() reads the company from the
  // session, and this insert runs outside any company.
  await db.query(
    `INSERT INTO import_files(id,tenant_id,file_no,file_name,file_format,byte_size,sha256,content)
     VALUES(gen_random_uuid(),$1,1,'other.xlsx','xlsx',4,$2,'\\x00')`,
    [other, createHash('sha256').update('other').digest('hex')],
  );
  await db.query('SET LOCAL ROLE rare_app');
  await db.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
  assert.deepEqual(
    (await db.query('SELECT file_name FROM import_files ORDER BY file_name')).rows.map(
      (r) => r.file_name,
    ),
    ['MB52.xlsx'],
    "another company's uploads are not visible",
  );
  console.log(
    'PASS raw imports: the file is kept as it arrived, once per company; one sheet of it per import type; mappings are per company and bounded',
  );
  await db.query("SELECT set_config('app.tenant_id','',true)");
  assert.equal((await db.query('SELECT * FROM import_batches')).rowCount, 0);
  const pending = await db.query('SELECT * FROM outbox_pending(500)');
  assert.deepEqual(
    pending.fields.map((f) => f.name),
    ['id', 'tenant_id', 'kind'],
  );
  assert.ok(pending.rows.some((r) => r.tenant_id === other && r.kind === 'import.validate'));
  await db.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
  console.log(
    'PASS availability foundation: unit/import isolation, per-company codes, number series, single file commit, staged rows immutable, outbox dispatch exposes no payloads',
  );
  const plan = await db.query(
    'EXPLAIN (ANALYZE,FORMAT JSON) SELECT id,action,entity_type,created_at FROM audit_log ORDER BY id DESC LIMIT 26',
  );
  const txt = JSON.stringify(plan.rows[0]);
  assert.match(txt, /Index/);
  console.log('PASS tenant isolation, cross-tenant write denial, runtime privilege restrictions');
  console.log(
    'PASS 100,000-row audit query uses an index; execution ms:',
    plan.rows[0]['QUERY PLAN'][0]['Execution Time'],
  );
  await db.query('ROLLBACK');
  assert.equal((await db.query('SELECT * FROM tenants WHERE id=$1', [other])).rowCount, 0);
  console.log('PASS fixtures rolled back; customer data unchanged');
} finally {
  await db.query('ROLLBACK');
  await db.end();
}
