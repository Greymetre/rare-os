// RCH-8/RCH-10: signing a phone in, and keeping it signed in through a day with no coverage.
//
// **The sign-in happens inside this app.** It used to open Keycloak's own page in a browser
// view — Authorization Code with PKCE — and that is still the flow this project would choose on
// its own. The company asked for a rep never to leave the app, so the app now collects the email
// and the password and exchanges them for tokens directly. `scripts/seed.mjs` says what that
// costs; the three rules below are what keeps it as safe as this shape allows.
//
// **The password is never stored, and never leaves this function.** It is a parameter of
// `signIn`, it goes into one request body, and nothing else in this app ever sees it. There is
// no "remember my password", no cache, no copy in the queue. What persists is the refresh token
// and nothing else.
//
// **The refresh token is in the operating system's keystore** — `expo-secure-store`, which is
// the iOS keychain and Android's EncryptedSharedPreferences.
//
// **It is long-lived on purpose.** A rep leaves the depot at nine and sees a network at six.
// `offline_access` plus the client's thirty-day idle window is what makes that work. The access
// token stays short — five minutes, the realm default — so revoking a device still closes it
// within five minutes.
//
// **`accessToken()` has three outcomes and the difference matters.** A string means go. `null`
// means the refresh could not be reached, which is the normal state of this app and must never
// be shown to a rep as an error. A thrown error means the server said no — the token is dead,
// and only signing in again will fix it. `sync.ts` depends on exactly this distinction.

import * as SecureStore from 'expo-secure-store';
import { API } from './config';

const REFRESH_KEY = 'rare.refresh';
const SUBJECT_KEY = 'rare.subject';

// The access token never touches storage. It lives five minutes; keeping it would buy nothing
// and would put a bearer token on disk for no reason.
let access: { token: string; expiresAt: number } | null = null;

export type ServerConfig = { authUrl: string; clientId: string; realm: string };

type Endpoints = { token: string; revoke: string | null };

let configured: ServerConfig | null = null;
let endpoints: Endpoints | null = null;

// Thrown when Keycloak says the account has a second factor. The screen reads this and shows the
// one-time code field; it is a named class rather than a string match so the screen never has to
// guess from wording.
export class NeedsOneTimeCode extends Error {
  constructor() {
    super('Enter the six-digit code from your authenticator app.');
    this.name = 'NeedsOneTimeCode';
  }
}

// Which identity server, which client. Asked of our own API rather than compiled in, so that a
// client who moves their Keycloak does not need a new app build.
export async function serverConfig(): Promise<ServerConfig> {
  if (configured) return configured;
  const res = await fetch(API + 'mobile/config');
  if (!res.ok) throw Error('The server did not say where to sign in.');
  configured = (await res.json()) as ServerConfig;
  return configured;
}

// Read from the realm's own discovery document rather than built by hand, so a Keycloak that
// moves or renames a path does not need an app release.
async function discover(): Promise<Endpoints> {
  if (endpoints) return endpoints;
  const cfg = await serverConfig();
  const base = `${cfg.authUrl.replace(/\/+$/, '')}/realms/${cfg.realm}`;
  const res = await fetch(`${base}/.well-known/openid-configuration`);
  if (!res.ok) throw Error('The identity server did not answer.');
  const doc = (await res.json()) as {
    token_endpoint?: string;
    revocation_endpoint?: string;
  };
  if (!doc.token_endpoint) throw Error('The identity server did not say where to get a token.');
  endpoints = { token: doc.token_endpoint, revoke: doc.revocation_endpoint ?? null };
  return endpoints;
}

export async function isSignedIn(): Promise<boolean> {
  return (await SecureStore.getItemAsync(REFRESH_KEY)) !== null;
}

export async function signedInSubject(): Promise<string | null> {
  return SecureStore.getItemAsync(SUBJECT_KEY);
}

type TokenResponse = {
  access_token?: string;
  refresh_token?: string;
  id_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
};

async function ask(body: Record<string, string>): Promise<TokenResponse> {
  const { token } = await discover();
  const form = new URLSearchParams(body).toString();
  const res = await fetch(token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form,
  });
  const json = (await res.json().catch(() => ({}))) as TokenResponse;
  if (!res.ok) {
    const refusal = Error(json.error_description || json.error || 'Sign-in failed.');
    (refusal as { code?: string }).code = json.error ?? String(res.status);
    throw refusal;
  }
  return json;
}

// Keycloak's own words are written for a developer. These are written for a rep standing in a
// market, and each one says what to do next rather than what went wrong.
function readable(error: unknown): Error {
  const code = (error as { code?: string } | null)?.code ?? '';
  const said = String((error as { message?: string } | null)?.message ?? '');
  if (/totp|otp/i.test(said)) return new NeedsOneTimeCode();
  if (code === 'invalid_grant' && /not fully set up/i.test(said))
    return Error('This account has not finished its setup. Open it on the desk app first.');
  if (code === 'invalid_grant' && /disabled/i.test(said))
    return Error('This account is disabled. Ask your administrator.');
  if (code === 'invalid_grant')
    return Error('That email or password is not right. Check both and try again.');
  if (code === 'unauthorized_client')
    return Error('This app is not allowed to sign in to that server. Tell your administrator.');
  if (code === 'invalid_client')
    return Error('This app is not known to that server. Tell your administrator.');
  return Error(said || 'Sign-in failed. Try again when you have a network.');
}

// Email and password in, tokens out. The password is used here and nowhere else.
export async function signIn(email: string, password: string, oneTimeCode?: string): Promise<void> {
  const cfg = await serverConfig();
  try {
    const tokens = await ask({
      grant_type: 'password',
      client_id: cfg.clientId,
      username: email.trim(),
      password,
      // `offline_access` is what makes a refresh token outlive the day. Without it the rep is
      // signed out by Keycloak's ordinary session idle timeout somewhere in the second beat.
      scope: 'openid offline_access',
      ...(oneTimeCode ? { totp: oneTimeCode.trim() } : {}),
    });
    await keep(tokens);
  } catch (error) {
    throw readable(error);
  }
}

async function keep(tokens: TokenResponse): Promise<void> {
  if (tokens.refresh_token) await SecureStore.setItemAsync(REFRESH_KEY, tokens.refresh_token);
  if (tokens.access_token)
    access = {
      token: tokens.access_token,
      // A minute of headroom, so a token does not expire between the check and the request.
      expiresAt: Date.now() + ((tokens.expires_in ?? 300) - 60) * 1000,
    };
  const subject = subjectOf(tokens.id_token ?? tokens.access_token);
  if (subject) await SecureStore.setItemAsync(SUBJECT_KEY, subject);
}

// `sub` out of a JWT, for showing who is signed in. Not a verification — the server verifies;
// this is only so the app can say a name without another round trip.
function subjectOf(jwt: string | undefined): string | null {
  if (!jwt) return null;
  const part = jwt.split('.')[1];
  if (!part) return null;
  try {
    const json = atob(part.replace(/-/g, '+').replace(/_/g, '/'));
    return (JSON.parse(json) as { sub?: string }).sub ?? null;
  } catch {
    return null;
  }
}

// A usable access token, or `null` when there is no line, or a throw when the refresh token is
// dead. See the note at the top of this file: the three outcomes are not interchangeable.
export async function accessToken(): Promise<string | null> {
  if (access && access.expiresAt > Date.now()) return access.token;

  const refresh = await SecureStore.getItemAsync(REFRESH_KEY);
  if (!refresh) throw Error('This phone is not signed in.');

  const cfg = await serverConfig().catch(() => null);
  if (!cfg) return null; // could not reach our own server: offline
  const reachable = await discover().catch(() => null);
  if (!reachable) return null; // could not reach the identity server: offline

  try {
    const tokens = await ask({
      grant_type: 'refresh_token',
      client_id: cfg.clientId,
      refresh_token: refresh,
    });
    await keep(tokens);
    return access?.token ?? null;
  } catch (error) {
    // Keycloak answering "no" is different from not answering. A refused refresh means the
    // session was revoked, the rep was removed, or the token finally expired — all of which need
    // a fresh sign-in. A network failure throws something without a response, and that is an
    // offline, not a sign-out.
    if (isRefusal(error)) {
      await SecureStore.deleteItemAsync(REFRESH_KEY);
      throw Error('This phone has been signed out. Sign in again to send your work.');
    }
    return null;
  }
}

function isRefusal(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code ?? '';
  return (
    code === 'invalid_grant' ||
    code === 'invalid_token' ||
    code === 'unauthorized_client' ||
    code === 'invalid_client'
  );
}

// Signing out forgets who the rep is. It deliberately leaves the outbox alone: unsent work is
// the rep's, not the session's, and it is still theirs when they sign back in. `db.clearDay`
// takes the round, because that is a read and can be fetched again.
export async function signOut(): Promise<void> {
  const refresh = await SecureStore.getItemAsync(REFRESH_KEY);
  access = null;
  await SecureStore.deleteItemAsync(REFRESH_KEY);
  await SecureStore.deleteItemAsync(SUBJECT_KEY);
  if (!refresh) return;
  // Tell Keycloak as well, so the refresh token is dead server-side and not merely forgotten
  // here. Best effort: a rep signing out on a train must not be left on a spinner.
  try {
    const cfg = await serverConfig();
    const { revoke } = await discover();
    if (!revoke) return;
    await fetch(revoke, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: cfg.clientId,
        token: refresh,
        token_type_hint: 'refresh_token',
      }).toString(),
    });
  } catch {
    // ignored on purpose
  }
}
