import { Plugin } from "obsidian";

export default class ObsyncianPlugin extends Plugin {
  async onload(): Promise<void> {
    console.log("Obsyncian loaded");
  }

  onunload(): void {
    console.log("Obsyncian unloaded");
  }
}
