import React, { useMemo, useState } from "react";
import { playCue } from "../../audio/pentatonicSynth";
import { useTranslation } from "../../i18n";
import { getBalanceConfig } from "../../sim/balanceConfig";
import { hasTradePermit } from "../../sim/career";
import {
  calculateTradeProfit,
  dispatchCaravanSquad,
  executeDomesticAction,
  getMaxActiveCaravans,
  getMonthlyRareCatalog,
  getRareCatalogItemPrice,
  getVisibleMarketLocationIds,
  purchaseRareCatalogItem,
  type DomesticActionKind,
} from "../../sim/economy";
import type { BalanceCodexTab } from "./BalanceCodexModal";
import { defaultNarrativeProvider } from "../../sim/narrative";
import {
  buyMarketItem,
  getCharacterDailyTravelSpeed,
  getEffectiveMarketSpotBuyPrice,
  sellMarketItem,
} from "../../sim/timeEngine";
import type { Location, SimHooks, WorldState } from "../../sim/types";
import { InkSelect } from "./InkSelect";
import { SealStampButton } from "./SealStampButton";

export interface MarketModalProps {
  state: WorldState;
  simHooks: SimHooks;
  initialTab?: "trade" | "domestic";
  initialLocationId?: string;
  onMutateState: (updater: (draft: WorldState) => string | null) => void;
  onOpenCodex?: (tab?: BalanceCodexTab) => void;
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
  onOpenCodex,
  onClose,
}) => {
  const { t } = useTranslation(["city", "map"]);
  const cfg = useMemo(() => getBalanceConfig(state), [state]);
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

  const visibleMarketSet = useMemo(
    () => new Set(getVisibleMarketLocationIds(state, player?.id)),
    [state, player?.id]
  );

  const [destLocId, setDestLocId] = useState<string>(
    () =>
      otherLocations.find((l) => visibleMarketSet.has(l.id))?.id ??
      otherLocations[0]?.id ??
      ""
  );
  const [caravanQtys, setCaravanQtys] = useState<Record<string, number>>({});
  const isDestIntelVisible = visibleMarketSet.has(destLocId);
  const visibleOtherCount = useMemo(
    () => otherLocations.filter((l) => visibleMarketSet.has(l.id)).length,
    [otherLocations, visibleMarketSet]
  );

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
      if (!visibleMarketSet.has(loc.id)) continue;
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
  }, [state, originLoc, otherLocations, player, visibleMarketSet]);

  const caravanSummary = useMemo(() => {
    let totalCost = 0;
    let totalProfit = 0;
    let totalUnits = 0;
    let totalEscortFee = 0;
    let routeExists = true;
    let distance = 0;

    if (!player || !originLoc) {
      return { totalCost, totalProfit, totalUnits, totalEscortFee, routeExists: false, distance: 0 };
    }

    for (const [itemId, qty] of Object.entries(caravanQtys)) {
      if (!qty || qty <= 0) continue;
      const est = calculateTradeProfit(state, originLoc.id, destLocId, itemId, qty, player.id);
      totalCost += est.totalCost;
      totalProfit += est.netProfit;
      totalUnits += qty;
      totalEscortFee += est.escortFee ?? 0;
      routeExists = routeExists && est.routeExists;
      distance = est.distance;
    }

    return { totalCost, totalProfit, totalUnits, totalEscortFee, routeExists, distance };
  }, [caravanQtys, state, originLoc, destLocId, player]);

  if (!player || !originLoc) return null;

  const hasPermit = hasTradePermit(state, player.id);
  const dailyRoadSpeed = getCharacterDailyTravelSpeed(state, player, "regular", "caravan");
  const estTravelDays = (distance: number) => Math.max(1, Math.ceil(distance / dailyRoadSpeed));
  const remainingSilver = player.wealth - caravanSummary.totalCost;

  const itemCountInBag = (itemId: string) =>
    player.treasures.filter((id) => id === itemId).length;

  const marketRows = Object.keys(originLoc.marketPrices)
    .map((itemId) => {
      const def = state.items[itemId];
      const stock = originLoc.marketStock[itemId] ?? 0;
      const buyPrice = originLoc.marketPrices[itemId] ?? def?.basePrice ?? 50;
      const spotBuyPrice = getEffectiveMarketSpotBuyPrice(state, itemId, originLoc.id, player.id);
      const estimate = destLocId
        ? calculateTradeProfit(state, originLoc.id, destLocId, itemId, 1, player.id)
        : null;
      return {
        itemId,
        name: def?.name ?? itemId,
        kind: def?.kind ?? "specialty",
        stock,
        buyPrice,
        spotBuyPrice,
        caravanBuyPrice: estimate?.buyUnitPrice ?? buyPrice,
        owned: itemCountInBag(itemId),
        estimate,
      };
    })
    .sort((a, b) => {
      if (!isDestIntelVisible) {
        const aSpec = originLoc.specialtyGoods.includes(a.itemId) ? 1 : 0;
        const bSpec = originLoc.specialtyGoods.includes(b.itemId) ? 1 : 0;
        return bSpec - aSpec || b.stock - a.stock || a.itemId.localeCompare(b.itemId);
      }
      return (b.estimate?.netProfit ?? 0) - (a.estimate?.netProfit ?? 0);
    });

  const activeCaravans = Object.values(state.squads).filter(
    (s) =>
      s.kind === "caravan" &&
      s.id !== state.playerSquadId &&
      !s.loopPatrol &&
      (s.ownerCharId === player.id || (player.orgId && s.orgId === player.orgId))
  );

  // Exact #101 player active caravan count (excludes merchant hero's main squad & loop patrols)
  const playerActiveCaravansCount = Object.values(state.squads).filter(
    (sq) =>
      sq.ownerCharId === player.id &&
      sq.id !== state.playerSquadId &&
      sq.kind === "caravan" &&
      !sq.loopPatrol
  ).length;
  const maxConcurrentCaravans = getMaxActiveCaravans(state, player.id);
  const atCaravanCap = playerActiveCaravansCount >= maxConcurrentCaravans;
  const displayEscortFee =
    caravanSummary.totalUnits > 0
      ? caravanSummary.totalEscortFee
      : marketRows[0]?.estimate?.escortFee ?? cfg.economy.caravan.distanceFeePerHop;
  const marketTaxPct = Math.round(cfg.economy.caravan.marketTaxRate * 100);

  const rareCatalogItems = useMemo(() => {
    return getMonthlyRareCatalog(state, originLoc.id)
      .map((itemId) => {
        const def = state.items[itemId];
        if (!def) return null;
        return {
          def,
          price: getRareCatalogItemPrice(state, itemId),
          owned: player.treasures.includes(itemId),
        };
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  }, [state, originLoc.id, player.treasures]);

  const domesticLoc: Location = state.locations[domesticLocId] ?? originLoc;

  return (
    <div
      className="ir-modal-backdrop"
      role="dialog"
      aria-modal="true"
      data-testid="market-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          playCue("wood_clack");
          onClose();
        }
      }}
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
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <button
              type="button"
              className="ir-ink-btn"
              style={{ padding: "3px 8px", fontSize: 12, fontWeight: 700 }}
              title={t("map:codex.tabs.curves")}
              aria-label={t("map:codex.tabs.curves")}
              onClick={() => {
                playCue("paper_unfurl");
                if (onOpenCodex) {
                  onOpenCodex("curves");
                } else {
                  window.dispatchEvent(
                    new CustomEvent("ironreign:open-codex", { detail: { tab: "curves" } })
                  );
                }
              }}
              data-testid="market-codex-btn"
            >
              [?]
            </button>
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
        </div>

        {feedback && (
          <div
            className={`ir-modal-feedback-bar ${feedbackError ? "ir-modal-feedback-bar--error" : ""}`}
            data-testid="market-feedback"
          >
            <span style={{ flex: 1 }}>{feedback}</span>
            <button
              type="button"
              className="ir-toast-close"
              style={{ color: feedbackError ? "#7a1c16" : "#4E463D" }}
              aria-label={t("market.closeBtn")}
              onClick={() => setFeedback(null)}
            >
              ×
            </button>
          </div>
        )}

        <div
          className="ir-modal-body"
          style={{ display: "flex", flexDirection: "column", gap: 12, minHeight: 0 }}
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

          {activeTab === "trade" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 12, paddingBottom: 24 }}>
              {/* Caravan Cap, Escort Fee & Tax Slippage Notice */}
              <div
                className="ir-aged-card"
                style={{
                  padding: "8px 12px",
                  display: "flex",
                  flexWrap: "wrap",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 8,
                  borderColor: atCaravanCap ? "#B8312A" : "rgba(110,88,58,0.42)",
                }}
                data-testid="market-slippage-notice"
              >
                <span style={{ fontSize: 12.5, color: "#3B3229", fontWeight: 600 }}>
                  {t("market.slippageNotice", {
                    active: playerActiveCaravansCount,
                    max: maxConcurrentCaravans,
                    fee: displayEscortFee,
                    tax: marketTaxPct,
                  })}
                </span>
                {atCaravanCap && (
                  <span
                    className="ir-badge"
                    style={{ color: "#8F221D", borderColor: "#B8312A", fontWeight: 700 }}
                    data-testid="market-caravan-cap-badge"
                  >
                    {t("market.caravanCapNotice", {
                      active: playerActiveCaravansCount,
                      max: maxConcurrentCaravans,
                    })}
                  </span>
                )}
              </div>

              {/* Monthly Rare Pavilion (Rotating Manuals & Relics) */}
              <div
                className="ir-aged-card"
                style={{
                  padding: "10px 12px",
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                  borderColor: "rgba(184, 49, 42, 0.35)",
                }}
                data-testid="market-rare-catalog"
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: 6,
                  }}
                >
                  <strong style={{ fontSize: 13.5, color: "#8F221D" }}>
                    {t("market.rareCatalogTitle")}
                  </strong>
                  <span style={{ fontSize: 11.5, color: "#5B5146" }}>
                    {t("market.rareCatalogDesc")}
                  </span>
                </div>
                {rareCatalogItems.length === 0 ? (
                  <div style={{ fontSize: 12, color: "#6A5F52" }}>
                    {t("market.rareCatalogEmpty")}
                  </div>
                ) : (
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns:
                        "repeat(auto-fit, minmax(min(230px, 100%), 1fr))",
                      gap: 8,
                    }}
                  >
                    {rareCatalogItems.map(({ def, price, owned }) => {
                      const canAffordRare = player.wealth >= price;
                      return (
                        <div
                          key={def.id}
                          style={{
                            padding: "8px 10px",
                            borderRadius: 5,
                            background: "rgba(250, 243, 230, 0.78)",
                            border: "1px solid rgba(110, 88, 58, 0.32)",
                            display: "flex",
                            flexDirection: "column",
                            justifyContent: "space-between",
                            gap: 6,
                          }}
                          data-testid={`rare-catalog-card-${def.id}`}
                        >
                          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                            <div
                              style={{
                                display: "flex",
                                justifyContent: "space-between",
                                alignItems: "center",
                                gap: 6,
                              }}
                            >
                              <strong style={{ fontSize: 13, color: "#1d1813" }}>
                                {def.name}
                              </strong>
                              <span className="ir-badge">
                                {t("cityScroll.blacksmith.tierValue", { tier: def.tier })}
                              </span>
                            </div>
                            <div
                              style={{
                                fontSize: 11.5,
                                color: "#5B5146",
                                lineHeight: 1.45,
                              }}
                            >
                              {def.description}
                            </div>
                          </div>
                          <div
                            style={{
                              display: "flex",
                              justifyContent: "flex-end",
                              alignItems: "center",
                              gap: 6,
                              paddingTop: 5,
                              borderTop: "1px dashed rgba(43,37,31,0.16)",
                            }}
                          >
                            {owned ? (
                              <span
                                className="ir-badge"
                                style={{ color: "#2D6A4F", borderColor: "#4B6D5B" }}
                              >
                                {t("market.rareCatalogOwnedBadge")}
                              </span>
                            ) : (
                              <button
                                type="button"
                                className="ir-plaque-btn"
                                style={{ padding: "3px 9px", fontSize: 11.5 }}
                                disabled={!canAffordRare}
                                onClick={() => {
                                  onMutateState((draft) => {
                                    const res = purchaseRareCatalogItem(
                                      draft,
                                      draft.playerCharId,
                                      originLoc.id,
                                      def.id
                                    );
                                    playCue(res.ok ? "abacus" : "alert");
                                    setFeedbackError(!res.ok);
                                    setFeedback(res.message ?? null);
                                    return res.ok ? (res.message ?? null) : null;
                                  });
                                }}
                                data-testid={`rare-catalog-buy-${def.id}`}
                              >
                                {t("market.rareCatalogBuyBtn", { cost: price })}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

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
                              distance: t("market.arbitrageDays", { days: estTravelDays(r.distance) }),
                            })}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {visibleOtherCount < otherLocations.length && (
                <div
                  className="ir-aged-card"
                  style={{ padding: "7px 12px", fontSize: 12, color: "#4A3F33" }}
                  data-testid="market-fog-intel-banner"
                >
                  {t("market.fogIntelBanner", {
                    visible: visibleOtherCount,
                    total: otherLocations.length,
                  })}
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
                  <InkSelect
                    id="caravan-dest-select"
                    variant="paper"
                    value={destLocId}
                    options={otherLocations.map((loc) => ({
                      value: loc.id,
                      label: visibleMarketSet.has(loc.id)
                        ? t("market.destOption", {
                            region: state.regions[loc.regionId]?.name ?? loc.regionId,
                            name: loc.name,
                            specialties:
                              loc.specialtyGoods
                                .map((id) => state.items[id]?.name ?? id)
                                .join(t("shared.listSeparator")) || t("market.destSpecialtyRegular"),
                          })
                        : t("market.destOptionFogged", {
                            region: state.regions[loc.regionId]?.name ?? loc.regionId,
                            name: loc.name,
                          }),
                    }))}
                    onChange={(v) => setDestLocId(v)}
                    testId="market-dest-select"
                    style={{ maxWidth: 340 }}
                  />
                </div>
                <div style={{ fontSize: 12, color: "#4E463D" }}>
                  {marketRows[0]?.estimate?.routeExists
                    ? t("market.routeDays", { days: estTravelDays(marketRows[0]?.estimate?.distance ?? 0) })
                    : t("market.routeBlocked")}
                </div>
              </div>

              {/* Regional Price Comparison & Tactile Abacus Cargo Tally Cards */}
              <div
                className="ir-market-price-grid"
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fill, minmax(min(280px, 100%), 1fr))",
                  gap: 10,
                  paddingBottom: 18,
                }}
                data-testid="market-price-table"
              >
                {marketRows.map((row) => {
                  const unitProfit = isDestIntelVisible ? (row.estimate?.netProfit ?? 0) : 0;
                  const sellPrice = isDestIntelVisible ? (row.estimate?.sellUnitPrice ?? 0) : null;
                  const loadQty = caravanQtys[row.itemId] ?? 0;
                  const extraAffordable = Math.floor(
                    Math.max(0, remainingSilver) / Math.max(1, row.caravanBuyPrice)
                  );
                  const maxAffordable = Math.min(row.stock, loadQty + extraAffordable);
                  const setQty = (nextQty: number) => {
                    const clamped = Math.max(0, Math.min(maxAffordable, nextQty));
                    playCue("abacus");
                    setCaravanQtys((prev) => ({ ...prev, [row.itemId]: clamped }));
                  };
                  const loadPct = row.stock > 0 ? Math.min(100, Math.round((loadQty / row.stock) * 100)) : 0;

                  return (
                    <div
                      key={row.itemId}
                      className="ir-aged-card"
                      style={{
                        padding: "10px 12px",
                        display: "flex",
                        flexDirection: "column",
                        gap: 8,
                        borderColor: loadQty > 0 ? "#B8312A" : "rgba(110,88,58,0.38)",
                        background: loadQty > 0 ? "#fbf2e2" : undefined,
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 6 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                          <strong style={{ fontSize: 14, color: "#1d1813" }}>{row.name}</strong>
                          {originLoc.specialtyGoods.includes(row.itemId) && (
                            <span className="ir-badge" style={{ color: "#2D6A4F", borderColor: "#4B6D5B" }}>
                              {t("market.localSpecialtyBadge")}
                            </span>
                          )}
                        </div>
                        <span
                          style={{
                            fontSize: 12.5,
                            fontWeight: 800,
                            padding: "1px 7px",
                            borderRadius: 3,
                            background: !isDestIntelVisible
                              ? "rgba(78,70,61,0.12)"
                              : unitProfit > 0
                              ? "rgba(45,106,79,0.12)"
                              : unitProfit < 0
                              ? "rgba(184,49,42,0.12)"
                              : "rgba(78,70,61,0.1)",
                            color: !isDestIntelVisible
                              ? "#4A3F33"
                              : unitProfit > 0
                              ? "#2D6A4F"
                              : unitProfit < 0
                              ? "#B8312A"
                              : "#4E463D",
                          }}
                        >
                          {!isDestIntelVisible
                            ? t("market.foggedProfitBadge")
                            : unitProfit >= 0
                            ? `+${unitProfit}`
                            : unitProfit}
                        </span>
                      </div>

                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          fontSize: 12,
                          color: "#5B5146",
                          gap: 8,
                          flexWrap: "wrap",
                        }}
                      >
                        <span>
                          {t("market.colLocalPrice")}: <strong>{row.buyPrice}</strong> →{" "}
                          {t("market.colDestPrice")}:{" "}
                          <strong>
                            {sellPrice !== null ? sellPrice : t("market.unknownPrice")}
                          </strong>
                        </span>
                        <span>
                          {t("market.colStock")} <strong>{row.stock}</strong> ·{" "}
                          {t("market.colOwned")} <strong>{row.owned}</strong>
                        </span>
                      </div>

                      {/* Abacus Caravan Stepper & Load Bar */}
                      <div
                        className="ir-market-stepper"
                        style={{ display: "flex", flexDirection: "column", gap: 6 }}
                      >
                        <div
                          className="ir-market-stepper-row"
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            alignItems: "stretch",
                            gap: 5,
                          }}
                        >
                          <span
                            className="ir-market-stepper-label"
                            style={{ fontSize: 11.5, color: "#5B5146", fontWeight: 600 }}
                          >
                            {t("market.colCaravanLoad")}
                          </span>
                          <div
                            className="ir-market-stepper-controls"
                            style={{
                              display: "grid",
                              gridTemplateColumns:
                                "repeat(2, minmax(0, 1fr)) minmax(32px, 0.9fr) repeat(2, minmax(0, 1fr)) minmax(46px, 1.35fr)",
                              alignItems: "center",
                              gap: 4,
                              width: "100%",
                            }}
                          >
                            <button
                              type="button"
                              className="ir-ink-btn"
                              style={{
                                minHeight: 30,
                                padding: "2px 4px",
                                fontSize: 11.5,
                                justifyContent: "center",
                                whiteSpace: "nowrap",
                              }}
                              disabled={loadQty <= 0}
                              onClick={() => setQty(loadQty - 5)}
                            >
                              -5
                            </button>
                            <button
                              type="button"
                              className="ir-ink-btn"
                              style={{
                                minHeight: 30,
                                padding: "2px 4px",
                                fontSize: 11.5,
                                justifyContent: "center",
                                whiteSpace: "nowrap",
                              }}
                              disabled={loadQty <= 0}
                              onClick={() => setQty(loadQty - 1)}
                            >
                              -1
                            </button>
                            <span
                              style={{
                                minWidth: 28,
                                textAlign: "center",
                                fontWeight: 800,
                                fontSize: 13,
                                color: loadQty > 0 ? "#8F221D" : "#4E463D",
                              }}
                              data-testid={`caravan-qty-${row.itemId}`}
                            >
                              {loadQty}
                            </span>
                            <button
                              type="button"
                              className="ir-ink-btn"
                              style={{
                                minHeight: 30,
                                padding: "2px 4px",
                                fontSize: 11.5,
                                justifyContent: "center",
                                whiteSpace: "nowrap",
                              }}
                              disabled={loadQty >= maxAffordable}
                              onClick={() => setQty(loadQty + 1)}
                            >
                              +1
                            </button>
                            <button
                              type="button"
                              className="ir-ink-btn"
                              style={{
                                minHeight: 30,
                                padding: "2px 4px",
                                fontSize: 11.5,
                                justifyContent: "center",
                                whiteSpace: "nowrap",
                              }}
                              disabled={loadQty >= maxAffordable}
                              onClick={() => setQty(loadQty + 5)}
                            >
                              +5
                            </button>
                            <button
                              type="button"
                              className="ir-ink-btn"
                              style={{
                                minHeight: 30,
                                padding: "2px 4px",
                                fontSize: 11.5,
                                justifyContent: "center",
                                whiteSpace: "nowrap",
                              }}
                              disabled={maxAffordable <= 0 || loadQty >= maxAffordable}
                              onClick={() => setQty(maxAffordable)}
                            >
                              {t("market.maxLoadBtn")}
                            </button>
                          </div>
                        </div>
                        <div
                          style={{
                            height: 4,
                            background: "rgba(91,81,70,0.16)",
                            borderRadius: 2,
                            overflow: "hidden",
                          }}
                        >
                          <div
                            style={{
                              width: `${loadPct}%`,
                              height: "100%",
                              background: loadQty > 0 ? "#B8312A" : "transparent",
                              transition: "width 140ms ease",
                            }}
                          />
                        </div>
                      </div>

                      {/* Local Spot Buy / Sell (Personal Pack vs Cross-Region Caravan) */}
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          flexWrap: "wrap",
                          gap: 6,
                          paddingTop: 5,
                          borderTop: "1px dashed rgba(43,37,31,0.16)",
                        }}
                      >
                        <span style={{ fontSize: 11, color: "#6d5f4e", fontWeight: 600 }}>
                          {t("market.personalBagLabel")}
                        </span>
                        <div style={{ display: "flex", gap: 6 }}>
                          <button
                            type="button"
                            className="ir-ink-btn"
                            style={{ padding: "2px 8px", fontSize: 11.5 }}
                            disabled={row.stock < 1 || player.wealth < row.spotBuyPrice}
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
                            style={{ padding: "2px 8px", fontSize: 11.5 }}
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
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Active Caravans in Transit */}
              {activeCaravans.length > 0 && (
                <div className="ir-aged-card" style={{ padding: "10px 12px" }}>
                  <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 8 }}>
                    {t("market.activeCaravansHeading", { count: activeCaravans.length })}
                  </div>
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))",
                      gap: 8,
                    }}
                  >
                    {activeCaravans.map((sq) => {
                      const destName = state.locations[sq.destinationId]?.name ?? sq.destinationId;
                      const cargoUnits = sq.cargo
                        ? Object.values(sq.cargo.goods).reduce((acc, n) => acc + n, 0)
                        : 0;
                      const pct =
                        sq.path.length > 1
                          ? Math.min(
                              100,
                              Math.round(
                                ((sq.edgeIndex + sq.edgeProgress) / (sq.path.length - 1)) * 100
                              )
                            )
                          : 0;
                      return (
                        <div
                          key={sq.id}
                          style={{
                            padding: "7px 10px",
                            borderRadius: 5,
                            background: "rgba(43,37,31,0.06)",
                            border: "1px solid rgba(110,88,58,0.28)",
                            display: "flex",
                            flexDirection: "column",
                            gap: 4,
                          }}
                        >
                          <div style={{ fontSize: 12.5, fontWeight: 700, color: "#1d1813" }}>
                            {sq.name ?? sq.id}
                          </div>
                          <div style={{ fontSize: 11.5, color: "#5B5146" }}>
                            {t("market.caravanCardMeta", {
                              dest: destName,
                              units: cargoUnits,
                              pct,
                            })}
                          </div>
                          <div
                            style={{
                              height: 5,
                              borderRadius: 3,
                              background: "rgba(91,81,70,0.18)",
                              overflow: "hidden",
                            }}
                          >
                            <div
                              style={{
                                width: `${pct}%`,
                                height: "100%",
                                background: "linear-gradient(90deg, #C49A3E, #4B6D5B)",
                              }}
                            />
                          </div>
                        </div>
                      );
                    })}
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
                  <InkSelect
                    id="domestic-loc-select"
                    variant="paper"
                    value={domesticLoc.id}
                    options={controllableLocations.map((loc) => ({
                      value: loc.id,
                      label: t("market.domesticLocOption", {
                        name: loc.name,
                        region: state.regions[loc.regionId]?.name ?? loc.regionId,
                      }),
                    }))}
                    onChange={(v) => setDomesticLocId(v)}
                    testId="domestic-loc-select"
                  />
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
                  const isHostileForeign =
                    Boolean(domesticLoc.ownerOrgId) &&
                    domesticLoc.ownerOrgId !== player.orgId &&
                    domesticLoc.rulerCharId !== player.id;
                  const canAfford = domesticLoc.treasury >= act.cost || player.wealth >= act.cost;
                  const hasStamina = player.health >= 16;
                  const blockReason = isHostileForeign
                    ? t("market.domesticNoAuthority")
                    : !canAfford
                    ? t("market.domesticShortFunds", { cost: act.cost })
                    : !hasStamina
                    ? t("market.domesticLowStamina")
                    : null;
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
                      <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                        <SealStampButton
                          label={t("market.domesticExecuteBtn", { title })}
                          disabled={Boolean(blockReason)}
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
                        {blockReason && (
                          <span style={{ fontSize: 11, color: "#B8312A", fontWeight: 600 }}>
                            {blockReason}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {activeTab === "trade" && (
          <div
            className={`ir-market-docked-footer ${
              caravanSummary.totalUnits > 0 ? "ready" : ""
            }`}
            data-testid="market-dispatch-footer"
          >
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <div style={{ fontSize: 13 }}>
                {t("market.caravanUnitsLabel")}
                <strong>{caravanSummary.totalUnits}</strong>
                {t("market.caravanUnitsUnit")}
                <strong>{caravanSummary.totalCost}</strong>
                {t("market.caravanCostUnit")}
                <strong
                  style={{
                    color: !isDestIntelVisible
                      ? "#4A3F33"
                      : caravanSummary.totalProfit >= 0
                      ? "#4B6D5B"
                      : "#B8312A",
                  }}
                >
                  {!isDestIntelVisible
                    ? t("market.foggedProfitBadge")
                    : `${
                        caravanSummary.totalProfit >= 0
                          ? `+${caravanSummary.totalProfit}`
                          : caravanSummary.totalProfit
                      }${t("market.caravanProfitUnit")}`}
                </strong>
              </div>
              <div style={{ fontSize: 11.5, color: "#5B5146", display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                <span style={{ color: remainingSilver < 0 ? "#B8312A" : "#4E463D", fontWeight: 600 }}>
                  {t("market.remainingSilver", { silver: Math.max(0, remainingSilver) })}
                </span>
                {caravanSummary.totalUnits > 0 && caravanSummary.routeExists && (
                  <span>
                    {t("market.estDaysFooter", { days: estTravelDays(caravanSummary.distance) })}
                  </span>
                )}
                {caravanSummary.totalCost > player.wealth && (
                  <span className="ir-badge" style={{ color: "#B8312A", borderColor: "#B8312A" }}>
                    {t("market.shortageWarn", { diff: caravanSummary.totalCost - player.wealth })}
                  </span>
                )}
                {caravanSummary.totalUnits > 0 && !caravanSummary.routeExists && (
                  <span className="ir-badge" style={{ color: "#B8312A", borderColor: "#B8312A" }}>
                    {t("market.routeBlockedWarn")}
                  </span>
                )}
              </div>
            </div>
            <SealStampButton
              label={t("market.dispatchBtn")}
              disabled={
                atCaravanCap ||
                caravanSummary.totalUnits <= 0 ||
                caravanSummary.totalCost > player.wealth ||
                !caravanSummary.routeExists
              }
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
        )}
      </div>
    </div>
  );
};
