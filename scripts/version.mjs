#!/usr/bin/env node
/**
 * Version synchronization, validation, bump, and release-notes extraction tool
 * for Iron Reign (铁血之治).
 *
 * Usage:
 *   node scripts/version.mjs --check
 *   node scripts/version.mjs --bump patch|minor|major|<x.y.z>
 *   node scripts/version.mjs --extract-notes <version>
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/;

const FILES = {
  pkg: path.join(ROOT, "package.json"),
  pkgLock: path.join(ROOT, "package-lock.json"),
  mygoConfig: path.join(ROOT, "mygo.config.ts"),
  mainGo: path.join(ROOT, "main.go"),
  changelog: path.join(ROOT, "CHANGELOG.md"),
};

function readText(filePath) {
  return fs.readFileSync(filePath, "utf-8");
}

function getPackageVersion() {
  const pkg = JSON.parse(readText(FILES.pkg));
  return pkg.version;
}

function getMygoConfigVersion() {
  const txt = readText(FILES.mygoConfig);
  const m = txt.match(/version:\s*"([^"]+)"/);
  return m ? m[1] : null;
}

function getMainGoVersion() {
  const txt = readText(FILES.mainGo);
  const m = txt.match(/(?:const|var)\s+appVersion\s*=\s*"([^"]+)"/);
  return m ? m[1] : null;
}

function extractChangelogSection(version) {
  const cleanVer = version.replace(/^v/, "");
  const md = readText(FILES.changelog);
  const lines = md.split(/\r?\n/);
  const headerRe = new RegExp(`^## \\[${cleanVer.replace(/\./g, "\\.")}\\](?:\\s*-\\s*(.+))?$`);
  let startIdx = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (headerRe.test(lines[i].trim())) {
      startIdx = i + 1;
      break;
    }
  }
  if (startIdx === -1) return null;

  let endIdx = lines.length;
  for (let i = startIdx; i < lines.length; i += 1) {
    if (/^## \[/.test(lines[i].trim())) {
      endIdx = i;
      break;
    }
  }
  return lines.slice(startIdx, endIdx).join("\n").trim();
}

function bumpSemver(current, spec) {
  if (SEMVER_RE.test(spec)) return spec;
  const m = current.match(SEMVER_RE);
  if (!m) {
    throw new Error(`Invalid current version "${current}"`);
  }
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const patch = Number(m[3]);
  if (spec === "major") return `${major + 1}.0.0`;
  if (spec === "minor") return `${major}.${minor + 1}.0`;
  if (spec === "patch") return `${major}.${minor}.${patch + 1}`;
  throw new Error(`Unsupported bump target "${spec}". Use patch|minor|major|<x.y.z>.`);
}

function cmdCheck(expectedTag) {
  const pkgVer = getPackageVersion();
  const mygoVer = getMygoConfigVersion();
  const goVer = getMainGoVersion();
  const errors = [];

  if (!SEMVER_RE.test(pkgVer)) {
    errors.push(`package.json version "${pkgVer}" is not valid semver`);
  }
  if (mygoVer !== pkgVer) {
    errors.push(`mygo.config.ts version (${mygoVer}) !== package.json (${pkgVer})`);
  }
  if (goVer !== pkgVer) {
    errors.push(`main.go appVersion (${goVer}) !== package.json (${pkgVer})`);
  }
  if (expectedTag) {
    const cleanTag = expectedTag.replace(/^refs\/tags\//, "").replace(/^v/, "");
    if (cleanTag !== pkgVer) {
      errors.push(`Tag version (${cleanTag}) !== package.json (${pkgVer})`);
    }
  }
  const notes = extractChangelogSection(pkgVer);
  if (!notes) {
    errors.push(`CHANGELOG.md is missing a "## [${pkgVer}]" section`);
  }

  if (errors.length > 0) {
    console.error("Version parity check FAILED:");
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  console.log(`Version parity OK: v${pkgVer} (package.json, mygo.config.ts, main.go, CHANGELOG.md)`);
}

function cmdBump(spec) {
  const current = getPackageVersion();
  const next = bumpSemver(current, spec);
  const today = new Date().toISOString().slice(0, 10);

  // 1. package.json
  const pkgRaw = readText(FILES.pkg);
  const pkgObj = JSON.parse(pkgRaw);
  pkgObj.version = next;
  fs.writeFileSync(FILES.pkg, `${JSON.stringify(pkgObj, null, 2)}\n`, "utf-8");

  // 2. package-lock.json (keep root version in sync if present)
  if (fs.existsSync(FILES.pkgLock)) {
    const lockObj = JSON.parse(readText(FILES.pkgLock));
    lockObj.version = next;
    if (lockObj.packages && lockObj.packages[""]) {
      lockObj.packages[""].version = next;
    }
    fs.writeFileSync(FILES.pkgLock, `${JSON.stringify(lockObj, null, 2)}\n`, "utf-8");
  }

  // 3. mygo.config.ts
  const mygoTxt = readText(FILES.mygoConfig);
  const mygoNext = mygoTxt.replace(/version:\s*"[^"]+"/, `version: "${next}"`);
  fs.writeFileSync(FILES.mygoConfig, mygoNext, "utf-8");

  // 4. main.go
  const goTxt = readText(FILES.mainGo);
  const goNext = goTxt.replace(
    /((?:const|var)\s+appVersion\s*=\s*)"[^"]+"/,
    `$1"${next}"`
  );
  fs.writeFileSync(FILES.mainGo, goNext, "utf-8");

  // 5. CHANGELOG.md — scaffold entry if missing
  if (!extractChangelogSection(next)) {
    const cl = readText(FILES.changelog);
    const marker = "\n## [";
    const idx = cl.indexOf(marker);
    const scaffold = `\n## [${next}] - ${today}\n\n### 新增\n- 待补充本版本更新内容。\n`;
    const updated =
      idx >= 0 ? `${cl.slice(0, idx)}${scaffold}${cl.slice(idx)}` : `${cl.trimEnd()}\n${scaffold}`;
    fs.writeFileSync(FILES.changelog, updated, "utf-8");
  }

  console.log(`Bumped Iron Reign version: ${current} -> ${next}`);
  console.log(`Next steps: edit CHANGELOG.md for [${next}], commit, tag v${next}, and push.`);
}

function cmdExtractNotes(versionArg) {
  const ver = versionArg || getPackageVersion();
  const notes = extractChangelogSection(ver);
  if (!notes) {
    console.error(`No CHANGELOG.md section found for version "${ver}"`);
    process.exit(1);
  }
  process.stdout.write(`${notes}\n`);
}

const args = process.argv.slice(2);
if (args[0] === "--check") {
  cmdCheck(args[1]);
} else if (args[0] === "--bump" && args[1]) {
  cmdBump(args[1]);
} else if (args[0] === "--extract-notes") {
  cmdExtractNotes(args[1]);
} else {
  console.error("Usage: node scripts/version.mjs [--check [tag] | --bump patch|minor|major|<x.y.z> | --extract-notes [version]]");
  process.exit(1);
}
