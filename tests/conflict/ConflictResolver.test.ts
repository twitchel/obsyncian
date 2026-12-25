// tests/conflict/ConflictResolver.test.ts
import { describe, it, expect, vi } from "vitest";
import { ConflictResolver, conflictNoticeText } from "../../src/conflict/ConflictResolver";
import { LocalDatabase } from "../../src/db/LocalDatabase";
import { createMemoryPouch } from "../helpers/pouch";

// Two leaf revisions of one id, as replication from two devices makes them.
// "1-bbb" wins: the higher hash wins a tie in depth.
function noteRevs(path: string, extra: Record<string, unknown> = {}) {
  const base = { _id: `f:${path}`, type: "note", format: 2, path, mtime: 1, ctime: 1, ...extra };
  return [
    { ...base, _rev: "1-aaa", content: "from A", size: 6 },
    { ...base, _rev: "1-bbb", content: "from B", size: 6 },
  ];
}

async function conflict(pouch: PouchDB.Database, docs: Array<Record<string, unknown>>): Promise<void> {
  await pouch.bulkDocs(docs as never, { new_edits: false });
}

function setup() {
  const pouch = createMemoryPouch();
  const resolver = new ConflictResolver(new LocalDatabase(pouch));
  return { pouch, resolver };
}

describe("conflictNoticeText", () => {
  it("says there is no conflict for an empty queue", () => {
    expect(conflictNoticeText([])).toBe("No conflicts");
  });

  it("lists the paths, and counts those it does not list", () => {
    expect(conflictNoticeText(["a.md"])).toBe("1 conflict:\na.md");
    expect(conflictNoticeText(["a", "b", "c", "d", "e", "f", "g"])).toBe(
      "7 conflicts:\na\nb\nc\nd\ne\n… and 2 more"
    );
  });
});

describe("ConflictResolver", () => {
  it("finds a conflict that exists at start-up", async () => {
    const { pouch, resolver } = setup();
    await conflict(pouch, noteRevs("a.md"));
    await resolver.start();
    expect(resolver.count).toBe(1);
    expect(resolver.conflicts().get("a.md")).toEqual(["1-aaa"]);
    resolver.stop();
  });

  it("finds a conflict that a change brings", async () => {
    const { pouch, resolver } = setup();
    await resolver.start();
    expect(resolver.count).toBe(0);
    await conflict(pouch, noteRevs("b.md"));
    await vi.waitFor(() => expect(resolver.count).toBe(1));
    expect(resolver.conflicts().get("b.md")).toEqual(["1-aaa"]);
    resolver.stop();
  });

  it("emits an event on each change of the queue", async () => {
    const { pouch, resolver } = setup();
    const seen: number[] = [];
    resolver.onChange((c) => seen.push(c.size));
    await resolver.start();
    await conflict(pouch, noteRevs("c.md"));
    await vi.waitFor(() => expect(seen).toEqual([1]));
    await pouch.remove("f:c.md", "1-aaa");
    await vi.waitFor(() => expect(seen).toEqual([1, 0]));
    resolver.stop();
  });

  it("removes an entry when the conflict goes away", async () => {
    const { pouch, resolver } = setup();
    await conflict(pouch, noteRevs("d.md"));
    await resolver.start();
    expect(resolver.count).toBe(1);
    await pouch.remove("f:d.md", "1-aaa");
    await vi.waitFor(() => expect(resolver.count).toBe(0));
    resolver.stop();
  });

  it("ignores chunk docs, the vault doc and docs that are not format 2", async () => {
    const { pouch, resolver } = setup();
    const others = [
      { _id: "h:abc", _rev: "1-aaa", data: "x" },
      { _id: "h:abc", _rev: "1-bbb", data: "x" },
      { _id: "m:vault", _rev: "1-aaa", type: "meta", format: 2 },
      { _id: "m:vault", _rev: "1-bbb", type: "meta", format: 2 },
      ...noteRevs("old.md", { format: 1 }),
    ];
    await conflict(pouch, others);
    await resolver.start();
    expect(resolver.count).toBe(0);
    await conflict(pouch, [
      { _id: "h:def", _rev: "1-aaa", data: "y" },
      { _id: "h:def", _rev: "1-bbb", data: "y" },
      ...noteRevs("old2.md", { format: 1 }),
    ]);
    await new Promise((r) => setTimeout(r, 100));
    expect(resolver.count).toBe(0);
    resolver.stop();
  });

  it("drops a doc with a bad path", async () => {
    const { pouch, resolver } = setup();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await conflict(pouch, noteRevs("../escape.md"));
    await conflict(pouch, noteRevs("ok.md", { path: "other.md" }));
    await conflict(pouch, noteRevs(".obsidian/x.md"));
    await resolver.start();
    expect(resolver.count).toBe(0);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
    resolver.stop();
  });

  it("does not delete or change any revision", async () => {
    const { pouch, resolver } = setup();
    await conflict(pouch, noteRevs("e.md"));
    await resolver.start();
    resolver.stop();
    type Open = { ok?: { _rev: string; _deleted?: boolean; content: string } };
    const open = (await pouch.get("f:e.md", { open_revs: "all" })) as unknown as Open[];
    const revs = open.map((r) => [r.ok?._rev, r.ok?._deleted, r.ok?.content]).sort();
    expect(revs).toEqual([
      ["1-aaa", undefined, "from A"],
      ["1-bbb", undefined, "from B"],
    ]);
    expect((await pouch.get("f:e.md", { conflicts: true }))._conflicts).toEqual(["1-aaa"]);
  });

  it("stops the feed on stop", async () => {
    const { pouch, resolver } = setup();
    await resolver.start();
    resolver.stop();
    await conflict(pouch, noteRevs("f.md"));
    await new Promise((r) => setTimeout(r, 100));
    expect(resolver.count).toBe(0);
  });
});
