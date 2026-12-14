import React, { useEffect, useMemo, useRef, useState } from "react";
import { playCue } from "../../audio/pentatonicSynth";
import { createWeatherParticles, type WeatherParticle } from "../../ink/paperShader";
import {
  createCombatJuice,
  hitTestBattleCell,
  inspectBattleCell,
  renderBattleBoard,
  spawnFloatingText,
  spawnInkSplash,
  triggerBoardShake,
  triggerCombatStrike,
  type CombatJuiceState,
  type InkSplashEffect,
} from "../../ink/tacticalCanvas";
import {
  attackBattleUnit,
  autoResolveBattle,
  BATTLE_GRID_HEIGHT,
  BATTLE_GRID_WIDTH,
  completeBattle,
  deployLadder,
  endBattlePlayerTurn,
  fireAttack,
  getActiveBattle,
  inspectBattleRecognition,
  moveBattleUnit,
  openGateFromInside,
  predictBattleOutcome,
  ramGate,
  resolveBattleRecognition,
  stepBattleAiTurn,
  triggerBattleDuelCutIn,
  type BattleOutcome,
  type BattleState,
  type BattleUnit,
  type CommanderStatus,
  type WindDirection,
} from "../../sim/battle";
import { defaultNarrativeProvider } from "../../sim/narrative";
import { DeterministicRNG } from "../../sim/rng";
import type { SimHooks, WorldState } from "../../sim/types";
import { SealStampButton } from "./SealStampButton";

export interface BattleViewProps {
  state: WorldState;
  simHooks: SimHooks;
  outcomeSummary?: BattleOutcome | null;
  onMutateState: (
    updater: (draft: WorldState) => { notice?: string | null; outcome?: BattleOutcome | null }
  ) => void;
  onDismissSummary: () => void;
}

type BattleActionMode = "move" | "attack" | "ram" | "ladder" | "fire";

const WIND_CN: Record<WindDirection, string> = {
  N: "北风 ↑",
  E: "东风 →",
  S: "南风 ↓",
  W: "西风 ←",
};

const COMMANDER_STATUS_CN: Record<CommanderStatus, string> = {
  active: "在阵督战",
  captured: "被擒退阵",
  crippled: "重创废功",
  dead: "阵亡陨落",
};

function manhattan(ax: number, ay: number, bx: number, by: number): number {
  return Math.abs(ax - bx) + Math.abs(ay - by);
}

function computeReachablePreview(
  state: WorldState,
  battle: BattleState,
  unit: BattleUnit
): Array<{ x: number; y: number }> {
  if (unit.moveBudget <= 0 || !unit.alive) return [];
  const troopDef = state.troopTypes[unit.troopType];
  const queue: Array<{ x: number; y: number; dist: number }> = [
    { x: unit.x, y: unit.y, dist: 0 },
  ];
  const visited = new Set<string>([`${unit.x},${unit.y}`]);
  const reachable: Array<{ x: number; y: number }> = [];

  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur.dist >= unit.moveBudget) continue;
    const dirs = [
      { dx: 1, dy: 0 },
      { dx: -1, dy: 0 },
      { dx: 0, dy: 1 },
      { dx: 0, dy: -1 },
    ];
    for (const d of dirs) {
      const nx = cur.x + d.dx;
      const ny = cur.y + d.dy;
      if (nx < 0 || nx >= BATTLE_GRID_WIDTH || ny < 0 || ny >= BATTLE_GRID_HEIGHT) continue;
      const key = `${nx},${ny}`;
      if (visited.has(key)) continue;
      const tile = battle.grid[ny]?.[nx];
      if (!tile) continue;

      const occ = battle.units.find((u) => u.alive && u.x === nx && u.y === ny);
      if (occ && occ.id !== unit.id) {
        if (occ.team !== unit.team && occ.hidden) {
          reachable.push({ x: nx, y: ny });
        }
        continue;
      }

      if (tile.terrain === "gate" && !battle.gateOpen && !tile.gateOpen) continue;
      if (tile.terrain === "wall") {
        if (unit.troopType === "heavy_cavalry") continue;
        if (!troopDef?.canScaleWalls && !tile.ladderDeployed) continue;
      }

      visited.add(key);
      reachable.push({ x: nx, y: ny });
      queue.push({ x: nx, y: ny, dist: cur.dist + 1 });
    }
  }
  return reachable;
}

export const BattleView: React.FC<BattleViewProps> = ({
  state,
  simHooks,
  outcomeSummary,
  onMutateState,
  onDismissSummary,
}) => {
  const battle = getActiveBattle(state);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const particlesRef = useRef<WeatherParticle[]>(createWeatherParticles(40, 880, 560, 4040));
  const splashesRef = useRef<InkSplashEffect[]>([]);
  const juiceRef = useRef<CombatJuiceState>(createCombatJuice());
  const bannerTimerRef = useRef<number | null>(null);

  const [selectedUnitId, setSelectedUnitId] = useState<string | null>(null);
  const [actionMode, setActionMode] = useState<BattleActionMode>("move");
  const [hoveredCell, setHoveredCell] = useState<{ x: number; y: number } | null>(null);
  const [selectedCell, setSelectedCell] = useState<{ x: number; y: number } | null>(null);
  const [showAdvisorPreview, setShowAdvisorPreview] = useState<boolean>(false);
  const [actionHint, setActionHint] = useState<string | null>(null);
  const [clashBanner, setClashBanner] = useState<{ id: number; text: string; tone?: "gold" | "crimson" } | null>(null);

  const showClashBanner = (text: string, tone: "gold" | "crimson" = "gold") => {
    if (bannerTimerRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(bannerTimerRef.current);
    }
    setClashBanner({ id: Date.now(), text, tone });
    if (typeof window !== "undefined") {
      bannerTimerRef.current = window.setTimeout(() => setClashBanner(null), 1750);
    }
  };

  useEffect(() => {
    return () => {
      if (bannerTimerRef.current !== null && typeof window !== "undefined") {
        window.clearTimeout(bannerTimerRef.current);
      }
    };
  }, []);

  const playerUnits = useMemo(
    () => (battle ? battle.units.filter((u) => u.alive && u.isPlayerTeam) : []),
    [battle]
  );

  const enemyUnits = useMemo(
    () => (battle ? battle.units.filter((u) => u.alive && !u.isPlayerTeam) : []),
    [battle]
  );

  const activeUnit: BattleUnit | null = useMemo(() => {
    if (!battle) return null;
    if (selectedUnitId) {
      const found = battle.units.find(
        (u) => u.id === selectedUnitId && u.alive && u.isPlayerTeam
      );
      if (found) return found;
    }
    return (
      playerUnits.find((u) => !u.acted || u.moveBudget > 0) ?? playerUnits[0] ?? null
    );
  }, [battle, selectedUnitId, playerUnits]);

  // Read-only safe recognition check using cloned RNG state
  const recognitionOffers = useMemo(() => {
    if (!battle || battle.outcome !== "ongoing") return [];
    const safeClone: WorldState = { ...state };
    return inspectBattleRecognition(
      safeClone,
      state.playerCharId,
      new DeterministicRNG(state.rngState)
    );
  }, [battle, state]);

  const prediction = useMemo(() => {
    if (!battle) return null;
    return predictBattleOutcome(state, battle);
  }, [state, battle]);

  const validMoveCells = useMemo(() => {
    if (!battle || !activeUnit || battle.outcome !== "ongoing" || battle.awaitingDuelCutIn) {
      return [];
    }
    if (actionMode !== "move" || battle.activeTeam !== battle.playerTeam) return [];
    return computeReachablePreview(state, battle, activeUnit);
  }, [state, battle, activeUnit, actionMode]);

  const validTargetCells = useMemo(() => {
    if (!battle || !activeUnit || battle.outcome !== "ongoing" || battle.awaitingDuelCutIn) {
      return [];
    }
    if (battle.activeTeam !== battle.playerTeam) return [];

    const cells: Array<{ x: number; y: number }> = [];
    if (actionMode === "attack") {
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
          const t = battle.grid[y]?.[x];
          if (t?.terrain === "gate" && manhattan(activeUnit.x, activeUnit.y, x, y) <= 1) {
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
          const t = battle.grid[y]?.[x];
          if (
            t?.terrain === "wall" &&
            !t.ladderDeployed &&
            manhattan(activeUnit.x, activeUnit.y, x, y) <= 2
          ) {
            cells.push({ x, y });
          }
        }
      }
      return cells;
    }

    if (actionMode === "fire") {
      if (activeUnit.acted) return [];
      for (let y = 0; y < BATTLE_GRID_HEIGHT; y++) {
        for (let x = 0; x < BATTLE_GRID_WIDTH; x++) {
          if (manhattan(activeUnit.x, activeUnit.y, x, y) <= 4) {
            const t = battle.grid[y]?.[x];
            if (t && !t.scorched && t.terrain !== "river" && t.terrain !== "ford") {
              cells.push({ x, y });
            }
          }
        }
      }
      return cells;
    }

    return cells;
  }, [state, battle, activeUnit, actionMode, enemyUnits]);

  // Canvas animation loop
  useEffect(() => {
    if (!battle) return;
    let rafId = 0;
    let lastTs = performance.now();

    const draw = (ts: number) => {
      const canvas = canvasRef.current;
      if (canvas) {
        const rect = canvas.getBoundingClientRect();
        const w = Math.max(360, Math.floor(rect.width));
        const h = Math.max(240, Math.floor(rect.height));
        const dpr = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;
        if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
          canvas.width = Math.floor(w * dpr);
          canvas.height = Math.floor(h * dpr);
        }
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          const dtSec = (ts - lastTs) / 1000;
          lastTs = ts;
          renderBattleBoard(ctx, state, battle, w, h, {
            hoveredCell,
            selectedCell,
            validMoveCells,
            validTargetCells,
            activeUnitId: activeUnit?.id ?? null,
            timeSec: ts / 1000,
            dtSec,
            particles: particlesRef.current,
            splashes: splashesRef.current,
            juice: juiceRef.current,
          });
        }
      }
      rafId = requestAnimationFrame(draw);
    };
    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, [
    state,
    battle,
    hoveredCell,
    selectedCell,
    validMoveCells,
    validTargetCells,
    activeUnit?.id,
  ]);

  const inspectedInfo = useMemo(() => {
    if (!battle) return null;
    const c = hoveredCell ?? selectedCell;
    if (!c) return null;
    return inspectBattleCell(state, battle, c.x, c.y);
  }, [state, battle, hoveredCell, selectedCell]);

  // Live tactical attack forecast when hovering an enemy in range (works in both "move" smart-attack and "attack" modes)
  const battleForecast = useMemo(() => {
    if (!battle || !activeUnit || battle.outcome !== "ongoing" || battle.awaitingDuelCutIn) return null;
    if (battle.activeTeam !== battle.playerTeam || activeUnit.acted) return null;
    if (actionMode !== "move" && actionMode !== "attack") return null;
    if (!hoveredCell) return null;

    const target = enemyUnits.find(
      (e) => !e.hidden && e.x === hoveredCell.x && e.y === hoveredCell.y
    );
    if (!target) return null;

    const atkDef = state.troopTypes[activeUnit.troopType];
    const defDef = state.troopTypes[target.troopType];
    const range = atkDef?.range ?? 1;
    if (manhattan(activeUnit.x, activeUnit.y, target.x, target.y) > range) return null;

    const atkTile = battle.grid[activeUnit.y]?.[activeUnit.x] ?? null;
    const defTile = battle.grid[target.y]?.[target.x] ?? null;
    const atkMorale =
      activeUnit.team === "attacker" ? battle.attackerMorale : battle.defenderMorale;
    const baseAtk = atkDef?.attack ?? 25;
    const baseDef = defDef?.defense ?? 20;
    let dmg =
      Math.sqrt(Math.max(50, activeUnit.troops)) *
      6.5 *
      (baseAtk / Math.max(10, baseDef * 0.72 + 12)) *
      (0.75 + atkMorale / 250) *
      1.18;

    const tags: Array<{ text: string; tone: "good" | "bad" | "neutral" }> = [];
    if (atkDef?.strongAgainst.includes(target.troopType)) {
      dmg *= 1.3;
      tags.push({ text: `${atkDef.name}克制${defDef?.name ?? "敌部"} (+30%)`, tone: "good" });
    } else if (atkDef?.weakAgainst.includes(target.troopType)) {
      dmg *= 0.75;
      tags.push({ text: `兵种受制 (-25%)`, tone: "bad" });
    }

    if (
      activeUnit.troopType === "crossbow" &&
      (atkTile?.terrain === "high_ground" || atkTile?.terrain === "wall")
    ) {
      dmg *= 1.25;
      tags.push({ text: "高地齐射 (+25%)", tone: "good" });
    }
    if (activeUnit.troopType === "heavy_cavalry" && atkTile?.terrain === "plain") {
      dmg *= 1.2;
      tags.push({ text: "平原铁骑冲锋 (+20%)", tone: "good" });
    } else if (
      activeUnit.troopType === "heavy_cavalry" &&
      (atkTile?.terrain === "forest" || atkTile?.terrain === "river" || atkTile?.terrain === "ford")
    ) {
      dmg *= 0.7;
      tags.push({ text: "地形阻马 (-30%)", tone: "bad" });
    }
    if (defTile?.terrain === "river" || defTile?.terrain === "ford") {
      dmg *= 1.35;
      tags.push({ text: "半渡而击 (+35%)", tone: "good" });
    }
    if (target.confusedTurns > 0) {
      dmg *= 1.45;
      tags.push({ text: "敌阵混乱 (+45%)", tone: "good" });
    }

    const estLoss = Math.max(30, Math.round(dmg));
    const willWipe = estLoss >= target.troops;
    return {
      attackerName: activeUnit.name,
      targetName: target.name,
      targetTroops: target.troops,
      estLoss,
      willWipe,
      tags,
    };
  }, [state, battle, activeUnit, actionMode, hoveredCell, enemyUnits]);

  const battleEndTurnRef = useRef<() => void>(() => {});
  useEffect(() => {
    if (!battle || battle.outcome !== "ongoing" || battle.awaitingDuelCutIn) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "1") {
        setActionMode("move");
      } else if (e.key === "2") {
        setActionMode("attack");
      } else if (e.key === "3") {
        setActionMode("fire");
      } else if (e.code === "Space") {
        e.preventDefault();
        battleEndTurnRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [battle]);

  if (!battle && !outcomeSummary) return null;

  const locName =
    state.locations[battle?.locationId ?? outcomeSummary?.locationId ?? ""]?.name ?? "九州战场";
  const atkOrgName =
    state.organizations[battle?.attackerOrgId ?? outcomeSummary?.attackerOrgId ?? ""]?.name ?? "攻方";
  const defOrgName =
    state.organizations[battle?.defenderOrgId ?? outcomeSummary?.defenderOrgId ?? ""]?.name ?? "守方";

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cell = hitTestBattleCell(
      rect.width,
      rect.height,
      e.clientX - rect.left,
      e.clientY - rect.top
    );
    setHoveredCell(cell);
  };

  const handleCanvasClick = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!battle || !activeUnit) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cell = hitTestBattleCell(
      rect.width,
      rect.height,
      e.clientX - rect.left,
      e.clientY - rect.top
    );
    if (!cell) return;
    setSelectedCell(cell);

    if (battle.outcome !== "ongoing" || battle.awaitingDuelCutIn) return;
    if (battle.activeTeam !== battle.playerTeam) {
      setActionHint("当前为敌军调遣回合。");
      return;
    }

    // Switch active player unit if clicking an allied unit in move mode
    const clickedAlly = battle.units.find(
      (u) => u.alive && u.isPlayerTeam && u.x === cell.x && u.y === cell.y
    );
    if (clickedAlly && actionMode === "move" && clickedAlly.id !== activeUnit.id) {
      playCue("wood_clack");
      setSelectedUnitId(clickedAlly.id);
      setActionHint(`改由「${clickedAlly.name}」领衔行动。`);
      return;
    }

    if (actionMode === "move") {
      // Smart Click-to-Attack: clicking an enemy in attack range directly strikes without switching modes
      const clickedEnemy = enemyUnits.find((u) => !u.hidden && u.x === cell.x && u.y === cell.y);
      const atkRange = state.troopTypes[activeUnit.troopType]?.range ?? 1;
      if (clickedEnemy && !activeUnit.acted && manhattan(activeUnit.x, activeUnit.y, cell.x, cell.y) <= atkRange) {
        const beforeTroops = clickedEnemy.troops;
        onMutateState((draft) => {
          const res = attackBattleUnit(draft, activeUnit.id, cell.x, cell.y);
          playCue(res.ok ? "blade_clash" : "alert");
          if (res.ok) {
            const afterUnit = getActiveBattle(draft)?.units.find((u) => u.id === clickedEnemy.id);
            const lost = Math.max(0, beforeTroops - (afterUnit?.troops ?? 0));
            spawnInkSplash(splashesRef.current, cell.x, cell.y, "slash");
            triggerCombatStrike(juiceRef.current, {
              attackerId: activeUnit.id,
              targetId: clickedEnemy.id,
              fromX: activeUnit.x,
              fromY: activeUnit.y,
              toX: cell.x,
              toY: cell.y,
              beamColor: activeUnit.troopType === "crossbow" ? "#f2cf84" : "#ff7e66",
              shakePx: lost >= 250 ? 9 : 6,
              floatingText: lost > 0 ? `-${lost} 兵` : "接战！",
              floatingColor: "#ff8873",
              floatingScale: lost >= 300 ? 1.2 : 1.05,
            });
            if (afterUnit && !afterUnit.alive) {
              showClashBanner(`全歼敌部「${clickedEnemy.name}」！`, "gold");
            }
          }
          setActionHint(res.message);
          return {};
        });
        return;
      }

      onMutateState((draft) => {
        const res = moveBattleUnit(draft, activeUnit.id, cell.x, cell.y);
        if (res.ambushTriggered) {
          playCue("alert");
          spawnInkSplash(splashesRef.current, cell.x, cell.y, "impact");
          triggerBoardShake(juiceRef.current, 9);
          spawnFloatingText(juiceRef.current, cell.x, cell.y, "林中伏兵！", "#ff8470", 1.2);
          showClashBanner("林中伏兵奇袭 · 阵脚动摇！", "crimson");
        } else {
          playCue(res.ok ? "wood_clack" : "alert");
        }
        setActionHint(res.message);
        return {};
      });
      return;
    }

    if (actionMode === "attack") {
      const targetBefore = enemyUnits.find((u) => !u.hidden && u.x === cell.x && u.y === cell.y);
      const beforeTroops = targetBefore?.troops ?? 0;
      onMutateState((draft) => {
        const res = attackBattleUnit(draft, activeUnit.id, cell.x, cell.y);
        playCue(res.ok ? "blade_clash" : "alert");
        if (res.ok) {
          const afterUnit = targetBefore
            ? getActiveBattle(draft)?.units.find((u) => u.id === targetBefore.id)
            : undefined;
          const lost = targetBefore ? Math.max(0, beforeTroops - (afterUnit?.troops ?? 0)) : 0;
          spawnInkSplash(splashesRef.current, cell.x, cell.y, "slash");
          triggerCombatStrike(juiceRef.current, {
            attackerId: activeUnit.id,
            targetId: targetBefore?.id,
            fromX: activeUnit.x,
            fromY: activeUnit.y,
            toX: cell.x,
            toY: cell.y,
            beamColor: "#f2cf84",
            shakePx: lost >= 250 ? 9 : 6,
            floatingText: lost > 0 ? `-${lost} 兵` : "接战！",
            floatingColor: "#ff8873",
            floatingScale: 1.12,
          });
          setActionMode("move");
        }
        setActionHint(res.message);
        return {};
      });
      return;
    }

    if (actionMode === "ram") {
      onMutateState((draft) => {
        const res = ramGate(draft, activeUnit.id, cell.x, cell.y);
        playCue(res.ok ? "war_drum" : "alert");
        if (res.ok) {
          spawnInkSplash(splashesRef.current, cell.x, cell.y, res.gateOpen ? "collapse" : "impact");
          triggerCombatStrike(juiceRef.current, {
            attackerId: activeUnit.id,
            fromX: activeUnit.x,
            fromY: activeUnit.y,
            toX: cell.x,
            toY: cell.y,
            beamColor: "#e6b85c",
            shakePx: res.gateOpen ? 12 : 7,
            floatingText: res.gateOpen ? "城门告破！" : "冲车撞门！",
            floatingColor: "#ffd97d",
            floatingScale: res.gateOpen ? 1.3 : 1.05,
          });
          if (res.gateOpen) {
            showClashBanner("城门轰然洞开 · 三军突入！", "gold");
          }
          setActionMode("move");
        }
        setActionHint(res.message);
        return {};
      });
      return;
    }

    if (actionMode === "ladder") {
      onMutateState((draft) => {
        const res = deployLadder(draft, activeUnit.id, cell.x, cell.y);
        playCue(res.ok ? "wood_clack" : "alert");
        if (res.ok) {
          spawnInkSplash(splashesRef.current, cell.x, cell.y, "stance");
          spawnFloatingText(juiceRef.current, cell.x, cell.y, "云梯就位", "#a2e8be", 1.05);
          setActionMode("move");
        }
        setActionHint(res.message);
        return {};
      });
      return;
    }

    if (actionMode === "fire") {
      onMutateState((draft) => {
        const res = fireAttack(draft, activeUnit.id, cell.x, cell.y);
        playCue(res.ok && (res.ignitedTiles ?? 0) > 0 ? "war_drum" : "alert");
        if (res.ok) {
          spawnInkSplash(splashesRef.current, cell.x, cell.y, "fire");
          triggerBoardShake(juiceRef.current, 8);
          spawnFloatingText(
            juiceRef.current,
            cell.x,
            cell.y,
            (res.ignitedTiles ?? 0) > 0 ? `烈火燃 ${res.ignitedTiles} 格！` : "火势受阻",
            "#ff934f",
            1.18
          );
          if ((res.ignitedTiles ?? 0) > 0) {
            showClashBanner(`顺风火攻连营 · 烈焰蔓延 ${res.ignitedTiles} 格！`, "crimson");
          }
          setActionMode("move");
        }
        setActionHint(res.message);
        return {};
      });
    }
  };

  const handleOpenGateFromInside = () => {
    if (!battle || !activeUnit) return;
    onMutateState((draft) => {
      const res = openGateFromInside(draft, activeUnit.id);
      playCue(res.ok ? "war_drum" : "alert");
      if (res.ok) {
        spawnInkSplash(splashesRef.current, activeUnit.x, activeUnit.y, "collapse");
        triggerBoardShake(juiceRef.current, 11);
        showClashBanner("死士夜登斩关 · 城门洞开！", "gold");
      }
      setActionHint(res.message);
      return {};
    });
  };

  const handleDuelCutIn = () => {
    if (!battle) return;
    onMutateState((draft) => {
      const res = triggerBattleDuelCutIn(draft, {}, undefined, defaultNarrativeProvider);
      playCue(res.ok ? "blade_clash" : "alert");
      setActionHint(res.message);
      return { notice: res.message };
    });
  };

  const handleAutoResolve = () => {
    onMutateState((draft) => {
      const res = autoResolveBattle(draft, simHooks, undefined, defaultNarrativeProvider);
      playCue("seal_stamp");
      setShowAdvisorPreview(false);
      return {
        notice: res.summary,
        outcome: draft.pendingEvent || draft.endgameResult ? null : res,
      };
    });
  };

  const handleEndTurn = () => {
    if (!battle || battle.outcome !== "ongoing") return;
    onMutateState((draft) => {
      const endRes = endBattlePlayerTurn(draft);
      if (endRes.outcome === "ongoing") {
        const aiRes = stepBattleAiTurn(draft);
        playCue(aiRes.outcome === "ongoing" ? "war_drum" : "seal_stamp");
        setActionHint(aiRes.message);
      } else {
        playCue("seal_stamp");
        setActionHint(endRes.message);
      }
      setActionMode("move");
      return {};
    });
  };
  battleEndTurnRef.current = handleEndTurn;

  const handleCompleteBattle = () => {
    onMutateState((draft) => {
      const res = completeBattle(draft, simHooks, undefined, defaultNarrativeProvider);
      playCue("seal_stamp");
      return {
        notice: res.summary,
        outcome: draft.pendingEvent || draft.endgameResult ? null : res,
      };
    });
  };

  const isSummer = state.season === "summer";
  const enemyCmdStatus = battle
    ? battle.playerTeam === "attacker"
      ? battle.defenderCommanderStatus
      : battle.attackerCommanderStatus
    : "active";

  return (
    <div
      className="ir-modal-backdrop"
      role="dialog"
      aria-modal="true"
      data-testid="battle-view-modal"
      style={{ zIndex: 55 }}
    >
      <div
        className="ir-woodblock-panel"
        style={{
          width: "min(1260px, 98vw)",
          height: "min(94vh, 880px)",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        {/* Top Bar: Morale, Wind, Season, Gate HP, Commander Status */}
        <div className="ir-modal-header" style={{ flexWrap: "wrap", gap: 8 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <span
              className="ir-badge"
              style={{ borderColor: "#e67363", color: "#ffb2a6", fontWeight: 700 }}
            >
              14×10 {(battle?.isSiege ?? outcomeSummary?.isSiege) ? "攻城拔寨" : "原野会战"}
            </span>
            <h2 className="ir-modal-title">
              {locName}之战 · {atkOrgName} vs {defOrgName}
            </h2>
            {battle && (
              <>
                <span className="ir-badge" data-testid="battle-turn-badge">
                  第 {battle.turn} 回合
                </span>
                <span
                  className="ir-badge"
                  style={{ borderColor: "#d99b56", color: "#f6cf92" }}
                  data-testid="battle-wind-badge"
                >
                  风向：{WIND_CN[battle.windDir]}
                </span>
                {isSummer && (
                  <span
                    className="ir-badge"
                    style={{ borderColor: "#6caae0", color: "#b6deff" }}
                    data-testid="battle-summer-rain-badge"
                  >
                    夏霖暴雨（火攻受阻 · 燃1回合）
                  </span>
                )}
              </>
            )}
          </div>

          {battle && (
            <div style={{ display: "flex", alignItems: "center", gap: 14, fontSize: 12, flexWrap: "wrap" }}>
              {/* Morale Gauges */}
              <div style={{ display: "flex", alignItems: "center", gap: 6 }} data-testid="battle-morale-gauges">
                <span style={{ fontWeight: 700, color: "#82c6f4" }}>
                  攻方士气 {battle.attackerMorale}
                </span>
                <div style={{ width: 64, height: 8, border: "1px solid rgba(216,186,124,0.45)", backgroundColor: "rgba(255,245,225,0.16)" }}>
                  <div
                    style={{
                      width: `${Math.max(0, Math.min(100, battle.attackerMorale))}%`,
                      height: "100%",
                      backgroundColor: "#4ea3dc",
                    }}
                  />
                </div>
                <span style={{ fontWeight: 700, color: "#ff9282" }}>
                  守方士气 {battle.defenderMorale}
                </span>
                <div style={{ width: 64, height: 8, border: "1px solid rgba(216,186,124,0.45)", backgroundColor: "rgba(255,245,225,0.16)" }}>
                  <div
                    style={{
                      width: `${Math.max(0, Math.min(100, battle.defenderMorale))}%`,
                      height: "100%",
                      backgroundColor: "#df4c3e",
                    }}
                  />
                </div>
              </div>

              {battle.isSiege && (
                <span className="ir-badge" data-testid="battle-gate-status">
                  {battle.gateOpen ? "城门：已洞开" : `城门耐久：${battle.gateHp}`}
                </span>
              )}

              <span className="ir-badge" data-testid="battle-commander-status">
                敌帅：{COMMANDER_STATUS_CN[enemyCmdStatus]}
              </span>
            </div>
          )}
        </div>

        {/* Post-Completion Summary Screen */}
        {!battle && outcomeSummary ? (
          <div
            className="ir-modal-body"
            style={{
              display: "flex",
              flexDirection: "column",
              justifyContent: "center",
              alignItems: "center",
              gap: 16,
              padding: 28,
            }}
            data-testid="battle-outcome-summary"
          >
            <h3
              style={{
                margin: 0,
                fontSize: 22,
                color: outcomeSummary.playerWon ? "#4B6D5B" : "#8F221D",
              }}
            >
              {outcomeSummary.playerWon ? "兵锋所指 · 大破敌军" : "战局不利 · 收拢退兵"}
            </h3>
            <div
              className="ir-aged-card"
              style={{ padding: "14px 18px", maxWidth: 640, fontSize: 15, lineHeight: 1.75 }}
            >
              {outcomeSummary.summary}
            </div>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap", fontSize: 13 }}>
              <span className="ir-badge">攻方余兵：{outcomeSummary.attackerRemainingTroops}</span>
              <span className="ir-badge">守方余兵：{outcomeSummary.defenderRemainingTroops}</span>
              <span className="ir-badge">历时：{outcomeSummary.turnsElapsed} 回合</span>
              {outcomeSummary.conquered && (
                <span className="ir-badge" style={{ borderColor: "#B8312A", color: "#B8312A" }}>
                  城池易帜归附！
                </span>
              )}
            </div>
            <SealStampButton
              label="收兵回营"
              onClick={onDismissSummary}
              testId="battle-dismiss-summary-btn"
            />
          </div>
        ) : battle ? (
          <div
            style={{
              flex: 1,
              minHeight: 0,
              display: "grid",
              gridTemplateColumns: "260px 1fr 250px",
              gap: 10,
              padding: 10,
              overflow: "hidden",
            }}
          >
            {/* Left Sidebar: Player Units, Enemy Units, MemoryGraph Recognition */}
            <aside
              className="ir-aged-card"
              style={{
                padding: 10,
                display: "flex",
                flexDirection: "column",
                gap: 10,
                overflowY: "auto",
              }}
            >
              <div>
                <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 6 }}>
                  己方阵营 ({playerUnits.length} 营)
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                  {playerUnits.map((u) => {
                    const isSel = activeUnit?.id === u.id;
                    const troopDef = state.troopTypes[u.troopType];
                    return (
                      <button
                        key={u.id}
                        type="button"
                        className={`ir-ink-btn ${isSel ? "active" : ""}`}
                        style={{
                          flexDirection: "column",
                          alignItems: "flex-start",
                          padding: "6px 8px",
                          fontSize: 12,
                          textAlign: "left",
                        }}
                        onClick={() => {
                          playCue("wood_clack");
                          setSelectedUnitId(u.id);
                        }}
                        data-testid={`battle-unit-${u.id}`}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", width: "100%" }}>
                          <strong>{u.name}</strong>
                          <span>{u.troops}人</span>
                        </div>
                        <div style={{ fontSize: 11, opacity: 0.85 }}>
                          {troopDef?.name ?? u.troopType} · 步{u.moveBudget}/{u.maxMove} ·{" "}
                          {u.acted ? "已攻" : "待命"}
                          {u.hidden ? " · 潜隐" : ""}
                          {u.confusedTurns > 0 ? " · 混乱" : ""}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* MemoryGraph Mid-Battle Recognition Offer */}
              {recognitionOffers.length > 0 && (
                <div
                  className="ir-woodblock-panel"
                  style={{
                    padding: 8,
                    borderColor: "#4B6D5B",
                    backgroundColor: "#EDF3EC",
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                  }}
                  data-testid="battle-recognition-panel"
                >
                  <strong style={{ fontSize: 12, color: "#385932" }}>
                    阵前旧恩感召（MemoryGraph）
                  </strong>
                  {recognitionOffers.map((offer) => (
                    <div key={offer.officerCharId} style={{ fontSize: 11, lineHeight: 1.45 }}>
                      <div style={{ fontWeight: 700 }}>{offer.officerName}</div>
                      <div style={{ color: "#4E463D", margin: "2px 0 5px" }}>
                        {offer.recognition.message}
                      </div>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        <button
                          type="button"
                          className="ir-plaque-btn"
                          style={{ fontSize: 11, padding: "3px 7px" }}
                          onClick={() => {
                            onMutateState((draft) => {
                              const res = resolveBattleRecognition(
                                draft,
                                offer.officerCharId,
                                "stand_down"
                              );
                              playCue(res.ok ? "seal_stamp" : "alert");
                              setActionHint(res.message);
                              return {};
                            });
                          }}
                          data-testid={`battle-rec-standdown-${offer.officerCharId}`}
                        >
                          感念昔恩 · 劝其退兵
                        </button>
                        <button
                          type="button"
                          className="ir-seal-btn"
                          style={{ fontSize: 11, padding: "3px 8px" }}
                          onClick={() => {
                            onMutateState((draft) => {
                              const res = resolveBattleRecognition(
                                draft,
                                offer.officerCharId,
                                "defect"
                              );
                              playCue(res.ok ? "war_drum" : "alert");
                              setActionHint(res.message);
                              return {};
                            });
                          }}
                          data-testid={`battle-rec-defect-${offer.officerCharId}`}
                        >
                          呼其倒戈
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Enemy Summary */}
              <div style={{ borderTop: "1px solid rgba(43,37,31,0.2)", paddingTop: 8 }}>
                <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 6 }}>
                  敌军序列 ({enemyUnits.length} 营)
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  {enemyUnits.map((e) => (
                    <div
                      key={e.id}
                      style={{
                        padding: "5px 7px",
                        backgroundColor: "#F3ECE0",
                        border: "1px solid rgba(43,37,31,0.3)",
                        fontSize: 11,
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700 }}>
                        <span>{e.hidden ? "林间疑兵（潜隐）" : e.name}</span>
                        <span>{e.hidden ? "???" : `${e.troops}人`}</span>
                      </div>
                      {!e.hidden && (
                        <div style={{ color: "#5B5146" }}>
                          坐标 ({e.x},{e.y})
                          {e.confusedTurns > 0 ? " · 混乱" : ""}
                          {e.onWall ? " · 城头" : ""}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </aside>

            {/* Center Column: 14x10 Battlefield Canvas + Action Toolbar + Advisor Preview */}
            <main
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 8,
                minHeight: 0,
                overflow: "hidden",
              }}
            >
              {/* Action Mode Toolbar */}
              <div
                className="ir-aged-card"
                style={{
                  padding: "6px 8px",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 6,
                }}
              >
                <div style={{ display: "flex", gap: 5, flexWrap: "wrap", alignItems: "center" }}>
                  <button
                    type="button"
                    className={`ir-ink-btn ${actionMode === "move" ? "active" : ""}`}
                    disabled={battle.outcome !== "ongoing" || battle.awaitingDuelCutIn}
                    onClick={() => {
                      playCue("wood_clack");
                      setActionMode("move");
                    }}
                    data-testid="battle-mode-move"
                  >
                    行军移阵
                  </button>
                  <button
                    type="button"
                    className={`ir-ink-btn ${actionMode === "attack" ? "active" : ""}`}
                    disabled={battle.outcome !== "ongoing" || battle.awaitingDuelCutIn}
                    onClick={() => {
                      playCue("wood_clack");
                      setActionMode("attack");
                    }}
                    data-testid="battle-mode-attack"
                  >
                    挥兵接战
                  </button>
                  {battle.isSiege && (
                    <>
                      <button
                        type="button"
                        className={`ir-ink-btn ${actionMode === "ram" ? "active" : ""}`}
                        disabled={
                          battle.outcome !== "ongoing" ||
                          battle.gateOpen ||
                          battle.awaitingDuelCutIn ||
                          (activeUnit?.troopType !== "sword_shield" &&
                            activeUnit?.troopType !== "halberd")
                        }
                        onClick={() => {
                          playCue("wood_clack");
                          setActionMode("ram");
                        }}
                        data-testid="battle-mode-ram"
                      >
                        冲车撞门
                      </button>
                      <button
                        type="button"
                        className={`ir-ink-btn ${actionMode === "ladder" ? "active" : ""}`}
                        disabled={
                          battle.outcome !== "ongoing" ||
                          battle.awaitingDuelCutIn ||
                          (activeUnit?.troopType !== "halberd" &&
                            activeUnit?.troopType !== "sword_shield")
                        }
                        onClick={() => {
                          playCue("wood_clack");
                          setActionMode("ladder");
                        }}
                        data-testid="battle-mode-ladder"
                      >
                        架设云梯
                      </button>
                      <button
                        type="button"
                        className="ir-plaque-btn"
                        disabled={
                          battle.outcome !== "ongoing" ||
                          battle.gateOpen ||
                          battle.awaitingDuelCutIn ||
                          activeUnit?.troopType !== "dead_squad"
                        }
                        onClick={handleOpenGateFromInside}
                        data-testid="battle-open-gate-btn"
                      >
                        夜登斩关
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className={`ir-ink-btn ${actionMode === "fire" ? "active" : ""}`}
                    disabled={battle.outcome !== "ongoing" || battle.awaitingDuelCutIn}
                    onClick={() => {
                      playCue("wood_clack");
                      setActionMode("fire");
                    }}
                    data-testid="battle-mode-fire"
                  >
                    顺风火攻
                  </button>
                </div>

                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                  <button
                    type="button"
                    className="ir-plaque-btn"
                    style={{ borderColor: "#B8312A" }}
                    disabled={
                      battle.outcome !== "ongoing" ||
                      battle.awaitingDuelCutIn ||
                      enemyCmdStatus !== "active"
                    }
                    onClick={handleDuelCutIn}
                    data-testid="battle-duel-cutin-btn"
                  >
                    阵前叫阵 (7×5)
                  </button>
                  <button
                    type="button"
                    className={`ir-ink-btn ${showAdvisorPreview ? "active" : ""}`}
                    disabled={battle.outcome !== "ongoing" || battle.awaitingDuelCutIn}
                    onClick={() => {
                      playCue("wood_clack");
                      setShowAdvisorPreview((v) => !v);
                    }}
                    data-testid="battle-advisor-btn"
                  >
                    军师沙盘推演
                  </button>
                  <SealStampButton
                    label="结束回合"
                    disabled={battle.outcome !== "ongoing" || battle.awaitingDuelCutIn}
                    onClick={handleEndTurn}
                    testId="battle-end-turn-btn"
                  />
                </div>
              </div>

              {/* Advisor Auto-Resolve Drawer */}
              {showAdvisorPreview && prediction && battle.outcome === "ongoing" && (
                <div
                  className="ir-woodblock-panel"
                  style={{
                    padding: "8px 12px",
                    backgroundColor: "#EFE5D2",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 10,
                    flexWrap: "wrap",
                  }}
                  data-testid="battle-advisor-preview"
                >
                  <div style={{ fontSize: 12, lineHeight: 1.5, flex: 1 }}>
                    <strong>{prediction.advisorSummary}</strong>
                    <div style={{ color: "#5B5146" }}>
                      预计士气：攻方 {prediction.estimatedAttackerMorale} / 守方{" "}
                      {prediction.estimatedDefenderMorale}
                    </div>
                  </div>
                  <SealStampButton
                    label="依计自动决胜"
                    onClick={handleAutoResolve}
                    testId="battle-auto-resolve-btn"
                  />
                </div>
              )}

              {/* 14x10 Battlefield Canvas */}
              <div
                style={{
                  position: "relative",
                  flex: "1 1 auto",
                  minHeight: 260,
                  border: "1.5px solid #2B251F",
                  backgroundColor: "#F3ECE0",
                }}
              >
                <canvas
                  ref={canvasRef}
                  style={{ width: "100%", height: "100%", display: "block", cursor: "pointer" }}
                  onPointerMove={handleCanvasPointerMove}
                  onPointerDown={handleCanvasClick}
                  data-testid="battle-tactical-canvas"
                />

                {clashBanner && (
                  <div
                    key={clashBanner.id}
                    className={`ir-clash-banner ${clashBanner.tone === "crimson" ? "crimson" : ""}`}
                    aria-hidden="true"
                  >
                    {clashBanner.text}
                  </div>
                )}

                {battleForecast && (
                  <div className="ir-tactical-forecast" data-testid="battle-damage-forecast">
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <strong style={{ color: "#f2cf84" }}>{battleForecast.attackerName}</strong>
                      <span>→ {battleForecast.targetName}</span>
                    </div>
                    <div style={{ marginTop: 2 }}>
                      预计杀伤：
                      <strong style={{ color: "#ff8c78", fontSize: 13.5 }}>
                        约 {battleForecast.estLoss} 兵
                      </strong>
                      {battleForecast.willWipe ? (
                        <span style={{ marginLeft: 6, color: "#ffdf78", fontWeight: 800 }}>
                          ★ 可一举全歼！
                        </span>
                      ) : (
                        <span style={{ marginLeft: 6, color: "rgba(235,222,198,0.8)" }}>
                          （敌余约 {Math.max(0, battleForecast.targetTroops - battleForecast.estLoss)}）
                        </span>
                      )}
                    </div>
                    {battleForecast.tags.length > 0 && (
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 3 }}>
                        {battleForecast.tags.map((t, idx) => (
                          <span
                            key={idx}
                            style={{
                              fontSize: 10.5,
                              fontWeight: 700,
                              color: t.tone === "good" ? "#96e0b4" : "#ff9a88",
                            }}
                          >
                            {t.text}
                          </span>
                        ))}
                      </div>
                    )}
                    <div style={{ fontSize: 10.5, color: "rgba(235,222,198,0.7)", marginTop: 2 }}>
                      点击此格直接挥兵出击
                    </div>
                  </div>
                )}

                {/* Ongoing Victory / Defeat Completion Overlay */}
                {battle.outcome !== "ongoing" && (
                  <div
                    className="ir-woodblock-panel"
                    style={{
                      position: "absolute",
                      inset: "auto 18px 18px 18px",
                      padding: "14px 16px",
                      backgroundColor: "rgba(243, 236, 224, 0.96)",
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 12,
                      zIndex: 10,
                    }}
                    data-testid="battle-complete-overlay"
                  >
                    <div>
                      <strong
                        style={{
                          fontSize: 16,
                          color:
                            (battle.playerTeam === "attacker" && battle.outcome === "attacker_win") ||
                            (battle.playerTeam === "defender" && battle.outcome === "defender_win")
                              ? "#4B6D5B"
                              : "#8F221D",
                        }}
                      >
                        {battle.outcome === "attacker_win" ? "攻方克敌制胜！" : "守军力保城池！"}
                      </strong>
                      <div style={{ fontSize: 13, color: "#4E463D", marginTop: 3 }}>
                        大局已定，请鸣金收兵并录入九州邸报史册。
                      </div>
                    </div>
                    <SealStampButton
                      label="结算战局"
                      onClick={handleCompleteBattle}
                      testId="battle-complete-btn"
                    />
                  </div>
                )}
              </div>

              {/* Cell Inspection & Hint Bar */}
              <div
                style={{
                  padding: "5px 8px",
                  backgroundColor: "#EAE0CE",
                  border: "1px solid rgba(43,37,31,0.35)",
                  fontSize: 12,
                  display: "flex",
                  justifyContent: "space-between",
                  gap: 10,
                }}
              >
                <span data-testid="battle-cell-inspect">
                  {inspectedInfo ? inspectedInfo.summary : "悬停沙盘可察看地形、城门耐久与部曲状态"}
                </span>
                {actionHint && <span style={{ color: "#8F221D", fontWeight: 600 }}>{actionHint}</span>}
              </div>
            </main>

            {/* Right Sidebar: Classical-Chinese Battle Log */}
            <aside
              className="ir-aged-card"
              style={{
                padding: 10,
                display: "flex",
                flexDirection: "column",
                gap: 6,
                overflowY: "auto",
              }}
              data-testid="battle-combat-log"
            >
              <strong style={{ fontSize: 14, borderBottom: "1px solid rgba(43,37,31,0.25)", paddingBottom: 4 }}>
                军情战报
              </strong>
              <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12, lineHeight: 1.55 }}>
                {battle.logs
                  .slice()
                  .reverse()
                  .map((line, idx) => (
                    <div
                      key={idx}
                      style={{
                        padding: "5px 7px",
                        backgroundColor: idx === 0 ? "#F7EFE1" : "#F3ECE0",
                        borderLeft: idx === 0 ? "3px solid #B8312A" : "2px solid #84796B",
                      }}
                    >
                      {line}
                    </div>
                  ))}
              </div>
            </aside>
          </div>
        ) : null}
      </div>
    </div>
  );
};
