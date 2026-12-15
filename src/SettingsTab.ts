// src/SettingsTab.ts
import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import type ObsyncianPlugin from "./main";
import { isInsecureServerUrl, settingsError } from "./settings";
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

    // Security notice: the sync credential is stored unencrypted in this plugin's
    // data.json (inside the vault). Warn the user so they don't sync it around.
    const warn = this.banner(containerEl, "obsyncian-warning");
    warn.createEl("strong", { text: "Security: " });
    warn.appendText(
      "Your sync username/password are stored unencrypted in this plugin's " +
        "data.json inside the vault. Exclude .obsidian/plugins/obsyncian/data.json " +
        "from any external sync (git, Dropbox, iCloud). If a credential leaks, " +
        "rotate it on your Obsyncian server."
    );

    // Cleartext-transport warning: http: to a non-loopback host would send the
    // credential in the clear. Created once and toggled in place (no full
    // re-render, which would drop text-field focus mid-typing).
    const insecure = this.banner(containerEl, "obsyncian-insecure");
    insecure.style.borderColor = "var(--text-error)";
    insecure.createEl("strong", { text: "Insecure connection: " });
    insecure.appendText(
      "Server URL uses http:// to a remote host, so your credential and notes " +
        "travel unencrypted. Use https:// for anything other than localhost."
    );
    const refreshInsecure = () => {
      insecure.style.display = isInsecureServerUrl(this.plugin.settings.serverUrl) ? "" : "none";
    };
    refreshInsecure();

    new Setting(containerEl)
      .setName("Server URL")
      .setDesc("Your Obsyncian server, e.g. https://sync.example.com")
      .addText((t) =>
        t
          .setValue(this.plugin.settings.serverUrl)
          .onChange(async (v) => {
            this.plugin.settings.serverUrl = v.trim();
            await this.plugin.saveSettings();
            refreshInsecure();
          })
      );

    new Setting(containerEl)
      .setName("Vault ID")
      .setDesc("The vault id issued by your Obsyncian server.")
      .addText((t) =>
        t.setValue(this.plugin.settings.vaultId).onChange(async (v) => {
          this.plugin.settings.vaultId = v.trim();
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Sync username")
      .setDesc("Username of the sync credential issued for this vault.")
      .addText((t) =>
        t.setValue(this.plugin.settings.syncUsername).onChange(async (v) => {
          this.plugin.settings.syncUsername = v.trim();
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Sync password")
      .setDesc("Password of the sync credential issued for this vault.")
      .addText((t) => {
        t.inputEl.type = "password";
        t.setValue(this.plugin.settings.syncPassword).onChange(async (v) => {
          this.plugin.settings.syncPassword = v;
          await this.plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName("Test connection")
      .setDesc("Verify the server and vault credential are reachable.")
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
