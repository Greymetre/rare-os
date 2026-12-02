// RCH-9: stock and display — what is on the shelf now.
//
// The client's `RepStock.html` exactly: the items this counter is sold, four answers against
// each, a shelf photo, one save. Three things are worth knowing before changing it.
//
// **The sheet comes down with the day.** `GET reach/device/day` carries it, because a rep in a
// market with no signal cannot fetch a price list. It carries no rates — a shelf audit charges
// nothing, and the server only sends rates to a rep who may take an order.
//
// **A partly answered shelf is allowed.** A rep interrupted halfway has still learned something
// true, and refusing to save it would teach them to answer at random. The count says how much of
// the shelf was covered.
//
// **Nothing is judged here.** Which answers are allowed is `packages/engines/stock.mjs`, and the
// route checks them again against the price list of the day. The phone decides nothing.

import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';
import {
  photo as photoPayload,
  stockCheck as stockPayload,
} from '../../../../packages/engines/field-payloads.mjs';
import { stateLabel, STOCK_STATES } from '../../../../packages/engines/stock.mjs';
import { takePhoto } from '../../src/device';
import { useField } from '../../src/state';
import { colour, space } from '../../src/theme';
import { Big, Body, Card, Choice, Heading, Screen, Soft, Title } from '../../src/ui';

export default function Shelf() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { day, push, flush, openVisitFor, lang, words } = useField();
  // RCH-11: the four answers in the rep's own language, from the one catalogue.
  const ANSWERS = STOCK_STATES.map((id: string) => ({ id, name: stateLabel(id, lang) }));
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [shot, setShot] = useState<{ uri: string; name: string; contentType: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const stop = day?.stops.find((s) => s.customer_id === id);
  if (!day || !stop)
    return (
      <Screen>
        <Title>Stock and display</Title>
        <Card>
          <Body>This shop is not on today&apos;s round.</Body>
        </Card>
      </Screen>
    );

  const sheet = day.shelf.filter((s) => s.type_id === stop.type_id);
  const answered = Object.keys(answers).length;
  const gaps = Object.values(answers).filter((a) => a === 'NOT_KEPT').length;
  const out = Object.values(answers).filter((a) => a === 'OUT').length;

  const addPhoto = async () => {
    const taken = await takePhoto('shelf.jpg');
    if (taken) setShot(taken);
  };

  const save = async () => {
    if (!answered) return;
    setBusy(true);
    try {
      // The photo goes first so the audit can name it. A refused camera is simply no photo:
      // the shelf is still worth recording and the server does not ask for one.
      let fileId: string | null = null;
      if (shot) {
        const uploaded = await push(
          'file.upload',
          photoPayload({ purpose: 'shelf', name: shot.name }),
          'Shelf photo',
          { fileUri: shot.uri, contentType: shot.contentType },
        );
        fileId = uploaded.localId;
      }
      const visit = openVisitFor(stop.customer_id);
      await push(
        'stock.check',
        stockPayload({
          customerId: stop.customer_id,
          visitId: visit?.id ?? null,
          fileId,
          lines: Object.entries(answers).map(([itemId, state]) => ({
            item_id: itemId,
            state,
          })),
        }),
        `Shelf at ${stop.name}`,
      );
      void flush();
      router.back();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <View style={{ gap: space.xs }}>
        <Title>{stop.name}</Title>
        <Soft>what is on the shelf now</Soft>
      </View>

      {sheet.length === 0 ? (
        <Card>
          <Body>
            No items are priced for this kind of shop, so there is no shelf to audit here.
          </Body>
        </Card>
      ) : null}

      {sheet.map((item) => (
        <Card key={item.item_id}>
          <Heading>{item.item_name}</Heading>
          <Soft>{item.item}</Soft>
          <Choice
            label=""
            options={ANSWERS}
            value={answers[item.item_id] ?? null}
            onChange={(state) => setAnswers((a) => ({ ...a, [item.item_id]: state }))}
          />
        </Card>
      ))}

      {sheet.length ? (
        <Card>
          <Heading>Display check</Heading>
          <Soft>{shot ? '1 shelf photo' : 'No photo yet. One is enough, and it is optional.'}</Soft>
          <Big
            label={shot ? words('do.photo_again') : words('do.shelf_photo')}
            onPress={() => void addPhoto()}
            tone="quiet"
            testID="shelf-photo"
          />
        </Card>
      ) : null}

      {answered ? (
        <Card style={{ borderColor: gaps ? colour.waiting : colour.line }}>
          <Soft testID="shelf-count">
            {`${answered} of ${sheet.length} answered · ${out} out of stock · ${gaps} not kept`}
          </Soft>
          {gaps ? (
            <Soft>Anything not kept is read back as a range gap. Nothing is stored.</Soft>
          ) : null}
        </Card>
      ) : null}

      <Big
        label={busy ? words('busy.saving') : words('do.save_shelf')}
        onPress={() => void save()}
        disabled={!answered || busy}
        testID="save-shelf"
      />
      <Soft>Saved on the phone first. It goes up with the rest of the day.</Soft>
    </Screen>
  );
}
