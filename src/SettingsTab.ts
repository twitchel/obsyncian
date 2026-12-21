// src/SettingsTab.ts
import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import type ObsyncianPlugin from "./main";
import { isInsecureRemote, settingsError } from "./settings";
import { createRemotePouch } from "./db/createPouch";
import { Replicator } from "./db/Replicator";

export class ObsyncianSettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: ObsyncianPlugin) {
    super(app, plugin);
  }

  private banner(containerEl: HTMLElement, cls: string): HTMLElement {
    const el = containerEl.createEl("div", { cls });
    el.style.border = "1px solid var(--background-modifier-border)";
    el.style.borderRadius = "6px";
    el.style.padding = "8px 10px";
    el.style.marginBottom = "12px";
    el.style.fontSize = "var(--font-ui-smaller)";
    return el;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("h2", { text: "Obsyncian" });

    // Security notice: the access token is stored unencrypted in this plugin's
    // data.json (inside the vault). Warn the user so they don't sync it around.
    const warn = this.banner(containerEl, "obsyncian-warning");
    warn.createEl("strong", { text: "Security: " });
    warn.appendText(
      "Your access token is stored unencrypted in this plugin's " +
        "data.json inside the vault. Exclude .obsidian/plugins/obsyncian/data.json " +
        "from any external sync (git, Dropbox, iCloud). If the token leaks, " +
        "revoke it on your Obsyncian server."
    );

    // Advisory only: never blocks save or sync.
    const httpWarn = containerEl.createEl("div", {
      cls: "obsyncian-http-warning",
      text: "This location uses http. The token and your notes travel unencrypted. Use https when the server has it.",
    });
    httpWarn.style.fontSize = "var(--font-ui-smaller)";
    httpWarn.style.color = "var(--text-warning)";
    const showHttpWarn = () => {
      httpWarn.style.display = isInsecureRemote(this.plugin.settings.vaultLocation) ? "" : "none";
    };
    showHttpWarn();

    new Setting(containerEl)
      .setName("Vault location")
      .setDesc("The vault location from your Obsyncian server, e.g. https://vadevault.example.com/v/<vault id>.")
      .addText((t) =>
        t.setValue(this.plugin.settings.vaultLocation).onChange(async (v) => {
          this.plugin.settings.vaultLocation = v.trim();
          showHttpWarn();
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Access token")
      .setDesc("The access token issued for this vault. It starts with vvt_.")
      .addText((t) => {
        t.inputEl.type = "password";
        t.setValue(this.plugin.settings.accessToken).onChange(async (v) => {
          this.plugin.settings.accessToken = v.trim();
          await this.plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName("Test connection")
      .setDesc("Verify the server and vault are reachable.")
      .addButton((b) =>
        b.setButtonText("Test").onClick(async () => {
          // Check the configuration first: PouchDB would treat a non-URL server
          // name as a local database and report success without contacting one.
          const configError = settingsError(this.plugin.settings);
          if (configError) {
            new Notice(configError);
            return;
          }
          const remote = createRemotePouch(this.plugin.settings);
          const rep = new Replicator(remote, remote);
          const result = await rep.testConnection();
          new Notice(result.ok ? "Connection OK" : `Failed: ${result.error}`);
        })
      );

    new Setting(containerEl)
      .setName("Restart sync")
      .setDesc("Apply settings changes by restarting replication.")
      .addButton((b) =>
        b.setButtonText("Restart").onClick(() => this.plugin.restartSync())
      );
  }
}
