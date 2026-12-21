// tests/db/localDbName.test.ts
import { describe, it, expect } from "vitest";
import { localDbName } from "../../src/db/localDbName";

const loc = (id: string) => `https://vadevault.example.com/v/${id}`;

describe("localDbName", () => {
  it("includes the app id and the vault id", () => {
    expect(localDbName("app1", loc("oabc"))).toBe("vadevault-app1-oabc");
  });

  it("changes when the server vault changes", () => {
    expect(localDbName("app1", loc("oabc"))).not.toBe(localDbName("app1", loc("oxyz")));
  });

  it("changes when the Obsidian vault changes", () => {
    expect(localDbName("app1", loc("oabc"))).not.toBe(localDbName("app2", loc("oabc")));
  });

  it("ignores the server host and a trailing slash", () => {
    expect(localDbName("a", "http://h.test/v/oabc/")).toBe(localDbName("a", loc("oabc")));
  });

  it("returns null without an app id", () => {
    expect(localDbName(undefined, loc("oabc"))).toBeNull();
    expect(localDbName("", loc("oabc"))).toBeNull();
  });

  it("returns null for an empty or invalid location", () => {
    expect(localDbName("a", "")).toBeNull();
    expect(localDbName("a", "https://vadevault.example.com/other")).toBeNull();
  });
});
