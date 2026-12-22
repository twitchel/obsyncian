// CLI: node scripts/compat-line.mjs
// Prints the compatibility line for the version in manifest.json and the server values in compat.json.
import { readFileSync } from "node:fs";
import { compatLine } from "./compat.mjs";

try {
  const { version } = JSON.parse(readFileSync("manifest.json", "utf8"));
  const { serverMin, serverPair } = JSON.parse(readFileSync("compat.json", "utf8"));
  console.log(compatLine(version, serverMin, serverPair));
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
