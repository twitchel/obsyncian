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
    const got = await db.getFile("f:a.md");
    expect(got?.content).toBe("hi");
  });

  it("getFile returns null for missing doc", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    expect(await db.getFile("f:nope.md")).toBeNull();
  });

  it("updates an existing doc without conflict", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    await db.putFile(makeNoteDoc("a.md", "one", { mtime: 1, ctime: 1 }));
    await db.putFile(makeNoteDoc("a.md", "two", { mtime: 2, ctime: 1 }));
    const got = await db.getFile("f:a.md");
    expect(got?.content).toBe("two");
  });

  it("soft-deletes a doc", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    await db.putFile(makeNoteDoc("a.md", "hi", { mtime: 1, ctime: 1 }));
    await db.deleteFile("f:a.md");
    const got = await db.getFile("f:a.md");
    expect(got?.deleted).toBe(true);
    expect(got?.content).toBe("");
  });

  it("allFiles returns note docs including deleted", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    await db.putFile(makeNoteDoc("a.md", "hi", { mtime: 1, ctime: 1 }));
    await db.putFile(makeNoteDoc("b.md", "yo", { mtime: 1, ctime: 1 }));
    await db.deleteFile("f:b.md");
    const all = await db.allFiles();
    expect(all.map((d) => d._id).sort()).toEqual(["f:a.md", "f:b.md"]);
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
    expect((await db.getFile("f:a.md"))?.content).toBe("two");
  });

  // A replicated document's mtime is attacker-controlled, so it must never gate
  // a local write: a far-future mtime would otherwise silently discard every
  // subsequent local edit to that note, forever.
  it("a remote document's mtime cannot block local writes", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    await db.putFile({
      _id: "f:a.md", type: "note", format: 2, path: "a.md",
      mtime: Number.MAX_SAFE_INTEGER, ctime: 1, size: 7, content: "hostile",
    });

    await db.putFile(makeNoteDoc("a.md", "my edit", { mtime: Date.now(), ctime: 1 }));

    expect((await db.getFile("f:a.md"))?.content).toBe("my edit");
  });

  it("serialises concurrent deletes and writes without conflicting", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    await db.putFile(makeNoteDoc("a.md", "base", { mtime: 1, ctime: 1 }));
    await Promise.all([
      db.putFile(makeNoteDoc("a.md", "edit", { mtime: 2, ctime: 1 })),
      db.deleteFile("f:a.md"),
    ]);
    expect((await db.getFile("f:a.md"))?.deleted).toBe(true);
  });

  it("onChange fires for note doc writes", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    const seen: string[] = [];
    const unsub = db.onChange((d) => seen.push(d._id));
    await db.putFile(makeNoteDoc("a.md", "hi", { mtime: 1, ctime: 1 }));
    await new Promise((r) => setTimeout(r, 100));
    unsub();
    expect(seen).toContain("f:a.md");
  });

  it("onChange keeps several subscriptions and unsubscribes each on its own", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    const first: string[] = [];
    const second: string[] = [];
    const unsubFirst = db.onChange((d) => first.push(d._id));
    const unsubSecond = db.onChange((d) => second.push(d._id));
    await db.putFile(makeNoteDoc("a.md", "hi", { mtime: 1, ctime: 1 }));
    await new Promise((r) => setTimeout(r, 100));
    expect(first).toContain("f:a.md");
    expect(second).toContain("f:a.md");

    unsubFirst();
    await db.putFile(makeNoteDoc("b.md", "hi", { mtime: 1, ctime: 1 }));
    await new Promise((r) => setTimeout(r, 100));
    unsubSecond();
    expect(first).not.toContain("f:b.md");
    expect(second).toContain("f:b.md");
  });

  // A format 2 reader ignores ids without a known prefix. This hides the v1
  // docs, whose id is the bare path, and keeps a new prefix additive.
  describe("docs it does not read", () => {
    const v1Doc = {
      _id: "a.md", type: "note", path: "a.md", content: "v1",
      mtime: 1, ctime: 1, size: 2,
    };
    const unknownPrefix = { ...v1Doc, _id: "x:a.md" };
    const unknownFormat = { ...v1Doc, _id: "f:c.md", path: "c.md", format: 3 };
    const noFormat = { ...v1Doc, _id: "f:d.md", path: "d.md" };

    async function seeded() {
      const pouch = createMemoryPouch();
      const db = new LocalDatabase(pouch);
      for (const doc of [v1Doc, unknownPrefix, unknownFormat, noFormat]) await pouch.put(doc);
      return { pouch, db };
    }

    it("getFile returns null for a v1 id, an unknown prefix or an unknown format", async () => {
      const { db } = await seeded();
      expect(await db.getFile("a.md")).toBeNull();
      expect(await db.getFile("x:a.md")).toBeNull();
      expect(await db.getFile("f:c.md")).toBeNull();
      expect(await db.getFile("f:d.md")).toBeNull();
    });

    it("allFiles returns only format 2 file docs", async () => {
      const { db } = await seeded();
      await db.putFile(makeNoteDoc("b.md", "v2", { mtime: 1, ctime: 1 }));
      expect((await db.allFiles()).map((d) => d._id)).toEqual(["f:b.md"]);
    });

    it("onChange does not fire for them", async () => {
      const { pouch, db } = await seeded();
      const seen: string[] = [];
      const unsub = db.onChange((d) => seen.push(d._id));
      await pouch.put({ ...v1Doc, _id: "e.md", path: "e.md" });
      await pouch.put({ ...unknownPrefix, _id: "x:e.md" });
      await pouch.put({ ...unknownFormat, _id: "f:e.md", path: "e.md" });
      await db.putFile(makeNoteDoc("b.md", "v2", { mtime: 1, ctime: 1 }));
      await new Promise((r) => setTimeout(r, 100));
      unsub();
      expect(seen).toEqual(["f:b.md"]);
    });

    it("putFile and deleteFile do not touch the v1 doc of the same path", async () => {
      const { pouch, db } = await seeded();
      await db.putFile(makeNoteDoc("a.md", "v2", { mtime: 2, ctime: 1 }));
      await db.deleteFile("f:a.md");
      expect((await pouch.get<{ content: string }>("a.md")).content).toBe("v1");
    });
  });

  // Folder fan-out reads one allDocs key range instead of every doc.
  describe("filesUnder", () => {
    it("returns the docs under a folder, at any depth", async () => {
      const db = new LocalDatabase(createMemoryPouch());
      for (const p of ["notes/a.md", "notes/sub/b.md", "other/c.md"]) {
        await db.putFile(makeNoteDoc(p, "x", { mtime: 1, ctime: 1 }));
      }
      expect((await db.filesUnder("notes")).map((d) => d.path)).toEqual([
        "notes/a.md", "notes/sub/b.md",
      ]);
    });

    it("does not match a sibling folder or file with the same name prefix", async () => {
      const db = new LocalDatabase(createMemoryPouch());
      for (const p of ["notes/a.md", "notes2/b.md", "notes.md", "notes-old/c.md", "notesé/d.md"]) {
        await db.putFile(makeNoteDoc(p, "x", { mtime: 1, ctime: 1 }));
      }
      expect((await db.filesUnder("notes")).map((d) => d.path)).toEqual(["notes/a.md"]);
    });

    it("accepts a trailing slash and an _-prefixed folder", async () => {
      const db = new LocalDatabase(createMemoryPouch());
      await db.putFile(makeNoteDoc("_templates/daily.md", "x", { mtime: 1, ctime: 1 }));
      expect((await db.filesUnder("_templates/")).map((d) => d.path)).toEqual([
        "_templates/daily.md",
      ]);
    });

    it("includes tombstones and skips docs it does not read", async () => {
      const pouch = createMemoryPouch();
      const db = new LocalDatabase(pouch);
      await db.putFile(makeNoteDoc("notes/a.md", "x", { mtime: 1, ctime: 1 }));
      await db.deleteFile("f:notes/a.md");
      await pouch.put({ _id: "f:notes/old.md", type: "note", path: "notes/old.md", content: "", mtime: 1, ctime: 1, size: 0 });
      const docs = await db.filesUnder("notes");
      expect(docs.map((d) => [d.path, d.deleted])).toEqual([["notes/a.md", true]]);
    });
  });

  it("deleteFile writes a format 2 tombstone", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    await db.putFile(makeNoteDoc("a.md", "hi", { mtime: 1, ctime: 1 }));
    await db.deleteFile("f:a.md");
    const got = await db.getFile("f:a.md");
    expect(got).toMatchObject({ format: 2, path: "a.md", deleted: true, content: "", size: 0 });
  });
});
