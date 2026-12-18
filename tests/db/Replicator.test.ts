// tests/db/Replicator.test.ts
import { describe, it, expect } from "vitest";
import { Replicator } from "../../src/db/Replicator";
import { LocalDatabase } from "../../src/db/LocalDatabase";
import { makeNoteDoc } from "../../src/model/FileDoc";
import type { SyncStatus } from "../../src/db/Replicator";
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
    expect((await rep.testConnection()).error).toMatch(/access token/i);
  });

  // PouchDB resolves info() with {error} on 401/403/404 instead of rejecting.
  it.each([
    ["unauthorized", /access token/i],
    ["forbidden", /access token/i],
    ["not_found", /vault location/i],
  ])("testConnection fails when info() resolves with %s", async (error, expected) => {
    const resolved = {
      info: async () => ({ error, reason: "x", status: 0 }),
    } as unknown as PouchDB.Database;
    const result = await new Replicator(createMemoryPouch(), resolved).testConnection();
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(expected);
  });

  it("testConnection fails with a generic message for another resolved error", async () => {
    const resolved = {
      info: async () => ({ error: "boom", reason: "x" }),
    } as unknown as PouchDB.Database;
    const result = await new Replicator(createMemoryPouch(), resolved).testConnection();
    expect(result.ok).toBe(false);
    expect(result.error).toBeDefined();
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

  describe("fatal and transient errors", () => {
    // A stand-in for PouchDB's sync handle: records cancel() and lets a test fire events.
    function fakeSync() {
      const listeners = new Map<string, (arg?: unknown) => void>();
      const handle = {
        cancelled: false,
        on(ev: string, cb: (arg?: unknown) => void) {
          listeners.set(ev, cb);
          return handle;
        },
        cancel() {
          handle.cancelled = true;
        },
      };
      const local = { sync: () => handle } as unknown as PouchDB.Database;
      return { handle, local, fire: (ev: string, arg?: unknown) => listeners.get(ev)?.(arg) };
    }

    function start() {
      const f = fakeSync();
      const events: Array<[SyncStatus, string | undefined]> = [];
      const rep = new Replicator(f.local, createMemoryPouch());
      rep.onStatus((s, d) => events.push([s, d]));
      rep.start();
      return { ...f, events, rep };
    }

    it.each([401, 403])("stops sync and emits fatal on %i", (status) => {
      const t = start();
      t.fire("paused", Object.assign(new Error("x"), { status }));
      expect(t.handle.cancelled).toBe(true);
      const last = t.events[t.events.length - 1];
      expect(last[0]).toBe("fatal");
      expect(last[1]).toBe(
        "The server rejected the access token. It may be revoked or rotated. Get a new token from the vault page in the obsyncian-server web UI."
      );
      expect(last[1]).not.toMatch(/username|password|credential|vault id|server url/i);
    });

    it("stops sync and emits fatal on 404", () => {
      const t = start();
      t.fire("error", Object.assign(new Error("x"), { status: 404 }));
      expect(t.handle.cancelled).toBe(true);
      expect(t.events[t.events.length - 1]).toEqual(["fatal", "The server cannot find the vault. Check the vault location."]);
    });

    it("keeps retrying on 502", () => {
      const t = start();
      t.fire("paused", Object.assign(new Error("x"), { status: 502 }));
      expect(t.handle.cancelled).toBe(false);
      expect(t.events[t.events.length - 1]).toEqual(["error", "Server error (HTTP 502)."]);
    });

    it("keeps retrying on a network error", () => {
      const t = start();
      t.fire("paused", new Error("failed to fetch"));
      expect(t.handle.cancelled).toBe(false);
      expect(t.events[t.events.length - 1][0]).toBe("error");
    });

    it("can start again after a fatal stop", () => {
      const t = start();
      t.fire("error", Object.assign(new Error("x"), { status: 401 }));
      t.handle.cancelled = false;
      t.rep.start();
      expect(t.events.filter(([s]) => s === "connecting")).toHaveLength(2);
    });
  });
});
