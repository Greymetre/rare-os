// RCH-11: the alerts inbox.
//
// The client's design has one of these shared by every workspace, and the obvious way to build
// it is a table of notifications. This one has no table, no route and nothing to mark as read:
// `packages/engines/alerts.mjs` reads the day and the queue the phone already holds, every time
// this screen is drawn.
//
// That is the whole design decision and it is worth stating plainly. A stored alert outlives the
// thing that made it true — "three shops with nothing recorded" is still sitting there at nine
// the next morning after the rep went back at five and closed them. Then somebody writes the
// code that deletes it, and that code is where inboxes go wrong. An inbox that is sometimes
// stale is an inbox a rep stops reading, and once they stop reading it the one that mattered
// goes unread too.
//
// So an alert here has stopped existing the moment it stopped being true, and there was never
// anything to clean up.

import { useRouter } from 'expo-router';
import { View } from 'react-native';
import { useField } from '../src/state';
import { colour, space } from '../src/theme';
import { Big, Body, Card, Heading, Screen, Soft, Title } from '../src/ui';

// Where each alert sends the rep. Written out rather than built from a string because
// expo-router checks the literal.
const SCREENS = {
  today: '/(tabs)/today',
  beat: '/(tabs)/beat',
  plan: '/(tabs)/plan',
  queue: '/queue',
} as const;

const TONE: Record<string, string> = {
  DECIDE: colour.stopped,
  WARN: colour.waiting,
  WATCH: colour.line,
};

export default function Inbox() {
  const router = useRouter();
  const { alerts, online, words } = useField();

  return (
    <Screen>
      <View style={{ gap: space.xs }}>
        <Title>{words('screen.alerts')}</Title>
        <Soft>
          {alerts.length === 0
            ? 'Nothing needs your attention.'
            : `${alerts.length} ${alerts.length === 1 ? 'thing' : 'things'} worth a look`}
        </Soft>
      </View>

      {alerts.length === 0 ? (
        <Card>
          <Body>Your day is in order.</Body>
          <Soft>
            This screen is worked out from your day and your queue each time you open it, so nothing
            here is ever out of date.
          </Soft>
        </Card>
      ) : null}

      {alerts.map((alert) => (
        <Card key={alert.code} style={{ borderColor: TONE[alert.severity] ?? colour.line }}>
          <Soft>{alert.severity_words}</Soft>
          <Heading>
            {alert.title}
            {alert.count ? ` · ${alert.count}` : ''}
          </Heading>
          <Body>{alert.detail}</Body>
          {alert.code === 'OWING' && alert.total ? (
            <Soft>{'₹' + Number(alert.total).toLocaleString('en-IN') + ' in all'}</Soft>
          ) : null}
          <Big
            label={words('do.go_there')}
            tone="quiet"
            onPress={() =>
              router.push(SCREENS[(alert.screen as keyof typeof SCREENS) ?? 'today'] ?? '/queue')
            }
            testID={'alert-' + alert.code}
          />
        </Card>
      ))}

      {!online ? (
        <Card>
          <Soft>
            This phone has no network at the moment. Nothing above needs one — it is all read from
            what is already here.
          </Soft>
        </Card>
      ) : null}
    </Screen>
  );
}
