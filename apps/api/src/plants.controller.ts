import { Controller, Get, Post, Patch, Put, Req, Param } from '@nestjs/common';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import { access, scoped, fail } from './core.js';
import { countRows } from '../../../packages/schema/paging.mjs';
import {
  id,
  text,
  body,
  version,
  pagination,
  mutate,
  audit,
  account,
  role,
  canGrant,
} from './access.controller.js';
export function allPlants(actor: any) {
  return !!actor.is_system || actor.permissions.includes('sites.read_all');
}
// Reuse this check before every future plant-scoped business query/mutation.
export async function requirePlant(db: PoolClient, actor: any, plantId: string) {
  const row = (
    await db.query(
      'SELECT s.* FROM sites s WHERE s.id=$1 AND ($2::boolean OR (s.active AND EXISTS(SELECT 1 FROM user_sites us WHERE us.tenant_id=s.tenant_id AND us.site_id=s.id AND us.user_id=$3)))',
      [plantId, allPlants(actor), actor.id],
    )
  ).rows[0];
  if (!row)
    fail(
      404,
      'PLANT_NOT_FOUND',
      'Plant not found or not assigned to you. Contact your company administrator.',
    );
  return row;
}
// A site is a plant unless it is told otherwise. The default matters: every company that existed
// before migration 055, and every plant created by a client that does not send this field, keeps
// working exactly as it did.
export const SITE_KINDS = ['plant', 'depot'] as const;
function siteKind(value: unknown) {
  if (value === undefined) return 'plant';
  if (typeof value !== 'string' || !(SITE_KINDS as readonly string[]).includes(value))
    fail(
      400,
      'INVALID_SITE_KIND',
      'Choose whether this site manufactures (plant) or only holds stock (depot).',
    );
  return value as string;
}
function fields(req: Request, editing = false) {
  const b = body(
    req,
    editing
      ? ['name', 'location', 'timezone', 'active', 'kind', 'version']
      : ['code', 'name', 'location', 'timezone', 'kind'],
  );
  const name = text(b.name, 'Plant name', 2, 120),
    location = text(b.location, 'Location', 2, 200),
    timezone = text(b.timezone, 'Timezone', 3, 80),
    kind = siteKind(b.kind);
  try {
    new Intl.DateTimeFormat('en', { timeZone: timezone }).format();
  } catch {
    fail(400, 'INVALID_TIMEZONE', 'Enter a valid timezone, for example Asia/Kolkata.');
  }
  if (editing && typeof b.active !== 'boolean')
    fail(400, 'VALIDATION_ERROR', 'Choose active or inactive.');
  const code = editing ? undefined : text(b.code, 'Plant code', 2, 30).toUpperCase();
  if (code && !/^[A-Z0-9][A-Z0-9_-]+$/.test(code))
    fail(400, 'INVALID_CODE', 'Plant code can contain letters, numbers, hyphens or underscores.');
  return { ...b, name, location, timezone, code, kind };
}
@Controller('api')
export class PlantsController {
  @Get('plants') async list(@Req() req: Request) {
    const actor = await access(req, 'sites.read'),
      { limit, after, q } = pagination(req),
      // `?kind=plant` is how a screen that can only work where there are machines asks for the
      // short list. Left off, every site comes back -- a depot sees demand and holds stock, so the
      // screens that read those must still be able to select one.
      kind = req.query.kind === undefined ? null : siteKind(req.query.kind);
    return scoped(actor.tenant_id, async (db) => {
      const rows = (
        await db.query(
          // Ordered by code, not by id. `id` is a UUID, so the old `ORDER BY s.id` was no order at
          // all; with Nilkamal's seventy sites the list read as random. The cursor stays the last
          // row's id -- every list in this API passes its cursor through the same uuid check -- and
          // the row the id names supplies the code, so the keyset compares (code, id) as one tuple
          // and cannot skip or repeat a row. A cursor whose row has since been deleted yields an
          // empty page rather than a wrong one, which is the honest answer to "after what?".
          'SELECT s.* FROM sites s WHERE ($1::uuid IS NULL OR (s.code,s.id)>((SELECT code FROM sites WHERE id=$1),$1)) AND starts_with(lower(s.name),$2) AND ($3::boolean OR (s.active AND EXISTS(SELECT 1 FROM user_sites us WHERE us.tenant_id=s.tenant_id AND us.site_id=s.id AND us.user_id=$4))) AND ($5::text IS NULL OR s.kind=$5) ORDER BY s.code,s.id LIMIT $6',
          [after, q, allPlants(actor), actor.id, kind, limit + 1],
        )
      ).rows;
      return {
        items: rows.slice(0, limit),
        total: await countRows(
          db,
          'sites s',
          'starts_with(lower(s.name),$1) AND ($2::boolean OR (s.active AND EXISTS(SELECT 1 FROM user_sites us WHERE us.tenant_id=s.tenant_id AND us.site_id=s.id AND us.user_id=$3))) AND ($4::text IS NULL OR s.kind=$4)',
          [q, allPlants(actor), actor.id, kind],
        ),
        pageSize: limit,
        nextCursor: rows.length > limit ? rows[limit - 1].id : null,
      };
    });
  }
  @Get('plants/:id') async detail(@Req() req: Request, @Param('id') plantId: string) {
    const actor = await access(req, 'sites.read');
    return scoped(actor.tenant_id, (db) => requirePlant(db, actor, id(plantId)));
  }
  @Post('plants') async create(@Req() req: Request) {
    const b = fields(req);
    return mutate(req, 'sites.create', async (db, actor) => {
      const plantId = randomUUID();
      await db.query(
        'INSERT INTO sites(id,tenant_id,code,name,location,timezone,kind) VALUES($1,$2,$3,$4,$5,$6,$7)',
        [plantId, actor.tenant_id, b.code, b.name, b.location, b.timezone, b.kind],
      );
      if (!allPlants(actor))
        await db.query('INSERT INTO user_sites(tenant_id,user_id,site_id) VALUES($1,$2,$3)', [
          actor.tenant_id,
          actor.id,
          plantId,
        ]);
      await audit(db, actor, 'plant.created', 'plant', plantId, null, b);
      return { id: plantId, message: 'Plant created. Assign users from Users → Plant access.' };
    });
  }
  @Patch('plants/:id') async edit(@Req() req: Request, @Param('id') plantId: string) {
    id(plantId);
    const b = fields(req, true),
      v = version(b.version);
    return mutate(req, 'sites.update', async (db, actor) => {
      const old = await requirePlant(db, actor, plantId);
      if (old.active !== b.active && !actor.permissions.includes('sites.change_status'))
        fail(403, 'PERMISSION_DENIED', 'Activate/deactivate plants permission is required.');
      if (old.version !== v)
        fail(409, 'STALE_RECORD', 'Plant changed elsewhere. Refresh before saving.');
      // Calling a plant a depot hides it from every screen that schedules or reports work. If it
      // already carries that work, the hiding would strand it: the routings, machines and orders
      // would still be there with no screen left to reach them. So the answer is no, and the user
      // is told what to clear first rather than being left with a plant that has vanished.
      if (old.kind === 'plant' && b.kind === 'depot') {
        const work = (
          await db.query(
            `SELECT (SELECT count(*) FROM resources WHERE site_id=$1)
                  + (SELECT count(*) FROM routings WHERE site_id=$1)
                  + (SELECT count(*) FROM production_orders WHERE site_id=$1) AS n`,
            [plantId],
          )
        ).rows[0].n;
        if (Number(work) > 0)
          fail(
            409,
            'SITE_MAKES_THINGS',
            'This plant has machines, routings or production orders. Remove them before changing it to a depot.',
          );
      }
      await db.query(
        'UPDATE sites SET name=$1,location=$2,timezone=$3,active=$4,kind=$5,version=version+1 WHERE id=$6',
        [b.name, b.location, b.timezone, b.active, b.kind, plantId],
      );
      await audit(db, actor, 'plant.updated', 'plant', plantId, old, b);
      return { message: 'Plant updated. Inactive plants are unavailable to assigned staff.' };
    });
  }
  @Get('users/:id/plants') async grants(@Req() req: Request, @Param('id') userId: string) {
    const actor = await access(req, 'users.assign_plants');
    if (!actor.permissions.includes('sites.read_all'))
      fail(
        403,
        'PERMISSION_DENIED',
        'Access all company plants permission is required to assign plant access.',
      );
    return scoped(actor.tenant_id, async (db) => {
      const target = await account(db, id(userId));
      canGrant(actor, (await role(db, target.role_id)).permissions);
      return {
        userId: target.id,
        version: target.version,
        allPlants: allPlants({
          ...target,
          is_system: (await role(db, target.role_id)).is_system,
          permissions: (await role(db, target.role_id)).permissions,
        }),
        plantIds: (
          await db.query('SELECT site_id FROM user_sites WHERE user_id=$1', [userId])
        ).rows.map((r) => r.site_id),
      };
    });
  }
  @Put('users/:id/plants') async assign(@Req() req: Request, @Param('id') userId: string) {
    id(userId);
    const b = body(req, ['plantIds', 'version']),
      v = version(b.version);
    if (!Array.isArray(b.plantIds) || b.plantIds.length > 500)
      fail(400, 'INVALID_PLANTS', 'Select up to 500 plants.');
    const ids = [...new Set((b.plantIds as unknown[]).map(id))];
    return mutate(req, 'users.assign_plants', async (db, actor) => {
      if (!actor.permissions.includes('sites.read_all'))
        fail(
          403,
          'PERMISSION_DENIED',
          'Access all company plants permission is required to assign plant access.',
        );
      const target = await account(db, userId),
        targetRole = await role(db, target.role_id);
      canGrant(actor, targetRole.permissions);
      if (target.version !== v)
        fail(409, 'STALE_RECORD', 'User changed elsewhere. Reopen plant access.');
      if (
        allPlants({
          ...target,
          is_system: targetRole.is_system,
          permissions: targetRole.permissions,
        })
      )
        fail(
          409,
          'ALL_PLANT_ACCESS',
          'This role manages all company plants. Assign a limited role before selecting individual plants.',
        );
      const valid = await db.query('SELECT id FROM sites WHERE id=ANY($1::uuid[]) AND active', [
        ids,
      ]);
      if (valid.rowCount !== ids.length)
        fail(
          400,
          'INVALID_PLANTS',
          'One or more plants are inactive or belong to another company. Select active plants from this company.',
        );
      const before = (
        await db.query('SELECT site_id FROM user_sites WHERE user_id=$1', [userId])
      ).rows.map((r) => r.site_id);
      await db.query('DELETE FROM user_sites WHERE user_id=$1', [userId]);
      await db.query(
        'INSERT INTO user_sites(tenant_id,user_id,site_id) SELECT $1,$2,unnest($3::uuid[])',
        [actor.tenant_id, userId, ids],
      );
      await db.query('UPDATE app_users SET version=version+1 WHERE id=$1', [userId]);
      await audit(
        db,
        actor,
        'user.plants_assigned',
        'user',
        userId,
        { plantIds: before },
        { plantIds: ids },
      );
      return {
        message: ids.length
          ? 'Plant access saved. Changes apply on the next request.'
          : 'Plant access removed. This user cannot access any plant.',
      };
    });
  }
}
