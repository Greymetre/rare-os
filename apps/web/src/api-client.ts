// Shared fetch helpers for Availability screens: CSRF header, readable errors with field details.

// AV-13.6: `fetch` rejects only when the request never completed -- the network dropped, the name
// did not resolve, the connection was refused. An HTTP error is a *response* and never lands here.
// Untouched, that rejection reaches the screen as the browser's own "Failed to fetch", which on a
// tablet in a plant says nothing about the one thing the operator has to decide: whether what they
// just did was recorded.
//
// The two cases differ in what can honestly be said. With the tablet offline the request never
// left, so nothing was sent. With the tablet online and the server unreachable it may have arrived
// and only the answer been lost, so promising "nothing was sent" could talk somebody into
// reporting the same lot twice.
const NO_NETWORK =
  'This tablet has no network, so nothing was sent. Try again when the signal comes back.';
const NO_ANSWER =
  'The server did not answer. Refresh this screen before trying again — what you sent may already have gone through.';

export type OfflineError = Error & {
  offline?: true;
  fields?: { column: string; message: string }[];
};

export function useApi(csrf: string) {
  return async function call(path: string, method = 'GET', data?: unknown, raw?: string) {
    let r: Response;
    try {
      r = await fetch('/api/' + path, {
        method,
        headers:
          raw !== undefined
            ? { 'Content-Type': 'text/csv', 'X-CSRF-Token': csrf }
            : { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: raw !== undefined ? raw : data === undefined ? undefined : JSON.stringify(data),
      });
    } catch {
      const error: OfflineError = Error(navigator.onLine === false ? NO_NETWORK : NO_ANSWER);
      error.offline = true;
      throw error;
    }
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      const error: OfflineError = Error(
        d.error?.message ||
          ([502, 503, 504].includes(r.status)
            ? 'The server is temporarily unavailable. Wait a few seconds and retry.'
            : 'Could not complete this request. Please retry.'),
      );
      error.fields = d.error?.fields;
      throw error;
    }
    return d;
  };
}

export async function download(path: string, fallbackName: string) {
  let r: Response;
  try {
    r = await fetch('/api/' + path);
  } catch {
    const error: OfflineError = Error(navigator.onLine === false ? NO_NETWORK : NO_ANSWER);
    error.offline = true;
    throw error;
  }
  if (!r.ok) {
    const d = await r.json().catch(() => ({}));
    throw Error(d.error?.message || 'Download failed. Please retry.');
  }
  const url = URL.createObjectURL(await r.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download =
    /filename="([^"]+)"/.exec(r.headers.get('Content-Disposition') || '')?.[1] || fallbackName;
  a.click();
  URL.revokeObjectURL(url);
}
