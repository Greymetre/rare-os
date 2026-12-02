// RCH-11: the shop that was not called on.
//
// The client's outlet screen has offered "Skip with a reason" since the designs were drawn, and
// until now there was nowhere for the answer to go. That absence is not neutral. A beat shut for
// a festival reads on every screen as a rep who did not bother, and a rep who cannot say
// otherwise stops believing the app is on their side.
//
// Two things make this screen worth its own file rather than a dialog.
//
// **The reasons are the engine's, not this screen's.** `SKIP_REASONS` lives in
// `packages/engines/visit.mjs` and the database column accepts exactly that set, so a rep is
// never offered a button whose answer the server will refuse.
//
// **The location is taken, and it is never a condition.** Where the rep stood when they said the
// shop was closed is the only thing that makes the statement checkable later. A phone that will
// not say still records a truthful skip, exactly as a check-in from a basement is still a visit.

import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { visitSkip as skipPayload } from '../../../../packages/engines/field-payloads.mjs';
import { reviewSkip, skipLabel, SKIP_REASONS } from '../../../../packages/engines/visit.mjs';
import { whereAmI, type Fix } from '../../src/device';
import { useField } from '../../src/state';
import { colour } from '../../src/theme';
import { Big, Body, Card, Choice, Field, Screen, Soft, Title } from '../../src/ui';

export default function Skip() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { day, push, flush, openVisitFor, lang, words } = useField();
  const REASONS = SKIP_REASONS.map((id: string) => ({ id, name: skipLabel(id, lang) }));
  const [reason, setReason] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [fix, setFix] = useState<Fix | null>(null);
  const [busy, setBusy] = useState(false);

  const stop = day?.stops.find((s) => s.customer_id === id);

  useEffect(() => {
    (async () => setFix(await whereAmI()))();
  }, []);

  if (!day || !stop)
    return (
      <Screen>
        <Title>Not called on</Title>
        <Card>
          <Body>This shop is not on today&apos;s round.</Body>
        </Card>
      </Screen>
    );

  // A shop already checked into cannot be recorded as missed: the server refuses it, and saying
  // so here is cheaper than a blocked item at the end of the day.
  const visit = openVisitFor(stop.customer_id);
  if (visit)
    return (
      <Screen>
        <Title>{stop.name}</Title>
        <Card>
          <Body>You have already checked in here, so this shop was called on.</Body>
          <Soft>Check out of the call instead. Nothing needs explaining.</Soft>
        </Card>
      </Screen>
    );

  // The engine's own rule, read before the rep can press anything: every reason stands on its
  // own except "something else", which records nothing without a sentence after it.
  const review = reviewSkip({ reason, note });

  const save = async () => {
    if (!review.ok || !reason) return;
    setBusy(true);
    try {
      await push(
        'visit.skip',
        skipPayload({ customerId: stop.customer_id, reason, note, fix: fix ?? undefined }),
        `${stop.name} not called on`,
      );
      void flush();
      router.dismissTo('/(tabs)/beat');
    } finally {
      setBusy(false);
    }
  };

  const needsNote = review.problems.some((p: { field: string }) => p.field === 'note');

  return (
    <Screen>
      <Title>{stop.name}</Title>
      <Soft>{[stop.code, stop.town].filter(Boolean).join(' · ')}</Soft>

      <Card>
        <Choice
          label={words('field.what_happened')}
          options={REASONS}
          value={reason}
          onChange={setReason}
        />
        <Field
          label={reason === 'OTHER' ? words('field.what_happened') + ' *' : words('field.add_note')}
          value={note}
          onChange={setNote}
          placeholder="A few words"
          testID="skip-note"
        />
        {needsNote ? (
          <Soft>
            &ldquo;Something else&rdquo; on its own records that the shop was missed and nothing
            about why.
          </Soft>
        ) : null}
      </Card>

      <Card style={{ borderColor: colour.line }}>
        <Soft>
          {fix?.latitude === null || fix === null
            ? 'Your location could not be read. The record still stands; the distance is left unknown.'
            : 'Where you are now is recorded with this, so the office can see where it was said from.'}
        </Soft>
      </Card>

      <Big
        label={busy ? words('busy.saving') : words('do.record_skip')}
        onPress={() => void save()}
        disabled={busy || !review.ok}
        testID="save-skip"
      />
      <Soft>
        Saved on the phone first. If you get in later, check in as normal — a visit always counts
        over this.
      </Soft>
    </Screen>
  );
}
