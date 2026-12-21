import { initReactI18next, useTranslation } from "react-i18next";
import {
  detectPreferredLocale,
  ensureLocaleLoaded,
  getLocale,
  i18nCore,
  isLocaleLoaded,
  LOCALE_AUTONYMS,
  normalizeLocale,
  preloadAllLocales,
  setLocale,
  setLocaleAsync,
  SUPPORTED_LOCALES,
  t,
  type AppLocale,
  type I18nNamespace,
} from "./core";

export const LOCALE_STORAGE_KEY = "ironreign:locale";

if (!(i18nCore as unknown as { __reactBound?: boolean }).__reactBound) {
  i18nCore.use(initReactI18next);
  i18nCore.on("languageChanged", (lng) => {
    syncDocumentMeta(normalizeLocale(lng));
  });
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

let initPromise: Promise<void> | null = null;

export function initAppI18n(): Promise<void> {
  if (!initPromise) {
    initPromise = (async () => {
      const initialLocale = resolveInitialLocale();
      try {
        await setLocaleAsync(initialLocale);
        syncDocumentMeta(getLocale());
      } catch (err) {
        console.error("[i18n] Failed to load initial locale, falling back to zh-CN:", initialLocale, err);
        syncDocumentMeta(getLocale());
      }
    })();
  }
  return initPromise;
}

export function setAppLanguage(locale: AppLocale): Promise<void> {
  const normalized = normalizeLocale(locale);
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, normalized);
    }
  } catch {
    // Ignore storage persistence errors.
  }
  if (isLocaleLoaded(normalized)) {
    setLocale(normalized);
    syncDocumentMeta(normalized);
    return Promise.resolve();
  }
  return setLocaleAsync(normalized)
    .then(() => {
      if (getLocale() === normalized) {
        syncDocumentMeta(normalized);
      }
    })
    .catch((err) => {
      console.error("[i18n] Failed to switch language:", normalized, err);
    });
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
  ensureLocaleLoaded,
  i18nCore as i18n,
  isLocaleLoaded,
  LOCALE_AUTONYMS,
  normalizeLocale,
  preloadAllLocales,
  setLocaleAsync,
  SUPPORTED_LOCALES,
  t,
  useTranslation,
  type AppLocale,
  type I18nNamespace,
};
