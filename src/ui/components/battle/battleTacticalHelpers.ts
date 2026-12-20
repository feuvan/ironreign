import type { TFunction } from "i18next";
import {
  BATTLE_GRID_HEIGHT,
  BATTLE_GRID_WIDTH,
  getBattleTile,
  previewBattleAttack,
  type BattleState,
  type BattleUnit,
} from "../../../sim/battle";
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
