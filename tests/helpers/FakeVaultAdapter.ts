// tests/helpers/FakeVaultAdapter.ts
import { FileStat, VaultAdapter } from "../../src/vault/VaultAdapter";

interface Entry {
  data: string | Uint8Array; // text from write, bytes from writeBinary
  mtime: number;
  ctime: number;
}

const utf8 = new TextEncoder();

export class FakeVaultAdapter implements VaultAdapter {
  private files = new Map<string, Entry>();
  now = 1;

  private entry(path: string): Entry {
    const e = this.files.get(path);
    if (!e) throw new Error(`not found: ${path}`);
    return e;
  }

  async read(path: string): Promise<string> {
    const { data } = this.entry(path);
    return typeof data === "string" ? data : new TextDecoder().decode(data);
  }

  async readBinary(path: string): Promise<ArrayBuffer> {
    const { data } = this.entry(path);
    const bytes = typeof data === "string" ? utf8.encode(data) : data;
    return bytes.slice().buffer;
  }

  async stat(path: string): Promise<FileStat> {
    const e = this.entry(path);
    const size = typeof e.data === "string" ? utf8.encode(e.data).length : e.data.length;
    return { mtime: e.mtime, ctime: e.ctime, size };
  }

  async write(path: string, content: string): Promise<void> {
    this.put(path, content);
  }

  async writeBinary(path: string, data: ArrayBuffer): Promise<void> {
    this.put(path, new Uint8Array(data.slice(0)));
  }

  private put(path: string, data: string | Uint8Array): void {
    const existing = this.files.get(path);
    this.files.set(path, { data, mtime: this.now, ctime: existing?.ctime ?? this.now });
  }

  async delete(path: string): Promise<void> {
    this.files.delete(path);
  }

  async exists(path: string): Promise<boolean> {
    return this.files.has(path);
  }

  async listFiles(): Promise<string[]> {
    return [...this.files.keys()];
  }
}
