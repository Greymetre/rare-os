// RCH-9: collecting a KYC document at the counter.
//
// This screen **collects**; it never decides. That split is a permission, not a convention:
// `reach.kyc_collect` takes a document, `reach.kyc` verifies or rejects one, and a rep who held
// both would be approving their own upload. The route the phone calls is the same one the desk
// app uses — it simply moved onto the collecting right.
//
// The list of documents to ask for travels with the day, keyed by the kind of shop, so a rep at
// a counter without a network still knows whether to photograph a GST certificate or a PAN card.
//
// There is no `visit_id` in what is sent. `kyc_documents` has no column for one, and the write
// routes refuse fields they do not read — the same trap the receipt route set in RCH-8, which is
// why `tests/field-payloads.test.mjs` asserts it rather than trusting anyone to remember.

import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import {
  kycDocument as kycPayload,
  photo as photoPayload,
} from '../../../../packages/engines/field-payloads.mjs';
import { takePhoto } from '../../src/device';
import { useField } from '../../src/state';
import { Big, Body, Card, Choice, Field, Heading, Screen, Soft, Title } from '../../src/ui';

// What the server will check the number against, said in words before it is typed rather than
// after it is refused.
const NUMBER_HELP: Record<string, string> = {
  gstin: 'A GSTIN is 15 characters, like 27AAAAA0000A1Z5.',
  pan: 'A PAN is five letters, four digits and a letter.',
};

export default function Kyc() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { day, push, flush, words } = useField();
  const [kycTypeId, setKycTypeId] = useState<string | null>(null);
  const [number, setNumber] = useState('');
  const [shot, setShot] = useState<{ uri: string; name: string; contentType: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const stop = day?.stops.find((s) => s.customer_id === id);
  if (!day || !stop)
    return (
      <Screen>
        <Title>Documents</Title>
        <Card>
          <Body>This shop is not on today&apos;s round.</Body>
        </Card>
      </Screen>
    );

  const asked = day.kyc[stop.type_id] ?? [];
  const chosen = asked.find((a) => a.id === kycTypeId) ?? null;
  const needsNumber = Boolean(chosen && chosen.number_check !== 'none');
  const ok = Boolean(chosen) && (!needsNumber || number.trim().length > 0) && Boolean(shot);

  const save = async () => {
    if (!ok || !chosen) return;
    setBusy(true);
    try {
      // The photo first: the document is the photo, so unlike a shelf audit this one is not
      // worth sending without it.
      const uploaded = await push(
        'file.upload',
        photoPayload({ purpose: 'kyc', name: shot!.name }),
        `${chosen.name} photo`,
        { fileUri: shot!.uri, contentType: shot!.contentType },
      );
      await push(
        'kyc.collect',
        kycPayload({
          customerId: stop.customer_id,
          kycTypeId: chosen.id,
          fileId: uploaded.localId,
          number: number.trim(),
        }),
        `${chosen.name} for ${stop.name}`,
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
      <Soft>Documents this kind of shop is asked for</Soft>

      {asked.length === 0 ? (
        <Card>
          <Body>This kind of shop is not asked for any documents.</Body>
        </Card>
      ) : (
        <Card>
          <Choice
            label={words('field.which_document')}
            options={asked.map((a) => ({ id: a.id, name: a.name }))}
            value={kycTypeId}
            onChange={setKycTypeId}
          />
        </Card>
      )}

      {chosen ? (
        <>
          <Card>
            <Heading>The document itself</Heading>
            <Soft>
              {shot ? '1 photo taken' : 'A photo is required: the document is the photo.'}
            </Soft>
            <Big
              label={shot ? words('do.photo_again') : words('do.kyc_photo')}
              onPress={() => void takePhoto('kyc.jpg').then((t) => t && setShot(t))}
              tone="quiet"
              testID="kyc-photo"
            />
          </Card>
          {needsNumber ? (
            <Card>
              <Field
                label={`${chosen.name} number`}
                value={number}
                onChange={setNumber}
                testID="kyc-number"
              />
              <Soft>
                {NUMBER_HELP[chosen.number_check] ??
                  'The number is checked when this reaches the server.'}
              </Soft>
            </Card>
          ) : null}
        </>
      ) : null}

      <Big
        label={busy ? words('busy.saving') : words('do.save_document')}
        onPress={() => void save()}
        disabled={!ok || busy}
        testID="save-kyc"
      />
      <Soft>Somebody else verifies it. Collecting a document is not approving it.</Soft>
    </Screen>
  );
}
