// src/db/httpAuth.ts
export function sameOrigin(url: string, base: string): boolean {
  try {
    return new URL(url).origin === new URL(base).origin;
  } catch {
    return false;
  }
}

// Authorization header for a request to `url`, set only when a token exists AND
// the request targets the vault location's origin.
export function authHeadersFor(
  url: string,
  vaultLocation: string,
  accessToken: string
): Record<string, string> {
  if (!accessToken) return {};
  if (!sameOrigin(url, vaultLocation)) return {};
  return { Authorization: `Bearer ${accessToken}` };
}

type Fetch = (input: string | Request, init?: RequestInit) => Promise<Response>;

// Wraps `inner` so only requests to the vault location's origin carry the token.
// Any Authorization header on a request to another origin is removed.
export function bearerFetch(inner: Fetch, vaultLocation: string, accessToken: string): Fetch {
  return (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    const headers = new Headers(init?.headers as HeadersInit | undefined);
    headers.delete("Authorization");
    for (const [k, v] of Object.entries(authHeadersFor(url, vaultLocation, accessToken))) {
      headers.set(k, v);
    }
    return inner(input, { ...init, headers });
  };
}
