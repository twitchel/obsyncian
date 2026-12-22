// tests/db/serverVersion.test.ts
import { describe, it, expect, vi } from "vitest";
import {
  MIN_API_LEVEL,
  MIN_SERVER_VERSION,
  SERVER_TOO_OLD,
  checkServerVersion,
} from "../../src/db/serverVersion";

const ORIGIN = "https://vade.example.com";

function json(body: unknown, status = 200): Response {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
}

describe("checkServerVersion", () => {
  it("uses the agreed constants and message", () => {
    expect(MIN_API_LEVEL).toBe(1);
    expect(MIN_SERVER_VERSION).toBe("0.2.0");
    expect(SERVER_TOO_OLD).toBe(
      "This server is too old for this plugin. Update the VadeVault server to 0.2.0 or later."
    );
  });

  it("accepts a level equal to the minimum", async () => {
    const f = vi.fn(async () => json({ version: "0.2.0", apiLevel: 1 }));
    expect(await checkServerVersion(ORIGIN, f)).toEqual({ kind: "ok" });
  });

  it("accepts a level above the minimum and a dev build", async () => {
    const f = async () => json({ version: "0.0.0-dev", apiLevel: 5 });
    expect(await checkServerVersion(ORIGIN, f)).toEqual({ kind: "ok" });
  });

  it("refuses a level below the minimum", async () => {
    const f = async () => json({ version: "0.1.0", apiLevel: 0 });
    expect(await checkServerVersion(ORIGIN, f)).toEqual({ kind: "too_old", message: SERVER_TOO_OLD });
  });

  it("refuses a missing endpoint (404)", async () => {
    const f = async () => json({ error: "not found" }, 404);
    expect(await checkServerVersion(ORIGIN, f)).toEqual({ kind: "too_old", message: SERVER_TOO_OLD });
  });

  it.each([
    ["a body that is not JSON", "<html>hi</html>"],
    ["a body with no apiLevel", { version: "0.2.0" }],
    ["a null body", "null"],
    ["a string level", { apiLevel: "1" }],
    ["a fractional level", { apiLevel: 1.5 }],
    ["a null level", { apiLevel: null }],
  ])("refuses %s", async (_name, body) => {
    const f = async () => json(body);
    expect(await checkServerVersion(ORIGIN, f)).toEqual({ kind: "too_old", message: SERVER_TOO_OLD });
  });

  it("does not call a network error too old", async () => {
    const f = async () => {
      throw new Error("failed to fetch https://vade.example.com/api/version");
    };
    expect(await checkServerVersion(ORIGIN, f)).toEqual({ kind: "unreachable" });
  });

  it("does not call a server error too old", async () => {
    const f = async () => json({}, 503);
    expect(await checkServerVersion(ORIGIN, f)).toEqual({ kind: "unreachable" });
  });

  it("requests /api/version on the origin with no Authorization header", async () => {
    const f = vi.fn(async (_i: string | Request, _init?: RequestInit) =>
      json({ version: "0.2.0", apiLevel: 1 })
    );
    await checkServerVersion(ORIGIN, f);
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0];
    expect(url).toBe("https://vade.example.com/api/version");
    expect(new Headers(init?.headers).has("Authorization")).toBe(false);
  });
});
