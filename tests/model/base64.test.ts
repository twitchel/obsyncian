// tests/model/base64.test.ts
import { describe, it, expect } from "vitest";
import { base64DecodedLength, decodeBase64, decodeBase64Into, encodeBase64 } from "../../src/model/base64";

const ALL_BYTES = Uint8Array.from({ length: 256 }, (_, i) => i);

describe("encodeBase64", () => {
  it.each([
    ["", ""],
    ["f", "Zg=="],
    ["fo", "Zm8="],
    ["foo", "Zm9v"],
    ["foob", "Zm9vYg=="],
    ["fooba", "Zm9vYmE="],
    ["foobar", "Zm9vYmFy"],
  ])("encodes the RFC 4648 vector %j", (raw, b64) => {
    expect(encodeBase64(new TextEncoder().encode(raw))).toBe(b64);
  });

  it("matches Node's encoder for all 256 byte values", () => {
    expect(encodeBase64(ALL_BYTES)).toBe(Buffer.from(ALL_BYTES).toString("base64"));
  });

  it("encodes a view at its own offset", () => {
    expect(encodeBase64(ALL_BYTES.subarray(1, 4))).toBe(Buffer.from([1, 2, 3]).toString("base64"));
  });
});

describe("base64DecodedLength", () => {
  it.each([
    ["", 0],
    ["Zg==", 1],
    ["Zm8=", 2],
    ["Zm9v", 3],
    ["Zm9vYg==", 4],
  ])("gives the raw length of %j from the length and the padding", (b64, n) => {
    expect(base64DecodedLength(b64)).toBe(n);
  });

  it.each(["Z", "Zm9", "Zm9vY", "=Zm9", "Z===", "Zg=a"])("returns null for the malformed %j", (b64) => {
    expect(base64DecodedLength(b64)).toBeNull();
  });
});

describe("decodeBase64", () => {
  it("round-trips all 256 byte values at every length from 0 to 9", () => {
    for (let n = 0; n <= 9; n++) {
      const bytes = ALL_BYTES.subarray(256 - n);
      expect(decodeBase64(encodeBase64(bytes))).toEqual(new Uint8Array(bytes));
    }
    expect(decodeBase64(encodeBase64(ALL_BYTES))).toEqual(ALL_BYTES);
  });

  it.each(["Zm9", "Zm9v!A==", "Zm 9v", "Zm9-", "Zg=a", "Z==="])("returns null for the malformed %j", (b64) => {
    expect(decodeBase64(b64)).toBeNull();
  });

  it("decodes into a buffer at an offset and returns the bytes written", () => {
    const out = new Uint8Array(6);
    expect(decodeBase64Into("Zm9v", out, 2)).toBe(3);
    expect([...out]).toEqual([0, 0, 0x66, 0x6f, 0x6f, 0]);
  });

  it("refuses to decode past the end of the buffer", () => {
    expect(decodeBase64Into("Zm9v", new Uint8Array(2), 0)).toBeNull();
  });
});
