// tests/integration/replication.test.ts
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { LocalDatabase } from "../../src/db/LocalDatabase";
import { Replicator } from "../../src/db/Replicator";
import { makeNoteDoc } from "../../src/model/FileDoc";
import { createMemoryPouch } from "../helpers/pouch";
import { createHttpPouch } from "../helpers/httpPouch";

async function waitFor(fn: () => Promise<boolean>, timeoutMs = 15000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("timeout waiting for condition");
}

describe("integration: replication through CouchDB", () => {
  const dbName = `vadevault_it_${Date.now()}`;
  let remote: ReturnType<typeof createHttpPouch>;

  beforeAll(async () => {
    remote = createHttpPouch(dbName);
    // Triggers DB creation (skip_setup:false) and fails fast if CouchDB is down.
    await remote.info();
  });

  afterAll(async () => {
    await remote.destroy();
  });

  it("propagates a note from device A to device B via CouchDB", async () => {
    const aPouch = createMemoryPouch();
    const bPouch = createMemoryPouch();
    const aDb = new LocalDatabase(aPouch);
    const bDb = new LocalDatabase(bPouch);
    const aRep = new Replicator(aPouch, createHttpPouch(dbName));
    const bRep = new Replicator(bPouch, createHttpPouch(dbName));
    await aRep.start();
    await bRep.start();

    await aDb.putFile(makeNoteDoc("hello.md", "from A", { mtime: 1, ctime: 1 }));
    await waitFor(async () => (await bDb.getFile("hello.md"))?.content === "from A");

    aRep.stop();
    bRep.stop();
    expect((await bDb.getFile("hello.md"))?.content).toBe("from A");
  });

  it("propagates an edit and a delete", async () => {
    const aPouch = createMemoryPouch();
    const bPouch = createMemoryPouch();
    const aDb = new LocalDatabase(aPouch);
    const bDb = new LocalDatabase(bPouch);
    const aRep = new Replicator(aPouch, createHttpPouch(dbName));
    const bRep = new Replicator(bPouch, createHttpPouch(dbName));
    await aRep.start();
    await bRep.start();

    await aDb.putFile(makeNoteDoc("edit.md", "v1", { mtime: 1, ctime: 1 }));
    await waitFor(async () => (await bDb.getFile("edit.md"))?.content === "v1");

    await aDb.putFile(makeNoteDoc("edit.md", "v2", { mtime: 2, ctime: 1 }));
    await waitFor(async () => (await bDb.getFile("edit.md"))?.content === "v2");

    await aDb.deleteFile("edit.md");
    await waitFor(async () => (await bDb.getFile("edit.md"))?.deleted === true);

    aRep.stop();
    bRep.stop();
    expect((await bDb.getFile("edit.md"))?.deleted).toBe(true);
  });
});
