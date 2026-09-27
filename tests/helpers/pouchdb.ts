// tests/helpers/pouchdb.ts
// pouchdb-core is a module singleton, so a plugin may only be registered once
// per process: registering pouchdb-replication twice throws
// "TypeError: Cannot redefine property: replicate". The memory and http helpers
// are imported together by the integration suite, so registration lives here,
// in one place, and both helpers share this configured instance.
import PouchDB from "pouchdb-core";
import memory from "pouchdb-adapter-memory";
import http from "pouchdb-adapter-http";
import replication from "pouchdb-replication";

PouchDB.plugin(memory).plugin(http).plugin(replication);

export { PouchDB };
