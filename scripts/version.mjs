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

function extractChangelogDetails(version) {
  const cleanVer = version.replace(/^v/, "");
  const md = readText(FILES.changelog);
  const lines = md.split(/\r?\n/);
  const headerRe = new RegExp(`^## \\[${cleanVer.replace(/\./g, "\\.")}\\](?:\\s*-\\s*(.+))?$`);
  let startIdx = -1;
  let date = new Date().toISOString().slice(0, 10);
  for (let i = 0; i < lines.length; i += 1) {
    const m = lines[i].trim().match(headerRe);
    if (m) {
      startIdx = i + 1;
      if (m[1]) date = m[1].trim();
      break;
    }
  }
  if (startIdx === -1) return null;

  let endIdx = lines.length;
  let prevVersion = null;
  for (let i = startIdx; i < lines.length; i += 1) {
    const nextMatch = lines[i].trim().match(/^## \[([^\]]+)\]/);
    if (nextMatch) {
      endIdx = i;
      prevVersion = nextMatch[1].trim();
      break;
    }
  }

  let theme = null;
  let summary = null;
  const bodyLines = [];
  for (const raw of lines.slice(startIdx, endIdx)) {
    const themeMatch = raw.trim().match(/^<!--\s*theme:\s*(.+?)\s*-->$/);
    if (themeMatch) {
      theme = themeMatch[1];
      continue;
    }
    const summaryMatch = raw.trim().match(/^<!--\s*summary:\s*(.+?)\s*-->$/);
    if (summaryMatch) {
      summary = summaryMatch[1];
      continue;
    }
    bodyLines.push(raw);
  }

  const body = bodyLines.join("\n").trim();
  if (!body) return null;
  return { version: cleanVer, date, prevVersion, theme, summary, body };
}

function extractChangelogSection(version) {
  const details = extractChangelogDetails(version);
  return details ? details.body : null;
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
  const details = extractChangelogDetails(ver);
  if (!details) {
    console.error(`No CHANGELOG.md section found for version "${ver}"`);
    process.exit(1);
  }
  const tag = `v${details.version}`;
  const out = [];
  if (details.theme) {
    out.push(`## ${details.theme}`, "");
  }
  if (details.summary) {
    out.push(`> ${details.summary}`, ">");
  }
  out.push(
    `> **发布日期**：\`${details.date}\` · **在线试玩**：https://feuvan.github.io/ironreign`,
    "",
    details.body,
    "",
    "---",
    "",
    "### 试玩与安装包指南 / Play & Downloads",
    "- **在线试玩（Web Live Demo）**：https://feuvan.github.io/ironreign",
    `- **macOS 原生桌面版（Apple Silicon \`arm64\`）**：下载下方 \`IronReign-${tag}-darwin-arm64.zip\` 解压后运行 \`IronReign.app\`。若首次打开提示「无法验证开发者 / 已损坏」，请在终端执行 \`xattr -cr IronReign.app\` 后启动。`,
    `- **Web 离线静态包**：下载下方 \`ironreign-web-${tag}.tar.gz\`，解压至任意静态 HTTP 服务即可离线运行。`,
    ""
  );
  if (details.prevVersion) {
    out.push(
      `**完整提交变更 / Full Changelog**：https://github.com/feuvan/ironreign/compare/v${details.prevVersion}...${tag}`,
      ""
    );
  }
  process.stdout.write(`${out.join("\n")}\n`);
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
