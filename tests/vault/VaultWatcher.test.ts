// tests/vault/VaultWatcher.test.ts
import { describe, it, expect, vi } from "vitest";
import { VaultWatcher } from "../../src/vault/VaultWatcher";
import { LocalDatabase } from "../../src/db/LocalDatabase";
import { ChangeSuppressor } from "../../src/vault/ChangeSuppressor";
import { createMemoryPouch } from "../helpers/pouch";
import { FakeVaultAdapter } from "../helpers/FakeVaultAdapter";
import { makeNoteDoc } from "../../src/model/FileDoc";
import { BINARY_CHUNK_RAW_BYTES } from "../../src/model/ChunkDoc";
import { FileSizeLimit } from "../../src/vault/FileSizeLimit";

function setup(maxBytes?: number) {
  const pouch = createMemoryPouch();
  const db = new LocalDatabase(pouch);
  const adapter = new FakeVaultAdapter();
  const suppressor = new ChangeSuppressor();
  const notices: string[] = [];
  const limit = new FileSizeLimit(maxBytes === undefined ? undefined : () => maxBytes, (m) => notices.push(m));
  const watcher = new VaultWatcher(db, adapter, suppressor, limit);
  return { pouch, db, adapter, suppressor, watcher, notices };
}

// Over one binary chunk, with all 256 byte values.
const IMAGE = Uint8Array.from({ length: BINARY_CHUNK_RAW_BYTES + 300 }, (_, i) => (i * 13 + (i >> 8)) & 255);

async function chunkCount(pouch: PouchDB.Database): Promise<number> {
  return (await pouch.allDocs({ startkey: "h:", endkey: "h;" })).rows.length;
}

describe("VaultWatcher", () => {
  it("onCreateOrModify writes a note into the DB", async () => {
    const { db, adapter, watcher } = setup();
    await adapter.write("a.md", "hello");
    await watcher.onCreateOrModify("a.md");
    expect((await db.getFile("f:a.md"))?.content).toBe("hello");
  });

  it("pushes a non-note file as a chunked binary doc", async () => {
    const { db, adapter, watcher } = setup();
    await adapter.writeBinary("img/p.png", IMAGE.slice().buffer);
    await watcher.onCreateOrModify("img/p.png");
    const doc = await db.getFile("f:img/p.png");
    expect(doc).toMatchObject({ type: "binary", path: "img/p.png", size: IMAGE.length });
    expect(doc?.children).toHaveLength(2);
    expect(await db.readBinaryChildren(doc?.children ?? [], doc?.size ?? -1)).toEqual({ ok: true, data: IMAGE });
  });

  it("keeps a .md file a note, inline when small", async () => {
    const { db, adapter, watcher } = setup();
    await adapter.write("Notes/a.md", "hello");
    await watcher.onCreateOrModify("Notes/a.md");
    const doc = await db.getFile("f:Notes/a.md");
    expect(doc).toMatchObject({ type: "note", content: "hello", size: 5 });
    expect(doc?.children).toBeUndefined();
  });

  it("skips and reports a local file over the size limit, once per path", async () => {
    const { db, adapter, watcher, notices } = setup(1000);
    const read = vi.spyOn(adapter, "readBinary");
    await adapter.writeBinary("big.png", new Uint8Array(1001).buffer);
    await watcher.onCreateOrModify("big.png");
    await watcher.onCreateOrModify("big.png");
    expect(await db.getFile("f:big.png")).toBeNull();
    expect(read).not.toHaveBeenCalled();
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("big.png");

    await adapter.write("big.md", "x".repeat(1001));
    await watcher.onCreateOrModify("big.md");
    expect(await db.getFile("f:big.md")).toBeNull();
    expect(notices).toHaveLength(2);

    await adapter.writeBinary("ok.png", new Uint8Array(1000).buffer);
    await watcher.onCreateOrModify("ok.png");
    expect((await db.getFile("f:ok.png"))?.size).toBe(1000);
  });

  it("onRename moves a binary and reuses its chunks", async () => {
    const { pouch, db, adapter, watcher } = setup();
    await adapter.writeBinary("img/a.png", IMAGE.slice().buffer);
    await watcher.onCreateOrModify("img/a.png");
    const before = await db.getFile("f:img/a.png");
    const chunks = await chunkCount(pouch);

    await adapter.delete("img/a.png");
    await adapter.writeBinary("pics/b.png", IMAGE.slice().buffer);
    await watcher.onRename("img/a.png", "pics/b.png", "file");

    expect(await db.getFile("f:img/a.png")).toMatchObject({ type: "binary", deleted: true });
    const after = await db.getFile("f:pics/b.png");
    expect(after).toMatchObject({ type: "binary", path: "pics/b.png", size: IMAGE.length });
    expect(after?.children).toEqual(before?.children);
    expect(await chunkCount(pouch)).toBe(chunks);
  });

  it("onRename of a folder moves the binaries under it", async () => {
    const { db, adapter, watcher } = setup();
    await adapter.writeBinary("Old/p.png", IMAGE.slice().buffer);
    await watcher.onCreateOrModify("Old/p.png");
    await adapter.delete("Old/p.png");
    await adapter.writeBinary("New/p.png", IMAGE.slice().buffer);
    await watcher.onRename("Old", "New", "folder");
    expect((await db.getFile("f:Old/p.png"))?.deleted).toBe(true);
    expect((await db.getFile("f:New/p.png"))?.size).toBe(IMAGE.length);
  });

  it("does not push binaries under dot-folders", async () => {
    const { db, adapter, watcher } = setup();
    await adapter.writeBinary(".obsidian/icon.png", IMAGE.slice().buffer);
    await adapter.writeBinary("a/.trash/p.png", IMAGE.slice().buffer);
    await watcher.onCreateOrModify(".obsidian/icon.png");
    await watcher.onCreateOrModify("a/.trash/p.png");
    expect(await db.allFiles()).toEqual([]);
  });

  it("skips suppressed paths (self-inflicted echo)", async () => {
    const { db, adapter, suppressor, watcher } = setup();
    await adapter.write("a.md", "hello");
    suppressor.suppress("a.md");
    await watcher.onCreateOrModify("a.md");
    expect(await db.getFile("f:a.md")).toBeNull();
  });

  it("onDelete soft-deletes the note doc", async () => {
    const { db, adapter, watcher } = setup();
    await adapter.write("a.md", "hello");
    await watcher.onCreateOrModify("a.md");
    await watcher.onDelete("a.md", "file");
    expect((await db.getFile("f:a.md"))?.deleted).toBe(true);
  });

  // CouchDB reserves _-prefixed ids. The f: prefix keeps a note under
  // _templates/ off that namespace, so it syncs.
  it("syncs notes under an _-prefixed folder", async () => {
    const { db, adapter, watcher } = setup();
    await adapter.write("_templates/daily.md", "template body");
    await watcher.onCreateOrModify("_templates/daily.md");
    expect((await db.getFile("f:_templates/daily.md"))?.content).toBe("template body");

    await adapter.delete("_templates/daily.md");
    await adapter.write("_archive/daily.md", "template body");
    await watcher.onRename("_templates/daily.md", "_archive/daily.md", "file");
    expect((await db.getFile("f:_templates/daily.md"))?.deleted).toBe(true);
    expect((await db.getFile("f:_archive/daily.md"))?.content).toBe("template body");

    await adapter.delete("_archive/daily.md");
    await watcher.onDelete("_archive/daily.md", "file");
    expect((await db.getFile("f:_archive/daily.md"))?.deleted).toBe(true);
  });

  it("fans a folder delete out under an _-prefixed folder", async () => {
    const { db, adapter, watcher } = setup();
    await adapter.write("_templates/a.md", "one");
    await watcher.onCreateOrModify("_templates/a.md");
    await adapter.delete("_templates/a.md");
    await watcher.onDelete("_templates", "folder");
    expect((await db.getFile("f:_templates/a.md"))?.deleted).toBe(true);
  });

  // The fan-out key range is f:<folder>/, so a sibling that shares the name
  // prefix stays untouched.
  it("does not fan a folder delete or rename out to a sibling with the same name prefix", async () => {
    const { db, adapter, watcher } = setup();
    for (const p of ["notes/a.md", "notes2/b.md", "notes.md"]) {
      await adapter.write(p, p);
      await watcher.onCreateOrModify(p);
    }

    await adapter.delete("notes/a.md");
    await watcher.onDelete("notes", "folder");
    expect((await db.getFile("f:notes/a.md"))?.deleted).toBe(true);
    expect((await db.getFile("f:notes2/b.md"))?.deleted).toBeFalsy();
    expect((await db.getFile("f:notes.md"))?.deleted).toBeFalsy();

    await adapter.delete("notes2/b.md");
    await adapter.write("renamed/b.md", "notes2/b.md");
    await watcher.onRename("notes2", "renamed", "folder");
    expect((await db.getFile("f:notes2/b.md"))?.deleted).toBe(true);
    expect((await db.getFile("f:renamed/b.md"))?.content).toBe("notes2/b.md");
    expect((await db.getFile("f:notes.md"))?.deleted).toBeFalsy();
  });

  // doc.path is replicated input; a forged one must not redirect the fan-out.
  it("fans out to the path that the id names, not to doc.path", async () => {
    const pouch = createMemoryPouch();
    const db = new LocalDatabase(pouch);
    const watcher = new VaultWatcher(db, new FakeVaultAdapter(), new ChangeSuppressor());
    await db.putFile(makeNoteDoc("other/x.md", "keep", { mtime: 1, ctime: 1 }));
    await pouch.put({
      _id: "f:notes/a.md", type: "note", format: 2, path: "other/x.md",
      mtime: 1, ctime: 1, size: 1, content: "x",
    });
    await watcher.onDelete("notes", "folder");
    expect((await db.getFile("f:notes/a.md"))?.deleted).toBe(true);
    expect((await db.getFile("f:other/x.md"))?.deleted).toBeFalsy();
  });

  it("fans a folder delete out through the key range, not a scan of every doc", async () => {
    const { db, adapter, watcher } = setup();
    await adapter.write("notes/a.md", "one");
    await watcher.onCreateOrModify("notes/a.md");
    const allFiles = vi.spyOn(db, "allFiles");
    const filesUnder = vi.spyOn(db, "filesUnder");
    await adapter.delete("notes/a.md");
    await watcher.onDelete("notes", "folder");
    expect(filesUnder).toHaveBeenCalledWith("notes");
    expect(allFiles).not.toHaveBeenCalled();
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

    expect((await db.getFile("f:Folder/a.md"))?.deleted).toBe(true);
    expect((await db.getFile("f:Folder/sub/b.md"))?.deleted).toBe(true);
    expect((await db.getFile("f:Other/c.md"))?.deleted).toBeFalsy();
  });

  // Copilot review: a folder may legitimately be named "Archive.md", so the
  // suffix cannot decide file-vs-folder. The event's kind is the only truth.
  it("treats a folder named like a note as a folder when told so", async () => {
    const { db, adapter, watcher } = setup();
    await adapter.write("Archive.md/a.md", "one");
    await watcher.onCreateOrModify("Archive.md/a.md");

    await adapter.delete("Archive.md/a.md");
    await watcher.onDelete("Archive.md", "folder");

    expect((await db.getFile("f:Archive.md/a.md"))?.deleted).toBe(true);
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

    expect((await db.getFile("f:Old/a.md"))?.deleted).toBe(true);
    expect((await db.getFile("f:New/a.md"))?.content).toBe("one");
  });

  it("onRename deletes old doc and creates new", async () => {
    const { db, adapter, watcher } = setup();
    await adapter.write("a.md", "hello");
    await watcher.onCreateOrModify("a.md");
    await adapter.delete("a.md");
    await adapter.write("b.md", "hello");
    await watcher.onRename("a.md", "b.md", "file");
    expect((await db.getFile("f:a.md"))?.deleted).toBe(true);
    expect((await db.getFile("f:b.md"))?.content).toBe("hello");
  });

  // The dot-folder rule of normalizeVaultPath must hold in the vault -> DB direction too.
  it("does not push notes under dot-folders", async () => {
    const { db, adapter, watcher } = setup();
    await adapter.write(".hidden/x.md", "secret");
    await adapter.write("a/.b/y.md", "secret");
    await watcher.onCreateOrModify(".hidden/x.md");
    await watcher.onCreateOrModify("a/.b/y.md");
    expect(await db.getFile("f:.hidden/x.md")).toBeNull();
    expect(await db.getFile("f:a/.b/y.md")).toBeNull();
  });

  it("does not push a note renamed into a dot-folder, but still tombstones the old path", async () => {
    const { db, adapter, watcher } = setup();
    await adapter.write("a.md", "hello");
    await watcher.onCreateOrModify("a.md");
    await adapter.delete("a.md");
    await adapter.write(".hidden/a.md", "hello");
    await watcher.onRename("a.md", ".hidden/a.md", "file");
    expect((await db.getFile("f:a.md"))?.deleted).toBe(true);
    expect(await db.getFile("f:.hidden/a.md")).toBeNull();
  });
});
