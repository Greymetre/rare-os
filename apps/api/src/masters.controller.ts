import { MASTER_KINDS, masterKind, validateMaster } from '../../../packages/schema/masters.mjs';
import {
  existingRecords,
  findMaster,
  listMasters,
  removalBlockers,
  removeMaster,
  resolveReferences,
  updateMaster,
  upsertMasters,
} from '../../../packages/schema/masters-db.mjs';
import { Controller, Get, Post, Patch, Delete, Req, Param, HttpException } from '@nestjs/common';
import type { Request } from 'express';
import { access, scoped, fail, limitOf } from './core.js';
import { id, text, body, version, mutate, audit } from './access.controller.js';

// Planning masters are read with masters.read. The Reach field masters name their own permission,
// so a field supervisor can keep the rep list without being given the planning screens.
const readPermissionOf = (def: { readPermission?: string }) => def.readPermission ?? 'masters.read';

// Who may ask the catalogue what it holds. It is a menu question, not a data read: the answer is
// already filtered to the kinds the asker may read, and a person who may read none gets an empty
// list rather than a refusal. Naming `dashboard.read` alone made it a refusal for the one login
// that needs the question most -- a shop floor operator, who holds a master of their own (the
// reason lists) and no planning right at all. The list is derived from the catalogue, so a kind
// added with a new read permission is not locked out of its own menu.
const CATALOG_READERS = [
  ...new Set(['dashboard.read', ...Object.values(MASTER_KINDS).map(readPermissionOf)]),
].join('|');

function kindOf(kind: string) {
  const def = masterKind(kind);
  if (!def) fail(404, 'MASTER_NOT_FOUND', 'This master data type is not available.');
  return def!;
}

function invalid(errors: { column: string; message: string }[]): never {
  throw new HttpException(
    {
      code: 'VALIDATION_ERROR',
      message: errors.map((e) => e.message).join(' '),
      fields: errors,
    },
    400,
  );
}

function cursorOf(req: Request) {
  if (req.query.cursor === undefined) return null;
  try {
    const parsed = JSON.parse(Buffer.from(String(req.query.cursor), 'base64url').toString('utf8'));
    if (
      Array.isArray(parsed) &&
      parsed.length >= 2 &&
      parsed.length <= 4 &&
      parsed.every((v) => typeof v === 'string' && v.length <= 80)
    )
      return parsed as string[];
  } catch {
    // fall through
  }
  return fail(400, 'INVALID_CURSOR', 'This page link is invalid. Return to the first page.');
}

@Controller('api')
export class MastersController {
  @Get('masters/:kind') async list(@Req() req: Request, @Param('kind') kind: string) {
    const def = kindOf(kind);
    const actor = await access(req, readPermissionOf(def));
    const q = req.query.q === undefined ? '' : String(req.query.q).trim().toLowerCase();
    if (q.length > 40) fail(400, 'VALIDATION_ERROR', 'Search must be at most 40 characters.');
    const cursor = cursorOf(req);
    const limit = limitOf(req);
    return scoped(actor.tenant_id, async (db) => {
      const page = await listMasters(db, kind, { q, cursor, limit });
      return {
        items: page.items,
        total: page.total,
        pageSize: limit,
        nextCursor: page.nextCursor
          ? Buffer.from(JSON.stringify(page.nextCursor)).toString('base64url')
          : null,
      };
    });
  }

  @Post('masters/:kind') async create(@Req() req: Request, @Param('kind') kind: string) {
    const def = kindOf(kind);
    const raw = body(
      req,
      def.fields.map((f) => f.name),
    );
    const checked = validateMaster(kind, raw);
    if (checked.errors.length) invalid(checked.errors);
    return mutate(req, def.permission, async (db, actor) => {
      const [row] = await resolveReferences(db, kind, [{ value: checked.value, errors: [] }]);
      if (row.errors.length) invalid(row.errors);
      const existing = (await existingRecords(db, kind, [row])).get(def.key(row.value));
      if (existing)
        fail(
          409,
          'ALREADY_EXISTS',
          `${def.title(row.value)} already exists. Edit the existing record instead.`,
        );
      await upsertMasters(db, kind, actor.tenant_id, [row.value]);
      const created = (await existingRecords(db, kind, [row])).get(def.key(row.value));
      await audit(db, actor, `${kind}.created`, kind, created.id, null, row.value);
      return { id: created.id, message: `${def.title(row.value)} created.` };
    });
  }

  @Patch('masters/:kind/:id') async edit(
    @Req() req: Request,
    @Param('kind') kind: string,
    @Param('id') recordId: string,
  ) {
    const def = kindOf(kind);
    id(recordId);
    const raw = body(req, [...def.fields.map((f) => f.name), 'active', 'version']);
    const v = version(raw.version);
    if (typeof raw.active !== 'boolean')
      fail(400, 'VALIDATION_ERROR', 'Choose active or inactive.');
    return mutate(req, def.permission, async (db, actor) => {
      const old = await findMaster(db, kind, recordId);
      if (!old)
        fail(404, 'RECORD_NOT_FOUND', `This ${def.singular} was not found in your company.`);
      if (old.version !== v)
        fail(409, 'STALE_RECORD', `This ${def.singular} changed elsewhere. Refresh before saving.`);
      // Deactivation is always allowed, even when a referenced record is already inactive:
      // only the status changes and every other stored value is kept.
      if (!raw.active) {
        await updateMaster(db, kind, recordId, old, false);
        await audit(db, actor, `${kind}.deactivated`, kind, recordId, old, { active: false });
        return { message: `This ${def.singular} is now inactive.` };
      }
      // Identity fields (codes, item/supplier links, conversion units) cannot change on edit.
      const merged: Record<string, unknown> = { ...raw };
      for (const f of def.fields) if (f.immutable) merged[f.name] = old[f.name] || null;
      const checked = validateMaster(kind, merged);
      if (checked.errors.length) invalid(checked.errors);
      // The record's own id goes along, because a rule can need it: a territory may not become
      // its own parent, nor move under another one while it has territories of its own.
      const [row] = await resolveReferences(db, kind, [
        { id: recordId, value: checked.value, errors: [] },
      ]);
      if (row.errors.length) invalid(row.errors);
      await updateMaster(db, kind, recordId, row.value, true);
      await audit(db, actor, `${kind}.updated`, kind, recordId, old, {
        ...row.value,
        active: true,
      });
      return { message: `${def.title(row.value)} saved.` };
    });
  }

  // Removal is a stamp, not a DELETE: the row stays in the table so a field record is never lost,
  // and the code it held is free to use again.
  @Delete('masters/:kind/:id') async remove(
    @Req() req: Request,
    @Param('kind') kind: string,
    @Param('id') recordId: string,
  ) {
    const def = kindOf(kind);
    id(recordId);
    if (!def.deletePermission)
      fail(
        409,
        'NOT_REMOVABLE',
        `This ${def.singular} cannot be removed. Mark it inactive instead, so everything that refers to it still reads.`,
      );
    const raw = body(req, ['version', 'reason']);
    const v = version(raw.version);
    const reason = raw.reason === undefined ? '' : text(raw.reason, 'Reason', 0, 200);
    return mutate(req, def.deletePermission!, async (db, actor) => {
      const old = await findMaster(db, kind, recordId);
      if (!old)
        fail(404, 'RECORD_NOT_FOUND', `This ${def.singular} was not found in your company.`);
      if (old.version !== v)
        fail(409, 'STALE_RECORD', `This ${def.singular} changed elsewhere. Refresh and try again.`);
      const blockers = await removalBlockers(db, kind, recordId);
      if (blockers.length)
        fail(
          409,
          'RECORD_IN_USE',
          `This ${def.singular} cannot be removed: ${blockers.join(', ')}. Move them first.`,
        );
      if (!(await removeMaster(db, kind, recordId, actor.id, reason)))
        fail(409, 'STALE_RECORD', `This ${def.singular} was already removed.`);
      await audit(db, actor, `${kind}.removed`, kind, recordId, old, { removed: true, reason });
      return { message: `${def.title(old)} removed. It is off the list but kept in the records.` };
    });
  }

  // Every master the signed-in person may read, with what they may do to it. A person who holds
  // neither the planning nor the Reach read permission gets an empty list rather than a refusal:
  // the screens ask this question to build their own menus.
  @Get('masters') async catalog(@Req() req: Request) {
    const actor = await access(req, CATALOG_READERS);
    return {
      kinds: Object.entries(MASTER_KINDS)
        .filter(([, def]) => actor.permissions.includes(readPermissionOf(def)))
        .map(([kind, def]) => ({
          kind,
          label: def.label,
          singular: def.singular,
          module: def.module,
          canManage: actor.permissions.includes(def.permission),
          canRemove: !!def.deletePermission && actor.permissions.includes(def.deletePermission),
          removable: !!def.softDelete,
          fields: def.fields.map(({ name, label, type, required, immutable, options, max }) => ({
            name,
            label,
            type,
            required: !!required,
            immutable: !!immutable,
            options,
            max,
          })),
        })),
    };
  }
}
