// tests/vault/FileSizeLimit.test.ts
import { describe, it, expect } from "vitest";
import { FileSizeLimit } from "../../src/vault/FileSizeLimit";
import { MAX_FILE_BYTES } from "../../src/model/ChunkDoc";

const MB = 1024 * 1024;

describe("FileSizeLimit", () => {
  it("allows a file at the limit and refuses a larger one", () => {
    const limit = new FileSizeLimit(() => 50 * MB);
    expect(limit.allows("a.png", 50 * MB, "local")).toBe(true);
    expect(limit.allows("a.png", 50 * MB + 1, "local")).toBe(false);
  });

  it("never allows more than MAX_FILE_BYTES", () => {
    const limit = new FileSizeLimit(() => 10 * MAX_FILE_BYTES);
    expect(limit.bytes).toBe(MAX_FILE_BYTES);
    expect(limit.allows("a.png", MAX_FILE_BYTES + 1, "remote")).toBe(false);
  });

  it("defaults to MAX_FILE_BYTES", () => {
    expect(new FileSizeLimit().bytes).toBe(MAX_FILE_BYTES);
  });

  it("reports a path once for each side, and again after it fits once", () => {
    const messages: string[] = [];
    const limit = new FileSizeLimit(() => 50 * MB, (m) => messages.push(m));
    limit.allows("v.mp4", 80 * MB, "local");
    limit.allows("v.mp4", 81 * MB, "local");
    expect(messages).toEqual(["v.mp4 is 80 MB, over the 50 MB limit. It does not sync."]);
    limit.allows("v.mp4", 80 * MB, "remote");
    expect(messages[1]).toBe("v.mp4 on the server is 80 MB, over the 50 MB limit. It is not written to this vault.");
    limit.allows("v.mp4", 1, "local");
    limit.allows("v.mp4", 80 * MB, "local");
    expect(messages).toHaveLength(3);
  });

  it("reads the limit on each call, so a settings change applies at once", () => {
    let max = 50 * MB;
    const limit = new FileSizeLimit(() => max);
    expect(limit.allows("a.png", 60 * MB, "local")).toBe(false);
    max = 64 * MB;
    expect(limit.allows("a.png", 60 * MB, "local")).toBe(true);
  });
});
