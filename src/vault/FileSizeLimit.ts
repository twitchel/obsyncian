// src/vault/FileSizeLimit.ts
// The user's maximum file size, for both sync directions. Pure — no Obsidian
// import. The message names the path and the sizes only, never content.
import { MAX_FILE_BYTES } from "../model/ChunkDoc";

// "local": a vault file not pushed. "remote": a replicated doc not written.
export type SizeSide = "local" | "remote";

const MB = 1024 * 1024;

function mb(bytes: number): string {
  return String(Math.round((bytes / MB) * 10) / 10);
}

export class FileSizeLimit {
  // side + path of each file already reported, so a Notice shows once.
  private reported = new Set<string>();

  constructor(
    private maxBytes: () => number = () => MAX_FILE_BYTES,
    private notify: (message: string) => void = () => {}
  ) {}

  // The limit now: the setting, never above MAX_FILE_BYTES.
  get bytes(): number {
    return Math.min(this.maxBytes(), MAX_FILE_BYTES);
  }

  // True when a file of this size may sync. Else reports the path once for
  // the side. A path that fits clears its report, so a later growth reports again.
  allows(path: string, bytes: number, side: SizeSide): boolean {
    const key = `${side}:${path}`;
    const max = this.bytes;
    if (bytes <= max) {
      this.reported.delete(key);
      return true;
    }
    if (!this.reported.has(key)) {
      this.reported.add(key);
      this.notify(
        side === "local"
          ? `${path} is ${mb(bytes)} MB, over the ${mb(max)} MB limit. It does not sync.`
          : `${path} on the server is ${mb(bytes)} MB, over the ${mb(max)} MB limit. It is not written to this vault.`
      );
    }
    return false;
  }
}
