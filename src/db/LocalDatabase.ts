// src/db/LocalDatabase.ts
import type PouchDB from "pouchdb-core";
import { FileDoc } from "../model/FileDoc";

// Bounded so a genuinely stuck document surfaces its error instead of spinning.
const PUT_CONFLICT_RETRIES = 5;

export class LocalDatabase {
  private changesFeed: PouchDB.Core.Changes<FileDoc> | null = null;

  constructor(private db: PouchDB.Database) {}

  // Read-rev-then-put races whenever two writes for one note overlap (Obsidian
  // emits create+modify bursts, and startup reconciliation can run alongside
  // live events). Losing that race must not drop the edit, so re-read the
  // winning revision and try again rather than surfacing a 409.
  async putFile(doc: FileDoc): Promise<FileDoc> {
    for (let attempt = 0; ; attempt++) {
      const existing = await this.getFile(doc._id);
      // Last-write-wins is by mtime, not by who retries last: a write that lost
      // the race must not put its older payload over the newer winner.
      if (existing && existing.mtime > doc.mtime) return existing;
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
  }

  async getFile(id: string): Promise<FileDoc | null> {
    try {
      return await this.db.get<FileDoc>(id);
    } catch (e) {
      if ((e as PouchDB.Core.Error).status === 404) return null;
      throw e;
    }
  }

  // Same read-then-put race as putFile, so it retries the same way.
  async deleteFile(id: string): Promise<void> {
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
    this.changesFeed = this.db
      .changes<FileDoc>({ since: "now", live: true, include_docs: true })
      .on("change", (change) => {
        const doc = change.doc as FileDoc | undefined;
        if (doc && doc.type === "note") cb(doc);
      });
    return () => this.changesFeed?.cancel();
  }
}
