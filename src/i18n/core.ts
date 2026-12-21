import i18next, { type i18n as I18nInstance, type TOptions } from "i18next";

import zhCnCommon from "./locales/zh-CN/common.json" with { type: "json" };
import zhCnTitle from "./locales/zh-CN/title.json" with { type: "json" };
import zhCnMap from "./locales/zh-CN/map.json" with { type: "json" };
import zhCnCity from "./locales/zh-CN/city.json" with { type: "json" };
import zhCnCombat from "./locales/zh-CN/combat.json" with { type: "json" };
import zhCnSim from "./locales/zh-CN/sim.json" with { type: "json" };

export const SUPPORTED_LOCALES = ["zh-CN", "zh-TW", "ja", "en"] as const;
export type AppLocale = (typeof SUPPORTED_LOCALES)[number];

export const LOCALE_AUTONYMS: Record<AppLocale, string> = {
  "zh-CN": "简体中文",
  "zh-TW": "繁體中文",
  ja: "日本語",
  en: "English",
};

export const I18N_NAMESPACES = ["common", "title", "map", "city", "combat", "sim"] as const;
export type I18nNamespace = (typeof I18N_NAMESPACES)[number];

export type LocaleResourceBundle = Record<I18nNamespace, Record<string, unknown>>;

const zhCnResources: LocaleResourceBundle = {
  common: zhCnCommon,
  title: zhCnTitle,
  map: zhCnMap,
  city: zhCnCity,
  combat: zhCnCombat,
  sim: zhCnSim,
};

export const i18nResources: Record<AppLocale, Record<I18nNamespace, unknown>> = {
  "zh-CN": zhCnResources,
  "zh-TW": {} as Record<I18nNamespace, unknown>,
  ja: {} as Record<I18nNamespace, unknown>,
  en: {} as Record<I18nNamespace, unknown>,
};

export const i18nCore: I18nInstance = i18next.createInstance();

void i18nCore.init({
  lng: "zh-CN",
  fallbackLng: "zh-CN",
  supportedLngs: [...SUPPORTED_LOCALES],
  ns: [...I18N_NAMESPACES],
  defaultNS: "common",
  resources: {
    "zh-CN": zhCnResources,
  },
  interpolation: {
    escapeValue: false,
  },
  returnNull: false,
});

const loadedLocales = new Set<AppLocale>(["zh-CN"]);
const localeLoadPromises = new Map<AppLocale, Promise<void>>();
let localeSwitchSeq = 0;

async function loadLocaleBundle(
  locale: Exclude<AppLocale, "zh-CN">
): Promise<LocaleResourceBundle> {
  switch (locale) {
    case "zh-TW": {
      const [common, title, map, city, combat, sim] = await Promise.all([
        import("./locales/zh-TW/common.json"),
        import("./locales/zh-TW/title.json"),
        import("./locales/zh-TW/map.json"),
        import("./locales/zh-TW/city.json"),
        import("./locales/zh-TW/combat.json"),
        import("./locales/zh-TW/sim.json"),
      ]);
      return {
        common: common.default,
        title: title.default,
        map: map.default,
        city: city.default,
        combat: combat.default,
        sim: sim.default,
      };
    }
    case "ja": {
      const [common, title, map, city, combat, sim] = await Promise.all([
        import("./locales/ja/common.json"),
        import("./locales/ja/title.json"),
        import("./locales/ja/map.json"),
        import("./locales/ja/city.json"),
        import("./locales/ja/combat.json"),
        import("./locales/ja/sim.json"),
      ]);
      return {
        common: common.default,
        title: title.default,
        map: map.default,
        city: city.default,
        combat: combat.default,
        sim: sim.default,
      };
    }
    case "en": {
      const [common, title, map, city, combat, sim] = await Promise.all([
        import("./locales/en/common.json"),
        import("./locales/en/title.json"),
        import("./locales/en/map.json"),
        import("./locales/en/city.json"),
        import("./locales/en/combat.json"),
        import("./locales/en/sim.json"),
      ]);
      return {
        common: common.default,
        title: title.default,
        map: map.default,
        city: city.default,
        combat: combat.default,
        sim: sim.default,
      };
    }
  }
}

export function isLocaleLoaded(locale: AppLocale): boolean {
  return loadedLocales.has(normalizeLocale(locale));
}

export function ensureLocaleLoaded(locale: AppLocale): Promise<void> {
  const normalized = normalizeLocale(locale);
  if (normalized === "zh-CN" || loadedLocales.has(normalized)) {
    return Promise.resolve();
  }
  const existing = localeLoadPromises.get(normalized);
  if (existing) {
    return existing;
  }
  const promise = loadLocaleBundle(normalized)
    .then((bundle) => {
      for (const ns of I18N_NAMESPACES) {
        i18nResources[normalized][ns] = bundle[ns];
        i18nCore.addResourceBundle(normalized, ns, bundle[ns], true, true);
      }
      loadedLocales.add(normalized);
    })
    .finally(() => {
      localeLoadPromises.delete(normalized);
    });
  localeLoadPromises.set(normalized, promise);
  return promise;
}

export async function preloadAllLocales(): Promise<void> {
  await Promise.all(SUPPORTED_LOCALES.map((locale) => ensureLocaleLoaded(locale)));
}

export function normalizeLocale(input: string | null | undefined): AppLocale {
  if (!input) return "zh-CN";
  const lower = input.trim().toLowerCase().replace(/_/g, "-");
  if (lower.startsWith("ja")) return "ja";
  if (lower.startsWith("en")) return "en";
  if (
    lower === "zh-tw" ||
    lower === "zh-hk" ||
    lower === "zh-mo" ||
    lower.includes("hant")
  ) {
    return "zh-TW";
  }
  if (lower.startsWith("zh")) return "zh-CN";
  return "zh-CN";
}

/**
 * Pure locale resolver given an ordered list of preferred language tags (e.g. `navigator.languages`).
 */
export function detectPreferredLocale(candidates: readonly string[] | undefined): AppLocale {
  if (!candidates || candidates.length === 0) return "zh-CN";
  for (const tag of candidates) {
    const lower = tag.trim().toLowerCase().replace(/_/g, "-");
    if (!lower) continue;
    if (lower.startsWith("ja")) return "ja";
    if (lower.startsWith("en")) return "en";
    if (
      lower === "zh-tw" ||
      lower === "zh-hk" ||
      lower === "zh-mo" ||
      lower.includes("hant")
    ) {
      return "zh-TW";
    }
    if (lower.startsWith("zh")) return "zh-CN";
  }
  return "zh-CN";
}

export function getLocale(): AppLocale {
  return normalizeLocale(i18nCore.language);
}

export async function setLocaleAsync(locale: AppLocale): Promise<void> {
  const normalized = normalizeLocale(locale);
  const seq = ++localeSwitchSeq;
  await ensureLocaleLoaded(normalized);
  if (seq !== localeSwitchSeq) return;
  if (i18nCore.language !== normalized) {
    await i18nCore.changeLanguage(normalized);
  }
}

export function setLocale(locale: AppLocale): void {
  const normalized = normalizeLocale(locale);
  if (loadedLocales.has(normalized)) {
    localeSwitchSeq += 1;
    if (i18nCore.language !== normalized) {
      void i18nCore.changeLanguage(normalized);
    }
    return;
  }
  void setLocaleAsync(normalized).catch((err) => {
    console.error("[i18n] Failed to load locale:", normalized, err);
  });
}

/**
 * Pure translation helper safe for headless `src/sim/**` and Canvas `src/ink/**` modules.
 * Supports `"namespace:key.path"` syntax (e.g. `t("sim:time.restHealed", { healed: 25 })`).
 */
export function t(key: string, options?: TOptions): string {
  return options ? String(i18nCore.t(key, options)) : String(i18nCore.t(key));
}

// Preload all locale catalogs in Vitest so synchronous unit tests
// (`setLocale` / `i18nResources[locale]`) work without changing test callers.
// Vite folds `!import.meta.env.PROD` to `false` in production builds,
// tree-shaking this branch so non-zh-CN chunks remain strictly lazy.
if (import.meta.env && !import.meta.env.PROD && import.meta.env.VITEST) {
  await preloadAllLocales();
}

export {
  COMPOUND_SURNAMES,
  composeFullName,
  extractSurname,
  formatSurnameSeal,
  splitFullName,
  type SplitFullNameResult,
  type SurnameExtractOptions,
  type SurnameSealInfo,
  type SurnameSealLayout,
} from "./surnames";
