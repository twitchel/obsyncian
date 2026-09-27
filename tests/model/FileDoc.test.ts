// tests/model/FileDoc.test.ts
import { describe, it, expect } from "vitest";
import { isNote, makeNoteDoc } from "../../src/model/FileDoc";

describe("isNote", () => {
  it("accepts .md paths (case-insensitive)", () => {
    expect(isNote("Notes/a.md")).toBe(true);
    expect(isNote("A.MD")).toBe(true);
  });
  it("rejects non-md paths", () => {
    expect(isNote("img/a.png")).toBe(false);
    expect(isNote("folder")).toBe(false);
  });
});

describe("makeNoteDoc", () => {
  it("builds a note doc with _id=path and size=content length", () => {
    const doc = makeNoteDoc("a.md", "hello", { mtime: 111, ctime: 100 });
    expect(doc).toEqual({
      _id: "a.md",
      type: "note",
      path: "a.md",
      content: "hello",
      mtime: 111,
      ctime: 100,
      size: 5,
    });
  });
});
