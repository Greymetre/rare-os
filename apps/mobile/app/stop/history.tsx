// RCH-11: one shop's own history, behind the History button on the outlet screen.
//
// A route of its own rather than part of the day, for the reason the day exists at all: the day
// has to be small enough to arrive on a weak line, and twelve shops' histories is twelve times
// the payload for something a rep opens at perhaps one counter in ten.
//
// So this is one of the few screens that genuinely needs a network, and it says so rather than
// showing a rep an empty list and letting them conclude they have never been here.
import { useLocalSearchParams } from 'expo-router';
import { SKIP_LABELS } from '../../../../packages/engines/visit.mjs';
import { useOnline, Waiting } from '../../src/online';
import { useField } from '../../src/state';
import { colour } from '../../src/theme';
import { Card, Heading, Row, Screen, Soft, Title } from '../../src/ui';

// A moment, in the reader's own clock. The same thing the desk app does with a visit time — a
// rep reading `2026-11-30T12:34:42.455Z` is reading machine output, which is what this screen
// showed the first time it was run on a handset.
const atTime = (iso: string | null) =>
  iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';

// A working day is a date, not a moment: Postgres sends it as midnight UTC and the time part is
// noise that would read as an event at midnight.
const onDay = (value: string) => String(value).slice(0, 10);

type History = {
  customer: {
    id: string;
    code: string;
    name: string;
    town: string;
    type: string;
    type_name: string;
    visit_norm_per_month: number | null;
  };
  from: string;
  days: number;
  visits: {
    id: string;
    visit_date: string;
    checked_in_at: string;
    checked_out_at: string | null;
    minutes: number | null;
    status: string;
    distance_m: number | null;
    out_of_fence: boolean;
    rep_name: string;
  }[];
  skips: {
    id: string;
    skipped_on: string;
    reason: string;
    note: string;
    distance_m: number | null;
  }[];
};

export default function ShopHistory() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { day } = useField();
  const { state, reload } = useOnline<History>(`reach/device/customer/${id}/history`);
  const stop = day?.stops.find((s) => s.customer_id === id);

  const waiting = <Waiting state={state} reload={reload} />;
  const data = state?.data ?? null;

  return (
    <Screen>
      <Title>{data?.customer.name ?? stop?.name ?? 'This shop'}</Title>
      {data ? (
        <Soft>{`The last ${data.days} days`}</Soft>
      ) : (
        <Soft>{[stop?.code, stop?.town].filter(Boolean).join(' · ')}</Soft>
      )}
      {waiting}

      {data ? (
        <>
          <Card>
            <Heading>Calls</Heading>
            {data.visits.length === 0 ? (
              <Soft>No recorded call at this shop in this period.</Soft>
            ) : (
              data.visits.map((v) => (
                <Row
                  key={v.id}
                  title={onDay(v.visit_date)}
                  note={[
                    atTime(v.checked_in_at),
                    v.minutes === null ? null : `${v.minutes} min`,
                    v.distance_m === null ? null : `${v.distance_m} m away`,
                    v.out_of_fence ? 'flagged' : null,
                    v.rep_name,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  right={v.status}
                />
              ))
            )}
            {data.customer.visit_norm_per_month ? (
              <Soft>
                {`A ${data.customer.type_name || data.customer.type} is planned for ${
                  data.customer.visit_norm_per_month
                } ${data.customer.visit_norm_per_month === 1 ? 'visit' : 'visits'} a month.`}
              </Soft>
            ) : null}
          </Card>

          <Card style={{ borderColor: data.skips.length ? colour.waiting : colour.line }}>
            <Heading>Times nobody got in</Heading>
            {data.skips.length === 0 ? (
              <Soft>None recorded.</Soft>
            ) : (
              data.skips.map((s) => (
                <Row
                  key={s.id}
                  title={SKIP_LABELS[s.reason as keyof typeof SKIP_LABELS] ?? s.reason}
                  note={[onDay(s.skipped_on), s.note].filter(Boolean).join(' · ')}
                />
              ))
            )}
          </Card>
        </>
      ) : null}
    </Screen>
  );
}
