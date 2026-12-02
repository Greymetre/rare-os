// RCH-8: "Start my day" and "Rep today", which the client's designs draw as two screens and
// which are one here because they are one thing: what the rep is doing right now.
//
// The day is started with a work type and, if the phone will say, a fix and a selfie. None of
// that blocks: `attendance.start` accepts a null location, and the server records how much the
// location can be trusted rather than refusing a day that began in a basement.

import { useRouter } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';
import {
  dayEnd,
  dayStart,
  photo as photoPayload,
} from '../../../../packages/engines/field-payloads.mjs';
import { takePhoto, whereAmI } from '../../src/device';
import { useField } from '../../src/state';
import { colour, space } from '../../src/theme';
import { Big, Body, Card, Choice, Heading, Row, Screen, Soft, Tiles, Title } from '../../src/ui';

export default function Today() {
  const router = useRouter();
  const {
    day,
    items,
    push,
    flush,
    may,
    refreshDay,
    alerts,
    badge,
    visitsToday,
    skipsToday,
    workSinceDay,
    words,
  } = useField();
  const [workType, setWorkType] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!day)
    return (
      <Screen>
        <Title>Today</Title>
        <Card>
          <Body>Your round has not reached this phone yet.</Body>
          <Soft>Connect to a network once and it will be saved here for the day.</Soft>
        </Card>
        <Big label={words('do.try_again')} onPress={() => void refreshDay()} tone="quiet" />
      </Screen>
    );

  // The day as the phone understands it: what the server already had, plus anything the rep has
  // done that has not left the handset.
  //
  // RCH-11: read from `workSinceDay`, never from the whole outbox. Settled work is kept for a
  // week, so reading the outbox meant that on the **second day of use** yesterday's day-start
  // and day-end were still in it, this screen showed a fresh morning as "Day closed", and there
  // was no way to start one — the rep's day simply could not begin. Found by opening the app on
  // the day after a walked beat, which is the only way it can be found.
  const startedOnPhone = workSinceDay.some((i) => i.kind === 'attendance.start');
  const endedOnPhone = workSinceDay.some((i) => i.kind === 'attendance.end');
  const started = Boolean(day.day?.start_time) || startedOnPhone;
  const ended = Boolean(day.day?.end_time) || endedOnPhone;

  const doneStops = new Set(
    workSinceDay.filter((i) => i.kind === 'visit.checkout').map((i) => String(i.payload.visit_id)),
  );
  const checkedIn = workSinceDay.filter((i) => i.kind === 'visit.checkin');
  const closed = checkedIn.filter(
    (c) => doneStops.has(c.localId) || doneStops.has(String(c.serverId)),
  ).length;
  // RCH-11: the round as both sides know it, not as this phone's outbox remembers it. The outbox
  // keeps settled work for seven days, so counting check-ins out of it made yesterday's call at
  // the same shop read as today's.
  const calls = visitsToday.length;
  const explained = skipsToday.length;
  const left = Math.max(0, (day.stops?.length ?? 0) - calls - explained);

  const startDay = async () => {
    if (!workType) return;
    setBusy(true);
    try {
      const fix = await whereAmI();
      // A selfie at day start is what the client's "Start my day" screen draws. Optional: a rep
      // who declines the camera still starts their day.
      const selfie = await takePhoto('selfie.jpg');
      let fileId: string | null = null;
      if (selfie) {
        const shot = await push(
          'file.upload',
          photoPayload({ purpose: 'selfie', name: selfie.name }),
          'Selfie',
          {
            fileUri: selfie.uri,
            contentType: selfie.contentType,
          },
        );
        fileId = shot.localId;
      }
      await push(
        'attendance.start',
        dayStart({ workTypeId: workType, fix, fileId }),
        'Day started',
      );
      void flush();
    } finally {
      setBusy(false);
    }
  };

  const endDay = async () => {
    setBusy(true);
    try {
      const fix = await whereAmI();
      await push('attendance.end', dayEnd({ fix, version: day.day?.version ?? 1 }), 'Day ended');
      void flush();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <View style={{ gap: space.xs }}>
        <Title>{day.rep.name}</Title>
        <Soft>
          {day.rep.code}
          {day.rep.hq_town ? ' · ' + day.rep.hq_town : ''} · {day.server_date}
        </Soft>
      </View>

      {!started ? (
        <Card>
          <Heading>Start your day</Heading>
          <Soft>Pick what you are doing today. Your location and a selfie go with it.</Soft>
          <Choice
            label={words('field.work_type')}
            options={day.work_types.map((w) => ({ id: w.id, name: w.name }))}
            value={workType}
            onChange={setWorkType}
          />
          <Big
            label={busy ? words('busy.starting') : words('do.start_day')}
            onPress={() => void startDay()}
            disabled={busy || !workType || !may('attendance.start')}
            testID="start-day"
          />
          {!may('attendance.start') ? (
            <Soft>You do not have the right to mark attendance.</Soft>
          ) : null}
        </Card>
      ) : (
        <Card>
          <Heading>{ended ? 'Day closed' : 'Day running'}</Heading>
          <Row title="Started" right={day.day?.start_time ?? 'on this phone'} />
          {ended ? <Row title="Ended" right={day.day?.end_time ?? 'on this phone'} /> : null}
          <Row title="Shops called on" right={String(calls)} />
          <Row title="Calls closed" right={String(closed)} />
          {explained ? (
            <Row title="Not called on, with a reason" right={String(explained)} />
          ) : null}
          {left ? (
            <Row
              title="Nothing recorded yet"
              note="Neither called on nor explained"
              right={String(left)}
            />
          ) : null}
        </Card>
      )}

      {started && !ended ? (
        <>
          <Big label={words('do.todays_beat')} onPress={() => router.push('/(tabs)/beat')} />
          <Big
            label={busy ? words('busy.ending') : words('do.end_day')}
            onPress={() => void endDay()}
            tone="quiet"
            disabled={busy || !may('attendance.end')}
            testID="end-day"
          />
        </>
      ) : null}

      {/* RCH-11: the three tiles the client's Today screen draws. Every one of them is worked
          out by the same function the desk app reads, so this screen and a manager's screen
          cannot disagree about the same rep's month. */}
      {day.standing ? (
        <Card>
          <Heading>This month so far</Heading>
          <Tiles
            tiles={[
              {
                value: day.standing.adherence_pct === null ? '—' : `${day.standing.adherence_pct}%`,
                label: 'plan adherence',
              },
              {
                value: day.standing.coverage_pct === null ? '—' : `${day.standing.coverage_pct}%`,
                label: 'outlet strike',
              },
              { value: String(day.standing.days_present), label: 'days present' },
            ]}
          />
          <Soft>
            {`${day.standing.visited_outlets} of ${day.standing.planned_outlets} planned outlets, to ${day.standing.to}. As it stood when this phone last had a network.`}
          </Soft>
        </Card>
      ) : null}

      <Card style={{ borderColor: badge > 0 ? colour.stopped : colour.line }}>
        <Row
          title={words('screen.alerts')}
          note={
            alerts.length === 0
              ? 'Nothing needs your attention'
              : badge > 0
                ? `${badge} to do now`
                : `${alerts.length} worth a look`
          }
          right="Open"
          onPress={() => router.push('/inbox')}
          testID="open-inbox"
        />
        <Row
          title={words('screen.queue')}
          note="What is still on this phone"
          right="Open"
          onPress={() => router.push('/queue')}
          testID="open-queue"
        />
      </Card>
    </Screen>
  );
}
