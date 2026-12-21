import { describe, it, expect, vi } from "vitest";
import { saveSetup, SetupTarget } from "../../src/setup/saveSetup";
import { DEFAULT_SETTINGS } from "../../src/settings";
import { guardLogsAgainst } from "../helpers/noSecretInLogs";

const TOKEN = "vvt_cred1_secretvalue";
const LOC = "https://vadevault.example.com/v/ovault1";

function target(stored: boolean): SetupTarget & { saved: string[] } {
  const t = {
    settings: { ...DEFAULT_SETTINGS },
    saved: [] as string[],
    setAccessToken: vi.fn(async (token: string) => {
      if (stored) t.settings.accessToken = token;
      return stored;
    }),
    saveSettings: vi.fn(async () => {
      t.saved.push(JSON.stringify(t.settings));
    }),
  };
  return t;
}

guardLogsAgainst(TOKEN);

describe("saveSetup", () => {
  it("stores the token through setAccessToken, then saves the location", async () => {
    const t = target(true);
    const r = await saveSetup(t, LOC, TOKEN);
    expect(r).toEqual({ ok: true });
    expect(t.setAccessToken).toHaveBeenCalledWith(TOKEN);
    expect(t.settings.vaultLocation).toBe(LOC);
    expect(t.saveSettings).toHaveBeenCalled();
  });

  it("saves nothing and does not report setup as saved when the token store fails", async () => {
    const t = target(false);
    const r = await saveSetup(t, LOC, TOKEN);
    expect(r.ok).toBe(false);
    expect(t.settings.vaultLocation).toBe("");
    expect(t.saveSettings).not.toHaveBeenCalled();
    if (!r.ok) {
      expect(r.message).not.toContain(TOKEN);
      expect(r.message).not.toMatch(/setup saved/i);
      expect(r.message).toMatch(/not saved/i);
    }
  });
});
