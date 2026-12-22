// src/vault/VaultAdapter.ts
export interface FileStat {
  mtime: number;
  ctime: number;
  size: number; // bytes on disk
}

export interface VaultAdapter {
  read(path: string): Promise<string>;
  readBinary(path: string): Promise<ArrayBuffer>;
  stat(path: string): Promise<FileStat>;
  write(path: string, content: string): Promise<void>;
  writeBinary(path: string, data: ArrayBuffer): Promise<void>;
  delete(path: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  // Every file in the vault, notes and binaries.
  listFiles(): Promise<string[]>;
}
