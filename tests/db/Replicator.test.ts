// tests/db/Replicator.test.ts
import { describe, it, expect, vi, afterEach } from "vitest";
import { Replicator, UPGRADE_DETAIL, WAIT_DETAIL } from "../../src/db/Replicator";
import { LocalDatabase } from "../../src/db/LocalDatabase";
import { makeNoteDoc } from "../../src/model/FileDoc";
import type { SyncStatus } from "../../src/db/Replicator";
import { createMemoryPouch } from "../helpers/pouch";
import { guardLogsAgainst } from "../helpers/noSecretInLogs";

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
      get: async () => ({ _id: "m:vault", type: "meta", format: 2, encrypted: false, encryption: null }),
    } as unknown as PouchDB.Database;
    const remote = createMemoryPouch();
    await remote.put({ _id: "m:vault", type: "meta", format: 2, encrypted: false, encryption: null });
    await new Replicator(local, remote).start();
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
      ["an unknown format", { format: 3 }],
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

      const current = await remotePouch.get("m:vault");
      await remotePouch.put(meta({ format: 3, _rev: current._rev }));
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
      const current = await remotePouch.get("m:vault");
      await remotePouch.put(meta({ format: 2, _rev: current._rev }));
      await new LocalDatabase(remotePouch).putFile(makeNoteDoc("b.md", "x", { mtime: 1, ctime: 1 }));
      await waitFor(async () => (await new LocalDatabase(localPouch).getFile("f:b.md")) !== null);
      rep.stop();
      expect(events.map(([s]) => s)).not.toContain("fatal");
    });

    describe("a failed meta read", () => {
      // A local handle whose sync() records the call and returns an inert handle.
      // It has no meta doc, and a one-shot pull does nothing.
      function stubLocal() {
        const handle = { on: () => handle, cancel: () => {} };
        return {
          sync: vi.fn(() => handle),
          get: async () => {
            throw Object.assign(new Error("x"), { status: 404, reason: "missing" });
          },
          replicate: { from: async () => ({}) },
        } as unknown as PouchDB.Database & { sync: ReturnType<typeof vi.fn> };
      }
      // A remote whose meta GET fails with `err`. Its PUT records the call and fails with 502.
      const failingRemote = (err: object) =>
        ({
          get: async () => { throw Object.assign(new Error("x"), err); },
          put: vi.fn(async () => { throw Object.assign(new Error("x"), { status: 502 }); }),
        }) as unknown as PouchDB.Database & { put: ReturnType<typeof vi.fn> };

      it.each(["missing", "deleted"])(
        "treats a %s meta doc as format 1 and claims the vault, not as a missing vault",
        async (reason) => {
          const local = stubLocal();
          const remote = failingRemote({ status: 404, reason });
          const rep = new Replicator(local, remote, { device: "dev-a", now: () => 5 });
          const events = track(rep);
          await rep.start();
          rep.stop();
          expect(remote.put).toHaveBeenCalledWith(
            expect.objectContaining({ format: 1, migration: { to: 2, device: "dev-a", startedAt: 5 } })
          );
          expect(events.map(([s]) => s)).not.toContain("fatal");
        }
      );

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
            return meta({ format: 2 });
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
      const local = { sync: () => handle, get: async () => META2 } as unknown as PouchDB.Database;
      return { handle, local, fire: (ev: string, arg?: unknown) => listeners.get(ev)?.(arg) };
    }

    const META2 = { _id: "m:vault", type: "meta", format: 2, encrypted: false, encryption: null };

    async function start() {
      const f = fakeSync();
      const events: Array<[SyncStatus, string | undefined]> = [];
      const remote = createMemoryPouch();
      await remote.put(META2);
      const rep = new Replicator(f.local, remote);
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

  describe("v0.3 start-up", () => {
    const TOKEN = "vvt_cred1_s3cretvalue";
    const logs = guardLogsAgainst(TOKEN);
    const NOW = 3_000_000_000;

    const v1 = (path: string, content: string) => ({
      _id: path,
      type: "note",
      path,
      content,
      mtime: 10,
      ctime: 5,
      size: content.length,
    });
    const meta = (over: object = {}) => ({
      _id: "m:vault",
      type: "meta",
      format: 2,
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

    it("migrates a format 1 vault, then starts live sync", async () => {
      const localPouch = createMemoryPouch();
      const remotePouch = createMemoryPouch();
      await remotePouch.bulkDocs([v1("a.md", "A")]);
      const rep = new Replicator(localPouch, remotePouch, { device: "dev-a", now: () => NOW });
      const events = track(rep);

      await rep.start();

      expect(await remotePouch.get("m:vault")).toMatchObject({ format: 2 });
      expect((await new LocalDatabase(localPouch).getFile("f:a.md"))?.content).toBe("A");
      expect(events).toContainEqual(["connecting", UPGRADE_DETAIL]);
      await new LocalDatabase(remotePouch).putFile(makeNoteDoc("live.md", "x", { mtime: 1, ctime: 1 }));
      await waitFor(async () => (await new LocalDatabase(localPouch).getFile("f:live.md")) !== null);
      rep.stop();
      expect(events.map(([s]) => s)).not.toContain("fatal");
    });

    it("does not migrate a format 2 vault", async () => {
      const remotePouch = createMemoryPouch();
      await remotePouch.bulkDocs([meta(), v1("a.md", "A")]);
      const metaRev = (await remotePouch.get("m:vault"))._rev;
      const rep = new Replicator(createMemoryPouch(), remotePouch, { device: "dev-a" });
      const events = track(rep);

      await rep.start();
      rep.stop();

      expect((await remotePouch.get("m:vault"))._rev).toBe(metaRev);
      expect(await remotePouch.get("f:a.md").catch((e) => e.status)).toBe(404);
      expect(events.map(([, d]) => d)).not.toContain(UPGRADE_DETAIL);
    });

    it("changes nothing on the remote when a second start finds the vault migrated", async () => {
      const remotePouch = createMemoryPouch();
      await remotePouch.bulkDocs([v1("a.md", "A"), v1("b.md", "B")]);
      const first = new Replicator(createMemoryPouch(), remotePouch, { device: "dev-a", now: () => NOW });
      await first.start();
      first.stop();
      const revs = async () =>
        Object.fromEntries((await remotePouch.allDocs()).rows.map((r) => [r.id, r.value.rev]));
      const before = await revs();
      expect(before["f:a.md"]).toBeDefined();

      const second = new Replicator(createMemoryPouch(), remotePouch, { device: "dev-b", now: () => NOW });
      await second.start();
      second.stop();

      expect(await revs()).toEqual(before);
    });

    it("pulls the v2 docs once before the Reconciler hook on a first format 2 start", async () => {
      const localPouch = createMemoryPouch();
      const remotePouch = createMemoryPouch();
      await remotePouch.put(meta());
      await new LocalDatabase(remotePouch).putFile(makeNoteDoc("a.md", "A", { mtime: 1, ctime: 1 }));
      let seen: string | undefined;
      const rep = new Replicator(localPouch, remotePouch, {
        beforeLive: async () => {
          seen = (await new LocalDatabase(localPouch).getFile("f:a.md"))?.content;
        },
      });

      await rep.start();
      rep.stop();

      expect(seen).toBe("A");
    });

    it("runs the Reconciler hook only after the migration ends", async () => {
      const localPouch = createMemoryPouch();
      const remotePouch = createMemoryPouch();
      await remotePouch.bulkDocs([v1("a.md", "A")]);
      const seen: Array<{ format?: number; local?: string }> = [];
      const rep = new Replicator(localPouch, remotePouch, {
        device: "dev-a",
        now: () => NOW,
        beforeLive: async () => {
          seen.push({
            format: ((await remotePouch.get("m:vault")) as unknown as { format: number }).format,
            local: (await new LocalDatabase(localPouch).getFile("f:a.md"))?.content,
          });
        },
      });

      await rep.start();
      rep.stop();

      expect(seen).toEqual([{ format: 2, local: "A" }]);
    });

    describe("with stub handles", () => {
      function stubLocal(localMeta: object | null = null) {
        const handle = { on: () => handle, cancel: () => {} };
        return {
          sync: vi.fn(() => handle),
          get: async () => {
            if (localMeta) return localMeta;
            throw Object.assign(new Error("x"), { status: 404, reason: "missing" });
          },
          replicate: { from: async () => ({}) },
        } as unknown as PouchDB.Database & { sync: ReturnType<typeof vi.fn> };
      }

      it("waits while another device holds a live claim, then syncs after the claim ends", async () => {
        vi.useFakeTimers();
        let remoteMeta: object = meta({ format: 1, migration: { to: 2, device: "dev-b", startedAt: NOW - 60_000 } });
        const remote = {
          get: async () => remoteMeta,
          put: vi.fn(),
        } as unknown as PouchDB.Database & { put: ReturnType<typeof vi.fn> };
        const local = stubLocal();
        const beforeLive = vi.fn(async () => {});
        const rep = new Replicator(local, remote, { device: "dev-a", now: () => NOW, beforeLive });
        const events = track(rep);

        await rep.start();

        expect(events[events.length - 1]).toEqual(["connecting", WAIT_DETAIL]);
        expect(remote.put).not.toHaveBeenCalled();
        expect(beforeLive).not.toHaveBeenCalled();
        expect(local.sync).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(30_000);
        expect(local.sync).not.toHaveBeenCalled();

        remoteMeta = meta();
        await vi.advanceTimersByTimeAsync(30_000);
        expect(beforeLive).toHaveBeenCalledTimes(1);
        expect(local.sync).toHaveBeenCalledTimes(1);
        expect(remote.put).not.toHaveBeenCalled();
        rep.stop();
      });

      it("starts offline from a local format 2 meta doc", async () => {
        const remote = {
          get: async () => {
            throw new Error("failed to fetch");
          },
        } as unknown as PouchDB.Database;
        const local = stubLocal(meta());
        const beforeLive = vi.fn(async () => {});
        const rep = new Replicator(local, remote, { beforeLive });

        await rep.start();
        rep.stop();

        expect(beforeLive).toHaveBeenCalledTimes(1);
        expect(local.sync).toHaveBeenCalledTimes(1);
      });

      it("does not migrate offline", async () => {
        const remote = {
          get: async () => {
            throw new Error("failed to fetch");
          },
          put: vi.fn(),
        } as unknown as PouchDB.Database & { put: ReturnType<typeof vi.fn> };
        const local = stubLocal(meta({ format: 1 }));
        const rep = new Replicator(local, remote, { device: "dev-a" });
        const events = track(rep);

        await rep.start();
        rep.stop();

        expect(remote.put).not.toHaveBeenCalled();
        expect(local.sync).not.toHaveBeenCalled();
        expect(events).toContainEqual(["error", expect.any(String)]);
      });

      it("never puts the token in a status detail or a log", async () => {
        vi.useFakeTimers();
        const leak = () => new Error(`failed to fetch https://h.example/v/1 Authorization: Bearer ${TOKEN}`);
        const remote = {
          get: async () => {
            throw Object.assign(new Error("x"), { status: 404, reason: "missing" });
          },
          put: async () => {
            throw leak();
          },
        } as unknown as PouchDB.Database;
        const rep = new Replicator(stubLocal(), remote, { device: "dev-a" });
        const events = track(rep);

        await rep.start();
        rep.stop();

        expect(events.length).toBeGreaterThan(0);
        for (const [, detail] of events) expect(detail ?? "").not.toContain(TOKEN);
        expect(logs.error).not.toHaveBeenCalledWith(expect.stringContaining(TOKEN));
      });
    });
  });
});
