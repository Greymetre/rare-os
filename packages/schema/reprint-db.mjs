// AV-13.4 (step 3) reading which paper a re-plan made wrong, and recording that it was reissued.
// The rules are in `../engines/reprint.mjs`; this file fetches and writes.

import { paperChanges, reprintSentence, reprintSummary, toReissue } from '../engines/reprint.mjs';
import { slipSheet } from './slip-db.mjs';

// The two revisions a comparison needs: the one the floor is working to, and the one before it
// at the same shift. The first revision of a shift has nothing to compare against -- every slip
// is simply the first printing, which AV-13.2 already covers and records nothing for.
export async function revisionPair(db, siteId) {
  const rows = (
    await db.query(
      `SELECT a.id, a.revision FROM shift_approvals a
        WHERE a.site_id = $1
          AND (a.shift_date, a.shift_sequence) =
              (SELECT b.shift_date, b.shift_sequence FROM shift_approvals b
                WHERE b.site_id = $1 ORDER BY b.revision DESC LIMIT 1)
        ORDER BY a.revision DESC LIMIT 2`,
      [siteId],
    )
  ).rows;
  return { current: rows[0] ?? null, previous: rows[1] ?? null };
}

async function recordedAt(db, approvalId) {
  return (
    await db.query(
      `SELECT r.lot_id, r.kind, r.was_quantity, r.now_quantity, r.printed_at,
              coalesce(u.name,'') AS printed_by_name
         FROM slip_reprints r LEFT JOIN app_users u ON u.id = r.printed_by
        WHERE r.approval_id = $1 ORDER BY r.printed_at`,
      [approvalId],
    )
  ).rows;
}

// The preview. Nothing is written by looking.
export async function reprintPreview(db, siteId) {
  const { current, previous } = await revisionPair(db, siteId);
  if (!current)
    return {
      approval: null,
      previous: null,
      items: [],
      recorded: [],
      summary: reprintSummary([]),
      problems: ['Approve a shift before reading its paper.'],
    };
  const [now, before, recorded] = await Promise.all([
    slipSheet(db, current.id),
    previous ? slipSheet(db, previous.id) : Promise.resolve(null),
    recordedAt(db, current.id),
  ]);
  const changes = paperChanges(now.slips, before ? before.slips : null);
  return {
    approval: { ...current, ...now.approval },
    previous: previous ? Number(previous.revision) : null,
    items: changes.map((c) => ({
      ...c,
      sentence: reprintSentence(c),
      done: recorded.some((r) => r.lot_id === c.lotId),
    })),
    outstanding: toReissue(changes, recorded).length,
    recorded,
    summary: reprintSummary(changes),
    problems: previous
      ? []
      : ['This is the first revision of the shift, so no paper has been overtaken yet.'],
  };
}

// Confirming. Writes one row per lot and hands back the slips to put on the printer -- the
// withdrawn ones are left out of the paper, because there is nothing to print for them.
export async function recordReprints(db, actor, siteId, lotIds = []) {
  const preview = await reprintPreview(db, siteId);
  if (!preview.approval) return { problems: preview.problems };
  const wanted = [...new Set(lotIds.map((l) => String(l)))];
  if (!wanted.length) return { problems: ['Choose which paper is being reissued.'] };
  const chosen = preview.items.filter((i) => wanted.includes(i.lotId));
  const unknown = wanted.filter((l) => !chosen.some((c) => c.lotId === l));
  if (unknown.length)
    return {
      problems: [
        `This revision has nothing to reissue for ${unknown.join(', ')}. Read the list again.`,
      ],
    };

  const written = [];
  for (const change of chosen) {
    const no = (await db.query("SELECT next_number('slip_reprint') AS n")).rows[0].n;
    const row = (
      await db.query(
        `INSERT INTO slip_reprints(id,tenant_id,site_id,reprint_no,approval_id,lot_id,kind,
           was_quantity,now_quantity,printed_by)
         VALUES(gen_random_uuid(),current_setting('app.tenant_id')::uuid,$1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (tenant_id,approval_id,lot_id) DO NOTHING
         RETURNING id, reprint_no`,
        [
          siteId,
          no,
          preview.approval.id,
          change.lotId,
          change.kind,
          change.wasQuantity,
          change.nowQuantity,
          actor.id ?? null,
        ],
      )
    ).rows[0];
    if (row) written.push({ lotId: change.lotId, reprintNo: Number(row.reprint_no) });
  }

  // The paper itself, drawn from the revision exactly as AV-13.2 draws it. Reading it here rather
  // than keeping a copy is the whole reason a slip cannot drift from the plan.
  const sheet = await slipSheet(db, preview.approval.id);
  const printing = chosen.filter((c) => c.kind !== 'withdrawn').map((c) => c.lotId);
  const already = chosen.length - written.length;
  return {
    recorded: written,
    collected: chosen.filter((c) => c.kind === 'withdrawn').map((c) => c.lotId),
    sheet: { ...sheet, slips: sheet.slips.filter((s) => printing.includes(s.lotId)), held: [] },
    message: `${written.length} slip(s) recorded as reissued at revision ${preview.approval.revision}${
      already ? `, ${already} already were` : ''
    }.`,
  };
}
