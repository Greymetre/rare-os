// RCH-8: what the whole app shares — the day downloaded before the rep left coverage, the
// outbox, and the four moments when sending is attempted.
//
// The shape of this file follows from one decision, taken everywhere: **the rep's tap is the
// event, and the network is an afterthought.** Every action writes to SQLite and returns.
// Nothing awaits a response. The queue sends when it can, and the only place the network is ever
// mentioned to the rep is the bar across the top, which says how much is still on the phone.
//
// That is why there is no spinner anywhere in this app and no dialog that says "could not reach
// the server". Not reaching the server is the normal state of this app.
//
// The four moments: when the app opens, when the phone says the network came back, when the rep
// asks, and on a slow timer while anything is waiting.

import * as Network from 'expo-network';
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { queueItem, unseenByServer } from '../../../packages/engines/sync-queue.mjs';
import { alertBadge, alertsFrom, type Alert } from '../../../packages/engines/alerts.mjs';
import { isLanguage, say } from '../../../packages/engines/words.mjs';
import { accessToken, isSignedIn, signOut as forgetTokens } from './auth';
import {
  allItems,
  clearDay,
  forgetSettled,
  nextSeq,
  putItems,
  readDay,
  readSetting,
  writeDay,
  writeSetting,
  type Queued,
} from './db';
import { clientRef, deviceRef, localId } from './device';
import { fetchDay, heartbeat, syncOnce, type SyncOutcome } from './sync';

// ---------------------------------------------------------------------------
// The day, as `GET reach/device/day` sends it
// ---------------------------------------------------------------------------

export type Stop = {
  customer_id: string;
  sequence: number;
  code: string;
  name: string;
  town: string;
  status: string;
  type_id: string;
  type: string;
  type_name: string;
  checkin_radius_m: number | null;
  latitude: number | null;
  longitude: number | null;
  beat: string;
  // RCH-11. Four things the client's outlet screen asks for and the first build could not
  // answer: the shop's number, what the plan sent the rep here to do, what a counter of this
  // kind is supposed to see in a month, and what a real call at one takes.
  phone: string;
  objective: string;
  visit_norm_per_month: number | null;
  min_visit_minutes: number | null;
};

// RCH-11. A scheme the rep can mention at the counter. It arrives only with `reach.order`,
// because what a shop can be offered is a price, not a shelf fact.
export type Scheme = {
  id: string;
  code: string;
  item_id: string;
  min_quantity: string | number;
  discount_pct: string | number;
  free_quantity: string | number;
  from_date: string;
  to_date: string | null;
};

// RCH-11. Where the rep stands this month, as the desk app reads it. Taken when the day was
// downloaded, which is what the screen says.
export type Standing = {
  month: string;
  to: string;
  adherence_pct: number | null;
  coverage_pct: number | null;
  planned_outlets: number;
  visited_outlets: number;
  days_present: number;
};

export type Price = {
  type_id: string;
  item_id: string;
  item: string;
  item_name: string;
  unit: string;
  rate: number;
  gst_pct: number;
};

// RCH-9: the shelf sheet. The same price list the order screen reads, with the rate and the tax
// deliberately absent — a shelf audit counts nothing and charges nothing, and the server does not
// send them unless the rep may take an order.
export type ShelfItem = {
  type_id: string;
  item_id: string;
  item: string;
  item_name: string;
};

// RCH-9: the documents a kind of shop is asked for, so the rep knows what to photograph without
// a network. `requirement` is the company's own letter for must-have against nice-to-have.
export type KycAsk = {
  id: string;
  code: string;
  name: string;
  number_check: string;
  valid_months: number | null;
  requirement: string;
};

// A question on the check-out report, in the shape `customerForm` builds and `validateAnswers`
// reads back. `descriptor` is the validator's own view of the field and the phone does not touch
// it — the server validates, and a second opinion here would be a second definition.
export type FormField = {
  field_key: string;
  label: string;
  section: string;
  order: number;
  input: string;
  help: string;
  required: boolean;
  choices: string[];
};

export type Day = {
  date: string;
  server_date: string;
  rep: { id: string; code: string; name: string; hq_town: string | null; grade: string | null };
  work_types: { id: string; code: string; name: string; needs_location: boolean }[];
  stops: Stop[];
  prices: Price[];
  shelf: ShelfItem[];
  kyc: Record<string, KycAsk[]>;
  day: { id: string; version: number; start_time: string | null; end_time: string | null } | null;
  open_visits: {
    id: string;
    customer_id: string;
    version: number;
    client_ref: string;
    checked_in_at: string;
  }[];
  forms: Record<string, FormField[] | null>;
  outstanding: Record<string, number>;
  permissions: string[];
  // RCH-11
  schemes: Scheme[];
  standing: Standing | null;
  plan: { month: string; status: string; version: number } | null;
  // What the server already has for today. The phone adds what it is still carrying on top of
  // these rather than working the day out from its own outbox, which held seven days of history
  // and so counted yesterday's call at the same shop as today's.
  visited: string[];
  skipped: { customer_id: string; reason: string }[];
};

type Shared = {
  ready: boolean;
  signedIn: boolean;
  day: Day | null;
  items: Queued[];
  outcome: SyncOutcome | null;
  may: (kind: string) => boolean;
  push: (
    kind: string,
    payload: Record<string, unknown>,
    label: string,
    extra?: Partial<Queued>,
  ) => Promise<Queued>;
  flush: (now?: boolean) => Promise<void>;
  refreshDay: () => Promise<void>;
  reload: () => Promise<void>;
  signedOut: () => Promise<void>;
  setSignedIn: (value: boolean) => void;
  openVisitFor: (customerId: string) => { id: string; version: number } | null;
  // RCH-11. Whether the phone currently believes it has a line. It is only ever used to say
  // things differently, never to refuse anything: every write goes to the queue either way.
  online: boolean;
  // Today's round as both sides know it: the server's record, plus whatever this phone is still
  // carrying. Reading, not deciding — the rules live in `visit.mjs` and `alerts.mjs`.
  visitsToday: { customer_id: string }[];
  skipsToday: { customer_id: string; reason: string }[];
  alerts: Alert[];
  badge: number;
  // RCH-11. The work the server's own answer for this day cannot already include. Every screen
  // that adds "and what this phone is still carrying" on top of the day must read this and not
  // the whole outbox, which holds seven days of settled work.
  workSinceDay: Queued[];
  // RCH-11. The language the rep reads in, and the one function that turns a key into a word.
  // It belongs to the rep rather than to the session, so signing out does not forget it.
  lang: string;
  setLang: (lang: string) => Promise<void>;
  words: (key: string) => string;
};

const Ctx = createContext<Shared | null>(null);

export function useField(): Shared {
  const shared = useContext(Ctx);
  if (!shared) throw Error('useField used outside the provider');
  return shared;
}

export function FieldProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  const [day, setDay] = useState<Day | null>(null);
  const [items, setItems] = useState<Queued[]>([]);
  const [outcome, setOutcome] = useState<SyncOutcome | null>(null);
  // RCH-11. Optimistic to begin with: assuming there is a line and being wrong costs one
  // failed request, while assuming there is none and being wrong tells a rep their work is
  // stuck when it is not.
  const [online, setOnline] = useState(true);
  // English until storage says otherwise. Reading it is one query and happens with the rest of
  // the opening sequence; starting in Hindi and flipping to English would be worse than the
  // other way round.
  const [lang, setLangState] = useState('en');
  // When the day in hand was answered by the server. Anything made after this moment is work
  // that answer could not have known about.
  const [dayFetchedAt, setDayFetchedAt] = useState(0);

  const reload = useCallback(async () => {
    setItems(await allItems());
  }, []);

  const flush = useCallback(
    async (now = false) => {
      // While plainly offline, a push must not burn an attempt: each failure lengthens the
      // backoff, and a day's work queued out of coverage would otherwise arrive at six in the
      // evening several minutes deep in a wait nobody asked for. A rep's explicit tap always
      // goes through.
      const state = await Network.getNetworkStateAsync().catch(() => null);
      if (state && state.isConnected !== undefined) setOnline(Boolean(state.isConnected));
      if (state && state.isConnected === false && !now) {
        await reload();
        return;
      }
      const result = await syncOnce({ ignoreBackoff: now });
      setOutcome(result);
      if (result.needsSignIn) setSignedIn(false);
      await reload();
    },
    [reload],
  );

  const push = useCallback(
    async (
      kind: string,
      payload: Record<string, unknown>,
      label: string,
      extra: Partial<Queued> = {},
    ): Promise<Queued> => {
      // The sequence comes from storage, not from React state. Two pushes inside one handler —
      // a photo and the check-in that carries it — would otherwise be given the same number and
      // the queue would have no way to tell which the rep did first.
      const seq = await nextSeq();
      const item = {
        ...queueItem({
          kind,
          payload,
          localId: extra.localId ?? localId(),
          clientRef: clientRef(),
          seq,
        }),
        label,
        ...extra,
      } as Queued & { label: string };
      await putItems([item]);
      await reload();
      return item;
    },
    [reload],
  );

  const refreshDay = useCallback(async () => {
    const fresh = await fetchDay<Day>();
    if (fresh) {
      const at = Date.now();
      await writeDay('today', fresh);
      await writeDay('today.answeredAt', at);
      setDay(fresh);
      setDayFetchedAt(at);
      return;
    }
    // No line. What is already saved is the right thing to show — a perfectly good round should
    // not be replaced by an error because a tower was busy.
    const saved = await readDay<Day>('today');
    if (saved) {
      setDay(saved);
      setDayFetchedAt((await readDay<number>('today.answeredAt')) ?? 0);
    }
  }, []);

  const signedOut = useCallback(async () => {
    await forgetTokens();
    await clearDay();
    setDay(null);
    setSignedIn(false);
    // The outbox is deliberately left alone. Unsent work belongs to the rep, not to the session.
    await reload();
  }, [reload]);

  // ---------- Opening ----------
  useEffect(() => {
    (async () => {
      const chosen = await readSetting('language');
      if (chosen && isLanguage(chosen)) setLangState(chosen);
      const saved = await readDay<Day>('today');
      if (saved) {
        setDay(saved);
        setDayFetchedAt((await readDay<number>('today.answeredAt')) ?? 0);
      }
      await reload();
      const already = await isSignedIn();
      setSignedIn(already);
      setReady(true);
      if (!already) return;
      // A token this app can use means the server is reachable, which is the only safe moment to
      // ask for a fresh day.
      try {
        if (await accessToken()) await refreshDay();
      } catch {
        setSignedIn(false);
        return;
      }
      await forgetSettled();
      await flush();
      void heartbeat(await deviceRef());
    })();
    // Runs once, on open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------- The network coming back ----------
  useEffect(() => {
    if (!signedIn) return;
    const subscription = Network.addNetworkStateListener((state) => {
      if (state.isConnected !== undefined) setOnline(Boolean(state.isConnected));
      // `now` on purpose: the thing the backoff was waiting out has just ended, so the wait is
      // no longer meaningful.
      if (state.isConnected) void flush(true);
    });
    return () => subscription.remove();
  }, [signedIn, flush]);

  // ---------- A slow timer, only while something is waiting ----------
  useEffect(() => {
    if (!signedIn) return;
    const waiting = items.some((i) => i.state === 'QUEUED');
    if (!waiting) return;
    const timer = setInterval(() => void flush(), 30_000);
    return () => clearInterval(timer);
  }, [signedIn, items, flush]);

  const may = useCallback(
    (kind: string) => (day?.permissions ?? []).includes(kind),
    [day?.permissions],
  );

  // Where "today" begins, as a fallback for a day saved by a version that did not record when it
  // was answered. Work made before the day the payload is for cannot belong to it.
  const workSinceDay = useMemo(() => {
    const dayStart = day?.server_date ? Date.parse(day.server_date + 'T00:00:00') : 0;
    return unseenByServer(items, { since: dayFetchedAt || dayStart || 0 }) as Queued[];
  }, [items, dayFetchedAt, day?.server_date]);

  // An open visit for a shop: either one the server already knows about, or a check-in still on
  // the phone that nothing has checked out yet. The second case is what lets a rep take an order
  // at a shop whose check-in has not left the handset.
  const openVisitFor = useCallback(
    (customerId: string) => {
      // RCH-11: `workSinceDay`, not the whole outbox. A check-in from an earlier day is settled
      // work the server has already accounted for; reading it here re-opened yesterday's call
      // on this morning's round.
      const queuedCheckIn = workSinceDay.find(
        (i) =>
          i.kind === 'visit.checkin' &&
          i.payload.customer_id === customerId &&
          !workSinceDay.some(
            (c) => c.kind === 'visit.checkout' && c.payload.visit_id === i.localId,
          ),
      );
      if (queuedCheckIn)
        return {
          id: queuedCheckIn.serverId ?? queuedCheckIn.localId,
          version: 1,
        };
      const open = (day?.open_visits ?? []).find((v) => v.customer_id === customerId);
      return open ? { id: open.id, version: open.version } : null;
    },
    [workSinceDay, day?.open_visits],
  );

  // ---------- RCH-11: today's round, from both sides ----------
  //
  // The server's own record of today is the authority; this phone's queue is what has not
  // reached it yet. A queued item is only counted for a shop that is actually on today's round,
  // which is what keeps a stale item from an earlier day out of today's arithmetic.
  const onRound = useMemo(
    () => new Set((day?.stops ?? []).map((s) => s.customer_id)),
    [day?.stops],
  );

  const visitsToday = useMemo(() => {
    const ids = new Set(day?.visited ?? []);
    for (const item of workSinceDay)
      if (item.kind === 'visit.checkin') {
        const who = String(item.payload.customer_id ?? '');
        if (onRound.has(who)) ids.add(who);
      }
    return [...ids].map((customer_id) => ({ customer_id }));
  }, [day?.visited, workSinceDay, onRound]);

  const skipsToday = useMemo(() => {
    const byCustomer = new Map<string, string>();
    for (const skip of day?.skipped ?? []) byCustomer.set(skip.customer_id, skip.reason);
    for (const item of workSinceDay)
      if (item.kind === 'visit.skip') {
        const who = String(item.payload.customer_id ?? '');
        if (onRound.has(who)) byCustomer.set(who, String(item.payload.reason ?? 'OTHER'));
      }
    return [...byCustomer].map(([customer_id, reason]) => ({ customer_id, reason }));
  }, [day?.skipped, workSinceDay, onRound]);

  // The inbox. Worked out from what is already here, every time, so an alert that has stopped
  // being true has stopped existing and there is nothing to mark as read.
  const alerts = useMemo<Alert[]>(
    () =>
      alertsFrom({
        day,
        visits: visitsToday,
        skips: skipsToday,
        queue: {
          waiting: items.filter((i) => i.state === 'QUEUED').length,
          blocked: items.filter((i) => i.state === 'BLOCKED').length,
        },
        online,
        lang,
      }),
    [day, visitsToday, skipsToday, items, online, lang],
  );
  const badge = useMemo(() => alertBadge(alerts), [alerts]);

  const setLang = useCallback(async (next: string) => {
    if (!isLanguage(next)) return;
    await writeSetting('language', next);
    setLangState(next);
  }, []);

  // One call a screen makes instead of holding a string. A key it does not know comes back as
  // itself, which is a bug somebody can read out over the phone.
  const words = useCallback((key: string) => say(key, lang), [lang]);

  const shared = useMemo<Shared>(
    () => ({
      ready,
      signedIn,
      day,
      items,
      outcome,
      may,
      push,
      flush,
      refreshDay,
      reload,
      signedOut,
      setSignedIn,
      openVisitFor,
      online,
      visitsToday,
      skipsToday,
      alerts,
      badge,
      workSinceDay,
      lang,
      setLang,
      words,
    }),
    [
      ready,
      signedIn,
      day,
      items,
      outcome,
      may,
      push,
      flush,
      refreshDay,
      reload,
      signedOut,
      openVisitFor,
      online,
      visitsToday,
      skipsToday,
      alerts,
      badge,
      workSinceDay,
      lang,
      setLang,
      words,
    ],
  );

  return <Ctx.Provider value={shared}>{children}</Ctx.Provider>;
}
