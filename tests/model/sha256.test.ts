// tests/model/sha256.test.ts
import { describe, it, expect, vi } from "vitest";
import { pickSha256, sha256Js, sha256Subtle } from "../../src/model/sha256";

const utf8 = new TextEncoder();

// FIPS 180-2 and NIST CAVS vectors.
const VECTORS: Array<[string, string]> = [
  ["", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"],
  ["abc", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"],
  [
    "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq",
    "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
  ],
  [
    "abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu",
    "cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1",
  ],
  ["a".repeat(1_000_000), "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0"],
];

describe("sha256Js (the fallback)", () => {
  it.each(VECTORS.map(([m, h]) => [m.length, m, h]))("matches the vector for a %i-character message", async (_n, msg, hex) => {
    expect(await sha256Js(utf8.encode(msg as string))).toBe(hex);
  });

  // Lengths around the 55/56/64-byte padding edges, against Web Crypto.
  it("agrees with Web Crypto for every length from 0 to 200 bytes", async () => {
    for (let n = 0; n <= 200; n++) {
      const bytes = new Uint8Array(n).map((_, i) => (i * 31 + n) & 0xff);
      expect(await sha256Js(bytes)).toBe(await sha256Subtle(bytes));
    }
  });
});

describe("sha256Subtle", () => {
  it.each(VECTORS.slice(0, 3))("matches the vector for %j", async (msg, hex) => {
    expect(await sha256Subtle(utf8.encode(msg))).toBe(hex);
  });
});

describe("pickSha256", () => {
  it("uses crypto.subtle.digest when it exists", async () => {
    const digest = vi.fn(async () => new Uint8Array(32).fill(0xab).buffer);
    const hash = pickSha256({ subtle: { digest } });
    expect(await hash(utf8.encode("abc"))).toBe("ab".repeat(32));
    expect(digest).toHaveBeenCalledWith("SHA-256", expect.any(Uint8Array));
  });

  it.each([
    ["no crypto", undefined],
    ["no subtle", {}],
    ["no digest", { subtle: {} }],
  ])("falls back to plain JS with %s", async (_label, crypto) => {
    const hash = pickSha256(crypto as Parameters<typeof pickSha256>[0]);
    expect(await hash(utf8.encode("abc"))).toBe(VECTORS[1][1]);
  });
});
