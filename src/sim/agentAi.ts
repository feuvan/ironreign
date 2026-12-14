// Autonomous 120-150 NPC & 4-organization AI evolution, MemoryGraph-driven diplomacy/vendettas,
// carrying capacity, successor promotion, peasant uprisings, and world replenishment.
// Zero imports from React, DOM, Canvas, WebGL, Audio, or MyGo IPC.
// Zero hardcoded pack/character/city/sect IDs or names.

import { t } from "../i18n/core";
import {
  applyMonthlyEconomyAndUpkeep,
  calculateTradeProfit,
  dispatchCaravanSquad,
  MAX_GRANARY_CAP,
  MAX_POPULATION_CAP,
  MAX_TREASURY_CAP,
  MAX_TROOPS_CAP,
  recalculateMarketPrices,
  settleCaravan,
} from "./economy";
import { executeMonthlyDelegations } from "./career";
import { resolveAiPeaceTreaties } from "./diplomacy";
import { defaultNarrativeProvider } from "./narrative";
import { DeterministicRNG } from "./rng";
import { getAiExpeditionWeight, pathfind } from "./timeEngine";
import type {
  Character,
  Location,
  MemoryEdgeType,
  NarrativeProvider,
  Organization,
  SimHooks,
  Squad,
  TrackId,
  TroopStack,
  TroopType,
  WorldState,
} from "./types";

export const MIN_ALIVE_NPCS = 110;
export const TARGET_REPLENISH_NPCS = 126;
export const MAX_ALIVE_NPCS = 180;
export const MAX_ACTIVE_AI_SQUADS = 18;

function getNamePool(key: string): string[] {
  return t(key)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

function safeInt(v: number, min: number, max: number): number {
  return Math.round(clamp(v, min, max));
}

function pickWeightedMemoryEdge(
  edges: WorldState["memoryGraph"],
  rng: DeterministicRNG
): WorldState["memoryGraph"][number] | undefined {
  if (edges.length === 0) return undefined;
  const sorted = edges
    .slice()
    .sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id));
  const totalWeight = sorted.reduce((sum, e) => sum + Math.max(1, e.weight), 0);
  let roll = rng.next() * totalWeight;
  for (const edge of sorted) {
    roll -= Math.max(1, edge.weight);
    if (roll <= 0) return edge;
  }
  return sorted[0];
}

function runLivingNpcRoamingAndGrowth(
  state: WorldState,
  rng: DeterministicRNG
): void {
  const companionSet = new Set(state.playerCompanions ?? []);
  const adjMap = new Map<string, string[]>();
  for (const edge of [...state.roads, ...state.trails]) {
    if (!adjMap.has(edge.from)) adjMap.set(edge.from, []);
    if (!adjMap.has(edge.to)) adjMap.set(edge.to, []);
    adjMap.get(edge.from)!.push(edge.to);
    adjMap.get(edge.to)!.push(edge.from);
  }

  // Prefer core/notable living non-player, non-companion NPCs who are not rulers locked to a throne
  const candidates = Object.values(state.characters)
    .filter((c) => {
      if (!c.alive || c.id === state.playerCharId || companionSet.has(c.id)) return false;
      const loc = state.locations[c.locationId];
      if (loc && loc.rulerCharId === c.id) return false;
      return true;
    })
    .sort((a, b) => b.fame - a.fame || a.id.localeCompare(b.id));

  if (candidates.length === 0) return;

  const roamPoolSize = Math.min(candidates.length, 32);
  const activeCount = Math.min(8, roamPoolSize);
  let rumorWritten = false;

  for (let i = 0; i < activeCount; i++) {
    const idx = Math.floor(rng.next() * roamPoolSize);
    const npc = candidates[idx];
    if (!npc) continue;

    const neighbors = adjMap.get(npc.locationId) ?? [];
    if (neighbors.length > 0 && rng.next() < 0.7) {
      const nextLocId = neighbors[Math.floor(rng.next() * neighbors.length)]!;
      const nextLoc = state.locations[nextLocId];
      if (nextLoc) {
        npc.locationId = nextLoc.id;
        npc.fame = clamp(npc.fame + 3, 0, 100_000);
        if (!rumorWritten && npc.fame >= 40) {
          rumorWritten = true;
          state.gazette.push({
            id: `gaz_roam_${state.totalDays}_${state.gazette.length + 1}`,
            year: state.year,
            month: state.month,
            day: state.day,
            regionId: nextLoc.regionId,
            locationId: nextLoc.id,
            category: "jianghu",
            templateKey: "agentAi.npcRoam",
            params: { actor: npc.name, location: nextLoc.name },
            text: t("sim:agentAi.npcRoamRumor", {
              actor: npc.name,
              location: nextLoc.name,
            }),
          });
        }
      }
    } else {
      // Quiet self-cultivation / study at current city
      if (npc.track === "sect" || npc.track === "outlaw") {
        npc.stats.martial = clamp(npc.stats.martial + 1, 1, 100);
      } else if (npc.track === "merchant") {
        npc.wealth = clamp(npc.wealth + 45, 0, MAX_TREASURY_CAP);
      } else {
        npc.stats.intellect = clamp(npc.stats.intellect + 1, 1, 100);
      }
      npc.fame = clamp(npc.fame + 2, 0, 100_000);
    }
  }
}

function pushMemoryEdge(
  state: WorldState,
  fromCharId: string,
  toCharId: string,
  type: MemoryEdgeType,
  weight: number,
  noteKey: string,
  params?: Record<string, string | number>
): void {
  if (!fromCharId || !toCharId || fromCharId === toCharId) return;
  if (!state.characters[fromCharId] || !state.characters[toCharId]) return;
  state.memoryGraph.push({
    id: `mem_ai_${state.totalDays}_${state.memoryGraph.length + 1}`,
    fromCharId,
    toCharId,
    type,
    weight: Math.max(1, Math.round(weight)),
    noteKey,
    params,
    createdYear: state.year,
    createdMonth: state.month,
    createdDay: state.day,
  });
  state.statsCounters.memoryEdgesCreated += 1;
}

function resolveAiArmyAssault(
  state: WorldState,
  squad: Squad,
  destLoc: Location,
  rng: DeterministicRNG,
  narrative: NarrativeProvider
): void {
  const attackerOrg = squad.orgId ? state.organizations[squad.orgId] : undefined;
  const defenderOrg = destLoc.ownerOrgId
    ? state.organizations[destLoc.ownerOrgId]
    : undefined;
  if (!attackerOrg || !destLoc.ownerOrgId || destLoc.ownerOrgId === attackerOrg.id) {
    delete state.squads[squad.id];
    return;
  }

  const isHostile =
    attackerOrg.atWarWith.includes(destLoc.ownerOrgId) ||
    (attackerOrg.relations[destLoc.ownerOrgId] ?? 0) < -25 ||
    attackerOrg.track === "outlaw";
  if (!isHostile) {
    delete state.squads[squad.id];
    return;
  }

  const attackerCmd = state.characters[squad.ownerCharId];
  const defenderCmd = destLoc.rulerCharId
    ? state.characters[destLoc.rulerCharId]
    : undefined;

  const atkTroops = (squad.troops ?? []).reduce((s, t) => s + t.count, 0);
  if (atkTroops <= 0) {
    delete state.squads[squad.id];
    return;
  }

  const atkPower =
    atkTroops *
    (1 + (attackerCmd ? attackerCmd.stats.command / 180 : 0.3)) *
    (0.85 + rng.next() * 0.35);
  const defMult =
    destLoc.type === "pass" ? 1.35 : destLoc.type === "city" ? 1.15 : 1.0;
  const defPower =
    Math.max(200, destLoc.totalGarrison) *
    defMult *
    (1 + (defenderCmd ? defenderCmd.stats.command / 180 : 0.3)) *
    (0.85 + rng.next() * 0.35);

  state.statsCounters.battlesFought += 1;

  if (atkPower > defPower) {
    const prevOrgId = destLoc.ownerOrgId;
    const survivorTroops = Math.max(
      200,
      Math.round(atkTroops * 0.55)
    );
    const maxGarrison = Math.min(
      MAX_TROOPS_CAP,
      Math.floor(destLoc.population * 0.25)
    );
    const nextGarrison = Math.min(maxGarrison, survivorTroops);

    destLoc.ownerOrgId = attackerOrg.id;
    destLoc.rulerCharId = attackerCmd?.id ?? attackerOrg.leaderId;
    destLoc.garrisonTroops = { sword_shield: nextGarrison };
    destLoc.totalGarrison = nextGarrison;
    destLoc.order = clamp(destLoc.order - 15, 10, 100);
    destLoc.prosperity = clamp(destLoc.prosperity - 4, 5, 100);

    if (defenderCmd && attackerCmd) {
      pushMemoryEdge(
        state,
        defenderCmd.id,
        attackerCmd.id,
        "conquered_home",
        45,
        "memory.conquered_home",
        { location: destLoc.name }
      );
    }

    const text = narrative.renderRumor(
      "rumor.war_declared",
      { org: attackerOrg.name, location: destLoc.name },
      { state, location: destLoc, org: attackerOrg, speaker: attackerCmd }
    );
    state.gazette.push({
      id: `gaz_battle_${state.totalDays}_${state.gazette.length + 1}`,
      year: state.year,
      month: state.month,
      day: state.day,
      regionId: destLoc.regionId,
      locationId: destLoc.id,
      category: "war",
      templateKey: "rumor.war_declared",
      params: { org: attackerOrg.name, location: destLoc.name },
      text: t("sim:agentAi.settlementCapturedGazette", {
        loc: destLoc.name,
        attacker: attackerOrg.name,
        defender: defenderOrg?.name ?? prevOrgId,
      }),
    });
    if (text && state.chronicleLog.length < 300) {
      state.chronicleLog.push({
        year: state.year,
        month: state.month,
        day: state.day,
        text: t("sim:agentAi.settlementCapturedChronicle", {
          attacker: attackerOrg.name,
          loc: destLoc.name,
        }),
      });
    }
  } else {
    // Defense holds: trim defender garrison proportionally
    const lossRatio = clamp((atkPower / Math.max(1, defPower)) * 0.28, 0.05, 0.35);
    let newTotal = 0;
    for (const k of Object.keys(destLoc.garrisonTroops) as TroopType[]) {
      const next = Math.max(0, Math.round((destLoc.garrisonTroops[k] ?? 0) * (1 - lossRatio)));
      destLoc.garrisonTroops[k] = next;
      newTotal += next;
    }
    destLoc.totalGarrison = newTotal;
    if (attackerCmd) {
      attackerCmd.health = clamp(attackerCmd.health - 10, 15, attackerCmd.maxHealth);
    }
  }

  delete state.squads[squad.id];
  delete state.vars[`sq_target_${squad.id}`];
}

function resolveAiAssassinOrDuelSquad(
  state: WorldState,
  squad: Squad,
  destLoc: Location,
  rng: DeterministicRNG
): void {
  const actor = state.characters[squad.ownerCharId];
  const candidates = Object.values(state.characters)
    .filter(
      (c) =>
        c.alive &&
        c.locationId === destLoc.id &&
        c.id !== state.playerCharId &&
        c.id !== squad.ownerCharId &&
        c.orgId !== squad.orgId
    )
    .sort((a, b) => a.id.localeCompare(b.id));
  const target = rng.pick(candidates);
  if (actor && target) {
    state.statsCounters.duelsFought += 1;
    const actorPower = actor.stats.martial + actor.arts.stealth * 10 + rng.int(0, 20);
    const targetPower = target.stats.martial + target.arts.combat * 10 + rng.int(0, 20);
    if (actorPower >= targetPower) {
      target.health = clamp(target.health - 25, 10, target.maxHealth);
      if (squad.kind === "assassin") {
        pushMemoryEdge(state, target.id, actor.id, "betrayal", 35, "memory.ambush", {
          location: destLoc.name,
        });
      } else {
        actor.fame = clamp(actor.fame + 12, 0, 10_000);
      }
    } else {
      actor.health = clamp(actor.health - 20, 10, actor.maxHealth);
    }
  }
  delete state.squads[squad.id];
  delete state.vars[`sq_target_${squad.id}`];
}

export function runDailyAiTick(
  state: WorldState,
  rng?: DeterministicRNG,
  _hooks?: SimHooks,
  narrative: NarrativeProvider = defaultNarrativeProvider
): void {
  const activeRng =
    rng instanceof DeterministicRNG ? rng : new DeterministicRNG(state.rngState);
  const squadIds = Object.keys(state.squads).sort();

  for (const id of squadIds) {
    if (id === state.playerSquadId) continue;
    const sq = state.squads[id];
    if (!sq) continue;
    if (id.startsWith("sq_init_")) continue;

    const trackedDest = state.vars[`sq_target_${id}`];
    let intendedDestId =
      typeof trackedDest === "string" ? trackedDest : sq.destinationId;
    let reversedByTimeEngine =
      typeof trackedDest === "string" && sq.destinationId !== trackedDest;

    // Fallback if a non-tracked caravan/squad was reversed at turnaround by timeEngine
    if (
      typeof trackedDest !== "string" &&
      sq.path.length === 2 &&
      sq.edgeIndex === 0 &&
      sq.edgeProgress > 0 &&
      sq.edgeProgress <= 0.055 &&
      sq.path[0] &&
      sq.path[0] !== sq.destinationId
    ) {
      const originLoc = state.locations[sq.path[0]];
      if (originLoc && Math.hypot(sq.pos.x - originLoc.x, sq.pos.y - originLoc.y) <= 12) {
        intendedDestId = sq.path[0];
        reversedByTimeEngine = true;
      }
    }

    const destLoc = state.locations[intendedDestId];
    if (!destLoc) {
      delete state.squads[id];
      delete state.vars[`sq_target_${id}`];
      continue;
    }

    const distToDest = Math.hypot(sq.pos.x - destLoc.x, sq.pos.y - destLoc.y);
    const arrivedAtDest =
      reversedByTimeEngine ||
      (distToDest <= 8 &&
        (sq.edgeIndex >= sq.path.length - 1 ||
          sq.path.length <= 1 ||
          sq.edgeProgress >= 0.999));

    if (!arrivedAtDest) continue;

    if (
      sq.kind === "caravan" &&
      sq.cargo &&
      (Object.keys(sq.cargo.goods).length > 0 || sq.cargo.silver > 0)
    ) {
      settleCaravan(state, sq.id, narrative, {
        destinationIdOverride: intendedDestId,
        countStat: !reversedByTimeEngine,
      });
    } else if (sq.kind === "army" && (sq.intent === "raid" || sq.intent === "reinforce")) {
      resolveAiArmyAssault(state, sq, destLoc, activeRng, narrative);
    } else if (
      (sq.kind === "assassin" || sq.kind === "martial") &&
      (sq.intent === "assassinate" || sq.intent === "raid")
    ) {
      resolveAiAssassinOrDuelSquad(state, sq, destLoc, activeRng);
    }
  }

  state.rngState = activeRng.getState();
}

function ensureSuccessorsAndRulers(
  state: WorldState,
  rng: DeterministicRNG
): void {
  const allChars = Object.values(state.characters).sort((a, b) =>
    a.id.localeCompare(b.id)
  );
  const orgIds = Object.keys(state.organizations).sort();

  for (const orgId of orgIds) {
    const org = state.organizations[orgId]!;
    const currentLeader = org.leaderId
      ? state.characters[org.leaderId]
      : undefined;
    if (currentLeader && currentLeader.alive && currentLeader.orgId === org.id) {
      continue;
    }

    const members = allChars.filter((c) => c.alive && c.orgId === org.id);
    members.sort((a, b) => {
      if (b.rank !== a.rank) return b.rank - a.rank;
      const scoreA = a.fame + a.stats.command + a.stats.politics;
      const scoreB = b.fame + b.stats.command + b.stats.politics;
      if (scoreB !== scoreA) return scoreB - scoreA;
      return a.id.localeCompare(b.id);
    });

    let successor = members[0];
    if (!successor) {
      // Recruit an unaligned or low-rank wandering NPC so org never stays headless
      const unaligned = allChars
        .filter((c) => c.alive && c.id !== state.playerCharId && !c.orgId)
        .sort((a, b) => b.fame - a.fame);
      successor = unaligned[0];
      if (successor) {
        successor.orgId = org.id;
        successor.track = org.track;
      }
    }

    if (successor) {
      org.leaderId = successor.id;
      successor.rank = 4;
      successor.locationId = org.hqLocationId;
      const hq = state.locations[org.hqLocationId];
      if (hq) {
        hq.ownerOrgId = org.id;
        hq.rulerCharId = successor.id;
      }
      state.chronicleLog.push({
        year: state.year,
        month: state.month,
        day: state.day,
        text: t("sim:agentAi.successorElected", { org: org.name, name: successor.name }),
      });
    }
  }

  for (const loc of Object.values(state.locations).sort((a, b) =>
    a.id.localeCompare(b.id)
  )) {
    if (!loc.ownerOrgId) continue;
    const org = state.organizations[loc.ownerOrgId];
    if (!org) {
      loc.ownerOrgId = null;
      loc.rulerCharId = null;
      continue;
    }
    const ruler = loc.rulerCharId ? state.characters[loc.rulerCharId] : undefined;
    if (!ruler || !ruler.alive || ruler.orgId !== org.id) {
      const localMember = allChars.find(
        (c) => c.alive && c.orgId === org.id && c.locationId === loc.id
      );
      const anyMember =
        localMember ??
        (org.leaderId ? state.characters[org.leaderId] : undefined) ??
        rng.pick(allChars.filter((c) => c.alive && c.orgId === org.id));
      loc.rulerCharId = anyMember?.id ?? null;
    }
  }
}

export function generateArchetypeNpc(
  state: WorldState,
  track: TrackId,
  org: Organization | undefined,
  location: Location,
  rng: DeterministicRNG
): Character {
  let idx = Object.keys(state.characters).length + 1;
  while (state.characters[`char_gen_${idx}`]) idx += 1;
  const charId = `char_gen_${idx}`;

  const surnames = getNamePool("sim:agentAi.nameSurnames");
  const compoundSurnames = getNamePool("sim:agentAi.nameCompoundSurnames");
  const givenFirst = getNamePool("sim:agentAi.nameGivenFirst");
  const givenSecond = getNamePool("sim:agentAi.nameGivenSecond");
  const useCompound = compoundSurnames.length > 0 && rng.next() < 0.14;
  const surname = useCompound
    ? rng.pick(compoundSurnames) ?? compoundSurnames[0] ?? ""
    : rng.pick(surnames) ?? surnames[0] ?? "";
  const g1 = rng.pick(givenFirst) ?? givenFirst[0] ?? "";
  const g2 = rng.pick(givenSecond) ?? givenSecond[0] ?? "";
  const g2Cap = g2.length > 0 ? g2.charAt(0).toUpperCase() + g2.slice(1) : g2;
  const twoCharGivenChance = useCompound ? 0.45 : 0.72;
  const name =
    rng.next() < twoCharGivenChance
      ? t("sim:agentAi.nameFormatThree", { surname, g1, g2 })
      : t("sim:agentAi.nameFormatTwo", { surname, g2: g2Cap });
  const gender: "male" | "female" = rng.next() < 0.25 ? "female" : "male";

  const baseStat = 45 + rng.int(0, 35);
  const cardKeys = Object.keys(state.martialCards).sort();
  const innerKeys = Object.keys(state.innerArts).sort();

  const pickedCards: string[] = [];
  for (let i = 0; i < Math.min(4, cardKeys.length); i++) {
    const c = rng.pick(cardKeys);
    if (c && !pickedCards.includes(c)) pickedCards.push(c);
  }
  const pickedInner = rng.pick(innerKeys);

  const outfitByTrack: Record<TrackId, string> = {
    court: "court_general",
    sect: "sect_robe",
    merchant: "merchant_silk",
    outlaw: "outlaw_cloak",
  };

  return {
    id: charId,
    name,
    ...(surname ? { surname } : {}),
    title: org
      ? t("sim:agentAi.npcTitleWithOrg", { org: org.name })
      : t("sim:agentAi.npcTitleWanderer"),
    gender,
    age: rng.int(18, 32),
    health: 95,
    maxHealth: 100,
    alive: true,
    isCore: false,
    bio: t("sim:agentAi.npcBio", {
      loc: location.name,
      role: t(`sim:agentAi.npcTrackRole.${track}`),
    }),
    stats: {
      martial: clamp(baseStat + (track === "sect" || track === "outlaw" ? 12 : 0), 30, 92),
      command: clamp(baseStat + (track === "court" ? 12 : -5), 25, 90),
      intellect: clamp(baseStat + (track === "merchant" ? 10 : 0), 30, 90),
      politics: clamp(baseStat + (track === "court" ? 8 : -5), 25, 90),
      charm: clamp(baseStat + rng.int(-5, 12), 30, 92),
    },
    arts: {
      combat: clamp(track === "sect" ? rng.int(2, 4) : rng.int(1, 3), 1, 5),
      tactics: clamp(track === "court" ? rng.int(2, 4) : rng.int(1, 3), 1, 5),
      commerce: clamp(track === "merchant" ? rng.int(2, 4) : rng.int(1, 2), 1, 5),
      governance: clamp(track === "court" ? rng.int(2, 3) : 1, 1, 5),
      rhetoric: rng.int(1, 3),
      stealth: clamp(track === "outlaw" ? rng.int(2, 4) : rng.int(1, 2), 1, 5),
    },
    traits: [],
    personality: {
      kingly: rng.int(20, 80),
      hegemon: rng.int(20, 80),
      righteous: rng.int(25, 85),
      greedy: rng.int(15, 75),
      martial: rng.int(30, 85),
      cautious: rng.int(25, 80),
      vengeful: rng.int(20, 75),
    },
    wealth: rng.int(200, 900),
    treasures: [],
    innerArts: pickedInner ? [pickedInner] : [],
    martialCards: pickedCards,
    track,
    orgId: org?.id ?? null,
    rank: rng.int(0, 1),
    concurrentTitles: [],
    locationId: location.id,
    homeLocationId: location.id,
    portraitGene: {
      faceShape: rng.int(0, 3),
      eyeStyle: rng.int(0, 4),
      browStyle: rng.int(0, 4),
      noseStyle: rng.int(0, 3),
      mouthStyle: rng.int(0, 3),
      hairStyle: rng.int(0, 6),
      beardStyle: gender === "female" ? 0 : rng.int(0, 3),
      skinTone: rng.int(0, 3),
      hairColor: rng.int(0, 2),
      outfitStyle: outfitByTrack[track],
    },
    affinityToPlayer: rng.int(-10, 15),
    fame: rng.int(40, 160),
    infamy: track === "outlaw" ? rng.int(20, 120) : 0,
    swornSiblings: [],
    heirIds: [],
    discipleIds: [],
    masterId: null,
  };
}

function maintainWorldPopulationAndRoster(
  state: WorldState,
  rng: DeterministicRNG
): void {
  const locIds = Object.keys(state.locations).sort();
  const orgList = Object.values(state.organizations).sort((a, b) =>
    a.id.localeCompare(b.id)
  );

  // 1. Logistic carrying-capacity population growth per location
  for (const locId of locIds) {
    const loc = state.locations[locId]!;
    const maxCap = Math.min(
      MAX_POPULATION_CAP,
      Math.max(1000, Math.round(loc.basePopulationCap * (1 + loc.prosperity / 200)))
    );
    const pop = clamp(loc.population, 100, MAX_POPULATION_CAP);

    let delta = 0;
    if (loc.granary > 0 && loc.order >= 30) {
      const r = 0.004 * (loc.order / 75);
      delta = Math.round(r * pop * (1 - pop / maxCap));
    } else if (loc.granary === 0) {
      delta = -Math.max(5, Math.round(pop * 0.004));
    }

    loc.population = safeInt(pop + delta, 100, MAX_POPULATION_CAP);
    const maxGarrison = Math.min(
      MAX_TROOPS_CAP,
      Math.floor(loc.population * 0.25)
    );
    loc.totalGarrison = safeInt(loc.totalGarrison, 0, maxGarrison);
  }

  // 2. Gentle natural aging mortality for very elderly NPCs (never silently kills player)
  const leaderSet = new Set<string>(
    orgList.map((o) => o.leaderId).filter((x): x is string => Boolean(x))
  );

  for (const ch of Object.values(state.characters).sort((a, b) =>
    a.id.localeCompare(b.id)
  )) {
    if (!ch.alive || ch.id === state.playerCharId) continue;
    if (ch.age >= 72) {
      const deathChance = clamp((ch.age - 70) * 0.015, 0.02, 0.25);
      if (rng.next() < deathChance) {
        ch.alive = false;
        ch.health = 0;
        if (leaderSet.has(ch.id)) {
          state.chronicleLog.push({
            year: state.year,
            month: state.month,
            day: state.day,
            text: t("sim:agentAi.leaderNaturalDeath", { name: ch.name }),
          });
        }
      }
    }
  }

  // 3. Replenish alive NPCs within [110, 180]
  let aliveChars = Object.values(state.characters).filter((c) => c.alive);
  if (aliveChars.length < MIN_ALIVE_NPCS && locIds.length > 0) {
    const needed = TARGET_REPLENISH_NPCS - aliveChars.length;
    const tracks: TrackId[] = ["court", "sect", "merchant", "outlaw"];
    for (let i = 0; i < needed; i++) {
      const locId = rng.pick(locIds)!;
      const loc = state.locations[locId]!;
      const locOrg = loc.ownerOrgId ? state.organizations[loc.ownerOrgId] : undefined;
      const pickedTrack = locOrg?.track ?? rng.pick(tracks) ?? "sect";
      const matchingOrgs = orgList.filter((o) => o.track === pickedTrack);
      const org = locOrg ?? rng.pick(matchingOrgs);
      const npc = generateArchetypeNpc(state, pickedTrack, org, loc, rng);
      state.characters[npc.id] = npc;
    }
    aliveChars = Object.values(state.characters).filter((c) => c.alive);
  } else if (aliveChars.length > MAX_ALIVE_NPCS) {
    // Trim excess non-core, non-leader elderly NPCs to keep count <= 180
    const excess = aliveChars.length - MAX_ALIVE_NPCS;
    const retirePool = aliveChars
      .filter(
        (c) =>
          c.id !== state.playerCharId &&
          !c.isCore &&
          !leaderSet.has(c.id)
      )
      .sort((a, b) => b.age - a.age || a.id.localeCompare(b.id));
    for (let i = 0; i < Math.min(excess, retirePool.length); i++) {
      retirePool[i]!.alive = false;
    }
  }

  // 4. Promote successors for any headless org or location
  ensureSuccessorsAndRulers(state, rng);
}

function evaluateMemoryDrivenDiplomacyAndGrudges(
  state: WorldState,
  rng: DeterministicRNG
): void {
  const orgList = Object.values(state.organizations).sort((a, b) =>
    a.id.localeCompare(b.id)
  );
  if (orgList.length < 2) return;

  // Aggregate recent/active MemoryGraph sentiment between organizations
  const orgSentiment = new Map<string, number>();
  for (const edge of state.memoryGraph.slice(-160)) {
    const fromChar = state.characters[edge.fromCharId];
    const toChar = state.characters[edge.toCharId];
    if (!fromChar?.alive || !toChar?.alive) continue;
    const fOrg = fromChar.orgId;
    const tOrg = toChar.orgId;
    if (!fOrg || !tOrg || fOrg === tOrg) continue;

    const isGratitude =
      edge.type === "saved_life" ||
      edge.type === "mentored" ||
      edge.type === "generous_gift";
    const sign = isGratitude ? 1 : -1;
    const key = `${fOrg}|${tOrg}`;
    orgSentiment.set(key, (orgSentiment.get(key) ?? 0) + sign * edge.weight);
  }

  for (const org of orgList) {
    const leader = org.leaderId ? state.characters[org.leaderId] : undefined;
    if (!leader || !leader.alive) continue;

    for (const other of orgList) {
      if (other.id === org.id) continue;
      const sentiment = orgSentiment.get(`${org.id}|${other.id}`) ?? 0;
      if (sentiment > 20) {
        org.relations[other.id] = clamp(
          (org.relations[other.id] ?? 0) + 3,
          -100,
          100
        );
        if (
          (org.relations[other.id] ?? 0) >= 60 &&
          !org.allies.includes(other.id) &&
          !org.atWarWith.includes(other.id)
        ) {
          org.allies.push(other.id);
          other.allies.push(org.id);
        }
      } else if (sentiment < -25) {
        const vendettaPenalty = Math.round(
          2 + (leader.personality.vengeful / 100) * 4
        );
        org.relations[other.id] = clamp(
          (org.relations[other.id] ?? 0) - vendettaPenalty,
          -100,
          100
        );
      }
    }

    // Disgruntled non-leader officers with strong gratitude toward another org may defect (weighted MemoryGraph sampling)
    if (rng.next() < 0.08) {
      const gratitudeCandidates = state.memoryGraph.filter((m) => {
        if (
          m.type !== "saved_life" &&
          m.type !== "mentored" &&
          m.type !== "generous_gift"
        ) {
          return false;
        }
        const fromC = state.characters[m.fromCharId];
        const toC = state.characters[m.toCharId];
        return (
          fromC &&
          toC &&
          fromC.alive &&
          toC.alive &&
          fromC.id !== state.playerCharId &&
          fromC.orgId === org.id &&
          org.leaderId !== fromC.id &&
          toC.orgId &&
          toC.orgId !== org.id &&
          m.weight >= 45
        );
      });
      const gratitudeEdge = pickWeightedMemoryEdge(gratitudeCandidates, rng);
      if (gratitudeEdge) {
        const officer = state.characters[gratitudeEdge.fromCharId]!;
        const benefactor = state.characters[gratitudeEdge.toCharId]!;
        if (benefactor.orgId && state.organizations[benefactor.orgId]) {
          const newOrg = state.organizations[benefactor.orgId]!;
          officer.orgId = newOrg.id;
          officer.track = newOrg.track;
          officer.rank = Math.min(2, officer.rank);
          state.chronicleLog.push({
            year: state.year,
            month: state.month,
            day: state.day,
            text: t("sim:agentAi.officerDefected", {
              officer: officer.name,
              benefactor: benefactor.name,
              org: newOrg.name,
            }),
          });
        }
      }
    }
  }
}

function handleUprisingsAndUnrest(
  state: WorldState,
  rng: DeterministicRNG
): void {
  const outlawOrgs = Object.values(state.organizations)
    .filter((o) => o.track === "outlaw")
    .sort((a, b) => a.id.localeCompare(b.id));
  const locList = Object.values(state.locations).sort((a, b) =>
    a.id.localeCompare(b.id)
  );

  // Prevent stagnant single-faction lock by raising mild frontier unrest when one org dominates >75% cities
  const courtCities = locList.filter((l) => l.type === "city" || l.type === "pass");
  const countByOrg = new Map<string, number>();
  for (const l of courtCities) {
    if (l.ownerOrgId) {
      countByOrg.set(l.ownerOrgId, (countByOrg.get(l.ownerOrgId) ?? 0) + 1);
    }
  }
  for (const [orgId, cnt] of countByOrg.entries()) {
    if (courtCities.length > 0 && cnt / courtCities.length > 0.75) {
      const frontier = rng.pick(courtCities.filter((l) => l.ownerOrgId === orgId));
      if (frontier) {
        frontier.order = clamp(frontier.order - 3, 5, 100);
      }
    }
  }

  for (const loc of locList) {
    if (loc.type === "sect" || loc.type === "stronghold") continue;
    if (loc.order >= 25) continue;

    const triggerProb = clamp(0.25 + (25 - loc.order) * 0.025, 0.25, 0.85);
    if (rng.next() >= triggerProb) continue;

    const rebelOrg = rng.pick(outlawOrgs);
    if (!rebelOrg) continue;

    const rebelLeader = rebelOrg.leaderId
      ? state.characters[rebelOrg.leaderId]
      : undefined;

    loc.order = clamp(loc.order + 20, 25, 60);
    loc.prosperity = clamp(loc.prosperity - 5, 10, 100);

    if (loc.totalGarrison < 800 && loc.ownerOrgId !== rebelOrg.id) {
      const prevRulerId = loc.rulerCharId;
      loc.ownerOrgId = rebelOrg.id;
      loc.rulerCharId = rebelLeader?.id ?? null;
      loc.garrisonTroops = { sword_shield: 650 };
      loc.totalGarrison = 650;
      if (prevRulerId && rebelLeader) {
        pushMemoryEdge(
          state,
          prevRulerId,
          rebelLeader.id,
          "conquered_home",
          40,
          "memory.uprising",
          { location: loc.name }
        );
      }
    } else {
      const activeCount = Object.keys(state.squads).length;
      if (activeCount < MAX_ACTIVE_AI_SQUADS && rebelLeader) {
        const neighborRoad = state.roads.find(
          (r) => r.from === loc.id || r.to === loc.id
        );
        const destId = neighborRoad
          ? neighborRoad.from === loc.id
            ? neighborRoad.to
            : neighborRoad.from
          : loc.id;
        const sqId = `sq_rebel_${state.totalDays}_${activeCount + 1}`;
        state.squads[sqId] = {
          id: sqId,
          name: t("sim:agentAi.rebelSquadName", { org: rebelOrg.name }),
          ownerCharId: rebelLeader.id,
          orgId: rebelOrg.id,
          kind: "army",
          mode: "regular",
          path: destId === loc.id ? [loc.id] : [loc.id, destId],
          edgeIndex: 0,
          edgeProgress: 0,
          pos: { x: loc.x, y: loc.y },
          destinationId: destId,
          troops: [{ type: "sword_shield", count: 550, morale: 85 }],
          intent: "raid",
        };
        state.vars[`sq_target_${sqId}`] = destId;
      }
    }

    state.statsCounters.warsDeclared += 1;
    state.gazette.push({
      id: `gaz_uprising_${state.totalDays}_${state.gazette.length + 1}`,
      year: state.year,
      month: state.month,
      day: state.day,
      regionId: loc.regionId,
      locationId: loc.id,
      category: "disaster",
      templateKey: "rumor.war_declared",
      params: { org: rebelOrg.name, location: loc.name },
      text: t("sim:agentAi.uprisingGazette", {
        year: state.year,
        month: state.month,
        loc: loc.name,
      }),
    });
  }
}

function runFactionMilitaryAndTradeAi(
  state: WorldState,
  rng: DeterministicRNG,
  narrative: NarrativeProvider
): void {
  const expeditionWeight = getAiExpeditionWeight(state); // 1.5x in autumn
  const orgList = Object.values(state.organizations).sort((a, b) =>
    a.id.localeCompare(b.id)
  );
  const locList = Object.values(state.locations).sort((a, b) =>
    a.id.localeCompare(b.id)
  );

  // 1. Court / Outlaw war declarations & army dispatches (avoiding suicidal garrison depletion)
  const militaryOrgs = orgList.filter(
    (o) => o.track === "court" || o.track === "outlaw"
  );
  for (const org of militaryOrgs) {
    const leader = org.leaderId ? state.characters[org.leaderId] : undefined;
    if (!leader || !leader.alive) continue;

    const ownedLocs = locList.filter((l) => l.ownerOrgId === org.id);
    if (ownedLocs.length === 0) continue;

    // Gentle garrison replenishment in prosperous owned locations
    for (const loc of ownedLocs) {
      const maxGarrison = Math.min(
        MAX_TROOPS_CAP,
        Math.floor(loc.population * 0.25)
      );
      if (loc.totalGarrison < maxGarrison * 0.6 && loc.treasury > 400 && loc.granary > 600) {
        const region = state.regions[loc.regionId];
        const tType = region?.troopAffinity[0] ?? "sword_shield";
        const recruitAmt = Math.min(
          maxGarrison - loc.totalGarrison,
          Math.max(50, Math.round(loc.population * 0.004))
        );
        if (recruitAmt > 0) {
          loc.garrisonTroops[tType] = (loc.garrisonTroops[tType] ?? 0) + recruitAmt;
          loc.totalGarrison += recruitAmt;
          loc.treasury = Math.max(0, loc.treasury - Math.round(recruitAmt * 0.4));
        }
      }
    }

    // Evaluate war declaration against hostile neighbors
    const warDrive =
      ((leader.personality.hegemon + leader.personality.vengeful) / 200) *
      expeditionWeight *
      0.18;

    if (org.atWarWith.length < 2 && rng.next() < warDrive) {
      const candidates = orgList.filter(
        (other) =>
          other.id !== org.id &&
          !org.allies.includes(other.id) &&
          !org.atWarWith.includes(other.id) &&
          (org.relations[other.id] ?? 0) < -20 &&
          locList.some((l) => l.ownerOrgId === other.id)
      );
      const enemy = rng.pick(candidates);
      if (enemy) {
        org.atWarWith.push(enemy.id);
        if (!enemy.atWarWith.includes(org.id)) {
          enemy.atWarWith.push(org.id);
        }
        state.statsCounters.warsDeclared += 1;
        const hq = state.locations[org.hqLocationId];
        const text = narrative.renderRumor(
          "rumor.war_declared",
          { org: org.name, location: hq?.name ?? t("sim:agentAi.fallbackFrontier") },
          { state, org, location: hq, speaker: leader }
        );
        state.gazette.push({
          id: `gaz_war_${state.totalDays}_${state.gazette.length + 1}`,
          year: state.year,
          month: state.month,
          day: state.day,
          regionId: hq?.regionId,
          locationId: hq?.id,
          category: "war",
          templateKey: "rumor.war_declared",
          params: { org: org.name, location: hq?.name ?? t("sim:agentAi.fallbackFrontier") },
          text,
        });
      }
    }

    // Dispatch capped army squad against an enemy location
    const activeSquadCount = Object.keys(state.squads).length;
    if (
      activeSquadCount < MAX_ACTIVE_AI_SQUADS &&
      org.atWarWith.length > 0 &&
      rng.next() < 0.35 * expeditionWeight
    ) {
      const staging = ownedLocs
        .filter((l) => l.totalGarrison >= 1400)
        .sort((a, b) => b.totalGarrison - a.totalGarrison)[0];
      const enemyLocs = locList.filter(
        (l) => l.ownerOrgId && org.atWarWith.includes(l.ownerOrgId)
      );
      const targetLoc = rng.pick(enemyLocs);
      if (staging && targetLoc) {
        const pathRes = pathfind(
          state,
          staging.id,
          targetLoc.id,
          "regular",
          state.season,
          org.id
        );
        if (pathRes && pathRes.path.length >= 2) {
          // Send at most 30% of staging garrison, always preserving >= 70% home defense
          const sendRatio = 0.3;
          const sentStacks: TroopStack[] = [];
          let totalSent = 0;
          for (const key of Object.keys(staging.garrisonTroops) as TroopType[]) {
            const avail = staging.garrisonTroops[key] ?? 0;
            const take = Math.floor(avail * sendRatio);
            if (take > 0) {
              staging.garrisonTroops[key] = avail - take;
              sentStacks.push({ type: key, count: take, morale: 85 });
              totalSent += take;
            }
          }
          staging.totalGarrison = Math.max(0, staging.totalGarrison - totalSent);

          if (totalSent > 0) {
            const officers = Object.values(state.characters).filter(
              (c) => c.alive && c.orgId === org.id && c.id !== state.playerCharId
            );
            const commander = rng.pick(officers) ?? leader;
            const sqId = `sq_army_${state.totalDays}_${activeSquadCount + 1}`;
            state.squads[sqId] = {
              id: sqId,
              name: t("sim:agentAi.armySquadName", { org: org.name }),
              ownerCharId: commander.id,
              orgId: org.id,
              kind: "army",
              mode: "regular",
              path: pathRes.path.slice(),
              edgeIndex: 0,
              edgeProgress: 0,
              pos: { x: staging.x, y: staging.y },
              destinationId: targetLoc.id,
              troops: sentStacks,
              intent: "raid",
            };
            state.vars[`sq_target_${sqId}`] = targetLoc.id;
          }
        }
      }
    }
  }

  // 2. Merchant Guilds: dispatch caravans between profitable price-differential locations
  const merchantOrgs = orgList.filter((o) => o.track === "merchant");
  const activeCaravans = Object.values(state.squads).filter(
    (s) => s.kind === "caravan"
  ).length;
  if (activeCaravans < 8 && Object.keys(state.squads).length < MAX_ACTIVE_AI_SQUADS) {
    for (const mOrg of merchantOrgs) {
      if (rng.next() > 0.65) continue;
      const traders = Object.values(state.characters).filter(
        (c) =>
          c.alive &&
          c.orgId === mOrg.id &&
          c.id !== state.playerCharId
      );
      const trader = rng.pick(traders);
      const fromLoc =
        (trader ? state.locations[trader.locationId] : undefined) ??
        state.locations[mOrg.hqLocationId];
      if (!trader || !fromLoc) continue;

      const goodId = rng.pick(fromLoc.specialtyGoods) ?? Object.keys(fromLoc.marketStock)[0];
      if (!goodId) continue;

      let bestDest: Location | undefined;
      let bestProfit = 0;
      const sampleDests = rng.shuffle(locList).slice(0, 8);
      for (const cand of sampleDests) {
        if (cand.id === fromLoc.id) continue;
        const est = calculateTradeProfit(
          state,
          fromLoc.id,
          cand.id,
          goodId,
          5,
          trader.id
        );
        if (est.routeExists && est.netProfit > bestProfit) {
          bestProfit = est.netProfit;
          bestDest = cand;
        }
      }

      if (bestDest && (fromLoc.marketStock[goodId] ?? 0) >= 4) {
        dispatchCaravanSquad(
          state,
          trader.id,
          fromLoc.id,
          bestDest.id,
          { [goodId]: 4 },
          { silverReserve: 60, usePlayerWealth: false }
        );
      }
    }
  }

  // 3. Martial Sects: sparring, tournaments, manual hunts, and MemoryGraph clashes
  const sectOrgs = orgList.filter((o) => o.track === "sect");
  for (const sOrg of sectOrgs) {
    if (rng.next() > 0.45) continue;
    state.statsCounters.sectEvents += 1;
    const hq = state.locations[sOrg.hqLocationId];
    const sectMembers = Object.values(state.characters).filter(
      (c) => c.alive && c.orgId === sOrg.id
    );
    const champion = rng.pick(sectMembers);
    if (champion) {
      champion.stats.martial = clamp(champion.stats.martial + 1, 1, 100);
      champion.fame = clamp(champion.fame + 8, 0, 10_000);
      const junior = sectMembers.find(
        (m) => m.id !== champion.id && m.rank <= champion.rank
      );
      if (junior && rng.next() < 0.35) {
        pushMemoryEdge(
          state,
          junior.id,
          champion.id,
          "mentored",
          22,
          "memory.sect_sparring",
          { location: hq?.name ?? t("sim:agentAi.fallbackSectGate") }
        );
      }
    }

    if (hq && rng.next() < 0.35) {
      const text = narrative.renderRumor(
        "rumor.sect_tournament",
        { location: hq.name, actor: champion?.name ?? sOrg.name },
        { state, location: hq, org: sOrg, speaker: champion }
      );
      state.gazette.push({
        id: `gaz_sect_${state.totalDays}_${state.gazette.length + 1}`,
        year: state.year,
        month: state.month,
        day: state.day,
        regionId: hq.regionId,
        locationId: hq.id,
        category: "jianghu",
        templateKey: "rumor.sect_tournament",
        params: { location: hq.name },
        text,
      });
    }

    // Vendetta-driven martial duel or assassin contract (weighted MemoryGraph sampling)
    if (Object.keys(state.squads).length < MAX_ACTIVE_AI_SQUADS && rng.next() < 0.2) {
      const grudgeCandidates = state.memoryGraph.filter(
        (m) =>
          (m.type === "betrayal" ||
            m.type === "crippled" ||
            m.type === "slain_kin_or_master") &&
          state.characters[m.fromCharId]?.alive &&
          state.characters[m.toCharId]?.alive &&
          m.fromCharId !== state.playerCharId &&
          m.toCharId !== state.playerCharId
      );
      const grudge = pickWeightedMemoryEdge(grudgeCandidates, rng);
      if (grudge) {
        const avenger = state.characters[grudge.fromCharId]!;
        const target = state.characters[grudge.toCharId]!;
        const pathRes = pathfind(
          state,
          avenger.locationId,
          target.locationId,
          "martial",
          state.season,
          avenger.orgId
        );
        const startLoc = state.locations[avenger.locationId];
        if (pathRes && pathRes.path.length >= 2 && startLoc) {
          const sqId = `sq_vendetta_${state.totalDays}_${Object.keys(state.squads).length + 1}`;
          state.squads[sqId] = {
            id: sqId,
            name: t("sim:agentAi.vendettaSquadName", { name: avenger.name }),
            ownerCharId: avenger.id,
            orgId: avenger.orgId,
            kind: avenger.track === "outlaw" ? "assassin" : "martial",
            mode: "martial",
            path: pathRes.path.slice(),
            edgeIndex: 0,
            edgeProgress: 0,
            pos: { x: startLoc.x, y: startLoc.y },
            destinationId: target.locationId,
            intent: avenger.track === "outlaw" ? "assassinate" : "raid",
          };
          state.vars[`sq_target_${sqId}`] = target.locationId;
        }
      }
    }
  }
}

function sanitizeBoundedWorld(state: WorldState): void {
  for (const loc of Object.values(state.locations)) {
    loc.population = safeInt(loc.population, 100, MAX_POPULATION_CAP);
    loc.prosperity = safeInt(loc.prosperity, 0, 100);
    loc.order = safeInt(loc.order, 0, 100);
    loc.treasury = safeInt(loc.treasury, 0, MAX_TREASURY_CAP);
    loc.granary = safeInt(loc.granary, 0, MAX_GRANARY_CAP);
    const maxGarrison = Math.min(
      MAX_TROOPS_CAP,
      Math.floor(loc.population * 0.25)
    );
    loc.totalGarrison = safeInt(loc.totalGarrison, 0, maxGarrison);
  }
  for (const org of Object.values(state.organizations)) {
    org.treasury = safeInt(org.treasury, 0, MAX_TREASURY_CAP);
    org.granary = safeInt(org.granary, 0, MAX_GRANARY_CAP);
  }
  for (const ch of Object.values(state.characters)) {
    ch.wealth = safeInt(ch.wealth, 0, MAX_TREASURY_CAP);
    ch.health = safeInt(ch.health, 0, ch.maxHealth);
    ch.fame = safeInt(ch.fame, 0, 100_000);
    ch.infamy = safeInt(ch.infamy, 0, 100_000);
    ch.affinityToPlayer = safeInt(ch.affinityToPlayer, -100, 100);
  }
  if (state.gazette.length > 240) {
    state.gazette = state.gazette.slice(-240);
  }
  if (state.chronicleLog.length > 300) {
    state.chronicleLog = state.chronicleLog.slice(-300);
  }
}

export function runMonthlyAiTick(
  state: WorldState,
  rng?: DeterministicRNG,
  _hooks?: SimHooks,
  narrative: NarrativeProvider = defaultNarrativeProvider
): void {
  const activeRng =
    rng instanceof DeterministicRNG ? rng : new DeterministicRNG(state.rngState);

  // 1. Economy, seasonal harvests/upkeep sinks, market pricing, and player/AI policy delegation
  applyMonthlyEconomyAndUpkeep(state, activeRng);
  recalculateMarketPrices(state, activeRng);
  executeMonthlyDelegations(state, activeRng);

  // 2. Carrying capacity, logistic population growth, mortality/successors, and NPC replenishment
  maintainWorldPopulationAndRoster(state, activeRng);

  // 3. MemoryGraph-driven diplomacy, defections, vendettas & AI peace treaties
  evaluateMemoryDrivenDiplomacyAndGrudges(state, activeRng);
  resolveAiPeaceTreaties(state, activeRng);

  // 3b. Living Kyushu: idle NPC roaming, visiting & quiet cultivation
  runLivingNpcRoamingAndGrowth(state, activeRng);

  // 4. Autonomous war, trade, sect, and outlaw actions
  runFactionMilitaryAndTradeAi(state, activeRng, narrative);

  // 5. Low-order peasant/outlaw uprisings & anti-stagnation balance
  handleUprisingsAndUnrest(state, activeRng);

  // 6. Final strict numerical safety clamp
  sanitizeBoundedWorld(state);

  state.rngState = activeRng.getState();
}
