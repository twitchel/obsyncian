// tests/vault/pathSafety.test.ts
import { describe, it, expect } from "vitest";
import { fileDocPath, normalizeVaultPath } from "../../src/vault/pathSafety";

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

  // Dot-folders are hidden in Obsidian's UI at any depth, so a nested one is a
  // place to drop files the user cannot see. Replicated paths are untrusted.
  it("rejects dot-folders at any depth, not just the vault root", () => {
    expect(normalizeVaultPath("Notes/.hidden/x.md")).toBeNull();
    expect(normalizeVaultPath("a/b/.git/config.md")).toBeNull();
  });

  it("accepts a dot inside a segment name", () => {
    expect(normalizeVaultPath("Notes/v1.2 plan.md")).toBe("Notes/v1.2 plan.md");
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

// The path rule: the decoded id must equal the canonical path, and doc.path
// must equal it too.
describe("fileDocPath", () => {
  it("returns the path when the decoded id, the canonical path and doc.path agree", () => {
    expect(fileDocPath({ _id: "f:a.md", path: "a.md" })).toBe("a.md");
    expect(fileDocPath({ _id: "f:_templates/daily.md", path: "_templates/daily.md" })).toBe(
      "_templates/daily.md"
    );
    expect(fileDocPath({ _id: "f:My Notes/Grüße.md", path: "My Notes/Grüße.md" })).toBe(
      "My Notes/Grüße.md"
    );
  });

  it("returns null for an id without the f: prefix", () => {
    expect(fileDocPath({ _id: "a.md", path: "a.md" })).toBeNull();
    expect(fileDocPath({ _id: "x:a.md", path: "a.md" })).toBeNull();
  });

  it("returns null when the decoded id is not canonical", () => {
    expect(fileDocPath({ _id: "f:./a.md", path: "./a.md" })).toBeNull();
    expect(fileDocPath({ _id: "f:../evil.md", path: "../evil.md" })).toBeNull();
    expect(fileDocPath({ _id: "f:.obsidian/app.md", path: ".obsidian/app.md" })).toBeNull();
  });

  it("returns null when doc.path differs from the decoded id", () => {
    expect(fileDocPath({ _id: "f:decoy.md", path: "Journal/2026.md" })).toBeNull();
    expect(fileDocPath({ _id: "f:a.md", path: "f:a.md" })).toBeNull();
    expect(fileDocPath({ _id: "f:a.md", path: "./a.md" })).toBeNull();
  });

  it("returns null for an id or path that is not a string", () => {
    expect(fileDocPath({ _id: 1, path: "a.md" })).toBeNull();
    expect(fileDocPath({ _id: "f:a.md", path: 123 })).toBeNull();
  });
});
