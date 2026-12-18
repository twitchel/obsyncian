// CLI for release versions.
//   node scripts/version.mjs <patch|minor|major|X.Y.Z>   bump the three files
//   node scripts/version.mjs --check <X.Y.Z>             verify the files match a tag
import { readFileSync, writeFileSync } from "node:fs";
import { bumpFiles, checkInStep, nextVersion } from "./bump.mjs";

const read = (f) => JSON.parse(readFileSync(f, "utf8"));
const write = (f, o) => writeFileSync(f, JSON.stringify(o, null, 2) + "\n");

const args = process.argv.slice(2);
try {
  const files = {
    manifest: read("manifest.json"),
    pkg: read("package.json"),
    versions: read("versions.json"),
  };
  if (args[0] === "--check") {
    checkInStep(files, args[1] ?? "");
    console.log(`release files agree on ${args[1]}`);
  } else {
    if (args.length !== 1) throw new Error("usage: version.mjs <patch|minor|major|X.Y.Z>");
    const out = bumpFiles(files, nextVersion(files.manifest.version, args[0]));
    write("manifest.json", out.manifest);
    write("package.json", out.pkg);
    write("versions.json", out.versions);
    console.log(`bumped to ${out.manifest.version}`);
  }
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
