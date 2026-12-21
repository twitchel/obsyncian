// src/setup/handleSetupLink.ts
import { Notice, requestUrl } from "obsidian";
import type VadeVaultPlugin from "../main";
import { scrubError } from "../errors";
import { createRemotePouch } from "../db/createPouch";
import { Replicator } from "../db/Replicator";
import { HttpPost, redeemSetupCode } from "./redeem";
import { SetupConfirmModal } from "./SetupModal";
import { parseSetupLink } from "./setupLink";
import { saveSetup } from "./saveSetup";

// The real HTTP layer. throw:false keeps a 404 an answer, not an exception.
const post: HttpPost = async (url, body) => {
  const res = await requestUrl({
    url,
    method: "POST",
    contentType: "application/json",
    body: JSON.stringify(body),
    throw: false,
  });
  let json: unknown = null;
  try {
    json = res.json;
  } catch {
    // Not JSON: leave null.
  }
  return { status: res.status, json };
};

// Protocol handler for obsidian://vadevault-setup.
export function handleSetupLink(plugin: VadeVaultPlugin, params: Record<string, string>): void {
  const parsed = parseSetupLink(params);
  if (!parsed.ok) {
    new Notice(`VadeVault: ${parsed.error}`);
    return;
  }
  const { link } = parsed;
  const replacing = Boolean(plugin.settings.vaultLocation || plugin.settings.accessToken);

  new SetupConfirmModal(plugin.app, link, replacing, async (signal) => {
    const result = await redeemSetupCode(link, post, { signal });
    if (!result.ok) {
      // A cancel closes the modal itself; the message still tells the user the state.
      new Notice(`VadeVault: ${result.message}`, 10_000);
      return;
    }
    if (signal.aborted) return;

    const saved = await saveSetup(plugin, result.location, result.token);
    if (!saved.ok) {
      new Notice(`VadeVault: ${saved.message}`, 10_000);
      return;
    }

    const test = await testConnection(plugin);
    // A new location needs a reload: the local database is named per vault location.
    new Notice(
      `VadeVault: ${test}. Reload Obsidian to start syncing with this vault location.`,
      10_000
    );
  }).open();
}

async function testConnection(plugin: VadeVaultPlugin): Promise<string> {
  try {
    const remote = createRemotePouch(plugin.settings);
    const r = await new Replicator(remote, remote).testConnection();
    return r.ok ? "Setup saved, connection OK" : `Setup saved, but the connection test failed: ${r.error}`;
  } catch (e) {
    return `Setup saved, but the connection test failed: ${scrubError(e, [plugin.settings.accessToken])}`;
  }
}
