// tests/model/ChunkDoc.test.ts
import { describe, it, expect } from "vitest";
import {
  BINARY_CHUNK_RAW_BYTES,
  CHUNK_BYTES,
  INLINE_MAX_BYTES,
  MAX_CHUNK_BYTES,
  chunkFileDoc,
  isChunkId,
  makeChunkDoc,
  splitText,
  utf8ByteLength,
  verifyChunk,
} from "../../src/model/ChunkDoc";
import { makeBinaryDoc, makeNoteDoc, makeTombstone } from "../../src/model/FileDoc";
import { decodeBase64 } from "../../src/model/base64";
import { sha256Js, sha256Subtle } from "../../src/model/sha256";

const utf8 = new TextEncoder();
const stat = { mtime: 1, ctime: 1 };

describe("sizes", () => {
  it("uses 256 KiB chunks, a 256 KiB inline limit and a 1 MiB read limit", () => {
    expect(CHUNK_BYTES).toBe(256 * 1024);
    expect(INLINE_MAX_BYTES).toBe(256 * 1024);
    expect(MAX_CHUNK_BYTES).toBe(1024 * 1024);
  });

  // 192 KiB is a multiple of 3, so a full binary chunk has no base64 padding.
  it("splits binaries at 192 KiB raw, which is exactly CHUNK_BYTES of base64", () => {
    expect(BINARY_CHUNK_RAW_BYTES).toBe(192 * 1024);
    expect((BINARY_CHUNK_RAW_BYTES / 3) * 4).toBe(CHUNK_BYTES);
  });
});

describe("utf8ByteLength", () => {
  it.each(["", "abc", "é", "日本", "🙂", "a\uD800b", "x\uDC00"])("matches TextEncoder for %j", (s) => {
    expect(utf8ByteLength(s)).toBe(utf8.encode(s).length);
  });
});

describe("splitText", () => {
  it("returns no pieces for empty text", () => {
    expect(splitText("", 4)).toEqual([]);
  });

  it("splits at the byte limit and never inside a code point", () => {
    // a=1, é=2, 🙂=4 (a surrogate pair), b=1 bytes.
    expect(splitText("aé🙂b", 4)).toEqual(["aé", "🙂", "b"]);
    expect(splitText("aé🙂b", 5)).toEqual(["aé", "🙂b"]);
    expect(splitText("aaa🙂", 4)).toEqual(["aaa", "🙂"]);
  });

  it("keeps each piece at the limit or less", () => {
    const text = "héllo 日本語 🙂🙂 wörld ".repeat(50);
    for (const piece of splitText(text, 7)) expect(utf8.encode(piece).length).toBeLessThanOrEqual(7);
  });

  it("round-trips at 256 KiB with a multi-byte character at the boundary", () => {
    const text = "a".repeat(CHUNK_BYTES - 1) + "é" + "tail";
    const pieces = splitText(text);
    expect(pieces).toHaveLength(2);
    expect(utf8.encode(pieces[0]).length).toBe(CHUNK_BYTES - 1);
    expect(pieces[1].startsWith("é")).toBe(true);
    expect(pieces.join("")).toBe(text);
  });

  it("round-trips at 256 KiB with a surrogate pair at the boundary", () => {
    for (const lead of [CHUNK_BYTES - 1, CHUNK_BYTES - 2, CHUNK_BYTES - 3]) {
      const text = "a".repeat(lead) + "🙂" + "b".repeat(10);
      const pieces = splitText(text);
      expect(pieces.join("")).toBe(text);
      for (const piece of pieces) {
        // No lone surrogate at either end of a piece.
        expect(piece).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
        expect(utf8.encode(piece).length).toBeLessThanOrEqual(CHUNK_BYTES);
      }
    }
  });
});

describe("isChunkId", () => {
  it("accepts h: plus 64 lowercase hex characters only", () => {
    expect(isChunkId("h:" + "a".repeat(64))).toBe(true);
    expect(isChunkId("h:" + "A".repeat(64))).toBe(false);
    expect(isChunkId("h:" + "a".repeat(63))).toBe(false);
    expect(isChunkId("f:" + "a".repeat(64))).toBe(false);
    expect(isChunkId(42)).toBe(false);
  });
});

describe("makeChunkDoc", () => {
  it("ids the chunk by the SHA-256 of the UTF-8 bytes of data, with a fixed key order", async () => {
    const doc = await makeChunkDoc("abc", sha256Js);
    expect(doc).toEqual({
      _id: "h:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      type: "chunk",
      data: "abc",
    });
    expect(Object.keys(doc)).toEqual(["_id", "type", "data"]);
  });

  it("gives the same id with either hash implementation", async () => {
    const data = "Grüße 🙂 ".repeat(1000);
    expect((await makeChunkDoc(data, sha256Js))._id).toBe((await makeChunkDoc(data, sha256Subtle))._id);
  });
});

describe("chunkFileDoc", () => {
  it("keeps a note of exactly 256 KiB inline", async () => {
    const doc = makeNoteDoc("a.md", "a".repeat(INLINE_MAX_BYTES), stat);
    const { file, chunks } = await chunkFileDoc(doc, sha256Js);
    expect(file).toBe(doc);
    expect(chunks).toEqual([]);
  });

  it("chunks a note one byte over 256 KiB", async () => {
    const content = "a".repeat(INLINE_MAX_BYTES + 1);
    const { file, chunks } = await chunkFileDoc(makeNoteDoc("a.md", content, stat), sha256Js);
    expect(chunks.map((c) => c.data)).toEqual(["a".repeat(CHUNK_BYTES), "a"]);
    expect(file).toEqual({
      _id: "f:a.md",
      type: "note",
      format: 2,
      path: "a.md",
      mtime: 1,
      ctime: 1,
      size: INLINE_MAX_BYTES + 1,
      children: chunks.map((c) => c._id),
    });
    expect(Object.keys(file)).toEqual(["_id", "type", "format", "path", "mtime", "ctime", "size", "children"]);
  });

  // 256 KiB of UTF-16 units, but one byte more in UTF-8: the limit is in bytes.
  it("measures the limit in UTF-8 bytes, not UTF-16 units", async () => {
    const content = "a".repeat(INLINE_MAX_BYTES - 1) + "é";
    expect(content.length).toBe(INLINE_MAX_BYTES);
    const { file } = await chunkFileDoc(makeNoteDoc("a.md", content, stat), sha256Js);
    expect("children" in file).toBe(true);
  });

  it("lists repeated content once per position, in file order", async () => {
    const content = "x".repeat(CHUNK_BYTES * 2) + "end";
    const { file, chunks } = await chunkFileDoc(makeNoteDoc("a.md", content, stat), sha256Js);
    expect(chunks).toHaveLength(3);
    const children = (file as { children: string[] }).children;
    expect(children[0]).toBe(children[1]);
    expect(children).toEqual(chunks.map((c) => c._id));
  });

  it("does not chunk a tombstone", async () => {
    const tomb = { ...makeNoteDoc("a.md", "", stat), size: 0, deleted: true as const };
    const { file, chunks } = await chunkFileDoc(tomb, sha256Js);
    expect(file).toBe(tomb);
    expect(chunks).toEqual([]);
  });
});

describe("verifyChunk", () => {
  async function good(data: string) {
    return makeChunkDoc(data, sha256Js);
  }

  it("accepts a chunk whose hash matches its id", async () => {
    const doc = await good("hello");
    expect(await verifyChunk(doc._id, doc, sha256Js)).toEqual({ ok: true, data: "hello" });
  });

  it("refuses a chunk with a bad hash", async () => {
    const doc = await good("hello");
    expect(await verifyChunk(doc._id, { ...doc, data: "tampered" }, sha256Js)).toEqual({
      ok: false,
      reason: "bad hash",
    });
  });

  it("refuses a chunk over 1 MiB, and accepts one of exactly 1 MiB", async () => {
    const atLimit = await good("a".repeat(MAX_CHUNK_BYTES));
    expect((await verifyChunk(atLimit._id, atLimit, sha256Js)).ok).toBe(true);
    // 1 MiB of UTF-16 units but over 1 MiB of UTF-8 bytes.
    const over = await good("a".repeat(MAX_CHUNK_BYTES - 1) + "é");
    expect(await verifyChunk(over._id, over, sha256Js)).toEqual({ ok: false, reason: "too large" });
  });

  it.each([
    ["absent", undefined, "missing"],
    ["deleted", { _deleted: true }, "missing"],
    ["of another type", { type: "note", data: "hello" }, "malformed"],
    ["without string data", { type: "chunk", data: 5 }, "malformed"],
  ])("treats a chunk that is %s as not usable", async (_label, patch, reason) => {
    const doc = await good("hello");
    const candidate = patch === undefined ? undefined : { ...doc, ...patch };
    expect(await verifyChunk(doc._id, candidate, sha256Js)).toEqual({ ok: false, reason });
  });

  it("refuses a doc stored under a different id", async () => {
    const doc = await good("hello");
    const other = await good("other");
    expect(await verifyChunk(other._id, doc, sha256Js)).toEqual({ ok: false, reason: "malformed" });
  });
});

describe("chunkFileDoc for a binary", () => {
  // Every byte value, repeated, so each chunk holds different data.
  function bytes(n: number): Uint8Array {
    return Uint8Array.from({ length: n }, (_, i) => (i * 7 + (i >> 8)) & 255);
  }

  it("splits at 192 KiB raw into 256 KiB base64 chunks that each decode alone", async () => {
    const raw = bytes(BINARY_CHUNK_RAW_BYTES * 2 + 5);
    const { file, chunks } = await chunkFileDoc(makeBinaryDoc("p.bin", raw, stat), sha256Js);
    expect(chunks.map((c) => c.data.length)).toEqual([CHUNK_BYTES, CHUNK_BYTES, 8]);
    expect(chunks[0].data.includes("=")).toBe(false);
    expect(chunks[1].data.includes("=")).toBe(false);
    const decoded = chunks.map((c) => decodeBase64(c.data));
    expect(decoded.map((d) => d?.length)).toEqual([BINARY_CHUNK_RAW_BYTES, BINARY_CHUNK_RAW_BYTES, 5]);
    expect(decoded[0]).toEqual(raw.subarray(0, BINARY_CHUNK_RAW_BYTES));
    expect(decoded[2]).toEqual(raw.subarray(BINARY_CHUNK_RAW_BYTES * 2));
    expect(file).toEqual({
      _id: "f:p.bin",
      type: "binary",
      format: 2,
      path: "p.bin",
      mtime: 1,
      ctime: 1,
      size: raw.length,
      children: chunks.map((c) => c._id),
    });
  });

  it("chunks a small binary too: a binary never stays inline", async () => {
    const { file, chunks } = await chunkFileDoc(makeBinaryDoc("p.png", bytes(3), stat), sha256Js);
    expect(file.content).toBeUndefined();
    expect(file.children).toHaveLength(1);
    expect(chunks.map((c) => c.data)).toEqual([makeBinaryDoc("p.png", bytes(3), stat).content]);
  });

  it("stores an empty binary as zero children", async () => {
    const { file, chunks } = await chunkFileDoc(makeBinaryDoc("empty.bin", new Uint8Array(0), stat), sha256Js);
    expect(file).toMatchObject({ size: 0, children: [] });
    expect(file.content).toBeUndefined();
    expect(chunks).toEqual([]);
  });

  it("does not chunk a binary tombstone", async () => {
    const tomb = makeTombstone(makeBinaryDoc("p.png", bytes(3), stat), 2);
    const { file, chunks } = await chunkFileDoc(tomb, sha256Js);
    expect(file).toBe(tomb);
    expect(chunks).toEqual([]);
  });
});
