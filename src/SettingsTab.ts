// src/SettingsTab.ts
import { App, Notice, PluginSettingTab, SecretComponent, Setting } from "obsidian";
import type VadeVaultPlugin from "./main";
import {
  DEFAULT_ACCESS_TOKEN_SECRET_ID,
  DEFAULT_MAX_FILE_MB,
  isInsecureRemote,
  settingsError,
} from "./settings";
import { MAX_FILE_BYTES } from "./model/ChunkDoc";
import { createRemotePouch, createServerCheck } from "./db/createPouch";
import { Replicator } from "./db/Replicator";

const SECRET_ID_PATTERN = /^[a-z0-9-]+$/;
const MAX_FILE_MB = MAX_FILE_BYTES / (1024 * 1024);

export class VadeVaultSettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: VadeVaultPlugin) {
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
    containerEl.createEl("h2", { text: "VadeVault" });

    // Security notice: SecretStorage keeps the token out of the vault, but any
    // plugin can read it by id.
    const warn = this.banner(containerEl, "vadevault-warning");
    warn.createEl("strong", { text: "Security: " });
    warn.appendText(
      "Your access token is in Obsidian's secret storage, not in the vault. " +
        "Other plugins can read it. If the token leaks, revoke it on your VadeVault server."
    );

    // Advisory only: never blocks save or sync.
    const httpWarn = containerEl.createEl("div", {
      cls: "vadevault-http-warning",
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
      .setDesc("The vault location from your VadeVault server, e.g. https://vadevault.example.com/v/<vault id>.")
      .addText((t) =>
        t.setValue(this.plugin.settings.vaultLocation).onChange(async (v) => {
          this.plugin.settings.vaultLocation = v.trim();
          showHttpWarn();
          await this.plugin.saveSettings();
        })
      );

    // The component gives a secret id, not the token. An empty choice falls back
    // to the default id, as a load does.
    new Setting(containerEl)
      .setName("Access token")
      .setDesc("The access token issued for this vault. It starts with vvt_.")
      .addComponent((el) =>
        new SecretComponent(this.app, el)
          .setValue(this.plugin.settings.accessTokenSecretId)
          .onChange(async (value) => {
            // Ids are lowercase alphanumeric with dashes. A vvt_ token has "_", so
            // this check keeps a token out of data.json.
            if (value && !SECRET_ID_PATTERN.test(value)) return;
            const id = value || DEFAULT_ACCESS_TOKEN_SECRET_ID;
            this.plugin.settings.accessTokenSecretId = id;
            this.plugin.settings.accessToken = this.plugin.secretStore()?.get(id) ?? "";
            await this.plugin.saveSettings();
          })
      );

    // A value that is not a positive number is not saved.
    new Setting(containerEl)
      .setName("Maximum file size (MB)")
      .setDesc(
        `A larger file does not sync, in either direction. 1 MB is 1,048,576 bytes. ` +
          `The default is ${DEFAULT_MAX_FILE_MB}. The highest value is ${MAX_FILE_MB}.`
      )
      .addText((t) =>
        t.setValue(String(this.plugin.settings.maxFileMB)).onChange(async (v) => {
          const mb = Number(v.trim());
          if (!Number.isFinite(mb) || mb <= 0) return;
          this.plugin.settings.maxFileMB = Math.min(mb, MAX_FILE_MB);
          await this.plugin.saveSettings();
        })
      );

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
          const rep = new Replicator(remote, remote, {
            serverCheck: createServerCheck(this.plugin.settings),
          });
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
