// tests/db/httpAuth.test.ts
import { describe, it, expect } from "vitest";
import { basicAuthHeader, sameOrigin, authHeadersFor } from "../../src/db/httpAuth";

describe("basicAuthHeader", () => {
  it("builds a UTF-8-safe Basic header", () => {
    expect(basicAuthHeader("user", "pass")).toBe(
      "Basic " + Buffer.from("user:pass", "utf8").toString("base64")
    );
  });
});

describe("sameOrigin", () => {
  it("matches same scheme+host+port", () => {
    expect(sameOrigin("https://h.example.com/db/v/_changes", "https://h.example.com")).toBe(true);
  });
  it("rejects a different host or scheme", () => {
    expect(sameOrigin("https://evil.example.com/x", "https://h.example.com")).toBe(false);
    expect(sameOrigin("http://h.example.com/x", "https://h.example.com")).toBe(false);
  });
  it("returns false on unparseable input", () => {
    expect(sameOrigin("not a url", "https://h.example.com")).toBe(false);
  });
});

describe("authHeadersFor", () => {
  it("attaches auth to the configured server origin", () => {
    const h = authHeadersFor("https://h.example.com/db/v/_bulk_docs", "https://h.example.com", "u", "p");
    expect(h.Authorization).toBe(basicAuthHeader("u", "p"));
  });
  it("omits auth for a foreign origin (no credential leak)", () => {
    expect(authHeadersFor("https://evil.example.com/x", "https://h.example.com", "u", "p")).toEqual({});
  });
  it("omits auth when no username is configured", () => {
    expect(authHeadersFor("https://h.example.com/x", "https://h.example.com", "", "")).toEqual({});
  });
});
