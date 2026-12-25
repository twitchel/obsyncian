// tests/integration/conflicts.test.ts
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { LocalDatabase } from "../../src/db/LocalDatabase";
import { Replicator } from "../../src/db/Replicator";
import { ConflictResolver } from "../../src/conflict/ConflictResolver";
import { makeNoteDoc } from "../../src/model/FileDoc";
import { createMemoryPouch } from "../helpers/pouch";
import { createHttpPouch } from "../helpers/httpPouch";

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
});
