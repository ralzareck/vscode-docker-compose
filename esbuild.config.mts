// @ts-check
import * as esbuild from "esbuild";

// Replaces the esbuild CLI invocation that used to live in the
// `bundle` script of package.json. Run with `npm run bundle`,
// or `npm run bundle:watch` for incremental rebuilds.

const watch = process.argv.includes("--watch");

const options: esbuild.BuildOptions = {
  entryPoints: ["src/extension.ts"],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  external: ["vscode"],
  sourcemap: "external",
  outfile: "dist/extension.cjs",
  logLevel: "info",
  alias: {
    "@src": "./src",
    "@test": "./test",
    "@root": "./",
  },
};

async function main() {
  console.log("\x1b[1;104m INFO \x1b[0m Starting bundle.");
  if (watch) {
    const context = await esbuild.context(options);
    await context.watch();
    console.log("\x1b[1;43m WATCH \x1b[0m Watching for changes...");
  } else {
    const result = await esbuild.build(options);
    if (result.warnings.length > 0) {
      console.warn("[esbuild] warnings:", result.warnings);
    }
    console.log(`\x1b[1;42m DONE \x1b[0m Bundled: ${options.outfile}.`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
