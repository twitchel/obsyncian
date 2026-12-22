// src/vault/VaultWatcher.ts
import { LocalDatabase } from "../db/LocalDatabase";
import { VaultAdapter } from "./VaultAdapter";
import { ChangeSuppressor } from "./ChangeSuppressor";
import { normalizeVaultPath } from "./pathSafety";
import { FileSizeLimit } from "./FileSizeLimit";
import { decodeFileId, encodeFileId, isNote, makeBinaryDoc, makeNoteDoc } from "../model/FileDoc";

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
    private suppressor: ChangeSuppressor,
    private limit: FileSizeLimit = new FileSizeLimit()
  ) {}

  async onCreateOrModify(path: string): Promise<void> {
    if (!isSyncable(path)) return;
    if (this.suppressor.consume(path)) return;
    await this.push(path);
  }

  // A .md file is a note; every other file is a binary. The stat check comes
  // first, so a file over the limit is never read into memory.
  private async push(path: string): Promise<void> {
    const stat = await this.adapter.stat(path);
    if (!this.limit.allows(path, stat.size, "local")) return;
    const doc = isNote(path)
      ? makeNoteDoc(path, await this.adapter.read(path), stat)
      : makeBinaryDoc(path, new Uint8Array(await this.adapter.readBinary(path)), stat);
    // The file can grow between the stat and the read.
    if (!this.limit.allows(path, doc.size, "local")) return;
    await this.db.putFile(doc);
  }

  // Obsidian fires a single event for a deleted folder, not one per child, so a
  // folder delete is fanned out to the files beneath it.
  async onDelete(path: string, kind: VaultEntryKind): Promise<void> {
    if (kind === "folder") {
      await this.deleteUnder(path);
      return;
    }
    if (!isSyncable(path)) return;
    if (this.suppressor.consume(path)) return;
    await this.db.deleteFile(encodeFileId(path));
  }

  async onRename(oldPath: string, newPath: string, kind: VaultEntryKind): Promise<void> {
    // A renamed folder likewise arrives as one event covering every file below it.
    if (kind === "folder") {
      await this.renameUnder(oldPath, newPath);
      return;
    }
    if (isSyncable(oldPath) && !this.suppressor.consume(oldPath)) {
      await this.db.deleteFile(encodeFileId(oldPath));
    }
    if (isSyncable(newPath) && !this.suppressor.consume(newPath)) {
      await this.push(newPath);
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
