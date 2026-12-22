// tests/ui/StatusBar.test.ts
import { describe, it, expect } from "vitest";
import { statusText, StatusBar } from "../../src/ui/StatusBar";

describe("statusText", () => {
  it("maps statuses to labels", () => {
    expect(statusText("active")).toContain("Syncing");
    expect(statusText("paused")).toContain("Synced");
    expect(statusText("error")).toContain("Error");
    expect(statusText("fatal")).toContain("Stopped");
    expect(statusText("idle")).toContain("Idle");
    expect(statusText("connecting")).toContain("Connecting");
  });
});

function makeBar() {
  const state = { text: "", tip: "", notices: [] as string[] };
  const bar = new StatusBar(
    { setText: (t) => (state.text = t), setTooltip: (t) => (state.tip = t) },
    (m) => state.notices.push(m)
  );
  return { bar, state };
}

describe("StatusBar", () => {
  it("update writes text to the element", () => {
    const { bar, state } = makeBar();
    bar.update("active");
    expect(state.text).toContain("Syncing");
  });

  it("shows the detail in the tooltip", () => {
    const { bar, state } = makeBar();
    bar.update("error", "Server error (HTTP 502).");
    expect(state.tip).toBe("Server error (HTTP 502).");
  });

  it("shows the detail of a connecting status in the tooltip, with no notice", () => {
    const { bar, state } = makeBar();
    bar.update("connecting", "Another device is upgrading the vault.");
    expect(state.tip).toBe("Another device is upgrading the vault.");
    expect(state.notices).toEqual([]);
  });

  it("clears the tooltip when the error ends", () => {
    const { bar, state } = makeBar();
    bar.update("error", "boom");
    bar.update("paused");
    expect(state.tip).toBe("");
  });

  it("raises one notice for each new error detail", () => {
    const { bar, state } = makeBar();
    bar.update("error", "a");
    bar.update("error", "a");
    bar.update("fatal", "b");
    expect(state.notices).toEqual(["a", "b"]);
  });

  it("raises the notice again after a recovery", () => {
    const { bar, state } = makeBar();
    bar.update("error", "a");
    bar.update("paused");
    bar.update("error", "a");
    expect(state.notices).toEqual(["a", "a"]);
  });

  it("shows the count of files that wait for chunks, and keeps it across status changes", () => {
    const { bar, state } = makeBar();
    bar.update("paused");
    bar.setPending(2);
    expect(state.text).toBe("✓ VadeVault: Synced · 2 waiting");
    bar.update("active");
    expect(state.text).toBe("⟳ VadeVault: Syncing · 2 waiting");
    bar.setPending(0);
    expect(state.text).toBe("⟳ VadeVault: Syncing");
  });

  it("does not raise the error notice again on a pending change", () => {
    const { bar, state } = makeBar();
    bar.update("error", "a");
    bar.setPending(1);
    expect(state.notices).toEqual(["a"]);
    expect(state.tip).toBe("a");
  });

  it("does not clear the error on a connecting status", () => {
    const { bar, state } = makeBar();
    bar.update("error", "a");
    bar.update("connecting");
    bar.update("error", "a");
    expect(state.notices).toEqual(["a"]);
  });
});
