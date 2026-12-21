// src/ui/StatusBar.ts
import { SyncStatus } from "../db/Replicator";

export function statusText(status: SyncStatus): string {
  switch (status) {
    case "connecting":
      return "⟳ VadeVault: Connecting";
    case "active":
      return "⟳ VadeVault: Syncing";
    case "paused":
      return "✓ VadeVault: Synced";
    case "error":
      return "⚠ VadeVault: Error";
    case "fatal":
      return "⚠ VadeVault: Stopped";
    case "idle":
    default:
      return "○ VadeVault: Idle";
  }
}

export class StatusBar {
  private lastNotified: string | undefined;

  constructor(
    private el: { setText(t: string): void; setTooltip(t: string): void },
    private notify: (message: string) => void = () => {}
  ) {}

  // The detail goes to the tooltip. A Notice shows once for each new error;
  // "connecting" keeps the memory so a retry loop does not repeat the Notice.
  update(status: SyncStatus, detail?: string): void {
    this.el.setText(statusText(status));
    const isError = status === "error" || status === "fatal";
    this.el.setTooltip(isError ? detail ?? "" : "");
    if (isError && detail) {
      if (detail !== this.lastNotified) this.notify(detail);
      this.lastNotified = detail;
    } else if (status !== "connecting") {
      this.lastNotified = undefined;
    }
  }
}
