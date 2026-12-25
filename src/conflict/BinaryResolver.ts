// src/conflict/BinaryResolver.ts
import type { ChildrenRead, ConflictedFile } from "../db/LocalDatabase";
import type { FileDoc } from "../model/FileDoc";
import type { VaultAdapter } from "../vault/VaultAdapter";
import { base64DecodedLength, decodeBase64 } from "../model/base64";
import { fileDocPath, normalizeVaultPath } from "../vault/pathSafety";
import { PendingChunks } from "../vault/PendingChunks";
import { bytesEqual, exactBuffer } from "../vault/VaultWriter";
import { conflictSiblingPath, pickWinner, sameContent } from "./binaryConflicts";

// The reads and writes that resolution needs. LocalDatabase fits this.
export interface BinaryConflictStore {
  conflictedFile(id: string): Promise<ConflictedFile | null>;
  fileLeaves(id: string, revs: string[]): Promise<FileDoc[] | null>;
  readBinaryChildren(ids: string[], size: number): Promise<ChildrenRead<Uint8Array>>;
  resolveLeaves(id: string, winner: FileDoc | null, losers: string[]): Promise<boolean>;
}

// A bound on the " 2", " 3" suffixes, so a full folder cannot loop for ever.
const MAX_SIBLING_TRIES = 100;

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// The winner's body on the current winning leaf, in FileDoc key order, so two
// devices that resolve the same conflict make the same revision.
function onTop(w: FileDoc, rev: string): FileDoc {
  const head = {
    _id: w._id,
    _rev: rev,
    type: w.type,
    format: 2 as const,
    path: w.path,
    mtime: w.mtime,
    ctime: w.ctime,
    size: w.size,
    ...(w.deleted ? { deleted: true as const } : {}),
  };
  return typeof w.content === "string" ? { ...head, content: w.content } : { ...head, children: w.children };
}

// Resolves the conflict of a binary file by last write: the leaf with the
// highest mtime wins, and each losing version with other content is kept as a
// sibling file in the vault. The VaultWatcher then syncs that file.
export class BinaryResolver {
  // One resolution per path at a time.
  private queues = new Map<string, Promise<void>>();
  private pending = new PendingChunks();

  constructor(
    private store: BinaryConflictStore,
    private adapter: VaultAdapter
  ) {}

  // The number of paths that wait for a chunk of a losing version.
  get pendingCount(): number {
    return this.pending.size;
  }

  resolve(path: string, docId: string): Promise<void> {
    const prior = this.queues.get(path) ?? Promise.resolve();
    const next = prior.catch(() => undefined).then(() => this.resolveNow(path, docId));
    const tracked = next.catch(() => undefined);
    this.queues.set(path, tracked);
    void tracked.then(() => {
      if (this.queues.get(path) === tracked) this.queues.delete(path);
    });
    return next;
  }

  // A chunk is stored. Tries again each conflict that waited only for it.
  async chunkArrived(chunkId: string): Promise<void> {
    // A resolution in flight can have read before this chunk was stored and
    // not yet recorded its wait. Let it settle first, or the arrival is lost.
    await Promise.all(this.queues.values());
    let failure: unknown = null;
    for (const { path, docId } of this.pending.arrived(chunkId)) {
      try {
        await this.resolve(path, docId);
      } catch (e) {
        failure ??= e;
      }
    }
    if (failure !== null) throw failure;
  }

  // Reads the current state, so a stale feed event does no harm. Removes no
  // leaf until each losing version is safe in the vault.
  private async resolveNow(path: string, docId: string): Promise<void> {
    const doc = await this.store.conflictedFile(docId);
    const revs = doc?._conflicts ?? [];
    if (!doc || revs.length === 0) {
      this.pending.delete(path);
      return;
    }
    // Null: the leaves changed under us. The feed brings the new state.
    const losers = await this.store.fileLeaves(docId, revs);
    if (!losers) return;
    const leaves = [doc, ...losers];
    if (leaves.some((l) => l.type !== "binary" || fileDocPath(l) !== path)) {
      console.warn(`VadeVault: kept the conflict on ${path}: a revision is not a binary of that path`);
      return;
    }
    const winner = pickWinner(leaves);

    // A deleted leaf has nothing to keep, and equal content needs no copy.
    const keep: Array<{ mtime: number; data: Uint8Array }> = [];
    for (const leaf of leaves) {
      if (leaf === winner || leaf.deleted || sameContent(leaf, winner)) continue;
      const body = await this.body(leaf);
      if (!body.ok && "refused" in body) {
        this.pending.delete(path);
        console.warn(`VadeVault: kept the conflict on ${path}: a losing version is unreadable (${body.refused})`);
        return;
      }
      if (!body.ok) {
        this.pending.set(path, docId, body.missing);
        return;
      }
      keep.push({ mtime: leaf.mtime, data: body.data });
    }
    this.pending.delete(path);

    const siblings: string[] = [];
    for (const { mtime, data } of keep) {
      try {
        siblings.push(await this.saveSibling(path, mtime, data));
      } catch (e) {
        console.warn(`VadeVault: kept the conflict on ${path}: could not save a losing version: ${message(e)}`);
        return;
      }
    }

    const put = winner._rev === doc._rev ? null : onTop(winner, doc._rev as string);
    if (!(await this.store.resolveLeaves(docId, put, revs))) return;
    const saved = siblings.length > 0 ? `, saved the losing version as ${siblings.join(", ")}` : "";
    console.info(`VadeVault: resolved the binary conflict on ${path}: kept mtime ${winner.mtime}${saved}`);
  }

  private async body(leaf: FileDoc): Promise<ChildrenRead<Uint8Array>> {
    if (typeof leaf.content !== "string") return this.store.readBinaryChildren(leaf.children ?? [], leaf.size);
    if (base64DecodedLength(leaf.content) !== leaf.size) return { ok: false, refused: "size mismatch" };
    const data = decodeBase64(leaf.content);
    return data === null ? { ok: false, refused: "bad base64" } : { ok: true, data };
  }

  // Writes the bytes to the first free sibling path and reads them back. A path
  // that already holds the same bytes is used as it is: another device made it.
  private async saveSibling(path: string, mtime: number, data: Uint8Array): Promise<string> {
    for (let n = 1; n <= MAX_SIBLING_TRIES; n++) {
      const candidate = conflictSiblingPath(path, mtime, n);
      if (normalizeVaultPath(candidate) !== candidate) throw new Error("the sibling path is not a valid vault path");
      if (await this.adapter.exists(candidate)) {
        if (await this.holds(candidate, data)) return candidate;
        continue;
      }
      await this.adapter.writeBinary(candidate, exactBuffer(data));
      if (!(await this.adapter.exists(candidate)) || !(await this.holds(candidate, data))) {
        throw new Error("the sibling file does not hold the losing version");
      }
      return candidate;
    }
    throw new Error("no free sibling path");
  }

  // The size comes first, so a file of another size is not read.
  private async holds(path: string, data: Uint8Array): Promise<boolean> {
    if ((await this.adapter.stat(path)).size !== data.length) return false;
    return bytesEqual(new Uint8Array(await this.adapter.readBinary(path)), data);
  }
}
