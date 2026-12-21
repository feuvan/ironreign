// v0.35.0 Nemesis Registry, Secluded Training & Pursuit, Interactive Grudge Actions
// (Reconciliation Banquet / Duel Writ), and Confidant Crisis Aid.
// Zero imports from React, DOM, Canvas, WebGL, Audio, or MyGo IPC.
// Zero hardcoded pack/character/city/sect IDs or names.

import { t } from "../i18n/core";
import { appendChronicle, awardCharacterArtXp } from "./characterStats";
import { startDuel } from "./duel";
import {
  attenuateMemoryGrudges,
  getRelationshipScore,
  hasIrreconcilableBloodFeud,
  isGrudgeEdge,
  recordMemoryEdge,
} from "./memoryGraph";
import { defaultNarrativeProvider } from "./narrative";
import { startDebate } from "./rhetoric";
import { DeterministicRNG } from "./rng";
import {
  ensurePlayerCareerStats,
  isCharacterImprisoned,
  pushSimNotice,
} from "./stateStore";
import { pathfind } from "./timeEngine";
import type {
  Character,
  CharacterArts,
  DuelFateChoice,
  GazetteEntry,
  NarrativeProvider,
  NemesisEntry,
  TrackId,
  WorldState,
} from "./types";

export const MAX_ACTIVE_NEMESES = 3;
export const MAX_NEMESIS_REGISTRY_ENTRIES = 8;
export const NEMESIS_TIER_MARTIAL_BONUS = 3;
export const NEMESIS_MAX_CUMULATIVE_MARTIAL_BONUS = 9;
export const NEMESIS_PROTECTION_DAYS = 45;
export const NEMESIS_ENCOUNTER_COOLDOWN_DAYS = 45;

export const RECONCILE_SILVER_COST = 200;
export const RECONCILE_ENERGY_COST = 12;
export const RECONCILE_GRUDGE_ATTENUATION = 0.7;
export const RECONCILE_WIN_AFFINITY_BONUS = 25;
export const RECONCILE_LOSE_AFFINITY_PENALTY = 8;

export const CHALLENGE_ENERGY_COST = 10;
export const CHALLENGE_COOLDOWN_DAYS = 20;

export const CONFIDANT_AID_COOLDOWN_DAYS = 60;
export const CONFIDANT_PRISON_ENERGY_RESTORE = 24;
export const CONFIDANT_PRISON_JAILBREAK_BONUS = 15;
export const CONFIDANT_SILVER_THRESHOLD = 45;
export const CONFIDANT_HELPER_MIN_WEALTH = 260;
export const CONFIDANT_SILVER_RELIEF_AMOUNT = 160;
export const CONFIDANT_SCHOLAR_XP_GAIN = 25;

const PENDING_RECONCILE_TARGET_VAR = "_pending_reconcile_target";
const PENDING_RECONCILE_WINS_VAR = "_pending_reconcile_wins";

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

function ensureNemesisRegistry(state: WorldState): Record<string, NemesisEntry> {
  if (!state.nemesisRegistry) {
    state.nemesisRegistry = {};
  }
  return state.nemesisRegistry;
}

function pushNemesisGazette(
  state: WorldState,
  category: GazetteEntry["category"],
  templateKey: string,
  text: string,
  locationId?: string,
  params: Record<string, string | number> = {}
): void {
  const loc = locationId ? state.locations[locationId] : undefined;
  state.gazette.push({
    id: `gaz_nem_${state.totalDays}_${state.gazette.length + 1}`,
    year: state.year,
    month: state.month,
    day: state.day,
    regionId: loc?.regionId,
    locationId: loc?.id,
    category,
    templateKey,
    params,
    text,
  });
}

function removeNemesisSquad(state: WorldState, entry: NemesisEntry): void {
  if (entry.activeSquadId) {
    delete state.squads[entry.activeSquadId];
    entry.activeSquadId = null;
  }
}

export function pruneNemesisRegistry(state: WorldState): void {
  const registry = ensureNemesisRegistry(state);
  const entries = Object.values(registry);
  for (const entry of entries) {
    const ch = state.characters[entry.charId];
    if (!ch || !ch.alive) {
      entry.resolved = true;
      removeNemesisSquad(state, entry);
      continue;
    }
    if (entry.activeSquadId && !state.squads[entry.activeSquadId]) {
      entry.activeSquadId = null;
    }
  }

  const keys = Object.keys(registry);
  if (keys.length <= MAX_NEMESIS_REGISTRY_ENTRIES) return;

  const sortedForEviction = Object.values(registry).sort((a, b) => {
    // Evict resolved records first (oldest first), then oldest active records as last resort
    if (a.resolved !== b.resolved) return a.resolved ? -1 : 1;
    if (a.lastEncounterDay !== b.lastEncounterDay) {
      return a.lastEncounterDay - b.lastEncounterDay;
    }
    if (a.formedDay !== b.formedDay) return a.formedDay - b.formedDay;
    return a.charId.localeCompare(b.charId);
  });

  const excess = keys.length - MAX_NEMESIS_REGISTRY_ENTRIES;
  for (let i = 0; i < excess; i++) {
    const victim = sortedForEviction[i];
    if (!victim) break;
    removeNemesisSquad(state, victim);
    delete registry[victim.charId];
  }
}

function countActiveNemeses(state: WorldState): number {
  const registry = state.nemesisRegistry;
  if (!registry) return 0;
  let count = 0;
  for (const entry of Object.values(registry)) {
    if (!entry.resolved && state.characters[entry.charId]?.alive) {
      count += 1;
    }
  }
  return count;
}

function hasAnyActiveNemesisSquad(state: WorldState): boolean {
  const registry = state.nemesisRegistry;
  if (registry) {
    for (const entry of Object.values(registry)) {
      if (entry.activeSquadId && state.squads[entry.activeSquadId]) {
        return true;
      }
    }
  }
  return Object.keys(state.squads).some((id) => id.startsWith("sq_nemesis_"));
}

function isClosePlayerBond(player: Character, other: Character): boolean {
  if (player.swornSiblings?.includes(other.id) || other.swornSiblings?.includes(player.id)) {
    return true;
  }
  if (
    player.masterId === other.id ||
    other.masterId === player.id ||
    player.discipleIds?.includes(other.id) ||
    other.discipleIds?.includes(player.id) ||
    player.heirIds?.includes(other.id) ||
    other.heirIds?.includes(player.id)
  ) {
    return true;
  }
  return false;
}

function collectAvengerCandidates(state: WorldState, loser: Character, playerId: string): Character[] {
  const idSet = new Set<string>([
    ...(loser.swornSiblings ?? []),
    ...(loser.heirIds ?? []),
    ...(loser.discipleIds ?? []),
  ]);
  if (loser.masterId) idSet.add(loser.masterId);

  for (const c of Object.values(state.characters)) {
    if (!c.alive || c.id === playerId || c.id === loser.id) continue;
    if (
      c.masterId === loser.id ||
      c.swornSiblings?.includes(loser.id) ||
      c.heirIds?.includes(loser.id) ||
      c.discipleIds?.includes(loser.id)
    ) {
      idSet.add(c.id);
    }
  }

  const registry = state.nemesisRegistry ?? {};
  const candidates: Character[] = [];
  for (const cid of idSet) {
    const ch = state.characters[cid];
    if (!ch || !ch.alive || ch.id === playerId || ch.id === loser.id) continue;
    if (ch.stats.martial < 62) continue;
    const existing = registry[ch.id];
    if (existing && !existing.resolved) continue;
    candidates.push(ch);
  }

  return candidates.sort(
    (a, b) => b.stats.martial - a.stats.martial || a.id.localeCompare(b.id)
  );
}

/**
 * Registers a new nemesis or settles an existing nemesis reckoning after a real
 * (non-sparring) player duel victory disposition.
 */
export function registerNemesisFromDuelDisposition(
  state: WorldState,
  loserId: string,
  disposition: DuelFateChoice,
  _rng?: DeterministicRNG
): NemesisEntry | null {
  const player = state.characters[state.playerCharId];
  const loser = state.characters[loserId];
  if (!player || !loser || loser.id === player.id) return null;

  const registry = ensureNemesisRegistry(state);
  const existingLoserEntry = registry[loser.id];

  // Settle active nemesis reckoning if the defeated opponent was already a registered nemesis
  if (existingLoserEntry && !existingLoserEntry.resolved) {
    removeNemesisSquad(state, existingLoserEntry);
    existingLoserEntry.lastEncounterDay = state.totalDays;

    if (disposition === "execute") {
      existingLoserEntry.resolved = true;
      // Fall through below to see if their surviving kin swears vengeance
    } else if (disposition === "spare" && existingLoserEntry.kind === "worthy_rival") {
      existingLoserEntry.resolved = true;
      loser.affinityToPlayer = clamp(loser.affinityToPlayer + 50, -100, 100);
      recordMemoryEdge(
        state,
        loser.id,
        player.id,
        "saved_life",
        65,
        "memory.duel_spared",
        { victor: player.name }
      );
      const msg = t("sim:nemesis.rival_won_over_log", { name: loser.name });
      appendChronicle(state, msg);
      pushSimNotice(state, msg, "seal_stamp");
      pruneNemesisRegistry(state);
      return existingLoserEntry;
    } else {
      // Spared or crippled an existing blood_avenger (or crippled worthy_rival): cooldown refreshed
      pruneNemesisRegistry(state);
      return existingLoserEntry;
    }
  }

  pruneNemesisRegistry(state);
  if (countActiveNemeses(state) >= MAX_ACTIVE_NEMESES) {
    return null;
  }

  if (disposition === "execute" || disposition === "cripple") {
    const candidates = collectAvengerCandidates(state, loser, player.id);
    const avenger = candidates[0];
    if (!avenger) return null;

    const entry: NemesisEntry = {
      charId: avenger.id,
      kind: "blood_avenger",
      originCharId: loser.id,
      tier: 1,
      formedDay: state.totalDays,
      lastEncounterDay: state.totalDays,
      activeSquadId: null,
      resolved: false,
    };
    registry[avenger.id] = entry;

    // Ensure the sworn avenger carries a matching grudge edge against the player
    const grudgeType = disposition === "execute" ? "slain_kin_or_master" : "crippled";
    const grudgeWeight = disposition === "execute" ? 75 : 65;
    const hasEdge = state.memoryGraph.some(
      (e) =>
        e.fromCharId === avenger.id &&
        e.toCharId === player.id &&
        e.type === grudgeType &&
        e.weight >= grudgeWeight
    );
    if (!hasEdge) {
      recordMemoryEdge(
        state,
        avenger.id,
        player.id,
        grudgeType,
        grudgeWeight,
        disposition === "execute" ? "memory.blood_feud" : "memory.duel_crippled",
        { detail: loser.name, victor: player.name }
      );
    }

    pruneNemesisRegistry(state);
    const gazText = t("sim:nemesis.gazette_avenger_sworn", {
      name: avenger.name,
      origin: loser.name,
    });
    pushNemesisGazette(state, "jianghu", "nemesis.avenger_sworn", gazText, avenger.locationId, {
      name: avenger.name,
      origin: loser.name,
    });
    appendChronicle(state, gazText);
    pushSimNotice(state, gazText, "alert");
    return entry;
  }

  // disposition === "spare": proud/martial warrior (>= 72 martial, not close confidant) becomes worthy_rival
  if (
    loser.alive &&
    loser.stats.martial >= 72 &&
    !isClosePlayerBond(player, loser) &&
    loser.affinityToPlayer < 65 &&
    !registry[loser.id] &&
    (loser.personality.martial >= 55 ||
      loser.personality.hegemon >= 55 ||
      loser.arts.combat >= 3)
  ) {
    const entry: NemesisEntry = {
      charId: loser.id,
      kind: "worthy_rival",
      tier: 1,
      formedDay: state.totalDays,
      lastEncounterDay: state.totalDays,
      activeSquadId: null,
      resolved: false,
    };
    registry[loser.id] = entry;
    pruneNemesisRegistry(state);

    const gazText = t("sim:nemesis.gazette_rival_inspired", { name: loser.name });
    pushNemesisGazette(state, "jianghu", "nemesis.rival_inspired", gazText, loser.locationId, {
      name: loser.name,
    });
    appendChronicle(state, gazText);
    pushSimNotice(state, gazText, "blade_clash");
    return entry;
  }

  return null;
}

/**
 * Handles player defeat in a nemesis duel: never causes direct Game Over death,
 * resets nemesis encounter cooldown, clears pursuit squad, and applies bounded wound/prestige loss.
 */
export function onNemesisDuelDefeat(state: WorldState, nemesisCharId: string): boolean {
  const entry = state.nemesisRegistry?.[nemesisCharId];
  const player = state.characters[state.playerCharId];
  if (!entry || !player || !player.alive) return false;

  entry.lastEncounterDay = state.totalDays;
  removeNemesisSquad(state, entry);

  player.health = clamp(Math.max(12, Math.min(player.health, 30)), 12, player.maxHealth);
  player.fame = Math.max(0, player.fame - 15);
  const silverPenalty = Math.min(100, Math.floor(player.wealth * 0.1));
  if (silverPenalty > 0) {
    player.wealth = Math.max(0, player.wealth - silverPenalty);
  }
  return true;
}

/**
 * Handles player choosing "avoid" on a nemesis map interception:
 * applies a modest stamina/prestige retreat cost and resets the nemesis encounter cooldown.
 */
export function onNemesisInterceptionAvoided(state: WorldState, targetCharId: string): boolean {
  const entry = state.nemesisRegistry?.[targetCharId];
  if (!entry) return false;

  entry.lastEncounterDay = state.totalDays;
  removeNemesisSquad(state, entry);

  const player = state.characters[state.playerCharId];
  if (player && player.alive) {
    player.health = clamp(player.health - 6, 5, player.maxHealth);
    player.fame = Math.max(0, player.fame - 8);
  }
  return true;
}

function unlockHigherTierCardForNemesis(
  state: WorldState,
  char: Character,
  targetTier: number
): void {
  const candidates = Object.values(state.martialCards)
    .filter((card) => !char.martialCards.includes(card.id) && card.tier <= targetTier)
    .sort((a, b) => b.tier - a.tier || b.damage - a.damage || a.id.localeCompare(b.id));
  const picked = candidates[0];
  if (picked) {
    char.martialCards.push(picked.id);
  }
}

function createNemesisInterception(
  state: WorldState,
  entry: NemesisEntry,
  squadId: string,
  locationId: string
): void {
  const loc = state.locations[locationId];
  if (!loc) return;
  entry.lastEncounterDay = state.totalDays;
  state.pendingInterception = {
    id: `int_nemesis_${state.totalDays}_${entry.charId}`,
    kind: "duel_encounter",
    playerSquadId: state.playerSquadId,
    targetSquadId: squadId,
    targetCharId: entry.charId,
    pos: { x: loc.x, y: loc.y },
    locationId,
    summaryKey: "interception.duel_encounter",
  };
  state.speed = "paused";
  state.autoPauseReason = "interception";
}

function spawnNemesisPursuitSquad(
  state: WorldState,
  entry: NemesisEntry,
  nemesis: Character,
  destLocId: string,
  speedMultiplier: number
): string | null {
  const startLoc = state.locations[nemesis.locationId];
  const destLoc = state.locations[destLocId];
  if (!startLoc || !destLoc || startLoc.id === destLoc.id) return null;

  let path =
    pathfind(state, startLoc.id, destLoc.id, "martial", state.season, nemesis.orgId)?.path ?? [];
  if (path.length < 2) {
    path =
      pathfind(state, startLoc.id, destLoc.id, "regular", state.season, nemesis.orgId)?.path ?? [];
  }
  if (path.length < 2) return null;

  removeNemesisSquad(state, entry);
  const sqId = `sq_nemesis_${nemesis.id}_${state.totalDays}`;
  state.squads[sqId] = {
    id: sqId,
    name: nemesis.name,
    ownerCharId: nemesis.id,
    orgId: nemesis.orgId,
    kind: "martial",
    mode: "martial",
    path,
    edgeIndex: 0,
    edgeProgress: 0,
    pos: { x: startLoc.x, y: startLoc.y },
    destinationId: destLoc.id,
    intent: "travel",
    speedMultiplier,
    targetCharId: state.playerCharId,
  };
  entry.activeSquadId = sqId;
  return sqId;
}

/**
 * Monthly hook (called from timeEngine.ts handleMonthBoundary):
 * 1. Active nemeses undergo secluded training (tier 1 -> 2 -> 3, cumulative martial gain <= +9, capped at 100).
 * 2. After the 45-day protection period & 45-day encounter cooldown, dispatches at most 1 nemesis pursuit squad.
 * Strict RNG discipline: consumes ZERO rng when no active nemeses exist.
 */
export function processMonthlyNemesisEvolutionAndPursuit(
  state: WorldState,
  rng: DeterministicRNG
): void {
  const registry = state.nemesisRegistry;
  if (!registry || Object.keys(registry).length === 0) {
    return;
  }

  pruneNemesisRegistry(state);
  const activeNemeses = Object.values(registry)
    .filter((entry) => !entry.resolved && Boolean(state.characters[entry.charId]?.alive))
    .sort((a, b) => a.charId.localeCompare(b.charId));

  if (activeNemeses.length === 0) {
    return;
  }

  // 1. Secluded training evolution (tier 1 -> 2 -> 3; +3 martial per tier-up, total <= +6 <= +9, cap <= 100)
  for (const entry of activeNemeses) {
    if (entry.tier >= 3) continue;
    const ch = state.characters[entry.charId];
    if (!ch || !ch.alive || isCharacterImprisoned(state, ch.id)) continue;

    const elapsedDays = Math.max(0, state.totalDays - entry.formedDay);
    const shouldPromote =
      entry.tier === 1
        ? elapsedDays >= 60 || rng.next() < 0.45
        : elapsedDays >= 120 || rng.next() < 0.35;

    if (shouldPromote) {
      entry.tier = (entry.tier + 1) as 2 | 3;
      const gain = Math.min(NEMESIS_TIER_MARTIAL_BONUS, NEMESIS_MAX_CUMULATIVE_MARTIAL_BONUS);
      ch.stats.martial = clamp(ch.stats.martial + gain, 1, 100);
      unlockHigherTierCardForNemesis(state, ch, entry.tier);
    }
  }

  // 2. Pursuit squad dispatch (strictly gated by 45-day protection, 45-day cooldown, single-squad cap)
  const player = state.characters[state.playerCharId];
  if (!player || !player.alive || isCharacterImprisoned(state, player.id)) return;
  if (state.totalDays < NEMESIS_PROTECTION_DAYS) return;
  if (hasAnyActiveNemesisSquad(state)) return;

  const eligiblePursuers = activeNemeses
    .filter((entry) => {
      if (entry.kind !== "blood_avenger") return false;
      if (state.totalDays - entry.lastEncounterDay < NEMESIS_ENCOUNTER_COOLDOWN_DAYS) {
        return false;
      }
      const ch = state.characters[entry.charId];
      if (!ch || !ch.alive || isCharacterImprisoned(state, ch.id)) return false;
      return Boolean(state.locations[ch.locationId] && state.locations[player.locationId]);
    })
    .sort((a, b) => {
      if (b.tier !== a.tier) return b.tier - a.tier;
      const ma = state.characters[a.charId]?.stats.martial ?? 0;
      const mb = state.characters[b.charId]?.stats.martial ?? 0;
      if (mb !== ma) return mb - ma;
      return a.charId.localeCompare(b.charId);
    });

  const chosen = eligiblePursuers[0];
  if (!chosen) return;
  const pursuer = state.characters[chosen.charId];
  if (!pursuer) return;

  if (pursuer.locationId === player.locationId) {
    const hasBlockingModal = Boolean(
      state.pendingInterception ||
        state.pendingDuel ||
        state.pendingDebate ||
        state.pendingBattle ||
        state.pendingEvent ||
        state.pendingInheritance
    );
    if (!hasBlockingModal) {
      createNemesisInterception(
        state,
        chosen,
        `sq_nemesis_local_${pursuer.id}_${state.totalDays}`,
        player.locationId
      );
    }
    return;
  }

  const sqId = spawnNemesisPursuitSquad(state, chosen, pursuer, player.locationId, 1.15);
  if (sqId) {
    const destName = state.locations[player.locationId]?.name ?? player.locationId;
    const msg = t("sim:nemesis.gazette_pursuit_spotted", {
      name: pursuer.name,
      city: destName,
    });
    pushNemesisGazette(state, "jianghu", "nemesis.pursuit_spotted", msg, player.locationId, {
      name: pursuer.name,
      city: destName,
    });
    appendChronicle(state, msg);
    pushSimNotice(state, msg, "alert");
  }
}

/**
 * Daily hook (called from timeEngine.ts tickDay after squad movement):
 * Handles nemesis pursuit/summoned squads arriving at their destination city.
 * Always triggers a PendingInterception (preserving the "avoid" retreat choice!).
 */
export function processNemesisSquadArrivals(state: WorldState): void {
  const registry = state.nemesisRegistry;
  if (!registry) return;

  const player = state.characters[state.playerCharId];
  for (const entry of Object.values(registry)) {
    if (!entry.activeSquadId) continue;
    const sq = state.squads[entry.activeSquadId];
    const nemesis = state.characters[entry.charId];
    if (!sq || entry.resolved || !nemesis || !nemesis.alive) {
      removeNemesisSquad(state, entry);
      continue;
    }

    const arrived = sq.path.length <= 1 || sq.edgeIndex >= sq.path.length - 1;
    if (!arrived) continue;

    const destId = sq.destinationId;
    const squadId = sq.id;
    nemesis.locationId = destId;
    delete state.squads[squadId];
    entry.activeSquadId = null;

    const hasBlockingModal = Boolean(
      state.pendingInterception ||
        state.pendingDuel ||
        state.pendingDebate ||
        state.pendingBattle ||
        state.pendingEvent ||
        state.pendingInheritance
    );

    if (
      player &&
      player.alive &&
      !isCharacterImprisoned(state, player.id) &&
      player.locationId === destId &&
      !hasBlockingModal
    ) {
      createNemesisInterception(state, entry, squadId, destId);
    } else {
      entry.lastEncounterDay = state.totalDays;
    }
  }
}

/**
 * Interactive MemoryGraph action 1: Reconciliation Banquet ("杯酒释怨").
 * Same city, costs 200 silver + 12 energy; blocks Tier-3 blood feuds (slain_kin_or_master >= 75);
 * launches a 3-round debate with stakeKind: "reconcile".
 */
export function reconcileMemoryGrudge(
  state: WorldState,
  targetCharId: string,
  rng?: DeterministicRNG,
  narrative: NarrativeProvider = defaultNarrativeProvider
): { ok: boolean; debateStarted: boolean; reasonKey?: string } {
  const player = state.characters[state.playerCharId];
  const target = state.characters[targetCharId];
  if (
    !player ||
    !player.alive ||
    !target ||
    !target.alive ||
    target.id === player.id ||
    isCharacterImprisoned(state, player.id) ||
    isCharacterImprisoned(state, target.id)
  ) {
    return { ok: false, debateStarted: false, reasonKey: "sim:nemesis.reason_unavailable" };
  }

  if (player.locationId !== target.locationId) {
    return { ok: false, debateStarted: false, reasonKey: "sim:nemesis.reason_not_same_city" };
  }

  if (hasIrreconcilableBloodFeud(state, target.id, player.id)) {
    return {
      ok: false,
      debateStarted: false,
      reasonKey: "sim:nemesis.reason_irreconcilable_blood_feud",
    };
  }

  const hasGrudgeOrNemesis =
    Boolean(state.nemesisRegistry?.[target.id] && !state.nemesisRegistry[target.id]!.resolved) ||
    state.memoryGraph.some(
      (e) =>
        isGrudgeEdge(e.type) &&
        ((e.fromCharId === target.id && e.toCharId === player.id) ||
          (e.fromCharId === player.id && e.toCharId === target.id))
    );
  if (!hasGrudgeOrNemesis) {
    return { ok: false, debateStarted: false, reasonKey: "sim:nemesis.reason_unavailable" };
  }

  if (player.wealth < RECONCILE_SILVER_COST || player.health < RECONCILE_ENERGY_COST) {
    return { ok: false, debateStarted: false, reasonKey: "sim:nemesis.reason_no_silver" };
  }

  player.wealth -= RECONCILE_SILVER_COST;
  player.health = clamp(player.health - RECONCILE_ENERGY_COST, 1, player.maxHealth);

  state.vars[PENDING_RECONCILE_TARGET_VAR] = target.id;
  state.vars[PENDING_RECONCILE_WINS_VAR] = ensurePlayerCareerStats(state).debatesWon;

  startDebate(
    state,
    {
      targetCharId: target.id,
      topicKey: "reconcile_grudge",
      stakes: "reconcile",
      stakeKind: "reconcile",
    },
    null,
    rng,
    narrative
  );

  return { ok: true, debateStarted: true };
}

/**
 * Synchronizes the outcome of a "reconcile" debate back into MemoryGraph & NemesisRegistry.
 * Works both when state.pendingDebate is still present with outcome "win"|"lose"
 * AND when resolveDebateOutcome() has already cleared state.pendingDebate.
 */
export function syncReconcileDebateOutcome(
  state: WorldState,
  explicitOutcome?: { won: boolean; targetCharId?: string } | null
): void {
  const player = state.characters[state.playerCharId];
  if (!player) return;

  let targetCharId: string | null = null;
  let won: boolean | null = null;

  if (state.pendingDebate && state.pendingDebate.stakeKind === "reconcile") {
    if (explicitOutcome) {
      won = explicitOutcome.won;
      targetCharId = explicitOutcome.targetCharId ?? state.pendingDebate.targetCharId;
    } else if (state.pendingDebate.outcome === "win" || state.pendingDebate.outcome === "lose") {
      won = state.pendingDebate.outcome === "win";
      targetCharId = state.pendingDebate.targetCharId;
    } else {
      // Debate is still ongoing
      return;
    }
    state.pendingDebate = null;
    if (state.autoPauseReason === "debate") {
      state.autoPauseReason = null;
    }
  } else if (typeof state.vars[PENDING_RECONCILE_TARGET_VAR] === "string") {
    targetCharId = state.vars[PENDING_RECONCILE_TARGET_VAR] as string;
    if (explicitOutcome) {
      won = explicitOutcome.won;
    } else {
      const prevWins = Number(state.vars[PENDING_RECONCILE_WINS_VAR] ?? 0);
      won = ensurePlayerCareerStats(state).debatesWon > prevWins;
    }
  } else if (explicitOutcome?.targetCharId) {
    targetCharId = explicitOutcome.targetCharId;
    won = explicitOutcome.won;
  }

  delete state.vars[PENDING_RECONCILE_TARGET_VAR];
  delete state.vars[PENDING_RECONCILE_WINS_VAR];

  if (!targetCharId || won === null) return;
  const target = state.characters[targetCharId];
  if (!target) return;

  if (won) {
    attenuateMemoryGrudges(state, target.id, player.id, RECONCILE_GRUDGE_ATTENUATION);
    target.affinityToPlayer = clamp(
      target.affinityToPlayer + RECONCILE_WIN_AFFINITY_BONUS,
      -100,
      100
    );
    const entry = state.nemesisRegistry?.[target.id];
    if (entry) {
      entry.resolved = true;
      entry.lastEncounterDay = state.totalDays;
      removeNemesisSquad(state, entry);
    }
    const msg = t("sim:nemesis.reconcile_win_log", { name: target.name });
    appendChronicle(state, msg);
    pushSimNotice(state, msg, "seal_stamp");
  } else {
    target.affinityToPlayer = clamp(
      target.affinityToPlayer - RECONCILE_LOSE_AFFINITY_PENALTY,
      -100,
      100
    );
    const msg = t("sim:nemesis.reconcile_lose_log", { name: target.name });
    appendChronicle(state, msg);
    pushSimNotice(state, msg, "alert");
  }
}

/**
 * Interactive MemoryGraph action 2: Duel Writ ("飞书战帖").
 * Costs 10 energy, 20-day cooldown; same city launches immediate reckoning duel,
 * different city summons the nemesis to march to the player's location.
 */
export function issueNemesisChallenge(
  state: WorldState,
  nemesisCharId: string,
  rng?: DeterministicRNG,
  narrative: NarrativeProvider = defaultNarrativeProvider
): { ok: boolean; immediateDuel: boolean; summonedSquadId?: string; reasonKey?: string } {
  const player = state.characters[state.playerCharId];
  const target = state.characters[nemesisCharId];
  const entry = state.nemesisRegistry?.[nemesisCharId];

  if (
    !player ||
    !player.alive ||
    !target ||
    !target.alive ||
    target.id === player.id ||
    !entry ||
    entry.resolved ||
    isCharacterImprisoned(state, player.id) ||
    isCharacterImprisoned(state, target.id)
  ) {
    return { ok: false, immediateDuel: false, reasonKey: "sim:nemesis.reason_unavailable" };
  }

  if (
    typeof state.nemesisChallengeCooldownDay === "number" &&
    state.totalDays < state.nemesisChallengeCooldownDay
  ) {
    return { ok: false, immediateDuel: false, reasonKey: "sim:nemesis.reason_cooldown" };
  }

  if (player.health < CHALLENGE_ENERGY_COST) {
    return { ok: false, immediateDuel: false, reasonKey: "sim:nemesis.reason_no_silver" };
  }

  if (player.locationId === target.locationId) {
    player.health = clamp(player.health - CHALLENGE_ENERGY_COST, 1, player.maxHealth);
    state.nemesisChallengeCooldownDay = state.totalDays + CHALLENGE_COOLDOWN_DAYS;
    removeNemesisSquad(state, entry);
    entry.lastEncounterDay = state.totalDays;

    startDuel(
      state,
      {
        enemyCharIds: [target.id],
        mode: "duel",
        locationId: player.locationId,
        isSparring: false,
      },
      null,
      rng,
      narrative
    );
    return { ok: true, immediateDuel: true };
  }

  const sqId = spawnNemesisPursuitSquad(state, entry, target, player.locationId, 1.35);
  if (!sqId) {
    return { ok: false, immediateDuel: false, reasonKey: "sim:nemesis.reason_unavailable" };
  }

  player.health = clamp(player.health - CHALLENGE_ENERGY_COST, 1, player.maxHealth);
  state.nemesisChallengeCooldownDay = state.totalDays + CHALLENGE_COOLDOWN_DAYS;

  const destName = state.locations[player.locationId]?.name ?? player.locationId;
  const msg = t("sim:nemesis.challenge_dispatched_log", {
    name: target.name,
    city: destName,
  });
  appendChronicle(state, msg);
  pushSimNotice(state, msg, "blade_clash");

  return { ok: true, immediateDuel: false, summonedSquadId: sqId };
}

function getPrimaryArtForPlayer(player: Character): keyof CharacterArts {
  const trackDefault: Record<TrackId, keyof CharacterArts> = {
    court: "governance",
    sect: "combat",
    merchant: "commerce",
    outlaw: "stealth",
  };
  const order: Array<keyof CharacterArts> = [
    trackDefault[player.track] ?? "combat",
    "combat",
    "tactics",
    "commerce",
    "governance",
    "rhetoric",
    "stealth",
  ];
  let best: keyof CharacterArts = order[0]!;
  let bestVal = -1;
  for (const art of order) {
    const val = player.arts[art] ?? 1;
    if (val > bestVal) {
      bestVal = val;
      best = art;
    }
  }
  return best;
}

function findEligibleConfidants(state: WorldState, player: Character): Character[] {
  const registry = state.nemesisRegistry ?? {};
  const list: Array<{ char: Character; score: number }> = [];

  for (const ch of Object.values(state.characters)) {
    if (!ch.alive || ch.id === player.id) continue;
    if (isCharacterImprisoned(state, ch.id)) continue;
    if (registry[ch.id] && !registry[ch.id]!.resolved) continue;

    const netGratitude = getRelationshipScore(state, ch.id, player.id);
    const hasCloseRelation = isClosePlayerBond(player, ch);
    if (netGratitude >= 55 || (hasCloseRelation && ch.affinityToPlayer >= 75)) {
      list.push({ char: ch, score: netGratitude + ch.affinityToPlayer });
    }
  }

  return list
    .sort((a, b) => b.score - a.score || a.char.id.localeCompare(b.char.id))
    .map((x) => x.char);
}

/**
 * Monthly hook (called from timeEngine.ts handleMonthBoundary):
 * Evaluates Confidant Crisis Aid with 60-day global cooldown and strict wealth conservation.
 * Strict RNG discipline: consumes ZERO rng when preconditions are unmet.
 */
export function evaluateMonthlyConfidantCrisisAid(
  state: WorldState,
  _rng: DeterministicRNG
): {
  triggered: boolean;
  helperCharId?: string;
  aidKind?: "prison_rescue" | "silver_relief" | "scholar_guidance";
} {
  const lastAidDay = state.lastConfidantAidDay ?? -999;
  if (state.totalDays - lastAidDay < CONFIDANT_AID_COOLDOWN_DAYS) {
    return { triggered: false };
  }

  const player = state.characters[state.playerCharId];
  if (!player || !player.alive) {
    return { triggered: false };
  }

  const confidants = findEligibleConfidants(state, player);
  if (confidants.length === 0) {
    return { triggered: false };
  }

  // 1. Prison Rescue Aid
  if (isCharacterImprisoned(state, player.id)) {
    const helper = confidants[0]!;
    player.health = clamp(player.health + CONFIDANT_PRISON_ENERGY_RESTORE, 1, player.maxHealth);
    state.confidantJailbreakBonus = CONFIDANT_PRISON_JAILBREAK_BONUS;
    state.lastConfidantAidDay = state.totalDays;

    const msg = t("sim:confidant_aid.prison_rescue_log", {
      helper: helper.name,
      energy: CONFIDANT_PRISON_ENERGY_RESTORE,
    });
    appendChronicle(state, msg);
    pushSimNotice(state, msg, "seal_stamp");
    return { triggered: true, helperCharId: helper.id, aidKind: "prison_rescue" };
  }

  // 2. Silver Relief (strictly conserves total wealth: helper.wealth -= 160, player.wealth += 160)
  if (player.wealth < CONFIDANT_SILVER_THRESHOLD) {
    const wealthyHelper = confidants.find((c) => c.wealth >= CONFIDANT_HELPER_MIN_WEALTH);
    if (wealthyHelper) {
      wealthyHelper.wealth -= CONFIDANT_SILVER_RELIEF_AMOUNT;
      player.wealth += CONFIDANT_SILVER_RELIEF_AMOUNT;
      state.lastConfidantAidDay = state.totalDays;

      const msg = t("sim:confidant_aid.silver_relief_log", {
        helper: wealthyHelper.name,
        silver: CONFIDANT_SILVER_RELIEF_AMOUNT,
      });
      appendChronicle(state, msg);
      pushSimNotice(state, msg, "abacus");
      return { triggered: true, helperCharId: wealthyHelper.id, aidKind: "silver_relief" };
    }
  }

  // 3. Routine Scholar / Martial Guidance (+25 primary art XP + neighboring region trade tip)
  const helper = confidants[0]!;
  const primaryArt = getPrimaryArtForPlayer(player);
  awardCharacterArtXp(state, player, primaryArt, CONFIDANT_SCHOLAR_XP_GAIN);

  // Share neighboring region market intel for 30 days (prefer road/trail-adjacent region, fallback nearest)
  const curLoc = state.locations[player.locationId];
  const currentRegionId = curLoc?.regionId;
  let tipRegion: string | undefined;
  if (curLoc) {
    const adjacentLocIds = new Set<string>();
    for (const r of state.roads) {
      if (r.from === curLoc.id) adjacentLocIds.add(r.to);
      if (r.to === curLoc.id) adjacentLocIds.add(r.from);
    }
    for (const tr of state.trails) {
      if (tr.from === curLoc.id) adjacentLocIds.add(tr.to);
      if (tr.to === curLoc.id) adjacentLocIds.add(tr.from);
    }
    const directNeighborRegions = Array.from(adjacentLocIds)
      .map((id) => state.locations[id]?.regionId)
      .filter((rid): rid is string => Boolean(rid && rid !== currentRegionId))
      .sort();
    if (directNeighborRegions.length > 0) {
      tipRegion = directNeighborRegions[0];
    } else {
      const otherLocs = Object.values(state.locations)
        .filter((l) => l.regionId !== currentRegionId)
        .sort(
          (a, b) =>
            Math.hypot(a.x - curLoc.x, a.y - curLoc.y) -
              Math.hypot(b.x - curLoc.x, b.y - curLoc.y) ||
            a.regionId.localeCompare(b.regionId)
        );
      tipRegion = otherLocs[0]?.regionId;
    }
  }
  if (!tipRegion) {
    tipRegion = Object.keys(state.regions)
      .sort()
      .find((rid) => rid !== currentRegionId);
  }
  if (tipRegion) {
    state.knownMarketRegions = state.knownMarketRegions ?? {};
    state.knownMarketRegions[tipRegion] = Math.max(
      state.knownMarketRegions[tipRegion] ?? 0,
      state.totalDays + 30
    );
  }

  state.lastConfidantAidDay = state.totalDays;
  const msg = t("sim:confidant_aid.scholar_guidance_log", {
    helper: helper.name,
    art: t(`common:arts.${primaryArt}`),
    xp: CONFIDANT_SCHOLAR_XP_GAIN,
  });
  appendChronicle(state, msg);
  pushSimNotice(state, msg, "wood_clack");
  return { triggered: true, helperCharId: helper.id, aidKind: "scholar_guidance" };
}
