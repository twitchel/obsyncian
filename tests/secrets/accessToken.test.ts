import { describe, it, expect } from "vitest";
import { migrateToken, setAccessToken } from "../../src/secrets/accessToken";
import type { SecretStore } from "../../src/secrets/SecretStore";
import { DEFAULT_ACCESS_TOKEN_SECRET_ID, settingsError, toPersisted } from "../../src/settings";
import { guardLogsAgainst } from "../helpers/noSecretInLogs";

const TOKEN = "vvt_ocred123_sEcret-_Value9";
const LOC = "https://vadevault.example.com/v/ovault123";
const ID = DEFAULT_ACCESS_TOKEN_SECRET_ID;

class FakeStore implements SecretStore {
  map = new Map<string, string>();
  get(id: string): string | null {
    return this.map.get(id) ?? null;
  }
  set(id: string, value: string): void {
    this.map.set(id, value);
  }
}

// Simulates data.json: only what survives JSON goes back to the next load.
const roundTrip = <T>(v: T): unknown => JSON.parse(JSON.stringify(v));

const logs = guardLogsAgainst(TOKEN);

describe("setAccessToken", () => {
  it("stores the token so that a fresh load returns it", () => {
    const store = new FakeStore();
    const { settings } = migrateToken({ vaultLocation: LOC }, store);
    expect(setAccessToken(settings, store, TOKEN)).toBe(true);
    expect(settings.accessToken).toBe(TOKEN);

    const fresh = migrateToken(roundTrip(toPersisted(settings)), store);
    expect(fresh.settings.accessToken).toBe(TOKEN);
    expect(fresh.settings.vaultLocation).toBe(LOC);
  });

  it("reports failure and keeps the old token when the read-back differs", () => {
    const store = new FakeStore();
    store.set = () => undefined;
    const { settings } = migrateToken({ vaultLocation: LOC }, store);
    expect(setAccessToken(settings, store, TOKEN)).toBe(false);
    expect(settings.accessToken).toBe("");
  });

  it("reports failure when the store throws", () => {
    const store = new FakeStore();
    store.set = () => {
      throw new Error("invalid id");
    };
    const { settings } = migrateToken({ vaultLocation: LOC }, store);
    expect(setAccessToken(settings, store, TOKEN)).toBe(false);
  });
});

describe("migrateToken", () => {
  it("gives the not-configured state with an empty store, and does not throw", () => {
    const r = migrateToken({ vaultLocation: LOC }, new FakeStore());
    expect(r.settings.accessToken).toBe("");
    expect(r.save).toBeNull();
    expect(settingsError(r.settings)).toBe("Access token is not set.");
  });

  it("gives defaults for missing data", () => {
    const r = migrateToken(null, new FakeStore());
    expect(r.settings).toEqual({ vaultLocation: "", accessTokenSecretId: ID, maxFileMB: 50, accessToken: "" });
    expect(r.save).toBeNull();
  });

  it("moves the token from data.json to the store", () => {
    const store = new FakeStore();
    const r = migrateToken({ vaultLocation: LOC, accessToken: TOKEN }, store);
    expect(store.get(ID)).toBe(TOKEN);
    expect(r.settings.accessToken).toBe(TOKEN);
    expect(r.save).not.toBeNull();
    expect(r.save).not.toHaveProperty("accessToken");
    expect(JSON.stringify(r.save)).not.toContain(TOKEN);
    expect(r.save).toEqual({ vaultLocation: LOC, accessTokenSecretId: ID, maxFileMB: 50 });
  });

  it("keeps the saved maximum file size, and the default for a bad value", () => {
    expect(migrateToken({ maxFileMB: 20 }, new FakeStore()).settings.maxFileMB).toBe(20);
    expect(migrateToken({ maxFileMB: "big" }, new FakeStore()).settings.maxFileMB).toBe(50);
    expect(migrateToken({ maxFileMB: -3 }, new FakeStore()).settings.maxFileMB).toBe(50);
  });

  it("uses the stored secret id", () => {
    const store = new FakeStore();
    migrateToken({ vaultLocation: LOC, accessToken: TOKEN, accessTokenSecretId: "my-token" }, store);
    expect(store.get("my-token")).toBe(TOKEN);
    expect(store.get(ID)).toBeNull();
  });

  it("keeps the token in data.json and in memory when set throws", () => {
    const store = new FakeStore();
    store.set = () => {
      throw new Error("invalid id");
    };
    const r = migrateToken({ vaultLocation: LOC, accessToken: TOKEN }, store);
    expect(r.save).toBeNull();
    expect(r.settings.accessToken).toBe(TOKEN);
    expect(logs.warn).toHaveBeenCalledWith(expect.stringContaining("token migration failed"));
  });

  it("keeps the token in data.json when the read-back differs", () => {
    const store = new FakeStore();
    store.set = (id, value) => store.map.set(id, value + "x");
    const r = migrateToken({ vaultLocation: LOC, accessToken: TOKEN }, store);
    expect(r.save).toBeNull();
    expect(r.settings.accessToken).toBe(TOKEN);
    expect(logs.warn).toHaveBeenCalledWith(expect.stringContaining("token migration failed"));
  });

  it("overwrites a different existing secret with the data.json token", () => {
    const store = new FakeStore();
    store.set(ID, "vvt_other_oldsecret");
    const r = migrateToken({ vaultLocation: LOC, accessToken: TOKEN }, store);
    expect(store.get(ID)).toBe(TOKEN);
    expect(r.settings.accessToken).toBe(TOKEN);
    expect(r.save).toEqual({ vaultLocation: LOC, accessTokenSecretId: ID, maxFileMB: 50 });
  });

  it("saves again when the store already holds the token", () => {
    const store = new FakeStore();
    store.set(ID, TOKEN);
    const r = migrateToken({ vaultLocation: LOC, accessToken: TOKEN }, store);
    expect(r.save).toEqual({ vaultLocation: LOC, accessTokenSecretId: ID, maxFileMB: 50 });
  });

  it("is idempotent: a second run changes nothing", () => {
    const store = new FakeStore();
    const first = migrateToken({ vaultLocation: LOC, accessToken: TOKEN }, store);
    expect(first.save).not.toBeNull();
    const storeAfterFirst = new Map(store.map);

    const second = migrateToken(roundTrip(first.save), store);
    expect(second.save).toBeNull();
    expect(second.settings).toEqual(first.settings);
    expect(store.map).toEqual(storeAfterFirst);
  });

  it("treats a missing secret storage as not configured and keeps data.json", () => {
    const r = migrateToken({ vaultLocation: LOC, accessToken: TOKEN }, null);
    expect(r.save).toBeNull();
    expect(r.settings.accessToken).toBe("");
  });
});
