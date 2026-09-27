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
export function remoteUrlFor(settings: ObsyncianSettings): string {
  const base = settings.serverUrl.replace(/\/+$/, "");
  return `${base}/db/${settings.vaultId}`;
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
