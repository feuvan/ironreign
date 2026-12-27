import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { pentatonicSynth, playCue } from "../audio/pentatonicSynth";
import { normalizeLocale, useTranslation } from "../i18n";
import { preloadCoreArtwork } from "../ink/artAssets";
import {
  createWeatherParticles,
  DEFAULT_WORLD_MAP_PARTICLE_COUNT,
  spawnInkTouchRipple,
  type InkTouchRipple,
  type WeatherParticle,
} from "../ink/paperShader";
import { PointerVelocityTracker, stepInertial2D } from "../ink/scrollPhysics";
import {
  computeFittedViewport,
  hitTestWorldMap,
  renderWorldMap,
  type LocationPosture,
  type MapHitResult,
  type MapViewport,
  type PreviewRouteBadge,
} from "../ink/worldMapCanvas";
import { platformBridge, type PackSourceInfo } from "../platform/bridge";
import {
  getTactilePreferences,
  subscribeTactilePreferences,
} from "../platform/tactile";
import {
  resolvePendingDefenseBattle,
  runDailyAiTick,
  runMonthlyAiTick,
} from "../sim/agentAi";
import {
  getActiveBattle,
  launchPlayerCampaign,
  startBattle,
  syncBattleDuelCutIn,
  type BattleOutcome,
} from "../sim/battle";
import { syncBattleParleyCutIn } from "../sim/battleTactics";
import { syncReconcileDebateOutcome } from "../sim/nemesis";
import {
  acknowledgeCareerEndgame,
  evaluateCareerEndgame,
  getActiveCouncilMission,
  openCouncil,
  triggerCareerEndgame,
} from "../sim/career";
import {
  initiateVoluntaryDuel,
  selectQuickSparOpponent,
  startDuel,
  type DuelOutcome,
} from "../sim/duel";
import { submitChoice } from "../sim/interpreter/vm";
import { defaultNarrativeProvider } from "../sim/narrative";
import {
  applyPackLocaleToWorldState,
  buildPackBundleFromRawFiles,
  cloneWorldState,
  createWorldFromPack,
  localizePackBundle,
  registerPackBundle,
} from "../sim/packLoader";
import {
  startDebate,
  syncCourtMemorialDebateOutcome,
  type DebateOutcomeResult,
} from "../sim/rhetoric";
import {
  drainSimNotices,
  ensurePackCatalogAttached,
  getRegisteredPackCatalog,
  isCharacterImprisoned,
  shallowPatchWorldState,
} from "../sim/stateStore";
import {
  deserializeSave,
  evaluateAutosaveTransition,
  extractAutosaveSnapshot,
  QUICKSAVE_SLOT_ID,
  restoreWorldFromSave,
  SaveVersionTooNewError,
  serializeSave,
  validateSaveCompatibility,
  type AutosaveTransitionSnapshot,
} from "../sim/saveLoad";
import {
  loadAutosaveSettings,
  performQuickSave,
  performRotatingAutosave,
  saveAutosaveSettings,
  type AutosaveSettings,
} from "./autosave";
import {
  getCharacterPassAccessOrgIds,
  getDaysPerSecond,
  getPlayerDailyTravelSpeed,
  pathfind,
  resolveInterception,
  startPlayerTravel,
  tickDay,
} from "../sim/timeEngine";
import type {
  AutosaveReasonKey,
  CustomCharacterInput,
  DebateStakeKind,
  GameSpeed,
  MovementMode,
  PackBundle,
  Season,
  SimHooks,
  WorldState,
} from "../sim/types";
import { BattleView } from "./components/BattleView";
import { ChangelogModal } from "./components/ChangelogModal";
import { CreditsModal } from "./components/CreditsModal";
import { CityScrollView } from "./components/CityScrollView";
import { CouncilModal } from "./components/CouncilModal";
import { DiplomacyModal } from "./components/DiplomacyModal";
import { DuelView } from "./components/DuelView";
import { EndgameScrollModal } from "./components/EndgameScrollModal";
import { EventDialogModal } from "./components/EventDialogModal";
import { GazetteModal } from "./components/GazetteModal";
import { InheritanceModal } from "./components/InheritanceModal";
import { MapHUD } from "./components/MapHUD";
import { MarketModal } from "./components/MarketModal";
import { MemoryGraphModal } from "./components/MemoryGraphModal";
import { MusicPlayerModal } from "./components/MusicPlayerModal";
import { RhetoricModal } from "./components/RhetoricModal";
import { SaveLoadModal } from "./components/SaveLoadModal";
import { TitleWorkshop } from "./components/TitleWorkshop";
import type { BalanceCodexTab } from "./components/BalanceCodexModal";
import { isInteractiveKeyTarget } from "./hooks/useModalFocusTrap";

const BalanceCodexModal = lazy(() => import("./components/BalanceCodexModal"));

const cloneWorld = cloneWorldState;

/** Cheap progress fingerprint: changes whenever time advances or a chronicle entry is written. */
function computeProgressSignature(ws: WorldState | null): string {
  if (!ws) return "";
  return `${ws.packId}:${ws.seed}:${ws.totalDays}:${ws.chronicleLog?.length ?? 0}`;
}

const QUICK_LOAD_CONFIRM_WINDOW_MS = 4000;

function isSameMapHit(a: MapHitResult, b: MapHitResult): boolean {
  if (!a || !b) return a === b;
  if (a.kind === "location" && b.kind === "location") return a.locationId === b.locationId;
  if (a.kind === "squad" && b.kind === "squad") return a.squadId === b.squadId;
  return false;
}

export const App: React.FC = () => {
  const { t, i18n } = useTranslation(["map", "common", "city"]);
  const activeLocale = normalizeLocale(i18n.language);
  const [packs, setPacks] = useState<PackSourceInfo[]>([]);
  const [selectedPackId, setSelectedPackId] = useState<string>("dayin-core");
  const [bundle, setBundle] = useState<PackBundle | null>(null);
  const [customCharacters, setCustomCharacters] = useState<CustomCharacterInput[]>([]);
  const [loadingPack, setLoadingPack] = useState<boolean>(true);
  const [packError, setPackError] = useState<string | null>(null);

  const [worldState, setWorldState] = useState<WorldState | null>(null);
  const worldStateRef = useRef<WorldState | null>(null);
  const commitWorldState = useCallback((next: WorldState | null) => {
    if (next) {
      ensurePackCatalogAttached(next);
    }
    worldStateRef.current = next;
    setWorldState(next);
  }, []);
  const [screenMode, setScreenMode] = useState<"title" | "map" | "city">("title");
  const [activeCityId, setActiveCityId] = useState<string | null>(null);
  const [selectedLocationId, setSelectedLocationId] = useState<string | null>(null);
  const [selectedSquadId, setSelectedSquadId] = useState<string | null>(null);
  const [hoveredLocationId, setHoveredLocationId] = useState<string | null>(null);
  const [hoveredMapInfo, setHoveredMapInfo] = useState<{
    hit: MapHitResult;
    x: number;
    y: number;
  } | null>(null);
  const [travelMode, setTravelMode] = useState<MovementMode>("regular");
  const [seasonPreview, setSeasonPreview] = useState<Season | null>(null);
  const [travelNotice, setTravelNotice] = useState<string | null>(null);

  const [showGazette, setShowGazette] = useState<boolean>(false);
  const [showSaveLoad, setShowSaveLoad] = useState<boolean>(false);
  const [showChangelog, setShowChangelog] = useState<boolean>(false);
  const [showCredits, setShowCredits] = useState<boolean>(false);
  const [showMusicPlayer, setShowMusicPlayer] = useState<boolean>(false);
  const [showRosterModal, setShowRosterModal] = useState<boolean>(false);
  const [showWorldLedger, setShowWorldLedger] = useState<boolean>(false);
  const [balanceCodexTab, setBalanceCodexTab] = useState<BalanceCodexTab | null>(null);
  const [showDiplomacyModal, setShowDiplomacyModal] = useState<boolean>(false);
  const [openingCurtain, setOpeningCurtain] = useState<{
    id: number;
    era: string;
    headline: string;
    subline: string;
  } | null>(null);
  const openingCurtainTimerRef = useRef<number | null>(null);
  const [manualCouncilOpen, setManualCouncilOpen] = useState<boolean>(false);
  const [marketModalTab, setMarketModalTab] = useState<"trade" | "domestic" | null>(null);
  const [debateSummary, setDebateSummary] = useState<DebateOutcomeResult | null>(null);
  const lastDebateStakeRef = useRef<{
    stakeKind?: DebateStakeKind;
    targetCharId: string;
  } | null>(null);
  const [duelSummary, setDuelSummary] = useState<DuelOutcome | null>(null);
  const [battleSummary, setBattleSummary] = useState<BattleOutcome | null>(null);
  const [showEndgameModal, setShowEndgameModal] = useState<boolean>(false);
  const [memoryGraphCharId, setMemoryGraphCharId] = useState<string | null | undefined>(undefined);
  const [appReady, setAppReady] = useState<boolean>(false);
  const [autosaveSettings, setAutosaveSettings] = useState<AutosaveSettings>(() =>
    loadAutosaveSettings()
  );
  const [saveListVersion, setSaveListVersion] = useState<number>(0);
  const [saveToast, setSaveToast] = useState<{
    id: number;
    text: string;
    kind: "auto" | "quick" | "error";
  } | null>(null);
  const [globalToasts, setGlobalToasts] = useState<
    Array<{
      id: number;
      text: string;
      tone: "info" | "success" | "warning" | "error";
      category?: "battle_opening";
    }>
  >([]);
  const pushGlobalToast = useCallback(
    (
      text: string,
      tone: "info" | "success" | "warning" | "error" = "info",
      category?: "battle_opening"
    ) => {
      if (!text.trim()) return;
      const id = Date.now() + Math.floor(Math.random() * 1000);
      setGlobalToasts((prev) => [...prev.slice(-2), { id, text, tone, category }]);
      if (typeof window !== "undefined") {
        window.setTimeout(
          () => setGlobalToasts((prev) => prev.filter((item) => item.id !== id)),
          tone === "error" || tone === "warning" ? 4200 : 2800
        );
      }
    },
    []
  );
  const dismissOpeningBattleToasts = useCallback(() => {
    setGlobalToasts((prev) => prev.filter((item) => item.category !== "battle_opening"));
  }, []);
  const [inkTransitionActive, setInkTransitionActive] = useState(false);
  const [seasonBanner, setSeasonBanner] = useState<{ id: number; season: Season } | null>(null);
  const prevSeasonRef = useRef<Season | null>(null);
  const saveToastTimerRef = useRef<number | null>(null);
  const autosaveInFlightRef = useRef<boolean>(false);
  const pendingAutosaveRef = useRef<{
    state: WorldState;
    reasonKey: AutosaveReasonKey;
    showToast: boolean;
  } | null>(null);
  const lastAutosaveDedupRef = useRef<string>("");
  // QA-028: unsaved-progress tracking (updated on manual/quick/auto save, new game and load)
  const [lastSavedSignature, setLastSavedSignature] = useState<string>("");
  const lastSavedSignatureRef = useRef<string>("");
  const markProgressSaved = useCallback((ws: WorldState | null) => {
    const sig = computeProgressSignature(ws);
    lastSavedSignatureRef.current = sig;
    setLastSavedSignature(sig);
  }, []);
  const quickLoadArmedUntilRef = useRef<number>(0);
  const prevWorldMetaRef = useRef<
    (AutosaveTransitionSnapshot & { snapshot: WorldState }) | null
  >(null);

  const flashSaveToast = useCallback((text: string, kind: "auto" | "quick" | "error") => {
    if (saveToastTimerRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(saveToastTimerRef.current);
    }
    setSaveToast({ id: Date.now(), text, kind });
    if (typeof window !== "undefined") {
      saveToastTimerRef.current = window.setTimeout(
        () => setSaveToast(null),
        kind === "error" ? 3200 : 2100
      );
    }
  }, []);

  // Register ambient score intent on mount; first user gesture unlocks Web Audio automatically
  useEffect(() => {
    pentatonicSynth.startAmbient();
  }, []);

  // Adaptive Song-Dynasty Eight-Tone Music Director Sync + Season-Change Leitmotif Banner
  useEffect(() => {
    const curSeason = seasonPreview ?? worldState?.season ?? "spring";
    if (screenMode === "title" || !worldState) {
      pentatonicSynth.setAdaptiveContext({
        scene: "title",
        season: curSeason,
        isDusk: false,
        hotspot: undefined,
        intensity: 0.35,
        focusDampened: false,
      });
      return;
    }

    const hasInheritance = Boolean(worldState.pendingInheritance);
    const hasEndgame = Boolean(showEndgameModal && worldState.endgameResult);
    const hasDuel = Boolean(worldState.pendingDuel || duelSummary);
    const hasBattle = Boolean(worldState.pendingBattle || battleSummary);
    const hasDebate = Boolean(worldState.pendingDebate || debateSummary);

    const audioScene = hasInheritance
      ? "inheritance"
      : hasEndgame
      ? "endgame"
      : hasDuel
      ? "duel"
      : hasBattle
      ? "battle"
      : hasDebate
      ? "rhetoric"
      : screenMode === "city"
      ? "city"
      : "map";

    const player = worldState.characters[worldState.playerCharId];
    const focalLocId =
      screenMode === "city" && activeCityId
        ? activeCityId
        : worldState.pendingBattle?.locationId ??
          worldState.pendingDuel?.locationId ??
          selectedLocationId ??
          player?.locationId ??
          null;
    const focalLoc = focalLocId ? worldState.locations[focalLocId] : undefined;
    const focalRegion = focalLoc ? worldState.regions[focalLoc.regionId] : undefined;

    let intensity = 0.38;
    if (audioScene === "duel" && worldState.pendingDuel) {
      const san9Raw = worldState.pendingDuel.san9;
      const mom = Math.abs(san9Raw?.momentum ?? 0);
      intensity = Math.min(
        1,
        0.4 + Math.min(0.42, mom / 180) + (san9Raw?.queuedFinisherCardId ? 0.18 : 0)
      );
    } else if (audioScene === "battle" && worldState.pendingBattle) {
      const pb = worldState.pendingBattle;
      const lowMorale = Math.min(pb.attackerMorale, pb.defenderMorale) < 48;
      intensity = Math.min(
        1,
        0.38 + (pb.gateOpen ? 0.26 : 0) + (lowMorale ? 0.22 : 0) + (pb.turn >= 5 ? 0.14 : 0)
      );
    } else if (audioScene === "rhetoric" && worldState.pendingDebate) {
      const pd = worldState.pendingDebate;
      const compRatio = pd.composure / Math.max(1, pd.maxComposure);
      intensity = Math.min(0.96, Math.max(0.32, 0.32 + (1 - compRatio) * 0.64));
    }

    const focusDampened =
      (audioScene === "map" || audioScene === "city") &&
      Boolean(worldState.pendingCouncil || manualCouncilOpen || showDiplomacyModal);

    const prevCtx = pentatonicSynth.getAdaptiveContext();
    pentatonicSynth.setAdaptiveContext({
      scene: audioScene,
      season: curSeason,
      climateZone: focalRegion?.climateZone,
      locationType: focalLoc?.type,
      hotspot: audioScene === "city" ? prevCtx.hotspot : undefined,
      isDusk: audioScene === "city" ? prevCtx.isDusk : false,
      track:
        audioScene === "endgame" && worldState.endgameResult
          ? worldState.endgameResult.track
          : player?.track,
      intensity,
      focusDampened,
    });
  }, [
    screenMode,
    seasonPreview,
    worldState,
    activeCityId,
    selectedLocationId,
    showEndgameModal,
    manualCouncilOpen,
    showDiplomacyModal,
    Boolean(duelSummary),
    Boolean(battleSummary),
    Boolean(debateSummary),
  ]);

  useEffect(() => {
    if (!worldState || screenMode === "title") {
      prevSeasonRef.current = worldState?.season ?? null;
      setSeasonBanner(null);
      return;
    }
    if (prevSeasonRef.current && prevSeasonRef.current !== worldState.season) {
      const seasonCue =
        worldState.season === "spring"
          ? "season_spring"
          : worldState.season === "summer"
          ? "season_summer"
          : worldState.season === "autumn"
          ? "season_autumn"
          : "season_winter";
      playCue(seasonCue);
      const nextBanner = { id: Date.now(), season: worldState.season };
      setSeasonBanner(nextBanner);
      const tid = window.setTimeout(() => {
        setSeasonBanner((cur) => (cur?.id === nextBanner.id ? null : cur));
      }, 2400);
      prevSeasonRef.current = worldState.season;
      return () => {
        window.clearTimeout(tid);
        setSeasonBanner(null);
      };
    }
    prevSeasonRef.current = worldState.season;
    return undefined;
  }, [worldState?.season, screenMode]);

  const triggerInkScreenSwap = useCallback((nextMode: "map" | "city") => {
    playCue("paper_unfurl");
    if (nextMode === "city") {
      setTravelNotice(null);
    }
    setInkTransitionActive(true);
    setScreenMode(nextMode);
    window.setTimeout(() => setInkTransitionActive(false), 260);
  }, []);

  // Auto-expire transient map notices so they never linger permanently or collide with banners
  useEffect(() => {
    if (!travelNotice) return undefined;
    const tid = window.setTimeout(() => {
      setTravelNotice((cur) => (cur === travelNotice ? null : cur));
    }, 5200);
    return () => window.clearTimeout(tid);
  }, [travelNotice]);

  const handleUpdateAutosaveSettings = useCallback((next: AutosaveSettings) => {
    setAutosaveSettings(next);
    saveAutosaveSettings(next);
  }, []);

  const flushAutosaveQueue = useCallback(async () => {
    if (autosaveInFlightRef.current) return;
    const job = pendingAutosaveRef.current;
    if (!job) return;
    pendingAutosaveRef.current = null;
    autosaveInFlightRef.current = true;
    try {
      const res = await performRotatingAutosave(job.state, job.reasonKey);
      if (res.ok) {
        markProgressSaved(job.state);
        setSaveListVersion((v) => v + 1);
        if (job.showToast) {
          flashSaveToast(
            t("city:saveLoad.autoToast", {
              date: t("common:date.ymd", {
                year: job.state.year,
                month: job.state.month,
                day: job.state.day,
              }),
            }),
            "auto"
          );
        }
      } else if (res.error) {
        flashSaveToast(res.error, "error");
        pushGlobalToast(res.error, "warning");
      }
    } finally {
      autosaveInFlightRef.current = false;
      if (pendingAutosaveRef.current) {
        void flushAutosaveQueue();
      }
    }
  }, [flashSaveToast, markProgressSaved, pushGlobalToast, t]);

  const lastDailyAutosaveTsRef = useRef<number>(0);

  const queueAutosave = useCallback(
    (snapshot: WorldState, reasonKey: AutosaveReasonKey, showToast = true) => {
      if (
        reasonKey === "daily_tick" &&
        (snapshot.speed === "2x" || snapshot.speed === "4x")
      ) {
        const now = Date.now();
        if (now - lastDailyAutosaveTsRef.current < 2200) {
          return;
        }
        lastDailyAutosaveTsRef.current = now;
      }
      const dedupKey = `${snapshot.packId}:${snapshot.seed}:${snapshot.totalDays}:${reasonKey}`;
      if (lastAutosaveDedupRef.current === dedupKey) return;
      lastAutosaveDedupRef.current = dedupKey;
      pendingAutosaveRef.current = {
        state: cloneWorld(snapshot),
        reasonKey,
        showToast,
      };
      void flushAutosaveQueue();
    },
    [flushAutosaveQueue]
  );

  const mapCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewportRef = useRef<MapViewport | null>(null);
  const targetViewportRef = useRef<MapViewport | null>(null);
  const mapParticlesRef = useRef<WeatherParticle[]>(
    createWeatherParticles(DEFAULT_WORLD_MAP_PARTICLE_COUNT, 1400, 900, 4242)
  );
  const mapDragRef = useRef<{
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
  const mapPointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const mapPinchRef = useRef<{
    dist: number;
    midX: number;
    midY: number;
    startZoom: number;
    startPanX: number;
    startPanY: number;
  } | null>(null);
  const smokeRanRef = useRef<boolean>(false);

  // M2 + M3 + M4 SimHooks registration
  const simHooks: SimHooks = useMemo(
    () => ({
      onDayTick: (state, hooks) => {
        runDailyAiTick(state, undefined, hooks, defaultNarrativeProvider);
      },
      onMonthTick: (state, hooks) => {
        runMonthlyAiTick(state, undefined, hooks, defaultNarrativeProvider);
        evaluateCareerEndgame(state);
      },
      onStartDebate: (state, spec, cont) => {
        startDebate(state, spec, cont, undefined, defaultNarrativeProvider);
      },
      onStartDuel: (state, spec, cont) => {
        startDuel(state, spec, cont, undefined, defaultNarrativeProvider);
      },
      onStartBattle: (state, spec, cont) => {
        startBattle(state, spec, cont, undefined, defaultNarrativeProvider);
      },
      onTriggerEndgame: (state, spec) => {
        triggerCareerEndgame(state, spec.track, defaultNarrativeProvider, {
          actorId: spec.championCharId,
          endingKey: spec.endingKey,
        });
      },
    }),
    []
  );

  const consumeWorldNotices = useCallback((next: WorldState): string | null => {
    const notices = drainSimNotices(next);
    let latestText: string | null = null;
    for (const n of notices) {
      if (n.cue) {
        playCue(n.cue);
      }
      if (n.text) {
        latestText = n.text;
      }
    }
    return latestText;
  }, []);

  const runTickDayWithM2Hooks = useCallback(
    (next: WorldState, prevPendingCouncil: boolean): { ticked: boolean; caravanMsg: string | null } => {
      const ticked = tickDay(next, simHooks, defaultNarrativeProvider);
      if (!ticked) return { ticked: false, caravanMsg: null };

      const caravanMsg = consumeWorldNotices(next);
      if (next.pendingCouncil && !prevPendingCouncil) {
        playCue("seal_stamp");
      }

      return { ticked: true, caravanMsg };
    },
    [consumeWorldNotices, simHooks]
  );

  const loadPackList = useCallback(async () => {
    const discovered = await platformBridge.listPacks();
    setPacks(discovered);
    return discovered;
  }, []);

  const loadPackContent = useCallback(
    async (packId: string): Promise<PackBundle | null> => {
      setLoadingPack(true);
      setPackError(null);
      try {
        const files = await platformBridge.listPackFiles(packId);
        const rawFiles: Record<string, string> = {};
        await Promise.all(
          files.map(async (relPath) => {
            rawFiles[relPath] = await platformBridge.readPackFile(packId, relPath);
          })
        );
        const parsedBundle = buildPackBundleFromRawFiles(rawFiles);
        registerPackBundle(parsedBundle, activeLocale);
        const customRaw = await platformBridge.loadCustomCharacters(packId);
        let parsedCustom: CustomCharacterInput[] = [];
        try {
          const arr = JSON.parse(customRaw) as unknown;
          if (Array.isArray(arr)) {
            parsedCustom = arr as CustomCharacterInput[];
          }
        } catch {
          parsedCustom = [];
        }
        setBundle(parsedBundle);
        setCustomCharacters(parsedCustom);
        return parsedBundle;
      } catch (err) {
        setBundle(null);
        setPackError(err instanceof Error ? err.message : String(err));
        return null;
      } finally {
        setLoadingPack(false);
      }
    },
    [activeLocale]
  );

  const ensurePackBundleLoaded = useCallback(
    async (packId: string) => {
      if (bundle?.manifest.id === packId || getRegisteredPackCatalog(packId)) {
        return;
      }
      setSelectedPackId(packId);
      await loadPackContent(packId);
    },
    [bundle, loadPackContent]
  );

  // Initial bootstrap: discover packs and load default pack
  useEffect(() => {
    preloadCoreArtwork();
    let active = true;
    (async () => {
      try {
        const discovered = await loadPackList();
        if (!active) return;
        const firstId =
          discovered.find((p) => p.id === "dayin-core")?.id ?? discovered[0]?.id ?? "dayin-core";
        setSelectedPackId(firstId);
        await loadPackContent(firstId);
      } catch (err) {
        if (active) {
          setPackError(err instanceof Error ? err.message : String(err));
          setLoadingPack(false);
        }
      } finally {
        if (active) {
          setAppReady(true);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [loadPackList, loadPackContent]);

  // IRONREIGN_SMOKE_TEST automated desktop verification round-trip
  useEffect(() => {
    if (!appReady || smokeRanRef.current) return;
    smokeRanRef.current = true;

    (async () => {
      try {
        const env = await platformBridge.getEnv();
        if (!env.smokeTest) return;

        if (!bundle) {
          await platformBridge.reportSmokeResult(
            false,
            packError ?? "pack bundle failed to load"
          );
          return;
        }

        // Ensure UI & canvas render readiness on desktop webview
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

        const smokeWorld = createWorldFromPack(bundle, {
          scenarioId: bundle.manifest.scenarios[0]?.id,
          seed: 1126,
        });
        const payload = serializeSave(smokeWorld, "2026-12-13T00:00:00.000Z");
        await platformBridge.saveSlot("smoke_test", payload);
        const loaded = await platformBridge.loadSlot("smoke_test");
        const parsed = deserializeSave(loaded);
        await platformBridge.deleteSlot("smoke_test");

        const ok =
          parsed.packId === smokeWorld.packId &&
          parsed.scenarioId === smokeWorld.scenarioId &&
          Object.keys(parsed.worldState.locations).length ===
            Object.keys(smokeWorld.locations).length;

        await platformBridge.reportSmokeResult(
          ok,
          ok
            ? `Native WKWebView + SaveService round-trip passed (${Object.keys(parsed.worldState.locations).length} locations)`
            : "SaveService round-trip mismatch"
        );
      } catch (err) {
        try {
          const msg =
            err instanceof SaveVersionTooNewError
              ? t("common:saveLoad.versionTooNewError", {
                  foundVersion: err.foundVersion,
                  maxSupportedVersion: err.maxSupportedVersion,
                })
              : err instanceof Error
              ? err.message
              : String(err);
          await platformBridge.reportSmokeResult(false, msg);
        } catch {
          // Ignore secondary IPC failure during shutdown.
        }
      }
    })();
  }, [appReady, bundle, packError, t]);

  const handleSelectPack = useCallback(
    (packId: string) => {
      setSelectedPackId(packId);
      void loadPackContent(packId);
    },
    [loadPackContent]
  );

  const handleSaveCustomCharacters = useCallback(
    async (packId: string, list: CustomCharacterInput[]) => {
      await platformBridge.saveCustomCharacters(packId, JSON.stringify(list));
      setCustomCharacters(list);
    },
    []
  );

  const handleStartCampaign = useCallback(
    (opts: {
      scenarioId: string;
      seed: number;
      playerCharId: string;
      customCharacters: CustomCharacterInput[];
    }) => {
      if (!bundle) return;
      const ws = createWorldFromPack(bundle, {
        scenarioId: opts.scenarioId,
        seed: opts.seed,
        playerCharId: opts.playerCharId,
        customCharacters: opts.customCharacters,
      });
      const player = ws.characters[ws.playerCharId];
      setTravelMode(player?.track === "sect" || player?.track === "outlaw" ? "martial" : "regular");
      prevWorldMetaRef.current = {
        ...extractAutosaveSnapshot(ws),
        snapshot: ws,
      };
      lastAutosaveDedupRef.current = "";
      commitWorldState(ws);
      markProgressSaved(ws);
      if (autosaveSettings.onMilestone || autosaveSettings.frequency !== "off") {
        queueAutosave(ws, "campaign_start", false);
      }
      setSelectedLocationId(player?.locationId ?? null);
      setActiveCityId(null);
      setSeasonPreview(null);
      setTravelNotice(null);
      setManualCouncilOpen(false);
      setMarketModalTab(null);
      setDebateSummary(null);
      setDuelSummary(null);
      setBattleSummary(null);
      setShowEndgameModal(false);
      setShowRosterModal(false);
      setShowWorldLedger(false);
      setBalanceCodexTab(null);
      setMemoryGraphCharId(undefined);
      setScreenMode("map");
      viewportRef.current = null;
      pentatonicSynth.startAmbient();
      const locName = player
        ? ws.locations[player.locationId]?.name ?? t("map:opening.fallbackRegion")
        : t("map:opening.fallbackRegion");
      const trackName = player
        ? ws.tracks[player.track]?.name ?? t("map:opening.fallbackTrack")
        : t("map:opening.fallbackTrack");
      if (openingCurtainTimerRef.current !== null && typeof window !== "undefined") {
        window.clearTimeout(openingCurtainTimerRef.current);
      }
      setOpeningCurtain({
        id: Date.now(),
        era: t("map:opening.era", {
          year: ws.year,
          season: t(`common:season.${ws.season}`),
        }),
        headline: t("map:opening.headline", {
          name: player?.name ?? t("common:character.unnamedHero"),
        }),
        subline: t("map:opening.subline", { location: locName, track: trackName }),
      });
      if (typeof window !== "undefined") {
        openingCurtainTimerRef.current = window.setTimeout(() => setOpeningCurtain(null), 3300);
      }
    },
    [
      autosaveSettings.frequency,
      autosaveSettings.onMilestone,
      bundle,
      commitWorldState,
      markProgressSaved,
      queueAutosave,
      t,
    ]
  );

  const localizedBundle = useMemo(
    () => (bundle ? localizePackBundle(bundle, activeLocale) : null),
    [bundle, activeLocale]
  );

  // Sync active WorldState pack text immediately whenever the player switches language mid-game
  useEffect(() => {
    const cur = worldStateRef.current;
    if (!cur || !bundle || cur.packId !== bundle.manifest.id) return;
    const next = cloneWorld(cur);
    applyPackLocaleToWorldState(next, bundle, activeLocale);
    commitWorldState(next);
  }, [activeLocale, bundle, commitWorldState]);

  const handleLoadWorld = useCallback(
    (restored: WorldState) => {
      const next = cloneWorld(restored);
      if (bundle && next.packId === bundle.manifest.id) {
        applyPackLocaleToWorldState(next, bundle, activeLocale);
      }
      prevWorldMetaRef.current = {
        ...extractAutosaveSnapshot(next),
        snapshot: next,
      };
      commitWorldState(next);
      markProgressSaved(next);
      quickLoadArmedUntilRef.current = 0;
      const player = next.characters[next.playerCharId];
      setSelectedLocationId(player?.locationId ?? null);
      setActiveCityId(null);
      setManualCouncilOpen(false);
      setMarketModalTab(null);
      setDebateSummary(null);
      setDuelSummary(null);
      setBattleSummary(null);
      setShowEndgameModal(Boolean(restored.endgameResult && !restored.endgameAcknowledged));
      setShowRosterModal(false);
      setShowWorldLedger(false);
      setBalanceCodexTab(null);
      setMemoryGraphCharId(undefined);
      setScreenMode("map");
      setShowSaveLoad(false);
      viewportRef.current = null;
      pentatonicSynth.startAmbient();
    },
    [activeLocale, bundle, commitWorldState, markProgressSaved]
  );

  const handleQuickContinueLatest = useCallback(
    async (slotId: string) => {
      try {
        const raw = await platformBridge.loadSlot(slotId);
        const saveData = deserializeSave(raw);
        const availPacks = packs.length > 0 ? packs : await platformBridge.listPacks();
        const compat = validateSaveCompatibility(saveData, availPacks);
        await ensurePackBundleLoaded(saveData.packId);
        const restored = restoreWorldFromSave(saveData, availPacks);
        playCue("seal_stamp");
        handleLoadWorld(restored);
        if (compat.versionMismatch) {
          pushGlobalToast(t("city:saveLoad.loadVersionMismatch", { slotId }), "warning");
        }
      } catch (err) {
        playCue("alert");
        const msg =
          err instanceof SaveVersionTooNewError
            ? t("common:saveLoad.versionTooNewError", {
                foundVersion: err.foundVersion,
                maxSupportedVersion: err.maxSupportedVersion,
              })
            : err instanceof Error
            ? err.message
            : String(err);
        pushGlobalToast(msg, "error");
        setShowSaveLoad(true);
      }
    },
    [ensurePackBundleLoaded, packs, handleLoadWorld, pushGlobalToast, t]
  );

  // Auto-open EndgameScrollModal when worldState.endgameResult is newly produced (unacknowledged)
  const prevEndgameRef = useRef<boolean>(false);
  useEffect(() => {
    const hasUnackedEndgame = Boolean(
      worldState?.endgameResult && !worldState.endgameAcknowledged
    );
    if (hasUnackedEndgame && !prevEndgameRef.current) {
      playCue("seal_stamp");
      setShowEndgameModal(true);
    }
    prevEndgameRef.current = hasUnackedEndgame;
  }, [worldState?.endgameResult, worldState?.endgameAcknowledged]);

  // Automatic rotating saves driven by pure sim evaluateAutosaveTransition()
  useEffect(() => {
    if (!worldState || screenMode === "title") return;
    const prev = prevWorldMetaRef.current;

    if (prev) {
      const decision = evaluateAutosaveTransition(prev, worldState, autosaveSettings);
      if (decision) {
        queueAutosave(
          decision.usePreviousSnapshot ? prev.snapshot : worldState,
          decision.reasonKey,
          decision.showToast
        );
      }
    }

    prevWorldMetaRef.current = {
      ...extractAutosaveSnapshot(worldState),
      snapshot: worldState,
    };
  }, [autosaveSettings, queueAutosave, screenMode, worldState]);

  const handleQuickSave = useCallback(async () => {
    const cur = worldStateRef.current;
    if (!cur) return;
    if (cur.pendingDuel !== null || cur.pendingDebate !== null) {
      playCue("alert");
      flashSaveToast(t("common:safeguard.quickSaveBlockedInDuel"), "error");
      return;
    }
    const res = await performQuickSave(cur);
    if (res.ok) {
      markProgressSaved(cur);
      playCue("seal_stamp");
      setSaveListVersion((v) => v + 1);
      flashSaveToast(
        t("city:saveLoad.quickSaveToast", {
          date: t("common:date.ymd", { year: cur.year, month: cur.month, day: cur.day }),
        }),
        "quick"
      );
    } else {
      playCue("alert");
      flashSaveToast(t("city:saveLoad.quickSaveFail", { error: res.error ?? "" }), "error");
    }
  }, [flashSaveToast, markProgressSaved, t]);

  const handleQuickLoad = useCallback(async () => {
    try {
      const raw = await platformBridge.loadSlot(QUICKSAVE_SLOT_ID);
      const saveData = deserializeSave(raw);
      const avail = packs.length > 0 ? packs : await platformBridge.listPacks();
      validateSaveCompatibility(saveData, avail);
      await ensurePackBundleLoaded(saveData.packId);
      const restored = restoreWorldFromSave(saveData, avail);
      playCue("seal_stamp");
      handleLoadWorld(restored);
      flashSaveToast(
        t("city:saveLoad.quickLoadToast", {
          date: t("common:date.ymd", {
            year: restored.year,
            month: restored.month,
            day: restored.day,
          }),
        }),
        "quick"
      );
    } catch (err) {
      playCue("alert");
      if (err instanceof SaveVersionTooNewError) {
        const msg = t("common:saveLoad.versionTooNewError", {
          foundVersion: err.foundVersion,
          maxSupportedVersion: err.maxSupportedVersion,
        });
        flashSaveToast(msg, "error");
        pushGlobalToast(msg, "error");
      } else {
        flashSaveToast(t("city:saveLoad.quickLoadMissing"), "error");
      }
    }
  }, [ensurePackBundleLoaded, flashSaveToast, handleLoadWorld, packs, pushGlobalToast, t]);

  const resetSessionToTitle = useCallback(() => {
    pentatonicSynth.startAmbient();
    commitWorldState(null);
    markProgressSaved(null);
    quickLoadArmedUntilRef.current = 0;
    prevWorldMetaRef.current = null;
    pendingAutosaveRef.current = null;
    setActiveCityId(null);
    setSelectedLocationId(null);
    setSelectedSquadId(null);
    setShowRosterModal(false);
    setShowWorldLedger(false);
    setBalanceCodexTab(null);
    setShowDiplomacyModal(false);
    setShowGazette(false);
    setManualCouncilOpen(false);
    setMarketModalTab(null);
    setDebateSummary(null);
    setDuelSummary(null);
    setBattleSummary(null);
    setShowEndgameModal(false);
    setMemoryGraphCharId(undefined);
    setOpeningCurtain(null);
    setTravelNotice(null);
    setScreenMode("title");
  }, [commitWorldState, markProgressSaved]);

  const hasUnsavedProgress = Boolean(
    worldState &&
      screenMode !== "title" &&
      computeProgressSignature(worldState) !== lastSavedSignature
  );
  const hasUnsavedProgressRef = useRef<boolean>(false);
  hasUnsavedProgressRef.current = hasUnsavedProgress;

  // QA-028: emergency autosave when the tab/window is closed or backgrounded. Never blocks
  // unload (no beforeunload preventDefault) so reloads and OS shutdowns stay frictionless.
  const emergencyAutosaveActive = screenMode !== "title" && worldState !== null;
  useEffect(() => {
    if (!emergencyAutosaveActive || typeof window === "undefined") return undefined;
    const persistNow = () => {
      const cur = worldStateRef.current;
      if (!cur) return;
      if (computeProgressSignature(cur) === lastSavedSignatureRef.current) return;
      // Mid-combat snapshots are covered by the pre_battle / pre_duel milestone autosaves.
      if (cur.pendingDuel || cur.pendingBattle || cur.pendingDebate) return;
      lastDailyAutosaveTsRef.current = 0;
      queueAutosave(cur, "daily_tick", false);
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") persistNow();
    };
    window.addEventListener("pagehide", persistNow);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", persistNow);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [emergencyAutosaveActive, queueAutosave]);

  const playerLocationId = worldState?.characters[worldState.playerCharId]?.locationId ?? null;
  useEffect(() => {
    if (screenMode === "city" && playerLocationId && activeCityId && activeCityId !== playerLocationId) {
      setActiveCityId(playerLocationId);
      setSelectedLocationId(playerLocationId);
    }
  }, [screenMode, playerLocationId, activeCityId]);

  const hasBlockingMapModal = Boolean(
    showGazette ||
      showSaveLoad ||
      showChangelog ||
      showCredits ||
      showMusicPlayer ||
      showRosterModal ||
      showWorldLedger ||
      balanceCodexTab !== null ||
      showDiplomacyModal ||
      manualCouncilOpen ||
      marketModalTab !== null ||
      debateSummary ||
      duelSummary ||
      battleSummary ||
      showEndgameModal ||
      memoryGraphCharId !== undefined ||
      worldState?.pendingCouncil ||
      worldState?.pendingDebate ||
      worldState?.pendingDuel ||
      worldState?.pendingBattle ||
      worldState?.pendingDefenseBattle ||
      worldState?.pendingEvent ||
      worldState?.pendingInheritance
  );

  // Semi-realtime time loop (1x / 2x / 4x)
  useEffect(() => {
    if (!worldState || screenMode !== "map") return;
    const dps = getDaysPerSecond(worldState.speed);
    if (dps <= 0) return;
    if (
      hasBlockingMapModal ||
      worldState.pendingInterception ||
      (worldState.endgameResult && !worldState.endgameAcknowledged)
    ) {
      return;
    }

    const intervalMs = Math.max(180, Math.round(1000 / dps));
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      const cur = worldStateRef.current;
      if (!cur || cur.speed === "paused") return;
      const next = cloneWorld(cur);
      const { ticked, caravanMsg } = runTickDayWithM2Hooks(next, cur.pendingCouncil);
      if (!ticked) return;

      commitWorldState(next);
      if (caravanMsg) {
        setTravelNotice(caravanMsg);
      }
      if (next.pendingEvent && !cur.pendingEvent) {
        playCue("alert");
      } else if (next.pendingInterception && !cur.pendingInterception) {
        playCue("alert");
      } else if (next.pendingDuel && !cur.pendingDuel) {
        playCue("blade_clash");
      } else if (next.pendingBattle && !cur.pendingBattle) {
        playCue("war_drum");
      } else if (next.autoPauseReason === "arrived_location") {
        playCue("wood_clack");
      }
    }, intervalMs);

    return () => clearInterval(timer);
  }, [
    worldState?.speed,
    worldState?.pendingEvent,
    worldState?.pendingInterception,
    worldState?.pendingCouncil,
    worldState?.pendingDebate,
    worldState?.pendingDuel,
    worldState?.pendingBattle,
    worldState?.pendingDefenseBattle,
    worldState?.pendingInheritance,
    worldState?.endgameResult,
    worldState?.endgameAcknowledged,
    manualCouncilOpen,
    marketModalTab,
    debateSummary,
    duelSummary,
    battleSummary,
    showEndgameModal,
    showRosterModal,
    showWorldLedger,
    balanceCodexTab,
    showDiplomacyModal,
    showGazette,
    showSaveLoad,
    showChangelog,
    showCredits,
    showMusicPlayer,
    hasBlockingMapModal,
    memoryGraphCharId,
    screenMode,
    runTickDayWithM2Hooks,
    commitWorldState,
  ]);

  // Keyboard shortcuts: Escape (close top modal / exit city), Space (pause/resume), 1/2/3/4 (speed),
  // E/C/T/G/R/M/S/H/+/−/0 (map ergonomics)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      // QA-029: let Space/Enter activate the focused control instead of toggling pause.
      if (
        (e.key === " " || e.key === "Enter" || e.code === "Space") &&
        isInteractiveKeyTarget(e.target)
      ) {
        return;
      }

      // Allow Escape to close Credits, Changelog, or Save/Load even on Title screen
      if (e.key === "Escape") {
        if (showMusicPlayer) {
          setShowMusicPlayer(false);
          return;
        }
        if (showCredits) {
          setShowCredits(false);
          return;
        }
        if (showChangelog) {
          setShowChangelog(false);
          return;
        }
        if (showSaveLoad) {
          setShowSaveLoad(false);
          return;
        }
      }

      const curWorld = worldStateRef.current;
      if (!curWorld || screenMode === "title") return;

      // F5 Quick Save / F9 Quick Load across map & city screens (when no mandatory combat/modal active)
      if (e.key === "F5" || e.key === "F9") {
        if (
          e.key === "F5" &&
          !showSaveLoad &&
          (curWorld.pendingDuel !== null || curWorld.pendingDebate !== null)
        ) {
          e.preventDefault();
          void handleQuickSave();
          return;
        }
        const inCombatOrMandatory = Boolean(
          curWorld.pendingDuel ||
            curWorld.pendingBattle ||
            curWorld.pendingDefenseBattle ||
            curWorld.pendingDebate ||
            curWorld.pendingEvent ||
            curWorld.pendingInterception ||
            curWorld.pendingInheritance
        );
        if (!inCombatOrMandatory && !showSaveLoad) {
          e.preventDefault();
          if (e.key === "F5") {
            void handleQuickSave();
          } else {
            const now = Date.now();
            if (hasUnsavedProgressRef.current && now > quickLoadArmedUntilRef.current) {
              quickLoadArmedUntilRef.current = now + QUICK_LOAD_CONFIRM_WINDOW_MS;
              playCue("alert");
              pushGlobalToast(t("common:safeguard.quickLoadConfirm"), "warning");
            } else {
              quickLoadArmedUntilRef.current = 0;
              void handleQuickLoad();
            }
          }
          return;
        }
      }

      // Never intercept Escape during mandatory sim modals (duel/battle/debate/event/inheritance/pendingCouncil)
      if (e.key === "Escape") {
        if (showGazette) {
          setShowGazette(false);
          return;
        }
        if (showRosterModal) {
          setShowRosterModal(false);
          return;
        }
        if (balanceCodexTab !== null) {
          setBalanceCodexTab(null);
          return;
        }
        if (showWorldLedger) {
          setShowWorldLedger(false);
          return;
        }
        if (showDiplomacyModal) {
          setShowDiplomacyModal(false);
          return;
        }
        if (marketModalTab !== null) {
          setMarketModalTab(null);
          return;
        }
        if (
          manualCouncilOpen &&
          !curWorld.pendingCouncil &&
          !curWorld.pendingDebate &&
          !debateSummary
        ) {
          setManualCouncilOpen(false);
          return;
        }
        if (memoryGraphCharId !== undefined) {
          setMemoryGraphCharId(undefined);
          return;
        }
        if (showEndgameModal) {
          setShowEndgameModal(false);
          return;
        }
        if (debateSummary) {
          setDebateSummary(null);
          return;
        }
        if (duelSummary) {
          setDuelSummary(null);
          return;
        }
        if (battleSummary) {
          setBattleSummary(null);
          return;
        }
        if (
          curWorld.pendingCouncil ||
          curWorld.pendingDebate ||
          curWorld.pendingDuel ||
          curWorld.pendingBattle ||
          curWorld.pendingDefenseBattle ||
          curWorld.pendingInheritance ||
          curWorld.pendingEvent ||
          curWorld.pendingInterception
        ) {
          return;
        }
        if (screenMode === "city") {
          playCue("wood_clack");
          triggerInkScreenSwap("map");
          return;
        }
        if (selectedLocationId) {
          setSelectedLocationId(null);
          return;
        }
        return;
      }

      // Global 'B' hotkey toggles Balance Codex across Map & City screens (when no mandatory/blocking modal is active)
      if ((e.key === "b" || e.key === "B") && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (
          !showGazette &&
          !showSaveLoad &&
          !showChangelog &&
          !showCredits &&
          !showMusicPlayer &&
          !showRosterModal &&
          !showWorldLedger &&
          !showDiplomacyModal &&
          !manualCouncilOpen &&
          marketModalTab === null &&
          debateSummary === null &&
          duelSummary === null &&
          battleSummary === null &&
          !showEndgameModal &&
          memoryGraphCharId === undefined &&
          !curWorld.pendingCouncil &&
          !curWorld.pendingDebate &&
          !curWorld.pendingDuel &&
          !curWorld.pendingBattle &&
          !curWorld.pendingDefenseBattle &&
          !curWorld.pendingInheritance &&
          !curWorld.pendingEvent &&
          !curWorld.pendingInterception
        ) {
          e.preventDefault();
          playCue(balanceCodexTab !== null ? "wood_clack" : "paper_unfurl");
          setBalanceCodexTab((cur) => (cur !== null ? null : "economy"));
          return;
        }
      }

      if (screenMode !== "map" && screenMode !== "city") return;
      if (
        showGazette ||
        showSaveLoad ||
        showChangelog ||
        showCredits ||
        showMusicPlayer ||
        showRosterModal ||
        showWorldLedger ||
        balanceCodexTab !== null ||
        showDiplomacyModal ||
        manualCouncilOpen ||
        marketModalTab !== null ||
        debateSummary !== null ||
        duelSummary !== null ||
        battleSummary !== null ||
        showEndgameModal ||
        memoryGraphCharId !== undefined ||
        curWorld.pendingCouncil ||
        curWorld.pendingDebate ||
        curWorld.pendingDuel ||
        curWorld.pendingBattle ||
        curWorld.pendingDefenseBattle ||
        curWorld.pendingInheritance ||
        curWorld.pendingEvent ||
        curWorld.pendingInterception
      ) {
        return;
      }

      // Cross-screen quick modal shortcuts (work seamlessly on both World Map and City Scroll)
      if (e.key === "c" || e.key === "C") {
        const cur = worldStateRef.current;
        if (cur && isCharacterImprisoned(cur, cur.playerCharId)) {
          playCue("alert");
          pushGlobalToast(t("sim:time.imprisonActionLocked"), "warning");
          return;
        }
        if (cur) {
          const next = cloneWorld(cur);
          const res = openCouncil(next, next.playerCharId, undefined, defaultNarrativeProvider);
          if (res.ok) {
            playCue("seal_stamp");
            commitWorldState(next);
          }
        }
        setManualCouncilOpen(true);
        return;
      } else if (e.key === "d" || e.key === "D") {
        const cur = worldStateRef.current;
        if (cur && isCharacterImprisoned(cur, cur.playerCharId)) {
          playCue("alert");
          pushGlobalToast(t("sim:time.imprisonActionLocked"), "warning");
          return;
        }
        playCue("paper_unfurl");
        setShowDiplomacyModal(true);
        return;
      } else if (e.key === "t" || e.key === "T") {
        const cur = worldStateRef.current;
        if (cur && isCharacterImprisoned(cur, cur.playerCharId)) {
          playCue("alert");
          pushGlobalToast(t("sim:time.imprisonActionLocked"), "warning");
          return;
        }
        playCue("wood_clack");
        setMarketModalTab("trade");
        return;
      } else if (e.key === "g" || e.key === "G") {
        playCue("wood_clack");
        setShowGazette(true);
        return;
      } else if (e.key === "r" || e.key === "R") {
        playCue("wood_clack");
        setShowRosterModal(true);
        return;
      } else if (e.key === "m" || e.key === "M") {
        playCue("wood_clack");
        setMemoryGraphCharId(null);
        return;
      } else if (e.key === "s" || e.key === "S") {
        playCue("wood_clack");
        setShowSaveLoad(true);
        return;
      }

      if (screenMode !== "map") return;

      if (e.code === "Space") {
        e.preventDefault();
        const cur = worldStateRef.current;
        if (!cur) return;
        const nextSpeed: GameSpeed = cur.speed === "paused" ? "1x" : "paused";
        playCue("wood_clack");
        commitWorldState(shallowPatchWorldState(cur, { speed: nextSpeed, autoPauseReason: null }));
      } else if (e.key === "1") {
        const cur = worldStateRef.current;
        if (!cur) return;
        playCue("wood_clack");
        commitWorldState(shallowPatchWorldState(cur, { speed: "1x", autoPauseReason: null }));
      } else if (e.key === "2") {
        const cur = worldStateRef.current;
        if (!cur) return;
        playCue("wood_clack");
        commitWorldState(shallowPatchWorldState(cur, { speed: "2x", autoPauseReason: null }));
      } else if (e.key === "3" || e.key === "4") {
        const cur = worldStateRef.current;
        if (!cur) return;
        playCue("wood_clack");
        commitWorldState(shallowPatchWorldState(cur, { speed: "4x", autoPauseReason: null }));
      } else if (e.key === "e" || e.key === "E") {
        const pLoc = worldStateRef.current?.characters[worldStateRef.current.playerCharId]?.locationId;
        if (pLoc) {
          playCue("seal_stamp");
          const cur = worldStateRef.current;
          if (cur) {
            commitWorldState(
              shallowPatchWorldState(cur, { speed: "paused", autoPauseReason: "entered_location" })
            );
          }
          setActiveCityId(pLoc);
          triggerInkScreenSwap("city");
        }
      } else if (e.key === "h" || e.key === "H") {
        const cur = worldStateRef.current;
        const pLoc = cur?.characters[cur.playerCharId]?.locationId;
        const canvas = mapCanvasRef.current;
        if (cur && pLoc && canvas) {
          const loc = cur.locations[pLoc];
          if (loc) {
            playCue("wood_clack");
            const rect = canvas.getBoundingClientRect();
            const z = 1.25;
            targetViewportRef.current = {
              zoom: z,
              panX: rect.width * 0.5 - loc.x * z,
              panY: rect.height * 0.5 - loc.y * z,
            };
            setSelectedLocationId(pLoc);
          }
        }
      } else if (e.key === "=" || e.key === "+") {
        const cur = worldStateRef.current;
        const canvas = mapCanvasRef.current;
        const vp = viewportRef.current;
        if (cur && canvas && vp) {
          const rect = canvas.getBoundingClientRect();
          const nextZoom = Math.max(0.45, Math.min(2.2, vp.zoom * 1.24));
          const cx = rect.width * 0.5;
          const cy = rect.height * 0.5;
          const wx = (cx - vp.panX) / vp.zoom;
          const wy = (cy - vp.panY) / vp.zoom;
          targetViewportRef.current = { zoom: nextZoom, panX: cx - wx * nextZoom, panY: cy - wy * nextZoom };
        }
      } else if (e.key === "-") {
        const cur = worldStateRef.current;
        const canvas = mapCanvasRef.current;
        const vp = viewportRef.current;
        if (cur && canvas && vp) {
          const rect = canvas.getBoundingClientRect();
          const nextZoom = Math.max(0.45, Math.min(2.2, vp.zoom * 0.8));
          const cx = rect.width * 0.5;
          const cy = rect.height * 0.5;
          const wx = (cx - vp.panX) / vp.zoom;
          const wy = (cy - vp.panY) / vp.zoom;
          targetViewportRef.current = { zoom: nextZoom, panX: cx - wx * nextZoom, panY: cy - wy * nextZoom };
        }
      } else if (e.key === "0") {
        const cur = worldStateRef.current;
        const canvas = mapCanvasRef.current;
        if (cur && canvas) {
          const rect = canvas.getBoundingClientRect();
          targetViewportRef.current = computeFittedViewport(cur.mapWidth, cur.mapHeight, rect.width, rect.height);
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    screenMode,
    selectedLocationId,
    showGazette,
    showSaveLoad,
    showChangelog,
    showCredits,
    showMusicPlayer,
    showRosterModal,
    showWorldLedger,
    balanceCodexTab,
    showDiplomacyModal,
    manualCouncilOpen,
    marketModalTab,
    debateSummary,
    duelSummary,
    battleSummary,
    showEndgameModal,
    memoryGraphCharId,
    commitWorldState,
    handleQuickSave,
    handleQuickLoad,
    triggerInkScreenSwap,
  ]);

  const activeMissionTargetLocId = useMemo(() => {
    if (!worldState) return null;
    const m = getActiveCouncilMission(worldState, worldState.playerCharId);
    return m && m.status === "accepted" ? m.targetLocationId ?? null : null;
  }, [worldState]);

  const mapPostureData = useMemo<{
    locationPostureMap: Readonly<Record<string, LocationPosture>>;
    atWarLocationIds: ReadonlySet<string>;
  }>(() => {
    const postureMap: Record<string, LocationPosture> = {};
    const atWarIds = new Set<string>();
    if (!worldState) {
      return { locationPostureMap: postureMap, atWarLocationIds: atWarIds };
    }
    const player = worldState.characters[worldState.playerCharId];
    const playerOrgId = player?.orgId ?? null;
    const playerOrg = playerOrgId ? worldState.organizations[playerOrgId] : undefined;
    const alliesSet = new Set(playerOrg?.allies ?? []);
    const atWarSet = new Set(playerOrg?.atWarWith ?? []);

    for (const loc of Object.values(worldState.locations)) {
      const ownerOrgId = loc.ownerOrgId;
      const ownerOrg = ownerOrgId ? worldState.organizations[ownerOrgId] : undefined;
      const isSelf = Boolean(
        (playerOrgId && ownerOrgId === playerOrgId) || (player && loc.rulerCharId === player.id)
      );
      const isHostile =
        !isSelf &&
        Boolean(
          playerOrgId &&
            ownerOrgId &&
            (atWarSet.has(ownerOrgId) || ownerOrg?.atWarWith.includes(playerOrgId))
        );
      const isAlly =
        !isSelf &&
        !isHostile &&
        Boolean(
          playerOrgId &&
            ownerOrgId &&
            (alliesSet.has(ownerOrgId) || ownerOrg?.allies.includes(playerOrgId))
        );
      postureMap[loc.id] = isSelf
        ? "self"
        : isHostile
        ? "hostile"
        : isAlly
        ? "ally"
        : "neutral";
    }

    // Mark active battle sites, marching army targets, and warring front-line borders
    if (worldState.pendingBattle?.locationId) {
      atWarIds.add(worldState.pendingBattle.locationId);
    }
    if (worldState.pendingDefenseBattle?.locationId) {
      atWarIds.add(worldState.pendingDefenseBattle.locationId);
    }
    for (const sq of Object.values(worldState.squads)) {
      if (sq.kind === "army" && sq.destinationId) {
        atWarIds.add(sq.destinationId);
      }
    }
    for (const road of worldState.roads) {
      const locA = worldState.locations[road.from];
      const locB = worldState.locations[road.to];
      if (!locA?.ownerOrgId || !locB?.ownerOrgId || locA.ownerOrgId === locB.ownerOrgId) {
        continue;
      }
      const orgA = worldState.organizations[locA.ownerOrgId];
      const orgB = worldState.organizations[locB.ownerOrgId];
      if (
        orgA?.atWarWith.includes(locB.ownerOrgId) ||
        orgB?.atWarWith.includes(locA.ownerOrgId)
      ) {
        atWarIds.add(locA.id);
        atWarIds.add(locB.id);
      }
    }

    return { locationPostureMap: postureMap, atWarLocationIds: atWarIds };
  }, [worldState]);

  const mapPreviewRoute = useMemo<{
    path: { nodes: string[]; tone: "road" | "trail" | "ice" | "blocked" };
    badge: PreviewRouteBadge;
  } | null>(() => {
    if (!worldState) return null;
    const destId = hoveredLocationId ?? selectedLocationId;
    if (!destId) return null;
    const player = worldState.characters[worldState.playerCharId];
    if (!player || player.locationId === destId) return null;
    const passOrgs = getCharacterPassAccessOrgIds(worldState, player.id);
    const dailySpeed = Math.max(1, getPlayerDailyTravelSpeed(worldState, travelMode));
    const res = pathfind(
      worldState,
      player.locationId,
      destId,
      travelMode,
      worldState.season,
      player.orgId,
      passOrgs
    );
    if (res && res.path.length >= 2) {
      const days = Math.max(1, Math.ceil(res.totalDistance / dailySpeed));
      const tone: "road" | "trail" | "ice" = res.usedWinterIce
        ? "ice"
        : res.usedTrail
        ? "trail"
        : "road";
      const label =
        tone === "ice"
          ? t("map:canvas.routeEtaIce", { days })
          : tone === "trail"
          ? t("map:canvas.routeEtaTrail", { days })
          : t("map:canvas.routeEtaRoad", { days });
      return {
        path: { nodes: res.path, tone },
        badge: { label, tone },
      };
    }
    if (travelMode === "regular") {
      const mar = pathfind(
        worldState,
        player.locationId,
        destId,
        "martial",
        worldState.season,
        player.orgId,
        passOrgs
      );
      if (mar && mar.path.length >= 2) {
        return {
          path: { nodes: mar.path, tone: "blocked" },
          badge: { label: t("map:canvas.routeBlocked"), tone: "blocked" },
        };
      }
    }
    return null;
  }, [worldState, hoveredLocationId, selectedLocationId, travelMode, t]);

  const mapRenderRef = useRef({
    worldState,
    hoveredLocationId,
    selectedLocationId,
    activeMissionTargetLocId,
    mapPreviewPath: mapPreviewRoute?.path ?? null,
    previewRouteBadge: mapPreviewRoute?.badge ?? null,
    locationPostureMap: mapPostureData.locationPostureMap,
    atWarLocationIds: mapPostureData.atWarLocationIds,
    seasonPreview,
    hasBlockingMapModal,
    reducedMotion: getTactilePreferences().reducedMotion,
  });
  const [reducedMotionPref, setReducedMotionPref] = useState(
    () => getTactilePreferences().reducedMotion
  );
  useEffect(() => {
    return subscribeTactilePreferences((prefs) => {
      setReducedMotionPref(prefs.reducedMotion);
    });
  }, []);
  const mapRipplesRef = useRef<InkTouchRipple[]>([]);
  const mapVelocityTrackerRef = useRef<PointerVelocityTracker>(new PointerVelocityTracker());
  const mapInertiaRef = useRef<{ vx: number; vy: number; active: boolean }>({
    vx: 0,
    vy: 0,
    active: false,
  });
  mapRenderRef.current = {
    worldState,
    hoveredLocationId,
    selectedLocationId,
    activeMissionTargetLocId,
    mapPreviewPath: mapPreviewRoute?.path ?? null,
    previewRouteBadge: mapPreviewRoute?.badge ?? null,
    locationPostureMap: mapPostureData.locationPostureMap,
    atWarLocationIds: mapPostureData.atWarLocationIds,
    seasonPreview,
    hasBlockingMapModal,
    reducedMotion: reducedMotionPref,
  };

  const mapCanvasBoundsRef = useRef<{ width: number; height: number }>({
    width: 1280,
    height: 800,
  });

  // World Map 2D Canvas render loop (stable single RAF — never restarts on hover/state change)
  const mapLoopActive = Boolean(worldState) && screenMode === "map";
  useEffect(() => {
    if (!mapLoopActive) return;
    const canvasEl = mapCanvasRef.current;
    const syncBounds = () => {
      if (!canvasEl) return;
      const rect = canvasEl.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        mapCanvasBoundsRef.current = { width: rect.width, height: rect.height };
      }
    };
    syncBounds();
    let ro: ResizeObserver | null = null;
    if (canvasEl && typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver((entries) => {
        const cr = entries[0]?.contentRect;
        if (cr && cr.width > 0 && cr.height > 0) {
          mapCanvasBoundsRef.current = { width: cr.width, height: cr.height };
        } else {
          syncBounds();
        }
      });
      ro.observe(canvasEl);
    }

    let rafId = 0;
    let lastTs = performance.now();
    let drewAtLeastOnce = false;

    const frame = (ts: number) => {
      const snap = mapRenderRef.current;
      const ws = snap.worldState;
      const canvas = mapCanvasRef.current;
      if (typeof document !== "undefined" && document.hidden && drewAtLeastOnce) {
        lastTs = ts;
        rafId = requestAnimationFrame(frame);
        return;
      }
      if (canvas && ws && (!snap.hasBlockingMapModal || !drewAtLeastOnce)) {
        if (!ro) syncBounds();
        const bounds = mapCanvasBoundsRef.current;
        const w = Math.max(320, Math.floor(bounds.width));
        const h = Math.max(240, Math.floor(bounds.height));
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const targetW = Math.floor(w * dpr);
        const targetH = Math.floor(h * dpr);
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW;
          canvas.height = targetH;
        }
        if (!viewportRef.current) {
          viewportRef.current = computeFittedViewport(ws.mapWidth, ws.mapHeight, w, h);
        }
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          const dtSec = Math.min(0.1, (ts - lastTs) / 1000);
          lastTs = ts;
          if (targetViewportRef.current && viewportRef.current) {
            const tv = targetViewportRef.current;
            const cv = viewportRef.current;
            if (snap.reducedMotion) {
              viewportRef.current = clampMapViewport(tv, w, h, ws.mapWidth, ws.mapHeight);
              targetViewportRef.current = null;
            } else {
              const alpha = Math.min(1, Math.max(0.05, dtSec * 8.5));
              cv.zoom += (tv.zoom - cv.zoom) * alpha;
              cv.panX += (tv.panX - cv.panX) * alpha;
              cv.panY += (tv.panY - cv.panY) * alpha;
              if (
                Math.abs(tv.zoom - cv.zoom) < 0.002 &&
                Math.abs(tv.panX - cv.panX) < 0.8 &&
                Math.abs(tv.panY - cv.panY) < 0.8
              ) {
                viewportRef.current = clampMapViewport({ ...tv }, w, h, ws.mapWidth, ws.mapHeight);
                targetViewportRef.current = null;
              }
            }
          } else if (
            mapInertiaRef.current.active &&
            mapPointersRef.current.size === 0 &&
            viewportRef.current &&
            !snap.reducedMotion
          ) {
            const cv = viewportRef.current;
            const step = stepInertial2D(
              cv.panX,
              cv.panY,
              mapInertiaRef.current.vx,
              mapInertiaRef.current.vy,
              dtSec
            );
            const clamped = clampMapViewport(
              { zoom: cv.zoom, panX: step.x, panY: step.y },
              w,
              h,
              ws.mapWidth,
              ws.mapHeight
            );
            const nextVx = Math.abs(clamped.panX - step.x) > 0.5 ? 0 : step.vx;
            const nextVy = Math.abs(clamped.panY - step.y) > 0.5 ? 0 : step.vy;
            viewportRef.current = clamped;
            mapInertiaRef.current = {
              vx: nextVx,
              vy: nextVy,
              active: Math.hypot(nextVx, nextVy) >= 14,
            };
          }
          renderWorldMap(ctx, ws, w, h, {
            viewport: viewportRef.current,
            hoveredLocationId: snap.hoveredLocationId,
            selectedLocationId: snap.selectedLocationId,
            missionTargetLocationId: snap.activeMissionTargetLocId,
            previewPath: snap.mapPreviewPath,
            previewRouteBadge: snap.previewRouteBadge,
            locationPostureMap: snap.locationPostureMap,
            atWarLocationIds: snap.atWarLocationIds,
            seasonOverride: snap.seasonPreview ?? undefined,
            timeSec: ts / 1000,
            dtSec,
            particles: mapParticlesRef.current,
            ripples: mapRipplesRef.current,
            reducedMotion: snap.reducedMotion,
          });
          drewAtLeastOnce = true;
        }
      } else {
        lastTs = ts;
      }
      rafId = requestAnimationFrame(frame);
    };

    rafId = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
    };
  }, [mapLoopActive]);

  const handleMapPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const vp = viewportRef.current;
    if (!vp) return;
    targetViewportRef.current = null;
    mapInertiaRef.current = { vx: 0, vy: 0, active: false };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events without active pointerId
    }
    mapPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (mapPointersRef.current.size === 2) {
      const [p1, p2] = Array.from(mapPointersRef.current.values());
      const rect = e.currentTarget.getBoundingClientRect();
      const dist = Math.max(10, Math.hypot(p2!.x - p1!.x, p2!.y - p1!.y));
      mapPinchRef.current = {
        dist,
        midX: (p1!.x + p2!.x) * 0.5 - rect.left,
        midY: (p1!.y + p2!.y) * 0.5 - rect.top,
        startZoom: vp.zoom,
        startPanX: vp.panX,
        startPanY: vp.panY,
      };
      mapDragRef.current.dragging = false;
      mapDragRef.current.moved = true;
      mapVelocityTrackerRef.current.reset();
      setHoveredMapInfo(null);
      return;
    }

    mapVelocityTrackerRef.current.reset();
    mapVelocityTrackerRef.current.record(e.clientX, e.clientY, performance.now());
    mapDragRef.current = {
      dragging: true,
      startX: e.clientX,
      startY: e.clientY,
      startPanX: vp.panX,
      startPanY: vp.panY,
      moved: false,
    };
  };

  const clampMapViewport = useCallback(
    (vp: MapViewport, canvasW: number, canvasH: number, mapW: number, mapH: number): MapViewport => {
      const z = Math.max(0.45, Math.min(2.2, vp.zoom));
      const scaledW = mapW * z;
      const scaledH = mapH * z;
      const marginX = Math.max(120, canvasW * 0.3);
      const marginY = Math.max(100, canvasH * 0.3);
      const minPanX = canvasW - scaledW - marginX;
      const maxPanX = marginX;
      const minPanY = canvasH - scaledH - marginY;
      const maxPanY = marginY;
      return {
        zoom: z,
        panX: Math.max(Math.min(minPanX, maxPanX), Math.min(Math.max(minPanX, maxPanX), vp.panX)),
        panY: Math.max(Math.min(minPanY, maxPanY), Math.min(Math.max(minPanY, maxPanY), vp.panY)),
      };
    },
    []
  );

  const handleMapPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = mapCanvasRef.current;
    const vp = viewportRef.current;
    if (!canvas || !vp || !worldState) return;

    if (mapPointersRef.current.has(e.pointerId)) {
      mapPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }

    // Two-finger touch pinch-to-zoom & pan
    if (mapPointersRef.current.size >= 2 && mapPinchRef.current) {
      const [p1, p2] = Array.from(mapPointersRef.current.values());
      const rect = canvas.getBoundingClientRect();
      const dist = Math.max(10, Math.hypot(p2!.x - p1!.x, p2!.y - p1!.y));
      const curMidX = (p1!.x + p2!.x) * 0.5 - rect.left;
      const curMidY = (p1!.y + p2!.y) * 0.5 - rect.top;
      const pinch = mapPinchRef.current;
      const nextZoom = Math.max(0.45, Math.min(2.2, pinch.startZoom * (dist / pinch.dist)));
      const ratio = nextZoom / pinch.startZoom;
      viewportRef.current = clampMapViewport(
        {
          zoom: nextZoom,
          panX: curMidX - (pinch.midX - pinch.startPanX) * ratio,
          panY: curMidY - (pinch.midY - pinch.startPanY) * ratio,
        },
        rect.width,
        rect.height,
        worldState.mapWidth,
        worldState.mapHeight
      );
      mapDragRef.current.moved = true;
      return;
    }

    if (mapDragRef.current.dragging) {
      const dx = e.clientX - mapDragRef.current.startX;
      const dy = e.clientY - mapDragRef.current.startY;
      if (Math.hypot(dx, dy) > 5) {
        mapDragRef.current.moved = true;
        setHoveredMapInfo(null);
      }
      mapVelocityTrackerRef.current.record(e.clientX, e.clientY, performance.now());
      const rect = canvas.getBoundingClientRect();
      viewportRef.current = clampMapViewport(
        {
          ...vp,
          panX: mapDragRef.current.startPanX + dx,
          panY: mapDragRef.current.startPanY + dy,
        },
        rect.width,
        rect.height,
        worldState.mapWidth,
        worldState.mapHeight
      );
      return;
    }

    if (e.pointerType === "touch") return;

    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const hit = hitTestWorldMap(worldState, vp, sx, sy);
    const nextId = hit?.kind === "location" ? hit.locationId : null;
    // QA-035: bail out of React re-renders while the pointer stays on the same node / empty sea.
    setHoveredLocationId((prev) => (prev === nextId ? prev : nextId));
    setHoveredMapInfo((prev) => {
      if (!hit) return prev === null ? prev : null;
      if (
        prev &&
        isSameMapHit(prev.hit, hit) &&
        Math.abs(prev.x - sx) < 3 &&
        Math.abs(prev.y - sy) < 3
      ) {
        return prev;
      }
      return { hit, x: sx, y: sy };
    });
  };

  const handleMapPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const wasPinching = mapPinchRef.current !== null;
    mapPointersRef.current.delete(e.pointerId);
    if (mapPointersRef.current.size < 2) {
      mapPinchRef.current = null;
    }
    const wasMoved = mapDragRef.current.moved;
    const wasDragging = mapDragRef.current.dragging;
    mapDragRef.current.dragging = false;

    if (!wasPinching && wasDragging && wasMoved && !reducedMotionPref) {
      const vel = mapVelocityTrackerRef.current.computeVelocity(performance.now());
      if (Math.hypot(vel.vx, vel.vy) > 48) {
        mapInertiaRef.current = { vx: vel.vx, vy: vel.vy, active: true };
      }
    }

    if (
      wasPinching ||
      (e.pointerType !== "touch" && e.button !== 0) ||
      wasMoved ||
      !worldState ||
      !viewportRef.current ||
      !mapCanvasRef.current
    ) {
      return;
    }

    const rect = mapCanvasRef.current.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const isTouch = e.pointerType === "touch";
    const hit = hitTestWorldMap(worldState, viewportRef.current, sx, sy, isTouch);
    spawnInkTouchRipple(
      mapRipplesRef.current,
      sx,
      sy,
      hit ? "vermilion" : "gold",
      hit ? 34 : 26
    );
    if (hit?.kind === "location") {
      playCue("wood_clack");
      setSelectedSquadId(null);
      setSelectedLocationId(hit.locationId);
      setTravelNotice(null);
      // On narrow mobile screens, smoothly keep tapped city above the bottom inspector sheet
      if (isTouch && rect.width <= 768 && sy > rect.height * 0.5) {
        const vp = viewportRef.current;
        const desiredScreenY = rect.height * 0.36;
        targetViewportRef.current = clampMapViewport(
          {
            zoom: vp.zoom,
            panX: vp.panX,
            panY: desiredScreenY - hit.y * vp.zoom,
          },
          rect.width,
          rect.height,
          worldState.mapWidth,
          worldState.mapHeight
        );
      }
    } else if (hit?.kind === "squad") {
      playCue("wood_clack");
      setSelectedLocationId(null);
      setSelectedSquadId(hit.squadId);
    } else {
      setSelectedLocationId(null);
      setSelectedSquadId(null);
    }
  };

  const handleMapWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    const canvas = mapCanvasRef.current;
    const vp = viewportRef.current;
    if (!canvas || !vp || !worldState) return;
    targetViewportRef.current = null;
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const factor = e.deltaY < 0 ? 1.1 : 0.91;
    const nextZoom = Math.max(0.45, Math.min(2.2, vp.zoom * factor));
    const ratio = nextZoom / vp.zoom;
    viewportRef.current = clampMapViewport(
      {
        zoom: nextZoom,
        panX: mx - (mx - vp.panX) * ratio,
        panY: my - (my - vp.panY) * ratio,
      },
      rect.width,
      rect.height,
      worldState.mapWidth,
      worldState.mapHeight
    );
  };

  const handleTravelTo = useCallback(
    (destId: string, overrideMode?: MovementMode) => {
      const cur = worldStateRef.current;
      if (!cur) return;
      const modeToUse = overrideMode ?? travelMode;
      const next = cloneWorld(cur);
      const res = startPlayerTravel(next, destId, modeToUse);
      if (!res) {
        playCue("alert");
        const errMsg = isCharacterImprisoned(cur, cur.playerCharId)
          ? t("sim:time.imprisonActionLocked")
          : modeToUse === "regular"
          ? t("map:travel.blockedRegular")
          : t("map:travel.blockedAny");
        setTravelNotice(errMsg);
        pushGlobalToast(errMsg, "warning");
        return;
      }
      playCue("wood_clack");
      if (next.speed === "paused") {
        next.speed = "2x";
      }
      const destName = next.locations[destId]?.name ?? destId;
      commitWorldState(next);
      const depMsg = res.usedWinterIce
        ? t("map:travel.departedIce", { dest: destName })
        : res.usedTrail
        ? t("map:travel.departedTrail", { dest: destName })
        : t("map:travel.departedRoad", { dest: destName });
      setTravelNotice(depMsg);
      pushGlobalToast(depMsg, "success");
    },
    [travelMode, commitWorldState, pushGlobalToast, t]
  );

  const handleEnterLocation = useCallback(
    (locationId: string) => {
      playCue("seal_stamp");
      const cur = worldStateRef.current;
      if (cur) {
        commitWorldState(
          shallowPatchWorldState(cur, { speed: "paused", autoPauseReason: "entered_location" })
        );
      }
      setActiveCityId(locationId);
      triggerInkScreenSwap("city");
    },
    [commitWorldState, triggerInkScreenSwap]
  );

  const handleOpenCouncilModal = useCallback(() => {
    const cur = worldStateRef.current;
    if (cur && isCharacterImprisoned(cur, cur.playerCharId)) {
      playCue("alert");
      pushGlobalToast(t("sim:time.imprisonActionLocked"), "warning");
      return;
    }
    if (cur) {
      const next = cloneWorld(cur);
      const res = openCouncil(next, next.playerCharId, undefined, defaultNarrativeProvider);
      if (res.ok) {
        playCue("seal_stamp");
        commitWorldState(next);
      }
    }
    setManualCouncilOpen(true);
  }, [commitWorldState, pushGlobalToast, t]);

  const handleOpenDiplomacyModal = useCallback(() => {
    const cur = worldStateRef.current;
    if (cur && isCharacterImprisoned(cur, cur.playerCharId)) {
      playCue("alert");
      pushGlobalToast(t("sim:time.imprisonActionLocked"), "warning");
      return;
    }
    setShowDiplomacyModal(true);
  }, [pushGlobalToast, t]);

  const handleOpenMarketModal = useCallback(
    (tab: "trade" | "domestic" = "trade") => {
      const cur = worldStateRef.current;
      if (cur && isCharacterImprisoned(cur, cur.playerCharId)) {
        playCue("alert");
        pushGlobalToast(t("sim:time.imprisonActionLocked"), "warning");
        return;
      }
      setMarketModalTab(tab);
    },
    [pushGlobalToast, t]
  );

  const handleLaunchBattle = useCallback(
    (locationId: string, isSiege: boolean) => {
      const cur = worldStateRef.current;
      if (!cur) return;
      const next = cloneWorld(cur);
      const res = launchPlayerCampaign(
        next,
        locationId,
        isSiege,
        undefined,
        defaultNarrativeProvider
      );
      if (!res.ok) {
        playCue("alert");
        setTravelNotice(res.message);
        pushGlobalToast(res.message, "error");
        return;
      }
      playCue("war_drum");
      commitWorldState(next);
      setTravelNotice(res.message);
      pushGlobalToast(res.message, "success", "battle_opening");
    },
    [commitWorldState, pushGlobalToast]
  );

  const handleFocusLocation = useCallback((locationId: string, zoomLevel = 1.25) => {
    const cur = worldStateRef.current;
    const canvas = mapCanvasRef.current;
    if (!cur) return;
    const loc = cur.locations[locationId];
    if (!loc) return;
    setSelectedSquadId(null);
    setSelectedLocationId(locationId);
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const z = Math.max(0.55, Math.min(2.0, zoomLevel));
    targetViewportRef.current = {
      zoom: z,
      panX: rect.width * 0.5 - loc.x * z,
      panY: rect.height * 0.5 - loc.y * z,
    };
  }, []);

  const handleLocateOnMap = useCallback(
    (locationId: string, autoTravel = false) => {
      setShowGazette(false);
      setShowDiplomacyModal(false);
      setShowRosterModal(false);
      setBalanceCodexTab(null);
      setManualCouncilOpen(false);
      setMemoryGraphCharId(undefined);
      if (worldStateRef.current?.pendingCouncil) {
        const next = cloneWorld(worldStateRef.current);
        next.pendingCouncil = false;
        commitWorldState(next);
      }
      if (screenMode !== "map") {
        triggerInkScreenSwap("map");
      }
      window.setTimeout(() => {
        handleFocusLocation(locationId, 1.3);
        if (autoTravel) {
          const cur = worldStateRef.current;
          const p = cur?.characters[cur.playerCharId];
          if (cur && p && p.locationId !== locationId) {
            const passOrgs = getCharacterPassAccessOrgIds(cur, p.id);
            const canReg = Boolean(
              pathfind(cur, p.locationId, locationId, "regular", cur.season, p.orgId, passOrgs)
            );
            const modeToUse: MovementMode = canReg ? "regular" : "martial";
            if (!canReg) setTravelMode("martial");
            handleTravelTo(locationId, modeToUse);
          }
        }
      }, screenMode !== "map" ? 120 : 10);
    },
    [commitWorldState, handleFocusLocation, handleTravelTo, screenMode, triggerInkScreenSwap]
  );

  const handleZoomMap = useCallback((action: "in" | "out" | "reset") => {
    const cur = worldStateRef.current;
    const canvas = mapCanvasRef.current;
    const vp = viewportRef.current;
    if (!cur || !canvas || !vp) return;
    const rect = canvas.getBoundingClientRect();
    if (action === "reset") {
      targetViewportRef.current = computeFittedViewport(cur.mapWidth, cur.mapHeight, rect.width, rect.height);
      return;
    }
    const factor = action === "in" ? 1.24 : 0.8;
    const nextZoom = Math.max(0.45, Math.min(2.2, vp.zoom * factor));
    const cx = rect.width * 0.5;
    const cy = rect.height * 0.5;
    const worldX = (cx - vp.panX) / vp.zoom;
    const worldY = (cy - vp.panY) / vp.zoom;
    targetViewportRef.current = {
      zoom: nextZoom,
      panX: cx - worldX * nextZoom,
      panY: cy - worldY * nextZoom,
    };
  }, []);

  const handleQuickSpar = useCallback(() => {
    const cur = worldStateRef.current;
    if (!cur) return;
    const p = cur.characters[cur.playerCharId];
    if (!p) return;
    const opponent = selectQuickSparOpponent(cur);
    const next = cloneWorld(cur);
    const res = initiateVoluntaryDuel(
      next,
      {
        mode: "duel",
        locationId: p.locationId,
        enemyCharIds: opponent ? [opponent.id] : [],
        isSparring: true,
      },
      undefined,
      defaultNarrativeProvider
    );
    if (!res.ok) {
      playCue("alert");
      pushGlobalToast(res.message, "warning");
      return;
    }
    playCue("blade_clash");
    commitWorldState(next);
  }, [commitWorldState, pushGlobalToast]);

  const handleOpenEndgameScroll = useCallback(() => {
    const cur = worldStateRef.current;
    if (cur && !cur.endgameResult) {
      const next = cloneWorld(cur);
      const evalRes = evaluateCareerEndgame(next);
      if (evalRes.achieved && evalRes.bestTrack) {
        triggerCareerEndgame(next, evalRes.bestTrack, defaultNarrativeProvider, {
          actorId: evalRes.championCharId,
          endingKey: evalRes.endingKey ?? undefined,
          endingTitle: evalRes.endingTitle ?? undefined,
        });
        playCue("seal_stamp");
        commitWorldState(next);
      }
    }
    setShowEndgameModal(true);
  }, [commitWorldState]);

  // Allow city sub-panels (Blacksmith / CityHall) to open BalanceCodexModal on a specific tab
  // without altering CityScrollView props.
  useEffect(() => {
    const onOpenCodexEvent = (evt: Event) => {
      const detail = (evt as CustomEvent<{ tab?: BalanceCodexTab }>).detail;
      playCue("paper_unfurl");
      setBalanceCodexTab(detail?.tab ?? "economy");
    };
    window.addEventListener("ironreign:open-codex", onOpenCodexEvent);
    return () => window.removeEventListener("ironreign:open-codex", onOpenCodexEvent);
  }, []);

  const activeCityLocation =
    worldState && activeCityId ? worldState.locations[activeCityId] : undefined;

  return (
    <div
      className="ir-app-shell"
      data-ready={appReady ? "true" : "false"}
      data-screen={screenMode}
    >
      {screenMode === "title" || !worldState ? (
        <TitleWorkshop
          packs={packs}
          selectedPackId={selectedPackId}
          bundle={localizedBundle}
          customCharacters={customCharacters}
          loadingPack={loadingPack}
          packError={packError}
          onSelectPack={handleSelectPack}
          onRefreshPacks={async () => {
            await loadPackList();
            await loadPackContent(selectedPackId);
          }}
          onSaveCustomCharacters={handleSaveCustomCharacters}
          onOpenSaveLoad={() => setShowSaveLoad(true)}
          onQuickContinueLatest={(slotId) => void handleQuickContinueLatest(slotId)}
          onOpenChangelog={() => setShowChangelog(true)}
          onOpenCredits={() => setShowCredits(true)}
          onOpenJukebox={() => setShowMusicPlayer(true)}
          saveListVersion={saveListVersion}
          onStartCampaign={handleStartCampaign}
        />
      ) : screenMode === "city" && activeCityLocation ? (
        <CityScrollView
          state={worldState}
          location={activeCityLocation}
          simHooks={simHooks}
          seasonOverride={seasonPreview}
          keyboardLocked={hasBlockingMapModal}
          onMutateState={(updater) => {
            const cur = worldStateRef.current;
            if (!cur) return;
            const next = cloneWorld(cur);
            const msg = updater(next);
            const simNotice = consumeWorldNotices(next);
            if (next.pendingCouncil && !cur.pendingCouncil) {
              playCue("seal_stamp");
            }
            commitWorldState(next);
            if (msg ?? simNotice) setTravelNotice(msg ?? simNotice);
          }}
          onOpenCouncil={handleOpenCouncilModal}
          onOpenMarketModal={(tab = "trade") => handleOpenMarketModal(tab)}
          onOpenMemoryGraph={(charId) => setMemoryGraphCharId(charId ?? null)}
          onLaunchBattle={handleLaunchBattle}
          onOpenSaveLoad={() => setShowSaveLoad(true)}
          onOpenFullGazette={() => setShowGazette(true)}
          onExitCity={() => {
            triggerInkScreenSwap("map");
          }}
        />
      ) : (
        <main className="ir-map-stage">
          <canvas
            ref={mapCanvasRef}
            className="ir-map-canvas"
            style={{ cursor: hoveredMapInfo ? "pointer" : undefined }}
            onPointerDown={(e) => {
              if (e.button === 0 || e.pointerType === "touch") handleMapPointerDown(e);
            }}
            onPointerMove={handleMapPointerMove}
            onPointerUp={handleMapPointerUp}
            onPointerCancel={(e) => {
              mapPointersRef.current.delete(e.pointerId);
              if (mapPointersRef.current.size < 2) mapPinchRef.current = null;
              mapDragRef.current.dragging = false;
            }}
            onPointerLeave={() => {
              if (mapPointersRef.current.size === 0) {
                mapDragRef.current.dragging = false;
              }
              setHoveredLocationId((prev) => (prev === null ? prev : null));
              setHoveredMapInfo((prev) => (prev === null ? prev : null));
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              if (!worldState || !viewportRef.current || !mapCanvasRef.current) return;
              const rect = mapCanvasRef.current.getBoundingClientRect();
              const hit = hitTestWorldMap(
                worldState,
                viewportRef.current,
                e.clientX - rect.left,
                e.clientY - rect.top
              );
              if (hit?.kind === "location") {
                setSelectedLocationId(hit.locationId);
                const pLoc = worldState.characters[worldState.playerCharId]?.locationId;
                if (pLoc === hit.locationId) {
                  handleEnterLocation(hit.locationId);
                } else {
                  handleTravelTo(hit.locationId);
                }
              }
            }}
            onDoubleClick={(e) => {
              if (!worldState || !viewportRef.current || !mapCanvasRef.current) return;
              const rect = mapCanvasRef.current.getBoundingClientRect();
              const hit = hitTestWorldMap(
                worldState,
                viewportRef.current,
                e.clientX - rect.left,
                e.clientY - rect.top
              );
              if (hit?.kind !== "location") return;
              setSelectedLocationId(hit.locationId);
              const pLoc = worldState.characters[worldState.playerCharId]?.locationId;
              if (pLoc === hit.locationId) {
                handleEnterLocation(hit.locationId);
              } else {
                handleTravelTo(hit.locationId);
              }
            }}
            onWheel={handleMapWheel}
            data-testid="world-map-canvas"
          />

          <MapHUD
            state={worldState}
            selectedLocationId={selectedLocationId}
            selectedSquadId={selectedSquadId}
            hoveredMapInfo={hoveredMapInfo}
            travelMode={travelMode}
            seasonPreview={seasonPreview}
            travelNotice={travelNotice}
            onDismissTravelNotice={() => setTravelNotice(null)}
            onSetSpeed={(sp) => {
              const cur = worldStateRef.current;
              if (cur) {
                commitWorldState(
                  shallowPatchWorldState(cur, { speed: sp, autoPauseReason: null })
                );
              }
            }}
            onStepDay={() => {
              const cur = worldStateRef.current;
              if (!cur) return;
              const next = cloneWorld(cur);
              const { caravanMsg } = runTickDayWithM2Hooks(next, cur.pendingCouncil);
              commitWorldState(next);
              if (caravanMsg) setTravelNotice(caravanMsg);
            }}
            onSetTravelMode={setTravelMode}
            onSetSeasonPreview={setSeasonPreview}
            onTravelTo={handleTravelTo}
            onEnterLocation={handleEnterLocation}
            onLaunchBattle={handleLaunchBattle}
            onResolveInterception={(action) => {
              const cur = worldStateRef.current;
              if (!cur) return;
              const next = cloneWorld(cur);
              const res = resolveInterception(next, action, simHooks);
              playCue(
                res.outcome === "win" ||
                  res.outcome === "assisted" ||
                  res.outcome === "duel_started"
                  ? "blade_clash"
                  : "wood_clack"
              );
              commitWorldState(next);
              setTravelNotice(res.detail);
            }}
            onOpenGazette={() => setShowGazette(true)}
            onOpenCouncil={handleOpenCouncilModal}
            onOpenDiplomacy={handleOpenDiplomacyModal}
            onOpenMarket={() => handleOpenMarketModal("trade")}
            onOpenMemoryGraph={(charId) => setMemoryGraphCharId(charId ?? null)}
            onOpenEndgameScroll={handleOpenEndgameScroll}
            onOpenSaveLoad={() => setShowSaveLoad(true)}
            onQuickSave={() => void handleQuickSave()}
            showRosterModal={showRosterModal}
            onSetShowRosterModal={setShowRosterModal}
            showWorldLedger={showWorldLedger}
            onSetShowWorldLedger={setShowWorldLedger}
            onOpenCodex={(tab = "economy") => {
              setShowWorldLedger(false);
              setBalanceCodexTab(tab);
            }}
            onCloseLocationInspector={() => setSelectedLocationId(null)}
            onCloseSquadInspector={() => setSelectedSquadId(null)}
            onFocusLocation={handleFocusLocation}
            onZoomMap={handleZoomMap}
            onQuickSpar={handleQuickSpar}
            onOpenChangelog={() => setShowChangelog(true)}
            onOpenCredits={() => setShowCredits(true)}
            onReturnTitle={resetSessionToTitle}
          />

          {seasonBanner && (
            <div
              key={seasonBanner.id}
              className="ir-opening-curtain"
              style={{
                pointerEvents: "none",
                top: 86,
                bottom: "auto",
                padding: "10px 26px",
              }}
              aria-hidden="true"
              data-testid="season-change-banner"
            >
              <div style={{ fontSize: 18, fontWeight: 800, letterSpacing: "0.22em", color: "#f6dfaa" }}>
                {t(`map:settings.seasonBanner.${seasonBanner.season}`)}
              </div>
            </div>
          )}

          {inkTransitionActive && (
            <div
              aria-hidden="true"
              style={{
                position: "fixed",
                inset: 0,
                zIndex: 90,
                pointerEvents: "none",
                background: "radial-gradient(circle, rgba(22,17,13,0.18) 0%, rgba(16,12,9,0.72) 100%)",
                transition: "opacity 240ms ease",
              }}
            />
          )}

          {openingCurtain && (
            <div
              key={openingCurtain.id}
              className="ir-opening-curtain"
              aria-hidden="true"
              data-testid="opening-chronicle-curtain"
            >
              <div style={{ fontSize: 12, letterSpacing: "0.24em", color: "#f2cf84", marginBottom: 4 }}>
                {openingCurtain.era}
              </div>
              <div className="ir-opening-curtain-headline" style={{ fontSize: 24, fontWeight: 800, letterSpacing: "0.18em", color: "#fff8eb" }}>
                {openingCurtain.headline}
              </div>
              <div style={{ fontSize: 13, letterSpacing: "0.1em", color: "rgba(235, 222, 198, 0.88)", marginTop: 4 }}>
                {openingCurtain.subline}
              </div>
            </div>
          )}
        </main>
      )}

      {worldState && showDiplomacyModal && (
        <DiplomacyModal
          state={worldState}
          onMutateState={(updater) => {
            const cur = worldStateRef.current;
            if (!cur) return;
            const next = cloneWorld(cur);
            const msg = updater(next);
            const simNotice = consumeWorldNotices(next);
            if (next.pendingCouncil && !cur.pendingCouncil) {
              playCue("seal_stamp");
            }
            commitWorldState(next);
            if (msg ?? simNotice) setTravelNotice(msg ?? simNotice);
          }}
          onLocateOnMap={(locId) => handleLocateOnMap(locId, false)}
          onClose={() => setShowDiplomacyModal(false)}
        />
      )}

      {worldState && (worldState.pendingCouncil || manualCouncilOpen) && (
        <CouncilModal
          state={worldState}
          onMutateState={(updater) => {
            const cur = worldStateRef.current;
            if (!cur) return;
            const next = cloneWorld(cur);
            const msg = updater(next);
            const simNotice = consumeWorldNotices(next);
            if (next.pendingCouncil && !cur.pendingCouncil) {
              playCue("seal_stamp");
            }
            commitWorldState(next);
            if (msg ?? simNotice) setTravelNotice(msg ?? simNotice);
          }}
          onLocateOnMap={handleLocateOnMap}
          onClose={() => setManualCouncilOpen(false)}
        />
      )}

      {worldState && marketModalTab !== null && (
        <MarketModal
          state={worldState}
          simHooks={simHooks}
          initialTab={marketModalTab}
          initialLocationId={
            screenMode === "city" && activeCityLocation
              ? activeCityLocation.id
              : worldState.characters[worldState.playerCharId]?.locationId
          }
          onMutateState={(updater) => {
            const cur = worldStateRef.current;
            if (!cur) return;
            const next = cloneWorld(cur);
            const msg = updater(next);
            const simNotice = consumeWorldNotices(next);
            if (next.pendingCouncil && !cur.pendingCouncil) {
              playCue("seal_stamp");
            }
            commitWorldState(next);
            if (msg ?? simNotice) setTravelNotice(msg ?? simNotice);
          }}
          onOpenCodex={(tab = "curves") => {
            setMarketModalTab(null);
            setBalanceCodexTab(tab);
          }}
          onClose={() => setMarketModalTab(null)}
        />
      )}

      {worldState && balanceCodexTab !== null && (
        <Suspense fallback={null}>
          <BalanceCodexModal
            state={worldState}
            initialTab={balanceCodexTab}
            onClose={() => setBalanceCodexTab(null)}
          />
        </Suspense>
      )}

      {worldState && (worldState.pendingDebate || debateSummary) && (
        <RhetoricModal
          state={worldState}
          simHooks={simHooks}
          outcomeSummary={debateSummary}
          onMutateState={(updater) => {
            const cur = worldStateRef.current;
            if (!cur) return;
            const prevDebate = cur.pendingDebate;
            if (prevDebate) {
              lastDebateStakeRef.current = {
                stakeKind: prevDebate.stakeKind,
                targetCharId: prevDebate.targetCharId,
              };
            }
            const next = cloneWorld(cur);
            const { notice, outcome } = updater(next);
            let finalNotice: string | null = notice ?? null;
            if (prevDebate && !next.pendingDebate) {
              if (next.pendingBattle?.pendingParley) {
                const syncRes = syncBattleParleyCutIn(next, {
                  ...(outcome ?? {}),
                  won: Boolean(outcome?.won),
                });
                if (syncRes.ok && syncRes.message) {
                  finalNotice = syncRes.message;
                }
              } else if (prevDebate.stakeKind === "reconcile") {
                syncReconcileDebateOutcome(
                  next,
                  outcome
                    ? { won: outcome.won, targetCharId: outcome.targetCharId }
                    : { won: false, targetCharId: prevDebate.targetCharId }
                );
                lastDebateStakeRef.current = null;
              } else if (prevDebate.stakeKind === "court_debate") {
                const syncRes = syncCourtMemorialDebateOutcome(
                  next,
                  outcome ? { won: outcome.won } : { won: false }
                );
                if (syncRes.message) {
                  finalNotice = syncRes.message;
                }
                lastDebateStakeRef.current = null;
              }
            }
            const simNotice = consumeWorldNotices(next);
            commitWorldState(next);
            if (finalNotice ?? simNotice) setTravelNotice(finalNotice ?? simNotice);
            if (outcome !== undefined) setDebateSummary(outcome);
          }}
          onDismissSummary={() => {
            const cur = worldStateRef.current;
            const pendingStake = lastDebateStakeRef.current;
            lastDebateStakeRef.current = null;
            if (
              cur &&
              (cur.pendingBattle?.pendingParley ||
                pendingStake?.stakeKind === "reconcile" ||
                pendingStake?.stakeKind === "court_debate")
            ) {
              const next = cloneWorld(cur);
              let syncMsg: string | null = null;
              if (next.pendingBattle?.pendingParley) {
                const syncRes = syncBattleParleyCutIn(next, {
                  ...(debateSummary ?? {}),
                  won: Boolean(debateSummary?.won),
                });
                if (syncRes.ok && syncRes.message) syncMsg = syncRes.message;
              } else if (pendingStake?.stakeKind === "reconcile") {
                syncReconcileDebateOutcome(
                  next,
                  debateSummary
                    ? { won: debateSummary.won, targetCharId: debateSummary.targetCharId }
                    : { won: false, targetCharId: pendingStake.targetCharId }
                );
              } else if (pendingStake?.stakeKind === "court_debate") {
                const syncRes = syncCourtMemorialDebateOutcome(
                  next,
                  debateSummary ? { won: debateSummary.won } : { won: false }
                );
                if (syncRes.message) syncMsg = syncRes.message;
              }
              const simNotice = consumeWorldNotices(next);
              commitWorldState(next);
              if (syncMsg ?? simNotice) setTravelNotice(syncMsg ?? simNotice);
            }
            setDebateSummary(null);
          }}
        />
      )}

      {worldState && worldState.pendingDefenseBattle && !worldState.pendingBattle && (
        <div className="ir-modal-backdrop" style={{ zIndex: 1080 }} data-testid="defense-battle-modal">
          <div className="ir-scroll-panel" style={{ maxWidth: 460, width: "92%", padding: 18 }}>
            <h3 style={{ margin: "0 0 8px", color: "#8F221D", fontSize: 18 }}>
              {t("map:defenseAlert.title")}
            </h3>
            <p style={{ margin: "0 0 14px", fontSize: 13.5, lineHeight: 1.6, color: "#2B251F" }}>
              {t("map:defenseAlert.body", {
                attacker:
                  worldState.organizations[worldState.pendingDefenseBattle.attackerOrgId]?.name ??
                  worldState.pendingDefenseBattle.attackerOrgId,
                loc:
                  worldState.locations[worldState.pendingDefenseBattle.locationId]?.name ??
                  worldState.pendingDefenseBattle.locationId,
                troops: worldState.pendingDefenseBattle.troops.reduce(
                  (s, st) => s + st.count,
                  0
                ),
              })}
            </p>
            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", flexWrap: "wrap" }}>
              <button
                type="button"
                className="ir-plaque-btn"
                onClick={() => {
                  const cur = worldStateRef.current;
                  if (!cur) return;
                  const next = cloneWorld(cur);
                  const res = resolvePendingDefenseBattle(next, "delegate");
                  playCue("war_drum");
                  commitWorldState(next);
                  if (res.message) setTravelNotice(res.message);
                }}
                data-testid="defense-delegate-btn"
              >
                {t("map:defenseAlert.delegateBtn")}
              </button>
              <button
                type="button"
                className="ir-seal-btn"
                onClick={() => {
                  const cur = worldStateRef.current;
                  if (!cur) return;
                  const next = cloneWorld(cur);
                  const res = resolvePendingDefenseBattle(next, "defend");
                  playCue("war_drum");
                  commitWorldState(next);
                  if (res.message) setTravelNotice(res.message);
                }}
                data-testid="defense-command-btn"
              >
                {t("map:defenseAlert.defendBtn")}
              </button>
            </div>
          </div>
        </div>
      )}

      {worldState && (worldState.pendingBattle || battleSummary) && (
        <BattleView
          state={worldState}
          simHooks={simHooks}
          outcomeSummary={battleSummary}
          hasBlockingOverlay={Boolean(debateSummary || duelSummary)}
          onMutateState={(updater) => {
            const cur = worldStateRef.current;
            if (!cur) return;
            const next = cloneWorld(cur);
            const { notice, outcome } = updater(next);
            commitWorldState(next);
            if (notice) setTravelNotice(notice);
            if (outcome !== undefined) setBattleSummary(outcome);
            const pLoc = next.characters[next.playerCharId]?.locationId;
            if (pLoc) {
              setSelectedLocationId(pLoc);
              if (screenMode === "city" && pLoc !== activeCityId) {
                setActiveCityId(pLoc);
              }
            }
          }}
          onDismissSummary={() => setBattleSummary(null)}
          onDismissOpeningBattleToast={dismissOpeningBattleToasts}
        />
      )}

      {worldState && (worldState.pendingDuel || duelSummary) && (
        <DuelView
          state={worldState}
          simHooks={simHooks}
          outcomeSummary={duelSummary}
          onMutateState={(updater) => {
            const cur = worldStateRef.current;
            if (!cur) return;
            const hadDuel = Boolean(cur.pendingDuel);
            const next = cloneWorld(cur);
            const { notice, outcome } = updater(next);
            let syncMsg: string | null = null;
            let clearDuelSummary = false;
            if (hadDuel && !next.pendingDuel && getActiveBattle(next)) {
              const syncRes = syncBattleDuelCutIn(
                next,
                outcome ?? undefined,
                undefined,
                defaultNarrativeProvider
              );
              syncMsg = syncRes.message;
              clearDuelSummary = true;
            }
            commitWorldState(next);
            if (clearDuelSummary) {
              setTravelNotice(syncMsg);
              setDuelSummary(null);
            } else {
              if (notice) setTravelNotice(notice);
              if (outcome !== undefined) setDuelSummary(outcome);
            }
            const pLoc = next.characters[next.playerCharId]?.locationId;
            if (pLoc && screenMode === "city" && pLoc !== activeCityId) {
              setActiveCityId(pLoc);
              setSelectedLocationId(pLoc);
            }
          }}
          onDismissSummary={() => setDuelSummary(null)}
        />
      )}

      {worldState && showEndgameModal && worldState.endgameResult && (
        <EndgameScrollModal
          state={worldState}
          onClose={() => {
            const cur = worldStateRef.current;
            if (cur && cur.endgameResult && !cur.endgameAcknowledged) {
              const next = cloneWorld(cur);
              acknowledgeCareerEndgame(next);
              commitWorldState(next);
            }
            setShowEndgameModal(false);
          }}
          hasUnsavedProgress={hasUnsavedProgress}
          onReturnTitle={() => {
            resetSessionToTitle();
          }}
        />
      )}

      {worldState && worldState.pendingInheritance && (
        <InheritanceModal
          state={worldState}
          onMutateState={(updater) => {
            const cur = worldStateRef.current;
            if (!cur) return;
            const next = cloneWorld(cur);
            const { notice } = updater(next);
            commitWorldState(next);
            if (notice) setTravelNotice(notice);
            const succLoc = next.characters[next.playerCharId]?.locationId;
            if (succLoc) {
              setSelectedLocationId(succLoc);
              setActiveCityId(null);
              setScreenMode("map");
            }
          }}
        />
      )}

      {worldState && memoryGraphCharId !== undefined && (
        <MemoryGraphModal
          state={worldState}
          initialCharId={memoryGraphCharId ?? undefined}
          onMutateState={(updater) => {
            const cur = worldStateRef.current;
            if (!cur) return;
            const next = cloneWorld(cur);
            updater(next);
            const simNotice = consumeWorldNotices(next);
            if (next.pendingCouncil && !cur.pendingCouncil) {
              playCue("seal_stamp");
            }
            commitWorldState(next);
            if (simNotice) setTravelNotice(simNotice);
            if (next.pendingDuel || next.pendingDebate) {
              setMemoryGraphCharId(undefined);
            }
          }}
          onLocateOnMap={(locId) => handleLocateOnMap(locId, false)}
          onClose={() => setMemoryGraphCharId(undefined)}
        />
      )}

      {worldState && worldState.pendingEvent && (
        <EventDialogModal
          state={worldState}
          onSelectChoice={(choiceIdx) => {
            const cur = worldStateRef.current;
            if (!cur) return;
            const next = cloneWorld(cur);
            submitChoice(next, choiceIdx, simHooks, defaultNarrativeProvider);
            commitWorldState(next);
            const pLoc = next.characters[next.playerCharId]?.locationId;
            if (pLoc && screenMode === "city" && pLoc !== activeCityId) {
              setActiveCityId(pLoc);
              setSelectedLocationId(pLoc);
            }
          }}
        />
      )}

      {worldState && showGazette && (
        <GazetteModal
          state={worldState}
          onLocateOnMap={(locId) => handleLocateOnMap(locId, false)}
          onClose={() => setShowGazette(false)}
        />
      )}

      {showSaveLoad && (
        <SaveLoadModal
          state={screenMode === "title" ? null : worldState}
          hasUnsavedProgress={hasUnsavedProgress}
          onSaveCompleted={markProgressSaved}
          availablePacks={packs}
          autosaveSettings={autosaveSettings}
          onChangeAutosaveSettings={handleUpdateAutosaveSettings}
          onSaveMutated={() => setSaveListVersion((v) => v + 1)}
          onEnsurePackLoaded={ensurePackBundleLoaded}
          onLoadWorld={(restored, warningMsg) => {
            handleLoadWorld(restored);
            if (warningMsg) pushGlobalToast(warningMsg, "warning");
          }}
          onClose={() => setShowSaveLoad(false)}
        />
      )}

      {globalToasts.length > 0 && (
        <div
          className={`ir-toast-stack ${
            worldState?.pendingBattle || worldState?.pendingDuel ? "ir-toast-stack--combat" : ""
          }`}
          role="status"
          aria-live="polite"
          data-testid="global-toast-stack"
        >
          {globalToasts.map((toast) => (
            <div key={toast.id} className={`ir-toast-item ir-toast-item--${toast.tone}`}>
              <span style={{ flex: 1 }}>{toast.text}</span>
              <button
                type="button"
                className="ir-toast-close"
                aria-label={t("common:actions.close")}
                onClick={() =>
                  setGlobalToasts((prev) => prev.filter((item) => item.id !== toast.id))
                }
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}

      {saveToast && (
        <div
          key={saveToast.id}
          className={`ir-save-toast ir-save-toast--${saveToast.kind}`}
          role="status"
          aria-live="polite"
          data-testid="save-toast"
        >
          <span className="ir-save-toast-seal" aria-hidden="true">
            {saveToast.kind === "error" ? "!" : t("city:saveLoad.toastSeal")}
          </span>
          <span>{saveToast.text}</span>
        </div>
      )}

      {showChangelog && (
        <ChangelogModal onClose={() => setShowChangelog(false)} />
      )}

      {showCredits && (
        <CreditsModal onClose={() => setShowCredits(false)} />
      )}

      {showMusicPlayer && (
        <MusicPlayerModal onClose={() => setShowMusicPlayer(false)} />
      )}
    </div>
  );
};

export default App;
