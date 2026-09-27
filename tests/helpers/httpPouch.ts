// tests/helpers/httpPouch.ts
import { PouchDB } from "./pouchdb";

const COUCH_URL = process.env.COUCH_URL ?? "http://admin:password@localhost:5984";

export function couchUrl(): string {
  return COUCH_URL.replace(/\/+$/, "");
}

// Direct-to-CouchDB handle. THIS is the only place the plugin's tests open a raw
// CouchDB connection — production code never does. Node has no CORS, so the plain
// http adapter is used here (not the requestUrl fetch).
export function createHttpPouch(dbName: string): PouchDB.Database {
  return new PouchDB(`${couchUrl()}/${dbName}`, { skip_setup: false });
}

export { PouchDB };
