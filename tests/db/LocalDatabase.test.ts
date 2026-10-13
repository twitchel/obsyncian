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
    const got = await db.getFile("a.md");
    expect(["one", "two"]).toContain(got?.content);
  });

  // Copilot review: retrying a lost 409 re-read the winner's rev and then wrote
  // the loser's older payload over it, so the newer edit was still lost.
  it("a conflict retry does not overwrite a newer document", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    await db.putFile(makeNoteDoc("a.md", "base", { mtime: 1, ctime: 1 }));
    await db.putFile(makeNoteDoc("a.md", "newer", { mtime: 50, ctime: 1 }));

    await db.putFile(makeNoteDoc("a.md", "older", { mtime: 2, ctime: 1 }));

    const got = await db.getFile("a.md");
    expect(got?.content).toBe("newer");
    expect(got?.mtime).toBe(50);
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
});
