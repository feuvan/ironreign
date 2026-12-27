import React, { useEffect, useMemo, useRef, useState } from "react";
import { pentatonicSynth, playCue } from "../../audio/pentatonicSynth";
import {
  getAppLanguage,
  LOCALE_AUTONYMS,
  setAppLanguage,
  SUPPORTED_LOCALES,
  useTranslation,
  type AppLocale,
} from "../../i18n";
import { getSceneArtUrl, resolveCityArtKey } from "../../ink/artAssets";
import type { MapHitResult } from "../../ink/worldMapCanvas";
import {
  getTactilePreferences,
  setHapticsEnabled,
  setReducedMotion,
  subscribeTactilePreferences,
} from "../../platform/tactile";
import { canLaunchCampaign } from "../../sim/battle";
import { canInitiateVoluntaryDuel, selectQuickSparOpponent } from "../../sim/duel";
import {
  checkCouncilMissionStatus,
  evaluateCareerEndgame,
  getActiveCouncilMission,
} from "../../sim/career";
import {
  getActiveCompanions,
  getCharacterBonusDelta,
  getEffectiveStats,
  getTravelSpeedMultiplier,
} from "../../sim/characterStats";
import { computeMonthlyEconomyLedger } from "../../sim/economyLedger";
import { isCharacterOrgSovereign } from "../../sim/honorifics";
import type { BalanceCodexTab } from "./BalanceCodexModal";
import {
  getCharacterPassAccessOrgIds,
  getPlayerDailyTravelSpeed,
  pathfind,
} from "../../sim/timeEngine";
import type { GameSpeed, Location, MovementMode, Season, WorldState } from "../../sim/types";
import { APP_VERSION } from "../../version";
import { DaYinTitleBadge } from "./DaYinTitleBadge";
import { InkSelect } from "./InkSelect";
import { PortraitCanvas } from "./PortraitCanvas";
import { SealStampButton } from "./SealStampButton";

export interface MapHUDProps {
  state: WorldState;
  selectedLocationId: string | null;
  selectedSquadId?: string | null;
  hoveredMapInfo?: { hit: MapHitResult; x: number; y: number } | null;
  travelMode: MovementMode;
  seasonPreview: Season | null;
  travelNotice: string | null;
  onDismissTravelNotice?: () => void;
  onSetSpeed: (speed: GameSpeed) => void;
  onStepDay: () => void;
  onSetTravelMode: (mode: MovementMode) => void;
  onSetSeasonPreview: (season: Season | null) => void;
  onTravelTo: (locationId: string, overrideMode?: MovementMode) => void;
  onEnterLocation: (locationId: string) => void;
  onLaunchBattle: (locationId: string, isSiege: boolean) => void;
  onResolveInterception: (action: "engage" | "avoid" | "assist") => void;
  onOpenGazette: () => void;
  onOpenCouncil: () => void;
  onOpenDiplomacy?: () => void;
  onOpenMarket: () => void;
  onOpenMemoryGraph: (charId?: string) => void;
  onOpenEndgameScroll: () => void;
  onOpenSaveLoad: () => void;
  onQuickSave?: () => void;
  showRosterModal: boolean;
  onSetShowRosterModal: (open: boolean) => void;
  showWorldLedger?: boolean;
  onSetShowWorldLedger?: (open: boolean) => void;
  onOpenCodex?: (tab?: BalanceCodexTab) => void;
  onCloseLocationInspector: () => void;
  onCloseSquadInspector?: () => void;
  onFocusLocation?: (locationId: string, zoomLevel?: number) => void;
  onZoomMap?: (action: "in" | "out" | "reset") => void;
  onQuickSpar?: () => void;
  onOpenChangelog?: () => void;
  onOpenCredits?: () => void;
  onReturnTitle: () => void;
}

export const MapHUD: React.FC<MapHUDProps> = ({
  state,
  selectedLocationId,
  selectedSquadId,
  hoveredMapInfo,
  travelMode,
  seasonPreview,
  travelNotice,
  onDismissTravelNotice,
  onSetSpeed,
  onStepDay,
  onSetTravelMode,
  onSetSeasonPreview,
  onTravelTo,
  onEnterLocation,
  onLaunchBattle,
  onResolveInterception,
  onOpenGazette,
  onOpenCouncil,
  onOpenDiplomacy,
  onOpenMarket,
  onOpenMemoryGraph,
  onOpenEndgameScroll,
  onOpenSaveLoad,
  onQuickSave,
  showRosterModal,
  onSetShowRosterModal,
  showWorldLedger: externalShowWorldLedger,
  onSetShowWorldLedger,
  onOpenCodex,
  onCloseLocationInspector,
  onCloseSquadInspector,
  onFocusLocation,
  onZoomMap,
  onQuickSpar,
  onOpenChangelog,
  onOpenCredits,
  onReturnTitle,
}) => {
  const { t } = useTranslation(["map", "common", "combat"]);
  const [muted, setMuted] = useState(() => pentatonicSynth.isMuted());
  const [rosterSearch, setRosterSearch] = useState("");
  const [rosterTab, setRosterTab] = useState<"roster" | "chronicle">("roster");
  const [rosterShowAll, setRosterShowAll] = useState(false);
  const [compassCollapsed, setCompassCollapsed] = useState(() =>
    typeof window !== "undefined" && window.innerWidth > 900 && state.totalDays <= 1 ? false : true
  );
  const prevTotalDaysRef = useRef(state.totalDays);
  useEffect(() => {
    if (prevTotalDaysRef.current <= 1 && state.totalDays > 1) {
      setCompassCollapsed(true);
    }
    prevTotalDaysRef.current = state.totalDays;
  }, [state.totalDays]);
  const [showHelpPopover, setShowHelpPopover] = useState(false);
  const [showSettingsDrawer, setShowSettingsDrawer] = useState(false);
  const [internalShowWorldLedger, setInternalShowWorldLedger] = useState(false);
  const showWorldLedger = externalShowWorldLedger ?? internalShowWorldLedger;
  const setShowWorldLedger = (next: boolean) => {
    if (onSetShowWorldLedger) {
      onSetShowWorldLedger(next);
    } else {
      setInternalShowWorldLedger(next);
    }
  };
  const [ledgerTab, setLedgerTab] = useState<"victory" | "factions">("victory");
  const [confirmReturnTitle, setConfirmReturnTitle] = useState(false);
  const [confirmOutnumberedAttack, setConfirmOutnumberedAttack] = useState(false);
  const [inspectorExpanded, setInspectorExpanded] = useState(false);
  const inspectorSwipeYRef = useRef<number | null>(null);
  const [tactilePrefs, setTactilePrefs] = useState(() => getTactilePreferences());

  useEffect(() => {
    return subscribeTactilePreferences(setTactilePrefs);
  }, []);

  useEffect(() => {
    setConfirmOutnumberedAttack(false);
    setInspectorExpanded(false);
  }, [selectedLocationId]);
  const [musicVol, setMusicVol] = useState(() => pentatonicSynth.getMusicVolume());
  const [ambienceVol, setAmbienceVol] = useState(() => pentatonicSynth.getAmbienceVolume());
  const [sfxVol, setSfxVol] = useState(() => pentatonicSynth.getSfxVolume());
  const [scoreDesc, setScoreDesc] = useState(() => pentatonicSynth.getActiveScoreDescriptor());

  useEffect(() => {
    setScoreDesc(pentatonicSynth.getActiveScoreDescriptor());
    return pentatonicSynth.subscribeScore((next) => setScoreDesc(next));
  }, []);
  const settingsDrawerRef = useRef<HTMLDivElement | null>(null);
  const settingsBtnRef = useRef<HTMLButtonElement | null>(null);
  const helpPopoverRef = useRef<HTMLElement | null>(null);
  const hudBarRef = useRef<HTMLElement | null>(null);
  const [hudBottomOffset, setHudBottomOffset] = useState<number | null>(null);

  useEffect(() => {
    const el = hudBarRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.height > 0) {
        const nextTop = Math.ceil(rect.bottom + 8);
        setHudBottomOffset((prev) => (prev === nextTop ? prev : nextTop));
      }
    };
    measure();
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(measure);
      ro.observe(el);
    }
    window.addEventListener("resize", measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  // Close settings drawer & help popover when clicking outside them
  useEffect(() => {
    if (!showSettingsDrawer && !showHelpPopover) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (
        showSettingsDrawer &&
        !settingsDrawerRef.current?.contains(target) &&
        !settingsBtnRef.current?.contains(target)
      ) {
        setShowSettingsDrawer(false);
        setConfirmReturnTitle(false);
      }
      if (showHelpPopover && !helpPopoverRef.current?.contains(target)) {
        setShowHelpPopover(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [showSettingsDrawer, showHelpPopover]);

  // Close HUD drawers/popovers on Escape BEFORE map inspector behind them, and toggle Help on '?'
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "Escape") {
        if (showHelpPopover) {
          e.stopImmediatePropagation();
          playCue("wood_clack");
          setShowHelpPopover(false);
          return;
        }
        if (showSettingsDrawer) {
          e.stopImmediatePropagation();
          playCue("wood_clack");
          setShowSettingsDrawer(false);
          setConfirmReturnTitle(false);
          return;
        }
      } else if (e.key === "?" || (e.shiftKey && e.key === "/")) {
        e.preventDefault();
        playCue("wood_clack");
        setShowSettingsDrawer(false);
        setShowHelpPopover((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [showHelpPopover, showSettingsDrawer]);

  const player = state.characters[state.playerCharId];
  const currentLoc = player ? state.locations[player.locationId] : undefined;
  const playerTrack = player ? state.tracks[player.track] : undefined;
  const playerSquad = state.squads[state.playerSquadId];
  const isTraveling =
    Boolean(playerSquad && playerSquad.path.length >= 2 && playerSquad.edgeIndex < playerSquad.path.length - 1);

  const effectiveSeason = seasonPreview ?? state.season;
  const selectedLoc: Location | undefined = selectedLocationId
    ? state.locations[selectedLocationId]
    : undefined;
  const selectedSquad = selectedSquadId ? state.squads[selectedSquadId] : undefined;
  const activeMission = useMemo(
    () => getActiveCouncilMission(state, state.playerCharId),
    [state]
  );
  const activeMissionStatus = useMemo(
    () => (activeMission ? checkCouncilMissionStatus(state, state.playerCharId) : null),
    [state, activeMission]
  );

  // Compute inline ETA, route type & resident count for Location Inspector (touch + desktop parity)
  const selectedLocRouteInfo = useMemo(() => {
    if (!selectedLoc || !player) return null;
    const residentsCount = Object.values(state.characters).filter(
      (c) => c.alive && c.locationId === selectedLoc.id
    ).length;
    if (player.locationId === selectedLoc.id) {
      return { residentsCount, etaText: t("map:tooltip.hereNow"), tone: "gold" as const, canUseTrailFallback: false };
    }
    const passOrgs = getCharacterPassAccessOrgIds(state, player.id);
    const dailySpeed = getPlayerDailyTravelSpeed(state, travelMode);
    const res = pathfind(state, player.locationId, selectedLoc.id, travelMode, state.season, player.orgId, passOrgs);
    if (res) {
      const days = Math.max(1, Math.ceil(res.totalDistance / dailySpeed));
      const via = res.usedWinterIce
        ? t("map:tooltip.viaIce")
        : res.usedTrail
        ? t("map:tooltip.viaTrail")
        : t("map:tooltip.viaRoad");
      return {
        residentsCount,
        etaText: t("map:tooltip.etaDays", { via, days }),
        tone: "emerald" as const,
        canUseTrailFallback: false,
      };
    }
    if (travelMode === "regular") {
      const marRes = pathfind(state, player.locationId, selectedLoc.id, "martial", state.season, player.orgId, passOrgs);
      if (marRes) {
        const martialSpeed = getPlayerDailyTravelSpeed(state, "martial");
        const days = Math.max(1, Math.ceil(marRes.totalDistance / martialSpeed));
        return {
          residentsCount,
          etaText: t("map:tooltip.etaBlockedUseTrail", { days }),
          tone: "crimson" as const,
          canUseTrailFallback: true,
        };
      }
    }
    return {
      residentsCount,
      etaText: t("map:tooltip.etaUnreachable"),
      tone: "crimson" as const,
      canUseTrailFallback: false,
    };
  }, [selectedLoc, player, state, travelMode, t]);

  const interception = state.pendingInterception;
  const interceptChar = interception ? state.characters[interception.targetCharId] : undefined;

  const endgameEval = useMemo(
    () => evaluateCareerEndgame(state, state.playerCharId, { syncVars: false }),
    [state]
  );

  const economyLedger = useMemo(
    () => computeMonthlyEconomyLedger(state, state.playerCharId),
    [state]
  );
  const hudNetText =
    economyLedger.netMonthly >= 0
      ? `+${economyLedger.netMonthly}`
      : `${economyLedger.netMonthly}`;

  // Compute live floating hover tooltip content (location ETA via real pathfind or squad info)
  const hoverTooltipData = useMemo(() => {
    if (!hoveredMapInfo?.hit || !player) return null;
    const hit = hoveredMapInfo.hit;
    if (hit.kind === "location") {
      const loc = state.locations[hit.locationId];
      if (!loc) return null;
      const residentsCount = Object.values(state.characters).filter(
        (c) => c.alive && c.locationId === loc.id
      ).length;
      const ownerName = loc.ownerOrgId
        ? state.organizations[loc.ownerOrgId]?.name ?? loc.ownerOrgId
        : t("map:tooltip.unownedLand");
      const regionName = state.regions[loc.regionId]?.name ?? loc.regionId;
      const isHere = player.locationId === loc.id;

      let etaText = t("map:tooltip.etaHere");
      let etaTone: "gold" | "emerald" | "crimson" = "gold";
      if (!isHere) {
        const passOrgs = getCharacterPassAccessOrgIds(state, player.id);
        const dailySpeed = getPlayerDailyTravelSpeed(state, travelMode);
        const res = pathfind(
          state,
          player.locationId,
          loc.id,
          travelMode,
          state.season,
          player.orgId,
          passOrgs
        );
        if (res) {
          const days = Math.max(1, Math.ceil(res.totalDistance / Math.max(1, dailySpeed)));
          const via = res.usedWinterIce
            ? t("map:tooltip.viaIce")
            : res.usedTrail
            ? t("map:tooltip.viaTrail")
            : t("map:tooltip.viaRoad");
          etaText = t("map:tooltip.etaDays", { via, days });
          etaTone = "emerald";
        } else if (travelMode === "regular") {
          const martialRes = pathfind(
            state,
            player.locationId,
            loc.id,
            "martial",
            state.season,
            player.orgId,
            passOrgs
          );
          if (martialRes) {
            const martialSpeed = getPlayerDailyTravelSpeed(state, "martial");
            const days = Math.max(1, Math.ceil(martialRes.totalDistance / martialSpeed));
            etaText = t("map:tooltip.etaBlockedUseTrail", { days });
            etaTone = "crimson";
          } else {
            etaText = t("map:tooltip.etaBlockedPass");
            etaTone = "crimson";
          }
        } else {
          etaText = t("map:tooltip.etaUnreachable");
          etaTone = "crimson";
        }
      }
      return {
        kind: "location" as const,
        title: loc.name,
        subtitle: `${regionName} · ${ownerName}`,
        meta: t("map:tooltip.locMeta", {
          garrison: loc.totalGarrison,
          residents: residentsCount,
          prosperity: loc.prosperity,
        }),
        etaText,
        etaTone,
        x: hoveredMapInfo.x,
        y: hoveredMapInfo.y,
      };
    }

    if (hit.kind === "squad") {
      const sq = state.squads[hit.squadId];
      if (!sq) return null;
      const leader = state.characters[sq.ownerCharId];
      const orgName = sq.orgId ? state.organizations[sq.orgId]?.name : t("map:tooltip.freelancer");
      const destName = state.locations[sq.destinationId]?.name ?? sq.destinationId;
      const kindLabel =
        sq.kind === "caravan"
          ? t("map:tooltip.squadKind.caravan")
          : sq.kind === "army"
          ? t("map:tooltip.squadKind.army")
          : sq.kind === "assassin"
          ? t("map:tooltip.squadKind.assassin")
          : t("map:tooltip.squadKind.martial");
      return {
        kind: "squad" as const,
        title: sq.name ?? leader?.name ?? sq.id,
        subtitle: `${kindLabel} · ${orgName ?? t("map:tooltip.freelancerShort")}`,
        meta: t("map:tooltip.squadLeader", {
          name: leader?.name ?? t("map:tooltip.unnamedShort"),
        }),
        etaText: t("map:tooltip.squadHeading", { dest: destName }),
        etaTone: "gold" as const,
        x: hoveredMapInfo.x,
        y: hoveredMapInfo.y,
      };
    }
    return null;
  }, [hoveredMapInfo, state, player, playerSquad, travelMode, t]);

  const rosterList = useMemo(() => {
    const q = rosterSearch.trim().toLowerCase();
    return Object.values(state.characters)
      .filter((c) => c.alive)
      .filter((c) => {
        if (!q) return true;
        return `${c.name} ${c.courtesyName ?? ""} ${c.title ?? ""}`.toLowerCase().includes(q);
      })
      .sort((a, b) => Number(b.isCore) - Number(a.isCore) || b.fame - a.fame);
  }, [state.characters, rosterSearch]);

  const toggleMute = () => {
    const next = !muted;
    pentatonicSynth.setMuted(next);
    setMuted(next);
    if (!next) playCue("wood_clack");
  };

  return (
    <>
      {/* Top Floating Obsidian-Glass HUD Bar */}
      <header ref={hudBarRef} className="ir-hud-bar ir-map-hud-bar" data-testid="map-hud-bar">
        <div className="ir-hud-group ir-hud-group--identity">
          {player && <PortraitCanvas character={player} width={44} height={52} />}
          <div style={{ display: "flex", flexDirection: "column", gap: 3, minWidth: 0 }}>
            <div style={{ fontWeight: 700, fontSize: 15, color: "#fbf3e3", display: "flex", alignItems: "center", gap: 6, flexWrap: "nowrap", minWidth: 0 }}>
              <span style={{ whiteSpace: "nowrap" }}>{player?.name ?? t("common:character.unnamed")}</span>
              {player && (
                <DaYinTitleBadge
                  state={state}
                  charId={player.id}
                  mode="compact"
                  variant="glass"
                  testId="hud-dayin-title-badge"
                />
              )}
            </div>
            <div style={{ fontSize: 12, color: "rgba(235, 222, 198, 0.8)" }}>
              {t("map:hud.locationLabel")}
              <strong style={{ color: "#f2cf84" }}>{currentLoc?.name ?? t("map:hud.inTransit")}</strong> ·{" "}
              <button
                type="button"
                onClick={() => {
                  playCue("paper_unfurl");
                  onOpenCodex?.("economy");
                }}
                title={t("map:codex.openHint", { net: hudNetText })}
                aria-label={t("map:codex.openBtn")}
                data-testid="hud-open-codex-btn"
                style={{
                  background: "rgba(214, 178, 104, 0.14)",
                  border: "1px solid rgba(214, 178, 104, 0.45)",
                  borderRadius: 4,
                  padding: "0 5px",
                  margin: "0 1px",
                  color: "#f2cf84",
                  font: "inherit",
                  fontWeight: 700,
                  cursor: "pointer",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 3,
                  lineHeight: 1.3,
                  verticalAlign: "baseline",
                }}
              >
                <span>
                  {t("map:hud.wealthLabel")}
                  {player?.wealth ?? 0}
                </span>
                <span
                  style={{
                    fontSize: 10.5,
                    color: economyLedger.netMonthly >= 0 ? "#8ad8aa" : "#ff9a88",
                  }}
                >
                  ({hudNetText})
                </span>
              </button>{" "}
              · {t("map:hud.healthLabel")}
              {player?.health ?? 0}/{player?.maxHealth ?? 100}
            </div>
          </div>
        </div>

        {/* Date, Season, Speed Controls */}
        <div className="ir-hud-group ir-hud-group--time">
          <div
            className="ir-hud-date-pill"
            style={{
              padding: "4px 11px",
              border: "1px solid rgba(216, 186, 124, 0.48)",
              borderRadius: 4,
              background: "rgba(32, 26, 20, 0.9)",
              color: "#fbf3e3",
              fontWeight: 700,
              fontSize: 13,
              letterSpacing: "0.04em",
            }}
            data-testid="hud-date"
          >
            {t("common:date.ymd", { year: state.year, month: state.month, day: state.day })}
          </div>

          <span
            className={`ir-season-badge ir-season-${effectiveSeason}`}
            data-testid="hud-season-badge"
          >
            {t(`common:season.hud.${effectiveSeason}`)}
          </span>

          <div className="ir-hud-speed-strip" style={{ display: "flex", gap: 4 }}>
            {(
              [
                ["paused", t("map:hud.speedPaused")],
                ["1x", "1x"],
                ["2x", "2x"],
                ["4x", "4x"],
              ] as const
            ).map(([sp, label]) => (
              <button
                key={sp}
                type="button"
                className={`ir-ink-btn ${state.speed === sp ? "active" : ""}`}
                onClick={() => {
                  playCue("wood_clack");
                  onSetSpeed(sp);
                }}
                data-testid={`speed-btn-${sp}`}
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              className="ir-ink-btn"
              onClick={() => {
                playCue("wood_clack");
                onStepDay();
              }}
              data-testid="step-day-btn"
              title={t("map:hud.stepDayTitle")}
            >
              {t("map:hud.stepDayBtn")}
            </button>
          </div>
        </div>

        <button
          ref={settingsBtnRef}
          type="button"
          className={`ir-ink-btn ir-hud-settings-btn ${showSettingsDrawer ? "active" : ""}`}
          onClick={() => {
            playCue("paper_unfurl");
            setConfirmReturnTitle(false);
            setShowSettingsDrawer((v) => !v);
          }}
          data-testid="settings-drawer-btn"
        >
          {t("map:settings.settingsBtn")}
        </button>
      </header>

      {/* Unified System & Atmosphere Drawer (Obsidian glass matches light ivory/gold typography) */}
      {showSettingsDrawer && (
        <div
          ref={settingsDrawerRef}
          className="ir-glass-panel ir-settings-drawer"
          style={{
            position: "fixed",
            top: hudBottomOffset ?? 66,
            right: 14,
            zIndex: 48,
            width: "min(300px, calc(100vw - 28px))",
            padding: "12px 14px",
            display: "flex",
            flexDirection: "column",
            gap: 10,
            background: "rgba(16, 13, 10, 0.985)",
            boxShadow: "0 14px 36px rgba(0, 0, 0, 0.65)",
          }}
          data-testid="settings-drawer"
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: "1px solid rgba(214,178,104,0.28)", paddingBottom: 6 }}>
            <strong style={{ fontSize: 13.5, color: "#f6dfaa" }}>
              {t("map:settings.settingsTitle")}
            </strong>
            <button
              type="button"
              className="ir-ink-btn"
              style={{ padding: "2px 7px", fontSize: 11 }}
              onClick={() => setShowSettingsDrawer(false)}
            >
              {t("common:actions.close")}
            </button>
          </div>

          {/* Audio Mixing & Mute */}
          <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <span style={{ color: "#e6d8c0" }}>{t("map:settings.musicVolLabel")}</span>
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(musicVol * 100)}
                onChange={(e) => {
                  const v = Number(e.target.value) / 100;
                  setMusicVol(v);
                  pentatonicSynth.setMusicVolume(v);
                }}
                style={{ width: 130, accentColor: "#d6b268" }}
                data-testid="settings-music-slider"
              />
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <span style={{ color: "#e6d8c0" }}>{t("map:settings.ambienceVolLabel")}</span>
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(ambienceVol * 100)}
                onChange={(e) => {
                  const v = Number(e.target.value) / 100;
                  setAmbienceVol(v);
                  pentatonicSynth.setAmbienceVolume(v);
                }}
                style={{ width: 130, accentColor: "#7ba38f" }}
                data-testid="settings-ambience-slider"
              />
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <span style={{ color: "#e6d8c0" }}>{t("map:settings.sfxVolLabel")}</span>
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(sfxVol * 100)}
                onChange={(e) => {
                  const v = Number(e.target.value) / 100;
                  setSfxVol(v);
                  pentatonicSynth.setSfxVolume(v);
                }}
                style={{ width: 130, accentColor: "#c2352c" }}
                data-testid="settings-sfx-slider"
              />
            </div>
            <button
              type="button"
              className="ir-ink-btn"
              onClick={toggleMute}
              data-testid="audio-mute-btn"
            >
              {muted ? t("common:audio.muted") : t("common:audio.music")}
            </button>
            <div
              style={{
                marginTop: 2,
                padding: "5px 8px",
                borderRadius: 4,
                background: "rgba(18, 14, 10, 0.55)",
                border: "1px solid rgba(214, 178, 104, 0.28)",
                display: "flex",
                flexDirection: "column",
                gap: 2,
              }}
              data-testid="settings-active-score"
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                <span style={{ color: "#cbbba0", fontSize: 11 }}>
                  {t("map:settings.activeScoreLabel")}
                </span>
                <span style={{ color: "#f6dfaa", fontWeight: 700, fontSize: 11.5 }}>
                  {t(`map:settings.score.${scoreDesc.pieceKey}`)} · {t(`map:settings.score.mode_${scoreDesc.mode}`)}
                </span>
              </div>
              <div style={{ color: "rgba(230, 216, 192, 0.75)", fontSize: 10.5, textAlign: "right" }}>
                {t(`map:settings.score.${scoreDesc.ensembleKey}`)} ·{" "}
                {scoreDesc.playbackSource === "mastered"
                  ? t("map:settings.score.sourceMastered")
                  : t("map:settings.score.sourceProcedural")}
              </div>
            </div>
          </div>

          {/* Tactile Haptics & Ink Motion Preferences */}
          <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12, paddingTop: 4, borderTop: "1px solid rgba(214,178,104,0.18)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <span style={{ color: "#e6d8c0" }}>{t("map:settings.hapticsLabel")}</span>
              <button
                type="button"
                className={`ir-ink-btn ${tactilePrefs.hapticsEnabled ? "active" : ""}`}
                style={{ minWidth: 78 }}
                onClick={() => {
                  const next = !tactilePrefs.hapticsEnabled;
                  setHapticsEnabled(next);
                  playCue("bamboo_tick");
                }}
                aria-pressed={tactilePrefs.hapticsEnabled}
                data-testid="settings-haptics-toggle"
              >
                {tactilePrefs.hapticsEnabled
                  ? t("map:settings.hapticsOn")
                  : t("map:settings.hapticsOff")}
              </button>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <span style={{ color: "#e6d8c0" }}>{t("map:settings.reducedMotionLabel")}</span>
              <button
                type="button"
                className={`ir-ink-btn ${tactilePrefs.reducedMotion ? "active" : ""}`}
                style={{ minWidth: 78 }}
                onClick={() => {
                  const next = !tactilePrefs.reducedMotion;
                  setReducedMotion(next);
                  playCue("bamboo_tick");
                }}
                aria-pressed={tactilePrefs.reducedMotion}
                data-testid="settings-motion-toggle"
              >
                {tactilePrefs.reducedMotion
                  ? t("map:settings.reducedMotionOn")
                  : t("map:settings.reducedMotionOff")}
              </button>
            </div>
          </div>

          {/* Season Preview (View Mode) */}
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, fontSize: 12 }}>
            <span style={{ color: "#e6d8c0" }}>{t("map:settings.seasonPreviewLabel")}</span>
            <InkSelect
              variant="obsidian"
              compact
              direction="down"
              align="right"
              ariaLabel={t("map:hud.seasonPreviewAria")}
              title={t("map:hud.seasonPreviewTitle")}
              value={seasonPreview ?? ""}
              options={[
                { value: "", label: t("map:hud.seasonAuto") },
                { value: "spring", label: t("map:hud.seasonSpring") },
                { value: "summer", label: t("map:hud.seasonSummer") },
                { value: "autumn", label: t("map:hud.seasonAutumn") },
                { value: "winter", label: t("map:hud.seasonWinter") },
              ]}
              onChange={(v) => {
                const nextSeason = v ? (v as Season) : null;
                playCue(
                  nextSeason === "spring"
                    ? "season_spring"
                    : nextSeason === "summer"
                    ? "season_summer"
                    : nextSeason === "autumn"
                    ? "season_autumn"
                    : nextSeason === "winter"
                    ? "season_winter"
                    : "bamboo_tick"
                );
                onSetSeasonPreview(nextSeason);
              }}
              testId="season-preview-select"
            />
          </div>

          {/* Language Switcher */}
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, fontSize: 12 }}>
            <span style={{ color: "#e6d8c0" }}>{t("map:settings.languageLabel")}</span>
            <InkSelect
              variant="obsidian"
              compact
              direction="down"
              align="right"
              ariaLabel={t("common:lang.switchAria")}
              value={getAppLanguage()}
              options={SUPPORTED_LOCALES.map((loc) => ({
                value: loc,
                label: LOCALE_AUTONYMS[loc],
              }))}
              onChange={(loc) => setAppLanguage(loc as AppLocale)}
              testId="locale-selector"
            />
          </div>

          {/* Utility Links */}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, paddingTop: 6, borderTop: "1px solid rgba(214,178,104,0.22)" }}>
            {onOpenCodex && (
              <button
                type="button"
                className="ir-ink-btn"
                style={{ width: "100%", justifyContent: "space-between" }}
                onClick={() => {
                  playCue("paper_unfurl");
                  setShowSettingsDrawer(false);
                  onOpenCodex("economy");
                }}
                data-testid="settings-open-codex-btn"
              >
                <span>{t("map:codex.openBtn")}</span>
                <span style={{ fontSize: 10.5, opacity: 0.78 }}>{t("map:codex.hotkeyHint")}</span>
              </button>
            )}
            <button
              type="button"
              className="ir-ink-btn"
              style={{ flex: 1 }}
              onClick={() => {
                playCue("wood_clack");
                setShowSettingsDrawer(false);
                setShowHelpPopover(true);
              }}
              data-testid="shortcut-help-btn"
            >
              {t("map:hud.helpBtn")}
            </button>
            <button
              type="button"
              className="ir-ink-btn"
              style={{ flex: 1 }}
              onClick={() => {
                playCue("wood_clack");
                setShowSettingsDrawer(false);
                onOpenChangelog?.();
              }}
            >
              v{APP_VERSION}
            </button>
            <button
              type="button"
              className="ir-ink-btn"
              style={{ flex: 1 }}
              onClick={() => {
                playCue("wood_clack");
                setShowSettingsDrawer(false);
                onOpenCredits?.();
              }}
            >
              {t("map:help.viewCredits")}
            </button>
          </div>

          {!confirmReturnTitle ? (
            <button
              type="button"
              className="ir-ink-btn"
              onClick={() => {
                playCue("wood_clack");
                setConfirmReturnTitle(true);
              }}
              data-testid="return-title-btn"
            >
              {t("common:actions.titleHome")}
            </button>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6, paddingTop: 4 }}>
              <span style={{ fontSize: 11.5, color: "#ff9a88", fontWeight: 700 }}>
                {t("map:settings.confirmReturnTitle")}
              </span>
              <div style={{ display: "flex", gap: 6 }}>
                <button
                  type="button"
                  className="ir-plaque-btn"
                  style={{ flex: 1, background: "#8F221D", borderColor: "#f2cf84", color: "#fbf3e3" }}
                  onClick={() => {
                    playCue("wood_clack");
                    setConfirmReturnTitle(false);
                    setShowSettingsDrawer(false);
                    onReturnTitle();
                  }}
                  data-testid="confirm-return-title-btn"
                >
                  {t("common:actions.titleHome")}
                </button>
                <button
                  type="button"
                  className="ir-ink-btn"
                  onClick={() => {
                    playCue("wood_clack");
                    setConfirmReturnTitle(false);
                  }}
                >
                  {t("common:actions.cancel")}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Floating Bottom-Center Obsidian Command Dock */}
      <nav className="ir-hud-dock" aria-label={t("map:dock.ariaLabel")}>
        <div style={{ display: "flex", gap: 4 }}>
          <button
            type="button"
            className={`ir-ink-btn ${travelMode === "regular" ? "active" : ""}`}
            onClick={() => {
              playCue("wood_clack");
              onSetTravelMode("regular");
            }}
            data-testid="mode-regular-btn"
            title={t("map:dock.regularTitle")}
          >
            {t("map:dock.regular")}
          </button>
          <button
            type="button"
            className={`ir-ink-btn ${travelMode === "martial" ? "active" : ""}`}
            onClick={() => {
              playCue("wood_clack");
              onSetTravelMode("martial");
            }}
            data-testid="mode-martial-btn"
            title={t("map:dock.martialTitle")}
          >
            {t("map:dock.martial")}
          </button>
        </div>

        {currentLoc && (
          <SealStampButton
            label={currentLoc.type === "sect" ? t("map:dock.enterSect") : t("map:dock.enterCity")}
            onClick={() => onEnterLocation(currentLoc.id)}
            testId="enter-current-location-btn"
          />
        )}

        <button
          type="button"
          className="ir-plaque-btn"
          onClick={() => {
            playCue("wood_clack");
            onOpenCouncil();
          }}
          data-testid="open-council-btn"
          title={t("map:dock.councilTitle")}
        >
          {t("map:dock.council")}
          <span className="ir-dock-kbd" aria-hidden="true">C</span>
        </button>

        {onOpenDiplomacy && (
          <button
            type="button"
            className="ir-plaque-btn"
            onClick={() => {
              playCue("paper_unfurl");
              onOpenDiplomacy();
            }}
            data-testid="open-diplomacy-btn"
            title={t("map:dock.diplomacyTitle")}
          >
            {t("map:dock.diplomacy")}
            <span className="ir-dock-kbd" aria-hidden="true">D</span>
          </button>
        )}

        <button
          type="button"
          className="ir-plaque-btn"
          onClick={() => {
            playCue("wood_clack");
            onOpenMarket();
          }}
          data-testid="open-market-btn"
          title={t("map:dock.marketTitle")}
        >
          {t("map:dock.market")}
          <span className="ir-dock-kbd" aria-hidden="true">T</span>
        </button>

        <button
          type="button"
          className="ir-plaque-btn"
          onClick={() => {
            playCue("wood_clack");
            onOpenGazette();
          }}
          data-testid="open-gazette-btn"
          title={t("map:dock.gazetteTitle")}
        >
          {t("map:dock.gazette")}
          <span className="ir-dock-kbd" aria-hidden="true">G</span>
        </button>

        <button
          type="button"
          className="ir-plaque-btn"
          onClick={() => {
            playCue("wood_clack");
            onSetShowRosterModal(true);
          }}
          data-testid="open-roster-btn"
          title={t("map:dock.rosterTitle")}
        >
          {t("map:dock.roster")}
          <span className="ir-dock-kbd" aria-hidden="true">R</span>
        </button>

        <button
          type="button"
          className="ir-plaque-btn"
          onClick={() => {
            playCue("wood_clack");
            onOpenMemoryGraph();
          }}
          data-testid="open-memory-graph-btn"
          title={t("map:dock.memoryTitle")}
        >
          {t("map:dock.memory")}
          <span className="ir-dock-kbd" aria-hidden="true">M</span>
        </button>

        <button
          type="button"
          className="ir-plaque-btn"
          onClick={() => {
            playCue("paper_unfurl");
            setShowWorldLedger(true);
          }}
          data-testid="open-world-ledger-btn"
          title={t("map:dock.ledgerTitle")}
        >
          {t("map:dock.ledger")}
        </button>

        {(state.endgameResult || endgameEval.achieved) && (
          <SealStampButton
            label={state.endgameResult ? t("map:dock.biography") : t("map:dock.endgame")}
            onClick={onOpenEndgameScroll}
            testId="open-endgame-btn"
          />
        )}

        {onQuickSave && (
          <button
            type="button"
            className="ir-plaque-btn"
            onClick={() => {
              onQuickSave();
            }}
            data-testid="quick-save-btn"
            title={t("map:dock.quickSaveTitle")}
          >
            {t("map:dock.quickSave")}
          </button>
        )}

        <button
          type="button"
          className="ir-plaque-btn"
          onClick={() => {
            playCue("wood_clack");
            onOpenSaveLoad();
          }}
          data-testid="open-saveload-btn"
          title={t("map:dock.saveLoadTitle")}
        >
          {t("map:dock.saveLoad")}
        </button>
      </nav>

      {/* Active Travel / Guidance Floating Pill */}
      {(isTraveling || travelNotice) && (
        <div className="ir-travel-pill" data-testid="travel-status-strip">
          <span>
            {isTraveling && playerSquad
              ? t("map:travel.statusMarching", {
                  dest:
                    state.locations[playerSquad.destinationId]?.name ?? playerSquad.destinationId,
                  mode:
                    playerSquad.mode === "martial"
                      ? t("map:travel.modeTrail")
                      : t("map:travel.modeRoad"),
                })
              : travelNotice}
          </span>
          {travelNotice && isTraveling && (
            <span style={{ color: "#f2cf84" }}>{travelNotice}</span>
          )}
          {travelNotice && onDismissTravelNotice && (
            <button
              type="button"
              className="ir-toast-close"
              aria-label={t("common:actions.close")}
              onClick={onDismissTravelNotice}
            >
              ×
            </button>
          )}
        </div>
      )}

      {/* Interception Alert Overlay */}
      {interception && (
        <div
          className="ir-woodblock-panel ir-interception-banner"
          data-testid="interception-banner"
        >
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 700, fontSize: 15, color: "#B8312A" }}>
              {t("map:interception.bannerTitle", {
                kind: t(`map:interception.titles.${interception.kind}`, {
                  defaultValue: interception.kind,
                }),
              })}
            </div>
            <div style={{ fontSize: 13, marginTop: 3 }}>
              {t("map:interception.encounter", {
                name: interceptChar?.name ?? interception.targetCharId,
              })}
              {interception.stealthSuccess !== undefined &&
                (interception.stealthSuccess
                  ? t("map:interception.stealthSuccess")
                  : t("map:interception.stealthFailed"))}
            </div>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            {interception.kind === "reinforce_ally" && (
              <SealStampButton
                label={t("map:interception.assistBtn")}
                onClick={() => onResolveInterception("assist")}
                testId="interception-assist-btn"
              />
            )}
            <SealStampButton
              label={
                interception.kind === "raid_caravan"
                  ? t("map:interception.raidBtn")
                  : t("map:interception.engageBtn")
              }
              onClick={() => onResolveInterception("engage")}
              testId="interception-engage-btn"
            />
            <button
              type="button"
              className="ir-ink-btn"
              onClick={() => {
                playCue("wood_clack");
                onResolveInterception("avoid");
              }}
              data-testid="interception-avoid-btn"
            >
              {t("map:interception.avoidBtn")}
            </button>
          </div>
        </div>
      )}

      {/* Persistent Compact Active Mission Chip (1-click jump to target or turn in at council) */}
      {activeMission && activeMission.status === "accepted" && !interception && (() => {
        const isSovereign = isCharacterOrgSovereign(state, state.playerCharId);
        return (
        <div
          className="ir-mission-chip"
          style={
            activeMissionStatus?.ready
              ? { borderColor: "rgba(138, 216, 170, 0.72)", background: "rgba(18, 28, 22, 0.92)" }
              : undefined
          }
          data-testid="hud-active-mission-chip"
        >
          <button
            type="button"
            onClick={() => {
              playCue("wood_clack");
              onOpenCouncil();
            }}
            style={{
              background: "transparent",
              border: "none",
              padding: 0,
              cursor: "pointer",
              fontFamily: "inherit",
              fontSize: "inherit",
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
            }}
          >
            <span style={{ color: "#f2cf84", fontWeight: 800 }}>
              {isSovereign
                ? t("map:missionChip.sovereignPrefix")
                : t("map:missionChip.prefix")}
            </span>
            <span style={{ color: "#fbf3e3", fontWeight: 600 }}>{activeMission.title}</span>
          </button>
          {activeMissionStatus && (
            <span
              style={{
                color: activeMissionStatus.ready ? "#8ad8aa" : "#e8bc6c",
                fontWeight: 700,
              }}
            >
              {activeMissionStatus.ready
                ? isSovereign
                  ? t("map:missionChip.sovereignReady")
                  : t("map:missionChip.ready")
                : t("map:missionChip.daysLeft", { days: activeMissionStatus.daysRemaining })}
            </span>
          )}
          {activeMissionStatus?.ready && (
            <button
              type="button"
              className="ir-plaque-btn"
              style={{
                padding: "2px 8px",
                fontSize: 11,
                borderColor: "#8ad8aa",
                background: "linear-gradient(180deg, #2d6b47 0%, #1d4a31 100%)",
                color: "#f4fff8",
              }}
              onClick={() => {
                playCue("seal_stamp");
                onOpenCouncil();
              }}
              data-testid="hud-mission-report-btn"
            >
              {isSovereign
                ? t("map:missionChip.sovereignReportBtn")
                : t("map:missionChip.reportBtn")}
            </button>
          )}
          {!activeMissionStatus?.ready && activeMission.targetLocationId && onFocusLocation && (
            <button
              type="button"
              className="ir-ink-btn"
              style={{ padding: "1px 7px", fontSize: 11 }}
              onClick={() => {
                playCue("wood_clack");
                onFocusLocation(activeMission.targetLocationId!, 1.3);
              }}
              data-testid="hud-mission-focus-btn"
            >
              ⌖ {state.locations[activeMission.targetLocationId]?.name ?? ""}
            </button>
          )}
        </div>
        );
      })()}

      {/* Selected Location Inspector Card (painted panorama header + dark lacquer; 2-stage peek/expand sheet on mobile) */}
      {selectedLoc && (
        <aside
          className={`ir-glass-panel ir-map-inspector ${
            inspectorExpanded ? "ir-map-inspector--expanded" : "ir-map-inspector--peek"
          }`}
          data-expanded={inspectorExpanded ? "true" : "false"}
          data-testid="location-inspector"
        >
          <div
            className="ir-inspector-sheet-grabber"
            onClick={() => {
              playCue("bamboo_tick");
              setInspectorExpanded((v) => !v);
            }}
            aria-hidden="true"
          >
            <span className="ir-inspector-sheet-pill" />
          </div>
          <div
            className="ir-inspector-header-art"
            onPointerDown={(e) => {
              inspectorSwipeYRef.current = e.clientY;
            }}
            onPointerUp={(e) => {
              if (inspectorSwipeYRef.current === null) return;
              const dy = e.clientY - inspectorSwipeYRef.current;
              inspectorSwipeYRef.current = null;
              if (dy > 38) {
                playCue("bamboo_tick");
                if (inspectorExpanded) {
                  setInspectorExpanded(false);
                } else {
                  onCloseLocationInspector();
                }
              } else if (dy < -32 && !inspectorExpanded) {
                playCue("bamboo_tick");
                setInspectorExpanded(true);
              }
            }}
            style={{
              height: 108,
              backgroundImage: `linear-gradient(180deg, rgba(16,13,11,0.18) 0%, rgba(16,13,11,0.92) 100%), url("${getSceneArtUrl(
                resolveCityArtKey(selectedLoc.type)
              )}")`,
              backgroundSize: "cover",
              backgroundPosition: "center",
              padding: "10px 14px",
              display: "flex",
              flexDirection: "column",
              justifyContent: "space-between",
              borderBottom: "1px solid rgba(216, 186, 124, 0.35)",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 6 }}>
              <span className="ir-badge">
                {state.regions[selectedLoc.regionId]?.name ?? selectedLoc.regionId}
              </span>
              <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                <button
                  type="button"
                  className="ir-ink-btn ir-inspector-expand-btn"
                  style={{ padding: "2px 7px", fontSize: 11 }}
                  onClick={() => {
                    playCue("bamboo_tick");
                    setInspectorExpanded((v) => !v);
                  }}
                  data-testid="inspector-toggle-expand-btn"
                >
                  {inspectorExpanded
                    ? t("map:inspector.collapseDetails")
                    : t("map:inspector.expandDetails")}
                </button>
                <button
                  type="button"
                  className="ir-ink-btn"
                  style={{ padding: "2px 8px", fontSize: 12 }}
                  onClick={onCloseLocationInspector}
                  data-testid="inspector-close-btn"
                >
                  ×
                </button>
              </div>
            </div>
            <div className="ir-inspector-title-row">
              <strong style={{ fontSize: 18, color: "#fbf3e3", letterSpacing: "0.06em" }}>
                {selectedLoc.name}
              </strong>
              <div style={{ fontSize: 12, color: "#f2cf84", marginTop: 1 }}>
                {(() => {
                  if (!selectedLoc.ownerOrgId) return t("map:inspector.unownedCity");
                  const ownerOrg = state.organizations[selectedLoc.ownerOrgId];
                  const orgLabel = ownerOrg?.name ?? selectedLoc.ownerOrgId;
                  if (orgLabel !== selectedLoc.name) return orgLabel;
                  const ruler = selectedLoc.rulerCharId
                    ? state.characters[selectedLoc.rulerCharId]
                    : ownerOrg?.leaderId
                    ? state.characters[ownerOrg.leaderId]
                    : undefined;
                  const trackLabel = ownerOrg ? t(`common:tracks.${ownerOrg.track}`) : "";
                  return [trackLabel, ruler?.name].filter(Boolean).join(" · ") || orgLabel;
                })()}
              </div>
            </div>
          </div>

          <div className="ir-inspector-body" style={{ padding: "10px 14px 14px" }}>
            <div className="ir-inspector-lore" style={{ fontSize: 12, color: "rgba(235, 222, 198, 0.84)", lineHeight: 1.55 }}>
              {selectedLoc.description}
            </div>
            <div
              className="ir-inspector-metrics"
              style={{
                fontSize: 12,
                marginTop: 8,
                padding: "6px 8px",
                borderRadius: 4,
                background: "rgba(255, 240, 210, 0.06)",
                border: "1px solid rgba(216, 186, 124, 0.2)",
                display: "grid",
                gridTemplateColumns: "1fr 1fr",
                gap: "4px 10px",
              }}
            >
              <span>
                {t("map:inspector.population")}
                <strong style={{ color: "#f2cf84" }}>{selectedLoc.population.toLocaleString()}</strong>
              </span>
              <span>
                {t("map:inspector.garrison")}
                <strong style={{ color: "#f2cf84" }}>{selectedLoc.totalGarrison}</strong>
              </span>
              <span>
                {t("map:inspector.prosperity")}
                <strong style={{ color: "#9fd6b0" }}>{selectedLoc.prosperity}</strong>
              </span>
              <span>
                {t("map:inspector.order")}
                <strong style={{ color: "#9fd6b0" }}>{selectedLoc.order}</strong>
              </span>
              {selectedLocRouteInfo && (
                <>
                  <span>
                    {t("map:inspector.residentsLabel")}
                    <strong style={{ color: "#f2cf84" }}>{selectedLocRouteInfo.residentsCount}</strong>
                  </span>
                  <span
                    style={{
                      color:
                        selectedLocRouteInfo.tone === "emerald"
                          ? "#8ad8aa"
                          : selectedLocRouteInfo.tone === "crimson"
                          ? "#ff9a88"
                          : "#f2cf84",
                      fontWeight: 700,
                    }}
                  >
                    {selectedLocRouteInfo.etaText}
                  </span>
                </>
              )}
            </div>
            <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
              {player?.locationId === selectedLoc.id ? (
                <SealStampButton
                  label={
                    selectedLoc.type === "sect"
                      ? t("map:inspector.enterSect")
                      : t("map:inspector.enterCity")
                  }
                  onClick={() => onEnterLocation(selectedLoc.id)}
                  testId="inspector-enter-btn"
                />
              ) : (
                <>
                  <SealStampButton
                    label={t("map:inspector.travelBtn")}
                    onClick={() => onTravelTo(selectedLoc.id)}
                    testId="inspector-travel-btn"
                  />
                  {selectedLocRouteInfo?.canUseTrailFallback && (
                    <button
                      type="button"
                      className="ir-plaque-btn"
                      style={{ borderColor: "#e8bc6c", color: "#f6dfaa" }}
                      onClick={() => {
                        onSetTravelMode("martial");
                        onTravelTo(selectedLoc.id, "martial");
                      }}
                      data-testid="inspector-travel-trail-btn"
                    >
                      {t("map:inspector.switchTrailDepartBtn")}
                    </button>
                  )}
                </>
              )}
              {!(player?.orgId && selectedLoc.ownerOrgId === player.orgId) &&
                selectedLoc.rulerCharId !== player?.id && (() => {
                  const campaignCheck = canLaunchCampaign(state, state.playerCharId, selectedLoc.id);
                  const isOutnumbered =
                    campaignCheck.ok &&
                    selectedLoc.totalGarrison > 0 &&
                    campaignCheck.committedTroops / selectedLoc.totalGarrison < 0.4;
                  const isSiege =
                    selectedLoc.type === "city" ||
                    selectedLoc.type === "pass" ||
                    selectedLoc.type === "stronghold";
                  return (
                    <div
                      className={`ir-inspector-attack-block ${
                        !campaignCheck.ok ? "ir-inspector-attack-block--disabled" : ""
                      }`}
                      style={{ display: "flex", flexDirection: "column", gap: 4 }}
                    >
                      {!confirmOutnumberedAttack ? (
                        <button
                          type="button"
                          className="ir-plaque-btn"
                          disabled={!campaignCheck.ok}
                          title={campaignCheck.ok ? undefined : campaignCheck.reason}
                          style={{
                            borderColor: campaignCheck.ok ? "#d95b48" : "rgba(180,165,140,0.3)",
                            opacity: campaignCheck.ok ? 1 : 0.6,
                          }}
                          onClick={() => {
                            if (isOutnumbered) {
                              playCue("alert");
                              setConfirmOutnumberedAttack(true);
                              return;
                            }
                            onLaunchBattle(selectedLoc.id, isSiege);
                          }}
                          data-testid="inspector-attack-btn"
                        >
                          {isSiege
                            ? t("map:inspector.siegeBtn")
                            : t("map:inspector.fieldBattleBtn")}
                        </button>
                      ) : (
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                          <button
                            type="button"
                            className="ir-plaque-btn"
                            style={{
                              background: "linear-gradient(180deg, #b8312a 0%, #861c17 100%)",
                              borderColor: "#f6cf82",
                              color: "#fff8eb",
                            }}
                            onClick={() => {
                              setConfirmOutnumberedAttack(false);
                              onLaunchBattle(selectedLoc.id, isSiege);
                            }}
                            data-testid="inspector-attack-confirm-btn"
                          >
                            {t("map:inspector.outnumberedConfirm", {
                              ours: campaignCheck.committedTroops,
                              theirs: selectedLoc.totalGarrison,
                            })}
                          </button>
                          <button
                            type="button"
                            className="ir-ink-btn"
                            onClick={() => {
                              playCue("wood_clack");
                              setConfirmOutnumberedAttack(false);
                            }}
                          >
                            {t("map:inspector.outnumberedCancel")}
                          </button>
                        </div>
                      )}
                      {campaignCheck.ok ? (
                        <span style={{ fontSize: 10.5, color: isOutnumbered ? "#ff9a88" : "#e5cb94" }}>
                          {t("map:inspector.campaignStagingHint", {
                            staging: campaignCheck.stagingLocationName ?? "",
                            troops: campaignCheck.committedTroops,
                          })}
                          {campaignCheck.isWinter ? ` · ${t("map:inspector.winterUpkeepWarn")}` : ""}
                        </span>
                      ) : (
                        <span style={{ fontSize: 10.5, color: "#c99a8e" }}>
                          {campaignCheck.reason}
                        </span>
                      )}
                    </div>
                  );
                })()}
            </div>
          </div>
        </aside>
      )}

      {/* Selected Squad Inspector Card (touch + desktop parity for marching armies/caravans) */}
      {!selectedLoc && selectedSquad && (() => {
        const sqLeader = state.characters[selectedSquad.ownerCharId];
        const sqOrg = selectedSquad.orgId ? state.organizations[selectedSquad.orgId] : undefined;
        const destLoc = state.locations[selectedSquad.destinationId];
        const totalTroops = (selectedSquad.troops ?? []).reduce((s, st) => s + st.count, 0);
        const totalGoods = selectedSquad.cargo
          ? Object.values(selectedSquad.cargo.goods).reduce((s, v) => s + v, 0)
          : 0;
        const progressPct =
          selectedSquad.path.length > 1
            ? Math.min(
                100,
                Math.round(
                  ((selectedSquad.edgeIndex + selectedSquad.edgeProgress) /
                    (selectedSquad.path.length - 1)) *
                    100
                )
              )
            : 0;
        return (
          <aside className="ir-glass-panel ir-map-inspector" data-testid="squad-inspector">
            <div style={{ padding: "12px 14px", display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  {sqLeader && <PortraitCanvas character={sqLeader} width={44} height={52} />}
                  <div>
                    <strong style={{ fontSize: 15, color: "#fbf3e3" }}>
                      {selectedSquad.name ?? sqLeader?.name ?? selectedSquad.id}
                    </strong>
                    <div style={{ fontSize: 12, color: "#f2cf84", marginTop: 2 }}>
                      {t(`map:tooltip.squadKind.${selectedSquad.kind}`)} ·{" "}
                      {sqOrg?.name ?? t("map:tooltip.freelancer")}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  className="ir-ink-btn"
                  style={{ padding: "2px 8px", fontSize: 12 }}
                  onClick={() => onCloseSquadInspector?.()}
                >
                  ×
                </button>
              </div>
              <div style={{ fontSize: 12, color: "rgba(235, 222, 198, 0.88)", display: "flex", flexDirection: "column", gap: 4 }}>
                <div>
                  {t("map:tooltip.squadHeading", { dest: destLoc?.name ?? selectedSquad.destinationId })} ({progressPct}%)
                </div>
                {totalTroops > 0 && (
                  <div>{t("map:inspector.squadTroops", { count: totalTroops })}</div>
                )}
                {totalGoods > 0 && (
                  <div>{t("map:inspector.squadCargo", { count: totalGoods })}</div>
                )}
              </div>
              {destLoc && onFocusLocation && (
                <div>
                  <button
                    type="button"
                    className="ir-ink-btn"
                    style={{ fontSize: 11.5 }}
                    onClick={() => {
                      playCue("wood_clack");
                      onCloseSquadInspector?.();
                      onFocusLocation(destLoc.id, 1.25);
                    }}
                  >
                    ⌖ {destLoc.name}
                  </button>
                </div>
              )}
            </div>
          </aside>
        );
      })()}

      {/* Floating Goal Compass & Live World Headline (mutually exclusive with settings/help overlay) */}
      {!interception && !showSettingsDrawer && !showHelpPopover && (
        compassCollapsed ? (
          <button
            type="button"
            className="ir-glass-panel ir-plaque-btn ir-compass-toggle"
            style={hudBottomOffset ? { top: hudBottomOffset } : undefined}
            onClick={() => {
              playCue("wood_clack");
              setCompassCollapsed(false);
            }}
            data-testid="expand-compass-btn"
          >
            {t("map:compass.expandBtn")}
          </button>
        ) : (
          <aside
            className="ir-glass-panel ir-compass-card"
            style={hudBottomOffset ? { top: hudBottomOffset } : undefined}
            data-testid="goal-compass-card"
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span style={{ color: "#e65242", fontWeight: 800 }}>◆</span>
                <strong style={{ fontSize: 13.5, color: "#f2cf84", letterSpacing: "0.08em" }}>
                  {t("map:compass.header", {
                    track: playerTrack?.name ?? t("map:compass.defaultTrack"),
                  })}
                </strong>
              </div>
              <button
                type="button"
                className="ir-ink-btn"
                style={{ padding: "1px 6px", fontSize: 11 }}
                onClick={() => setCompassCollapsed(true)}
                title={t("map:compass.collapseTitle")}
              >
                {t("common:actions.collapse")}
              </button>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
              {currentLoc && (
                <button
                  type="button"
                  className="ir-compass-step"
                  onClick={() => onEnterLocation(currentLoc.id)}
                >
                  <span>
                    {currentLoc.type === "sect"
                      ? t("map:compass.visitSect", { name: currentLoc.name })
                      : t("map:compass.visitCity", { name: currentLoc.name })}
                  </span>
                  <span style={{ color: "#f2cf84", fontWeight: 700 }}>{t("map:compass.goAction")}</span>
                </button>
              )}

              {onQuickSpar &&
                (() => {
                  const sparOpponent = selectQuickSparOpponent(state);
                  const sparCheck = sparOpponent
                    ? canInitiateVoluntaryDuel(state, sparOpponent.id)
                    : { ok: false, reason: t("combat:duelSim.invalidDuelTarget") };
                  return (
                    <button
                      type="button"
                      className="ir-compass-step"
                      disabled={!sparCheck.ok}
                      title={sparCheck.reason}
                      onClick={onQuickSpar}
                      data-testid="compass-quick-spar-btn"
                    >
                      <span>{t("map:compass.quickSpar")}</span>
                      <span
                        style={{
                          color: sparCheck.ok ? "#ff9a88" : "rgba(235, 222, 198, 0.45)",
                          fontWeight: 700,
                        }}
                      >
                        {t("map:compass.fightAction")}
                      </span>
                    </button>
                  );
                })()}

              {(() => {
                const rivalLoc = Object.values(state.locations)
                  .filter(
                    (l) =>
                      l.id !== player?.locationId &&
                      l.ownerOrgId !== player?.orgId &&
                      l.rulerCharId !== player?.id
                  )
                  .sort((a, b) => {
                    const px = currentLoc?.x ?? 800;
                    const py = currentLoc?.y ?? 500;
                    return Math.hypot(a.x - px, a.y - py) - Math.hypot(b.x - px, b.y - py);
                  })[0];
                if (!rivalLoc || !onFocusLocation) return null;
                return (
                  <button
                    type="button"
                    className="ir-compass-step"
                    onClick={() => {
                      playCue("wood_clack");
                      onFocusLocation(rivalLoc.id, 1.25);
                    }}
                  >
                    <span>{t("map:compass.scoutRival", { name: rivalLoc.name })}</span>
                    <span style={{ color: "#9ed6b4", fontWeight: 700 }}>{t("map:compass.focusAction")}</span>
                  </button>
                );
              })()}

              {state.speed === "paused" && (
                <button
                  type="button"
                  className="ir-compass-step"
                  onClick={() => {
                    playCue("wood_clack");
                    onSetSpeed("1x");
                  }}
                >
                  <span>{t("map:compass.resumeSim")}</span>
                  <span style={{ color: "#9ed0ff", fontWeight: 700 }}>{t("map:compass.playAction")}</span>
                </button>
              )}

              <button
                type="button"
                className="ir-compass-step"
                onClick={() => {
                  playCue("wood_clack");
                  setShowHelpPopover(true);
                }}
                data-testid="compass-open-guide-btn"
              >
                <span>{t("map:compass.openGuideBtn")}</span>
                <span style={{ color: "#f2cf84", fontWeight: 700 }}>? →</span>
              </button>
            </div>

            {state.gazette.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  playCue("wood_clack");
                  onOpenGazette();
                }}
                style={{
                  textAlign: "left",
                  padding: "6px 8px",
                  borderRadius: 4,
                  background: "rgba(18, 14, 11, 0.72)",
                  border: "1px dashed rgba(214, 178, 104, 0.32)",
                  color: "rgba(235, 222, 198, 0.82)",
                  fontFamily: "inherit",
                  fontSize: 11.5,
                  lineHeight: 1.45,
                  cursor: "pointer",
                }}
              >
                <span style={{ color: "#f2cf84", fontWeight: 700 }}>{t("map:compass.gazettePrefix")}</span>
                {state.gazette[state.gazette.length - 1]!.text}
              </button>
            )}
          </aside>
        )
      )}

      {/* Map Camera Zoom Cluster */}
      {onZoomMap && (
        <div
          className={`ir-map-zoom-cluster ${selectedLoc || selectedSquad ? "ir-map-zoom-cluster--inspector-open" : ""}`}
          aria-label={t("map:zoom.ariaLabel")}
        >
          {currentLoc && onFocusLocation && (
            <button
              type="button"
              className="ir-ink-btn"
              style={{ width: 32, height: 30, padding: 0, fontSize: 12, background: "rgba(18,15,12,0.88)", color: "#ff9a88", borderColor: "rgba(216,186,124,0.45)" }}
              onClick={() => {
                playCue("wood_clack");
                onFocusLocation(currentLoc.id, 1.25);
              }}
              title={t("map:zoom.focusSelfTitle")}
            >
              {t("map:zoom.focusSelfGlyph")}
            </button>
          )}
          <button
            type="button"
            className="ir-ink-btn"
            style={{ width: 32, height: 30, padding: 0, background: "rgba(18,15,12,0.88)", color: "#f5ebd6", borderColor: "rgba(216,186,124,0.45)" }}
            onClick={() => onZoomMap("in")}
            title={t("map:zoom.zoomInTitle")}
          >
            ＋
          </button>
          <button
            type="button"
            className="ir-ink-btn"
            style={{ width: 32, height: 30, padding: 0, background: "rgba(18,15,12,0.88)", color: "#f5ebd6", borderColor: "rgba(216,186,124,0.45)" }}
            onClick={() => onZoomMap("out")}
            title={t("map:zoom.zoomOutTitle")}
          >
            －
          </button>
          <button
            type="button"
            className="ir-ink-btn"
            style={{ width: 32, height: 30, padding: 0, fontSize: 11, background: "rgba(18,15,12,0.88)", color: "#f2cf84", borderColor: "rgba(216,186,124,0.45)" }}
            onClick={() => onZoomMap("reset")}
            title={t("map:zoom.resetTitle")}
          >
            {t("map:zoom.resetGlyph")}
          </button>
        </div>
      )}

      {/* Live Map Hover Tooltip */}
      {hoverTooltipData && (
        <div
          className="ir-map-hover-tooltip"
          style={{
            left: Math.min(
              typeof window !== "undefined" ? window.innerWidth - 296 : 900,
              Math.max(16, hoverTooltipData.x + 18)
            ),
            top: Math.min(
              typeof window !== "undefined" ? window.innerHeight - 150 : 620,
              Math.max(78, hoverTooltipData.y - 12)
            ),
          }}
          data-testid="map-hover-tooltip"
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
            <strong style={{ fontSize: 14, color: "#fbf3e3" }}>{hoverTooltipData.title}</strong>
            <span style={{ fontSize: 11, color: "#f2cf84" }}>{hoverTooltipData.subtitle}</span>
          </div>
          <div style={{ fontSize: 11.5, color: "rgba(235, 222, 198, 0.82)", marginTop: 2 }}>
            {hoverTooltipData.meta}
          </div>
          <div
            style={{
              marginTop: 5,
              paddingTop: 4,
              borderTop: "1px dashed rgba(216, 186, 124, 0.3)",
              fontSize: 11.5,
              fontWeight: 700,
              color:
                hoverTooltipData.etaTone === "emerald"
                  ? "#96e0b4"
                  : hoverTooltipData.etaTone === "crimson"
                  ? "#ff9a88"
                  : "#f2cf84",
            }}
          >
            {hoverTooltipData.etaText}
          </div>
        </div>
      )}

      {/* Shortcut & Core-Loop Help Popover */}
      {showHelpPopover && (
        <aside ref={helpPopoverRef} className="ir-glass-panel ir-shortcut-popover" data-testid="shortcut-help-popover">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <strong style={{ fontSize: 14, color: "#f2cf84", letterSpacing: "0.06em" }}>
              {t("map:help.title")}
            </strong>
            <button
              type="button"
              className="ir-ink-btn"
              style={{ padding: "1px 7px", fontSize: 11 }}
              onClick={() => setShowHelpPopover(false)}
            >
              ×
            </button>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "5px 10px", alignItems: "center" }}>
            <span className="ir-kbd">Space</span><span>{t("map:help.spaceDesc")}</span>
            <span className="ir-kbd">1 / 2 / 3 / 4</span><span>{t("map:help.speedDesc")}</span>
            <span className="ir-kbd">{t("map:help.rightClickKey")}</span><span>{t("map:help.rightClickDesc")}</span>
            <span className="ir-kbd">E / Esc</span><span>{t("map:help.enterEscDesc")}</span>
            <span className="ir-kbd">C / T</span><span>{t("map:help.councilMarketDesc")}</span>
            <span className="ir-kbd">D / S</span><span>{t("map:help.diplomacySaveDesc")}</span>
            <span className="ir-kbd">G / R / M</span><span>{t("map:help.recordsDesc")}</span>
            <span className="ir-kbd">H / + / - / 0</span><span>{t("map:help.cameraDesc")}</span>
            <span className="ir-kbd">F5 / F9</span><span>{t("map:help.quickSaveDesc")}</span>
            <span className="ir-kbd">Tab / 4–5</span><span>{t("map:help.battleTabDesc")}</span>
            <span className="ir-kbd">1–4 / Q–R / Space</span><span>{t("map:help.duelDescV2")}</span>
            <span className="ir-kbd">?</span><span>{t("map:help.helpKeyDesc")}</span>
          </div>
          <div
            style={{
              padding: "7px 9px",
              borderRadius: 4,
              background: "rgba(196, 68, 48, 0.14)",
              border: "1px solid rgba(216, 186, 124, 0.28)",
              fontSize: 11.5,
              color: "rgba(245, 235, 214, 0.92)",
              lineHeight: 1.5,
              display: "flex",
              flexDirection: "column",
              gap: 3,
            }}
            data-testid="core-loop-guide-card"
          >
            <strong style={{ color: "#f2cf84", fontSize: 12 }}>{t("map:help.coreLoopHeading")}</strong>
            <div>• {t("map:help.coreLoop1")}</div>
            <div>• {t("map:help.coreLoop2")}</div>
            <div>• {t("map:help.coreLoop3")}</div>
            <div>• {t("map:help.coreLoop4")}</div>
          </div>
          <div
            style={{
              padding: "6px 8px",
              borderRadius: 4,
              background: "rgba(255, 240, 210, 0.06)",
              border: "1px solid rgba(216, 186, 124, 0.22)",
              fontSize: 11.5,
              color: "rgba(235, 222, 198, 0.85)",
              lineHeight: 1.5,
            }}
          >
            {t("map:help.tip")}
          </div>
          {onOpenChangelog && (
            <button
              type="button"
              className="ir-plaque-btn"
              style={{ width: "100%", justifyContent: "space-between", fontSize: 12 }}
              onClick={() => {
                playCue("wood_clack");
                setShowHelpPopover(false);
                onOpenChangelog();
              }}
              data-testid="hud-open-changelog-btn"
            >
              <span>{t("map:help.viewChangelog")}</span>
              <span style={{ color: "#f2cf84", fontWeight: 700 }}>v{APP_VERSION} →</span>
            </button>
          )}
          {onOpenCredits && (
            <button
              type="button"
              className="ir-plaque-btn"
              style={{ width: "100%", justifyContent: "space-between", fontSize: 12, marginTop: 6 }}
              onClick={() => {
                playCue("wood_clack");
                setShowHelpPopover(false);
                onOpenCredits();
              }}
              data-testid="hud-open-credits-btn"
            >
              <span>{t("map:help.viewCredits")}</span>
              <span style={{ color: "#f2cf84", fontWeight: 700 }}>→</span>
            </button>
          )}
        </aside>
      )}

      {/* Map Legend */}
      <div className="ir-glass-panel ir-map-legend" aria-hidden="true">
        <div>
          <span style={{ color: "#f2e6cc", fontWeight: 700 }}>━━</span> {t("map:legend.imperialRoad")}
        </div>
        <div>
          <span style={{ color: "#e8bc6c", fontWeight: 700 }}>┄┄</span> {t("map:legend.secretTrail")}
        </div>
        <div>
          <span style={{ color: "#8ae0ff", fontWeight: 700 }}>{t("map:legend.iceTag")}</span> {t("map:legend.winterFord")}
        </div>
        <div
          style={{
            marginTop: 3,
            paddingTop: 4,
            borderTop: "1px solid rgba(216, 186, 124, 0.24)",
            display: "flex",
            flexDirection: "column",
            gap: 3,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span
              style={{
                width: 9,
                height: 9,
                borderRadius: "50%",
                border: "2px solid #f2cf84",
                boxShadow: "0 0 0 1px rgba(242, 207, 132, 0.45)",
                display: "inline-block",
                flexShrink: 0,
              }}
            />
            <span>{t("map:legend.postureSelf")}</span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span
              style={{
                width: 9,
                height: 9,
                borderRadius: "50%",
                border: "2px solid #5ea38c",
                background: "rgba(94, 163, 140, 0.25)",
                display: "inline-block",
                flexShrink: 0,
              }}
            />
            <span>{t("map:legend.postureAlly")}</span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span
              style={{
                width: 9,
                height: 9,
                borderRadius: "50%",
                border: "2px solid #d94b3d",
                background: "rgba(217, 75, 61, 0.25)",
                display: "inline-block",
                flexShrink: 0,
              }}
            />
            <span>{t("map:legend.postureHostile")}</span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span style={{ color: "#e64b3b", fontWeight: 900, lineHeight: 1 }}>◎</span>
            <span>{t("map:legend.missionTarget")}</span>
          </div>
        </div>
      </div>

      {/* World Power & Victory Progress Ledger Modal (Always Accessible) */}
      {showWorldLedger && (
        <div
          className="ir-modal-backdrop"
          role="dialog"
          aria-modal="true"
          data-testid="world-ledger-modal"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              playCue("wood_clack");
              setShowWorldLedger(false);
            }
          }}
        >
          <div className="ir-woodblock-panel ir-modal-card" style={{ maxWidth: 760 }}>
            <div className="ir-modal-header" style={{ gap: 8, flexWrap: "wrap" }}>
              <h2 className="ir-modal-title">{t("map:ledgerModal.title")}</h2>
              <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                {onOpenCodex && (
                  <button
                    type="button"
                    className="ir-plaque-btn"
                    style={{ fontSize: 12, padding: "4px 10px" }}
                    onClick={() => {
                      playCue("paper_unfurl");
                      setShowWorldLedger(false);
                      onOpenCodex("economy");
                    }}
                    data-testid="ledger-switch-codex-btn"
                  >
                    {t("map:codex.openBtn")}
                  </button>
                )}
                <button
                  type="button"
                  className="ir-ink-btn"
                  onClick={() => {
                    playCue("wood_clack");
                    setShowWorldLedger(false);
                  }}
                >
                  {t("common:actions.close")}
                </button>
              </div>
            </div>
            <div style={{ display: "flex", gap: 8, padding: "0 16px 10px" }}>
              <button
                type="button"
                className={`ir-ink-btn ${ledgerTab === "victory" ? "active" : ""}`}
                onClick={() => {
                  playCue("bamboo_tick");
                  setLedgerTab("victory");
                }}
                data-testid="ledger-tab-victory"
              >
                {t("map:ledgerModal.victoryTab")}
              </button>
              <button
                type="button"
                className={`ir-ink-btn ${ledgerTab === "factions" ? "active" : ""}`}
                onClick={() => {
                  playCue("bamboo_tick");
                  setLedgerTab("factions");
                }}
                data-testid="ledger-tab-factions"
              >
                {t("map:ledgerModal.factionsTab")}
              </button>
            </div>
            <div style={{ padding: "0 16px 16px", maxHeight: "62vh", overflowY: "auto", display: "flex", flexDirection: "column", gap: 10 }}>
              {ledgerTab === "victory" ? (
                (["court", "sect", "merchant", "outlaw"] as const).map((tr) => {
                  const st = endgameEval.tracks[tr];
                  const pct = Math.min(
                    100,
                    Math.round((st.progressValue / Math.max(1, st.thresholdValue)) * 100)
                  );
                  return (
                    <div
                      key={tr}
                      className="ir-aged-card"
                      style={{
                        padding: 12,
                        borderLeft: `4px solid ${st.eligible ? "#B8312A" : "#4B6D5B"}`,
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                        <strong style={{ fontSize: 14.5, color: "#2B251F" }}>
                          {state.tracks[tr]?.name ?? tr} · {st.endingTitle}
                        </strong>
                        <span
                          className="ir-badge"
                          style={{
                            color: st.eligible ? "#B8312A" : "#4E463D",
                            borderColor: st.eligible ? "#B8312A" : "rgba(43,37,31,0.3)",
                          }}
                        >
                          {st.eligible
                            ? t("map:ledgerModal.achieved")
                            : `${pct}%`}
                        </span>
                      </div>
                      <div style={{ fontSize: 12.5, color: "#4E463D", margin: "4px 0 6px" }}>
                        {st.progressText}
                      </div>
                      <div style={{ height: 6, background: "rgba(43,37,31,0.12)", borderRadius: 3, overflow: "hidden" }}>
                        <div
                          style={{
                            width: `${pct}%`,
                            height: "100%",
                            background: st.eligible ? "#B8312A" : "#2E5B88",
                          }}
                        />
                      </div>
                    </div>
                  );
                })
              ) : (
                Object.values(state.organizations)
                  .map((org) => {
                    const locs = Object.values(state.locations).filter(
                      (l) => l.ownerOrgId === org.id
                    );
                    const totalGarrison = locs.reduce((s, l) => s + l.totalGarrison, 0);
                    return {
                      org,
                      locCount: locs.length,
                      totalGarrison,
                      score: totalGarrison + locs.length * 400 + Math.round(org.treasury * 0.2),
                    };
                  })
                  .sort((a, b) => b.score - a.score)
                  .map(({ org, locCount, totalGarrison }) => (
                    <div
                      key={org.id}
                      className="ir-aged-card"
                      style={{
                        padding: "9px 12px",
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        flexWrap: "wrap",
                        gap: 8,
                        borderLeft: `4px solid ${org.color}`,
                      }}
                    >
                      <div>
                        <strong style={{ fontSize: 14, color: "#2B251F" }}>{org.name}</strong>
                        <span style={{ fontSize: 12, color: "#5B5146", marginLeft: 8 }}>
                          {state.tracks[org.track]?.name ?? org.track}
                        </span>
                      </div>
                      <div style={{ fontSize: 12, color: "#3d3328", display: "flex", gap: 10, flexWrap: "wrap" }}>
                        <span>{t("map:ledgerModal.statCities", { count: locCount })}</span>
                        <span>{t("map:ledgerModal.statTroops", { count: totalGarrison })}</span>
                        <span>{t("map:ledgerModal.statTreasury", { count: org.treasury })}</span>
                        <span>{t("map:ledgerModal.statWars", { count: org.atWarWith.length })}</span>
                      </div>
                    </div>
                  ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Roster Directory Modal */}
      {showRosterModal && (
        <div
          className="ir-modal-backdrop"
          role="dialog"
          aria-modal="true"
          data-testid="roster-modal"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              playCue("wood_clack");
              onSetShowRosterModal(false);
            }
          }}
        >
          <div className="ir-woodblock-panel ir-modal-card">
            <div className="ir-modal-header">
              <h2 className="ir-modal-title">
                {t("map:rosterModal.title", { count: rosterList.length })}
              </h2>
              <button
                type="button"
                className="ir-ink-btn"
                onClick={() => {
                  playCue("wood_clack");
                  onSetShowRosterModal(false);
                }}
              >
                {t("common:actions.close")}
              </button>
            </div>
            <div className="ir-modal-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", justifyContent: "space-between" }}>
                <div style={{ display: "flex", gap: 6 }}>
                  <button
                    type="button"
                    className={`ir-ink-btn ${rosterTab === "roster" ? "active" : ""}`}
                    onClick={() => {
                      playCue("wood_clack");
                      setRosterTab("roster");
                    }}
                    data-testid="roster-tab-list"
                  >
                    {t("map:rosterModal.rosterTab")}
                  </button>
                  <button
                    type="button"
                    className={`ir-ink-btn ${rosterTab === "chronicle" ? "active" : ""}`}
                    onClick={() => {
                      playCue("wood_clack");
                      setRosterTab("chronicle");
                    }}
                    data-testid="roster-tab-chronicle"
                  >
                    {t("map:rosterModal.chronicleTab", { count: state.chronicleLog.length })}
                  </button>
                </div>
                {player && (
                  <div style={{ fontSize: 12, color: "#2D4C3E", fontWeight: 700, display: "flex", gap: 10, flexWrap: "wrap" }}>
                    {getTravelSpeedMultiplier(state, player) > 1 && (
                      <span>
                        {t("map:rosterModal.steedSpeedLabel", {
                          mult: getTravelSpeedMultiplier(state, player).toFixed(2),
                        })}
                      </span>
                    )}
                    {getActiveCompanions(state).length > 0 && (
                      <span>
                        {t("map:rosterModal.companionsLabel")}
                        {getActiveCompanions(state)
                          .map((c) => c.name)
                          .join(" · ")}
                      </span>
                    )}
                  </div>
                )}
              </div>

              {rosterTab === "chronicle" ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: "58vh", overflowY: "auto" }} data-testid="player-chronicle-list">
                  {player && (
                    <div
                      className="ir-char-card"
                      style={{ cursor: "default", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        <PortraitCanvas character={player} width={54} height={64} />
                        <div style={{ fontSize: 12.5, lineHeight: 1.55 }}>
                          <strong style={{ fontSize: 14, color: "#f6dfaa" }}>{player.name}</strong>
                          <div>
                            {(() => {
                              const eff = getEffectiveStats(state, player);
                              const d = getCharacterBonusDelta(state, player).stats;
                              const fmt = (base: number, delta: number) =>
                                delta === 0 ? String(base) : `${base}(${delta > 0 ? `+${delta}` : delta})`;
                              return `${t("common:stats.short.martial")}${fmt(eff.martial, d.martial)} · ${t("common:stats.short.command")}${fmt(eff.command, d.command)} · ${t("common:stats.short.intellect")}${fmt(eff.intellect, d.intellect)} · ${t("common:stats.short.politics")}${fmt(eff.politics, d.politics)} · ${t("common:stats.short.charm")}${fmt(eff.charm, d.charm)}`;
                            })()}
                          </div>
                          {(player.swornSiblings ?? []).length > 0 && (
                            <div style={{ color: "#8ad8aa" }}>
                              {t("map:rosterModal.swornLabel")}
                              {(player.swornSiblings ?? [])
                                .map((id) => state.characters[id]?.name ?? id)
                                .join(" · ")}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                  {state.chronicleLog.length === 0 ? (
                    <div style={{ fontSize: 13, color: "#4A3F33", padding: 12 }}>
                      {t("map:rosterModal.chronicleEmpty")}
                    </div>
                  ) : (
                    state.chronicleLog
                      .slice()
                      .reverse()
                      .map((entry, idx) => (
                        <div
                          key={idx}
                          style={{
                            padding: "8px 10px",
                            borderLeft: "2.5px solid #c49a3e",
                            background: "rgba(255, 250, 240, 0.55)",
                            color: "#2C251E",
                            fontSize: 12.5,
                            lineHeight: 1.55,
                          }}
                        >
                          <span style={{ color: "#6B4C1B", marginRight: 8, fontWeight: 700 }}>
                            {entry.year}.{entry.month}.{entry.day}
                          </span>
                          <span>{entry.text}</span>
                        </div>
                      ))
                  )}
                </div>
              ) : (
                <>
                  <input
                    className="ir-input"
                    placeholder={t("map:rosterModal.searchPlaceholder")}
                    value={rosterSearch}
                    onChange={(e) => setRosterSearch(e.target.value)}
                  />
                  <div className="ir-char-grid" style={{ maxHeight: "58vh" }}>
                    {(rosterShowAll ? rosterList : rosterList.slice(0, 60)).map((c) => {
                      const eff = getEffectiveStats(state, c);
                      const locName = state.locations[c.locationId]?.name ?? c.locationId;
                      return (
                        <div key={c.id} className="ir-char-card" style={{ cursor: "default" }}>
                          <PortraitCanvas character={c} width={50} height={60} />
                          <div style={{ fontSize: 12, lineHeight: 1.45 }}>
                            <div style={{ fontWeight: 700 }}>{c.name}</div>
                            <div>
                              {onFocusLocation && state.locations[c.locationId] ? (
                                <button
                                  type="button"
                                  className="ir-ink-btn"
                                  style={{ padding: "0px 6px", fontSize: 11, color: "#f2cf84" }}
                                  onClick={() => {
                                    playCue("wood_clack");
                                    onSetShowRosterModal(false);
                                    onFocusLocation(c.locationId, 1.3);
                                  }}
                                >
                                  ⌖ {locName}
                                </button>
                              ) : (
                                <span style={{ color: "#d6b268" }}>{locName}</span>
                              )}
                            </div>
                            <div>
                              {t("map:rosterModal.stats", {
                                martial: eff.martial,
                                command: eff.command,
                                intellect: eff.intellect,
                              })}
                            </div>
                            <div style={{ color: c.affinityToPlayer >= 0 ? "#8ad8aa" : "#ff8e7e" }}>
                              {t("map:rosterModal.affinity", { value: c.affinityToPlayer })}
                            </div>
                            <button
                              type="button"
                              className="ir-ink-btn"
                              style={{ marginTop: 4, padding: "2px 6px", fontSize: 11 }}
                              onClick={() => {
                                playCue("wood_clack");
                                onSetShowRosterModal(false);
                                onOpenMemoryGraph(c.id);
                              }}
                              data-testid={`roster-memory-${c.id}`}
                            >
                              {t("map:dock.memory")}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  {!rosterShowAll && rosterList.length > 60 && (
                    <div style={{ display: "flex", justifyContent: "center" }}>
                      <button
                        type="button"
                        className="ir-ink-btn"
                        onClick={() => setRosterShowAll(true)}
                      >
                        {t("map:rosterModal.showAllBtn", { count: rosterList.length })}
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
};
