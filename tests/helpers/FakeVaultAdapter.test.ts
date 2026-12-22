// tests/helpers/FakeVaultAdapter.test.ts
import { describe, it, expect } from "vitest";
import { FakeVaultAdapter } from "./FakeVaultAdapter";

describe("FakeVaultAdapter", () => {
  it("write then read round-trips", async () => {
    const a = new FakeVaultAdapter();
    await a.write("a.md", "hello");
    expect(await a.read("a.md")).toBe("hello");
    expect(await a.exists("a.md")).toBe(true);
  });

  it("stat reports size and mtime", async () => {
    const a = new FakeVaultAdapter();
    a.now = 500;
    await a.write("a.md", "hello");
    const s = await a.stat("a.md");
    expect(s.size).toBe(5);
    expect(s.mtime).toBe(500);
  });

  it("delete removes the file", async () => {
    const a = new FakeVaultAdapter();
    await a.write("a.md", "hi");
    await a.delete("a.md");
    expect(await a.exists("a.md")).toBe(false);
  });

  it("listFiles returns every path, notes and binaries", async () => {
    const a = new FakeVaultAdapter();
    await a.write("a.md", "1");
    await a.writeBinary("img/p.png", Uint8Array.from([2]).buffer);
    expect(await a.listFiles()).toEqual(["a.md", "img/p.png"]);
  });

  it("writeBinary then readBinary round-trips bytes, and stat counts bytes", async () => {
    const a = new FakeVaultAdapter();
    const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
    await a.writeBinary("p.bin", bytes.buffer);
    bytes[0] = 99; // the fake keeps its own copy
    expect(new Uint8Array(await a.readBinary("p.bin"))).toEqual(Uint8Array.from({ length: 256 }, (_, i) => i));
    expect((await a.stat("p.bin")).size).toBe(256);
  });

  it("readBinary of a text file gives its UTF-8 bytes", async () => {
    const a = new FakeVaultAdapter();
    await a.write("a.md", "é");
    expect(new Uint8Array(await a.readBinary("a.md"))).toEqual(Uint8Array.from([0xc3, 0xa9]));
    expect((await a.stat("a.md")).size).toBe(2);
  });
});
