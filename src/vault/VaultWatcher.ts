// src/vault/VaultWatcher.ts
import { LocalDatabase } from "../db/LocalDatabase";
import { VaultAdapter } from "./VaultAdapter";
import { ChangeSuppressor } from "./ChangeSuppressor";
import { isNote, makeNoteDoc } from "../model/FileDoc";

export class VaultWatcher {
  constructor(
    private db: LocalDatabase,
    private adapter: VaultAdapter,
    private suppressor: ChangeSuppressor
  ) {}

  async onCreateOrModify(path: string): Promise<void> {
    if (!isNote(path)) return;
    if (this.suppressor.consume(path)) return;
    const content = await this.adapter.read(path);
    const stat = await this.adapter.stat(path);
    await this.db.putFile(makeNoteDoc(path, content, stat));
  }

  async onDelete(path: string): Promise<void> {
    if (!isNote(path)) return;
    if (this.suppressor.consume(path)) return;
    await this.db.deleteFile(path);
  }

  async onRename(oldPath: string, newPath: string): Promise<void> {
    if (isNote(oldPath) && !this.suppressor.consume(oldPath)) {
      await this.db.deleteFile(oldPath);
    }
    if (isNote(newPath) && !this.suppressor.consume(newPath)) {
      const content = await this.adapter.read(newPath);
      const stat = await this.adapter.stat(newPath);
      await this.db.putFile(makeNoteDoc(newPath, content, stat));
    }
  }
}
