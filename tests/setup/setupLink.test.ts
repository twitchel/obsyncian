import { describe, it, expect } from "vitest";
import { parseSetupLink } from "../../src/setup/setupLink";

const CODE = "vvs_" + "abcdefghijklmnopqrstuvwxyz234567".slice(0, 32);
const LOC = "https://vadevault.example.com/v/ovault1";

function params(over: Record<string, string | undefined> = {}): Record<string, string> {
  const p: Record<string, string | undefined> = { action: "vadevault-setup", v: "1", location: LOC, code: CODE, ...over };
  return Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)) as Record<string, string>;
}

describe("parseSetupLink", () => {
  it("accepts a valid link", () => {
    const r = parseSetupLink(params());
    expect(r).toEqual({ ok: true, link: { location: LOC, code: CODE, host: "vadevault.example.com", insecure: false } });
  });

  it("allows plain http and flags a remote host", () => {
    const r = parseSetupLink(params({ location: "http://vadevault.example.com/v/ovault1" }));
    expect(r.ok && r.link.insecure).toBe(true);
  });

  it("does not flag plain http on loopback", () => {
    const r = parseSetupLink(params({ location: "http://localhost:8080/v/ovault1" }));
    expect(r.ok && r.link.insecure).toBe(false);
    expect(r.ok && r.link.host).toBe("localhost:8080");
  });

  it.each([
    ["unknown version", { v: "2" }],
    ["missing version", { v: undefined }],
    ["missing location", { location: undefined }],
    ["empty location", { location: "" }],
    ["missing code", { code: undefined }],
    ["empty code", { code: "" }],
    ["wrong scheme", { location: "ftp://vadevault.example.com/v/ovault1" }],
    ["javascript scheme", { location: "javascript:alert(1)" }],
    ["userinfo", { location: "https://u:p@vadevault.example.com/v/ovault1" }],
    ["path not /v/<id>", { location: "https://vadevault.example.com/db/ovault1" }],
    ["extra path", { location: "https://vadevault.example.com/v/ovault1/extra" }],
    ["not a url", { location: "vadevault.example.com" }],
    ["code without prefix", { code: "abcdefghijklmnopqrstuvwxyz234567" }],
    ["code too short", { code: "vvs_abc" }],
    ["wrong code prefix", { code: "xyz_" + "a".repeat(32) }],
    ["code uppercase", { code: CODE.toUpperCase() }],
    ["code with bad chars", { code: "vvs_" + "1".repeat(32) }],
    ["code too long", { code: CODE + "a" }],
  ])("rejects %s", (_n, over) => {
    const r = parseSetupLink(params(over));
    expect(r.ok).toBe(false);
  });

  it("never echoes the code or location in an error", () => {
    const r = parseSetupLink(params({ code: "vvs_bad", location: "https://u:p@h.example.com/v/x" }));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).not.toContain("vvs_bad");
      expect(r.error).not.toContain("u:p");
    }
  });
});
