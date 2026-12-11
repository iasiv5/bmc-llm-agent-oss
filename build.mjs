import { build } from "esbuild";
import { readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

const buildTests = process.argv.includes("--test");

if (!buildTests) {
  await build({
    entryPoints: [{ in: "src/index.ts", out: "agent" }],
    outdir: "dist",
    entryNames: "[name]",
    outExtension: { ".js": ".mjs" },
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    sourcemap: false,
    minify: false,
    logLevel: "warning",
  });
} else {
  const testDir = "tests";
  const entries = existsSync(testDir)
    ? readdirSync(testDir)
        .filter((f) => f.endsWith(".test.ts"))
        .map((f) => join(testDir, f))
    : [];
  if (entries.length === 0) {
    console.error("[build --test] no tests/*.test.ts files found");
    process.exit(1);
  }
  await build({
    entryPoints: entries,
    outdir: "dist-test",
    entryNames: "[name]",
    outExtension: { ".js": ".mjs" },
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    sourcemap: false,
    minify: false,
    logLevel: "warning",
  });
}
