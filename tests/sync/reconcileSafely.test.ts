// tests/sync/reconcileSafely.test.ts
import { describe, it, expect } from "vitest";
import { reconcileSafely } from "../../src/sync/reconcileSafely";

describe("reconcileSafely", () => {
  it("returns true when the reconciler succeeds", async () => {
    const errors: unknown[] = [];
    const ok = await reconcileSafely({ run: async () => {} }, (e) => errors.push(e));
    expect(ok).toBe(true);
    expect(errors).toEqual([]);
  });

  it("reports a thrown error and resolves instead of rejecting", async () => {
    const boom = new Error("boom");
    const errors: unknown[] = [];
    const ok = await reconcileSafely(
      { run: async () => { throw boom; } },
      (e) => errors.push(e)
    );
    expect(ok).toBe(false);
    expect(errors).toEqual([boom]);
  });
});
