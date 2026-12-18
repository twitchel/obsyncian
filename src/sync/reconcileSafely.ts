// src/sync/reconcileSafely.ts
// Runs startup reconciliation without letting a throw escape, so the caller
// still starts live sync. Returns false when reconciliation failed.
export async function reconcileSafely(
  reconciler: { run(): Promise<void> },
  onError: (e: unknown) => void
): Promise<boolean> {
  try {
    await reconciler.run();
    return true;
  } catch (e) {
    onError(e);
    return false;
  }
}
