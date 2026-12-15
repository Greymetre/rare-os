// AV-13.5 the floor as it runs, the shift as it ends, and the planner's signature on it.
// Routes only -- the rules are in `packages/engines/shiftreport.mjs`.

import {
  confirmShift,
  confirmationHistory,
  floorNow,
  shiftReportOf,
} from '../../../packages/schema/shiftreport-db.mjs';
import { Controller, Get, Post, Req, Param } from '@nestjs/common';
import type { Request } from 'express';
import { access, scoped } from './core.js';
import { id, body, mutate, audit } from './access.controller.js';
import { requirePlant } from './plants.controller.js';
import { invalid } from './plant-model.controller.js';

@Controller('api')
export class FloorController {
  // The supervisor's screen while the shift runs. A plant head reads it too: it is the one
  // screen that says where to walk, and nothing on it can be acted on from the screen itself.
  @Get('plants/:plantId/live-floor') async floor(
    @Req() req: Request,
    @Param('plantId') plantId: string,
  ) {
    const actor = await access(req, 'shopfloor.supervise|shopfloor.confirm|shopfloor.read');
    return scoped(actor.tenant_id, async (db) => {
      const plant = await requirePlant(db, actor, id(plantId));
      return await floorNow(db, plant.id);
    });
  }

  @Get('plants/:plantId/shift-report') async report(
    @Req() req: Request,
    @Param('plantId') plantId: string,
  ) {
    const actor = await access(req, 'shopfloor.supervise|shopfloor.confirm|shopfloor.read');
    return scoped(actor.tenant_id, async (db) => {
      const plant = await requirePlant(db, actor, id(plantId));
      const report: any = await shiftReportOf(db, plant.id);
      return { ...report, history: await confirmationHistory(db, plant.id) };
    });
  }

  // The signature. Only the planner who approves shifts may give it: confirming a shift is
  // saying its figures may go upstream, which is a decision about the plan and not about the
  // floor. A supervisor closes runs; they do not sign the shift off.
  @Post('plants/:plantId/shift-report/confirm') async confirm(
    @Req() req: Request,
    @Param('plantId') plantId: string,
  ) {
    id(plantId);
    const raw = body(req, ['note']);
    const note = String(raw.note ?? '').trim();
    return mutate(req, 'shopfloor.confirm', async (db, actor) => {
      const plant = await requirePlant(db, actor, plantId);
      const result: any = await confirmShift(db, actor, plant.id, note);
      if (result.problems)
        invalid(result.problems.map((message: string) => ({ column: 'note', message })));
      await audit(db, actor, 'shift.confirmed', 'shift_confirmation', result.id, null, {
        confirmation_no: result.confirmationNo,
        entries: result.entries,
        totals: result.totals,
      });
      return result;
    });
  }
}
