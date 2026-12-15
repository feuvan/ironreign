// 7x5 micro ink-wash combat engine: 1v1 duels, NvM brawls, escort_vip, night_raid,
// interactive destructible terrain props, AP/Qi/InnerArt passives, 6-8 card deck cycling,
// simultaneous 3-stance counter resolution, AI turn runner, and post-battle fate choices.
// Zero imports from React, DOM, Canvas, WebGL, Audio, or MyGo IPC.
// Zero hardcoded pack/character/city/sect IDs or names.

import { t } from "../i18n/core";
import { recordCouncilMissionProgress } from "./career";
import {
  getActiveCompanions,
  getEffectiveArts,
  getEffectiveStats,
} from "./characterStats";
import { resumeContinuation } from "./interpreter/vm";
import {
  recordMemoryEdge,
  resolveDefeatAdventure,
  type DefeatAdventureResult,
} from "./memoryGraph";
import { defaultNarrativeProvider } from "./narrative";
import { DeterministicRNG } from "./rng";
import type {
  Character,
  DuelSpec,
  EventContinuation,
  MartialCardDef,
  NarrativeProvider,
  PendingDuelState,
  SimHooks,
  WorldState,
} from "./types";

export const DUEL_GRID_WIDTH = 7;
export const DUEL_GRID_HEIGHT = 5;
export const DUEL_HAND_REFILL_SIZE = 6;
export const DUEL_MAX_HAND_SIZE = 8;
export const DUEL_BASE_AP = 2;
export const DUEL_BASE_MAX_QI = 6;

export const DUEL_STAMINA_COST = 18;
export const DUEL_MIN_HEALTH = 20;
export const DAILY_VOLUNTARY_DUEL_LIMIT = 2;

export type DuelMode = "duel" | "brawl" | "escort_vip" | "night_raid";
export type DuelStance = "pojun" | "lingshe" | "xuanwu";
export type DuelPolicy = "aggressive" | "defensive" | "focus" | "feint";
export type DuelPropKind = "table" | "pillar" | "cliff" | "parapet" | "brazier";
export type DuelFateChoice = "spare" | "cripple" | "execute";

export interface DuelBoutExchange {
  step: number;
  actor: "player" | "enemy";
  kind: "clash" | "strike" | "counter" | "parry" | "finisher" | "heal" | "guard_break" | "ko";
  skillName?: string;
  damage: number;
  heal?: number;
  crit?: boolean;
  playerHpAfter: number;
  enemyHpAfter: number;
  playerSpiritAfter: number;
  enemySpiritAfter: number;
  callout: string;
}

export interface DuelBoutResult {
  bout: number;
  playerPolicy: DuelPolicy;
  enemyPolicy: DuelPolicy;
  advantage: "player" | "enemy" | "even";
  playerFinisherCardId: string | null;
  enemyFinisherCardId: string | null;
  playerDamageDealt: number;
  enemyDamageDealt: number;
  exchanges: DuelBoutExchange[];
  summary: string;
  enemyDefeatedName?: string;
  nextEnemyName?: string;
  outcome: "ongoing" | "win" | "lose" | "draw";
}

export interface DuelFinisherOption {
  cardId: string;
  name: string;
  description: string;
  spiritCost: number;
  damage: number;
  estimatedDamage: number;
  heal: number;
  isHeal: boolean;
  ready: boolean;
}

export interface DuelSan9State {
  bout: number;
  maxBouts: number;
  playerPolicy: DuelPolicy;
  enemyPolicy: DuelPolicy;
  playerSpirit: number;
  enemySpirit: number;
  momentum: number;
  activeEnemyUnitId: string;
  defeatedEnemyCount: number;
  totalEnemyCount: number;
  lastBout: DuelBoutResult | null;
  boutHistory: DuelBoutResult[];
  queuedFinisherCardId: string | null;
}

export interface DuelUnit {
  id: string;
  charId: string | null;
  name: string;
  team: "player" | "enemy";
  isPlayer: boolean;
  isVip?: boolean;
  isTarget?: boolean;
  isGuard?: boolean;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  ap: number;
  maxAp: number;
  qi: number;
  maxQi: number;
  qiRegen: number;
  guard: number;
  martial: number;
  intellect: number;
  combatArt: number;
  stealthArt: number;
  innerArts: string[];
  passives: string[];
  drawPile: string[];
  hand: string[];
  discardPile: string[];
  stunnedTurns: number;
  bleedTurns: number;
  frostSlowTurns: number;
  alive: boolean;
  koReason?: "hp" | "cliff_fall";
}

export interface DuelProp {
  id: string;
  kind: DuelPropKind;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  collapsed: boolean;
  flipped: boolean;
  lit: boolean;
  coverDir?: "N" | "E" | "S" | "W";
}

export interface DuelBurnTile {
  x: number;
  y: number;
  turnsRemaining: number;
  damage: number;
}

export interface DuelRubbleTile {
  x: number;
  y: number;
}

export interface StanceResolution {
  turn: number;
  playerStance: DuelStance;
  aiStance: DuelStance;
  winner: "player" | "enemy" | "tie";
  damageMultiplierPlayer: number;
  damageMultiplierEnemy: number;
  guardBrokenSide: "player" | "enemy" | null;
  qiGained: number;
  clashDamageDealt: number;
  summary: string;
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

export interface StartDuelOptions {
  customProps?: Array<{ kind: DuelPropKind; x: number; y: number }>;
  includeExtraGuards?: boolean;
  alertThreshold?: number;
  vipName?: string;
  isSparring?: boolean;
}

export interface DuelActionResult {
  ok: boolean;
  message: string;
  damageDealt?: number;
  triggeredInstantKo?: boolean;
  collapsedPillar?: boolean;
  ignitedBrazier?: boolean;
  alertRaised?: number;
  reinforcementsSpawned?: number;
  outcome?: DuelState["outcome"];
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

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

function inBounds(x: number, y: number): boolean {
  return x >= 0 && x < DUEL_GRID_WIDTH && y >= 0 && y < DUEL_GRID_HEIGHT;
}

function manhattan(ax: number, ay: number, bx: number, by: number): number {
  return Math.abs(ax - bx) + Math.abs(ay - by);
}

function isDuelState(pending: PendingDuelState | null): pending is DuelState {
  return Boolean(pending && Array.isArray(pending.units) && Array.isArray(pending.props));
}

export function getActiveDuel(state: WorldState): DuelState | null {
  if (!isDuelState(state.pendingDuel)) return null;
  return state.pendingDuel;
}

function resolveStanceWinner(
  playerStance: DuelStance,
  aiStance: DuelStance
): "player" | "enemy" | "tie" {
  if (playerStance === aiStance) return "tie";
  if (
    (playerStance === "pojun" && aiStance === "lingshe") ||
    (playerStance === "lingshe" && aiStance === "xuanwu") ||
    (playerStance === "xuanwu" && aiStance === "pojun")
  ) {
    return "player";
  }
  return "enemy";
}

function drawCardsForUnit(
  unit: DuelUnit,
  targetHandSize: number,
  rng: DeterministicRNG
): number {
  let reshuffles = 0;
  const target = Math.min(DUEL_MAX_HAND_SIZE, targetHandSize);
  while (unit.hand.length < target) {
    if (unit.drawPile.length === 0) {
      if (unit.discardPile.length === 0) break;
      unit.drawPile = rng.shuffle(unit.discardPile);
      unit.discardPile = [];
      reshuffles += 1;
    }
    const nextCard = unit.drawPile.shift();
    if (!nextCard) break;
    unit.hand.push(nextCard);
  }
  return reshuffles;
}

function buildSeededDeck(
  state: WorldState,
  char: Character | undefined,
  rng: DeterministicRNG
): string[] {
  const validPackCards = Object.keys(state.martialCards).sort();
  const baseCards = (char?.martialCards ?? []).filter(
    (id) => state.martialCards[id] !== undefined
  );
  const pool: string[] = baseCards.slice();

  // Ensure at least 10 cards in deck so 6-8 hand + draw/discard cycling always functions smoothly
  const fallbackPool =
    pool.length > 0
      ? pool.slice()
      : validPackCards.filter((id) => (state.martialCards[id]?.tier ?? 1) <= 2);
  const safePool = fallbackPool.length > 0 ? fallbackPool : validPackCards;

  let idx = 0;
  while (pool.length < 10 && safePool.length > 0) {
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
  }
): DuelUnit {
  const innerArts = (char?.innerArts ?? [])
    .filter((id) => state.innerArts[id] !== undefined)
    .slice(0, 2);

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

  const maxQi = clamp(DUEL_BASE_MAX_QI + maxQiBonus, 4, 16);
  const effStats = char ? getEffectiveStats(state, char) : null;
  const effArts = char ? getEffectiveArts(state, char) : null;
  const martial = effStats?.martial ?? (opts.isVip ? 45 : 65);
  const combatArt = effArts?.combat ?? (opts.isVip ? 1 : 2);
  const hpBase = opts.isVip
    ? 75
    : 85 + Math.round(martial * 0.55) + combatArt * 8;
  const currentHp = char
    ? clamp(Math.round((char.health / Math.max(1, char.maxHealth)) * hpBase), 35, hpBase)
    : hpBase;

  const drawPile = buildSeededDeck(state, char, opts.rng);
  const unit: DuelUnit = {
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
    ap: DUEL_BASE_AP,
    maxAp: DUEL_BASE_AP,
    qi: Math.min(maxQi, Math.max(3, qiRegen + 1)),
    maxQi,
    qiRegen,
    guard:
      passives.includes("huti") ||
      passives.includes("shield") ||
      passives.includes("damage_reduction") ||
      passives.includes("counter_guard")
        ? 8
        : 0,
    martial,
    intellect: effStats?.intellect ?? 55,
    combatArt,
    stealthArt: effArts?.stealth ?? 2,
    innerArts,
    passives,
    drawPile,
    hand: [],
    discardPile: [],
    stunnedTurns: 0,
    bleedTurns: 0,
    frostSlowTurns: 0,
    alive: true,
  };

  drawCardsForUnit(unit, DUEL_HAND_REFILL_SIZE, opts.rng);
  return unit;
}

function makeProp(
  id: string,
  kind: DuelPropKind,
  x: number,
  y: number
): DuelProp {
  const maxHp =
    kind === "pillar" ? 30 : kind === "table" ? 20 : kind === "brazier" ? 15 : 999;
  return {
    id,
    kind,
    x,
    y,
    hp: maxHp,
    maxHp,
    collapsed: false,
    flipped: false,
    lit: kind === "brazier",
  };
}

function defaultPropsForMode(mode: DuelMode): DuelProp[] {
  switch (mode) {
    case "duel":
      return [
        makeProp("prop_table_1", "table", 3, 2),
        makeProp("prop_pillar_1", "pillar", 4, 1),
        makeProp("prop_brazier_1", "brazier", 2, 3),
        makeProp("prop_parapet_1", "parapet", 6, 0),
      ];
    case "brawl":
      return [
        makeProp("prop_table_1", "table", 3, 2),
        makeProp("prop_pillar_1", "pillar", 2, 1),
        makeProp("prop_pillar_2", "pillar", 4, 3),
        makeProp("prop_brazier_1", "brazier", 3, 0),
        makeProp("prop_cliff_1", "cliff", 6, 4),
      ];
    case "escort_vip":
      return [
        makeProp("prop_cliff_1", "cliff", 2, 0),
        makeProp("prop_cliff_2", "cliff", 4, 4),
        makeProp("prop_table_1", "table", 3, 1),
        makeProp("prop_pillar_1", "pillar", 4, 2),
        makeProp("prop_brazier_1", "brazier", 3, 3),
      ];
    case "night_raid":
      return [
        makeProp("prop_pillar_1", "pillar", 2, 1),
        makeProp("prop_pillar_2", "pillar", 4, 3),
        makeProp("prop_table_1", "table", 3, 2),
        makeProp("prop_brazier_1", "brazier", 4, 1),
        makeProp("prop_parapet_1", "parapet", 6, 0),
        makeProp("prop_parapet_2", "parapet", 6, 4),
      ];
  }
}

function getPropAt(duel: DuelState, x: number, y: number): DuelProp | undefined {
  return duel.props.find((p) => p.x === x && p.y === y);
}

function getUnitAt(duel: DuelState, x: number, y: number): DuelUnit | undefined {
  return duel.units.find((u) => u.alive && u.x === x && u.y === y);
}

function isTilePassable(duel: DuelState, x: number, y: number): boolean {
  if (!inBounds(x, y)) return false;
  if (getUnitAt(duel, x, y)) return false;
  const prop = getPropAt(duel, x, y);
  if (prop) {
    if (prop.kind === "cliff" || prop.kind === "parapet") return false;
    if (prop.kind === "pillar" && !prop.collapsed) return false;
    if (prop.kind === "table" && !prop.collapsed) return false;
    if (prop.kind === "brazier" && !prop.collapsed) return false;
  }
  return true;
}

function isProjectileBlockedByTable(
  duel: DuelState,
  ax: number,
  ay: number,
  bx: number,
  by: number
): boolean {
  // Check integer lattice tiles strictly between attacker and target (or adjacent flipped table cover)
  const steps = Math.max(Math.abs(bx - ax), Math.abs(by - ay));
  if (steps <= 1) return false;
  for (let s = 1; s < steps; s++) {
    const t = s / steps;
    const gx = Math.round(ax + (bx - ax) * t);
    const gy = Math.round(ay + (by - ay) * t);
    if ((gx === ax && gy === ay) || (gx === bx && gy === by)) continue;
    const prop = getPropAt(duel, gx, gy);
    if (prop && prop.kind === "table" && !prop.collapsed) {
      return true;
    }
    if (prop && prop.kind === "pillar" && !prop.collapsed) {
      return true;
    }
  }
  // Check directional flipped table adjacent to target facing attacker
  const dx = Math.sign(ax - bx);
  const dy = Math.sign(ay - by);
  if (dx !== 0) {
    const cover = getPropAt(duel, bx + dx, by);
    if (cover && cover.kind === "table" && cover.flipped) return true;
  }
  if (dy !== 0) {
    const cover = getPropAt(duel, bx, by + dy);
    if (cover && cover.kind === "table" && cover.flipped) return true;
  }
  return false;
}

function checkNightRaidAlertAndReinforce(
  state: WorldState,
  duel: DuelState,
  deltaAlert: number,
  rng: DeterministicRNG
): number {
  if (duel.mode !== "night_raid" || deltaAlert <= 0) return 0;
  duel.alertLevel = clamp(duel.alertLevel + deltaAlert, 0, duel.alertThreshold * 2);

  let spawned = 0;
  const maxWaves = 2;
  const neededWaves = Math.min(
    maxWaves,
    Math.floor(duel.alertLevel / Math.max(1, duel.alertThreshold))
  );
  while (duel.reinforcementsSpawned < neededWaves) {
    const spawnSpots = [
      { x: 6, y: 2 },
      { x: 6, y: 1 },
      { x: 6, y: 3 },
      { x: 5, y: 0 },
      { x: 5, y: 4 },
    ];
    const spot = spawnSpots.find((s) => isTilePassable(duel, s.x, s.y));
    if (!spot) break;
    duel.reinforcementsSpawned += 1;
    const guardUnit = buildDuelUnitFromChar(state, undefined, {
      id: `duel_reinforce_${duel.reinforcementsSpawned}`,
      team: "enemy",
      isPlayer: false,
      isGuard: true,
      fallbackName: t("combat:duelSim.reinforceGuardName", { count: duel.reinforcementsSpawned }),
      x: spot.x,
      y: spot.y,
      rng,
    });
    duel.units.push(guardUnit);
    duel.logs.push(
      t("combat:duelSim.reinforceLog", {
        level: duel.alertLevel,
        threshold: duel.alertThreshold,
        name: guardUnit.name,
      })
    );
    spawned += 1;
  }
  return spawned;
}

function updateDuelOutcome(duel: DuelState): DuelState["outcome"] {
  const playerUnit = duel.units.find((u) => u.isPlayer);
  const alivePlayers = duel.units.filter((u) => u.alive && u.team === "player");
  const aliveEnemies = duel.units.filter((u) => u.alive && u.team === "enemy");

  if (!playerUnit || !playerUnit.alive || alivePlayers.length === 0) {
    duel.outcome = "lose";
    return "lose";
  }

  if (duel.mode === "escort_vip") {
    const vip = duel.units.find((u) => u.isVip);
    if (!vip || !vip.alive) {
      duel.outcome = "lose";
      return "lose";
    }
    const vipAtExit = duel.exitTiles.some((e) => e.x === vip.x && e.y === vip.y);
    if (vipAtExit || aliveEnemies.length === 0) {
      duel.outcome = "win";
      return "win";
    }
    duel.outcome = "ongoing";
    return "ongoing";
  }

  if (duel.mode === "night_raid") {
    const target = duel.units.find((u) => u.isTarget);
    const targetDown = target ? !target.alive : aliveEnemies.length === 0;
    const playerAtEscape = duel.exitTiles.some(
      (e) => e.x === playerUnit.x && e.y === playerUnit.y
    );
    if ((targetDown && playerAtEscape) || aliveEnemies.length === 0) {
      duel.outcome = "win";
      return "win";
    }
    duel.outcome = "ongoing";
    return "ongoing";
  }

  if (aliveEnemies.length === 0) {
    duel.outcome = "win";
    return "win";
  }

  duel.outcome = "ongoing";
  return "ongoing";
}

function collapsePillarProp(
  state: WorldState,
  duel: DuelState,
  pillar: DuelProp,
  rng: DeterministicRNG
): { collapsed: boolean; affectedCount: number } {
  if (pillar.kind !== "pillar" || pillar.collapsed) {
    return { collapsed: false, affectedCount: 0 };
  }
  pillar.collapsed = true;
  pillar.hp = 0;

  let affectedCount = 0;
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      const tx = pillar.x + dx;
      const ty = pillar.y + dy;
      if (!inBounds(tx, ty)) continue;
      if (!duel.rubbleTiles.some((r) => r.x === tx && r.y === ty)) {
        duel.rubbleTiles.push({ x: tx, y: ty });
      }
      const u = getUnitAt(duel, tx, ty);
      if (u) {
        u.hp = Math.max(0, u.hp - 18);
        u.stunnedTurns = Math.max(u.stunnedTurns, 1);
        u.ap = 0;
        if (u.hp <= 0) {
          u.alive = false;
          u.koReason = "hp";
        }
        affectedCount += 1;
      }
    }
  }

  duel.logs.push(t("combat:duelSim.pillarCollapseLog", { count: affectedCount }));
  if (duel.mode === "night_raid") {
    checkNightRaidAlertAndReinforce(state, duel, 45, rng);
  }
  return { collapsed: true, affectedCount };
}

function igniteBrazierProp(
  duel: DuelState,
  brazier: DuelProp
): { ignited: boolean } {
  if (brazier.kind !== "brazier" || brazier.collapsed) {
    return { ignited: false };
  }
  brazier.lit = true;
  brazier.collapsed = true;
  brazier.hp = 0;

  const coords = [
    { x: brazier.x, y: brazier.y },
    { x: brazier.x + 1, y: brazier.y },
    { x: brazier.x - 1, y: brazier.y },
    { x: brazier.x, y: brazier.y + 1 },
    { x: brazier.x, y: brazier.y - 1 },
  ];

  for (const c of coords) {
    if (!inBounds(c.x, c.y)) continue;
    const existing = duel.burnTiles.find((b) => b.x === c.x && b.y === c.y);
    if (existing) {
      existing.turnsRemaining = 3;
    } else {
      duel.burnTiles.push({
        x: c.x,
        y: c.y,
        turnsRemaining: 3,
        damage: 10,
      });
    }
  }

  duel.logs.push(t("combat:duelSim.brazierIgniteLog", { x: brazier.x, y: brazier.y }));
  return { ignited: true };
}

function applyKnockback(
  duel: DuelState,
  target: DuelUnit,
  dirX: number,
  dirY: number,
  distance: number
): { moved: number; instantKo: boolean } {
  if (distance <= 0 || !target.alive) return { moved: 0, instantKo: false };
  // 霸体 (bati) inner art grants knockback immunity
  if (target.passives.includes("bati")) {
    duel.logs.push(t("combat:duelSim.knockbackImmuneLog", { name: target.name }));
    return { moved: 0, instantKo: false };
  }

  let moved = 0;
  for (let step = 0; step < distance; step++) {
    const nx = target.x + dirX;
    const ny = target.y + dirY;

    if (!inBounds(nx, ny)) {
      // Check if current tile or edge has cliff/parapet
      const edgeProp = getPropAt(duel, target.x, target.y);
      const adjacentEdgeCliff = duel.props.some(
        (p) =>
          (p.kind === "cliff" || p.kind === "parapet") &&
          manhattan(p.x, p.y, target.x, target.y) <= 1
      );
      if (
        (edgeProp && (edgeProp.kind === "cliff" || edgeProp.kind === "parapet")) ||
        adjacentEdgeCliff
      ) {
        target.hp = 0;
        target.alive = false;
        target.koReason = "cliff_fall";
        duel.logs.push(t("combat:duelSim.knockbackEdgeFallLog", { name: target.name }));
        return { moved, instantKo: true };
      }
      break;
    }

    const prop = getPropAt(duel, nx, ny);
    if (prop && (prop.kind === "cliff" || prop.kind === "parapet")) {
      target.x = nx;
      target.y = ny;
      target.hp = 0;
      target.alive = false;
      target.koReason = "cliff_fall";
      duel.logs.push(
        t(
          prop.kind === "cliff"
            ? "combat:duelSim.knockbackCliffFallLog"
            : "combat:duelSim.knockbackParapetFallLog",
          { name: target.name }
        )
      );
      return { moved: moved + 1, instantKo: true };
    }

    if (!isTilePassable(duel, nx, ny)) {
      break;
    }

    target.x = nx;
    target.y = ny;
    moved += 1;
  }

  return { moved, instantKo: false };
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
  return state.vars[`duel_target_day_${targetCharId}`] === state.totalDays;
}

export function getVoluntaryDuelsToday(state: WorldState): number {
  if (state.vars["duels_started_day"] !== state.totalDays) return 0;
  const count = Number(state.vars["duels_started_count"] ?? 0);
  return Number.isFinite(count) ? Math.max(0, count) : 0;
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

  const usedToday = getVoluntaryDuelsToday(state);
  state.vars["duels_started_day"] = state.totalDays;
  state.vars["duels_started_count"] = usedToday + 1;
  for (const eid of spec.enemyCharIds) {
    if (eid) {
      state.vars[`duel_target_day_${eid}`] = state.totalDays;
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

  // Player unit
  const playerStart =
    spec.mode === "night_raid"
      ? { x: 0, y: 2 }
      : spec.mode === "escort_vip"
      ? { x: 1, y: 2 }
      : { x: 1, y: 2 };
  units.push(
    buildDuelUnitFromChar(state, player, {
      id: `duel_player_${state.playerCharId}`,
      team: "player",
      isPlayer: true,
      fallbackName: player?.name ?? t("combat:duelSim.fallbackPlayer"),
      x: playerStart.x,
      y: playerStart.y,
      rng: activeRng,
    })
  );

  // Companions (NvM)
  const compIds = spec.companionCharIds ?? [];
  const compSpots = [
    { x: 1, y: 1 },
    { x: 1, y: 3 },
    { x: 0, y: 1 },
  ];
  for (let i = 0; i < Math.min(compIds.length, compSpots.length); i++) {
    const comp = state.characters[compIds[i]!];
    if (!comp) continue;
    const spot = compSpots[i]!;
    units.push(
      buildDuelUnitFromChar(state, comp, {
        id: `duel_ally_${comp.id}_${i}`,
        team: "player",
        isPlayer: false,
        fallbackName: comp.name,
        x: spot.x,
        y: spot.y,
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
  const enemySpots = [
    { x: 5, y: 2 },
    { x: 5, y: 1 },
    { x: 5, y: 3 },
    { x: 4, y: 2 },
  ];
  const enemyIds = spec.enemyCharIds.length > 0 ? spec.enemyCharIds : ["npc_enemy"];
  for (let i = 0; i < Math.min(enemyIds.length, enemySpots.length); i++) {
    const eid = enemyIds[i]!;
    const enemyChar = state.characters[eid];
    const spot = enemySpots[i]!;
    units.push(
      buildDuelUnitFromChar(state, enemyChar, {
        id: `duel_enemy_${eid}_${i}`,
        team: "enemy",
        isPlayer: false,
        isTarget: spec.mode === "night_raid" && i === 0,
        fallbackName: enemyChar?.name ?? t("combat:duelSim.fallbackEnemy"),
        x: spot.x,
        y: spot.y,
        rng: activeRng,
      })
    );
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

  const props = options.customProps
    ? options.customProps.map((p, idx) => makeProp(`prop_custom_${idx + 1}`, p.kind, p.x, p.y))
    : defaultPropsForMode(spec.mode);

  // Ensure no unit spawns on top of an impassable prop
  for (const u of units) {
    const p = props.find((pr) => pr.x === u.x && pr.y === u.y);
    if (p && (p.kind === "pillar" || p.kind === "cliff" || p.kind === "parapet")) {
      p.x = Math.min(DUEL_GRID_WIDTH - 1, p.x + 1);
    }
  }

  const exitTiles =
    spec.mode === "escort_vip"
      ? [
          { x: 6, y: 0 },
          { x: 6, y: 1 },
          { x: 6, y: 2 },
          { x: 6, y: 3 },
          { x: 6, y: 4 },
        ]
      : spec.mode === "night_raid"
      ? [
          { x: 0, y: 0 },
          { x: 0, y: 1 },
          { x: 0, y: 2 },
          { x: 0, y: 3 },
          { x: 0, y: 4 },
        ]
      : [];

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
    units,
    props,
    burnTiles: [],
    rubbleTiles: [],
    exitTiles,
    playerStance: null,
    aiStance: null,
    roundStanceWinner: null,
    lastStanceResolution: null,
    deckReshuffles: 0,
    logs: [openingLine],
    outcome: "ongoing",
    continuation: cont ?? null,
  };
  duelState.san9 = createInitialSan9State(duelState);

  state.pendingDuel = duelState;
  state.speed = "paused";
  state.autoPauseReason = "duel";
  state.statsCounters.duelsFought += 1;
  state.rngState = activeRng.getState();

  return duelState;
}

export function commitStancesAndResolve(
  state: WorldState,
  playerStance: DuelStance,
  aiStanceOverride?: DuelStance,
  rng?: DeterministicRNG
): StanceResolution | null {
  const duel = getActiveDuel(state);
  if (!duel || duel.outcome !== "ongoing") return null;

  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  const playerUnit = duel.units.find((u) => u.isPlayer && u.alive);
  const enemyUnit = duel.units.find((u) => u.team === "enemy" && u.alive);
  if (!playerUnit || !enemyUnit) return null;

  let aiStance: DuelStance;
  if (aiStanceOverride) {
    aiStance = aiStanceOverride;
  } else {
    const enemyChar = enemyUnit.charId ? state.characters[enemyUnit.charId] : undefined;
    const weights: Array<{ s: DuelStance; w: number }> = [
      { s: "pojun", w: (enemyChar?.personality.hegemon ?? 50) + (enemyChar?.personality.martial ?? 50) },
      { s: "lingshe", w: (enemyChar?.personality.cautious ?? 50) + (enemyChar?.arts.stealth ?? 2) * 15 },
      { s: "xuanwu", w: (enemyChar?.personality.kingly ?? 50) + (enemyChar?.personality.righteous ?? 50) },
    ];
    const total = weights.reduce((acc, x) => acc + Math.max(1, x.w), 0);
    let r = activeRng.next() * total;
    aiStance = "pojun";
    for (const entry of weights) {
      r -= Math.max(1, entry.w);
      if (r <= 0) {
        aiStance = entry.s;
        break;
      }
    }
  }

  const winner = resolveStanceWinner(playerStance, aiStance);
  const playerBonus = playerUnit.passives.includes("stance_master") ? 1.5 : 1.35;
  const enemyBonus = enemyUnit.passives.includes("stance_master") ? 1.5 : 1.35;

  let guardBrokenSide: "player" | "enemy" | null = null;
  let qiGained = 0;
  let clashDamageDealt = 0;

  if (winner === "player") {
    enemyUnit.guard = 0;
    guardBrokenSide = "enemy";
    const beforeQi = playerUnit.qi;
    playerUnit.qi = clamp(playerUnit.qi + 1, 0, playerUnit.maxQi);
    qiGained = playerUnit.qi - beforeQi;

    if (manhattan(playerUnit.x, playerUnit.y, enemyUnit.x, enemyUnit.y) <= 1) {
      clashDamageDealt = Math.round(8 * playerBonus);
      enemyUnit.hp = Math.max(0, enemyUnit.hp - clashDamageDealt);
      if (enemyUnit.hp <= 0) {
        enemyUnit.alive = false;
        enemyUnit.koReason = "hp";
      }
    }
  } else if (winner === "enemy") {
    playerUnit.guard = 0;
    guardBrokenSide = "player";
    const beforeQi = enemyUnit.qi;
    enemyUnit.qi = clamp(enemyUnit.qi + 1, 0, enemyUnit.maxQi);
    qiGained = enemyUnit.qi - beforeQi;

    if (manhattan(playerUnit.x, playerUnit.y, enemyUnit.x, enemyUnit.y) <= 1) {
      clashDamageDealt = Math.round(8 * enemyBonus);
      playerUnit.hp = Math.max(0, playerUnit.hp - clashDamageDealt);
      if (playerUnit.hp <= 0) {
        playerUnit.alive = false;
        playerUnit.koReason = "hp";
      }
    }
  }

  const playerStanceLabel = t(`combat:shared.stance.${playerStance}`);
  const aiStanceLabel = t(`combat:shared.stance.${aiStance}`);
  const summary =
    winner === "player"
      ? t("combat:duelSim.stancePlayerWin", {
          playerName: playerUnit.name,
          playerStance: playerStanceLabel,
          enemyName: enemyUnit.name,
          aiStance: aiStanceLabel,
        })
      : winner === "enemy"
      ? t("combat:duelSim.stanceEnemyWin", {
          enemyName: enemyUnit.name,
          aiStance: aiStanceLabel,
          playerName: playerUnit.name,
          playerStance: playerStanceLabel,
        })
      : t("combat:duelSim.stanceTie", { stance: playerStanceLabel });

  const resolution: StanceResolution = {
    turn: duel.turn,
    playerStance,
    aiStance,
    winner,
    damageMultiplierPlayer: winner === "player" ? playerBonus : 1.0,
    damageMultiplierEnemy: winner === "enemy" ? enemyBonus : 1.0,
    guardBrokenSide,
    qiGained,
    clashDamageDealt,
    summary,
  };

  duel.playerStance = playerStance;
  duel.aiStance = aiStance;
  duel.roundStanceWinner = winner;
  duel.lastStanceResolution = resolution;
  duel.logs.push(summary);
  updateDuelOutcome(duel);
  state.rngState = activeRng.getState();

  return resolution;
}

export function moveDuelUnit(
  state: WorldState,
  unitId: string,
  targetX: number,
  targetY: number,
  rng?: DeterministicRNG
): DuelActionResult {
  const duel = getActiveDuel(state);
  if (!duel || duel.outcome !== "ongoing") {
    return { ok: false, message: t("combat:duelSim.noActiveDuel") };
  }
  const unit = duel.units.find((u) => u.id === unitId && u.alive);
  if (!unit) {
    return { ok: false, message: t("combat:duelSim.invalidActor") };
  }
  if (unit.stunnedTurns > 0) {
    return { ok: false, message: t("combat:duelSim.stunnedCannotMove", { name: unit.name }) };
  }
  if (!inBounds(targetX, targetY)) {
    return { ok: false, message: t("combat:duelSim.outOfBounds") };
  }

  const dist = manhattan(unit.x, unit.y, targetX, targetY);
  if (dist === 0) {
    return { ok: false, message: t("combat:duelSim.alreadyAtTile") };
  }
  if (dist !== 1) {
    return { ok: false, message: t("combat:duelSim.moveOneTileOnly") };
  }
  if (unit.ap < 1) {
    return { ok: false, message: t("combat:duelSim.notEnoughAp") };
  }
  if (!isTilePassable(duel, targetX, targetY)) {
    return { ok: false, message: t("combat:duelSim.tileBlocked") };
  }

  unit.x = targetX;
  unit.y = targetY;
  unit.ap -= 1;

  // Burn hazard check
  const burn = duel.burnTiles.find((b) => b.x === targetX && b.y === targetY && b.turnsRemaining > 0);
  if (burn) {
    unit.hp = Math.max(0, unit.hp - burn.damage);
    duel.logs.push(t("combat:duelSim.steppedInFire", { name: unit.name, damage: burn.damage }));
    if (unit.hp <= 0) {
      unit.alive = false;
      unit.koReason = "hp";
    }
  }

  let alertRaised = 0;
  let reinforcementsSpawned = 0;
  if (duel.mode === "night_raid" && unit.isPlayer) {
    const activeRng = rng ?? new DeterministicRNG(state.rngState);
    const spotted = duel.units.some(
      (e) =>
        e.alive &&
        e.team === "enemy" &&
        manhattan(e.x, e.y, unit.x, unit.y) <= 2 &&
        !isProjectileBlockedByTable(duel, e.x, e.y, unit.x, unit.y)
    );
    if (spotted) {
      alertRaised = 25;
      reinforcementsSpawned = checkNightRaidAlertAndReinforce(state, duel, alertRaised, activeRng);
      state.rngState = activeRng.getState();
    }
  }

  const outcome = updateDuelOutcome(duel);
  return {
    ok: true,
    message: t("combat:duelSim.movedTo", { name: unit.name, x: targetX, y: targetY }),
    alertRaised,
    reinforcementsSpawned,
    outcome,
  };
}

export function flipDuelProp(
  state: WorldState,
  actorId: string,
  propId: string
): DuelActionResult {
  const duel = getActiveDuel(state);
  if (!duel || duel.outcome !== "ongoing") {
    return { ok: false, message: t("combat:duelSim.noActiveDuel") };
  }
  const actor = duel.units.find((u) => u.id === actorId && u.alive);
  const prop = duel.props.find((p) => p.id === propId);
  if (!actor || !prop || prop.kind !== "table" || prop.collapsed || prop.flipped) {
    return { ok: false, message: t("combat:duelSim.noFlippableTable") };
  }
  if (actor.ap < 1) {
    return { ok: false, message: t("combat:duelSim.notEnoughAp") };
  }
  if (manhattan(actor.x, actor.y, prop.x, prop.y) > 1) {
    return { ok: false, message: t("combat:duelSim.mustBeAdjacentToTable") };
  }

  actor.ap -= 1;
  prop.flipped = true;
  const dx = prop.x - actor.x;
  const dy = prop.y - actor.y;
  prop.coverDir =
    Math.abs(dx) >= Math.abs(dy)
      ? dx >= 0
        ? "E"
        : "W"
      : dy >= 0
      ? "S"
      : "N";
  actor.guard += 8;

  let instantKo = false;
  // Push adjacent foe around table or actor 1 tile away
  const adjacentFoe = duel.units.find(
    (u) =>
      u.alive &&
      u.team !== actor.team &&
      (manhattan(u.x, u.y, prop.x, prop.y) <= 1 || manhattan(u.x, u.y, actor.x, actor.y) <= 1)
  );
  if (adjacentFoe) {
    const pushX = Math.sign(adjacentFoe.x - prop.x) || Math.sign(adjacentFoe.x - actor.x) || 1;
    const pushY = pushX === 0 ? Math.sign(adjacentFoe.y - prop.y) : 0;
    const kb = applyKnockback(duel, adjacentFoe, pushX, pushY, 1);
    instantKo = kb.instantKo;
  }

  duel.logs.push(t("combat:duelSim.flippedTableLog", { name: actor.name }));
  const outcome = updateDuelOutcome(duel);
  return {
    ok: true,
    message: t("combat:duelSim.flippedTableMsg", { name: actor.name }),
    triggeredInstantKo: instantKo,
    outcome,
  };
}

export function strikeDuelProp(
  state: WorldState,
  actorId: string,
  propId: string,
  heavy = true,
  rng?: DeterministicRNG
): DuelActionResult {
  const duel = getActiveDuel(state);
  if (!duel || duel.outcome !== "ongoing") {
    return { ok: false, message: t("combat:duelSim.noActiveDuel") };
  }
  const actor = duel.units.find((u) => u.id === actorId && u.alive);
  const prop = duel.props.find((p) => p.id === propId);
  if (!actor || !prop || prop.collapsed) {
    return { ok: false, message: t("combat:duelSim.invalidProp") };
  }
  const costAp = heavy && prop.kind === "pillar" ? 1 : 1;
  if (actor.ap < costAp) {
    return { ok: false, message: t("combat:duelSim.notEnoughAp") };
  }
  if (manhattan(actor.x, actor.y, prop.x, prop.y) > 2) {
    return { ok: false, message: t("combat:duelSim.propTooFar") };
  }

  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  actor.ap -= costAp;

  if (prop.kind === "pillar") {
    if (heavy) {
      const res = collapsePillarProp(state, duel, prop, activeRng);
      const outcome = updateDuelOutcome(duel);
      state.rngState = activeRng.getState();
      return {
        ok: true,
        message: t("combat:duelSim.struckPillarMsg", { count: res.affectedCount }),
        collapsedPillar: true,
        alertRaised: duel.mode === "night_raid" ? 45 : 0,
        outcome,
      };
    }
    prop.hp = Math.max(0, prop.hp - 15);
    if (prop.hp <= 0) {
      collapsePillarProp(state, duel, prop, activeRng);
    }
  } else if (prop.kind === "brazier") {
    igniteBrazierProp(duel, prop);
    const outcome = updateDuelOutcome(duel);
    state.rngState = activeRng.getState();
    return {
      ok: true,
      message: t("combat:duelSim.struckBrazierMsg"),
      ignitedBrazier: true,
      outcome,
    };
  } else if (prop.kind === "table") {
    prop.collapsed = true;
    prop.hp = 0;
    duel.logs.push(t("combat:duelSim.smashedTableLog", { name: actor.name }));
  }

  const outcome = updateDuelOutcome(duel);
  state.rngState = activeRng.getState();
  return {
    ok: true,
    message: t("combat:duelSim.struckPropMsg", {
      prop: t(`combat:shared.propName.${prop.kind}`),
    }),
    outcome,
  };
}

export function playDuelCard(
  state: WorldState,
  attackerId: string,
  cardId: string,
  targetX: number,
  targetY: number,
  rng?: DeterministicRNG
): DuelActionResult {
  const duel = getActiveDuel(state);
  if (!duel || duel.outcome !== "ongoing") {
    return { ok: false, message: t("combat:duelSim.noActiveDuel") };
  }
  const attacker = duel.units.find((u) => u.id === attackerId && u.alive);
  if (!attacker) {
    return { ok: false, message: t("combat:duelSim.invalidAttacker") };
  }
  if (attacker.stunnedTurns > 0) {
    return { ok: false, message: t("combat:duelSim.stunnedCannotPlay", { name: attacker.name }) };
  }
  const cardIdx = attacker.hand.indexOf(cardId);
  if (cardIdx < 0) {
    return { ok: false, message: t("combat:duelSim.cardNotInHand") };
  }
  const cardDef: MartialCardDef | undefined = state.martialCards[cardId];
  if (!cardDef) {
    return { ok: false, message: t("combat:duelSim.cardDataMissing") };
  }
  if (attacker.ap < cardDef.apCost) {
    return { ok: false, message: t("combat:duelSim.notEnoughApForCard") };
  }
  if (attacker.qi < cardDef.qiCost) {
    return { ok: false, message: t("combat:duelSim.notEnoughQiForCard") };
  }
  if (!inBounds(targetX, targetY)) {
    return { ok: false, message: t("combat:duelSim.targetOutOfBounds") };
  }

  const dist = manhattan(attacker.x, attacker.y, targetX, targetY);
  if (cardDef.range === 0 && (targetX !== attacker.x || targetY !== attacker.y)) {
    // Allow targeting self or any tile for self-buff cards by normalizing
    targetX = attacker.x;
    targetY = attacker.y;
  } else if (cardDef.range > 0 && dist > cardDef.range) {
    return { ok: false, message: t("combat:duelSim.outOfCardRange", { range: cardDef.range }) };
  }

  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  attacker.ap -= cardDef.apCost;
  attacker.qi -= cardDef.qiCost;

  // Move card from hand to discardPile
  attacker.hand.splice(cardIdx, 1);
  attacker.discardPile.push(cardId);

  const effect = cardDef.effect ?? "none";

  // Flip-prop effect if targeting adjacent table
  if (effect === "flip_prop") {
    const adjTable = duel.props.find(
      (p) =>
        p.kind === "table" &&
        !p.collapsed &&
        !p.flipped &&
        manhattan(attacker.x, attacker.y, p.x, p.y) <= 1
    );
    if (adjTable) {
      adjTable.flipped = true;
      attacker.guard += 8;
    }
  }

  // Dash effect moves attacker toward target tile (stopping adjacent if occupied)
  if (effect.includes("dash") && dist > 1) {
    const stepX = Math.sign(targetX - attacker.x);
    const stepY = Math.sign(targetY - attacker.y);
    const candidates = [
      { x: targetX - stepX, y: targetY - stepY },
      { x: attacker.x + stepX, y: attacker.y + stepY },
    ];
    for (const c of candidates) {
      if (isTilePassable(duel, c.x, c.y)) {
        attacker.x = c.x;
        attacker.y = c.y;
        break;
      }
    }
  }

  // Check if targeting a destructible prop directly
  const propAtTarget = getPropAt(duel, targetX, targetY);
  let collapsedPillar = false;
  let ignitedBrazier = false;
  if (propAtTarget && !propAtTarget.collapsed) {
    if (propAtTarget.kind === "pillar") {
      const isHeavy =
        cardDef.apCost >= 2 ||
        cardDef.damage >= 28 ||
        effect.includes("stun") ||
        (cardDef.knockback ?? 0) > 0;
      if (isHeavy) {
        collapsePillarProp(state, duel, propAtTarget, activeRng);
        collapsedPillar = true;
      } else {
        propAtTarget.hp = Math.max(0, propAtTarget.hp - cardDef.damage);
        if (propAtTarget.hp <= 0) {
          collapsePillarProp(state, duel, propAtTarget, activeRng);
          collapsedPillar = true;
        }
      }
    } else if (propAtTarget.kind === "brazier") {
      igniteBrazierProp(duel, propAtTarget);
      ignitedBrazier = true;
    }
  }

  // Self effects: guard, heal, gain_qi
  if (effect.startsWith("guard_")) {
    const m = effect.match(/guard_(\d+)/);
    const g = m ? Number(m[1]) : 12;
    attacker.guard += g;
  } else if (effect === "counter_guard" || effect === "stun_guard") {
    attacker.guard += 12;
  }
  if (effect.includes("heal_")) {
    const m = effect.match(/heal_(\d+)/);
    const h = m ? Number(m[1]) : 18;
    attacker.hp = clamp(attacker.hp + h, 0, attacker.maxHp);
  }
  if (effect === "gain_qi_2") {
    attacker.qi = clamp(attacker.qi + 2, 0, attacker.maxQi);
  }

  // Ranged projectile blocking check
  const isRanged =
    cardDef.range >= 2 &&
    (effect.includes("ranged") ||
      effect.includes("poison") ||
      effect.includes("projectile"));
  const targetUnit = getUnitAt(duel, targetX, targetY);
  if (isRanged && targetUnit && isProjectileBlockedByTable(duel, attacker.x, attacker.y, targetX, targetY)) {
    duel.logs.push(
      t("combat:duelSim.projectileBlockedLog", {
        attacker: attacker.name,
        card: cardDef.name,
      })
    );
    const outcome = updateDuelOutcome(duel);
    state.rngState = activeRng.getState();
    return {
      ok: true,
      message: t("combat:duelSim.projectileBlockedMsg", { card: cardDef.name }),
      damageDealt: 0,
      collapsedPillar,
      ignitedBrazier,
      outcome,
    };
  }

  let damageDealt = 0;
  let instantKo = false;

  if (targetUnit && targetUnit.id !== attacker.id && cardDef.damage > 0) {
    let dmg =
      cardDef.damage +
      Math.round((attacker.martial - 60) * 0.25) +
      attacker.combatArt * 2;

    // Stance multiplier (+35% or +50% with stance_master)
    if (
      duel.roundStanceWinner === attacker.team ||
      (duel.roundStanceWinner === "player" && attacker.team === "player") ||
      (duel.roundStanceWinner === "enemy" && attacker.team === "enemy")
    ) {
      const mult = attacker.passives.includes("stance_master") ? 1.5 : 1.35;
      dmg = Math.round(dmg * mult);
    } else if (
      cardDef.stance &&
      duel.aiStance &&
      attacker.team === "player" &&
      resolveStanceWinner(cardDef.stance, duel.aiStance) === "player"
    ) {
      dmg = Math.round(dmg * 1.2);
    }

    // Inner art offensive passives
    if (
      (attacker.passives.includes("berserk_low_hp") ||
        attacker.passives.includes("crippled_surge")) &&
      attacker.hp < attacker.maxHp * 0.55
    ) {
      dmg = Math.round(dmg * 1.25);
    }

    // Guard / 护体 damage reduction
    const hasHuti =
      targetUnit.passives.includes("huti") ||
      targetUnit.passives.includes("shield") ||
      targetUnit.passives.includes("damage_reduction") ||
      targetUnit.passives.includes("counter_guard");
    if (hasHuti && targetUnit.guard > 0) {
      dmg = Math.round(dmg * 0.8);
    }

    const pierceGuard = effect === "pierce_guard";
    if (!pierceGuard && targetUnit.guard > 0) {
      const absorbed = Math.min(targetUnit.guard, dmg);
      targetUnit.guard -= absorbed;
      dmg -= absorbed;
    }

    dmg = Math.max(0, dmg);
    targetUnit.hp = Math.max(0, targetUnit.hp - dmg);
    damageDealt = dmg;

    if (targetUnit.hp <= 0) {
      targetUnit.alive = false;
      targetUnit.koReason = "hp";
    }

    // Inner art hit passives: 寒冰 (frost_slow) & 吸气 (qi_leech) & counter_guard
    if (attacker.passives.includes("frost_slow") && targetUnit.alive) {
      targetUnit.frostSlowTurns = Math.max(targetUnit.frostSlowTurns, 1);
    }
    if (attacker.passives.includes("qi_leech") && targetUnit.alive) {
      if (targetUnit.qi > 0) {
        targetUnit.qi -= 1;
        attacker.qi = clamp(attacker.qi + 1, 0, attacker.maxQi);
      }
    }
    if (targetUnit.passives.includes("counter_guard") && dist <= 1 && targetUnit.alive) {
      attacker.hp = Math.max(0, attacker.hp - 5);
      if (attacker.hp <= 0) {
        attacker.alive = false;
        attacker.koReason = "hp";
      }
    }

    // Status effects from card
    if (effect.includes("bleed") && targetUnit.alive) {
      targetUnit.bleedTurns = Math.max(targetUnit.bleedTurns, 2);
    }
    if (effect.includes("stun") && targetUnit.alive) {
      targetUnit.stunnedTurns = Math.max(targetUnit.stunnedTurns, 1);
    }

    // Knockback check (including cliff/parapet instant-KO)
    const kbDist = cardDef.knockback ?? 0;
    if (kbDist > 0 && targetUnit.alive) {
      const dirX = Math.sign(targetUnit.x - attacker.x);
      const dirY = dirX === 0 ? Math.sign(targetUnit.y - attacker.y) : 0;
      const kbRes = applyKnockback(duel, targetUnit, dirX, dirY, kbDist);
      instantKo = kbRes.instantKo;
    }

    // Retreat effect moves attacker 1 tile back
    if (effect === "retreat" && attacker.alive) {
      const rx = attacker.x - Math.sign(targetX - attacker.x);
      const ry = attacker.y - Math.sign(targetY - attacker.y);
      if (isTilePassable(duel, rx, ry)) {
        attacker.x = rx;
        attacker.y = ry;
      }
    }

    // Heavy strike near pillar can shake adjacent pillar if card explicitly has stun/heavy
    if (!collapsedPillar && cardDef.apCost >= 2 && effect === "stun") {
      const adjPillar = duel.props.find(
        (p) =>
          p.kind === "pillar" &&
          !p.collapsed &&
          manhattan(p.x, p.y, targetX, targetY) <= 1
      );
      if (adjPillar) {
        collapsePillarProp(state, duel, adjPillar, activeRng);
        collapsedPillar = true;
      }
    }
  }

  let alertRaised = 0;
  let reinforcementsSpawned = 0;
  if (
    duel.mode === "night_raid" &&
    attacker.team === "player" &&
    (cardDef.apCost >= 2 || cardDef.damage >= 28)
  ) {
    alertRaised = 30;
    reinforcementsSpawned = checkNightRaidAlertAndReinforce(state, duel, alertRaised, activeRng);
  }

  duel.logs.push(
    targetUnit
      ? t("combat:duelSim.cardHitLog", {
          attacker: attacker.name,
          card: cardDef.name,
          target: targetUnit.name,
          damage: damageDealt,
        })
      : t("combat:duelSim.cardSelfLog", {
          attacker: attacker.name,
          card: cardDef.name,
        })
  );

  const outcome = updateDuelOutcome(duel);
  state.rngState = activeRng.getState();

  return {
    ok: true,
    message: t("combat:duelSim.cardPlayedMsg", {
      attacker: attacker.name,
      card: cardDef.name,
    }),
    damageDealt,
    triggeredInstantKo: instantKo,
    collapsedPillar,
    ignitedBrazier,
    alertRaised,
    reinforcementsSpawned,
    outcome,
  };
}

function beginUnitTurn(
  duel: DuelState,
  unit: DuelUnit,
  rng: DeterministicRNG
): void {
  if (!unit.alive) return;

  // Burn tile damage
  const burn = duel.burnTiles.find((b) => b.x === unit.x && b.y === unit.y && b.turnsRemaining > 0);
  if (burn) {
    unit.hp = Math.max(0, unit.hp - burn.damage);
    duel.logs.push(t("combat:duelSim.turnStartBurnLog", { name: unit.name, damage: burn.damage }));
    if (unit.hp <= 0) {
      unit.alive = false;
      unit.koReason = "hp";
      return;
    }
  }

  // Bleed damage
  if (unit.bleedTurns > 0) {
    unit.bleedTurns -= 1;
    unit.hp = Math.max(0, unit.hp - 6);
    if (unit.hp <= 0) {
      unit.alive = false;
      unit.koReason = "hp";
      return;
    }
  }

  // Inner art regen_hp & huti
  if (unit.passives.includes("regen_hp")) {
    unit.hp = clamp(unit.hp + 5, 0, unit.maxHp);
  }
  if (
    unit.passives.includes("huti") ||
    unit.passives.includes("shield") ||
    unit.passives.includes("damage_reduction") ||
    unit.passives.includes("counter_guard")
  ) {
    unit.guard = Math.max(unit.guard, 6);
  }

  // Qi regen
  unit.qi = clamp(unit.qi + unit.qiRegen, 0, unit.maxQi);

  // Stun / Frost Slow AP adjustment
  if (unit.stunnedTurns > 0) {
    unit.stunnedTurns -= 1;
    unit.ap = 0;
  } else if (unit.frostSlowTurns > 0) {
    unit.frostSlowTurns -= 1;
    unit.ap = Math.max(1, unit.maxAp - 1);
  } else {
    unit.ap = unit.maxAp;
  }

  duel.deckReshuffles += drawCardsForUnit(unit, DUEL_HAND_REFILL_SIZE, rng);
}

export function discardDuelCard(
  state: WorldState,
  unitId: string,
  cardId: string
): DuelActionResult {
  const duel = getActiveDuel(state);
  if (!duel || duel.outcome !== "ongoing") {
    return { ok: false, message: t("combat:duelSim.noActiveDuel") };
  }
  const unit = duel.units.find((u) => u.id === unitId && u.alive);
  if (!unit) {
    return { ok: false, message: t("combat:duelSim.invalidUnit") };
  }
  const idx = unit.hand.indexOf(cardId);
  if (idx < 0) {
    return { ok: false, message: t("combat:duelSim.cardNotInHand") };
  }
  unit.hand.splice(idx, 1);
  unit.discardPile.push(cardId);
  return {
    ok: true,
    message: t("combat:duelSim.discardedCardMsg", { name: unit.name }),
    outcome: duel.outcome,
  };
}

export function endDuelPlayerTurn(
  state: WorldState,
  rng?: DeterministicRNG
): DuelActionResult {
  const duel = getActiveDuel(state);
  if (!duel || duel.outcome !== "ongoing") {
    return { ok: false, message: t("combat:duelSim.noActiveDuel") };
  }
  const activeRng = rng ?? new DeterministicRNG(state.rngState);

  duel.activeTeam = "enemy";
  for (const u of duel.units) {
    if (u.team === "enemy" && u.alive) {
      beginUnitTurn(duel, u, activeRng);
    }
  }

  const outcome = updateDuelOutcome(duel);
  state.rngState = activeRng.getState();
  return {
    ok: true,
    message: t("combat:duelSim.endPlayerTurnMsg"),
    outcome,
  };
}

export function stepDuelAiTurn(
  state: WorldState,
  rng?: DeterministicRNG
): DuelActionResult {
  const duel = getActiveDuel(state);
  if (!duel || duel.outcome !== "ongoing") {
    return { ok: false, message: t("combat:duelSim.noActiveDuel") };
  }
  const activeRng = rng ?? new DeterministicRNG(state.rngState);

  if (duel.activeTeam === "player") {
    endDuelPlayerTurn(state, activeRng);
    if (duel.outcome !== "ongoing") {
      return {
        ok: true,
        message: t("combat:duelSim.duelDecided"),
        outcome: duel.outcome,
      };
    }
  }

  // Ensure stance resolution happened for the round if player didn't commit yet
  if (duel.roundStanceWinner === null) {
    const playerStance: DuelStance = duel.playerStance ?? "xuanwu";
    commitStancesAndResolve(state, playerStance, undefined, activeRng);
  }

  const aiUnits = duel.units.filter((u) => u.team === "enemy" && u.alive);
  for (const ai of aiUnits) {
    if (duel.outcome !== "ongoing") break;
    if (ai.ap <= 0 || ai.stunnedTurns > 0) continue;

    // Pick nearest player-team target (prioritize VIP in escort_vip)
    const targets = duel.units
      .filter((u) => u.team === "player" && u.alive)
      .sort((a, b) => {
        if (duel.mode === "escort_vip") {
          if (a.isVip && !b.isVip) return -1;
          if (!a.isVip && b.isVip) return 1;
        }
        return manhattan(ai.x, ai.y, a.x, a.y) - manhattan(ai.x, ai.y, b.x, b.y);
      });
    const target = targets[0];
    if (!target) break;

    // Night raid LOS detection
    if (duel.mode === "night_raid") {
      const playerUnit = duel.units.find((u) => u.isPlayer && u.alive);
      if (
        playerUnit &&
        manhattan(ai.x, ai.y, playerUnit.x, playerUnit.y) <= 3 &&
        !isProjectileBlockedByTable(duel, ai.x, ai.y, playerUnit.x, playerUnit.y)
      ) {
        checkNightRaidAlertAndReinforce(state, duel, 20, activeRng);
      }
    }

    // Try up to 2 actions per AI turn
    for (let act = 0; act < 3 && ai.ap > 0 && ai.alive && duel.outcome === "ongoing"; act++) {
      const dist = manhattan(ai.x, ai.y, target.x, target.y);

      // Find best affordable card
      const playable = ai.hand
        .map((cid) => ({ cid, def: state.martialCards[cid] }))
        .filter((x): x is { cid: string; def: MartialCardDef } => {
          if (!x.def) return false;
          if (x.def.apCost > ai.ap || x.def.qiCost > ai.qi) return false;
          if (x.def.range === 0) return ai.hp < ai.maxHp * 0.7;
          return dist <= x.def.range;
        })
        .sort((a, b) => b.def.damage - a.def.damage);

      if (playable.length > 0) {
        const chosen = playable[0]!;
        const tx = chosen.def.range === 0 ? ai.x : target.x;
        const ty = chosen.def.range === 0 ? ai.y : target.y;
        playDuelCard(state, ai.id, chosen.cid, tx, ty, activeRng);
        continue;
      }

      // Otherwise move 1 step closer to target
      const candidates = [
        { x: ai.x + Math.sign(target.x - ai.x), y: ai.y },
        { x: ai.x, y: ai.y + Math.sign(target.y - ai.y) },
        { x: ai.x + 1, y: ai.y },
        { x: ai.x - 1, y: ai.y },
        { x: ai.x, y: ai.y + 1 },
        { x: ai.x, y: ai.y - 1 },
      ].filter(
        (c, idx, arr) =>
          (c.x !== ai.x || c.y !== ai.y) &&
          arr.findIndex((o) => o.x === c.x && o.y === c.y) === idx &&
          isTilePassable(duel, c.x, c.y)
      );

      candidates.sort(
        (a, b) =>
          manhattan(a.x, a.y, target.x, target.y) -
          manhattan(b.x, b.y, target.x, target.y)
      );

      const bestMove = candidates[0];
      if (!bestMove) break;
      const moveRes = moveDuelUnit(state, ai.id, bestMove.x, bestMove.y, activeRng);
      if (!moveRes.ok) break;
    }
  }

  // Tick burn hazards down
  duel.burnTiles = duel.burnTiles
    .map((b) => ({ ...b, turnsRemaining: b.turnsRemaining - 1 }))
    .filter((b) => b.turnsRemaining > 0);

  // Advance to next player turn if still ongoing
  if (duel.outcome === "ongoing") {
    duel.turn += 1;
    duel.activeTeam = "player";
    duel.playerStance = null;
    duel.aiStance = null;
    duel.roundStanceWinner = null;
    for (const u of duel.units) {
      if (u.team === "player" && u.alive) {
        beginUnitTurn(duel, u, activeRng);
      }
    }
    updateDuelOutcome(duel);
  }

  state.rngState = activeRng.getState();
  return {
    ok: true,
    message:
      duel.outcome === "ongoing"
        ? t("combat:duelSim.nextTurnMsg", { turn: duel.turn })
        : t("combat:duelSim.duelOutcomeMsg", {
            outcome: t(`combat:shared.duelOutcome.${duel.outcome}`),
          }),
    outcome: duel.outcome,
  };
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

  if (player && primaryEnemy && isSparring) {
    // Friendly martial sparring: point-to-stop, never scars/cripples/executes, grants martial XP & camaraderie
    const xpGain = 30;
    sparringXpGained = xpGain;
    player.artXp = player.artXp ?? {};
    const nextXp = (player.artXp.combat ?? 0) + xpGain;
    if (nextXp >= 100 && player.arts.combat < 5) {
      player.arts.combat = clamp(player.arts.combat + 1, 1, 5);
      player.artXp.combat = nextXp - 100;
    } else {
      player.artXp.combat = nextXp;
    }
    primaryEnemy.affinityToPlayer = clamp(primaryEnemy.affinityToPlayer + 8, -100, 100);
    const learnCandidates = primaryEnemy.martialCards.filter(
      (cid) => !player.martialCards.includes(cid) && state.martialCards[cid] !== undefined
    );
    const learnChance = 0.35 + player.stats.intellect / 300;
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
      const learnChance = 0.45 + player.stats.intellect / 250;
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
          (t) => t.category === "impairment" && !primaryEnemy.traits.includes(t.id)
        )?.id ??
        Object.values(state.traits).find((t) => t.category === "impairment")?.id ??
        "internal_wound";
      if (!primaryEnemy.traits.includes(impTrait)) {
        primaryEnemy.traits.push(impTrait);
      }
      primaryEnemy.stats.martial = clamp(primaryEnemy.stats.martial - 10, 5, 100);
      primaryEnemy.affinityToPlayer = clamp(
        primaryEnemy.affinityToPlayer - 45,
        -100,
        100
      );
      player.infamy = clamp(player.infamy + 18, 0, 10_000);
      state.vars[`feared_${primaryEnemy.id}_${player.id}`] = 1;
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
      player.infamy = clamp(player.infamy + 28, 0, 10_000);
      player.fame = clamp(player.fame + 20, 0, 10_000);

      // Loot weapon or treasure
      const lootable = primaryEnemy.treasures.find((id) => {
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

      // Spawn slain_kin_or_master vendetta edges on target's kin & org mates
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

      summary = t("combat:duelSim.fateExecute", {
        player: player.name,
        enemy: primaryEnemy.name,
      });
    }
  } else {
    summary = t("combat:duelSim.fateGenericWin");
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
      (state.pendingBattle.outcome === "ongoing" ||
        state.pendingBattle["status"] === "ongoing")
  );
  const cont = duel.continuation ?? (isBattleCutIn ? null : state.pendingContinuation) ?? null;
  const mode = duel.mode;
  const turnsElapsed = duel.turn;
  const vipSurvived =
    mode !== "escort_vip" ||
    Boolean(duel.units.find((u) => u.isVip && u.alive));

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
      (state.pendingBattle.outcome === "ongoing" ||
        state.pendingBattle["status"] === "ongoing")
  );
  const cont = duel.continuation ?? (isBattleCutIn ? null : state.pendingContinuation) ?? null;

  let defeatAdventure: DefeatAdventureResult | undefined;
  let sparringXpGained: number | undefined;
  const player = state.characters[state.playerCharId];
  const primaryEnemy = enemyCharIds[0] ? state.characters[enemyCharIds[0]] : undefined;

  if (outcome === "lose" && isSparring) {
    // Friendly dojo / martial spar: NEVER scars, cripples, imprisons, or exiles (nor free-heals stamina)!
    const xpGain = 20;
    sparringXpGained = xpGain;
    if (player) {
      player.health = Math.max(1, player.health);
      player.artXp = player.artXp ?? {};
      const nextXp = (player.artXp.combat ?? 0) + xpGain;
      if (nextXp >= 100 && player.arts.combat < 5) {
        player.arts.combat = clamp(player.arts.combat + 1, 1, 5);
        player.artXp.combat = nextXp - 100;
      } else {
        player.artXp.combat = nextXp;
      }
    }
    if (primaryEnemy) {
      primaryEnemy.affinityToPlayer = clamp(primaryEnemy.affinityToPlayer + 3, -100, 100);
    }
  } else if (
    outcome === "lose" &&
    options.triggerDefeatAdventureOnLoss !== false
  ) {
    defeatAdventure = resolveDefeatAdventure(state, state.playerCharId, {
      context: "duel",
      victorCharId: enemyCharIds[0],
      rng: activeRng,
      narrative,
    });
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
      outcome === "lose" ? "lose" : "win",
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
// Romance of the Three Kingdoms IX (三国志9) Style Personal Duel Engine
// Pure deterministic simulation: 4-policy clash matrix + learned martial
// finishers + Inner Art passives + multi-enemy gauntlet progression.
// ============================================================================

export const SAN9_MAX_BOUTS = 10;

function createInitialSan9State(duel: DuelState): DuelSan9State {
  const enemies = duel.units.filter((u) => u.team === "enemy");
  const firstAlive = enemies.find((u) => u.alive) ?? enemies[0];
  return {
    bout: 0,
    maxBouts: SAN9_MAX_BOUTS,
    playerPolicy: "aggressive",
    enemyPolicy: "aggressive",
    playerSpirit: duel.mode === "night_raid" ? 55 : 35,
    enemySpirit: 25,
    momentum: duel.mode === "night_raid" ? 18 : 0,
    activeEnemyUnitId: firstAlive?.id ?? "",
    defeatedEnemyCount: enemies.filter((u) => !u.alive).length,
    totalEnemyCount: enemies.length,
    lastBout: null,
    boutHistory: [],
    queuedFinisherCardId: null,
  };
}

export function ensureSan9State(duel: DuelState): DuelSan9State {
  if (!duel.san9) {
    duel.san9 = createInitialSan9State(duel);
  }
  const activeEnemy = duel.units.find(
    (u) => u.id === duel.san9!.activeEnemyUnitId && u.team === "enemy" && u.alive
  );
  if (!activeEnemy) {
    const nextAlive = duel.units.find((u) => u.team === "enemy" && u.alive);
    if (nextAlive) {
      duel.san9.activeEnemyUnitId = nextAlive.id;
    }
  }
  return duel.san9;
}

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
  if (playerPolicy === enemyPolicy) {
    if (playerPolicy === "aggressive") {
      return {
        advantage: "even",
        playerAtkMult: 1.25,
        enemyAtkMult: 1.25,
        playerParryCounter: false,
        enemyParryCounter: false,
        playerInterrupt: false,
        enemyInterrupt: false,
      };
    }
    if (playerPolicy === "defensive") {
      return {
        advantage: "even",
        playerAtkMult: 0.65,
        enemyAtkMult: 0.65,
        playerParryCounter: false,
        enemyParryCounter: false,
        playerInterrupt: false,
        enemyInterrupt: false,
      };
    }
    return {
      advantage: "even",
      playerAtkMult: 1.0,
      enemyAtkMult: 1.0,
      playerParryCounter: false,
      enemyParryCounter: false,
      playerInterrupt: false,
      enemyInterrupt: false,
    };
  }

  // Aggressive > Feint, Aggressive > Focus (pressure)
  if (playerPolicy === "aggressive" && enemyPolicy === "feint") {
    return {
      advantage: "player",
      playerAtkMult: 1.35,
      enemyAtkMult: 0.78,
      playerParryCounter: false,
      enemyParryCounter: false,
      playerInterrupt: false,
      enemyInterrupt: false,
    };
  }
  if (enemyPolicy === "aggressive" && playerPolicy === "feint") {
    return {
      advantage: "enemy",
      playerAtkMult: 0.78,
      enemyAtkMult: 1.35,
      playerParryCounter: false,
      enemyParryCounter: false,
      playerInterrupt: false,
      enemyInterrupt: false,
    };
  }

  // Defensive > Aggressive (Parry Counter!)
  if (playerPolicy === "defensive" && enemyPolicy === "aggressive") {
    return {
      advantage: "player",
      playerAtkMult: 1.05,
      enemyAtkMult: 0.55,
      playerParryCounter: true,
      enemyParryCounter: false,
      playerInterrupt: false,
      enemyInterrupt: false,
    };
  }
  if (enemyPolicy === "defensive" && playerPolicy === "aggressive") {
    return {
      advantage: "enemy",
      playerAtkMult: 0.55,
      enemyAtkMult: 1.05,
      playerParryCounter: false,
      enemyParryCounter: true,
      playerInterrupt: false,
      enemyInterrupt: false,
    };
  }

  // Feint > Defensive & Feint > Focus (Guard Break / Interrupt!)
  if (playerPolicy === "feint" && (enemyPolicy === "defensive" || enemyPolicy === "focus")) {
    return {
      advantage: "player",
      playerAtkMult: 1.32,
      enemyAtkMult: 0.72,
      playerParryCounter: false,
      enemyParryCounter: false,
      playerInterrupt: true,
      enemyInterrupt: false,
    };
  }
  if (enemyPolicy === "feint" && (playerPolicy === "defensive" || playerPolicy === "focus")) {
    return {
      advantage: "enemy",
      playerAtkMult: 0.72,
      enemyAtkMult: 1.32,
      playerParryCounter: false,
      enemyParryCounter: false,
      playerInterrupt: false,
      enemyInterrupt: true,
    };
  }

  // Focus vs Aggressive (player/enemy takes extra pressure while building spirit)
  if (playerPolicy === "focus" && enemyPolicy === "aggressive") {
    return {
      advantage: "enemy",
      playerAtkMult: 0.85,
      enemyAtkMult: 1.22,
      playerParryCounter: false,
      enemyParryCounter: false,
      playerInterrupt: false,
      enemyInterrupt: false,
    };
  }
  if (enemyPolicy === "focus" && playerPolicy === "aggressive") {
    return {
      advantage: "player",
      playerAtkMult: 1.22,
      enemyAtkMult: 0.85,
      playerParryCounter: false,
      enemyParryCounter: false,
      playerInterrupt: false,
      enemyInterrupt: false,
    };
  }

  // Focus vs Defensive (calm buildup)
  return {
    advantage: "even",
    playerAtkMult: playerPolicy === "focus" ? 0.85 : 0.9,
    enemyAtkMult: enemyPolicy === "focus" ? 0.85 : 0.9,
    playerParryCounter: false,
    enemyParryCounter: false,
    playerInterrupt: false,
    enemyInterrupt: false,
  };
}

function collectUnitUniqueCardDefs(state: WorldState, unit: DuelUnit): MartialCardDef[] {
  const allIds = [...unit.hand, ...unit.drawPile, ...unit.discardPile];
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

function computeFinisherSpiritCost(card: MartialCardDef): number {
  const qi = Math.max(0, card.qiCost ?? 1);
  if (isHealCardDef(card)) {
    return 40;
  }
  return clamp(35 + qi * 15, 35, 80);
}

export function getSan9FinisherOptions(state: WorldState): DuelFinisherOption[] {
  const duel = getActiveDuel(state);
  if (!duel) return [];
  const san9 = ensureSan9State(duel);
  const playerUnit = duel.units.find((u) => u.isPlayer && u.alive);
  if (!playerUnit) return [];

  const defs = collectUnitUniqueCardDefs(state, playerUnit);
  const dmgCards = defs
    .filter((d) => (d.damage ?? 0) > 0)
    .sort((a, b) => (b.damage ?? 0) - (a.damage ?? 0) || a.id.localeCompare(b.id));
  const healCards = defs
    .filter((d) => isHealCardDef(d))
    .sort((a, b) => getCardHealAmount(b) - getCardHealAmount(a) || a.id.localeCompare(b.id));

  const picked: MartialCardDef[] = [...dmgCards.slice(0, 3)];
  if (healCards[0]) {
    picked.push(healCards[0]);
  } else if (dmgCards[3]) {
    picked.push(dmgCards[3]);
  }

  const enemyUnit =
    duel.units.find((u) => u.id === san9.activeEnemyUnitId && u.team === "enemy" && u.alive) ??
    duel.units.find((u) => u.team === "enemy" && u.alive) ??
    null;

  return picked.map((def) => {
    const spiritCost = computeFinisherSpiritCost(def);
    const isHeal = isHealCardDef(def);
    const heal = isHeal
      ? Math.max(24, getCardHealAmount(def) + Math.round(playerUnit.combatArt * 5) + 12)
      : 0;
    const finBase = isHeal
      ? 0
      : Math.round((def.damage ?? 22) * 1.4 + playerUnit.martial * 0.35 + playerUnit.combatArt * 5);
    const estimatedDamage = isHeal
      ? 0
      : enemyUnit
      ? computeSan9StrikeDamage(playerUnit, enemyUnit, 1.0, false, false, finBase)
      : Math.max(6, finBase);
    return {
      cardId: def.id,
      name: def.name,
      description: def.description,
      spiritCost,
      damage: def.damage ?? 0,
      estimatedDamage,
      heal,
      isHeal,
      ready: san9.playerSpirit >= spiritCost,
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

function chooseAiSan9Policy(
  enemy: DuelUnit,
  player: DuelUnit,
  san9: DuelSan9State,
  rng: DeterministicRNG
): DuelPolicy {
  const enemyHpRatio = enemy.hp / Math.max(1, enemy.maxHp);
  const weights: Record<DuelPolicy, number> = {
    aggressive: enemy.martial >= player.martial ? 34 : 24,
    defensive: enemyHpRatio < 0.45 ? 36 : 22,
    focus: san9.enemySpirit < 55 ? 26 : 10,
    feint: enemy.intellect >= 75 ? 30 : 20,
  };
  // Mild adaptation against repeated player policy
  if (san9.lastBout) {
    if (san9.lastBout.playerPolicy === "aggressive") weights.defensive += 10;
    if (san9.lastBout.playerPolicy === "defensive") weights.feint += 10;
    if (san9.lastBout.playerPolicy === "focus") weights.feint += 12;
    if (san9.lastBout.playerPolicy === "feint") weights.aggressive += 10;
  }
  const total = weights.aggressive + weights.defensive + weights.focus + weights.feint;
  let roll = rng.next() * total;
  const order: DuelPolicy[] = ["aggressive", "defensive", "focus", "feint"];
  for (const p of order) {
    roll -= weights[p];
    if (roll <= 0) return p;
  }
  return "aggressive";
}

function computeSan9StrikeDamage(
  attacker: DuelUnit,
  defender: DuelUnit,
  atkMult: number,
  isCrit: boolean,
  hasAdvantage: boolean,
  baseOverride?: number
): number {
  let base =
    baseOverride ??
    clamp(
      Math.round(attacker.martial * 0.34 + attacker.combatArt * 4.5 - defender.martial * 0.1 + 8),
      11,
      46
    );
  if (hasAdvantage && attacker.passives.includes("stance_master")) {
    atkMult *= 1.3;
  }
  if (attacker.passives.includes("berserk_low_hp") && attacker.hp / Math.max(1, attacker.maxHp) < 0.45) {
    atkMult *= 1.25;
  }
  if (attacker.passives.includes("crippled_surge") && attacker.hp / Math.max(1, attacker.maxHp) < 0.5) {
    atkMult *= 1.2;
  }
  let dmg = Math.round(base * atkMult * (isCrit ? 1.45 : 1));
  if (defender.passives.includes("huti")) {
    dmg = Math.round(dmg * 0.85);
  }
  return Math.max(6, dmg);
}

export function resolveDuelBout(
  state: WorldState,
  options: { policy?: DuelPolicy; finisherCardId?: string | null } = {},
  rng?: DeterministicRNG
): DuelBoutResult | null {
  const duel = getActiveDuel(state);
  if (!duel || duel.outcome !== "ongoing") return null;

  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  const san9 = ensureSan9State(duel);
  const player = duel.units.find((u) => u.isPlayer && u.alive);
  const enemy = duel.units.find(
    (u) => u.id === san9.activeEnemyUnitId && u.team === "enemy" && u.alive
  );
  if (!player || !enemy) {
    duel.outcome = player ? "win" : "lose";
    state.rngState = activeRng.getState();
    return null;
  }

  const playerPolicy = options.policy ?? san9.playerPolicy;
  san9.playerPolicy = playerPolicy;
  const enemyPolicy = chooseAiSan9Policy(enemy, player, san9, activeRng);
  san9.enemyPolicy = enemyPolicy;

  san9.bout += 1;
  duel.turn = san9.bout;

  // Inner art start-of-bout HP regen & bleed ticks
  for (const u of [player, enemy]) {
    if (u.passives.includes("regen_hp") && u.hp < u.maxHp) {
      u.hp = clamp(u.hp + Math.max(5, Math.round(u.maxHp * 0.06)), 1, u.maxHp);
    }
    if (u.bleedTurns > 0 && u.hp > 1) {
      u.hp = Math.max(1, u.hp - 6);
      u.bleedTurns -= 1;
    }
  }

  const matchup = evaluatePolicyMatchup(playerPolicy, enemyPolicy);
  // Tier-3 Inner Art "bati" (霸体) resists guard-break / interrupt spirit drain
  if (player.passives.includes("bati") && matchup.enemyInterrupt) {
    matchup.enemyInterrupt = false;
  }
  if (enemy.passives.includes("bati") && matchup.playerInterrupt) {
    matchup.playerInterrupt = false;
  }
  const exchanges: DuelBoutExchange[] = [];
  let stepIdx = 0;
  let totalPlayerDmg = 0;
  let totalEnemyDmg = 0;

  // Check queued / explicit player finisher
  const requestedFinisher =
    options.finisherCardId !== undefined ? options.finisherCardId : san9.queuedFinisherCardId;
  san9.queuedFinisherCardId = null;

  let playerFinisherDef: MartialCardDef | null = null;
  if (requestedFinisher) {
    const finOpt = getSan9FinisherOptions(state).find((o) => o.cardId === requestedFinisher);
    if (finOpt && finOpt.ready) {
      playerFinisherDef = state.martialCards[finOpt.cardId] ?? null;
      if (playerFinisherDef) {
        san9.playerSpirit = clamp(san9.playerSpirit - finOpt.spiritCost, 0, 100);
      }
    }
  }

  // Decide if AI unleashes a finisher (when spirit >= 65 and not interrupted)
  let enemyFinisherDef: MartialCardDef | null = null;
  if (san9.enemySpirit >= 65 && !matchup.playerInterrupt && activeRng.next() < 0.65) {
    const enemyCards = collectUnitUniqueCardDefs(state, enemy)
      .filter((c) => (c.damage ?? 0) > 0)
      .sort((a, b) => (b.damage ?? 0) - (a.damage ?? 0));
    const bestEnemyCard = enemyCards[0];
    if (bestEnemyCard) {
      const cost = computeFinisherSpiritCost(bestEnemyCard);
      if (san9.enemySpirit >= cost) {
        enemyFinisherDef = bestEnemyCard;
        san9.enemySpirit = clamp(san9.enemySpirit - cost, 0, 100);
      }
    }
  }

  // Spirit gain from policies (focus gives huge surge unless interrupted by feint)
  const playerSpiritGain =
    playerPolicy === "focus"
      ? matchup.enemyInterrupt
        ? 5
        : 36
      : playerPolicy === "defensive"
      ? 22
      : 16;
  const enemySpiritGain =
    enemyPolicy === "focus"
      ? matchup.playerInterrupt
        ? 5
        : 34
      : enemyPolicy === "defensive"
      ? 20
      : 15;

  if (matchup.playerInterrupt) {
    san9.enemySpirit = clamp(san9.enemySpirit - 18, 0, 100);
  }
  if (matchup.enemyInterrupt) {
    san9.playerSpirit = clamp(san9.playerSpirit - 18, 0, 100);
  }

  // Exchange 1: Player Action (Finisher or Policy Strike / Guard Break)
  if (playerFinisherDef) {
    const isHeal = isHealCardDef(playerFinisherDef);
    if (isHeal) {
      const healAmt = Math.max(
        24,
        getCardHealAmount(playerFinisherDef) + Math.round(player.combatArt * 5) + 12
      );
      player.hp = clamp(player.hp + healAmt, 1, player.maxHp);
      san9.momentum = clamp(san9.momentum + 14, -100, 100);
      exchanges.push({
        step: stepIdx++,
        actor: "player",
        kind: "heal",
        skillName: playerFinisherDef.name,
        damage: 0,
        heal: healAmt,
        playerHpAfter: player.hp,
        enemyHpAfter: enemy.hp,
        playerSpiritAfter: san9.playerSpirit,
        enemySpiritAfter: san9.enemySpirit,
        callout: t("combat:duelSim.san9.finisherHeal", {
          actor: player.name,
          skill: playerFinisherDef.name,
          heal: healAmt,
        }),
      });
    } else {
      const finBase = Math.round(
        (playerFinisherDef.damage ?? 22) * 1.4 + player.martial * 0.35 + player.combatArt * 5
      );
      const isCrit = activeRng.next() < 0.22;
      const dmg = computeSan9StrikeDamage(
        player,
        enemy,
        Math.max(1.05, matchup.playerAtkMult),
        isCrit,
        matchup.advantage === "player",
        finBase
      );
      enemy.hp = Math.max(0, enemy.hp - dmg);
      totalPlayerDmg += dmg;
      san9.momentum = clamp(san9.momentum + 26, -100, 100);
      if (player.passives.includes("qi_leech")) {
        san9.playerSpirit = clamp(san9.playerSpirit + 12, 0, 100);
      }
      if (player.passives.includes("frost_slow")) {
        san9.enemySpirit = clamp(san9.enemySpirit - 10, 0, 100);
      }
      if ((playerFinisherDef.effect ?? "").toLowerCase().includes("bleed")) {
        enemy.bleedTurns = Math.max(enemy.bleedTurns, 2);
      }
      exchanges.push({
        step: stepIdx++,
        actor: "player",
        kind: "finisher",
        skillName: playerFinisherDef.name,
        damage: dmg,
        crit: isCrit,
        playerHpAfter: player.hp,
        enemyHpAfter: enemy.hp,
        playerSpiritAfter: san9.playerSpirit,
        enemySpiritAfter: san9.enemySpirit,
        callout: t("combat:duelSim.san9.finisherHit", {
          actor: player.name,
          target: enemy.name,
          skill: playerFinisherDef.name,
          damage: dmg,
        }),
      });
    }
  } else {
    const critChance = clamp(
      0.1 + (player.martial - enemy.martial) * 0.002 + (playerPolicy === "aggressive" ? 0.08 : 0),
      0.06,
      0.32
    );
    const isCrit = activeRng.next() < critChance;
    const jitter = 0.92 + activeRng.next() * 0.16;
    const dmg = computeSan9StrikeDamage(
      player,
      enemy,
      matchup.playerAtkMult * jitter,
      isCrit,
      matchup.advantage === "player"
    );
    enemy.hp = Math.max(0, enemy.hp - dmg);
    totalPlayerDmg += dmg;
    san9.momentum = clamp(san9.momentum + (matchup.advantage === "player" ? 16 : 6), -100, 100);
    if (player.passives.includes("qi_leech")) {
      san9.playerSpirit = clamp(san9.playerSpirit + 10, 0, 100);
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
      playerHpAfter: player.hp,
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

  // Exchange 2: Enemy Strike / Finisher (if enemy survived Exchange 1)
  if (enemy.hp > 0) {
    if (enemyFinisherDef) {
      const finBase = Math.round(
        (enemyFinisherDef.damage ?? 20) * 1.3 + enemy.martial * 0.32 + enemy.combatArt * 4.5
      );
      const isCrit = activeRng.next() < 0.16;
      const dmg = computeSan9StrikeDamage(
        enemy,
        player,
        Math.max(0.95, matchup.enemyAtkMult),
        isCrit,
        matchup.advantage === "enemy",
        finBase
      );
      player.hp = Math.max(0, player.hp - dmg);
      totalEnemyDmg += dmg;
      san9.momentum = clamp(san9.momentum - 22, -100, 100);
      exchanges.push({
        step: stepIdx++,
        actor: "enemy",
        kind: "finisher",
        skillName: enemyFinisherDef.name,
        damage: dmg,
        crit: isCrit,
        playerHpAfter: player.hp,
        enemyHpAfter: enemy.hp,
        playerSpiritAfter: san9.playerSpirit,
        enemySpiritAfter: san9.enemySpirit,
        callout: t("combat:duelSim.san9.finisherHit", {
          actor: enemy.name,
          target: player.name,
          skill: enemyFinisherDef.name,
          damage: dmg,
        }),
      });
    } else {
      const critChance = clamp(
        0.09 + (enemy.martial - player.martial) * 0.002 + (enemyPolicy === "aggressive" ? 0.07 : 0),
        0.05,
        0.28
      );
      const isCrit = activeRng.next() < critChance;
      const jitter = 0.92 + activeRng.next() * 0.16;
      const dmg = computeSan9StrikeDamage(
        enemy,
        player,
        matchup.enemyAtkMult * jitter,
        isCrit,
        matchup.advantage === "enemy"
      );
      player.hp = Math.max(0, player.hp - dmg);
      totalEnemyDmg += dmg;
      san9.momentum = clamp(san9.momentum - (matchup.advantage === "enemy" ? 16 : 6), -100, 100);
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
        enemyHpAfter: enemy.hp,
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

  // Exchange 3: Parry Counter Riposte (San9 iconic defensive counter!)
  if (player.hp > 0 && enemy.hp > 0 && matchup.playerParryCounter) {
    const bonus = player.passives.includes("counter_guard") ? 10 : 0;
    const counterDmg = Math.max(12, Math.round(player.martial * 0.26 + player.combatArt * 3.5 + bonus));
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
  } else if (player.hp > 0 && enemy.hp > 0 && matchup.enemyParryCounter) {
    const bonus = enemy.passives.includes("counter_guard") ? 8 : 0;
    const counterDmg = Math.max(10, Math.round(enemy.martial * 0.24 + enemy.combatArt * 3 + bonus));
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

  // Exchange 4: Traveling Companion Assist Strike (non-sparring real fights, once per duel)
  if (!duel.isSparring && player.hp > 0 && enemy.hp > 0 && san9.bout >= 2) {
    const companions = getActiveCompanions(state);
    const assistAlreadyUsed = san9.boutHistory.some((b) =>
      b.exchanges.some((e) => e.skillName?.startsWith("assist:"))
    );
    if (companions.length > 0 && !assistAlreadyUsed && activeRng.next() < 0.48) {
      const comp = companions[0]!;
      const compStats = getEffectiveStats(state, comp);
      const assistDmg = clamp(Math.round(compStats.martial * 0.28 + 8), 14, 38);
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

  // Apply end-of-bout spirit gain and sync unit.qi for HUD/save parity
  san9.playerSpirit = clamp(san9.playerSpirit + playerSpiritGain, 0, 100);
  san9.enemySpirit = clamp(san9.enemySpirit + enemySpiritGain, 0, 100);
  player.qi = Math.round((san9.playerSpirit / 100) * player.maxQi);
  enemy.qi = Math.round((san9.enemySpirit / 100) * enemy.maxQi);

  // Sync KO & gauntlet wave progression
  let enemyDefeatedName: string | undefined;
  let nextEnemyName: string | undefined;

  if (enemy.hp <= 0) {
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
    const nextAlive = duel.units.find((u) => u.team === "enemy" && u.alive);
    if (nextAlive) {
      san9.activeEnemyUnitId = nextAlive.id;
      san9.enemySpirit = 30;
      nextEnemyName = nextAlive.name;
      duel.logs.push(
        t("combat:duelSim.san9.nextChallenger", {
          defeated: enemy.name,
          next: nextAlive.name,
        })
      );
    } else {
      duel.outcome = "win";
      recordCouncilMissionProgress(state, state.playerCharId, "duel", duel.locationId);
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
  } else if (san9.bout >= san9.maxBouts) {
    // Max bouts reached: higher remaining HP% wins (classic San9 points decision)
    const pRatio = player.hp / Math.max(1, player.maxHp);
    const eRatio = enemy.hp / Math.max(1, enemy.maxHp);
    if (Math.abs(pRatio - eRatio) < 0.03) {
      duel.outcome = duel.isSparring ? (player.martial >= enemy.martial ? "win" : "lose") : "draw";
    } else {
      duel.outcome = pRatio > eRatio ? "win" : "lose";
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

export function fastResolveSan9Duel(
  state: WorldState,
  rng?: DeterministicRNG
): DuelBoutResult | null {
  const duel = getActiveDuel(state);
  if (!duel) return null;
  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  let last: DuelBoutResult | null = null;
  let guard = 0;
  while (duel.outcome === "ongoing" && guard < SAN9_MAX_BOUTS + 4) {
    guard += 1;
    const readyFinisher = getSan9FinisherOptions(state).find((o) => o.ready && !o.isHeal);
    last = resolveDuelBout(
      state,
      {
        finisherCardId: readyFinisher?.cardId ?? null,
      },
      activeRng
    );
    if (!last) break;
  }
  state.rngState = activeRng.getState();
  return last;
}
