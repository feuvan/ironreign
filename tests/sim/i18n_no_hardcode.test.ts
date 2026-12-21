import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  detectPreferredLocale,
  ensureLocaleLoaded,
  getLocale,
  I18N_NAMESPACES,
  i18nResources,
  isLocaleLoaded,
  preloadAllLocales,
  setLocale,
  setLocaleAsync,
  SUPPORTED_LOCALES,
  t,
} from "../../src/i18n/core";

const ROOT = path.resolve(__dirname, "../..");
const SRC_DIR = path.join(ROOT, "src");

function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "i18n") continue; // Locale definitions & autonyms live here
      out.push(...collectSourceFiles(full));
    } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
      out.push(full);
    }
  }
  return out.sort();
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
}

function flattenLeaves(obj: unknown, prefix = ""): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (Array.isArray(obj) || typeof obj !== "object" || obj === null) {
    out[prefix] = obj;
    return out;
  }
  for (const [k, v] of Object.entries(obj)) {
    const next = prefix ? `${prefix}.${k}` : k;
    if (Array.isArray(v) || typeof v !== "object" || v === null) {
      out[next] = v;
    } else {
      Object.assign(out, flattenLeaves(v, next));
    }
  }
  return out;
}

function extractPlaceholders(value: unknown): string[] {
  if (typeof value !== "string") return [];
  const matches = value.match(/\{\{[^}]+\}\}/g) ?? [];
  return Array.from(new Set(matches)).sort();
}

describe("i18n Zero-Hardcode & 4-Locale Parity Guard", () => {
  it("forbids any hardcoded Han characters in non-comment runtime source code under src/** (excluding src/i18n/**)", () => {
    const files = collectSourceFiles(SRC_DIR);
    expect(files.length).toBeGreaterThanOrEqual(25);

    const violations: string[] = [];
    const hanRe = /\p{Script=Han}/u;

    for (const file of files) {
      const code = stripComments(fs.readFileSync(file, "utf8"));
      const lines = code.split(/\r?\n/);
      lines.forEach((line, idx) => {
        if (hanRe.test(line)) {
          violations.push(`${path.relative(ROOT, file)}:${idx + 1}: ${line.trim()}`);
        }
      });
    }

    expect(
      violations,
      `Found hardcoded CJK strings in source code:\n${violations.slice(0, 20).join("\n")}`
    ).toEqual([]);
  });

  it("maintains 100% key, array-length, and {{placeholder}} parity across zh-CN, zh-TW, ja, and en in all 6 namespaces", () => {
    for (const ns of I18N_NAMESPACES) {
      const baseLeaves = flattenLeaves(i18nResources["zh-CN"][ns]);
      const baseKeys = Object.keys(baseLeaves).sort();
      expect(baseKeys.length, `zh-CN/${ns}.json should not be empty`).toBeGreaterThan(0);

      for (const locale of SUPPORTED_LOCALES) {
        if (locale === "zh-CN") continue;
        const targetLeaves = flattenLeaves(i18nResources[locale][ns]);
        const targetKeys = Object.keys(targetLeaves).sort();

        const missing = baseKeys.filter((k) => !(k in targetLeaves));
        const extra = targetKeys.filter((k) => !(k in baseLeaves));
        expect(missing, `Missing keys in ${locale}/${ns}.json`).toEqual([]);
        expect(extra, `Extra keys in ${locale}/${ns}.json`).toEqual([]);

        for (const k of baseKeys) {
          const baseVal = baseLeaves[k];
          const targetVal = targetLeaves[k];

          if (Array.isArray(baseVal)) {
            expect(Array.isArray(targetVal), `${locale}/${ns}:${k} must be an array`).toBe(true);
            expect((targetVal as unknown[]).length, `${locale}/${ns}:${k} array length mismatch`).toBe(
              baseVal.length
            );
          } else {
            expect(typeof targetVal, `${locale}/${ns}:${k} must be string`).toBe("string");
            expect((targetVal as string).trim().length, `${locale}/${ns}:${k} must not be empty`).toBeGreaterThan(0);
            expect(
              extractPlaceholders(targetVal),
              `Placeholder mismatch at ${locale}/${ns}:${k}`
            ).toEqual(extractPlaceholders(baseVal));
          }
        }
      }
    }
  });

  it("auto-detects browser preferred locales accurately and supports runtime locale switching", () => {
    expect(detectPreferredLocale(["zh-TW", "zh-CN", "en"])).toBe("zh-TW");
    expect(detectPreferredLocale(["zh-HK"])).toBe("zh-TW");
    expect(detectPreferredLocale(["zh-Hant-TW"])).toBe("zh-TW");
    expect(detectPreferredLocale(["zh-CN", "en"])).toBe("zh-CN");
    expect(detectPreferredLocale(["ja-JP", "en-US"])).toBe("ja");
    expect(detectPreferredLocale(["en-US", "en"])).toBe("en");
    expect(detectPreferredLocale(["fr-FR"])).toBe("zh-CN");
    expect(detectPreferredLocale([])).toBe("zh-CN");

    const prev = getLocale();
    try {
      setLocale("en");
      expect(getLocale()).toBe("en");
      expect(t("common:app.documentTitle")).toContain("Iron Reign");

      setLocale("ja");
      expect(getLocale()).toBe("ja");
      expect(t("common:app.documentTitle").length).toBeGreaterThan(0);

      setLocale("zh-TW");
      expect(getLocale()).toBe("zh-TW");
      expect(t("common:app.documentTitle")).toContain("鐵血之治");

      setLocale("zh-CN");
      expect(getLocale()).toBe("zh-CN");
      expect(t("common:app.documentTitle")).toContain("铁血之治");
    } finally {
      setLocale(prev);
    }
  });

  it("ensures every static t(\"...\") key referenced in src/** resolves to a real string in all 4 locales", () => {
    const files = collectSourceFiles(SRC_DIR);
    const missing: string[] = [];

    const hasLeaf = (locale: (typeof SUPPORTED_LOCALES)[number], ns: string, keyPath: string) => {
      const nsDict = (i18nResources[locale] as Record<string, unknown>)[ns];
      if (!nsDict || typeof nsDict !== "object") return false;
      let cur: unknown = nsDict;
      for (const part of keyPath.split(".")) {
        if (cur && typeof cur === "object" && part in (cur as Record<string, unknown>)) {
          cur = (cur as Record<string, unknown>)[part];
        } else {
          return false;
        }
      }
      return typeof cur === "string";
    };

    for (const file of files) {
      const code = stripComments(fs.readFileSync(file, "utf8"));
      const nsMatch = code.match(/useTranslation\(\s*(?:\[\s*)?["'](\w+)["']/);
      const defaultNs = nsMatch ? nsMatch[1]! : "common";
      const re = /\bt\(\s*["']([a-zA-Z0-9_.:-]+)["']/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(code)) !== null) {
        const raw = m[1]!;
        let ns = defaultNs;
        let key = raw;
        if (raw.includes(":")) {
          const parts = raw.split(":");
          ns = parts[0]!;
          key = parts.slice(1).join(":");
        }
        for (const locale of SUPPORTED_LOCALES) {
          if (!hasLeaf(locale, ns, key)) {
            missing.push(`${path.relative(ROOT, file)}: [${locale}] missing ${ns}:${key}`);
          }
        }
      }
    }

    expect(
      missing,
      `Found unresolved static i18n keys:\n${missing.slice(0, 30).join("\n")}`
    ).toEqual([]);
  });

  it("keeps non-zh-CN locale catalogs lazy-loaded in src/i18n/core.ts and supports async locale switching", async () => {
    const coreSource = stripComments(
      fs.readFileSync(path.join(SRC_DIR, "i18n", "core.ts"), "utf8")
    );

    // Only zh-CN may be statically imported; zh-TW, ja, and en must stay strictly dynamic
    const staticNonZhCnImports = coreSource.match(
      /^\s*import\s+[^\n]*from\s+["']\.\/locales\/(zh-TW|ja|en)\/[^"']+["']/gm
    );
    expect(staticNonZhCnImports ?? []).toEqual([]);

    for (const ns of I18N_NAMESPACES) {
      expect(coreSource).toContain(`./locales/zh-CN/${ns}.json`);
      for (const lazyLocale of ["zh-TW", "ja", "en"] as const) {
        expect(coreSource).toContain(`import("./locales/${lazyLocale}/${ns}.json")`);
      }
    }

    await preloadAllLocales();
    for (const locale of SUPPORTED_LOCALES) {
      expect(isLocaleLoaded(locale)).toBe(true);
    }

    // Concurrent ensureLocaleLoaded calls resolve cleanly without errors
    await Promise.all(SUPPORTED_LOCALES.flatMap((l) => [ensureLocaleLoaded(l), ensureLocaleLoaded(l)]));

    const prev = getLocale();
    try {
      await setLocaleAsync("en");
      expect(getLocale()).toBe("en");
      expect(t("common:app.documentTitle")).toContain("Iron Reign");

      await setLocaleAsync("ja");
      expect(getLocale()).toBe("ja");
      expect(t("common:app.documentTitle").length).toBeGreaterThan(0);

      await setLocaleAsync("zh-TW");
      expect(getLocale()).toBe("zh-TW");
      expect(t("common:app.documentTitle")).toContain("鐵血之治");

      await setLocaleAsync("zh-CN");
      expect(getLocale()).toBe("zh-CN");
      expect(t("common:app.documentTitle")).toContain("铁血之治");
    } finally {
      await setLocaleAsync(prev);
    }
  });
});
