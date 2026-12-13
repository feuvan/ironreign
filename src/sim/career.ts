// Four career tracks, merit & rank promotion, concurrent cross-track titles,
// track transitions, monthly Council sessions, and policy delegation.
// Zero imports from React, DOM, Canvas, WebGL, Audio, or MyGo IPC.
// Zero hardcoded pack/character/city/sect IDs or names.

import { generateBiographyScroll } from "./memoryGraph";
import { defaultNarrativeProvider } from "./narrative";
import { DeterministicRNG } from "./rng";
import type {
  Character,
  ConcurrentTitle,
  DelegationPolicy,
  EndgameResult,
  Location,
  NarrativeProvider,
  Organization,
  TrackId,
  WorldState,
} from "./types";

const MERIT_THRESHOLDS = [100, 250, 500, 900] as const;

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

export type CouncilMissionCategory =
  | "trade"
  | "bandit_hunt"
  | "persuade"
  | "domestic"
  | "sect_trial"
  | "espionage"
  | "expedition";

export interface CouncilMission {
  id: string;
  orgId: string;
  category: CouncilMissionCategory;
  title: string;
  description: string;
  targetLocationId?: string;
  targetCharId?: string;
  targetOrgId?: string;
  rewardMerit: number;
  rewardSilver: number;
  deadlineDays: number;
  status: "available" | "accepted" | "completed" | "failed";
  issuedYear: number;
  issuedMonth: number;
}

export interface CouncilSession {
  orgId: string;
  orgName: string;
  track: TrackId;
  year: number;
  month: number;
  participants: string[];
  missions: CouncilMission[];
  activeMission: CouncilMission | null;
  canDelegate: boolean;
  ownedLocationIds: string[];
  availablePolicies: DelegationPolicy[];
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
  const raw = state.vars[meritVarKey(charId)];
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return Math.max(0, raw);
  }
  const ch = state.characters[charId];
  if (!ch) return 0;
  // Seed baseline merit proportionally for mid/high-rank characters if uninitialized
  return ch.rank * 40;
}

export function addCharacterMerit(
  state: WorldState,
  charId: string,
  delta: number
): number {
  const current = getCharacterMerit(state, charId);
  const next = clamp(Math.round(current + delta), 0, 100_000);
  state.vars[meritVarKey(charId)] = next;
  return next;
}

export function getPromotionThreshold(currentRank: number): number {
  if (currentRank < 0) return MERIT_THRESHOLDS[0];
  if (currentRank >= 4) return 999_999;
  return MERIT_THRESHOLDS[currentRank] ?? 900;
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
      reason: "角色无效或已故。",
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
      reason: "尚未效命任何势力或宗门商帮。",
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
      reason: "已居本脉极品尊位。",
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
      reason: `功勋尚差 ${requiredMerit - currentMerit} 点。`,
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
      message: "角色无效，无法升迁。",
    };
  }

  const check = canPromote(state, charId);
  if (!check.eligible && !options.force) {
    return {
      ok: false,
      newRank: ch.rank,
      newTitle: getRankTitle(state, ch.track, ch.rank),
      remainingMerit: check.currentMerit,
      message: check.reason ?? "功勋未足，暂难升迁。",
    };
  }

  if (ch.rank >= 4) {
    return {
      ok: false,
      newRank: 4,
      newTitle: getRankTitle(state, ch.track, 4),
      remainingMerit: check.currentMerit,
      message: "位极本脉，无可再升。",
    };
  }

  const nextRank = clamp(ch.rank + 1, 0, 4);
  if (!options.force) {
    state.vars[meritVarKey(charId)] = Math.max(
      0,
      check.currentMerit - check.requiredMerit
    );
  }
  ch.rank = nextRank;
  const newTitle = getRankTitle(state, ch.track, nextRank);
  ch.title = newTitle;
  ch.fame = clamp(ch.fame + 25 * nextRank, 0, 10_000);

  const org = ch.orgId ? state.organizations[ch.orgId] : undefined;
  const msg = `${ch.name}积功晋升为${org ? org.name : ""}${newTitle}（${nextRank}阶）。`;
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
    return { ok: false, costPaid: 0, message: "兼职授衔目标势力或人物无效。" };
  }

  if (ch.orgId === targetOrgId) {
    return {
      ok: false,
      costPaid: 0,
      message: `${ch.name}本即隶属${targetOrg.name}，无需另授兼衔。`,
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
      ? "捐官皇商"
      : targetOrg.track === "court"
      ? "供奉客卿"
      : `${targetOrg.name}客卿`);

  const titleName = options.titleName ?? defaultTitleName;

  // Determine whether this is a purchased merchant/court concurrent title
  const isPurchasedTitle =
    ch.track === "merchant" ||
    titleName.includes("捐") ||
    Boolean(matchedRule?.id.includes("juanguan"));
  const cost =
    options.bypassCost === true
      ? 0
      : options.costOverride !== undefined
      ? Math.max(0, options.costOverride)
      : isPurchasedTitle
      ? 600
      : 0;

  if (cost > 0 && ch.wealth < cost) {
    return {
      ok: false,
      costPaid: 0,
      message: `纳银不足（需纹银 ${cost} 两），暂未能请授「${titleName}」。`,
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
  const existingIdx = ch.concurrentTitles.findIndex((t) => t.orgId === targetOrg.id);
  if (existingIdx >= 0) {
    ch.concurrentTitles[existingIdx] = newTitle;
  } else {
    ch.concurrentTitles.push(newTitle);
  }

  targetOrg.relations[ch.orgId ?? targetOrg.id] = clamp(
    (targetOrg.relations[ch.orgId ?? targetOrg.id] ?? 0) + 10,
    -100,
    100
  );

  const msg = `${ch.name}获${targetOrg.name}兼授「${titleName}」，不废原职而享俸禄通行之便。`;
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
  options: { mode?: TrackTransitionMode; targetRank?: number } = {}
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
      message: "角色无效，无法转轨。",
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

  ch.track = targetTrack;
  ch.orgId = finalOrgId;
  ch.rank = newRank;
  const newTitle = getRankTitle(state, targetTrack, newRank);
  ch.title = `${resolvedOrg ? resolvedOrg.name : ""}${newTitle}`;

  // Clear stale leader pointer on previous org if character left it
  if (prevOrgId && prevOrgId !== finalOrgId) {
    const prevOrg = state.organizations[prevOrgId];
    if (prevOrg && prevOrg.leaderId === ch.id) {
      const replacement = Object.values(state.characters)
        .filter((c) => c.alive && c.orgId === prevOrgId && c.id !== ch.id)
        .sort((a, b) => b.rank - a.rank || b.fame - a.fame)[0];
      prevOrg.leaderId = replacement ? replacement.id : null;
      if (replacement) replacement.rank = 4;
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

  const label =
    mode === "zhaoan"
      ? "招安授爵"
      : mode === "retire"
      ? "弃官归隐"
      : mode === "outlaw"
      ? "落草入影"
      : "易帜转途";
  const msg = `${ch.name}行「${label}」，改入${resolvedOrg ? resolvedOrg.name : targetTrack}，授阶「${newTitle}」。`;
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
    ownedLocs[0] ?? state.locations[org.hqLocationId] ?? state.locations[actor.locationId];
  const rivalLoc = rng.pick(hostileLocs) ?? rng.pick(nonOwnedLocs) ?? homeLoc;
  const tradeDest =
    rng.pick(allLocs.filter((l) => l.id !== homeLoc?.id && (l.type === "port" || l.type === "city"))) ??
    rivalLoc;
  const persuadeTarget = rng.pick(otherChars.slice(0, 12));

  const missions: CouncilMission[] = [];
  const prefix = `cm_${state.year}_${state.month}_${org.id}`;
  const meritBase = 55 + actor.rank * 20;
  const silverBase = 160 + actor.rank * 70;

  if (org.track === "court") {
    missions.push({
      id: `${prefix}_domestic`,
      orgId: org.id,
      category: "domestic",
      title: `整饬内政（${homeLoc?.name ?? "本镇"}）`,
      description: `赴${homeLoc?.name ?? "辖境"}督办开垦、筑城与巡防，充实府库粮仓。`,
      targetLocationId: homeLoc?.id,
      rewardMerit: meritBase,
      rewardSilver: silverBase,
      deadlineDays: 30,
      status: "available",
      issuedYear: state.year,
      issuedMonth: state.month,
    });
    missions.push({
      id: `${prefix}_bandit`,
      orgId: org.id,
      category: "bandit_hunt",
      title: `清剿流寇（${homeLoc?.name ?? "近畿"}）`,
      description: `巡缉地方盗匪，肃清官道商旅隐患，稳固城防治安。`,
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
        title: `游说登庸（${persuadeTarget.name}）`,
        description: `持本镇书信往见${persuadeTarget.name}，以礼义利害游说其归附。`,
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
      title: `整军经武（${rivalLoc?.name ?? "边陲"}）`,
      description: `点校兵马粮秣，耀兵威于${rivalLoc?.name ?? "边关"}，备战征伐。`,
      targetLocationId: rivalLoc?.id,
      targetOrgId: rivalLoc?.ownerOrgId ?? undefined,
      rewardMerit: meritBase + 45,
      rewardSilver: silverBase + 120,
      deadlineDays: 45,
      status: "available",
      issuedYear: state.year,
      issuedMonth: state.month,
    });
  } else if (org.track === "sect") {
    missions.push({
      id: `${prefix}_sect_trial`,
      orgId: org.id,
      category: "sect_trial",
      title: `门派大比护镖（${homeLoc?.name ?? "山门"}）`,
      description: `于宗门演武论剑，或护送江湖重镖往返${tradeDest?.name ?? "名镇"}。`,
      targetLocationId: tradeDest?.id ?? homeLoc?.id,
      rewardMerit: meritBase + 15,
      rewardSilver: silverBase,
      deadlineDays: 30,
      status: "available",
      issuedYear: state.year,
      issuedMonth: state.month,
    });
    missions.push({
      id: `${prefix}_bandit`,
      orgId: org.id,
      category: "bandit_hunt",
      title: `仗剑除恶（${rivalLoc?.name ?? "四方"}）`,
      description: `行侠除暴，清剿扰民恶徒，扬本门清名于九州。`,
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
        title: `结交侠士（${persuadeTarget.name}）`,
        description: `拜会${persuadeTarget.name}，互通武林讯息，化敌为友或延揽入盟。`,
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
      title: `跨省行商（${tradeDest?.name ?? "商埠"}）`,
      description: `采买本地特产运往${tradeDest?.name ?? "远埠"}，赚取差价并开拓商路。`,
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
      title: `重货押镖（${rivalLoc?.name ?? "远途"}）`,
      description: `护送盐茶丝锦大车队安然过关，防备绿林截道。`,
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
        title: `洽谈商契（${persuadeTarget.name}）`,
        description: `赴会游说${persuadeTarget.name}，洽定免税通关与长年货栈之约。`,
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
    missions.push({
      id: `${prefix}_espionage`,
      orgId: org.id,
      category: "espionage",
      title: `刺探暗杀（${rivalLoc?.name ?? "要镇"}）`,
      description: `潜入${rivalLoc?.name ?? "敌城"}刺探军政密信，或对悬赏目标施行暗杀。`,
      targetLocationId: rivalLoc?.id,
      targetCharId: persuadeTarget?.id,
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
      category: "trade",
      title: `劫镖筹饷（${tradeDest?.name ?? "商道"}）`,
      description: `于${tradeDest?.name ?? "官道"}沿途截获贪官盐茶私货，充盈山寨钱粮。`,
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
      title: `聚义破镇（${rivalLoc?.name ?? "城关"}）`,
      description: `联合周边义军起事突袭，夺取粮仓甲仗。`,
      targetLocationId: rivalLoc?.id,
      targetOrgId: rivalLoc?.ownerOrgId ?? undefined,
      rewardMerit: meritBase + 45,
      rewardSilver: silverBase + 140,
      deadlineDays: 45,
      status: "available",
      issuedYear: state.year,
      issuedMonth: state.month,
    });
  }

  return missions;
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
      message: "无所属势力或未入仕途门派，暂无法召开月朔评定会议。",
    };
  }
  const org = state.organizations[ch.orgId];
  if (!org) {
    state.pendingCouncil = false;
    return { ok: false, session: null, message: "所属组织未登记。" };
  }
  const isLeader = org.leaderId === ch.id;
  if (ch.rank < 1 && !isLeader) {
    state.pendingCouncil = false;
    return {
      ok: false,
      session: null,
      message: "需晋升至一阶以上或为首领，方有资格列席评定会议。",
    };
  }

  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  const key = councilVarKey(org.id);
  let session: CouncilSession | null = null;
  const cachedRaw = state.vars[key];
  if (typeof cachedRaw === "string") {
    try {
      const parsed = JSON.parse(cachedRaw) as CouncilSession;
      if (parsed.year === state.year && parsed.month === state.month) {
        session = parsed;
      }
    } catch {
      session = null;
    }
  }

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
    state.vars[key] = JSON.stringify(session);
  } else {
    session.activeMission = activeMission;
    session.canDelegate = ch.rank >= 2 || isLeader;
    session.ownedLocationIds = ownedLocationIds;
    state.vars[key] = JSON.stringify(session);
  }

  state.rngState = activeRng.getState();
  state.pendingCouncil = true;
  state.speed = "paused";
  state.autoPauseReason = "council";

  const hqLoc = state.locations[org.hqLocationId];
  const openingMsg = narrative.renderDispatch(
    "council",
    "council.opening",
    { location: hqLoc?.name ?? "正堂", org: org.name },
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
  const raw = state.vars[activeMissionVarKey(charId)];
  if (typeof raw !== "string") return null;
  try {
    return JSON.parse(raw) as CouncilMission;
  } catch {
    return null;
  }
}

export function acceptCouncilMission(
  state: WorldState,
  missionId: string,
  charId: string = state.playerCharId
): { ok: boolean; mission: CouncilMission | null; message: string } {
  const ch = state.characters[charId];
  if (!ch || !ch.orgId) {
    return { ok: false, mission: null, message: "角色无所属组织，无法领命。" };
  }
  const key = councilVarKey(ch.orgId);
  const raw = state.vars[key];
  if (typeof raw !== "string") {
    return { ok: false, mission: null, message: "当月尚无评定议题。" };
  }

  let session: CouncilSession;
  try {
    session = JSON.parse(raw) as CouncilSession;
  } catch {
    return { ok: false, mission: null, message: "评定记录异常。" };
  }

  const mission = session.missions.find((m) => m.id === missionId);
  if (!mission) {
    return { ok: false, mission: null, message: "未找到所选评定任务。" };
  }
  if (mission.status === "completed") {
    return { ok: false, mission, message: "该任务已交差完成。" };
  }

  mission.status = "accepted";
  session.activeMission = mission;
  state.vars[key] = JSON.stringify(session);
  state.vars[activeMissionVarKey(charId)] = JSON.stringify(mission);

  state.chronicleLog.push({
    year: state.year,
    month: state.month,
    day: state.day,
    text: `${ch.name}于月朔评定领命：「${mission.title}」。`,
  });

  return {
    ok: true,
    mission,
    message: `已领主命：${mission.title}。`,
  };
}

export function completeCouncilMission(
  state: WorldState,
  charId: string = state.playerCharId,
  missionId?: string
): {
  ok: boolean;
  meritGained: number;
  silverGained: number;
  promoted: boolean;
  message: string;
} {
  const ch = state.characters[charId];
  if (!ch) {
    return { ok: false, meritGained: 0, silverGained: 0, promoted: false, message: "角色无效。" };
  }

  const active = getActiveCouncilMission(state, charId);
  if (!active || (missionId && active.id !== missionId)) {
    return {
      ok: false,
      meritGained: 0,
      silverGained: 0,
      promoted: false,
      message: "当前并无待缴令之评定任务。",
    };
  }

  active.status = "completed";
  addCharacterMerit(state, charId, active.rewardMerit);
  ch.wealth = clamp(ch.wealth + active.rewardSilver, 0, 10_000_000);
  ch.fame = clamp(ch.fame + 15, 0, 10_000);

  const targetLoc = active.targetLocationId
    ? state.locations[active.targetLocationId]
    : state.locations[ch.locationId];

  if (targetLoc) {
    switch (active.category) {
      case "domestic":
        targetLoc.prosperity = clamp(targetLoc.prosperity + 4, 0, 100);
        targetLoc.order = clamp(targetLoc.order + 3, 0, 100);
        targetLoc.treasury = clamp(targetLoc.treasury + 250, 0, 10_000_000);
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
      case "espionage":
        ch.arts.stealth = clamp(ch.arts.stealth + (ch.arts.stealth < 5 ? 0 : 0), 1, 5);
        break;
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
    const key = councilVarKey(ch.orgId);
    const raw = state.vars[key];
    if (typeof raw === "string") {
      try {
        const session = JSON.parse(raw) as CouncilSession;
        const m = session.missions.find((item) => item.id === active.id);
        if (m) m.status = "completed";
        session.activeMission = null;
        state.vars[key] = JSON.stringify(session);
      } catch {
        // ignore parse failure
      }
    }
  }
  delete state.vars[activeMissionVarKey(charId)];

  let promoted = false;
  const promoCheck = canPromote(state, charId);
  if (promoCheck.eligible) {
    const promo = promoteCharacter(state, charId);
    promoted = promo.ok;
  }

  const msg = `${ch.name}圆满完成「${active.title}」，获功勋 +${active.rewardMerit}、赏银 ${active.rewardSilver} 两。`;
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
    return { ok: false, locationId, policy, message: "据点或委任官员无效。" };
  }

  const org = ch.orgId ? state.organizations[ch.orgId] : undefined;
  const isLeader = org?.leaderId === ch.id;
  if (ch.rank < 2 && !isLeader) {
    return {
      ok: false,
      locationId,
      policy,
      message: "需晋至二阶以上（太守/真传/掌柜/分舵主）或为首领，方可行使方针委任。",
    };
  }
  const hasOrgControl =
    loc.ownerOrgId === ch.orgId ||
    ch.concurrentTitles.some((t) => t.orgId === loc.ownerOrgId);
  if (!hasOrgControl) {
    return {
      ok: false,
      locationId,
      policy,
      message: `${loc.name}非本脉所辖，无法遥领委任方针。`,
    };
  }

  state.delegationPolicies[locationId] = policy;
  loc.delegationPolicy = policy;

  const policyLabel: Record<DelegationPolicy, string> = {
    develop_economy: "发展农商",
    prepare_war: "整军备战",
    recruit_talent: "招贤纳士",
    maintain_order: "稳固治安",
  };
  const msg = `${ch.name}向${loc.name}下达委任方针：【${policyLabel[policy]}】。`;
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
      loc.prosperity = clamp(loc.prosperity + 2, 0, 100);
      const silverGain = Math.round(80 + loc.prosperity * 2.2);
      const grainGain = Math.round(140 + loc.population * 0.005);
      loc.treasury = clamp(loc.treasury + silverGain, 0, 10_000_000);
      loc.granary = clamp(loc.granary + grainGain, 0, 5_000_000);
      return `${loc.name}依「发展农商」之策，市井繁盛，库银 +${silverGain}、仓粮 +${grainGain}。`;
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
        return `${loc.name}依「整军备战」之策，增练新卒 ${addCount} 人。`;
      }
      loc.order = clamp(loc.order + 1, 0, 100);
      return `${loc.name}例行操演军伍，严整武备。`;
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
      return `${loc.name}广贴招贤榜，礼遇四方名士。`;
    }
    case "maintain_order": {
      loc.order = clamp(loc.order + 4, 0, 100);
      return `${loc.name}巡查坊市乡野，治安稳固提升至 ${loc.order}。`;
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

const ENDGAME_META: Record<TrackId, { key: string; title: string }> = {
  court: { key: "ending_court_unification", title: "天下一统 · 鼎革定邦" },
  sect: { key: "ending_sect_supreme", title: "武林至尊 · 止戈剑圣" },
  merchant: { key: "ending_merchant_hegemon", title: "富可敌国 · 商道控局" },
  outlaw: { key: "ending_outlaw_ascension", title: "义军夺鼎 · 影阁翻天" },
};

export function evaluateCareerEndgame(
  state: WorldState,
  actorId: string = state.playerCharId
): CareerEndgameEvaluation {
  const actor = state.characters[actorId] ?? state.characters[state.playerCharId];
  const resolvedId = actor?.id ?? actorId;
  const actorOrg = actor?.orgId ? state.organizations[actor.orgId] : undefined;
  const allLocs = Object.values(state.locations).sort((a, b) => a.id.localeCompare(b.id));
  const allOrgs = Object.values(state.organizations).sort((a, b) => a.id.localeCompare(b.id));

  const isControlledByActor = (loc: Location): boolean => {
    if (!actor) return false;
    if (actor.orgId && loc.ownerOrgId === actor.orgId) return true;
    if (loc.rulerCharId === actor.id) return true;
    return false;
  };

  const isControlledOrAllied = (loc: Location): boolean => {
    if (isControlledByActor(loc)) return true;
    if (!actorOrg || !loc.ownerOrgId) return false;
    const ownerOrg = state.organizations[loc.ownerOrgId];
    return Boolean(
      actorOrg.allies.includes(loc.ownerOrgId) ||
        ownerOrg?.allies.includes(actorOrg.id) ||
        (actorOrg.relations[loc.ownerOrgId] ?? 0) >= 60
    );
  };

  // 1. Court Unification: >= 20 locations OR >= 75% of "city" locations + imperial seat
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
      (actor.track === "court" ||
        actor.concurrentTitles.some((t) => t.track === "court")) &&
      courtCondition
  );

  // 2. Sect Supreme: rank === 4 in sect + defeat/ally all sect locations/orgs
  const sectOrgs = allOrgs.filter((o) => o.track === "sect");
  const sectLocs = allLocs.filter((l) => l.type === "sect" || l.tags.includes("sect"));
  const isSectOrgUnified = (sOrg: Organization): boolean => {
    if (!actor) return false;
    if (actor.orgId && sOrg.id === actor.orgId) return true;
    if (sOrg.leaderId === actor.id) return true;
    if (state.flags[`sect_defeated_${sOrg.id}`] === true) return true;
    if (actorOrg) {
      if (
        actorOrg.allies.includes(sOrg.id) ||
        sOrg.allies.includes(actorOrg.id) ||
        (actorOrg.relations[sOrg.id] ?? 0) >= 60
      ) {
        return true;
      }
    }
    const hq = state.locations[sOrg.hqLocationId];
    if (hq && isControlledByActor(hq)) return true;
    return false;
  };
  const unifiedSectOrgs = sectOrgs.filter(isSectOrgUnified);
  const unifiedSectLocs = sectLocs.filter(
    (l) =>
      isControlledOrAllied(l) ||
      Boolean(l.ownerOrgId && state.organizations[l.ownerOrgId] && isSectOrgUnified(state.organizations[l.ownerOrgId]!))
  );
  const totalSects = Math.max(sectOrgs.length, sectLocs.length);
  const unifiedSectsCount =
    sectOrgs.length > 0 && sectLocs.length > 0
      ? Math.min(unifiedSectOrgs.length, unifiedSectLocs.length)
      : Math.max(unifiedSectOrgs.length, unifiedSectLocs.length);
  const allSectsUnified =
    totalSects > 0 &&
    (sectOrgs.length === 0 || unifiedSectOrgs.length === sectOrgs.length) &&
    (sectLocs.length === 0 || unifiedSectLocs.length === sectLocs.length);
  const sectEligible = Boolean(
    actor && actor.track === "sect" && actor.rank >= 4 && allSectsUnified
  );

  // 3. Merchant Hegemon: >= 60% trade routes/ports OR wealth >= threshold + trade dominance
  const tradeLocs = allLocs.filter(
    (l) =>
      l.type === "port" ||
      l.tags.includes("merchant_hub") ||
      l.tags.includes("trade_hub") ||
      l.tags.includes("river_port")
  );
  const controlledTradeLocs = tradeLocs.filter(isControlledOrAllied);
  const computedRouteShare =
    tradeLocs.length > 0
      ? Math.round((controlledTradeLocs.length / tradeLocs.length) * 100)
      : 0;
  const varRouteShare =
    typeof state.vars.merchant_route_share === "number"
      ? state.vars.merchant_route_share
      : 0;
  const effectiveRouteShare = Math.max(computedRouteShare, varRouteShare);
  const merchantOrgsTreasury = allOrgs
    .filter((o) => o.track === "merchant")
    .reduce((s, o) => s + o.treasury, 0);
  const hasWealthAndDominance = Boolean(
    actor &&
      actor.wealth >= MERCHANT_ENDGAME_WEALTH_THRESHOLD &&
      (controlledTradeLocs.length >= Math.max(1, Math.ceil(tradeLocs.length * 0.4)) ||
        (actorOrg &&
          merchantOrgsTreasury > 0 &&
          actorOrg.treasury >= merchantOrgsTreasury * 0.5) ||
        state.statsCounters.caravansCompleted >= 6)
  );
  const merchantEligible = Boolean(
    actor &&
      (actor.track === "merchant" ||
        actor.concurrentTitles.some((t) => t.track === "merchant")) &&
      (effectiveRouteShare >= 60 || hasWealthAndDominance)
  );

  // 4. Outlaw Ascension: topple ruling authority OR shadow dominance across strongholds + key hubs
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
  const outlawNodesMap = new Map<string, Location>();
  for (const l of [...strongholds, ...keyHubs]) {
    if (isControlledOrAllied(l)) {
      outlawNodesMap.set(l.id, l);
    }
  }
  const outlawNodesCount = outlawNodesMap.size;
  const allStrongholdsHeld =
    strongholds.length > 0 && strongholds.every((l) => isControlledOrAllied(l));
  const seatOwnerOrg = imperialSeat?.ownerOrgId
    ? state.organizations[imperialSeat.ownerOrgId]
    : undefined;
  const seatLeaderDead = Boolean(
    seatOwnerOrg?.leaderId && state.characters[seatOwnerOrg.leaderId]?.alive === false
  );
  const imperialToppled = Boolean(
    hasImperialSeat ||
      state.flags.imperial_authority_toppled === true ||
      (imperialSeat?.ownerOrgId &&
        state.organizations[imperialSeat.ownerOrgId]?.track === "outlaw") ||
      (seatLeaderDead && allStrongholdsHeld)
  );
  const shadowDominance = Boolean(
    allStrongholdsHeld &&
      (outlawNodesCount >= Math.max(4, strongholds.length + 2) || outlawNodesCount >= 6)
  );
  const outlawEligible = Boolean(
    actor &&
      actor.track === "outlaw" &&
      (imperialToppled || shadowDominance || outlawNodesCount >= 6)
  );

  // Sync dynamic IronScript progress vars for player
  if (actor && actor.id === state.playerCharId) {
    state.vars.player_controlled_cities = controlledLocs.length;
    state.vars.sects_unified_count = unifiedSectsCount;
    state.vars.merchant_route_share = effectiveRouteShare;
    state.vars.outlaw_strongholds_and_capitals = outlawNodesCount;
  }

  const tracks: Record<TrackId, CareerEndgameTrackStatus> = {
    court: {
      track: "court",
      eligible: courtEligible,
      endingKey: ENDGAME_META.court.key,
      endingTitle: ENDGAME_META.court.title,
      progressValue: controlledLocs.length,
      thresholdValue: 20,
      progressText: `辖城 ${controlledLocs.length}/20（重镇 ${controlledCities.length}/${cityThreshold75}${hasImperialSeat ? "，已克皇城" : ""}）`,
    },
    sect: {
      track: "sect",
      eligible: sectEligible,
      endingKey: ENDGAME_META.sect.key,
      endingTitle: ENDGAME_META.sect.title,
      progressValue: unifiedSectsCount,
      thresholdValue: Math.max(1, totalSects),
      progressText: `宗门一统 ${unifiedSectsCount}/${Math.max(1, totalSects)}（阶位 ${actor?.rank ?? 0}/4）`,
    },
    merchant: {
      track: "merchant",
      eligible: merchantEligible,
      endingKey: ENDGAME_META.merchant.key,
      endingTitle: ENDGAME_META.merchant.title,
      progressValue: effectiveRouteShare,
      thresholdValue: 60,
      progressText: `商道控盘 ${effectiveRouteShare}%/60%（私产 ${actor?.wealth ?? 0}/${MERCHANT_ENDGAME_WEALTH_THRESHOLD}）`,
    },
    outlaw: {
      track: "outlaw",
      eligible: outlawEligible,
      endingKey: ENDGAME_META.outlaw.key,
      endingTitle: ENDGAME_META.outlaw.title,
      progressValue: outlawNodesCount,
      thresholdValue: 6,
      progressText: `水寨暗桩据点 ${outlawNodesCount}/6${imperialToppled ? "（已倾旧鼎）" : ""}`,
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
  const meta = ENDGAME_META[resolvedTrack];
  const endingKey = options.endingKey ?? meta.key;
  const endingTitle = options.endingTitle ?? meta.title;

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
  state.speed = "paused";
  state.autoPauseReason = "endgame";

  const chronicleText = `${biography.championName}功业既成，达成终局「${endingTitle}」，史馆勒石立传。`;
  state.chronicleLog.push({
    year: state.year,
    month: state.month,
    day: state.day,
    text: chronicleText,
  });

  const loc = actor ? state.locations[actor.locationId] : undefined;
  state.gazette.push({
    id: `gaz_endgame_${state.totalDays}_${state.gazette.length + 1}`,
    year: state.year,
    month: state.month,
    day: state.day,
    regionId: loc?.regionId,
    locationId: loc?.id,
    category: resolvedTrack === "merchant" ? "economy" : resolvedTrack === "sect" ? "jianghu" : "politics",
    templateKey: "endgame.rumor.crowned",
    params: { actor: biography.championName, location: loc?.name ?? "九州" },
    text:
      state.narrativeTemplates["endgame.rumor.crowned"] !== undefined
        ? narrative.renderRumor(
            "endgame.rumor.crowned",
            { actor: biography.championName, location: loc?.name ?? "九州" },
            { state, speaker: actor, location: loc }
          )
        : `【九州邸报 · ${state.year}年${state.month}月】天下大势已定！${biography.championName}成就「${endingTitle}」，九州传檄共庆升平。`,
  });

  return result;
}
