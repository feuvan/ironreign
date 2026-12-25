#!/usr/bin/env node
/**
 * Headless numerical balance CI gate & SVG/Markdown report generator for Iron Reign.
 *
 * Compiles scripts/balance/suiteRunner.ts & scripts/balance/reportGenerator.ts in memory
 * via existing project esbuild (zero extra npm dependencies, directly importing src/sim/*).
 *
 * Usage:
 *   node scripts/balance/run_balance_suite.mjs --mode=check
 *   node scripts/balance/run_balance_suite.mjs --mode=report
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");

function parseArgs(argv) {
  let mode = "check";
  let outDir = path.join(ROOT, "test-results/balance");
  for (const arg of argv) {
    if (arg.startsWith("--mode=")) {
      mode = arg.slice("--mode=".length).trim();
    } else if (arg.startsWith("--out=")) {
      outDir = path.resolve(ROOT, arg.slice("--out=".length).trim());
    }
  }
  if (mode !== "check" && mode !== "report") {
    throw new Error(`Unsupported --mode="${mode}". Expected "check" or "report".`);
  }
  return { mode, outDir };
}

async function loadCompiledBalanceModule() {
  const entrySource = `
    export { runBalanceSuite, formatDiagnosticsTable } from "./scripts/balance/suiteRunner.ts";
    export { writeBalanceReportArtifacts } from "./scripts/balance/reportGenerator.ts";
  `;
  const built = await build({
    stdin: {
      contents: entrySource,
      resolveDir: ROOT,
      loader: "ts",
    },
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    target: "node20",
    sourcemap: false,
    logLevel: "silent",
  });

  const code = built.outputFiles[0]?.text;
  if (!code) {
    throw new Error("esbuild produced empty output for balance suite");
  }
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`;
  return import(dataUrl);
}

async function main() {
  const { mode, outDir } = parseArgs(process.argv.slice(2));
  const mod = await loadCompiledBalanceModule();

  const result = mod.runBalanceSuite({ rootDir: ROOT });
  process.stdout.write(mod.formatDiagnosticsTable(result));

  if (mode === "report") {
    const artifacts = mod.writeBalanceReportArtifacts(result, outDir);
    process.stdout.write(
      `Balance report written to ${path.relative(ROOT, artifacts.outputDir)}/ ` +
        `(${artifacts.svgPaths.length} SVGs + balance_report.md + balance_metrics.json)\n`
    );
  }

  if (!result.passed) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error("[balance-suite] Fatal error:", err);
  process.exitCode = 1;
});
