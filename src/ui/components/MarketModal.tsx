import React, { useMemo, useState } from "react";
import { playCue } from "../../audio/pentatonicSynth";
import { hasTradePermit } from "../../sim/career";
import {
  calculateTradeProfit,
  dispatchCaravanSquad,
  executeDomesticAction,
  type DomesticActionKind,
} from "../../sim/economy";
import { defaultNarrativeProvider } from "../../sim/narrative";
import { buyMarketItem, sellMarketItem } from "../../sim/timeEngine";
import type { Location, SimHooks, WorldState } from "../../sim/types";
import { SealStampButton } from "./SealStampButton";

export interface MarketModalProps {
  state: WorldState;
  simHooks: SimHooks;
  initialTab?: "trade" | "domestic";
  initialLocationId?: string;
  onMutateState: (updater: (draft: WorldState) => string | null) => void;
  onClose: () => void;
}

const DOMESTIC_ACTIONS: Array<{
  kind: DomesticActionKind;
  title: string;
  cost: number;
  effectDesc: string;
}> = [
  {
    kind: "reclaim_land",
    title: "开垦屯田",
    cost: 200,
    effectDesc: "增仓粮、添编户丁口、稳步提升地方繁荣度。",
  },
  {
    kind: "promote_commerce",
    title: "兴办商市",
    cost: 240,
    effectDesc: "兴旺市井商贸、大幅提升繁荣度并充实地方商税。",
  },
  {
    kind: "fortify_wall",
    title: "修筑城垣",
    cost: 280,
    effectDesc: "加固城防、提升治安并增编城池守军。",
  },
  {
    kind: "patrol_order",
    title: "巡查治安",
    cost: 150,
    effectDesc: "巡缉四境肃清盗匪，大振治安并积累声望功勋。",
  },
];

export const MarketModal: React.FC<MarketModalProps> = ({
  state,
  simHooks,
  initialTab = "trade",
  initialLocationId,
  onMutateState,
  onClose,
}) => {
  const player = state.characters[state.playerCharId];
  const originLocId = initialLocationId ?? player?.locationId ?? "";
  const originLoc = state.locations[originLocId];

  const [activeTab, setActiveTab] = useState<"trade" | "domestic">(initialTab);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [feedbackError, setFeedbackError] = useState<boolean>(false);

  const otherLocations = useMemo(() => {
    return Object.values(state.locations)
      .filter((l) => l.id !== originLocId)
      .sort((a, b) => a.regionId.localeCompare(b.regionId) || a.name.localeCompare(b.name));
  }, [state.locations, originLocId]);

  const [destLocId, setDestLocId] = useState<string>(() => otherLocations[0]?.id ?? "");
  const [caravanQtys, setCaravanQtys] = useState<Record<string, number>>({});

  const controllableLocations = useMemo(() => {
    const owned = Object.values(state.locations).filter(
      (l) => player?.orgId && l.ownerOrgId === player.orgId
    );
    if (originLoc && !owned.some((l) => l.id === originLoc.id)) {
      return [originLoc, ...owned];
    }
    return owned.length > 0 ? owned : originLoc ? [originLoc] : [];
  }, [state.locations, player?.orgId, originLoc]);

  const [domesticLocId, setDomesticLocId] = useState<string>(originLocId);

  // Compute Top 3 most profitable reachable arbitrage trade routes from originLoc
  const topArbitrageRoutes = useMemo(() => {
    if (!player || !originLoc) return [];
    const routes: Array<{
      destId: string;
      destName: string;
      regionName: string;
      itemId: string;
      itemName: string;
      buyPrice: number;
      sellPrice: number;
      unitProfit: number;
      stock: number;
      distance: number;
    }> = [];

    const itemIds = Object.keys(originLoc.marketPrices).filter(
      (id) => (originLoc.marketStock[id] ?? 0) > 0
    );
    for (const loc of otherLocations) {
      for (const itemId of itemIds) {
        const est = calculateTradeProfit(state, originLoc.id, loc.id, itemId, 1, player.id);
        if (est.routeExists && est.netProfit > 0) {
          routes.push({
            destId: loc.id,
            destName: loc.name,
            regionName: state.regions[loc.regionId]?.name ?? loc.regionId,
            itemId,
            itemName: state.items[itemId]?.name ?? itemId,
            buyPrice: originLoc.marketPrices[itemId] ?? state.items[itemId]?.basePrice ?? 50,
            sellPrice: est.sellUnitPrice,
            unitProfit: est.netProfit,
            stock: originLoc.marketStock[itemId] ?? 0,
            distance: est.distance,
          });
        }
      }
    }

    return routes
      .sort((a, b) => b.unitProfit - a.unitProfit || a.distance - b.distance)
      .slice(0, 3);
  }, [state, originLoc, otherLocations, player]);

  const caravanSummary = useMemo(() => {
    let totalCost = 0;
    let totalProfit = 0;
    let totalUnits = 0;
    let routeExists = true;
    let distance = 0;

    if (!player || !originLoc) {
      return { totalCost, totalProfit, totalUnits, routeExists: false, distance: 0 };
    }

    for (const [itemId, qty] of Object.entries(caravanQtys)) {
      if (!qty || qty <= 0) continue;
      const est = calculateTradeProfit(state, originLoc.id, destLocId, itemId, qty, player.id);
      totalCost += est.totalCost;
      totalProfit += est.netProfit;
      totalUnits += qty;
      routeExists = routeExists && est.routeExists;
      distance = est.distance;
    }

    return { totalCost, totalProfit, totalUnits, routeExists, distance };
  }, [caravanQtys, state, originLoc, destLocId, player]);

  if (!player || !originLoc) return null;

  const hasPermit = hasTradePermit(state, player.id);

  const itemCountInBag = (itemId: string) =>
    player.treasures.filter((id) => id === itemId).length;

  const marketRows = Object.keys(originLoc.marketPrices)
    .map((itemId) => {
      const def = state.items[itemId];
      const stock = originLoc.marketStock[itemId] ?? 0;
      const buyPrice = originLoc.marketPrices[itemId] ?? def?.basePrice ?? 50;
      const estimate = destLocId
        ? calculateTradeProfit(state, originLoc.id, destLocId, itemId, 1, player.id)
        : null;
      return {
        itemId,
        name: def?.name ?? itemId,
        kind: def?.kind ?? "specialty",
        stock,
        buyPrice,
        owned: itemCountInBag(itemId),
        estimate,
      };
    })
    .sort((a, b) => (b.estimate?.netProfit ?? 0) - (a.estimate?.netProfit ?? 0));

  const activeCaravans = Object.values(state.squads).filter(
    (s) =>
      s.kind === "caravan" &&
      (s.ownerCharId === player.id || (player.orgId && s.orgId === player.orgId))
  );

  const domesticLoc: Location = state.locations[domesticLocId] ?? originLoc;

  return (
    <div
      className="ir-modal-backdrop"
      role="dialog"
      aria-modal="true"
      data-testid="market-modal"
    >
      <div
        className="ir-woodblock-panel ir-modal-card"
        style={{ width: "min(980px, 96vw)", maxHeight: "90vh" }}
      >
        <div className="ir-modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <h2 className="ir-modal-title">
              九州行商与内政治理 · {originLoc.name}
            </h2>
            <span className="ir-badge">私财 {player.wealth} 两</span>
            {hasPermit && (
              <span className="ir-badge" style={{ color: "#f2cf84", borderColor: "#e6b85c" }}>
                持商牒通关 (+8% 售利)
              </span>
            )}
          </div>
          <button
            type="button"
            className="ir-ink-btn"
            onClick={() => {
              playCue("wood_clack");
              onClose();
            }}
            data-testid="market-close-btn"
          >
            闭市退席
          </button>
        </div>

        <div
          className="ir-modal-body"
          style={{ display: "flex", flexDirection: "column", gap: 12 }}
        >
          {/* Tab Strip */}
          <div style={{ display: "flex", gap: 8, borderBottom: "1px solid rgba(43,37,31,0.25)", paddingBottom: 8 }}>
            <button
              type="button"
              className={`ir-plaque-btn ${activeTab === "trade" ? "active" : ""}`}
              onClick={() => {
                playCue("wood_clack");
                setActiveTab("trade");
              }}
              data-testid="market-tab-trade"
            >
              跨省行商 · 商队比价
            </button>
            <button
              type="button"
              className={`ir-plaque-btn ${activeTab === "domestic" ? "active" : ""}`}
              onClick={() => {
                playCue("wood_clack");
                setActiveTab("domestic");
              }}
              data-testid="market-tab-domestic"
            >
              地方内政 · 治境安民
            </button>
          </div>

          {feedback && (
            <div
              className={feedbackError ? "ir-error-banner" : "ir-aged-card"}
              style={
                feedbackError
                  ? undefined
                  : {
                      padding: "8px 12px",
                      borderColor: "#4B6D5B",
                      color: "#2D4C3E",
                      fontSize: 13,
                      fontWeight: 600,
                    }
              }
              data-testid="market-feedback"
            >
              {feedback}
            </div>
          )}

          {activeTab === "trade" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              {/* Top 3 Profitable Arbitrage Trade Routes Finder */}
              {topArbitrageRoutes.length > 0 && (
                <div
                  className="ir-aged-card"
                  style={{ padding: "10px 12px", display: "flex", flexDirection: "column", gap: 8 }}
                  data-testid="market-arbitrage-panel"
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <strong style={{ fontSize: 13, color: "#8F221D" }}>
                      ★ 牙行急报 · 本埠最佳套利商路（官道直达）
                    </strong>
                    <span style={{ fontSize: 11.5, color: "#5B5146" }}>
                      点选即自动锁定目的埠并按财力装车
                    </span>
                  </div>
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                      gap: 8,
                    }}
                  >
                    {topArbitrageRoutes.map((r, idx) => {
                      const affordableQty = Math.max(
                        1,
                        Math.min(
                          r.stock,
                          10,
                          Math.floor((player.wealth * 0.7) / Math.max(1, r.buyPrice))
                        )
                      );
                      return (
                        <button
                          key={`${r.destId}_${r.itemId}`}
                          type="button"
                          className="ir-ink-btn"
                          style={{
                            flexDirection: "column",
                            alignItems: "flex-start",
                            padding: "8px 10px",
                            textAlign: "left",
                            gap: 3,
                            background: destLocId === r.destId && (caravanQtys[r.itemId] ?? 0) > 0
                              ? "#efe1c6"
                              : "#f7f0e2",
                            borderColor: idx === 0 ? "#b8312a" : "rgba(110,88,58,0.45)",
                          }}
                          onClick={() => {
                            playCue("abacus");
                            setDestLocId(r.destId);
                            setCaravanQtys({ [r.itemId]: affordableQty });
                            setFeedbackError(false);
                            setFeedback(
                              `已选定「${r.itemName} → ${r.destName}」并预装 ${affordableQty} 件（单件净利 +${r.unitProfit} 两），点下方「发遣商队启程」即可发车！`
                            );
                          }}
                          data-testid={`arbitrage-route-${idx}`}
                        >
                          <div style={{ display: "flex", justifyContent: "space-between", width: "100%" }}>
                            <strong style={{ fontSize: 13, color: "#1d1813" }}>
                              {r.itemName} → {r.destName}
                            </strong>
                            <span style={{ fontSize: 12.5, fontWeight: 800, color: "#2d6b47" }}>
                              +{r.unitProfit}两/件
                            </span>
                          </div>
                          <div style={{ fontSize: 11, color: "#5B5146" }}>
                            {r.regionName} · 买{r.buyPrice} → 售{r.sellPrice} · 存{r.stock} · 程{r.distance}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Destination Selector */}
              <div
                className="ir-aged-card"
                style={{
                  padding: "10px 12px",
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <label htmlFor="caravan-dest-select" style={{ fontSize: 13, fontWeight: 700 }}>
                    远途比价 / 商队目的埠：
                  </label>
                  <select
                    id="caravan-dest-select"
                    className="ir-select"
                    value={destLocId}
                    onChange={(e) => {
                      playCue("wood_clack");
                      setDestLocId(e.target.value);
                    }}
                    data-testid="market-dest-select"
                  >
                    {otherLocations.map((loc) => (
                      <option key={loc.id} value={loc.id}>
                        [{state.regions[loc.regionId]?.name ?? loc.regionId}] {loc.name}（特产：
                        {loc.specialtyGoods.map((id) => state.items[id]?.name ?? id).join("、") || "常规"}）
                      </option>
                    ))}
                  </select>
                </div>
                <div style={{ fontSize: 12, color: "#4E463D" }}>
                  {marketRows[0]?.estimate?.routeExists
                    ? `官道通畅 · 路程 ${marketRows[0]?.estimate?.distance ?? 0}`
                    : "⚠ 官道受阻或关津未通（商队无法走密径）"}
                </div>
              </div>

              {/* Regional Price Comparison & Buy/Sell + Caravan Load Table */}
              <div style={{ overflowX: "auto" }}>
                <table className="ir-table" data-testid="market-price-table">
                  <thead>
                    <tr>
                      <th>货物名目</th>
                      <th>本地价(两)</th>
                      <th>存货</th>
                      <th>随身</th>
                      <th>目的埠估售(两)</th>
                      <th>单件净利</th>
                      <th>本地买卖</th>
                      <th>商队装车</th>
                    </tr>
                  </thead>
                  <tbody>
                    {marketRows.map((row) => {
                      const unitProfit = row.estimate?.netProfit ?? 0;
                      const sellPrice = row.estimate?.sellUnitPrice ?? 0;
                      const loadQty = caravanQtys[row.itemId] ?? 0;
                      return (
                        <tr key={row.itemId}>
                          <td>
                            <strong>{row.name}</strong>
                            {originLoc.specialtyGoods.includes(row.itemId) && (
                              <span className="ir-badge" style={{ marginLeft: 6, color: "#4B6D5B" }}>
                                本地特产
                              </span>
                            )}
                          </td>
                          <td>{row.buyPrice}</td>
                          <td>{row.stock}</td>
                          <td>{row.owned}</td>
                          <td>{sellPrice}</td>
                          <td
                            style={{
                              fontWeight: 700,
                              color: unitProfit > 0 ? "#4B6D5B" : unitProfit < 0 ? "#B8312A" : "#4E463D",
                            }}
                          >
                            {unitProfit >= 0 ? `+${unitProfit}` : unitProfit}
                          </td>
                          <td>
                            <div style={{ display: "flex", gap: 4 }}>
                              <button
                                type="button"
                                className="ir-ink-btn"
                                style={{ padding: "2px 7px", fontSize: 12 }}
                                disabled={row.stock < 1}
                                onClick={() => {
                                  onMutateState((draft) => {
                                    const res = buyMarketItem(draft, row.itemId, 1);
                                    playCue(res.ok ? "abacus" : "alert");
                                    setFeedbackError(!res.ok);
                                    setFeedback(res.message);
                                    return null;
                                  });
                                }}
                              >
                                买1
                              </button>
                              <button
                                type="button"
                                className="ir-ink-btn"
                                style={{ padding: "2px 7px", fontSize: 12 }}
                                disabled={row.owned < 1}
                                onClick={() => {
                                  onMutateState((draft) => {
                                    const res = sellMarketItem(draft, row.itemId, 1);
                                    playCue(res.ok ? "abacus" : "alert");
                                    setFeedbackError(!res.ok);
                                    setFeedback(res.message);
                                    return null;
                                  });
                                }}
                              >
                                卖1
                              </button>
                            </div>
                          </td>
                          <td>
                            <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                              <input
                                type="number"
                                min={0}
                                max={row.stock}
                                value={loadQty}
                                onChange={(e) => {
                                  const v = Math.max(
                                    0,
                                    Math.min(row.stock, Math.floor(Number(e.target.value) || 0))
                                  );
                                  setCaravanQtys((prev) => ({ ...prev, [row.itemId]: v }));
                                }}
                                className="ir-input"
                                style={{ width: 62, padding: "3px 6px" }}
                                data-testid={`caravan-qty-${row.itemId}`}
                              />
                              <button
                                type="button"
                                className="ir-ink-btn"
                                style={{ padding: "2px 6px", fontSize: 11 }}
                                onClick={() =>
                                  setCaravanQtys((prev) => ({
                                    ...prev,
                                    [row.itemId]: Math.min(row.stock, (prev[row.itemId] ?? 0) + 5),
                                  }))
                                }
                              >
                                +5
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Dispatch Caravan Footer */}
              <div
                className="ir-aged-card"
                style={{
                  padding: "10px 14px",
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                }}
              >
                <div style={{ fontSize: 13 }}>
                  已选货载：<strong>{caravanSummary.totalUnits}</strong> 件 · 预估本银：
                  <strong>{caravanSummary.totalCost}</strong> 两 · 预计净利：
                  <strong
                    style={{
                      color: caravanSummary.totalProfit >= 0 ? "#4B6D5B" : "#B8312A",
                    }}
                  >
                    {caravanSummary.totalProfit >= 0
                      ? `+${caravanSummary.totalProfit}`
                      : caravanSummary.totalProfit}{" "}
                    两
                  </strong>
                </div>
                <SealStampButton
                  label="发遣商队启程"
                  disabled={caravanSummary.totalUnits <= 0}
                  onClick={() => {
                    onMutateState((draft) => {
                      const res = dispatchCaravanSquad(
                        draft,
                        draft.playerCharId,
                        originLoc.id,
                        destLocId,
                        caravanQtys,
                        { usePlayerWealth: true }
                      );
                      setFeedbackError(!res.ok);
                      setFeedback(res.message);
                      if (res.ok) {
                        playCue("abacus");
                        setCaravanQtys({});
                      } else {
                        playCue("alert");
                      }
                      return res.ok ? res.message : null;
                    });
                  }}
                  testId="market-dispatch-caravan-btn"
                />
              </div>

              {/* Active Caravans in Transit */}
              {activeCaravans.length > 0 && (
                <div className="ir-aged-card" style={{ padding: "8px 12px" }}>
                  <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 6 }}>
                    在途商队 ({activeCaravans.length})
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                    {activeCaravans.map((sq) => (
                      <span key={sq.id} className="ir-badge">
                        {sq.name ?? sq.id} → {state.locations[sq.destinationId]?.name ?? sq.destinationId}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            /* Domestic Administration Tab */
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div
                className="ir-aged-card"
                style={{
                  padding: "10px 14px",
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <label htmlFor="domestic-loc-select" style={{ fontSize: 13, fontWeight: 700 }}>
                    施政据点：
                  </label>
                  <select
                    id="domestic-loc-select"
                    className="ir-select"
                    value={domesticLoc.id}
                    onChange={(e) => setDomesticLocId(e.target.value)}
                    data-testid="domestic-loc-select"
                  >
                    {controllableLocations.map((loc) => (
                      <option key={loc.id} value={loc.id}>
                        {loc.name}（{state.regions[loc.regionId]?.name ?? loc.regionId}）
                      </option>
                    ))}
                  </select>
                </div>
                <div style={{ fontSize: 12, color: "#4E463D" }}>
                  人口 {domesticLoc.population.toLocaleString()} · 繁荣 {domesticLoc.prosperity} · 治安{" "}
                  {domesticLoc.order} · 府库 {domesticLoc.treasury}两 · 仓粮 {domesticLoc.granary} · 守军{" "}
                  {domesticLoc.totalGarrison}
                </div>
              </div>

              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))",
                  gap: 10,
                }}
              >
                {DOMESTIC_ACTIONS.map((act) => (
                  <div
                    key={act.kind}
                    className="ir-aged-card"
                    style={{
                      padding: 12,
                      display: "flex",
                      flexDirection: "column",
                      justifyContent: "space-between",
                      gap: 10,
                    }}
                  >
                    <div>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <strong style={{ fontSize: 15 }}>{act.title}</strong>
                        <span className="ir-badge">耗银 {act.cost} 两</span>
                      </div>
                      <div style={{ fontSize: 12, color: "#4E463D", marginTop: 6, lineHeight: 1.5 }}>
                        {act.effectDesc}
                      </div>
                    </div>
                    <SealStampButton
                      label={`施行「${act.title}」`}
                      onClick={() => {
                        let triggeredEvent = false;
                        onMutateState((draft) => {
                          const res = executeDomesticAction(
                            draft,
                            act.kind,
                            domesticLoc.id,
                            draft.playerCharId,
                            simHooks,
                            defaultNarrativeProvider
                          );
                          setFeedbackError(!res.ok);
                          setFeedback(res.message);
                          if (!res.ok) playCue("alert");
                          if (res.triggeredEventId || draft.pendingEvent) {
                            triggeredEvent = true;
                          }
                          return res.ok ? res.message : null;
                        });
                        if (triggeredEvent) {
                          onClose();
                        }
                      }}
                      testId={`domestic-action-${act.kind}`}
                    />
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
