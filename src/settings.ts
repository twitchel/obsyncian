// src/settings.ts
import { MAX_FILE_BYTES } from "./model/ChunkDoc";

// The fields saved to data.json. The token is not one: it is in Obsidian's SecretStorage.
export interface PersistedSettings {
  vaultLocation: string; // <BASE_URL>/v/<vaultId>, copied from the server portal
  accessTokenSecretId: string; // SecretStorage id of the access token
  maxFileMB: number; // a larger file does not sync; 1 MB = 1,048,576 bytes
}

// In memory: the persisted fields plus the token read from SecretStorage.
export interface VadeVaultSettings extends PersistedSettings {
  accessToken: string; // vvt_<credId>_<secret>, shown once by the server portal
}

// Prefixed: SecretStorage ids can be shared by all plugins.
export const DEFAULT_ACCESS_TOKEN_SECRET_ID = "vadevault-access-token";

export const DEFAULT_MAX_FILE_MB = 50;

export const DEFAULT_SETTINGS: VadeVaultSettings = {
  vaultLocation: "",
  accessTokenSecretId: DEFAULT_ACCESS_TOKEN_SECRET_ID,
  maxFileMB: DEFAULT_MAX_FILE_MB,
  accessToken: "",
};

// The object for saveData(). Picks the persisted fields by name, so the token
// and any other in-memory field never reach disk.
export function toPersisted(settings: PersistedSettings): PersistedSettings {
  return {
    vaultLocation: settings.vaultLocation,
    accessTokenSecretId: settings.accessTokenSecretId,
    maxFileMB: settings.maxFileMB,
  };
}

// A positive finite number, else the default. data.json is user-editable.
export function validMaxFileMB(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : DEFAULT_MAX_FILE_MB;
}

// The size limit in bytes, never above MAX_FILE_BYTES (64 MB).
export function maxFileBytes(settings: Pick<PersistedSettings, "maxFileMB">): number {
  return Math.min(validMaxFileMB(settings.maxFileMB) * 1024 * 1024, MAX_FILE_BYTES);
}

// The fields that settingsError and remoteUrlFor read.
type Connection = Pick<VadeVaultSettings, "vaultLocation" | "accessToken">;

// Vault ids are opaque tokens issued by the server; anything outside this set
// is either a typo or an attempt to reshape the gateway URL.
const VAULT_ID_PATTERN = /^[A-Za-z0-9._~-]+$/;
const ACCESS_TOKEN_PATTERN = /^vvt_[A-Za-z0-9]+_[A-Za-z0-9_-]+$/;

// The remote replication endpoint is the server gateway, never CouchDB.
// The result keeps the origin and the /v/<id> path only. Userinfo, query and
// fragment are dropped: userinfo would become part of the PouchDB database name
// and could be echoed back in an error Notice, which the spec forbids.
// Call settingsError first; an unvalidated value is returned unchanged.
export function remoteUrlFor(settings: Connection): string {
  const parsed = parseLocation(settings.vaultLocation);
  if (!parsed) return settings.vaultLocation;
  return `${parsed.origin}/v/${parsed.vaultId}`;
}

// Why a configuration error, not a silent fallback: PouchDB treats a name that
// is not an absolute http(s) URL as a LOCAL database, so a bare host would make
// "Test connection" succeed against a local store without reaching any gateway.
export function settingsError(settings: Connection): string | null {
  const location = settings.vaultLocation.trim();
  if (!location) return "Vault location is not set.";
  if (!settings.accessToken.trim()) return "Access token is not set.";

  let u: URL;
  try {
    u = new URL(location);
  } catch {
    return "Vault location must be a full URL, e.g. https://vadevault.example.com/v/<vault id>.";
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    return "Vault location must be a full URL, e.g. https://vadevault.example.com/v/<vault id>.";
  }
  // Fixed message: never echo the value, it holds a secret.
  if (u.username || u.password) {
    return "Vault location must not contain a user name or password.";
  }
  if (!parseLocation(location)) {
    return "Vault location must end in /v/<vault id>, as the server portal shows it.";
  }
  if (!ACCESS_TOKEN_PATTERN.test(settings.accessToken)) {
    return "Access token must look like vvt_<id>_<secret>, as the server portal shows it.";
  }
  return null;
}

// The vault id of a valid location, or null.
export function vaultIdFor(location: string): string | null {
  return parseLocation(location)?.vaultId ?? null;
}

// Origin and vault id of a location whose path is exactly /v/<id> (one optional
// trailing slash). Null for anything else, including ids outside the opaque set.
function parseLocation(location: string): { origin: string; vaultId: string } | null {
  let u: URL;
  try {
    u = new URL(location.trim());
  } catch {
    return null;
  }
  const m = /^\/v\/([^/]+)\/?$/.exec(u.pathname);
  if (!m || !VAULT_ID_PATTERN.test(m[1]) || m[1] === "." || m[1] === "..") return null;
  return { origin: u.origin, vaultId: m[1] };
}

// True for plain http to a non-loopback host. Advisory only: the UI warns, and
// settingsError still accepts it.
export function isInsecureRemote(location: string): boolean {
  let u: URL;
  try {
    u = new URL(location.trim());
  } catch {
    return false;
  }
  return u.protocol === "http:" && !isLoopback(u);
}

function isLoopback(u: URL): boolean {
  // URL.hostname keeps the brackets on an IPv6 literal ("[::1]"), so strip them.
  const host = u.hostname.replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}
