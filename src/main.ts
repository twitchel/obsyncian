// src/main.ts
import { Plugin, TFile } from "obsidian";
import { DEFAULT_SETTINGS, ObsyncianSettings } from "./settings";
import { ObsyncianSettingTab } from "./SettingsTab";
import { createLocalPouch, createRemotePouch } from "./db/createPouch";
import { LocalDatabase } from "./db/LocalDatabase";
import { Replicator } from "./db/Replicator";
import { ObsidianVaultAdapter } from "./vault/ObsidianVaultAdapter";
import { ChangeSuppressor } from "./vault/ChangeSuppressor";
import { VaultWatcher } from "./vault/VaultWatcher";
import { VaultWriter } from "./vault/VaultWriter";
import { Reconciler } from "./sync/Reconciler";
import { StatusBar } from "./ui/StatusBar";

export default class ObsyncianPlugin extends Plugin {
  settings!: ObsyncianSettings;

  private localDb!: LocalDatabase;
  private replicator: Replicator | null = null;
  private statusBar!: StatusBar;
  private watcher!: VaultWatcher;
  private writer!: VaultWriter;
  private unsubscribers: Array<() => void> = [];

  async onload(): Promise<void> {
    await this.loadSettings();
    this.addSettingTab(new ObsyncianSettingTab(this.app, this));

    this.statusBar = new StatusBar(this.addStatusBarItem());
    this.statusBar.update("idle");

    const localPouch = createLocalPouch(this.localDbName());
    this.localDb = new LocalDatabase(localPouch);

    const adapter = new ObsidianVaultAdapter(this.app.vault);
    const suppressor = new ChangeSuppressor();
    this.watcher = new VaultWatcher(this.localDb, adapter, suppressor);
    this.writer = new VaultWriter(adapter, suppressor);

    // Vault -> DB
    this.registerEvent(
      this.app.vault.on("create", (f) => {
        if (f instanceof TFile) void this.watcher.onCreateOrModify(f.path);
      })
    );
    this.registerEvent(
      this.app.vault.on("modify", (f) => {
        if (f instanceof TFile) void this.watcher.onCreateOrModify(f.path);
      })
    );
    this.registerEvent(
      this.app.vault.on("delete", (f) => void this.watcher.onDelete(f.path))
    );
    this.registerEvent(
      this.app.vault.on("rename", (f, oldPath) => {
        if (f instanceof TFile) void this.watcher.onRename(oldPath, f.path);
      })
    );

    // DB -> Vault
    this.unsubscribers.push(
      this.localDb.onChange((doc) => void this.writer.apply(doc))
    );

    this.addCommand({
      id: "obsyncian-restart-sync",
      name: "Restart sync",
      callback: () => this.restartSync(),
    });

    // Reconcile once the workspace is ready, then start replication.
    this.app.workspace.onLayoutReady(async () => {
      const reconciler = new Reconciler(this.localDb, adapter, this.watcher, this.writer);
      await reconciler.run();
      this.startSync(localPouch);
    });
  }

  onunload(): void {
    this.stopSync();
    for (const u of this.unsubscribers) u();
    this.unsubscribers = [];
  }

  // `appId` exists at runtime but is absent from the published typings.
  private localDbName(): string {
    const appId = (this.app as unknown as { appId?: string }).appId;
    return `obsyncian-${appId ?? "vault"}`;
  }

  private startSync(localPouch: PouchDB.Database): void {
    if (!this.settings.serverUrl) {
      this.statusBar.update("idle");
      return;
    }
    const remote = createRemotePouch(this.settings);
    this.replicator = new Replicator(localPouch, remote);
    this.unsubscribers.push(
      this.replicator.onStatus((s) => this.statusBar.update(s))
    );
    this.replicator.start();
  }

  private stopSync(): void {
    this.replicator?.stop();
    this.replicator = null;
  }

  restartSync(): void {
    this.stopSync();
    const localPouch = createLocalPouch(this.localDbName());
    this.startSync(localPouch);
  }

  async loadSettings(): Promise<void> {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }
}
