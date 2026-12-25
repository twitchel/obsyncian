// src/db/LocalDatabase.ts
import type PouchDB from "pouchdb-core";
import { decodeFileId, encodeFileId, FILE_ID_PREFIX, FileDoc, makeTombstone } from "../model/FileDoc";
import {
  BINARY_CHUNK_RAW_BYTES,
  ChunkDoc,
  CHUNK_BYTES,
  chunkFileDoc,
  isChunkId,
  MAX_FILE_BYTES,
  utf8ByteLength,
  verifyChunk,
} from "../model/ChunkDoc";
import { Sha256Hex, sha256Hex } from "../model/sha256";
import { base64DecodedLength, decodeBase64Into } from "../model/base64";

// Bounded so a genuinely stuck document surfaces its error instead of spinning.
const PUT_CONFLICT_RETRIES = 5;

// The joined data of a file's chunks (text for a note, bytes for a binary), the
// chunk ids that are not usable yet, or the reason the doc is refused for good
// (its sizes or its data are wrong).
export type ChildrenRead<T = string> =
  | { ok: true; data: T }
  | { ok: false; missing: string[] }
  | { ok: false; refused: string };

// A file doc as the changes feed and allDocs return it with conflicts: true.
export type ConflictedFile = FileDoc & { _conflicts?: string[] };

// A binary chunk holds fewer file bytes than a note chunk, so it gets more
// children for the same MAX_FILE_BYTES.
const MAX_NOTE_CHILDREN = Math.ceil(MAX_FILE_BYTES / CHUNK_BYTES);
const MAX_BINARY_CHILDREN = Math.ceil(MAX_FILE_BYTES / BINARY_CHUNK_RAW_BYTES);

// Exactly one of content (a string) and children (chunk ids). The sizes are
// bounded here, so an untrusted doc cannot name a file over MAX_FILE_BYTES.
function hasOneBody(d: { type?: unknown; content?: unknown; children?: unknown; size?: unknown }): boolean {
  if ((d.content === undefined) === (d.children === undefined)) return false;
  if (typeof d.size === "number" && d.size > MAX_FILE_BYTES) return false;
  if (d.content !== undefined) return typeof d.content === "string";
  return (
    Array.isArray(d.children) &&
    d.children.length <= (d.type === "binary" ? MAX_BINARY_CHILDREN : MAX_NOTE_CHILDREN) &&
    typeof d.size === "number" &&
    Number.isInteger(d.size) &&
    d.size >= 0 &&
    d.children.every(isChunkId)
  );
}

// A format 2 reader sees only file ids with a known format. This hides the v1
// docs (bare path ids) and makes a new id prefix an additive change.
function isFileDoc(doc: unknown): doc is FileDoc {
  if (typeof doc !== "object" || doc === null) return false;
  const d = doc as Partial<FileDoc>;
  return (
    typeof d._id === "string" &&
    decodeFileId(d._id) !== null &&
    (d.type === "note" || d.type === "binary") &&
    d.format === 2 &&
    hasOneBody(d)
  );
}

// The ids that start with `prefix`, as an allDocs range. The end key is the
// prefix with its last character incremented, exclusive, so the range is exact
// in any collation that orders strings by code unit or by UTF-8 byte.
function prefixRange(prefix: string): { startkey: string; endkey: string; inclusive_end: false } {
  const last = prefix.charCodeAt(prefix.length - 1);
  return {
    startkey: prefix,
    endkey: prefix.slice(0, -1) + String.fromCharCode(last + 1),
    inclusive_end: false,
  };
}

function refuseSize(): { ok: false; refused: string } {
  console.warn(`VadeVault: refused a chunked file: chunk bytes do not match its size`);
  return { ok: false, refused: "size mismatch" };
}

function refuseBase64(): { ok: false; refused: string } {
  console.warn(`VadeVault: refused a chunked binary: a chunk is not base64`);
  return { ok: false, refused: "bad base64" };
}

export class LocalDatabase {
  // One feed per subscriber, so a second onChange cannot orphan the first.
  private feeds = new Set<PouchDB.Core.Changes<FileDoc>>();
  // One in-flight mutation per document id. Serialising at the source is what
  // keeps concurrent writes from conflicting; the 409 retry below only covers
  // writers outside this instance (replication).
  private queues = new Map<string, Promise<void>>();

  constructor(
    private db: PouchDB.Database,
    private sha256: Sha256Hex = sha256Hex
  ) {}

  private serialize<T>(id: string, op: () => Promise<T>): Promise<T> {
    const prior = this.queues.get(id) ?? Promise.resolve();
    const next = prior.catch(() => undefined).then(op);
    const tracked = next.then(
      () => undefined,
      () => undefined
    );
    this.queues.set(id, tracked);
    void tracked.then(() => {
      if (this.queues.get(id) === tracked) this.queues.delete(id);
    });
    return next;
  }

  // Obsidian emits create+modify bursts and startup reconciliation can overlap
  // live events, so writes for one note are serialised per id. A 409 can still
  // come from replication writing underneath us, so re-read and retry.
  //
  // Deliberately no mtime comparison here: a replicated doc's mtime is
  // attacker-controlled, and gating local writes on it lets one far-future
  // value silently discard every later edit to that note. Which side wins by
  // mtime is the Reconciler's decision, made from the vault's real stat.
  //
  // A note over INLINE_MAX_BYTES is stored as chunks. The chunks go first, so
  // they get lower sequence numbers and replication pushes them no later than
  // the file doc.
  putFile(doc: FileDoc): Promise<FileDoc> {
    return this.serialize(doc._id, async () => {
      const { file, chunks } = await chunkFileDoc(doc, this.sha256);
      await this.putChunks(chunks);
      for (let attempt = 0; ; attempt++) {
        // The raw rev: a doc that getFile hides still holds the id, and a put
        // without its rev fails with 409.
        const existing = await this.getRaw(file._id);
        const toPut: FileDoc = existing ? { ...file, _rev: existing._rev } : { ...file };
        try {
          const res = await this.db.put(toPut as PouchDB.Core.PutDocument<FileDoc>);
          return { ...toPut, _rev: res.rev };
        } catch (e) {
          if ((e as PouchDB.Core.Error).status !== 409 || attempt >= PUT_CONFLICT_RETRIES) {
            throw e;
          }
        }
      }
    });
  }

  // Writes the chunks that are not stored yet. Chunks never change, so an
  // existing live id needs no write.
  private async putChunks(chunks: ChunkDoc[]): Promise<void> {
    if (chunks.length === 0) return;
    const unique = [...new Map(chunks.map((c) => [c._id, c])).values()];
    const res = await this.db.allDocs({ keys: unique.map((c) => c._id) });
    const live = new Set<string>();
    for (const row of res.rows as Array<{ id?: string; value?: { deleted?: boolean } }>) {
      if (row.id && row.value && !row.value.deleted) live.add(row.id);
    }
    const missing = unique.filter((c) => !live.has(c._id));
    if (missing.length === 0) return;
    const results = await this.db.bulkDocs(missing);
    for (const r of results as Array<{ id?: string; error?: unknown; status?: number; name?: string }>) {
      // 409: another writer stored this id first. Equal ids hold equal data.
      if (r.error && r.status !== 409) {
        throw Object.assign(new Error(`Could not store chunk ${r.id}: ${r.name}`), { status: r.status });
      }
    }
  }

  // The text of a chunked note. Never returns part of a file. The UTF-8 bytes
  // of all ids, repeats included, must equal size and stay within
  // MAX_FILE_BYTES, or the read is refused before the join.
  async readChildren(ids: string[], size: number): Promise<ChildrenRead> {
    const chunks = await this.verifiedChunks(ids);
    if (!chunks.ok) return chunks;
    let total = 0;
    for (const id of ids) total += utf8ByteLength(chunks.data.get(id) ?? "");
    if (total !== size || total > MAX_FILE_BYTES) return refuseSize();
    return { ok: true, data: ids.map((id) => chunks.data.get(id)).join("") };
  }

  // The bytes of a chunked binary. size is the raw file size. The decoded
  // length of each chunk comes from its base64 length and padding, so a wrong
  // size is refused before any decode. Each chunk decodes alone into place.
  async readBinaryChildren(ids: string[], size: number): Promise<ChildrenRead<Uint8Array>> {
    const chunks = await this.verifiedChunks(ids);
    if (!chunks.ok) return chunks;
    let total = 0;
    for (const id of ids) {
      const n = base64DecodedLength(chunks.data.get(id) ?? "");
      if (n === null) return refuseBase64();
      total += n;
    }
    if (total !== size || total > MAX_FILE_BYTES) return refuseSize();
    const out = new Uint8Array(size);
    let offset = 0;
    for (const id of ids) {
      const n = decodeBase64Into(chunks.data.get(id) ?? "", out, offset);
      if (n === null) return refuseBase64();
      offset += n;
    }
    return { ok: true, data: out };
  }

  // Reads and checks each chunk. A chunk that is absent, malformed, too large
  // or fails its hash counts as missing.
  private async verifiedChunks(
    ids: string[]
  ): Promise<{ ok: true; data: Map<string, string> } | { ok: false; missing: string[] }> {
    const keys = [...new Set(ids.filter(isChunkId))];
    const docs = new Map<string, unknown>();
    if (keys.length > 0) {
      const res = await this.db.allDocs({ keys, include_docs: true });
      for (const row of res.rows as Array<{ key: string; doc?: unknown }>) docs.set(row.key, row.doc);
    }
    const data = new Map<string, string>();
    for (const id of keys) {
      const check = await verifyChunk(id, docs.get(id), this.sha256);
      if (check.ok) data.set(id, check.data);
      else if (check.reason !== "missing") console.warn(`VadeVault: refused chunk ${id}: ${check.reason}`);
    }
    const missing = [...new Set(ids.filter((id) => !data.has(id)))];
    if (missing.length > 0) return { ok: false, missing };
    return { ok: true, data };
  }

  async getFile(id: string): Promise<FileDoc | null> {
    if (decodeFileId(id) === null) return null;
    const doc = await this.getRaw(id);
    return isFileDoc(doc) ? doc : null;
  }

  private async getRaw(id: string): Promise<{ _rev: string } | null> {
    try {
      return await this.db.get(id);
    } catch (e) {
      if ((e as PouchDB.Core.Error).status === 404) return null;
      throw e;
    }
  }

  // Same serialisation and retry as putFile — it shares the per-id queue, so a
  // delete and a write for one note cannot interleave.
  deleteFile(id: string): Promise<void> {
    return this.serialize(id, async () => {
      for (let attempt = 0; ; attempt++) {
        const existing = await this.getFile(id);
        if (!existing || existing.deleted) return;
        try {
          await this.db.put(
            makeTombstone(existing, Date.now()) as PouchDB.Core.PutDocument<FileDoc>
          );
          return;
        } catch (e) {
          if ((e as PouchDB.Core.Error).status !== 409 || attempt >= PUT_CONFLICT_RETRIES) {
            throw e;
          }
        }
      }
    });
  }

  allFiles(): Promise<FileDoc[]> {
    return this.filesWithIdPrefix(FILE_ID_PREFIX);
  }

  // Every file doc under the folder, at any depth, tombstones included.
  filesUnder(folderPath: string): Promise<FileDoc[]> {
    return this.filesWithIdPrefix(encodeFileId(`${folderPath.replace(/\/+$/, "")}/`));
  }

  private async filesWithIdPrefix(prefix: string): Promise<FileDoc[]> {
    const res = await this.db.allDocs<FileDoc>({ include_docs: true, ...prefixRange(prefix) });
    const docs: FileDoc[] = [];
    for (const row of res.rows) {
      if (isFileDoc(row.doc)) docs.push(row.doc);
    }
    return docs;
  }

  // The file docs that have losing leaf revisions, each with the winner's
  // content and the ids of the losing revisions. Reads nothing else.
  async conflictedFiles(): Promise<ConflictedFile[]> {
    const res = await this.db.allDocs<FileDoc>({
      include_docs: true,
      conflicts: true,
      ...prefixRange(FILE_ID_PREFIX),
    });
    const out: ConflictedFile[] = [];
    for (const row of res.rows) {
      const doc = row.doc as (FileDoc & { _conflicts?: string[] }) | undefined;
      if (isFileDoc(doc) && doc._conflicts && doc._conflicts.length > 0) out.push(doc);
    }
    return out;
  }

  // The current winner of one file doc with its losing revision ids, or null.
  async conflictedFile(id: string): Promise<ConflictedFile | null> {
    if (decodeFileId(id) === null) return null;
    try {
      const doc = await this.db.get(id, { conflicts: true });
      return isFileDoc(doc) ? (doc as ConflictedFile) : null;
    } catch (e) {
      if ((e as PouchDB.Core.Error).status === 404) return null;
      throw e;
    }
  }

  // The named leaf revisions of one file doc. Null when one is gone, removed or
  // not a file doc: the leaves changed, and the feed brings the new state.
  // "all" gives the leaves only: a named rev can be an old body that is not a leaf.
  async fileLeaves(id: string, revs: string[]): Promise<FileDoc[] | null> {
    let open: Array<{ ok?: { _rev: string; _deleted?: boolean } }>;
    try {
      open = (await this.db.get(id, { open_revs: "all" })) as unknown as typeof open;
    } catch (e) {
      if ((e as PouchDB.Core.Error).status === 404) return null;
      throw e;
    }
    const live = new Map<string, unknown>();
    for (const r of open) if (r.ok && !r.ok._deleted) live.set(r.ok._rev, r.ok);
    const out: FileDoc[] = [];
    for (const rev of revs) {
      const doc = live.get(rev);
      if (!isFileDoc(doc)) return null;
      out.push(doc);
    }
    return out;
  }

  // Ends a conflict. winner, when given, is put on its _rev (the current
  // winning leaf). Then each losing leaf gets a tombstone; _purge is not used,
  // because the gateway refuses it. False, with nothing removed, when the
  // winner's _rev is no longer a leaf.
  resolveLeaves(id: string, winner: FileDoc | null, losers: string[]): Promise<boolean> {
    return this.serialize(id, async () => {
      if (winner) {
        try {
          await this.db.put(winner as PouchDB.Core.PutDocument<FileDoc>);
        } catch (e) {
          if ((e as PouchDB.Core.Error).status === 409) return false;
          throw e;
        }
      }
      if (losers.length === 0) return true;
      const results = await this.db.bulkDocs(losers.map((rev) => ({ _id: id, _rev: rev, _deleted: true })));
      for (const r of results as Array<{ error?: unknown; status?: number; name?: string }>) {
        // 409: another writer removed this leaf first.
        if (r.error && r.status !== 409) {
          throw Object.assign(new Error(`Could not remove a losing revision of ${id}: ${r.name}`), {
            status: r.status,
          });
        }
      }
      return true;
    });
  }

  // onChunk gets the id of each chunk that arrives, so a file that waits for
  // it can retry. A doc with losing revisions carries their ids in _conflicts.
  onChange(cb: (doc: ConflictedFile) => void, onChunk?: (chunkId: string) => void): () => void {
    const feed = this.db
      .changes<FileDoc>({ since: "now", live: true, include_docs: true, conflicts: true })
      .on("change", (change) => {
        if (isFileDoc(change.doc)) cb(change.doc);
        else if (onChunk && isChunkId(change.id) && !change.deleted) onChunk(change.id);
      });
    this.feeds.add(feed);
    return () => {
      feed.cancel();
      this.feeds.delete(feed);
    };
  }
}
