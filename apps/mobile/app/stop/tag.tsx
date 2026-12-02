// RCH-9: tagging where the shop actually is.
//
// A beat is built from a list that came out of a spreadsheet, and a good share of those shops
// have no location at all or one that is a street away. A rep standing at the counter is the
// only person who can fix that, which is why this is on the phone.
//
// It used to need `reach.manage` — the whole field-master edit. It now needs `reach.tag`, which
// is this act and nothing else. What it still cannot do is **decide**: a shop that has moved far
// enough goes to the approval queue behind `reach.approve`, exactly as it did from the desk. The
// rep tags; somebody else accepts the move.
//
// `source` is `DEVICE` and the accuracy travels with it. That is the opposite of a collection,
// which has no column for an accuracy at all — two routes, two rules, both deliberate.

import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { tagOutlet as tagPayload } from '../../../../packages/engines/field-payloads.mjs';
import { whereAmI } from '../../src/device';
import { useField } from '../../src/state';
import { colour } from '../../src/theme';
import { Big, Body, Card, Field, Heading, Screen, Soft, Title } from '../../src/ui';

export default function Tag() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { day, push, flush, words } = useField();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  // Found while running this on a handset: with no fix the button did its work — nothing — and
  // said nothing, which is the one thing this app is built not to do. A rep taps, waits, taps
  // again, and decides the app is broken.
  const [problem, setProblem] = useState('');

  const stop = day?.stops.find((s) => s.customer_id === id);
  if (!day || !stop)
    return (
      <Screen>
        <Title>Where the shop is</Title>
        <Card>
          <Body>This shop is not on today&apos;s round.</Body>
        </Card>
      </Screen>
    );

  const known = stop.latitude !== null && stop.longitude !== null;

  const save = async () => {
    setBusy(true);
    setProblem('');
    try {
      const fix = await whereAmI();
      // No fix, nothing to send. The server refuses a tag without coordinates, and queuing one
      // would only block the item later, out of sight of the rep who made it. The rep is told
      // so here, because a button that silently does nothing is worse than a refusal.
      if (!fix || fix.latitude === null || fix.longitude === null) {
        setProblem(
          'This phone could not find your location. Step outside or where there is more sky, ' +
            'then try again. Nothing was sent.',
        );
        return;
      }
      await push(
        'outlet.tag',
        tagPayload({ customerId: stop.customer_id, fix, reason: reason.trim() }),
        `Location of ${stop.name}`,
      );
      void flush();
      router.back();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <Title>{stop.name}</Title>
      <Soft>{[stop.code, stop.town].filter(Boolean).join(' · ')}</Soft>

      <Card style={{ borderColor: known ? colour.line : colour.waiting }}>
        <Heading>
          {known ? 'This shop already has a location' : 'This shop has no location'}
        </Heading>
        <Soft>
          {known
            ? 'Tagging it again records where you are standing now. A move of any distance may need approval.'
            : 'Tagging it from here is what makes the check-in distance mean anything.'}
        </Soft>
      </Card>

      <Card>
        <Field
          label={words('field.why_optional')}
          value={reason}
          onChange={setReason}
          testID="tag-reason"
        />
        <Soft>
          A sentence helps whoever decides the move — &ldquo;the shop moved two doors down&rdquo;.
        </Soft>
      </Card>

      {problem ? (
        <Card style={{ borderColor: colour.stopped }}>
          <Body>{problem}</Body>
        </Card>
      ) : null}

      <Big
        label={busy ? words('busy.locating') : words('do.tag_here')}
        onPress={() => void save()}
        disabled={busy}
        testID="save-tag"
      />
      <Soft>Your phone&apos;s own fix is sent, with how accurate it says it is.</Soft>
    </Screen>
  );
}
