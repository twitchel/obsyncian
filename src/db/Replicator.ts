// src/db/Replicator.ts
import type PouchDB from "pouchdb-core";
import { META_DOC_ID, evaluateGate } from "../sync/formatGate";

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

// Wait before the next read of the meta doc after a transient error.
const GATE_RETRY_MS = 30_000;

// A 404 on the meta doc GET means "no such doc" only when the body says so.
// Any other 404 means the vault itself is missing, which stays fatal.
function isMissingDoc(e: unknown): boolean {
  const { status, reason } = (e ?? {}) as { status?: number; reason?: string };
  return status === 404 && (reason === "missing" || reason === "deleted");
}

export class Replicator {
  private handler: PouchDB.Replication.Sync<object> | null = null;
  private starting = false;
  private run = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private statusHandlers = new Set<(s: SyncStatus, detail?: string) => void>();

  constructor(private local: PouchDB.Database, private remote: PouchDB.Database) {}

  onStatus(cb: (s: SyncStatus, detail?: string) => void): () => void {
    this.statusHandlers.add(cb);
    return () => this.statusHandlers.delete(cb);
  }

  private emit(s: SyncStatus, detail?: string): void {
    for (const h of this.statusHandlers) h(s, detail);
  }

  // Reads the meta doc first: sync starts only if the format gate passes.
  async start(): Promise<void> {
    if (this.handler || this.starting) return;
    this.starting = true;
    const run = ++this.run;
    this.emit("connecting");
    let meta: unknown;
    try {
      meta = await this.readMeta();
    } catch (err) {
      if (run !== this.run) return;
      this.starting = false;
      this.fail(err);
      // Fatal errors stay stopped; others read the meta doc again later.
      if (!isFatal(err)) {
        this.retryTimer = setTimeout(() => {
          this.retryTimer = null;
          void this.start();
        }, GATE_RETRY_MS);
      }
      return;
    }
    if (run !== this.run) return;
    this.starting = false;
    const gate = evaluateGate(meta);
    if (!gate.ok) {
      this.emit("fatal", gate.message);
      return;
    }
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

  // The meta doc, or null when the remote has none (format 1).
  private async readMeta(): Promise<unknown> {
    try {
      return await this.remote.get(META_DOC_ID);
    } catch (e) {
      if (isMissingDoc(e)) return null;
      throw e;
    }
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
