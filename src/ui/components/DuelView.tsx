// Romance of the Three Kingdoms IX (三国志9) style Ink-Wash Personal Duel View.
// Pure presentation shell: delegates all combat simulation to src/sim/duel.ts
// and renders the side-by-side kinetic arena via src/ink/duelArenaCanvas.ts.

import React, { useEffect, useMemo, useRef, useState } from "react";
import { playCue } from "../../audio/pentatonicSynth";
import { useTranslation } from "../../i18n";
import { getPortraitArtImage, getSceneArtUrl, onArtAssetLoaded } from "../../ink/artAssets";
import {
  createSan9ArenaAnimState,
  getDuelPortraitAccent,
  renderSan9DuelArena,
  sharesDuelPortrait,
  stepSan9ArenaAnim,
  triggerSan9ExchangeVfx,
} from "../../ink/duelArenaCanvas";
import {
  getTactilePreferences,
  subscribeTactilePreferences,
  triggerHaptic,
} from "../../platform/tactile";
import {
  applyDuelFateChoice,
  completeDuel,
  ensureSan9State,
  fastResolveSan9Duel,
  getActiveDuel,
  getSan9EnemyTell,
  getSan9FinisherOptions,
  queueDuelFinisher,
  resolveDuelBout,
  setDuelPolicy,
  type DuelBoutResult,
  type DuelFateChoice,
  type DuelMode,
  type DuelOutcome,
  type DuelPolicy,
} from "../../sim/duel";
import { isCharacterOrgSovereign } from "../../sim/honorifics";
import { defaultNarrativeProvider } from "../../sim/narrative";
import type { Character, SimHooks, WorldState } from "../../sim/types";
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

const POLICIES: ReadonlyArray<{
  id: DuelPolicy;
  hotkey: string;
  accent: string;
}> = [
  { id: "aggressive", hotkey: "1", accent: "#c73d33" },
  { id: "defensive", hotkey: "2", accent: "#2f8a6e" },
  { id: "focus", hotkey: "3", accent: "#cfa142" },
  { id: "feint", hotkey: "4", accent: "#8d65d6" },
];

/**
 * QA-029: Space/Enter must activate the focused control (native click) instead of being
 * hijacked as a global "run bout" hotkey when keyboard focus sits on an interactive element.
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

const DUEL_MODES: ReadonlySet<DuelMode> = new Set([
  "duel",
  "brawl",
  "escort_vip",
  "night_raid",
]);

export const DuelView: React.FC<DuelViewProps> = ({
  state,
  simHooks,
  outcomeSummary,
  onMutateState,
  onDismissSummary,
}) => {
  const { t } = useTranslation(["combat", "common", "city"]);
  const duel = getActiveDuel(state);
  const san9 = duel ? ensureSan9State(duel) : null;

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const duelLogPanelRef = useRef<HTMLElement | null>(null);
  const animRef = useRef(createSan9ArenaAnimState());
  const vfxTimersRef = useRef<number[]>([]);
  const [, setArtTick] = useState(0);

  const [autoClash, setAutoClash] = useState(false);
  const [animSpeed2x, setAnimSpeed2x] = useState(false);
  const [isAnimatingBout, setIsAnimatingBout] = useState(false);
  const [displayVitals, setDisplayVitals] = useState<{
    playerHp: number;
    enemyHp: number;
    playerSpirit: number;
    enemySpirit: number;
  } | null>(null);
  const [showGuide, setShowGuide] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(
    () => getTactilePreferences().reducedMotion
  );
  useEffect(() => {
    return subscribeTactilePreferences((prefs) => {
      setReducedMotion(prefs.reducedMotion);
    });
  }, []);

  const playerUnit = duel?.units.find((u) => u.isPlayer) ?? null;
  const activeEnemyUnit = useMemo(() => {
    if (!duel || !san9) return null;
    return (
      duel.units.find((u) => u.id === san9.activeEnemyUnitId && u.team === "enemy") ??
      duel.units.find((u) => u.team === "enemy" && u.alive) ??
      duel.units.find((u) => u.team === "enemy") ??
      null
    );
  }, [duel, san9]);

  const playerChar: Character | undefined =
    (playerUnit?.charId ? state.characters[playerUnit.charId] : undefined) ??
    state.characters[state.playerCharId];
  const enemyChar: Character | undefined = activeEnemyUnit?.charId
    ? state.characters[activeEnemyUnit.charId]
    : undefined;

  const finisherOptions = useMemo(() => (duel ? getSan9FinisherOptions(state) : []), [state, duel]);

  const isBattleCutIn = Boolean(
    state.pendingBattle &&
      state.pendingBattle.awaitingDuelCutIn === true &&
      state.pendingBattle.outcome === "ongoing"
  );

  // Re-render canvas cleanly once portraits / arena art finish decoding
  useEffect(() => {
    return onArtAssetLoaded(() => setArtTick((n) => n + 1));
  }, []);

  // Cleanup scheduled VFX timers on unmount
  useEffect(() => {
    return () => {
      for (const id of vfxTimersRef.current) {
        window.clearTimeout(id);
      }
      vfxTimersRef.current = [];
    };
  }, []);

  // Stop auto-clash as soon as duel concludes
  useEffect(() => {
    if (!duel || duel.outcome !== "ongoing") {
      setAutoClash(false);
    }
  }, [duel?.outcome]);

  // Ref snapshot so the RAF loop runs smoothly without resetting on every React render
  const renderDataRef = useRef<{
    mode: DuelMode;
    isBattleCutIn: boolean;
    playerName: string;
    enemyName: string;
    playerPolicy: DuelPolicy;
    enemyPolicy: DuelPolicy;
    playerPolicyLabel: string;
    enemyPolicyLabel: string;
    momentumPlayerLabel: string;
    momentumEnemyLabel: string;
    playerImg: HTMLImageElement | null;
    enemyImg: HTMLImageElement | null;
    playerTint: string | null;
    enemyTint: string | null;
    momentum: number;
    bout: number;
    playerHpRatio: number;
    enemyHpRatio: number;
    reducedMotion: boolean;
  } | null>(null);

  if (duel && san9) {
    const curPlayerHp = displayVitals ? displayVitals.playerHp : playerUnit?.hp ?? 0;
    const curEnemyHp = displayVitals ? displayVitals.enemyHp : activeEnemyUnit?.hp ?? 0;
    renderDataRef.current = {
      mode: duel.mode,
      isBattleCutIn,
      playerName: playerUnit?.name ?? playerChar?.name ?? t("duelSim.fallbackPlayer"),
      enemyName: activeEnemyUnit?.name ?? enemyChar?.name ?? t("duelSim.fallbackEnemy"),
      playerPolicy: san9.playerPolicy,
      enemyPolicy: san9.enemyPolicy,
      playerPolicyLabel: t(`duelView.policies.${san9.playerPolicy}.short`),
      enemyPolicyLabel: t(`duelView.policies.${san9.enemyPolicy}.short`),
      momentumPlayerLabel: t("duelView.san9.momentumPlayer"),
      momentumEnemyLabel: t("duelView.san9.momentumEnemy"),
      playerImg: playerChar ? getPortraitArtImage(playerChar) : null,
      enemyImg: enemyChar ? getPortraitArtImage(enemyChar) : null,
      playerTint: null,
      enemyTint:
        enemyChar && sharesDuelPortrait(playerChar, enemyChar)
          ? getDuelPortraitAccent(enemyChar.id)
          : null,
      momentum: san9.momentum,
      bout: san9.bout,
      playerHpRatio: playerUnit ? curPlayerHp / Math.max(1, playerUnit.maxHp) : 1,
      enemyHpRatio: activeEnemyUnit ? curEnemyHp / Math.max(1, activeEnemyUnit.maxHp) : 1,
      reducedMotion,
    };
  }

  const canvasBoundsRef = useRef<{ width: number; height: number }>({ width: 680, height: 260 });

  // Continuous 60fps Ink-Wash San9 Arena Canvas Loop
  useEffect(() => {
    if (!duel) return;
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
    let prevTs = performance.now();

    const frame = (ts: number) => {
      const dt = (ts - prevTs) / 1000;
      prevTs = ts;
      const canvas = canvasRef.current;
      const data = renderDataRef.current;
      if (canvas && data) {
        if (!ro) syncBounds();
        const bounds = canvasBoundsRef.current;
        const cssW = Math.max(300, Math.round(bounds.width));
        const cssH = Math.max(190, Math.round(bounds.height));
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
          canvas.width = Math.round(cssW * dpr);
          canvas.height = Math.round(cssH * dpr);
        }
        const ctx = canvas.getContext("2d");
        if (ctx) {
          stepSan9ArenaAnim(animRef.current, dt);
          ctx.save();
          ctx.scale(dpr, dpr);
          renderSan9DuelArena(ctx, {
            width: cssW,
            height: cssH,
            timeSec: ts / 1000,
            ...data,
            anim: animRef.current,
          });
          ctx.restore();
        }
      }
      rafId = window.requestAnimationFrame(frame);
    };

    rafId = window.requestAnimationFrame(frame);
    return () => {
      window.cancelAnimationFrame(rafId);
      ro?.disconnect();
    };
  }, [Boolean(duel)]);

  const playBoutExchangesVfx = (boutRes: DuelBoutResult) => {
    for (const id of vfxTimersRef.current) {
      window.clearTimeout(id);
    }
    vfxTimersRef.current = [];

    const canvas = canvasRef.current;
    const rect = canvas?.getBoundingClientRect();
    const w = Math.max(320, rect?.width ?? 680);
    const h = Math.max(200, rect?.height ?? 260);
    const labels = {
      critPrefix: t("duelView.san9.critTag"),
      counterTag: t("duelView.san9.counterTag"),
      guardBreakTag: t("duelView.san9.guardBreakTag"),
      healTag: t("duelView.san9.healTag"),
      clashCounterSeal: t("duelView.san9.clashCounterSeal"),
      clashBreakSeal: t("duelView.san9.clashBreakSeal"),
    };

    const stepMs = animSpeed2x ? 110 : 230;
    setIsAnimatingBout(true);
    boutRes.exchanges.forEach((ex, idx) => {
      const tid = window.setTimeout(() => {
        triggerSan9ExchangeVfx(animRef.current, ex, w, h, labels, reducedMotion);
        setDisplayVitals({
          playerHp: ex.playerHpAfter,
          enemyHp: ex.enemyHpAfter,
          playerSpirit: ex.playerSpiritAfter,
          enemySpirit: ex.enemySpiritAfter,
        });
        if (ex.kind === "finisher" || ex.kind === "ko") {
          triggerHaptic("heavy", true);
          playCue("finisher_impact");
        } else {
          if (ex.crit || ex.kind === "guard_break" || ex.kind === "counter") {
            triggerHaptic("heavy");
          }
          playCue("blade_clash");
        }
      }, idx * stepMs);
      vfxTimersRef.current.push(tid);
    });
    const endTid = window.setTimeout(() => {
      setIsAnimatingBout(false);
      setDisplayVitals(null);
      if (boutRes.outcome === "win") playCue("gong_victory");
      else if (boutRes.outcome === "lose") playCue("xiao_defeat");
    }, Math.max(180, boutRes.exchanges.length * stepMs + (animSpeed2x ? 120 : 220)));
    vfxTimersRef.current.push(endTid);
  };

  const handleSelectPolicy = (policy: DuelPolicy) => {
    if (!duel || duel.outcome !== "ongoing") return;
    playCue("bamboo_tick");
    onMutateState((draft) => {
      setDuelPolicy(draft, policy);
      return {};
    });
  };

  const handleToggleFinisher = (cardId: string) => {
    if (!duel || duel.outcome !== "ongoing") return;
    playCue("guqin_pluck");
    onMutateState((draft) => {
      queueDuelFinisher(draft, cardId);
      return {};
    });
  };

  const handleRunBout = (finisherOverride?: string | null, policyOverride?: DuelPolicy) => {
    if (!duel || duel.outcome !== "ongoing" || isAnimatingBout) return;
    let boutRes: DuelBoutResult | null = null;
    onMutateState((draft) => {
      boutRes = resolveDuelBout(draft, {
        ...(finisherOverride !== undefined ? { finisherCardId: finisherOverride } : {}),
        ...(policyOverride !== undefined ? { policy: policyOverride } : {}),
      });
      return {};
    });
    if (boutRes) {
      playBoutExchangesVfx(boutRes);
    }
  };

  const handleFastResolve = () => {
    if (!duel || duel.outcome !== "ongoing") return;
    setAutoClash(false);
    let lastRes: DuelBoutResult | null = null;
    onMutateState((draft) => {
      lastRes = fastResolveSan9Duel(draft);
      return {};
    });
    if (lastRes) {
      playCue("seal_stamp");
    }
  };

  const handleFateChoice = (fate: DuelFateChoice) => {
    setAutoClash(false);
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
    setAutoClash(false);
    onMutateState((draft) => {
      const res = completeDuel(draft, simHooks, undefined, defaultNarrativeProvider);
      playCue("seal_stamp");
      return {
        notice: res.summary,
        outcome: draft.pendingEvent || draft.pendingInheritance ? null : res,
      };
    });
  };

  // Auto-Clash San9 timer
  useEffect(() => {
    if (!autoClash || !duel || duel.outcome !== "ongoing" || isAnimatingBout) return;
    const tid = window.setTimeout(() => {
      const readyDmgFinisher = finisherOptions.find((f) => f.ready && !f.isHeal);
      handleRunBout(readyDmgFinisher?.cardId ?? undefined);
    }, 340);
    return () => window.clearTimeout(tid);
  }, [autoClash, duel?.outcome, san9?.bout, isAnimatingBout]);

  const fastFinishBoutAnimation = () => {
    for (const tid of vfxTimersRef.current) window.clearTimeout(tid);
    vfxTimersRef.current = [];
    setDisplayVitals(null);
    setIsAnimatingBout(false);
  };

  // Keyboard shortcuts: 1-4 select policies, Q/W/E/R toggle finishers, Space/Enter runs bout or confirms outcome,
  // and 1/2/3 choose fate on victory overlay
  const keyRef = useRef<{
    select: (p: DuelPolicy) => void;
    bout: () => void;
    fastFinish: () => void;
    toggleFinisherIdx: (idx: number) => void;
    fate: (f: DuelFateChoice) => void;
    concludeLoss: () => void;
    dismissSummary: () => void;
    animating: boolean;
    isSpar: boolean;
  }>({
    select: handleSelectPolicy,
    bout: () => handleRunBout(),
    fastFinish: fastFinishBoutAnimation,
    toggleFinisherIdx: () => {},
    fate: handleFateChoice,
    concludeLoss: handleConcludeLossOrDraw,
    dismissSummary: onDismissSummary,
    animating: isAnimatingBout,
    isSpar: Boolean(duel?.isSparring || outcomeSummary?.isSparring),
  });
  keyRef.current = {
    select: handleSelectPolicy,
    bout: () => handleRunBout(),
    fastFinish: fastFinishBoutAnimation,
    toggleFinisherIdx: (idx: number) => {
      const fin = finisherOptions[idx];
      if (fin && fin.ready) handleToggleFinisher(fin.cardId);
    },
    fate: handleFateChoice,
    concludeLoss: handleConcludeLossOrDraw,
    dismissSummary: onDismissSummary,
    animating: isAnimatingBout,
    isSpar: Boolean(duel?.isSparring || outcomeSummary?.isSparring),
  };

  useEffect(() => {
    if (!duel && !outcomeSummary) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")
      ) {
        return;
      }
      // QA-029: let the browser natively click a focused button/link on Space/Enter.
      if ((e.key === " " || e.key === "Enter") && isInteractiveKeyTarget(e.target)) return;

      if (!duel && outcomeSummary) {
        if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          playCue("wood_clack");
          keyRef.current.dismissSummary();
        }
        return;
      }
      if (!duel) return;

      if (duel.outcome === "win" && !keyRef.current.animating) {
        if (keyRef.current.isSpar && (e.key === " " || e.key === "Enter" || e.key === "1")) {
          e.preventDefault();
          keyRef.current.fate("spare");
        } else if (!keyRef.current.isSpar) {
          if (e.key === "1") {
            e.preventDefault();
            keyRef.current.fate("spare");
          } else if (e.key === "2") {
            e.preventDefault();
            keyRef.current.fate("cripple");
          } else if (e.key === "3") {
            e.preventDefault();
            keyRef.current.fate("execute");
          }
        }
        return;
      }

      if ((duel.outcome === "lose" || duel.outcome === "draw") && !keyRef.current.animating) {
        if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          keyRef.current.concludeLoss();
        }
        return;
      }

      if (duel.outcome !== "ongoing") return;
      const lower = e.key.toLowerCase();
      if (e.key === "1") keyRef.current.select("aggressive");
      else if (e.key === "2") keyRef.current.select("defensive");
      else if (e.key === "3") keyRef.current.select("focus");
      else if (e.key === "4") keyRef.current.select("feint");
      else if (lower === "q") keyRef.current.toggleFinisherIdx(0);
      else if (lower === "w") keyRef.current.toggleFinisherIdx(1);
      else if (lower === "e") keyRef.current.toggleFinisherIdx(2);
      else if (lower === "r") keyRef.current.toggleFinisherIdx(3);
      else if (e.key === " " || e.key === "Enter") {
        e.preventDefault();
        if (keyRef.current.animating) {
          keyRef.current.fastFinish();
        } else {
          keyRef.current.bout();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [Boolean(duel), duel?.outcome, Boolean(outcomeSummary)]);

  if (!duel && !outcomeSummary) return null;

  const isSpar = Boolean(duel?.isSparring || outcomeSummary?.isSparring);
  const rawMode = duel?.mode ?? outcomeSummary?.mode ?? "duel";
  const safeMode: DuelMode = DUEL_MODES.has(rawMode) ? rawMode : "duel";
  const modeKey = isSpar && safeMode === "duel" ? "spar" : safeMode;
  const modeInfo = {
    title: t(`duelView.modes.${modeKey}.title`),
    badge: t(`duelView.modes.${modeKey}.badge`),
    goal: t(`duelView.modes.${modeKey}.goal`),
  };

  const summaryPlayerChar = state.characters[state.playerCharId];
  const summaryEnemyId = outcomeSummary?.enemyCharIds[0];
  const summaryEnemyChar = summaryEnemyId ? state.characters[summaryEnemyId] : undefined;

  const shownPlayerHp = displayVitals ? displayVitals.playerHp : playerUnit?.hp ?? 0;
  const shownEnemyHp = displayVitals ? displayVitals.enemyHp : activeEnemyUnit?.hp ?? 0;
  const playerHpPct = playerUnit ? Math.round((shownPlayerHp / Math.max(1, playerUnit.maxHp)) * 100) : 0;
  const enemyHpPct = activeEnemyUnit
    ? Math.round((shownEnemyHp / Math.max(1, activeEnemyUnit.maxHp)) * 100)
    : 0;
  const playerSpirit = displayVitals ? displayVitals.playerSpirit : san9?.playerSpirit ?? 0;
  const enemySpirit = displayVitals ? displayVitals.enemySpirit : san9?.enemySpirit ?? 0;
  const maxPlayerSpirit = Math.max(100, san9?.maxPlayerSpirit ?? 100);
  const maxEnemySpirit = Math.max(100, san9?.maxEnemySpirit ?? 100);
  const playerSpiritPct = Math.min(100, Math.round((playerSpirit / maxPlayerSpirit) * 100));
  const enemySpiritPct = Math.min(100, Math.round((enemySpirit / maxEnemySpirit) * 100));
  const vipUnit = duel?.units.find((u) => u.isVip) ?? null;

  return (
    <div
      className="ir-modal-backdrop"
      style={{ zIndex: 55 }}
      data-testid="duel-view-modal"
      role="dialog"
      aria-modal="true"
      aria-label={modeInfo.title}
    >
      <div
        className="ir-modal-scroll"
        style={{
          position: "relative",
          width: "min(1080px, 96vw)",
          height: outcomeSummary ? "auto" : "min(760px, 94vh)",
          maxHeight: "94vh",
          display: "flex",
          flexDirection: "column",
          background: outcomeSummary ? undefined : "linear-gradient(180deg, #1b1612 0%, #241d17 100%)",
        }}
      >
        {/* Top Modal Header */}
        <div
          className="ir-modal-header"
          style={{ flexWrap: "wrap", gap: 8, padding: "10px 14px" }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span className="ir-badge" style={{ borderColor: "#C2352C", color: "#F6D8B8" }}>
              {t("duelView.header.gridBadge", { badge: modeInfo.badge })}
            </span>
            <h2 style={{ margin: 0, fontSize: 17, color: "#F3ECE0" }}>{modeInfo.title}</h2>
            {duel && san9 && (
              <span className="ir-badge" style={{ borderColor: "#C49A3E", color: "#F2D492" }}>
                {t("duelView.san9.boutBadge", {
                  bout: Math.max(1, san9.bout),
                  max: san9.maxBouts,
                })}
              </span>
            )}
            {duel && san9 && san9.totalEnemyCount > 1 && (
              <span className="ir-badge" style={{ borderColor: "#D47A5A", color: "#F8CBB6" }}>
                {t("duelView.san9.waveBadge", {
                  done: san9.defeatedEnemyCount,
                  total: san9.totalEnemyCount,
                })}
              </span>
            )}
            {duel && vipUnit && (
              <span className="ir-badge" style={{ borderColor: "#6EC49A", color: "#CFF4DF" }}>
                {t("duelView.sidebar.vipCardLabel")}
                {vipUnit.name} ({vipUnit.hp}/{vipUnit.maxHp})
              </span>
            )}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span style={{ fontSize: 12, color: "#D6CBB8" }}>{modeInfo.goal}</span>
            {duel && (
              <button
                type="button"
                className={`ir-ink-btn ${showGuide ? "active" : ""}`}
                style={{ padding: "3px 8px", fontSize: 11.5 }}
                onClick={() => {
                  playCue("wood_clack");
                  setShowGuide((prev) => !prev);
                }}
                data-testid="duel-guide-toggle"
              >
                {t("duelView.guide.helpBtn")}
              </button>
            )}
          </div>
        </div>

        {/* Post-Duel Outcome Summary Report */}
        {outcomeSummary ? (
          <div className="ir-outcome-shell" data-testid="duel-outcome-summary">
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
                  <span className="ir-outcome-side-name">{summaryPlayerChar?.name ?? ""}</span>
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
                  <PortraitCanvas
                    character={summaryEnemyChar}
                    width={78}
                    height={94}
                    accentTint={
                      sharesDuelPortrait(summaryPlayerChar, summaryEnemyChar)
                        ? getDuelPortraitAccent(summaryEnemyChar.id)
                        : null
                    }
                  />
                )}
                <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                  <span className="ir-outcome-side-role">{t("duelView.summary.vsLabel")}</span>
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
                  <span className="ir-outcome-stat-label">{t("duelView.summary.turnsLabel")}</span>
                  <span className="ir-outcome-stat-val">
                    {t("duelView.summary.turnsValue", { turns: outcomeSummary.turnsElapsed })}
                  </span>
                </div>

                <div className="ir-outcome-stat-card">
                  <span className="ir-outcome-stat-label">{t("duelView.summary.foesLabel")}</span>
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
                    <span className="ir-outcome-stat-label">{t("duelView.summary.fateLabel")}</span>
                    <span className="ir-outcome-stat-val" style={{ color: "#2D4C3E" }}>
                      {t(`duelView.summary.fateNames.${outcomeSummary.fate}`)}
                    </span>
                  </div>
                )}

                {outcomeSummary.learnedCardId && (
                  <div className="ir-outcome-stat-card jade">
                    <span
                      className="ir-outcome-stat-val"
                      style={{ color: "#2E5B88", fontSize: 13.5 }}
                    >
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
                    <span
                      className="ir-outcome-stat-val"
                      style={{ color: "#8F221D", fontSize: 13.5 }}
                    >
                      {t("duelView.summary.lootedItems", {
                        items: outcomeSummary.lootedItems
                          .map((id) => state.items[id]?.name ?? id)
                          .join(t("shared.listSeparator")),
                      })}
                      {outcomeSummary.silverLooted > 0
                        ? t("duelView.summary.silverSuffix", {
                            silver: outcomeSummary.silverLooted,
                          })
                        : ""}
                    </span>
                  </div>
                ) : outcomeSummary.silverLooted > 0 ? (
                  <div className="ir-outcome-stat-card highlight">
                    <span
                      className="ir-outcome-stat-val"
                      style={{ color: "#8F221D", fontSize: 13.5 }}
                    >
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
        ) : duel && san9 ? (
          /* Active San9 Side-by-Side Ink-Wash Duel Stage */
          <div
            style={{
              flex: 1,
              minHeight: 0,
              display: "flex",
              flexDirection: "column",
              gap: 8,
              padding: "10px 12px",
              overflowY: "auto",
            }}
          >
            {/* Compact Guide Popover */}
            {showGuide && (
              <div
                className="ir-aged-card"
                style={{
                  padding: "8px 12px",
                  fontSize: 12,
                  lineHeight: 1.55,
                  borderColor: "rgba(196, 154, 62, 0.65)",
                  background: "#f8f1e2",
                }}
              >
                <strong>{t("duelView.san9.guideTitle")}</strong>{" "}
                <span>{t("duelView.san9.guideBody")}</span>
              </div>
            )}

            {/* Top San9 Dual Combatant HUD: HP Bars + Spirit Gauges */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "minmax(0, 1fr) auto minmax(0, 1fr)",
                gap: 10,
                alignItems: "center",
                background: "linear-gradient(180deg, #241d17 0%, #17120e 100%)",
                border: "1px solid rgba(214, 178, 104, 0.38)",
                borderRadius: 6,
                padding: "8px 12px",
                color: "#f2e7d3",
              }}
            >
              {/* Player Side */}
              <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
                <div className="ir-duel-fighter-head">
                  <strong className="ir-duel-fighter-name" style={{ color: "#f6dfaa" }}>
                    {playerUnit?.name ?? playerChar?.name}
                  </strong>
                  <span className="ir-duel-fighter-stats">
                    {t("duelView.san9.statBrief", {
                      martial: playerUnit?.martial ?? 60,
                      art: playerUnit?.combatArt ?? 1,
                    })}
                  </span>
                </div>
                <div style={{ height: 11, background: "rgba(255,255,255,0.1)", borderRadius: 3, overflow: "hidden", border: "1px solid rgba(214,178,104,0.35)" }}>
                  <div
                    style={{
                      width: `${playerHpPct}%`,
                      height: "100%",
                      background: "linear-gradient(90deg, #b8322a 0%, #e06249 100%)",
                      transition: "width 240ms ease",
                    }}
                  />
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "#e6d8c0" }}>
                  <span>
                    {t("duelView.sidebar.hpLabel")}
                    <strong>{shownPlayerHp}</strong>/{playerUnit?.maxHp ?? 0}
                  </span>
                  <span style={{ color: "#f2cf7a" }}>
                    {t("duelView.san9.spiritLabel", { val: playerSpirit })}
                  </span>
                </div>
                <div style={{ height: 6, background: "rgba(255,255,255,0.08)", borderRadius: 3, overflow: "hidden" }}>
                  <div
                    style={{
                      width: `${playerSpiritPct}%`,
                      height: "100%",
                      background: "linear-gradient(90deg, #c9922b 0%, #f6dc84 100%)",
                      transition: "width 240ms ease",
                    }}
                  />
                </div>
              </div>

              {/* Center VS + Last Matchup Pill */}
              <div style={{ textAlign: "center", minWidth: 74 }}>
                <div
                  style={{
                    fontSize: 18,
                    fontWeight: 900,
                    letterSpacing: "0.1em",
                    color: "#f2cf7a",
                    lineHeight: 1,
                  }}
                >
                  VS
                </div>
                <div
                  style={{
                    marginTop: 4,
                    fontSize: 11,
                    fontWeight: 700,
                    color:
                      san9.lastBout?.advantage === "player"
                        ? "#8de0b8"
                        : san9.lastBout?.advantage === "enemy"
                        ? "#f89b8e"
                        : "#d6c8b0",
                  }}
                >
                  {san9.lastBout
                    ? t(`duelView.san9.advantage.${san9.lastBout.advantage}`)
                    : t("duelView.san9.readyTag")}
                </div>
              </div>

              {/* Opponent Side */}
              <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
                <div className="ir-duel-fighter-head ir-duel-fighter-head--enemy">
                  <span className="ir-duel-fighter-stats">
                    {t("duelView.san9.statBrief", {
                      martial: activeEnemyUnit?.martial ?? 60,
                      art: activeEnemyUnit?.combatArt ?? 1,
                    })}
                  </span>
                  <strong className="ir-duel-fighter-name" style={{ color: "#f8b4a6" }}>
                    {activeEnemyUnit?.name ?? enemyChar?.name}
                  </strong>
                </div>
                <div style={{ height: 11, background: "rgba(255,255,255,0.1)", borderRadius: 3, overflow: "hidden", border: "1px solid rgba(214,178,104,0.35)" }}>
                  <div
                    style={{
                      width: `${enemyHpPct}%`,
                      height: "100%",
                      marginLeft: "auto",
                      background: "linear-gradient(90deg, #9a2626 0%, #d94a3d 100%)",
                      transition: "width 240ms ease",
                    }}
                  />
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "#e6d8c0" }}>
                  <span style={{ color: "#f2cf7a" }}>
                    {t("duelView.san9.spiritLabel", { val: enemySpirit })}
                  </span>
                  <span>
                    {t("duelView.sidebar.hpLabel")}
                    <strong>{shownEnemyHp}</strong>/{activeEnemyUnit?.maxHp ?? 0}
                  </span>
                </div>
                <div style={{ height: 6, background: "rgba(255,255,255,0.08)", borderRadius: 3, overflow: "hidden" }}>
                  <div
                    style={{
                      width: `${enemySpiritPct}%`,
                      height: "100%",
                      marginLeft: "auto",
                      background: "linear-gradient(90deg, #c95838 0%, #f5b665 100%)",
                      transition: "width 240ms ease",
                    }}
                  />
                </div>
              </div>
            </div>

            {/* Center Dramatic Ink-Wash Arena Stage */}
            <div
              className="ir-duel-arena-box"
              style={{
                position: "relative",
                flex: "1 1 230px",
                minHeight: 205,
                maxHeight: 295,
                border: "1.5px solid #2B251F",
                borderRadius: 6,
                overflow: "hidden",
                background: "#181410",
              }}
            >
              <canvas
                ref={canvasRef}
                style={{ width: "100%", height: "100%", display: "block", cursor: isAnimatingBout ? "pointer" : "default" }}
                onClick={() => {
                  if (isAnimatingBout) fastFinishBoutAnimation();
                }}
                data-testid="duel-arena-canvas"
              />
            </div>

            {/* Mobile First-Screen Single-Line Latest Exchange Ticker */}
            <div
              className="ir-duel-mobile-ticker"
              data-testid="duel-mobile-ticker"
              role="status"
              aria-live="polite"
            >
              <span className="ir-duel-mobile-ticker-text">
                {duel.logs[duel.logs.length - 1] ?? modeInfo.goal}
              </span>
              <button
                type="button"
                className="ir-duel-mobile-ticker-btn"
                data-testid="duel-mobile-ticker-expand-btn"
                onClick={() => {
                  playCue("bamboo_tick");
                  duelLogPanelRef.current?.scrollIntoView({
                    behavior: reducedMotion ? "auto" : "smooth",
                    block: "nearest",
                  });
                }}
              >
                {t("duelView.mobileTicker.expandLog")} ▾
              </button>
            </div>

            {/* Bottom San9 Command Deck & Live Martial Chronicle */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "minmax(0, 1.55fr) minmax(240px, 0.9fr)",
                gap: 10,
                alignItems: "stretch",
              }}
              className="ir-san9-deck-grid"
            >
              {/* Left: 4 Policies + Learned Martial Finishers + Action Buttons */}
              <div
                className="ir-aged-card ir-duel-left-deck"
                style={{
                  padding: "10px 12px",
                  display: "flex",
                  flexDirection: "column",
                  gap: 9,
                }}
              >
                {/* Row 1: San9 Four Directives */}
                <div>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: 6,
                      fontSize: 11.5,
                      fontWeight: 700,
                      color: "#5b4f41",
                      marginBottom: 5,
                    }}
                  >
                    <span>
                      <span className="ir-desktop-only">{t("duelView.san9.policySectionTitle")}</span>
                      <span className="ir-touch-only">{t("duelView.san9.policySectionTitleTouch")}</span>
                      <span className="ir-desktop-only" style={{ fontWeight: 500, fontSize: 10.5, marginLeft: 6, color: "#786958" }}>
                        · {t("duelView.san9.doubleClickHint")}
                      </span>
                    </span>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <span
                        style={{
                          fontWeight: 600,
                          fontSize: 11,
                          padding: "1px 7px",
                          borderRadius: 3,
                          background: "rgba(43,37,31,0.08)",
                          color: "#3d3328",
                        }}
                      >
                        {t("duelView.san9.policyCounterDiagram")}
                      </span>
                      {san9.lastBout && (
                        <span
                          style={{
                            fontSize: 11,
                            fontWeight: 700,
                            padding: "1px 7px",
                            borderRadius: 3,
                            background: "rgba(184,49,42,0.12)",
                            color: "#8F221D",
                          }}
                        >
                          {t("duelView.san9.enemyLastPolicy", {
                            policy: t(`duelView.policies.${san9.lastBout.enemyPolicy}.short`),
                          })}
                        </span>
                      )}
                      {(() => {
                        const tell = getSan9EnemyTell(state);
                        if (!tell || duel.outcome !== "ongoing") return null;
                        return (
                          <span
                            style={{
                              fontSize: 11,
                              fontWeight: 600,
                              padding: "1px 7px",
                              borderRadius: 3,
                              background: "rgba(46,91,136,0.12)",
                              color: "#2E5B88",
                            }}
                            data-testid="duel-enemy-tell"
                          >
                            {tell.hintText}
                          </span>
                        );
                      })()}
                    </div>
                  </div>
                  <div className="ir-san9-policy-grid">
                    {POLICIES.map((p) => {
                      const active = san9.playerPolicy === p.id;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          disabled={duel.outcome !== "ongoing"}
                          onClick={() => handleSelectPolicy(p.id)}
                          onDoubleClick={() => {
                            if (duel.outcome !== "ongoing" || isAnimatingBout) return;
                            handleRunBout(undefined, p.id);
                          }}
                          className={`ir-san9-policy-btn ${active ? "active" : ""}`}
                          style={{ ["--policy-accent" as string]: p.accent }}
                          data-testid={`duel-policy-${p.id}`}
                        >
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 4 }}>
                            <strong className="ir-san9-policy-title">
                              {t(`duelView.policies.${p.id}.short`)}
                            </strong>
                            <span className="ir-kbd-hint" style={{ fontSize: 10, opacity: 0.7 }}>[{p.hotkey}]</span>
                          </div>
                          <div className="ir-san9-policy-desc">
                            {t(`duelView.policies.${p.id}.desc`)}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Row 2: Learned Martial Arts Finishers (必杀绝学) */}
                <div>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      fontSize: 11.5,
                      fontWeight: 700,
                      color: "#5b4f41",
                      marginBottom: 5,
                    }}
                  >
                    <span>{t("duelView.san9.finisherSectionTitle")}</span>
                    {playerUnit && playerUnit.innerArts.length > 0 && (
                      <span style={{ color: "#2E5B88", fontWeight: 600 }}>
                        {playerUnit.innerArts
                          .map((id) => state.innerArts[id]?.name ?? id)
                          .join(" · ")}
                      </span>
                    )}
                  </div>
                  <div className="ir-san9-finisher-grid">
                    {finisherOptions.map((fin, fIdx) => {
                      const queued = san9.queuedFinisherCardId === fin.cardId;
                      const shownSpirit = displayVitals?.playerSpirit ?? san9.playerSpirit;
                      const onCooldown = fin.cooldownRemaining > 0;
                      const visuallyReady = fin.ready && shownSpirit >= fin.spiritCost && !onCooldown;
                      const spiritPct = onCooldown
                        ? 0
                        : Math.min(100, Math.round((shownSpirit / Math.max(1, fin.spiritCost)) * 100));
                      const deficit = Math.max(0, fin.spiritCost - shownSpirit);
                      const estDmg = fin.estimatedDamage;
                      const hotkey = ["Q", "W", "E", "R"][fIdx] ?? "";
                      return (
                        <button
                          key={fin.cardId}
                          type="button"
                          disabled={!visuallyReady || duel.outcome !== "ongoing"}
                          onClick={() => handleToggleFinisher(fin.cardId)}
                          className={`ir-san9-finisher-btn ${visuallyReady ? "ready" : ""} ${queued ? "queued" : ""}`}
                          style={
                            fin.hasResonance && !onCooldown
                              ? { borderColor: "#d9a441", boxShadow: "0 0 0 1px rgba(217,164,65,0.45)" }
                              : undefined
                          }
                          title={fin.description}
                          data-testid={`duel-finisher-btn-${fin.cardId}`}
                        >
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 4 }}>
                            <strong className="ir-san9-finisher-name">
                              {hotkey && <span className="ir-kbd-hint" style={{ fontSize: 10, opacity: 0.72, marginRight: 3 }}>[{hotkey}]</span>}
                              {fin.name}
                            </strong>
                            <span className="ir-san9-finisher-cost">
                              {onCooldown
                                ? t("duelView.san9.cooldownTag", { turns: fin.cooldownRemaining })
                                : deficit > 0
                                ? t("duelView.san9.spiritDeficit", { cur: shownSpirit, cost: fin.spiritCost })
                                : t("duelView.san9.spiritCost", { cost: fin.spiritCost })}
                            </span>
                          </div>
                          <div className="ir-san9-finisher-sub" style={{ display: "flex", justifyContent: "space-between", gap: 4 }}>
                            <span>
                              {queued
                                ? t("duelView.san9.finisherQueued")
                                : fin.isHeal
                                ? t("duelView.san9.finisherHealAmount", { heal: fin.heal })
                                : t("duelView.san9.finisherEstDmgTag", { dmg: estDmg })}
                            </span>
                            {fin.hasResonance && !onCooldown && (
                              <span style={{ color: "#b66f11", fontWeight: 800 }}>
                                {t("duelView.san9.resonanceBadge")}
                              </span>
                            )}
                          </div>
                          <div
                            style={{
                              width: "100%",
                              height: 3,
                              marginTop: 4,
                              borderRadius: 2,
                              background: "rgba(43,37,31,0.16)",
                              overflow: "hidden",
                            }}
                          >
                            <div
                              style={{
                                width: `${spiritPct}%`,
                                height: "100%",
                                background: visuallyReady ? "#d64237" : "#c89d42",
                                transition: "width 140ms ease",
                              }}
                            />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Row 3: Bout Execution Bar (sleek single thumb-row on mobile) */}
                <div className="ir-duel-exec-bar">
                  <div className="ir-duel-exec-aux" style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className={`ir-ink-btn ${autoClash ? "active" : ""}`}
                      disabled={duel.outcome !== "ongoing"}
                      onClick={() => {
                        playCue("wood_clack");
                        setAutoClash((prev) => !prev);
                      }}
                      data-testid="duel-auto-btn"
                    >
                      {autoClash
                        ? t("duelView.san9.autoStopBtn")
                        : t("duelView.san9.autoStartBtn")}
                    </button>
                    <button
                      type="button"
                      className={`ir-ink-btn ${animSpeed2x ? "active" : ""}`}
                      disabled={duel.outcome !== "ongoing"}
                      onClick={() => {
                        playCue("wood_clack");
                        setAnimSpeed2x((v) => !v);
                      }}
                      data-testid="duel-speed-btn"
                    >
                      {animSpeed2x ? "2×" : "1×"}
                    </button>
                    <button
                      type="button"
                      className="ir-ink-btn"
                      disabled={duel.outcome !== "ongoing"}
                      onClick={handleFastResolve}
                      data-testid="duel-skip-btn"
                    >
                      {t("duelView.san9.skipBtn")}
                    </button>
                  </div>
                  <SealStampButton
                    label={
                      san9.queuedFinisherCardId
                        ? t("duelView.san9.unleashBoutBtn")
                        : t("duelView.san9.nextBoutBtn")
                    }
                    disabled={duel.outcome !== "ongoing" || isAnimatingBout}
                    onClick={() => handleRunBout()}
                    testId="duel-bout-btn"
                  />
                </div>
              </div>

              {/* Right: Live Wuxia / San9 Combat Chronicle */}
              <aside
                ref={duelLogPanelRef}
                className="ir-aged-card"
                style={{
                  padding: "8px 10px",
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                  maxHeight: 235,
                }}
                data-testid="duel-log-panel"
              >
                <strong
                  style={{
                    fontSize: 12.5,
                    borderBottom: "1px solid rgba(43,37,31,0.2)",
                    paddingBottom: 4,
                  }}
                >
                  {t("duelView.log.title")}
                </strong>
                <div
                  style={{
                    flex: 1,
                    overflowY: "auto",
                    display: "flex",
                    flexDirection: "column",
                    gap: 5,
                    fontSize: 11.5,
                    lineHeight: 1.48,
                  }}
                >
                  {duel.logs
                    .slice(-14)
                    .reverse()
                    .map((line, idx) => (
                      <div
                        key={idx}
                        style={{
                          paddingBottom: 4,
                          borderBottom: "1px dashed rgba(43,37,31,0.16)",
                          color: idx === 0 ? "#8F221D" : "#3E362E",
                          fontWeight: idx === 0 ? 700 : 400,
                        }}
                      >
                        {line}
                      </div>
                    ))}
                </div>
              </aside>
            </div>

            {/* Full-Modal Victory Fate Overlay — waits for final bout slash animation to finish! */}
            {duel.outcome === "win" && !isAnimatingBout && (
              <div
                style={{
                  position: "absolute",
                  inset: 0,
                  zIndex: 12,
                  backgroundColor: "rgba(20, 15, 11, 0.82)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  padding: 16,
                }}
                data-testid="duel-fate-overlay"
              >
                <div
                  className="ir-aged-card"
                  style={{
                    width: "min(560px, 94%)",
                    padding: 18,
                    textAlign: "center",
                  }}
                >
                  {(() => {
                    const isNamelessFieldOp =
                      !isSpar &&
                      !duel.units.some(
                        (u) => u.team === "enemy" && Boolean(u.charId && state.characters[u.charId])
                      );
                    const isSovereign = isCharacterOrgSovereign(state, state.playerCharId);
                    return (
                      <>
                        <h3 style={{ margin: "0 0 6px", color: "#8F221D", fontSize: 19 }}>
                          {isSpar
                            ? t("duelView.fateOverlay.sparTitle")
                            : isNamelessFieldOp
                            ? isSovereign
                              ? t("duelView.fateOverlay.sovereignFieldOpTitle")
                              : t("duelView.fateOverlay.fieldOpTitle")
                            : t("duelView.fateOverlay.title")}
                        </h3>
                        <p style={{ margin: "0 0 14px", fontSize: 13, color: "#4E463D" }}>
                          {isSpar
                            ? t("duelView.fateOverlay.sparSubtitle")
                            : isNamelessFieldOp
                            ? isSovereign
                              ? t("duelView.fateOverlay.sovereignFieldOpSubtitle")
                              : t("duelView.fateOverlay.fieldOpSubtitle")
                            : t("duelView.fateOverlay.subtitle")}
                        </p>
                        {isSpar || isNamelessFieldOp ? (
                          <div style={{ display: "flex", justifyContent: "center" }}>
                            <SealStampButton
                              label={
                                isSpar
                                  ? t("duelView.fateOverlay.sparConclude")
                                  : t("duelView.fateOverlay.fieldOpConclude")
                              }
                              onClick={() => handleFateChoice("spare")}
                              testId="duel-fate-spare"
                            />
                          </div>
                        ) : (
                    <div
                      style={{
                        display: "grid",
                        gridTemplateColumns: "repeat(auto-fit, minmax(158px, 1fr))",
                        gap: 8,
                      }}
                    >
                      <button
                        type="button"
                        className="ir-plaque-btn"
                        style={{
                          padding: "11px 12px",
                          whiteSpace: "normal",
                          lineHeight: 1.45,
                          textAlign: "center",
                          borderColor: "rgba(150, 224, 180, 0.55)",
                        }}
                        onClick={() => handleFateChoice("spare")}
                        data-testid="duel-fate-spare"
                      >
                        <strong style={{ color: "#96e0b4", fontSize: 13 }}>
                          [1] {t("duelView.fateOverlay.spare")}
                        </strong>
                      </button>
                      <button
                        type="button"
                        className="ir-plaque-btn"
                        style={{
                          padding: "11px 12px",
                          whiteSpace: "normal",
                          lineHeight: 1.45,
                          textAlign: "center",
                          borderColor: "rgba(246, 207, 130, 0.55)",
                        }}
                        onClick={() => handleFateChoice("cripple")}
                        data-testid="duel-fate-cripple"
                      >
                        <strong style={{ color: "#f6cf82", fontSize: 13 }}>
                          [2] {t("duelView.fateOverlay.cripple")}
                        </strong>
                      </button>
                      <button
                        type="button"
                        className="ir-plaque-btn"
                        style={{
                          padding: "11px 12px",
                          whiteSpace: "normal",
                          lineHeight: 1.45,
                          textAlign: "center",
                          borderColor: "rgba(255, 158, 142, 0.6)",
                        }}
                        onClick={() => handleFateChoice("execute")}
                        data-testid="duel-fate-execute"
                      >
                        <strong style={{ color: "#ff9e8e", fontSize: 13 }}>
                          [3] {t("duelView.fateOverlay.execute")}
                        </strong>
                      </button>
                    </div>
                  )}
                      </>
                    );
                  })()}
                </div>
              </div>
            )}

            {/* Full-Modal Defeat / Draw Overlay — waits for final bout animation to finish! */}
            {(duel.outcome === "lose" || duel.outcome === "draw") && !isAnimatingBout && (
              <div
                style={{
                  position: "absolute",
                  inset: 0,
                  zIndex: 12,
                  backgroundColor: "rgba(20, 15, 11, 0.82)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  padding: 16,
                }}
                data-testid="duel-loss-overlay"
              >
                <div
                  className="ir-aged-card"
                  style={{ width: "min(440px, 94%)", padding: 18, textAlign: "center" }}
                >
                  <h3 style={{ margin: "0 0 6px", color: "#8F221D", fontSize: 19 }}>
                    {duel.outcome === "draw"
                      ? t("duelView.lossOverlay.drawTitle")
                      : isSpar
                      ? t("duelView.lossOverlay.sparLoseTitle")
                      : t("duelView.lossOverlay.loseTitle")}
                  </h3>
                  <p style={{ margin: "0 0 14px", fontSize: 13, color: "#4E463D" }}>
                    {duel.outcome === "draw"
                      ? t("duelView.lossOverlay.drawDesc")
                      : isSpar
                      ? t("duelView.lossOverlay.sparLoseDesc")
                      : t("duelView.lossOverlay.loseDesc")}
                  </p>
                  <SealStampButton
                    label={t("duelView.lossOverlay.concludeBtn")}
                    onClick={handleConcludeLossOrDraw}
                    testId="duel-conclude-loss-btn"
                  />
                </div>
              </div>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
};
