// src/vault/VaultWatcher.ts
import { LocalDatabase } from "../db/LocalDatabase";
import { VaultAdapter } from "./VaultAdapter";
import { ChangeSuppressor } from "./ChangeSuppressor";
import { normalizeVaultPath } from "./pathSafety";
import { decodeFileId, encodeFileId, isNote, makeNoteDoc } from "../model/FileDoc";

// A folder may be named "Archive.md", so the path suffix cannot decide this —
// callers pass the kind from the Obsidian event (TFile vs TFolder).
export type VaultEntryKind = "file" | "folder";

// Same rule as the DB -> vault side: a path that normalizeVaultPath rejects or
// rewrites (dot-folders, "..") never enters the DB, so it cannot round-trip.
function isSyncable(path: string): boolean {
  return normalizeVaultPath(path) === path;
}

export class VaultWatcher {
  constructor(
    private db: LocalDatabase,
    private adapter: VaultAdapter,
    private suppressor: ChangeSuppressor
  ) {}

  async onCreateOrModify(path: string): Promise<void> {
    if (!isNote(path) || !isSyncable(path)) return;
    if (this.suppressor.consume(path)) return;
    const content = await this.adapter.read(path);
    const stat = await this.adapter.stat(path);
    await this.db.putFile(makeNoteDoc(path, content, stat));
  }

  // Obsidian fires a single event for a deleted folder, not one per child, so a
  // folder delete is fanned out to the notes beneath it.
  async onDelete(path: string, kind: VaultEntryKind): Promise<void> {
    if (kind === "folder") {
      await this.deleteUnder(path);
      return;
    }
    if (!isNote(path) || !isSyncable(path)) return;
    if (this.suppressor.consume(path)) return;
    await this.db.deleteFile(encodeFileId(path));
  }

  async onRename(oldPath: string, newPath: string, kind: VaultEntryKind): Promise<void> {
    // A renamed folder likewise arrives as one event covering every note below it.
    if (kind === "folder") {
      await this.renameUnder(oldPath, newPath);
      return;
    }
    if (isNote(oldPath) && isSyncable(oldPath) && !this.suppressor.consume(oldPath)) {
      await this.db.deleteFile(encodeFileId(oldPath));
    }
    if (isNote(newPath) && isSyncable(newPath) && !this.suppressor.consume(newPath)) {
      const content = await this.adapter.read(newPath);
      const stat = await this.adapter.stat(newPath);
      await this.db.putFile(makeNoteDoc(newPath, content, stat));
    }
  }

  // The path comes from the id, which the key range matched, not from the
  // replicated doc.path.
  private async childNotesOf(folderPath: string): Promise<string[]> {
    const docs = await this.db.filesUnder(folderPath);
    return docs
      .filter((d) => !d.deleted)
      .map((d) => decodeFileId(d._id))
      .filter((p): p is string => p !== null);
  }

  private async deleteUnder(folderPath: string): Promise<void> {
    for (const path of await this.childNotesOf(folderPath)) {
      if (this.suppressor.consume(path)) continue;
      await this.db.deleteFile(encodeFileId(path));
    }
  }

  private async renameUnder(oldFolder: string, newFolder: string): Promise<void> {
    const oldPrefix = `${oldFolder.replace(/\/+$/, "")}/`;
    const newBase = newFolder.replace(/\/+$/, "");
    for (const oldPath of await this.childNotesOf(oldFolder)) {
      const newPath = `${newBase}/${oldPath.slice(oldPrefix.length)}`;
      await this.onRename(oldPath, newPath, "file");
    }
  }
}
