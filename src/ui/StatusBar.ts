// src/ui/StatusBar.ts
import { SyncStatus } from "../db/Replicator";

export function statusText(status: SyncStatus): string {
  switch (status) {
    case "connecting":
      return "⟳ Obsyncian: Connecting";
    case "active":
      return "⟳ Obsyncian: Syncing";
    case "paused":
      return "✓ Obsyncian: Synced";
    case "error":
      return "⚠ Obsyncian: Error";
    case "idle":
    default:
      return "○ Obsyncian: Idle";
  }
}

export class StatusBar {
  constructor(private el: { setText(t: string): void }) {}

  update(status: SyncStatus): void {
    this.el.setText(statusText(status));
  }
}
