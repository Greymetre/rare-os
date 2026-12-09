// Database side of the shop floor. Every function receives a pg client inside a company-scoped
// (RLS) transaction. The rules live in ../engines/shopfloor.mjs; this file only reads and writes.
import { floorAccess, sectionProblems, sectionReadiness } from '../engines/shopfloor.mjs';

const lc = (v) => String(v ?? '').toLowerCase();
const err = (column, message) => ({ column, message });

const SECTION_COLUMNS = 'id,code,name,position,active,version,created_at,updated_at';

export async function listSections(db, siteId) {
  const sections = (
    await db.query(
      `SELECT ${SECTION_COLUMNS} FROM plant_sections WHERE site_id=$1
        ORDER BY position, lower(code) LIMIT 200`,
      [siteId],
    )
  ).rows;
  const resources = (
    await db.query(
      `SELECT id,code,name,machine_count,section_id FROM resources
        WHERE site_id=$1 AND active ORDER BY lower(code) LIMIT 500`,
      [siteId],
    )
  ).rows;
  const posted = new Map(
    (
      await db.query(
        'SELECT section_id, count(*)::int AS n FROM user_sections WHERE site_id=$1 GROUP BY section_id',
        [siteId],
      )
    ).rows.map((r) => [r.section_id, r.n]),
  );
  const readiness = sectionReadiness({ sections, resources });
  return {
    items: readiness.sections.map((s) => ({ ...s, people: posted.get(s.id) ?? 0 })),
    resources,
    lanes: readiness.lanes,
    placedLanes: readiness.placedLanes,
    unplacedResources: readiness.unplacedResources,
    empty: readiness.empty,
  };
}

export async function sectionDetail(db, sectionId) {
  return (
    (
      await db.query(`SELECT ${SECTION_COLUMNS},site_id FROM plant_sections WHERE id=$1`, [
        sectionId,
      ])
    ).rows[0] ?? null
  );
}

// Validates one section against the rest of its plant. The engine checks the row; only the
// database can say whether the code is already taken by a different row.
export async function checkSection(db, siteId, value, existing = null) {
  // Matched on the end of each sentence, not on the word "code": a row with no code at all reads
  // "Section (no code) needs a name", which a looser test would file against the wrong field.
  const column = (message) =>
    /needs a name/.test(message) ? 'name' : /route position/.test(message) ? 'position' : 'code';
  const errors = sectionProblems([{ ...value, id: existing?.id ?? 'new' }]).map((message) =>
    err(column(message), message),
  );
  if (!errors.some((e) => e.column === 'code')) {
    const clash = (
      await db.query(
        'SELECT id FROM plant_sections WHERE site_id=$1 AND lower(code)=$2 AND id<>$3',
        [siteId, lc(value.code), existing?.id ?? '00000000-0000-0000-0000-000000000000'],
      )
    ).rows[0];
    if (clash)
      errors.push(err('code', `Section code ${value.code} is already used in this plant.`));
  }
  return errors;
}

export async function writeSection(db, tenantId, siteId, value, old = null, active = true) {
  if (old) {
    await db.query(
      `UPDATE plant_sections SET code=$2,name=$3,position=$4,active=$5,version=version+1,updated_at=now()
        WHERE id=$1`,
      [old.id, value.code, value.name, value.position, active],
    );
    return old.id;
  }
  return (
    await db.query(
      `INSERT INTO plant_sections(id,tenant_id,site_id,code,name,position,active)
        VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,$6) RETURNING id`,
      [tenantId, siteId, value.code, value.name, value.position, active],
    )
  ).rows[0].id;
}

// A section cannot be switched off while a lane or a person still points at it: the operator
// would open the tablet to an empty list, and the lane's work would reach nobody.
export async function sectionInUse(db, sectionId) {
  const lanes = (
    await db.query(
      'SELECT code FROM resources WHERE section_id=$1 AND active ORDER BY lower(code) LIMIT 6',
      [sectionId],
    )
  ).rows.map((r) => r.code);
  const people = Number(
    (await db.query('SELECT count(*) FROM user_sections WHERE section_id=$1', [sectionId])).rows[0]
      .count,
  );
  return { resources: lanes, people };
}

// Sets or clears the section of one resource. Returns null when the resource is not in this plant,
// so the caller answers "not found" rather than silently writing nothing.
export async function assignResourceSection(db, siteId, resourceId, sectionId) {
  const resource = (
    await db.query(
      'SELECT id,code,name,section_id,version FROM resources WHERE id=$1 AND site_id=$2',
      [resourceId, siteId],
    )
  ).rows[0];
  if (!resource) return null;
  if (sectionId) {
    const section = (
      await db.query('SELECT id FROM plant_sections WHERE id=$1 AND site_id=$2 AND active', [
        sectionId,
        siteId,
      ])
    ).rows[0];
    if (!section)
      return { resource, errors: [err('section_id', 'Choose an active section of this plant.')] };
  }
  await db.query(
    'UPDATE resources SET section_id=$2,version=version+1,updated_at=now() WHERE id=$1',
    [resource.id, sectionId ?? null],
  );
  return { resource, errors: [] };
}

// ---------- Postings ----------

export async function listPostings(db, siteId) {
  return (
    await db.query(
      `SELECT u.id AS user_id, u.name, u.email, u.active,
              s.id AS section_id, s.code AS section_code, s.name AS section_name, s.position,
              p.posted_at,
              EXISTS(SELECT 1 FROM role_permissions rp
                      WHERE rp.role_id=u.role_id AND rp.permission_code='shopfloor.report') AS reports
         FROM user_sites us
         JOIN app_users u ON u.id=us.user_id
         LEFT JOIN user_sections p ON p.user_id=u.id AND p.site_id=us.site_id
         LEFT JOIN plant_sections s ON s.id=p.section_id
        WHERE us.site_id=$1
        ORDER BY lower(u.name) LIMIT 500`,
      [siteId],
    )
  ).rows;
}

// Posting somebody who cannot report is allowed but pointless, so it is reported as an error the
// administrator can act on: either grant shopfloor.report, or post somebody else.
export async function writePosting(db, tenantId, { siteId, userId, sectionId, postedBy }) {
  const row = (
    await db.query(
      `SELECT u.id, u.name, u.active,
              EXISTS(SELECT 1 FROM role_permissions rp
                      WHERE rp.role_id=u.role_id AND rp.permission_code='shopfloor.report') AS reports
         FROM user_sites us JOIN app_users u ON u.id=us.user_id
        WHERE us.site_id=$1 AND us.user_id=$2`,
      [siteId, userId],
    )
  ).rows[0];
  if (!row) return { errors: [err('user_id', 'This person has no access to this plant.')] };
  if (!row.active) return { errors: [err('user_id', `${row.name} is deactivated.`)] };
  if (!row.reports)
    return {
      errors: [
        err(
          'user_id',
          `${row.name} cannot report work. Give their role the "Operator reporting" permission first.`,
        ),
      ],
    };
  const section = (
    await db.query(
      'SELECT id,code,name FROM plant_sections WHERE id=$1 AND site_id=$2 AND active',
      [sectionId, siteId],
    )
  ).rows[0];
  if (!section) return { errors: [err('section_id', 'Choose an active section of this plant.')] };
  await db.query(
    `INSERT INTO user_sections(tenant_id,user_id,site_id,section_id,posted_by)
       VALUES($1,$2,$3,$4,$5)
     ON CONFLICT (tenant_id,user_id,site_id)
       DO UPDATE SET section_id=EXCLUDED.section_id, posted_by=EXCLUDED.posted_by, posted_at=now()`,
    [tenantId, userId, siteId, sectionId, postedBy ?? null],
  );
  return { errors: [], user: row, section };
}

export async function removePosting(db, siteId, userId) {
  return (
    (await db.query('DELETE FROM user_sections WHERE site_id=$1 AND user_id=$2', [siteId, userId]))
      .rowCount > 0
  );
}

// ---------- What the floor shows one person ----------

export async function floorFor(db, { siteId, actorId, permissions }) {
  const sections = (
    await db.query(
      `SELECT ${SECTION_COLUMNS} FROM plant_sections WHERE site_id=$1 AND active
        ORDER BY position, lower(code) LIMIT 200`,
      [siteId],
    )
  ).rows;
  const resources = (
    await db.query(
      `SELECT id,code,name,machine_count,section_id FROM resources
        WHERE site_id=$1 AND active ORDER BY lower(code) LIMIT 500`,
      [siteId],
    )
  ).rows;
  const posting = actorId
    ? ((
        await db.query('SELECT section_id FROM user_sections WHERE site_id=$1 AND user_id=$2', [
          siteId,
          actorId,
        ])
      ).rows[0] ?? null)
    : null;
  return floorAccess({ permissions, posting, sections, resources });
}

// One row for the plant readiness checklist, in the same shape the other readiness items use.
export async function shopfloorReadiness(db, siteId) {
  const { items, unplacedResources, empty, lanes } = await listSections(db, siteId);
  const list = (codes) =>
    codes.length > 5 ? codes.slice(0, 5).join(', ') + ' and more' : codes.join(', ');
  if (!items.length)
    return {
      key: 'sections',
      title: 'Shop floor sections',
      status: 'missing',
      detail: 'Add the sections of this plant so operators can be posted to one.',
    };
  if (unplacedResources.length)
    return {
      key: 'sections',
      title: 'Shop floor sections',
      status: 'missing',
      detail: `${unplacedResources.length} resource(s) have no section: ${list(unplacedResources)}. Their work reaches no operator.`,
    };
  if (empty.length)
    return {
      key: 'sections',
      title: 'Shop floor sections',
      status: 'missing',
      detail: `${empty.length} section(s) have no machine: ${list(empty)}.`,
    };
  return {
    key: 'sections',
    title: 'Shop floor sections',
    status: 'ready',
    detail: `${items.length} section(s) covering ${lanes} machine lane(s).`,
  };
}
