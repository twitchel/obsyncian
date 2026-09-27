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
