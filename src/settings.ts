// src/settings.ts
export interface ObsyncianSettings {
  serverUrl: string; // obsyncian-server base URL, e.g. https://sync.example.com
  vaultId: string; // opaque vault id issued by the server
  syncUsername: string; // issued sync credential (username)
  syncPassword: string; // issued sync credential (password)
}

export const DEFAULT_SETTINGS: ObsyncianSettings = {
  serverUrl: "",
  vaultId: "",
  syncUsername: "",
  syncPassword: "",
};

// The remote replication endpoint is the obsyncian-server gateway, never CouchDB.
// Any userinfo in the configured URL is dropped: it would otherwise become part
// of the PouchDB database name and could be echoed back in an error Notice,
// which the spec forbids. Credentials travel only via the injected auth header.
export function remoteUrlFor(settings: ObsyncianSettings): string {
  const base = stripUserinfo(settings.serverUrl).replace(/\/+$/, "");
  // Encoded, not interpolated raw: a "/" or ".." in the id would otherwise
  // climb out of the gateway path (".../db/../_all_dbs" -> ".../_all_dbs").
  return `${base}/db/${encodeURIComponent(settings.vaultId)}`;
}

// Vault ids are opaque tokens issued by the server; anything outside this set
// is either a typo or an attempt to reshape the gateway URL.
const VAULT_ID_PATTERN = /^[A-Za-z0-9._~-]+$/;

// Why a configuration error, not a silent fallback: PouchDB treats a name that
// is not an absolute http(s) URL as a LOCAL database, so a bare host would make
// "Test connection" succeed against a local store without reaching any gateway.
export function settingsError(settings: ObsyncianSettings): string | null {
  if (!settings.serverUrl.trim()) return "Server URL is not set.";
  if (!settings.vaultId.trim()) return "Vault ID is not set.";
  if (!VAULT_ID_PATTERN.test(settings.vaultId)) {
    return "Vault ID must be the opaque id issued by your server (letters, digits, . _ ~ -).";
  }

  let u: URL;
  try {
    u = new URL(settings.serverUrl);
  } catch {
    return "Server URL must be a full http:// or https:// URL.";
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    return "Server URL must be a full http:// or https:// URL.";
  }
  return null;
}

function stripUserinfo(serverUrl: string): string {
  try {
    const u = new URL(serverUrl);
    if (!u.username && !u.password) return serverUrl;
    u.username = "";
    u.password = "";
    return u.toString();
  } catch {
    return serverUrl;
  }
}

// True when the server URL would send HTTP Basic over cleartext to a non-loopback
// host. Loopback (localhost / 127.0.0.1 / ::1) is exempt so local dev over http is
// friction-free. Empty/unparseable input is not flagged here (handled elsewhere).
export function isInsecureServerUrl(serverUrl: string): boolean {
  let u: URL;
  try {
    u = new URL(serverUrl);
  } catch {
    return false;
  }
  if (u.protocol !== "http:") return false;
  // URL.hostname keeps the brackets on an IPv6 literal ("[::1]"), so strip them
  // before comparing against the loopback names.
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const loopback = host === "localhost" || host === "127.0.0.1" || host === "::1";
  return !loopback;
}
