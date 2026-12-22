// src/sync/formatGate.ts

// The newest vault format this client reads and writes.
export const SUPPORTED_FORMAT = 2;

export const META_DOC_ID = "m:vault";

export const GATE_MESSAGE = "This vault uses a newer sync format. Update the VadeVault plugin.";

export type GateResult = { ok: true; format: number } | { ok: false; message: string };

const STOP: GateResult = { ok: false, message: GATE_MESSAGE };

// Decides from the `m:vault` doc, or null when the remote has none (format 1).
// A malformed doc stops sync: this client cannot tell what format it holds.
export function evaluateGate(meta: unknown): GateResult {
  if (meta === null) return { ok: true, format: 1 };
  const { format, encrypted } = (meta ?? {}) as { format?: unknown; encrypted?: unknown };
  if (typeof format !== "number" || !Number.isInteger(format) || format < 1) return STOP;
  if (typeof encrypted !== "boolean") return STOP;
  if (encrypted || format > SUPPORTED_FORMAT) return STOP;
  return { ok: true, format };
}
