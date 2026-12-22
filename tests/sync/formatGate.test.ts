// tests/sync/formatGate.test.ts
import { describe, it, expect } from "vitest";
import { SUPPORTED_FORMAT, GATE_MESSAGE, evaluateGate } from "../../src/sync/formatGate";

const meta = (over: object = {}) => ({
  _id: "m:vault",
  type: "meta",
  format: 1,
  encrypted: false,
  encryption: null,
  ...over,
});

describe("formatGate", () => {
  it("supports format 2", () => {
    expect(SUPPORTED_FORMAT).toBe(2);
  });

  it("allows format 2", () => {
    expect(evaluateGate(meta({ format: 2 }))).toEqual({ ok: true, format: 2 });
  });

  it("treats a missing meta doc as format 1 and allows sync", () => {
    expect(evaluateGate(null)).toEqual({ ok: true, format: 1 });
  });

  it("allows a known format that is not encrypted", () => {
    expect(evaluateGate(meta())).toEqual({ ok: true, format: 1 });
  });

  it("stops on a format above the supported format", () => {
    expect(evaluateGate(meta({ format: SUPPORTED_FORMAT + 1 }))).toEqual({ ok: false, message: GATE_MESSAGE });
  });

  it("stops on an encrypted vault", () => {
    expect(evaluateGate(meta({ encrypted: true }))).toEqual({ ok: false, message: GATE_MESSAGE });
  });

  it.each([{ format: "1" }, { format: 0 }, { format: 1.5 }, { format: undefined }, { encrypted: "no" }])(
    "stops on a malformed meta doc %j",
    (over) => {
      expect(evaluateGate(meta(over)).ok).toBe(false);
    }
  );

  it("uses the required message", () => {
    expect(GATE_MESSAGE).toBe("This vault uses a newer sync format. Update the VadeVault plugin.");
  });
});
