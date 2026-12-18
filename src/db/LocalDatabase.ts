// src/db/LocalDatabase.ts
import type PouchDB from "pouchdb-core";
import { FileDoc } from "../model/FileDoc";

// Bounded so a genuinely stuck document surfaces its error instead of spinning.
const PUT_CONFLICT_RETRIES = 5;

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
        const existing = await this.getFile(doc._id);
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
    try {
      return await this.db.get<FileDoc>(id);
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
          await this.db.put({
            ...existing,
            deleted: true,
            content: "",
            size: 0,
            mtime: Date.now(),
          } as PouchDB.Core.PutDocument<FileDoc>);
          return;
        } catch (e) {
          if ((e as PouchDB.Core.Error).status !== 409 || attempt >= PUT_CONFLICT_RETRIES) {
            throw e;
          }
        }
      }
    });
  }

  async allFiles(): Promise<FileDoc[]> {
    const res = await this.db.allDocs<FileDoc>({ include_docs: true });
    const docs: FileDoc[] = [];
    for (const row of res.rows) {
      // allDocs types _rev as required; FileDoc leaves it optional, so the row
      // doc is narrowed by hand rather than with a type predicate.
      const doc = row.doc as FileDoc | undefined;
      if (doc && doc.type === "note") docs.push(doc);
    }
    return docs;
  }

  onChange(cb: (doc: FileDoc) => void): () => void {
    const feed = this.db
      .changes<FileDoc>({ since: "now", live: true, include_docs: true })
      .on("change", (change) => {
        const doc = change.doc as FileDoc | undefined;
        if (doc && doc.type === "note") cb(doc);
      });
    this.feeds.add(feed);
    return () => {
      feed.cancel();
      this.feeds.delete(feed);
    };
  }
}
