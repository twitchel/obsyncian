// src/vault/PendingChunks.ts
// File docs that wait for chunks, one entry per vault path. Pure — no Obsidian
// import. In memory only: the Reconciler retries all file docs on each start.

export interface ReadyEntry {
  path: string;
  docId: string;
}

export class PendingChunks {
  private byPath = new Map<string, { docId: string; missing: Set<string> }>();

  get size(): number {
    return this.byPath.size;
  }

  // A newer doc for the path replaces the older entry.
  set(path: string, docId: string, missing: string[]): void {
    this.byPath.set(path, { docId, missing: new Set(missing) });
  }

  delete(path: string): boolean {
    return this.byPath.delete(path);
  }

  // Marks the chunk as present. Returns and removes the entries that wait for
  // no other chunk; the caller reads their current file doc again.
  arrived(chunkId: string): ReadyEntry[] {
    const ready: ReadyEntry[] = [];
    for (const [path, entry] of this.byPath) {
      if (!entry.missing.delete(chunkId) || entry.missing.size > 0) continue;
      this.byPath.delete(path);
      ready.push({ path, docId: entry.docId });
    }
    return ready;
  }
}
