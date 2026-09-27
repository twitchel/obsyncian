// src/vault/ObsidianVaultAdapter.ts
import { TFile, Vault } from "obsidian";
import { FileStat, VaultAdapter } from "./VaultAdapter";
import { isNote } from "../model/FileDoc";

export class ObsidianVaultAdapter implements VaultAdapter {
  constructor(private vault: Vault) {}

  private getFile(path: string): TFile | null {
    const f = this.vault.getAbstractFileByPath(path);
    return f instanceof TFile ? f : null;
  }

  async read(path: string): Promise<string> {
    const f = this.getFile(path);
    if (!f) throw new Error(`not found: ${path}`);
    return this.vault.read(f);
  }

  async stat(path: string): Promise<FileStat> {
    const f = this.getFile(path);
    if (!f) throw new Error(`not found: ${path}`);
    return { mtime: f.stat.mtime, ctime: f.stat.ctime, size: f.stat.size };
  }

  async write(path: string, content: string): Promise<void> {
    const f = this.getFile(path);
    if (f) {
      await this.vault.modify(f, content);
    } else {
      const dir = path.split("/").slice(0, -1).join("/");
      if (dir && !this.vault.getAbstractFileByPath(dir)) {
        await this.vault.createFolder(dir).catch(() => undefined);
      }
      await this.vault.create(path, content);
    }
  }

  async delete(path: string): Promise<void> {
    const f = this.getFile(path);
    if (f) await this.vault.delete(f);
  }

  async exists(path: string): Promise<boolean> {
    return this.getFile(path) !== null;
  }

  async listNotes(): Promise<string[]> {
    return this.vault.getMarkdownFiles().map((f) => f.path).filter(isNote);
  }
}
