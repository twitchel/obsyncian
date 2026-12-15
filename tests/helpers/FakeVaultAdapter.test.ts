// tests/helpers/FakeVaultAdapter.test.ts
import { describe, it, expect } from "vitest";
import { FakeVaultAdapter } from "./FakeVaultAdapter";

describe("FakeVaultAdapter", () => {
  it("write then read round-trips", async () => {
    const a = new FakeVaultAdapter();
    await a.write("a.md", "hello");
    expect(await a.read("a.md")).toBe("hello");
    expect(await a.exists("a.md")).toBe(true);
  });

  it("stat reports size and mtime", async () => {
    const a = new FakeVaultAdapter();
    a.now = 500;
    await a.write("a.md", "hello");
    const s = await a.stat("a.md");
    expect(s.size).toBe(5);
    expect(s.mtime).toBe(500);
  });

  it("delete removes the file", async () => {
    const a = new FakeVaultAdapter();
    await a.write("a.md", "hi");
    await a.delete("a.md");
    expect(await a.exists("a.md")).toBe(false);
  });

  it("listNotes returns only .md paths", async () => {
    const a = new FakeVaultAdapter();
    await a.write("a.md", "1");
    await a.write("img/p.png", "2");
    expect(await a.listNotes()).toEqual(["a.md"]);
  });
});
