import { initReactI18next, useTranslation } from "react-i18next";
import {
  detectPreferredLocale,
  getLocale,
  i18nCore,
  LOCALE_AUTONYMS,
  normalizeLocale,
  setLocale,
  SUPPORTED_LOCALES,
  t,
  type AppLocale,
  type I18nNamespace,
} from "./core";

export const LOCALE_STORAGE_KEY = "ironreign:locale";

if (!(i18nCore as unknown as { __reactBound?: boolean }).__reactBound) {
  i18nCore.use(initReactI18next);
  (i18nCore as unknown as { __reactBound?: boolean }).__reactBound = true;
}

export function readPersistedLocale(): AppLocale | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const saved = window.localStorage.getItem(LOCALE_STORAGE_KEY);
      if (saved) return normalizeLocale(saved);
    }
  } catch {
    // Ignore storage access errors in restricted webviews.
  }
  return null;
}

export function detectBrowserLocale(): AppLocale {
  if (typeof navigator === "undefined") return "zh-CN";
  const list =
    Array.isArray(navigator.languages) && navigator.languages.length > 0
      ? navigator.languages
      : navigator.language
      ? [navigator.language]
      : [];
  return detectPreferredLocale(list);
}

export function resolveInitialLocale(): AppLocale {
  return readPersistedLocale() ?? detectBrowserLocale();
}

function syncDocumentMeta(locale: AppLocale): void {
  if (typeof document === "undefined") return;
  document.documentElement.lang = locale;
  const titleText = t("common:app.documentTitle");
  if (titleText && titleText !== "app.documentTitle") {
    document.title = titleText;
  }
}

const initialLocale = resolveInitialLocale();
setLocale(initialLocale);
syncDocumentMeta(initialLocale);

i18nCore.on("languageChanged", (lng) => {
  syncDocumentMeta(normalizeLocale(lng));
});

export function setAppLanguage(locale: AppLocale): void {
  const normalized = normalizeLocale(locale);
  setLocale(normalized);
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, normalized);
    }
  } catch {
    // Ignore storage persistence errors.
  }
  syncDocumentMeta(normalized);
}

export function getAppLanguage(): AppLocale {
  return getLocale();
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

export {
  detectPreferredLocale,
  i18nCore as i18n,
  LOCALE_AUTONYMS,
  normalizeLocale,
  SUPPORTED_LOCALES,
  t,
  useTranslation,
  type AppLocale,
  type I18nNamespace,
};
