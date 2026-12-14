// Centralized Song-dynasty painted artwork loader & character portrait resolver.
// Presentation-layer only (zero coupling with src/sim/).

import type { Character, LocationType } from "../sim/types";

export type SceneArtKey =
  | "title_hero"
  | "kyushu_map"
  | "city_court"
  | "city_sect"
  | "city_port"
  | "city_outlaw"
  | "duel_arena"
  | "battle_field";

export type PortraitArtKey =
  | "shen_qingqiu"
  | "yue_yunfei"
  | "han_shuang"
  | "xiao_jingxuan"
  | "han_tieyi"
  | "lu_canghai"
  | "su_wanchun"
  | "zhou_jin"
  | "tuoba_xiong"
  | "shen_wanjin"
  | "gu_yunxi"
  | "shadow_blade";

export const ALL_PORTRAIT_KEYS: ReadonlyArray<PortraitArtKey> = [
  "shen_qingqiu",
  "yue_yunfei",
  "han_shuang",
  "xiao_jingxuan",
  "han_tieyi",
  "lu_canghai",
  "su_wanchun",
  "zhou_jin",
  "tuoba_xiong",
  "shen_wanjin",
  "gu_yunxi",
  "shadow_blade",
];

export const PORTRAIT_GENDER: Record<PortraitArtKey, "male" | "female"> = {
  shen_qingqiu: "male",
  yue_yunfei: "male",
  han_shuang: "female",
  xiao_jingxuan: "male",
  han_tieyi: "male",
  lu_canghai: "male",
  su_wanchun: "female",
  zhou_jin: "male",
  tuoba_xiong: "male",
  shen_wanjin: "male",
  gu_yunxi: "female",
  shadow_blade: "male",
};

export type AccessoryGenderScope = "any" | "male" | "female";

export const ACCESSORY_GENDER_RULE: Readonly<Record<string, AccessoryGenderScope>> = {
  "": "any",
  jade_pendant: "any",
  gold_hairpin: "female",
  scar_eyepatch: "any",
  eyepatch: "any",
  scar: "any",
  iron_mask: "any",
};

export function isAccessoryAllowedForGender(
  accessory: string | undefined,
  gender: "male" | "female"
): boolean {
  if (!accessory) return true;
  const rule = ACCESSORY_GENDER_RULE[accessory] ?? "any";
  return rule === "any" || rule === gender;
}

const PORTRAIT_KEY_SET = new Set<string>(ALL_PORTRAIT_KEYS);

const imageCache = new Map<string, HTMLImageElement>();
const loadListeners = new Set<(relPath: string) => void>();

export function artAssetUrl(relPath: string): string {
  const rawBase =
    (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? "/";
  const base = rawBase.replace(/\/+$/, "");
  const clean = relPath.replace(/^\/+/, "");
  return `${base}/art/${clean}`;
}

export function onArtAssetLoaded(listener: (relPath: string) => void): () => void {
  loadListeners.add(listener);
  return () => {
    loadListeners.delete(listener);
  };
}

function notifyLoaded(relPath: string): void {
  for (const fn of loadListeners) {
    try {
      fn(relPath);
    } catch {
      // Ignore individual subscriber errors.
    }
  }
}

export function getCachedArtImage(relPath: string): HTMLImageElement | null {
  if (typeof Image === "undefined") {
    return null;
  }
  const existing = imageCache.get(relPath);
  if (existing) {
    return existing.complete && existing.naturalWidth > 0 ? existing : null;
  }
  const img = new Image();
  img.decoding = "async";
  img.onload = () => notifyLoaded(relPath);
  img.onerror = () => {
    // Keep entry to avoid retry storm; caller falls back gracefully.
  };
  img.src = artAssetUrl(relPath);
  imageCache.set(relPath, img);
  return img.complete && img.naturalWidth > 0 ? img : null;
}

export function getSceneArt(key: SceneArtKey): HTMLImageElement | null {
  return getCachedArtImage(`${key}.jpg`);
}

export function getSceneArtUrl(key: SceneArtKey): string {
  return artAssetUrl(`${key}.jpg`);
}

export function resolveCityArtKey(locationType: LocationType): SceneArtKey {
  switch (locationType) {
    case "sect":
      return "city_sect";
    case "port":
      return "city_port";
    case "stronghold":
      return "city_outlaw";
    case "city":
    case "pass":
    case "ferry":
    default:
      return "city_court";
  }
}

const DIRECT_PORTRAIT_MAP: Record<string, PortraitArtKey> = {
  char_shen_qingqiu: "shen_qingqiu",
  char_yue_yunfei: "yue_yunfei",
  char_han_shuang: "han_shuang",
  char_xiao_jingxuan: "xiao_jingxuan",
  char_han_tieyi: "han_tieyi",
  char_lu_canghai: "lu_canghai",
  char_su_wanchun: "su_wanchun",
  char_zhou_jin: "zhou_jin",
  char_ba_daokui: "tuoba_xiong",
  char_tuoba_xiong: "tuoba_xiong",
  char_shen_wanjin: "shen_wanjin",
  char_gu_yunxi: "gu_yunxi",
};

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function resolvePortraitArtKey(char: Character): PortraitArtKey {
  const explicit = char.portraitGene?.portraitPreset;
  if (explicit && PORTRAIT_KEY_SET.has(explicit)) {
    const key = explicit as PortraitArtKey;
    if (PORTRAIT_GENDER[key] === char.gender) {
      return key;
    }
  }
  const direct = DIRECT_PORTRAIT_MAP[char.id];
  if (direct) return direct;

  const os = (char.portraitGene?.outfitStyle ?? "").toLowerCase();
  const h = hashStr(char.id + char.name);

  if (char.gender === "female") {
    if (os.includes("armor") || os.includes("general") || char.track === "court" || char.stats.martial >= 82) {
      return "han_shuang";
    }
    if (os.includes("merchant") || char.track === "merchant" || char.stats.charm >= 84) {
      return "gu_yunxi";
    }
    return h % 2 === 0 ? "su_wanchun" : "gu_yunxi";
  }

  // Male portraits matched by role, outfit, track, and age
  if (os.includes("shadow") || os.includes("assassin") || (char.track === "outlaw" && char.arts.stealth >= 3)) {
    return "shadow_blade";
  }
  if (char.track === "outlaw" || os.includes("outlaw")) {
    return char.stats.martial >= 80 && char.age >= 36 ? "tuoba_xiong" : "shadow_blade";
  }
  if (char.track === "merchant" || os.includes("merchant")) {
    return char.age >= 38 ? "shen_wanjin" : "zhou_jin";
  }
  if (char.track === "sect") {
    if (char.age >= 52) return "lu_canghai";
    if (char.stats.martial >= 86 && char.age >= 36) return "tuoba_xiong";
    return char.age <= 32 ? "shen_qingqiu" : "lu_canghai";
  }

  // Court track
  if (os.includes("chancellor") || os.includes("royal") || (char.stats.politics >= 82 && char.age >= 44)) {
    return "xiao_jingxuan";
  }
  if (char.age >= 45 && (char.stats.command >= 80 || os.includes("armor"))) {
    return "han_tieyi";
  }
  if (char.stats.intellect >= 84 && char.stats.martial < 84) {
    return "zhou_jin";
  }
  if (char.stats.martial >= 80 || char.stats.command >= 80 || os.includes("armor")) {
    return h % 2 === 0 ? "yue_yunfei" : "han_tieyi";
  }
  return char.age >= 42 ? "xiao_jingxuan" : "zhou_jin";
}

export function getPortraitArtUrl(char: Character): string {
  const key = resolvePortraitArtKey(char);
  return artAssetUrl(`portraits/${key}.jpg`);
}

export function getPortraitArtImage(char: Character): HTMLImageElement | null {
  const key = resolvePortraitArtKey(char);
  return getCachedArtImage(`portraits/${key}.jpg`);
}

export function preloadCoreArtwork(): void {
  const scenes: SceneArtKey[] = [
    "title_hero",
    "kyushu_map",
    "city_court",
    "city_sect",
    "city_port",
    "city_outlaw",
    "duel_arena",
    "battle_field",
  ];
  for (const s of scenes) {
    getSceneArt(s);
  }
  for (const p of ALL_PORTRAIT_KEYS) {
    getCachedArtImage(`portraits/${p}.jpg`);
  }
}
