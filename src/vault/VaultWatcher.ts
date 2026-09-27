// src/vault/VaultWatcher.ts
import { LocalDatabase } from "../db/LocalDatabase";
import { VaultAdapter } from "./VaultAdapter";
import { ChangeSuppressor } from "./ChangeSuppressor";
import { isNote, isReservedDocId, makeNoteDoc } from "../model/FileDoc";

export class VaultWatcher {
  constructor(
    private db: LocalDatabase,
    private adapter: VaultAdapter,
    private suppressor: ChangeSuppressor
  ) {}

  async onCreateOrModify(path: string): Promise<void> {
    if (!isNote(path)) return;
    if (this.skipReserved(path)) return;
    if (this.suppressor.consume(path)) return;
    const content = await this.adapter.read(path);
    const stat = await this.adapter.stat(path);
    await this.db.putFile(makeNoteDoc(path, content, stat));
  }

  async onDelete(path: string): Promise<void> {
    // Obsidian fires a single event for a deleted folder, not one per child, so
    // a non-note path is treated as a folder and its notes are deleted too.
    if (!isNote(path)) {
      await this.deleteUnder(path);
      return;
    }
    if (this.skipReserved(path)) return;
    if (this.suppressor.consume(path)) return;
    await this.db.deleteFile(path);
  }

  async onRename(oldPath: string, newPath: string): Promise<void> {
    // A renamed folder likewise arrives as one event covering every note below it.
    if (!isNote(oldPath) && !isNote(newPath)) {
      await this.renameUnder(oldPath, newPath);
      return;
    }
    if (isNote(oldPath) && !isReservedDocId(oldPath) && !this.suppressor.consume(oldPath)) {
      await this.db.deleteFile(oldPath);
    }
    if (isNote(newPath) && !isReservedDocId(newPath) && !this.suppressor.consume(newPath)) {
      const content = await this.adapter.read(newPath);
      const stat = await this.adapter.stat(newPath);
      await this.db.putFile(makeNoteDoc(newPath, content, stat));
    }
  }

  private skipReserved(path: string): boolean {
    if (!isReservedDocId(path)) return false;
    console.warn(
      `Obsyncian: not syncing ${JSON.stringify(path)} — paths starting with "_" ` +
        `would form a reserved CouchDB document id.`
    );
    return true;
  }

  private async childNotesOf(folderPath: string): Promise<string[]> {
    const prefix = `${folderPath.replace(/\/+$/, "")}/`;
    const docs = await this.db.allFiles();
    return docs
      .filter((d) => !d.deleted && d.path.startsWith(prefix))
      .map((d) => d.path);
  }

  private async deleteUnder(folderPath: string): Promise<void> {
    for (const path of await this.childNotesOf(folderPath)) {
      if (this.suppressor.consume(path)) continue;
      await this.db.deleteFile(path);
    }
  }

  private async renameUnder(oldFolder: string, newFolder: string): Promise<void> {
    const oldPrefix = `${oldFolder.replace(/\/+$/, "")}/`;
    const newBase = newFolder.replace(/\/+$/, "");
    for (const oldPath of await this.childNotesOf(oldFolder)) {
      const newPath = `${newBase}/${oldPath.slice(oldPrefix.length)}`;
      await this.onRename(oldPath, newPath);
    }
  }
}
