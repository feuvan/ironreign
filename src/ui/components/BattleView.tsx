import React, { useEffect, useMemo, useRef, useState } from "react";
import { playCue } from "../../audio/pentatonicSynth";
import { useTranslation } from "../../i18n";
import {
  createWeatherParticles,
  spawnInkTouchRipple,
  type InkTouchRipple,
  type WeatherParticle,
} from "../../ink/paperShader";
import { PointerVelocityTracker, stepInertial2D } from "../../ink/scrollPhysics";
import {
  clampTacticalCamera,
  createCombatJuice,
  focusTacticalCameraOnCell,
  hitTestBattleCell,
  inspectBattleCell,
  renderBattleBoard,
  spawnFloatingText,
  spawnInkSplash,
  triggerBoardShake,
  triggerCombatStrike,
  type CombatJuiceState,
  type InkSplashEffect,
  type TacticalCamera,
} from "../../ink/tacticalCanvas";
import {
  getTactilePreferences,
  subscribeTactilePreferences,
  triggerHaptic,
} from "../../platform/tactile";
import {
  attackBattleUnit,
  autoResolveBattle,
  canRetreatBattle,
  castForestAmbush,
  castHalfFordStrike,
  castNightSupplyRaid,
  completeBattle,
  deployLadder,
  endBattlePlayerTurn,
  fireAttack,
  getActiveBattle,
  getBattleTile,
  getReachableBattleCells,
  inspectBattleRecognition,
  moveBattleUnit,
  openGateFromInside,
  predictBattleOutcome,
  ramGate,
  retreatBattle,
  stepBattleAiTurn,
  triggerBattleDuelCutIn,
  type BattleOutcome,
  type BattleUnit,
} from "../../sim/battle";
import {
  canTriggerBattleParley,
  getFormationCounterTag,
  getUnlockedFormations,
  PARLEY_MAX_RANGE,
  PARLEY_SP_COST,
  respondToAiDuelChallenge,
  switchBattleFormation,
  triggerBattleParleyCutIn,
} from "../../sim/battleTactics";
import { defaultNarrativeProvider } from "../../sim/narrative";
import { DeterministicRNG } from "../../sim/rng";
import { shallowPatchWorldState } from "../../sim/stateStore";
import type { BattleFormationId, SimHooks, WorldState } from "../../sim/types";
import {
  BattleCommandToolbar,
  BattleForecastOverlay,
} from "./battle/BattleCommandToolbar";
import { BattleHeaderBar } from "./battle/BattleHeaderBar";
import {
  BattleAiDuelChallengeModal,
  BattleCompleteOverlay,
  BattleGuideModal,
  BattleOutcomeSummaryPanel,
} from "./battle/BattleOutcomeModals";
import {
  BattleCombatLogSidebar,
  BattleUnitsSidebar,
} from "./battle/BattleSidebarPanel";
import {
  computeBattleForecast,
  computeEnemyCounterBadges,
  computeEnemyZocCells,
  computeFireWindSplashCells,
  computeHoveredEnemyThreatCells,
  computeTacticsAvailability,
  computeTouchPreviewAction,
  computeValidTargetCells,
  manhattan,
} from "./battle/battleTacticalHelpers";
import {
  FIRE_ATTACK_SP_COST,
  OPEN_GATE_SP_COST,
  type BattleActionMode,
  type BattleForecastData,
} from "./battle/battleTypes";
import { SealStampButton } from "./SealStampButton";

export interface BattleViewProps {
  state: WorldState;
  simHooks: SimHooks;
  outcomeSummary?: BattleOutcome | null;
  hasBlockingOverlay?: boolean;
  onMutateState: (
    updater: (draft: WorldState) => { notice?: string | null; outcome?: BattleOutcome | null }
  ) => void;
  onDismissSummary: () => void;
  onDismissOpeningBattleToast?: () => void;
}

/**
 * QA-029: Space/Enter must natively activate a focused button/link rather than being
 * hijacked as a global battle hotkey. Body/canvas focus still uses the hotkeys.
 */
function isInteractiveKeyTarget(target: EventTarget | null): boolean {
  const el =
    (target instanceof HTMLElement ? target : null) ??
    (typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null);
  if (!el || el === document.body || el.tagName === "CANVAS") return false;
  const tag = el.tagName;
  if (
    tag === "BUTTON" ||
    tag === "A" ||
    tag === "SUMMARY" ||
    tag === "SELECT" ||
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    el.isContentEditable
  ) {
    return true;
  }
  return Boolean(el.closest('[role="button"], button, a[href], summary'));
}

/** QA-029: Tab only cycles units while focus rests on the page body or the tactical canvas. */
function isBoardKeyFocus(): boolean {
  if (typeof document === "undefined") return true;
  const active = document.activeElement as HTMLElement | null;
  return !active || active === document.body || active.tagName === "CANVAS";
}

export const BattleView: React.FC<BattleViewProps> = ({
  state,
  simHooks,
  outcomeSummary,
  hasBlockingOverlay = false,
  onMutateState,
  onDismissSummary,
  onDismissOpeningBattleToast,
}) => {
  const { t } = useTranslation(["combat", "common", "city", "sim"]);
  const battle = getActiveBattle(state);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const particlesRef = useRef<WeatherParticle[]>(createWeatherParticles(40, 880, 560, 4040));
  const splashesRef = useRef<InkSplashEffect[]>([]);
  const ripplesRef = useRef<InkTouchRipple[]>([]);
  const juiceRef = useRef<CombatJuiceState>(createCombatJuice());
  const bannerTimerRef = useRef<number | null>(null);
  const cameraRef = useRef<TacticalCamera>({ zoom: 1, panX: 0, panY: 0 });
  const targetCameraRef = useRef<TacticalCamera | null>(null);
  const cameraInertiaRef = useRef<{ vx: number; vy: number; active: boolean }>({
    vx: 0,
    vy: 0,
    active: false,
  });
  const velocityTrackerRef = useRef<PointerVelocityTracker>(new PointerVelocityTracker());
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef<{
    dist: number;
    midX: number;
    midY: number;
    startZoom: number;
    startPanX: number;
    startPanY: number;
  } | null>(null);
  const dragPanRef = useRef<{
    dragging: boolean;
    startX: number;
    startY: number;
    startPanX: number;
    startPanY: number;
    moved: boolean;
  }>({
    dragging: false,
    startX: 0,
    startY: 0,
    startPanX: 0,
    startPanY: 0,
    moved: false,
  });

  const [selectedUnitId, setSelectedUnitId] = useState<string | null>(null);
  const [actionMode, setActionMode] = useState<BattleActionMode>("move");
  const [hoveredCell, setHoveredCell] = useState<{ x: number; y: number } | null>(null);
  const [selectedCell, setSelectedCell] = useState<{ x: number; y: number } | null>(null);
  const [showAdvisorPreview, setShowAdvisorPreview] = useState<boolean>(false);
  const [showGuide, setShowGuide] = useState<boolean>(false);
  const [actionHint, setActionHint] = useState<string | null>(null);
  const [confirmEndTurn, setConfirmEndTurn] = useState<boolean>(false);
  const [confirmRetreat, setConfirmRetreat] = useState<boolean>(false);
  const [isAiAnimating, setIsAiAnimating] = useState<boolean>(false);
  const aiTimersRef = useRef<number[]>([]);
  const [touchPreviewCell, setTouchPreviewCell] = useState<{ x: number; y: number } | null>(null);
  const [tacticsDrawerOpen, setTacticsDrawerOpen] = useState<boolean>(false);
  const [isCameraZoomed, setIsCameraZoomed] = useState<boolean>(false);
  const isCameraZoomedRef = useRef<boolean>(false);
  const [reducedMotion, setReducedMotion] = useState<boolean>(
    () => getTactilePreferences().reducedMotion
  );
  const pointerStartRef = useRef<{ x: number; y: number } | null>(null);
  const hasDismissedOpeningToastRef = useRef<boolean>(false);
  const [clashBanner, setClashBanner] = useState<{
    id: number;
    text: string;
    tone?: "gold" | "crimson";
  } | null>(null);
  const isTouchEnv = useMemo(
    () =>
      typeof window !== "undefined" &&
      Boolean(window.matchMedia?.("(pointer: coarse)").matches),
    []
  );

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
    hasDismissedOpeningToastRef.current = false;
  }, [battle?.locationId, battle?.attackerOrgId, battle?.defenderOrgId]);

  useEffect(() => {
    return subscribeTactilePreferences((prefs) => {
      setReducedMotion(prefs.reducedMotion);
    });
  }, []);

  useEffect(() => {
    return () => {
      if (bannerTimerRef.current !== null && typeof window !== "undefined") {
        window.clearTimeout(bannerTimerRef.current);
      }
      for (const tid of aiTimersRef.current) {
        window.clearTimeout(tid);
      }
      aiTimersRef.current = [];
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
    const safeClone = shallowPatchWorldState(state);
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
    return getReachableBattleCells(state, activeUnit.id);
  }, [state, battle, activeUnit, actionMode]);

  const validTargetCells = useMemo(
    () => computeValidTargetCells(state, battle, activeUnit, actionMode, enemyUnits),
    [state, battle, activeUnit, actionMode, enemyUnits]
  );

  const targetHighlightTone: "crimson" | "gold" =
    actionMode === "ram" || actionMode === "ladder" || actionMode === "parley"
      ? "gold"
      : "crimson";

  const zocCells = useMemo(() => {
    if (!battle || !activeUnit || actionMode !== "move") return [];
    if (battle.outcome !== "ongoing" || battle.awaitingDuelCutIn || battle.activeTeam !== battle.playerTeam) {
      return [];
    }
    return computeEnemyZocCells(state, battle, activeUnit);
  }, [state, battle, activeUnit, actionMode]);

  const inspectCell = hoveredCell ?? touchPreviewCell ?? selectedCell;

  const enemyThreatCells = useMemo(
    () => computeHoveredEnemyThreatCells(state, battle, inspectCell),
    [state, battle, inspectCell]
  );

  const fireTargetCell = useMemo(() => {
    if (actionMode !== "fire") return null;
    const candidate = touchPreviewCell ?? hoveredCell;
    if (!candidate) return null;
    return validTargetCells.some((c) => c.x === candidate.x && c.y === candidate.y)
      ? candidate
      : null;
  }, [actionMode, touchPreviewCell, hoveredCell, validTargetCells]);

  const fireSplashCells = useMemo(
    () => computeFireWindSplashCells(battle, fireTargetCell),
    [battle, fireTargetCell]
  );

  const unitCounterBadges = useMemo(
    () => computeEnemyCounterBadges(state, battle, activeUnit, t),
    [state, battle, activeUnit, t]
  );

  const touchPreviewAction = useMemo(
    () =>
      computeTouchPreviewAction({
        touchPreviewCell,
        battle,
        activeUnit,
        isAiAnimating,
        actionMode,
        troopTypes: state.troopTypes,
        enemyUnits,
        validMoveCells,
        validTargetCells,
        t,
      }),
    [
      touchPreviewCell,
      battle,
      activeUnit,
      isAiAnimating,
      actionMode,
      state.troopTypes,
      enemyUnits,
      validMoveCells,
      validTargetCells,
      t,
    ]
  );

  const battleRenderRef = useRef({
    state,
    battle,
    hoveredCell,
    selectedCell,
    touchPreviewCell,
    touchPreviewTone: touchPreviewAction?.tone ?? ("move" as const),
    validMoveCells,
    validTargetCells,
    targetHighlightTone,
    zocCells,
    enemyThreatCells,
    fireSplashCells,
    unitCounterBadges,
    activeUnitId: activeUnit?.id ?? null,
    reducedMotion,
  });
  battleRenderRef.current = {
    state,
    battle,
    hoveredCell,
    selectedCell,
    touchPreviewCell,
    touchPreviewTone: touchPreviewAction?.tone ?? "move",
    validMoveCells,
    validTargetCells,
    targetHighlightTone,
    zocCells,
    enemyThreatCells,
    fireSplashCells,
    unitCounterBadges,
    activeUnitId: activeUnit?.id ?? null,
    reducedMotion,
  };

  const canvasBoundsRef = useRef<{ width: number; height: number }>({ width: 880, height: 560 });

  // Canvas animation loop (stable single RAF — never restarts on cell hover).
  // QA-035 & v0.35.0: fully paused while a Duel/Parley/AI-Challenge modal covers the board or tab is hidden.
  const battleActive = Boolean(battle);
  const modalOverlayActive = Boolean(
    hasBlockingOverlay ||
      state.pendingDuel ||
      state.pendingDebate ||
      battle?.pendingAiDuelChallenge ||
      battle?.pendingParley
  );
  useEffect(() => {
    if (!battleActive || modalOverlayActive) return;
    const canvasEl = canvasRef.current;
    const syncBounds = () => {
      if (!canvasEl) return;
      const rect = canvasEl.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        canvasBoundsRef.current = { width: rect.width, height: rect.height };
      }
    };
    syncBounds();
    let ro: ResizeObserver | null = null;
    if (canvasEl && typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver((entries) => {
        const cr = entries[0]?.contentRect;
        if (cr && cr.width > 0 && cr.height > 0) {
          canvasBoundsRef.current = { width: cr.width, height: cr.height };
        } else {
          syncBounds();
        }
      });
      ro.observe(canvasEl);
    }

    let rafId = 0;
    let lastTs = performance.now();

    const draw = (ts: number) => {
      const snap = battleRenderRef.current;
      const canvas = canvasRef.current;
      if (canvas && snap.battle) {
        if (!ro) syncBounds();
        const bounds = canvasBoundsRef.current;
        const w = Math.max(240, Math.floor(bounds.width));
        const h = Math.max(180, Math.floor(bounds.height));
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

          if (targetCameraRef.current) {
            const tc = targetCameraRef.current;
            const cc = cameraRef.current;
            if (snap.reducedMotion) {
              cameraRef.current = clampTacticalCamera(tc, w, h);
              targetCameraRef.current = null;
            } else {
              const alpha = Math.min(1, Math.max(0.08, dtSec * 10));
              const nextCam = clampTacticalCamera(
                {
                  zoom: cc.zoom + (tc.zoom - cc.zoom) * alpha,
                  panX: cc.panX + (tc.panX - cc.panX) * alpha,
                  panY: cc.panY + (tc.panY - cc.panY) * alpha,
                },
                w,
                h
              );
              cameraRef.current = nextCam;
              if (
                Math.abs(tc.zoom - nextCam.zoom) < 0.004 &&
                Math.abs(tc.panX - nextCam.panX) < 0.8 &&
                Math.abs(tc.panY - nextCam.panY) < 0.8
              ) {
                cameraRef.current = clampTacticalCamera(tc, w, h);
                targetCameraRef.current = null;
              }
            }
          } else if (
            cameraInertiaRef.current.active &&
            pointersRef.current.size === 0 &&
            cameraRef.current.zoom > 1.01
          ) {
            const step = stepInertial2D(
              cameraRef.current.panX,
              cameraRef.current.panY,
              cameraInertiaRef.current.vx,
              cameraInertiaRef.current.vy,
              dtSec
            );
            cameraInertiaRef.current = { vx: step.vx, vy: step.vy, active: step.active };
            cameraRef.current = clampTacticalCamera(
              { zoom: cameraRef.current.zoom, panX: step.x, panY: step.y },
              w,
              h
            );
          }

          const zoomedNow = cameraRef.current.zoom > 1.08;
          if (zoomedNow !== isCameraZoomedRef.current) {
            isCameraZoomedRef.current = zoomedNow;
            setIsCameraZoomed(zoomedNow);
          }

          renderBattleBoard(ctx, snap.state, snap.battle, w, h, {
            hoveredCell: snap.hoveredCell,
            selectedCell: snap.selectedCell,
            touchPreviewCell: snap.touchPreviewCell,
            touchPreviewTone: snap.touchPreviewTone,
            validMoveCells: snap.validMoveCells,
            validTargetCells: snap.validTargetCells,
            targetHighlightTone: snap.targetHighlightTone,
            zocCells: snap.zocCells,
            enemyThreatCells: snap.enemyThreatCells,
            fireSplashCells: snap.fireSplashCells,
            unitCounterBadges: snap.unitCounterBadges,
            activeUnitId: snap.activeUnitId,
            camera: cameraRef.current,
            timeSec: ts / 1000,
            dtSec,
            particles: particlesRef.current,
            splashes: splashesRef.current,
            ripples: ripplesRef.current,
            juice: juiceRef.current,
            reducedMotion: snap.reducedMotion,
          });
        }
      }
      rafId = typeof document !== "undefined" && document.hidden ? 0 : requestAnimationFrame(draw);
    };
    const onVisibilityChange = () => {
      if (document.hidden) {
        if (rafId) cancelAnimationFrame(rafId);
        rafId = 0;
      } else if (!rafId) {
        lastTs = performance.now();
        rafId = requestAnimationFrame(draw);
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    rafId = typeof document !== "undefined" && document.hidden ? 0 : requestAnimationFrame(draw);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = 0;
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      ro?.disconnect();
    };
  }, [battleActive, modalOverlayActive]);

  const inspectedInfo = useMemo(() => {
    if (!battle) return null;
    const c = hoveredCell ?? selectedCell;
    if (!c) return null;
    return inspectBattleCell(state, battle, c.x, c.y);
  }, [state, battle, hoveredCell, selectedCell]);

  // Live tactical attack forecast driven by sim-exact previewBattleAttack()
  const battleForecast = useMemo(
    (): BattleForecastData | null =>
      computeBattleForecast({
        state,
        battle,
        activeUnit,
        actionMode,
        inspectCell: hoveredCell ?? touchPreviewCell ?? selectedCell,
        enemyUnits,
        t,
      }),
    [state, battle, activeUnit, actionMode, hoveredCell, touchPreviewCell, selectedCell, enemyUnits, t]
  );

  const cycleReadyUnit = (dir: 1 | -1 = 1) => {
    const ready = playerUnits.filter((u) => !u.acted || u.moveBudget > 0);
    if (ready.length === 0) return;
    const curIdx = ready.findIndex((u) => u.id === activeUnit?.id);
    const nextIdx = curIdx < 0 ? 0 : (curIdx + dir + ready.length) % ready.length;
    const nextUnit = ready[nextIdx]!;
    playCue("wood_clack");
    setSelectedUnitId(nextUnit.id);
    setSelectedCell({ x: nextUnit.x, y: nextUnit.y });
    setTouchPreviewCell(null);
    if (cameraRef.current.zoom > 1.08 && canvasRef.current) {
      const rect = canvasRef.current.getBoundingClientRect();
      targetCameraRef.current = focusTacticalCameraOnCell(
        Math.max(240, Math.floor(rect.width)),
        Math.max(180, Math.floor(rect.height)),
        nextUnit.x,
        nextUnit.y,
        cameraRef.current.zoom
      );
    }
    setActionHint(t("battleView.hints.switchedUnit", { name: nextUnit.name }));
  };

  const battleEndTurnRef = useRef<() => void>(() => {});
  const battleCompleteRef = useRef<() => void>(() => {});
  const battleOpenGateRef = useRef<() => void>(() => {});
  const cycleReadyUnitRef = useRef<(dir: 1 | -1) => void>(() => {});
  cycleReadyUnitRef.current = cycleReadyUnit;

  // QA-030 & v0.35.0: exit fire / parley targeting as soon as SP drops below cost or parley is spent.
  const fireSpNow = battle?.stratagemPoints?.[battle.playerTeam] ?? 0;
  const parleyUsedNow = Boolean(battle?.parleyUsed);
  useEffect(() => {
    if (actionMode === "fire" && fireSpNow < FIRE_ATTACK_SP_COST) {
      setActionMode("move");
    } else if (actionMode === "parley" && (parleyUsedNow || fireSpNow < PARLEY_SP_COST)) {
      setActionMode("move");
    }
  }, [actionMode, fireSpNow, parleyUsedNow]);

  useEffect(() => {
    if (!battle && !outcomeSummary) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (hasBlockingOverlay) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if ((e.key === " " || e.code === "Space" || e.key === "Enter") && isInteractiveKeyTarget(e.target)) {
        return;
      }

      if (!battle && outcomeSummary) {
        if (e.code === "Space" || e.key === "Enter") {
          e.preventDefault();
          playCue("wood_clack");
          onDismissSummary();
        }
        return;
      }
      if (
        !battle ||
        battle.awaitingDuelCutIn ||
        battle.pendingAiDuelChallenge ||
        battle.pendingParley ||
        state.pendingDuel ||
        state.pendingDebate
      ) {
        return;
      }
      if (battle.outcome !== "ongoing") {
        if (e.code === "Space" || e.key === "Enter") {
          e.preventDefault();
          battleCompleteRef.current();
        }
        return;
      }
      if (isAiAnimating) return;

      if (e.key === "1") {
        setActionMode("move");
      } else if (e.key === "2") {
        setActionMode("attack");
      } else if (e.key === "3") {
        if ((battle.stratagemPoints?.[battle.playerTeam] ?? 0) >= FIRE_ATTACK_SP_COST) {
          setActionMode("fire");
        }
      } else if (e.key === "4" && battle.isSiege && !battle.gateOpen) {
        setActionMode("ram");
      } else if (e.key === "5" && battle.isSiege) {
        setActionMode("ladder");
      } else if (e.key === "6" && battle.isSiege && !battle.gateOpen) {
        battleOpenGateRef.current();
      } else if (e.key === "Tab") {
        if (isBoardKeyFocus()) {
          e.preventDefault();
          cycleReadyUnitRef.current(e.shiftKey ? -1 : 1);
        }
      } else if (e.key === "[" || e.key === "]") {
        e.preventDefault();
        cycleReadyUnitRef.current(e.key === "[" ? -1 : 1);
      } else if (e.code === "Space") {
        e.preventDefault();
        battleEndTurnRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    battle,
    outcomeSummary,
    hasBlockingOverlay,
    isAiAnimating,
    onDismissSummary,
    state.pendingDuel,
    state.pendingDebate,
  ]);

  const fordEnemyTarget = useMemo(() => {
    if (!battle || !activeUnit) return undefined;
    return enemyUnits
      .filter((e) => {
        if (e.hidden || manhattan(activeUnit.x, activeUnit.y, e.x, e.y) > 3) return false;
        const terr = getBattleTile(battle, e.x, e.y)?.terrain;
        return terr === "ford" || terr === "river";
      })
      .sort(
        (a, b) =>
          manhattan(activeUnit.x, activeUnit.y, a.x, a.y) -
          manhattan(activeUnit.x, activeUnit.y, b.x, b.y)
      )[0];
  }, [battle, activeUnit, enemyUnits]);

  if (!battle && !outcomeSummary) return null;

  const locName =
    state.locations[battle?.locationId ?? outcomeSummary?.locationId ?? ""]?.name ??
    t("battleView.fallback.location");
  const atkOrgName =
    state.organizations[battle?.attackerOrgId ?? outcomeSummary?.attackerOrgId ?? ""]?.name ??
    t("battleView.fallback.attacker");
  const defOrgName =
    state.organizations[battle?.defenderOrgId ?? outcomeSummary?.defenderOrgId ?? ""]?.name ??
    t("battleView.fallback.defender");

  const handleToggleCameraZoom = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    playCue("bamboo_tick");
    cameraInertiaRef.current = { vx: 0, vy: 0, active: false };
    if (cameraRef.current.zoom > 1.08) {
      targetCameraRef.current = { zoom: 1, panX: 0, panY: 0 };
      return;
    }
    const rect = canvas.getBoundingClientRect();
    const focus =
      touchPreviewCell ??
      selectedCell ??
      (activeUnit ? { x: activeUnit.x, y: activeUnit.y } : { x: 6, y: 4 });
    targetCameraRef.current = focusTacticalCameraOnCell(
      Math.max(240, Math.floor(rect.width)),
      Math.max(180, Math.floor(rect.height)),
      focus.x,
      focus.y,
      1.5
    );
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(240, Math.floor(rect.width));
    const h = Math.max(180, Math.floor(rect.height));

    if (pointersRef.current.has(e.pointerId)) {
      pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }

    if (pointersRef.current.size >= 2 && pinchRef.current) {
      const [p1, p2] = Array.from(pointersRef.current.values());
      const dist = Math.max(10, Math.hypot(p2!.x - p1!.x, p2!.y - p1!.y));
      const curMidX = (p1!.x + p2!.x) * 0.5 - rect.left;
      const curMidY = (p1!.y + p2!.y) * 0.5 - rect.top;
      const pinch = pinchRef.current;
      const nextZoom = Math.max(1, Math.min(1.85, pinch.startZoom * (dist / pinch.dist)));
      const ratio = nextZoom / Math.max(0.1, pinch.startZoom);
      cameraRef.current = clampTacticalCamera(
        {
          zoom: nextZoom,
          panX: curMidX - (pinch.midX - pinch.startPanX) * ratio,
          panY: curMidY - (pinch.midY - pinch.startPanY) * ratio,
        },
        w,
        h
      );
      dragPanRef.current.moved = true;
      return;
    }

    if (dragPanRef.current.dragging && cameraRef.current.zoom > 1.01) {
      const dx = e.clientX - dragPanRef.current.startX;
      const dy = e.clientY - dragPanRef.current.startY;
      if (Math.hypot(dx, dy) > 7) {
        dragPanRef.current.moved = true;
      }
      if (dragPanRef.current.moved) {
        velocityTrackerRef.current.record(e.clientX, e.clientY, performance.now());
        cameraRef.current = clampTacticalCamera(
          {
            zoom: cameraRef.current.zoom,
            panX: dragPanRef.current.startPanX + dx,
            panY: dragPanRef.current.startPanY + dy,
          },
          w,
          h
        );
        return;
      }
    }

    if (e.pointerType === "touch") return;

    const cell = hitTestBattleCell(
      w,
      h,
      e.clientX - rect.left,
      e.clientY - rect.top,
      cameraRef.current
    );
    if (cell) {
      const gx = cell.x;
      const gy = cell.y;
      setHoveredCell((prev) => (prev?.x === gx && prev?.y === gy ? prev : { x: gx, y: gy }));
    } else {
      setHoveredCell((prev) => (prev === null ? prev : null));
    }
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    pointerStartRef.current = { x: e.clientX, y: e.clientY };
    targetCameraRef.current = null;
    cameraInertiaRef.current = { vx: 0, vy: 0, active: false };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events without active pointerId
    }
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size === 2) {
      const [p1, p2] = Array.from(pointersRef.current.values());
      const rect = e.currentTarget.getBoundingClientRect();
      const dist = Math.max(10, Math.hypot(p2!.x - p1!.x, p2!.y - p1!.y));
      pinchRef.current = {
        dist,
        midX: (p1!.x + p2!.x) * 0.5 - rect.left,
        midY: (p1!.y + p2!.y) * 0.5 - rect.top,
        startZoom: cameraRef.current.zoom,
        startPanX: cameraRef.current.panX,
        startPanY: cameraRef.current.panY,
      };
      dragPanRef.current.dragging = false;
      dragPanRef.current.moved = true;
      return;
    }

    velocityTrackerRef.current.reset();
    velocityTrackerRef.current.record(e.clientX, e.clientY, performance.now());
    dragPanRef.current = {
      dragging: true,
      startX: e.clientX,
      startY: e.clientY,
      startPanX: cameraRef.current.panX,
      startPanY: cameraRef.current.panY,
      moved: false,
    };
  };

  const commitBattleCellAction = (cell: { x: number; y: number }) => {
    if (!battle || !activeUnit) return;
    if (
      hasBlockingOverlay ||
      battle.outcome !== "ongoing" ||
      battle.awaitingDuelCutIn ||
      battle.pendingAiDuelChallenge ||
      battle.pendingParley ||
      state.pendingDebate
    ) {
      return;
    }
    if (isAiAnimating || battle.activeTeam !== battle.playerTeam) return;

    if (actionMode === "move") {
      const clickedEnemy = enemyUnits.find((u) => !u.hidden && u.x === cell.x && u.y === cell.y);
      const atkRange = state.troopTypes[activeUnit.troopType]?.range ?? 1;
      if (clickedEnemy && !activeUnit.acted && manhattan(activeUnit.x, activeUnit.y, cell.x, cell.y) <= atkRange) {
        const beforeTroops = clickedEnemy.troops;
        onMutateState((draft) => {
          const res = attackBattleUnit(draft, activeUnit.id, cell.x, cell.y);
          playCue(
            res.ok
              ? activeUnit.troopType === "crossbow"
                ? "arrow_volley"
                : "blade_clash"
              : "alert"
          );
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
              floatingText:
                lost > 0 ? t("battleView.floating.troopLoss", { lost }) : t("battleView.floating.clash"),
              floatingColor: "#ff8873",
              floatingScale: lost >= 300 ? 1.2 : 1.05,
            });
            if (afterUnit && !afterUnit.alive) {
              showClashBanner(t("battleView.banner.unitWiped", { name: clickedEnemy.name }), "gold");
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
          spawnFloatingText(juiceRef.current, cell.x, cell.y, t("battleView.floating.ambush"), "#ff8470", 1.2);
          showClashBanner(t("battleView.banner.ambush"), "crimson");
        } else {
          playCue(
            res.ok
              ? activeUnit.troopType === "heavy_cavalry"
                ? "march_hooves"
                : "wood_clack"
              : "alert"
          );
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
        playCue(
          res.ok
            ? activeUnit.troopType === "crossbow"
              ? "arrow_volley"
              : "blade_clash"
            : "alert"
        );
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
            floatingText:
              lost > 0 ? t("battleView.floating.troopLoss", { lost }) : t("battleView.floating.clash"),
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
        playCue(res.ok ? "siege_ram" : "alert");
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
            floatingText: res.gateOpen
              ? t("battleView.floating.gateBreached")
              : t("battleView.floating.ramImpact"),
            floatingColor: "#ffd97d",
            floatingScale: res.gateOpen ? 1.3 : 1.05,
          });
          if (res.gateOpen) {
            showClashBanner(t("battleView.banner.gateOpen"), "gold");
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
          spawnFloatingText(
            juiceRef.current,
            cell.x,
            cell.y,
            t("battleView.floating.ladderReady"),
            "#a2e8be",
            1.05
          );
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
        playCue(res.ok && (res.ignitedTiles ?? 0) > 0 ? "fire_ignite" : "alert");
        if (res.ok) {
          spawnInkSplash(splashesRef.current, cell.x, cell.y, "fire");
          triggerBoardShake(juiceRef.current, 8);
          spawnFloatingText(
            juiceRef.current,
            cell.x,
            cell.y,
            (res.ignitedTiles ?? 0) > 0
              ? t("battleView.floating.fireIgnited", { count: res.ignitedTiles })
              : t("battleView.floating.fireBlocked"),
            "#ff934f",
            1.18
          );
          if ((res.ignitedTiles ?? 0) > 0) {
            showClashBanner(
              t("battleView.banner.fireSpread", { count: res.ignitedTiles }),
              "crimson"
            );
          }
          setActionMode("move");
        }
        setActionHint(res.message);
        return {};
      });
      return;
    }

    if (actionMode === "parley") {
      const clickedEnemy = enemyUnits.find((u) => !u.hidden && u.x === cell.x && u.y === cell.y);
      if (!clickedEnemy) {
        playCue("alert");
        setActionHint(t("sim:parley.reason_range"));
        return;
      }
      onMutateState((draft) => {
        const res = triggerBattleParleyCutIn(
          draft,
          activeUnit.id,
          clickedEnemy.id,
          undefined,
          defaultNarrativeProvider
        );
        playCue(res.ok ? "guqin_pluck" : "alert");
        if (res.ok) {
          setActionMode("move");
        }
        setActionHint(res.message);
        return { notice: res.ok ? res.message : null };
      });
    }
  };

  const handleCanvasClick = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const wasPinching = pinchRef.current !== null;
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size < 2) {
      pinchRef.current = null;
    }

    const wasDragged = dragPanRef.current.moved;
    if (dragPanRef.current.dragging && wasDragged && cameraRef.current.zoom > 1.01) {
      const vel = velocityTrackerRef.current.computeVelocity(performance.now());
      if (Math.hypot(vel.vx, vel.vy) > 35) {
        cameraInertiaRef.current = { vx: vel.vx, vy: vel.vy, active: true };
      }
    }
    dragPanRef.current.dragging = false;

    if (pointerStartRef.current) {
      const dist = Math.hypot(
        e.clientX - pointerStartRef.current.x,
        e.clientY - pointerStartRef.current.y
      );
      pointerStartRef.current = null;
      if (dist > 8) return;
    }
    if (wasPinching || wasDragged) return;
    if (!battle || !activeUnit) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    spawnInkTouchRipple(ripplesRef.current, sx, sy, "gold", 26);

    const cell = hitTestBattleCell(
      Math.max(240, Math.floor(rect.width)),
      Math.max(180, Math.floor(rect.height)),
      sx,
      sy,
      cameraRef.current
    );
    if (!cell) return;
    if (!hasDismissedOpeningToastRef.current) {
      hasDismissedOpeningToastRef.current = true;
      onDismissOpeningBattleToast?.();
    }
    setConfirmEndTurn(false);
    setConfirmRetreat(false);
    setSelectedCell(cell);

    if (
      hasBlockingOverlay ||
      battle.outcome !== "ongoing" ||
      battle.awaitingDuelCutIn ||
      battle.pendingAiDuelChallenge ||
      battle.pendingParley ||
      state.pendingDebate
    ) {
      return;
    }
    if (isAiAnimating) {
      setActionHint(t("battleView.hints.aiTurnReplay"));
      return;
    }
    if (battle.activeTeam !== battle.playerTeam) {
      setActionHint(t("battleView.hints.enemyTurn"));
      return;
    }

    const clickedAlly = battle.units.find(
      (u) => u.alive && u.isPlayerTeam && u.x === cell.x && u.y === cell.y
    );
    if (clickedAlly && clickedAlly.id !== activeUnit.id) {
      playCue("wood_clack");
      setTouchPreviewCell(null);
      setSelectedUnitId(clickedAlly.id);
      setActionHint(t("battleView.hints.switchedUnit", { name: clickedAlly.name }));
      return;
    }

    if (e.pointerType === "touch") {
      const isSameTap =
        touchPreviewCell !== null &&
        touchPreviewCell.x === cell.x &&
        touchPreviewCell.y === cell.y;
      if (!isSameTap) {
        triggerHaptic("tick");
        playCue("wood_clack");
        setTouchPreviewCell(cell);
        setActionHint(t("battleView.hints.touchTapConfirm"));
        return;
      }
      setTouchPreviewCell(null);
    } else {
      setTouchPreviewCell(null);
    }

    commitBattleCellAction(cell);
  };

  const handleOpenGateFromInside = () => {
    if (!battle || !activeUnit || isAiAnimating) return;
    if (
      activeUnit.troopType !== "dead_squad" ||
      activeUnit.team !== "attacker" ||
      activeUnit.acted ||
      battle.gateOpen ||
      battle.awaitingDuelCutIn ||
      battle.activeTeam !== battle.playerTeam ||
      (battle.stratagemPoints?.[battle.playerTeam] ?? 0) < OPEN_GATE_SP_COST
    ) {
      return;
    }
    onMutateState((draft) => {
      const res = openGateFromInside(draft, activeUnit.id);
      playCue(res.ok ? "war_drum" : "alert");
      if (res.ok) {
        spawnInkSplash(splashesRef.current, activeUnit.x, activeUnit.y, "collapse");
        triggerBoardShake(juiceRef.current, 11);
        showClashBanner(t("battleView.banner.deadSquadGate"), "gold");
      }
      setActionHint(res.message);
      return {};
    });
  };
  battleOpenGateRef.current = handleOpenGateFromInside;

  const {
    playerSp,
    canAffordFire,
    canAffordOpenGate,
    canAffordDuelCutIn,
    canCastAmbushNow,
    canCastHalfFordNow,
    canCastSupplyRaidNow,
    availableTacticsCount,
  } = computeTacticsAvailability({
    battle,
    activeUnit,
    isAiAnimating,
    fordEnemyTarget,
  });
  const isTacticsDrawerExpanded =
    tacticsDrawerOpen || actionMode === "ram" || actionMode === "ladder";

  const handleCastForestAmbush = () => {
    if (!battle || !activeUnit || isAiAnimating) return;
    onMutateState((draft) => {
      const res = castForestAmbush(draft, activeUnit.id);
      playCue(res.ok ? "bamboo_tick" : "alert");
      if (res.ok) {
        spawnInkSplash(splashesRef.current, activeUnit.x, activeUnit.y, "stance");
        spawnFloatingText(
          juiceRef.current,
          activeUnit.x,
          activeUnit.y,
          t("battleView.floating.ambush"),
          "#9de2b8",
          1.08
        );
      }
      setActionHint(res.message);
      return {};
    });
  };

  const handleCastHalfFord = () => {
    if (!battle || !activeUnit || isAiAnimating) return;
    const targetBefore = fordEnemyTarget;
    onMutateState((draft) => {
      const res = castHalfFordStrike(draft, activeUnit.id, targetBefore?.id);
      playCue(res.ok ? "arrow_volley" : "alert");
      if (res.ok && targetBefore) {
        spawnInkSplash(splashesRef.current, targetBefore.x, targetBefore.y, "impact");
        triggerCombatStrike(juiceRef.current, {
          attackerId: activeUnit.id,
          targetId: targetBefore.id,
          fromX: activeUnit.x,
          fromY: activeUnit.y,
          toX: targetBefore.x,
          toY: targetBefore.y,
          beamColor: "#78d2f8",
          shakePx: 8,
          floatingText:
            (res.damageDealt ?? 0) > 0
              ? t("battleView.floating.troopLoss", { lost: res.damageDealt })
              : t("battleView.floating.clash"),
          floatingColor: "#ff927a",
          floatingScale: 1.15,
        });
      }
      setActionHint(res.message);
      return {};
    });
  };

  const handleCastSupplyRaid = () => {
    if (!battle || !activeUnit || isAiAnimating) return;
    onMutateState((draft) => {
      const res = castNightSupplyRaid(draft, activeUnit.id);
      playCue(res.ok ? "fire_ignite" : "alert");
      if (res.ok) {
        spawnInkSplash(splashesRef.current, activeUnit.x, activeUnit.y, "fire");
        triggerBoardShake(juiceRef.current, 10);
      }
      setActionHint(res.message);
      return {};
    });
  };

  const handleRetreatBattle = () => {
    if (!battle || isAiAnimating || !canRetreatBattle(state)) return;
    if (!confirmRetreat) {
      playCue("wood_clack");
      setConfirmRetreat(true);
      setConfirmEndTurn(false);
      return;
    }
    setConfirmRetreat(false);
    onMutateState((draft) => {
      const res = retreatBattle(draft, simHooks, undefined, defaultNarrativeProvider);
      playCue("xiao_defeat");
      return {
        notice: res?.summary ?? null,
        outcome: draft.pendingEvent || draft.endgameResult ? null : res,
      };
    });
  };

  const playerCmdId = battle
    ? battle.playerTeam === "attacker"
      ? battle.attackerCommanderId
      : battle.defenderCommanderId
    : undefined;
  const playerCmd = playerCmdId ? state.characters[playerCmdId] : undefined;
  const unlockedFormations = getUnlockedFormations(state, playerCmd);
  const currentFormation: BattleFormationId = battle
    ? (battle.playerTeam === "attacker" ? battle.attackerFormation : battle.defenderFormation) ??
      "square"
    : "square";
  const enemyFormation: BattleFormationId = battle
    ? (battle.playerTeam === "attacker" ? battle.defenderFormation : battle.attackerFormation) ??
      "square"
    : "square";
  const formationCounterTag = getFormationCounterTag(currentFormation, enemyFormation);

  const parleyStatus = (() => {
    if (
      !battle ||
      !activeUnit ||
      battle.outcome !== "ongoing" ||
      battle.activeTeam !== battle.playerTeam ||
      battle.awaitingDuelCutIn ||
      battle.pendingParley ||
      battle.pendingAiDuelChallenge ||
      isAiAnimating
    ) {
      return { canParley: false, reason: undefined as string | undefined };
    }
    if (battle.parleyUsed) {
      return { canParley: false, reason: t("sim:parley.reason_used") };
    }
    if (playerSp < PARLEY_SP_COST) {
      return { canParley: false, reason: t("sim:parley.reason_no_sp", { cost: PARLEY_SP_COST }) };
    }
    if (activeUnit.acted) {
      return {
        canParley: false,
        reason: t("combat:battleSim.unitAlreadyActed", { name: activeUnit.name }),
      };
    }
    let firstInRangeReason: string | undefined;
    for (const enemy of enemyUnits) {
      if (enemy.hidden) continue;
      if (manhattan(activeUnit.x, activeUnit.y, enemy.x, enemy.y) <= PARLEY_MAX_RANGE) {
        const check = canTriggerBattleParley(state, activeUnit.id, enemy.id);
        if (check.ok) {
          return { canParley: true, reason: undefined };
        }
        if (!firstInRangeReason && check.reason) {
          firstInRangeReason = check.reason;
        }
      }
    }
    return {
      canParley: false,
      reason: firstInRangeReason ?? t("sim:parley.reason_range"),
    };
  })();

  const handleSwitchFormation = (formation: BattleFormationId) => {
    if (!battle || isAiAnimating) return;
    onMutateState((draft) => {
      const activeBattle = getActiveBattle(draft);
      if (!activeBattle) return {};
      const res = switchBattleFormation(draft, activeBattle.playerTeam, formation);
      playCue(res.ok ? "war_drum" : "alert");
      setActionHint(res.message);
      return {};
    });
  };

  const handleToggleParleyMode = () => {
    if (!battle || !activeUnit || isAiAnimating) return;
    if (actionMode === "parley") {
      setActionMode("move");
      setTouchPreviewCell(null);
      return;
    }
    setActionMode("parley");
    setTouchPreviewCell(null);
    setActionHint(t("sim:parley.modal_banner"));
  };

  const handleRespondAiDuelChallenge = (accept: boolean) => {
    if (!battle?.pendingAiDuelChallenge) return;
    onMutateState((draft) => {
      const res = respondToAiDuelChallenge(draft, accept, undefined, defaultNarrativeProvider);
      playCue(accept ? "blade_clash" : "wood_clack");
      setActionHint(res.message);
      return { notice: res.message || null };
    });
  };

  const handleDuelCutIn = () => {
    if (!battle) return;
    onMutateState((draft) => {
      const res = triggerBattleDuelCutIn(
        draft,
        { allowDecline: true },
        undefined,
        defaultNarrativeProvider
      );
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

  const unactedCount = playerUnits.filter((u) => !u.acted || u.moveBudget > 0).length;

  const handleEndTurn = () => {
    if (!battle || battle.outcome !== "ongoing" || isAiAnimating) return;
    if (unactedCount > 0 && !confirmEndTurn) {
      playCue("wood_clack");
      setConfirmEndTurn(true);
      setConfirmRetreat(false);
      setActionHint(t("battleView.hints.confirmEndTurnWarn", { count: unactedCount }));
      return;
    }
    setConfirmEndTurn(false);
    setConfirmRetreat(false);
    setTouchPreviewCell(null);
    for (const tid of aiTimersRef.current) {
      window.clearTimeout(tid);
    }
    aiTimersRef.current = [];

    onMutateState((draft) => {
      const endRes = endBattlePlayerTurn(draft);
      if (endRes.outcome === "ongoing") {
        const aiRes = stepBattleAiTurn(draft);
        const actions = (aiRes.aiActions ?? []).filter((a) => a.kind === "attack" || a.kind === "ram");
        if (actions.length > 0) {
          setIsAiAnimating(true);
          setActionHint(t("battleView.hints.aiTurnReplay"));
          actions.forEach((act, idx) => {
            const tid = window.setTimeout(() => {
              playCue(act.kind === "ram" ? "siege_ram" : "blade_clash");
              triggerCombatStrike(juiceRef.current, {
                attackerId: act.unitId,
                targetId: act.targetId,
                fromX: act.fromX,
                fromY: act.fromY,
                toX: act.toX,
                toY: act.toY,
                beamColor: act.kind === "ram" ? "#d97706" : "#dc2626",
                shakePx: act.damage >= 120 ? 8 : 5,
                floatingText: act.damage > 0 ? `-${act.damage}` : undefined,
                floatingColor: "#ff7a68",
                floatingScale: 1.12,
              });
              spawnInkSplash(
                splashesRef.current,
                act.toX,
                act.toY,
                act.kind === "ram" ? "collapse" : "slash"
              );
            }, idx * 240);
            aiTimersRef.current.push(tid);
          });
          const endTid = window.setTimeout(() => {
            setIsAiAnimating(false);
            setActionHint(aiRes.message);
          }, actions.length * 240 + 180);
          aiTimersRef.current.push(endTid);
        } else {
          playCue(aiRes.outcome === "ongoing" ? "war_drum" : "seal_stamp");
          setActionHint(aiRes.message);
        }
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
      playCue(res.playerWon ? "gong_victory" : "xiao_defeat");
      return {
        notice: res.summary,
        outcome: draft.pendingEvent || draft.endgameResult ? null : res,
      };
    });
  };
  battleCompleteRef.current = handleCompleteBattle;

  const isSummer = state.season === "summer";
  const enemyCmdStatus = battle
    ? battle.playerTeam === "attacker"
      ? battle.defenderCommanderStatus
      : battle.attackerCommanderStatus
    : "active";
  const isSummaryOnly = !battle && Boolean(outcomeSummary);

  return (
    <div
      className="ir-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={t("battleView.header.title", {
        location: locName,
        attacker: atkOrgName,
        defender: defOrgName,
      })}
      data-testid="battle-view-modal"
      style={{ zIndex: 55 }}
    >
      <div
        className="ir-woodblock-panel"
        style={
          isSummaryOnly
            ? {
                position: "relative",
                width: "min(860px, 95vw)",
                maxHeight: "92vh",
                display: "flex",
                flexDirection: "column",
                overflow: "hidden",
              }
            : {
                position: "relative",
                width: "min(1260px, 98vw)",
                height: "min(94vh, 880px)",
                display: "flex",
                flexDirection: "column",
                overflow: "hidden",
              }
        }
      >
        <BattleHeaderBar
          state={state}
          battle={battle}
          outcomeSummary={outcomeSummary}
          locName={locName}
          atkOrgName={atkOrgName}
          defOrgName={defOrgName}
          isSummer={isSummer}
          enemyCmdStatus={enemyCmdStatus}
          showGuide={showGuide}
          onToggleGuide={() => setShowGuide((prev) => !prev)}
        />

        {/* Post-Completion Summary Screen */}
        {!battle && outcomeSummary ? (
          <BattleOutcomeSummaryPanel
            state={state}
            outcomeSummary={outcomeSummary}
            locName={locName}
            atkOrgName={atkOrgName}
            defOrgName={defOrgName}
            onDismissSummary={onDismissSummary}
          />
        ) : battle ? (
          <div className="ir-battle-body-grid">
            <BattleUnitsSidebar
              state={state}
              playerUnits={playerUnits}
              enemyUnits={enemyUnits}
              activeUnit={activeUnit}
              recognitionOffers={recognitionOffers}
              selectedCell={selectedCell}
              onSelectUnit={setSelectedUnitId}
              onHoverCell={setHoveredCell}
              onFocusEnemyCell={(cell) => {
                setSelectedCell(cell);
                setTouchPreviewCell(cell);
              }}
              onSetActionHint={setActionHint}
              onMutateState={onMutateState}
            />

            {/* Center Column: 14x10 Battlefield Canvas + Action Toolbar + Advisor Preview */}
            <main
              className="ir-battle-center-col"
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 8,
                minHeight: 0,
                overflow: "hidden",
              }}
            >
              <BattleCommandToolbar
                state={state}
                battle={battle}
                activeUnit={activeUnit}
                playerUnits={playerUnits}
                actionMode={actionMode}
                isAiAnimating={isAiAnimating}
                isTouchEnv={isTouchEnv}
                playerSp={playerSp}
                canAffordFire={canAffordFire}
                canAffordOpenGate={canAffordOpenGate}
                canAffordDuelCutIn={canAffordDuelCutIn}
                canCastAmbushNow={canCastAmbushNow}
                canCastHalfFordNow={canCastHalfFordNow}
                canCastSupplyRaidNow={canCastSupplyRaidNow}
                availableTacticsCount={availableTacticsCount}
                isTacticsDrawerExpanded={isTacticsDrawerExpanded}
                enemyCmdStatus={enemyCmdStatus}
                showAdvisorPreview={showAdvisorPreview}
                prediction={prediction}
                confirmRetreat={confirmRetreat}
                confirmEndTurn={confirmEndTurn}
                unactedCount={unactedCount}
                onSetActionMode={setActionMode}
                onToggleTacticsDrawer={() => setTacticsDrawerOpen((v) => !v)}
                onOpenGateFromInside={handleOpenGateFromInside}
                onCastForestAmbush={handleCastForestAmbush}
                onCastHalfFord={handleCastHalfFord}
                onCastSupplyRaid={handleCastSupplyRaid}
                onDuelCutIn={handleDuelCutIn}
                onToggleAdvisorPreview={() => setShowAdvisorPreview((v) => !v)}
                onAutoResolve={handleAutoResolve}
                onRetreatBattle={handleRetreatBattle}
                onCycleNextUnit={() => cycleReadyUnit(1)}
                onEndTurn={handleEndTurn}
                unlockedFormations={unlockedFormations}
                currentFormation={currentFormation}
                enemyFormation={enemyFormation}
                formationCounterTag={formationCounterTag}
                formationSwitchedThisTurn={Boolean(battle.formationSwitchedThisTurn)}
                onSwitchFormation={handleSwitchFormation}
                canParleyNow={parleyStatus.canParley}
                parleyDisabledReason={parleyStatus.reason}
                onParleyCutIn={handleToggleParleyMode}
              />

              {/* 14x10 Battlefield Canvas */}
              <div
                className="ir-tactical-canvas-box"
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
                  className="ir-tactical-canvas"
                  style={{ width: "100%", height: "100%", display: "block", cursor: "pointer" }}
                  onPointerMove={handleCanvasPointerMove}
                  onPointerDown={handleCanvasPointerDown}
                  onPointerUp={handleCanvasClick}
                  onPointerCancel={(e) => {
                    pointersRef.current.delete(e.pointerId);
                    if (pointersRef.current.size < 2) pinchRef.current = null;
                    dragPanRef.current.dragging = false;
                  }}
                  data-testid="battle-tactical-canvas"
                />

                {/* Floating Tactical Camera Zoom Toggle (1x Fit <-> 1.5x Focus) */}
                <div className="ir-battle-camera-bar">
                  <button
                    type="button"
                    className={`ir-battle-camera-chip ${isCameraZoomed ? "active" : ""}`}
                    onClick={handleToggleCameraZoom}
                    data-testid="battle-camera-zoom-btn"
                  >
                    {isCameraZoomed ? t("battleView.camera.overview") : t("battleView.camera.focus")}
                  </button>
                </div>

                {/* Floating One-Tap Touch Confirmation Bar over Board Bottom */}
                {touchPreviewAction && touchPreviewCell && battle.outcome === "ongoing" && (
                  <div className="ir-battle-touch-confirm-bar" data-testid="battle-touch-confirm-bar">
                    <SealStampButton
                      label={touchPreviewAction.label}
                      onClick={() => {
                        const target = touchPreviewCell;
                        setTouchPreviewCell(null);
                        commitBattleCellAction(target);
                      }}
                      testId="battle-touch-confirm-btn"
                    />
                    <button
                      type="button"
                      className="ir-ink-btn ir-battle-touch-cancel"
                      onClick={() => {
                        playCue("bamboo_tick");
                        setTouchPreviewCell(null);
                      }}
                      data-testid="battle-touch-cancel-btn"
                    >
                      {t("battleView.touchConfirm.cancel")}
                    </button>
                  </div>
                )}

                {clashBanner && (
                  <div
                    key={clashBanner.id}
                    className={`ir-clash-banner ${clashBanner.tone === "crimson" ? "crimson" : ""}`}
                    aria-hidden="true"
                  >
                    {clashBanner.text}
                  </div>
                )}

                {battleForecast && <BattleForecastOverlay battleForecast={battleForecast} />}

                {battle.outcome !== "ongoing" && (
                  <BattleCompleteOverlay
                    battle={battle}
                    onCompleteBattle={handleCompleteBattle}
                  />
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
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 10,
                }}
              >
                <span data-testid="battle-cell-inspect">
                  {inspectedInfo
                    ? inspectedInfo.summary
                    : isTouchEnv
                    ? t("battleView.hints.hoverInspectTouch")
                    : t("battleView.hints.hoverInspectDefault")}
                </span>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  {actionMode === "fire" && fireTargetCell && (
                    <span
                      className="ir-battle-fire-spread-hint"
                      data-testid="battle-fire-spread-hint"
                    >
                      {t("battleView.firePreview.windSpreadHint", {
                        count: fireSplashCells.length,
                      })}
                    </span>
                  )}
                  {actionHint && <span style={{ color: "#8F221D", fontWeight: 600 }}>{actionHint}</span>}
                </span>
              </div>
            </main>

            <BattleCombatLogSidebar battle={battle} />
          </div>
        ) : null}

        {battle && showGuide && (
          <BattleGuideModal onCloseGuide={() => setShowGuide(false)} />
        )}

        {battle &&
          battle.outcome === "ongoing" &&
          battle.pendingAiDuelChallenge &&
          !state.pendingDuel && (
            <BattleAiDuelChallengeModal
              state={state}
              battle={battle}
              challenge={battle.pendingAiDuelChallenge}
              onRespond={handleRespondAiDuelChallenge}
            />
          )}
      </div>
    </div>
  );
};
