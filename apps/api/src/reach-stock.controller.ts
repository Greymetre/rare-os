// RCH-9: what is on the shelf at a counter.
//
// The client's `RepStock.html` is the whole specification: the items this counter is sold, four
// answers against each one, a shelf photo, one save. Three decisions shape the routes.
//
// **The list is the price list, not a new master.** A rep checks the shelf for exactly the items
// the company prices for this customer's type — the same list the order screen offers. Inventing
// a separate "range" master would have given a company two lists to keep in step, and the first
// time they disagreed nobody would know which one was the range.
//
// **No prices are sent with it.** `ratesFor` carries rates because the order screen needs them;
// a shelf audit does not, and `reach.stock` is not `reach.order`. Only the item's identity
// travels, so holding the right to audit a shelf never discloses what the shop pays.
//
// **A range gap is never stored.** It is read from the answers by the engine every time it is
// asked for. Drop an item from the price list and yesterday's gap stops existing, which is the
// truth; a stored gap would have outlived its own reason.
import { Controller, Get, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { access, fail, scoped } from './core.js';
import { audit, body, id, mutate, text } from './access.controller.js';
import { gapsIn, reviewAnswers, summarise } from '../../../packages/engines/stock.mjs';
import { repForUser, findRep, todayFor } from '../../../packages/schema/attendance-db.mjs';
import { ratesFor, tradeCustomer, tradeSettings } from '../../../packages/schema/trade-db.mjs';
import { findVisit } from '../../../packages/schema/visit-db.mjs';
import {
  checkByClientRef,
  checkLines,
  findStockCheck,
  lastCheckFor,
  listStockChecks,
  saveStockCheck,
} from '../../../packages/schema/stock-db.mjs';

// A shelf is a shelf. A thousand answers is somebody sending a catalogue, not auditing a counter,
// and the line_no column stops at 999 in any case.
const MAX_LINES = 400;

// Why `reviewAnswers` refused, in words a rep standing at a counter can act on.
const PROBLEM_WORDS: Record<string, string> = {
  NOT_OFFERED: 'is not one of the items this counter is sold',
  ANSWERED_TWICE: 'was answered twice',
  UNKNOWN_STATE: 'was given an answer that is not in stock, low, out or not kept',
  NOTHING_ANSWERED: 'A shelf audit needs at least one item answered.',
};

@Controller('api')
export class ReachStockController {
  private async me(db: any, actor: { id: string }) {
    const rep = await repForUser(db, actor.id);
    if (!rep)
      fail(
        403,
        'NOT_A_FIELD_REP',
        'This login is not linked to a field rep, so it cannot record a shelf. Ask an administrator to link it.',
      );
    return rep!;
  }

  private async shop(db: any, customerId: string) {
    const customer = await tradeCustomer(db, customerId);
    if (!customer) fail(404, 'RECORD_NOT_FOUND', 'That customer was not found.');
    return customer!;
  }

  // Everything the screen needs in one request, for the same reason `reach/device/day` exists:
  // on a weak line, two requests are two chances to hold up a rep at a counter.
  @Get('reach/stock/customer/:id') async sheet(
    @Req() req: Request,
    @Param('id') customerId: string,
  ) {
    id(customerId);
    const actor = await access(req, 'reach.stock');
    return scoped(actor.tenant_id, async (db) => {
      const settings = await tradeSettings(db);
      const customer = await this.shop(db, customerId);
      const date = await todayFor(db, settings);
      const offered = (await ratesFor(db, customer.type_id, date)).map((r: any) => ({
        item_id: r.item_id,
        item: r.item,
        item_name: r.item_name,
      }));
      // What was found last time, so a rep sees the shelf they are about to re-audit rather than
      // an empty form. Read against today's price list, which is why a gap can disappear on its
      // own when the company stops selling the item.
      const previous = await lastCheckFor(db, customerId);
      const last = previous
        ? {
            id: previous.id,
            checked_on: previous.checked_on,
            rep: previous.rep ?? '',
            rep_name: previous.rep_name ?? '',
            summary: summarise(offered, previous.lines),
            gaps: gapsIn(offered, previous.lines),
            lines: previous.lines,
          }
        : null;
      return {
        date,
        customer: { id: customer.id, code: customer.code, name: customer.name },
        items: offered,
        last,
      };
    });
  }

  @Post('reach/stock/customer/:id') async record(
    @Req() req: Request,
    @Param('id') customerId: string,
  ) {
    id(customerId);
    const raw = body(req, ['lines', 'visit_id', 'file_id', 'note', 'client_ref']);
    if (!Array.isArray(raw.lines))
      fail(400, 'VALIDATION_ERROR', 'A shelf audit is a list of items and what was found.');
    if (raw.lines.length > MAX_LINES)
      fail(400, 'VALIDATION_ERROR', `A shelf audit holds at most ${MAX_LINES} items.`);
    // The shapes are checked here rather than in the engine, which is pure and knows nothing
    // about requests; the engine then decides whether the answers are allowed.
    const answers = raw.lines.map((line: any) => {
      if (!line || typeof line !== 'object' || Array.isArray(line))
        fail(400, 'VALIDATION_ERROR', 'Each line is an item and the state it was found in.');
      return { item_id: id(String(line.item_id ?? '')), state: String(line.state ?? '') };
    });
    const visitId = raw.visit_id === undefined || raw.visit_id === null ? null : id(raw.visit_id);
    const fileId = raw.file_id === undefined || raw.file_id === null ? null : id(raw.file_id);
    const note = raw.note === undefined ? '' : text(raw.note, 'Note', 0, 300);
    // RCH-8's rule: the phone mints this before it sends and never changes it on a retry.
    const clientRef = raw.client_ref === undefined ? '' : text(raw.client_ref, 'Reference', 0, 80);

    return mutate(req, 'reach.stock', async (db, actor) => {
      // Answered first, inside the same transaction and tenant lock as the write, so two retries
      // racing each other still leave one audit behind.
      const already = clientRef ? await checkByClientRef(db, clientRef) : null;
      if (already)
        return {
          id: already.id,
          repeat: true,
          message: `That shelf audit was already recorded on ${already.checked_on}.`,
        };

      const settings = await tradeSettings(db);
      const rep = await this.me(db, actor);
      const customer = await this.shop(db, customerId);
      const date = await todayFor(db, settings);

      // A shelf belongs to the call it was found on. Attaching it to somebody else's visit, or to
      // a visit at a different shop, would put a rep's work in another rep's day.
      if (visitId) {
        const visit = await findVisit(db, visitId);
        if (!visit) fail(404, 'RECORD_NOT_FOUND', 'That visit was not found.');
        if (visit!.rep_id !== rep.id)
          fail(403, 'PERMISSION_DENIED', 'That visit belongs to another rep.');
        if (visit!.customer_id !== customerId)
          fail(400, 'VALIDATION_ERROR', 'That visit is at a different shop.');
      }

      const offered = await ratesFor(db, customer.type_id, date);
      const { lines, problems, ok } = reviewAnswers(offered, answers);
      if (!ok) {
        const first = problems[0];
        if (first.reason === 'NOTHING_ANSWERED')
          fail(400, 'VALIDATION_ERROR', PROBLEM_WORDS.NOTHING_ANSWERED);
        const named = offered.find((o: any) => o.item_id === first.item_id);
        fail(
          400,
          'VALIDATION_ERROR',
          `${named?.item ?? first.item_id} ${PROBLEM_WORDS[first.reason] ?? 'could not be accepted'}.`,
        );
      }

      const checkId = crypto.randomUUID();
      await saveStockCheck(db, actor.tenant_id, {
        id: checkId,
        customerId,
        repId: rep.id,
        visitId,
        fileId,
        checkedOn: date,
        note,
        clientRef,
        lines,
      });
      const summary = summarise(offered, lines);
      await audit(db, actor, 'stock.checked', 'stock_checks', checkId, null, {
        rep: rep.code,
        customer: customer.code,
        date,
        answered: summary.answered,
        out_of_stock: summary.out_of_stock,
        gaps: summary.gaps,
      });
      return {
        id: checkId,
        repeat: false,
        summary,
        gaps: gapsIn(offered, lines),
        message: `Shelf recorded at ${customer.name}.`,
      };
    });
  }

  // ---------- Reading them back, on the desk ----------

  @Get('reach/stock/checks') async register(@Req() req: Request) {
    const actor = await access(req, 'reach.read');
    const customerId = req.query.customer === undefined ? null : id(String(req.query.customer));
    const repCode = req.query.rep === undefined ? '' : String(req.query.rep);
    const from = req.query.from === undefined ? null : String(req.query.from);
    const to = req.query.to === undefined ? null : String(req.query.to);
    return scoped(actor.tenant_id, async (db) => {
      const rep = repCode ? await findRep(db, repCode) : null;
      if (repCode && !rep) fail(404, 'RECORD_NOT_FOUND', 'That field rep was not found.');
      return listStockChecks(db, {
        customerId,
        repId: rep ? rep.id : null,
        from,
        to,
      });
    });
  }

  @Get('reach/stock/checks/:id') async one(@Req() req: Request, @Param('id') checkId: string) {
    id(checkId);
    const actor = await access(req, 'reach.read');
    return scoped(actor.tenant_id, async (db) => {
      const check = await findStockCheck(db, checkId);
      if (!check) fail(404, 'RECORD_NOT_FOUND', 'That shelf audit was not found.');
      const lines = await checkLines(db, checkId);
      const customer = await this.shop(db, check!.customer_id);
      // Read against the price list of the day it was taken, not today's: a shelf is judged by
      // what the company was selling then.
      const offered = await ratesFor(db, customer.type_id, check!.checked_on);
      return {
        ...check,
        lines,
        summary: summarise(offered, lines),
        gaps: gapsIn(offered, lines),
      };
    });
  }
}
