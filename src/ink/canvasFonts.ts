// Locale-aware Canvas2D font stacks (QA-031).
// Canvas text cannot inherit CSS :lang() font fallbacks, so every ink renderer asks this
// module for a serif stack that prioritizes the glyph shapes of the active UI locale
// (e.g. Japanese shinjitai vs. Traditional vs. Simplified Chinese forms).

import { getLocale } from "../i18n/core";

const SERIF_STACKS: Record<string, string> = {
  ja: '"Hiragino Mincho ProN", "Yu Mincho", "Noto Serif CJK JP", "Noto Serif JP", serif',
  "zh-TW": '"Songti TC", "PMingLiU", "Noto Serif CJK TC", "Noto Serif TC", serif',
  en: '"Palatino Linotype", "Georgia", "Times New Roman", serif',
  "zh-CN": '"Songti SC", "STSong", "Noto Serif CJK SC", "Noto Serif SC", serif',
};

/** Returns the active locale's prioritized serif font-family stack for Canvas2D text. */
export function getCanvasSerifStack(locale?: string): string {
  let loc = locale;
  if (!loc) {
    try {
      loc = getLocale();
    } catch {
      loc = "zh-CN";
    }
  }
  return SERIF_STACKS[loc] ?? SERIF_STACKS["zh-CN"]!;
}

/**
 * Builds a complete Canvas2D `font` shorthand string, e.g. `canvasFont("700", 12)`
 * -> `700 12px "Songti SC", ... serif` for the active locale.
 */
export function canvasFont(weightOrStyle: string, sizePx: number, locale?: string): string {
  const prefix = weightOrStyle.trim();
  const size = Math.round(sizePx * 100) / 100;
  return `${prefix ? `${prefix} ` : ""}${size}px ${getCanvasSerifStack(locale)}`;
}
