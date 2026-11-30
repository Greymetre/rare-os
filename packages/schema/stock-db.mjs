// RCH-9: reading and writing a shelf audit.
//
// Nothing in here decides anything. What the answers are allowed to be, and what they add up to,
// is `packages/engines/stock.mjs`; this file only moves rows. The split is the same one the sync
// queue has, and it is what lets the rules be tested without a database.
import { countRows, DEFAULT_PAGE_SIZE } from './paging.mjs';

const CHECK_COLUMNS = `c.id, c.customer_id, c.rep_id, c.visit_id, c.file_id,
  to_char(c.checked_on,'YYYY-MM-DD') AS checked_on, c.note, c.client_ref, c.version,
  c.created_at, cu.code AS customer, cu.name AS customer_name,
  r.code AS rep, r.name AS rep_name`;
const CHECK_FROM = `stock_checks c
  JOIN trade_customers cu ON cu.id = c.customer_id
  LEFT JOIN field_reps r ON r.id = c.rep_id`;
const CHECKS_WHERE = `($1::uuid IS NULL OR c.customer_id = $1)
  AND ($2::uuid IS NULL OR c.rep_id = $2)
  AND ($3::date IS NULL OR c.checked_on >= $3)
  AND ($4::date IS NULL OR c.checked_on <= $4)`;

// The phone's own name for a check, looked up before anything is written. This is the whole of
// exactly-once for a shelf audit: a retry after a dead connection finds the first one and is
// answered with it instead of writing a second.
export async function checkByClientRef(db, clientRef) {
  return (
    await db.query(`SELECT ${CHECK_COLUMNS} FROM ${CHECK_FROM} WHERE c.client_ref = $1`, [
      clientRef,
    ])
  ).rows[0];
}

export async function findStockCheck(db, checkId) {
  return (await db.query(`SELECT ${CHECK_COLUMNS} FROM ${CHECK_FROM} WHERE c.id = $1`, [checkId]))
    .rows[0];
}

// The answers of one check, with the item named, in the order they were recorded.
export async function checkLines(db, checkId) {
  return (
    await db.query(
      `SELECT l.line_no, l.item_id, l.state, i.code AS item, i.name AS item_name
       FROM stock_check_items l JOIN items i ON i.id = l.item_id
       WHERE l.check_id = $1 ORDER BY l.line_no`,
      [checkId],
    )
  ).rows;
}

// The most recent audit of one counter, so a rep arriving at a shop sees what was found last
// time rather than an empty screen.
export async function lastCheckFor(db, customerId) {
  const check = (
    await db.query(
      `SELECT ${CHECK_COLUMNS} FROM ${CHECK_FROM} WHERE c.customer_id = $1
       ORDER BY c.checked_on DESC, c.created_at DESC LIMIT 1`,
      [customerId],
    )
  ).rows[0];
  if (!check) return null;
  return { ...check, lines: await checkLines(db, check.id) };
}

export async function listStockChecks(
  db,
  { customerId = null, repId = null, from = null, to = null, limit = DEFAULT_PAGE_SIZE },
) {
  const params = [customerId, repId, from, to];
  const total = await countRows(db, CHECK_FROM, CHECKS_WHERE, params);
  const items = (
    await db.query(
      `SELECT ${CHECK_COLUMNS} FROM ${CHECK_FROM} WHERE ${CHECKS_WHERE}
       ORDER BY c.checked_on DESC, c.created_at DESC LIMIT $5`,
      [...params, limit],
    )
  ).rows;
  return { items, total };
}

// Writes the header and its answers. The lines arrive already checked by the engine, so this
// function refuses nothing and decides nothing; the database's own unique index on
// (check, item) is the last guard, not the first.
export async function saveStockCheck(
  db,
  tenantId,
  { id, customerId, repId, visitId, fileId, checkedOn, note, clientRef, lines },
) {
  await db.query(
    `INSERT INTO stock_checks(id,tenant_id,customer_id,rep_id,visit_id,file_id,checked_on,
       note,client_ref)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      id,
      tenantId,
      customerId,
      repId ?? null,
      visitId ?? null,
      fileId ?? null,
      checkedOn,
      note ?? '',
      clientRef ?? '',
    ],
  );
  let lineNo = 0;
  for (const line of lines) {
    lineNo += 1;
    await db.query(
      `INSERT INTO stock_check_items(tenant_id,check_id,line_no,item_id,state)
       VALUES($1,$2,$3,$4,$5)`,
      [tenantId, id, lineNo, line.item_id, line.state],
    );
  }
  return id;
}
