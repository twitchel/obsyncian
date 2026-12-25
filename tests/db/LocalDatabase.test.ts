// tests/db/LocalDatabase.test.ts
import { describe, it, expect, vi } from "vitest";
import { LocalDatabase } from "../../src/db/LocalDatabase";
import { makeBinaryDoc, makeNoteDoc } from "../../src/model/FileDoc";
import {
  BINARY_CHUNK_RAW_BYTES,
  CHUNK_BYTES,
  INLINE_MAX_BYTES,
  MAX_FILE_BYTES,
  makeChunkDoc,
} from "../../src/model/ChunkDoc";
import { encodeBase64 } from "../../src/model/base64";
import { sha256Js } from "../../src/model/sha256";
import { createMemoryPouch } from "../helpers/pouch";

// Three chunks: two full ones, then "tail".
const LARGE = "a".repeat(CHUNK_BYTES) + "b".repeat(CHUNK_BYTES) + "tail";

// An image-like file: the PNG signature, then all 256 byte values.
const PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ...Array.from({ length: 256 }, (_, i) => i),
]);

// A PDF-like file over two binary chunks: a text header, then all 256 byte
// values in a varying order, then a text trailer.
function pdfLike(): Uint8Array {
  const head = new TextEncoder().encode("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n");
  const tail = new TextEncoder().encode("\n%%EOF\n");
  const body = Uint8Array.from({ length: BINARY_CHUNK_RAW_BYTES * 2 + 1000 }, (_, i) => (i * 31 + (i >> 9)) & 255);
  const out = new Uint8Array(head.length + body.length + tail.length);
  out.set(head, 0);
  out.set(body, head.length);
  out.set(tail, head.length + body.length);
  return out;
}

async function chunkIds(pouch: PouchDB.Database): Promise<string[]> {
  const res = await pouch.allDocs({ startkey: "h:", endkey: "h;" });
  return res.rows.map((r) => r.id);
}

describe("LocalDatabase", () => {
  it("puts and gets a note doc", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    const stored = await db.putFile(makeNoteDoc("a.md", "hi", { mtime: 1, ctime: 1 }));
    expect(stored._rev).toBeDefined();
    const got = await db.getFile("f:a.md");
    expect(got?.content).toBe("hi");
  });

  it("getFile returns null for missing doc", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    expect(await db.getFile("f:nope.md")).toBeNull();
  });

  it("updates an existing doc without conflict", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    await db.putFile(makeNoteDoc("a.md", "one", { mtime: 1, ctime: 1 }));
    await db.putFile(makeNoteDoc("a.md", "two", { mtime: 2, ctime: 1 }));
    const got = await db.getFile("f:a.md");
    expect(got?.content).toBe("two");
  });

  it("soft-deletes a doc", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    await db.putFile(makeNoteDoc("a.md", "hi", { mtime: 1, ctime: 1 }));
    await db.deleteFile("f:a.md");
    const got = await db.getFile("f:a.md");
    expect(got?.deleted).toBe(true);
    expect(got?.content).toBe("");
  });

  it("allFiles returns note docs including deleted", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    await db.putFile(makeNoteDoc("a.md", "hi", { mtime: 1, ctime: 1 }));
    await db.putFile(makeNoteDoc("b.md", "yo", { mtime: 1, ctime: 1 }));
    await db.deleteFile("f:b.md");
    const all = await db.allFiles();
    expect(all.map((d) => d._id).sort()).toEqual(["f:a.md", "f:b.md"]);
  });

  // Review finding 5 (Important): putFile read the _rev then put with no retry,
  // so two overlapping writes to one note (Obsidian bursts create+modify, and the
  // reconciler can overlap live events) threw 409 and silently lost an edit.
  it("survives concurrent writes to the same note", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    await db.putFile(makeNoteDoc("a.md", "base", { mtime: 1, ctime: 1 }));
    await Promise.all([
      db.putFile(makeNoteDoc("a.md", "one", { mtime: 2, ctime: 1 })),
      db.putFile(makeNoteDoc("a.md", "two", { mtime: 3, ctime: 1 })),
    ]);
    // Serialised per document id, so the later call is the one that lands —
    // deterministic rather than "whichever won the race".
    expect((await db.getFile("f:a.md"))?.content).toBe("two");
  });

  // A replicated document's mtime is attacker-controlled, so it must never gate
  // a local write: a far-future mtime would otherwise silently discard every
  // subsequent local edit to that note, forever.
  it("a remote document's mtime cannot block local writes", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    await db.putFile({
      _id: "f:a.md", type: "note", format: 2, path: "a.md",
      mtime: Number.MAX_SAFE_INTEGER, ctime: 1, size: 7, content: "hostile",
    });

    await db.putFile(makeNoteDoc("a.md", "my edit", { mtime: Date.now(), ctime: 1 }));

    expect((await db.getFile("f:a.md"))?.content).toBe("my edit");
  });

  it("serialises concurrent deletes and writes without conflicting", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    await db.putFile(makeNoteDoc("a.md", "base", { mtime: 1, ctime: 1 }));
    await Promise.all([
      db.putFile(makeNoteDoc("a.md", "edit", { mtime: 2, ctime: 1 })),
      db.deleteFile("f:a.md"),
    ]);
    expect((await db.getFile("f:a.md"))?.deleted).toBe(true);
  });

  it("onChange fires for note doc writes", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    const seen: string[] = [];
    const unsub = db.onChange((d) => seen.push(d._id));
    await db.putFile(makeNoteDoc("a.md", "hi", { mtime: 1, ctime: 1 }));
    await new Promise((r) => setTimeout(r, 100));
    unsub();
    expect(seen).toContain("f:a.md");
  });

  it("onChange keeps several subscriptions and unsubscribes each on its own", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    const first: string[] = [];
    const second: string[] = [];
    const unsubFirst = db.onChange((d) => first.push(d._id));
    const unsubSecond = db.onChange((d) => second.push(d._id));
    await db.putFile(makeNoteDoc("a.md", "hi", { mtime: 1, ctime: 1 }));
    await new Promise((r) => setTimeout(r, 100));
    expect(first).toContain("f:a.md");
    expect(second).toContain("f:a.md");

    unsubFirst();
    await db.putFile(makeNoteDoc("b.md", "hi", { mtime: 1, ctime: 1 }));
    await new Promise((r) => setTimeout(r, 100));
    unsubSecond();
    expect(first).not.toContain("f:b.md");
    expect(second).toContain("f:b.md");
  });

  // A format 2 reader ignores ids without a known prefix. This hides the v1
  // docs, whose id is the bare path, and keeps a new prefix additive.
  describe("docs it does not read", () => {
    const v1Doc = {
      _id: "a.md", type: "note", path: "a.md", content: "v1",
      mtime: 1, ctime: 1, size: 2,
    };
    const unknownPrefix = { ...v1Doc, _id: "x:a.md" };
    const unknownFormat = { ...v1Doc, _id: "f:c.md", path: "c.md", format: 3 };
    const noFormat = { ...v1Doc, _id: "f:d.md", path: "d.md" };

    async function seeded() {
      const pouch = createMemoryPouch();
      const db = new LocalDatabase(pouch);
      for (const doc of [v1Doc, unknownPrefix, unknownFormat, noFormat]) await pouch.put(doc);
      return { pouch, db };
    }

    it("getFile returns null for a v1 id, an unknown prefix or an unknown format", async () => {
      const { db } = await seeded();
      expect(await db.getFile("a.md")).toBeNull();
      expect(await db.getFile("x:a.md")).toBeNull();
      expect(await db.getFile("f:c.md")).toBeNull();
      expect(await db.getFile("f:d.md")).toBeNull();
    });

    it("allFiles returns only format 2 file docs", async () => {
      const { db } = await seeded();
      await db.putFile(makeNoteDoc("b.md", "v2", { mtime: 1, ctime: 1 }));
      expect((await db.allFiles()).map((d) => d._id)).toEqual(["f:b.md"]);
    });

    it("onChange does not fire for them", async () => {
      const { pouch, db } = await seeded();
      const seen: string[] = [];
      const unsub = db.onChange((d) => seen.push(d._id));
      await pouch.put({ ...v1Doc, _id: "e.md", path: "e.md" });
      await pouch.put({ ...unknownPrefix, _id: "x:e.md" });
      await pouch.put({ ...unknownFormat, _id: "f:e.md", path: "e.md" });
      await db.putFile(makeNoteDoc("b.md", "v2", { mtime: 1, ctime: 1 }));
      await new Promise((r) => setTimeout(r, 100));
      unsub();
      expect(seen).toEqual(["f:b.md"]);
    });

    it("putFile and deleteFile do not touch the v1 doc of the same path", async () => {
      const { pouch, db } = await seeded();
      await db.putFile(makeNoteDoc("a.md", "v2", { mtime: 2, ctime: 1 }));
      await db.deleteFile("f:a.md");
      expect((await pouch.get<{ content: string }>("a.md")).content).toBe("v1");
    });
  });

  // Folder fan-out reads one allDocs key range instead of every doc.
  describe("filesUnder", () => {
    it("returns the docs under a folder, at any depth", async () => {
      const db = new LocalDatabase(createMemoryPouch());
      for (const p of ["notes/a.md", "notes/sub/b.md", "other/c.md"]) {
        await db.putFile(makeNoteDoc(p, "x", { mtime: 1, ctime: 1 }));
      }
      expect((await db.filesUnder("notes")).map((d) => d.path)).toEqual([
        "notes/a.md", "notes/sub/b.md",
      ]);
    });

    it("does not match a sibling folder or file with the same name prefix", async () => {
      const db = new LocalDatabase(createMemoryPouch());
      for (const p of ["notes/a.md", "notes2/b.md", "notes.md", "notes-old/c.md", "notesé/d.md"]) {
        await db.putFile(makeNoteDoc(p, "x", { mtime: 1, ctime: 1 }));
      }
      expect((await db.filesUnder("notes")).map((d) => d.path)).toEqual(["notes/a.md"]);
    });

    it("accepts a trailing slash and an _-prefixed folder", async () => {
      const db = new LocalDatabase(createMemoryPouch());
      await db.putFile(makeNoteDoc("_templates/daily.md", "x", { mtime: 1, ctime: 1 }));
      expect((await db.filesUnder("_templates/")).map((d) => d.path)).toEqual([
        "_templates/daily.md",
      ]);
    });

    it("includes tombstones and skips docs it does not read", async () => {
      const pouch = createMemoryPouch();
      const db = new LocalDatabase(pouch);
      await db.putFile(makeNoteDoc("notes/a.md", "x", { mtime: 1, ctime: 1 }));
      await db.deleteFile("f:notes/a.md");
      await pouch.put({ _id: "f:notes/old.md", type: "note", path: "notes/old.md", content: "", mtime: 1, ctime: 1, size: 0 });
      const docs = await db.filesUnder("notes");
      expect(docs.map((d) => [d.path, d.deleted])).toEqual([["notes/a.md", true]]);
    });
  });

  it("deleteFile writes a format 2 tombstone", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    await db.putFile(makeNoteDoc("a.md", "hi", { mtime: 1, ctime: 1 }));
    await db.deleteFile("f:a.md");
    const got = await db.getFile("f:a.md");
    expect(got).toMatchObject({ format: 2, path: "a.md", deleted: true, content: "", size: 0 });
  });

  describe("chunked files", () => {
    it("keeps a note of 256 KiB or less inline and writes no chunks", async () => {
      const pouch = createMemoryPouch();
      const db = new LocalDatabase(pouch);
      await db.putFile(makeNoteDoc("a.md", "a".repeat(INLINE_MAX_BYTES), { mtime: 1, ctime: 1 }));
      expect((await db.getFile("f:a.md"))?.content).toHaveLength(INLINE_MAX_BYTES);
      expect(await chunkIds(pouch)).toEqual([]);
    });

    it("stores a larger note as chunks plus a file doc with children", async () => {
      const pouch = createMemoryPouch();
      const db = new LocalDatabase(pouch);
      const stored = await db.putFile(makeNoteDoc("big.md", LARGE, { mtime: 1, ctime: 1 }));
      const got = await db.getFile("f:big.md");
      expect(got?.content).toBeUndefined();
      expect(got?.children).toHaveLength(3);
      expect(stored.children).toEqual(got?.children);
      expect((await chunkIds(pouch)).sort()).toEqual([...(got?.children ?? [])].sort());
      expect(await db.readChildren(got?.children ?? [], got?.size ?? 0)).toEqual({ ok: true, data: LARGE });
    });

    // Chunks get lower sequence numbers, so replication pushes them first.
    it("writes the chunks before the file doc", async () => {
      const pouch = createMemoryPouch();
      const db = new LocalDatabase(pouch);
      await db.putFile(makeNoteDoc("big.md", LARGE, { mtime: 1, ctime: 1 }));
      const changes = await pouch.changes({ since: 0 });
      const ids = changes.results.map((r) => r.id);
      expect(ids).toHaveLength(4);
      expect(ids[ids.length - 1]).toBe("f:big.md");
      expect(ids.slice(0, -1).every((id) => id.startsWith("h:"))).toBe(true);
    });

    it("stores the same content in two files as one set of chunks", async () => {
      const pouch = createMemoryPouch();
      const db = new LocalDatabase(pouch);
      await db.putFile(makeNoteDoc("one.md", LARGE, { mtime: 1, ctime: 1 }));
      await db.putFile(makeNoteDoc("two.md", LARGE, { mtime: 1, ctime: 1 }));
      expect(await chunkIds(pouch)).toHaveLength(3);
      expect((await db.getFile("f:one.md"))?.children).toEqual((await db.getFile("f:two.md"))?.children);
    });

    it("skips chunk ids that exist", async () => {
      const pouch = createMemoryPouch();
      const db = new LocalDatabase(pouch);
      await db.putFile(makeNoteDoc("one.md", LARGE, { mtime: 1, ctime: 1 }));
      const bulk = vi.spyOn(pouch, "bulkDocs");
      await db.putFile(makeNoteDoc("two.md", LARGE + "!", { mtime: 1, ctime: 1 }));
      // Only the changed last chunk is new. put() calls bulkDocs({docs}) too, so
      // count only the array calls of the chunk write.
      const written = bulk.mock.calls
        .filter(([docs]) => Array.isArray(docs))
        .flatMap(([docs]) => (docs as Array<{ _id: string }>).map((d) => d._id));
      expect(written).toHaveLength(1);
      expect(written[0].startsWith("h:")).toBe(true);
    });

    it("does not put the file doc when a chunk write fails", async () => {
      const pouch = createMemoryPouch();
      const db = new LocalDatabase(pouch);
      // Fail the chunk write (array form) only; put() also goes through bulkDocs.
      const real = pouch.bulkDocs.bind(pouch);
      vi.spyOn(pouch, "bulkDocs").mockImplementation(((docs: unknown, ...rest: unknown[]) =>
        Array.isArray(docs)
          ? Promise.resolve([{ error: true, status: 500, name: "boom", message: "boom", id: "h:x" }])
          : (real as (...a: unknown[]) => unknown)(docs, ...rest)) as never);
      await expect(db.putFile(makeNoteDoc("big.md", LARGE, { mtime: 1, ctime: 1 }))).rejects.toThrow();
      expect(await db.getFile("f:big.md")).toBeNull();
    });

    it("hashes with the injected function", async () => {
      const hash = vi.fn(sha256Js);
      const db = new LocalDatabase(createMemoryPouch(), hash);
      await db.putFile(makeNoteDoc("big.md", LARGE, { mtime: 1, ctime: 1 }));
      expect(hash).toHaveBeenCalled();
    });

    it("deleteFile writes an inline tombstone for a chunked file", async () => {
      const db = new LocalDatabase(createMemoryPouch());
      await db.putFile(makeNoteDoc("big.md", LARGE, { mtime: 1, ctime: 1 }));
      await db.deleteFile("f:big.md");
      const got = await db.getFile("f:big.md");
      expect(got).toMatchObject({ deleted: true, content: "", size: 0 });
      expect(got?.children).toBeUndefined();
    });
  });

  describe("binary files", () => {
    it.each([
      ["image-like", PNG],
      ["PDF-like", pdfLike()],
    ])("round-trips %s bytes through putFile and readBinaryChildren", async (_label, bytes) => {
      const pouch = createMemoryPouch();
      const db = new LocalDatabase(pouch);
      await db.putFile(makeBinaryDoc("files/f.bin", bytes, { mtime: 1, ctime: 1 }));
      const got = await db.getFile("f:files/f.bin");
      expect(got).toMatchObject({ type: "binary", size: bytes.length });
      expect(got?.content).toBeUndefined();
      expect(got?.children).toHaveLength(Math.ceil(bytes.length / BINARY_CHUNK_RAW_BYTES));
      expect(await db.readBinaryChildren(got?.children ?? [], got?.size ?? -1)).toEqual({ ok: true, data: bytes });
    });

    it("counts size in raw bytes and refuses a forged size", async () => {
      const pouch = createMemoryPouch();
      const db = new LocalDatabase(pouch);
      const bytes = pdfLike();
      const stored = await db.putFile(makeBinaryDoc("f.pdf", bytes, { mtime: 1, ctime: 1 }));
      const ids = stored.children ?? [];
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      for (const forged of [bytes.length - 1, bytes.length + 1, Math.ceil((bytes.length * 4) / 3)]) {
        expect(await db.readBinaryChildren(ids, forged)).toMatchObject({ ok: false, refused: expect.any(String) });
      }
      warn.mockRestore();
      expect(await db.readBinaryChildren(ids, bytes.length)).toMatchObject({ ok: true });
    });

    it("refuses a chunk whose hash matches but whose data is not base64", async () => {
      const pouch = createMemoryPouch();
      const db = new LocalDatabase(pouch);
      const bad = await makeChunkDoc("not base64!", sha256Js);
      await pouch.put(bad);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      expect(await db.readBinaryChildren([bad._id], 8)).toMatchObject({ ok: false, refused: expect.any(String) });
      warn.mockRestore();
    });

    it("reports missing chunks of a binary without a partial result", async () => {
      const pouch = createMemoryPouch();
      const db = new LocalDatabase(pouch);
      const a = await makeChunkDoc(encodeBase64(PNG), sha256Js);
      expect(await db.readBinaryChildren([a._id], PNG.length)).toEqual({ ok: false, missing: [a._id] });
    });

    it("refuses a decoded total over MAX_FILE_BYTES", async () => {
      const pouch = createMemoryPouch();
      const db = new LocalDatabase(pouch);
      const a = await makeChunkDoc(encodeBase64(new Uint8Array(BINARY_CHUNK_RAW_BYTES)), sha256Js);
      await pouch.put(a);
      const n = MAX_FILE_BYTES / BINARY_CHUNK_RAW_BYTES + 1;
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const res = await db.readBinaryChildren(Array(Math.ceil(n)).fill(a._id), Math.ceil(n) * BINARY_CHUNK_RAW_BYTES);
      expect(res).toMatchObject({ ok: false, refused: expect.any(String) });
      warn.mockRestore();
    });

    it("deleteFile writes an inline binary tombstone", async () => {
      const db = new LocalDatabase(createMemoryPouch());
      await db.putFile(makeBinaryDoc("p.png", PNG, { mtime: 1, ctime: 1 }));
      await db.deleteFile("f:p.png");
      const got = await db.getFile("f:p.png");
      expect(got).toMatchObject({ type: "binary", deleted: true, content: "", size: 0 });
      expect(got?.children).toBeUndefined();
    });

    it("onChange fires for binary docs", async () => {
      const db = new LocalDatabase(createMemoryPouch());
      const seen: string[] = [];
      const unsub = db.onChange((d) => seen.push(`${d._id}:${d.type}`));
      await db.putFile(makeBinaryDoc("p.png", PNG, { mtime: 1, ctime: 1 }));
      await new Promise((r) => setTimeout(r, 100));
      unsub();
      expect(seen).toEqual(["f:p.png:binary"]);
    });

    // A binary chunk holds 192 KiB raw, so MAX_FILE_BYTES of raw needs more
    // children than a note does.
    it("caps the children of a binary at MAX_FILE_BYTES of raw bytes", async () => {
      const pouch = createMemoryPouch();
      const db = new LocalDatabase(pouch);
      const base = { type: "binary", format: 2, mtime: 1, ctime: 1 };
      const id = "h:" + "a".repeat(64);
      const cap = Math.ceil(MAX_FILE_BYTES / BINARY_CHUNK_RAW_BYTES);
      await pouch.put({ ...base, _id: "f:atcap.bin", path: "atcap.bin", size: MAX_FILE_BYTES, children: Array(cap).fill(id) });
      await pouch.put({ ...base, _id: "f:many.bin", path: "many.bin", size: 1, children: Array(cap + 1).fill(id) });
      await pouch.put({ ...base, _id: "f:huge.bin", path: "huge.bin", size: MAX_FILE_BYTES + 1, children: [id] });
      await pouch.put({ ...base, _id: "f:bad.bin", path: "bad.bin", type: "image", size: 1, children: [id] });
      expect((await db.allFiles()).map((d) => d._id)).toEqual(["f:atcap.bin"]);
    });
  });

  describe("readChildren", () => {
    it("reports the missing chunk ids, in order, without a partial result", async () => {
      const pouch = createMemoryPouch();
      const db = new LocalDatabase(pouch);
      const a = await makeChunkDoc("one", sha256Js);
      const b = await makeChunkDoc("two", sha256Js);
      const c = await makeChunkDoc("three", sha256Js);
      await pouch.put(b);
      expect(await db.readChildren([a._id, b._id, c._id], 11)).toEqual({ ok: false, missing: [a._id, c._id] });
    });

    it("refuses a chunk with a bad hash, treats it as missing and logs the id", async () => {
      const pouch = createMemoryPouch();
      const db = new LocalDatabase(pouch);
      const good = await makeChunkDoc("one", sha256Js);
      await pouch.put({ ...good, data: "tampered" });
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      expect(await db.readChildren([good._id], 3)).toEqual({ ok: false, missing: [good._id] });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(good._id));
      warn.mockRestore();
    });

    it("refuses a chunk over 1 MiB", async () => {
      const pouch = createMemoryPouch();
      const db = new LocalDatabase(pouch);
      const big = await makeChunkDoc("a".repeat(1024 * 1024 + 1), sha256Js);
      await pouch.put(big);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      expect(await db.readChildren([big._id], 1024 * 1024 + 1)).toEqual({ ok: false, missing: [big._id] });
      warn.mockRestore();
    });

    it("treats a malformed id as missing without a lookup", async () => {
      const db = new LocalDatabase(createMemoryPouch());
      expect(await db.readChildren(["f:a.md"], 1)).toEqual({ ok: false, missing: ["f:a.md"] });
    });

    it("refuses when the summed bytes, repeats included, differ from size", async () => {
      const pouch = createMemoryPouch();
      const db = new LocalDatabase(pouch);
      const a = await makeChunkDoc("abcd", sha256Js);
      await pouch.put(a);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      expect(await db.readChildren([a._id, a._id], 4)).toMatchObject({ ok: false, refused: expect.any(String) });
      expect(warn).toHaveBeenCalled();
      expect(warn.mock.calls.flat().join(" ")).not.toContain("abcd");
      warn.mockRestore();
    });

    it("accepts a doc that repeats one chunk id when size matches", async () => {
      const pouch = createMemoryPouch();
      const db = new LocalDatabase(pouch);
      const a = await makeChunkDoc("abcd", sha256Js);
      await pouch.put(a);
      expect(await db.readChildren([a._id, a._id, a._id], 12)).toEqual({ ok: true, data: "abcdabcdabcd" });
    });

    it("refuses a total over MAX_FILE_BYTES without a join", async () => {
      const pouch = createMemoryPouch();
      const db = new LocalDatabase(pouch);
      const a = await makeChunkDoc("a".repeat(1024 * 1024), sha256Js);
      await pouch.put(a);
      const n = MAX_FILE_BYTES / (1024 * 1024) + 1;
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const res = await db.readChildren(Array(n).fill(a._id), n * 1024 * 1024);
      expect(res).toMatchObject({ ok: false, refused: expect.any(String) });
      warn.mockRestore();
    });

    it("joins zero children to an empty file", async () => {
      const db = new LocalDatabase(createMemoryPouch());
      expect(await db.readChildren([], 0)).toEqual({ ok: true, data: "" });
    });
  });

  // A file doc has exactly one of content and children.
  it("hides a file doc with both content and children, with neither, or with bad children", async () => {
    const pouch = createMemoryPouch();
    const db = new LocalDatabase(pouch);
    const base = { type: "note", format: 2, mtime: 1, ctime: 1, size: 1 };
    const id = "h:" + "a".repeat(64);
    await pouch.put({ ...base, _id: "f:both.md", path: "both.md", content: "x", children: [id] });
    await pouch.put({ ...base, _id: "f:neither.md", path: "neither.md" });
    await pouch.put({ ...base, _id: "f:bad.md", path: "bad.md", children: ["nope"] });
    await pouch.put({ ...base, _id: "f:str.md", path: "str.md", children: id });
    await pouch.put({ ...base, _id: "f:ok.md", path: "ok.md", children: [id] });
    expect((await db.allFiles()).map((d) => d._id)).toEqual(["f:ok.md"]);
  });

  it("hides a chunked doc with too many children or a size over the cap", async () => {
    const pouch = createMemoryPouch();
    const db = new LocalDatabase(pouch);
    const base = { type: "note", format: 2, mtime: 1, ctime: 1 };
    const id = "h:" + "a".repeat(64);
    const cap = Math.ceil(MAX_FILE_BYTES / CHUNK_BYTES);
    await pouch.put({ ...base, _id: "f:many.md", path: "many.md", size: 1, children: Array(cap + 1).fill(id) });
    await pouch.put({ ...base, _id: "f:huge.md", path: "huge.md", size: MAX_FILE_BYTES + 1, children: [id] });
    await pouch.put({ ...base, _id: "f:inl.md", path: "inl.md", size: MAX_FILE_BYTES + 1, content: "x" });
    await pouch.put({ ...base, _id: "f:neg.md", path: "neg.md", size: -1, children: [id] });
    await pouch.put({ ...base, _id: "f:frac.md", path: "frac.md", size: 1.5, children: [id] });
    await pouch.put({ ...base, _id: "f:atcap.md", path: "atcap.md", size: MAX_FILE_BYTES, children: Array(cap).fill(id) });
    expect((await db.allFiles()).map((d) => d._id)).toEqual(["f:atcap.md"]);
  });

  it("onChange passes chunk arrivals to the second callback only", async () => {
    const pouch = createMemoryPouch();
    const db = new LocalDatabase(pouch);
    const files: string[] = [];
    const chunks: string[] = [];
    const unsub = db.onChange((d) => files.push(d._id), (id) => chunks.push(id));
    const chunk = await makeChunkDoc("piece", sha256Js);
    await pouch.put(chunk);
    await pouch.put({ _id: "h:not-a-hash", type: "chunk", data: "x" });
    await db.putFile(makeNoteDoc("a.md", "hi", { mtime: 1, ctime: 1 }));
    await new Promise((r) => setTimeout(r, 100));
    unsub();
    expect(files).toEqual(["f:a.md"]);
    expect(chunks).toEqual([chunk._id]);
  });

  describe("conflict leaves", () => {
    const base = { _id: "f:p.png", type: "binary", format: 2, path: "p.png", ctime: 1, size: 1 };
    const leafA = { ...base, _rev: "1-aaa", mtime: 2, content: "AQ==" };
    const leafB = { ...base, _rev: "1-bbb", mtime: 1, content: "Ag==" };

    async function conflicted() {
      const pouch = createMemoryPouch();
      await pouch.bulkDocs([leafA, leafB] as never, { new_edits: false });
      return { pouch, db: new LocalDatabase(pouch) };
    }

    it("conflictedFile returns the winner with its losing revisions", async () => {
      const { db } = await conflicted();
      const doc = await db.conflictedFile("f:p.png");
      expect(doc?._rev).toBe("1-bbb");
      expect(doc?._conflicts).toEqual(["1-aaa"]);
      expect(await db.conflictedFile("f:none.png")).toBeNull();
      expect(await db.conflictedFile("h:abc")).toBeNull();
    });

    it("fileLeaves reads each leaf, and gives null for a leaf that is gone", async () => {
      const { pouch, db } = await conflicted();
      const got = await db.fileLeaves("f:p.png", ["1-aaa", "1-bbb"]);
      expect(got?.map((d) => [d._rev, d.content])).toEqual([
        ["1-aaa", "AQ=="],
        ["1-bbb", "Ag=="],
      ]);
      await pouch.remove("f:p.png", "1-aaa");
      expect(await db.fileLeaves("f:p.png", ["1-aaa"])).toBeNull();
      expect(await db.fileLeaves("f:p.png", ["1-zzz"])).toBeNull();
    });

    it("resolveLeaves writes the winner on its parent, then removes the losing leaves", async () => {
      const { pouch, db } = await conflicted();
      expect(await db.resolveLeaves("f:p.png", { ...leafA, _rev: "1-bbb" } as never, ["1-aaa"])).toBe(true);
      const doc = await pouch.get<{ content: string }>("f:p.png", { conflicts: true });
      expect(doc.content).toBe("AQ==");
      expect(doc._rev.startsWith("2-")).toBe(true);
      expect((doc as { _conflicts?: string[] })._conflicts).toBeUndefined();
    });

    it("resolveLeaves removes nothing when the winner's parent is no longer the leaf", async () => {
      const { pouch, db } = await conflicted();
      await pouch.put({ ...leafB, _rev: "1-bbb", mtime: 5 });
      expect(await db.resolveLeaves("f:p.png", { ...leafA, _rev: "1-bbb" } as never, ["1-aaa"])).toBe(false);
      const doc = await pouch.get("f:p.png", { conflicts: true });
      expect((doc as { _conflicts?: string[] })._conflicts).toEqual(["1-aaa"]);
    });
  });
});
