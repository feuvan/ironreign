import React, { useEffect, useMemo, useRef, useState } from "react";
import { pentatonicSynth, playCue } from "../../audio/pentatonicSynth";
import { useTranslation } from "../../i18n";
import {
  getCityHotspots,
  hitTestCityHotspot,
  renderCityScroll,
  SCROLL_VIRTUAL_HEIGHT,
  SCROLL_VIRTUAL_WIDTH,
  type CityHotspotBadge,
  type CityHotspotId,
} from "../../ink/cityScroll";
import {
  createWeatherParticles,
  spawnInkTouchRipple,
  type InkTouchRipple,
  type WeatherParticle,
} from "../../ink/paperShader";
import { PointerVelocityTracker, stepInertial1D } from "../../ink/scrollPhysics";
import {
  getTactilePreferences,
  subscribeTactilePreferences,
} from "../../platform/tactile";
import {
  canPromote,
  checkCouncilMissionStatus,
  completeCouncilMission,
  estimateCouncilMission,
  getActiveCouncilMission,
} from "../../sim/career";
import {
  canExecuteCouncilFieldOperation,
  executeCouncilFieldOperation,
} from "../../sim/duel";
import { resolveDaYinIdentity } from "../../sim/dayinCanon";
import {
  getPlayerRelationBadgeKind,
  isCharacterOrgSovereign,
} from "../../sim/honorifics";
import { getRelationshipScore } from "../../sim/memoryGraph";
import { defaultNarrativeProvider } from "../../sim/narrative";
import {
  getResidentsAtLocation,
  hasAttemptedJailbreakToday,
  hasDrunkInTavernToday,
  hasTrainedToday,
  isCharacterImprisoned,
  resolveImprisonment,
  restInPrisonDay,
} from "../../sim/timeEngine";
import type {
  Character,
  Location,
  Season,
  SimHooks,
  WorldState,
} from "../../sim/types";
import { CityBlacksmithPanel } from "./city/CityBlacksmithPanel";
import { CityDojoPanel } from "./city/CityDojoPanel";
import { CityHallPanel } from "./city/CityHallPanel";
import { CityHomePanel } from "./city/CityHomePanel";
import { CityMarketPanel } from "./city/CityMarketPanel";
import { CityNpcDrawerPanel } from "./city/CityNpcDrawerPanel";
import { CityTavernPanel } from "./city/CityTavernPanel";
import type { NpcSpeechState } from "./city/cityTypes";
import { getAttireDotClass } from "./DaYinTitleBadge";
import { PortraitCanvas } from "./PortraitCanvas";
import { SealStampButton } from "./SealStampButton";

export interface CityScrollViewProps {
  state: WorldState;
  location: Location;
  simHooks: SimHooks;
  seasonOverride?: Season | null;
  keyboardLocked?: boolean;
  onMutateState: (updater: (draft: WorldState) => string | null) => void;
  onOpenCouncil: () => void;
  onOpenMarketModal: (tab?: "trade" | "domestic") => void;
  onOpenMemoryGraph?: (charId?: string) => void;
  onLaunchBattle?: (locationId: string, isSiege: boolean) => void;
  onOpenSaveLoad: () => void;
  onOpenFullGazette: () => void;
  onExitCity: () => void;
}

export const CityScrollView: React.FC<CityScrollViewProps> = ({
  state,
  location,
  simHooks,
  seasonOverride,
  keyboardLocked = false,
  onMutateState,
  onOpenCouncil,
  onOpenMarketModal,
  onOpenMemoryGraph,
  onLaunchBattle,
  onOpenSaveLoad,
  onOpenFullGazette,
  onExitCity,
}) => {
  const { t } = useTranslation(["city", "common", "sim", "combat"]);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const particlesRef = useRef<WeatherParticle[]>(createWeatherParticles(55, 2400, 320, 912));
  const ripplesRef = useRef<InkTouchRipple[]>([]);
  const velocityTrackerRef = useRef<PointerVelocityTracker>(new PointerVelocityTracker());
  const scrollXRef = useRef<number>(0);
  const targetScrollXRef = useRef<number | null>(null);
  const scrollInertiaRef = useRef<{ velocity: number; active: boolean }>({
    velocity: 0,
    active: false,
  });
  const [scrollX, setScrollX] = useState(0);
  const [reducedMotion, setReducedMotion] = useState(
    () => getTactilePreferences().reducedMotion
  );
  useEffect(() => {
    return subscribeTactilePreferences((prefs) => {
      setReducedMotion(prefs.reducedMotion);
    });
  }, []);
  const [hoveredHotspot, setHoveredHotspot] = useState<CityHotspotId | null>(null);
  const [selectedHotspot, setSelectedHotspot] = useState<CityHotspotId>("gov");
  const [selectedNpcId, setSelectedNpcId] = useState<string | null>(null);
  const [isDusk, setIsDusk] = useState(false);
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);
  const [npcSpeech, setNpcSpeech] = useState<NpcSpeechState | null>(null);
  const [tavernRumor, setTavernRumor] = useState<string | null>(null);
  const [tavernIntelNotes, setTavernIntelNotes] = useState<string[]>([]);
  const dragRef = useRef<{ dragging: boolean; startX: number; startScroll: number; moved: boolean }>({
    dragging: false,
    startX: 0,
    startScroll: 0,
    moved: false,
  });

  const season = seasonOverride ?? state.season;
  const hotspots = useMemo(() => getCityHotspots(location.type), [location.type]);
  const residents = useMemo(
    () => getResidentsAtLocation(state, location.id),
    [state, location.id]
  );
  const player = state.characters[state.playerCharId];

  const selectedNpc: Character | null = useMemo(() => {
    if (!selectedNpcId) return null;
    const ch = state.characters[selectedNpcId];
    return ch && ch.alive && ch.locationId === location.id ? ch : null;
  }, [selectedNpcId, state.characters, location.id]);

  const ownerOrg = location.ownerOrgId ? state.organizations[location.ownerOrgId] : undefined;
  const ruler = location.rulerCharId ? state.characters[location.rulerCharId] : undefined;
  const activeMission = useMemo(
    () => (player ? getActiveCouncilMission(state, player.id) : null),
    [state, player]
  );
  const activeMissionStatus = useMemo(
    () => (player && activeMission ? checkCouncilMissionStatus(state, player.id) : null),
    [state, player, activeMission]
  );
  const promoCheck = useMemo(
    () => (player ? canPromote(state, player.id) : null),
    [state, player]
  );

  const isSovereign = player ? isCharacterOrgSovereign(state, player.id) : false;

  const hotspotBadges = useMemo<Partial<Record<CityHotspotId, CityHotspotBadge>>>(() => {
    const badges: Partial<Record<CityHotspotId, CityHotspotBadge>> = {};
    if (activeMissionStatus?.ready) {
      badges.gov = {
        text: isSovereign
          ? t("cityScroll.badges.sovereignReportMission")
          : t("cityScroll.badges.reportMission"),
        tone: "jade",
      };
    } else if (promoCheck?.eligible) {
      badges.gov = { text: t("cityScroll.badges.canPromote"), tone: "gold" };
    }
    if (!hasDrunkInTavernToday(state)) {
      badges.tavern = { text: t("cityScroll.badges.canDrink"), tone: "gold" };
    }
    if (!hasTrainedToday(state) && (player?.health ?? 0) >= 20) {
      badges.dojo = { text: t("cityScroll.badges.canTrain"), tone: "gold" };
    }
    if ((player?.health ?? 100) < 35) {
      badges.home = { text: t("cityScroll.badges.restAdvised"), tone: "crimson" };
    }
    return badges;
  }, [activeMissionStatus?.ready, isSovereign, promoCheck?.eligible, state, player?.health, t]);

  const cityRenderRef = useRef({
    location,
    scrollX,
    hoveredHotspot,
    selectedHotspot,
    isDusk,
    season,
    keyboardLocked,
    reducedMotion,
    hotspotBadges,
  });
  cityRenderRef.current = {
    location,
    scrollX,
    hoveredHotspot,
    selectedHotspot,
    isDusk,
    season,
    keyboardLocked,
    reducedMotion,
    hotspotBadges,
  };
  const canvasBoundsRef = useRef<{ width: number; height: number }>({ width: 0, height: 0 });

  // Sync city dusk atmosphere & active hotspot ensemble coloring with Adaptive Music Director
  useEffect(() => {
    const cur = pentatonicSynth.getAdaptiveContext();
    if (cur.scene === "city") {
      pentatonicSynth.setAdaptiveContext({
        ...cur,
        isDusk,
        hotspot: selectedHotspot,
      });
    }
  }, [isDusk, selectedHotspot]);

  useEffect(() => {
    return () => {
      const cur = pentatonicSynth.getAdaptiveContext();
      if (cur.isDusk || cur.hotspot) {
        pentatonicSynth.setAdaptiveContext({
          ...cur,
          isDusk: false,
          hotspot: undefined,
        });
      }
    };
  }, []);

  // Render animation loop for City Horizontal Scroll (stable single RAF, paused behind full-screen modals)
  useEffect(() => {
    let rafId = 0;
    let lastTs = performance.now();
    let drewAtLeastOnce = false;
    const canvasEl = canvasRef.current;
    let ro: ResizeObserver | null = null;
    if (canvasEl && typeof ResizeObserver !== "undefined") {
      const rect = canvasEl.getBoundingClientRect();
      canvasBoundsRef.current = { width: rect.width, height: rect.height };
      ro = new ResizeObserver((entries) => {
        const cr = entries[0]?.contentRect;
        if (cr) {
          canvasBoundsRef.current = { width: cr.width, height: cr.height };
        }
      });
      ro.observe(canvasEl);
    }

    const draw = (ts: number) => {
      const canvas = canvasRef.current;
      const snap = cityRenderRef.current;
      if (canvas && (!snap.keyboardLocked || !drewAtLeastOnce)) {
        let bw = canvasBoundsRef.current.width;
        let bh = canvasBoundsRef.current.height;
        if (bw <= 0 || bh <= 0) {
          const rect = canvas.getBoundingClientRect();
          bw = rect.width;
          bh = rect.height;
          canvasBoundsRef.current = { width: bw, height: bh };
        }
        const w = Math.max(300, Math.floor(bw));
        const h = Math.max(200, Math.floor(bh));
        const dpr = Math.min(2, window.devicePixelRatio || 1);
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
          const scale = h / SCROLL_VIRTUAL_HEIGHT;
          const maxScroll = Math.max(0, SCROLL_VIRTUAL_WIDTH * scale - w);

          if (targetScrollXRef.current !== null) {
            const target = Math.max(0, Math.min(maxScroll, targetScrollXRef.current));
            if (snap.reducedMotion) {
              scrollXRef.current = target;
              targetScrollXRef.current = null;
            } else {
              const alpha = Math.min(1, Math.max(0.08, dtSec * 10.5));
              scrollXRef.current += (target - scrollXRef.current) * alpha;
              if (Math.abs(target - scrollXRef.current) < 0.8) {
                scrollXRef.current = target;
                targetScrollXRef.current = null;
              }
            }
          } else if (
            scrollInertiaRef.current.active &&
            !dragRef.current.dragging &&
            !snap.reducedMotion
          ) {
            const step = stepInertial1D(
              scrollXRef.current,
              scrollInertiaRef.current.velocity,
              dtSec,
              0,
              maxScroll
            );
            scrollXRef.current = step.pos;
            scrollInertiaRef.current = { velocity: step.velocity, active: step.active };
          } else {
            scrollXRef.current = Math.max(0, Math.min(maxScroll, scrollXRef.current));
          }

          renderCityScroll(ctx, snap.location, w, h, {
            scrollX: scrollXRef.current,
            hoveredHotspot: snap.hoveredHotspot,
            selectedHotspot: snap.selectedHotspot,
            isDusk: snap.isDusk,
            season: snap.season,
            timeSec: ts / 1000,
            dtSec,
            particles: particlesRef.current,
            ripples: ripplesRef.current,
            reducedMotion: snap.reducedMotion,
            hotspotBadges: snap.hotspotBadges,
          });
          drewAtLeastOnce = true;
        }
      } else {
        lastTs = ts;
      }
      rafId = requestAnimationFrame(draw);
    };
    rafId = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
    };
  }, []);

  const clampScroll = (next: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return Math.max(0, next);
    const rect = canvas.getBoundingClientRect();
    const scale = rect.height / SCROLL_VIRTUAL_HEIGHT;
    const max = Math.max(0, SCROLL_VIRTUAL_WIDTH * scale - rect.width);
    return Math.max(0, Math.min(max, next));
  };

  const setScrollImmediate = (next: number) => {
    const clamped = clampScroll(next);
    scrollXRef.current = clamped;
    setScrollX(clamped);
  };

  const glideScrollTo = (next: number) => {
    const clamped = clampScroll(next);
    scrollInertiaRef.current = { velocity: 0, active: false };
    if (reducedMotion) {
      setScrollImmediate(clamped);
    } else {
      targetScrollXRef.current = clamped;
    }
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    targetScrollXRef.current = null;
    scrollInertiaRef.current = { velocity: 0, active: false };
    velocityTrackerRef.current.reset();
    velocityTrackerRef.current.record(e.clientX, e.clientY, performance.now());
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events without active pointerId
    }
    dragRef.current = {
      dragging: true,
      startX: e.clientX,
      startScroll: scrollXRef.current,
      moved: false,
    };
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();

    if (dragRef.current.dragging) {
      const dx = e.clientX - dragRef.current.startX;
      if (Math.abs(dx) > 5) dragRef.current.moved = true;
      velocityTrackerRef.current.record(e.clientX, e.clientY, performance.now());
      scrollXRef.current = clampScroll(dragRef.current.startScroll - dx);
      return;
    }

    if (e.pointerType === "touch") return;

    const hit = hitTestCityHotspot(
      location.type,
      rect.width,
      rect.height,
      scrollXRef.current,
      e.clientX - rect.left,
      e.clientY - rect.top
    );
    setHoveredHotspot(hit ? hit.id : null);
  };

  const handleCanvasPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const wasMoved = dragRef.current.moved;
    const wasDragging = dragRef.current.dragging;
    dragRef.current.dragging = false;
    setScrollX(scrollXRef.current);

    if (wasDragging && wasMoved) {
      if (!reducedMotion) {
        const vel = velocityTrackerRef.current.computeVelocity(performance.now());
        if (Math.abs(vel.vx) > 48) {
          scrollInertiaRef.current = { velocity: -vel.vx, active: true };
        }
      }
      return;
    }

    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const hit = hitTestCityHotspot(
      location.type,
      rect.width,
      rect.height,
      scrollXRef.current,
      sx,
      sy
    );
    spawnInkTouchRipple(ripplesRef.current, sx, sy, hit ? "vermilion" : "gold", 30);
    if (hit) {
      playCue("wood_clack");
      setSelectedHotspot(hit.id);
      setSelectedNpcId(null);
      const scale = rect.height / SCROLL_VIRTUAL_HEIGHT;
      const targetCenterX = (hit.x + hit.width * 0.5) * scale;
      glideScrollTo(targetCenterX - rect.width * 0.5);
    }
  };

  // Keyboard 1-6 shortcuts to jump directly to the 6 city districts when no modal is open
  useEffect(() => {
    if (keyboardLocked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      const idx = Number(e.key) - 1;
      if (idx >= 0 && idx < hotspots.length) {
        const spot = hotspots[idx]!;
        e.preventDefault();
        playCue("wood_clack");
        setSelectedHotspot(spot.id);
        setSelectedNpcId(null);
        setFeedbackMsg(null);
        const canvas = canvasRef.current;
        if (canvas) {
          const rect = canvas.getBoundingClientRect();
          const scale = rect.height / SCROLL_VIRTUAL_HEIGHT;
          const targetCenterX = (spot.x + spot.width * 0.5) * scale;
          glideScrollTo(targetCenterX - rect.width * 0.5);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [keyboardLocked, hotspots]);

  const getHotspotLabel = (id: CityHotspotId): string => {
    switch (id) {
      case "gov":
        if (location.type === "sect") return t("cityScroll.hotspots.govSect");
        if (location.type === "stronghold" || location.type === "port") {
          return t("cityScroll.hotspots.govStronghold");
        }
        return t("cityScroll.hotspots.govCity");
      case "tavern":
        return t("cityScroll.hotspots.tavern");
      case "market":
        return t("cityScroll.hotspots.market");
      case "dojo":
        return location.type === "sect"
          ? t("cityScroll.hotspots.dojoSect")
          : t("cityScroll.hotspots.dojoCity");
      case "blacksmith":
        return t("cityScroll.hotspots.blacksmith");
      case "home":
        return location.type === "sect"
          ? t("cityScroll.hotspots.homeSect")
          : t("cityScroll.hotspots.homeCity");
    }
  };

  return (
    <div className="ir-city-view" data-testid="city-scroll-view">
      {/* Header Bar */}
      <header className="ir-hud-bar ir-city-hud-bar">
        <div className="ir-hud-group ir-city-hud-title">
          <strong style={{ fontSize: 18 }}>{location.name}</strong>
          <span className="ir-badge">
            {state.regions[location.regionId]?.name ?? location.regionId}
          </span>
          <span className="ir-badge">
            {ownerOrg ? ownerOrg.name : t("cityScroll.header.unclaimed")}
          </span>
          <span className="ir-city-hud-metrics" style={{ fontSize: 12, color: "rgba(235, 222, 198, 0.8)" }}>
            {t("cityScroll.header.prosperity")}{" "}
            <strong style={{ color: "#f2cf84" }}>{location.prosperity}</strong> ·{" "}
            {t("cityScroll.header.order")}{" "}
            <strong style={{ color: "#f2cf84" }}>{location.order}</strong> ·{" "}
            {t("cityScroll.header.granary")}{" "}
            <strong style={{ color: "#f2cf84" }}>{location.granary}</strong> ·{" "}
            {t("cityScroll.header.garrison")}{" "}
            <strong style={{ color: "#f2cf84" }}>{location.totalGarrison}</strong>
          </span>
        </div>

        <div className="ir-hud-group ir-city-hud-controls">
          <span className="ir-city-hud-player" style={{ fontSize: 13, fontWeight: 700 }}>
            {t("cityScroll.header.playerStatus", {
              name: player?.name ?? "",
              wealth: player?.wealth ?? 0,
              health: player?.health ?? 0,
              maxHealth: player?.maxHealth ?? 100,
            })}
          </span>
          <button
            type="button"
            className={`ir-ink-btn ${isDusk ? "active" : ""}`}
            onClick={() => {
              playCue(!isDusk ? "night_watch" : "bamboo_tick");
              setIsDusk((v) => !v);
            }}
            data-testid="city-dusk-toggle"
          >
            {isDusk ? t("cityScroll.header.dusk") : t("cityScroll.header.daylight")}
          </button>
          <SealStampButton
            label={t("cityScroll.header.exitCity")}
            onClick={onExitCity}
            className="ir-city-exit-btn"
            testId="exit-city-btn"
          />
        </div>
      </header>

      {/* Horizontal Ink-Wash City Scroll Canvas */}
      <div className="ir-city-canvas-wrap">
        <canvas
          ref={canvasRef}
          className="ir-city-canvas"
          style={{ width: "100%", height: "100%", display: "block", cursor: hoveredHotspot ? "pointer" : "grab" }}
          onPointerDown={handleCanvasPointerDown}
          onPointerMove={handleCanvasPointerMove}
          onPointerUp={handleCanvasPointerUp}
          onPointerCancel={() => {
            dragRef.current.dragging = false;
          }}
          onWheel={(e) => {
            targetScrollXRef.current = null;
            scrollInertiaRef.current = { velocity: 0, active: false };
            setScrollImmediate(scrollXRef.current + e.deltaY + e.deltaX);
          }}
          data-testid="city-scroll-canvas"
        />
      </div>

      {/* 6 Building Hotspot Wooden Plaques (with [1-6] hotkeys & contextual action beacons) */}
      <div className="ir-city-hotspot-strip">
        {hotspots.map((spot, idx) => {
          const isActive = selectedHotspot === spot.id && !selectedNpc;
          const isUnderlying = selectedHotspot === spot.id && Boolean(selectedNpc);
          const badgeInfo = hotspotBadges[spot.id] ?? null;
          return (
            <button
              key={spot.id}
              type="button"
              className={`ir-plaque-btn ${isActive ? "active" : ""}`}
              style={
                isUnderlying
                  ? { borderColor: "#f2cf84", boxShadow: "inset 0 -2px 0 #f2cf84" }
                  : undefined
              }
              onClick={() => {
                playCue("wood_clack");
                setSelectedHotspot(spot.id);
                setSelectedNpcId(null);
                setFeedbackMsg(null);
                setNpcSpeech(null);
                const canvas = canvasRef.current;
                if (canvas) {
                  const rect = canvas.getBoundingClientRect();
                  const scale = rect.height / SCROLL_VIRTUAL_HEIGHT;
                  const targetCenterX = (spot.x + spot.width * 0.5) * scale;
                  glideScrollTo(targetCenterX - rect.width * 0.5);
                }
              }}
              data-testid={`hotspot-btn-${spot.id}`}
            >
              <span className="ir-dock-kbd" style={{ marginLeft: 0, marginRight: 2 }} aria-hidden="true">
                {idx + 1}
              </span>
              <span>{getHotspotLabel(spot.id)}</span>
              {badgeInfo && (
                <span className={`ir-city-badge-pill ir-city-badge-pill--${badgeInfo.tone}`}>
                  {badgeInfo.text}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Lower Split: Resident Wooden Plaques (Left) & Interaction Panel (Right) */}
      <div className="ir-city-lower">
        <section className="ir-woodblock-panel ir-city-pane" data-testid="city-residents-pane">
          <h3 style={{ margin: "0 0 8px 0", fontSize: 15 }}>
            {t("cityScroll.residents.heading", { count: residents.length })}
          </h3>
          <div className="ir-plaque-list">
            {residents.map((npc) => {
              const isSelf = npc.id === state.playerCharId;
              const isSel = selectedNpc?.id === npc.id;
              const npcIdentity = resolveDaYinIdentity(state, npc.id);
              const rankText = npcIdentity.realPostTitle;
              const relScore =
                !isSelf && player ? getRelationshipScore(state, npc.id, player.id) : 0;
              const relBadgeKind = !isSelf ? getPlayerRelationBadgeKind(player, npc) : null;
              const relBadgeLabel =
                relBadgeKind === "master"
                  ? t("cityScroll.phase1.relationBadges.master")
                  : relBadgeKind === "disciple"
                  ? t("cityScroll.phase1.relationBadges.disciple")
                  : relBadgeKind === "parent"
                  ? t("cityScroll.phase1.relationBadges.parent")
                  : relBadgeKind === "child"
                  ? t("cityScroll.phase1.relationBadges.child")
                  : relBadgeKind === "sworn_older_m"
                  ? t("cityScroll.phase1.relationBadges.sworn_older_m")
                  : relBadgeKind === "sworn_older_f"
                  ? t("cityScroll.phase1.relationBadges.sworn_older_f")
                  : relBadgeKind === "sworn_younger_m"
                  ? t("cityScroll.phase1.relationBadges.sworn_younger_m")
                  : relBadgeKind === "sworn_younger_f"
                  ? t("cityScroll.phase1.relationBadges.sworn_younger_f")
                  : null;
              const isSameOrg = Boolean(!isSelf && player?.orgId && npc.orgId === player.orgId);
              const bondTag = relBadgeLabel
                ? { text: relBadgeLabel, color: "#8F221D", bg: "#f9e3d8" }
                : relScore <= -15
                ? { text: t("cityScroll.residents.bondFeud"), color: "#9e1c16", bg: "#f9dad7" }
                : relScore >= 15
                ? { text: t("cityScroll.residents.bondGratitude"), color: "#2d5f43", bg: "#dfeee5" }
                : isSameOrg
                ? { text: t("cityScroll.residents.bondSameOrg"), color: "#2e5b88", bg: "#ddeaf6" }
                : null;
              return (
                <button
                  key={npc.id}
                  type="button"
                  className={`ir-resident-card ${isSel ? "active" : ""}`}
                  onClick={() => {
                    playCue("bamboo_tick");
                    setFeedbackMsg(null);
                    setNpcSpeech(null);
                    setSelectedNpcId((prev) => (prev === npc.id ? null : npc.id));
                  }}
                  data-testid={`resident-plaque-${npc.id}`}
                >
                  <PortraitCanvas character={npc} width={42} height={50} />
                  <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
                    <div style={{ fontSize: 13.5, fontWeight: 700, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 4 }}>
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                        {npc.name}
                        {isSelf ? t("cityScroll.residents.selfSuffix") : ""}
                        {bondTag && (
                          <span
                            style={{
                              fontSize: 10,
                              padding: "0 4px",
                              borderRadius: 3,
                              fontWeight: 700,
                              color: isSel ? "#fff2d0" : bondTag.color,
                              backgroundColor: isSel ? "rgba(0,0,0,0.28)" : bondTag.bg,
                              border: `1px solid ${isSel ? "rgba(255,230,170,0.45)" : bondTag.color}`,
                            }}
                          >
                            {bondTag.text}
                          </span>
                        )}
                      </span>
                      {!isSelf && (
                        <span style={{ fontSize: 11, opacity: 0.85 }}>
                          {t("cityScroll.residents.affinity", { value: npc.affinityToPlayer })}
                        </span>
                      )}
                    </div>
                    <span
                      style={{
                        fontSize: 11.5,
                        opacity: 0.86,
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 5,
                        minWidth: 0,
                        maxWidth: "100%",
                      }}
                      title={npcIdentity.fullPatent}
                    >
                      <span
                        className={getAttireDotClass(npcIdentity.attireTier)}
                        aria-hidden="true"
                      />
                      <span
                        style={{
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {t("cityScroll.residents.statsShort", {
                          rank: rankText,
                          martial: npc.stats.martial,
                          intellect: npc.stats.intellect,
                        })}
                      </span>
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        <section
          className="ir-woodblock-panel ir-city-pane ir-city-pane--action"
          data-testid="city-action-pane"
        >
          {feedbackMsg && !selectedNpc && (
            <div className="ir-city-feedback-docked" data-testid="city-feedback-msg">
              <span style={{ flex: 1 }}>{feedbackMsg}</span>
              <button
                type="button"
                className="ir-toast-close"
                style={{ color: "#4E463D" }}
                aria-label={t("common:actions.close")}
                onClick={() => setFeedbackMsg(null)}
              >
                ×
              </button>
            </div>
          )}
          <div className="ir-city-pane-scroll">
            {activeMission &&
              activeMission.status === "accepted" &&
              (() => {
                const mStatus = checkCouncilMissionStatus(state, state.playerCharId);
                const mEst = estimateCouncilMission(state, activeMission, state.playerCharId);
                const fieldOp = canExecuteCouncilFieldOperation(state);
                const persuadeChar =
                  activeMission.category === "persuade" && activeMission.targetCharId
                    ? state.characters[activeMission.targetCharId]
                    : undefined;
                const persuadeHere = Boolean(
                  persuadeChar && persuadeChar.alive && persuadeChar.locationId === location.id
                );
                const domesticHere = Boolean(
                  activeMission.category === "domestic" &&
                    player?.orgId &&
                    location.ownerOrgId === player.orgId &&
                    (!mEst.targetLocationId || mEst.targetLocationId === location.id)
                );
                const tradeHere = Boolean(
                  activeMission.category === "trade" &&
                    (!mEst.targetLocationId || mEst.targetLocationId === location.id)
                );

                return (
                  <div
                    className="ir-aged-card"
                    style={{
                      padding: "8px 12px",
                      marginBottom: 10,
                      borderColor: mStatus.ready ? "#2D6A4F" : "#b8312a",
                      backgroundColor: mStatus.ready ? "#edf7f1" : "#f7ece0",
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 10,
                      flexWrap: "wrap",
                    }}
                    data-testid="city-active-mission-banner"
                  >
                    <div style={{ fontSize: 12.5, flex: "1 1 240px" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <strong style={{ color: mStatus.ready ? "#2D6A4F" : "#8F221D" }}>
                          {isSovereign
                            ? t("cityScroll.mission.sovereignBannerTag")
                            : t("cityScroll.mission.bannerTag")}
                        </strong>
                        <strong>{activeMission.title}</strong>
                        <span
                          className="ir-badge"
                          style={{
                            borderColor: mStatus.ready ? "#2D6A4F" : "#8A5A1A",
                            color: mStatus.ready ? "#1E513A" : "#8A5A1A",
                            backgroundColor: mStatus.ready ? "#dcefe4" : "rgba(255,248,235,0.8)",
                          }}
                        >
                          {mStatus.ready
                            ? isSovereign
                              ? t("cityScroll.mission.sovereignReadyBadge")
                              : t("cityScroll.mission.readyBadge")
                            : t("cityScroll.mission.pendingBadge", { days: mStatus.daysRemaining })}
                        </span>
                        <span style={{ color: "#4E463D" }}>
                          {isSovereign
                            ? t("cityScroll.mission.sovereignReward", {
                                merit: activeMission.rewardMerit,
                                silver: activeMission.rewardSilver,
                              })
                            : t("cityScroll.mission.reward", {
                                merit: activeMission.rewardMerit,
                                silver: activeMission.rewardSilver,
                              })}
                        </span>
                      </div>
                      {!mStatus.ready && (
                        <div style={{ fontSize: 11.5, color: "#5B5146", marginTop: 3 }}>
                          {t(`council.missionHowTo.${activeMission.category}`, {
                            defaultValue: activeMission.description,
                          })}
                          {mEst.targetLocationName && mEst.targetLocationId !== location.id && (
                            <strong style={{ marginLeft: 6, color: "#8F221D" }}>
                              ({t("cityScroll.mission.targetLocHint", { loc: mEst.targetLocationName })})
                            </strong>
                          )}
                        </div>
                      )}
                    </div>
                    <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                      {mStatus.ready ? (
                        <SealStampButton
                          label={
                            isSovereign
                              ? t("cityScroll.mission.sovereignClaimNowBtn")
                              : t("cityScroll.mission.claimNowBtn")
                          }
                          onClick={() => {
                            onMutateState((draft) => {
                              const res = completeCouncilMission(draft, draft.playerCharId);
                              playCue(res.ok ? "seal_stamp" : "alert");
                              setFeedbackMsg(res.message);
                              return res.ok ? res.message : null;
                            });
                          }}
                          testId="city-mission-claim-btn"
                        />
                      ) : fieldOp.supported && fieldOp.atEligibleLocation && fieldOp.actionKind ? (
                        <SealStampButton
                          label={t(`cityScroll.mission.fieldOpBtn.${fieldOp.actionKind}`, {
                            cost: fieldOp.staminaCost,
                          })}
                          disabled={!fieldOp.ok}
                          title={fieldOp.reason}
                          onClick={() => {
                            onMutateState((draft) => {
                              const res = executeCouncilFieldOperation(
                                draft,
                                undefined,
                                defaultNarrativeProvider
                              );
                              if (!res.ok) {
                                playCue("alert");
                                setFeedbackMsg(res.message);
                              } else {
                                playCue("blade_clash");
                              }
                              return null;
                            });
                          }}
                          testId="city-mission-field-op-btn"
                        />
                      ) : domesticHere && selectedHotspot !== "gov" ? (
                        <button
                          type="button"
                          className="ir-plaque-btn"
                          style={{ padding: "3px 9px", fontSize: 11.5 }}
                          onClick={() => {
                            playCue("wood_clack");
                            setSelectedNpcId(null);
                            setSelectedHotspot("gov");
                          }}
                          data-testid="city-mission-jump-gov-btn"
                        >
                          {t("cityScroll.mission.jumpDomesticBtn")}
                        </button>
                      ) : tradeHere && selectedHotspot !== "market" ? (
                        <button
                          type="button"
                          className="ir-plaque-btn"
                          style={{ padding: "3px 9px", fontSize: 11.5 }}
                          onClick={() => {
                            playCue("wood_clack");
                            setSelectedNpcId(null);
                            setSelectedHotspot("market");
                          }}
                          data-testid="city-mission-jump-market-btn"
                        >
                          {t("cityScroll.mission.jumpMarketBtn")}
                        </button>
                      ) : persuadeHere && persuadeChar && selectedNpcId !== persuadeChar.id ? (
                        <button
                          type="button"
                          className="ir-plaque-btn"
                          style={{ padding: "3px 9px", fontSize: 11.5 }}
                          onClick={() => {
                            playCue("wood_clack");
                            setSelectedNpcId(persuadeChar.id);
                          }}
                          data-testid="city-mission-meet-target-btn"
                        >
                          {t("cityScroll.mission.meetTargetBtn", { name: persuadeChar.name })}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="ir-plaque-btn"
                        style={{ padding: "3px 9px", fontSize: 11.5 }}
                        onClick={() => {
                          playCue("wood_clack");
                          onOpenCouncil();
                        }}
                      >
                        {isSovereign
                          ? t("cityScroll.mission.sovereignReportBtn")
                          : t("cityScroll.mission.reportBtn")}
                      </button>
                    </div>
                  </div>
                );
              })()}

            {player && isCharacterImprisoned(state, player.id) && (
              <div
                className="ir-aged-card"
                style={{
                  padding: "9px 12px",
                  borderColor: "#B8312A",
                  background: "linear-gradient(180deg, #fdf1ea 0%, #f6dfd3 100%)",
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
                data-testid="imprisonment-banner"
              >
                <strong style={{ fontSize: 13, color: "#8F221D" }}>
                  {t("cityScroll.phase1.imprisonBanner")}
                </strong>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="ir-ink-btn"
                    data-testid="imprison-rest-day-btn"
                    onClick={() => {
                      onMutateState((draft) => {
                        const res = restInPrisonDay(draft, simHooks, defaultNarrativeProvider);
                        playCue(res.released ? "seal_stamp" : "wood_clack");
                        if (res.message) setFeedbackMsg(res.message);
                        return res.released ? res.message : null;
                      });
                    }}
                  >
                    {t("cityScroll.phase1.imprisonRestDayBtn")}
                  </button>
                  <button
                    type="button"
                    className="ir-ink-btn"
                    onClick={() => {
                      onMutateState((draft) => {
                        const res = resolveImprisonment(draft, "ransom");
                        playCue(res.escaped ? "coin_clink" : "alert");
                        setFeedbackMsg(res.message);
                        return res.escaped ? res.message : null;
                      });
                    }}
                  >
                    {t("cityScroll.phase1.imprisonRansomBtn")}
                  </button>
                  <SealStampButton
                    label={t("cityScroll.phase1.imprisonJailbreakBtn")}
                    disabled={
                      hasAttemptedJailbreakToday(state, player.id) ||
                      player.health < 20
                    }
                    title={
                      hasAttemptedJailbreakToday(state, player.id)
                        ? t("sim:time.imprisonJailbreakCooldown")
                        : undefined
                    }
                    onClick={() => {
                      onMutateState((draft) => {
                        const res = resolveImprisonment(draft, "jailbreak");
                        playCue(res.escaped ? "stealth_step" : "alert");
                        setFeedbackMsg(res.message);
                        return res.escaped ? res.message : null;
                      });
                    }}
                  />
                </div>
              </div>
            )}

            {selectedNpc ? (
              <CityNpcDrawerPanel
                state={state}
                location={location}
                player={player}
                selectedNpc={selectedNpc}
                underlyingBuildingLabel={getHotspotLabel(selectedHotspot)}
                feedbackMsg={feedbackMsg}
                npcSpeech={npcSpeech}
                onSetFeedbackMsg={setFeedbackMsg}
                onSetNpcSpeech={setNpcSpeech}
                onBackToBuilding={() => {
                  setSelectedNpcId(null);
                  setNpcSpeech(null);
                  setFeedbackMsg(null);
                }}
                onMutateState={onMutateState}
                onOpenMemoryGraph={onOpenMemoryGraph}
              />
            ) : selectedHotspot === "gov" ? (
              <CityHallPanel
                state={state}
                location={location}
                simHooks={simHooks}
                player={player}
                ownerOrg={ownerOrg}
                ruler={ruler}
                govHeadingLabel={getHotspotLabel("gov")}
                onSetFeedbackMsg={setFeedbackMsg}
                onMutateState={onMutateState}
                onOpenCouncil={onOpenCouncil}
                onOpenMarketModal={onOpenMarketModal}
                onLaunchBattle={onLaunchBattle}
              />
            ) : selectedHotspot === "tavern" ? (
              <CityTavernPanel
                state={state}
                location={location}
                residents={residents}
                tavernRumor={tavernRumor}
                tavernIntelNotes={tavernIntelNotes}
                onSetTavernRumor={setTavernRumor}
                onSetTavernIntelNotes={setTavernIntelNotes}
                onSetFeedbackMsg={setFeedbackMsg}
                onMutateState={onMutateState}
                onOpenFullGazette={onOpenFullGazette}
              />
            ) : selectedHotspot === "market" ? (
              <CityMarketPanel
                state={state}
                location={location}
                player={player}
                onSetFeedbackMsg={setFeedbackMsg}
                onMutateState={onMutateState}
                onOpenMarketModal={onOpenMarketModal}
              />
            ) : selectedHotspot === "dojo" ? (
              <CityDojoPanel
                state={state}
                location={location}
                player={player}
                residents={residents}
                dojoHeadingLabel={getHotspotLabel("dojo")}
                onSetFeedbackMsg={setFeedbackMsg}
                onJumpHome={() => setSelectedHotspot("home")}
                onMutateState={onMutateState}
              />
            ) : selectedHotspot === "blacksmith" ? (
              <CityBlacksmithPanel
                state={state}
                location={location}
                player={player}
                onSetFeedbackMsg={setFeedbackMsg}
                onMutateState={onMutateState}
              />
            ) : (
              <CityHomePanel
                state={state}
                simHooks={simHooks}
                player={player}
                homeHeadingLabel={getHotspotLabel("home")}
                onSetFeedbackMsg={setFeedbackMsg}
                onMutateState={onMutateState}
                onOpenSaveLoad={onOpenSaveLoad}
              />
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
