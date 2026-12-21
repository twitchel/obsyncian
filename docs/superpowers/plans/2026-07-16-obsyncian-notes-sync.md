# Obsyncian Notes-Only Sync (v0.1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
>
> **Test-Driven Development is mandatory for every stage.** Each task follows the
> red→green→commit cycle: write the failing test first, run it and confirm it fails
> for the expected reason, write the minimal code to make it pass, run it and
> confirm it passes, then commit. Do not write implementation code before its test
> exists, and do not weaken a test to make code pass. The one exception is the thin
> Obsidian-only glue explicitly marked "manual-tested" (e.g. `ObsidianVaultAdapter`,
> `SettingsTab`, `main.ts` wiring), which is verified by the manual E2E in Task 13
> because it cannot run in the Node test environment.

**Goal:** Ship an Obsidian plugin that live-syncs markdown notes between devices via CouchDB replication, testable on local environments with two vaults against a local docker CouchDB.

**Architecture:** Embed PouchDB in the plugin as a local mirror of the vault. Each note is one PouchDB document holding its whole content (no chunking yet). PouchDB's `sync({live, retry})` handles bidirectional replication to a remote CouchDB. A vault↔DB bridge (watcher + writer) with loop suppression keeps the vault and DB in agreement. All sync logic lives in pure, injectable modules unit-tested with PouchDB's in-memory adapter; Obsidian-specific glue is thin and manually tested.

**Tech Stack:** TypeScript, esbuild, Obsidian API, PouchDB (pouchdb-core + adapters idb/http/memory + pouchdb-replication), vitest, Docker (CouchDB for dev/test).

## Global Constraints

- Plugin id: `obsyncian`; display name: `Obsyncian`; version `0.1.0`; `minAppVersion` `1.4.0`.
- **v0.1 is notes-only:** only `.md` files sync. No binaries, no chunking, no encryption, no manual conflict UI. Conflicts resolve last-write-wins by mtime (PouchDB default deterministic winner is acceptable for v0.1).
- In production the plugin talks **only to the `obsyncian-server` gateway**, never to CouchDB directly. Settings are server-oriented: **Server URL** (obsyncian-server base), **Vault ID** (opaque id), **Sync username/password** (issued credential). The remote replication URL is `<serverUrl>/db/<vaultId>`. The UI offers no raw-CouchDB option.
- The remote PouchDB routes HTTP through Obsidian's `requestUrl()` (PouchDB `fetch` option) to bypass CORS, and is opened with `skip_setup: true` (the sync credential cannot create databases).
- **CouchDB boundary:** no code under `src/` opens a direct CouchDB connection. Direct CouchDB access exists only in the integration test suite under `tests/integration/`, via a `createHttpPouch` helper, injected into the real `Replicator`/`LocalDatabase`. Production owns the sync backend via `obsyncian-server`; `docker-compose.yml` here exists only for that integration suite.
- Core sync modules MUST NOT import from `obsidian` so they remain unit-testable in Node. Obsidian access goes through the `VaultAdapter` interface. The only `obsidian` import in a data-path module is the `requestUrl` fetch used by `createRemotePouch` (production wiring, manually/integration verified, not unit-tested).
- PouchDB instances are injected into `LocalDatabase` and `Replicator` (dependency injection) so unit tests use the memory adapter, integration tests use a direct http adapter, and production uses idb (local) + a gateway http handle (remote).
- Test runner: vitest, node environment. Every core module ships with tests.
- **TDD every stage:** follow red→green→commit for each task — failing test first,
  confirm it fails, minimal implementation, confirm it passes, commit. The only
  exception is glue marked "manual-tested" (Obsidian-coupled code verified in the
  Task 13 manual E2E).
- Node 18+ assumed (for global `fetch` / `crypto`).
- **Security — replicated docs are untrusted:** every document pulled from the
  remote (including its `path`/`_id`) is attacker-influenceable. The DB→vault write
  path MUST validate paths through the pure `normalizeVaultPath()` guard (Task 8)
  before touching the filesystem, rejecting absolute paths, `.`/`..` segments,
  backslashes, null bytes, and (for v0.1) dot-folders. A path with no `..` segment
  that is not absolute cannot escape the vault root — this guard is the primary
  gate; Obsidian's API normalization is only a backstop. Rejected docs are
  dropped-and-logged, never written.
- **Security — credentials at rest:** the sync username/password are stored
  unencrypted in `data.json` (in-vault). This is accepted for v0.1 and mitigated by
  documentation (settings warning + README) and the credential being per-vault and
  revocable/rotatable server-side. Do NOT log the credential or the full endpoint;
  scrub error strings before surfacing them.
- **`make` is the task/CI interface.** All repeatable actions — lint, type-check,
  unit tests, integration tests, build, security scan — are exposed as `make`
  targets (defined in Task 1). CI invokes **only** `make` targets, and validation
  during development uses them too: after each task run the relevant target
  (`make check` = lint + typecheck + test + build) rather than raw `npx`/`npm`
  commands. Running bare `make` (or `make help`) lists the available targets. The
  fine-grained red→green TDD loop still runs a single test file with
  `npx vitest run <file>`; the broader "am I still green" gate is `make`.

---

### Task 1: Project scaffold & tooling

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`
- Create: `manifest.json`
- Create: `versions.json`
- Create: `esbuild.config.mjs`
- Create: `vitest.config.ts`
- Create: `docker-compose.yml`
- Create: `Makefile`
- Create: `eslint.config.mjs`
- Create: `.trivyignore`
- Create: `src/main.ts` (placeholder plugin)
- Create: `tests/smoke.test.ts`
- Modify: `.gitignore` (already exists; confirm entries)

**Interfaces:**
- Produces: a buildable, testable project fronted by a `Makefile` whose targets are
  the task/CI interface — `make install|lint|typecheck|test|test-integration|build|security|check|ci`, with bare `make`/`make help` listing them. The underlying tools stay in `package.json` scripts; `make` wraps them so CI and local validation share one entry point.

- [ ] **Step 1: Create `package.json`**

```json
{
  "name": "obsyncian",
  "version": "0.1.0",
  "description": "Self-hosted Obsidian vault sync via CouchDB live replication.",
  "main": "main.js",
  "scripts": {
    "dev": "node esbuild.config.mjs",
    "build": "tsc -noEmit -skipLibCheck && node esbuild.config.mjs production",
    "lint": "eslint src tests",
    "typecheck": "tsc -noEmit -skipLibCheck",
    "test": "vitest run",
    "test:watch": "vitest",
    "test:integration": "vitest run --config vitest.integration.config.ts"
  },
  "keywords": ["obsidian", "sync", "couchdb", "pouchdb"],
  "author": "Daniel Jones",
  "license": "MIT",
  "devDependencies": {
    "@eslint/js": "^9.9.0",
    "@types/node": "^20.11.0",
    "@types/pouchdb-core": "^7.0.15",
    "builtin-modules": "^3.3.0",
    "esbuild": "^0.21.5",
    "eslint": "^9.9.0",
    "obsidian": "^1.5.7",
    "pouchdb-adapter-memory": "^9.0.0",
    "tslib": "^2.6.2",
    "typescript": "^5.4.5",
    "typescript-eslint": "^8.0.0",
    "vitest": "^2.0.0"
  },
  "dependencies": {
    "pouchdb-adapter-http": "^9.0.0",
    "pouchdb-adapter-idb": "^9.0.0",
    "pouchdb-core": "^9.0.0",
    "pouchdb-replication": "^9.0.0"
  }
}
```

- [ ] **Step 2: Create `tsconfig.json`**

```json
{
  "compilerOptions": {
    "baseUrl": ".",
    "module": "ESNext",
    "target": "ES2018",
    "moduleResolution": "node",
    "allowJs": true,
    "noImplicitAny": true,
    "strictNullChecks": true,
    "strict": true,
    "esModuleInterop": true,
    "isolatedModules": true,
    "importHelpers": true,
    "lib": ["ES2018", "DOM", "DOM.Iterable"],
    "skipLibCheck": true
  },
  "include": ["src/**/*.ts", "tests/**/*.ts"]
}
```

- [ ] **Step 3: Create `manifest.json`**

```json
{
  "id": "obsyncian",
  "name": "Obsyncian",
  "version": "0.1.0",
  "minAppVersion": "1.4.0",
  "description": "Self-hosted vault sync via CouchDB live replication (notes-only, v0.1).",
  "author": "Daniel Jones",
  "isDesktopOnly": false
}
```

- [ ] **Step 4: Create `versions.json`**

```json
{
  "0.1.0": "1.4.0"
}
```

- [ ] **Step 5: Create `esbuild.config.mjs`**

```js
import esbuild from "esbuild";
import process from "process";
import builtins from "builtin-modules";

const production = process.argv[2] === "production";

const context = await esbuild.context({
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: ["obsidian", "electron", ...builtins],
  format: "cjs",
  target: "es2018",
  logLevel: "info",
  sourcemap: production ? false : "inline",
  treeShaking: true,
  outfile: "main.js",
  platform: "browser",
});

if (production) {
  await context.rebuild();
  process.exit(0);
} else {
  await context.watch();
}
```

- [ ] **Step 6: Create `vitest.config.ts`**

```ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // Integration tests require a running CouchDB and are opt-in via their own
    // config (npm run test:integration). Keep the default run network-free.
    exclude: ["tests/integration/**", "node_modules/**"],
  },
});
```

- [ ] **Step 7: Create `docker-compose.yml` (CouchDB for the integration test suite)**

```yaml
# INTEGRATION TEST SUITE ONLY. Production is owned by the obsyncian-server repo,
# and the plugin talks only to that server's gateway (never CouchDB directly).
# This raw CouchDB exists so the opt-in integration tests can exercise the sync
# engine against a real CouchDB. It is not a manual-testing target.
services:
  couchdb:
    image: couchdb:3.3
    restart: unless-stopped
    environment:
      COUCHDB_USER: admin
      COUCHDB_PASSWORD: password
    ports:
      - "5984:5984"
    volumes:
      - couchdata:/opt/couchdb/data

volumes:
  couchdata:
```

- [ ] **Step 8: Create `Makefile` (the task/CI interface)**

The default goal is `help`, so bare `make` lists the targets. Each target wraps a
`package.json` script (single source of truth) except `security`, which calls the
Trivy CLI. `check` is the fast local/CI gate; `ci` adds the security scan.

```makefile
# Obsyncian task runner. CI invokes ONLY these targets; use them locally too.
.DEFAULT_GOAL := help
.PHONY: help install lint typecheck test test-integration build security check ci

help: ## List available targets
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) \
		| sort \
		| awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-18s\033[0m %s\n", $$1, $$2}'

install: ## Install dependencies (CI-reproducible)
	npm ci

lint: ## Lint src and tests with ESLint
	npm run lint

typecheck: ## Type-check with tsc (no emit)
	npm run typecheck

test: ## Run unit tests (network-free)
	npm test

test-integration: ## Run integration tests (needs docker CouchDB / COUCH_URL)
	npm run test:integration

build: ## Produce the production bundle (main.js)
	npm run build

security: ## Trivy filesystem scan (dependency vulns + secrets)
	trivy fs --scanners vuln,secret --severity CRITICAL,HIGH \
		--ignore-unfixed --exit-code 1 --ignorefile .trivyignore .

check: lint typecheck test build ## Fast local/CI gate (no docker, no external tools)

ci: check security ## Full pipeline gate (mirrors CI)
```

> Makefile recipes must be indented with **tabs**, not spaces.

- [ ] **Step 9: Create `eslint.config.mjs` (flat config)**

```js
// eslint.config.mjs
import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["main.js", "node_modules/", "**/*.d.ts"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      globals: { Buffer: "readonly", console: "readonly", process: "readonly" },
    },
    rules: {
      // Casts against loose PouchDB/Obsidian typings are pragmatic, not bugs.
      "@typescript-eslint/no-explicit-any": "warn",
      "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_" }],
    },
  }
);
```

- [ ] **Step 10: Create `.trivyignore`**

```
# Trivy suppressions: one CVE id (or secret finding id) per line with a reason.
# Keep this list short and reviewed.
#
# The docker-compose.yml CouchDB password ("password") is an integration-test-only
# credential for a service that is never exposed publicly; it is not a real secret.
# Add specific finding ids here if the secret scanner flags it.
```

- [ ] **Step 11: Create placeholder `src/main.ts`**

```ts
import { Plugin } from "obsidian";

export default class ObsyncianPlugin extends Plugin {
  async onload(): Promise<void> {
    console.log("Obsyncian loaded");
  }

  onunload(): void {
    console.log("Obsyncian unloaded");
  }
}
```

- [ ] **Step 12: Create `tests/smoke.test.ts`**

```ts
import { describe, it, expect } from "vitest";

describe("smoke", () => {
  it("runs the test suite", () => {
    expect(1 + 1).toBe(2);
  });
});
```

- [ ] **Step 13: Confirm `.gitignore` contents**

Ensure `.gitignore` contains at least:

```
node_modules/
main.js
*.js.map
data.json
.DS_Store
```

- [ ] **Step 14: Bootstrap deps and verify via `make`**

First install generates `package-lock.json` (needed by `make install`/CI's
`npm ci`); commit it. Then validate through the make interface:
```bash
npm install          # bootstrap: creates package-lock.json
make                 # prints the target list (default help goal)
make check           # lint + typecheck + test + build
```
Expected: `make` prints the available targets; `make check` runs ESLint (no
errors; warnings allowed), type-checks cleanly, passes the smoke test, and
produces `main.js`.

- [ ] **Step 15: Verify docker CouchDB comes up**

Run:
```bash
docker compose up -d
curl -s http://admin:password@localhost:5984/ | grep -q couchdb && echo "COUCHDB OK"
docker compose down
```
Expected: prints `COUCHDB OK`.

- [ ] **Step 16: Commit**

```bash
git add -A
git commit -m "chore: scaffold obsyncian plugin (make, lint, build, test, docker)"
```

---

### Task 2: FileDoc model

**Files:**
- Create: `src/model/FileDoc.ts`
- Test: `tests/model/FileDoc.test.ts`

**Interfaces:**
- Produces:
  - `type FileType = "note"`
  - `interface FileDoc { _id: string; _rev?: string; type: FileType; path: string; content: string; mtime: number; ctime: number; size: number; deleted?: boolean }`
  - `function isNote(path: string): boolean`
  - `function makeNoteDoc(path: string, content: string, stat: { mtime: number; ctime: number }): FileDoc`

- [ ] **Step 1: Write the failing test**

```ts
// tests/model/FileDoc.test.ts
import { describe, it, expect } from "vitest";
import { isNote, makeNoteDoc } from "../../src/model/FileDoc";

describe("isNote", () => {
  it("accepts .md paths (case-insensitive)", () => {
    expect(isNote("Notes/a.md")).toBe(true);
    expect(isNote("A.MD")).toBe(true);
  });
  it("rejects non-md paths", () => {
    expect(isNote("img/a.png")).toBe(false);
    expect(isNote("folder")).toBe(false);
  });
});

describe("makeNoteDoc", () => {
  it("builds a note doc with _id=path and size=content length", () => {
    const doc = makeNoteDoc("a.md", "hello", { mtime: 111, ctime: 100 });
    expect(doc).toEqual({
      _id: "a.md",
      type: "note",
      path: "a.md",
      content: "hello",
      mtime: 111,
      ctime: 100,
      size: 5,
    });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/model/FileDoc.test.ts`
Expected: FAIL — cannot find module `../../src/model/FileDoc`.

- [ ] **Step 3: Write minimal implementation**

```ts
// src/model/FileDoc.ts
export type FileType = "note";

export interface FileDoc {
  _id: string;
  _rev?: string;
  type: FileType;
  path: string;
  content: string;
  mtime: number;
  ctime: number;
  size: number;
  deleted?: boolean;
}

export function isNote(path: string): boolean {
  return path.toLowerCase().endsWith(".md");
}

export function makeNoteDoc(
  path: string,
  content: string,
  stat: { mtime: number; ctime: number }
): FileDoc {
  return {
    _id: path,
    type: "note",
    path,
    content,
    mtime: stat.mtime,
    ctime: stat.ctime,
    size: content.length,
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/model/FileDoc.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/model/FileDoc.ts tests/model/FileDoc.test.ts
git commit -m "feat: add FileDoc model and helpers"
```

---

### Task 3: ChangeSuppressor (loop prevention)

**Files:**
- Create: `src/vault/ChangeSuppressor.ts`
- Test: `tests/vault/ChangeSuppressor.test.ts`

**Interfaces:**
- Produces:
  - `class ChangeSuppressor { suppress(path: string): void; consume(path: string): boolean }`
  - `suppress` marks that the next vault event for `path` was self-inflicted (from a DB→vault write). `consume` returns true exactly once per `suppress` call and clears that mark, so the echoed vault event is ignored instead of looping back into the DB.

- [ ] **Step 1: Write the failing test**

```ts
// tests/vault/ChangeSuppressor.test.ts
import { describe, it, expect } from "vitest";
import { ChangeSuppressor } from "../../src/vault/ChangeSuppressor";

describe("ChangeSuppressor", () => {
  it("consume returns false when nothing suppressed", () => {
    const s = new ChangeSuppressor();
    expect(s.consume("a.md")).toBe(false);
  });

  it("consume returns true once per suppress, then false", () => {
    const s = new ChangeSuppressor();
    s.suppress("a.md");
    expect(s.consume("a.md")).toBe(true);
    expect(s.consume("a.md")).toBe(false);
  });

  it("counts stacked suppressions", () => {
    const s = new ChangeSuppressor();
    s.suppress("a.md");
    s.suppress("a.md");
    expect(s.consume("a.md")).toBe(true);
    expect(s.consume("a.md")).toBe(true);
    expect(s.consume("a.md")).toBe(false);
  });

  it("tracks paths independently", () => {
    const s = new ChangeSuppressor();
    s.suppress("a.md");
    expect(s.consume("b.md")).toBe(false);
    expect(s.consume("a.md")).toBe(true);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/vault/ChangeSuppressor.test.ts`
Expected: FAIL — cannot find module.

- [ ] **Step 3: Write minimal implementation**

```ts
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/vault/ChangeSuppressor.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/vault/ChangeSuppressor.ts tests/vault/ChangeSuppressor.test.ts
git commit -m "feat: add ChangeSuppressor for sync loop prevention"
```

---

### Task 4: LocalDatabase (PouchDB wrapper)

**Files:**
- Create: `src/db/LocalDatabase.ts`
- Create: `tests/helpers/pouch.ts`
- Test: `tests/db/LocalDatabase.test.ts`

**Interfaces:**
- Consumes: `FileDoc` from Task 2.
- Produces:
  - `class LocalDatabase` constructed as `new LocalDatabase(db: PouchDB.Database)`
  - `putFile(doc: FileDoc): Promise<FileDoc>` — upsert; fills `_rev` on updates, returns stored doc with new `_rev`.
  - `getFile(id: string): Promise<FileDoc | null>` — null on 404.
  - `deleteFile(id: string): Promise<void>` — soft delete (sets `deleted: true`, clears content).
  - `allFiles(): Promise<FileDoc[]>` — all note docs including soft-deleted.
  - `onChange(cb: (doc: FileDoc) => void): () => void` — live changes feed for note docs; returns unsubscribe.
- The test helper `createMemoryPouch(name?: string): PouchDB.Database` builds a memory-adapter PouchDB with the replication plugin registered.

- [ ] **Step 1: Write the test helper**

```ts
// tests/helpers/pouch.ts
import PouchDB from "pouchdb-core";
import memory from "pouchdb-adapter-memory";
import replication from "pouchdb-replication";

PouchDB.plugin(memory).plugin(replication);

let counter = 0;

export function createMemoryPouch(name?: string): PouchDB.Database {
  const dbName = name ?? `test-${Date.now()}-${counter++}`;
  return new PouchDB(dbName, { adapter: "memory" });
}

export { PouchDB };
```

- [ ] **Step 2: Write the failing test**

```ts
// tests/db/LocalDatabase.test.ts
import { describe, it, expect } from "vitest";
import { LocalDatabase } from "../../src/db/LocalDatabase";
import { makeNoteDoc } from "../../src/model/FileDoc";
import { createMemoryPouch } from "../helpers/pouch";

describe("LocalDatabase", () => {
  it("puts and gets a note doc", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    const stored = await db.putFile(makeNoteDoc("a.md", "hi", { mtime: 1, ctime: 1 }));
    expect(stored._rev).toBeDefined();
    const got = await db.getFile("a.md");
    expect(got?.content).toBe("hi");
  });

  it("getFile returns null for missing doc", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    expect(await db.getFile("nope.md")).toBeNull();
  });

  it("updates an existing doc without conflict", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    await db.putFile(makeNoteDoc("a.md", "one", { mtime: 1, ctime: 1 }));
    await db.putFile(makeNoteDoc("a.md", "two", { mtime: 2, ctime: 1 }));
    const got = await db.getFile("a.md");
    expect(got?.content).toBe("two");
  });

  it("soft-deletes a doc", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    await db.putFile(makeNoteDoc("a.md", "hi", { mtime: 1, ctime: 1 }));
    await db.deleteFile("a.md");
    const got = await db.getFile("a.md");
    expect(got?.deleted).toBe(true);
    expect(got?.content).toBe("");
  });

  it("allFiles returns note docs including deleted", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    await db.putFile(makeNoteDoc("a.md", "hi", { mtime: 1, ctime: 1 }));
    await db.putFile(makeNoteDoc("b.md", "yo", { mtime: 1, ctime: 1 }));
    await db.deleteFile("b.md");
    const all = await db.allFiles();
    expect(all.map((d) => d._id).sort()).toEqual(["a.md", "b.md"]);
  });

  it("onChange fires for note doc writes", async () => {
    const db = new LocalDatabase(createMemoryPouch());
    const seen: string[] = [];
    const unsub = db.onChange((d) => seen.push(d._id));
    await db.putFile(makeNoteDoc("a.md", "hi", { mtime: 1, ctime: 1 }));
    await new Promise((r) => setTimeout(r, 100));
    unsub();
    expect(seen).toContain("a.md");
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npx vitest run tests/db/LocalDatabase.test.ts`
Expected: FAIL — cannot find module `../../src/db/LocalDatabase`.

- [ ] **Step 4: Write minimal implementation**

```ts
// src/db/LocalDatabase.ts
import type PouchDB from "pouchdb-core";
import { FileDoc } from "../model/FileDoc";

export class LocalDatabase {
  private changesFeed: PouchDB.Core.Changes<FileDoc> | null = null;

  constructor(private db: PouchDB.Database) {}

  async putFile(doc: FileDoc): Promise<FileDoc> {
    const existing = await this.getFile(doc._id);
    const toPut: FileDoc = existing ? { ...doc, _rev: existing._rev } : { ...doc };
    const res = await this.db.put(toPut as PouchDB.Core.PutDocument<FileDoc>);
    return { ...toPut, _rev: res.rev };
  }

  async getFile(id: string): Promise<FileDoc | null> {
    try {
      return await this.db.get<FileDoc>(id);
    } catch (e) {
      if ((e as PouchDB.Core.Error).status === 404) return null;
      throw e;
    }
  }

  async deleteFile(id: string): Promise<void> {
    const existing = await this.getFile(id);
    if (!existing || existing.deleted) return;
    await this.db.put({
      ...existing,
      deleted: true,
      content: "",
      size: 0,
      mtime: Date.now(),
    } as PouchDB.Core.PutDocument<FileDoc>);
  }

  async allFiles(): Promise<FileDoc[]> {
    const res = await this.db.allDocs<FileDoc>({ include_docs: true });
    return res.rows
      .map((r) => r.doc)
      .filter((d): d is FileDoc => !!d && (d as FileDoc).type === "note");
  }

  onChange(cb: (doc: FileDoc) => void): () => void {
    this.changesFeed = this.db
      .changes<FileDoc>({ since: "now", live: true, include_docs: true })
      .on("change", (change) => {
        const doc = change.doc as FileDoc | undefined;
        if (doc && doc.type === "note") cb(doc);
      });
    return () => this.changesFeed?.cancel();
  }
}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `npx vitest run tests/db/LocalDatabase.test.ts`
Expected: PASS (6 tests).

- [ ] **Step 6: Commit**

```bash
git add src/db/LocalDatabase.ts tests/helpers/pouch.ts tests/db/LocalDatabase.test.ts
git commit -m "feat: add LocalDatabase PouchDB wrapper"
```

---

### Task 5: Replicator (live sync + status + testConnection)

**Files:**
- Create: `src/db/Replicator.ts`
- Test: `tests/db/Replicator.test.ts`

**Interfaces:**
- Consumes: injected `PouchDB.Database` local and remote handles; `createMemoryPouch` in tests.
- Produces:
  - `type SyncStatus = "idle" | "connecting" | "active" | "paused" | "error"`
  - `class Replicator` constructed as `new Replicator(local: PouchDB.Database, remote: PouchDB.Database)`
  - `start(): void` — begins `local.sync(remote, { live: true, retry: true })`.
  - `stop(): void` — cancels sync, emits `idle`.
  - `onStatus(cb: (s: SyncStatus, detail?: string) => void): () => void`
  - `testConnection(): Promise<{ ok: boolean; error?: string }>` — calls `remote.info()`.

- [ ] **Step 1: Write the failing test**

```ts
// tests/db/Replicator.test.ts
import { describe, it, expect } from "vitest";
import { Replicator } from "../../src/db/Replicator";
import { LocalDatabase } from "../../src/db/LocalDatabase";
import { makeNoteDoc } from "../../src/model/FileDoc";
import { createMemoryPouch } from "../helpers/pouch";

async function waitFor(fn: () => Promise<boolean>, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("timeout waiting for condition");
}

describe("Replicator", () => {
  it("testConnection returns ok for a reachable db", async () => {
    const remote = createMemoryPouch();
    const rep = new Replicator(createMemoryPouch(), remote);
    expect(await rep.testConnection()).toEqual({ ok: true });
  });

  it("live-syncs a doc from remote to local", async () => {
    const localPouch = createMemoryPouch();
    const remotePouch = createMemoryPouch();
    const localDb = new LocalDatabase(localPouch);
    const remoteDb = new LocalDatabase(remotePouch);

    const rep = new Replicator(localPouch, remotePouch);
    rep.start();

    await remoteDb.putFile(makeNoteDoc("a.md", "from remote", { mtime: 1, ctime: 1 }));

    await waitFor(async () => (await localDb.getFile("a.md"))?.content === "from remote");
    rep.stop();
  });

  it("emits status transitions", async () => {
    const statuses: string[] = [];
    const rep = new Replicator(createMemoryPouch(), createMemoryPouch());
    rep.onStatus((s) => statuses.push(s));
    rep.start();
    await new Promise((r) => setTimeout(r, 200));
    rep.stop();
    expect(statuses).toContain("connecting");
    expect(statuses).toContain("idle");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/db/Replicator.test.ts`
Expected: FAIL — cannot find module `../../src/db/Replicator`.

- [ ] **Step 3: Write minimal implementation**

```ts
// src/db/Replicator.ts
import type PouchDB from "pouchdb-core";

export type SyncStatus = "idle" | "connecting" | "active" | "paused" | "error";

export class Replicator {
  private handler: PouchDB.Replication.Sync<object> | null = null;
  private statusHandlers = new Set<(s: SyncStatus, detail?: string) => void>();

  constructor(private local: PouchDB.Database, private remote: PouchDB.Database) {}

  onStatus(cb: (s: SyncStatus, detail?: string) => void): () => void {
    this.statusHandlers.add(cb);
    return () => this.statusHandlers.delete(cb);
  }

  private emit(s: SyncStatus, detail?: string): void {
    for (const h of this.statusHandlers) h(s, detail);
  }

  start(): void {
    if (this.handler) return;
    this.emit("connecting");
    this.handler = this.local
      .sync(this.remote, { live: true, retry: true })
      .on("active", () => this.emit("active"))
      .on("paused", (err?: unknown) =>
        err ? this.emit("error", String(err)) : this.emit("paused")
      )
      .on("denied", (err: unknown) => this.emit("error", String(err)))
      .on("error", (err: unknown) => this.emit("error", String(err)));
  }

  stop(): void {
    this.handler?.cancel();
    this.handler = null;
    this.emit("idle");
  }

  async testConnection(): Promise<{ ok: boolean; error?: string }> {
    try {
      await this.remote.info();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/db/Replicator.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/db/Replicator.ts tests/db/Replicator.test.ts
git commit -m "feat: add Replicator for live CouchDB sync"
```

---

### Task 6: VaultAdapter interface, fake, and Obsidian implementation

**Files:**
- Create: `src/vault/VaultAdapter.ts`
- Create: `src/vault/ObsidianVaultAdapter.ts`
- Create: `tests/helpers/FakeVaultAdapter.ts`
- Test: `tests/helpers/FakeVaultAdapter.test.ts`

**Interfaces:**
- Produces:
  - `interface FileStat { mtime: number; ctime: number; size: number }`
  - `interface VaultAdapter { read(path): Promise<string>; stat(path): Promise<FileStat>; write(path, content): Promise<void>; delete(path): Promise<void>; exists(path): Promise<boolean>; listNotes(): Promise<string[]> }`
  - `class FakeVaultAdapter implements VaultAdapter` (in-memory, for tests; also exposes `now` clock).
  - `class ObsidianVaultAdapter implements VaultAdapter` (wraps Obsidian `Vault`; not unit-tested — manual test in Task 12).
- `write` creates the file if missing, otherwise modifies it. `listNotes` returns `.md` paths only.

- [ ] **Step 1: Write the failing test for the fake**

```ts
// tests/helpers/FakeVaultAdapter.test.ts
import { describe, it, expect } from "vitest";
import { FakeVaultAdapter } from "./FakeVaultAdapter";

describe("FakeVaultAdapter", () => {
  it("write then read round-trips", async () => {
    const a = new FakeVaultAdapter();
    await a.write("a.md", "hello");
    expect(await a.read("a.md")).toBe("hello");
    expect(await a.exists("a.md")).toBe(true);
  });

  it("stat reports size and mtime", async () => {
    const a = new FakeVaultAdapter();
    a.now = 500;
    await a.write("a.md", "hello");
    const s = await a.stat("a.md");
    expect(s.size).toBe(5);
    expect(s.mtime).toBe(500);
  });

  it("delete removes the file", async () => {
    const a = new FakeVaultAdapter();
    await a.write("a.md", "hi");
    await a.delete("a.md");
    expect(await a.exists("a.md")).toBe(false);
  });

  it("listNotes returns only .md paths", async () => {
    const a = new FakeVaultAdapter();
    await a.write("a.md", "1");
    await a.write("img/p.png", "2");
    expect(await a.listNotes()).toEqual(["a.md"]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/helpers/FakeVaultAdapter.test.ts`
Expected: FAIL — cannot find module `./FakeVaultAdapter`.

- [ ] **Step 3: Write the `VaultAdapter` interface**

```ts
// src/vault/VaultAdapter.ts
export interface FileStat {
  mtime: number;
  ctime: number;
  size: number;
}

export interface VaultAdapter {
  read(path: string): Promise<string>;
  stat(path: string): Promise<FileStat>;
  write(path: string, content: string): Promise<void>;
  delete(path: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  listNotes(): Promise<string[]>;
}
```

- [ ] **Step 4: Write the fake**

```ts
// tests/helpers/FakeVaultAdapter.ts
import { FileStat, VaultAdapter } from "../../src/vault/VaultAdapter";
import { isNote } from "../../src/model/FileDoc";

interface Entry {
  content: string;
  mtime: number;
  ctime: number;
}

export class FakeVaultAdapter implements VaultAdapter {
  private files = new Map<string, Entry>();
  now = 1;

  async read(path: string): Promise<string> {
    const e = this.files.get(path);
    if (!e) throw new Error(`not found: ${path}`);
    return e.content;
  }

  async stat(path: string): Promise<FileStat> {
    const e = this.files.get(path);
    if (!e) throw new Error(`not found: ${path}`);
    return { mtime: e.mtime, ctime: e.ctime, size: e.content.length };
  }

  async write(path: string, content: string): Promise<void> {
    const existing = this.files.get(path);
    this.files.set(path, {
      content,
      mtime: this.now,
      ctime: existing?.ctime ?? this.now,
    });
  }

  async delete(path: string): Promise<void> {
    this.files.delete(path);
  }

  async exists(path: string): Promise<boolean> {
    return this.files.has(path);
  }

  async listNotes(): Promise<string[]> {
    return [...this.files.keys()].filter(isNote);
  }
}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `npx vitest run tests/helpers/FakeVaultAdapter.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 6: Write the Obsidian implementation (manual-tested)**

```ts
// src/vault/ObsidianVaultAdapter.ts
import { TFile, Vault } from "obsidian";
import { FileStat, VaultAdapter } from "./VaultAdapter";
import { isNote } from "../model/FileDoc";

export class ObsidianVaultAdapter implements VaultAdapter {
  constructor(private vault: Vault) {}

  private getFile(path: string): TFile | null {
    const f = this.vault.getAbstractFileByPath(path);
    return f instanceof TFile ? f : null;
  }

  async read(path: string): Promise<string> {
    const f = this.getFile(path);
    if (!f) throw new Error(`not found: ${path}`);
    return this.vault.read(f);
  }

  async stat(path: string): Promise<FileStat> {
    const f = this.getFile(path);
    if (!f) throw new Error(`not found: ${path}`);
    return { mtime: f.stat.mtime, ctime: f.stat.ctime, size: f.stat.size };
  }

  async write(path: string, content: string): Promise<void> {
    const f = this.getFile(path);
    if (f) {
      await this.vault.modify(f, content);
    } else {
      const dir = path.split("/").slice(0, -1).join("/");
      if (dir && !this.vault.getAbstractFileByPath(dir)) {
        await this.vault.createFolder(dir).catch(() => undefined);
      }
      await this.vault.create(path, content);
    }
  }

  async delete(path: string): Promise<void> {
    const f = this.getFile(path);
    if (f) await this.vault.delete(f);
  }

  async exists(path: string): Promise<boolean> {
    return this.getFile(path) !== null;
  }

  async listNotes(): Promise<string[]> {
    return this.vault.getMarkdownFiles().map((f) => f.path).filter(isNote);
  }
}
```

- [ ] **Step 7: Verify it compiles**

Run: `make typecheck`
Expected: no errors.

- [ ] **Step 8: Commit**

```bash
git add src/vault/VaultAdapter.ts src/vault/ObsidianVaultAdapter.ts tests/helpers/FakeVaultAdapter.ts tests/helpers/FakeVaultAdapter.test.ts
git commit -m "feat: add VaultAdapter interface, fake, and Obsidian adapter"
```

---

### Task 7: VaultWatcher (vault events → DB)

**Files:**
- Create: `src/vault/VaultWatcher.ts`
- Test: `tests/vault/VaultWatcher.test.ts`

**Interfaces:**
- Consumes: `LocalDatabase` (Task 4), `VaultAdapter` (Task 6), `ChangeSuppressor` (Task 3), `makeNoteDoc`/`isNote` (Task 2).
- Produces:
  - `class VaultWatcher` constructed as `new VaultWatcher(db: LocalDatabase, adapter: VaultAdapter, suppressor: ChangeSuppressor)`
  - `onCreateOrModify(path: string): Promise<void>` — reads file, upserts note doc; ignores non-notes and suppressed paths.
  - `onDelete(path: string): Promise<void>` — soft-deletes note doc; ignores non-notes and suppressed paths.
  - `onRename(oldPath: string, newPath: string): Promise<void>` — delete old + create new.

- [ ] **Step 1: Write the failing test**

```ts
// tests/vault/VaultWatcher.test.ts
import { describe, it, expect } from "vitest";
import { VaultWatcher } from "../../src/vault/VaultWatcher";
import { LocalDatabase } from "../../src/db/LocalDatabase";
import { ChangeSuppressor } from "../../src/vault/ChangeSuppressor";
import { createMemoryPouch } from "../helpers/pouch";
import { FakeVaultAdapter } from "../helpers/FakeVaultAdapter";

function setup() {
  const db = new LocalDatabase(createMemoryPouch());
  const adapter = new FakeVaultAdapter();
  const suppressor = new ChangeSuppressor();
  const watcher = new VaultWatcher(db, adapter, suppressor);
  return { db, adapter, suppressor, watcher };
}

describe("VaultWatcher", () => {
  it("onCreateOrModify writes a note into the DB", async () => {
    const { db, adapter, watcher } = setup();
    await adapter.write("a.md", "hello");
    await watcher.onCreateOrModify("a.md");
    expect((await db.getFile("a.md"))?.content).toBe("hello");
  });

  it("ignores non-note paths", async () => {
    const { db, adapter, watcher } = setup();
    await adapter.write("img/p.png", "x");
    await watcher.onCreateOrModify("img/p.png");
    expect(await db.getFile("img/p.png")).toBeNull();
  });

  it("skips suppressed paths (self-inflicted echo)", async () => {
    const { db, adapter, suppressor, watcher } = setup();
    await adapter.write("a.md", "hello");
    suppressor.suppress("a.md");
    await watcher.onCreateOrModify("a.md");
    expect(await db.getFile("a.md")).toBeNull();
  });

  it("onDelete soft-deletes the note doc", async () => {
    const { db, adapter, watcher } = setup();
    await adapter.write("a.md", "hello");
    await watcher.onCreateOrModify("a.md");
    await watcher.onDelete("a.md");
    expect((await db.getFile("a.md"))?.deleted).toBe(true);
  });

  it("onRename deletes old doc and creates new", async () => {
    const { db, adapter, watcher } = setup();
    await adapter.write("a.md", "hello");
    await watcher.onCreateOrModify("a.md");
    await adapter.delete("a.md");
    await adapter.write("b.md", "hello");
    await watcher.onRename("a.md", "b.md");
    expect((await db.getFile("a.md"))?.deleted).toBe(true);
    expect((await db.getFile("b.md"))?.content).toBe("hello");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/vault/VaultWatcher.test.ts`
Expected: FAIL — cannot find module `../../src/vault/VaultWatcher`.

- [ ] **Step 3: Write minimal implementation**

```ts
// src/vault/VaultWatcher.ts
import { LocalDatabase } from "../db/LocalDatabase";
import { VaultAdapter } from "./VaultAdapter";
import { ChangeSuppressor } from "./ChangeSuppressor";
import { isNote, makeNoteDoc } from "../model/FileDoc";

export class VaultWatcher {
  constructor(
    private db: LocalDatabase,
    private adapter: VaultAdapter,
    private suppressor: ChangeSuppressor
  ) {}

  async onCreateOrModify(path: string): Promise<void> {
    if (!isNote(path)) return;
    if (this.suppressor.consume(path)) return;
    const content = await this.adapter.read(path);
    const stat = await this.adapter.stat(path);
    await this.db.putFile(makeNoteDoc(path, content, stat));
  }

  async onDelete(path: string): Promise<void> {
    if (!isNote(path)) return;
    if (this.suppressor.consume(path)) return;
    await this.db.deleteFile(path);
  }

  async onRename(oldPath: string, newPath: string): Promise<void> {
    if (isNote(oldPath) && !this.suppressor.consume(oldPath)) {
      await this.db.deleteFile(oldPath);
    }
    if (isNote(newPath) && !this.suppressor.consume(newPath)) {
      const content = await this.adapter.read(newPath);
      const stat = await this.adapter.stat(newPath);
      await this.db.putFile(makeNoteDoc(newPath, content, stat));
    }
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/vault/VaultWatcher.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add src/vault/VaultWatcher.ts tests/vault/VaultWatcher.test.ts
git commit -m "feat: add VaultWatcher (vault events to DB)"
```

---

### Task 8: Path-safety guard + VaultWriter (DB changes → vault)

Replicated documents are untrusted (see Global Constraints). Before the plugin
writes any pulled document to disk it MUST validate the path so a hostile server
cannot escape the vault (`../../etc/x.md`) or clobber other plugins' config
(`.obsidian/app.md`). This task builds the pure `normalizeVaultPath()` guard
first, then has `VaultWriter` route every write and delete through it. Because the
`Reconciler` (Task 9) applies DB→vault changes via `VaultWriter.apply`, this one
choke point covers the whole DB→vault path.

**Files:**
- Create: `src/vault/pathSafety.ts`
- Create: `src/vault/VaultWriter.ts`
- Test: `tests/vault/pathSafety.test.ts`
- Test: `tests/vault/VaultWriter.test.ts`

**Interfaces:**
- Consumes: `VaultAdapter` (Task 6), `ChangeSuppressor` (Task 3), `FileDoc`/`isNote` (Task 2).
- Produces:
  - `function normalizeVaultPath(path: string): string | null` — returns a cleaned
    vault-relative path, or `null` if the path is unsafe. Rejects: empty/whitespace,
    absolute paths (leading `/`, Windows drive letter like `C:`, `\\` UNC),
    backslashes, null bytes, any `.` or `..` path segment, and (v0.1) any path whose
    first segment starts with a dot (`.obsidian/`, `.trash/`, …). A path that is not
    absolute and has no `..` segment cannot resolve outside the vault root, so this
    is the primary gate. Pure and Obsidian-free (unit-tested in Node).
  - `class VaultWriter` constructed as `new VaultWriter(adapter: VaultAdapter, suppressor: ChangeSuppressor)`
  - `apply(doc: FileDoc): Promise<void>` — writes/deletes the vault file to match the doc. **Drops (and does not write) any doc whose `doc.path` fails `normalizeVaultPath`.** Suppresses the resulting vault event. Skips write when vault content already equals doc content (defense against loops). Ignores non-notes.

- [ ] **Step 1: Write the failing test for the path guard**

```ts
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
    expect(normalizeVaultPath("a .md")).toBeNull();
  });

  it("rejects dot-folders in v0.1 (config/trash tampering)", () => {
    expect(normalizeVaultPath(".obsidian/app.md")).toBeNull();
    expect(normalizeVaultPath(".trash/old.md")).toBeNull();
  });

  it("rejects empty or whitespace-only paths", () => {
    expect(normalizeVaultPath("")).toBeNull();
    expect(normalizeVaultPath("   ")).toBeNull();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/vault/pathSafety.test.ts`
Expected: FAIL — cannot find module `../../src/vault/pathSafety`.

- [ ] **Step 3: Write the path guard**

```ts
// src/vault/pathSafety.ts
// Validates untrusted, replicated document paths before they are written to the
// vault. A path that is not absolute and contains no ".." segment cannot resolve
// outside the vault root, so rejecting those (plus backslashes / null bytes /
// dot-folders) provably confines writes to the vault. Pure — no Obsidian import.
export function normalizeVaultPath(path: string): string | null {
  if (typeof path !== "string") return null;
  const raw = path.trim();
  if (raw === "") return null;

  // Reject null bytes and backslashes outright (separator confusion / injection).
  if (raw.includes(" ")) return null;
  if (raw.includes("\\")) return null;

  // Reject absolute paths: POSIX root, Windows drive letter, UNC (\\ already caught).
  if (raw.startsWith("/")) return null;
  if (/^[a-zA-Z]:/.test(raw)) return null;

  const segments = raw.split("/").filter((s) => s !== "" && s !== ".");
  if (segments.length === 0) return null;

  // Any parent-traversal segment escapes the vault — reject.
  if (segments.some((s) => s === "..")) return null;

  // v0.1: never write into dot-folders (.obsidian/, .trash/, …).
  if (segments[0].startsWith(".")) return null;

  return segments.join("/");
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/vault/pathSafety.test.ts`
Expected: PASS (7 tests).

- [ ] **Step 5: Write the failing VaultWriter test**

```ts
// tests/vault/VaultWriter.test.ts
import { describe, it, expect } from "vitest";
import { VaultWriter } from "../../src/vault/VaultWriter";
import { ChangeSuppressor } from "../../src/vault/ChangeSuppressor";
import { FakeVaultAdapter } from "../helpers/FakeVaultAdapter";
import { makeNoteDoc, FileDoc } from "../../src/model/FileDoc";

function deletedDoc(path: string): FileDoc {
  return { _id: path, type: "note", path, content: "", mtime: 9, ctime: 1, size: 0, deleted: true };
}

describe("VaultWriter", () => {
  it("apply creates a new note in the vault", async () => {
    const adapter = new FakeVaultAdapter();
    const writer = new VaultWriter(adapter, new ChangeSuppressor());
    await writer.apply(makeNoteDoc("a.md", "hello", { mtime: 1, ctime: 1 }));
    expect(await adapter.read("a.md")).toBe("hello");
  });

  it("apply suppresses the echoed event", async () => {
    const adapter = new FakeVaultAdapter();
    const suppressor = new ChangeSuppressor();
    const writer = new VaultWriter(adapter, suppressor);
    await writer.apply(makeNoteDoc("a.md", "hello", { mtime: 1, ctime: 1 }));
    expect(suppressor.consume("a.md")).toBe(true);
  });

  it("apply skips write when content already matches (no suppression)", async () => {
    const adapter = new FakeVaultAdapter();
    const suppressor = new ChangeSuppressor();
    const writer = new VaultWriter(adapter, suppressor);
    await adapter.write("a.md", "hello");
    await writer.apply(makeNoteDoc("a.md", "hello", { mtime: 1, ctime: 1 }));
    expect(suppressor.consume("a.md")).toBe(false);
  });

  it("apply deletes the vault file for a deleted doc", async () => {
    const adapter = new FakeVaultAdapter();
    const writer = new VaultWriter(adapter, new ChangeSuppressor());
    await adapter.write("a.md", "hello");
    await writer.apply(deletedDoc("a.md"));
    expect(await adapter.exists("a.md")).toBe(false);
  });

  it("apply ignores non-note docs", async () => {
    const adapter = new FakeVaultAdapter();
    const writer = new VaultWriter(adapter, new ChangeSuppressor());
    const doc: FileDoc = { _id: "p.png", type: "note", path: "p.png", content: "x", mtime: 1, ctime: 1, size: 1 };
    await writer.apply(doc);
    expect(await adapter.exists("p.png")).toBe(false);
  });

  it("drops docs with unsafe (traversal / dot-folder) paths, writing nothing", async () => {
    const adapter = new FakeVaultAdapter();
    const suppressor = new ChangeSuppressor();
    const writer = new VaultWriter(adapter, suppressor);
    for (const bad of ["../evil.md", "Notes/../../evil.md", "/etc/evil.md", ".obsidian/app.md"]) {
      await writer.apply({ _id: bad, type: "note", path: bad, content: "x", mtime: 1, ctime: 1, size: 1 });
      expect(await adapter.exists(bad)).toBe(false);
      expect(suppressor.consume(bad)).toBe(false); // no suppression => never attempted a write
    }
  });

  it("does not delete a vault file when a deleted doc has an unsafe path", async () => {
    const adapter = new FakeVaultAdapter();
    const writer = new VaultWriter(adapter, new ChangeSuppressor());
    await adapter.write("keep.md", "safe");
    await writer.apply({ _id: "../keep.md", type: "note", path: "../keep.md", content: "", mtime: 9, ctime: 1, size: 0, deleted: true });
    expect(await adapter.exists("keep.md")).toBe(true);
  });
});
```

- [ ] **Step 6: Run test to verify it fails**

Run: `npx vitest run tests/vault/VaultWriter.test.ts`
Expected: FAIL — cannot find module `../../src/vault/VaultWriter`.

- [ ] **Step 7: Write minimal implementation**

The very first thing `apply` does is run the untrusted `doc.path` through
`normalizeVaultPath`. A `null` result means the path is unsafe (traversal,
absolute, dot-folder, …) — the doc is dropped and logged, and nothing (write or
delete) touches the filesystem. All subsequent filesystem calls use the validated
`safePath`, never the raw `doc.path`.

```ts
// src/vault/VaultWriter.ts
import { VaultAdapter } from "./VaultAdapter";
import { ChangeSuppressor } from "./ChangeSuppressor";
import { FileDoc, isNote } from "../model/FileDoc";
import { normalizeVaultPath } from "./pathSafety";

export class VaultWriter {
  constructor(
    private adapter: VaultAdapter,
    private suppressor: ChangeSuppressor
  ) {}

  async apply(doc: FileDoc): Promise<void> {
    if (!isNote(doc.path)) return;

    // Replicated docs are untrusted: reject anything that could escape the vault
    // or write into config/dot-folders. Drop-and-log; never write.
    const safePath = normalizeVaultPath(doc.path);
    if (safePath === null) {
      console.warn(`Obsyncian: dropped doc with unsafe path: ${JSON.stringify(doc.path)}`);
      return;
    }

    if (doc.deleted) {
      if (await this.adapter.exists(safePath)) {
        this.suppressor.suppress(safePath);
        await this.adapter.delete(safePath);
      }
      return;
    }

    if (await this.adapter.exists(safePath)) {
      const current = await this.adapter.read(safePath);
      if (current === doc.content) return;
    }

    this.suppressor.suppress(safePath);
    await this.adapter.write(safePath, doc.content);
  }
}
```

- [ ] **Step 8: Run test to verify it passes**

Run: `npx vitest run tests/vault/VaultWriter.test.ts`
Expected: PASS (7 tests).

- [ ] **Step 9: Commit**

```bash
git add src/vault/pathSafety.ts src/vault/VaultWriter.ts tests/vault/pathSafety.test.ts tests/vault/VaultWriter.test.ts
git commit -m "feat: add path-safety guard + VaultWriter (confine writes to vault)"
```

---

### Task 9: Reconciler (startup reconciliation)

**Files:**
- Create: `src/sync/Reconciler.ts`
- Test: `tests/sync/Reconciler.test.ts`

**Interfaces:**
- Consumes: `LocalDatabase` (Task 4), `VaultAdapter` (Task 6), `VaultWatcher` (Task 7), `VaultWriter` (Task 8).
- Produces:
  - `class Reconciler` constructed as `new Reconciler(db: LocalDatabase, adapter: VaultAdapter, watcher: VaultWatcher, writer: VaultWriter)`
  - `run(): Promise<void>` — on startup, brings vault and DB into agreement by mtime: newer-in-vault notes are pushed to the DB (via `watcher.onCreateOrModify`); newer-in-DB or DB-only notes are written to the vault (via `writer.apply`); DB deletions are applied to the vault.

- [ ] **Step 1: Write the failing test**

```ts
// tests/sync/Reconciler.test.ts
import { describe, it, expect } from "vitest";
import { Reconciler } from "../../src/sync/Reconciler";
import { LocalDatabase } from "../../src/db/LocalDatabase";
import { VaultWatcher } from "../../src/vault/VaultWatcher";
import { VaultWriter } from "../../src/vault/VaultWriter";
import { ChangeSuppressor } from "../../src/vault/ChangeSuppressor";
import { createMemoryPouch } from "../helpers/pouch";
import { FakeVaultAdapter } from "../helpers/FakeVaultAdapter";
import { makeNoteDoc } from "../../src/model/FileDoc";

function setup() {
  const db = new LocalDatabase(createMemoryPouch());
  const adapter = new FakeVaultAdapter();
  const suppressor = new ChangeSuppressor();
  const watcher = new VaultWatcher(db, adapter, suppressor);
  const writer = new VaultWriter(adapter, suppressor);
  const reconciler = new Reconciler(db, adapter, watcher, writer);
  return { db, adapter, watcher, writer, reconciler };
}

describe("Reconciler", () => {
  it("pushes a vault-only note into the DB", async () => {
    const { db, adapter, reconciler } = setup();
    adapter.now = 10;
    await adapter.write("a.md", "hello");
    await reconciler.run();
    expect((await db.getFile("a.md"))?.content).toBe("hello");
  });

  it("writes a DB-only note into the vault", async () => {
    const { db, adapter, reconciler } = setup();
    await db.putFile(makeNoteDoc("a.md", "from db", { mtime: 5, ctime: 5 }));
    await reconciler.run();
    expect(await adapter.read("a.md")).toBe("from db");
  });

  it("DB newer than vault overwrites the vault", async () => {
    const { db, adapter, reconciler } = setup();
    adapter.now = 1;
    await adapter.write("a.md", "old");
    await db.putFile(makeNoteDoc("a.md", "new", { mtime: 100, ctime: 1 }));
    await reconciler.run();
    expect(await adapter.read("a.md")).toBe("new");
  });

  it("applies a DB deletion to the vault", async () => {
    const { db, adapter, reconciler } = setup();
    adapter.now = 1;
    await adapter.write("a.md", "hello");
    await db.putFile(makeNoteDoc("a.md", "hello", { mtime: 1, ctime: 1 }));
    await db.deleteFile("a.md");
    await reconciler.run();
    expect(await adapter.exists("a.md")).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/sync/Reconciler.test.ts`
Expected: FAIL — cannot find module `../../src/sync/Reconciler`.

- [ ] **Step 3: Write minimal implementation**

```ts
// src/sync/Reconciler.ts
import { LocalDatabase } from "../db/LocalDatabase";
import { VaultAdapter } from "../vault/VaultAdapter";
import { VaultWatcher } from "../vault/VaultWatcher";
import { VaultWriter } from "../vault/VaultWriter";

export class Reconciler {
  constructor(
    private db: LocalDatabase,
    private adapter: VaultAdapter,
    private watcher: VaultWatcher,
    private writer: VaultWriter
  ) {}

  async run(): Promise<void> {
    const notePaths = await this.adapter.listNotes();
    const noteSet = new Set(notePaths);
    const dbDocs = await this.db.allFiles();
    const dbById = new Map(dbDocs.map((d) => [d._id, d]));

    // Vault -> DB: push notes that are new or newer on disk.
    for (const path of notePaths) {
      const stat = await this.adapter.stat(path);
      const doc = dbById.get(path);
      if (!doc || doc.deleted || stat.mtime > doc.mtime) {
        await this.watcher.onCreateOrModify(path);
      }
    }

    // DB -> Vault: apply deletions, DB-only notes, and DB-newer notes.
    for (const doc of dbDocs) {
      if (doc.deleted) {
        await this.writer.apply(doc);
        continue;
      }
      if (!noteSet.has(doc.path)) {
        await this.writer.apply(doc);
        continue;
      }
      const stat = await this.adapter.stat(doc.path);
      if (doc.mtime > stat.mtime) {
        await this.writer.apply(doc);
      }
    }
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/sync/Reconciler.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Run the full suite**

Run: `make test`
Expected: all tests across all files PASS.

- [ ] **Step 6: Commit**

```bash
git add src/sync/Reconciler.ts tests/sync/Reconciler.test.ts
git commit -m "feat: add startup Reconciler"
```

---

### Task 10: Settings model & Settings tab

**Files:**
- Create: `src/settings.ts`
- Create: `src/db/httpAuth.ts`
- Create: `src/db/obsidianFetch.ts`
- Create: `src/db/createPouch.ts`
- Create: `src/SettingsTab.ts`
- Test: `tests/settings.test.ts`
- Test: `tests/db/httpAuth.test.ts`

**Interfaces:**
- Produces:
  - `interface ObsyncianSettings { serverUrl: string; vaultId: string; syncUsername: string; syncPassword: string }` — server-oriented (obsyncian-server base URL, opaque vault id, issued sync credential). No CouchDB db name.
  - `const DEFAULT_SETTINGS: ObsyncianSettings`
  - `function remoteUrlFor(settings: ObsyncianSettings): string` — builds the **gateway** URL `<serverUrl>/db/<vaultId>` (trims trailing slash on `serverUrl`).
  - `function isInsecureServerUrl(serverUrl: string): boolean` — true when the URL would send the credential over cleartext `http:` to a **non-loopback** host (drives the settings warning). `localhost` / `127.0.0.1` / `::1` are exempt; empty/unparseable → false.
  - `httpAuth.ts` (pure, no `obsidian` import — unit-tested):
    - `basicAuthHeader(username, password): string` — UTF-8-safe `"Basic <base64>"`.
    - `sameOrigin(url, base): boolean` — scheme+host+port equality (false on parse error).
    - `authHeadersFor(url, serverUrl, username, password): Record<string,string>` — returns the `Authorization` header **only** when a username is set AND `url` targets the configured server's origin, so the credential is never attached to any other host.
  - `obsidianFetch(input, init): Promise<Response>` — a `fetch`-compatible function backed by Obsidian's `requestUrl` (bypasses CORS; returns non-2xx as responses). Auth is NOT its concern.
  - `createPouch.ts`: `createLocalPouch(name: string): PouchDB.Database` (idb) and `createRemotePouch(settings: ObsyncianSettings): PouchDB.Database`. The remote handle wraps `obsidianFetch` in a per-request **origin-scoped** auth-injecting fetch (via `authHeadersFor`) rather than PouchDB's `auth` option (which is unreliable when a custom `fetch` is supplied), plus `skip_setup: true`. Also a shared configured `PouchDB` export.
  - `class ObsyncianSettingTab extends PluginSettingTab` (manual-tested).

- [ ] **Step 1: Write the failing test**

```ts
// tests/settings.test.ts
import { describe, it, expect } from "vitest";
import { DEFAULT_SETTINGS, remoteUrlFor, isInsecureServerUrl } from "../src/settings";

describe("settings", () => {
  it("has empty defaults", () => {
    expect(DEFAULT_SETTINGS.serverUrl).toBe("");
    expect(DEFAULT_SETTINGS.vaultId).toBe("");
  });

  it("remoteUrlFor builds the gateway URL, trimming trailing slash", () => {
    expect(
      remoteUrlFor({ serverUrl: "https://vadevault.example.com/", vaultId: "v-123", syncUsername: "", syncPassword: "" })
    ).toBe("https://vadevault.example.com/db/v-123");
    expect(
      remoteUrlFor({ serverUrl: "https://vadevault.example.com", vaultId: "abc", syncUsername: "", syncPassword: "" })
    ).toBe("https://vadevault.example.com/db/abc");
  });
});

describe("isInsecureServerUrl", () => {
  it("flags cleartext http to a remote host", () => {
    expect(isInsecureServerUrl("http://vadevault.example.com")).toBe(true);
  });
  it("allows https", () => {
    expect(isInsecureServerUrl("https://vadevault.example.com")).toBe(false);
  });
  it("exempts loopback http for local dev", () => {
    expect(isInsecureServerUrl("http://localhost:8080")).toBe(false);
    expect(isInsecureServerUrl("http://127.0.0.1:5984")).toBe(false);
    expect(isInsecureServerUrl("http://[::1]:8080")).toBe(false);
  });
  it("returns false for empty/unparseable input", () => {
    expect(isInsecureServerUrl("")).toBe(false);
    expect(isInsecureServerUrl("not a url")).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/settings.test.ts`
Expected: FAIL — cannot find module `../src/settings`.

- [ ] **Step 3: Write `src/settings.ts`**

```ts
// src/settings.ts
export interface ObsyncianSettings {
  serverUrl: string; // obsyncian-server base URL, e.g. https://vadevault.example.com
  vaultId: string; // opaque vault id issued by the server
  syncUsername: string; // issued sync credential (username)
  syncPassword: string; // issued sync credential (password)
}

export const DEFAULT_SETTINGS: ObsyncianSettings = {
  serverUrl: "",
  vaultId: "",
  syncUsername: "",
  syncPassword: "",
};

// The remote replication endpoint is the obsyncian-server gateway, never CouchDB.
export function remoteUrlFor(settings: ObsyncianSettings): string {
  const base = settings.serverUrl.replace(/\/+$/, "");
  return `${base}/db/${settings.vaultId}`;
}

// True when the server URL would send HTTP Basic over cleartext to a non-loopback
// host. Loopback (localhost / 127.0.0.1 / ::1) is exempt so local dev over http is
// friction-free. Empty/unparseable input is not flagged here (handled elsewhere).
export function isInsecureServerUrl(serverUrl: string): boolean {
  let u: URL;
  try {
    u = new URL(serverUrl);
  } catch {
    return false;
  }
  if (u.protocol !== "http:") return false;
  const host = u.hostname; // IPv6 hostname is bracket-less, e.g. "::1"
  const loopback = host === "localhost" || host === "127.0.0.1" || host === "::1";
  return !loopback;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/settings.test.ts`
Expected: PASS (6 tests).

- [ ] **Step 5: Write the failing test for `httpAuth`**

```ts
// tests/db/httpAuth.test.ts
import { describe, it, expect } from "vitest";
import { basicAuthHeader, sameOrigin, authHeadersFor } from "../../src/db/httpAuth";

describe("basicAuthHeader", () => {
  it("builds a UTF-8-safe Basic header", () => {
    expect(basicAuthHeader("user", "pass")).toBe(
      "Basic " + Buffer.from("user:pass", "utf8").toString("base64")
    );
  });
});

describe("sameOrigin", () => {
  it("matches same scheme+host+port", () => {
    expect(sameOrigin("https://h.example.com/db/v/_changes", "https://h.example.com")).toBe(true);
  });
  it("rejects a different host or scheme", () => {
    expect(sameOrigin("https://evil.example.com/x", "https://h.example.com")).toBe(false);
    expect(sameOrigin("http://h.example.com/x", "https://h.example.com")).toBe(false);
  });
  it("returns false on unparseable input", () => {
    expect(sameOrigin("not a url", "https://h.example.com")).toBe(false);
  });
});

describe("authHeadersFor", () => {
  it("attaches auth to the configured server origin", () => {
    const h = authHeadersFor("https://h.example.com/db/v/_bulk_docs", "https://h.example.com", "u", "p");
    expect(h.Authorization).toBe(basicAuthHeader("u", "p"));
  });
  it("omits auth for a foreign origin (no credential leak)", () => {
    expect(authHeadersFor("https://evil.example.com/x", "https://h.example.com", "u", "p")).toEqual({});
  });
  it("omits auth when no username is configured", () => {
    expect(authHeadersFor("https://h.example.com/x", "https://h.example.com", "", "")).toEqual({});
  });
});
```

- [ ] **Step 6: Run test to verify it fails**

Run: `npx vitest run tests/db/httpAuth.test.ts`
Expected: FAIL — cannot find module `../../src/db/httpAuth`.

- [ ] **Step 7: Write `src/db/httpAuth.ts`**

Pure auth helpers, kept free of any `obsidian` import so they unit-test in Node.
The origin check is the key safety property: the credential is attached **only**
to requests aimed at the configured server, so a mistyped URL (or any request to a
different host) never carries it.

```ts
// src/db/httpAuth.ts
export function basicAuthHeader(username: string, password: string): string {
  const raw = `${username}:${password}`;
  const b64 =
    typeof Buffer !== "undefined"
      ? Buffer.from(raw, "utf8").toString("base64")
      : btoa(unescape(encodeURIComponent(raw)));
  return `Basic ${b64}`;
}

export function sameOrigin(url: string, base: string): boolean {
  try {
    return new URL(url).origin === new URL(base).origin;
  } catch {
    return false;
  }
}

// Authorization header for a request to `url`, attached only when a username is
// set AND the request targets the configured server's origin.
export function authHeadersFor(
  url: string,
  serverUrl: string,
  username: string,
  password: string
): Record<string, string> {
  if (!username) return {};
  if (!sameOrigin(url, serverUrl)) return {};
  return { Authorization: basicAuthHeader(username, password) };
}
```

- [ ] **Step 8: Run test to verify it passes**

Run: `npx vitest run tests/db/httpAuth.test.ts`
Expected: PASS (7 tests).

- [ ] **Step 9: Write `src/db/obsidianFetch.ts`**

This is a `fetch`-compatible wrapper over Obsidian's `requestUrl`. Native
requests bypass CORS, so replication works against the gateway (and any CouchDB)
with no server-side CORS config. `throw: false` makes `requestUrl` return non-2xx
responses instead of throwing, which PouchDB needs (it reads status codes, e.g.
404 for missing docs, 401 for auth). `Response`/`Headers` are available in the
Electron renderer.

```ts
// src/db/obsidianFetch.ts
import { requestUrl, RequestUrlParam } from "obsidian";

export async function obsidianFetch(
  input: string | Request,
  init?: RequestInit
): Promise<Response> {
  const url = typeof input === "string" ? input : input.url;
  const method = (init?.method ?? "GET").toUpperCase();

  const headers: Record<string, string> = {};
  if (init?.headers) {
    new Headers(init.headers as HeadersInit).forEach((value, key) => {
      headers[key] = value;
    });
  }

  const param: RequestUrlParam = {
    url,
    method,
    headers,
    body: (init?.body as string | ArrayBuffer | undefined) ?? undefined,
    throw: false,
  };

  const res = await requestUrl(param);
  return new Response(res.arrayBuffer, {
    status: res.status,
    headers: res.headers,
  });
}
```

- [ ] **Step 10: Write `src/db/createPouch.ts`**

The remote handle injects auth **itself**, per request, via an origin-scoped
`authHeadersFor` — not via PouchDB's `auth` option, which is unreliable when a
custom `fetch` is supplied and could otherwise send unauthenticated requests. The
header is merged onto whatever headers PouchDB set, then handed to `obsidianFetch`.

```ts
// src/db/createPouch.ts
import PouchDB from "pouchdb-core";
import idb from "pouchdb-adapter-idb";
import http from "pouchdb-adapter-http";
import replication from "pouchdb-replication";
import { ObsyncianSettings, remoteUrlFor } from "../settings";
import { obsidianFetch } from "./obsidianFetch";
import { authHeadersFor } from "./httpAuth";

PouchDB.plugin(idb).plugin(http).plugin(replication);

export function createLocalPouch(name: string): PouchDB.Database {
  return new PouchDB(name, { adapter: "idb" });
}

// Remote handle for the obsyncian-server gateway. Routes HTTP through Obsidian's
// requestUrl (bypasses CORS) and never probe-creates the DB (the sync credential
// cannot create databases — vaults are admin-provisioned server-side).
export function createRemotePouch(settings: ObsyncianSettings): PouchDB.Database {
  const url = remoteUrlFor(settings);

  // Origin-scoped, auth-injecting fetch: attaches Basic auth only for requests to
  // the configured server's origin, so the credential never leaks to another host.
  const authedFetch = (input: string | Request, init?: RequestInit): Promise<Response> => {
    const reqUrl = typeof input === "string" ? input : input.url;
    const headers = new Headers(init?.headers as HeadersInit | undefined);
    const extra = authHeadersFor(reqUrl, settings.serverUrl, settings.syncUsername, settings.syncPassword);
    for (const [k, v] of Object.entries(extra)) headers.set(k, v);
    return obsidianFetch(input, { ...init, headers });
  };

  const options = { skip_setup: true, fetch: authedFetch };
  // Cast: `fetch` is a valid PouchDB option but may be absent from the typings.
  return new PouchDB(url, options as PouchDB.Configuration.RemoteDatabaseConfiguration);
}

export { PouchDB };
```

- [ ] **Step 11: Write `src/SettingsTab.ts`**

```ts
// src/SettingsTab.ts
import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import type ObsyncianPlugin from "./main";
import { isInsecureServerUrl } from "./settings";
import { createRemotePouch } from "./db/createPouch";
import { Replicator } from "./db/Replicator";

export class ObsyncianSettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: ObsyncianPlugin) {
    super(app, plugin);
  }

  private banner(containerEl: HTMLElement, cls: string): HTMLElement {
    const el = containerEl.createEl("div", { cls });
    el.style.border = "1px solid var(--background-modifier-border)";
    el.style.borderRadius = "6px";
    el.style.padding = "8px 10px";
    el.style.marginBottom = "12px";
    el.style.fontSize = "var(--font-ui-smaller)";
    return el;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("h2", { text: "Obsyncian" });

    // Security notice: the sync credential is stored unencrypted in this plugin's
    // data.json (inside the vault). Warn the user so they don't sync it around.
    const warn = this.banner(containerEl, "obsyncian-warning");
    warn.createEl("strong", { text: "Security: " });
    warn.appendText(
      "Your sync username/password are stored unencrypted in this plugin's " +
        "data.json inside the vault. Exclude .obsidian/plugins/obsyncian/data.json " +
        "from any external sync (git, Dropbox, iCloud). If a credential leaks, " +
        "rotate it on your Obsyncian server."
    );

    // Cleartext-transport warning: http: to a non-loopback host would send the
    // credential in the clear. Created once and toggled in place (no full
    // re-render, which would drop text-field focus mid-typing).
    const insecure = this.banner(containerEl, "obsyncian-insecure");
    insecure.style.borderColor = "var(--text-error)";
    insecure.createEl("strong", { text: "Insecure connection: " });
    insecure.appendText(
      "Server URL uses http:// to a remote host, so your credential and notes " +
        "travel unencrypted. Use https:// for anything other than localhost."
    );
    const refreshInsecure = () => {
      insecure.style.display = isInsecureServerUrl(this.plugin.settings.serverUrl) ? "" : "none";
    };
    refreshInsecure();

    new Setting(containerEl)
      .setName("Server URL")
      .setDesc("Your Obsyncian server, e.g. https://vadevault.example.com")
      .addText((t) =>
        t
          .setValue(this.plugin.settings.serverUrl)
          .onChange(async (v) => {
            this.plugin.settings.serverUrl = v.trim();
            await this.plugin.saveSettings();
            refreshInsecure();
          })
      );

    new Setting(containerEl)
      .setName("Vault ID")
      .setDesc("The vault id issued by your Obsyncian server.")
      .addText((t) =>
        t.setValue(this.plugin.settings.vaultId).onChange(async (v) => {
          this.plugin.settings.vaultId = v.trim();
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Sync username")
      .setDesc("Username of the sync credential issued for this vault.")
      .addText((t) =>
        t.setValue(this.plugin.settings.syncUsername).onChange(async (v) => {
          this.plugin.settings.syncUsername = v.trim();
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Sync password")
      .setDesc("Password of the sync credential issued for this vault.")
      .addText((t) => {
        t.inputEl.type = "password";
        t.setValue(this.plugin.settings.syncPassword).onChange(async (v) => {
          this.plugin.settings.syncPassword = v;
          await this.plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName("Test connection")
      .setDesc("Verify the server and vault credential are reachable.")
      .addButton((b) =>
        b.setButtonText("Test").onClick(async () => {
          const remote = createRemotePouch(this.plugin.settings);
          const rep = new Replicator(remote, remote);
          const result = await rep.testConnection();
          new Notice(result.ok ? "Connection OK" : `Failed: ${result.error}`);
        })
      );

    new Setting(containerEl)
      .setName("Restart sync")
      .setDesc("Apply settings changes by restarting replication.")
      .addButton((b) =>
        b.setButtonText("Restart").onClick(() => this.plugin.restartSync())
      );
  }
}
```

- [ ] **Step 12: Add a Security section to `README.md`**

Create or append `README.md` with a Security section documenting the credential
storage (same message as the settings warning), so the risk is discoverable
outside the app:

```markdown
## Security

- **Sync credentials are stored unencrypted** in this plugin's
  `data.json` (`.obsidian/plugins/obsyncian/data.json`, inside your vault).
  **Exclude that file from any external sync** (git, Dropbox, iCloud, other sync
  plugins) so your credential does not travel with your notes. Credentials are
  per-vault and revocable/rotatable on your Obsyncian server — if one leaks,
  rotate it there.
- **Use HTTPS.** Point Server URL at an `https://` server (localhost is the only
  http exception). The plugin warns in settings when a remote `http://` URL would
  send your credential in cleartext, and only ever attaches your credential to the
  configured server's origin.
- **No end-to-end encryption yet (v0.1).** Notes are stored in plaintext on the
  server; use only a server you trust until the encryption milestone lands.
- **Replicated documents are treated as untrusted:** the plugin validates every
  incoming file path and only ever writes inside your vault (no path traversal,
  no writes to `.obsidian/` or `.trash/`).
```

- [ ] **Step 13: Verify via `make check`**

Run: `make check`
Expected: ESLint reports no errors (warnings allowed), no type errors, all tests
pass, and the bundle builds.

- [ ] **Step 14: Commit**

```bash
git add src/settings.ts src/db/httpAuth.ts src/db/obsidianFetch.ts src/db/createPouch.ts src/SettingsTab.ts tests/settings.test.ts tests/db/httpAuth.test.ts README.md
git commit -m "feat: add server-oriented settings, origin-scoped auth, and pouch factory"
```

---

### Task 11: StatusBar UI

**Files:**
- Create: `src/ui/StatusBar.ts`
- Test: `tests/ui/StatusBar.test.ts`

**Interfaces:**
- Consumes: `SyncStatus` (Task 5).
- Produces:
  - `function statusText(status: SyncStatus): string` — maps a status to a short label with an icon prefix (pure, unit-tested).
  - `class StatusBar { constructor(el: { setText(t: string): void }); update(status: SyncStatus): void }` — sets the element text via `statusText`.

- [ ] **Step 1: Write the failing test**

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/ui/StatusBar.test.ts`
Expected: FAIL — cannot find module `../../src/ui/StatusBar`.

- [ ] **Step 3: Write minimal implementation**

```ts
// src/ui/StatusBar.ts
import { SyncStatus } from "../db/Replicator";

export function statusText(status: SyncStatus): string {
  switch (status) {
    case "connecting":
      return "⟳ Obsyncian: Connecting";
    case "active":
      return "⟳ Obsyncian: Syncing";
    case "paused":
      return "✓ Obsyncian: Synced";
    case "error":
      return "⚠ Obsyncian: Error";
    case "idle":
    default:
      return "○ Obsyncian: Idle";
  }
}

export class StatusBar {
  constructor(private el: { setText(t: string): void }) {}

  update(status: SyncStatus): void {
    this.el.setText(statusText(status));
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/ui/StatusBar.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add src/ui/StatusBar.ts tests/ui/StatusBar.test.ts
git commit -m "feat: add status bar UI"
```

---

### Task 12: Integration test suite (CouchDB-only)

This is the **only** code that opens a direct CouchDB connection. It injects a
direct-http PouchDB into the real `Replicator`/`LocalDatabase` and proves the sync
engine replicates correctly against real CouchDB — without a gateway (the gateway
is validated in `obsyncian-server`'s own tests). It is opt-in: it runs only via
`make test-integration` and needs `docker compose up`.

**Files:**
- Create: `vitest.integration.config.ts`
- Create: `tests/helpers/httpPouch.ts`
- Create: `tests/integration/replication.test.ts`

**Interfaces:**
- Consumes: `LocalDatabase` (Task 4), `Replicator` (Task 5), `makeNoteDoc` (Task 2), `createMemoryPouch` (Task 4 helper).
- Produces: `createHttpPouch(dbName: string): PouchDB.Database` and `couchUrl(): string` test helpers (direct-to-CouchDB; `tests/` only).

- [ ] **Step 1: Write `vitest.integration.config.ts`**

```ts
// vitest.integration.config.ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/integration/**/*.test.ts"],
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});
```

- [ ] **Step 2: Write `tests/helpers/httpPouch.ts`**

```ts
// tests/helpers/httpPouch.ts
import PouchDB from "pouchdb-core";
import http from "pouchdb-adapter-http";
import replication from "pouchdb-replication";

PouchDB.plugin(http).plugin(replication);

const COUCH_URL = process.env.COUCH_URL ?? "http://admin:password@localhost:5984";

export function couchUrl(): string {
  return COUCH_URL.replace(/\/+$/, "");
}

// Direct-to-CouchDB handle. THIS is the only place the plugin's tests open a raw
// CouchDB connection — production code never does. Node has no CORS, so the plain
// http adapter is used here (not the requestUrl fetch).
export function createHttpPouch(dbName: string): PouchDB.Database {
  return new PouchDB(`${couchUrl()}/${dbName}`, { skip_setup: false });
}

export { PouchDB };
```

- [ ] **Step 3: Write `tests/integration/replication.test.ts`**

```ts
// tests/integration/replication.test.ts
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { LocalDatabase } from "../../src/db/LocalDatabase";
import { Replicator } from "../../src/db/Replicator";
import { makeNoteDoc } from "../../src/model/FileDoc";
import { createMemoryPouch } from "../helpers/pouch";
import { createHttpPouch } from "../helpers/httpPouch";

async function waitFor(fn: () => Promise<boolean>, timeoutMs = 15000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("timeout waiting for condition");
}

describe("integration: replication through CouchDB", () => {
  const dbName = `obsyncian_it_${Date.now()}`;
  let remote: ReturnType<typeof createHttpPouch>;

  beforeAll(async () => {
    remote = createHttpPouch(dbName);
    // Triggers DB creation (skip_setup:false) and fails fast if CouchDB is down.
    await remote.info();
  });

  afterAll(async () => {
    await remote.destroy();
  });

  it("propagates a note from device A to device B via CouchDB", async () => {
    const aPouch = createMemoryPouch();
    const bPouch = createMemoryPouch();
    const aDb = new LocalDatabase(aPouch);
    const bDb = new LocalDatabase(bPouch);
    const aRep = new Replicator(aPouch, createHttpPouch(dbName));
    const bRep = new Replicator(bPouch, createHttpPouch(dbName));
    aRep.start();
    bRep.start();

    await aDb.putFile(makeNoteDoc("hello.md", "from A", { mtime: 1, ctime: 1 }));
    await waitFor(async () => (await bDb.getFile("hello.md"))?.content === "from A");

    aRep.stop();
    bRep.stop();
    expect((await bDb.getFile("hello.md"))?.content).toBe("from A");
  });

  it("propagates an edit and a delete", async () => {
    const aPouch = createMemoryPouch();
    const bPouch = createMemoryPouch();
    const aDb = new LocalDatabase(aPouch);
    const bDb = new LocalDatabase(bPouch);
    const aRep = new Replicator(aPouch, createHttpPouch(dbName));
    const bRep = new Replicator(bPouch, createHttpPouch(dbName));
    aRep.start();
    bRep.start();

    await aDb.putFile(makeNoteDoc("edit.md", "v1", { mtime: 1, ctime: 1 }));
    await waitFor(async () => (await bDb.getFile("edit.md"))?.content === "v1");

    await aDb.putFile(makeNoteDoc("edit.md", "v2", { mtime: 2, ctime: 1 }));
    await waitFor(async () => (await bDb.getFile("edit.md"))?.content === "v2");

    await aDb.deleteFile("edit.md");
    await waitFor(async () => (await bDb.getFile("edit.md"))?.deleted === true);

    aRep.stop();
    bRep.stop();
    expect((await bDb.getFile("edit.md"))?.deleted).toBe(true);
  });
});
```

- [ ] **Step 4: Run the integration suite against docker CouchDB**

Run:
```bash
docker compose up -d
make test-integration
```
Expected: both integration tests PASS. (Default `make test` still excludes these.)

- [ ] **Step 5: Tear down**

Run: `docker compose down`

- [ ] **Step 6: Commit**

```bash
git add vitest.integration.config.ts tests/helpers/httpPouch.ts tests/integration/replication.test.ts
git commit -m "test: add CouchDB integration suite for the sync engine"
```

---

### Task 13: Wire everything in main.ts + manual E2E test

**Files:**
- Modify: `src/main.ts` (replace placeholder from Task 1)

**Interfaces:**
- Consumes: every module built above.
- Produces: `class ObsyncianPlugin extends Plugin` with `settings`, `saveSettings()`, `restartSync()`; wires vault events → `VaultWatcher`, DB changes → `VaultWriter`, replicator status → `StatusBar`, runs `Reconciler` on load.

- [ ] **Step 1: Replace `src/main.ts` with full wiring**

```ts
// src/main.ts
import { Plugin, TFile } from "obsidian";
import { DEFAULT_SETTINGS, ObsyncianSettings } from "./settings";
import { ObsyncianSettingTab } from "./SettingsTab";
import { createLocalPouch, createRemotePouch } from "./db/createPouch";
import { LocalDatabase } from "./db/LocalDatabase";
import { Replicator } from "./db/Replicator";
import { ObsidianVaultAdapter } from "./vault/ObsidianVaultAdapter";
import { ChangeSuppressor } from "./vault/ChangeSuppressor";
import { VaultWatcher } from "./vault/VaultWatcher";
import { VaultWriter } from "./vault/VaultWriter";
import { Reconciler } from "./sync/Reconciler";
import { StatusBar } from "./ui/StatusBar";

export default class ObsyncianPlugin extends Plugin {
  settings!: ObsyncianSettings;

  private localDb!: LocalDatabase;
  private replicator: Replicator | null = null;
  private statusBar!: StatusBar;
  private watcher!: VaultWatcher;
  private writer!: VaultWriter;
  private unsubscribers: Array<() => void> = [];

  async onload(): Promise<void> {
    await this.loadSettings();
    this.addSettingTab(new ObsyncianSettingTab(this.app, this));

    this.statusBar = new StatusBar(this.addStatusBarItem());
    this.statusBar.update("idle");

    const localPouch = createLocalPouch(`obsyncian-${this.app.appId ?? "vault"}`);
    this.localDb = new LocalDatabase(localPouch);

    const adapter = new ObsidianVaultAdapter(this.app.vault);
    const suppressor = new ChangeSuppressor();
    this.watcher = new VaultWatcher(this.localDb, adapter, suppressor);
    this.writer = new VaultWriter(adapter, suppressor);

    // Vault -> DB
    this.registerEvent(
      this.app.vault.on("create", (f) => {
        if (f instanceof TFile) void this.watcher.onCreateOrModify(f.path);
      })
    );
    this.registerEvent(
      this.app.vault.on("modify", (f) => {
        if (f instanceof TFile) void this.watcher.onCreateOrModify(f.path);
      })
    );
    this.registerEvent(
      this.app.vault.on("delete", (f) => void this.watcher.onDelete(f.path))
    );
    this.registerEvent(
      this.app.vault.on("rename", (f, oldPath) => {
        if (f instanceof TFile) void this.watcher.onRename(oldPath, f.path);
      })
    );

    // DB -> Vault
    this.unsubscribers.push(
      this.localDb.onChange((doc) => void this.writer.apply(doc))
    );

    this.addCommand({
      id: "obsyncian-restart-sync",
      name: "Restart sync",
      callback: () => this.restartSync(),
    });

    // Reconcile once the workspace is ready, then start replication.
    this.app.workspace.onLayoutReady(async () => {
      const reconciler = new Reconciler(this.localDb, adapter, this.watcher, this.writer);
      await reconciler.run();
      this.startSync(localPouch);
    });
  }

  onunload(): void {
    this.stopSync();
    for (const u of this.unsubscribers) u();
    this.unsubscribers = [];
  }

  private startSync(localPouch: PouchDB.Database): void {
    if (!this.settings.serverUrl) {
      this.statusBar.update("idle");
      return;
    }
    const remote = createRemotePouch(this.settings);
    this.replicator = new Replicator(localPouch, remote);
    this.unsubscribers.push(
      this.replicator.onStatus((s) => this.statusBar.update(s))
    );
    this.replicator.start();
  }

  private stopSync(): void {
    this.replicator?.stop();
    this.replicator = null;
  }

  restartSync(): void {
    this.stopSync();
    const localPouch = createLocalPouch(`obsyncian-${this.app.appId ?? "vault"}`);
    this.startSync(localPouch);
  }

  async loadSettings(): Promise<void> {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }
}
```

- [ ] **Step 2: Type-check and build**

Run: `make build`
Expected: no type errors; `main.js` produced. (The `build` npm script type-checks
before bundling.)

Note: if `this.app.appId` triggers a type error, replace it with `(this.app as unknown as { appId?: string }).appId` — `appId` exists at runtime but may be absent from the typings.

- [ ] **Step 3: Run the full local gate**

Run: `make check`
Expected: lint (no errors), type-check, all tests, and build all pass.

- [ ] **Step 4: Manual E2E — set up obsyncian-server + two test vaults**

> **Dependency:** this manual pass goes through the real `obsyncian-server`
> gateway, so it requires the server's gateway phase (its phases 1–4) to be
> available and running. Until then, the automated integration suite (Task 12) is
> the verification of record for the sync engine. If the server is not yet ready,
> mark this step blocked-on-server and proceed — the plugin is not blocked on it.

Start `obsyncian-server` locally (per its repo's docker-compose/README), then
provision a vault and a sync credential for a test account (via its admin
API/CLI/UI). Note the server base URL, the issued **vault id**, and the
**sync username/password**.

In two separate Obsidian test vaults (Vault A and Vault B), install the plugin:
```bash
# from repo root, for each vault:
mkdir -p "/path/to/VaultA/.obsidian/plugins/obsyncian"
cp main.js manifest.json "/path/to/VaultA/.obsidian/plugins/obsyncian/"
# repeat for VaultB
```
Enable "Obsyncian" in each vault's Community Plugins settings. In **both** vaults'
Obsyncian settings enter the **same** vault's connection details:
- Server URL: the obsyncian-server base URL (e.g. `http://localhost:8080`)
- Vault ID: the issued vault id
- Sync username / Sync password: the issued credential

Click **Test** → expect "Connection OK". Then click **Restart**.

- [ ] **Step 5: Manual E2E — verify sync behaviors**

Perform and confirm each:
1. Create `hello.md` in Vault A → it appears in Vault B within a few seconds. Status bar shows "Syncing"/"Synced".
2. Edit `hello.md` in Vault B → change appears in Vault A. Confirm no rapid write loop (content stabilizes, not repeatedly rewritten).
3. Rename `hello.md` → `renamed.md` in Vault A → reflected in Vault B.
4. Delete `renamed.md` in Vault B → removed in Vault A.
5. Stop the server, edit a note offline in Vault A, restart the server → edit propagates after reconnect (status returns to "Synced").
6. Create a non-`.md` file (e.g. an image) in Vault A → confirm it does NOT sync (expected; binaries are a later milestone).
7. Cross-vault isolation (if a second vault id is available): point Vault B at a *different* vault id → confirm Vault A's notes do NOT appear in Vault B.

Expected: all behave as described.

- [ ] **Step 6: Manual E2E — verify auth delivery and transport hardening**

These confirm the origin-scoped auth injection (the `auth`-option unreliability
fix) and the transport warning actually work against a real gateway:
1. **Auth is enforced:** in Vault A, change the Sync password to a wrong value →
   click **Test** → expect a failure Notice (401), not "Connection OK". Restore the
   correct password → **Test** succeeds. This proves our injected
   `Authorization` header is what authenticates (not a silently-unauthenticated
   request that only works because the gateway is open).
2. **Cleartext warning:** set Server URL to an `http://` non-loopback host (e.g.
   `http://example.com`) → the red "Insecure connection" banner appears; switch to
   `https://…` or `http://localhost` → it disappears.
3. **Redirect characterization (document, don't assume):** with a proxy/gateway
   configured to 30x-redirect `/db/...` to another origin, observe (via the server
   logs or a network capture) whether Obsidian's `requestUrl` follows the redirect
   and whether it re-sends the `Authorization` header cross-origin. Record the
   finding in the README security notes. Because the plugin only targets a trusted,
   same-origin `obsyncian-server`, this is a documented residual risk, not a blocker.

Expected: (1) and (2) behave as described; (3) is observed and written down.

- [ ] **Step 7: Commit**

```bash
git add src/main.ts
git commit -m "feat: wire obsyncian plugin end-to-end (notes-only v0.1)"
```

---

### Task 14: CI (GitHub Actions calling `make`)

Continuous integration on every pull request and every push to `main`. Each job
invokes **only `make` targets** (the same ones used for local validation) — the
GitHub Actions in each job just provision tools (Node, Trivy) and the actual work
is a `make` call. The Makefile, ESLint config, and `.trivyignore` already exist
from Task 1. This task is **infrastructure, not red/green TDD** (like the scaffold):
it is verified by the workflow running green on a PR.

**Files:**
- Create: `.github/workflows/ci.yml`

**Interfaces:**
- Consumes: the Task 1 `make` targets (`install`, `lint`, `typecheck`, `test`,
  `test-integration`, `build`, `security`) and the committed `package-lock.json`
  (for `make install` = `npm ci`).

- [ ] **Step 1: Create `.github/workflows/ci.yml`**

```yaml
name: CI

on:
  pull_request:
  push:
    branches: [main]

permissions:
  contents: read

jobs:
  lint:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
          cache: npm
      - run: make install
      - run: make lint
      - run: make typecheck

  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
          cache: npm
      - run: make install
      - run: make test

  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
          cache: npm
      - run: make install
      - run: make build
      - uses: actions/upload-artifact@v4
        with:
          name: obsyncian-plugin
          path: |
            main.js
            manifest.json
            versions.json

  integration:
    runs-on: ubuntu-latest
    services:
      couchdb:
        image: couchdb:3.3
        env:
          COUCHDB_USER: admin
          COUCHDB_PASSWORD: password
        ports:
          - 5984:5984
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
          cache: npm
      - run: make install
      - name: Wait for CouchDB to be ready
        run: |
          for i in $(seq 1 30); do
            if curl -sf http://admin:password@localhost:5984/ >/dev/null; then
              echo "CouchDB ready"; exit 0
            fi
            sleep 2
          done
          echo "CouchDB did not become ready"; exit 1
      - run: make test-integration
        env:
          COUCH_URL: http://admin:password@localhost:5984

  security:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      # Provision the Trivy CLI; the scan itself is `make security`.
      # Pin to a released tag; bump periodically.
      - uses: aquasecurity/setup-trivy@v0.2.0
      - run: make security
```

- [ ] **Step 2: Validate the workflow (optional but recommended)**

If `actionlint` is available, run `actionlint .github/workflows/ci.yml` to catch
YAML/schema mistakes. Otherwise confirm `make check` and `make security` succeed
locally (given Trivy installed) — those are exactly what CI runs.

- [ ] **Step 3: Commit and verify CI on a PR**

```bash
git add .github/workflows/ci.yml
git commit -m "ci: add GitHub Actions pipeline invoking make targets"
```

Push a branch and open a PR; confirm all jobs (`lint`, `test`, `build`,
`integration`, `security`) run and pass. Merging to `main` re-runs them on push.

---

## Notes & known limitations (v0.1)

- **Notes only.** Non-`.md` files are ignored by design; binaries/attachments arrive in a later milestone (chunking).
- **Conflict handling is last-write-wins** via PouchDB's deterministic winner; no manual merge UI yet. Simultaneous edits to the same note on two devices may drop one side's changes — acceptable for local testing, addressed in the conflict-resolution milestone.
- **Loop suppression is best-effort** (suppressor + content-equality guard). A legitimate edit made during the brief suppression window for the same path could be missed; rare in practice and revisited during hardening.
- **No encryption yet.** Notes are stored in CouchDB as plaintext. Use only trusted/local servers until the encryption milestone lands.
- **Whole-file docs.** Each note's full content lives in one document; very large notes are fine for CouchDB but chunking/dedup comes later.
