// Persistent Memory & Grudge Graph, mid-battle recognition, non-save-scum Defeat Adventures,
// and Legacy Inheritance (薪火衣钵传承).
// Zero imports from React, DOM, Canvas, WebGL, Audio, or MyGo IPC.
// Zero hardcoded pack/character/city/sect IDs or names.

import { extractSurname, t } from "../i18n/core";
import { clearCharacterFactionOffice } from "./dayinCanon";
import { defaultNarrativeProvider } from "./narrative";
import { DeterministicRNG } from "./rng";
import {
  addCharacterIntimidationBonus,
  ensurePlayerCareerStats,
  incrementCharacterJailbreakBonus,
  nextMonotonicMemoryId,
  setCharacterImprisoned,
} from "./stateStore";
import type {
  BiographyScroll,
  Character,
  MemoryEdge,
  MemoryEdgeType,
  NarrativeProvider,
  NemesisEntry,
  PendingInheritanceState,
  TrackId,
  WorldState,
} from "./types";

export const GRATITUDE_EDGE_TYPES: readonly MemoryEdgeType[] = [
  "saved_life",
  "mentored",
  "generous_gift",
];

export const GRUDGE_EDGE_TYPES: readonly MemoryEdgeType[] = [
  "betrayal",
  "conquered_home",
  "crippled",
  "slain_kin_or_master",
];

export type DefeatContext = "daily" | "field" | "duel" | "battle" | "execution";

export type DefeatOutcomeKind =
  | "scarred"
  | "broken_arm_pivot"
  | "captured_jailbreak"
  | "exiled"
  | "death";

export interface BattleRecognitionResult {
  recognized: boolean;
  action: "none" | "stand_down" | "defect";
  gratitudeScore: number;
  grudgeScore: number;
  dominantEdgeType?: MemoryEdgeType;
  message: string;
}

export interface DefeatAdventureResult {
  ok: boolean;
  outcome: DefeatOutcomeKind;
  charId: string;
  victorCharId?: string;
  traitAdded?: string;
  cardUnlocked?: string;
  innerArtUnlocked?: string;
  newLocationId?: string;
  imprisoned?: boolean;
  healthAfter: number;
  inheritanceTriggered: boolean;
  message: string;
}

export interface InheritanceCandidate {
  charId: string;
  relation: "sworn_sibling" | "heir" | "disciple";
  name: string;
  score: number;
  inheritedWealth: number;
  inheritedItems: string[];
  inheritedCards: string[];
}

export interface LegacyInheritanceResult {
  ok: boolean;
  deceasedCharId: string;
  successorCharId: string;
  successorName: string;
  inheritedWealth: number;
  inheritedItems: string[];
  inheritedCards: string[];
  inheritedInnerArts: string[];
  inheritedGrudges: number;
  message: string;
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

export function isGratitudeEdge(type: MemoryEdgeType): boolean {
  return GRATITUDE_EDGE_TYPES.includes(type);
}

export function isGrudgeEdge(type: MemoryEdgeType): boolean {
  return GRUDGE_EDGE_TYPES.includes(type);
}

export const MAX_MEMORY_GRAPH_EDGES = 480;

export function recordMemoryEdge(
  state: WorldState,
  fromCharId: string,
  toCharId: string,
  type: MemoryEdgeType,
  weight: number,
  noteKey: string,
  params?: Record<string, string | number>
): MemoryEdge | null {
  if (!fromCharId || !toCharId || fromCharId === toCharId) return null;
  if (!state.characters[fromCharId] || !state.characters[toCharId]) return null;

  const cleanWeight = Math.max(1, Math.round(weight));
  // Merge repeated routine NPC-to-NPC edges of the exact same pair & type to prevent O(E) bloat
  const isRoutineNpcPair =
    fromCharId !== state.playerCharId &&
    toCharId !== state.playerCharId &&
    type !== "slain_kin_or_master";
  if (isRoutineNpcPair) {
    const existing = state.memoryGraph.find(
      (e) => e.fromCharId === fromCharId && e.toCharId === toCharId && e.type === type
    );
    if (existing) {
      existing.weight = clamp(Math.round(existing.weight + cleanWeight * 0.6), 1, 160);
      existing.createdYear = state.year;
      existing.createdMonth = state.month;
      existing.createdDay = state.day;
      return existing;
    }
  }

  const edge: MemoryEdge = {
    id: nextMonotonicMemoryId(state),
    fromCharId,
    toCharId,
    type,
    weight: cleanWeight,
    noteKey,
    params: params ? { ...params } : undefined,
    createdYear: state.year,
    createdMonth: state.month,
    createdDay: state.day,
  };
  state.memoryGraph.push(edge);
  state.statsCounters.memoryEdgesCreated += 1;
  return edge;
}

/**
 * Bounds MemoryGraph size over multi-decade campaigns:
 * 1. Prunes edges where both endpoints are deceased non-player characters.
 * 2. Preserves all player-involved edges and high-severity historical blood feuds,
 *    evicting oldest low-weight routine NPC sparring edges when exceeding maxEdges.
 */
export function compactMemoryGraph(
  state: WorldState,
  maxEdges = MAX_MEMORY_GRAPH_EDGES
): void {
  const playerId = state.playerCharId;
  const aliveFiltered = state.memoryGraph.filter((edge) => {
    if (edge.fromCharId === playerId || edge.toCharId === playerId) return true;
    const fAlive = state.characters[edge.fromCharId]?.alive ?? false;
    const tAlive = state.characters[edge.toCharId]?.alive ?? false;
    return fAlive || tAlive;
  });

  if (aliveFiltered.length <= maxEdges) {
    state.memoryGraph = aliveFiltered;
    return;
  }

  const scored = aliveFiltered.map((edge, idx) => {
    const involvesPlayer = edge.fromCharId === playerId || edge.toCharId === playerId;
    const isMajorFeud =
      edge.type === "slain_kin_or_master" ||
      edge.type === "conquered_home" ||
      edge.type === "crippled";
    const priority =
      (involvesPlayer ? 100_000 : 0) +
      (isMajorFeud ? 10_000 : 0) +
      edge.weight * 20 +
      idx;
    return { edge, idx, priority };
  });

  scored.sort((a, b) => b.priority - a.priority);
  const kept = scored
    .slice(0, maxEdges)
    .sort((a, b) => a.idx - b.idx)
    .map((x) => x.edge);
  state.memoryGraph = kept;
}

export function getOutgoingEdges(
  state: WorldState,
  charId: string,
  type?: MemoryEdgeType
): MemoryEdge[] {
  return state.memoryGraph.filter(
    (e) => e.fromCharId === charId && (type === undefined || e.type === type)
  );
}

export function getIncomingEdges(
  state: WorldState,
  charId: string,
  type?: MemoryEdgeType
): MemoryEdge[] {
  return state.memoryGraph.filter(
    (e) => e.toCharId === charId && (type === undefined || e.type === type)
  );
}

export function getIncomingGrudges(
  state: WorldState,
  charId: string
): MemoryEdge[] {
  return state.memoryGraph.filter(
    (e) => e.toCharId === charId && isGrudgeEdge(e.type)
  );
}

export function getOutgoingGrudges(
  state: WorldState,
  charId: string
): MemoryEdge[] {
  return state.memoryGraph.filter(
    (e) => e.fromCharId === charId && isGrudgeEdge(e.type)
  );
}

export function getRelationshipScore(
  state: WorldState,
  fromCharId: string,
  toCharId: string
): number {
  let score = 0;
  for (const edge of state.memoryGraph) {
    if (edge.fromCharId !== fromCharId || edge.toCharId !== toCharId) continue;
    score += isGratitudeEdge(edge.type) ? edge.weight : -edge.weight;
  }
  return score;
}

export function getMemorySummaryForCharacter(
  state: WorldState,
  charId: string
): {
  gratitudesCount: number;
  grudgesCount: number;
  totalGratitudeWeight: number;
  totalGrudgeWeight: number;
} {
  let gratitudesCount = 0;
  let grudgesCount = 0;
  let totalGratitudeWeight = 0;
  let totalGrudgeWeight = 0;

  for (const edge of state.memoryGraph) {
    if (edge.fromCharId !== charId && edge.toCharId !== charId) continue;
    if (isGratitudeEdge(edge.type)) {
      gratitudesCount += 1;
      totalGratitudeWeight += edge.weight;
    } else {
      grudgesCount += 1;
      totalGrudgeWeight += edge.weight;
    }
  }

  return {
    gratitudesCount,
    grudgesCount,
    totalGratitudeWeight,
    totalGrudgeWeight,
  };
}

export function getCharacterNemesisEntry(
  state: WorldState,
  charId: string
): NemesisEntry | null {
  return state.nemesisRegistry?.[charId] ?? null;
}

export function getActiveNemesisEntries(state: WorldState): NemesisEntry[] {
  const registry = state.nemesisRegistry;
  if (!registry) return [];
  return Object.values(registry)
    .filter((entry) => !entry.resolved && Boolean(state.characters[entry.charId]?.alive))
    .sort((a, b) => b.tier - a.tier || a.formedDay - b.formedDay || a.charId.localeCompare(b.charId));
}

export function hasIrreconcilableBloodFeud(
  state: WorldState,
  charId: string,
  againstCharId = state.playerCharId
): boolean {
  const entry = state.nemesisRegistry?.[charId];
  if (!entry || entry.resolved || entry.kind !== "blood_avenger" || entry.tier < 3) {
    return false;
  }
  return state.memoryGraph.some(
    (e) =>
      e.fromCharId === charId &&
      e.toCharId === againstCharId &&
      e.type === "slain_kin_or_master" &&
      e.weight >= 75
  );
}

export function attenuateMemoryGrudges(
  state: WorldState,
  targetCharId: string,
  playerCharId = state.playerCharId,
  reductionRatio = 0.7
): { edgesAffected: number; totalWeightRemoved: number } {
  const ratio = clamp(reductionRatio, 0.1, 1);
  let edgesAffected = 0;
  let totalWeightRemoved = 0;
  const kept: MemoryEdge[] = [];

  for (const edge of state.memoryGraph) {
    const isPairGrudge =
      isGrudgeEdge(edge.type) &&
      ((edge.fromCharId === targetCharId && edge.toCharId === playerCharId) ||
        (edge.fromCharId === playerCharId && edge.toCharId === targetCharId));
    if (!isPairGrudge) {
      kept.push(edge);
      continue;
    }
    edgesAffected += 1;
    const nextWeight = Math.floor(edge.weight * (1 - ratio));
    if (nextWeight < 5) {
      totalWeightRemoved += edge.weight;
      continue;
    }
    totalWeightRemoved += edge.weight - nextWeight;
    edge.weight = nextWeight;
    kept.push(edge);
  }

  state.memoryGraph = kept;
  return { edgesAffected, totalWeightRemoved };
}

export function evaluateBattleRecognition(
  state: WorldState,
  officerCharId: string,
  opponentCharId: string,
  rng?: DeterministicRNG
): BattleRecognitionResult {
  const officer = state.characters[officerCharId];
  const opponent = state.characters[opponentCharId];
  if (!officer || !opponent || !officer.alive || officerCharId === opponentCharId) {
    return {
      recognized: false,
      action: "none",
      gratitudeScore: 0,
      grudgeScore: 0,
      message: "",
    };
  }

  const edges = state.memoryGraph.filter(
    (e) => e.fromCharId === officerCharId && e.toCharId === opponentCharId
  );
  let gratitudeScore = 0;
  let grudgeScore = 0;
  let savedLifeWeight = 0;
  let mentoredWeight = 0;
  let dominantEdgeType: MemoryEdgeType | undefined;
  let maxGratitudeWeight = 0;

  for (const e of edges) {
    if (isGratitudeEdge(e.type)) {
      gratitudeScore += e.weight;
      if (e.type === "saved_life") savedLifeWeight += e.weight;
      if (e.type === "mentored") mentoredWeight += e.weight;
      if (e.weight > maxGratitudeWeight) {
        maxGratitudeWeight = e.weight;
        dominantEdgeType = e.type;
      }
    } else {
      grudgeScore += e.weight;
    }
  }

  const net = gratitudeScore - grudgeScore;
  const hasHighBond =
    savedLifeWeight >= 30 ||
    mentoredWeight >= 35 ||
    (gratitudeScore >= 50 && net >= 40);

  if (!hasHighBond || net < 25) {
    return {
      recognized: false,
      action: "none",
      gratitudeScore,
      grudgeScore,
      message: "",
    };
  }

  const officerOrg = officer.orgId ? state.organizations[officer.orgId] : undefined;
  const isOrgLeader = officerOrg?.leaderId === officer.id;
  const canDefect = Boolean(
    !isOrgLeader &&
      opponent.orgId &&
      opponent.orgId !== officer.orgId &&
      state.organizations[opponent.orgId]
  );

  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  const defectScore =
    savedLifeWeight * 0.6 +
    mentoredWeight * 0.4 +
    officer.personality.righteous * 0.3 -
    officer.personality.cautious * 0.2;

  let action: "stand_down" | "defect" = "stand_down";
  if (canDefect && (defectScore >= 60 || activeRng.next() < 0.35)) {
    action = "defect";
  }

  state.rngState = activeRng.getState();

  const message =
    action === "defect"
      ? t("sim:memory.battleRecDefect", { officer: officer.name, opponent: opponent.name })
      : t("sim:memory.battleRecStandDown", { officer: officer.name, opponent: opponent.name });

  return {
    recognized: true,
    action,
    gratitudeScore,
    grudgeScore,
    dominantEdgeType,
    message,
  };
}

export function applyBattleRecognition(
  state: WorldState,
  officerCharId: string,
  opponentCharId: string,
  action: "stand_down" | "defect"
): boolean {
  const officer = state.characters[officerCharId];
  const opponent = state.characters[opponentCharId];
  if (!officer || !opponent || !officer.alive) return false;

  if (action === "defect" && opponent.orgId && state.organizations[opponent.orgId]) {
    const newOrg = state.organizations[opponent.orgId]!;
    clearCharacterFactionOffice(state, officer, officer.orgId);
    officer.orgId = newOrg.id;
    officer.track = newOrg.track;
    officer.rank = Math.min(2, officer.rank);
    officer.affinityToPlayer = clamp(officer.affinityToPlayer + 25, -100, 100);
    state.chronicleLog.push({
      year: state.year,
      month: state.month,
      day: state.day,
      text: t("sim:memory.battleRecDefectChronicle", {
        officer: officer.name,
        opponent: opponent.name,
        org: newOrg.name,
      }),
    });
    return true;
  }

  state.chronicleLog.push({
    year: state.year,
    month: state.month,
    day: state.day,
    text: t("sim:memory.battleRecStandDownChronicle", {
      officer: officer.name,
      opponent: opponent.name,
    }),
  });
  return true;
}

function selectScarTraitId(state: WorldState, char: Character): string {
  const unowned = Object.values(state.traits).find(
    (t) => t.category === "scar" && !char.traits.includes(t.id)
  );
  if (unowned) return unowned.id;
  const anyScar = Object.values(state.traits).find((t) => t.category === "scar");
  return anyScar?.id ?? "scar_face";
}

function selectImpairmentTraitId(state: WorldState, char: Character): string {
  const unowned = Object.values(state.traits).find(
    (t) =>
      t.category === "impairment" &&
      (t.statMods?.martial ?? 0) < 0 &&
      !char.traits.includes(t.id)
  );
  if (unowned) return unowned.id;
  const anyImpairment = Object.values(state.traits).find(
    (t) => t.category === "impairment"
  );
  return anyImpairment?.id ?? "broken_arm";
}

function getLocalizedKeywords(key: string): string[] {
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

function selectCrippledPivotCardId(
  state: WorldState,
  char: Character,
  rng: DeterministicRNG
): string | undefined {
  const cards = Object.values(state.martialCards).sort((a, b) =>
    a.id.localeCompare(b.id)
  );
  const keywords = getLocalizedKeywords("sim:memory.crippledCardKeywords");
  const crippledMatching = cards.filter((c) => {
    if (char.martialCards.includes(c.id)) return false;
    const nameLower = c.name.toLowerCase();
    const descLower = c.description.toLowerCase();
    return (
      keywords.some((kw) => nameLower.includes(kw) || descLower.includes(kw)) ||
      c.effect === "dash_bleed"
    );
  });
  if (crippledMatching.length > 0) {
    return crippledMatching[0]!.id;
  }
  const unownedHighTier = cards
    .filter((c) => !char.martialCards.includes(c.id))
    .sort((a, b) => b.tier - a.tier || b.damage - a.damage || a.id.localeCompare(b.id));
  if (unownedHighTier.length > 0) {
    return unownedHighTier[0]!.id;
  }
  return rng.pick(cards)?.id;
}

function selectCrippledPivotInnerArtId(
  state: WorldState,
  char: Character
): string | undefined {
  const arts = Object.values(state.innerArts).sort((a, b) =>
    a.id.localeCompare(b.id)
  );
  const keywords = getLocalizedKeywords("sim:memory.crippledInnerArtKeywords");
  let pivot = arts.find((a) => {
    if (char.innerArts.includes(a.id)) return false;
    const nameLower = a.name.toLowerCase();
    return (
      a.passive === "crippled_surge" ||
      keywords.some((kw) => nameLower.includes(kw))
    );
  });
  return pivot?.id;
}

/**
 * Awakens the Crippled-Sword Mastery blessing (+14 Martial) ONLY after a warrior
 * who suffered an impairment trait triumphs in a real non-sparring duel, preventing
 * intentional defeat farming while rewarding true Wuxia perseverance.
 */
export function tryAwakenCrippledMastery(
  state: WorldState,
  char: Character
): string | undefined {
  const hasImpairment = char.traits.some((tId) => {
    const def = state.traits[tId];
    return def?.category === "impairment" || tId === "broken_arm";
  });
  if (!hasImpairment) return undefined;

  const blessingKeywords = getLocalizedKeywords("sim:memory.crippledBlessingKeywords");
  const blessing = Object.values(state.traits).find((tr) => {
    if (tr.category !== "blessing") return false;
    const nameLower = tr.name.toLowerCase();
    const descLower = tr.description.toLowerCase();
    return (
      tr.id === "broken_arm_master" ||
      blessingKeywords.some((kw) => nameLower.includes(kw) || descLower.includes(kw))
    );
  });
  if (!blessing || char.traits.includes(blessing.id)) return undefined;
  char.traits.push(blessing.id);
  return blessing.id;
}

function selectExileDestination(
  state: WorldState,
  char: Character,
  victorCharId: string | undefined,
  rng: DeterministicRNG
): string {
  const victorOrgId = victorCharId
    ? state.characters[victorCharId]?.orgId ?? null
    : null;
  const allLocs = Object.values(state.locations).sort((a, b) =>
    a.id.localeCompare(b.id)
  );
  const currentLoc = state.locations[char.locationId];

  // Prefer nearby stronghold / sect / port not owned by victor
  const neighborIds = new Set<string>();
  for (const r of state.roads) {
    if (r.from === char.locationId) neighborIds.add(r.to);
    if (r.to === char.locationId) neighborIds.add(r.from);
  }
  for (const t of state.trails) {
    if (t.from === char.locationId) neighborIds.add(t.to);
    if (t.to === char.locationId) neighborIds.add(t.from);
  }

  const nearbyRefuge = allLocs.filter(
    (l) =>
      l.id !== char.locationId &&
      neighborIds.has(l.id) &&
      l.ownerOrgId !== victorOrgId &&
      (l.type === "stronghold" || l.type === "sect" || l.type === "port")
  );
  if (nearbyRefuge.length > 0) {
    return (rng.pick(nearbyRefuge) ?? nearbyRefuge[0]!).id;
  }

  const anyRefuge = allLocs.filter(
    (l) =>
      l.id !== char.locationId &&
      l.ownerOrgId !== victorOrgId &&
      (l.type === "stronghold" || l.type === "sect" || l.type === "port")
  );
  if (anyRefuge.length > 0 && currentLoc) {
    anyRefuge.sort(
      (a, b) =>
        Math.hypot(a.x - currentLoc.x, a.y - currentLoc.y) -
        Math.hypot(b.x - currentLoc.x, b.y - currentLoc.y)
    );
    return anyRefuge[0]!.id;
  }

  const otherLocs = allLocs.filter((l) => l.id !== char.locationId);
  return (rng.pick(otherLocs) ?? allLocs[0])?.id ?? char.locationId;
}

export function resolveDefeatAdventure(
  state: WorldState,
  charId: string,
  options: {
    context?: DefeatContext;
    victorCharId?: string;
    lethal?: boolean;
    forcedOutcome?: DefeatOutcomeKind;
    rng?: DeterministicRNG;
    narrative?: NarrativeProvider;
  } = {}
): DefeatAdventureResult {
  const char = state.characters[charId];
  if (!char) {
    return {
      ok: false,
      outcome: "scarred",
      charId,
      healthAfter: 0,
      inheritanceTriggered: false,
      message: t("sim:memory.charNotFound"),
    };
  }

  const activeRng = options.rng ?? new DeterministicRNG(state.rngState);
  const context: DefeatContext = options.context ?? "field";
  const isLethal =
    options.forcedOutcome === "death" ||
    options.lethal === true ||
    context === "execution";

  const victor = options.victorCharId
    ? state.characters[options.victorCharId]
    : undefined;

  const victorIsNemesis = Boolean(victor && state.nemesisRegistry?.[victor.id]);

  let outcome: DefeatOutcomeKind;
  if (options.forcedOutcome) {
    outcome = options.forcedOutcome;
  } else if (isLethal) {
    outcome = "death";
  } else if (
    options.lethal !== false &&
    !victorIsNemesis &&
    (context === "duel" || context === "battle") &&
    victor &&
    char.infamy >= 120 &&
    state.memoryGraph.some(
      (e) =>
        e.fromCharId === victor.id &&
        e.toCharId === char.id &&
        e.type === "slain_kin_or_master" &&
        e.weight >= 70
    ) &&
    activeRng.next() < 0.25
  ) {
    // High-infamy blood vendetta carries genuine 25% mortal stakes against a sworn avenger
    outcome = "death";
  } else {
    // Non-save-scum defeat adventures: daily/field/duel defeats roll weighted non-fatal outcomes
    const alreadyBroken = char.traits.some((tId) => {
      const def = state.traits[tId];
      return def?.category === "impairment" || tId === "broken_arm";
    });
    const weightedPool: Array<{ kind: DefeatOutcomeKind; weight: number }> = [
      { kind: "scarred", weight: 34 },
      { kind: "broken_arm_pivot", weight: alreadyBroken ? 8 : 22 },
      { kind: "captured_jailbreak", weight: 22 },
      { kind: "exiled", weight: 22 },
    ];
    const totalW = weightedPool.reduce((s, w) => s + w.weight, 0);
    let roll = activeRng.next() * totalW;
    outcome = "scarred";
    for (const entry of weightedPool) {
      roll -= entry.weight;
      if (roll <= 0) {
        outcome = entry.kind;
        break;
      }
    }
  }

  let traitAdded: string | undefined;
  let cardUnlocked: string | undefined;
  let innerArtUnlocked: string | undefined;
  let newLocationId: string | undefined;
  let imprisoned = false;
  let inheritanceTriggered = false;
  let message = "";

  if (outcome === "death") {
    char.alive = false;
    char.health = 0;
    if (victor) {
      recordMemoryEdge(
        state,
        char.id,
        victor.id,
        "slain_kin_or_master",
        80,
        "memory.slain_in_battle",
        { victim: char.name }
      );
    }
    if (char.id === state.playerCharId) {
      prepareLegacyInheritance(state, char.id, activeRng);
      inheritanceTriggered = true;
    }
    message = t("sim:memory.defeatDeath", { name: char.name });
  } else if (outcome === "scarred") {
    traitAdded = selectScarTraitId(state, char);
    if (!char.traits.includes(traitAdded)) {
      char.traits.push(traitAdded);
    }
    addCharacterIntimidationBonus(state, char.id, 12);
    char.infamy = clamp(char.infamy + 15, 0, 10_000);
    char.fame = clamp(char.fame + 10, 0, 10_000);
    char.health = clamp(Math.min(char.health, 32), 12, char.maxHealth);
    const traitName = state.traits[traitAdded]?.name ?? traitAdded;
    message = t("sim:memory.defeatScarred", { name: char.name, trait: traitName });
  } else if (outcome === "broken_arm_pivot") {
    traitAdded = selectImpairmentTraitId(state, char);
    if (!char.traits.includes(traitAdded)) {
      char.traits.push(traitAdded);
    }
    // Note: Crippled-Sword Mastery blessing is NOT awarded on initial defeat;
    // it awakens via tryAwakenCrippledMastery() upon winning a subsequent real duel!
    cardUnlocked = selectCrippledPivotCardId(state, char, activeRng);
    if (cardUnlocked && !char.martialCards.includes(cardUnlocked)) {
      char.martialCards.push(cardUnlocked);
    }
    innerArtUnlocked = selectCrippledPivotInnerArtId(state, char);
    if (innerArtUnlocked && !char.innerArts.includes(innerArtUnlocked)) {
      char.innerArts.push(innerArtUnlocked);
    }
    char.health = clamp(Math.min(char.health, 26), 10, char.maxHealth);
    if (victor) {
      recordMemoryEdge(
        state,
        char.id,
        victor.id,
        "crippled",
        60,
        "memory.broken_arm_feud",
        { detail: victor.name }
      );
    }
    const cardName = cardUnlocked
      ? state.martialCards[cardUnlocked]?.name ?? cardUnlocked
      : t("sim:memory.defeatDefaultCrippledCard");
    message = t("sim:memory.defeatBrokenArm", { name: char.name, card: cardName });
  } else if (outcome === "captured_jailbreak") {
    imprisoned = true;
    const captorLocId = victor?.locationId ?? char.locationId;
    if (state.locations[captorLocId]) {
      char.locationId = captorLocId;
      newLocationId = captorLocId;
    }
    setCharacterImprisoned(state, char.id, true);
    incrementCharacterJailbreakBonus(state, char.id);

    // Prison mentor / escape growth: prefer a local or non-ruler wandering master (never teleport an emperor into your cell)
    char.arts.stealth = clamp(char.arts.stealth + 1, 1, 5);
    const leaderIds = new Set(
      Object.values(state.organizations)
        .map((o) => o.leaderId)
        .filter((x): x is string => Boolean(x))
    );
    const eligibleMentors = Object.values(state.characters).filter(
      (c) =>
        c.alive &&
        c.id !== char.id &&
        c.id !== victor?.id &&
        c.arts.combat >= 3 &&
        !leaderIds.has(c.id)
    );
    const localMentors = eligibleMentors.filter((c) => c.locationId === char.locationId);
    const mentorPool = localMentors.length > 0 ? localMentors : eligibleMentors;
    const mentor = mentorPool.sort((a, b) => b.stats.martial - a.stats.martial)[0];
    if (mentor) {
      const mentorCard = mentor.martialCards.find(
        (cid) => !char.martialCards.includes(cid) && (state.martialCards[cid]?.tier ?? 1) <= 2
      );
      if (mentorCard) {
        char.martialCards.push(mentorCard);
        cardUnlocked = mentorCard;
      }
      recordMemoryEdge(
        state,
        char.id,
        mentor.id,
        "mentored",
        35,
        "memory.prison_mentor",
        { detail: mentor.name }
      );
    }
    char.health = clamp(Math.min(char.health, 28), 12, char.maxHealth);
    message = t("sim:memory.defeatCaptured", { name: char.name });
  } else {
    // exiled
    newLocationId = selectExileDestination(state, char, victor?.id, activeRng);
    char.locationId = newLocationId;
    if (char.id === state.playerCharId) {
      const pSquad = state.squads[state.playerSquadId];
      const destLoc = state.locations[newLocationId];
      if (pSquad && destLoc) {
        pSquad.path = [newLocationId];
        pSquad.edgeIndex = 0;
        pSquad.edgeProgress = 0;
        pSquad.destinationId = newLocationId;
        pSquad.pos = { x: destLoc.x, y: destLoc.y };
      }
    }
    char.wealth = Math.max(0, Math.round(char.wealth * 0.8));
    char.health = clamp(Math.min(char.health, 30), 12, char.maxHealth);
    if (victor) {
      recordMemoryEdge(
        state,
        char.id,
        victor.id,
        "betrayal",
        35,
        "memory.exiled_defeat",
        { detail: victor.name }
      );
    }
    const destName = state.locations[newLocationId]?.name ?? newLocationId;
    message = t("sim:memory.defeatExiled", { name: char.name, dest: destName });
  }

  state.chronicleLog.push({
    year: state.year,
    month: state.month,
    day: state.day,
    text: message,
  });

  const narrative = options.narrative ?? defaultNarrativeProvider;
  const loc = state.locations[char.locationId];
  const fallbackRealm = t("sim:memory.defaultRealm");
  state.gazette.push({
    id: `gaz_defeat_${state.totalDays}_${state.gazette.length + 1}`,
    year: state.year,
    month: state.month,
    day: state.day,
    regionId: loc?.regionId,
    locationId: loc?.id,
    category: "jianghu",
    templateKey: "jianghu.defeat_adventure",
    params: { actor: char.name, location: loc?.name ?? fallbackRealm },
    text:
      state.narrativeTemplates["jianghu.defeat_adventure"] !== undefined
        ? narrative.renderRumor(
            "jianghu.defeat_adventure",
            { actor: char.name, location: loc?.name ?? fallbackRealm },
            { state, speaker: char, location: loc }
          )
        : message,
  });

  state.rngState = activeRng.getState();

  return {
    ok: true,
    outcome,
    charId: char.id,
    victorCharId: victor?.id,
    traitAdded,
    cardUnlocked,
    innerArtUnlocked,
    newLocationId,
    imprisoned,
    healthAfter: char.health,
    inheritanceTriggered,
    message,
  };
}

function previewLegacyTransfer(
  deceased: Character
): {
  inheritedWealth: number;
  inheritedItems: string[];
  inheritedCards: string[];
} {
  const items = deceased.treasures.slice();
  for (const eqId of [
    deceased.equippedWeaponId,
    deceased.equippedArmorId,
    deceased.equippedSteedId,
  ]) {
    if (eqId && !items.includes(eqId)) {
      items.push(eqId);
    }
  }
  return {
    inheritedWealth: Math.round(deceased.wealth * 0.7),
    inheritedItems: items,
    inheritedCards: deceased.martialCards.slice(),
  };
}

export function getInheritanceCandidates(
  state: WorldState,
  deceasedCharId: string,
  rng?: DeterministicRNG
): InheritanceCandidate[] {
  const deceased = state.characters[deceasedCharId];
  if (!deceased) return [];

  const preview = previewLegacyTransfer(deceased);
  const candidateMap = new Map<
    string,
    { char: Character; relation: "sworn_sibling" | "heir" | "disciple"; score: number }
  >();

  const register = (
    char: Character | undefined,
    relation: "sworn_sibling" | "heir" | "disciple",
    score: number
  ) => {
    if (!char || !char.alive || char.id === deceasedCharId) return;
    const prev = candidateMap.get(char.id);
    if (!prev || score > prev.score) {
      candidateMap.set(char.id, { char, relation, score });
    }
  };

  for (const id of deceased.swornSiblings ?? []) {
    register(state.characters[id], "sworn_sibling", 100);
  }
  for (const id of deceased.heirIds ?? []) {
    register(state.characters[id], "heir", 95);
  }
  for (const id of deceased.discipleIds ?? []) {
    register(state.characters[id], "disciple", 90);
  }

  // Also inspect reverse masterId links and MemoryGraph gratitude/mentorship edges
  for (const ch of Object.values(state.characters)) {
    if (!ch.alive || ch.id === deceasedCharId) continue;
    if (ch.masterId === deceasedCharId) {
      register(ch, "disciple", 88);
    }
    if (ch.swornSiblings?.includes(deceasedCharId)) {
      register(ch, "sworn_sibling", 96);
    }
  }

  const isElderOrMentorOfDeceased = (char: Character): boolean => {
    if (deceased.masterId === char.id) return true;
    if (char.discipleIds?.includes(deceasedCharId)) return true;
    if (char.heirIds?.includes(deceasedCharId)) return true;
    const isTrueDisciple =
      Boolean(deceased.discipleIds?.includes(char.id)) || char.masterId === deceasedCharId;
    if (
      !isTrueDisciple &&
      state.memoryGraph.some(
        (e) =>
          e.fromCharId === deceasedCharId &&
          e.toCharId === char.id &&
          e.type === "mentored"
      )
    ) {
      return true;
    }
    return false;
  };

  for (const edge of state.memoryGraph) {
    if (edge.toCharId === deceasedCharId && isGratitudeEdge(edge.type)) {
      const ch = state.characters[edge.fromCharId];
      if (ch && ch.alive && ch.id !== deceasedCharId && !isElderOrMentorOfDeceased(ch)) {
        const rel =
          edge.type === "mentored"
            ? "disciple"
            : edge.type === "saved_life"
            ? "sworn_sibling"
            : "disciple";
        register(ch, rel, 50 + edge.weight);
      }
    }
  }

  // Fallback: closest org protégé or youngest capable character at same/nearby location
  if (candidateMap.size === 0) {
    const alivePool = Object.values(state.characters)
      .filter((c) => c.alive && c.id !== deceasedCharId)
      .sort((a, b) => {
        const sameOrgA = deceased.orgId && a.orgId === deceased.orgId ? 1 : 0;
        const sameOrgB = deceased.orgId && b.orgId === deceased.orgId ? 1 : 0;
        if (sameOrgB !== sameOrgA) return sameOrgB - sameOrgA;
        const sameLocA = a.locationId === deceased.locationId ? 1 : 0;
        const sameLocB = b.locationId === deceased.locationId ? 1 : 0;
        if (sameLocB !== sameLocA) return sameLocB - sameLocA;
        return b.affinityToPlayer - a.affinityToPlayer || a.id.localeCompare(b.id);
      });

    for (const ch of alivePool.slice(0, 3)) {
      const rel: "sworn_sibling" | "heir" | "disciple" =
        ch.age + 10 <= deceased.age
          ? "disciple"
          : deceased.orgId && ch.orgId === deceased.orgId
          ? "sworn_sibling"
          : "heir";
      register(ch, rel, 30 + Math.max(0, ch.affinityToPlayer));
    }
  }

  // Extreme edge case: world only had 1 alive character -> generate loyal disciple protégé
  if (candidateMap.size === 0) {
    const activeRng = rng ?? new DeterministicRNG(state.rngState);
    const protegeId = `char_protege_${state.totalDays}_${Object.keys(state.characters).length + 1}`;
    const inheritedSurname = extractSurname(deceased.name, {
      explicitSurname: deceased.surname,
      extraCompoundSurnames: state.compoundSurnames,
    });
    const protege: Character = {
      id: protegeId,
      name: t("sim:memory.protegeName", { surname: inheritedSurname }),
      ...(inheritedSurname ? { surname: inheritedSurname } : {}),
      title: t("sim:memory.protegeTitle"),
      gender: "male",
      age: Math.max(18, Math.min(26, deceased.age - 15)),
      health: 100,
      maxHealth: 100,
      alive: true,
      isCore: true,
      bio: t("sim:memory.protegeBio", { name: deceased.name }),
      stats: { ...deceased.stats },
      arts: { ...deceased.arts },
      traits: [],
      personality: { ...deceased.personality },
      wealth: 200,
      treasures: [],
      innerArts: deceased.innerArts.slice(0, 1),
      martialCards: deceased.martialCards.slice(0, 4),
      track: deceased.track,
      orgId: deceased.orgId,
      rank: Math.max(0, deceased.rank - 1),
      concurrentTitles: [],
      locationId: deceased.locationId,
      homeLocationId: deceased.locationId,
      portraitGene: { ...deceased.portraitGene },
      affinityToPlayer: 100,
      fame: 40,
      infamy: 0,
      swornSiblings: [],
      heirIds: [],
      discipleIds: [],
      masterId: deceased.id,
    };
    state.characters[protegeId] = protege;
    state.rngState = activeRng.getState();
    register(protege, "disciple", 40);
  }

  return Array.from(candidateMap.values())
    .sort((a, b) => b.score - a.score || a.char.id.localeCompare(b.char.id))
    .slice(0, 5)
    .map((entry) => ({
      charId: entry.char.id,
      relation: entry.relation,
      name: entry.char.name,
      score: entry.score,
      inheritedWealth: preview.inheritedWealth,
      inheritedItems: preview.inheritedItems,
      inheritedCards: preview.inheritedCards,
    }));
}

export function prepareLegacyInheritance(
  state: WorldState,
  deceasedCharId: string,
  rng?: DeterministicRNG
): PendingInheritanceState | null {
  const deceased = state.characters[deceasedCharId];
  if (!deceased) return null;

  const candidates = getInheritanceCandidates(state, deceasedCharId, rng);
  if (candidates.length === 0) return null;

  const pending: PendingInheritanceState = {
    deceasedCharId: deceased.id,
    deceasedName: deceased.name,
    candidates: candidates.map((c) => ({
      charId: c.charId,
      relation: c.relation,
      name: c.name,
      inheritedWealth: c.inheritedWealth,
      inheritedItems: c.inheritedItems,
      inheritedCards: c.inheritedCards,
    })),
  };

  state.pendingInheritance = pending;
  state.speed = "paused";
  state.autoPauseReason = "inheritance";
  return pending;
}

export function applyLegacyInheritance(
  state: WorldState,
  deceasedCharId: string,
  successorCharId: string,
  narrative: NarrativeProvider = defaultNarrativeProvider
): LegacyInheritanceResult {
  const deceased = state.characters[deceasedCharId];
  const successor = state.characters[successorCharId];
  if (!deceased || !successor || !successor.alive || deceasedCharId === successorCharId) {
    return {
      ok: false,
      deceasedCharId,
      successorCharId,
      successorName: successor?.name ?? "",
      inheritedWealth: 0,
      inheritedItems: [],
      inheritedCards: [],
      inheritedInnerArts: [],
      inheritedGrudges: 0,
      message: t("sim:memory.inheritanceInvalid"),
    };
  }

  deceased.alive = false;
  deceased.health = 0;

  // 1. Wealth fraction
  const inheritedWealth = Math.max(0, Math.round(deceased.wealth * 0.7));
  successor.wealth = clamp(successor.wealth + inheritedWealth, 0, 10_000_000);
  deceased.wealth = 0;

  // 2. Treasures & equipped gear
  const inheritedItems: string[] = [];
  for (const itemId of deceased.treasures) {
    successor.treasures.push(itemId);
    inheritedItems.push(itemId);
  }
  if (deceased.equippedWeaponId) {
    if (!successor.treasures.includes(deceased.equippedWeaponId)) {
      successor.treasures.push(deceased.equippedWeaponId);
      inheritedItems.push(deceased.equippedWeaponId);
    }
    if (!successor.equippedWeaponId) {
      successor.equippedWeaponId = deceased.equippedWeaponId;
    }
  }
  if (deceased.equippedArmorId) {
    if (!successor.treasures.includes(deceased.equippedArmorId)) {
      successor.treasures.push(deceased.equippedArmorId);
      inheritedItems.push(deceased.equippedArmorId);
    }
    if (!successor.equippedArmorId) {
      successor.equippedArmorId = deceased.equippedArmorId;
    }
  }
  if (deceased.equippedSteedId) {
    if (!successor.treasures.includes(deceased.equippedSteedId)) {
      successor.treasures.push(deceased.equippedSteedId);
      inheritedItems.push(deceased.equippedSteedId);
    }
    if (!successor.equippedSteedId) {
      successor.equippedSteedId = deceased.equippedSteedId;
    }
  }
  deceased.treasures = [];

  // 3. InnerArts & MartialCards (legacy manuals)
  const inheritedInnerArts: string[] = [];
  for (const ia of deceased.innerArts) {
    if (!successor.innerArts.includes(ia)) {
      successor.innerArts.push(ia);
      inheritedInnerArts.push(ia);
    }
  }
  const inheritedCards: string[] = [];
  for (const mc of deceased.martialCards) {
    if (!successor.martialCards.includes(mc)) {
      successor.martialCards.push(mc);
      inheritedCards.push(mc);
    }
  }

  // 4. Inherit slain_kin_or_master / crippled / betrayal blood-feuds
  let inheritedGrudges = 0;
  const existingGrudgeTargets = new Set(
    state.memoryGraph
      .filter((e) => e.fromCharId === successor.id && isGrudgeEdge(e.type))
      .map((e) => `${e.toCharId}|${e.type}`)
  );

  for (const edge of state.memoryGraph.slice()) {
    if (
      edge.fromCharId === deceased.id &&
      (edge.type === "slain_kin_or_master" ||
        edge.type === "crippled" ||
        edge.type === "betrayal" ||
        edge.type === "conquered_home")
    ) {
      const targetId = edge.toCharId;
      if (targetId === successor.id) continue;
      const key = `${targetId}|${edge.type}`;
      if (!existingGrudgeTargets.has(key)) {
        existingGrudgeTargets.add(key);
        recordMemoryEdge(
          state,
          successor.id,
          targetId,
          edge.type === "crippled" || edge.type === "slain_kin_or_master"
            ? edge.type
            : "slain_kin_or_master",
          Math.max(45, Math.round(edge.weight * 0.9)),
          "memory.inherited_feud",
          { predecessor: deceased.name }
        );
        inheritedGrudges += 1;
      }
    } else if (
      edge.toCharId === deceased.id &&
      edge.type === "slain_kin_or_master" &&
      edge.fromCharId !== successor.id
    ) {
      const culpritId = edge.fromCharId;
      const key = `${culpritId}|slain_kin_or_master`;
      if (!existingGrudgeTargets.has(key)) {
        existingGrudgeTargets.add(key);
        recordMemoryEdge(
          state,
          successor.id,
          culpritId,
          "slain_kin_or_master",
          Math.max(55, Math.round(edge.weight * 0.9)),
          "memory.inherited_feud",
          { predecessor: deceased.name }
        );
        inheritedGrudges += 1;
      }
    }
  }

  // Record reverence edge toward predecessor (and any incoming slain_kin_or_master culprit)
  recordMemoryEdge(
    state,
    successor.id,
    deceased.id,
    "mentored",
    85,
    "memory.legacy_torch",
    { predecessor: deceased.name }
  );

  // 5. Organization leadership continuity
  const prevSuccOrgId = successor.orgId;
  if (deceased.orgId && state.organizations[deceased.orgId]) {
    const org = state.organizations[deceased.orgId]!;
    if (org.leaderId === deceased.id) {
      org.leaderId = successor.id;
      successor.orgId = org.id;
      successor.track = org.track;
      successor.rank = Math.max(successor.rank, deceased.rank);
      const rankTitle = state.tracks?.[org.track]?.ranks.find(
        (r) => r.rank === successor.rank
      )?.title;
      if (rankTitle) {
        successor.title = rankTitle;
      }
      if (prevSuccOrgId && prevSuccOrgId !== org.id) {
        const prevOrg = state.organizations[prevSuccOrgId];
        if (prevOrg && prevOrg.leaderId === successor.id) {
          const replacement = Object.values(state.characters)
            .filter((c) => c.alive && c.orgId === prevOrg.id && c.id !== successor.id)
            .sort((a, b) => b.rank - a.rank || b.fame - a.fame || a.id.localeCompare(b.id))[0];
          prevOrg.leaderId = replacement ? replacement.id : null;
          if (replacement && replacement.rank < 4) {
            replacement.rank = 4;
          }
        }
        for (const loc of Object.values(state.locations)) {
          if (loc.ownerOrgId === prevSuccOrgId && loc.rulerCharId === successor.id) {
            loc.rulerCharId = prevOrg?.leaderId ?? null;
          }
        }
      }
    }
    for (const loc of Object.values(state.locations)) {
      if (loc.ownerOrgId === org.id && loc.rulerCharId === deceased.id) {
        loc.rulerCharId = successor.id;
      }
    }
  }

  // 6. Seamless protagonist switch (remove any lingering NPC squad previously owned by successor)
  for (const [sqId, sq] of Object.entries(state.squads)) {
    if (sqId !== state.playerSquadId && sq.ownerCharId === successor.id) {
      delete state.squads[sqId];
    }
  }
  state.playerCharId = successor.id;
  successor.affinityToPlayer = 100;
  const pSquad = state.squads[state.playerSquadId];
  const succLoc = state.locations[successor.locationId];
  if (pSquad) {
    pSquad.ownerCharId = successor.id;
    pSquad.orgId = successor.orgId;
    pSquad.name = t("sim:memory.squadName", { name: successor.name });
    pSquad.kind =
      successor.track === "merchant"
        ? "caravan"
        : successor.track === "court"
        ? "army"
        : "martial";
    pSquad.mode =
      successor.track === "sect" || successor.track === "outlaw"
        ? "martial"
        : "regular";
    pSquad.path = [successor.locationId];
    pSquad.edgeIndex = 0;
    pSquad.edgeProgress = 0;
    pSquad.destinationId = successor.locationId;
    if (succLoc) {
      pSquad.pos = { x: succLoc.x, y: succLoc.y };
    }
  }

  // Clean up companion queue (never keep the new player as their own companion) and dead predecessor's missions
  if (Array.isArray(state.playerCompanions)) {
    state.playerCompanions = state.playerCompanions.filter(
      (cid) => cid !== successor.id && cid !== deceased.id && state.characters[cid]?.alive
    );
  }
  if (state.activeMissions && state.activeMissions[deceased.id]) {
    delete state.activeMissions[deceased.id];
  }

  state.pendingInheritance = null;
  if (state.autoPauseReason === "inheritance") {
    state.autoPauseReason = null;
  }

  const msg = t("sim:memory.inheritanceChronicle", {
    deceased: deceased.name,
    successor: successor.name,
  });
  state.chronicleLog.push({
    year: state.year,
    month: state.month,
    day: state.day,
    text: msg,
  });

  const fallbackRealm = t("sim:memory.defaultRealm");
  state.gazette.push({
    id: `gaz_legacy_${state.totalDays}_${state.gazette.length + 1}`,
    year: state.year,
    month: state.month,
    day: state.day,
    regionId: succLoc?.regionId,
    locationId: succLoc?.id,
    category: "jianghu",
    templateKey: "legacy.inheritance",
    params: {
      predecessor: deceased.name,
      successor: successor.name,
      location: succLoc?.name ?? fallbackRealm,
    },
    text:
      state.narrativeTemplates["legacy.inheritance"] !== undefined
        ? narrative.renderRumor(
            "legacy.inheritance",
            {
              predecessor: deceased.name,
              successor: successor.name,
              location: succLoc?.name ?? fallbackRealm,
            },
            { state, speaker: successor, location: succLoc }
          )
        : t("sim:memory.inheritanceGazetteFallback", {
            year: state.year,
            month: state.month,
            deceased: deceased.name,
            successor: successor.name,
          }),
  });

  return {
    ok: true,
    deceasedCharId: deceased.id,
    successorCharId: successor.id,
    successorName: successor.name,
    inheritedWealth,
    inheritedItems,
    inheritedCards,
    inheritedInnerArts,
    inheritedGrudges,
    message: msg,
  };
}

// --- M4 Life-Biography Scroll & Endgame Summary Helpers ---

export interface BiographyBondEntry {
  charId: string;
  name: string;
  relationKind: "gratitude" | "grudge";
  edgeType: MemoryEdgeType;
  weight: number;
  direction: "incoming" | "outgoing";
}

export interface DetailedBiographyScroll extends BiographyScroll {
  careerTrack: TrackId;
  finalTitle: string;
  keyBonds: BiographyBondEntry[];
  achievements: string[];
  summaryText: string;
}

export interface GenerateBiographyOptions {
  endingKey?: string;
  endingTitle?: string;
  narrative?: NarrativeProvider;
}

const DEFAULT_ENDING_KEY_BY_TRACK: Record<TrackId, string> = {
  court: "ending_court_unification",
  sect: "ending_sect_supreme",
  merchant: "ending_merchant_hegemon",
  outlaw: "ending_outlaw_ascension",
};

function getDefaultEndingTitle(track: TrackId): string {
  return t(`sim:memory.defaultEndingTitle.${track}`);
}

function isNarrativeProvider(val: unknown): val is NarrativeProvider {
  return Boolean(
    val &&
      typeof val === "object" &&
      typeof (val as NarrativeProvider).renderDispatch === "function"
  );
}

export function generateBiographyScroll(
  state: WorldState,
  charId: string = state.playerCharId,
  endgameTrack?: TrackId,
  narrativeOrOptions?: NarrativeProvider | GenerateBiographyOptions
): DetailedBiographyScroll {
  const char = state.characters[charId] ?? state.characters[state.playerCharId];
  const resolvedCharId = char?.id ?? charId;
  const championName = char?.name ?? t("sim:memory.unknownHero");
  const track: TrackId = endgameTrack ?? char?.track ?? "court";

  const opts: GenerateBiographyOptions = isNarrativeProvider(narrativeOrOptions)
    ? { narrative: narrativeOrOptions }
    : narrativeOrOptions ?? {};
  const narrative = opts.narrative ?? defaultNarrativeProvider;

  const endingKey = opts.endingKey ?? DEFAULT_ENDING_KEY_BY_TRACK[track];
  const endingTitle = opts.endingTitle ?? getDefaultEndingTitle(track);

  const org = char?.orgId ? state.organizations[char.orgId] : undefined;
  const rankDef = state.tracks[track]?.ranks.find((r) => r.rank === (char?.rank ?? 0));
  const fallbackCombinedTitle =
    org && rankDef?.title
      ? t("sim:memory.orgTitleFormat", { org: org.name, title: rankDef.title })
      : org
      ? org.name
      : rankDef?.title ?? "";
  const finalTitle =
    char?.title && char.title.trim().length > 0
      ? char.title
      : fallbackCombinedTitle || endingTitle;

  const pStats = ensurePlayerCareerStats(state);
  const elapsedYears = Math.max(0, Math.floor(state.totalDays / 360));
  const startYear =
    typeof state.vars.start_year === "number"
      ? state.vars.start_year
      : pStats.startYear || Math.max(1, state.year - elapsedYears);
  const endYear = state.year;
  const yearsLived = Math.max(1, char?.age ?? Math.max(20, elapsedYears + 20));

  const isPlayerChampion = resolvedCharId === state.playerCharId;
  const majorBattles = isPlayerChampion
    ? Math.max(pStats.battlesParticipated, Number(state.vars.major_battles ?? 0))
    : Number(state.vars.major_battles ?? 0);
  const duelsWon = isPlayerChampion
    ? Math.max(pStats.duelsWon, Number(state.vars.duels_won ?? 0))
    : Number(state.vars.duels_won ?? 0);

  const memSummary = getMemorySummaryForCharacter(state, resolvedCharId);

  // Collect strongest gratitude & grudge bonds from MemoryGraph
  const keyBonds: BiographyBondEntry[] = state.memoryGraph
    .filter((e) => e.fromCharId === resolvedCharId || e.toCharId === resolvedCharId)
    .map((e) => {
      const otherId = e.fromCharId === resolvedCharId ? e.toCharId : e.fromCharId;
      const otherChar = state.characters[otherId];
      return {
        charId: otherId,
        name: otherChar?.name ?? otherId,
        relationKind: (isGratitudeEdge(e.type) ? "gratitude" : "grudge") as
          | "gratitude"
          | "grudge",
        edgeType: e.type,
        weight: e.weight,
        direction: (e.toCharId === resolvedCharId ? "incoming" : "outgoing") as
          | "incoming"
          | "outgoing",
      };
    })
    .sort((a, b) => b.weight - a.weight || a.charId.localeCompare(b.charId))
    .slice(0, 8);

  const controlledLocCount = char?.orgId
    ? Object.values(state.locations).filter((l) => l.ownerOrgId === char.orgId).length
    : 0;

  const listSep = t("sim:memory.listSeparator");
  const achievements: string[] = [];
  achievements.push(t("sim:memory.achEnding", { title: endingTitle }));
  achievements.push(
    t("sim:memory.achBattlesDuels", { battles: majorBattles, duels: duelsWon })
  );
  if (controlledLocCount > 0) {
    achievements.push(t("sim:memory.achControlledLocs", { count: controlledLocCount }));
  }
  if (char && char.treasures.length > 0) {
    const treasureNames = char.treasures
      .slice(0, 3)
      .map((tid) => state.items[tid]?.name ?? tid)
      .join(listSep);
    achievements.push(t("sim:memory.achTreasures", { items: treasureNames }));
  }
  if (char && char.innerArts.length > 0) {
    const artNames = char.innerArts
      .slice(0, 3)
      .map((aid) => state.innerArts[aid]?.name ?? aid)
      .join(listSep);
    achievements.push(t("sim:memory.achInnerArts", { arts: artNames }));
  }
  if (char && char.concurrentTitles.length > 0) {
    achievements.push(
      t("sim:memory.achConcurrentTitles", {
        titles: char.concurrentTitles.map((ct) => ct.titleName).join(listSep),
      })
    );
  }

  const logHighlights = state.chronicleLog
    .slice(-6)
    .map((entry) =>
      t("sim:memory.logHighlight", {
        year: entry.year,
        month: entry.month,
        text: entry.text,
      })
    );
  const bondHighlights = keyBonds
    .slice(0, 3)
    .map((b) =>
      b.relationKind === "gratitude"
        ? t("sim:memory.bondGratitude", {
            name: b.name,
            edgeType: b.edgeType,
            weight: b.weight,
          })
        : t("sim:memory.bondGrudge", {
            name: b.name,
            edgeType: b.edgeType,
            weight: b.weight,
          })
    );
  const highlights = [...achievements, ...bondHighlights, ...logHighlights].slice(0, 12);

  const footerLine = narrative.renderDispatch(
    "biography",
    "biography.footer",
    { speaker: championName, endingTitle },
    { state, speaker: char, org }
  );

  const bondClause =
    keyBonds.length > 0
      ? t("sim:memory.bondClauseWithKey", {
          gratitudes: memSummary.gratitudesCount,
          grudges: memSummary.grudgesCount,
          name: keyBonds[0]!.name,
        })
      : t("sim:memory.bondClauseEmpty", {
          gratitudes: memSummary.gratitudesCount,
          grudges: memSummary.grudgesCount,
        });

  const summaryText = t("sim:memory.biographySummary", {
    name: championName,
    finalTitle,
    age: yearsLived,
    startYear,
    track: t(`sim:memory.trackLabel.${track}`),
    endYear,
    endingTitle,
    battles: majorBattles,
    duels: duelsWon,
    bondClause,
    footer: footerLine,
  });

  const scroll: DetailedBiographyScroll = {
    championCharId: resolvedCharId,
    championName,
    track,
    careerTrack: track,
    endingKey,
    endingTitle,
    finalTitle,
    yearsLived,
    startYear,
    endYear,
    majorBattles,
    duelsWon,
    gratitudesCount: memSummary.gratitudesCount,
    grudgesCount: memSummary.grudgesCount,
    keyBonds,
    achievements,
    summary: summaryText,
    summaryText,
    highlights,
  };

  return scroll;
}
