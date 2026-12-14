import React, { useEffect, useMemo, useRef, useState } from "react";
import { playCue } from "../../audio/pentatonicSynth";
import {
  getCityHotspots,
  hitTestCityHotspot,
  renderCityScroll,
  SCROLL_VIRTUAL_HEIGHT,
  SCROLL_VIRTUAL_WIDTH,
  type CityHotspotId,
} from "../../ink/cityScroll";
import { createWeatherParticles, type WeatherParticle } from "../../ink/paperShader";
import { getActiveCouncilMission } from "../../sim/career";
import { executeDomesticAction, type DomesticActionKind } from "../../sim/economy";
import { startDuel } from "../../sim/duel";
import { getRelationshipScore } from "../../sim/memoryGraph";
import { defaultNarrativeProvider } from "../../sim/narrative";
import { scoutDebateTarget, startDebate } from "../../sim/rhetoric";
import {
  buyMarketItem,
  conscriptTroops,
  getLocationGazette,
  getResidentsAtLocation,
  giftResident,
  restAtHome,
  sellMarketItem,
  talkToResident,
  trainCombat,
  visitBlacksmith,
} from "../../sim/timeEngine";
import type { Character, DelegationPolicy, Location, Season, SimHooks, WorldState } from "../../sim/types";
import { PortraitCanvas } from "./PortraitCanvas";
import { SealStampButton } from "./SealStampButton";

export interface CityScrollViewProps {
  state: WorldState;
  location: Location;
  simHooks: SimHooks;
  seasonOverride?: Season | null;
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

const POLICY_LABEL_CN: Record<DelegationPolicy, string> = {
  develop_economy: "发展农商",
  prepare_war: "整军备战",
  recruit_talent: "招贤纳士",
  maintain_order: "稳固治安",
};

const LEVERAGE_LABEL_CN: Record<string, string> = {
  greed: "贪财逐利",
  old_favor: "念旧重情",
  rival_fear: "忌惮强敌",
  manual_lust: "痴迷秘籍",
};

const DOMESTIC_QUICK_BUTTONS: Array<{ kind: DomesticActionKind; label: string; cost: number }> = [
  { kind: "reclaim_land", label: "开垦屯田", cost: 200 },
  { kind: "promote_commerce", label: "兴办商市", cost: 240 },
  { kind: "fortify_wall", label: "修筑城垣", cost: 280 },
  { kind: "patrol_order", label: "巡查治安", cost: 150 },
];

export const CityScrollView: React.FC<CityScrollViewProps> = ({
  state,
  location,
  simHooks,
  seasonOverride,
  onMutateState,
  onAdvanceOneDay,
  onOpenCouncil,
  onOpenMarketModal,
  onOpenMemoryGraph,
  onLaunchBattle,
  onOpenSaveLoad,
  onOpenFullGazette,
  onExitCity,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const particlesRef = useRef<WeatherParticle[]>(createWeatherParticles(55, 1400, 320, 912));
  const [scrollX, setScrollX] = useState(0);
  const [hoveredHotspot, setHoveredHotspot] = useState<CityHotspotId | null>(null);
  const [selectedHotspot, setSelectedHotspot] = useState<CityHotspotId>("gov");
  const [selectedNpcId, setSelectedNpcId] = useState<string | null>(null);
  const [isDusk, setIsDusk] = useState(false);
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);
  const [giftSilverAmount, setGiftSilverAmount] = useState<number>(100);
  const [debateStakes, setDebateStakes] = useState<string>("纵横论道");
  const [tavernIntelNotes, setTavernIntelNotes] = useState<string[]>([]);
  const [scoutTargetId, setScoutTargetId] = useState<string>("");
  const [dojoOpponentId, setDojoOpponentId] = useState<string>("");
  const [battleTargetLocId, setBattleTargetLocId] = useState<string>("");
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

  // Render animation loop for City Horizontal Scroll
  useEffect(() => {
    let rafId = 0;
    let lastTs = performance.now();

    const draw = (ts: number) => {
      const canvas = canvasRef.current;
      if (canvas) {
        const rect = canvas.getBoundingClientRect();
        const w = Math.max(300, Math.floor(rect.width));
        const h = Math.max(200, Math.floor(rect.height));
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
          canvas.width = Math.floor(w * dpr);
          canvas.height = Math.floor(h * dpr);
        }
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          const dtSec = (ts - lastTs) / 1000;
          lastTs = ts;
          renderCityScroll(ctx, location, w, h, {
            scrollX,
            hoveredHotspot,
            selectedHotspot,
            isDusk,
            season,
            timeSec: ts / 1000,
            dtSec,
            particles: particlesRef.current,
          });
        }
      }
      rafId = requestAnimationFrame(draw);
    };
    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, [location, scrollX, hoveredHotspot, selectedHotspot, isDusk, season]);

  const clampScroll = (next: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return Math.max(0, next);
    const rect = canvas.getBoundingClientRect();
    const scale = rect.height / SCROLL_VIRTUAL_HEIGHT;
    const max = Math.max(0, SCROLL_VIRTUAL_WIDTH * scale - rect.width);
    return Math.max(0, Math.min(max, next));
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    dragRef.current = {
      dragging: true,
      startX: e.clientX,
      startScroll: scrollX,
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
      setScrollX(clampScroll(dragRef.current.startScroll - dx));
      return;
    }

    const hit = hitTestCityHotspot(
      location.type,
      rect.width,
      rect.height,
      scrollX,
      e.clientX - rect.left,
      e.clientY - rect.top
    );
    setHoveredHotspot(hit ? hit.id : null);
  };

  const handleCanvasPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const wasMoved = dragRef.current.moved;
    dragRef.current.dragging = false;
    if (wasMoved) return;

    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const hit = hitTestCityHotspot(
      location.type,
      rect.width,
      rect.height,
      scrollX,
      e.clientX - rect.left,
      e.clientY - rect.top
    );
    if (hit) {
      playCue("wood_clack");
      setSelectedHotspot(hit.id);
      setSelectedNpcId(null);
    }
  };

  const ownerOrg = location.ownerOrgId ? state.organizations[location.ownerOrgId] : undefined;
  const ruler = location.rulerCharId ? state.characters[location.rulerCharId] : undefined;
  const activeMission = useMemo(
    () => (player ? getActiveCouncilMission(state, player.id) : null),
    [state, player]
  );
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

  const effectiveDojoOpponentId = useMemo(() => {
    if (dojoOpponentId && scoutCandidates.some((c) => c.id === dojoOpponentId)) {
      return dojoOpponentId;
    }
    const martialSort = scoutCandidates
      .slice()
      .sort((a, b) => b.stats.martial - a.stats.martial);
    return martialSort[0]?.id ?? "";
  }, [dojoOpponentId, scoutCandidates]);

  const hostileLocationTargets = useMemo(() => {
    const pOrg = player?.orgId;
    return Object.values(state.locations)
      .filter((l) => !(pOrg && l.ownerOrgId === pOrg) && l.rulerCharId !== state.playerCharId)
      .sort((a, b) => {
        const da = Math.hypot(a.x - location.x, a.y - location.y);
        const db = Math.hypot(b.x - location.x, b.y - location.y);
        return da - db;
      })
      .slice(0, 12);
  }, [state.locations, player?.orgId, state.playerCharId, location.x, location.y]);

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
    const raw = state.vars[`debate_scout_${charId}`];
    if (typeof raw !== "string") return [];
    try {
      const arr = JSON.parse(raw) as unknown;
      return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  };

  return (
    <div className="ir-city-view" data-testid="city-scroll-view">
      {/* Header Bar */}
      <header className="ir-hud-bar">
        <div className="ir-hud-group">
          <strong style={{ fontSize: 18 }}>{location.name}</strong>
          <span className="ir-badge">
            {state.regions[location.regionId]?.name ?? location.regionId}
          </span>
          <span className="ir-badge">{ownerOrg ? ownerOrg.name : "无主之地"}</span>
          <span style={{ fontSize: 12, color: "rgba(235, 222, 198, 0.8)" }}>
            繁荣 <strong style={{ color: "#f2cf84" }}>{location.prosperity}</strong> · 治安{" "}
            <strong style={{ color: "#f2cf84" }}>{location.order}</strong> · 粮仓{" "}
            <strong style={{ color: "#f2cf84" }}>{location.granary}</strong> · 守军{" "}
            <strong style={{ color: "#f2cf84" }}>{location.totalGarrison}</strong>
          </span>
        </div>

        <div className="ir-hud-group">
          <span style={{ fontSize: 13, fontWeight: 700 }}>
            {player?.name} · 银 {player?.wealth ?? 0}两 · 体 {player?.health ?? 0}/
            {player?.maxHealth ?? 100}
          </span>
          <button
            type="button"
            className="ir-ink-btn"
            onClick={() => setScrollX((s) => clampScroll(s - 220))}
            title="卷轴左移"
          >
            ← 观景
          </button>
          <button
            type="button"
            className="ir-ink-btn"
            onClick={() => setScrollX((s) => clampScroll(s + 220))}
            title="卷轴右移"
          >
            观景 →
          </button>
          <button
            type="button"
            className={`ir-ink-btn ${isDusk ? "active" : ""}`}
            onClick={() => {
              playCue("wood_clack");
              setIsDusk((v) => !v);
            }}
            data-testid="city-dusk-toggle"
          >
            {isDusk ? "夜色灯火" : "白昼晴光"}
          </button>
          <SealStampButton
            label="出城 · 返回九州舆图"
            onClick={onExitCity}
            testId="exit-city-btn"
          />
        </div>
      </header>

      {/* Horizontal Ink-Wash City Scroll Canvas */}
      <div className="ir-city-canvas-wrap">
        <canvas
          ref={canvasRef}
          style={{ width: "100%", height: "100%", display: "block", cursor: hoveredHotspot ? "pointer" : "grab" }}
          onPointerDown={handleCanvasPointerDown}
          onPointerMove={handleCanvasPointerMove}
          onPointerUp={handleCanvasPointerUp}
          onWheel={(e) => setScrollX((s) => clampScroll(s + e.deltaY + e.deltaX))}
          data-testid="city-scroll-canvas"
        />
      </div>

      {/* 6 Building Hotspot Wooden Plaques */}
      <div className="ir-city-hotspot-strip">
        {hotspots.map((spot) => (
          <button
            key={spot.id}
            type="button"
            className={`ir-plaque-btn ${selectedHotspot === spot.id && !selectedNpc ? "active" : ""}`}
            onClick={() => {
              playCue("wood_clack");
              setSelectedHotspot(spot.id);
              setSelectedNpcId(null);
            }}
            data-testid={`hotspot-btn-${spot.id}`}
          >
            <span>{spot.label}</span>
          </button>
        ))}
        {feedbackMsg && (
          <div
            style={{
              marginLeft: "auto",
              fontSize: 13,
              fontWeight: 600,
              color: "#f2cf84",
              alignSelf: "center",
            }}
            data-testid="city-feedback-msg"
          >
            {feedbackMsg}
          </div>
        )}
      </div>

      {/* Lower Split: Resident Wooden Plaques (Left) & Interaction Panel (Right) */}
      <div className="ir-city-lower">
        <section className="ir-woodblock-panel ir-city-pane" data-testid="city-residents-pane">
          <h3 style={{ margin: "0 0 8px 0", fontSize: 15 }}>
            挂牌拜访 · 城中人物 ({residents.length}人)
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
              const isSworn = Boolean(player?.swornSiblings?.includes(npc.id));
              const isSameOrg = Boolean(!isSelf && player?.orgId && npc.orgId === player.orgId);
              const bondTag = isSworn
                ? { text: "结义", color: "#8F221D", bg: "#f9e3d8" }
                : relScore <= -15
                ? { text: "深仇", color: "#9e1c16", bg: "#f9dad7" }
                : relScore >= 15
                ? { text: "恩义", color: "#2d5f43", bg: "#dfeee5" }
                : isSameOrg
                ? { text: "同门", color: "#2e5b88", bg: "#ddeaf6" }
                : null;
              return (
                <button
                  key={npc.id}
                  type="button"
                  className={`ir-resident-card ${isSel ? "active" : ""}`}
                  onClick={() => {
                    playCue("wood_clack");
                    setSelectedNpcId(npc.id);
                  }}
                  data-testid={`resident-plaque-${npc.id}`}
                >
                  <PortraitCanvas character={npc} width={42} height={50} />
                  <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
                    <div style={{ fontSize: 13.5, fontWeight: 700, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 4 }}>
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                        {npc.name}
                        {isSelf ? " (己身)" : ""}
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
                          好感 {npc.affinityToPlayer}
                        </span>
                      )}
                    </div>
                    <span style={{ fontSize: 11.5, opacity: 0.82 }}>
                      {rankText} · 武{npc.stats.martial} 智{npc.stats.intellect}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        <section className="ir-woodblock-panel ir-city-pane" data-testid="city-action-pane">
          {activeMission && activeMission.status === "accepted" && (
            <div
              className="ir-aged-card"
              style={{
                padding: "8px 12px",
                marginBottom: 10,
                borderColor: "#b8312a",
                backgroundColor: "#f7ece0",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 10,
                flexWrap: "wrap",
              }}
              data-testid="city-active-mission-banner"
            >
              <div style={{ fontSize: 12.5 }}>
                <strong style={{ color: "#8F221D" }}>【在身评定主命】</strong>
                <span>{activeMission.title}</span>
                <span style={{ marginLeft: 8, color: "#4E463D" }}>
                  （功勋 +{activeMission.rewardMerit} · 赏银 +{activeMission.rewardSilver}两）
                </span>
              </div>
              <button
                type="button"
                className="ir-plaque-btn"
                style={{ padding: "3px 9px", fontSize: 11.5 }}
                onClick={() => {
                  playCue("wood_clack");
                  onOpenCouncil();
                }}
              >
                前往评定复命
              </button>
            </div>
          )}

          {selectedNpc ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }} data-testid="npc-drawer">
              <div style={{ display: "flex", gap: 14, alignItems: "flex-start" }}>
                <PortraitCanvas character={selectedNpc} width={110} height={132} />
                <div style={{ flex: 1, fontSize: 13, lineHeight: 1.6 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <strong style={{ fontSize: 17 }}>
                      {selectedNpc.name}
                      {selectedNpc.courtesyName ? `（字${selectedNpc.courtesyName}）` : ""}
                    </strong>
                    <button
                      type="button"
                      className="ir-ink-btn"
                      onClick={() => setSelectedNpcId(null)}
                    >
                      返回建筑
                    </button>
                  </div>
                  <div style={{ color: "#8F221D", fontWeight: 600 }}>
                    {state.tracks[selectedNpc.track]?.name} ·{" "}
                    {selectedNpc.orgId ? state.organizations[selectedNpc.orgId]?.name : "散人"} · 好感{" "}
                    {selectedNpc.affinityToPlayer}
                  </div>
                  <div style={{ marginTop: 4 }}>
                    武力 {selectedNpc.stats.martial} / 统率 {selectedNpc.stats.command} / 智谋{" "}
                    {selectedNpc.stats.intellect} / 政治 {selectedNpc.stats.politics} / 魅力{" "}
                    {selectedNpc.stats.charm}
                  </div>
                  <div style={{ color: "#4E463D", marginTop: 4 }}>{selectedNpc.bio}</div>
                </div>
              </div>

              {selectedNpc.id !== state.playerCharId && (
                <div
                  className="ir-aged-card"
                  style={{ padding: 10, display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}
                >
                  {(() => {
                    const alreadyTalkedToday =
                      state.vars[`talked_day_${selectedNpc.id}`] === state.totalDays;
                    const lowStamina = (player?.health ?? 0) < 10;
                    return (
                      <SealStampButton
                        label={
                          alreadyTalkedToday
                            ? "今日已把盏"
                            : lowStamina
                            ? "把盏交谈 (体力不足)"
                            : "把盏交谈 (-8体)"
                        }
                        disabled={alreadyTalkedToday || lowStamina}
                        onClick={() => {
                          onMutateState((draft) => {
                            const res = talkToResident(draft, selectedNpc.id);
                            playCue(res.ok ? "wood_clack" : "alert");
                            setFeedbackMsg(
                              res.ok
                                ? `${res.text}（好感 +2 · 消耗体力 ${res.staminaCost}）`
                                : res.text
                            );
                            return res.ok ? res.text : null;
                          });
                        }}
                        testId="npc-talk-btn"
                      />
                    );
                  })()}

                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <select
                      className="ir-select"
                      value={giftSilverAmount}
                      onChange={(e) => setGiftSilverAmount(Number(e.target.value))}
                    >
                      <option value={50}>赠银 50 两</option>
                      <option value={100}>赠银 100 两</option>
                      <option value={200}>赠银 200 两</option>
                    </select>
                    <button
                      type="button"
                      className="ir-plaque-btn"
                      onClick={() => {
                        onMutateState((draft) => {
                          const res = giftResident(draft, selectedNpc.id, {
                            silver: giftSilverAmount,
                          });
                          playCue(res.ok ? "abacus" : "alert");
                          setFeedbackMsg(res.message);
                          return null;
                        });
                      }}
                      data-testid="npc-gift-silver-btn"
                    >
                      送银结交
                    </button>
                  </div>

                  {giftableItems.map((gi) => (
                    <button
                      key={gi.id}
                      type="button"
                      className="ir-ink-btn"
                      onClick={() => {
                        onMutateState((draft) => {
                          const res = giftResident(draft, selectedNpc.id, { itemId: gi.id });
                          playCue(res.ok ? "seal_stamp" : "alert");
                          setFeedbackMsg(res.message);
                          return null;
                        });
                      }}
                      data-testid={`npc-gift-item-${gi.id}`}
                    >
                      赠「{gi.name}」(余{gi.count})
                    </button>
                  ))}
                </div>
              )}

              {selectedNpc.id !== state.playerCharId && (
                <div
                  className="ir-aged-card"
                  style={{ padding: 10, display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}
                >
                  <button
                    type="button"
                    className="ir-ink-btn"
                    onClick={() => {
                      onMutateState((draft) => {
                        const res = scoutDebateTarget(draft, selectedNpc.id);
                        playCue(res.ok ? "wood_clack" : "alert");
                        setFeedbackMsg(
                          res.notes.length > 0
                            ? `探知破绽：${res.notes.join(" ")}`
                            : "未能探出更多破绽。"
                        );
                        return null;
                      });
                    }}
                    data-testid="npc-scout-btn"
                  >
                    打探破绽
                  </button>

                  <select
                    className="ir-select"
                    value={debateStakes}
                    onChange={(e) => setDebateStakes(e.target.value)}
                    data-testid="npc-debate-stakes-select"
                  >
                    <option value="纵横论道">纵横论道</option>
                    <option value="游说登庸">游说登庸 (招揽入伙)</option>
                    <option value="共结盟好">共结盟好 (升好感缔盟)</option>
                  </select>

                  <SealStampButton
                    label="游说 / 舌战"
                    onClick={() => {
                      onMutateState((draft) => {
                        startDebate(
                          draft,
                          {
                            targetCharId: selectedNpc.id,
                            topicKey: "city_persuasion",
                            stakes: debateStakes,
                          },
                          null,
                          undefined,
                          defaultNarrativeProvider
                        );
                        return null;
                      });
                    }}
                    testId="npc-debate-btn"
                  />

                  {getCachedLeverage(selectedNpc.id).map((lev) => (
                    <span
                      key={lev}
                      className="ir-badge"
                      style={{ color: "#8F221D", borderColor: "#B8312A" }}
                    >
                      破绽：{LEVERAGE_LABEL_CN[lev] ?? lev}
                    </span>
                  ))}
                </div>
              )}

              {selectedNpc.id !== state.playerCharId && (
                <div
                  className="ir-aged-card"
                  style={{ padding: 10, display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}
                >
                  <SealStampButton
                    label="7×5 切磋较量"
                    onClick={() => {
                      onMutateState((draft) => {
                        startDuel(
                          draft,
                          {
                            enemyCharIds: [selectedNpc.id],
                            mode: "duel",
                            locationId: location.id,
                          },
                          null,
                          undefined,
                          defaultNarrativeProvider
                        );
                        playCue("blade_clash");
                        return null;
                      });
                    }}
                    testId="npc-duel-btn"
                  />
                  <button
                    type="button"
                    className="ir-plaque-btn"
                    style={{ borderColor: "#B8312A" }}
                    onClick={() => {
                      onMutateState((draft) => {
                        startDuel(
                          draft,
                          {
                            enemyCharIds: [selectedNpc.id],
                            mode: "night_raid",
                            locationId: location.id,
                          },
                          null,
                          undefined,
                          defaultNarrativeProvider
                        );
                        playCue("blade_clash");
                        return null;
                      });
                    }}
                    data-testid="npc-assassinate-btn"
                  >
                    夜袭刺杀 (7×5)
                  </button>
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
                      察看恩怨图谱
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : selectedHotspot === "gov" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }} data-testid="hotspot-panel-gov">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                <h3 style={{ margin: 0, fontSize: 16 }}>
                  {hotspots.find((h) => h.id === "gov")?.label} · 地方军政总览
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
                    月朔评定 / 职阶委任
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
                    内政全卷
                  </button>
                </div>
              </div>
              <p style={{ margin: 0, fontSize: 13, lineHeight: 1.6, color: "#4E463D" }}>
                {location.description}
              </p>
              <div className="ir-aged-card" style={{ padding: 10, fontSize: 13, display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                <span>守御主官：{ruler?.name ?? "暂无"}</span>
                <span>归属势力：{ownerOrg?.name ?? "在野中立"}</span>
                <span>城内人口：{location.population.toLocaleString()}</span>
                <span>府库银两：{location.treasury}</span>
                <span>常备守军：{location.totalGarrison}</span>
                <span>地方特产：{location.specialtyGoods.map((id) => state.items[id]?.name ?? id).join("、")}</span>
                {(state.delegationPolicies[location.id] ?? location.delegationPolicy) && (
                  <span style={{ gridColumn: "1 / -1", color: "#8F221D", fontWeight: 700 }}>
                    当前委任方针：
                    {POLICY_LABEL_CN[(state.delegationPolicies[location.id] ?? location.delegationPolicy)!]}
                  </span>
                )}
              </div>
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <SealStampButton
                  label="征募乡勇 (+200 守军)"
                  onClick={() => {
                    onMutateState((draft) => {
                      const n = conscriptTroops(draft, location.id, 200);
                      if (n > 0) {
                        playCue("war_drum");
                        setFeedbackMsg(`于${location.name}新募兵丁 ${n} 人。`);
                      } else {
                        playCue("alert");
                        setFeedbackMsg("兵额已满或丁口不足，暂不可征募。");
                      }
                      return null;
                    });
                  }}
                  testId="gov-conscript-btn"
                />
                {DOMESTIC_QUICK_BUTTONS.map((btn) => (
                  <button
                    key={btn.kind}
                    type="button"
                    className="ir-plaque-btn"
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
                    {btn.label} ({btn.cost}两)
                  </button>
                ))}
              </div>

              {onLaunchBattle && hostileLocationTargets.length > 0 && (
                <div
                  className="ir-aged-card"
                  style={{
                    padding: "8px 10px",
                    display: "flex",
                    flexWrap: "wrap",
                    gap: 8,
                    alignItems: "center",
                  }}
                >
                  <strong style={{ fontSize: 13 }}>出兵征伐 (14×10 战阵)：</strong>
                  <select
                    className="ir-select"
                    value={effectiveBattleTargetLocId}
                    onChange={(e) => setBattleTargetLocId(e.target.value)}
                    data-testid="gov-battle-target-select"
                  >
                    {hostileLocationTargets.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}（{t.ownerOrgId ? state.organizations[t.ownerOrgId]?.name : "中立"} · 守军{t.totalGarrison}）
                      </option>
                    ))}
                  </select>
                  <SealStampButton
                    label="点将出师"
                    disabled={!effectiveBattleTargetLocId}
                    onClick={() => {
                      const target = state.locations[effectiveBattleTargetLocId];
                      if (!target) return;
                      const isSiege =
                        target.type === "city" ||
                        target.type === "pass" ||
                        target.type === "stronghold";
                      onLaunchBattle(target.id, isSiege);
                    }}
                    testId="gov-launch-battle-btn"
                  />
                </div>
              )}
            </div>
          ) : selectedHotspot === "tavern" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }} data-testid="hotspot-panel-tavern">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <h3 style={{ margin: 0, fontSize: 16 }}>酒楼 · 本境风闻与九州邸报</h3>
                <div style={{ display: "flex", gap: 8 }}>
                  <button
                    type="button"
                    className="ir-ink-btn"
                    onClick={() => {
                      playCue("wine_cup");
                      setFeedbackMsg("小二筛来一壶陈年杜康，满堂豪客谈笑生风。");
                    }}
                  >
                    沽酒小酌
                  </button>
                  <button
                    type="button"
                    className="ir-plaque-btn"
                    onClick={onOpenFullGazette}
                  >
                    展开全卷邸报
                  </button>
                </div>
              </div>

              {/* Tavern Pre-debate Intel Gathering */}
              {scoutCandidates.length > 0 && (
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
                    <span style={{ fontSize: 13, fontWeight: 700 }}>市井探闻 · 打探人物底细：</span>
                    <select
                      className="ir-select"
                      value={effectiveScoutTargetId}
                      onChange={(e) => setScoutTargetId(e.target.value)}
                      data-testid="tavern-scout-select"
                    >
                      {scoutCandidates.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}（{state.organizations[c.orgId ?? ""]?.name ?? "散人"}）
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="ir-plaque-btn"
                      disabled={!effectiveScoutTargetId}
                      onClick={() => {
                        onMutateState((draft) => {
                          const res = scoutDebateTarget(draft, effectiveScoutTargetId);
                          playCue(res.ok ? "wine_cup" : "alert");
                          setTavernIntelNotes(res.notes);
                          setFeedbackMsg(
                            res.notes.length > 0
                              ? `酒楼听风得悉：${res.notes.join(" ")}`
                              : "暂无额外风声。"
                          );
                          return null;
                        });
                      }}
                      data-testid="tavern-scout-btn"
                    >
                      打探舌战破绽
                    </button>
                  </div>
                  {tavernIntelNotes.length > 0 && (
                    <div style={{ fontSize: 12, color: "#8F221D", lineHeight: 1.5 }} data-testid="tavern-intel-notes">
                      {tavernIntelNotes.map((n, idx) => (
                        <div key={idx}>• {n}</div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {localGazette.length === 0 ? (
                <div className="ir-aged-card" style={{ padding: 12, fontSize: 13 }}>
                  掌柜擦拭酒案道：「眼下四方尚算平静，待月朔驿使抵埠，便有新消息传出。」
                </div>
              ) : (
                localGazette.slice(0, 6).map((g) => (
                  <div key={g.id} className="ir-aged-card" style={{ padding: "8px 10px", fontSize: 13 }}>
                    <span style={{ color: "#5B5146", marginRight: 8 }}>
                      [{g.year}年{g.month}月]
                    </span>
                    {g.text}
                  </div>
                ))
              )}
            </div>
          ) : selectedHotspot === "market" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }} data-testid="hotspot-panel-market">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                <h3 style={{ margin: 0, fontSize: 16 }}>市集 · 奇货盐茶行市</h3>
                <SealStampButton
                  label="跨省比价 · 派遣商队"
                  onClick={() => onOpenMarketModal("trade")}
                  testId="market-open-modal-btn"
                />
              </div>
              <table className="ir-table">
                <thead>
                  <tr>
                    <th>货物</th>
                    <th>行市(两)</th>
                    <th>存货</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {marketEntries.map((row) => (
                    <tr key={row.itemId}>
                      <td>{row.def?.name ?? row.itemId}</td>
                      <td>{row.price}</td>
                      <td>{row.stock}</td>
                      <td style={{ display: "flex", gap: 6 }}>
                        <button
                          type="button"
                          className="ir-ink-btn"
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
                          购入
                        </button>
                        <button
                          type="button"
                          className="ir-ink-btn"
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
                          售出
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : selectedHotspot === "dojo" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }} data-testid="hotspot-panel-dojo">
              <h3 style={{ margin: 0, fontSize: 16 }}>
                {hotspots.find((h) => h.id === "dojo")?.label} · 习武参悟
              </h3>
              <div className="ir-aged-card" style={{ padding: 10, fontSize: 13 }}>
                <div>
                  当前武力：<strong>{player?.stats.martial ?? 0}</strong> · 武艺阶位：
                  <strong>{player?.arts.combat ?? 1} 阶</strong>（修习进度{" "}
                  {player?.artXp?.combat ?? 0}/100）
                </div>
                <div style={{ marginTop: 6 }}>
                  已修内功：
                  {(player?.innerArts ?? []).map((id) => state.innerArts[id]?.name ?? id).join("、") ||
                    "无"}
                </div>
                <div style={{ marginTop: 4 }}>
                  已习招式：
                  {(player?.martialCards ?? [])
                    .map((id) => state.martialCards[id]?.name ?? id)
                    .join("、") || "无"}
                </div>
                {location.sectManuals && location.sectManuals.length > 0 && (
                  <div style={{ marginTop: 4, color: "#8F221D" }}>
                    镇派秘藏：{location.sectManuals.map((id) => state.items[id]?.name ?? id).join("、")}
                  </div>
                )}
              </div>
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
                <SealStampButton
                  label="演武练剑 (+35 武艺经验 / +1 武力)"
                  onClick={() => {
                    onMutateState((draft) => {
                      const res = trainCombat(draft);
                      playCue("blade_clash");
                      setFeedbackMsg(
                        `苦练一番！武艺 ${res.combatRank}阶，武力升至 ${res.martialStat}。`
                      );
                      return null;
                    });
                  }}
                  testId="dojo-train-btn"
                />

                {scoutCandidates.length > 0 && (
                  <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                    <select
                      className="ir-select"
                      value={effectiveDojoOpponentId}
                      onChange={(e) => setDojoOpponentId(e.target.value)}
                      data-testid="dojo-sparring-select"
                    >
                      {scoutCandidates.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}（武{c.stats.martial}）
                        </option>
                      ))}
                    </select>
                    <SealStampButton
                      label="7×5 擂台切磋"
                      disabled={!effectiveDojoOpponentId}
                      onClick={() => {
                        if (!effectiveDojoOpponentId) return;
                        onMutateState((draft) => {
                          startDuel(
                            draft,
                            {
                              enemyCharIds: [effectiveDojoOpponentId],
                              mode: "duel",
                              locationId: location.id,
                            },
                            null,
                            undefined,
                            defaultNarrativeProvider
                          );
                          playCue("blade_clash");
                          return null;
                        });
                      }}
                      testId="dojo-sparring-btn"
                    />
                  </div>
                )}
              </div>
            </div>
          ) : selectedHotspot === "blacksmith" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }} data-testid="hotspot-panel-blacksmith">
              <h3 style={{ margin: 0, fontSize: 16 }}>铁匠铺 · 神兵名驹</h3>
              <table className="ir-table">
                <thead>
                  <tr>
                    <th>器物</th>
                    <th>品阶</th>
                    <th>价银</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {smithItems.map((it) => {
                    const owned = player?.treasures.includes(it.id) ?? false;
                    const equipped =
                      player?.equippedWeaponId === it.id ||
                      player?.equippedArmorId === it.id ||
                      player?.equippedSteedId === it.id;
                    return (
                      <tr key={it.id}>
                        <td>
                          <strong>{it.name}</strong>
                          <div style={{ fontSize: 11, color: "#5B5146" }}>{it.description}</div>
                        </td>
                        <td>{it.tier}品</td>
                        <td>{it.basePrice}两</td>
                        <td>
                          {equipped ? (
                            <span className="ir-badge" style={{ color: "#B8312A" }}>
                              已佩挂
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
                              佩挂
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="ir-ink-btn"
                              onClick={() => {
                                onMutateState((draft) => {
                                  const res = visitBlacksmith(draft, "buy", it.id);
                                  playCue(res.ok ? "abacus" : "alert");
                                  setFeedbackMsg(res.message);
                                  return null;
                                });
                              }}
                            >
                              购置
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            /* home */
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }} data-testid="hotspot-panel-home">
              <h3 style={{ margin: 0, fontSize: 16 }}>
                {hotspots.find((h) => h.id === "home")?.label} · 休养整备
              </h3>
              <div className="ir-aged-card" style={{ padding: 10, fontSize: 13, lineHeight: 1.65 }}>
                <div>
                  当前体力：{player?.health ?? 0}/{player?.maxHealth ?? 100}
                </div>
                <div>
                  佩兵：{player?.equippedWeaponId ? state.items[player.equippedWeaponId]?.name : "未佩"} ·
                  护甲：{player?.equippedArmorId ? state.items[player.equippedArmorId]?.name : "常服"} ·
                  坐骑：{player?.equippedSteedId ? state.items[player.equippedSteedId]?.name : "步行"}
                </div>
                <div>
                  随身行囊：
                  {(player?.treasures ?? []).length > 0
                    ? player!.treasures.map((id) => state.items[id]?.name ?? id).join("、")
                    : "空无长物"}
                </div>
              </div>
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                <SealStampButton
                  label="休养生息 (+25 体力 · 推进1日)"
                  onClick={() => {
                    onMutateState((draft) => {
                      const res = restAtHome(draft);
                      setFeedbackMsg(`歇息一夜，体力恢复 ${res.healed} 点（当前 ${res.health}）。`);
                      return null;
                    });
                    onAdvanceOneDay();
                  }}
                  testId="home-rest-btn"
                />
                <button
                  type="button"
                  className="ir-plaque-btn"
                  onClick={onOpenSaveLoad}
                  data-testid="home-saveload-btn"
                >
                  档卷存读 / 导出列传
                </button>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
