// tests/vault/VaultWriter.test.ts
import { describe, it, expect, vi } from "vitest";
import { VaultWriter } from "../../src/vault/VaultWriter";
import { ChangeSuppressor } from "../../src/vault/ChangeSuppressor";
import { FakeVaultAdapter } from "../helpers/FakeVaultAdapter";
import { makeNoteDoc, FileDoc } from "../../src/model/FileDoc";

function deletedDoc(path: string): FileDoc {
  return { _id: `f:${path}`, type: "note", format: 2, path, mtime: 9, ctime: 1, size: 0, deleted: true, content: "" };
}

// A raw doc with an explicit id, as replication can deliver it.
function rawDoc(id: string, path: string, content = "x", mtime = 1): FileDoc {
  return { _id: id, type: "note", format: 2, path, mtime, ctime: 1, size: 1, content };
}

describe("VaultWriter", () => {
  it("apply creates a new note in the vault", async () => {
    const adapter = new FakeVaultAdapter();
    const writer = new VaultWriter(adapter, new ChangeSuppressor());
    await writer.apply(makeNoteDoc("a.md", "hello", { mtime: 1, ctime: 1 }));
    expect(await adapter.read("a.md")).toBe("hello");
  });

  it("apply suppresses the echoed event", async () => {
    const adapter = new FakeVaultAdapter();
    const suppressor = new ChangeSuppressor();
    const writer = new VaultWriter(adapter, suppressor);
    await writer.apply(makeNoteDoc("a.md", "hello", { mtime: 1, ctime: 1 }));
    expect(suppressor.consume("a.md")).toBe(true);
  });

  it("apply skips write when content already matches (no suppression)", async () => {
    const adapter = new FakeVaultAdapter();
    const suppressor = new ChangeSuppressor();
    const writer = new VaultWriter(adapter, suppressor);
    await adapter.write("a.md", "hello");
    await writer.apply(makeNoteDoc("a.md", "hello", { mtime: 1, ctime: 1 }));
    expect(suppressor.consume("a.md")).toBe(false);
  });

  it("apply deletes the vault file for a deleted doc", async () => {
    const adapter = new FakeVaultAdapter();
    const writer = new VaultWriter(adapter, new ChangeSuppressor());
    await adapter.write("a.md", "hello");
    await writer.apply(deletedDoc("a.md"));
    expect(await adapter.exists("a.md")).toBe(false);
  });

  it("apply ignores non-note docs", async () => {
    const adapter = new FakeVaultAdapter();
    const writer = new VaultWriter(adapter, new ChangeSuppressor());
    await writer.apply(rawDoc("f:p.png", "p.png"));
    expect(await adapter.exists("p.png")).toBe(false);
  });

  it("drops docs with unsafe (traversal / dot-folder) paths, writing nothing", async () => {
    const adapter = new FakeVaultAdapter();
    const suppressor = new ChangeSuppressor();
    const writer = new VaultWriter(adapter, suppressor);
    for (const bad of ["../evil.md", "Notes/../../evil.md", "/etc/evil.md", ".obsidian/app.md"]) {
      await writer.apply(rawDoc(`f:${bad}`, bad));
      expect(await adapter.exists(bad)).toBe(false);
      expect(suppressor.consume(bad)).toBe(false); // no suppression => never attempted a write
    }
  });

  // Copilot review: doc.path is attacker-influenceable and not runtime-typed, so
  // the type guard has to run before anything calls a string method on it.
  it("drops a doc whose path is not a string instead of throwing", async () => {
    const adapter = new FakeVaultAdapter();
    const writer = new VaultWriter(adapter, new ChangeSuppressor());
    const hostile = {
      _id: "f:a.md", type: "note", format: 2, path: 123,
      mtime: 1, ctime: 1, size: 1, content: "x",
    } as unknown as FileDoc;
    await expect(writer.apply(hostile)).resolves.toBeUndefined();
    expect(await adapter.listNotes()).toEqual([]);
  });

  // Review finding 3 (Important): a non-canonical path normalised to a different
  // string, so VaultWriter wrote to "a.md" while the Reconciler compared the raw
  // "./a.md" — the mtime guard was skipped and stale content clobbered newer local
  // content. Canonical-only is the invariant that makes those comparisons sound.
  it("drops docs whose path is not already canonical", async () => {
    const adapter = new FakeVaultAdapter();
    const suppressor = new ChangeSuppressor();
    const writer = new VaultWriter(adapter, suppressor);
    await adapter.write("a.md", "newer local content");
    await writer.apply(rawDoc("f:./a.md", "./a.md", "stale remote content"));
    expect(await adapter.read("a.md")).toBe("newer local content");
    expect(suppressor.consume("a.md")).toBe(false);
  });

  // Review finding 3, second vector: _id and path disagreeing lets a decoy doc
  // persistently overwrite a different note than the one the watcher updates.
  it("drops docs whose _id disagrees with their path", async () => {
    const adapter = new FakeVaultAdapter();
    const writer = new VaultWriter(adapter, new ChangeSuppressor());
    await adapter.write("Journal/2026.md", "my journal");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await writer.apply(rawDoc("f:decoy.md", "Journal/2026.md", "overwritten", 99));
    expect(await adapter.read("Journal/2026.md")).toBe("my journal");
    expect(await adapter.exists("decoy.md")).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("decoy.md"));
    warn.mockRestore();
  });

  // The v1 rule was _id === path. In v2 that doc decodes to "a.md", which
  // differs from its path, so it must not write a file named "f:a.md".
  it("drops and logs a doc whose decoded id differs from its path", async () => {
    const adapter = new FakeVaultAdapter();
    const suppressor = new ChangeSuppressor();
    const writer = new VaultWriter(adapter, suppressor);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await writer.apply(rawDoc("f:a.md", "f:a.md"));
    expect(await adapter.listNotes()).toEqual([]);
    expect(suppressor.consume("f:a.md")).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  // LocalDatabase hides these, but the writer does not rely on it.
  it("drops a doc whose id has no f: prefix, such as a v1 doc", async () => {
    const adapter = new FakeVaultAdapter();
    const writer = new VaultWriter(adapter, new ChangeSuppressor());
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await writer.apply(rawDoc("a.md", "a.md"));
    await writer.apply(rawDoc("x:b.md", "b.md"));
    expect(await adapter.listNotes()).toEqual([]);
    warn.mockRestore();
  });

  it.each([
    ["an _-prefixed folder", "_templates/daily.md"],
    ["unicode", "Notizen/Grüße 日本語.md"],
    ["spaces", "My Notes/a b.md"],
  ])("writes a note under %s to the path that its id names", async (_label, path) => {
    const adapter = new FakeVaultAdapter();
    const writer = new VaultWriter(adapter, new ChangeSuppressor());
    await writer.apply(makeNoteDoc(path, "body", { mtime: 1, ctime: 1 }));
    expect(await adapter.listNotes()).toEqual([path]);
    expect(await adapter.read(path)).toBe("body");
  });

  // Review finding 6 (Important): suppression was armed before the write, so a
  // failed write left it armed forever and silently swallowed the user's next
  // real edit to that path.
  it("releases the suppression when the vault write fails", async () => {
    const adapter = new FakeVaultAdapter();
    const suppressor = new ChangeSuppressor();
    const writer = new VaultWriter(adapter, suppressor);
    adapter.write = async () => {
      throw new Error("disk full");
    };
    await expect(
      writer.apply(makeNoteDoc("a.md", "hello", { mtime: 1, ctime: 1 }))
    ).rejects.toThrow("disk full");
    expect(suppressor.consume("a.md")).toBe(false);
  });

  // Copilot review: the changes feed fires apply() per revision without ordering
  // them, so two revisions of one note could do vault I/O concurrently and land
  // out of order, leaving stale content on disk.
  it("serialises concurrent applies for one path so the last revision wins", async () => {
    const adapter = new FakeVaultAdapter();
    const writer = new VaultWriter(adapter, new ChangeSuppressor());

    // Make the first write slower than the second so unordered I/O would finish
    // in the wrong order.
    const realWrite = adapter.write.bind(adapter);
    let first = true;
    adapter.write = async (p: string, c: string) => {
      const delay = first ? 40 : 0;
      first = false;
      await new Promise((r) => setTimeout(r, delay));
      await realWrite(p, c);
    };

    await Promise.all([
      writer.apply(makeNoteDoc("a.md", "rev one", { mtime: 1, ctime: 1 })),
      writer.apply(makeNoteDoc("a.md", "rev two", { mtime: 2, ctime: 1 })),
    ]);

    expect(await adapter.read("a.md")).toBe("rev two");
  });

  it("does not delete a vault file when a deleted doc has an unsafe path", async () => {
    const adapter = new FakeVaultAdapter();
    const writer = new VaultWriter(adapter, new ChangeSuppressor());
    await adapter.write("keep.md", "safe");
    await writer.apply(deletedDoc("../keep.md"));
    expect(await adapter.exists("keep.md")).toBe(true);
  });
});
