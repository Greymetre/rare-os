import {
  checkScan,
  endRun,
  machineBoard,
  machinesOf,
  reasonsOf,
  reportLog,
  startRun,
} from '../../../packages/schema/report-db.mjs';
import { Controller, Get, Post, Req, Param } from '@nestjs/common';
import type { Request } from 'express';
import { access, scoped, fail } from './core.js';
import { id, body, mutate, audit } from './access.controller.js';
import { requirePlant } from './plants.controller.js';
import { invalid } from './plant-model.controller.js';

function machineNumber(value: unknown) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 999)
    fail(400, 'VALIDATION_ERROR', 'Choose a machine number between 1 and 999.');
  return n;
}

// A lot ID is printed on paper and typed back in by hand when a camera will not read. It is
// never a path or a URL, so the characters the slip can carry are the characters we accept.
function lotCode(value: unknown) {
  const s = String(value ?? '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_./-]{0,59}$/.test(s))
    fail(400, 'VALIDATION_ERROR', 'That lot code could not be read. Type it as it is printed.');
  return s;
}

// Quantities are counted pieces, not measurements, but the column keeps four decimals for the
// trades that weigh. Anything finer than the column would be rounded by the database, so it is
// refused here instead: a quantity that is silently changed is worse than one that is rejected.
function quantity(value: unknown, label: string) {
  const s = String(value ?? '').trim();
  if (!/^\d{1,13}(\.\d{1,4})?$/.test(s))
    fail(400, 'VALIDATION_ERROR', `${label} must be a quantity, with up to four decimals.`);
  return Number(s);
}

function reasonCode(value: unknown) {
  if (value === undefined || value === null || String(value).trim() === '') return '';
  const s = String(value).trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_./-]{0,39}$/.test(s))
    fail(400, 'VALIDATION_ERROR', 'Choose a reason from the list.');
  return s;
}

function lane(req: Request) {
  return { resourceId: id(req.query.resource), machine: machineNumber(req.query.machine) };
}

@Controller('api')
export class ReportController {
  // AV-13.3 what one machine sees: its own released lots from the frozen revision, what is
  // open on each, and the run in progress if there is one. A supervisor and a planner read the
  // same board, so the permission is the floor's read right or the operator's own.
  @Get('plants/:plantId/machine-board') async board(
    @Req() req: Request,
    @Param('plantId') plantId: string,
  ) {
    const actor = await access(req, 'shopfloor.report|shopfloor.read');
    const where = lane(req);
    return scoped(actor.tenant_id, async (db) => {
      const plant = await requirePlant(db, actor, id(plantId));
      return await machineBoard(db, plant.id, where);
    });
  }

  // The machines this plant has, so an operator can pick theirs. A resource master is read with
  // `masters.read`, which an operator does not hold; this answer carries only the name, the
  // section and how many lanes the machine has.
  @Get('plants/:plantId/machines') async machines(
    @Req() req: Request,
    @Param('plantId') plantId: string,
  ) {
    const actor = await access(req, 'shopfloor.report|shopfloor.read');
    return scoped(actor.tenant_id, async (db) => {
      const plant = await requirePlant(db, actor, id(plantId));
      return { items: await machinesOf(db, plant.id) };
    });
  }

  // The reason lists the screen needs. They are a master, so they are read through the masters
  // screen as well; this is the operator's copy of the active ones, in one call with the board.
  @Get('plants/:plantId/shopfloor-reasons') async reasons(
    @Req() req: Request,
    @Param('plantId') plantId: string,
  ) {
    const actor = await access(req, 'shopfloor.report|shopfloor.read');
    const kind = String(req.query.kind ?? '');
    if (!['sequence', 'reject', 'down'].includes(kind))
      fail(400, 'VALIDATION_ERROR', 'Ask for sequence, reject or down reasons.');
    return scoped(actor.tenant_id, async (db) => {
      const plant = await requirePlant(db, actor, id(plantId));
      void plant;
      return { items: await reasonsOf(db, kind) };
    });
  }

  // A scan is a question, not a decision: it says whether this lot may be started on this
  // machine and whether a reason is needed first. It writes nothing, so a camera that reads the
  // same code five times leaves nothing behind. The answer is never trusted by `start`, which
  // asks the same question again against the state of that moment.
  @Post('plants/:plantId/machine-board/scan') async scan(
    @Req() req: Request,
    @Param('plantId') plantId: string,
  ) {
    const actor = await access(req, 'shopfloor.report');
    const raw = body(req, ['resource', 'machine', 'lot', 'reason']);
    const where = { resourceId: id(raw.resource), machine: machineNumber(raw.machine) };
    const lotId = lotCode(raw.lot);
    const reason = reasonCode(raw.reason);
    return scoped(actor.tenant_id, async (db) => {
      const plant = await requirePlant(db, actor, id(plantId));
      return await checkScan(db, plant.id, { ...where, lotId, reasonCode: reason });
    });
  }

  @Post('plants/:plantId/machine-board/start') async start(
    @Req() req: Request,
    @Param('plantId') plantId: string,
  ) {
    id(plantId);
    const raw = body(req, ['resource', 'machine', 'lot', 'reason']);
    const where = { resourceId: id(raw.resource), machine: machineNumber(raw.machine) };
    const lotId = lotCode(raw.lot);
    const reason = reasonCode(raw.reason);
    return mutate(req, 'shopfloor.report', async (db, actor) => {
      const plant = await requirePlant(db, actor, plantId);
      const result: any = await startRun(db, actor, plant.id, {
        ...where,
        lotId,
        reasonCode: reason,
      });
      if (result.problems)
        invalid(result.problems.map((message: string) => ({ column: 'lot', message })));
      await audit(db, actor, 'shopfloor.run.started', 'report_session', result.id, null, {
        lot: result.lotId,
        sequence: result.sequence,
        machine: where.machine,
        out_of_sequence: result.outOfSequence,
      });
      return result;
    });
  }

  // Ending a run records what came off it. There is no quantity field on the operation and no
  // tally to keep in step: the report rows are the record, and everything the screen shows is
  // added up from them.
  @Post('plants/:plantId/machine-board/end') async end(
    @Req() req: Request,
    @Param('plantId') plantId: string,
  ) {
    id(plantId);
    const raw = body(req, ['resource', 'machine', 'good', 'reject', 'reason']);
    const where = { resourceId: id(raw.resource), machine: machineNumber(raw.machine) };
    const good = quantity(raw.good ?? 0, 'Good quantity');
    const reject = quantity(raw.reject ?? 0, 'Reject quantity');
    const reason = reasonCode(raw.reason);
    return mutate(req, 'shopfloor.report', async (db, actor) => {
      const plant = await requirePlant(db, actor, plantId);
      const result: any = await endRun(db, actor, plant.id, {
        ...where,
        good,
        reject,
        reasonCode: reason,
      });
      if (result.problems)
        invalid(result.problems.map((message: string) => ({ column: 'good', message })));
      await audit(db, actor, 'shopfloor.run.reported', 'operation_report', result.id, null, {
        lot: result.lotId,
        good,
        reject,
        reason: reason || null,
        machine: where.machine,
      });
      return result;
    });
  }

  // What the shift has reported so far, with the two things a supervisor is answerable for:
  // the rejections waiting to be remade and the operations that were started out of sequence.
  // Both are views over the report rows, so neither can disagree with them.
  @Get('plants/:plantId/report-log') async log(
    @Req() req: Request,
    @Param('plantId') plantId: string,
  ) {
    const actor = await access(req, 'shopfloor.supervise|shopfloor.read');
    return scoped(actor.tenant_id, async (db) => {
      const plant = await requirePlant(db, actor, id(plantId));
      return await reportLog(db, plant.id);
    });
  }
}
