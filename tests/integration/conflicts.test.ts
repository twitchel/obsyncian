// tests/integration/conflicts.test.ts
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { LocalDatabase } from "../../src/db/LocalDatabase";
import { Replicator } from "../../src/db/Replicator";
import { ConflictResolver } from "../../src/conflict/ConflictResolver";
import { makeNoteDoc } from "../../src/model/FileDoc";
import { createMemoryPouch } from "../helpers/pouch";
import { createHttpPouch } from "../helpers/httpPouch";
import { EventedVault, fakeDevice } from "../helpers/fakeDevice";
import { conflictSiblingPath } from "../../src/conflict/binaryConflicts";

async function waitFor(fn: () => Promise<boolean> | boolean, timeoutMs = 15000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("timeout waiting for condition");
}

describe("integration: conflict detection through CouchDB", () => {
  const dbName = `vadevault_it_conflicts_${Date.now()}`;
  let remote: ReturnType<typeof createHttpPouch>;

  beforeAll(async () => {
    remote = createHttpPouch(dbName);
    await remote.info();
    await remote.put({ _id: "m:vault", type: "meta", format: 2, encrypted: false, encryption: null });
  });

  afterAll(async () => {
    await remote.destroy();
  });

  it("reports a conflict on both devices after the same note is edited offline", async () => {
    const aPouch = createMemoryPouch();
    const bPouch = createMemoryPouch();
    const aDb = new LocalDatabase(aPouch);
    const bDb = new LocalDatabase(bPouch);

    // A shared first revision.
    const aRep = new Replicator(aPouch, createHttpPouch(dbName));
    const bRep = new Replicator(bPouch, createHttpPouch(dbName));
    await aRep.start();
    await bRep.start();
    await aDb.putFile(makeNoteDoc("shared.md", "base", { mtime: 1, ctime: 1 }));
    await waitFor(async () => (await bDb.getFile("f:shared.md"))?.content === "base");
    aRep.stop();
    bRep.stop();

    // Both devices edit while offline.
    await aDb.putFile(makeNoteDoc("shared.md", "edit from A", { mtime: 2, ctime: 1 }));
    await bDb.putFile(makeNoteDoc("shared.md", "edit from B", { mtime: 3, ctime: 1 }));

    const aResolver = new ConflictResolver(aDb);
    const bResolver = new ConflictResolver(bDb);
    await aResolver.start();
    await bResolver.start();
    expect(aResolver.count).toBe(0);
    expect(bResolver.count).toBe(0);

    const aRep2 = new Replicator(aPouch, createHttpPouch(dbName));
    const bRep2 = new Replicator(bPouch, createHttpPouch(dbName));
    await aRep2.start();
    await bRep2.start();
    await waitFor(() => aResolver.count === 1 && bResolver.count === 1);

    aRep2.stop();
    bRep2.stop();
    aResolver.stop();
    bResolver.stop();
    expect([...aResolver.conflicts().keys()]).toEqual(["shared.md"]);
    expect([...bResolver.conflicts().keys()]).toEqual(["shared.md"]);
    // Both revisions stay: the resolver deletes nothing.
    const open = (await aPouch.get("f:shared.md", { open_revs: "all" })) as unknown as Array<{ ok?: unknown }>;
    expect(open.filter((r) => r.ok)).toHaveLength(2);
  });

  it("resolves a binary edited offline on two devices to one winner and one sibling file", async () => {
    const T = Date.UTC(2026, 11, 25, 10, 0, 0);
    const path = "img/photo.png";
    const bytes = (b: ArrayBuffer) => [...new Uint8Array(b)];
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    // Its own remote, so the note conflict of the other test is not counted.
    const binDb = `${dbName}_binary`;
    const binRemote = createHttpPouch(binDb);
    await binRemote.put({ _id: "m:vault", type: "meta", format: 2, encrypted: false, encryption: null });
    const vaultA = new EventedVault();
    const vaultB = new EventedVault();
    vaultA.now = vaultB.now = T;
    const a = fakeDevice(createMemoryPouch(), vaultA);
    const b = fakeDevice(createMemoryPouch(), vaultB);
    await a.start();
    await b.start();
    const { pouch: aPouch } = a;
    const { pouch: bPouch } = b;

    // A shared first version.
    const aRep = new Replicator(aPouch, createHttpPouch(binDb));
    const bRep = new Replicator(bPouch, createHttpPouch(binDb));
    await aRep.start();
    await bRep.start();
    await vaultA.writeBinary(path, new Uint8Array([0, 0, 0]).buffer);
    await waitFor(async () => (await vaultB.exists(path)) && bytes(await vaultB.readBinary(path)).length === 3);
    aRep.stop();
    bRep.stop();

    // Both devices edit while offline. B writes later, so B wins.
    vaultA.now = T + 1000;
    vaultB.now = T + 2000;
    await vaultA.writeBinary(path, new Uint8Array([1, 1, 1, 1]).buffer);
    await vaultB.writeBinary(path, new Uint8Array([2, 2]).buffer);
    await waitFor(async () => (await a.db.getFile(`f:${path}`))?.mtime === T + 1000);
    await waitFor(async () => (await b.db.getFile(`f:${path}`))?.mtime === T + 2000);

    const aRep2 = new Replicator(aPouch, createHttpPouch(binDb));
    const bRep2 = new Replicator(bPouch, createHttpPouch(binDb));
    await aRep2.start();
    await bRep2.start();
    const sibling = conflictSiblingPath(path, T + 1000);
    const state = async (d: typeof a) => ({
      winner: (await d.db.getFile(`f:${path}`))?._rev,
      sibling: (await d.db.getFile(`f:${sibling}`))?._rev,
      conflicts: (await d.db.conflictedFiles()).length,
      files: (await d.vault.listFiles()).sort(),
    });
    try {
      await waitFor(async () => {
        const sa = await state(a);
        const sb = await state(b);
        return (
          sa.conflicts === 0 &&
          sa.sibling !== undefined &&
          JSON.stringify(sa) === JSON.stringify(sb) &&
          JSON.stringify(sa.files) === JSON.stringify([sibling, path].sort())
        );
      });
    } finally {
      aRep2.stop();
      bRep2.stop();
      a.stop();
      b.stop();
      info.mockRestore();
      await binRemote.destroy();
    }
    for (const d of [a, b]) {
      expect(bytes(await d.vault.readBinary(path))).toEqual([2, 2]);
      expect(bytes(await d.vault.readBinary(sibling))).toEqual([1, 1, 1, 1]);
      expect(d.errors).toEqual([]);
    }
  });
});
