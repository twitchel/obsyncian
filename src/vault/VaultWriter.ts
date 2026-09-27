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

    if (doc.deleted) {
      if (await this.adapter.exists(safePath)) {
        this.suppressor.suppress(safePath);
        await this.adapter.delete(safePath);
      }
      return;
    }

    if (await this.adapter.exists(safePath)) {
      const current = await this.adapter.read(safePath);
      if (current === doc.content) return;
    }

    this.suppressor.suppress(safePath);
    await this.adapter.write(safePath, doc.content);
  }
}
