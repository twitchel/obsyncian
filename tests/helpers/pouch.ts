// tests/helpers/pouch.ts
import { PouchDB } from "./pouchdb";

let counter = 0;

export function createMemoryPouch(name?: string): PouchDB.Database {
  const dbName = name ?? `test-${Date.now()}-${counter++}`;
  return new PouchDB(dbName, { adapter: "memory" });
}

export { PouchDB };
