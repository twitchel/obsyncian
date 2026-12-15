// tests/settings.test.ts
import { describe, it, expect } from "vitest";
import {
  DEFAULT_SETTINGS,
  remoteUrlFor,
  isInsecureServerUrl,
  settingsError,
} from "../src/settings";

describe("settings", () => {
  it("has empty defaults", () => {
    expect(DEFAULT_SETTINGS.serverUrl).toBe("");
    expect(DEFAULT_SETTINGS.vaultId).toBe("");
  });

  it("remoteUrlFor builds the gateway URL, trimming trailing slash", () => {
    expect(
      remoteUrlFor({ serverUrl: "https://sync.example.com/", vaultId: "v-123", syncUsername: "", syncPassword: "" })
    ).toBe("https://sync.example.com/db/v-123");
    expect(
      remoteUrlFor({ serverUrl: "https://sync.example.com", vaultId: "abc", syncUsername: "", syncPassword: "" })
    ).toBe("https://sync.example.com/db/abc");
  });

  // Review finding 12 (re-graded Important): a Server URL pasted with userinfo
  // (plausible for anyone coming from raw CouchDB URLs) was embedded verbatim in
  // the PouchDB database name and could be echoed back through error Notices.
  // The spec requires errors scrubbed so they never echo the credential.
  // Defence in depth behind settingsError: even an unvalidated id must not be
  // able to climb out of the /db/ path.
  it("keeps the vault id inside the /db/ path even if it contains separators", () => {
    expect(
      remoteUrlFor({
        serverUrl: "https://h.example.com",
        vaultId: "../_all_dbs",
        syncUsername: "",
        syncPassword: "",
      })
    ).toBe("https://h.example.com/db/..%2F_all_dbs");
  });

  it("strips userinfo from the server URL so it cannot be echoed back", () => {
    expect(
      remoteUrlFor({
        serverUrl: "https://user:s3cret@sync.example.com",
        vaultId: "v-1",
        syncUsername: "",
        syncPassword: "",
      })
    ).toBe("https://sync.example.com/db/v-1");
  });
});

// Copilot review: a bare host like "sync.example.com" produced the relative name
// "sync.example.com/db/v", which PouchDB treats as a LOCAL database — so "Test
// connection" reported success while no gateway was ever contacted.
describe("settingsError", () => {
  const base = { serverUrl: "https://h.example.com", vaultId: "v1", syncUsername: "u", syncPassword: "p" };

  it("accepts a fully configured http(s) server", () => {
    expect(settingsError(base)).toBeNull();
    expect(settingsError({ ...base, serverUrl: "http://localhost:5984" })).toBeNull();
  });

  it("rejects a server URL that is not an absolute http(s) URL", () => {
    expect(settingsError({ ...base, serverUrl: "sync.example.com" })).toMatch(/http/i);
    expect(settingsError({ ...base, serverUrl: "ftp://h.example.com" })).toMatch(/http/i);
    expect(settingsError({ ...base, serverUrl: "not a url" })).toMatch(/http/i);
  });

  // The vault id is concatenated into the gateway URL, so a traversal segment
  // escapes the /db/ prefix entirely (".../db/../_all_dbs" -> ".../_all_dbs").
  it("rejects a vault id that is not an opaque token", () => {
    expect(settingsError({ ...base, vaultId: "../_all_dbs" })).toMatch(/vault id/i);
    expect(settingsError({ ...base, vaultId: "a/b" })).toMatch(/vault id/i);
    expect(settingsError({ ...base, vaultId: "v1?x=1" })).toMatch(/vault id/i);
    expect(settingsError({ ...base, vaultId: "v1#f" })).toMatch(/vault id/i);
  });

  it("accepts ordinary opaque vault ids", () => {
    expect(settingsError({ ...base, vaultId: "v-123_ABC" })).toBeNull();
  });

  it("reports missing server URL and vault id", () => {
    expect(settingsError({ ...base, serverUrl: "" })).toMatch(/server url/i);
    expect(settingsError({ ...base, vaultId: "" })).toMatch(/vault id/i);
  });
});

describe("isInsecureServerUrl", () => {
  it("flags cleartext http to a remote host", () => {
    expect(isInsecureServerUrl("http://sync.example.com")).toBe(true);
  });
  it("allows https", () => {
    expect(isInsecureServerUrl("https://sync.example.com")).toBe(false);
  });
  it("exempts loopback http for local dev", () => {
    expect(isInsecureServerUrl("http://localhost:8080")).toBe(false);
    expect(isInsecureServerUrl("http://127.0.0.1:5984")).toBe(false);
    expect(isInsecureServerUrl("http://[::1]:8080")).toBe(false);
  });
  it("returns false for empty/unparseable input", () => {
    expect(isInsecureServerUrl("")).toBe(false);
    expect(isInsecureServerUrl("not a url")).toBe(false);
  });
});
