// tests/helpers/noSecretInLogs.ts
import { afterEach, beforeEach, expect, vi } from "vitest";

const METHODS = ["log", "info", "warn", "error", "debug"] as const;

// Spies on every console method in each test, then fails the test if any call
// contains the secret. Returns the spies so a test can also check what was logged.
export function guardLogsAgainst(secret: string): Record<(typeof METHODS)[number], ReturnType<typeof vi.spyOn>> {
  const spies = {} as Record<(typeof METHODS)[number], ReturnType<typeof vi.spyOn>>;
  beforeEach(() => {
    for (const m of METHODS) spies[m] = vi.spyOn(console, m).mockImplementation(() => undefined);
  });
  afterEach(() => {
    for (const m of METHODS) {
      for (const args of spies[m].mock.calls) {
        expect(args.map((a: unknown) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")).not.toContain(secret);
      }
      spies[m].mockRestore();
    }
  });
  return spies;
}
