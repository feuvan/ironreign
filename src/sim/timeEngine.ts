// Semi-realtime tick engine, seasonal rules, dual pathfinding, Squad spatial movement &
// proximity interception, and M1 City Scroll actions.
// Zero imports from React, DOM, Canvas, WebGL, Audio, or MyGo IPC.

import { t } from "../i18n/core";
import {
  addSideCharacterMerit,
  openCouncil,
  recordCouncilMissionProgress,
} from "./career";
import { getBalanceConfig } from "./balanceConfig";
import {
  appendChronicle,
  awardCharacterArtXp,
  getActiveCompanions,
  getEffectiveArts,
  getEffectiveStats,
  getTrainingStatGainChance,
  getTravelSpeedMultiplier,
  hasRankAuthority,
} from "./characterStats";
import {
  getAccoladeModifiers,
  getFactionOfficeModifiers,
  resolveEffectiveFactionOfficeId,
} from "./dayinCanon";
import {
  hasVerticalKinOrMentorBond,
  isSwornSiblingPair,
  renderInterpersonalGreeting,
} from "./honorifics";
import { evaluateEligibleEvents, pickWeightedEventCandidate, startEvent } from "./interpreter/vm";
import {
  VOUCHER_UNITS_PER_SLIP,
  applyMarketTradePriceImpact,
  isSaltOrTeaGood,
  settleBlackIronBountiesAtLocation,
} from "./economy";
import { defaultNarrativeProvider } from "./narrative";
import {
  evaluateMonthlyConfidantCrisisAid,
  onNemesisDuelDefeat,
  onNemesisInterceptionAvoided,
  processMonthlyNemesisEvolutionAndPursuit,
  processNemesisSquadArrivals,
} from "./nemesis";
import { resolveSeasonForMonth } from "./packLoader";
import { DeterministicRNG } from "./rng";
import {
  DEFAULT_IMPRISONMENT_DAYS,
  getActionDay,
  getCharacterJailbreakBonus,
  hasDailyFlag,
  isCharacterImprisoned,
  nextMonotonicMemoryId,
  pushSimNotice,
  setActionDay,
  setCharacterImprisoned,
  setDailyFlag,
} from "./stateStore";

export { isCharacterImprisoned };
import type {
  Character,
  CharacterArts,
  CharacterStats,
  FactionOfficeId,
  GazetteEntry,
  LiteraryGatheringTheme,
  Location,
  MovementMode,
  NarrativeProvider,
  Organization,
  RoadEdge,
  Season,
  SimHooks,
  Squad,
  TrailEdge,
  TroopType,
  WorldState,
} from "./types";

export interface PathGraph {
  locations: Record<string, Location>;
  roads: RoadEdge[];
  trails: TrailEdge[];
  organizations?: Record<string, Organization>;
}

export interface PathfindResult {
  path: string[];
  totalDistance: number;
  usedWinterIce: boolean;
  usedTrail: boolean;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function getDaysPerSecond(speed: WorldState["speed"]): number {
  switch (speed) {
    case "paused":
      return 0;
    case "1x":
      return 1;
    case "2x":
      return 2;
    case "4x":
      return 4;
  }
}

export function getMovementSpeedMultiplier(state: WorldState): number {
  if (state.season === "summer") {
    return state.seasonalParams.summer.movementMultiplier;
  }
  return 1.0;
}

export function isSquadActivelyTraveling(squad: Squad | undefined | null): boolean {
  return Boolean(squad && squad.path.length >= 2 && squad.edgeIndex < squad.path.length - 1);
}

function getOrgOfficeTimeModifier(
  state: WorldState,
  orgId: string | null | undefined,
  actor: Character | undefined,
  field: "caravanSpeedBonusPct" | "recruitCostReductionPct" | "manualStudyXpBonusPct"
): number {
  let best = 0;
  const actorOfficeId = resolveEffectiveFactionOfficeId(state, actor);
  if (actorOfficeId) {
    best = Math.max(best, getFactionOfficeModifiers(actorOfficeId)[field]);
  }
  const effectiveOrgId = orgId ?? actor?.orgId ?? null;
  const org = effectiveOrgId ? state.organizations[effectiveOrgId] : undefined;
  if (org?.officeHolders) {
    for (const [officeId, holderId] of Object.entries(org.officeHolders)) {
      if (!holderId) continue;
      const holder = state.characters[holderId];
      if (holder && holder.alive && holder.orgId === org.id && holder.id !== org.leaderId) {
        best = Math.max(best, getFactionOfficeModifiers(officeId as FactionOfficeId)[field]);
      }
    }
  }
  return best;
}

export function getCharacterDailyTravelSpeed(
  state: WorldState,
  actor: Character | undefined,
  mode: MovementMode,
  squadKind?: Squad["kind"],
  speedMultiplier = 1
): number {
  const seasonMult = getMovementSpeedMultiplier(state);
  const steedMult = getTravelSpeedMultiplier(state, actor);
  const effectiveKind: Squad["kind"] =
    squadKind ??
    (actor?.track === "merchant"
      ? "caravan"
      : actor?.track === "sect" || actor?.track === "outlaw"
      ? "martial"
      : "army");
  const baseSpeed =
    mode === "martial" || effectiveKind === "martial" || effectiveKind === "assassin"
      ? 45
      : effectiveKind === "caravan"
      ? 34
      : 28;
  const caravanOfficeSpeedBonus =
    effectiveKind === "caravan"
      ? getOrgOfficeTimeModifier(state, actor?.orgId, actor, "caravanSpeedBonusPct")
      : 0;
  return Math.max(
    1,
    baseSpeed * seasonMult * steedMult * speedMultiplier * (1 + caravanOfficeSpeedBonus)
  );
}

export function getPlayerDailyTravelSpeed(
  state: WorldState,
  overrideMode?: MovementMode
): number {
  const player = state.characters[state.playerCharId];
  const squad = state.squads[state.playerSquadId];
  const mode = overrideMode ?? squad?.mode ?? "regular";
  return getCharacterDailyTravelSpeed(
    state,
    player,
    mode,
    squad?.kind,
    squad?.speedMultiplier ?? 1
  );
}

export function getFireSpreadMultiplier(state: WorldState): number {
  if (state.season === "summer") {
    return state.seasonalParams.summer.fireSpreadMultiplier;
  }
  return 1.0;
}

export function getArmyUpkeepMultiplier(state: WorldState): number {
  if (state.season === "winter") {
    return state.seasonalParams.winter.upkeepMultiplier;
  }
  return 1.0;
}

export function getAiExpeditionWeight(state: WorldState): number {
  if (state.season === "autumn") {
    return state.seasonalParams.autumn.aiExpeditionWeight;
  }
  return 1.0;
}

export function getCharacterPassAccessOrgIds(
  state: WorldState,
  charId: string | undefined
): string[] {
  const ch = charId ? state.characters[charId] : undefined;
  if (!ch) return [];
  const ids = new Set<string>();
  if (ch.orgId) ids.add(ch.orgId);
  const primaryOrg = ch.orgId ? state.organizations[ch.orgId] : undefined;
  const primaryIsMilitaryBelligerent =
    primaryOrg?.track === "court" || primaryOrg?.track === "outlaw";
  for (const title of ch.concurrentTitles) {
    if (!title.orgId) continue;
    const titleOrg = state.organizations[title.orgId];
    const atWarWithPrimary = Boolean(
      ch.orgId &&
        primaryIsMilitaryBelligerent &&
        (primaryOrg?.atWarWith.includes(title.orgId) ||
          titleOrg?.atWarWith.includes(ch.orgId))
    );
    if (
      !atWarWithPrimary &&
      (!title.permits || title.permits.length === 0 || title.permits.includes("pass_access"))
    ) {
      ids.add(title.orgId);
    }
  }
  return Array.from(ids);
}

function isOrgAllowedForPass(
  graph: PathGraph,
  passOwnerOrgId: string,
  orgId: string,
  allowUnalliedPass: boolean
): boolean {
  if (passOwnerOrgId === orgId) return true;
  const orgs = graph.organizations;
  if (!orgs) {
    return allowUnalliedPass;
  }
  const actorOrg = orgs[orgId];
  const passOrg = orgs[passOwnerOrgId];
  if (!actorOrg || !passOrg) {
    return false;
  }
  if (
    actorOrg.allies.includes(passOwnerOrgId) ||
    passOrg.allies.includes(orgId) ||
    (actorOrg.relations[passOwnerOrgId] ?? 0) >= 50
  ) {
    return true;
  }
  if (
    actorOrg.atWarWith.includes(passOwnerOrgId) ||
    passOrg.atWarWith.includes(orgId) ||
    (actorOrg.relations[passOwnerOrgId] ?? 0) < 0 ||
    (passOrg.relations[orgId] ?? 0) < 0
  ) {
    return false;
  }
  return allowUnalliedPass;
}

function isPassOrFerryBlocked(
  graph: PathGraph,
  loc: Location,
  actorOrgId: string | null | undefined,
  allowUnalliedPass = false,
  extraAllowedOrgIds?: Iterable<string>
): boolean {
  if (loc.type !== "pass" && loc.type !== "ferry") return false;
  if (!loc.ownerOrgId) return false;
  if (actorOrgId && graph.organizations) {
    const actorOrg = graph.organizations[actorOrgId];
    const passOrg = graph.organizations[loc.ownerOrgId];
    const actorIsMilitaryBelligerent =
      actorOrg?.track === "court" || actorOrg?.track === "outlaw";
    if (
      actorOrg &&
      passOrg &&
      actorIsMilitaryBelligerent &&
      (actorOrg.atWarWith.includes(loc.ownerOrgId) || passOrg.atWarWith.includes(actorOrgId))
    ) {
      return true;
    }
  }

  const candidateOrgIds = new Set<string>();
  if (actorOrgId) candidateOrgIds.add(actorOrgId);
  if (extraAllowedOrgIds) {
    for (const id of extraAllowedOrgIds) {
      if (id) candidateOrgIds.add(id);
    }
  }

  if (candidateOrgIds.size === 0) {
    return !allowUnalliedPass;
  }

  for (const orgId of candidateOrgIds) {
    if (isOrgAllowedForPass(graph, loc.ownerOrgId, orgId, allowUnalliedPass)) {
      return false;
    }
  }
  return true;
}

export function getTerrainTravelDistanceMultiplier(
  terrain: RoadEdge["terrain"] | TrailEdge["terrain"] | undefined,
  mode: MovementMode
): number {
  if (mode === "martial") {
    return 1.0;
  }
  switch (terrain) {
    case "plain":
      return 0.94;
    case "coast":
      return 1.0;
    case "forest":
      return 1.1;
    case "river":
      return 1.14;
    case "mountain":
      return 1.26;
    case "cliff":
      return 1.35;
    default:
      return 1.0;
  }
}

/**
 * Dual pathfinding:
 * - mode === "regular": roads only; winterIceOnly roads only in winter; blocked by hostile pass/ferry; terrain-weighted distance.
 * - mode === "martial": roads + trails; bypasses hostile pass/ferry nodes.
 */
export function pathfind(
  graph: PathGraph,
  fromId: string,
  toId: string,
  mode: MovementMode,
  season: Season,
  actorOrgId?: string | null,
  extraAllowedOrgIds?: ReadonlySet<string> | string[]
): PathfindResult | null {
  if (!graph.locations[fromId] || !graph.locations[toId]) return null;
  if (fromId === toId) {
    return { path: [fromId], totalDistance: 0, usedWinterIce: false, usedTrail: false };
  }

  interface AdjEdge {
    to: string;
    distance: number;
    isWinterIce: boolean;
    isTrail: boolean;
  }

  const adj = new Map<string, AdjEdge[]>();
  const addEdge = (from: string, edge: AdjEdge) => {
    const arr = adj.get(from) ?? [];
    arr.push(edge);
    adj.set(from, arr);
  };

  for (const r of graph.roads) {
    if (r.winterIceOnly && season !== "winter") continue;
    const effDist = Number(
      (r.distance * getTerrainTravelDistanceMultiplier(r.terrain, mode)).toFixed(2)
    );
    addEdge(r.from, {
      to: r.to,
      distance: effDist,
      isWinterIce: Boolean(r.winterIceOnly),
      isTrail: false,
    });
    addEdge(r.to, {
      to: r.from,
      distance: effDist,
      isWinterIce: Boolean(r.winterIceOnly),
      isTrail: false,
    });
  }

  if (mode === "martial") {
    for (const t of graph.trails) {
      const effDist = Number(
        (t.distance * getTerrainTravelDistanceMultiplier(t.terrain, mode)).toFixed(2)
      );
      addEdge(t.from, {
        to: t.to,
        distance: effDist,
        isWinterIce: false,
        isTrail: true,
      });
      addEdge(t.to, {
        to: t.from,
        distance: effDist,
        isWinterIce: false,
        isTrail: true,
      });
    }
  }

  // Deterministic Dijkstra
  const dist = new Map<string, number>();
  const prev = new Map<string, { node: string; isWinterIce: boolean; isTrail: boolean }>();
  const visited = new Set<string>();
  const queue: string[] = [fromId];
  dist.set(fromId, 0);

  while (queue.length > 0) {
    queue.sort((a, b) => {
      const da = dist.get(a) ?? Infinity;
      const db = dist.get(b) ?? Infinity;
      if (da !== db) return da - db;
      return a.localeCompare(b);
    });
    const cur = queue.shift()!;
    if (visited.has(cur)) continue;
    visited.add(cur);
    if (cur === toId) break;

    const curDist = dist.get(cur) ?? Infinity;
    const neighbors = (adj.get(cur) ?? []).slice().sort((a, b) => a.to.localeCompare(b.to));
    for (const edge of neighbors) {
      if (visited.has(edge.to)) continue;
      const nextLoc = graph.locations[edge.to];
      if (!nextLoc) continue;

      if (mode === "regular" && edge.to !== fromId && edge.to !== toId) {
        if (
          isPassOrFerryBlocked(
            graph,
            nextLoc,
            actorOrgId,
            false,
            extraAllowedOrgIds
          )
        ) {
          continue;
        }
      }

      const alt = curDist + edge.distance;
      if (alt < (dist.get(edge.to) ?? Infinity)) {
        dist.set(edge.to, alt);
        prev.set(edge.to, {
          node: cur,
          isWinterIce: edge.isWinterIce,
          isTrail: edge.isTrail,
        });
        queue.push(edge.to);
      }
    }
  }

  if (!dist.has(toId)) return null;

  const path: string[] = [];
  let usedWinterIce = false;
  let usedTrail = false;
  let step: string | undefined = toId;
  while (step !== undefined) {
    path.unshift(step);
    const p = prev.get(step);
    if (p) {
      if (p.isWinterIce) usedWinterIce = true;
      if (p.isTrail) usedTrail = true;
      step = p.node;
    } else {
      step = undefined;
    }
  }

  return {
    path,
    totalDistance: dist.get(toId)!,
    usedWinterIce,
    usedTrail,
  };
}

function getEdgeDistance(state: WorldState, aId: string, bId: string, mode: MovementMode): number {
  const road = state.roads.find(
    (r) =>
      ((r.from === aId && r.to === bId) || (r.from === bId && r.to === aId)) &&
      (!r.winterIceOnly || state.season === "winter")
  );
  if (road) {
    return Number((road.distance * getTerrainTravelDistanceMultiplier(road.terrain, mode)).toFixed(2));
  }
  if (mode === "martial") {
    const trail = state.trails.find(
      (t) => (t.from === aId && t.to === bId) || (t.from === bId && t.to === aId)
    );
    if (trail) {
      return Number(
        (trail.distance * getTerrainTravelDistanceMultiplier(trail.terrain, mode)).toFixed(2)
      );
    }
  }
  const la = state.locations[aId];
  const lb = state.locations[bId];
  if (!la || !lb) return 50;
  return Math.max(10, Math.hypot(lb.x - la.x, lb.y - la.y));
}

function isOnTrailEdge(state: WorldState, squad: Squad): boolean {
  if (squad.path.length < 2 || squad.edgeIndex >= squad.path.length - 1) return false;
  const aId = squad.path[squad.edgeIndex]!;
  const bId = squad.path[squad.edgeIndex + 1]!;
  const onRoad = state.roads.some(
    (r) => (r.from === aId && r.to === bId) || (r.from === bId && r.to === aId)
  );
  if (onRoad) return false;
  return state.trails.some(
    (t) => (t.from === aId && t.to === bId) || (t.from === bId && t.to === aId)
  );
}

export function startPlayerTravel(
  state: WorldState,
  destinationId: string,
  mode?: MovementMode
): PathfindResult | null {
  const player = state.characters[state.playerCharId];
  const squad = state.squads[state.playerSquadId];
  if (!player || !squad || isCharacterImprisoned(state, player.id)) return null;

  const chosenMode: MovementMode =
    mode ?? (player.track === "sect" || player.track === "outlaw" ? "martial" : squad.mode);

  const res = pathfind(
    state,
    player.locationId,
    destinationId,
    chosenMode,
    state.season,
    player.orgId,
    getCharacterPassAccessOrgIds(state, player.id)
  );
  if (!res) return null;

  const startLoc = state.locations[player.locationId];
  squad.mode = chosenMode;
  squad.path = res.path.slice();
  squad.edgeIndex = 0;
  squad.edgeProgress = 0;
  squad.destinationId = destinationId;
  if (startLoc) {
    squad.pos = { x: startLoc.x, y: startLoc.y };
  }
  state.autoPauseReason = null;
  return res;
}

function advanceSquadMovement(state: WorldState, rng: DeterministicRNG): void {
  const squadIds = Object.keys(state.squads).sort();

  for (const id of squadIds) {
    const sq = state.squads[id]!;
    const ownerForSpeed = state.characters[sq.ownerCharId];
    const isStalePlayerDuplicate =
      sq.ownerCharId === state.playerCharId && sq.kind !== "caravan";
    if (
      id !== state.playerSquadId &&
      (!ownerForSpeed || !ownerForSpeed.alive || isStalePlayerDuplicate)
    ) {
      delete state.squads[id];
      continue;
    }
    if (sq.path.length < 2 || sq.edgeIndex >= sq.path.length - 1) continue;
    let remainingMove = getCharacterDailyTravelSpeed(
      state,
      ownerForSpeed,
      sq.mode,
      sq.kind,
      sq.speedMultiplier ?? 1
    );

    while (remainingMove > 0 && sq.edgeIndex < sq.path.length - 1) {
      const aId = sq.path[sq.edgeIndex]!;
      const bId = sq.path[sq.edgeIndex + 1]!;
      const la = state.locations[aId];
      const lb = state.locations[bId];
      if (!la || !lb) break;

      const edgeDist = Math.max(1, getEdgeDistance(state, aId, bId, sq.mode));
      const remEdgeDist = (1 - sq.edgeProgress) * edgeDist;

      if (remainingMove >= remEdgeDist) {
        remainingMove -= remEdgeDist;
        sq.edgeIndex += 1;
        sq.edgeProgress = 0;
        sq.pos = { x: lb.x, y: lb.y };
        const owner = state.characters[sq.ownerCharId];
        if (owner && (sq.kind !== "caravan" || sq.id === state.playerSquadId)) {
          owner.locationId = lb.id;
          if (owner.id === state.playerCharId) {
            recordCouncilMissionProgress(state, owner.id, "travel", lb.id);
            for (const comp of getActiveCompanions(state)) {
              comp.locationId = lb.id;
            }
          }
        }
      } else {
        sq.edgeProgress += remainingMove / edgeDist;
        remainingMove = 0;
        sq.pos = {
          x: la.x + (lb.x - la.x) * sq.edgeProgress,
          y: la.y + (lb.y - la.y) * sq.edgeProgress,
        };
      }
    }

    if (sq.edgeIndex >= sq.path.length - 1) {
      const destLoc = state.locations[sq.destinationId];
      if (destLoc) {
        sq.pos = { x: destLoc.x, y: destLoc.y };
        const owner = state.characters[sq.ownerCharId];
        if (owner && (sq.kind !== "caravan" || sq.id === state.playerSquadId)) {
          owner.locationId = destLoc.id;
        }
      }
      if (sq.id === state.playerSquadId) {
        sq.path = [sq.destinationId];
        sq.edgeIndex = 0;
        sq.edgeProgress = 0;
        state.speed = "paused";
        state.autoPauseReason = "arrived_location";
      } else if (sq.loopPatrol) {
        // Ambient patrol/trade loop keeps the map visually alive without polluting real caravansCompleted stats
        const origin = sq.path[0];
        if (origin && origin !== sq.destinationId) {
          sq.path = [sq.destinationId, origin];
          sq.destinationId = origin;
          sq.edgeIndex = 0;
          sq.edgeProgress = rng.next() * 0.05;
        } else {
          sq.path = [sq.destinationId];
          sq.edgeIndex = 0;
          sq.edgeProgress = 0;
        }
      } else {
        // One-way dispatched caravan / army / vendetta squad: hold at destination for daily settlement
        sq.path = [sq.destinationId];
        sq.edgeIndex = 0;
        sq.edgeProgress = 0;
      }
    }
  }
}

export const INTERCEPTION_SQUAD_COOLDOWN_DAYS = 14;

export function checkSquadProximity(
  state: WorldState,
  interceptRadius = 28,
  rng?: DeterministicRNG
): WorldState["pendingInterception"] {
  if (state.pendingInterception) return state.pendingInterception;
  const pSquad = state.squads[state.playerSquadId];
  const player = state.characters[state.playerCharId];
  if (!pSquad || !player) return null;
  // Only intercept when player squad is actively traveling along an edge
  if (pSquad.path.length < 2 || pSquad.edgeIndex >= pSquad.path.length - 1) return null;

  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  const candidateIds = Object.keys(state.squads).sort();

  for (const id of candidateIds) {
    if (id === pSquad.id) continue;
    const target = state.squads[id]!;
    const targetOwner = state.characters[target.ownerCharId];
    if (!targetOwner || !targetOwner.alive) {
      delete state.squads[id];
      continue;
    }
    if (target.ownerCharId === state.playerCharId) {
      if (target.kind !== "caravan") {
        delete state.squads[id];
      }
      continue;
    }
    if (target.path.length < 2) continue;
    // Skip squads that recently intercepted or were avoided by the player
    const lastInterceptDay = getActionDay(state, `intercept_cd_${id}`);
    if (
      typeof lastInterceptDay === "number" &&
      state.totalDays - lastInterceptDay < INTERCEPTION_SQUAD_COOLDOWN_DAYS
    ) {
      continue;
    }

    const d = Math.hypot(pSquad.pos.x - target.pos.x, pSquad.pos.y - target.pos.y);
    if (d <= interceptRadius) {
      const isNemesisSquad =
        target.id.startsWith("sq_nemesis_") || target.targetCharId === state.playerCharId;
      const playerOrg = player.orgId ? state.organizations[player.orgId] : undefined;
      const isAllied =
        !isNemesisSquad &&
        (Boolean(player.orgId && target.orgId && player.orgId === target.orgId) ||
          Boolean(
            playerOrg &&
              target.orgId &&
              (playerOrg.allies.includes(target.orgId) ||
                (playerOrg.relations[target.orgId] ?? 0) >= 50)
          ));

      let kind: NonNullable<WorldState["pendingInterception"]>["kind"] = "duel_encounter";
      let stealthSuccess: boolean | undefined;

      // Safe-conduct banner grants full regional bandit interception immunity for caravans
      if (!isNemesisSquad && !isAllied) {
        if (target.kind === "caravan") {
          const targetNodeId = target.path[target.edgeIndex] ?? target.destinationId;
          const targetRegionId = targetNodeId ? state.locations[targetNodeId]?.regionId : undefined;
          if (
            targetRegionId &&
            (targetOwner.safeConductUntilByRegion?.[targetRegionId] ?? -1) >= state.totalDays
          ) {
            continue;
          }
          const hazardReduction = targetOwner.honoraryAccolade
            ? getAccoladeModifiers(targetOwner.honoraryAccolade).caravanHazardReduction
            : 0;
          if (hazardReduction > 0 && activeRng.next() < hazardReduction) {
            continue;
          }
        }
        if (pSquad.kind === "caravan" && targetOwner.track === "outlaw") {
          const playerNodeId = pSquad.path[pSquad.edgeIndex] ?? pSquad.destinationId;
          const playerRegionId = playerNodeId ? state.locations[playerNodeId]?.regionId : undefined;
          if (
            playerRegionId &&
            (player.safeConductUntilByRegion?.[playerRegionId] ?? -1) >= state.totalDays
          ) {
            continue;
          }
          const playerHazardRed = player.honoraryAccolade
            ? getAccoladeModifiers(player.honoraryAccolade).caravanHazardReduction
            : 0;
          if (playerHazardRed > 0 && activeRng.next() < playerHazardRed) {
            continue;
          }
        }
      }

      if (isNemesisSquad) {
        kind = "duel_encounter";
      } else if (isAllied) {
        kind = "reinforce_ally";
      } else if (pSquad.mode === "martial" && (isOnTrailEdge(state, pSquad) || player.arts.stealth >= 3)) {
        kind = "ambush_squad";
        const roll = activeRng.next();
        const trailAmbushBonus = player.honoraryAccolade
          ? getAccoladeModifiers(player.honoraryAccolade).trailAmbushBonusPct / 100
          : 0;
        stealthSuccess = roll < clamp(0.35 + player.arts.stealth * 0.12 + trailAmbushBonus, 0.05, 0.95);
      } else if (target.kind === "caravan") {
        kind = "raid_caravan";
      } else {
        kind = "duel_encounter";
      }

      const interception: NonNullable<WorldState["pendingInterception"]> = {
        id: `int_${state.totalDays}_${target.id}`,
        kind,
        playerSquadId: pSquad.id,
        targetSquadId: target.id,
        targetCharId: target.ownerCharId,
        pos: { x: pSquad.pos.x, y: pSquad.pos.y },
        stealthSuccess,
        summaryKey: `interception.${kind}`,
      };
      state.pendingInterception = interception;
      state.speed = "paused";
      state.autoPauseReason = "interception";
      state.rngState = activeRng.getState();
      return interception;
    }
  }

  return null;
}

export function resolveInterception(
  state: WorldState,
  action: "engage" | "avoid" | "assist",
  hooks?: SimHooks,
  rng?: DeterministicRNG
): { resolved: boolean; outcome: "win" | "lose" | "avoided" | "assisted" | "duel_started"; detail: string } {
  const pending = state.pendingInterception;
  if (!pending) {
    return { resolved: false, outcome: "avoided", detail: t("sim:time.interceptionNone") };
  }
  const player = state.characters[state.playerCharId];
  const targetChar = state.characters[pending.targetCharId];
  const targetSquad = state.squads[pending.targetSquadId];
  const activeRng = rng ?? new DeterministicRNG(state.rngState);

  // Record per-squad cooldown so the same passing squad never re-interrupts day after day
  setActionDay(state, `intercept_cd_${pending.targetSquadId}`, state.totalDays);

  if (action === "avoid") {
    onNemesisInterceptionAvoided(state, pending.targetCharId);
    state.pendingInterception = null;
    state.autoPauseReason = null;
    return { resolved: true, outcome: "avoided", detail: t("sim:time.interceptionAvoided") };
  }

  if (action === "assist" && pending.kind === "reinforce_ally") {
    if (player && targetChar && player.id !== targetChar.id) {
      targetChar.affinityToPlayer = clamp(targetChar.affinityToPlayer + 15, -100, 100);
      state.memoryGraph.push({
        id: nextMonotonicMemoryId(state),
        fromCharId: targetChar.id,
        toCharId: player.id,
        type: "saved_life",
        weight: 35,
        noteKey: "memory.reinforce_ally",
        createdYear: state.year,
        createdMonth: state.month,
        createdDay: state.day,
      });
      state.statsCounters.memoryEdgesCreated += 1;
    }
    state.pendingInterception = null;
    state.autoPauseReason = null;
    return { resolved: true, outcome: "assisted", detail: t("sim:time.interceptionAssisted") };
  }

  if (hooks?.onStartDuel && targetChar) {
    const interceptSquadId = pending.targetSquadId;
    const interceptKind = pending.kind;
    state.pendingInterception = null;
    state.autoPauseReason = "duel";
    state.rngState = activeRng.getState();
    hooks.onStartDuel(
      state,
      {
        enemyCharIds: [targetChar.id],
        mode: "brawl",
        interceptionSquadId: interceptSquadId,
        interceptionKind: interceptKind,
      },
      {
        eventId: pending.id,
        stepIndex: 0,
        scopeBindings: { target: targetChar.id },
      }
    );
    return { resolved: true, outcome: "duel_started", detail: t("sim:time.interceptionDuelStarted") };
  }

  // M1 deterministic skirmish resolution when duel hook is unmounted
  const playerPower =
    (player ? player.stats.martial + player.arts.combat * 8 : 50) +
    (pending.stealthSuccess ? 25 : 0) +
    activeRng.int(0, 20);
  const targetPower =
    (targetChar ? targetChar.stats.martial + targetChar.arts.combat * 8 : 50) +
    activeRng.int(0, 20);

  state.pendingInterception = null;
  state.autoPauseReason = null;
  state.rngState = activeRng.getState();

  if (playerPower >= targetPower) {
    let silverLoot = 0;
    if (targetSquad?.cargo && player) {
      silverLoot = targetSquad.cargo.silver;
      player.wealth += silverLoot;
      targetSquad.cargo.silver = 0;
    }
    if (player && targetChar) {
      targetChar.affinityToPlayer = clamp(targetChar.affinityToPlayer - 25, -100, 100);
      state.memoryGraph.push({
        id: nextMonotonicMemoryId(state),
        fromCharId: targetChar.id,
        toCharId: player.id,
        type: "betrayal",
        weight: 30,
        noteKey: "memory.intercept_raid",
        createdYear: state.year,
        createdMonth: state.month,
        createdDay: state.day,
      });
      state.statsCounters.memoryEdgesCreated += 1;
    }
    if (targetSquad) {
      delete state.squads[targetSquad.id];
    }
    if (player) {
      const settleLocId = pending.locationId ?? player.locationId;
      if (settleLocId) {
        const blackIron = settleBlackIronBountiesAtLocation(state, player.id, settleLocId, {
          defeatedOrgId: targetSquad?.orgId ?? targetChar?.orgId ?? null,
        });
        silverLoot += blackIron.totalSilver;
      }
    }
    const winNemesisEntry = state.nemesisRegistry?.[pending.targetCharId];
    if (winNemesisEntry) {
      winNemesisEntry.lastEncounterDay = state.totalDays;
      winNemesisEntry.activeSquadId = null;
    }
    return {
      resolved: true,
      outcome: "win",
      detail:
        silverLoot > 0
          ? t("sim:time.interceptionWinLoot", { silver: silverLoot })
          : t("sim:time.interceptionWin"),
    };
  } else {
    if (state.nemesisRegistry?.[pending.targetCharId]) {
      onNemesisDuelDefeat(state, pending.targetCharId);
    } else if (player) {
      player.health = clamp(player.health - 12, 1, player.maxHealth);
    }
    return {
      resolved: true,
      outcome: "lose",
      detail: t("sim:time.interceptionLose"),
    };
  }
}

export function getRecruitableTroopTypes(
  state: WorldState,
  locationId: string
): TroopType[] {
  const loc = state.locations[locationId];
  const player = state.characters[state.playerCharId];
  const region = loc ? state.regions[loc.regionId] : undefined;
  const set = new Set<TroopType>(["sword_shield", "halberd", "crossbow"]);
  for (const tType of region?.troopAffinity ?? []) {
    set.add(tType);
  }
  if (
    loc?.type === "stronghold" ||
    loc?.type === "sect" ||
    player?.track === "outlaw" ||
    player?.track === "sect"
  ) {
    set.add("dead_squad");
  }
  return Array.from(set).filter((tType) => Boolean(state.troopTypes[tType]));
}

export function conscriptTroops(
  state: WorldState,
  locationId: string,
  amount: number,
  troopType: TroopType = "sword_shield"
): number {
  const loc = state.locations[locationId];
  if (!loc || amount <= 0) return 0;
  const maxCap = Math.floor(loc.population * 0.25);
  const availableRoom = Math.max(0, maxCap - loc.totalGarrison);
  const actual = Math.min(amount, availableRoom, Math.floor(loc.population * 0.1));
  if (actual <= 0) return 0;

  loc.garrisonTroops[troopType] = (loc.garrisonTroops[troopType] ?? 0) + actual;
  loc.totalGarrison += actual;
  loc.population = Math.max(100, loc.population - actual);

  if (state.season === "spring") {
    const prev = state.springConscriptionByRegion[loc.regionId] ?? 0;
    const total = prev + actual;
    state.springConscriptionByRegion[loc.regionId] = total;

    const threshold = state.seasonalParams.spring.conscriptionThreshold;
    if (total > threshold) {
      const excessRatio = (total - threshold) / Math.max(1, threshold);
      const minMult = state.seasonalParams.spring.minHarvestMultiplier;
      state.autumnHarvestModByRegion[loc.regionId] = clamp(
        1.0 - excessRatio * 0.25,
        minMult,
        1.0
      );
    }
  }
  return actual;
}

function handleMonthBoundary(
  state: WorldState,
  hooks: SimHooks | undefined,
  narrative: NarrativeProvider,
  rng: DeterministicRNG
): void {
  const prevSeason = state.season;
  state.season = resolveSeasonForMonth(state.month, state.seasonalParams);

  // Reset spring conscription counters at start of spring
  if (state.season === "spring" && prevSeason !== "spring") {
    state.springConscriptionByRegion = {};
    state.autumnHarvestModByRegion = {};
  }

  // Standalone M1 harvest & garrison upkeep fallback ONLY when M2 onMonthTick economy hook is unmounted
  if (!hooks?.onMonthTick) {
    if (state.season === "autumn") {
      for (const loc of Object.values(state.locations)) {
        const region = state.regions[loc.regionId];
        const regMod = state.autumnHarvestModByRegion[loc.regionId] ?? 1.0;
        const harvestMult = state.seasonalParams.autumn.harvestMultiplier * regMod;
        const grainYield = Math.round(
          (loc.population * 0.04 * (0.6 + loc.prosperity / 150)) * harvestMult
        );
        const taxYield = Math.round(
          loc.population * (region?.baseTaxRate ?? 0.08) * 0.02 * (0.7 + loc.prosperity / 200)
        );
        loc.granary = clamp(loc.granary + grainYield, 0, 5_000_000);
        loc.treasury = clamp(loc.treasury + taxYield, 0, 10_000_000);
      }
    }

    const upkeepMult = getArmyUpkeepMultiplier(state);
    for (const loc of Object.values(state.locations)) {
      const grainCost = Math.round(loc.totalGarrison * 0.25 * upkeepMult);
      loc.granary = Math.max(0, loc.granary - grainCost);
    }
  }

  // New year aging
  if (state.month === 1) {
    for (const ch of Object.values(state.characters)) {
      if (ch.alive) ch.age += 1;
    }
  }

  // Monthly Gazette entry if none emitted recently
  const hasThisMonth = state.gazette.some(
    (g) => g.year === state.year && g.month === state.month
  );
  if (!hasThisMonth) {
    const locs = Object.values(state.locations).sort((a, b) => a.id.localeCompare(b.id));
    const sampleLoc = rng.pick(locs);
    const text = narrative.renderRumor(
      "monthly_overview",
      {
        location: sampleLoc?.name ?? t("sim:time.defaultRealm"),
        year: state.year,
        month: state.month,
      },
      { state, location: sampleLoc }
    );
    const entry: GazetteEntry = {
      id: `gaz_${state.year}_${state.month}`,
      year: state.year,
      month: state.month,
      day: state.day,
      regionId: sampleLoc?.regionId,
      locationId: sampleLoc?.id,
      category: "rumor",
      templateKey: "monthly_overview",
      params: { year: state.year, month: state.month },
      text,
    };
    state.gazette.push(entry);
  }

  // Monthly Council refresh (auto-pauses map only when autoPauseOnCouncil !== false; suppressed while imprisoned)
  const player = state.characters[state.playerCharId];
  const isLeader =
    player &&
    Object.values(state.organizations).some((o) => o.leaderId === player.id);
  if (
    player &&
    player.orgId &&
    !isCharacterImprisoned(state, player.id) &&
    (player.rank >= 1 || isLeader)
  ) {
    state.rngState = rng.getState();
    openCouncil(state, player.id, rng, narrative);
    if (state.autoPauseOnCouncil === false) {
      state.pendingCouncil = false;
    }
    rng.setState(state.rngState);
  }

  state.rngState = rng.getState();
  hooks?.onMonthTick?.(state, hooks);
  rng.setState(state.rngState);

  processMonthlyNemesisEvolutionAndPursuit(state, rng);
  evaluateMonthlyConfidantCrisisAid(state, rng);
  state.rngState = rng.getState();
}

export const URGENT_EVENT_PRIORITY_THRESHOLD = 100;
export const GLOBAL_EVENT_COOLDOWN_DAYS = 18;
export const TRAVEL_EVENT_COOLDOWN_DAYS = 28;
export const STATIONED_DAILY_EVENT_CHANCE = 0.2;
export const TRAVEL_DAILY_EVENT_CHANCE = 0.1;

function getLastEventFiredDay(state: WorldState): number {
  let latest = -Infinity;
  for (const day of Object.values(state.firedEvents)) {
    if (typeof day === "number" && day > latest) {
      latest = day;
    }
  }
  return latest;
}

export function tickDay(
  state: WorldState,
  hooks?: SimHooks,
  narrative: NarrativeProvider = defaultNarrativeProvider
): boolean {
  if (
    state.pendingEvent ||
    state.pendingInterception ||
    state.pendingDebate ||
    state.pendingDuel ||
    state.pendingBattle ||
    state.pendingInheritance ||
    (state.endgameResult && !state.endgameAcknowledged)
  ) {
    state.speed = "paused";
    return false;
  }

  const rng = new DeterministicRNG(state.rngState);

  state.totalDays += 1;
  state.day += 1;
  let monthChanged = false;
  if (state.day > 30) {
    state.day = 1;
    state.month += 1;
    monthChanged = true;
    if (state.month > 12) {
      state.month = 1;
      state.year += 1;
    }
  }

  // Process finite imprisonment terms so captured NPCs and players never remain imprisoned indefinitely
  for (const ch of Object.values(state.characters)) {
    if (!ch.alive) continue;
    if (!isCharacterImprisoned(state, ch.id)) continue;
    if (typeof ch.imprisonedUntilDay !== "number") {
      ch.imprisonedUntilDay = state.totalDays + DEFAULT_IMPRISONMENT_DAYS;
    }
    if (state.totalDays >= ch.imprisonedUntilDay) {
      setCharacterImprisoned(state, ch.id, false);
      if (ch.id === state.playerCharId) {
        state.confidantJailbreakBonus = 0;
        const releaseMsg = t("sim:time.imprisonReleasedTerm", { player: ch.name });
        appendChronicle(state, releaseMsg);
        pushSimNotice(state, releaseMsg, "wood_clack");
      }
    }
  }

  // Squad spatial movement & proximity check (traveling camp rest passively restores +6 stamina/day)
  const playerBeforeMove = state.characters[state.playerCharId];
  const wasTraveling = isSquadActivelyTraveling(state.squads[state.playerSquadId]);
  advanceSquadMovement(state, rng);
  if (
    wasTraveling &&
    playerBeforeMove &&
    playerBeforeMove.alive &&
    !playerBeforeMove.imprisoned &&
    playerBeforeMove.health < playerBeforeMove.maxHealth
  ) {
    playerBeforeMove.health = clamp(
      playerBeforeMove.health + 6,
      1,
      playerBeforeMove.maxHealth
    );
  }
  checkSquadProximity(state, 28, rng);
  processNemesisSquadArrivals(state);

  if (monthChanged) {
    handleMonthBoundary(state, hooks, narrative, rng);
  }

  // Halt immediately if protagonist died of old age / triggered dynastic inheritance at month boundary
  if (state.pendingInheritance || !state.characters[state.playerCharId]?.alive) {
    state.rngState = rng.getState();
    return true;
  }

  // Evaluate eligible IronScript events (only if no modal is already pending)
  if (!state.pendingEvent && !state.pendingInterception && !state.pendingCouncil) {
    const playerSquad = state.squads[state.playerSquadId];
    const isTraveling = isSquadActivelyTraveling(playerSquad);
    const minCooldown = isTraveling
      ? TRAVEL_EVENT_COOLDOWN_DAYS
      : GLOBAL_EVENT_COOLDOWN_DAYS;
    const daysSinceLast = state.totalDays - getLastEventFiredDay(state);
    const dailyChance = isTraveling
      ? TRAVEL_DAILY_EVENT_CHANCE
      : STATIONED_DAILY_EVENT_CHANCE;
    const allowRegularToday = daysSinceLast >= minCooldown && rng.next() < dailyChance;

    // Fast path: during global cooldown or failed daily gate, only inspect urgent events (priority >= 100)
    // so we never churn RNG across dozens of non-urgent scripts.
    const hasUrgentCandidate = state.events.some(
      (ev) => (ev.priority ?? 0) >= URGENT_EVENT_PRIORITY_THRESHOLD && !(ev.once && state.firedEvents[ev.id] !== undefined)
    );

    if (allowRegularToday || hasUrgentCandidate) {
      state.rngState = rng.getState();
      const eligible = evaluateEligibleEvents(state, rng);
      if (eligible.length > 0) {
        const urgent = eligible.find(
          (m) => (m.event.priority ?? 0) >= URGENT_EVENT_PRIORITY_THRESHOLD
        );
        if (urgent) {
          state.rngState = rng.getState();
          startEvent(state, urgent.event, urgent.scopeBindings, hooks, narrative, rng);
          rng.setState(state.rngState);
        } else if (allowRegularToday) {
          const chosen = pickWeightedEventCandidate(eligible, rng) ?? eligible[0]!;
          state.rngState = rng.getState();
          startEvent(state, chosen.event, chosen.scopeBindings, hooks, narrative, rng);
          rng.setState(state.rngState);
        }
      }
    }
  }

  state.rngState = rng.getState();
  hooks?.onDayTick?.(state, hooks);
  rng.setState(state.rngState);
  return true;
}

export function advanceDays(
  state: WorldState,
  days: number,
  hooks?: SimHooks,
  narrative: NarrativeProvider = defaultNarrativeProvider
): number {
  let advanced = 0;
  for (let i = 0; i < days; i++) {
    const ok = tickDay(state, hooks, narrative);
    if (!ok) break;
    advanced += 1;
    if (state.speed === "paused" && state.autoPauseReason) {
      break;
    }
  }
  return advanced;
}

// --- M1 City / Sect Horizontal Scroll Actions ---

export const QUICK_REST_HEAL = 20;
export const DEEP_REST_HEAL = 45;

export function hasQuickRestedToday(state: WorldState): boolean {
  return hasDailyFlag(state, "quick_rest_day");
}

export function restAtHome(
  state: WorldState,
  hooks?: SimHooks,
  narrative: NarrativeProvider = defaultNarrativeProvider
): {
  healed: number;
  health: number;
  daysAdvanced: number;
  mode: "quick" | "deep";
} {
  const player = state.characters[state.playerCharId];
  if (!player) return { healed: 0, health: 0, daysAdvanced: 0, mode: "quick" };

  if (!hasQuickRestedToday(state)) {
    setDailyFlag(state, "quick_rest_day");
    const before = player.health;
    player.health = clamp(player.health + QUICK_REST_HEAL, 0, player.maxHealth);
    const healed = player.health - before;
    state.chronicleLog.push({
      year: state.year,
      month: state.month,
      day: state.day,
      text: t("sim:time.restQuickHealed", { name: player.name, healed }),
    });
    return { healed, health: player.health, daysAdvanced: 0, mode: "quick" };
  }

  // Second+ rest on the same day performs an overnight rest that advances 1 day
  const ticked = tickDay(state, hooks, narrative);
  if (!ticked) {
    return { healed: 0, health: player.health, daysAdvanced: 0, mode: "deep" };
  }
  const activePlayer = state.characters[state.playerCharId] ?? player;
  const before = activePlayer.health;
  activePlayer.health = clamp(
    activePlayer.health + DEEP_REST_HEAL,
    0,
    activePlayer.maxHealth
  );
  const healed = activePlayer.health - before;
  state.chronicleLog.push({
    year: state.year,
    month: state.month,
    day: state.day,
    text: t("sim:time.restHealed", { name: activePlayer.name, healed }),
  });
  return { healed, health: activePlayer.health, daysAdvanced: 1, mode: "deep" };
}

export const TALK_STAMINA_COST = 8;
export const TALK_MIN_HEALTH = 10;

export function hasTalkedWithToday(state: WorldState, targetCharId: string): boolean {
  return hasDailyFlag(state, `talked_day_${targetCharId}`);
}

export function talkToResident(
  state: WorldState,
  targetCharId: string,
  narrative: NarrativeProvider = defaultNarrativeProvider
): {
  ok: boolean;
  text: string;
  affinity: number;
  staminaCost: number;
  alreadyTalkedToday?: boolean;
} {
  const player = state.characters[state.playerCharId];
  const target = state.characters[targetCharId];
  if (!player || !target || !target.alive) {
    return { ok: false, text: t("sim:time.talkNotInCity"), affinity: 0, staminaCost: 0 };
  }
  if (isCharacterImprisoned(state, player.id) || isCharacterImprisoned(state, target.id)) {
    return {
      ok: false,
      text: t("sim:time.imprisonActionLocked"),
      affinity: target.affinityToPlayer,
      staminaCost: 0,
    };
  }
  const talkedKey = `talked_day_${targetCharId}`;
  if (hasDailyFlag(state, talkedKey)) {
    return {
      ok: false,
      alreadyTalkedToday: true,
      staminaCost: 0,
      text: t("sim:time.talkAlreadyToday", { name: target.name }),
      affinity: target.affinityToPlayer,
    };
  }
  if (player.health < TALK_MIN_HEALTH) {
    return {
      ok: false,
      staminaCost: 0,
      text: t("sim:time.talkLowStamina", {
        health: player.health,
        maxHealth: player.maxHealth,
        minHealth: TALK_MIN_HEALTH,
      }),
      affinity: target.affinityToPlayer,
    };
  }
  const loc = state.locations[target.locationId];
  player.health = clamp(player.health - TALK_STAMINA_COST, 1, player.maxHealth);
  setDailyFlag(state, talkedKey);
  target.affinityToPlayer = clamp(target.affinityToPlayer + 2, -100, 100);

  const hasGrudge = state.memoryGraph.some(
    (e) =>
      e.fromCharId === target.id &&
      e.toCharId === player.id &&
      (e.type === "slain_kin_or_master" ||
        e.type === "crippled" ||
        e.type === "betrayal" ||
        e.type === "conquered_home")
  );
  const isCloseBond =
    isSwornSiblingPair(player, target) ||
    hasVerticalKinOrMentorBond(player, target) !== null ||
    (state.playerCompanions ?? []).includes(target.id);

  const mood =
    hasGrudge || target.affinityToPlayer <= -20
      ? "hostile"
      : isCloseBond || target.affinityToPlayer >= 35
      ? "friendly"
      : "neutral";

  const text = renderInterpersonalGreeting(
    state,
    target,
    player,
    loc,
    mood,
    narrative
  );
  recordCouncilMissionProgress(state, player.id, "talk", target.id);
  return {
    ok: true,
    text,
    affinity: target.affinityToPlayer,
    staminaCost: TALK_STAMINA_COST,
  };
}

export function hasGiftedToday(state: WorldState, targetCharId: string): boolean {
  return hasDailyFlag(state, `gifted_day_${targetCharId}`);
}

export function giftResident(
  state: WorldState,
  targetCharId: string,
  gift: { itemId?: string; silver?: number }
): { ok: boolean; affinityDelta: number; message: string } {
  const player = state.characters[state.playerCharId];
  const target = state.characters[targetCharId];
  if (!player || !target || !target.alive) {
    return { ok: false, affinityDelta: 0, message: t("sim:time.giftInvalidTarget") };
  }
  if (isCharacterImprisoned(state, player.id) || isCharacterImprisoned(state, target.id)) {
    return { ok: false, affinityDelta: 0, message: t("sim:time.imprisonActionLocked") };
  }
  if (hasGiftedToday(state, target.id)) {
    return {
      ok: false,
      affinityDelta: 0,
      message: t("sim:time.giftAlreadyToday", { name: target.name }),
    };
  }

  let affinityDelta = 0;
  let giftLabel = "";

  if (gift.itemId) {
    const idx = player.treasures.indexOf(gift.itemId);
    if (idx < 0) {
      return { ok: false, affinityDelta: 0, message: t("sim:time.giftItemMissing") };
    }
    player.treasures.splice(idx, 1);
    target.treasures.push(gift.itemId);
    const itemDef = state.items[gift.itemId];
    affinityDelta = itemDef?.affinityValue ?? (itemDef ? Math.max(8, itemDef.tier * 6) : 12);
    giftLabel = itemDef?.name ?? gift.itemId;
  } else if (gift.silver && gift.silver > 0) {
    if (player.wealth < gift.silver) {
      return { ok: false, affinityDelta: 0, message: t("sim:time.giftInsufficientWealth") };
    }
    player.wealth -= gift.silver;
    target.wealth += gift.silver;
    affinityDelta = clamp(Math.round(gift.silver / 25), 4, 25);
    giftLabel = t("sim:time.giftSilverLabel", { silver: gift.silver });
  } else {
    return { ok: false, affinityDelta: 0, message: t("sim:time.giftNoneSelected") };
  }

  target.affinityToPlayer = clamp(target.affinityToPlayer + affinityDelta, -100, 100);
  setDailyFlag(state, `gifted_day_${target.id}`);
  if (affinityDelta >= 6 || target.affinityToPlayer >= 25) {
    recordCouncilMissionProgress(state, player.id, "gift", target.id);
  }
  state.memoryGraph.push({
    id: nextMonotonicMemoryId(state),
    fromCharId: target.id,
    toCharId: player.id,
    type: "generous_gift",
    weight: affinityDelta,
    noteKey: "memory.generous_gift",
    params: { gift: giftLabel },
    createdYear: state.year,
    createdMonth: state.month,
    createdDay: state.day,
  });
  state.statsCounters.memoryEdgesCreated += 1;

  state.chronicleLog.push({
    year: state.year,
    month: state.month,
    day: state.day,
    text: t("sim:time.giftChronicle", { player: player.name, target: target.name, gift: giftLabel }),
  });

  return {
    ok: true,
    affinityDelta,
    message: t("sim:time.giftSuccess", { target: target.name, gift: giftLabel, delta: affinityDelta }),
  };
}

export const TRAIN_STAMINA_COST = 15;
export const TRAIN_MIN_HEALTH = 20;

export function hasTrainedToday(state: WorldState): boolean {
  return hasDailyFlag(state, "trained_day");
}

export function getPrimaryStatForArt(
  art: keyof CharacterArts,
  totalDays = 0
): keyof CharacterStats {
  switch (art) {
    case "combat":
      return "martial";
    case "tactics":
      return "command";
    case "rhetoric":
      return totalDays % 2 === 0 ? "intellect" : "charm";
    case "commerce":
      return totalDays % 2 === 0 ? "politics" : "intellect";
    case "governance":
      return "politics";
    case "stealth":
      return totalDays % 2 === 0 ? "martial" : "intellect";
  }
}

export function trainCharacterArt(
  state: WorldState,
  art: keyof CharacterArts = "combat"
): {
  ok: boolean;
  art: keyof CharacterArts;
  xpGained: number;
  artRank: number;
  currentXp?: number;
  nextReqXp?: number;
  combatRank: number;
  martialStat: number;
  targetStat?: keyof CharacterStats;
  effectiveStatValue?: number;
  statBoosted?: keyof CharacterStats;
  staminaCost?: number;
  message?: string;
} {
  const player = state.characters[state.playerCharId];
  if (!player) {
    return { ok: false, art, xpGained: 0, artRank: 1, combatRank: 1, martialStat: 1 };
  }
  if (isCharacterImprisoned(state, player.id)) {
    return {
      ok: false,
      art,
      xpGained: 0,
      artRank: player.arts[art],
      combatRank: player.arts.combat,
      martialStat: player.stats.martial,
      staminaCost: 0,
      message: t("sim:time.imprisonActionLocked"),
    };
  }

  if (hasTrainedToday(state)) {
    return {
      ok: false,
      art,
      xpGained: 0,
      artRank: player.arts[art],
      combatRank: player.arts.combat,
      martialStat: player.stats.martial,
      staminaCost: 0,
      message: t("sim:time.trainAlreadyToday"),
    };
  }
  if (player.health < TRAIN_MIN_HEALTH) {
    return {
      ok: false,
      art,
      xpGained: 0,
      artRank: player.arts[art],
      combatRank: player.arts.combat,
      martialStat: player.stats.martial,
      staminaCost: 0,
      message: t("sim:time.trainLowStamina", {
        health: player.health,
        maxHealth: player.maxHealth,
        minHealth: TRAIN_MIN_HEALTH,
      }),
    };
  }

  player.health = clamp(player.health - TRAIN_STAMINA_COST, 1, player.maxHealth);
  setDailyFlag(state, "trained_day");

  const studyXpBonusPct = getOrgOfficeTimeModifier(
    state,
    player.orgId,
    player,
    "manualStudyXpBonusPct"
  );
  const gained = Math.round(35 * (1 + studyXpBonusPct));
  const xpRes = awardCharacterArtXp(state, player, art, gained);
  if (xpRes.leveledUp) {
    const chronicleMsg =
      art === "combat"
        ? t("sim:time.trainRankUpChronicle", { name: player.name, rank: player.arts.combat })
        : t("sim:time.trainArtRankUpChronicle", {
            name: player.name,
            art: t(`common:arts.${art}`),
            rank: player.arts[art],
          });
    appendChronicle(state, chronicleMsg);
  }

  const targetStat = getPrimaryStatForArt(art, state.totalDays);
  const curStat = player.stats[targetStat];
  const trainRng = new DeterministicRNG(
    state.rngState ^ (state.totalDays * 7919 + curStat * 31)
  );
  const gainChance = curStat < 82 ? 1.0 : getTrainingStatGainChance(curStat, state);
  let statBoosted: keyof CharacterStats | undefined;
  if (trainRng.next() < gainChance && curStat < 100) {
    player.stats[targetStat] = clamp(curStat + 1, 1, 100);
    statBoosted = targetStat;
  }

  const effectiveStatValue = getEffectiveStats(state, player)[targetStat];
  const artLabel = t(`common:arts.${art}`);
  const statLabel = t(`common:stats.full.${targetStat}`);
  const message = statBoosted
    ? t("sim:time.trainArtSuccessBoost", {
        art: artLabel,
        xp: gained,
        rank: player.arts[art],
        curXp: xpRes.currentXp,
        nextXp: xpRes.nextReqXp,
        stat: statLabel,
        statVal: effectiveStatValue,
      })
    : t("sim:time.trainArtSuccessXpOnly", {
        art: artLabel,
        xp: gained,
        rank: player.arts[art],
        curXp: xpRes.currentXp,
        nextXp: xpRes.nextReqXp,
      });

  return {
    ok: true,
    art,
    xpGained: gained,
    artRank: player.arts[art],
    currentXp: xpRes.currentXp,
    nextReqXp: xpRes.nextReqXp,
    combatRank: player.arts.combat,
    martialStat: player.stats.martial,
    targetStat,
    effectiveStatValue,
    statBoosted,
    staminaCost: TRAIN_STAMINA_COST,
    message,
  };
}

export function trainCombat(state: WorldState): {
  ok: boolean;
  xpGained: number;
  combatRank: number;
  martialStat: number;
  staminaCost?: number;
  message?: string;
} {
  return trainCharacterArt(state, "combat");
}

export const TAVERN_DRINK_COST = 15;
export const TAVERN_DRINK_STAMINA_GAIN = 18;

export function hasDrunkInTavernToday(state: WorldState): boolean {
  return hasDailyFlag(state, "tavern_drink_day");
}

/**
 * Real Tavern loop: spend 15 silver (once per day) to restore +12 stamina
 * and overhear a localized market/rival rumor.
 */
export function tavernDrink(
  state: WorldState,
  rng?: DeterministicRNG
): {
  ok: boolean;
  silverSpent: number;
  staminaRestored: number;
  rumor: string | null;
  message: string;
} {
  const player = state.characters[state.playerCharId];
  if (!player) {
    return {
      ok: false,
      silverSpent: 0,
      staminaRestored: 0,
      rumor: null,
      message: t("sim:time.talkInvalidTarget"),
    };
  }
  if (isCharacterImprisoned(state, player.id)) {
    return {
      ok: false,
      silverSpent: 0,
      staminaRestored: 0,
      rumor: null,
      message: t("sim:time.imprisonActionLocked"),
    };
  }
  if (hasDrunkInTavernToday(state)) {
    return {
      ok: false,
      silverSpent: 0,
      staminaRestored: 0,
      rumor: null,
      message: t("sim:time.tavernAlreadyDrunk"),
    };
  }
  if (player.wealth < TAVERN_DRINK_COST) {
    return {
      ok: false,
      silverSpent: 0,
      staminaRestored: 0,
      rumor: null,
      message: t("sim:time.tavernInsufficientSilver", { cost: TAVERN_DRINK_COST }),
    };
  }

  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  player.wealth -= TAVERN_DRINK_COST;
  const before = player.health;
  player.health = clamp(player.health + TAVERN_DRINK_STAMINA_GAIN, 1, player.maxHealth);
  const restored = player.health - before;
  setDailyFlag(state, "tavern_drink_day");

  // Surface a helpful local rumor: either a profitable specialty price or a nearby notable figure
  let rumor: string | null = null;
  const loc = state.locations[player.locationId];
  const allLocs = Object.values(state.locations);
  if (loc && allLocs.length > 1) {
    let bestSpread = 0;
    let bestItemName = "";
    let bestDestName = "";
    let bestDestRegionId = "";
    for (const itemId of loc.specialtyGoods ?? []) {
      const buyPrice = loc.marketPrices[itemId] ?? state.items[itemId]?.basePrice ?? 50;
      for (const other of allLocs) {
        if (other.id === loc.id) continue;
        const sellPrice = other.marketPrices[itemId] ?? 0;
        if (sellPrice - buyPrice > bestSpread) {
          bestSpread = sellPrice - buyPrice;
          bestItemName = state.items[itemId]?.name ?? itemId;
          bestDestName = other.name;
          bestDestRegionId = other.regionId;
        }
      }
    }
    if (bestSpread >= 25 && activeRng.next() < 0.65) {
      if (bestDestRegionId) {
        const intelDurationMult = player.honoraryAccolade
          ? getAccoladeModifiers(player.honoraryAccolade).intelDurationMultiplier
          : 1;
        state.knownMarketRegions = state.knownMarketRegions ?? {};
        state.knownMarketRegions[bestDestRegionId] =
          state.totalDays + Math.round(60 * intelDurationMult);
      }
      rumor = t("sim:time.tavernRumorTrade", {
        item: bestItemName,
        dest: bestDestName,
        profit: bestSpread,
      });
    } else {
      const nearby = Object.values(state.characters)
        .filter((c) => c.alive && c.id !== player.id && (c.isCore || c.rank >= 4 || c.fame >= 260))
        .sort((a, b) => a.id.localeCompare(b.id));
      if (nearby.length > 0) {
        const picked = nearby[Math.floor(activeRng.next() * nearby.length)]!;
        const pLoc = state.locations[picked.locationId];
        rumor = t("sim:time.tavernRumorHero", {
          hero: picked.name,
          loc: pLoc?.name ?? "",
          martial: getEffectiveStats(state, picked).martial,
        });
      }
    }
  }

  state.rngState = activeRng.getState();
  return {
    ok: true,
    silverSpent: TAVERN_DRINK_COST,
    staminaRestored: restored,
    rumor,
    message: rumor
      ? t("sim:time.tavernDrinkWithRumor", {
          cost: TAVERN_DRINK_COST,
          stamina: restored,
          rumor,
        })
      : t("sim:time.tavernDrinkOk", { cost: TAVERN_DRINK_COST, stamina: restored }),
  };
}

/**
 * Study an owned martial manual or an accessible Sect Secret Manual
 * to permanently learn its granted martial card / inner art.
 */
export function hasStudiedManualToday(state: WorldState): boolean {
  return hasDailyFlag(state, "study_manual_day");
}

export function studyManual(
  state: WorldState,
  itemId: string
): {
  ok: boolean;
  learnedCardId?: string;
  learnedInnerArtId?: string;
  message: string;
} {
  const player = state.characters[state.playerCharId];
  const item = state.items[itemId];
  if (!player || !item || item.kind !== "manual") {
    return { ok: false, message: t("sim:time.manualInvalid") };
  }
  if (isCharacterImprisoned(state, player.id)) {
    return { ok: false, message: t("sim:time.imprisonActionLocked") };
  }

  const cardId = item.grantsCardId;
  const innerArtId = item.grantsInnerArtId;
  const alreadyHasCard = !cardId || player.martialCards.includes(cardId);
  const alreadyHasInner = !innerArtId || player.innerArts.includes(innerArtId);
  if (alreadyHasCard && alreadyHasInner) {
    return { ok: false, message: t("sim:time.manualAlreadyMastered", { item: item.name }) };
  }

  if (hasStudiedManualToday(state)) {
    return { ok: false, message: t("sim:time.manualAlreadyToday") };
  }

  const loc = state.locations[player.locationId];
  const ownsManual = player.treasures.includes(itemId);
  const isSectVaultManual = Boolean(loc?.sectManuals?.includes(itemId));
  const sameSectEligible =
    isSectVaultManual &&
    loc?.ownerOrgId &&
    player.orgId === loc.ownerOrgId &&
    (player.rank >= 2 || hasRankAuthority(state, player, "study_manual"));
  const masterEligible =
    isSectVaultManual &&
    Boolean(
      loc?.rulerCharId &&
        state.characters[loc.rulerCharId] &&
        state.characters[loc.rulerCharId]!.affinityToPlayer >= 60
    );

  if (!ownsManual && !sameSectEligible && !masterEligible) {
    return { ok: false, message: t("sim:time.manualLocked") };
  }

  if (player.health < TRAIN_MIN_HEALTH) {
    return {
      ok: false,
      message: t("sim:time.trainLowStamina", {
        health: player.health,
        maxHealth: player.maxHealth,
        minHealth: TRAIN_MIN_HEALTH,
      }),
    };
  }

  player.health = clamp(player.health - TRAIN_STAMINA_COST, 1, player.maxHealth);
  setDailyFlag(state, "study_manual_day");
  let learnedCardId: string | undefined;
  let learnedInnerArtId: string | undefined;
  const unlockedNames: string[] = [];

  if (cardId && !player.martialCards.includes(cardId)) {
    player.martialCards.push(cardId);
    learnedCardId = cardId;
    unlockedNames.push(state.martialCards[cardId]?.name ?? cardId);
  }
  if (innerArtId && !player.innerArts.includes(innerArtId)) {
    player.innerArts.push(innerArtId);
    learnedInnerArtId = innerArtId;
    unlockedNames.push(state.innerArts[innerArtId]?.name ?? innerArtId);
  }

  const studyXpBonusPct = getOrgOfficeTimeModifier(
    state,
    player.orgId,
    player,
    "manualStudyXpBonusPct"
  );
  const studyXpGained = Math.round(25 * (1 + studyXpBonusPct));
  awardCharacterArtXp(state, player, "combat", studyXpGained);

  const msg = t("sim:time.manualStudied", {
    player: player.name,
    item: item.name,
    learned: unlockedNames.join(t("city:shared.listSeparator")),
  });
  appendChronicle(state, msg);
  return { ok: true, learnedCardId, learnedInnerArtId, message: msg };
}

export const MAX_SWORN_SIBLINGS = 4;
export const MAX_COMPANIONS = 2;
export const BASE_MAX_DISCIPLES = 4;

export function getMaxDiscipleCap(master: Character | undefined): number {
  const bonus = master?.honoraryAccolade
    ? getAccoladeModifiers(master.honoraryAccolade).discipleCapBonus
    : 0;
  return BASE_MAX_DISCIPLES + bonus;
}

export function canRecruitDisciple(
  state: WorldState,
  discipleCharId: string,
  masterCharId: string = state.playerCharId
): { ok: boolean; maxDisciples: number; reason?: string } {
  const master = state.characters[masterCharId];
  const disciple = state.characters[discipleCharId];
  const maxDisciples = getMaxDiscipleCap(master);
  if (!master || !disciple || !disciple.alive || master.id === disciple.id) {
    return { ok: false, maxDisciples, reason: t("sim:time.bondInvalidTarget") };
  }
  if (isCharacterImprisoned(state, master.id) || isCharacterImprisoned(state, disciple.id)) {
    return { ok: false, maxDisciples, reason: t("sim:time.imprisonActionLocked") };
  }
  const isLeader = Boolean(
    master.orgId && state.organizations[master.orgId]?.leaderId === master.id
  );
  const canRecruit =
    isLeader ||
    master.rank >= 3 ||
    hasRankAuthority(state, master, "recruit_disciple") ||
    master.arts.combat >= 4;
  if (!canRecruit) {
    return { ok: false, maxDisciples, reason: t("sim:career.commandNeedRank", { rank: 3 }) };
  }
  if (hasVerticalKinOrMentorBond(master, disciple) || isSwornSiblingPair(master, disciple)) {
    return { ok: false, maxDisciples, reason: t("sim:career.discipleEthicsBlocked") };
  }
  if (disciple.affinityToPlayer < 50 && master.id === state.playerCharId) {
    return { ok: false, maxDisciples, reason: t("sim:career.discipleNeedAffinity", { min: 50 }) };
  }
  const existingDisciples = master.discipleIds ?? [];
  if (!existingDisciples.includes(disciple.id) && existingDisciples.length >= maxDisciples) {
    return {
      ok: false,
      maxDisciples,
      reason: t("sim:career.discipleCapReached", { max: maxDisciples }),
    };
  }
  return { ok: true, maxDisciples };
}

export function canSwearBrotherhood(
  state: WorldState,
  targetCharId: string
): { ok: boolean; reason?: string } {
  const player = state.characters[state.playerCharId];
  const target = state.characters[targetCharId];
  if (!player || !target || !target.alive || target.id === player.id) {
    return { ok: false, reason: t("sim:time.bondInvalidTarget") };
  }
  if (isCharacterImprisoned(state, player.id) || isCharacterImprisoned(state, target.id)) {
    return { ok: false, reason: t("sim:time.imprisonActionLocked") };
  }
  if (isSwornSiblingPair(player, target)) {
    return { ok: false, reason: t("sim:time.bondAlreadySworn", { target: target.name }) };
  }
  if (hasVerticalKinOrMentorBond(player, target) !== null) {
    return {
      ok: false,
      reason: t("sim:time.bondBlockedByGeneration", { target: target.name }),
    };
  }
  if ((player.swornSiblings ?? []).length >= MAX_SWORN_SIBLINGS) {
    return { ok: false, reason: t("sim:time.bondSwornLimit", { max: MAX_SWORN_SIBLINGS }) };
  }
  if (target.affinityToPlayer < 75) {
    return {
      ok: false,
      reason: t("sim:time.bondNeedAffinity", { target: target.name, required: 75 }),
    };
  }
  const hasBloodFeud = state.memoryGraph.some(
    (e) =>
      ((e.fromCharId === target.id && e.toCharId === player.id) ||
        (e.fromCharId === player.id && e.toCharId === target.id)) &&
      (e.type === "slain_kin_or_master" || e.type === "betrayal")
  );
  if (hasBloodFeud) {
    return { ok: false, reason: t("sim:time.bondBlockedByFeud", { target: target.name }) };
  }
  return { ok: true };
}

export function swearBrotherhood(
  state: WorldState,
  targetCharId: string
): { ok: boolean; message: string } {
  const check = canSwearBrotherhood(state, targetCharId);
  if (!check.ok) {
    return { ok: false, message: check.reason ?? t("sim:time.bondInvalidTarget") };
  }
  const player = state.characters[state.playerCharId]!;
  const target = state.characters[targetCharId]!;
  player.swornSiblings = player.swornSiblings ?? [];
  target.swornSiblings = target.swornSiblings ?? [];

  player.swornSiblings.push(target.id);
  if (!target.swornSiblings.includes(player.id)) {
    target.swornSiblings.push(player.id);
  }
  target.affinityToPlayer = clamp(target.affinityToPlayer + 10, -100, 100);
  state.memoryGraph.push({
    id: nextMonotonicMemoryId(state),
    fromCharId: target.id,
    toCharId: player.id,
    type: "saved_life",
    weight: 45,
    noteKey: "mem.tavern_toast",
    params: { detail: state.locations[player.locationId]?.name ?? "" },
    createdYear: state.year,
    createdMonth: state.month,
    createdDay: state.day,
  });
  state.statsCounters.memoryEdgesCreated += 1;

  const msg = t("sim:time.bondSwornSuccess", { player: player.name, target: target.name });
  appendChronicle(state, msg);
  return { ok: true, message: msg };
}

export const MASTER_CHANGE_COOLDOWN_DAYS = 30;

export function canApprenticeToMaster(
  state: WorldState,
  masterCharId: string
): { ok: boolean; reason?: string } {
  const player = state.characters[state.playerCharId];
  const master = state.characters[masterCharId];
  if (!player || !master || !master.alive || master.id === player.id) {
    return { ok: false, reason: t("sim:time.bondInvalidTarget") };
  }
  if (isCharacterImprisoned(state, player.id) || isCharacterImprisoned(state, master.id)) {
    return { ok: false, reason: t("sim:time.imprisonActionLocked") };
  }
  if (player.masterId === master.id) {
    return { ok: false, reason: t("sim:time.bondAlreadyMaster", { target: master.name }) };
  }
  const existingVertical = hasVerticalKinOrMentorBond(player, master);
  if (existingVertical === "disciple") {
    return { ok: false, reason: t("sim:time.bondMasterIsDisciple", { target: master.name }) };
  }
  if (existingVertical === "parent" || existingVertical === "child") {
    return { ok: false, reason: t("sim:time.bondMasterIsKin", { target: master.name }) };
  }
  if (isSwornSiblingPair(player, master)) {
    return { ok: false, reason: t("sim:time.bondMasterIsSworn", { target: master.name }) };
  }
  if (
    player.orgId &&
    player.orgId === master.orgId &&
    state.organizations[player.orgId]?.leaderId === player.id
  ) {
    return { ok: false, reason: t("sim:time.bondMasterIsSubordinate", { target: master.name }) };
  }
  const lastApprenticeDay = getActionDay(state, "last_apprentice_day");
  if (
    typeof lastApprenticeDay === "number" &&
    state.totalDays - lastApprenticeDay < MASTER_CHANGE_COOLDOWN_DAYS
  ) {
    const remaining = MASTER_CHANGE_COOLDOWN_DAYS - (state.totalDays - lastApprenticeDay);
    return {
      ok: false,
      reason: t("sim:time.bondMasterCooldown", { days: remaining }),
    };
  }
  if (master.affinityToPlayer < 60) {
    return {
      ok: false,
      reason: t("sim:time.bondNeedAffinity", { target: master.name, required: 60 }),
    };
  }
  const maxDisciples = getMaxDiscipleCap(master);
  const existingDisciples = master.discipleIds ?? [];
  if (!existingDisciples.includes(player.id) && existingDisciples.length >= maxDisciples) {
    return {
      ok: false,
      reason: t("sim:career.discipleCapReached", { max: maxDisciples }),
    };
  }
  const pEff = getEffectiveStats(state, player);
  const mEff = getEffectiveStats(state, master);
  if (mEff.martial <= pEff.martial && mEff.intellect <= pEff.intellect) {
    return { ok: false, reason: t("sim:time.bondMasterNotStronger", { target: master.name }) };
  }
  return { ok: true };
}

export function apprenticeToMaster(
  state: WorldState,
  masterCharId: string
): { ok: boolean; learnedCardId?: string; message: string } {
  const check = canApprenticeToMaster(state, masterCharId);
  if (!check.ok) {
    return { ok: false, message: check.reason ?? t("sim:time.bondInvalidTarget") };
  }
  const player = state.characters[state.playerCharId]!;
  const master = state.characters[masterCharId]!;

  master.discipleIds = master.discipleIds ?? [];
  const wasFormerDisciple = master.discipleIds.includes(player.id);
  player.masterId = master.id;
  setActionDay(state, "last_apprentice_day", state.totalDays);
  if (!wasFormerDisciple) {
    master.discipleIds.push(player.id);
    master.affinityToPlayer = clamp(master.affinityToPlayer + 8, -100, 100);
  }

  let learnedCardId: string | undefined;
  const teachable = master.martialCards.find((cid) => !player.martialCards.includes(cid));
  if (teachable) {
    player.martialCards.push(teachable);
    learnedCardId = teachable;
  }

  if (!wasFormerDisciple) {
    state.memoryGraph.push({
      id: nextMonotonicMemoryId(state),
      fromCharId: player.id,
      toCharId: master.id,
      type: "mentored",
      weight: 35,
      noteKey: "mem.mentored_by_master",
      params: { detail: state.locations[player.locationId]?.name ?? "" },
      createdYear: state.year,
      createdMonth: state.month,
      createdDay: state.day,
    });
    state.statsCounters.memoryEdgesCreated += 1;
  }

  const msg = learnedCardId
    ? t("sim:time.bondMasterSuccessWithCard", {
        player: player.name,
        target: master.name,
        card: state.martialCards[learnedCardId]?.name ?? learnedCardId,
      })
    : t("sim:time.bondMasterSuccess", { player: player.name, target: master.name });
  appendChronicle(state, msg);
  return { ok: true, learnedCardId, message: msg };
}

export function canRecruitCompanion(
  state: WorldState,
  targetCharId: string
): { ok: boolean; reason?: string } {
  const player = state.characters[state.playerCharId];
  const target = state.characters[targetCharId];
  if (!player || !target || !target.alive || target.id === player.id) {
    return { ok: false, reason: t("sim:time.bondInvalidTarget") };
  }
  if (isCharacterImprisoned(state, player.id) || isCharacterImprisoned(state, target.id)) {
    return { ok: false, reason: t("sim:time.imprisonActionLocked") };
  }
  const current = state.playerCompanions ?? [];
  if (current.includes(target.id)) {
    return { ok: false, reason: t("sim:time.companionAlreadyJoined", { target: target.name }) };
  }
  const effCharm = getEffectiveStats(state, player).charm;
  const companionCap = effCharm >= 88 ? MAX_COMPANIONS + 1 : MAX_COMPANIONS;
  if (current.length >= companionCap) {
    return { ok: false, reason: t("sim:time.companionLimit", { max: companionCap }) };
  }
  const isSwornOrDisciple =
    isSwornSiblingPair(player, target) ||
    hasVerticalKinOrMentorBond(player, target) === "disciple" ||
    hasVerticalKinOrMentorBond(player, target) === "child";
  if (!isSwornOrDisciple && target.affinityToPlayer < 65) {
    return {
      ok: false,
      reason: t("sim:time.bondNeedAffinity", { target: target.name, required: 65 }),
    };
  }
  return { ok: true };
}

export function recruitCompanion(
  state: WorldState,
  targetCharId: string
): { ok: boolean; message: string } {
  const check = canRecruitCompanion(state, targetCharId);
  if (!check.ok) {
    return { ok: false, message: check.reason ?? t("sim:time.bondInvalidTarget") };
  }
  const player = state.characters[state.playerCharId]!;
  const target = state.characters[targetCharId]!;
  const current = state.playerCompanions ?? [];

  state.playerCompanions = [...current, target.id];
  target.locationId = player.locationId;
  const msg = t("sim:time.companionJoined", { player: player.name, target: target.name });
  appendChronicle(state, msg);
  return { ok: true, message: msg };
}

export function dismissCompanion(
  state: WorldState,
  targetCharId: string
): { ok: boolean; message: string } {
  const target = state.characters[targetCharId];
  const current = state.playerCompanions ?? [];
  if (!current.includes(targetCharId)) {
    return { ok: false, message: t("sim:time.bondInvalidTarget") };
  }
  state.playerCompanions = current.filter((id) => id !== targetCharId);
  return {
    ok: true,
    message: t("sim:time.companionDismissed", { target: target?.name ?? targetCharId }),
  };
}

export interface ConscriptQuote {
  troopType: TroopType;
  troopName: string;
  requestedAmount: number;
  recruitableAmount: number;
  maxGarrisonCap: number;
  silverCost: number;
  monthlySilverUpkeepDelta: number;
  isRegionalSpecialty: boolean;
  canAfford: boolean;
  paidFromTreasury: boolean;
}

export function getConscriptQuote(
  state: WorldState,
  locationId: string,
  amount = 200,
  troopType: TroopType = "sword_shield"
): ConscriptQuote {
  const player = state.characters[state.playerCharId];
  const loc = state.locations[locationId];
  const allowedTypes = loc ? getRecruitableTroopTypes(state, loc.id) : (["sword_shield"] as TroopType[]);
  const finalType: TroopType = allowedTypes.includes(troopType) ? troopType : "sword_shield";
  const troopDef = state.troopTypes[finalType];
  const troopName = troopDef?.name ?? finalType;

  if (!loc || amount <= 0) {
    return {
      troopType: finalType,
      troopName,
      requestedAmount: Math.max(0, amount),
      recruitableAmount: 0,
      maxGarrisonCap: 0,
      silverCost: 0,
      monthlySilverUpkeepDelta: 0,
      isRegionalSpecialty: false,
      canAfford: false,
      paidFromTreasury: false,
    };
  }

  const maxGarrisonCap = Math.floor(loc.population * 0.25);
  const availableRoom = Math.max(0, maxGarrisonCap - loc.totalGarrison);
  const recruitableAmount = Math.max(
    0,
    Math.min(amount, availableRoom, Math.floor(loc.population * 0.1))
  );

  const region = state.regions[loc.regionId];
  const isRegionalSpecialty = Boolean(region?.troopAffinity?.includes(finalType));
  const upkeepTier = troopDef?.upkeep ?? 2;
  const baseCostPerMan = Math.max(0.45, upkeepTier * 0.32);
  const specialtyMult = isRegionalSpecialty ? 0.85 : 1.0;
  const tacticsArt = player ? getEffectiveArts(state, player).tactics : 1;
  const tacticsMult = 1 - Math.min(0.12, Math.max(0, tacticsArt - 1) * 0.03);

  const effectiveCount = recruitableAmount > 0 ? recruitableAmount : amount;
  const recruitDiscount = getOrgOfficeTimeModifier(
    state,
    loc.ownerOrgId ?? player?.orgId,
    player,
    "recruitCostReductionPct"
  );
  const silverCost = Math.max(
    25,
    Math.round(effectiveCount * baseCostPerMan * specialtyMult * tacticsMult * (1 - recruitDiscount))
  );
  const cfg = getBalanceConfig(state);
  const seasonUpkeepMult =
    state.season === "winter" ? state.seasonalParams.winter.upkeepMultiplier : 1.0;
  const monthlySilverUpkeepDelta = Number(
    (
      effectiveCount *
      upkeepTier *
      cfg.economy.macro.garrisonSilverUpkeepPerTroop *
      seasonUpkeepMult
    ).toFixed(1)
  );
  const paidFromTreasury = loc.treasury >= silverCost;
  const canAfford = paidFromTreasury || (player?.wealth ?? 0) >= silverCost;

  return {
    troopType: finalType,
    troopName,
    requestedAmount: amount,
    recruitableAmount,
    maxGarrisonCap,
    silverCost,
    monthlySilverUpkeepDelta,
    isRegionalSpecialty,
    canAfford,
    paidFromTreasury,
  };
}

/**
 * Player-facing conscription with real ownership, treasury, stamina, regional specialty pricing, and spring warning checks.
 */
export function hasConscriptedAtToday(state: WorldState, locationId: string): boolean {
  return hasDailyFlag(state, `conscript_day_${locationId}`);
}

export function playerConscriptTroops(
  state: WorldState,
  locationId: string,
  amount: number,
  troopType: TroopType = "sword_shield"
): {
  ok: boolean;
  recruited: number;
  troopType?: TroopType;
  silverCost?: number;
  springWarning: boolean;
  message: string;
} {
  const player = state.characters[state.playerCharId];
  const loc = state.locations[locationId];
  if (!player || !loc) {
    return { ok: false, recruited: 0, springWarning: false, message: t("sim:time.conscriptInvalid") };
  }
  if (isCharacterImprisoned(state, player.id)) {
    return {
      ok: false,
      recruited: 0,
      springWarning: false,
      message: t("sim:time.imprisonActionLocked"),
    };
  }
  const controlsCity =
    loc.rulerCharId === player.id || (Boolean(player.orgId) && loc.ownerOrgId === player.orgId);
  if (!controlsCity) {
    return {
      ok: false,
      recruited: 0,
      springWarning: false,
      message: t("sim:time.conscriptNoAuthority", { loc: loc.name }),
    };
  }
  const isLeader = Boolean(
    player.orgId && state.organizations[player.orgId]?.leaderId === player.id
  );
  const hasConscriptAuthority =
    loc.rulerCharId === player.id ||
    isLeader ||
    player.rank >= 2 ||
    hasRankAuthority(state, player, "govern_city") ||
    hasRankAuthority(state, player, "command_army") ||
    hasRankAuthority(state, player, "lead_squad") ||
    hasRankAuthority(state, player, "uprising");
  if (!hasConscriptAuthority) {
    return {
      ok: false,
      recruited: 0,
      springWarning: false,
      message: t("sim:time.conscriptRankTooLow", { loc: loc.name }),
    };
  }
  if (hasConscriptedAtToday(state, loc.id)) {
    return {
      ok: false,
      recruited: 0,
      springWarning: false,
      message: t("sim:time.conscriptAlreadyToday", { loc: loc.name }),
    };
  }
  if (player.health < 16) {
    return {
      ok: false,
      recruited: 0,
      springWarning: false,
      message: t("sim:time.trainLowStamina", {
        health: player.health,
        maxHealth: player.maxHealth,
        minHealth: 16,
      }),
    };
  }
  const quote = getConscriptQuote(state, locationId, amount, troopType);
  if (quote.recruitableAmount <= 0) {
    return {
      ok: false,
      recruited: 0,
      troopType: quote.troopType,
      silverCost: 0,
      springWarning: false,
      message: t("city:cityScroll.gov.conscriptFail"),
    };
  }
  if (!quote.canAfford) {
    return {
      ok: false,
      recruited: 0,
      troopType: quote.troopType,
      silverCost: quote.silverCost,
      springWarning: false,
      message: t("sim:time.conscriptInsufficientFunds", { cost: quote.silverCost }),
    };
  }
  const recruited = conscriptTroops(state, locationId, quote.recruitableAmount, quote.troopType);
  if (recruited <= 0) {
    return {
      ok: false,
      recruited: 0,
      troopType: quote.troopType,
      silverCost: 0,
      springWarning: false,
      message: t("city:cityScroll.gov.conscriptFail"),
    };
  }
  if (loc.treasury >= quote.silverCost) {
    loc.treasury -= quote.silverCost;
  } else {
    player.wealth -= quote.silverCost;
  }
  player.health = clamp(player.health - 12, 1, player.maxHealth);
  setDailyFlag(state, `conscript_day_${loc.id}`);
  addSideCharacterMerit(state, player.id, "domestic", 18);
  awardCharacterArtXp(state, player, "tactics", 18);
  const springWarning = state.season === "spring";
  return {
    ok: true,
    recruited,
    troopType: quote.troopType,
    silverCost: quote.silverCost,
    springWarning,
    message: springWarning
      ? t("sim:time.conscriptTypedSpringWarn", {
          loc: loc.name,
          troop: quote.troopName,
          count: recruited,
          cost: quote.silverCost,
        })
      : t("sim:time.conscriptTypedSuccess", {
          loc: loc.name,
          troop: quote.troopName,
          count: recruited,
          cost: quote.silverCost,
        }),
  };
}

export function hasAttemptedJailbreakToday(
  state: WorldState,
  charId = state.playerCharId
): boolean {
  return hasDailyFlag(state, `jailbreak_day_${charId}`);
}

/**
 * Resolves an active defeat-adventure imprisonment via ransom or stealth/martial jailbreak.
 */
export function resolveImprisonment(
  state: WorldState,
  choice: "ransom" | "jailbreak",
  rng?: DeterministicRNG
): { ok: boolean; escaped: boolean; message: string } {
  const player = state.characters[state.playerCharId];
  if (!player) return { ok: false, escaped: false, message: t("sim:time.bondInvalidTarget") };
  if (!isCharacterImprisoned(state, player.id)) {
    return { ok: false, escaped: true, message: t("sim:time.notImprisoned") };
  }

  if (choice === "ransom") {
    const ransomCost = 250;
    if (player.wealth < ransomCost) {
      return { ok: false, escaped: false, message: t("sim:time.imprisonRansomPoor", { cost: ransomCost }) };
    }
    player.wealth -= ransomCost;
    setCharacterImprisoned(state, player.id, false);
    state.confidantJailbreakBonus = 0;
    const msg = t("sim:time.imprisonRansomOk", { player: player.name, cost: ransomCost });
    appendChronicle(state, msg);
    return { ok: true, escaped: true, message: msg };
  }

  if (hasAttemptedJailbreakToday(state, player.id)) {
    return {
      ok: false,
      escaped: false,
      message: t("sim:time.imprisonJailbreakCooldown"),
    };
  }
  if (player.health < 20) {
    return {
      ok: false,
      escaped: false,
      message: t("sim:time.trainLowStamina", {
        health: player.health,
        maxHealth: player.maxHealth,
        minHealth: 20,
      }),
    };
  }

  setDailyFlag(state, `jailbreak_day_${player.id}`);
  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  const effArts = getEffectiveArts(state, player);
  const effStats = getEffectiveStats(state, player);
  const jbBonus = getCharacterJailbreakBonus(state, player.id);
  const confidantBonusPct = Math.max(0, state.confidantJailbreakBonus ?? 0) / 100;
  const infilBonusPct = player.honoraryAccolade
    ? getAccoladeModifiers(player.honoraryAccolade).infiltrationBonusPct / 100
    : 0;
  if (state.confidantJailbreakBonus) {
    state.confidantJailbreakBonus = 0;
  }
  const chance = clamp(
    0.45 +
      effArts.stealth * 0.08 +
      effStats.martial * 0.003 +
      jbBonus * 0.1 +
      confidantBonusPct +
      infilBonusPct,
    0.35,
    0.92
  );
  const escaped = activeRng.next() < chance;
  state.rngState = activeRng.getState();

  if (escaped) {
    setCharacterImprisoned(state, player.id, false);
    player.fame = clamp(player.fame + 25, 0, 10_000);
    const msg = t("sim:time.imprisonJailbreakOk", { player: player.name });
    appendChronicle(state, msg);
    return { ok: true, escaped: true, message: msg };
  }
  player.health = clamp(player.health - 15, 5, player.maxHealth);
  return { ok: true, escaped: false, message: t("sim:time.imprisonJailbreakFail") };
}

export function restInPrisonDay(
  state: WorldState,
  hooks?: SimHooks,
  narrative: NarrativeProvider = defaultNarrativeProvider
): { healed: number; health: number; daysAdvanced: number; released: boolean; message: string } {
  const player = state.characters[state.playerCharId];
  if (!player) {
    return { healed: 0, health: 0, daysAdvanced: 0, released: false, message: "" };
  }
  const ticked = tickDay(state, hooks, narrative);
  if (!ticked) {
    return {
      healed: 0,
      health: player.health,
      daysAdvanced: 0,
      released: !isCharacterImprisoned(state, player.id),
      message: "",
    };
  }
  const activePlayer = state.characters[state.playerCharId] ?? player;
  const before = activePlayer.health;
  activePlayer.health = clamp(activePlayer.health + 35, 0, activePlayer.maxHealth);
  const healed = activePlayer.health - before;
  const released = !isCharacterImprisoned(state, activePlayer.id);
  const message = released
    ? t("sim:time.imprisonReleasedTerm", { player: activePlayer.name })
    : t("sim:time.restHealed", { name: activePlayer.name, healed });
  return {
    healed,
    health: activePlayer.health,
    daysAdvanced: 1,
    released,
    message,
  };
}

export function getBlacksmithItemPrice(
  state: WorldState,
  itemId: string,
  locationId?: string
): {
  price: number;
  available: boolean;
  soldOut: boolean;
  cityRestricted: boolean;
  reason?: string;
} {
  const player = state.characters[state.playerCharId];
  const item = state.items[itemId];
  if (!item || (item.kind !== "weapon" && item.kind !== "armor" && item.kind !== "steed")) {
    return {
      price: 0,
      available: false,
      soldOut: false,
      cityRestricted: false,
      reason: t("sim:time.blacksmithInvalidItem"),
    };
  }
  const locId = locationId ?? player?.locationId;
  const loc = locId ? state.locations[locId] : undefined;
  const region = loc ? state.regions[loc.regionId] : undefined;
  const ownerOrg = loc?.ownerOrgId ? state.organizations[loc.ownerOrgId] : undefined;

  const isAtWar = Boolean(ownerOrg && ownerOrg.atWarWith.length > 0);
  const hasIronOrSteedSpecialty = Boolean(
    region?.specialties.some((sid) => {
      const sp = state.items[sid];
      return sp && (sid.includes("iron") || sid.includes("steel") || sid.includes("horse"));
    })
  );
  const warMult = isAtWar ? 1.15 : 1.0;
  const forgeMult = hasIronOrSteedSpecialty ? 0.92 : 1.0;
  const disorderMult = loc && loc.order < 40 ? 1.1 : 1.0;
  const rawPrice = Math.round(item.basePrice * warMult * forgeMult * disorderMult);
  const price = Math.max(
    Math.round(item.basePrice * 0.9),
    rawPrice,
    loc?.marketPrices[itemId] ?? 0
  );

  if (item.tier >= 3) {
    const alreadyOwnedOrBought =
      Boolean(player?.treasures.includes(item.id)) ||
      typeof getActionDay(state, `blacksmith_t3_${item.id}`) === "number";
    if (alreadyOwnedOrBought) {
      return {
        price,
        available: false,
        soldOut: true,
        cityRestricted: false,
        reason: t("sim:time.blacksmithTier3SoldOut", { item: item.name }),
      };
    }
    const majorHub =
      !loc ||
      loc.type === "city" ||
      loc.type === "sect" ||
      loc.type === "pass" ||
      loc.prosperity >= 65;
    if (!majorHub) {
      return {
        price,
        available: false,
        soldOut: false,
        cityRestricted: true,
        reason: t("sim:time.blacksmithTier3Restricted"),
      };
    }
  }

  return { price, available: true, soldOut: false, cityRestricted: false };
}

export function visitBlacksmith(
  state: WorldState,
  action: "buy" | "equip",
  itemId: string
): { ok: boolean; pricePaid?: number; message: string } {
  const player = state.characters[state.playerCharId];
  const item = state.items[itemId];
  if (!player || !item) return { ok: false, message: t("sim:time.blacksmithInvalidItem") };
  if (isCharacterImprisoned(state, player.id)) {
    return { ok: false, message: t("sim:time.imprisonActionLocked") };
  }

  if (action === "buy") {
    const quote = getBlacksmithItemPrice(state, itemId, player.locationId);
    if (!quote.available) {
      return {
        ok: false,
        message: quote.reason ?? t("sim:time.blacksmithInvalidItem"),
      };
    }
    if (player.wealth < quote.price) {
      return { ok: false, message: t("sim:time.blacksmithInsufficientSilver") };
    }
    player.wealth -= quote.price;
    player.treasures.push(item.id);
    if (item.tier >= 3) {
      setActionDay(state, `blacksmith_t3_${item.id}`, state.totalDays);
    }
    return {
      ok: true,
      pricePaid: quote.price,
      message: t("sim:time.blacksmithBought", { item: item.name }),
    };
  }

  if (!player.treasures.includes(item.id)) {
    return { ok: false, message: t("sim:time.blacksmithNotOwned") };
  }
  if (item.kind === "weapon") {
    player.equippedWeaponId = item.id;
  } else if (item.kind === "armor") {
    player.equippedArmorId = item.id;
  } else if (item.kind === "steed") {
    player.equippedSteedId = item.id;
  } else {
    return { ok: false, message: t("sim:time.blacksmithNotEquippable") };
  }
  return { ok: true, message: t("sim:time.blacksmithEquipped", { item: item.name }) };
}

export function getEffectiveMarketSpotBuyPrice(
  state: WorldState,
  itemId: string,
  locationId?: string,
  charId: string = state.playerCharId
): number {
  const actor = state.characters[charId];
  const loc = state.locations[locationId ?? actor?.locationId ?? ""];
  const rawPrice = loc?.marketPrices[itemId] ?? state.items[itemId]?.basePrice ?? 50;
  const effCommerce = actor ? getEffectiveArts(state, actor).commerce : 1;
  const buyDiscount = 1 - Math.min(0.06, Math.max(0, effCommerce - 1) * 0.015);
  return Math.max(5, Math.round(rawPrice * buyDiscount));
}

export function buyMarketItem(
  state: WorldState,
  itemId: string,
  quantity = 1
): { ok: boolean; totalCost: number; message: string } {
  const player = state.characters[state.playerCharId];
  if (!player || quantity <= 0) return { ok: false, totalCost: 0, message: t("sim:time.marketInvalidQty") };
  if (isCharacterImprisoned(state, player.id)) {
    return { ok: false, totalCost: 0, message: t("sim:time.imprisonActionLocked") };
  }
  const loc = state.locations[player.locationId];
  if (!loc) return { ok: false, totalCost: 0, message: t("sim:time.marketInvalidLocation") };

  const stock = loc.marketStock[itemId] ?? 0;
  if (stock < quantity) {
    return { ok: false, totalCost: 0, message: t("sim:time.marketInsufficientStock") };
  }
  const unitPrice = getEffectiveMarketSpotBuyPrice(state, itemId, loc.id, player.id);
  const totalCost = unitPrice * quantity;
  if (player.wealth < totalCost) {
    return { ok: false, totalCost: 0, message: t("sim:time.marketInsufficientFunds") };
  }

  player.wealth -= totalCost;
  loc.marketStock[itemId] = stock - quantity;
  state.vars[`mkt_buy_price_${loc.id}_${itemId}`] = unitPrice;
  state.vars[`mkt_buy_day_${loc.id}_${itemId}`] = state.totalDays;
  applyMarketTradePriceImpact(state, loc, itemId, quantity, "buy");
  for (let i = 0; i < quantity; i++) {
    player.treasures.push(itemId);
  }
  const prevBuyVol = Number(state.vars[`mkt_vol_${loc.id}`] ?? 0);
  const nextBuyVol = prevBuyVol + totalCost;
  state.vars[`mkt_vol_${loc.id}`] = nextBuyVol;
  if (quantity >= 1 && (totalCost >= 35 || nextBuyVol >= 80)) {
    recordCouncilMissionProgress(state, player.id, "trade", loc.id);
  }
  const name = state.items[itemId]?.name ?? itemId;
  return {
    ok: true,
    totalCost,
    message: t("sim:time.marketBought", { item: name, qty: quantity, cost: totalCost }),
  };
}

export function sellMarketItem(
  state: WorldState,
  itemId: string,
  quantity = 1
): { ok: boolean; revenue: number; message: string } {
  const player = state.characters[state.playerCharId];
  if (!player || quantity <= 0) return { ok: false, revenue: 0, message: t("sim:time.marketInvalidQty") };
  if (isCharacterImprisoned(state, player.id)) {
    return { ok: false, revenue: 0, message: t("sim:time.imprisonActionLocked") };
  }
  const loc = state.locations[player.locationId];
  if (!loc) return { ok: false, revenue: 0, message: t("sim:time.marketInvalidLocation") };

  let ownedCount = 0;
  for (const tItem of player.treasures) {
    if (tItem === itemId) ownedCount += 1;
  }
  if (ownedCount < quantity) {
    return { ok: false, revenue: 0, message: t("sim:time.marketInsufficientInventory") };
  }

  let removed = 0;
  player.treasures = player.treasures.filter((tItem) => {
    if (tItem === itemId && removed < quantity) {
      removed += 1;
      return false;
    }
    return true;
  });

  // Auto-unequip if the last copy of an equipped weapon/armor/steed was sold
  if (!player.treasures.includes(itemId)) {
    if (player.equippedWeaponId === itemId) player.equippedWeaponId = undefined;
    if (player.equippedArmorId === itemId) player.equippedArmorId = undefined;
    if (player.equippedSteedId === itemId) player.equippedSteedId = undefined;
  }

  const itemDef = state.items[itemId];
  const isGearOrRelic =
    itemDef &&
    (itemDef.kind === "weapon" ||
      itemDef.kind === "armor" ||
      itemDef.kind === "steed" ||
      itemDef.kind === "manual" ||
      itemDef.kind === "treasure");
  const marketOrBase = loc.marketPrices[itemId] ?? itemDef?.basePrice ?? 50;
  let revenue = 0;
  if (isGearOrRelic && itemDef) {
    // Secondhand gear/relic resale is capped strictly below forge/base price to prevent Blacksmith -> Market arbitrage
    const unitPrice = Math.max(
      5,
      Math.min(Math.round(itemDef.basePrice * 0.72), Math.round(marketOrBase * 0.82))
    );
    revenue = unitPrice * quantity;
  } else {
    const effCommerce = getEffectiveArts(state, player).commerce;
    const sellFactor = Math.min(0.93, 0.87 + Math.max(0, effCommerce - 1) * 0.015);
    const baseSameCityCap = Math.max(
      5,
      Math.round(marketOrBase * (1 - Math.min(0.06, Math.max(0, effCommerce - 1) * 0.015))) - 1
    );
    const boughtHereDay = Number(state.vars[`mkt_buy_day_${loc.id}_${itemId}`] ?? -999);
    const boughtHerePrice = Number(state.vars[`mkt_buy_price_${loc.id}_${itemId}`] ?? 0);
    const boughtHereRecently =
      Number.isFinite(boughtHereDay) &&
      state.totalDays - boughtHereDay <= 30 &&
      boughtHerePrice > 0;
    const sameCityBuyCap = boughtHereRecently
      ? Math.min(baseSameCityCap, Math.max(5, boughtHerePrice - 1))
      : baseSameCityCap;

    const baseUnitPrice = Math.max(
      5,
      Math.min(sameCityBuyCap, Math.round(marketOrBase * sellFactor))
    );
    const availSlips = player.saltVoucherCount ?? 0;
    if (isSaltOrTeaGood(itemId) && availSlips > 0 && !boughtHereRecently) {
      const coveredUnitPrice = Math.max(
        5,
        Math.min(sameCityBuyCap, Math.round(baseUnitPrice * 1.22))
      );
      if (coveredUnitPrice > baseUnitPrice) {
        const usedSlips = Math.min(availSlips, Math.ceil(quantity / VOUCHER_UNITS_PER_SLIP));
        const coveredQty = Math.min(quantity, usedSlips * VOUCHER_UNITS_PER_SLIP);
        const uncoveredQty = quantity - coveredQty;
        player.saltVoucherCount = Math.max(0, availSlips - usedSlips);
        revenue = coveredUnitPrice * coveredQty + baseUnitPrice * uncoveredQty;
      } else {
        revenue = baseUnitPrice * quantity;
      }
    } else {
      revenue = baseUnitPrice * quantity;
    }
  }

  player.wealth += revenue;
  if (!isGearOrRelic) {
    loc.marketStock[itemId] = (loc.marketStock[itemId] ?? 0) + quantity;
    applyMarketTradePriceImpact(state, loc, itemId, quantity, "sell");
  }
  const prevSellVol = Number(state.vars[`mkt_vol_${loc.id}`] ?? 0);
  const nextSellVol = prevSellVol + revenue;
  state.vars[`mkt_vol_${loc.id}`] = nextSellVol;
  if (quantity >= 1 && (revenue >= 30 || nextSellVol >= 80)) {
    recordCouncilMissionProgress(state, player.id, "trade", loc.id);
  }
  const name = itemDef?.name ?? itemId;
  return {
    ok: true,
    revenue,
    message: t("sim:time.marketSold", { item: name, qty: quantity, revenue }),
  };
}

export function getLocationGazette(state: WorldState, locationId?: string): GazetteEntry[] {
  const loc = locationId ? state.locations[locationId] : undefined;
  const entries = state.gazette.slice().reverse();
  if (!loc) return entries.slice(0, 20);
  const regional = entries.filter(
    (g) => g.locationId === loc.id || g.regionId === loc.regionId || !g.regionId
  );
  return (regional.length > 0 ? regional : entries).slice(0, 20);
}

export function getResidentsAtLocation(state: WorldState, locationId: string): Character[] {
  return Object.values(state.characters)
    .filter((c) => c.alive && c.locationId === locationId)
    .sort((a, b) => {
      if (a.id === state.playerCharId) return -1;
      if (b.id === state.playerCharId) return 1;
      if (b.rank !== a.rank) return b.rank - a.rank;
      return a.id.localeCompare(b.id);
    });
}

export function getCovertInfiltrationChance(
  state: WorldState,
  actorCharId: string = state.playerCharId,
  baseChance = 0.5
): number {
  const actor = state.characters[actorCharId];
  if (!actor) return clamp(baseChance, 0.05, 0.95);
  const effArts = getEffectiveArts(state, actor);
  const infilBonus = actor.honoraryAccolade
    ? getAccoladeModifiers(actor.honoraryAccolade).infiltrationBonusPct / 100
    : 0;
  return clamp(baseChance + Math.max(0, effArts.stealth - 1) * 0.06 + infilBonus, 0.05, 0.95);
}

export const LITERARY_GATHERING_COST = 80;
export const LITERARY_GATHERING_STAMINA_COST = 10;
export const LITERARY_GATHERING_COOLDOWN_DAYS = 12;
export const LITERARY_GATHERING_MIN_AFFINITY = 20;

export function hostLiteraryGathering(
  state: WorldState,
  guestCharId: string,
  theme: LiteraryGatheringTheme = "wine_discourse",
  actorCharId: string = state.playerCharId
): {
  ok: boolean;
  affinityDelta: number;
  grantedRecommendationOrgId: string | null;
  boostedStat: keyof CharacterStats | null;
  message: string;
} {
  const actor = state.characters[actorCharId];
  const guest = state.characters[guestCharId];
  if (!actor || !actor.alive || !guest || !guest.alive || actor.id === guest.id) {
    return {
      ok: false,
      affinityDelta: 0,
      grantedRecommendationOrgId: null,
      boostedStat: null,
      message: t("sim:gathering.invalidGuest"),
    };
  }
  if (isCharacterImprisoned(state, actor.id) || isCharacterImprisoned(state, guest.id)) {
    return {
      ok: false,
      affinityDelta: 0,
      grantedRecommendationOrgId: null,
      boostedStat: null,
      message: t("sim:time.imprisonActionLocked"),
    };
  }
  if (actor.locationId !== guest.locationId) {
    return {
      ok: false,
      affinityDelta: 0,
      grantedRecommendationOrgId: null,
      boostedStat: null,
      message: t("sim:gathering.notSameCity", { name: guest.name }),
    };
  }

  const cdKey = `literary_gathering_day_${actor.id}`;
  const lastDay = state.vars[cdKey];
  if (
    typeof lastDay === "number" &&
    state.totalDays - lastDay < LITERARY_GATHERING_COOLDOWN_DAYS
  ) {
    const days = LITERARY_GATHERING_COOLDOWN_DAYS - (state.totalDays - lastDay);
    return {
      ok: false,
      affinityDelta: 0,
      grantedRecommendationOrgId: null,
      boostedStat: null,
      message: t("sim:gathering.cooldown", { days }),
    };
  }

  if (actor.wealth < LITERARY_GATHERING_COST) {
    return {
      ok: false,
      affinityDelta: 0,
      grantedRecommendationOrgId: null,
      boostedStat: null,
      message: t("sim:gathering.insufficientSilver", { cost: LITERARY_GATHERING_COST }),
    };
  }

  if (actor.health < LITERARY_GATHERING_STAMINA_COST) {
    return {
      ok: false,
      affinityDelta: 0,
      grantedRecommendationOrgId: null,
      boostedStat: null,
      message: t("sim:time.trainLowStamina", {
        health: actor.health,
        maxHealth: actor.maxHealth,
        minHealth: LITERARY_GATHERING_STAMINA_COST,
      }),
    };
  }

  const sameOrg = Boolean(actor.orgId && actor.orgId === guest.orgId);
  const isScholarActor =
    (actor.traits ?? []).some((tid) => tid.toLowerCase().includes("scholar")) ||
    actor.honoraryAccolade === "zhaowen_scholar" ||
    actor.honoraryAccolade === "zichen_scholar" ||
    actor.honoraryAccolade === "zichen_grand_scholar";
  if (guest.affinityToPlayer < LITERARY_GATHERING_MIN_AFFINITY && !sameOrg && !isScholarActor) {
    return {
      ok: false,
      affinityDelta: 0,
      grantedRecommendationOrgId: null,
      boostedStat: null,
      message: t("sim:gathering.lowAffinity", {
        name: guest.name,
        min: LITERARY_GATHERING_MIN_AFFINITY,
      }),
    };
  }

  actor.wealth = Math.max(0, actor.wealth - LITERARY_GATHERING_COST);
  actor.health = clamp(actor.health - LITERARY_GATHERING_STAMINA_COST, 1, actor.maxHealth);
  state.vars[cdKey] = state.totalDays;

  const effActor = getEffectiveStats(state, actor);
  const effGuest = getEffectiveStats(state, guest);
  let affinityDelta = 12;
  if (isScholarActor || effActor.intellect >= 75 || effActor.charm >= 75) {
    affinityDelta += 4;
  }
  if (
    (theme === "winding_stream_poetry" && (effGuest.charm >= 75 || effGuest.intellect >= 75)) ||
    (theme === "military_commentary" && (effGuest.command >= 75 || effGuest.martial >= 75)) ||
    (theme === "wine_discourse" && (effGuest.politics >= 75 || guest.rank >= 3))
  ) {
    affinityDelta += 2;
  }
  affinityDelta = clamp(affinityDelta, 12, 18);

  guest.affinityToPlayer = clamp(guest.affinityToPlayer + affinityDelta, -100, 100);
  const newAffinity = guest.affinityToPlayer;

  let grantedRecommendationOrgId: string | null = null;
  if (
    guest.rank >= 3 &&
    guest.orgId &&
    guest.orgId !== actor.orgId &&
    newAffinity >= 65
  ) {
    actor.recommendationOrgIds = actor.recommendationOrgIds ?? [];
    if (!actor.recommendationOrgIds.includes(guest.orgId)) {
      actor.recommendationOrgIds.push(guest.orgId);
      grantedRecommendationOrgId = guest.orgId;
    }
  }

  let boostedStat: keyof CharacterStats | null = null;
  const manuscriptGate = theme === "military_commentary" ? 65 : 75;
  if (newAffinity >= manuscriptGate) {
    const statOrder: Array<keyof CharacterStats> =
      theme === "military_commentary"
        ? ["command", "martial", "intellect", "politics", "charm"]
        : theme === "winding_stream_poetry"
        ? ["charm", "intellect", "politics", "command", "martial"]
        : ["politics", "intellect", "charm", "command", "martial"];
    let bestStat: keyof CharacterStats | null = null;
    let bestGuestVal = -1;
    for (const sKey of statOrder) {
      const gVal = guest.stats[sKey];
      const aVal = actor.stats[sKey];
      if (gVal >= 82 && gVal > aVal && aVal < 98) {
        if (gVal > bestGuestVal) {
          bestGuestVal = gVal;
          bestStat = sKey;
        }
      }
    }
    if (bestStat) {
      actor.stats[bestStat] = clamp(actor.stats[bestStat] + 1, 1, 98);
      boostedStat = bestStat;
    }
  }

  awardCharacterArtXp(state, actor, "rhetoric", 18);

  const themeLabel = t(`sim:gathering.theme.${theme}`);
  const parts: string[] = [
    t("sim:gathering.successBase", {
      guest: guest.name,
      theme: themeLabel,
      affinity: affinityDelta,
    }),
  ];
  if (grantedRecommendationOrgId) {
    const recOrgName =
      state.organizations[grantedRecommendationOrgId]?.name ?? grantedRecommendationOrgId;
    parts.push(
      t("sim:gathering.recommendationGranted", {
        guest: guest.name,
        org: recOrgName,
      })
    );
  }
  if (boostedStat) {
    parts.push(
      t("sim:gathering.manuscriptGranted", {
        guest: guest.name,
        stat: t(`common:stats.full.${boostedStat}`),
        value: actor.stats[boostedStat],
      })
    );
  }

  appendChronicle(
    state,
    t("sim:gathering.chronicle", {
      actor: actor.name,
      guest: guest.name,
      theme: themeLabel,
    })
  );

  return {
    ok: true,
    affinityDelta,
    grantedRecommendationOrgId,
    boostedStat,
    message: parts.join(" "),
  };
}
