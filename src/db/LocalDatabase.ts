// src/db/LocalDatabase.ts
import type PouchDB from "pouchdb-core";
import { FileDoc } from "../model/FileDoc";

export class LocalDatabase {
  private changesFeed: PouchDB.Core.Changes<FileDoc> | null = null;

  constructor(private db: PouchDB.Database) {}

  async putFile(doc: FileDoc): Promise<FileDoc> {
    const existing = await this.getFile(doc._id);
    const toPut: FileDoc = existing ? { ...doc, _rev: existing._rev } : { ...doc };
    const res = await this.db.put(toPut as PouchDB.Core.PutDocument<FileDoc>);
    return { ...toPut, _rev: res.rev };
  }

  async getFile(id: string): Promise<FileDoc | null> {
    try {
      return await this.db.get<FileDoc>(id);
    } catch (e) {
      if ((e as PouchDB.Core.Error).status === 404) return null;
      throw e;
    }
  }

  async deleteFile(id: string): Promise<void> {
    const existing = await this.getFile(id);
    if (!existing || existing.deleted) return;
    await this.db.put({
      ...existing,
      deleted: true,
      content: "",
      size: 0,
      mtime: Date.now(),
    } as PouchDB.Core.PutDocument<FileDoc>);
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
