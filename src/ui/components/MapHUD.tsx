import React, { useMemo, useState } from "react";
import { pentatonicSynth, playCue } from "../../audio/pentatonicSynth";
import { getSceneArtUrl, resolveCityArtKey } from "../../ink/artAssets";
import type { MapHitResult } from "../../ink/worldMapCanvas";
import { evaluateCareerEndgame } from "../../sim/career";
import {
  getCharacterPassAccessOrgIds,
  getMovementSpeedMultiplier,
  pathfind,
} from "../../sim/timeEngine";
import type { GameSpeed, Location, MovementMode, Season, WorldState } from "../../sim/types";
import { APP_VERSION } from "../../version";
import { PortraitCanvas } from "./PortraitCanvas";
import { SealStampButton } from "./SealStampButton";

export interface MapHUDProps {
  state: WorldState;
  selectedLocationId: string | null;
  hoveredMapInfo?: { hit: MapHitResult; x: number; y: number } | null;
  travelMode: MovementMode;
  seasonPreview: Season | null;
  travelNotice: string | null;
  onSetSpeed: (speed: GameSpeed) => void;
  onStepDay: () => void;
  onSetTravelMode: (mode: MovementMode) => void;
  onSetSeasonPreview: (season: Season | null) => void;
  onTravelTo: (locationId: string) => void;
  onEnterLocation: (locationId: string) => void;
  onLaunchBattle: (locationId: string, isSiege: boolean) => void;
  onResolveInterception: (action: "engage" | "avoid" | "assist") => void;
  onOpenGazette: () => void;
  onOpenCouncil: () => void;
  onOpenMarket: () => void;
  onOpenMemoryGraph: (charId?: string) => void;
  onOpenEndgameScroll: () => void;
  onOpenSaveLoad: () => void;
  showRosterModal: boolean;
  onSetShowRosterModal: (open: boolean) => void;
  onCloseLocationInspector: () => void;
  onFocusLocation?: (locationId: string, zoomLevel?: number) => void;
  onZoomMap?: (action: "in" | "out" | "reset") => void;
  onQuickSpar?: () => void;
  onOpenChangelog?: () => void;
  onReturnTitle: () => void;
}

const SEASON_LABELS: Record<Season, string> = {
  spring: "春 · 柳青",
  summer: "夏 · 暴雨",
  autumn: "秋 · 赭金",
  winter: "冬 · 飞雪",
};

const INTERCEPTION_TITLES: Record<string, string> = {
  raid_caravan: "半途劫粮 / 劫镖",
  ambush_squad: "林中设伏",
  reinforce_ally: "紧急驰援",
  duel_encounter: "狭路相逢",
};

export const MapHUD: React.FC<MapHUDProps> = ({
  state,
  selectedLocationId,
  hoveredMapInfo,
  travelMode,
  seasonPreview,
  travelNotice,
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
  onOpenMarket,
  onOpenMemoryGraph,
  onOpenEndgameScroll,
  onOpenSaveLoad,
  showRosterModal,
  onSetShowRosterModal,
  onCloseLocationInspector,
  onFocusLocation,
  onZoomMap,
  onQuickSpar,
  onOpenChangelog,
  onReturnTitle,
}) => {
  const [muted, setMuted] = useState(() => pentatonicSynth.isMuted());
  const [rosterSearch, setRosterSearch] = useState("");
  const [compassCollapsed, setCompassCollapsed] = useState(false);
  const [showHelpPopover, setShowHelpPopover] = useState(false);

  const player = state.characters[state.playerCharId];
  const currentLoc = player ? state.locations[player.locationId] : undefined;
  const playerTrack = player ? state.tracks[player.track] : undefined;
  const rankTitle =
    player && playerTrack
      ? playerTrack.ranks.find((r) => r.rank === player.rank)?.title ?? `阶${player.rank}`
      : "";
  const playerSquad = state.squads[state.playerSquadId];
  const isTraveling =
    Boolean(playerSquad && playerSquad.path.length >= 2 && playerSquad.edgeIndex < playerSquad.path.length - 1);

  const effectiveSeason = seasonPreview ?? state.season;
  const selectedLoc: Location | undefined = selectedLocationId
    ? state.locations[selectedLocationId]
    : undefined;

  const interception = state.pendingInterception;
  const interceptChar = interception ? state.characters[interception.targetCharId] : undefined;

  const endgameEval = useMemo(() => evaluateCareerEndgame(state), [state]);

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
        : "无主之地";
      const regionName = state.regions[loc.regionId]?.name ?? loc.regionId;
      const isHere = player.locationId === loc.id;

      let etaText = "当前所在（右键或双击进城）";
      let etaTone: "gold" | "emerald" | "crimson" = "gold";
      if (!isHere) {
        const passOrgs = getCharacterPassAccessOrgIds(state, player.id);
        const dailySpeed =
          (playerSquad?.kind === "martial" || playerSquad?.kind === "assassin"
            ? 45
            : playerSquad?.kind === "caravan"
            ? 34
            : 28) *
          getMovementSpeedMultiplier(state) *
          (playerSquad?.speedMultiplier ?? 1);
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
          const via = res.usedWinterIce ? "冬冰渡河" : res.usedTrail ? "山野密径" : "官道正途";
          etaText = `${via}约 ${days} 日抵达（右键即刻启程）`;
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
            const days = Math.max(
              1,
              Math.ceil(martialRes.totalDistance / Math.max(1, 45 * getMovementSpeedMultiplier(state)))
            );
            etaText = `官道受阻 · 切「密径」约 ${days} 日可达`;
            etaTone = "crimson";
          } else {
            etaText = "关津阻绝 · 暂不可达";
            etaTone = "crimson";
          }
        } else {
          etaText = "暂无可达路径";
          etaTone = "crimson";
        }
      }
      return {
        kind: "location" as const,
        title: loc.name,
        subtitle: `${regionName} · ${ownerName}`,
        meta: `守军 ${loc.totalGarrison} · 驻城人物 ${residentsCount} 人 · 繁荣 ${loc.prosperity}`,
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
      const orgName = sq.orgId ? state.organizations[sq.orgId]?.name : "江湖散客";
      const destName = state.locations[sq.destinationId]?.name ?? sq.destinationId;
      const kindLabel =
        sq.kind === "caravan"
          ? "商队"
          : sq.kind === "army"
          ? "行军兵马"
          : sq.kind === "assassin"
          ? "暗影刺客"
          : "江湖侠旅";
      return {
        kind: "squad" as const,
        title: sq.name ?? leader?.name ?? sq.id,
        subtitle: `${kindLabel} · ${orgName ?? "散人"}`,
        meta: `领队：${leader?.name ?? "无名"}`,
        etaText: `正前往「${destName}」`,
        etaTone: "gold" as const,
        x: hoveredMapInfo.x,
        y: hoveredMapInfo.y,
      };
    }
    return null;
  }, [hoveredMapInfo, state, player, playerSquad, travelMode]);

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
      <header className="ir-hud-bar" data-testid="map-hud-bar">
        <div className="ir-hud-group">
          {player && <PortraitCanvas character={player} width={44} height={52} />}
          <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
            <div style={{ fontWeight: 700, fontSize: 15, color: "#fbf3e3", display: "flex", alignItems: "center", gap: 6 }}>
              <span>{player?.name ?? "无名氏"}</span>
              <span className="ir-badge">
                {playerTrack?.name ?? ""} · {rankTitle}
              </span>
            </div>
            <div style={{ fontSize: 12, color: "rgba(235, 222, 198, 0.8)" }}>
              行迹：<strong style={{ color: "#f2cf84" }}>{currentLoc?.name ?? "在途"}</strong> · 银两：
              <strong style={{ color: "#f2cf84" }}>{player?.wealth ?? 0}</strong> · 体力：
              {player?.health ?? 0}/{player?.maxHealth ?? 100}
            </div>
          </div>
        </div>

        {/* Date, Season, Speed Controls */}
        <div className="ir-hud-group">
          <div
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
            {state.year}年{state.month}月{state.day}日
          </div>

          <span
            className={`ir-season-badge ir-season-${effectiveSeason}`}
            data-testid="hud-season-badge"
          >
            {SEASON_LABELS[effectiveSeason]}
          </span>

          <select
            className="ir-select"
            aria-label="季候观览"
            title="四时天光观览"
            style={{ padding: "4px 6px", fontSize: 12 }}
            value={seasonPreview ?? ""}
            onChange={(e) => {
              playCue("wood_clack");
              const v = e.target.value;
              onSetSeasonPreview(v ? (v as Season) : null);
            }}
            data-testid="season-preview-select"
          >
            <option value="">天时流转</option>
            <option value="spring">赏春光</option>
            <option value="summer">观夏霖</option>
            <option value="autumn">望秋风</option>
            <option value="winter">踏冬雪</option>
          </select>

          <div style={{ display: "flex", gap: 4 }}>
            {(
              [
                ["paused", "暂停"],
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
              title="推演一日"
            >
              +1日
            </button>
          </div>

          <button
            type="button"
            className="ir-ink-btn"
            onClick={toggleMute}
            data-testid="audio-mute-btn"
          >
            {muted ? "静音" : "雅乐"}
          </button>

          <button
            type="button"
            className={`ir-ink-btn ${showHelpPopover ? "active" : ""}`}
            onClick={() => {
              playCue("wood_clack");
              setShowHelpPopover((v) => !v);
            }}
            data-testid="shortcut-help-btn"
            title="操作与快捷键速览"
          >
            ? 键位
          </button>

          <button
            type="button"
            className="ir-ink-btn"
            onClick={() => {
              playCue("wood_clack");
              onReturnTitle();
            }}
            data-testid="return-title-btn"
          >
            题首
          </button>
        </div>
      </header>

      {/* Floating Bottom-Center Obsidian Command Dock */}
      <nav className="ir-hud-dock" aria-label="九州令箭栏">
        <div style={{ display: "flex", gap: 4 }}>
          <button
            type="button"
            className={`ir-ink-btn ${travelMode === "regular" ? "active" : ""}`}
            onClick={() => {
              playCue("wood_clack");
              onSetTravelMode("regular");
            }}
            data-testid="mode-regular-btn"
            title="官道正途（需经关津，冬可踏冰）"
          >
            官道
          </button>
          <button
            type="button"
            className={`ir-ink-btn ${travelMode === "martial" ? "active" : ""}`}
            onClick={() => {
              playCue("wood_clack");
              onSetTravelMode("martial");
            }}
            data-testid="mode-martial-btn"
            title="山野密径（江湖轻功绕越关隘）"
          >
            密径
          </button>
        </div>

        {currentLoc && (
          <SealStampButton
            label={currentLoc.type === "sect" ? "入山门" : "进城"}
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
          title="评定与内政 (C)"
        >
          评定/内政
        </button>

        <button
          type="button"
          className="ir-plaque-btn"
          onClick={() => {
            playCue("wood_clack");
            onOpenMarket();
          }}
          data-testid="open-market-btn"
          title="商市行商与套利 (T)"
        >
          商市行商
        </button>

        <button
          type="button"
          className="ir-plaque-btn"
          onClick={() => {
            playCue("wood_clack");
            onOpenGazette();
          }}
          data-testid="open-gazette-btn"
          title="九州邸报 (G)"
        >
          九州邸报
        </button>

        <button
          type="button"
          className="ir-plaque-btn"
          onClick={() => {
            playCue("wood_clack");
            onSetShowRosterModal(true);
          }}
          data-testid="open-roster-btn"
          title="九州人物名录 (R)"
        >
          人物名录
        </button>

        <button
          type="button"
          className="ir-plaque-btn"
          onClick={() => {
            playCue("wood_clack");
            onOpenMemoryGraph();
          }}
          data-testid="open-memory-graph-btn"
          title="恩怨图谱 (M)"
        >
          恩怨图谱
        </button>

        {(state.endgameResult || endgameEval.achieved) && (
          <SealStampButton
            label={state.endgameResult ? "生平列传" : "终局定鼎"}
            onClick={onOpenEndgameScroll}
            testId="open-endgame-btn"
          />
        )}

        <button
          type="button"
          className="ir-plaque-btn"
          onClick={() => {
            playCue("wood_clack");
            onOpenSaveLoad();
          }}
          data-testid="open-saveload-btn"
          title="档卷存读 (S)"
        >
          档卷存读
        </button>
      </nav>

      {/* Active Travel / Guidance Floating Pill */}
      {(isTraveling || travelNotice) && (
        <div className="ir-travel-pill" data-testid="travel-status-strip">
          <span>
            {isTraveling && playerSquad
              ? `行军赴途：前往「${
                  state.locations[playerSquad.destinationId]?.name ?? playerSquad.destinationId
                }」（${playerSquad.mode === "martial" ? "山野密径" : "官道正途"}）`
              : travelNotice}
          </span>
          {travelNotice && isTraveling && (
            <span style={{ color: "#f2cf84" }}>{travelNotice}</span>
          )}
        </div>
      )}

      {/* Interception Alert Overlay */}
      {interception && (
        <div
          className="ir-woodblock-panel ir-interception-banner"
          data-testid="interception-banner"
        >
          <div style={{ flex: 1, minWidth: 220 }}>
            <div style={{ fontWeight: 700, fontSize: 15, color: "#B8312A" }}>
              【途遇拦截】{INTERCEPTION_TITLES[interception.kind] ?? interception.kind}
            </div>
            <div style={{ fontSize: 13, marginTop: 3 }}>
              前方遇「{interceptChar?.name ?? interception.targetCharId}」一行
              {interception.stealthSuccess !== undefined &&
                `（${interception.stealthSuccess ? "潜伏得手，先发制人" : "行迹微露，敌有防备"}）`}
            </div>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            {interception.kind === "reinforce_ally" && (
              <SealStampButton
                label="驰援解围"
                onClick={() => onResolveInterception("assist")}
                testId="interception-assist-btn"
              />
            )}
            <SealStampButton
              label={interception.kind === "raid_caravan" ? "截杀夺镖" : "迎战交锋"}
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
              避其锋芒
            </button>
          </div>
        </div>
      )}

      {/* Selected Location Inspector Card (painted panorama header + dark lacquer) */}
      {selectedLoc && (
        <aside
          className="ir-glass-panel ir-map-inspector"
          data-testid="location-inspector"
        >
          <div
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
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
              <span className="ir-badge">
                {state.regions[selectedLoc.regionId]?.name ?? selectedLoc.regionId}
              </span>
              <button
                type="button"
                className="ir-ink-btn"
                style={{ padding: "2px 8px", fontSize: 12 }}
                onClick={onCloseLocationInspector}
              >
                ×
              </button>
            </div>
            <div>
              <strong style={{ fontSize: 18, color: "#fbf3e3", letterSpacing: "0.06em" }}>
                {selectedLoc.name}
              </strong>
              <div style={{ fontSize: 12, color: "#f2cf84", marginTop: 1 }}>
                {selectedLoc.ownerOrgId
                  ? state.organizations[selectedLoc.ownerOrgId]?.name ?? selectedLoc.ownerOrgId
                  : "无主之城"}
              </div>
            </div>
          </div>

          <div style={{ padding: "10px 14px 14px" }}>
            <div style={{ fontSize: 12, color: "rgba(235, 222, 198, 0.84)", lineHeight: 1.55 }}>
              {selectedLoc.description}
            </div>
            <div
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
              <span>人口：<strong style={{ color: "#f2cf84" }}>{selectedLoc.population.toLocaleString()}</strong></span>
              <span>守军：<strong style={{ color: "#f2cf84" }}>{selectedLoc.totalGarrison}</strong></span>
              <span>繁荣：<strong style={{ color: "#9fd6b0" }}>{selectedLoc.prosperity}</strong></span>
              <span>治安：<strong style={{ color: "#9fd6b0" }}>{selectedLoc.order}</strong></span>
            </div>
            <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
              {player?.locationId === selectedLoc.id ? (
                <SealStampButton
                  label={selectedLoc.type === "sect" ? "入山门" : "进城巡访"}
                  onClick={() => onEnterLocation(selectedLoc.id)}
                  testId="inspector-enter-btn"
                />
              ) : (
                <SealStampButton
                  label="动身前往"
                  onClick={() => onTravelTo(selectedLoc.id)}
                  testId="inspector-travel-btn"
                />
              )}
              {!(player?.orgId && selectedLoc.ownerOrgId === player.orgId) &&
                selectedLoc.rulerCharId !== player?.id && (
                  <button
                    type="button"
                    className="ir-plaque-btn"
                    style={{ borderColor: "#d95b48" }}
                    onClick={() => {
                      const isSiege =
                        selectedLoc.type === "city" ||
                        selectedLoc.type === "pass" ||
                        selectedLoc.type === "stronghold";
                      onLaunchBattle(selectedLoc.id, isSiege);
                    }}
                    data-testid="inspector-attack-btn"
                  >
                    {selectedLoc.type === "city" ||
                    selectedLoc.type === "pass" ||
                    selectedLoc.type === "stronghold"
                      ? "出兵攻城 (14×10)"
                      : "出兵野战 (14×10)"}
                  </button>
                )}
            </div>
          </div>
        </aside>
      )}

      {/* Floating Goal Compass & Live World Headline (non-blocking top-right guide) */}
      {!interception && (
        compassCollapsed ? (
          <button
            type="button"
            className="ir-glass-panel ir-plaque-btn"
            style={{ position: "absolute", top: 76, right: 16, zIndex: 19 }}
            onClick={() => {
              playCue("wood_clack");
              setCompassCollapsed(false);
            }}
            data-testid="expand-compass-btn"
          >
            天命指引
          </button>
        ) : (
          <aside className="ir-glass-panel ir-compass-card" data-testid="goal-compass-card">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span style={{ color: "#e65242", fontWeight: 800 }}>◆</span>
                <strong style={{ fontSize: 13.5, color: "#f2cf84", letterSpacing: "0.08em" }}>
                  天命指引 · {playerTrack?.name ?? "乱世行"}
                </strong>
              </div>
              <button
                type="button"
                className="ir-ink-btn"
                style={{ padding: "1px 6px", fontSize: 11 }}
                onClick={() => setCompassCollapsed(true)}
                title="收起指引"
              >
                收起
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
                      ? `入「${currentLoc.name}」拜见师门与切磋`
                      : `进「${currentLoc.name}」巡访酒楼与招贤`}
                  </span>
                  <span style={{ color: "#f2cf84", fontWeight: 700 }}>前往 →</span>
                </button>
              )}

              {onQuickSpar && (
                <button
                  type="button"
                  className="ir-compass-step"
                  onClick={onQuickSpar}
                  data-testid="compass-quick-spar-btn"
                >
                  <span>演武试剑 · 立即体验 7×5 水墨单挑</span>
                  <span style={{ color: "#ff9a88", fontWeight: 700 }}>开战 →</span>
                </button>
              )}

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
                    <span>遥察近邻「{rivalLoc.name}」图谋行商或出师</span>
                    <span style={{ color: "#9ed6b4", fontWeight: 700 }}>聚焦 →</span>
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
                  <span>开启半即时推演 (1x · 空格随时暂停)</span>
                  <span style={{ color: "#9ed0ff", fontWeight: 700 }}>推演 ▶</span>
                </button>
              )}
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
                <span style={{ color: "#f2cf84", fontWeight: 700 }}>【邸报快讯】</span>
                {state.gazette[0]!.text}
              </button>
            )}
          </aside>
        )
      )}

      {/* Map Camera Zoom Cluster */}
      {onZoomMap && (
        <div className="ir-map-zoom-cluster" aria-label="舆图缩放">
          {currentLoc && onFocusLocation && (
            <button
              type="button"
              className="ir-ink-btn"
              style={{ width: 32, height: 30, padding: 0, fontSize: 12, background: "rgba(18,15,12,0.88)", color: "#ff9a88", borderColor: "rgba(216,186,124,0.45)" }}
              onClick={() => {
                playCue("wood_clack");
                onFocusLocation(currentLoc.id, 1.25);
              }}
              title="定位至己身所在 (H)"
            >
              身
            </button>
          )}
          <button
            type="button"
            className="ir-ink-btn"
            style={{ width: 32, height: 30, padding: 0, background: "rgba(18,15,12,0.88)", color: "#f5ebd6", borderColor: "rgba(216,186,124,0.45)" }}
            onClick={() => onZoomMap("in")}
            title="放大舆图 (+)"
          >
            ＋
          </button>
          <button
            type="button"
            className="ir-ink-btn"
            style={{ width: 32, height: 30, padding: 0, background: "rgba(18,15,12,0.88)", color: "#f5ebd6", borderColor: "rgba(216,186,124,0.45)" }}
            onClick={() => onZoomMap("out")}
            title="缩小舆图 (-)"
          >
            －
          </button>
          <button
            type="button"
            className="ir-ink-btn"
            style={{ width: 32, height: 30, padding: 0, fontSize: 11, background: "rgba(18,15,12,0.88)", color: "#f2cf84", borderColor: "rgba(216,186,124,0.45)" }}
            onClick={() => onZoomMap("reset")}
            title="全图复位 (0)"
          >
            全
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
        <aside className="ir-glass-panel ir-shortcut-popover" data-testid="shortcut-help-popover">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <strong style={{ fontSize: 14, color: "#f2cf84", letterSpacing: "0.06em" }}>
              九州行旅 · 键位与操作速览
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
            <span className="ir-kbd">Space</span><span>暂停 / 1x 半即时推演</span>
            <span className="ir-kbd">1 / 2 / 3</span><span>切换 1x / 2x / 4x 流速</span>
            <span className="ir-kbd">右键城池</span><span>直接启程前往或入城巡访</span>
            <span className="ir-kbd">E / Esc</span><span>进城巡访 / 关闭窗口或出城</span>
            <span className="ir-kbd">C / T</span><span>评定内政 / 商市套利</span>
            <span className="ir-kbd">G / R / M</span><span>邸报 / 人物名录 / 恩怨图谱</span>
            <span className="ir-kbd">H / + / - / 0</span><span>定位己身 / 缩放 / 全图复位</span>
            <span className="ir-kbd">Q W E / 1-6</span><span>7×5 单挑快选三势与手牌出招</span>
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
            贴士：商市中可一键选定「最佳套利商路」；14×10 战场上直接点击射程内敌军即可出击。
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
              <span>查看版本更新日志</span>
              <span style={{ color: "#f2cf84", fontWeight: 700 }}>v{APP_VERSION} →</span>
            </button>
          )}
        </aside>
      )}

      {/* Map Legend */}
      <div className="ir-glass-panel ir-map-legend" aria-hidden="true">
        <div>
          <span style={{ color: "#f2e6cc", fontWeight: 700 }}>━━</span> 官道驿路
        </div>
        <div>
          <span style={{ color: "#e8bc6c", fontWeight: 700 }}>┄┄</span> 山野密径
        </div>
        <div>
          <span style={{ color: "#8ae0ff", fontWeight: 700 }}>[冰]</span> 冬令河冰古渡
        </div>
      </div>

      {/* Roster Directory Modal */}
      {showRosterModal && (
        <div className="ir-modal-backdrop" role="dialog" aria-modal="true" data-testid="roster-modal">
          <div className="ir-woodblock-panel ir-modal-card">
            <div className="ir-modal-header">
              <h2 className="ir-modal-title">九州人物名录 ({rosterList.length}人)</h2>
              <button
                type="button"
                className="ir-ink-btn"
                onClick={() => {
                  playCue("wood_clack");
                  onSetShowRosterModal(false);
                }}
              >
                关闭
              </button>
            </div>
            <div className="ir-modal-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <input
                className="ir-input"
                placeholder="搜寻人物姓名或称号…"
                value={rosterSearch}
                onChange={(e) => setRosterSearch(e.target.value)}
              />
              <div className="ir-char-grid" style={{ maxHeight: "58vh" }}>
                {rosterList.slice(0, 60).map((c) => (
                  <div key={c.id} className="ir-char-card" style={{ cursor: "default" }}>
                    <PortraitCanvas character={c} width={50} height={60} />
                    <div style={{ fontSize: 12, lineHeight: 1.45 }}>
                      <div style={{ fontWeight: 700 }}>{c.name}</div>
                      <div style={{ color: "#5B5146" }}>
                        {state.locations[c.locationId]?.name ?? c.locationId}
                      </div>
                      <div>
                        武{c.stats.martial} 统{c.stats.command} 智{c.stats.intellect}
                      </div>
                      <div style={{ color: c.affinityToPlayer >= 0 ? "#4B6D5B" : "#B8312A" }}>
                        交情 {c.affinityToPlayer}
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
                        恩怨图谱
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
