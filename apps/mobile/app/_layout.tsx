// RCH-8: the shell. It owns nothing but the provider and the decision of whether the rep is
// looking at the app or at the sign-in screen.
//
// RCH-11: the titles are read from the word catalogue, which is why the stack lives in a child
// of the provider rather than in `RootLayout` itself — `useField` cannot be called by the
// component that renders the provider. A header in English above a screen in Hindi is how an
// app announces that its translation was never finished.
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { colour } from '../src/theme';
import { FieldProvider, useField } from '../src/state';

function AppStack() {
  const { words } = useField();
  return (
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: colour.header },
        headerTintColor: colour.headerText,
        headerTitleStyle: { fontWeight: '700' },
        contentStyle: { backgroundColor: colour.paper },
      }}
    >
      <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      <Stack.Screen name="sign-in" options={{ headerShown: false }} />
      <Stack.Screen name="queue" options={{ title: words('screen.queue') }} />
      <Stack.Screen name="stop/[id]" options={{ title: words('screen.shop') }} />
      <Stack.Screen name="stop/order" options={{ title: words('do.order') }} />
      <Stack.Screen name="stop/stock" options={{ title: words('do.stock') }} />
      <Stack.Screen name="stop/collect" options={{ title: words('screen.collect') }} />
      <Stack.Screen name="stop/kyc" options={{ title: words('do.kyc') }} />
      <Stack.Screen name="stop/tag" options={{ title: words('screen.tag') }} />
      <Stack.Screen name="stop/close" options={{ title: words('do.check_out') }} />
      {/* RCH-11. A screen whose header reads `stop/skip` is a screen that tells a rep
          nothing; the three RCH-9 screens shipped that way once and it was the first thing
          anybody noticed on a handset. */}
      <Stack.Screen name="stop/skip" options={{ title: words('screen.skip') }} />
      <Stack.Screen name="stop/history" options={{ title: words('screen.history') }} />
      <Stack.Screen name="inbox" options={{ title: words('screen.alerts') }} />
      <Stack.Screen name="month" options={{ title: words('screen.month') }} />
      <Stack.Screen name="leave" options={{ title: words('screen.leave') }} />
      <Stack.Screen name="regularise" options={{ title: words('screen.regularise') }} />
      <Stack.Screen name="change" options={{ title: words('screen.change') }} />
    </Stack>
  );
}

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: colour.paper }}>
      <FieldProvider>
        <StatusBar style="light" />
        <AppStack />
      </FieldProvider>
    </GestureHandlerRootView>
  );
}
