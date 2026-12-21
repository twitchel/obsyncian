// src/main.ts
import { Notice, Plugin, TAbstractFile, TFile, TFolder } from "obsidian";
import { DEFAULT_SETTINGS, ObsyncianSettings, settingsError } from "./settings";
import { localDbName } from "./db/localDbName";
import { ObsyncianSettingTab } from "./SettingsTab";
import { createLocalPouch, createRemotePouch } from "./db/createPouch";
import { LocalDatabase } from "./db/LocalDatabase";
import { Replicator } from "./db/Replicator";
import { ObsidianVaultAdapter } from "./vault/ObsidianVaultAdapter";
import { ChangeSuppressor } from "./vault/ChangeSuppressor";
import { VaultEntryKind, VaultWatcher } from "./vault/VaultWatcher";
import { VaultWriter } from "./vault/VaultWriter";
import { Reconciler } from "./sync/Reconciler";
import { reconcileSafely } from "./sync/reconcileSafely";
import { scrubError } from "./errors";
import { StatusBar } from "./ui/StatusBar";
import { handleSetupLink } from "./setup/handleSetupLink";

function kindOf(f: TAbstractFile): VaultEntryKind {
  return f instanceof TFolder ? "folder" : "file";
}

export default class ObsyncianPlugin extends Plugin {
  settings!: ObsyncianSettings;

  // The one local handle: LocalDatabase and every replicator share it.
  private localPouch: PouchDB.Database | null = null;
  private localPouchName: string | null = null;
  private localDb!: LocalDatabase;
  private replicator: Replicator | null = null;
  private statusBar!: StatusBar;
  private watcher!: VaultWatcher;
  private writer!: VaultWriter;
  private unsubscribers: Array<() => void> = [];

  async onload(): Promise<void> {
    await this.loadSettings();
    this.addSettingTab(new ObsyncianSettingTab(this.app, this));
    this.registerObsidianProtocolHandler("vadevault-setup", (params) =>
      handleSetupLink(this, params)
    );

    const item = this.addStatusBarItem();
    this.statusBar = new StatusBar(
      {
        setText: (t) => item.setText(t),
        setTooltip: (t) => (t ? item.setAttr("aria-label", t) : item.removeAttribute("aria-label")),
      },
      (m) => new Notice(`Obsyncian: ${m}`)
    );
    this.statusBar.update("idle");

    // Without a vault id (or app id) no safe local DB name exists, so nothing
    // is wired. Setting the vault location needs a plugin reload (see restartSync).
    this.localPouchName = this.currentDbName();
    if (!this.localPouchName) {
      this.statusBar.update("idle");
      return;
    }
    this.localPouch = createLocalPouch(this.localPouchName);
    this.localDb = new LocalDatabase(this.localPouch);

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
    // Pass the kind from the event: a folder can be named "Archive.md", so the
    // watcher must not infer file-vs-folder from the path.
    this.registerEvent(
      this.app.vault.on("delete", (f) =>
        this.track(this.watcher.onDelete(f.path, kindOf(f)))
      )
    );
    this.registerEvent(
      this.app.vault.on("rename", (f, oldPath) =>
        this.track(this.watcher.onRename(oldPath, f.path, kindOf(f)))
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
      // A failed reconcile is reported, but live sync still starts.
      await reconcileSafely(reconciler, (e) => this.reportFailure(e));

      this.unsubscribers.push(
        this.localDb.onChange((doc) => {
          void this.writer.apply(doc).catch((e) => this.reportFailure(e));
        })
      );

      this.startSync(this.localPouch!);
    });
  }

  onunload(): void {
    this.stopSync();
    for (const u of this.unsubscribers) u();
    this.unsubscribers = [];
    void this.localPouch?.close();
  }

  // Surface a background failure instead of letting it vanish into an unhandled
  // rejection while the status bar still reads "Synced".
  private track(p: Promise<void>): void {
    void p.catch((e) => this.reportFailure(e));
  }

  private reportFailure(e: unknown): void {
    const detail = scrubError(e, this.secrets());
    console.error(`Obsyncian: sync operation failed: ${detail}`);
    this.statusBar.update("error", detail);
  }

  private secrets(): string[] {
    return [this.settings.accessToken];
  }

  // `appId` exists at runtime but is absent from the published typings.
  private currentDbName(): string | null {
    const appId = (this.app as unknown as { appId?: string }).appId;
    return localDbName(appId, this.settings.vaultLocation);
  }

  private startSync(localPouch: PouchDB.Database): void {
    const configError = settingsError(this.settings);
    if (configError) {
      // Not an error state when nothing is configured yet — only once the user
      // has started filling it in and left it unusable.
      const started = this.settings.vaultLocation || this.settings.accessToken;
      this.statusBar.update(started ? "error" : "idle");
      if (started) console.warn(`Obsyncian: sync not started — ${configError}`);
      return;
    }
    const remote = createRemotePouch(this.settings);
    this.replicator = new Replicator(localPouch, remote);
    this.unsubscribers.push(
      this.replicator.onStatus((s, d) => this.statusBar.update(s, d))
    );
    this.replicator.start();
  }

  private stopSync(): void {
    this.replicator?.stop();
    this.replicator = null;
  }

  restartSync(): void {
    this.stopSync();
    // The local DB is bound to one server vault. Replicating it to another
    // vault would copy this vault's notes there, so require a reload instead.
    if (!this.localPouch || this.currentDbName() !== this.localPouchName) {
      this.statusBar.update("error", "Reload Obsidian to use this vault location.");
      return;
    }
    this.startSync(this.localPouch);
  }

  async loadSettings(): Promise<void> {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }
}
