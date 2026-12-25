// tests/conflict/binaryConflicts.test.ts
import { describe, it, expect } from "vitest";
import { conflictSiblingPath, pickWinner, sameContent } from "../../src/conflict/binaryConflicts";

function leaf(rev: string, mtime: number, extra: Record<string, unknown> = {}) {
  return { _rev: rev, mtime, size: 3, children: [`h:${rev}`], ...extra };
}

// 2026-12-25 10:15:30.500 UTC.
const T = Date.UTC(2026, 11, 25, 10, 15, 30, 500);

describe("pickWinner", () => {
  it("picks the leaf with the highest mtime", () => {
    const leaves = [leaf("2-aaa", 5), leaf("2-ccc", 9), leaf("2-bbb", 7)];
    expect(pickWinner(leaves)._rev).toBe("2-ccc");
  });

  it("breaks an mtime tie by the higher revision id", () => {
    expect(pickWinner([leaf("2-bbb", 5), leaf("2-ccc", 5), leaf("2-aaa", 5)])._rev).toBe("2-ccc");
    expect(pickWinner([leaf("2-ccc", 5), leaf("2-bbb", 5)])._rev).toBe("2-ccc");
  });

  it("gives the same winner for any order of the leaves", () => {
    const leaves = [leaf("3-a", 4), leaf("2-z", 4), leaf("4-b", 1)];
    const winners = [leaves, [...leaves].reverse(), [leaves[1], leaves[2], leaves[0]]].map(
      (l) => pickWinner(l)._rev
    );
    expect(new Set(winners).size).toBe(1);
  });

  it("puts a leaf with content above a soft-deleted leaf with a higher mtime", () => {
    const leaves = [leaf("2-aaa", 9, { deleted: true, size: 0, children: undefined, content: "" }), leaf("2-bbb", 1)];
    expect(pickWinner(leaves)._rev).toBe("2-bbb");
  });

  it("picks a deleted leaf when every leaf is deleted", () => {
    const dead = { deleted: true, size: 0, children: undefined, content: "" };
    expect(pickWinner([leaf("2-aaa", 3, dead), leaf("2-bbb", 1, dead)])._rev).toBe("2-aaa");
  });

  it("ranks a leaf with a bad mtime lowest", () => {
    expect(pickWinner([leaf("2-zzz", Number.NaN), leaf("2-aaa", 1)])._rev).toBe("2-aaa");
    expect(pickWinner([leaf("2-zzz", "9" as unknown as number), leaf("2-aaa", 1)])._rev).toBe("2-aaa");
  });
});

describe("conflictSiblingPath", () => {
  it("puts the UTC time of the loser before the extension", () => {
    expect(conflictSiblingPath("img/photo.png", T)).toBe("img/photo (conflict 2026-12-25 101530).png");
  });

  it("uses the last dot of the file name only", () => {
    expect(conflictSiblingPath("a.b/archive.tar.gz", T)).toBe("a.b/archive.tar (conflict 2026-12-25 101530).gz");
  });

  it("adds no dot to a file with no extension", () => {
    expect(conflictSiblingPath("bin/Makefile", T)).toBe("bin/Makefile (conflict 2026-12-25 101530)");
    expect(conflictSiblingPath("dir.x/README", T)).toBe("dir.x/README (conflict 2026-12-25 101530)");
  });

  it("treats a trailing dot as no extension", () => {
    expect(conflictSiblingPath("odd.", T)).toBe("odd. (conflict 2026-12-25 101530)");
  });

  it("adds a number after a clash", () => {
    expect(conflictSiblingPath("photo.png", T, 1)).toBe("photo (conflict 2026-12-25 101530).png");
    expect(conflictSiblingPath("photo.png", T, 2)).toBe("photo (conflict 2026-12-25 101530) 2.png");
    expect(conflictSiblingPath("Makefile", T, 3)).toBe("Makefile (conflict 2026-12-25 101530) 3");
  });

  it("uses the epoch for an mtime that is not a valid time", () => {
    for (const bad of [Number.NaN, Infinity, 9e15, "x" as unknown as number]) {
      expect(conflictSiblingPath("a.png", bad)).toBe("a (conflict 1970-01-01 000000).png");
    }
  });
});

describe("sameContent", () => {
  it("is true for the same size and the same chunk list", () => {
    expect(sameContent(leaf("2-a", 1), leaf("2-b", 9, { children: ["h:2-a"] }))).toBe(true);
  });

  it("is false for another chunk list or another size", () => {
    expect(sameContent(leaf("2-a", 1), leaf("2-b", 1))).toBe(false);
    expect(sameContent(leaf("2-a", 1), leaf("2-b", 1, { children: ["h:2-a"], size: 4 }))).toBe(false);
    expect(sameContent(leaf("2-a", 1, { children: ["h:x", "h:y"] }), leaf("2-b", 1, { children: ["h:x"] }))).toBe(
      false
    );
  });

  it("compares inline content", () => {
    const a = { _rev: "2-a", mtime: 1, size: 3, content: "AQID" };
    expect(sameContent(a, { ...a, _rev: "2-b" })).toBe(true);
    expect(sameContent(a, { ...a, content: "AQIE" })).toBe(false);
    expect(sameContent(a, leaf("2-b", 1))).toBe(false);
  });
});
