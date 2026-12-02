// RCH-8: the bottom tabs.
//
// The client's designs give the Field Rep workspace five tabs — Today, Beat, Plan, Leads, Me.
// Four are here. Leads is left out because the Reach plan names leads and pipeline among the
// things that are **not** in this plan, and a tab that opens an empty screen is worse than a tab
// that is not there.
//
// RCH-11: the tabs have icons, because without one `expo-router` draws a placeholder chevron and
// the bar read as four identical arrows on a handset. The shapes are the ones the client's own
// prototype uses — a house, a map pin, a calendar, a person — and the active tab is the action
// colour, as it is drawn there. Ionicons is Expo's own set and carries exactly those four, so
// nothing here is invented.
//
// `focused` picks the filled shape over the outline, which is how a bar says where you are
// without relying on colour alone. That matters outdoors, in sunlight, and to a rep who cannot
// easily tell indigo from brown.

import Ionicons from '@expo/vector-icons/Ionicons';
import { Redirect, Tabs } from 'expo-router';
import { View, type ColorValue } from 'react-native';
import { colour } from '../../src/theme';
import { useField } from '../../src/state';

type IconName = React.ComponentProps<typeof Ionicons>['name'];
// The tab bar hands a `ColorValue`, which is wider than the colour an icon takes: it also covers
// the platform's own dynamic colours. The two tints here are the hex strings in `theme.ts`, so
// narrowing is exact — and saying so is better than widening the icon.
type IconColour = React.ComponentProps<typeof Ionicons>['color'];

const icon =
  (outline: IconName, filled: IconName) =>
  ({ color, size, focused }: { color: ColorValue; size: number; focused: boolean }) => (
    <Ionicons name={focused ? filled : outline} size={size} color={color as IconColour} />
  );

export default function TabsLayout() {
  const { ready, signedIn, words } = useField();
  if (!ready) return <View style={{ flex: 1, backgroundColor: colour.paper }} />;
  if (!signedIn) return <Redirect href="/sign-in" />;

  return (
    <Tabs
      screenOptions={{
        headerStyle: { backgroundColor: colour.header },
        headerTintColor: colour.headerText,
        headerTitleStyle: { fontWeight: '700' },
        tabBarActiveTintColor: colour.action,
        tabBarInactiveTintColor: colour.inkSoft,
        tabBarStyle: { backgroundColor: colour.card, borderTopColor: colour.line },
        tabBarLabelStyle: { fontSize: 13, fontWeight: '600' },
        sceneStyle: { backgroundColor: colour.paper },
      }}
    >
      <Tabs.Screen
        name="today"
        options={{
          title: words('screen.today'),
          tabBarIcon: icon('home-outline', 'home'),
        }}
      />
      <Tabs.Screen
        name="beat"
        options={{
          title: words('screen.beat'),
          tabBarIcon: icon('location-outline', 'location'),
        }}
      />
      <Tabs.Screen
        name="plan"
        options={{
          title: words('screen.plan'),
          tabBarIcon: icon('calendar-outline', 'calendar'),
        }}
      />
      <Tabs.Screen
        name="me"
        options={{
          title: words('screen.me'),
          tabBarIcon: icon('person-outline', 'person'),
        }}
      />
    </Tabs>
  );
}
