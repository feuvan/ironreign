import React, { useEffect, useMemo, useRef, useState } from "react";
import { playCue } from "../../audio/pentatonicSynth";
import { useTranslation } from "../../i18n";
import { getSceneArtUrl } from "../../ink/artAssets";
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
  BATTLE_GRID_HEIGHT,
  BATTLE_GRID_WIDTH,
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
  previewBattleAttack,
  ramGate,
  resolveBattleRecognition,
  retreatBattle,
  stepBattleAiTurn,
  triggerBattleDuelCutIn,
  type BattleOutcome,
  type BattleUnit,
} from "../../sim/battle";
import { defaultNarrativeProvider } from "../../sim/narrative";
import { DeterministicRNG } from "../../sim/rng";
import { shallowPatchWorldState } from "../../sim/stateStore";
import type { SimHooks, WorldState } from "../../sim/types";
import { PortraitCanvas } from "./PortraitCanvas";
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

/** QA-030: exact Stratagem Point (SP) costs surfaced on the command buttons. */
const FIRE_ATTACK_SP_COST = 20;
const OPEN_GATE_SP_COST = 25;
const DUEL_CUTIN_SP_COST = 10;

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

function manhattan(ax: number, ay: number, bx: number, by: number): number {
  return Math.abs(ax - bx) + Math.abs(ay - by);
}

export const BattleView: React.FC<BattleViewProps> = ({
  state,
  simHooks,
  outcomeSummary,
  onMutateState,
  onDismissSummary,
}) => {
  const { t } = useTranslation(["combat", "common", "city"]);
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
  const [clashBanner, setClashBanner] = useState<{ id: number; text: string; tone?: "gold" | "crimson" } | null>(null);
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

  const validTargetCells = useMemo(() => {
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
      if (activeUnit.acted || (activeUnit.fireCooldownTurns ?? 0) > 0) return [];
      // QA-030: never highlight fire targets the player cannot afford.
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

  const targetHighlightTone: "crimson" | "gold" =
    actionMode === "ram" || actionMode === "ladder" ? "gold" : "crimson";

  const touchPreviewAction = useMemo((): {
    tone: "move" | "attack" | "gold";
    label: string;
  } | null => {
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
      const atkRange = state.troopTypes[activeUnit.troopType]?.range ?? 1;
      const enemyOnTile = enemyUnits.find((u) => !u.hidden && u.x === cx && u.y === cy);
      if (
        enemyOnTile &&
        !activeUnit.acted &&
        manhattan(activeUnit.x, activeUnit.y, cx, cy) <= atkRange
      ) {
        return { tone: "attack", label: t("battleView.touchConfirm.attack") };
      }
      if (
        actionMode === "move" &&
        validMoveCells.some((c) => c.x === cx && c.y === cy)
      ) {
        return {
          tone: "move",
          label: t("battleView.touchConfirm.move", { x: cx + 1, y: cy + 1 }),
        };
      }
    } else if (
      actionMode === "fire" &&
      validTargetCells.some((c) => c.x === cx && c.y === cy)
    ) {
      return { tone: "attack", label: t("battleView.touchConfirm.fire") };
    } else if (
      actionMode === "ram" &&
      validTargetCells.some((c) => c.x === cx && c.y === cy)
    ) {
      return { tone: "gold", label: t("battleView.touchConfirm.ram") };
    } else if (
      actionMode === "ladder" &&
      validTargetCells.some((c) => c.x === cx && c.y === cy)
    ) {
      return { tone: "gold", label: t("battleView.touchConfirm.ladder") };
    }
    return null;
  }, [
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
  ]);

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
    activeUnitId: activeUnit?.id ?? null,
    reducedMotion,
  };

  const canvasBoundsRef = useRef<{ width: number; height: number }>({ width: 880, height: 560 });

  // Canvas animation loop (stable single RAF — never restarts on cell hover).
  // QA-035: fully paused while a Duel Cut-In covers the board or the tab is hidden.
  const battleActive = Boolean(battle);
  const duelOverlayActive = Boolean(state.pendingDuel);
  useEffect(() => {
    if (!battleActive || duelOverlayActive) return;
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
  }, [battleActive, duelOverlayActive]);

  const inspectedInfo = useMemo(() => {
    if (!battle) return null;
    const c = hoveredCell ?? selectedCell;
    if (!c) return null;
    return inspectBattleCell(state, battle, c.x, c.y);
  }, [state, battle, hoveredCell, selectedCell]);

  // Live tactical attack forecast driven by sim-exact previewBattleAttack()
  const battleForecast = useMemo(() => {
    if (!battle || !activeUnit || battle.outcome !== "ongoing" || battle.awaitingDuelCutIn) return null;
    if (battle.activeTeam !== battle.playerTeam || activeUnit.acted) return null;
    if (actionMode !== "move" && actionMode !== "attack") return null;
    const inspectCell = hoveredCell ?? touchPreviewCell ?? selectedCell;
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
        text: t("battleView.forecast.counterTag", {
          attacker: atkDef.name,
          defender: defDef?.name ?? t("battleView.fallback.enemyUnit"),
        }),
        tone: "good",
      });
    } else if (atkDef?.weakAgainst.includes(target.troopType)) {
      tags.push({ text: t("battleView.forecast.weakTag"), tone: "bad" });
    }
    if (preview.hasChargeBonus) tags.push({ text: t("battleView.forecast.plainChargeTag"), tone: "good" });
    if (preview.hasRiverBonus) tags.push({ text: t("battleView.forecast.halfCrossingTag"), tone: "good" });
    if (preview.hasConfusionBonus) tags.push({ text: t("battleView.forecast.confusedTag"), tone: "good" });
    if (preview.hasHighGroundCover) tags.push({ text: t("battleView.forecast.highGroundTag"), tone: "bad" });
    if (preview.counterDamage > 0) {
      tags.push({
        text: t("battleView.forecast.counterLossTag", { loss: preview.counterDamage }),
        tone: "bad",
      });
    } else {
      tags.push({ text: t("battleView.forecast.noCounterTag"), tone: "good" });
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
  }, [state, battle, activeUnit, actionMode, hoveredCell, touchPreviewCell, selectedCell, enemyUnits, t]);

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

  // QA-030: exit fire targeting as soon as SP drops below the Fire Attack cost.
  const fireSpNow = battle?.stratagemPoints?.[battle.playerTeam] ?? 0;
  useEffect(() => {
    if (actionMode === "fire" && fireSpNow < FIRE_ATTACK_SP_COST) {
      setActionMode("move");
    }
  }, [actionMode, fireSpNow]);

  useEffect(() => {
    if (!battle && !outcomeSummary) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      // QA-029: let the browser natively click the focused control on Space/Enter.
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
      if (!battle || battle.awaitingDuelCutIn) return;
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
        // QA-029: only hijack Tab while focus rests on the board; otherwise allow normal
        // focus traversal through the command buttons.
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
  }, [battle, outcomeSummary, isAiAnimating, onDismissSummary]);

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
    // QA-035: skip React re-renders for micro-movements inside the same grid cell.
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
    if (battle.outcome !== "ongoing" || battle.awaitingDuelCutIn) return;
    if (isAiAnimating || battle.activeTeam !== battle.playerTeam) return;

    if (actionMode === "move") {
      // Smart Click-to-Attack: clicking an enemy in attack range directly strikes without switching modes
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
    setConfirmEndTurn(false);
    setConfirmRetreat(false);
    setSelectedCell(cell);

    if (battle.outcome !== "ongoing" || battle.awaitingDuelCutIn) return;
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

  const playerSp = battle?.stratagemPoints?.[battle.playerTeam] ?? 0;
  const canAffordFire = playerSp >= FIRE_ATTACK_SP_COST;
  const canAffordOpenGate = playerSp >= OPEN_GATE_SP_COST;
  const canAffordDuelCutIn = playerSp >= DUEL_CUTIN_SP_COST;
  const spShortTitle = (cost: number) =>
    t("battleView.toolbar.spInsufficient", { cost, sp: playerSp });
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

  const summaryAttackerLeader = useMemo(() => {
    if (!outcomeSummary) return undefined;
    const org = state.organizations[outcomeSummary.attackerOrgId];
    if (org?.leaderId && state.characters[org.leaderId]) {
      return state.characters[org.leaderId];
    }
    const player = state.characters[state.playerCharId];
    if (player && player.orgId === outcomeSummary.attackerOrgId) return player;
    return player;
  }, [outcomeSummary, state.organizations, state.characters, state.playerCharId]);

  const summaryDefenderLeader = useMemo(() => {
    if (!outcomeSummary) return undefined;
    const org = state.organizations[outcomeSummary.defenderOrgId];
    if (org?.leaderId && state.characters[org.leaderId]) {
      return state.characters[org.leaderId];
    }
    const loc = state.locations[outcomeSummary.locationId];
    if (loc?.rulerCharId && state.characters[loc.rulerCharId]) {
      return state.characters[loc.rulerCharId];
    }
    return undefined;
  }, [outcomeSummary, state.organizations, state.locations, state.characters]);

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
        {/* Top Bar: Morale, Wind, Season, Gate HP, Commander Status */}
        <div className="ir-modal-header" style={{ flexWrap: "wrap", gap: 8 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <span
              className="ir-badge"
              style={{ borderColor: "#e67363", color: "#ffb2a6", fontWeight: 700 }}
            >
              {(battle?.isSiege ?? outcomeSummary?.isSiege)
                ? t("battleView.header.siegeBadge")
                : t("battleView.header.fieldBadge")}
            </span>
            <h2 className="ir-modal-title">
              {t("battleView.header.title", {
                location: locName,
                attacker: atkOrgName,
                defender: defOrgName,
              })}
            </h2>
            {battle && (
              <>
                <span className="ir-badge" data-testid="battle-turn-badge">
                  {t("battleView.header.turnBadge", {
                    turn: battle.turn,
                    maxTurns: battle.maxTurns ?? 20,
                  })}
                </span>
                <span
                  className="ir-badge"
                  style={{ borderColor: "#d99b56", color: "#f6cf92" }}
                  data-testid="battle-wind-badge"
                >
                  {t("battleView.header.windBadge", { wind: t(`shared.wind.${battle.windDir}`) })}
                </span>
                <span
                  className="ir-badge"
                  style={{ borderColor: "#c49a3e", color: "#f6df9e" }}
                  data-testid="battle-sp-badge"
                >
                  {t("battleView.header.spBadge", {
                    sp: battle.stratagemPoints?.[battle.playerTeam] ?? 0,
                  })}
                </span>
                {isSummer && (
                  <span
                    className="ir-badge"
                    style={{ borderColor: "#6caae0", color: "#b6deff" }}
                    data-testid="battle-summer-rain-badge"
                  >
                    {t("battleView.header.summerRainBadge")}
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
                  {t("battleView.header.attackerMorale", { morale: battle.attackerMorale })}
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
                  {t("battleView.header.defenderMorale", { morale: battle.defenderMorale })}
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
                  {battle.gateOpen
                    ? t("battleView.header.gateOpen")
                    : t("battleView.header.gateHp", { hp: battle.gateHp })}
                </span>
              )}

              <span className="ir-badge" data-testid="battle-commander-status">
                {t("battleView.header.enemyCommander", {
                  status: t(`shared.commanderStatus.${enemyCmdStatus}`),
                })}
              </span>

              <button
                type="button"
                className={`ir-tactical-help-btn ${showGuide ? "active" : ""}`}
                onClick={() => {
                  playCue("wood_clack");
                  setShowGuide((prev) => !prev);
                }}
                data-testid="battle-help-btn"
              >
                {t("battleView.guide.helpBtn")}
              </button>
            </div>
          )}
        </div>

        {/* Post-Completion Summary Screen */}
        {!battle && outcomeSummary ? (
          <div
            className="ir-modal-body ir-outcome-scroll-body"
            data-testid="battle-outcome-summary"
          >
            {/* Painted Atmospheric Battlefield Victory/Defeat Banner */}
            <div className="ir-outcome-hero-banner">
              <img
                src={getSceneArtUrl("battle_field")}
                alt=""
                aria-hidden="true"
                className="ir-outcome-hero-bg"
              />
              <div
                className={`ir-outcome-side ${
                  outcomeSummary.outcome !== "attacker_win" ? "defeated" : ""
                }`}
              >
                {summaryAttackerLeader && (
                  <PortraitCanvas character={summaryAttackerLeader} width={78} height={94} />
                )}
                <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                  <span className="ir-outcome-side-role">
                    {t("battleView.summary.attackerRole")}
                  </span>
                  <span className="ir-outcome-side-name">
                    {summaryAttackerLeader?.name ?? atkOrgName}
                  </span>
                  <span className="ir-outcome-side-org">{atkOrgName}</span>
                </div>
              </div>

              <div className="ir-outcome-center">
                <div
                  className={`ir-outcome-chop ${
                    outcomeSummary.playerWon ? "victory" : "defeat"
                  }`}
                  aria-hidden="true"
                >
                  {outcomeSummary.playerWon
                    ? t("battleView.summary.sealWin")
                    : t("battleView.summary.sealLose")}
                </div>
                <h3
                  className={`ir-outcome-title ${
                    outcomeSummary.playerWon ? "victory" : "defeat"
                  }`}
                >
                  {outcomeSummary.playerWon
                    ? t("battleView.summary.titleWin")
                    : t("battleView.summary.titleLose")}
                </h3>
                <div className="ir-outcome-meta">
                  {t("city:shared.dateYMD", {
                    year: state.year,
                    month: state.month,
                    day: state.day,
                  })}{" "}
                  · {locName}
                </div>
              </div>

              <div
                className={`ir-outcome-side ${
                  outcomeSummary.outcome === "attacker_win" ? "defeated" : ""
                }`}
              >
                {summaryDefenderLeader && (
                  <PortraitCanvas character={summaryDefenderLeader} width={78} height={94} />
                )}
                <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                  <span className="ir-outcome-side-role">
                    {t("battleView.summary.defenderRole")}
                  </span>
                  <span className="ir-outcome-side-name">
                    {summaryDefenderLeader?.name ?? defOrgName}
                  </span>
                  <span className="ir-outcome-side-org">{defOrgName}</span>
                </div>
              </div>
            </div>

            {/* Classical War Dispatch & Ledger Cards */}
            <div className="ir-outcome-content">
              <div
                className={`ir-outcome-dispatch ${outcomeSummary.playerWon ? "victory" : ""}`}
              >
                <div className="ir-outcome-dispatch-label">
                  {t("battleView.summary.dispatchHeading")}
                </div>
                <div>{outcomeSummary.summary}</div>
              </div>

              <div className="ir-outcome-stat-grid">
                <div className="ir-outcome-stat-card">
                  <span className="ir-outcome-stat-label">{atkOrgName}</span>
                  <span className="ir-outcome-stat-val">
                    {t("battleView.summary.attackerSurvivors", {
                      count: outcomeSummary.attackerRemainingTroops,
                    })}
                  </span>
                  <div className="ir-outcome-morale-bar">
                    <div
                      className="ir-outcome-morale-fill"
                      style={{
                        width: `${Math.max(0, Math.min(100, outcomeSummary.attackerMorale))}%`,
                        backgroundColor: "#3d86b8",
                      }}
                    />
                  </div>
                  <span className="ir-outcome-stat-label">
                    {t("battleView.summary.moraleLabel", {
                      morale: outcomeSummary.attackerMorale,
                    })}
                  </span>
                </div>

                <div className="ir-outcome-stat-card">
                  <span className="ir-outcome-stat-label">{defOrgName}</span>
                  <span className="ir-outcome-stat-val">
                    {t("battleView.summary.defenderSurvivors", {
                      count: outcomeSummary.defenderRemainingTroops,
                    })}
                  </span>
                  <div className="ir-outcome-morale-bar">
                    <div
                      className="ir-outcome-morale-fill"
                      style={{
                        width: `${Math.max(0, Math.min(100, outcomeSummary.defenderMorale))}%`,
                        backgroundColor: "#c94438",
                      }}
                    />
                  </div>
                  <span className="ir-outcome-stat-label">
                    {t("battleView.summary.moraleLabel", {
                      morale: outcomeSummary.defenderMorale,
                    })}
                  </span>
                </div>

                <div className="ir-outcome-stat-card">
                  <span className="ir-outcome-stat-label">
                    {outcomeSummary.isSiege
                      ? t("battleView.header.siegeBadge")
                      : t("battleView.header.fieldBadge")}
                  </span>
                  <span className="ir-outcome-stat-val">
                    {t("battleView.summary.turnsElapsed", {
                      turns: outcomeSummary.turnsElapsed,
                    })}
                  </span>
                  <span className="ir-outcome-stat-label">{locName}</span>
                </div>

                <div
                  className={`ir-outcome-stat-card ${
                    outcomeSummary.conquered ? "highlight" : "jade"
                  }`}
                >
                  <span className="ir-outcome-stat-label">
                    {t("battleView.summary.territoryLabel")}
                  </span>
                  <span
                    className="ir-outcome-stat-val"
                    style={{
                      color: outcomeSummary.conquered ? "#8F221D" : "#2D4C3E",
                    }}
                  >
                    {outcomeSummary.conquered
                      ? t("battleView.summary.conqueredBadge")
                      : t("battleView.summary.heldBadge")}
                  </span>
                  <span className="ir-outcome-stat-label">
                    {outcomeSummary.outcome === "attacker_win" ? atkOrgName : defOrgName}
                  </span>
                </div>
              </div>

              <div className="ir-outcome-footer">
                <SealStampButton
                  label={t("battleView.summary.dismissBtn")}
                  onClick={onDismissSummary}
                  testId="battle-dismiss-summary-btn"
                />
              </div>
            </div>
          </div>
        ) : battle ? (
          <div className="ir-battle-body-grid">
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
                  {t("battleView.sidebar.alliesTitle", { count: playerUnits.length })}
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
                          playCue("bamboo_tick");
                          setSelectedUnitId(u.id);
                        }}
                        data-testid={`battle-unit-${u.id}`}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", width: "100%" }}>
                          <strong>{u.name}</strong>
                          <span>{t("battleView.sidebar.troopCount", { count: u.troops })}</span>
                        </div>
                        <div style={{ fontSize: 11, opacity: 0.85 }}>
                          {t("battleView.sidebar.unitMeta", {
                            troop: troopDef?.name ?? u.troopType,
                            move: u.moveBudget,
                            maxMove: u.maxMove,
                            acted: u.acted
                              ? t("battleView.sidebar.statusActed")
                              : t("battleView.sidebar.statusReady"),
                          })}
                          {u.hidden ? t("battleView.sidebar.tagHidden") : ""}
                          {u.confusedTurns > 0 ? t("battleView.sidebar.tagConfused") : ""}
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
                    {t("battleView.sidebar.recognitionTitle")}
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
                          {t("battleView.sidebar.recStandDownBtn")}
                        </button>
                        {offer.recognition.action === "defect" && (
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
                            {t("battleView.sidebar.recDefectBtn")}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Enemy Summary (Interactive: click/hover to focus on board & preview counters) */}
              <div style={{ borderTop: "1px solid rgba(43,37,31,0.2)", paddingTop: 8 }}>
                <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 6 }}>
                  {t("battleView.sidebar.enemiesTitle", { count: enemyUnits.length })}
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  {enemyUnits.map((e) => {
                    const eDef = state.troopTypes[e.troopType];
                    const strongNames = (eDef?.strongAgainst ?? [])
                      .map((tt) => state.troopTypes[tt]?.name ?? tt)
                      .slice(0, 2)
                      .join("/");
                    const isFocused =
                      !e.hidden && selectedCell?.x === e.x && selectedCell?.y === e.y;
                    return (
                      <button
                        key={e.id}
                        type="button"
                        disabled={e.hidden}
                        className={`ir-battle-enemy-btn ${isFocused ? "active" : ""}`}
                        onMouseEnter={() => {
                          if (!e.hidden) setHoveredCell({ x: e.x, y: e.y });
                        }}
                        onMouseLeave={() => {
                          if (!e.hidden) setHoveredCell(null);
                        }}
                        onClick={() => {
                          if (e.hidden) return;
                          playCue("bamboo_tick");
                          setSelectedCell({ x: e.x, y: e.y });
                          setTouchPreviewCell({ x: e.x, y: e.y });
                        }}
                        data-testid={`battle-enemy-${e.id}`}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", width: "100%", fontWeight: 700 }}>
                          <span>
                            {e.hidden ? t("battleView.sidebar.hiddenEnemyName") : e.name}
                          </span>
                          <span>
                            {e.hidden
                              ? t("battleView.sidebar.hiddenEnemyTroops")
                              : t("battleView.sidebar.troopCount", { count: e.troops })}
                          </span>
                        </div>
                        {!e.hidden && (
                          <div style={{ display: "flex", justifyContent: "space-between", width: "100%", color: "#5B5146", gap: 4, flexWrap: "wrap" }}>
                            <span>
                              {t("battleView.sidebar.coords", { x: e.x + 1, y: e.y + 1 })}
                              {e.confusedTurns > 0 ? t("battleView.sidebar.tagConfused") : ""}
                              {e.onWall ? t("battleView.sidebar.tagOnWall") : ""}
                            </span>
                            {strongNames && (
                              <span style={{ color: "#8F221D", fontWeight: 600 }}>
                                {t("battleView.sidebar.countersShort", { targets: strongNames })}
                              </span>
                            )}
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            </aside>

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
              {/* Action Mode Toolbar */}
              <div
                className="ir-aged-card ir-battle-command-card"
                style={{
                  padding: "6px 8px",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 6,
                }}
              >
                <div className="ir-battle-primary-modes" style={{ display: "flex", gap: 5, flexWrap: "wrap", alignItems: "center" }}>
                  <button
                    type="button"
                    className={`ir-ink-btn ${actionMode === "move" ? "active" : ""}`}
                    disabled={battle.outcome !== "ongoing" || battle.awaitingDuelCutIn || isAiAnimating}
                    onClick={() => {
                      playCue("bamboo_tick");
                      setActionMode("move");
                    }}
                    data-testid="battle-mode-move"
                  >
                    <span className="ir-dock-kbd" style={{ marginLeft: 0, marginRight: 2 }} aria-hidden="true">1</span>
                    {t("battleView.toolbar.move")}
                  </button>
                  <button
                    type="button"
                    className={`ir-ink-btn ${actionMode === "attack" ? "active" : ""}`}
                    disabled={battle.outcome !== "ongoing" || battle.awaitingDuelCutIn || isAiAnimating}
                    onClick={() => {
                      playCue("bamboo_tick");
                      setActionMode("attack");
                    }}
                    data-testid="battle-mode-attack"
                  >
                    <span className="ir-dock-kbd" style={{ marginLeft: 0, marginRight: 2 }} aria-hidden="true">2</span>
                    {t("battleView.toolbar.attack")}
                  </button>
                  <button
                    type="button"
                    className={`ir-ink-btn ${actionMode === "fire" ? "active" : ""}`}
                    disabled={
                      battle.outcome !== "ongoing" ||
                      battle.awaitingDuelCutIn ||
                      isAiAnimating ||
                      !canAffordFire
                    }
                    title={!canAffordFire ? spShortTitle(FIRE_ATTACK_SP_COST) : undefined}
                    onClick={() => {
                      playCue("bamboo_tick");
                      setActionMode("fire");
                    }}
                    data-testid="battle-mode-fire"
                  >
                    <span className="ir-dock-kbd" style={{ marginLeft: 0, marginRight: 2 }} aria-hidden="true">3</span>
                    {t("battleView.toolbar.fireWithCost", { cost: FIRE_ATTACK_SP_COST })}
                  </button>

                  <button
                    type="button"
                    className={`ir-ink-btn ir-battle-tactics-toggle ${isTacticsDrawerExpanded ? "active" : ""} ${availableTacticsCount > 0 ? "has-ready" : ""}`}
                    disabled={battle.outcome !== "ongoing" || battle.awaitingDuelCutIn || isAiAnimating}
                    onClick={() => {
                      playCue("bamboo_tick");
                      setTacticsDrawerOpen((v) => !v);
                    }}
                    data-testid="battle-tactics-drawer-toggle"
                  >
                    {availableTacticsCount > 0
                      ? t("battleView.toolbar.tacticsDrawerCount", { count: availableTacticsCount })
                      : t("battleView.toolbar.tacticsDrawer")}
                    <span aria-hidden="true" style={{ fontSize: 10 }}>
                      {isTacticsDrawerExpanded ? "▴" : "▾"}
                    </span>
                  </button>

                  <div className={`ir-battle-tactics-drawer ${isTacticsDrawerExpanded ? "open" : ""}`}>
                    {battle.isSiege && (
                      <>
                        <button
                          type="button"
                          className={`ir-ink-btn ${actionMode === "ram" ? "active" : ""}`}
                          disabled={
                            battle.outcome !== "ongoing" ||
                            battle.gateOpen ||
                            battle.awaitingDuelCutIn ||
                            isAiAnimating ||
                            activeUnit?.troopType !== "sword_shield"
                          }
                          onClick={() => {
                            playCue("wood_clack");
                            setActionMode("ram");
                          }}
                          data-testid="battle-mode-ram"
                        >
                          <span className="ir-dock-kbd" style={{ marginLeft: 0, marginRight: 2 }} aria-hidden="true">4</span>
                          {t("battleView.toolbar.ram")}
                        </button>
                        <button
                          type="button"
                          className={`ir-ink-btn ${actionMode === "ladder" ? "active" : ""}`}
                          disabled={
                            battle.outcome !== "ongoing" ||
                            battle.awaitingDuelCutIn ||
                            isAiAnimating ||
                            activeUnit?.troopType !== "halberd"
                          }
                          onClick={() => {
                            playCue("wood_clack");
                            setActionMode("ladder");
                          }}
                          data-testid="battle-mode-ladder"
                        >
                          <span className="ir-dock-kbd" style={{ marginLeft: 0, marginRight: 2 }} aria-hidden="true">5</span>
                          {t("battleView.toolbar.ladder")}
                        </button>
                        <button
                          type="button"
                          className="ir-plaque-btn"
                          disabled={
                            battle.outcome !== "ongoing" ||
                            battle.gateOpen ||
                            battle.awaitingDuelCutIn ||
                            isAiAnimating ||
                            battle.activeTeam !== battle.playerTeam ||
                            activeUnit?.troopType !== "dead_squad" ||
                            activeUnit?.team !== "attacker" ||
                            Boolean(activeUnit?.acted) ||
                            !canAffordOpenGate
                          }
                          title={!canAffordOpenGate ? spShortTitle(OPEN_GATE_SP_COST) : undefined}
                          onClick={handleOpenGateFromInside}
                          data-testid="battle-open-gate-btn"
                        >
                          <span className="ir-dock-kbd" style={{ marginLeft: 0, marginRight: 2 }} aria-hidden="true">6</span>
                          {t("battleView.toolbar.openGateWithCost", { cost: OPEN_GATE_SP_COST })}
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className="ir-ink-btn"
                      disabled={!canCastAmbushNow}
                      title={t("battleSim.ambushNeedForest")}
                      onClick={handleCastForestAmbush}
                      data-testid="battle-strat-ambush-btn"
                    >
                      {t("battleView.toolbar.stratAmbush")}
                    </button>
                    <button
                      type="button"
                      className="ir-ink-btn"
                      disabled={!canCastHalfFordNow}
                      title={t("battleSim.halfFordNoTarget")}
                      onClick={handleCastHalfFord}
                      data-testid="battle-strat-halfford-btn"
                    >
                      {t("battleView.toolbar.stratHalfFord")}
                    </button>
                    <button
                      type="button"
                      className="ir-ink-btn"
                      disabled={!canCastSupplyRaidNow}
                      title={t("battleSim.supplyRaidNeedRaider")}
                      onClick={handleCastSupplyRaid}
                      data-testid="battle-strat-supply-btn"
                    >
                      {t("battleView.toolbar.stratSupplyRaid")}
                    </button>
                  </div>
                </div>

                <div className="ir-battle-exec-row" style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                  <button
                    type="button"
                    className="ir-plaque-btn"
                    style={{ borderColor: "#B8312A" }}
                    disabled={
                      battle.outcome !== "ongoing" ||
                      battle.awaitingDuelCutIn ||
                      Boolean(battle.duelCutInUsed) ||
                      isAiAnimating ||
                      enemyCmdStatus !== "active" ||
                      !canAffordDuelCutIn
                    }
                    title={
                      battle.duelCutInUsed
                        ? t("battleSim.duelAlreadyIssued")
                        : !canAffordDuelCutIn
                        ? spShortTitle(DUEL_CUTIN_SP_COST)
                        : undefined
                    }
                    onClick={handleDuelCutIn}
                    data-testid="battle-duel-cutin-btn"
                  >
                    {t("battleView.toolbar.duelCutInWithCost", { cost: DUEL_CUTIN_SP_COST })}
                  </button>
                  <button
                    type="button"
                    className={`ir-ink-btn ${showAdvisorPreview ? "active" : ""}`}
                    disabled={battle.outcome !== "ongoing" || battle.awaitingDuelCutIn || isAiAnimating}
                    onClick={() => {
                      playCue("wood_clack");
                      setShowAdvisorPreview((v) => !v);
                    }}
                    data-testid="battle-advisor-btn"
                  >
                    {t("battleView.toolbar.advisor")}
                  </button>
                  <button
                    type="button"
                    className="ir-ink-btn"
                    style={
                      confirmRetreat
                        ? { background: "#B8312A", color: "#fff8eb", borderColor: "#8F221D" }
                        : { borderColor: "rgba(184,49,42,0.5)", color: "#8F221D" }
                    }
                    disabled={
                      battle.outcome !== "ongoing" ||
                      battle.awaitingDuelCutIn ||
                      isAiAnimating ||
                      !canRetreatBattle(state)
                    }
                    title={!canRetreatBattle(state) ? t("battleView.toolbar.retreatStoryLocked") : undefined}
                    onClick={handleRetreatBattle}
                    data-testid={confirmRetreat ? "battle-retreat-confirm-btn" : "battle-retreat-btn"}
                  >
                    {confirmRetreat
                      ? t("battleView.toolbar.retreatConfirm")
                      : t("battleView.toolbar.retreatBtn")}
                  </button>
                  <button
                    type="button"
                    className="ir-ink-btn"
                    disabled={
                      battle.outcome !== "ongoing" ||
                      battle.awaitingDuelCutIn ||
                      isAiAnimating ||
                      unactedCount === 0
                    }
                    onClick={() => cycleReadyUnit(1)}
                    data-testid="battle-next-unit-btn"
                  >
                    {isTouchEnv
                      ? t("battleView.toolbar.nextUnitTouchBtn")
                      : t("battleView.toolbar.nextUnitBtn")}
                  </button>
                  <SealStampButton
                    label={
                      confirmEndTurn
                        ? t("battleView.toolbar.confirmEndTurn", { count: unactedCount })
                        : unactedCount > 0
                        ? t("battleView.toolbar.endTurnPending", { count: unactedCount })
                        : t("battleView.toolbar.endTurn")
                    }
                    disabled={battle.outcome !== "ongoing" || battle.awaitingDuelCutIn || isAiAnimating}
                    onClick={handleEndTurn}
                    testId="battle-end-turn-btn"
                  />
                </div>
              </div>

              {/* Advisor Auto-Resolve Drawer */}
              {showAdvisorPreview && prediction && battle.outcome === "ongoing" && (
                <div
                  className="ir-woodblock-panel ir-battle-advisor-drawer"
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
                      {t("battleView.advisor.estMorale", {
                        attacker: prediction.estimatedAttackerMorale,
                        defender: prediction.estimatedDefenderMorale,
                      })}
                    </div>
                  </div>
                  <SealStampButton
                    label={t("battleView.advisor.autoResolveBtn")}
                    onClick={handleAutoResolve}
                    testId="battle-auto-resolve-btn"
                  />
                </div>
              )}

              {/* Live 4-Step Tactical Command Strip + Inline Troop Counter Reference */}
              <div className="ir-tactical-stepper" data-testid="battle-tactical-stepper">
                <span className={`ir-tactical-step-pill ${!activeUnit ? "active" : ""}`}>
                  {t("battleView.guide.step1Short")}
                </span>
                <span className="ir-tactical-step-sep">→</span>
                <span
                  className={`ir-tactical-step-pill ${
                    Boolean(activeUnit) &&
                    !activeUnit?.acted &&
                    (actionMode === "move" || actionMode === "attack")
                      ? "active"
                      : ""
                  }`}
                >
                  {t("battleView.guide.step2Short")}
                </span>
                <span className="ir-tactical-step-sep">→</span>
                <span
                  className={`ir-tactical-step-pill ${
                    actionMode === "ram" || actionMode === "ladder" || actionMode === "fire"
                      ? "active"
                      : ""
                  }`}
                >
                  {t("battleView.guide.step3Short")}
                </span>
                <span className="ir-tactical-step-sep">→</span>
                <span
                  className={`ir-tactical-step-pill ${
                    playerUnits.length > 0 && playerUnits.every((u) => u.acted) ? "active" : ""
                  }`}
                >
                  {t("battleView.guide.step4Short")}
                </span>
                <span className="ir-battle-counter-inline" aria-hidden="true">
                  {t("battleView.guide.counters")}
                </span>
              </div>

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

                {battleForecast && (
                  <div
                    className="ir-tactical-forecast"
                    style={
                      battleForecast.targetX < 7
                        ? { left: "auto", right: 10 }
                        : { left: 10, right: "auto" }
                    }
                    data-testid="battle-damage-forecast"
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <strong style={{ color: "#f2cf84" }}>{battleForecast.attackerName}</strong>
                      <span>→ {battleForecast.targetName}</span>
                    </div>
                    <div style={{ marginTop: 2 }}>
                      {t("battleView.forecast.estLossLabel")}
                      <strong style={{ color: "#ff8c78", fontSize: 13.5 }}>
                        {t("battleView.forecast.estLossRange", {
                          min: battleForecast.minLoss,
                          max: battleForecast.maxLoss,
                        })}
                      </strong>
                      {battleForecast.willWipe ? (
                        <span style={{ marginLeft: 6, color: "#ffdf78", fontWeight: 800 }}>
                          {t("battleView.forecast.willWipe")}
                        </span>
                      ) : (
                        <span style={{ marginLeft: 6, color: "rgba(235,222,198,0.8)" }}>
                          {t("battleView.forecast.remaining", {
                            left: Math.max(0, battleForecast.targetTroops - battleForecast.estLoss),
                          })}
                        </span>
                      )}
                    </div>
                    {battleForecast.tags.length > 0 && (
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 3 }}>
                        {battleForecast.tags.map((tag, idx) => (
                          <span
                            key={idx}
                            style={{
                              fontSize: 10.5,
                              fontWeight: 700,
                              color: tag.tone === "good" ? "#96e0b4" : "#ff9a88",
                            }}
                          >
                            {tag.text}
                          </span>
                        ))}
                      </div>
                    )}
                    <div style={{ fontSize: 10.5, color: "rgba(235,222,198,0.7)", marginTop: 2 }}>
                      {t("battleView.forecast.clickToAttack")}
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
                        {battle.outcome === "attacker_win"
                          ? t("battleView.completeOverlay.attackerWin")
                          : t("battleView.completeOverlay.defenderWin")}
                      </strong>
                      <div style={{ fontSize: 13, color: "#4E463D", marginTop: 3 }}>
                        {t("battleView.completeOverlay.desc")}
                      </div>
                    </div>
                    <SealStampButton
                      label={t("battleView.completeOverlay.concludeBtn")}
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
                  {inspectedInfo
                    ? inspectedInfo.summary
                    : isTouchEnv
                    ? t("battleView.hints.hoverInspectTouch")
                    : t("battleView.hints.hoverInspectDefault")}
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
                {t("battleView.log.title")}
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

        {battle && showGuide && (
          <div
            className="ir-tactical-guide-backdrop"
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                playCue("wood_clack");
                setShowGuide(false);
              }
            }}
          >
            <div className="ir-tactical-guide-card" data-testid="battle-guide-card">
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
                  {t("battleView.guide.modalTitle")}
                </strong>
                <button
                  type="button"
                  className="ir-seal-btn"
                  style={{ padding: "4px 12px", fontSize: 12 }}
                  onClick={() => {
                    playCue("wood_clack");
                    setShowGuide(false);
                  }}
                  data-testid="battle-guide-close-btn"
                >
                  {t("battleView.guide.closeBtn")}
                </button>
              </div>
              <div className="ir-tactical-guide-grid">
                <div className="ir-tactical-guide-item">
                  <strong>{t("battleView.guide.step1Title")}</strong>
                  {t("battleView.guide.step1Desc")}
                </div>
                <div className="ir-tactical-guide-item">
                  <strong>{t("battleView.guide.step2Title")}</strong>
                  {t("battleView.guide.step2Desc")}
                </div>
                <div className="ir-tactical-guide-item">
                  <strong>{t("battleView.guide.step3Title")}</strong>
                  {t("battleView.guide.step3Desc")}
                </div>
                <div className="ir-tactical-guide-item">
                  <strong>{t("battleView.guide.step4Title")}</strong>
                  {t("battleView.guide.step4Desc")}
                </div>
              </div>
              <div className="ir-tactical-legend-row">
                <span className="ir-legend-chip">
                  <span className="ir-legend-swatch" style={{ backgroundColor: "#3b82c4" }} />
                  {t("battleView.guide.legendBlue")}
                </span>
                <span className="ir-legend-chip">
                  <span className="ir-legend-swatch" style={{ backgroundColor: "#c83b2e" }} />
                  {t("battleView.guide.legendRed")}
                </span>
                <span className="ir-legend-chip">
                  <span className="ir-legend-swatch" style={{ backgroundColor: "#d49b2f" }} />
                  {t("battleView.guide.legendGold")}
                </span>
              </div>
              <div style={{ fontSize: 11.5, color: "#5b4f41", fontWeight: 600 }}>
                {t("battleView.guide.counters")}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
