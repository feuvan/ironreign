import React, { useEffect, useMemo, useRef, useState } from "react";
import { playCue } from "../../audio/pentatonicSynth";
import { createWeatherParticles, type WeatherParticle } from "../../ink/paperShader";
import {
  createCombatJuice,
  hitTestDuelCell,
  inspectDuelCell,
  renderDuelBoard,
  spawnFloatingText,
  spawnInkSplash,
  triggerBoardShake,
  triggerCombatStrike,
  type CombatJuiceState,
  type InkSplashEffect,
} from "../../ink/tacticalCanvas";
import {
  applyDuelFateChoice,
  commitStancesAndResolve,
  completeDuel,
  discardDuelCard,
  DUEL_GRID_HEIGHT,
  DUEL_GRID_WIDTH,
  endDuelPlayerTurn,
  flipDuelProp,
  getActiveDuel,
  moveDuelUnit,
  playDuelCard,
  stepDuelAiTurn,
  strikeDuelProp,
  type DuelFateChoice,
  type DuelOutcome,
  type DuelStance,
  type DuelUnit,
} from "../../sim/duel";
import { defaultNarrativeProvider } from "../../sim/narrative";
import type { MartialCardDef, SimHooks, WorldState } from "../../sim/types";
import { PortraitCanvas } from "./PortraitCanvas";
import { SealStampButton } from "./SealStampButton";

export interface DuelViewProps {
  state: WorldState;
  simHooks: SimHooks;
  outcomeSummary?: DuelOutcome | null;
  onMutateState: (
    updater: (draft: WorldState) => { notice?: string | null; outcome?: DuelOutcome | null }
  ) => void;
  onDismissSummary: () => void;
}

type InteractionMode = "move" | "flip" | "strike" | "card";

const MODE_META: Record<string, { title: string; badge: string; goal: string }> = {
  duel: {
    title: "生死相搏 · 一对一决斗",
    badge: "决斗",
    goal: "击倒对手即可获胜；借悬崖女墙击退可一击制胜。",
  },
  brawl: {
    title: "群雄混战 · 客栈厅堂交锋",
    badge: "群斗",
    goal: "善用桌案掩体、承重梁柱与火盆，击溃全部敌手。",
  },
  escort_vip: {
    title: "护镖突围 · 绝境护送",
    badge: "护镖",
    goal: "护送「要客」抵达右侧绿色突围口，或歼灭全部拦路之敌。",
  },
  night_raid: {
    title: "王府夜袭 · 潜行斩首",
    badge: "夜袭",
    goal: "伏击目标并退回左侧撤离点，或肃清护卫；慎防警戒值爆表召来援兵！",
  },
};

const STANCE_OPTIONS: Array<{
  stance: DuelStance;
  name: string;
  counters: string;
  desc: string;
  color: string;
}> = [
  {
    stance: "pojun",
    name: "破军",
    counters: "克 灵蛇 · 惧 玄武",
    desc: "刚猛破锋之势，制胜可破防并蓄气 +1、伤增 +35%。",
    color: "#B8312A",
  },
  {
    stance: "lingshe",
    name: "灵蛇",
    counters: "克 玄武 · 惧 破军",
    desc: "诡变游走身法，绕开重守并破防蓄气 +1、伤增 +35%。",
    color: "#2E5B88",
  },
  {
    stance: "xuanwu",
    name: "玄武",
    counters: "克 破军 · 惧 灵蛇",
    desc: "沉稳御劲架势，卸开猛劈并破防蓄气 +1、伤增 +35%。",
    color: "#4B6D5B",
  },
];

const STANCE_LABEL_CN: Record<DuelStance, string> = {
  pojun: "破军",
  lingshe: "灵蛇",
  xuanwu: "玄武",
};

const PASSIVE_LABEL_CN: Record<string, string> = {
  bati: "霸体 · 免疫击退",
  frost_slow: "寒冰 · 滞缓敌行",
  qi_leech: "吸气 · 命中汲气",
  regen_hp: "洗髓 · 回合回血",
  stance_master: "紫霞 · 克势伤增50%",
  berserk_low_hp: "狂沙 · 残血狂攻",
  counter_guard: "太虚 · 震反近敌",
  crippled_surge: "残阳 · 绝境猛击",
  huti: "护体 · 稳固真气盾",
};

function manhattan(ax: number, ay: number, bx: number, by: number): number {
  return Math.abs(ax - bx) + Math.abs(ay - by);
}

export const DuelView: React.FC<DuelViewProps> = ({
  state,
  simHooks,
  outcomeSummary,
  onMutateState,
  onDismissSummary,
}) => {
  const duel = getActiveDuel(state);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const particlesRef = useRef<WeatherParticle[]>(createWeatherParticles(36, 760, 480, 3030));
  const splashesRef = useRef<InkSplashEffect[]>([]);
  const juiceRef = useRef<CombatJuiceState>(createCombatJuice());
  const bannerTimerRef = useRef<number | null>(null);

  const [selectedUnitId, setSelectedUnitId] = useState<string | null>(null);
  const [interactionMode, setInteractionMode] = useState<InteractionMode>("move");
  const [selectedCardIdx, setSelectedCardIdx] = useState<number | null>(null);
  const [hoveredCell, setHoveredCell] = useState<{ x: number; y: number } | null>(null);
  const [selectedCell, setSelectedCell] = useState<{ x: number; y: number } | null>(null);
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

  const playerAllies = useMemo(
    () => (duel ? duel.units.filter((u) => u.alive && u.team === "player") : []),
    [duel]
  );

  const activeUnit: DuelUnit | null = useMemo(() => {
    if (!duel) return null;
    if (selectedUnitId) {
      const found = duel.units.find((u) => u.id === selectedUnitId && u.alive && u.team === "player");
      if (found) return found;
    }
    return (
      duel.units.find((u) => u.isPlayer && u.alive) ??
      duel.units.find((u) => u.team === "player" && u.alive) ??
      null
    );
  }, [duel, selectedUnitId]);

  const enemies = useMemo(
    () => (duel ? duel.units.filter((u) => u.team === "enemy") : []),
    [duel]
  );

  const selectedCardId = useMemo(() => {
    if (!activeUnit || selectedCardIdx === null) return null;
    return activeUnit.hand[selectedCardIdx] ?? null;
  }, [activeUnit, selectedCardIdx]);

  const selectedCardDef: MartialCardDef | null = useMemo(() => {
    if (!selectedCardId) return null;
    return state.martialCards[selectedCardId] ?? null;
  }, [selectedCardId, state.martialCards]);

  // Reset card selection if unit hand changes
  useEffect(() => {
    if (interactionMode === "card" && (!selectedCardDef || !activeUnit)) {
      setInteractionMode("move");
      setSelectedCardIdx(null);
    }
  }, [interactionMode, selectedCardDef, activeUnit]);

  const needsStanceCommit = Boolean(
    duel && duel.outcome === "ongoing" && duel.activeTeam === "player" && duel.roundStanceWinner === null
  );

  const validMoveCells = useMemo(() => {
    if (!duel || !activeUnit || needsStanceCommit || duel.outcome !== "ongoing") return [];
    if (interactionMode !== "move" || activeUnit.ap < 1 || activeUnit.stunnedTurns > 0) return [];
    const cells: Array<{ x: number; y: number }> = [];
    const dirs = [
      { dx: 1, dy: 0 },
      { dx: -1, dy: 0 },
      { dx: 0, dy: 1 },
      { dx: 0, dy: -1 },
    ];
    for (const d of dirs) {
      const nx = activeUnit.x + d.dx;
      const ny = activeUnit.y + d.dy;
      if (nx < 0 || nx >= DUEL_GRID_WIDTH || ny < 0 || ny >= DUEL_GRID_HEIGHT) continue;
      if (duel.units.some((u) => u.alive && u.x === nx && u.y === ny)) continue;
      const prop = duel.props.find((p) => p.x === nx && p.y === ny);
      if (prop && !prop.collapsed) continue;
      cells.push({ x: nx, y: ny });
    }
    return cells;
  }, [duel, activeUnit, interactionMode, needsStanceCommit]);

  const validTargetCells = useMemo(() => {
    if (!duel || !activeUnit || needsStanceCommit || duel.outcome !== "ongoing") return [];
    const cells: Array<{ x: number; y: number }> = [];

    if (interactionMode === "flip") {
      if (activeUnit.ap < 1) return [];
      for (const p of duel.props) {
        if (
          p.kind === "table" &&
          !p.collapsed &&
          !p.flipped &&
          manhattan(activeUnit.x, activeUnit.y, p.x, p.y) <= 1
        ) {
          cells.push({ x: p.x, y: p.y });
        }
      }
      return cells;
    }

    if (interactionMode === "strike") {
      if (activeUnit.ap < 1) return [];
      for (const p of duel.props) {
        if (
          !p.collapsed &&
          (p.kind === "pillar" || p.kind === "table" || p.kind === "brazier") &&
          manhattan(activeUnit.x, activeUnit.y, p.x, p.y) <= 2
        ) {
          cells.push({ x: p.x, y: p.y });
        }
      }
      return cells;
    }

    if (interactionMode === "card" && selectedCardDef) {
      if (activeUnit.ap < selectedCardDef.apCost || activeUnit.qi < selectedCardDef.qiCost) {
        return [];
      }
      if (selectedCardDef.range === 0) {
        return [{ x: activeUnit.x, y: activeUnit.y }];
      }
      for (let y = 0; y < DUEL_GRID_HEIGHT; y++) {
        for (let x = 0; x < DUEL_GRID_WIDTH; x++) {
          const d = manhattan(activeUnit.x, activeUnit.y, x, y);
          if (d > 0 && d <= selectedCardDef.range) {
            cells.push({ x, y });
          }
        }
      }
      return cells;
    }

    return cells;
  }, [duel, activeUnit, interactionMode, selectedCardDef, needsStanceCommit]);

  // Canvas animation loop
  useEffect(() => {
    if (!duel) return;
    let rafId = 0;
    let lastTs = performance.now();

    const draw = (ts: number) => {
      const canvas = canvasRef.current;
      if (canvas) {
        const rect = canvas.getBoundingClientRect();
        const w = Math.max(320, Math.floor(rect.width));
        const h = Math.max(220, Math.floor(rect.height));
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
          renderDuelBoard(ctx, state, duel, w, h, {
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
    duel,
    hoveredCell,
    selectedCell,
    validMoveCells,
    validTargetCells,
    activeUnit?.id,
  ]);

  const inspectedInfo = useMemo(() => {
    if (!duel) return null;
    const c = hoveredCell ?? selectedCell;
    if (!c) return null;
    return inspectDuelCell(duel, c.x, c.y);
  }, [duel, hoveredCell, selectedCell]);

  // Live tactical damage & kill forecast when targeting an enemy with a selected martial card
  const duelForecast = useMemo(() => {
    if (!duel || !activeUnit || duel.outcome !== "ongoing" || needsStanceCommit) return null;
    if (interactionMode !== "card" || !selectedCardDef || selectedCardDef.damage <= 0) return null;
    if (!hoveredCell) return null;
    const dist = manhattan(activeUnit.x, activeUnit.y, hoveredCell.x, hoveredCell.y);
    if (dist === 0 || dist > selectedCardDef.range) return null;
    const target = duel.units.find(
      (u) => u.alive && u.team === "enemy" && u.x === hoveredCell.x && u.y === hoveredCell.y
    );
    if (!target) return null;

    let estDmg =
      selectedCardDef.damage +
      Math.round((activeUnit.martial - 60) * 0.25) +
      activeUnit.combatArt * 2;
    const notes: string[] = [];

    if (duel.roundStanceWinner === "player") {
      const mult = activeUnit.passives.includes("stance_master") ? 1.5 : 1.35;
      estDmg = Math.round(estDmg * mult);
      notes.push(`架势克制 ×${mult}`);
    }
    if (
      (activeUnit.passives.includes("berserk_low_hp") ||
        activeUnit.passives.includes("crippled_surge")) &&
      activeUnit.hp < activeUnit.maxHp * 0.55
    ) {
      estDmg = Math.round(estDmg * 1.25);
      notes.push("残血狂攻 ×1.25");
    }

    const hpAfterGuard = Math.max(0, estDmg - target.guard);
    if (target.guard > 0) {
      notes.push(`敌盾抵消 ${Math.min(target.guard, estDmg)}`);
    }

    let cliffInstantKo = false;
    if ((selectedCardDef.knockback ?? 0) > 0 && !target.passives.includes("bati")) {
      const dx = Math.sign(target.x - activeUnit.x);
      const dy = Math.sign(target.y - activeUnit.y);
      const steps = selectedCardDef.knockback ?? 0;
      for (let s = 1; s <= steps; s++) {
        const nx = target.x + dx * s;
        const ny = target.y + dy * s;
        const hazard = duel.props.find(
          (p) => p.x === nx && p.y === ny && (p.kind === "cliff" || p.kind === "parapet")
        );
        if (hazard) {
          cliffInstantKo = true;
          break;
        }
      }
    }

    const isLethal = cliffInstantKo || hpAfterGuard >= target.hp;
    return {
      targetName: target.name,
      cardName: selectedCardDef.name,
      estDmg,
      hpAfterGuard,
      targetHp: target.hp,
      cliffInstantKo,
      isLethal,
      notes,
    };
  }, [duel, activeUnit, needsStanceCommit, interactionMode, selectedCardDef, hoveredCell]);

  // Ref-backed keyboard handler for crisp Duel hotkeys (Q/W/E stances, 1-8 cards, Esc, Space end turn)
  const duelKeyHandlersRef = useRef<{
    commitStance: (s: DuelStance) => void;
    playCardByIndex: (idx: number) => void;
    endTurn: () => void;
  }>({
    commitStance: () => {},
    playCardByIndex: () => {},
    endTurn: () => {},
  });

  useEffect(() => {
    if (!duel || duel.outcome !== "ongoing") return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      if (needsStanceCommit) {
        if (e.key === "q" || e.key === "Q") {
          e.preventDefault();
          duelKeyHandlersRef.current.commitStance("pojun");
        } else if (e.key === "w" || e.key === "W") {
          e.preventDefault();
          duelKeyHandlersRef.current.commitStance("lingshe");
        } else if (e.key === "e" || e.key === "E") {
          e.preventDefault();
          duelKeyHandlersRef.current.commitStance("xuanwu");
        }
        return;
      }

      if (e.key === "Escape") {
        setInteractionMode("move");
        setSelectedCardIdx(null);
        return;
      }
      if (e.code === "Space") {
        e.preventDefault();
        duelKeyHandlersRef.current.endTurn();
        return;
      }
      if (e.key >= "1" && e.key <= "8") {
        const idx = Number(e.key) - 1;
        e.preventDefault();
        duelKeyHandlersRef.current.playCardByIndex(idx);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [duel, needsStanceCommit]);

  if (!duel && !outcomeSummary) return null;

  const playerUnit = duel?.units.find((u) => u.isPlayer) ?? null;
  const vipUnit = duel?.units.find((u) => u.isVip) ?? null;
  const playerChar = state.characters[state.playerCharId];
  const primaryEnemyUnit = enemies[0] ?? null;
  const primaryEnemyChar = primaryEnemyUnit?.charId
    ? state.characters[primaryEnemyUnit.charId]
    : undefined;

  const modeInfo = MODE_META[duel?.mode ?? outcomeSummary?.mode ?? "duel"] ?? MODE_META.duel!;

  const handleCommitStance = (stance: DuelStance) => {
    if (!duel) return;
    onMutateState((draft) => {
      const res = commitStancesAndResolve(draft, stance);
      if (res) {
        playCue(res.winner === "player" ? "blade_clash" : res.winner === "enemy" ? "alert" : "wood_clack");
        if (playerUnit) {
          spawnInkSplash(
            splashesRef.current,
            playerUnit.x,
            playerUnit.y,
            "stance",
            res.winner === "player" ? "#C49A3E" : "#4E463D"
          );
          if (res.winner === "player") {
            triggerBoardShake(juiceRef.current, 6);
            spawnFloatingText(juiceRef.current, playerUnit.x, playerUnit.y, "克制 +35%伤 +1气", "#f6d88e", 1.12);
            showClashBanner(`【${STANCE_LABEL_CN[res.playerStance]}】克【${STANCE_LABEL_CN[res.aiStance]}】· 气势压制！`, "gold");
          } else if (res.winner === "enemy") {
            triggerBoardShake(juiceRef.current, 5);
            spawnFloatingText(juiceRef.current, playerUnit.x, playerUnit.y, "架势受制！", "#ff8d7a", 1.05);
            showClashBanner(`敌出【${STANCE_LABEL_CN[res.aiStance]}】占得先机！`, "crimson");
          } else {
            spawnFloatingText(juiceRef.current, playerUnit.x, playerUnit.y, "势均力敌", "#e8ddc6", 0.95);
          }
        }
        setActionHint(res.summary);
      }
      return {};
    });
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cell = hitTestDuelCell(rect.width, rect.height, e.clientX - rect.left, e.clientY - rect.top);
    setHoveredCell(cell);
  };

  const handleCanvasClick = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!duel || !activeUnit) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cell = hitTestDuelCell(rect.width, rect.height, e.clientX - rect.left, e.clientY - rect.top);
    if (!cell) return;
    setSelectedCell(cell);

    if (duel.outcome !== "ongoing" || duel.activeTeam !== "player") return;
    if (needsStanceCommit) {
      playCue("alert");
      setActionHint("请先亮出本回合架势（破军 / 灵蛇 / 玄武），再行出招移步！");
      return;
    }

    // If clicking another alive allied unit in move mode when not adjacent-moving, switch active unit
    const clickedAlly = duel.units.find(
      (u) => u.alive && u.team === "player" && u.x === cell.x && u.y === cell.y
    );
    if (clickedAlly && interactionMode === "move" && clickedAlly.id !== activeUnit.id) {
      playCue("wood_clack");
      setSelectedUnitId(clickedAlly.id);
      setActionHint(`切换操控「${clickedAlly.name}」。`);
      return;
    }

    if (interactionMode === "move") {
      onMutateState((draft) => {
        const res = moveDuelUnit(draft, activeUnit.id, cell.x, cell.y);
        playCue(res.ok ? "wood_clack" : "alert");
        setActionHint(res.message);
        return {};
      });
      return;
    }

    if (interactionMode === "flip") {
      const prop = duel.props.find((p) => p.x === cell.x && p.y === cell.y);
      if (!prop) {
        setActionHint("此处并无可掀翻的桌案。");
        return;
      }
      onMutateState((draft) => {
        const res = flipDuelProp(draft, activeUnit.id, prop.id);
        playCue(res.ok ? "blade_clash" : "alert");
        if (res.ok) {
          spawnInkSplash(splashesRef.current, prop.x, prop.y, "impact");
        }
        setActionHint(res.message);
        setInteractionMode("move");
        return {};
      });
      return;
    }

    if (interactionMode === "strike") {
      const prop = duel.props.find((p) => p.x === cell.x && p.y === cell.y);
      if (!prop) {
        setActionHint("此处无可击破的厅堂物件（梁柱 / 火盆 / 桌案）。");
        return;
      }
      onMutateState((draft) => {
        const res = strikeDuelProp(draft, activeUnit.id, prop.id, true);
        playCue(res.ok ? "blade_clash" : "alert");
        if (res.ok) {
          spawnInkSplash(
            splashesRef.current,
            prop.x,
            prop.y,
            res.collapsedPillar ? "collapse" : res.ignitedBrazier ? "fire" : "impact"
          );
        }
        setActionHint(res.message);
        setInteractionMode("move");
        return {};
      });
      return;
    }

    if (interactionMode === "card" && selectedCardId && selectedCardDef) {
      const targetEnemyBefore = duel.units.find((u) => u.alive && u.x === cell.x && u.y === cell.y);
      onMutateState((draft) => {
        const res = playDuelCard(draft, activeUnit.id, selectedCardId, cell.x, cell.y);
        if (res.ok) {
          playCue(res.triggeredInstantKo || (res.damageDealt ?? 0) > 0 ? "blade_clash" : "wood_clack");
          spawnInkSplash(
            splashesRef.current,
            cell.x,
            cell.y,
            res.collapsedPillar
              ? "collapse"
              : res.ignitedBrazier
              ? "fire"
              : (selectedCardDef.damage ?? 0) > 0
              ? "slash"
              : "heal"
          );
          const dmg = res.damageDealt ?? 0;
          triggerCombatStrike(juiceRef.current, {
            attackerId: activeUnit.id,
            targetId: targetEnemyBefore?.id,
            fromX: activeUnit.x,
            fromY: activeUnit.y,
            toX: cell.x,
            toY: cell.y,
            beamColor:
              selectedCardDef.stance === "pojun"
                ? "#f05e4a"
                : selectedCardDef.stance === "lingshe"
                ? "#72c2e8"
                : "#74d49e",
            shakePx: res.triggeredInstantKo ? 12 : res.collapsedPillar ? 10 : dmg >= 22 ? 8 : dmg > 0 ? 5 : 2,
            floatingText: res.triggeredInstantKo
              ? "绝杀坠落！"
              : dmg > 0
              ? `-${dmg}`
              : selectedCardDef.effect?.includes("guard")
              ? "护体真气"
              : selectedCardDef.effect?.includes("heal")
              ? "调息回血"
              : selectedCardDef.name,
            floatingColor: res.triggeredInstantKo
              ? "#ffdf78"
              : dmg > 0
              ? "#ff8470"
              : "#82e8ae",
            floatingScale: res.triggeredInstantKo ? 1.35 : dmg >= 24 ? 1.22 : 1.05,
          });
          if (res.triggeredInstantKo) {
            showClashBanner(`【${selectedCardDef.name}】击落绝壁 · 一击制胜！`, "crimson");
          } else if (res.collapsedPillar) {
            showClashBanner(`梁柱轰塌 · 瓦砾震慑周遭！`, "crimson");
          } else if (dmg >= 26) {
            showClashBanner(`【${selectedCardDef.name}】破敌 ${dmg} 气血！`, "gold");
          }
          setInteractionMode("move");
          setSelectedCardIdx(null);
        } else {
          playCue("alert");
        }
        setActionHint(res.message);
        return {};
      });
    }
  };

  const handleSelfPlayCard = (cardIdx: number, cardId: string) => {
    if (!duel || !activeUnit || needsStanceCommit) return;
    const def = state.martialCards[cardId];
    onMutateState((draft) => {
      const res = playDuelCard(draft, activeUnit.id, cardId, activeUnit.x, activeUnit.y);
      if (res.ok) {
        playCue("wood_clack");
        spawnInkSplash(splashesRef.current, activeUnit.x, activeUnit.y, "heal");
        const healText = def?.effect?.includes("heal")
          ? "调息回血"
          : def?.effect?.includes("guard")
          ? "护体真气"
          : def?.name ?? "运功";
        spawnFloatingText(juiceRef.current, activeUnit.x, activeUnit.y, healText, "#82e8ae", 1.08);
        setSelectedCardIdx(null);
        setInteractionMode("move");
      } else {
        playCue("alert");
      }
      setActionHint(res.message);
      return {};
    });
    if (selectedCardIdx === cardIdx) {
      setSelectedCardIdx(null);
    }
  };

  const handleEndTurn = () => {
    if (!duel || duel.outcome !== "ongoing") return;
    const beforeHp = new Map<string, number>();
    for (const u of duel.units) {
      beforeHp.set(u.id, u.hp);
    }
    onMutateState((draft) => {
      const endRes = endDuelPlayerTurn(draft);
      if (endRes.outcome === "ongoing") {
        const aiRes = stepDuelAiTurn(draft);
        playCue(aiRes.outcome === "ongoing" ? "blade_clash" : "alert");
        const activeDraftDuel = getActiveDuel(draft);
        const enemyAct = activeDraftDuel?.units.find((u) => u.alive && u.team === "enemy");
        if (activeDraftDuel) {
          for (const u of activeDraftDuel.units) {
            if (u.team !== "player") continue;
            const prev = beforeHp.get(u.id) ?? u.hp;
            const lost = prev - u.hp;
            if (lost > 0) {
              spawnInkSplash(splashesRef.current, u.x, u.y, "slash", "#c2352c");
              triggerCombatStrike(juiceRef.current, {
                attackerId: enemyAct?.id,
                targetId: u.id,
                fromX: enemyAct?.x ?? u.x,
                fromY: enemyAct?.y ?? u.y,
                toX: u.x,
                toY: u.y,
                beamColor: "#e64a38",
                shakePx: lost >= 20 ? 8 : 5,
                floatingText: `-${lost}`,
                floatingColor: "#ff7a68",
                floatingScale: 1.15,
              });
            }
          }
        }
        setActionHint(aiRes.message);
      } else {
        playCue("alert");
        setActionHint(endRes.message);
      }
      setInteractionMode("move");
      setSelectedCardIdx(null);
      return {};
    });
  };

  const handleFateChoice = (fate: DuelFateChoice) => {
    onMutateState((draft) => {
      const res = applyDuelFateChoice(draft, fate, simHooks, undefined, defaultNarrativeProvider);
      playCue("blade_clash");
      return {
        notice: res.summary,
        outcome: draft.pendingEvent || draft.pendingInheritance ? null : res,
      };
    });
  };

  const handleConcludeLossOrDraw = () => {
    onMutateState((draft) => {
      const res = completeDuel(draft, simHooks, undefined, defaultNarrativeProvider);
      playCue("seal_stamp");
      return {
        notice: res.summary,
        outcome: draft.pendingEvent || draft.pendingInheritance ? null : res,
      };
    });
  };

  // Sync latest callbacks for keyboard shortcut handler
  duelKeyHandlersRef.current = {
    commitStance: handleCommitStance,
    endTurn: handleEndTurn,
    playCardByIndex: (idx: number) => {
      if (!duel || !activeUnit || needsStanceCommit || duel.outcome !== "ongoing") return;
      const cardId = activeUnit.hand[idx];
      if (!cardId) return;
      const def = state.martialCards[cardId];
      if (!def) return;
      if (activeUnit.ap < def.apCost || activeUnit.qi < def.qiCost || activeUnit.stunnedTurns > 0) {
        playCue("alert");
        setActionHint(`行动点或真气不足，无法施展【${def.name}】。`);
        return;
      }
      if (def.range === 0) {
        handleSelfPlayCard(idx, cardId);
        return;
      }
      const alreadySel = interactionMode === "card" && selectedCardIdx === idx;
      if (alreadySel) {
        const inRangeEnemy = enemies
          .filter((e) => e.alive && manhattan(activeUnit.x, activeUnit.y, e.x, e.y) <= def.range)
          .sort(
            (a, b) =>
              manhattan(activeUnit.x, activeUnit.y, a.x, a.y) -
              manhattan(activeUnit.x, activeUnit.y, b.x, b.y)
          )[0];
        if (inRangeEnemy) {
          const stanceAccent =
            def.stance === "pojun" ? "#b8312a" : def.stance === "lingshe" ? "#2e5b88" : "#4b7a62";
          onMutateState((draft) => {
            const res = playDuelCard(draft, activeUnit.id, cardId, inRangeEnemy.x, inRangeEnemy.y);
            if (res.ok) {
              playCue("blade_clash");
              spawnInkSplash(splashesRef.current, inRangeEnemy.x, inRangeEnemy.y, "slash");
              const dmg = res.damageDealt ?? 0;
              triggerCombatStrike(juiceRef.current, {
                attackerId: activeUnit.id,
                targetId: inRangeEnemy.id,
                fromX: activeUnit.x,
                fromY: activeUnit.y,
                toX: inRangeEnemy.x,
                toY: inRangeEnemy.y,
                beamColor: stanceAccent,
                shakePx: res.triggeredInstantKo ? 12 : dmg >= 22 ? 8 : 5,
                floatingText: res.triggeredInstantKo ? "绝杀坠落！" : dmg > 0 ? `-${dmg}` : def.name,
                floatingColor: res.triggeredInstantKo ? "#ffdf78" : "#ff8470",
                floatingScale: res.triggeredInstantKo ? 1.35 : 1.15,
              });
              setInteractionMode("move");
              setSelectedCardIdx(null);
            } else {
              playCue("alert");
            }
            setActionHint(res.message);
            return {};
          });
          return;
        }
      }
      playCue("wood_clack");
      setInteractionMode("card");
      setSelectedCardIdx(idx);
      setActionHint(`已择【${def.name}】（射程 ${def.range} 格），点棋盘目标或再按 [${idx + 1}] 直击最近敌手。`);
    },
  };

  const alertPct =
    duel && duel.mode === "night_raid"
      ? Math.min(100, Math.round((duel.alertLevel / Math.max(1, duel.alertThreshold)) * 100))
      : 0;

  return (
    <div
      className="ir-modal-backdrop"
      role="dialog"
      aria-modal="true"
      data-testid="duel-view-modal"
      style={{ zIndex: 60 }}
    >
      <div
        className="ir-woodblock-panel"
        style={{
          width: "min(1180px, 98vw)",
          height: "min(92vh, 840px)",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        {/* Top Header */}
        <div className="ir-modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <span
              className="ir-badge"
              style={{ borderColor: "#e67363", color: "#ffb2a6", fontWeight: 700 }}
            >
              7×5 {modeInfo.badge}
            </span>
            <h2 className="ir-modal-title">{modeInfo.title}</h2>
            {duel && (
              <span className="ir-badge" data-testid="duel-turn-badge">
                第 {duel.turn} 回合
              </span>
            )}
            {duel?.mode === "night_raid" && (
              <div
                style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}
                data-testid="night-raid-alert-gauge"
              >
                <span style={{ fontWeight: 700, color: alertPct >= 75 ? "#ff9282" : "#f2cf84" }}>
                  警戒 {duel.alertLevel}/{duel.alertThreshold}
                </span>
                <div
                  style={{
                    width: 88,
                    height: 8,
                    border: "1px solid #2B251F",
                    backgroundColor: "#EAE0CE",
                  }}
                >
                  <div
                    style={{
                      width: `${alertPct}%`,
                      height: "100%",
                      backgroundColor: alertPct >= 75 ? "#B8312A" : "#C49A3E",
                    }}
                  />
                </div>
                {duel.reinforcementsSpawned > 0 && (
                  <span className="ir-badge" style={{ color: "#B8312A" }}>
                    援军×{duel.reinforcementsSpawned}
                  </span>
                )}
              </div>
            )}
          </div>
          <div style={{ fontSize: 12, color: "rgba(235, 222, 198, 0.82)" }}>{modeInfo.goal}</div>
        </div>

        {/* Post-Completion Summary Screen */}
        {!duel && outcomeSummary ? (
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
            data-testid="duel-outcome-summary"
          >
            <h3 style={{ margin: 0, fontSize: 22, color: outcomeSummary.outcome === "win" ? "#4B6D5B" : "#8F221D" }}>
              {outcomeSummary.outcome === "win"
                ? "此战告捷 · 鸣金收兵"
                : outcomeSummary.outcome === "draw"
                ? "棋逢对手 · 罢兵言和"
                : "力竭败退 · 江湖奇遇"}
            </h3>
            <div
              className="ir-aged-card"
              style={{ padding: "14px 18px", maxWidth: 620, fontSize: 15, lineHeight: 1.75 }}
            >
              {outcomeSummary.summary}
            </div>
            {outcomeSummary.learnedCardId && (
              <div className="ir-badge" style={{ fontSize: 13, color: "#2E5B88", padding: "4px 10px" }}>
                领悟新招式：{state.martialCards[outcomeSummary.learnedCardId]?.name ?? outcomeSummary.learnedCardId}
              </div>
            )}
            {outcomeSummary.lootedItems.length > 0 && (
              <div className="ir-badge" style={{ fontSize: 13, color: "#8F221D", padding: "4px 10px" }}>
                缴获宝物：
                {outcomeSummary.lootedItems.map((id) => state.items[id]?.name ?? id).join("、")}
                {outcomeSummary.silverLooted > 0 ? ` · 银 ${outcomeSummary.silverLooted} 两` : ""}
              </div>
            )}
            {outcomeSummary.defeatAdventure && (
              <div
                className="ir-aged-card"
                style={{ padding: "10px 14px", maxWidth: 620, fontSize: 13, borderColor: "#B8312A" }}
                data-testid="defeat-adventure-box"
              >
                <strong>败战遭际：</strong>
                {outcomeSummary.defeatAdventure.message}
                {outcomeSummary.defeatAdventure.cardUnlocked && (
                  <span style={{ marginLeft: 8, color: "#2E5B88" }}>
                    【新悟：{state.martialCards[outcomeSummary.defeatAdventure.cardUnlocked]?.name ?? outcomeSummary.defeatAdventure.cardUnlocked}】
                  </span>
                )}
              </div>
            )}
            <SealStampButton
              label="收剑归来"
              onClick={onDismissSummary}
              testId="duel-dismiss-summary-btn"
            />
          </div>
        ) : duel ? (
          <div
            style={{
              flex: 1,
              minHeight: 0,
              display: "grid",
              gridTemplateColumns: "270px 1fr 270px",
              gap: 10,
              padding: 10,
              overflow: "hidden",
            }}
          >
            {/* Left Column: Player & Allies Status + Inner Arts */}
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
              <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                {playerChar && <PortraitCanvas character={playerChar} width={64} height={76} />}
                <div style={{ flex: 1, fontSize: 12, lineHeight: 1.55 }}>
                  <div style={{ fontWeight: 700, fontSize: 15 }}>{playerUnit?.name ?? playerChar?.name}</div>
                  {playerUnit && (
                    <>
                      <div>
                        气血：<strong>{playerUnit.hp}</strong>/{playerUnit.maxHp}
                        {playerUnit.guard > 0 ? ` · 护盾 ${playerUnit.guard}` : ""}
                      </div>
                      <div>
                        真气：<strong>{playerUnit.qi}</strong>/{playerUnit.maxQi}（+{playerUnit.qiRegen}/回合）
                      </div>
                      <div>
                        行动点：<strong style={{ color: "#B8312A" }}>{playerUnit.ap}</strong>/{playerUnit.maxAp} AP
                      </div>
                    </>
                  )}
                </div>
              </div>

              {/* Inner Arts Badges */}
              {activeUnit && (
                <div style={{ borderTop: "1px solid rgba(43,37,31,0.2)", paddingTop: 8 }}>
                  <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 4 }}>
                    运转心法 · {activeUnit.name}
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                    {activeUnit.innerArts.length > 0 ? (
                      activeUnit.innerArts.map((iaId) => {
                        const def = state.innerArts[iaId];
                        return (
                          <span
                            key={iaId}
                            className="ir-badge"
                            title={def?.description ?? ""}
                            style={{ borderColor: "#2E5B88", color: "#2E5B88" }}
                          >
                            {def?.name ?? iaId}
                            {def?.passive ? `（${PASSIVE_LABEL_CN[def.passive] ?? def.passive}）` : ""}
                          </span>
                        );
                      })
                    ) : (
                      <span style={{ fontSize: 12, color: "#5B5146" }}>寻常吐纳心法（每回合回气 +1）</span>
                    )}
                  </div>
                </div>
              )}

              {/* Allied Units Selector (for NvM / VIP escort) */}
              {playerAllies.length > 1 && (
                <div style={{ borderTop: "1px solid rgba(43,37,31,0.2)", paddingTop: 8 }}>
                  <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 4 }}>己方出战人物</div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    {playerAllies.map((u) => (
                      <button
                        key={u.id}
                        type="button"
                        className={`ir-ink-btn ${activeUnit?.id === u.id ? "active" : ""}`}
                        style={{ justifyContent: "space-between", fontSize: 12, padding: "4px 8px" }}
                        onClick={() => {
                          playCue("wood_clack");
                          setSelectedUnitId(u.id);
                        }}
                        data-testid={`duel-select-ally-${u.id}`}
                      >
                        <span>
                          {u.name}
                          {u.isVip ? "【要客】" : ""}
                        </span>
                        <span>
                          血{u.hp} · {u.ap}AP
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {vipUnit && (
                <div
                  className="ir-woodblock-panel"
                  style={{ padding: 8, fontSize: 12, borderColor: "#C49A3E" }}
                >
                  <strong>护卫要客：</strong>
                  {vipUnit.name}（血 {vipUnit.hp}/{vipUnit.maxHp} · 位置 ({vipUnit.x},{vipUnit.y})）
                </div>
              )}

              {/* Enemy Roster */}
              <div style={{ borderTop: "1px solid rgba(43,37,31,0.2)", paddingTop: 8 }}>
                <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>敌方阵营</div>
                {primaryEnemyChar && (
                  <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 6 }}>
                    <PortraitCanvas character={primaryEnemyChar} width={48} height={58} />
                    <div style={{ fontSize: 12 }}>
                      <div style={{ fontWeight: 700 }}>{primaryEnemyChar.name}</div>
                      <div style={{ color: "#5B5146" }}>
                        武力 {primaryEnemyChar.stats.martial} · 武艺 {primaryEnemyChar.arts.combat}阶
                      </div>
                    </div>
                  </div>
                )}
                <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                  {enemies.map((e) => (
                    <div
                      key={e.id}
                      style={{
                        padding: "5px 7px",
                        backgroundColor: e.alive ? "#F3ECE0" : "#DDD0B8",
                        border: "1px solid rgba(43,37,31,0.35)",
                        fontSize: 12,
                        opacity: e.alive ? 1 : 0.65,
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700 }}>
                        <span>
                          {e.name}
                          {e.isTarget ? "【目标】" : ""}
                        </span>
                        <span>{e.alive ? `血 ${e.hp}/${e.maxHp}` : e.koReason === "cliff_fall" ? "坠崖" : "败倒"}</span>
                      </div>
                      {e.alive && (
                        <div style={{ color: "#5B5146", fontSize: 11 }}>
                          真气 {e.qi}/{e.maxQi}
                          {e.guard > 0 ? ` · 盾 ${e.guard}` : ""}
                          {e.stunnedTurns > 0 ? " · 晕眩" : ""}
                          {e.bleedTurns > 0 ? " · 流血" : ""}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </aside>

            {/* Center Column: Stance Bar + 7x5 Canvas + Action Controls + Hand */}
            <main
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 8,
                minHeight: 0,
                overflow: "hidden",
              }}
            >
              {/* Stance Commitment or Clash Banner */}
              {needsStanceCommit ? (
                <div
                  className="ir-woodblock-panel"
                  style={{
                    padding: "8px 12px",
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                    backgroundColor: "#EFE5D2",
                  }}
                  data-testid="duel-stance-panel"
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <strong style={{ fontSize: 13, color: "#8F221D" }}>
                      【三势同亮 · 择定架势】第 {duel.turn} 回合先亮招式再行动：
                    </strong>
                    <span style={{ fontSize: 11, color: "#5B5146" }}>
                      破军 &gt; 灵蛇 &gt; 玄武 &gt; 破军
                    </span>
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8 }}>
                    {STANCE_OPTIONS.map((opt) => (
                      <button
                        key={opt.stance}
                        type="button"
                        className="ir-ink-btn"
                        style={{
                          flexDirection: "column",
                          alignItems: "flex-start",
                          padding: "6px 10px",
                          borderColor: opt.color,
                          textAlign: "left",
                          whiteSpace: "normal",
                        }}
                        onClick={() => handleCommitStance(opt.stance)}
                        data-testid={`duel-stance-${opt.stance}`}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", width: "100%" }}>
                          <strong style={{ color: opt.color, fontSize: 14 }}>
                            [{opt.stance === "pojun" ? "Q" : opt.stance === "lingshe" ? "W" : "E"}] {opt.name}势
                          </strong>
                          <span style={{ fontSize: 10, color: "#5B5146" }}>{opt.counters}</span>
                        </div>
                        <span style={{ fontSize: 11, color: "#4E463D", marginTop: 2 }}>{opt.desc}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                duel.lastStanceResolution && (
                  <div
                    className="ir-aged-card"
                    style={{
                      padding: "6px 12px",
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      fontSize: 12,
                    }}
                    data-testid="duel-stance-resolution"
                  >
                    <span>
                      己方【{STANCE_LABEL_CN[duel.lastStanceResolution.playerStance]}】 vs 敌方【
                      {STANCE_LABEL_CN[duel.lastStanceResolution.aiStance]}】 —{" "}
                      <strong
                        style={{
                          color:
                            duel.lastStanceResolution.winner === "player"
                              ? "#4B6D5B"
                              : duel.lastStanceResolution.winner === "enemy"
                              ? "#B8312A"
                              : "#4E463D",
                        }}
                      >
                        {duel.lastStanceResolution.winner === "player"
                          ? "己方克制得势（伤害×1.35）"
                          : duel.lastStanceResolution.winner === "enemy"
                          ? "敌方反制占优"
                          : "势均力敌"}
                      </strong>
                    </span>
                    <span style={{ color: "#5B5146" }}>{actionHint ?? ""}</span>
                  </div>
                )
              )}

              {/* 7x5 Tactical Canvas Stage */}
              <div
                style={{
                  position: "relative",
                  flex: "1 1 auto",
                  minHeight: 220,
                  border: "1.5px solid #2B251F",
                  backgroundColor: "#F3ECE0",
                }}
              >
                <canvas
                  ref={canvasRef}
                  style={{ width: "100%", height: "100%", display: "block", cursor: "pointer" }}
                  onPointerMove={handleCanvasPointerMove}
                  onPointerDown={handleCanvasClick}
                  data-testid="duel-tactical-canvas"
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

                {duelForecast && (
                  <div className="ir-tactical-forecast" data-testid="duel-damage-forecast">
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <strong style={{ color: "#f2cf84" }}>【{duelForecast.cardName}】</strong>
                      <span>→ {duelForecast.targetName}</span>
                    </div>
                    <div style={{ marginTop: 2 }}>
                      预计伤害：
                      <strong style={{ color: "#ff8c78", fontSize: 13.5 }}>
                        {duelForecast.estDmg}
                      </strong>
                      {duelForecast.hpAfterGuard !== duelForecast.estDmg && (
                        <span>（破盾实伤 {duelForecast.hpAfterGuard}）</span>
                      )}
                      {duelForecast.cliffInstantKo ? (
                        <span style={{ marginLeft: 6, color: "#ffdf78", fontWeight: 800 }}>
                          ★ 绝壁坠落必杀！
                        </span>
                      ) : duelForecast.isLethal ? (
                        <span style={{ marginLeft: 6, color: "#ffdf78", fontWeight: 800 }}>
                          ★ 可一击制胜！
                        </span>
                      ) : (
                        <span style={{ marginLeft: 6, color: "rgba(235,222,198,0.8)" }}>
                          余血 {Math.max(0, duelForecast.targetHp - duelForecast.hpAfterGuard)}
                        </span>
                      )}
                    </div>
                    {duelForecast.notes.length > 0 && (
                      <div style={{ fontSize: 11, color: "#9fd6b0", marginTop: 2 }}>
                        {duelForecast.notes.join(" · ")}
                      </div>
                    )}
                  </div>
                )}

                {/* Post-Duel Victory Fate Overlay */}
                {duel.outcome === "win" && (
                  <div
                    className="ir-woodblock-panel"
                    style={{
                      position: "absolute",
                      inset: "auto 16px 16px 16px",
                      padding: "14px 16px",
                      backgroundColor: "rgba(243, 236, 224, 0.96)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 10,
                      zIndex: 10,
                    }}
                    data-testid="duel-fate-overlay"
                  >
                    <div style={{ fontWeight: 700, fontSize: 16, color: "#8F221D" }}>
                      胜负已分 · 战后处置抉择
                    </div>
                    <div style={{ fontSize: 13, color: "#4E463D" }}>
                      敌手既败，如何处置全在一念之间（将写入江湖恩怨图谱）：
                    </div>
                    <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                      <SealStampButton
                        label="点到为止（积恩义 · 几率悟招）"
                        onClick={() => handleFateChoice("spare")}
                        testId="duel-fate-spare"
                      />
                      <SealStampButton
                        label="废功断刃（立威慑 · 结下深仇）"
                        onClick={() => handleFateChoice("cripple")}
                        testId="duel-fate-cripple"
                      />
                      <SealStampButton
                        label="斩首夺宝（夺奇珍 · 亲故寻仇）"
                        onClick={() => handleFateChoice("execute")}
                        testId="duel-fate-execute"
                      />
                    </div>
                  </div>
                )}

                {/* Post-Duel Loss / Draw Overlay */}
                {(duel.outcome === "lose" || duel.outcome === "draw") && (
                  <div
                    className="ir-woodblock-panel"
                    style={{
                      position: "absolute",
                      inset: "auto 16px 16px 16px",
                      padding: "14px 16px",
                      backgroundColor: "rgba(243, 236, 224, 0.96)",
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 12,
                      zIndex: 10,
                    }}
                    data-testid="duel-loss-overlay"
                  >
                    <div>
                      <strong style={{ fontSize: 15, color: "#8F221D" }}>
                        {duel.outcome === "draw" ? "两败俱伤 · 暂且罢战" : "力战不敌 · 命途波折"}
                      </strong>
                      <div style={{ fontSize: 13, color: "#4E463D", marginTop: 3 }}>
                        {duel.outcome === "draw"
                          ? "双方各自收兵调息。"
                          : "胜败乃兵家常事，且看此番败阵后的江湖遭际。"}
                      </div>
                    </div>
                    <SealStampButton
                      label="了结战局"
                      onClick={handleConcludeLossOrDraw}
                      testId="duel-conclude-loss-btn"
                    />
                  </div>
                )}
              </div>

              {/* Cell Inspection & Mode Toolbar */}
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 6,
                  padding: "4px 6px",
                  backgroundColor: "#EAE0CE",
                  border: "1px solid rgba(43,37,31,0.35)",
                }}
              >
                <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className={`ir-ink-btn ${interactionMode === "move" ? "active" : ""}`}
                    disabled={needsStanceCommit || duel.outcome !== "ongoing"}
                    onClick={() => {
                      playCue("wood_clack");
                      setInteractionMode("move");
                      setSelectedCardIdx(null);
                    }}
                    data-testid="duel-mode-move"
                  >
                    移步 (1AP)
                  </button>
                  <button
                    type="button"
                    className={`ir-ink-btn ${interactionMode === "flip" ? "active" : ""}`}
                    disabled={needsStanceCommit || duel.outcome !== "ongoing"}
                    onClick={() => {
                      playCue("wood_clack");
                      setInteractionMode("flip");
                      setSelectedCardIdx(null);
                    }}
                    data-testid="duel-mode-flip"
                  >
                    掀桌作掩体 (1AP)
                  </button>
                  <button
                    type="button"
                    className={`ir-ink-btn ${interactionMode === "strike" ? "active" : ""}`}
                    disabled={needsStanceCommit || duel.outcome !== "ongoing"}
                    onClick={() => {
                      playCue("wood_clack");
                      setInteractionMode("strike");
                      setSelectedCardIdx(null);
                    }}
                    data-testid="duel-mode-strike"
                  >
                    震塌柱/翻火盆 (1AP)
                  </button>
                </div>

                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <span style={{ fontSize: 11, color: "#4E463D" }} data-testid="duel-cell-inspect">
                    {inspectedInfo ? inspectedInfo.summary : "悬停棋盘格位可察看地形与机关"}
                  </span>
                  <SealStampButton
                    label="收势结束回合"
                    disabled={needsStanceCommit || duel.outcome !== "ongoing"}
                    onClick={handleEndTurn}
                    testId="duel-end-turn-btn"
                  />
                </div>
              </div>

              {/* 6-8 Card Martial Hand */}
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 5,
                  backgroundColor: "#EAE0CE",
                  border: "1px solid rgba(43,37,31,0.4)",
                  padding: "6px 8px",
                  flexShrink: 0,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "#4E463D" }}>
                  <span>
                    手牌招式 ({activeUnit?.hand.length ?? 0} 张) — 择牌后点选棋盘目标格出招
                  </span>
                  <span>
                    牌堆余 {activeUnit?.drawPile.length ?? 0} · 弃牌堆 {activeUnit?.discardPile.length ?? 0} · 洗牌{" "}
                    {duel.deckReshuffles}次
                  </span>
                </div>
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))",
                    gap: 6,
                    maxHeight: 172,
                    overflowY: "auto",
                    paddingRight: 2,
                  }}
                  data-testid="duel-card-hand"
                >
                  {(activeUnit?.hand ?? []).map((cardId, idx) => {
                    const def = state.martialCards[cardId];
                    if (!def || !activeUnit) return null;
                    const affordable =
                      !needsStanceCommit &&
                      duel.outcome === "ongoing" &&
                      activeUnit.ap >= def.apCost &&
                      activeUnit.qi >= def.qiCost &&
                      activeUnit.stunnedTurns === 0;
                    const isSelected = interactionMode === "card" && selectedCardIdx === idx;
                    const stanceAccent =
                      def.stance === "pojun"
                        ? "#b8312a"
                        : def.stance === "lingshe"
                        ? "#2e5b88"
                        : "#4b7a62";
                    return (
                      <div
                        key={`${cardId}_${idx}`}
                        className={`ir-martial-card ${isSelected ? "selected" : ""} ${!affordable ? "disabled" : ""}`}
                        style={{
                          padding: "6px 8px",
                          backgroundColor: isSelected ? "#fbf1df" : "#f5ede0",
                          borderTop: `3.5px solid ${stanceAccent}`,
                          borderRight: isSelected ? `2px solid ${stanceAccent}` : "1px solid rgba(92, 72, 48, 0.45)",
                          borderBottom: isSelected ? `2px solid ${stanceAccent}` : "1px solid rgba(92, 72, 48, 0.45)",
                          borderLeft: isSelected ? `2px solid ${stanceAccent}` : "1px solid rgba(92, 72, 48, 0.45)",
                          opacity: affordable ? 1 : 0.52,
                          display: "flex",
                          flexDirection: "column",
                          justifyContent: "space-between",
                          gap: 2,
                        }}
                      >
                        <div>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                            <strong style={{ fontSize: 12.5, color: "#1d1813" }}>
                              <span style={{ color: "#8F221D", marginRight: 3 }}>[{idx + 1}]</span>
                              {def.name}
                            </strong>
                            {def.stance && (
                              <span
                                style={{
                                  fontSize: 10,
                                  fontWeight: 700,
                                  color: stanceAccent,
                                  padding: "0 4px",
                                  borderRadius: 2,
                                  backgroundColor: "rgba(0,0,0,0.05)",
                                }}
                              >
                                {STANCE_LABEL_CN[def.stance]}
                              </span>
                            )}
                          </div>
                          <div style={{ fontSize: 10.5, color: "#4E463D", marginTop: 2, fontWeight: 600 }}>
                            {def.apCost}AP · {def.qiCost}气 · 程{def.range} · 伤{def.damage}
                            {def.knockback ? ` · 退${def.knockback}` : ""}
                          </div>
                          <div style={{ fontSize: 10, color: "#5B5146", marginTop: 2, lineHeight: 1.3 }}>
                            {def.description}
                          </div>
                        </div>
                        <div style={{ display: "flex", gap: 4, marginTop: 5 }}>
                          <button
                            type="button"
                            className={`ir-plaque-btn ${isSelected ? "active" : ""}`}
                            style={{ flex: 1, padding: "4px 6px", fontSize: 11 }}
                            disabled={!affordable}
                            onClick={() => {
                              if (def.range === 0) {
                                handleSelfPlayCard(idx, cardId);
                                return;
                              }
                              // Second click on an already-selected card quick-casts on nearest enemy in range!
                              if (isSelected) {
                                const inRangeEnemy = enemies
                                  .filter((e) => e.alive && manhattan(activeUnit.x, activeUnit.y, e.x, e.y) <= def.range)
                                  .sort((a, b) => manhattan(activeUnit.x, activeUnit.y, a.x, a.y) - manhattan(activeUnit.x, activeUnit.y, b.x, b.y))[0];
                                if (inRangeEnemy) {
                                  onMutateState((draft) => {
                                    const res = playDuelCard(draft, activeUnit.id, cardId, inRangeEnemy.x, inRangeEnemy.y);
                                    if (res.ok) {
                                      playCue("blade_clash");
                                      spawnInkSplash(splashesRef.current, inRangeEnemy.x, inRangeEnemy.y, "slash");
                                      const dmg = res.damageDealt ?? 0;
                                      triggerCombatStrike(juiceRef.current, {
                                        attackerId: activeUnit.id,
                                        targetId: inRangeEnemy.id,
                                        fromX: activeUnit.x,
                                        fromY: activeUnit.y,
                                        toX: inRangeEnemy.x,
                                        toY: inRangeEnemy.y,
                                        beamColor: stanceAccent,
                                        shakePx: dmg >= 22 ? 8 : 5,
                                        floatingText: dmg > 0 ? `-${dmg}` : def.name,
                                        floatingColor: "#ff8470",
                                        floatingScale: 1.15,
                                      });
                                      setInteractionMode("move");
                                      setSelectedCardIdx(null);
                                    } else {
                                      playCue("alert");
                                    }
                                    setActionHint(res.message);
                                    return {};
                                  });
                                  return;
                                }
                              }
                              playCue("wood_clack");
                              setInteractionMode("card");
                              setSelectedCardIdx(idx);
                              setActionHint(`已择【${def.name}】（射程 ${def.range} 格），点击棋盘红框目标或再点一次直接出招。`);
                            }}
                            data-testid={`duel-card-${idx}`}
                          >
                            {def.range === 0 ? "运功施展" : isSelected ? "再点直击" : "出招"}
                          </button>
                          <button
                            type="button"
                            className="ir-ink-btn"
                            style={{ padding: "2px 5px", fontSize: 10 }}
                            title="弃置此牌"
                            disabled={duel.outcome !== "ongoing"}
                            onClick={() => {
                              onMutateState((draft) => {
                                const res = discardDuelCard(draft, activeUnit.id, cardId);
                                playCue("wood_clack");
                                setActionHint(res.message);
                                return {};
                              });
                            }}
                          >
                            弃
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </main>

            {/* Right Column: Classical-Chinese Combat Log */}
            <aside
              className="ir-aged-card"
              style={{
                padding: 10,
                display: "flex",
                flexDirection: "column",
                gap: 6,
                overflowY: "auto",
              }}
              data-testid="duel-combat-log"
            >
              <strong style={{ fontSize: 14, borderBottom: "1px solid rgba(43,37,31,0.25)", paddingBottom: 4 }}>
                交锋战报
              </strong>
              <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12, lineHeight: 1.55 }}>
                {duel.logs
                  .slice()
                  .reverse()
                  .map((line, i) => (
                    <div
                      key={i}
                      style={{
                        padding: "5px 7px",
                        backgroundColor: i === 0 ? "#F7EFE1" : "#F3ECE0",
                        borderLeft: i === 0 ? "3px solid #B8312A" : "2px solid #84796B",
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
