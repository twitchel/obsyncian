// tests/db/Replicator.test.ts
import { describe, it, expect } from "vitest";
import { Replicator } from "../../src/db/Replicator";
import { LocalDatabase } from "../../src/db/LocalDatabase";
import { makeNoteDoc } from "../../src/model/FileDoc";
import { createMemoryPouch } from "../helpers/pouch";

async function waitFor(fn: () => Promise<boolean>, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("timeout waiting for condition");
}

describe("Replicator", () => {
  it("testConnection returns ok for a reachable db", async () => {
    const remote = createMemoryPouch();
    const rep = new Replicator(createMemoryPouch(), remote);
    expect(await rep.testConnection()).toEqual({ ok: true });
  });

  // Copilot review: the raw exception was handed straight to a settings Notice.
  // PouchDB/transport errors carry request detail, and the repo rule is that
  // surfaced errors never echo credentials or the endpoint.
  it("testConnection reports a scrubbed message, not the raw error", async () => {
    const failing = {
      info: async () => {
        throw new Error("failed to fetch https://u:p@h.example.com/db/v1/_all_docs");
      },
    } as unknown as PouchDB.Database;
    const rep = new Replicator(createMemoryPouch(), failing);
    const result = await rep.testConnection();

    expect(result.ok).toBe(false);
    expect(result.error).toBeDefined();
    expect(result.error).not.toMatch(/h\.example\.com|u:p|_all_docs/);
  });

  it("testConnection maps an auth failure to a credential hint", async () => {
    const unauthorized = {
      info: async () => {
        throw Object.assign(new Error("unauthorized"), { status: 401 });
      },
    } as unknown as PouchDB.Database;
    const rep = new Replicator(createMemoryPouch(), unauthorized);
    expect((await rep.testConnection()).error).toMatch(/credential|username|password/i);
  });

  it("live-syncs a doc from remote to local", async () => {
    const localPouch = createMemoryPouch();
    const remotePouch = createMemoryPouch();
    const localDb = new LocalDatabase(localPouch);
    const remoteDb = new LocalDatabase(remotePouch);

    const rep = new Replicator(localPouch, remotePouch);
    rep.start();

    await remoteDb.putFile(makeNoteDoc("a.md", "from remote", { mtime: 1, ctime: 1 }));

    await waitFor(async () => (await localDb.getFile("a.md"))?.content === "from remote");
    rep.stop();
  });

  it("emits status transitions", async () => {
    const statuses: string[] = [];
    const rep = new Replicator(createMemoryPouch(), createMemoryPouch());
    rep.onStatus((s) => statuses.push(s));
    rep.start();
    await new Promise((r) => setTimeout(r, 200));
    rep.stop();
    expect(statuses).toContain("connecting");
    expect(statuses).toContain("idle");
  });
});
