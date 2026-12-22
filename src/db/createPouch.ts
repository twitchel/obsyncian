// src/db/createPouch.ts
import PouchDB from "pouchdb-core";
import idb from "pouchdb-adapter-idb";
import http from "pouchdb-adapter-http";
import replication from "pouchdb-replication";
import { VadeVaultSettings, remoteUrlFor } from "../settings";
import { obsidianFetch } from "./obsidianFetch";
import { bearerFetch } from "./httpAuth";
import { ServerCheck, checkServerVersion } from "./serverVersion";

PouchDB.plugin(idb).plugin(http).plugin(replication);

export function createLocalPouch(name: string): PouchDB.Database {
  return new PouchDB(name, { adapter: "idb" });
}

// Remote handle for the server gateway. Routes HTTP through Obsidian's
// requestUrl (bypasses CORS) and never probe-creates the DB (the sync credential
// cannot create databases — vaults are admin-provisioned server-side).
export function createRemotePouch(settings: VadeVaultSettings): PouchDB.Database {
  const url = remoteUrlFor(settings);

  // Attaches the Bearer token only for requests to the vault location's origin.
  const authedFetch = bearerFetch(obsidianFetch, settings.vaultLocation, settings.accessToken);

  const options = { skip_setup: true, fetch: authedFetch };
  // Cast: `fetch` is a valid PouchDB option but may be absent from the typings.
  return new PouchDB(url, options as PouchDB.Configuration.RemoteDatabaseConfiguration);
}

// The server version check for the vault location. It uses the plain fetch, so
// no token is attached: the endpoint is public.
export function createServerCheck(settings: VadeVaultSettings): () => Promise<ServerCheck> {
  return () => checkServerVersion(new URL(remoteUrlFor(settings)).origin, obsidianFetch);
}

export { PouchDB };
