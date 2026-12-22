// src/secrets/accessToken.ts
import {
  DEFAULT_ACCESS_TOKEN_SECRET_ID,
  PersistedSettings,
  VadeVaultSettings,
  toPersisted,
  validMaxFileMB,
} from "../settings";
import type { SecretStore } from "./SecretStore";

export interface TokenMigration {
  settings: VadeVaultSettings; // in memory, with the token
  save: PersistedSettings | null; // pass to saveData(), or null to keep data.json as it is
}

// Builds the in-memory settings from loadData() output and moves a token left in
// data.json into the store. The old field goes only after the store reads back
// the same value, so a failure never loses the token.
export function migrateToken(data: unknown, store: SecretStore | null): TokenMigration {
  const raw = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const id =
    typeof raw.accessTokenSecretId === "string" && raw.accessTokenSecretId
      ? raw.accessTokenSecretId
      : DEFAULT_ACCESS_TOKEN_SECRET_ID;
  const settings: VadeVaultSettings = {
    vaultLocation: typeof raw.vaultLocation === "string" ? raw.vaultLocation : "",
    accessTokenSecretId: id,
    maxFileMB: validMaxFileMB(raw.maxFileMB),
    accessToken: "",
  };
  // Below minAppVersion there is no store: not configured, data.json untouched.
  if (!store) return { settings, save: null };

  const old = raw.accessToken;
  if (typeof old !== "string" || !old) {
    settings.accessToken = store.get(id) ?? "";
    return { settings, save: null };
  }

  settings.accessToken = old;
  if (store.get(id) !== old && !writeAndReadBack(store, id, old)) {
    console.warn("VadeVault: token migration failed; the token stays in data.json for now.");
    return { settings, save: null };
  }
  return { settings, save: toPersisted(settings) };
}

// Stores a new token and puts it in memory once the store reads it back.
// False, with the settings unchanged, when the store fails.
export function setAccessToken(settings: VadeVaultSettings, store: SecretStore | null, token: string): boolean {
  if (!store || !writeAndReadBack(store, settings.accessTokenSecretId, token)) return false;
  settings.accessToken = token;
  return true;
}

function writeAndReadBack(store: SecretStore, id: string, value: string): boolean {
  try {
    store.set(id, value);
  } catch {
    // An invalid id throws.
    return false;
  }
  return store.get(id) === value;
}
