// tests/ui/StatusBar.test.ts
import { describe, it, expect } from "vitest";
import { statusText, StatusBar } from "../../src/ui/StatusBar";

describe("statusText", () => {
  it("maps statuses to labels", () => {
    expect(statusText("active")).toContain("Syncing");
    expect(statusText("paused")).toContain("Synced");
    expect(statusText("error")).toContain("Error");
    expect(statusText("idle")).toContain("Idle");
    expect(statusText("connecting")).toContain("Connecting");
  });
});

describe("StatusBar", () => {
  it("update writes text to the element", () => {
    let text = "";
    const bar = new StatusBar({ setText: (t) => (text = t) });
    bar.update("active");
    expect(text).toContain("Syncing");
  });
});
