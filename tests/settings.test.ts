// tests/settings.test.ts
import { describe, it, expect } from "vitest";
import {
  DEFAULT_SETTINGS,
  maxFileBytes,
  remoteUrlFor,
  settingsError,
  isInsecureRemote,
  toPersisted,
} from "../src/settings";
import { MAX_FILE_BYTES } from "../src/model/ChunkDoc";

const TOKEN = "vvt_ocred123_sEcret-_Value9";
const base = { vaultLocation: "https://vadevault.example.com/v/ovault123", accessToken: TOKEN };

describe("settings", () => {
  it("has empty defaults", () => {
    expect(DEFAULT_SETTINGS).toEqual({
      vaultLocation: "",
      accessTokenSecretId: "vadevault-access-token",
      maxFileMB: 50,
      accessToken: "",
    });
  });
});

describe("maxFileBytes", () => {
  const MB = 1024 * 1024;

  it("converts the setting from MB to bytes", () => {
    expect(maxFileBytes({ maxFileMB: 50 })).toBe(50 * MB);
    expect(maxFileBytes({ maxFileMB: 0.5 })).toBe(MB / 2);
  });

  it("is never above MAX_FILE_BYTES", () => {
    expect(maxFileBytes({ maxFileMB: 64 })).toBe(MAX_FILE_BYTES);
    expect(maxFileBytes({ maxFileMB: 1000 })).toBe(MAX_FILE_BYTES);
  });

  it("uses the default for a value that is not a positive number", () => {
    for (const bad of [0, -1, NaN, Infinity, "10" as unknown as number]) {
      expect(maxFileBytes({ maxFileMB: bad })).toBe(50 * MB);
    }
  });
});

describe("toPersisted", () => {
  it("keeps the persisted fields only", () => {
    expect(toPersisted({ ...base, accessTokenSecretId: "my-token", maxFileMB: 20 })).toEqual({
      vaultLocation: base.vaultLocation,
      accessTokenSecretId: "my-token",
      maxFileMB: 20,
    });
  });

  it("never puts the token in the saved data, at any depth", () => {
    const settings = { ...base, accessTokenSecretId: "my-token", maxFileMB: 50, extra: { nested: TOKEN } };
    expect(JSON.stringify(toPersisted(settings))).not.toContain(TOKEN);
  });
});

describe("remoteUrlFor", () => {
  it("returns a good location as it is", () => {
    expect(remoteUrlFor(base)).toBe("https://vadevault.example.com/v/ovault123");
  });

  it("drops a trailing slash", () => {
    expect(remoteUrlFor({ ...base, vaultLocation: "https://vadevault.example.com/v/ovault123/" })).toBe(
      "https://vadevault.example.com/v/ovault123"
    );
  });

  it("drops a query string and a fragment", () => {
    expect(remoteUrlFor({ ...base, vaultLocation: "https://vadevault.example.com/v/ovault123?x=1#f" })).toBe(
      "https://vadevault.example.com/v/ovault123"
    );
  });

  it("removes userinfo so it cannot reach an error Notice", () => {
    expect(remoteUrlFor({ ...base, vaultLocation: "https://u:s3cret@vadevault.example.com/v/ovault123" })).toBe(
      "https://vadevault.example.com/v/ovault123"
    );
  });

  it("keeps the port", () => {
    expect(remoteUrlFor({ ...base, vaultLocation: "https://h.example.com:8443/v/ovault123" })).toBe(
      "https://h.example.com:8443/v/ovault123"
    );
  });
});

describe("settingsError", () => {
  it("accepts a good location and token", () => {
    expect(settingsError(base)).toBeNull();
  });

  it("accepts a trailing slash, a query string and a fragment", () => {
    expect(settingsError({ ...base, vaultLocation: "https://h.example.com/v/ov1/" })).toBeNull();
    expect(settingsError({ ...base, vaultLocation: "https://h.example.com/v/ov1?a=b" })).toBeNull();
    expect(settingsError({ ...base, vaultLocation: "https://h.example.com/v/ov1#f" })).toBeNull();
  });

  it("accepts http to a loopback host for local development", () => {
    expect(settingsError({ ...base, vaultLocation: "http://localhost:8080/v/ov1" })).toBeNull();
    expect(settingsError({ ...base, vaultLocation: "http://127.0.0.1:8080/v/ov1" })).toBeNull();
    expect(settingsError({ ...base, vaultLocation: "http://[::1]:8080/v/ov1" })).toBeNull();
  });

  it("reports a missing location and a missing token", () => {
    expect(settingsError({ ...base, vaultLocation: "" })).toMatch(/vault location/i);
    expect(settingsError({ ...base, accessToken: "" })).toMatch(/access token/i);
  });

  it("rejects a value that is not an absolute http(s) URL", () => {
    for (const v of ["vadevault.example.com/v/ov1", "ftp://h.example.com/v/ov1", "not a url"]) {
      expect(settingsError({ ...base, vaultLocation: v })).toMatch(/vault location/i);
    }
  });

  it("accepts http to a remote host", () => {
    expect(settingsError({ ...base, vaultLocation: "http://vadevault.example.com/v/ov1" })).toBeNull();
  });

  it("asks for an http:// or https:// URL", () => {
    expect(settingsError({ ...base, vaultLocation: "not a url" })).toMatch(/full URL/);
  });

  it("rejects a path that is not /v/<id>", () => {
    for (const v of [
      "https://h.example.com",
      "https://h.example.com/",
      "https://h.example.com/db/ov1",
      "https://h.example.com/v/",
      "https://h.example.com/x/v/ov1",
      "https://h.example.com/v/ov1/extra",
    ]) {
      expect(settingsError({ ...base, vaultLocation: v })).toMatch(/\/v\//);
    }
  });

  it("rejects an id that is not an opaque token", () => {
    for (const v of ["https://h.example.com/v/a%2Fb", "https://h.example.com/v/..", "https://h.example.com/v/a%20b"]) {
      expect(settingsError({ ...base, vaultLocation: v })).toMatch(/vault location/i);
    }
  });

  it("rejects userinfo in the location without echoing it", () => {
    const msg = settingsError({ ...base, vaultLocation: "https://u:s3cret@h.example.com/v/ov1" });
    expect(msg).toMatch(/user name or password/i);
    expect(msg).not.toContain("s3cret");
  });

  it("rejects an access token that is not vvt_<id>_<secret>", () => {
    for (const t of ["abc", "vvt_", "vvt_id", "vvt__secret", "vvt_id_", "xyz_id_secret", "vvt_id_sec ret", "abc_id_secret"]) {
      expect(settingsError({ ...base, accessToken: t })).toMatch(/access token/i);
    }
  });
});

describe("isInsecureRemote", () => {
  it("is true for http to a remote host", () => {
    expect(isInsecureRemote("http://vadevault.example.com/v/ov1")).toBe(true);
  });

  it("is false for https and for loopback http", () => {
    for (const v of [
      "https://vadevault.example.com/v/ov1",
      "http://localhost:8080/v/ov1",
      "http://127.0.0.1:8080/v/ov1",
      "http://[::1]:8080/v/ov1",
    ]) {
      expect(isInsecureRemote(v)).toBe(false);
    }
  });

  it("is false for an empty or invalid value", () => {
    expect(isInsecureRemote("")).toBe(false);
    expect(isInsecureRemote("not a url")).toBe(false);
  });
});
