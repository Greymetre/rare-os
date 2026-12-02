// RCH-8/RCH-11: the outlet screen — one shop, and everything the rep can do standing in front
// of it.
//
// RCH-8 built this as a check-in button and a list of actions. The client's own design
// (`RepOutlet.html`) asks for more, and the extra is not decoration: it is the difference between
// a rep who knows why they are at this counter and a rep who is reading a name off a list.
//
//   * **Navigate and Call** — the coordinates were already travelling with the day and the
//     shop's number now does too. Both hand off to the phone's own apps, which is the only
//     sensible thing to do with a map or a dial pad.
//   * **Why it's on today's plan** — the objective the plan recorded for this day, the stop's
//     place in the round, and what a counter of this kind is supposed to see in a month.
//   * **How far away you are, before you check in** — measured here by `fenceVerdict`, which is
//     the same function the server uses when it writes the visit down. The phone and the server
//     cannot disagree about it, because it is one function.
//   * **Skip with a reason** — the button the design has always had and the build had nowhere to
//     put. A shop nobody explains is a hole in the round that the rep gets blamed for.
//
// Check in first. Everything else needs an open visit, because that is what the server's own
// rules say: an order may carry a visit, a check-out must have one. Three things carry no visit
// at all, each because its table has no column for one — a collection, a collected document and
// a tag. A shelf audit does carry one, and is the only kind that waits for two things: the call
// and its own photo.

import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Linking, View } from 'react-native';
import {
  checkIn as checkInPayload,
  photo as photoPayload,
} from '../../../../packages/engines/field-payloads.mjs';
import { fenceVerdict, SKIP_LABELS } from '../../../../packages/engines/visit.mjs';
import { takePhoto, whereAmI, type Fix } from '../../src/device';
import { useField } from '../../src/state';
import { colour, space } from '../../src/theme';
import { Big, Body, Card, Heading, Row, Screen, Soft, Title } from '../../src/ui';

export default function Stop() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { day, workSinceDay, push, flush, may, openVisitFor, skipsToday, words } = useField();
  const [busy, setBusy] = useState(false);
  // Where the phone thinks it is. Asked for once when the screen opens, so the rep can see how
  // far from the shop they are *before* they commit to a check-in rather than reading it in a
  // message afterwards. A phone that will not say is not an error here: the screen says so and
  // the check-in is never blocked.
  const [fix, setFix] = useState<Fix | null>(null);
  const [fixAsked, setFixAsked] = useState(false);

  const stop = day?.stops.find((s) => s.customer_id === id);

  useEffect(() => {
    if (!stop) return;
    (async () => {
      setFix(await whereAmI());
      setFixAsked(true);
    })();
    // Once per shop opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stop?.customer_id]);

  if (!day || !stop)
    return (
      <Screen>
        <Title>Shop</Title>
        <Card>
          <Body>This shop is not on today&apos;s round.</Body>
        </Card>
      </Screen>
    );

  const visit = openVisitFor(stop.customer_id);
  const owed = day.outstanding[stop.customer_id] ?? 0;
  const closed = workSinceDay.some(
    (c) =>
      c.kind === 'visit.checkout' &&
      (c.payload.visit_id === visit?.id || (visit && c.payload.visit_id === visit.id)),
  );
  const skipped = skipsToday.find((s) => s.customer_id === stop.customer_id);

  // The distance, by the server's own rule. `known: false` means the shop has never been tagged
  // or this phone could not get a fix — reported as unknown, never as a breach.
  const fence = fenceVerdict({
    customer: stop,
    at: fix,
    radius: stop.checkin_radius_m,
  });

  // The schemes on this round's price list, for this kind of shop. Only with `reach.order`: a
  // scheme is a discount, and what a shop may be offered is not a shelf fact.
  const typePrices = new Set(
    day.prices.filter((p) => p.type_id === stop.type_id).map((p) => p.item_id),
  );
  const schemes = (day.schemes ?? []).filter((s) => typePrices.has(s.item_id));
  const nameOf = (itemId: string) =>
    day.prices.find((p) => p.item_id === itemId)?.item_name ?? itemId;

  const arrive = async () => {
    setBusy(true);
    try {
      const here = fix ?? (await whereAmI());
      // A photo of the shelf, not of the rep. `shelf` has been an allowed purpose since RCH-0
      // and this is what it was for. Optional: a refused camera is no photo, never a lost call.
      const shelf = await takePhoto('shelf.jpg');
      let fileId: string | null = null;
      if (shelf) {
        const shot = await push(
          'file.upload',
          photoPayload({ purpose: 'shelf', name: shelf.name }),
          'Photo',
          {
            fileUri: shelf.uri,
            contentType: shelf.contentType,
          },
        );
        fileId = shot.localId;
      }
      await push(
        'visit.checkin',
        checkInPayload({ customerId: stop.customer_id, fix: here, fileId }),
        'Check-in at ' + stop.name,
      );
      void flush();
    } finally {
      setBusy(false);
    }
  };

  // Written out rather than built from a string: expo-router's typed routes check the literal,
  // and `'/stop/' + where` is only a string to the compiler, so a typo would reach a rep.
  const ROUTES = {
    order: '/stop/order',
    stock: '/stop/stock',
    collect: '/stop/collect',
    kyc: '/stop/kyc',
    tag: '/stop/tag',
    close: '/stop/close',
    skip: '/stop/skip',
    history: '/stop/history',
  } as const;
  const go = (where: keyof typeof ROUTES) =>
    router.push({ pathname: ROUTES[where], params: { id: stop.customer_id } });

  // Handed to the phone's own apps. A map and a dial pad are not things to reimplement, and a
  // rep already knows how to use the ones they have.
  const navigate = () => {
    if (stop.latitude === null || stop.longitude === null) return;
    const label = encodeURIComponent(stop.name);
    void Linking.openURL(
      `geo:${stop.latitude},${stop.longitude}?q=${stop.latitude},${stop.longitude}(${label})`,
    ).catch(() => Linking.openURL(`https://maps.apple.com/?q=${stop.latitude},${stop.longitude}`));
  };
  const call = () => {
    if (!stop.phone) return;
    void Linking.openURL(`tel:${stop.phone.replace(/[^\d+]/g, '')}`);
  };

  return (
    <Screen>
      <View style={{ gap: space.xs }}>
        <Title>{stop.name}</Title>
        <Soft>{[stop.code, stop.town, stop.type_name].filter(Boolean).join(' · ')}</Soft>
      </View>

      <View style={{ flexDirection: 'row', gap: space.sm }}>
        {stop.latitude !== null ? (
          <View style={{ flex: 1 }}>
            <Big label={words('do.navigate')} onPress={navigate} tone="quiet" testID="navigate" />
          </View>
        ) : null}
        {stop.phone ? (
          <View style={{ flex: 1 }}>
            <Big label={words('do.call')} onPress={call} tone="quiet" testID="call" />
          </View>
        ) : null}
        <View style={{ flex: 1 }}>
          <Big
            label={words('do.history')}
            onPress={() => go('history')}
            tone="quiet"
            testID="to-history"
          />
        </View>
      </View>

      <Card>
        <Heading>Why it is on today&apos;s round</Heading>
        <Row
          title={`Stop ${stop.sequence} of ${day.stops.length}`}
          note={stop.beat ? `${stop.beat} beat` : undefined}
        />
        {stop.objective ? <Row title={stop.objective} note="What the plan asks for today" /> : null}
        {stop.visit_norm_per_month ? (
          <Soft>
            {`A ${stop.type_name} is planned for ${stop.visit_norm_per_month} ${
              stop.visit_norm_per_month === 1 ? 'visit' : 'visits'
            } a month.`}
          </Soft>
        ) : null}
      </Card>

      {owed > 0 ? (
        <Card style={{ borderColor: colour.waiting }}>
          <Heading>{'₹' + owed.toLocaleString('en-IN') + ' owing'}</Heading>
          <Soft>As it stood when this phone last had a network.</Soft>
        </Card>
      ) : null}

      {schemes.length ? (
        <Card>
          <Heading>{schemes.length === 1 ? 'Scheme to pitch' : 'Schemes to pitch'}</Heading>
          {schemes.map((s) => (
            <Row
              key={s.id}
              title={nameOf(s.item_id)}
              note={`${s.code} · from ${Number(s.min_quantity)} units${
                Number(s.discount_pct) > 0 ? ` · ${Number(s.discount_pct)}% off` : ''
              }${Number(s.free_quantity) > 0 ? ` · ${Number(s.free_quantity)} free` : ''}`}
            />
          ))}
        </Card>
      ) : null}

      {skipped && !visit ? (
        <Card style={{ borderColor: colour.waiting }}>
          <Heading>Recorded as not called on</Heading>
          <Soft>
            {SKIP_LABELS[skipped.reason as keyof typeof SKIP_LABELS] ?? skipped.reason}. You can
            still check in if you get in later — the visit is what counts.
          </Soft>
        </Card>
      ) : null}

      {!visit ? (
        <Card>
          <Heading>Check in</Heading>
          {stop.latitude === null ? (
            <Soft>This shop has no location on file, so the distance will not be measured.</Soft>
          ) : !fixAsked ? (
            <Soft>Finding where you are…</Soft>
          ) : fence.known ? (
            <Soft testID="distance">
              {`${fence.distance_m} m from the shop's saved pin` +
                (fix?.accuracy_m ? ` · your fix is accurate to ${fix.accuracy_m} m` : '') +
                (fence.out_of_fence
                  ? '. Further than this shop allows — it is recorded and flagged, never refused.'
                  : '. Inside the shop’s own radius.')}
            </Soft>
          ) : (
            <Soft>
              This phone could not find your location. The call is still recorded, with the distance
              left unknown.
            </Soft>
          )}
          <Big
            label={busy ? words('busy.checking_in') : words('do.check_in')}
            onPress={() => void arrive()}
            disabled={busy || !may('visit.checkin')}
            testID="check-in"
          />
          {may('visit.skip') ? (
            <Big
              label={words('do.skip')}
              onPress={() => go('skip')}
              tone="quiet"
              testID="to-skip"
            />
          ) : null}
          {!may('visit.checkin') ? <Soft>You do not have the right to record visits.</Soft> : null}
        </Card>
      ) : closed ? (
        <Card>
          <Heading>Call closed</Heading>
          <Soft>Checked out. Anything still unsent is in the queue.</Soft>
        </Card>
      ) : (
        <>
          <Card>
            <Heading>Checked in</Heading>
            <Row title="What you can do here" note="Each one is saved on the phone first" />
          </Card>
          {may('order.place') ? (
            <Big label={words('do.order')} onPress={() => go('order')} testID="to-order" />
          ) : null}
          {may('stock.check') ? (
            <Big
              label={words('do.stock')}
              onPress={() => go('stock')}
              tone="quiet"
              testID="to-stock"
            />
          ) : null}
          {may('receipt.collect') ? (
            <Big
              label={words('do.collect')}
              onPress={() => go('collect')}
              tone="quiet"
              testID="to-collect"
            />
          ) : null}
          {may('kyc.collect') ? (
            <Big label={words('do.kyc')} onPress={() => go('kyc')} tone="quiet" testID="to-kyc" />
          ) : null}
          {may('outlet.tag') ? (
            <Big
              label={stop.latitude === null ? words('do.tag') : words('do.retag')}
              onPress={() => go('tag')}
              tone="quiet"
              testID="to-tag"
            />
          ) : null}
          {may('visit.checkout') ? (
            <Big
              label={words('do.check_out')}
              onPress={() => go('close')}
              tone="quiet"
              testID="to-close"
            />
          ) : null}
        </>
      )}
    </Screen>
  );
}
