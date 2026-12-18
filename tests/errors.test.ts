// tests/errors.test.ts
import { describe, it, expect } from "vitest";
import { scrubError } from "../src/errors";

describe("scrubError", () => {
  it("removes a known secret from the message", () => {
    const out = scrubError(new Error("bad token s3cr3t-tok here"), ["s3cr3t-tok"]);
    expect(out).not.toContain("s3cr3t-tok");
  });

  it("removes URL userinfo", () => {
    const out = scrubError(new Error("failed https://u:p@h.example.com/db/v1"), []);
    expect(out).not.toMatch(/u:p@/);
  });

  it("removes Authorization header values", () => {
    expect(scrubError(new Error("Authorization: Basic dTpw"), [])).not.toContain("dTpw");
    expect(scrubError(new Error("Bearer abc.def"), [])).not.toContain("abc.def");
  });

  it("ignores empty secrets and handles non-errors", () => {
    expect(scrubError("plain", [""])).toBe("plain");
    expect(scrubError({ status: 500 }, [])).toContain("500");
    expect(scrubError(null, [])).toBe("unknown error");
  });
});

describe("scrubError setup codes", () => {
  it("removes a setup code", () => {
    const code = "osc_" + "abcdefghijklmnopqrstuvwxyz234567";
    const out = scrubError(new Error(`redeem ${code} failed`), []);
    expect(out).not.toContain(code);
    expect(out).toContain("osc_[redacted]");
  });
});
