// RCH-8: the two routes that exist only because the app lives on a phone.
//
// Everything else the mobile app does — starting a day, checking in, taking an order, collecting
// money, checking out — goes through the same routes the web uses. That is on purpose and it is
// worth defending: the moment the phone gets its own write path, there are two places a rule can
// be enforced and one of them will fall behind. A rep taking an order at a counter is doing the
// same thing as a clerk taking one at a desk.
//
// What the phone genuinely needs that a browser does not is only this:
//
// **Everything for the day, in one request.** A browser can fetch eight things as the person
// clicks around, because the person is sitting in a signal. A phone has one moment — usually
// the depot, usually in a hurry — to take the whole day with it. Eight requests on a weak line
// is eight chances to end up holding half a day, and a rep who cannot tell which half.
//
// **A way to say what it is still carrying.** Not the work itself: counts. When a rep says "I
// did all that and it never arrived", somebody needs to be able to answer from evidence —
// whether the phone ever reached us, when, and what it still had.
import { Controller, Get, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import crypto from 'node:crypto';
import { access, fail, scoped } from './core.js';
import { body, id, mutate, text } from './access.controller.js';
import { bootstrapFor, devicesSeen, recordHeartbeat } from '../../../packages/schema/device-db.mjs';
import {
  kycRequired,
  outstandingFor,
  schemesFor,
  tradeSettings,
} from '../../../packages/schema/trade-db.mjs';
import { adherenceFor, findPlan, planSettings } from '../../../packages/schema/tour-db.mjs';
import { monthSpan } from '../../../packages/engines/tour-plan.mjs';
import {
  callableCustomer,
  customerHistory,
  visitFormFor,
  visitSettings,
} from '../../../packages/schema/visit-db.mjs';
import {
  attendanceSettings,
  registerFor,
  repForUser,
  todayFor,
} from '../../../packages/schema/attendance-db.mjs';
import { OUTBOX_KINDS } from '../../../packages/engines/sync-queue.mjs';

// How far back a shop's history reaches on the phone. A rep wants "when was I last here and
// what happened", not an audit trail; a quarter covers the longest visit norm there is.
const HISTORY_DAYS = 90;

@Controller('api')
export class ReachDeviceController {
  // ---------- Taking the day with you ----------

  @Get('reach/device/day') async day(@Req() req: Request) {
    // A rep marks their own attendance, so this is the right to be in the field at all. Each
    // thing the payload carries is behind the permission that governs it, below: a rep without
    // `reach.order` gets no price list, because they are not going to take an order.
    const actor = await access(req, 'reach.attend');
    return scoped(actor.tenant_id, async (db) => {
      const rep = await repForUser(db, actor.id);
      if (!rep)
        fail(
          404,
          'NOT_A_FIELD_REP',
          'This login is not linked to a field rep, so there is no round to load.',
        );

      const attendance = await attendanceSettings(db);
      const on =
        req.query.date === undefined
          ? await todayFor(db, attendance)
          : isoDay(req.query.date, 'Date');

      const loaded = await bootstrapFor(db, { repId: rep!.id, workDate: on });
      if (!loaded) fail(404, 'RECORD_NOT_FOUND', 'That field rep was not found.');

      const may = (right: string) => actor.permissions.includes(right);

      // The visit form as it stands now, one per kind of shop on the round. It travels with the
      // day because a rep cannot be asked to fill in questions the phone could not download, and
      // it is keyed by customer type because that is how the form is actually configured.
      const types = [...new Set(loaded!.stops.map((s: any) => s.type_id))];
      const forms: Record<string, unknown> = {};
      if (may('reach.visit'))
        for (const typeId of types) forms[typeId as string] = await visitFormFor(db, typeId);
      const visits = may('reach.visit') ? await visitSettings(db) : null;

      // RCH-9: the shelf sheet, which is the same price list read for a different purpose. A
      // shelf audit counts nothing and charges nothing, so the rate and the tax do not travel
      // with it — holding `reach.stock` never discloses what a shop pays. One query, two views.
      const shelf = may('reach.stock')
        ? loaded!.prices.map((p: any) => ({
            type_id: p.type_id,
            item_id: p.item_id,
            item: p.item,
            item_name: p.item_name,
          }))
        : [];

      // The documents each kind of shop is asked for, so a rep standing at a counter without a
      // network still knows which certificate to photograph.
      const kyc: Record<string, unknown> = {};
      if (may('reach.kyc_collect'))
        for (const typeId of types) kyc[typeId as string] = await kycRequired(db, typeId);

      // The outstanding per shop, read through the one function that defines it. Not recomputed
      // on the phone and not reinvented in SQL here: one answer, from one place.
      let owing: Record<string, number> = {};
      if (may('reach.collect') || may('reach.order')) {
        const trade = await tradeSettings(db);
        for (const stop of loaded!.stops) {
          const owed = await outstandingFor(db, stop.customer_id, on, trade);
          owing[stop.customer_id] = owed.outstanding;
        }
      }

      // RCH-11. The scheme a rep can mention at the counter. The client's outlet screen calls it
      // "Scheme to pitch", and it is behind `reach.order` for the same reason the price list is:
      // a scheme is a discount, and what a shop can be offered is not something a rep who may
      // only audit shelves should be told.
      //
      // Only the schemes on items this round's price lists actually carry. A company with four
      // hundred live schemes should not send three hundred and ninety of them to a phone that
      // will visit one kind of shop.
      let schemes: unknown[] = [];
      if (may('reach.order')) {
        const onOffer = new Set(loaded!.prices.map((p: any) => String(p.item_id)));
        schemes = (await schemesFor(db, on)).filter((s: any) => onOffer.has(String(s.item_id)));
      }

      // RCH-11. Where the rep stands this month: the three figures the client's Today screen
      // draws as tiles. Not recomputed here — `adherenceFor` and `registerFor` are the same
      // functions the desk app reads, so the phone cannot disagree with the manager's screen
      // about the same rep's month. They are a month-to-date reading taken when the day was
      // fetched, which is what the screen says.
      let standing: Record<string, unknown> | null = null;
      const month = on.slice(0, 7);
      const span = monthSpan(month);
      if (may('reach.visit') && span) {
        const plan = await planSettings(db);
        const [adherence, register] = await Promise.all([
          adherenceFor(db, { repId: rep!.id, from: span.from, to: on }, plan),
          registerFor(db, { repId: rep!.id, from: span.from, to: on }, attendance),
        ]);
        const totals = (register?.totals ?? {}) as Record<string, number>;
        standing = {
          month,
          to: on,
          // Of the days that counted, how many were walked as planned.
          adherence_pct: adherence?.score ?? null,
          // Of the outlets the plan promised, how many were actually called on. This is the
          // design's "outlet strike".
          coverage_pct: adherence?.coverage ?? null,
          planned_outlets: adherence?.plannedOutlets ?? 0,
          visited_outlets: adherence?.visitedOutlets ?? 0,
          // A present day and a late day are both days the rep came to work.
          days_present: (totals.PRESENT ?? 0) + (totals.LATE ?? 0),
        };
      }

      // RCH-11. Whether there is an approved month behind today's round at all. Without this the
      // phone cannot tell "no shops today" from "nobody approved your plan", and those are the
      // same empty screen with two completely different answers for the rep.
      const plan = span ? await findPlan(db, { repId: rep!.id, month }) : null;

      return {
        ...loaded,
        prices: may('reach.order') ? loaded!.prices : [],
        shelf,
        schemes,
        standing,
        plan: plan ? { month, status: plan.status, version: plan.version } : null,
        kyc,
        forms,
        visit_settings: visits,
        outstanding: owing,
        // What this login may actually do, so the phone can hide what it cannot send rather than
        // letting a rep fill in a form that will be refused at six in the evening.
        permissions: OUTBOX_KINDS.filter((k) => may(k.permission)).map((k) => k.kind),
        // The server's clock, so a phone with a wrong date does not file a day against yesterday.
        server_date: on,
      };
    });
  }

  // ---------- RCH-11: one shop's own history ----------
  //
  // The client's outlet screen has a History button, and this is behind it. It is a route of its
  // own rather than part of the day for one reason: the day has to be small enough to arrive on
  // a weak line, and twelve shops' histories is twelve times the payload for something a rep
  // opens at perhaps one shop in ten.
  //
  // It is read as the signed-in rep and bounded two ways — a window of days and a row limit —
  // because a shop with four years of calls is not an answer on a handset.
  @Get('reach/device/customer/:customerId/history') async history(
    @Req() req: Request,
    @Param('customerId') customerId: string,
  ) {
    id(customerId);
    // `reach.visit` and not `reach.read`: this is a rep looking up the counter they are standing
    // in front of, which is part of calling on it. Reading other reps' rounds is a different
    // right and this route never offers it — there is no rep parameter to pass.
    const actor = await access(req, 'reach.visit');
    return scoped(actor.tenant_id, async (db) => {
      const rep = await repForUser(db, actor.id);
      if (!rep)
        fail(
          403,
          'NOT_A_FIELD_REP',
          'This login is not linked to a field rep, so it cannot look up a shop.',
        );
      const customer = await callableCustomer(db, customerId);
      if (!customer) fail(404, 'RECORD_NOT_FOUND', 'That customer was not found.');

      const settings = await visitSettings(db);
      const today = await todayFor(db, settings);
      const days = HISTORY_DAYS;
      const from = new Date(Date.parse(today + 'T00:00:00Z') - days * 86400000)
        .toISOString()
        .slice(0, 10);

      const { visits, skips } = await customerHistory(db, { customerId, from, limit: 30 });
      return {
        customer: {
          id: customer!.id,
          code: customer!.code,
          name: customer!.name,
          town: customer!.town,
          type: customer!.type,
          // The name, not just the code: a screen that tells a rep what a "DM-RET" is supposed
          // to see in a month is telling them nothing.
          type_name: customer!.type_name,
          // What a shop of this kind is supposed to see in a month, which is what makes a count
          // of visits mean anything. Calculated nowhere: it is the type's own norm.
          visit_norm_per_month: customer!.visit_norm_per_month ?? null,
        },
        from,
        days,
        visits,
        skips,
      };
    });
  }

  // ---------- What the phone is still carrying ----------

  @Post('reach/device/heartbeat') async heartbeat(@Req() req: Request) {
    const raw = body(req, ['device_ref', 'platform', 'app_version', 'queued', 'blocked']);
    const deviceRef = text(raw.device_ref, 'Device', 1, 80);
    const platform = raw.platform === undefined ? '' : text(raw.platform, 'Platform', 0, 40);
    const appVersion = raw.app_version === undefined ? '' : text(raw.app_version, 'Version', 0, 40);
    const count = (value: unknown, label: string) => {
      const n = Number(value ?? 0);
      if (!Number.isInteger(n) || n < 0 || n > 100000)
        fail(400, 'VALIDATION_ERROR', `${label} must be a whole number that is not negative.`);
      return n;
    };
    const queued = count(raw.queued, 'Queued');
    const blocked = count(raw.blocked, 'Blocked');

    return mutate(req, 'reach.attend', async (db, actor) => {
      const rep = await repForUser(db, actor.id);
      if (!rep) fail(404, 'NOT_A_FIELD_REP', 'This login is not linked to a field rep.');
      const row = await recordHeartbeat(db, actor.tenant_id, {
        id: crypto.randomUUID(),
        repId: rep!.id,
        deviceRef,
        platform,
        appVersion,
        queued,
        blocked,
      });
      // Deliberately not audited. A heartbeat is contact, not an action somebody took, and one
      // audit row per phone per few minutes would bury the record of real decisions.
      return { last_seen_at: row.last_seen_at, queued, blocked };
    });
  }

  // Who has been heard from. For the person answering "my day did not go in".
  @Get('reach/device/seen') async seen(@Req() req: Request) {
    const actor = await access(req, 'reach.read');
    return scoped(actor.tenant_id, async (db) => ({
      items: await devicesSeen(db, { limit: 100 }),
    }));
  }
}

function isoDay(value: unknown, label: string): string {
  const v = String(value ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v))
    fail(400, 'VALIDATION_ERROR', `${label} must be a date written as YYYY-MM-DD.`);
  return v;
}
