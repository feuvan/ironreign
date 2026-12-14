import React, { useMemo, useState } from "react";
import { playCue } from "../../audio/pentatonicSynth";
import { useTranslation } from "../../i18n";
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

const DOMESTIC_ACTION_SPECS: Array<{
  kind: DomesticActionKind;
  cost: number;
}> = [
  { kind: "reclaim_land", cost: 200 },
  { kind: "promote_commerce", cost: 240 },
  { kind: "fortify_wall", cost: 280 },
  { kind: "patrol_order", cost: 150 },
];

export const MarketModal: React.FC<MarketModalProps> = ({
  state,
  simHooks,
  initialTab = "trade",
  initialLocationId,
  onMutateState,
  onClose,
}) => {
  const { t } = useTranslation("city");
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
              {t("market.title", { location: originLoc.name })}
            </h2>
            <span className="ir-badge">
              {t("market.wealthBadge", { wealth: player.wealth })}
            </span>
            {hasPermit && (
              <span className="ir-badge" style={{ color: "#f2cf84", borderColor: "#e6b85c" }}>
                {t("market.permitBadge")}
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
            {t("market.closeBtn")}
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
              {t("market.tabTrade")}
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
              {t("market.tabDomestic")}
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
                      {t("market.arbitrageTitle")}
                    </strong>
                    <span style={{ fontSize: 11.5, color: "#5B5146" }}>
                      {t("market.arbitrageHint")}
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
                              t("market.arbitrageFeedback", {
                                item: r.itemName,
                                dest: r.destName,
                                qty: affordableQty,
                                profit: r.unitProfit,
                              })
                            );
                          }}
                          data-testid={`arbitrage-route-${idx}`}
                        >
                          <div style={{ display: "flex", justifyContent: "space-between", width: "100%" }}>
                            <strong style={{ fontSize: 13, color: "#1d1813" }}>
                              {r.itemName} → {r.destName}
                            </strong>
                            <span style={{ fontSize: 12.5, fontWeight: 800, color: "#2d6b47" }}>
                              {t("market.arbitrageUnitProfit", { profit: r.unitProfit })}
                            </span>
                          </div>
                          <div style={{ fontSize: 11, color: "#5B5146" }}>
                            {t("market.arbitrageDetail", {
                              region: r.regionName,
                              buy: r.buyPrice,
                              sell: r.sellPrice,
                              stock: r.stock,
                              distance: r.distance,
                            })}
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
                    {t("market.destLabel")}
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
                        {t("market.destOption", {
                          region: state.regions[loc.regionId]?.name ?? loc.regionId,
                          name: loc.name,
                          specialties:
                            loc.specialtyGoods
                              .map((id) => state.items[id]?.name ?? id)
                              .join(t("shared.listSeparator")) || t("market.destSpecialtyRegular"),
                        })}
                      </option>
                    ))}
                  </select>
                </div>
                <div style={{ fontSize: 12, color: "#4E463D" }}>
                  {marketRows[0]?.estimate?.routeExists
                    ? t("market.routeOpen", { distance: marketRows[0]?.estimate?.distance ?? 0 })
                    : t("market.routeBlocked")}
                </div>
              </div>

              {/* Regional Price Comparison & Buy/Sell + Caravan Load Table */}
              <div style={{ overflowX: "auto" }}>
                <table className="ir-table" data-testid="market-price-table">
                  <thead>
                    <tr>
                      <th>{t("market.colItem")}</th>
                      <th>{t("market.colLocalPrice")}</th>
                      <th>{t("market.colStock")}</th>
                      <th>{t("market.colOwned")}</th>
                      <th>{t("market.colDestPrice")}</th>
                      <th>{t("market.colUnitProfit")}</th>
                      <th>{t("market.colLocalTrade")}</th>
                      <th>{t("market.colCaravanLoad")}</th>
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
                                {t("market.localSpecialtyBadge")}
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
                                {t("market.buy1Btn")}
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
                                {t("market.sell1Btn")}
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
                  {t("market.caravanUnitsLabel")}
                  <strong>{caravanSummary.totalUnits}</strong>
                  {t("market.caravanUnitsUnit")}
                  <strong>{caravanSummary.totalCost}</strong>
                  {t("market.caravanCostUnit")}
                  <strong
                    style={{
                      color: caravanSummary.totalProfit >= 0 ? "#4B6D5B" : "#B8312A",
                    }}
                  >
                    {caravanSummary.totalProfit >= 0
                      ? `+${caravanSummary.totalProfit}`
                      : caravanSummary.totalProfit}
                    {t("market.caravanProfitUnit")}
                  </strong>
                </div>
                <SealStampButton
                  label={t("market.dispatchBtn")}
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
                    {t("market.activeCaravansHeading", { count: activeCaravans.length })}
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
                    {t("market.domesticLocLabel")}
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
                        {t("market.domesticLocOption", {
                          name: loc.name,
                          region: state.regions[loc.regionId]?.name ?? loc.regionId,
                        })}
                      </option>
                    ))}
                  </select>
                </div>
                <div style={{ fontSize: 12, color: "#4E463D" }}>
                  {t("market.domesticStats", {
                    population: domesticLoc.population.toLocaleString(),
                    prosperity: domesticLoc.prosperity,
                    order: domesticLoc.order,
                    treasury: domesticLoc.treasury,
                    granary: domesticLoc.granary,
                    garrison: domesticLoc.totalGarrison,
                  })}
                </div>
              </div>

              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))",
                  gap: 10,
                }}
              >
                {DOMESTIC_ACTION_SPECS.map((act) => {
                  const title = t(`shared.domesticActions.${act.kind}.title`);
                  const desc = t(`shared.domesticActions.${act.kind}.desc`);
                  return (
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
                          <strong style={{ fontSize: 15 }}>{title}</strong>
                          <span className="ir-badge">
                            {t("market.domesticCostBadge", { cost: act.cost })}
                          </span>
                        </div>
                        <div style={{ fontSize: 12, color: "#4E463D", marginTop: 6, lineHeight: 1.5 }}>
                          {desc}
                        </div>
                      </div>
                      <SealStampButton
                        label={t("market.domesticExecuteBtn", { title })}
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
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
