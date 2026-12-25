// Unified numerical balance anchor configuration for Iron Reign.
// Belongs to sim-core: depends ONLY on ./formulas and type-only imports from ./types.
// Zero hardcoded pack/item/character/location IDs.

import { clamp } from "./formulas";
import type {
  BattleBondSupportKind,
  DuelPolicy,
  ItemDef,
  TrackId,
  WorldState,
} from "./types";

export type CampaignStageId = "early" | "mid" | "late";

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends ReadonlyArray<unknown>
    ? T[K]
    : T[K] extends object
      ? DeepPartial<T[K]>
      : T[K];
};

export interface DuelPolicyMatchupEntry {
  readonly atkMult: number;
  readonly advantage: "self" | "opp" | "even";
  readonly parryCounter?: boolean;
  readonly interrupt?: boolean;
}

export interface EconomyBalanceConfig {
  readonly caravan: {
    readonly maxConcurrentByRank: readonly [number, number, number, number, number];
    readonly escortFeeRate: number;
    readonly distanceFeePerHop: number;
    readonly sellMultiplierSoftCapKnee: number;
    readonly sellMultiplierPostKneeSlope: number;
    readonly maxSellMultiplierCap: number;
    readonly bulkSlippagePivotQty: number;
    readonly marketTaxRate: number;
    readonly guildTitheRate: number;
    readonly monthlyMeritCap: number;
  };
  readonly macro: {
    readonly garrisonSilverUpkeepPerTroop: number;
    readonly garrisonGrainUpkeepPerTroop: number;
    readonly fortMaintenanceRate: number;
    readonly autumnHarvestFactor: number;
    readonly delegationEconomyBaseGain: number;
    readonly delegationEconomyMaxGain: number;
    readonly delegationEconomySoftCapRatio: number;
    readonly delegationEconomyPostCapSlope: number;
    readonly missionTreasuryDrawShare: number;
    readonly bountyOrgCutRate: number;
    readonly bountySameTargetCooldownDays: number;
    readonly npcLifestyleThreshold: number;
    readonly npcLifestyleMonthlyRate: number;
    readonly npcLifestyleTaxReturnShare: number;
    readonly softLocationTreasuryCap: number;
    readonly softLocationGranaryCap: number;
    readonly softOrgTreasuryCap: number;
    readonly softOrgGranaryCap: number;
    readonly softPersonalWealthCap: number;
  };
  readonly sinks: {
    readonly personalRetainerUpkeepByRank: readonly [number, number, number, number, number];
    readonly temperCostByStar: readonly [number, number, number];
    readonly temperAttrBonusByStar: readonly [number, number, number];
    readonly rareCatalogMarkupByTier: readonly [number, number, number, number];
    readonly disasterReliefCostTiers: readonly [number, number, number];
    readonly regionalIntelNetworkCost: number;
    readonly regionalIntelDurationDays: number;
  };
}

export interface CareerBalanceConfig {
  readonly meritThresholds: readonly [number, number, number, number];
  readonly sideMeritMonthlySoftCap: number;
  readonly sideMeritPostCapSlope: number;
  readonly stipendByTrackAndRank: Readonly<
    Record<TrackId, readonly [number, number, number, number, number]>
  >;
}

export interface BalanceConfig {
  readonly stageThresholdsDays: {
    readonly mid: number;
    readonly late: number;
  };
  readonly progression: {
    readonly statMin: number;
    readonly statBaseCap: number;
    readonly statEffectiveCap: number;
    readonly artMin: number;
    readonly artBaseCap: number;
    readonly artEffectiveCap: number;
    readonly sixArtsXpThresholds: readonly [number, number, number, number];
    readonly maxActivePassiveRelics: number;
    readonly steedSpeedBase: number;
    readonly steedSpeedPerTier: number;
    readonly trainingGainCurveKnots: ReadonlyArray<readonly [number, number]>;
  };
  readonly itemization: {
    readonly artToStatEquiv: number;
    readonly armorTierIntrinsicEp: readonly [number, number, number, number];
    readonly steedTierIntrinsicEp: readonly [number, number, number, number];
    readonly manualCardTierWeight: number;
    readonly manualInnerArtTierWeight: number;
    readonly manualDualUnlockBonus: number;
    readonly maxIntraTierCostDispersion: number;
  };
  readonly duel: {
    readonly staminaCost: number;
    readonly minHealth: number;
    readonly dailyVoluntaryLimit: number;
    readonly maxBouts: number;
    readonly escortMaxBouts: number;
    readonly initialSpiritSymmetric: number;
    readonly nightRaidBaseSpirit: number;
    readonly nightRaidStealthSpiritScale: number;
    readonly hpAnchor: {
      readonly base: number;
      readonly vipBase: number;
      readonly guardMookHpMult: number;
      readonly martialScale: number;
      readonly commandScale: number;
      readonly combatArtScale: number;
      readonly armorTierBonus: readonly [number, number, number, number];
    };
    readonly strikeAnchor: {
      readonly martialScale: number;
      readonly combatArtScale: number;
      readonly defMartialMitigation: number;
      readonly defCommandMitigation: number;
      readonly flatBase: number;
      readonly softCapKnee: number;
      readonly softCapSlope: number;
    };
    readonly policyMatrix: Readonly<
      Record<DuelPolicy, Readonly<Record<DuelPolicy, DuelPolicyMatchupEntry>>>
    >;
    readonly spiritGain: {
      readonly focusVsDefensive: number;
      readonly focusNormal: number;
      readonly focusInterrupted: number;
      readonly defensive: number;
      readonly defaultPolicy: number;
      readonly qiRegenScale: number;
      readonly interruptDrain: number;
      readonly resonanceRefund: number;
    };
    readonly focusChargeMult: number;
    readonly focusChargeCritBonus: number;
    readonly resonanceMult: number;
    readonly stunnedAtkMult: number;
    readonly finisher: {
      readonly baseSpiritCost: number;
      readonly apCostSpiritWeight: number;
      readonly qiCostSpiritWeight: number;
      readonly maxSpiritCost: number;
      readonly healSpiritCost: number;
      readonly tierCooldowns: readonly [number, number, number, number];
      readonly fastAp1Tier3Cooldown: number;
      readonly healBaseBonus: number;
      readonly healCombatArtScale: number;
    };
    readonly passives: {
      readonly bati: { readonly initialGuard: number; readonly dmgMult: number };
      readonly huti: {
        readonly initialGuard: number;
        readonly boutGuard: number;
        readonly dmgMult: number;
      };
      readonly counter_guard: {
        readonly initialGuard: number;
        readonly defGuard: number;
        readonly dmgMult: number;
        readonly riposteBonus: number;
      };
      readonly stance_master: {
        readonly advMult: number;
        readonly evenMult: number;
        readonly advSpirit: number;
      };
      readonly berserk_low_hp: {
        readonly midHpRatio: number;
        readonly midMult: number;
        readonly lowHpRatio: number;
        readonly lowMult: number;
        readonly lowHitSpirit: number;
      };
      readonly crippled_surge: {
        readonly hpRatio: number;
        readonly lowMult: number;
        readonly traitMult: number;
        readonly boutGuard: number;
      };
      readonly qi_leech: {
        readonly drainHit: number;
        readonly drainFin: number;
        readonly gainHit: number;
        readonly gainFin: number;
        readonly healHit: number;
        readonly healFin: number;
      };
      readonly frost_slow: {
        readonly drainHit: number;
        readonly drainFin: number;
        readonly slowAtkMult: number;
        readonly regenPenalty: number;
      };
      readonly regen_hp: { readonly minHeal: number; readonly maxHpRatio: number };
    };
    readonly fieldOpEnemyScaleMultiplier: number;
  };
  readonly battle: {
    readonly maxTurns: number;
    readonly gateHpByLocType: {
      readonly default: number;
      readonly stronghold: number;
      readonly pass: number;
    };
    readonly siegeGateStageMult: number;
    readonly troopPowerExponent: number;
    readonly troopPowerCoeff: number;
    readonly divisionOverstackThreshold: number;
    readonly divisionOverstackPenaltyPerExtra: number;
    readonly defenseArmorScale: number;
    readonly defenseArmorOffset: number;
    readonly counterStrongMult: number;
    readonly counterWeakMult: number;
    readonly cavalryPlainChargeMult: number;
    readonly cavalryPlainBaseMult: number;
    readonly deadSquadPlainExposedMult: number;
    readonly deadSquadCoverStrikeMult: number;
    readonly formationAdvMult: number;
    readonly formationDisadvMult: number;
    readonly squareDefMult: number;
    readonly combinedTacticalCap: number;
    readonly bondMultipliers: Readonly<
      Record<
        BattleBondSupportKind,
        { readonly pincer: number; readonly rally: number; readonly priority: number }
      >
    >;
    readonly autoResolve: {
      readonly lanchesterExponent: number;
      readonly sharpness: number;
      readonly rangedAdvantageMult: number;
      readonly mobilityFieldMult: number;
      readonly counterMaxSwing: number;
    };
  };
  readonly rhetoric: {
    readonly composureAnchor: {
      readonly base: number;
      readonly intellectScale: number;
      readonly politicsScale: number;
      readonly rhetoricScale: number;
      readonly min: number;
      readonly max: number;
    };
    readonly cardPower: {
      readonly base: number;
      readonly intellectScale: number;
      readonly charmScale: number;
      readonly rhetoricScale: number;
      readonly matchedMult: number;
      readonly mismatchedMult: number;
      readonly fearedMult: number;
      readonly repetitionMult: number;
      readonly intellectArmorConst: number;
      readonly clashWinMult: number;
      readonly clashLoseMult: number;
      readonly oppMatchedGuardMult: number;
      readonly oppUnmatchedPunishMult: number;
    };
  };
  readonly economy: EconomyBalanceConfig;
  readonly career: CareerBalanceConfig;
}

export const DEFAULT_BALANCE_CONFIG: BalanceConfig = {
  stageThresholdsDays: {
    mid: 360,
    late: 1080,
  },
  progression: {
    statMin: 1,
    statBaseCap: 100,
    statEffectiveCap: 120,
    artMin: 1,
    artBaseCap: 5,
    artEffectiveCap: 6,
    sixArtsXpThresholds: [100, 150, 220, 300],
    maxActivePassiveRelics: 2,
    steedSpeedBase: 1.04,
    steedSpeedPerTier: 0.08,
    trainingGainCurveKnots: [
      [1, 1.0],
      [78, 1.0],
      [85, 0.52],
      [92, 0.22],
      [100, 0.0],
    ],
  },
  itemization: {
    artToStatEquiv: 10,
    armorTierIntrinsicEp: [0, 2, 4, 6],
    steedTierIntrinsicEp: [0, 4, 7, 10],
    manualCardTierWeight: 12,
    manualInnerArtTierWeight: 10,
    manualDualUnlockBonus: 8,
    maxIntraTierCostDispersion: 0.18,
  },
  duel: {
    staminaCost: 14,
    minHealth: 20,
    dailyVoluntaryLimit: 3,
    maxBouts: 10,
    escortMaxBouts: 8,
    initialSpiritSymmetric: 30,
    nightRaidBaseSpirit: 30,
    nightRaidStealthSpiritScale: 8,
    hpAnchor: {
      base: 160,
      vipBase: 125,
      guardMookHpMult: 0.85,
      martialScale: 1.02,
      commandScale: 0.28,
      combatArtScale: 18,
      armorTierBonus: [0, 8, 16, 26],
    },
    strikeAnchor: {
      martialScale: 0.35,
      combatArtScale: 4.6,
      defMartialMitigation: 0.09,
      defCommandMitigation: 0.05,
      flatBase: 9,
      softCapKnee: 56,
      softCapSlope: 0.68,
    },
    policyMatrix: {
      aggressive: {
        aggressive: { atkMult: 1.22, advantage: "even" },
        defensive: { atkMult: 0.54, advantage: "opp" },
        focus: { atkMult: 1.15, advantage: "even" },
        feint: { atkMult: 1.36, advantage: "self" },
      },
      defensive: {
        aggressive: { atkMult: 1.04, advantage: "self", parryCounter: true },
        defensive: { atkMult: 0.65, advantage: "even" },
        focus: { atkMult: 0.64, advantage: "opp" },
        feint: { atkMult: 0.95, advantage: "even" },
      },
      focus: {
        aggressive: { atkMult: 0.85, advantage: "even" },
        defensive: { atkMult: 1.1, advantage: "self" },
        focus: { atkMult: 0.85, advantage: "even" },
        feint: { atkMult: 0.7, advantage: "opp" },
      },
      feint: {
        aggressive: { atkMult: 0.74, advantage: "opp" },
        defensive: { atkMult: 0.95, advantage: "even" },
        focus: { atkMult: 1.34, advantage: "self", interrupt: true },
        feint: { atkMult: 1.0, advantage: "even" },
      },
    },
    spiritGain: {
      focusVsDefensive: 40,
      focusNormal: 34,
      focusInterrupted: 8,
      defensive: 20,
      defaultPolicy: 16,
      qiRegenScale: 3,
      interruptDrain: 16,
      resonanceRefund: 8,
    },
    focusChargeMult: 1.32,
    focusChargeCritBonus: 0.1,
    resonanceMult: 1.14,
    stunnedAtkMult: 0.62,
    finisher: {
      baseSpiritCost: 28,
      apCostSpiritWeight: 8,
      qiCostSpiritWeight: 13,
      maxSpiritCost: 78,
      healSpiritCost: 36,
      tierCooldowns: [2, 2, 3, 4],
      fastAp1Tier3Cooldown: 3,
      healBaseBonus: 26,
      healCombatArtScale: 6,
    },
    passives: {
      bati: { initialGuard: 10, dmgMult: 0.88 },
      huti: { initialGuard: 14, boutGuard: 6, dmgMult: 0.91 },
      counter_guard: { initialGuard: 8, defGuard: 8, dmgMult: 0.94, riposteBonus: 8 },
      stance_master: { advMult: 1.3, evenMult: 1.07, advSpirit: 5 },
      berserk_low_hp: {
        midHpRatio: 0.75,
        midMult: 1.14,
        lowHpRatio: 0.5,
        lowMult: 1.3,
        lowHitSpirit: 4,
      },
      crippled_surge: { hpRatio: 0.65, lowMult: 1.26, traitMult: 1.16, boutGuard: 4 },
      qi_leech: {
        drainHit: 7,
        drainFin: 11,
        gainHit: 8,
        gainFin: 13,
        healHit: 6,
        healFin: 11,
      },
      frost_slow: { drainHit: 6, drainFin: 10, slowAtkMult: 0.86, regenPenalty: 3 },
      regen_hp: { minHeal: 7, maxHpRatio: 0.055 },
    },
    fieldOpEnemyScaleMultiplier: 1.0,
  },
  battle: {
    maxTurns: 25,
    gateHpByLocType: {
      default: 360,
      stronghold: 420,
      pass: 520,
    },
    siegeGateStageMult: 1.0,
    troopPowerExponent: 0.85,
    troopPowerCoeff: 0.84,
    divisionOverstackThreshold: 3,
    divisionOverstackPenaltyPerExtra: 0.06,
    defenseArmorScale: 0.72,
    defenseArmorOffset: 12,
    counterStrongMult: 1.32,
    counterWeakMult: 0.74,
    cavalryPlainChargeMult: 1.32,
    cavalryPlainBaseMult: 1.16,
    deadSquadPlainExposedMult: 1.08,
    deadSquadCoverStrikeMult: 1.15,
    formationAdvMult: 1.12,
    formationDisadvMult: 0.92,
    squareDefMult: 0.94,
    combinedTacticalCap: 1.3,
    bondMultipliers: {
      sworn: { pincer: 1.22, rally: 4, priority: 4 },
      mentor: { pincer: 1.15, rally: 3, priority: 3 },
      savior: { pincer: 1.1, rally: 3, priority: 2 },
      companion: { pincer: 1.1, rally: 2, priority: 1 },
    },
    autoResolve: {
      lanchesterExponent: 0.85,
      sharpness: 1.65,
      rangedAdvantageMult: 1.18,
      mobilityFieldMult: 1.12,
      counterMaxSwing: 0.3,
    },
  },
  rhetoric: {
    composureAnchor: {
      base: 88,
      intellectScale: 0.34,
      politicsScale: 0.12,
      rhetoricScale: 7.0,
      min: 95,
      max: 155,
    },
    cardPower: {
      base: 11.5,
      intellectScale: 0.11,
      charmScale: 0.1,
      rhetoricScale: 3.7,
      matchedMult: 1.45,
      mismatchedMult: 0.85,
      fearedMult: 1.35,
      repetitionMult: 0.72,
      intellectArmorConst: 240,
      clashWinMult: 1.35,
      clashLoseMult: 0.72,
      oppMatchedGuardMult: 0.84,
      oppUnmatchedPunishMult: 1.14,
    },
  },
  economy: {
    caravan: {
      maxConcurrentByRank: [1, 1, 2, 2, 3],
      escortFeeRate: 0.08,
      distanceFeePerHop: 18,
      sellMultiplierSoftCapKnee: 1.32,
      sellMultiplierPostKneeSlope: 0.25,
      maxSellMultiplierCap: 1.48,
      bulkSlippagePivotQty: 10,
      marketTaxRate: 0.06,
      guildTitheRate: 0.12,
      monthlyMeritCap: 32,
    },
    macro: {
      garrisonSilverUpkeepPerTroop: 0.028,
      garrisonGrainUpkeepPerTroop: 0.175,
      fortMaintenanceRate: 1.1,
      autumnHarvestFactor: 0.056,
      delegationEconomyBaseGain: 55,
      delegationEconomyMaxGain: 110,
      delegationEconomySoftCapRatio: 0.75,
      delegationEconomyPostCapSlope: 0.25,
      missionTreasuryDrawShare: 0.65,
      bountyOrgCutRate: 0.3,
      bountySameTargetCooldownDays: 90,
      npcLifestyleThreshold: 2000,
      npcLifestyleMonthlyRate: 0.048,
      npcLifestyleTaxReturnShare: 0.35,
      softLocationTreasuryCap: 50_000,
      softLocationGranaryCap: 60_000,
      softOrgTreasuryCap: 150_000,
      softOrgGranaryCap: 180_000,
      softPersonalWealthCap: 120_000,
    },
    sinks: {
      personalRetainerUpkeepByRank: [0, 0, 85, 175, 290],
      temperCostByStar: [850, 2200, 4400],
      temperAttrBonusByStar: [2, 5, 9],
      rareCatalogMarkupByTier: [1.0, 1.35, 1.65, 2.05],
      disasterReliefCostTiers: [450, 950, 1800],
      regionalIntelNetworkCost: 480,
      regionalIntelDurationDays: 60,
    },
  },
  career: {
    meritThresholds: [100, 250, 500, 900],
    sideMeritMonthlySoftCap: 45,
    sideMeritPostCapSlope: 0.2,
    stipendByTrackAndRank: {
      court: [40, 90, 180, 320, 550],
      sect: [25, 60, 130, 240, 420],
      merchant: [35, 85, 175, 340, 600],
      outlaw: [30, 75, 150, 280, 480],
    },
  },
};

export const BALANCE_CONFIG: BalanceConfig = DEFAULT_BALANCE_CONFIG;

export const STAGE_BALANCE_OVERRIDES: Readonly<
  Record<CampaignStageId, DeepPartial<BalanceConfig>>
> = {
  early: {},
  mid: {
    duel: {
      fieldOpEnemyScaleMultiplier: 1.06,
    },
    battle: {
      siegeGateStageMult: 1.05,
    },
  },
  late: {
    duel: {
      fieldOpEnemyScaleMultiplier: 1.14,
    },
    battle: {
      siegeGateStageMult: 1.15,
    },
  },
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepMergeConfig<T>(base: T, override?: DeepPartial<T>): T {
  if (!override || !isPlainObject(base) || !isPlainObject(override)) {
    return base;
  }
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const key of Object.keys(override)) {
    const patchVal = (override as Record<string, unknown>)[key];
    if (patchVal === undefined) continue;
    const baseVal = out[key];
    if (isPlainObject(baseVal) && isPlainObject(patchVal)) {
      out[key] = deepMergeConfig(baseVal, patchVal as DeepPartial<typeof baseVal>);
    } else {
      out[key] = patchVal;
    }
  }
  return out as T;
}

const STAGE_CONFIG_CACHE: Readonly<Record<CampaignStageId, BalanceConfig>> = {
  early: deepMergeConfig(DEFAULT_BALANCE_CONFIG, STAGE_BALANCE_OVERRIDES.early),
  mid: deepMergeConfig(DEFAULT_BALANCE_CONFIG, STAGE_BALANCE_OVERRIDES.mid),
  late: deepMergeConfig(DEFAULT_BALANCE_CONFIG, STAGE_BALANCE_OVERRIDES.late),
};

const activeOverrideStack: Array<DeepPartial<BalanceConfig>> = [];

/**
 * Resolves the campaign progression stage ("early" | "mid" | "late") from totalDays.
 */
export function resolveCampaignStage(totalDays: number): CampaignStageId {
  const days = Number.isFinite(totalDays) ? Math.max(0, totalDays) : 0;
  const thresholds = DEFAULT_BALANCE_CONFIG.stageThresholdsDays;
  if (days >= thresholds.late) return "late";
  if (days >= thresholds.mid) return "mid";
  return "early";
}

/**
 * Returns the effective BalanceConfig for a given WorldState/day count, merging
 * stage overrides, any active scoped `withBalanceOverride` layers, and an optional
 * per-call customOverride.
 */
export function getBalanceConfig(
  stateOrDays?: Pick<WorldState, "totalDays"> | number,
  customOverride?: DeepPartial<BalanceConfig>
): BalanceConfig {
  const days =
    typeof stateOrDays === "number"
      ? stateOrDays
      : stateOrDays && typeof stateOrDays.totalDays === "number"
        ? stateOrDays.totalDays
        : 0;
  const stage = resolveCampaignStage(days);
  let resolved = STAGE_CONFIG_CACHE[stage];

  for (const layer of activeOverrideStack) {
    resolved = deepMergeConfig(resolved, layer);
  }
  if (customOverride) {
    resolved = deepMergeConfig(resolved, customOverride);
  }
  return resolved;
}

/**
 * Runs `fn` under a scoped balance override layer that is guaranteed to pop on exit,
 * leaving zero global pollution for tests and headless balance sweeps.
 */
export function withBalanceOverride<T>(
  override: DeepPartial<BalanceConfig>,
  fn: () => T
): T {
  activeOverrideStack.push(override);
  try {
    return fn();
  } finally {
    activeOverrideStack.pop();
  }
}

/**
 * Computes the standardized EP10 effective budget score for any item definition
 * using strictly structural properties (statBonus, artBonus, tier, affinityValue,
 * grantsCardId, grantsInnerArtId) — zero hardcoded item IDs.
 */
export function evaluateItemEffectiveBudget(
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

  let artSum = 0;
  if (item.artBonus) {
    for (const val of Object.values(item.artBonus)) {
      if (typeof val === "number" && Number.isFinite(val)) {
        artSum += val;
      }
    }
  }

  const baseEp = statSum + artSum * cfg.itemization.artToStatEquiv;
  const tierIdx = Math.round(clamp(item.tier, 0, 3));

  if (item.kind === "armor") {
    return Number((baseEp + (cfg.itemization.armorTierIntrinsicEp[tierIdx] ?? 0)).toFixed(2));
  }
  if (item.kind === "steed") {
    return Number((baseEp + (cfg.itemization.steedTierIntrinsicEp[tierIdx] ?? 0)).toFixed(2));
  }
  if (item.kind === "manual") {
    const tier = clamp(item.tier, 1, 4);
    const hasCard = Boolean(item.grantsCardId);
    const hasInnerArt = Boolean(item.grantsInnerArtId);
    const dualBonus = hasCard && hasInnerArt ? cfg.itemization.manualDualUnlockBonus : 0;
    const manualScore =
      (hasCard ? tier * cfg.itemization.manualCardTierWeight : 0) +
      (hasInnerArt ? tier * cfg.itemization.manualInnerArtTierWeight : 0) +
      dualBonus;
    return Number((manualScore + baseEp).toFixed(2));
  }
  if (item.kind === "gift" || item.kind === "specialty") {
    const affinity =
      typeof item.affinityValue === "number" && Number.isFinite(item.affinityValue)
        ? Math.max(0, item.affinityValue)
        : 0;
    return Number((affinity + baseEp).toFixed(2));
  }

  // weapon & treasure
  return Number(baseEp.toFixed(2));
}
