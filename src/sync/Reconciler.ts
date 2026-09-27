// src/sync/Reconciler.ts
import { LocalDatabase } from "../db/LocalDatabase";
import { VaultAdapter } from "../vault/VaultAdapter";
import { VaultWatcher } from "../vault/VaultWatcher";
import { VaultWriter } from "../vault/VaultWriter";

export class Reconciler {
  constructor(
    private db: LocalDatabase,
    private adapter: VaultAdapter,
    private watcher: VaultWatcher,
    private writer: VaultWriter
  ) {}

  async run(): Promise<void> {
    const notePaths = await this.adapter.listNotes();
    const noteSet = new Set(notePaths);
    const dbDocs = await this.db.allFiles();
    const dbById = new Map(dbDocs.map((d) => [d._id, d]));

    // Vault -> DB: push notes that are new or newer on disk.
    for (const path of notePaths) {
      const stat = await this.adapter.stat(path);
      const doc = dbById.get(path);
      if (!doc || doc.deleted || stat.mtime > doc.mtime) {
        await this.watcher.onCreateOrModify(path);
      }
    }

    // DB -> Vault: apply deletions, DB-only notes, and DB-newer notes.
    for (const doc of dbDocs) {
      if (doc.deleted) {
        await this.writer.apply(doc);
        continue;
      }
      if (!noteSet.has(doc.path)) {
        await this.writer.apply(doc);
        continue;
      }
      const stat = await this.adapter.stat(doc.path);
      if (doc.mtime > stat.mtime) {
        await this.writer.apply(doc);
      }
    }
  }
}
