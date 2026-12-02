// RCH-8/RCH-10: signing in, inside the app.
//
// This screen used to be one button that opened Keycloak's own page in a browser view. The
// company asked for a rep never to leave the app, so the email and the password are collected
// here and exchanged for tokens directly. `apps/mobile/src/auth.ts` holds the rule that makes
// that defensible: **the password is a parameter, never a stored value.** It is not kept in
// state longer than this screen lives, there is no "remember me", and nothing writes it
// anywhere.
//
// The one-time code field appears only when the server says the account has a second factor.
// Asking everybody for a code they do not have would teach reps to ignore the field.

import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { NeedsOneTimeCode, signIn } from '../src/auth';
import { useField } from '../src/state';
import { colour, space, text } from '../src/theme';
import { Big, Body, Card, Field, Soft, Title } from '../src/ui';

export default function SignIn() {
  const router = useRouter();
  const { setSignedIn, refreshDay, flush, items, words } = useField();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [needsCode, setNeedsCode] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const waiting = items.filter((i) => i.state !== 'SENT').length;
  const ready = email.trim().length > 0 && password.length > 0 && (!needsCode || code.trim());

  const go = async () => {
    if (!ready) return;
    setBusy(true);
    setError('');
    try {
      await signIn(email, password, needsCode ? code : undefined);
      // The password is dropped the moment it has been used. Nothing else in this app ever
      // holds it, and this screen does not either once it has done its one job.
      setPassword('');
      setCode('');
      setSignedIn(true);
      await refreshDay();
      // Signing back in is one of the moments worth an immediate attempt: the usual reason a rep
      // is here is that the queue asked them to be.
      await flush(true);
      router.replace('/(tabs)/today');
    } catch (problem) {
      if (problem instanceof NeedsOneTimeCode) {
        setNeedsCode(true);
        setError(problem.message);
      } else {
        setError(problem instanceof Error ? problem.message : 'Sign-in did not complete.');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <View
      style={{
        flex: 1,
        backgroundColor: colour.paper,
        justifyContent: 'center',
        padding: space.lg,
        gap: space.lg,
      }}
    >
      <View style={{ gap: space.xs }}>
        <Title>RARE OS</Title>
        <Text style={text.heading}>Field</Text>
      </View>

      <Card>
        <Field
          label={words('field.email')}
          value={email}
          onChange={setEmail}
          keyboard="email-address"
          placeholder="you@company.com"
          testID="email"
        />
        <Field
          label={words('field.password')}
          value={password}
          onChange={setPassword}
          secure
          testID="password"
        />
        {needsCode ? (
          <Field
            label={words('field.otp')}
            value={code}
            onChange={setCode}
            keyboard="number-pad"
            testID="one-time-code"
          />
        ) : null}
        <Soft>
          Once you are signed in the app works without a network. It sends your work when a network
          comes back.
        </Soft>
      </Card>

      {waiting > 0 ? (
        <Card style={{ borderColor: colour.waiting }}>
          <Body>
            {waiting === 1
              ? '1 piece of work is still on this phone.'
              : `${waiting} pieces of work are still on this phone.`}
          </Body>
          <Soft>Signing in does not change it. It will be sent once you are back in.</Soft>
        </Card>
      ) : null}

      {error ? (
        <Card style={{ borderColor: colour.stopped }}>
          <Body>{error}</Body>
        </Card>
      ) : null}

      <Big
        label={busy ? words('busy.signing_in') : words('do.sign_in')}
        onPress={() => void go()}
        disabled={!ready || busy}
        testID="sign-in"
      />
      <Soft>
        Forgotten your password? It is changed on the desk app or by your administrator — this app
        cannot reset it.
      </Soft>
    </View>
  );
}
