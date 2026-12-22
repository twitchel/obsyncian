// tests/sync/Reconciler.test.ts
import { describe, it, expect, vi } from "vitest";
import { Reconciler } from "../../src/sync/Reconciler";
import { LocalDatabase } from "../../src/db/LocalDatabase";
import { VaultWatcher } from "../../src/vault/VaultWatcher";
import { VaultWriter } from "../../src/vault/VaultWriter";
import { ChangeSuppressor } from "../../src/vault/ChangeSuppressor";
import { createMemoryPouch } from "../helpers/pouch";
import { FakeVaultAdapter } from "../helpers/FakeVaultAdapter";
import { makeBinaryDoc, makeNoteDoc } from "../../src/model/FileDoc";
import { BINARY_CHUNK_RAW_BYTES, CHUNK_BYTES, chunkFileDoc } from "../../src/model/ChunkDoc";
import { sha256Js } from "../../src/model/sha256";

// Three chunks: two full ones, then "tail".
const LARGE = "a".repeat(CHUNK_BYTES) + "b".repeat(CHUNK_BYTES) + "tail";

function setup() {
  const pouch = createMemoryPouch();
  const db = new LocalDatabase(pouch);
  const adapter = new FakeVaultAdapter();
  const suppressor = new ChangeSuppressor();
  const watcher = new VaultWatcher(db, adapter, suppressor);
  const writer = new VaultWriter(adapter, suppressor, db);
  const reconciler = new Reconciler(db, adapter, watcher, writer);
  return { pouch, db, adapter, watcher, writer, reconciler };
}

describe("Reconciler", () => {
  it("pushes a vault-only note into the DB", async () => {
    const { db, adapter, reconciler } = setup();
    adapter.now = 10;
    await adapter.write("a.md", "hello");
    await reconciler.run();
    expect((await db.getFile("f:a.md"))?.content).toBe("hello");
  });

  it("writes a DB-only note into the vault", async () => {
    const { db, adapter, reconciler } = setup();
    await db.putFile(makeNoteDoc("a.md", "from db", { mtime: 5, ctime: 5 }));
    await reconciler.run();
    expect(await adapter.read("a.md")).toBe("from db");
  });

  it("DB newer than vault overwrites the vault", async () => {
    const { db, adapter, reconciler } = setup();
    adapter.now = 1;
    await adapter.write("a.md", "old");
    await db.putFile(makeNoteDoc("a.md", "new", { mtime: 100, ctime: 1 }));
    await reconciler.run();
    expect(await adapter.read("a.md")).toBe("new");
  });

  it("applies a DB deletion to the vault", async () => {
    const { db, adapter, reconciler } = setup();
    adapter.now = 1;
    await adapter.write("a.md", "hello");
    await db.putFile(makeNoteDoc("a.md", "hello", { mtime: 1, ctime: 1 }));
    await db.deleteFile("f:a.md");
    await reconciler.run();
    expect(await adapter.exists("a.md")).toBe(false);
  });

  // Review finding 1 (Critical): the DB->vault loop iterated a snapshot taken
  // before the vault->DB loop resurrected tombstoned docs, so it deleted a file
  // that exists on disk and is newer than the tombstone.
  it("does not delete a restored file that is newer than a DB tombstone", async () => {
    const { db, adapter, reconciler } = setup();
    await db.putFile(makeNoteDoc("a.md", "old", { mtime: 1, ctime: 1 }));
    await db.deleteFile("f:a.md");

    // User restores the note on disk, after the delete, while the plugin was
    // not running. deleteFile stamps the tombstone with Date.now(), so the
    // restore clock has to sit after it to mean "restored later".
    const tombstone = await db.getFile("f:a.md");
    adapter.now = (tombstone?.mtime ?? 0) + 1000;
    await adapter.write("a.md", "restored by user");

    await reconciler.run();

    expect(await adapter.exists("a.md")).toBe(true);
    expect(await adapter.read("a.md")).toBe("restored by user");
    expect((await db.getFile("f:a.md"))?.deleted).toBeFalsy();
    expect((await db.getFile("f:a.md"))?.content).toBe("restored by user");
  });

  it("reconciles notes under an _-prefixed folder in both directions", async () => {
    const { db, adapter, reconciler } = setup();
    adapter.now = 10;
    await adapter.write("_templates/vault-only.md", "from vault");
    await db.putFile(makeNoteDoc("_templates/db-only.md", "from db", { mtime: 5, ctime: 5 }));
    await reconciler.run();
    expect((await db.getFile("f:_templates/vault-only.md"))?.content).toBe("from vault");
    expect(await adapter.read("_templates/db-only.md")).toBe("from db");
  });

  // The path rule: a doc whose decoded id names another file than doc.path is
  // dropped before the Reconciler stats or writes anything for it.
  it("drops and logs a doc whose decoded id differs from its path", async () => {
    const { pouch, adapter, writer, reconciler } = setup();
    adapter.now = 1;
    await adapter.write("Journal/2026.md", "my journal");
    await pouch.put({
      _id: "f:decoy.md", type: "note", format: 2, path: "Journal/2026.md",
      mtime: 99, ctime: 1, size: 11, content: "overwritten",
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const apply = vi.spyOn(writer, "apply");
    await reconciler.run();
    expect(await adapter.read("Journal/2026.md")).toBe("my journal");
    expect(await adapter.exists("decoy.md")).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("decoy.md"));
    expect(apply).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  describe("chunked notes", () => {
    it("pushes a large vault note as chunks", async () => {
      const { db, adapter, reconciler } = setup();
      adapter.now = 10;
      await adapter.write("big.md", LARGE);
      await reconciler.run();
      const doc = await db.getFile("f:big.md");
      expect(doc?.children).toHaveLength(3);
      expect(await db.readChildren(doc?.children ?? [], doc?.size ?? 0)).toEqual({ ok: true, data: LARGE });
    });

    it("writes a DB-only chunked note into the vault", async () => {
      const { db, adapter, reconciler } = setup();
      await db.putFile(makeNoteDoc("big.md", LARGE, { mtime: 5, ctime: 5 }));
      await reconciler.run();
      expect(await adapter.read("big.md")).toBe(LARGE);
    });

    // No pending state survives a restart: each start tries all file docs again.
    it("leaves the vault file while a chunk is missing, and writes it on a later start", async () => {
      const { pouch, adapter, reconciler, watcher } = setup();
      adapter.now = 1;
      await adapter.write("big.md", "old");
      const { file, chunks } = await chunkFileDoc(makeNoteDoc("big.md", LARGE, { mtime: 100, ctime: 1 }), sha256Js);
      await pouch.put(file);
      for (const c of chunks.slice(0, -1)) await pouch.put(c);

      await reconciler.run();
      expect(await adapter.read("big.md")).toBe("old");

      await pouch.put(chunks[chunks.length - 1]);
      // A new start: a new writer and Reconciler over the same DB and vault.
      const db = new LocalDatabase(pouch);
      const suppressor = new ChangeSuppressor();
      const writer = new VaultWriter(adapter, suppressor, db);
      await new Reconciler(db, adapter, watcher, writer).run();
      expect(await adapter.read("big.md")).toBe(LARGE);
    });
  });

  describe("binaries", () => {
    const IMAGE = Uint8Array.from({ length: BINARY_CHUNK_RAW_BYTES + 10 }, (_, i) => (i * 5 + (i >> 8)) & 255);

    it("pushes a vault-only binary into the DB", async () => {
      const { db, adapter, reconciler } = setup();
      adapter.now = 10;
      await adapter.writeBinary("img/p.png", IMAGE.slice().buffer);
      await reconciler.run();
      const doc = await db.getFile("f:img/p.png");
      expect(doc).toMatchObject({ type: "binary", size: IMAGE.length });
      expect(await db.readBinaryChildren(doc?.children ?? [], doc?.size ?? -1)).toEqual({ ok: true, data: IMAGE });
    });

    it("writes a DB-only binary into the vault", async () => {
      const { db, adapter, reconciler } = setup();
      await db.putFile(makeBinaryDoc("img/p.png", IMAGE, { mtime: 5, ctime: 5 }));
      await reconciler.run();
      expect(new Uint8Array(await adapter.readBinary("img/p.png"))).toEqual(IMAGE);
    });

    it("DB newer than vault overwrites a binary", async () => {
      const { db, adapter, reconciler } = setup();
      adapter.now = 1;
      await adapter.writeBinary("p.png", new Uint8Array([1, 2, 3]).buffer);
      await db.putFile(makeBinaryDoc("p.png", IMAGE, { mtime: 100, ctime: 1 }));
      await reconciler.run();
      expect(new Uint8Array(await adapter.readBinary("p.png"))).toEqual(IMAGE);
    });
  });

  it("ignores v1 docs and docs with an unknown prefix", async () => {
    const { pouch, adapter, reconciler } = setup();
    await pouch.put({ _id: "a.md", type: "note", path: "a.md", content: "v1", mtime: 5, ctime: 5, size: 2 });
    await pouch.put({ _id: "x:b.md", type: "note", format: 2, path: "b.md", content: "x", mtime: 5, ctime: 5, size: 1 });
    await reconciler.run();
    expect(await adapter.listFiles()).toEqual([]);
  });
});
