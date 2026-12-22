// tests/vault/PendingChunks.test.ts
import { describe, it, expect } from "vitest";
import { PendingChunks } from "../../src/vault/PendingChunks";

describe("PendingChunks", () => {
  it("starts empty", () => {
    expect(new PendingChunks().size).toBe(0);
  });

  it("reports an entry as ready only when its last missing chunk arrives", () => {
    const p = new PendingChunks();
    p.set("a.md", "f:a.md", ["h:1", "h:2"]);
    expect(p.arrived("h:1")).toEqual([]);
    expect(p.size).toBe(1);
    expect(p.arrived("h:2")).toEqual([{ path: "a.md", docId: "f:a.md" }]);
    expect(p.size).toBe(0);
  });

  it("replaces the entry for a path with the newer doc's missing ids", () => {
    const p = new PendingChunks();
    p.set("a.md", "f:a.md", ["h:old"]);
    p.set("a.md", "f:a.md", ["h:new"]);
    expect(p.size).toBe(1);
    expect(p.arrived("h:old")).toEqual([]);
    expect(p.arrived("h:new")).toEqual([{ path: "a.md", docId: "f:a.md" }]);
  });

  it("wakes every path that waits for one chunk", () => {
    const p = new PendingChunks();
    p.set("a.md", "f:a.md", ["h:shared"]);
    p.set("b.md", "f:b.md", ["h:shared", "h:other"]);
    expect(p.arrived("h:shared")).toEqual([{ path: "a.md", docId: "f:a.md" }]);
    expect(p.arrived("h:other")).toEqual([{ path: "b.md", docId: "f:b.md" }]);
  });

  it("delete clears the entry for a path", () => {
    const p = new PendingChunks();
    p.set("a.md", "f:a.md", ["h:1"]);
    expect(p.delete("a.md")).toBe(true);
    expect(p.delete("a.md")).toBe(false);
    expect(p.arrived("h:1")).toEqual([]);
    expect(p.size).toBe(0);
  });
});
