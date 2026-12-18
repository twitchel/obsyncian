import esbuild from "esbuild";
import process from "process";
import builtins from "builtin-modules";

// "events" is bundled: Node builtins do not exist on Obsidian mobile.
const external = builtins.filter((name) => name !== "events");

const production = process.argv[2] === "production";

const context = await esbuild.context({
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: ["obsidian", "electron", ...external],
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
