// src/sync/migrate.ts
// The v1 -> v2 vault migration. Pure: it works on injected PouchDB handles.
import type PouchDB from "pouchdb-core";
import { ChunkDoc, chunkFileDoc } from "../model/ChunkDoc";
import { FileDoc, makeNoteDoc, makeNoteTombstone } from "../model/FileDoc";
import { Sha256Hex, sha256Hex } from "../model/sha256";
import { normalizeVaultPath } from "../vault/pathSafety";
import { META_DOC_ID } from "./formatGate";

export interface MetaDoc {
  _id: typeof META_DOC_ID;
  _rev?: string;
  type: "meta";
  format: number;
  encrypted: boolean;
  encryption: null | { scheme: string; [field: string]: unknown };
  migration?: { to: number; device: string; startedAt: number };
}

// A migration step that failed with no HTTP status. The message is safe to show.
export class MigrationError extends Error {}

// After this time another device can take over a migration claim.
export const CLAIM_STALE_MS = 15 * 60_000;

// Ids with these prefixes are format 2 docs, never v1 notes.
const V2_PREFIXES = ["f:", "h:", "m:"];

// Rows read at a time, so a large vault does not load into memory at once.
const PAGE_SIZE = 100;

// The v2 doc for a v1 note, or null for any other doc. All values come from the
// v1 doc, so every device builds the same body and gets the same revision.
// A v1 doc that fails the path rule or has bad fields is dropped and logged.
export function v2FromV1(doc: unknown): FileDoc | null {
  if (typeof doc !== "object" || doc === null) return null;
  const d = doc as Record<string, unknown>;
  const id = d._id;
  if (typeof id !== "string" || d.type !== "note") return null;
  if (V2_PREFIXES.some((p) => id.startsWith(p))) return null;

  if (d.path !== id || normalizeVaultPath(id) !== id) {
    console.warn(
      `VadeVault: migration dropped a v1 doc that fails the path rule: ` +
        `${JSON.stringify(id)} / ${JSON.stringify(d.path)}`
    );
    return null;
  }
  if (typeof d.content !== "string" || typeof d.mtime !== "number" || typeof d.ctime !== "number") {
    console.warn(`VadeVault: migration dropped a malformed v1 doc: ${JSON.stringify(id)}`);
    return null;
  }

  const note = makeNoteDoc(id, d.content, { mtime: d.mtime, ctime: d.ctime });
  if (d.deleted !== true) return note;
  // A new doc has no revision, so drop the key that makeNoteTombstone sets.
  const tombstone = makeNoteTombstone(note, d.mtime);
  delete tombstone._rev;
  return tombstone;
}

// Writes the chunks whose ids are not stored yet. Equal ids hold equal data.
async function writeChunks(local: PouchDB.Database, chunks: ChunkDoc[]): Promise<void> {
  const unique = [...new Map(chunks.map((c) => [c._id, c])).values()];
  if (unique.length === 0) return;
  const res = await local.allDocs({ keys: unique.map((c) => c._id) });
  const live = new Set<string>();
  for (const row of res.rows as Array<{ id?: string; value?: { deleted?: boolean } }>) {
    if (row.id && row.value && !row.value.deleted) live.add(row.id);
  }
  const missing = unique.filter((c) => !live.has(c._id));
  if (missing.length === 0) return;
  for (const r of await local.bulkDocs(missing)) {
    // A 409 means another writer stored the chunk first.
    if ("error" in r && r.error && r.status !== 409) {
      throw new MigrationError("Could not write the upgraded notes. VadeVault will try again.");
    }
  }
}

// Writes the v2 doc for each v1 note in the local DB and returns the count.
// A note over the inline limit becomes a doc with chunks, and the chunks go
// first. An existing f: id is skipped, so a second run, or a resume, changes
// nothing. The v1 docs stay unchanged: a v1 device deletes the file of a
// soft-deleted doc.
export async function writeV2Docs(local: PouchDB.Database, sha256: Sha256Hex = sha256Hex): Promise<number> {
  let written = 0;
  let startkey: string | undefined;
  for (;;) {
    const page = await local.allDocs({
      include_docs: true,
      limit: PAGE_SIZE,
      ...(startkey === undefined ? {} : { startkey, skip: 1 }),
    });
    if (page.rows.length === 0) break;
    startkey = page.rows[page.rows.length - 1].id;

    const built = page.rows.map((r) => v2FromV1(r.doc)).filter((d): d is FileDoc => d !== null);
    if (built.length > 0) {
      const existing = await local.allDocs({ keys: built.map((d) => d._id) });
      const fresh = built.filter((_, i) => "error" in existing.rows[i]);
      const files: FileDoc[] = [];
      const chunks: ChunkDoc[] = [];
      for (const doc of fresh) {
        const stored = await chunkFileDoc(doc, sha256);
        files.push(stored.file);
        chunks.push(...stored.chunks);
      }
      await writeChunks(local, chunks);
      const results = await local.bulkDocs(files);
      for (const r of results) {
        // A 409 means the f: doc appeared after the check: skip it as well.
        if ("error" in r && r.error) {
          if (r.status !== 409) throw new MigrationError("Could not write the upgraded notes. VadeVault will try again.");
        } else {
          written++;
        }
      }
    }
    if (page.rows.length < PAGE_SIZE) break;
  }
  return written;
}

// A 404 on the meta doc GET means "no such doc" only when the body says so.
// Any other 404 means the vault itself is missing.
function isMissingDoc(e: unknown): boolean {
  const { status, reason } = (e ?? {}) as { status?: number; reason?: string };
  return status === 404 && (reason === "missing" || reason === "deleted");
}

function isConflict(e: unknown): boolean {
  return (e as { status?: number } | null)?.status === 409;
}

// The `m:vault` doc, or null when the DB has none (format 1).
export async function readMeta(db: PouchDB.Database): Promise<MetaDoc | null> {
  try {
    return (await db.get(META_DOC_ID)) as unknown as MetaDoc;
  } catch (e) {
    if (isMissingDoc(e)) return null;
    throw e;
  }
}

// "held": this device has the claim at `rev`. "busy": another device has a
// live claim. "lost": a 409, so the meta doc changed: read it again.
export type ClaimResult = { kind: "held"; rev: string } | { kind: "busy" } | { kind: "lost" };

// A claim by another device that started less than CLAIM_STALE_MS ago. A start
// time as far in the future is stale too, so a bad clock cannot block forever.
function isLiveClaim(meta: MetaDoc, device: string, now: number): boolean {
  const m = meta.migration;
  if (!m || typeof m.startedAt !== "number" || m.device === device) return false;
  return Math.abs(now - m.startedAt) < CLAIM_STALE_MS;
}

// Claims a format 1 vault with a direct PUT of `m:vault` to the remote. A create
// and a PUT with the current `_rev` both get 409 when another device wrote
// first, so only one device can win.
export async function claimVault(
  remote: PouchDB.Database,
  meta: MetaDoc | null,
  device: string,
  now: () => number
): Promise<ClaimResult> {
  const time = now();
  if (meta && isLiveClaim(meta, device, time)) return { kind: "busy" };
  const claim: MetaDoc = {
    _id: META_DOC_ID,
    ...(meta?._rev ? { _rev: meta._rev } : {}),
    type: "meta",
    format: 1,
    encrypted: false,
    encryption: null,
    migration: { to: 2, device, startedAt: time },
  };
  try {
    const res = await remote.put(claim);
    return { kind: "held", rev: res.rev };
  } catch (e) {
    if (isConflict(e)) return { kind: "lost" };
    throw e;
  }
}

// A `_local` doc does not replicate, so the id stays with this local DB.
const DEVICE_DOC_ID = "_local/vadevault-device";

// A random id for this device, kept in the local DB. The claim names it, so a
// device can resume its own claim after a restart.
export async function loadDeviceId(local: PouchDB.Database): Promise<string> {
  try {
    const doc = (await local.get(DEVICE_DOC_ID)) as unknown as { device?: unknown };
    if (typeof doc.device === "string") return doc.device;
  } catch (e) {
    if ((e as { status?: number } | null)?.status !== 404) throw e;
  }
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const device = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  try {
    await local.put({ _id: DEVICE_DOC_ID, device });
  } catch (e) {
    // Another call stored an id first: use that one.
    if (isConflict(e)) return loadDeviceId(local);
    throw e;
  }
  return device;
}

// Migrates a claimed format 1 vault: sync the v1 docs, build the v2 docs, push
// them, then set format 2. Returns false when the final PUT gets a 409: the
// claim moved, so the caller reads the meta doc again. A run that stops before
// the final PUT leaves format 1, and the next run skips the docs that exist.
export async function migrateVault(
  local: PouchDB.Database,
  remote: PouchDB.Database,
  claimRev: string
): Promise<boolean> {
  await local.sync(remote);
  await writeV2Docs(local);
  const push = await local.replicate.to(remote);
  if (push.doc_write_failures > 0) {
    throw new MigrationError("The server refused part of the vault upgrade. VadeVault will try again.");
  }
  const meta: MetaDoc = { _id: META_DOC_ID, _rev: claimRev, type: "meta", format: 2, encrypted: false, encryption: null };
  try {
    await remote.put(meta);
  } catch (e) {
    if (isConflict(e)) return false;
    throw e;
  }
  // A local copy of the format 2 meta doc lets the next start begin offline.
  await local.replicate.from(remote);
  return true;
}
