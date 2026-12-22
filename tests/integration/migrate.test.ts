// tests/integration/migrate.test.ts
import { describe, it, expect, afterAll } from "vitest";
import { CLAIM_STALE_MS, claimVault, migrateVault, readMeta } from "../../src/sync/migrate";
import { createMemoryPouch } from "../helpers/pouch";
import { createHttpPouch } from "../helpers/httpPouch";

const NOW = 4_000_000_000;
const created: PouchDB.Database[] = [];
let counter = 0;

// A new CouchDB database for each test, so the claims do not interact.
async function freshName(): Promise<string> {
  const name = `vadevault_it_claim_${Date.now()}_${counter++}`;
  const db = createHttpPouch(name);
  await db.info();
  created.push(db);
  return name;
}

async function freshRemote(): Promise<PouchDB.Database> {
  return createHttpPouch(await freshName());
}

describe("integration: migration claim through CouchDB", () => {
  afterAll(async () => {
    for (const db of created) await db.destroy();
  });

  it("gives the second create of m:vault a real 409", async () => {
    const name = await freshName();
    const remote = createHttpPouch(name);
    // Two handles, as on two devices.
    const first = await claimVault(createHttpPouch(name), null, "dev-a", () => NOW);
    const second = await claimVault(createHttpPouch(name), null, "dev-b", () => NOW);

    expect(first.kind).toBe("held");
    expect(second.kind).toBe("lost");
    expect((await readMeta(remote))?.migration?.device).toBe("dev-a");
  });

  it("lets only one of two devices take over a stale claim with the same _rev", async () => {
    const remote = await freshRemote();
    await claimVault(remote, null, "dev-a", () => NOW - CLAIM_STALE_MS - 1);
    const stale = await readMeta(remote);

    const results = await Promise.all([
      claimVault(remote, stale, "dev-b", () => NOW),
      claimVault(remote, stale, "dev-c", () => NOW),
    ]);

    expect(results.map((r) => r.kind).sort()).toEqual(["held", "lost"]);
  });

  it("migrates a v1 vault and sets format 2", async () => {
    const remote = await freshRemote();
    await remote.bulkDocs([{ _id: "a.md", type: "note", path: "a.md", content: "A", mtime: 10, ctime: 5, size: 1 }]);
    const claim = await claimVault(remote, null, "dev-a", () => NOW);
    if (claim.kind !== "held") throw new Error("no claim");

    expect(await migrateVault(createMemoryPouch(), remote, claim.rev)).toBe(true);

    expect(await remote.get("f:a.md")).toMatchObject({ format: 2, content: "A" });
    expect(await readMeta(remote)).toMatchObject({ format: 2 });
    expect((await readMeta(remote))?.migration).toBeUndefined();
  });
});
