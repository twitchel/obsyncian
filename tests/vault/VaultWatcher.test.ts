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
    await watcher.onDelete("a.md", "file");
    expect((await db.getFile("a.md"))?.deleted).toBe(true);
  });

  // Review finding 4 (Important): CouchDB reserves _-prefixed document ids, so a
  // note under _templates/ threw bad_request 400 out of a bare `void` call — an
  // unhandled rejection and a note that silently never synced.
  it("skips notes whose path would form a reserved document id", async () => {
    const { db, adapter, watcher } = setup();
    await adapter.write("_templates/daily.md", "template body");
    await expect(watcher.onCreateOrModify("_templates/daily.md")).resolves.toBeUndefined();
    expect(await db.getFile("_templates/daily.md")).toBeNull();
  });

  // Review finding 7 (Important): Obsidian fires one event for a folder, not one
  // per child, so folder deletes were ignored entirely and the Reconciler
  // recreated the whole folder at next startup.
  it("onDelete soft-deletes every note under a deleted folder", async () => {
    const { db, adapter, watcher } = setup();
    await adapter.write("Folder/a.md", "one");
    await adapter.write("Folder/sub/b.md", "two");
    await adapter.write("Other/c.md", "three");
    await watcher.onCreateOrModify("Folder/a.md");
    await watcher.onCreateOrModify("Folder/sub/b.md");
    await watcher.onCreateOrModify("Other/c.md");

    await adapter.delete("Folder/a.md");
    await adapter.delete("Folder/sub/b.md");
    await watcher.onDelete("Folder", "folder");

    expect((await db.getFile("Folder/a.md"))?.deleted).toBe(true);
    expect((await db.getFile("Folder/sub/b.md"))?.deleted).toBe(true);
    expect((await db.getFile("Other/c.md"))?.deleted).toBeFalsy();
  });

  // Copilot review: a folder may legitimately be named "Archive.md", so the
  // suffix cannot decide file-vs-folder. The event's kind is the only truth.
  it("treats a folder named like a note as a folder when told so", async () => {
    const { db, adapter, watcher } = setup();
    await adapter.write("Archive.md/a.md", "one");
    await watcher.onCreateOrModify("Archive.md/a.md");

    await adapter.delete("Archive.md/a.md");
    await watcher.onDelete("Archive.md", "folder");

    expect((await db.getFile("Archive.md/a.md"))?.deleted).toBe(true);
  });

  // Review finding 7, rename vector: leaving the old docs live while adding new
  // ones produced the same note duplicated at both paths.
  it("onRename moves every note under a renamed folder", async () => {
    const { db, adapter, watcher } = setup();
    await adapter.write("Old/a.md", "one");
    await watcher.onCreateOrModify("Old/a.md");

    await adapter.delete("Old/a.md");
    await adapter.write("New/a.md", "one");
    await watcher.onRename("Old", "New", "folder");

    expect((await db.getFile("Old/a.md"))?.deleted).toBe(true);
    expect((await db.getFile("New/a.md"))?.content).toBe("one");
  });

  it("onRename deletes old doc and creates new", async () => {
    const { db, adapter, watcher } = setup();
    await adapter.write("a.md", "hello");
    await watcher.onCreateOrModify("a.md");
    await adapter.delete("a.md");
    await adapter.write("b.md", "hello");
    await watcher.onRename("a.md", "b.md", "file");
    expect((await db.getFile("a.md"))?.deleted).toBe(true);
    expect((await db.getFile("b.md"))?.content).toBe("hello");
  });

  // The dot-folder rule of normalizeVaultPath must hold in the vault -> DB direction too.
  it("does not push notes under dot-folders", async () => {
    const { db, adapter, watcher } = setup();
    await adapter.write(".hidden/x.md", "secret");
    await adapter.write("a/.b/y.md", "secret");
    await watcher.onCreateOrModify(".hidden/x.md");
    await watcher.onCreateOrModify("a/.b/y.md");
    expect(await db.getFile(".hidden/x.md")).toBeNull();
    expect(await db.getFile("a/.b/y.md")).toBeNull();
  });

  it("does not push a note renamed into a dot-folder, but still tombstones the old path", async () => {
    const { db, adapter, watcher } = setup();
    await adapter.write("a.md", "hello");
    await watcher.onCreateOrModify("a.md");
    await adapter.delete("a.md");
    await adapter.write(".hidden/a.md", "hello");
    await watcher.onRename("a.md", ".hidden/a.md", "file");
    expect((await db.getFile("a.md"))?.deleted).toBe(true);
    expect(await db.getFile(".hidden/a.md")).toBeNull();
  });
});
