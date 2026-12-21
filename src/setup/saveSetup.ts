// src/setup/saveSetup.ts
import type { VadeVaultSettings } from "../settings";

// The plugin methods the setup link needs. VadeVaultPlugin implements them.
export interface SetupTarget {
  settings: VadeVaultSettings;
  setAccessToken(token: string): Promise<boolean>;
  saveSettings(): Promise<void>;
}

export type SaveSetupResult = { ok: true } | { ok: false; message: string };

// Saves a redeemed setup. The token goes first: if SecretStorage fails, the
// location stays as it is, so the setup is not half saved.
export async function saveSetup(target: SetupTarget, location: string, token: string): Promise<SaveSetupResult> {
  if (!(await target.setAccessToken(token))) {
    return {
      ok: false,
      message: "Could not store the access token in Obsidian's secret storage. Setup was not saved.",
    };
  }
  target.settings.vaultLocation = location;
  await target.saveSettings();
  return { ok: true };
}
