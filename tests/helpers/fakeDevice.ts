// tests/helpers/fakeDevice.ts
import { LocalDatabase } from "../../src/db/LocalDatabase";
import { ChangeSuppressor } from "../../src/vault/ChangeSuppressor";
import { VaultWatcher } from "../../src/vault/VaultWatcher";
import { VaultWriter } from "../../src/vault/VaultWriter";
import { BinaryResolver } from "../../src/conflict/BinaryResolver";
import { ConflictResolver } from "../../src/conflict/ConflictResolver";
import { FakeVaultAdapter } from "./FakeVaultAdapter";

// A fake vault that fires a vault event after each change, as Obsidian does.
export class EventedVault extends FakeVaultAdapter {
  onWrite: (path: string) => void = () => undefined;
  onDelete: (path: string) => void = () => undefined;

  override async write(path: string, content: string): Promise<void> {
    await super.write(path, content);
    this.onWrite(path);
  }

  override async writeBinary(path: string, data: ArrayBuffer): Promise<void> {
    await super.writeBinary(path, data);
    this.onWrite(path);
  }

  override async delete(path: string): Promise<void> {
    await super.delete(path);
    this.onDelete(path);
  }
}

// One device: vault <-> LocalDatabase, the writer on the feed, and the conflict
// resolvers. errors collects every background failure.
export function fakeDevice(pouch: PouchDB.Database, vault: EventedVault = new EventedVault()) {
  const db = new LocalDatabase(pouch);
  const suppressor = new ChangeSuppressor();
  const errors: unknown[] = [];
  const watcher = new VaultWatcher(db, vault, suppressor);
  const writer = new VaultWriter(vault, suppressor, db);
  const binaries = new BinaryResolver(db, vault);
  const resolver = new ConflictResolver(db, binaries, (e) => errors.push(e));
  const track = (p: Promise<void>) => void p.catch((e) => errors.push(e));
  vault.onWrite = (path) => track(watcher.onCreateOrModify(path));
  vault.onDelete = (path) => track(watcher.onDelete(path, "file"));
  let unsubscribe: (() => void) | null = null;

  return {
    pouch,
    db,
    vault,
    writer,
    resolver,
    errors,
    async start(): Promise<void> {
      unsubscribe = db.onChange(
        (doc) => track(writer.apply(doc)),
        (id) => track(writer.chunkArrived(id))
      );
      await resolver.start();
    },
    stop(): void {
      unsubscribe?.();
      resolver.stop();
    },
  };
}
