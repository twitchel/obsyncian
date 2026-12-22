// tests/sync/migrate.test.ts
import { describe, it, expect } from "vitest";
import {
  CLAIM_STALE_MS,
  MetaDoc,
  MigrationError,
  claimVault,
  loadDeviceId,
  migrateVault,
  readMeta,
  v2FromV1,
  writeV2Docs,
} from "../../src/sync/migrate";
import { makeNoteDoc } from "../../src/model/FileDoc";
import { LocalDatabase } from "../../src/db/LocalDatabase";
import { createMemoryPouch } from "../helpers/pouch";
import { guardLogsAgainst } from "../helpers/noSecretInLogs";

const TOKEN = "vvt_cred1_s3cretvalue";

// A v1 note as 0.2.0 wrote it: the bare path is the id.
const v1 = (path: string, content: string, over: object = {}) => ({
  _id: path,
  type: "note",
  path,
  content,
  mtime: 10,
  ctime: 5,
  size: content.length,
  ...over,
});

async function revs(db: PouchDB.Database): Promise<Record<string, string>> {
  const res = await db.allDocs();
  return Object.fromEntries(res.rows.map((r) => [r.id, r.value.rev]));
}

describe("v2FromV1", () => {
  const logs = guardLogsAgainst(TOKEN);

  it("builds the v2 doc with the makeNoteDoc key order and values from the v1 doc", () => {
    const doc = v2FromV1(v1("a/b.md", "héllo"));
    expect(doc).toEqual(makeNoteDoc("a/b.md", "héllo", { mtime: 10, ctime: 5 }));
    expect(Object.keys(doc!)).toEqual(Object.keys(makeNoteDoc("a/b.md", "héllo", { mtime: 10, ctime: 5 })));
    expect(doc!.size).toBe(6);
  });

  it("turns a v1 tombstone into a v2 tombstone", () => {
    const doc = v2FromV1(v1("gone.md", "", { deleted: true, mtime: 99, size: 0 }));
    expect(doc).toEqual({
      _id: "f:gone.md",
      type: "note",
      format: 2,
      path: "gone.md",
      mtime: 99,
      ctime: 5,
      size: 0,
      deleted: true,
      content: "",
    });
    expect(Object.keys(doc!)).not.toContain("_rev");
  });

  it("gives a tombstone empty content even when the v1 doc kept some", () => {
    const doc = v2FromV1(v1("gone.md", "left over", { deleted: true }));
    expect(doc?.content).toBe("");
    expect(doc?.size).toBe(0);
  });

  it.each([
    ["a v2 file doc", makeNoteDoc("a.md", "x", { mtime: 1, ctime: 1 })],
    ["the meta doc", { _id: "m:vault", type: "meta", format: 1 }],
    ["a chunk doc", { _id: "h:abc", type: "chunk", data: "x" }],
    ["a doc that is not a note", { _id: "x.md", type: "other", path: "x.md" }],
    ["null", null],
  ])("ignores %s without a log", (_name, doc) => {
    expect(v2FromV1(doc)).toBeNull();
    expect(logs.warn).not.toHaveBeenCalled();
  });

  it.each([
    ["a traversal path", v1("../evil.md", "x")],
    ["a dot-folder path", v1(".obsidian/x.md", "x")],
    ["a path that differs from the id", { ...v1("a.md", "x"), path: "b.md" }],
    ["a path that is not canonical", v1("a//b.md", "x")],
  ])("drops and logs %s", (_name, doc) => {
    expect(v2FromV1(doc)).toBeNull();
    expect(logs.warn).toHaveBeenCalledTimes(1);
    expect(String(logs.warn.mock.calls[0][0])).toMatch(/path rule/);
  });

  it.each([
    ["no content", { content: undefined }],
    ["a string mtime", { mtime: "10" }],
    ["no ctime", { ctime: undefined }],
  ])("drops and logs a v1 doc with %s", (_name, over) => {
    expect(v2FromV1(v1("a.md", "x", over))).toBeNull();
    expect(logs.warn).toHaveBeenCalledTimes(1);
  });
});

describe("writeV2Docs", () => {
  guardLogsAgainst(TOKEN);

  it("writes one v2 doc for each v1 note and leaves the v1 docs unchanged", async () => {
    const local = createMemoryPouch();
    await local.bulkDocs([v1("a.md", "A"), v1("dir/t.md", "T"), v1("gone.md", "", { deleted: true })]);
    const before = await local.allDocs({ include_docs: true, keys: ["a.md", "dir/t.md", "gone.md"] });

    expect(await writeV2Docs(local)).toBe(3);

    expect(((await local.get("f:a.md")) as unknown as { content: string }).content).toBe("A");
    expect(((await local.get("f:dir/t.md")) as unknown as { path: string }).path).toBe("dir/t.md");
    expect(((await local.get("f:gone.md")) as unknown as { deleted: boolean }).deleted).toBe(true);
    const after = await local.allDocs({ include_docs: true, keys: ["a.md", "dir/t.md", "gone.md"] });
    expect(after.rows).toEqual(before.rows);
  });

  it("changes nothing when it runs a second time", async () => {
    const local = createMemoryPouch();
    await local.bulkDocs([v1("a.md", "A"), v1("b.md", "B")]);
    await writeV2Docs(local);
    const seq = (await local.info()).update_seq;
    const first = await revs(local);

    expect(await writeV2Docs(local)).toBe(0);

    expect((await local.info()).update_seq).toBe(seq);
    expect(await revs(local)).toEqual(first);
  });

  it("skips a v1 doc whose f: id exists", async () => {
    const local = createMemoryPouch();
    const newer = makeNoteDoc("a.md", "newer", { mtime: 50, ctime: 5 });
    await local.bulkDocs([v1("a.md", "old"), newer]);

    expect(await writeV2Docs(local)).toBe(0);
    expect(((await local.get("f:a.md")) as unknown as { content: string }).content).toBe("newer");
  });

  it("reads past one page of docs", async () => {
    const local = createMemoryPouch();
    const docs = Array.from({ length: 250 }, (_, i) => v1(`n${String(i).padStart(3, "0")}.md`, `c${i}`));
    await local.bulkDocs(docs);

    expect(await writeV2Docs(local)).toBe(250);
    expect((await local.allDocs({ startkey: "f:", endkey: "f;" })).rows).toHaveLength(250);
  });

  it("gives equal revisions on two devices for the same v1 docs", async () => {
    const a = createMemoryPouch();
    const b = createMemoryPouch();
    const docs = [v1("a.md", "A"), v1("x/y.md", "Y"), v1("gone.md", "", { deleted: true })];
    await a.bulkDocs(docs);
    await b.bulkDocs(docs);
    await writeV2Docs(a);
    await writeV2Docs(b);

    const ra = await revs(a);
    const rb = await revs(b);
    for (const id of ["f:a.md", "f:x/y.md", "f:gone.md"]) {
      expect(ra[id]).toBeDefined();
      expect(ra[id]).toBe(rb[id]);
    }
  });
});

describe("writeV2Docs with large notes", () => {
  guardLogsAgainst(TOKEN);
  const LIMIT = 256 * 1024;

  it("stores a note over 256 KiB as chunks that read back whole", async () => {
    const local = createMemoryPouch();
    const content = "a".repeat(LIMIT + 1);
    await local.bulkDocs([v1("big.md", content)]);

    expect(await writeV2Docs(local)).toBe(1);

    const file = (await local.get("f:big.md")) as unknown as { children?: string[]; content?: string; size: number };
    expect(file.content).toBeUndefined();
    expect(file.children!.length).toBeGreaterThan(1);
    const chunks = await local.allDocs({ keys: file.children! });
    expect(chunks.rows.every((r) => !("error" in r))).toBe(true);
    const read = await new LocalDatabase(local).readChildren(file.children!, file.size);
    expect(read).toEqual({ ok: true, data: content });
  });

  it("gives equal revisions on two devices for a large note", async () => {
    const a = createMemoryPouch();
    const b = createMemoryPouch();
    const docs = [v1("big.md", "é".repeat(LIMIT))];
    await a.bulkDocs(docs);
    await b.bulkDocs(docs);
    await writeV2Docs(a);
    await writeV2Docs(b);

    const ra = await revs(a);
    const rb = await revs(b);
    expect(ra["f:big.md"]).toBeDefined();
    expect(ra).toEqual(rb);
  });

  it("keeps a note of exactly 256 KiB inline", async () => {
    const local = createMemoryPouch();
    await local.bulkDocs([v1("edge.md", "a".repeat(LIMIT))]);
    await writeV2Docs(local);

    const file = (await local.get("f:edge.md")) as unknown as { children?: string[]; content?: string };
    expect(file.children).toBeUndefined();
    expect(file.content).toHaveLength(LIMIT);
  });

  it("skips chunks that exist and does not rewrite the file doc", async () => {
    const local = createMemoryPouch();
    await local.bulkDocs([v1("big.md", "a".repeat(LIMIT + 1))]);
    await writeV2Docs(local);
    const first = await revs(local);
    expect(await writeV2Docs(local)).toBe(0);
    expect(await revs(local)).toEqual(first);
  });
});

describe("readMeta", () => {
  it("returns null when the doc is missing", async () => {
    expect(await readMeta(createMemoryPouch())).toBeNull();
  });

  it("returns null when the doc is deleted", async () => {
    const db = createMemoryPouch();
    const res = await db.put({ _id: "m:vault", type: "meta", format: 1, encrypted: false, encryption: null });
    await db.remove("m:vault", res.rev);
    expect(await readMeta(db)).toBeNull();
  });

  it("returns the doc", async () => {
    const db = createMemoryPouch();
    await db.put({ _id: "m:vault", type: "meta", format: 2, encrypted: false, encryption: null });
    expect((await readMeta(db))?.format).toBe(2);
  });

  it("throws when the vault itself is missing", async () => {
    const db = {
      get: async () => {
        throw Object.assign(new Error("x"), { status: 404, reason: "Database does not exist." });
      },
    } as unknown as PouchDB.Database;
    await expect(readMeta(db)).rejects.toMatchObject({ status: 404 });
  });
});

describe("claimVault", () => {
  const NOW = 1_000_000_000;
  const clock = (t: number) => () => t;
  const claimMeta = (device: string, startedAt: number): MetaDoc => ({
    _id: "m:vault",
    type: "meta",
    format: 1,
    encrypted: false,
    encryption: null,
    migration: { to: 2, device, startedAt },
  });

  it("creates the claim when the remote has no meta doc", async () => {
    const remote = createMemoryPouch();
    const result = await claimVault(remote, null, "dev-a", clock(NOW));
    expect(result.kind).toBe("held");
    const meta = await remote.get("m:vault");
    expect(meta).toMatchObject({
      type: "meta",
      format: 1,
      encrypted: false,
      encryption: null,
      migration: { to: 2, device: "dev-a", startedAt: NOW },
    });
    expect(result.kind === "held" && result.rev).toBe(meta._rev);
  });

  it("lets one of two devices win a claim at the same time; the other gets 409, then waits", async () => {
    const remote = createMemoryPouch();
    const results = await Promise.all([
      claimVault(remote, null, "dev-a", clock(NOW)),
      claimVault(remote, null, "dev-b", clock(NOW)),
    ]);
    expect(results.map((r) => r.kind).sort()).toEqual(["held", "lost"]);

    const loser = results[0].kind === "lost" ? "dev-a" : "dev-b";
    const again = await claimVault(remote, await readMeta(remote), loser, clock(NOW + 1000));
    expect(again.kind).toBe("busy");
  });

  it("does not write while another device holds a live claim", async () => {
    const remote = createMemoryPouch();
    await remote.put(claimMeta("dev-a", NOW - 60_000));
    const before = (await remote.get("m:vault"))._rev;

    expect((await claimVault(remote, await readMeta(remote), "dev-b", clock(NOW))).kind).toBe("busy");
    expect((await remote.get("m:vault"))._rev).toBe(before);
  });

  it("takes over a claim older than 15 minutes", async () => {
    const remote = createMemoryPouch();
    await remote.put(claimMeta("dev-a", NOW - CLAIM_STALE_MS - 1));

    expect((await claimVault(remote, await readMeta(remote), "dev-b", clock(NOW))).kind).toBe("held");
    expect((await readMeta(remote))?.migration).toEqual({ to: 2, device: "dev-b", startedAt: NOW });
  });

  it("lets only one of two devices take over a stale claim", async () => {
    const remote = createMemoryPouch();
    await remote.put(claimMeta("dev-a", NOW - CLAIM_STALE_MS - 1));
    const stale = await readMeta(remote);

    const results = await Promise.all([
      claimVault(remote, stale, "dev-b", clock(NOW)),
      claimVault(remote, stale, "dev-c", clock(NOW)),
    ]);
    expect(results.map((r) => r.kind).sort()).toEqual(["held", "lost"]);
    const winner = results[0].kind === "held" ? "dev-b" : "dev-c";
    expect((await readMeta(remote))?.migration?.device).toBe(winner);
  });

  it("takes over a claim that starts more than 15 minutes in the future", async () => {
    const remote = createMemoryPouch();
    await remote.put(claimMeta("dev-a", NOW + CLAIM_STALE_MS + 1));
    expect((await claimVault(remote, await readMeta(remote), "dev-b", clock(NOW))).kind).toBe("held");
  });

  it("resumes its own claim with a new start time", async () => {
    const remote = createMemoryPouch();
    await remote.put(claimMeta("dev-a", NOW - 60_000));

    expect((await claimVault(remote, await readMeta(remote), "dev-a", clock(NOW))).kind).toBe("held");
    expect((await readMeta(remote))?.migration?.startedAt).toBe(NOW);
  });

  it("claims a format 1 meta doc that has no migration field", async () => {
    const remote = createMemoryPouch();
    await remote.put({ _id: "m:vault", type: "meta", format: 1, encrypted: false, encryption: null });
    expect((await claimVault(remote, await readMeta(remote), "dev-b", clock(NOW))).kind).toBe("held");
  });

  it("passes on an error that is not a 409", async () => {
    const remote = {
      put: async () => {
        throw Object.assign(new Error("x"), { status: 502 });
      },
    } as unknown as PouchDB.Database;
    await expect(claimVault(remote, null, "dev-a", clock(NOW))).rejects.toMatchObject({ status: 502 });
  });
});

describe("migrateVault", () => {
  const logs = guardLogsAgainst(TOKEN);
  const NOW = 2_000_000_000;

  // A format 1 remote with v1 notes, claimed by `device`.
  async function claimedRemote(device = "dev-a") {
    const remote = createMemoryPouch();
    await remote.bulkDocs([
      v1("a.md", "A"),
      v1("dir/b.md", "B"),
      v1("gone.md", "", { deleted: true, mtime: 77 }),
      v1("../evil.md", "x"),
    ]);
    const claim = await claimVault(remote, null, device, () => NOW);
    if (claim.kind !== "held") throw new Error("no claim");
    return { remote, rev: claim.rev };
  }

  const V1_IDS = ["a.md", "dir/b.md", "gone.md", "../evil.md"];

  it("pushes the v2 docs, then sets format 2 with no migration field", async () => {
    const { remote, rev } = await claimedRemote();
    const local = createMemoryPouch();

    expect(await migrateVault(local, remote, rev)).toBe(true);

    expect(await remote.get("f:a.md")).toMatchObject({ format: 2, path: "a.md", content: "A" });
    expect(await remote.get("f:dir/b.md")).toMatchObject({ content: "B", size: 1 });
    const meta = await remote.get("m:vault");
    expect(meta).toEqual({ _id: "m:vault", _rev: meta._rev, type: "meta", format: 2, encrypted: false, encryption: null });
  });

  it("makes a v1 tombstone a v2 tombstone on the remote", async () => {
    const { remote, rev } = await claimedRemote();
    await migrateVault(createMemoryPouch(), remote, rev);
    expect(await remote.get("f:gone.md")).toMatchObject({ deleted: true, content: "", size: 0, mtime: 77 });
  });

  it("drops and logs a v1 doc that fails the path rule", async () => {
    const { remote, rev } = await claimedRemote();
    await migrateVault(createMemoryPouch(), remote, rev);
    expect(await remote.get("f:../evil.md").catch((e) => e.status)).toBe(404);
    expect(logs.warn.mock.calls.some((c: unknown[]) => String(c[0]).includes("../evil.md"))).toBe(true);
  });

  it("leaves the v1 docs unchanged on the remote and in the local DB", async () => {
    const { remote, rev } = await claimedRemote();
    const before = await remote.allDocs({ include_docs: true, keys: V1_IDS });
    const local = createMemoryPouch();

    await migrateVault(local, remote, rev);

    expect((await remote.allDocs({ include_docs: true, keys: V1_IDS })).rows).toEqual(before.rows);
    expect((await local.allDocs({ include_docs: true, keys: V1_IDS })).rows).toEqual(before.rows);
  });

  it("copies the format 2 meta doc to the local DB, for an offline start", async () => {
    const { remote, rev } = await claimedRemote();
    const local = createMemoryPouch();
    await migrateVault(local, remote, rev);
    expect((await readMeta(local))?.format).toBe(2);
  });

  it("returns false and keeps the other device's meta doc when the claim was taken over", async () => {
    const { remote, rev } = await claimedRemote("dev-a");
    const meta = await readMeta(remote);
    await remote.put({ ...meta!, migration: { to: 2, device: "dev-b", startedAt: NOW } });

    expect(await migrateVault(createMemoryPouch(), remote, rev)).toBe(false);
    expect((await readMeta(remote))?.migration?.device).toBe("dev-b");
  });

  it("does not set format 2 when the push has a write failure", async () => {
    const { remote, rev } = await claimedRemote();
    const bulkDocs = remote.bulkDocs.bind(remote);
    // The remote refuses each f: doc.
    remote.bulkDocs = (async (req: { docs: Array<{ _id: string }> }, opts: object) => {
      const docs = req.docs.filter((d) => !d._id.startsWith("f:"));
      const refused = req.docs
        .filter((d) => d._id.startsWith("f:"))
        .map((d) => ({ id: d._id, error: true, name: "forbidden", status: 403, reason: "no" }));
      const ok = docs.length ? await bulkDocs({ ...req, docs } as never, opts as never) : [];
      return [...(ok as unknown[]), ...refused];
    }) as never;

    await expect(migrateVault(createMemoryPouch(), remote, rev)).rejects.toBeInstanceOf(MigrationError);
    expect((await readMeta(remote))?.format).toBe(1);
  });

  it("changes nothing when it runs a second time under the same claim", async () => {
    const remote = createMemoryPouch();
    await remote.bulkDocs([v1("a.md", "A"), v1("b.md", "B")]);
    const local = createMemoryPouch();
    // First run fails at the end: another device moved the claim.
    const first = await claimVault(remote, null, "dev-a", () => NOW);
    const moved = await claimVault(remote, await readMeta(remote), "dev-a", () => NOW + 1);
    expect(await migrateVault(local, remote, (first as { rev: string }).rev)).toBe(false);
    const fileRevs = async () =>
      Object.fromEntries(Object.entries(await revs(remote)).filter(([id]) => id.startsWith("f:")));
    const afterFirst = await fileRevs();
    const localSeq = (await local.info()).update_seq;

    expect(await migrateVault(local, remote, (moved as { rev: string }).rev)).toBe(true);

    expect(await fileRevs()).toEqual(afterFirst);
    expect(await writeV2Docs(local)).toBe(0);
    // Only the pulled meta doc is new in the local DB.
    expect((await local.info()).update_seq).toBe((localSeq as number) + 1);
  });

  it("gives two migrators on one remote the same revisions and no conflicts", async () => {
    const remote = createMemoryPouch();
    await remote.bulkDocs([v1("a.md", "A"), v1("x/y.md", "Y"), v1("gone.md", "", { deleted: true })]);
    // Device B pulled the v1 docs before device A finished.
    const localB = createMemoryPouch();
    await localB.replicate.from(remote);

    const a = await claimVault(remote, null, "dev-a", () => NOW);
    expect(await migrateVault(createMemoryPouch(), remote, (a as { rev: string }).rev)).toBe(true);
    await writeV2Docs(localB);
    await localB.replicate.to(remote);

    for (const id of ["f:a.md", "f:x/y.md", "f:gone.md"]) {
      const doc = await remote.get(id, { conflicts: true });
      expect(doc._conflicts).toBeUndefined();
      expect(doc._rev).toBe((await localB.get(id))._rev);
    }
  });
});

describe("loadDeviceId", () => {
  it("returns the same id each time for one local DB", async () => {
    const local = createMemoryPouch();
    const id = await loadDeviceId(local);
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(await loadDeviceId(local)).toBe(id);
  });

  it("returns a different id for another local DB", async () => {
    expect(await loadDeviceId(createMemoryPouch())).not.toBe(await loadDeviceId(createMemoryPouch()));
  });

  it("keeps the id out of replication", async () => {
    const local = createMemoryPouch();
    const remote = createMemoryPouch();
    await loadDeviceId(local);
    await local.replicate.to(remote);
    expect((await remote.allDocs()).rows).toHaveLength(0);
  });
});
