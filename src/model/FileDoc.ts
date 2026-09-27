// src/model/FileDoc.ts
export type FileType = "note";

export interface FileDoc {
  _id: string;
  _rev?: string;
  type: FileType;
  path: string;
  content: string;
  mtime: number;
  ctime: number;
  size: number;
  deleted?: boolean;
}

export function isNote(path: string): boolean {
  return path.toLowerCase().endsWith(".md");
}

// CouchDB reserves document ids beginning with "_", and v0.1 uses the vault path
// verbatim as the id, so a note under a folder like `_templates/` cannot be
// stored. Callers must skip these rather than let PouchDB raise bad_request 400.
// Lifting the restriction needs an id encoding, which is a v0.2 data-model change.
export function isReservedDocId(path: string): boolean {
  return path.startsWith("_");
}

export function makeNoteDoc(
  path: string,
  content: string,
  stat: { mtime: number; ctime: number }
): FileDoc {
  return {
    _id: path,
    type: "note",
    path,
    content,
    mtime: stat.mtime,
    ctime: stat.ctime,
    size: content.length,
  };
}
