// tests/integration/replication.test.ts
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { LocalDatabase } from "../../src/db/LocalDatabase";
import { Replicator } from "../../src/db/Replicator";
import { makeBinaryDoc, makeNoteDoc } from "../../src/model/FileDoc";
import { BINARY_CHUNK_RAW_BYTES } from "../../src/model/ChunkDoc";
import { createMemoryPouch } from "../helpers/pouch";
import { createHttpPouch } from "../helpers/httpPouch";
import { FakeVaultAdapter } from "../helpers/FakeVaultAdapter";
import { VaultWriter } from "../../src/vault/VaultWriter";
import { ChangeSuppressor } from "../../src/vault/ChangeSuppressor";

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
    // A format 2 vault: no device migrates, and none waits for a claim.
    await remote.put({ _id: "m:vault", type: "meta", format: 2, encrypted: false, encryption: null });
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
    await waitFor(async () => (await bDb.getFile("f:hello.md"))?.content === "from A");

    aRep.stop();
    bRep.stop();
    expect((await bDb.getFile("f:hello.md"))?.content).toBe("from A");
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
    await waitFor(async () => (await bDb.getFile("f:edit.md"))?.content === "v1");

    await aDb.putFile(makeNoteDoc("edit.md", "v2", { mtime: 2, ctime: 1 }));
    await waitFor(async () => (await bDb.getFile("f:edit.md"))?.content === "v2");

    await aDb.deleteFile("f:edit.md");
    await waitFor(async () => (await bDb.getFile("f:edit.md"))?.deleted === true);

    aRep.stop();
    bRep.stop();
    expect((await bDb.getFile("f:edit.md"))?.deleted).toBe(true);
  });

  // CouchDB refuses an id that starts with "_"; the f: prefix avoids that.
  it("propagates a note under an _-prefixed folder", async () => {
    const aPouch = createMemoryPouch();
    const bPouch = createMemoryPouch();
    const aDb = new LocalDatabase(aPouch);
    const bDb = new LocalDatabase(bPouch);
    const aRep = new Replicator(aPouch, createHttpPouch(dbName));
    const bRep = new Replicator(bPouch, createHttpPouch(dbName));
    aRep.start();
    bRep.start();

    await aDb.putFile(makeNoteDoc("_templates/daily.md", "template", { mtime: 1, ctime: 1 }));
    await waitFor(async () => (await bDb.getFile("f:_templates/daily.md"))?.content === "template");

    aRep.stop();
    bRep.stop();
    expect((await bDb.getFile("f:_templates/daily.md"))?.path).toBe("_templates/daily.md");
  });

  // Device B can see the file doc before its chunks; its writer waits for
  // the last chunk and then writes the whole note.
  it("propagates a multi-chunk note into device B's vault", async () => {
    const large = "Grüße 🙂 ".repeat(70_000); // 910,000 bytes of UTF-8: four chunks
    const aPouch = createMemoryPouch();
    const bPouch = createMemoryPouch();
    const aDb = new LocalDatabase(aPouch);
    const bDb = new LocalDatabase(bPouch);
    const bVault = new FakeVaultAdapter();
    const bWriter = new VaultWriter(bVault, new ChangeSuppressor(), bDb);
    const unsub = bDb.onChange(
      (doc) => void bWriter.apply(doc),
      (id) => void bWriter.chunkArrived(id)
    );
    const aRep = new Replicator(aPouch, createHttpPouch(dbName));
    const bRep = new Replicator(bPouch, createHttpPouch(dbName));
    aRep.start();
    bRep.start();

    const stored = await aDb.putFile(makeNoteDoc("big.md", large, { mtime: 1, ctime: 1 }));
    expect(stored.children).toHaveLength(4);
    await waitFor(async () => (await bVault.exists("big.md")) && (await bVault.read("big.md")) === large);

    unsub();
    aRep.stop();
    bRep.stop();
    const onServer = await remote.allDocs({ keys: stored.children ?? [] });
    expect(onServer.rows.every((r) => "value" in r)).toBe(true);
    expect(bWriter.pendingCount).toBe(0);
  });

  // A binary is base64 in chunks of 192 KiB raw. Device B decodes and writes
  // the exact bytes, all 256 byte values included.
  it("propagates a multi-chunk binary into device B's vault", async () => {
    const bytes = Uint8Array.from({ length: BINARY_CHUNK_RAW_BYTES * 3 + 4321 }, (_, i) => (i * 31 + (i >> 9)) & 255);
    const aPouch = createMemoryPouch();
    const bPouch = createMemoryPouch();
    const aDb = new LocalDatabase(aPouch);
    const bDb = new LocalDatabase(bPouch);
    const bVault = new FakeVaultAdapter();
    const bWriter = new VaultWriter(bVault, new ChangeSuppressor(), bDb);
    const unsub = bDb.onChange(
      (doc) => void bWriter.apply(doc),
      (id) => void bWriter.chunkArrived(id)
    );
    const aRep = new Replicator(aPouch, createHttpPouch(dbName));
    const bRep = new Replicator(bPouch, createHttpPouch(dbName));
    aRep.start();
    bRep.start();

    const stored = await aDb.putFile(makeBinaryDoc("files/big.pdf", bytes, { mtime: 1, ctime: 1 }));
    expect(stored.children).toHaveLength(4);
    const sameBytes = async () => {
      if (!(await bVault.exists("files/big.pdf"))) return false;
      const got = new Uint8Array(await bVault.readBinary("files/big.pdf"));
      return got.length === bytes.length && got.every((b, i) => b === bytes[i]);
    };
    await waitFor(sameBytes);

    unsub();
    aRep.stop();
    bRep.stop();
    expect((await bDb.getFile("f:files/big.pdf"))?.type).toBe("binary");
    expect(bWriter.pendingCount).toBe(0);
  });
});
