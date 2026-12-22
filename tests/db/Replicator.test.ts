// tests/db/Replicator.test.ts
import { describe, it, expect, vi, afterEach } from "vitest";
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

    await waitFor(async () => (await localDb.getFile("f:a.md"))?.content === "from remote");
    rep.stop();
  });

  // 50 docs of at most 256 KiB keep one push under 12.5 MiB, and at most
  // 4 batches (50 MiB) wait in memory.
  it("syncs live with retry, batches of 50 and at most 4 batches", async () => {
    let options: unknown;
    const handle = { on: () => handle, cancel: () => undefined };
    const local = {
      sync: (_remote: unknown, opts: unknown) => {
        options = opts;
        return handle;
      },
    } as unknown as PouchDB.Database;
    await new Replicator(local, createMemoryPouch()).start();
    expect(options).toEqual({ live: true, retry: true, batch_size: 50, batches_limit: 4 });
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

  describe("format gate", () => {
    const GATE = "This vault uses a newer sync format. Update the VadeVault plugin.";
    const meta = (over: object = {}) => ({
      _id: "m:vault",
      type: "meta",
      format: 1,
      encrypted: false,
      encryption: null,
      ...over,
    });

    function track(rep: Replicator) {
      const events: Array<[SyncStatus, string | undefined]> = [];
      rep.onStatus((s, d) => events.push([s, d]));
      return events;
    }

    afterEach(() => vi.useRealTimers());

    it("syncs when the remote has no meta doc", async () => {
      const localPouch = createMemoryPouch();
      const remotePouch = createMemoryPouch();
      const rep = new Replicator(localPouch, remotePouch);
      const events = track(rep);
      await new LocalDatabase(remotePouch).putFile(makeNoteDoc("a.md", "x", { mtime: 1, ctime: 1 }));
      await rep.start();
      await waitFor(async () => (await new LocalDatabase(localPouch).getFile("f:a.md")) !== null);
      rep.stop();
      expect(events.map(([s]) => s)).not.toContain("fatal");
    });

    it("syncs when the meta doc has a known format and is not encrypted", async () => {
      const localPouch = createMemoryPouch();
      const remotePouch = createMemoryPouch();
      await remotePouch.put(meta());
      const rep = new Replicator(localPouch, remotePouch);
      const events = track(rep);
      await rep.start();
      await waitFor(async () => (await localPouch.get("m:vault").catch(() => null)) !== null);
      rep.stop();
      expect(events.map(([s]) => s)).not.toContain("fatal");
    });

    it.each([
      ["an unknown format", { format: 2 }],
      ["an encrypted vault", { encrypted: true }],
    ])("stops before sync on %s", async (_name, over) => {
      const localPouch = createMemoryPouch();
      const remotePouch = createMemoryPouch();
      await remotePouch.put(meta(over));
      await new LocalDatabase(remotePouch).putFile(makeNoteDoc("a.md", "x", { mtime: 1, ctime: 1 }));
      const rep = new Replicator(localPouch, remotePouch);
      const events = track(rep);
      await rep.start();
      await new Promise((r) => setTimeout(r, 200));
      expect(events[events.length - 1]).toEqual(["fatal", GATE]);
      expect(await new LocalDatabase(localPouch).getFile("f:a.md")).toBeNull();
    });

    it("stops a running sync when a meta doc arrives on the live feed", async () => {
      const localPouch = createMemoryPouch();
      const remotePouch = createMemoryPouch();
      const rep = new Replicator(localPouch, remotePouch);
      const events = track(rep);
      await rep.start();

      await remotePouch.put(meta({ format: 2 }));
      await waitFor(async () => events.some(([s]) => s === "fatal"));
      expect(events[events.length - 1]).toEqual(["fatal", GATE]);

      await new LocalDatabase(remotePouch).putFile(makeNoteDoc("late.md", "x", { mtime: 1, ctime: 1 }));
      await new Promise((r) => setTimeout(r, 300));
      expect(await new LocalDatabase(localPouch).getFile("f:late.md")).toBeNull();
    });

    it("keeps syncing when a meta doc arrives on the live feed and passes the gate", async () => {
      const localPouch = createMemoryPouch();
      const remotePouch = createMemoryPouch();
      const rep = new Replicator(localPouch, remotePouch);
      const events = track(rep);
      await rep.start();
      await remotePouch.put(meta());
      await new LocalDatabase(remotePouch).putFile(makeNoteDoc("b.md", "x", { mtime: 1, ctime: 1 }));
      await waitFor(async () => (await new LocalDatabase(localPouch).getFile("f:b.md")) !== null);
      rep.stop();
      expect(events.map(([s]) => s)).not.toContain("fatal");
    });

    describe("a failed meta read", () => {
      // A local handle whose sync() records the call and returns an inert handle.
      function stubLocal() {
        const handle = { on: () => handle, cancel: () => {} };
        return { sync: vi.fn(() => handle) } as unknown as PouchDB.Database & { sync: ReturnType<typeof vi.fn> };
      }
      const failingRemote = (err: object) =>
        ({ get: async () => { throw Object.assign(new Error("x"), err); } }) as unknown as PouchDB.Database;

      it("does not treat a missing meta doc as a missing vault", async () => {
        const local = stubLocal();
        const rep = new Replicator(local, failingRemote({ status: 404, reason: "missing" }));
        const events = track(rep);
        await rep.start();
        expect(local.sync).toHaveBeenCalledTimes(1);
        rep.stop();
        expect(events.map(([s]) => s)).not.toContain("fatal");
      });

      it("treats a deleted meta doc as format 1", async () => {
        const local = stubLocal();
        const rep = new Replicator(local, failingRemote({ status: 404, reason: "deleted" }));
        const events = track(rep);
        await rep.start();
        expect(local.sync).toHaveBeenCalledTimes(1);
        rep.stop();
        expect(events.map(([s]) => s)).not.toContain("fatal");
      });

      it("stays fatal for a missing vault", async () => {
        const rep = new Replicator(
          createMemoryPouch(),
          failingRemote({ status: 404, reason: "Database does not exist." })
        );
        const events = track(rep);
        await rep.start();
        expect(events[events.length - 1]).toEqual([
          "fatal",
          "The server cannot find the vault. Check the vault location.",
        ]);
      });

      it("stays fatal for a rejected token", async () => {
        const rep = new Replicator(createMemoryPouch(), failingRemote({ status: 401 }));
        const events = track(rep);
        await rep.start();
        expect(events[events.length - 1][0]).toBe("fatal");
      });

      it("does not sync, and retries later, on a network error", async () => {
        vi.useFakeTimers();
        let calls = 0;
        const remote = {
          get: async () => {
            calls++;
            if (calls === 1) throw new Error("failed to fetch");
            throw Object.assign(new Error("x"), { status: 404, reason: "missing" });
          },
        } as unknown as PouchDB.Database;
        const local = stubLocal();
        const rep = new Replicator(local, remote);
        const events = track(rep);
        await rep.start();
        expect(events[events.length - 1][0]).toBe("error");
        expect(local.sync).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(calls).toBe(2);
        expect(local.sync).toHaveBeenCalledTimes(1);
        rep.stop();
      });
    });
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

    async function start() {
      const f = fakeSync();
      const events: Array<[SyncStatus, string | undefined]> = [];
      const rep = new Replicator(f.local, createMemoryPouch());
      rep.onStatus((s, d) => events.push([s, d]));
      await rep.start();
      return { ...f, events, rep };
    }

    it.each([401, 403])("stops sync and emits fatal on %i", async (status) => {
      const t = await start();
      t.fire("paused", Object.assign(new Error("x"), { status }));
      expect(t.handle.cancelled).toBe(true);
      const last = t.events[t.events.length - 1];
      expect(last[0]).toBe("fatal");
      expect(last[1]).toBe(
        "The server rejected the access token. It may be revoked or rotated. Get a new token from the vault page in the server web UI."
      );
      expect(last[1]).not.toMatch(/username|password|credential|vault id|server url/i);
    });

    it("stops sync and emits fatal on 404", async () => {
      const t = await start();
      t.fire("error", Object.assign(new Error("x"), { status: 404 }));
      expect(t.handle.cancelled).toBe(true);
      expect(t.events[t.events.length - 1]).toEqual(["fatal", "The server cannot find the vault. Check the vault location."]);
    });

    it("keeps retrying on 502", async () => {
      const t = await start();
      t.fire("paused", Object.assign(new Error("x"), { status: 502 }));
      expect(t.handle.cancelled).toBe(false);
      expect(t.events[t.events.length - 1]).toEqual(["error", "Server error (HTTP 502)."]);
    });

    it("keeps retrying on a network error", async () => {
      const t = await start();
      t.fire("paused", new Error("failed to fetch"));
      expect(t.handle.cancelled).toBe(false);
      expect(t.events[t.events.length - 1][0]).toBe("error");
    });

    it("can start again after a fatal stop", async () => {
      const t = await start();
      t.fire("error", Object.assign(new Error("x"), { status: 401 }));
      t.handle.cancelled = false;
      await t.rep.start();
      expect(t.events.filter(([s]) => s === "connecting")).toHaveLength(2);
    });
  });
});
