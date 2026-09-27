// src/db/Replicator.ts
import type PouchDB from "pouchdb-core";

export type SyncStatus = "idle" | "connecting" | "active" | "paused" | "error";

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
        err ? this.emit("error", String(err)) : this.emit("paused")
      )
      .on("denied", (err: unknown) => this.emit("error", String(err)))
      .on("error", (err: unknown) => this.emit("error", String(err)));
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
      return { ok: false, error: String(e) };
    }
  }
}
