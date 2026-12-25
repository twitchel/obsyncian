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

**Way B: QR code or "Open in Obsidian" link (shipped, plugin issue #13).**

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

**Server version check.** Before sync starts, and on Test connection, the plugin
reads the public `GET <origin>/api/version` (no token), which returns
`{"version", "apiLevel"}`. It compares `apiLevel` only, against the built-in
`MIN_API_LEVEL` (1, server 0.2.0). A lower level, a 404, or a body with no integer
`apiLevel` is fatal: "This server is too old for this plugin. Update the VadeVault
server to 0.2.0 or later." A network error or a 5xx is not: the normal retry runs.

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

This section is the frozen **format 2** of the vault documents. It is the authority
for the format. Format 1 (v0.1: one whole-file note doc per path, `_id` = path,
no `format` field, no meta doc) is obsolete. A format 2 client reads it only
through the migration.

### Doc ids

| Prefix | Doc | Id |
| --- | --- | --- |
| `f:` | File doc | `f:` + canonical vault path |
| `h:` | Chunk doc | `h:` + lowercase hex SHA-256 of the UTF-8 bytes of the stored `data` string |
| `m:` | Meta and control docs | `m:vault` |
| `s:` | Reserved for settings docs (#60) | — |

- A reader ignores a doc whose id has an unknown prefix.
- The id applies no Unicode normalization. The id holds the path as the vault
  reports it.
- Ids are case-sensitive. `A.md` and `a.md` are two docs.

### Path rule

For each file doc, `VaultWriter` and `Reconciler` do these steps. `fileDocPath`
implements them.

1. Remove the `f:` prefix from the id. If the id has no `f:` prefix, drop the doc.
2. If `normalizeVaultPath(path)` is `null` or differs from the decoded path, drop
   and log the doc.
3. If `doc.path` differs from the decoded path, drop and log the doc.
4. Write only to the decoded path.

The decoded id, the canonical path and `doc.path` are always equal.

### Meta doc `m:vault`

```ts
interface MetaDoc {
  _id: "m:vault";
  _rev?: string;
  type: "meta";
  format: number;     // the single version field of the vault
  encrypted: boolean; // false until encryption ships (#18)
  encryption: null | { scheme: string; [field: string]: unknown }; // shape owned by #18
  migration?: { to: number; device: string; startedAt: number }; // claim during a v1 to v2 migration
}
```

- `format` is the only version field of the vault. The `format` of a file doc is
  the format that its writer used.
- `encryption` is `null` while `encrypted` is `false`. #18 defines its shape.
- `migration` exists only while a device migrates the vault. A claim older than
  15 minutes is stale.
- Only a direct PUT to the remote writes `m:vault`. No device writes it to the
  local database, so replication makes no conflict on it. A 409 on the PUT orders
  the writers.

Read rules:

1. No `m:vault` doc: the vault is format 1.
2. `encrypted: true`: refuse the vault.
3. A `format` that the reader does not know: refuse the vault.
4. A doc with no integer `format` of 1 or more, or with a non-boolean
   `encrypted`: refuse the vault.
5. Else read with the reader of that `format`.

The plugin stops sync on a refused vault. It shows "This vault uses a newer sync
format. Update the VadeVault plugin."

### File doc

```ts
type FileType = "note" | "binary";

interface FileDocBase {
  _id: string;      // "f:" + path
  _rev?: string;
  type: FileType;
  format: 2;
  path: string;     // canonical vault path, equal to the decoded _id
  mtime: number;    // ms since epoch, from the writer's vault stat
  ctime: number;
  size: number;
  deleted?: true;
}
interface InlineFileDoc extends FileDocBase {
  content: string;    // note text, or base64 for a binary
}
interface ChunkedFileDoc extends FileDocBase {
  children: string[]; // chunk ids in file order
}
type FileDoc = InlineFileDoc | ChunkedFileDoc;
```

| Field | Rule |
| --- | --- |
| `type` | A path that ends in `.md`, in any letter case, is a `note`. Every other path is a `binary`. A reader decodes by `type`. |
| `format` | `2`. A reader skips a file doc with another value. |
| `size` | Bytes of the file. A note: UTF-8 bytes of the text. A binary: raw bytes after the base64 decode. |
| body | Exactly one of `content` and `children`. A doc with both or neither is invalid. |
| key order | `_id`, `_rev`, `type`, `format`, `path`, `mtime`, `ctime`, `size`, `deleted`, then `content` or `children`. A writer uses this order, so equal docs get equal revisions. |

- The file is the concatenation of the decoded chunks, in `children` order. A
  chunk id can repeat.
- A tombstone has `deleted: true`, `content: ""` and `size: 0`. It keeps the
  `type` of the file.
- An empty binary has `children: []` and `size: 0`.
- A reader ignores unknown fields.

### Chunk doc

```ts
interface ChunkDoc {
  _id: string;     // "h:" + lowercase hex SHA-256 of the UTF-8 bytes of data
  _rev?: string;
  type: "chunk";
  data: string;
}
```

- Key order: `_id`, `_rev`, `type`, `data`.
- Note chunk: `data` is UTF-8 text.
- Binary chunk: `data` is base64 as in RFC 4648, with `=` padding. The decoder is
  strict. It refuses a bad length, a bad character and a `=` that is not at the end.
- The hash covers the stored string, so a reader checks it without the file type.
- A writer cuts a note into pieces of at most 256 KiB of UTF-8, between code
  points. A writer cuts a binary into pieces of 192 KiB of raw bytes. Each piece
  except the last encodes to 256 KiB of base64 with no padding.
- Chunk boundaries are not part of the format. A reader decodes or joins each
  chunk alone. A writer can use other boundaries.
- A note of 256 KiB of UTF-8 or less stays inline in `content`. A writer always
  chunks a binary. A reader accepts both forms for both types.

### Reader limits

A reader treats a replicated doc as untrusted input.

| Limit | Value |
| --- | --- |
| `data` of one chunk | 1 MiB at most. A larger chunk counts as missing. |
| `MAX_FILE_BYTES` | 64 MiB of file bytes. A larger `size` makes the doc invalid. |
| `children` of a note | 256 at most |
| `children` of a binary | 342 at most |
| chunk hash | The hash of `data` must equal the id. A bad hash counts as missing. |
| `size` of a chunked doc | A non-negative integer. |
| summed size | The sizes of all `children` ids, repeats included, must equal `size` and must not pass `MAX_FILE_BYTES`. A note counts UTF-8 bytes. A binary counts decoded bytes, from the base64 length and padding. A reader checks the sum before it joins or decodes. |
| inline binary | The decoded length of `content` must equal `size`. |

A reader does not write a file when a chunk is missing, too large or has a bad
hash. A reader refuses a doc with a wrong size sum or bad base64.

### Safe replication order

No transaction covers more than one doc, so the reader rule gives the safety.

1. A writer stores the chunks of a file first, then the file doc.
2. A reader never writes a file with a missing chunk. It does not change or delete
   the vault file. It waits for the chunk, and it tries again when the chunk
   arrives and on each start.
3. A tombstone applies at once.

### Format change rule

The format is frozen. A change after the freeze must be additive. #64 freezes the
format for 1.0.

A change is **additive** when old readers can ignore it:

- a new optional field on a doc, or
- a new id prefix.

Any other change needs a new `format` integer. Examples: a new required field, a
changed meaning of a field, a new `type`, a new hash, a new chunk encoding. For
a new `format`, update the server vault reader first. Until then the server
refuses to read the vault, and sync still works.

## Data flow

**Write path (local edit → remote):**
1. `VaultWatcher` catches `modify`/`create`/`delete`/`rename`.
2. `LocalDatabase` builds the file doc. A note of 256 KiB or less stays inline. A
   larger note and every binary are split into chunk docs (see "Chunking").
3. `LocalDatabase` stores the chunks that do not exist yet, then the file doc.
4. `Replicator`'s live sync pushes changed docs to CouchDB automatically.

**Read path (remote change → local):**
1. Live replication pulls new revisions into local PouchDB.
2. `LocalDatabase` changes feed emits the changed file doc.
3. `VaultWriter` applies the path rule. It reads `content`, or it gets the
   `children`, checks each hash, joins the chunks and writes to the vault
   (create/modify/delete/rename).
4. If a chunk is missing, `VaultWriter` writes nothing. It tries again when the
   chunk arrives and on each start.

**Loop prevention:** Every DB→vault write sets a suppression flag / known-mtime
so the resulting vault event is ignored and does not echo back into the DB.

## Chunking

A note of 256 KiB of UTF-8 or less stays inline in the file doc. A larger note is
split into fixed chunks of at most 256 KiB. A binary is always split into chunks
of 192 KiB of raw bytes, stored as base64. A chunk doc has the id `h:` + the
SHA-256 of its `data`, so identical chunks are stored once. Chunks keep CouchDB
docs small. Field details, limits and the replication order are in "Data model".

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
  The leaf with the highest `mtime` wins, and a tie goes to the higher `_rev`. Each
  loser with other content goes into the vault as `<name> (conflict YYYY-MM-DD
  HHmmss).<ext>` (the loser's `mtime`, UTC), and syncs as a new file. Only then
  does its leaf get a tombstone. An edit wins over a delete.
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
