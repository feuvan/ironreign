// Persistent Memory & Grudge Graph, mid-battle recognition, non-save-scum Defeat Adventures,
// and Legacy Inheritance (薪火衣钵传承).
// Zero imports from React, DOM, Canvas, WebGL, Audio, or MyGo IPC.
// Zero hardcoded pack/character/city/sect IDs or names.

import { defaultNarrativeProvider } from "./narrative";
import { DeterministicRNG } from "./rng";
import type {
  BiographyScroll,
  Character,
  MemoryEdge,
  MemoryEdgeType,
  NarrativeProvider,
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

  const edge: MemoryEdge = {
    id: `mem_${state.totalDays}_${state.memoryGraph.length + 1}`,
    fromCharId,
    toCharId,
    type,
    weight: Math.max(1, Math.round(weight)),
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
      ? `${officer.name}阵前认出昔日恩公${opponent.name}，当即倒戈卸甲，愿效前驱！`
      : `${officer.name}见对面主将乃昔日恩人${opponent.name}，遂鸣金退兵三舍，不忍加兵！`;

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
    officer.orgId = newOrg.id;
    officer.track = newOrg.track;
    officer.rank = Math.min(2, officer.rank);
    officer.affinityToPlayer = clamp(officer.affinityToPlayer + 25, -100, 100);
    state.chronicleLog.push({
      year: state.year,
      month: state.month,
      day: state.day,
      text: `${officer.name}感念${opponent.name}旧恩，临阵倒戈归顺${newOrg.name}。`,
    });
    return true;
  }

  state.chronicleLog.push({
    year: state.year,
    month: state.month,
    day: state.day,
    text: `${officer.name}念及与${opponent.name}旧谊，阵前退兵三舍。`,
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

function selectCrippledPivotCardId(
  state: WorldState,
  char: Character,
  rng: DeterministicRNG
): string | undefined {
  const cards = Object.values(state.martialCards).sort((a, b) =>
    a.id.localeCompare(b.id)
  );
  const crippledMatching = cards.filter(
    (c) =>
      !char.martialCards.includes(c.id) &&
      (c.name.includes("残") ||
        c.name.includes("断") ||
        c.description.includes("残") ||
        c.description.includes("断臂") ||
        c.effect === "dash_bleed")
  );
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
  const pivot = arts.find(
    (a) =>
      !char.innerArts.includes(a.id) &&
      (a.passive === "crippled_surge" ||
        a.name.includes("残") ||
        a.name.includes("断"))
  );
  return pivot?.id;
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
      message: "人物不存在。",
    };
  }

  const activeRng = options.rng ?? new DeterministicRNG(state.rngState);
  const context: DefeatContext = options.context ?? "field";
  const isLethal =
    options.forcedOutcome === "death" ||
    options.lethal === true ||
    context === "execution";

  let outcome: DefeatOutcomeKind;
  if (options.forcedOutcome) {
    outcome = options.forcedOutcome;
  } else if (isLethal) {
    outcome = "death";
  } else {
    // Non-save-scum defeat adventures: daily/field/duel defeats always roll weighted non-fatal outcomes first
    const alreadyBroken = char.traits.some((t) => {
      const def = state.traits[t];
      return def?.category === "impairment" || t === "broken_arm";
    });
    const weightedPool: Array<{ kind: DefeatOutcomeKind; weight: number }> = [
      { kind: "scarred", weight: 32 },
      { kind: "broken_arm_pivot", weight: alreadyBroken ? 10 : 24 },
      { kind: "captured_jailbreak", weight: 24 },
      { kind: "exiled", weight: 20 },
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

  const victor = options.victorCharId
    ? state.characters[options.victorCharId]
    : undefined;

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
    message = `${char.name}力战陨落，英魂归天，门人旧故议立薪火传承。`;
  } else if (outcome === "scarred") {
    traitAdded = selectScarTraitId(state, char);
    if (!char.traits.includes(traitAdded)) {
      char.traits.push(traitAdded);
    }
    const prevBonus = Number(state.vars[`intimidation_bonus_${char.id}`] ?? 0);
    state.vars[`intimidation_bonus_${char.id}`] = prevBonus + 12;
    char.infamy = clamp(char.infamy + 15, 0, 10_000);
    char.fame = clamp(char.fame + 10, 0, 10_000);
    char.health = clamp(Math.max(char.health, 42), 25, char.maxHealth);
    const traitName = state.traits[traitAdded]?.name ?? traitAdded;
    message = `${char.name}虽败犹荣，面部留疤得词条「${traitName}」，威慑更胜往昔！`;
  } else if (outcome === "broken_arm_pivot") {
    traitAdded = selectImpairmentTraitId(state, char);
    if (!char.traits.includes(traitAdded)) {
      char.traits.push(traitAdded);
    }
    const blessing = Object.values(state.traits).find(
      (t) =>
        t.category === "blessing" &&
        (t.name.includes("残") || t.description.includes("断臂"))
    );
    if (blessing && !char.traits.includes(blessing.id)) {
      char.traits.push(blessing.id);
    }
    cardUnlocked = selectCrippledPivotCardId(state, char, activeRng);
    if (cardUnlocked && !char.martialCards.includes(cardUnlocked)) {
      char.martialCards.push(cardUnlocked);
    }
    innerArtUnlocked = selectCrippledPivotInnerArtId(state, char);
    if (innerArtUnlocked && !char.innerArts.includes(innerArtUnlocked)) {
      char.innerArts.push(innerArtUnlocked);
    }
    char.health = clamp(Math.max(char.health, 35), 20, char.maxHealth);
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
      : "独臂奇招";
    message = `${char.name}重创断臂却破而后立，悟得绝学「${cardName}」！`;
  } else if (outcome === "captured_jailbreak") {
    imprisoned = true;
    const captorLocId = victor?.locationId ?? char.locationId;
    if (state.locations[captorLocId]) {
      char.locationId = captorLocId;
      newLocationId = captorLocId;
    }
    state.vars[`imprisoned_${char.id}`] = 1;
    state.vars[`jailbreak_bonus_${char.id}`] =
      Number(state.vars[`jailbreak_bonus_${char.id}`] ?? 0) + 1;

    // Prison mentor / escape growth
    char.arts.stealth = clamp(char.arts.stealth + 1, 1, 5);
    char.stats.intellect = clamp(char.stats.intellect + 2, 1, 100);
    const mentor = Object.values(state.characters)
      .filter((c) => c.alive && c.id !== char.id && c.id !== victor?.id && c.arts.combat >= 3)
      .sort((a, b) => b.stats.martial - a.stats.martial)[0];
    if (mentor) {
      const mentorCard = mentor.martialCards.find(
        (cid) => !char.martialCards.includes(cid)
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
    char.health = clamp(Math.max(char.health, 38), 20, char.maxHealth);
    message = `${char.name}力竭被囚，狱中偶遇奇人指点并伺机越狱脱身，暗影轻功精进！`;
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
    char.health = clamp(Math.max(char.health, 40), 25, char.maxHealth);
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
    message = `${char.name}突围败走，流亡至${destName}韬光养晦，以图东山再起。`;
  }

  state.chronicleLog.push({
    year: state.year,
    month: state.month,
    day: state.day,
    text: message,
  });

  const narrative = options.narrative ?? defaultNarrativeProvider;
  const loc = state.locations[char.locationId];
  state.gazette.push({
    id: `gaz_defeat_${state.totalDays}_${state.gazette.length + 1}`,
    year: state.year,
    month: state.month,
    day: state.day,
    regionId: loc?.regionId,
    locationId: loc?.id,
    category: "jianghu",
    templateKey: "jianghu.defeat_adventure",
    params: { actor: char.name, location: loc?.name ?? "九州" },
    text:
      state.narrativeTemplates["jianghu.defeat_adventure"] !== undefined
        ? narrative.renderRumor(
            "jianghu.defeat_adventure",
            { actor: char.name, location: loc?.name ?? "九州" },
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
  return {
    inheritedWealth: Math.round(deceased.wealth * 0.7),
    inheritedItems: deceased.treasures.slice(),
    inheritedCards: deceased.martialCards.slice(0, 6),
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

  for (const edge of state.memoryGraph) {
    if (edge.toCharId === deceasedCharId && isGratitudeEdge(edge.type)) {
      const ch = state.characters[edge.fromCharId];
      if (ch && ch.alive && ch.id !== deceasedCharId) {
        const rel =
          edge.type === "mentored"
            ? "disciple"
            : edge.type === "saved_life"
            ? "sworn_sibling"
            : "disciple";
        register(ch, rel, 50 + edge.weight);
      }
    }
    if (edge.fromCharId === deceasedCharId && edge.type === "mentored") {
      const ch = state.characters[edge.toCharId];
      if (ch && ch.alive && ch.id !== deceasedCharId) {
        register(ch, "disciple", 65 + edge.weight);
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
    const protege: Character = {
      id: protegeId,
      name: `${deceased.name.slice(0, 1)}念遗`,
      title: "衣钵传人",
      gender: "male",
      age: Math.max(18, Math.min(26, deceased.age - 15)),
      health: 100,
      maxHealth: 100,
      alive: true,
      isCore: true,
      bio: `承接${deceased.name}衣钵之真传弟子，誓继先师遗志。`,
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
      message: "薪火传承目标无效。",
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
  if (deceased.orgId && state.organizations[deceased.orgId]) {
    const org = state.organizations[deceased.orgId]!;
    if (org.leaderId === deceased.id) {
      org.leaderId = successor.id;
      successor.orgId = org.id;
      successor.track = org.track;
      successor.rank = Math.max(successor.rank, deceased.rank);
    }
    for (const loc of Object.values(state.locations)) {
      if (loc.ownerOrgId === org.id && loc.rulerCharId === deceased.id) {
        loc.rulerCharId = successor.id;
      }
    }
  }

  // 6. Seamless protagonist switch
  state.playerCharId = successor.id;
  successor.affinityToPlayer = 100;
  const pSquad = state.squads[state.playerSquadId];
  const succLoc = state.locations[successor.locationId];
  if (pSquad) {
    pSquad.ownerCharId = successor.id;
    pSquad.orgId = successor.orgId;
    pSquad.name = `${successor.name}一行`;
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

  state.pendingInheritance = null;
  if (state.autoPauseReason === "inheritance") {
    state.autoPauseReason = null;
  }

  const msg = `${deceased.name}陨落之后，${successor.name}接过遗物秘籍与血海旧仇，薪火相传再履九州！`;
  state.chronicleLog.push({
    year: state.year,
    month: state.month,
    day: state.day,
    text: msg,
  });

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
      location: succLoc?.name ?? "九州",
    },
    text:
      state.narrativeTemplates["legacy.inheritance"] !== undefined
        ? narrative.renderRumor(
            "legacy.inheritance",
            {
              predecessor: deceased.name,
              successor: successor.name,
              location: succLoc?.name ?? "九州",
            },
            { state, speaker: successor, location: succLoc }
          )
        : `【九州邸报 · ${state.year}年${state.month}月】闻${deceased.name}既逝，${successor.name}尽承其衣钵绝学，继掌旧业再入乱世风云。`,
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

const DEFAULT_ENDING_TITLE_BY_TRACK: Record<TrackId, string> = {
  court: "天下一统 · 鼎革定邦",
  sect: "武林至尊 · 止戈剑圣",
  merchant: "富可敌国 · 商道控局",
  outlaw: "义军夺鼎 · 影阁翻天",
};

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
  const championName = char?.name ?? "无名豪杰";
  const track: TrackId = endgameTrack ?? char?.track ?? "court";

  const opts: GenerateBiographyOptions = isNarrativeProvider(narrativeOrOptions)
    ? { narrative: narrativeOrOptions }
    : narrativeOrOptions ?? {};
  const narrative = opts.narrative ?? defaultNarrativeProvider;

  const endingKey = opts.endingKey ?? DEFAULT_ENDING_KEY_BY_TRACK[track];
  const endingTitle = opts.endingTitle ?? DEFAULT_ENDING_TITLE_BY_TRACK[track];

  const org = char?.orgId ? state.organizations[char.orgId] : undefined;
  const rankDef = state.tracks[track]?.ranks.find((r) => r.rank === (char?.rank ?? 0));
  const finalTitle =
    char?.title && char.title.trim().length > 0
      ? char.title
      : `${org ? org.name : ""}${rankDef?.title ?? ""}` || endingTitle;

  const elapsedYears = Math.max(0, Math.floor(state.totalDays / 360));
  const startYear =
    typeof state.vars.start_year === "number"
      ? state.vars.start_year
      : Math.max(1, state.year - elapsedYears);
  const endYear = state.year;
  const yearsLived = Math.max(1, char?.age ?? Math.max(20, elapsedYears + 20));

  const majorBattles = Math.max(
    state.statsCounters.battlesFought,
    Number(state.vars.major_battles ?? 0)
  );
  const duelsWon = Math.max(
    Number(state.vars.duels_won ?? 0),
    state.statsCounters.duelsFought > 0 ? state.statsCounters.duelsFought : 0
  );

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

  const achievements: string[] = [];
  achievements.push(`终局功业：${endingTitle}`);
  achievements.push(`历战沙场 ${majorBattles} 阵，阵前交锋 ${duelsWon} 胜`);
  if (controlledLocCount > 0) {
    achievements.push(`统辖九州重镇 ${controlledLocCount} 处`);
  }
  if (char && char.treasures.length > 0) {
    const treasureNames = char.treasures
      .slice(0, 3)
      .map((tid) => state.items[tid]?.name ?? tid)
      .join("、");
    achievements.push(`平生佩藏重宝：${treasureNames}`);
  }
  if (char && char.innerArts.length > 0) {
    const artNames = char.innerArts
      .slice(0, 3)
      .map((aid) => state.innerArts[aid]?.name ?? aid)
      .join("、");
    achievements.push(`修习绝世内功：${artNames}`);
  }
  if (char && char.concurrentTitles.length > 0) {
    achievements.push(
      `兼领跨脉荣衔：${char.concurrentTitles.map((t) => t.titleName).join("、")}`
    );
  }

  const logHighlights = state.chronicleLog
    .slice(-6)
    .map((entry) => `${entry.year}年${entry.month}月：${entry.text}`);
  const bondHighlights = keyBonds
    .slice(0, 3)
    .map((b) =>
      b.relationKind === "gratitude"
        ? `知遇恩义：与${b.name}结下${b.edgeType}之谊（重 ${b.weight}）`
        : `宿怨纠葛：与${b.name}存有${b.edgeType}之隙（重 ${b.weight}）`
    );
  const highlights = [...achievements, ...bondHighlights, ...logHighlights].slice(0, 12);

  const footerLine = narrative.renderDispatch(
    "biography",
    "biography.footer",
    { speaker: championName, endingTitle },
    { state, speaker: char, org }
  );

  const trackLabel: Record<TrackId, string> = {
    court: "庙堂官军",
    sect: "武林门派",
    merchant: "天下商帮",
    outlaw: "绿林暗影",
  };
  const bondClause =
    keyBonds.length > 0
      ? `平生知交宿敌凡 ${memSummary.gratitudesCount} 恩 ${memSummary.grudgesCount} 怨，尤以${keyBonds[0]!.name}牵绊最深。`
      : `平生恩怨凡 ${memSummary.gratitudesCount} 恩 ${memSummary.grudgesCount} 怨，皆随风云散尽。`;

  const summaryText =
    `${championName}，号「${finalTitle}」，年${yearsLived}岁，自${startYear}年起于${trackLabel[track]}一脉砥砺前行，至${endYear}年终成「${endingTitle}」。` +
    `纵横九州期间历大阵 ${majorBattles} 战、决胜武斗 ${duelsWon} 场，${bondClause}${footerLine}`;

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
