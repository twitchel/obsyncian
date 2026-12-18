// tests/db/httpAuth.test.ts
import { describe, it, expect, vi } from "vitest";
import { sameOrigin, authHeadersFor, bearerFetch } from "../../src/db/httpAuth";

const LOC = "https://h.example.com/v/ovault1";
const TOKEN = "obs_c1_secret";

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
  it("sends a Bearer header to the vault location origin", () => {
    expect(authHeadersFor("https://h.example.com/v/ovault1/_bulk_docs", LOC, TOKEN)).toEqual({
      Authorization: `Bearer ${TOKEN}`,
    });
  });
  it("omits the header for a foreign origin", () => {
    expect(authHeadersFor("https://evil.example.com/x", LOC, TOKEN)).toEqual({});
  });
  it("omits the header when no token is set", () => {
    expect(authHeadersFor("https://h.example.com/x", LOC, "")).toEqual({});
  });
});

describe("bearerFetch", () => {
  const run = async (url: string, init?: RequestInit) => {
    const inner = vi.fn(async () => new Response("ok"));
    await bearerFetch(inner, LOC, TOKEN)(url, init);
    const sent = (inner.mock.calls[0] as unknown[])[1] as RequestInit;
    return { sent, headers: new Headers(sent.headers) };
  };

  it("adds the Bearer header for the vault origin", async () => {
    const { headers } = await run("https://h.example.com/v/ovault1/_changes");
    expect(headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
  });
  it("sends no Authorization to another origin, such as a redirect target", async () => {
    const { headers } = await run("https://other.example.org/v/ovault1/_changes");
    expect(headers.get("authorization")).toBeNull();
  });
  it("strips a caller-supplied Authorization for another origin", async () => {
    const { headers } = await run("https://other.example.org/x", {
      headers: { Authorization: "Bearer stolen" },
    });
    expect(headers.get("authorization")).toBeNull();
  });
  it("keeps the other headers and never puts the token in the URL", async () => {
    const inner = vi.fn(async () => new Response("ok"));
    await bearerFetch(inner, LOC, TOKEN)("https://h.example.com/v/ovault1/_changes", {
      headers: { Accept: "application/json" },
    });
    const [url, init] = inner.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).not.toContain(TOKEN);
    expect(new Headers(init.headers).get("accept")).toBe("application/json");
  });
});
