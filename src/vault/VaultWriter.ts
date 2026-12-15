// src/vault/VaultWriter.ts
import { VaultAdapter } from "./VaultAdapter";
import { ChangeSuppressor } from "./ChangeSuppressor";
import { FileDoc, isNote } from "../model/FileDoc";
import { normalizeVaultPath } from "./pathSafety";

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
    // Replicated docs are untrusted and not runtime-typed, so validation comes
    // before anything that assumes doc.path is a string. Rejects traversal,
    // absolute paths and dot-folders. Drop-and-log; never write.
    const safePath = normalizeVaultPath(doc.path);
    if (safePath === null) {
      console.warn(`Obsyncian: dropped doc with unsafe path: ${JSON.stringify(doc.path)}`);
      return;
    }

    if (!isNote(safePath)) return;

    // Require the path to be canonical and to match the doc id. Anything else
    // aliases one vault file under two document ids: the Reconciler compares the
    // raw doc.path against the vault while we would write to the normalised one,
    // so its mtime guard would be bypassed and stale content could clobber newer
    // local edits on every pass.
    if (safePath !== doc.path || doc._id !== doc.path) {
      console.warn(
        `Obsyncian: dropped doc with non-canonical path or mismatched id: ` +
          `${JSON.stringify(doc._id)} / ${JSON.stringify(doc.path)}`
      );
      return;
    }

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
