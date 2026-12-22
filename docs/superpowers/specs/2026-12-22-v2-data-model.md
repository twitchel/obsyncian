# VadeVault — Data Model v2 (Spec Addendum, issue #9)

The format sections of this addendum are frozen in the design spec
`2026-07-16-vadevault-plugin-design.md`, "Data model". That spec is the authority
for the document format from here on. This addendum stays as the rationale, the
decisions and the v1 to v2 migration design.

Sections amended in the design spec:

- **Data model**: new ids, file doc v2, chunk doc, meta doc.
- **Data flow** and **Chunking**: inline small files, chunk size, reader order.
- **Security model & trust boundaries**: the path rule now uses the decoded id.
- **Encryption**: the format slots only. The crypto design stays with #18.

`CLAUDE.md` "Known gap" and constraint 5 change with #10.

## Context

The v1 `FileDoc` (`src/model/FileDoc.ts`) has `_id` (the raw vault path),
`type: "note"`, `path`, `content` (the whole file), `mtime`, `ctime`, `size`
(`content.length`, in UTF-16 code units) and `deleted?`. A path that starts with
`_` cannot be an `_id`, so `isReservedDocId` skips it.

Four planned features change this doc: the `_` fix (#10), chunking (#11),
binaries (#12) and encryption (#18–#21). Each change alone needs a migration on
every device and a new server reader (vadevault/server#134). This addendum
defines all of them as one format, **format 2**. The format freezes at the end
of v0.3 (#77).

Facts that limit the design:

| Fact | Source |
| --- | --- |
| PouchDB rejects an id that starts with `_`, except `_design` and `_local`. | `node_modules/pouchdb-utils/lib/index.js:533` |
| The gateway refuses a `_bulk_docs` doc id that starts with `_`, except `_local/`. `_local` docs do not replicate. | server `internal/gateway/bulkdocs.go` (`reservedDocID`) |
| The gateway allows GET, HEAD, PUT and DELETE on an ordinary doc id. It refuses `_find`, `_purge`, `_compact` and `_design`. | server `internal/gateway/allowlist.go` |
| The gateway refuses a `.` or `..` segment, also inside a `%2F`-encoded doc id. | server `internal/gateway/gateway.go` (`splitPath`) |
| The nginx example limits a request body to 64 MiB. Caddy and Traefik have no limit by default. | server `deploy/examples/nginx.conf:16`; server design, "Requirements any proxy must satisfy" |
| The gateway sets no body limit on `/v/*`. It streams `_bulk_docs`. The 64 KiB cap applies to the JSON API only. | server `internal/gateway/bulkdocs.go`; `internal/api/middleware.go:41` |
| Both compose files run `couchdb:3.3` with no ini override, so CouchDB defaults apply. | server `docker-compose.yml`; plugin `docker-compose.yml` |
| Replication defaults: `batch_size` 100, `batches_limit` 10. Each batch is one `bulkDocs({new_edits: false})`. No transaction covers more than one doc. | `node_modules/pouchdb-replication/lib/index.js:185-186, 240` (9.0.0) |
| `Replicator.start()` passes no batch options. | `src/db/Replicator.ts` |
| Revisions are deterministic: the rev hash is the MD5 of the doc JSON. Two devices that create the same body get the same first revision. | `pouchdb-utils` `rev()`; `pouchdb-core/lib/index.js:1347` |
| `obsidianFetch` holds each whole response in memory. | `src/db/obsidianFetch.ts` |
| Obsidian's `normalizePath` applies Unicode NFC. | `node_modules/obsidian/obsidian.d.ts` |

## Doc ids

Every replicated id starts with a namespace prefix:

| Prefix | Doc | Example |
| --- | --- | --- |
| `f:` | File doc | `f:_templates/daily.md` |
| `h:` | Chunk doc | `h:` + 64 hex characters |
| `m:` | Meta and control docs | `m:vault` |
| other | Reserved. #60 names the settings prefix (recommended: `s:`). | |

A format 2 reader ignores a doc whose id has no known prefix. This rule hides the
v1 docs, and it makes a new prefix an additive change.

**Encoding.** `encodeFileId(path)` returns `"f:" + path`. The caller passes a
canonical path only: `normalizeVaultPath(path) === path`. `decodeFileId(id)`
returns `id.slice(2)` when `id` starts with `f:`, else `null`.

- **Stable.** The map is one-to-one and has no escape table and no state. A path
  always gives the same id.
- **`_`.** A file id starts with `f`, so PouchDB and the gateway accept it. Notes
  under `_templates/` sync.
- **Unicode.** The id holds the path exactly as the vault reports it. The id
  applies no normalization, because the writer must write the path that the id
  names (see the path rule). Open question 6 covers NFC on macOS and iOS.
- **Case.** Ids are case-sensitive, as in v1. `A.md` and `a.md` are two docs.
  Open question 7 covers case-insensitive file systems.
- **Length.** The format sets no limit. Replication sends ids in request bodies
  (`_bulk_get`, `_bulk_docs`). A server read puts the id in the URL (open
  question 8).
- **`.` and `..`.** A canonical path has no such segment, so the gateway never
  refuses a file id.

**The path rule (amends constraint 5).** `VaultWriter` and the `Reconciler` apply
these steps to each file doc:

1. Let `p = decodeFileId(doc._id)`. If `p` is `null`, drop the doc.
2. If `normalizeVaultPath(p)` is `null` or differs from `p`, drop and log.
3. If `doc.path !== p`, drop and log.
4. Write only to `p`.

The new statement is: **the decoded id must equal the canonical path, and
`doc.path` must equal it too.** `normalizeVaultPath` does not change. It
validates a path, not an id. The dot-folder rule stays (#12). `isReservedDocId`
and `skipReserved` go away. The doc keeps `path` because the server lists it,
and because path obfuscation can later replace the id with a keyed hash
(see Encryption hooks).

## File doc v2

```ts
export type FileType = "note" | "binary";

interface FileDocBase {
  _id: string;      // "f:" + path
  _rev?: string;
  type: FileType;   // "note" for .md (UTF-8 text), "binary" for all else (base64)
  format: 2;
  path: string;     // canonical vault path, equal to decodeFileId(_id)
  mtime: number;    // ms since epoch, from the writer's vault stat
  ctime: number;
  size: number;     // file size in bytes (UTF-8 bytes for a note)
  deleted?: true;
}

export interface InlineFileDoc extends FileDocBase {
  content: string;  // note text, or base64 for a binary
}

export interface ChunkedFileDoc extends FileDocBase {
  children: string[]; // chunk ids ("h:…") in file order
}

export type FileDocV2 = InlineFileDoc | ChunkedFileDoc;
```

Rules:

1. A file doc has exactly one of `content` and `children`.
2. The file is the concatenation of the decoded chunks, in `children` order.
3. A tombstone has `deleted: true`, `content: ""` and `size: 0`.
4. `format` is the format that the writer used. A reader skips a file doc with an
   unknown `format`. Issue #9 calls this field `schemaVersion`. This addendum
   uses one name for the doc and the vault (Decision 4).
5. Writers use the key order of the type, so equal docs get equal revisions.
6. Readers ignore unknown fields.

## Chunk doc

```ts
export interface ChunkDoc {
  _id: string;    // "h:" + lowercase hex SHA-256 of the UTF-8 bytes of data
  _rev?: string;
  type: "chunk";
  data: string;   // UTF-8 text piece (note) or base64 piece (binary)
}
```

**Hash.** SHA-256 over the UTF-8 bytes of `data`, in lowercase hex. The hash
covers the stored string, so a reader checks it without the file type. A text
chunk and a base64 chunk never share an id. The reader checks the hash before it
uses a chunk. On a mismatch it treats the chunk as missing and logs the id. The
plugin uses Web Crypto `crypto.subtle.digest` (open question 5).

**Size.** Fixed-size chunks. The writer target is 256 KiB of `data`:

- A note splits at code point boundaries, at 256 KiB of UTF-8 bytes or less.
- A binary splits its raw bytes at 192 KiB. That encodes to exactly 256 KiB of
  base64, with no padding. Each chunk decodes alone.
- A reader refuses a chunk with more than 1 MiB of `data`. This guards memory
  against a hostile server.

Why 256 KiB and not about 1 MB:

1. One push request holds up to `batch_size` docs. 100 × 1 MiB is over the
   64 MiB proxy limit. 100 × 256 KiB is 25 MiB.
2. Replication keeps up to `batches_limit × batch_size` docs in memory. At 1 MiB
   that is about 1 GiB on a phone.
3. An edit to a large file uploads less.

#11 also sets `batch_size: 50` and `batches_limit: 4` in `Replicator`. Then one
request carries at most 12.5 MiB, and at most 50 MiB waits in memory.

**Fixed, not content-defined.** A reader only joins `children`, so chunk
boundaries are not part of the format. Content-defined chunking can replace the
writer later with no format change. Fixed chunks are simple and cheap on mobile.
The cost: an insert in a large note uploads all later chunks again.

**Small files stay inline.** Recommendation: a writer stores `content` inline
when the encoded content is 256 KiB or less. Larger files get two or more chunks.

1. An inline doc is complete alone. Only large files can wait for chunks.
2. Obsidian saves a note often while the user types. Each save of a chunked note
   makes a new chunk that stays until garbage collection. Old inline revisions go
   away with CouchDB compaction (open question 10).
3. The server reads and searches inline notes with the `content` field, as the
   MCP spec plans.

The cost is two read paths, and no dedup for small files. This amends the design
spec ("never full content") and #11 scope item 4 (Decision 2). The threshold is
a writer policy. A reader accepts both forms at any size.

## Meta doc

```ts
export interface MetaDoc {
  _id: "m:vault";
  _rev?: string;
  type: "meta";
  format: number;     // 1 = v0.1 docs, 2 = this addendum
  encrypted: boolean; // false until #19
  encryption: null | { scheme: string; [field: string]: unknown }; // shape owned by #18
  migration?: { to: number; device: string; startedAt: number };  // present only during a migration
}
```

**One version field.** `format` is the vault's schema version. The server reads
`format`, and a second number could disagree with it. No meta doc means
format 1.

**Writers.** Only a direct PUT to the remote (`remote.put`) writes `m:vault`. No
device writes it locally, so replication makes no conflicts on it. CouchDB
answers 409 to a create of an existing id and to a stale `_rev`. That 409 orders
the writers (open question 3). The doc holds device data only in `migration`.

**What the server reads.**

1. `GET /{db}/m%3Avault`.
2. 404: format 1, plain text. Use the v1 reader.
3. `encrypted: true`: refuse ("end-to-end encrypted").
4. A `format` that the server does not know: refuse ("newer sync format").
5. `format: 1` (a migration runs): use the v1 reader.
6. `format: 2`: use the v2 reader:
   - List docs whose `_id` starts with `f:`, with `type` `note` or `binary` and
     no `deleted`. Skip a doc whose `format` is not 2.
   - Read `content`, or get each `children` id, check its hash, decode and join.
   - If a chunk is missing, report "not available yet". Never return part of a
     file.
   - Ignore ids with any other prefix.

**Format change rule (#77).** After the freeze, a change is additive when old
readers can ignore it: a new optional field, or a new id prefix. Any other
change increments `format`: a new required field, a changed meaning, a new
`type`, or a new hash. The server needs a reader for a new format first. Until
then it refuses to read the vault. Sync still works, because the gateway does not
read docs.

## Safe replication order

No transaction covers more than one doc. A reader can see a file doc before its
chunks for three reasons:

- CouchDB can return `_changes` out of order across shards (open question 2).
- One doc in a batch can fail while the others succeed.
- A hostile server can hold back a chunk.

So the reader rule gives the safety. The writer order only makes the usual case
fast.

**Writer** (`VaultWatcher` → `LocalDatabase`):

1. Split the content and hash each chunk.
2. Find the missing chunks with `allDocs({ keys })`. Write them with `bulkDocs`.
3. When step 2 succeeds, put the file doc.

The chunks get lower local sequence numbers, so replication pushes them in the
same batch or an earlier one. Chunks never change. Two devices that write the
same chunk create the same revision.

**Reader** (`VaultWriter`, also from the `Reconciler`):

1. Apply the path rule.
2. If the doc has `content`, apply it as today.
3. If the doc has `children`, get them with `allDocs({ keys, include_docs })` and
   check each hash.
4. If all chunks are present, join, decode and write. Arm the suppressor as today.
5. If a chunk is missing, do not write and do not delete the vault file. Put the
   doc in a pending map by path, with its missing ids. A newer revision replaces
   the entry.
6. The DB → vault feed also passes `h:` docs. On a chunk arrival, check the
   entries that wait for it. When an entry is complete, read the current winning
   file doc again and go to step 1.
7. A tombstone applies at once and clears the entry for its path.
8. The status bar shows the pending count. There is no timeout. On each start
   the `Reconciler` tries all file docs again.

`LocalDatabase.onChange` passes only `type === "note"` today. #11 widens it.

## Migration v1 → v2

**v1 client behaviour** (0.2.0, from the code):

- `VaultWriter` drops a doc whose `_id` differs from `path` before any write or
  delete. So `f:` docs and their tombstones never touch a v1 vault.
- `onChange` and `allFiles` pass only `type === "note"`. Chunk and meta docs never
  reach the writer.
- 0.2.0 has no gate. It keeps the sync of v1 docs, and it never sees v2 changes.
  The devices diverge with no message.
- A v1 soft delete (`deleted: true` on a v1 id) deletes the file on every v1
  device.

> **Warning:** Never soft-delete v1 docs. A v1 device deletes the vault file.

**Gate release.** Ship 0.2.1 before 0.3.0, with the gate only (Decision 3). On
start, and when `m:vault` changes, it stops sync with a fatal status if `format`
is above 1 or `encrypted` is true: "This vault uses a newer sync format. Update
the VadeVault plugin." It reads only, so it is a valid patch release.

**v0.3 start-up.** One device migrates. The other devices wait, then pull.

1. Get `m:vault` from the remote. On a network error, start from the local DB if
   its `m:vault` has `format: 2`. Else retry later. Never migrate offline.
2. If `encrypted` is true or `format` is unknown, stop with "update the plugin".
   Write nothing.
3. If `format` is 2, start normally. If the local DB has no `m:vault` yet, first
   run a one-shot pull, so the `Reconciler` sees the v2 docs.
4. If the doc is missing, claim it: PUT `{ format: 1, encrypted: false,
   encryption: null, migration: { to: 2, device, startedAt } }`. On a 409, go to
   step 1.
5. If `format` is 1 and another device holds a claim younger than 15 minutes,
   show "Another device is upgrading the vault" and go to step 1 after 30 s. If
   the claim is older, take it over with a PUT and the current `_rev`. On a 409,
   go to step 1.
6. With the claim held, migrate:
   1. Run a one-shot two-way sync of the v1 docs.
   2. For each v1 doc (no prefix, `type: "note"`, `_id === path`, a path that
      passes the path rule), build the v2 doc. Copy `path`, `content`, `mtime`,
      `ctime` and `deleted`. Count `size` in UTF-8 bytes. Skip the doc if its
      `f:` id exists.
   3. Write the v2 docs locally with `bulkDocs`.
   4. Run a one-shot push. Continue only with zero write failures.
   5. PUT `m:vault` with the `_rev`: `{ format: 2, encrypted: false, encryption:
      null }`. On a 409, go to step 1.
   6. Start normally: the `Reconciler`, then live sync.

The `Reconciler` then pushes each vault file that is newer on disk than its v2
doc. This recovers edits made while the plugin was off, and edits made on a v1
device after the migration, when that device upgrades.

**Two devices upgrade at the same time.** The 409 on the create lets one claim
win, and the other device waits. If both migrate (a takeover while the first
device still runs), both build docs from the same synced v1 state. Equal bodies
give equal revisions, so no conflict occurs. A note edited on a v1 device between
their syncs gives two first revisions. CouchDB keeps both and picks a winner. The
conflict queue (#14) shows it.

**v1 docs.** Keep them in v0.3. Format 2 readers ignore them, and they are a copy
for a manual rollback. Remove them later with a hard delete (`_deleted`), never
the soft flag (Decision 6). A hard-deleted stub has no `type`, so the v1
`onChange` filter skips it (open question 9).

**Failure and rollback.**

- A failure before step 6.5 leaves `format: 1`. v1 devices continue. The next
  start resumes under the same claim. Step 6.2 skips the docs that exist.
- After step 6.5 there is no automatic rollback. A device on 0.2.1 stops. An
  administrator can delete `m:vault` to return to format 1. The v1 docs are
  intact up to the migration. Edits after it exist only in `f:` docs. Document
  this; do not build it.

**Release.** Format 2 must appear once, with all its parts. Ship #10, #11 and #12
together as 0.3.0 (Decision 8).

## Garbage collection of chunks

Defer it to #22 (v0.6). Inline small files limit the garbage to large files. A
safe rule needs a grace period across devices, because a file doc can arrive
after its chunks. The gateway refuses `_purge` and `_compact`, so space recovery
also needs a server feature. The format needs no change now. #22 can put its lock
in an `m:` doc, for example `m:gc`.

## Encryption hooks

Slots only. #18 owns the crypto design.

- Meta doc: `encrypted` and `encryption`. Format 2 plaintext vaults write `false`
  and `null`.
- Gate: a client without encryption support stops on `encrypted: true`. #10
  builds this check now, so every 0.3 client stops safely.
- Chunk doc: `data` can hold ciphertext. The id can be a keyed hash (#18 item 4),
  still under `h:`. The SHA-256 check applies to plaintext vaults only.
- File doc: `content` can hold ciphertext.
- Path obfuscation (#21): the id can be `f:` + a keyed hash of the path, and
  `path`, `mtime`, `ctime` and `size` can hold ciphertext. The path rule then
  becomes "the id equals `f:` + the keyed hash of the decrypted canonical path".
- #18 decides if these changes keep `format: 2` or need format 3. Both are safe:
  an old reader stops on `encrypted: true`.

## Impact

- **#10:** `encodeFileId` and `decodeFileId`; the path rule in `VaultWriter` and
  `Reconciler`; remove `isReservedDocId`; `format: 2` and byte `size` in
  `makeNoteDoc`; the prefix filter in `LocalDatabase`; the meta gate, the claim
  and the migration; the one-shot pull on the first v2 start. Folder fan-out can
  use an `allDocs` key range on `f:<folder>/`. Tests: round trips for `_`,
  unicode and space paths; a migration run twice; a concurrent claim (409); the
  gate for an unknown `format` and for `encrypted: true`; a v1 doc that fails
  the path rule.
- **0.2.1 (if Decision 3 is accepted):** the gate only, with a test for a meta
  doc that arrives on the live feed.
- **#11:** the chunker (fixed 256 KiB, code point safe); SHA-256; the inline
  threshold; chunks before the file doc; the pending map and hash check; the
  replication batch options. Tests: out-of-order arrival, a bad hash, a chunk
  that never arrives.
- **#12:** `type: "binary"`, base64 chunks of 192 KiB raw. The 50 MB file limit
  fits under the 64 MiB proxy limit only because the file is chunked.
- **#77:** copy the types and the format change rule of this addendum into the
  design spec "Data model" section.
- **Server reader (#134) and MCP:** read `m:vault` as described; `list_notes`
  filters on `f:` + prefix; `search_notes` with `$regex` on `content` finds
  inline notes only; reassemble and hash-check chunks; ignore unknown prefixes;
  test against fixtures from the plugin. `doc_count` counts chunks and v1 docs.
- **#60 and #61:** take a prefix from this namespace. The server hides it.
- **#22 and #23:** locks under `m:`. A purge of v2 tombstones must not touch v1
  ids with the soft flag.

## Decisions

The user accepted each recommendation below on 2026-12-22. The rest of this addendum follows these decisions.

1. **Id prefixes (`f:`, `h:`, `m:`) or an escape of a leading `_` only.**
   Decision: prefixes. Trade-off: every id changes, but the docs migrate
   once anyway, and a key range finds each kind. An escape keeps most ids equal
   to the path, but it needs an escape for the escape character.
2. **Inline files of 256 KiB or less, or chunks for all files.** Decision:
   inline. Trade-off: two read paths and an amendment to the spec and #11,
   against chunk garbage on every save and a wait for chunks on every note.
3. **A gate-only 0.2.1 before 0.3.0.** Decision: yes. Trade-off: one more
   release, against v1 devices that diverge with no message.
4. **One name, `format`, for the vault and the file doc.** Decision: yes.
   Trade-off: the name differs from `schemaVersion` in #9 and #10.
5. **One migrator with a 409 claim, or each device migrates without a lock.**
   Decision: one migrator, plus deterministic docs. Trade-off: other
   devices wait, and a stale claim needs a 15-minute timeout. Without a lock,
   devices with different v1 states create conflicting first revisions.
6. **Keep v1 docs until v0.6 (#23), or delete them at migration.**
   Decision: keep. Trade-off: more storage and a higher `doc_count`,
   against a rollback copy and no risk to v1 devices.
7. **Chunk size 256 KiB with batches of 50, or about 1 MB.** Decision:
   256 KiB. Trade-off: more docs, against the 64 MiB proxy limit and phone
   memory.
8. **Ship #10, #11 and #12 together as 0.3.0.** Decision: yes. Trade-off:
   a later first release, against a format that appears in parts.

## Open questions and unverified facts

1. **CouchDB size limits.** The CouchDB 3 defaults are `max_document_size`
   8,000,000 bytes and `max_http_request_size` 4 GiB. This comes from the CouchDB
   docs, not from the repos. Check with `GET /_node/_local/_config/couchdb` on
   the test container.
2. **`_changes` order.** The claim that a clustered CouchDB (default `q=2`)
   returns changes out of order across shards is unverified. The reader rule does
   not depend on it.
3. **409 as a lock.** A create of an existing id returns 409 on a single-node
   server. A multi-node cluster is not a deployment target. Unverified.
4. **`requestUrl` limits.** `obsidian.d.ts` gives no body or response size limit.
   Test a 12.5 MiB push and response on Android.
5. **Web Crypto on mobile.** `crypto.subtle` in Obsidian on Android and iOS is
   unverified. The fallback is a pure-JS SHA-256 in the bundle.
6. **Unicode.** Is `TFile.path` always NFC on macOS and iOS? If not, one name can
   have two ids across platforms.
7. **Case.** Two docs that differ only by case collide on a case-insensitive file
   system. v1 has the same gap. Out of scope.
8. **Long ids.** A proxy URL limit can block a server read of a very long id.
   Replication is not affected. Decide if the plugin skips paths over a byte
   limit.
9. **Deleted stubs.** The claim that PouchDB delivers a hard-deleted doc as
   `{_id, _rev, _deleted}` with no `type` is unverified. Test it before the v1
   cleanup.
10. **Compaction.** The claim that CouchDB 3 compacts by default, and so removes
    old inline revisions, is unverified.
11. **Server reader scope.** server#134 says it refuses a vault whose meta doc is
    not v2. The MCP spec reads a vault with no meta doc as format 1. The server
    must pick one. This addendum keeps format 1 readable.
