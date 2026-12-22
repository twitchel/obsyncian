// src/model/base64.ts
// Standard base64 (RFC 4648, with padding). Pure — no Node Buffer and no
// Obsidian import, so the same code runs on mobile and under vitest.

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const ENCODE = Uint8Array.from(ALPHABET, (c) => c.charCodeAt(0));
// Char code to 6-bit value; 255 for a char outside the alphabet.
const DECODE = new Uint8Array(128).fill(255);
for (let i = 0; i < ALPHABET.length; i++) DECODE[ALPHABET.charCodeAt(i)] = i;

const ascii = new TextDecoder();

export function encodeBase64(bytes: Uint8Array): string {
  const out = new Uint8Array(Math.ceil(bytes.length / 3) * 4);
  let o = 0;
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out[o++] = ENCODE[n >> 18];
    out[o++] = ENCODE[(n >> 12) & 63];
    out[o++] = ENCODE[(n >> 6) & 63];
    out[o++] = ENCODE[n & 63];
  }
  const rest = bytes.length - i;
  if (rest > 0) {
    const n = (bytes[i] << 16) | (rest === 2 ? bytes[i + 1] << 8 : 0);
    out[o] = ENCODE[n >> 18];
    out[o + 1] = ENCODE[(n >> 12) & 63];
    out[o + 2] = rest === 2 ? ENCODE[(n >> 6) & 63] : 61; // "="
    out[o + 3] = 61;
  }
  // The output is ASCII, so a UTF-8 decode copies it as is.
  return ascii.decode(out);
}

// The raw byte count of b64, from its length and padding only, without a
// decode. Null when the length or the padding is malformed.
export function base64DecodedLength(b64: string): number | null {
  if (b64.length % 4 !== 0) return null;
  let pad = 0;
  if (b64.endsWith("==")) pad = 2;
  else if (b64.endsWith("=")) pad = 1;
  // "=" is valid only as the last one or two chars.
  const firstPad = b64.indexOf("=");
  if (firstPad !== -1 && firstPad !== b64.length - pad) return null;
  return (b64.length / 4) * 3 - pad;
}

// Decodes b64 into out at offset. Returns the bytes written, or null when b64
// is malformed or does not fit.
export function decodeBase64Into(b64: string, out: Uint8Array, offset: number): number | null {
  const n = base64DecodedLength(b64);
  if (n === null || offset + n > out.length) return null;
  let o = offset;
  for (let i = 0; i < b64.length; i += 4) {
    let v = 0;
    for (let j = 0; j < 4; j++) {
      const c = b64.charCodeAt(i + j);
      // A padding char is a zero value; base64DecodedLength checked its place.
      const d = c === 61 ? 0 : c < 128 ? DECODE[c] : 255;
      if (d === 255) return null;
      v = (v << 6) | d;
    }
    const end = offset + n;
    out[o++] = v >> 16;
    if (o < end) out[o++] = (v >> 8) & 255;
    if (o < end) out[o++] = v & 255;
  }
  return n;
}

// Null when b64 is malformed.
export function decodeBase64(b64: string): Uint8Array | null {
  const n = base64DecodedLength(b64);
  if (n === null) return null;
  const out = new Uint8Array(n);
  return decodeBase64Into(b64, out, 0) === null ? null : out;
}
