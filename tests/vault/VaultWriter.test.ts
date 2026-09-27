// tests/vault/VaultWriter.test.ts
import { describe, it, expect } from "vitest";
import { VaultWriter } from "../../src/vault/VaultWriter";
import { ChangeSuppressor } from "../../src/vault/ChangeSuppressor";
import { FakeVaultAdapter } from "../helpers/FakeVaultAdapter";
import { makeNoteDoc, FileDoc } from "../../src/model/FileDoc";

function deletedDoc(path: string): FileDoc {
  return { _id: path, type: "note", path, content: "", mtime: 9, ctime: 1, size: 0, deleted: true };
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
    const doc: FileDoc = { _id: "p.png", type: "note", path: "p.png", content: "x", mtime: 1, ctime: 1, size: 1 };
    await writer.apply(doc);
    expect(await adapter.exists("p.png")).toBe(false);
  });

  it("drops docs with unsafe (traversal / dot-folder) paths, writing nothing", async () => {
    const adapter = new FakeVaultAdapter();
    const suppressor = new ChangeSuppressor();
    const writer = new VaultWriter(adapter, suppressor);
    for (const bad of ["../evil.md", "Notes/../../evil.md", "/etc/evil.md", ".obsidian/app.md"]) {
      await writer.apply({ _id: bad, type: "note", path: bad, content: "x", mtime: 1, ctime: 1, size: 1 });
      expect(await adapter.exists(bad)).toBe(false);
      expect(suppressor.consume(bad)).toBe(false); // no suppression => never attempted a write
    }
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
    await writer.apply({
      _id: "./a.md", type: "note", path: "./a.md",
      content: "stale remote content", mtime: 1, ctime: 1, size: 1,
    });
    expect(await adapter.read("a.md")).toBe("newer local content");
    expect(suppressor.consume("a.md")).toBe(false);
  });

  // Review finding 3, second vector: _id and path disagreeing lets a decoy doc
  // persistently overwrite a different note than the one the watcher updates.
  it("drops docs whose _id disagrees with their path", async () => {
    const adapter = new FakeVaultAdapter();
    const writer = new VaultWriter(adapter, new ChangeSuppressor());
    await adapter.write("Journal/2026.md", "my journal");
    await writer.apply({
      _id: "decoy.md", type: "note", path: "Journal/2026.md",
      content: "overwritten", mtime: 99, ctime: 1, size: 1,
    });
    expect(await adapter.read("Journal/2026.md")).toBe("my journal");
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

  it("does not delete a vault file when a deleted doc has an unsafe path", async () => {
    const adapter = new FakeVaultAdapter();
    const writer = new VaultWriter(adapter, new ChangeSuppressor());
    await adapter.write("keep.md", "safe");
    await writer.apply({ _id: "../keep.md", type: "note", path: "../keep.md", content: "", mtime: 9, ctime: 1, size: 0, deleted: true });
    expect(await adapter.exists("keep.md")).toBe(true);
  });
});
