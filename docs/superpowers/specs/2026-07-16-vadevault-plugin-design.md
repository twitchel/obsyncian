# VadeVault — Design Spec

**Date:** 2026-07-16
**Status:** Approved (design), pending implementation plan
**Repo:** `vadevault/obsidian-plugin` (Obsidian plugin)
**Related repo:** `vadevault/server` (sibling) — the production sync host: an
authenticating gateway in front of CouchDB, plus account/vault management. This
plugin replicates against that server, never against CouchDB directly.

## Summary

`vadevault` is an Obsidian plugin that syncs a vault across devices via live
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
- In production the plugin talks **only to the VadeVault server gateway**, never
  to CouchDB directly. See "Connection model" below.
- A `docker-compose.yml` providing a **local CouchDB for the integration test
  suite only** (see "CouchDB boundary"). It is not a manual-testing target and
  not the production deployment story.

**Out of scope (owned by the VadeVault server):**
- The production sync host: CouchDB provisioning, authentication, TLS, the
  authenticating gateway, account/vault management, backups, and operations.

## Connection model

The VadeVault server Go app is the plugin's only backend. It exposes an
authenticating reverse proxy at `<BASE_URL>/v/<vaultId>` that speaks the CouchDB
replication protocol transparently and forwards to a per-vault CouchDB database
using a backend service account. From PouchDB's perspective this is an ordinary
CouchDB endpoint, so no changes to the replication engine are needed — only how
the remote URL and credentials are formed.

Plugin settings are therefore **server-oriented, not CouchDB-oriented**. There are
two values:

- **Vault location** — `<BASE_URL>/v/<vaultId>`, e.g.
  `https://vadevault.example.com/v/<vault id>`. The path must be exactly `/v/<id>`,
  where the id uses only the opaque id characters. The value must not hold a user
  name or password. The plugin keeps the origin and the `/v/<id>` path and drops
  any query or fragment.
- **Access token** — `vvt_<credId>_<secret>`, the per-vault credential issued by
  the server (not CouchDB admin credentials). The server shows it once. The
  plugin keeps it in Obsidian's SecretStorage, not in plugin settings on disk.
  Settings hold only its secret id, `accessTokenSecretId` (see
  `2026-12-22-token-secret-storage.md`).

The remote replication URL is the vault location. The plugin sends the token as
`Authorization: Bearer <token>`. The plugin UI offers no way to point at a raw
CouchDB instance. The plugin has no separate vault id setting: it takes the vault
id from the location.

Plain `http:` is accepted. When the host is not loopback, the settings tab shows a
non-blocking warning (`isInsecureRemote`).

The local PouchDB database is named `vadevault-<appId>-<vaultId>`, so two vaults
never share a local store. A change to the vault location needs an Obsidian
reload, because the plugin keeps the local database open until then.

### Two ways to connect

The user gives the location and the token to the plugin in one of two ways. Both
ways give the plugin the same two values, and sync is the same after that.

**Way A: paste the location and the token (shipped).**

1. The user copies the vault location and the access token from the server web UI.
2. In Obsidian, the user opens Settings › VadeVault and pastes the two values.
3. The user clicks Test connection.

**Way B: QR code or "Open in Obsidian" link (pending, plugin issue #13).**

The server shows a QR code and an "Open in Obsidian" link. Both hold this URI:

```
obsidian://vadevault-setup?v=1&location=<url-encoded location>&code=<setup code>
```

The link never carries the access token. It carries a single-use **setup code**.
The plugin trades the code for the location and the token at the server, then runs
Test connection. The plugin registers the action with
`registerObsidianProtocolHandler("vadevault-setup", …)`.

| Part | Value |
| --- | --- |
| Scheme | `obsidian://` |
| Action | `vadevault-setup` |
| `v` | `1`, the format version. The plugin rejects an unknown `v`. |
| `location` | The vault location, encoded with `encodeURIComponent`. |
| `code` | The setup code. |

- The plugin rejects a URI where `location` or `code` is missing or empty.
- The plugin shows a confirm modal that names the server host. It sends nothing
  until the user confirms. If a setup exists, the modal warns that confirm
  replaces it.
- On confirm, the plugin sends `POST <location origin>/api/setup/redeem` with
  `{ "code": "…" }`. The server answers `{ location, token, label }`. The plugin
  rejects the answer if its `location` differs from the location in the link.
- The plugin stores the token in SecretStorage and reads it back. If that fails,
  it shows a Notice without the token and saves nothing.
- The URI has no vault name parameter: Obsidian runs the action in the vault that
  it opens.

**The URI is a contract between two repos.** The "Plugin connection" section of
`docs/superpowers/specs/2026-07-16-vadevault-server-design.md` in
`vadevault/server` owns it. The setup code design is in
`docs/superpowers/specs/2026-12-18-setup-codes-design.md` in that repo. A change
to the action name or to a parameter breaks the other repo. Change both repos
together. A new format gets a new `v`.

Because the gateway's access token cannot create databases (vaults are
admin-provisioned server-side), the remote PouchDB is opened with
`skip_setup: true` so PouchDB never attempts to probe-create the database.

## CORS / requestUrl fetch

PouchDB's HTTP adapter uses `fetch`, which inside Obsidian's Electron renderer is
subject to CORS. Neither the gateway nor a bare CouchDB sends
`app://obsidian.md` CORS headers, so default replication would fail. The plugin
therefore routes PouchDB's HTTP through Obsidian's native `requestUrl()` via
PouchDB's `fetch` option. Native requests bypass CORS and work against any
endpoint with no server-side CORS configuration. (This mirrors how Self-hosted
LiveSync operates.) PouchDB replication uses long-poll `_changes`, which
`requestUrl` supports; continuous streaming feeds are not required.

**Auth is injected by our fetch wrapper, not by PouchDB.** When a custom `fetch`
is supplied, `pouchdb-adapter-http` does not reliably apply its own `auth` option,
so relying on it risks sending *unauthenticated* requests (which fail closed at the
gateway with 401, but still break sync). The wrapper therefore builds the
`Authorization: Bearer <token>` header itself from the configured access token.
The wrapper removes any `Authorization` header that the request already has. To
avoid ever leaking the token to an unintended host, the wrapper attaches the new
header **only when the request's origin matches the vault location's origin**;
requests to any other origin are sent without it. All requests go through
`requestUrl`.

**Redirect caveat.** `requestUrl` follows HTTP redirects internally (Electron
`net`), and those hops are not visible to our wrapper, so a cross-origin redirect
from the endpoint could carry the auth header to the redirect target. Because the
plugin only ever talks to a trusted, same-origin VadeVault server gateway (a
reverse proxy that does not issue cross-origin redirects), residual risk is low;
the implementation includes a verification step characterizing `requestUrl`'s
redirect behavior, and this is documented rather than silently assumed.

## Mobile

The plugin runs on Obsidian mobile (`isDesktopOnly` is false). The bundle must
`require` only `obsidian`, because Node modules are absent on mobile. `make
check-bundle` fails the build when `main.js` requires anything else. Version 0.1.1
works on Android. The minimum Obsidian version is 1.11.4, the first with
`app.secretStorage` (see `2026-12-22-token-secret-storage.md`).

## CouchDB boundary (production vs. tests)

Production/UI code never opens a direct CouchDB connection — it only ever reaches
VadeVault server. This is enforced structurally: the sync engine
(`LocalDatabase`, `Replicator`) depends solely on an injected `PouchDB.Database`
handle, and the only production factory that builds a remote handle
(`createRemotePouch`) builds a **gateway** URL. There is no code path from `src/`
to a raw CouchDB URL.

Direct CouchDB access lives **only in the integration test suite**, which supplies
its own `createHttpPouch(...)` helper (under `tests/`) and injects it into the
same real `Replicator`/`LocalDatabase`. This validates our replication logic
against real CouchDB without a gateway. Responsibilities split across repos:

- **Plugin integration tests** — engine ↔ real CouchDB directly: proves *our*
  replication logic is correct.
- **Server integration tests** (in the VadeVault server) — replication *through the
  gateway*, plus cross-vault isolation: proves the gateway's auth/routing.
- **Manual E2E** — plugin ↔ VadeVault server ↔ CouchDB, the full path, run as a
  cross-repo human check once the server's gateway phase is available.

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
vadevault/
├── manifest.json            # plugin id, name, version, minAppVersion
├── package.json             # + pouchdb-core, pouchdb-adapter-idb,
│                            #   pouchdb-replication, transform-pouch, diff-match-patch
├── esbuild.config.mjs       # bundler (from sample plugin)
├── docker-compose.yml       # CouchDB for the INTEGRATION TEST SUITE only
├── src/
│   ├── main.ts              # Plugin entry: lifecycle, wiring, commands
│   ├── settings.ts          # Settings data model + defaults
│   ├── SettingsTab.ts       # Settings UI (vault location, access token, toggles)
│   ├── db/
│   │   ├── LocalDatabase.ts # PouchDB instance, doc CRUD, changes feed
│   │   ├── Replicator.ts    # live sync({live,retry}) to the gateway, status events
│   │   └── createPouch.ts   # local (idb) + remote (gateway URL + requestUrl fetch) factories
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
- **Auth/config errors:** an invalid vault location or access token is reported
  clearly via a "Test connection" button in settings and in the status bar, not
  swallowed. A 401 or 403 stops sync with a fatal status and the message "The
  server rejected the access token". A 404 stops sync with a fatal status and the
  message "The server cannot find the vault. Check the vault location". Other
  errors stay in PouchDB's retry with backoff. Test connection maps the same
  errors to access-token and vault-location messages.
- **Decryption failures:** hard error for the affected doc — not written to the
  vault; logged and flagged. Prevents corrupting notes with wrong-passphrase data.
- **Startup safety:** on first load, run an initial reconciliation pass (compare
  vault mtimes vs DB) before enabling live writes, so an offline-edited vault
  merges rather than clobbers.
- **Deletes:** soft-delete via `deleted` flag + tombstone doc (respecting a
  configurable "keep deleted files" grace), so a delete on one device does not
  irrecoverably wipe another mid-sync.

## Security model & trust boundaries

The sync engine is only as trustworthy as the endpoint it replicates from. Two
trust boundaries are treated explicitly:

- **Replicated documents are UNTRUSTED input; writes are confined to the vault.**
  Every field of a pulled document — including `_id` / `path` — is
  attacker-influenceable by anyone able to write to the backing CouchDB (a
  malicious or compromised server, a leaked backend service account, or a future
  gateway isolation bug). Without a guard, replication is an arbitrary-file-write
  primitive: a doc with `path` = `../../etc/x.md` or `.obsidian/app.md` could
  escape the vault or clobber another plugin's config.

  The DB→vault write path therefore validates every path through a single pure
  `normalizeVaultPath()` choke point in `VaultWriter` (which the `Reconciler` also
  routes through). It **rejects** absolute paths (leading `/`, Windows drive
  letters, `\\` UNC), any `.` or `..` path segment, backslashes, and null bytes;
  for the notes-only release it also rejects dot-folders (`.obsidian/`, `.trash/`,
  …). The safety argument is structural, not heuristic: **a path that is neither
  absolute nor contains a `..` segment cannot resolve outside the vault root**, so
  the guard *provably* confines writes to the vault. Obsidian's `Vault` API
  normalization is a backstop, not the primary gate — we never rely on it
  implicitly. Rejected documents are dropped and logged, never written.

- **The access token is in Obsidian's SecretStorage, not in the vault (revocable).**
  Obsidian persists plugin settings via `saveData()` to
  `.obsidian/plugins/vadevault/data.json`. That file holds only the vault location
  and the token's secret id: `saveSettings()` writes the persisted fields only, and
  a load moves a token from an older `data.json` into SecretStorage. So git,
  Dropbox, iCloud or another sync tool that copies `.obsidian/` does not copy the
  token. SecretStorage does not hide the token from other plugins: `getSecret`
  takes only an id. We deliberately do **not** encrypt it with a user passphrase:
  the token must be available unattended at every startup to auto-start sync,
  so the decryption key would have to live locally too — encryption theater that
  also breaks the zero-friction UX. Instead we rely on the token's server-side
  properties — it is **per-vault, hashed server-side, and revocable/rotatable**
  (see the VadeVault server) — so leakage is *recoverable* (rotate the token)
  rather than catastrophic. The settings UI and README say that other plugins can
  read the token. Errors surfaced to the UI/log are scrubbed so they never echo the
  token. See `2026-12-22-token-secret-storage.md`.

- **Transport: HTTPS is expected; cleartext is warned.** The Bearer header
  carries the token on every request, so plaintext transport would expose it. Plain
  `http:` is accepted. The settings UI shows a non-blocking warning when the vault
  location uses `http:` for a non-loopback host (`localhost` /
  `127.0.0.1` / `[::1]` are exempt so local dev over HTTP is friction-free). The
  token-injecting fetch wrapper is origin-scoped (see "CORS / requestUrl
  fetch") so the token is never attached to a host other than the vault
  location's host. `requestUrl` performs normal TLS certificate validation.

## Testing strategy

See "CouchDB boundary" for the rule: production/UI code never touches CouchDB
directly; only the integration suite does, via injection.

- **Unit tests** (vitest): pure logic with PouchDB's in-memory adapter and fakes —
  `chunker` (split/join round-trip, dedup), `encryption` (encrypt→decrypt
  round-trip, wrong-passphrase fails), `ConflictResolver` (clean merge vs. overlap
  detection), `FileDoc` mapping, vault bridge, `remoteUrlFor`. No network. This is
  the default `npm test` run.
- **Integration tests** (CouchDB-only, opt-in behind an env flag): a `createHttpPouch`
  helper opens a **direct** connection to the docker CouchDB and injects it into
  the real `Replicator`/`LocalDatabase` — push/pull a note, verify live change
  propagation, simulate a conflict and assert resolution. This is the *only* code
  that talks to CouchDB directly, and it lives under `tests/`.
- **Manual E2E:** the real plugin against a running VadeVault server (its
  docker-compose + a provisioned vault + credential), two vaults on one account —
  create/edit/delete/rename, offline-then-reconnect. Depends on the server's
  gateway phase being available; the automated integration suite gives confidence
  in the meantime.
- `docker-compose.yml` provides the reproducible CouchDB for the integration suite.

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

A release has these steps. Run `make version BUMP=...` to update `manifest.json`,
`package.json` and `versions.json` together. Merge the change to `main`. Push a
bare `X.Y.Z` tag. Users install the release with BRAT.

- **Initial release (v0.1, notes-only):** milestones 1–3 — live bidirectional
  sync of markdown notes via the gateway, with loop suppression and basic
  last-write-wins conflict handling. Verified by the automated integration suite
  (engine ↔ docker CouchDB) and, once the server's gateway phase is available,
  dogfooded end-to-end (two vaults ↔ VadeVault server) before adding complexity.
- **Subsequent releases:** milestones 4 (chunking + binaries), 5 (conflict UI),
  6 (encryption), 7 (hardening) layered on incrementally.

The **first implementation plan covers the notes-only initial release
(milestones 1–3)**. Later milestones get their own plan(s).
