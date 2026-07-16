# obsyncian — Design Spec

**Date:** 2026-07-16
**Status:** Approved (design), pending implementation plan
**Repo:** `obsyncian` (Obsidian plugin)
**Related repo:** `obsyncian-server` (sibling) — owns the production CouchDB deployment

## Summary

`obsyncian` is an Obsidian plugin that syncs a vault across devices via live
replication to a **CouchDB** backend, as a self-hosted alternative to Obsidian
Sync. It supports all file types (notes and binaries), optional end-to-end
encryption, and conflict resolution.

The design follows the proven **Self-hosted LiveSync** pattern: embed **PouchDB**
in the plugin as a local mirror of the vault, and rely on PouchDB's native
CouchDB replication protocol for continuous bidirectional sync, revision
tracking, and conflict detection. We build the Obsidian-specific glue on top
(vault↔DB bridge, chunking, encryption transform, conflict UI).

## Scope & boundaries

**In scope (this repo):**
- The Obsidian plugin only.
- Treats CouchDB as an **external endpoint** configured in settings
  (URL, credentials, database name). The plugin is agnostic to where CouchDB runs.
- A `docker-compose.yml` providing a **local dev/test** CouchDB. This is a
  throwaway instance for running tests and manual two-vault testing — it is
  **not** the production deployment story.

**Out of scope (owned by `obsyncian-server`):**
- Production CouchDB provisioning, authentication, TLS, backups, and operations.

## Scaffold

Start from the official **`obsidianmd/obsidian-sample-plugin`** (TypeScript,
esbuild bundler, `manifest.json`, `main.ts`, `versions.json`). Add PouchDB and
supporting libraries; layer focused modules on top.

## Chosen approach

**PouchDB local mirror + live replication.** PouchDB embeds in the plugin as a
local database mirroring every vault file as a document. `sync({ live: true,
retry: true })` provides continuous bidirectional sync, revisions, and conflict
detection out of the box. Rejected alternatives: raw CouchDB HTTP protocol
(reimplements replication — high risk) and vault-as-source-of-truth thin client
(loses revision/conflict machinery, awkward live sync).

## Project structure

```
obsyncian/
├── manifest.json            # plugin id, name, version, minAppVersion
├── package.json             # + pouchdb-core, pouchdb-adapter-idb,
│                            #   pouchdb-replication, transform-pouch, diff-match-patch
├── esbuild.config.mjs       # bundler (from sample plugin)
├── docker-compose.yml       # LOCAL DEV/TEST CouchDB only (not production)
├── src/
│   ├── main.ts              # Plugin entry: lifecycle, wiring, commands
│   ├── settings.ts          # Settings data model + defaults
│   ├── SettingsTab.ts       # Settings UI (server URL, creds, db, passphrase, toggles)
│   ├── db/
│   │   ├── LocalDatabase.ts # PouchDB instance, doc CRUD, changes feed
│   │   └── Replicator.ts    # live sync({live,retry}) to remote CouchDB, status events
│   ├── vault/
│   │   ├── VaultWatcher.ts  # Obsidian create/modify/delete/rename → DB
│   │   └── VaultWriter.ts   # DB changes → vault files (create/modify/delete/rename)
│   ├── model/
│   │   ├── FileDoc.ts       # doc schema: path, mtime, type, chunk refs, deleted flag
│   │   └── chunker.ts       # split/join file content into content-addressed chunks
│   ├── crypto/
│   │   └── encryption.ts    # optional AES-GCM transform (passphrase → key via PBKDF2)
│   ├── conflict/
│   │   ├── ConflictResolver.ts  # detect PouchDB conflicts, auto/last-write-wins
│   │   └── ConflictModal.ts     # manual merge UI for markdown conflicts
│   └── ui/
│       ├── StatusBar.ts     # sync state indicator
│       └── ribbon.ts        # ribbon icon + commands (force sync, resolve conflicts)
└── docs/superpowers/specs/  # this design doc
```

Each module has one job and a narrow interface. The vault side never touches
PouchDB directly — it goes through `LocalDatabase`. Replication status flows out
as events the UI subscribes to.

## Data model

- **File doc** (`_id` = vault-relative path):
  `{ path, mtime, ctime, size, type: "note" | "binary", children: [chunkHashes], deleted?: bool }`.
  Holds metadata + chunk references, never full content.
- **Chunk doc** (`_id` = `h:<hash>`): `{ data: string }`. Content-addressed by
  hash of the chunk. Immutable and deduplicated — identical chunks across files
  and revisions are stored once.
- **Settings/meta doc:** stores encryption salt and plugin metadata.

## Data flow

**Write path (local edit → remote):**
1. `VaultWatcher` catches `modify`/`create`/`delete`/`rename`.
2. Content is read, split by `chunker` into chunks; each chunk hashed → chunk
   docs `put` (skipped if hash already exists).
3. File doc updated with new `children` + `mtime`.
4. `Replicator`'s live sync pushes changed docs to CouchDB automatically.

**Read path (remote change → local):**
1. Live replication pulls new revisions into local PouchDB.
2. `LocalDatabase` changes feed emits the changed file doc.
3. `VaultWriter` fetches referenced chunks, reassembles content, and writes to
   the vault (create/modify/delete/rename).

**Loop prevention:** Every DB→vault write sets a suppression flag / known-mtime
so the resulting vault event is ignored and does not echo back into the DB.

## Chunking

Files are split into bounded chunks (~1MB, fixed or content-defined). This keeps
CouchDB docs small (avoids attachment/size limits), enables dedup, and supports
efficient partial-file sync. Binaries are base64-encoded per chunk. Notes and
binaries share the same code path; `type` only guides conflict strategy.

## Encryption (optional)

Implemented as a `transform-pouch` layer:
- On `put`, if a passphrase is set, chunk `data` and sensitive doc fields are
  encrypted with **AES-GCM**; the key is derived from the passphrase via
  **PBKDF2** with a random salt stored once in the meta doc.
- On `get`, decrypt transparently.
- Paths may optionally be hashed.
- Wrong/missing passphrase: replication proceeds, but decryption fails **loudly**
  — the affected doc is not written to the vault as garbage.
- Toggle lives in settings; changing it triggers a re-sync warning.

## Conflict resolution

PouchDB surfaces conflicts as multiple leaf revisions.
- **Notes (markdown):** attempt an automatic 3-way merge via `diff-match-patch`.
  Clean → auto-resolve. Overlapping edits → flag and surface in `ConflictModal`
  for manual pick/merge. Never silently discard a side.
- **Binaries:** last-write-wins by `mtime`; the losing revision is kept
  retrievable (logged), not deleted.
- A conflict queue is shown via a status-bar badge count and a
  "Resolve conflicts" command.

## Error handling & resilience

- **Connectivity:** live `sync` uses `{ retry: true }` so drops auto-reconnect
  with backoff. `Replicator` emits `connected`/`paused`/`error` states, surfaced
  in the status bar — never a silent stall.
- **Auth/config errors:** invalid URL/credentials/db reported clearly via a
  "Test connection" button in settings and in the status bar, not swallowed.
- **Decryption failures:** hard error for the affected doc — not written to the
  vault; logged and flagged. Prevents corrupting notes with wrong-passphrase data.
- **Startup safety:** on first load, run an initial reconciliation pass (compare
  vault mtimes vs DB) before enabling live writes, so an offline-edited vault
  merges rather than clobbers.
- **Deletes:** soft-delete via `deleted` flag + tombstone doc (respecting a
  configurable "keep deleted files" grace), so a delete on one device does not
  irrecoverably wipe another mid-sync.

## Testing strategy

- **Unit tests** (vitest/jest): `chunker` (split/join round-trip, dedup),
  `encryption` (encrypt→decrypt round-trip, wrong-passphrase fails),
  `ConflictResolver` (clean merge vs. overlap detection), `FileDoc` mapping.
- **Integration tests:** PouchDB in-memory adapter ↔ CouchDB test instance
  (Docker) — push/pull a note, verify live change propagation, simulate a
  conflict and assert resolution.
- **Manual test matrix:** two vaults against one CouchDB — create/edit/delete/
  rename/move, large binary, offline-then-reconnect, encrypted vs. plaintext.
- `docker-compose.yml` provides a reproducible local CouchDB for dev/test.

## Build sequence (milestones within v1)

1. **Scaffold** from obsidian-sample-plugin; `git init`; add deps; settings model
   + settings tab skeleton; `docker-compose` CouchDB.
2. **Connectivity core:** `LocalDatabase` + `Replicator` live sync;
   "Test connection"; status bar.
3. **Vault bridge:** `VaultWatcher` + `VaultWriter` with loop suppression; notes
   only, whole-file docs.
4. **Chunking + binaries:** `chunker`, chunk docs, dedup; attachment support.
5. **Conflict resolution:** detection, auto-merge, `ConflictModal`, conflict
   queue UI.
6. **Encryption:** `transform-pouch` AES-GCM layer + passphrase settings +
   re-sync warning.
7. **Hardening:** startup reconciliation, tombstones, error surfacing, test matrix.

Each milestone is independently testable and leaves the plugin in a working state.

## Release phasing

- **Initial release (v0.1, notes-only):** milestones 1–3 — live bidirectional
  sync of markdown notes via CouchDB, with loop suppression and basic
  last-write-wins conflict handling. Goal: dogfood real sync on local
  environments (two vaults ↔ local docker CouchDB) before adding complexity.
- **Subsequent releases:** milestones 4 (chunking + binaries), 5 (conflict UI),
  6 (encryption), 7 (hardening) layered on incrementally.

The **first implementation plan covers the notes-only initial release
(milestones 1–3)**. Later milestones get their own plan(s).
