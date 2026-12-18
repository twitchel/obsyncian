// Fails when main.js requires a module that Obsidian does not provide on mobile.
// Node builtins and electron exist on desktop only, so they must be bundled.
import { readFileSync } from "node:fs";

const PROVIDED = new Set(["obsidian"]);

const src = readFileSync(process.argv[2] ?? "main.js", "utf8");
const found = new Set();
for (const m of src.matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/g)) {
  found.add(m[1]);
}

const bad = [...found].filter((name) => !PROVIDED.has(name)).sort();
if (bad.length > 0) {
  console.error(`main.js requires modules missing on mobile: ${bad.join(", ")}`);
  process.exit(1);
}
console.log(`bundle ok: requires ${[...found].sort().join(", ") || "nothing"}`);
