// src/secrets/SecretStore.ts

// The seam over Obsidian's SecretStorage, so the token logic runs under vitest.
export interface SecretStore {
  get(id: string): string | null;
  set(id: string, value: string): void; // throws on an invalid id
}
