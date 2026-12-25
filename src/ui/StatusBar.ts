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

// The badges after the status text: files that wait for chunks, then conflicts.
export function statusSuffix(pending: number, conflicts: number): string {
  let suffix = "";
  if (pending > 0) suffix += ` · ${pending} waiting`;
  if (conflicts > 0) suffix += ` · ${conflicts} ${conflicts === 1 ? "conflict" : "conflicts"}`;
  return suffix;
}

export class StatusBar {
  private lastNotified: string | undefined;
  private status: SyncStatus = "idle";
  private pending = 0;
  private conflicts = 0;

  constructor(
    private el: { setText(t: string): void; setTooltip(t: string): void },
    private notify: (message: string) => void = () => {}
  ) {}

  // The number of files that wait for chunks. Changes the text only.
  setPending(count: number): void {
    this.pending = count;
    this.render();
  }

  // The number of files with conflicting revisions. Changes the text only.
  setConflicts(count: number): void {
    this.conflicts = count;
    this.render();
  }

  private render(): void {
    this.el.setText(statusText(this.status) + statusSuffix(this.pending, this.conflicts));
  }

  // The detail goes to the tooltip. A Notice shows once for each new error;
  // "connecting" keeps the memory so a retry loop does not repeat the Notice.
  update(status: SyncStatus, detail?: string): void {
    this.status = status;
    this.render();
    const isError = status === "error" || status === "fatal";
    this.el.setTooltip(detail ?? "");
    if (isError && detail) {
      if (detail !== this.lastNotified) this.notify(detail);
      this.lastNotified = detail;
    } else if (status !== "connecting") {
      this.lastNotified = undefined;
    }
  }
}
