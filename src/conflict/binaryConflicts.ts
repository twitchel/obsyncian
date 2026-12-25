// src/conflict/binaryConflicts.ts
// The rules for a binary conflict: the winner and the name of the file that
// keeps a losing version. Pure, and the same on every device for the same leaves.

// The fields of a leaf revision that the rules read.
export interface BinaryLeaf {
  _rev?: string;
  mtime: number;
  size: number;
  deleted?: true;
  children?: string[];
  content?: string;
}

// A replicated mtime is untrusted. A bad one ranks lowest.
function rankTime(mtime: unknown): number {
  return typeof mtime === "number" && Number.isFinite(mtime) ? mtime : -Infinity;
}

// Positive when a ranks above b.
function compareLeaves(a: BinaryLeaf, b: BinaryLeaf): number {
  // A leaf with content ranks above a soft-deleted leaf: an edit wins over a delete.
  if (!a.deleted !== !b.deleted) return a.deleted ? -1 : 1;
  const ta = rankTime(a.mtime);
  const tb = rankTime(b.mtime);
  if (ta !== tb) return ta > tb ? 1 : -1;
  const ra = a._rev ?? "";
  const rb = b._rev ?? "";
  if (ra === rb) return 0;
  return ra > rb ? 1 : -1;
}

// The leaf with the highest mtime; a tie goes to the higher _rev string.
export function pickWinner<T extends BinaryLeaf>(leaves: readonly T[]): T {
  if (leaves.length === 0) throw new Error("pickWinner needs at least one leaf");
  return leaves.reduce((best, leaf) => (compareLeaves(leaf, best) > 0 ? leaf : best));
}

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

// YYYY-MM-DD HHmmss in UTC. A value that is not a valid time gives the epoch.
function utcStamp(mtime: unknown): string {
  let d = new Date(typeof mtime === "number" ? mtime : Number.NaN);
  if (Number.isNaN(d.getTime())) d = new Date(0);
  const date = `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  return `${date} ${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
}

// `<name> (conflict YYYY-MM-DD HHmmss).<ext>`, from the loser's mtime. n > 1
// adds ` n` after the bracket, for a path that holds other content.
export function conflictSiblingPath(path: string, mtime: number, n = 1): string {
  const slash = path.lastIndexOf("/");
  const dir = path.slice(0, slash + 1);
  const file = path.slice(slash + 1);
  const dot = file.lastIndexOf(".");
  // A dot first or last in the name is not an extension.
  const hasExt = dot > 0 && dot < file.length - 1;
  const name = hasExt ? file.slice(0, dot) : file;
  const ext = hasExt ? file.slice(dot) : "";
  const count = n > 1 ? ` ${n}` : "";
  return `${dir}${name} (conflict ${utcStamp(mtime)})${count}${ext}`;
}

// Equal size and equal body: the same chunk ids in the same order, or the same
// inline content. Chunk ids are hashes, so no chunk is read.
export function sameContent(a: BinaryLeaf, b: BinaryLeaf): boolean {
  if (a.size !== b.size) return false;
  if (typeof a.content === "string" || typeof b.content === "string") return a.content === b.content;
  if (!Array.isArray(a.children) || !Array.isArray(b.children)) return false;
  return a.children.length === b.children.length && a.children.every((id, i) => id === b.children?.[i]);
}
