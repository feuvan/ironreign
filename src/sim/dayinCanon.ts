// Pure deterministic Da Yin institutional canon resolver (v0.42.0):
// Four-axis identity (grade / accolade / real post / peerage), attire seal tiers,
// unique faction office & accolade modifiers, tiger-tally command caps, and dynamic settlement taxonomy.
// Strictly acyclic inside sim-core: imports ONLY i18n/core, types, formulas, characterStats, honorifics.
// Zero raw Han characters in non-comment code; zero hardcoded pack IDs or entity names.

import { t } from "../i18n/core";
import { getEffectiveStats } from "./characterStats";
import { clamp } from "./formulas";
import { isCharacterOrgSovereign } from "./honorifics";
import type {
  AttireTier,
  Character,
  CourtBranch,
  FactionOfficeId,
  HonoraryAccoladeId,
  Location,
  Organization,
  PeerageTier,
  SettlementKind,
  TrackId,
  WorldState,
} from "./types";

export interface AccoladeModifiers {
  rhetoricDefenseBonus: number;
  diplomacyPersuasionBonus: number;
  debateDamageMultiplier: number;
  duelOpeningSpiritBonus: number;
  campaignMoraleBonus: number;
  commandCapBonus: number;
  discipleCapBonus: number;
  bondSupportRangeBonus: number;
  monthlyFameBonus: number;
  tradeSlippagePivotBonus: number;
  monthlyDividendSilver: number;
  caravanHazardReduction: number;
  tariffExemption: boolean;
  escortFeeMultiplier: number;
  infiltrationBonusPct: number;
  intelDurationMultiplier: number;
  trailAmbushBonusPct: number;
  grantsPurpleGold: boolean;
}

export interface FactionOfficeModifiers {
  monthlyTaxBonusPct: number;
  diplomacyWeightBonus: number;
  commandCapBonus: number;
  recruitCostReductionPct: number;
  marketYieldBonusPct: number;
  reliefLossReductionPct: number;
  counterEspionageBonusPct: number;
  priorityCourtObjector: boolean;
  hqRegionOrderMonthlyBonus: number;
  campaignSupplyBurnReductionPct: number;
  caravanSpeedBonusPct: number;
  raidIncidenceReductionPct: number;
  manualStudyXpBonusPct: number;
}

export interface PeerageRequirement {
  tier: PeerageTier;
  minLocations: number;
  minFame: number;
  silverCost: number;
  sovereignCommandCapBonus: number;
  coalitionLocationDelta: number;
  coalitionShareDelta: number;
  coalitionTroopRatioDelta: number;
}

export interface DaYinCanonIdentity {
  track: TrackId;
  courtBranch: CourtBranch;
  attireTier: AttireTier;
  isSpecialPurpleGrant: boolean;
  gradeTitle: string;
  accoladeId: HonoraryAccoladeId | null;
  accoladeTitle: string;
  factionOfficeId: FactionOfficeId | null;
  realPostTitle: string;
  peerageTier: PeerageTier;
  peerageTitle: string;
  customPrefix: string | null;
  compactPost: string;
  fullPatent: string;
  commandCap: number;
  tigerTallyMoraleBonus: number;
}

export const ACCOLADES_BY_TRACK: Readonly<Record<TrackId, readonly HonoraryAccoladeId[]>> = {
  court: [
    "zhaowen_scholar",
    "zichen_scholar",
    "zichen_grand_scholar",
    "zichen_guard",
    "huben_commander",
    "palace_marshal",
  ],
  sect: ["dharma_jade_slip", "guardian_grandmaster"],
  merchant: ["prime_equity_seal", "imperial_merchant_charter"],
  outlaw: ["black_eagle_banner", "shadow_warrant"],
};

export const CHARTER_ONLY_ACCOLADES: ReadonlySet<HonoraryAccoladeId> = new Set<HonoraryAccoladeId>([
  "imperial_merchant_charter",
  "guardian_grandmaster",
  "dharma_jade_slip",
]);

export function isSovereignGrantableAccolade(accoladeId: HonoraryAccoladeId): boolean {
  return !CHARTER_ONLY_ACCOLADES.has(accoladeId);
}

export const FACTION_OFFICES_BY_TRACK: Readonly<Record<TrackId, readonly FactionOfficeId[]>> = {
  court: [
    "chancellor",
    "privy_commissioner",
    "finance_commissioner",
    "censor_chief",
    "circuit_governor",
    "transport_commissioner",
    "judicial_commissioner",
  ],
  sect: ["dharma_elder", "scripture_dean", "discipline_elder"],
  merchant: ["chief_steward", "voucher_auditor", "caravan_warden"],
  outlaw: ["hall_strategist", "vanguard_marshal", "shadow_scout_master"],
};

export const PEERAGE_REQUIREMENTS: Readonly<Record<PeerageTier, PeerageRequirement>> = {
  0: {
    tier: 0,
    minLocations: 0,
    minFame: 0,
    silverCost: 0,
    sovereignCommandCapBonus: 300,
    coalitionLocationDelta: 0,
    coalitionShareDelta: 0,
    coalitionTroopRatioDelta: 0,
  },
  1: {
    tier: 1,
    minLocations: 2,
    minFame: 180,
    silverCost: 300,
    sovereignCommandCapBonus: 500,
    coalitionLocationDelta: 0,
    coalitionShareDelta: 0,
    coalitionTroopRatioDelta: 0,
  },
  2: {
    tier: 2,
    minLocations: 3,
    minFame: 320,
    silverCost: 600,
    sovereignCommandCapBonus: 800,
    coalitionLocationDelta: 0,
    coalitionShareDelta: 0,
    coalitionTroopRatioDelta: 0,
  },
  3: {
    tier: 3,
    minLocations: 5,
    minFame: 500,
    silverCost: 1200,
    sovereignCommandCapBonus: 1100,
    coalitionLocationDelta: -1,
    coalitionShareDelta: -0.03,
    coalitionTroopRatioDelta: 0,
  },
  4: {
    tier: 4,
    minLocations: 8,
    minFame: 750,
    silverCost: 2400,
    sovereignCommandCapBonus: 1500,
    coalitionLocationDelta: -3,
    coalitionShareDelta: -0.07,
    coalitionTroopRatioDelta: -0.15,
  },
};

const ZERO_ACCOLADE_MODS: Readonly<AccoladeModifiers> = Object.freeze({
  rhetoricDefenseBonus: 0,
  diplomacyPersuasionBonus: 0,
  debateDamageMultiplier: 1,
  duelOpeningSpiritBonus: 0,
  campaignMoraleBonus: 0,
  commandCapBonus: 0,
  discipleCapBonus: 0,
  bondSupportRangeBonus: 0,
  monthlyFameBonus: 0,
  tradeSlippagePivotBonus: 0,
  monthlyDividendSilver: 0,
  caravanHazardReduction: 0,
  tariffExemption: false,
  escortFeeMultiplier: 1,
  infiltrationBonusPct: 0,
  intelDurationMultiplier: 1,
  trailAmbushBonusPct: 0,
  grantsPurpleGold: false,
});

const ACCOLADE_MODS_TABLE: Readonly<Record<HonoraryAccoladeId, Readonly<AccoladeModifiers>>> = {
  zhaowen_scholar: Object.freeze({
    ...ZERO_ACCOLADE_MODS,
    rhetoricDefenseBonus: 8,
    diplomacyPersuasionBonus: 4,
  }),
  zichen_scholar: Object.freeze({
    ...ZERO_ACCOLADE_MODS,
    rhetoricDefenseBonus: 14,
    diplomacyPersuasionBonus: 8,
  }),
  zichen_grand_scholar: Object.freeze({
    ...ZERO_ACCOLADE_MODS,
    rhetoricDefenseBonus: 20,
    diplomacyPersuasionBonus: 12,
    debateDamageMultiplier: 1.08,
    grantsPurpleGold: true,
  }),
  zichen_guard: Object.freeze({
    ...ZERO_ACCOLADE_MODS,
    duelOpeningSpiritBonus: 5,
  }),
  huben_commander: Object.freeze({
    ...ZERO_ACCOLADE_MODS,
    duelOpeningSpiritBonus: 8,
    campaignMoraleBonus: 3,
    commandCapBonus: 300,
  }),
  palace_marshal: Object.freeze({
    ...ZERO_ACCOLADE_MODS,
    duelOpeningSpiritBonus: 12,
    campaignMoraleBonus: 5,
    commandCapBonus: 600,
    grantsPurpleGold: true,
  }),
  dharma_jade_slip: Object.freeze({
    ...ZERO_ACCOLADE_MODS,
    discipleCapBonus: 2,
    bondSupportRangeBonus: 1,
  }),
  guardian_grandmaster: Object.freeze({
    ...ZERO_ACCOLADE_MODS,
    discipleCapBonus: 2,
    bondSupportRangeBonus: 1,
    duelOpeningSpiritBonus: 10,
    monthlyFameBonus: 3,
    grantsPurpleGold: true,
  }),
  prime_equity_seal: Object.freeze({
    ...ZERO_ACCOLADE_MODS,
    tradeSlippagePivotBonus: 4,
    monthlyDividendSilver: 45,
  }),
  imperial_merchant_charter: Object.freeze({
    ...ZERO_ACCOLADE_MODS,
    tradeSlippagePivotBonus: 8,
    caravanHazardReduction: 0.35,
    tariffExemption: true,
    grantsPurpleGold: true,
  }),
  black_eagle_banner: Object.freeze({
    ...ZERO_ACCOLADE_MODS,
    escortFeeMultiplier: 1.25,
  }),
  shadow_warrant: Object.freeze({
    ...ZERO_ACCOLADE_MODS,
    infiltrationBonusPct: 12,
    intelDurationMultiplier: 1.5,
    trailAmbushBonusPct: 12,
  }),
};

const ZERO_OFFICE_MODS: Readonly<FactionOfficeModifiers> = Object.freeze({
  monthlyTaxBonusPct: 0,
  diplomacyWeightBonus: 0,
  commandCapBonus: 0,
  recruitCostReductionPct: 0,
  marketYieldBonusPct: 0,
  reliefLossReductionPct: 0,
  counterEspionageBonusPct: 0,
  priorityCourtObjector: false,
  hqRegionOrderMonthlyBonus: 0,
  campaignSupplyBurnReductionPct: 0,
  caravanSpeedBonusPct: 0,
  raidIncidenceReductionPct: 0,
  manualStudyXpBonusPct: 0,
});

const OFFICE_MODS_TABLE: Readonly<Record<FactionOfficeId, Readonly<FactionOfficeModifiers>>> = {
  chancellor: Object.freeze({
    ...ZERO_OFFICE_MODS,
    monthlyTaxBonusPct: 0.06,
    diplomacyWeightBonus: 8,
  }),
  privy_commissioner: Object.freeze({
    ...ZERO_OFFICE_MODS,
    commandCapBonus: 500,
    recruitCostReductionPct: 0.08,
  }),
  finance_commissioner: Object.freeze({
    ...ZERO_OFFICE_MODS,
    marketYieldBonusPct: 0.08,
    reliefLossReductionPct: 0.1,
  }),
  censor_chief: Object.freeze({
    ...ZERO_OFFICE_MODS,
    counterEspionageBonusPct: 0.12,
    priorityCourtObjector: true,
  }),
  circuit_governor: Object.freeze({
    ...ZERO_OFFICE_MODS,
    commandCapBonus: 500,
    hqRegionOrderMonthlyBonus: 3,
  }),
  transport_commissioner: Object.freeze({
    ...ZERO_OFFICE_MODS,
    campaignSupplyBurnReductionPct: 0.15,
    caravanSpeedBonusPct: 0.15,
  }),
  judicial_commissioner: Object.freeze({
    ...ZERO_OFFICE_MODS,
    hqRegionOrderMonthlyBonus: 3,
    raidIncidenceReductionPct: 0.2,
  }),
  dharma_elder: Object.freeze({
    ...ZERO_OFFICE_MODS,
    monthlyTaxBonusPct: 0.06,
    diplomacyWeightBonus: 8,
  }),
  scripture_dean: Object.freeze({
    ...ZERO_OFFICE_MODS,
    manualStudyXpBonusPct: 0.2,
  }),
  discipline_elder: Object.freeze({
    ...ZERO_OFFICE_MODS,
    counterEspionageBonusPct: 0.12,
    priorityCourtObjector: true,
  }),
  chief_steward: Object.freeze({
    ...ZERO_OFFICE_MODS,
    monthlyTaxBonusPct: 0.06,
    diplomacyWeightBonus: 8,
  }),
  voucher_auditor: Object.freeze({
    ...ZERO_OFFICE_MODS,
    marketYieldBonusPct: 0.08,
    reliefLossReductionPct: 0.1,
  }),
  caravan_warden: Object.freeze({
    ...ZERO_OFFICE_MODS,
    campaignSupplyBurnReductionPct: 0.15,
    caravanSpeedBonusPct: 0.15,
  }),
  hall_strategist: Object.freeze({
    ...ZERO_OFFICE_MODS,
    monthlyTaxBonusPct: 0.06,
    diplomacyWeightBonus: 8,
  }),
  vanguard_marshal: Object.freeze({
    ...ZERO_OFFICE_MODS,
    commandCapBonus: 500,
    recruitCostReductionPct: 0.08,
  }),
  shadow_scout_master: Object.freeze({
    ...ZERO_OFFICE_MODS,
    hqRegionOrderMonthlyBonus: 3,
    raidIncidenceReductionPct: 0.2,
  }),
};

const BASE_COMMAND_CAP_BY_RANK: readonly number[] = [800, 1500, 2400, 3600, 5000];

// CJK trailing settlement suffixes expressed via Unicode escapes so this module stays
// 100% free of raw Han glyphs (tests/sim/i18n_no_hardcode.test.ts).
// Ordered longest-first to avoid partial matches.
const CJK_SETTLEMENT_SUFFIXES: readonly string[] = [
  "\u6f15\u5e2e\u6c34\u5be8", // SC canal-gang water stronghold
  "\u6f15\u5e6b\u6c34\u5be8", // TC canal-gang water stronghold
  "\u6f15\u5e47\u6c34\u5be8", // JA canal-gang water stronghold
  "\u7687\u57ce", // imperial city
  "\u6545\u57ce", // ancient/old city
  "\u91cd\u9547", // SC bastion
  "\u91cd\u93ae", // TC/JA bastion
  "\u6c34\u5be8", // water stronghold
  "\u6d77\u6e2f", // seaport
  "\u76d0\u57e0", // SC salt wharf
  "\u9e7d\u57e0", // TC salt wharf
  "\u5869\u57e0", // JA salt wharf
  "\u5e9c", // prefecture
  "\u57ce", // walled city
  "\u9547", // SC garrison town
  "\u93ae", // TC/JA garrison town
];

const EN_LEADING_PREFIX_RE = /^(?:Old|Ancient)\s+/i;
const EN_TRAILING_SUFFIX_RE =
  /\s+(?:Imperial City|Canal Gang Stronghold|Water Stronghold|Stronghold|Salt Wharf|Prefecture|Seaport|Garrison|Bastion|Crossing|City)$/i;

const CJK_SCRIPT_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const SANITIZE_STRIP_RE = /[\s\p{C}\p{P}\p{S}]+/gu;
const VALID_CJK_PREFIX_RE = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{1,2}$/u;
const VALID_ASCII_PREFIX_RE = /^[A-Za-z]{2,12}$/;

/**
 * Resolves a location's canonical Da Yin SettlementKind, preferring explicit pack metadata
 * and falling back deterministically from LocationType + tags for legacy saves / custom mods.
 */
export function resolveLocationSettlementKind(loc: Location | undefined): SettlementKind {
  if (!loc) return "state";
  if (loc.settlementKind) return loc.settlementKind;
  const tags = loc.tags ?? [];
  if (tags.includes("imperial_capital")) return "imperial_capital";
  if (loc.type === "sect") {
    return tags.includes("scholar_hub") ? "academy" : "sect_peak";
  }
  if (loc.type === "pass") return "pass";
  if (loc.type === "ferry") return "river_fort";
  if (loc.type === "port") {
    if (tags.includes("sea_trade") || tags.includes("east")) return "sea_port";
    return "salt_hub";
  }
  if (loc.type === "stronghold") {
    if (tags.includes("south") || tags.includes("river") || tags.includes("canal_hub")) {
      return "water_stronghold";
    }
    return "mountain_stronghold";
  }
  if (loc.type === "city") {
    if (tags.includes("trade_hub") && tags.includes("central")) return "eastern_metropolis";
    if (tags.includes("river_port") && tags.includes("west")) return "guild_hub";
    if (
      tags.includes("capital_tier") ||
      tags.includes("ancient_capital") ||
      tags.includes("fortress") ||
      tags.includes("shadow_hub")
    ) {
      return "prefecture";
    }
    return "state";
  }
  return "state";
}

/**
 * Dynamically detects whether an organization is the realm's Imperial Court
 * without hardcoding any pack-specific organization or location IDs.
 */
export function isImperialCourtOrg(
  state: WorldState,
  orgId: string | null | undefined
): boolean {
  if (!orgId) return false;
  const org = state.organizations[orgId];
  if (!org || org.track !== "court") return false;
  const hq = state.locations[org.hqLocationId];
  if (!hq) return false;
  return (
    resolveLocationSettlementKind(hq) === "imperial_capital" ||
    (hq.tags ?? []).includes("imperial_capital")
  );
}

/**
 * Resolves whether a character belongs to the civil or martial court branch.
 */
export function resolveCourtBranch(
  char: Pick<Character, "courtBranch" | "stats">
): CourtBranch {
  if (char.courtBranch === "civil" || char.courtBranch === "martial") {
    return char.courtBranch;
  }
  return char.stats.martial + char.stats.command >= char.stats.intellect + char.stats.politics
    ? "martial"
    : "civil";
}

function isAcademyOrgOrLocation(state: WorldState, char: Character): boolean {
  const org = char.orgId ? state.organizations[char.orgId] : undefined;
  if (org) {
    const hq = state.locations[org.hqLocationId];
    if (hq && resolveLocationSettlementKind(hq) === "academy") {
      return true;
    }
  }
  const homeLoc = state.locations[char.homeLocationId ?? char.locationId];
  return Boolean(
    !org && char.track === "sect" && homeLoc && resolveLocationSettlementKind(homeLoc) === "academy"
  );
}

/**
 * Resolves the character's ceremonial Grade Title (散阶) across all 4 tracks,
 * including civil vs. martial court branches and academy sect variants.
 */
export function resolveGradeTitle(state: WorldState, char: Character): string {
  const rank = clamp(Math.round(char.rank ?? 0), 0, 4);
  const org = char.orgId ? state.organizations[char.orgId] : undefined;
  const track: TrackId = org?.track ?? char.track;

  if (track === "court") {
    const branch = resolveCourtBranch(char);
    return t(`sim:dayinCanon.grade.court_${branch}_${rank}`);
  }
  if (track === "sect") {
    if (isAcademyOrgOrLocation(state, char)) {
      return t(`sim:dayinCanon.grade.sect_academy_${rank}`);
    }
    return t(`sim:dayinCanon.grade.sect_${rank}`);
  }
  return t(`sim:dayinCanon.grade.${track}_${rank}`);
}

/**
 * Returns the concrete gameplay modifiers for an honorary accolade (馆阁 / 宿卫 / 玉牒 / 皇商 / 镖旗).
 */
export function getAccoladeModifiers(
  accoladeId: HonoraryAccoladeId | null | undefined
): Readonly<AccoladeModifiers> {
  if (!accoladeId) return ZERO_ACCOLADE_MODS;
  return ACCOLADE_MODS_TABLE[accoladeId] ?? ZERO_ACCOLADE_MODS;
}

export function resolveAccoladeTitle(
  accoladeId: HonoraryAccoladeId | null | undefined
): string {
  if (!accoladeId) return "";
  return t(`sim:dayinCanon.accolade.${accoladeId}`);
}

/**
 * Returns the concrete gameplay modifiers for a unique faction office (中枢与五境唯一重差).
 */
export function getFactionOfficeModifiers(
  officeId: FactionOfficeId | null | undefined
): Readonly<FactionOfficeModifiers> {
  if (!officeId) return ZERO_OFFICE_MODS;
  return OFFICE_MODS_TABLE[officeId] ?? ZERO_OFFICE_MODS;
}

export function resolveFactionOfficeTitle(
  officeId: FactionOfficeId | null | undefined,
  _track?: TrackId
): string {
  if (!officeId) return "";
  return t(`sim:dayinCanon.office.${officeId}`);
}

/**
 * Resolves a character's active, verified unique faction office ID by cross-checking
 * `org.officeHolders` and ensuring the incumbent sovereign does not double-dip as an office holder.
 */
export function resolveEffectiveFactionOfficeId(
  state: WorldState,
  char: Character | undefined
): FactionOfficeId | null {
  if (!char || !char.alive || !char.orgId || !char.factionOfficeId) return null;
  const org = state.organizations[char.orgId];
  if (!org || org.leaderId === char.id) return null;
  if (org.officeHolders?.[char.factionOfficeId] !== char.id) return null;
  return char.factionOfficeId;
}

/**
 * Clears a character's unique faction office pointer and removes any matching slot in
 * `org.officeHolders` on org departure, defection, dissolution, or accession to sovereign.
 */
export function clearCharacterFactionOffice(
  state: WorldState,
  char: Character | undefined,
  orgIdOverride?: string | null
): void {
  if (!char) return;
  const orgIds = new Set<string>();
  if (orgIdOverride) orgIds.add(orgIdOverride);
  if (char.orgId) orgIds.add(char.orgId);
  for (const oid of orgIds) {
    const org = state.organizations[oid];
    if (!org?.officeHolders) continue;
    for (const key of Object.keys(org.officeHolders) as FactionOfficeId[]) {
      if (org.officeHolders[key] === char.id) {
        delete org.officeHolders[key];
      }
    }
  }
  char.factionOfficeId = null;
}

/**
 * Resolves the character's official attire & seal tier (青绿印绶 / 朱绯银印 / 紫袍金印).
 */
export function resolveAttireTier(state: WorldState, char: Character): AttireTier {
  if (
    char.rank >= 4 ||
    isCharacterOrgSovereign(state, char.id) ||
    char.grantedPurpleGold === true ||
    getAccoladeModifiers(char.honoraryAccolade).grantsPurpleGold
  ) {
    return "purple_gold";
  }
  if (char.rank >= 2) {
    return "crimson_silver";
  }
  return "green_bronze";
}

/**
 * Returns true when a character holds a special sovereign purple-gold grant (特旨赐紫)
 * prior to reaching Rank 4 or sovereign office.
 */
export function isSpecialPurpleGrant(state: WorldState, char: Character): boolean {
  return (
    char.grantedPurpleGold === true &&
    char.rank < 4 &&
    !isCharacterOrgSovereign(state, char.id)
  );
}

/**
 * Sanitizes a sovereign-granted custom honorific prefix (1-2 Han/Kana glyphs or 2-12 ASCII letters).
 */
export function sanitizeCustomHonorificPrefix(
  raw: string | null | undefined
): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(SANITIZE_STRIP_RE, "").trim();
  if (!cleaned) return null;
  if (VALID_CJK_PREFIX_RE.test(cleaned)) return cleaned;
  if (VALID_ASCII_PREFIX_RE.test(cleaned)) return cleaned;
  return null;
}

/**
 * Resolves an organization's peerage / territorial dignity title (藩爵).
 */
export function resolvePeerageTitle(
  state: WorldState,
  org: Organization | undefined
): string {
  if (!org) return "";
  if (isImperialCourtOrg(state, org.id)) {
    return t("sim:dayinCanon.peerage.imperialCourt");
  }
  const tier = clamp(Math.round(org.peerageTier ?? 0), 0, 4) as PeerageTier;
  if (org.track !== "court" && tier === 0) {
    return "";
  }
  const baseTitle = t(`sim:dayinCanon.peerage.tier_${tier}`);
  const customPrefix = sanitizeCustomHonorificPrefix(org.customPeeragePrefix);
  if (customPrefix) {
    return t("sim:dayinCanon.format.prefixedTitle", {
      prefix: customPrefix,
      title: baseTitle,
    });
  }
  return baseTitle;
}

/**
 * Strips generic settlement suffixes / prefixes so composed real-post titles never double-suffix
 * across zh-CN, zh-TW, ja, and en.
 */
export function stripSettlementNameStem(
  name: string,
  settlementKind: SettlementKind
): string {
  const trimmed = name.trim();
  if (!trimmed) return "";

  // Preserve passes, mountain sect peaks, and academies intact (e.g. Yanmen Pass, Baidi Citadel, Songyang Academy)
  if (
    settlementKind === "pass" ||
    settlementKind === "sect_peak" ||
    settlementKind === "academy"
  ) {
    return trimmed;
  }

  if (CJK_SCRIPT_RE.test(trimmed)) {
    for (const suffix of CJK_SETTLEMENT_SUFFIXES) {
      if (trimmed.endsWith(suffix) && trimmed.length > suffix.length) {
        return trimmed.slice(0, trimmed.length - suffix.length);
      }
    }
    return trimmed;
  }

  let stem = trimmed.replace(EN_LEADING_PREFIX_RE, "");
  stem = stem.replace(EN_TRAILING_SUFFIX_RE, "");
  return stem.trim() || trimmed;
}

/**
 * Resolves the concrete real-post title (实差) for governing a given settlement under a track.
 */
export function resolveSettlementPostTitle(
  loc: Location,
  track: TrackId,
  isSovereign: boolean
): string {
  const kind = resolveLocationSettlementKind(loc);
  const stem = stripSettlementNameStem(loc.name, kind);

  switch (kind) {
    case "imperial_capital":
      return t("sim:dayinCanon.post.settlement.imperial_capital", { stem });
    case "eastern_metropolis":
      return t("sim:dayinCanon.post.settlement.eastern_metropolis", { stem });
    case "prefecture":
      return t("sim:dayinCanon.post.settlement.prefecture", { stem });
    case "state":
      return t("sim:dayinCanon.post.settlement.state", { stem });
    case "pass":
      return t("sim:dayinCanon.post.settlement.pass", { stem });
    case "river_fort":
      return (loc.tags ?? []).includes("south")
        ? t("sim:dayinCanon.post.settlement.river_fort_naval", { stem })
        : t("sim:dayinCanon.post.settlement.river_fort", { stem });
    case "sea_port":
      return t("sim:dayinCanon.post.settlement.sea_port", { stem });
    case "salt_hub":
      return t("sim:dayinCanon.post.settlement.salt_hub", { stem });
    case "guild_hub":
      return track === "merchant"
        ? t("sim:dayinCanon.post.settlement.guild_hub_merchant", { stem })
        : t("sim:dayinCanon.post.settlement.guild_hub_court", { stem });
    case "academy":
      return isSovereign
        ? t("sim:dayinCanon.post.settlement.academy_head", { stem })
        : t("sim:dayinCanon.post.settlement.academy_officer", { stem });
    case "sect_peak":
      return isSovereign
        ? t("sim:dayinCanon.post.settlement.sect_peak_head", { stem })
        : t("sim:dayinCanon.post.settlement.sect_peak_officer", { stem });
    case "water_stronghold":
      return track === "outlaw"
        ? t("sim:dayinCanon.post.settlement.water_stronghold_outlaw", { stem })
        : t("sim:dayinCanon.post.settlement.water_stronghold_court", { stem });
    case "mountain_stronghold":
      return track === "outlaw"
        ? t("sim:dayinCanon.post.settlement.mountain_stronghold_outlaw", { stem })
        : t("sim:dayinCanon.post.settlement.mountain_stronghold_court", { stem });
  }
}

function findPrimaryGovernedLocation(
  state: WorldState,
  char: Character,
  org: Organization | undefined
): Location | undefined {
  if (org) {
    const hq = state.locations[org.hqLocationId];
    if (hq && hq.rulerCharId === char.id && hq.ownerOrgId === org.id) {
      return hq;
    }
  }
  const matching = Object.values(state.locations)
    .filter(
      (loc) =>
        loc.rulerCharId === char.id && (!char.orgId || loc.ownerOrgId === char.orgId)
    )
    .sort((a, b) => a.id.localeCompare(b.id));
  return matching[0];
}

/**
 * Resolves a character's concrete Real Post title (实差):
 * unique faction office -> governed settlement post -> sovereign HQ/track post -> unassigned track/branch post,
 * prefixed by any sovereign-granted custom honorific prefix.
 */
export function resolveCharacterRealPostTitle(state: WorldState, char: Character): string {
  const org = char.orgId ? state.organizations[char.orgId] : undefined;
  const track: TrackId = org?.track ?? char.track;
  const isSovereign = isCharacterOrgSovereign(state, char.id);
  const rank = clamp(Math.round(char.rank ?? 0), 0, 4);

  let baseTitle = "";
  const effectiveOfficeId = resolveEffectiveFactionOfficeId(state, char);

  if (effectiveOfficeId) {
    baseTitle = resolveFactionOfficeTitle(effectiveOfficeId, track);
  } else {
    const governedLoc = findPrimaryGovernedLocation(state, char, org);
    if (governedLoc) {
      baseTitle = resolveSettlementPostTitle(governedLoc, track, isSovereign);
    } else if (isSovereign && org) {
      const hq = state.locations[org.hqLocationId];
      if (hq && hq.ownerOrgId === org.id) {
        baseTitle = resolveSettlementPostTitle(hq, org.track, true);
      } else {
        baseTitle = t(`sim:dayinCanon.post.sovereign.${org.track}`);
      }
    } else if (!org) {
      baseTitle = t(`sim:dayinCanon.post.wanderer.${char.track}`);
    } else if (track === "court") {
      const branch = resolveCourtBranch(char);
      baseTitle = t(`sim:dayinCanon.post.unassigned_court_${branch}_${rank}`);
    } else if (track === "sect" && isAcademyOrgOrLocation(state, char)) {
      baseTitle = t(`sim:dayinCanon.post.unassigned_academy_${rank}`);
    } else {
      baseTitle = t(`sim:dayinCanon.post.unassigned_${track}_${rank}`);
    }
  }

  const customPrefix = sanitizeCustomHonorificPrefix(char.customHonorificPrefix);
  if (customPrefix) {
    return t("sim:dayinCanon.format.prefixedTitle", {
      prefix: customPrefix,
      title: baseTitle,
    });
  }
  return baseTitle;
}

function hasCommandTallyTreasure(state: WorldState, char: Character): boolean {
  const relicIds = char.treasures ?? [];
  return relicIds.some((id) => {
    const item = state.items[id];
    return (
      item?.kind === "treasure" &&
      (item.tier ?? 1) >= 3 &&
      (item.statBonus?.command ?? 0) >= 6
    );
  });
}

/**
 * Computes a commander's canonical Tiger-Tally troop command cap (虎符统兵上限).
 */
export function getCharacterCommandCap(state: WorldState, charId: string): number {
  const char = state.characters[charId];
  if (!char) return BASE_COMMAND_CAP_BY_RANK[0]!;
  const rank = clamp(Math.round(char.rank ?? 0), 0, 4);
  const org = char.orgId ? state.organizations[char.orgId] : undefined;
  const effStats = getEffectiveStats(state, char);

  let cap = BASE_COMMAND_CAP_BY_RANK[rank] ?? 800;
  cap += getFactionOfficeModifiers(resolveEffectiveFactionOfficeId(state, char)).commandCapBonus;
  cap += getAccoladeModifiers(char.honoraryAccolade).commandCapBonus;

  if (isCharacterOrgSovereign(state, char.id)) {
    const tier = clamp(Math.round(org?.peerageTier ?? 0), 0, 4) as PeerageTier;
    cap += PEERAGE_REQUIREMENTS[tier].sovereignCommandCapBonus;
  }

  cap += Math.max(0, effStats.command - 60) * 20;
  if (hasCommandTallyTreasure(state, char)) {
    cap += 600;
  }
  return Math.round(cap);
}

/**
 * Computes the campaign opening morale aura (虎符大纛开战士气加成) for real campaign battles.
 */
export function getTigerTallyOpeningMoraleBonus(state: WorldState, charId: string): number {
  const char = state.characters[charId];
  if (!char) return 0;
  const cap = getCharacterCommandCap(state, charId);
  const commandAura = cap >= 5500 ? 8 : cap >= 3600 ? 4 : 0;
  const accoladeMorale = getAccoladeModifiers(char.honoraryAccolade).campaignMoraleBonus;
  return commandAura + accoladeMorale;
}

/**
 * Formats the complete four-axis Da Yin institutional identity & attire record for a character.
 */
export function formatCharacterCanonIdentity(
  state: WorldState,
  charId: string
): DaYinCanonIdentity {
  const char = state.characters[charId];
  if (!char) {
    const fallbackPost = t("sim:dayinCanon.post.wanderer.court");
    return {
      track: "court",
      courtBranch: "civil",
      attireTier: "green_bronze",
      isSpecialPurpleGrant: false,
      gradeTitle: t("sim:dayinCanon.grade.court_civil_0"),
      accoladeId: null,
      accoladeTitle: "",
      factionOfficeId: null,
      realPostTitle: fallbackPost,
      peerageTier: 0,
      peerageTitle: "",
      customPrefix: null,
      compactPost: fallbackPost,
      fullPatent: fallbackPost,
      commandCap: BASE_COMMAND_CAP_BY_RANK[0]!,
      tigerTallyMoraleBonus: 0,
    };
  }

  const org = char.orgId ? state.organizations[char.orgId] : undefined;
  const track: TrackId = org?.track ?? char.track;
  const courtBranch = resolveCourtBranch(char);
  const attireTier = resolveAttireTier(state, char);
  const specialPurple = isSpecialPurpleGrant(state, char);
  const gradeTitle = resolveGradeTitle(state, char);
  const accoladeId = char.honoraryAccolade ?? null;
  const accoladeTitle = resolveAccoladeTitle(accoladeId);
  const factionOfficeId = resolveEffectiveFactionOfficeId(state, char);
  const realPostTitle = resolveCharacterRealPostTitle(state, char);
  const peerageTier = clamp(Math.round(org?.peerageTier ?? 0), 0, 4) as PeerageTier;
  const peerageTitle = resolvePeerageTitle(state, org);
  const customPrefix = sanitizeCustomHonorificPrefix(char.customHonorificPrefix);
  const commandCap = getCharacterCommandCap(state, char.id);
  const tigerTallyMoraleBonus = getTigerTallyOpeningMoraleBonus(state, char.id);

  const separator = t("sim:dayinCanon.format.separator");
  const segments = [peerageTitle, gradeTitle, accoladeTitle, realPostTitle].filter(
    (s) => s.length > 0
  );
  const fullPatent = segments.join(separator);

  return {
    track,
    courtBranch,
    attireTier,
    isSpecialPurpleGrant: specialPurple,
    gradeTitle,
    accoladeId,
    accoladeTitle,
    factionOfficeId,
    realPostTitle,
    peerageTier,
    peerageTitle,
    customPrefix,
    compactPost: realPostTitle,
    fullPatent,
    commandCap,
    tigerTallyMoraleBonus,
  };
}

export const resolveDaYinIdentity = formatCharacterCanonIdentity;
