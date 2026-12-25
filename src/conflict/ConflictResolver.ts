// src/conflict/ConflictResolver.ts
import type { ConflictedFile } from "../db/LocalDatabase";
import { isNote } from "../model/FileDoc";
import { fileDocPath } from "../vault/pathSafety";

// Where the conflicts come from. LocalDatabase fits this.
export interface ConflictSource {
  conflictedFiles(): Promise<ConflictedFile[]>;
  onChange(cb: (doc: ConflictedFile) => void, onChunk?: (chunkId: string) => void): () => void;
}

// Resolves a binary conflict. BinaryResolver fits this.
export interface BinaryConflicts {
  resolve(path: string, docId: string): Promise<void>;
  chunkArrived(chunkId: string): Promise<void>;
}

function logFailure(e: unknown): void {
  console.error(`VadeVault: conflict resolution failed: ${e instanceof Error ? e.message : String(e)}`);
}

// Vault path -> ids of the losing revisions.
export type ConflictQueue = ReadonlyMap<string, readonly string[]>;

const NOTICE_PATHS = 5;

// The text of the "Resolve conflicts" Notice: the count and the first paths.
export function conflictNoticeText(paths: readonly string[]): string {
  if (paths.length === 0) return "No conflicts";
  const head = `${paths.length} ${paths.length === 1 ? "conflict" : "conflicts"}`;
  const shown = paths.slice(0, NOTICE_PATHS).join("\n");
  const more = paths.length > NOTICE_PATHS ? `\n… and ${paths.length - NOTICE_PATHS} more` : "";
  return `${head}:\n${shown}${more}`;
}

// Keeps the queue of files with conflicting revisions. A binary conflict goes
// to binaries, which resolves it; a note conflict stays in the queue. An entry
// leaves the queue when the feed shows the doc with no conflict.
export class ConflictResolver {
  private queue = new Map<string, string[]>();
  private handlers = new Set<(queue: ConflictQueue) => void>();
  private unsubscribe: (() => void) | null = null;

  constructor(
    private source: ConflictSource,
    private binaries: BinaryConflicts | null = null,
    private onError: (e: unknown) => void = logFailure
  ) {}

  get count(): number {
    return this.queue.size;
  }

  conflicts(): ConflictQueue {
    return new Map(this.queue);
  }

  // cb runs on each change of the queue.
  onChange(cb: (queue: ConflictQueue) => void): () => void {
    this.handlers.add(cb);
    return () => this.handlers.delete(cb);
  }

  // Follows the feed first, then scans, so a change during the scan is not
  // lost. Call it after the Reconciler.
  async start(): Promise<void> {
    if (this.unsubscribe) return;
    const binaries = this.binaries;
    this.unsubscribe = this.source.onChange(
      (doc) => this.observe(doc),
      binaries ? (id) => void binaries.chunkArrived(id).catch(this.onError) : undefined
    );
    for (const doc of await this.source.conflictedFiles()) this.observe(doc);
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  // The doc is the current winner. A doc with no _conflicts leaves the queue.
  private observe(doc: ConflictedFile): void {
    const path = fileDocPath(doc);
    if (path === null) {
      console.warn(
        `VadeVault: dropped conflicted doc that fails the path rule: ` +
          `${JSON.stringify(doc._id)} / ${JSON.stringify(doc.path)}`
      );
      return;
    }
    const revs = doc._conflicts ?? [];
    const before = this.queue.get(path);
    if (revs.length === 0) {
      if (this.queue.delete(path)) this.emit();
      return;
    }
    // Each event tries again: a resolution that met a newer revision did nothing.
    if (this.binaries && !isNote(path)) void this.binaries.resolve(path, doc._id).catch(this.onError);
    if (before && before.length === revs.length && before.every((r, i) => r === revs[i])) return;
    this.queue.set(path, [...revs]);
    this.emit();
  }

  private emit(): void {
    const snapshot = this.conflicts();
    for (const cb of this.handlers) cb(snapshot);
  }
}
