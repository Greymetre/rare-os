// RCH-8: Me. Who is signed in, what this phone is still carrying, and the way out.
import { useRouter } from 'expo-router';
import { useField } from '../../src/state';
import { APP_VERSION, SERVER } from '../../src/config';
import { LANGUAGE_NAMES, LANGUAGES } from '../../../../packages/engines/words.mjs';
import { Big, Body, Card, Choice, Heading, Row, Screen, Soft, Title } from '../../src/ui';

export default function Me() {
  const router = useRouter();
  const { day, items, signedOut, refreshDay, flush, lang, setLang, words } = useField();
  const waiting = items.filter((i) => i.state === 'QUEUED').length;
  const stopped = items.filter((i) => i.state === 'BLOCKED').length;

  return (
    <Screen>
      <Title>{day?.rep.name ?? 'Signed in'}</Title>
      {day ? (
        <Soft>{[day.rep.code, day.rep.grade, day.rep.hq_town].filter(Boolean).join(' · ')}</Soft>
      ) : null}

      <Card>
        <Heading>This phone</Heading>
        <Row title="Waiting to send" right={String(waiting)} />
        <Row title="Stopped" right={String(stopped)} />
        <Row title={words('screen.queue')} right="Open" onPress={() => router.push('/queue')} />
      </Card>

      <Big label={words('do.send_now')} onPress={() => void flush(true)} testID="send-now" />
      <Big label={words('do.refresh_day')} onPress={() => void refreshDay()} tone="quiet" />

      <Card>
        <Heading>Attendance</Heading>
        <Row title={words('screen.month')} right="Open" onPress={() => router.push('/month')} />
        <Row title={words('screen.leave')} right="Open" onPress={() => router.push('/leave')} />
        <Row
          title={words('screen.regularise')}
          right="Open"
          onPress={() => router.push('/regularise')}
        />
      </Card>

      {/* RCH-11. The client's `Me.html` offers "English · हिन्दी". The choice belongs to the rep
          rather than to the session, so signing out does not forget it. What changes is every
          word the app itself decides by — the answers, the reasons, the alerts; the explanatory
          sentences are still English, which `packages/engines/words.mjs` says plainly. */}
      <Card>
        <Heading>Language</Heading>
        <Choice
          label=""
          options={LANGUAGES.map((code: string) => ({ id: code, name: LANGUAGE_NAMES[code] }))}
          value={lang}
          onChange={(next) => void setLang(next)}
        />
      </Card>

      {stopped > 0 ? (
        <Card>
          <Body>
            Sign out leaves your unsent work on this phone. It is still here when you sign back in.
          </Body>
        </Card>
      ) : null}
      <Big
        label={words('do.sign_out')}
        tone="quiet"
        onPress={async () => {
          await signedOut();
          router.replace('/sign-in');
        }}
      />
      <Soft>
        {SERVER} · app {APP_VERSION}
      </Soft>
    </Screen>
  );
}
