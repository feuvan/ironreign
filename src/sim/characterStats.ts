// Pure deterministic effective-stat, effective-art, equipment-delta, travel-speed,
// rank-authority, and living-chronicle helpers.
// Zero imports from React, DOM, Canvas, Audio, or platform bridges.

import type {
  Character,
  CharacterArts,
  CharacterStats,
  ItemDef,
  WorldState,
} from "./types";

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

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

function collectActiveBonusItems(state: WorldState, char: Character): ItemDef[] {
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

  // Passive treasures carried in inventory (capped to top 2 highest-tier/value relics to prevent late-game stat overflow)
  const passiveRelics: ItemDef[] = [];
  for (const id of char.treasures ?? []) {
    if (!id || seenIds.has(id)) continue;
    const def = state.items[id];
    if (def && def.kind === "treasure") {
      seenIds.add(id);
      passiveRelics.push(def);
    }
  }
  passiveRelics.sort((a, b) => b.tier - a.tier || b.basePrice - a.basePrice || a.id.localeCompare(b.id));
  for (const relic of passiveRelics.slice(0, 2)) {
    result.push(relic);
  }

  return result;
}

/**
 * Computes effective 5-axis stats including equipped weapon/armor/steed,
 * carried passive treasures, and all active traits/scars/blessings.
 */
export function getEffectiveStats(state: WorldState, char: Character): CharacterStats {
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
    out[k] = clamp(Math.round(out[k]), 1, 120);
  }
  return out;
}

/**
 * Computes effective Six Arts levels (1..6) including equipment, passive treasures,
 * and active traits/scars/blessings.
 */
export function getEffectiveArts(state: WorldState, char: Character): CharacterArts {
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
    out[k] = clamp(Math.round(out[k]), 1, 6);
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
 * Steed-driven map travel speed multiplier (Tier 1: 1.12x, Tier 2: 1.20x, Tier 3: 1.28x).
 */
export function getTravelSpeedMultiplier(state: WorldState, char: Character | undefined): number {
  if (!char?.equippedSteedId) return 1;
  const steed = state.items[char.equippedSteedId];
  if (!steed || steed.kind !== "steed") return 1;
  return Number((1 + 0.04 + clamp(steed.tier, 1, 4) * 0.08).toFixed(2));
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

export const SIX_ARTS_XP_THRESHOLDS = [100, 150, 220, 300] as const;

export function getArtNextLevelXp(currentLevel: number): number {
  if (currentLevel >= 5) return 300;
  return SIX_ARTS_XP_THRESHOLDS[clamp(Math.round(currentLevel) - 1, 0, 3)] ?? 100;
}

/**
 * Unified progressive Six Arts XP progression (100 -> 150 -> 220 -> 300).
 * Eliminates the flat-100 threshold skip exploit across combat, trade, governance, rhetoric, tactics, and stealth.
 */
export function awardCharacterArtXp(
  _state: WorldState,
  char: Character | undefined,
  art: keyof CharacterArts,
  xpDelta: number
): { leveledUp: boolean; levelsGained: number; newLevel: number; currentXp: number; nextReqXp: number } {
  if (!char) {
    return { leveledUp: false, levelsGained: 0, newLevel: 1, currentXp: 0, nextReqXp: 100 };
  }
  char.artXp = char.artXp ?? {};
  let curLv = clamp(Math.round(char.arts[art] ?? 1), 1, 5);
  let pool = Math.max(0, Math.round((char.artXp[art] ?? 0) + xpDelta));
  let levelsGained = 0;

  while (curLv < 5) {
    const req = getArtNextLevelXp(curLv);
    if (pool < req) break;
    pool -= req;
    curLv = clamp(curLv + 1, 1, 5);
    levelsGained += 1;
  }
  if (curLv >= 5) {
    pool = Math.min(pool, 300);
  }
  char.arts[art] = curLv;
  char.artXp[art] = pool;
  return {
    leveledUp: levelsGained > 0,
    levelsGained,
    newLevel: curLv,
    currentXp: pool,
    nextReqXp: getArtNextLevelXp(curLv),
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
