// src/vault/VaultWriter.ts
import { VaultAdapter } from "./VaultAdapter";
import { ChangeSuppressor } from "./ChangeSuppressor";
import { FileDoc, isNote } from "../model/FileDoc";
import { normalizeVaultPath } from "./pathSafety";

export class VaultWriter {
  constructor(
    private adapter: VaultAdapter,
    private suppressor: ChangeSuppressor
  ) {}

  async apply(doc: FileDoc): Promise<void> {
    if (!isNote(doc.path)) return;

    // Replicated docs are untrusted: reject anything that could escape the vault
    // or write into config/dot-folders. Drop-and-log; never write.
    const safePath = normalizeVaultPath(doc.path);
    if (safePath === null) {
      console.warn(`Obsyncian: dropped doc with unsafe path: ${JSON.stringify(doc.path)}`);
      return;
    }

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
