// src/vault/VaultWriter.ts
import { VaultAdapter } from "./VaultAdapter";
import { ChangeSuppressor } from "./ChangeSuppressor";
import { FileDoc, isNote } from "../model/FileDoc";
import { fileDocPath } from "./pathSafety";

export class VaultWriter {
  // One in-flight operation per path. The changes feed delivers revisions of a
  // note back-to-back, and unordered vault I/O can finish out of order and
  // leave the older revision on disk.
  private queues = new Map<string, Promise<void>>();

  constructor(
    private adapter: VaultAdapter,
    private suppressor: ChangeSuppressor
  ) {}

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

    if (doc.deleted) {
      if (await this.adapter.exists(safePath)) {
        await this.suppressed(safePath, () => this.adapter.delete(safePath));
      }
      return;
    }

    if (await this.adapter.exists(safePath)) {
      const current = await this.adapter.read(safePath);
      if (current === doc.content) return;
    }

    await this.suppressed(safePath, () => this.adapter.write(safePath, doc.content));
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
