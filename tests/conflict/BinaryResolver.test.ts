// tests/conflict/BinaryResolver.test.ts
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { chunkFileDoc } from "../../src/model/ChunkDoc";
import { FileDoc, makeBinaryDoc } from "../../src/model/FileDoc";
import { sha256Hex } from "../../src/model/sha256";
import { conflictSiblingPath } from "../../src/conflict/binaryConflicts";
import { createMemoryPouch } from "../helpers/pouch";
import { EventedVault, fakeDevice } from "../helpers/fakeDevice";

const T = Date.UTC(2026, 11, 25, 10, 0, 0);
const PATH = "img/p.png";
const ID = `f:${PATH}`;

// A chunked binary leaf with a fixed revision id, and its chunks.
async function binary(bytes: number[], mtime: number, rev: string, path = PATH) {
  const { file, chunks } = await chunkFileDoc(
    makeBinaryDoc(path, new Uint8Array(bytes), { mtime, ctime: 1 }),
    sha256Hex
  );
  return { doc: { ...file, _rev: rev } as FileDoc, chunks };
}

// Leaf revisions of one id, as replication from two devices makes them. With
// equal depth, the higher hash is PouchDB's winner: "1-bbb" beats "1-aaa".
async function conflict(pouch: PouchDB.Database, docs: object[]): Promise<void> {
  await pouch.bulkDocs(docs as never, { new_edits: false });
}

type Leaf = { _rev: string; _deleted?: boolean; mtime?: number; children?: string[]; _revisions?: { ids: string[] } };

async function leaves(pouch: PouchDB.Database, id: string): Promise<Leaf[]> {
  const open = (await pouch.get(id, { open_revs: "all", revs: true })) as unknown as Array<{ ok?: Leaf }>;
  return open.flatMap((r) => (r.ok ? [r.ok] : []));
}

const bytesOf = (b: ArrayBuffer) => [...new Uint8Array(b)];
const settle = () => new Promise((r) => setTimeout(r, 150));

let info: ReturnType<typeof vi.spyOn>;
let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  info = vi.spyOn(console, "info").mockImplementation(() => undefined);
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  info.mockRestore();
  warn.mockRestore();
});

describe("BinaryResolver", () => {
  it("keeps PouchDB's winner when it has the highest mtime, and saves the loser as a sibling file", async () => {
    const pouch = createMemoryPouch();
    const a = await binary([1, 2, 3], T, "1-aaa");
    const b = await binary([4, 5, 6], T + 60_000, "1-bbb");
    await pouch.bulkDocs([...a.chunks, ...b.chunks]);
    await conflict(pouch, [a.doc, b.doc]);
    const dev = fakeDevice(pouch);
    await dev.start();

    const sibling = "img/p (conflict 2026-12-25 100000).png";
    await vi.waitFor(async () => {
      expect(dev.resolver.count).toBe(0);
      expect(await dev.vault.exists(sibling)).toBe(true);
    });
    expect(bytesOf(await dev.vault.readBinary(sibling))).toEqual([1, 2, 3]);
    const winner = await dev.db.getFile(ID);
    expect(winner?._rev).toBe("1-bbb");
    // The losing leaf ends in a tombstone.
    const all = await leaves(pouch, ID);
    expect(all.filter((l) => !l._deleted).map((l) => l._rev)).toEqual(["1-bbb"]);
    const dead = all.filter((l) => l._deleted);
    expect(dead).toHaveLength(1);
    expect(dead[0]._revisions?.ids[1]).toBe("aaa");
    // The watcher syncs the sibling file as a new file.
    await vi.waitFor(async () => expect((await dev.db.getFile(`f:${sibling}`))?.size).toBe(3));
    expect(info).toHaveBeenCalledWith(expect.stringContaining(sibling));
    expect(info.mock.calls.flat().join(" ")).toContain(String(T + 60_000));
    expect(dev.errors).toEqual([]);
    dev.stop();
  });

  it("writes the mtime winner on top of PouchDB's winner when they differ", async () => {
    const pouch = createMemoryPouch();
    const a = await binary([1, 2, 3], T + 60_000, "1-aaa");
    const b = await binary([4, 5, 6], T, "1-bbb");
    await pouch.bulkDocs([...a.chunks, ...b.chunks]);
    await conflict(pouch, [a.doc, b.doc]);
    const dev = fakeDevice(pouch);
    await dev.start();

    const sibling = "img/p (conflict 2026-12-25 100000).png";
    await vi.waitFor(async () => {
      expect(dev.resolver.count).toBe(0);
      expect(bytesOf(await dev.vault.readBinary(PATH))).toEqual([1, 2, 3]);
    });
    expect(bytesOf(await dev.vault.readBinary(sibling))).toEqual([4, 5, 6]);
    const winner = await dev.db.getFile(ID);
    expect(winner?.mtime).toBe(T + 60_000);
    expect(winner?.children).toEqual(a.doc.children);
    expect(winner?._rev?.startsWith("2-")).toBe(true);
    const all = await leaves(pouch, ID);
    expect(all.filter((l) => !l._deleted)).toHaveLength(1);
    expect(all.filter((l) => l._deleted).map((l) => l._revisions?.ids[1])).toEqual(["aaa"]);
    expect(dev.errors).toEqual([]);
    dev.stop();
  });

  it("writes no sibling file when the loser has the same content", async () => {
    const pouch = createMemoryPouch();
    const a = await binary([7, 7, 7], T, "1-aaa");
    const b = await binary([7, 7, 7], T + 1000, "1-bbb");
    await pouch.bulkDocs(a.chunks);
    await conflict(pouch, [a.doc, b.doc]);
    const dev = fakeDevice(pouch);
    await dev.start();

    await vi.waitFor(() => expect(dev.resolver.count).toBe(0));
    await settle();
    expect((await dev.vault.listFiles()).filter((p) => p.includes("(conflict"))).toEqual([]);
    expect((await leaves(pouch, ID)).filter((l) => !l._deleted)).toHaveLength(1);
    expect(dev.errors).toEqual([]);
    dev.stop();
  });

  it("adds a number to the sibling name when that path holds other content", async () => {
    const pouch = createMemoryPouch();
    const a = await binary([1, 2, 3], T, "1-aaa");
    const b = await binary([4, 5, 6], T + 1000, "1-bbb");
    await pouch.bulkDocs([...a.chunks, ...b.chunks]);
    await conflict(pouch, [a.doc, b.doc]);
    const vault = new EventedVault();
    await vault.writeBinary(conflictSiblingPath(PATH, T), new Uint8Array([9]).buffer);
    const dev = fakeDevice(pouch, vault);
    await dev.start();

    await vi.waitFor(() => expect(dev.resolver.count).toBe(0));
    expect(bytesOf(await vault.readBinary(conflictSiblingPath(PATH, T)))).toEqual([9]);
    expect(bytesOf(await vault.readBinary(conflictSiblingPath(PATH, T, 2)))).toEqual([1, 2, 3]);
    dev.stop();
  });

  it("keeps the conflict and removes nothing when the sibling write fails", async () => {
    class FailingVault extends EventedVault {
      override async writeBinary(path: string, data: ArrayBuffer): Promise<void> {
        if (path.includes("(conflict")) throw new Error("disk full");
        await super.writeBinary(path, data);
      }
    }
    const pouch = createMemoryPouch();
    const a = await binary([1, 2, 3], T + 60_000, "1-aaa");
    const b = await binary([4, 5, 6], T, "1-bbb");
    await pouch.bulkDocs([...a.chunks, ...b.chunks]);
    await conflict(pouch, [a.doc, b.doc]);
    const dev = fakeDevice(pouch, new FailingVault());
    await dev.start();

    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringContaining("disk full")));
    await settle();
    expect(dev.resolver.count).toBe(1);
    const all = await leaves(pouch, ID);
    expect(all.map((l) => [l._rev, !!l._deleted]).sort()).toEqual([
      ["1-aaa", false],
      ["1-bbb", false],
    ]);
    expect(info).not.toHaveBeenCalled();
    dev.stop();
  });

  it("waits for the loser's chunks, then resolves when they arrive", async () => {
    const pouch = createMemoryPouch();
    const a = await binary([1, 2, 3], T, "1-aaa");
    const b = await binary([4, 5, 6], T + 60_000, "1-bbb");
    await pouch.bulkDocs(b.chunks);
    await conflict(pouch, [a.doc, b.doc]);
    const dev = fakeDevice(pouch);
    await dev.start();

    await settle();
    expect(dev.resolver.count).toBe(1);
    expect((await leaves(pouch, ID)).filter((l) => !l._deleted)).toHaveLength(2);
    expect((await dev.vault.listFiles()).filter((p) => p.includes("(conflict"))).toEqual([]);

    await pouch.bulkDocs(a.chunks);
    await vi.waitFor(() => expect(dev.resolver.count).toBe(0));
    expect(bytesOf(await dev.vault.readBinary(conflictSiblingPath(PATH, T)))).toEqual([1, 2, 3]);
    expect(dev.errors).toEqual([]);
    dev.stop();
  });

  it("resolves at the next start when the chunks came while it was stopped", async () => {
    const pouch = createMemoryPouch();
    const a = await binary([1, 2, 3], T, "1-aaa");
    const b = await binary([4, 5, 6], T + 60_000, "1-bbb");
    await pouch.bulkDocs(b.chunks);
    await conflict(pouch, [a.doc, b.doc]);
    const first = fakeDevice(pouch);
    await first.start();
    await settle();
    first.stop();
    expect(first.resolver.count).toBe(1);

    await pouch.bulkDocs(a.chunks);
    const second = fakeDevice(pouch, first.vault);
    await second.start();
    await vi.waitFor(() => expect(second.resolver.count).toBe(0));
    expect(bytesOf(await second.vault.readBinary(conflictSiblingPath(PATH, T)))).toEqual([1, 2, 3]);
    second.stop();
  });

  it("keeps the edit when the winning leaf is a delete", async () => {
    const pouch = createMemoryPouch();
    const edit = await binary([1, 2, 3], T, "1-aaa");
    const del = {
      _id: ID,
      _rev: "1-bbb",
      type: "binary",
      format: 2,
      path: PATH,
      mtime: T + 60_000,
      ctime: 1,
      size: 0,
      deleted: true,
      content: "",
    };
    await pouch.bulkDocs(edit.chunks);
    await conflict(pouch, [edit.doc, del]);
    const dev = fakeDevice(pouch);
    await dev.start();

    await vi.waitFor(async () => {
      expect(dev.resolver.count).toBe(0);
      expect(await dev.vault.exists(PATH)).toBe(true);
    });
    expect(bytesOf(await dev.vault.readBinary(PATH))).toEqual([1, 2, 3]);
    const winner = await dev.db.getFile(ID);
    expect(winner?.deleted).toBeUndefined();
    expect(winner?.children).toEqual(edit.doc.children);
    expect((await dev.vault.listFiles()).filter((p) => p.includes("(conflict"))).toEqual([]);
    expect(dev.errors).toEqual([]);
    dev.stop();
  });

  it("converges on two devices that resolve the same conflict, with one sibling file", async () => {
    const pouchA = createMemoryPouch();
    const pouchB = createMemoryPouch();
    const a = await binary([1, 2, 3], T + 60_000, "1-aaa");
    const b = await binary([4, 5, 6], T, "1-bbb");
    for (const pouch of [pouchA, pouchB]) {
      await pouch.bulkDocs([...a.chunks, ...b.chunks]);
      await conflict(pouch, [a.doc, b.doc]);
    }
    // Different clocks: each device's sibling doc gets another mtime, so the two
    // sibling docs conflict and must resolve by equal content.
    const vaultA = new EventedVault();
    const vaultB = new EventedVault();
    vaultA.now = T + 100_000;
    vaultB.now = T + 200_000;
    const devA = fakeDevice(pouchA, vaultA);
    const devB = fakeDevice(pouchB, vaultB);
    await devA.start();
    await devB.start();
    await vi.waitFor(() => expect(devA.resolver.count + devB.resolver.count).toBe(0));

    const sync = pouchA.sync(pouchB, { live: true, retry: true });
    const sibling = conflictSiblingPath(PATH, T);
    const state = async (dev: ReturnType<typeof fakeDevice>) => ({
      winner: (await dev.db.getFile(ID))?._rev,
      siblingRev: (await dev.db.getFile(`f:${sibling}`))?._rev,
      conflicts: (await dev.db.conflictedFiles()).map((d) => d.path),
      files: (await dev.vault.listFiles()).sort(),
    });
    try {
      await vi.waitFor(
        async () => {
          const sa = await state(devA);
          const sb = await state(devB);
          expect(sa.conflicts).toEqual([]);
          expect(sa).toEqual(sb);
          expect(sa.siblingRev).toBeDefined();
          expect(sa.files).toEqual([sibling, PATH].sort());
        },
        { timeout: 5000 }
      );
    } finally {
      sync.cancel();
    }
    // The two sibling docs conflicted and resolved by equal content, with no new sibling.
    const logged: string[] = info.mock.calls.flat().map(String);
    expect(logged.some((m) => m.includes(`conflict on ${sibling}: kept mtime ${T + 200_000}`))).toBe(true);
    expect(logged.some((m) => m.includes("(conflict 2026-12-25 100000) 2"))).toBe(false);
    for (const dev of [devA, devB]) {
      expect(bytesOf(await dev.vault.readBinary(PATH))).toEqual([1, 2, 3]);
      expect(bytesOf(await dev.vault.readBinary(sibling))).toEqual([4, 5, 6]);
      expect((await leaves(dev === devA ? pouchA : pouchB, ID)).filter((l) => !l._deleted)).toHaveLength(1);
      expect(dev.errors).toEqual([]);
      dev.stop();
    }
  });

  it("does not touch a note conflict", async () => {
    const pouch = createMemoryPouch();
    const base = { _id: "f:a.md", type: "note", format: 2, path: "a.md", ctime: 1 };
    await conflict(pouch, [
      { ...base, _rev: "1-aaa", mtime: T + 60_000, content: "from A", size: 6 },
      { ...base, _rev: "1-bbb", mtime: T, content: "from B", size: 6 },
    ]);
    const dev = fakeDevice(pouch);
    await dev.start();
    await settle();

    expect(dev.resolver.conflicts().get("a.md")).toEqual(["1-aaa"]);
    const all = await leaves(pouch, "f:a.md");
    expect(all.map((l) => [l._rev, !!l._deleted]).sort()).toEqual([
      ["1-aaa", false],
      ["1-bbb", false],
    ]);
    expect(await dev.vault.listFiles()).toEqual([]);
    dev.stop();
  });
});
