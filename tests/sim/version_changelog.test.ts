import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseChangelog } from "../../src/version";

const ROOT = path.resolve(__dirname, "../..");

describe("Versioning & CHANGELOG.md integrity", () => {
  it("keeps package.json, mygo.config.ts, main.go, and CHANGELOG.md in sync", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf-8")) as {
      version: string;
    };
    const mygoCfg = fs.readFileSync(path.join(ROOT, "mygo.config.ts"), "utf-8");
    const mainGo = fs.readFileSync(path.join(ROOT, "main.go"), "utf-8");
    const changelogMd = fs.readFileSync(path.join(ROOT, "CHANGELOG.md"), "utf-8");

    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(mygoCfg).toContain(`version: "${pkg.version}"`);
    expect(mainGo).toMatch(new RegExp(`(?:const|var)\\s+appVersion\\s*=\\s*"${pkg.version.replace(/\./g, "\\.")}"`));

    const parsed = parseChangelog(changelogMd);
    expect(parsed.length).toBeGreaterThanOrEqual(4);
    expect(parsed[0]?.version).toBe(pkg.version);
    expect(parsed[0]?.sections.length).toBeGreaterThan(0);
    expect(parsed[0]?.sections[0]?.items.length).toBeGreaterThan(0);
  });
});
