// src/db/Replicator.ts
import type PouchDB from "pouchdb-core";

export type SyncStatus = "idle" | "connecting" | "active" | "paused" | "error" | "fatal";

// Transport and PouchDB errors embed the request URL and sometimes its headers.
// Map to a fixed message so nothing reaches the UI that could carry the
// credential or the endpoint.
function describeConnectionError(e: unknown): string {
  const status = (e as { status?: number } | null)?.status;
  switch (status) {
    case 401:
    case 403:
      return "The server rejected the access token. It may be revoked or rotated. Get a new token from the vault page in the obsyncian-server web UI.";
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

export class Replicator {
  private handler: PouchDB.Replication.Sync<object> | null = null;
  private statusHandlers = new Set<(s: SyncStatus, detail?: string) => void>();

  constructor(private local: PouchDB.Database, private remote: PouchDB.Database) {}

  onStatus(cb: (s: SyncStatus, detail?: string) => void): () => void {
    this.statusHandlers.add(cb);
    return () => this.statusHandlers.delete(cb);
  }

  private emit(s: SyncStatus, detail?: string): void {
    for (const h of this.statusHandlers) h(s, detail);
  }

  start(): void {
    if (this.handler) return;
    this.emit("connecting");
    this.handler = this.local
      .sync(this.remote, { live: true, retry: true })
      .on("active", () => this.emit("active"))
      .on("paused", (err?: unknown) =>
        err ? this.fail(err) : this.emit("paused")
      )
      .on("denied", (err: unknown) => this.emit("error", describeConnectionError(err)))
      .on("error", (err: unknown) => this.fail(err));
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
