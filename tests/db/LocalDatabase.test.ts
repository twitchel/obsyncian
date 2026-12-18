// tests/db/LocalDatabase.test.ts
import { describe, it, expect } from "vitest";
import { LocalDatabase } from "../../src/db/LocalDatabase";
import { makeNoteDoc } from "../../src/model/FileDoc";
import { createMemoryPouch } from "../helpers/pouch";

describe("LocalDatabase", () => {
  it("puts and gets a note doc", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    const stored = await db.putFile(makeNoteDoc("a.md", "hi", { mtime: 1, ctime: 1 }));
    expect(stored._rev).toBeDefined();
    const got = await db.getFile("a.md");
    expect(got?.content).toBe("hi");
  });

  it("getFile returns null for missing doc", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    expect(await db.getFile("nope.md")).toBeNull();
  });

  it("updates an existing doc without conflict", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    await db.putFile(makeNoteDoc("a.md", "one", { mtime: 1, ctime: 1 }));
    await db.putFile(makeNoteDoc("a.md", "two", { mtime: 2, ctime: 1 }));
    const got = await db.getFile("a.md");
    expect(got?.content).toBe("two");
  });

  it("soft-deletes a doc", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    await db.putFile(makeNoteDoc("a.md", "hi", { mtime: 1, ctime: 1 }));
    await db.deleteFile("a.md");
    const got = await db.getFile("a.md");
    expect(got?.deleted).toBe(true);
    expect(got?.content).toBe("");
  });

  it("allFiles returns note docs including deleted", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    await db.putFile(makeNoteDoc("a.md", "hi", { mtime: 1, ctime: 1 }));
    await db.putFile(makeNoteDoc("b.md", "yo", { mtime: 1, ctime: 1 }));
    await db.deleteFile("b.md");
    const all = await db.allFiles();
    expect(all.map((d) => d._id).sort()).toEqual(["a.md", "b.md"]);
  });

  // Review finding 5 (Important): putFile read the _rev then put with no retry,
  // so two overlapping writes to one note (Obsidian bursts create+modify, and the
  // reconciler can overlap live events) threw 409 and silently lost an edit.
  it("survives concurrent writes to the same note", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    await db.putFile(makeNoteDoc("a.md", "base", { mtime: 1, ctime: 1 }));
    await Promise.all([
      db.putFile(makeNoteDoc("a.md", "one", { mtime: 2, ctime: 1 })),
      db.putFile(makeNoteDoc("a.md", "two", { mtime: 3, ctime: 1 })),
    ]);
    // Serialised per document id, so the later call is the one that lands —
    // deterministic rather than "whichever won the race".
    expect((await db.getFile("a.md"))?.content).toBe("two");
  });

  // A replicated document's mtime is attacker-controlled, so it must never gate
  // a local write: a far-future mtime would otherwise silently discard every
  // subsequent local edit to that note, forever.
  it("a remote document's mtime cannot block local writes", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    await db.putFile({
      _id: "a.md", type: "note", path: "a.md", content: "hostile",
      mtime: Number.MAX_SAFE_INTEGER, ctime: 1, size: 7,
    });

    await db.putFile(makeNoteDoc("a.md", "my edit", { mtime: Date.now(), ctime: 1 }));

    expect((await db.getFile("a.md"))?.content).toBe("my edit");
  });

  it("serialises concurrent deletes and writes without conflicting", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    await db.putFile(makeNoteDoc("a.md", "base", { mtime: 1, ctime: 1 }));
    await Promise.all([
      db.putFile(makeNoteDoc("a.md", "edit", { mtime: 2, ctime: 1 })),
      db.deleteFile("a.md"),
    ]);
    expect((await db.getFile("a.md"))?.deleted).toBe(true);
  });

  it("onChange fires for note doc writes", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    const seen: string[] = [];
    const unsub = db.onChange((d) => seen.push(d._id));
    await db.putFile(makeNoteDoc("a.md", "hi", { mtime: 1, ctime: 1 }));
    await new Promise((r) => setTimeout(r, 100));
    unsub();
    expect(seen).toContain("a.md");
  });

  it("onChange keeps several subscriptions and unsubscribes each on its own", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    const first: string[] = [];
    const second: string[] = [];
    const unsubFirst = db.onChange((d) => first.push(d._id));
    const unsubSecond = db.onChange((d) => second.push(d._id));
    await db.putFile(makeNoteDoc("a.md", "hi", { mtime: 1, ctime: 1 }));
    await new Promise((r) => setTimeout(r, 100));
    expect(first).toContain("a.md");
    expect(second).toContain("a.md");

    unsubFirst();
    await db.putFile(makeNoteDoc("b.md", "hi", { mtime: 1, ctime: 1 }));
    await new Promise((r) => setTimeout(r, 100));
    unsubSecond();
    expect(first).not.toContain("b.md");
    expect(second).toContain("b.md");
  });
});
