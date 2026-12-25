// Pure read-only economy ledger and loadout power audit for Iron Reign.
// Belongs to sim-core: strict unidirectional DAG (imports ONLY formulas, balanceConfig,
// characterStats, stateStore, i18n/core, and type-only ./types).
// NEVER imports economy, career, timeEngine, duel, battle, rhetoric, or agentAi.

import { t } from "../i18n/core";
import {
  evaluateItemEffectiveBudget,
  getBalanceConfig,
  resolveCampaignStage,
  type BalanceConfig,
  type CampaignStageId,
} from "./balanceConfig";
import {
  EQUIPMENT_MASTERY_SLOTS,
  getEffectiveStats,
  resolveEquipmentPrimaryStat,
  type EquipmentMasterySlot,
} from "./characterStats";
import { clamp } from "./formulas";
import type {
  Character,
  CharacterArts,
  CharacterStats,
  ItemDef,
  Location,
  TroopType,
  WorldState,
} from "./types";

export interface LedgerLineItem {
  readonly key: string;
  readonly labelKey: string;
  readonly label: string;
  readonly amount: number;
  readonly category: "inflow" | "outflow";
}

export interface OrgEconomySnapshot {
  readonly orgId: string;
  readonly orgName: string;
  readonly treasury: number;
  readonly softCap: number;
  readonly softCapHeadroom: number;
  readonly granary: number;
  readonly granarySoftCap: number;
  readonly estMonthlyTaxTribute: number;
  readonly estMonthlyNativeIncome: number;
  readonly estMonthlyStipendBill: number;
  readonly estMonthlyNet: number;
  readonly ownedLocationCount: number;
}

export interface LocationEconomySnapshot {
  readonly locationId: string;
  readonly locationName: string;
  readonly treasury: number;
  readonly softCap: number;
  readonly softCapHeadroom: number;
  readonly granary: number;
  readonly granarySoftCap: number;
  readonly estMonthlyTax: number;
  readonly estMonthlyTributeOut: number;
  readonly estMonthlyTroopSilverUpkeep: number;
  readonly estMonthlyTroopGrainUpkeep: number;
  readonly estMonthlyFortMaintenance: number;
  readonly estMonthlyNetSilver: number;
  readonly winterUpkeepMult: number;
}

export interface SideMeritSnapshot {
  readonly monthKey: number;
  readonly used: number;
  readonly softCap: number;
  readonly remaining: number;
  readonly trade: number;
  readonly domestic: number;
  readonly bounty: number;
}

export interface PlayerEconomyLedgerSnapshot {
  readonly charId: string;
  readonly stage: CampaignStageId;
  readonly currentWealth: number;
  readonly personalSoftCap: number;
  readonly personalSoftCapHeadroom: number;
  readonly personalSoftCapUsagePct: number;
  readonly inflows: ReadonlyArray<LedgerLineItem>;
  readonly outflows: ReadonlyArray<LedgerLineItem>;
  readonly totalInflow: number;
  readonly totalOutflow: number;
  readonly netMonthly: number;
  readonly deficitWarning: boolean;
  readonly sideMerit: SideMeritSnapshot;
  readonly activeCaravansCount: number;
  readonly maxConcurrentCaravans: number;
  readonly orgSummary: OrgEconomySnapshot | null;
  readonly locationSummary: LocationEconomySnapshot | null;
}

export interface TemperPreview {
  readonly slot: EquipmentMasterySlot;
  readonly currentStar: 0 | 1 | 2 | 3;
  readonly nextStar: 1 | 2 | 3 | null;
  readonly nextCost: number | null;
  readonly primaryStat: keyof CharacterStats;
  readonly currentBonus: number;
  readonly nextBonus: number | null;
  readonly deltaBonus: number;
}

export type ItemValueRating = "S" | "A" | "B" | "C";

export interface LoadoutItemAuditEntry {
  readonly itemId: string;
  readonly name: string;
  readonly kind: ItemDef["kind"];
  readonly tier: number;
  readonly basePrice: number;
  readonly ep10: number;
  readonly fep: number;
  readonly costPerEp10: number;
  readonly tierAvgCostPerEp10: number;
  readonly valueRating: ItemValueRating;
  readonly equipped: boolean;
  readonly activePassive: boolean;
  readonly masteryStar: 0 | 1 | 2 | 3;
  readonly temperPreview?: TemperPreview;
}

export interface LoadoutPowerAudit {
  readonly charId: string;
  readonly equippedSlots: Partial<Record<EquipmentMasterySlot, LoadoutItemAuditEntry>>;
  readonly activeTreasures: ReadonlyArray<LoadoutItemAuditEntry>;
  readonly inactiveTreasures: ReadonlyArray<LoadoutItemAuditEntry>;
  readonly backpackCandidates: ReadonlyArray<LoadoutItemAuditEntry>;
  readonly totalEquippedEp10: number;
  readonly totalEquippedFep: number;
  readonly totalMasteryAttrBonus: number;
  readonly totalTemperSilverInvested: number;
  readonly remainingTemperSilverCap: number;
}

const FEP_ART_WEIGHTS: Readonly<Record<keyof CharacterArts, number>> = {
  combat: 14.5,
  tactics: 13.5,
  commerce: 12.5,
  governance: 14.0,
  rhetoric: 15.0,
  stealth: 12.0,
};

function computeProgressiveDecayEstimate(value: number, softCap: number): number {
  const finite = Number.isFinite(value) ? Math.max(0, value) : 0;
  if (finite <= softCap) return 0;
  const excess = finite - softCap;
  const excessRatio = excess / Math.max(1, softCap);
  const decayRate = clamp(0.12 + Math.min(0.28, excessRatio * 0.08), 0.12, 0.4);
  return Math.max(1, Math.round(excess * decayRate));
}

function getPrimaryStipendForChar(
  state: WorldState,
  char: Character,
  cfg: BalanceConfig
): number {
  if (!char.orgId) return 0;
  const trackDef = state.tracks[char.track];
  const fromTrack = trackDef?.ranks.find((r) => r.rank === char.rank)?.stipend;
  if (typeof fromTrack === "number" && Number.isFinite(fromTrack)) {
    return Math.max(0, Math.round(fromTrack));
  }
  const rankIdx = Math.round(clamp(char.rank, 0, 4));
  return cfg.career.stipendByTrackAndRank[char.track]?.[rankIdx] ?? 0;
}

function estimateLocationMonthlyStats(
  state: WorldState,
  loc: Location,
  cfg: BalanceConfig
): {
  taxIncome: number;
  tributeOut: number;
  troopSilverUpkeep: number;
  troopGrainUpkeep: number;
  fortMaintenance: number;
  winterUpkeepMult: number;
} {
  const region = state.regions[loc.regionId];
  const baseTaxRate = region?.baseTaxRate ?? 0.15;
  const seasonTaxMult = state.season === "autumn" ? 1.45 : 1.0;
  const orderFactor = 0.5 + (clamp(loc.order, 0, 100) / 100) * 0.5;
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
    Math.max(0, loc.population) *
      baseTaxRate *
      0.042 *
      (0.6 + clamp(loc.prosperity, 0, 100) / 150) *
      orderFactor *
      seasonTaxMult *
      hubMult *
      politicsMult
  );

  let tributeOut = 0;
  if (loc.ownerOrgId && state.organizations[loc.ownerOrgId]) {
    const ownerOrg = state.organizations[loc.ownerOrgId]!;
    const tributeRate =
      ownerOrg.track === "merchant" || ownerOrg.track === "sect" ? 0.42 : 0.36;
    tributeOut = Math.round(taxIncome * tributeRate);
  }

  const winterUpkeepMult =
    state.season === "winter" ? state.seasonalParams.winter.upkeepMultiplier : 1.0;

  let rawSilverUpkeep = 0;
  let countedTroops = 0;
  for (const [troopKey, rawCount] of Object.entries(loc.garrisonTroops ?? {})) {
    const count = Math.max(0, Math.round(rawCount ?? 0));
    if (count <= 0) continue;
    countedTroops += count;
    const def = state.troopTypes[troopKey as TroopType];
    const unitUpkeep = def?.upkeep ?? 2;
    rawSilverUpkeep += count * unitUpkeep * cfg.economy.macro.garrisonSilverUpkeepPerTroop;
  }
  if (countedTroops === 0 && loc.totalGarrison > 0) {
    rawSilverUpkeep =
      loc.totalGarrison * 2 * cfg.economy.macro.garrisonSilverUpkeepPerTroop;
  }
  const troopSilverUpkeep = Math.round(rawSilverUpkeep * winterUpkeepMult);
  const troopGrainUpkeep = Math.round(
    Math.max(0, loc.totalGarrison) *
      cfg.economy.macro.garrisonGrainUpkeepPerTroop *
      winterUpkeepMult
  );
  const fortMaintenance = Math.round(
    (loc.type === "pass" ? 35 : loc.type === "stronghold" ? 28 : 18) *
      cfg.economy.macro.fortMaintenanceRate
  );

  return {
    taxIncome,
    tributeOut,
    troopSilverUpkeep,
    troopGrainUpkeep,
    fortMaintenance,
    winterUpkeepMult,
  };
}

/**
 * Computes a read-only monthly economy stock-flow snapshot for a character,
 * their affiliated organization, and their current location.
 */
export function computeMonthlyEconomyLedger(
  state: WorldState,
  charId: string = state.playerCharId
): PlayerEconomyLedgerSnapshot {
  const cfg = getBalanceConfig(state);
  const stage = resolveCampaignStage(state.totalDays);
  const char = state.characters[charId];
  const monthKey = state.year * 12 + state.month;

  if (!char) {
    return {
      charId,
      stage,
      currentWealth: 0,
      personalSoftCap: cfg.economy.macro.softPersonalWealthCap,
      personalSoftCapHeadroom: cfg.economy.macro.softPersonalWealthCap,
      personalSoftCapUsagePct: 0,
      inflows: [],
      outflows: [],
      totalInflow: 0,
      totalOutflow: 0,
      netMonthly: 0,
      deficitWarning: false,
      sideMerit: {
        monthKey,
        used: 0,
        softCap: cfg.career.sideMeritMonthlySoftCap,
        remaining: cfg.career.sideMeritMonthlySoftCap,
        trade: 0,
        domestic: 0,
        bounty: 0,
      },
      activeCaravansCount: 0,
      maxConcurrentCaravans: cfg.economy.caravan.maxConcurrentByRank[0] ?? 1,
      orgSummary: null,
      locationSummary: null,
    };
  }

  const inflows: LedgerLineItem[] = [];
  const outflows: LedgerLineItem[] = [];

  const primaryStipend = getPrimaryStipendForChar(state, char, cfg);
  if (primaryStipend > 0) {
    inflows.push({
      key: "primary_stipend",
      labelKey: "map:codex.economy.primaryStipend",
      label: t("map:codex.economy.primaryStipend"),
      amount: primaryStipend,
      category: "inflow",
    });
  }

  let concurrentStipend = 0;
  const primaryOrg = char.orgId ? state.organizations[char.orgId] : undefined;
  for (const ct of char.concurrentTitles ?? []) {
    if (!Number.isFinite(ct.stipend) || ct.stipend <= 0) continue;
    if (char.orgId && char.orgId === ct.orgId) continue;
    const issuer = state.organizations[ct.orgId];
    if (!issuer) continue;
    if (
      char.orgId &&
      (issuer.atWarWith.includes(char.orgId) ||
        Boolean(primaryOrg?.atWarWith.includes(ct.orgId)))
    ) {
      continue;
    }
    concurrentStipend += Math.round(ct.stipend);
  }
  if (concurrentStipend > 0) {
    inflows.push({
      key: "concurrent_stipend",
      labelKey: "map:codex.economy.concurrentStipend",
      label: t("map:codex.economy.concurrentStipend"),
      amount: concurrentStipend,
      category: "inflow",
    });
  }

  // Active caravans owned by this character (estimated monthly net profit from cargo principal)
  const ownedCaravans = Object.values(state.squads).filter(
    (sq) => sq.kind === "caravan" && sq.ownerCharId === char.id
  );
  let estCaravanProfit = 0;
  for (const sq of ownedCaravans) {
    const principal = sq.cargo?.purchaseCost ?? 0;
    if (principal > 0) {
      estCaravanProfit += Math.round(principal * 0.24);
    }
  }
  if (estCaravanProfit > 0) {
    inflows.push({
      key: "caravan_est_profit",
      labelKey: "map:codex.economy.caravanEstProfit",
      label: t("map:codex.economy.caravanEstProfit"),
      amount: estCaravanProfit,
      category: "inflow",
    });
  }

  const rankIdx = Math.round(clamp(char.rank, 0, 4));
  const retainerUpkeep =
    cfg.economy.sinks.personalRetainerUpkeepByRank[rankIdx] ?? 0;
  if (retainerUpkeep > 0) {
    outflows.push({
      key: "retainer_upkeep",
      labelKey: "map:codex.economy.retainerUpkeep",
      label: t("map:codex.economy.retainerUpkeep"),
      amount: retainerUpkeep,
      category: "outflow",
    });
  }

  const personalSoftCap = cfg.economy.macro.softPersonalWealthCap;
  const currentWealth = Math.max(0, Math.round(char.wealth));
  const personalDecay = computeProgressiveDecayEstimate(currentWealth, personalSoftCap);
  if (personalDecay > 0) {
    outflows.push({
      key: "personal_decay",
      labelKey: "map:codex.economy.personalDecay",
      label: t("map:codex.economy.personalDecay"),
      amount: personalDecay,
      category: "outflow",
    });
  }

  const totalInflow = inflows.reduce((sum, item) => sum + item.amount, 0);
  const totalOutflow = outflows.reduce((sum, item) => sum + item.amount, 0);
  const netMonthly = totalInflow - totalOutflow;

  const sideState =
    char.monthlySideMerit && char.monthlySideMerit.monthKey === monthKey
      ? char.monthlySideMerit
      : { monthKey, trade: 0, domestic: 0, bounty: 0 };
  const sideUsed = Math.max(
    0,
    Math.round(sideState.trade + sideState.domestic + sideState.bounty)
  );
  const sideCap = cfg.career.sideMeritMonthlySoftCap;

  // Organization summary
  let orgSummary: OrgEconomySnapshot | null = null;
  if (primaryOrg) {
    const ownedLocs = Object.values(state.locations).filter(
      (l) => l.ownerOrgId === primaryOrg.id
    );
    let estMonthlyTaxTribute = 0;
    for (const loc of ownedLocs) {
      estMonthlyTaxTribute += estimateLocationMonthlyStats(state, loc, cfg).tributeOut;
    }

    const orgMembers = Object.values(state.characters).filter(
      (c) => c.alive && c.orgId === primaryOrg.id
    );
    const leader = primaryOrg.leaderId
      ? state.characters[primaryOrg.leaderId]
      : undefined;
    const activeMonopolies = Object.values(primaryOrg.monopolies ?? {}).filter(
      (exp) => typeof exp === "number" && exp >= state.totalDays
    ).length;
    const branchCount = (primaryOrg.branches ?? []).length;

    let estMonthlyNativeIncome = 0;
    if (primaryOrg.track === "sect") {
      estMonthlyNativeIncome = Math.round(
        460 +
          orgMembers.length * 38 +
          (leader?.fame ?? 0) * 0.14 +
          branchCount * 145
      );
    } else if (primaryOrg.track === "merchant") {
      estMonthlyNativeIncome = Math.round(
        680 +
          orgMembers.length * 42 +
          ownedLocs.length * 180 +
          branchCount * 175 +
          activeMonopolies * 360
      );
    } else if (primaryOrg.track === "outlaw") {
      estMonthlyNativeIncome = Math.round(
        420 + orgMembers.length * 32 + ownedLocs.length * 135 + branchCount * 110
      );
    } else if (ownedLocs.length > 0) {
      estMonthlyNativeIncome = Math.round(320 + ownedLocs.length * 155);
    }

    const estMonthlyStipendBill = orgMembers.reduce(
      (sum, member) => sum + getPrimaryStipendForChar(state, member, cfg),
      0
    );

    const orgSoftCap = cfg.economy.macro.softOrgTreasuryCap;
    const orgGranarySoftCap = cfg.economy.macro.softOrgGranaryCap;

    orgSummary = {
      orgId: primaryOrg.id,
      orgName: primaryOrg.name,
      treasury: Math.max(0, Math.round(primaryOrg.treasury)),
      softCap: orgSoftCap,
      softCapHeadroom: Math.max(0, orgSoftCap - Math.round(primaryOrg.treasury)),
      granary: Math.max(0, Math.round(primaryOrg.granary)),
      granarySoftCap: orgGranarySoftCap,
      estMonthlyTaxTribute,
      estMonthlyNativeIncome,
      estMonthlyStipendBill,
      estMonthlyNet:
        estMonthlyTaxTribute + estMonthlyNativeIncome - estMonthlyStipendBill,
      ownedLocationCount: ownedLocs.length,
    };
  }

  // Current location summary
  let locationSummary: LocationEconomySnapshot | null = null;
  const loc = state.locations[char.locationId];
  if (loc) {
    const locStats = estimateLocationMonthlyStats(state, loc, cfg);
    const locSoftCap = cfg.economy.macro.softLocationTreasuryCap;
    const locGranarySoftCap = cfg.economy.macro.softLocationGranaryCap;
    const estMonthlyNetSilver =
      locStats.taxIncome -
      locStats.tributeOut -
      locStats.troopSilverUpkeep -
      locStats.fortMaintenance;

    locationSummary = {
      locationId: loc.id,
      locationName: loc.name,
      treasury: Math.max(0, Math.round(loc.treasury)),
      softCap: locSoftCap,
      softCapHeadroom: Math.max(0, locSoftCap - Math.round(loc.treasury)),
      granary: Math.max(0, Math.round(loc.granary)),
      granarySoftCap: locGranarySoftCap,
      estMonthlyTax: locStats.taxIncome,
      estMonthlyTributeOut: locStats.tributeOut,
      estMonthlyTroopSilverUpkeep: locStats.troopSilverUpkeep,
      estMonthlyTroopGrainUpkeep: locStats.troopGrainUpkeep,
      estMonthlyFortMaintenance: locStats.fortMaintenance,
      estMonthlyNetSilver,
      winterUpkeepMult: locStats.winterUpkeepMult,
    };
  }

  return {
    charId: char.id,
    stage,
    currentWealth,
    personalSoftCap,
    personalSoftCapHeadroom: Math.max(0, personalSoftCap - currentWealth),
    personalSoftCapUsagePct: Number(
      ((currentWealth / Math.max(1, personalSoftCap)) * 100).toFixed(1)
    ),
    inflows,
    outflows,
    totalInflow,
    totalOutflow,
    netMonthly,
    deficitWarning: netMonthly < 0,
    sideMerit: {
      monthKey,
      used: sideUsed,
      softCap: sideCap,
      remaining: Math.max(0, sideCap - sideUsed),
      trade: Math.max(0, Math.round(sideState.trade)),
      domestic: Math.max(0, Math.round(sideState.domestic)),
      bounty: Math.max(0, Math.round(sideState.bounty)),
    },
    activeCaravansCount: ownedCaravans.length,
    maxConcurrentCaravans:
      cfg.economy.caravan.maxConcurrentByRank[rankIdx] ?? 1,
    orgSummary,
    locationSummary,
  };
}

/**
 * Computes Formula-Equivalent Points (FEP) reflecting actual combat/economy formula weights
 * for Six Arts plus any equipment mastery star bonus.
 */
export function evaluateItemFormulaEquivalent(
  item: Pick<
    ItemDef,
    | "kind"
    | "tier"
    | "statBonus"
    | "artBonus"
    | "affinityValue"
    | "grantsCardId"
    | "grantsInnerArtId"
  >,
  masteryStar: 0 | 1 | 2 | 3 = 0,
  cfg: BalanceConfig = getBalanceConfig()
): number {
  let statSum = 0;
  if (item.statBonus) {
    for (const val of Object.values(item.statBonus)) {
      if (typeof val === "number" && Number.isFinite(val)) {
        statSum += val;
      }
    }
  }
  let weightedArtSum = 0;
  if (item.artBonus) {
    for (const [artKey, val] of Object.entries(item.artBonus)) {
      if (typeof val === "number" && Number.isFinite(val)) {
        const weight = FEP_ART_WEIGHTS[artKey as keyof CharacterArts] ?? cfg.itemization.artToStatEquiv;
        weightedArtSum += val * weight;
      }
    }
  }

  const tierIdx = Math.round(clamp(item.tier, 0, 3));
  let intrinsic = 0;
  if (item.kind === "armor") {
    intrinsic = cfg.itemization.armorTierIntrinsicEp[tierIdx] ?? 0;
  } else if (item.kind === "steed") {
    intrinsic = cfg.itemization.steedTierIntrinsicEp[tierIdx] ?? 0;
  } else if (item.kind === "manual" || item.kind === "gift" || item.kind === "specialty") {
    return evaluateItemEffectiveBudget(item, cfg);
  }

  const masteryBonus =
    masteryStar >= 1
      ? (cfg.economy.sinks.temperAttrBonusByStar[masteryStar - 1] ?? 0)
      : 0;

  return Number((statSum + weightedArtSum + intrinsic + masteryBonus).toFixed(2));
}

function buildTemperPreview(
  slot: EquipmentMasterySlot,
  item: ItemDef,
  currentStar: 0 | 1 | 2 | 3,
  cfg: BalanceConfig
): TemperPreview {
  const costs = cfg.economy.sinks.temperCostByStar;
  const bonuses = cfg.economy.sinks.temperAttrBonusByStar;
  const primaryStat = resolveEquipmentPrimaryStat(item);
  const currentBonus = currentStar >= 1 ? (bonuses[currentStar - 1] ?? 0) : 0;

  if (currentStar >= 3) {
    return {
      slot,
      currentStar: 3,
      nextStar: null,
      nextCost: null,
      primaryStat,
      currentBonus,
      nextBonus: null,
      deltaBonus: 0,
    };
  }

  const nextStar = (currentStar + 1) as 1 | 2 | 3;
  const nextCost = costs[nextStar - 1] ?? null;
  const nextBonus = bonuses[nextStar - 1] ?? currentBonus;
  return {
    slot,
    currentStar,
    nextStar,
    nextCost,
    primaryStat,
    currentBonus,
    nextBonus,
    deltaBonus: Math.max(0, nextBonus - currentBonus),
  };
}

function resolveValueRating(costPerEp10: number, tierAvgCostPerEp10: number): ItemValueRating {
  if (costPerEp10 <= 0 || tierAvgCostPerEp10 <= 0) return "A";
  const ratio = costPerEp10 / tierAvgCostPerEp10;
  if (ratio <= 0.88) return "S";
  if (ratio <= 1.06) return "A";
  if (ratio <= 1.2) return "B";
  return "C";
}

/**
 * Audits a character's equipped gear, active/inactive passive treasures, and backpack
 * equipment candidates with EP10/FEP scores, same-tier value ratings, and temper previews.
 */
export function computeLoadoutPowerAudit(
  state: WorldState,
  charId: string = state.playerCharId
): LoadoutPowerAudit {
  const cfg = getBalanceConfig(state);
  const char = state.characters[charId];
  const fullTemperCapPerSlot = cfg.economy.sinks.temperCostByStar.reduce(
    (sum, c) => sum + c,
    0
  );
  const fullTemperCapAllSlots = fullTemperCapPerSlot * EQUIPMENT_MASTERY_SLOTS.length;

  if (!char) {
    return {
      charId,
      equippedSlots: {},
      activeTreasures: [],
      inactiveTreasures: [],
      backpackCandidates: [],
      totalEquippedEp10: 0,
      totalEquippedFep: 0,
      totalMasteryAttrBonus: 0,
      totalTemperSilverInvested: 0,
      remainingTemperSilverCap: fullTemperCapAllSlots,
    };
  }

  // Precompute peer-tier average cost per EP10 across the pack catalog
  const tierCostSums = new Map<string, { sum: number; count: number }>();
  for (const def of Object.values(state.items)) {
    const ep = evaluateItemEffectiveBudget(def, cfg);
    if (ep <= 0 || def.basePrice <= 0) continue;
    const key = `${def.kind}:${def.tier}`;
    const prev = tierCostSums.get(key) ?? { sum: 0, count: 0 };
    prev.sum += def.basePrice / ep;
    prev.count += 1;
    tierCostSums.set(key, prev);
  }

  const getTierAvg = (def: ItemDef): number => {
    const bucket = tierCostSums.get(`${def.kind}:${def.tier}`);
    if (!bucket || bucket.count === 0) return 0;
    return Number((bucket.sum / bucket.count).toFixed(2));
  };

  const buildEntry = (
    def: ItemDef,
    opts: {
      equipped: boolean;
      activePassive: boolean;
      masteryStar: 0 | 1 | 2 | 3;
      slot?: EquipmentMasterySlot;
    }
  ): LoadoutItemAuditEntry => {
    const ep10 = evaluateItemEffectiveBudget(def, cfg);
    const fep = evaluateItemFormulaEquivalent(def, opts.masteryStar, cfg);
    const costPerEp10 = ep10 > 0 ? Number((def.basePrice / ep10).toFixed(2)) : 0;
    const tierAvgCostPerEp10 = getTierAvg(def);
    return {
      itemId: def.id,
      name: def.name,
      kind: def.kind,
      tier: def.tier,
      basePrice: def.basePrice,
      ep10,
      fep,
      costPerEp10,
      tierAvgCostPerEp10,
      valueRating: resolveValueRating(costPerEp10, tierAvgCostPerEp10),
      equipped: opts.equipped,
      activePassive: opts.activePassive,
      masteryStar: opts.masteryStar,
      ...(opts.slot
        ? { temperPreview: buildTemperPreview(opts.slot, def, opts.masteryStar, cfg) }
        : {}),
    };
  };

  const slotItemIds: Record<EquipmentMasterySlot, string | undefined> = {
    weapon: char.equippedWeaponId,
    armor: char.equippedArmorId,
    steed: char.equippedSteedId,
  };

  const equippedIdSet = new Set<string>();
  const equippedSlots: Partial<Record<EquipmentMasterySlot, LoadoutItemAuditEntry>> = {};
  let totalEquippedEp10 = 0;
  let totalEquippedFep = 0;
  let totalMasteryAttrBonus = 0;
  let totalTemperSilverInvested = 0;

  for (const slot of EQUIPMENT_MASTERY_SLOTS) {
    const rawStar = char.equipmentMastery?.[slot] ?? 0;
    const star = Math.round(clamp(rawStar, 0, 3)) as 0 | 1 | 2 | 3;
    for (let s = 0; s < star; s += 1) {
      totalTemperSilverInvested += cfg.economy.sinks.temperCostByStar[s] ?? 0;
    }

    const itemId = slotItemIds[slot];
    if (!itemId) continue;
    const def = state.items[itemId];
    if (!def) continue;
    equippedIdSet.add(def.id);
    const entry = buildEntry(def, {
      equipped: true,
      activePassive: false,
      masteryStar: star,
      slot,
    });
    equippedSlots[slot] = entry;
    totalEquippedEp10 += entry.ep10;
    totalEquippedFep += entry.fep;
    if (star >= 1) {
      totalMasteryAttrBonus += cfg.economy.sinks.temperAttrBonusByStar[star - 1] ?? 0;
    }
  }

  // Passive treasures sorted using the exact same EP10 priority order as characterStats.ts
  const seenInvIds = new Set<string>();
  const ownedTreasures: ItemDef[] = [];
  const backpackGear: ItemDef[] = [];

  for (const id of char.treasures ?? []) {
    if (!id || seenInvIds.has(id) || equippedIdSet.has(id)) continue;
    const def = state.items[id];
    if (!def) continue;
    seenInvIds.add(id);
    if (def.kind === "treasure") {
      ownedTreasures.push(def);
    } else if (def.kind === "weapon" || def.kind === "armor" || def.kind === "steed") {
      backpackGear.push(def);
    }
  }

  ownedTreasures.sort(
    (a, b) =>
      b.tier - a.tier ||
      evaluateItemEffectiveBudget(b, cfg) - evaluateItemEffectiveBudget(a, cfg) ||
      b.basePrice - a.basePrice ||
      a.id.localeCompare(b.id)
  );
  backpackGear.sort(
    (a, b) =>
      evaluateItemEffectiveBudget(b, cfg) - evaluateItemEffectiveBudget(a, cfg) ||
      b.tier - a.tier ||
      b.basePrice - a.basePrice ||
      a.id.localeCompare(b.id)
  );

  const maxActiveRelics = cfg.progression.maxActivePassiveRelics;
  const activeTreasures: LoadoutItemAuditEntry[] = [];
  const inactiveTreasures: LoadoutItemAuditEntry[] = [];

  ownedTreasures.forEach((def, idx) => {
    const isActive = idx < maxActiveRelics;
    const entry = buildEntry(def, {
      equipped: false,
      activePassive: isActive,
      masteryStar: 0,
    });
    if (isActive) {
      activeTreasures.push(entry);
      totalEquippedEp10 += entry.ep10;
      totalEquippedFep += entry.fep;
    } else {
      inactiveTreasures.push(entry);
    }
  });

  const backpackCandidates = backpackGear.map((def) =>
    buildEntry(def, {
      equipped: false,
      activePassive: false,
      masteryStar: 0,
    })
  );

  return {
    charId: char.id,
    equippedSlots,
    activeTreasures,
    inactiveTreasures,
    backpackCandidates,
    totalEquippedEp10: Number(totalEquippedEp10.toFixed(2)),
    totalEquippedFep: Number(totalEquippedFep.toFixed(2)),
    totalMasteryAttrBonus,
    totalTemperSilverInvested,
    remainingTemperSilverCap: Math.max(0, fullTemperCapAllSlots - totalTemperSilverInvested),
  };
}
