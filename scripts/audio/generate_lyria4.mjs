#!/usr/bin/env node
// Batch Lyria-4 music & stinger asset generator via `gemini-api music -m lyria-4`.
// Supports --category bgm|stingers|all, --only id1,id2, --concurrency 3, --force, --dry-run.

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");
const PROMPTS_PATH = path.join(__dirname, "prompts.json");
const GEN_LOG_PATH = path.join(__dirname, "generation_log.json");

function loadDotEnv(envPath) {
  const env = { ...process.env };
  if (!fs.existsSync(envPath)) return env;
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const raw of lines) {
    let line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("export ")) line = line.slice(7).trim();
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    // Preserve already-exported process.env values (e.g. via `source .env`) and keep dots/symbols intact
    if (key && !env[key]) env[key] = val;
  }
  return env;
}

function loadGenerationLog() {
  if (!fs.existsSync(GEN_LOG_PATH)) {
    return { updatedAt: new Date().toISOString(), entries: {} };
  }
  try {
    return JSON.parse(fs.readFileSync(GEN_LOG_PATH, "utf8"));
  } catch {
    return { updatedAt: new Date().toISOString(), entries: {} };
  }
}

function saveGenerationLog(log) {
  log.updatedAt = new Date().toISOString();
  fs.writeFileSync(GEN_LOG_PATH, JSON.stringify(log, null, 2) + "\n", "utf8");
}

function parseArgs(argv) {
  const opts = {
    category: "all",
    only: null,
    concurrency: 1,
    delayMs: 2000,
    force: false,
    dryRun: false,
    model: "lyria-4",
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--category" && argv[i + 1]) opts.category = argv[++i];
    else if (a === "--only" && argv[i + 1]) {
      opts.only = new Set(argv[++i].split(",").map((s) => s.trim()).filter(Boolean));
    } else if (a === "--concurrency" && argv[i + 1]) {
      const requested = Number(argv[++i]) || 1;
      if (requested > 1) {
        throw new Error(
          "Concurrent gemini-api calls are forbidden to prevent rate-limit/TOS risk. Use --concurrency 1 (serial only)."
        );
      }
      opts.concurrency = 1;
    } else if (a === "--delay-ms" && argv[i + 1]) {
      opts.delayMs = Math.max(2000, Number(argv[++i]) || 2000);
    } else if (a === "--model" && argv[i + 1]) {
      opts.model = argv[++i];
    } else if (a === "--force") opts.force = true;
    else if (a === "--dry-run") opts.dryRun = true;
  }
  return opts;
}

function runGeminiMusic(promptText, outAbsPath, model, env, dryRun) {
  return new Promise((resolve, reject) => {
    const args = ["music", "-m", model, "--out", outAbsPath, promptText];
    if (dryRun) args.splice(1, 0, "--dry-run");
    const child = spawn("gemini-api", args, {
      cwd: ROOT,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve({ stdout: stdout.trim(), stderr: stderr.trim() });
      } else {
        reject(new Error(`gemini-api exit ${code}: ${(stderr || stdout).slice(0, 400)}`));
      }
    });
  });
}

async function generateOne(item, kind, sonicBible, opts, env, genLog) {
  const outAbs = path.resolve(ROOT, item.rawFile);
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });

  const fullPrompt = item.useExistingMaster
    ? item.prompt
    : kind === "bgm"
    ? `${sonicBible.mandatoryPrefix} ${item.prompt} ${sonicBible.mandatorySuffix}`
    : `${item.prompt} Clean acoustic studio recording, zero vocals, no singing.`;

  if (item.useExistingMaster && fs.existsSync(outAbs) && !opts.force) {
    console.log(`[SKIP-MASTER] ${kind}/${item.id} (existing master: ${item.rawFile})`);
    genLog.entries[`${kind}/${item.id}`] = {
      id: item.id,
      kind,
      model: opts.model,
      targetFile: item.targetFile,
      prompt: fullPrompt,
      source: "existing_master",
      recordedAt: new Date().toISOString(),
    };
    saveGenerationLog(genLog);
    return { id: item.id, status: "existing_master" };
  }

  if (!opts.force && fs.existsSync(outAbs) && fs.statSync(outAbs).size > 20_000) {
    console.log(`[SKIP-CACHED] ${kind}/${item.id} (${(fs.statSync(outAbs).size / 1024).toFixed(0)} KB)`);
    if (!genLog.entries[`${kind}/${item.id}`]) {
      genLog.entries[`${kind}/${item.id}`] = {
        id: item.id,
        kind,
        model: opts.model,
        targetFile: item.targetFile,
        prompt: fullPrompt,
        source: "cached",
        recordedAt: new Date().toISOString(),
      };
      saveGenerationLog(genLog);
    }
    return { id: item.id, status: "cached" };
  }

  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const t0 = Date.now();
    try {
      console.log(`[GEN ${attempt}/${maxAttempts}] ${kind}/${item.id} -> ${item.rawFile}`);
      const res = await runGeminiMusic(fullPrompt, outAbs, opts.model, env, opts.dryRun);
      if (opts.dryRun) {
        console.log(`  [DRY-RUN OK] ${item.id}`);
        return { id: item.id, status: "dry_run" };
      }
      if (!fs.existsSync(outAbs) || fs.statSync(outAbs).size < 10_000) {
        throw new Error(`Output missing or too small: ${res.stdout} ${res.stderr}`);
      }
      const sec = ((Date.now() - t0) / 1000).toFixed(1);
      const kb = (fs.statSync(outAbs).size / 1024).toFixed(0);
      console.log(`[OK] ${kind}/${item.id} (${kb} KB in ${sec}s)`);
      genLog.entries[`${kind}/${item.id}`] = {
        id: item.id,
        kind,
        model: opts.model,
        targetFile: item.targetFile,
        prompt: fullPrompt,
        rawSizeKb: Number(kb),
        elapsedSec: Number(sec),
        cliOutput: res.stdout.slice(0, 300),
        generatedAt: new Date().toISOString(),
      };
      saveGenerationLog(genLog);
      return { id: item.id, status: "generated", kb: Number(kb) };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[ERR ${attempt}/${maxAttempts}] ${kind}/${item.id}: ${msg}`);
      if (msg.includes("401") || msg.includes("UNAUTHENTICATED")) {
        throw err;
      }
      if (attempt < maxAttempts) {
        const waitMs = attempt * 4000;
        await new Promise((r) => setTimeout(r, waitMs));
      } else {
        throw err;
      }
    }
  }
}

async function runPool(tasks, concurrency, delayMs = 0) {
  const results = [];
  let cursor = 0;
  async function worker() {
    while (cursor < tasks.length) {
      const idx = cursor++;
      const res = await tasks[idx]();
      results[idx] = res;
      if (delayMs > 0 && res?.status === "generated" && cursor < tasks.length) {
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
  }
  const workers = Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

function assertNotAutomatedTestEnvironment() {
  const blockedEnvVars = [
    "CI",
    "GITHUB_ACTIONS",
    "VITEST",
    "VITEST_WORKER_ID",
    "JEST_WORKER_ID",
    "PLAYWRIGHT_TEST",
    "TEST_WORKER_INDEX",
  ];
  const hit = blockedEnvVars.find((k) => Boolean(process.env[k]));
  if (hit || process.env.NODE_ENV === "test") {
    throw new Error(
      `Refusing to invoke gemini-api inside automated test/CI environment (${hit || "NODE_ENV=test"}). Audio generation is strictly manual & serial only.`
    );
  }
}

async function main() {
  assertNotAutomatedTestEnvironment();
  const opts = parseArgs(process.argv.slice(2));
  const env = loadDotEnv(path.join(ROOT, ".env"));
  const cfg = JSON.parse(fs.readFileSync(PROMPTS_PATH, "utf8"));

  const queue = [];
  if (opts.category === "all" || opts.category === "bgm") {
    for (const item of cfg.bgm) {
      if (!opts.only || opts.only.has(item.id)) {
        queue.push({ kind: "bgm", item });
      }
    }
  }
  if (opts.category === "all" || opts.category === "stingers") {
    for (const item of cfg.stingers) {
      if (!opts.only || opts.only.has(item.id)) {
        queue.push({ kind: "stingers", item });
      }
    }
  }

  const genLog = loadGenerationLog();
  console.log(
    `Lyria-4 Generator: ${queue.length} item(s), model=${opts.model}, concurrency=${opts.concurrency}`
  );
  const results = await runPool(
    queue.map((q) => () => generateOne(q.item, q.kind, cfg.sonicBible, opts, env, genLog)),
    opts.concurrency,
    opts.delayMs
  );
  const summary = results.reduce((acc, r) => {
    acc[r.status] = (acc[r.status] || 0) + 1;
    return acc;
  }, {});
  console.log("Generation complete:", JSON.stringify(summary));
}

main().catch((err) => {
  console.error("FATAL:", err instanceof Error ? err.message : err);
  process.exit(1);
});
