import { describe, expect, it } from "vitest";
import { bumpFiles, nextVersion, checkInStep } from "../../scripts/bump.mjs";

const files = (): { manifest: any; pkg: any; versions: Record<string, string> } => ({
  manifest: { id: "x", version: "0.1.0", minAppVersion: "1.4.0" },
  pkg: { name: "x", version: "0.1.0" },
  versions: { "0.1.0": "1.4.0" },
});

describe("nextVersion", () => {
  it.each([
    ["0.1.0", "patch", "0.1.1"],
    ["0.1.9", "minor", "0.2.0"],
    ["0.9.9", "major", "1.0.0"],
    ["0.1.0", "1.2.3", "1.2.3"],
  ])("%s + %s = %s", (cur, arg, want) => {
    expect(nextVersion(cur, arg)).toBe(want);
  });

  it.each(["v1.2.3", "1.2", "1.2.3-beta", "", "latest"])("rejects %j", (arg) => {
    expect(() => nextVersion("0.1.0", arg)).toThrow();
  });
});

describe("bumpFiles", () => {
  it("sets all three files and records minAppVersion", () => {
    const out = bumpFiles(files(), "0.2.0");
    expect(out.manifest.version).toBe("0.2.0");
    expect(out.pkg.version).toBe("0.2.0");
    expect(out.versions).toEqual({ "0.1.0": "1.4.0", "0.2.0": "1.4.0" });
  });

  it("does not mutate its input", () => {
    const f = files();
    bumpFiles(f, "0.2.0");
    expect(f.manifest.version).toBe("0.1.0");
  });

  it("refuses a version that is not newer", () => {
    expect(() => bumpFiles(files(), "0.1.0")).toThrow();
    expect(() => bumpFiles(files(), "0.0.9")).toThrow();
  });
});

describe("checkInStep", () => {
  it("passes when the tag matches all files", () => {
    const f = files();
    expect(() => checkInStep(f, "0.1.0")).not.toThrow();
  });

  it("fails when a file differs from the tag", () => {
    const f = files();
    f.pkg.version = "0.0.9";
    expect(() => checkInStep(f, "0.1.0")).toThrow(/package\.json/);
    expect(() => checkInStep(files(), "0.2.0")).toThrow(/manifest\.json/);
  });

  it("fails when versions.json lacks the tag", () => {
    const f = files();
    f.versions = {};
    expect(() => checkInStep(f, "0.1.0")).toThrow(/versions\.json/);
  });
});
