// src/setup/redeem.ts
import { settingsError } from "../settings";
import type { SetupLink } from "./setupLink";

export type { SetupLink };

// The HTTP layer: POST a JSON body, return the status and the parsed JSON (null if none).
export type HttpPost = (url: string, body: unknown) => Promise<{ status: number; json: unknown }>;

export type RedeemResult =
  | { ok: true; location: string; token: string }
  | { ok: false; message: string };

export const REDEEM_TIMEOUT_MS = 15_000;

const MAY_BE_SPENT =
  "The setup code may be spent. Get a new token in the server portal, or enter the location and token in Obsyncian settings.";

// Trade the setup code for the location and token. Nothing is saved here: the
// caller saves only an ok result. Messages never hold the code or the token.
export async function redeemSetupCode(
  link: SetupLink,
  post: HttpPost,
  opts: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<RedeemResult> {
  const { timeoutMs = REDEEM_TIMEOUT_MS, signal } = opts;
  if (signal?.aborted) return { ok: false, message: "Setup cancelled." };

  const url = `${new URL(link.location).origin}/api/setup/redeem`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  // requestUrl cannot be aborted, so race it against the timeout and the cancel.
  const interrupted = new Promise<RedeemResult>((resolve) => {
    timer = setTimeout(
      () => resolve({ ok: false, message: `The server did not answer in time. ${MAY_BE_SPENT}` }),
      timeoutMs
    );
    onAbort = () => resolve({ ok: false, message: `Setup cancelled. ${MAY_BE_SPENT}` });
    signal?.addEventListener("abort", onAbort);
  });

  const request = post(url, { code: link.code }).then(
    (res) => checkResponse(link, res),
    // The raw error can hold the code, so it is dropped.
    (): RedeemResult => ({ ok: false, message: `Could not reach the server. ${MAY_BE_SPENT}` })
  );

  try {
    return await Promise.race([request, interrupted]);
  } finally {
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener("abort", onAbort);
  }
}

function checkResponse(link: SetupLink, res: { status: number; json: unknown }): RedeemResult {
  if (res.status === 404) {
    return {
      ok: false,
      message:
        "The setup code expired or was already used. Enter the location and token by hand in Obsyncian settings, or rotate the token in the server portal for a new QR code.",
    };
  }
  if (res.status !== 200) {
    return { ok: false, message: `The server refused the setup code (HTTP ${res.status}). ${MAY_BE_SPENT}` };
  }
  const body = res.json as { location?: unknown; token?: unknown } | null;
  if (!body || typeof body !== "object" || typeof body.location !== "string" || typeof body.token !== "string") {
    return { ok: false, message: "The server sent an answer that Obsyncian does not understand." };
  }
  // A server must not point the vault at a location the user did not confirm.
  if (body.location !== link.location) {
    return { ok: false, message: "The server answered with a different vault location. Nothing was saved." };
  }
  if (settingsError({ vaultLocation: body.location, accessToken: body.token })) {
    return { ok: false, message: "The server sent a token in an unexpected format. Nothing was saved." };
  }
  return { ok: true, location: body.location, token: body.token };
}
