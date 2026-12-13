import React, { useMemo, useState } from "react";
import { pentatonicSynth, playCue } from "../../audio/pentatonicSynth";
import { evaluateCareerEndgame } from "../../sim/career";
import type { GameSpeed, Location, MovementMode, Season, WorldState } from "../../sim/types";
import { PortraitCanvas } from "./PortraitCanvas";
import { SealStampButton } from "./SealStampButton";

export interface MapHUDProps {
  state: WorldState;
  selectedLocationId: string | null;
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
  onReturnTitle,
}) => {
  const [muted, setMuted] = useState(() => pentatonicSynth.isMuted());
  const [rosterSearch, setRosterSearch] = useState("");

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
      {/* Top Ledger HUD */}
      <header className="ir-hud-bar" data-testid="map-hud-bar">
        <div className="ir-hud-group">
          {player && <PortraitCanvas character={player} width={44} height={52} />}
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <div style={{ fontWeight: 700, fontSize: 15 }}>
              {player?.name ?? "无名氏"}{" "}
              <span className="ir-badge" style={{ marginLeft: 4 }}>
                {playerTrack?.name ?? ""} · {rankTitle}
              </span>
            </div>
            <div style={{ fontSize: 12, color: "#4E463D" }}>
              行迹：{currentLoc?.name ?? "在途"} · 银两：{player?.wealth ?? 0} · 体力：
              {player?.health ?? 0}/{player?.maxHealth ?? 100}
            </div>
          </div>
        </div>

        {/* Date, Season, Speed Controls */}
        <div className="ir-hud-group">
          <div
            style={{
              padding: "4px 10px",
              border: "1.5px solid #2B251F",
              backgroundColor: "#F3ECE0",
              fontWeight: 700,
              fontSize: 13,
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
            aria-label="季候预览"
            value={seasonPreview ?? ""}
            onChange={(e) => {
              playCue("wood_clack");
              const v = e.target.value;
              onSetSeasonPreview(v ? (v as Season) : null);
            }}
            data-testid="season-preview-select"
          >
            <option value="">跟随天时</option>
            <option value="spring">预览·春</option>
            <option value="summer">预览·夏</option>
            <option value="autumn">预览·秋</option>
            <option value="winter">预览·冬</option>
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
        </div>

        {/* Navigation & Quick Buttons */}
        <div className="ir-hud-group">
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
          >
            档卷存读
          </button>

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

      {/* Active Travel / Notice Strip */}
      {(isTraveling || travelNotice) && (
        <div
          style={{
            padding: "5px 14px",
            backgroundColor: "#EAE0CE",
            borderBottom: "1px solid rgba(43,37,31,0.35)",
            fontSize: 12,
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexShrink: 0,
          }}
          data-testid="travel-status-strip"
        >
          <span>
            {isTraveling && playerSquad
              ? `行军赴途：前往「${
                  state.locations[playerSquad.destinationId]?.name ?? playerSquad.destinationId
                }」（${playerSquad.mode === "martial" ? "山野密径" : "官道正途"}）`
              : travelNotice}
          </span>
          {travelNotice && isTraveling && <span style={{ color: "#8F221D" }}>{travelNotice}</span>}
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

      {/* Selected Location Inspector Card (non-overlapping floating card inside stage) */}
      {selectedLoc && (
        <aside
          className="ir-woodblock-panel ir-map-inspector"
          data-testid="location-inspector"
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <strong style={{ fontSize: 16 }}>{selectedLoc.name}</strong>
            <button
              type="button"
              className="ir-ink-btn"
              style={{ padding: "2px 7px", fontSize: 12 }}
              onClick={onCloseLocationInspector}
            >
              ×
            </button>
          </div>
          <div style={{ fontSize: 12, color: "#8F221D", marginTop: 3 }}>
            {state.regions[selectedLoc.regionId]?.name ?? selectedLoc.regionId} ·{" "}
            {selectedLoc.ownerOrgId
              ? state.organizations[selectedLoc.ownerOrgId]?.name ?? selectedLoc.ownerOrgId
              : "无主之城"}
          </div>
          <div style={{ fontSize: 12, color: "#4E463D", marginTop: 6, lineHeight: 1.5 }}>
            {selectedLoc.description}
          </div>
          <div style={{ fontSize: 12, marginTop: 6, display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4 }}>
            <span>人口：{selectedLoc.population.toLocaleString()}</span>
            <span>守军：{selectedLoc.totalGarrison}</span>
            <span>繁荣：{selectedLoc.prosperity}</span>
            <span>治安：{selectedLoc.order}</span>
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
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
                  style={{ borderColor: "#B8312A" }}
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
        </aside>
      )}

      {/* Map Legend */}
      <div className="ir-woodblock-panel ir-map-legend" aria-hidden="true">
        <div>
          <span style={{ color: "#2B251F", fontWeight: 700 }}>━━</span> 官道驿路
        </div>
        <div>
          <span style={{ color: "#8E4B32", fontWeight: 700 }}>┄┄</span> 山野密径
        </div>
        <div>
          <span style={{ color: "#2E5B88", fontWeight: 700 }}>[冰]</span> 冬令河冰古渡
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
