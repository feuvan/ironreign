// Romance of the Three Kingdoms IX (三国志9) style Ink-Wash Personal Duel Engine.
// Supports 1v1 duels, NvM gauntlets, escort_vip protection, night_raid stealth ambushes,
// symmetric 4-policy clash matrix, full Inner Art passives, learned Martial Finishers,
// traveling companion assists, and post-duel fate / MemoryGraph integration.
// Zero imports from React, DOM, Canvas, WebGL, Audio, or MyGo IPC.
// Zero hardcoded pack/character/city/sect IDs or names.

import { t } from "../i18n/core";
import { DEFAULT_BALANCE_CONFIG, getBalanceConfig } from "./balanceConfig";
import {
  addCharacterMerit,
  checkCouncilMissionStatus,
  getActiveCouncilMission,
  recordCouncilMissionProgress,
  settleBountyContractsForDefeatedTarget,
} from "./career";
import {
  awardCharacterArtXp,
  getActiveCompanions,
  getActiveInnerArtIds,
  getEffectiveArts,
  getEffectiveStats,
} from "./characterStats";
import { getAccoladeModifiers } from "./dayinCanon";
import { settleBlackIronBountiesAtLocation } from "./economy";
import { clamp, softCap } from "./formulas";
import { resumeContinuation } from "./interpreter/vm";
import {
  recordMemoryEdge,
  resolveDefeatAdventure,
  tryAwakenCrippledMastery,
  type DefeatAdventureResult,
} from "./memoryGraph";
import {
  onNemesisDuelDefeat,
  pruneNemesisRegistry,
  registerNemesisFromDuelDisposition,
} from "./nemesis";
import { defaultNarrativeProvider } from "./narrative";
import { DeterministicRNG } from "./rng";
import {
  cleanupCharacterWorldPresence,
  ensurePlayerCareerStats,
  getDailyCounter,
  hasDailyFlag,
  incrementDailyCounter,
  isCharacterImprisoned,
  markCharacterFeared,
  setDailyFlag,
} from "./stateStore";
import type {
  Character,
  DuelBoutExchange,
  DuelBoutResult,
  DuelBurnTile,
  DuelFateChoice,
  DuelMode,
  DuelPolicy,
  DuelProp,
  DuelPropKind,
  DuelRubbleTile,
  DuelSan9State,
  DuelSpec,
  DuelStance,
  DuelUnit,
  EventContinuation,
  MartialCardDef,
  NarrativeProvider,
  PendingDuelState,
  SimHooks,
  StanceResolution,
  WorldState,
} from "./types";

export type {
  DuelBoutExchange,
  DuelBoutResult,
  DuelBurnTile,
  DuelFateChoice,
  DuelMode,
  DuelPolicy,
  DuelProp,
  DuelPropKind,
  DuelRubbleTile,
  DuelSan9State,
  DuelStance,
  DuelUnit,
  StanceResolution,
};

const BASE_UNIT_AP = 2;
const BASE_UNIT_MAX_QI = 6;
const INITIAL_REPERTOIRE_DRAW = 6;

export const DUEL_STAMINA_COST = 18;
export const DUEL_MIN_HEALTH = 20;
export const DAILY_VOLUNTARY_DUEL_LIMIT = 2;
export const SAN9_MAX_BOUTS = DEFAULT_BALANCE_CONFIG.duel.maxBouts;

export interface DuelFinisherOption {
  cardId: string;
  name: string;
  description: string;
  stance?: DuelStance;
  tier: number;
  spiritCost: number;
  damage: number;
  estimatedDamage: number;
  heal: number;
  isHeal: boolean;
  cooldownRemaining: number;
  hasResonance: boolean;
  ready: boolean;
}

export interface DuelState extends PendingDuelState {
  mode: DuelMode;
  isSparring?: boolean;
  turn: number;
  activeTeam: "player" | "enemy";
  alertLevel: number;
  alertThreshold: number;
  reinforcementsSpawned: number;
  locationId?: string;
  units: DuelUnit[];
  props: DuelProp[];
  burnTiles: DuelBurnTile[];
  rubbleTiles: DuelRubbleTile[];
  exitTiles: Array<{ x: number; y: number }>;
  playerStance: DuelStance | null;
  aiStance: DuelStance | null;
  roundStanceWinner: "player" | "enemy" | "tie" | null;
  lastStanceResolution: StanceResolution | null;
  deckReshuffles: number;
  logs: string[];
  outcome: "ongoing" | "win" | "lose" | "draw";
  chosenFate?: DuelFateChoice;
  continuation?: EventContinuation | null;
  san9?: DuelSan9State;
}

export interface CustomDuelEnemySpec {
  id?: string;
  name: string;
  martial: number;
  command?: number;
  intellect?: number;
  combatArt?: number;
  stealthArt?: number;
  isGuard?: boolean;
  isTarget?: boolean;
}

export interface StartDuelOptions {
  customProps?: Array<{ kind: DuelPropKind; x: number; y: number }>;
  includeExtraGuards?: boolean;
  alertThreshold?: number;
  vipName?: string;
  isSparring?: boolean;
  customEnemies?: CustomDuelEnemySpec[];
}

export interface DuelOutcome {
  ok: boolean;
  outcome: "win" | "lose" | "draw";
  mode: DuelMode;
  isSparring?: boolean;
  sparringXpGained?: number;
  fate?: DuelFateChoice;
  enemyCharIds: string[];
  defeatedEnemyIds: string[];
  learnedCardId?: string;
  lootedItems: string[];
  silverLooted: number;
  vipSurvived: boolean;
  turnsElapsed: number;
  defeatAdventure?: DefeatAdventureResult;
  summary: string;
}

function isDuelState(pending: PendingDuelState | null): pending is DuelState {
  return Boolean(pending && Array.isArray(pending.units));
}

export function getActiveDuel(state: WorldState): DuelState | null {
  if (!isDuelState(state.pendingDuel)) return null;
  if (!Array.isArray(state.pendingDuel.props)) {
    state.pendingDuel.props = [];
  }
  return state.pendingDuel;
}

function buildSeededRepertoire(
  state: WorldState,
  char: Character | undefined,
  rng: DeterministicRNG
): string[] {
  const validPackCards = Object.keys(state.martialCards).sort();
  const baseCards = (char?.martialCards ?? []).filter(
    (id) => state.martialCards[id] !== undefined
  );
  const pool: string[] = baseCards.slice();

  const fallbackPool =
    pool.length > 0
      ? pool.slice()
      : validPackCards.filter((id) => (state.martialCards[id]?.tier ?? 1) <= 2);
  const safePool = fallbackPool.length > 0 ? fallbackPool : validPackCards;

  let idx = 0;
  while (pool.length < 8 && safePool.length > 0) {
    pool.push(safePool[idx % safePool.length]!);
    idx += 1;
  }

  return rng.shuffle(pool);
}

function buildDuelUnitFromChar(
  state: WorldState,
  char: Character | undefined,
  opts: {
    id: string;
    team: "player" | "enemy";
    isPlayer: boolean;
    isVip?: boolean;
    isTarget?: boolean;
    isGuard?: boolean;
    fallbackName: string;
    x: number;
    y: number;
    rng: DeterministicRNG;
    statOverrides?: {
      martial?: number;
      command?: number;
      intellect?: number;
      combatArt?: number;
      stealthArt?: number;
    };
  }
): DuelUnit {
  const innerArts = char
    ? getActiveInnerArtIds(state, char)
    : [];

  let qiRegen = 1;
  let maxQiBonus = 0;
  const passives: string[] = [];
  for (const iaId of innerArts) {
    const def = state.innerArts[iaId];
    if (!def) continue;
    qiRegen += def.qiRegen;
    maxQiBonus += def.maxQiBonus;
    if (def.passive && !passives.includes(def.passive)) {
      passives.push(def.passive);
    }
  }

  const maxQi = clamp(BASE_UNIT_MAX_QI + maxQiBonus, 4, 18);
  const effStats = char ? getEffectiveStats(state, char) : null;
  const effArts = char ? getEffectiveArts(state, char) : null;
  const ov = opts.statOverrides;
  const martial = ov?.martial ?? effStats?.martial ?? (opts.isVip ? 45 : 65);
  const command = ov?.command ?? effStats?.command ?? (opts.isVip ? 45 : 55);
  const intellect = ov?.intellect ?? effStats?.intellect ?? 55;
  const combatArt = ov?.combatArt ?? effArts?.combat ?? (opts.isVip ? 1 : 2);
  const stealthArt = ov?.stealthArt ?? effArts?.stealth ?? 2;

  const dCfg = getBalanceConfig(state).duel;
  const hpA = dCfg.hpAnchor;
  const armorTier = char?.equippedArmorId
    ? state.items[char.equippedArmorId]?.tier ?? 0
    : 0;
  const armorHpBonus = hpA.armorTierBonus[Math.round(clamp(armorTier, 0, 3))] ?? 0;
  let hpBase = opts.isVip
    ? hpA.vipBase
    : hpA.base +
      Math.round(martial * hpA.martialScale + command * hpA.commandScale) +
      combatArt * hpA.combatArtScale +
      armorHpBonus;
  if (opts.isGuard) {
    hpBase = Math.max(45, Math.round(hpBase * hpA.guardMookHpMult));
  }
  const healthRatio = char
    ? clamp(char.health / Math.max(1, char.maxHealth), 0, 1)
    : 1;
  const entryHpRatio = 0.65 + 0.35 * healthRatio;
  const currentHp = char
    ? clamp(Math.round(entryHpRatio * hpBase), 35, hpBase)
    : hpBase;

  const drawPile = buildSeededRepertoire(state, char, opts.rng);
  const hand = drawPile.splice(0, Math.min(INITIAL_REPERTOIRE_DRAW, drawPile.length));

  let initialGuard = 0;
  if (
    passives.includes("huti") ||
    passives.includes("shield") ||
    passives.includes("damage_reduction")
  ) {
    initialGuard = Math.max(initialGuard, dCfg.passives.huti.initialGuard);
  }
  if (passives.includes("bati")) {
    initialGuard = Math.max(initialGuard, dCfg.passives.bati.initialGuard);
  }
  if (passives.includes("counter_guard")) {
    initialGuard = Math.max(initialGuard, dCfg.passives.counter_guard.initialGuard);
  }

  return {
    id: opts.id,
    charId: char?.id ?? null,
    name: char?.name ?? opts.fallbackName,
    team: opts.team,
    isPlayer: opts.isPlayer,
    isVip: opts.isVip,
    isTarget: opts.isTarget,
    isGuard: opts.isGuard,
    x: opts.x,
    y: opts.y,
    hp: currentHp,
    maxHp: hpBase,
    ap: BASE_UNIT_AP,
    maxAp: BASE_UNIT_AP,
    qi: Math.min(maxQi, Math.max(3, qiRegen + 1)),
    maxQi,
    qiRegen,
    guard: initialGuard,
    martial,
    command,
    intellect,
    combatArt,
    stealthArt,
    innerArts,
    passives,
    drawPile,
    hand,
    discardPile: [],
    stunnedTurns: 0,
    bleedTurns: 0,
    poisonTurns: 0,
    frostSlowTurns: 0,
    alive: true,
  };
}

function updateDuelOutcome(duel: DuelState): DuelState["outcome"] {
  const playerUnit = duel.units.find((u) => u.isPlayer);
  const aliveEnemies = duel.units.filter((u) => u.alive && u.team === "enemy");

  if (!playerUnit || !playerUnit.alive) {
    duel.outcome = "lose";
    return "lose";
  }

  if (duel.mode === "escort_vip") {
    const vip = duel.units.find((u) => u.isVip);
    if (!vip || !vip.alive) {
      duel.outcome = "lose";
      return "lose";
    }
    if (aliveEnemies.length === 0) {
      duel.outcome = "win";
      return "win";
    }
    duel.outcome = "ongoing";
    return "ongoing";
  }

  if (
    duel.mode === "night_raid" &&
    duel.units.some((u) => u.team === "enemy" && u.isTarget) &&
    !aliveEnemies.some((u) => u.isTarget)
  ) {
    duel.outcome = "win";
    return "win";
  }

  if (aliveEnemies.length === 0) {
    duel.outcome = "win";
    return "win";
  }

  duel.outcome = "ongoing";
  return "ongoing";
}

export function isFriendlySparringMatch(
  player: Pick<Character, "orgId"> | undefined,
  target: Pick<Character, "orgId" | "affinityToPlayer"> | undefined
): boolean {
  if (!target) return true;
  if (target.affinityToPlayer >= -20) return true;
  if (Boolean(player?.orgId) && target.orgId === player?.orgId) return true;
  return false;
}

export function hasDueledTargetToday(state: WorldState, targetCharId: string): boolean {
  return hasDailyFlag(state, `duel_target_day_${targetCharId}`);
}

export function getVoluntaryDuelsToday(state: WorldState): number {
  return getDailyCounter(
    state,
    "voluntary_duels",
    "duels_started_day",
    "duels_started_count"
  );
}

export function canInitiateVoluntaryDuel(
  state: WorldState,
  targetCharId?: string
): { ok: boolean; reason?: string } {
  const player = state.characters[state.playerCharId];
  if (!player || !player.alive || state.pendingDuel) {
    return { ok: false, reason: t("combat:duelSim.invalidUnit") };
  }
  if (targetCharId) {
    const target = state.characters[targetCharId];
    if (!target || !target.alive || target.id === player.id) {
      return { ok: false, reason: t("combat:duelSim.invalidDuelTarget") };
    }
    if (hasDueledTargetToday(state, target.id)) {
      return {
        ok: false,
        reason: t("combat:duelSim.alreadyDueledTargetToday", { name: target.name }),
      };
    }
  }
  if (getVoluntaryDuelsToday(state) >= DAILY_VOLUNTARY_DUEL_LIMIT) {
    return {
      ok: false,
      reason: t("combat:duelSim.dailyDuelLimitReached", { max: DAILY_VOLUNTARY_DUEL_LIMIT }),
    };
  }
  if (isCharacterImprisoned(state, player.id)) {
    return {
      ok: false,
      reason: t("sim:time.imprisonActionLocked"),
    };
  }
  if (player.health < DUEL_MIN_HEALTH) {
    return {
      ok: false,
      reason: t("sim:time.trainLowStamina", {
        health: player.health,
        maxHealth: player.maxHealth,
        minHealth: DUEL_MIN_HEALTH,
      }),
    };
  }
  return { ok: true };
}

export function initiateVoluntaryDuel(
  state: WorldState,
  spec: DuelSpec,
  rng?: DeterministicRNG,
  narrative: NarrativeProvider = defaultNarrativeProvider,
  options: StartDuelOptions = {}
): { ok: boolean; duel: DuelState | null; staminaCost: number; message: string } {
  const primaryTargetId = spec.enemyCharIds[0];
  if (!primaryTargetId) {
    return {
      ok: false,
      duel: null,
      staminaCost: 0,
      message: t("combat:duelSim.invalidDuelTarget"),
    };
  }
  const check = canInitiateVoluntaryDuel(state, primaryTargetId);
  if (!check.ok) {
    return {
      ok: false,
      duel: null,
      staminaCost: 0,
      message: check.reason ?? t("combat:duelSim.invalidDuelTarget"),
    };
  }

  const player = state.characters[state.playerCharId]!;
  player.health = clamp(player.health - DUEL_STAMINA_COST, 1, player.maxHealth);

  incrementDailyCounter(
    state,
    "voluntary_duels",
    "duels_started_day",
    "duels_started_count"
  );
  for (const eid of spec.enemyCharIds) {
    if (eid) {
      setDailyFlag(state, `duel_target_day_${eid}`);
    }
  }

  const duel = startDuel(state, spec, null, rng, narrative, options);
  return {
    ok: true,
    duel,
    staminaCost: DUEL_STAMINA_COST,
    message: "",
  };
}

export interface CouncilFieldOpCheck {
  supported: boolean;
  atEligibleLocation: boolean;
  ok: boolean;
  staminaCost: number;
  minHealth: number;
  actionKind?: "bandit_hunt" | "caravan_raid" | "escort_trial" | "vanguard_clash" | "night_recon";
  reason?: string;
}

export function canExecuteCouncilFieldOperation(state: WorldState): CouncilFieldOpCheck {
  const player = state.characters[state.playerCharId];
  const active = getActiveCouncilMission(state, state.playerCharId);
  const status = checkCouncilMissionStatus(state, state.playerCharId);
  if (!player || !player.alive || !active || active.status !== "accepted" || status.ready || status.expired) {
    return { supported: false, atEligibleLocation: false, ok: false, staminaCost: 0, minHealth: 0 };
  }
  if (isCharacterImprisoned(state, player.id)) {
    return {
      supported: true,
      atEligibleLocation: false,
      ok: false,
      staminaCost: 0,
      minHealth: 0,
      reason: t("sim:time.imprisonActionLocked"),
    };
  }
  if (
    active.category !== "bandit_hunt" &&
    active.category !== "sect_trial" &&
    active.category !== "expedition" &&
    active.category !== "espionage"
  ) {
    return { supported: false, atEligibleLocation: false, ok: false, staminaCost: 0, minHealth: 0 };
  }

  const staminaCost =
    active.category === "expedition" ? 18 : active.category === "espionage" ? 14 : 15;
  const minHealth =
    active.category === "expedition" ? 22 : active.category === "espionage" ? 18 : 20;
  const actionKind: NonNullable<CouncilFieldOpCheck["actionKind"]> =
    active.category === "bandit_hunt"
      ? active.id.endsWith("_raid")
        ? "caravan_raid"
        : "bandit_hunt"
      : active.category === "sect_trial"
      ? "escort_trial"
      : active.category === "expedition"
      ? "vanguard_clash"
      : "night_recon";

  const curLocId = player.locationId;
  const targetLocId = active.targetLocationId;
  const sameLoc = !targetLocId || curLocId === targetLocId;
  const sameRegion =
    Boolean(targetLocId) &&
    Boolean(state.locations[curLocId]?.regionId) &&
    state.locations[curLocId]?.regionId === state.locations[targetLocId!]?.regionId;
  const adjacentBorder =
    Boolean(targetLocId) &&
    [...state.roads, ...state.trails].some(
      (e) =>
        (e.from === curLocId && e.to === targetLocId) ||
        (e.to === curLocId && e.from === targetLocId)
    );

  const atEligibleLocation =
    active.category === "espionage"
      ? sameLoc
      : active.category === "expedition"
      ? sameLoc || sameRegion || adjacentBorder
      : sameLoc || sameRegion;

  if (!atEligibleLocation) {
    const targetName = targetLocId ? state.locations[targetLocId]?.name ?? targetLocId : "";
    return {
      supported: true,
      atEligibleLocation: false,
      ok: false,
      staminaCost,
      minHealth,
      actionKind,
      reason: t("combat:duelSim.councilOp.notAtTarget", { loc: targetName }),
    };
  }
  if (state.pendingDuel) {
    return {
      supported: true,
      atEligibleLocation: true,
      ok: false,
      staminaCost,
      minHealth,
      actionKind,
      reason: t("combat:duelSim.invalidUnit"),
    };
  }
  if (hasDailyFlag(state, "council_field_op_day")) {
    return {
      supported: true,
      atEligibleLocation: true,
      ok: false,
      staminaCost,
      minHealth,
      actionKind,
      reason: t("combat:duelSim.councilOp.dailyCooldown"),
    };
  }
  if (player.health < minHealth) {
    return {
      supported: true,
      atEligibleLocation: true,
      ok: false,
      staminaCost,
      minHealth,
      actionKind,
      reason: t("sim:time.trainLowStamina", {
        health: player.health,
        maxHealth: player.maxHealth,
        minHealth,
      }),
    };
  }
  return {
    supported: true,
    atEligibleLocation: true,
    ok: true,
    staminaCost,
    minHealth,
    actionKind,
  };
}

export function executeCouncilFieldOperation(
  state: WorldState,
  rng?: DeterministicRNG,
  narrative: NarrativeProvider = defaultNarrativeProvider
): { ok: boolean; duel: DuelState | null; staminaCost: number; message: string } {
  const check = canExecuteCouncilFieldOperation(state);
  if (!check.ok) {
    return {
      ok: false,
      duel: null,
      staminaCost: 0,
      message: check.reason ?? t("combat:duelSim.invalidDuelTarget"),
    };
  }

  const player = state.characters[state.playerCharId]!;
  const active = getActiveCouncilMission(state, state.playerCharId)!;
  player.health = clamp(player.health - check.staminaCost, 1, player.maxHealth);
  setDailyFlag(state, "council_field_op_day");

  const companionCharIds = getActiveCompanions(state).map((c) => c.id);
  const rank = clamp(player.rank, 0, 4);
  const missionLocId = active.targetLocationId ?? player.locationId;

  let mode: DuelMode = "brawl";
  let vipName: string | undefined;
  let customEnemies: CustomDuelEnemySpec[] = [];

  if (check.actionKind === "caravan_raid") {
    mode = "brawl";
    customEnemies = [
      {
        id: "duel_op_caravan_capt",
        name: t("combat:duelSim.councilOp.caravanCaptain"),
        martial: clamp(54 + rank * 7, 56, 82),
        command: 62,
        intellect: 58,
        combatArt: clamp(2 + Math.floor(rank / 2), 2, 4),
      },
      {
        id: "duel_op_caravan_guard",
        name: t("combat:duelSim.councilOp.caravanGuard"),
        martial: clamp(46 + rank * 5, 48, 70),
        command: 52,
        combatArt: 2,
        isGuard: true,
      },
    ];
  } else if (check.actionKind === "bandit_hunt") {
    mode = "brawl";
    customEnemies = [
      {
        id: "duel_op_bandit_chief",
        name: t("combat:duelSim.councilOp.banditChief"),
        martial: clamp(54 + rank * 7, 56, 82),
        command: 56,
        intellect: 52,
        combatArt: clamp(2 + Math.floor(rank / 2), 2, 4),
      },
      {
        id: "duel_op_bandit_raider",
        name: t("combat:duelSim.councilOp.banditRaider"),
        martial: clamp(45 + rank * 5, 48, 68),
        combatArt: 2,
        isGuard: true,
      },
    ];
  } else if (check.actionKind === "escort_trial") {
    mode = "escort_vip";
    vipName = active.id.endsWith("_escort")
      ? t("combat:duelSim.councilOp.merchantVip")
      : t("combat:duelSim.councilOp.sectVip");
    customEnemies = [
      {
        id: "duel_op_hijack_leader",
        name: t("combat:duelSim.councilOp.hijackLeader"),
        martial: clamp(53 + rank * 7, 55, 80),
        command: 56,
        combatArt: clamp(2 + Math.floor(rank / 2), 2, 4),
      },
      {
        id: "duel_op_hijack_thug",
        name: t("combat:duelSim.councilOp.hijackThug"),
        martial: clamp(45 + rank * 5, 47, 68),
        combatArt: 2,
        isGuard: true,
      },
    ];
  } else if (check.actionKind === "vanguard_clash") {
    mode = "brawl";
    customEnemies = [
      {
        id: "duel_op_vanguard_gen",
        name: t("combat:duelSim.councilOp.vanguardGeneral"),
        martial: clamp(60 + rank * 7, 64, 88),
        command: 72,
        intellect: 64,
        combatArt: clamp(2 + Math.ceil(rank / 2), 3, 4),
      },
      {
        id: "duel_op_vanguard_elite",
        name: t("combat:duelSim.councilOp.vanguardElite"),
        martial: clamp(50 + rank * 6, 54, 74),
        command: 60,
        combatArt: 2,
        isGuard: true,
      },
    ];
  } else {
    mode = "night_raid";
    customEnemies = [
      {
        id: "duel_op_night_warden",
        name: t("combat:duelSim.councilOp.nightWarden"),
        martial: clamp(55 + rank * 6, 58, 80),
        intellect: 65,
        stealthArt: 3,
        combatArt: clamp(2 + Math.floor(rank / 2), 2, 4),
        isTarget: true,
      },
      {
        id: "duel_op_night_sentry",
        name: t("combat:duelSim.councilOp.nightSentry"),
        martial: clamp(44 + rank * 4, 46, 64),
        combatArt: 1,
        isGuard: true,
      },
    ];
  }

  const fieldOpScale = getBalanceConfig(state).duel.fieldOpEnemyScaleMultiplier;
  if (fieldOpScale !== 1.0) {
    customEnemies = customEnemies.map((ce) => ({
      ...ce,
      martial: clamp(Math.round(ce.martial * fieldOpScale), 35, 100),
    }));
  }

  const duel = startDuel(
    state,
    {
      mode,
      enemyCharIds: [],
      companionCharIds,
      locationId: missionLocId,
      isSparring: false,
    },
    null,
    rng,
    narrative,
    {
      isSparring: false,
      includeExtraGuards: false,
      vipName,
      alertThreshold: 85,
      customEnemies,
    }
  );

  return {
    ok: true,
    duel,
    staminaCost: check.staminaCost,
    message: "",
  };
}

export function selectQuickSparOpponent(state: WorldState): Character | null {
  const player = state.characters[state.playerCharId];
  if (!player) return null;
  const compareClosest = (a: Character, b: Character) => {
    const diff =
      Math.abs(a.stats.martial - player.stats.martial) -
      Math.abs(b.stats.martial - player.stats.martial);
    return diff !== 0 ? diff : a.id.localeCompare(b.id);
  };
  const companionSet = new Set(state.playerCompanions ?? []);
  const sameLoc = Object.values(state.characters)
    .filter(
      (c) =>
        c.alive &&
        c.id !== player.id &&
        (c.locationId === player.locationId || companionSet.has(c.id))
    )
    .sort(compareClosest);
  const freshSameLoc = sameLoc.filter((c) => !hasDueledTargetToday(state, c.id));
  if (freshSameLoc.length > 0) return freshSameLoc[0]!;
  if (sameLoc.length > 0) return sameLoc[0]!;
  return null;
}

export function startDuel(
  state: WorldState,
  spec: DuelSpec,
  cont?: EventContinuation | null,
  rng?: DeterministicRNG,
  narrative: NarrativeProvider = defaultNarrativeProvider,
  options: StartDuelOptions = {}
): DuelState {
  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  const player = state.characters[state.playerCharId];
  const units: DuelUnit[] = [];

  units.push(
    buildDuelUnitFromChar(state, player, {
      id: `duel_player_${state.playerCharId}`,
      team: "player",
      isPlayer: true,
      fallbackName: player?.name ?? t("combat:duelSim.fallbackPlayer"),
      x: spec.mode === "night_raid" ? 0 : 1,
      y: 2,
      rng: activeRng,
    })
  );

  // Companions (NvM)
  const compIds = spec.companionCharIds ?? [];
  for (let i = 0; i < Math.min(compIds.length, 3); i++) {
    const comp = state.characters[compIds[i]!];
    if (!comp) continue;
    units.push(
      buildDuelUnitFromChar(state, comp, {
        id: `duel_ally_${comp.id}_${i}`,
        team: "player",
        isPlayer: false,
        fallbackName: comp.name,
        x: 1,
        y: (i % 3) + 1,
        rng: activeRng,
      })
    );
  }

  // Escort VIP
  if (spec.mode === "escort_vip") {
    units.push(
      buildDuelUnitFromChar(state, undefined, {
        id: "duel_vip",
        team: "player",
        isPlayer: false,
        isVip: true,
        fallbackName: options.vipName ?? t("combat:duelSim.fallbackVip"),
        x: 0,
        y: 2,
        rng: activeRng,
      })
    );
  }

  // Enemies
  const enemyIds = spec.enemyCharIds.length > 0 ? spec.enemyCharIds : ["npc_enemy"];
  if (options.customEnemies && options.customEnemies.length > 0) {
    for (let i = 0; i < Math.min(options.customEnemies.length, 4); i++) {
      const ce = options.customEnemies[i]!;
      units.push(
        buildDuelUnitFromChar(state, undefined, {
          id: ce.id ?? `duel_custom_enemy_${i + 1}`,
          team: "enemy",
          isPlayer: false,
          isTarget: ce.isTarget ?? (spec.mode === "night_raid" && i === 0),
          isGuard: ce.isGuard,
          fallbackName: ce.name,
          x: i === 0 ? 5 : 4,
          y: Math.min(4, i + 1),
          rng: activeRng,
          statOverrides: {
            martial: ce.martial,
            command: ce.command,
            intellect: ce.intellect,
            combatArt: ce.combatArt,
            stealthArt: ce.stealthArt,
          },
        })
      );
    }
  } else {
    for (let i = 0; i < Math.min(enemyIds.length, 4); i++) {
      const eid = enemyIds[i]!;
      const enemyChar = state.characters[eid];
      units.push(
        buildDuelUnitFromChar(state, enemyChar, {
          id: `duel_enemy_${eid}_${i}`,
          team: "enemy",
          isPlayer: false,
          isTarget: spec.mode === "night_raid" && i === 0,
          fallbackName: enemyChar?.name ?? t("combat:duelSim.fallbackEnemy"),
          x: 5,
          y: Math.min(4, i + 1),
          rng: activeRng,
        })
      );
    }
  }

  if (
    options.includeExtraGuards !== false &&
    (spec.mode === "escort_vip" || spec.mode === "night_raid") &&
    enemyIds.length === 1
  ) {
    units.push(
      buildDuelUnitFromChar(state, undefined, {
        id: "duel_guard_1",
        team: "enemy",
        isPlayer: false,
        isGuard: true,
        fallbackName:
          spec.mode === "night_raid"
            ? t("combat:duelSim.guardNightRaid")
            : t("combat:duelSim.guardEscort"),
        x: 4,
        y: 3,
        rng: activeRng,
      })
    );
  }

  const openingLine = narrative.renderDispatch(
    "duel",
    "duel.opening",
    { speaker: player?.name ?? t("combat:duelSim.fallbackSelf") },
    { state, speaker: player }
  );

  const duelState: DuelState = {
    mode: spec.mode,
    isSparring: Boolean(spec.isSparring || options.isSparring),
    turn: 1,
    activeTeam: "player",
    alertLevel: 0,
    alertThreshold: options.alertThreshold ?? 100,
    reinforcementsSpawned: 0,
    locationId: spec.locationId ?? player?.locationId,
    interceptionSquadId: spec.interceptionSquadId,
    interceptionKind: spec.interceptionKind,
    units,
    props: [],
    burnTiles: [],
    rubbleTiles: [],
    exitTiles: [],
    playerStance: null,
    aiStance: null,
    roundStanceWinner: null,
    lastStanceResolution: null,
    deckReshuffles: 0,
    logs: [openingLine],
    outcome: "ongoing",
    continuation: cont ?? null,
  };
  duelState.san9 = createInitialSan9State(duelState, state);

  state.pendingDuel = duelState;
  state.speed = "paused";
  state.autoPauseReason = "duel";
  state.statsCounters.duelsFought += 1;
  ensurePlayerCareerStats(state).duelsFought += 1;
  state.rngState = activeRng.getState();

  return duelState;
}

function awardCombatArtXp(state: WorldState, player: Character, xpGain: number): void {
  if (xpGain <= 0) return;
  awardCharacterArtXp(state, player, "combat", xpGain);
}

export function applyDuelFateChoice(
  state: WorldState,
  fate: DuelFateChoice,
  hooks?: SimHooks,
  rng?: DeterministicRNG,
  narrative: NarrativeProvider = defaultNarrativeProvider
): DuelOutcome {
  const duel = getActiveDuel(state);
  if (!duel) {
    return {
      ok: false,
      outcome: "draw",
      mode: "duel",
      enemyCharIds: [],
      defeatedEnemyIds: [],
      lootedItems: [],
      silverLooted: 0,
      vipSurvived: false,
      turnsElapsed: 0,
      summary: t("combat:duelSim.noEndedDuel"),
    };
  }

  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  const player = state.characters[state.playerCharId];
  const playerUnit = duel.units.find((u) => u.isPlayer);
  const enemyCharIds = duel.units
    .filter((u) => u.team === "enemy" && u.charId)
    .map((u) => u.charId!)
    .filter((id, i, arr) => arr.indexOf(id) === i);
  const defeatedEnemyIds = duel.units
    .filter((u) => u.team === "enemy" && !u.alive && u.charId)
    .map((u) => u.charId!);
  const primaryEnemyId = enemyCharIds[0];
  const primaryEnemy = primaryEnemyId ? state.characters[primaryEnemyId] : undefined;

  let learnedCardId: string | undefined;
  const lootedItems: string[] = [];
  let silverLooted = 0;
  let sparringXpGained: number | undefined;
  let summary = "";
  const isSparring = Boolean(duel.isSparring);

  duel.chosenFate = isSparring ? "spare" : fate;

  if (player && !isSparring && playerUnit) {
    // Persist net battle attrition without ever healing above pre-duel stamina
    const startRatio = player.health / Math.max(1, player.maxHealth);
    const endRatio = playerUnit.hp / Math.max(1, playerUnit.maxHp);
    if (endRatio < startRatio) {
      const injuryLoss = Math.round((startRatio - endRatio) * player.maxHealth * 0.5);
      player.health = clamp(Math.min(player.health, player.health - injuryLoss), 15, player.maxHealth);
    }

    // Real martial triumph grants combat XP, Merit, Fame, and can awaken Crippled-Sword Mastery
    awardCombatArtXp(state, player, 40);
    addCharacterMerit(state, player.id, 25);
    if (fate !== "execute") {
      player.fame = clamp(player.fame + 12, 0, 10_000);
    }
    tryAwakenCrippledMastery(state, player);
  }

  if (player && primaryEnemy && isSparring) {
    // Friendly martial sparring: point-to-stop, never scars/cripples/executes, grants martial XP & camaraderie
    const xpGain = 30;
    sparringXpGained = xpGain;
    awardCombatArtXp(state, player, xpGain);
    primaryEnemy.affinityToPlayer = clamp(primaryEnemy.affinityToPlayer + 8, -100, 100);
    const learnCandidates = primaryEnemy.martialCards.filter(
      (cid) => !player.martialCards.includes(cid) && state.martialCards[cid] !== undefined
    );
    const effIntellect = getEffectiveStats(state, player).intellect;
    const learnChance = 0.35 + effIntellect / 300;
    if (learnCandidates.length > 0 && activeRng.next() < learnChance) {
      const picked = activeRng.pick(learnCandidates) ?? learnCandidates[0]!;
      player.martialCards.push(picked);
      learnedCardId = picked;
    }
    const cardLabel = learnedCardId
      ? state.martialCards[learnedCardId]?.name ?? learnedCardId
      : "";
    summary = learnedCardId
      ? t("combat:duelSim.sparWinLearned", {
          player: player.name,
          enemy: primaryEnemy.name,
          card: cardLabel,
          xp: xpGain,
        })
      : t("combat:duelSim.sparWin", {
          player: player.name,
          enemy: primaryEnemy.name,
          xp: xpGain,
        });
  } else if (player && primaryEnemy) {
    let anonymousExecution = false;
    if (fate === "spare") {
      primaryEnemy.affinityToPlayer = clamp(
        primaryEnemy.affinityToPlayer + 15,
        -100,
        100
      );
      recordMemoryEdge(
        state,
        primaryEnemy.id,
        player.id,
        "saved_life",
        35,
        "memory.duel_spared",
        { victor: player.name }
      );
      const learnCandidates = primaryEnemy.martialCards.filter(
        (cid) => !player.martialCards.includes(cid) && state.martialCards[cid] !== undefined
      );
      const effIntellect = getEffectiveStats(state, player).intellect;
      const learnChance = 0.45 + effIntellect / 250;
      if (learnCandidates.length > 0 && activeRng.next() < learnChance) {
        const picked = activeRng.pick(learnCandidates) ?? learnCandidates[0]!;
        player.martialCards.push(picked);
        learnedCardId = picked;
      }
      const cardLabel = learnedCardId
        ? state.martialCards[learnedCardId]?.name ?? learnedCardId
        : "";
      summary = learnedCardId
        ? t("combat:duelSim.fateSpareLearned", {
            player: player.name,
            enemy: primaryEnemy.name,
            card: cardLabel,
          })
        : t("combat:duelSim.fateSpare", {
            player: player.name,
            enemy: primaryEnemy.name,
          });
    } else if (fate === "cripple") {
      const impTrait =
        Object.values(state.traits).find(
          (tr) => tr.category === "impairment" && !primaryEnemy.traits.includes(tr.id)
        )?.id ??
        Object.values(state.traits).find((tr) => tr.category === "impairment")?.id ??
        "internal_wound";
      const addedNewImpairment = !primaryEnemy.traits.includes(impTrait);
      if (addedNewImpairment) {
        primaryEnemy.traits.push(impTrait);
      }
      primaryEnemy.stats.martial = clamp(
        primaryEnemy.stats.martial - (addedNewImpairment ? 2 : 8),
        5,
        100
      );
      primaryEnemy.affinityToPlayer = clamp(
        primaryEnemy.affinityToPlayer - 45,
        -100,
        100
      );
      player.infamy = clamp(player.infamy + 18, 0, 10_000);
      markCharacterFeared(state, primaryEnemy.id, player.id);
      recordMemoryEdge(
        state,
        primaryEnemy.id,
        player.id,
        "crippled",
        65,
        "memory.duel_crippled",
        { victor: player.name }
      );
      summary = t("combat:duelSim.fateCripple", {
        player: player.name,
        enemy: primaryEnemy.name,
      });
    } else {
      // execute
      primaryEnemy.alive = false;
      primaryEnemy.health = 0;
      cleanupCharacterWorldPresence(state, primaryEnemy.id);
      const infilBonus = player.honoraryAccolade
        ? getAccoladeModifiers(player.honoraryAccolade).infiltrationBonusPct / 100
        : 0;
      const silentNightRaid =
        duel.mode === "night_raid" &&
        duel.alertLevel < duel.alertThreshold &&
        (getEffectiveArts(state, player).stealth >= 3 ||
          activeRng.next() < 0.35 + getEffectiveArts(state, player).stealth * 0.12 + infilBonus);
      anonymousExecution = silentNightRaid;
      player.infamy = clamp(player.infamy + (silentNightRaid ? 12 : 28), 0, 10_000);
      player.fame = clamp(player.fame + (silentNightRaid ? 8 : 20), 0, 10_000);
      if (duel.mode === "night_raid") {
        awardCharacterArtXp(state, player, "stealth", 35);
      }

      // Loot weapon or treasure
      const lootable =
        primaryEnemy.treasures.find((id) => {
          const it = state.items[id];
          return it?.kind === "weapon" || it?.kind === "treasure" || it?.kind === "manual";
        }) ?? primaryEnemy.treasures[0];
      if (lootable) {
        primaryEnemy.treasures = primaryEnemy.treasures.filter((id) => id !== lootable);
        if (primaryEnemy.equippedWeaponId === lootable) {
          primaryEnemy.equippedWeaponId = undefined;
        }
        player.treasures.push(lootable);
        lootedItems.push(lootable);
      }
      silverLooted = Math.round(primaryEnemy.wealth * 0.35);
      if (silverLooted > 0) {
        primaryEnemy.wealth = Math.max(0, primaryEnemy.wealth - silverLooted);
        player.wealth = clamp(player.wealth + silverLooted, 0, 10_000_000);
      }

      // Spawn slain_kin_or_master vendetta edges unless the night raid remained completely anonymous
      if (!silentNightRaid) {
        const avengerIds = new Set<string>([
          ...(primaryEnemy.swornSiblings ?? []),
          ...(primaryEnemy.heirIds ?? []),
          ...(primaryEnemy.discipleIds ?? []),
        ]);
        if (primaryEnemy.masterId) avengerIds.add(primaryEnemy.masterId);
        for (const c of Object.values(state.characters)) {
          if (!c.alive || c.id === player.id || c.id === primaryEnemy.id) continue;
          if (
            c.masterId === primaryEnemy.id ||
            c.swornSiblings?.includes(primaryEnemy.id) ||
            (primaryEnemy.orgId && c.orgId === primaryEnemy.orgId && c.rank >= 2)
          ) {
            avengerIds.add(c.id);
          }
        }
        for (const avengerId of Array.from(avengerIds).slice(0, 6)) {
          recordMemoryEdge(
            state,
            avengerId,
            player.id,
            "slain_kin_or_master",
            75,
            "memory.blood_feud",
            { detail: primaryEnemy.name }
          );
        }
      }

      summary = t("combat:duelSim.fateExecute", {
        player: player.name,
        enemy: primaryEnemy.name,
      });
    }

    if (!anonymousExecution) {
      registerNemesisFromDuelDisposition(state, primaryEnemy.id, fate, activeRng);
    } else {
      pruneNemesisRegistry(state);
    }
  } else if (player && !isSparring) {
    const xpGain = 24;
    awardCombatArtXp(state, player, xpGain);
    if (duel.mode === "night_raid") {
      awardCharacterArtXp(state, player, "stealth", 28);
    }
    const escortMult =
      duel.mode === "escort_vip" && player.honoraryAccolade
        ? getAccoladeModifiers(player.honoraryAccolade).escortFeeMultiplier
        : 1;
    const opSpoils = Math.round((35 + Math.max(0, player.rank) * 15) * escortMult);
    player.wealth = clamp(player.wealth + opSpoils, 0, 10_000_000);
    silverLooted += opSpoils;
    summary = t("combat:duelSim.fateFieldOpWin", {
      player: player.name,
      silver: opSpoils,
      xp: xpGain,
    });
  } else {
    summary = t("combat:duelSim.fateGenericWin");
  }

  // Settle world-map caravan raid spoils & Outlaw bounty contracts on real martial victory
  if (player && !isSparring) {
    const interceptedSquadOrgId = duel.interceptionSquadId
      ? state.squads[duel.interceptionSquadId]?.orgId ?? null
      : null;
    if (duel.interceptionSquadId) {
      const raidedSq = state.squads[duel.interceptionSquadId];
      if (raidedSq && raidedSq.kind === "caravan") {
        const raidSilver = Math.max(
          60,
          Math.round(
            (raidedSq.cargo?.silver ?? 0) + (raidedSq.cargo?.purchaseCost ?? 80) * 0.65
          )
        );
        player.wealth = clamp(player.wealth + raidSilver, 0, 10_000_000);
        silverLooted += raidSilver;

        let lootedGoodsCount = 0;
        player.treasures = player.treasures ?? [];
        for (const [goodId, qty] of Object.entries(raidedSq.cargo?.goods ?? {})) {
          if (qty <= 0) continue;
          const take = Math.min(qty, Math.max(1, Math.min(2, Math.ceil(qty * 0.5))));
          if (take > 0 && lootedGoodsCount < 3) {
            const actualTake = Math.min(take, 3 - lootedGoodsCount);
            for (let k = 0; k < actualTake; k++) {
              player.treasures.push(goodId);
            }
            lootedItems.push(goodId);
            lootedGoodsCount += actualTake;
          }
        }
        if (player.track === "outlaw") {
          addCharacterMerit(state, player.id, 30);
        }
        player.infamy = clamp(player.infamy + 12, 0, 10_000);
        delete state.squads[raidedSq.id];

        const goodsText =
          lootedGoodsCount > 0
            ? t("combat:duelSim.caravanRaidGoodsClause", { count: lootedGoodsCount })
            : "";
        summary = `${summary} ${t("combat:duelSim.caravanRaidSpoils", {
          silver: raidSilver,
          goodsText,
        })}`;
      }
    }

    if (enemyCharIds.length > 0) {
      const bountyRes = settleBountyContractsForDefeatedTarget(
        state,
        player.id,
        enemyCharIds
      );
      if (bountyRes.messages.length > 0) {
        summary = `${summary} ${bountyRes.messages.join(" ")}`;
      }
    }

    const raidLocId = duel.locationId ?? player.locationId;
    if (
      raidLocId &&
      (duel.mode === "night_raid" ||
        duel.interceptionKind === "raid_caravan" ||
        duel.interceptionKind === "ambush_squad" ||
        player.track === "outlaw")
    ) {
      const defeatedOrgIds: Array<string | null> = [];
      if (interceptedSquadOrgId) {
        defeatedOrgIds.push(interceptedSquadOrgId);
      }
      for (const eid of enemyCharIds) {
        defeatedOrgIds.push(state.characters[eid]?.orgId ?? null);
      }
      const blackIron = settleBlackIronBountiesAtLocation(state, player.id, raidLocId, {
        defeatedOrgIds,
      });
      if (blackIron.totalSilver > 0) {
        silverLooted += blackIron.totalSilver;
      }
    }
  }

  state.chronicleLog.push({
    year: state.year,
    month: state.month,
    day: state.day,
    text: summary,
  });

  const isBattleCutIn = Boolean(
    state.pendingBattle &&
      state.pendingBattle.awaitingDuelCutIn === true &&
      state.pendingBattle.outcome === "ongoing"
  );
  const cont = duel.continuation ?? (isBattleCutIn ? null : state.pendingContinuation) ?? null;
  const mode = duel.mode;
  const turnsElapsed = duel.turn;
  const vipSurvived =
    mode !== "escort_vip" ||
    Boolean(duel.units.find((u) => u.isVip && u.alive));

  ensurePlayerCareerStats(state).duelsWon += 1;
  if (!isSparring) {
    for (const eid of enemyCharIds) {
      const ech = state.characters[eid];
      const eOrg = ech?.orgId ? state.organizations[ech.orgId] : undefined;
      if (eOrg && eOrg.track === "sect" && (eOrg.leaderId === eid || (ech?.rank ?? 0) >= 4)) {
        state.flags[`sect_defeated_${eOrg.id}`] = true;
      }
    }
  }
  duel.outcome = "win";
  state.pendingDuel = null;
  if (state.autoPauseReason === "duel") {
    state.autoPauseReason = isBattleCutIn ? "battle" : null;
  }
  state.rngState = activeRng.getState();

  if (cont) {
    resumeContinuation(state, cont, "win", hooks, narrative, activeRng);
  }

  return {
    ok: true,
    outcome: "win",
    mode,
    ...(isSparring ? { isSparring: true } : {}),
    ...(sparringXpGained ? { sparringXpGained } : {}),
    fate: isSparring ? "spare" : fate,
    enemyCharIds,
    defeatedEnemyIds,
    learnedCardId,
    lootedItems,
    silverLooted,
    vipSurvived,
    turnsElapsed,
    summary,
  };
}

export function completeDuel(
  state: WorldState,
  hooks?: SimHooks,
  rng?: DeterministicRNG,
  narrative: NarrativeProvider = defaultNarrativeProvider,
  options: {
    defaultFateOnWin?: DuelFateChoice;
    triggerDefeatAdventureOnLoss?: boolean;
  } = {}
): DuelOutcome {
  const duel = getActiveDuel(state);
  if (!duel) {
    return {
      ok: false,
      outcome: "draw",
      mode: "duel",
      enemyCharIds: [],
      defeatedEnemyIds: [],
      lootedItems: [],
      silverLooted: 0,
      vipSurvived: false,
      turnsElapsed: 0,
      summary: t("combat:duelSim.noActiveDuel"),
    };
  }

  const finalStatus =
    duel.outcome === "ongoing" ? updateDuelOutcome(duel) : duel.outcome;

  if (finalStatus === "win") {
    return applyDuelFateChoice(
      state,
      duel.chosenFate ?? options.defaultFateOnWin ?? "spare",
      hooks,
      rng,
      narrative
    );
  }

  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  const outcome: "lose" | "draw" = finalStatus === "draw" ? "draw" : "lose";
  const enemyCharIds = duel.units
    .filter((u) => u.team === "enemy" && u.charId)
    .map((u) => u.charId!)
    .filter((id, i, arr) => arr.indexOf(id) === i);
  const defeatedEnemyIds = duel.units
    .filter((u) => u.team === "enemy" && !u.alive && u.charId)
    .map((u) => u.charId!);
  const vipSurvived =
    duel.mode !== "escort_vip" ||
    Boolean(duel.units.find((u) => u.isVip && u.alive));
  const mode = duel.mode;
  const isSparring = Boolean(duel.isSparring);
  const turnsElapsed = duel.turn;
  const isBattleCutIn = Boolean(
    state.pendingBattle &&
      state.pendingBattle.awaitingDuelCutIn === true &&
      state.pendingBattle.outcome === "ongoing"
  );
  const cont = duel.continuation ?? (isBattleCutIn ? null : state.pendingContinuation) ?? null;

  let defeatAdventure: DefeatAdventureResult | undefined;
  let sparringXpGained: number | undefined;
  const player = state.characters[state.playerCharId];
  const primaryEnemy = enemyCharIds[0] ? state.characters[enemyCharIds[0]] : undefined;

  // Scripted story duels with custom onLose branches should not double-punish with random exile/jailbreak unless explicitly requested
  const hasScriptedLoseBranch = Boolean(cont?.onLoseBranch && cont.onLoseBranch.length > 0);
  const shouldTriggerDefeatAdventure =
    options.triggerDefeatAdventureOnLoss !== undefined
      ? options.triggerDefeatAdventureOnLoss
      : !hasScriptedLoseBranch && !isBattleCutIn;

  const enemyIsNemesis = Boolean(primaryEnemy && state.nemesisRegistry?.[primaryEnemy.id]);

  if (outcome === "lose" && isSparring) {
    const xpGain = 20;
    sparringXpGained = xpGain;
    if (player) {
      player.health = Math.max(1, player.health);
      awardCombatArtXp(state, player, xpGain);
    }
    if (primaryEnemy) {
      primaryEnemy.affinityToPlayer = clamp(primaryEnemy.affinityToPlayer + 3, -100, 100);
    }
  } else if (outcome === "lose" && shouldTriggerDefeatAdventure) {
    defeatAdventure = resolveDefeatAdventure(state, state.playerCharId, {
      context: "duel",
      victorCharId: enemyCharIds[0],
      ...(enemyIsNemesis ? { lethal: false } : {}),
      rng: activeRng,
      narrative,
    });
    if (enemyIsNemesis && primaryEnemy) {
      onNemesisDuelDefeat(state, primaryEnemy.id);
    }
  } else if (outcome === "lose" && enemyIsNemesis && primaryEnemy) {
    onNemesisDuelDefeat(state, primaryEnemy.id);
  }

  const summary =
    outcome === "draw"
      ? t("combat:duelSim.outcomeDrawSummary")
      : isSparring
      ? t("combat:duelSim.sparLose", {
          player: player?.name ?? t("combat:duelSim.fallbackPlayer"),
          enemy: primaryEnemy?.name ?? t("combat:duelSim.fallbackEnemy"),
          xp: sparringXpGained ?? 20,
        })
      : defeatAdventure?.message ?? t("combat:duelSim.outcomeLoseFallback");

  state.pendingDuel = null;
  if (state.autoPauseReason === "duel") {
    state.autoPauseReason = isBattleCutIn ? "battle" : null;
  }
  state.rngState = activeRng.getState();

  if (cont) {
    resumeContinuation(
      state,
      cont,
      outcome,
      hooks,
      narrative,
      activeRng
    );
  }

  return {
    ok: true,
    outcome,
    mode,
    ...(isSparring ? { isSparring: true } : {}),
    ...(sparringXpGained ? { sparringXpGained } : {}),
    enemyCharIds,
    defeatedEnemyIds,
    lootedItems: [],
    silverLooted: 0,
    vipSurvived,
    turnsElapsed,
    defeatAdventure,
    summary,
  };
}

// ============================================================================
// Romance of the Three Kingdoms IX (三国志9) Style Personal Duel Simulation
// ============================================================================

function computeUnitMaxSpirit(unit: DuelUnit | undefined): number {
  if (!unit) return 100;
  const bonusQi = Math.max(0, unit.maxQi - BASE_UNIT_MAX_QI);
  return clamp(100 + bonusQi * 5, 100, 135);
}

function createInitialSan9State(duel: DuelState, state?: WorldState): DuelSan9State {
  const dCfg = getBalanceConfig(state).duel;
  const playerUnit = duel.units.find((u) => u.isPlayer);
  const enemies = duel.units.filter((u) => u.team === "enemy");
  const firstAlive = enemies.find((u) => u.alive) ?? enemies[0];
  const maxPlayerSpirit = computeUnitMaxSpirit(playerUnit);
  const maxEnemySpirit = computeUnitMaxSpirit(firstAlive);
  const stealthArt = playerUnit?.stealthArt ?? 2;
  const pChar = state && playerUnit?.charId ? state.characters[playerUnit.charId] : undefined;
  const eChar = state && firstAlive?.charId ? state.characters[firstAlive.charId] : undefined;
  const pAccoladeSpirit = pChar?.honoraryAccolade
    ? getAccoladeModifiers(pChar.honoraryAccolade).duelOpeningSpiritBonus
    : 0;
  const eAccoladeSpirit = eChar?.honoraryAccolade
    ? getAccoladeModifiers(eChar.honoraryAccolade).duelOpeningSpiritBonus
    : 0;

  const basePlayerSpirit =
    duel.mode === "night_raid"
      ? clamp(
          dCfg.nightRaidBaseSpirit + stealthArt * dCfg.nightRaidStealthSpiritScale,
          dCfg.nightRaidBaseSpirit,
          maxPlayerSpirit
        )
      : dCfg.initialSpiritSymmetric;
  const initialPlayerSpirit = clamp(basePlayerSpirit + pAccoladeSpirit, 0, maxPlayerSpirit);
  const initialEnemySpirit = clamp(
    dCfg.initialSpiritSymmetric + eAccoladeSpirit,
    0,
    maxEnemySpirit
  );
  const initialMomentum =
    duel.mode === "night_raid" ? clamp(12 + stealthArt * 3, 12, 30) : 0;
  const maxBouts =
    duel.mode === "escort_vip"
      ? dCfg.escortMaxBouts
      : dCfg.maxBouts + Math.max(0, enemies.length - 1) * 4;

  return {
    bout: 0,
    maxBouts,
    playerPolicy: "aggressive",
    enemyPolicy: "aggressive",
    playerSpirit: initialPlayerSpirit,
    enemySpirit: initialEnemySpirit,
    maxPlayerSpirit,
    maxEnemySpirit,
    momentum: initialMomentum,
    activeEnemyUnitId: firstAlive?.id ?? "",
    defeatedEnemyCount: enemies.filter((u) => !u.alive).length,
    totalEnemyCount: enemies.length,
    lastBout: null,
    boutHistory: [],
    queuedFinisherCardId: null,
    companionAssistUsed: false,
    playerFocusCharge: false,
    enemyFocusCharge: false,
    playerShield: playerUnit?.guard ?? 0,
    enemyShield: firstAlive?.guard ?? 0,
    cardCooldowns: {},
    enemyCardCooldowns: {},
  };
}

export function ensureSan9State(duel: DuelState, state?: WorldState): DuelSan9State {
  if (!duel.san9) {
    duel.san9 = createInitialSan9State(duel, state);
  }
  duel.san9.cardCooldowns = duel.san9.cardCooldowns ?? {};
  duel.san9.enemyCardCooldowns = duel.san9.enemyCardCooldowns ?? {};
  const playerUnit = duel.units.find((u) => u.isPlayer);
  duel.san9.maxPlayerSpirit = computeUnitMaxSpirit(playerUnit);

  let activeEnemy = duel.units.find(
    (u) => u.id === duel.san9!.activeEnemyUnitId && u.team === "enemy" && u.alive
  );
  if (!activeEnemy) {
    const hasExplicitTargets =
      duel.mode === "night_raid" &&
      duel.units.some((u) => u.team === "enemy" && u.isTarget);
    const allTargetsEliminated =
      hasExplicitTargets &&
      !duel.units.some((u) => u.team === "enemy" && u.isTarget && u.alive);
    const nextAlive = allTargetsEliminated
      ? undefined
      : duel.units.find((u) => u.team === "enemy" && u.alive);
    if (nextAlive) {
      duel.san9.activeEnemyUnitId = nextAlive.id;
      activeEnemy = nextAlive;
    }
  }
  duel.san9.maxEnemySpirit = computeUnitMaxSpirit(activeEnemy);
  return duel.san9;
}

/**
 * Symmetric 4-Policy Tactical Cycle:
 *   aggressive (猛攻) > feint (奇招) > focus (蓄势) > defensive (固守) > aggressive (猛攻)
 *   Diagonals:
 *   - aggressive vs focus: aggressive wins immediate HP tempo while focus still banks high Spirit
 *   - feint vs defensive: neutral probing exchange (no free guard-break dominance)
 */
export function evaluatePolicyMatchup(
  playerPolicy: DuelPolicy,
  enemyPolicy: DuelPolicy
): {
  advantage: "player" | "enemy" | "even";
  playerAtkMult: number;
  enemyAtkMult: number;
  playerParryCounter: boolean;
  enemyParryCounter: boolean;
  playerInterrupt: boolean;
  enemyInterrupt: boolean;
} {
  const matrix = getBalanceConfig().duel.policyMatrix;
  const pEntry = matrix[playerPolicy][enemyPolicy];
  const eEntry = matrix[enemyPolicy][playerPolicy];
  return {
    advantage:
      pEntry.advantage === "self"
        ? "player"
        : pEntry.advantage === "opp"
        ? "enemy"
        : "even",
    playerAtkMult: pEntry.atkMult,
    enemyAtkMult: eEntry.atkMult,
    playerParryCounter: Boolean(pEntry.parryCounter),
    enemyParryCounter: Boolean(eEntry.parryCounter),
    playerInterrupt: Boolean(pEntry.interrupt),
    enemyInterrupt: Boolean(eEntry.interrupt),
  };
}

function collectUnitUniqueCardDefs(state: WorldState, unit: DuelUnit): MartialCardDef[] {
  const char = unit.charId ? state.characters[unit.charId] : undefined;
  const allIds = [
    ...(char?.martialCards ?? []),
    ...unit.hand,
    ...unit.drawPile,
    ...unit.discardPile,
  ];
  const seen = new Set<string>();
  const defs: MartialCardDef[] = [];
  for (const cid of allIds) {
    if (seen.has(cid)) continue;
    seen.add(cid);
    const def = state.martialCards[cid];
    if (def) defs.push(def);
  }
  return defs;
}

function isHealCardDef(card: MartialCardDef): boolean {
  const eff = (card.effect ?? "").toLowerCase();
  return (card.damage ?? 0) === 0 && (eff.includes("heal") || eff.includes("guard") || card.range === 0);
}

function getCardHealAmount(card: MartialCardDef): number {
  const m = (card.effect ?? "").match(/heal[_:]?(\d+)/i);
  if (m) return Number(m[1]);
  return isHealCardDef(card) ? 22 : 0;
}

function getCardGuardAmount(card: MartialCardDef): number {
  const eff = (card.effect ?? "").toLowerCase();
  const m = eff.match(/guard[_:]?(\d+)/i);
  if (m) return Number(m[1]);
  if (eff.includes("counter_guard") || eff.includes("stun_guard")) return 14;
  if (eff === "flip_prop") return 12;
  return 0;
}

export function computeFinisherSpiritCost(card: MartialCardDef, state?: WorldState): number {
  const fCfg = getBalanceConfig(state).duel.finisher;
  if (isHealCardDef(card)) {
    return fCfg.healSpiritCost;
  }
  const ap = Math.max(1, card.apCost ?? 1);
  const qi = Math.max(0, card.qiCost ?? 1);
  return clamp(
    fCfg.baseSpiritCost + ap * fCfg.apCostSpiritWeight + qi * fCfg.qiCostSpiritWeight,
    fCfg.baseSpiritCost + fCfg.apCostSpiritWeight,
    fCfg.maxSpiritCost
  );
}

export function computeFinisherCooldown(card: MartialCardDef, state?: WorldState): number {
  const fCfg = getBalanceConfig(state).duel.finisher;
  const tier = Math.round(clamp(card.tier ?? 1, 1, 3));
  if (tier >= 3 && (card.apCost ?? 1) <= 1) {
    return fCfg.fastAp1Tier3Cooldown;
  }
  return fCfg.tierCooldowns[tier] ?? 2;
}

function computeFinisherBasePower(attacker: DuelUnit, card: MartialCardDef): number {
  const qi = Math.max(0, card.qiCost ?? 1);
  const tier = clamp(card.tier ?? 1, 1, 3);
  const qiMult = 1.06 + Math.max(0, qi - 1) * 0.14 + (tier - 1) * 0.08;
  return Math.round(
    (card.damage ?? 20) * qiMult + attacker.martial * 0.3 + attacker.combatArt * 4.2
  );
}

function isPolicyCardResonant(
  policy: DuelPolicy,
  card: MartialCardDef,
  wasFocusCharged = false
): boolean {
  if (isHealCardDef(card)) {
    return policy === "defensive" || policy === "focus";
  }
  if (policy === "aggressive" && card.stance === "pojun") return true;
  if (policy === "feint" && card.stance === "lingshe") return true;
  if (policy === "defensive" && card.stance === "xuanwu") return true;
  if ((policy === "focus" || wasFocusCharged) && (card.tier ?? 1) >= 3) return true;
  return false;
}

function computeFinisherPolicyMultiplier(
  policy: DuelPolicy,
  matchupAtkMult: number,
  card: MartialCardDef,
  pierceGuard: boolean
): number {
  if (policy === "defensive") {
    return card.stance === "xuanwu" ? Math.max(0.92, matchupAtkMult) : 0.72;
  }
  if (pierceGuard) {
    return Math.max(1.05, matchupAtkMult);
  }
  return Math.max(0.85, matchupAtkMult);
}
function hasImpairmentTrait(state: WorldState, unit: DuelUnit): boolean {
  if (!unit.charId) return false;
  const ch = state.characters[unit.charId];
  if (!ch) return false;
  return ch.traits.some((tId) => state.traits[tId]?.category === "impairment");
}

function computeSan9BaseStrike(
  attacker: DuelUnit,
  defender: DuelUnit,
  state?: WorldState
): number {
  const sCfg = getBalanceConfig(state).duel.strikeAnchor;
  const defMitigation =
    defender.martial * sCfg.defMartialMitigation +
    (defender.command ?? 55) * sCfg.defCommandMitigation;
  const raw = Math.round(
    (attacker.martial * sCfg.martialScale +
      attacker.combatArt * sCfg.combatArtScale -
      defMitigation +
      sCfg.flatBase) *
      0.86
  );
  return Math.max(10, Math.round(softCap(raw, sCfg.softCapKnee, sCfg.softCapSlope)));
}

function computeSan9StrikeDamage(
  state: WorldState,
  attacker: DuelUnit,
  defender: DuelUnit,
  atkMult: number,
  isCrit: boolean,
  matchupAdv: "self" | "opp" | "even",
  opts: {
    baseOverride?: number;
    pierceGuard?: boolean;
    focusCharged?: boolean;
    critMultOverride?: number;
  } = {}
): number {
  const dCfg = getBalanceConfig(state).duel;
  const pCfg = dCfg.passives;
  const base = opts.baseOverride ?? computeSan9BaseStrike(attacker, defender, state);
  let mult = atkMult;

  if (opts.focusCharged) {
    mult *= dCfg.focusChargeMult;
  }
  if (attacker.stunnedTurns > 0) {
    mult *= dCfg.stunnedAtkMult;
  }
  if (attacker.frostSlowTurns > 0) {
    mult *= pCfg.frost_slow.slowAtkMult;
  }
  if (attacker.passives.includes("stance_master")) {
    if (matchupAdv === "self") {
      mult *= pCfg.stance_master.advMult;
    } else if (matchupAdv === "even") {
      mult *= pCfg.stance_master.evenMult;
    }
  }
  if (attacker.passives.includes("berserk_low_hp")) {
    const ratio = attacker.hp / Math.max(1, attacker.maxHp);
    if (ratio < pCfg.berserk_low_hp.lowHpRatio) {
      mult *= pCfg.berserk_low_hp.lowMult;
    } else if (ratio < pCfg.berserk_low_hp.midHpRatio) {
      mult *= pCfg.berserk_low_hp.midMult;
    }
  }
  if (attacker.passives.includes("crippled_surge")) {
    if (attacker.hp / Math.max(1, attacker.maxHp) < pCfg.crippled_surge.hpRatio) {
      mult *= pCfg.crippled_surge.lowMult;
    } else if (hasImpairmentTrait(state, attacker)) {
      mult *= pCfg.crippled_surge.traitMult;
    }
  }

  const critMult = isCrit ? opts.critMultOverride ?? 1.45 : 1;
  let dmg = Math.round(base * mult * critMult);

  if (!opts.pierceGuard) {
    if (defender.passives.includes("bati")) {
      dmg = Math.round(dmg * pCfg.bati.dmgMult);
    } else if (defender.passives.includes("huti")) {
      dmg = Math.round(dmg * pCfg.huti.dmgMult);
    } else if (defender.passives.includes("counter_guard")) {
      dmg = Math.round(dmg * pCfg.counter_guard.dmgMult);
    }
  }

  return Math.max(6, dmg);
}

function absorbWithUnitGuard(
  defender: DuelUnit,
  dmg: number,
  pierceGuard: boolean,
  halfPierce = false
): number {
  if (pierceGuard || defender.guard <= 0 || dmg <= 4) {
    return dmg;
  }
  const effectiveGuard = halfPierce ? Math.floor(defender.guard * 0.5) : defender.guard;
  const maxAbsorb = Math.round(dmg * 0.65);
  const absorbed = Math.min(effectiveGuard, maxAbsorb);
  defender.guard = Math.max(0, defender.guard - absorbed);
  return Math.max(4, dmg - absorbed);
}

export function getSan9FinisherOptions(state: WorldState): DuelFinisherOption[] {
  const duel = getActiveDuel(state);
  if (!duel) return [];
  const san9 = ensureSan9State(duel);
  const playerUnit = duel.units.find((u) => u.isPlayer && u.alive);
  if (!playerUnit) return [];

  const defs = collectUnitUniqueCardDefs(state, playerUnit);
  const dmgCards = defs
    .filter((d) => !isHealCardDef(d) && (d.damage ?? 0) > 0)
    .sort(
      (a, b) =>
        (b.tier ?? 1) - (a.tier ?? 1) ||
        (b.damage ?? 0) - (a.damage ?? 0) ||
        a.id.localeCompare(b.id)
    );
  const healCards = defs
    .filter((d) => isHealCardDef(d))
    .sort((a, b) => getCardHealAmount(b) - getCardHealAmount(a) || a.id.localeCompare(b.id));

  // Return the complete learned repertoire (no 3-card arbitrary lockout)
  const picked: MartialCardDef[] = [...dmgCards, ...healCards];

  const enemyUnit =
    duel.units.find((u) => u.id === san9.activeEnemyUnitId && u.team === "enemy" && u.alive) ??
    duel.units.find((u) => u.team === "enemy" && u.alive) ??
    null;

  const fCfg = getBalanceConfig(state).duel.finisher;
  const resonanceMultCfg = getBalanceConfig(state).duel.resonanceMult;

  return picked.map((def) => {
    const spiritCost = computeFinisherSpiritCost(def, state);
    const isHeal = isHealCardDef(def);
    const healAmt = getCardHealAmount(def);
    const heal = isHeal
      ? Math.max(24, healAmt + Math.round(playerUnit.combatArt * fCfg.healCombatArtScale) + fCfg.healBaseBonus)
      : healAmt > 0
      ? healAmt + playerUnit.combatArt * 2
      : 0;
    const cooldownRemaining = san9.cardCooldowns?.[def.id] ?? 0;
    const hasResonance = isPolicyCardResonant(
      san9.playerPolicy,
      def,
      Boolean(san9.playerFocusCharge)
    );
    const eff = (def.effect ?? "").toLowerCase();
    const pierceGuard = eff.includes("pierce_guard");
    const dashMult =
      eff.includes("dash") &&
      (san9.playerPolicy === "aggressive" || san9.playerPolicy === "feint")
        ? 1.1
        : 1.0;
    const resonanceMult = !isHeal && hasResonance ? resonanceMultCfg : 1.0;
    const policyPreviewMult =
      san9.playerPolicy === "defensive"
        ? def.stance === "xuanwu"
          ? 0.92
          : 0.72
        : 1.0;
    const finBase = isHeal ? 0 : computeFinisherBasePower(playerUnit, def);
    const estimatedDamage = isHeal
      ? 0
      : enemyUnit
      ? computeSan9StrikeDamage(
          state,
          playerUnit,
          enemyUnit,
          policyPreviewMult * resonanceMult * dashMult,
          false,
          "even",
          {
            baseOverride: finBase,
            pierceGuard,
            focusCharged: Boolean(san9.playerFocusCharge),
          }
        )
      : Math.max(6, Math.round(finBase * policyPreviewMult * resonanceMult * dashMult));
    return {
      cardId: def.id,
      name: def.name,
      description: def.description,
      stance: def.stance,
      tier: def.tier ?? 1,
      spiritCost,
      damage: def.damage ?? 0,
      estimatedDamage,
      heal,
      isHeal,
      cooldownRemaining,
      hasResonance,
      ready:
        san9.playerSpirit >= spiritCost &&
        playerUnit.stunnedTurns <= 0 &&
        cooldownRemaining <= 0,
    };
  });
}

export function setDuelPolicy(state: WorldState, policy: DuelPolicy): boolean {
  const duel = getActiveDuel(state);
  if (!duel || duel.outcome !== "ongoing") return false;
  const san9 = ensureSan9State(duel);
  san9.playerPolicy = policy;
  return true;
}

export function queueDuelFinisher(state: WorldState, cardId: string | null): boolean {
  const duel = getActiveDuel(state);
  if (!duel || duel.outcome !== "ongoing") return false;
  const san9 = ensureSan9State(duel);
  if (!cardId) {
    san9.queuedFinisherCardId = null;
    return true;
  }
  const opt = getSan9FinisherOptions(state).find((o) => o.cardId === cardId);
  if (!opt || !opt.ready) return false;
  san9.queuedFinisherCardId = san9.queuedFinisherCardId === cardId ? null : cardId;
  return true;
}

function computeAiSan9PolicyWeights(
  state: WorldState,
  enemy: DuelUnit,
  player: DuelUnit,
  san9: DuelSan9State
): Record<DuelPolicy, number> {
  const enemyHpRatio = enemy.hp / Math.max(1, enemy.maxHp);
  const enemyChar = enemy.charId ? state.characters[enemy.charId] : undefined;
  const pers = enemyChar?.personality;
  const weights: Record<DuelPolicy, number> = {
    aggressive:
      (enemy.martial >= player.martial ? 26 : 18) +
      Math.round(((pers?.martial ?? 50) + (pers?.hegemon ?? 50) - 100) * 0.16),
    defensive:
      (enemyHpRatio < 0.45 ? 30 : 18) +
      Math.round(((pers?.cautious ?? 50) - 50) * 0.28),
    focus:
      (san9.enemySpirit < 55 ? 23 : 14) +
      Math.round(((pers?.kingly ?? 50) - 50) * 0.14),
    feint:
      (enemy.intellect >= 72 ? 26 : 18) +
      Math.round(((pers?.vengeful ?? 50) - 50) * 0.14),
  };
  if (san9.lastBout) {
    const adaptBonus = enemy.intellect >= 75 ? 16 : 11;
    if (san9.lastBout.playerPolicy === "aggressive") weights.defensive += adaptBonus;
    if (san9.lastBout.playerPolicy === "defensive") weights.focus += adaptBonus;
    if (san9.lastBout.playerPolicy === "focus") weights.feint += adaptBonus;
    if (san9.lastBout.playerPolicy === "feint") {
      // Break the low-spirit focus->feint interrupt trap immediately
      weights.aggressive += adaptBonus + 6;
      weights.focus -= 14;
    }

    // Punish repeated feint spam so AI never loops into focus interrupts
    const hist = san9.boutHistory;
    if (
      hist.length >= 2 &&
      hist[hist.length - 1]!.playerPolicy === "feint" &&
      hist[hist.length - 2]!.playerPolicy === "feint"
    ) {
      weights.aggressive += 20;
      weights.focus -= 16;
    }

    // Grandmaster counter-reading: detect "defensive -> feint" bait or consecutive player counter-wins
    if ((enemy.intellect >= 75 || enemy.combatArt >= 4) && hist.length >= 2) {
      const sawDefFeintBait = hist.some(
        (b, idx) =>
          idx > 0 &&
          hist[idx - 1]!.playerPolicy === "defensive" &&
          b.playerPolicy === "feint"
      );
      if (san9.lastBout.playerPolicy === "defensive" && sawDefFeintBait) {
        weights.focus -= 12;
        weights.aggressive += 18;
      } else if (
        hist[hist.length - 1]!.advantage === "player" &&
        hist[hist.length - 2]!.advantage === "player"
      ) {
        // Reinforce direct counter on the RPS wheel against a predictable reader
        if (san9.lastBout.playerPolicy === "feint") weights.aggressive += 14;
        if (san9.lastBout.playerPolicy === "focus") weights.feint += 14;
        if (san9.lastBout.playerPolicy === "aggressive") weights.defensive += 14;
        if (san9.lastBout.playerPolicy === "defensive") weights.focus += 14;
      }
    }
  }
  return {
    aggressive: Math.max(6, weights.aggressive),
    defensive: Math.max(6, weights.defensive),
    focus: Math.max(6, weights.focus),
    feint: Math.max(6, weights.feint),
  };
}

export interface DuelEnemyTell {
  topPolicies: DuelPolicy[];
  unlikelyPolicy: DuelPolicy | null;
  hintText: string;
}

/**
 * Pure deterministic telegraph reading enemy personality, spirit, HP, and player martial/intellect insight.
 * Turns SAN9 duels from blind RPS RNG into readable mind-games.
 */
export function getSan9EnemyTell(state: WorldState): DuelEnemyTell | null {
  const duel = getActiveDuel(state);
  if (!duel || duel.outcome !== "ongoing") return null;
  const san9 = ensureSan9State(duel);
  const player = duel.units.find((u) => u.isPlayer && u.alive);
  const enemy = duel.units.find(
    (u) => u.id === san9.activeEnemyUnitId && u.team === "enemy" && u.alive
  );
  if (!player || !enemy) return null;

  const weights = computeAiSan9PolicyWeights(state, enemy, player, san9);
  const sorted = (["aggressive", "defensive", "focus", "feint"] as DuelPolicy[]).sort(
    (a, b) => weights[b] - weights[a]
  );
  const highInsight = player.combatArt >= 3 || player.intellect >= 75;
  const enemyDeceptive = enemy.stealthArt >= 4 || enemy.intellect - player.intellect >= 15;
  const topPolicies = highInsight ? sorted.slice(0, 2) : [sorted[0]!];
  const unlikelyPolicy = highInsight && !enemyDeceptive ? sorted[3]! : null;
  const hintText = highInsight
    ? enemyDeceptive
      ? t("combat:duelSim.san9.tellDeceptive", {
          primary: t(`combat:duelView.policies.${sorted[0]!}.short`),
          secondary: t(`combat:duelView.policies.${sorted[1]!}.short`),
        })
      : t("combat:duelSim.san9.tellDetailed", {
          primary: t(`combat:duelView.policies.${sorted[0]!}.short`),
          secondary: t(`combat:duelView.policies.${sorted[1]!}.short`),
          unlikely: t(`combat:duelView.policies.${sorted[3]!}.short`),
        })
    : t("combat:duelSim.san9.tellBasic", {
        primary: t(`combat:duelView.policies.${sorted[0]!}.short`),
      });

  return { topPolicies, unlikelyPolicy, hintText };
}

function chooseAiSan9Policy(
  state: WorldState,
  enemy: DuelUnit,
  player: DuelUnit,
  san9: DuelSan9State,
  rng: DeterministicRNG
): DuelPolicy {
  const weights = computeAiSan9PolicyWeights(state, enemy, player, san9);
  const total = weights.aggressive + weights.defensive + weights.focus + weights.feint;
  let roll = rng.next() * total;
  const order: DuelPolicy[] = ["aggressive", "defensive", "focus", "feint"];
  for (const p of order) {
    roll -= weights[p];
    if (roll <= 0) return p;
  }
  return "aggressive";
}

function selectSituationalFinisher(
  state: WorldState,
  duel: DuelState,
  san9: DuelSan9State,
  actor: DuelUnit,
  target: DuelUnit,
  actorSpirit: number,
  targetSpirit: number,
  policy: DuelPolicy,
  wasFocusCharged: boolean,
  cooldowns: Record<string, number>,
  rng: DeterministicRNG,
  isPlayerActor: boolean
): MartialCardDef | null {
  const fCfg = getBalanceConfig(state).duel.finisher;
  const allReadyOffCd = collectUnitUniqueCardDefs(state, actor).filter(
    (c) => (cooldowns[c.id] ?? 0) <= 0
  );
  const available = allReadyOffCd.filter(
    (c) => actorSpirit >= computeFinisherSpiritCost(c, state)
  );
  if (available.length === 0) return null;

  const actorHpRatio = actor.hp / Math.max(1, actor.maxHp);
  const targetHpRatio = target.hp / Math.max(1, target.maxHp);
  const actorMomentum = isPlayerActor ? san9.momentum : -san9.momentum;
  const targetHasBati = target.passives.includes("bati");

  // When a fighter owns uncooled heavy signature cards (cost >= 68) and is healthy,
  // occasionally bank spirit for 1 bout instead of burning low-cost cards every turn
  const hasAffordableHeavy = available.some((c) => computeFinisherSpiritCost(c, state) >= 68);
  const hasPendingHeavy = allReadyOffCd.some((c) => computeFinisherSpiritCost(c, state) >= 68);
  if (
    !hasAffordableHeavy &&
    hasPendingHeavy &&
    actorSpirit >= 36 &&
    actorSpirit < 68 &&
    actorHpRatio > 0.35 &&
    targetHpRatio > 0.35 &&
    rng.next() < 0.42
  ) {
    return null;
  }

  let bestCard: MartialCardDef | null = null;
  let bestScore = -Infinity;

  for (const card of available) {
    const cost = computeFinisherSpiritCost(card, state);
    const isHeal = isHealCardDef(card);
    const eff = (card.effect ?? "").toLowerCase();
    const resonant = isPolicyCardResonant(policy, card, wasFocusCharged);
    let score = 0;

    if (isHeal) {
      if (actorHpRatio >= 0.78) {
        score = -25;
      } else {
        const healAmt = Math.max(
          24,
          getCardHealAmount(card) + Math.round(actor.combatArt * fCfg.healCombatArtScale) + fCfg.healBaseBonus
        );
        const urgency = actorHpRatio < 0.45 ? 1.55 : actorHpRatio < 0.62 ? 1.15 : 0.72;
        score = healAmt * urgency + (actor.bleedTurns > 0 || (actor.poisonTurns ?? 0) > 0 ? 18 : 0);
        if (resonant) score += 10;
      }
    } else {
      const finBase = computeFinisherBasePower(actor, card);
      const pierceGuard = eff.includes("pierce_guard");
      const dashMult =
        eff.includes("dash") && (policy === "aggressive" || policy === "feint") ? 1.1 : 1.0;
      const resMult = resonant ? getBalanceConfig(state).duel.resonanceMult : 1.0;
      const estDmg = computeSan9StrikeDamage(
        state,
        actor,
        target,
        resMult * dashMult,
        false,
        "even",
        {
          baseOverride: finBase,
          pierceGuard,
          focusCharged: wasFocusCharged,
        }
      );

      // Base value blends raw impact, spirit efficiency, and heavy signature commitment
      score = estDmg * 0.72 + (estDmg / Math.max(30, cost)) * 14 + (card.tier ?? 1) * 7;
      if ((card.apCost ?? 1) >= 2 && cost >= 68) {
        score += 22;
      } else if (cost >= 60) {
        score += 10;
      }
      if (estDmg >= target.hp) {
        score += 55 + Math.max(0, 80 - cost) * 0.25;
      }
      if (resonant) score += 12;

      // Situational tactical niches for all 21 cards
      if (eff.includes("poison")) {
        if ((target.poisonTurns ?? 0) <= 0 && targetHpRatio >= 0.4 && san9.bout <= 6) {
          score += 32;
        }
      }
      if (eff.includes("bleed")) {
        if (target.bleedTurns <= 0 && targetHpRatio >= 0.35 && san9.bout <= 7) {
          score += (card.apCost ?? 1) >= 2 ? 34 : 20;
        }
      }
      if (eff.includes("stun")) {
        if (!targetHasBati && target.stunnedTurns <= 0) {
          score += targetSpirit >= 35 ? 54 : 42;
        }
      }
      if (pierceGuard || eff.includes("dash") || eff === "flip_prop") {
        if (target.guard >= 6) {
          score += 20;
        } else if (eff === "flip_prop" && actor.guard < 8) {
          score += 14;
        }
      }
      if (eff.includes("guard") || eff === "retreat" || eff.includes("counter_guard")) {
        if (actorHpRatio < 0.78 || actor.guard < 6) {
          score += 18;
        }
        if (getCardHealAmount(card) > 0 && actorHpRatio < 0.8) {
          score += 18;
        }
      }
      if (eff === "gain_qi_2") {
        score += actorSpirit < 60 ? 22 : 10;
      }
      if ((card.knockback ?? 0) > 0 || eff === "knockback") {
        if (!targetHasBati && actorMomentum < 20) {
          score += 14;
        }
      }
      if (eff === "ranged") {
        if (actorSpirit < 56 || targetHpRatio < 0.4) {
          score += 16;
        }
      }
      if (eff.includes("crit") && (wasFocusCharged || actorMomentum >= 30)) {
        score += 14;
      }
      if (eff.includes("backstab") && (duel.mode === "night_raid" || policy === "feint")) {
        score += 14;
      }
    }

    // Small deterministic tactical variance so equal-role cards share rotation cleanly
    score += (rng.next() - 0.5) * 16;

    if (score > bestScore || (score === bestScore && bestCard && card.id.localeCompare(bestCard.id) < 0)) {
      bestScore = score;
      bestCard = card;
    }
  }

  return bestScore > 0 ? bestCard : null;
}

function applyOnHitPassivesAndCardEffects(
  state: WorldState,
  duel: DuelState,
  san9: DuelSan9State,
  attacker: DuelUnit,
  defender: DuelUnit,
  isPlayerAttacker: boolean,
  cardDef: MartialCardDef | null,
  policy: DuelPolicy,
  hasAdvantage: boolean
): { nextStunned: boolean; attackerHeal: number } {
  const pCfg = getBalanceConfig(state).duel.passives;
  const maxAttackerSpirit = isPlayerAttacker
    ? san9.maxPlayerSpirit ?? 100
    : san9.maxEnemySpirit ?? 100;
  const maxDefenderSpirit = isPlayerAttacker
    ? san9.maxEnemySpirit ?? 100
    : san9.maxPlayerSpirit ?? 100;

  const adjustAttackerSpirit = (delta: number) => {
    if (isPlayerAttacker) {
      san9.playerSpirit = clamp(san9.playerSpirit + delta, 0, maxAttackerSpirit);
    } else {
      san9.enemySpirit = clamp(san9.enemySpirit + delta, 0, maxAttackerSpirit);
    }
  };
  const adjustDefenderSpirit = (delta: number) => {
    if (isPlayerAttacker) {
      san9.enemySpirit = clamp(san9.enemySpirit + delta, 0, maxDefenderSpirit);
    } else {
      san9.playerSpirit = clamp(san9.playerSpirit + delta, 0, maxDefenderSpirit);
    }
  };

  const isFinisher = cardDef !== null;
  let attackerHeal = 0;
  if (attacker.passives.includes("qi_leech")) {
    adjustDefenderSpirit(
      isFinisher
        ? -Math.round(pCfg.qi_leech.drainFin * 0.85)
        : -Math.round(pCfg.qi_leech.drainHit * 0.85)
    );
    adjustAttackerSpirit(
      isFinisher
        ? Math.round(pCfg.qi_leech.gainFin * 0.85)
        : Math.round(pCfg.qi_leech.gainHit * 0.85)
    );
    const rawLeechHeal = isFinisher ? pCfg.qi_leech.healFin : pCfg.qi_leech.healHit;
    attackerHeal += Math.round(rawLeechHeal * 0.45);
  }
  if (attacker.passives.includes("frost_slow")) {
    adjustDefenderSpirit(isFinisher ? -pCfg.frost_slow.drainFin : -pCfg.frost_slow.drainHit);
    defender.frostSlowTurns = Math.max(defender.frostSlowTurns, 1);
  }
  if (hasAdvantage && attacker.passives.includes("stance_master")) {
    adjustAttackerSpirit(pCfg.stance_master.advSpirit);
  }
  if (
    attacker.passives.includes("berserk_low_hp") &&
    attacker.hp / Math.max(1, attacker.maxHp) < pCfg.berserk_low_hp.lowHpRatio
  ) {
    adjustAttackerSpirit(pCfg.berserk_low_hp.lowHitSpirit);
  }

  let nextStunned = false;
  if (cardDef) {
    const eff = (cardDef.effect ?? "").toLowerCase();
    const guardGain = getCardGuardAmount(cardDef);
    if (guardGain > 0) {
      attacker.guard += guardGain;
    }
    const inlineHeal = !isHealCardDef(cardDef) ? getCardHealAmount(cardDef) : 0;
    if (inlineHeal > 0) {
      attackerHeal += inlineHeal + attacker.combatArt * 2;
    }
    if (eff === "gain_qi_2") {
      adjustAttackerSpirit(14);
    }
    const kbSteps = Math.max(cardDef.knockback ?? 0, eff === "knockback" ? 1 : 0);
    if (kbSteps > 0 && !defender.passives.includes("bati")) {
      const push = kbSteps * 12;
      san9.momentum = clamp(
        san9.momentum + (isPlayerAttacker ? push : -push),
        -100,
        100
      );
    }
    if (eff === "retreat") {
      attacker.guard += 12;
    }
    if (eff === "flip_prop") {
      attacker.guard += 8;
      defender.guard = Math.max(0, defender.guard - 10);
    }
    if (eff.includes("bleed")) {
      defender.bleedTurns = Math.max(defender.bleedTurns, 2);
    }
    if (eff.includes("poison")) {
      defender.poisonTurns = Math.max(defender.poisonTurns ?? 0, 2);
    }
    if (eff.includes("stun") && !defender.passives.includes("bati")) {
      nextStunned = true;
    }

    // Night raid alert mechanic: heavy loud finishers attract extra patrol wave once (ranged/backstab stay silent!)
    if (
      isPlayerAttacker &&
      duel.mode === "night_raid" &&
      (cardDef.apCost ?? 1) >= 2 &&
      !eff.includes("backstab") &&
      !eff.includes("ranged")
    ) {
      duel.alertLevel = clamp(duel.alertLevel + 50, 0, duel.alertThreshold * 2);
    }
  } else if (policy === "defensive" && attacker.passives.includes("counter_guard")) {
    attacker.guard = Math.max(attacker.guard, pCfg.counter_guard.defGuard);
  }

  return { nextStunned, attackerHeal };
}

export function resolveDuelBout(
  state: WorldState,
  options: { policy?: DuelPolicy; finisherCardId?: string | null } = {},
  rng?: DeterministicRNG
): DuelBoutResult | null {
  const duel = getActiveDuel(state);
  if (!duel || duel.outcome !== "ongoing") return null;

  const dCfg = getBalanceConfig(state).duel;
  const pCfg = dCfg.passives;
  const fCfg = dCfg.finisher;
  const sgCfg = dCfg.spiritGain;

  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  const san9 = ensureSan9State(duel, state);
  const player = duel.units.find((u) => u.isPlayer && u.alive);
  const enemy = duel.units.find(
    (u) => u.id === san9.activeEnemyUnitId && u.team === "enemy" && u.alive
  );
  if (!player || !enemy) {
    duel.outcome = player ? "win" : "lose";
    state.rngState = activeRng.getState();
    return null;
  }

  const maxPSpirit = san9.maxPlayerSpirit ?? 100;
  const maxESpirit = san9.maxEnemySpirit ?? 100;

  const playerPolicy = options.policy ?? san9.playerPolicy;
  san9.playerPolicy = playerPolicy;
  san9.consecutiveDefensiveBouts =
    playerPolicy === "defensive" ? (san9.consecutiveDefensiveBouts ?? 0) + 1 : 0;
  const enemyPolicy = chooseAiSan9Policy(state, enemy, player, san9, activeRng);
  san9.enemyPolicy = enemyPolicy;

  san9.bout += 1;
  duel.turn = san9.bout;

  const playerWasFrostSlowed = player.frostSlowTurns > 0;
  const enemyWasFrostSlowed = enemy.frostSlowTurns > 0;

  // Start-of-bout Inner Art HP regen, guard refresh, bleed & poison ticks
  for (const [u, isPl] of [
    [player, true],
    [enemy, false],
  ] as const) {
    if (u.passives.includes("regen_hp") && u.hp < u.maxHp) {
      const regenAmt = Math.max(
        pCfg.regen_hp.minHeal,
        Math.round(u.maxHp * pCfg.regen_hp.maxHpRatio * 0.78)
      );
      u.hp = clamp(u.hp + regenAmt, 1, u.maxHp);
    }
    if (u.passives.includes("huti")) {
      u.guard = Math.max(u.guard, pCfg.huti.boutGuard);
    }
    if (u.passives.includes("crippled_surge")) {
      u.guard = Math.max(u.guard, pCfg.crippled_surge.boutGuard);
    }
    if (u.bleedTurns > 0 && u.hp > 1) {
      const bleedDmg = 6 + Math.round(u.maxHp * 0.03);
      u.hp = Math.max(1, u.hp - bleedDmg);
      u.bleedTurns -= 1;
    }
    if ((u.poisonTurns ?? 0) > 0) {
      u.poisonTurns = (u.poisonTurns ?? 0) - 1;
      if (u.hp > 1) {
        u.hp = Math.max(1, u.hp - 8);
      }
      if (isPl) {
        san9.playerSpirit = clamp(san9.playerSpirit - 6, 0, maxPSpirit);
      } else {
        san9.enemySpirit = clamp(san9.enemySpirit - 6, 0, maxESpirit);
      }
    }
  }

  const matchup = evaluatePolicyMatchup(playerPolicy, enemyPolicy);
  // Tier-3 Inner Art "bati" (霸体) resists feint interrupt Spirit drain
  if (player.passives.includes("bati") && matchup.enemyInterrupt) {
    matchup.enemyInterrupt = false;
  }
  if (enemy.passives.includes("bati") && matchup.playerInterrupt) {
    matchup.playerInterrupt = false;
  }

  const playerWasFocusCharged = Boolean(san9.playerFocusCharge) && !matchup.enemyInterrupt;
  const enemyWasFocusCharged = Boolean(san9.enemyFocusCharge) && !matchup.playerInterrupt;
  san9.playerFocusCharge = false;
  san9.enemyFocusCharge = false;

  const exchanges: DuelBoutExchange[] = [];
  let stepIdx = 0;
  let totalPlayerDmg = 0;
  let totalEnemyDmg = 0;

  // Check queued / explicit player finisher (blocked if stunned or interrupted unless bati)
  const requestedFinisher =
    options.finisherCardId !== undefined ? options.finisherCardId : san9.queuedFinisherCardId;
  san9.queuedFinisherCardId = null;

  let playerFinisherDef: MartialCardDef | null = null;
  if (requestedFinisher && player.stunnedTurns <= 0 && !matchup.enemyInterrupt) {
    const finOpt = getSan9FinisherOptions(state).find((o) => o.cardId === requestedFinisher);
    if (finOpt && finOpt.ready) {
      playerFinisherDef = state.martialCards[finOpt.cardId] ?? null;
      if (playerFinisherDef) {
        san9.playerSpirit = clamp(san9.playerSpirit - finOpt.spiritCost, 0, maxPSpirit);
      }
    }
  }

  // Decide if AI unleashes a finisher via situational utility (no artificial >=60 spirit lockout!)
  let enemyFinisherDef: MartialCardDef | null = null;
  const enemyCds = san9.enemyCardCooldowns ?? {};
  const minFinCost = Math.min(fCfg.healSpiritCost, fCfg.baseSpiritCost + fCfg.apCostSpiritWeight);
  if (
    san9.enemySpirit >= minFinCost &&
    enemy.stunnedTurns <= 0 &&
    !matchup.playerInterrupt &&
    activeRng.next() < 0.68
  ) {
    const chosenCard = selectSituationalFinisher(
      state,
      duel,
      san9,
      enemy,
      player,
      san9.enemySpirit,
      san9.playerSpirit,
      enemyPolicy,
      enemyWasFocusCharged,
      enemyCds,
      activeRng,
      false
    );
    if (chosenCard) {
      const cost = computeFinisherSpiritCost(chosenCard, state);
      enemyFinisherDef = chosenCard;
      san9.enemySpirit = clamp(san9.enemySpirit - cost, 0, maxESpirit);
    }
  }

  // Spirit gain from policies + Inner Art qiRegen bonus (reduced if frost-slowed)
  const playerQiRegenBonus = Math.max(
    0,
    Math.max(0, player.qiRegen - 1) * sgCfg.qiRegenScale -
      (playerWasFrostSlowed ? pCfg.frost_slow.regenPenalty : 0)
  );
  const enemyQiRegenBonus = Math.max(
    0,
    Math.max(0, enemy.qiRegen - 1) * sgCfg.qiRegenScale -
      (enemyWasFrostSlowed ? pCfg.frost_slow.regenPenalty : 0)
  );

  const playerPolicySpirit =
    playerPolicy === "focus"
      ? matchup.enemyInterrupt
        ? sgCfg.focusInterrupted
        : enemyPolicy === "defensive"
        ? sgCfg.focusVsDefensive
        : sgCfg.focusNormal
      : playerPolicy === "defensive"
      ? sgCfg.defensive
      : sgCfg.defaultPolicy;
  const enemyPolicySpirit =
    enemyPolicy === "focus"
      ? matchup.playerInterrupt
        ? sgCfg.focusInterrupted
        : playerPolicy === "defensive"
        ? sgCfg.focusVsDefensive
        : sgCfg.focusNormal
      : enemyPolicy === "defensive"
      ? sgCfg.defensive
      : sgCfg.defaultPolicy;

  if (playerPolicy === "focus" && !matchup.enemyInterrupt) {
    san9.playerFocusCharge = true;
  }
  if (enemyPolicy === "focus" && !matchup.playerInterrupt) {
    san9.enemyFocusCharge = true;
  }

  // Real Momentum Combat Scaling (no longer purely cosmetic)
  const playerMomCrit = san9.momentum >= 70 ? 0.12 : san9.momentum >= 35 ? 0.06 : 0;
  const enemyMomCrit = san9.momentum <= -70 ? 0.12 : san9.momentum <= -35 ? 0.06 : 0;
  const playerMomDmg = san9.momentum >= 70 ? 1.08 : 1.0;
  const enemyMomDmg = san9.momentum <= -70 ? 1.08 : 1.0;
  const playerMomSpirit = san9.momentum >= 70 ? 6 : san9.momentum >= 35 ? 3 : 0;
  const enemyMomSpirit = san9.momentum <= -70 ? 6 : san9.momentum <= -35 ? 3 : 0;

  if (matchup.playerInterrupt) {
    san9.enemySpirit = clamp(san9.enemySpirit - sgCfg.interruptDrain, 0, maxESpirit);
  }
  if (matchup.enemyInterrupt) {
    san9.playerSpirit = clamp(san9.playerSpirit - sgCfg.interruptDrain, 0, maxPSpirit);
  }

  let enemyStunnedNext = false;
  let playerStunnedNext = false;

  // Track raw pre-clamp HP during simultaneous clash to eliminate first-mover bias
  let rawPlayerHp = player.hp;
  let rawEnemyHp = enemy.hp;

  // Night raid bout 1 stealth ambush multiplier
  const nightRaidAmbushMult =
    duel.mode === "night_raid" && san9.bout === 1 ? 1 + player.stealthArt * 0.05 : 1;
  const playerIntellectFeintMult =
    playerPolicy === "feint" ? 1 + Math.max(0, player.intellect - 55) * 0.002 : 1;
  const enemyIntellectFeintMult =
    enemyPolicy === "feint" ? 1 + Math.max(0, enemy.intellect - 55) * 0.002 : 1;

  let playerUsedPierceGuard = false;
  let enemyUsedPierceGuard = false;
  let playerUsedRangedFinisher = false;
  let playerResonanceRefund = 0;
  let enemyResonanceRefund = 0;

  const playerMatchupAdv: "self" | "opp" | "even" =
    matchup.advantage === "player" ? "self" : matchup.advantage === "enemy" ? "opp" : "even";
  const enemyMatchupAdv: "self" | "opp" | "even" =
    matchup.advantage === "enemy" ? "self" : matchup.advantage === "player" ? "opp" : "even";

  // Exchange 1: Player Action
  if (playerFinisherDef) {
    const isHeal = isHealCardDef(playerFinisherDef);
    const hasResonance = isPolicyCardResonant(
      playerPolicy,
      playerFinisherDef,
      playerWasFocusCharged
    );
    if (hasResonance) {
      playerResonanceRefund = sgCfg.resonanceRefund;
    }
    if (isHeal) {
      const healAmt = Math.max(
        24,
        getCardHealAmount(playerFinisherDef) +
          Math.round(player.combatArt * fCfg.healCombatArtScale) +
          fCfg.healBaseBonus
      );
      rawPlayerHp = Math.min(player.maxHp, rawPlayerHp + healAmt);
      player.hp = clamp(rawPlayerHp, 1, player.maxHp);
      player.guard += 14;
      player.bleedTurns = 0;
      player.poisonTurns = 0;
      san9.momentum = clamp(san9.momentum + 14, -100, 100);
      exchanges.push({
        step: stepIdx++,
        actor: "player",
        kind: "heal",
        skillName: playerFinisherDef.name,
        damage: 0,
        heal: healAmt,
        playerHpAfter: player.hp,
        enemyHpAfter: Math.max(0, rawEnemyHp),
        playerSpiritAfter: san9.playerSpirit,
        enemySpiritAfter: san9.enemySpirit,
        callout: t("combat:duelSim.san9.finisherHeal", {
          actor: player.name,
          skill: playerFinisherDef.name,
          heal: healAmt,
        }),
      });
    } else {
      const eff = (playerFinisherDef.effect ?? "").toLowerCase();
      const pierceGuard = eff.includes("pierce_guard");
      playerUsedPierceGuard = pierceGuard;
      playerUsedRangedFinisher = eff.includes("ranged");
      if (eff.includes("dash") && enemy.guard > 0) {
        enemy.guard = Math.floor(enemy.guard * 0.5);
      }
      const dashBonus =
        eff.includes("dash") && (playerPolicy === "aggressive" || playerPolicy === "feint")
          ? 1.1
          : 1;
      const backstabBonus =
        eff.includes("backstab") && (duel.mode === "night_raid" || playerPolicy === "feint")
          ? 1.18
          : 1;
      const resonanceMult = hasResonance ? dCfg.resonanceMult : 1;
      const finBase = Math.round(
        computeFinisherBasePower(player, playerFinisherDef) * backstabBonus
      );
      const critRate = clamp(
        (eff.includes("crit") ? 0.5 : 0.2) +
          (playerWasFocusCharged ? dCfg.focusChargeCritBonus : 0),
        0.05,
        0.75
      );
      const isCrit = activeRng.next() < critRate;
      const effAtkMult = computeFinisherPolicyMultiplier(
        playerPolicy,
        matchup.playerAtkMult,
        playerFinisherDef,
        pierceGuard
      );
      const rawDmg = computeSan9StrikeDamage(
        state,
        player,
        enemy,
        effAtkMult * resonanceMult * dashBonus * nightRaidAmbushMult * playerMomDmg,
        isCrit,
        playerMatchupAdv,
        {
          baseOverride: finBase,
          pierceGuard,
          focusCharged: playerWasFocusCharged,
          critMultOverride: eff.includes("crit") ? 1.55 : 1.45,
        }
      );
      const dmg = absorbWithUnitGuard(enemy, rawDmg, pierceGuard, playerWasFocusCharged);
      rawEnemyHp -= dmg;
      enemy.hp = Math.max(0, rawEnemyHp);
      totalPlayerDmg += dmg;
      san9.momentum = clamp(san9.momentum + 26, -100, 100);

      const hitFx = applyOnHitPassivesAndCardEffects(
        state,
        duel,
        san9,
        player,
        enemy,
        true,
        playerFinisherDef,
        playerPolicy,
        matchup.advantage === "player"
      );
      if (hitFx.attackerHeal > 0 && rawPlayerHp > 0) {
        rawPlayerHp = Math.min(player.maxHp, rawPlayerHp + hitFx.attackerHeal);
        player.hp = Math.max(1, rawPlayerHp);
      }
      if (hitFx.nextStunned) enemyStunnedNext = true;

      exchanges.push({
        step: stepIdx++,
        actor: "player",
        kind: "finisher",
        skillName: playerFinisherDef.name,
        damage: dmg,
        crit: isCrit,
        playerHpAfter: Math.max(0, rawPlayerHp),
        enemyHpAfter: enemy.hp,
        playerSpiritAfter: san9.playerSpirit,
        enemySpiritAfter: san9.enemySpirit,
        callout: hasResonance
          ? t("combat:duelSim.san9.finisherResonanceHit", {
              actor: player.name,
              target: enemy.name,
              skill: playerFinisherDef.name,
              damage: dmg,
              refund: playerResonanceRefund,
            })
          : t("combat:duelSim.san9.finisherHit", {
              actor: player.name,
              target: enemy.name,
              skill: playerFinisherDef.name,
              damage: dmg,
            }),
      });
    }
  } else {
    const critChance = clamp(
      0.1 +
        playerMomCrit +
        (playerWasFocusCharged ? dCfg.focusChargeCritBonus : 0) +
        (player.martial - enemy.martial) * 0.002 +
        (playerPolicy === "aggressive" ? 0.08 : 0) +
        (playerPolicy === "feint" ? (player.intellect - 55) * 0.0015 : 0),
      0.05,
      0.48
    );
    const isCrit = activeRng.next() < critChance;
    const jitter = 0.93 + activeRng.next() * 0.14;
    const rawDmg = computeSan9StrikeDamage(
      state,
      player,
      enemy,
      matchup.playerAtkMult * nightRaidAmbushMult * playerIntellectFeintMult * playerMomDmg * jitter,
      isCrit,
      playerMatchupAdv,
      { focusCharged: playerWasFocusCharged }
    );
    const dmg = absorbWithUnitGuard(enemy, rawDmg, false, playerWasFocusCharged);
    rawEnemyHp -= dmg;
    enemy.hp = Math.max(0, rawEnemyHp);
    totalPlayerDmg += dmg;
    san9.momentum = clamp(san9.momentum + (matchup.advantage === "player" ? 16 : 6), -100, 100);

    const strikeFx = applyOnHitPassivesAndCardEffects(
      state,
      duel,
      san9,
      player,
      enemy,
      true,
      null,
      playerPolicy,
      matchup.advantage === "player"
    );
    if (strikeFx.attackerHeal > 0 && rawPlayerHp > 0) {
      rawPlayerHp = Math.min(player.maxHp, rawPlayerHp + strikeFx.attackerHeal);
      player.hp = Math.max(1, rawPlayerHp);
    }

    const kind: DuelBoutExchange["kind"] = matchup.playerInterrupt
      ? "guard_break"
      : matchup.playerParryCounter
      ? "counter"
      : "strike";
    exchanges.push({
      step: stepIdx++,
      actor: "player",
      kind,
      damage: dmg,
      crit: isCrit,
      playerHpAfter: Math.max(0, rawPlayerHp),
      enemyHpAfter: enemy.hp,
      playerSpiritAfter: san9.playerSpirit,
      enemySpiritAfter: san9.enemySpirit,
      callout: matchup.playerInterrupt
        ? t("combat:duelSim.san9.guardBreakHit", {
            actor: player.name,
            target: enemy.name,
            damage: dmg,
          })
        : t("combat:duelSim.san9.strikeHit", {
            actor: player.name,
            target: enemy.name,
            policy: t(`combat:duelView.policies.${playerPolicy}.short`),
            damage: dmg,
          }),
    });
  }

  // Simultaneous Clash Fairness:
  // Enemy executes Exchange 2 simultaneously UNLESS cut down unilaterally by a Player Finisher, Ranged strike, or Feint Interrupt
  const cutDownUnilaterally =
    rawEnemyHp <= 0 &&
    ((playerFinisherDef !== null && enemyFinisherDef === null) ||
      playerUsedRangedFinisher ||
      matchup.playerInterrupt);

  if (!cutDownUnilaterally) {
    if (enemyFinisherDef) {
      const isHeal = isHealCardDef(enemyFinisherDef);
      const hasResonance = isPolicyCardResonant(
        enemyPolicy,
        enemyFinisherDef,
        enemyWasFocusCharged
      );
      if (hasResonance) {
        enemyResonanceRefund = sgCfg.resonanceRefund;
      }
      if (isHeal) {
        const healAmt = Math.max(
          24,
          getCardHealAmount(enemyFinisherDef) +
            Math.round(enemy.combatArt * fCfg.healCombatArtScale) +
            fCfg.healBaseBonus
        );
        rawEnemyHp = Math.min(enemy.maxHp, Math.max(1, rawEnemyHp) + healAmt);
        enemy.hp = clamp(rawEnemyHp, 1, enemy.maxHp);
        enemy.guard += 14;
        enemy.bleedTurns = 0;
        enemy.poisonTurns = 0;
        san9.momentum = clamp(san9.momentum - 14, -100, 100);
        exchanges.push({
          step: stepIdx++,
          actor: "enemy",
          kind: "heal",
          skillName: enemyFinisherDef.name,
          damage: 0,
          heal: healAmt,
          playerHpAfter: Math.max(0, rawPlayerHp),
          enemyHpAfter: enemy.hp,
          playerSpiritAfter: san9.playerSpirit,
          enemySpiritAfter: san9.enemySpirit,
          callout: t("combat:duelSim.san9.finisherHeal", {
            actor: enemy.name,
            skill: enemyFinisherDef.name,
            heal: healAmt,
          }),
        });
      } else {
        const eff = (enemyFinisherDef.effect ?? "").toLowerCase();
        const pierceGuard = eff.includes("pierce_guard");
        enemyUsedPierceGuard = pierceGuard;
        if (eff.includes("dash") && player.guard > 0) {
          player.guard = Math.floor(player.guard * 0.5);
        }
        const dashBonus =
          eff.includes("dash") && (enemyPolicy === "aggressive" || enemyPolicy === "feint")
            ? 1.1
            : 1;
        const backstabBonus = eff.includes("backstab") && enemyPolicy === "feint" ? 1.18 : 1;
        const resonanceMult = hasResonance ? dCfg.resonanceMult : 1;
        const finBase = Math.round(
          computeFinisherBasePower(enemy, enemyFinisherDef) * backstabBonus
        );
        const critRate = clamp(
          (eff.includes("crit") ? 0.5 : 0.2) +
            (enemyWasFocusCharged ? dCfg.focusChargeCritBonus : 0),
          0.05,
          0.75
        );
        const isCrit = activeRng.next() < critRate;
        const effAtkMult = computeFinisherPolicyMultiplier(
          enemyPolicy,
          matchup.enemyAtkMult,
          enemyFinisherDef,
          pierceGuard
        );
        const rawDmg = computeSan9StrikeDamage(
          state,
          enemy,
          player,
          effAtkMult * resonanceMult * dashBonus * enemyMomDmg,
          isCrit,
          enemyMatchupAdv,
          {
            baseOverride: finBase,
            pierceGuard,
            focusCharged: enemyWasFocusCharged,
            critMultOverride: eff.includes("crit") ? 1.55 : 1.45,
          }
        );
        const dmg = absorbWithUnitGuard(player, rawDmg, pierceGuard, enemyWasFocusCharged);
        rawPlayerHp -= dmg;
        player.hp = Math.max(0, rawPlayerHp);
        totalEnemyDmg += dmg;
        san9.momentum = clamp(san9.momentum - 26, -100, 100);

        const hitFx = applyOnHitPassivesAndCardEffects(
          state,
          duel,
          san9,
          enemy,
          player,
          false,
          enemyFinisherDef,
          enemyPolicy,
          matchup.advantage === "enemy"
        );
        if (hitFx.attackerHeal > 0 && rawEnemyHp > 0) {
          rawEnemyHp = Math.min(enemy.maxHp, rawEnemyHp + hitFx.attackerHeal);
          enemy.hp = Math.max(1, rawEnemyHp);
        }
        if (hitFx.nextStunned) playerStunnedNext = true;

        exchanges.push({
          step: stepIdx++,
          actor: "enemy",
          kind: "finisher",
          skillName: enemyFinisherDef.name,
          damage: dmg,
          crit: isCrit,
          playerHpAfter: player.hp,
          enemyHpAfter: Math.max(0, rawEnemyHp),
          playerSpiritAfter: san9.playerSpirit,
          enemySpiritAfter: san9.enemySpirit,
          callout: hasResonance
            ? t("combat:duelSim.san9.finisherResonanceHit", {
                actor: enemy.name,
                target: player.name,
                skill: enemyFinisherDef.name,
                damage: dmg,
                refund: enemyResonanceRefund,
              })
            : t("combat:duelSim.san9.finisherHit", {
                actor: enemy.name,
                target: player.name,
                skill: enemyFinisherDef.name,
                damage: dmg,
              }),
        });
      }
    } else {
      const critChance = clamp(
        0.1 +
          enemyMomCrit +
          (enemyWasFocusCharged ? dCfg.focusChargeCritBonus : 0) +
          (enemy.martial - player.martial) * 0.002 +
          (enemyPolicy === "aggressive" ? 0.08 : 0) +
          (enemyPolicy === "feint" ? (enemy.intellect - 55) * 0.0015 : 0),
        0.05,
        0.48
      );
      const isCrit = activeRng.next() < critChance;
      const jitter = 0.93 + activeRng.next() * 0.14;
      const rawDmg = computeSan9StrikeDamage(
        state,
        enemy,
        player,
        matchup.enemyAtkMult * enemyIntellectFeintMult * enemyMomDmg * jitter,
        isCrit,
        enemyMatchupAdv,
        { focusCharged: enemyWasFocusCharged }
      );
      const dmg = absorbWithUnitGuard(player, rawDmg, false, enemyWasFocusCharged);
      rawPlayerHp -= dmg;
      player.hp = Math.max(0, rawPlayerHp);
      totalEnemyDmg += dmg;
      san9.momentum = clamp(san9.momentum - (matchup.advantage === "enemy" ? 16 : 6), -100, 100);

      const strikeFx = applyOnHitPassivesAndCardEffects(
        state,
        duel,
        san9,
        enemy,
        player,
        false,
        null,
        enemyPolicy,
        matchup.advantage === "enemy"
      );
      if (strikeFx.attackerHeal > 0 && rawEnemyHp > 0) {
        rawEnemyHp = Math.min(enemy.maxHp, rawEnemyHp + strikeFx.attackerHeal);
        enemy.hp = Math.max(1, rawEnemyHp);
      }

      const kind: DuelBoutExchange["kind"] = matchup.enemyInterrupt
        ? "guard_break"
        : matchup.playerParryCounter
        ? "parry"
        : "clash";
      exchanges.push({
        step: stepIdx++,
        actor: "enemy",
        kind,
        damage: dmg,
        crit: isCrit,
        playerHpAfter: player.hp,
        enemyHpAfter: Math.max(0, rawEnemyHp),
        playerSpiritAfter: san9.playerSpirit,
        enemySpiritAfter: san9.enemySpirit,
        callout: matchup.enemyInterrupt
          ? t("combat:duelSim.san9.guardBreakHit", {
              actor: enemy.name,
              target: player.name,
              damage: dmg,
            })
          : t("combat:duelSim.san9.strikeHit", {
              actor: enemy.name,
              target: player.name,
              policy: t(`combat:duelView.policies.${enemyPolicy}.short`),
              damage: dmg,
            }),
      });
    }
  }

  // Resolve simultaneous double-KO fairly by pre-clamp HP margin
  if (rawPlayerHp <= 0 && rawEnemyHp <= 0) {
    if (rawPlayerHp > rawEnemyHp) {
      player.hp = 1;
      enemy.hp = 0;
    } else if (rawEnemyHp > rawPlayerHp) {
      enemy.hp = 1;
      player.hp = 0;
    } else {
      player.hp = 1;
      enemy.hp = 1;
      duel.outcome = duel.isSparring ? (player.martial >= enemy.martial ? "win" : "lose") : "draw";
    }
  }

  // Decrement consumed stun/frost durations and apply newly inflicted stuns
  if (player.stunnedTurns > 0) player.stunnedTurns -= 1;
  if (enemy.stunnedTurns > 0) enemy.stunnedTurns -= 1;
  if (player.frostSlowTurns > 0) player.frostSlowTurns -= 1;
  if (enemy.frostSlowTurns > 0) enemy.frostSlowTurns -= 1;
  if (playerStunnedNext) player.stunnedTurns = Math.max(player.stunnedTurns, 1);
  if (enemyStunnedNext) enemy.stunnedTurns = Math.max(enemy.stunnedTurns, 1);

  // Exchange 3: Symmetric Parry Counter Riposte (suppressed if attacker pierced guard!)
  if (player.hp > 0 && enemy.hp > 0 && matchup.playerParryCounter && !enemyUsedPierceGuard) {
    const bonus = player.passives.includes("counter_guard") ? pCfg.counter_guard.riposteBonus : 0;
    const counterDmg = Math.max(
      12,
      Math.round(player.martial * 0.26 + player.combatArt * 3.5 + bonus)
    );
    enemy.hp = Math.max(0, enemy.hp - counterDmg);
    totalPlayerDmg += counterDmg;
    san9.momentum = clamp(san9.momentum + 14, -100, 100);
    exchanges.push({
      step: stepIdx++,
      actor: "player",
      kind: "counter",
      damage: counterDmg,
      playerHpAfter: player.hp,
      enemyHpAfter: enemy.hp,
      playerSpiritAfter: san9.playerSpirit,
      enemySpiritAfter: san9.enemySpirit,
      callout: t("combat:duelSim.san9.parryCounterHit", {
        actor: player.name,
        target: enemy.name,
        damage: counterDmg,
      }),
    });
  } else if (player.hp > 0 && enemy.hp > 0 && matchup.enemyParryCounter && !playerUsedPierceGuard) {
    const bonus = enemy.passives.includes("counter_guard") ? pCfg.counter_guard.riposteBonus : 0;
    const counterDmg = Math.max(
      12,
      Math.round(enemy.martial * 0.26 + enemy.combatArt * 3.5 + bonus)
    );
    player.hp = Math.max(0, player.hp - counterDmg);
    totalEnemyDmg += counterDmg;
    san9.momentum = clamp(san9.momentum - 14, -100, 100);
    exchanges.push({
      step: stepIdx++,
      actor: "enemy",
      kind: "counter",
      damage: counterDmg,
      playerHpAfter: player.hp,
      enemyHpAfter: enemy.hp,
      playerSpiritAfter: san9.playerSpirit,
      enemySpiritAfter: san9.enemySpirit,
      callout: t("combat:duelSim.san9.parryCounterHit", {
        actor: enemy.name,
        target: player.name,
        damage: counterDmg,
      }),
    });
  }

  // Escort VIP Mode Mechanic: losing a clash, letting enemy Focus break passive Guard, or turtling passively against multiple raiders splashes the VIP
  if (duel.mode === "escort_vip" && player.hp > 0 && enemy.hp > 0) {
    const vipUnit = duel.units.find((u) => u.isVip && u.alive);
    const aliveEnemyCount = duel.units.filter((u) => u.team === "enemy" && u.alive).length;
    const focusBreakGuard = playerPolicy === "defensive" && enemyPolicy === "focus";
    const multiRaiderFlank =
      aliveEnemyCount >= 2 &&
      playerPolicy === "defensive" &&
      (san9.consecutiveDefensiveBouts ?? 0) >= 2;
    if (vipUnit && multiRaiderFlank) {
      const flankSplash = Math.max(
        18,
        Math.round(enemy.martial * 0.28 + (san9.consecutiveDefensiveBouts ?? 2) * 3)
      );
      vipUnit.hp = Math.max(0, vipUnit.hp - flankSplash);
      if (vipUnit.hp <= 0) {
        vipUnit.alive = false;
        vipUnit.koReason = "hp";
      }
    } else if (
      vipUnit &&
      matchup.advantage === "enemy" &&
      (playerPolicy !== "defensive" || focusBreakGuard)
    ) {
      const vipSplash = focusBreakGuard
        ? Math.max(12, Math.round(Math.max(totalEnemyDmg, enemy.martial * 0.22) * 0.45))
        : Math.max(10, Math.round(totalEnemyDmg * 0.45));
      vipUnit.hp = Math.max(0, vipUnit.hp - vipSplash);
      if (vipUnit.hp <= 0) {
        vipUnit.alive = false;
        vipUnit.koReason = "hp";
      }
    }
  }

  // Night Raid Alert Reinforcement Wave (at most 1 extra patrol guard when alert reaches threshold)
  if (
    duel.mode === "night_raid" &&
    duel.alertLevel >= duel.alertThreshold &&
    duel.reinforcementsSpawned < 1
  ) {
    duel.reinforcementsSpawned += 1;
    const guardUnit = buildDuelUnitFromChar(state, undefined, {
      id: `duel_reinforce_${duel.reinforcementsSpawned}`,
      team: "enemy",
      isPlayer: false,
      isGuard: true,
      fallbackName: t("combat:duelSim.reinforceGuardName", { count: duel.reinforcementsSpawned }),
      x: 6,
      y: 2,
      rng: activeRng,
    });
    duel.units.push(guardUnit);
    san9.totalEnemyCount = duel.units.filter((u) => u.team === "enemy").length;
    san9.maxBouts += 3;
    duel.logs.push(
      t("combat:duelSim.reinforceLog", {
        level: duel.alertLevel,
        threshold: duel.alertThreshold,
        name: guardUnit.name,
      })
    );
  }

  // Exchange 4: Companion Assist Strike (strictly once per duel via san9.companionAssistUsed!)
  if (
    !duel.isSparring &&
    !san9.companionAssistUsed &&
    player.hp > 0 &&
    enemy.hp > 0 &&
    san9.bout >= 2
  ) {
    const explicitAllies = duel.units
      .filter((u) => u.team === "player" && !u.isPlayer && !u.isVip && u.alive && u.charId)
      .map((u) => state.characters[u.charId!])
      .filter((c): c is Character => Boolean(c && c.alive));
    const activeComps = getActiveCompanions(state);
    const mergedComps: Character[] = [];
    for (const c of [...explicitAllies, ...activeComps]) {
      if (!mergedComps.some((m) => m.id === c.id)) mergedComps.push(c);
    }

    if (mergedComps.length > 0 && activeRng.next() < 0.48) {
      const comp = mergedComps[0]!;
      const compStats = getEffectiveStats(state, comp);
      const assistDmg = clamp(Math.round(compStats.martial * 0.28 + 8), 14, 38);
      san9.companionAssistUsed = true;
      enemy.hp = Math.max(0, enemy.hp - assistDmg);
      totalPlayerDmg += assistDmg;
      san9.momentum = clamp(san9.momentum + 15, -100, 100);
      exchanges.push({
        step: stepIdx++,
        actor: "player",
        kind: "finisher",
        skillName: t("combat:duelSim.san9.companionAssistSkill", { companion: comp.name }),
        damage: assistDmg,
        playerHpAfter: player.hp,
        enemyHpAfter: enemy.hp,
        playerSpiritAfter: san9.playerSpirit,
        enemySpiritAfter: san9.enemySpirit,
        callout: t("combat:duelSim.san9.companionAssistHit", {
          companion: comp.name,
          target: enemy.name,
          damage: assistDmg,
        }),
      });
    }
  }

  // Tick existing per-card finisher cooldowns and apply 2-bout cooldown to finishers used this bout
  san9.cardCooldowns = san9.cardCooldowns ?? {};
  san9.enemyCardCooldowns = san9.enemyCardCooldowns ?? {};
  for (const k of Object.keys(san9.cardCooldowns)) {
    const nextCd = (san9.cardCooldowns[k] ?? 0) - 1;
    if (nextCd <= 0) delete san9.cardCooldowns[k];
    else san9.cardCooldowns[k] = nextCd;
  }
  for (const k of Object.keys(san9.enemyCardCooldowns)) {
    const nextCd = (san9.enemyCardCooldowns[k] ?? 0) - 1;
    if (nextCd <= 0) delete san9.enemyCardCooldowns[k];
    else san9.enemyCardCooldowns[k] = nextCd;
  }
  if (playerFinisherDef) {
    san9.cardCooldowns[playerFinisherDef.id] = computeFinisherCooldown(playerFinisherDef, state);
  }
  if (enemyFinisherDef) {
    san9.enemyCardCooldowns[enemyFinisherDef.id] = computeFinisherCooldown(enemyFinisherDef, state);
  }

  // Apply end-of-bout Spirit gain (+ resonance refund & momentum bonus) and sync unit.qi & shields for HUD/save parity
  san9.playerSpirit = clamp(
    san9.playerSpirit + playerPolicySpirit + playerQiRegenBonus + playerMomSpirit + playerResonanceRefund,
    0,
    maxPSpirit
  );
  san9.enemySpirit = clamp(
    san9.enemySpirit + enemyPolicySpirit + enemyQiRegenBonus + enemyMomSpirit + enemyResonanceRefund,
    0,
    maxESpirit
  );
  san9.playerShield = player.guard;
  san9.enemyShield = enemy.guard;
  player.qi = Math.round((san9.playerSpirit / Math.max(1, maxPSpirit)) * player.maxQi);
  enemy.qi = Math.round((san9.enemySpirit / Math.max(1, maxESpirit)) * enemy.maxQi);

  // Sync KO, VIP status & gauntlet wave progression
  let enemyDefeatedName: string | undefined;
  let nextEnemyName: string | undefined;
  const vipDead =
    duel.mode === "escort_vip" && !duel.units.some((u) => u.isVip && u.alive);

  if (vipDead) {
    duel.outcome = "lose";
  } else if (enemy.hp <= 0) {
    enemy.alive = false;
    enemy.koReason = "hp";
    enemyDefeatedName = enemy.name;
    san9.defeatedEnemyCount = duel.units.filter((u) => u.team === "enemy" && !u.alive).length;
    exchanges.push({
      step: stepIdx++,
      actor: "player",
      kind: "ko",
      damage: 0,
      playerHpAfter: player.hp,
      enemyHpAfter: 0,
      playerSpiritAfter: san9.playerSpirit,
      enemySpiritAfter: 0,
      callout: t("combat:duelSim.san9.enemyDown", {
        actor: player.name,
        target: enemy.name,
      }),
    });
    const hasExplicitTargets =
      duel.mode === "night_raid" &&
      duel.units.some((u) => u.team === "enemy" && u.isTarget);
    const allTargetsEliminated =
      hasExplicitTargets &&
      !duel.units.some((u) => u.team === "enemy" && u.isTarget && u.alive);
    const nextAlive = allTargetsEliminated
      ? undefined
      : duel.units.find((u) => u.team === "enemy" && u.alive);
    if (nextAlive) {
      san9.activeEnemyUnitId = nextAlive.id;
      san9.maxEnemySpirit = computeUnitMaxSpirit(nextAlive);
      san9.enemySpirit = dCfg.initialSpiritSymmetric;
      san9.enemyFocusCharge = false;
      san9.enemyShield = nextAlive.guard;
      nextEnemyName = nextAlive.name;
      duel.logs.push(
        t("combat:duelSim.san9.nextChallenger", {
          defeated: enemy.name,
          next: nextAlive.name,
        })
      );
    } else {
      duel.outcome = "win";
      const maxEnemyMartial = Math.max(
        0,
        ...duel.units.filter((u) => u.team === "enemy").map((u) => u.martial)
      );
      recordCouncilMissionProgress(state, state.playerCharId, "duel", duel.locationId, {
        won: true,
        isSparring: Boolean(duel.isSparring),
        locationId: duel.locationId,
        enemyMartial: maxEnemyMartial,
      });
    }
  } else if (player.hp <= 0) {
    player.alive = false;
    player.koReason = "hp";
    duel.outcome = "lose";
    exchanges.push({
      step: stepIdx++,
      actor: "enemy",
      kind: "ko",
      damage: 0,
      playerHpAfter: 0,
      enemyHpAfter: enemy.hp,
      playerSpiritAfter: 0,
      enemySpiritAfter: san9.enemySpirit,
      callout: t("combat:duelSim.san9.playerDown", {
        actor: enemy.name,
        target: player.name,
      }),
    });
  } else if (duel.outcome === "ongoing" && san9.bout >= san9.maxBouts) {
    if (duel.mode === "escort_vip") {
      // Holding off attackers for all 8 bouts with VIP alive achieves escort breakout!
      duel.outcome = "win";
      const maxEnemyMartial = Math.max(
        0,
        ...duel.units.filter((u) => u.team === "enemy").map((u) => u.martial)
      );
      recordCouncilMissionProgress(state, state.playerCharId, "duel", duel.locationId, {
        won: true,
        isSparring: Boolean(duel.isSparring),
        locationId: duel.locationId,
        enemyMartial: maxEnemyMartial,
      });
    } else {
      // Compare total team remaining HP% across all combatants (fair in 1vN gauntlets)
      const playerTeam = duel.units.filter((u) => u.team === "player" && !u.isVip);
      const enemyTeam = duel.units.filter((u) => u.team === "enemy");
      const pHpSum = playerTeam.reduce((s, u) => s + (u.alive ? u.hp : 0), 0);
      const pMaxSum = Math.max(1, playerTeam.reduce((s, u) => s + u.maxHp, 0));
      const eHpSum = enemyTeam.reduce((s, u) => s + (u.alive ? u.hp : 0), 0);
      const eMaxSum = Math.max(1, enemyTeam.reduce((s, u) => s + u.maxHp, 0));
      const pRatio = pHpSum / pMaxSum;
      const eRatio = eHpSum / eMaxSum;
      if (Math.abs(pRatio - eRatio) < 0.03) {
        if (Math.abs(san9.momentum) >= 20) {
          duel.outcome = san9.momentum > 0 ? "win" : "lose";
        } else {
          duel.outcome = duel.isSparring
            ? player.martial >= enemy.martial
              ? "win"
              : "lose"
            : "draw";
        }
      } else {
        duel.outcome = pRatio > eRatio ? "win" : "lose";
      }
      if (duel.outcome === "win") {
        const maxEnemyMartial = Math.max(
          0,
          ...duel.units.filter((u) => u.team === "enemy").map((u) => u.martial)
        );
        recordCouncilMissionProgress(state, state.playerCharId, "duel", duel.locationId, {
          won: true,
          isSparring: Boolean(duel.isSparring),
          locationId: duel.locationId,
          enemyMartial: maxEnemyMartial,
        });
      }
    }
  }

  const summary = t("combat:duelSim.san9.boutSummary", {
    bout: san9.bout,
    playerPolicy: t(`combat:duelView.policies.${playerPolicy}.short`),
    enemyPolicy: t(`combat:duelView.policies.${enemyPolicy}.short`),
    playerDmg: totalPlayerDmg,
    enemyDmg: totalEnemyDmg,
  });

  duel.logs.push(summary);
  for (const ex of exchanges) {
    duel.logs.push(ex.callout);
  }

  const result: DuelBoutResult = {
    bout: san9.bout,
    playerPolicy,
    enemyPolicy,
    advantage: matchup.advantage,
    playerFinisherCardId: playerFinisherDef?.id ?? null,
    enemyFinisherCardId: enemyFinisherDef?.id ?? null,
    playerDamageDealt: totalPlayerDmg,
    enemyDamageDealt: totalEnemyDmg,
    exchanges,
    summary,
    enemyDefeatedName,
    nextEnemyName,
    outcome: duel.outcome,
  };

  san9.lastBout = result;
  san9.boutHistory.push(result);
  state.rngState = activeRng.getState();

  return result;
}

export function pickSituationalDuelFinisher(
  state: WorldState,
  rng?: DeterministicRNG,
  policyOverride?: DuelPolicy
): string | null {
  const duel = getActiveDuel(state);
  if (!duel || duel.outcome !== "ongoing") return null;
  const san9 = ensureSan9State(duel, state);
  const player = duel.units.find((u) => u.isPlayer && u.alive);
  const enemy = duel.units.find(
    (u) => u.id === san9.activeEnemyUnitId && u.team === "enemy" && u.alive
  );
  if (!player || !enemy || player.stunnedTurns > 0) return null;
  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  const chosen = selectSituationalFinisher(
    state,
    duel,
    san9,
    player,
    enemy,
    san9.playerSpirit,
    san9.enemySpirit,
    policyOverride ?? san9.playerPolicy,
    Boolean(san9.playerFocusCharge),
    san9.cardCooldowns ?? {},
    activeRng,
    true
  );
  return chosen?.id ?? null;
}

export function fastResolveSan9Duel(
  state: WorldState,
  rng?: DeterministicRNG
): DuelBoutResult | null {
  const duel = getActiveDuel(state);
  if (!duel) return null;
  const san9 = ensureSan9State(duel, state);
  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  let last: DuelBoutResult | null = null;
  let guard = 0;
  const maxGuard = Math.max(SAN9_MAX_BOUTS, san9.maxBouts) + 8;
  const counterPolicyMap: Record<DuelPolicy, DuelPolicy> = {
    aggressive: "defensive",
    defensive: "focus",
    focus: "feint",
    feint: "aggressive",
  };
  while (duel.outcome === "ongoing" && guard < maxGuard) {
    guard += 1;
    // Adapt auto-resolve policy against enemy tell so automated bouts don't blindly feed parry counters
    const tell = getSan9EnemyTell(state);
    const autoPolicy: DuelPolicy =
      guard === 1
        ? san9.playerPolicy
        : tell?.topPolicies[0]
        ? counterPolicyMap[tell.topPolicies[0]]
        : san9.playerPolicy;
    san9.playerPolicy = autoPolicy;
    const chosenCardId = pickSituationalDuelFinisher(state, activeRng);
    last = resolveDuelBout(
      state,
      {
        policy: autoPolicy,
        finisherCardId: chosenCardId,
      },
      activeRng
    );
    if (!last) break;
  }
  state.rngState = activeRng.getState();
  return last;
}
