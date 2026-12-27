// Pre-debate intel scouting and 3-round psychological persuasion card debate.
// Zero imports from React, DOM, Canvas, WebGL, Audio, or MyGo IPC.
// Zero hardcoded pack/character/city/sect IDs or names.

import { t } from "../i18n/core";
import { getBalanceConfig } from "./balanceConfig";
import * as careerModule from "./career";
import { addCharacterMerit, recordCouncilMissionProgress } from "./career";
import {
  awardCharacterArtXp,
  getEffectiveArts,
  getEffectiveStats,
} from "./characterStats";
import { getAccoladeModifiers } from "./dayinCanon";
import { canExecuteDiplomacy, evaluateDiplomacyAcceptance } from "./diplomacy";
import { clamp, mitigationFactor } from "./formulas";
import { isCharacterOrgSovereign } from "./honorifics";
import { resumeContinuation } from "./interpreter/vm";
import { defaultNarrativeProvider } from "./narrative";
import { DeterministicRNG } from "./rng";
import {
  doesCharacterFear,
  ensurePlayerCareerStats,
  getCharacterIntimidationBonus,
  getDailyCounter,
  hasDailyFlag,
  incrementDailyCounter,
  isCharacterImprisoned,
  nextMonotonicMemoryId,
  setDailyFlag,
} from "./stateStore";
import type {
  Character,
  DebateCardType,
  DebateLeverage,
  DebateSpec,
  DebateStakeKind,
  EventContinuation,
  MemorialKind,
  NarrativeProvider,
  PendingCourtMemorialState,
  PendingDebateState,
  SimHooks,
  WorldState,
} from "./types";

export type { DebateCardType, DebateLeverage };

export interface ScoutTargetResult {
  ok: boolean;
  targetCharId: string;
  discoveredLeverage: DebateLeverage[];
  notes: string[];
}

export interface DebateCardPlayResult {
  ok: boolean;
  round: number;
  card: DebateCardType;
  opponentCard: DebateCardType;
  matched: boolean;
  multiplier: number;
  composureDamage: number;
  opponentCounterDamage: number;
  remainingComposure: number;
  playerMomentum: number;
  finished: boolean;
  won?: boolean;
  playerLine?: string;
  opponentLine?: string;
  logEntry: string;
  outcomeResult?: DebateOutcomeResult;
}

export interface DebateOutcomeResult {
  ok: boolean;
  won: boolean;
  targetCharId: string;
  finalComposure: number;
  finalMomentum: number;
  affinityDelta: number;
  logs: string[];
  summary: string;
  lastSpoken?: { round: number; playerLine: string; opponentLine: string } | null;
}

export interface DebateCardPreview {
  card: DebateCardType;
  matched: boolean;
  multiplier: number;
  matchedLeverage?: DebateLeverage;
  hasScarFearBoost: boolean;
  silverCost?: number;
  shortSilverPenalty?: boolean;
  estDamage: number;
  minClashDamage: number;
  maxClashDamage: number;
}

function computeActorMaxComposure(
  state: WorldState,
  actor: Character | undefined
): number {
  const anchor = getBalanceConfig(state).rhetoric.composureAnchor;
  const effStats = actor ? getEffectiveStats(state, actor) : null;
  const effArts = actor ? getEffectiveArts(state, actor) : null;
  const accoladeDefenseBonus = actor?.honoraryAccolade
    ? getAccoladeModifiers(actor.honoraryAccolade).rhetoricDefenseBonus
    : 0;
  const raw =
    anchor.base +
    (effStats?.intellect ?? 55) * anchor.intellectScale +
    (effStats?.politics ?? 55) * anchor.politicsScale +
    (effArts?.rhetoric ?? 2) * anchor.rhetoricScale;
  return Math.round(clamp(raw, anchor.min, anchor.max)) + accoladeDefenseBonus;
}

function computeDebateCardFlavorBonus(
  actor: Character,
  opponent: Character,
  card: DebateCardType,
  effActorStats: ReturnType<typeof getEffectiveStats>,
  isPlayerActor: boolean
): number {
  if (card === "righteous") {
    return Math.min(
      6,
      Math.floor(actor.fame / 180) + Math.max(0, effActorStats.politics - 60) * 0.08
    );
  }
  if (card === "intimidate") {
    return Math.min(
      6,
      Math.floor(actor.infamy / 50) + Math.max(0, effActorStats.martial - 65) * 0.07
    );
  }
  if (card === "favor") {
    const rel = isPlayerActor ? opponent.affinityToPlayer : actor.affinityToPlayer;
    return clamp(Math.round(rel * 0.06), -3, 5);
  }
  return 0;
}

function computeDebateCardMetrics(
  state: WorldState,
  player: Character,
  target: Character,
  card: DebateCardType,
  discovered: readonly DebateLeverage[],
  inHand = true
): DebateCardPreview {
  const cp = getBalanceConfig(state).rhetoric.cardPower;
  const matched = doesCardMatchTarget(card, discovered, target);
  const matchedLeverage = discovered.find((lev) => {
    if (card === "bribe") return lev === "greed" || lev === "manual_lust";
    if (card === "favor") return lev === "old_favor";
    if (card === "intimidate") return lev === "rival_fear";
    return false;
  });

  let multiplier = matched ? cp.matchedMult : cp.mismatchedMult;
  let hasScarFearBoost = false;
  if (card === "intimidate") {
    const scarIntim = getCharacterIntimidationBonus(state, player.id);
    const hasScarTrait = (player.traits ?? []).some(
      (tid) => state.traits[tid]?.category === "scar" || tid.startsWith("scar_")
    );
    const feared = doesCharacterFear(state, target.id, player.id);
    if (scarIntim > 0 || hasScarTrait || feared) {
      hasScarFearBoost = true;
      multiplier = Number((multiplier * (feared ? cp.fearedMult : 1.2)).toFixed(2));
    }
  }

  const effPlayerStats = getEffectiveStats(state, player);
  const effPlayerArts = getEffectiveArts(state, player);
  const effTargetStats = getEffectiveStats(state, target);

  let basePower =
    cp.base +
    effPlayerStats.intellect * cp.intellectScale +
    effPlayerStats.charm * cp.charmScale +
    effPlayerArts.rhetoric * cp.rhetoricScale;

  let effectiveMatched = matched;
  let silverCost = 0;
  let shortSilverPenalty = false;
  if (card === "bribe") {
    silverCost = Math.max(15, 45 - effPlayerArts.commerce * 6);
    shortSilverPenalty = player.wealth < silverCost;
    if (shortSilverPenalty) {
      effectiveMatched = false;
      multiplier = cp.mismatchedMult;
      const fundingRatio = clamp(player.wealth / Math.max(1, silverCost), 0, 1);
      basePower *= 0.48 + 0.35 * fundingRatio;
    }
  } else {
    basePower += computeDebateCardFlavorBonus(player, target, card, effPlayerStats, true);
  }

  const defResist = mitigationFactor(effTargetStats.intellect, cp.intellectArmorConst, 0.55);
  const repetitionScale = inHand ? 1.0 : cp.repetitionMult;
  const accoladeDmgMult = player.honoraryAccolade
    ? getAccoladeModifiers(player.honoraryAccolade).debateDamageMultiplier
    : 1;
  const estDamage = Math.max(
    4,
    Math.round(basePower * multiplier * defResist * repetitionScale * accoladeDmgMult)
  );
  const minClashDamage = Math.max(4, Math.round(estDamage * cp.clashLoseMult));
  const maxClashDamage = Math.max(
    4,
    Math.round(estDamage * (shortSilverPenalty && card === "bribe" ? 1.0 : cp.clashWinMult))
  );

  return {
    card,
    matched: effectiveMatched,
    multiplier,
    matchedLeverage,
    hasScarFearBoost,
    silverCost,
    shortSilverPenalty,
    estDamage,
    minClashDamage,
    maxClashDamage,
  };
}

function evaluateDebateCardClash(
  playerCard: DebateCardType,
  opponentCard: DebateCardType
): "player" | "opponent" | "even" {
  if (playerCard === opponentCard) return "even";
  // 4-Card Rhetoric Counter Cycle: righteous > bribe > intimidate > favor > righteous
  if (
    (playerCard === "righteous" && opponentCard === "bribe") ||
    (playerCard === "bribe" && opponentCard === "intimidate") ||
    (playerCard === "intimidate" && opponentCard === "favor") ||
    (playerCard === "favor" && opponentCard === "righteous")
  ) {
    return "player";
  }
  if (
    (opponentCard === "righteous" && playerCard === "bribe") ||
    (opponentCard === "bribe" && playerCard === "intimidate") ||
    (opponentCard === "intimidate" && playerCard === "favor") ||
    (opponentCard === "favor" && playerCard === "righteous")
  ) {
    return "opponent";
  }
  return "even";
}

export function previewDebateCard(
  state: WorldState,
  card: DebateCardType
): DebateCardPreview | null {
  const debate = state.pendingDebate;
  if (!debate) return null;
  const player = state.characters[state.playerCharId];
  const target = state.characters[debate.targetCharId];
  if (!player || !target) return null;

  const discovered = (debate.discoveredLeverage ?? []) as DebateLeverage[];
  const inHand = debate.hand.length === 0 || debate.hand.includes(card);
  return computeDebateCardMetrics(state, player, target, card, discovered, inHand);
}

function getCardLabel(card: DebateCardType): string {
  return t(`sim:rhetoric.card.${card}`);
}

function getLeverageLabel(leverage: DebateLeverage): string {
  return t(`sim:rhetoric.leverage.${leverage}`);
}

function getStakeKeywords(key: string): string[] {
  const combined = [t(key), t(key, { lng: "zh-CN" })].join(",");
  return Array.from(
    new Set(
      combined
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    )
  );
}

function scoutCacheKey(targetCharId: string): string {
  return `debate_scout_${targetCharId}`;
}

export function getScoutedDebateLeverage(
  state: WorldState,
  targetCharId: string
): DebateLeverage[] {
  const target = state.characters[targetCharId];
  const entry = state.debateScoutCache?.[targetCharId];
  if (entry && Array.isArray(entry.leverages) && entry.leverages.length > 0) {
    const player = state.characters[state.playerCharId];
    const intelDurationMult = player?.honoraryAccolade
      ? getAccoladeModifiers(player.honoraryAccolade).intelDurationMultiplier
      : 1;
    const maxScoutAgeDays = Math.round(60 * intelDurationMult);
    const expiredByAge = state.totalDays - entry.updatedDay > maxScoutAgeDays;
    const expiredByAffinity =
      target !== undefined && Math.abs(target.affinityToPlayer - entry.affinitySnapshot) >= 15;
    const expiredByMemory = Math.abs(state.memoryGraph.length - entry.memoryEdgeCount) >= 3;
    if (expiredByAge || expiredByAffinity || expiredByMemory) {
      delete state.debateScoutCache![targetCharId];
      return [];
    }
    return entry.leverages.slice();
  }
  const legacyRaw = state.vars[scoutCacheKey(targetCharId)];
  if (typeof legacyRaw === "string") {
    try {
      const parsed = JSON.parse(legacyRaw) as DebateLeverage[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        const target = state.characters[targetCharId];
        state.debateScoutCache = state.debateScoutCache ?? {};
        state.debateScoutCache[targetCharId] = {
          leverages: parsed,
          updatedDay: state.totalDays,
          affinitySnapshot: target?.affinityToPlayer ?? 0,
          memoryEdgeCount: state.memoryGraph.length,
        };
        delete state.vars[scoutCacheKey(targetCharId)];
        return parsed.slice();
      }
    } catch {
      delete state.vars[scoutCacheKey(targetCharId)];
    }
  }
  return [];
}

export const DEBATE_STAMINA_COST = 14;
export const DEBATE_MIN_HEALTH = 16;
export const DAILY_VOLUNTARY_DEBATE_LIMIT = 2;
export const SCOUT_STAMINA_COST = 5;
export const SCOUT_MIN_HEALTH = 8;

export function hasScoutedTargetToday(state: WorldState, targetCharId: string): boolean {
  return hasDailyFlag(state, `scout_day_${targetCharId}`);
}

export function hasDebatedTargetToday(state: WorldState, targetCharId: string): boolean {
  return hasDailyFlag(state, `debate_target_day_${targetCharId}`);
}

export function getVoluntaryDebatesToday(state: WorldState): number {
  return getDailyCounter(
    state,
    "voluntary_debates",
    "debates_started_day",
    "debates_started_count"
  );
}

export function canScoutDebateTarget(
  state: WorldState,
  targetCharId: string
): { ok: boolean; reason?: string } {
  const target = state.characters[targetCharId];
  const player = state.characters[state.playerCharId];
  if (!player || !player.alive || !target || !target.alive || target.id === player.id) {
    return { ok: false, reason: t("sim:rhetoric.scoutInvalidTarget") };
  }
  if (hasScoutedTargetToday(state, targetCharId)) {
    return {
      ok: false,
      reason: t("sim:rhetoric.alreadyScoutedToday", { name: target.name }),
    };
  }
  if (player.health < SCOUT_MIN_HEALTH) {
    return {
      ok: false,
      reason: t("sim:time.trainLowStamina", {
        health: player.health,
        maxHealth: player.maxHealth,
        minHealth: SCOUT_MIN_HEALTH,
      }),
    };
  }
  return { ok: true };
}

export function canInitiateVoluntaryDebate(
  state: WorldState,
  targetCharId: string
): { ok: boolean; reason?: string } {
  const player = state.characters[state.playerCharId];
  const target = state.characters[targetCharId];
  if (!player || !player.alive || !target || !target.alive || target.id === player.id || state.pendingDebate) {
    return { ok: false, reason: t("sim:rhetoric.scoutInvalidTarget") };
  }
  if (isCharacterImprisoned(state, player.id) || isCharacterImprisoned(state, target.id)) {
    return { ok: false, reason: t("sim:time.imprisonActionLocked") };
  }
  if (hasDebatedTargetToday(state, target.id)) {
    return {
      ok: false,
      reason: t("sim:rhetoric.alreadyDebatedTargetToday", { name: target.name }),
    };
  }
  if (getVoluntaryDebatesToday(state) >= DAILY_VOLUNTARY_DEBATE_LIMIT) {
    return {
      ok: false,
      reason: t("sim:rhetoric.dailyDebateLimitReached", { max: DAILY_VOLUNTARY_DEBATE_LIMIT }),
    };
  }
  if (player.health < DEBATE_MIN_HEALTH) {
    return {
      ok: false,
      reason: t("sim:time.trainLowStamina", {
        health: player.health,
        maxHealth: player.maxHealth,
        minHealth: DEBATE_MIN_HEALTH,
      }),
    };
  }
  return { ok: true };
}

export function initiateVoluntaryDebate(
  state: WorldState,
  spec: DebateSpec,
  rng?: DeterministicRNG,
  narrative: NarrativeProvider = defaultNarrativeProvider
): { ok: boolean; debate: PendingDebateState | null; staminaCost: number; message: string } {
  const check = canInitiateVoluntaryDebate(state, spec.targetCharId);
  if (!check.ok) {
    return {
      ok: false,
      debate: null,
      staminaCost: 0,
      message: check.reason ?? t("sim:rhetoric.scoutInvalidTarget"),
    };
  }

  const player = state.characters[state.playerCharId]!;
  player.health = clamp(player.health - DEBATE_STAMINA_COST, 1, player.maxHealth);
  incrementDailyCounter(
    state,
    "voluntary_debates",
    "debates_started_day",
    "debates_started_count"
  );
  setDailyFlag(state, `debate_target_day_${spec.targetCharId}`);

  const debate = startDebate(state, spec, null, rng, narrative);
  return {
    ok: true,
    debate,
    staminaCost: DEBATE_STAMINA_COST,
    message: "",
  };
}

export function scoutDebateTarget(
  state: WorldState,
  targetCharId: string,
  rng?: DeterministicRNG,
  options?: { voluntary?: boolean }
): ScoutTargetResult {
  const target = state.characters[targetCharId];
  const player = state.characters[state.playerCharId];
  if (!target || !target.alive) {
    return {
      ok: false,
      targetCharId,
      discoveredLeverage: [],
      notes: [t("sim:rhetoric.scoutInvalidTarget")],
    };
  }

  if (options?.voluntary) {
    const check = canScoutDebateTarget(state, targetCharId);
    if (!check.ok) {
      return {
        ok: false,
        targetCharId,
        discoveredLeverage: [],
        notes: [check.reason ?? t("sim:rhetoric.scoutInvalidTarget")],
      };
    }
    if (player) {
      player.health = clamp(player.health - SCOUT_STAMINA_COST, 1, player.maxHealth);
    }
    setDailyFlag(state, `scout_day_${targetCharId}`);
  }

  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  const scores: Array<{ key: DebateLeverage; score: number; note: string }> = [];

  // 1. greed
  const greedScore =
    target.personality.greedy + (target.track === "merchant" ? 20 : 0);
  scores.push({
    key: "greed",
    score: greedScore,
    note: t("sim:rhetoric.scoutNoteGreed", { name: target.name }),
  });

  // 2. old_favor
  const hasPositiveMemory = state.memoryGraph.some(
    (m) =>
      ((m.fromCharId === target.id && m.toCharId === state.playerCharId) ||
        (m.fromCharId === state.playerCharId && m.toCharId === target.id)) &&
      (m.type === "saved_life" ||
        m.type === "mentored" ||
        m.type === "generous_gift")
  );
  const oldFavorScore =
    target.personality.righteous * 0.75 +
    (hasPositiveMemory ? 45 : 0) +
    Math.max(0, target.affinityToPlayer) * 0.5;
  scores.push({
    key: "old_favor",
    score: oldFavorScore,
    note: hasPositiveMemory
      ? t("sim:rhetoric.scoutNoteOldFavorMemory", { name: target.name })
      : t("sim:rhetoric.scoutNoteOldFavorGeneral", { name: target.name }),
  });

  // 3. rival_fear (strictly filtered to grudges involving the player!)
  const hasGrudgeOrDefeat = state.memoryGraph.some(
    (m) =>
      m.fromCharId === target.id &&
      m.toCharId === state.playerCharId &&
      (m.type === "conquered_home" ||
        m.type === "crippled" ||
        m.type === "betrayal")
  );
  const rivalFearScore =
    target.personality.cautious * 0.85 +
    (hasGrudgeOrDefeat ? 35 : 0) +
    (100 - target.personality.hegemon) * 0.25;
  scores.push({
    key: "rival_fear",
    score: rivalFearScore,
    note: t("sim:rhetoric.scoutNoteRivalFear", { name: target.name }),
  });

  // 4. manual_lust
  const hasManualOrWeapon = target.treasures.some((id) => {
    const it = state.items[id];
    return it?.kind === "manual" || it?.kind === "weapon";
  });
  const manualLustScore =
    target.personality.martial * 0.85 +
    (target.track === "sect" ? 25 : 0) +
    (hasManualOrWeapon ? 15 : 0);
  scores.push({
    key: "manual_lust",
    score: manualLustScore,
    note: t("sim:rhetoric.scoutNoteManualLust", { name: target.name }),
  });

  scores.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.key.localeCompare(b.key);
  });

  const playerIntelBonus = player
    ? getEffectiveArts(state, player).rhetoric +
      Math.floor(getEffectiveStats(state, player).intellect / 40)
    : 2;
  const revealCount = playerIntelBonus >= 4 || activeRng.next() < 0.6 ? 2 : 1;

  const chosen = scores.slice(0, revealCount);
  const discoveredLeverage = chosen.map((c) => c.key);
  const notes = chosen.map((c) => c.note);

  state.debateScoutCache = state.debateScoutCache ?? {};
  state.debateScoutCache[targetCharId] = {
    leverages: discoveredLeverage.slice(),
    updatedDay: state.totalDays,
    affinitySnapshot: target.affinityToPlayer,
    memoryEdgeCount: state.memoryGraph.length,
  };
  delete state.vars[scoutCacheKey(targetCharId)];
  if (options?.voluntary) {
    recordCouncilMissionProgress(state, state.playerCharId, "scout", targetCharId, {
      won: true,
      locationId: player?.locationId,
    });
  }
  state.rngState = activeRng.getState();

  return {
    ok: true,
    targetCharId,
    discoveredLeverage,
    notes,
  };
}

export function doesCardMatchTarget(
  card: DebateCardType,
  discoveredLeverage: readonly string[],
  target: Character
): boolean {
  switch (card) {
    case "favor":
      return (
        discoveredLeverage.includes("old_favor") ||
        target.affinityToPlayer >= 35
      );
    case "bribe":
      return (
        discoveredLeverage.includes("greed") ||
        discoveredLeverage.includes("manual_lust")
      );
    case "intimidate":
      return discoveredLeverage.includes("rival_fear");
    case "righteous":
      return (
        (target.personality.kingly >= 60 ||
          target.personality.righteous >= 60) &&
        target.personality.greedy < 75
      );
  }
}

function getCounterToPlayerDebateCard(card: DebateCardType): DebateCardType {
  switch (card) {
    case "bribe":
      return "righteous";
    case "intimidate":
      return "bribe";
    case "favor":
      return "intimidate";
    case "righteous":
      return "favor";
  }
}

function getActorBribeSilverCost(state: WorldState, actor: Character): number {
  const commerceLvl = getEffectiveArts(state, actor).commerce;
  return Math.max(15, 45 - commerceLvl * 6);
}

function chooseOpponentCounterCard(
  state: WorldState,
  target: Character,
  round: number,
  rng: DeterministicRNG,
  debate?: PendingDebateState
): DebateCardType {
  const oppBribeCost = getActorBribeSilverCost(state, target);
  const canAffordBribe = target.wealth >= oppBribeCost;
  const weights: Record<DebateCardType, number> = {
    righteous: Math.max(12, target.personality.kingly + target.personality.righteous),
    intimidate: Math.max(12, target.personality.hegemon + target.personality.vengeful),
    bribe: canAffordBribe
      ? Math.max(12, target.personality.greedy + (target.track === "merchant" ? 40 : 0))
      : 0,
    favor: Math.max(12, target.personality.cautious + 40),
  };

  if (round >= 2 && debate && debate.history.length > 0) {
    const lastCard = debate.history[debate.history.length - 1]!.card;
    if (
      lastCard === "righteous" ||
      lastCard === "bribe" ||
      lastCard === "intimidate" ||
      lastCard === "favor"
    ) {
      const counterCard = getCounterToPlayerDebateCard(lastCard);
      if (counterCard !== "bribe" || canAffordBribe) {
        const effIntel = getEffectiveStats(state, target).intellect;
        const urgency = debate.composure <= 45 ? 18 : 0;
        weights[counterCard] += 32 + Math.round(effIntel * 0.24) + urgency;
      }
    }
  }

  const order: DebateCardType[] = ["righteous", "intimidate", "bribe", "favor"];
  const total = order.reduce((s, c) => s + weights[c], 0);
  let roll = rng.next() * total;
  for (const c of order) {
    roll -= weights[c];
    if (roll <= 0) return c;
  }
  return order[0]!;
}

export function startDebate(
  state: WorldState,
  spec: DebateSpec,
  cont?: EventContinuation | null,
  rng?: DeterministicRNG,
  narrative: NarrativeProvider = defaultNarrativeProvider
): PendingDebateState {
  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  const player = state.characters[state.playerCharId];
  const target = state.characters[spec.targetCharId];

  // Use pre-scouted intel or direct MemoryGraph intuition; do NOT auto-scout for free if player skipped manual scouting
  const discoveredLeverage: DebateLeverage[] = getScoutedDebateLeverage(
    state,
    spec.targetCharId
  );
  let intelNotes: string[] = [];
  if (discoveredLeverage.length > 0) {
    intelNotes = discoveredLeverage.map((l) =>
      t("sim:rhetoric.cachedIntelNote", {
        name: target?.name ?? t("sim:rhetoric.defaultOpponent"),
        leverage: getLeverageLabel(l),
      })
    );
  } else {
    // Only obvious direct player-target memory bonds surface without pre-scouting
    if (player && target) {
      const hasDirectFavor = state.memoryGraph.some(
        (m) =>
          ((m.fromCharId === target.id && m.toCharId === player.id) ||
            (m.fromCharId === player.id && m.toCharId === target.id)) &&
          (m.type === "saved_life" || m.type === "mentored" || m.type === "generous_gift")
      );
      if (hasDirectFavor) {
        discoveredLeverage.push("old_favor");
        intelNotes.push(
          t("sim:rhetoric.cachedIntelNote", {
            name: target.name,
            leverage: getLeverageLabel("old_favor"),
          })
        );
      }
    }
    if (intelNotes.length === 0) {
      intelNotes.push(t("sim:rhetoric.unscoutedHint"));
    }
  }

  const baseHand: DebateCardType[] = [
    "favor",
    "bribe",
    "intimidate",
    "righteous",
  ];
  const effPlayerArts = player ? getEffectiveArts(state, player) : null;
  const rhetoricRank = effPlayerArts?.rhetoric ?? 2;
  if (rhetoricRank >= 2 && discoveredLeverage[0]) {
    const bonusCard: DebateCardType =
      discoveredLeverage[0] === "old_favor"
        ? "favor"
        : discoveredLeverage[0] === "rival_fear"
        ? "intimidate"
        : "bribe";
    baseHand.push(bonusCard);
  }
  if (rhetoricRank >= 4) {
    baseHand.push("righteous");
  }

  const inferredStakeKind: DebateStakeKind | undefined =
    spec.stakeKind ??
    (cont
      ? "scripted"
      : spec.stakes === "discourse" ||
        spec.stakes === "recruit" ||
        spec.stakes === "alliance" ||
        spec.stakes === "court_debate"
      ? spec.stakes
      : undefined);

  const isCourtDebate = inferredStakeKind === "court_debate";
  const resolvedTopic =
    isCourtDebate && (!spec.topicKey || spec.topicKey === "court_debate")
      ? t("combat:debateSim.courtDebateTopic")
      : spec.topicKey;
  const openingLine = isCourtDebate
    ? t("combat:debateSim.courtDebateOpening", {
        speaker: player?.name ?? t("sim:rhetoric.defaultSelf"),
        listener: target?.name ?? t("sim:rhetoric.defaultOpponent"),
        topic: resolvedTopic,
      })
    : narrative.renderDispatch(
        "debate",
        "debate.opening",
        {
          speaker: player?.name ?? t("sim:rhetoric.defaultSelf"),
          listener: target?.name ?? t("sim:rhetoric.defaultOpponent"),
          topic: spec.topicKey,
        },
        { state, speaker: player, listener: target }
      );

  const maxPlayerComposure = computeActorMaxComposure(state, player);
  const maxTargetComposure = computeActorMaxComposure(state, target);

  const debate: PendingDebateState = {
    targetCharId: spec.targetCharId,
    topicKey: resolvedTopic,
    stakes: spec.stakes,
    ...(inferredStakeKind ? { stakeKind: inferredStakeKind } : {}),
    round: 1,
    maxRounds: 3,
    composure: maxTargetComposure,
    maxComposure: maxTargetComposure,
    playerMomentum: 0,
    discoveredLeverage: discoveredLeverage.slice(),
    hand: baseHand,
    history: [],
    continuation: cont ?? null,
    playerComposure: maxPlayerComposure,
    maxPlayerComposure,
    intelNotes,
    logs: [
      openingLine,
      ...(intelNotes.length > 0
        ? [t("sim:rhetoric.intelLogPrefix", { notes: intelNotes.join(" ") })]
        : []),
    ],
    opponentCardHistory: [],
    outcome: "ongoing",
  };

  state.pendingDebate = debate;
  state.speed = "paused";
  state.autoPauseReason = "debate";
  state.rngState = activeRng.getState();

  return debate;
}

export function canForfeitDebate(state: WorldState): boolean {
  const debate = state.pendingDebate;
  if (!debate) return false;
  if (debate.continuation || state.pendingContinuation) return false;
  return debate.topicKey === "city_persuasion";
}

export function forfeitDebate(state: WorldState): DebateOutcomeResult | null {
  if (!canForfeitDebate(state)) return null;
  const debate = state.pendingDebate!;
  const player = state.characters[state.playerCharId];
  const target = state.characters[debate.targetCharId];
  const affinityDelta = -6;
  if (target) {
    target.affinityToPlayer = clamp(target.affinityToPlayer + affinityDelta, -100, 100);
  }
  const playerName = player?.name ?? t("sim:rhetoric.defaultSelf");
  const targetName = target?.name ?? t("sim:rhetoric.defaultOpponent");
  const forfeitLine = t("sim:rhetoric.forfeitLog", {
    player: playerName,
    target: targetName,
  });
  const summary = t("sim:rhetoric.forfeitSummary", {
    player: playerName,
    target: targetName,
  });
  const logs = Array.isArray(debate.logs) ? [...(debate.logs as string[]), forfeitLine] : [forfeitLine];
  const finalComposure = debate.composure;
  const finalMomentum = debate.playerMomentum;
  const targetCharId = debate.targetCharId;
  const spokenArr = Array.isArray(debate.spokenHistory)
    ? (debate.spokenHistory as Array<{ round: number; playerLine: string; opponentLine: string }>)
    : [];
  const lastSpoken = spokenArr.length > 0 ? spokenArr[spokenArr.length - 1]! : null;

  debate.outcome = "lose";
  state.pendingDebate = null;
  if (state.autoPauseReason === "debate") {
    state.autoPauseReason = null;
  }

  return {
    ok: true,
    won: false,
    targetCharId,
    finalComposure,
    finalMomentum,
    affinityDelta,
    logs,
    summary,
    lastSpoken,
  };
}

export function resolveDebateOutcome(
  state: WorldState,
  hooks?: SimHooks,
  narrative: NarrativeProvider = defaultNarrativeProvider,
  rng?: DeterministicRNG
): DebateOutcomeResult {
  const debate = state.pendingDebate;
  if (!debate) {
    return {
      ok: false,
      won: false,
      targetCharId: "",
      finalComposure: 100,
      finalMomentum: 0,
      affinityDelta: 0,
      logs: [],
      summary: t("sim:rhetoric.noOngoingDebate"),
    };
  }

  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  const player = state.characters[state.playerCharId];
  const target = state.characters[debate.targetCharId];
  const logs = Array.isArray(debate.logs)
    ? (debate.logs as string[])
    : [];

  const stakes = debate.stakes ?? "";
  const stakesLower = stakes.toLowerCase();
  const explicitKind = debate.stakeKind;
  const wantsRecruit =
    explicitKind !== undefined
      ? explicitKind === "recruit"
      : getStakeKeywords("sim:rhetoric.recruitStakeKeywords").some((kw) =>
          stakesLower.includes(kw)
        );
  const wantsAlliance =
    explicitKind !== undefined
      ? explicitKind === "alliance"
      : getStakeKeywords("sim:rhetoric.allianceStakeKeywords").some((kw) =>
          stakesLower.includes(kw)
        );
  const playerBroken =
    typeof debate.playerComposure === "number" &&
    debate.playerComposure <= 0 &&
    debate.composure > 0;
  const playerEffRhetoric = player ? getEffectiveArts(state, player).rhetoric : 1;
  const targetEffRhetoric = target ? getEffectiveArts(state, target).rhetoric : 1;
  const won =
    !playerBroken &&
    (debate.composure <= 0 ||
      debate.playerMomentum > 0 ||
      (debate.playerMomentum === 0 && playerEffRhetoric >= targetEffRhetoric));

  const affinityDelta = won ? 18 : -6;

  if (target) {
    target.affinityToPlayer = clamp(
      target.affinityToPlayer + affinityDelta,
      -100,
      100
    );
  }

  if (player) {
    awardCharacterArtXp(state, player, "rhetoric", won ? 40 : 20);
    if (won) {
      ensurePlayerCareerStats(state).debatesWon += 1;
      player.fame = clamp(player.fame + 20, 0, 10_000);
      addCharacterMerit(state, player.id, 28);
    }
  }

  // Apply stakes-driven recruit / alliance / defection effects
  if (won && player && target) {
    state.memoryGraph.push({
      id: nextMonotonicMemoryId(state),
      fromCharId: target.id,
      toCharId: player.id,
      type: "mentored",
      weight: 28,
      noteKey: "memory.debate_convinced",
      params: { topic: debate.topicKey },
      createdYear: state.year,
      createdMonth: state.month,
      createdDay: state.day,
    });
    state.statsCounters.memoryEdgesCreated += 1;

    if (wantsRecruit && player.orgId && target.orgId !== player.orgId) {
      const targetOrg = target.orgId
        ? state.organizations[target.orgId]
        : undefined;
      const hasSevereBloodFeud = state.memoryGraph.some(
        (m) =>
          m.fromCharId === target.id &&
          m.toCharId === player.id &&
          m.type === "slain_kin_or_master" &&
          m.weight >= 50
      );
      const effPlayerCharm = getEffectiveStats(state, player).charm;
      const resentmentDiscount = (target.officeResentment ?? 0) >= 60 ? 12 : 0;
      const recruitAffinityGate =
        (player.rank >= 2 || effPlayerCharm >= 80 ? -5 : 15) - resentmentDiscount;
      if (
        (!targetOrg || targetOrg.leaderId !== target.id) &&
        !hasSevereBloodFeud &&
        (player.rank >= 1 || player.fame >= 120) &&
        target.affinityToPlayer >= recruitAffinityGate
      ) {
        const prevOrgId = target.orgId;
        const prevRank = target.rank;
        const prevPatronId = target.patronCharId ?? null;
        if (targetOrg?.officeHolders && target.factionOfficeId) {
          if (targetOrg.officeHolders[target.factionOfficeId] === target.id) {
            delete targetOrg.officeHolders[target.factionOfficeId];
          }
        }
        target.orgId = player.orgId;
        target.track = player.track;
        target.rank = Math.min(2, target.rank);
        target.patronCharId = null;
        target.factionOfficeId = null;
        target.officeResentment = 0;
        target.concurrentTitles = (target.concurrentTitles ?? []).filter(
          (ct) => ct.orgId !== player.orgId
        );
        if (state.activeMissions && state.activeMissions[target.id]) {
          delete state.activeMissions[target.id];
        }
        if (prevOrgId && prevPatronId) {
          const patron = state.characters[prevPatronId];
          if (
            patron &&
            patron.alive &&
            patron.orgId === prevOrgId &&
            !isCharacterOrgSovereign(state, patron.id)
          ) {
            patron.merit = Math.max(0, (patron.merit ?? 0) - 150);
            patron.wealth = Math.max(0, patron.wealth - 120);
            if (prevRank >= 2 && patron.rank > 0) {
              patron.rank -= 1;
            }
          }
        }
        logs.push(
          t("sim:rhetoric.debateRecruited", { target: target.name, player: player.name })
        );
      }
    } else if (wantsAlliance && player.orgId && target.orgId && player.orgId !== target.orgId) {
      const pOrg = state.organizations[player.orgId];
      const tOrg = state.organizations[target.orgId];
      if (pOrg && tOrg) {
        pOrg.relations[tOrg.id] = clamp((pOrg.relations[tOrg.id] ?? 0) + 22, -100, 100);
        tOrg.relations[pOrg.id] = clamp((tOrg.relations[pOrg.id] ?? 0) + 22, -100, 100);
        const canTreaty = canExecuteDiplomacy(state, player.id, tOrg.id, "propose_alliance").ok;
        const evalAccept = evaluateDiplomacyAcceptance(
          state,
          pOrg.id,
          tOrg.id,
          "propose_alliance",
          player.id
        );
        if (
          canTreaty &&
          evalAccept.accepted &&
          (pOrg.relations[tOrg.id] ?? 0) >= 45 &&
          !pOrg.allies.includes(tOrg.id)
        ) {
          pOrg.allies.push(tOrg.id);
          tOrg.allies.push(pOrg.id);
          pOrg.atWarWith = pOrg.atWarWith.filter((id) => id !== tOrg.id);
          tOrg.atWarWith = tOrg.atWarWith.filter((id) => id !== pOrg.id);
          logs.push(
            t("sim:rhetoric.debateAllied", { playerOrg: pOrg.name, targetOrg: tOrg.name })
          );
        }
      }
    }
  }

  const isCourtDebate = debate.stakeKind === "court_debate";
  if (isCourtDebate && state.pendingCourtMemorial) {
    const careerExports = careerModule as unknown as Record<string, unknown>;
    const settleKey = ["settlePending", "CourtMemorial"].join("");
    const settleFn = careerExports[settleKey] as
      | ((s: WorldState, debateWon: boolean) => { applied: boolean; won: boolean; message: string })
      | undefined;
    if (typeof settleFn === "function") {
      const settled = settleFn(state, won);
      if (settled?.message) {
        logs.push(settled.message);
      }
    }
  }

  const summary = isCourtDebate
    ? won
      ? t("combat:debateSim.courtDebateWinSummary", {
          speaker: player?.name ?? t("sim:rhetoric.defaultSelf"),
          listener: target?.name ?? t("sim:rhetoric.defaultOpponent"),
        })
      : t("combat:debateSim.courtDebateLoseSummary", {
          listener: target?.name ?? t("sim:rhetoric.defaultOpponent"),
          speaker: player?.name ?? t("sim:rhetoric.defaultSelf"),
        })
    : won
    ? t("sim:rhetoric.debateWinSummary", {
        player: player?.name ?? t("sim:rhetoric.defaultSelf"),
        target: target?.name ?? t("sim:rhetoric.defaultOpponent"),
      })
    : t("sim:rhetoric.debateLoseSummary", {
        target: target?.name ?? t("sim:rhetoric.defaultOpponent"),
        player: player?.name ?? t("sim:rhetoric.defaultSelf"),
      });
  logs.push(summary);

  state.chronicleLog.push({
    year: state.year,
    month: state.month,
    day: state.day,
    text: summary,
  });

  const cont = debate.continuation ?? state.pendingContinuation ?? null;
  const finalComposure = debate.composure;
  const finalMomentum = debate.playerMomentum;
  const targetCharId = debate.targetCharId;
  const spokenArr = Array.isArray(debate.spokenHistory) ? debate.spokenHistory : [];
  const lastSpoken = spokenArr.length > 0 ? spokenArr[spokenArr.length - 1]! : null;

  debate.outcome = won ? "win" : "lose";
  state.pendingDebate = null;
  if (state.autoPauseReason === "debate") {
    state.autoPauseReason = null;
  }
  state.rngState = activeRng.getState();

  if (cont) {
    resumeContinuation(
      state,
      cont,
      won ? "win" : "lose",
      hooks,
      narrative,
      activeRng
    );
  }

  return {
    ok: true,
    won,
    targetCharId,
    finalComposure,
    finalMomentum,
    affinityDelta,
    logs: logs.slice(),
    summary,
    lastSpoken,
  };
}

export function playDebateCard(
  state: WorldState,
  cardType: DebateCardType,
  hooks?: SimHooks,
  narrative: NarrativeProvider = defaultNarrativeProvider,
  rng?: DeterministicRNG
): DebateCardPlayResult {
  const debate = state.pendingDebate;
  if (!debate) {
    return {
      ok: false,
      round: 0,
      card: cardType,
      opponentCard: "righteous",
      matched: false,
      multiplier: 1,
      composureDamage: 0,
      opponentCounterDamage: 0,
      remainingComposure: 100,
      playerMomentum: 0,
      finished: true,
      logEntry: t("sim:rhetoric.noOngoingDebate"),
    };
  }

  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  const player = state.characters[state.playerCharId];
  const target = state.characters[debate.targetCharId];
  if (!player || !target) {
    return {
      ok: false,
      round: debate.round,
      card: cardType,
      opponentCard: "righteous",
      matched: false,
      multiplier: 1,
      composureDamage: 0,
      opponentCounterDamage: 0,
      remainingComposure: debate.composure,
      playerMomentum: debate.playerMomentum,
      finished: true,
      logEntry: t("sim:rhetoric.debateMissingActors"),
    };
  }

  // Consume card from hand (if exhausted, consume 1 remaining fallback card and apply 0.72x repetition penalty)
  const handIdx = debate.hand.indexOf(cardType);
  const wasInHand = handIdx >= 0 || debate.hand.length === 0;
  if (handIdx >= 0) {
    debate.hand.splice(handIdx, 1);
  } else if (debate.hand.length > 0) {
    debate.hand.shift();
  }

  const discovered = (debate.discoveredLeverage ?? []) as DebateLeverage[];
  const metrics = computeDebateCardMetrics(
    state,
    player,
    target,
    cardType,
    discovered,
    wasInHand
  );
  const matched = metrics.matched;
  const multiplier = metrics.multiplier;

  // Playing "bribe" in real persuasion spends silver symmetrically (reduced by Commerce art; partial silver is spent if short)
  if (cardType === "bribe" && player.wealth > 0) {
    const bribeCost = getActorBribeSilverCost(state, player);
    const paid = Math.min(player.wealth, bribeCost);
    player.wealth -= paid;
  }

  const tEffStats = getEffectiveStats(state, target);
  const tEffArts = getEffectiveArts(state, target);
  const pEffStats = getEffectiveStats(state, player);

  const opponentCard = chooseOpponentCounterCard(
    state,
    target,
    debate.round,
    activeRng,
    debate
  );
  let opponentBribeUnderfunded = false;
  if (opponentCard === "bribe") {
    const oppBribeCost = getActorBribeSilverCost(state, target);
    if (target.wealth < oppBribeCost) {
      opponentBribeUnderfunded = true;
    }
    const oppPaid = Math.min(Math.max(0, target.wealth), oppBribeCost);
    target.wealth = Math.max(0, target.wealth - oppPaid);
  }
  const cp = getBalanceConfig(state).rhetoric.cardPower;
  const clash = evaluateDebateCardClash(cardType, opponentCard);
  const playerClashMult =
    clash === "player"
      ? metrics.shortSilverPenalty && cardType === "bribe"
        ? 1.0
        : cp.clashWinMult
      : clash === "opponent"
      ? opponentBribeUnderfunded
        ? 1.0
        : cp.clashLoseMult
      : 1.0;
  const composureDamage = Math.max(
    4,
    Math.round(metrics.estDamage * playerClashMult)
  );
  const oppClashMult =
    clash === "player"
      ? cp.clashLoseMult
      : clash === "opponent"
      ? opponentBribeUnderfunded
        ? 1.0
        : Math.min(1.22, cp.clashWinMult)
      : 1.0;
  const playerDefResist = mitigationFactor(pEffStats.intellect, cp.intellectArmorConst, 0.55);
  const oppBaseRaw =
    (cp.base +
      tEffStats.intellect * cp.intellectScale +
      tEffStats.charm * cp.charmScale +
      tEffArts.rhetoric * cp.rhetoricScale) *
    0.84;
  const oppBase = opponentBribeUnderfunded ? oppBaseRaw * 0.55 : oppBaseRaw;
  const oppAccoladeDmgMult = target.honoraryAccolade
    ? getAccoladeModifiers(target.honoraryAccolade).debateDamageMultiplier
    : 1;
  const baseCounterMult = matched ? cp.oppMatchedGuardMult : cp.oppUnmatchedPunishMult;
  const opponentCounterDamage = Math.max(
    4,
    Math.round(oppBase * baseCounterMult * oppClashMult * playerDefResist * oppAccoladeDmgMult)
  );

  // Mid-debate probing: if opponent wasn't pre-scouted, Round 1 reveals 1 leverage organically
  if (discovered.length === 0 && debate.round === 1) {
    const probe = scoutDebateTarget(state, target.id, activeRng);
    if (probe.discoveredLeverage[0]) {
      debate.discoveredLeverage = [probe.discoveredLeverage[0]];
      debate.intelNotes = [
        t("sim:rhetoric.probedInDebate", {
          name: target.name,
          leverage: getLeverageLabel(probe.discoveredLeverage[0]),
        }),
      ];
    }
  }

  debate.composure = clamp(debate.composure - composureDamage, 0, debate.maxComposure);
  debate.playerMomentum += composureDamage - opponentCounterDamage;
  const maxPComp = debate.maxPlayerComposure ?? 100;
  if (typeof debate.playerComposure === "number") {
    debate.playerComposure = clamp(
      debate.playerComposure - opponentCounterDamage,
      0,
      maxPComp
    );
  }

  debate.history.push({
    round: debate.round,
    card: cardType,
    opponentCard,
    delta: composureDamage,
    counterDelta: opponentCounterDamage,
    matched,
  });

  if (Array.isArray(debate.opponentCardHistory)) {
    (debate.opponentCardHistory as string[]).push(opponentCard);
  }

  // Render authentic classical repartee lines from narrative templates!
  const loc = state.locations[player.locationId];
  const playerLine = narrative.renderDialogue(
    `debate.card_${cardType}`,
    { listener: target.name, speaker: player.name },
    { state, speaker: player, listener: target, location: loc }
  );
  const opponentLine = narrative.renderDialogue(
    `debate.card_${opponentCard}`,
    { listener: player.name, speaker: target.name },
    { state, speaker: target, listener: player, location: loc }
  );
  const spokenList = Array.isArray(debate.spokenHistory)
    ? (debate.spokenHistory as Array<{ round: number; playerLine: string; opponentLine: string }>)
    : [];
  spokenList.push({ round: debate.round, playerLine, opponentLine });
  debate.spokenHistory = spokenList;

  const cardLabel = getCardLabel(cardType);
  const oppLabel = getCardLabel(opponentCard);
  const logEntry = matched
    ? t("sim:rhetoric.debateRoundMatched", {
        round: debate.round,
        player: player.name,
        card: cardLabel,
        target: target.name,
        damage: composureDamage,
        remaining: debate.composure,
        oppCard: oppLabel,
        counter: opponentCounterDamage,
      })
    : t("sim:rhetoric.debateRoundMismatched", {
        round: debate.round,
        player: player.name,
        card: cardLabel,
        target: target.name,
        damage: composureDamage,
        remaining: debate.composure,
        oppCard: oppLabel,
        counter: opponentCounterDamage,
      });

  if (Array.isArray(debate.logs)) {
    (debate.logs as string[]).push(logEntry);
  } else {
    debate.logs = [logEntry];
  }

  const currentRound = debate.round;
  const remainingComposure = debate.composure;
  const currentMomentum = debate.playerMomentum;
  const shouldFinish =
    debate.composure <= 0 ||
    (typeof debate.playerComposure === "number" && debate.playerComposure <= 0) ||
    debate.round >= debate.maxRounds;

  state.rngState = activeRng.getState();

  if (shouldFinish) {
    const outcome = resolveDebateOutcome(state, hooks, narrative, activeRng);
    if (outcome.won) {
      recordCouncilMissionProgress(state, state.playerCharId, "debate", target.id, {
        won: true,
      });
    }
    return {
      ok: true,
      round: currentRound,
      card: cardType,
      opponentCard,
      matched,
      multiplier,
      composureDamage,
      opponentCounterDamage,
      remainingComposure,
      playerMomentum: currentMomentum,
      finished: true,
      won: outcome.won,
      playerLine,
      opponentLine,
      logEntry,
      outcomeResult: outcome,
    };
  }

  debate.round += 1;
  return {
    ok: true,
    round: currentRound,
    card: cardType,
    opponentCard,
    matched,
    multiplier,
    composureDamage,
    opponentCounterDamage,
    remainingComposure,
    playerMomentum: currentMomentum,
    finished: false,
    playerLine,
    opponentLine,
    logEntry,
  };
}

export function submitMemorialWithCourtDebate(
  state: WorldState,
  input: {
    kind: MemorialKind;
    stagingLocationId?: string;
    targetLocationId?: string;
    nomineeCharId?: string;
  },
  rng?: DeterministicRNG,
  narrative: NarrativeProvider = defaultNarrativeProvider
): {
  ok: boolean;
  approvedImmediately: boolean;
  debate: PendingDebateState | null;
  challengerCharId?: string;
  memorial?: PendingCourtMemorialState;
  message: string;
} {
  const careerExports = careerModule as unknown as Record<string, unknown>;
  const submitKey = ["submitCouncil", "Memorial"].join("");
  const submitFn = careerExports[submitKey] as
    | ((
        s: WorldState,
        inp: {
          kind: MemorialKind;
          stagingLocationId?: string;
          targetLocationId?: string;
          nomineeCharId?: string;
        },
        actorId?: string
      ) => {
        ok: boolean;
        approvedImmediately: boolean;
        challengerCharId?: string;
        memorial?: PendingCourtMemorialState;
        message: string;
      })
    | undefined;

  if (typeof submitFn !== "function") {
    return {
      ok: false,
      approvedImmediately: false,
      debate: null,
      message: t("sim:rhetoric.noOngoingDebate"),
    };
  }

  const res = submitFn(state, input, state.playerCharId);
  if (!res.ok || res.approvedImmediately || !res.challengerCharId) {
    return {
      ok: res.ok,
      approvedImmediately: res.approvedImmediately,
      debate: null,
      challengerCharId: res.challengerCharId,
      memorial: res.memorial,
      message: res.message,
    };
  }

  const debate = startDebate(
    state,
    {
      targetCharId: res.challengerCharId,
      topicKey: res.memorial?.title || "court_debate",
      stakes: "court_debate",
      stakeKind: "court_debate",
    },
    null,
    rng,
    narrative
  );

  return {
    ok: true,
    approvedImmediately: false,
    debate,
    challengerCharId: res.challengerCharId,
    memorial: res.memorial,
    message: res.message,
  };
}
