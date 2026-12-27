// Four career tracks, merit & rank promotion, concurrent cross-track titles,
// track transitions, monthly Council sessions, and policy delegation.
// Zero imports from React, DOM, Canvas, WebGL, Audio, or MyGo IPC.
// Zero hardcoded pack/character/city/sect IDs or names.

import { t } from "../i18n/core";
import { getBalanceConfig } from "./balanceConfig";
import { awardCharacterArtXp, getEffectiveStats, hasRankAuthority } from "./characterStats";
import {
  ACCOLADES_BY_TRACK,
  CHARTER_ONLY_ACCOLADES,
  FACTION_OFFICES_BY_TRACK,
  PEERAGE_REQUIREMENTS,
  clearCharacterFactionOffice,
  formatCharacterCanonIdentity,
  getAccoladeModifiers,
  getCharacterCommandCap,
  getFactionOfficeModifiers,
  getTigerTallyOpeningMoraleBonus,
  isImperialCourtOrg,
  isSovereignGrantableAccolade,
  isSpecialPurpleGrant,
  resolveAccoladeTitle,
  resolveAttireTier,
  resolveCharacterRealPostTitle,
  resolveCourtBranch,
  resolveDaYinIdentity,
  resolveEffectiveFactionOfficeId,
  resolveFactionOfficeTitle,
  resolveGradeTitle,
  resolveLocationSettlementKind,
  resolvePeerageTitle,
  resolveSettlementPostTitle,
  sanitizeCustomHonorificPrefix,
  stripSettlementNameStem,
  type AccoladeModifiers,
  type DaYinCanonIdentity,
  type FactionOfficeModifiers,
  type PeerageRequirement,
} from "./dayinCanon";
import { softCap } from "./formulas";
import {
  hasVerticalKinOrMentorBond,
  isCharacterOrgSovereign,
  isSwornSiblingPair,
  splitChineseName,
} from "./honorifics";
import { generateBiographyScroll, recordMemoryEdge } from "./memoryGraph";
import { defaultNarrativeProvider } from "./narrative";
import { DeterministicRNG } from "./rng";
import {
  ensurePlayerCareerStats,
  getActionDay,
  hasDailyFlag,
  isCharacterImprisoned,
  pushSimNotice,
  setActionDay,
  setDailyFlag,
} from "./stateStore";
import {
  getCharacterDailyTravelSpeed,
  getCharacterPassAccessOrgIds,
  pathfind,
} from "./timeEngine";
import type {
  AssessmentGrade,
  BlackIronBountyContract,
  Character,
  ConcurrentTitle,
  CouncilMission,
  CouncilMissionCategory,
  CouncilSession,
  DelegationPolicy,
  EndgameResult,
  FactionOfficeId,
  HonoraryAccoladeId,
  Location,
  MemorialKind,
  NarrativeProvider,
  Organization,
  PeerageTier,
  PendingCourtMemorialState,
  Squad,
  TrackId,
  TroopStack,
  TroopType,
  WorldState,
} from "./types";

export {
  ACCOLADES_BY_TRACK,
  FACTION_OFFICES_BY_TRACK,
  PEERAGE_REQUIREMENTS,
  formatCharacterCanonIdentity,
  getAccoladeModifiers,
  getCharacterCommandCap,
  getFactionOfficeModifiers,
  getTigerTallyOpeningMoraleBonus,
  isCharacterOrgSovereign,
  isImperialCourtOrg,
  isSpecialPurpleGrant,
  resolveAccoladeTitle,
  resolveAttireTier,
  resolveCharacterRealPostTitle,
  resolveCourtBranch,
  resolveDaYinIdentity,
  resolveFactionOfficeTitle,
  resolveGradeTitle,
  resolveLocationSettlementKind,
  resolvePeerageTitle,
  resolveSettlementPostTitle,
  sanitizeCustomHonorificPrefix,
  stripSettlementNameStem,
};
export type {
  AccoladeModifiers,
  CouncilMission,
  CouncilMissionCategory,
  CouncilSession,
  DaYinCanonIdentity,
  FactionOfficeModifiers,
  PeerageRequirement,
};

const MERIT_THRESHOLDS = getBalanceConfig().career.meritThresholds;
export const MAX_CONCURRENT_TITLES = 2;

export interface PromotionCheckResult {
  eligible: boolean;
  currentRank: number;
  nextRank: number;
  currentMerit: number;
  requiredMerit: number;
  nextTitle: string;
  reason?: string;
}

export interface PromoteResult {
  ok: boolean;
  newRank: number;
  newTitle: string;
  remainingMerit: number;
  message: string;
}

export interface ConcurrentTitleResult {
  ok: boolean;
  title?: ConcurrentTitle;
  costPaid: number;
  message: string;
}

export type TrackTransitionMode = "zhaoan" | "retire" | "outlaw" | "switch";

export interface TrackTransitionResult {
  ok: boolean;
  mode: TrackTransitionMode;
  previousTrack: TrackId;
  newTrack: TrackId;
  previousRank: number;
  newRank: number;
  newOrgId: string | null;
  newTitle: string;
  preservedTroops: number;
  message: string;
}

export interface CouncilMissionEstimate {
  targetLocationId?: string;
  targetLocationName?: string;
  regularTravelDays: number | null;
  martialTravelDays: number | null;
  bestTravelDays: number | null;
  requiresMartialTrail: boolean;
  reachableInTime: boolean;
  estimatedSilverCost: number;
  estimatedStaminaCost: number;
  deadlineDays: number;
}

export interface DelegationResult {
  ok: boolean;
  locationId: string;
  policy: DelegationPolicy;
  message: string;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function meritVarKey(charId: string): string {
  return `merit_${charId}`;
}

function councilVarKey(orgId: string): string {
  return `council_session_${orgId}`;
}

function activeMissionVarKey(charId: string): string {
  return `active_mission_${charId}`;
}

export function getCharacterMerit(state: WorldState, charId: string): number {
  const ch = state.characters[charId];
  const legacyRaw = state.vars[meritVarKey(charId)];
  if (typeof legacyRaw === "number" && Number.isFinite(legacyRaw)) {
    const migrated = Math.max(0, Math.round(legacyRaw));
    if (ch) ch.merit = migrated;
    delete state.vars[meritVarKey(charId)];
    return migrated;
  }
  if (ch && typeof ch.merit === "number" && Number.isFinite(ch.merit)) {
    return Math.max(0, ch.merit);
  }
  if (!ch) return 0;
  return ch.rank * 40;
}

export function addCharacterMerit(
  state: WorldState,
  charId: string,
  delta: number
): number {
  const current = getCharacterMerit(state, charId);
  const next = clamp(Math.round(current + delta), 0, 100_000);
  const ch = state.characters[charId];
  if (ch) {
    ch.merit = next;
  }
  delete state.vars[meritVarKey(charId)];
  return next;
}

export type SideMeritCategory = "trade" | "domestic" | "bounty";

/**
 * Awards repeatable non-council side-activity merit subject to a per-month trade cap
 * and a unified monthly side-merit soft-cap with diminishing post-cap slope.
 * Returns the actual merit delta granted.
 */
export function addSideCharacterMerit(
  state: WorldState,
  charId: string,
  category: SideMeritCategory,
  rawDelta: number
): number {
  const ch = state.characters[charId];
  if (!ch || !ch.alive || !Number.isFinite(rawDelta) || rawDelta <= 0) return 0;

  const cfg = getBalanceConfig(state);
  const monthKey = state.year * 12 + state.month;
  if (!ch.monthlySideMerit || ch.monthlySideMerit.monthKey !== monthKey) {
    ch.monthlySideMerit = { monthKey, trade: 0, domestic: 0, bounty: 0 };
  }

  let candidate = Math.max(0, Math.round(rawDelta));
  if (category === "trade") {
    const tradeRemaining = Math.max(
      0,
      cfg.economy.caravan.monthlyMeritCap - ch.monthlySideMerit.trade
    );
    candidate = Math.min(candidate, tradeRemaining);
  }
  if (candidate <= 0) return 0;

  const usedBefore =
    ch.monthlySideMerit.trade +
    ch.monthlySideMerit.domestic +
    ch.monthlySideMerit.bounty;
  const cap = cfg.career.sideMeritMonthlySoftCap;
  const slope = cfg.career.sideMeritPostCapSlope;
  const effBefore = softCap(usedBefore, cap, slope);
  const effAfter = softCap(usedBefore + candidate, cap, slope);
  let actualGain = Math.max(0, Math.round(effAfter - effBefore));
  if (category === "trade") {
    const tradeRemaining = Math.max(
      0,
      cfg.economy.caravan.monthlyMeritCap - ch.monthlySideMerit.trade
    );
    actualGain = Math.min(actualGain, tradeRemaining);
  }
  if (actualGain <= 0) return 0;

  ch.monthlySideMerit[category] += actualGain;
  addCharacterMerit(state, charId, actualGain);
  return actualGain;
}

export function getPromotionThreshold(currentRank: number, state?: WorldState): number {
  const thresholds = state ? getBalanceConfig(state).career.meritThresholds : MERIT_THRESHOLDS;
  if (currentRank < 0) return thresholds[0];
  if (currentRank >= 4) return 999_999;
  return thresholds[currentRank] ?? 900;
}

export function getRankTitle(
  state: WorldState,
  track: TrackId,
  rank: number
): string {
  const def = state.tracks[track];
  const r = clamp(Math.floor(rank), 0, 4);
  const found = def?.ranks.find((entry) => entry.rank === r);
  return found?.title ?? `${track}#${r}`;
}

export function getTotalStipend(state: WorldState, charId: string): number {
  const ch = state.characters[charId];
  if (!ch || !ch.alive) return 0;
  const primaryDef = state.tracks[ch.track];
  const primaryRankDef = primaryDef?.ranks.find((r) => r.rank === ch.rank);
  const base = ch.orgId ? (primaryRankDef?.stipend ?? 0) : 0;
  const concurrent = ch.concurrentTitles.reduce(
    (sum, t) => sum + (Number.isFinite(t.stipend) ? t.stipend : 0),
    0
  );
  return base + concurrent;
}

export function hasPassAccess(
  state: WorldState,
  charId: string,
  targetOrgId: string | null
): boolean {
  const ch = state.characters[charId];
  if (!ch || !targetOrgId) return false;
  if (ch.orgId === targetOrgId) return true;
  if (
    ch.concurrentTitles.some(
      (t) =>
        t.orgId === targetOrgId ||
        (t.permits?.includes("pass_access") && t.track === state.organizations[targetOrgId]?.track)
    )
  ) {
    return true;
  }
  if (ch.orgId) {
    const ownOrg = state.organizations[ch.orgId];
    const targetOrg = state.organizations[targetOrgId];
    if (
      ownOrg &&
      targetOrg &&
      (ownOrg.allies.includes(targetOrgId) ||
        targetOrg.allies.includes(ch.orgId) ||
        (ownOrg.relations[targetOrgId] ?? 0) >= 50)
    ) {
      return true;
    }
  }
  return false;
}

export function hasTradePermit(state: WorldState, charId: string): boolean {
  const ch = state.characters[charId];
  if (!ch) return false;
  if (ch.track === "merchant") return true;
  return ch.concurrentTitles.some(
    (t) => t.track === "merchant" || Boolean(t.permits?.includes("trade_permit"))
  );
}

export function canPromote(
  state: WorldState,
  charId: string
): PromotionCheckResult {
  const ch = state.characters[charId];
  if (!ch || !ch.alive) {
    return {
      eligible: false,
      currentRank: 0,
      nextRank: 0,
      currentMerit: 0,
      requiredMerit: 100,
      nextTitle: "",
      reason: t("sim:career.invalidOrDead"),
    };
  }
  if (!ch.orgId || !state.organizations[ch.orgId]) {
    return {
      eligible: false,
      currentRank: ch.rank,
      nextRank: ch.rank,
      currentMerit: getCharacterMerit(state, charId),
      requiredMerit: getPromotionThreshold(ch.rank),
      nextTitle: getRankTitle(state, ch.track, ch.rank),
      reason: t("sim:career.noOrg"),
    };
  }
  if (ch.rank >= 4) {
    return {
      eligible: false,
      currentRank: 4,
      nextRank: 4,
      currentMerit: getCharacterMerit(state, charId),
      requiredMerit: 999_999,
      nextTitle: getRankTitle(state, ch.track, 4),
      reason: t("sim:career.maxRankReached"),
    };
  }

  const nextRank = clamp(ch.rank + 1, 0, 4);
  const currentMerit = getCharacterMerit(state, charId);
  const requiredMerit = getPromotionThreshold(ch.rank);
  const nextTitle = getRankTitle(state, ch.track, nextRank);

  if (currentMerit < requiredMerit) {
    return {
      eligible: false,
      currentRank: ch.rank,
      nextRank,
      currentMerit,
      requiredMerit,
      nextTitle,
      reason: t("sim:career.meritShort", { needed: requiredMerit - currentMerit }),
    };
  }

  return {
    eligible: true,
    currentRank: ch.rank,
    nextRank,
    currentMerit,
    requiredMerit,
    nextTitle,
  };
}

export function promoteCharacter(
  state: WorldState,
  charId: string,
  options: { force?: boolean } = {}
): PromoteResult {
  const ch = state.characters[charId];
  if (!ch || !ch.alive) {
    return {
      ok: false,
      newRank: 0,
      newTitle: "",
      remainingMerit: 0,
      message: t("sim:career.promoteInvalidChar"),
    };
  }

  const check = canPromote(state, charId);
  if (!check.eligible && !options.force) {
    return {
      ok: false,
      newRank: ch.rank,
      newTitle: getRankTitle(state, ch.track, ch.rank),
      remainingMerit: check.currentMerit,
      message: check.reason ?? t("sim:career.promoteInsufficientMerit"),
    };
  }

  if (ch.rank >= 4) {
    return {
      ok: false,
      newRank: 4,
      newTitle: getRankTitle(state, ch.track, 4),
      remainingMerit: check.currentMerit,
      message: t("sim:career.promoteMaxRank"),
    };
  }

  const nextRank = clamp(ch.rank + 1, 0, 4);
  if (!options.force) {
    ch.merit = Math.max(0, check.currentMerit - check.requiredMerit);
    delete state.vars[meritVarKey(charId)];
  }
  ch.rank = nextRank;
  const newTitle = getRankTitle(state, ch.track, nextRank);
  ch.title = newTitle;
  ch.fame = clamp(ch.fame + 25 * nextRank, 0, 10_000);

  const org = ch.orgId ? state.organizations[ch.orgId] : undefined;
  if (nextRank === 4 && org) {
    const incumbent = org.leaderId ? state.characters[org.leaderId] : undefined;
    const throneVacant = !incumbent || !incumbent.alive || incumbent.orgId !== org.id;
    if (throneVacant) {
      clearCharacterFactionOffice(state, ch, org.id);
      org.leaderId = ch.id;
      const hq = state.locations[org.hqLocationId];
      if (hq && hq.ownerOrgId === org.id) {
        hq.rulerCharId = ch.id;
      }
    } else if (incumbent.id !== ch.id) {
      // Living sovereign remains head of faction; R4 minister receives Purple-Gold Seal honors
      ch.grantedPurpleGold = true;
    }
  }
  if (ch.patronCharId && ch.orgId) {
    const patron = state.characters[ch.patronCharId];
    if (patron && patron.alive && patron.id !== ch.id && patron.orgId === ch.orgId) {
      addCharacterMerit(state, patron.id, 15);
      patron.counselPoints = clamp((patron.counselPoints ?? 0) + 1, 0, 999);
    }
  }
  const msg = org
    ? t("sim:career.promotedWithOrg", {
        name: ch.name,
        org: org.name,
        title: newTitle,
        rank: nextRank,
      })
    : t("sim:career.promotedNoOrg", {
        name: ch.name,
        title: newTitle,
        rank: nextRank,
      });
  state.chronicleLog.push({
    year: state.year,
    month: state.month,
    day: state.day,
    text: msg,
  });

  return {
    ok: true,
    newRank: nextRank,
    newTitle,
    remainingMerit: getCharacterMerit(state, charId),
    message: msg,
  };
}

export function previewConcurrentTitle(
  state: WorldState,
  charId: string,
  targetOrgId: string
): { ok: boolean; titleName: string; cost: number; stipend: number } {
  const ch = state.characters[charId];
  const targetOrg = state.organizations[targetOrgId];
  if (!ch || !ch.alive || !targetOrg || ch.orgId === targetOrgId) {
    return { ok: false, titleName: "", cost: 0, stipend: 0 };
  }
  const concurrentRules = state.crossTrackRules.filter((r) => r.isConcurrent);
  const matchedRule =
    concurrentRules.find(
      (r) => r.fromTracks.includes(ch.track) && r.toTrack === targetOrg.track
    ) ?? concurrentRules.find((r) => r.toTrack === targetOrg.track);
  const titleName =
    matchedRule?.name ??
    (ch.track === "merchant"
      ? t("sim:career.defaultTitleMerchant")
      : targetOrg.track === "court"
      ? t("sim:career.defaultTitleCourt")
      : t("sim:career.defaultTitleGuest", { org: targetOrg.name }));

  const purchasedKeywords = Array.from(
    new Set(
      [
        t("sim:career.purchasedTitleKeywords"),
        t("sim:career.purchasedTitleKeywords", { lng: "zh-CN" }),
      ]
        .join(",")
        .split(",")
        .map((k) => k.trim().toLowerCase())
        .filter(Boolean)
    )
  );
  const isPurchasedTitle =
    ch.track === "merchant" ||
    purchasedKeywords.some((kw) => titleName.toLowerCase().includes(kw)) ||
    Boolean(matchedRule?.id.includes("juanguan"));
  const cost = isPurchasedTitle ? 600 : 0;
  const rankEq = clamp(Math.max(1, Math.min(2, ch.rank)), 1, 3);
  const baseStipend =
    state.tracks[targetOrg.track]?.ranks.find((r) => r.rank === rankEq)?.stipend ?? 80;
  return {
    ok: ch.wealth >= cost,
    titleName,
    cost,
    stipend: Math.round(baseStipend * 0.65),
  };
}

export function previewTrackTransition(
  state: WorldState,
  charId: string,
  targetTrack: TrackId
): { mode: "zhaoan" | "retire" | "outlaw" | "switch"; fromRank: number; toRank: number; toTitle: string } {
  const ch = state.characters[charId];
  if (!ch) {
    return { mode: "switch", fromRank: 0, toRank: 0, toTitle: getRankTitle(state, targetTrack, 0) };
  }
  const prevTrack = ch.track;
  let mode: "zhaoan" | "retire" | "outlaw" | "switch" = "switch";
  if (prevTrack === "outlaw" && targetTrack === "court") {
    mode = "zhaoan";
  } else if (prevTrack === "court" && targetTrack === "sect") {
    mode = "retire";
  } else if (targetTrack === "outlaw" && prevTrack !== "outlaw") {
    mode = "outlaw";
  }
  let toRank = 0;
  if (mode === "zhaoan") {
    toRank = clamp(Math.max(0, ch.rank - 1), 0, 4);
  } else if (mode === "retire") {
    toRank = clamp(Math.min(2, Math.floor(ch.stats.martial / 35)), 0, 4);
  } else if (mode === "outlaw") {
    toRank = clamp(Math.floor((ch.arts.stealth + ch.infamy / 25) / 2), 0, 4);
  } else if (targetTrack === "merchant") {
    toRank = clamp(Math.floor((ch.arts.commerce + ch.wealth / 1000) / 3), 0, 2);
  } else if (targetTrack === "sect") {
    toRank = clamp(Math.floor(ch.arts.combat / 2), 0, 2);
  }
  return {
    mode,
    fromRank: ch.rank,
    toRank,
    toTitle: getRankTitle(state, targetTrack, toRank),
  };
}

export function grantConcurrentTitle(
  state: WorldState,
  charId: string,
  targetOrgId: string,
  options: {
    ruleId?: string;
    titleName?: string;
    rankEquivalent?: number;
    costOverride?: number;
    bypassCost?: boolean;
  } = {}
): ConcurrentTitleResult {
  const ch = state.characters[charId];
  const targetOrg = state.organizations[targetOrgId];
  if (!ch || !ch.alive || !targetOrg) {
    return { ok: false, costPaid: 0, message: t("sim:career.concurrentInvalid") };
  }

  if (ch.orgId === targetOrgId) {
    return {
      ok: false,
      costPaid: 0,
      message: t("sim:career.concurrentAlreadyMember", {
        name: ch.name,
        org: targetOrg.name,
      }),
    };
  }

  const existingIdx = ch.concurrentTitles.findIndex((ct) => ct.orgId === targetOrg.id);
  if (existingIdx >= 0 && options.bypassCost !== true) {
    return {
      ok: false,
      costPaid: 0,
      message: t("sim:career.concurrentAlreadyHeld", { org: targetOrg.name }),
    };
  }
  if (
    existingIdx < 0 &&
    ch.concurrentTitles.length >= MAX_CONCURRENT_TITLES &&
    options.bypassCost !== true
  ) {
    return {
      ok: false,
      costPaid: 0,
      message: t("sim:career.concurrentCapReached", { max: MAX_CONCURRENT_TITLES }),
    };
  }
  const ownOrgForCheck = ch.orgId ? state.organizations[ch.orgId] : undefined;
  if (
    options.bypassCost !== true &&
    ownOrgForCheck &&
    (ownOrgForCheck.atWarWith.includes(targetOrg.id) ||
      (ownOrgForCheck.relations[targetOrg.id] ?? 0) < -25)
  ) {
    return {
      ok: false,
      costPaid: 0,
      message: t("sim:career.concurrentHostileOrg", { org: targetOrg.name }),
    };
  }

  // Match an applicable concurrent cross-track rule from pack rules
  const concurrentRules = state.crossTrackRules.filter((r) => r.isConcurrent);
  const matchedRule =
    (options.ruleId
      ? concurrentRules.find((r) => r.id === options.ruleId)
      : undefined) ??
    concurrentRules.find(
      (r) =>
        r.fromTracks.includes(ch.track) && r.toTrack === targetOrg.track
    ) ??
    concurrentRules.find((r) => r.toTrack === targetOrg.track);

  const defaultTitleName =
    matchedRule?.name ??
    (ch.track === "merchant"
      ? t("sim:career.defaultTitleMerchant")
      : targetOrg.track === "court"
      ? t("sim:career.defaultTitleCourt")
      : t("sim:career.defaultTitleGuest", { org: targetOrg.name }));

  const titleName = options.titleName ?? defaultTitleName;

  // Determine whether this is a purchased merchant/court concurrent title
  const purchasedKeywords = Array.from(
    new Set(
      [
        t("sim:career.purchasedTitleKeywords"),
        t("sim:career.purchasedTitleKeywords", { lng: "zh-CN" }),
      ]
        .join(",")
        .split(",")
        .map((k) => k.trim().toLowerCase())
        .filter(Boolean)
    )
  );
  const titleLower = titleName.toLowerCase();
  const isPurchasedTitle =
    ch.track === "merchant" ||
    purchasedKeywords.some((kw) => titleLower.includes(kw)) ||
    Boolean(matchedRule?.id.includes("juanguan"));
  const cost =
    options.bypassCost === true
      ? 0
      : options.costOverride !== undefined
      ? Math.max(0, options.costOverride)
      : isPurchasedTitle
      ? 600
      : 0;

  if (
    options.bypassCost !== true &&
    !isPurchasedTitle &&
    ch.rank < 1 &&
    ch.fame < 150
  ) {
    return {
      ok: false,
      costPaid: 0,
      message: t("sim:career.concurrentNeedPrestige", { fame: 150 }),
    };
  }

  if (cost > 0 && ch.wealth < cost) {
    return {
      ok: false,
      costPaid: 0,
      message: t("sim:career.concurrentInsufficientSilver", { cost, title: titleName }),
    };
  }

  if (cost > 0) {
    ch.wealth -= cost;
    targetOrg.treasury = clamp(targetOrg.treasury + cost, 0, 10_000_000);
  }

  const rankEq = clamp(
    options.rankEquivalent ?? Math.max(1, Math.min(2, ch.rank)),
    1,
    3
  );
  const targetTrackDef = state.tracks[targetOrg.track];
  const baseStipend =
    targetTrackDef?.ranks.find((r) => r.rank === rankEq)?.stipend ?? 80;
  const stipend = Math.round(baseStipend * 0.65);

  const permits = new Set<string>(["pass_access", "stipend"]);
  if (ch.track === "merchant" || targetOrg.track === "merchant" || isPurchasedTitle) {
    permits.add("trade_permit");
  }

  const newTitle: ConcurrentTitle = {
    track: targetOrg.track,
    orgId: targetOrg.id,
    titleName,
    rankEquivalent: rankEq,
    stipend,
    permits: Array.from(permits),
  };

  // Replace existing concurrent title at the same org, preserving primary track/orgId/rank
  const isNewGrant = existingIdx < 0;
  if (existingIdx >= 0) {
    ch.concurrentTitles[existingIdx] = newTitle;
  } else {
    ch.concurrentTitles.push(newTitle);
  }

  if (isNewGrant && ch.orgId && ch.orgId !== targetOrg.id && state.organizations[ch.orgId]) {
    const ownOrg = state.organizations[ch.orgId]!;
    targetOrg.relations[ch.orgId] = clamp(
      (targetOrg.relations[ch.orgId] ?? 0) + 10,
      -100,
      100
    );
    ownOrg.relations[targetOrg.id] = clamp(
      (ownOrg.relations[targetOrg.id] ?? 0) + 10,
      -100,
      100
    );
  }

  const msg = t("sim:career.concurrentGranted", {
    name: ch.name,
    org: targetOrg.name,
    title: titleName,
  });
  state.chronicleLog.push({
    year: state.year,
    month: state.month,
    day: state.day,
    text: msg,
  });

  return {
    ok: true,
    title: newTitle,
    costPaid: cost,
    message: msg,
  };
}

export function changeTrack(
  state: WorldState,
  charId: string,
  targetTrack: TrackId,
  targetOrgId: string | null,
  options: { mode?: TrackTransitionMode; targetRank?: number; force?: boolean } = {}
): TrackTransitionResult {
  const ch = state.characters[charId];
  if (!ch || !ch.alive) {
    return {
      ok: false,
      mode: "switch",
      previousTrack: "court",
      newTrack: targetTrack,
      previousRank: 0,
      newRank: 0,
      newOrgId: null,
      newTitle: "",
      preservedTroops: 0,
      message: t("sim:career.transitionInvalidChar"),
    };
  }

  const prevTrack = ch.track;
  const prevRank = ch.rank;
  const prevOrgId = ch.orgId;

  let mode: TrackTransitionMode = options.mode ?? "switch";
  if (!options.mode) {
    if (prevTrack === "outlaw" && targetTrack === "court") {
      mode = "zhaoan";
    } else if (prevTrack === "court" && targetTrack === "sect") {
      mode = "retire";
    } else if (targetTrack === "outlaw" && prevTrack !== "outlaw") {
      mode = "outlaw";
    } else {
      mode = "switch";
    }
  }

  const resolvedOrg =
    targetOrgId && state.organizations[targetOrgId]
      ? state.organizations[targetOrgId]!
      : Object.values(state.organizations)
          .filter((o) => o.track === targetTrack)
          .sort((a, b) => a.id.localeCompare(b.id))[0] ?? null;

  const finalOrgId = resolvedOrg ? resolvedOrg.id : targetOrgId;
  // Block unilateral wartime defection to a hostile org unless forced by an amnesty/event
  if (
    !options.force &&
    mode !== "zhaoan" &&
    mode !== "outlaw" &&
    prevOrgId &&
    finalOrgId &&
    prevOrgId !== finalOrgId &&
    state.organizations[prevOrgId]?.atWarWith.includes(finalOrgId)
  ) {
    return {
      ok: false,
      mode,
      previousTrack: prevTrack,
      newTrack: prevTrack,
      previousRank: prevRank,
      newRank: prevRank,
      newOrgId: prevOrgId,
      newTitle: ch.title ?? getRankTitle(state, prevTrack, prevRank),
      preservedTroops: 0,
      message: t("sim:career.transitionAtWarBlocked", {
        org: resolvedOrg?.name ?? finalOrgId,
      }),
    };
  }
  let newRank = 0;
  let preservedTroops = 0;

  if (mode === "zhaoan") {
    // 招安授爵: outlaw rank r -> court rank max(0, r - 1), preserving troops as garrison
    newRank = clamp(Math.max(0, prevRank - 1), 0, 4);
    const pSquad =
      charId === state.playerCharId ? state.squads[state.playerSquadId] : undefined;
    if (pSquad && pSquad.troops && pSquad.troops.length > 0) {
      const targetLoc =
        state.locations[ch.locationId] ??
        (resolvedOrg ? state.locations[resolvedOrg.hqLocationId] : undefined);
      for (const stack of pSquad.troops) {
        preservedTroops += stack.count;
        if (targetLoc) {
          targetLoc.garrisonTroops[stack.type] =
            (targetLoc.garrisonTroops[stack.type] ?? 0) + stack.count;
          targetLoc.totalGarrison = Math.min(
            Math.floor(targetLoc.population * 0.25),
            targetLoc.totalGarrison + stack.count
          );
        }
      }
      if (targetLoc && finalOrgId && !targetLoc.ownerOrgId) {
        targetLoc.ownerOrgId = finalOrgId;
      }
      pSquad.troops = undefined;
    }
    ch.infamy = Math.max(0, ch.infamy - 50);
  } else if (mode === "retire") {
    // 弃官归隐: court -> sect min(2, floor(martial / 35)), preserves arts/cards/treasures
    newRank = clamp(Math.min(2, Math.floor(ch.stats.martial / 35)), 0, 4);
    // Relinquish court city rulership cleanly if character was governing a court city
    if (prevOrgId) {
      for (const loc of Object.values(state.locations)) {
        if (loc.ownerOrgId === prevOrgId && loc.rulerCharId === ch.id) {
          const prevOrg = state.organizations[prevOrgId];
          loc.rulerCharId =
            prevOrg && prevOrg.leaderId !== ch.id ? prevOrg.leaderId : null;
        }
      }
    }
  } else if (mode === "outlaw") {
    // 落草入影: clears court/merchant rank and initializes outlaw rank from arts.stealth + infamy
    newRank = clamp(Math.floor((ch.arts.stealth + ch.infamy / 25) / 2), 0, 4);
    if (prevTrack === "court" || prevTrack === "merchant") {
      ch.infamy = clamp(ch.infamy + 25, 0, 1000);
    }
  } else {
    // Direct merchant/sect/general switch
    if (options.targetRank !== undefined) {
      newRank = clamp(options.targetRank, 0, 4);
    } else if (targetTrack === "merchant") {
      newRank = clamp(Math.floor((ch.arts.commerce + ch.wealth / 1000) / 3), 0, 2);
    } else if (targetTrack === "sect") {
      newRank = clamp(Math.floor(ch.arts.combat / 2), 0, 2);
    } else {
      newRank = 0;
    }
  }

  // Recommendation letter fast-track entry
  if (finalOrgId && ch.recommendationOrgIds?.includes(finalOrgId)) {
    const recRank = ch.fame >= 280 ? 2 : 1;
    newRank = Math.max(newRank, recRank);
    ch.recommendationOrgIds = ch.recommendationOrgIds.filter((id) => id !== finalOrgId);
  }

  // Co-liability check and office cleanup before leaving previous organization
  if (prevOrgId && prevOrgId !== finalOrgId) {
    clearCharacterFactionOffice(state, ch, prevOrgId);
    ch.officeResentment = 0;
    if (mode === "outlaw" || (prevRank >= 2 && mode !== "retire" && mode !== "zhaoan")) {
      applyPatronCoLiabilityOnBetrayal(state, ch.id, prevOrgId, prevRank);
    }
  }

  ch.track = targetTrack;
  ch.orgId = finalOrgId;
  ch.rank = newRank;
  ch.merit = 0;
  delete state.vars[meritVarKey(charId)];
  if (finalOrgId) {
    ch.concurrentTitles = (ch.concurrentTitles ?? []).filter((ct) => ct.orgId !== finalOrgId);
  }
  if (prevOrgId !== finalOrgId) {
    const active = getActiveCouncilMission(state, charId);
    if (active && active.orgId !== finalOrgId) {
      setActiveCouncilMission(state, charId, null);
    }
  }
  const newTitle = getRankTitle(state, targetTrack, newRank);
  ch.title = resolvedOrg
    ? t("sim:career.orgTitleFormat", { org: resolvedOrg.name, title: newTitle })
    : newTitle;

  // Clear stale leader pointer on previous org & record betrayal grudge on high-rank defection
  if (prevOrgId && prevOrgId !== finalOrgId) {
    const prevOrg = state.organizations[prevOrgId];
    if (prevOrg) {
      if (
        prevRank >= 2 &&
        mode !== "retire" &&
        mode !== "zhaoan" &&
        prevOrg.leaderId &&
        prevOrg.leaderId !== ch.id
      ) {
        const formerLord = state.characters[prevOrg.leaderId];
        if (formerLord?.alive) {
          formerLord.affinityToPlayer = clamp(
            formerLord.affinityToPlayer - 35,
            -100,
            100
          );
          recordMemoryEdge(
            state,
            formerLord.id,
            ch.id,
            "betrayal",
            35,
            "memory.defection",
            { org: prevOrg.name }
          );
        }
      }
      if (prevOrg.leaderId === ch.id) {
        const replacement = Object.values(state.characters)
          .filter((c) => c.alive && c.orgId === prevOrgId && c.id !== ch.id)
          .sort((a, b) => b.rank - a.rank || b.fame - a.fame)[0];
        prevOrg.leaderId = replacement ? replacement.id : null;
        if (replacement) replacement.rank = 4;
      }
    }
  }

  // Sync player squad movement style when player changes track
  if (charId === state.playerCharId) {
    const pSquad = state.squads[state.playerSquadId];
    if (pSquad) {
      pSquad.orgId = finalOrgId;
      pSquad.kind =
        targetTrack === "merchant"
          ? "caravan"
          : targetTrack === "court"
          ? "army"
          : "martial";
      pSquad.mode =
        targetTrack === "sect" || targetTrack === "outlaw"
          ? "martial"
          : "regular";
    }
  }

  const label = t(`sim:career.transitionMode.${mode}`);
  const msg = t("sim:career.transitionChronicle", {
    name: ch.name,
    mode: label,
    org: resolvedOrg ? resolvedOrg.name : targetTrack,
    title: newTitle,
  });
  state.chronicleLog.push({
    year: state.year,
    month: state.month,
    day: state.day,
    text: msg,
  });

  return {
    ok: true,
    mode,
    previousTrack: prevTrack,
    newTrack: targetTrack,
    previousRank: prevRank,
    newRank,
    newOrgId: finalOrgId,
    newTitle,
    preservedTroops,
    message: msg,
  };
}

function estimateLocationTravelDays(
  state: WorldState,
  actor: Character,
  targetLocationId: string | undefined
): {
  regularTravelDays: number | null;
  martialTravelDays: number | null;
  bestTravelDays: number | null;
  requiresMartialTrail: boolean;
} {
  if (!targetLocationId || !state.locations[targetLocationId]) {
    return {
      regularTravelDays: 0,
      martialTravelDays: 0,
      bestTravelDays: 0,
      requiresMartialTrail: false,
    };
  }
  if (actor.locationId === targetLocationId) {
    return {
      regularTravelDays: 0,
      martialTravelDays: 0,
      bestTravelDays: 0,
      requiresMartialTrail: false,
    };
  }

  const passOrgs = getCharacterPassAccessOrgIds(state, actor.id);
  const regularSpeed = getCharacterDailyTravelSpeed(state, actor, "regular");
  const martialSpeed = getCharacterDailyTravelSpeed(state, actor, "martial");

  const regRes = pathfind(
    state,
    actor.locationId,
    targetLocationId,
    "regular",
    state.season,
    actor.orgId,
    passOrgs
  );
  const marRes = pathfind(
    state,
    actor.locationId,
    targetLocationId,
    "martial",
    state.season,
    actor.orgId,
    passOrgs
  );

  const regularTravelDays = regRes
    ? Math.max(1, Math.ceil(regRes.totalDistance / regularSpeed))
    : null;
  const martialTravelDays = marRes
    ? Math.max(1, Math.ceil(marRes.totalDistance / martialSpeed))
    : null;
  const bestTravelDays =
    regularTravelDays !== null && martialTravelDays !== null
      ? Math.min(regularTravelDays, martialTravelDays)
      : regularTravelDays ?? martialTravelDays;
  const requiresMartialTrail = regularTravelDays === null && martialTravelDays !== null;

  return {
    regularTravelDays,
    martialTravelDays,
    bestTravelDays,
    requiresMartialTrail,
  };
}

export function estimateCouncilMission(
  state: WorldState,
  mission: CouncilMission,
  charId: string = state.playerCharId
): CouncilMissionEstimate {
  const actor = state.characters[charId];
  let effectiveTargetLocId = mission.targetLocationId;
  let targetInvalidated = false;

  if (mission.category === "persuade" && mission.targetCharId) {
    const liveTarget = state.characters[mission.targetCharId];
    if (!liveTarget || !liveTarget.alive) {
      targetInvalidated = true;
    } else if (liveTarget.locationId) {
      effectiveTargetLocId = liveTarget.locationId;
    }
  } else if (mission.category === "domestic" && mission.targetLocationId && actor?.orgId) {
    const tLoc = state.locations[mission.targetLocationId];
    if (!tLoc || tLoc.ownerOrgId !== actor.orgId) {
      const fallbackOwned = Object.values(state.locations).find(
        (l) => l.ownerOrgId === actor.orgId
      );
      if (fallbackOwned) {
        effectiveTargetLocId = fallbackOwned.id;
      } else {
        targetInvalidated = true;
      }
    }
  }

  const targetLoc = effectiveTargetLocId
    ? state.locations[effectiveTargetLocId]
    : undefined;

  const travel = actor
    ? estimateLocationTravelDays(state, actor, effectiveTargetLocId)
    : {
        regularTravelDays: null,
        martialTravelDays: null,
        bestTravelDays: null,
        requiresMartialTrail: false,
      };

  let estimatedSilverCost = 0;
  let estimatedStaminaCost = 0;
  switch (mission.category) {
    case "domestic":
      estimatedSilverCost = targetLoc && targetLoc.treasury >= 150 ? 0 : 150;
      estimatedStaminaCost = 12;
      break;
    case "bandit_hunt":
    case "sect_trial":
      estimatedSilverCost = 0;
      estimatedStaminaCost = 15;
      break;
    case "expedition":
      estimatedSilverCost = 0;
      estimatedStaminaCost = 18;
      break;
    case "trade":
      estimatedSilverCost = 120;
      estimatedStaminaCost = 0;
      break;
    case "persuade":
      estimatedSilverCost = 0;
      estimatedStaminaCost = 10;
      break;
    case "espionage":
      estimatedSilverCost = 0;
      estimatedStaminaCost = 14;
      break;
  }

  const reachableInTime =
    !targetInvalidated &&
    travel.bestTravelDays !== null &&
    travel.bestTravelDays <= Math.max(1, mission.deadlineDays - 1);

  return {
    targetLocationId: effectiveTargetLocId,
    targetLocationName: targetLoc?.name,
    regularTravelDays: travel.regularTravelDays,
    martialTravelDays: travel.martialTravelDays,
    bestTravelDays: travel.bestTravelDays,
    requiresMartialTrail: travel.requiresMartialTrail,
    reachableInTime,
    estimatedSilverCost,
    estimatedStaminaCost,
    deadlineDays: mission.deadlineDays,
  };
}

function generateCouncilMissions(
  state: WorldState,
  org: Organization,
  actor: Character,
  rng: DeterministicRNG
): CouncilMission[] {
  const allLocs = Object.values(state.locations).sort((a, b) =>
    a.id.localeCompare(b.id)
  );
  const ownedLocs = allLocs.filter((l) => l.ownerOrgId === org.id);
  const hostileLocs = allLocs.filter(
    (l) => l.ownerOrgId && l.ownerOrgId !== org.id && (org.relations[l.ownerOrgId] ?? 0) < 0
  );
  const nonOwnedLocs = allLocs.filter((l) => l.ownerOrgId !== org.id);
  const otherChars = Object.values(state.characters)
    .filter((c) => c.alive && c.id !== actor.id && c.orgId !== org.id)
    .sort((a, b) => b.fame - a.fame || a.id.localeCompare(b.id));

  const homeLoc =
    ownedLocs.find((l) => l.id === actor.locationId) ??
    ownedLocs[0] ??
    state.locations[org.hqLocationId] ??
    state.locations[actor.locationId];

  // Cache travel-day pathfind lookups per destination for this council call (10x faster)
  const travelCache = new Map<string, number | null>();
  const cachedTravelDays = (locId?: string): number | null => {
    if (!locId) return 0;
    if (travelCache.has(locId)) return travelCache.get(locId)!;
    const days = estimateLocationTravelDays(state, actor, locId).bestTravelDays;
    travelCache.set(locId, days);
    return days;
  };

  // Prefer nearby reachable targets so monthly missions are feasible instead of cross-continent marches
  const pickReachableNearbyLoc = (pool: Location[], maxDays = 18): Location | undefined => {
    const scored = pool
      .map((loc) => ({
        loc,
        days: cachedTravelDays(loc.id),
      }))
      .filter((x): x is { loc: Location; days: number } => x.days !== null)
      .sort((a, b) => a.days - b.days || a.loc.id.localeCompare(b.loc.id));
    if (scored.length === 0) return rng.pick(pool);
    const nearby = scored.filter((x) => x.days <= maxDays);
    const shortList = (nearby.length > 0 ? nearby : scored).slice(0, 4).map((x) => x.loc);
    return rng.pick(shortList);
  };

  const ownedIds = new Set(ownedLocs.map((l) => l.id));
  const allEdges = [...state.roads, ...state.trails];
  const borderNonOwned = nonOwnedLocs.filter((l) =>
    allEdges.some(
      (e) =>
        (e.from === l.id && ownedIds.has(e.to)) ||
        (e.to === l.id && ownedIds.has(e.from))
    )
  );
  const borderHostile = borderNonOwned.filter((l) =>
    hostileLocs.some((h) => h.id === l.id)
  );

  const rivalLoc =
    pickReachableNearbyLoc(hostileLocs) ??
    pickReachableNearbyLoc(nonOwnedLocs) ??
    homeLoc;
  const expeditionTargetLoc =
    pickReachableNearbyLoc(borderHostile) ??
    pickReachableNearbyLoc(borderNonOwned) ??
    rivalLoc;
  const tradeDest =
    pickReachableNearbyLoc(
      allLocs.filter((l) => l.id !== homeLoc?.id && (l.type === "port" || l.type === "city")),
      22
    ) ?? rivalLoc;

  const reachableChars = otherChars
    .map((ch) => ({
      ch,
      days: cachedTravelDays(ch.locationId),
    }))
    .filter((x): x is { ch: Character; days: number } => x.days !== null)
    .sort((a, b) => a.days - b.days || b.ch.fame - a.ch.fame || a.ch.id.localeCompare(b.ch.id));
  const nearbyChars = reachableChars.filter((x) => x.days <= 18);
  const persuadePool = (nearbyChars.length > 0 ? nearbyChars : reachableChars)
    .slice(0, 6)
    .map((x) => x.ch);
  const persuadeTarget = rng.pick(persuadePool.length > 0 ? persuadePool : otherChars.slice(0, 12));

  const dynamicDeadline = (baseDays: number, locId?: string): number => {
    const travelDays = cachedTravelDays(locId);
    if (travelDays === null) return baseDays;
    return Math.max(baseDays, travelDays * 2 + 12);
  };

  const missions: CouncilMission[] = [];
  const prefix = `cm_${state.year}_${state.month}_${org.id}`;
  const meritBaseByRank = [75, 95, 150, 235, 275] as const;
  const meritBase = meritBaseByRank[clamp(Math.floor(actor.rank), 0, 4)] ?? 95;
  const silverBase = 160 + actor.rank * 80;

  if (org.track === "court") {
    missions.push({
      id: `${prefix}_domestic`,
      orgId: org.id,
      category: "domestic",
      title: t("sim:career.mission.courtDomesticTitle", {
        loc: homeLoc?.name ?? t("sim:career.fallbackLoc.homeTown"),
      }),
      description: t("sim:career.mission.courtDomesticDesc", {
        loc: homeLoc?.name ?? t("sim:career.fallbackLoc.territory"),
      }),
      targetLocationId: homeLoc?.id,
      rewardMerit: meritBase,
      rewardSilver: silverBase + 40,
      deadlineDays: 30,
      status: "available",
      issuedYear: state.year,
      issuedMonth: state.month,
    });
    missions.push({
      id: `${prefix}_bandit`,
      orgId: org.id,
      category: "bandit_hunt",
      title: t("sim:career.mission.courtBanditTitle", {
        loc: homeLoc?.name ?? t("sim:career.fallbackLoc.capitalArea"),
      }),
      description: t("sim:career.mission.courtBanditDesc"),
      targetLocationId: homeLoc?.id,
      rewardMerit: meritBase + 20,
      rewardSilver: silverBase + 60,
      deadlineDays: 30,
      status: "available",
      issuedYear: state.year,
      issuedMonth: state.month,
    });
    if (persuadeTarget) {
      missions.push({
        id: `${prefix}_persuade`,
        orgId: org.id,
        category: "persuade",
        title: t("sim:career.mission.courtPersuadeTitle", { target: persuadeTarget.name }),
        description: t("sim:career.mission.courtPersuadeDesc", { target: persuadeTarget.name }),
        targetCharId: persuadeTarget.id,
        targetLocationId: persuadeTarget.locationId,
        rewardMerit: meritBase + 35,
        rewardSilver: silverBase + 80,
        deadlineDays: 45,
        status: "available",
        issuedYear: state.year,
        issuedMonth: state.month,
      });
    }
    missions.push({
      id: `${prefix}_expedition`,
      orgId: org.id,
      category: "expedition",
      title: t("sim:career.mission.courtExpeditionTitle", {
        loc: expeditionTargetLoc?.name ?? t("sim:career.fallbackLoc.frontier"),
      }),
      description: t("sim:career.mission.courtExpeditionDesc", {
        loc: expeditionTargetLoc?.name ?? t("sim:career.fallbackLoc.borderPass"),
      }),
      targetLocationId: expeditionTargetLoc?.id,
      targetOrgId: expeditionTargetLoc?.ownerOrgId ?? undefined,
      rewardMerit: meritBase + 45,
      rewardSilver: silverBase + 120,
      deadlineDays: 45,
      status: "available",
      issuedYear: state.year,
      issuedMonth: state.month,
    });
  } else if (org.track === "sect") {
    const sectTrialLoc = tradeDest ?? homeLoc;
    missions.push({
      id: `${prefix}_sect_trial`,
      orgId: org.id,
      category: "sect_trial",
      title: t("sim:career.mission.sectTrialTitle", {
        loc: sectTrialLoc?.name ?? t("sim:career.fallbackLoc.sectGate"),
      }),
      description: t("sim:career.mission.sectTrialDesc", {
        loc: sectTrialLoc?.name ?? t("sim:career.fallbackLoc.renownedTown"),
      }),
      targetLocationId: sectTrialLoc?.id,
      rewardMerit: meritBase + 20,
      rewardSilver: silverBase + 50,
      deadlineDays: 30,
      status: "available",
      issuedYear: state.year,
      issuedMonth: state.month,
    });
    missions.push({
      id: `${prefix}_bandit`,
      orgId: org.id,
      category: "bandit_hunt",
      title: t("sim:career.mission.sectBanditTitle", {
        loc: rivalLoc?.name ?? t("sim:career.fallbackLoc.everywhere"),
      }),
      description: t("sim:career.mission.sectBanditDesc"),
      targetLocationId: rivalLoc?.id,
      rewardMerit: meritBase + 25,
      rewardSilver: silverBase + 40,
      deadlineDays: 30,
      status: "available",
      issuedYear: state.year,
      issuedMonth: state.month,
    });
    if (persuadeTarget) {
      missions.push({
        id: `${prefix}_persuade`,
        orgId: org.id,
        category: "persuade",
        title: t("sim:career.mission.sectPersuadeTitle", { target: persuadeTarget.name }),
        description: t("sim:career.mission.sectPersuadeDesc", { target: persuadeTarget.name }),
        targetCharId: persuadeTarget.id,
        targetLocationId: persuadeTarget.locationId,
        rewardMerit: meritBase + 30,
        rewardSilver: silverBase + 50,
        deadlineDays: 45,
        status: "available",
        issuedYear: state.year,
        issuedMonth: state.month,
      });
    }
  } else if (org.track === "merchant") {
    missions.push({
      id: `${prefix}_trade`,
      orgId: org.id,
      category: "trade",
      title: t("sim:career.mission.merchantTradeTitle", {
        loc: tradeDest?.name ?? t("sim:career.fallbackLoc.tradePort"),
      }),
      description: t("sim:career.mission.merchantTradeDesc", {
        loc: tradeDest?.name ?? t("sim:career.fallbackLoc.distantPort"),
      }),
      targetLocationId: tradeDest?.id,
      rewardMerit: meritBase + 15,
      rewardSilver: silverBase + 160,
      deadlineDays: 30,
      status: "available",
      issuedYear: state.year,
      issuedMonth: state.month,
    });
    missions.push({
      id: `${prefix}_escort`,
      orgId: org.id,
      category: "sect_trial",
      title: t("sim:career.mission.merchantEscortTitle", {
        loc: rivalLoc?.name ?? t("sim:career.fallbackLoc.longRoad"),
      }),
      description: t("sim:career.mission.merchantEscortDesc"),
      targetLocationId: rivalLoc?.id,
      rewardMerit: meritBase + 25,
      rewardSilver: silverBase + 120,
      deadlineDays: 30,
      status: "available",
      issuedYear: state.year,
      issuedMonth: state.month,
    });
    if (persuadeTarget) {
      missions.push({
        id: `${prefix}_persuade`,
        orgId: org.id,
        category: "persuade",
        title: t("sim:career.mission.merchantPersuadeTitle", { target: persuadeTarget.name }),
        description: t("sim:career.mission.merchantPersuadeDesc", { target: persuadeTarget.name }),
        targetCharId: persuadeTarget.id,
        targetLocationId: persuadeTarget.locationId,
        rewardMerit: meritBase + 30,
        rewardSilver: silverBase + 140,
        deadlineDays: 45,
        status: "available",
        issuedYear: state.year,
        issuedMonth: state.month,
      });
    }
  } else {
    // outlaw
    const localEspionageChar =
      otherChars.find((c) => rivalLoc && c.locationId === rivalLoc.id) ?? persuadeTarget;
    missions.push({
      id: `${prefix}_espionage`,
      orgId: org.id,
      category: "espionage",
      title: t("sim:career.mission.outlawEspionageTitle", {
        loc: rivalLoc?.name ?? t("sim:career.fallbackLoc.keyTown"),
      }),
      description: t("sim:career.mission.outlawEspionageDesc", {
        loc: rivalLoc?.name ?? t("sim:career.fallbackLoc.enemyCity"),
      }),
      targetLocationId: rivalLoc?.id,
      targetCharId: localEspionageChar?.id,
      rewardMerit: meritBase + 30,
      rewardSilver: silverBase + 110,
      deadlineDays: 30,
      status: "available",
      issuedYear: state.year,
      issuedMonth: state.month,
    });
    missions.push({
      id: `${prefix}_raid`,
      orgId: org.id,
      category: "bandit_hunt",
      title: t("sim:career.mission.outlawRaidTitle", {
        loc: tradeDest?.name ?? t("sim:career.fallbackLoc.tradeRoad"),
      }),
      description: t("sim:career.mission.outlawRaidDesc", {
        loc: tradeDest?.name ?? t("sim:career.fallbackLoc.imperialRoad"),
      }),
      targetLocationId: tradeDest?.id,
      rewardMerit: meritBase + 20,
      rewardSilver: silverBase + 150,
      deadlineDays: 30,
      status: "available",
      issuedYear: state.year,
      issuedMonth: state.month,
    });
    missions.push({
      id: `${prefix}_expedition`,
      orgId: org.id,
      category: "expedition",
      title: t("sim:career.mission.outlawExpeditionTitle", {
        loc: expeditionTargetLoc?.name ?? t("sim:career.fallbackLoc.fortress"),
      }),
      description: t("sim:career.mission.outlawExpeditionDesc"),
      targetLocationId: expeditionTargetLoc?.id,
      targetOrgId: expeditionTargetLoc?.ownerOrgId ?? undefined,
      rewardMerit: meritBase + 45,
      rewardSilver: silverBase + 140,
      deadlineDays: 45,
      status: "available",
      issuedYear: state.year,
      issuedMonth: state.month,
    });
  }

  // Scale every mission's deadline to accommodate real round-trip travel time
  for (const m of missions) {
    m.deadlineDays = dynamicDeadline(m.deadlineDays, m.targetLocationId);
  }

  return missions;
}

export function getCurrentCouncilSession(
  state: WorldState,
  orgId: string
): CouncilSession | null {
  const typed = state.councilSessions?.[orgId];
  if (typed && typed.year === state.year && typed.month === state.month) {
    return typed;
  }
  const legacyRaw = state.vars[councilVarKey(orgId)];
  if (typeof legacyRaw === "string") {
    try {
      const parsed = JSON.parse(legacyRaw) as CouncilSession;
      state.councilSessions = state.councilSessions ?? {};
      state.councilSessions[orgId] = parsed;
      delete state.vars[councilVarKey(orgId)];
      if (parsed.year === state.year && parsed.month === state.month) {
        return parsed;
      }
    } catch {
      delete state.vars[councilVarKey(orgId)];
    }
  }
  return null;
}

function saveCouncilSession(state: WorldState, session: CouncilSession): void {
  state.councilSessions = state.councilSessions ?? {};
  state.councilSessions[session.orgId] = session;
  delete state.vars[councilVarKey(session.orgId)];
}

export function openCouncil(
  state: WorldState,
  charId: string = state.playerCharId,
  rng?: DeterministicRNG,
  narrative: NarrativeProvider = defaultNarrativeProvider
): { ok: boolean; session: CouncilSession | null; message: string } {
  const ch = state.characters[charId];
  if (!ch || !ch.alive || !ch.orgId) {
    state.pendingCouncil = false;
    return {
      ok: false,
      session: null,
      message: t("sim:career.councilNoOrg"),
    };
  }
  if (isCharacterImprisoned(state, ch.id)) {
    state.pendingCouncil = false;
    return {
      ok: false,
      session: null,
      message: t("sim:time.imprisonActionLocked"),
    };
  }
  const org = state.organizations[ch.orgId];
  if (!org) {
    state.pendingCouncil = false;
    return { ok: false, session: null, message: t("sim:career.councilOrgMissing") };
  }
  const isLeader = org.leaderId === ch.id;
  if (ch.rank < 1 && !isLeader) {
    state.pendingCouncil = false;
    return {
      ok: false,
      session: null,
      message: t("sim:career.councilRankTooLow"),
    };
  }

  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  let session = getCurrentCouncilSession(state, org.id);

  const participants = Object.values(state.characters)
    .filter((c) => c.alive && c.orgId === org.id)
    .sort((a, b) => b.rank - a.rank || a.id.localeCompare(b.id))
    .slice(0, 8)
    .map((c) => c.id);

  const ownedLocationIds = Object.values(state.locations)
    .filter((l) => l.ownerOrgId === org.id)
    .map((l) => l.id)
    .sort();

  const activeMission = getActiveCouncilMission(state, charId);

  if (!session) {
    const missions = generateCouncilMissions(state, org, ch, activeRng);
    session = {
      orgId: org.id,
      orgName: org.name,
      track: org.track,
      year: state.year,
      month: state.month,
      participants,
      missions,
      activeMission,
      canDelegate: ch.rank >= 2 || isLeader,
      ownedLocationIds,
      availablePolicies: [
        "develop_economy",
        "prepare_war",
        "recruit_talent",
        "maintain_order",
      ],
    };
    saveCouncilSession(state, session);
    if (charId === state.playerCharId) {
      pushSimNotice(state, "", "seal_stamp");
    }
  } else {
    session.activeMission = activeMission;
    session.canDelegate = ch.rank >= 2 || isLeader;
    session.ownedLocationIds = ownedLocationIds;
    saveCouncilSession(state, session);
  }

  state.rngState = activeRng.getState();
  state.pendingCouncil = true;
  state.speed = "paused";
  state.autoPauseReason = "council";

  const hqLoc = state.locations[org.hqLocationId];
  const openingMsg = narrative.renderDispatch(
    "council",
    "council.opening",
    { location: hqLoc?.name ?? t("sim:career.fallbackLoc.mainHall"), org: org.name },
    { state, speaker: ch, location: hqLoc, org }
  );

  return {
    ok: true,
    session,
    message: openingMsg,
  };
}

export function closeCouncil(state: WorldState): void {
  state.pendingCouncil = false;
  if (state.autoPauseReason === "council") {
    state.autoPauseReason = null;
  }
}

export function getActiveCouncilMission(
  state: WorldState,
  charId: string = state.playerCharId
): CouncilMission | null {
  const legacyRaw = state.vars[activeMissionVarKey(charId)];
  if (typeof legacyRaw === "string") {
    try {
      const parsed = JSON.parse(legacyRaw) as CouncilMission;
      state.activeMissions = state.activeMissions ?? {};
      state.activeMissions[charId] = parsed;
      delete state.vars[activeMissionVarKey(charId)];
      return parsed;
    } catch {
      delete state.vars[activeMissionVarKey(charId)];
      return null;
    }
  }
  return state.activeMissions?.[charId] ?? null;
}

function setActiveCouncilMission(
  state: WorldState,
  charId: string,
  mission: CouncilMission | null
): void {
  state.activeMissions = state.activeMissions ?? {};
  if (mission) {
    state.activeMissions[charId] = mission;
  } else {
    delete state.activeMissions[charId];
  }
  delete state.vars[activeMissionVarKey(charId)];
}

export function acceptCouncilMission(
  state: WorldState,
  missionId: string,
  charId: string = state.playerCharId
): { ok: boolean; mission: CouncilMission | null; message: string } {
  const ch = state.characters[charId];
  if (!ch || !ch.orgId) {
    return { ok: false, mission: null, message: t("sim:career.missionNoOrg") };
  }
  const session =
    state.councilSessions?.[ch.orgId] ?? getCurrentCouncilSession(state, ch.orgId);
  if (!session) {
    return { ok: false, mission: null, message: t("sim:career.missionNoSession") };
  }

  const mission = session.missions.find((m) => m.id === missionId);
  if (!mission) {
    return { ok: false, mission: null, message: t("sim:career.missionNotFound") };
  }
  if (mission.status === "completed") {
    return { ok: false, mission, message: t("sim:career.missionAlreadyCompleted") };
  }

  mission.status = "accepted";
  mission.acceptedDay = state.totalDays;
  mission.progressDone = false;
  session.activeMission = mission;
  saveCouncilSession(state, session);
  setActiveCouncilMission(state, charId, { ...mission });

  const sovereign = isCharacterOrgSovereign(state, charId);

  state.chronicleLog.push({
    year: state.year,
    month: state.month,
    day: state.day,
    text: t(
      sovereign
        ? "sim:career.sovereignMissionAcceptedChronicle"
        : "sim:career.missionAcceptedChronicle",
      { name: ch.name, title: mission.title }
    ),
  });

  return {
    ok: true,
    mission,
    message: t(
      sovereign ? "sim:career.sovereignMissionAccepted" : "sim:career.missionAccepted",
      { title: mission.title }
    ),
  };
}

export function recordCouncilMissionProgress(
  state: WorldState,
  charId: string,
  eventKind:
    | "domestic"
    | "duel"
    | "battle"
    | "debate"
    | "trade"
    | "travel"
    | "talk"
    | "gift"
    | "scout",
  refId?: string,
  options?: {
    isSparring?: boolean;
    won?: boolean;
    locationId?: string;
    enemyMartial?: number;
  }
): boolean {
  if (options?.won === false) return false;
  const active = getActiveCouncilMission(state, charId);
  if (!active || active.status !== "accepted" || active.progressDone) return false;

  const actor = state.characters[charId];
  const refCharLocId =
    refId && state.characters[refId] ? state.characters[refId]!.locationId : undefined;
  const resolvedLocId =
    options?.locationId ??
    (refId && state.locations[refId] ? refId : refCharLocId);
  const sameOrRegionalLocation = (locId?: string): boolean => {
    if (!active.targetLocationId || !locId) return true;
    if (locId === active.targetLocationId) return true;
    const aRegion = state.locations[active.targetLocationId]?.regionId;
    const bRegion = state.locations[locId]?.regionId;
    return Boolean(aRegion && bRegion && aRegion === bRegion);
  };

  let matched = false;
  switch (active.category) {
    case "domestic": {
      const targetStillOwned =
        !active.targetLocationId ||
        !actor?.orgId ||
        state.locations[active.targetLocationId]?.ownerOrgId === actor.orgId;
      matched =
        eventKind === "domestic" &&
        (!active.targetLocationId ||
          !resolvedLocId ||
          resolvedLocId === active.targetLocationId ||
          (!targetStillOwned &&
            Boolean(actor?.orgId) &&
            state.locations[resolvedLocId]?.ownerOrgId === actor?.orgId));
      break;
    }
    case "bandit_hunt":
      matched =
        !options?.isSparring &&
        (eventKind === "duel" || eventKind === "battle") &&
        sameOrRegionalLocation(resolvedLocId);
      break;
    case "sect_trial": {
      const actorMartial = actor?.stats.martial ?? 60;
      const worthyArenaTrial =
        !active.id.endsWith("_escort") &&
        eventKind === "duel" &&
        Boolean(options?.isSparring) &&
        (options?.enemyMartial ?? 0) >= Math.max(52, actorMartial - 12);
      matched =
        (!options?.isSparring &&
          (eventKind === "duel" || eventKind === "battle") &&
          sameOrRegionalLocation(resolvedLocId)) ||
        worthyArenaTrial ||
        (active.id.endsWith("_escort") &&
          eventKind === "trade" &&
          (!active.targetLocationId || !resolvedLocId || resolvedLocId === active.targetLocationId));
      break;
    }
    case "expedition": {
      const isAdjacentBorder =
        Boolean(active.targetLocationId) &&
        Boolean(resolvedLocId) &&
        [...state.roads, ...state.trails].some(
          (e) =>
            (e.from === active.targetLocationId && e.to === resolvedLocId) ||
            (e.to === active.targetLocationId && e.from === resolvedLocId)
        );
      matched =
        !options?.isSparring &&
        (eventKind === "battle" || eventKind === "duel") &&
        (sameOrRegionalLocation(resolvedLocId) || isAdjacentBorder);
      break;
    }
    case "trade":
      matched =
        eventKind === "trade" &&
        (!active.targetLocationId || !refId || refId === active.targetLocationId);
      break;
    case "persuade":
      matched =
        (eventKind === "debate" &&
          (!active.targetCharId || !refId || refId === active.targetCharId)) ||
        (eventKind === "gift" && (!active.targetCharId || refId === active.targetCharId)) ||
        (eventKind === "talk" &&
          (!active.targetCharId || refId === active.targetCharId) &&
          (state.characters[refId ?? ""]?.affinityToPlayer ?? 0) >= 25);
      break;
    case "espionage":
      matched =
        ((eventKind === "scout" || (eventKind === "duel" && !options?.isSparring) || eventKind === "debate") &&
          (!active.targetLocationId ||
            !refId ||
            refId === active.targetLocationId ||
            resolvedLocId === active.targetLocationId ||
            refId === active.targetCharId)) ||
        (eventKind === "talk" &&
          ((active.targetCharId && refId === active.targetCharId) ||
            resolvedLocId === active.targetLocationId) &&
          (state.characters[refId ?? ""]?.affinityToPlayer ?? 0) >= 25);
      break;
  }

  if (!matched) return false;
  active.progressDone = true;
  setActiveCouncilMission(state, charId, active);
  const ch = state.characters[charId];
  if (ch?.orgId) {
    const session = state.councilSessions?.[ch.orgId];
    if (session) {
      const m = session.missions.find((item) => item.id === active.id);
      if (m) m.progressDone = true;
      if (session.activeMission?.id === active.id) session.activeMission.progressDone = true;
      saveCouncilSession(state, session);
    }
  }
  return true;
}

export function checkCouncilMissionStatus(
  state: WorldState,
  charId: string = state.playerCharId
): {
  mission: CouncilMission | null;
  ready: boolean;
  expired: boolean;
  daysRemaining: number;
  hintKey: string;
} {
  const active = getActiveCouncilMission(state, charId);
  if (!active) {
    return { mission: null, ready: false, expired: false, daysRemaining: 0, hintKey: "none" };
  }
  const acceptedDay = active.acceptedDay ?? state.totalDays;
  const elapsed = Math.max(0, state.totalDays - acceptedDay);
  const daysRemaining = Math.max(0, active.deadlineDays - elapsed);
  const expired = elapsed > active.deadlineDays && !active.progressDone;

  // Require real category progress rather than passive arrival at targetLocationId
  const ready = Boolean(active.progressDone);

  return {
    mission: active,
    ready: ready && !expired,
    expired,
    daysRemaining,
    hintKey: expired ? "expired" : ready ? "ready" : active.category,
  };
}

export function abandonCouncilMission(
  state: WorldState,
  charId: string = state.playerCharId
): { ok: boolean; meritPenalty: number; message: string } {
  const ch = state.characters[charId];
  if (!ch) {
    return { ok: false, meritPenalty: 0, message: t("sim:career.missionInvalidChar") };
  }
  const active = getActiveCouncilMission(state, charId);
  if (!active) {
    return { ok: false, meritPenalty: 0, message: t("sim:career.missionNoActive") };
  }

  const status = checkCouncilMissionStatus(state, charId);
  const est = estimateCouncilMission(state, active, charId);
  const targetDead = Boolean(
    active.targetCharId && !state.characters[active.targetCharId]?.alive
  );
  const impossible =
    targetDead ||
    status.expired ||
    !est.reachableInTime ||
    est.bestTravelDays === null ||
    est.bestTravelDays > status.daysRemaining;

  const meritPenalty = impossible ? 0 : 15;
  if (meritPenalty > 0) {
    addCharacterMerit(state, charId, -meritPenalty);
  }

  setActiveCouncilMission(state, charId, null);

  if (ch.orgId) {
    const session = state.councilSessions?.[ch.orgId];
    if (session) {
      const m = session.missions.find((item) => item.id === active.id);
      if (m) m.status = "failed";
      if (session.activeMission?.id === active.id) {
        session.activeMission = null;
      }
      saveCouncilSession(state, session);
    }
  }

  const sovereign = isCharacterOrgSovereign(state, charId);
  const msg = impossible
    ? t(
        sovereign
          ? "sim:career.sovereignMissionAbandonedNoPenalty"
          : "sim:career.missionAbandonedNoPenalty",
        { title: active.title }
      )
    : t(
        sovereign
          ? "sim:career.sovereignMissionAbandonedPenalty"
          : "sim:career.missionAbandonedPenalty",
        {
          title: active.title,
          penalty: meritPenalty,
        }
      );

  state.chronicleLog.push({
    year: state.year,
    month: state.month,
    day: state.day,
    text: msg,
  });

  return { ok: true, meritPenalty, message: msg };
}

export function completeCouncilMission(
  state: WorldState,
  charId: string = state.playerCharId,
  missionId?: string,
  options: { force?: boolean } = {}
): {
  ok: boolean;
  meritGained: number;
  silverGained: number;
  promoted: boolean;
  assessmentGrade?: AssessmentGrade;
  counselPointsGained?: number;
  message: string;
} {
  const ch = state.characters[charId];
  if (!ch) {
    return {
      ok: false,
      meritGained: 0,
      silverGained: 0,
      promoted: false,
      message: t("sim:career.missionInvalidChar"),
    };
  }

  const active = getActiveCouncilMission(state, charId);
  if (!active || (missionId && active.id !== missionId)) {
    return {
      ok: false,
      meritGained: 0,
      silverGained: 0,
      promoted: false,
      message: t("sim:career.missionNoActive"),
    };
  }
  if (!ch.orgId || active.orgId !== ch.orgId) {
    setActiveCouncilMission(state, charId, null);
    return {
      ok: false,
      meritGained: 0,
      silverGained: 0,
      promoted: false,
      message: t("sim:career.missionNoActive"),
    };
  }

  const sovereign = isCharacterOrgSovereign(state, charId);
  const statusCheck = checkCouncilMissionStatus(state, charId);
  if (statusCheck.expired && !options.force) {
    active.status = "failed";
    setActiveCouncilMission(state, charId, null);
    return {
      ok: false,
      meritGained: 0,
      silverGained: 0,
      promoted: false,
      message: t(
        sovereign ? "sim:career.sovereignMissionExpired" : "sim:career.missionExpired",
        { title: active.title }
      ),
    };
  }
  if (!statusCheck.ready && !options.force) {
    return {
      ok: false,
      meritGained: 0,
      silverGained: 0,
      promoted: false,
      message: t(
        sovereign ? "sim:career.sovereignMissionNotReady" : "sim:career.missionNotReady",
        {
          title: active.title,
          days: statusCheck.daysRemaining,
        }
      ),
    };
  }

  active.status = "completed";
  addCharacterMerit(state, charId, active.rewardMerit);
  const cfg = getBalanceConfig(state);
  const missionOrg = ch.orgId ? state.organizations[ch.orgId] : undefined;
  if (missionOrg && active.rewardSilver > 0) {
    const orgShare = Math.round(
      active.rewardSilver * cfg.economy.macro.missionTreasuryDrawShare
    );
    const drawn = Math.min(Math.max(0, missionOrg.treasury), orgShare);
    missionOrg.treasury = Math.max(0, missionOrg.treasury - drawn);
  }
  ch.wealth = clamp(ch.wealth + active.rewardSilver, 0, 10_000_000);
  ch.fame = clamp(ch.fame + 15, 0, 10_000);

  // Annual assessment grading & counsel points (zero change to base merit/silver pacing)
  let assessmentGrade: AssessmentGrade;
  if (!Number.isFinite(active.acceptedDay)) {
    assessmentGrade = "competent";
  } else {
    const elapsedDays = Math.max(0, state.totalDays - active.acceptedDay!);
    const speedRatio = elapsedDays / Math.max(1, active.deadlineDays);
    assessmentGrade =
      speedRatio <= 0.55 ? "outstanding" : speedRatio <= 0.85 ? "diligent" : "competent";
  }
  const counselPointsGained =
    assessmentGrade === "outstanding" ? 3 : assessmentGrade === "diligent" ? 2 : 1;
  ch.lastAssessmentGrade = assessmentGrade;
  ch.counselPoints = clamp((ch.counselPoints ?? 0) + counselPointsGained, 0, 999);

  if (assessmentGrade === "outstanding") {
    if (ch.patronCharId && ch.orgId) {
      const patron = state.characters[ch.patronCharId];
      if (patron && patron.alive && patron.id !== ch.id && patron.orgId === ch.orgId) {
        addCharacterMerit(state, patron.id, 15);
        patron.counselPoints = clamp((patron.counselPoints ?? 0) + 1, 0, 999);
      }
    }
    const livingDistinctSovereign = Boolean(
      missionOrg?.leaderId &&
        missionOrg.leaderId !== ch.id &&
        state.characters[missionOrg.leaderId]?.alive &&
        state.characters[missionOrg.leaderId]?.orgId === missionOrg.id
    );
    if (livingDistinctSovereign) {
      ch.fame = clamp(ch.fame + 5, 0, 10_000);
      if (ch.rank >= 2 && (ch.counselPoints ?? 0) >= 12) {
        ch.grantedPurpleGold = true;
      }
    }
  }

  const targetLoc = active.targetLocationId
    ? state.locations[active.targetLocationId]
    : state.locations[ch.locationId];

  if (targetLoc) {
    switch (active.category) {
      case "domestic":
        targetLoc.prosperity = clamp(targetLoc.prosperity + 4, 0, 100);
        targetLoc.order = clamp(targetLoc.order + 3, 0, 100);
        targetLoc.treasury = clamp(targetLoc.treasury + 120, 0, 10_000_000);
        break;
      case "bandit_hunt":
        targetLoc.order = clamp(targetLoc.order + 7, 0, 100);
        break;
      case "trade":
        targetLoc.prosperity = clamp(targetLoc.prosperity + 3, 0, 100);
        state.statsCounters.caravansCompleted += 1;
        break;
      case "sect_trial":
        state.statsCounters.sectEvents += 1;
        ch.stats.martial = clamp(ch.stats.martial + 1, 1, 100);
        break;
      case "expedition":
        ch.stats.command = clamp(ch.stats.command + 1, 1, 100);
        break;
      case "espionage": {
        awardCharacterArtXp(state, ch, "stealth", 55);
        break;
      }
      case "persuade":
        if (active.targetCharId && state.characters[active.targetCharId]) {
          const targetChar = state.characters[active.targetCharId]!;
          targetChar.affinityToPlayer = clamp(targetChar.affinityToPlayer + 15, -100, 100);
        }
        break;
    }
  }

  // Update cached session status
  if (ch.orgId) {
    const session = state.councilSessions?.[ch.orgId];
    if (session) {
      const m = session.missions.find((item) => item.id === active.id);
      if (m) m.status = "completed";
      session.activeMission = null;
      saveCouncilSession(state, session);
    }
  }
  setActiveCouncilMission(state, charId, null);

  let promoted = false;
  const promoCheck = canPromote(state, charId);
  if (promoCheck.eligible) {
    const promo = promoteCharacter(state, charId);
    promoted = promo.ok;
  }

  const msg = t(
    sovereign ? "sim:career.sovereignMissionCompleted" : "sim:career.missionCompleted",
    {
      name: ch.name,
      title: active.title,
      merit: active.rewardMerit,
      silver: active.rewardSilver,
    }
  );
  state.chronicleLog.push({
    year: state.year,
    month: state.month,
    day: state.day,
    text: msg,
  });

  return {
    ok: true,
    meritGained: active.rewardMerit,
    silverGained: active.rewardSilver,
    promoted,
    assessmentGrade,
    counselPointsGained,
    message: msg,
  };
}

export function issueDelegationPolicy(
  state: WorldState,
  locationId: string,
  policy: DelegationPolicy,
  charId: string = state.playerCharId
): DelegationResult {
  const ch = state.characters[charId];
  const loc = state.locations[locationId];
  if (!ch || !ch.alive || !loc) {
    return { ok: false, locationId, policy, message: t("sim:career.delegationInvalid") };
  }

  const org = ch.orgId ? state.organizations[ch.orgId] : undefined;
  const isLeader = org?.leaderId === ch.id;
  if (ch.rank < 2 && !isLeader) {
    return {
      ok: false,
      locationId,
      policy,
      message: t("sim:career.delegationRankTooLow"),
    };
  }
  const hasOrgControl = Boolean(ch.orgId && loc.ownerOrgId === ch.orgId);
  if (!hasOrgControl) {
    return {
      ok: false,
      locationId,
      policy,
      message: t("sim:career.delegationNotOwned", { loc: loc.name }),
    };
  }

  state.delegationPolicies[locationId] = policy;
  loc.delegationPolicy = policy;

  const msg = t("sim:career.delegationIssued", {
    name: ch.name,
    loc: loc.name,
    policy: t(`sim:career.policy.${policy}`),
  });
  state.chronicleLog.push({
    year: state.year,
    month: state.month,
    day: state.day,
    text: msg,
  });

  return {
    ok: true,
    locationId,
    policy,
    message: msg,
  };
}

function applyDelegationPolicyToLocation(
  state: WorldState,
  loc: Location,
  policy: DelegationPolicy,
  rng: DeterministicRNG
): string {
  const maxGarrison = Math.min(200_000, Math.floor(loc.population * 0.25));
  const region = state.regions[loc.regionId];
  const preferredTroop = region?.troopAffinity[0] ?? "sword_shield";

  switch (policy) {
    case "develop_economy": {
      const cfg = getBalanceConfig(state);
      const macro = cfg.economy.macro;
      loc.prosperity = clamp(loc.prosperity + 2, 0, 100);
      const rawSilver =
        macro.delegationEconomyBaseGain +
        (loc.prosperity / 100) *
          (macro.delegationEconomyMaxGain - macro.delegationEconomyBaseGain);
      const treasuryRatio = loc.treasury / Math.max(1, macro.softLocationTreasuryCap);
      const treasuryAttenuation =
        treasuryRatio <= macro.delegationEconomySoftCapRatio
          ? 1.0
          : Math.max(
              macro.delegationEconomyPostCapSlope,
              1.0 -
                ((treasuryRatio - macro.delegationEconomySoftCapRatio) /
                  Math.max(0.05, 1.0 - macro.delegationEconomySoftCapRatio)) *
                  (1.0 - macro.delegationEconomyPostCapSlope)
            );
      const silverGain = Math.max(
        15,
        Math.round(
          softCap(rawSilver * treasuryAttenuation, macro.delegationEconomyMaxGain, 0.2)
        )
      );
      const rawGrain = Math.round(90 + loc.population * 0.0025);
      const granaryRatio = loc.granary / Math.max(1, macro.softLocationGranaryCap);
      const grainAttenuation =
        granaryRatio <= macro.delegationEconomySoftCapRatio
          ? 1.0
          : macro.delegationEconomyPostCapSlope;
      const grainGain = Math.max(25, Math.round(rawGrain * grainAttenuation));
      loc.treasury = clamp(loc.treasury + silverGain, 0, 10_000_000);
      loc.granary = clamp(loc.granary + grainGain, 0, 5_000_000);
      return t("sim:career.delegationReportEconomy", {
        loc: loc.name,
        silver: silverGain,
        grain: grainGain,
      });
    }
    case "prepare_war": {
      const recruitCost = 180;
      if (loc.treasury >= recruitCost && loc.totalGarrison < maxGarrison) {
        const room = maxGarrison - loc.totalGarrison;
        const addCount = Math.min(room, Math.max(40, Math.round(loc.population * 0.004)));
        loc.treasury -= recruitCost;
        loc.garrisonTroops[preferredTroop] =
          (loc.garrisonTroops[preferredTroop] ?? 0) + addCount;
        loc.totalGarrison = Math.min(maxGarrison, loc.totalGarrison + addCount);
        return t("sim:career.delegationReportWarRecruit", {
          loc: loc.name,
          count: addCount,
        });
      }
      loc.order = clamp(loc.order + 1, 0, 100);
      return t("sim:career.delegationReportWarDrill", { loc: loc.name });
    }
    case "recruit_talent": {
      const residents = Object.values(state.characters)
        .filter((c) => c.alive && c.locationId === loc.id && c.id !== state.playerCharId)
        .sort((a, b) => a.id.localeCompare(b.id));
      const picked = rng.pick(residents);
      if (picked) {
        picked.affinityToPlayer = clamp(picked.affinityToPlayer + 3, -100, 100);
      }
      if (loc.ownerOrgId) {
        const org = state.organizations[loc.ownerOrgId];
        if (org?.leaderId) {
          addCharacterMerit(state, org.leaderId, 10);
        }
      }
      loc.prosperity = clamp(loc.prosperity + 1, 0, 100);
      return t("sim:career.delegationReportRecruit", { loc: loc.name });
    }
    case "maintain_order": {
      loc.order = clamp(loc.order + 4, 0, 100);
      return t("sim:career.delegationReportOrder", { loc: loc.name, order: loc.order });
    }
  }
}

export function executeMonthlyDelegations(
  state: WorldState,
  rng?: DeterministicRNG
): { locationsProcessed: number; reports: string[] } {
  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  const reports: string[] = [];
  const locIds = Object.keys(state.locations).sort();
  let processed = 0;

  for (const locId of locIds) {
    const loc = state.locations[locId]!;
    const policy = state.delegationPolicies[locId] ?? loc.delegationPolicy;
    if (!policy) continue;
    // Sync both fields
    state.delegationPolicies[locId] = policy;
    loc.delegationPolicy = policy;
    const report = applyDelegationPolicyToLocation(state, loc, policy, activeRng);
    reports.push(report);
    processed += 1;
  }

  state.rngState = activeRng.getState();
  return { locationsProcessed: processed, reports };
}

// --- M4 Career Endgame Evaluation & Triggering ---

export const MERCHANT_ENDGAME_WEALTH_THRESHOLD = 50_000;

export interface CareerEndgameTrackStatus {
  track: TrackId;
  eligible: boolean;
  endingKey: string;
  endingTitle: string;
  progressValue: number;
  thresholdValue: number;
  progressText: string;
}

export interface CareerEndgameEvaluation {
  achieved: boolean;
  bestTrack: TrackId | null;
  endingKey: string | null;
  endingTitle: string | null;
  championCharId: string;
  tracks: Record<TrackId, CareerEndgameTrackStatus>;
}

const ENDGAME_KEY_BY_TRACK: Record<TrackId, string> = {
  court: "ending_court_unification",
  sect: "ending_sect_supreme",
  merchant: "ending_merchant_hegemon",
  outlaw: "ending_outlaw_ascension",
};

function getEndgameTitle(track: TrackId): string {
  return t(`sim:career.endgameTitle.${track}`);
}

export function evaluateCareerEndgame(
  state: WorldState,
  actorId: string = state.playerCharId,
  options: { syncVars?: boolean } = {}
): CareerEndgameEvaluation {
  const actor = state.characters[actorId] ?? state.characters[state.playerCharId];
  const resolvedId = actor?.id ?? actorId;
  const actorOrg = actor?.orgId ? state.organizations[actor.orgId] : undefined;
  const allLocs = Object.values(state.locations).sort((a, b) => a.id.localeCompare(b.id));
  const allOrgs = Object.values(state.organizations).sort((a, b) => a.id.localeCompare(b.id));

  const hasTopRank = Boolean(
    actor &&
      !isCharacterImprisoned(state, actor.id) &&
      (actor.rank >= 4 || (actorOrg && actorOrg.leaderId === actor.id))
  );

  const isControlledByActor = (loc: Location): boolean => {
    if (!actor) return false;
    if (actor.orgId && loc.ownerOrgId === actor.orgId) return true;
    if (loc.rulerCharId === actor.id) return true;
    return false;
  };

  const isFormallyAlliedLoc = (loc: Location, forbidTrack?: TrackId): boolean => {
    if (isControlledByActor(loc)) return false;
    if (!actorOrg || !loc.ownerOrgId) return false;
    const ownerOrg = state.organizations[loc.ownerOrgId];
    if (!ownerOrg || (forbidTrack && ownerOrg.track === forbidTrack)) return false;
    const mutualAlly =
      actorOrg.allies.includes(loc.ownerOrgId) || ownerOrg.allies.includes(actorOrg.id);
    return mutualAlly && (actorOrg.relations[loc.ownerOrgId] ?? 0) >= 65;
  };

  // 1. Court Unification: rank 4/leader + (>= 20 direct locations OR >= 75% of "city" locations + imperial seat)
  const controlledLocs = allLocs.filter(isControlledByActor);
  const cityLocs = allLocs.filter((l) => l.type === "city");
  const controlledCities = cityLocs.filter(isControlledByActor);
  const imperialSeat =
    allLocs.find((l) => l.tags.includes("imperial_capital")) ??
    cityLocs.slice().sort((a, b) => b.prosperity - a.prosperity)[0];
  const hasImperialSeat = Boolean(imperialSeat && isControlledByActor(imperialSeat));
  const cityThreshold75 = Math.max(1, Math.ceil(cityLocs.length * 0.75));
  const courtCondition =
    controlledLocs.length >= 20 ||
    (cityLocs.length > 0 && controlledCities.length >= cityThreshold75 && hasImperialSeat);
  const courtEligible = Boolean(
    actor &&
      hasTopRank &&
      actor.track === "court" &&
      (!actorOrg || actorOrg.track === "court") &&
      courtCondition
  );

  // 2. Sect Supreme: rank 4/leader in sect + unify sects (allied credit capped <= 34% so >= 2/3 must be direct or defeated)
  const sectOrgs = allOrgs.filter((o) => o.track === "sect");
  const sectLocs = allLocs.filter((l) => l.type === "sect" || l.tags.includes("sect"));
  const isSectDirectlySubdued = (sOrg: Organization): boolean => {
    if (!actor) return false;
    if (actor.orgId && sOrg.id === actor.orgId) return true;
    if (sOrg.leaderId === actor.id) return true;
    if (state.flags[`sect_defeated_${sOrg.id}`] === true) return true;
    const hq = state.locations[sOrg.hqLocationId];
    if (hq && isControlledByActor(hq)) return true;
    return false;
  };
  const isSectAlliedSubmission = (sOrg: Organization): boolean => {
    if (isSectDirectlySubdued(sOrg) || !actorOrg) return false;
    const allied =
      actorOrg.allies.includes(sOrg.id) || sOrg.allies.includes(actorOrg.id);
    return allied && (actorOrg.relations[sOrg.id] ?? 0) >= 75;
  };
  const directSectOrgs = sectOrgs.filter(isSectDirectlySubdued);
  const alliedSectOrgs = sectOrgs.filter(isSectAlliedSubmission);
  const maxSectAlliedCredit = Math.floor(Math.max(1, sectOrgs.length) * 0.34);
  const creditedSectOrgsCount =
    directSectOrgs.length + Math.min(alliedSectOrgs.length, maxSectAlliedCredit);

  const directSectLocs = sectLocs.filter(
    (l) =>
      isControlledByActor(l) ||
      Boolean(
        l.ownerOrgId &&
          state.organizations[l.ownerOrgId] &&
          isSectDirectlySubdued(state.organizations[l.ownerOrgId]!)
      )
  );
  const alliedSectLocs = sectLocs.filter(
    (l) =>
      !directSectLocs.includes(l) &&
      (isFormallyAlliedLoc(l) ||
        Boolean(
          l.ownerOrgId &&
            state.organizations[l.ownerOrgId] &&
            isSectAlliedSubmission(state.organizations[l.ownerOrgId]!)
        ))
  );
  const maxSectLocAlliedCredit = Math.floor(Math.max(1, sectLocs.length) * 0.34);
  const creditedSectLocsCount =
    directSectLocs.length + Math.min(alliedSectLocs.length, maxSectLocAlliedCredit);

  const totalSects = Math.max(sectOrgs.length, sectLocs.length);
  const unifiedSectsCount =
    sectOrgs.length > 0 && sectLocs.length > 0
      ? Math.min(creditedSectOrgsCount, creditedSectLocsCount)
      : Math.max(creditedSectOrgsCount, creditedSectLocsCount);
  const allSectsUnified =
    totalSects > 0 &&
    (sectOrgs.length === 0 || creditedSectOrgsCount >= sectOrgs.length) &&
    (sectLocs.length === 0 || creditedSectLocsCount >= sectLocs.length);
  const controlledSectSeatsCount = sectLocs.filter((l) => isControlledByActor(l)).length;
  const hasSectFoundation = Boolean(
    actor &&
      (controlledSectSeatsCount >= 2 ||
        (actor.discipleIds?.length ?? 0) >= 2 ||
        (actorOrg?.branches?.length ?? 0) >= 2 ||
        (actor.martialCards.length >= 8 && actor.innerArts.length >= 3))
  );
  const sectEligible = Boolean(
    actor && actor.track === "sect" && hasTopRank && allSectsUnified && hasSectFoundation
  );

  // 3. Merchant Hegemon: rank 4/leader + (>= 60% trade hubs [allied credit <= 25%] OR wealth >= 50k + real trade dominance)
  const tradeLocs = allLocs.filter(
    (l) =>
      l.type === "port" ||
      l.tags.includes("merchant_hub") ||
      l.tags.includes("trade_hub") ||
      l.tags.includes("river_port")
  );
  const directTradeLocs = tradeLocs.filter(
    (l) =>
      isControlledByActor(l) ||
      Boolean(actorOrg?.branches?.includes(l.id))
  );
  const activeMonopolyCount = Object.values(actorOrg?.monopolies ?? {}).filter(
    (exp) => typeof exp === "number" && exp >= state.totalDays
  ).length;
  const alliedOnlyTradeLocs = tradeLocs.filter((l) => isFormallyAlliedLoc(l));
  const maxTradeAlliedCredit = Math.floor(Math.max(1, tradeLocs.length) * 0.25);
  const creditedTradeCount =
    directTradeLocs.length +
    Math.min(alliedOnlyTradeLocs.length, maxTradeAlliedCredit) +
    Math.min(2, activeMonopolyCount);
  const computedRouteShare =
    tradeLocs.length > 0
      ? Math.round((creditedTradeCount / tradeLocs.length) * 100)
      : 0;
  const merchantOrgsTreasury = allOrgs
    .filter((o) => o.track === "merchant")
    .reduce((s, o) => s + o.treasury, 0);
  const playerCaravansSettled =
    actor && actor.id === state.playerCharId
      ? ensurePlayerCareerStats(state).caravansSettled
      : 0;
  const hasWealthAndDominance = Boolean(
    actor &&
      actor.wealth >= MERCHANT_ENDGAME_WEALTH_THRESHOLD &&
      (computedRouteShare >= 40 ||
        (playerCaravansSettled >= 8 && computedRouteShare >= 20) ||
        (actorOrg &&
          merchantOrgsTreasury > 0 &&
          actorOrg.treasury >= merchantOrgsTreasury * 0.55 &&
          directTradeLocs.length >= 2))
  );
  const effectiveRouteShare = hasWealthAndDominance
    ? Math.max(60, computedRouteShare)
    : computedRouteShare;
  const merchantEligible = Boolean(
    actor &&
      hasTopRank &&
      actor.track === "merchant" &&
      (!actorOrg || actorOrg.track === "merchant") &&
      (effectiveRouteShare >= 60 || hasWealthAndDominance)
  );

  // 4. Outlaw Ascension: rank 4/leader + topple imperial authority OR >= 6 outlaw strongholds/hubs (Court allies excluded, allied credit <= 2)
  const strongholds = allLocs.filter(
    (l) => l.type === "stronghold" || l.tags.includes("outlaw")
  );
  const keyHubs = allLocs.filter(
    (l) =>
      l.tags.includes("shadow_hub") ||
      l.tags.includes("imperial_capital") ||
      l.tags.includes("capital_tier") ||
      l.tags.includes("ancient_capital")
  );
  const directOutlawMap = new Map<string, Location>();
  const alliedOutlawMap = new Map<string, Location>();
  for (const l of [...strongholds, ...keyHubs]) {
    if (isControlledByActor(l)) {
      directOutlawMap.set(l.id, l);
    } else if (isFormallyAlliedLoc(l, "court")) {
      alliedOutlawMap.set(l.id, l);
    }
  }
  const outlawNodesCount =
    directOutlawMap.size + Math.min(alliedOutlawMap.size, 2);
  const allStrongholdsHeld =
    strongholds.length > 0 &&
    strongholds.every((l) => isControlledByActor(l) || isFormallyAlliedLoc(l, "court"));
  const seatOwnerOrg = imperialSeat?.ownerOrgId
    ? state.organizations[imperialSeat.ownerOrgId]
    : undefined;
  const seatLeaderDead = Boolean(
    state.flags.imperial_tyrant_slain === true ||
      (seatOwnerOrg?.leaderId && state.characters[seatOwnerOrg.leaderId]?.alive === false)
  );
  const imperialToppled = Boolean(
    hasImperialSeat ||
      state.flags.imperial_authority_toppled === true ||
      (imperialSeat?.ownerOrgId &&
        state.organizations[imperialSeat.ownerOrgId]?.track === "outlaw") ||
      (seatLeaderDead && allStrongholdsHeld && directOutlawMap.size >= 3)
  );
  const shadowDominance = Boolean(
    allStrongholdsHeld &&
      directOutlawMap.size >= 4 &&
      (outlawNodesCount >= Math.max(4, strongholds.length + 2) || outlawNodesCount >= 6)
  );
  const outlawEligible = Boolean(
    actor &&
      actor.track === "outlaw" &&
      hasTopRank &&
      ((imperialToppled && outlawNodesCount >= 3) ||
        shadowDominance ||
        (directOutlawMap.size >= 4 && outlawNodesCount >= 6))
  );

  // Sync dynamic IronScript progress vars for player only when explicitly allowed (never during pure React renders)
  if (options.syncVars !== false && actor && actor.id === state.playerCharId) {
    state.vars.player_controlled_cities = courtEligible
      ? Math.max(20, controlledLocs.length)
      : controlledLocs.length;
    state.vars.sects_unified_count =
      allSectsUnified && !sectEligible
        ? Math.max(0, totalSects - 1)
        : unifiedSectsCount;
    state.vars.merchant_route_share = effectiveRouteShare;
    state.vars.outlaw_strongholds_and_capitals = outlawEligible
      ? Math.max(6, outlawNodesCount)
      : outlawNodesCount;
  }

  const tracks: Record<TrackId, CareerEndgameTrackStatus> = {
    court: {
      track: "court",
      eligible: courtEligible,
      endingKey: ENDGAME_KEY_BY_TRACK.court,
      endingTitle: getEndgameTitle("court"),
      progressValue: controlledLocs.length,
      thresholdValue: 20,
      progressText: hasImperialSeat
        ? t("sim:career.endgameProgressCourtImperial", {
            controlled: controlledLocs.length,
            cities: controlledCities.length,
            cityThreshold: cityThreshold75,
          })
        : t("sim:career.endgameProgressCourt", {
            controlled: controlledLocs.length,
            cities: controlledCities.length,
            cityThreshold: cityThreshold75,
          }),
    },
    sect: {
      track: "sect",
      eligible: sectEligible,
      endingKey: ENDGAME_KEY_BY_TRACK.sect,
      endingTitle: getEndgameTitle("sect"),
      progressValue: unifiedSectsCount,
      thresholdValue: Math.max(1, totalSects),
      progressText: t("sim:career.endgameProgressSect", {
        unified: unifiedSectsCount,
        total: Math.max(1, totalSects),
        rank: actor?.rank ?? 0,
      }),
    },
    merchant: {
      track: "merchant",
      eligible: merchantEligible,
      endingKey: ENDGAME_KEY_BY_TRACK.merchant,
      endingTitle: getEndgameTitle("merchant"),
      progressValue: effectiveRouteShare,
      thresholdValue: 60,
      progressText: t("sim:career.endgameProgressMerchant", {
        share: effectiveRouteShare,
        wealth: actor?.wealth ?? 0,
        threshold: MERCHANT_ENDGAME_WEALTH_THRESHOLD,
      }),
    },
    outlaw: {
      track: "outlaw",
      eligible: outlawEligible,
      endingKey: ENDGAME_KEY_BY_TRACK.outlaw,
      endingTitle: getEndgameTitle("outlaw"),
      progressValue: outlawNodesCount,
      thresholdValue: 6,
      progressText: imperialToppled
        ? t("sim:career.endgameProgressOutlawToppled", { nodes: outlawNodesCount })
        : t("sim:career.endgameProgressOutlaw", { nodes: outlawNodesCount }),
    },
  };

  let bestTrack: TrackId | null = null;
  if (actor && tracks[actor.track].eligible) {
    bestTrack = actor.track;
  } else {
    const order: TrackId[] = ["court", "sect", "merchant", "outlaw"];
    for (const t of order) {
      if (tracks[t].eligible) {
        bestTrack = t;
        break;
      }
    }
  }

  return {
    achieved: bestTrack !== null,
    bestTrack,
    endingKey: bestTrack ? tracks[bestTrack].endingKey : null,
    endingTitle: bestTrack ? tracks[bestTrack].endingTitle : null,
    championCharId: resolvedId,
    tracks,
  };
}

export function triggerCareerEndgame(
  state: WorldState,
  track?: TrackId,
  narrative: NarrativeProvider = defaultNarrativeProvider,
  options: { actorId?: string; endingKey?: string; endingTitle?: string } = {}
): EndgameResult {
  const actorId = options.actorId ?? state.playerCharId;
  const evaluation = evaluateCareerEndgame(state, actorId);
  const actor = state.characters[actorId] ?? state.characters[state.playerCharId];
  const resolvedTrack: TrackId =
    track ?? evaluation.bestTrack ?? actor?.track ?? "court";
  const endingKey = options.endingKey ?? ENDGAME_KEY_BY_TRACK[resolvedTrack];
  const endingTitle = options.endingTitle ?? getEndgameTitle(resolvedTrack);

  const biography = generateBiographyScroll(state, actorId, resolvedTrack, {
    endingKey,
    endingTitle,
    narrative,
  });

  const result: EndgameResult = {
    track: resolvedTrack,
    endingKey,
    championCharId: biography.championCharId,
    year: state.year,
    month: state.month,
    biography,
  };

  state.endgameResult = result;
  state.endgameAcknowledged = false;
  state.speed = "paused";
  state.autoPauseReason = "endgame";

  const chronicleText = t("sim:career.endgameChronicle", {
    name: biography.championName,
    title: endingTitle,
  });
  state.chronicleLog.push({
    year: state.year,
    month: state.month,
    day: state.day,
    text: chronicleText,
  });

  const loc = actor ? state.locations[actor.locationId] : undefined;
  const fallbackRealm = t("sim:career.fallbackLoc.realm");
  state.gazette.push({
    id: `gaz_endgame_${state.totalDays}_${state.gazette.length + 1}`,
    year: state.year,
    month: state.month,
    day: state.day,
    regionId: loc?.regionId,
    locationId: loc?.id,
    category: resolvedTrack === "merchant" ? "economy" : resolvedTrack === "sect" ? "jianghu" : "politics",
    templateKey: "endgame.rumor.crowned",
    params: { actor: biography.championName, location: loc?.name ?? fallbackRealm },
    text:
      state.narrativeTemplates["endgame.rumor.crowned"] !== undefined
        ? narrative.renderRumor(
            "endgame.rumor.crowned",
            { actor: biography.championName, location: loc?.name ?? fallbackRealm },
            { state, speaker: actor, location: loc }
          )
        : t("sim:career.endgameGazetteFallback", {
            year: state.year,
            month: state.month,
            name: biography.championName,
            title: endingTitle,
          }),
  });

  return result;
}

export function acknowledgeCareerEndgame(state: WorldState): void {
  if (!state.endgameResult) return;
  state.endgameAcknowledged = true;
  if (state.autoPauseReason === "endgame") {
    state.autoPauseReason = null;
  }
}

// ============================================================================
// Phase 2: Asymmetric Four-Track Strategic Verbs & High-Rank Leadership Agency
// ============================================================================

export function appointLocationGovernor(
  state: WorldState,
  locationId: string,
  officerCharId: string,
  actorCharId: string = state.playerCharId
): { ok: boolean; message: string } {
  const actor = state.characters[actorCharId];
  const officer = state.characters[officerCharId];
  const loc = state.locations[locationId];
  if (!actor || !officer || !officer.alive || !loc || !actor.orgId) {
    return { ok: false, message: t("sim:career.commandInvalidTarget") };
  }
  const org = state.organizations[actor.orgId];
  if (!org || loc.ownerOrgId !== org.id || officer.orgId !== org.id) {
    return { ok: false, message: t("sim:career.commandWrongOrg") };
  }
  const isLeader = org.leaderId === actor.id;
  if (!isLeader && actor.rank < 3 && !hasRankAuthority(state, actor, "appoint_rank")) {
    return { ok: false, message: t("sim:career.commandNeedRank", { rank: 3 }) };
  }
  loc.rulerCharId = officer.id;
  officer.locationId = loc.id;
  const affinityBoost = (officer.officeResentment ?? 0) > 0 ? 15 : 10;
  officer.officeResentment = 0;
  officer.affinityToPlayer = clamp(officer.affinityToPlayer + affinityBoost, -100, 100);
  const msg = t("sim:career.governorAppointed", { officer: officer.name, loc: loc.name });
  state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
  return { ok: true, message: msg };
}

export function transferCityGarrison(
  state: WorldState,
  fromLocId: string,
  toLocId: string,
  amount: number,
  actorCharId: string = state.playerCharId
): { ok: boolean; transferred: number; message: string } {
  const actor = state.characters[actorCharId];
  const fromLoc = state.locations[fromLocId];
  const toLoc = state.locations[toLocId];
  if (!actor || !actor.orgId || !fromLoc || !toLoc || fromLocId === toLocId || amount <= 0) {
    return { ok: false, transferred: 0, message: t("sim:career.commandInvalidTarget") };
  }
  const org = state.organizations[actor.orgId];
  if (!org || fromLoc.ownerOrgId !== org.id || toLoc.ownerOrgId !== org.id) {
    return { ok: false, transferred: 0, message: t("sim:career.commandWrongOrg") };
  }
  const isLeader = org.leaderId === actor.id;
  if (!isLeader && actor.rank < 3 && !hasRankAuthority(state, actor, "command_army")) {
    return { ok: false, transferred: 0, message: t("sim:career.commandNeedRank", { rank: 3 }) };
  }
  const transferPath = pathfind(
    state,
    fromLoc.id,
    toLoc.id,
    "regular",
    state.season,
    org.id,
    getCharacterPassAccessOrgIds(state, actor.id)
  );
  if (!transferPath || transferPath.path.length < 2) {
    return {
      ok: false,
      transferred: 0,
      message: t("sim:career.transferRoadBlocked", {
        from: fromLoc.name,
        to: toLoc.name,
      }),
    };
  }
  const maxDrawable = Math.max(0, fromLoc.totalGarrison - 200);
  const maxToCap = Math.max(0, Math.floor(toLoc.population * 0.25) - toLoc.totalGarrison);
  const actual = Math.min(Math.floor(amount), maxDrawable, maxToCap);
  if (actual <= 0) {
    return { ok: false, transferred: 0, message: t("sim:career.transferNoTroops") };
  }
  let remaining = actual;
  for (const tType of Object.keys(fromLoc.garrisonTroops) as TroopType[]) {
    if (remaining <= 0) break;
    const avail = fromLoc.garrisonTroops[tType] ?? 0;
    const take = Math.min(avail, remaining);
    if (take > 0) {
      fromLoc.garrisonTroops[tType] = avail - take;
      toLoc.garrisonTroops[tType] = (toLoc.garrisonTroops[tType] ?? 0) + take;
      remaining -= take;
    }
  }
  const moved = actual - remaining;
  fromLoc.totalGarrison = Math.max(0, fromLoc.totalGarrison - moved);
  toLoc.totalGarrison += moved;
  const msg = t("sim:career.garrisonTransferred", {
    count: moved,
    from: fromLoc.name,
    to: toLoc.name,
  });
  state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
  return { ok: true, transferred: moved, message: msg };
}

export function dispatchSubordinateExpedition(
  state: WorldState,
  stagingLocId: string,
  targetLocId: string,
  officerCharId: string,
  actorCharId: string = state.playerCharId
): { ok: boolean; squad?: Squad; message: string } {
  const actor = state.characters[actorCharId];
  const officer = state.characters[officerCharId];
  const staging = state.locations[stagingLocId];
  const target = state.locations[targetLocId];
  if (!actor || !actor.orgId || !officer || !officer.alive || !staging || !target) {
    return { ok: false, message: t("sim:career.commandInvalidTarget") };
  }
  const org = state.organizations[actor.orgId];
  if (!org || staging.ownerOrgId !== org.id || officer.orgId !== org.id || target.ownerOrgId === org.id) {
    return { ok: false, message: t("sim:career.commandWrongOrg") };
  }
  const isLeader = org.leaderId === actor.id;
  if (!isLeader && actor.rank < 3 && !hasRankAuthority(state, actor, "command_army")) {
    return { ok: false, message: t("sim:career.commandNeedRank", { rank: 3 }) };
  }
  if (target.ownerOrgId && org.allies.includes(target.ownerOrgId)) {
    return { ok: false, message: t("combat:battleSim.campaignAlliedTarget", { org: state.organizations[target.ownerOrgId]?.name ?? target.ownerOrgId }) };
  }
  if (staging.totalGarrison < 600) {
    return { ok: false, message: t("sim:career.transferNoTroops") };
  }
  const pathRes = pathfind(state, staging.id, target.id, "regular", state.season, org.id);
  if (!pathRes || pathRes.path.length < 2) {
    return { ok: false, message: t("sim:economy.caravanInvalidRoute") };
  }
  const officerCap = getCharacterCommandCap(state, officer.id);
  const maxExpedition = Math.min(officerCap, Math.floor(staging.totalGarrison * 0.52));
  const scaleRatio = Math.min(0.52, maxExpedition / Math.max(1, staging.totalGarrison));
  const stacks: TroopStack[] = [];
  let totalSent = 0;
  for (const key of Object.keys(staging.garrisonTroops) as TroopType[]) {
    const avail = staging.garrisonTroops[key] ?? 0;
    const take = Math.floor(avail * scaleRatio);
    if (take > 0) {
      staging.garrisonTroops[key] = avail - take;
      stacks.push({ type: key, count: take, morale: 88 });
      totalSent += take;
    }
  }
  staging.totalGarrison = Math.max(0, staging.totalGarrison - totalSent);
  if (target.ownerOrgId && !org.atWarWith.includes(target.ownerOrgId)) {
    org.atWarWith.push(target.ownerOrgId);
    const enemyOrg = state.organizations[target.ownerOrgId];
    if (enemyOrg && !enemyOrg.atWarWith.includes(org.id)) {
      enemyOrg.atWarWith.push(org.id);
    }
  }
  const sqId = `sq_sub_army_${state.totalDays}_${Object.keys(state.squads).length + 1}`;
  const squad: Squad = {
    id: sqId,
    name: t("sim:agentAi.armySquadName", { org: org.name }),
    ownerCharId: officer.id,
    orgId: org.id,
    kind: "army",
    mode: "regular",
    path: pathRes.path.slice(),
    edgeIndex: 0,
    edgeProgress: 0,
    pos: { x: staging.x, y: staging.y },
    destinationId: target.id,
    troops: stacks,
    intent: "raid",
  };
  state.squads[sqId] = squad;
  const msg = t("sim:career.subordinateExpeditionSent", {
    officer: officer.name,
    count: totalSent,
    target: target.name,
  });
  state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
  return { ok: true, squad, message: msg };
}

export function recruitDisciple(
  state: WorldState,
  discipleCharId: string,
  masterCharId: string = state.playerCharId
): { ok: boolean; message: string } {
  const master = state.characters[masterCharId];
  const disciple = state.characters[discipleCharId];
  if (!master || !disciple || !disciple.alive || master.id === disciple.id) {
    return { ok: false, message: t("sim:career.commandInvalidTarget") };
  }
  const isLeader = Boolean(master.orgId && state.organizations[master.orgId]?.leaderId === master.id);
  const canRecruit =
    isLeader ||
    master.rank >= 3 ||
    hasRankAuthority(state, master, "recruit_disciple") ||
    master.arts.combat >= 4;
  if (!canRecruit) {
    return { ok: false, message: t("sim:career.commandNeedRank", { rank: 3 }) };
  }
  if (
    hasVerticalKinOrMentorBond(master, disciple) ||
    isSwornSiblingPair(master, disciple)
  ) {
    return { ok: false, message: t("sim:career.discipleEthicsBlocked") };
  }
  if (disciple.affinityToPlayer < 50 && master.id === state.playerCharId) {
    return { ok: false, message: t("sim:career.discipleNeedAffinity", { min: 50 }) };
  }
  master.discipleIds = master.discipleIds ?? [];
  const maxDisciples = 4 + getAccoladeModifiers(master.honoraryAccolade).discipleCapBonus;
  if (master.discipleIds.length >= maxDisciples) {
    return { ok: false, message: t("sim:career.discipleCapReached", { max: maxDisciples }) };
  }
  disciple.masterId = master.id;
  if (!master.discipleIds.includes(disciple.id)) {
    master.discipleIds.push(disciple.id);
  }
  disciple.affinityToPlayer = clamp(disciple.affinityToPlayer + 12, -100, 100);
  if (master.orgId && !disciple.orgId) {
    clearCharacterFactionOffice(state, disciple);
    disciple.orgId = master.orgId;
    disciple.track = master.track;
  }
  recordMemoryEdge(state, disciple.id, master.id, "mentored", 40, "memory.mentored", {
    master: master.name,
  });
  const msg = t("sim:career.discipleRecruited", { master: master.name, disciple: disciple.name });
  state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
  return { ok: true, message: msg };
}

export function bestowManualToMember(
  state: WorldState,
  recipientCharId: string,
  cardId: string,
  actorCharId: string = state.playerCharId
): { ok: boolean; message: string } {
  const actor = state.characters[actorCharId];
  const recipient = state.characters[recipientCharId];
  const cardDef = state.martialCards[cardId];
  if (!actor || !recipient || !recipient.alive || !cardDef || !actor.martialCards.includes(cardId)) {
    return { ok: false, message: t("sim:career.commandInvalidTarget") };
  }
  const isLeader = Boolean(actor.orgId && state.organizations[actor.orgId]?.leaderId === actor.id);
  if (!isLeader && actor.rank < 3 && !hasRankAuthority(state, actor, "grant_manual")) {
    return { ok: false, message: t("sim:career.commandNeedRank", { rank: 3 }) };
  }
  if (!recipient.martialCards.includes(cardId)) {
    recipient.martialCards.push(cardId);
  }
  recipient.stats.martial = clamp(recipient.stats.martial + 2, 1, 100);
  recipient.affinityToPlayer = clamp(recipient.affinityToPlayer + 15, -100, 100);
  const msg = t("sim:career.manualBestowed", {
    actor: actor.name,
    recipient: recipient.name,
    skill: cardDef.name,
  });
  state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
  return { ok: true, message: msg };
}

export function bidRegionalMonopoly(
  state: WorldState,
  regionId: string,
  actorCharId: string = state.playerCharId
): { ok: boolean; costPaid: number; message: string } {
  const actor = state.characters[actorCharId];
  const region = state.regions[regionId];
  if (!actor || !actor.orgId || !region) {
    return { ok: false, costPaid: 0, message: t("sim:career.commandInvalidTarget") };
  }
  const org = state.organizations[actor.orgId];
  if (!org) return { ok: false, costPaid: 0, message: t("sim:career.commandInvalidTarget") };
  const isLeader = org.leaderId === actor.id;
  if (
    !isLeader &&
    actor.rank < 2 &&
    !hasRankAuthority(state, actor, "monopoly_bid") &&
    !hasRankAuthority(state, actor, "control_routes")
  ) {
    return { ok: false, costPaid: 0, message: t("sim:career.commandNeedRank", { rank: 2 }) };
  }
  org.monopolies = org.monopolies ?? {};
  const ownExpiry = org.monopolies[regionId];
  if (typeof ownExpiry === "number" && ownExpiry >= state.totalDays) {
    return {
      ok: false,
      costPaid: 0,
      message: t("sim:career.monopolyAlreadyHeld", {
        region: region.name,
        days: Math.max(1, ownExpiry - state.totalDays),
      }),
    };
  }
  const cdKey = `monopoly_cd_${org.id}_${regionId}`;
  const lastBidDay = getActionDay(state, cdKey);
  if (typeof lastBidDay === "number" && state.totalDays - lastBidDay < 15) {
    return {
      ok: false,
      costPaid: 0,
      message: t("sim:career.monopolyCooldown", {
        region: region.name,
        days: 15 - (state.totalDays - lastBidDay),
      }),
    };
  }
  const rivalHolder = Object.values(state.organizations).find(
    (o) =>
      o.id !== org.id &&
      typeof o.monopolies?.[regionId] === "number" &&
      o.monopolies[regionId]! >= state.totalDays
  );
  const cost = rivalHolder ? 1350 : 900;
  if (actor.wealth < cost && org.treasury < cost) {
    return { ok: false, costPaid: 0, message: t("sim:career.commandInsufficientSilver", { cost }) };
  }
  const paidPersonally = actor.wealth >= cost;
  if (!paidPersonally && actorCharId === state.playerCharId && hasDailyFlag(state, `org_cap_spend_${org.id}`)) {
    return { ok: false, costPaid: 0, message: t("sim:career.orgTreasuryDailyLimit") };
  }
  if (paidPersonally) {
    actor.wealth -= cost;
  } else {
    org.treasury -= cost;
    if (actorCharId === state.playerCharId) {
      setDailyFlag(state, `org_cap_spend_${org.id}`);
    }
  }
  if (rivalHolder?.monopolies) {
    delete rivalHolder.monopolies[regionId];
  }
  org.monopolies[regionId] = state.totalDays + 180;
  setActionDay(state, cdKey, state.totalDays);
  addCharacterMerit(state, actor.id, paidPersonally ? 65 : 18);
  actor.fame = clamp(actor.fame + (paidPersonally ? 30 : 10), 0, 100_000);
  const msg = t("sim:career.monopolyWon", {
    org: org.name,
    region: region.name,
    cost,
  });
  state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
  return { ok: true, costPaid: cost, message: msg };
}

export function openOrgBranch(
  state: WorldState,
  locationId: string,
  actorCharId: string = state.playerCharId
): { ok: boolean; costPaid: number; message: string } {
  const actor = state.characters[actorCharId];
  const loc = state.locations[locationId];
  if (!actor || !actor.orgId || !loc) {
    return { ok: false, costPaid: 0, message: t("sim:career.commandInvalidTarget") };
  }
  const org = state.organizations[actor.orgId];
  if (!org) return { ok: false, costPaid: 0, message: t("sim:career.commandInvalidTarget") };
  org.branches = org.branches ?? [];
  if (org.branches.includes(loc.id)) {
    return { ok: false, costPaid: 0, message: t("sim:career.branchAlreadyExists", { loc: loc.name }) };
  }
  const cost = org.track === "merchant" ? 650 : 450;
  if (actor.wealth < cost && org.treasury < cost) {
    return { ok: false, costPaid: 0, message: t("sim:career.commandInsufficientSilver", { cost }) };
  }
  const paidPersonally = actor.wealth >= cost;
  if (!paidPersonally && actorCharId === state.playerCharId && hasDailyFlag(state, `org_cap_spend_${org.id}`)) {
    return { ok: false, costPaid: 0, message: t("sim:career.orgTreasuryDailyLimit") };
  }
  if (paidPersonally) {
    actor.wealth -= cost;
  } else {
    org.treasury -= cost;
    if (actorCharId === state.playerCharId) {
      setDailyFlag(state, `org_cap_spend_${org.id}`);
    }
  }
  org.branches.push(loc.id);
  state.knownMarketRegions = state.knownMarketRegions ?? {};
  state.knownMarketRegions[loc.regionId] = state.totalDays + 365;
  addCharacterMerit(state, actor.id, paidPersonally ? 45 : 15);
  const msg = t("sim:career.branchOpened", { org: org.name, loc: loc.name, cost });
  state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
  return { ok: true, costPaid: cost, message: msg };
}

export function hasInfiltratedToday(state: WorldState, locationId: string): boolean {
  return hasDailyFlag(state, `infiltrate_day_${locationId}`);
}

export function infiltrateCityUnrest(
  state: WorldState,
  locationId: string,
  actorCharId: string = state.playerCharId
): { ok: boolean; message: string } {
  const actor = state.characters[actorCharId];
  const loc = state.locations[locationId];
  if (!actor || !loc || (actor.orgId && loc.ownerOrgId === actor.orgId)) {
    return { ok: false, message: t("sim:career.commandInvalidTarget") };
  }
  if (
    actor.track !== "outlaw" &&
    actor.arts.stealth < 3 &&
    !hasRankAuthority(state, actor, "infiltrate")
  ) {
    return { ok: false, message: t("sim:career.infiltrateNeedStealth") };
  }
  if (actorCharId === state.playerCharId && hasInfiltratedToday(state, loc.id)) {
    return { ok: false, message: t("sim:career.infiltrateAlreadyToday", { loc: loc.name }) };
  }
  const cost = 120;
  if (actor.health < 18 || actor.wealth < cost) {
    return { ok: false, message: t("sim:career.commandInsufficientSilver", { cost }) };
  }
  actor.wealth -= cost;
  actor.health = clamp(actor.health - 14, 1, actor.maxHealth);
  if (actorCharId === state.playerCharId) {
    setDailyFlag(state, `infiltrate_day_${loc.id}`);
  }
  const infiltrateBonusPct = getAccoladeModifiers(actor.honoraryAccolade).infiltrationBonusPct;
  const impact = Math.round((16 + actor.arts.stealth * 3) * (1 + infiltrateBonusPct / 100));
  loc.order = clamp(loc.order - impact, 5, 100);
  loc.granary = Math.max(0, loc.granary - 350);
  actor.infamy = clamp(actor.infamy + 12, 0, 10_000);
  if (actor.orgId) {
    loc.lastInfiltratorOrgId = actor.orgId;
    loc.lastInfiltratedDay = state.totalDays;
    addCharacterMerit(state, actor.id, 28);
  }
  awardCharacterArtXp(state, actor, "stealth", 35);
  recordCouncilMissionProgress(state, actor.id, "scout", loc.id);
  const bountySettlement = settleBlackIronBountiesAtLocation(state, actor.id, loc.id);
  const baseMsg = t("sim:career.infiltrateSuccess", { loc: loc.name, order: loc.order });
  const msg =
    bountySettlement.messages.length > 0
      ? `${baseMsg} ${bountySettlement.messages.join(" ")}`
      : baseMsg;
  state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: baseMsg });
  return { ok: true, message: msg };
}

export function declareIndependenceOrUsurp(
  state: WorldState,
  mode: "usurp" | "found_faction",
  customName?: string,
  actorCharId: string = state.playerCharId
): { ok: boolean; orgId?: string; message: string } {
  const actor = state.characters[actorCharId];
  if (!actor || !actor.alive) {
    return { ok: false, message: t("sim:career.commandInvalidTarget") };
  }
  const cost = 1000;
  if (actor.fame < 400 || actor.wealth < cost) {
    return { ok: false, message: t("sim:career.independenceRequirements", { fame: 400, cost }) };
  }

  if (mode === "usurp") {
    if (!actor.orgId || !state.organizations[actor.orgId]) {
      return { ok: false, message: t("sim:career.commandWrongOrg") };
    }
    const org = state.organizations[actor.orgId]!;
    if (org.leaderId === actor.id) {
      return { ok: false, message: t("sim:career.alreadyLeader") };
    }
    if (actor.rank < 3) {
      return { ok: false, message: t("sim:career.commandNeedRank", { rank: 3 }) };
    }
    actor.wealth -= cost;
    const prevRank = actor.rank;
    applyPatronCoLiabilityOnBetrayal(state, actor.id, org.id, prevRank);
    const prevLeader = org.leaderId ? state.characters[org.leaderId] : undefined;
    if (prevLeader && prevLeader.alive) {
      prevLeader.rank = 3;
      prevLeader.title = getRankTitle(state, prevLeader.track, 3);
      prevLeader.affinityToPlayer = clamp(prevLeader.affinityToPlayer - 45, -100, 100);
      recordMemoryEdge(state, prevLeader.id, actor.id, "betrayal", 55, "memory.usurped", {
        org: org.name,
      });
    }
    clearCharacterFactionOffice(state, actor, org.id);
    org.leaderId = actor.id;
    actor.rank = 4;
    actor.title = getRankTitle(state, actor.track, 4);
    const hq = state.locations[org.hqLocationId];
    if (hq && hq.ownerOrgId === org.id) hq.rulerCharId = actor.id;
    const msg = t("sim:career.usurpSuccess", { actor: actor.name, org: org.name });
    state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
    return { ok: true, orgId: org.id, message: msg };
  }

  // found_faction: raise a brand-new independent banner at actor's current location
  const loc = state.locations[actor.locationId];
  if (!loc) return { ok: false, message: t("sim:career.commandInvalidTarget") };
  actor.wealth -= cost;
  const newOrgId = `org_banner_${state.totalDays}_${Object.keys(state.organizations).length + 1}`;
  const bannerName =
    customName?.trim() || t("sim:career.defaultBannerName", { name: actor.name });
  const newOrg: Organization = {
    id: newOrgId,
    name: bannerName,
    track: actor.track,
    leaderId: actor.id,
    hqLocationId: loc.id,
    color: "#B8312A",
    bannerSymbol:
      splitChineseName(actor.name, {
        explicitSurname: actor.surname,
        extraCompoundSurnames: state.compoundSurnames,
      }).surname || actor.name.slice(0, 1),
    description: bannerName,
    treasury: 1500,
    granary: 2000,
    relations: {},
    atWarWith: [],
    allies: [],
    branches: [loc.id],
  };
  state.organizations[newOrgId] = newOrg;
  const prevOrgId = actor.orgId;
  const prevRank = actor.rank;
  if (prevOrgId && state.organizations[prevOrgId]) {
    clearCharacterFactionOffice(state, actor, prevOrgId);
    applyPatronCoLiabilityOnBetrayal(state, actor.id, prevOrgId, prevRank);
  }
  clearCharacterFactionOffice(state, actor);
  actor.officeResentment = 0;
  actor.orgId = newOrgId;
  actor.rank = 4;
  actor.title = getRankTitle(state, actor.track, 4);
  actor.concurrentTitles = (actor.concurrentTitles ?? []).filter((ct) => ct.orgId !== newOrgId);
  setActiveCouncilMission(state, actor.id, null);
  if (loc.rulerCharId === actor.id || !loc.ownerOrgId) {
    loc.ownerOrgId = newOrgId;
    loc.rulerCharId = actor.id;
  }
  if (prevOrgId && state.organizations[prevOrgId]) {
    const prevOrg = state.organizations[prevOrgId]!;
    prevOrg.relations[newOrgId] = -50;
    newOrg.relations[prevOrgId] = -50;
    if (prevOrg.leaderId === actor.id) {
      const successor = Object.values(state.characters)
        .filter((c) => c.alive && c.orgId === prevOrgId && c.id !== actor.id)
        .sort((a, b) => b.rank - a.rank || b.fame - a.fame)[0];
      prevOrg.leaderId = successor ? successor.id : null;
      if (successor) {
        successor.rank = 4;
        successor.title = getRankTitle(state, successor.track, 4);
      }
    }
  }
  const pSquad = state.squads[state.playerSquadId];
  if (pSquad && actor.id === state.playerCharId) {
    pSquad.orgId = newOrgId;
  }
  const msg = t("sim:career.factionFounded", { actor: actor.name, org: bannerName, loc: loc.name });
  state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
  return { ok: true, orgId: newOrgId, message: msg };
}

export function hasExecutedRankZeroDutyToday(
  state: WorldState,
  charId: string = state.playerCharId
): boolean {
  return hasDailyFlag(state, `rank0_duty_day_${charId}`);
}

/**
 * Grassroots Rank-0 daily duty loop across all 4 career tracks, bridging new recruits
 * smoothly from Rank 0 (no Council / no Domestic authority) to Rank 1 (100 Merit).
 */
export function executeRankZeroDuty(
  state: WorldState,
  locationId?: string,
  actorCharId: string = state.playerCharId
): { ok: boolean; meritGained: number; silverGained: number; promoted: boolean; message: string } {
  const actor = state.characters[actorCharId];
  const loc = state.locations[locationId ?? actor?.locationId ?? ""];
  if (!actor || !actor.alive || !loc) {
    return { ok: false, meritGained: 0, silverGained: 0, promoted: false, message: t("sim:career.commandInvalidTarget") };
  }
  if (isCharacterImprisoned(state, actor.id)) {
    return { ok: false, meritGained: 0, silverGained: 0, promoted: false, message: t("sim:time.imprisonActionLocked") };
  }
  if (!actor.orgId) {
    return {
      ok: false,
      meritGained: 0,
      silverGained: 0,
      promoted: false,
      message: t("city:cityScroll.gov.rank0NeedJoinOrg"),
    };
  }
  if (hasExecutedRankZeroDutyToday(state, actor.id)) {
    return { ok: false, meritGained: 0, silverGained: 0, promoted: false, message: t("sim:career.rank0DutyAlreadyToday") };
  }
  if (actor.health < 16) {
    return {
      ok: false,
      meritGained: 0,
      silverGained: 0,
      promoted: false,
      message: t("sim:time.trainLowStamina", {
        health: actor.health,
        maxHealth: actor.maxHealth,
        minHealth: 16,
      }),
    };
  }

  actor.health = clamp(actor.health - 14, 1, actor.maxHealth);
  setDailyFlag(state, `rank0_duty_day_${actor.id}`);

  const meritGained = actor.orgId ? 35 : 0;
  let silverGained = 40;
  let msg = "";

  if (actor.track === "court") {
    silverGained = 42;
    loc.order = clamp(loc.order + 2, 0, 100);
    awardCharacterArtXp(state, actor, "tactics", 22);
    msg = t("sim:career.rank0DutyCourt", { loc: loc.name, merit: meritGained, silver: silverGained });
  } else if (actor.track === "sect") {
    silverGained = 32;
    awardCharacterArtXp(state, actor, "combat", 25);
    msg = t("sim:career.rank0DutySect", { merit: meritGained, silver: silverGained });
  } else if (actor.track === "merchant") {
    silverGained = 55;
    loc.prosperity = clamp(loc.prosperity + 1, 0, 100);
    awardCharacterArtXp(state, actor, "commerce", 25);
    msg = t("sim:career.rank0DutyMerchant", { loc: loc.name, merit: meritGained, silver: silverGained });
  } else {
    silverGained = 46;
    state.knownMarketRegions = state.knownMarketRegions ?? {};
    state.knownMarketRegions[loc.regionId] = state.totalDays + 45;
    awardCharacterArtXp(state, actor, "stealth", 25);
    msg = t("sim:career.rank0DutyOutlaw", { loc: loc.name, merit: meritGained, silver: silverGained });
  }

  actor.wealth = clamp(actor.wealth + silverGained, 0, 10_000_000);
  if (meritGained > 0) {
    addCharacterMerit(state, actor.id, meritGained);
  }
  let promoted = false;
  if (actor.orgId && actor.rank === 0 && canPromote(state, actor.id).eligible) {
    const promo = promoteCharacter(state, actor.id);
    if (promo.ok) {
      promoted = true;
      msg = `${msg} ${promo.message}`;
    }
  }
  state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
  return { ok: true, meritGained, silverGained, promoted, message: msg };
}

export function refreshMonthlyBountyContracts(
  state: WorldState,
  rng?: DeterministicRNG
): void {
  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  const existing = (state.bountyContracts ?? []).filter(
    (b) => !b.completed && b.expiresDay > state.totalDays && state.characters[b.targetCharId]?.alive
  );
  const outlawOrgs = Object.values(state.organizations)
    .filter((o) => o.track === "outlaw")
    .sort((a, b) => a.id.localeCompare(b.id));
  if (outlawOrgs.length === 0) {
    state.bountyContracts = existing;
    return;
  }

  const cfg = getBalanceConfig(state);
  const bountyCdDays = cfg.economy.macro.bountySameTargetCooldownDays;
  const targetedSet = new Set(existing.map((b) => b.targetCharId));
  const candidates = Object.values(state.characters)
    .filter((c) => {
      if (
        !c.alive ||
        c.id === state.playerCharId ||
        targetedSet.has(c.id) ||
        c.track === "outlaw"
      ) {
        return false;
      }
      if (!(c.wealth >= 1200 || c.rank >= 2 || c.infamy >= 30)) return false;
      const lastBountyDay = getActionDay(state, `bounty_target_cd_${c.id}`);
      if (
        typeof lastBountyDay === "number" &&
        state.totalDays - lastBountyDay < bountyCdDays
      ) {
        return false;
      }
      return true;
    })
    .sort((a, b) => b.wealth - a.wealth || a.id.localeCompare(b.id));

  while (existing.length < 3 && candidates.length > 0) {
    const pool = candidates.slice(0, Math.min(12, candidates.length));
    const picked = activeRng.pick(pool);
    if (!picked) break;
    const idx = candidates.indexOf(picked);
    if (idx >= 0) candidates.splice(idx, 1);
    const issuer = activeRng.pick(outlawOrgs) ?? outlawOrgs[0]!;
    const rewardSilver = clamp(
      Math.round(300 + picked.rank * 80 + Math.min(260, picked.wealth * 0.035)),
      300,
      720
    );
    existing.push({
      id: `bounty_${state.totalDays}_${picked.id}`,
      issuerOrgId: issuer.id,
      targetCharId: picked.id,
      targetLocationId: picked.locationId,
      rewardSilver,
      rewardMerit: 45,
      expiresDay: state.totalDays + 60,
      accepted: false,
      completed: false,
    });
  }
  for (const b of existing) {
    const tc = state.characters[b.targetCharId];
    if (tc) b.targetLocationId = tc.locationId;
  }
  state.bountyContracts = existing.slice(0, 4);
}

export function acceptBountyContract(
  state: WorldState,
  contractId: string,
  actorCharId: string = state.playerCharId
): { ok: boolean; message: string } {
  const actor = state.characters[actorCharId];
  if (!actor || !actor.alive) {
    return { ok: false, message: t("sim:career.commandInvalidTarget") };
  }
  if (
    actor.track !== "outlaw" &&
    actor.arts.stealth < 3 &&
    !hasRankAuthority(state, actor, "bounty_contract") &&
    !hasRankAuthority(state, actor, "assassinate")
  ) {
    return { ok: false, message: t("sim:career.bountyNeedOutlaw") };
  }
  const contract = (state.bountyContracts ?? []).find(
    (b) => b.id === contractId && !b.completed && b.expiresDay >= state.totalDays
  );
  if (!contract) {
    return { ok: false, message: t("sim:career.commandInvalidTarget") };
  }
  contract.accepted = true;
  const target = state.characters[contract.targetCharId];
  const loc = state.locations[target?.locationId ?? contract.targetLocationId];
  return {
    ok: true,
    message: t("sim:career.bountyAccepted", {
      target: target?.name ?? contract.targetCharId,
      loc: loc?.name ?? contract.targetLocationId,
      silver: contract.rewardSilver,
    }),
  };
}

export function settleBountyContractsForDefeatedTarget(
  state: WorldState,
  victorCharId: string,
  defeatedCharIds: readonly string[]
): { settledCount: number; totalSilver: number; totalMerit: number; messages: string[] } {
  const victor = state.characters[victorCharId];
  if (!victor || !state.bountyContracts || state.bountyContracts.length === 0) {
    return { settledCount: 0, totalSilver: 0, totalMerit: 0, messages: [] };
  }
  const canClaim =
    victor.track === "outlaw" ||
    victor.arts.stealth >= 3 ||
    hasRankAuthority(state, victor, "bounty_contract");
  let settledCount = 0;
  let totalSilver = 0;
  let totalMerit = 0;
  const messages: string[] = [];

  const cfg = getBalanceConfig(state);
  const victorOrg = victor.orgId ? state.organizations[victor.orgId] : undefined;

  for (const b of state.bountyContracts) {
    if (b.completed || b.expiresDay < state.totalDays) continue;
    if (!defeatedCharIds.includes(b.targetCharId)) continue;
    if (!b.accepted && !canClaim) continue;
    b.completed = true;
    setActionDay(state, `bounty_target_cd_${b.targetCharId}`, state.totalDays);
    settledCount += 1;
    totalSilver += b.rewardSilver;

    // 1. Honor 100% of contracted bounty silver to victor, drawing issuer org's 65% share from treasury
    const issuerOrg = state.organizations[b.issuerOrgId];
    if (issuerOrg && b.rewardSilver > 0) {
      const orgShare = Math.round(
        b.rewardSilver * cfg.economy.macro.missionTreasuryDrawShare
      );
      const drawn = Math.min(Math.max(0, issuerOrg.treasury), orgShare);
      issuerOrg.treasury = Math.max(0, issuerOrg.treasury - drawn);
    }

    // 2. Confiscate 30% of defeated target's wealth into victor's/issuer's org treasury (solves outlaw treasury depletion)
    //    and recover the remaining 35% of bounty payout from target spoils where available for strict silver conservation
    const target = state.characters[b.targetCharId];
    const beneficiaryOrg = victorOrg ?? issuerOrg;
    if (target && target.wealth > 0) {
      const orgConfiscation = Math.round(
        target.wealth * cfg.economy.macro.bountyOrgCutRate
      );
      const takenForOrg = Math.min(target.wealth, orgConfiscation);
      if (takenForOrg > 0) {
        target.wealth = Math.max(0, target.wealth - takenForOrg);
        if (beneficiaryOrg) {
          beneficiaryOrg.treasury = clamp(
            beneficiaryOrg.treasury + takenForOrg,
            0,
            10_000_000
          );
        }
      }
      const spoilOffset = Math.round(
        b.rewardSilver * (1 - cfg.economy.macro.missionTreasuryDrawShare)
      );
      if (spoilOffset > 0 && target.wealth > 0) {
        target.wealth = Math.max(0, target.wealth - Math.min(target.wealth, spoilOffset));
      }
    }

    victor.wealth = clamp(victor.wealth + b.rewardSilver, 0, 10_000_000);
    victor.infamy = clamp(victor.infamy + 15, 0, 10_000);
    const actualMerit = victor.orgId
      ? addSideCharacterMerit(state, victor.id, "bounty", b.rewardMerit)
      : 0;
    totalMerit += actualMerit;
    awardCharacterArtXp(state, victor, "stealth", 30);
    const targetName = target?.name ?? b.targetCharId;
    const msg = t("sim:career.bountyClaimed", {
      target: targetName,
      silver: b.rewardSilver,
      merit: actualMerit,
    });
    messages.push(msg);
    state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
  }
  return { settledCount, totalSilver, totalMerit, messages };
}

// ============================================================================
// v0.42.0 Da Yin Institutional Canon:
// Sovereign Appointments, Peerage, Explicit Legitimacy, Court Memorials,
// Co-Liable Patronage & Four-Track Specials
// ============================================================================

function deductOrgOrActorSilver(
  state: WorldState,
  org: Organization | undefined,
  actor: Character,
  cost: number,
  preferOrgTreasury = true
): boolean {
  if (cost <= 0) return true;
  const canUseOrgTreasury = Boolean(org && isCharacterOrgSovereign(state, actor.id));
  if (preferOrgTreasury) {
    if (canUseOrgTreasury && org && org.treasury >= cost) {
      org.treasury = Math.max(0, org.treasury - cost);
      return true;
    }
    if (actor.wealth >= cost) {
      actor.wealth = Math.max(0, actor.wealth - cost);
      return true;
    }
    return false;
  }
  if (actor.wealth >= cost) {
    actor.wealth = Math.max(0, actor.wealth - cost);
    return true;
  }
  if (canUseOrgTreasury && org && org.treasury >= cost) {
    org.treasury = Math.max(0, org.treasury - cost);
    return true;
  }
  return false;
}

function clearOfficerFactionOffice(
  state: WorldState,
  org: Organization | undefined,
  officer: Character
): void {
  clearCharacterFactionOffice(state, officer, org?.id);
}

function validateSovereignAndSameOrgOfficer(
  state: WorldState,
  officerCharId: string,
  actorCharId: string,
  options: { allowSelf?: boolean } = {}
):
  | { ok: true; actor: Character; officer: Character; org: Organization }
  | { ok: false; message: string } {
  const actor = state.characters[actorCharId];
  const officer = state.characters[officerCharId];
  if (!actor || !actor.alive || !officer || !officer.alive || !actor.orgId) {
    return { ok: false, message: t("sim:career.commandInvalidTarget") };
  }
  if (isCharacterImprisoned(state, actor.id)) {
    return { ok: false, message: t("sim:time.imprisonActionLocked") };
  }
  if (options.allowSelf === false && actor.id === officer.id) {
    return { ok: false, message: t("sim:career.commandInvalidTarget") };
  }
  const org = state.organizations[actor.orgId];
  if (!org || officer.orgId !== org.id) {
    return { ok: false, message: t("sim:career.commandWrongOrg") };
  }
  if (!isCharacterOrgSovereign(state, actor.id)) {
    return { ok: false, message: t("sim:career.canonNeedSovereign") };
  }
  return { ok: true, actor, officer, org };
}

export function appointFactionOffice(
  state: WorldState,
  officerCharId: string,
  officeId: FactionOfficeId | null,
  actorCharId: string = state.playerCharId
): { ok: boolean; officeId: FactionOfficeId | null; message: string } {
  const check = validateSovereignAndSameOrgOfficer(state, officerCharId, actorCharId, {
    allowSelf: true,
  });
  if (!check.ok) {
    return { ok: false, officeId: null, message: check.message };
  }
  const { actor, officer, org } = check;
  org.officeHolders = org.officeHolders ?? {};

  if (officeId === null) {
    clearOfficerFactionOffice(state, org, officer);
    const msg = t("sim:career.canonOfficeRevoked", { officer: officer.name });
    state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
    return { ok: true, officeId: null, message: msg };
  }

  const allowedOffices = FACTION_OFFICES_BY_TRACK[org.track];
  if (!allowedOffices || !allowedOffices.includes(officeId)) {
    return { ok: false, officeId: null, message: t("sim:career.canonInvalidOffice") };
  }

  // Maintain strict 1-holder uniqueness per unique office and per officer
  if (officer.factionOfficeId && officer.factionOfficeId !== officeId) {
    if (org.officeHolders[officer.factionOfficeId] === officer.id) {
      delete org.officeHolders[officer.factionOfficeId];
    }
  }
  const prevHolderId = org.officeHolders[officeId];
  if (prevHolderId && prevHolderId !== officer.id) {
    const prevHolder = state.characters[prevHolderId];
    if (prevHolder && prevHolder.factionOfficeId === officeId) {
      prevHolder.factionOfficeId = null;
    }
  }

  org.officeHolders[officeId] = officer.id;
  officer.factionOfficeId = officeId;
  officer.officeResentment = 0;
  if (officer.id !== actor.id) {
    officer.affinityToPlayer = clamp(officer.affinityToPlayer + 15, -100, 100);
  }

  const officeTitle = resolveFactionOfficeTitle(officeId, org.track);
  const msg = t("sim:career.canonOfficeAppointed", {
    officer: officer.name,
    office: officeTitle,
  });
  state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
  return { ok: true, officeId, message: msg };
}

export function grantHonoraryAccolade(
  state: WorldState,
  officerCharId: string,
  accoladeId: HonoraryAccoladeId | null,
  actorCharId: string = state.playerCharId
): { ok: boolean; accoladeId: HonoraryAccoladeId | null; message: string } {
  const check = validateSovereignAndSameOrgOfficer(state, officerCharId, actorCharId, {
    allowSelf: true,
  });
  if (!check.ok) {
    return { ok: false, accoladeId: null, message: check.message };
  }
  const { actor, officer, org } = check;

  if (accoladeId === null) {
    officer.honoraryAccolade = null;
    const msg = t("sim:career.canonAccoladeRevoked", { officer: officer.name });
    state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
    return { ok: true, accoladeId: null, message: msg };
  }

  const allowedAccolades = ACCOLADES_BY_TRACK[org.track];
  if (
    !allowedAccolades ||
    !allowedAccolades.includes(accoladeId) ||
    !isSovereignGrantableAccolade(accoladeId) ||
    CHARTER_ONLY_ACCOLADES.has(accoladeId)
  ) {
    return { ok: false, accoladeId: null, message: t("sim:career.canonInvalidAccolade") };
  }

  if (accoladeId === "prime_equity_seal") {
    if (officer.rank < 2) {
      return {
        ok: false,
        accoladeId: null,
        message: t("sim:career.commandNeedRank", { rank: 2 }),
      };
    }
    const existingHolders = Object.values(state.characters).filter(
      (c) =>
        c.alive &&
        c.orgId === org.id &&
        c.id !== officer.id &&
        c.honoraryAccolade === "prime_equity_seal"
    ).length;
    if (existingHolders >= 2) {
      return {
        ok: false,
        accoladeId: null,
        message: t("sim:career.canonInvalidAccolade"),
      };
    }
    const primeSealCost = 400;
    if (
      officer.honoraryAccolade !== "prime_equity_seal" &&
      !deductOrgOrActorSilver(state, org, actor, primeSealCost, true)
    ) {
      return {
        ok: false,
        accoladeId: null,
        message: t("sim:career.commandInsufficientSilver", { cost: primeSealCost }),
      };
    }
  }

  officer.honoraryAccolade = accoladeId;
  if (getAccoladeModifiers(accoladeId).grantsPurpleGold) {
    officer.grantedPurpleGold = true;
  }
  officer.officeResentment = 0;
  if (officer.id !== actor.id) {
    officer.affinityToPlayer = clamp(officer.affinityToPlayer + 12, -100, 100);
  }

  const accoladeTitle = resolveAccoladeTitle(accoladeId);
  const msg = t("sim:career.canonAccoladeGranted", {
    officer: officer.name,
    accolade: accoladeTitle,
  });
  state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
  return { ok: true, accoladeId, message: msg };
}

export function grantPurpleGoldAttire(
  state: WorldState,
  officerCharId: string,
  actorCharId: string = state.playerCharId
): { ok: boolean; costPaid: number; message: string } {
  const check = validateSovereignAndSameOrgOfficer(state, officerCharId, actorCharId, {
    allowSelf: true,
  });
  if (!check.ok) {
    return { ok: false, costPaid: 0, message: check.message };
  }
  const { actor, officer, org } = check;
  if (officer.grantedPurpleGold === true) {
    return {
      ok: false,
      costPaid: 0,
      message: t("sim:career.canonPurpleGoldAlreadyHeld", { officer: officer.name }),
    };
  }
  const cost = 300;
  if (!deductOrgOrActorSilver(state, org, actor, cost, true)) {
    return {
      ok: false,
      costPaid: 0,
      message: t("sim:career.commandInsufficientSilver", { cost }),
    };
  }
  officer.grantedPurpleGold = true;
  officer.officeResentment = 0;
  if (officer.id !== actor.id) {
    officer.affinityToPlayer = clamp(officer.affinityToPlayer + 16, -100, 100);
  }

  const msg = t("sim:career.canonPurpleGoldGranted", {
    officer: officer.name,
    cost,
  });
  state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
  return { ok: true, costPaid: cost, message: msg };
}

export function grantCustomHonorific(
  state: WorldState,
  officerCharId: string,
  rawPrefix: string | null,
  actorCharId: string = state.playerCharId
): { ok: boolean; prefix: string | null; message: string } {
  const check = validateSovereignAndSameOrgOfficer(state, officerCharId, actorCharId, {
    allowSelf: true,
  });
  if (!check.ok) {
    return { ok: false, prefix: null, message: check.message };
  }
  const { actor, officer } = check;

  if (rawPrefix === null || rawPrefix.trim() === "") {
    officer.customHonorificPrefix = null;
    const msg = t("sim:career.canonCustomHonorificCleared", { officer: officer.name });
    state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
    return { ok: true, prefix: null, message: msg };
  }

  const sanitized = sanitizeCustomHonorificPrefix(rawPrefix);
  if (!sanitized) {
    return {
      ok: false,
      prefix: null,
      message: t("sim:career.canonInvalidHonorificPrefix"),
    };
  }

  officer.customHonorificPrefix = sanitized;
  if (officer.id !== actor.id) {
    officer.affinityToPlayer = clamp(officer.affinityToPlayer + 8, -100, 100);
  }
  const msg = t("sim:career.canonCustomHonorificGranted", {
    officer: officer.name,
    prefix: sanitized,
  });
  state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
  return { ok: true, prefix: sanitized, message: msg };
}

export function bestowTreasureToSubordinate(
  state: WorldState,
  officerCharId: string,
  itemId: string,
  actorCharId: string = state.playerCharId
): { ok: boolean; itemId: string; message: string } {
  const check = validateSovereignAndSameOrgOfficer(state, officerCharId, actorCharId, {
    allowSelf: false,
  });
  if (!check.ok) {
    return { ok: false, itemId, message: check.message };
  }
  const { actor, officer } = check;
  const idx = actor.treasures.indexOf(itemId);
  if (idx < 0) {
    return { ok: false, itemId, message: t("sim:career.canonTreasureMissing") };
  }

  actor.treasures.splice(idx, 1);
  if (!actor.treasures.includes(itemId)) {
    if (actor.equippedWeaponId === itemId) actor.equippedWeaponId = undefined;
    if (actor.equippedArmorId === itemId) actor.equippedArmorId = undefined;
    if (actor.equippedSteedId === itemId) actor.equippedSteedId = undefined;
  }

  officer.treasures.push(itemId);
  const itemDef = state.items[itemId];
  if (itemDef?.kind === "weapon" && !officer.equippedWeaponId) {
    officer.equippedWeaponId = itemId;
  } else if (itemDef?.kind === "armor" && !officer.equippedArmorId) {
    officer.equippedArmorId = itemId;
  } else if (itemDef?.kind === "steed" && !officer.equippedSteedId) {
    officer.equippedSteedId = itemId;
  }

  officer.officeResentment = 0;
  officer.affinityToPlayer = clamp(officer.affinityToPlayer + 22, -100, 100);
  recordMemoryEdge(
    state,
    officer.id,
    actor.id,
    "generous_gift",
    45,
    "memory.bestow_treasure",
    { item: itemDef?.name ?? itemId }
  );

  const msg = t("sim:career.canonTreasureBestowed", {
    actor: actor.name,
    officer: officer.name,
    item: itemDef?.name ?? itemId,
  });
  state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
  return { ok: true, itemId, message: msg };
}

export function advanceFactionPeerage(
  state: WorldState,
  customPrefix?: string,
  actorCharId: string = state.playerCharId
): { ok: boolean; newTier: PeerageTier; peerageTitle: string; costPaid: number; message: string } {
  const actor = state.characters[actorCharId];
  const org = actor?.orgId ? state.organizations[actor.orgId] : undefined;
  if (!actor || !actor.alive || !org) {
    return {
      ok: false,
      newTier: 0,
      peerageTitle: "",
      costPaid: 0,
      message: t("sim:career.commandInvalidTarget"),
    };
  }
  if (isCharacterImprisoned(state, actor.id)) {
    return {
      ok: false,
      newTier: (org.peerageTier ?? 0) as PeerageTier,
      peerageTitle: resolvePeerageTitle(state, org),
      costPaid: 0,
      message: t("sim:time.imprisonActionLocked"),
    };
  }
  if (!isCharacterOrgSovereign(state, actor.id)) {
    return {
      ok: false,
      newTier: (org.peerageTier ?? 0) as PeerageTier,
      peerageTitle: resolvePeerageTitle(state, org),
      costPaid: 0,
      message: t("sim:career.canonNeedSovereign"),
    };
  }
  if (isImperialCourtOrg(state, org.id)) {
    return {
      ok: false,
      newTier: (org.peerageTier ?? 0) as PeerageTier,
      peerageTitle: resolvePeerageTitle(state, org),
      costPaid: 0,
      message: t("sim:career.canonPeerageImperialMax"),
    };
  }

  const currentTier = clamp(Math.round(org.peerageTier ?? 0), 0, 4) as PeerageTier;
  if (currentTier >= 4) {
    return {
      ok: false,
      newTier: 4,
      peerageTitle: resolvePeerageTitle(state, org),
      costPaid: 0,
      message: t("sim:career.canonPeerageMaxTier"),
    };
  }

  const nextTier = (currentTier + 1) as PeerageTier;
  const req = PEERAGE_REQUIREMENTS[nextTier];
  const ownedCount = Object.values(state.locations).filter(
    (l) => l.ownerOrgId === org.id && l.population > 0
  ).length;
  if (ownedCount < req.minLocations) {
    return {
      ok: false,
      newTier: currentTier,
      peerageTitle: resolvePeerageTitle(state, org),
      costPaid: 0,
      message: t("sim:career.canonPeerageNeedLocations", {
        required: req.minLocations,
        current: ownedCount,
      }),
    };
  }
  if (actor.fame < req.minFame) {
    return {
      ok: false,
      newTier: currentTier,
      peerageTitle: resolvePeerageTitle(state, org),
      costPaid: 0,
      message: t("sim:career.canonPeerageNeedFame", {
        required: req.minFame,
        current: actor.fame,
      }),
    };
  }

  let sanitizedPrefix: string | null | undefined;
  if (customPrefix !== undefined && customPrefix.trim() !== "") {
    sanitizedPrefix = sanitizeCustomHonorificPrefix(customPrefix);
    if (!sanitizedPrefix) {
      return {
        ok: false,
        newTier: currentTier,
        peerageTitle: resolvePeerageTitle(state, org),
        costPaid: 0,
        message: t("sim:career.canonInvalidHonorificPrefix"),
      };
    }
  }

  if (!deductOrgOrActorSilver(state, org, actor, req.silverCost, true)) {
    return {
      ok: false,
      newTier: currentTier,
      peerageTitle: resolvePeerageTitle(state, org),
      costPaid: 0,
      message: t("sim:career.commandInsufficientSilver", { cost: req.silverCost }),
    };
  }

  org.peerageTier = nextTier;
  if (sanitizedPrefix) {
    org.customPeeragePrefix = sanitizedPrefix;
  }
  actor.fame = clamp(actor.fame + 35 * nextTier, 0, 100_000);
  const peerageTitle = resolvePeerageTitle(state, org);
  const msg = t("sim:career.canonPeerageAdvanced", {
    org: org.name,
    peerage: peerageTitle,
    cost: req.silverCost,
  });
  state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
  state.gazette.push({
    id: `gaz_peerage_${state.totalDays}_${state.gazette.length + 1}`,
    year: state.year,
    month: state.month,
    day: state.day,
    locationId: org.hqLocationId,
    category: "politics",
    templateKey: "career.canonPeerageAdvanced",
    params: { org: org.name, peerage: peerageTitle, cost: req.silverCost },
    text: msg,
  });

  return {
    ok: true,
    newTier: nextTier,
    peerageTitle,
    costPaid: req.silverCost,
    message: msg,
  };
}

export function requestPeacefulAbdication(
  state: WorldState,
  actorCharId: string = state.playerCharId
): { ok: boolean; previousLeaderId?: string; message: string } {
  const actor = state.characters[actorCharId];
  const org = actor?.orgId ? state.organizations[actor.orgId] : undefined;
  if (!actor || !actor.alive || !org) {
    return { ok: false, message: t("sim:career.commandInvalidTarget") };
  }
  if (isCharacterImprisoned(state, actor.id)) {
    return { ok: false, message: t("sim:time.imprisonActionLocked") };
  }
  if (org.leaderId === actor.id) {
    return { ok: false, message: t("sim:career.alreadyLeader") };
  }
  if (actor.rank < 4) {
    return { ok: false, message: t("sim:career.canonAbdicationNeedRank4") };
  }

  const leader = org.leaderId ? state.characters[org.leaderId] : undefined;
  if (!leader || !leader.alive || leader.orgId !== org.id) {
    return { ok: false, message: t("sim:career.canonAbdicationNoLivingLeader") };
  }

  const actorOfficeId = resolveEffectiveFactionOfficeId(state, actor);
  const isCloseBond = Boolean(
    leader.heirIds?.includes(actor.id) ||
      leader.discipleIds?.includes(actor.id) ||
      actor.masterId === leader.id ||
      isSwornSiblingPair(actor, leader) ||
      actorOfficeId === "chancellor" ||
      actorOfficeId === "dharma_elder" ||
      actorOfficeId === "chief_steward" ||
      actorOfficeId === "hall_strategist"
  );
  const requiredAffinity = isCloseBond ? 68 : 80;
  if (actor.id === state.playerCharId && leader.affinityToPlayer < requiredAffinity) {
    return {
      ok: false,
      message: t("sim:career.canonAbdicationNeedAffinity", { required: requiredAffinity }),
    };
  }
  const standingMet =
    actor.fame >= leader.fame * 0.9 || leader.age >= 58 || leader.health <= 35;
  if (!standingMet) {
    return { ok: false, message: t("sim:career.canonAbdicationNeedStanding") };
  }

  clearCharacterFactionOffice(state, actor, org.id);
  org.leaderId = actor.id;
  actor.rank = 4;
  actor.title = getRankTitle(state, actor.track, 4);
  actor.officeResentment = 0;
  const hq = state.locations[org.hqLocationId];
  if (hq && hq.ownerOrgId === org.id) {
    hq.rulerCharId = actor.id;
  }

  const elderPrefix = sanitizeCustomHonorificPrefix(t("sim:career.canonElderPrefix"));
  if (elderPrefix) {
    leader.customHonorificPrefix = elderPrefix;
  }
  leader.grantedPurpleGold = true;
  leader.officeResentment = 0;
  leader.affinityToPlayer = clamp(leader.affinityToPlayer + 20, -100, 100);
  recordMemoryEdge(
    state,
    leader.id,
    actor.id,
    "saved_life",
    60,
    "memory.peaceful_abdication",
    { org: org.name }
  );

  const msg = t("sim:career.canonAbdicationSuccess", {
    actor: actor.name,
    leader: leader.name,
    org: org.name,
  });
  state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
  state.gazette.push({
    id: `gaz_abdicate_${state.totalDays}_${state.gazette.length + 1}`,
    year: state.year,
    month: state.month,
    day: state.day,
    locationId: org.hqLocationId,
    category: "politics",
    templateKey: "career.canonAbdicationSuccess",
    params: { actor: actor.name, leader: leader.name, org: org.name },
    text: msg,
  });
  return { ok: true, previousLeaderId: leader.id, message: msg };
}

export function grantOrRequestAutonomousFief(
  state: WorldState,
  targetLocationId: string,
  beneficiaryCharId: string = state.playerCharId,
  customOrgName?: string,
  actorCharId: string = state.playerCharId
): { ok: boolean; newOrgId?: string; message: string } {
  const actor = state.characters[actorCharId];
  const beneficiary = state.characters[beneficiaryCharId];
  const targetLoc = state.locations[targetLocationId];
  if (!actor || !actor.alive || !beneficiary || !beneficiary.alive || !targetLoc || !actor.orgId) {
    return { ok: false, message: t("sim:career.commandInvalidTarget") };
  }
  if (isCharacterImprisoned(state, actor.id)) {
    return { ok: false, message: t("sim:time.imprisonActionLocked") };
  }
  const org = state.organizations[actor.orgId];
  if (!org || targetLoc.ownerOrgId !== org.id || beneficiary.orgId !== org.id) {
    return { ok: false, message: t("sim:career.commandWrongOrg") };
  }
  if (targetLoc.id === org.hqLocationId) {
    return { ok: false, message: t("sim:career.canonFiefCannotBeHq") };
  }
  if (beneficiary.id === org.leaderId) {
    return { ok: false, message: t("sim:career.alreadyLeader") };
  }
  if (beneficiary.rank < 3) {
    return { ok: false, message: t("sim:career.canonFiefNeedRank3") };
  }

  const ownedLocs = Object.values(state.locations).filter((l) => l.ownerOrgId === org.id);
  const actorIsSovereign = isCharacterOrgSovereign(state, actor.id);
  if (actorIsSovereign) {
    if (ownedLocs.length < 2) {
      return { ok: false, message: t("sim:career.canonFiefNeedMoreCities") };
    }
  } else {
    if (beneficiary.id !== actor.id || targetLoc.rulerCharId !== beneficiary.id) {
      return { ok: false, message: t("sim:career.canonNeedSovereign") };
    }
    if (ownedLocs.length < 3) {
      return { ok: false, message: t("sim:career.canonFiefNeedMoreCities") };
    }
    const leader = org.leaderId ? state.characters[org.leaderId] : undefined;
    if (leader && leader.alive && actor.id === state.playerCharId && leader.affinityToPlayer < 65) {
      return { ok: false, message: t("sim:career.canonFiefNeedLeaderTrust") };
    }
    if (getCharacterMerit(state, beneficiary.id) < 350) {
      return { ok: false, message: t("sim:career.canonFiefNeedMerit", { required: 350 }) };
    }
  }

  const newOrgId = `org_fief_${state.totalDays}_${Object.keys(state.organizations).length + 1}`;
  const fiefName =
    customOrgName?.trim() ||
    t("sim:career.canonDefaultFiefName", { loc: targetLoc.name, name: beneficiary.name });
  const seedTreasury = Math.min(1200, Math.floor(Math.max(0, org.treasury) * 0.25));
  const seedGranary = Math.min(1800, Math.floor(Math.max(0, org.granary) * 0.25));
  org.treasury = Math.max(0, org.treasury - seedTreasury);
  org.granary = Math.max(0, org.granary - seedGranary);
  const newOrg: Organization = {
    id: newOrgId,
    name: fiefName,
    track: org.track,
    leaderId: beneficiary.id,
    hqLocationId: targetLoc.id,
    color: "#4D7C6B",
    bannerSymbol:
      splitChineseName(beneficiary.name, {
        explicitSurname: beneficiary.surname,
        extraCompoundSurnames: state.compoundSurnames,
      }).surname || beneficiary.name.slice(0, 1),
    description: fiefName,
    treasury: seedTreasury,
    granary: seedGranary,
    relations: { [org.id]: 75 },
    atWarWith: [],
    allies: [org.id],
    branches: [targetLoc.id],
    peerageTier: 1,
  };
  state.organizations[newOrgId] = newOrg;

  org.relations[newOrgId] = 75;
  if (!org.allies.includes(newOrgId)) {
    org.allies.push(newOrgId);
  }
  org.atWarWith = org.atWarWith.filter((id) => id !== newOrgId);

  clearOfficerFactionOffice(state, org, beneficiary);
  beneficiary.orgId = newOrgId;
  beneficiary.rank = 4;
  beneficiary.title = getRankTitle(state, beneficiary.track, 4);
  beneficiary.locationId = targetLoc.id;
  beneficiary.officeResentment = 0;
  beneficiary.concurrentTitles = (beneficiary.concurrentTitles ?? []).filter(
    (ct) => ct.orgId !== newOrgId && ct.orgId !== org.id
  );

  targetLoc.ownerOrgId = newOrgId;
  targetLoc.rulerCharId = beneficiary.id;

  if (beneficiary.id === state.playerCharId) {
    const pSquad = state.squads[state.playerSquadId];
    if (pSquad) {
      pSquad.orgId = newOrgId;
    }
    setActiveCouncilMission(state, beneficiary.id, null);
  }

  const patronId = org.leaderId && org.leaderId !== beneficiary.id ? org.leaderId : actor.id;
  if (patronId !== beneficiary.id) {
    recordMemoryEdge(
      state,
      beneficiary.id,
      patronId,
      "patron_protege",
      70,
      "memory.autonomous_fief",
      { org: fiefName, loc: targetLoc.name }
    );
  }

  const msg = t("sim:career.canonFiefGranted", {
    beneficiary: beneficiary.name,
    org: fiefName,
    loc: targetLoc.name,
  });
  state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
  state.gazette.push({
    id: `gaz_fief_${state.totalDays}_${state.gazette.length + 1}`,
    year: state.year,
    month: state.month,
    day: state.day,
    locationId: targetLoc.id,
    category: "politics",
    templateKey: "career.canonFiefGranted",
    params: { beneficiary: beneficiary.name, org: fiefName, loc: targetLoc.name },
    text: msg,
  });
  return { ok: true, newOrgId, message: msg };
}

export function previewRelieveCommandCompliance(
  state: WorldState,
  officerCharId: string,
  stipendGiftSilver = 600
): { score: number; riskBand: "loyal" | "wavering" | "defiant" } {
  const officer = state.characters[officerCharId];
  if (!officer) {
    return { score: 0, riskBand: "defiant" };
  }
  const giftBonus = Math.min(24, Math.floor(Math.max(0, stipendGiftSilver) / 50));
  const rawScore =
    officer.personality.kingly * 0.45 +
    officer.personality.righteous * 0.45 +
    officer.personality.cautious * 0.35 +
    officer.affinityToPlayer * 0.55 -
    officer.personality.hegemon * 0.65 -
    officer.personality.martial * 0.25 -
    (officer.officeResentment ?? 0) * 0.4 +
    giftBonus;
  const score = Math.round(rawScore * 10) / 10;
  const riskBand: "loyal" | "wavering" | "defiant" =
    score >= 30 ? "loyal" : score >= 16 ? "wavering" : "defiant";
  return { score, riskBand };
}

export function relieveOfficerCommandWithPeerage(
  state: WorldState,
  officerCharId: string,
  stipendGiftSilver = 600,
  actorCharId: string = state.playerCharId
): {
  ok: boolean;
  complied: boolean;
  score: number;
  rebelOrgId?: string;
  message: string;
} {
  const check = validateSovereignAndSameOrgOfficer(state, officerCharId, actorCharId, {
    allowSelf: false,
  });
  if (!check.ok) {
    return { ok: false, complied: false, score: 0, message: check.message };
  }
  const { actor, officer, org } = check;
  const governedNonHqLocs = Object.values(state.locations)
    .filter(
      (l) =>
        l.ownerOrgId === org.id &&
        l.rulerCharId === officer.id &&
        l.id !== org.hqLocationId
    )
    .sort((a, b) => a.id.localeCompare(b.id));
  const officerOfficeId = resolveEffectiveFactionOfficeId(state, officer);
  const hasMilitaryOffice =
    officerOfficeId === "privy_commissioner" ||
    officerOfficeId === "circuit_governor" ||
    officerOfficeId === "vanguard_marshal";

  if (governedNonHqLocs.length === 0 && !hasMilitaryOffice) {
    return {
      ok: false,
      complied: false,
      score: 0,
      message: t("sim:career.canonRelieveNoCommand"),
    };
  }

  const stipend = Math.max(0, Math.round(stipendGiftSilver));
  if (stipend > 0 && org.treasury < stipend && actor.wealth < stipend) {
    return {
      ok: false,
      complied: false,
      score: 0,
      message: t("sim:career.commandInsufficientSilver", { cost: stipend }),
    };
  }

  const { score } = previewRelieveCommandCompliance(state, officer.id, stipend);

  if (score >= 22) {
    deductOrgOrActorSilver(state, org, actor, stipend, true);
    officer.wealth = clamp(officer.wealth + stipend, 0, 10_000_000);
    for (const loc of governedNonHqLocs) {
      loc.rulerCharId = actor.id;
    }
    if (hasMilitaryOffice) {
      clearOfficerFactionOffice(state, org, officer);
    }
    officer.locationId = org.hqLocationId;
    officer.rank = 4;
    officer.title = getRankTitle(state, officer.track, 4);
    officer.grantedPurpleGold = true;
    if (!officer.honoraryAccolade) {
      if (org.track === "court") {
        officer.honoraryAccolade =
          resolveCourtBranch(officer) === "martial"
            ? "palace_marshal"
            : "zichen_grand_scholar";
      } else if (org.track === "outlaw") {
        officer.honoraryAccolade = "black_eagle_banner";
      }
    }
    officer.officeResentment = 0;
    officer.affinityToPlayer = clamp(officer.affinityToPlayer + 14, -100, 100);

    const msg = t("sim:career.canonRelieveComplied", {
      officer: officer.name,
      stipend,
    });
    state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
    state.gazette.push({
      id: `gaz_relieve_ok_${state.totalDays}_${state.gazette.length + 1}`,
      year: state.year,
      month: state.month,
      day: state.day,
      locationId: org.hqLocationId,
      category: "politics",
      templateKey: "career.canonRelieveComplied",
      params: { officer: officer.name, stipend },
      text: msg,
    });
    return { ok: true, complied: true, score, message: msg };
  }

  // Defiant branch: landless military officer defects as an estranged free-agent rebel general
  // without spawning a 0-land organization pointing at parent HQ.
  if (governedNonHqLocs.length === 0) {
    const prevRank = officer.rank;
    clearOfficerFactionOffice(state, org, officer);
    applyPatronCoLiabilityOnBetrayal(state, officer.id, org.id, prevRank);

    const adjacentNonOrgLocs = state.roads
      .map((r) => (r.from === officer.locationId ? r.to : r.to === officer.locationId ? r.from : null))
      .filter((id): id is string => Boolean(id))
      .map((id) => state.locations[id])
      .filter((l): l is Location => Boolean(l && l.ownerOrgId !== org.id))
      .sort((a, b) => a.id.localeCompare(b.id));
    const exileLoc = adjacentNonOrgLocs[0] ?? state.locations[officer.locationId];

    officer.orgId = null;
    officer.rank = Math.min(officer.rank, 2);
    officer.title = getRankTitle(state, officer.track, officer.rank);
    officer.officeResentment = 0;
    officer.affinityToPlayer = clamp(officer.affinityToPlayer - 65, -100, 100);
    if (exileLoc) {
      officer.locationId = exileLoc.id;
    }

    recordMemoryEdge(state, actor.id, officer.id, "betrayal", 75, "memory.rebel_command", {
      org: org.name,
      loc: exileLoc?.name ?? t("sim:career.fallbackLoc.territory"),
    });

    const msg = t("sim:career.canonRelieveDefected", {
      officer: officer.name,
      loc: exileLoc?.name ?? t("sim:career.fallbackLoc.territory"),
    });
    state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
    state.gazette.push({
      id: `gaz_relieve_defect_${state.totalDays}_${state.gazette.length + 1}`,
      year: state.year,
      month: state.month,
      day: state.day,
      locationId: exileLoc?.id,
      category: "politics",
      templateKey: "career.canonRelieveDefected",
      params: {
        officer: officer.name,
        loc: exileLoc?.name ?? t("sim:career.fallbackLoc.territory"),
      },
      text: msg,
    });
    return { ok: true, complied: false, score, message: msg };
  }

  // Defiant rebellion: officer raises hostile independent banner across governed non-HQ cities
  const rebelHq = governedNonHqLocs[0]!;
  const rebelOrgId = `org_rebel_${state.totalDays}_${Object.keys(state.organizations).length + 1}`;
  const rebelName = t("sim:career.canonRebelOrgName", {
    name: officer.name,
    loc: rebelHq.name,
  });
  const rebelTreasury = Math.min(1200, Math.floor(Math.max(0, org.treasury) * 0.2));
  const rebelGranary = Math.min(1800, Math.floor(Math.max(0, org.granary) * 0.2));
  org.treasury = Math.max(0, org.treasury - rebelTreasury);
  org.granary = Math.max(0, org.granary - rebelGranary);
  const rebelOrg: Organization = {
    id: rebelOrgId,
    name: rebelName,
    track: org.track,
    leaderId: officer.id,
    hqLocationId: rebelHq.id,
    color: "#B8312A",
    bannerSymbol:
      splitChineseName(officer.name, {
        explicitSurname: officer.surname,
        extraCompoundSurnames: state.compoundSurnames,
      }).surname || officer.name.slice(0, 1),
    description: rebelName,
    treasury: rebelTreasury,
    granary: rebelGranary,
    relations: { [org.id]: -85 },
    atWarWith: [org.id],
    allies: [],
    branches: governedNonHqLocs.map((l) => l.id),
    peerageTier: 1,
  };
  state.organizations[rebelOrgId] = rebelOrg;

  org.relations[rebelOrgId] = -85;
  org.allies = org.allies.filter((id) => id !== rebelOrgId);
  if (!org.atWarWith.includes(rebelOrgId)) {
    org.atWarWith.push(rebelOrgId);
  }

  const prevRank = officer.rank;
  clearOfficerFactionOffice(state, org, officer);
  applyPatronCoLiabilityOnBetrayal(state, officer.id, org.id, prevRank);

  for (const loc of governedNonHqLocs) {
    loc.ownerOrgId = rebelOrgId;
    loc.rulerCharId = officer.id;
  }
  officer.orgId = rebelOrgId;
  officer.rank = 4;
  officer.title = getRankTitle(state, officer.track, 4);
  officer.officeResentment = 0;
  officer.affinityToPlayer = clamp(officer.affinityToPlayer - 60, -100, 100);
  officer.locationId = rebelHq.id;

  recordMemoryEdge(state, actor.id, officer.id, "betrayal", 75, "memory.rebel_command", {
    org: org.name,
    loc: rebelHq.name,
  });

  const msg = t("sim:career.canonRelieveDefied", {
    officer: officer.name,
    org: rebelName,
    loc: rebelHq.name,
  });
  state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
  state.gazette.push({
    id: `gaz_relieve_rebel_${state.totalDays}_${state.gazette.length + 1}`,
    year: state.year,
    month: state.month,
    day: state.day,
    locationId: rebelHq.id,
    category: "war",
    templateKey: "career.canonRelieveDefied",
    params: {
      officer: officer.name,
      org: rebelName,
      loc: rebelHq.name,
    },
    text: msg,
  });
  return { ok: true, complied: false, score, rebelOrgId, message: msg };
}

export interface SubmitCouncilMemorialInput {
  kind: MemorialKind;
  stagingLocationId?: string;
  targetLocationId?: string;
  nomineeCharId?: string;
}

export interface SubmitCouncilMemorialResult {
  ok: boolean;
  approvedImmediately: boolean;
  challengerCharId?: string;
  memorial?: PendingCourtMemorialState;
  message: string;
}

function getMemorialKindTitle(kind: MemorialKind): string {
  switch (kind) {
    case "tiger_tally_campaign":
      return t("sim:career.memorialKind.tiger_tally_campaign");
    case "sponsor_entry":
      return t("sim:career.memorialKind.sponsor_entry");
    case "relief_transfer":
      return t("sim:career.memorialKind.relief_transfer");
    case "request_governorship":
      return t("sim:career.memorialKind.request_governorship");
  }
}

function getMemorialCounselCost(kind: MemorialKind): number {
  switch (kind) {
    case "tiger_tally_campaign":
      return 4;
    case "sponsor_entry":
    case "request_governorship":
      return 3;
    case "relief_transfer":
      return 2;
  }
}

function executeApprovedMemorial(
  state: WorldState,
  memorial: PendingCourtMemorialState
): void {
  const proposer = state.characters[memorial.proposerCharId];
  const org = state.organizations[memorial.orgId];
  if (!proposer || !proposer.alive || !org || proposer.orgId !== org.id) return;

  switch (memorial.kind) {
    case "tiger_tally_campaign": {
      const explicitStaging = memorial.stagingLocationId
        ? state.locations[memorial.stagingLocationId]
        : undefined;
      const staging =
        (explicitStaging && explicitStaging.ownerOrgId === org.id ? explicitStaging : undefined) ??
        Object.values(state.locations)
          .filter((l) => l.ownerOrgId === org.id && l.totalGarrison >= 600)
          .sort((a, b) => b.totalGarrison - a.totalGarrison || a.id.localeCompare(b.id))[0];
      const target = memorial.targetLocationId
        ? state.locations[memorial.targetLocationId]
        : undefined;
      const targetValid = Boolean(
        target &&
          target.ownerOrgId !== org.id &&
          !(target.ownerOrgId && org.allies.includes(target.ownerOrgId))
      );
      if (
        staging &&
        staging.ownerOrgId === org.id &&
        target &&
        targetValid &&
        staging.totalGarrison >= 600
      ) {
        const pathRes = pathfind(state, staging.id, target.id, "regular", state.season, org.id);
        if (pathRes && pathRes.path.length >= 2) {
          const cap = getCharacterCommandCap(state, proposer.id);
          const maxExpedition = Math.min(cap, Math.floor(staging.totalGarrison * 0.52));
          const scaleRatio = Math.min(0.52, maxExpedition / Math.max(1, staging.totalGarrison));
          const stacks: TroopStack[] = [];
          let totalSent = 0;
          for (const key of Object.keys(staging.garrisonTroops) as TroopType[]) {
            const avail = staging.garrisonTroops[key] ?? 0;
            const take = Math.floor(avail * scaleRatio);
            if (take > 0) {
              staging.garrisonTroops[key] = avail - take;
              stacks.push({ type: key, count: take, morale: 90 });
              totalSent += take;
            }
          }
          staging.totalGarrison = Math.max(0, staging.totalGarrison - totalSent);
          if (target.ownerOrgId && !org.atWarWith.includes(target.ownerOrgId)) {
            org.atWarWith.push(target.ownerOrgId);
            const enemyOrg = state.organizations[target.ownerOrgId];
            if (enemyOrg && !enemyOrg.atWarWith.includes(org.id)) {
              enemyOrg.atWarWith.push(org.id);
            }
          }
          if (totalSent > 0 && stacks.length > 0) {
            const sqId = `sq_mem_army_${state.totalDays}_${Object.keys(state.squads).length + 1}`;
            state.squads[sqId] = {
              id: sqId,
              name: t("sim:agentAi.armySquadName", { org: org.name }),
              ownerCharId: proposer.id,
              orgId: org.id,
              kind: "army",
              mode: "regular",
              path: pathRes.path.slice(),
              edgeIndex: 0,
              edgeProgress: 0,
              pos: { x: staging.x, y: staging.y },
              destinationId: target.id,
              troops: stacks,
              intent: "raid",
            };
          }
          return;
        }
      }
      // Target or staging became invalid/unreachable: refund counsel/merit cost (0 silver minted)
      if (memorial.counselCost > 0) {
        proposer.counselPoints = clamp(
          (proposer.counselPoints ?? 0) + memorial.counselCost,
          0,
          999
        );
      }
      if ((memorial.meritCost ?? 0) > 0) {
        addCharacterMerit(state, proposer.id, memorial.meritCost ?? 0);
      }
      return;
    }

    case "sponsor_entry": {
      const nominee = memorial.nomineeCharId
        ? state.characters[memorial.nomineeCharId]
        : undefined;
      if (!nominee || !nominee.alive || nominee.id === proposer.id) return;
      if (!nominee.orgId) {
        clearCharacterFactionOffice(state, nominee);
        nominee.orgId = org.id;
        nominee.track = org.track;
        nominee.rank = 1;
        nominee.title = getRankTitle(state, org.track, 1);
      } else if (nominee.orgId === org.id && nominee.rank < 3) {
        nominee.rank = clamp(nominee.rank + 1, 1, 3);
        nominee.title = getRankTitle(state, nominee.track, nominee.rank);
      }
      nominee.patronCharId = proposer.id;
      recordMemoryEdge(
        state,
        nominee.id,
        proposer.id,
        "patron_protege",
        72,
        "memory.patron_protege",
        { patron: proposer.name, org: org.name }
      );
      return;
    }

    case "relief_transfer": {
      const target =
        (memorial.targetLocationId ? state.locations[memorial.targetLocationId] : undefined) ??
        state.locations[org.hqLocationId];
      if (!target || target.ownerOrgId !== org.id) return;
      const silverGrant = Math.min(300, Math.max(0, org.treasury));
      const grainGrant = Math.min(500, Math.max(0, org.granary));
      if (silverGrant < 50 && grainGrant < 100) {
        if (memorial.counselCost > 0) {
          proposer.counselPoints = clamp(
            (proposer.counselPoints ?? 0) + memorial.counselCost,
            0,
            999
          );
        }
        if ((memorial.meritCost ?? 0) > 0) {
          addCharacterMerit(state, proposer.id, memorial.meritCost ?? 0);
        }
        return;
      }
      org.treasury = Math.max(0, org.treasury - silverGrant);
      org.granary = Math.max(0, org.granary - grainGrant);
      target.treasury = clamp(target.treasury + silverGrant, 0, 10_000_000);
      target.granary = clamp(target.granary + grainGrant, 0, 5_000_000);
      target.order = clamp(target.order + 8, 0, 100);
      target.prosperity = clamp(target.prosperity + 4, 0, 100);
      addCharacterMerit(state, proposer.id, 30);
      return;
    }

    case "request_governorship": {
      const target = memorial.targetLocationId
        ? state.locations[memorial.targetLocationId]
        : undefined;
      if (!target || target.ownerOrgId !== org.id || target.id === org.hqLocationId) return;
      target.rulerCharId = proposer.id;
      proposer.locationId = target.id;
      proposer.officeResentment = 0;
      return;
    }
  }
}

export function submitCouncilMemorial(
  state: WorldState,
  input: SubmitCouncilMemorialInput,
  actorCharId: string = state.playerCharId
): SubmitCouncilMemorialResult {
  const actor = state.characters[actorCharId];
  const org = actor?.orgId ? state.organizations[actor.orgId] : undefined;
  if (!actor || !actor.alive || !org) {
    return {
      ok: false,
      approvedImmediately: false,
      message: t("sim:career.commandInvalidTarget"),
    };
  }
  if (isCharacterImprisoned(state, actor.id)) {
    return {
      ok: false,
      approvedImmediately: false,
      message: t("sim:time.imprisonActionLocked"),
    };
  }
  if (actor.rank < 1 && !isCharacterOrgSovereign(state, actor.id)) {
    return {
      ok: false,
      approvedImmediately: false,
      message: t("sim:career.councilRankTooLow"),
    };
  }
  if (state.pendingCourtMemorial) {
    const isOrphaned =
      state.pendingDebate?.stakeKind !== "court_debate" ||
      state.totalDays - state.pendingCourtMemorial.submittedDay > 3;
    if (isOrphaned) {
      state.pendingCourtMemorial = null;
    } else {
      return {
        ok: false,
        approvedImmediately: false,
        message: t("sim:career.memorialAlreadyPending"),
      };
    }
  }

  const cdKey = `memorial_cd_${actor.id}`;
  const lastDay = getActionDay(state, cdKey);
  if (typeof lastDay === "number" && state.totalDays - lastDay < 15) {
    return {
      ok: false,
      approvedImmediately: false,
      message: t("sim:career.memorialCooldown", {
        days: Math.max(1, 15 - (state.totalDays - lastDay)),
      }),
    };
  }

  const counselCost = getMemorialCounselCost(input.kind);
  const meritFallbackCost = 80;
  const hasCounsel = (actor.counselPoints ?? 0) >= counselCost;
  const hasMerit = getCharacterMerit(state, actor.id) >= meritFallbackCost;
  if (!hasCounsel && !hasMerit) {
    return {
      ok: false,
      approvedImmediately: false,
      message: t("sim:career.memorialNeedCounselOrMerit", {
        counsel: counselCost,
        merit: meritFallbackCost,
      }),
    };
  }

  let resolvedStagingId = input.stagingLocationId;
  let resolvedTargetLocId = input.targetLocationId;
  let resolvedNomineeId = input.nomineeCharId;
  let resolvedTargetOrgId: string | undefined;

  if (input.kind === "tiger_tally_campaign") {
    const targetLoc = resolvedTargetLocId ? state.locations[resolvedTargetLocId] : undefined;
    if (
      !targetLoc ||
      targetLoc.ownerOrgId === org.id ||
      (targetLoc.ownerOrgId && org.allies.includes(targetLoc.ownerOrgId))
    ) {
      return {
        ok: false,
        approvedImmediately: false,
        message: t("sim:career.memorialInvalidTarget"),
      };
    }
    const stagingLoc =
      (resolvedStagingId ? state.locations[resolvedStagingId] : undefined) ??
      Object.values(state.locations)
        .filter((l) => l.ownerOrgId === org.id && l.totalGarrison >= 600)
        .sort((a, b) => b.totalGarrison - a.totalGarrison || a.id.localeCompare(b.id))[0];
    if (!stagingLoc || stagingLoc.ownerOrgId !== org.id) {
      return {
        ok: false,
        approvedImmediately: false,
        message: t("sim:career.memorialInvalidTarget"),
      };
    }
    resolvedStagingId = stagingLoc.id;
    resolvedTargetOrgId = targetLoc.ownerOrgId ?? undefined;
  } else if (input.kind === "sponsor_entry") {
    const nominee = resolvedNomineeId ? state.characters[resolvedNomineeId] : undefined;
    if (
      !nominee ||
      !nominee.alive ||
      nominee.id === actor.id ||
      (nominee.orgId && nominee.orgId !== org.id) ||
      (nominee.orgId === org.id && nominee.rank >= 3)
    ) {
      return {
        ok: false,
        approvedImmediately: false,
        message: t("sim:career.memorialInvalidTarget"),
      };
    }
  } else if (input.kind === "relief_transfer") {
    const targetLoc =
      (resolvedTargetLocId ? state.locations[resolvedTargetLocId] : undefined) ??
      (state.locations[actor.locationId]?.ownerOrgId === org.id
        ? state.locations[actor.locationId]
        : state.locations[org.hqLocationId]);
    if (!targetLoc || targetLoc.ownerOrgId !== org.id) {
      return {
        ok: false,
        approvedImmediately: false,
        message: t("sim:career.memorialInvalidTarget"),
      };
    }
    if (org.treasury < 50 && org.granary < 100) {
      return {
        ok: false,
        approvedImmediately: false,
        message: t("sim:career.commandInsufficientSilver", { cost: 50 }),
      };
    }
    resolvedTargetLocId = targetLoc.id;
  } else if (input.kind === "request_governorship") {
    const targetLoc = resolvedTargetLocId ? state.locations[resolvedTargetLocId] : undefined;
    if (
      !targetLoc ||
      targetLoc.ownerOrgId !== org.id ||
      targetLoc.id === org.hqLocationId ||
      targetLoc.rulerCharId === actor.id
    ) {
      return {
        ok: false,
        approvedImmediately: false,
        message: t("sim:career.memorialInvalidTarget"),
      };
    }
  }

  let paidMeritCost = 0;
  if (hasCounsel) {
    actor.counselPoints = Math.max(0, (actor.counselPoints ?? 0) - counselCost);
  } else {
    addCharacterMerit(state, actor.id, -meritFallbackCost);
    paidMeritCost = meritFallbackCost;
  }
  setActionDay(state, cdKey, state.totalDays);

  const title = getMemorialKindTitle(input.kind);
  const memorial: PendingCourtMemorialState = {
    id: `mem_${state.totalDays}_${actor.id}_${input.kind}`,
    orgId: org.id,
    proposerCharId: actor.id,
    challengerCharId: "",
    kind: input.kind,
    title,
    ...(resolvedStagingId ? { stagingLocationId: resolvedStagingId } : {}),
    ...(resolvedTargetLocId ? { targetLocationId: resolvedTargetLocId } : {}),
    ...(resolvedNomineeId ? { nomineeCharId: resolvedNomineeId } : {}),
    ...(resolvedTargetOrgId ? { targetOrgId: resolvedTargetOrgId } : {}),
    counselCost: hasCounsel ? counselCost : 0,
    ...(paidMeritCost > 0 ? { meritCost: paidMeritCost } : {}),
    submittedDay: state.totalDays,
  };

  // Evaluate whether a same-org censor or rival objects to the memorial
  const actorIsSovereign = isCharacterOrgSovereign(state, actor.id);
  if (!actorIsSovereign) {
    const leader = org.leaderId ? state.characters[org.leaderId] : undefined;
    const sovereignTrustScore =
      (leader && leader.alive && leader.id !== actor.id ? leader.affinityToPlayer : 50) +
      actor.rank * 12 +
      actor.stats.politics * 0.4 +
      actor.stats.charm * 0.25;

    const objectors = Object.values(state.characters)
      .filter((c) => {
        if (!c.alive || c.orgId !== org.id || c.id === actor.id || c.id === org.leaderId) {
          return false;
        }
        return (
          getFactionOfficeModifiers(resolveEffectiveFactionOfficeId(state, c))
            .priorityCourtObjector || c.rank >= 2
        );
      })
      .map((c) => {
        const priorityBonus = getFactionOfficeModifiers(
          resolveEffectiveFactionOfficeId(state, c)
        ).priorityCourtObjector
          ? 28
          : 0;
        const rivalryBonus = c.affinityToPlayer < 15 ? (15 - c.affinityToPlayer) * 0.8 : 0;
        const score =
          c.rank * 14 +
          c.stats.intellect * 0.45 +
          c.stats.politics * 0.45 +
          priorityBonus +
          rivalryBonus;
        return { char: c, score };
      })
      .sort((a, b) => b.score - a.score || a.char.id.localeCompare(b.char.id));

    const challenger = objectors[0];
    if (challenger && challenger.score >= sovereignTrustScore) {
      memorial.challengerCharId = challenger.char.id;
      state.pendingCourtMemorial = memorial;
      const msg = t("sim:career.memorialChallenged", {
        challenger: challenger.char.name,
        title,
      });
      state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
      return {
        ok: true,
        approvedImmediately: false,
        challengerCharId: challenger.char.id,
        memorial,
        message: msg,
      };
    }
  }

  executeApprovedMemorial(state, memorial);
  const msg = t("sim:career.memorialApprovedImmediate", {
    actor: actor.name,
    title,
  });
  state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
  return {
    ok: true,
    approvedImmediately: true,
    memorial,
    message: msg,
  };
}

export function settlePendingCourtMemorial(
  state: WorldState,
  debateWon: boolean
): { applied: boolean; won: boolean; message: string } {
  const memorial = state.pendingCourtMemorial;
  if (!memorial) {
    return {
      applied: false,
      won: debateWon,
      message: t("sim:career.memorialNonePending"),
    };
  }
  state.pendingCourtMemorial = null;
  const proposer = state.characters[memorial.proposerCharId];

  if (debateWon) {
    executeApprovedMemorial(state, memorial);
    if (proposer?.alive) {
      addCharacterMerit(state, proposer.id, 30);
    }
    const msg = t("sim:career.memorialDebateWon", {
      actor: proposer?.name ?? memorial.proposerCharId,
      title: memorial.title,
    });
    state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
    return { applied: true, won: true, message: msg };
  }

  if (proposer?.alive) {
    addCharacterMerit(state, proposer.id, -15);
  }
  const msg = t("sim:career.memorialDebateLost", {
    actor: proposer?.name ?? memorial.proposerCharId,
    title: memorial.title,
  });
  state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
  return { applied: false, won: false, message: msg };
}

export function sponsorSubordinatePromotion(
  state: WorldState,
  targetCharId: string,
  actorCharId: string = state.playerCharId
): { ok: boolean; newRank: number; message: string } {
  const actor = state.characters[actorCharId];
  const target = state.characters[targetCharId];
  const org = actor?.orgId ? state.organizations[actor.orgId] : undefined;
  if (!actor || !actor.alive || !target || !target.alive || !org || actor.id === target.id) {
    return { ok: false, newRank: target?.rank ?? 0, message: t("sim:career.commandInvalidTarget") };
  }
  if (isCharacterImprisoned(state, actor.id)) {
    return { ok: false, newRank: target.rank, message: t("sim:time.imprisonActionLocked") };
  }
  const actorIsSovereign = isCharacterOrgSovereign(state, actor.id);
  if (actor.rank < 3 && !actorIsSovereign) {
    return { ok: false, newRank: target.rank, message: t("sim:career.sponsorNeedRank") };
  }
  const counselCost = 3;
  if ((actor.counselPoints ?? 0) < counselCost) {
    return {
      ok: false,
      newRank: target.rank,
      message: t("sim:career.sponsorNeedCounsel", { cost: counselCost }),
    };
  }

  if (!target.orgId) {
    if (target.locationId !== actor.locationId) {
      return { ok: false, newRank: target.rank, message: t("sim:career.sponsorNeedSameCity") };
    }
    actor.counselPoints = Math.max(0, (actor.counselPoints ?? 0) - counselCost);
    clearCharacterFactionOffice(state, target);
    target.orgId = org.id;
    target.track = org.track;
    target.rank = 1;
    target.title = getRankTitle(state, org.track, 1);
    target.patronCharId = actor.id;
    target.officeResentment = 0;
    if (actor.id === state.playerCharId) {
      target.affinityToPlayer = clamp(target.affinityToPlayer + 18, -100, 100);
    }
    recordMemoryEdge(
      state,
      target.id,
      actor.id,
      "patron_protege",
      72,
      "memory.patron_protege",
      { patron: actor.name, org: org.name }
    );
    const msg = t("sim:career.sponsorInducted", {
      actor: actor.name,
      target: target.name,
      org: org.name,
    });
    state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
    return { ok: true, newRank: target.rank, message: msg };
  }

  if (target.orgId !== org.id) {
    return { ok: false, newRank: target.rank, message: t("sim:career.commandWrongOrg") };
  }
  const maxAllowedTargetRank = actorIsSovereign ? 2 : actor.rank - 2;
  if (target.rank > maxAllowedTargetRank || target.rank >= 3) {
    return { ok: false, newRank: target.rank, message: t("sim:career.sponsorTargetTooHigh") };
  }

  actor.counselPoints = Math.max(0, (actor.counselPoints ?? 0) - counselCost);
  target.rank = clamp(target.rank + 1, 1, 3);
  target.title = getRankTitle(state, target.track, target.rank);
  target.patronCharId = actor.id;
  target.officeResentment = 0;
  if (actor.id === state.playerCharId) {
    target.affinityToPlayer = clamp(target.affinityToPlayer + 18, -100, 100);
  }
  recordMemoryEdge(
    state,
    target.id,
    actor.id,
    "patron_protege",
    72,
    "memory.patron_protege",
    { patron: actor.name, org: org.name }
  );
  const msg = t("sim:career.sponsorPromoted", {
    actor: actor.name,
    target: target.name,
    rank: target.rank,
  });
  state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
  return { ok: true, newRank: target.rank, message: msg };
}

export function applyPatronCoLiabilityOnBetrayal(
  state: WorldState,
  traitorCharId: string,
  prevOrgId: string,
  traitorPrevRank?: number
): { penalized: boolean; patronCharId?: string; rankDemoted: boolean; message?: string } {
  const traitor = state.characters[traitorCharId];
  if (!traitor || !traitor.patronCharId) {
    return { penalized: false, rankDemoted: false };
  }
  const patron = state.characters[traitor.patronCharId];
  traitor.patronCharId = null;

  if (
    !patron ||
    !patron.alive ||
    patron.id === traitor.id ||
    patron.orgId !== prevOrgId ||
    isCharacterOrgSovereign(state, patron.id)
  ) {
    return { penalized: false, rankDemoted: false };
  }

  const prevOrg = state.organizations[prevOrgId];
  addCharacterMerit(state, patron.id, -150);
  const fine = Math.min(Math.max(0, patron.wealth), 120);
  patron.wealth = Math.max(0, patron.wealth - fine);
  if (prevOrg && fine > 0) {
    prevOrg.treasury = clamp(prevOrg.treasury + fine, 0, 10_000_000);
  }
  patron.counselPoints = Math.max(0, (patron.counselPoints ?? 0) - 3);
  patron.fame = Math.max(0, patron.fame - 25);
  if (patron.honoraryAccolade) {
    patron.honoraryAccolade = null;
  }
  const effectiveTraitorRank = traitorPrevRank ?? traitor.rank;
  let rankDemoted = false;
  if (effectiveTraitorRank >= 2 && patron.rank > 0) {
    patron.rank = clamp(patron.rank - 1, 0, 4);
    patron.title = getRankTitle(state, patron.track, patron.rank);
    rankDemoted = true;
  }

  const msg = rankDemoted
    ? t("sim:career.patronCoLiabilityDemoted", {
        patron: patron.name,
        traitor: traitor.name,
        rank: patron.rank,
      })
    : t("sim:career.patronCoLiabilityFined", {
        patron: patron.name,
        traitor: traitor.name,
      });
  state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
  return { penalized: true, patronCharId: patron.id, rankDemoted, message: msg };
}

export function supplyBorderGrainForSaltVoucher(
  state: WorldState,
  frontierLocId: string,
  grainAmount = 400,
  actorCharId: string = state.playerCharId
): {
  ok: boolean;
  vouchersGained: number;
  grainSupplied: number;
  costPaid: number;
  message: string;
} {
  const actor = state.characters[actorCharId];
  const loc = state.locations[frontierLocId];
  if (!actor || !actor.alive || !loc) {
    return {
      ok: false,
      vouchersGained: 0,
      grainSupplied: 0,
      costPaid: 0,
      message: t("sim:career.commandInvalidTarget"),
    };
  }
  if (isCharacterImprisoned(state, actor.id)) {
    return {
      ok: false,
      vouchersGained: 0,
      grainSupplied: 0,
      costPaid: 0,
      message: t("sim:time.imprisonActionLocked"),
    };
  }
  if (actor.rank < 1 && !isCharacterOrgSovereign(state, actor.id)) {
    return {
      ok: false,
      vouchersGained: 0,
      grainSupplied: 0,
      costPaid: 0,
      message: t("sim:career.commandNeedRank", { rank: 1 }),
    };
  }
  if (actor.track !== "merchant" && !hasTradePermit(state, actor.id)) {
    return {
      ok: false,
      vouchersGained: 0,
      grainSupplied: 0,
      costPaid: 0,
      message: t("sim:career.borderGrainNeedMerchant"),
    };
  }
  const ownerOrg = loc.ownerOrgId ? state.organizations[loc.ownerOrgId] : undefined;
  const kind = resolveLocationSettlementKind(loc);
  const isFrontierCourtLoc =
    ownerOrg?.track === "court" &&
    (kind === "pass" ||
      kind === "state" ||
      kind === "river_fort" ||
      loc.type === "pass" ||
      loc.type === "ferry" ||
      loc.tags.includes("frontier") ||
      loc.tags.includes("border") ||
      loc.tags.includes("fortress"));
  if (!isFrontierCourtLoc) {
    return {
      ok: false,
      vouchersGained: 0,
      grainSupplied: 0,
      costPaid: 0,
      message: t("sim:career.borderGrainInvalidFrontier"),
    };
  }
  if (grainAmount < 400) {
    return {
      ok: false,
      vouchersGained: 0,
      grainSupplied: 0,
      costPaid: 0,
      message: t("sim:career.borderGrainMinAmount", { min: 400 }),
    };
  }

  const vouchersGained = Math.floor(grainAmount / 400);
  const grainSupplied = vouchersGained * 400;
  const actorOrg = actor.orgId ? state.organizations[actor.orgId] : undefined;
  const isSovereign = isCharacterOrgSovereign(state, actor.id);

  let costPaid = 0;
  if (isSovereign && actorOrg && actorOrg.granary - grainSupplied >= 800) {
    actorOrg.granary = Math.max(0, actorOrg.granary - grainSupplied);
  } else {
    const silverCost = Math.round(grainSupplied * 0.55);
    if (!deductOrgOrActorSilver(state, actorOrg, actor, silverCost, false)) {
      return {
        ok: false,
        vouchersGained: 0,
        grainSupplied: 0,
        costPaid: 0,
        message: t("sim:career.commandInsufficientSilver", { cost: silverCost }),
      };
    }
    costPaid = silverCost;
  }

  loc.granary = clamp(loc.granary + grainSupplied, 0, 5_000_000);
  actor.saltVoucherCount = (actor.saltVoucherCount ?? 0) + vouchersGained;
  if (actorOrg && ownerOrg && actorOrg.id !== ownerOrg.id) {
    const nextRel = clamp((actorOrg.relations[ownerOrg.id] ?? 0) + 4 * vouchersGained, -100, 100);
    actorOrg.relations[ownerOrg.id] = nextRel;
    ownerOrg.relations[actorOrg.id] = nextRel;
  }
  if (actor.orgId) {
    addSideCharacterMerit(state, actor.id, "trade", 20 * vouchersGained);
  }

  const msg = t("sim:career.borderGrainSupplied", {
    loc: loc.name,
    grain: grainSupplied,
    vouchers: vouchersGained,
  });
  state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
  return {
    ok: true,
    vouchersGained,
    grainSupplied,
    costPaid,
    message: msg,
  };
}

export function claimImperialMerchantCharter(
  state: WorldState,
  courtOrgId: string,
  tributeSilver = 1500,
  actorCharId: string = state.playerCharId
): { ok: boolean; costPaid: number; message: string } {
  const actor = state.characters[actorCharId];
  const courtOrg = state.organizations[courtOrgId];
  if (!actor || !actor.alive || !courtOrg) {
    return { ok: false, costPaid: 0, message: t("sim:career.commandInvalidTarget") };
  }
  if (isCharacterImprisoned(state, actor.id)) {
    return { ok: false, costPaid: 0, message: t("sim:time.imprisonActionLocked") };
  }
  const actorOrg = actor.orgId ? state.organizations[actor.orgId] : undefined;
  if (
    actor.track !== "merchant" ||
    (actor.rank < 3 && !isCharacterOrgSovereign(state, actor.id))
  ) {
    return { ok: false, costPaid: 0, message: t("sim:career.imperialCharterNeedRank") };
  }
  if (
    courtOrg.track !== "court" ||
    (actorOrg && courtOrg.atWarWith.includes(actorOrg.id))
  ) {
    return { ok: false, costPaid: 0, message: t("sim:career.imperialCharterInvalidCourt") };
  }
  if ((actor.saltVoucherCount ?? 0) < 3) {
    return {
      ok: false,
      costPaid: 0,
      message: t("sim:career.imperialCharterNeedVouchers", { required: 3 }),
    };
  }
  const tribute = Math.round(tributeSilver);
  if (tribute < 1500) {
    return {
      ok: false,
      costPaid: 0,
      message: t("sim:career.imperialCharterNeedTribute", { required: 1500 }),
    };
  }
  if (!deductOrgOrActorSilver(state, actorOrg, actor, tribute, false)) {
    return {
      ok: false,
      costPaid: 0,
      message: t("sim:career.commandInsufficientSilver", { cost: tribute }),
    };
  }

  actor.saltVoucherCount = Math.max(0, (actor.saltVoucherCount ?? 0) - 3);
  courtOrg.treasury = clamp(courtOrg.treasury + tribute, 0, 10_000_000);
  actor.honoraryAccolade = "imperial_merchant_charter";
  actor.grantedPurpleGold = true;
  courtOrg.imperialMerchantCharId = actor.id;
  actor.fame = clamp(actor.fame + 50, 0, 100_000);
  if (actor.orgId) {
    addCharacterMerit(state, actor.id, 60);
  }

  const msg = t("sim:career.imperialCharterClaimed", {
    actor: actor.name,
    court: courtOrg.name,
    cost: tribute,
  });
  state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
  state.gazette.push({
    id: `gaz_charter_${state.totalDays}_${state.gazette.length + 1}`,
    year: state.year,
    month: state.month,
    day: state.day,
    locationId: courtOrg.hqLocationId,
    category: "economy",
    templateKey: "career.imperialCharterClaimed",
    params: { actor: actor.name, court: courtOrg.name, cost: tribute },
    text: msg,
  });
  return { ok: true, costPaid: tribute, message: msg };
}

export function grantDharmaJadeSlip(
  state: WorldState,
  discipleCharId: string,
  actorCharId: string = state.playerCharId
): { ok: boolean; message: string } {
  const actor = state.characters[actorCharId];
  const disciple = state.characters[discipleCharId];
  const org = actor?.orgId ? state.organizations[actor.orgId] : undefined;
  if (!actor || !actor.alive || !disciple || !disciple.alive || !org || disciple.id === actor.id) {
    return { ok: false, message: t("sim:career.commandInvalidTarget") };
  }
  if (isCharacterImprisoned(state, actor.id)) {
    return { ok: false, message: t("sim:time.imprisonActionLocked") };
  }
  if (org.track !== "sect" || (actor.rank < 3 && !isCharacterOrgSovereign(state, actor.id))) {
    return { ok: false, message: t("sim:career.dharmaSlipNeedSect") };
  }
  if (disciple.honoraryAccolade === "guardian_grandmaster") {
    return { ok: false, message: t("sim:career.canonInvalidAccolade") };
  }
  const isEligibleRecipient =
    disciple.orgId === org.id ||
    disciple.masterId === actor.id ||
    Boolean(actor.discipleIds?.includes(disciple.id));
  if (!isEligibleRecipient) {
    return { ok: false, message: t("sim:career.commandWrongOrg") };
  }

  disciple.honoraryAccolade = "dharma_jade_slip";
  disciple.officeResentment = 0;
  if (disciple.id !== actor.id) {
    disciple.affinityToPlayer = clamp(disciple.affinityToPlayer + 16, -100, 100);
    recordMemoryEdge(state, disciple.id, actor.id, "mentored", 45, "memory.dharma_jade_slip", {
      master: actor.name,
    });
  }

  const msg = t("sim:career.dharmaSlipGranted", {
    actor: actor.name,
    disciple: disciple.name,
  });
  state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
  return { ok: true, message: msg };
}

export function holdNineProvincesSwordSummit(
  state: WorldState,
  actorCharId: string = state.playerCharId
): {
  ok: boolean;
  won: boolean;
  challengerCharId?: string;
  fameGained: number;
  silverGained: number;
  message: string;
} {
  const actor = state.characters[actorCharId];
  if (!actor || !actor.alive) {
    return {
      ok: false,
      won: false,
      fameGained: 0,
      silverGained: 0,
      message: t("sim:career.commandInvalidTarget"),
    };
  }
  if (isCharacterImprisoned(state, actor.id)) {
    return {
      ok: false,
      won: false,
      fameGained: 0,
      silverGained: 0,
      message: t("sim:time.imprisonActionLocked"),
    };
  }
  const actorOrg = actor.orgId ? state.organizations[actor.orgId] : undefined;
  if (
    (actor.track !== "sect" && actor.arts.combat < 4) ||
    (actor.rank < 3 && !isCharacterOrgSovereign(state, actor.id))
  ) {
    return {
      ok: false,
      won: false,
      fameGained: 0,
      silverGained: 0,
      message: t("sim:career.swordSummitNeedSect"),
    };
  }
  const cdKey = `sword_summit_cd_${actor.id}`;
  const lastDay = getActionDay(state, cdKey);
  if (typeof lastDay === "number" && state.totalDays - lastDay < 90) {
    return {
      ok: false,
      won: false,
      fameGained: 0,
      silverGained: 0,
      message: t("sim:career.swordSummitCooldown", {
        days: Math.max(1, 90 - (state.totalDays - lastDay)),
      }),
    };
  }
  if (actor.health < 25) {
    return {
      ok: false,
      won: false,
      fameGained: 0,
      silverGained: 0,
      message: t("sim:time.trainLowStamina", {
        health: actor.health,
        maxHealth: actor.maxHealth,
        minHealth: 25,
      }),
    };
  }

  const rivalSectChampions = Object.values(state.characters)
    .filter(
      (c) =>
        c.alive &&
        c.id !== actor.id &&
        c.track === "sect" &&
        c.orgId !== actor.orgId
    )
    .sort((a, b) => b.stats.martial - a.stats.martial || b.fame - a.fame || a.id.localeCompare(b.id));
  const challenger =
    rivalSectChampions[0] ??
    Object.values(state.characters)
      .filter((c) => c.alive && c.id !== actor.id)
      .sort((a, b) => b.stats.martial - a.stats.martial || a.id.localeCompare(b.id))[0];

  const actorEff = getEffectiveStats(state, actor);
  const actorScore =
    actorEff.martial * 1.1 +
    actor.arts.combat * 12 +
    actor.innerArts.length * 6 +
    actor.martialCards.length * 2;
  const challengerEff = challenger ? getEffectiveStats(state, challenger) : undefined;
  const rivalScore =
    challenger && challengerEff
      ? challengerEff.martial * 1.0 +
        challenger.arts.combat * 10 +
        challenger.innerArts.length * 5
      : 95;

  actor.health = clamp(actor.health - 15, 1, actor.maxHealth);
  setActionDay(state, cdKey, state.totalDays);

  if (actorScore >= rivalScore) {
    const fameGained = 45;
    const silverGained = 300;
    actor.honoraryAccolade = "guardian_grandmaster";
    actor.grantedPurpleGold = true;
    actor.fame = clamp(actor.fame + fameGained, 0, 100_000);
    actor.wealth = clamp(actor.wealth + silverGained, 0, 10_000_000);
    if (actorOrg) {
      if (actorOrg.track === "sect") {
        actorOrg.guardianGrandmasterCharId = actor.id;
      }
      addCharacterMerit(state, actor.id, 50);
    }
    state.statsCounters.sectEvents += 1;
    const msg = t("sim:career.swordSummitWon", {
      actor: actor.name,
      fame: fameGained,
      silver: silverGained,
    });
    state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
    state.gazette.push({
      id: `gaz_summit_${state.totalDays}_${state.gazette.length + 1}`,
      year: state.year,
      month: state.month,
      day: state.day,
      locationId: actor.locationId,
      category: "jianghu",
      templateKey: "career.swordSummitWon",
      params: { actor: actor.name, fame: fameGained, silver: silverGained },
      text: msg,
    });
    return {
      ok: true,
      won: true,
      challengerCharId: challenger?.id,
      fameGained,
      silverGained,
      message: msg,
    };
  }

  const fameGained = 12;
  actor.fame = clamp(actor.fame + fameGained, 0, 100_000);
  awardCharacterArtXp(state, actor, "combat", 45);
  const msg = t("sim:career.swordSummitLost", {
    actor: actor.name,
    challenger: challenger?.name ?? t("sim:narrative.defaultActor"),
  });
  state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
  return {
    ok: true,
    won: false,
    challengerCharId: challenger?.id,
    fameGained,
    silverGained: 0,
    message: msg,
  };
}

export function acceptBlackIronBountyContract(
  state: WorldState,
  targetOrgId: string,
  targetLocId: string,
  patronOrgId?: string | null,
  actorCharId: string = state.playerCharId
): { ok: boolean; contract?: BlackIronBountyContract; message: string } {
  const actor = state.characters[actorCharId];
  const targetOrg = state.organizations[targetOrgId];
  const targetLoc = state.locations[targetLocId];
  if (!actor || !actor.alive || !targetOrg || !targetLoc) {
    return { ok: false, message: t("sim:career.commandInvalidTarget") };
  }
  if (isCharacterImprisoned(state, actor.id)) {
    return { ok: false, message: t("sim:time.imprisonActionLocked") };
  }
  if (actor.rank < 1 && !isCharacterOrgSovereign(state, actor.id)) {
    return { ok: false, message: t("sim:career.commandNeedRank", { rank: 1 }) };
  }
  if (
    actor.track !== "outlaw" &&
    actor.arts.stealth < 3 &&
    !hasRankAuthority(state, actor, "bounty_contract")
  ) {
    return { ok: false, message: t("sim:career.bountyNeedOutlaw") };
  }
  if (targetLoc.ownerOrgId !== targetOrg.id || targetOrg.id === actor.orgId) {
    return { ok: false, message: t("sim:career.commandInvalidTarget") };
  }
  if (patronOrgId && (patronOrgId === actor.orgId || patronOrgId === targetOrg.id)) {
    return { ok: false, message: t("sim:career.commandInvalidTarget") };
  }

  const cdKey = `black_iron_cd_${targetLoc.id}`;
  const cdUntil = Number(state.vars[cdKey] ?? 0);
  if (Number.isFinite(cdUntil) && state.totalDays < cdUntil) {
    return {
      ok: false,
      message: t("sim:career.blackIronCooldown", {
        days: Math.max(1, cdUntil - state.totalDays),
      }),
    };
  }

  state.blackIronBounties = state.blackIronBounties ?? [];
  const activeContracts = state.blackIronBounties.filter(
    (b) =>
      !b.completed &&
      b.expiresDay >= state.totalDays &&
      b.contractorCharId === actor.id
  );
  const duplicate = activeContracts.find((b) => b.targetLocationId === targetLoc.id);
  if (duplicate) {
    return { ok: false, message: t("sim:career.blackIronDuplicate") };
  }
  const MAX_ACTIVE_BLACK_IRON_BOUNTIES = 3;
  if (activeContracts.length >= MAX_ACTIVE_BLACK_IRON_BOUNTIES) {
    return {
      ok: false,
      message: t("sim:career.blackIronCapReached", { max: MAX_ACTIVE_BLACK_IRON_BOUNTIES }),
    };
  }

  let patronOrg: Organization | undefined;
  if (patronOrgId) {
    patronOrg = state.organizations[patronOrgId];
    if (!patronOrg) {
      return { ok: false, message: t("sim:career.commandInvalidTarget") };
    }
  } else {
    patronOrg = Object.values(state.organizations)
      .filter(
        (o) =>
          o.id !== actor.orgId &&
          o.id !== targetOrg.id &&
          o.treasury >= 400 &&
          !o.allies.includes(targetOrg.id) &&
          !targetOrg.allies.includes(o.id) &&
          (o.atWarWith.includes(targetOrg.id) ||
            targetOrg.atWarWith.includes(o.id) ||
            (o.relations[targetOrg.id] ?? 0) < 0)
      )
      .sort((a, b) => {
        const aWar =
          a.atWarWith.includes(targetOrg.id) || targetOrg.atWarWith.includes(a.id) ? 1 : 0;
        const bWar =
          b.atWarWith.includes(targetOrg.id) || targetOrg.atWarWith.includes(b.id) ? 1 : 0;
        if (bWar !== aWar) return bWar - aWar;
        const aRel = a.relations[targetOrg.id] ?? 0;
        const bRel = b.relations[targetOrg.id] ?? 0;
        if (aRel !== bRel) return aRel - bRel;
        if (b.treasury !== a.treasury) return b.treasury - a.treasury;
        return a.id.localeCompare(b.id);
      })[0];
  }

  const rawReward = clamp(
    Math.round(650 + targetLoc.prosperity * 3.5 + (targetLoc.type === "city" ? 150 : 50)),
    650,
    1200
  );

  let rewardSilver = 0;
  let escrowedSilver = 0;
  if (patronOrg) {
    if (patronOrg.treasury < 250) {
      return { ok: false, message: t("sim:career.commandInsufficientSilver", { cost: 250 }) };
    }
    const maxFromPatron = Math.floor(patronOrg.treasury * 0.35);
    rewardSilver = Math.min(patronOrg.treasury, Math.max(250, Math.min(rawReward, maxFromPatron)));
    patronOrg.treasury = Math.max(0, patronOrg.treasury - rewardSilver);
    escrowedSilver = rewardSilver;
  } else {
    rewardSilver = Math.min(350, Math.floor(Math.max(0, targetOrg.treasury) * 0.15));
    if (rewardSilver <= 0) {
      return { ok: false, message: t("sim:career.commandInsufficientSilver", { cost: 1 }) };
    }
  }

  state.vars[cdKey] = state.totalDays + 30;
  const contract: BlackIronBountyContract = {
    id: `bi_bounty_${state.totalDays}_${state.blackIronBounties.length + 1}`,
    patronOrgId: patronOrg?.id ?? null,
    contractorCharId: actor.id,
    targetOrgId: targetOrg.id,
    targetLocationId: targetLoc.id,
    rewardSilver,
    escrowedSilver,
    issuedDay: state.totalDays,
    expiresDay: state.totalDays + 60,
    completed: false,
  };
  state.blackIronBounties.push(contract);

  const msg = t("sim:career.blackIronAccepted", {
    loc: targetLoc.name,
    silver: rewardSilver,
  });
  state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
  return { ok: true, contract, message: msg };
}

export function settleBlackIronBountiesAtLocation(
  state: WorldState,
  actorCharId: string,
  locationId: string,
  options?: {
    defeatedOrgId?: string | null;
    defeatedOrgIds?: readonly (string | null | undefined)[];
    allowPostConquest?: boolean;
  }
): { settledCount: number; totalSilver: number; contractIds: string[]; messages: string[] } {
  const actor = state.characters[actorCharId];
  const loc = state.locations[locationId];
  if (!actor || !actor.alive || !loc || !state.blackIronBounties?.length) {
    return { settledCount: 0, totalSilver: 0, contractIds: [], messages: [] };
  }

  let settledCount = 0;
  let totalSilver = 0;
  const contractIds: string[] = [];
  const messages: string[] = [];

  for (const contract of state.blackIronBounties) {
    if (
      contract.completed ||
      contract.expiresDay < state.totalDays ||
      contract.contractorCharId !== actor.id ||
      contract.targetLocationId !== loc.id
    ) {
      continue;
    }

    const locMatchesTarget =
      loc.ownerOrgId === contract.targetOrgId ||
      Boolean(options?.allowPostConquest && options.defeatedOrgId === contract.targetOrgId);
    if (!locMatchesTarget) {
      continue;
    }

    if (options?.defeatedOrgIds !== undefined) {
      if (!options.defeatedOrgIds.includes(contract.targetOrgId)) {
        continue;
      }
    } else if (options !== undefined && "defeatedOrgId" in options) {
      if (options.defeatedOrgId !== contract.targetOrgId) {
        continue;
      }
    }

    // Strict silver conservation: release patron escrow, or draw from patron/target treasury (0 minted)
    let paidSilver = 0;
    if ((contract.escrowedSilver ?? 0) > 0) {
      paidSilver = contract.escrowedSilver ?? 0;
      contract.escrowedSilver = 0;
    } else if (contract.patronOrgId) {
      const patronOrg = state.organizations[contract.patronOrgId];
      if (patronOrg && patronOrg.treasury > 0) {
        paidSilver = Math.min(patronOrg.treasury, contract.rewardSilver);
        patronOrg.treasury = Math.max(0, patronOrg.treasury - paidSilver);
      }
    } else {
      const targetOrg = state.organizations[contract.targetOrgId];
      if (targetOrg && targetOrg.treasury > 0) {
        paidSilver = Math.min(targetOrg.treasury, Math.min(350, contract.rewardSilver));
        targetOrg.treasury = Math.max(0, targetOrg.treasury - paidSilver);
      }
    }

    contract.completed = true;
    settledCount += 1;
    totalSilver += paidSilver;
    contractIds.push(contract.id);
    actor.wealth = clamp(actor.wealth + paidSilver, 0, 10_000_000);
    if (actor.orgId) {
      addSideCharacterMerit(state, actor.id, "bounty", 35);
    }
    const msg = t("sim:career.blackIronSettled", {
      loc: loc.name,
      silver: paidSilver,
    });
    messages.push(msg);
    state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
  }

  return { settledCount, totalSilver, contractIds, messages };
}

export function issueSafeConductBanner(
  state: WorldState,
  regionId: string,
  feeSilver = 240,
  actorCharId: string = state.playerCharId
): { ok: boolean; expiresDay: number; feePaid: number; message: string } {
  const actor = state.characters[actorCharId];
  const region = state.regions[regionId];
  if (!actor || !actor.alive || !region) {
    return {
      ok: false,
      expiresDay: 0,
      feePaid: 0,
      message: t("sim:career.commandInvalidTarget"),
    };
  }
  if (isCharacterImprisoned(state, actor.id)) {
    return {
      ok: false,
      expiresDay: 0,
      feePaid: 0,
      message: t("sim:time.imprisonActionLocked"),
    };
  }
  if (actor.rank < 1 && !isCharacterOrgSovereign(state, actor.id)) {
    return {
      ok: false,
      expiresDay: 0,
      feePaid: 0,
      message: t("sim:career.commandNeedRank", { rank: 1 }),
    };
  }

  const fee = Math.max(0, Math.round(feeSilver));
  const actorOrg = actor.orgId ? state.organizations[actor.orgId] : undefined;
  if (fee > 0 && !deductOrgOrActorSilver(state, actorOrg, actor, fee, false)) {
    return {
      ok: false,
      expiresDay: 0,
      feePaid: 0,
      message: t("sim:career.commandInsufficientSilver", { cost: fee }),
    };
  }

  const durationDays = 60;
  const expiresDay = state.totalDays + durationDays;
  actor.safeConductUntilByRegion = actor.safeConductUntilByRegion ?? {};
  actor.safeConductUntilByRegion[regionId] = expiresDay;

  const msg = t("sim:career.safeConductIssued", {
    region: region.name,
    days: durationDays,
    fee,
  });
  state.chronicleLog.push({ year: state.year, month: state.month, day: state.day, text: msg });
  return { ok: true, expiresDay, feePaid: fee, message: msg };
}
