// AV-13.4 (step 2) the planner's re-plan inbox: a confirmed stop asks a question here, and a
// person answers it. Routes only -- the replay is in `packages/engines/replan.mjs` and the
// reading and writing in `packages/schema/replan-db.mjs`.

import {
  acceptProposal,
  dismissRequest,
  proposalFor,
  requestRows,
} from '../../../packages/schema/replan-db.mjs';
import { Controller, Get, Post, Req, Param } from '@nestjs/common';
import type { Request } from 'express';
import { access, scoped, fail } from './core.js';
import { id, body, mutate, audit } from './access.controller.js';
import { requirePlant } from './plants.controller.js';
import { invalid } from './plant-model.controller.js';

function counter(value: unknown, what: string) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) fail(400, 'VALIDATION_ERROR', `Send the ${what} you read.`);
  return n;
}

@Controller('api')
export class ReplanController {
  // The inbox. A plant head may read it; only the planner who approves shifts may answer it.
  @Get('plants/:plantId/replan-requests') async list(
    @Req() req: Request,
    @Param('plantId') plantId: string,
  ) {
    const actor = await access(req, 'shopfloor.confirm|shopfloor.read');
    return scoped(actor.tenant_id, async (db) => {
      const plant = await requirePlant(db, actor, id(plantId));
      return { items: await requestRows(db, plant.id, { open: false }) };
    });
  }

  // One request, with the proposal replayed as of now. Nothing is stored by reading it.
  @Get('plants/:plantId/replan-requests/:requestId') async one(
    @Req() req: Request,
    @Param('plantId') plantId: string,
    @Param('requestId') requestId: string,
  ) {
    const actor = await access(req, 'shopfloor.confirm|shopfloor.read');
    return scoped(actor.tenant_id, async (db) => {
      const plant = await requirePlant(db, actor, id(plantId));
      const proposal = await proposalFor(db, plant.id, id(requestId));
      if (!proposal) fail(404, 'NOT_FOUND', 'That re-plan request was not found at this plant.');
      return proposal;
    });
  }

  // Accepting writes the next revision. The two numbers are the proposal the planner actually
  // read; if either has moved the answer is no, because what is on their screen is a plan for a
  // floor that has since changed.
  @Post('plants/:plantId/replan-requests/:requestId/accept') async accept(
    @Req() req: Request,
    @Param('plantId') plantId: string,
    @Param('requestId') requestId: string,
  ) {
    id(plantId);
    id(requestId);
    const raw = body(req, ['revision', 'events']);
    const revision = counter(raw.revision, 'revision');
    const events = counter(raw.events, 'entry count');
    return mutate(req, 'shopfloor.confirm', async (db, actor) => {
      const plant = await requirePlant(db, actor, plantId);
      const result: any = await acceptProposal(db, actor, plant.id, requestId, {
        revision,
        events,
      });
      if (result.problems)
        invalid(result.problems.map((message: string) => ({ column: 'revision', message })));
      await audit(db, actor, 'shopfloor.replan.accepted', 'replan_request', requestId, null, {
        request_no: result.requestNo,
        revision: result.revision,
        changes: result.summary,
      });
      return result;
    });
  }

  @Post('plants/:plantId/replan-requests/:requestId/dismiss') async dismiss(
    @Req() req: Request,
    @Param('plantId') plantId: string,
    @Param('requestId') requestId: string,
  ) {
    id(plantId);
    id(requestId);
    const raw = body(req, ['reason']);
    const reason = String(raw.reason ?? '').trim();
    return mutate(req, 'shopfloor.confirm', async (db, actor) => {
      const plant = await requirePlant(db, actor, plantId);
      const result: any = await dismissRequest(db, actor, plant.id, requestId, reason);
      if (result.problems)
        invalid(result.problems.map((message: string) => ({ column: 'reason', message })));
      await audit(db, actor, 'shopfloor.replan.dismissed', 'replan_request', requestId, null, {
        request_no: result.requestNo,
        reason,
      });
      return result;
    });
  }
}
