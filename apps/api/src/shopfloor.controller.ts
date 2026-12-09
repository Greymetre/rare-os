import { validateSection } from '../../../packages/schema/shopfloor.mjs';
import {
  assignResourceSection,
  checkSection,
  floorFor,
  listPostings,
  listSections,
  removePosting,
  sectionDetail,
  sectionInUse,
  writePosting,
  writeSection,
} from '../../../packages/schema/shopfloor-db.mjs';
import { Controller, Get, Post, Put, Patch, Delete, Req, Param } from '@nestjs/common';
import type { Request } from 'express';
import { access, scoped, fail } from './core.js';
import { id, body, version, mutate, audit } from './access.controller.js';
import { requirePlant } from './plants.controller.js';
import { invalid, loaded, sameVersion } from './plant-model.controller.js';

@Controller('api')
export class ShopfloorController {
  // ---------- Sections ----------
  @Get('plants/:plantId/sections') async sections(
    @Req() req: Request,
    @Param('plantId') plantId: string,
  ) {
    const actor = await access(req, 'shopfloor.sections|shopfloor.read');
    return scoped(actor.tenant_id, async (db) => {
      const plant = await requirePlant(db, actor, id(plantId));
      return await listSections(db, plant.id);
    });
  }

  @Post('plants/:plantId/sections') async createSection(
    @Req() req: Request,
    @Param('plantId') plantId: string,
  ) {
    id(plantId);
    const raw = body(req, ['code', 'name', 'position']);
    const checked = validateSection(raw);
    if (checked.errors.length) invalid(checked.errors);
    return mutate(req, 'shopfloor.sections', async (db, actor) => {
      const plant = await requirePlant(db, actor, plantId);
      const errors = await checkSection(db, plant.id, checked.value, null);
      if (errors.length) invalid(errors);
      const sectionId = await writeSection(db, actor.tenant_id, plant.id, checked.value, null);
      await audit(db, actor, 'section.created', 'plant_section', sectionId, null, checked.value);
      return { id: sectionId, message: `Section ${checked.value.code} created.` };
    });
  }

  @Put('sections/:id') async editSection(@Req() req: Request, @Param('id') sectionId: string) {
    id(sectionId);
    const raw = body(req, ['code', 'name', 'position', 'version']);
    const expected = version(raw.version);
    const checked = validateSection(raw);
    if (checked.errors.length) invalid(checked.errors);
    return mutate(req, 'shopfloor.sections', async (db, actor) => {
      const old: any = await loaded(await sectionDetail(db, sectionId), 'section');
      await requirePlant(db, actor, old.site_id);
      sameVersion(old.version, expected, 'section');
      const errors = await checkSection(db, old.site_id, checked.value, old);
      if (errors.length) invalid(errors);
      await writeSection(db, actor.tenant_id, old.site_id, checked.value, old, old.active);
      await audit(db, actor, 'section.updated', 'plant_section', old.id, old, checked.value);
      return { id: old.id, message: `Section ${checked.value.code} saved.` };
    });
  }

  // Switching a section off is refused while a lane or a person still points at it: the people
  // affected are named, because "in use" alone tells the administrator nothing they can act on.
  @Patch('sections/:id/status') async sectionStatus(
    @Req() req: Request,
    @Param('id') sectionId: string,
  ) {
    id(sectionId);
    const raw = body(req, ['active', 'version']);
    const active = raw.active === true || raw.active === 'true';
    const expected = version(raw.version);
    return mutate(req, 'shopfloor.sections', async (db, actor) => {
      const old: any = await loaded(await sectionDetail(db, sectionId), 'section');
      await requirePlant(db, actor, old.site_id);
      sameVersion(old.version, expected, 'section');
      if (!active) {
        const used = await sectionInUse(db, old.id);
        if (used.resources.length || used.people)
          fail(
            409,
            'RECORD_IN_USE',
            `Section ${old.code} is still in use: ${used.resources.length} machine group(s)` +
              `${used.resources.length ? ' (' + used.resources.join(', ') + ')' : ''} and ` +
              `${used.people} person(s) posted. Move them first.`,
          );
      }
      await writeSection(db, actor.tenant_id, old.site_id, old, old, active);
      await audit(
        db,
        actor,
        active ? 'section.activated' : 'section.deactivated',
        'plant_section',
        old.id,
        { active: old.active },
        { active },
      );
      return {
        id: old.id,
        message: `Section ${old.code} ${active ? 'activated' : 'deactivated'}.`,
      };
    });
  }

  // ---------- A resource's section ----------
  @Patch('plants/:plantId/resources/:resourceId/section') async setResourceSection(
    @Req() req: Request,
    @Param('plantId') plantId: string,
    @Param('resourceId') resourceId: string,
  ) {
    id(plantId);
    id(resourceId);
    const raw = body(req, ['section_id']);
    const sectionId = raw.section_id ? id(String(raw.section_id)) : null;
    return mutate(req, 'shopfloor.sections', async (db, actor) => {
      const plant = await requirePlant(db, actor, plantId);
      const result = await assignResourceSection(db, plant.id, resourceId, sectionId);
      if (!result)
        return fail(404, 'RECORD_NOT_FOUND', 'This resource was not found in this plant.');
      if (result.errors.length) invalid(result.errors);
      await audit(
        db,
        actor,
        'resource.section_set',
        'resource',
        result.resource.id,
        { section_id: result.resource.section_id },
        { section_id: sectionId },
      );
      return {
        id: result.resource.id,
        message: sectionId
          ? `${result.resource.code} moved to its section.`
          : `${result.resource.code} has no section now.`,
      };
    });
  }

  // ---------- Postings ----------
  @Get('plants/:plantId/section-postings') async postings(
    @Req() req: Request,
    @Param('plantId') plantId: string,
  ) {
    const actor = await access(req, 'shopfloor.sections');
    return scoped(actor.tenant_id, async (db) => {
      const plant = await requirePlant(db, actor, id(plantId));
      return { items: await listPostings(db, plant.id) };
    });
  }

  @Put('plants/:plantId/section-postings/:userId') async post(
    @Req() req: Request,
    @Param('plantId') plantId: string,
    @Param('userId') userId: string,
  ) {
    id(plantId);
    id(userId);
    const raw = body(req, ['section_id']);
    const sectionId = id(String(raw.section_id ?? ''));
    return mutate(req, 'shopfloor.sections', async (db, actor) => {
      const plant = await requirePlant(db, actor, plantId);
      const result = await writePosting(db, actor.tenant_id, {
        siteId: plant.id,
        userId,
        sectionId,
        postedBy: actor.id,
      });
      if (result.errors.length) invalid(result.errors);
      await audit(db, actor, 'section.posted', 'user_section', userId, null, {
        site_id: plant.id,
        section_id: sectionId,
      });
      return { message: `${result.user.name} posted to ${result.section.name}.` };
    });
  }

  @Delete('plants/:plantId/section-postings/:userId') async unpost(
    @Req() req: Request,
    @Param('plantId') plantId: string,
    @Param('userId') userId: string,
  ) {
    id(plantId);
    id(userId);
    return mutate(req, 'shopfloor.sections', async (db, actor) => {
      const plant = await requirePlant(db, actor, plantId);
      const removed = await removePosting(db, plant.id, userId);
      if (!removed) fail(404, 'RECORD_NOT_FOUND', 'This person is not posted in this plant.');
      await audit(
        db,
        actor,
        'section.unposted',
        'user_section',
        userId,
        { site_id: plant.id },
        null,
      );
      return { message: 'Posting removed.' };
    });
  }

  // ---------- What the floor shows me ----------
  // One read answers role, landing, section and lanes, so no screen assembles that rule itself.
  @Get('plants/:plantId/floor/me') async me(
    @Req() req: Request,
    @Param('plantId') plantId: string,
  ) {
    const actor = await access(req, 'shopfloor.read');
    return scoped(actor.tenant_id, async (db) => {
      const plant = await requirePlant(db, actor, id(plantId));
      const floor = await floorFor(db, {
        siteId: plant.id,
        actorId: actor.id,
        permissions: actor.permissions ?? [],
      });
      return { plant: { id: plant.id, code: plant.code, name: plant.name }, ...floor };
    });
  }
}
