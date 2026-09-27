// tests/helpers/FakeVaultAdapter.ts
import { FileStat, VaultAdapter } from "../../src/vault/VaultAdapter";
import { isNote } from "../../src/model/FileDoc";

interface Entry {
  content: string;
  mtime: number;
  ctime: number;
}

export class FakeVaultAdapter implements VaultAdapter {
  private files = new Map<string, Entry>();
  now = 1;

  async read(path: string): Promise<string> {
    const e = this.files.get(path);
    if (!e) throw new Error(`not found: ${path}`);
    return e.content;
  }

  async stat(path: string): Promise<FileStat> {
    const e = this.files.get(path);
    if (!e) throw new Error(`not found: ${path}`);
    return { mtime: e.mtime, ctime: e.ctime, size: e.content.length };
  }

  async write(path: string, content: string): Promise<void> {
    const existing = this.files.get(path);
    this.files.set(path, {
      content,
      mtime: this.now,
      ctime: existing?.ctime ?? this.now,
    });
  }

  async delete(path: string): Promise<void> {
    this.files.delete(path);
  }

  async exists(path: string): Promise<boolean> {
    return this.files.has(path);
  }

  async listNotes(): Promise<string[]> {
    return [...this.files.keys()].filter(isNote);
  }
}
