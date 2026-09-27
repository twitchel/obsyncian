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

    // Vault -> DB. Every handler is fire-and-forget, so each one reports its own
    // failure: without this a rejected write is an unhandled rejection in the
    // console while the status bar still claims the vault is synced.
    this.registerEvent(
      this.app.vault.on("create", (f) => {
        if (f instanceof TFile) this.track(this.watcher.onCreateOrModify(f.path));
      })
    );
    this.registerEvent(
      this.app.vault.on("modify", (f) => {
        if (f instanceof TFile) this.track(this.watcher.onCreateOrModify(f.path));
      })
    );
    // No TFile guard: a folder delete arrives as one event and the watcher fans
    // it out to the notes beneath it.
    this.registerEvent(
      this.app.vault.on("delete", (f) => this.track(this.watcher.onDelete(f.path)))
    );
    this.registerEvent(
      this.app.vault.on("rename", (f, oldPath) =>
        this.track(this.watcher.onRename(oldPath, f.path))
      )
    );

    this.addCommand({
      id: "obsyncian-restart-sync",
      name: "Restart sync",
      callback: () => this.restartSync(),
    });

    // Reconcile once the workspace is ready, THEN enable live DB->vault writes,
    // then start replication. The spec requires reconciliation to complete
    // before live writes: subscribing earlier races the reconciler and lets
    // feed-driven writes arm the suppressor, which would silently swallow the
    // reconciler's own push for that path.
    this.app.workspace.onLayoutReady(async () => {
      const reconciler = new Reconciler(this.localDb, adapter, this.watcher, this.writer);
      await reconciler.run();

      this.unsubscribers.push(
        this.localDb.onChange((doc) => {
          void this.writer.apply(doc).catch((e) => this.reportFailure(e));
        })
      );

      this.startSync(localPouch);
    });
  }

  onunload(): void {
    this.stopSync();
    for (const u of this.unsubscribers) u();
    this.unsubscribers = [];
  }

  // Surface a background failure instead of letting it vanish into an unhandled
  // rejection while the status bar still reads "Synced".
  private track(p: Promise<void>): void {
    void p.catch((e) => this.reportFailure(e));
  }

  private reportFailure(e: unknown): void {
    // PouchDB/vault errors carry no credential, but never interpolate settings.
    console.error("Obsyncian: sync operation failed", e);
    this.statusBar.update("error");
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
