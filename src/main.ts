import { Plugin } from "obsidian";
import { DEFAULT_SETTINGS, ObsyncianSettings } from "./settings";
import { ObsyncianSettingTab } from "./SettingsTab";

export default class ObsyncianPlugin extends Plugin {
  settings: ObsyncianSettings = { ...DEFAULT_SETTINGS };

  async onload(): Promise<void> {
    await this.loadSettings();
    this.addSettingTab(new ObsyncianSettingTab(this.app, this));
    console.log("Obsyncian loaded");
  }

  onunload(): void {
    console.log("Obsyncian unloaded");
  }

  async loadSettings(): Promise<void> {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  // Replication is wired up in Task 13; until then this only reports intent so a
  // half-wired build cannot look like it is syncing.
  restartSync(): void {
    console.log("Obsyncian: restartSync requested (replication not wired yet)");
  }
}
