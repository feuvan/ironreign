import React, { useEffect, useMemo, useRef, useState } from "react";
import { pentatonicSynth, playCue } from "../../audio/pentatonicSynth";
import { useTranslation } from "../../i18n";
import {
  getCityHotspots,
  hitTestCityHotspot,
  renderCityScroll,
  SCROLL_VIRTUAL_HEIGHT,
  SCROLL_VIRTUAL_WIDTH,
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
import { canLaunchCampaign, getAdjacentLocationIds } from "../../sim/battle";
import {
  acceptBountyContract,
  canPromote,
  changeTrack,
  checkCouncilMissionStatus,
  completeCouncilMission,
  estimateCouncilMission,
  executeRankZeroDuty,
  getActiveCouncilMission,
  getCharacterMerit,
  getPromotionThreshold,
  hasExecutedRankZeroDutyToday,
  infiltrateCityUnrest,
  recruitDisciple,
} from "../../sim/career";
import {
  getActiveInnerArtIds,
  getArtNextLevelXp,
  getCharacterBonusDelta,
  getEffectiveStats,
  getEquipmentPreviewDelta,
  toggleEquippedInnerArt,
} from "../../sim/characterStats";
import {
  executeDomesticAction,
  hasExecutedDomesticToday,
  type DomesticActionKind,
} from "../../sim/economy";
import {
  canExecuteCouncilFieldOperation,
  canInitiateVoluntaryDuel,
  executeCouncilFieldOperation,
  hasDueledTargetToday,
  initiateVoluntaryDuel,
  isFriendlySparringMatch,
} from "../../sim/duel";
import {
  getPlayerRelationBadgeKind,
  hasVerticalKinOrMentorBond,
  isSwornSiblingPair,
  type PlayerRelationBadgeKind,
} from "../../sim/honorifics";
import { getRelationshipScore } from "../../sim/memoryGraph";
import { defaultNarrativeProvider } from "../../sim/narrative";
import {
  canInitiateVoluntaryDebate,
  canScoutDebateTarget,
  getScoutedDebateLeverage,
  initiateVoluntaryDebate,
  scoutDebateTarget,
} from "../../sim/rhetoric";
import {
  apprenticeToMaster,
  buyMarketItem,
  canApprenticeToMaster,
  canRecruitCompanion,
  canSwearBrotherhood,
  dismissCompanion,
  getBlacksmithItemPrice,
  getConscriptQuote,
  getEffectiveMarketSpotBuyPrice,
  getLocationGazette,
  getPrimaryStatForArt,
  getRecruitableTroopTypes,
  getResidentsAtLocation,
  giftResident,
  hasAttemptedJailbreakToday,
  hasConscriptedAtToday,
  hasDrunkInTavernToday,
  hasGiftedToday,
  hasQuickRestedToday,
  hasStudiedManualToday,
  hasTalkedWithToday,
  hasTrainedToday,
  isCharacterImprisoned,
  playerConscriptTroops,
  recruitCompanion,
  resolveImprisonment,
  restAtHome,
  restInPrisonDay,
  sellMarketItem,
  studyManual,
  swearBrotherhood,
  talkToResident,
  tavernDrink,
  TRAIN_MIN_HEALTH,
  trainCharacterArt,
  visitBlacksmith,
} from "../../sim/timeEngine";
import type {
  Character,
  CharacterArts,
  Location,
  Season,
  SimHooks,
  TroopType,
  WorldState,
} from "../../sim/types";
import { InkSelect } from "./InkSelect";
import { PortraitCanvas } from "./PortraitCanvas";
import { SealStampButton } from "./SealStampButton";

export interface CityScrollViewProps {
  state: WorldState;
  location: Location;
  simHooks: SimHooks;
  seasonOverride?: Season | null;
  keyboardLocked?: boolean;
  onMutateState: (updater: (draft: WorldState) => string | null) => void;
  onAdvanceOneDay: () => void;
  onOpenCouncil: () => void;
  onOpenMarketModal: (tab?: "trade" | "domestic") => void;
  onOpenMemoryGraph?: (charId?: string) => void;
  onLaunchBattle?: (locationId: string, isSiege: boolean) => void;
  onOpenSaveLoad: () => void;
  onOpenFullGazette: () => void;
  onExitCity: () => void;
}

const KNOWN_LEVERAGE_KEYS = new Set(["greed", "old_favor", "rival_fear", "manual_lust"]);

const DOMESTIC_QUICK_SPECS: Array<{ kind: DomesticActionKind; cost: number }> = [
  { kind: "reclaim_land", cost: 200 },
  { kind: "promote_commerce", cost: 240 },
  { kind: "fortify_wall", cost: 280 },
  { kind: "patrol_order", cost: 150 },
];

type DebateStakesKey = "discourse" | "recruit" | "alliance";

export const CityScrollView: React.FC<CityScrollViewProps> = ({
  state,
  location,
  simHooks,
  seasonOverride,
  keyboardLocked = false,
  onMutateState,
  onAdvanceOneDay: _onAdvanceOneDay,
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
  const [npcSpeech, setNpcSpeech] = useState<{ charId: string; text: string; tone?: "good" | "warn" } | null>(null);
  const [tavernRumor, setTavernRumor] = useState<string | null>(null);
  const [giftSilverAmount, setGiftSilverAmount] = useState<number>(100);
  const [debateStakes, setDebateStakes] = useState<DebateStakesKey>("discourse");
  const [tavernIntelNotes, setTavernIntelNotes] = useState<string[]>([]);
  const [scoutTargetId, setScoutTargetId] = useState<string>("");
  const [dojoOpponentId, setDojoOpponentId] = useState<string>("");
  const [smithFilter, setSmithFilter] = useState<"all" | "weapon" | "armor" | "steed">("all");
  const [battleTargetLocId, setBattleTargetLocId] = useState<string>("");
  const [confirmOutnumberedLaunch, setConfirmOutnumberedLaunch] = useState<boolean>(false);
  const [confirmCrossTrackJoin, setConfirmCrossTrackJoin] = useState<boolean>(false);
  const [conscriptTroopType, setConscriptTroopType] = useState<TroopType>("sword_shield");
  const [selectedTrainArt, setSelectedTrainArt] = useState<keyof CharacterArts>("combat");
  useEffect(() => {
    setConfirmCrossTrackJoin(false);
  }, [location.id]);
  const recruitableTroops = useMemo(
    () => getRecruitableTroopTypes(state, location.id),
    [state, location.id]
  );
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

  const cityRenderRef = useRef({
    location,
    scrollX,
    hoveredHotspot,
    selectedHotspot,
    isDusk,
    season,
    keyboardLocked,
    reducedMotion,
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

  useEffect(() => {
    setConfirmOutnumberedLaunch(false);
  }, [battleTargetLocId, location.id]);
  const localGazette = useMemo(
    () => getLocationGazette(state, location.id),
    [state, location.id]
  );

  const marketEntries = useMemo(() => {
    return Object.keys(location.marketPrices)
      .map((itemId) => ({
        itemId,
        def: state.items[itemId],
        price: location.marketPrices[itemId] ?? 50,
        stock: location.marketStock[itemId] ?? 0,
      }))
      .sort((a, b) => (a.def?.name ?? a.itemId).localeCompare(b.def?.name ?? b.itemId));
  }, [location.marketPrices, location.marketStock, state.items]);

  const smithItems = useMemo(() => {
    return Object.values(state.items)
      .filter((it) => it.kind === "weapon" || it.kind === "armor" || it.kind === "steed")
      .sort((a, b) => a.tier - b.tier || a.basePrice - b.basePrice);
  }, [state.items]);

  const giftableItems = useMemo(() => {
    if (!player) return [];
    const counts = new Map<string, number>();
    for (const tid of player.treasures) {
      const def = state.items[tid];
      if (!def || def.kind === "gift" || def.kind === "specialty" || def.kind === "treasure") {
        counts.set(tid, (counts.get(tid) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries()).map(([id, count]) => ({
      id,
      count,
      name: state.items[id]?.name ?? id,
    }));
  }, [player, state.items]);

  const scoutCandidates = useMemo(() => {
    const localNonPlayer = residents.filter((r) => r.id !== state.playerCharId);
    if (localNonPlayer.length > 0) return localNonPlayer;
    return Object.values(state.characters)
      .filter((c) => c.alive && c.id !== state.playerCharId)
      .sort((a, b) => b.fame - a.fame)
      .slice(0, 15);
  }, [residents, state.characters, state.playerCharId]);

  const effectiveScoutTargetId = useMemo(() => {
    if (scoutTargetId && scoutCandidates.some((c) => c.id === scoutTargetId)) {
      return scoutTargetId;
    }
    return scoutCandidates[0]?.id ?? "";
  }, [scoutTargetId, scoutCandidates]);

  const localSparringCandidates = useMemo(
    () => residents.filter((r) => r.id !== state.playerCharId),
    [residents, state.playerCharId]
  );

  const effectiveDojoOpponentId = useMemo(() => {
    if (dojoOpponentId && localSparringCandidates.some((c) => c.id === dojoOpponentId)) {
      return dojoOpponentId;
    }
    const martialSort = localSparringCandidates
      .slice()
      .sort((a, b) => {
        const aDueled = hasDueledTargetToday(state, a.id) ? 1 : 0;
        const bDueled = hasDueledTargetToday(state, b.id) ? 1 : 0;
        if (aDueled !== bDueled) return aDueled - bDueled;
        return b.stats.martial - a.stats.martial;
      });
    return martialSort[0]?.id ?? "";
  }, [dojoOpponentId, localSparringCandidates, state]);

  const hostileLocationTargets = useMemo(() => {
    const pOrg = player?.orgId;
    const adjSet = new Set(getAdjacentLocationIds(state, location.id));
    return Object.values(state.locations)
      .filter((l) => !(pOrg && l.ownerOrgId === pOrg) && l.rulerCharId !== state.playerCharId)
      .sort((a, b) => {
        const aAdj = adjSet.has(a.id) ? 0 : 1;
        const bAdj = adjSet.has(b.id) ? 0 : 1;
        if (aAdj !== bAdj) return aAdj - bAdj;
        const da = Math.hypot(a.x - location.x, a.y - location.y);
        const db = Math.hypot(b.x - location.x, b.y - location.y);
        return da - db;
      })
      .slice(0, 12);
  }, [state, player?.orgId, state.playerCharId, location.id, location.x, location.y]);

  const effectiveBattleTargetLocId = useMemo(() => {
    if (
      battleTargetLocId &&
      hostileLocationTargets.some((l) => l.id === battleTargetLocId)
    ) {
      return battleTargetLocId;
    }
    return hostileLocationTargets[0]?.id ?? "";
  }, [battleTargetLocId, hostileLocationTargets]);

  const getCachedLeverage = (charId: string): string[] => {
    return getScoutedDebateLeverage(state, charId);
  };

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
          const badgeInfo: { text: string; tone: "jade" | "gold" | "crimson" } | null = (() => {
            if (spot.id === "gov") {
              if (activeMissionStatus?.ready) {
                return { text: t("cityScroll.badges.reportMission"), tone: "jade" };
              }
              if (promoCheck?.eligible) {
                return { text: t("cityScroll.badges.canPromote"), tone: "gold" };
              }
            } else if (spot.id === "tavern" && !hasDrunkInTavernToday(state)) {
              return { text: t("cityScroll.badges.canDrink"), tone: "gold" };
            } else if (spot.id === "dojo" && !hasTrainedToday(state) && (player?.health ?? 0) >= 20) {
              return { text: t("cityScroll.badges.canTrain"), tone: "gold" };
            } else if (spot.id === "home" && (player?.health ?? 100) < 35) {
              return { text: t("cityScroll.badges.restAdvised"), tone: "crimson" };
            }
            return null;
          })();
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
                // Smoothly center the selected building on the upper panorama scroll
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
              const rankText =
                npc.title ??
                state.tracks[npc.track]?.ranks.find((r) => r.rank === npc.rank)?.title ??
                "";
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
                    <span style={{ fontSize: 11.5, opacity: 0.82 }}>
                      {t("cityScroll.residents.statsShort", {
                        rank: rankText,
                        martial: npc.stats.martial,
                        intellect: npc.stats.intellect,
                      })}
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
          {activeMission && activeMission.status === "accepted" && (() => {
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
                      {t("cityScroll.mission.bannerTag")}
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
                        ? t("cityScroll.mission.readyBadge")
                        : t("cityScroll.mission.pendingBadge", { days: mStatus.daysRemaining })}
                    </span>
                    <span style={{ color: "#4E463D" }}>
                      {t("cityScroll.mission.reward", {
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
                      label={t("cityScroll.mission.claimNowBtn")}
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
                    {t("cityScroll.mission.reportBtn")}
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
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }} data-testid="npc-drawer">
              <div style={{ display: "flex", gap: 14, alignItems: "flex-start" }}>
                <PortraitCanvas character={selectedNpc} width={110} height={132} />
                <div style={{ flex: 1, fontSize: 13, lineHeight: 1.6 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <strong style={{ fontSize: 17, display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <span>
                        {selectedNpc.name}
                        {selectedNpc.courtesyName
                          ? t("cityScroll.npc.courtesyName", { name: selectedNpc.courtesyName })
                          : ""}
                      </span>
                      {(() => {
                        const kind: PlayerRelationBadgeKind | null = getPlayerRelationBadgeKind(
                          player,
                          selectedNpc
                        );
                        if (!kind) return null;
                        const label =
                          kind === "master"
                            ? t("cityScroll.phase1.relationBadges.master")
                            : kind === "disciple"
                            ? t("cityScroll.phase1.relationBadges.disciple")
                            : kind === "parent"
                            ? t("cityScroll.phase1.relationBadges.parent")
                            : kind === "child"
                            ? t("cityScroll.phase1.relationBadges.child")
                            : kind === "sworn_older_m"
                            ? t("cityScroll.phase1.relationBadges.sworn_older_m")
                            : kind === "sworn_older_f"
                            ? t("cityScroll.phase1.relationBadges.sworn_older_f")
                            : kind === "sworn_younger_m"
                            ? t("cityScroll.phase1.relationBadges.sworn_younger_m")
                            : t("cityScroll.phase1.relationBadges.sworn_younger_f");
                        return (
                          <span
                            style={{
                              fontSize: 11,
                              padding: "1px 6px",
                              borderRadius: 3,
                              fontWeight: 700,
                              color: "#8F221D",
                              backgroundColor: "#f9e3d8",
                              border: "1px solid #8F221D",
                            }}
                            data-testid="npc-relation-badge"
                          >
                            {label}
                          </span>
                        );
                      })()}
                    </strong>
                    <button
                      type="button"
                      className="ir-ink-btn"
                      onClick={() => {
                        setSelectedNpcId(null);
                        setNpcSpeech(null);
                        setFeedbackMsg(null);
                      }}
                    >
                      ← {t("cityScroll.npc.backToSpecificBuilding", { building: getHotspotLabel(selectedHotspot) })}
                    </button>
                  </div>
                  <div style={{ color: "#8F221D", fontWeight: 600 }}>
                    {t("cityScroll.npc.meta", {
                      track: state.tracks[selectedNpc.track]?.name ?? selectedNpc.track,
                      org: selectedNpc.orgId
                        ? state.organizations[selectedNpc.orgId]?.name ?? t("shared.unaffiliated")
                        : t("shared.unaffiliated"),
                      affinity: selectedNpc.affinityToPlayer,
                    })}
                  </div>
                  <div style={{ marginTop: 4 }}>
                    {(() => {
                      const eff = getEffectiveStats(state, selectedNpc);
                      return t("cityScroll.npc.statsLine", {
                        martial: eff.martial,
                        command: eff.command,
                        intellect: eff.intellect,
                        politics: eff.politics,
                        charm: eff.charm,
                      });
                    })()}
                  </div>
                  <div style={{ color: "#4E463D", marginTop: 4 }}>{selectedNpc.bio}</div>
                </div>
              </div>

              {/* Single Unified Contextual NPC Speech & Action Feedback Card */}
              {(() => {
                const activeSpeech =
                  npcSpeech && npcSpeech.charId === selectedNpc.id ? npcSpeech : null;
                const displayLine = activeSpeech?.text ?? feedbackMsg;
                if (!displayLine) return null;
                const isWarn = activeSpeech?.tone === "warn";
                return (
                  <div
                    className="ir-aged-card"
                    style={{
                      padding: "9px 12px",
                      borderLeft: `3.5px solid ${isWarn ? "#B8312A" : "#2D4C3E"}`,
                      background: "linear-gradient(180deg, #fcf7ec 0%, #f1e5ce 100%)",
                      fontSize: 13,
                      lineHeight: 1.55,
                      color: "#2B231B",
                      display: "flex",
                      alignItems: "flex-start",
                      gap: 8,
                    }}
                    data-testid="city-feedback-msg"
                  >
                    <span style={{ flex: 1 }}>{displayLine}</span>
                    <button
                      type="button"
                      className="ir-toast-close"
                      style={{ color: "#4E463D" }}
                      aria-label={t("common:actions.close")}
                      onClick={() => {
                        setNpcSpeech(null);
                        setFeedbackMsg(null);
                      }}
                    >
                      ×
                    </button>
                  </div>
                );
              })()}

              {selectedNpc.id !== state.playerCharId && (
                <div
                  className="ir-aged-card"
                  style={{ padding: 10, display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}
                >
                  {(() => {
                    const alreadyTalkedToday = hasTalkedWithToday(state, selectedNpc.id);
                    const lowStamina = (player?.health ?? 0) < 10;
                    return (
                      <SealStampButton
                        label={
                          alreadyTalkedToday
                            ? t("cityScroll.npc.talkAlready")
                            : lowStamina
                            ? t("cityScroll.npc.talkLowStamina")
                            : t("cityScroll.npc.talkBtn")
                        }
                        disabled={alreadyTalkedToday || lowStamina}
                        onClick={() => {
                          onMutateState((draft) => {
                            const res = talkToResident(draft, selectedNpc.id);
                            playCue(res.ok ? "wood_clack" : "alert");
                            const line = res.ok
                              ? t("cityScroll.npc.talkFeedback", {
                                  text: res.text,
                                  cost: res.staminaCost,
                                })
                              : res.text;
                            setNpcSpeech({
                              charId: selectedNpc.id,
                              text: line,
                              tone: res.ok ? "good" : "warn",
                            });
                            setFeedbackMsg(null);
                            return null;
                          });
                        }}
                        testId="npc-talk-btn"
                      />
                    );
                  })()}

                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <div style={{ display: "flex", gap: 4 }}>
                      {[50, 100, 200].map((amt) => (
                        <button
                          key={amt}
                          type="button"
                          className={`ir-ink-btn ${giftSilverAmount === amt ? "active" : ""}`}
                          style={{ padding: "3px 8px", fontSize: 12 }}
                          onClick={() => {
                            playCue("bamboo_tick");
                            setGiftSilverAmount(amt);
                          }}
                        >
                          {t("cityScroll.npc.giftSilverOption", { amount: amt })}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      className="ir-plaque-btn"
                      disabled={hasGiftedToday(state, selectedNpc.id)}
                      title={
                        hasGiftedToday(state, selectedNpc.id)
                          ? t("sim:time.giftAlreadyToday", { name: selectedNpc.name })
                          : undefined
                      }
                      onClick={() => {
                        onMutateState((draft) => {
                          const res = giftResident(draft, selectedNpc.id, {
                            silver: giftSilverAmount,
                          });
                          playCue(res.ok ? "coin_clink" : "alert");
                          setNpcSpeech({
                            charId: selectedNpc.id,
                            text: res.message,
                            tone: res.ok ? "good" : "warn",
                          });
                          setFeedbackMsg(null);
                          return null;
                        });
                      }}
                      data-testid="npc-gift-silver-btn"
                    >
                      {t("cityScroll.npc.giftSilverBtn")}
                    </button>
                  </div>

                  {/* Phase 1 Social Milestones: Swear Brotherhood / Become Disciple / Invite Companion */}
                  {(() => {
                    const isSworn = Boolean(player && isSwornSiblingPair(player, selectedNpc));
                    const verticalBond = player
                      ? hasVerticalKinOrMentorBond(player, selectedNpc)
                      : null;
                    const isComp = Boolean((state.playerCompanions ?? []).includes(selectedNpc.id));
                    const swearCheck = canSwearBrotherhood(state, selectedNpc.id);
                    const masterCheck = canApprenticeToMaster(state, selectedNpc.id);
                    const compCheck = canRecruitCompanion(state, selectedNpc.id);
                    return (
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", width: "100%", paddingTop: 4, borderTop: "1px dashed rgba(43,37,31,0.18)" }}>
                        {!isSworn && verticalBond === null && selectedNpc.affinityToPlayer >= 40 && (
                          <button
                            type="button"
                            className="ir-ink-btn"
                            disabled={!swearCheck.ok}
                            title={swearCheck.reason}
                            onClick={() => {
                              onMutateState((draft) => {
                                const res = swearBrotherhood(draft, selectedNpc.id);
                                playCue(res.ok ? "seal_stamp" : "alert");
                                setNpcSpeech({ charId: selectedNpc.id, text: res.message, tone: res.ok ? "good" : "warn" });
                                setFeedbackMsg(null);
                                return null;
                              });
                            }}
                            data-testid="npc-swear-btn"
                          >
                            {t("cityScroll.phase1.npcSwearBtn")}
                          </button>
                        )}
                        {!isSworn &&
                          player?.masterId !== selectedNpc.id &&
                          verticalBond !== "disciple" &&
                          verticalBond !== "parent" &&
                          verticalBond !== "child" &&
                          selectedNpc.affinityToPlayer >= 40 && (
                          <button
                            type="button"
                            className="ir-ink-btn"
                            disabled={!masterCheck.ok}
                            title={masterCheck.reason}
                            onClick={() => {
                              onMutateState((draft) => {
                                const res = apprenticeToMaster(draft, selectedNpc.id);
                                playCue(res.ok ? "seal_stamp" : "alert");
                                setNpcSpeech({ charId: selectedNpc.id, text: res.message, tone: res.ok ? "good" : "warn" });
                                setFeedbackMsg(null);
                                return null;
                              });
                            }}
                            data-testid="npc-master-btn"
                          >
                            {t("cityScroll.phase1.npcMasterBtn")}
                          </button>
                        )}
                        {isComp ? (
                          <button
                            type="button"
                            className="ir-ink-btn active"
                            onClick={() => {
                              onMutateState((draft) => {
                                const res = dismissCompanion(draft, selectedNpc.id);
                                playCue("wood_clack");
                                setNpcSpeech({ charId: selectedNpc.id, text: res.message, tone: "good" });
                                setFeedbackMsg(null);
                                return null;
                              });
                            }}
                            data-testid="npc-companion-dismiss-btn"
                          >
                            {t("cityScroll.phase1.npcCompanionLeave")}
                          </button>
                        ) : (
                          (isSworn || selectedNpc.affinityToPlayer >= 40) && (
                            <button
                              type="button"
                              className="ir-ink-btn"
                              disabled={!compCheck.ok}
                              title={compCheck.reason}
                              onClick={() => {
                                onMutateState((draft) => {
                                  const res = recruitCompanion(draft, selectedNpc.id);
                                  playCue(res.ok ? "seal_stamp" : "alert");
                                  setNpcSpeech({ charId: selectedNpc.id, text: res.message, tone: res.ok ? "good" : "warn" });
                                  setFeedbackMsg(null);
                                  return null;
                                });
                              }}
                              data-testid="npc-companion-join-btn"
                            >
                              {t("cityScroll.phase1.npcCompanionJoin")}
                            </button>
                          )
                        )}
                      </div>
                    );
                  })()}

                  {giftableItems.map((gi) => {
                    const giftedToday = hasGiftedToday(state, selectedNpc.id);
                    return (
                      <button
                        key={gi.id}
                        type="button"
                        className="ir-ink-btn"
                        disabled={giftedToday}
                        title={
                          giftedToday
                            ? t("sim:time.giftAlreadyToday", { name: selectedNpc.name })
                            : undefined
                        }
                        onClick={() => {
                          onMutateState((draft) => {
                            const res = giftResident(draft, selectedNpc.id, { itemId: gi.id });
                            playCue(res.ok ? "seal_stamp" : "alert");
                            setNpcSpeech({
                              charId: selectedNpc.id,
                              text: res.message,
                              tone: res.ok ? "good" : "warn",
                            });
                            setFeedbackMsg(null);
                            return null;
                          });
                        }}
                        data-testid={`npc-gift-item-${gi.id}`}
                      >
                        {t("cityScroll.npc.giftItemBtn", { name: gi.name, count: gi.count })}
                      </button>
                    );
                  })}
                </div>
              )}

              {selectedNpc.id !== state.playerCharId && (
                <div
                  className="ir-aged-card"
                  style={{ padding: 10, display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}
                >
                  {(() => {
                    const npcScoutCheck = canScoutDebateTarget(state, selectedNpc.id);
                    return (
                      <button
                        type="button"
                        className="ir-ink-btn"
                        disabled={!npcScoutCheck.ok}
                        title={npcScoutCheck.reason}
                        onClick={() => {
                          onMutateState((draft) => {
                            const res = scoutDebateTarget(draft, selectedNpc.id, undefined, {
                              voluntary: true,
                            });
                            playCue(res.ok ? "wood_clack" : "alert");
                            setNpcSpeech({
                              charId: selectedNpc.id,
                              text: !res.ok
                                ? res.notes[0] ?? t("cityScroll.npc.scoutNone")
                                : res.notes.length > 0
                                ? t("cityScroll.npc.scoutFound", { notes: res.notes.join(" ") })
                                : t("cityScroll.npc.scoutNone"),
                              tone: res.ok && res.notes.length > 0 ? "good" : "warn",
                            });
                            setFeedbackMsg(null);
                            return null;
                          });
                        }}
                        data-testid="npc-scout-btn"
                      >
                        {t("cityScroll.npc.scoutBtn")}
                      </button>
                    );
                  })()}
                  {player &&
                    (player.rank >= 3 ||
                      player.arts.combat >= 4 ||
                      (player.orgId && state.organizations[player.orgId]?.leaderId === player.id)) &&
                    !hasVerticalKinOrMentorBond(player, selectedNpc) &&
                    !isSwornSiblingPair(player, selectedNpc) && (
                      <button
                        type="button"
                        className="ir-plaque-btn"
                        disabled={selectedNpc.affinityToPlayer < 50}
                        title={
                          selectedNpc.affinityToPlayer < 50
                            ? t("sim:career.discipleNeedAffinity", { min: 50 })
                            : undefined
                        }
                        onClick={() => {
                          onMutateState((draft) => {
                            const res = recruitDisciple(draft, selectedNpc.id, draft.playerCharId);
                            playCue(res.ok ? "seal_stamp" : "alert");
                            setNpcSpeech({
                              charId: selectedNpc.id,
                              text: res.message,
                              tone: res.ok ? "good" : "warn",
                            });
                            setFeedbackMsg(null);
                            return null;
                          });
                        }}
                        data-testid="npc-recruit-disciple-btn"
                      >
                        {t("cityScroll.npc.recruitDiscipleBtn")}
                      </button>
                    )}

                  <div
                    style={{ display: "flex", gap: 4, flexWrap: "wrap" }}
                    data-testid="npc-debate-stakes-select"
                  >
                    {(["discourse", "recruit", "alliance"] as DebateStakesKey[]).map((stKey) => (
                      <button
                        key={stKey}
                        type="button"
                        className={`ir-ink-btn ${debateStakes === stKey ? "active" : ""}`}
                        style={{ padding: "3px 8px", fontSize: 12 }}
                        onClick={() => {
                          playCue("wood_clack");
                          setDebateStakes(stKey);
                        }}
                      >
                        {t(`cityScroll.npc.stakesOption.${stKey}`)}
                      </button>
                    ))}
                  </div>

                  {(() => {
                    const npcDebateCheck = canInitiateVoluntaryDebate(state, selectedNpc.id);
                    return (
                      <SealStampButton
                        label={t("cityScroll.npc.debateBtn")}
                        disabled={!npcDebateCheck.ok}
                        title={npcDebateCheck.reason}
                        onClick={() => {
                          onMutateState((draft) => {
                            const res = initiateVoluntaryDebate(
                              draft,
                              {
                                targetCharId: selectedNpc.id,
                                topicKey: "city_persuasion",
                                stakes: debateStakes,
                                stakeKind: debateStakes,
                              },
                              undefined,
                              defaultNarrativeProvider
                            );
                            if (!res.ok) {
                              playCue("alert");
                              setNpcSpeech({
                                charId: selectedNpc.id,
                                text: res.message,
                                tone: "warn",
                              });
                              setFeedbackMsg(null);
                            }
                            return null;
                          });
                        }}
                        testId="npc-debate-btn"
                      />
                    );
                  })()}

                  {getCachedLeverage(selectedNpc.id).map((lev) => (
                    <span
                      key={lev}
                      className="ir-badge"
                      style={{ color: "#8F221D", borderColor: "#B8312A" }}
                    >
                      {t("cityScroll.npc.leverageBadge", {
                        label: KNOWN_LEVERAGE_KEYS.has(lev) ? t(`shared.leverage.${lev}`) : lev,
                      })}
                    </span>
                  ))}
                </div>
              )}

              {selectedNpc.id !== state.playerCharId && (
                <div
                  className="ir-aged-card"
                  style={{ padding: 10, display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}
                >
                  {(() => {
                    const npcDuelCheck = canInitiateVoluntaryDuel(state, selectedNpc.id);
                    return (
                      <>
                        <SealStampButton
                          label={t("cityScroll.npc.duelBtn")}
                          disabled={!npcDuelCheck.ok}
                          title={npcDuelCheck.reason}
                          onClick={() => {
                            onMutateState((draft) => {
                              const isFriendlySpar = isFriendlySparringMatch(
                                draft.characters[draft.playerCharId],
                                selectedNpc
                              );
                              const res = initiateVoluntaryDuel(
                                draft,
                                {
                                  enemyCharIds: [selectedNpc.id],
                                  mode: "duel",
                                  locationId: location.id,
                                  isSparring: isFriendlySpar,
                                },
                                undefined,
                                defaultNarrativeProvider
                              );
                              if (!res.ok) {
                                playCue("alert");
                                setNpcSpeech({
                                  charId: selectedNpc.id,
                                  text: res.message,
                                  tone: "warn",
                                });
                                setFeedbackMsg(null);
                                return null;
                              }
                              playCue("blade_clash");
                              return null;
                            });
                          }}
                          testId="npc-duel-btn"
                        />
                        {selectedNpc.orgId &&
                          selectedNpc.orgId !== player?.orgId &&
                          state.organizations[selectedNpc.orgId]?.track === "sect" &&
                          state.organizations[selectedNpc.orgId]?.leaderId === selectedNpc.id && (
                            <button
                              type="button"
                              className="ir-plaque-btn"
                              style={{ borderColor: "#c89d42", color: "#5e3c11", fontWeight: 700 }}
                              disabled={!npcDuelCheck.ok}
                              title={npcDuelCheck.reason ?? t("cityScroll.npc.sectChallengeHint")}
                              onClick={() => {
                                onMutateState((draft) => {
                                  const res = initiateVoluntaryDuel(
                                    draft,
                                    {
                                      enemyCharIds: [selectedNpc.id],
                                      mode: "duel",
                                      locationId: location.id,
                                      isSparring: false,
                                    },
                                    undefined,
                                    defaultNarrativeProvider
                                  );
                                  if (!res.ok) {
                                    playCue("alert");
                                    setNpcSpeech({
                                      charId: selectedNpc.id,
                                      text: res.message,
                                      tone: "warn",
                                    });
                                    setFeedbackMsg(null);
                                    return null;
                                  }
                                  playCue("blade_clash");
                                  return null;
                                });
                              }}
                              data-testid="npc-sect-challenge-btn"
                            >
                              {t("cityScroll.npc.sectChallengeBtn")}
                            </button>
                          )}
                        <button
                          type="button"
                          className="ir-plaque-btn"
                          style={{ borderColor: "#B8312A" }}
                          disabled={!npcDuelCheck.ok}
                          title={npcDuelCheck.reason}
                          onClick={() => {
                            onMutateState((draft) => {
                              const res = initiateVoluntaryDuel(
                                draft,
                                {
                                  enemyCharIds: [selectedNpc.id],
                                  mode: "night_raid",
                                  locationId: location.id,
                                },
                                undefined,
                                defaultNarrativeProvider
                              );
                              if (!res.ok) {
                                playCue("alert");
                                setNpcSpeech({
                                  charId: selectedNpc.id,
                                  text: res.message,
                                  tone: "warn",
                                });
                                setFeedbackMsg(null);
                                return null;
                              }
                              playCue("blade_clash");
                              return null;
                            });
                          }}
                          data-testid="npc-assassinate-btn"
                        >
                          {t("cityScroll.npc.assassinateBtn")}
                        </button>
                      </>
                    );
                  })()}
                  {onOpenMemoryGraph && (
                    <button
                      type="button"
                      className="ir-ink-btn"
                      onClick={() => {
                        playCue("wood_clack");
                        onOpenMemoryGraph(selectedNpc.id);
                      }}
                      data-testid="npc-memory-btn"
                    >
                      {t("cityScroll.npc.memoryBtn")}
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : selectedHotspot === "gov" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }} data-testid="hotspot-panel-gov">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                <h3 style={{ margin: 0, fontSize: 16 }}>
                  {t("cityScroll.gov.heading", { label: getHotspotLabel("gov") })}
                </h3>
                <div style={{ display: "flex", gap: 8 }}>
                  <button
                    type="button"
                    className="ir-plaque-btn"
                    onClick={() => {
                      playCue("wood_clack");
                      onOpenCouncil();
                    }}
                    data-testid="gov-open-council-btn"
                  >
                    {t("cityScroll.gov.openCouncilBtn")}
                  </button>
                  <button
                    type="button"
                    className="ir-ink-btn"
                    onClick={() => {
                      playCue("wood_clack");
                      onOpenMarketModal("domestic");
                    }}
                    data-testid="gov-open-domestic-btn"
                  >
                    {t("cityScroll.gov.openDomesticBtn")}
                  </button>
                </div>
              </div>
              <p style={{ margin: 0, fontSize: 13, lineHeight: 1.6, color: "#4E463D" }}>
                {location.description}
              </p>
              <div className="ir-aged-card ir-two-col-grid" style={{ padding: 10, fontSize: 13, gap: 6 }}>
                <span>
                  {t("cityScroll.gov.ruler", { name: ruler?.name ?? t("cityScroll.gov.rulerNone") })}
                </span>
                <span>
                  {t("cityScroll.gov.ownerOrg", {
                    name: ownerOrg?.name ?? t("cityScroll.gov.ownerNeutral"),
                  })}
                </span>
                <span>
                  {t("cityScroll.gov.population", { value: location.population.toLocaleString() })}
                </span>
                <span>{t("cityScroll.gov.treasury", { value: location.treasury })}</span>
                <span>
                  {t("cityScroll.gov.garrison", {
                    value: t("cityScroll.gov.garrisonCapValue", {
                      current: location.totalGarrison,
                      cap: Math.floor(location.population * 0.25),
                    }),
                  })}
                </span>
                <span>
                  {t("cityScroll.gov.specialty", {
                    items: location.specialtyGoods
                      .map((id) => state.items[id]?.name ?? id)
                      .join(t("shared.listSeparator")),
                  })}
                </span>
                <div
                  style={{
                    gridColumn: "1 / -1",
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    gap: 6,
                    paddingTop: 2,
                    fontSize: 12,
                  }}
                  data-testid="gov-garrison-breakdown"
                >
                  <strong style={{ color: "#4E463D" }}>
                    {t("cityScroll.gov.garrisonCompositionLabel")}
                  </strong>
                  {(() => {
                    const entries = (
                      Object.entries(location.garrisonTroops) as Array<[TroopType, number]>
                    )
                      .filter(([, cnt]) => typeof cnt === "number" && cnt > 0)
                      .sort((a, b) => b[1] - a[1]);
                    if (entries.length === 0) {
                      return <span style={{ color: "#7A7066" }}>{t("cityScroll.gov.garrisonEmpty")}</span>;
                    }
                    return entries.map(([tt, cnt]) => (
                      <span
                        key={tt}
                        className="ir-badge"
                        style={{
                          fontSize: 11.5,
                          padding: "1px 7px",
                          backgroundColor: "rgba(247,236,224,0.85)",
                        }}
                      >
                        {t("cityScroll.gov.garrisonTroopChip", {
                          name: state.troopTypes[tt]?.name ?? tt,
                          count: cnt,
                        })}
                      </span>
                    ));
                  })()}
                </div>
                {(state.delegationPolicies[location.id] ?? location.delegationPolicy) && (
                  <span style={{ gridColumn: "1 / -1", color: "#8F221D", fontWeight: 700 }}>
                    {t("cityScroll.gov.delegationPolicy", {
                      policy: t(
                        `shared.policies.${
                          (state.delegationPolicies[location.id] ?? location.delegationPolicy)!
                        }`
                      ),
                    })}
                  </span>
                )}
              </div>
              {player && player.rank === 0 && (
                <div
                  className="ir-aged-card"
                  style={{
                    padding: "8px 10px",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: 8,
                    borderLeft: `3px solid ${player.orgId ? "#2D6A4F" : "#8F221D"}`,
                  }}
                  data-testid="gov-rank0-duty-card"
                >
                  <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                    <strong style={{ fontSize: 12.5, color: "#2D4C3E" }}>
                      {t("cityScroll.gov.rank0DutyHeading", {
                        merit: getCharacterMerit(state, player.id),
                        req: getPromotionThreshold(0),
                      })}
                    </strong>
                    {!player.orgId && (
                      <span style={{ fontSize: 11.5, color: "#8F221D", fontWeight: 600 }}>
                        {t("cityScroll.gov.rank0NeedJoinOrg")}
                      </span>
                    )}
                  </div>
                  <SealStampButton
                    label={
                      !player.orgId
                        ? t("cityScroll.gov.rank0DutyNeedOrgBtn")
                        : hasExecutedRankZeroDutyToday(state, player.id)
                        ? t("cityScroll.gov.rank0DutyDoneToday")
                        : t(`cityScroll.gov.rank0DutyBtn.${player.track}`)
                    }
                    disabled={
                      !player.orgId ||
                      hasExecutedRankZeroDutyToday(state, player.id) ||
                      player.health < 16
                    }
                    onClick={() => {
                      onMutateState((draft) => {
                        const res = executeRankZeroDuty(draft, location.id, draft.playerCharId);
                        playCue(res.ok ? "seal_stamp" : "alert");
                        setFeedbackMsg(res.message);
                        return res.ok ? res.message : null;
                      });
                    }}
                    testId="gov-rank0-duty-btn"
                  />
                </div>
              )}
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                {!player?.orgId && ownerOrg && player && (
                  confirmCrossTrackJoin && ownerOrg.track !== player.track ? (
                    <div
                      className="ir-aged-card"
                      style={{
                        padding: "7px 10px",
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        flexWrap: "wrap",
                        borderColor: "#B8312A",
                      }}
                      data-testid="gov-join-cross-track-confirm"
                    >
                      <span style={{ fontSize: 12, color: "#8F221D", fontWeight: 700 }}>
                        {t("cityScroll.gov.joinCrossTrackWarn", {
                          org: ownerOrg.name,
                          fromTrack: t(`common:tracks.${player.track}`),
                          toTrack: t(`common:tracks.${ownerOrg.track}`),
                        })}
                      </span>
                      <SealStampButton
                        label={t("cityScroll.gov.joinCrossTrackConfirmBtn", {
                          org: ownerOrg.name,
                        })}
                        onClick={() => {
                          setConfirmCrossTrackJoin(false);
                          onMutateState((draft) => {
                            const res = changeTrack(
                              draft,
                              draft.playerCharId,
                              ownerOrg.track,
                              ownerOrg.id,
                              { mode: "switch", targetRank: 0 }
                            );
                            playCue(res.ok ? "seal_stamp" : "alert");
                            setFeedbackMsg(res.message);
                            return res.ok ? res.message : null;
                          });
                        }}
                        testId="gov-join-org-confirm-btn"
                      />
                      <button
                        type="button"
                        className="ir-ink-btn"
                        onClick={() => {
                          playCue("wood_clack");
                          setConfirmCrossTrackJoin(false);
                        }}
                        data-testid="gov-join-org-cancel-btn"
                      >
                        {t("common:actions.cancel")}
                      </button>
                    </div>
                  ) : (
                    <SealStampButton
                      label={t("cityScroll.gov.joinOrgBtn", { org: ownerOrg.name })}
                      onClick={() => {
                        if (ownerOrg.track !== player.track) {
                          playCue("alert");
                          setConfirmCrossTrackJoin(true);
                          return;
                        }
                        onMutateState((draft) => {
                          const res = changeTrack(
                            draft,
                            draft.playerCharId,
                            ownerOrg.track,
                            ownerOrg.id,
                            { mode: "switch", targetRank: 0 }
                          );
                          playCue(res.ok ? "seal_stamp" : "alert");
                          setFeedbackMsg(res.message);
                          return res.ok ? res.message : null;
                        });
                      }}
                      testId="gov-join-org-btn"
                    />
                  )
                )}
                {(() => {
                  const chosenTroop = recruitableTroops.includes(conscriptTroopType)
                    ? conscriptTroopType
                    : "sword_shield";
                  const quote = getConscriptQuote(state, location.id, 200, chosenTroop);
                  const chosenDef = state.troopTypes[chosenTroop];
                  const conscriptedToday = hasConscriptedAtToday(state, location.id);
                  const capFull = quote.recruitableAmount <= 0;
                  return (
                    <div
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: 5,
                        maxWidth: "100%",
                        flex: "1 1 280px",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <InkSelect
                          value={chosenTroop}
                          options={recruitableTroops.map((tt) => {
                            const q = getConscriptQuote(state, location.id, 200, tt);
                            return {
                              value: tt,
                              label: q.isRegionalSpecialty
                                ? t("cityScroll.gov.troopOptionSpecialty", {
                                    name: q.troopName,
                                    cost: q.silverCost,
                                  })
                                : t("cityScroll.gov.troopOptionWithCost", {
                                    name: q.troopName,
                                    cost: q.silverCost,
                                  }),
                            };
                          })}
                          onChange={(v) => setConscriptTroopType(v as TroopType)}
                          style={{ minWidth: 148, maxWidth: "100%" }}
                          testId="gov-conscript-troop-select"
                        />
                        <button
                          type="button"
                          className="ir-plaque-btn"
                          style={{ borderColor: "#c89d42" }}
                          disabled={conscriptedToday || capFull}
                          title={
                            conscriptedToday
                              ? t("sim:time.conscriptAlreadyToday", { loc: location.name })
                              : capFull
                              ? t("cityScroll.gov.conscriptFail")
                              : undefined
                          }
                          onClick={() => {
                            onMutateState((draft) => {
                              const res = playerConscriptTroops(draft, location.id, 200, chosenTroop);
                              playCue(res.ok ? "war_drum" : "alert");
                              setFeedbackMsg(res.message);
                              return res.ok && res.springWarning ? res.message : null;
                            });
                          }}
                          data-testid="gov-conscript-btn"
                        >
                          {conscriptedToday
                            ? t("cityScroll.gov.conscriptDoneTodayBtn")
                            : capFull
                            ? t("cityScroll.gov.conscriptCapFullBtn")
                            : t("cityScroll.gov.conscriptTypedBtn", {
                                troop: quote.troopName,
                                count: quote.recruitableAmount,
                                cost: quote.silverCost,
                              })}
                        </button>
                        {quote.isRegionalSpecialty && (
                          <span
                            className="ir-badge"
                            style={{
                              fontSize: 11,
                              color: "#2D6A4F",
                              borderColor: "#2D6A4F",
                              backgroundColor: "#edf7f1",
                            }}
                          >
                            {t("cityScroll.gov.troopSpecialtyTag")}
                          </span>
                        )}
                      </div>
                      {chosenDef && (
                        <div
                          style={{ fontSize: 11.5, color: "#5B5146", lineHeight: 1.45 }}
                          data-testid="gov-troop-spec-hint"
                        >
                          {t("cityScroll.gov.troopSpecLine", {
                            atk: chosenDef.attack,
                            def: chosenDef.defense,
                            spd: chosenDef.speed,
                            rng: chosenDef.range,
                            upkeep: chosenDef.upkeep,
                            trait: t(`cityScroll.gov.troopTrait.${chosenTroop}`),
                          })}
                        </div>
                      )}
                    </div>
                  );
                })()}
                {player &&
                  (!player.orgId || location.ownerOrgId !== player.orgId) &&
                  (player.track === "outlaw" || player.arts.stealth >= 3) && (
                    <button
                      type="button"
                      className="ir-plaque-btn"
                      style={{ borderColor: "#7B3F2D" }}
                      onClick={() => {
                        onMutateState((draft) => {
                          const res = infiltrateCityUnrest(draft, location.id, draft.playerCharId);
                          playCue(res.ok ? "wood_clack" : "alert");
                          setFeedbackMsg(res.message);
                          return res.ok ? res.message : null;
                        });
                      }}
                      data-testid="gov-infiltrate-btn"
                    >
                      {t("cityScroll.gov.infiltrateBtn")}
                    </button>
                  )}
                {DOMESTIC_QUICK_SPECS.map((btn) => {
                  const doneToday = hasExecutedDomesticToday(state, location.id, btn.kind);
                  return (
                    <button
                      key={btn.kind}
                      type="button"
                      className="ir-plaque-btn"
                      disabled={doneToday}
                      title={
                        doneToday
                          ? t("sim:economy.domesticAlreadyToday", { loc: location.name })
                          : undefined
                      }
                      onClick={() => {
                        onMutateState((draft) => {
                          const res = executeDomesticAction(
                            draft,
                            btn.kind,
                            location.id,
                            draft.playerCharId,
                            simHooks,
                            defaultNarrativeProvider
                          );
                          playCue(res.ok ? "seal_stamp" : "alert");
                          setFeedbackMsg(res.message);
                          return null;
                        });
                      }}
                      data-testid={`gov-domestic-${btn.kind}`}
                    >
                      {t("cityScroll.gov.domesticQuickBtn", {
                        label: t(`shared.domesticActions.${btn.kind}.title`),
                        cost: btn.cost,
                      })}
                    </button>
                  );
                })}
              </div>

              {onLaunchBattle && hostileLocationTargets.length > 0 && (() => {
                const campaignCheck = effectiveBattleTargetLocId
                  ? canLaunchCampaign(state, state.playerCharId, effectiveBattleTargetLocId)
                  : null;
                const targetObj = effectiveBattleTargetLocId
                  ? state.locations[effectiveBattleTargetLocId]
                  : undefined;
                const isOutnumbered = Boolean(
                  campaignCheck?.ok &&
                    targetObj &&
                    targetObj.totalGarrison > 0 &&
                    campaignCheck.committedTroops / targetObj.totalGarrison < 0.4
                );
                const commitLaunch = () => {
                  if (!targetObj) return;
                  const isSiege =
                    targetObj.type === "city" ||
                    targetObj.type === "pass" ||
                    targetObj.type === "stronghold";
                  setConfirmOutnumberedLaunch(false);
                  onLaunchBattle(targetObj.id, isSiege);
                };
                return (
                  <div
                    className="ir-aged-card"
                    style={{
                      padding: "8px 10px",
                      display: "flex",
                      flexDirection: "column",
                      gap: 6,
                    }}
                  >
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                      <strong style={{ fontSize: 13 }}>{t("cityScroll.gov.campaignHeading")}</strong>
                      <InkSelect
                        variant="paper"
                        value={effectiveBattleTargetLocId}
                        onChange={(val) => {
                          setBattleTargetLocId(val);
                          setConfirmOutnumberedLaunch(false);
                        }}
                        testId="gov-battle-target-select"
                        options={hostileLocationTargets.map((targetLoc) => ({
                          value: targetLoc.id,
                          label: t("cityScroll.gov.battleTargetOption", {
                            name: targetLoc.name,
                            org: targetLoc.ownerOrgId
                              ? state.organizations[targetLoc.ownerOrgId]?.name ?? t("shared.neutral")
                              : t("shared.neutral"),
                            garrison: targetLoc.totalGarrison,
                          }),
                        }))}
                      />
                      {!confirmOutnumberedLaunch ? (
                        <SealStampButton
                          label={t("cityScroll.gov.launchBattleBtn")}
                          disabled={!effectiveBattleTargetLocId || !campaignCheck?.ok}
                          onClick={() => {
                            if (isOutnumbered) {
                              playCue("alert");
                              setConfirmOutnumberedLaunch(true);
                              return;
                            }
                            commitLaunch();
                          }}
                          testId="gov-launch-battle-btn"
                        />
                      ) : (
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                          <SealStampButton
                            label={t("cityScroll.gov.confirmOutnumberedBtn")}
                            onClick={commitLaunch}
                            testId="gov-confirm-launch-battle-btn"
                          />
                          <button
                            type="button"
                            className="ir-ink-btn"
                            onClick={() => {
                              playCue("wood_clack");
                              setConfirmOutnumberedLaunch(false);
                            }}
                          >
                            {t("cityScroll.gov.cancelOutnumberedBtn")}
                          </button>
                        </div>
                      )}
                    </div>
                    {campaignCheck && (
                      <div
                        style={{
                          fontSize: 11.5,
                          color: campaignCheck.ok ? "#2D4C3E" : "#8F221D",
                          fontWeight: 600,
                          display: "flex",
                          flexWrap: "wrap",
                          alignItems: "center",
                          gap: 6,
                        }}
                      >
                        <span>
                          {campaignCheck.ok
                            ? t("cityScroll.gov.campaignStagingReady", {
                                staging: campaignCheck.stagingLocationName ?? "",
                                troops: campaignCheck.committedTroops,
                              })
                            : campaignCheck.reason}
                        </span>
                        {isOutnumbered && targetObj && (
                          <span
                            className="ir-badge"
                            style={{
                              backgroundColor: "#fae2dc",
                              borderColor: "#B8312A",
                              color: "#8F221D",
                              fontWeight: 700,
                            }}
                            data-testid="gov-force-disparity-badge"
                          >
                            {t("cityScroll.gov.forceDisparityBadge", {
                              ours: campaignCheck.committedTroops,
                              theirs: targetObj.totalGarrison,
                            })}
                          </span>
                        )}
                        {campaignCheck.ok && campaignCheck.isWinter && (
                          <span style={{ color: "#8F221D" }}>
                            · {t("cityScroll.gov.campaignWinterWarn")}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>
          ) : selectedHotspot === "tavern" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }} data-testid="hotspot-panel-tavern">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <h3 style={{ margin: 0, fontSize: 16 }}>{t("cityScroll.tavern.heading")}</h3>
                <div style={{ display: "flex", gap: 8 }}>
                  <button
                    type="button"
                    className="ir-ink-btn"
                    disabled={hasDrunkInTavernToday(state)}
                    onClick={() => {
                      onMutateState((draft) => {
                        const res = tavernDrink(draft);
                        playCue(res.ok ? "wine_cup" : "alert");
                        if (res.ok && res.rumor) {
                          setTavernRumor(res.message);
                          setFeedbackMsg(null);
                        } else {
                          setFeedbackMsg(res.message);
                        }
                        return null;
                      });
                    }}
                    data-testid="tavern-drink-btn"
                  >
                    {hasDrunkInTavernToday(state)
                      ? t("cityScroll.phase1.tavernDrunkToday")
                      : t("cityScroll.phase1.tavernDrinkCostBtn")}
                  </button>
                  <button
                    type="button"
                    className="ir-plaque-btn"
                    onClick={onOpenFullGazette}
                  >
                    {t("cityScroll.tavern.openGazetteBtn")}
                  </button>
                </div>
              </div>

              {/* Tavern Overheard Rumor Card */}
              {tavernRumor && (
                <div
                  className="ir-aged-card"
                  style={{
                    padding: "8px 10px",
                    fontSize: 12.5,
                    borderLeft: "3px solid #C49A3E",
                    background: "#faf3e3",
                    color: "#33291f",
                  }}
                  data-testid="tavern-rumor-card"
                >
                  {tavernRumor}
                </div>
              )}

              {/* Monthly Jianghu Bounty Board */}
              {(() => {
                const activeBounties = (state.bountyContracts ?? []).filter(
                  (b) =>
                    !b.completed &&
                    b.expiresDay >= state.totalDays &&
                    state.characters[b.targetCharId]?.alive
                );
                if (activeBounties.length === 0) return null;
                return (
                  <div
                    className="ir-aged-card"
                    style={{ padding: "8px 10px", display: "flex", flexDirection: "column", gap: 6 }}
                    data-testid="tavern-bounty-board"
                  >
                    <strong style={{ fontSize: 13, color: "#8F221D" }}>
                      {t("cityScroll.tavern.bountyHeading")}
                    </strong>
                    {activeBounties.map((b) => {
                      const bTarget = state.characters[b.targetCharId];
                      const bLoc = state.locations[bTarget?.locationId ?? b.targetLocationId];
                      return (
                        <div
                          key={b.id}
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            flexWrap: "wrap",
                            gap: 8,
                            fontSize: 12,
                            paddingTop: 4,
                            borderTop: "1px dashed rgba(43,37,31,0.15)",
                          }}
                        >
                          <span>
                            {t("cityScroll.tavern.bountyCardMeta", {
                              target: bTarget?.name ?? b.targetCharId,
                              loc: bLoc?.name ?? b.targetLocationId,
                              silver: b.rewardSilver,
                              merit: b.rewardMerit,
                            })}
                          </span>
                          {b.accepted ? (
                            <span className="ir-badge" style={{ color: "#2D6A4F" }}>
                              {t("cityScroll.tavern.bountyAcceptedTag")}
                            </span>
                          ) : (
                            <button
                              type="button"
                              className="ir-ink-btn"
                              style={{ padding: "2px 8px", fontSize: 11.5 }}
                              onClick={() => {
                                onMutateState((draft) => {
                                  const res = acceptBountyContract(draft, b.id, draft.playerCharId);
                                  playCue(res.ok ? "seal_stamp" : "alert");
                                  setFeedbackMsg(res.message);
                                  return res.ok ? res.message : null;
                                });
                              }}
                              data-testid={`tavern-accept-bounty-${b.id}`}
                            >
                              {t("cityScroll.tavern.bountyAcceptBtn")}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })()}

              {/* Tavern Pre-debate Intel Gathering */}
              {scoutCandidates.length > 0 && (() => {
                const cachedLeverages = effectiveScoutTargetId
                  ? getCachedLeverage(effectiveScoutTargetId)
                  : [];
                return (
                <div
                  className="ir-aged-card"
                  style={{
                    padding: "8px 10px",
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                  }}
                >
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                    <span style={{ fontSize: 13, fontWeight: 700 }}>
                      {t("cityScroll.tavern.intelHeading")}
                    </span>
                    <InkSelect
                      variant="paper"
                      value={effectiveScoutTargetId}
                      onChange={(val) => setScoutTargetId(val)}
                      testId="tavern-scout-select"
                      options={scoutCandidates.map((c) => ({
                        value: c.id,
                        label: t("cityScroll.tavern.scoutCandidateOption", {
                          name: c.name,
                          org: state.organizations[c.orgId ?? ""]?.name ?? t("shared.unaffiliated"),
                        }),
                      }))}
                    />
                    {(() => {
                      const tavernScoutCheck = effectiveScoutTargetId
                        ? canScoutDebateTarget(state, effectiveScoutTargetId)
                        : { ok: false, reason: undefined };
                      return (
                        <button
                          type="button"
                          className="ir-plaque-btn"
                          disabled={!effectiveScoutTargetId || !tavernScoutCheck.ok}
                          title={tavernScoutCheck.reason}
                          onClick={() => {
                            onMutateState((draft) => {
                              const res = scoutDebateTarget(
                                draft,
                                effectiveScoutTargetId,
                                undefined,
                                { voluntary: true }
                              );
                              playCue(res.ok ? "wine_cup" : "alert");
                              if (!res.ok) {
                                setFeedbackMsg(res.notes[0] ?? t("cityScroll.tavern.scoutNone"));
                                return null;
                              }
                              setTavernIntelNotes(res.notes);
                              setFeedbackMsg(
                                res.notes.length > 0 ? null : t("cityScroll.tavern.scoutNone")
                              );
                              return null;
                            });
                          }}
                          data-testid="tavern-scout-btn"
                        >
                          {cachedLeverages.length > 0
                            ? t("cityScroll.tavern.reScoutBtn")
                            : t("cityScroll.tavern.scoutBtn")}
                        </button>
                      );
                    })()}
                  </div>
                  {cachedLeverages.length > 0 && (
                    <div
                      style={{ fontSize: 12, color: "#2D6A4F", fontWeight: 700 }}
                      data-testid="tavern-cached-leverages"
                    >
                      {t("cityScroll.tavern.scoutedCached", {
                        leverages: cachedLeverages
                          .map((lv) =>
                            KNOWN_LEVERAGE_KEYS.has(lv) ? t(`shared.leverage.${lv}`) : lv
                          )
                          .join(t("shared.listSeparator")),
                      })}
                    </div>
                  )}
                  {tavernIntelNotes.length > 0 && (
                    <div style={{ fontSize: 12, color: "#8F221D", lineHeight: 1.5 }} data-testid="tavern-intel-notes">
                      {tavernIntelNotes.map((n, idx) => (
                        <div key={idx}>• {n}</div>
                      ))}
                    </div>
                  )}
                </div>
                );
              })()}

              {localGazette.length === 0 ? (
                <div className="ir-aged-card" style={{ padding: 12, fontSize: 13 }}>
                  {t("cityScroll.tavern.emptyGazette")}
                </div>
              ) : (
                localGazette.slice(0, 6).map((g) => (
                  <div key={g.id} className="ir-aged-card" style={{ padding: "8px 10px", fontSize: 13 }}>
                    <span style={{ color: "#5B5146", marginRight: 8 }}>
                      [{t("shared.dateYM", { year: g.year, month: g.month })}]
                    </span>
                    {g.text}
                  </div>
                ))
              )}
            </div>
          ) : selectedHotspot === "market" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }} data-testid="hotspot-panel-market">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                <h3 style={{ margin: 0, fontSize: 16 }}>{t("cityScroll.market.heading")}</h3>
                <SealStampButton
                  label={t("cityScroll.market.openModalBtn")}
                  onClick={() => onOpenMarketModal("trade")}
                  testId="market-open-modal-btn"
                />
              </div>
              <div className="ir-table-scroll">
                <table className="ir-table">
                  <thead>
                    <tr>
                      <th>{t("cityScroll.market.colItem")}</th>
                      <th>{t("cityScroll.market.colPrice")}</th>
                      <th>{t("cityScroll.market.colStock")}</th>
                      <th>{t("cityScroll.market.colOwned")}</th>
                      <th>{t("cityScroll.market.colActions")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {marketEntries.map((row) => {
                      const ownedCount = (player?.treasures ?? []).filter(
                        (tid) => tid === row.itemId
                      ).length;
                      const effectiveBuyPrice = getEffectiveMarketSpotBuyPrice(
                        state,
                        row.itemId,
                        location.id,
                        player?.id ?? state.playerCharId
                      );
                      return (
                        <tr key={row.itemId}>
                          <td>{row.def?.name ?? row.itemId}</td>
                          <td>{effectiveBuyPrice}</td>
                          <td>{row.stock}</td>
                          <td>{ownedCount}</td>
                          <td style={{ display: "flex", gap: 6 }}>
                            <button
                              type="button"
                              className="ir-ink-btn"
                              disabled={row.stock < 1 || (player?.wealth ?? 0) < effectiveBuyPrice}
                              onClick={() => {
                                onMutateState((draft) => {
                                  const res = buyMarketItem(draft, row.itemId, 1);
                                  playCue(res.ok ? "abacus" : "alert");
                                  setFeedbackMsg(res.message);
                                  return null;
                                });
                              }}
                              data-testid={`market-buy-${row.itemId}`}
                            >
                              {t("cityScroll.market.buyBtn")}
                            </button>
                            <button
                              type="button"
                              className="ir-ink-btn"
                              disabled={ownedCount < 1}
                              onClick={() => {
                                onMutateState((draft) => {
                                  const res = sellMarketItem(draft, row.itemId, 1);
                                  playCue(res.ok ? "abacus" : "alert");
                                  setFeedbackMsg(res.message);
                                  return null;
                                });
                              }}
                              data-testid={`market-sell-${row.itemId}`}
                            >
                              {t("cityScroll.market.sellBtn")}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : selectedHotspot === "dojo" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }} data-testid="hotspot-panel-dojo">
              <h3 style={{ margin: 0, fontSize: 16 }}>
                {t("cityScroll.dojo.heading", { label: getHotspotLabel("dojo") })}
              </h3>
              <div className="ir-aged-card" style={{ padding: 10, fontSize: 13 }}>
                <div>
                  {t("cityScroll.dojo.martialLabel")}
                  <strong>{player ? getEffectiveStats(state, player).martial : 0}</strong>
                  {player && getCharacterBonusDelta(state, player).stats.martial !== 0 && (
                    <span
                      style={{
                        marginLeft: 4,
                        fontSize: 11.5,
                        fontWeight: 700,
                        color:
                          getCharacterBonusDelta(state, player).stats.martial > 0
                            ? "#2D6A4F"
                            : "#B8312A",
                      }}
                    >
                      ({getCharacterBonusDelta(state, player).stats.martial > 0 ? "+" : ""}
                      {getCharacterBonusDelta(state, player).stats.martial})
                    </span>
                  )}
                  {t("cityScroll.dojo.combatRankLabel")}
                  <strong>
                    {t("cityScroll.dojo.combatRankValue", { rank: player?.arts.combat ?? 1 })}
                  </strong>
                  {t("cityScroll.dojo.xpProgressStep", {
                    xp: player?.artXp?.combat ?? 0,
                    next: getArtNextLevelXp(player?.arts.combat ?? 1),
                  })}
                </div>
                {player && selectedTrainArt !== "combat" && (() => {
                  const selLv = player.arts[selectedTrainArt] ?? 1;
                  const selXp = player.artXp?.[selectedTrainArt] ?? 0;
                  const selNext = getArtNextLevelXp(selLv);
                  const selStatKey = getPrimaryStatForArt(selectedTrainArt, state.totalDays);
                  const selStatVal = getEffectiveStats(state, player)[selStatKey];
                  return (
                    <div
                      style={{ marginTop: 4, color: "#7A1F1B", fontWeight: 600 }}
                      data-testid="dojo-selected-art-status"
                    >
                      {t("cityScroll.dojo.selectedArtStatus", {
                        art: t(`cityScroll.dojo.arts.${selectedTrainArt}`),
                        rank: selLv,
                        xp: selXp,
                        next: selNext,
                        stat: t(`common:stats.full.${selStatKey}`),
                        statVal: selStatVal,
                      })}
                    </div>
                  );
                })()}
                <div style={{ marginTop: 6 }}>
                  {t("cityScroll.dojo.innerArts", {
                    list:
                      (player?.innerArts ?? [])
                        .map((id) => state.innerArts[id]?.name ?? id)
                        .join(t("shared.listSeparator")) || t("shared.none"),
                  })}
                </div>
                {player && player.innerArts.length > 0 && (() => {
                  const activeIa = getActiveInnerArtIds(state, player);
                  return (
                    <div
                      style={{ marginTop: 6, display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}
                      data-testid="dojo-inner-arts-loadout"
                    >
                      <span style={{ fontSize: 12, fontWeight: 700, color: "#2E5B88" }}>
                        {t("cityScroll.dojo.activeInnerArtsLabel")}
                      </span>
                      {player.innerArts.map((iaId) => {
                        const iaDef = state.innerArts[iaId];
                        if (!iaDef) return null;
                        const isActive = activeIa.includes(iaId);
                        return (
                          <button
                            key={iaId}
                            type="button"
                            className={`ir-ink-btn ${isActive ? "active" : ""}`}
                            style={{ padding: "2px 8px", fontSize: 11.5 }}
                            aria-pressed={isActive}
                            onClick={() => {
                              onMutateState((draft) => {
                                toggleEquippedInnerArt(draft, draft.playerCharId, iaId);
                                playCue("guqin_pluck");
                                return null;
                              });
                            }}
                            data-testid={`dojo-inner-art-chip-${iaId}`}
                          >
                            {isActive ? "★ " : ""}
                            {t("cityScroll.dojo.innerArtTierTag", {
                              name: iaDef.name,
                              tier: iaDef.tier,
                            })}
                          </button>
                        );
                      })}
                    </div>
                  );
                })()}
                <div style={{ marginTop: 4 }}>
                  {t("cityScroll.dojo.martialCards", {
                    list:
                      (player?.martialCards ?? [])
                        .map((id) => state.martialCards[id]?.name ?? id)
                        .join(t("shared.listSeparator")) || t("shared.none"),
                  })}
                </div>
                {location.sectManuals && location.sectManuals.length > 0 && (
                  <div style={{ marginTop: 4, color: "#8F221D" }}>
                    {t("cityScroll.dojo.sectManuals", {
                      list: location.sectManuals
                        .map((id) => state.items[id]?.name ?? id)
                        .join(t("shared.listSeparator")),
                    })}
                  </div>
                )}
              </div>
              {/* Studyable Manuals (Owned + Sect Vault Manuals) */}
              {(() => {
                const candidateIds = Array.from(
                  new Set([
                    ...(player?.treasures ?? []).filter((id) => state.items[id]?.kind === "manual"),
                    ...(location.sectManuals ?? []),
                  ])
                );
                if (candidateIds.length === 0) return null;
                const studiedToday = hasStudiedManualToday(state);
                return (
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {candidateIds.map((mid) => {
                      const def = state.items[mid];
                      if (!def) return null;
                      return (
                        <button
                          key={mid}
                          type="button"
                          className="ir-ink-btn"
                          disabled={studiedToday}
                          title={studiedToday ? t("sim:time.manualAlreadyToday") : undefined}
                          onClick={() => {
                            onMutateState((draft) => {
                              const res = studyManual(draft, mid);
                              playCue(res.ok ? "guqin_pluck" : "alert");
                              setFeedbackMsg(res.message);
                              return null;
                            });
                          }}
                          data-testid={`dojo-study-${mid}`}
                        >
                          {studiedToday
                            ? t("cityScroll.phase1.studyDoneToday")
                            : t("cityScroll.phase1.studyManualBtn", { name: def.name })}
                        </button>
                      );
                    })}
                  </div>
                );
              })()}

              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                <span style={{ fontSize: 12, fontWeight: 700, color: "#4E463D" }}>
                  {t("cityScroll.dojo.sixArtsHeading")}
                </span>
                {(
                  ["combat", "tactics", "rhetoric", "commerce", "governance", "stealth"] as const
                ).map((artKey) => {
                  const lv = player?.arts[artKey] ?? 1;
                  return (
                    <button
                      key={artKey}
                      type="button"
                      className={`ir-ink-btn ${selectedTrainArt === artKey ? "active" : ""}`}
                      style={{ padding: "2px 8px", fontSize: 11.5 }}
                      onClick={() => {
                        playCue("bamboo_tick");
                        setSelectedTrainArt(artKey);
                      }}
                      data-testid={`dojo-art-subject-${artKey}`}
                    >
                      {t(`cityScroll.dojo.arts.${artKey}`)} ·{" "}
                      {t("cityScroll.dojo.combatRankValue", { rank: lv })}
                    </button>
                  );
                })}
              </div>

              <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
                <SealStampButton
                  label={
                    hasTrainedToday(state)
                      ? t("cityScroll.phase1.trainDoneToday")
                      : t("cityScroll.dojo.trainArtBtn", {
                          art: t(`cityScroll.dojo.arts.${selectedTrainArt}`),
                          xp: player?.artXp?.[selectedTrainArt] ?? 0,
                          next: getArtNextLevelXp(player?.arts[selectedTrainArt] ?? 1),
                        })
                  }
                  disabled={hasTrainedToday(state) || (player?.health ?? 0) < TRAIN_MIN_HEALTH}
                  onClick={() => {
                    onMutateState((draft) => {
                      const res = trainCharacterArt(draft, selectedTrainArt);
                      playCue(res.ok ? "blade_clash" : "alert");
                      setFeedbackMsg(
                        res.message
                          ? res.message
                          : res.ok
                          ? t("cityScroll.dojo.trainFeedback", {
                              rank: res.artRank,
                              martial: res.effectiveStatValue ?? res.martialStat,
                            })
                          : ""
                      );
                      return null;
                    });
                  }}
                  testId="dojo-train-btn"
                />

                {!hasTrainedToday(state) && (player?.health ?? 0) < TRAIN_MIN_HEALTH && (
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <span style={{ fontSize: 12, color: "#B8312A", fontWeight: 600 }}>
                      {t("cityScroll.dojo.lowStaminaHint")}
                    </span>
                    <button
                      type="button"
                      className="ir-ink-btn"
                      onClick={() => {
                        playCue("wood_clack");
                        setSelectedHotspot("home");
                      }}
                      data-testid="dojo-go-rest-btn"
                    >
                      {t("cityScroll.dojo.goRestBtn")}
                    </button>
                  </div>
                )}

                {localSparringCandidates.length > 0 ? (
                  <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                    <InkSelect
                      variant="paper"
                      value={effectiveDojoOpponentId}
                      onChange={(val) => setDojoOpponentId(val)}
                      testId="dojo-sparring-select"
                      options={localSparringCandidates.map((c) => ({
                        value: c.id,
                        label: t("cityScroll.dojo.sparringOption", {
                          name: c.name,
                          martial: c.stats.martial,
                        }),
                      }))}
                    />
                    {(() => {
                      const dojoDuelCheck = effectiveDojoOpponentId
                        ? canInitiateVoluntaryDuel(state, effectiveDojoOpponentId)
                        : { ok: false, reason: undefined };
                      return (
                        <SealStampButton
                          label={t("cityScroll.dojo.sparringBtn")}
                          disabled={!effectiveDojoOpponentId || !dojoDuelCheck.ok}
                          title={dojoDuelCheck.reason}
                          onClick={() => {
                            if (!effectiveDojoOpponentId) return;
                            onMutateState((draft) => {
                              const res = initiateVoluntaryDuel(
                                draft,
                                {
                                  enemyCharIds: [effectiveDojoOpponentId],
                                  mode: "duel",
                                  locationId: location.id,
                                  isSparring: true,
                                },
                                undefined,
                                defaultNarrativeProvider
                              );
                              if (!res.ok) {
                                playCue("alert");
                                setFeedbackMsg(res.message);
                                return null;
                              }
                              setDojoOpponentId("");
                              playCue("blade_clash");
                              return null;
                            });
                          }}
                          testId="dojo-sparring-btn"
                        />
                      );
                    })()}
                  </div>
                ) : (
                  <div
                    className="ir-aged-card"
                    style={{ padding: "6px 10px", fontSize: 12, color: "#5B5146" }}
                    data-testid="dojo-no-local-opponent"
                  >
                    {t("cityScroll.dojo.noLocalOpponent")}
                  </div>
                )}
              </div>
            </div>
          ) : selectedHotspot === "blacksmith" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }} data-testid="hotspot-panel-blacksmith">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                <h3 style={{ margin: 0, fontSize: 16 }}>{t("cityScroll.blacksmith.heading")}</h3>
                <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                  {(
                    [
                      ["all", "filterAll"],
                      ["weapon", "filterWeapon"],
                      ["armor", "filterArmor"],
                      ["steed", "filterSteed"],
                    ] as const
                  ).map(([kind, labelKey]) => (
                    <button
                      key={kind}
                      type="button"
                      className={`ir-ink-btn ${smithFilter === kind ? "active" : ""}`}
                      style={{ padding: "2px 8px", fontSize: 11.5 }}
                      onClick={() => {
                        playCue("wood_clack");
                        setSmithFilter(kind);
                      }}
                      data-testid={`blacksmith-filter-${kind}`}
                    >
                      {t(`cityScroll.blacksmith.${labelKey}`)}
                    </button>
                  ))}
                </div>
              </div>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fill, minmax(235px, 1fr))",
                  gap: 10,
                }}
              >
                {smithItems
                  .filter((it) => smithFilter === "all" || it.kind === smithFilter)
                  .map((it) => {
                  const owned = player?.treasures.includes(it.id) ?? false;
                  const equipped =
                    player?.equippedWeaponId === it.id ||
                    player?.equippedArmorId === it.id ||
                    player?.equippedSteedId === it.id;
                  const smithQuote = getBlacksmithItemPrice(state, it.id, location.id);
                  const displayPrice = smithQuote.price;
                  const canAfford = (player?.wealth ?? 0) >= displayPrice;
                  const shortDiff = Math.max(0, displayPrice - (player?.wealth ?? 0));
                  const delta = player ? getEquipmentPreviewDelta(state, player, it.id) : { stats: {}, arts: {} };
                  const deltaBadges: Array<{ label: string; positive: boolean }> = [];
                  for (const [k, v] of Object.entries(delta.stats)) {
                    if (typeof v === "number" && v !== 0) {
                      deltaBadges.push({
                        label: `${t(`common:stats.full.${k}`)}${v > 0 ? `+${v}` : v}`,
                        positive: v > 0,
                      });
                    }
                  }
                  for (const [k, v] of Object.entries(delta.arts)) {
                    if (typeof v === "number" && v !== 0) {
                      deltaBadges.push({
                        label: `${t(`common:arts.${k}`)}${v > 0 ? `+${v}` : v}`,
                        positive: v > 0,
                      });
                    }
                  }
                  return (
                    <div
                      key={it.id}
                      className="ir-aged-card"
                      style={{
                        padding: "10px 12px",
                        display: "flex",
                        flexDirection: "column",
                        justifyContent: "space-between",
                        gap: 8,
                        borderColor: equipped ? "#B8312A" : "rgba(110,88,58,0.42)",
                        borderLeft: `4px solid ${equipped ? "#B8312A" : owned ? "#4B6D5B" : "#8A6D44"}`,
                      }}
                    >
                      <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                          <strong style={{ fontSize: 14, color: "#1d1813" }}>{it.name}</strong>
                          <span className="ir-badge">
                            {t("cityScroll.blacksmith.tierValue", { tier: it.tier })}
                          </span>
                        </div>
                        <div style={{ fontSize: 11.5, color: "#5B5146", lineHeight: 1.5 }}>
                          {it.description}
                        </div>
                        {deltaBadges.length > 0 && !equipped && (
                          <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                            {deltaBadges.map((b, i) => (
                              <span
                                key={i}
                                style={{
                                  fontSize: 11,
                                  fontWeight: 700,
                                  padding: "1px 6px",
                                  borderRadius: 3,
                                  background: b.positive ? "rgba(45,106,79,0.12)" : "rgba(184,49,42,0.12)",
                                  color: b.positive ? "#2D6A4F" : "#B8312A",
                                }}
                              >
                                {b.label}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          paddingTop: 6,
                          borderTop: "1px dashed rgba(43,37,31,0.18)",
                        }}
                      >
                        <strong style={{ fontSize: 12.5, color: "#6E4E1E" }}>
                          {t("cityScroll.blacksmith.priceValue", { price: displayPrice })}
                        </strong>
                        {equipped ? (
                          <span className="ir-badge" style={{ color: "#B8312A", borderColor: "#B8312A" }}>
                            {t("cityScroll.blacksmith.equippedBadge")}
                          </span>
                        ) : owned ? (
                          <button
                            type="button"
                            className="ir-plaque-btn"
                            onClick={() => {
                              onMutateState((draft) => {
                                const res = visitBlacksmith(draft, "equip", it.id);
                                playCue(res.ok ? "blade_clash" : "alert");
                                setFeedbackMsg(res.message);
                                return null;
                              });
                            }}
                          >
                            {t("cityScroll.blacksmith.equipBtn")}
                          </button>
                        ) : !smithQuote.available ? (
                          <span
                            className="ir-badge"
                            style={{ color: "#8F221D", borderColor: "#B8312A" }}
                            title={smithQuote.reason}
                          >
                            {smithQuote.soldOut
                              ? t("cityScroll.blacksmith.soldOutBadge")
                              : t("cityScroll.blacksmith.cityOnlyBadge")}
                          </span>
                        ) : (
                          <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap", justifyContent: "flex-end" }}>
                            {!canAfford && (
                              <span style={{ fontSize: 11, color: "#B8312A", fontWeight: 700 }}>
                                {t("cityScroll.blacksmith.shortSilver", { diff: shortDiff })}
                              </span>
                            )}
                            <button
                              type="button"
                              className="ir-plaque-btn"
                              style={{ padding: "3px 8px", fontSize: 11.5 }}
                              disabled={!canAfford}
                              onClick={() => {
                                onMutateState((draft) => {
                                  const buyRes = visitBlacksmith(draft, "buy", it.id);
                                  if (!buyRes.ok) {
                                    playCue("alert");
                                    setFeedbackMsg(buyRes.message);
                                    return null;
                                  }
                                  const eqRes = visitBlacksmith(draft, "equip", it.id);
                                  playCue("blade_clash");
                                  setFeedbackMsg(eqRes.ok ? eqRes.message : buyRes.message);
                                  return null;
                                });
                              }}
                              data-testid={`blacksmith-buy-equip-${it.id}`}
                            >
                              {t("cityScroll.blacksmith.buyAndEquipBtn")}
                            </button>
                            <button
                              type="button"
                              className="ir-ink-btn"
                              style={{ padding: "3px 7px", fontSize: 11.5 }}
                              disabled={!canAfford}
                              onClick={() => {
                                onMutateState((draft) => {
                                  const res = visitBlacksmith(draft, "buy", it.id);
                                  playCue(res.ok ? "abacus" : "alert");
                                  setFeedbackMsg(res.message);
                                  return null;
                                });
                              }}
                            >
                              {t("cityScroll.blacksmith.buyBtn")}
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            /* home */
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }} data-testid="hotspot-panel-home">
              <h3 style={{ margin: 0, fontSize: 16 }}>
                {t("cityScroll.home.heading", { label: getHotspotLabel("home") })}
              </h3>
              <div className="ir-aged-card" style={{ padding: 10, fontSize: 13, lineHeight: 1.65 }}>
                <div>
                  {t("cityScroll.home.stamina", {
                    health: player?.health ?? 0,
                    maxHealth: player?.maxHealth ?? 100,
                  })}
                </div>
                <div>
                  {t("cityScroll.home.equipment", {
                    weapon: player?.equippedWeaponId
                      ? state.items[player.equippedWeaponId]?.name ?? t("cityScroll.home.noWeapon")
                      : t("cityScroll.home.noWeapon"),
                    armor: player?.equippedArmorId
                      ? state.items[player.equippedArmorId]?.name ?? t("cityScroll.home.noArmor")
                      : t("cityScroll.home.noArmor"),
                    steed: player?.equippedSteedId
                      ? state.items[player.equippedSteedId]?.name ?? t("cityScroll.home.noSteed")
                      : t("cityScroll.home.noSteed"),
                  })}
                </div>
                <div>
                  {t("cityScroll.home.bag", {
                    items:
                      (player?.treasures ?? []).length > 0
                        ? player!.treasures
                            .map((id) => state.items[id]?.name ?? id)
                            .join(t("shared.listSeparator"))
                        : t("cityScroll.home.bagEmpty"),
                  })}
                </div>
              </div>
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                <SealStampButton
                  label={
                    hasQuickRestedToday(state)
                      ? t("cityScroll.home.restDeepBtn")
                      : t("cityScroll.home.restQuickBtn")
                  }
                  onClick={() => {
                    onMutateState((draft) => {
                      const res = restAtHome(draft, simHooks, defaultNarrativeProvider);
                      playCue("wood_clack");
                      setFeedbackMsg(
                        res.mode === "quick"
                          ? t("cityScroll.home.restQuickFeedback", {
                              healed: res.healed,
                              health: res.health,
                            })
                          : t("cityScroll.home.restFeedback", {
                              healed: res.healed,
                              health: res.health,
                            })
                      );
                      return null;
                    });
                  }}
                  testId="home-rest-btn"
                />
                <button
                  type="button"
                  className="ir-plaque-btn"
                  onClick={onOpenSaveLoad}
                  data-testid="home-saveload-btn"
                >
                  {t("cityScroll.home.saveLoadBtn")}
                </button>
              </div>
            </div>
          )}
          </div>
        </section>
      </div>
    </div>
  );
};
