// src/setup/SetupModal.ts
import { App, Modal, Setting } from "obsidian";
import type { SetupLink } from "./setupLink";

// Confirm step for a setup link. A link can come from anyone, so the modal names
// the server host and sends nothing until the user confirms.
export class SetupConfirmModal extends Modal {
  private confirmed = false;
  private abort = new AbortController();
  private confirmBtn: HTMLButtonElement | null = null;
  private statusEl: HTMLElement | null = null;

  constructor(
    app: App,
    private link: SetupLink,
    private replacing: boolean,
    // Runs the redeem and the save. Resolves when done; the signal fires on cancel.
    private run: (signal: AbortSignal) => Promise<void>
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    this.setTitle("Set up Obsyncian sync");

    contentEl.createEl("p", { text: "This link connects this vault to the server:" });
    contentEl.createEl("p", { text: this.link.host, cls: "obsyncian-setup-host" });
    contentEl.createEl("p", { text: "Only continue if you trust this server. It will receive and store your notes." });

    if (this.link.insecure) {
      contentEl.createEl("p", {
        text: "This location uses http. The token and your notes travel unencrypted.",
        cls: "obsyncian-setup-warning",
      });
    }
    if (this.replacing) {
      contentEl.createEl("p", {
        text: "Confirming replaces the vault location and access token that this vault uses now.",
        cls: "mod-warning obsyncian-setup-replace",
      });
    }
    this.statusEl = contentEl.createEl("p", { cls: "setting-item-description" });

    new Setting(contentEl)
      .addButton((b) => {
        b.setButtonText("Connect").setCta().onClick(() => void this.confirm());
        this.confirmBtn = b.buttonEl;
      })
      .addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()));
  }

  private async confirm(): Promise<void> {
    if (this.confirmed) return;
    this.confirmed = true;
    this.confirmBtn?.setAttribute("disabled", "true");
    this.statusEl?.setText("Connecting…");
    try {
      await this.run(this.abort.signal);
    } finally {
      this.close();
    }
  }

  // Closing during the request is a cancel: the run settles with nothing saved.
  onClose(): void {
    this.abort.abort();
    this.contentEl.empty();
  }
}
