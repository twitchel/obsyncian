// tests/sync/Reconciler.test.ts
import { describe, it, expect } from "vitest";
import { Reconciler } from "../../src/sync/Reconciler";
import { LocalDatabase } from "../../src/db/LocalDatabase";
import { VaultWatcher } from "../../src/vault/VaultWatcher";
import { VaultWriter } from "../../src/vault/VaultWriter";
import { ChangeSuppressor } from "../../src/vault/ChangeSuppressor";
import { createMemoryPouch } from "../helpers/pouch";
import { FakeVaultAdapter } from "../helpers/FakeVaultAdapter";
import { makeNoteDoc } from "../../src/model/FileDoc";

function setup() {
  const db = new LocalDatabase(createMemoryPouch());
  const adapter = new FakeVaultAdapter();
  const suppressor = new ChangeSuppressor();
  const watcher = new VaultWatcher(db, adapter, suppressor);
  const writer = new VaultWriter(adapter, suppressor);
  const reconciler = new Reconciler(db, adapter, watcher, writer);
  return { db, adapter, watcher, writer, reconciler };
}

describe("Reconciler", () => {
  it("pushes a vault-only note into the DB", async () => {
    const { db, adapter, reconciler } = setup();
    adapter.now = 10;
    await adapter.write("a.md", "hello");
    await reconciler.run();
    expect((await db.getFile("a.md"))?.content).toBe("hello");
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
    await db.deleteFile("a.md");
    await reconciler.run();
    expect(await adapter.exists("a.md")).toBe(false);
  });

  // Review finding 1 (Critical): the DB->vault loop iterated a snapshot taken
  // before the vault->DB loop resurrected tombstoned docs, so it deleted a file
  // that exists on disk and is newer than the tombstone.
  it("does not delete a restored file that is newer than a DB tombstone", async () => {
    const { db, adapter, reconciler } = setup();
    await db.putFile(makeNoteDoc("a.md", "old", { mtime: 1, ctime: 1 }));
    await db.deleteFile("a.md");

    // User restores the note on disk, after the delete, while the plugin was
    // not running. deleteFile stamps the tombstone with Date.now(), so the
    // restore clock has to sit after it to mean "restored later".
    const tombstone = await db.getFile("a.md");
    adapter.now = (tombstone?.mtime ?? 0) + 1000;
    await adapter.write("a.md", "restored by user");

    await reconciler.run();

    expect(await adapter.exists("a.md")).toBe(true);
    expect(await adapter.read("a.md")).toBe("restored by user");
    expect((await db.getFile("a.md"))?.deleted).toBeFalsy();
    expect((await db.getFile("a.md"))?.content).toBe("restored by user");
  });
});
