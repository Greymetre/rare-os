import type { APIRequestContext, APIResponse } from '@playwright/test';

// The API allows 180 requests a minute per session. Long regression scenarios poll background
// imports and planning runs, so on a slow runner they can reach that limit: wait the time the API
// asks for and retry, as a real user would, instead of failing on RATE_LIMITED.
// Every wait is printed, for the same reason `identityToken` below prints every failed try: a
// silent sleep here puts minutes of real time inside a test and leaves nothing behind. RCH-4
// reads a verdict that depends on elapsed time, and when it failed on 10 Dec 2026 there was no
// way to tell from the log whether this function had slept through the window or not.
export async function withRateLimitRetry(send: () => Promise<APIResponse>): Promise<APIResponse> {
  for (let attempt = 0; ; attempt++) {
    const r = await send();
    if (r.status() !== 429 || attempt >= 3) return r;
    const body = await r.json().catch(() => ({}));
    const seconds = Number(body?.error?.retryAfterSeconds) || 5;
    console.warn(
      `[rate-limit] ${r.url()} answered 429; waiting ${seconds + 1}s (try ${attempt + 1} of 3)`,
    );
    await new Promise((done) => setTimeout(done, (seconds + 1) * 1000));
  }
}

// A client-credentials token from Keycloak, with the answer named when there isn't one.
//
// Twenty-two specs opened with the same four lines: post to the token endpoint, call `.json()`
// on whatever came back, and read `access_token` off it. When Keycloak answered with something
// that was not JSON, every one of them died on `SyntaxError: Unexpected token 'B', "Bootstrap "`
// — which says what the first character was and nothing about what answered, with what status,
// or whether it was Keycloak at all. Two specs were lost to exactly that in one regression run
// and the evidence went with them. This is the same lesson `ready()` in admin-mfa already
// learned: a test that throws away the decisive fact turns a locatable bug into a flake.
//
// It retries twice, because a stack still settling is not a reason to lose a thirty-minute run
// — but every failed try is printed, so a run that recovers still leaves the evidence behind in
// the log instead of passing silently and telling nobody.
export async function identityToken(
  request: APIRequestContext,
  // `loadTestEnvironment()` hands back a plain string map, so this takes one rather than a
  // shape it would have to be cast into at twenty-two call sites.
  env: Record<string, string>,
): Promise<string> {
  const url = env.AUTH_URL + '/realms/rare-os/protocol/openid-connect/token';
  let last = 'nothing was tried';
  for (let attempt = 1; attempt <= 3; attempt++) {
    let described: string;
    try {
      const r = await request.post(url, {
        form: {
          grant_type: 'client_credentials',
          client_id: 'rare-os-identity',
          client_secret: env.IDENTITY_CLIENT_SECRET,
        },
      });
      const body = await r.text();
      let token = '';
      try {
        token = JSON.parse(body)?.access_token ?? '';
      } catch {
        // Fall through: the body itself is the evidence and is quoted below.
      }
      if (token) return token;
      described =
        `status ${r.status()}, content-type ${r.headers()['content-type'] ?? '(none)'}, ` +
        `body ${JSON.stringify(body.slice(0, 300))}`;
    } catch (e: any) {
      // No answer at all — the port was closed, or the host went away mid-run.
      described = `no answer: ${e?.message ?? e}`;
    }
    last = described;
    console.warn(`[identityToken] try ${attempt} of 3 against ${url} — ${described}`);
    if (attempt < 3) await new Promise((done) => setTimeout(done, 2000));
  }
  throw new Error(
    `Keycloak gave no identity token after 3 tries. The last answer from ${url} was ${last}`,
  );
}
