// tests/settings.test.ts
import { describe, it, expect } from "vitest";
import { DEFAULT_SETTINGS, remoteUrlFor, isInsecureServerUrl } from "../src/settings";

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
