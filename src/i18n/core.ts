import i18next, { type i18n as I18nInstance, type TOptions } from "i18next";

import zhCnCommon from "./locales/zh-CN/common.json" with { type: "json" };
import zhCnTitle from "./locales/zh-CN/title.json" with { type: "json" };
import zhCnMap from "./locales/zh-CN/map.json" with { type: "json" };
import zhCnCity from "./locales/zh-CN/city.json" with { type: "json" };
import zhCnCombat from "./locales/zh-CN/combat.json" with { type: "json" };
import zhCnSim from "./locales/zh-CN/sim.json" with { type: "json" };

import zhTwCommon from "./locales/zh-TW/common.json" with { type: "json" };
import zhTwTitle from "./locales/zh-TW/title.json" with { type: "json" };
import zhTwMap from "./locales/zh-TW/map.json" with { type: "json" };
import zhTwCity from "./locales/zh-TW/city.json" with { type: "json" };
import zhTwCombat from "./locales/zh-TW/combat.json" with { type: "json" };
import zhTwSim from "./locales/zh-TW/sim.json" with { type: "json" };

import jaCommon from "./locales/ja/common.json" with { type: "json" };
import jaTitle from "./locales/ja/title.json" with { type: "json" };
import jaMap from "./locales/ja/map.json" with { type: "json" };
import jaCity from "./locales/ja/city.json" with { type: "json" };
import jaCombat from "./locales/ja/combat.json" with { type: "json" };
import jaSim from "./locales/ja/sim.json" with { type: "json" };

import enCommon from "./locales/en/common.json" with { type: "json" };
import enTitle from "./locales/en/title.json" with { type: "json" };
import enMap from "./locales/en/map.json" with { type: "json" };
import enCity from "./locales/en/city.json" with { type: "json" };
import enCombat from "./locales/en/combat.json" with { type: "json" };
import enSim from "./locales/en/sim.json" with { type: "json" };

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

export const i18nResources = {
  "zh-CN": {
    common: zhCnCommon,
    title: zhCnTitle,
    map: zhCnMap,
    city: zhCnCity,
    combat: zhCnCombat,
    sim: zhCnSim,
  },
  "zh-TW": {
    common: zhTwCommon,
    title: zhTwTitle,
    map: zhTwMap,
    city: zhTwCity,
    combat: zhTwCombat,
    sim: zhTwSim,
  },
  ja: {
    common: jaCommon,
    title: jaTitle,
    map: jaMap,
    city: jaCity,
    combat: jaCombat,
    sim: jaSim,
  },
  en: {
    common: enCommon,
    title: enTitle,
    map: enMap,
    city: enCity,
    combat: enCombat,
    sim: enSim,
  },
} as const;

export const i18nCore: I18nInstance = i18next.createInstance();

void i18nCore.init({
  lng: "zh-CN",
  fallbackLng: "zh-CN",
  supportedLngs: [...SUPPORTED_LOCALES],
  ns: [...I18N_NAMESPACES],
  defaultNS: "common",
  resources: i18nResources,
  interpolation: {
    escapeValue: false,
  },
  returnNull: false,
});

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

export function setLocale(locale: AppLocale): void {
  const normalized = normalizeLocale(locale);
  if (i18nCore.language !== normalized) {
    void i18nCore.changeLanguage(normalized);
  }
}

/**
 * Pure translation helper safe for headless `src/sim/**` and Canvas `src/ink/**` modules.
 * Supports `"namespace:key.path"` syntax (e.g. `t("sim:time.restHealed", { healed: 25 })`).
 */
export function t(key: string, options?: TOptions): string {
  return options ? String(i18nCore.t(key, options)) : String(i18nCore.t(key));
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
