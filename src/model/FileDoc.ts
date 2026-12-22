// src/model/FileDoc.ts
export type FileType = "note";

// Key order matters: the rev hash is the MD5 of the doc JSON, so writers build
// docs in this order and equal docs get equal revisions.
interface FileDocBase {
  _id: string; // FILE_ID_PREFIX + path
  _rev?: string;
  type: FileType;
  format: 2;
  path: string; // canonical vault path, equal to decodeFileId(_id)
  mtime: number;
  ctime: number;
  size: number; // UTF-8 bytes
  deleted?: true;
}

export interface InlineFileDoc extends FileDocBase {
  content: string;
  children?: never;
}

export interface ChunkedFileDoc extends FileDocBase {
  children: string[]; // chunk ids in file order; the file is their joined data
  content?: never;
}

// Exactly one of content and children.
export type FileDoc = InlineFileDoc | ChunkedFileDoc;

export const FILE_ID_PREFIX = "f:";

// The caller passes a canonical path. No Unicode normalization: the id names
// the exact path that the writer writes.
export function encodeFileId(path: string): string {
  return FILE_ID_PREFIX + path;
}

// Returns null for an id that is not a file id.
export function decodeFileId(id: string): string | null {
  return id.startsWith(FILE_ID_PREFIX) ? id.slice(FILE_ID_PREFIX.length) : null;
}

export function isNote(path: string): boolean {
  return path.toLowerCase().endsWith(".md");
}

const utf8 = new TextEncoder();

export function makeNoteDoc(
  path: string,
  content: string,
  stat: { mtime: number; ctime: number }
): InlineFileDoc {
  return {
    _id: encodeFileId(path),
    type: "note",
    format: 2,
    path,
    mtime: stat.mtime,
    ctime: stat.ctime,
    size: utf8.encode(content).length,
    content,
  };
}

export function makeNoteTombstone(doc: FileDoc, mtime: number): InlineFileDoc {
  return {
    _id: doc._id,
    _rev: doc._rev,
    type: "note",
    format: 2,
    path: doc.path,
    mtime,
    ctime: doc.ctime,
    size: 0,
    deleted: true,
    content: "",
  };
}
