import React, { useEffect, useMemo, useRef, useState } from "react";
import { playCue } from "../../audio/pentatonicSynth";
import { useTranslation } from "../../i18n";
import { getSceneArtUrl } from "../../ink/artAssets";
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
  type DuelMode,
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

const STANCE_CONFIGS: ReadonlyArray<{
  stance: DuelStance;
  hotkey: "Q" | "W" | "E";
  color: string;
}> = [
  { stance: "pojun", hotkey: "Q", color: "#B8312A" },
  { stance: "lingshe", hotkey: "W", color: "#2E5B88" },
  { stance: "xuanwu", hotkey: "E", color: "#4B6D5B" },
];

const DUEL_MODES: ReadonlySet<DuelMode> = new Set([
  "duel",
  "brawl",
  "escort_vip",
  "night_raid",
]);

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
  const { t } = useTranslation(["combat", "common", "city"]);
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
  const [showGuide, setShowGuide] = useState<boolean>(false);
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

  const duelRenderRef = useRef({
    state,
    duel,
    hoveredCell,
    selectedCell,
    validMoveCells,
    validTargetCells,
    activeUnitId: activeUnit?.id ?? null,
  });
  duelRenderRef.current = {
    state,
    duel,
    hoveredCell,
    selectedCell,
    validMoveCells,
    validTargetCells,
    activeUnitId: activeUnit?.id ?? null,
  };

  // Canvas animation loop (stable single RAF — never restarts on cell hover)
  const duelActive = Boolean(duel);
  useEffect(() => {
    if (!duelActive) return;
    let rafId = 0;
    let lastTs = performance.now();

    const draw = (ts: number) => {
      const snap = duelRenderRef.current;
      const canvas = canvasRef.current;
      if (canvas && snap.duel) {
        const rect = canvas.getBoundingClientRect();
        const w = Math.max(320, Math.floor(rect.width));
        const h = Math.max(220, Math.floor(rect.height));
        const dpr = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;
        const targetW = Math.floor(w * dpr);
        const targetH = Math.floor(h * dpr);
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW;
          canvas.height = targetH;
        }
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          const dtSec = Math.min(0.1, (ts - lastTs) / 1000);
          lastTs = ts;
          renderDuelBoard(ctx, snap.state, snap.duel, w, h, {
            hoveredCell: snap.hoveredCell,
            selectedCell: snap.selectedCell,
            validMoveCells: snap.validMoveCells,
            validTargetCells: snap.validTargetCells,
            activeUnitId: snap.activeUnitId,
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
  }, [duelActive]);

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
      notes.push(t("duelView.forecast.stanceCounter", { mult }));
    }
    if (
      (activeUnit.passives.includes("berserk_low_hp") ||
        activeUnit.passives.includes("crippled_surge")) &&
      activeUnit.hp < activeUnit.maxHp * 0.55
    ) {
      estDmg = Math.round(estDmg * 1.25);
      notes.push(t("duelView.forecast.lowHpSurge"));
    }

    const hpAfterGuard = Math.max(0, estDmg - target.guard);
    if (target.guard > 0) {
      notes.push(t("duelView.forecast.guardAbsorb", { absorbed: Math.min(target.guard, estDmg) }));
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
  }, [duel, activeUnit, needsStanceCommit, interactionMode, selectedCardDef, hoveredCell, t]);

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

  const rawMode = duel?.mode ?? outcomeSummary?.mode ?? "duel";
  const resolvedMode: DuelMode = DUEL_MODES.has(rawMode) ? rawMode : "duel";
  const isSparring = Boolean(duel?.isSparring || outcomeSummary?.isSparring);
  const modeKey = isSparring && resolvedMode === "duel" ? "spar" : resolvedMode;
  const modeInfo = {
    title: t(`duelView.modes.${modeKey}.title`),
    badge: t(`duelView.modes.${modeKey}.badge`),
    goal: t(`duelView.modes.${modeKey}.goal`),
  };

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
            spawnFloatingText(
              juiceRef.current,
              playerUnit.x,
              playerUnit.y,
              t("duelView.floating.stanceWin"),
              "#f6d88e",
              1.12
            );
            showClashBanner(
              t("duelView.banner.stanceWin", {
                playerStance: t(`shared.stance.${res.playerStance}`),
                aiStance: t(`shared.stance.${res.aiStance}`),
              }),
              "gold"
            );
          } else if (res.winner === "enemy") {
            triggerBoardShake(juiceRef.current, 5);
            spawnFloatingText(
              juiceRef.current,
              playerUnit.x,
              playerUnit.y,
              t("duelView.floating.stanceLose"),
              "#ff8d7a",
              1.05
            );
            showClashBanner(
              t("duelView.banner.stanceLose", {
                aiStance: t(`shared.stance.${res.aiStance}`),
              }),
              "crimson"
            );
          } else {
            spawnFloatingText(
              juiceRef.current,
              playerUnit.x,
              playerUnit.y,
              t("duelView.floating.stanceTie"),
              "#e8ddc6",
              0.95
            );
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
      setActionHint(t("duelView.hints.commitStanceFirst"));
      return;
    }

    // If clicking another alive allied unit in move mode when not adjacent-moving, switch active unit
    const clickedAlly = duel.units.find(
      (u) => u.alive && u.team === "player" && u.x === cell.x && u.y === cell.y
    );
    if (clickedAlly && interactionMode === "move" && clickedAlly.id !== activeUnit.id) {
      playCue("wood_clack");
      setSelectedUnitId(clickedAlly.id);
      setActionHint(t("duelView.hints.switchedUnit", { name: clickedAlly.name }));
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
        setActionHint(t("duelView.hints.noTableHere"));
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
        setActionHint(t("duelView.hints.noPropHere"));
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
              ? t("duelView.floating.instantKo")
              : dmg > 0
              ? `-${dmg}`
              : selectedCardDef.effect?.includes("guard")
              ? t("duelView.floating.qiGuard")
              : selectedCardDef.effect?.includes("heal")
              ? t("duelView.floating.heal")
              : selectedCardDef.name,
            floatingColor: res.triggeredInstantKo
              ? "#ffdf78"
              : dmg > 0
              ? "#ff8470"
              : "#82e8ae",
            floatingScale: res.triggeredInstantKo ? 1.35 : dmg >= 24 ? 1.22 : 1.05,
          });
          if (res.triggeredInstantKo) {
            showClashBanner(t("duelView.banner.cliffKo", { card: selectedCardDef.name }), "crimson");
          } else if (res.collapsedPillar) {
            showClashBanner(t("duelView.banner.pillarCollapse"), "crimson");
          } else if (dmg >= 26) {
            showClashBanner(
              t("duelView.banner.heavyHit", { card: selectedCardDef.name, damage: dmg }),
              "gold"
            );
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
          ? t("duelView.floating.heal")
          : def?.effect?.includes("guard")
          ? t("duelView.floating.qiGuard")
          : def?.name ?? t("duelView.floating.channel");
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
        setActionHint(t("duelView.hints.insufficientResources", { card: def.name }));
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
                floatingText: res.triggeredInstantKo
                  ? t("duelView.floating.instantKo")
                  : dmg > 0
                  ? `-${dmg}`
                  : def.name,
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
      setActionHint(
        t("duelView.hints.cardSelectedHotkey", {
          card: def.name,
          range: def.range,
          hotkey: idx + 1,
        })
      );
    },
  };

  const alertPct =
    duel && duel.mode === "night_raid"
      ? Math.min(100, Math.round((duel.alertLevel / Math.max(1, duel.alertThreshold)) * 100))
      : 0;
  const isSummaryOnly = !duel && Boolean(outcomeSummary);
  const summaryPlayerChar = state.characters[state.playerCharId];
  const summaryEnemyChar = outcomeSummary?.enemyCharIds[0]
    ? state.characters[outcomeSummary.enemyCharIds[0]]
    : undefined;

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
        style={
          isSummaryOnly
            ? {
                position: "relative",
                width: "min(840px, 95vw)",
                maxHeight: "92vh",
                display: "flex",
                flexDirection: "column",
                overflow: "hidden",
              }
            : {
                position: "relative",
                width: "min(1180px, 98vw)",
                height: "min(92vh, 840px)",
                display: "flex",
                flexDirection: "column",
                overflow: "hidden",
              }
        }
      >
        {/* Top Header */}
        <div className="ir-modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <span
              className="ir-badge"
              style={{ borderColor: "#e67363", color: "#ffb2a6", fontWeight: 700 }}
            >
              {t("duelView.header.gridBadge", { badge: modeInfo.badge })}
            </span>
            <h2 className="ir-modal-title">{modeInfo.title}</h2>
            {duel && (
              <span className="ir-badge" data-testid="duel-turn-badge">
                {t("duelView.header.turnBadge", { turn: duel.turn })}
              </span>
            )}
            {duel?.mode === "night_raid" && (
              <div
                style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}
                data-testid="night-raid-alert-gauge"
              >
                <span style={{ fontWeight: 700, color: alertPct >= 75 ? "#ff9282" : "#f2cf84" }}>
                  {t("duelView.header.alertGauge", {
                    level: duel.alertLevel,
                    threshold: duel.alertThreshold,
                  })}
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
                    {t("duelView.header.reinforcements", { count: duel.reinforcementsSpawned })}
                  </span>
                )}
              </div>
            )}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <div style={{ fontSize: 12, color: "rgba(235, 222, 198, 0.82)" }}>{modeInfo.goal}</div>
            {duel && (
              <button
                type="button"
                className={`ir-tactical-help-btn ${showGuide ? "active" : ""}`}
                onClick={() => {
                  playCue("wood_clack");
                  setShowGuide((prev) => !prev);
                }}
                data-testid="duel-help-btn"
              >
                {t("duelView.guide.helpBtn")}
              </button>
            )}
          </div>
        </div>

        {/* Post-Completion Summary Screen */}
        {!duel && outcomeSummary ? (
          <div
            className="ir-modal-body ir-outcome-scroll-body"
            data-testid="duel-outcome-summary"
          >
            {/* Painted Duel Arena Hero Banner */}
            <div className="ir-outcome-hero-banner">
              <img
                src={getSceneArtUrl("duel_arena")}
                alt=""
                aria-hidden="true"
                className="ir-outcome-hero-bg"
              />
              <div
                className={`ir-outcome-side ${
                  outcomeSummary.outcome === "lose" ? "defeated" : ""
                }`}
              >
                {summaryPlayerChar && (
                  <PortraitCanvas character={summaryPlayerChar} width={78} height={94} />
                )}
                <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                  <span className="ir-outcome-side-role">
                    {summaryPlayerChar
                      ? t(`common:tracks.${summaryPlayerChar.track}`)
                      : modeInfo.badge}
                  </span>
                  <span className="ir-outcome-side-name">
                    {summaryPlayerChar?.name ?? ""}
                  </span>
                  {summaryPlayerChar?.orgId && state.organizations[summaryPlayerChar.orgId] && (
                    <span className="ir-outcome-side-org">
                      {state.organizations[summaryPlayerChar.orgId]?.name}
                    </span>
                  )}
                </div>
              </div>

              <div className="ir-outcome-center">
                <div
                  className={`ir-outcome-chop ${
                    outcomeSummary.outcome === "win"
                      ? "victory"
                      : outcomeSummary.outcome === "draw"
                      ? "draw"
                      : "defeat"
                  }`}
                  aria-hidden="true"
                >
                  {outcomeSummary.outcome === "win"
                    ? t("duelView.summary.sealWin")
                    : outcomeSummary.outcome === "draw"
                    ? t("duelView.summary.sealDraw")
                    : t("duelView.summary.sealLose")}
                </div>
                <h3
                  className={`ir-outcome-title ${
                    outcomeSummary.outcome === "win"
                      ? "victory"
                      : outcomeSummary.outcome === "lose"
                      ? "defeat"
                      : ""
                  }`}
                >
                  {outcomeSummary.outcome === "win"
                    ? outcomeSummary.isSparring
                      ? t("duelView.summary.titleSparWin")
                      : t("duelView.summary.titleWin")
                    : outcomeSummary.outcome === "draw"
                    ? t("duelView.summary.titleDraw")
                    : outcomeSummary.isSparring
                    ? t("duelView.summary.titleSparLose")
                    : t("duelView.summary.titleLose")}
                </h3>
                <div className="ir-outcome-meta">
                  {t("city:shared.dateYMD", {
                    year: state.year,
                    month: state.month,
                    day: state.day,
                  })}{" "}
                  · {t("duelView.header.gridBadge", { badge: modeInfo.badge })}
                </div>
              </div>

              <div
                className={`ir-outcome-side ${
                  outcomeSummary.outcome === "win" ? "defeated" : ""
                }`}
              >
                {summaryEnemyChar && (
                  <PortraitCanvas character={summaryEnemyChar} width={78} height={94} />
                )}
                <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                  <span className="ir-outcome-side-role">
                    {t("duelView.summary.vsLabel")}
                  </span>
                  <span className="ir-outcome-side-name">
                    {summaryEnemyChar?.name ?? modeInfo.badge}
                  </span>
                  {summaryEnemyChar?.orgId && state.organizations[summaryEnemyChar.orgId] && (
                    <span className="ir-outcome-side-org">
                      {state.organizations[summaryEnemyChar.orgId]?.name}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Martial Chronicle, Spoils & Defeat Adventure Body */}
            <div className="ir-outcome-content">
              <div
                className={`ir-outcome-dispatch ${
                  outcomeSummary.outcome === "win" || outcomeSummary.isSparring ? "victory" : ""
                }`}
              >
                <div>
                  {outcomeSummary.defeatAdventure &&
                  outcomeSummary.summary === outcomeSummary.defeatAdventure.message
                    ? t("duelView.summary.defeatIntro")
                    : outcomeSummary.summary}
                </div>
              </div>

              <div className="ir-outcome-stat-grid">
                <div className="ir-outcome-stat-card">
                  <span className="ir-outcome-stat-label">
                    {t("duelView.summary.turnsLabel")}
                  </span>
                  <span className="ir-outcome-stat-val">
                    {t("duelView.summary.turnsValue", { turns: outcomeSummary.turnsElapsed })}
                  </span>
                </div>

                <div className="ir-outcome-stat-card">
                  <span className="ir-outcome-stat-label">
                    {t("duelView.summary.foesLabel")}
                  </span>
                  <span className="ir-outcome-stat-val">
                    {t("duelView.summary.foesValue", {
                      defeated: outcomeSummary.defeatedEnemyIds.length,
                      total: Math.max(1, outcomeSummary.enemyCharIds.length),
                    })}
                  </span>
                </div>

                {outcomeSummary.sparringXpGained && outcomeSummary.sparringXpGained > 0 && (
                  <div className="ir-outcome-stat-card jade">
                    <span className="ir-outcome-stat-label">
                      {t("duelView.summary.sparXpLabel")}
                    </span>
                    <span className="ir-outcome-stat-val" style={{ color: "#2D4C3E" }}>
                      {t("duelView.summary.sparXpValue", { xp: outcomeSummary.sparringXpGained })}
                    </span>
                  </div>
                )}

                {outcomeSummary.fate && !outcomeSummary.isSparring && (
                  <div className="ir-outcome-stat-card jade">
                    <span className="ir-outcome-stat-label">
                      {t("duelView.summary.fateLabel")}
                    </span>
                    <span className="ir-outcome-stat-val" style={{ color: "#2D4C3E" }}>
                      {t(`duelView.summary.fateNames.${outcomeSummary.fate}`)}
                    </span>
                  </div>
                )}

                {outcomeSummary.mode === "escort_vip" && outcomeSummary.vipSurvived && (
                  <div className="ir-outcome-stat-card jade">
                    <span className="ir-outcome-stat-label">{modeInfo.badge}</span>
                    <span className="ir-outcome-stat-val" style={{ color: "#2D4C3E" }}>
                      {t("duelView.summary.vipSurvived")}
                    </span>
                  </div>
                )}

                {outcomeSummary.learnedCardId && (
                  <div className="ir-outcome-stat-card jade">
                    <span className="ir-outcome-stat-val" style={{ color: "#2E5B88", fontSize: 13.5 }}>
                      {t("duelView.summary.learnedCard", {
                        card:
                          state.martialCards[outcomeSummary.learnedCardId]?.name ??
                          outcomeSummary.learnedCardId,
                      })}
                    </span>
                  </div>
                )}

                {outcomeSummary.lootedItems.length > 0 ? (
                  <div className="ir-outcome-stat-card highlight">
                    <span className="ir-outcome-stat-val" style={{ color: "#8F221D", fontSize: 13.5 }}>
                      {t("duelView.summary.lootedItems", {
                        items: outcomeSummary.lootedItems
                          .map((id) => state.items[id]?.name ?? id)
                          .join(t("shared.listSeparator")),
                      })}
                      {outcomeSummary.silverLooted > 0
                        ? t("duelView.summary.silverSuffix", { silver: outcomeSummary.silverLooted })
                        : ""}
                    </span>
                  </div>
                ) : outcomeSummary.silverLooted > 0 ? (
                  <div className="ir-outcome-stat-card highlight">
                    <span className="ir-outcome-stat-val" style={{ color: "#8F221D", fontSize: 13.5 }}>
                      {t("duelView.summary.silverOnly", { silver: outcomeSummary.silverLooted })}
                    </span>
                  </div>
                ) : null}
              </div>

              {outcomeSummary.defeatAdventure && (
                <div
                  className="ir-outcome-dispatch"
                  style={{
                    borderColor: "rgba(184, 49, 42, 0.55)",
                    background: "linear-gradient(180deg, #fdf4ed 0%, #f5e2d5 100%)",
                    fontSize: 13.5,
                  }}
                  data-testid="defeat-adventure-box"
                >
                  <strong>{t("duelView.summary.defeatAdventureLabel")}</strong>
                  {outcomeSummary.defeatAdventure.message}
                  {outcomeSummary.defeatAdventure.cardUnlocked && (
                    <span style={{ marginLeft: 8, color: "#2E5B88", fontWeight: 700 }}>
                      {t("duelView.summary.defeatUnlockedCard", {
                        card:
                          state.martialCards[outcomeSummary.defeatAdventure.cardUnlocked]?.name ??
                          outcomeSummary.defeatAdventure.cardUnlocked,
                      })}
                    </span>
                  )}
                </div>
              )}

              <div className="ir-outcome-footer">
                <SealStampButton
                  label={t("duelView.summary.dismissBtn")}
                  onClick={onDismissSummary}
                  testId="duel-dismiss-summary-btn"
                />
              </div>
            </div>
          </div>
        ) : duel ? (
          <div className="ir-duel-body-grid">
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
                        {t("duelView.sidebar.hpLabel")}
                        <strong>{playerUnit.hp}</strong>/{playerUnit.maxHp}
                        {playerUnit.guard > 0
                          ? t("duelView.sidebar.guardSuffix", { guard: playerUnit.guard })
                          : ""}
                      </div>
                      <div>
                        {t("duelView.sidebar.qiLabel")}
                        <strong>{playerUnit.qi}</strong>/{playerUnit.maxQi}
                        {t("duelView.sidebar.qiRegenSuffix", { regen: playerUnit.qiRegen })}
                      </div>
                      <div>
                        {t("duelView.sidebar.apLabel")}
                        <strong style={{ color: "#B8312A" }}>{playerUnit.ap}</strong>/{playerUnit.maxAp} AP
                      </div>
                    </>
                  )}
                </div>
              </div>

              {/* Inner Arts Badges */}
              {activeUnit && (
                <div style={{ borderTop: "1px solid rgba(43,37,31,0.2)", paddingTop: 8 }}>
                  <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 4 }}>
                    {t("duelView.sidebar.innerArtsTitle", { name: activeUnit.name })}
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                    {activeUnit.innerArts.length > 0 ? (
                      activeUnit.innerArts.map((iaId) => {
                        const def = state.innerArts[iaId];
                        const passiveText = def?.passive
                          ? t(`shared.passive.${def.passive}`, { defaultValue: def.passive })
                          : "";
                        return (
                          <span
                            key={iaId}
                            className="ir-badge"
                            title={def?.description ?? ""}
                            style={{ borderColor: "#2E5B88", color: "#2E5B88" }}
                          >
                            {def?.name ?? iaId}
                            {passiveText
                              ? t("duelView.sidebar.passiveWrap", { passive: passiveText })
                              : ""}
                          </span>
                        );
                      })
                    ) : (
                      <span style={{ fontSize: 12, color: "#5B5146" }}>
                        {t("duelView.sidebar.defaultInnerArt")}
                      </span>
                    )}
                  </div>
                </div>
              )}

              {/* Allied Units Selector (for NvM / VIP escort) */}
              {playerAllies.length > 1 && (
                <div style={{ borderTop: "1px solid rgba(43,37,31,0.2)", paddingTop: 8 }}>
                  <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 4 }}>
                    {t("duelView.sidebar.alliesTitle")}
                  </div>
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
                          {u.isVip ? t("duelView.sidebar.vipTag") : ""}
                        </span>
                        <span>
                          {t("duelView.sidebar.allyBrief", { hp: u.hp, ap: u.ap })}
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
                  <strong>{t("duelView.sidebar.vipCardLabel")}</strong>
                  {t("duelView.sidebar.vipCardDetail", {
                    name: vipUnit.name,
                    hp: vipUnit.hp,
                    maxHp: vipUnit.maxHp,
                    x: vipUnit.x,
                    y: vipUnit.y,
                  })}
                </div>
              )}

              {/* Enemy Roster */}
              <div style={{ borderTop: "1px solid rgba(43,37,31,0.2)", paddingTop: 8 }}>
                <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>
                  {t("duelView.sidebar.enemiesTitle")}
                </div>
                {primaryEnemyChar && (
                  <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 6 }}>
                    <PortraitCanvas character={primaryEnemyChar} width={48} height={58} />
                    <div style={{ fontSize: 12 }}>
                      <div style={{ fontWeight: 700 }}>{primaryEnemyChar.name}</div>
                      <div style={{ color: "#5B5146" }}>
                        {t("duelView.sidebar.enemyStats", {
                          martial: primaryEnemyChar.stats.martial,
                          combat: primaryEnemyChar.arts.combat,
                        })}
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
                          {e.isTarget ? t("duelView.sidebar.targetTag") : ""}
                        </span>
                        <span>
                          {e.alive
                            ? t("duelView.sidebar.enemyHp", { hp: e.hp, maxHp: e.maxHp })
                            : e.koReason === "cliff_fall"
                            ? t("duelView.sidebar.koCliff")
                            : t("duelView.sidebar.koDefeated")}
                        </span>
                      </div>
                      {e.alive && (
                        <div style={{ color: "#5B5146", fontSize: 11 }}>
                          {t("duelView.sidebar.enemyQi", { qi: e.qi, maxQi: e.maxQi })}
                          {e.guard > 0 ? t("duelView.sidebar.enemyGuard", { guard: e.guard }) : ""}
                          {e.stunnedTurns > 0 ? t("duelView.sidebar.enemyStunned") : ""}
                          {e.bleedTurns > 0 ? t("duelView.sidebar.enemyBleed") : ""}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </aside>

            {/* Center Column: Stance Bar + 7x5 Canvas + Action Controls + Hand */}
            <main
              className="ir-duel-center-col"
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
                      {t("duelView.stancePanel.prompt", { turn: duel.turn })}
                    </strong>
                    <span style={{ fontSize: 11, color: "#5B5146" }}>
                      {t("duelView.stancePanel.triangle")}
                    </span>
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8 }}>
                    {STANCE_CONFIGS.map((opt) => (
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
                            {t("duelView.stancePanel.buttonTitle", {
                              hotkey: opt.hotkey,
                              name: t(`shared.stance.${opt.stance}`),
                            })}
                          </strong>
                          <span style={{ fontSize: 10, color: "#5B5146" }}>
                            {t(`duelView.stances.${opt.stance}.counters`)}
                          </span>
                        </div>
                        <span style={{ fontSize: 11, color: "#4E463D", marginTop: 2 }}>
                          {t(`duelView.stances.${opt.stance}.desc`)}
                        </span>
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
                      {t("duelView.stancePanel.resolvedPrefix", {
                        playerStance: t(`shared.stance.${duel.lastStanceResolution.playerStance}`),
                        aiStance: t(`shared.stance.${duel.lastStanceResolution.aiStance}`),
                      })}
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
                          ? t("duelView.stancePanel.resolvedWin")
                          : duel.lastStanceResolution.winner === "enemy"
                          ? t("duelView.stancePanel.resolvedLose")
                          : t("duelView.stancePanel.resolvedTie")}
                      </strong>
                    </span>
                    <span style={{ color: "#5B5146" }}>{actionHint ?? ""}</span>
                  </div>
                )
              )}

              {/* Live 4-Step Tactical Flow Strip */}
              <div className="ir-tactical-stepper" data-testid="duel-tactical-stepper">
                <span className={`ir-tactical-step-pill ${needsStanceCommit ? "active" : ""}`}>
                  {t("duelView.guide.step1Short")}
                </span>
                <span className="ir-tactical-step-sep">→</span>
                <span
                  className={`ir-tactical-step-pill ${
                    !needsStanceCommit &&
                    (activeUnit?.ap ?? 0) > 0 &&
                    interactionMode !== "flip" &&
                    interactionMode !== "strike"
                      ? "active"
                      : ""
                  }`}
                >
                  {t("duelView.guide.step2Short")}
                </span>
                <span className="ir-tactical-step-sep">→</span>
                <span
                  className={`ir-tactical-step-pill ${
                    !needsStanceCommit &&
                    (interactionMode === "flip" || interactionMode === "strike")
                      ? "active"
                      : ""
                  }`}
                >
                  {t("duelView.guide.step3Short")}
                </span>
                <span className="ir-tactical-step-sep">→</span>
                <span
                  className={`ir-tactical-step-pill ${
                    !needsStanceCommit && (activeUnit?.ap ?? 0) <= 0 ? "active" : ""
                  }`}
                >
                  {t("duelView.guide.step4Short")}
                </span>
              </div>

              {/* 7x5 Tactical Canvas Stage */}
              <div
                className="ir-tactical-canvas-box"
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
                  className="ir-tactical-canvas"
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
                      <strong style={{ color: "#f2cf84" }}>
                        {t("duelView.forecast.cardTitle", { card: duelForecast.cardName })}
                      </strong>
                      <span>→ {duelForecast.targetName}</span>
                    </div>
                    <div style={{ marginTop: 2 }}>
                      {t("duelView.forecast.estDamageLabel")}
                      <strong style={{ color: "#ff8c78", fontSize: 13.5 }}>
                        {duelForecast.estDmg}
                      </strong>
                      {duelForecast.hpAfterGuard !== duelForecast.estDmg && (
                        <span>
                          {t("duelView.forecast.afterGuard", { actual: duelForecast.hpAfterGuard })}
                        </span>
                      )}
                      {duelForecast.cliffInstantKo ? (
                        <span style={{ marginLeft: 6, color: "#ffdf78", fontWeight: 800 }}>
                          {t("duelView.forecast.cliffInstantKo")}
                        </span>
                      ) : duelForecast.isLethal ? (
                        <span style={{ marginLeft: 6, color: "#ffdf78", fontWeight: 800 }}>
                          {t("duelView.forecast.lethal")}
                        </span>
                      ) : (
                        <span style={{ marginLeft: 6, color: "rgba(235,222,198,0.8)" }}>
                          {t("duelView.forecast.hpRemaining", {
                            hp: Math.max(0, duelForecast.targetHp - duelForecast.hpAfterGuard),
                          })}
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
                    <div style={{ fontWeight: 700, fontSize: 16, color: duel.isSparring ? "#2D4C3E" : "#8F221D" }}>
                      {duel.isSparring
                        ? t("duelView.fateOverlay.sparTitle")
                        : t("duelView.fateOverlay.title")}
                    </div>
                    <div style={{ fontSize: 13, color: "#4E463D" }}>
                      {duel.isSparring
                        ? t("duelView.fateOverlay.sparSubtitle")
                        : t("duelView.fateOverlay.subtitle")}
                    </div>
                    <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                      <SealStampButton
                        label={
                          duel.isSparring
                            ? t("duelView.fateOverlay.sparConclude")
                            : t("duelView.fateOverlay.spare")
                        }
                        onClick={() => handleFateChoice("spare")}
                        testId="duel-fate-spare"
                      />
                      {!duel.isSparring && (
                        <>
                          <SealStampButton
                            label={t("duelView.fateOverlay.cripple")}
                            onClick={() => handleFateChoice("cripple")}
                            testId="duel-fate-cripple"
                          />
                          <SealStampButton
                            label={t("duelView.fateOverlay.execute")}
                            onClick={() => handleFateChoice("execute")}
                            testId="duel-fate-execute"
                          />
                        </>
                      )}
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
                      <strong style={{ fontSize: 15, color: duel.isSparring ? "#2D4C3E" : "#8F221D" }}>
                        {duel.outcome === "draw"
                          ? t("duelView.lossOverlay.drawTitle")
                          : duel.isSparring
                          ? t("duelView.lossOverlay.sparLoseTitle")
                          : t("duelView.lossOverlay.loseTitle")}
                      </strong>
                      <div style={{ fontSize: 13, color: "#4E463D", marginTop: 3 }}>
                        {duel.outcome === "draw"
                          ? t("duelView.lossOverlay.drawDesc")
                          : duel.isSparring
                          ? t("duelView.lossOverlay.sparLoseDesc")
                          : t("duelView.lossOverlay.loseDesc")}
                      </div>
                    </div>
                    <SealStampButton
                      label={t("duelView.lossOverlay.concludeBtn")}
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
                    {t("duelView.toolbar.move")}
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
                    {t("duelView.toolbar.flip")}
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
                    {t("duelView.toolbar.strike")}
                  </button>
                </div>

                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <span style={{ fontSize: 11, color: "#4E463D" }} data-testid="duel-cell-inspect">
                    {inspectedInfo ? inspectedInfo.summary : t("duelView.hints.hoverInspectDefault")}
                  </span>
                  <SealStampButton
                    label={t("duelView.toolbar.endTurn")}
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
                    {t("duelView.hand.title", { count: activeUnit?.hand.length ?? 0 })}
                  </span>
                  <span>
                    {t("duelView.hand.pileInfo", {
                      draw: activeUnit?.drawPile.length ?? 0,
                      discard: activeUnit?.discardPile.length ?? 0,
                      reshuffles: duel.deckReshuffles,
                    })}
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
                                {t(`shared.stance.${def.stance}`)}
                              </span>
                            )}
                          </div>
                          <div style={{ fontSize: 10.5, color: "#4E463D", marginTop: 2, fontWeight: 600 }}>
                            {t("duelView.hand.cardStats", {
                              ap: def.apCost,
                              qi: def.qiCost,
                              range: def.range,
                              damage: def.damage,
                            })}
                            {def.knockback
                              ? t("duelView.hand.knockbackSuffix", { kb: def.knockback })
                              : ""}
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
                              setActionHint(
                                t("duelView.hints.cardSelectedClick", {
                                  card: def.name,
                                  range: def.range,
                                })
                              );
                            }}
                            data-testid={`duel-card-${idx}`}
                          >
                            {def.range === 0
                              ? t("duelView.hand.selfCast")
                              : isSelected
                              ? t("duelView.hand.quickCast")
                              : t("duelView.hand.cast")}
                          </button>
                          <button
                            type="button"
                            className="ir-ink-btn"
                            style={{ padding: "2px 5px", fontSize: 10 }}
                            title={t("duelView.hand.discardTitle")}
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
                            {t("duelView.hand.discardShort")}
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
                {t("duelView.log.title")}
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

        {duel && showGuide && (
          <div
            className="ir-tactical-guide-backdrop"
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                playCue("wood_clack");
                setShowGuide(false);
              }
            }}
          >
            <div className="ir-tactical-guide-card" data-testid="duel-guide-card">
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 8,
                  borderBottom: "1px solid rgba(114, 92, 62, 0.3)",
                  paddingBottom: 6,
                }}
              >
                <strong style={{ fontSize: 15.5, color: "#8f221d" }}>
                  {t("duelView.guide.modalTitle")}
                </strong>
                <button
                  type="button"
                  className="ir-seal-btn"
                  style={{ padding: "4px 12px", fontSize: 12 }}
                  onClick={() => {
                    playCue("wood_clack");
                    setShowGuide(false);
                  }}
                  data-testid="duel-guide-close-btn"
                >
                  {t("duelView.guide.closeBtn")}
                </button>
              </div>
              <div className="ir-tactical-guide-grid">
                <div className="ir-tactical-guide-item">
                  <strong>{t("duelView.guide.step1Title")}</strong>
                  {t("duelView.guide.step1Desc")}
                </div>
                <div className="ir-tactical-guide-item">
                  <strong>{t("duelView.guide.step2Title")}</strong>
                  {t("duelView.guide.step2Desc")}
                </div>
                <div className="ir-tactical-guide-item">
                  <strong>{t("duelView.guide.step3Title")}</strong>
                  {t("duelView.guide.step3Desc")}
                </div>
                <div className="ir-tactical-guide-item">
                  <strong>{t("duelView.guide.step4Title")}</strong>
                  {t("duelView.guide.step4Desc")}
                </div>
              </div>
              <div className="ir-tactical-legend-row">
                <span className="ir-legend-chip">
                  <span className="ir-legend-swatch" style={{ backgroundColor: "#3b82c4" }} />
                  {t("duelView.guide.legendBlue")}
                </span>
                <span className="ir-legend-chip">
                  <span className="ir-legend-swatch" style={{ backgroundColor: "#c83b2e" }} />
                  {t("duelView.guide.legendRed")}
                </span>
                <span className="ir-legend-chip">
                  <span className="ir-legend-swatch" style={{ backgroundColor: "#d49b2f" }} />
                  {t("duelView.guide.legendGold")}
                </span>
              </div>
              <div style={{ fontSize: 11.5, color: "#5b4f41", fontWeight: 600 }}>
                {t("duelView.guide.hotkeys")}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
