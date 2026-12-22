// src/vault/ObsidianVaultAdapter.ts
import { TFile, Vault } from "obsidian";
import { FileStat, VaultAdapter } from "./VaultAdapter";

export class ObsidianVaultAdapter implements VaultAdapter {
  constructor(private vault: Vault) {}

  private getFile(path: string): TFile | null {
    const f = this.vault.getAbstractFileByPath(path);
    return f instanceof TFile ? f : null;
  }

  private mustGetFile(path: string): TFile {
    const f = this.getFile(path);
    if (!f) throw new Error(`not found: ${path}`);
    return f;
  }

  async read(path: string): Promise<string> {
    return this.vault.read(this.mustGetFile(path));
  }

  async readBinary(path: string): Promise<ArrayBuffer> {
    return this.vault.readBinary(this.mustGetFile(path));
  }

  async stat(path: string): Promise<FileStat> {
    const f = this.mustGetFile(path);
    return { mtime: f.stat.mtime, ctime: f.stat.ctime, size: f.stat.size };
  }

  async write(path: string, content: string): Promise<void> {
    const f = this.getFile(path);
    if (f) {
      await this.vault.modify(f, content);
    } else {
      await this.ensureParent(path);
      await this.vault.create(path, content);
    }
  }

  async writeBinary(path: string, data: ArrayBuffer): Promise<void> {
    const f = this.getFile(path);
    if (f) {
      await this.vault.modifyBinary(f, data);
    } else {
      await this.ensureParent(path);
      await this.vault.createBinary(path, data);
    }
  }

  private async ensureParent(path: string): Promise<void> {
    const dir = path.split("/").slice(0, -1).join("/");
    if (dir && !this.vault.getAbstractFileByPath(dir)) {
      await this.vault.createFolder(dir).catch(() => undefined);
    }
  }

  async delete(path: string): Promise<void> {
    const f = this.getFile(path);
    if (f) await this.vault.delete(f);
  }

  async exists(path: string): Promise<boolean> {
    return this.getFile(path) !== null;
  }

  async listFiles(): Promise<string[]> {
    return this.vault.getFiles().map((f) => f.path);
  }
}
