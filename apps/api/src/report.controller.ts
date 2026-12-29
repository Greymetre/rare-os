import {
  confirmStop,
  openStopRows,
  recordReturn,
  reportStop,
} from '../../../packages/schema/stop-db.mjs';
import { openStops } from '../../../packages/engines/stop.mjs';
import { raiseReplan } from '../../../packages/schema/replan-db.mjs';
import {
  checkScan,
  currentApproval,
  endRun,
  machineBoard,
  laneOutsideScope,
  machinesOf,
  reasonsOf,
  reportingScope,
  reportLog,
  startRun,
} from '../../../packages/schema/report-db.mjs';
import { Controller, Get, Post, Req, Param } from '@nestjs/common';
import type { Request } from 'express';
import { access, scoped, fail } from './core.js';
import { id, body, mutate, audit } from './access.controller.js';
import { requirePlant } from './plants.controller.js';
import { invalid } from './plant-model.controller.js';

// An operator reports on the machines of their own section and no others. The engine has said so
// since AV-13 (`visibleLanes`), but only the floor screen asked it: the reporting screen listed
// every machine in the plant and every mutation took whichever one it was handed, so a Quilting
// operator could start, finish or stop a lot on a Foam machine and the shift report carried it
// under their name. Seen on LIVE at Barjora, 29 December 2026. Asked again on every mutation
// rather than trusted from the list, because the list is a convenience and the lane is the right.
async function ownLane(db: any, siteId: string, actor: any, resourceId: string) {
  const scope = await reportingScope(db, siteId, actor);
  if (!scope) return;
  if (!scope.sectionId)
    fail(
      403,
      'NOT_POSTED',
      'You are not posted to a section yet, so there is no machine to report on. Ask your supervisor to post you.',
    );
  if (await laneOutsideScope(db, siteId, scope, resourceId))
    fail(403, 'OTHER_SECTION', 'That machine is not in your section. Report on your own machines.');
}

function machineNumber(value: unknown) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 999)
    fail(400, 'VALIDATION_ERROR', 'Choose a machine number between 1 and 999.');
  return n;
}

// A lot ID is printed on paper and typed back in by hand when a camera will not read. It is
// never a path or a URL, so the characters the slip can carry are the characters we accept.
//
// `~` is one of them since AV-13.4: a re-plan names the remainder of a split lot `WO1~R1`, and
// that name goes on a slip and onto a machine's list. A scanner that cannot read what the slip
// prints leaves the second half of every split lot unreportable.
function lotCode(value: unknown) {
  const s = String(value ?? '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_./~-]{0,59}$/.test(s))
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
      await ownLane(db, plant.id, actor, where.resourceId);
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
      return { items: await machinesOf(db, plant.id, await reportingScope(db, plant.id, actor)) };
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
      await ownLane(db, plant.id, actor, where.resourceId);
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
      await ownLane(db, plant.id, actor, where.resourceId);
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
      await ownLane(db, plant.id, actor, where.resourceId);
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

  // AV-13.4 the machine has stopped. Reporting it blocks every Start on that lane at once --
  // before the supervisor has confirmed anything and before the planner has seen it, because the
  // machine is already standing still.
  @Post('plants/:plantId/machine-board/stop') async stop(
    @Req() req: Request,
    @Param('plantId') plantId: string,
  ) {
    id(plantId);
    const raw = body(req, ['resource', 'machine', 'reason', 'minutes']);
    const resourceId = id(raw.resource);
    // A stop against the whole machine group is a real answer -- the compressor, the power --
    // and it is written as no machine at all rather than as every machine in turn.
    const machine = raw.machine === null || raw.machine === '' ? null : machineNumber(raw.machine);
    const reason = reasonCode(raw.reason);
    const minutes = Number(raw.minutes);
    return mutate(req, 'shopfloor.report', async (db, actor) => {
      const plant = await requirePlant(db, actor, plantId);
      await ownLane(db, plant.id, actor, resourceId);
      const reasons = await reasonsOf(db, 'down');
      const result: any = await reportStop(
        db,
        actor,
        plant.id,
        { resourceId, machine, reasonCode: reason, minutes },
        reasons,
      );
      if (result.problems)
        invalid(result.problems.map((message: string) => ({ column: 'reason', message })));
      await audit(db, actor, 'shopfloor.stop.reported', 'downtime_event', result.id, null, {
        event_no: result.eventNo,
        machine,
        reason,
        expected_minutes: minutes,
      });
      return result;
    });
  }

  // The return. This is the only thing that lets the lane run again: the expected time passing
  // does not, however long ago it was.
  @Post('plants/:plantId/machine-board/return') async back(
    @Req() req: Request,
    @Param('plantId') plantId: string,
  ) {
    id(plantId);
    const raw = body(req, ['resource', 'machine']);
    const resourceId = id(raw.resource);
    const machine = machineNumber(raw.machine);
    return mutate(req, 'shopfloor.report', async (db, actor) => {
      const plant = await requirePlant(db, actor, plantId);
      await ownLane(db, plant.id, actor, resourceId);
      const result: any = await recordReturn(db, actor, plant.id, { resourceId, machine });
      if (result.problems)
        invalid(result.problems.map((message: string) => ({ column: 'machine', message })));
      await audit(db, actor, 'shopfloor.stop.returned', 'downtime_event', result.id, null, {
        event_no: result.eventNo,
        down_minutes: result.downMinutes,
      });
      return result;
    });
  }

  // What the supervisor is looking at: every lane standing still, longest first.
  @Get('plants/:plantId/machine-stops') async stops(
    @Req() req: Request,
    @Param('plantId') plantId: string,
  ) {
    const actor = await access(req, 'shopfloor.supervise|shopfloor.read');
    return scoped(actor.tenant_id, async (db) => {
      const plant = await requirePlant(db, actor, id(plantId));
      return { items: openStops(await openStopRows(db, plant.id)) };
    });
  }

  // Confirming is not fixing the machine: it is the supervisor saying this stop is real and the
  // schedule should be looked at. The re-plan proposal that follows is AV-13.4's second step.
  @Post('plants/:plantId/machine-stops/:stopId/confirm') async confirm(
    @Req() req: Request,
    @Param('plantId') plantId: string,
    @Param('stopId') stopId: string,
  ) {
    id(plantId);
    id(stopId);
    body(req, []);
    return mutate(req, 'shopfloor.supervise', async (db, actor) => {
      const plant = await requirePlant(db, actor, plantId);
      const result: any = await confirmStop(db, actor, plant.id, stopId);
      if (result.problems)
        invalid(result.problems.map((message: string) => ({ column: 'stop', message })));
      await audit(db, actor, 'shopfloor.stop.confirmed', 'downtime_event', result.id, null, {
        event_no: result.eventNo,
      });
      // AV-13.4 step 2: confirming is what asks the planner to look at the schedule, and this is
      // the whole of that asking. The plant is not re-planned here and nothing is decided -- a
      // request appears in the planner's inbox, and it stays a question until a person answers
      // it. A plant with no approved shift has no plan to re-draw, so there is nothing to ask.
      const approval: any = await currentApproval(db, plant.id);
      const asked: any = approval
        ? await raiseReplan(db, actor, plant.id, {
            downtimeEventId: result.id,
            approval,
          })
        : { problems: ['No shift has been approved for this plant yet.'] };
      if (!asked.problems)
        await audit(db, actor, 'shopfloor.replan.raised', 'replan_request', asked.id, null, {
          request_no: asked.requestNo,
          event_no: result.eventNo,
          baseline_revision: approval.revision,
          baseline_events: asked.baselineEvents,
        });
      return {
        ...result,
        replanRequestNo: asked.problems ? null : asked.requestNo,
        message: asked.problems
          ? result.message
          : `${result.message} Re-plan request ${asked.requestNo} is with the planner.`,
      };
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
