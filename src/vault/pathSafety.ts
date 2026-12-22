// src/vault/pathSafety.ts
// Validates untrusted, replicated document paths before they are written to the
// vault. A path that is not absolute and contains no ".." segment cannot resolve
// outside the vault root, so rejecting those (plus backslashes / null bytes /
// dot-folders) provably confines writes to the vault. Pure — no Obsidian import.
import { decodeFileId } from "../model/FileDoc";

export function normalizeVaultPath(path: string): string | null {
  if (typeof path !== "string") return null;
  const raw = path.trim();
  if (raw === "") return null;

  // Reject null bytes and backslashes outright (separator confusion / injection).
  // Spaces are legal in vault paths and must NOT be rejected here.
  if (raw.includes("\0")) return null;
  if (raw.includes("\\")) return null;

  // Reject absolute paths: POSIX root, Windows drive letter, UNC (\\ already caught).
  if (raw.startsWith("/")) return null;
  if (/^[a-zA-Z]:/.test(raw)) return null;

  const segments = raw.split("/").filter((s) => s !== "" && s !== ".");
  if (segments.length === 0) return null;

  // Any parent-traversal segment escapes the vault — reject.
  if (segments.some((s) => s === "..")) return null;

  // v0.1: never write into dot-folders (.obsidian/, .trash/, …) at any depth —
  // Obsidian hides them, so a nested one is somewhere files can land unseen.
  if (segments.some((s) => s.startsWith("."))) return null;

  return segments.join("/");
}

// The path rule for a replicated file doc: the decoded id must equal the
// canonical path, and doc.path must equal it too. Returns that path, or null
// to drop the doc. One id then names exactly one vault file.
export function fileDocPath(doc: { _id: unknown; path: unknown }): string | null {
  const path = typeof doc._id === "string" ? decodeFileId(doc._id) : null;
  if (path === null) return null;
  if (normalizeVaultPath(path) !== path) return null;
  if (doc.path !== path) return null;
  return path;
}
