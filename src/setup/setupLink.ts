// src/setup/setupLink.ts
import { isInsecureRemote, settingsError } from "../settings";

// A validated obsidian://vadevault-setup link.
export interface SetupLink {
  location: string;
  code: string;
  // Host (with port) of the server the code goes to, for the confirm modal.
  host: string;
  // Plain http to a non-loopback host: warn, never block.
  insecure: boolean;
}

export type ParsedSetupLink = { ok: true; link: SetupLink } | { ok: false; error: string };

// vvs_ + 20 random bytes as lowercase base32 (RFC 4648, no padding).
export const SETUP_CODE_PATTERN = /^vvs_[a-z2-7]{32}$/;

// Placeholder that satisfies the token rule, so settingsError judges the location alone.
const PLACEHOLDER_TOKEN = "vvt_x_x";

// Validate the query of the protocol action before any network call. Errors are
// fixed text: the location and the code can hold secrets and must not be echoed.
export function parseSetupLink(params: Record<string, string>): ParsedSetupLink {
  if (params.v !== "1") return fail("This setup link has an unsupported version. Update VadeVault or get a new link.");
  const location = (params.location ?? "").trim();
  const code = params.code ?? "";
  if (!location) return fail("This setup link has no vault location.");
  if (!code) return fail("This setup link has no setup code.");
  if (!SETUP_CODE_PATTERN.test(code)) return fail("This setup link has a setup code in the wrong format.");

  const locationError = settingsError({ vaultLocation: location, accessToken: PLACEHOLDER_TOKEN });
  if (locationError) return fail(locationError);

  return {
    ok: true,
    link: { location, code, host: new URL(location).host, insecure: isInsecureRemote(location) },
  };
}

function fail(error: string): ParsedSetupLink {
  return { ok: false, error };
}
