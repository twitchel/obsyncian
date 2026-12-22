// src/model/ChunkDoc.ts
// Content-addressed chunks of a large file. Pure — no Obsidian import.
import { FileDoc, InlineFileDoc } from "./FileDoc";
import { Sha256Hex } from "./sha256";

// Key order matters for the same reason as FileDoc: equal chunks, equal revisions.
export interface ChunkDoc {
  _id: string; // CHUNK_ID_PREFIX + lowercase hex SHA-256 of the UTF-8 bytes of data
  _rev?: string;
  type: "chunk";
  data: string;
}

export const CHUNK_ID_PREFIX = "h:";
// Writer target for one chunk, in UTF-8 bytes of data.
export const CHUNK_BYTES = 256 * 1024;
// A binary splits its raw bytes at this size: 4/3 of it is exactly CHUNK_BYTES
// of base64, with no padding, so each chunk decodes alone.
export const BINARY_CHUNK_RAW_BYTES = (CHUNK_BYTES / 4) * 3;
// A note of this many UTF-8 bytes or less stays inline in content.
export const INLINE_MAX_BYTES = 256 * 1024;
// A reader refuses a larger chunk: a memory guard against a hostile server.
export const MAX_CHUNK_BYTES = 1024 * 1024;

// A hard ceiling on the size of one file doc from an untrusted source, in file
// bytes (see FileDoc size). The stored base64 of a binary is 4/3 of this. The
// user size setting can only be lower.
export const MAX_FILE_BYTES = 64 * 1024 * 1024;

const CHUNK_ID = /^h:[0-9a-f]{64}$/;

export function isChunkId(id: unknown): id is string {
  return typeof id === "string" && CHUNK_ID.test(id);
}

const utf8 = new TextEncoder();

// UTF-8 bytes of the code point at s[i] and the UTF-16 units it takes, packed
// as bytes * 4 + units. A lone surrogate counts as U+FFFD, as TextEncoder does.
function codePointSize(s: string, i: number): number {
  const c = s.charCodeAt(i);
  if (c < 0x80) return 1 * 4 + 1;
  if (c < 0x800) return 2 * 4 + 1;
  if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
    const d = s.charCodeAt(i + 1);
    if (d >= 0xdc00 && d <= 0xdfff) return 4 * 4 + 2;
  }
  return 3 * 4 + 1;
}

// The UTF-8 length of s without an encoded copy.
export function utf8ByteLength(s: string): number {
  let bytes = 0;
  for (let i = 0; i < s.length; ) {
    const size = codePointSize(s, i);
    bytes += size >> 2;
    i += size & 3;
  }
  return bytes;
}

// Fixed-size pieces of at most maxBytes UTF-8 bytes each, cut only between
// code points, so a surrogate pair never splits.
export function splitText(text: string, maxBytes = CHUNK_BYTES): string[] {
  const pieces: string[] = [];
  let start = 0;
  let bytes = 0;
  for (let i = 0; i < text.length; ) {
    const size = codePointSize(text, i);
    if (bytes + (size >> 2) > maxBytes && i > start) {
      pieces.push(text.slice(start, i));
      start = i;
      bytes = 0;
    }
    bytes += size >> 2;
    i += size & 3;
  }
  if (start < text.length) pieces.push(text.slice(start));
  return pieces;
}

export async function makeChunkDoc(data: string, sha256: Sha256Hex): Promise<ChunkDoc> {
  return { _id: CHUNK_ID_PREFIX + (await sha256(utf8.encode(data))), type: "chunk", data };
}

// Base64 pieces of CHUNK_BYTES chars. The cut is on a 4-char group, so it is
// the cut of the raw bytes at BINARY_CHUNK_RAW_BYTES.
function splitBase64(b64: string): string[] {
  const pieces: string[] = [];
  for (let i = 0; i < b64.length; i += CHUNK_BYTES) pieces.push(b64.slice(i, i + CHUNK_BYTES));
  return pieces;
}

// The stored form of a file doc: a note stays inline at INLINE_MAX_BYTES or
// less; a larger note and every binary get children plus the chunks in file
// order (a repeated chunk repeats). An empty binary has zero children.
export async function chunkFileDoc(
  doc: FileDoc,
  sha256: Sha256Hex
): Promise<{ file: FileDoc; chunks: ChunkDoc[] }> {
  if (doc.deleted || typeof doc.content !== "string") return { file: doc, chunks: [] };
  const binary = doc.type === "binary";
  if (!binary && utf8ByteLength(doc.content) <= INLINE_MAX_BYTES) return { file: doc, chunks: [] };
  const chunks: ChunkDoc[] = [];
  const pieces = binary ? splitBase64(doc.content) : splitText(doc.content);
  for (const piece of pieces) chunks.push(await makeChunkDoc(piece, sha256));
  const inline: InlineFileDoc = doc;
  return {
    file: {
      _id: inline._id,
      type: inline.type,
      format: inline.format,
      path: inline.path,
      mtime: inline.mtime,
      ctime: inline.ctime,
      size: inline.size,
      children: chunks.map((c) => c._id),
    },
    chunks,
  };
}

export type ChunkCheck =
  | { ok: true; data: string }
  | { ok: false; reason: "missing" | "malformed" | "too large" | "bad hash" };

// Checks a replicated chunk before use: shape, size, then the hash of data
// against the id. A reader treats any failure as a missing chunk.
export async function verifyChunk(id: string, doc: unknown, sha256: Sha256Hex): Promise<ChunkCheck> {
  if (typeof doc !== "object" || doc === null) return { ok: false, reason: "missing" };
  const d = doc as Partial<ChunkDoc> & { _deleted?: boolean };
  if (d._deleted) return { ok: false, reason: "missing" };
  if (d._id !== id || d.type !== "chunk" || typeof d.data !== "string") {
    return { ok: false, reason: "malformed" };
  }
  // UTF-8 bytes are never fewer than UTF-16 units, so check the length first.
  if (d.data.length > MAX_CHUNK_BYTES) return { ok: false, reason: "too large" };
  const bytes = utf8.encode(d.data);
  if (bytes.length > MAX_CHUNK_BYTES) return { ok: false, reason: "too large" };
  if (CHUNK_ID_PREFIX + (await sha256(bytes)) !== id) return { ok: false, reason: "bad hash" };
  return { ok: true, data: d.data };
}
