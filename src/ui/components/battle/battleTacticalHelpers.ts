import type { TFunction } from "i18next";
import type { BattleCounterBadge } from "../../../ink/tacticalCanvas";
import {
  BATTLE_GRID_HEIGHT,
  BATTLE_GRID_WIDTH,
  getBattleTile,
  previewBattleAttack,
  type BattleState,
  type BattleTile,
  type BattleUnit,
  type WindDirection,
} from "../../../sim/battle";
import { getEffectiveStats } from "../../../sim/characterStats";
import type { WorldState } from "../../../sim/types";
import {
  DUEL_CUTIN_SP_COST,
  FIRE_ATTACK_SP_COST,
  OPEN_GATE_SP_COST,
  type BattleActionMode,
  type BattleForecastData,
} from "./battleTypes";

export function manhattan(ax: number, ay: number, bx: number, by: number): number {
  return Math.abs(ax - bx) + Math.abs(ay - by);
}

function inBattleBounds(x: number, y: number): boolean {
  return x >= 0 && x < BATTLE_GRID_WIDTH && y >= 0 && y < BATTLE_GRID_HEIGHT;
}

// Mirrors battle.ts computeWindOffset (Wave-2: delegate directly to battle.ts export).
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

// Mirrors battle.ts isTileIgnitable (Wave-2: delegate directly to battle.ts export).
function isTileIgnitable(tile: BattleTile | null): boolean {
  if (!tile) return false;
  if (tile.scorched || tile.terrain === "scorched") return false;
  if (tile.terrain === "river" || tile.terrain === "ford") return false;
  return true;
}

const ORTHO_DIRS: ReadonlyArray<{ dx: number; dy: number }> = [
  { dx: 1, dy: 0 },
  { dx: -1, dy: 0 },
  { dx: 0, dy: 1 },
  { dx: 0, dy: -1 },
];

/**
 * Computes enemy Zone of Control (ZoC) cells for the active unit.
 * Mirrors battle.ts `entersEnemyZoC` and `isHalberdBlockingDeadSquad` rules:
 * - Standard units are halted by orthogonal adjacency to any visible alive enemy.
 * - `dead_squad` is completely exempt from ZoC on non-wall tiles; it is only blocked
 *   on `wall` tiles (`lethal: true`) when a visible non-confused enemy `halberd` is
 *   within Manhattan distance <= 1 of that wall tile OR within <= 1 of `activeUnit`.
 * TODO(Wave-2): delegate directly to battle.ts `getEnemyZocCells`.
 */
export function computeEnemyZocCells(
  _state: WorldState,
  battle: BattleState | null,
  activeUnit: BattleUnit | null
): Array<{ x: number; y: number; lethal?: boolean }> {
  if (!battle || !activeUnit || battle.outcome !== "ongoing" || battle.awaitingDuelCutIn) {
    return [];
  }
  const visibleEnemies = battle.units.filter(
    (u) => u.alive && u.team !== activeUnit.team && !u.hidden
  );
  if (visibleEnemies.length === 0) return [];

  const isDeadSquad = activeUnit.troopType === "dead_squad";
  const enemyOccupied = new Set(visibleEnemies.map((e) => `${e.x},${e.y}`));

  if (isDeadSquad) {
    const activeHalberds = visibleEnemies.filter(
      (e) => e.troopType === "halberd" && e.confusedTurns <= 0
    );
    if (activeHalberds.length === 0) return [];

    const unitPinnedByHalberd = activeHalberds.some(
      (h) => manhattan(h.x, h.y, activeUnit.x, activeUnit.y) <= 1
    );
    const blockedWalls: Array<{ x: number; y: number; lethal: true }> = [];
    for (let y = 0; y < BATTLE_GRID_HEIGHT; y++) {
      for (let x = 0; x < BATTLE_GRID_WIDTH; x++) {
        const tile = getBattleTile(battle, x, y);
        if (!tile || tile.terrain !== "wall") continue;
        if (enemyOccupied.has(`${x},${y}`)) continue;
        if (
          unitPinnedByHalberd ||
          activeHalberds.some((h) => manhattan(h.x, h.y, x, y) <= 1)
        ) {
          blockedWalls.push({ x, y, lethal: true });
        }
      }
    }
    return blockedWalls;
  }

  const cellMap = new Map<string, { x: number; y: number; lethal?: boolean }>();
  for (const enemy of visibleEnemies) {
    for (const d of ORTHO_DIRS) {
      const nx = enemy.x + d.dx;
      const ny = enemy.y + d.dy;
      if (!inBattleBounds(nx, ny)) continue;
      const key = `${nx},${ny}`;
      if (enemyOccupied.has(key)) continue;
      const tile = getBattleTile(battle, nx, ny);
      if (!tile || tile.terrain === "river") continue;
      if (tile.terrain === "gate" && !battle.gateOpen && !tile.gateOpen) continue;

      if (!cellMap.has(key)) {
        cellMap.set(key, { x: nx, y: ny });
      }
    }
  }

  return Array.from(cellMap.values());
}

/**
 * Computes the next-turn attack threat envelope of a hovered/selected visible enemy unit
 * (BFS over its full movement budget respecting terrain & ZoC, expanded by weapon range).
 */
export function computeHoveredEnemyThreatCells(
  state: WorldState,
  battle: BattleState | null,
  inspectCell: { x: number; y: number } | null
): Array<{ x: number; y: number }> {
  if (!battle || battle.outcome !== "ongoing" || !inspectCell) return [];
  const enemy = battle.units.find(
    (u) =>
      u.alive &&
      !u.isPlayerTeam &&
      !u.hidden &&
      u.x === inspectCell.x &&
      u.y === inspectCell.y
  );
  if (!enemy) return [];

  const troopDef = state.troopTypes[enemy.troopType];
  const maxMove = Math.max(0, enemy.maxMove);
  const atkRange = Math.max(1, troopDef?.range ?? 1);
  const occupiedKeys = new Set(
    battle.units
      .filter((u) => u.alive && u.id !== enemy.id && !(u.hidden && u.team !== enemy.team))
      .map((u) => `${u.x},${u.y}`)
  );
  const opposingVisible = battle.units.filter(
    (u) => u.alive && u.team !== enemy.team && !u.hidden
  );

  const stagingCells: Array<{ x: number; y: number }> = [{ x: enemy.x, y: enemy.y }];
  const startKey = `${enemy.x},${enemy.y}`;
  const visited = new Set<string>([startKey]);
  const queue: Array<{ x: number; y: number; steps: number }> = [
    { x: enemy.x, y: enemy.y, steps: 0 },
  ];

  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur.steps >= maxMove) continue;

    for (const d of ORTHO_DIRS) {
      const nx = cur.x + d.dx;
      const ny = cur.y + d.dy;
      if (!inBattleBounds(nx, ny)) continue;
      const key = `${nx},${ny}`;
      if (visited.has(key) || occupiedKeys.has(key)) continue;
      const tile = getBattleTile(battle, nx, ny);
      if (!tile || tile.terrain === "river") continue;
      if (tile.terrain === "gate" && !battle.gateOpen && !tile.gateOpen) continue;
      if (tile.terrain === "wall") {
        if (enemy.troopType === "heavy_cavalry") continue;
        if (!troopDef?.canScaleWalls && !tile.ladderDeployed) continue;
        if (
          enemy.troopType === "dead_squad" &&
          opposingVisible.some(
            (p) =>
              p.troopType === "halberd" &&
              p.confusedTurns <= 0 &&
              (manhattan(p.x, p.y, nx, ny) <= 1 || manhattan(p.x, p.y, enemy.x, enemy.y) <= 1)
          )
        ) {
          continue;
        }
      }

      visited.add(key);
      stagingCells.push({ x: nx, y: ny });

      const entersPlayerZoC =
        enemy.troopType !== "dead_squad" &&
        opposingVisible.some((p) => manhattan(p.x, p.y, nx, ny) === 1);
      if (!entersPlayerZoC) {
        queue.push({ x: nx, y: ny, steps: cur.steps + 1 });
      }
    }
  }

  const threatMap = new Map<string, { x: number; y: number }>();
  for (const s of stagingCells) {
    for (let dy = -atkRange; dy <= atkRange; dy++) {
      const rem = atkRange - Math.abs(dy);
      for (let dx = -rem; dx <= rem; dx++) {
        if (dx === 0 && dy === 0) continue;
        const tx = s.x + dx;
        const ty = s.y + dy;
        if (!inBattleBounds(tx, ty)) continue;
        if (tx === enemy.x && ty === enemy.y) continue;
        const key = `${tx},${ty}`;
        if (!threatMap.has(key)) {
          threatMap.set(key, { x: tx, y: ty });
        }
      }
    }
  }

  return Array.from(threatMap.values());
}

/**
 * Computes downwind splash cells for a fire attack aimed at `targetCell`.
 * Mirrors battle.ts `fireAttack` (`target + 1*wind`, `target + 2*wind`, filtered by `isTileIgnitable`).
 * TODO(Wave-2): delegate directly to battle.ts `previewFireSpreadCells`.
 */
export function computeFireWindSplashCells(
  battle: BattleState | null,
  targetCell: { x: number; y: number } | null
): Array<{ x: number; y: number }> {
  if (!battle || battle.outcome !== "ongoing" || !targetCell) return [];
  if (!inBattleBounds(targetCell.x, targetCell.y)) return [];
  const primaryTile = getBattleTile(battle, targetCell.x, targetCell.y);
  if (!isTileIgnitable(primaryTile)) return [];

  const { dx, dy } = computeWindOffset(battle.windDir);
  const splash: Array<{ x: number; y: number }> = [];
  for (const step of [1, 2]) {
    const nx = targetCell.x + dx * step;
    const ny = targetCell.y + dy * step;
    if (!inBattleBounds(nx, ny)) continue;
    const tile = getBattleTile(battle, nx, ny);
    if (isTileIgnitable(tile)) {
      splash.push({ x: nx, y: ny });
    }
  }
  return splash;
}

/**
 * Computes per-enemy troop counter badges relative to the active player unit.
 */
export function computeEnemyCounterBadges(
  state: WorldState,
  battle: BattleState | null,
  activeUnit: BattleUnit | null,
  t: TFunction
): Record<string, BattleCounterBadge> {
  if (!battle || !activeUnit || battle.outcome !== "ongoing") return {};
  const atkDef = state.troopTypes[activeUnit.troopType];
  if (!atkDef) return {};

  const badges: Record<string, BattleCounterBadge> = {};
  for (const u of battle.units) {
    if (!u.alive || u.isPlayerTeam || u.hidden) continue;
    if (atkDef.strongAgainst.includes(u.troopType)) {
      badges[u.id] = {
        glyph: t("combat:battleView.counterBadge.adv"),
        tone: "advantage",
      };
    } else if (atkDef.weakAgainst.includes(u.troopType)) {
      badges[u.id] = {
        glyph: t("combat:battleView.counterBadge.dis"),
        tone: "disadvantage",
      };
    }
  }
  return badges;
}

export function computeValidTargetCells(
  state: WorldState,
  battle: BattleState | null,
  activeUnit: BattleUnit | null,
  actionMode: BattleActionMode,
  enemyUnits: BattleUnit[]
): Array<{ x: number; y: number }> {
  if (!battle || !activeUnit || battle.outcome !== "ongoing" || battle.awaitingDuelCutIn) {
    return [];
  }
  if (battle.activeTeam !== battle.playerTeam) return [];

  const cells: Array<{ x: number; y: number }> = [];
  if (actionMode === "attack" || actionMode === "move") {
    if (activeUnit.acted) return [];
    const range = state.troopTypes[activeUnit.troopType]?.range ?? 1;
    for (const e of enemyUnits) {
      if (e.hidden) continue;
      if (manhattan(activeUnit.x, activeUnit.y, e.x, e.y) <= range) {
        cells.push({ x: e.x, y: e.y });
      }
    }
    return cells;
  }

  if (actionMode === "ram") {
    if (activeUnit.acted || battle.gateOpen) return [];
    for (let y = 0; y < BATTLE_GRID_HEIGHT; y++) {
      for (let x = 0; x < BATTLE_GRID_WIDTH; x++) {
        const tCell = battle.grid[y]?.[x];
        if (tCell?.terrain === "gate" && manhattan(activeUnit.x, activeUnit.y, x, y) <= 1) {
          cells.push({ x, y });
        }
      }
    }
    return cells;
  }

  if (actionMode === "ladder") {
    if (activeUnit.acted) return [];
    for (let y = 0; y < BATTLE_GRID_HEIGHT; y++) {
      for (let x = 0; x < BATTLE_GRID_WIDTH; x++) {
        const tCell = battle.grid[y]?.[x];
        if (
          tCell?.terrain === "wall" &&
          !tCell.ladderDeployed &&
          manhattan(activeUnit.x, activeUnit.y, x, y) <= 2
        ) {
          cells.push({ x, y });
        }
      }
    }
    return cells;
  }

  if (actionMode === "fire") {
    if (activeUnit.acted || (activeUnit.fireCooldownTurns ?? 0) > 0) return [];
    if ((battle.stratagemPoints?.[battle.playerTeam] ?? 0) < FIRE_ATTACK_SP_COST) return [];
    const troopDef = state.troopTypes[activeUnit.troopType];
    const canCastFire = (troopDef?.range ?? 1) >= 2 || Boolean(activeUnit.charId);
    if (!canCastFire) return [];
    const teamCommanderId =
      activeUnit.team === "attacker"
        ? battle.attackerCommanderId
        : battle.defenderCommanderId;
    const maxFireRange =
      (troopDef?.range ?? 1) >= 2 ||
      (Boolean(activeUnit.charId) && activeUnit.charId === teamCommanderId)
        ? 4
        : 2;
    for (let y = 0; y < BATTLE_GRID_HEIGHT; y++) {
      for (let x = 0; x < BATTLE_GRID_WIDTH; x++) {
        if (manhattan(activeUnit.x, activeUnit.y, x, y) <= maxFireRange) {
          const tCell = battle.grid[y]?.[x];
          if (tCell && !tCell.scorched && tCell.terrain !== "river" && tCell.terrain !== "ford") {
            cells.push({ x, y });
          }
        }
      }
    }
    return cells;
  }

  return cells;
}

export function computeTouchPreviewAction(params: {
  touchPreviewCell: { x: number; y: number } | null;
  battle: BattleState | null;
  activeUnit: BattleUnit | null;
  isAiAnimating: boolean;
  actionMode: BattleActionMode;
  troopTypes: WorldState["troopTypes"];
  enemyUnits: BattleUnit[];
  validMoveCells: Array<{ x: number; y: number }>;
  validTargetCells: Array<{ x: number; y: number }>;
  t: TFunction;
}): { tone: "move" | "attack" | "gold"; label: string } | null {
  const {
    touchPreviewCell,
    battle,
    activeUnit,
    isAiAnimating,
    actionMode,
    troopTypes,
    enemyUnits,
    validMoveCells,
    validTargetCells,
    t,
  } = params;
  if (
    !touchPreviewCell ||
    !battle ||
    !activeUnit ||
    battle.outcome !== "ongoing" ||
    battle.awaitingDuelCutIn ||
    isAiAnimating ||
    battle.activeTeam !== battle.playerTeam
  ) {
    return null;
  }
  const cx = touchPreviewCell.x;
  const cy = touchPreviewCell.y;
  if (actionMode === "move" || actionMode === "attack") {
    const atkRange = troopTypes[activeUnit.troopType]?.range ?? 1;
    const enemyOnTile = enemyUnits.find((u) => !u.hidden && u.x === cx && u.y === cy);
    if (
      enemyOnTile &&
      !activeUnit.acted &&
      manhattan(activeUnit.x, activeUnit.y, cx, cy) <= atkRange
    ) {
      return { tone: "attack", label: t("combat:battleView.touchConfirm.attack") };
    }
    if (
      actionMode === "move" &&
      validMoveCells.some((c) => c.x === cx && c.y === cy)
    ) {
      return {
        tone: "move",
        label: t("combat:battleView.touchConfirm.move", { x: cx + 1, y: cy + 1 }),
      };
    }
  } else if (
    actionMode === "fire" &&
    validTargetCells.some((c) => c.x === cx && c.y === cy)
  ) {
    return { tone: "attack", label: t("combat:battleView.touchConfirm.fire") };
  } else if (
    actionMode === "ram" &&
    validTargetCells.some((c) => c.x === cx && c.y === cy)
  ) {
    return { tone: "gold", label: t("combat:battleView.touchConfirm.ram") };
  } else if (
    actionMode === "ladder" &&
    validTargetCells.some((c) => c.x === cx && c.y === cy)
  ) {
    return { tone: "gold", label: t("combat:battleView.touchConfirm.ladder") };
  }
  return null;
}

export function computeBattleForecast(params: {
  state: WorldState;
  battle: BattleState | null;
  activeUnit: BattleUnit | null;
  actionMode: BattleActionMode;
  inspectCell: { x: number; y: number } | null;
  enemyUnits: BattleUnit[];
  t: TFunction;
}): BattleForecastData | null {
  const { state, battle, activeUnit, actionMode, inspectCell, enemyUnits, t } = params;
  if (!battle || !activeUnit || battle.outcome !== "ongoing" || battle.awaitingDuelCutIn) return null;
  if (battle.activeTeam !== battle.playerTeam || activeUnit.acted) return null;
  if (actionMode !== "move" && actionMode !== "attack") return null;
  if (!inspectCell) return null;

  const target = enemyUnits.find(
    (e) => !e.hidden && e.x === inspectCell.x && e.y === inspectCell.y
  );
  if (!target) return null;

  const preview = previewBattleAttack(state, activeUnit.id, target.x, target.y);
  if (!preview) return null;

  const atkDef = state.troopTypes[activeUnit.troopType];
  const defDef = state.troopTypes[target.troopType];
  const tags: Array<{ text: string; tone: "good" | "bad" | "neutral" }> = [];
  if (atkDef?.strongAgainst.includes(target.troopType)) {
    tags.push({
      text: t("combat:battleView.forecast.counterTag", {
        attacker: atkDef.name,
        defender: defDef?.name ?? t("combat:battleView.fallback.enemyUnit"),
      }),
      tone: "good",
    });
  } else if (atkDef?.weakAgainst.includes(target.troopType)) {
    tags.push({ text: t("combat:battleView.forecast.weakTag"), tone: "bad" });
  }
  if (preview.hasChargeBonus) tags.push({ text: t("combat:battleView.forecast.plainChargeTag"), tone: "good" });
  if (preview.hasRiverBonus) tags.push({ text: t("combat:battleView.forecast.halfCrossingTag"), tone: "good" });
  if (preview.hasConfusionBonus) tags.push({ text: t("combat:battleView.forecast.confusedTag"), tone: "good" });
  const previewExt = preview as typeof preview & { commanderAuraApplied?: boolean };
  const hasCommanderAura =
    typeof previewExt.commanderAuraApplied === "boolean"
      ? previewExt.commanderAuraApplied
      : (() => {
          const cmdStatus =
            activeUnit.team === "attacker"
              ? battle.attackerCommanderStatus
              : battle.defenderCommanderStatus;
          if (cmdStatus !== "active") return false;
          const cmdId =
            activeUnit.team === "attacker"
              ? battle.attackerCommanderId
              : battle.defenderCommanderId;
          const cmd = cmdId ? state.characters[cmdId] : undefined;
          if (!cmd || !cmd.alive) return false;
          return getEffectiveStats(state, cmd).command > 50;
        })();
  if (hasCommanderAura) {
    tags.push({ text: t("combat:battleView.forecast.commanderAuraTag"), tone: "good" });
  }
  if (preview.hasHighGroundCover) tags.push({ text: t("combat:battleView.forecast.highGroundTag"), tone: "bad" });
  if (preview.counterDamage > 0) {
    tags.push({
      text: t("combat:battleView.forecast.counterLossTag", { loss: preview.counterDamage }),
      tone: "bad",
    });
  } else {
    tags.push({ text: t("combat:battleView.forecast.noCounterTag"), tone: "good" });
  }

  return {
    attackerName: preview.attackerName,
    targetName: preview.targetName,
    targetTroops: target.troops,
    targetX: target.x,
    estLoss: preview.expectedLoss,
    minLoss: preview.minLoss,
    maxLoss: preview.maxLoss,
    willWipe: preview.willWipe,
    tags,
  };
}

export function computeTacticsAvailability(params: {
  battle: BattleState | null;
  activeUnit: BattleUnit | null;
  isAiAnimating: boolean;
  fordEnemyTarget: BattleUnit | undefined;
}) {
  const { battle, activeUnit, isAiAnimating, fordEnemyTarget } = params;
  const playerSp = battle?.stratagemPoints?.[battle.playerTeam] ?? 0;
  const canAffordFire = playerSp >= FIRE_ATTACK_SP_COST;
  const canAffordOpenGate = playerSp >= OPEN_GATE_SP_COST;
  const canAffordDuelCutIn = playerSp >= DUEL_CUTIN_SP_COST;
  const canCastAmbushNow = Boolean(
    battle &&
      activeUnit &&
      battle.outcome === "ongoing" &&
      !battle.awaitingDuelCutIn &&
      !isAiAnimating &&
      battle.activeTeam === battle.playerTeam &&
      !activeUnit.acted &&
      !activeUnit.ambushReady &&
      activeUnit.troopType !== "heavy_cavalry" &&
      getBattleTile(battle, activeUnit.x, activeUnit.y)?.terrain === "forest" &&
      playerSp >= 15
  );
  const canCastHalfFordNow = Boolean(
    battle &&
      activeUnit &&
      battle.outcome === "ongoing" &&
      !battle.awaitingDuelCutIn &&
      !isAiAnimating &&
      battle.activeTeam === battle.playerTeam &&
      !activeUnit.acted &&
      Boolean(fordEnemyTarget) &&
      playerSp >= 18
  );
  const canCastSupplyRaidNow = Boolean(
    battle &&
      activeUnit &&
      battle.outcome === "ongoing" &&
      !battle.awaitingDuelCutIn &&
      !isAiAnimating &&
      battle.activeTeam === battle.playerTeam &&
      !activeUnit.acted &&
      (activeUnit.troopType === "dead_squad" || activeUnit.troopType === "heavy_cavalry") &&
      !(activeUnit.team === "attacker" ? battle.defenderSupplyCut : battle.attackerSupplyCut) &&
      playerSp >= 25 &&
      (() => {
        const camps = battle.grid
          .flat()
          .filter((c) => c.terrain === "camp" && c.campTeam && c.campTeam !== activeUnit.team);
        return camps.length > 0
          ? camps.some((c) => manhattan(activeUnit.x, activeUnit.y, c.x, c.y) <= 2)
          : activeUnit.team === "attacker"
          ? activeUnit.x >= 11
          : activeUnit.x <= 2;
      })()
  );

  const canUseRamNow = Boolean(
    battle?.isSiege &&
      battle.outcome === "ongoing" &&
      !battle.gateOpen &&
      !battle.awaitingDuelCutIn &&
      !isAiAnimating &&
      activeUnit?.troopType === "sword_shield" &&
      !activeUnit.acted
  );
  const canUseLadderNow = Boolean(
    battle?.isSiege &&
      battle.outcome === "ongoing" &&
      !battle.awaitingDuelCutIn &&
      !isAiAnimating &&
      activeUnit?.troopType === "halberd" &&
      !activeUnit.acted
  );
  const canOpenGateNow = Boolean(
    battle?.isSiege &&
      battle.outcome === "ongoing" &&
      !battle.gateOpen &&
      !battle.awaitingDuelCutIn &&
      !isAiAnimating &&
      activeUnit?.troopType === "dead_squad"
  );
  const availableTacticsCount =
    Number(canUseRamNow) +
    Number(canUseLadderNow) +
    Number(canOpenGateNow) +
    Number(canCastAmbushNow) +
    Number(canCastHalfFordNow) +
    Number(canCastSupplyRaidNow);

  return {
    playerSp,
    canAffordFire,
    canAffordOpenGate,
    canAffordDuelCutIn,
    canCastAmbushNow,
    canCastHalfFordNow,
    canCastSupplyRaidNow,
    availableTacticsCount,
  };
}
