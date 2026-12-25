# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Repository state

v0.1 (notes) is implemented: all 14 tasks of the plan below are built and green.
v0.2 added the setup link (Way B).
v0.3 adds the format 2 docs, chunks and binary files of
`docs/superpowers/specs/2026-12-22-v2-data-model.md`.

- `docs/superpowers/specs/2026-07-16-vadevault-plugin-design.md` — approved design (the "why")
- `docs/superpowers/plans/2026-07-16-vadevault-notes-sync.md` — task-by-task plan for v0.1 (the "how"), Tasks 1–14

The spec is the binding authority; the plan argues from it. Where they disagree, the
spec wins. For later milestones (chunking/binaries, conflict UI, encryption,
hardening), follow the same pattern rather than improvising a different structure.

**Unverified:** whether `requestUrl` re-sends `Authorization` across a cross-origin
redirect is still uncharacterised. Version 0.1.1 runs on Android.

## Commands

All repeatable actions go through `make` (created in plan Task 1). CI invokes **only**
`make` targets, so local validation uses the same entry point — not raw `npx`/`npm`.

```bash
make                  # list targets (default goal is help)
make install          # npm ci
make check            # lint + typecheck + test + build — the gate after each task
make ci               # check + security (mirrors CI)
make test             # unit tests only, network-free
make test-integration # opt-in; needs docker compose up (CouchDB on :5984)
make security         # trivy fs scan
```

Single test file during the red→green loop (the one sanctioned non-`make` command):

```bash
npx vitest run tests/db/LocalDatabase.test.ts
```

Integration tests need CouchDB: `docker compose up -d` (admin/password on :5984),
override with `COUCH_URL`. That `docker-compose.yml` exists **for the integration
suite only** — it is not a manual-testing target and not a deployment story.

## Non-negotiable constraints

These are structural invariants from the design, not style preferences. Breaking one
is a design regression even if tests pass.

1. **TDD for every task.** Failing test first → confirm it fails for the expected
   reason → minimal implementation → confirm it passes → commit. Never weaken a test
   to make code pass. The only exception is Obsidian-coupled glue explicitly marked
   "manual-tested" in the plan (`ObsidianVaultAdapter`, `SettingsTab`, `main.ts`
   wiring), verified by the Task 13 manual E2E.
2. **No `obsidian` import in core sync modules.** They must run under vitest in Node.
   Obsidian access goes through the `VaultAdapter` interface. The single permitted
   exception on the data path is `requestUrl` inside `src/db/obsidianFetch.ts` /
   `createRemotePouch`.
3. **No direct CouchDB from `src/`.** Production reaches CouchDB only through the
   `server` gateway. Direct CouchDB connections exist solely in
   `tests/helpers/httpPouch.ts` (`createHttpPouch`), injected into the real
   `Replicator`/`LocalDatabase`.
4. **PouchDB handles are injected**, never constructed inside `LocalDatabase` or
   `Replicator` — memory adapter in unit tests, http in integration, idb + gateway
   handle in production.
5. **Replicated documents are untrusted input.** Every DB→vault write passes through
   `normalizeVaultPath()` (`src/vault/pathSafety.ts`) before touching the filesystem.
   Rejected docs are dropped and logged, never written. Both `VaultWriter` and
   `Reconciler` route through that single choke point, by way of `fileDocPath()`,
   which applies the path rule: **the decoded id must equal the canonical path, and
   `doc.path` must equal it too.** Anything else aliases one vault file under two
   document ids, which bypasses the `Reconciler`'s mtime guard and lets stale content
   clobber newer local edits.
6. **Never log the access token** or the full endpoint; scrub error strings before
   surfacing them to UI or console.

## Architecture

PouchDB is embedded in the plugin as a local mirror of the vault; each vault file is
one file doc, plus chunk docs when it is large or binary. PouchDB's own
`sync({ live: true, retry: true })` provides bidirectional replication, revisions,
and conflict detection — we build only the Obsidian glue.

**Connection model.** The plugin's sole backend is the VadeVault server gateway (a
sibling repo): an authenticating reverse proxy that speaks the CouchDB replication
protocol at the **vault location** `<BASE_URL>/v/<vaultId>`. Settings are therefore
server-oriented: the vault location and the **access token** `vvt_<credId>_<secret>`.
There is no separate vault id and no raw-CouchDB option in the UI. Plain `http` is
accepted; a remote `http` host shows a non-blocking warning (`isInsecureRemote`). The
remote handle uses `skip_setup: true` because the access token cannot create
databases. The local database is `vadevault-<appId>-<vaultId>`; a changed location
needs an Obsidian reload. The token lives in Obsidian's SecretStorage under
`accessTokenSecretId`, never in `data.json`: `saveSettings()` writes `toPersisted()`
only, and `loadSettings()` moves an old `data.json` token across (`migrateToken`).
This sets `minAppVersion` to 1.11.4.

**Server version check.** Before sync and on Test connection, `src/db/serverVersion.ts`
reads the public `/api/version` (no token) and compares `apiLevel` to `MIN_API_LEVEL`.
A too old server is a fatal status in `Replicator`. A network error is not.

**Two ways to connect.** Way A (shipped): paste the location and the token into
Settings › VadeVault. Way B (shipped, #13): a QR code or "Open in Obsidian" link,
`obsidian://vadevault-setup?v=1&location=<url-encoded location>&code=<setup code>`.
The link carries a single-use setup code, never the token. The URI is a contract
with the server repo: change both repos together. See the spec.

**CORS.** PouchDB's `fetch` is routed through Obsidian's `requestUrl()` to bypass
Electron renderer CORS. Because a custom `fetch` makes PouchDB's own `auth` option
unreliable, our wrapper builds the `Authorization: Bearer <token>` header itself, and
attaches it **only** when the request origin matches the vault location's origin
(`authHeadersFor`, `bearerFetch` in `src/db/httpAuth.ts`). A 401, 403 or 404 stops sync
with a fatal status (`Replicator`).

**Mobile.** The bundle must require only `obsidian`. `make check-bundle` checks this.
Do not add a Node-only import.

**Module map** (v0.1; see the spec for the full post-v0.1 tree):

- `src/model/FileDoc.ts` — format 2 doc schema (inline `content` or `children`), `encodeFileId`/`decodeFileId` (`f:` + path), `makeNoteDoc`/`makeBinaryDoc`, `isNote` (`.md` is a note, all else a binary)
- `src/model/ChunkDoc.ts` — chunk doc (`h:` + SHA-256), 256 KiB code-point-safe splitter, binary split at 192 KiB raw (256 KiB of base64), inline threshold, `verifyChunk` (pure)
- `src/model/base64.ts` — base64 encode and decode with no Node `Buffer` (pure)
- `src/model/sha256.ts` — Web Crypto SHA-256 with a plain-JS fallback, injectable (pure)
- `src/settings.ts` — settings types, validation, `toPersisted`, `maxFileBytes`
- `src/secrets/{SecretStore,accessToken}.ts` — SecretStorage seam, token migration and write-and-read-back
- `src/db/LocalDatabase.ts` — CRUD + changes feed over an injected PouchDB; reads only `f:` ids with `format: 2`; chunks before the file doc; `readChildren`/`readBinaryChildren` check each hash and the `size`
- `src/db/Replicator.ts` — live sync (`batch_size: 50`, `batches_limit: 4`), `SyncStatus` events, `testConnection()`
- `src/db/{httpAuth,obsidianFetch,createPouch}.ts` — auth (pure), CORS-free fetch, handle factories
- `src/vault/VaultAdapter.ts` — the Obsidian seam, text and binary (fake in tests)
- `src/vault/VaultWatcher.ts` — vault events → DB
- `src/vault/VaultWriter.ts` + `pathSafety.ts` — DB changes → vault, path-guarded; never writes part of a file
- `src/vault/PendingChunks.ts` — file docs that wait for chunks, by path (pure, in memory)
- `src/vault/FileSizeLimit.ts` — the user's maximum file size for both directions; one Notice per path (pure)
- `src/vault/ChangeSuppressor.ts` — loop prevention
- `src/sync/Reconciler.ts` — startup vault↔DB reconciliation by mtime
- `src/conflict/ConflictResolver.ts` — a queue of vault path → losing revision ids, from one scan (`allDocs` with `conflicts: true`) and the changes feed; it starts after the `Reconciler`. It sends a binary conflict to `BinaryResolver`; a note conflict stays in the queue
- `src/conflict/binaryConflicts.ts` — binary conflict rules: the winner by `mtime` then `_rev`, the sibling name `<name> (conflict YYYY-MM-DD HHmmss).<ext>`, equal content (pure)
- `src/conflict/BinaryResolver.ts` — writes each losing version as a sibling file, then puts the winner and removes the losing leaves with tombstones; waits for missing chunks
- `src/ui/StatusBar.ts`, `src/SettingsTab.ts`, `src/main.ts` — UI and wiring

**Data flow.** Vault event → `VaultWatcher` → `LocalDatabase.putFile` → replication
pushes. Remote change → replication pulls → `LocalDatabase` changes feed →
`VaultWriter.apply` → vault. Each DB→vault write calls `ChangeSuppressor.suppress(path)`
so the echoed vault event is consumed once and does not loop back, with a
content-equality check as a second guard (text for a note, size then bytes for a
binary). A failed write releases its suppression — leaving it armed would swallow
the user's next real edit to that path.

**Chunks.** A note over 256 KiB of UTF-8 is stored as `h:` chunk docs plus a file doc
with `children`. A binary always uses chunks: base64 pieces of 256 KiB (192 KiB
raw). Its `size` is the raw byte count; `readBinaryChildren` compares it with the
decoded length, computed from the base64 lengths before any decode. `putFile` writes
the missing chunks first, then the file doc. No transaction covers both, so the
reader gives the safety: `VaultWriter` never writes or deletes while a chunk is
missing or fails its hash. It keeps the doc in `PendingChunks`, and the feed's chunk
arrivals (`VaultWriter.chunkArrived`) retry it from the current winning doc. A tombstone applies at once. The map is not stored:
the `Reconciler` tries all file docs again on each start.

**Startup ordering.** `main.ts` must finish `Reconciler.run()` before subscribing the
DB→vault change feed. Subscribing earlier races the reconciler, and a feed-driven
write can arm the suppressor that the reconciler's own push then consumes.

The migration finishes before the Reconciler. If another device holds the claim, the
`Replicator` waits for that claim to end. The Reconciler runs in the `Replicator`'s
`beforeLive` hook. `main.ts` drops vault events until the Reconciler starts. The
start-up `create` events of Obsidian would write `f:` docs before the migration.

**Folder events.** Obsidian fires one event per folder, not per child, so
`VaultWatcher` fans folder deletes and renames out to the files beneath them, with
an `allDocs` key range on `f:<folder>/` (`LocalDatabase.filesUnder`).

**Size limit.** A file over the user's maximum (`maxFileMB`, default 50, 1 MB =
1,048,576 bytes) is skipped and reported once per path, in both directions
(`FileSizeLimit`). The setting never goes above `MAX_FILE_BYTES` (64 MB). The
watcher checks the stat first, so it never reads a file over the limit.

## Scope

All vault files outside dot-folders: `.md` files are notes (UTF-8 text), every other
file is a binary (base64). Small notes stay inline; large notes and all binaries use
chunks. No encryption, no manual conflict UI — conflicts are last-write-wins via
PouchDB's deterministic winner. No streaming: a file is held whole in memory while it
syncs. Conflict UI, encryption, and hardening are later milestones with their own
plans; don't pull them forward.
