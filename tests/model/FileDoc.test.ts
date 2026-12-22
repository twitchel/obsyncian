// tests/model/FileDoc.test.ts
import { describe, it, expect } from "vitest";
import {
  decodeFileId,
  encodeFileId,
  isNote,
  makeNoteDoc,
  makeNoteTombstone,
} from "../../src/model/FileDoc";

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

describe("encodeFileId / decodeFileId", () => {
  it("prefixes the path with f:", () => {
    expect(encodeFileId("Notes/a.md")).toBe("f:Notes/a.md");
  });

  it.each([
    ["an _-prefixed folder", "_templates/daily.md"],
    ["an _-prefixed file", "_a.md"],
    ["unicode", "Notizen/Grüße 日本語 🙂.md"],
    ["spaces", "My Notes/a b  c.md"],
  ])("round-trips %s", (_label, path) => {
    const id = encodeFileId(path);
    expect(id.startsWith("_")).toBe(false);
    expect(decodeFileId(id)).toBe(path);
  });

  it("applies no Unicode normalization", () => {
    const nfd = "Café.md";
    expect(decodeFileId(encodeFileId(nfd))).toBe(nfd);
    expect(encodeFileId(nfd)).not.toBe(encodeFileId(nfd.normalize("NFC")));
  });

  it("is case-sensitive", () => {
    expect(encodeFileId("A.md")).not.toBe(encodeFileId("a.md"));
  });

  it("returns null for an id without the f: prefix", () => {
    expect(decodeFileId("a.md")).toBeNull();
    expect(decodeFileId("h:abc")).toBeNull();
    expect(decodeFileId("m:vault")).toBeNull();
    expect(decodeFileId("F:a.md")).toBeNull();
  });
});

describe("makeNoteDoc", () => {
  it("builds a format 2 note doc with an f: id", () => {
    const doc = makeNoteDoc("a.md", "hello", { mtime: 111, ctime: 100 });
    expect(doc).toEqual({
      _id: "f:a.md",
      type: "note",
      format: 2,
      path: "a.md",
      mtime: 111,
      ctime: 100,
      size: 5,
      content: "hello",
    });
  });

  it("counts size in UTF-8 bytes, not characters", () => {
    expect(makeNoteDoc("a.md", "é", { mtime: 1, ctime: 1 }).size).toBe(2);
    expect(makeNoteDoc("a.md", "日本", { mtime: 1, ctime: 1 }).size).toBe(6);
    expect(makeNoteDoc("a.md", "🙂", { mtime: 1, ctime: 1 }).size).toBe(4);
  });

  // The rev hash is the MD5 of the doc JSON, so key order is part of the revision.
  it("uses a fixed key order", () => {
    const doc = makeNoteDoc("a.md", "hello", { mtime: 1, ctime: 1 });
    expect(Object.keys(doc)).toEqual([
      "_id", "type", "format", "path", "mtime", "ctime", "size", "content",
    ]);
  });
});

describe("makeNoteTombstone", () => {
  it("builds a tombstone with empty content, size 0 and a fixed key order", () => {
    const live = { ...makeNoteDoc("a.md", "hello", { mtime: 1, ctime: 7 }), _rev: "1-x" };
    const tomb = makeNoteTombstone(live, 50);
    expect(tomb).toEqual({
      _id: "f:a.md",
      _rev: "1-x",
      type: "note",
      format: 2,
      path: "a.md",
      mtime: 50,
      ctime: 7,
      size: 0,
      deleted: true,
      content: "",
    });
    expect(Object.keys(tomb)).toEqual([
      "_id", "_rev", "type", "format", "path", "mtime", "ctime", "size", "deleted", "content",
    ]);
  });
});
