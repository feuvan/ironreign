// Regional market pricing, specialty trade, caravan dispatch/settlement,
// domestic governance actions (with IronScript dilemma triggers), and monthly equilibrium sinks.
// Zero imports from React, DOM, Canvas, WebGL, Audio, or MyGo IPC.
// Zero hardcoded pack/character/city/sect IDs or names.

import { t } from "../i18n/core";
import {
  addCharacterMerit,
  getActiveCouncilMission,
  getRankTitle,
  hasTradePermit,
  recordCouncilMissionProgress,
} from "./career";
import {
  awardCharacterArtXp,
  getEffectiveArts,
  getEffectiveStats,
  hasRankAuthority,
} from "./characterStats";
import { evaluateEligibleEvents, pickWeightedEventCandidate, startEvent } from "./interpreter/vm";
import { defaultNarrativeProvider } from "./narrative";
import { DeterministicRNG } from "./rng";
import {
  ensurePlayerCareerStats,
  hasDailyFlag,
  isCharacterImprisoned,
  pushSimNotice,
  setDailyFlag,
} from "./stateStore";
import {
  getArmyUpkeepMultiplier,
  getCharacterPassAccessOrgIds,
  pathfind,
  type PathfindResult,
} from "./timeEngine";
import type {
  Character,
  ItemDef,
  Location,
  NarrativeProvider,
  SimHooks,
  Squad,
  TroopType,
  WorldState,
} from "./types";

export const MAX_POPULATION_CAP = 500_000;
export const MAX_TREASURY_CAP = 10_000_000;
export const MAX_GRANARY_CAP = 5_000_000;
export const MAX_TROOPS_CAP = 200_000;

export const SOFT_LOCATION_TREASURY_CAP = 50_000;
export const SOFT_LOCATION_GRANARY_CAP = 60_000;
export const SOFT_ORG_TREASURY_CAP = 150_000;
export const SOFT_ORG_GRANARY_CAP = 180_000;

export type DomesticActionKind =
  | "reclaim_land"
  | "promote_commerce"
  | "fortify_wall"
  | "patrol_order";

export interface TradeProfitEstimate {
  itemId: string;
  quantity: number;
  buyUnitPrice: number;
  sellUnitPrice: number;
  totalCost: number;
  grossRevenue: number;
  netProfit: number;
  routeExists: boolean;
  distance: number;
}

export interface CaravanDispatchResult {
  ok: boolean;
  squad?: Squad;
  pathResult?: PathfindResult | null;
  expectedProfit: number;
  message: string;
}

export interface CaravanSettlementResult {
  ok: boolean;
  squadId: string;
  destinationId: string;
  grossRevenue: number;
  netProfit: number;
  message: string;
}

export interface DomesticActionResult {
  ok: boolean;
  action: DomesticActionKind;
  locationId: string;
  cost: number;
  triggeredEventId: string | null;
  message: string;
}

export interface MonthlyEconomySummary {
  totalTaxCollected: number;
  totalGrainHarvested: number;
  totalTroopSilverUpkeep: number;
  totalTroopGrainUpkeep: number;
  totalOfficialStipends: number;
  totalDecaySunk: number;
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

function safeInt(v: number, min: number, max: number): number {
  return Math.round(clamp(v, min, max));
}

function getSeasonPriceMod(state: WorldState, item: ItemDef): number {
  switch (state.season) {
    case "winter":
      if (item.kind === "specialty" || item.kind === "gift") return 1.18;
      return 1.06;
    case "summer":
      if (item.kind === "specialty") return 1.1;
      return 1.0;
    case "autumn":
      if (item.kind === "specialty") return 0.9;
      return 0.96;
    case "spring":
      if (item.kind === "weapon" || item.kind === "steed") return 1.1;
      return 1.02;
  }
}

function isOrgEmbargoedByLocal(
  state: WorldState,
  targetOrgId: string | null | undefined,
  byOrgId: string | null | undefined
): boolean {
  if (!targetOrgId || !byOrgId || targetOrgId === byOrgId) return false;
  const targetOrg = state.organizations[targetOrgId];
  const expiry = targetOrg?.embargoedBy?.[byOrgId];
  return typeof expiry === "number" && expiry >= state.totalDays;
}

function isOrgUnderAnyEmbargo(
  state: WorldState,
  orgId: string | null | undefined
): boolean {
  if (!orgId) return false;
  const org = state.organizations[orgId];
  if (!org?.embargoedBy) return false;
  return Object.values(org.embargoedBy).some(
    (exp) => typeof exp === "number" && exp >= state.totalDays
  );
}

/**
 * Applies immediate intra-month supply/demand price elasticity when bulk goods are bought or sold,
 * preventing infinite same-month dumping on a frozen price table.
 */
export function applyMarketTradePriceImpact(
  state: WorldState,
  loc: Location,
  itemId: string,
  qty: number,
  side: "buy" | "sell"
): void {
  const item = state.items[itemId];
  if (!item || qty <= 0) return;
  const currentPrice = loc.marketPrices[itemId] ?? item.basePrice;
  const baseStock = Math.max(12, (loc.marketStock[itemId] ?? 10) + qty);
  const ratio = clamp(qty / baseStock, 0.02, 0.3);
  const shift = side === "buy" ? 1 + ratio * 0.28 : 1 - ratio * 0.3;
  loc.marketPrices[itemId] = safeInt(
    currentPrice * shift,
    Math.max(5, Math.round(item.basePrice * 0.45)),
    Math.round(item.basePrice * 3.2)
  );
}

export function recalculateMarketPrices(
  state: WorldState,
  rng?: DeterministicRNG
): void {
  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  const locIds = Object.keys(state.locations).sort();
  const commodityItems = Object.values(state.items)
    .filter((it) => it.kind === "specialty" || it.kind === "gift")
    .sort((a, b) => a.id.localeCompare(b.id));

  for (const locId of locIds) {
    const loc = state.locations[locId]!;
    const region = state.regions[loc.regionId];
    const ownerOrg = loc.ownerOrgId
      ? state.organizations[loc.ownerOrgId]
      : undefined;
    const isAtWar = Boolean(ownerOrg && ownerOrg.atWarWith.length > 0);
    const isEmbargoed = isOrgUnderAnyEmbargo(state, loc.ownerOrgId);
    const lowOrder = loc.order < 40;

    // Disaster, war, or embargo spike: turmoil / war / embargo pushes up regional prices
    const warSpike = isAtWar ? 1.18 : 1.0;
    const disorderSpike = lowOrder ? 1.15 + (40 - loc.order) * 0.006 : 1.0;
    const embargoSpike = isEmbargoed ? 1.2 : 1.0;
    const disasterOrWarSpike = clamp(warSpike * disorderSpike * embargoSpike, 0.9, 1.7);

    // Clean any legacy non-commodity equipment keys from bulk market shelves
    for (const existingKey of Object.keys(loc.marketPrices)) {
      const exDef = state.items[existingKey];
      if (
        exDef &&
        exDef.kind !== "specialty" &&
        exDef.kind !== "gift" &&
        !loc.specialtyGoods.includes(existingKey)
      ) {
        delete loc.marketPrices[existingKey];
        delete loc.marketStock[existingKey];
      }
    }

    const itemIds = new Set<string>([
      ...Object.keys(loc.marketPrices),
      ...loc.specialtyGoods,
      ...commodityItems.map((i) => i.id),
    ]);

    for (const itemId of Array.from(itemIds).sort()) {
      const item = state.items[itemId];
      if (!item) continue;

      let regionSupplyMod = 1.2 + (55 - loc.prosperity) * 0.002;
      if (loc.specialtyGoods.includes(itemId)) {
        regionSupplyMod = 0.66;
      } else if (region?.specialties.includes(itemId)) {
        regionSupplyMod = 0.84;
      }

      // Replenish stock briskly toward regional equilibrium so active trade networks stay supplied
      const targetStock = loc.specialtyGoods.includes(itemId) ? 52 : 16;
      const curStock = loc.marketStock[itemId] ?? targetStock;
      const stockDelta = Math.round((targetStock - curStock) * 0.42);
      const nextStock = clamp(curStock + stockDelta, 2, 120);
      loc.marketStock[itemId] = nextStock;

      const stockPressure =
        nextStock < 8 ? 1.12 : nextStock > 38 ? 0.92 : 1.0;
      const seasonMod = getSeasonPriceMod(state, item);
      const jitter = 0.96 + activeRng.next() * 0.08;

      const rawPrice =
        item.basePrice *
        regionSupplyMod *
        disasterOrWarSpike *
        seasonMod *
        stockPressure *
        jitter;
      const prevPrice = loc.marketPrices[itemId];
      const stickyPrice =
        typeof prevPrice === "number" && prevPrice > 0
          ? rawPrice + (prevPrice - rawPrice) * 0.45
          : rawPrice;

      loc.marketPrices[itemId] = safeInt(
        stickyPrice,
        Math.max(5, Math.round(item.basePrice * 0.45)),
        Math.round(item.basePrice * 3.2)
      );
    }
  }

  state.rngState = activeRng.getState();
}

/**
 * Trade Fog-of-War: computes which locations' live market prices are visible to the character's
 * intelligence network (local + 2-hop road neighbors + owned org cities + branches/monopolies + tavern intel;
 * Commerce Lv 4+ or control_routes unlocks continent-wide trade intelligence).
 */
export function getVisibleMarketLocationIds(
  state: WorldState,
  charId: string = state.playerCharId
): string[] {
  const allLocs = Object.values(state.locations);
  const ch = state.characters[charId];
  if (!ch) return allLocs.map((l) => l.id);

  const effCommerce = getEffectiveArts(state, ch).commerce;
  if (effCommerce >= 4 || hasRankAuthority(state, ch, "control_routes")) {
    return allLocs.map((l) => l.id);
  }

  const visible = new Set<string>([ch.locationId]);
  const adj = new Map<string, string[]>();
  for (const r of state.roads) {
    if (!adj.has(r.from)) adj.set(r.from, []);
    if (!adj.has(r.to)) adj.set(r.to, []);
    adj.get(r.from)!.push(r.to);
    adj.get(r.to)!.push(r.from);
  }
  // 1-hop & 2-hop road visibility from current city
  const hop1 = adj.get(ch.locationId) ?? [];
  for (const n1 of hop1) {
    visible.add(n1);
    for (const n2 of adj.get(n1) ?? []) {
      visible.add(n2);
    }
  }

  const org = ch.orgId ? state.organizations[ch.orgId] : undefined;
  const knownRegions = new Set<string>();
  for (const [regId, exp] of Object.entries(state.knownMarketRegions ?? {})) {
    if (typeof exp === "number" && exp >= state.totalDays) knownRegions.add(regId);
  }
  for (const [regId, exp] of Object.entries(org?.monopolies ?? {})) {
    if (typeof exp === "number" && exp >= state.totalDays) knownRegions.add(regId);
  }
  for (const branchLocId of org?.branches ?? []) {
    const bl = state.locations[branchLocId];
    if (bl) {
      visible.add(bl.id);
      knownRegions.add(bl.regionId);
    }
  }
  for (const loc of allLocs) {
    if (
      (ch.orgId && loc.ownerOrgId === ch.orgId) ||
      knownRegions.has(loc.regionId)
    ) {
      visible.add(loc.id);
    }
  }

  return Array.from(visible);
}

function computeCaravanSellUnitPrice(
  state: WorldState,
  fromLoc: Location | undefined,
  toLoc: Location,
  item: ItemDef | undefined,
  itemId: string,
  trader: Character | undefined,
  orgIdOverride?: string | null
): number {
  const effectiveOrgId = orgIdOverride ?? trader?.orgId ?? null;
  const traderOrg = effectiveOrgId ? state.organizations[effectiveOrgId] : undefined;
  const hasDestMonopoly = Boolean(
    traderOrg?.monopolies?.[toLoc.regionId] &&
      traderOrg.monopolies[toLoc.regionId]! >= state.totalDays
  );
  const branches = traderOrg?.branches ?? [];
  const originBranchBonus = fromLoc && branches.includes(fromLoc.id) ? 0.05 : 0;
  const destBranchBonus = branches.includes(toLoc.id) ? 0.06 : 0;
  const branchMult = 1 + originBranchBonus + destBranchBonus;

  let longHaulMult = 1.0;
  if (fromLoc && fromLoc.id !== toLoc.id && !toLoc.specialtyGoods.includes(itemId)) {
    const euclid = Math.hypot(toLoc.x - fromLoc.x, toLoc.y - fromLoc.y);
    const crossRegionBonus = fromLoc.regionId !== toLoc.regionId ? 0.06 : 0;
    const distBonus = Math.min(0.12, Math.floor(euclid / 220) * 0.03);
    longHaulMult = 1 + crossRegionBonus + distBonus;
  }

  const commerceLvl = trader ? getEffectiveArts(state, trader).commerce : 2;
  const permitBonus = trader && hasTradePermit(state, trader.id) ? 1.08 : 1.0;
  const embargoTariffMult = isOrgEmbargoedByLocal(state, effectiveOrgId, toLoc.ownerOrgId)
    ? 0.72
    : 1.0;
  const sellMultiplier =
    (1 + Math.max(0, commerceLvl - 1) * 0.055) *
    permitBonus *
    (hasDestMonopoly ? 1.08 : 1.0) *
    branchMult *
    longHaulMult *
    embargoTariffMult;

  const baseDestPrice = toLoc.marketPrices[itemId] ?? item?.basePrice ?? 50;
  return Math.max(5, Math.round(baseDestPrice * 0.96 * sellMultiplier));
}

export function calculateTradeProfit(
  state: WorldState,
  fromLocId: string,
  toLocId: string,
  itemId: string,
  quantity: number,
  traderCharId?: string
): TradeProfitEstimate {
  const fromLoc = state.locations[fromLocId];
  const toLoc = state.locations[toLocId];
  const item = state.items[itemId];
  const qty = Math.max(0, Math.floor(quantity));

  if (!fromLoc || !toLoc || !item || qty <= 0) {
    return {
      itemId,
      quantity: qty,
      buyUnitPrice: 0,
      sellUnitPrice: 0,
      totalCost: 0,
      grossRevenue: 0,
      netProfit: 0,
      routeExists: false,
      distance: 0,
    };
  }

  const trader = traderCharId ? state.characters[traderCharId] : undefined;
  const traderOrg = trader?.orgId ? state.organizations[trader.orgId] : undefined;
  const hasOriginMonopoly = Boolean(
    traderOrg?.monopolies?.[fromLoc.regionId] &&
      traderOrg.monopolies[fromLoc.regionId]! >= state.totalDays
  );
  const hasOriginBranch = Boolean(traderOrg?.branches?.includes(fromLoc.id));
  const buyDiscount = (hasOriginMonopoly ? 0.9 : 1.0) * (hasOriginBranch ? 0.96 : 1.0);

  const buyUnitPrice = Math.max(
    5,
    Math.round((fromLoc.marketPrices[itemId] ?? item.basePrice) * buyDiscount)
  );
  const sellUnitPrice = computeCaravanSellUnitPrice(
    state,
    fromLoc,
    toLoc,
    item,
    itemId,
    trader,
    trader?.orgId
  );
  const totalCost = buyUnitPrice * qty;
  const grossRevenue = sellUnitPrice * qty;
  const netProfit = grossRevenue - totalCost;

  const pathRes = pathfind(
    state,
    fromLocId,
    toLocId,
    "regular",
    state.season,
    trader?.orgId,
    getCharacterPassAccessOrgIds(state, trader?.id)
  );

  return {
    itemId,
    quantity: qty,
    buyUnitPrice,
    sellUnitPrice,
    totalCost,
    grossRevenue,
    netProfit,
    routeExists: pathRes !== null,
    distance: pathRes?.totalDistance ?? 0,
  };
}

export function dispatchCaravanSquad(
  state: WorldState,
  ownerCharId: string,
  fromLocId: string,
  toLocId: string,
  goods: Record<string, number>,
  options: { silverReserve?: number; grain?: number; usePlayerWealth?: boolean } = {}
): CaravanDispatchResult {
  const owner = state.characters[ownerCharId];
  const fromLoc = state.locations[fromLocId];
  const toLoc = state.locations[toLocId];

  if (!owner || !owner.alive || !fromLoc || !toLoc || fromLocId === toLocId) {
    return { ok: false, expectedProfit: 0, message: t("sim:economy.caravanInvalidRoute") };
  }
  if (isCharacterImprisoned(state, owner.id)) {
    return { ok: false, expectedProfit: 0, message: t("sim:time.imprisonActionLocked") };
  }

  if (isOrgEmbargoedByLocal(state, owner.orgId, toLoc.ownerOrgId)) {
    const blockerName = toLoc.ownerOrgId
      ? state.organizations[toLoc.ownerOrgId]?.name ?? toLoc.name
      : toLoc.name;
    return {
      ok: false,
      expectedProfit: 0,
      message: t("sim:economy.caravanEmbargoBlocked", { org: blockerName }),
    };
  }

  const pathRes = pathfind(
    state,
    fromLocId,
    toLocId,
    "regular",
    state.season,
    owner.orgId,
    getCharacterPassAccessOrgIds(state, owner.id)
  );
  if (!pathRes || pathRes.path.length < 2) {
    return {
      ok: false,
      pathResult: null,
      expectedProfit: 0,
      message: t("sim:economy.caravanRoadBlocked", { from: fromLoc.name, to: toLoc.name }),
    };
  }

  let totalCost = 0;
  let expectedProfit = 0;
  const cleanGoods: Record<string, number> = {};

  for (const [itemId, rawQty] of Object.entries(goods)) {
    const qty = Math.max(0, Math.floor(rawQty));
    if (qty <= 0) continue;
    const avail = fromLoc.marketStock[itemId] ?? 0;
    const actualQty = Math.min(qty, avail);
    if (actualQty <= 0) continue;

    const est = calculateTradeProfit(
      state,
      fromLocId,
      toLocId,
      itemId,
      actualQty,
      ownerCharId
    );
    totalCost += est.totalCost;
    expectedProfit += est.netProfit;
    cleanGoods[itemId] = actualQty;
  }

  if (Object.keys(cleanGoods).length === 0) {
    return {
      ok: false,
      pathResult: pathRes,
      expectedProfit: 0,
      message: t("sim:economy.caravanInsufficientStock"),
    };
  }

  const raidSilverLoot = Math.max(
    0,
    Math.round(options.silverReserve ?? Math.min(60, Math.round(totalCost * 0.25)))
  );
  const usePlayerWealth =
    options.usePlayerWealth ?? ownerCharId === state.playerCharId;
  const org = owner.orgId ? state.organizations[owner.orgId] : undefined;

  if (usePlayerWealth) {
    if (owner.wealth < totalCost) {
      return {
        ok: false,
        pathResult: pathRes,
        expectedProfit,
        message: t("sim:economy.caravanInsufficientPersonalFunds", { cost: totalCost }),
      };
    }
    owner.wealth = clamp(owner.wealth - totalCost, 0, MAX_TREASURY_CAP);
  } else if (org) {
    if (org.treasury < totalCost) {
      return {
        ok: false,
        pathResult: pathRes,
        expectedProfit,
        message: t("sim:economy.caravanInsufficientOrgFunds", { cost: totalCost }),
      };
    }
    org.treasury = clamp(org.treasury - totalCost, 0, MAX_TREASURY_CAP);
  }

  for (const [itemId, qty] of Object.entries(cleanGoods)) {
    fromLoc.marketStock[itemId] = Math.max(
      0,
      (fromLoc.marketStock[itemId] ?? 0) - qty
    );
    applyMarketTradePriceImpact(state, fromLoc, itemId, qty, "buy");
  }

  const squadId = `sq_caravan_${state.totalDays}_${Object.keys(state.squads).length + 1}`;
  const escortCharIds =
    owner.id === state.playerCharId ? (state.playerCompanions ?? []).slice(0, 2) : [];
  const squad: Squad = {
    id: squadId,
    name: t("sim:economy.caravanSquadName", { owner: owner.name }),
    ownerCharId: owner.id,
    orgId: owner.orgId,
    kind: "caravan",
    mode: "regular",
    path: pathRes.path.slice(),
    edgeIndex: 0,
    edgeProgress: 0,
    pos: { x: fromLoc.x, y: fromLoc.y },
    destinationId: toLocId,
    cargo: {
      grain: Math.max(0, Math.round(options.grain ?? 40)),
      goods: cleanGoods,
      silver: raidSilverLoot,
      purchaseCost: totalCost,
      fundedByOrg: !usePlayerWealth,
      originLocationId: fromLocId,
    },
    intent: "trade",
    escortCharIds,
  };
  state.squads[squadId] = squad;

  state.chronicleLog.push({
    year: state.year,
    month: state.month,
    day: state.day,
    text: t("sim:economy.caravanDispatchedChronicle", {
      owner: owner.name,
      from: fromLoc.name,
      to: toLoc.name,
      cost: totalCost,
    }),
  });

  return {
    ok: true,
    squad,
    pathResult: pathRes,
    expectedProfit,
    message: t("sim:economy.caravanDispatched", { to: toLoc.name, profit: expectedProfit }),
  };
}

export function settleCaravan(
  state: WorldState,
  squadId: string,
  narrative: NarrativeProvider = defaultNarrativeProvider,
  options: { destinationIdOverride?: string; countStat?: boolean } = {}
): CaravanSettlementResult {
  const squad = state.squads[squadId];
  if (!squad || squad.kind !== "caravan") {
    return {
      ok: false,
      squadId,
      destinationId: "",
      grossRevenue: 0,
      netProfit: 0,
      message: t("sim:economy.caravanNotFound"),
    };
  }

  const targetLocId = options.destinationIdOverride ?? squad.destinationId;
  const destLoc = state.locations[targetLocId];
  const owner = state.characters[squad.ownerCharId];
  if (!destLoc) {
    delete state.squads[squadId];
    return {
      ok: false,
      squadId,
      destinationId: targetLocId,
      grossRevenue: 0,
      netProfit: 0,
      message: t("sim:economy.caravanInvalidDest"),
    };
  }

  const originLocId = squad.cargo?.originLocationId ?? squad.path[0];
  const originLoc = originLocId ? state.locations[originLocId] : undefined;

  let goodsRevenue = 0;
  let baseCost = 0;
  const goods = squad.cargo?.goods ?? {};
  for (const [itemId, qty] of Object.entries(goods)) {
    if (qty <= 0) continue;
    const item = state.items[itemId];
    const unitSell = computeCaravanSellUnitPrice(
      state,
      originLoc,
      destLoc,
      item,
      itemId,
      owner,
      squad.orgId
    );
    goodsRevenue += unitSell * qty;
    baseCost += (item?.basePrice ?? 50) * qty;
    destLoc.marketStock[itemId] = clamp(
      (destLoc.marketStock[itemId] ?? 0) + qty,
      0,
      150
    );
    applyMarketTradePriceImpact(state, destLoc, itemId, qty, "sell");
  }

  const purchaseCost = squad.cargo?.purchaseCost ?? baseCost;
  const grossRevenue = goodsRevenue;
  const netProfit = goodsRevenue - purchaseCost;
  const fundedByOrg = Boolean(squad.cargo?.fundedByOrg);
  const org = squad.orgId ? state.organizations[squad.orgId] : undefined;

  const ownerAlive = Boolean(owner && owner.alive);

  if (fundedByOrg && org) {
    const traderCommission = ownerAlive ? Math.round(Math.max(0, netProfit) * 0.2) : 0;
    const orgReturn = Math.max(0, grossRevenue - traderCommission);
    org.treasury = clamp(org.treasury + orgReturn, 0, MAX_TREASURY_CAP);
    if (owner && ownerAlive && traderCommission > 0) {
      owner.wealth = clamp(owner.wealth + traderCommission, 0, MAX_TREASURY_CAP);
    }
  } else {
    if (owner && ownerAlive) {
      owner.wealth = clamp(owner.wealth + grossRevenue, 0, MAX_TREASURY_CAP);
      if (org && netProfit > 0) {
        org.treasury = clamp(
          org.treasury + Math.round(netProfit * 0.1),
          0,
          MAX_TREASURY_CAP
        );
      }
    } else if (org) {
      org.treasury = clamp(org.treasury + grossRevenue, 0, MAX_TREASURY_CAP);
    } else {
      destLoc.treasury = clamp(destLoc.treasury + grossRevenue, 0, MAX_TREASURY_CAP);
    }
  }

  if (owner && ownerAlive) {
    awardCharacterArtXp(state, owner, "commerce", 25);
    addCharacterMerit(state, owner.id, Math.max(18, Math.round(Math.max(0, netProfit) / 24)));
    if (owner.id === state.playerCharId) {
      recordCouncilMissionProgress(state, owner.id, "trade", destLoc.id);
    }
  }

  // Destination gains commercial tax & prosperity
  const marketTax = Math.round(goodsRevenue * 0.08);
  destLoc.treasury = clamp(destLoc.treasury + marketTax, 0, MAX_TREASURY_CAP);
  destLoc.prosperity = clamp(destLoc.prosperity + 1, 0, 100);
  if (options.countStat !== false) {
    state.statsCounters.caravansCompleted += 1;
  }

  if (goodsRevenue >= 250) {
    const text = narrative.renderRumor(
      "rumor.caravan_arrived",
      { location: destLoc.name },
      { state, location: destLoc, speaker: owner }
    );
    state.gazette.push({
      id: `gaz_caravan_${state.totalDays}_${state.gazette.length + 1}`,
      year: state.year,
      month: state.month,
      day: state.day,
      regionId: destLoc.regionId,
      locationId: destLoc.id,
      category: "economy",
      templateKey: "rumor.caravan_arrived",
      params: { location: destLoc.name },
      text,
    });
  }

  delete state.squads[squadId];

  const settlementMsg = t("sim:economy.caravanSettled", {
    dest: destLoc.name,
    gross: grossRevenue,
    net: netProfit,
  });

  if (squad.ownerCharId === state.playerCharId) {
    ensurePlayerCareerStats(state).caravansSettled += 1;
    pushSimNotice(state, settlementMsg, "abacus");
  }

  return {
    ok: true,
    squadId,
    destinationId: destLoc.id,
    grossRevenue,
    netProfit,
    message: settlementMsg,
  };
}

export function hasExecutedDomesticToday(
  state: WorldState,
  locationId: string,
  action: DomesticActionKind
): boolean {
  return hasDailyFlag(state, `domestic_${action}_day_${locationId}`);
}

export function executeDomesticAction(
  state: WorldState,
  action: DomesticActionKind,
  locationId?: string,
  actorCharId: string = state.playerCharId,
  hooks?: SimHooks,
  narrative: NarrativeProvider = defaultNarrativeProvider,
  rng?: DeterministicRNG
): DomesticActionResult {
  const actor = state.characters[actorCharId];
  const locId = locationId ?? actor?.locationId ?? "";
  const loc = state.locations[locId];

  if (!actor || !actor.alive || !loc) {
    return {
      ok: false,
      action,
      locationId: locId,
      cost: 0,
      triggeredEventId: null,
      message: t("sim:economy.domesticInvalid"),
    };
  }
  if (isCharacterImprisoned(state, actor.id)) {
    return {
      ok: false,
      action,
      locationId: locId,
      cost: 0,
      triggeredEventId: null,
      message: t("sim:time.imprisonActionLocked"),
    };
  }

  // Enforce city control/membership: cannot govern a hostile foreign faction's city
  const isHostileForeignCity =
    Boolean(loc.ownerOrgId) &&
    loc.ownerOrgId !== actor.orgId &&
    loc.rulerCharId !== actor.id;
  if (isHostileForeignCity) {
    return {
      ok: false,
      action,
      locationId: loc.id,
      cost: 0,
      triggeredEventId: null,
      message: t("sim:economy.domesticNoAuthority", { loc: loc.name }),
    };
  }

  const isLeader = Boolean(
    actor.orgId && state.organizations[actor.orgId]?.leaderId === actor.id
  );

  if (actor.id === state.playerCharId) {
    const canDoDomestic =
      !loc.ownerOrgId ||
      loc.rulerCharId === actor.id ||
      isLeader ||
      actor.rank >= 1 ||
      hasRankAuthority(state, actor, "domestic") ||
      hasRankAuthority(state, actor, "govern_city");
    if (!canDoDomestic) {
      return {
        ok: false,
        action,
        locationId: loc.id,
        cost: 0,
        triggeredEventId: null,
        message: t("sim:economy.domesticRankTooLow", { loc: loc.name }),
      };
    }
    if (hasExecutedDomesticToday(state, loc.id, action)) {
      return {
        ok: false,
        action,
        locationId: loc.id,
        cost: 0,
        triggeredEventId: null,
        message: t("sim:economy.domesticAlreadyToday", { loc: loc.name }),
      };
    }
  }

  const DOMESTIC_STAMINA_COST = 12;
  if (actor.id === state.playerCharId && actor.health < 16) {
    return {
      ok: false,
      action,
      locationId: loc.id,
      cost: 0,
      triggeredEventId: null,
      message: t("sim:time.trainLowStamina", {
        health: actor.health,
        maxHealth: actor.maxHealth,
        minHealth: 16,
      }),
    };
  }

  const costByAction: Record<DomesticActionKind, number> = {
    reclaim_land: 200,
    promote_commerce: 240,
    fortify_wall: 280,
    patrol_order: 150,
  };
  const cost = costByAction[action];

  // Only city ruler, leader, Rank 2+ governors, or an officer holding an active domestic council commission for this city can draw public location treasury
  const activeMission = getActiveCouncilMission(state, actor.id);
  const hasDomesticCommissionHere = Boolean(
    activeMission &&
      activeMission.status === "accepted" &&
      activeMission.category === "domestic" &&
      (!activeMission.targetLocationId || activeMission.targetLocationId === loc.id)
  );
  const canSpendTreasury = Boolean(
    loc.ownerOrgId &&
      loc.ownerOrgId === actor.orgId &&
      (loc.rulerCharId === actor.id ||
        isLeader ||
        actor.rank >= 2 ||
        hasDomesticCommissionHere ||
        hasRankAuthority(state, actor, "govern_city"))
  );

  if (canSpendTreasury && loc.treasury >= cost) {
    loc.treasury -= cost;
  } else if (actor.wealth >= cost) {
    actor.wealth -= cost;
  } else {
    return {
      ok: false,
      action,
      locationId: loc.id,
      cost,
      triggeredEventId: null,
      message: t("sim:economy.domesticInsufficientFunds", { loc: loc.name, cost }),
    };
  }

  if (actor.id === state.playerCharId) {
    actor.health = clamp(actor.health - DOMESTIC_STAMINA_COST, 1, actor.maxHealth);
    setDailyFlag(state, `domestic_${action}_day_${loc.id}`);
  }

  const effStats = getEffectiveStats(state, actor);
  const effArts = getEffectiveArts(state, actor);
  const govBonus = 1 + (effArts.governance - 1) * 0.15 + effStats.politics * 0.004;
  let detailText = "";

  switch (action) {
    case "reclaim_land": {
      const grainGain = Math.round(450 * govBonus);
      const popGain = Math.round(400 * govBonus);
      const maxPop = Math.min(
        MAX_POPULATION_CAP,
        Math.round(loc.basePopulationCap * (1 + loc.prosperity / 200))
      );
      loc.granary = clamp(loc.granary + grainGain, 0, MAX_GRANARY_CAP);
      loc.population = clamp(loc.population + popGain, 100, Math.max(loc.population, maxPop));
      loc.prosperity = clamp(loc.prosperity + 2, 0, 100);
      detailText = t("sim:economy.domesticReclaimLand", {
        actor: actor.name,
        loc: loc.name,
        grain: grainGain,
        pop: popGain,
      });
      break;
    }
    case "promote_commerce": {
      const taxBoost = Math.round(90 * govBonus);
      loc.prosperity = clamp(loc.prosperity + 5, 0, 100);
      loc.treasury = clamp(loc.treasury + taxBoost, 0, MAX_TREASURY_CAP);
      detailText = t("sim:economy.domesticPromoteCommerce", {
        actor: actor.name,
        loc: loc.name,
        prosperity: loc.prosperity,
        tax: taxBoost,
      });
      break;
    }
    case "fortify_wall": {
      const maxGarrison = Math.min(
        MAX_TROOPS_CAP,
        Math.floor(loc.population * 0.25)
      );
      const rawMilitia = Math.round(70 * govBonus);
      const addGarrison = Math.min(
        Math.max(0, maxGarrison - loc.totalGarrison),
        rawMilitia,
        Math.max(0, loc.population - 120)
      );
      loc.order = clamp(loc.order + 5, 0, 100);
      if (addGarrison > 0) {
        const regSpecialty = state.regions[loc.regionId]?.troopAffinity?.[0];
        const militiaType: TroopType =
          regSpecialty && state.troopTypes[regSpecialty] ? regSpecialty : "sword_shield";
        loc.garrisonTroops[militiaType] =
          (loc.garrisonTroops[militiaType] ?? 0) + addGarrison;
        loc.totalGarrison = Math.min(maxGarrison, loc.totalGarrison + addGarrison);
        loc.population = Math.max(100, loc.population - Math.floor(addGarrison * 0.5));
      }
      detailText =
        addGarrison > 0
          ? t("sim:economy.domesticFortifyWallWithGarrison", {
              actor: actor.name,
              loc: loc.name,
              order: loc.order,
              garrison: addGarrison,
            })
          : t("sim:economy.domesticFortifyWall", {
              actor: actor.name,
              loc: loc.name,
              order: loc.order,
            });
      break;
    }
    case "patrol_order": {
      loc.order = clamp(loc.order + Math.round(6 * govBonus), 0, 100);
      actor.fame = clamp(actor.fame + 10, 0, 10_000);
      detailText = t("sim:economy.domesticPatrolOrder", {
        actor: actor.name,
        loc: loc.name,
        order: loc.order,
      });
      break;
    }
  }

  addCharacterMerit(state, actor.id, 24);
  awardCharacterArtXp(state, actor, "governance", 25);
  if (actor.id === state.playerCharId) {
    recordCouncilMissionProgress(state, actor.id, "domestic", loc.id);
  }

  state.chronicleLog.push({
    year: state.year,
    month: state.month,
    day: state.day,
    text: detailText,
  });

  // Roll governance dilemma IronScript triggers with global cooldown + single 25% gate
  // so clicking domestic actions does not spam a popup on every single click.
  let triggeredEventId: string | null = null;
  if (!state.pendingEvent && !state.pendingDebate && !state.pendingDuel && !state.pendingBattle) {
    const activeRng = rng ?? new DeterministicRNG(state.rngState);
    let latestEventDay = -Infinity;
    for (const day of Object.values(state.firedEvents)) {
      if (typeof day === "number" && day > latestEventDay) latestEventDay = day;
    }
    const domesticCooldownOk = state.totalDays - latestEventDay >= 15;
    if (domesticCooldownOk && activeRng.next() < 0.25) {
      const eligible = evaluateEligibleEvents(state, activeRng).filter(
        (m) => m.event.category === "governance"
      );
      if (eligible.length > 0) {
        const chosen = pickWeightedEventCandidate(eligible, activeRng) ?? eligible[0]!;
        triggeredEventId = chosen.event.id;
        startEvent(
          state,
          chosen.event,
          chosen.scopeBindings,
          hooks,
          narrative,
          activeRng
        );
      }
    }
    state.rngState = activeRng.getState();
  }

  return {
    ok: true,
    action,
    locationId: loc.id,
    cost,
    triggeredEventId,
    message: detailText,
  };
}

function applyProgressiveCapDecay(
  value: number,
  softCap: number,
  hardCap: number
): { next: number; decayed: number } {
  const finite = clamp(value, 0, hardCap);
  if (finite <= softCap) {
    return { next: Math.round(finite), decayed: 0 };
  }
  const excess = finite - softCap;
  const excessRatio = excess / Math.max(1, softCap);
  const decayRate = clamp(0.12 + Math.min(0.28, excessRatio * 0.08), 0.12, 0.4);
  const decayAmount = Math.max(1, Math.round(excess * decayRate));
  const next = clamp(Math.round(finite - decayAmount), 0, hardCap);
  return { next, decayed: Math.max(0, Math.round(finite - next)) };
}

function computeLocationTroopSilverUpkeep(
  state: WorldState,
  loc: Location,
  upkeepMult: number
): number {
  let raw = 0;
  let sumTroops = 0;
  for (const [troopKey, rawCount] of Object.entries(loc.garrisonTroops)) {
    const count = Math.max(0, Math.round(rawCount ?? 0));
    if (count <= 0) continue;
    sumTroops += count;
    const def = state.troopTypes[troopKey as TroopType];
    const unitUpkeep = def?.upkeep ?? 2;
    raw += count * unitUpkeep * 0.012;
  }
  if (sumTroops === 0 && loc.totalGarrison > 0) {
    raw = loc.totalGarrison * 2 * 0.012;
  }
  return Math.round(raw * upkeepMult);
}

export function applyMonthlyEconomyAndUpkeep(
  state: WorldState,
  _rng?: DeterministicRNG
): MonthlyEconomySummary {
  const upkeepMult = getArmyUpkeepMultiplier(state);
  let totalTaxCollected = 0;
  let totalGrainHarvested = 0;
  let totalTroopSilverUpkeep = 0;
  let totalTroopGrainUpkeep = 0;
  let totalOfficialStipends = 0;
  let totalDecaySunk = 0;

  // 1. Location-level tax, seasonal harvest, garrison upkeep, and progressive decay
  const locIds = Object.keys(state.locations).sort();
  for (const locId of locIds) {
    const loc = state.locations[locId]!;
    const region = state.regions[loc.regionId];
    loc.population = safeInt(loc.population, 100, MAX_POPULATION_CAP);
    loc.prosperity = safeInt(loc.prosperity, 0, 100);
    loc.order = safeInt(loc.order, 0, 100);

    // Clamp garrison against carrying capacity (<= 25% of population & <= 200,000)
    const maxGarrison = Math.min(
      MAX_TROOPS_CAP,
      Math.floor(loc.population * 0.25)
    );
    let garrisonSum = 0;
    for (const key of Object.keys(loc.garrisonTroops) as TroopType[]) {
      const c = Math.max(0, Math.round(loc.garrisonTroops[key] ?? 0));
      loc.garrisonTroops[key] = c;
      garrisonSum += c;
    }
    if (garrisonSum > maxGarrison && garrisonSum > 0) {
      const scale = maxGarrison / garrisonSum;
      let scaledSum = 0;
      for (const key of Object.keys(loc.garrisonTroops) as TroopType[]) {
        const nextC = Math.floor((loc.garrisonTroops[key] ?? 0) * scale);
        loc.garrisonTroops[key] = nextC;
        scaledSum += nextC;
      }
      loc.totalGarrison = scaledSum;
    } else if (garrisonSum > 0) {
      loc.totalGarrison = Math.min(maxGarrison, garrisonSum);
    } else {
      loc.totalGarrison = safeInt(loc.totalGarrison, 0, maxGarrison);
    }

    // Monthly tax income (commerce/land tax, boosted in autumn, hubs, and governor politics)
    const baseTaxRate = region?.baseTaxRate ?? 0.15;
    const seasonTaxMult = state.season === "autumn" ? 1.45 : 1.0;
    const orderFactor = 0.5 + (loc.order / 100) * 0.5;
    const hubMult =
      loc.type === "port" ||
      loc.tags.includes("merchant_hub") ||
      loc.tags.includes("trade_hub")
        ? 1.18
        : 1.0;
    const ruler = loc.rulerCharId ? state.characters[loc.rulerCharId] : undefined;
    const politicsMult = ruler
      ? clamp(1 + (getEffectiveStats(state, ruler).politics - 50) * 0.004, 0.85, 1.25)
      : 1.0;
    const taxIncome = Math.round(
      loc.population *
        baseTaxRate *
        0.042 *
        (0.6 + loc.prosperity / 150) *
        orderFactor *
        seasonTaxMult *
        hubMult *
        politicsMult
    );

    // Seasonal grain harvest (primary in autumn respecting spring conscription penalty)
    let grainIncome = 0;
    if (state.season === "autumn") {
      const regMod = state.autumnHarvestModByRegion[loc.regionId] ?? 1.0;
      const harvestMult =
        state.seasonalParams.autumn.harvestMultiplier * regMod;
      grainIncome = Math.round(
        loc.population *
          0.085 *
          (0.6 + loc.prosperity / 150) *
          harvestMult
      );
    }

    // Garrison upkeep (2x in winter via getArmyUpkeepMultiplier)
    const troopSilverCost = computeLocationTroopSilverUpkeep(
      state,
      loc,
      upkeepMult
    );
    const troopGrainCost = Math.round(loc.totalGarrison * 0.12 * upkeepMult);

    // Deduct an explicit tribute slice of monthly tax & autumn grain harvest to the owning org
    let tribute = 0;
    let grainTribute = 0;
    if (loc.ownerOrgId && state.organizations[loc.ownerOrgId]) {
      const org = state.organizations[loc.ownerOrgId]!;
      const tributeRate =
        org.track === "merchant" || org.track === "sect" ? 0.42 : 0.36;
      tribute = Math.round(taxIncome * tributeRate);
      org.treasury = clamp(org.treasury + tribute, 0, MAX_TREASURY_CAP);
      if (grainIncome > 0) {
        grainTribute = Math.round(grainIncome * 0.2);
        org.granary = clamp(org.granary + grainTribute, 0, MAX_GRANARY_CAP);
      }
    }

    const nextLocTreasury = loc.treasury + (taxIncome - tribute) - troopSilverCost;
    const nextLocGranary = loc.granary + (grainIncome - grainTribute) - troopGrainCost;

    // Automated organizational logistics relief for frontier passes, strongholds, and deficit garrisons
    let resolvedTreasury = nextLocTreasury;
    let resolvedGranary = nextLocGranary;
    const ownerOrgForRelief = loc.ownerOrgId ? state.organizations[loc.ownerOrgId] : undefined;
    if (ownerOrgForRelief) {
      // Transfer hinterland surplus grain (>75% soft cap) into central org granary before it rots
      const surplusThreshold = Math.round(SOFT_LOCATION_GRANARY_CAP * 0.75);
      if (resolvedGranary > surplusThreshold && resolvedGranary <= SOFT_LOCATION_GRANARY_CAP * 1.5) {
        const centralTransfer = Math.round((resolvedGranary - surplusThreshold) * 0.45);
        resolvedGranary -= centralTransfer;
        ownerOrgForRelief.granary = clamp(
          ownerOrgForRelief.granary + centralTransfer,
          0,
          MAX_GRANARY_CAP
        );
      }

      const desiredGrainFloor = Math.max(400, troopGrainCost * 2);
      if (resolvedGranary < desiredGrainFloor && ownerOrgForRelief.granary > 500) {
        const neededGrain = desiredGrainFloor - Math.max(0, resolvedGranary);
        const grantedGrain = Math.min(
          neededGrain + Math.max(0, -resolvedGranary),
          Math.max(0, ownerOrgForRelief.granary - 300)
        );
        if (grantedGrain > 0) {
          ownerOrgForRelief.granary -= grantedGrain;
          resolvedGranary += grantedGrain;
        }
      }

      if (resolvedTreasury < 0 && ownerOrgForRelief.treasury > 800) {
        const neededSilver = Math.abs(resolvedTreasury) + 120;
        const grantedSilver = Math.min(
          neededSilver,
          Math.max(0, ownerOrgForRelief.treasury - 600)
        );
        if (grantedSilver > 0) {
          ownerOrgForRelief.treasury -= grantedSilver;
          resolvedTreasury += grantedSilver;
        }
      }
    }

    loc.treasury = clamp(resolvedTreasury, 0, MAX_TREASURY_CAP);
    loc.granary = clamp(resolvedGranary, 0, MAX_GRANARY_CAP);

    // Real starvation consequence when BOTH local granary and org relief are exhausted
    if (loc.granary === 0 && loc.totalGarrison > 120 && troopGrainCost > 0) {
      let desertedTotal = 0;
      for (const tKey of Object.keys(loc.garrisonTroops) as TroopType[]) {
        const cur = loc.garrisonTroops[tKey] ?? 0;
        if (cur <= 0) continue;
        const loss = Math.max(1, Math.round(cur * 0.06));
        loc.garrisonTroops[tKey] = Math.max(0, cur - loss);
        desertedTotal += Math.min(cur, loss);
      }
      loc.totalGarrison = Math.max(0, loc.totalGarrison - desertedTotal);
      loc.order = clamp(loc.order - 4, 0, 100);
    }

    // Progressive decay above soft caps so resources never runaway
    const trDecay = applyProgressiveCapDecay(
      loc.treasury,
      SOFT_LOCATION_TREASURY_CAP,
      MAX_TREASURY_CAP
    );
    const grDecay = applyProgressiveCapDecay(
      loc.granary,
      SOFT_LOCATION_GRANARY_CAP,
      MAX_GRANARY_CAP
    );
    loc.treasury = trDecay.next;
    loc.granary = grDecay.next;

    totalTaxCollected += taxIncome;
    totalGrainHarvested += grainIncome;
    totalTroopSilverUpkeep += troopSilverCost;
    totalTroopGrainUpkeep += troopGrainCost;
    totalDecaySunk += trDecay.decayed + grDecay.decayed;
  }

  // 1b. Track-native organizational base revenues (keeps sects, merchant guilds, and shadow orgs solvent)
  const membersByOrg: Record<string, Character[]> = {};
  for (const ch of Object.values(state.characters)) {
    if (!ch.alive) continue;
    ch.wealth = safeInt(ch.wealth, 0, MAX_TREASURY_CAP);
    if (ch.orgId && state.organizations[ch.orgId]) {
      if (!membersByOrg[ch.orgId]) membersByOrg[ch.orgId] = [];
      membersByOrg[ch.orgId]!.push(ch);
    }
  }
  for (const orgId of Object.keys(state.organizations).sort()) {
    const org = state.organizations[orgId]!;
    const members = membersByOrg[orgId] ?? [];
    const leader = org.leaderId ? state.characters[org.leaderId] : undefined;
    const ownedCount = Object.values(state.locations).filter(
      (l) => l.ownerOrgId === orgId
    ).length;
    const activeMonopolies = Object.values(org.monopolies ?? {}).filter(
      (exp) => typeof exp === "number" && exp >= state.totalDays
    ).length;
    const branchCount = (org.branches ?? []).length;
    let nativeIncome = 0;
    if (org.track === "sect") {
      nativeIncome = Math.round(
        460 + members.length * 38 + (leader?.fame ?? 0) * 0.14 + branchCount * 145
      );
    } else if (org.track === "merchant") {
      nativeIncome = Math.round(
        680 +
          members.length * 42 +
          ownedCount * 180 +
          branchCount * 175 +
          activeMonopolies * 360
      );
    } else if (org.track === "outlaw") {
      nativeIncome = Math.round(
        420 + members.length * 32 + ownedCount * 135 + branchCount * 110
      );
    } else if (ownedCount > 0) {
      // Court imperial/provincial salt-and-customs surtax
      nativeIncome = Math.round(320 + ownedCount * 155);
    }
    if (nativeIncome > 0) {
      org.treasury = clamp(org.treasury + nativeIncome, 0, MAX_TREASURY_CAP);
    }
  }

  // 2. Official primary stipends per org + concurrent-title stipends billed directly to issuing orgs
  const getPrimaryStipend = (ch: Character): number => {
    if (!ch.orgId) return 0;
    const def = state.tracks[ch.track];
    return def?.ranks.find((r) => r.rank === ch.rank)?.stipend ?? 0;
  };
  void getRankTitle;

  const stipendsByOrg: Record<string, number> = {};
  for (const orgId of Object.keys(state.organizations).sort()) {
    const org = state.organizations[orgId]!;
    const members = (membersByOrg[orgId] ?? []).sort((a, b) =>
      a.id.localeCompare(b.id)
    );
    const playerMember = members.find((m) => m.id === state.playerCharId);
    if (playerMember) {
      const pStipend = getPrimaryStipend(playerMember);
      if (pStipend > 0) {
        stipendsByOrg[orgId] = (stipendsByOrg[orgId] ?? 0) + pStipend;
        const paid = Math.min(pStipend, Math.max(0, org.treasury));
        org.treasury = Math.max(0, org.treasury - paid);
        playerMember.wealth = clamp(
          playerMember.wealth + paid,
          0,
          MAX_TREASURY_CAP
        );
        totalOfficialStipends += paid;
      }
    }

    const npcMembers = members.filter((m) => m.id !== state.playerCharId);
    const totalNpcDemand = npcMembers.reduce(
      (sum, m) => sum + getPrimaryStipend(m),
      0
    );
    if (totalNpcDemand > 0 && org.treasury > 0) {
      const payrollBudget = Math.floor(org.treasury * 0.42);
      const payScale = Math.min(1, payrollBudget / totalNpcDemand);
      for (const npc of npcMembers) {
        const demand = getPrimaryStipend(npc);
        const paid = Math.min(
          Math.floor(demand * payScale),
          Math.max(0, org.treasury)
        );
        if (paid > 0) {
          stipendsByOrg[orgId] = (stipendsByOrg[orgId] ?? 0) + paid;
          org.treasury = Math.max(0, org.treasury - paid);
          npc.wealth = clamp(npc.wealth + paid, 0, MAX_TREASURY_CAP);
          totalOfficialStipends += paid;
        }
      }
    }
  }

  // 2b. Settle concurrent-title stipends from the actual issuing organization's treasury
  for (const ch of Object.values(state.characters).sort((a, b) => a.id.localeCompare(b.id))) {
    if (!ch.alive || ch.concurrentTitles.length === 0) continue;
    const primaryOrg = ch.orgId ? state.organizations[ch.orgId] : undefined;
    for (const ct of ch.concurrentTitles) {
      if (!Number.isFinite(ct.stipend) || ct.stipend <= 0) continue;
      if (ch.orgId && ch.orgId === ct.orgId) continue;
      const issuer = state.organizations[ct.orgId];
      if (!issuer || issuer.treasury <= 0) continue;
      if (
        ch.orgId &&
        (issuer.atWarWith.includes(ch.orgId) || Boolean(primaryOrg?.atWarWith.includes(ct.orgId)))
      ) {
        continue;
      }
      const cap = ch.id === state.playerCharId ? issuer.treasury : Math.floor(issuer.treasury * 0.15);
      const paid = Math.min(Math.round(ct.stipend), Math.max(0, cap));
      if (paid > 0) {
        issuer.treasury = Math.max(0, issuer.treasury - paid);
        ch.wealth = clamp(ch.wealth + paid, 0, MAX_TREASURY_CAP);
        totalOfficialStipends += paid;
      }
    }
  }

  for (const ch of Object.values(state.characters)) {
    if (!ch.alive) continue;
    // Personal wealth soft-cap luxury/retainer upkeep sink
    const personalDecay = applyProgressiveCapDecay(
      ch.wealth,
      120_000,
      MAX_TREASURY_CAP
    );
    ch.wealth = personalDecay.next;
    totalDecaySunk += personalDecay.decayed;
  }

  for (const orgId of Object.keys(state.organizations).sort()) {
    const org = state.organizations[orgId]!;
    const orgTrDecay = applyProgressiveCapDecay(
      org.treasury,
      SOFT_ORG_TREASURY_CAP,
      MAX_TREASURY_CAP
    );
    const orgGrDecay = applyProgressiveCapDecay(
      org.granary,
      SOFT_ORG_GRANARY_CAP,
      MAX_GRANARY_CAP
    );
    org.treasury = orgTrDecay.next;
    org.granary = orgGrDecay.next;
    totalDecaySunk += orgTrDecay.decayed + orgGrDecay.decayed;
  }

  return {
    totalTaxCollected,
    totalGrainHarvested,
    totalTroopSilverUpkeep,
    totalTroopGrainUpkeep,
    totalOfficialStipends,
    totalDecaySunk,
  };
}
