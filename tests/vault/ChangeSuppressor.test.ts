// tests/vault/ChangeSuppressor.test.ts
import { describe, it, expect } from "vitest";
import { ChangeSuppressor } from "../../src/vault/ChangeSuppressor";

describe("ChangeSuppressor", () => {
  it("consume returns false when nothing suppressed", () => {
    const s = new ChangeSuppressor();
    expect(s.consume("a.md")).toBe(false);
  });

  it("consume returns true once per suppress, then false", () => {
    const s = new ChangeSuppressor();
    s.suppress("a.md");
    expect(s.consume("a.md")).toBe(true);
    expect(s.consume("a.md")).toBe(false);
  });

  it("counts stacked suppressions", () => {
    const s = new ChangeSuppressor();
    s.suppress("a.md");
    s.suppress("a.md");
    expect(s.consume("a.md")).toBe(true);
    expect(s.consume("a.md")).toBe(true);
    expect(s.consume("a.md")).toBe(false);
  });

  it("tracks paths independently", () => {
    const s = new ChangeSuppressor();
    s.suppress("a.md");
    expect(s.consume("b.md")).toBe(false);
    expect(s.consume("a.md")).toBe(true);
  });
});
