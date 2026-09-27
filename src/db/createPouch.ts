// src/db/createPouch.ts
import PouchDB from "pouchdb-core";
import idb from "pouchdb-adapter-idb";
import http from "pouchdb-adapter-http";
import replication from "pouchdb-replication";
import { ObsyncianSettings, remoteUrlFor } from "../settings";
import { obsidianFetch } from "./obsidianFetch";
import { authHeadersFor } from "./httpAuth";

PouchDB.plugin(idb).plugin(http).plugin(replication);

export function createLocalPouch(name: string): PouchDB.Database {
  return new PouchDB(name, { adapter: "idb" });
}

// Remote handle for the obsyncian-server gateway. Routes HTTP through Obsidian's
// requestUrl (bypasses CORS) and never probe-creates the DB (the sync credential
// cannot create databases — vaults are admin-provisioned server-side).
export function createRemotePouch(settings: ObsyncianSettings): PouchDB.Database {
  const url = remoteUrlFor(settings);

  // Origin-scoped, auth-injecting fetch: attaches Basic auth only for requests to
  // the configured server's origin, so the credential never leaks to another host.
  const authedFetch = (input: string | Request, init?: RequestInit): Promise<Response> => {
    const reqUrl = typeof input === "string" ? input : input.url;
    const headers = new Headers(init?.headers as HeadersInit | undefined);
    const extra = authHeadersFor(reqUrl, settings.serverUrl, settings.syncUsername, settings.syncPassword);
    for (const [k, v] of Object.entries(extra)) headers.set(k, v);
    return obsidianFetch(input, { ...init, headers });
  };

  const options = { skip_setup: true, fetch: authedFetch };
  // Cast: `fetch` is a valid PouchDB option but may be absent from the typings.
  return new PouchDB(url, options as PouchDB.Configuration.RemoteDatabaseConfiguration);
}

export { PouchDB };
