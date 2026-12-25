// Pure deterministic effective-stat, effective-art, equipment-delta, travel-speed,
// rank-authority, and living-chronicle helpers.
// Zero imports from React, DOM, Canvas, Audio, or platform bridges.

import { evaluateItemEffectiveBudget, getBalanceConfig } from "./balanceConfig";
import { clamp, piecewiseLinear } from "./formulas";
import type {
  Character,
  CharacterArts,
  CharacterStats,
  ItemDef,
  WorldState,
} from "./types";

export const EQUIPMENT_MASTERY_SLOTS = ["weapon", "armor", "steed"] as const;
export type EquipmentMasterySlot = (typeof EQUIPMENT_MASTERY_SLOTS)[number];

const STAT_KEYS: ReadonlyArray<keyof CharacterStats> = [
  "martial",
  "command",
  "intellect",
  "politics",
  "charm",
];

const ART_KEYS: ReadonlyArray<keyof CharacterArts> = [
  "combat",
  "tactics",
  "commerce",
  "governance",
  "rhetoric",
  "stealth",
];

/**
 * Resolves the highest primary 5-axis stat on an equipment item, breaking ties
 * deterministically in order: martial > command > intellect > politics > charm.
 */
export function resolveEquipmentPrimaryStat(item: Pick<ItemDef, "statBonus">): keyof CharacterStats {
  let bestKey: keyof CharacterStats = "martial";
  let bestVal = -Infinity;
  const bonus = item.statBonus;
  if (bonus) {
    for (const k of STAT_KEYS) {
      const v = bonus[k];
      if (typeof v === "number" && Number.isFinite(v) && v > bestVal) {
        bestVal = v;
        bestKey = k;
      }
    }
  }
  return bestVal > -Infinity ? bestKey : "martial";
}

/**
 * Computes total attribute bonuses granted by equipment mastery stars (+1/+2/+3)
 * on currently equipped weapon, armor, and steed slots.
 */
export function getEquipmentMasteryBonus(
  state: WorldState,
  char: Character
): Partial<CharacterStats> {
  const mastery = char.equipmentMastery;
  if (!mastery) return {};
  const cfg = getBalanceConfig(state);
  const starBonuses = cfg.economy.sinks.temperAttrBonusByStar;
  const out: Partial<CharacterStats> = {};

  const slotItemIds: Record<EquipmentMasterySlot, string | undefined> = {
    weapon: char.equippedWeaponId,
    armor: char.equippedArmorId,
    steed: char.equippedSteedId,
  };

  for (const slot of EQUIPMENT_MASTERY_SLOTS) {
    const rawStar = mastery[slot];
    if (typeof rawStar !== "number" || rawStar < 1) continue;
    const itemId = slotItemIds[slot];
    if (!itemId) continue;
    const item = state.items[itemId];
    if (!item) continue;
    const starIdx = Math.round(clamp(rawStar, 1, 3)) - 1;
    const attrBonus = starBonuses[starIdx] ?? 0;
    if (attrBonus <= 0) continue;
    const primaryStat = resolveEquipmentPrimaryStat(item);
    out[primaryStat] = (out[primaryStat] ?? 0) + attrBonus;
  }

  return out;
}

function collectActiveBonusItems(state: WorldState, char: Character): ItemDef[] {
  const cfg = getBalanceConfig(state);
  const result: ItemDef[] = [];
  const seenIds = new Set<string>();

  const equippedIds = [char.equippedWeaponId, char.equippedArmorId, char.equippedSteedId];
  for (const id of equippedIds) {
    if (!id || seenIds.has(id)) continue;
    const def = state.items[id];
    if (def) {
      seenIds.add(id);
      result.push(def);
    }
  }

  // Passive treasures carried in inventory: rank by standardized EP10 effective budget first
  // so high-price zero-art relics never displace stronger Six-Arts relics.
  const passiveRelics: ItemDef[] = [];
  for (const id of char.treasures ?? []) {
    if (!id || seenIds.has(id)) continue;
    const def = state.items[id];
    if (def && def.kind === "treasure") {
      seenIds.add(id);
      passiveRelics.push(def);
    }
  }
  passiveRelics.sort(
    (a, b) =>
      b.tier - a.tier ||
      evaluateItemEffectiveBudget(b, cfg) - evaluateItemEffectiveBudget(a, cfg) ||
      b.basePrice - a.basePrice ||
      a.id.localeCompare(b.id)
  );
  for (const relic of passiveRelics.slice(0, cfg.progression.maxActivePassiveRelics)) {
    result.push(relic);
  }

  return result;
}

/**
 * Computes effective 5-axis stats including equipped weapon/armor/steed,
 * equipment mastery stars, carried passive treasures, and all active traits/scars/blessings.
 */
export function getEffectiveStats(state: WorldState, char: Character): CharacterStats {
  const cfg = getBalanceConfig(state);
  const out: CharacterStats = {
    martial: char.stats.martial,
    command: char.stats.command,
    intellect: char.stats.intellect,
    politics: char.stats.politics,
    charm: char.stats.charm,
  };

  for (const item of collectActiveBonusItems(state, char)) {
    if (!item.statBonus) continue;
    for (const k of STAT_KEYS) {
      const bonus = item.statBonus[k];
      if (typeof bonus === "number") {
        out[k] += bonus;
      }
    }
  }

  const masteryBonus = getEquipmentMasteryBonus(state, char);
  for (const k of STAT_KEYS) {
    const bonus = masteryBonus[k];
    if (typeof bonus === "number") {
      out[k] += bonus;
    }
  }

  for (const traitId of char.traits ?? []) {
    const trait = state.traits[traitId];
    if (!trait?.statMods) continue;
    for (const k of STAT_KEYS) {
      const mod = trait.statMods[k];
      if (typeof mod === "number") {
        out[k] += mod;
      }
    }
  }

  for (const k of STAT_KEYS) {
    out[k] = clamp(
      Math.round(out[k]),
      cfg.progression.statMin,
      cfg.progression.statEffectiveCap
    );
  }
  return out;
}

/**
 * Computes effective Six Arts levels (1..6) including equipment, passive treasures,
 * and active traits/scars/blessings.
 */
export function getEffectiveArts(state: WorldState, char: Character): CharacterArts {
  const cfg = getBalanceConfig(state);
  const out: CharacterArts = {
    combat: char.arts.combat,
    tactics: char.arts.tactics,
    commerce: char.arts.commerce,
    governance: char.arts.governance,
    rhetoric: char.arts.rhetoric,
    stealth: char.arts.stealth,
  };

  for (const item of collectActiveBonusItems(state, char)) {
    if (!item.artBonus) continue;
    for (const k of ART_KEYS) {
      const bonus = item.artBonus[k];
      if (typeof bonus === "number") {
        out[k] += bonus;
      }
    }
  }

  for (const traitId of char.traits ?? []) {
    const trait = state.traits[traitId];
    if (!trait?.artMods) continue;
    for (const k of ART_KEYS) {
      const mod = trait.artMods[k];
      if (typeof mod === "number") {
        out[k] += mod;
      }
    }
  }

  for (const k of ART_KEYS) {
    out[k] = clamp(
      Math.round(out[k]),
      cfg.progression.artMin,
      cfg.progression.artEffectiveCap
    );
  }
  return out;
}

/**
 * Returns the signed delta (effective - base) for every stat and art.
 */
export function getCharacterBonusDelta(
  state: WorldState,
  char: Character
): { stats: CharacterStats; arts: CharacterArts } {
  const effStats = getEffectiveStats(state, char);
  const effArts = getEffectiveArts(state, char);
  return {
    stats: {
      martial: effStats.martial - char.stats.martial,
      command: effStats.command - char.stats.command,
      intellect: effStats.intellect - char.stats.intellect,
      politics: effStats.politics - char.stats.politics,
      charm: effStats.charm - char.stats.charm,
    },
    arts: {
      combat: effArts.combat - char.arts.combat,
      tactics: effArts.tactics - char.arts.tactics,
      commerce: effArts.commerce - char.arts.commerce,
      governance: effArts.governance - char.arts.governance,
      rhetoric: effArts.rhetoric - char.arts.rhetoric,
      stealth: effArts.stealth - char.arts.stealth,
    },
  };
}

/**
 * Steed-driven map travel speed multiplier from unified BalanceConfig
 * (default Tier 1: 1.12x, Tier 2: 1.20x, Tier 3: 1.28x).
 */
export function getTravelSpeedMultiplier(state: WorldState, char: Character | undefined): number {
  if (!char?.equippedSteedId) return 1;
  const steed = state.items[char.equippedSteedId];
  if (!steed || steed.kind !== "steed") return 1;
  const cfg = getBalanceConfig(state);
  return Number(
    (
      cfg.progression.steedSpeedBase +
      clamp(steed.tier, 1, 4) * cfg.progression.steedSpeedPerTier
    ).toFixed(2)
  );
}

/**
 * Computes exact stat/art preview deltas if `char` equips (or acquires treasure) `itemId`.
 */
export function getEquipmentPreviewDelta(
  state: WorldState,
  char: Character,
  itemId: string
): { stats: Partial<CharacterStats>; arts: Partial<CharacterArts> } {
  const item = state.items[itemId];
  if (!item) return { stats: {}, arts: {} };

  const beforeStats = getEffectiveStats(state, char);
  const beforeArts = getEffectiveArts(state, char);

  const simulated: Character = {
    ...char,
    treasures: [...(char.treasures ?? [])],
  };
  if (item.kind === "weapon") {
    simulated.equippedWeaponId = item.id;
  } else if (item.kind === "armor") {
    simulated.equippedArmorId = item.id;
  } else if (item.kind === "steed") {
    simulated.equippedSteedId = item.id;
  } else if (item.kind === "treasure" && !simulated.treasures.includes(item.id)) {
    simulated.treasures.push(item.id);
  }

  const afterStats = getEffectiveStats(state, simulated);
  const afterArts = getEffectiveArts(state, simulated);

  const stats: Partial<CharacterStats> = {};
  const arts: Partial<CharacterArts> = {};
  for (const k of STAT_KEYS) {
    const d = afterStats[k] - beforeStats[k];
    if (d !== 0) stats[k] = d;
  }
  for (const k of ART_KEYS) {
    const d = afterArts[k] - beforeArts[k];
    if (d !== 0) arts[k] = d;
  }
  return { stats, arts };
}

/**
 * Checks whether a character holds a specific RankDefinition authority key
 * via either their primary track/rank or any concurrent cross-track title.
 */
export function hasRankAuthority(
  state: WorldState,
  char: Character | undefined,
  authority: string
): boolean {
  if (!char) return false;
  const trackDef = state.tracks[char.track];
  const rankDef = trackDef?.ranks.find((r) => r.rank === char.rank);
  if (rankDef?.authority?.includes(authority)) {
    return true;
  }
  // Check lower ranks in same track (higher rank inherits lower rank permissions)
  if (trackDef) {
    for (const r of trackDef.ranks) {
      if (r.rank <= char.rank && r.authority?.includes(authority)) {
        return true;
      }
    }
  }
  // Check concurrent cross-track titles
  for (const ct of char.concurrentTitles ?? []) {
    const ctTrack = state.tracks[ct.track];
    if (!ctTrack) continue;
    for (const r of ctTrack.ranks) {
      if (r.rank <= ct.rankEquivalent && r.authority?.includes(authority)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Appends a dated entry to the player's Living Chronicle (个人列传).
 */
export function appendChronicle(state: WorldState, text: string): void {
  const trimmed = text.trim();
  if (!trimmed) return;
  const last = state.chronicleLog[state.chronicleLog.length - 1];
  if (
    last &&
    last.year === state.year &&
    last.month === state.month &&
    last.day === state.day &&
    last.text === trimmed
  ) {
    return;
  }
  state.chronicleLog.push({
    year: state.year,
    month: state.month,
    day: state.day,
    text: trimmed,
  });
}

/**
 * Returns living traveling companions (max 2) following the player.
 */
export function getActiveCompanions(state: WorldState): Character[] {
  const ids = state.playerCompanions ?? [];
  const out: Character[] = [];
  for (const id of ids) {
    const c = state.characters[id];
    if (c && c.alive && c.id !== state.playerCharId) {
      out.push(c);
    }
  }
  return out;
}

export const SIX_ARTS_XP_THRESHOLDS = getBalanceConfig().progression.sixArtsXpThresholds;

export function getArtNextLevelXp(
  currentLevel: number,
  stateOrDays?: Pick<WorldState, "totalDays"> | number
): number {
  const cfg = getBalanceConfig(stateOrDays);
  const thresholds = cfg.progression.sixArtsXpThresholds;
  if (currentLevel >= cfg.progression.artBaseCap) {
    return thresholds[thresholds.length - 1] ?? 300;
  }
  return thresholds[clamp(Math.round(currentLevel) - 1, 0, thresholds.length - 1)] ?? 100;
}

/**
 * Evaluates the smooth piecewise-linear stat-gain probability curve for Six Arts training
 * (used by trainCharacterArt and the in-game Balance Codex curve preview).
 */
export function getTrainingStatGainChance(
  statValue: number,
  stateOrDays?: Pick<WorldState, "totalDays"> | number
): number {
  const cfg = getBalanceConfig(stateOrDays);
  return clamp(piecewiseLinear(statValue, cfg.progression.trainingGainCurveKnots), 0, 1);
}

/**
 * Unified progressive Six Arts XP progression (100 -> 150 -> 220 -> 300).
 * Eliminates the flat-100 threshold skip exploit across combat, trade, governance, rhetoric, tactics, and stealth.
 */
export function awardCharacterArtXp(
  state: WorldState,
  char: Character | undefined,
  art: keyof CharacterArts,
  xpDelta: number
): { leveledUp: boolean; levelsGained: number; newLevel: number; currentXp: number; nextReqXp: number } {
  const cfg = getBalanceConfig(state);
  const artMin = cfg.progression.artMin;
  const artMax = cfg.progression.artBaseCap;
  const thresholds = cfg.progression.sixArtsXpThresholds;
  const maxPool = thresholds[thresholds.length - 1] ?? 300;
  if (!char) {
    return {
      leveledUp: false,
      levelsGained: 0,
      newLevel: artMin,
      currentXp: 0,
      nextReqXp: thresholds[0] ?? 100,
    };
  }
  char.artXp = char.artXp ?? {};
  let curLv = clamp(Math.round(char.arts[art] ?? artMin), artMin, artMax);
  let pool = Math.max(0, Math.round((char.artXp[art] ?? 0) + xpDelta));
  let levelsGained = 0;

  while (curLv < artMax) {
    const req = getArtNextLevelXp(curLv, state);
    if (pool < req) break;
    pool -= req;
    curLv = clamp(curLv + 1, artMin, artMax);
    levelsGained += 1;
  }
  if (curLv >= artMax) {
    pool = Math.min(pool, maxPool);
  }
  char.arts[art] = curLv;
  char.artXp[art] = pool;
  return {
    leveledUp: levelsGained > 0,
    levelsGained,
    newLevel: curLv,
    currentXp: pool,
    nextReqXp: getArtNextLevelXp(curLv, state),
  };
}

/**
 * Resolves the active 2 inner arts for a character: honors explicit `equippedInnerArts`
 * first, then fills remaining slots up to 2 from learned `innerArts` sorted by Tier descending.
 */
export function getActiveInnerArtIds(state: WorldState, char: Character | undefined): string[] {
  if (!char) return [];
  const validLearned = Array.from(
    new Set((char.innerArts ?? []).filter((id) => Boolean(state.innerArts[id])))
  );
  if (validLearned.length <= 2 && (!char.equippedInnerArts || char.equippedInnerArts.length === 0)) {
    return validLearned
      .slice()
      .sort((a, b) => (state.innerArts[b]?.tier ?? 1) - (state.innerArts[a]?.tier ?? 1));
  }
  const chosen: string[] = [];
  for (const eqId of char.equippedInnerArts ?? []) {
    if (validLearned.includes(eqId) && !chosen.includes(eqId)) {
      chosen.push(eqId);
      if (chosen.length >= 2) return chosen;
    }
  }
  const remaining = validLearned
    .filter((id) => !chosen.includes(id))
    .sort(
      (a, b) =>
        (state.innerArts[b]?.tier ?? 1) - (state.innerArts[a]?.tier ?? 1) ||
        (state.innerArts[b]?.qiRegen ?? 0) - (state.innerArts[a]?.qiRegen ?? 0)
    );
  for (const remId of remaining) {
    if (chosen.length >= 2) break;
    chosen.push(remId);
  }
  return chosen;
}

export function toggleEquippedInnerArt(
  state: WorldState,
  charId: string,
  innerArtId: string
): { ok: boolean; activeIds: string[] } {
  const char = state.characters[charId];
  if (!char || !char.innerArts.includes(innerArtId) || !state.innerArts[innerArtId]) {
    return { ok: false, activeIds: getActiveInnerArtIds(state, char) };
  }
  const current = getActiveInnerArtIds(state, char);
  let next: string[];
  if (current.includes(innerArtId)) {
    if (current.length <= 1) {
      return { ok: true, activeIds: current };
    }
    next = current.filter((id) => id !== innerArtId);
  } else {
    next = [innerArtId, ...current].slice(0, 2);
  }
  char.equippedInnerArts = next;
  return { ok: true, activeIds: getActiveInnerArtIds(state, char) };
}
