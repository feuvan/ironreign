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

/**
 * Canonical outfitStyle depicted in each of the 12 painted portraits.
 * Used to keep the Workshop "衣冠形制" selector 100% synchronized with portrait art.
 */
export const PORTRAIT_OUTFIT_STYLE: Record<PortraitArtKey, string> = {
  lu_canghai: "sect_robe",
  shen_qingqiu: "wandering_swordsman",
  xiao_jingxuan: "court_official",
  zhou_jin: "general_armor",
  yue_yunfei: "general_armor",
  han_tieyi: "general_armor",
  shen_wanjin: "merchant_silk",
  tuoba_xiong: "outlaw_leader",
  shadow_blade: "shadow_assassin",
  su_wanchun: "sect_robe",
  han_shuang: "general_armor",
  gu_yunxi: "merchant_silk",
};

export type AccessoryGenderScope = "any" | "male" | "female";

export const OUTFIT_GENDER_RULE: Readonly<Record<string, AccessoryGenderScope>> = {
  sect_robe: "any",
  wandering_swordsman: "male",
  court_official: "male",
  general_armor: "any",
  merchant_silk: "any",
  outlaw_leader: "male",
  shadow_assassin: "male",
};

export function isOutfitAllowedForGender(
  outfitStyle: string | undefined,
  gender: "male" | "female"
): boolean {
  if (!outfitStyle) return true;
  const rule = OUTFIT_GENDER_RULE[outfitStyle] ?? "any";
  return rule === "any" || rule === gender;
}

export function normalizeOutfitForGender(
  outfitStyle: string | undefined,
  gender: "male" | "female"
): string {
  const current = outfitStyle || (gender === "female" ? "sect_robe" : "wandering_swordsman");
  if (isOutfitAllowedForGender(current, gender)) return current;
  if (gender === "female") {
    const os = current.toLowerCase();
    if (os.includes("armor") || os.includes("general") || os.includes("outlaw")) {
      return "general_armor";
    }
    if (os.includes("merchant") || os.includes("silk") || os.includes("official") || os.includes("court")) {
      return "merchant_silk";
    }
    return "sect_robe";
  }
  return current;
}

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
  const age = char.age ?? 25;
  const martial = char.stats?.martial ?? 50;
  const command = char.stats?.command ?? 50;
  const intellect = char.stats?.intellect ?? 50;
  const politics = char.stats?.politics ?? 50;
  const charm = char.stats?.charm ?? 50;
  const stealth = char.arts?.stealth ?? 1;
  const h = hashStr((char.id ?? "") + (char.name ?? ""));

  if (char.gender === "female") {
    // 1. Explicit outfitStyle takes priority over track so attire chips always match portrait art
    if (
      os.includes("armor") ||
      os.includes("general") ||
      os.includes("martial") ||
      os.includes("outlaw")
    ) {
      return "han_shuang";
    }
    if (
      os.includes("merchant") ||
      os.includes("silk") ||
      os.includes("official") ||
      os.includes("court") ||
      os.includes("royal")
    ) {
      return "gu_yunxi";
    }
    if (
      os.includes("sect") ||
      os.includes("robe") ||
      os.includes("apothecary") ||
      os.includes("swordsman") ||
      os.includes("shadow")
    ) {
      return "su_wanchun";
    }
    // 2. Track / stat fallback
    if (char.track === "court" || martial >= 82) {
      return "han_shuang";
    }
    if (char.track === "merchant" || charm >= 84) {
      return "gu_yunxi";
    }
    return h % 2 === 0 ? "su_wanchun" : "gu_yunxi";
  }

  // Male portraits: 1. Explicit outfitStyle ALWAYS matches its exact painted attire
  if (os.includes("shadow") || os.includes("assassin")) {
    return "shadow_blade";
  }
  if (os.includes("outlaw")) {
    return "tuoba_xiong";
  }
  if (os.includes("merchant") || os.includes("silk")) {
    return "shen_wanjin";
  }
  if (os.includes("armor") || os.includes("general")) {
    if (os === "court_general" && intellect >= 84 && martial < 80) {
      return "zhou_jin";
    }
    return age >= 45 ? "han_tieyi" : "yue_yunfei";
  }
  if (os.includes("official") || os.includes("chancellor") || os.includes("royal")) {
    return "xiao_jingxuan";
  }
  if (os.includes("scholar")) {
    return "zhou_jin";
  }
  if (
    os.includes("swordsman") ||
    os.includes("warrior") ||
    os.includes("knight") ||
    os.includes("wanderer")
  ) {
    return "shen_qingqiu";
  }
  if (
    os.includes("sect") ||
    os.includes("taoist") ||
    os.includes("apothecary") ||
    os.includes("robe")
  ) {
    return "lu_canghai";
  }

  // 2. Track / stat / age fallback when outfitStyle is unrecognized
  if (char.track === "outlaw") {
    return stealth >= 3 ? "shadow_blade" : "tuoba_xiong";
  }
  if (char.track === "merchant") {
    return "shen_wanjin";
  }
  if (char.track === "sect") {
    return age <= 32 ? "shen_qingqiu" : "lu_canghai";
  }

  // Court track fallback
  if (politics >= 82 && age >= 40) {
    return "xiao_jingxuan";
  }
  if (intellect >= 84 && martial < 84) {
    return "zhou_jin";
  }
  if (martial >= 80 || command >= 80) {
    return age >= 45 ? "han_tieyi" : "yue_yunfei";
  }
  return age >= 42 ? "xiao_jingxuan" : "zhou_jin";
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
