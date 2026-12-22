// src/db/LocalDatabase.ts
import type PouchDB from "pouchdb-core";
import { decodeFileId, encodeFileId, FILE_ID_PREFIX, FileDoc, makeNoteTombstone } from "../model/FileDoc";

// Bounded so a genuinely stuck document surfaces its error instead of spinning.
const PUT_CONFLICT_RETRIES = 5;

// A format 2 reader sees only file ids with a known format. This hides the v1
// docs (bare path ids) and makes a new id prefix an additive change.
function isFileDoc(doc: unknown): doc is FileDoc {
  if (typeof doc !== "object" || doc === null) return false;
  const d = doc as Partial<FileDoc>;
  return typeof d._id === "string" && decodeFileId(d._id) !== null && d.type === "note" && d.format === 2;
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

export class LocalDatabase {
  // One feed per subscriber, so a second onChange cannot orphan the first.
  private feeds = new Set<PouchDB.Core.Changes<FileDoc>>();
  // One in-flight mutation per document id. Serialising at the source is what
  // keeps concurrent writes from conflicting; the 409 retry below only covers
  // writers outside this instance (replication).
  private queues = new Map<string, Promise<void>>();

  constructor(private db: PouchDB.Database) {}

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
  putFile(doc: FileDoc): Promise<FileDoc> {
    return this.serialize(doc._id, async () => {
      for (let attempt = 0; ; attempt++) {
        // The raw rev: a doc that getFile hides still holds the id, and a put
        // without its rev fails with 409.
        const existing = await this.getRaw(doc._id);
        const toPut: FileDoc = existing ? { ...doc, _rev: existing._rev } : { ...doc };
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
            makeNoteTombstone(existing, Date.now()) as PouchDB.Core.PutDocument<FileDoc>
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

  onChange(cb: (doc: FileDoc) => void): () => void {
    const feed = this.db
      .changes<FileDoc>({ since: "now", live: true, include_docs: true })
      .on("change", (change) => {
        if (isFileDoc(change.doc)) cb(change.doc);
      });
    this.feeds.add(feed);
    return () => {
      feed.cancel();
      this.feeds.delete(feed);
    };
  }
}
