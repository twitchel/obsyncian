// src/main.ts
import { Notice, Plugin, SecretStorage, TAbstractFile, TFile, TFolder } from "obsidian";
import { VadeVaultSettings, maxFileBytes, settingsError, toPersisted } from "./settings";
import type { SecretStore } from "./secrets/SecretStore";
import { migrateToken, setAccessToken } from "./secrets/accessToken";
import { localDbName } from "./db/localDbName";
import { VadeVaultSettingTab } from "./SettingsTab";
import { createLocalPouch, createRemotePouch, createServerCheck } from "./db/createPouch";
import { LocalDatabase } from "./db/LocalDatabase";
import { Replicator } from "./db/Replicator";
import { ObsidianVaultAdapter } from "./vault/ObsidianVaultAdapter";
import { ChangeSuppressor } from "./vault/ChangeSuppressor";
import { VaultEntryKind, VaultWatcher } from "./vault/VaultWatcher";
import { VaultWriter } from "./vault/VaultWriter";
import { FileSizeLimit } from "./vault/FileSizeLimit";
import { ConflictResolver, conflictNoticeText } from "./conflict/ConflictResolver";
import { BinaryResolver } from "./conflict/BinaryResolver";
import { Reconciler } from "./sync/Reconciler";
import { reconcileSafely } from "./sync/reconcileSafely";
import { scrubError } from "./errors";
import { StatusBar } from "./ui/StatusBar";
import { handleSetupLink } from "./setup/handleSetupLink";

function kindOf(f: TAbstractFile): VaultEntryKind {
  return f instanceof TFolder ? "folder" : "file";
}

export default class VadeVaultPlugin extends Plugin {
  settings!: VadeVaultSettings;

  // The one local handle: LocalDatabase and every replicator share it.
  private localPouch: PouchDB.Database | null = null;
  private localPouchName: string | null = null;
  private localDb!: LocalDatabase;
  private replicator: Replicator | null = null;
  private statusBar!: StatusBar;
  private watcher!: VaultWatcher;
  private writer!: VaultWriter;
  private reconciler!: Reconciler;
  private conflictResolver!: ConflictResolver;
  // False until the start-up ends: the vault is format 2 and the Reconciler runs.
  private vaultReady = false;
  private unsubscribers: Array<() => void> = [];

  async onload(): Promise<void> {
    await this.loadSettings();
    this.addSettingTab(new VadeVaultSettingTab(this.app, this));
    this.registerObsidianProtocolHandler("vadevault-setup", (params) =>
      handleSetupLink(this, params)
    );

    const item = this.addStatusBarItem();
    this.statusBar = new StatusBar(
      {
        setText: (t) => item.setText(t),
        setTooltip: (t) => (t ? item.setAttr("aria-label", t) : item.removeAttribute("aria-label")),
      },
      (m) => new Notice(`VadeVault: ${m}`)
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
    // One limit for both directions. It reads the setting on each call, so a
    // change applies with no reload.
    const limit = new FileSizeLimit(
      () => maxFileBytes(this.settings),
      (m) => new Notice(`VadeVault: ${m}`)
    );
    this.watcher = new VaultWatcher(this.localDb, adapter, suppressor, limit);
    this.writer = new VaultWriter(adapter, suppressor, this.localDb, limit);
    this.unsubscribers.push(this.writer.onPendingCount((n) => this.statusBar.setPending(n)));
    this.reconciler = new Reconciler(this.localDb, adapter, this.watcher, this.writer);
    // A binary conflict resolves by last write; a note conflict waits in the queue.
    this.conflictResolver = new ConflictResolver(
      this.localDb,
      new BinaryResolver(this.localDb, adapter),
      (e) => this.reportFailure(e)
    );
    this.unsubscribers.push(
      this.conflictResolver.onChange((q) => this.statusBar.setConflicts(q.size))
    );

    // Vault -> DB. Every handler is fire-and-forget, so each one reports its own
    // failure: without this a rejected write is an unhandled rejection in the
    // console while the status bar still claims the vault is synced.
    this.registerEvent(
      this.app.vault.on("create", (f) => {
        if (f instanceof TFile) this.watch(() => this.watcher.onCreateOrModify(f.path));
      })
    );
    this.registerEvent(
      this.app.vault.on("modify", (f) => {
        if (f instanceof TFile) this.watch(() => this.watcher.onCreateOrModify(f.path));
      })
    );
    // Pass the kind from the event: a folder can be named "Archive.md", so the
    // watcher must not infer file-vs-folder from the path.
    this.registerEvent(
      this.app.vault.on("delete", (f) =>
        this.watch(() => this.watcher.onDelete(f.path, kindOf(f)))
      )
    );
    this.registerEvent(
      this.app.vault.on("rename", (f, oldPath) =>
        this.watch(() => this.watcher.onRename(oldPath, f.path, kindOf(f)))
      )
    );

    this.addCommand({
      id: "restart-sync",
      name: "Restart sync",
      callback: () => this.restartSync(),
    });

    // Lists the queue. The modal that resolves a note conflict comes later.
    this.addCommand({
      id: "resolve-conflicts",
      name: "Resolve conflicts",
      callback: () =>
        new Notice(`VadeVault: ${conflictNoticeText([...this.conflictResolver.conflicts().keys()])}`),
    });

    // Start once the workspace is ready. The Replicator migrates a format 1
    // vault (or waits for it), then calls reconcileOnce, then starts live sync.
    this.app.workspace.onLayoutReady(() => this.startSync(this.localPouch!));
  }

  // Reconcile, THEN enable live DB->vault writes. Subscribing earlier races the
  // reconciler and lets feed-driven writes arm the suppressor, which would
  // silently swallow the reconciler's own push for that path. Runs once.
  private async reconcileOnce(): Promise<void> {
    if (this.vaultReady) return;
    this.vaultReady = true;
    // A failed reconcile is reported, but live sync still starts.
    await reconcileSafely(this.reconciler, (e) => this.reportFailure(e));

    // A chunk arrival retries the file docs that wait for it.
    this.unsubscribers.push(
      this.localDb.onChange(
        (doc) => {
          void this.writer.apply(doc).catch((e) => this.reportFailure(e));
        },
        (chunkId) => {
          void this.writer.chunkArrived(chunkId).catch((e) => this.reportFailure(e));
        }
      )
    );

    // The scan runs after the Reconciler and the feed. A failed scan is
    // reported; live sync goes on.
    this.unsubscribers.push(() => this.conflictResolver.stop());
    await this.conflictResolver.start().catch((e) => this.reportFailure(e));
  }

  onunload(): void {
    this.stopSync();
    for (const u of this.unsubscribers) u();
    this.unsubscribers = [];
    void this.localPouch?.close();
  }

  // Vault events before the start-up ends are dropped: a write then would put
  // v2 docs into a format 1 vault. The Reconciler picks up those edits by mtime.
  private watch(op: () => Promise<void>): void {
    if (this.vaultReady) this.track(op());
  }

  // Surface a background failure instead of letting it vanish into an unhandled
  // rejection while the status bar still reads "Synced".
  private track(p: Promise<void>): void {
    void p.catch((e) => this.reportFailure(e));
  }

  private reportFailure(e: unknown): void {
    const detail = scrubError(e, this.secrets());
    console.error(`VadeVault: sync operation failed: ${detail}`);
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
      if (started) console.warn(`VadeVault: sync not started — ${configError}`);
      return;
    }
    const remote = createRemotePouch(this.settings);
    this.replicator = new Replicator(localPouch, remote, {
      beforeLive: () => this.reconcileOnce(),
      serverCheck: createServerCheck(this.settings),
    });
    this.unsubscribers.push(
      this.replicator.onStatus((s, d) => this.statusBar.update(s, d))
    );
    void this.replicator.start();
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

  // Also moves a token left in data.json into SecretStorage.
  async loadSettings(): Promise<void> {
    const { settings, save } = migrateToken(await this.loadData(), this.secretStore());
    this.settings = settings;
    if (!save) return;
    try {
      await this.saveData(save);
    } catch (e) {
      // The token is now in both places. The next load saves again.
      console.warn(`VadeVault: could not save settings after token migration: ${scrubError(e, this.secrets())}`);
    }
  }

  // Persisted fields only: the token stays out of data.json.
  async saveSettings(): Promise<void> {
    await this.saveData(toPersisted(this.settings));
  }

  // Stores the token in SecretStorage, reads it back, then saves the settings.
  // False when the store fails; the old token stays in use.
  async setAccessToken(token: string): Promise<boolean> {
    if (!setAccessToken(this.settings, this.secretStore(), token)) return false;
    await this.saveSettings();
    return true;
  }

  // Adapter over app.secretStorage. Null if the app has none (below minAppVersion).
  secretStore(): SecretStore | null {
    const storage = (this.app as { secretStorage?: SecretStorage }).secretStorage;
    if (!storage) return null;
    return {
      get: (id) => storage.getSecret(id),
      set: (id, value) => storage.setSecret(id, value),
    };
  }
}
