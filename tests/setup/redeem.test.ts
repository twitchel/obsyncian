import { describe, it, expect, vi } from "vitest";
import { redeemSetupCode, SetupLink, HttpPost } from "../../src/setup/redeem";

const CODE = "vvs_abcdefghijklmnopqrstuvwxyzabcdef".replace(/[^a-z2-7_]/g, "a");
const LOC = "https://vadevault.example.com/v/ovault1";
const TOKEN = "vvt_cred1_secretvalue";
const link: SetupLink = { location: LOC, code: CODE, host: "vadevault.example.com", insecure: false };

const ok = (body: unknown): HttpPost => async () => ({ status: 200, json: body });
const status = (s: number): HttpPost => async () => ({ status: s, json: { error: "x" } });

describe("redeemSetupCode", () => {
  it("posts the code to the origin's redeem route and returns the values", async () => {
    const post = vi.fn<HttpPost>(async () => ({ status: 200, json: { location: LOC, token: TOKEN, label: "Phone" } }));
    const r = await redeemSetupCode(link, post);
    expect(post).toHaveBeenCalledWith("https://vadevault.example.com/api/setup/redeem", { code: CODE });
    expect(r).toEqual({ ok: true, location: LOC, token: TOKEN });
  });

  it("rejects a response whose location differs from the link", async () => {
    const r = await redeemSetupCode(link, ok({ location: "https://evil.example.com/v/ovault1", token: TOKEN, label: "" }));
    expect(r.ok).toBe(false);
  });

  it("rejects a malformed token or body", async () => {
    expect((await redeemSetupCode(link, ok({ location: LOC, token: "nope", label: "" }))).ok).toBe(false);
    expect((await redeemSetupCode(link, ok({ location: LOC }))).ok).toBe(false);
    expect((await redeemSetupCode(link, ok("text"))).ok).toBe(false);
    expect((await redeemSetupCode(link, ok(null))).ok).toBe(false);
  });

  it("explains a 404 as expired or used and points to manual setup", async () => {
    const r = await redeemSetupCode(link, status(404));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.message).toMatch(/expired|already used/);
      expect(r.message).toMatch(/settings/i);
    }
  });

  it.each([400, 500])("fails clearly on %i", async (s) => {
    const r = await redeemSetupCode(link, status(s));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain(String(s));
  });

  it("says the code may be spent on a network error", async () => {
    const r = await redeemSetupCode(link, async () => {
      throw new Error(`boom ${CODE}`);
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.message).toMatch(/may be spent/);
      expect(r.message).not.toContain(CODE);
    }
  });

  it("times out without a result and says the code may be spent", async () => {
    const never: HttpPost = () => new Promise(() => {});
    const r = await redeemSetupCode(link, never, { timeoutMs: 10 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/may be spent/);
  });

  it("cancels while the request runs and ignores a late answer", async () => {
    const ctl = new AbortController();
    let resolve!: (v: { status: number; json: unknown }) => void;
    const late: HttpPost = () => new Promise((res) => (resolve = res));
    const p = redeemSetupCode(link, late, { signal: ctl.signal });
    ctl.abort();
    const r = await p;
    resolve({ status: 200, json: { location: LOC, token: TOKEN, label: "" } });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/may be spent/);
  });

  it("does not send when already cancelled", async () => {
    const ctl = new AbortController();
    ctl.abort();
    const post = vi.fn<HttpPost>();
    const r = await redeemSetupCode(link, post, { signal: ctl.signal });
    expect(post).not.toHaveBeenCalled();
    expect(r.ok).toBe(false);
  });
});
