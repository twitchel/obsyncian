// src/db/serverVersion.ts
type Fetch = (input: string | Request, init?: RequestInit) => Promise<Response>;

// The lowest server API level this plugin works with, and the first server
// release that has it (for the message only).
export const MIN_API_LEVEL = 1;
export const MIN_SERVER_VERSION = "0.2.0";

export const SERVER_TOO_OLD = `This server is too old for this plugin. Update the VadeVault server to ${MIN_SERVER_VERSION} or later.`;

export type ServerCheck =
  | { kind: "ok" }
  | { kind: "too_old"; message: string }
  // The check could not decide. The normal start and retry path takes over.
  | { kind: "unreachable" };

const TOO_OLD: ServerCheck = { kind: "too_old", message: SERVER_TOO_OLD };

// Reads the public `/api/version` of the server at `origin`. Sends no
// credential. Only `apiLevel` counts; `version` is not parsed.
export async function checkServerVersion(origin: string, fetchFn: Fetch): Promise<ServerCheck> {
  let res: Response;
  try {
    res = await fetchFn(`${origin}/api/version`, { method: "GET" });
  } catch {
    return { kind: "unreachable" };
  }
  // A server without the endpoint answers 404.
  if (res.status === 404) return TOO_OLD;
  if (!res.ok) return { kind: "unreachable" };
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return TOO_OLD;
  }
  const level = (body as { apiLevel?: unknown } | null)?.apiLevel;
  if (typeof level !== "number" || !Number.isInteger(level)) return TOO_OLD;
  return level >= MIN_API_LEVEL ? { kind: "ok" } : TOO_OLD;
}
