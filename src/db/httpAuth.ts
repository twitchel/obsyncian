// src/db/httpAuth.ts
export function basicAuthHeader(username: string, password: string): string {
  const raw = `${username}:${password}`;
  const b64 =
    typeof Buffer !== "undefined"
      ? Buffer.from(raw, "utf8").toString("base64")
      : btoa(unescape(encodeURIComponent(raw)));
  return `Basic ${b64}`;
}

export function sameOrigin(url: string, base: string): boolean {
  try {
    return new URL(url).origin === new URL(base).origin;
  } catch {
    return false;
  }
}

// Authorization header for a request to `url`, attached only when a username is
// set AND the request targets the configured server's origin.
export function authHeadersFor(
  url: string,
  serverUrl: string,
  username: string,
  password: string
): Record<string, string> {
  if (!username) return {};
  if (!sameOrigin(url, serverUrl)) return {};
  return { Authorization: basicAuthHeader(username, password) };
}
