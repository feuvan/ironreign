// 14x10 landscape tactical & siege battlefield engine:
// 5 troop types, battering_ram / siege_ladder / dead_squad wall-climb & gate-opening,
// forest ambush confusion, wind-driven fire with summer-rain attenuation & scorched burnout,
// river/ford half-crossing bonus, supply line cutting, advisor auto-resolve,
// MemoryGraph mid-battle recognition, and bidirectional 14x10 <-> 7x5 duel cut-in sync.
// Zero imports from React, DOM, Canvas, WebGL, Audio, or MyGo IPC.
// Zero hardcoded pack/character/city/sect IDs or names.

import { t } from "../i18n/core";
import { DEFAULT_BALANCE_CONFIG, getBalanceConfig } from "./balanceConfig";
import {
  BOND_RALLY_TURN_CAP,
  chooseInitialFormation,
  computeCombinedTacticalAttackMultiplier,
  computeFormationModifiers,
  evaluateAiFormationSwitch,
  evaluateAiProactiveDuelChallenge,
  evaluateUnitBondSupport,
  type UnitBondSupportResult,
} from "./battleTactics";
import {
  addCharacterMerit,
  evaluateCareerEndgame,
  recordCouncilMissionProgress,
  settleBountyContractsForDefeatedTarget,
} from "./career";
import {
  awardCharacterArtXp,
  getEffectiveArts,
  getEffectiveStats,
  hasRankAuthority,
} from "./characterStats";
import {
  getCharacterCommandCap,
  getFactionOfficeModifiers,
  getTigerTallyOpeningMoraleBonus,
  isImperialCourtOrg,
  resolveEffectiveFactionOfficeId,
} from "./dayinCanon";
import {
  completeDuel,
  getActiveDuel,
  startDuel,
  type DuelOutcome,
  type DuelState,
} from "./duel";
import { settleBlackIronBountiesAtLocation } from "./economy";
import { clamp, lanchesterPower, logisticWinProb, powerScale } from "./formulas";
import { isCharacterOrgSovereign } from "./honorifics";
import { resumeContinuation } from "./interpreter/vm";
import {
  applyBattleRecognition,
  evaluateBattleRecognition,
  recordMemoryEdge,
  resolveDefeatAdventure,
  type BattleRecognitionResult,
  type DefeatAdventureResult,
} from "./memoryGraph";
import { defaultNarrativeProvider } from "./narrative";
import { DeterministicRNG } from "./rng";
import {
  cleanupCharacterWorldPresence,
  ensurePlayerCareerStats,
  hasDailyFlag,
  isCharacterImprisoned,
  setCharacterImprisoned,
  setDailyFlag,
} from "./stateStore";
import type {
  BattleMode,
  BattlePreviewTacticalMeta,
  BattleSpec,
  BattleTerrain,
  BattleTile,
  BattleUnit,
  Character,
  CommanderStatus,
  EventContinuation,
  FactionOfficeId,
  LocationType,
  NarrativeProvider,
  PendingBattleState,
  SimHooks,
  TroopStack,
  TroopType,
  WindDirection,
  WorldState,
} from "./types";

export type {
  BattleMode,
  BattleTerrain,
  BattleTile,
  BattleUnit,
  CommanderStatus,
  WindDirection,
};
export {
  AI_DUEL_CHALLENGE_MIN_MARTIAL,
  AI_DUEL_DECLINE_MORALE_FLOOR,
  ALL_BATTLE_FORMATIONS,
  BOND_RALLY_TURN_CAP,
  canTriggerBattleParley,
  chooseInitialFormation,
  computeCombinedTacticalAttackMultiplier,
  computeFormationModifiers,
  evaluateAiFormationSwitch,
  evaluateAiProactiveDuelChallenge,
  evaluateUnitBondSupport,
  FORMATION_SWITCH_SP_COST,
  FORMATION_UNLOCK_TACTICS,
  getCommanderTacticsScore,
  getFormationCounterTag,
  getUnlockedFormations,
  NEW_SYSTEM_ATTACK_MULTIPLIER_CAP,
  PARLEY_SP_COST,
  resolveCharacterBondKind,
  respondToAiDuelChallenge,
  switchBattleFormation,
  syncBattleParleyCutIn,
  triggerBattleParleyCutIn,
  type AiDuelChallengeResponseResult,
  type BattleParleyCheckResult,
  type BattleParleySyncResult,
  type BattleParleyTriggerResult,
  type FormationModifiers,
  type FormationSwitchResult,
  type UnitBondSupportResult,
} from "./battleTactics";

export const BATTLE_GRID_WIDTH = 14;
export const BATTLE_GRID_HEIGHT = 10;
export const BATTLE_DEFAULT_GATE_HP = 300;
export const BATTLE_MAX_TURNS = DEFAULT_BALANCE_CONFIG.battle.maxTurns;
export const BATTLE_MAX_FIRE_TURNS = 3;
export const BATTLE_SUMMER_FIRE_TURNS = 1;
export const BATTLE_SUMMER_IGNITE_CHANCE = 0.25;
export const BATTLE_FIRE_TROOP_ATTRITION_RATE = 0.1;
export const BATTLE_FIRE_MORALE_LOSS = 8;
export const BATTLE_SUPPLY_CUT_MORALE_LOSS = 12;
export const CAMPAIGN_MIN_STAMINA = 16;
export const CAMPAIGN_STAMINA_COST = 12;

export interface BattleState extends PendingBattleState {
  battleType: BattleMode;
  locationId: string;
  isSiege: boolean;
  attackerOrgId: string;
  defenderOrgId: string;
  playerTeam: "attacker" | "defender";
  activeTeam: "attacker" | "defender";
  turn: number;
  windDir: WindDirection;
  gateHp: number;
  gateOpen: boolean;
  attackerMorale: number;
  defenderMorale: number;
  attackerCommanderId: string | null;
  defenderCommanderId: string | null;
  attackerCommanderStatus: CommanderStatus;
  defenderCommanderStatus: CommanderStatus;
  enemyCommanderStatus: CommanderStatus;
  deputyCharId: string | null;
  attackerSupplyCut: boolean;
  defenderSupplyCut: boolean;
  awaitingDuelCutIn: boolean;
  duelCutInUsed?: boolean;
  duelCutInContext: {
    challengerTeam: "attacker" | "defender";
    challengerCharId: string;
    targetCharId: string;
  } | null;
  stratagemPoints: {
    attacker: number;
    defender: number;
  };
  units: BattleUnit[];
  grid: BattleTile[][];
  logs: string[];
  outcome: "ongoing" | "attacker_win" | "defender_win";
  stagingLocationId?: string;
  defenderIsMilitiaFallback?: boolean;
  attackerIsSyntheticFallback?: boolean;
  bondRallyTurn?: number;
  bondRallyAttacker?: number;
  bondRallyDefender?: number;
  continuation?: EventContinuation | null;
}

export interface StartBattleOptions {
  attackerStacks?: TroopStack[];
  defenderStacks?: TroopStack[];
  windDir?: WindDirection;
  playerTeam?: "attacker" | "defender";
  customGrid?: BattleTile[][];
  stagingLocationId?: string;
  applyCanonCommandAura?: boolean;
}

export interface BattleAiActionEvent {
  unitId: string;
  unitName: string;
  targetId?: string;
  targetName?: string;
  kind: "move" | "attack" | "ram";
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  damage: number;
}

export interface BattleActionResult {
  ok: boolean;
  message: string;
  damageDealt?: number;
  troopsLost?: number;
  counterDamageTaken?: number;
  ambushTriggered?: boolean;
  gateHp?: number;
  gateOpen?: boolean;
  ignitedTiles?: number;
  outcome?: BattleState["outcome"];
  aiActions?: BattleAiActionEvent[];
}

export interface BattlePrediction {
  winProbability: number;
  predictedWinner: "attacker" | "defender";
  estimatedAttackerLosses: number;
  estimatedDefenderLosses: number;
  estimatedAttackerMorale: number;
  estimatedDefenderMorale: number;
  attackerPower: number;
  defenderPower: number;
  advisorSummary: string;
}

export interface BattleOutcome {
  ok: boolean;
  outcome: "attacker_win" | "defender_win";
  playerWon: boolean;
  locationId: string;
  isSiege: boolean;
  conquered: boolean;
  attackerOrgId: string;
  defenderOrgId: string;
  attackerRemainingTroops: number;
  defenderRemainingTroops: number;
  attackerMorale: number;
  defenderMorale: number;
  turnsElapsed: number;
  summary: string;
  silverSpoils?: number;
  meritReward?: number;
}

export interface BattleRecognitionOffer {
  unitId: string;
  officerCharId: string;
  officerName: string;
  recognition: BattleRecognitionResult;
}

export interface DuelCutInTriggerResult {
  ok: boolean;
  duel: DuelState | null;
  challengerCharId: string;
  targetCharId: string;
  message: string;
}

export interface DuelCutInSyncResult {
  ok: boolean;
  duelOutcome: DuelOutcome["outcome"];
  fate?: DuelOutcome["fate"];
  enemyCommanderStatus: CommanderStatus;
  playerCommanderStatus: CommanderStatus;
  attackerMorale: number;
  defenderMorale: number;
  battleOutcome: BattleState["outcome"];
  defeatAdventure?: DefeatAdventureResult;
  message: string;
}

const WIND_CYCLE: readonly WindDirection[] = ["N", "E", "S", "W"];

function inBounds(x: number, y: number): boolean {
  return x >= 0 && x < BATTLE_GRID_WIDTH && y >= 0 && y < BATTLE_GRID_HEIGHT;
}

function manhattan(ax: number, ay: number, bx: number, by: number): number {
  return Math.abs(ax - bx) + Math.abs(ay - by);
}

function isBattleState(pending: PendingBattleState | null): pending is BattleState {
  return Boolean(pending && Array.isArray(pending.grid) && Array.isArray(pending.units));
}

export function getActiveBattle(state: WorldState): BattleState | null {
  if (!isBattleState(state.pendingBattle)) return null;
  return state.pendingBattle;
}

export function getBattleTile(
  battle: BattleState,
  x: number,
  y: number
): BattleTile | null {
  if (!inBounds(x, y)) return null;
  return battle.grid[y]?.[x] ?? null;
}

function getUnitAt(battle: BattleState, x: number, y: number): BattleUnit | undefined {
  return battle.units.find((u) => u.alive && u.x === x && u.y === y);
}

function getStratagemCost(state: WorldState, effectKey: string, fallback: number): number {
  const def = Object.values(state.stratagems ?? {}).find((s) => s.effect === effectKey);
  return typeof def?.cost === "number" && def.cost >= 0 ? def.cost : fallback;
}

function computeInitialStratagemPoints(
  state: WorldState,
  commander: Character | undefined
): number {
  if (!commander) return 55;
  const effStats = getEffectiveStats(state, commander);
  const effArts = getEffectiveArts(state, commander);
  return clamp(28 + Math.round(effStats.intellect * 0.35 + effArts.tactics * 6), 38, 95);
}

function computeTurnStratagemRegen(
  state: WorldState,
  battle: BattleState,
  team: "attacker" | "defender"
): number {
  const cmd = getTeamCommander(state, battle, team);
  if (!cmd) return 4;
  const effStats = getEffectiveStats(state, cmd);
  const effArts = getEffectiveArts(state, cmd);
  return 4 + Math.floor(effStats.intellect / 30) + (effArts.tactics >= 4 ? 1 : 0);
}

function getTeamOfficeModifierPct(
  state: WorldState,
  orgId: string | null | undefined,
  commanderId: string | null | undefined,
  field: "recruitCostReductionPct" | "campaignSupplyBurnReductionPct"
): number {
  let best = 0;
  const cmd = commanderId ? state.characters[commanderId] : undefined;
  const cmdOfficeId = resolveEffectiveFactionOfficeId(state, cmd);
  if (cmdOfficeId) {
    best = Math.max(best, getFactionOfficeModifiers(cmdOfficeId)[field]);
  }
  const org = orgId ? state.organizations[orgId] : undefined;
  if (org?.officeHolders) {
    for (const [officeId, holderId] of Object.entries(org.officeHolders)) {
      if (!holderId) continue;
      const holder = state.characters[holderId];
      if (holder && holder.alive && holder.orgId === org.id && holder.id !== org.leaderId) {
        best = Math.max(best, getFactionOfficeModifiers(officeId as FactionOfficeId)[field]);
      }
    }
  }
  return best;
}

export function getCommanderCampaignTroopCap(
  state: WorldState,
  commander: Character | undefined
): number {
  if (!commander) return 800;
  let cap = state.characters[commander.id]
    ? getCharacterCommandCap(state, commander.id)
    : Math.round(
        800 +
          clamp(Math.round(commander.rank ?? 0), 0, 4) * 1050 +
          Math.max(0, getEffectiveStats(state, commander).command - 60) * 20
      );
  // Imperial Court Sovereign commands the central grand levy above tier-4 vassal kings
  if (
    isCharacterOrgSovereign(state, commander.id) &&
    isImperialCourtOrg(state, commander.orgId)
  ) {
    cap += 1500;
  }
  return Math.round(cap);
}

function getInitialGateHpForLocation(
  state: WorldState,
  locationId: string
): number {
  const bCfg = getBalanceConfig(state).battle;
  const loc = state.locations[locationId];
  const baseHp =
    loc?.type === "pass"
      ? 480
      : loc?.type === "stronghold"
      ? 340
      : BATTLE_DEFAULT_GATE_HP;
  return Math.round(baseHp * bCfg.siegeGateStageMult);
}

function buildDefaultGrid(
  isSiege: boolean,
  gateHp = BATTLE_DEFAULT_GATE_HP,
  locType?: LocationType,
  climateZone?: string
): BattleTile[][] {
  const grid: BattleTile[][] = [];
  const zone = (climateZone ?? "").toLowerCase();
  const isWaterfront =
    locType === "port" ||
    locType === "ferry" ||
    zone.includes("river") ||
    zone.includes("coast");
  const isMountainous =
    locType === "pass" ||
    locType === "stronghold" ||
    locType === "sect" ||
    zone.includes("mountain") ||
    zone.includes("basin");
  const isSteppe =
    zone.includes("steppe") || zone.includes("arid") || zone.includes("desert");

  for (let y = 0; y < BATTLE_GRID_HEIGHT; y++) {
    const row: BattleTile[] = [];
    for (let x = 0; x < BATTLE_GRID_WIDTH; x++) {
      let terrain: BattleTerrain = "plain";
      let elevation = 0;

      if (isSiege) {
        if (x === 9) {
          if (y === 4 || y === 5) {
            terrain = "gate";
            elevation = 0;
          } else {
            terrain = "wall";
            elevation = 2;
          }
        } else if (isWaterfront && x === 6) {
          terrain = y === 2 || y === 4 || y === 5 || y === 7 ? "ford" : "river";
        } else if (isMountainous) {
          if (
            (x === 4 && (y === 1 || y === 2 || y === 7 || y === 8)) ||
            (x === 5 && (y === 1 || y === 8)) ||
            (x === 7 && (y === 1 || y === 8))
          ) {
            terrain = "forest";
          } else if (
            (x === 5 && (y === 3 || y === 6)) ||
            (x === 10 && (y === 1 || y === 2 || y === 7 || y === 8))
          ) {
            terrain = "high_ground";
            elevation = 1;
          }
        } else if (
          (x === 3 && (y === 1 || y === 2 || y === 8)) ||
          (x === 4 && (y === 2 || y === 7))
        ) {
          terrain = "forest";
        } else if ((x === 5 && y === 5) || (x === 10 && (y === 2 || y === 7))) {
          terrain = "high_ground";
          elevation = 1;
        }
      } else if (isSteppe) {
        if (x === 7 && (y === 0 || y === 1 || y === 8 || y === 9)) {
          terrain = "high_ground";
          elevation = 1;
        } else if (x === 7 && (y === 2 || y === 7)) {
          terrain = "ford";
        } else if ((x === 4 && y === 2) || (x === 9 && y === 7)) {
          terrain = "forest";
        } else if ((x === 5 && y === 5) || (x === 8 && y === 4)) {
          terrain = "high_ground";
          elevation = 1;
        }
      } else if (isMountainous) {
        if (x === 7) {
          terrain = y === 2 || y === 4 || y === 7 ? "ford" : "river";
        } else if (
          (x === 4 && (y === 1 || y === 2 || y === 7 || y === 8)) ||
          (x === 5 && (y === 2 || y === 7)) ||
          (x === 9 && (y === 1 || y === 2 || y === 7 || y === 8))
        ) {
          terrain = "forest";
        } else if (
          (x === 5 && (y === 4 || y === 5)) ||
          (x === 8 && (y === 3 || y === 6))
        ) {
          terrain = "high_ground";
          elevation = 1;
        }
      } else {
        if (x === 7) {
          terrain = y === 2 || y === 5 || y === 7 ? "ford" : "river";
        } else if (
          (x === 4 && (y === 2 || y === 3)) ||
          (x === 5 && y === 2) ||
          (x === 9 && (y === 6 || y === 7)) ||
          (x === 8 && y === 7)
        ) {
          terrain = "forest";
        } else if ((x === 5 && y === 5) || (x === 8 && y === 4)) {
          terrain = "high_ground";
          elevation = 1;
        }
      }

      const tile: BattleTile = {
        x,
        y,
        terrain,
        elevation,
        fireTurnsRemaining: 0,
        scorched: false,
      };
      if (terrain === "gate") {
        tile.gateHp = gateHp;
        tile.gateOpen = false;
      }
      if (terrain === "wall") {
        tile.ladderDeployed = false;
      }
      row.push(tile);
    }
    grid.push(row);
  }

  // Supply camps at opposite rear edges
  const atkCamp = grid[4]![0]!;
  atkCamp.terrain = "camp";
  atkCamp.campTeam = "attacker";
  atkCamp.campCut = false;

  const defCamp = grid[5]![13]!;
  defCamp.terrain = "camp";
  defCamp.campTeam = "defender";
  defCamp.campCut = false;

  return grid;
}

function getDefaultAttackerStacks(
  state: WorldState,
  spec: BattleSpec
): TroopStack[] {
  const playerSquad = state.squads[state.playerSquadId];
  if (playerSquad?.troops && playerSquad.troops.length > 0) {
    return playerSquad.troops.map((t) => ({ ...t }));
  }
  const orgSquad = Object.values(state.squads).find(
    (s) => s.orgId === spec.attackerOrgId && s.troops && s.troops.length > 0
  );
  if (orgSquad?.troops) {
    return orgSquad.troops.map((t) => ({ ...t }));
  }
  const region = state.locations[spec.locationId]
    ? state.regions[state.locations[spec.locationId]!.regionId]
    : undefined;
  const primary = region?.troopAffinity[0] ?? "sword_shield";
  const secondary = region?.troopAffinity[1] ?? "halberd";
  const baseStacks: TroopStack[] = [
    { type: "sword_shield", count: 800 },
    { type: "halberd", count: 650 },
    { type: "crossbow", count: 550 },
    { type: "heavy_cavalry", count: 500 },
    { type: "dead_squad", count: 350 },
  ];
  return baseStacks.map((s) =>
    s.type === primary || s.type === secondary
      ? { ...s, count: Math.round(s.count * 1.15) }
      : s
  );
}

export function normalizeCampaignFormationStacks(stacks: TroopStack[]): TroopStack[] {
  const valid = stacks
    .filter((s) => s.count > 0)
    .map((s) => ({ ...s, count: Math.round(s.count) }))
    .sort((a, b) => b.count - a.count);
  if (valid.length === 0) return [];
  // Split a large monoculture force (>= 700 troops in 1 stack) into 2 tactical wings so 14x10 maneuvers work naturally
  if (valid.length === 1 && valid[0]!.count >= 700) {
    const first = valid[0]!;
    const vanguard = Math.ceil(first.count * 0.55);
    const wing = first.count - vanguard;
    return [
      { ...first, count: vanguard },
      { ...first, count: wing },
    ];
  }
  if (valid.length <= 6) {
    return valid;
  }
  const capped = valid.slice(0, 6);
  for (let i = 6; i < valid.length; i++) {
    const extra = valid[i]!;
    const match = capped.find((c) => c.type === extra.type) ?? capped[0]!;
    match.count += extra.count;
  }
  return capped;
}

function getDefaultDefenderStacks(
  state: WorldState,
  spec: BattleSpec
): TroopStack[] {
  const loc = state.locations[spec.locationId];
  if (loc) {
    const entries = (Object.entries(loc.garrisonTroops) as Array<[TroopType, number]>)
      .filter(([, count]) => typeof count === "number" && count > 0)
      .map(([type, count]) => ({ type, count: Math.max(50, Math.round(count)) }));
    if (entries.length > 0) {
      return normalizeCampaignFormationStacks(entries);
    }
  }
  return [
    { type: "sword_shield", count: 700 },
    { type: "halberd", count: 600 },
    { type: "crossbow", count: 500 },
  ];
}

function buildBattleUnit(
  state: WorldState,
  opts: {
    id: string;
    team: "attacker" | "defender";
    isPlayerTeam: boolean;
    char: Character | undefined;
    fallbackName: string;
    stack: TroopStack;
    x: number;
    y: number;
    tile: BattleTile | null;
  }
): BattleUnit {
  const troopDef = state.troopTypes[opts.stack.type];
  const maxMove = Math.max(1, troopDef?.speed ?? 2);
  const count = Math.max(50, Math.round(opts.stack.count));
  const hidden =
    opts.stack.type === "dead_squad" && opts.tile?.terrain === "forest";

  return {
    id: opts.id,
    team: opts.team,
    isPlayerTeam: opts.isPlayerTeam,
    charId: opts.char?.id ?? null,
    name: opts.char ? `${opts.char.name}·${troopDef?.name ?? opts.stack.type}` : `${opts.fallbackName}·${troopDef?.name ?? opts.stack.type}`,
    troopType: opts.stack.type,
    troops: count,
    maxTroops: count,
    x: opts.x,
    y: opts.y,
    moveBudget: maxMove,
    maxMove,
    acted: false,
    hidden,
    confusedTurns: 0,
    scalingWall: false,
    onWall: opts.tile?.terrain === "wall",
    morale: clamp(opts.stack.morale ?? 85, 10, 100),
    alive: true,
  };
}

function computeWindOffset(windDir: WindDirection): { dx: number; dy: number } {
  switch (windDir) {
    case "N":
      return { dx: 0, dy: -1 };
    case "E":
      return { dx: 1, dy: 0 };
    case "S":
      return { dx: 0, dy: 1 };
    case "W":
      return { dx: -1, dy: 0 };
  }
}

function isTileIgnitable(tile: BattleTile | null): boolean {
  if (!tile) return false;
  if (tile.scorched || tile.terrain === "scorched") return false;
  if (tile.terrain === "river" || tile.terrain === "ford") return false;
  return true;
}

function getFireSpreadCandidates(
  battle: PendingBattleState,
  targetX: number,
  targetY: number
): Array<{ x: number; y: number; baseChance: number }> {
  const { dx, dy } = computeWindOffset(battle.windDir);
  const raw: Array<{ x: number; y: number; baseChance: number }> = [
    { x: targetX, y: targetY, baseChance: 1.0 },
    { x: targetX + dx, y: targetY + dy, baseChance: 1.0 },
    { x: targetX + dx * 2, y: targetY + dy * 2, baseChance: 0.65 },
  ];
  const out: Array<{ x: number; y: number; baseChance: number }> = [];
  for (const c of raw) {
    if (!inBounds(c.x, c.y)) continue;
    const tile = battle.grid[c.y]?.[c.x] ?? null;
    if (!isTileIgnitable(tile)) continue;
    out.push(c);
  }
  return out;
}

/**
 * Pure UI/Sim single-source-of-truth preview of wind-driven fire spread tiles.
 */
export function previewFireSpreadCells(
  battle: PendingBattleState,
  targetX: number,
  targetY: number
): Array<{ x: number; y: number }> {
  return getFireSpreadCandidates(battle, targetX, targetY).map(({ x, y }) => ({ x, y }));
}

function isCellInEnemyZoC(
  battle: PendingBattleState,
  unit: BattleUnit,
  x: number,
  y: number
): boolean {
  if (unit.troopType === "dead_squad") return false;
  return battle.units.some(
    (other) =>
      other.alive &&
      other.team !== unit.team &&
      !other.hidden &&
      manhattan(other.x, other.y, x, y) === 1
  );
}

/**
 * Pure UI/Sim single-source-of-truth export of all cells inside enemy Zone of Control
 * for `activeUnit`.
 * - For `dead_squad`: completely exempt from regular ZoC on non-wall tiles; marks only
 *   unoccupied wall tiles blocked by `isHalberdBlockingDeadSquad` with `lethal: true`.
 * - For all other troops: marks passable tiles orthogonally adjacent to visible alive enemies
 *   (and annotates optional `countered` / `burning` metadata without overloading `lethal`).
 */
export function getEnemyZocCells(
  state: WorldState,
  battle: PendingBattleState,
  activeUnit: BattleUnit
): Array<{ x: number; y: number; lethal?: boolean; countered?: boolean; burning?: boolean }> {
  if (!activeUnit.alive) {
    return [];
  }

  if (activeUnit.troopType === "dead_squad") {
    const blockedWalls: Array<{ x: number; y: number; lethal?: boolean }> = [];
    for (let y = 0; y < BATTLE_GRID_HEIGHT; y++) {
      for (let x = 0; x < BATTLE_GRID_WIDTH; x++) {
        const tile = battle.grid[y]?.[x] ?? null;
        if (!tile || tile.terrain !== "wall") continue;
        const occupant = battle.units.find(
          (u) => u.alive && !u.hidden && u.x === x && u.y === y
        );
        if (occupant && occupant.id !== activeUnit.id) continue;
        if (isHalberdBlockingDeadSquad(battle, activeUnit, x, y)) {
          blockedWalls.push({ x, y, lethal: true });
        }
      }
    }
    return blockedWalls;
  }

  const dirs = [
    { dx: 1, dy: 0 },
    { dx: -1, dy: 0 },
    { dx: 0, dy: 1 },
    { dx: 0, dy: -1 },
  ];
  const cellMap = new Map<
    string,
    { x: number; y: number; lethal?: boolean; countered?: boolean; burning?: boolean }
  >();

  for (const enemy of battle.units) {
    if (!enemy.alive || enemy.team === activeUnit.team || enemy.hidden) continue;
    const enemyDef = state.troopTypes[enemy.troopType];
    const countersActive = Boolean(enemyDef?.strongAgainst.includes(activeUnit.troopType));

    for (const d of dirs) {
      const nx = enemy.x + d.dx;
      const ny = enemy.y + d.dy;
      if (!inBounds(nx, ny)) continue;
      const tile = battle.grid[ny]?.[nx] ?? null;
      if (!tile || tile.terrain === "river") continue;
      if (tile.terrain === "gate" && !battle.gateOpen && !tile.gateOpen) continue;

      const occupant = battle.units.find(
        (u) => u.alive && !u.hidden && u.x === nx && u.y === ny
      );
      if (occupant && occupant.id !== activeUnit.id) continue;

      const isBurning = (tile.fireTurnsRemaining ?? 0) > 0;
      const key = `${nx},${ny}`;
      const existing = cellMap.get(key);
      if (existing) {
        if (countersActive) existing.countered = true;
        if (isBurning) existing.burning = true;
      } else {
        const entry: {
          x: number;
          y: number;
          lethal?: boolean;
          countered?: boolean;
          burning?: boolean;
        } = { x: nx, y: ny };
        if (countersActive) entry.countered = true;
        if (isBurning) entry.burning = true;
        cellMap.set(key, entry);
      }
    }
  }

  return Array.from(cellMap.values()).sort((a, b) => a.y - b.y || a.x - b.x);
}

function isHalberdBlockingDeadSquad(
  battle: PendingBattleState,
  deadUnit: BattleUnit,
  targetX: number,
  targetY: number
): boolean {
  if (deadUnit.troopType !== "dead_squad") return false;
  return battle.units.some(
    (e) =>
      e.alive &&
      e.team !== deadUnit.team &&
      e.troopType === "halberd" &&
      e.confusedTurns <= 0 &&
      (manhattan(e.x, e.y, targetX, targetY) <= 1 ||
        manhattan(e.x, e.y, deadUnit.x, deadUnit.y) <= 1)
  );
}

function canUnitEnterTile(
  state: WorldState,
  battle: BattleState,
  unit: BattleUnit,
  tile: BattleTile
): { passable: boolean; reason?: string; hiddenEnemy?: BattleUnit } {
  const troopDef = state.troopTypes[unit.troopType];
  const occupant = getUnitAt(battle, tile.x, tile.y);
  if (occupant && occupant.id !== unit.id) {
    if (occupant.team !== unit.team && occupant.hidden) {
      // Stepping onto hidden enemy unit triggers forest ambush!
      return { passable: true, hiddenEnemy: occupant };
    }
    return { passable: false, reason: t("combat:battleSim.tileOccupied") };
  }

  if (tile.terrain === "river") {
    return { passable: false, reason: t("combat:battleSim.deepRiverBlocked") };
  }

  if (tile.terrain === "gate" && !battle.gateOpen && !tile.gateOpen) {
    return { passable: false, reason: t("combat:battleSim.gateClosed") };
  }

  if (tile.terrain === "wall") {
    if (unit.troopType === "heavy_cavalry") {
      return { passable: false, reason: t("combat:battleSim.cavalryCannotScaleWall") };
    }
    if (troopDef?.canScaleWalls) {
      if (isHalberdBlockingDeadSquad(battle, unit, tile.x, tile.y)) {
        return { passable: false, reason: t("combat:battleSim.halberdBlocksDeadSquad") };
      }
      return { passable: true };
    }
    if (tile.ladderDeployed) {
      return { passable: true };
    }
    return { passable: false, reason: t("combat:battleSim.wallNeedsLadder") };
  }

  return { passable: true };
}

function findBattleMovePath(
  state: WorldState,
  battle: BattleState,
  unit: BattleUnit,
  targetX: number,
  targetY: number
): { path: Array<{ x: number; y: number }>; reason?: string } | null {
  if (!inBounds(targetX, targetY)) {
    return null;
  }
  if (targetX === unit.x && targetY === unit.y) {
    return { path: [] };
  }

  const startKey = `${unit.x},${unit.y}`;
  const queue: Array<{ x: number; y: number; path: Array<{ x: number; y: number }> }> = [
    { x: unit.x, y: unit.y, path: [] },
  ];
  const visited = new Set<string>([startKey]);
  let lastBlockReason: string | undefined;

  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur.path.length >= unit.moveBudget) continue;

    const dirs = [
      { dx: 1, dy: 0 },
      { dx: -1, dy: 0 },
      { dx: 0, dy: 1 },
      { dx: 0, dy: -1 },
    ];
    for (const d of dirs) {
      const nx = cur.x + d.dx;
      const ny = cur.y + d.dy;
      if (!inBounds(nx, ny)) continue;
      const key = `${nx},${ny}`;
      if (visited.has(key)) continue;
      const tile = getBattleTile(battle, nx, ny);
      if (!tile) continue;

      const check = canUnitEnterTile(state, battle, unit, tile);
      if (!check.passable) {
        if (nx === targetX && ny === targetY && check.reason) {
          lastBlockReason = check.reason;
        }
        continue;
      }

      const nextPath = [...cur.path, { x: nx, y: ny }];
      if (nx === targetX && ny === targetY) {
        return { path: nextPath };
      }

      // Cannot traverse through a hidden enemy tile without triggering it,
      // and Zone of Control (ZoC) halts further movement past an adjacent visible enemy (except stealth dead_squad)
      const entersEnemyZoC = isCellInEnemyZoC(battle, unit, nx, ny);
      if (!check.hiddenEnemy) {
        visited.add(key);
        if (!entersEnemyZoC) {
          queue.push({ x: nx, y: ny, path: nextPath });
        }
      }
    }
  }

  return lastBlockReason ? { path: [], reason: lastBlockReason } : null;
}

export function getReachableBattleCells(
  state: WorldState,
  unitId: string
): Array<{ x: number; y: number; steps: number }> {
  const battle = getActiveBattle(state);
  if (!battle || battle.outcome !== "ongoing" || battle.awaitingDuelCutIn) {
    return [];
  }
  const unit = battle.units.find((u) => u.id === unitId && u.alive);
  if (!unit || unit.acted || unit.moveBudget <= 0) {
    return [];
  }

  const startKey = `${unit.x},${unit.y}`;
  const queue: Array<{ x: number; y: number; steps: number }> = [
    { x: unit.x, y: unit.y, steps: 0 },
  ];
  const visited = new Set<string>([startKey]);
  const reachable = new Map<string, { x: number; y: number; steps: number }>();

  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur.steps >= unit.moveBudget) continue;

    const dirs = [
      { dx: 1, dy: 0 },
      { dx: -1, dy: 0 },
      { dx: 0, dy: 1 },
      { dx: 0, dy: -1 },
    ];
    for (const d of dirs) {
      const nx = cur.x + d.dx;
      const ny = cur.y + d.dy;
      if (!inBounds(nx, ny)) continue;
      const key = `${nx},${ny}`;
      if (visited.has(key)) continue;
      const tile = getBattleTile(battle, nx, ny);
      if (!tile) continue;

      const check = canUnitEnterTile(state, battle, unit, tile);
      if (!check.passable) continue;

      const nextSteps = cur.steps + 1;
      if (!reachable.has(key)) {
        reachable.set(key, { x: nx, y: ny, steps: nextSteps });
      }

      const entersEnemyZoC = isCellInEnemyZoC(battle, unit, nx, ny);
      if (!check.hiddenEnemy) {
        visited.add(key);
        if (!entersEnemyZoC) {
          queue.push({ x: nx, y: ny, steps: nextSteps });
        }
      }
    }
  }

  return Array.from(reachable.values());
}

function updateBattleOutcome(battle: BattleState): BattleState["outcome"] {
  const aliveAttackers = battle.units.filter(
    (u) => u.team === "attacker" && u.alive && u.troops > 0
  );
  const aliveDefenders = battle.units.filter(
    (u) => u.team === "defender" && u.alive && u.troops > 0
  );

  if (aliveAttackers.length === 0 || battle.attackerMorale <= 0) {
    battle.outcome = "defender_win";
    return "defender_win";
  }
  if (aliveDefenders.length === 0 || battle.defenderMorale <= 0) {
    battle.outcome = "attacker_win";
    return "attacker_win";
  }
  if (battle.turn > (battle.maxTurns ?? BATTLE_MAX_TURNS)) {
    // Siege or field defender successfully held out to the turn limit
    battle.outcome = "defender_win";
    return "defender_win";
  }
  battle.outcome = "ongoing";
  return "ongoing";
}

function getTeamCommander(
  state: WorldState,
  battle: BattleState,
  team: "attacker" | "defender"
): Character | undefined {
  const status =
    team === "attacker" ? battle.attackerCommanderStatus : battle.defenderCommanderStatus;
  if (status === "dead" || status === "captured") {
    return undefined;
  }
  const id = team === "attacker" ? battle.attackerCommanderId : battle.defenderCommanderId;
  const cmd = id ? state.characters[id] : undefined;
  return cmd && cmd.alive ? cmd : undefined;
}

interface UnitDamageComputation {
  damage: number;
  commanderAuraApplied: boolean;
  formationTag: BattlePreviewTacticalMeta["formationTag"];
  bondKind: BattlePreviewTacticalMeta["bondKind"];
  bondSupport: UnitBondSupportResult;
}

function computeUnitDamageWithMeta(
  state: WorldState,
  battle: BattleState,
  attacker: BattleUnit,
  defender: BattleUnit,
  attackerTile: BattleTile | null,
  defenderTile: BattleTile | null,
  didChargeMove = false
): UnitDamageComputation {
  const atkDef = state.troopTypes[attacker.troopType];
  const defDef = state.troopTypes[defender.troopType];
  const baseAtk = atkDef?.attack ?? 25;
  const baseDef = defDef?.defense ?? 20;

  const atkCmd = getTeamCommander(state, battle, attacker.team);
  const defCmd = getTeamCommander(state, battle, defender.team);
  const atkOfficer = attacker.charId ? state.characters[attacker.charId] : atkCmd;
  const defOfficer = defender.charId ? state.characters[defender.charId] : defCmd;
  const atkEffStats = atkOfficer ? getEffectiveStats(state, atkOfficer) : null;
  const atkEffArts = atkOfficer ? getEffectiveArts(state, atkOfficer) : null;
  const defEffStats = defOfficer ? getEffectiveStats(state, defOfficer) : null;
  const defEffArts = defOfficer ? getEffectiveArts(state, defOfficer) : null;

  const atkMorale =
    attacker.team === "attacker" ? battle.attackerMorale : battle.defenderMorale;
  const defMorale =
    defender.team === "attacker" ? battle.attackerMorale : battle.defenderMorale;

  const atkCmdStatus =
    attacker.team === "attacker"
      ? battle.attackerCommanderStatus
      : battle.defenderCommanderStatus;
  const defCmdStatus =
    defender.team === "attacker"
      ? battle.attackerCommanderStatus
      : battle.defenderCommanderStatus;

  const atkCmdVal = atkCmd
    ? getEffectiveStats(state, atkCmd).command * (atkCmdStatus === "crippled" ? 0.5 : 1)
    : 50;
  const defCmdVal = defCmd
    ? getEffectiveStats(state, defCmd).command * (defCmdStatus === "crippled" ? 0.5 : 1)
    : 50;

  const atkOffCmd = atkEffStats
    ? atkEffStats.command *
      (atkOfficer?.id === atkCmd?.id && atkCmdStatus === "crippled" ? 0.5 : 1)
    : atkCmdVal;
  const defOffCmd = defEffStats
    ? defEffStats.command *
      (defOfficer?.id === defCmd?.id && defCmdStatus === "crippled" ? 0.5 : 1)
    : defCmdVal;

  const commanderAuraApplied = Boolean(atkCmd && atkCmdStatus === "active");

  // 72% division officer command + 28% army commander aura (symmetric across attacker/defender)
  const blendedAtkCmd = Math.round(atkOffCmd * 0.72 + atkCmdVal * 0.28);
  const blendedDefCmd = Math.round(defOffCmd * 0.72 + defCmdVal * 0.28);

  const tacticsMult = 1 + ((atkEffArts?.tactics ?? 2) - (defEffArts?.tactics ?? 2)) * 0.05;
  const officerMult = (1 + blendedAtkCmd / 270) / (1 + blendedDefCmd / 270);
  const isMelee = (atkDef?.range ?? 1) === 1;
  const martialAssaultMult =
    isMelee && atkEffStats
      ? 1 + Math.max(0, atkEffStats.martial - 55) * 0.0028
      : 1;

  const bCfg = getBalanceConfig(state).battle;

  // Calibrated power-law troop scaling + multi-division coordination decay
  const troopFactor = powerScale(
    Math.max(1, attacker.troops),
    bCfg.troopPowerExponent,
    bCfg.troopPowerCoeff,
    1
  );
  const aliveTeamDivisions = battle.units.filter(
    (u) => u.alive && u.troops > 0 && u.team === attacker.team
  ).length;
  const subStackPenalty =
    Math.min(
      Math.max(0, aliveTeamDivisions - 1),
      Math.max(0, bCfg.divisionOverstackThreshold - 1)
    ) *
    (bCfg.divisionOverstackPenaltyPerExtra * 0.85);
  const overStackPenalty =
    Math.max(0, aliveTeamDivisions - bCfg.divisionOverstackThreshold) *
    bCfg.divisionOverstackPenaltyPerExtra;
  const coordinationMult = clamp(1 - subStackPenalty - overStackPenalty, 0.72, 1.0);

  let dmg =
    troopFactor *
    coordinationMult *
    (baseAtk / Math.max(10, baseDef * bCfg.defenseArmorScale + bCfg.defenseArmorOffset)) *
    (0.75 + atkMorale / 250) *
    officerMult *
    martialAssaultMult *
    clamp(tacticsMult, 0.8, 1.25);

  // v0.35.0 Formation counter cycle + Bonded pincer/guard (unified between preview & execution, capped <= combinedTacticalCap)
  const atkFormation =
    (attacker.team === "attacker" ? battle.attackerFormation : battle.defenderFormation) ??
    "square";
  const defFormation =
    (defender.team === "attacker" ? battle.attackerFormation : battle.defenderFormation) ??
    "square";
  const formationMod = computeFormationModifiers(
    atkFormation,
    defFormation,
    attacker.troopType,
    defender.troopType,
    state
  );
  const bondSupport = evaluateUnitBondSupport(state, battle, attacker, defender);
  const tacticalAtkMult = computeCombinedTacticalAttackMultiplier(
    formationMod.atkMult,
    bondSupport.pincerAtkMult,
    state
  );
  dmg *= tacticalAtkMult * formationMod.defMult * bondSupport.defenderGuardMult;

  if (attacker.ambushReady) {
    dmg *= 1.25;
  }

  // Troop type counter triangle
  if (atkDef?.strongAgainst.includes(defender.troopType)) {
    dmg *= bCfg.counterStrongMult;
  } else if (atkDef?.weakAgainst.includes(defender.troopType)) {
    dmg *= bCfg.counterWeakMult;
  }

  // Terrain & troop-specific tactical rules
  if (
    attacker.troopType === "crossbow" &&
    (attackerTile?.terrain === "high_ground" || attackerTile?.terrain === "wall")
  ) {
    dmg *= 1.25;
  }

  // Anti-cavalry polearm formations neutralize plain cavalry charge bonus when unconfused
  const defenderCountersCavalry =
    Boolean(defDef?.strongAgainst.includes("heavy_cavalry")) && defender.confusedTurns <= 0;
  if (attacker.troopType === "heavy_cavalry") {
    const defOpenTerrain =
      !defenderTile ||
      defenderTile.terrain === "plain" ||
      defenderTile.terrain === "camp" ||
      defenderTile.terrain === "scorched";
    if (attackerTile?.terrain === "plain" && defOpenTerrain) {
      if (!defenderCountersCavalry) {
        dmg *= didChargeMove ? bCfg.cavalryPlainChargeMult : bCfg.cavalryPlainBaseMult;
      }
    } else if (
      attackerTile?.terrain === "forest" ||
      attackerTile?.terrain === "river" ||
      attackerTile?.terrain === "ford"
    ) {
      dmg *= 0.7;
    }
  }

  if (
    defender.troopType === "heavy_cavalry" &&
    (defenderTile?.terrain === "forest" ||
      defenderTile?.terrain === "river" ||
      defenderTile?.terrain === "ford")
  ) {
    dmg *= 1.25;
  }

  if (
    attacker.troopType === "dead_squad" &&
    (attackerTile?.terrain === "forest" || attackerTile?.terrain === "wall")
  ) {
    dmg *= bCfg.deadSquadCoverStrikeMult;
  }

  if (defender.troopType === "dead_squad" && defenderTile?.terrain === "plain" && !defender.hidden) {
    dmg *= bCfg.deadSquadPlainExposedMult;
  }

  // River / ford (半渡而击): +35% incoming damage
  if (defenderTile?.terrain === "river" || defenderTile?.terrain === "ford") {
    dmg *= 1.35;
  }

  // Elevation advantage & stone wall LoS cover for ranged crossbows
  if (
    attackerTile &&
    defenderTile &&
    attackerTile.elevation > defenderTile.elevation
  ) {
    dmg *= 1.12;
  }
  if (
    battle.isSiege &&
    !battle.gateOpen &&
    attacker.troopType === "crossbow" &&
    attackerTile &&
    defenderTile &&
    attackerTile.elevation === 0 &&
    ((attacker.x < 9 && defender.x > 9) || (attacker.x > 9 && defender.x < 9))
  ) {
    dmg *= 0.55;
  }

  // Defender on high ground / wall gets cover unless scaling or confused
  if (
    (defenderTile?.terrain === "high_ground" || defenderTile?.terrain === "wall") &&
    !defender.scalingWall &&
    defender.confusedTurns <= 0
  ) {
    dmg *= 0.8;
  }

  // Forest ambush confusion (-50% defense => +50% damage taken) or scalingWall (-50% defense)
  if (defender.confusedTurns > 0) {
    dmg *= 1.5;
  }
  if (defender.scalingWall) {
    dmg *= 1.5;
  }

  if (defMorale < 35) {
    dmg *= 1.15;
  }

  const minFloor = Math.max(4, Math.min(15, Math.ceil(attacker.troops * 0.35)));
  return {
    damage: Math.max(minFloor, Math.round(dmg)),
    commanderAuraApplied,
    formationTag: formationMod.counterTag,
    bondKind: bondSupport.bondKind,
    bondSupport,
  };
}

function computeUnitDamage(
  state: WorldState,
  battle: BattleState,
  attacker: BattleUnit,
  defender: BattleUnit,
  attackerTile: BattleTile | null,
  defenderTile: BattleTile | null,
  didChargeMove = false
): number {
  return computeUnitDamageWithMeta(
    state,
    battle,
    attacker,
    defender,
    attackerTile,
    defenderTile,
    didChargeMove
  ).damage;
}

function computeMeleeCounterDamage(
  state: WorldState,
  battle: BattleState,
  attacker: BattleUnit,
  defender: BattleUnit,
  attackerTile: BattleTile | null,
  defenderTile: BattleTile | null,
  attackDamageDealt: number
): number {
  const atkDef = state.troopTypes[attacker.troopType];
  const defDef = state.troopTypes[defender.troopType];
  const atkRange = atkDef?.range ?? 1;
  const defRange = defDef?.range ?? 1;
  const dist = manhattan(attacker.x, attacker.y, defender.x, defender.y);

  // Ranged volleys, wiped targets, confused units, or wall-scaling climbers do not deal melee counter-strikes
  if (
    dist !== 1 ||
    atkRange > 1 ||
    defRange > 1 ||
    defender.confusedTurns > 0 ||
    defender.scalingWall
  ) {
    return 0;
  }
  const survivingTroops = defender.troops - attackDamageDealt;
  if (survivingTroops <= 0) {
    return 0;
  }

  const proxyDefender: BattleUnit = { ...defender, troops: survivingTroops };
  const rawRetaliation = computeUnitDamage(
    state,
    battle,
    proxyDefender,
    attacker,
    defenderTile,
    attackerTile,
    false
  );
  const counterScale = defDef?.strongAgainst.includes(attacker.troopType) ? 0.34 : 0.25;
  return Math.max(4, Math.round(rawRetaliation * counterScale));
}

export interface BattleAttackPreview extends BattlePreviewTacticalMeta {
  attackerId: string;
  attackerName: string;
  targetId: string;
  targetName: string;
  expectedLoss: number;
  minLoss: number;
  maxLoss: number;
  willWipe: boolean;
  counterDamage: number;
  isRanged: boolean;
  hasChargeBonus: boolean;
  hasRiverBonus: boolean;
  hasConfusionBonus: boolean;
  hasHighGroundCover: boolean;
}

export function previewBattleAttack(
  state: WorldState,
  attackerUnitId: string,
  targetX: number,
  targetY: number
): BattleAttackPreview | null {
  const battle = getActiveBattle(state);
  if (!battle || battle.outcome !== "ongoing") return null;
  const attacker = battle.units.find((u) => u.id === attackerUnitId && u.alive);
  if (!attacker || attacker.acted) return null;
  const defender = battle.units.find(
    (u) => u.alive && u.team !== attacker.team && !u.hidden && u.x === targetX && u.y === targetY
  );
  if (!defender) return null;

  const atkDef = state.troopTypes[attacker.troopType];
  const range = atkDef?.range ?? 1;
  const dist = Math.abs(attacker.x - defender.x) + Math.abs(attacker.y - defender.y);
  if (dist > range) return null;

  const atkTile = getBattleTile(battle, attacker.x, attacker.y);
  const defTile = getBattleTile(battle, defender.x, defender.y);
  const didChargeMove =
    attacker.troopType === "heavy_cavalry" &&
    ((attacker.moveStepsTaken ?? 0) >= 2 ||
      (attacker.moveStepsTaken === undefined && attacker.maxMove - attacker.moveBudget >= 2));
  const dmgInfo = computeUnitDamageWithMeta(
    state,
    battle,
    attacker,
    defender,
    atkTile,
    defTile,
    didChargeMove
  );
  const expectedLoss = dmgInfo.damage;
  const minFloor = Math.max(4, Math.min(15, Math.ceil(attacker.troops * 0.35)));
  const minLoss = Math.max(minFloor, Math.round(expectedLoss * 0.92));
  const maxLoss = Math.max(minFloor, Math.round(expectedLoss * 1.08));
  const counterDamage = computeMeleeCounterDamage(
    state,
    battle,
    attacker,
    defender,
    atkTile,
    defTile,
    expectedLoss
  );
  const defOpenTerrain =
    !defTile ||
    defTile.terrain === "plain" ||
    defTile.terrain === "camp" ||
    defTile.terrain === "scorched";

  const defDefPreview = state.troopTypes[defender.troopType];
  const defenderCountersCavalryPreview =
    Boolean(defDefPreview?.strongAgainst.includes("heavy_cavalry")) && defender.confusedTurns <= 0;

  return {
    attackerId: attacker.id,
    attackerName: attacker.name,
    targetId: defender.id,
    targetName: defender.name,
    expectedLoss,
    minLoss,
    maxLoss,
    willWipe: minLoss >= defender.troops,
    counterDamage,
    isRanged: range > 1,
    hasChargeBonus: Boolean(
      didChargeMove &&
        atkTile?.terrain === "plain" &&
        defOpenTerrain &&
        !defenderCountersCavalryPreview
    ),
    hasRiverBonus: defTile?.terrain === "river" || defTile?.terrain === "ford",
    hasConfusionBonus: defender.confusedTurns > 0 || defender.scalingWall,
    hasHighGroundCover:
      (defTile?.terrain === "high_ground" || defTile?.terrain === "wall") &&
      !defender.scalingWall &&
      defender.confusedTurns <= 0,
    commanderAuraApplied: dmgInfo.commanderAuraApplied,
    formationTag: dmgInfo.formationTag,
    bondKind: dmgInfo.bondKind,
  };
}

export function startBattle(
  state: WorldState,
  spec: BattleSpec,
  cont?: EventContinuation | null,
  rng?: DeterministicRNG,
  narrative: NarrativeProvider = defaultNarrativeProvider,
  options: StartBattleOptions = {}
): BattleState {
  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  const loc = state.locations[spec.locationId];
  const player = state.characters[state.playerCharId];
  const atkOrg = state.organizations[spec.attackerOrgId];
  const defOrg = state.organizations[spec.defenderOrgId];

  const playerTeam: "attacker" | "defender" =
    options.playerTeam ??
    (player?.orgId &&
    player.orgId === spec.defenderOrgId &&
    player.orgId !== spec.attackerOrgId
      ? "defender"
      : "attacker");

  const initialGateHp = spec.isSiege ? getInitialGateHpForLocation(state, spec.locationId) : 0;
  const locRegion = loc ? state.regions[loc.regionId] : undefined;
  const grid =
    options.customGrid ??
    buildDefaultGrid(
      spec.isSiege,
      initialGateHp || BATTLE_DEFAULT_GATE_HP,
      loc?.type,
      locRegion?.climateZone ?? loc?.regionId
    );
  const windDir: WindDirection =
    options.windDir ?? WIND_CYCLE[activeRng.int(0, WIND_CYCLE.length - 1)]!;

  const attackerCommanderId =
    spec.attackerCharId ??
    (playerTeam === "attacker" ? state.playerCharId : atkOrg?.leaderId ?? null);
  const defenderCommanderId =
    spec.defenderCharId ??
    (playerTeam === "defender" ? state.playerCharId : loc?.rulerCharId ?? defOrg?.leaderId ?? null);

  const playerCompChars = (state.playerCompanions ?? [])
    .map((id) => state.characters[id])
    .filter((c): c is Character => Boolean(c && c.alive));

  const atkOfficers = [
    ...(playerTeam === "attacker"
      ? playerCompChars.filter((c) => c.id !== attackerCommanderId)
      : []),
    ...Object.values(state.characters)
      .filter(
        (c) =>
          c.alive &&
          c.id !== attackerCommanderId &&
          c.orgId === spec.attackerOrgId &&
          !(playerTeam === "attacker" && playerCompChars.some((p) => p.id === c.id))
      )
      .sort((a, b) => b.stats.command - a.stats.command || a.id.localeCompare(b.id)),
  ];

  const defOfficers = [
    ...(playerTeam === "defender"
      ? playerCompChars.filter((c) => c.id !== defenderCommanderId)
      : []),
    ...Object.values(state.characters)
      .filter(
        (c) =>
          c.alive &&
          c.id !== defenderCommanderId &&
          c.orgId === spec.defenderOrgId &&
          !(playerTeam === "defender" && playerCompChars.some((p) => p.id === c.id))
      )
      .sort((a, b) => b.stats.command - a.stats.command || a.id.localeCompare(b.id)),
  ];

  const hadRealDefenderGarrison =
    Boolean(options.defenderStacks && options.defenderStacks.length > 0) ||
    Boolean(
      loc &&
        (loc.totalGarrison > 0 ||
          Object.values(loc.garrisonTroops).some((cnt) => typeof cnt === "number" && cnt > 0))
    );
  const attackerIsSyntheticFallback = !(options.attackerStacks && options.attackerStacks.length > 0);
  const atkStacks = options.attackerStacks ?? getDefaultAttackerStacks(state, spec);
  const defStacks = options.defenderStacks ?? getDefaultDefenderStacks(state, spec);

  const atkSpots = [
    { x: 2, y: 4 },
    { x: 2, y: 5 },
    { x: 1, y: 4 },
    { x: 2, y: 2 },
    { x: 3, y: 2 },
    { x: 1, y: 6 },
  ];
  const defSpots = spec.isSiege
    ? [
        { x: 10, y: 4 },
        { x: 10, y: 5 },
        { x: 9, y: 2 },
        { x: 9, y: 7 },
        { x: 11, y: 4 },
        { x: 11, y: 5 },
      ]
    : [
        { x: 11, y: 4 },
        { x: 11, y: 5 },
        { x: 12, y: 3 },
        { x: 11, y: 7 },
        { x: 12, y: 6 },
        { x: 10, y: 4 },
      ];

  const units: BattleUnit[] = [];
  for (let i = 0; i < atkStacks.length; i++) {
    const stack = atkStacks[i]!;
    const spot = atkSpots[i % atkSpots.length]!;
    const assignedChar =
      i === 0
        ? attackerCommanderId
          ? state.characters[attackerCommanderId]
          : undefined
        : atkOfficers[i - 1];
    units.push(
      buildBattleUnit(state, {
        id: `bat_atk_${i + 1}`,
        team: "attacker",
        isPlayerTeam: playerTeam === "attacker",
        char: assignedChar,
        fallbackName: atkOrg?.name ?? t("combat:battleSim.fallbackAttackerOrg"),
        stack,
        x: spot.x,
        y: spot.y,
        tile: grid[spot.y]?.[spot.x] ?? null,
      })
    );
  }

  for (let i = 0; i < defStacks.length; i++) {
    const stack = defStacks[i]!;
    const spot = defSpots[i % defSpots.length]!;
    const assignedChar =
      i === 0
        ? defenderCommanderId
          ? state.characters[defenderCommanderId]
          : undefined
        : defOfficers[i - 1];
    units.push(
      buildBattleUnit(state, {
        id: `bat_def_${i + 1}`,
        team: "defender",
        isPlayerTeam: playerTeam === "defender",
        char: assignedChar,
        fallbackName: defOrg?.name ?? t("combat:battleSim.fallbackDefenderOrg"),
        stack,
        x: spot.x,
        y: spot.y,
        tile: grid[spot.y]?.[spot.x] ?? null,
      })
    );
  }

  const openingLine = narrative.renderDispatch(
    "battle",
    "battle.opening",
    { location: loc?.name ?? t("combat:battleSim.fallbackField") },
    { state, speaker: player, location: loc, org: atkOrg }
  );

  const atkCmdChar = attackerCommanderId ? state.characters[attackerCommanderId] : undefined;
  const defCmdChar = defenderCommanderId ? state.characters[defenderCommanderId] : undefined;

  // Da Yin Tiger-Tally & Guard Accolade opening morale aura applies on real campaign battles
  // (skipped for synthetic explicit-stack Monte Carlo benchmarks unless applyCanonCommandAura is passed)
  const shouldApplyCanonCommandAura =
    options.applyCanonCommandAura === true ||
    (options.applyCanonCommandAura !== false &&
      !options.attackerStacks &&
      !options.defenderStacks);
  if (shouldApplyCanonCommandAura) {
    const atkOpeningMoraleBonus = attackerCommanderId
      ? getTigerTallyOpeningMoraleBonus(state, attackerCommanderId)
      : 0;
    const defOpeningMoraleBonus = defenderCommanderId
      ? getTigerTallyOpeningMoraleBonus(state, defenderCommanderId)
      : 0;
    if (atkOpeningMoraleBonus > 0) {
      for (const u of units) {
        if (u.team === "attacker") {
          u.morale = clamp(u.morale + atkOpeningMoraleBonus, 10, 100);
        }
      }
    }
    if (defOpeningMoraleBonus > 0) {
      for (const u of units) {
        if (u.team === "defender") {
          u.morale = clamp(u.morale + defOpeningMoraleBonus, 10, 100);
        }
      }
    }
  }

  const atkUnits = units.filter((u) => u.team === "attacker");
  const defUnits = units.filter((u) => u.team === "defender");
  const attackerFormation = chooseInitialFormation(state, atkUnits, atkCmdChar, spec.isSiege, false);
  const defenderFormation = chooseInitialFormation(state, defUnits, defCmdChar, spec.isSiege, true);

  const battle: BattleState = {
    battleType: spec.isSiege ? "siege" : "field",
    locationId: spec.locationId,
    isSiege: spec.isSiege,
    attackerOrgId: spec.attackerOrgId,
    defenderOrgId: spec.defenderOrgId,
    playerTeam,
    activeTeam: "attacker",
    turn: 1,
    maxTurns: BATTLE_MAX_TURNS,
    windDir,
    gateHp: initialGateHp,
    gateOpen: !spec.isSiege,
    attackerMorale: 85,
    defenderMorale: 85,
    attackerCommanderId,
    defenderCommanderId,
    attackerCommanderStatus: "active",
    defenderCommanderStatus: "active",
    enemyCommanderStatus: "active",
    deputyCharId:
      (playerTeam === "attacker" ? atkOfficers[0]?.id : defOfficers[0]?.id) ?? null,
    attackerSupplyCut: false,
    defenderSupplyCut: false,
    awaitingDuelCutIn: false,
    duelCutInContext: null,
    stratagemPoints: {
      attacker: computeInitialStratagemPoints(state, atkCmdChar),
      defender: computeInitialStratagemPoints(state, defCmdChar),
    },
    attackerFormation,
    defenderFormation,
    formationSwitchedThisTurn: false,
    parleyUsed: false,
    pendingParley: null,
    pendingAiDuelChallenge: null,
    aiDuelChallengeIssued: false,
    units,
    grid,
    logs: [openingLine],
    outcome: "ongoing",
    stagingLocationId: options.stagingLocationId,
    ...(!hadRealDefenderGarrison ? { defenderIsMilitiaFallback: true } : {}),
    ...(attackerIsSyntheticFallback ? { attackerIsSyntheticFallback: true } : {}),
    continuation: cont ?? null,
  };

  state.pendingBattle = battle;
  state.speed = "paused";
  state.autoPauseReason = "battle";
  state.rngState = activeRng.getState();

  return battle;
}

export function moveBattleUnit(
  state: WorldState,
  unitId: string,
  targetX: number,
  targetY: number,
  rng?: DeterministicRNG
): BattleActionResult {
  const battle = getActiveBattle(state);
  if (!battle || battle.outcome !== "ongoing") {
    return { ok: false, message: t("combat:battleSim.noActiveBattle") };
  }
  if (battle.awaitingDuelCutIn || battle.pendingParley) {
    return { ok: false, message: t("combat:battleSim.awaitingDuelMove") };
  }
  const unit = battle.units.find((u) => u.id === unitId && u.alive);
  if (!unit) {
    return { ok: false, message: t("combat:battleSim.invalidMoveUnit") };
  }
  if (!inBounds(targetX, targetY)) {
    return { ok: false, message: t("combat:battleSim.outOfBounds") };
  }
  if (unit.moveBudget <= 0) {
    return { ok: false, message: t("combat:battleSim.noMoveBudget", { name: unit.name }) };
  }

  const destTile = getBattleTile(battle, targetX, targetY);
  if (!destTile) {
    return { ok: false, message: t("combat:battleSim.invalidTile") };
  }

  const pathRes = findBattleMovePath(state, battle, unit, targetX, targetY);
  if (!pathRes || pathRes.path.length === 0) {
    return {
      ok: false,
      message: pathRes?.reason ?? t("combat:battleSim.pathBlocked"),
    };
  }

  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  let prevX = unit.x;
  let prevY = unit.y;
  let ambushTriggered = false;
  let ambushDamage = 0;
  let stepsMoved = 0;

  for (const step of pathRes.path) {
    const stepTile = getBattleTile(battle, step.x, step.y)!;
    const occupant = getUnitAt(battle, step.x, step.y);

    // Forest ambush trigger when stepping onto hidden enemy tile
    if (occupant && occupant.team !== unit.team && occupant.hidden) {
      occupant.hidden = false;
      unit.confusedTurns = Math.max(unit.confusedTurns, 2);
      unit.moveBudget = 0;
      unit.x = prevX;
      unit.y = prevY;

      const ambushDmg = Math.max(
        40,
        Math.round(
          computeUnitDamage(
            state,
            battle,
            occupant,
            unit,
            stepTile,
            getBattleTile(battle, prevX, prevY),
            false
          ) * 1.15
        )
      );
      occupant.ambushReady = false;
      unit.troops = Math.max(0, unit.troops - ambushDmg);
      ambushDamage = ambushDmg;
      ambushTriggered = true;
      if (unit.troops <= 0) {
        unit.alive = false;
      }
      battle.logs.push(
        t("combat:battleSim.ambushLog", {
          ambusher: occupant.name,
          victim: unit.name,
          damage: ambushDmg,
        })
      );
      break;
    }

    prevX = unit.x;
    prevY = unit.y;
    unit.x = step.x;
    unit.y = step.y;
    unit.moveBudget = Math.max(0, unit.moveBudget - 1);
    stepsMoved += 1;

    // Update wall / ladder scaling status
    if (stepTile.terrain === "wall") {
      unit.onWall = true;
      unit.scalingWall = Boolean(stepTile.ladderDeployed && unit.troopType !== "dead_squad");
    } else {
      unit.onWall = false;
      unit.scalingWall = false;
    }

    // Dead squad hides automatically upon entering forest
    if (unit.troopType === "dead_squad" && stepTile.terrain === "forest") {
      unit.hidden = true;
    } else if (unit.hidden && stepTile.terrain !== "forest") {
      unit.hidden = false;
      unit.ambushReady = false;
    }

    // Supply camp capture check
    if (
      stepTile.terrain === "camp" &&
      stepTile.campTeam &&
      stepTile.campTeam !== unit.team
    ) {
      stepTile.campCut = true;
      if (stepTile.campTeam === "attacker") {
        battle.attackerSupplyCut = true;
      } else {
        battle.defenderSupplyCut = true;
      }
      battle.logs.push(t("combat:battleSim.supplyCutLog", { name: unit.name }));
    }
  }

  if (stepsMoved > 0) {
    unit.moveStepsTaken = (unit.moveStepsTaken ?? 0) + stepsMoved;
  }

  const outcome = updateBattleOutcome(battle);
  state.rngState = activeRng.getState();

  if (ambushTriggered) {
    return {
      ok: true,
      message: t("combat:battleSim.ambushMsg", { name: unit.name }),
      troopsLost: ambushDamage,
      ambushTriggered: true,
      outcome,
    };
  }

  return {
    ok: true,
    message: t("combat:battleSim.movedMsg", { name: unit.name, x: unit.x + 1, y: unit.y + 1 }),
    outcome,
  };
}

export function attackBattleUnit(
  state: WorldState,
  attackerId: string,
  targetX: number,
  targetY: number,
  rng?: DeterministicRNG
): BattleActionResult {
  const battle = getActiveBattle(state);
  if (!battle || battle.outcome !== "ongoing") {
    return { ok: false, message: t("combat:battleSim.noActiveBattle") };
  }
  if (battle.awaitingDuelCutIn || battle.pendingParley) {
    return { ok: false, message: t("combat:battleSim.awaitingDuelAttack") };
  }

  const attacker = battle.units.find((u) => u.id === attackerId && u.alive);
  if (!attacker) {
    return { ok: false, message: t("combat:battleSim.invalidAttacker") };
  }
  if (attacker.acted) {
    return { ok: false, message: t("combat:battleSim.alreadyAttacked", { name: attacker.name }) };
  }
  if (!inBounds(targetX, targetY)) {
    return { ok: false, message: t("combat:battleSim.targetOutOfBounds") };
  }

  const defender = getUnitAt(battle, targetX, targetY);
  if (!defender || defender.team === attacker.team) {
    return { ok: false, message: t("combat:battleSim.noEnemyAtTile") };
  }

  const atkDef = state.troopTypes[attacker.troopType];
  const maxRange = atkDef?.range ?? 1;
  const dist = manhattan(attacker.x, attacker.y, targetX, targetY);
  if (dist > maxRange) {
    return {
      ok: false,
      message: t("combat:battleSim.outOfRange", { dist, maxRange }),
    };
  }

  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  const attackerTile = getBattleTile(battle, attacker.x, attacker.y);
  const defenderTile = getBattleTile(battle, defender.x, defender.y);

  // Attacking reveals hidden unit
  attacker.hidden = false;
  if (defender.hidden) {
    defender.hidden = false;
  }

  const didChargeMove =
    attacker.troopType === "heavy_cavalry" &&
    ((attacker.moveStepsTaken ?? 0) >= 2 ||
      (attacker.moveStepsTaken === undefined && attacker.maxMove - attacker.moveBudget >= 2));
  const wasAmbushReady = Boolean(attacker.ambushReady);
  const variance = 0.92 + activeRng.next() * 0.16;
  const minFloor = Math.max(4, Math.min(15, Math.ceil(attacker.troops * 0.35)));
  const dmgInfo = computeUnitDamageWithMeta(
    state,
    battle,
    attacker,
    defender,
    attackerTile,
    defenderTile,
    didChargeMove
  );
  const baseExpectedDmg = dmgInfo.damage;
  const dmg = Math.max(minFloor, Math.round(baseExpectedDmg * variance));
  attacker.ambushReady = false;
  if (wasAmbushReady && defender.troops - dmg > 0) {
    defender.confusedTurns = Math.max(defender.confusedTurns, 1);
  }

  defender.troops = Math.max(0, defender.troops - dmg);
  attacker.acted = true;
  attacker.moveBudget = 0;

  if (
    dmgInfo.bondSupport.pincerAtkMult > 1 &&
    dmgInfo.bondSupport.bondKind &&
    dmgInfo.bondSupport.pincerPartnerName
  ) {
    battle.logs.push(
      t("sim:bond_combat.pincer_log", {
        attacker: attacker.name,
        partner: dmgInfo.bondSupport.pincerPartnerName,
        bond: t(`sim:bond_combat.${dmgInfo.bondSupport.bondKind}`),
        pct: Math.round((dmgInfo.bondSupport.pincerAtkMult - 1) * 100),
      })
    );
  }

  const atkOfficer = attacker.charId ? state.characters[attacker.charId] : undefined;
  const martialMoraleShock =
    (atkDef?.range ?? 1) === 1 &&
    atkOfficer &&
    getEffectiveStats(state, atkOfficer).martial >= 85
      ? 2
      : 0;

  // Evaluate melee clash retaliation strictly from actual post-roll surviving troops
  const baseCounterExpected =
    defender.troops > 0
      ? computeMeleeCounterDamage(
          state,
          battle,
          attacker,
          defender,
          attackerTile,
          defenderTile,
          0
        )
      : 0;
  let counterLoss = 0;
  if (defender.troops > 0 && baseCounterExpected > 0) {
    counterLoss = Math.max(4, Math.round(baseCounterExpected * variance));
    attacker.troops = Math.max(0, attacker.troops - counterLoss);
    if (
      dmgInfo.bondSupport.counterGuardMult < 1 &&
      dmgInfo.bondSupport.counterGuardPartnerName
    ) {
      battle.logs.push(
        t("sim:bond_combat.guard_log", {
          partner: dmgInfo.bondSupport.counterGuardPartnerName,
          defender: attacker.name,
        })
      );
    }
    if (attacker.troops <= 0) {
      attacker.alive = false;
      const atkTeamMax = Math.max(
        100,
        battle.units
          .filter((u) => u.team === attacker.team)
          .reduce((s, u) => s + u.maxTroops, 0)
      );
      const counterWipeLoss = clamp(
        Math.round(5 + 15 * (attacker.maxTroops / atkTeamMax)),
        5,
        16
      );
      if (attacker.team === "attacker") {
        battle.attackerMorale = clamp(battle.attackerMorale - counterWipeLoss, 0, 100);
      } else {
        battle.defenderMorale = clamp(battle.defenderMorale - counterWipeLoss, 0, 100);
      }
    }
  }

  if (defender.troops <= 0) {
    defender.alive = false;
    const defTeamMax = Math.max(
      100,
      battle.units
        .filter((u) => u.team === defender.team)
        .reduce((s, u) => s + u.maxTroops, 0)
    );
    const wipeMoraleLoss =
      clamp(Math.round(6 + 18 * (defender.maxTroops / defTeamMax)), 6, 20) +
      martialMoraleShock;
    if (defender.team === "attacker") {
      battle.attackerMorale = clamp(battle.attackerMorale - wipeMoraleLoss, 0, 100);
    } else {
      battle.defenderMorale = clamp(battle.defenderMorale - wipeMoraleLoss, 0, 100);
    }
    battle.logs.push(
      t("combat:battleSim.unitRoutedLog", {
        attacker: attacker.name,
        defender: defender.name,
      })
    );
    if (dmgInfo.bondSupport.killRallyMorale > 0) {
      if (battle.bondRallyTurn !== battle.turn) {
        battle.bondRallyTurn = battle.turn;
        battle.bondRallyAttacker = 0;
        battle.bondRallyDefender = 0;
      }
      const alreadyGained =
        attacker.team === "attacker"
          ? battle.bondRallyAttacker ?? 0
          : battle.bondRallyDefender ?? 0;
      const rallyAllowance = Math.max(0, BOND_RALLY_TURN_CAP - alreadyGained);
      const actualRally = Math.min(dmgInfo.bondSupport.killRallyMorale, rallyAllowance);
      if (actualRally > 0) {
        if (attacker.team === "attacker") {
          battle.bondRallyAttacker = alreadyGained + actualRally;
          battle.attackerMorale = clamp(battle.attackerMorale + actualRally, 0, 100);
        } else {
          battle.bondRallyDefender = alreadyGained + actualRally;
          battle.defenderMorale = clamp(battle.defenderMorale + actualRally, 0, 100);
        }
        battle.logs.push(
          t("sim:bond_combat.rally_log", {
            attacker: attacker.name,
            morale: actualRally,
          })
        );
      }
    }
  } else {
    const moraleHit =
      Math.max(2, Math.round((dmg / Math.max(100, defender.maxTroops)) * 12)) +
      (martialMoraleShock > 0 ? 1 : 0);
    if (defender.team === "attacker") {
      battle.attackerMorale = clamp(battle.attackerMorale - moraleHit, 0, 100);
    } else {
      battle.defenderMorale = clamp(battle.defenderMorale - moraleHit, 0, 100);
    }
    battle.logs.push(
      t("combat:battleSim.attackHitLog", {
        attacker: attacker.name,
        defender: defender.name,
        damage: dmg,
      })
    );
  }

  const outcome = updateBattleOutcome(battle);
  state.rngState = activeRng.getState();

  return {
    ok: true,
    message: t("combat:battleSim.attackHitMsg", {
      attacker: attacker.name,
      defender: defender.name,
      damage: dmg,
    }),
    damageDealt: dmg,
    troopsLost: dmg,
    counterDamageTaken: counterLoss,
    outcome,
  };
}

export function ramGate(
  state: WorldState,
  unitId: string,
  gateX?: number,
  gateY?: number
): BattleActionResult {
  const battle = getActiveBattle(state);
  if (!battle || battle.outcome !== "ongoing") {
    return { ok: false, message: t("combat:battleSim.noActiveBattle") };
  }
  const unit = battle.units.find((u) => u.id === unitId && u.alive);
  if (!unit) {
    return { ok: false, message: t("combat:battleSim.invalidRamUnit") };
  }
  if (unit.acted) {
    return { ok: false, message: t("combat:battleSim.unitAlreadyActed", { name: unit.name }) };
  }

  const troopDef = state.troopTypes[unit.troopType];
  const canOperate = troopDef
    ? Boolean(troopDef.canOperateRam)
    : unit.troopType === "sword_shield";
  if (!canOperate) {
    return { ok: false, message: t("combat:battleSim.cannotOperateRam") };
  }

  // Locate target gate tile adjacent to unit
  let gateTile: BattleTile | null = null;
  if (gateX !== undefined && gateY !== undefined) {
    const candidate = getBattleTile(battle, gateX, gateY);
    if (candidate?.terrain === "gate" && manhattan(unit.x, unit.y, candidate.x, candidate.y) <= 1) {
      gateTile = candidate;
    }
  } else {
    for (let y = 0; y < BATTLE_GRID_HEIGHT && !gateTile; y++) {
      for (let x = 0; x < BATTLE_GRID_WIDTH; x++) {
        const t = battle.grid[y]![x]!;
        if (t.terrain === "gate" && manhattan(unit.x, unit.y, x, y) <= 1) {
          gateTile = t;
          break;
        }
      }
    }
  }

  if (!gateTile) {
    return { ok: false, message: t("combat:battleSim.mustBeAdjacentGate") };
  }
  if (battle.gateOpen || battle.gateHp <= 0) {
    return { ok: false, message: t("combat:battleSim.gateAlreadyOpen") };
  }

  const baseRamDmg = troopDef?.canOperateRam || unit.troopType === "sword_shield" ? 120 : 90;
  const troopScale = clamp(0.65 + (unit.troops / Math.max(100, unit.maxTroops)) * 0.5, 0.5, 1.3);
  const dmg = Math.round(baseRamDmg * troopScale);

  battle.gateHp = Math.max(0, battle.gateHp - dmg);
  for (const row of battle.grid) {
    for (const tile of row) {
      if (tile.terrain === "gate") {
        tile.gateHp = battle.gateHp;
        if (battle.gateHp <= 0) {
          tile.gateOpen = true;
        }
      }
    }
  }

  unit.acted = true;
  if (battle.gateHp <= 0) {
    battle.gateOpen = true;
    battle.defenderMorale = clamp(battle.defenderMorale - 12, 0, 100);
    battle.logs.push(t("combat:battleSim.gateBreachedLog", { name: unit.name }));
  } else {
    battle.logs.push(
      t("combat:battleSim.gateRammedLog", { name: unit.name, gateHp: battle.gateHp })
    );
  }

  const outcome = updateBattleOutcome(battle);
  return {
    ok: true,
    message: battle.gateOpen
      ? t("combat:battleSim.gateBreachedMsg")
      : t("combat:battleSim.gateRammedMsg", { gateHp: battle.gateHp }),
    damageDealt: dmg,
    gateHp: battle.gateHp,
    gateOpen: battle.gateOpen,
    outcome,
  };
}

export function deployLadder(
  state: WorldState,
  unitId: string,
  wallX?: number,
  wallY?: number
): BattleActionResult {
  const battle = getActiveBattle(state);
  if (!battle || battle.outcome !== "ongoing") {
    return { ok: false, message: t("combat:battleSim.noActiveBattle") };
  }
  const unit = battle.units.find((u) => u.id === unitId && u.alive);
  if (!unit) {
    return { ok: false, message: t("combat:battleSim.invalidUnit") };
  }
  if (unit.acted) {
    return { ok: false, message: t("combat:battleSim.unitAlreadyActed", { name: unit.name }) };
  }

  const troopDef = state.troopTypes[unit.troopType];
  const canDeploy = troopDef
    ? Boolean(troopDef.canDeployLadder)
    : unit.troopType === "halberd";
  if (!canDeploy) {
    return { ok: false, message: t("combat:battleSim.cannotDeployLadder") };
  }

  let wallTile: BattleTile | null = null;
  if (wallX !== undefined && wallY !== undefined) {
    const t = getBattleTile(battle, wallX, wallY);
    if (t?.terrain === "wall" && manhattan(unit.x, unit.y, t.x, t.y) <= 2) {
      wallTile = t;
    }
  } else {
    for (let y = 0; y < BATTLE_GRID_HEIGHT && !wallTile; y++) {
      for (let x = 0; x < BATTLE_GRID_WIDTH; x++) {
        const t = battle.grid[y]![x]!;
        if (t.terrain === "wall" && !t.ladderDeployed && manhattan(unit.x, unit.y, x, y) <= 2) {
          wallTile = t;
          break;
        }
      }
    }
  }

  if (!wallTile) {
    return { ok: false, message: t("combat:battleSim.mustBeNearWall") };
  }

  wallTile.ladderDeployed = true;
  unit.acted = true;
  battle.logs.push(
    t("combat:battleSim.ladderDeployedLog", {
      name: unit.name,
      x: wallTile.x,
      y: wallTile.y,
    })
  );

  return {
    ok: true,
    message: t("combat:battleSim.ladderDeployedMsg", { x: wallTile.x, y: wallTile.y }),
    outcome: battle.outcome,
  };
}

export function openGateFromInside(
  state: WorldState,
  unitId: string
): BattleActionResult {
  const battle = getActiveBattle(state);
  if (!battle || battle.outcome !== "ongoing") {
    return { ok: false, message: t("combat:battleSim.noActiveBattle") };
  }
  if (!battle.isSiege || battle.gateOpen || battle.awaitingDuelCutIn) {
    return { ok: false, message: t("combat:battleSim.noActiveBattle") };
  }
  const unit = battle.units.find((u) => u.id === unitId && u.alive);
  if (!unit) {
    return { ok: false, message: t("combat:battleSim.invalidDeadSquad") };
  }
  if (unit.team !== "attacker" || unit.acted || battle.activeTeam !== unit.team) {
    return { ok: false, message: t("combat:battleSim.onlyDeadSquadOpenGate") };
  }
  const troopDef = state.troopTypes[unit.troopType];
  if (!troopDef?.canScaleWalls && unit.troopType !== "dead_squad") {
    return { ok: false, message: t("combat:battleSim.onlyDeadSquadOpenGate") };
  }

  // Must be on/past wall line (x >= 9) and near a gate tile
  let nearGate = false;
  for (let y = 0; y < BATTLE_GRID_HEIGHT; y++) {
    for (let x = 0; x < BATTLE_GRID_WIDTH; x++) {
      const t = battle.grid[y]![x]!;
      if (t.terrain === "gate" && manhattan(unit.x, unit.y, x, y) <= 2) {
        nearGate = true;
      }
    }
  }
  if (!nearGate || unit.x < 9) {
    return { ok: false, message: t("combat:battleSim.mustScaleNearGate") };
  }

  if (isHalberdBlockingDeadSquad(battle, unit, unit.x, unit.y)) {
    return { ok: false, message: t("combat:battleSim.halberdBlocksOpenGate") };
  }

  const spCost = getStratagemCost(state, "stealth_open_gate", 25);
  const availSp = battle.stratagemPoints?.[unit.team] ?? 60;
  if (availSp < spCost) {
    return {
      ok: false,
      message: t("combat:battleSim.insufficientStratagemPoints", {
        current: availSp,
        cost: spCost,
      }),
    };
  }
  battle.stratagemPoints[unit.team] = Math.max(0, availSp - spCost);

  battle.gateHp = 0;
  battle.gateOpen = true;
  for (const row of battle.grid) {
    for (const tile of row) {
      if (tile.terrain === "gate") {
        tile.gateHp = 0;
        tile.gateOpen = true;
      }
    }
  }
  unit.acted = true;
  unit.moveBudget = 0;
  battle.defenderMorale = clamp(battle.defenderMorale - 15, 0, 100);
  battle.logs.push(t("combat:battleSim.gateOpenedInsideLog", { name: unit.name }));

  const outcome = updateBattleOutcome(battle);
  return {
    ok: true,
    message: t("combat:battleSim.gateOpenedInsideMsg"),
    gateHp: 0,
    gateOpen: true,
    outcome,
  };
}

export function fireAttack(
  state: WorldState,
  attackerUnitId: string,
  targetX: number,
  targetY: number,
  rng?: DeterministicRNG
): BattleActionResult {
  const battle = getActiveBattle(state);
  if (!battle || battle.outcome !== "ongoing") {
    return { ok: false, message: t("combat:battleSim.noActiveBattle") };
  }
  const unit = battle.units.find((u) => u.id === attackerUnitId && u.alive);
  if (!unit) {
    return { ok: false, message: t("combat:battleSim.invalidFireUnit") };
  }
  if (unit.acted) {
    return { ok: false, message: t("combat:battleSim.unitAlreadyActed", { name: unit.name }) };
  }
  if ((unit.fireCooldownTurns ?? 0) > 0) {
    return {
      ok: false,
      message: t("combat:battleSim.fireCooldownActive", {
        name: unit.name,
        turns: unit.fireCooldownTurns,
      }),
    };
  }
  const troopDef = state.troopTypes[unit.troopType];
  const canCastFire = (troopDef?.range ?? 1) >= 2 || Boolean(unit.charId);
  if (!canCastFire) {
    return { ok: false, message: t("combat:battleSim.cannotCastFireTroop") };
  }
  if (!inBounds(targetX, targetY)) {
    return { ok: false, message: t("combat:battleSim.fireOutOfBounds") };
  }
  const teamCommanderId =
    unit.team === "attacker" ? battle.attackerCommanderId : battle.defenderCommanderId;
  const maxFireRange =
    (troopDef?.range ?? 1) >= 2 || (Boolean(unit.charId) && unit.charId === teamCommanderId)
      ? 4
      : 2;
  if (manhattan(unit.x, unit.y, targetX, targetY) > maxFireRange) {
    return {
      ok: false,
      message: t(
        maxFireRange < 4 ? "combat:battleSim.fireTooFarShort" : "combat:battleSim.fireTooFar"
      ),
    };
  }

  const fireCost = getStratagemCost(state, "ignite_wind", 20);
  const availSp = battle.stratagemPoints?.[unit.team] ?? 60;
  if (unit.fireCastTurn !== battle.turn) {
    if (availSp < fireCost) {
      return {
        ok: false,
        message: t("combat:battleSim.insufficientStratagemPoints", {
          current: availSp,
          cost: fireCost,
        }),
      };
    }
    battle.stratagemPoints[unit.team] = Math.max(0, availSp - fireCost);
    unit.fireCastTurn = battle.turn;
  }

  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  const isSummerRain = state.season === "summer";
  const maxFireTurns = isSummerRain ? BATTLE_SUMMER_FIRE_TURNS : BATTLE_MAX_FIRE_TURNS;
  const rainMult = isSummerRain
    ? state.seasonalParams.summer.fireSpreadMultiplier || BATTLE_SUMMER_IGNITE_CHANCE
    : 1.0;

  const candidates = getFireSpreadCandidates(battle, targetX, targetY);

  let ignitedTiles = 0;
  for (const c of candidates) {
    const tile = getBattleTile(battle, c.x, c.y);
    if (!tile) continue;

    const chance = clamp(c.baseChance * rainMult, 0, 1);
    if (activeRng.next() < chance) {
      tile.fireTurnsRemaining = Math.min(
        maxFireTurns,
        Math.max(tile.fireTurnsRemaining, maxFireTurns)
      );
      ignitedTiles += 1;
    }
  }

  unit.acted = true;
  if (ignitedTiles > 0) {
    battle.logs.push(
      isSummerRain
        ? t("combat:battleSim.fireSummerIgniteLog", { name: unit.name, count: ignitedTiles })
        : t("combat:battleSim.fireWindIgniteLog", {
            name: unit.name,
            wind: t(`combat:shared.windShort.${battle.windDir}`),
            count: ignitedTiles,
          })
    );
  } else {
    battle.logs.push(
      isSummerRain
        ? t("combat:battleSim.fireSummerFailLog", { name: unit.name })
        : t("combat:battleSim.fireFailLog", { name: unit.name })
    );
  }

  state.rngState = activeRng.getState();
  return {
    ok: true,
    message:
      ignitedTiles > 0
        ? t("combat:battleSim.fireIgniteMsg", { count: ignitedTiles })
        : t("combat:battleSim.fireFailMsg"),
    ignitedTiles,
    outcome: battle.outcome,
  };
}

export function castForestAmbush(
  state: WorldState,
  unitId: string
): BattleActionResult {
  const battle = getActiveBattle(state);
  if (!battle || battle.outcome !== "ongoing") {
    return { ok: false, message: t("combat:battleSim.noActiveBattle") };
  }
  if (battle.awaitingDuelCutIn || battle.pendingParley) {
    return { ok: false, message: t("combat:battleSim.awaitingDuelAttack") };
  }
  const unit = battle.units.find((u) => u.id === unitId && u.alive);
  if (!unit) {
    return { ok: false, message: t("combat:battleSim.invalidUnit") };
  }
  if (unit.acted) {
    return { ok: false, message: t("combat:battleSim.unitAlreadyActed", { name: unit.name }) };
  }
  const tile = getBattleTile(battle, unit.x, unit.y);
  if (tile?.terrain !== "forest" || unit.troopType === "heavy_cavalry") {
    return { ok: false, message: t("combat:battleSim.ambushNeedForest") };
  }
  if (unit.ambushReady) {
    return {
      ok: false,
      message: t("combat:battleSim.ambushAlreadyReady", { name: unit.name }),
    };
  }
  const spCost = getStratagemCost(state, "ambush_confuse", 15);
  const availSp = battle.stratagemPoints?.[unit.team] ?? 60;
  if (availSp < spCost) {
    return {
      ok: false,
      message: t("combat:battleSim.insufficientStratagemPoints", {
        current: availSp,
        cost: spCost,
      }),
    };
  }

  battle.stratagemPoints[unit.team] = Math.max(0, availSp - spCost);
  unit.hidden = true;
  unit.ambushReady = true;
  unit.acted = true;
  unit.moveBudget = 0;
  battle.logs.push(t("combat:battleSim.ambushSetLog", { name: unit.name }));
  return {
    ok: true,
    message: t("combat:battleSim.ambushSetMsg", { name: unit.name }),
    outcome: battle.outcome,
  };
}

export function castHalfFordStrike(
  state: WorldState,
  casterUnitId: string,
  targetUnitId?: string,
  rng?: DeterministicRNG
): BattleActionResult {
  const battle = getActiveBattle(state);
  if (!battle || battle.outcome !== "ongoing") {
    return { ok: false, message: t("combat:battleSim.noActiveBattle") };
  }
  if (battle.awaitingDuelCutIn || battle.pendingParley) {
    return { ok: false, message: t("combat:battleSim.awaitingDuelAttack") };
  }
  const caster = battle.units.find((u) => u.id === casterUnitId && u.alive);
  if (!caster) {
    return { ok: false, message: t("combat:battleSim.invalidUnit") };
  }
  if (caster.acted) {
    return {
      ok: false,
      message: t("combat:battleSim.unitAlreadyActed", { name: caster.name }),
    };
  }

  const fordEnemies = battle.units
    .filter((u) => {
      if (!u.alive || u.team === caster.team || u.hidden) return false;
      if (targetUnitId && u.id !== targetUnitId) return false;
      if (manhattan(caster.x, caster.y, u.x, u.y) > 3) return false;
      const tTile = getBattleTile(battle, u.x, u.y);
      return tTile?.terrain === "ford" || tTile?.terrain === "river";
    })
    .sort(
      (a, b) =>
        manhattan(caster.x, caster.y, a.x, a.y) -
        manhattan(caster.x, caster.y, b.x, b.y)
    );
  const target = fordEnemies[0];
  if (!target) {
    return { ok: false, message: t("combat:battleSim.halfFordNoTarget") };
  }

  const spCost = getStratagemCost(state, "ford_strike", 18);
  const availSp = battle.stratagemPoints?.[caster.team] ?? 60;
  if (availSp < spCost) {
    return {
      ok: false,
      message: t("combat:battleSim.insufficientStratagemPoints", {
        current: availSp,
        cost: spCost,
      }),
    };
  }

  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  battle.stratagemPoints[caster.team] = Math.max(0, availSp - spCost);
  caster.hidden = false;
  const casterTile = getBattleTile(battle, caster.x, caster.y);
  const targetTile = getBattleTile(battle, target.x, target.y);
  const variance = 0.94 + activeRng.next() * 0.12;
  const dmg = Math.max(
    25,
    Math.round(
      computeUnitDamage(state, battle, caster, target, casterTile, targetTile, false) *
        0.95 *
        variance
    )
  );
  caster.ambushReady = false;
  target.troops = Math.max(0, target.troops - dmg);
  target.confusedTurns = Math.max(target.confusedTurns, 1);
  caster.acted = true;
  caster.moveBudget = 0;

  if (target.troops <= 0) {
    target.alive = false;
  }
  if (target.team === "attacker") {
    battle.attackerMorale = clamp(battle.attackerMorale - 6, 0, 100);
  } else {
    battle.defenderMorale = clamp(battle.defenderMorale - 6, 0, 100);
  }

  battle.logs.push(
    t("combat:battleSim.halfFordStrikeLog", {
      caster: caster.name,
      target: target.name,
      damage: dmg,
    })
  );
  const outcome = updateBattleOutcome(battle);
  state.rngState = activeRng.getState();
  return {
    ok: true,
    message: t("combat:battleSim.halfFordStrikeMsg", {
      target: target.name,
      damage: dmg,
    }),
    damageDealt: dmg,
    troopsLost: dmg,
    outcome,
  };
}

export function castNightSupplyRaid(
  state: WorldState,
  raiderUnitId: string
): BattleActionResult {
  const battle = getActiveBattle(state);
  if (!battle || battle.outcome !== "ongoing") {
    return { ok: false, message: t("combat:battleSim.noActiveBattle") };
  }
  if (battle.awaitingDuelCutIn || battle.pendingParley) {
    return { ok: false, message: t("combat:battleSim.awaitingDuelAttack") };
  }
  const raider = battle.units.find((u) => u.id === raiderUnitId && u.alive);
  if (!raider) {
    return { ok: false, message: t("combat:battleSim.invalidUnit") };
  }
  if (raider.acted) {
    return {
      ok: false,
      message: t("combat:battleSim.unitAlreadyActed", { name: raider.name }),
    };
  }
  if (raider.troopType !== "dead_squad" && raider.troopType !== "heavy_cavalry") {
    return { ok: false, message: t("combat:battleSim.supplyRaidNeedRaider") };
  }

  const enemySupplyCut =
    raider.team === "attacker" ? battle.defenderSupplyCut : battle.attackerSupplyCut;
  if (enemySupplyCut) {
    return { ok: false, message: t("combat:battleSim.supplyRaidAlreadyCut") };
  }

  const enemyCamps: BattleTile[] = [];
  for (let y = 0; y < BATTLE_GRID_HEIGHT; y++) {
    for (let x = 0; x < BATTLE_GRID_WIDTH; x++) {
      const tile = battle.grid[y]![x]!;
      if (tile.terrain === "camp" && tile.campTeam && tile.campTeam !== raider.team) {
        enemyCamps.push(tile);
      }
    }
  }
  const nearCamp =
    enemyCamps.length > 0
      ? enemyCamps.some((c) => manhattan(raider.x, raider.y, c.x, c.y) <= 2)
      : raider.team === "attacker"
      ? raider.x >= 11
      : raider.x <= 2;
  if (!nearCamp) {
    return { ok: false, message: t("combat:battleSim.supplyRaidTooFar") };
  }

  const spCost = getStratagemCost(state, "cut_supply", 25);
  const availSp = battle.stratagemPoints?.[raider.team] ?? 60;
  if (availSp < spCost) {
    return {
      ok: false,
      message: t("combat:battleSim.insufficientStratagemPoints", {
        current: availSp,
        cost: spCost,
      }),
    };
  }

  battle.stratagemPoints[raider.team] = Math.max(0, availSp - spCost);
  for (const camp of enemyCamps) {
    camp.campCut = true;
  }
  if (raider.team === "attacker") {
    battle.defenderSupplyCut = true;
    battle.defenderMorale = clamp(battle.defenderMorale - 10, 0, 100);
  } else {
    battle.attackerSupplyCut = true;
    battle.attackerMorale = clamp(battle.attackerMorale - 10, 0, 100);
  }
  raider.acted = true;
  raider.moveBudget = 0;
  battle.logs.push(t("combat:battleSim.nightSupplyRaidLog", { name: raider.name }));
  const outcome = updateBattleOutcome(battle);
  return {
    ok: true,
    message: t("combat:battleSim.nightSupplyRaidMsg", { name: raider.name }),
    outcome,
  };
}

function tickBattleFireAndSupply(
  state: WorldState,
  battle: BattleState,
  rng: DeterministicRNG
): void {
  // 1. Active fire tiles burn units (0.5x on stone walls; team fire morale shock capped at 16/turn)
  let atkFireMoraleLost = 0;
  let defFireMoraleLost = 0;
  const maxTeamFireMoraleLoss = BATTLE_FIRE_MORALE_LOSS * 2;

  for (let y = 0; y < BATTLE_GRID_HEIGHT; y++) {
    for (let x = 0; x < BATTLE_GRID_WIDTH; x++) {
      const tile = battle.grid[y]![x]!;
      if (tile.fireTurnsRemaining > 0) {
        const unit = getUnitAt(battle, x, y);
        if (unit) {
          const wallMitigation = tile.terrain === "wall" ? 0.5 : 1.0;
          const loss = Math.max(
            1,
            Math.round(unit.maxTroops * BATTLE_FIRE_TROOP_ATTRITION_RATE * wallMitigation)
          );
          unit.troops = Math.max(0, unit.troops - loss);
          let appliedMoraleLoss = 0;
          if (unit.team === "attacker") {
            appliedMoraleLoss = Math.min(
              BATTLE_FIRE_MORALE_LOSS,
              Math.max(0, maxTeamFireMoraleLoss - atkFireMoraleLost)
            );
            atkFireMoraleLost += appliedMoraleLoss;
            battle.attackerMorale = clamp(battle.attackerMorale - appliedMoraleLoss, 0, 100);
          } else {
            appliedMoraleLoss = Math.min(
              BATTLE_FIRE_MORALE_LOSS,
              Math.max(0, maxTeamFireMoraleLoss - defFireMoraleLost)
            );
            defFireMoraleLost += appliedMoraleLoss;
            battle.defenderMorale = clamp(battle.defenderMorale - appliedMoraleLoss, 0, 100);
          }
          if (unit.troops <= 0) {
            unit.alive = false;
          }
          battle.logs.push(
            t("combat:battleSim.fireBurnTickLog", {
              name: unit.name,
              loss,
              moraleLoss: appliedMoraleLoss,
            })
          );
        }

        tile.fireTurnsRemaining -= 1;
        if (tile.fireTurnsRemaining <= 0) {
          tile.fireTurnsRemaining = 0;
          tile.scorched = true;
          tile.terrain = "scorched";
        }
      }
    }
  }

  // 2. Supply line cut morale drain (-12 per turn, reduced by Transport Commissioner / Caravan Warden)
  if (battle.attackerSupplyCut) {
    const atkSupplyReduction = getTeamOfficeModifierPct(
      state,
      battle.attackerOrgId,
      battle.attackerCommanderId,
      "campaignSupplyBurnReductionPct"
    );
    const atkSupplyLoss = Math.max(
      1,
      Math.round(BATTLE_SUPPLY_CUT_MORALE_LOSS * (1 - atkSupplyReduction))
    );
    battle.attackerMorale = clamp(
      battle.attackerMorale - atkSupplyLoss,
      0,
      100
    );
    battle.logs.push(
      t("combat:battleSim.attackerSupplyCutLog", {
        moraleLoss: atkSupplyLoss,
      })
    );
  }
  if (battle.defenderSupplyCut) {
    const defSupplyReduction = getTeamOfficeModifierPct(
      state,
      battle.defenderOrgId,
      battle.defenderCommanderId,
      "campaignSupplyBurnReductionPct"
    );
    const defSupplyLoss = Math.max(
      1,
      Math.round(BATTLE_SUPPLY_CUT_MORALE_LOSS * (1 - defSupplyReduction))
    );
    battle.defenderMorale = clamp(
      battle.defenderMorale - defSupplyLoss,
      0,
      100
    );
    battle.logs.push(
      t("combat:battleSim.defenderSupplyCutLog", {
        moraleLoss: defSupplyLoss,
      })
    );
  }

  // 3. Decrement confusion status on units
  for (const u of battle.units) {
    if (u.alive && u.confusedTurns > 0) {
      u.confusedTurns -= 1;
    }
  }

  // 4. Advance round and shift wind every 3 turns
  battle.turn += 1;
  if (battle.turn > 1 && (battle.turn - 1) % 3 === 0) {
    const idx = WIND_CYCLE.indexOf(battle.windDir);
    const shift = rng.int(1, 3);
    battle.windDir = WIND_CYCLE[(idx + shift) % WIND_CYCLE.length]!;
    battle.logs.push(
      t("combat:battleSim.windShiftLog", {
        wind: t(`combat:shared.windShort.${battle.windDir}`),
      })
    );
  }
}

export function endBattlePlayerTurn(
  state: WorldState,
  rng?: DeterministicRNG
): BattleActionResult {
  const battle = getActiveBattle(state);
  if (!battle || battle.outcome !== "ongoing") {
    return { ok: false, message: t("combat:battleSim.noActiveBattle") };
  }
  const activeRng = rng ?? new DeterministicRNG(state.rngState);

  const aiTeam = battle.playerTeam === "attacker" ? "defender" : "attacker";
  battle.activeTeam = aiTeam;
  battle.formationSwitchedThisTurn = false;
  battle.stratagemPoints[aiTeam] = clamp(
    (battle.stratagemPoints[aiTeam] ?? 50) + computeTurnStratagemRegen(state, battle, aiTeam),
    0,
    100
  );
  for (const u of battle.units) {
    if (u.team === battle.playerTeam && u.alive && u.fireCastTurn === battle.turn) {
      u.fireCooldownTurns = 2;
    }
    if (u.team === aiTeam && u.alive) {
      u.moveBudget = u.maxMove;
      u.moveStepsTaken = 0;
      u.scalingWall = false;
      u.acted = false;
      if ((u.fireCooldownTurns ?? 0) > 0) {
        u.fireCooldownTurns = (u.fireCooldownTurns ?? 0) - 1;
      }
    }
  }

  const outcome = updateBattleOutcome(battle);
  state.rngState = activeRng.getState();
  return {
    ok: true,
    message: t("combat:battleSim.endPlayerTurnMsg"),
    outcome,
  };
}

export function stepBattleAiTurn(
  state: WorldState,
  rng?: DeterministicRNG
): BattleActionResult {
  const battle = getActiveBattle(state);
  if (!battle || battle.outcome !== "ongoing") {
    return { ok: false, message: t("combat:battleSim.noActiveBattle") };
  }
  if (battle.awaitingDuelCutIn || battle.pendingParley) {
    return { ok: false, message: t("combat:battleSim.awaitingDuelAi") };
  }

  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  if (battle.activeTeam === battle.playerTeam) {
    endBattlePlayerTurn(state, activeRng);
  }

  const aiTeam = battle.playerTeam === "attacker" ? "defender" : "attacker";
  evaluateAiFormationSwitch(state, battle, aiTeam);
  const aiUnits = battle.units.filter((u) => u.team === aiTeam && u.alive);
  const aiActions: BattleAiActionEvent[] = [];

  for (const ai of aiUnits) {
    if (battle.outcome !== "ongoing") break;
    const troopDef = state.troopTypes[ai.troopType];
    const enemies = battle.units
      .filter((u) => u.team !== aiTeam && u.alive && !u.hidden)
      .sort((a, b) => {
        const dA = manhattan(ai.x, ai.y, a.x, a.y);
        const dB = manhattan(ai.x, ai.y, b.x, b.y);
        const rpsA = troopDef?.strongAgainst.includes(a.troopType)
          ? -2.5
          : troopDef?.weakAgainst.includes(a.troopType)
          ? 2.0
          : 0;
        const rpsB = troopDef?.strongAgainst.includes(b.troopType)
          ? -2.5
          : troopDef?.weakAgainst.includes(b.troopType)
          ? 2.0
          : 0;
        const campThreatA =
          ai.team === "defender" && manhattan(a.x, a.y, 13, 5) <= 4 ? -4 : 0;
        const campThreatB =
          ai.team === "defender" && manhattan(b.x, b.y, 13, 5) <= 4 ? -4 : 0;
        return dA + rpsA + campThreatA - (dB + rpsB + campThreatB);
      });
    const target = enemies[0];
    if (!target) {
      const anyLivingOpponent = battle.units.some((u) => u.team !== aiTeam && u.alive);
      if (!anyLivingOpponent) break;

      const canRamSweep = troopDef
        ? Boolean(troopDef.canOperateRam)
        : ai.troopType === "sword_shield";
      const canLadderSweep = troopDef
        ? Boolean(troopDef.canDeployLadder)
        : ai.troopType === "halberd";
      const tryHiddenSweepSiegeBreach = () => {
        if (!battle.isSiege || battle.gateOpen || ai.team !== "attacker" || ai.acted) return;
        if (canRamSweep) {
          const adjGate = [
            getBattleTile(battle, ai.x + 1, ai.y),
            getBattleTile(battle, ai.x - 1, ai.y),
            getBattleTile(battle, ai.x, ai.y + 1),
            getBattleTile(battle, ai.x, ai.y - 1),
          ].find((tTile) => tTile?.terrain === "gate" && !tTile.gateOpen);
          if (adjGate) {
            const ramRes = ramGate(state, ai.id, adjGate.x, adjGate.y);
            if (ramRes.ok) {
              aiActions.push({
                unitId: ai.id,
                unitName: ai.name,
                kind: "ram",
                fromX: ai.x,
                fromY: ai.y,
                toX: adjGate.x,
                toY: adjGate.y,
                damage: ramRes.damageDealt ?? 90,
              });
            }
          }
        } else if (canLadderSweep) {
          deployLadder(state, ai.id);
        } else if (ai.troopType === "dead_squad" && ai.x >= 9) {
          openGateFromInside(state, ai.id);
        }
      };

      tryHiddenSweepSiegeBreach();
      if (ai.moveBudget > 0 && !ai.acted) {
        let sweepGoalX = ai.team === "attacker" ? 12 : 2;
        let sweepGoalY = 5;
        if (battle.isSiege && !battle.gateOpen && ai.team === "attacker") {
          if (ai.troopType === "dead_squad") {
            sweepGoalX = 9;
            sweepGoalY = Math.abs(ai.y - 3) <= Math.abs(ai.y - 6) ? 3 : 6;
          } else {
            sweepGoalX = 8;
            sweepGoalY = Math.abs(ai.y - 4) <= Math.abs(ai.y - 5) ? 4 : 5;
          }
        } else if (battle.isSiege && ai.team === "attacker" && !battle.defenderSupplyCut) {
          sweepGoalX = 13;
          sweepGoalY = 5;
        } else {
          let bestForestDist = Infinity;
          for (let fy = 0; fy < BATTLE_GRID_HEIGHT; fy++) {
            for (let fx = 0; fx < BATTLE_GRID_WIDTH; fx++) {
              const ft = getBattleTile(battle, fx, fy);
              if (ft?.terrain !== "forest") continue;
              const allyOnTile = battle.units.some(
                (u) => u.alive && u.team === aiTeam && u.x === fx && u.y === fy
              );
              if (allyOnTile) continue;
              const fd = manhattan(ai.x, ai.y, fx, fy);
              if (fd < bestForestDist) {
                bestForestDist = fd;
                sweepGoalX = fx;
                sweepGoalY = fy;
              }
            }
          }
        }

        let bestStep: { x: number; y: number } | null = null;
        let bestScore = Infinity;
        for (let ty = 0; ty < BATTLE_GRID_HEIGHT; ty++) {
          for (let tx = 0; tx < BATTLE_GRID_WIDTH; tx++) {
            const dFromSelf = manhattan(ai.x, ai.y, tx, ty);
            if (dFromSelf === 0 || dFromSelf > ai.moveBudget) continue;
            const p = findBattleMovePath(state, battle, ai, tx, ty);
            if (!p || p.path.length === 0) continue;
            const dToGoal = manhattan(tx, ty, sweepGoalX, sweepGoalY);
            if (dToGoal < bestScore) {
              bestScore = dToGoal;
              bestStep = { x: tx, y: ty };
            }
          }
        }
        if (bestStep) {
          const oldX = ai.x;
          const oldY = ai.y;
          const mRes = moveBattleUnit(state, ai.id, bestStep.x, bestStep.y, activeRng);
          if (mRes.ok) {
            aiActions.push({
              unitId: ai.id,
              unitName: ai.name,
              kind: "move",
              fromX: oldX,
              fromY: oldY,
              toX: ai.x,
              toY: ai.y,
              damage: 0,
            });
          }
        }
        for (const hiddenFoe of battle.units) {
          if (
            hiddenFoe.alive &&
            hiddenFoe.team !== aiTeam &&
            hiddenFoe.hidden &&
            manhattan(ai.x, ai.y, hiddenFoe.x, hiddenFoe.y) <= 1
          ) {
            hiddenFoe.hidden = false;
          }
        }
      }
      tryHiddenSweepSiegeBreach();
      continue;
    }

    const range = troopDef?.range ?? 1;
    const canRam = troopDef ? Boolean(troopDef.canOperateRam) : ai.troopType === "sword_shield";
    const canLadder = troopDef ? Boolean(troopDef.canDeployLadder) : ai.troopType === "halberd";
    let dist = manhattan(ai.x, ai.y, target.x, target.y);

    const trySiegeBreachAction = () => {
      if (!battle.isSiege || battle.gateOpen || ai.team !== "attacker" || ai.acted) return;
      if (canRam) {
        const adjGate = [
          getBattleTile(battle, ai.x + 1, ai.y),
          getBattleTile(battle, ai.x - 1, ai.y),
          getBattleTile(battle, ai.x, ai.y + 1),
          getBattleTile(battle, ai.x, ai.y - 1),
        ].find((tTile) => tTile?.terrain === "gate" && !tTile.gateOpen);
        if (adjGate) {
          const ramRes = ramGate(state, ai.id, adjGate.x, adjGate.y);
          if (ramRes.ok) {
            aiActions.push({
              unitId: ai.id,
              unitName: ai.name,
              kind: "ram",
              fromX: ai.x,
              fromY: ai.y,
              toX: adjGate.x,
              toY: adjGate.y,
              damage: ramRes.damageDealt ?? 90,
            });
          }
        }
      } else if (canLadder) {
        deployLadder(state, ai.id);
      } else if (ai.troopType === "dead_squad" && ai.x >= 9) {
        openGateFromInside(state, ai.id);
      }
    };

    trySiegeBreachAction();

    // Crossbow kiting: step back 1-2 tiles when an enemy melee unit is adjacent
    const aiTileNow = getBattleTile(battle, ai.x, ai.y);
    const adjMeleeThreat =
      range >= 2 &&
      ai.moveBudget > 0 &&
      !ai.acted &&
      aiTileNow?.terrain !== "wall" &&
      enemies.some((e) => manhattan(ai.x, ai.y, e.x, e.y) === 1);
    if (adjMeleeThreat) {
      const cells = getReachableBattleCells(state, ai.id);
      let kiteDest: { x: number; y: number } | null = null;
      let bestKiteScore = -Infinity;
      for (const c of cells) {
        const minEnemyDist = Math.min(...enemies.map((e) => manhattan(c.x, c.y, e.x, e.y)));
        if (minEnemyDist < 2 || minEnemyDist > range) continue;
        const cTile = getBattleTile(battle, c.x, c.y);
        const terrainBonus =
          cTile?.terrain === "high_ground"
            ? 2.5
            : cTile?.terrain === "ford" || (cTile?.fireTurnsRemaining ?? 0) > 0
            ? -3
            : 0;
        const kScore = minEnemyDist + terrainBonus;
        if (kScore > bestKiteScore) {
          bestKiteScore = kScore;
          kiteDest = { x: c.x, y: c.y };
        }
      }
      if (kiteDest) {
        const oldX = ai.x;
        const oldY = ai.y;
        const mRes = moveBattleUnit(state, ai.id, kiteDest.x, kiteDest.y, activeRng);
        if (mRes.ok) {
          aiActions.push({
            unitId: ai.id,
            unitName: ai.name,
            kind: "move",
            fromX: oldX,
            fromY: oldY,
            toX: ai.x,
            toY: ai.y,
            damage: 0,
          });
        }
        dist = manhattan(ai.x, ai.y, target.x, target.y);
      }
    }

    // Move toward target (siege attackers push dual gates; siege defenders hold walls, gates, and supply camp!)
    const aiTileAfterKite = getBattleTile(battle, ai.x, ai.y);
    const holdWallVantage =
      battle.isSiege &&
      ai.team === "defender" &&
      ai.troopType === "crossbow" &&
      aiTileAfterKite?.terrain === "wall" &&
      dist <= 5;
    if (!holdWallVantage && dist > range && ai.moveBudget > 0 && !ai.acted) {
      let goalX = target.x;
      let goalY = target.y;
      if (battle.isSiege && !battle.gateOpen && ai.team === "attacker") {
        if (ai.troopType === "dead_squad") {
          goalX = 9;
          goalY = Math.abs(ai.y - 3) <= Math.abs(ai.y - 6) ? 3 : 6;
        } else {
          const g4Occupied = getUnitAt(battle, 8, 4);
          const g5Occupied = getUnitAt(battle, 8, 5);
          goalX = 8;
          if (g4Occupied && !g5Occupied) {
            goalY = 5;
          } else if (g5Occupied && !g4Occupied) {
            goalY = 4;
          } else {
            goalY = Math.abs(ai.y - 4) <= Math.abs(ai.y - 5) ? 4 : 5;
          }
        }
      } else if (battle.isSiege && !battle.gateOpen && ai.team === "defender") {
        if (target.x < 9) {
          goalX = ai.troopType === "crossbow" ? 9 : 10;
          goalY = Math.abs(ai.y - 4) <= Math.abs(ai.y - 5) ? 4 : 5;
        }
      }

      let bestStep: { x: number; y: number } | null = null;
      let bestScore = Infinity;
      for (let ty = 0; ty < BATTLE_GRID_HEIGHT; ty++) {
        for (let tx = 0; tx < BATTLE_GRID_WIDTH; tx++) {
          const dFromSelf = manhattan(ai.x, ai.y, tx, ty);
          if (dFromSelf === 0 || dFromSelf > ai.moveBudget) continue;
          const p = findBattleMovePath(state, battle, ai, tx, ty);
          if (!p || p.path.length === 0) continue;
          const destTile = getBattleTile(battle, tx, ty);
          const firePenalty = (destTile?.fireTurnsRemaining ?? 0) > 0 ? 3.5 : 0;
          const terrainAdj =
            destTile?.terrain === "ford"
              ? 1.35
              : destTile?.terrain === "high_ground"
              ? -0.65
              : destTile?.terrain === "forest"
              ? ai.troopType === "heavy_cavalry"
                ? 0.9
                : ai.troopType === "dead_squad"
                ? -0.85
                : -0.45
              : 0;
          const dToGoal = manhattan(tx, ty, goalX, goalY) + firePenalty + terrainAdj;
          if (dToGoal < bestScore) {
            bestScore = dToGoal;
            bestStep = { x: tx, y: ty };
          }
        }
      }
      if (bestStep) {
        const oldX = ai.x;
        const oldY = ai.y;
        const mRes = moveBattleUnit(state, ai.id, bestStep.x, bestStep.y, activeRng);
        if (mRes.ok) {
          aiActions.push({
            unitId: ai.id,
            unitName: ai.name,
            kind: "move",
            fromX: oldX,
            fromY: oldY,
            toX: ai.x,
            toY: ai.y,
            damage: 0,
          });
        }
      }
    }

    // Attempt ram/ladder/stealth-gate immediately after moving into siege position!
    trySiegeBreachAction();

    // AI Half-Ford Strike when an enemy is caught on a ford within 3 tiles and SP >= 26
    const halfFordCost = getStratagemCost(state, "ford_strike", 18);
    if (
      ai.alive &&
      !ai.acted &&
      (battle.stratagemPoints[aiTeam] ?? 0) >= halfFordCost + 8 &&
      battle.outcome === "ongoing"
    ) {
      const fordVictim = enemies.find((e) => {
        if (manhattan(ai.x, ai.y, e.x, e.y) > 3) return false;
        const eTile = getBattleTile(battle, e.x, e.y);
        return eTile?.terrain === "ford";
      });
      if (fordVictim) {
        const hfRes = castHalfFordStrike(state, ai.id, fordVictim.id, activeRng);
        if (hfRes.ok) {
          aiActions.push({
            unitId: ai.id,
            unitName: ai.name,
            targetId: fordVictim.id,
            targetName: fordVictim.name,
            kind: "attack",
            fromX: ai.x,
            fromY: ai.y,
            toX: fordVictim.x,
            toY: fordVictim.y,
            damage: hfRes.damageDealt ?? 0,
          });
        }
      }
    }

    // AI tactical fireAttack when SP >= 20 and >= 2 enemies cluster along wind vector without burning allies
    const fireCost = getStratagemCost(state, "ignite_wind", 20);
    if (
      ai.alive &&
      !ai.acted &&
      (ai.fireCooldownTurns ?? 0) <= 0 &&
      (range >= 2 || Boolean(ai.charId)) &&
      (battle.stratagemPoints[aiTeam] ?? 0) >= fireCost &&
      state.season !== "summer" &&
      battle.outcome === "ongoing"
    ) {
      const { dx, dy } = computeWindOffset(battle.windDir);
      const clusterTarget = enemies.find((e) => {
        if (manhattan(ai.x, ai.y, e.x, e.y) > 4) return false;
        const t0 = getBattleTile(battle, e.x, e.y);
        if (!isTileIgnitable(t0) || (t0?.fireTurnsRemaining ?? 0) > 0) return false;
        const downwindEnemy = enemies.some(
          (o) =>
            o.id !== e.id &&
            ((o.x === e.x + dx && o.y === e.y + dy) ||
              (o.x === e.x + dx * 2 && o.y === e.y + dy * 2))
        );
        const downwindAlly = aiUnits.some(
          (a) =>
            (a.x === e.x && a.y === e.y) ||
            (a.x === e.x + dx && a.y === e.y + dy) ||
            (a.x === e.x + dx * 2 && a.y === e.y + dy * 2)
        );
        return downwindEnemy && !downwindAlly;
      });
      if (clusterTarget) {
        fireAttack(state, ai.id, clusterTarget.x, clusterTarget.y, activeRng);
      }
    }

    // Attack if alive, not acted, and target within range (prioritizing killable & countered targets)
    if (ai.alive && !ai.acted && battle.outcome === "ongoing") {
      const inRangeEnemies = battle.units
        .filter(
          (u) =>
            u.team !== aiTeam &&
            u.alive &&
            !u.hidden &&
            manhattan(ai.x, ai.y, u.x, u.y) <= range
        )
        .sort((a, b) => {
          const prevA = previewBattleAttack(state, ai.id, a.x, a.y);
          const prevB = previewBattleAttack(state, ai.id, b.x, b.y);
          const killA = prevA && prevA.expectedLoss >= a.troops ? 1 : 0;
          const killB = prevB && prevB.expectedLoss >= b.troops ? 1 : 0;
          if (killA !== killB) return killB - killA;
          const counterA = troopDef?.strongAgainst.includes(a.troopType) ? 1 : 0;
          const counterB = troopDef?.strongAgainst.includes(b.troopType) ? 1 : 0;
          if (counterA !== counterB) return counterB - counterA;
          return (prevB?.expectedLoss ?? 0) - (prevA?.expectedLoss ?? 0);
        });
      const freshTarget = inRangeEnemies[0];
      if (freshTarget) {
        const atkRes = attackBattleUnit(state, ai.id, freshTarget.x, freshTarget.y, activeRng);
        if (atkRes.ok) {
          aiActions.push({
            unitId: ai.id,
            unitName: ai.name,
            targetId: freshTarget.id,
            targetName: freshTarget.name,
            kind: "attack",
            fromX: ai.x,
            fromY: ai.y,
            toX: freshTarget.x,
            toY: freshTarget.y,
            damage: atkRes.damageDealt ?? 0,
          });
        }
      } else if (
        getBattleTile(battle, ai.x, ai.y)?.terrain === "forest" &&
        ai.troopType !== "heavy_cavalry" &&
        !ai.ambushReady &&
        (battle.stratagemPoints[aiTeam] ?? 0) >= getStratagemCost(state, "ambush_confuse", 15) + 20
      ) {
        castForestAmbush(state, ai.id);
      }
    }
  }

  for (const u of aiUnits) {
    if (u.alive && u.fireCastTurn === battle.turn) {
      u.fireCooldownTurns = 2;
    }
  }

  // Tick fire burnout, supply drain, confusion, and turn/wind rotation
  tickBattleFireAndSupply(state, battle, activeRng);
  const outcome = updateBattleOutcome(battle);

  if (outcome === "ongoing") {
    evaluateAiProactiveDuelChallenge(state, battle);
    battle.activeTeam = battle.playerTeam;
    battle.formationSwitchedThisTurn = false;
    battle.stratagemPoints[battle.playerTeam] = clamp(
      (battle.stratagemPoints[battle.playerTeam] ?? 50) +
        computeTurnStratagemRegen(state, battle, battle.playerTeam),
      0,
      100
    );
    for (const u of battle.units) {
      if (u.team === battle.playerTeam && u.alive) {
        u.moveBudget = u.maxMove;
        u.moveStepsTaken = 0;
        u.scalingWall = false;
        u.acted = false;
        if ((u.fireCooldownTurns ?? 0) > 0) {
          u.fireCooldownTurns = (u.fireCooldownTurns ?? 0) - 1;
        }
      }
    }
  }

  state.rngState = activeRng.getState();
  return {
    ok: true,
    message:
      outcome === "ongoing"
        ? t("combat:battleSim.nextTurnMsg", {
            turn: battle.turn,
            wind: t(`combat:shared.wind.${battle.windDir}`),
          })
        : t("combat:battleSim.battleDecidedMsg", {
            outcome: t(`combat:shared.battleOutcome.${outcome}`),
          }),
    outcome,
    aiActions,
  };
}

// --- Advisor Auto-Resolve ---

function evaluateSideCombatScore(
  state: WorldState,
  units: BattleUnit[],
  morale: number,
  commander: Character | undefined,
  isSiegeDefender: boolean,
  gateOpen: boolean,
  locationType?: LocationType,
  enemyUnits?: BattleUnit[],
  ownFormation?: BattleState["attackerFormation"],
  enemyFormation?: BattleState["defenderFormation"]
): number {
  const bCfg = getBalanceConfig(state).battle;
  const arCfg = bCfg.autoResolve;
  const aliveOwn = units.filter((u) => u.alive && u.troops > 0);
  const aliveEnemy = (enemyUnits ?? []).filter((e) => e.alive && e.troops > 0);
  const totalEnemyTroops = Math.max(
    1,
    aliveEnemy.reduce((sum, e) => sum + e.troops, 0)
  );
  const enemyHasRanged = aliveEnemy.some((e) => (state.troopTypes[e.troopType]?.range ?? 1) >= 2);
  const enemyFastTroopRatio =
    aliveEnemy
      .filter((e) => (state.troopTypes[e.troopType]?.speed ?? 2) >= 3)
      .reduce((sum, e) => sum + e.troops, 0) / totalEnemyTroops;
  const enemyAntiCavRatio =
    aliveEnemy
      .filter((e) => Boolean(state.troopTypes[e.troopType]?.strongAgainst.includes("heavy_cavalry")))
      .reduce((sum, e) => sum + e.troops, 0) / totalEnemyTroops;

  const aliveCount = aliveOwn.length;
  const subStackPenalty =
    Math.min(Math.max(0, aliveCount - 1), Math.max(0, bCfg.divisionOverstackThreshold - 1)) *
    (bCfg.divisionOverstackPenaltyPerExtra * 0.85);
  const overStackPenalty =
    Math.max(0, aliveCount - bCfg.divisionOverstackThreshold) *
    bCfg.divisionOverstackPenaltyPerExtra;
  const coordinationMult = clamp(1 - subStackPenalty - overStackPenalty, 0.72, 1.0);

  let score = 0;
  for (const u of aliveOwn) {
    const def = state.troopTypes[u.troopType];
    const baseAtk = def?.attack ?? 25;
    const baseDef = (def?.defense ?? 20) * bCfg.defenseArmorScale + bCfg.defenseArmorOffset;
    const officer = u.charId ? state.characters[u.charId] : undefined;
    const offEff = officer ? getEffectiveStats(state, officer) : null;
    const officerWeight = offEff
      ? 1 + (offEff.command - 50) * 0.002 + Math.max(0, offEff.martial - 60) * 0.0014
      : 1.0;

    let strongTroops = 0;
    let weakTroops = 0;
    if (def && aliveEnemy.length > 0) {
      for (const e of aliveEnemy) {
        if (def.strongAgainst.includes(e.troopType)) strongTroops += e.troops;
        else if (def.weakAgainst.includes(e.troopType)) weakTroops += e.troops;
      }
    }
    const netCounterRatio = (strongTroops - weakTroops) / totalEnemyTroops;
    const counterWeight =
      1 + clamp(netCounterRatio * arCfg.counterMaxSwing, -arCfg.counterMaxSwing, arCfg.counterMaxSwing);

    const rangedWeight =
      (def?.range ?? 1) >= 2 && !enemyHasRanged
        ? 1 + (arCfg.rangedAdvantageMult - 1) * (1 - enemyFastTroopRatio * 0.65)
        : 1.0;
    const rangedKiteDefMult =
      (def?.range ?? 1) >= 2 && !enemyHasRanged && enemyFastTroopRatio < 0.35
        ? arCfg.rangedAdvantageMult
        : 1.0;
    const mobilityWeight =
      !isSiegeDefender && (def?.speed ?? 2) >= 3
        ? 1 +
          (arCfg.mobilityFieldMult - 1) *
            (u.troopType === "heavy_cavalry" ? Math.max(0, 1 - enemyAntiCavRatio) : 0.5)
        : 1.0;

    const formMod =
      ownFormation && enemyFormation
        ? computeFormationModifiers(ownFormation, enemyFormation, u.troopType, undefined, state)
        : null;
    const formOffMult = formMod ? formMod.atkMult : 1.0;
    const formDefMult = formMod && formMod.defMult < 1 ? 1 / formMod.defMult : 1.0;

    const unitOffense =
      baseAtk * officerWeight * counterWeight * rangedWeight * mobilityWeight * formOffMult;
    const unitDefense = baseDef * formDefMult * rangedKiteDefMult;
    score +=
      lanchesterPower(u.troops, unitOffense, unitDefense, arCfg.lanchesterExponent) *
      coordinationMult;
  }

  score *= 0.65 + morale / 200;
  const cmdStats = commander ? getEffectiveStats(state, commander) : null;
  const cmdArts = commander ? getEffectiveArts(state, commander) : null;
  score *=
    1 +
    (cmdStats ? cmdStats.command / 240 : 0.15) +
    (cmdArts ? (cmdArts.tactics - 2) * 0.04 : 0);
  if (isSiegeDefender && !gateOpen) {
    score *= locationType === "pass" ? 1.58 : locationType === "stronghold" ? 1.42 : 1.35;
  }
  return Math.max(1, score);
}

export function predictBattleOutcome(
  state: WorldState,
  battleOrSpec?: BattleState | BattleSpec
): BattlePrediction {
  const activeBattle =
    battleOrSpec && "units" in battleOrSpec
      ? battleOrSpec
      : getActiveBattle(state);

  let atkUnits: BattleUnit[] = [];
  let defUnits: BattleUnit[] = [];
  let atkMorale = 85;
  let defMorale = 85;
  let atkCmd: Character | undefined;
  let defCmd: Character | undefined;
  let isSiege = false;
  let gateOpen = true;

  if (activeBattle) {
    atkUnits = activeBattle.units.filter((u) => u.team === "attacker" && u.alive);
    defUnits = activeBattle.units.filter((u) => u.team === "defender" && u.alive);
    atkMorale = activeBattle.attackerMorale;
    defMorale = activeBattle.defenderMorale;
    atkCmd = getTeamCommander(state, activeBattle, "attacker");
    defCmd = getTeamCommander(state, activeBattle, "defender");
    isSiege = activeBattle.isSiege;
    gateOpen = activeBattle.gateOpen;
  } else if (battleOrSpec && !("units" in battleOrSpec)) {
    const atkStacks = getDefaultAttackerStacks(state, battleOrSpec);
    const defStacks = getDefaultDefenderStacks(state, battleOrSpec);
    atkUnits = atkStacks.map((s, idx) => ({
      id: `pred_a_${idx}`,
      team: "attacker",
      isPlayerTeam: true,
      charId: battleOrSpec.attackerCharId ?? null,
      name: s.type,
      troopType: s.type,
      troops: s.count,
      maxTroops: s.count,
      x: 0,
      y: 0,
      moveBudget: 2,
      maxMove: 2,
      acted: false,
      hidden: false,
      confusedTurns: 0,
      scalingWall: false,
      onWall: false,
      morale: 85,
      alive: true,
    }));
    defUnits = defStacks.map((s, idx) => ({
      id: `pred_d_${idx}`,
      team: "defender",
      isPlayerTeam: false,
      charId: battleOrSpec.defenderCharId ?? null,
      name: s.type,
      troopType: s.type,
      troops: s.count,
      maxTroops: s.count,
      x: 13,
      y: 0,
      moveBudget: 2,
      maxMove: 2,
      acted: false,
      hidden: false,
      confusedTurns: 0,
      scalingWall: false,
      onWall: false,
      morale: 85,
      alive: true,
    }));
    atkCmd = battleOrSpec.attackerCharId
      ? state.characters[battleOrSpec.attackerCharId]
      : undefined;
    defCmd = battleOrSpec.defenderCharId
      ? state.characters[battleOrSpec.defenderCharId]
      : undefined;
    isSiege = battleOrSpec.isSiege;
    gateOpen = !battleOrSpec.isSiege;
  }

  const predLocId = activeBattle
    ? activeBattle.locationId
    : battleOrSpec && !("units" in battleOrSpec)
    ? battleOrSpec.locationId
    : undefined;
  const predLocType = predLocId ? state.locations[predLocId]?.type : undefined;

  const atkFormation = activeBattle?.attackerFormation;
  const defFormation = activeBattle?.defenderFormation;
  const attackerPower = Math.round(
    evaluateSideCombatScore(
      state,
      atkUnits,
      atkMorale,
      atkCmd,
      false,
      gateOpen,
      predLocType,
      defUnits,
      atkFormation,
      defFormation
    )
  );
  const defenderPower = Math.round(
    evaluateSideCombatScore(
      state,
      defUnits,
      defMorale,
      defCmd,
      isSiege,
      gateOpen,
      predLocType,
      atkUnits,
      defFormation,
      atkFormation
    )
  );

  const arCfg = getBalanceConfig(state).battle.autoResolve;
  const rawProb = logisticWinProb(attackerPower, defenderPower, arCfg.sharpness, 0.02, 0.98);
  const winProbability = clamp(Math.round(rawProb * 1000) / 1000, 0.02, 0.98);
  const predictedWinner: "attacker" | "defender" =
    winProbability >= 0.5 ? "attacker" : "defender";

  const totalAtkTroops = atkUnits.reduce((s, u) => s + u.troops, 0);
  const totalDefTroops = defUnits.reduce((s, u) => s + u.troops, 0);

  const atkLossRate = clamp((1 - winProbability) * 0.72, 0.08, 0.85);
  const defLossRate = clamp(winProbability * 0.78, 0.08, 0.88);
  const estimatedAttackerLosses = Math.round(totalAtkTroops * atkLossRate);
  const estimatedDefenderLosses = Math.round(totalDefTroops * defLossRate);

  const estimatedAttackerMorale =
    predictedWinner === "attacker"
      ? clamp(Math.round(atkMorale - atkLossRate * 25), 25, 100)
      : clamp(Math.round(atkMorale - 45), 0, 100);
  const estimatedDefenderMorale =
    predictedWinner === "defender"
      ? clamp(Math.round(defMorale - defLossRate * 25), 25, 100)
      : clamp(Math.round(defMorale - 48), 0, 100);

  const pct = Math.round(winProbability * 100);
  const advisorSummary = t("combat:battleSim.advisorSummary", {
    attackerPower,
    defenderPower,
    pct,
    attackerLosses: estimatedAttackerLosses,
    defenderLosses: estimatedDefenderLosses,
  });

  return {
    winProbability,
    predictedWinner,
    estimatedAttackerLosses,
    estimatedDefenderLosses,
    estimatedAttackerMorale,
    estimatedDefenderMorale,
    attackerPower,
    defenderPower,
    advisorSummary,
  };
}

export function autoResolveBattle(
  state: WorldState,
  hooks?: SimHooks,
  rng?: DeterministicRNG,
  narrative: NarrativeProvider = defaultNarrativeProvider
): BattleOutcome {
  const battle = getActiveBattle(state);
  if (!battle) {
    return {
      ok: false,
      outcome: "defender_win",
      playerWon: false,
      locationId: "",
      isSiege: false,
      conquered: false,
      attackerOrgId: "",
      defenderOrgId: "",
      attackerRemainingTroops: 0,
      defenderRemainingTroops: 0,
      attackerMorale: 0,
      defenderMorale: 0,
      turnsElapsed: 0,
      summary: t("combat:battleSim.noBattleToAutoResolve"),
    };
  }

  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  const prediction = predictBattleOutcome(state, battle);
  const roll = activeRng.next();
  const winner: "attacker" | "defender" =
    roll < prediction.winProbability ? "attacker" : "defender";

  const atkUnits = battle.units.filter((u) => u.team === "attacker" && u.alive);
  const defUnits = battle.units.filter((u) => u.team === "defender" && u.alive);

  const atkRetention =
    winner === "attacker"
      ? clamp(1 - prediction.estimatedAttackerLosses / Math.max(1, atkUnits.reduce((s, u) => s + u.troops, 0)), 0.35, 0.92)
      : 0.2;
  const defRetention =
    winner === "defender"
      ? clamp(1 - prediction.estimatedDefenderLosses / Math.max(1, defUnits.reduce((s, u) => s + u.troops, 0)), 0.35, 0.92)
      : 0.15;

  for (const u of atkUnits) {
    u.troops = winner === "attacker" ? Math.max(20, Math.round(u.troops * atkRetention)) : 0;
    u.alive = u.troops > 0;
  }
  for (const u of defUnits) {
    u.troops = winner === "defender" ? Math.max(20, Math.round(u.troops * defRetention)) : 0;
    u.alive = u.troops > 0;
  }

  battle.attackerMorale =
    winner === "attacker" ? Math.max(30, prediction.estimatedAttackerMorale) : 0;
  battle.defenderMorale =
    winner === "defender" ? Math.max(30, prediction.estimatedDefenderMorale) : 0;
  battle.outcome = winner === "attacker" ? "attacker_win" : "defender_win";
  battle.logs.push(prediction.advisorSummary);

  state.rngState = activeRng.getState();
  return completeBattle(state, hooks, activeRng, narrative);
}

// --- MemoryGraph Mid-Battle Recognition ---

export function inspectBattleRecognition(
  state: WorldState,
  opponentCharId: string = state.playerCharId,
  rng?: DeterministicRNG
): BattleRecognitionOffer[] {
  const battle = getActiveBattle(state);
  if (!battle) return [];
  const activeRng = rng ?? new DeterministicRNG(state.rngState);

  const enemyTeam = battle.playerTeam === "attacker" ? "defender" : "attacker";
  const offers: BattleRecognitionOffer[] = [];
  const seen = new Set<string>();

  for (const u of battle.units) {
    if (!u.alive || u.team !== enemyTeam || !u.charId || seen.has(u.charId)) continue;
    seen.add(u.charId);
    const rec = evaluateBattleRecognition(state, u.charId, opponentCharId, activeRng);
    if (rec.recognized) {
      const officer = state.characters[u.charId];
      offers.push({
        unitId: u.id,
        officerCharId: u.charId,
        officerName: officer?.name ?? u.name,
        recognition: rec,
      });
    }
  }

  state.rngState = activeRng.getState();
  return offers;
}

export function resolveBattleRecognition(
  state: WorldState,
  officerCharId: string,
  action: "stand_down" | "defect",
  opponentCharId: string = state.playerCharId
): BattleActionResult {
  const battle = getActiveBattle(state);
  if (!battle || battle.outcome !== "ongoing") {
    return { ok: false, message: t("combat:battleSim.noActiveBattle") };
  }
  const unit = battle.units.find(
    (u) => u.alive && u.charId === officerCharId && !u.isPlayerTeam
  );
  if (!unit) {
    return { ok: false, message: t("combat:battleSim.recOfficerNotFound") };
  }

  const applied = applyBattleRecognition(state, officerCharId, opponentCharId, action);
  if (!applied) {
    return { ok: false, message: t("combat:battleSim.recFailed") };
  }

  if (action === "defect") {
    unit.team = battle.playerTeam;
    unit.isPlayerTeam = true;
    unit.moveBudget = unit.maxMove;
    unit.acted = false;
    if (battle.playerTeam === "attacker") {
      battle.defenderMorale = clamp(battle.defenderMorale - 18, 0, 100);
      battle.attackerMorale = clamp(battle.attackerMorale + 10, 0, 100);
    } else {
      battle.attackerMorale = clamp(battle.attackerMorale - 18, 0, 100);
      battle.defenderMorale = clamp(battle.defenderMorale + 10, 0, 100);
    }
    battle.logs.push(t("combat:battleSim.recDefectLog", { name: unit.name }));
  } else {
    unit.alive = false;
    if (battle.playerTeam === "attacker") {
      battle.defenderMorale = clamp(battle.defenderMorale - 10, 0, 100);
    } else {
      battle.attackerMorale = clamp(battle.attackerMorale - 10, 0, 100);
    }
    battle.logs.push(t("combat:battleSim.recStandDownLog", { name: unit.name }));
  }

  const outcome = updateBattleOutcome(battle);
  return {
    ok: true,
    message:
      action === "defect"
        ? t("combat:battleSim.recDefectMsg", { name: unit.name })
        : t("combat:battleSim.recStandDownMsg", { name: unit.name }),
    outcome,
  };
}

// --- Bidirectional 14x10 <-> 7x5 Duel Cut-In ---

export function triggerBattleDuelCutIn(
  state: WorldState,
  options: {
    challengerCharId?: string;
    targetCharId?: string;
    allowDecline?: boolean;
  } = {},
  rng?: DeterministicRNG,
  narrative: NarrativeProvider = defaultNarrativeProvider
): DuelCutInTriggerResult {
  const battle = getActiveBattle(state);
  if (!battle || battle.outcome !== "ongoing") {
    return {
      ok: false,
      duel: null,
      challengerCharId: "",
      targetCharId: "",
      message: t("combat:battleSim.noBattleForDuel"),
    };
  }
  if (battle.awaitingDuelCutIn || getActiveDuel(state)) {
    return {
      ok: false,
      duel: getActiveDuel(state),
      challengerCharId: battle.duelCutInContext?.challengerCharId ?? "",
      targetCharId: battle.duelCutInContext?.targetCharId ?? "",
      message: t("combat:battleSim.duelAlreadyActive"),
    };
  }
  if (battle.duelCutInUsed) {
    return {
      ok: false,
      duel: null,
      challengerCharId: "",
      targetCharId: "",
      message: t("combat:battleSim.duelAlreadyIssued"),
    };
  }

  const enemyTeam = battle.playerTeam === "attacker" ? "defender" : "attacker";
  const enemyStatus =
    enemyTeam === "defender"
      ? battle.defenderCommanderStatus
      : battle.attackerCommanderStatus;
  if (enemyStatus !== "active") {
    return {
      ok: false,
      duel: null,
      challengerCharId: "",
      targetCharId: "",
      message: t("combat:battleSim.enemyCommanderUnavailable"),
    };
  }
  const challengerCharId =
    options.challengerCharId ??
    (battle.playerTeam === "attacker"
      ? battle.attackerCommanderId
      : battle.defenderCommanderId) ??
    state.playerCharId;

  const fallbackEnemyUnit = battle.units.find(
    (u) => u.team === enemyTeam && u.alive && u.charId
  );
  const targetCharId =
    options.targetCharId ??
    (enemyTeam === "defender"
      ? battle.defenderCommanderId
      : battle.attackerCommanderId) ??
    fallbackEnemyUnit?.charId ??
    Object.keys(state.characters).find((id) => id !== challengerCharId && state.characters[id]?.alive) ??
    "";

  if (!targetCharId) {
    return {
      ok: false,
      duel: null,
      challengerCharId,
      targetCharId: "",
      message: t("combat:battleSim.noEnemyOfficerToDuel"),
    };
  }

  const tauntCost = getStratagemCost(state, "challenge_duel", 10);
  const availSp = battle.stratagemPoints?.[battle.playerTeam] ?? 60;
  if (availSp < tauntCost) {
    return {
      ok: false,
      duel: null,
      challengerCharId,
      targetCharId,
      message: t("combat:battleSim.insufficientStratagemPoints", {
        current: availSp,
        cost: tauntCost,
      }),
    };
  }
  battle.stratagemPoints[battle.playerTeam] = Math.max(0, availSp - tauntCost);

  const challengerChar = state.characters[challengerCharId];
  const targetChar = state.characters[targetCharId];
  if (
    options.allowDecline &&
    battle.isSiege &&
    !battle.gateOpen &&
    enemyTeam === "defender" &&
    targetChar &&
    challengerChar &&
    targetChar.personality.cautious >= 78 &&
    getEffectiveStats(state, targetChar).martial + 12 <
      getEffectiveStats(state, challengerChar).martial
  ) {
    battle.duelCutInUsed = true;
    battle.defenderMorale = clamp(battle.defenderMorale - 10, 0, 100);
    battle.attackerMorale = clamp(battle.attackerMorale + 5, 0, 100);
    battle.logs.push(t("combat:battleSim.duelDeclinedLog", { target: targetChar.name }));
    return {
      ok: false,
      duel: null,
      challengerCharId,
      targetCharId,
      message: t("combat:battleSim.duelDeclinedMsg", { target: targetChar.name }),
    };
  }

  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  battle.awaitingDuelCutIn = true;
  battle.duelCutInUsed = true;
  battle.duelCutInContext = {
    challengerTeam: battle.playerTeam,
    challengerCharId,
    targetCharId,
  };

  // Launch 7x5 duel while keeping state.pendingBattle paused and intact
  const duel = startDuel(
    state,
    {
      mode: "duel",
      enemyCharIds: [targetCharId],
      locationId: battle.locationId,
    },
    null,
    activeRng,
    narrative
  );

  const challengerName =
    state.characters[challengerCharId]?.name ?? t("combat:battleSim.fallbackPlayerCommander");
  const targetName =
    state.characters[targetCharId]?.name ?? t("combat:battleSim.fallbackEnemyCommander");
  battle.logs.push(
    t("combat:battleSim.duelChallengeLog", {
      challenger: challengerName,
      target: targetName,
    })
  );
  state.rngState = activeRng.getState();

  return {
    ok: true,
    duel,
    challengerCharId,
    targetCharId,
    message: t("combat:battleSim.duelChallengeMsg", {
      challenger: challengerName,
      target: targetName,
    }),
  };
}

export function syncBattleDuelCutIn(
  state: WorldState,
  duelOutcome?: DuelOutcome,
  rng?: DeterministicRNG,
  narrative: NarrativeProvider = defaultNarrativeProvider
): DuelCutInSyncResult {
  const battle = getActiveBattle(state);
  if (!battle) {
    return {
      ok: false,
      duelOutcome: "draw",
      enemyCommanderStatus: "active",
      playerCommanderStatus: "active",
      attackerMorale: 0,
      defenderMorale: 0,
      battleOutcome: "defender_win",
      message: t("combat:battleSim.noPendingBattleSync"),
    };
  }

  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  let resolvedOutcome = duelOutcome;
  if (!resolvedOutcome) {
    const activeDuel = getActiveDuel(state);
    if (activeDuel) {
      resolvedOutcome = completeDuel(state, undefined, activeRng, narrative, {
        triggerDefeatAdventureOnLoss: false,
      });
    } else {
      resolvedOutcome = {
        ok: true,
        outcome: "draw",
        mode: "duel",
        enemyCharIds: [],
        defeatedEnemyIds: [],
        lootedItems: [],
        silverLooted: 0,
        vipSurvived: true,
        turnsElapsed: 1,
        summary: t("combat:battleSim.duelDrawFallback"),
      };
    }
  }

  const playerIsAttacker = battle.playerTeam === "attacker";
  const enemyCmdId =
    battle.duelCutInContext?.targetCharId ??
    (playerIsAttacker ? battle.defenderCommanderId : battle.attackerCommanderId);
  const playerCmdId =
    battle.duelCutInContext?.challengerCharId ??
    (playerIsAttacker ? battle.attackerCommanderId : battle.defenderCommanderId) ??
    state.playerCharId;

  let enemyCmdStatus: CommanderStatus = playerIsAttacker
    ? battle.defenderCommanderStatus
    : battle.attackerCommanderStatus;
  let playerCmdStatus: CommanderStatus = playerIsAttacker
    ? battle.attackerCommanderStatus
    : battle.defenderCommanderStatus;
  let defeatAdventure: DefeatAdventureResult | undefined;
  let message = "";

  if (resolvedOutcome.outcome === "win") {
    const fate = resolvedOutcome.fate ?? "spare";

    let moraleShock = 25;
    if (fate === "execute") {
      enemyCmdStatus = "dead";
      moraleShock = 45;
      if (enemyCmdId && state.characters[enemyCmdId]) {
        state.characters[enemyCmdId]!.alive = false;
        state.characters[enemyCmdId]!.health = 0;
        cleanupCharacterWorldPresence(state, enemyCmdId);
      }
      message = t("combat:battleSim.syncExecuteMsg");
    } else if (fate === "cripple") {
      enemyCmdStatus = "crippled";
      moraleShock = 35;
      message = t("combat:battleSim.syncCrippleMsg");
    } else {
      enemyCmdStatus = "captured";
      moraleShock = 25;
      if (enemyCmdId && playerCmdId) {
        const hasEdge = state.memoryGraph.some(
          (e) =>
            e.fromCharId === enemyCmdId &&
            e.toCharId === playerCmdId &&
            e.type === "saved_life"
        );
        if (!hasEdge) {
          recordMemoryEdge(
            state,
            enemyCmdId,
            playerCmdId,
            "saved_life",
            30,
            "memory.battle_duel_spared",
            { victor: state.characters[playerCmdId]?.name ?? t("combat:battleSim.fallbackVictor") }
          );
        }
      }
      message = t("combat:battleSim.syncSpareMsg");
    }

    // Eliminate Zombie Commander on the 14x10 battlefield when slain, captured, or crippled
    if (enemyCmdId) {
      const cmdUnit = battle.units.find(
        (u) => u.alive && u.team !== battle.playerTeam && u.charId === enemyCmdId
      );
      if (cmdUnit) {
        if (enemyCmdStatus === "dead" || enemyCmdStatus === "captured") {
          cmdUnit.charId = null;
          const shockKeep = enemyCmdStatus === "dead" ? 0.62 : 0.72;
          cmdUnit.troops = Math.max(0, Math.round(cmdUnit.troops * shockKeep));
          if (cmdUnit.troops <= 0) cmdUnit.alive = false;
        } else if (enemyCmdStatus === "crippled") {
          cmdUnit.troops = Math.max(10, Math.round(cmdUnit.troops * 0.82));
        }
      }
    }

    if (playerIsAttacker) {
      battle.defenderMorale = clamp(battle.defenderMorale - moraleShock, 0, 100);
      battle.defenderCommanderStatus = enemyCmdStatus;
    } else {
      battle.attackerMorale = clamp(battle.attackerMorale - moraleShock, 0, 100);
      battle.attackerCommanderStatus = enemyCmdStatus;
    }
    battle.enemyCommanderStatus = enemyCmdStatus;
  } else if (resolvedOutcome.outcome === "lose") {
    const moraleShock = 40;
    if (playerIsAttacker) {
      battle.attackerMorale = clamp(battle.attackerMorale - moraleShock, 0, 100);
    } else {
      battle.defenderMorale = clamp(battle.defenderMorale - moraleShock, 0, 100);
    }

    const preCutInPlayer = state.characters[playerCmdId];
    const preCutInLocId = preCutInPlayer?.locationId;
    const preCutInSquad = state.squads[state.playerSquadId];
    const preCutInSquadSnapshot = preCutInSquad
      ? {
          path: [...preCutInSquad.path],
          edgeIndex: preCutInSquad.edgeIndex,
          edgeProgress: preCutInSquad.edgeProgress,
          destinationId: preCutInSquad.destinationId,
          pos: { ...preCutInSquad.pos },
        }
      : null;

    if (preCutInPlayer && !preCutInPlayer.alive) {
      defeatAdventure = resolvedOutcome.defeatAdventure ?? {
        ok: true,
        outcome: "death",
        charId: playerCmdId,
        victorCharId: enemyCmdId ?? undefined,
        healthAfter: 0,
        inheritanceTriggered: Boolean(state.pendingInheritance),
        message: "",
      };
    } else if (isCharacterImprisoned(state, playerCmdId)) {
      defeatAdventure = resolvedOutcome.defeatAdventure ?? {
        ok: true,
        outcome: "captured_jailbreak",
        charId: playerCmdId,
        victorCharId: enemyCmdId ?? undefined,
        imprisoned: true,
        healthAfter: preCutInPlayer?.health ?? 20,
        inheritanceTriggered: false,
        message: "",
      };
    } else {
      defeatAdventure =
        resolvedOutcome.defeatAdventure ??
        resolveDefeatAdventure(state, playerCmdId, {
          context: "battle",
          victorCharId: enemyCmdId ?? undefined,
          rng: activeRng,
          narrative,
        });
    }

    // Defer world-map relocation if battle continues under a surviving deputy!
    const remainingAfterShock = playerIsAttacker
      ? battle.attackerMorale
      : battle.defenderMorale;
    if (
      remainingAfterShock > 0 &&
      preCutInPlayer &&
      preCutInLocId &&
      preCutInPlayer.locationId !== preCutInLocId
    ) {
      battle.deferredExileLocationId = preCutInPlayer.locationId;
      preCutInPlayer.locationId = preCutInLocId;
      if (preCutInSquad && preCutInSquadSnapshot) {
        preCutInSquad.path = preCutInSquadSnapshot.path;
        preCutInSquad.edgeIndex = preCutInSquadSnapshot.edgeIndex;
        preCutInSquad.edgeProgress = preCutInSquadSnapshot.edgeProgress;
        preCutInSquad.destinationId = preCutInSquadSnapshot.destinationId;
        preCutInSquad.pos = preCutInSquadSnapshot.pos;
      }
    }

    if (defeatAdventure.outcome === "death" || (preCutInPlayer && !preCutInPlayer.alive)) {
      playerCmdStatus = "dead";
    } else if (defeatAdventure.outcome === "broken_arm_pivot") {
      playerCmdStatus = "crippled";
    } else if (
      defeatAdventure.outcome === "captured_jailbreak" ||
      isCharacterImprisoned(state, playerCmdId)
    ) {
      playerCmdStatus = "captured";
    } else {
      playerCmdStatus = "active";
    }

    // Apply commander casualty shock to player's personal unit on the 14x10 board (preventing 0-loss zombie commander)
    if (playerCmdId) {
      const pCmdUnit = battle.units.find(
        (u) => u.alive && u.team === battle.playerTeam && u.charId === playerCmdId
      );
      if (pCmdUnit) {
        if (playerCmdStatus === "dead" || playerCmdStatus === "captured") {
          pCmdUnit.charId = null;
          const shockKeep = playerCmdStatus === "dead" ? 0.62 : 0.72;
          pCmdUnit.troops = Math.max(0, Math.round(pCmdUnit.troops * shockKeep));
          if (pCmdUnit.troops <= 0) pCmdUnit.alive = false;
        } else if (playerCmdStatus === "crippled") {
          pCmdUnit.troops = Math.max(10, Math.round(pCmdUnit.troops * 0.82));
        }
      }
    }

    if (playerCmdStatus === "dead") {
      // Supreme commander slain in front of the army collapses army morale so battle concludes cleanly before InheritanceModal
      if (playerIsAttacker) {
        battle.attackerMorale = 0;
      } else {
        battle.defenderMorale = 0;
      }
    }

    if (playerIsAttacker) {
      battle.attackerCommanderStatus = playerCmdStatus;
    } else {
      battle.defenderCommanderStatus = playerCmdStatus;
    }

    const remainingMorale = playerIsAttacker
      ? battle.attackerMorale
      : battle.defenderMorale;
    if (remainingMorale > 0) {
      // Continue under surviving deputy
      const deputyUnit = battle.units.find(
        (u) => u.team === battle.playerTeam && u.alive && u.charId && u.charId !== playerCmdId
      );
      if (deputyUnit?.charId) {
        battle.deputyCharId = deputyUnit.charId;
      }
      const deputyName = battle.deputyCharId
        ? state.characters[battle.deputyCharId]?.name ?? t("combat:battleSim.fallbackDeputy")
        : t("combat:battleSim.fallbackDeputy");
      message = t("combat:battleSim.syncDefeatDeputyMsg", { deputy: deputyName });
    } else {
      message = t("combat:battleSim.syncDefeatRoutMsg");
    }
  } else {
    // Draw: -10 morale to both sides
    battle.attackerMorale = clamp(battle.attackerMorale - 10, 0, 100);
    battle.defenderMorale = clamp(battle.defenderMorale - 10, 0, 100);
    message = t("combat:battleSim.syncDrawMsg");
  }

  battle.awaitingDuelCutIn = false;
  battle.duelCutInContext = null;
  battle.logs.push(message);

  const battleOutcome = updateBattleOutcome(battle);
  if (battleOutcome === "ongoing") {
    state.autoPauseReason = "battle";
  } else if (playerCmdStatus === "dead") {
    state.rngState = activeRng.getState();
    completeBattle(state, undefined, activeRng, narrative);
    if (state.pendingInheritance) {
      state.autoPauseReason = "inheritance";
      state.speed = "paused";
    }
    return {
      ok: true,
      duelOutcome: resolvedOutcome.outcome,
      fate: resolvedOutcome.fate,
      enemyCommanderStatus: enemyCmdStatus,
      playerCommanderStatus: playerCmdStatus,
      attackerMorale: battle.attackerMorale,
      defenderMorale: battle.defenderMorale,
      battleOutcome,
      defeatAdventure,
      message,
    };
  }
  state.rngState = activeRng.getState();

  return {
    ok: true,
    duelOutcome: resolvedOutcome.outcome,
    fate: resolvedOutcome.fate,
    enemyCommanderStatus: enemyCmdStatus,
    playerCommanderStatus: playerCmdStatus,
    attackerMorale: battle.attackerMorale,
    defenderMorale: battle.defenderMorale,
    battleOutcome,
    defeatAdventure,
    message,
  };
}

export function canRetreatBattle(state: WorldState): boolean {
  const battle = getActiveBattle(state);
  if (!battle || battle.outcome !== "ongoing" || battle.awaitingDuelCutIn) return false;
  if (battle.continuation || state.pendingContinuation) return false;
  return true;
}

export function retreatBattle(
  state: WorldState,
  hooks?: SimHooks,
  rng?: DeterministicRNG,
  narrative: NarrativeProvider = defaultNarrativeProvider
): BattleOutcome | null {
  if (!canRetreatBattle(state)) return null;
  const battle = getActiveBattle(state)!;
  const playerUnits = battle.units.filter((u) => u.alive && u.isPlayerTeam && u.troops > 0);

  let returnedTroops = 0;
  const stagingLoc =
    battle.playerTeam === "attacker" && battle.stagingLocationId
      ? state.locations[battle.stagingLocationId]
      : undefined;

  for (const u of playerUnits) {
    const saved = Math.max(0, Math.round(u.troops * 0.8));
    returnedTroops += saved;
    u.troops = saved;
    if (stagingLoc && stagingLoc.ownerOrgId === battle.attackerOrgId) {
      stagingLoc.garrisonTroops[u.troopType] = (stagingLoc.garrisonTroops[u.troopType] ?? 0) + saved;
    }
  }
  if (stagingLoc && stagingLoc.ownerOrgId === battle.attackerOrgId && returnedTroops > 0) {
    const cap = Math.max(200, Math.floor(stagingLoc.population * 0.25));
    stagingLoc.totalGarrison = Math.min(cap, stagingLoc.totalGarrison + returnedTroops);
  }

  const playerChar = state.characters[state.playerCharId];
  if (playerChar) {
    playerChar.fame = clamp(playerChar.fame - 15, 0, 10_000);
  }

  if (battle.playerTeam === "attacker") {
    battle.attackerMorale = clamp(battle.attackerMorale - 20, 10, 100);
    battle.outcome = "defender_win";
  } else {
    battle.defenderMorale = clamp(battle.defenderMorale - 20, 10, 100);
    battle.outcome = "attacker_win";
  }

  const playerOrg =
    state.organizations[
      battle.playerTeam === "attacker" ? battle.attackerOrgId : battle.defenderOrgId
    ];
  const loc = state.locations[battle.locationId];
  const orgName = playerOrg?.name ?? t("combat:battleSim.fallbackAttackerShort");
  const locName = loc?.name ?? t("combat:battleSim.fallbackBattlefield");

  battle.wasRetreat = true;
  battle.logs.push(
    t("combat:battleSim.retreatLog", {
      org: orgName,
      location: locName,
      returned: returnedTroops,
    })
  );

  const outcome = completeBattle(state, hooks, rng, narrative);
  const retreatSummary = t("combat:battleSim.retreatSummary", {
    org: orgName,
    location: locName,
    returned: returnedTroops,
  });
  outcome.summary = retreatSummary;
  if (state.chronicleLog.length > 0) {
    state.chronicleLog[state.chronicleLog.length - 1]!.text = retreatSummary;
  }
  return outcome;
}

export function completeBattle(
  state: WorldState,
  hooks?: SimHooks,
  rng?: DeterministicRNG,
  narrative: NarrativeProvider = defaultNarrativeProvider
): BattleOutcome {
  const battle = getActiveBattle(state);
  if (!battle) {
    return {
      ok: false,
      outcome: "defender_win",
      playerWon: false,
      locationId: "",
      isSiege: false,
      conquered: false,
      attackerOrgId: "",
      defenderOrgId: "",
      attackerRemainingTroops: 0,
      defenderRemainingTroops: 0,
      attackerMorale: 0,
      defenderMorale: 0,
      turnsElapsed: 0,
      summary: t("combat:battleSim.noActiveBattleComplete"),
    };
  }

  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  let outcome = battle.outcome;
  if (outcome === "ongoing") {
    const atkPower = battle.units
      .filter((u) => u.team === "attacker" && u.alive)
      .reduce((s, u) => s + u.troops, 0) * Math.max(10, battle.attackerMorale);
    const defPower = battle.units
      .filter((u) => u.team === "defender" && u.alive)
      .reduce((s, u) => s + u.troops, 0) * Math.max(10, battle.defenderMorale);
    outcome = atkPower >= defPower ? "attacker_win" : "defender_win";
    battle.outcome = outcome;
  }

  const attackerRemainingTroops = battle.units
    .filter((u) => u.team === "attacker" && u.alive)
    .reduce((s, u) => s + u.troops, 0);
  const defenderRemainingTroops = battle.units
    .filter((u) => u.team === "defender" && u.alive)
    .reduce((s, u) => s + u.troops, 0);

  const playerWon =
    (battle.playerTeam === "attacker" && outcome === "attacker_win") ||
    (battle.playerTeam === "defender" && outcome === "defender_win");

  const loc = state.locations[battle.locationId];
  const atkOrg = state.organizations[battle.attackerOrgId];
  const defOrg = state.organizations[battle.defenderOrgId];
  let conquered = false;

  if (loc && outcome === "attacker_win" && battle.attackerOrgId) {
    const prevRulerId = loc.rulerCharId;
    const prevOwnerOrg = loc.ownerOrgId ? state.organizations[loc.ownerOrgId] : undefined;
    if (loc.ownerOrgId !== battle.attackerOrgId) {
      conquered = true;
    }
    loc.ownerOrgId = battle.attackerOrgId;
    if (conquered) {
      if (prevOwnerOrg?.track === "sect" && prevOwnerOrg.hqLocationId === loc.id) {
        state.flags[`sect_defeated_${prevOwnerOrg.id}`] = true;
      }
      if (atkOrg?.track === "outlaw" && loc.tags.includes("imperial_capital")) {
        state.flags.imperial_authority_toppled = true;
      }
    }
    if (battle.attackerCommanderId && state.characters[battle.attackerCommanderId]?.alive) {
      loc.rulerCharId = battle.attackerCommanderId;
    }
    const rawGarrison: Partial<Record<TroopType, number>> = {};
    for (const u of battle.units) {
      if (u.team === "attacker" && u.alive && u.troops > 0) {
        rawGarrison[u.troopType] = (rawGarrison[u.troopType] ?? 0) + u.troops;
      }
    }
    const cap = Math.min(200_000, Math.max(200, Math.floor(loc.population * 0.25)));
    const effectiveCap = battle.attackerIsSyntheticFallback
      ? Math.min(cap, Math.max(loc.totalGarrison, 600))
      : cap;
    if (attackerRemainingTroops > effectiveCap && attackerRemainingTroops > 0) {
      const scale = effectiveCap / attackerRemainingTroops;
      const keptGarrison: Partial<Record<TroopType, number>> = {};
      const overflowGarrison: Partial<Record<TroopType, number>> = {};
      let keptSum = 0;
      for (const [tKey, cnt] of Object.entries(rawGarrison) as Array<[TroopType, number]>) {
        const kept = Math.floor((cnt ?? 0) * scale);
        keptGarrison[tKey] = kept;
        keptSum += kept;
        const extra = Math.max(0, (cnt ?? 0) - kept);
        if (extra > 0) overflowGarrison[tKey] = extra;
      }
      loc.garrisonTroops = keptGarrison;
      loc.totalGarrison = keptSum;

      if (!battle.attackerIsSyntheticFallback && battle.stagingLocationId) {
        const staging = state.locations[battle.stagingLocationId];
        if (staging && staging.id !== loc.id && staging.ownerOrgId === battle.attackerOrgId) {
          const stagingCap = Math.min(200_000, Math.max(200, Math.floor(staging.population * 0.25)));
          let room = Math.max(0, stagingCap - staging.totalGarrison);
          for (const [tKey, extraCnt] of Object.entries(overflowGarrison) as Array<[TroopType, number]>) {
            if (room <= 0) break;
            const add = Math.min(room, extraCnt ?? 0);
            if (add > 0) {
              staging.garrisonTroops[tKey] = (staging.garrisonTroops[tKey] ?? 0) + add;
              staging.totalGarrison += add;
              room -= add;
            }
          }
        }
      }
    } else {
      loc.garrisonTroops = rawGarrison;
      loc.totalGarrison = Math.max(0, attackerRemainingTroops);
    }
    loc.order = clamp(loc.order - 10, 15, 100);

    if (
      conquered &&
      prevRulerId &&
      battle.attackerCommanderId &&
      prevRulerId !== battle.attackerCommanderId
    ) {
      recordMemoryEdge(
        state,
        prevRulerId,
        battle.attackerCommanderId,
        "conquered_home",
        55,
        "memory.conquered_city",
        { location: loc.name }
      );
    }
  } else if (loc && outcome === "defender_win") {
    if (battle.defenderIsMilitiaFallback) {
      loc.garrisonTroops = {};
      loc.totalGarrison = 0;
    } else {
      const rawGarrison: Partial<Record<TroopType, number>> = {};
      for (const u of battle.units) {
        if (u.team === "defender" && u.alive && u.troops > 0) {
          rawGarrison[u.troopType] = (rawGarrison[u.troopType] ?? 0) + u.troops;
        }
      }
      const cap = Math.min(200_000, Math.max(200, Math.floor(loc.population * 0.25)));
      if (defenderRemainingTroops > cap && defenderRemainingTroops > 0) {
        const scale = cap / defenderRemainingTroops;
        let keptSum = 0;
        for (const tKey of Object.keys(rawGarrison) as TroopType[]) {
          const kept = Math.floor((rawGarrison[tKey] ?? 0) * scale);
          rawGarrison[tKey] = kept;
          keptSum += kept;
        }
        loc.garrisonTroops = rawGarrison;
        loc.totalGarrison = keptSum;
      } else {
        loc.garrisonTroops = rawGarrison;
        loc.totalGarrison = Math.max(0, defenderRemainingTroops);
      }
    }

    // Return 35% of surviving un-routed attacker remnants to staging city when defeated without prior retreatBattle
    if (!battle.wasRetreat && battle.stagingLocationId && attackerRemainingTroops > 0) {
      const staging = state.locations[battle.stagingLocationId];
      if (staging && staging.ownerOrgId === battle.attackerOrgId) {
        let returnedTotal = 0;
        for (const u of battle.units) {
          if (u.team === "attacker" && u.alive && u.troops > 0) {
            const ret = Math.round(u.troops * 0.35);
            if (ret > 0) {
              staging.garrisonTroops[u.troopType] =
                (staging.garrisonTroops[u.troopType] ?? 0) + ret;
              returnedTotal += ret;
            }
          }
        }
        const stagingCap = Math.max(200, Math.floor(staging.population * 0.25));
        staging.totalGarrison = Math.min(stagingCap, staging.totalGarrison + returnedTotal);
      }
    }
  }

  // Apply deferred world-map relocation if player suffered exile/capture during a mid-battle duel cut-in
  // (If player's remaining forces still won the battle, rescue the captured commander instead of locking them in their conquered city!)
  if (playerWon && isCharacterImprisoned(state, state.playerCharId)) {
    setCharacterImprisoned(state, state.playerCharId, false);
    battle.deferredExileLocationId = undefined;
  } else if (battle.deferredExileLocationId) {
    const pChar = state.characters[state.playerCharId];
    const destLoc = state.locations[battle.deferredExileLocationId];
    if (pChar && pChar.alive && destLoc) {
      pChar.locationId = destLoc.id;
      const pSquad = state.squads[state.playerSquadId];
      if (pSquad) {
        pSquad.path = [destLoc.id];
        pSquad.edgeIndex = 0;
        pSquad.edgeProgress = 0;
        pSquad.destinationId = destLoc.id;
        pSquad.pos = { x: destLoc.x, y: destLoc.y };
      }
    }
  }

  state.statsCounters.battlesFought += 1;
  const pStats = ensurePlayerCareerStats(state);
  pStats.battlesParticipated += 1;
  if (playerWon) {
    pStats.battlesWon += 1;
  }

  // Wire Battle <-> RPG progression rewards (Merit, Fame, Tactics Art XP, Silver Spoils, Mission progress)
  const playerChar = state.characters[state.playerCharId];
  let meritReward = 0;
  let silverSpoils = 0;
  if (playerChar) {
    // Eliminate turn-1 retreat XP/Merit farming: voluntary retreat awards 0 Merit & 0 XP
    meritReward = playerWon
      ? conquered
        ? 160
        : 120
      : battle.wasRetreat
      ? 0
      : battle.turn >= 3
      ? 15
      : 0;
    const tacticsXpGain = playerWon ? 45 : battle.wasRetreat ? 0 : 15;
    if (meritReward > 0) {
      addCharacterMerit(state, playerChar.id, meritReward);
    }
    if (tacticsXpGain > 0) {
      awardCharacterArtXp(state, playerChar, "tactics", tacticsXpGain);
    }
    if (playerWon) {
      const fameGain = conquered ? 80 : 55;
      silverSpoils = conquered ? 320 : 180;
      playerChar.fame = clamp(playerChar.fame + fameGain, 0, 10_000);
      playerChar.wealth = clamp(playerChar.wealth + silverSpoils, 0, 10_000_000);
      recordCouncilMissionProgress(state, playerChar.id, "battle", battle.locationId, {
        won: true,
        locationId: battle.locationId,
      });
      const enemyCmdId =
        battle.playerTeam === "attacker"
          ? battle.defenderCommanderId
          : battle.attackerCommanderId;
      const enemyCmdStatus =
        battle.playerTeam === "attacker"
          ? battle.defenderCommanderStatus
          : battle.attackerCommanderStatus;
      if (enemyCmdId && enemyCmdStatus !== "active") {
        settleBountyContractsForDefeatedTarget(state, playerChar.id, [enemyCmdId]);
      }
      if (outcome === "attacker_win" && battle.playerTeam === "attacker") {
        const blackIron = settleBlackIronBountiesAtLocation(
          state,
          playerChar.id,
          battle.locationId,
          {
            defeatedOrgId: battle.defenderOrgId,
            allowPostConquest: true,
          }
        );
        if (blackIron.totalSilver > 0) {
          silverSpoils += blackIron.totalSilver;
        }
      }
      battle.logs.push(
        t("combat:battleSim.battleRewardLog", {
          merit: meritReward,
          fame: fameGain,
          tacticsXp: tacticsXpGain,
          silver: silverSpoils,
        })
      );
    } else if (!battle.wasRetreat && tacticsXpGain > 0) {
      battle.logs.push(
        t("combat:battleSim.battleDefeatXpLog", {
          merit: meritReward,
          tacticsXp: tacticsXpGain,
        })
      );
    }
  }

  const locName = loc?.name ?? t("combat:battleSim.fallbackBattlefield");
  const summary =
    outcome === "attacker_win"
      ? t("combat:battleSim.attackerWinSummary", {
          org: atkOrg?.name ?? t("combat:battleSim.fallbackAttackerShort"),
          location: locName,
        })
      : t("combat:battleSim.defenderWinSummary", {
          org: defOrg?.name ?? t("combat:battleSim.fallbackDefenderShort"),
          location: locName,
        });

  state.chronicleLog.push({
    year: state.year,
    month: state.month,
    day: state.day,
    text: summary,
  });

  state.gazette.push({
    id: `gaz_battle_${state.totalDays}_${state.gazette.length + 1}`,
    year: state.year,
    month: state.month,
    day: state.day,
    regionId: loc?.regionId,
    locationId: loc?.id,
    category: "war",
    templateKey: "rumor.war_declared",
    params: {
      org:
        (outcome === "attacker_win" ? atkOrg?.name : defOrg?.name) ??
        t("combat:battleSim.fallbackArmies"),
      location: locName,
    },
    text: t("combat:battleSim.gazetteText", {
      year: state.year,
      month: state.month,
      summary,
    }),
  });

  const cont = battle.continuation ?? state.pendingContinuation ?? null;
  const turnsElapsed = battle.turn;
  const attackerMorale = battle.attackerMorale;
  const defenderMorale = battle.defenderMorale;
  const isSiege = battle.isSiege;
  const locationId = battle.locationId;
  const attackerOrgId = battle.attackerOrgId;
  const defenderOrgId = battle.defenderOrgId;

  state.pendingBattle = null;
  if (state.autoPauseReason === "battle") {
    state.autoPauseReason = null;
  }
  state.rngState = activeRng.getState();

  if (cont) {
    resumeContinuation(
      state,
      cont,
      playerWon ? "win" : "lose",
      hooks,
      narrative,
      activeRng
    );
  }

  if (!state.endgameResult) {
    const evalRes = evaluateCareerEndgame(state);
    if (evalRes.achieved && evalRes.bestTrack && hooks?.onTriggerEndgame) {
      hooks.onTriggerEndgame(state, {
        track: evalRes.bestTrack,
        endingKey: evalRes.endingKey ?? `ending_${evalRes.bestTrack}`,
        championCharId: evalRes.championCharId,
      });
    }
  }

  return {
    ok: true,
    outcome,
    playerWon,
    locationId,
    isSiege,
    conquered,
    attackerOrgId,
    defenderOrgId,
    attackerRemainingTroops,
    defenderRemainingTroops,
    attackerMorale,
    defenderMorale,
    turnsElapsed,
    summary,
    silverSpoils,
    meritReward,
  };
}

// ============================================================================
// Phase 4: Real Strategic Campaign Validation & Garrison Dispatch
// ============================================================================

export interface CampaignLaunchCheck {
  ok: boolean;
  reason?: string;
  stagingLocationId?: string;
  stagingLocationName?: string;
  availableTroops: number;
  committedTroops: number;
  isWinter: boolean;
}

export interface CampaignLaunchResult {
  ok: boolean;
  message: string;
  battle?: BattleState;
  stagingLocationId?: string;
  committedTroops?: number;
}

export function getAdjacentLocationIds(state: WorldState, locationId: string): string[] {
  const neighbors = new Set<string>();
  for (const edge of [...state.roads, ...state.trails]) {
    if (edge.from === locationId) neighbors.add(edge.to);
    else if (edge.to === locationId) neighbors.add(edge.from);
  }
  return Array.from(neighbors);
}

export function canLaunchCampaign(
  state: WorldState,
  attackerCharId: string,
  targetLocationId: string
): CampaignLaunchCheck {
  const isWinter = state.season === "winter";
  const attacker = state.characters[attackerCharId];
  const target = state.locations[targetLocationId];
  if (!attacker || !target) {
    return {
      ok: false,
      reason: t("combat:battleSim.campaignNoTarget"),
      availableTroops: 0,
      committedTroops: 0,
      isWinter,
    };
  }

  if (
    (attacker.orgId && target.ownerOrgId === attacker.orgId) ||
    target.rulerCharId === attacker.id
  ) {
    return {
      ok: false,
      reason: t("combat:battleSim.campaignOwnCity"),
      availableTroops: 0,
      committedTroops: 0,
      isWinter,
    };
  }

  const org = attacker.orgId ? state.organizations[attacker.orgId] : undefined;
  if (org && target.ownerOrgId && org.allies.includes(target.ownerOrgId)) {
    const allyOrg = state.organizations[target.ownerOrgId];
    return {
      ok: false,
      reason: t("combat:battleSim.campaignAlliedTarget", {
        org: allyOrg?.name ?? target.ownerOrgId,
      }),
      availableTroops: 0,
      committedTroops: 0,
      isWinter,
    };
  }
  const isLeader = Boolean(org && org.leaderId === attacker.id);
  const hasCommandAuthority =
    isLeader ||
    attacker.track === "outlaw" ||
    attacker.rank >= 1 ||
    hasRankAuthority(state, attacker, "lead_squad") ||
    hasRankAuthority(state, attacker, "command_army") ||
    hasRankAuthority(state, attacker, "declare_war");

  if (!attacker.orgId || !hasCommandAuthority) {
    return {
      ok: false,
      reason: t("combat:battleSim.campaignNoAuthority"),
      availableTroops: 0,
      committedTroops: 0,
      isWinter,
    };
  }

  if (isCharacterImprisoned(state, attacker.id)) {
    return {
      ok: false,
      reason: t("sim:time.imprisonActionLocked"),
      availableTroops: 0,
      committedTroops: 0,
      isWinter,
    };
  }
  if (attackerCharId === state.playerCharId) {
    if (hasDailyFlag(state, "campaign_launched_day")) {
      return {
        ok: false,
        reason: t("combat:battleSim.campaignDailyLimit"),
        availableTroops: 0,
        committedTroops: 0,
        isWinter,
      };
    }
    if (attacker.health < CAMPAIGN_MIN_STAMINA) {
      return {
        ok: false,
        reason: t("sim:time.trainLowStamina", {
          health: attacker.health,
          maxHealth: attacker.maxHealth,
          minHealth: CAMPAIGN_MIN_STAMINA,
        }),
        availableTroops: 0,
        committedTroops: 0,
        isWinter,
      };
    }
  }

  const adjacentIds = getAdjacentLocationIds(state, targetLocationId);
  const ownedAdjacent = adjacentIds
    .map((id) => state.locations[id])
    .filter((loc): loc is NonNullable<typeof loc> => Boolean(loc))
    .filter((loc) => loc.ownerOrgId === attacker.orgId && loc.totalGarrison >= 100)
    .sort((a, b) => {
      // Prioritize player's current location if adjacent & owned, otherwise highest garrison
      if (a.id === attacker.locationId) return -1;
      if (b.id === attacker.locationId) return 1;
      return b.totalGarrison - a.totalGarrison;
    });

  const stagingLoc = ownedAdjacent[0];
  if (stagingLoc) {
    const cmdCap = getCommanderCampaignTroopCap(state, attacker);
    const committedTroops = Math.min(
      cmdCap,
      Math.max(
        150,
        Math.min(stagingLoc.totalGarrison, Math.round(stagingLoc.totalGarrison * 0.55))
      )
    );
    return {
      ok: true,
      stagingLocationId: stagingLoc.id,
      stagingLocationName: stagingLoc.name,
      availableTroops: stagingLoc.totalGarrison,
      committedTroops,
      isWinter,
    };
  }

  // Outlaw raid or player physically marched an army squad to the target
  const playerArmySquad = Object.values(state.squads).find(
    (s) =>
      s.ownerCharId === attacker.id &&
      s.kind === "army" &&
      (s.troops?.reduce((sum, st) => sum + st.count, 0) ?? 0) >= 100
  );
  if (playerArmySquad && attacker.locationId === targetLocationId) {
    const squadTotal = playerArmySquad.troops!.reduce((sum, st) => sum + st.count, 0);
    return {
      ok: true,
      stagingLocationId: targetLocationId,
      stagingLocationName: target.name,
      availableTroops: squadTotal,
      committedTroops: squadTotal,
      isWinter,
    };
  }

  if (
    attacker.track === "outlaw" &&
    attacker.locationId === targetLocationId &&
    (attacker.wealth >= 120 || (org?.treasury ?? 0) >= 120)
  ) {
    return {
      ok: true,
      stagingLocationId: targetLocationId,
      stagingLocationName: target.name,
      availableTroops: 260,
      committedTroops: 260,
      isWinter,
    };
  }

  // Check if player owns an adjacent city whose garrison is simply too low (< 100)
  const lowGarrisonAdj = adjacentIds
    .map((id) => state.locations[id])
    .find((loc) => loc && loc.ownerOrgId === attacker.orgId);

  return {
    ok: false,
    reason: lowGarrisonAdj
      ? t("combat:battleSim.campaignLowGarrison", {
          location: lowGarrisonAdj.name,
          garrison: lowGarrisonAdj.totalGarrison,
        })
      : t("combat:battleSim.campaignNotAdjacent"),
    availableTroops: lowGarrisonAdj?.totalGarrison ?? 0,
    committedTroops: 0,
    isWinter,
  };
}

export function launchPlayerCampaign(
  state: WorldState,
  targetLocationId: string,
  isSiege: boolean,
  hooks?: SimHooks,
  narrative: NarrativeProvider = defaultNarrativeProvider
): CampaignLaunchResult {
  const check = canLaunchCampaign(state, state.playerCharId, targetLocationId);
  if (!check.ok) {
    return {
      ok: false,
      message: check.reason ?? t("combat:battleSim.campaignNotAdjacent"),
    };
  }

  const player = state.characters[state.playerCharId]!;
  player.health = clamp(player.health - CAMPAIGN_STAMINA_COST, 1, player.maxHealth);
  setDailyFlag(state, "campaign_launched_day");
  const target = state.locations[targetLocationId]!;
  const allOrgIds = Object.keys(state.organizations);
  const attackerOrgId = player.orgId ?? allOrgIds[0] ?? "";
  const defenderOrgId = target.ownerOrgId ?? "";

  // Launching an unprovoked assault against a neutral org escalates into formal war (and dissolves any prior alliance)
  const atkOrgObj = state.organizations[attackerOrgId];
  const defOrgObj = defenderOrgId ? state.organizations[defenderOrgId] : undefined;
  if (
    atkOrgObj &&
    defOrgObj &&
    atkOrgObj.id !== defOrgObj.id &&
    !atkOrgObj.atWarWith.includes(defOrgObj.id)
  ) {
    atkOrgObj.allies = atkOrgObj.allies.filter((id) => id !== defOrgObj.id);
    defOrgObj.allies = defOrgObj.allies.filter((id) => id !== atkOrgObj.id);
    atkOrgObj.atWarWith.push(defOrgObj.id);
    if (!defOrgObj.atWarWith.includes(atkOrgObj.id)) {
      defOrgObj.atWarWith.push(atkOrgObj.id);
    }
    const nextRel = clamp((atkOrgObj.relations[defOrgObj.id] ?? 0) - 40, -100, 100);
    atkOrgObj.relations[defOrgObj.id] = nextRel;
    defOrgObj.relations[atkOrgObj.id] = nextRel;
    state.statsCounters.warsDeclared += 1;
  }

  const attackerStacks: TroopStack[] = [];
  const stagingLoc = check.stagingLocationId
    ? state.locations[check.stagingLocationId]
    : undefined;

  if (stagingLoc && stagingLoc.id !== target.id && stagingLoc.ownerOrgId === attackerOrgId) {
    // Deduct real committed garrison proportionally from staging location
    const targetDraw = Math.min(stagingLoc.totalGarrison, check.committedTroops);
    const entries = Object.entries(stagingLoc.garrisonTroops).filter(
      ([, cnt]) => typeof cnt === "number" && cnt > 0
    ) as Array<[TroopType, number]>;
    const existingSum = entries.reduce((s, [, c]) => s + c, 0);

    if (existingSum > 0) {
      let remaining = targetDraw;
      for (let i = 0; i < entries.length; i++) {
        const [tType, cnt] = entries[i]!;
        const share =
          i === entries.length - 1
            ? Math.min(cnt, remaining)
            : Math.min(cnt, Math.max(1, Math.round((cnt / existingSum) * targetDraw)));
        if (share > 0) {
          stagingLoc.garrisonTroops[tType] = Math.max(0, cnt - share);
          attackerStacks.push({ type: tType, count: share, morale: 85 });
          remaining = Math.max(0, remaining - share);
        }
      }
      stagingLoc.totalGarrison = Math.max(0, stagingLoc.totalGarrison - (targetDraw - remaining));
    } else if (targetDraw > 0) {
      stagingLoc.totalGarrison = Math.max(0, stagingLoc.totalGarrison - targetDraw);
      attackerStacks.push({ type: "sword_shield", count: targetDraw, morale: 85 });
    }
  } else {
    const playerArmySquad = Object.values(state.squads).find(
      (s) =>
        s.ownerCharId === player.id &&
        s.kind === "army" &&
        (s.troops?.reduce((sum, st) => sum + st.count, 0) ?? 0) >= 100
    );
    if (playerArmySquad?.troops) {
      for (const st of playerArmySquad.troops) {
        if (st.count > 0) attackerStacks.push({ ...st });
      }
      playerArmySquad.troops = [];
    } else {
      const pOrg = player.orgId ? state.organizations[player.orgId] : undefined;
      const recruitDisc = getTeamOfficeModifierPct(
        state,
        player.orgId,
        player.id,
        "recruitCostReductionPct"
      );
      const musterCost = Math.max(40, Math.round(120 * (1 - recruitDisc)));
      if (pOrg && pOrg.treasury >= musterCost) {
        pOrg.treasury -= musterCost;
      } else {
        player.wealth = Math.max(0, player.wealth - musterCost);
      }
      attackerStacks.push({
        type: player.track === "outlaw" ? "dead_squad" : "sword_shield",
        count: Math.max(150, check.committedTroops),
        morale: 85,
      });
    }
  }

  const battle = startBattle(
    state,
    {
      attackerOrgId,
      defenderOrgId,
      locationId: targetLocationId,
      isSiege,
      attackerCharId: player.id,
      defenderCharId: target.rulerCharId ?? undefined,
    },
    null,
    undefined,
    narrative,
    {
      attackerStacks: normalizeCampaignFormationStacks(attackerStacks),
      stagingLocationId:
        stagingLoc && stagingLoc.id !== target.id && stagingLoc.ownerOrgId === attackerOrgId
          ? stagingLoc.id
          : undefined,
      applyCanonCommandAura: true,
    }
  );

  // Silence unused hooks parameter cleanly if provided for forward-compatibility
  void hooks;

  return {
    ok: true,
    battle,
    stagingLocationId: stagingLoc?.id,
    committedTroops: attackerStacks.reduce((s, st) => s + st.count, 0),
    message: t("combat:battleSim.campaignLaunched", {
      staging: stagingLoc?.name ?? target.name,
      troops: attackerStacks.reduce((s, st) => s + st.count, 0),
      target: target.name,
    }),
  };
}
