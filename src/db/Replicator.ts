// src/db/Replicator.ts
import type PouchDB from "pouchdb-core";
import { META_DOC_ID, SUPPORTED_FORMAT, evaluateGate } from "../sync/formatGate";
import type { ServerCheck } from "./serverVersion";
import { MetaDoc, MigrationError, claimVault, loadDeviceId, migrateVault, readMeta } from "../sync/migrate";

export type SyncStatus = "idle" | "connecting" | "active" | "paused" | "error" | "fatal";

// Transport and PouchDB errors embed the request URL and sometimes its headers.
// Map to a fixed message so nothing reaches the UI that could carry the
// credential or the endpoint.
function describeConnectionError(e: unknown): string {
  const status = (e as { status?: number } | null)?.status;
  switch (status) {
    case 401:
    case 403:
      return "The server rejected the access token. It may be revoked or rotated. Get a new token from the vault page in the server web UI.";
    case 404:
      return "The server cannot find the vault. Check the vault location.";
    default:
      if (typeof status === "number" && status >= 500) {
        return `Server error (HTTP ${status}).`;
      }
      if (typeof status === "number") {
        return `Request rejected (HTTP ${status}).`;
      }
      return "Could not reach the server. Check the vault location and your connection.";
  }
}

const STATUS_BY_ERROR: Record<string, number> = { unauthorized: 401, forbidden: 403, not_found: 404 };

// Retrying cannot fix these: the access token or the vault location is wrong.
function isFatal(e: unknown): boolean {
  const status = (e as { status?: number } | null)?.status;
  return status === 401 || status === 403 || status === 404;
}

// Wait before the next read of the meta doc after a transient error or while
// another device migrates.
const GATE_RETRY_MS = 30_000;

// Claim tries that each get a 409 before the start-up waits as for a live claim.
const CLAIM_ATTEMPTS = 3;

export const UPGRADE_DETAIL = "Upgrading the vault to the new sync format.";
export const WAIT_DETAIL = "Another device is upgrading the vault. VadeVault will check again in 30 s.";

export interface ReplicatorOptions {
  // The id in a migration claim. Default: the id kept in the local DB.
  device?: string;
  now?: () => number;
  // Runs once the vault is format 2, before live sync: the Reconciler goes here,
  // so it never pushes vault files into a format 1 vault.
  beforeLive?: () => Promise<void>;
  // Checks the server version. A too old server stops the start-up.
  serverCheck?: () => Promise<ServerCheck>;
}

type Prepared = "live" | "wait" | "stop";

export class Replicator {
  private handler: PouchDB.Replication.Sync<object> | null = null;
  private starting = false;
  private run = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private statusHandlers = new Set<(s: SyncStatus, detail?: string) => void>();

  constructor(
    private local: PouchDB.Database,
    private remote: PouchDB.Database,
    private options: ReplicatorOptions = {}
  ) {}

  onStatus(cb: (s: SyncStatus, detail?: string) => void): () => void {
    this.statusHandlers.add(cb);
    return () => this.statusHandlers.delete(cb);
  }

  private emit(s: SyncStatus, detail?: string): void {
    for (const h of this.statusHandlers) h(s, detail);
  }

  // Live sync starts only on a format 2 vault: a format 1 vault is migrated
  // first, or waited for while another device migrates it.
  async start(): Promise<void> {
    if (this.handler || this.starting) return;
    this.starting = true;
    const run = ++this.run;
    this.emit("connecting");
    let prepared: Prepared;
    try {
      prepared = await this.prepare(run);
      if (prepared === "live" && run === this.run) await this.options.beforeLive?.();
    } catch (err) {
      if (run !== this.run) return;
      this.starting = false;
      if (err instanceof MigrationError) this.emit("error", err.message);
      else this.fail(err);
      // Fatal errors stay stopped; others start again later.
      if (!isFatal(err)) this.retryLater();
      return;
    }
    if (run !== this.run) return;
    this.starting = false;
    if (prepared === "wait") this.retryLater();
    if (prepared !== "live") return;
    // Chunks are up to 256 KiB: one push stays under 12.5 MiB (proxy limits),
    // and at most 50 MiB of docs wait in memory on a phone.
    this.handler = this.local
      .sync(this.remote, { live: true, retry: true, batch_size: 50, batches_limit: 4 })
      .on("change", (info: unknown) => this.checkFeed(info))
      .on("active", () => this.emit("active"))
      .on("paused", (err?: unknown) =>
        err ? this.fail(err) : this.emit("paused")
      )
      .on("denied", (err: unknown) => this.emit("error", describeConnectionError(err)))
      .on("error", (err: unknown) => this.fail(err));
  }

  private retryLater(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.start();
    }, GATE_RETRY_MS);
  }

  // The v0.3 start-up. Reads `m:vault` from the remote, then: format 2 goes
  // live; format 1 is claimed and migrated; a live claim of another device waits.
  private async prepare(run: number): Promise<Prepared> {
    const server = await this.options.serverCheck?.();
    if (run !== this.run) return "stop";
    if (server?.kind === "too_old") {
      this.emit("fatal", server.message);
      return "stop";
    }
    for (let attempt = 0; attempt < CLAIM_ATTEMPTS; attempt++) {
      let meta: MetaDoc | null;
      try {
        meta = await readMeta(this.remote);
      } catch (err) {
        // Offline, start only from a local DB that is format 2. Never migrate offline.
        if (!isFatal(err) && (await this.localIsCurrent())) return "live";
        throw err;
      }
      if (run !== this.run) return "stop";
      const gate = evaluateGate(meta);
      if (!gate.ok) {
        this.emit("fatal", gate.message);
        return "stop";
      }
      if (gate.format === SUPPORTED_FORMAT) {
        // Pull once on the first v2 start, so the Reconciler sees the v2 docs.
        if (!(await this.localIsCurrent())) await this.local.replicate.from(this.remote);
        return "live";
      }
      const device = this.options.device ?? (await loadDeviceId(this.local));
      const claim = await claimVault(this.remote, meta, device, this.options.now ?? Date.now);
      if (run !== this.run) return "stop";
      if (claim.kind === "busy") break;
      if (claim.kind === "lost") continue;
      this.emit("connecting", UPGRADE_DETAIL);
      if (await migrateVault(this.local, this.remote, claim.rev)) return "live";
      if (run !== this.run) return "stop";
    }
    this.emit("connecting", WAIT_DETAIL);
    return "wait";
  }

  // True when the local copy of `m:vault` is the supported format.
  private async localIsCurrent(): Promise<boolean> {
    const gate = evaluateGate(await readMeta(this.local));
    return gate.ok && gate.format === SUPPORTED_FORMAT;
  }

  // A pulled meta doc that fails the gate stops the running sync at once.
  private checkFeed(info: unknown): void {
    const docs = (info as { direction?: string; change?: { docs?: Array<Record<string, unknown>> } })
      ?.change?.docs;
    const meta = docs?.find((d) => d._id === META_DOC_ID);
    if (!meta) return;
    const gate = evaluateGate(meta._deleted ? null : meta);
    if (gate.ok) return;
    this.handler?.cancel();
    this.handler = null;
    this.emit("fatal", gate.message);
  }

  // Fatal errors cancel the sync; others stay in PouchDB's retry with backoff.
  private fail(err: unknown): void {
    const detail = describeConnectionError(err);
    if (isFatal(err)) {
      this.handler?.cancel();
      this.handler = null;
      this.emit("fatal", detail);
    } else {
      this.emit("error", detail);
    }
  }

  stop(): void {
    // A new run id drops a meta read that is still in flight.
    this.run++;
    this.starting = false;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.handler?.cancel();
    this.handler = null;
    this.emit("idle");
  }

  async testConnection(): Promise<{ ok: boolean; error?: string }> {
    try {
      const server = await this.options.serverCheck?.();
      if (server?.kind === "too_old") return { ok: false, error: server.message };
      // PouchDB resolves with {error} on 401/403/404 instead of rejecting.
      const info = (await this.remote.info()) as { error?: string };
      if (info?.error) {
        return { ok: false, error: describeConnectionError({ status: STATUS_BY_ERROR[info.error] }) };
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: describeConnectionError(e) };
    }
  }
}
