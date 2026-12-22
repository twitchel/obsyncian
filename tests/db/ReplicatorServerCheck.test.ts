// tests/db/ReplicatorServerCheck.test.ts
import { describe, it, expect, vi } from "vitest";
import { Replicator } from "../../src/db/Replicator";
import type { SyncStatus } from "../../src/db/Replicator";
import { createMemoryPouch } from "../helpers/pouch";

describe("Replicator server version check", () => {
  const tooOld = async () => ({ kind: "too_old" as const, message: "too old" });

  it("emits fatal and does not read the remote when the server is too old", async () => {
    const remote = createMemoryPouch();
    const spy = vi.spyOn(remote, "get");
    const rep = new Replicator(createMemoryPouch(), remote, { serverCheck: tooOld });
    const seen: Array<[SyncStatus, string | undefined]> = [];
    rep.onStatus((s, d) => seen.push([s, d]));
    await rep.start();
    expect(seen).toContainEqual(["fatal", "too old"]);
    expect(spy).not.toHaveBeenCalled();
    rep.stop();
  });

  it("starts as usual when the server is unreachable", async () => {
    const rep = new Replicator(createMemoryPouch(), createMemoryPouch(), {
      serverCheck: async () => ({ kind: "unreachable" }),
    });
    const seen: SyncStatus[] = [];
    rep.onStatus((s) => seen.push(s));
    await rep.start();
    expect(seen).not.toContain("fatal");
    rep.stop();
  });

  it("testConnection fails with the message when the server is too old", async () => {
    const rep = new Replicator(createMemoryPouch(), createMemoryPouch(), { serverCheck: tooOld });
    expect(await rep.testConnection()).toEqual({ ok: false, error: "too old" });
  });

  it("testConnection goes on to the remote when the check passes", async () => {
    const rep = new Replicator(createMemoryPouch(), createMemoryPouch(), {
      serverCheck: async () => ({ kind: "ok" }),
    });
    expect(await rep.testConnection()).toEqual({ ok: true });
  });
});
