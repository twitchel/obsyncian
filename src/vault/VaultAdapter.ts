// src/vault/VaultAdapter.ts
export interface FileStat {
  mtime: number;
  ctime: number;
  size: number;
}

export interface VaultAdapter {
  read(path: string): Promise<string>;
  stat(path: string): Promise<FileStat>;
  write(path: string, content: string): Promise<void>;
  delete(path: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  listNotes(): Promise<string[]>;
}
