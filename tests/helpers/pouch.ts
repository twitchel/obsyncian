// tests/helpers/pouch.ts
import PouchDB from "pouchdb-core";
import memory from "pouchdb-adapter-memory";
import replication from "pouchdb-replication";

PouchDB.plugin(memory).plugin(replication);

let counter = 0;

export function createMemoryPouch(name?: string): PouchDB.Database {
  const dbName = name ?? `test-${Date.now()}-${counter++}`;
  return new PouchDB(dbName, { adapter: "memory" });
}

export { PouchDB };
