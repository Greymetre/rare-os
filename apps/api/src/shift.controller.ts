import {
  approvalDetail,
  approveShift,
  listApprovals,
  shiftBoard,
} from '../../../packages/schema/shift-db.mjs';
import { slipSheet } from '../../../packages/schema/slip-db.mjs';
import { recordReprints, reprintPreview } from '../../../packages/schema/reprint-db.mjs';
import { Controller, Get, Post, Req, Param } from '@nestjs/common';
import type { Request } from 'express';
import { access, scoped, fail } from './core.js';
import { id, body, mutate, audit } from './access.controller.js';
import { requirePlant } from './plants.controller.js';
import { invalid, loaded } from './plant-model.controller.js';

function isoDate(value: unknown, label: string) {
  const s = String(value ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s)))
    fail(400, 'VALIDATION_ERROR', `${label} must be a date, as YYYY-MM-DD.`);
  return s;
}

function shiftNumber(value: unknown) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 10)
    fail(400, 'VALIDATION_ERROR', 'Choose a shift from the plant calendar.');
  return n;
}

@Controller('api')
export class ShiftController {
  // What a planner needs before approving: the published calculation, the calendar's shifts, the
  // last approval and what this one would freeze.
  @Get('plants/:plantId/shift-board') async board(
    @Req() req: Request,
    @Param('plantId') plantId: string,
  ) {
    const actor = await access(req, 'shopfloor.confirm|shopfloor.read');
    const date = req.query.date === undefined ? null : isoDate(req.query.date, 'Date');
    const sequence = req.query.shift === undefined ? null : shiftNumber(req.query.shift);
    return scoped(actor.tenant_id, async (db) => {
      const plant = await requirePlant(db, actor, id(plantId));
      return await shiftBoard(db, plant.id, { date, sequence });
    });
  }

  @Get('plants/:plantId/shift-approvals') async approvals(
    @Req() req: Request,
    @Param('plantId') plantId: string,
  ) {
    const actor = await access(req, 'shopfloor.confirm|shopfloor.read');
    return scoped(actor.tenant_id, async (db) => {
      const plant = await requirePlant(db, actor, id(plantId));
      return { items: await listApprovals(db, plant.id) };
    });
  }

  // A revision is read through its plant, so a link to another company's approval is a 404 and
  // not a peek at their lots.
  @Get('plants/:plantId/shift-approvals/:approvalId') async approval(
    @Req() req: Request,
    @Param('plantId') plantId: string,
    @Param('approvalId') approvalId: string,
  ) {
    const actor = await access(req, 'shopfloor.confirm|shopfloor.read');
    id(approvalId);
    return scoped(actor.tenant_id, async (db) => {
      const plant = await requirePlant(db, actor, id(plantId));
      const found: any = await loaded(await approvalDetail(db, approvalId), 'approval');
      if (found.approval.site_id !== plant.id)
        return fail(404, 'RECORD_NOT_FOUND', 'This approval was not found in this plant.');
      return found;
    });
  }

  // AV-13.2 the printable slips of one revision. It sits under the approval because that is
  // what it is a view of, but it does **not** take the approval's permission: reading the board
  // is `shopfloor.read`, and a plant head holds that. Paper is handed to an operator and is
  // acted on, so only the planner who approved the shift and the supervisor on the floor may
  // draw it. Nothing is written, and nothing is recorded by printing.
  @Get('plants/:plantId/shift-approvals/:approvalId/slips') async slips(
    @Req() req: Request,
    @Param('plantId') plantId: string,
    @Param('approvalId') approvalId: string,
  ) {
    const actor = await access(req, 'shopfloor.confirm|shopfloor.supervise');
    id(approvalId);
    return scoped(actor.tenant_id, async (db) => {
      const plant = await requirePlant(db, actor, id(plantId));
      const found: any = await loaded(await slipSheet(db, approvalId), 'approval');
      if (found.approval.site_id !== plant.id)
        return fail(404, 'RECORD_NOT_FOUND', 'This approval was not found in this plant.');
      return found;
    });
  }

  // AV-13.4 (step 3): which paper the last re-plan made wrong. The plan on a screen can be
  // replaced; the paper already walking around the plant cannot, and nothing in the plan says
  // what is in somebody's hand. Reading this writes nothing.
  @Get('plants/:plantId/slip-reprints') async paper(
    @Req() req: Request,
    @Param('plantId') plantId: string,
  ) {
    const actor = await access(req, 'shopfloor.confirm|shopfloor.supervise|shopfloor.read');
    return scoped(actor.tenant_id, async (db) => {
      const plant = await requirePlant(db, actor, id(plantId));
      return await reprintPreview(db, plant.id);
    });
  }

  // Confirming. Recording the reissue and drawing the paper are one act: the record is what says
  // the floor was given the corrected slip, and the slips come from the revision itself.
  @Post('plants/:plantId/slip-reprints') async reprint(
    @Req() req: Request,
    @Param('plantId') plantId: string,
  ) {
    id(plantId);
    const raw = body(req, ['lots']);
    const lots = Array.isArray(raw.lots) ? raw.lots.map((l: unknown) => String(l ?? '')) : [];
    if (lots.length > 200) fail(400, 'VALIDATION_ERROR', 'Reissue at most 200 slips at a time.');
    return mutate(req, 'shopfloor.confirm|shopfloor.supervise', async (db, actor) => {
      const plant = await requirePlant(db, actor, plantId);
      const result: any = await recordReprints(db, actor, plant.id, lots);
      if (result.problems)
        invalid(result.problems.map((message: string) => ({ column: 'lots', message })));
      await audit(db, actor, 'shopfloor.slips.reissued', 'shift_approval', plant.id, null, {
        revision: result.sheet?.approval?.revision ?? null,
        lots: result.recorded.map((r: any) => r.lotId),
        collected: result.collected,
      });
      return result;
    });
  }

  // Approving never edits the revision before it: it writes the next one, so anything already
  // recorded against the old plan still points at rows that exist.
  @Post('plants/:plantId/shift-approvals') async approve(
    @Req() req: Request,
    @Param('plantId') plantId: string,
  ) {
    id(plantId);
    const raw = body(req, ['date', 'shift']);
    const date = isoDate(raw.date, 'Shift date');
    const shift = shiftNumber(raw.shift);
    return mutate(req, 'shopfloor.confirm', async (db, actor) => {
      const plant = await requirePlant(db, actor, plantId);
      const result: any = await approveShift(db, actor, plant.id, { date, sequence: shift });
      if (result.problems)
        invalid(result.problems.map((message: string) => ({ column: 'shift', message })));
      await audit(db, actor, 'shift.approved', 'shift_approval', result.id, null, {
        revision: result.revision,
        date,
        shift,
        jobs: result.summary.jobs,
        held: result.summary.held,
        dropped: result.carried.dropped,
        reduced: result.carried.reduced,
        missing: result.carried.missing,
      });
      return {
        id: result.id,
        revision: result.revision,
        summary: result.summary,
        carried: result.carried,
        message: `Shift ${result.window.name} on ${date} approved as revision ${result.revision}.`,
      };
    });
  }
}
