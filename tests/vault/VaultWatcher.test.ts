// tests/vault/VaultWatcher.test.ts
import { describe, it, expect } from "vitest";
import { VaultWatcher } from "../../src/vault/VaultWatcher";
import { LocalDatabase } from "../../src/db/LocalDatabase";
import { ChangeSuppressor } from "../../src/vault/ChangeSuppressor";
import { createMemoryPouch } from "../helpers/pouch";
import { FakeVaultAdapter } from "../helpers/FakeVaultAdapter";

function setup() {
  const db = new LocalDatabase(createMemoryPouch());
  const adapter = new FakeVaultAdapter();
  const suppressor = new ChangeSuppressor();
  const watcher = new VaultWatcher(db, adapter, suppressor);
  return { db, adapter, suppressor, watcher };
}

describe("VaultWatcher", () => {
  it("onCreateOrModify writes a note into the DB", async () => {
    const { db, adapter, watcher } = setup();
    await adapter.write("a.md", "hello");
    await watcher.onCreateOrModify("a.md");
    expect((await db.getFile("a.md"))?.content).toBe("hello");
  });

  it("ignores non-note paths", async () => {
    const { db, adapter, watcher } = setup();
    await adapter.write("img/p.png", "x");
    await watcher.onCreateOrModify("img/p.png");
    expect(await db.getFile("img/p.png")).toBeNull();
  });

  it("skips suppressed paths (self-inflicted echo)", async () => {
    const { db, adapter, suppressor, watcher } = setup();
    await adapter.write("a.md", "hello");
    suppressor.suppress("a.md");
    await watcher.onCreateOrModify("a.md");
    expect(await db.getFile("a.md")).toBeNull();
  });

  it("onDelete soft-deletes the note doc", async () => {
    const { db, adapter, watcher } = setup();
    await adapter.write("a.md", "hello");
    await watcher.onCreateOrModify("a.md");
    await watcher.onDelete("a.md");
    expect((await db.getFile("a.md"))?.deleted).toBe(true);
  });

  it("onRename deletes old doc and creates new", async () => {
    const { db, adapter, watcher } = setup();
    await adapter.write("a.md", "hello");
    await watcher.onCreateOrModify("a.md");
    await adapter.delete("a.md");
    await adapter.write("b.md", "hello");
    await watcher.onRename("a.md", "b.md");
    expect((await db.getFile("a.md"))?.deleted).toBe(true);
    expect((await db.getFile("b.md"))?.content).toBe("hello");
  });
});
