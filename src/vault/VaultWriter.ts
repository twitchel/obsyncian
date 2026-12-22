// src/vault/VaultWriter.ts
import { VaultAdapter } from "./VaultAdapter";
import { ChangeSuppressor } from "./ChangeSuppressor";
import { FileDoc, isNote } from "../model/FileDoc";
import { fileDocPath } from "./pathSafety";
import { PendingChunks } from "./PendingChunks";
import type { ChildrenRead } from "../db/LocalDatabase";

// Where a chunked doc's data and the current file docs come from.
export interface ChunkSource {
  readChildren(ids: string[], size: number): Promise<ChildrenRead>;
  getFile(id: string): Promise<FileDoc | null>;
}

// Without a source every chunk is missing, so a chunked doc waits.
const NO_CHUNKS: ChunkSource = {
  readChildren: async (ids) => ({ ok: false, missing: ids }),
  getFile: async () => null,
};

export class VaultWriter {
  // One in-flight operation per path. The changes feed delivers revisions of a
  // note back-to-back, and unordered vault I/O can finish out of order and
  // leave the older revision on disk.
  private queues = new Map<string, Promise<void>>();
  private pending = new PendingChunks();
  private pendingHandlers = new Set<(count: number) => void>();

  constructor(
    private adapter: VaultAdapter,
    private suppressor: ChangeSuppressor,
    private chunks: ChunkSource = NO_CHUNKS
  ) {}

  // The number of paths whose file doc waits for a chunk.
  get pendingCount(): number {
    return this.pending.size;
  }

  onPendingCount(cb: (count: number) => void): () => void {
    this.pendingHandlers.add(cb);
    return () => this.pendingHandlers.delete(cb);
  }

  async apply(doc: FileDoc): Promise<void> {
    const key = typeof doc.path === "string" ? doc.path : "";
    const prior = this.queues.get(key) ?? Promise.resolve();
    // Chain off the prior op's settlement so one failure does not stall the path.
    const next = prior.catch(() => undefined).then(() => this.applyNow(doc));
    const tracked = next.catch(() => undefined);
    this.queues.set(key, tracked);
    void tracked.then(() => {
      if (this.queues.get(key) === tracked) this.queues.delete(key);
    });
    return next;
  }

  // A chunk is stored. Retries each file doc that waited only for it, from
  // the current winning revision.
  async chunkArrived(chunkId: string): Promise<void> {
    // An apply in flight can have read before this chunk was stored and not yet
    // recorded its wait. Let those settle first, or the arrival is lost.
    await Promise.all(this.queues.values());
    const ready = this.changePending(() => this.pending.arrived(chunkId));
    let failure: unknown = null;
    for (const { docId } of ready) {
      try {
        const doc = await this.chunks.getFile(docId);
        if (doc) await this.apply(doc);
      } catch (e) {
        failure ??= e;
      }
    }
    if (failure !== null) throw failure;
  }

  private async applyNow(doc: FileDoc): Promise<void> {
    // Replicated docs are untrusted and not runtime-typed, so the path rule runs
    // before anything that assumes doc.path is a string. It rejects traversal,
    // absolute paths, dot-folders, and an id that names a different file than
    // doc.path: such an alias bypasses the Reconciler's mtime guard. Drop and
    // log; never write.
    const safePath = fileDocPath(doc);
    if (safePath === null) {
      console.warn(
        `VadeVault: dropped doc that fails the path rule: ` +
          `${JSON.stringify(doc._id)} / ${JSON.stringify(doc.path)}`
      );
      return;
    }

    if (!isNote(safePath)) return;

    // A tombstone needs no chunks: it applies at once and ends a wait for the path.
    if (doc.deleted) {
      this.changePending(() => this.pending.delete(safePath));
      if (await this.adapter.exists(safePath)) {
        await this.suppressed(safePath, () => this.adapter.delete(safePath));
      }
      return;
    }

    // Never write part of a file: with a chunk missing, the vault file stays
    // as it is and the doc waits.
    const body: ChildrenRead =
      typeof doc.content === "string"
        ? { ok: true, data: doc.content }
        : await this.chunks.readChildren(doc.children ?? [], doc.size);
    // A refused doc has bad sizes and no chunk will fix it: drop it.
    if (!body.ok && "refused" in body) {
      this.changePending(() => this.pending.delete(safePath));
      console.warn(`VadeVault: dropped ${doc._id}: ${body.refused}`);
      return;
    }
    if (!body.ok) {
      this.changePending(() => this.pending.set(safePath, doc._id, body.missing));
      return;
    }
    this.changePending(() => this.pending.delete(safePath));

    if (await this.adapter.exists(safePath)) {
      const current = await this.adapter.read(safePath);
      if (current === body.data) return;
    }

    await this.suppressed(safePath, () => this.adapter.write(safePath, body.data));
  }

  // Runs a change to the pending map and reports a new count.
  private changePending<T>(change: () => T): T {
    const before = this.pending.size;
    const result = change();
    if (this.pending.size !== before) {
      for (const h of this.pendingHandlers) h(this.pending.size);
    }
    return result;
  }

  // Suppression must be armed before the vault operation (the echoed event can
  // arrive as soon as it starts), but a failed operation produces no event — so
  // release the mark, or it would swallow the user's next real edit to that path.
  private async suppressed(path: string, op: () => Promise<void>): Promise<void> {
    this.suppressor.suppress(path);
    try {
      await op();
    } catch (e) {
      this.suppressor.consume(path);
      throw e;
    }
  }
}
