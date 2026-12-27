import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { defineConfig, type Connect, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const VALID_PACK_ID = /^[a-zA-Z0-9_-]{1,48}$/;

interface PackIndexEntry {
  id: string;
  name: string;
  version: string;
  source: "builtin" | "mod";
  manifestJson: string;
}

function scanPackDirectory(baseDir: string, source: "builtin" | "mod"): PackIndexEntry[] {
  if (!baseDir || !fs.existsSync(baseDir)) {
    return [];
  }
  const results: PackIndexEntry[] = [];
  for (const dirent of fs.readdirSync(baseDir, { withFileTypes: true })) {
    if (!dirent.isDirectory() || !VALID_PACK_ID.test(dirent.name)) {
      continue;
    }
    const manifestPath = path.join(baseDir, dirent.name, "manifest.json");
    if (!fs.existsSync(manifestPath)) {
      continue;
    }
    try {
      const manifestJson = fs.readFileSync(manifestPath, "utf-8");
      const parsed = JSON.parse(manifestJson) as { id?: string; name?: string; version?: string };
      const id = typeof parsed.id === "string" && VALID_PACK_ID.test(parsed.id) ? parsed.id : dirent.name;
      results.push({
        id,
        name: typeof parsed.name === "string" && parsed.name.trim() ? parsed.name : id,
        version: typeof parsed.version === "string" && parsed.version.trim() ? parsed.version : "0.1.0",
        source,
        manifestJson,
      });
    } catch {
      // Skip malformed manifests.
    }
  }
  results.sort((a, b) => a.id.localeCompare(b.id));
  return results;
}

function resolvePackRoot(baseDir: string, packId: string): string | null {
  if (!VALID_PACK_ID.test(packId) || !fs.existsSync(baseDir)) {
    return null;
  }
  const directDir = path.join(baseDir, packId);
  if (fs.existsSync(path.join(directDir, "manifest.json"))) {
    return directDir;
  }
  for (const dirent of fs.readdirSync(baseDir, { withFileTypes: true })) {
    if (!dirent.isDirectory() || !VALID_PACK_ID.test(dirent.name)) {
      continue;
    }
    const candidate = path.join(baseDir, dirent.name);
    const manifestPath = path.join(candidate, "manifest.json");
    if (!fs.existsSync(manifestPath)) {
      continue;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf-8")) as { id?: string };
      if (parsed.id === packId) {
        return candidate;
      }
    } catch {
      // Ignore malformed manifest.
    }
  }
  return null;
}

function listJsonFilesRecursive(rootDir: string, relDir = ""): string[] {
  const targetDir = relDir ? path.join(rootDir, relDir) : rootDir;
  if (!fs.existsSync(targetDir)) {
    return [];
  }
  const out: string[] = [];
  for (const dirent of fs.readdirSync(targetDir, { withFileTypes: true })) {
    const relPath = relDir ? `${relDir}/${dirent.name}` : dirent.name;
    if (dirent.isDirectory()) {
      out.push(...listJsonFilesRecursive(rootDir, relPath));
    } else if (dirent.isFile() && dirent.name.toLowerCase().endsWith(".json")) {
      out.push(relPath);
    }
  }
  out.sort();
  return out;
}

function safeServeFromRoot(rootDir: string, relPath: string, res: ServerResponse): void {
  const cleanRel = relPath.replace(/^\/+/, "");
  if (!cleanRel || cleanRel.includes("..") || cleanRel.includes("\\") || cleanRel.includes("\0")) {
    res.statusCode = 403;
    res.end("Forbidden");
    return;
  }
  const resolvedRoot = fs.realpathSync(rootDir);
  const fullPath = path.resolve(resolvedRoot, cleanRel);
  if (!fullPath.startsWith(resolvedRoot + path.sep) || !fs.existsSync(fullPath)) {
    res.statusCode = 404;
    res.end("Not found");
    return;
  }
  const realTarget = fs.realpathSync(fullPath);
  if (!realTarget.startsWith(resolvedRoot + path.sep) || !fs.statSync(realTarget).isFile()) {
    res.statusCode = 403;
    res.end("Forbidden");
    return;
  }
  const ext = path.extname(realTarget).toLowerCase();
  res.setHeader("Content-Type", ext === ".json" ? "application/json; charset=utf-8" : "application/octet-stream");
  res.end(fs.readFileSync(realTarget));
}

function copyDirSync(srcDir: string, destDir: string): void {
  if (!fs.existsSync(srcDir)) {
    return;
  }
  fs.mkdirSync(destDir, { recursive: true });
  for (const dirent of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (dirent.name === ".gitkeep") {
      continue;
    }
    const srcPath = path.join(srcDir, dirent.name);
    const destPath = path.join(destDir, dirent.name);
    if (dirent.isDirectory()) {
      copyDirSync(srcPath, destPath);
    } else if (dirent.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function mountPackAndModMiddleware(middlewares: Connect.Server, rootDir: string): void {
  const packsDir = path.resolve(rootDir, "packs");
  const getModsDir = () => {
    const envDir = process.env.IRONREIGN_MODS_DIR?.trim();
    return envDir ? path.resolve(envDir) : path.resolve(rootDir, "mods");
  };

  middlewares.use((req: IncomingMessage, res: ServerResponse, next: Connect.NextFunction) => {
    const rawUrl = req.url?.split("?")[0] ?? "/";
    if (rawUrl === "/packs/index.json") {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify(scanPackDirectory(packsDir, "builtin")));
      return;
    }
    if (rawUrl === "/mods/index.json") {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify(scanPackDirectory(getModsDir(), "mod")));
      return;
    }
    if (rawUrl.startsWith("/packs/")) {
      const rest = decodeURIComponent(rawUrl.slice("/packs/".length));
      const slash = rest.indexOf("/");
      if (slash <= 0) {
        res.statusCode = 404;
        res.end("Not found");
        return;
      }
      const packId = rest.slice(0, slash);
      const rel = rest.slice(slash + 1);
      const packRoot = resolvePackRoot(packsDir, packId);
      if (!packRoot) {
        res.statusCode = 404;
        res.end("Pack not found");
        return;
      }
      if (rel === "__files.json") {
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify(listJsonFilesRecursive(packRoot)));
        return;
      }
      safeServeFromRoot(packRoot, rel, res);
      return;
    }
    if (rawUrl.startsWith("/mods/")) {
      const rest = decodeURIComponent(rawUrl.slice("/mods/".length));
      const slash = rest.indexOf("/");
      if (slash <= 0) {
        res.statusCode = 404;
        res.end("Not found");
        return;
      }
      const packId = rest.slice(0, slash);
      const rel = rest.slice(slash + 1);
      const modRoot = resolvePackRoot(getModsDir(), packId);
      if (!modRoot) {
        res.statusCode = 404;
        res.end("Mod not found");
        return;
      }
      if (rel === "__files.json") {
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify(listJsonFilesRecursive(modRoot)));
        return;
      }
      safeServeFromRoot(modRoot, rel, res);
      return;
    }
    next();
  });
}

function ironReignPacksPlugin(): Plugin {
  const rootDir = __dirname;
  return {
    name: "ironreign-packs-and-mods",
    configureServer(server) {
      mountPackAndModMiddleware(server.middlewares, rootDir);
    },
    configurePreviewServer(server) {
      mountPackAndModMiddleware(server.middlewares, rootDir);
    },
    closeBundle() {
      const srcPacks = path.resolve(rootDir, "packs");
      const distPacks = path.resolve(rootDir, "dist", "packs");
      copyDirSync(srcPacks, distPacks);

      const builtinEntries = scanPackDirectory(srcPacks, "builtin");
      fs.mkdirSync(distPacks, { recursive: true });
      fs.writeFileSync(
        path.join(distPacks, "index.json"),
        JSON.stringify(builtinEntries, null, 2),
        "utf-8",
      );
      for (const entry of builtinEntries) {
        const packRoot = resolvePackRoot(srcPacks, entry.id);
        if (!packRoot) continue;
        const packDest = path.join(distPacks, entry.id);
        fs.mkdirSync(packDest, { recursive: true });
        fs.writeFileSync(
          path.join(packDest, "__files.json"),
          JSON.stringify(listJsonFilesRecursive(packRoot), null, 2),
          "utf-8",
        );
      }

      const distMods = path.resolve(rootDir, "dist", "mods");
      fs.mkdirSync(distMods, { recursive: true });
      fs.writeFileSync(path.join(distMods, "index.json"), "[]", "utf-8");
      fs.writeFileSync(path.join(rootDir, "dist", ".nojekyll"), "", "utf-8");
    },
  };
}

function resolveBuildMetadata(): { version: string; gitSha: string; buildTime: string } {
  const pkgPath = path.resolve(__dirname, "package.json");
  let version = "0.4.0";
  try {
    const parsed = JSON.parse(fs.readFileSync(pkgPath, "utf-8")) as { version?: string };
    if (typeof parsed.version === "string" && parsed.version.trim()) {
      version = parsed.version.trim();
    }
  } catch {
    // Fallback to default version
  }

  let gitSha = (process.env.VITE_GIT_SHA || process.env.GITHUB_SHA || "").trim().slice(0, 7);
  if (!gitSha) {
    try {
      gitSha = execSync("git rev-parse --short HEAD", { cwd: __dirname, encoding: "utf-8" }).trim();
    } catch {
      gitSha = "dev";
    }
  }

  const buildTime = new Date().toISOString().slice(0, 10);
  return { version, gitSha, buildTime };
}

const buildMeta = resolveBuildMetadata();

const SIM_CORE_CHUNK_PATTERN =
  /\/src\/sim\/(types|formulas|balanceConfig|economyLedger|rng|stateStore|characterStats|honorifics|dayinCanon|narrative|memoryGraph|packLoader|saveLoad|interpreter\/(schema|trigger|scope))\.ts$/;

function resolveManualChunk(id: string): string | undefined {
  const normalized = id.split(path.sep).join("/");
  if (normalized.includes("/node_modules/")) {
    if (/\/node_modules\/(react|react-dom|scheduler)\//.test(normalized)) {
      return "vendor-react";
    }
    return "vendor";
  }
  const localeMatch = /\/src\/i18n\/locales\/(zh-CN|zh-TW|ja|en)\//.exec(normalized);
  if (localeMatch) {
    return `i18n-${localeMatch[1]!.toLowerCase()}`;
  }
  if (normalized.includes("/src/i18n/")) {
    return "i18n-core";
  }
  if (SIM_CORE_CHUNK_PATTERN.test(normalized)) {
    return "sim-core";
  }
  if (normalized.includes("/src/sim/")) {
    return "sim";
  }
  if (normalized.includes("/src/ink/") || normalized.includes("/src/audio/")) {
    return "ink-audio";
  }
  if (
    /\/src\/ui\/components\/(BattleView|DuelView|RhetoricModal)\.tsx$/.test(normalized) ||
    normalized.includes("/src/ui/components/battle/")
  ) {
    return "ui-combat";
  }
  if (
    /\/src\/ui\/components\/(CityScrollView|CouncilModal|MarketModal)\.tsx$/.test(normalized) ||
    normalized.includes("/src/ui/components/city/")
  ) {
    return "ui-city";
  }
  return undefined;
}

export default defineConfig({
  base: process.env.VITE_BASE || "/",
  define: {
    __APP_VERSION__: JSON.stringify(buildMeta.version),
    __GIT_SHA__: JSON.stringify(buildMeta.gitSha),
    __BUILD_TIME__: JSON.stringify(buildMeta.buildTime),
  },
  plugins: [react(), ironReignPacksPlugin()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      output: {
        // QA-035: deterministic code-splitting so every emitted chunk stays < 500 kB
        // (vendor / per-locale i18n catalogs / sim engine / ink renderers / heavy UI views).
        manualChunks: resolveManualChunk,
      },
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});
