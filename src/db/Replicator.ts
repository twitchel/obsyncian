// src/db/Replicator.ts
import type PouchDB from "pouchdb-core";

export type SyncStatus = "idle" | "connecting" | "active" | "paused" | "error";

// Transport and PouchDB errors embed the request URL and sometimes its headers.
// Map to a fixed message so nothing reaches the UI that could carry the
// credential or the endpoint; the raw error still goes to the console.
function describeConnectionError(e: unknown): string {
  const status = (e as { status?: number } | null)?.status;
  switch (status) {
    case 401:
    case 403:
      return "Authentication failed — check the sync username and password.";
    case 404:
      return "Vault not found on the server — check the Vault ID.";
    default:
      if (typeof status === "number" && status >= 500) {
        return `Server error (HTTP ${status}).`;
      }
      if (typeof status === "number") {
        return `Request rejected (HTTP ${status}).`;
      }
      return "Could not reach the server — check the Server URL and your connection.";
  }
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
        err ? this.emit("error", describeConnectionError(err)) : this.emit("paused")
      )
      .on("denied", (err: unknown) => this.emit("error", describeConnectionError(err)))
      .on("error", (err: unknown) => this.emit("error", describeConnectionError(err)));
  }

  stop(): void {
    this.handler?.cancel();
    this.handler = null;
    this.emit("idle");
  }

  async testConnection(): Promise<{ ok: boolean; error?: string }> {
    try {
      await this.remote.info();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: describeConnectionError(e) };
    }
  }
}
