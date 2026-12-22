// src/sync/Reconciler.ts
import { LocalDatabase } from "../db/LocalDatabase";
import { VaultAdapter } from "../vault/VaultAdapter";
import { VaultWatcher } from "../vault/VaultWatcher";
import { VaultWriter } from "../vault/VaultWriter";
import { fileDocPath } from "../vault/pathSafety";
import { encodeFileId } from "../model/FileDoc";

export class Reconciler {
  constructor(
    private db: LocalDatabase,
    private adapter: VaultAdapter,
    private watcher: VaultWatcher,
    private writer: VaultWriter
  ) {}

  async run(): Promise<void> {
    const vaultPaths = await this.adapter.listFiles();
    const vaultSet = new Set(vaultPaths);
    const dbDocs = await this.db.allFiles();
    const dbById = new Map(dbDocs.map((d) => [d._id, d]));

    // Vault -> DB: push files that are new or newer on disk. The watcher skips
    // paths that do not sync (dot-folders) and files over the size limit.
    for (const path of vaultPaths) {
      const stat = await this.adapter.stat(path);
      const doc = dbById.get(encodeFileId(path));
      // Newer-on-disk wins, tombstones included: a file that post-dates a
      // tombstone was restored or recreated after the delete, so it is pushed
      // back. A file older than the tombstone means the delete came later and
      // is applied to the vault by the second loop.
      if (!doc || stat.mtime > doc.mtime) {
        await this.watcher.onCreateOrModify(path);
      }
    }

    // DB -> Vault: apply deletions, DB-only files, and DB-newer files.
    // Loop 1 may have resurrected tombstoned docs (a file restored on disk while
    // the plugin was not running), so re-read each doc instead of trusting the
    // snapshot — acting on a stale tombstone here would delete that live file.
    // A doc that waited for chunks is not stored across starts; it comes
    // through this loop again, and the writer waits again if a chunk is missing.
    for (const stale of dbDocs) {
      const doc = await this.db.getFile(stale._id);
      if (!doc) continue;

      // The path rule, before the doc's path touches the vault.
      const path = fileDocPath(doc);
      if (path === null) {
        console.warn(
          `VadeVault: dropped doc that fails the path rule: ` +
            `${JSON.stringify(doc._id)} / ${JSON.stringify(doc.path)}`
        );
        continue;
      }

      if (doc.deleted) {
        await this.writer.apply(doc);
        continue;
      }
      if (!vaultSet.has(path)) {
        await this.writer.apply(doc);
        continue;
      }
      const stat = await this.adapter.stat(path);
      if (doc.mtime > stat.mtime) {
        await this.writer.apply(doc);
      }
    }
  }
}
