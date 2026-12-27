// Pure deterministic grand-strategy geopolitics module:
// - Anti-hegemon coalition pacts (180d duration, 120d cooldown, non-aggression & focus)
// - 4-track resource-conserving allied aid (court / sect / merchant / outlaw)
// - Sow discord espionage (breaks alliances & peels/collapses coalitions)
// - Annual rising prodigies (fixes Year 1-20 stagnation while staying <= MAX_ALIVE_NPCS)
// Zero imports from React, DOM, Canvas, WebGL, Audio, or MyGo IPC.
// Zero hardcoded pack/character/city/sect IDs or names.

import { t } from "../i18n/core";
import { appendChronicle, getEffectiveArts, getEffectiveStats } from "./characterStats";
import { isImperialCourtOrg, PEERAGE_REQUIREMENTS } from "./dayinCanon";
import { MAX_GRANARY_CAP, MAX_TREASURY_CAP } from "./economy";
import { resolveProceduralNpcName } from "./packLoader";
import { DeterministicRNG } from "./rng";
import { isCharacterImprisoned } from "./stateStore";
import { pathfind } from "./timeEngine";
import type {
  AlliedAidTrackKind,
  Character,
  CoalitionPact,
  Location,
  Organization,
  PeerageTier,
  TrackId,
  TroopStack,
  TroopType,
  WorldState,
} from "./types";

export const COALITION_MIN_LOCATIONS = 11;
export const COALITION_MIN_TERRITORY_SHARE = 0.32;
export const COALITION_TROOP_RATIO = 1.35;
export const COALITION_DURATION_DAYS = 180;
export const COALITION_COOLDOWN_DAYS = 120;
export const COALITION_MIN_MEMBERS = 2;
export const COALITION_MAX_MEMBERS = 4;

export const ALLIED_AID_MIN_RELATION = 45;
export const ALLIED_AID_COOLDOWN_DAYS = 30;
export const ALLIED_AID_BASE_COST = 240;
export const ALLIED_AID_COURT_MIN_GARRISON = 1600;
export const ALLIED_AID_COURT_DRAW_RATIO = 0.38;
export const ALLIED_AID_SECT_STRIKE_RATIO = 0.18;
export const ALLIED_AID_MERCHANT_SILVER = 500;
export const ALLIED_AID_MERCHANT_GRAIN = 800;
export const ALLIED_AID_MERCHANT_EMBARGO_DAYS = 60;
export const ALLIED_AID_OUTLAW_GRANARY_BURN_RATIO = 0.28;
export const ALLIED_AID_OUTLAW_ORDER_DROP = 18;

export const SOW_DISCORD_SILVER_COST = 260;
export const SOW_DISCORD_ENERGY_COST = 10;
export const SOW_DISCORD_COOLDOWN_DAYS = 21;
export const SOW_DISCORD_RELATION_DROP = 28;
export const SOW_DISCORD_BREAK_ALLY_THRESHOLD = 35;

export const ANNUAL_PRODIGY_ALIVE_THRESHOLD = 164;

export interface AlliedAidCheckResult {
  ok: boolean;
  kind?: AlliedAidTrackKind;
  costSilver: number;
  reasonKey?: string;
  reason?: string;
}

export interface AlliedAidResult {
  ok: boolean;
  kind?: AlliedAidTrackKind;
  summaryKey?: string;
  reasonKey?: string;
  message: string;
  troopsDispatched?: number;
  silverTransferred?: number;
  grainTransferred?: number;
  squadId?: string;
}

export interface SowDiscordCheckResult {
  ok: boolean;
  costSilver: number;
  costEnergy: number;
  reasonKey?: string;
  reason?: string;
}

export interface SowDiscordResult {
  ok: boolean;
  succeeded: boolean;
  allianceBroken: boolean;
  peeledFromCoalition: boolean;
  reasonKey?: string;
  message: string;
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

function getNamePool(key: string): string[] {
  return t(key)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function removeFromList(arr: string[], id: string): void {
  const idx = arr.indexOf(id);
  if (idx >= 0) arr.splice(idx, 1);
}

function addUnique(arr: string[], id: string): void {
  if (!arr.includes(id)) arr.push(id);
}

function syncRelation(a: Organization, b: Organization, nextVal: number): number {
  const clamped = Math.round(clamp(nextVal, -100, 100));
  a.relations[b.id] = clamped;
  b.relations[a.id] = clamped;
  return clamped;
}

function isNonRuinedLocation(loc: Location): boolean {
  return (
    loc.population > 0 &&
    !loc.tags.includes("ruin") &&
    !loc.tags.includes("ruined")
  );
}

function isOrgActive(state: WorldState, org: Organization): boolean {
  if (org.leaderId && state.characters[org.leaderId]?.alive) return true;
  for (const loc of Object.values(state.locations)) {
    if (loc.ownerOrgId === org.id) return true;
  }
  return false;
}

function buildLocationAdjacency(state: WorldState): Map<string, Set<string>> {
  const adj = new Map<string, Set<string>>();
  for (const edge of [...state.roads, ...state.trails]) {
    if (!adj.has(edge.from)) adj.set(edge.from, new Set());
    if (!adj.has(edge.to)) adj.set(edge.to, new Set());
    adj.get(edge.from)!.add(edge.to);
    adj.get(edge.to)!.add(edge.from);
  }
  return adj;
}

function computeOrgMilitaryStrength(state: WorldState): {
  locCountByOrg: Map<string, number>;
  troopsByOrg: Map<string, number>;
  nonRuinedTotal: number;
} {
  const locCountByOrg = new Map<string, number>();
  const troopsByOrg = new Map<string, number>();
  let nonRuinedTotal = 0;

  for (const loc of Object.values(state.locations)) {
    if (!isNonRuinedLocation(loc)) continue;
    nonRuinedTotal += 1;
    if (loc.ownerOrgId && state.organizations[loc.ownerOrgId]) {
      locCountByOrg.set(loc.ownerOrgId, (locCountByOrg.get(loc.ownerOrgId) ?? 0) + 1);
      troopsByOrg.set(
        loc.ownerOrgId,
        (troopsByOrg.get(loc.ownerOrgId) ?? 0) + Math.max(0, loc.totalGarrison)
      );
    }
  }

  for (const sq of Object.values(state.squads)) {
    if (sq.kind !== "army" || !sq.orgId || !state.organizations[sq.orgId]) continue;
    const sqTroops = (sq.troops ?? []).reduce((s, st) => s + Math.max(0, st.count), 0);
    if (sqTroops > 0) {
      troopsByOrg.set(sq.orgId, (troopsByOrg.get(sq.orgId) ?? 0) + sqTroops);
    }
  }

  return { locCountByOrg, troopsByOrg, nonRuinedTotal };
}

export function isCoalitionMember(state: WorldState, orgId: string): boolean {
  const pact = state.activeCoalition;
  return Boolean(pact && pact.memberOrgIds.includes(orgId));
}

export function areCoalitionPartners(
  state: WorldState,
  orgAId: string,
  orgBId: string
): boolean {
  const pact = state.activeCoalition;
  if (!pact || orgAId === orgBId) return false;
  return pact.memberOrgIds.includes(orgAId) && pact.memberOrgIds.includes(orgBId);
}

export function pruneCoalitionAndAidCooldowns(state: WorldState): void {
  if (state.alliedAidCooldownByOrg) {
    for (const [orgId, untilDay] of Object.entries(state.alliedAidCooldownByOrg)) {
      if (typeof untilDay !== "number" || untilDay <= state.totalDays || !state.organizations[orgId]) {
        delete state.alliedAidCooldownByOrg[orgId];
      }
    }
  }
  if (state.sowDiscordCooldownByPair) {
    for (const [pairKey, untilDay] of Object.entries(state.sowDiscordCooldownByPair)) {
      if (typeof untilDay !== "number" || untilDay <= state.totalDays) {
        delete state.sowDiscordCooldownByPair[pairKey];
      }
    }
  }
}

function dissolveActiveCoalition(state: WorldState): void {
  const pact = state.activeCoalition;
  if (!pact) return;
  const hegemon = state.organizations[pact.targetHegemonOrgId];
  state.activeCoalition = null;
  state.coalitionCooldownUntilDay = state.totalDays + COALITION_COOLDOWN_DAYS;

  const text = t("sim:coalition.gazette_collapsed", {
    hegemon: hegemon?.name ?? pact.targetHegemonOrgId,
  });
  appendChronicle(state, text);
  state.gazette.push({
    id: `gaz_coal_collapse_${state.totalDays}_${state.gazette.length + 1}`,
    year: state.year,
    month: state.month,
    day: state.day,
    category: "politics",
    templateKey: "coalition.collapsed",
    params: { hegemon: hegemon?.name ?? pact.targetHegemonOrgId },
    text,
  });
}

export function peelOrgFromCoalition(
  state: WorldState,
  orgId: string
): { peeled: boolean; collapsed: boolean } {
  const pact = state.activeCoalition;
  if (!pact || !pact.memberOrgIds.includes(orgId)) {
    return { peeled: false, collapsed: false };
  }

  pact.memberOrgIds = pact.memberOrgIds.filter((id) => id !== orgId);
  const memberOrg = state.organizations[orgId];
  const hegemonOrg = state.organizations[pact.targetHegemonOrgId];

  const peelText = t("sim:coalition.gazette_member_peeled", {
    member: memberOrg?.name ?? orgId,
    hegemon: hegemonOrg?.name ?? pact.targetHegemonOrgId,
  });
  appendChronicle(state, peelText);
  state.gazette.push({
    id: `gaz_coal_peel_${state.totalDays}_${state.gazette.length + 1}`,
    year: state.year,
    month: state.month,
    day: state.day,
    category: "politics",
    templateKey: "coalition.peeled",
    params: {
      member: memberOrg?.name ?? orgId,
      hegemon: hegemonOrg?.name ?? pact.targetHegemonOrgId,
    },
    text: peelText,
  });

  if (pact.memberOrgIds.length < COALITION_MIN_MEMBERS) {
    dissolveActiveCoalition(state);
    return { peeled: true, collapsed: true };
  }

  if (pact.leaderOrgId === orgId) {
    pact.leaderOrgId = pact.memberOrgIds[0]!;
  }
  return { peeled: true, collapsed: false };
}

/**
 * Monthly anti-hegemon coalition evaluation.
 * Strictly guards the main RNG stream: never consumes RNG when preconditions fail.
 */
export function evaluateMonthlyCoalitionCheck(
  state: WorldState,
  _rng: DeterministicRNG
): void {
  pruneCoalitionAndAidCooldowns(state);

  // 1. Maintain or expire an active coalition without touching RNG
  if (state.activeCoalition) {
    const pact = state.activeCoalition;
    const hegemon = state.organizations[pact.targetHegemonOrgId];
    const hegemonOwned = Object.values(state.locations).filter(
      (l) => l.ownerOrgId === pact.targetHegemonOrgId && isNonRuinedLocation(l)
    ).length;

    if (!hegemon || hegemonOwned === 0 || state.totalDays >= pact.expiresDay) {
      dissolveActiveCoalition(state);
      return;
    }

    pact.memberOrgIds = pact.memberOrgIds.filter((mId) => {
      const mOrg = state.organizations[mId];
      if (!mOrg || mId === pact.targetHegemonOrgId) return false;
      if (!isOrgActive(state, mOrg)) return false;
      if (mOrg.allies.includes(pact.targetHegemonOrgId)) return false;
      return true;
    });

    if (pact.memberOrgIds.length < COALITION_MIN_MEMBERS) {
      dissolveActiveCoalition(state);
      return;
    }
    if (!pact.memberOrgIds.includes(pact.leaderOrgId)) {
      pact.leaderOrgId = pact.memberOrgIds[0]!;
    }

    // Keep temporary non-aggression among active coalition partners
    for (let i = 0; i < pact.memberOrgIds.length; i++) {
      const a = state.organizations[pact.memberOrgIds[i]!];
      if (!a) continue;
      for (let j = i + 1; j < pact.memberOrgIds.length; j++) {
        const b = state.organizations[pact.memberOrgIds[j]!];
        if (!b) continue;
        if (a.leaderId !== state.playerCharId && b.leaderId !== state.playerCharId) {
          removeFromList(a.atWarWith, b.id);
          removeFromList(b.atWarWith, a.id);
        }
      }
    }
    return;
  }

  // 2. Respect cooldown before checking hegemon formation
  const cooldownUntil = state.coalitionCooldownUntilDay ?? 0;
  if (state.totalDays < cooldownUntil) {
    return;
  }

  // 3. Identify hegemon candidate (>= 11 non-ruined locations, >= 32% non-ruined share & >= 1.35x runner-up total troops)
  const { locCountByOrg, troopsByOrg, nonRuinedTotal } = computeOrgMilitaryStrength(state);
  const militaryOrgs = Object.values(state.organizations)
    .filter((o) => o.track === "court" || o.track === "outlaw")
    .sort((a, b) => {
      const ta = troopsByOrg.get(a.id) ?? 0;
      const tb = troopsByOrg.get(b.id) ?? 0;
      if (tb !== ta) return tb - ta;
      const la = locCountByOrg.get(a.id) ?? 0;
      const lb = locCountByOrg.get(b.id) ?? 0;
      if (lb !== la) return lb - la;
      return a.id.localeCompare(b.id);
    });

  if (militaryOrgs.length === 0) return;

  const topOrg = militaryOrgs[0]!;
  const topLocs = locCountByOrg.get(topOrg.id) ?? 0;
  const topTroops = troopsByOrg.get(topOrg.id) ?? 0;
  const runnerUpTroops =
    militaryOrgs.length >= 2 ? troopsByOrg.get(militaryOrgs[1]!.id) ?? 0 : 0;

  let minLocations = COALITION_MIN_LOCATIONS;
  let minShare = COALITION_MIN_TERRITORY_SHARE;
  let troopRatio = COALITION_TROOP_RATIO;
  if (!isImperialCourtOrg(state, topOrg.id)) {
    const peerageTier = clamp(Math.round(topOrg.peerageTier ?? 0), 0, 4) as PeerageTier;
    const peerageReq = PEERAGE_REQUIREMENTS[peerageTier];
    if (peerageReq) {
      minLocations = Math.max(1, COALITION_MIN_LOCATIONS + peerageReq.coalitionLocationDelta);
      minShare = Math.max(0.05, COALITION_MIN_TERRITORY_SHARE + peerageReq.coalitionShareDelta);
      troopRatio = Math.max(1.0, COALITION_TROOP_RATIO + peerageReq.coalitionTroopRatioDelta);
    }
  }

  if (topLocs < minLocations) return;
  if (nonRuinedTotal > 0 && topLocs / nonRuinedTotal < minShare) {
    return;
  }
  if (topTroops <= 0) return;
  if (runnerUpTroops > 0 && topTroops < runnerUpTroops * troopRatio) {
    return;
  }

  // 4. Find bordering, non-allied, active, non-player-led orgs (2..4 members)
  const adj = buildLocationAdjacency(state);
  const hegemonLocIds = new Set<string>();
  for (const loc of Object.values(state.locations)) {
    if (loc.ownerOrgId === topOrg.id && isNonRuinedLocation(loc)) {
      hegemonLocIds.add(loc.id);
    }
  }

  const borderingOrgIds = new Set<string>();
  for (const hLocId of hegemonLocIds) {
    for (const neighborId of adj.get(hLocId) ?? []) {
      const nLoc = state.locations[neighborId];
      if (nLoc?.ownerOrgId && nLoc.ownerOrgId !== topOrg.id) {
        borderingOrgIds.add(nLoc.ownerOrgId);
      }
    }
  }
  // Also include orgs whose HQ borders the hegemon even if HQ changed hands
  for (const org of Object.values(state.organizations)) {
    if (org.id === topOrg.id) continue;
    const hqAdj = adj.get(org.hqLocationId);
    if (hqAdj) {
      for (const nId of hqAdj) {
        if (hegemonLocIds.has(nId)) {
          borderingOrgIds.add(org.id);
          break;
        }
      }
    }
  }

  const eligibleMembers = Array.from(borderingOrgIds)
    .map((id) => state.organizations[id])
    .filter((o): o is Organization => {
      if (!o || o.id === topOrg.id) return false;
      if (!isOrgActive(state, o)) return false;
      // Never forcibly draft a player-led faction against the player's sovereignty
      if (o.leaderId === state.playerCharId) return false;
      if (o.allies.includes(topOrg.id) || topOrg.allies.includes(o.id)) return false;
      return true;
    })
    .sort((a, b) => {
      const aMil = a.track === "court" || a.track === "outlaw" ? 0 : 1;
      const bMil = b.track === "court" || b.track === "outlaw" ? 0 : 1;
      if (aMil !== bMil) return aMil - bMil;
      const ta = troopsByOrg.get(a.id) ?? 0;
      const tb = troopsByOrg.get(b.id) ?? 0;
      if (tb !== ta) return tb - ta;
      const la = locCountByOrg.get(a.id) ?? 0;
      const lb = locCountByOrg.get(b.id) ?? 0;
      if (lb !== la) return lb - la;
      return a.id.localeCompare(b.id);
    })
    .slice(0, COALITION_MAX_MEMBERS);

  if (eligibleMembers.length < COALITION_MIN_MEMBERS) {
    return;
  }

  const leaderOrg = eligibleMembers[0]!;
  const pact: CoalitionPact = {
    id: `coal_${state.totalDays}_${topOrg.id}`,
    targetHegemonOrgId: topOrg.id,
    leaderOrgId: leaderOrg.id,
    memberOrgIds: eligibleMembers.map((m) => m.id),
    formedDay: state.totalDays,
    expiresDay: state.totalDays + COALITION_DURATION_DAYS,
  };
  state.activeCoalition = pact;

  // Establish temporary non-aggression among members & unified defensive front vs hegemon
  for (let i = 0; i < eligibleMembers.length; i++) {
    const mA = eligibleMembers[i]!;
    const relVsHegemon = clamp((mA.relations[topOrg.id] ?? 0) - 25, -100, -35);
    syncRelation(mA, topOrg, relVsHegemon);
    if (mA.track === "court" || mA.track === "outlaw") {
      addUnique(mA.atWarWith, topOrg.id);
      addUnique(topOrg.atWarWith, mA.id);
    }

    for (let j = i + 1; j < eligibleMembers.length; j++) {
      const mB = eligibleMembers[j]!;
      removeFromList(mA.atWarWith, mB.id);
      removeFromList(mB.atWarWith, mA.id);
      syncRelation(mA, mB, Math.max(15, mA.relations[mB.id] ?? 0));
    }
  }

  const sep = t("sim:memory.listSeparator");
  const memberNames = eligibleMembers.map((m) => m.name).join(sep);
  const formedText = t("sim:coalition.gazette_formed", {
    hegemon: topOrg.name,
    leader: leaderOrg.name,
    members: memberNames,
  });
  appendChronicle(state, formedText);
  state.gazette.push({
    id: `gaz_coal_form_${state.totalDays}_${state.gazette.length + 1}`,
    year: state.year,
    month: state.month,
    day: state.day,
    category: "politics",
    templateKey: "coalition.formed",
    params: {
      hegemon: topOrg.name,
      leader: leaderOrg.name,
      members: memberNames,
    },
    text: formedText,
  });
}

function resolveAlliedAidKind(track: TrackId): AlliedAidTrackKind {
  switch (track) {
    case "court":
      return "court_expedition";
    case "sect":
      return "sect_strike";
    case "merchant":
      return "merchant_warchest";
    case "outlaw":
      return "outlaw_sabotage";
  }
}

function getAlliedAidEnvoyCost(state: WorldState, actor: Character): number {
  const hasOathTreasure = (actor.treasures ?? []).some((itemId) => {
    const item = state.items[itemId];
    if (!item || item.kind !== "treasure") return false;
    const lowered = itemId.toLowerCase();
    return lowered.includes("pact") || lowered.includes("oath") || lowered.includes("tally");
  });
  return hasOathTreasure ? Math.round(ALLIED_AID_BASE_COST / 2) : ALLIED_AID_BASE_COST;
}

function deductAidCost(actor: Character, myOrg: Organization, cost: number): void {
  if (cost <= 0) return;
  if (actor.wealth >= cost) {
    actor.wealth = Math.max(0, actor.wealth - cost);
  } else {
    myOrg.treasury = Math.max(0, myOrg.treasury - cost);
  }
}

function isTargetValidForTrack(
  myOrg: Organization,
  allyOrg: Organization,
  targetLoc: Location
): boolean {
  if (allyOrg.track === "court") {
    // Can reinforce our own city or launch an expedition against a non-allied rival city
    if (targetLoc.ownerOrgId === myOrg.id) return true;
    if (
      targetLoc.ownerOrgId &&
      targetLoc.ownerOrgId !== allyOrg.id &&
      !allyOrg.allies.includes(targetLoc.ownerOrgId)
    ) {
      return true;
    }
    return false;
  }
  if (allyOrg.track === "merchant") {
    // Either our frontline city (receives warchest directly) or an enemy city (embargoed + warchest delivered to our HQ)
    if (targetLoc.ownerOrgId === myOrg.id) return true;
    if (targetLoc.ownerOrgId && targetLoc.ownerOrgId !== allyOrg.id) return true;
    return false;
  }
  // sect_strike & outlaw_sabotage target non-friendly, non-ally locations
  return (
    Boolean(targetLoc.ownerOrgId) &&
    targetLoc.ownerOrgId !== myOrg.id &&
    targetLoc.ownerOrgId !== allyOrg.id
  );
}

export function getEligibleAlliedAidTargets(
  state: WorldState,
  allyOrgId: string,
  actorCharId: string = state.playerCharId
): Location[] {
  const actor = state.characters[actorCharId];
  const myOrg = actor?.orgId ? state.organizations[actor.orgId] : undefined;
  const allyOrg = state.organizations[allyOrgId];
  if (!myOrg || !allyOrg || myOrg.id === allyOrg.id) return [];

  return Object.values(state.locations)
    .filter((loc) => isTargetValidForTrack(myOrg, allyOrg, loc))
    .sort((a, b) => {
      const aWar = a.ownerOrgId && myOrg.atWarWith.includes(a.ownerOrgId) ? 0 : 1;
      const bWar = b.ownerOrgId && myOrg.atWarWith.includes(b.ownerOrgId) ? 0 : 1;
      if (aWar !== bWar) return aWar - bWar;
      const aOwn = a.ownerOrgId === myOrg.id ? 0 : 1;
      const bOwn = b.ownerOrgId === myOrg.id ? 0 : 1;
      if (allyOrg.track === "merchant" && aOwn !== bOwn) return aOwn - bOwn;
      return a.name.localeCompare(b.name);
    });
}

function findAliveAllyCommander(
  state: WorldState,
  allyOrg: Organization
): Character | null {
  const allyOfficers = Object.values(state.characters)
    .filter((c) => c.alive && c.orgId === allyOrg.id && c.id !== state.playerCharId)
    .sort((a, b) => b.stats.command - a.stats.command || a.id.localeCompare(b.id));
  if (allyOfficers[0]) return allyOfficers[0];
  const leader = allyOrg.leaderId ? state.characters[allyOrg.leaderId] : undefined;
  if (leader && leader.alive && leader.id !== state.playerCharId) {
    return leader;
  }
  return null;
}

function findCourtStagingLocation(
  state: WorldState,
  allyOrg: Organization,
  targetLoc: Location
): { staging: Location; path: string[] } | null {
  const allyLocs = Object.values(state.locations)
    .filter(
      (l) =>
        l.ownerOrgId === allyOrg.id &&
        l.id !== targetLoc.id &&
        l.totalGarrison >= ALLIED_AID_COURT_MIN_GARRISON
    )
    .sort((a, b) => {
      const da = Math.hypot(a.x - targetLoc.x, a.y - targetLoc.y);
      const db = Math.hypot(b.x - targetLoc.x, b.y - targetLoc.y);
      if (Math.abs(da - db) > 1e-6) return da - db;
      return b.totalGarrison - a.totalGarrison || a.id.localeCompare(b.id);
    });

  for (const cand of allyLocs) {
    const res = pathfind(state, cand.id, targetLoc.id, "regular", state.season, allyOrg.id);
    if (res && res.path.length >= 2) {
      return { staging: cand, path: res.path.slice() };
    }
  }
  return null;
}

export function canRequestAlliedAid(
  state: WorldState,
  allyOrgId: string,
  targetLocId?: string,
  actorCharId: string = state.playerCharId
): AlliedAidCheckResult {
  const actor = state.characters[actorCharId];
  if (!actor || !actor.alive || !actor.orgId) {
    return {
      ok: false,
      costSilver: ALLIED_AID_BASE_COST,
      reasonKey: "sim:diplomacy.noOrg",
      reason: t("sim:diplomacy.noOrg"),
    };
  }
  if (isCharacterImprisoned(state, actor.id)) {
    return {
      ok: false,
      costSilver: ALLIED_AID_BASE_COST,
      reasonKey: "sim:time.imprisonActionLocked",
      reason: t("sim:time.imprisonActionLocked"),
    };
  }
  const myOrg = state.organizations[actor.orgId];
  const allyOrg = state.organizations[allyOrgId];
  const costSilver = getAlliedAidEnvoyCost(state, actor);
  if (!myOrg || !allyOrg || myOrg.id === allyOrg.id) {
    return {
      ok: false,
      costSilver,
      reasonKey: "sim:allied_aid.reason_not_ally",
      reason: t("sim:allied_aid.reason_not_ally"),
    };
  }

  const kind = resolveAlliedAidKind(allyOrg.track);
  if (!myOrg.allies.includes(allyOrg.id)) {
    return {
      ok: false,
      kind,
      costSilver,
      reasonKey: "sim:allied_aid.reason_not_ally",
      reason: t("sim:allied_aid.reason_not_ally"),
    };
  }

  const rel = myOrg.relations[allyOrg.id] ?? 0;
  if (rel < ALLIED_AID_MIN_RELATION) {
    return {
      ok: false,
      kind,
      costSilver,
      reasonKey: "sim:allied_aid.reason_low_relation",
      reason: t("sim:allied_aid.reason_low_relation"),
    };
  }

  const availDay = state.alliedAidCooldownByOrg?.[allyOrg.id] ?? 0;
  if (state.totalDays < availDay) {
    const days = Math.max(1, availDay - state.totalDays);
    return {
      ok: false,
      kind,
      costSilver,
      reasonKey: "sim:allied_aid.reason_cooldown",
      reason: t("sim:allied_aid.reason_cooldown", { days }),
    };
  }

  if (actor.wealth < costSilver && myOrg.treasury < costSilver) {
    return {
      ok: false,
      kind,
      costSilver,
      reasonKey: "sim:allied_aid.reason_no_funds",
      reason: t("sim:allied_aid.reason_no_funds"),
    };
  }

  if (
    allyOrg.track === "merchant" &&
    (allyOrg.treasury < ALLIED_AID_MERCHANT_SILVER ||
      allyOrg.granary < ALLIED_AID_MERCHANT_GRAIN)
  ) {
    return {
      ok: false,
      kind,
      costSilver,
      reasonKey: "sim:allied_aid.reason_no_funds",
      reason: t("sim:allied_aid.reason_no_funds"),
    };
  }

  if (targetLocId !== undefined) {
    const targetLoc = state.locations[targetLocId];
    if (!targetLoc || !isTargetValidForTrack(myOrg, allyOrg, targetLoc)) {
      return {
        ok: false,
        kind,
        costSilver,
        reasonKey: "sim:allied_aid.reason_invalid_target",
        reason: t("sim:allied_aid.reason_invalid_target"),
      };
    }
    if (
      allyOrg.track === "court" &&
      (!findAliveAllyCommander(state, allyOrg) ||
        !findCourtStagingLocation(state, allyOrg, targetLoc))
    ) {
      return {
        ok: false,
        kind,
        costSilver,
        reasonKey: "sim:allied_aid.reason_no_garrison",
        reason: t("sim:allied_aid.reason_no_garrison"),
      };
    }
  }

  return { ok: true, kind, costSilver };
}

/**
 * 4-track resource-conserving allied aid:
 * - court_expedition: draws 38% real troops from a nearby ally city (>= 1600 garrison) and dispatches a marching army squad
 * - sect_strike: erodes enemy garrison & order by 18% and wounds enemy governor
 * - merchant_warchest: transfers exact 500 silver + 800 grain from ally coffers to frontline & imposes 60-day enemy embargo
 * - outlaw_sabotage: burns 28% enemy granary and drops order by -18
 */
export function requestAlliedAid(
  state: WorldState,
  allyOrgId: string,
  targetLocId: string,
  actorCharId: string = state.playerCharId
): AlliedAidResult {
  const check = canRequestAlliedAid(state, allyOrgId, targetLocId, actorCharId);
  if (!check.ok) {
    return {
      ok: false,
      kind: check.kind,
      reasonKey: check.reasonKey,
      message: check.reason ?? "",
    };
  }

  const actor = state.characters[actorCharId]!;
  const myOrg = state.organizations[actor.orgId!]!;
  const allyOrg = state.organizations[allyOrgId]!;
  const targetLoc = state.locations[targetLocId]!;
  const kind = check.kind!;

  state.alliedAidCooldownByOrg = state.alliedAidCooldownByOrg ?? {};

  if (kind === "court_expedition") {
    const commander = findAliveAllyCommander(state, allyOrg);
    const staged = commander ? findCourtStagingLocation(state, allyOrg, targetLoc) : null;
    if (!commander || !staged) {
      return {
        ok: false,
        kind,
        reasonKey: "sim:allied_aid.reason_no_garrison",
        message: t("sim:allied_aid.reason_no_garrison"),
      };
    }
    const { staging, path } = staged;
    const sentStacks: TroopStack[] = [];
    let totalDrawn = 0;

    const troopKeys = (Object.keys(staging.garrisonTroops) as TroopType[]).sort();
    for (const tType of troopKeys) {
      const avail = Math.max(0, Math.round(staging.garrisonTroops[tType] ?? 0));
      if (avail <= 0) continue;
      const take = Math.floor(avail * ALLIED_AID_COURT_DRAW_RATIO);
      if (take > 0) {
        staging.garrisonTroops[tType] = avail - take;
        sentStacks.push({ type: tType, count: take, morale: 88 });
        totalDrawn += take;
      }
    }
    if (totalDrawn === 0 && staging.totalGarrison >= ALLIED_AID_COURT_MIN_GARRISON) {
      totalDrawn = Math.floor(staging.totalGarrison * ALLIED_AID_COURT_DRAW_RATIO);
      sentStacks.push({ type: "sword_shield", count: totalDrawn, morale: 88 });
      const remaining = Math.max(0, staging.totalGarrison - totalDrawn);
      staging.garrisonTroops = remaining > 0 ? { sword_shield: remaining } : {};
    }
    if (totalDrawn <= 0) {
      return {
        ok: false,
        kind,
        reasonKey: "sim:allied_aid.reason_no_garrison",
        message: t("sim:allied_aid.reason_no_garrison"),
      };
    }

    // Strict troop conservation: deduct exact drawn amount from staging location
    staging.totalGarrison = Math.max(0, staging.totalGarrison - totalDrawn);
    deductAidCost(actor, myOrg, check.costSilver);
    state.alliedAidCooldownByOrg[allyOrg.id] = state.totalDays + ALLIED_AID_COOLDOWN_DAYS;

    const commanderId = commander.id;

    let seq = Object.keys(state.squads).length + 1;
    let sqId = `sq_ally_aid_${state.totalDays}_${seq}`;
    while (state.squads[sqId]) {
      seq += 1;
      sqId = `sq_ally_aid_${state.totalDays}_${seq}`;
    }

    const isReinforce = targetLoc.ownerOrgId === myOrg.id;
    if (!isReinforce && targetLoc.ownerOrgId && targetLoc.ownerOrgId !== allyOrg.id) {
      const enemyOrg = state.organizations[targetLoc.ownerOrgId];
      if (enemyOrg && !allyOrg.atWarWith.includes(enemyOrg.id)) {
        addUnique(allyOrg.atWarWith, enemyOrg.id);
        addUnique(enemyOrg.atWarWith, allyOrg.id);
        syncRelation(allyOrg, enemyOrg, Math.min(-35, (allyOrg.relations[enemyOrg.id] ?? 0) - 20));
      }
    }

    state.squads[sqId] = {
      id: sqId,
      name: t("sim:agentAi.armySquadName", { org: allyOrg.name }),
      ownerCharId: commanderId,
      orgId: allyOrg.id,
      kind: "army",
      mode: "regular",
      path,
      edgeIndex: 0,
      edgeProgress: 0,
      pos: { x: staging.x, y: staging.y },
      destinationId: targetLoc.id,
      troops: sentStacks,
      intent: isReinforce ? "reinforce" : "raid",
    };

    const msg = t("sim:allied_aid.court_expedition", {
      ally: allyOrg.name,
      troops: totalDrawn,
      city: targetLoc.name,
    });
    appendChronicle(state, msg);
    return {
      ok: true,
      kind,
      summaryKey: "sim:allied_aid.court_expedition",
      message: msg,
      troopsDispatched: totalDrawn,
      squadId: sqId,
    };
  }

  if (kind === "sect_strike") {
    deductAidCost(actor, myOrg, check.costSilver);
    state.alliedAidCooldownByOrg[allyOrg.id] = state.totalDays + ALLIED_AID_COOLDOWN_DAYS;

    // Erode garrison & city order by 18%
    let nextTotal = 0;
    const troopKeys = Object.keys(targetLoc.garrisonTroops) as TroopType[];
    if (troopKeys.length > 0) {
      for (const k of troopKeys) {
        const cur = Math.max(0, Math.round(targetLoc.garrisonTroops[k] ?? 0));
        const loss = Math.floor(cur * ALLIED_AID_SECT_STRIKE_RATIO);
        const rem = Math.max(0, cur - loss);
        targetLoc.garrisonTroops[k] = rem;
        nextTotal += rem;
      }
      targetLoc.totalGarrison = nextTotal;
    } else {
      targetLoc.totalGarrison = Math.max(
        0,
        targetLoc.totalGarrison - Math.floor(targetLoc.totalGarrison * ALLIED_AID_SECT_STRIKE_RATIO)
      );
    }
    const orderDrop = Math.max(8, Math.round(targetLoc.order * ALLIED_AID_SECT_STRIKE_RATIO));
    targetLoc.order = clamp(targetLoc.order - orderDrop, 5, 100);

    // Wound defending commander (if alive & not player)
    const ruler = targetLoc.rulerCharId ? state.characters[targetLoc.rulerCharId] : undefined;
    if (ruler && ruler.alive && ruler.id !== state.playerCharId) {
      const dmg = Math.max(20, Math.round(ruler.maxHealth * 0.25));
      ruler.health = clamp(ruler.health - dmg, 10, ruler.maxHealth);
    }

    // If a live battle is underway at targetLoc, erode defender morale by 18% as well
    if (state.pendingBattle && state.pendingBattle.locationId === targetLoc.id) {
      state.pendingBattle.defenderMorale = clamp(
        Math.round(state.pendingBattle.defenderMorale * (1 - ALLIED_AID_SECT_STRIKE_RATIO)),
        10,
        100
      );
    }

    const msg = t("sim:allied_aid.sect_strike", {
      ally: allyOrg.name,
      city: targetLoc.name,
    });
    appendChronicle(state, msg);
    return {
      ok: true,
      kind,
      summaryKey: "sim:allied_aid.sect_strike",
      message: msg,
    };
  }

  if (kind === "merchant_warchest") {
    // Re-verify ally coffers before transfer (zero money printing)
    if (
      allyOrg.treasury < ALLIED_AID_MERCHANT_SILVER ||
      allyOrg.granary < ALLIED_AID_MERCHANT_GRAIN
    ) {
      return {
        ok: false,
        kind,
        reasonKey: "sim:allied_aid.reason_no_funds",
        message: t("sim:allied_aid.reason_no_funds"),
      };
    }

    // Determine frontline destination (owned targetLoc -> direct; enemy targetLoc -> our HQ/front city or org coffers)
    const frontLoc =
      targetLoc.ownerOrgId === myOrg.id
        ? targetLoc
        : (state.locations[myOrg.hqLocationId]?.ownerOrgId === myOrg.id
            ? state.locations[myOrg.hqLocationId]
            : Object.values(state.locations)
                .filter((l) => l.ownerOrgId === myOrg.id)
                .sort((a, b) => b.totalGarrison - a.totalGarrison || a.id.localeCompare(b.id))[0]);

    const destSilver = frontLoc ? frontLoc.treasury : myOrg.treasury;
    const destGrain = frontLoc ? frontLoc.granary : myOrg.granary;
    const silverAmt = Math.min(
      ALLIED_AID_MERCHANT_SILVER,
      Math.max(0, MAX_TREASURY_CAP - destSilver)
    );
    const grainAmt = Math.min(
      ALLIED_AID_MERCHANT_GRAIN,
      Math.max(0, MAX_GRANARY_CAP - destGrain)
    );

    if (silverAmt < ALLIED_AID_MERCHANT_SILVER || grainAmt < ALLIED_AID_MERCHANT_GRAIN) {
      // Strictly conserve exact amounts even near caps
      allyOrg.treasury -= silverAmt;
      allyOrg.granary -= grainAmt;
    } else {
      allyOrg.treasury -= ALLIED_AID_MERCHANT_SILVER;
      allyOrg.granary -= ALLIED_AID_MERCHANT_GRAIN;
    }

    if (frontLoc) {
      frontLoc.treasury += silverAmt;
      frontLoc.granary += grainAmt;
    } else {
      myOrg.treasury += silverAmt;
      myOrg.granary += grainAmt;
    }

    // Deduct envoy fee after verifying conservation
    deductAidCost(actor, myOrg, check.costSilver);
    state.alliedAidCooldownByOrg[allyOrg.id] = state.totalDays + ALLIED_AID_COOLDOWN_DAYS;

    // Impose 60-day trade embargo on enemy org
    let enemyOrgId: string | null = null;
    if (
      targetLoc.ownerOrgId &&
      targetLoc.ownerOrgId !== myOrg.id &&
      targetLoc.ownerOrgId !== allyOrg.id
    ) {
      enemyOrgId = targetLoc.ownerOrgId;
    } else if (myOrg.atWarWith.length > 0) {
      enemyOrgId =
        myOrg.atWarWith.find((id) => id !== allyOrg.id && Boolean(state.organizations[id])) ?? null;
    } else if (
      state.activeCoalition &&
      state.activeCoalition.targetHegemonOrgId !== myOrg.id &&
      state.activeCoalition.targetHegemonOrgId !== allyOrg.id
    ) {
      enemyOrgId = state.activeCoalition.targetHegemonOrgId;
    }

    if (enemyOrgId && state.organizations[enemyOrgId]) {
      const enemyOrg = state.organizations[enemyOrgId]!;
      enemyOrg.embargoedBy = enemyOrg.embargoedBy ?? {};
      enemyOrg.embargoedBy[allyOrg.id] = Math.max(
        enemyOrg.embargoedBy[allyOrg.id] ?? 0,
        state.totalDays + ALLIED_AID_MERCHANT_EMBARGO_DAYS
      );
    }

    const msg = t("sim:allied_aid.merchant_warchest", {
      ally: allyOrg.name,
      silver: silverAmt,
      grain: grainAmt,
    });
    appendChronicle(state, msg);
    return {
      ok: true,
      kind,
      summaryKey: "sim:allied_aid.merchant_warchest",
      message: msg,
      silverTransferred: silverAmt,
      grainTransferred: grainAmt,
    };
  }

  // outlaw_sabotage
  deductAidCost(actor, myOrg, check.costSilver);
  state.alliedAidCooldownByOrg[allyOrg.id] = state.totalDays + ALLIED_AID_COOLDOWN_DAYS;

  const burnedGrain = Math.floor(targetLoc.granary * ALLIED_AID_OUTLAW_GRANARY_BURN_RATIO);
  targetLoc.granary = Math.max(0, targetLoc.granary - burnedGrain);
  targetLoc.order = clamp(targetLoc.order - ALLIED_AID_OUTLAW_ORDER_DROP, 5, 100);

  const msg = t("sim:allied_aid.outlaw_sabotage", {
    ally: allyOrg.name,
    city: targetLoc.name,
  });
  appendChronicle(state, msg);
  return {
    ok: true,
    kind,
    summaryKey: "sim:allied_aid.outlaw_sabotage",
    message: msg,
  };
}

function makeDiscordPairKey(orgAId: string, orgBId: string): string {
  return orgAId < orgBId ? `${orgAId}|${orgBId}` : `${orgBId}|${orgAId}`;
}

export function canSowDiscord(
  state: WorldState,
  orgAId: string,
  orgBId: string,
  actorCharId: string = state.playerCharId
): SowDiscordCheckResult {
  const actor = state.characters[actorCharId];
  if (!actor || !actor.alive) {
    return {
      ok: false,
      costSilver: SOW_DISCORD_SILVER_COST,
      costEnergy: SOW_DISCORD_ENERGY_COST,
      reasonKey: "sim:sow_discord.reason_invalid_pair",
      reason: t("sim:sow_discord.reason_invalid_pair"),
    };
  }
  if (isCharacterImprisoned(state, actor.id)) {
    return {
      ok: false,
      costSilver: SOW_DISCORD_SILVER_COST,
      costEnergy: SOW_DISCORD_ENERGY_COST,
      reasonKey: "sim:time.imprisonActionLocked",
      reason: t("sim:time.imprisonActionLocked"),
    };
  }

  const orgA = state.organizations[orgAId];
  const orgB = state.organizations[orgBId];
  if (
    !orgA ||
    !orgB ||
    orgA.id === orgB.id ||
    orgA.id === actor.orgId ||
    orgB.id === actor.orgId ||
    !isOrgActive(state, orgA) ||
    !isOrgActive(state, orgB)
  ) {
    return {
      ok: false,
      costSilver: SOW_DISCORD_SILVER_COST,
      costEnergy: SOW_DISCORD_ENERGY_COST,
      reasonKey: "sim:sow_discord.reason_invalid_pair",
      reason: t("sim:sow_discord.reason_invalid_pair"),
    };
  }

  const pairKey = makeDiscordPairKey(orgA.id, orgB.id);
  const availDay = state.sowDiscordCooldownByPair?.[pairKey] ?? 0;
  if (state.totalDays < availDay) {
    return {
      ok: false,
      costSilver: SOW_DISCORD_SILVER_COST,
      costEnergy: SOW_DISCORD_ENERGY_COST,
      reasonKey: "sim:sow_discord.reason_cooldown",
      reason: t("sim:sow_discord.reason_cooldown"),
    };
  }

  if (actor.wealth < SOW_DISCORD_SILVER_COST || actor.health <= SOW_DISCORD_ENERGY_COST) {
    return {
      ok: false,
      costSilver: SOW_DISCORD_SILVER_COST,
      costEnergy: SOW_DISCORD_ENERGY_COST,
      reasonKey: "sim:sow_discord.reason_no_funds",
      reason: t("sim:sow_discord.reason_no_funds", {
        silver: SOW_DISCORD_SILVER_COST,
        energy: SOW_DISCORD_ENERGY_COST,
      }),
    };
  }

  return {
    ok: true,
    costSilver: SOW_DISCORD_SILVER_COST,
    costEnergy: SOW_DISCORD_ENERGY_COST,
  };
}

/**
 * Diplomatic intrigue: sow discord between two rival/allied organizations.
 * Costs 260 silver + 10 energy with 21-day per-pair cooldown.
 * Success lowers mutual relation by -28, breaks alliances if < 35, and peels coalition members
 * (dissolving the coalition with 120d cooldown if fewer than 2 members remain).
 */
export function sowDiscordBetweenOrgs(
  state: WorldState,
  orgAId: string,
  orgBId: string,
  actorCharId: string = state.playerCharId,
  rng?: DeterministicRNG
): SowDiscordResult {
  const check = canSowDiscord(state, orgAId, orgBId, actorCharId);
  if (!check.ok) {
    return {
      ok: false,
      succeeded: false,
      allianceBroken: false,
      peeledFromCoalition: false,
      reasonKey: check.reasonKey,
      message: check.reason ?? "",
    };
  }

  const actor = state.characters[actorCharId]!;
  const orgA = state.organizations[orgAId]!;
  const orgB = state.organizations[orgBId]!;

  actor.wealth = Math.max(0, actor.wealth - SOW_DISCORD_SILVER_COST);
  actor.health = Math.max(1, actor.health - SOW_DISCORD_ENERGY_COST);
  state.sowDiscordCooldownByPair = state.sowDiscordCooldownByPair ?? {};
  state.sowDiscordCooldownByPair[makeDiscordPairKey(orgA.id, orgB.id)] =
    state.totalDays + SOW_DISCORD_COOLDOWN_DAYS;

  const effStats = getEffectiveStats(state, actor);
  const effArts = getEffectiveArts(state, actor);
  const leaderA = orgA.leaderId ? state.characters[orgA.leaderId] : undefined;
  const leaderB = orgB.leaderId ? state.characters[orgB.leaderId] : undefined;
  const targetIntellect =
    ((leaderA?.stats.intellect ?? 55) + (leaderB?.stats.intellect ?? 55)) / 2;

  const successChance = clamp(
    0.45 + (effStats.intellect - targetIntellect) * 0.008 + (effArts.rhetoric - 1) * 0.07,
    0.25,
    0.82
  );

  const activeRng =
    rng instanceof DeterministicRNG ? rng : new DeterministicRNG(state.rngState);
  const roll = activeRng.next();
  state.rngState = activeRng.getState();

  if (roll >= successChance) {
    if (actor.orgId && state.organizations[actor.orgId]) {
      const myOrg = state.organizations[actor.orgId]!;
      syncRelation(myOrg, orgA, (myOrg.relations[orgA.id] ?? 0) - 10);
      syncRelation(myOrg, orgB, (myOrg.relations[orgB.id] ?? 0) - 10);
    }
    const failMsg = t("sim:sow_discord.fail_exposed", {
      orgA: orgA.name,
      orgB: orgB.name,
    });
    appendChronicle(state, failMsg);
    return {
      ok: true,
      succeeded: false,
      allianceBroken: false,
      peeledFromCoalition: false,
      message: failMsg,
    };
  }

  // Scheme succeeded
  const nextRel = syncRelation(
    orgA,
    orgB,
    (orgA.relations[orgB.id] ?? 0) - SOW_DISCORD_RELATION_DROP
  );

  let allianceBroken = false;
  if (
    (orgA.allies.includes(orgB.id) || orgB.allies.includes(orgA.id)) &&
    nextRel < SOW_DISCORD_BREAK_ALLY_THRESHOLD
  ) {
    removeFromList(orgA.allies, orgB.id);
    removeFromList(orgB.allies, orgA.id);
    allianceBroken = true;
  }

  let peeledFromCoalition = false;
  const pact = state.activeCoalition;
  if (pact) {
    const aIn = pact.memberOrgIds.includes(orgA.id);
    const bIn = pact.memberOrgIds.includes(orgB.id);
    if (aIn || bIn) {
      // If both are coalition members, peel the non-leader (prefer orgB if neither is leader)
      const toPeelId =
        aIn && bIn
          ? pact.leaderOrgId === orgA.id
            ? orgB.id
            : pact.leaderOrgId === orgB.id
            ? orgA.id
            : orgB.id
          : aIn
          ? orgA.id
          : orgB.id;
      const peelRes = peelOrgFromCoalition(state, toPeelId);
      peeledFromCoalition = peelRes.peeled;
    }
  }

  const msg = peeledFromCoalition
    ? t("sim:sow_discord.success_peeled_coalition", { orgA: orgA.name, orgB: orgB.name })
    : allianceBroken
    ? t("sim:sow_discord.success_broke_ally", { orgA: orgA.name, orgB: orgB.name })
    : t("sim:sow_discord.success_damaged", { orgA: orgA.name, orgB: orgB.name });
  appendChronicle(state, msg);

  return {
    ok: true,
    succeeded: true,
    allianceBroken,
    peeledFromCoalition,
    message: msg,
  };
}

/**
 * Annual debut of 1-2 young high-potential prodigies (age 17-22) every Month 1
 * when total alive characters < 164 (preserving safety buffer under MAX_ALIVE_NPCS = 180).
 * Strictly guards RNG: returns 0 without consuming RNG if any precondition is unmet.
 */
export function debutAnnualRisingProdigies(
  state: WorldState,
  rng: DeterministicRNG
): number {
  if (state.month !== 1) return 0;
  if ((state.lastAnnualProdigyYear ?? 0) >= state.year) return 0;

  let aliveCount = 0;
  for (const ch of Object.values(state.characters)) {
    if (ch.alive) aliveCount += 1;
  }
  if (aliveCount >= ANNUAL_PRODIGY_ALIVE_THRESHOLD) return 0;

  const locIds = Object.keys(state.locations).sort();
  if (locIds.length === 0) return 0;

  state.lastAnnualProdigyYear = state.year;

  const capacity = ANNUAL_PRODIGY_ALIVE_THRESHOLD - aliveCount;
  const desired = capacity >= 6 && rng.next() < 0.5 ? 2 : 1;
  const spawnCount = Math.min(desired, capacity);

  const tracks: TrackId[] = ["court", "sect", "merchant", "outlaw"];
  const orgList = Object.values(state.organizations).sort((a, b) =>
    a.id.localeCompare(b.id)
  );
  const nonRuinedLocs = locIds
    .map((id) => state.locations[id]!)
    .filter((l) => isNonRuinedLocation(l));
  const locPool = nonRuinedLocs.length > 0 ? nonRuinedLocs : locIds.map((id) => state.locations[id]!);

  const surnames = getNamePool("sim:agentAi.nameSurnames");
  const compoundSurnames = getNamePool("sim:agentAi.nameCompoundSurnames");
  const givenFirst = getNamePool("sim:agentAi.nameGivenFirst");
  const givenSecond = getNamePool("sim:agentAi.nameGivenSecond");
  const cardKeys = Object.keys(state.martialCards).sort();
  const innerKeys = Object.keys(state.innerArts).sort();

  const outfitByTrack: Record<TrackId, string> = {
    court: "court_general",
    sect: "sect_robe",
    merchant: "merchant_silk",
    outlaw: "outlaw_cloak",
  };

  let spawned = 0;
  for (let i = 0; i < spawnCount; i++) {
    const track = tracks[(state.year + i) % tracks.length]!;
    const activeTrackOrgs = orgList.filter(
      (o) =>
        o.track === track &&
        (o.track !== "court" ||
          Object.values(state.locations).some((l) => l.ownerOrgId === o.id))
    );
    const isWanderer = activeTrackOrgs.length === 0 || rng.next() < 0.25;
    const org = isWanderer ? undefined : rng.pick(activeTrackOrgs);
    const spawnLoc =
      (org && state.locations[org.hqLocationId]) ??
      rng.pick(locPool) ??
      state.locations[locIds[0]!]!;

    let seq = Object.keys(state.characters).length + 1;
    let charId = `char_gen_prodigy_${state.year}_${seq}`;
    while (state.characters[charId]) {
      seq += 1;
      charId = `char_gen_prodigy_${state.year}_${seq}`;
    }

    const useCompound = compoundSurnames.length > 0 && rng.next() < 0.16;
    const surnameIdx = useCompound
      ? surnames.length + Math.floor(rng.next() * compoundSurnames.length)
      : surnames.length > 0
      ? Math.floor(rng.next() * surnames.length)
      : 0;
    const g1Idx = givenFirst.length > 0 ? Math.floor(rng.next() * givenFirst.length) : 0;
    const g2Idx = givenSecond.length > 0 ? Math.floor(rng.next() * givenSecond.length) : 0;
    const givenIdx =
      rng.next() < (useCompound ? 0.45 : 0.72)
        ? givenSecond.length + g1Idx * Math.max(1, givenSecond.length) + g2Idx
        : g2Idx;
    const generatedNameIndices = { surnameIdx, givenIdx };
    const { name, surname } = resolveProceduralNpcName(generatedNameIndices);
    const gender: "male" | "female" = rng.next() < 0.35 ? "female" : "male";
    const age = rng.int(17, 22);

    const baseStat = 60 + rng.int(0, 18);
    const pickedCards: string[] = [];
    for (let cIdx = 0; cIdx < Math.min(4, cardKeys.length); cIdx++) {
      const c = rng.pick(cardKeys);
      if (c && !pickedCards.includes(c)) pickedCards.push(c);
    }
    const pickedInner = rng.pick(innerKeys);

    const prodigy: Character = {
      id: charId,
      name,
      ...(surname ? { surname } : {}),
      generatedNameIndices,
      title: org
        ? t("sim:agentAi.npcTitleWithOrg", { org: org.name })
        : t("sim:agentAi.npcTitleWanderer"),
      gender,
      age,
      health: 100,
      maxHealth: 100,
      alive: true,
      isCore: false,
      bio: t("sim:agentAi.npcBio", {
        loc: spawnLoc.name,
        role: t(`sim:agentAi.npcTrackRole.${track}`),
      }),
      stats: {
        martial: clamp(baseStat + (track === "sect" || track === "outlaw" ? 16 : 2), 45, 94),
        command: clamp(baseStat + (track === "court" ? 15 : 0), 40, 93),
        intellect: clamp(baseStat + (track === "court" || track === "merchant" ? 14 : 2), 45, 94),
        politics: clamp(baseStat + (track === "court" ? 14 : -2), 40, 92),
        charm: clamp(baseStat + (track === "merchant" ? 14 : rng.int(0, 10)), 45, 93),
      },
      arts: {
        combat: clamp(track === "sect" ? rng.int(3, 4) : rng.int(1, 3), 1, 5),
        tactics: clamp(track === "court" ? rng.int(3, 4) : rng.int(1, 3), 1, 5),
        commerce: clamp(track === "merchant" ? rng.int(3, 4) : rng.int(1, 2), 1, 5),
        governance: clamp(track === "court" ? rng.int(2, 4) : 1, 1, 5),
        rhetoric: clamp(track === "court" || track === "merchant" ? rng.int(2, 4) : rng.int(1, 3), 1, 5),
        stealth: clamp(track === "outlaw" ? rng.int(3, 4) : rng.int(1, 2), 1, 5),
      },
      traits: [],
      personality: {
        kingly: rng.int(25, 85),
        hegemon: rng.int(20, 80),
        righteous: rng.int(30, 90),
        greedy: rng.int(15, 75),
        martial: rng.int(35, 90),
        cautious: rng.int(25, 80),
        vengeful: rng.int(20, 75),
      },
      wealth: rng.int(240, 750),
      treasures: [],
      innerArts: pickedInner ? [pickedInner] : [],
      martialCards: pickedCards,
      track,
      orgId: org?.id ?? null,
      rank: org ? 1 : 0,
      concurrentTitles: [],
      locationId: spawnLoc.id,
      homeLocationId: spawnLoc.id,
      portraitGene: {
        faceShape: rng.int(0, 3),
        eyeStyle: rng.int(0, 4),
        browStyle: rng.int(0, 4),
        noseStyle: rng.int(0, 3),
        mouthStyle: rng.int(0, 3),
        hairStyle: rng.int(0, 6),
        beardStyle: 0,
        skinTone: rng.int(0, 3),
        hairColor: rng.int(0, 2),
        outfitStyle: outfitByTrack[track],
      },
      affinityToPlayer: rng.int(0, 18),
      fame: rng.int(110, 210),
      infamy: track === "outlaw" ? rng.int(25, 95) : 0,
      merit: 0,
      swornSiblings: [],
      heirIds: [],
      discipleIds: [],
      masterId: null,
    };

    state.characters[prodigy.id] = prodigy;
    spawned += 1;

    const text = t("sim:prodigy.gazette_debut", {
      name: prodigy.name,
      age: prodigy.age,
      city: spawnLoc.name,
    });
    state.gazette.push({
      id: `gaz_prodigy_${state.year}_${state.totalDays}_${state.gazette.length + 1}`,
      year: state.year,
      month: state.month,
      day: state.day,
      regionId: spawnLoc.regionId,
      locationId: spawnLoc.id,
      category: track === "court" ? "politics" : track === "merchant" ? "economy" : "jianghu",
      templateKey: "prodigy.debut",
      params: { name: prodigy.name, age: prodigy.age, city: spawnLoc.name },
      text,
    });
  }

  return spawned;
}
