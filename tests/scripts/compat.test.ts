import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { compatLine } from "../../scripts/compat.mjs";

describe("committed compat.json", () => {
  it("gives a valid line for the manifest version", () => {
    const read = (f: string) => JSON.parse(readFileSync(f, "utf8"));
    const { version } = read("manifest.json");
    const { serverMin, serverPair } = read("compat.json");
    expect(compatLine(version, serverMin, serverPair)).toMatch(/^\*\*Compatible with:\*\* VadeVault server \d+\.\d+\.\d+ or later\./);
  });
});

describe("compatLine", () => {
  it("prints the compatibility line", () => {
    expect(compatLine("0.2.0", "0.2.0", "0.3.0")).toBe(
      "**Compatible with:** VadeVault server 0.2.0 or later. Pair: plugin 0.2.0 with server 0.3.0.",
    );
  });

  it("uses the plugin version it is given", () => {
    expect(compatLine("1.4.2", "0.2.0", "0.2.0")).toContain("Pair: plugin 1.4.2 with server 0.2.0.");
  });

  it("rejects a missing server minimum", () => {
    expect(() => compatLine("0.2.0", "", "0.3.0")).toThrow("serverMin is missing");
  });

  it("rejects a missing server pair", () => {
    expect(() => compatLine("0.2.0", "0.2.0", undefined as unknown as string)).toThrow(
      "serverPair is missing",
    );
  });

  it("rejects a missing plugin version", () => {
    expect(() => compatLine("", "0.2.0", "0.3.0")).toThrow("plugin version is missing");
  });

  it.each(["v0.2.0", "0.2", "latest", "0.2.0-rc1"])("rejects %j as a server version", (bad) => {
    expect(() => compatLine("0.2.0", bad, "0.3.0")).toThrow(/serverMin must be a plain X\.Y\.Z/);
    expect(() => compatLine("0.2.0", "0.2.0", bad)).toThrow(/serverPair must be a plain X\.Y\.Z/);
  });
});
