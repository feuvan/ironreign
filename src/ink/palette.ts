// Song-dynasty 5-tone ink palette, mineral pigments, vermilion seal,
// aged rice-paper surfaces, and smooth seasonal pigment interpolation.

import { t } from "../i18n/core";
import type { Season } from "../sim/types";

export interface RGB {
  r: number;
  g: number;
  b: number;
}

export const INK_TONES = {
  jiao: "#14110E", // 焦墨 — deepest charred pine-soot black
  nong: "#2B251F", // 浓墨 — thick dark ink for primary outlines
  zhong: "#4E463D", // 重墨 — medium-heavy ink for ridges & structures
  dan: "#84796B", // 淡墨 — light diluted ink for distant hills & wash
  qing: "#B8AE9E", // 清墨 — faintest mist ink for clouds & water ripples
} as const;

export const MINERAL_PIGMENTS = {
  shiqing: "#2E5B88", // 石青 — azurite mineral blue
  shilv: "#4B6D5B", // 石绿 — malachite mineral green
  zheshi: "#8E4B32", // 赭石 — burnt ochre / sienna
  tenghuang: "#C49A3E", // 藤黄 — gamboge yellow
  nijin: "#D8BE83", // 泥金 — muted gold leaf
  zhusha: "#B8312A", // 朱砂红 — vermilion seal cinnabar
  iceBlue: "#7CA8C2", // 冰蓝 — frozen winter river crossing highlight
} as const;

export const PAPER_SURFACES = {
  base: "#F3ECE0", // Aged Xuan / rice paper base
  aged: "#EAE0CE", // Slightly deeper aged paper margin
  warmEdge: "#DDD0B8", // Woodblock border shadow
  plaqueWood: "#5C4028", // Wooden plaque dark cedar
  plaqueText: "#F5EAD4", // Warm ivory ink on wooden plaque
  inkText: "#1F1C18", // High-contrast readable ink text
  mutedText: "#5B5146", // Secondary classical caption ink
} as const;

export interface SeasonPalette {
  season: Season;
  paperTint: string;
  atmosphereTint: string;
  foliagePrimary: string;
  foliageSecondary: string;
  waterTint: string;
  mountainWash: string;
  accentPigment: string;
  snowOpacity: number;
  rainOpacity: number;
}

export function getSeasonLabel(season: Season): string {
  return t(`common:season.palette.${season}`);
}

export const SEASON_PALETTES: Record<Season, SeasonPalette> = {
  spring: {
    season: "spring",
    paperTint: "#F3ECE0",
    atmosphereTint: "rgba(130, 168, 128, 0.08)",
    foliagePrimary: "#6A8E62", // 柳青
    foliageSecondary: "#9AB589",
    waterTint: "#5B848E",
    mountainWash: "#5E6E64",
    accentPigment: "#C87D82", // Subtle peach blossom
    snowOpacity: 0,
    rainOpacity: 0,
  },
  summer: {
    season: "summer",
    paperTint: "#EFE8DA",
    atmosphereTint: "rgba(56, 86, 80, 0.12)",
    foliagePrimary: "#3B6B52", // 石绿
    foliageSecondary: "#548269",
    waterTint: "#3E6B7E",
    mountainWash: "#3E544C",
    accentPigment: MINERAL_PIGMENTS.shiqing,
    snowOpacity: 0,
    rainOpacity: 0.55,
  },
  autumn: {
    season: "autumn",
    paperTint: "#F2E7D3",
    atmosphereTint: "rgba(178, 134, 60, 0.10)",
    foliagePrimary: "#B27435", // 赭金
    foliageSecondary: "#C89B48",
    waterTint: "#567079",
    mountainWash: "#6E5A49",
    accentPigment: MINERAL_PIGMENTS.zheshi,
    snowOpacity: 0,
    rainOpacity: 0,
  },
  winter: {
    season: "winter",
    paperTint: "#F6F2EA",
    atmosphereTint: "rgba(220, 228, 235, 0.18)",
    foliagePrimary: "#7C8285",
    foliageSecondary: "#B4B9BC",
    waterTint: "#7CA8C2",
    mountainWash: "#757A80",
    accentPigment: "#DCE5EC",
    snowOpacity: 0.72,
    rainOpacity: 0,
  },
};

export function parseHex(hex: string): RGB {
  const clean = hex.trim().replace(/^#/, "");
  if (clean.length === 3) {
    const r = parseInt(clean.charAt(0) + clean.charAt(0), 16);
    const g = parseInt(clean.charAt(1) + clean.charAt(1), 16);
    const b = parseInt(clean.charAt(2) + clean.charAt(2), 16);
    return {
      r: Number.isFinite(r) ? r : 120,
      g: Number.isFinite(g) ? g : 110,
      b: Number.isFinite(b) ? b : 95,
    };
  }
  if (clean.length >= 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return {
      r: Number.isFinite(r) ? r : 120,
      g: Number.isFinite(g) ? g : 110,
      b: Number.isFinite(b) ? b : 95,
    };
  }
  return { r: 120, g: 110, b: 95 };
}

export function rgbToHex(rgb: RGB): string {
  const clampByte = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  const toHex = (n: number) => clampByte(n).toString(16).padStart(2, "0");
  return `#${toHex(rgb.r)}${toHex(rgb.g)}${toHex(rgb.b)}`;
}

export function hexWithAlpha(hex: string, alpha: number): string {
  const { r, g, b } = parseHex(hex);
  const a = Math.max(0, Math.min(1, alpha));
  return `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`;
}

export function lerpColor(hexA: string, hexB: string, t: number): string {
  const k = Math.max(0, Math.min(1, t));
  const a = parseHex(hexA);
  const b = parseHex(hexB);
  return rgbToHex({
    r: a.r + (b.r - a.r) * k,
    g: a.g + (b.g - a.g) * k,
    b: a.b + (b.b - a.b) * k,
  });
}

export function getSeasonPalette(season: Season): SeasonPalette {
  return SEASON_PALETTES[season];
}

export function getNextSeason(season: Season): Season {
  switch (season) {
    case "spring":
      return "summer";
    case "summer":
      return "autumn";
    case "autumn":
      return "winter";
    case "winter":
      return "spring";
  }
}

export function getBlendedSeasonPalette(season: Season, dayOfSeasonProgress = 0): SeasonPalette {
  const cur = SEASON_PALETTES[season];
  if (dayOfSeasonProgress <= 0.72) {
    return cur;
  }
  const next = SEASON_PALETTES[getNextSeason(season)];
  const t = Math.max(0, Math.min(1, (dayOfSeasonProgress - 0.72) / 0.28));
  return {
    season: cur.season,
    paperTint: lerpColor(cur.paperTint, next.paperTint, t),
    atmosphereTint: cur.atmosphereTint,
    foliagePrimary: lerpColor(cur.foliagePrimary, next.foliagePrimary, t),
    foliageSecondary: lerpColor(cur.foliageSecondary, next.foliageSecondary, t),
    waterTint: lerpColor(cur.waterTint, next.waterTint, t),
    mountainWash: lerpColor(cur.mountainWash, next.mountainWash, t),
    accentPigment: lerpColor(cur.accentPigment, next.accentPigment, t),
    snowOpacity: cur.snowOpacity + (next.snowOpacity - cur.snowOpacity) * t,
    rainOpacity: cur.rainOpacity + (next.rainOpacity - cur.rainOpacity) * t,
  };
}
