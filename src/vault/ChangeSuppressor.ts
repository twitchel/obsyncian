// src/vault/ChangeSuppressor.ts
export class ChangeSuppressor {
  private suppressed = new Map<string, number>();

  suppress(path: string): void {
    this.suppressed.set(path, (this.suppressed.get(path) ?? 0) + 1);
  }

  consume(path: string): boolean {
    const n = this.suppressed.get(path) ?? 0;
    if (n <= 0) return false;
    if (n === 1) this.suppressed.delete(path);
    else this.suppressed.set(path, n - 1);
    return true;
  }
}
