// src/db/localDbName.ts
import { vaultIdFor } from "../settings";

// Name of the local PouchDB for one (Obsidian vault, server vault) pair.
// IndexedDB is shared by every Obsidian vault on the device, so the app id
// separates local vaults; the server vault id separates replication targets.
// Null when either is missing: a shared fallback name would let two vaults
// write into one database, so the caller must not open one.
export function localDbName(appId: string | undefined, vaultLocation: string): string | null {
  const vaultId = vaultIdFor(vaultLocation);
  if (!appId || !vaultId) return null;
  return `vadevault-${appId}-${vaultId}`;
}
