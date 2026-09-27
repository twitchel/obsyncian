// tests/vault/pathSafety.test.ts
import { describe, it, expect } from "vitest";
import { normalizeVaultPath } from "../../src/vault/pathSafety";

describe("normalizeVaultPath", () => {
  it("accepts ordinary vault-relative note paths", () => {
    expect(normalizeVaultPath("a.md")).toBe("a.md");
    expect(normalizeVaultPath("Notes/sub/b.md")).toBe("Notes/sub/b.md");
  });

  it("trims redundant slashes but keeps the path rooted in the vault", () => {
    expect(normalizeVaultPath("Notes//b.md")).toBe("Notes/b.md");
    expect(normalizeVaultPath("./a.md")).toBe("a.md");
  });

  it("rejects parent-directory traversal", () => {
    expect(normalizeVaultPath("../evil.md")).toBeNull();
    expect(normalizeVaultPath("Notes/../../evil.md")).toBeNull();
    expect(normalizeVaultPath("a/../../b.md")).toBeNull();
  });

  it("rejects absolute paths and drive/UNC prefixes", () => {
    expect(normalizeVaultPath("/etc/evil.md")).toBeNull();
    expect(normalizeVaultPath("C:/Windows/x.md")).toBeNull();
    expect(normalizeVaultPath("\\\\server\\share\\x.md")).toBeNull();
  });

  it("rejects backslashes and null bytes", () => {
    expect(normalizeVaultPath("a\\b.md")).toBeNull();
    expect(normalizeVaultPath("a\0.md")).toBeNull();
  });

  it("rejects dot-folders in v0.1 (config/trash tampering)", () => {
    expect(normalizeVaultPath(".obsidian/app.md")).toBeNull();
    expect(normalizeVaultPath(".trash/old.md")).toBeNull();
  });

  it("rejects empty or whitespace-only paths", () => {
    expect(normalizeVaultPath("")).toBeNull();
    expect(normalizeVaultPath("   ")).toBeNull();
  });

  // Regression guard: the plan's source carries a literal NUL byte here, which
  // renders as a space in extracted briefs. Rejecting spaces would drop most
  // real Obsidian note names, so pin the accepted behaviour explicitly.
  it("accepts paths containing spaces", () => {
    expect(normalizeVaultPath("My Notes/Meeting notes.md")).toBe(
      "My Notes/Meeting notes.md"
    );
  });
});
