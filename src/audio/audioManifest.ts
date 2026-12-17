// Declarative audio asset manifest for Iron Reign (18 BGM tracks, 7 Ambience beds, 28 SFX/Stingers).
// All URLs resolve cleanly across root ("/"), subpath ("/ironreign/"), and relative ("./") Vite bases.

import type { AdaptiveAudioContext, AudioScene, PentatonicNoteName } from "./modalComposer";
import { describeActiveScore, normalizeAudioScene } from "./modalComposer";

export type BgmTrackId =
  | "title"
  | "map_spring"
  | "map_summer"
  | "map_autumn"
  | "map_winter"
  | "city_court"
  | "city_sect"
  | "city_port"
  | "city_frontier"
  | "city_dusk"
  | "duel"
  | "battle"
  | "rhetoric"
  | "inheritance"
  | "endgame_court"
  | "endgame_sect"
  | "endgame_merchant"
  | "endgame_outlaw";

export type BgmChapterId = "overture" | "realm" | "cities" | "conflict" | "finale";

export interface BgmTrackMeta {
  id: BgmTrackId;
  trackNumber: number;
  pieceKey: string;
  mode: PentatonicNoteName;
  ensembleKey: string;
  chapter: BgmChapterId;
  assetPath: string;
  nominalDurationSec: number;
  bpm: number;
  gainTrim: number;
  fadeSec: number;
  prefetchNext: ReadonlyArray<BgmTrackId>;
}

export type AmbienceId =
  | "steppe_wind"
  | "jiangnan_rain"
  | "mountain_pines"
  | "city_bustle"
  | "dusk_night"
  | "battle_field"
  | "duel_arena";

export interface AmbienceMeta {
  id: AmbienceId;
  assetPath: string;
  gainTrim: number;
}

export type CueName =
  | "seal_stamp"
  | "wood_clack"
  | "bamboo_tick"
  | "abacus"
  | "wine_cup"
  | "blade_clash"
  | "war_drum"
  | "alert"
  | "paper_unfurl"
  | "brush_stroke"
  | "guqin_pluck"
  | "gong_victory"
  | "xiao_defeat"
  | "fire_ignite"
  | "night_watch"
  | "requiem_bell"
  | "season_spring"
  | "season_summer"
  | "season_autumn"
  | "season_winter"
  // 8 newly introduced fine-grained cues
  | "finisher_impact"
  | "siege_ram"
  | "arrow_volley"
  | "march_hooves"
  | "coin_clink"
  | "stealth_step"
  | "page_turn"
  | "endgame_fanfare";

export interface SfxAssetMeta {
  id: CueName;
  assetPath: string;
  isStinger: boolean;
  gainTrim: number;
  reverbSend: number;
  duckMusic: boolean;
  jitter: boolean;
  maxConcurrent: number;
}

export const TITLE_THEME_ASSET_PATH = "audio/title_theme.mp3";

export function resolveAudioAssetUrl(relPath: string, baseOverride?: string): string {
  const rawBase =
    baseOverride ??
    (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ??
    "/";
  const base = rawBase.replace(/\/+$/, "");
  const clean = relPath.replace(/^\/+/, "");
  return `${base}/${clean}`;
}

export function resolveTitleThemeUrl(baseOverride?: string): string {
  return resolveAudioAssetUrl(TITLE_THEME_ASSET_PATH, baseOverride);
}

export const BGM_CATALOG: ReadonlyArray<BgmTrackMeta> = [
  {
    id: "title",
    trackNumber: 1,
    pieceKey: "piece.title",
    mode: "gong",
    ensembleKey: "ensemble.grand_yayue",
    chapter: "overture",
    assetPath: TITLE_THEME_ASSET_PATH,
    nominalDurationSec: 110,
    bpm: 88,
    gainTrim: 0.78,
    fadeSec: 1.4,
    prefetchNext: ["map_spring"],
  },
  {
    id: "map_spring",
    trackNumber: 2,
    pieceKey: "piece.map_spring",
    mode: "jue",
    ensembleKey: "ensemble.qin_xiao",
    chapter: "realm",
    assetPath: "audio/bgm/map_spring.mp3",
    nominalDurationSec: 78,
    bpm: 82,
    gainTrim: 0.74,
    fadeSec: 1.5,
    prefetchNext: ["city_court", "map_summer"],
  },
  {
    id: "map_summer",
    trackNumber: 3,
    pieceKey: "piece.map_summer",
    mode: "zhi",
    ensembleKey: "ensemble.jiangnan_silk",
    chapter: "realm",
    assetPath: "audio/bgm/map_summer.mp3",
    nominalDurationSec: 76,
    bpm: 96,
    gainTrim: 0.74,
    fadeSec: 1.5,
    prefetchNext: ["city_port", "map_autumn"],
  },
  {
    id: "map_autumn",
    trackNumber: 4,
    pieceKey: "piece.map_autumn",
    mode: "shang",
    ensembleKey: "ensemble.frontier_xiao",
    chapter: "realm",
    assetPath: "audio/bgm/map_autumn.mp3",
    nominalDurationSec: 80,
    bpm: 78,
    gainTrim: 0.74,
    fadeSec: 1.5,
    prefetchNext: ["city_frontier", "map_winter"],
  },
  {
    id: "map_winter",
    trackNumber: 5,
    pieceKey: "piece.map_winter",
    mode: "yu",
    ensembleKey: "ensemble.valley_harmonics",
    chapter: "realm",
    assetPath: "audio/bgm/map_winter.mp3",
    nominalDurationSec: 82,
    bpm: 64,
    gainTrim: 0.72,
    fadeSec: 1.6,
    prefetchNext: ["city_court", "map_spring"],
  },
  {
    id: "city_court",
    trackNumber: 6,
    pieceKey: "piece.city_court",
    mode: "gong",
    ensembleKey: "ensemble.imperial_bells",
    chapter: "cities",
    assetPath: "audio/bgm/city_court.mp3",
    nominalDurationSec: 78,
    bpm: 76,
    gainTrim: 0.72,
    fadeSec: 1.3,
    prefetchNext: ["city_dusk", "rhetoric"],
  },
  {
    id: "city_sect",
    trackNumber: 7,
    pieceKey: "piece.city_sect",
    mode: "jue",
    ensembleKey: "ensemble.valley_harmonics",
    chapter: "cities",
    assetPath: "audio/bgm/city_sect.mp3",
    nominalDurationSec: 80,
    bpm: 70,
    gainTrim: 0.72,
    fadeSec: 1.4,
    prefetchNext: ["duel", "city_dusk"],
  },
  {
    id: "city_port",
    trackNumber: 8,
    pieceKey: "piece.city_port",
    mode: "zhi",
    ensembleKey: "ensemble.jiangnan_silk",
    chapter: "cities",
    assetPath: "audio/bgm/city_port.mp3",
    nominalDurationSec: 74,
    bpm: 104,
    gainTrim: 0.72,
    fadeSec: 1.3,
    prefetchNext: ["city_dusk", "rhetoric"],
  },
  {
    id: "city_frontier",
    trackNumber: 9,
    pieceKey: "piece.city_frontier",
    mode: "shang",
    ensembleKey: "ensemble.frontier_xiao",
    chapter: "cities",
    assetPath: "audio/bgm/city_frontier.mp3",
    nominalDurationSec: 76,
    bpm: 92,
    gainTrim: 0.74,
    fadeSec: 1.2,
    prefetchNext: ["battle", "duel"],
  },
  {
    id: "city_dusk",
    trackNumber: 10,
    pieceKey: "piece.city_dusk",
    mode: "yu",
    ensembleKey: "ensemble.qin_xiao",
    chapter: "cities",
    assetPath: "audio/bgm/city_dusk.mp3",
    nominalDurationSec: 78,
    bpm: 66,
    gainTrim: 0.7,
    fadeSec: 1.6,
    prefetchNext: ["duel", "city_court"],
  },
  {
    id: "rhetoric",
    trackNumber: 11,
    pieceKey: "piece.rhetoric",
    mode: "shang",
    ensembleKey: "ensemble.solo_guqin",
    chapter: "conflict",
    assetPath: "audio/bgm/rhetoric.mp3",
    nominalDurationSec: 74,
    bpm: 86,
    gainTrim: 0.72,
    fadeSec: 1.0,
    prefetchNext: ["city_court"],
  },
  {
    id: "duel",
    trackNumber: 12,
    pieceKey: "piece.duel",
    mode: "yu",
    ensembleKey: "ensemble.pipa_bangu",
    chapter: "conflict",
    assetPath: "audio/bgm/duel.mp3",
    nominalDurationSec: 72,
    bpm: 132,
    gainTrim: 0.78,
    fadeSec: 0.65,
    prefetchNext: ["battle", "inheritance"],
  },
  {
    id: "battle",
    trackNumber: 13,
    pieceKey: "piece.battle",
    mode: "zhi",
    ensembleKey: "ensemble.drum_bianzhong",
    chapter: "conflict",
    assetPath: "audio/bgm/battle.mp3",
    nominalDurationSec: 84,
    bpm: 124,
    gainTrim: 0.8,
    fadeSec: 0.65,
    prefetchNext: ["duel", "inheritance"],
  },
  {
    id: "inheritance",
    trackNumber: 14,
    pieceKey: "piece.inheritance",
    mode: "yu",
    ensembleKey: "ensemble.elegy_xiao",
    chapter: "finale",
    assetPath: "audio/bgm/inheritance.mp3",
    nominalDurationSec: 80,
    bpm: 62,
    gainTrim: 0.74,
    fadeSec: 2.0,
    prefetchNext: ["map_spring"],
  },
  {
    id: "endgame_court",
    trackNumber: 15,
    pieceKey: "piece.endgame_court",
    mode: "gong",
    ensembleKey: "ensemble.grand_yayue",
    chapter: "finale",
    assetPath: "audio/bgm/endgame_court.mp3",
    nominalDurationSec: 84,
    bpm: 90,
    gainTrim: 0.8,
    fadeSec: 1.5,
    prefetchNext: ["title"],
  },
  {
    id: "endgame_sect",
    trackNumber: 16,
    pieceKey: "piece.endgame_sect",
    mode: "jue",
    ensembleKey: "ensemble.valley_harmonics",
    chapter: "finale",
    assetPath: "audio/bgm/endgame_sect.mp3",
    nominalDurationSec: 80,
    bpm: 80,
    gainTrim: 0.76,
    fadeSec: 1.5,
    prefetchNext: ["title"],
  },
  {
    id: "endgame_merchant",
    trackNumber: 17,
    pieceKey: "piece.endgame_merchant",
    mode: "zhi",
    ensembleKey: "ensemble.jiangnan_silk",
    chapter: "finale",
    assetPath: "audio/bgm/endgame_merchant.mp3",
    nominalDurationSec: 78,
    bpm: 106,
    gainTrim: 0.76,
    fadeSec: 1.5,
    prefetchNext: ["title"],
  },
  {
    id: "endgame_outlaw",
    trackNumber: 18,
    pieceKey: "piece.endgame_outlaw",
    mode: "zhi",
    ensembleKey: "ensemble.drum_bianzhong",
    chapter: "finale",
    assetPath: "audio/bgm/endgame_outlaw.mp3",
    nominalDurationSec: 80,
    bpm: 112,
    gainTrim: 0.78,
    fadeSec: 1.5,
    prefetchNext: ["title"],
  },
];

export const BGM_BY_ID: Record<BgmTrackId, BgmTrackMeta> = BGM_CATALOG.reduce(
  (acc, item) => {
    acc[item.id] = item;
    return acc;
  },
  {} as Record<BgmTrackId, BgmTrackMeta>
);

export function resolveBgmTrackId(ctx: AdaptiveAudioContext): BgmTrackId {
  const desc = describeActiveScore(ctx);
  const rawId = desc.pieceKey.replace(/^piece\./, "") as BgmTrackId;
  return rawId in BGM_BY_ID ? rawId : "title";
}

export const AMBIENCE_CATALOG: ReadonlyArray<AmbienceMeta> = [
  { id: "steppe_wind", assetPath: "audio/ambience/steppe_wind.mp3", gainTrim: 0.72 },
  { id: "jiangnan_rain", assetPath: "audio/ambience/jiangnan_rain.mp3", gainTrim: 0.74 },
  { id: "mountain_pines", assetPath: "audio/ambience/mountain_pines.mp3", gainTrim: 0.72 },
  { id: "city_bustle", assetPath: "audio/ambience/city_bustle.mp3", gainTrim: 0.68 },
  { id: "dusk_night", assetPath: "audio/ambience/dusk_night.mp3", gainTrim: 0.7 },
  { id: "battle_field", assetPath: "audio/ambience/battle_field.mp3", gainTrim: 0.8 },
  { id: "duel_arena", assetPath: "audio/ambience/duel_arena.mp3", gainTrim: 0.72 },
];

export const AMBIENCE_BY_ID: Record<AmbienceId, AmbienceMeta> = AMBIENCE_CATALOG.reduce(
  (acc, item) => {
    acc[item.id] = item;
    return acc;
  },
  {} as Record<AmbienceId, AmbienceMeta>
);

/**
 * Resolves the active environmental ambience loop for the current gameplay state.
 * Note: `battle` ("battle_field") and `duel` ("duel_arena") are strictly separated.
 * `title` and `endgame` stay clean (null) to keep the orchestral centerpiece pristine.
 */
export function resolveAmbienceForContext(ctx: AdaptiveAudioContext): AmbienceId | null {
  const scene: Exclude<AudioScene, "combat"> = normalizeAudioScene(ctx.scene);
  if (scene === "title" || scene === "endgame") {
    return null;
  }
  if (scene === "battle") {
    return "battle_field";
  }
  if (scene === "duel") {
    return "duel_arena";
  }
  if (scene === "rhetoric" || scene === "inheritance") {
    return "dusk_night";
  }
  if (scene === "city") {
    if (ctx.isDusk) return "dusk_night";
    if (ctx.locationType === "sect") return "mountain_pines";
    if (ctx.locationType === "pass" || ctx.locationType === "stronghold") return "steppe_wind";
    if (ctx.climateZone === "subtropical_river" && ctx.season !== "winter" && ctx.locationType !== "port") {
      return "jiangnan_rain";
    }
    return "city_bustle";
  }
  // Map scene: driven by regional climateZone & winter weather
  if (ctx.climateZone === "cold_steppe" || ctx.season === "winter") {
    return "steppe_wind";
  }
  if (ctx.climateZone === "subtropical_river") {
    return "jiangnan_rain";
  }
  if (ctx.climateZone === "mountain_basin" || ctx.climateZone === "coastal_hill") {
    return "mountain_pines";
  }
  return "mountain_pines";
}

export const SFX_CATALOG: Record<CueName, SfxAssetMeta> = {
  seal_stamp: {
    id: "seal_stamp",
    assetPath: "audio/sfx/seal_stamp.mp3",
    isStinger: false,
    gainTrim: 0.78,
    reverbSend: 0.14,
    duckMusic: true,
    jitter: false,
    maxConcurrent: 2,
  },
  wood_clack: {
    id: "wood_clack",
    assetPath: "audio/sfx/wood_clack.mp3",
    isStinger: false,
    gainTrim: 0.56,
    reverbSend: 0.06,
    duckMusic: false,
    jitter: true,
    maxConcurrent: 3,
  },
  bamboo_tick: {
    id: "bamboo_tick",
    assetPath: "audio/sfx/bamboo_tick.mp3",
    isStinger: false,
    gainTrim: 0.48,
    reverbSend: 0.04,
    duckMusic: false,
    jitter: true,
    maxConcurrent: 4,
  },
  abacus: {
    id: "abacus",
    assetPath: "audio/sfx/abacus.mp3",
    isStinger: false,
    gainTrim: 0.62,
    reverbSend: 0.08,
    duckMusic: false,
    jitter: true,
    maxConcurrent: 2,
  },
  wine_cup: {
    id: "wine_cup",
    assetPath: "audio/sfx/wine_cup.mp3",
    isStinger: false,
    gainTrim: 0.65,
    reverbSend: 0.22,
    duckMusic: false,
    jitter: false,
    maxConcurrent: 2,
  },
  blade_clash: {
    id: "blade_clash",
    assetPath: "audio/sfx/blade_clash.mp3",
    isStinger: false,
    gainTrim: 0.76,
    reverbSend: 0.16,
    duckMusic: false,
    jitter: true,
    maxConcurrent: 3,
  },
  war_drum: {
    id: "war_drum",
    assetPath: "audio/sfx/war_drum.mp3",
    isStinger: false,
    gainTrim: 0.84,
    reverbSend: 0.18,
    duckMusic: true,
    jitter: true,
    maxConcurrent: 2,
  },
  alert: {
    id: "alert",
    assetPath: "audio/sfx/alert.mp3",
    isStinger: false,
    gainTrim: 0.64,
    reverbSend: 0.14,
    duckMusic: false,
    jitter: false,
    maxConcurrent: 2,
  },
  paper_unfurl: {
    id: "paper_unfurl",
    assetPath: "audio/sfx/paper_unfurl.mp3",
    isStinger: false,
    gainTrim: 0.56,
    reverbSend: 0.08,
    duckMusic: false,
    jitter: true,
    maxConcurrent: 2,
  },
  brush_stroke: {
    id: "brush_stroke",
    assetPath: "audio/sfx/brush_stroke.mp3",
    isStinger: false,
    gainTrim: 0.54,
    reverbSend: 0.06,
    duckMusic: false,
    jitter: true,
    maxConcurrent: 2,
  },
  guqin_pluck: {
    id: "guqin_pluck",
    assetPath: "audio/sfx/guqin_pluck.mp3",
    isStinger: true,
    gainTrim: 0.72,
    reverbSend: 0.12,
    duckMusic: false,
    jitter: false,
    maxConcurrent: 2,
  },
  gong_victory: {
    id: "gong_victory",
    assetPath: "audio/sfx/gong_victory.mp3",
    isStinger: true,
    gainTrim: 0.88,
    reverbSend: 0.15,
    duckMusic: true,
    jitter: false,
    maxConcurrent: 1,
  },
  xiao_defeat: {
    id: "xiao_defeat",
    assetPath: "audio/sfx/xiao_defeat.mp3",
    isStinger: true,
    gainTrim: 0.8,
    reverbSend: 0.15,
    duckMusic: true,
    jitter: false,
    maxConcurrent: 1,
  },
  fire_ignite: {
    id: "fire_ignite",
    assetPath: "audio/sfx/fire_ignite.mp3",
    isStinger: false,
    gainTrim: 0.76,
    reverbSend: 0.15,
    duckMusic: false,
    jitter: true,
    maxConcurrent: 2,
  },
  night_watch: {
    id: "night_watch",
    assetPath: "audio/sfx/night_watch.mp3",
    isStinger: true,
    gainTrim: 0.74,
    reverbSend: 0.16,
    duckMusic: false,
    jitter: false,
    maxConcurrent: 1,
  },
  requiem_bell: {
    id: "requiem_bell",
    assetPath: "audio/sfx/requiem_bell.mp3",
    isStinger: true,
    gainTrim: 0.84,
    reverbSend: 0.18,
    duckMusic: true,
    jitter: false,
    maxConcurrent: 1,
  },
  season_spring: {
    id: "season_spring",
    assetPath: "audio/sfx/season_spring.mp3",
    isStinger: true,
    gainTrim: 0.76,
    reverbSend: 0.12,
    duckMusic: true,
    jitter: false,
    maxConcurrent: 1,
  },
  season_summer: {
    id: "season_summer",
    assetPath: "audio/sfx/season_summer.mp3",
    isStinger: true,
    gainTrim: 0.76,
    reverbSend: 0.12,
    duckMusic: true,
    jitter: false,
    maxConcurrent: 1,
  },
  season_autumn: {
    id: "season_autumn",
    assetPath: "audio/sfx/season_autumn.mp3",
    isStinger: true,
    gainTrim: 0.76,
    reverbSend: 0.12,
    duckMusic: true,
    jitter: false,
    maxConcurrent: 1,
  },
  season_winter: {
    id: "season_winter",
    assetPath: "audio/sfx/season_winter.mp3",
    isStinger: true,
    gainTrim: 0.76,
    reverbSend: 0.12,
    duckMusic: true,
    jitter: false,
    maxConcurrent: 1,
  },
  finisher_impact: {
    id: "finisher_impact",
    assetPath: "audio/sfx/finisher_impact.mp3",
    isStinger: false,
    gainTrim: 0.86,
    reverbSend: 0.2,
    duckMusic: true,
    jitter: false,
    maxConcurrent: 2,
  },
  siege_ram: {
    id: "siege_ram",
    assetPath: "audio/sfx/siege_ram.mp3",
    isStinger: false,
    gainTrim: 0.86,
    reverbSend: 0.2,
    duckMusic: true,
    jitter: true,
    maxConcurrent: 2,
  },
  arrow_volley: {
    id: "arrow_volley",
    assetPath: "audio/sfx/arrow_volley.mp3",
    isStinger: false,
    gainTrim: 0.78,
    reverbSend: 0.14,
    duckMusic: false,
    jitter: true,
    maxConcurrent: 2,
  },
  march_hooves: {
    id: "march_hooves",
    assetPath: "audio/sfx/march_hooves.mp3",
    isStinger: false,
    gainTrim: 0.72,
    reverbSend: 0.12,
    duckMusic: false,
    jitter: true,
    maxConcurrent: 2,
  },
  coin_clink: {
    id: "coin_clink",
    assetPath: "audio/sfx/coin_clink.mp3",
    isStinger: false,
    gainTrim: 0.64,
    reverbSend: 0.1,
    duckMusic: false,
    jitter: true,
    maxConcurrent: 3,
  },
  stealth_step: {
    id: "stealth_step",
    assetPath: "audio/sfx/stealth_step.mp3",
    isStinger: false,
    gainTrim: 0.62,
    reverbSend: 0.1,
    duckMusic: false,
    jitter: true,
    maxConcurrent: 2,
  },
  page_turn: {
    id: "page_turn",
    assetPath: "audio/sfx/page_turn.mp3",
    isStinger: false,
    gainTrim: 0.52,
    reverbSend: 0.06,
    duckMusic: false,
    jitter: true,
    maxConcurrent: 3,
  },
  endgame_fanfare: {
    id: "endgame_fanfare",
    assetPath: "audio/sfx/endgame_fanfare.mp3",
    isStinger: true,
    gainTrim: 0.9,
    reverbSend: 0.16,
    duckMusic: true,
    jitter: false,
    maxConcurrent: 1,
  },
};

export const ALL_CUE_NAMES: ReadonlyArray<CueName> = Object.keys(SFX_CATALOG) as CueName[];
