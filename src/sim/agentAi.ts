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
import { startBattle } from "./battle";
import {
  addCharacterMerit,
  executeMonthlyDelegations,
  getRankTitle,
  refreshMonthlyBountyContracts,
} from "./career";
import {
  areCoalitionPartners,
  debutAnnualRisingProdigies,
  evaluateMonthlyCoalitionCheck,
  isCoalitionMember,
  pruneCoalitionAndAidCooldowns,
} from "./coalition";
import {
  clearCharacterFactionOffice,
  getAccoladeModifiers,
  getFactionOfficeModifiers,
  resolveEffectiveFactionOfficeId,
} from "./dayinCanon";
import { resolveAiPeaceTreaties } from "./diplomacy";
import { isCharacterOrgSovereign } from "./honorifics";
import {
  compactMemoryGraph,
  prepareLegacyInheritance,
  recordMemoryEdge,
} from "./memoryGraph";
import { defaultNarrativeProvider } from "./narrative";
import { deriveLeaderBannerSymbol, resolveProceduralNpcName } from "./packLoader";
import { DeterministicRNG } from "./rng";
import {
  cleanupCharacterWorldPresence,
  pruneExpiredCooldowns,
} from "./stateStore";
import { getAiExpeditionWeight, pathfind } from "./timeEngine";
import type {
  BlackIronBountyContract,
  Character,
  FactionOfficeId,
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

  const roamPoolSize = candidates.length;
  const activeCount = Math.min(12, roamPoolSize);
  let rumorWritten = false;

  for (let i = 0; i < activeCount; i++) {
    // Broaden roaming across the entire non-ruler roster (gentle bias toward top half, never locking out lower-fame NPCs)
    const u = rng.next();
    const idx = Math.min(roamPoolSize - 1, Math.floor(Math.pow(u, 1.35) * roamPoolSize));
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
  recordMemoryEdge(state, fromCharId, toCharId, type, weight, noteKey, params);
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
  if (!attackerOrg || !destLoc.ownerOrgId) {
    delete state.squads[squad.id];
    return;
  }
  const isFriendlyDest =
    destLoc.ownerOrgId === attackerOrg.id ||
    (squad.intent === "reinforce" &&
      (attackerOrg.allies.includes(destLoc.ownerOrgId) ||
        areCoalitionPartners(state, attackerOrg.id, destLoc.ownerOrgId)));
  if (isFriendlyDest) {
    // Properly merge reinforcing squads into friendly/allied garrison and return any capacity overflow
    // to the origin staging city (or nearest owned city) so troops are strictly conserved.
    if (squad.intent === "reinforce" && squad.troops && squad.troops.length > 0) {
      const maxGarrison = Math.min(
        MAX_TROOPS_CAP,
        Math.floor(destLoc.population * 0.25)
      );
      const overflowStacks: TroopStack[] = [];
      for (const stack of squad.troops) {
        const count = Math.max(0, stack.count);
        const room = Math.max(0, maxGarrison - destLoc.totalGarrison);
        const add = Math.min(room, count);
        if (add > 0) {
          destLoc.garrisonTroops[stack.type] =
            (destLoc.garrisonTroops[stack.type] ?? 0) + add;
          destLoc.totalGarrison += add;
        }
        const leftover = count - add;
        if (leftover > 0) {
          overflowStacks.push({ type: stack.type, count: leftover, morale: stack.morale });
        }
      }

      if (overflowStacks.length > 0) {
        const originId = squad.path[0];
        const returnLocs = Object.values(state.locations)
          .filter((l) => l.ownerOrgId === attackerOrg.id && l.id !== destLoc.id)
          .sort((a, b) => {
            const aOrig = a.id === originId ? 0 : 1;
            const bOrig = b.id === originId ? 0 : 1;
            if (aOrig !== bOrig) return aOrig - bOrig;
            const aHq = a.id === attackerOrg.hqLocationId ? 0 : 1;
            const bHq = b.id === attackerOrg.hqLocationId ? 0 : 1;
            if (aHq !== bHq) return aHq - bHq;
            const da = Math.hypot(a.x - destLoc.x, a.y - destLoc.y);
            const db = Math.hypot(b.x - destLoc.x, b.y - destLoc.y);
            if (Math.abs(da - db) > 1e-6) return da - db;
            return a.id.localeCompare(b.id);
          });

        for (const st of overflowStacks) {
          let rem = st.count;
          for (const rLoc of returnLocs) {
            if (rem <= 0) break;
            const rMax = Math.min(MAX_TROOPS_CAP, Math.floor(rLoc.population * 0.25));
            const rRoom = Math.max(0, rMax - rLoc.totalGarrison);
            const put = Math.min(rRoom, rem);
            if (put > 0) {
              rLoc.garrisonTroops[st.type] = (rLoc.garrisonTroops[st.type] ?? 0) + put;
              rLoc.totalGarrison += put;
              rem -= put;
            }
          }
          if (rem > 0 && returnLocs[0]) {
            const fallback = returnLocs[0];
            const put = Math.min(Math.max(0, MAX_TROOPS_CAP - fallback.totalGarrison), rem);
            if (put > 0) {
              fallback.garrisonTroops[st.type] =
                (fallback.garrisonTroops[st.type] ?? 0) + put;
              fallback.totalGarrison += put;
            }
          }
        }
      }
    }
    delete state.squads[squad.id];
    return;
  }

  if (areCoalitionPartners(state, attackerOrg.id, destLoc.ownerOrgId)) {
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

  // If AI army assaults the player's current location or directly governed city and no modal/battle is active, queue interactive defensive battle prompt
  const player = state.characters[state.playerCharId];
  const playerCanDefend = Boolean(
    player &&
      player.alive &&
      !player.imprisoned &&
      !state.pendingBattle &&
      !state.pendingDuel &&
      !state.pendingDebate &&
      !state.pendingEvent &&
      !state.pendingDefenseBattle &&
      destLoc.ownerOrgId &&
      ((player.orgId && destLoc.ownerOrgId === player.orgId && player.locationId === destLoc.id) ||
        destLoc.rulerCharId === player.id)
  );
  if (playerCanDefend && squad.troops && squad.troops.length > 0) {
    state.pendingDefenseBattle = {
      attackerOrgId: attackerOrg.id,
      defenderOrgId: destLoc.ownerOrgId,
      locationId: destLoc.id,
      attackerSquadId: squad.id,
      attackerCharId: squad.ownerCharId,
      troops: squad.troops.map((st) => ({ ...st })),
    };
    state.speed = "paused";
    state.autoPauseReason = "defense_battle";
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
    const nextComp: Partial<Record<TroopType, number>> = {};
    const sqSum = (squad.troops ?? []).reduce((s, st) => s + Math.max(0, st.count), 0);
    if (sqSum > 0 && squad.troops) {
      let rem = nextGarrison;
      for (let idx = 0; idx < squad.troops.length; idx++) {
        const st = squad.troops[idx]!;
        if (st.count <= 0) continue;
        const share =
          idx === squad.troops.length - 1
            ? rem
            : Math.min(rem, Math.max(0, Math.round((st.count / sqSum) * nextGarrison)));
        if (share > 0) {
          nextComp[st.type] = (nextComp[st.type] ?? 0) + share;
          rem = Math.max(0, rem - share);
        }
      }
      if (rem > 0) {
        nextComp.sword_shield = (nextComp.sword_shield ?? 0) + rem;
      }
      destLoc.garrisonTroops = nextComp;
    } else {
      const regAff = state.regions[destLoc.regionId]?.troopAffinity?.find(
        (tt) => tt !== "sword_shield" && Boolean(state.troopTypes[tt])
      );
      if (regAff && nextGarrison >= 300) {
        const specShare = Math.round(nextGarrison * 0.4);
        destLoc.garrisonTroops = {
          sword_shield: nextGarrison - specShare,
          [regAff]: specShare,
        };
      } else {
        destLoc.garrisonTroops = { sword_shield: nextGarrison };
      }
    }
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
}

function resolveAiAssassinOrDuelSquad(
  state: WorldState,
  squad: Squad,
  destLoc: Location,
  rng: DeterministicRNG
): void {
  const actor = state.characters[squad.ownerCharId];
  const explicitTarget =
    squad.targetCharId &&
    state.characters[squad.targetCharId]?.alive &&
    state.characters[squad.targetCharId]?.locationId === destLoc.id &&
    squad.targetCharId !== state.playerCharId
      ? state.characters[squad.targetCharId]
      : undefined;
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
  const target = explicitTarget ?? rng.pick(candidates);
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
}

export function resolvePendingDefenseBattle(
  state: WorldState,
  choice: "defend" | "delegate",
  rng?: DeterministicRNG,
  narrative: NarrativeProvider = defaultNarrativeProvider
): { ok: boolean; startedBattle: boolean; message: string } {
  const pending = state.pendingDefenseBattle;
  if (!pending) {
    return { ok: false, startedBattle: false, message: "" };
  }
  state.pendingDefenseBattle = null;
  if (state.autoPauseReason === "defense_battle") {
    state.autoPauseReason = null;
  }

  const destLoc = state.locations[pending.locationId];
  const attackerOrg = state.organizations[pending.attackerOrgId];
  if (!destLoc || !attackerOrg) {
    return { ok: false, startedBattle: false, message: "" };
  }

  const activeRng = rng ?? new DeterministicRNG(state.rngState);

  if (choice === "defend") {
    const isSiege =
      destLoc.type === "city" ||
      destLoc.type === "pass" ||
      destLoc.type === "stronghold";
    startBattle(
      state,
      {
        attackerOrgId: pending.attackerOrgId,
        defenderOrgId: pending.defenderOrgId,
        locationId: pending.locationId,
        isSiege,
        attackerCharId: pending.attackerCharId,
        defenderCharId: state.playerCharId,
      },
      null,
      activeRng,
      narrative,
      {
        playerTeam: "defender",
        attackerStacks: pending.troops.map((st) => ({ ...st })),
      }
    );
    state.rngState = activeRng.getState();
    return {
      ok: true,
      startedBattle: true,
      message: t("sim:agentAi.defenseBattleStarted", {
        loc: destLoc.name,
        attacker: attackerOrg.name,
      }),
    };
  }

  // Delegate: resolve via standard auto-siege
  const syntheticSquad: Squad = {
    id: pending.attackerSquadId,
    ownerCharId: pending.attackerCharId,
    orgId: pending.attackerOrgId,
    kind: "army",
    mode: "regular",
    path: [pending.locationId],
    edgeIndex: 0,
    edgeProgress: 1,
    pos: { x: destLoc.x, y: destLoc.y },
    destinationId: pending.locationId,
    troops: pending.troops,
    intent: "raid",
  };
  const savedPlayer = state.characters[state.playerCharId];
  const origLoc = savedPlayer?.locationId;
  // Temporarily avoid re-triggering pendingDefenseBattle inside resolveAiArmyAssault
  state.pendingDefenseBattle = pending;
  resolveAiArmyAssault(state, syntheticSquad, destLoc, activeRng, narrative);
  state.pendingDefenseBattle = null;
  if (savedPlayer && origLoc) {
    savedPlayer.locationId = origLoc;
  }
  state.rngState = activeRng.getState();
  const held = destLoc.ownerOrgId === pending.defenderOrgId;
  return {
    ok: true,
    startedBattle: false,
    message: held
      ? t("sim:agentAi.defenseDelegateHeld", { loc: destLoc.name, attacker: attackerOrg.name })
      : t("sim:agentAi.defenseDelegateFell", { loc: destLoc.name, attacker: attackerOrg.name }),
  };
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
    if (sq.loopPatrol || id.startsWith("sq_init_")) continue;

    const destLoc = state.locations[sq.destinationId];
    if (!destLoc) {
      delete state.squads[id];
      continue;
    }

    const distToDest = Math.hypot(sq.pos.x - destLoc.x, sq.pos.y - destLoc.y);
    const arrivedAtDest =
      distToDest <= 8 &&
      (sq.edgeIndex >= sq.path.length - 1 ||
        sq.path.length <= 1 ||
        sq.edgeProgress >= 0.999);

    if (!arrivedAtDest) {
      // In-transit caravan bandit ambush check when crossing disorderly or war-torn roads
      if (sq.kind === "caravan" && sq.cargo && Object.keys(sq.cargo.goods).length > 0) {
        const curNodeId = sq.path[sq.edgeIndex];
        const curLoc = curNodeId ? state.locations[curNodeId] : undefined;
        const curOrg = curLoc?.ownerOrgId ? state.organizations[curLoc.ownerOrgId] : undefined;
        const dangerous =
          Boolean(curLoc && curLoc.order < 45) || Boolean(curOrg && curOrg.atWarWith.length > 0);
        if (dangerous && activeRng.next() < 0.04) {
          const escorts = (sq.escortCharIds ?? [])
            .map((cid) => state.characters[cid])
            .filter((c): c is Character => Boolean(c && c.alive));
          const bestGuardMartial = escorts.reduce((m, c) => Math.max(m, c.stats.martial), 0);
          if (bestGuardMartial >= 65) {
            const guard = escorts[0]!;
            guard.fame = clamp(guard.fame + 10, 0, 100_000);
            state.chronicleLog.push({
              year: state.year,
              month: state.month,
              day: state.day,
              text: t("sim:agentAi.caravanEscortRepelled", {
                guard: guard.name,
                loc: curLoc?.name ?? destLoc.name,
              }),
            });
          } else {
            for (const gId of Object.keys(sq.cargo.goods)) {
              const qty = sq.cargo.goods[gId] ?? 0;
              if (qty > 1) {
                sq.cargo.goods[gId] = Math.max(1, Math.floor(qty * 0.78));
              }
            }
            sq.cargo.silver = Math.floor(sq.cargo.silver * 0.75);
            state.gazette.push({
              id: `gaz_bandit_caravan_${state.totalDays}_${state.gazette.length + 1}`,
              year: state.year,
              month: state.month,
              day: state.day,
              regionId: curLoc?.regionId,
              locationId: curLoc?.id,
              category: "economy",
              templateKey: "agentAi.caravanRaided",
              params: { loc: curLoc?.name ?? destLoc.name },
              text: t("sim:agentAi.caravanRaidedInTransit", {
                owner: state.characters[sq.ownerCharId]?.name ?? sq.name ?? "",
                loc: curLoc?.name ?? destLoc.name,
              }),
            });
          }
        }
      }
      continue;
    }

    if (
      sq.kind === "caravan" &&
      sq.cargo &&
      (Object.keys(sq.cargo.goods).length > 0 || sq.cargo.silver > 0)
    ) {
      settleCaravan(state, sq.id, narrative, {
        destinationIdOverride: sq.destinationId,
        countStat: true,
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

export function severDefunctOrganizationLinks(state: WorldState, defunctOrgId: string): void {
  const defunct = state.organizations[defunctOrgId];
  if (!defunct) return;
  defunct.leaderId = null;
  defunct.allies = [];
  defunct.atWarWith = [];
  for (const other of Object.values(state.organizations)) {
    if (other.id === defunctOrgId) continue;
    other.allies = other.allies.filter((id) => id !== defunctOrgId);
    other.atWarWith = other.atWarWith.filter((id) => id !== defunctOrgId);
  }
}

function ensureSuccessorsAndRulers(
  state: WorldState,
  rng: DeterministicRNG
): void {
  const allChars = Object.values(state.characters).sort((a, b) =>
    a.id.localeCompare(b.id)
  );
  const orgIds = Object.keys(state.organizations).sort();
  const playerOrgId = state.characters[state.playerCharId]?.orgId ?? null;
  const allLocations = Object.values(state.locations);

  for (const orgId of orgIds) {
    const org = state.organizations[orgId]!;
    if (
      state.pendingInheritance &&
      org.leaderId === state.pendingInheritance.deceasedCharId
    ) {
      // Preserve leadership slot until player picks their dynastic heir in InheritanceModal
      continue;
    }

    const ownedLocCount = allLocations.filter((l) => l.ownerOrgId === org.id).length;
    const hasActiveSquad = Object.values(state.squads).some((sq) => sq.orgId === org.id);

    // Defunct landless Court regime (zero cities and zero field armies, non-player): dissolve cleanly
    if (
      org.track === "court" &&
      org.id !== playerOrgId &&
      ownedLocCount === 0 &&
      !hasActiveSquad
    ) {
      for (const ch of allChars) {
        if (ch.alive && ch.orgId === org.id && ch.id !== state.playerCharId) {
          clearCharacterFactionOffice(state, ch, org.id);
          ch.orgId = null;
          ch.rank = 0;
          ch.title = t("sim:agentAi.npcTitleWanderer");
        }
      }
      org.treasury = 0;
      org.granary = 0;
      severDefunctOrganizationLinks(state, org.id);
      continue;
    }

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
      // Recruit an unaligned wandering NPC for active organizations (sects, merchant guilds, outlaw brotherhoods, or territorial states)
      const unaligned = allChars
        .filter((c) => c.alive && c.id !== state.playerCharId && !c.orgId)
        .sort((a, b) => b.fame - a.fame || a.id.localeCompare(b.id));
      successor = unaligned[0];
      if (successor) {
        successor.orgId = org.id;
        successor.track = org.track;
      }
    }

    if (successor) {
      org.leaderId = successor.id;
      successor.rank = 4;
      if (successor.generatedNameIndices) {
        const nextBanner = deriveLeaderBannerSymbol(state, successor);
        if (nextBanner) org.bannerSymbol = nextBanner;
      }
      const hq = state.locations[org.hqLocationId];
      if (hq && hq.ownerOrgId === org.id) {
        successor.locationId = org.hqLocationId;
        hq.rulerCharId = successor.id;
      } else {
        const ownedLoc = allLocations.find((l) => l.ownerOrgId === org.id);
        if (ownedLoc) {
          successor.locationId = ownedLoc.id;
        } else if (hq) {
          successor.locationId = hq.id;
        }
      }
      state.chronicleLog.push({
        year: state.year,
        month: state.month,
        day: state.day,
        text: t("sim:agentAi.successorElected", { org: org.name, name: successor.name }),
      });
    } else {
      // Never leave a deceased leader ID or stale alliances on a 0-member organization
      severDefunctOrganizationLinks(state, org.id);
    }
  }

  for (const loc of Object.values(state.locations).sort((a, b) =>
    a.id.localeCompare(b.id)
  )) {
    if (!loc.ownerOrgId) continue;
    if (
      state.pendingInheritance &&
      loc.rulerCharId === state.pendingInheritance.deceasedCharId
    ) {
      // Preserve governed cities until player selects heir in InheritanceModal
      continue;
    }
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
  const surnameIdx = useCompound
    ? surnames.length +
      (compoundSurnames.length > 0 ? Math.floor(rng.next() * compoundSurnames.length) : 0)
    : surnames.length > 0
    ? Math.floor(rng.next() * surnames.length)
    : 0;
  const g1Idx = givenFirst.length > 0 ? Math.floor(rng.next() * givenFirst.length) : 0;
  const g2Idx = givenSecond.length > 0 ? Math.floor(rng.next() * givenSecond.length) : 0;
  const twoCharGivenChance = useCompound ? 0.45 : 0.72;
  const givenIdx =
    rng.next() < twoCharGivenChance
      ? givenSecond.length + g1Idx * Math.max(1, givenSecond.length) + g2Idx
      : g2Idx;
  const generatedNameIndices = { surnameIdx, givenIdx };
  const { name, surname } = resolveProceduralNpcName(generatedNameIndices);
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
    generatedNameIndices,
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
    merit: 0,
    swornSiblings: [],
    heirIds: [],
    discipleIds: [],
    masterId: null,
  };
}

export function maintainWorldPopulationAndRoster(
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
    let garrisonSum = 0;
    for (const key of Object.keys(loc.garrisonTroops) as TroopType[]) {
      const cnt = Math.max(0, Math.round(loc.garrisonTroops[key] ?? 0));
      loc.garrisonTroops[key] = cnt;
      garrisonSum += cnt;
    }
    if (garrisonSum > maxGarrison && garrisonSum > 0) {
      const scale = maxGarrison / garrisonSum;
      let scaledSum = 0;
      for (const key of Object.keys(loc.garrisonTroops) as TroopType[]) {
        const nextCnt = Math.floor((loc.garrisonTroops[key] ?? 0) * scale);
        loc.garrisonTroops[key] = nextCnt;
        scaledSum += nextCnt;
      }
      loc.totalGarrison = scaledSum;
    } else if (garrisonSum > 0) {
      loc.totalGarrison = Math.min(maxGarrison, garrisonSum);
    } else {
      loc.totalGarrison = safeInt(loc.totalGarrison, 0, maxGarrison);
    }
  }

  // 2. Gentle natural aging mortality for very elderly NPCs (never silently kills player)
  const leaderSet = new Set<string>(
    orgList.map((o) => o.leaderId).filter((x): x is string => Boolean(x))
  );
  const naturalDeathIds = new Set<string>();

  for (const ch of Object.values(state.characters).sort((a, b) =>
    a.id.localeCompare(b.id)
  )) {
    if (!ch.alive) continue;
    if (ch.id === state.playerCharId) {
      // Natural old-age mortality for elderly protagonists (age >= 72, checked annually in Month 1) triggers Legacy Inheritance organically
      if (
        state.month === 1 &&
        ch.age >= 72 &&
        !state.pendingInheritance &&
        (!state.endgameResult || Boolean(state.endgameAcknowledged))
      ) {
        const playerDeathChance = clamp((ch.age - 71) * 0.08, 0.05, 0.45);
        if (rng.next() < playerDeathChance) {
          ch.alive = false;
          ch.health = 0;
          state.chronicleLog.push({
            year: state.year,
            month: state.month,
            day: state.day,
            text: t("sim:agentAi.leaderNaturalDeath", { name: ch.name }),
          });
          prepareLegacyInheritance(state, ch.id, rng);
        }
      }
      continue;
    }
    if (ch.age >= 72) {
      const deathChance = clamp((ch.age - 70) * 0.015, 0.02, 0.25);
      if (rng.next() < deathChance) {
        ch.alive = false;
        ch.health = 0;
        naturalDeathIds.add(ch.id);
        cleanupCharacterWorldPresence(state, ch.id, { naturalDeath: true });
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

  // 3. Replenish alive NPCs within [110, 180], keeping ~25% wandering free agents and replenishing sects/merchants/outlaws
  let aliveChars = Object.values(state.characters).filter((c) => c.alive);
  if (aliveChars.length < MIN_ALIVE_NPCS && locIds.length > 0) {
    const needed = TARGET_REPLENISH_NPCS - aliveChars.length;
    const tracks: TrackId[] = ["court", "sect", "merchant", "outlaw"];
    const nonCourtOrgs = orgList.filter(
      (o) => o.track === "sect" || o.track === "merchant" || o.track === "outlaw"
    );
    for (let i = 0; i < needed; i++) {
      const locId = rng.pick(locIds)!;
      const loc = state.locations[locId]!;
      let pickedTrack: TrackId;
      let org: Organization | undefined;
      if (i % 4 === 0) {
        // 25% unaffiliated wandering heroes in taverns/cities
        pickedTrack = rng.pick(tracks) ?? "sect";
        org = undefined;
      } else if (i % 4 === 1 && nonCourtOrgs.length > 0) {
        // 25% dedicated sect / merchant / outlaw talent replenishment
        const understaffed = nonCourtOrgs
          .slice()
          .sort((a, b) => {
            const countA = aliveChars.filter((c) => c.orgId === a.id).length;
            const countB = aliveChars.filter((c) => c.orgId === b.id).length;
            return countA - countB || a.id.localeCompare(b.id);
          })[0];
        org = understaffed ?? rng.pick(nonCourtOrgs);
        pickedTrack = org?.track ?? "outlaw";
      } else {
        const locOrg = loc.ownerOrgId ? state.organizations[loc.ownerOrgId] : undefined;
        const locOrgHasLand =
          locOrg !== undefined &&
          (locOrg.track !== "court" ||
            Object.values(state.locations).some((l) => l.ownerOrgId === locOrg.id));
        const activeLocOrg = locOrgHasLand ? locOrg : undefined;
        pickedTrack = activeLocOrg?.track ?? rng.pick(tracks) ?? "sect";
        const matchingOrgs = orgList.filter(
          (o) =>
            o.track === pickedTrack &&
            (o.track !== "court" ||
              Object.values(state.locations).some((l) => l.ownerOrgId === o.id))
        );
        org = activeLocOrg ?? rng.pick(matchingOrgs);
      }
      const spawnLoc = (org && state.locations[org.hqLocationId]) || loc;
      const npc = generateArchetypeNpc(state, pickedTrack, org, spawnLoc, rng);
      state.characters[npc.id] = npc;
      aliveChars.push(npc);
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
      naturalDeathIds.add(retirePool[i]!.id);
      cleanupCharacterWorldPresence(state, retirePool[i]!.id, { naturalDeath: true });
    }
  }

  // Persist imperial tyrant assassination/battle-kill milestone before monthly succession rotates leaderId
  const imperialSeatLoc = Object.values(state.locations).find((l) =>
    l.tags.includes("imperial_capital")
  );
  const imperialSeatOrg = imperialSeatLoc?.ownerOrgId
    ? state.organizations[imperialSeatLoc.ownerOrgId]
    : undefined;
  if (
    imperialSeatOrg &&
    imperialSeatOrg.track === "court" &&
    imperialSeatOrg.leaderId &&
    state.characters[imperialSeatOrg.leaderId]?.alive === false &&
    !naturalDeathIds.has(imperialSeatOrg.leaderId)
  ) {
    state.flags.imperial_tyrant_slain = true;
  }

  // 4. Promote successors for any headless org or location
  ensureSuccessorsAndRulers(state, rng);

  // 5. Greenwood Outlaw Resurgence: if outlaw brotherhoods lose all surface holdings, unrest on frontier strongholds/passes allows resurgence
  const outlawOrgs = orgList.filter((o) => o.track === "outlaw" && o.leaderId !== state.playerCharId);
  const anyOutlawHolding = Object.values(state.locations).some(
    (l) => l.ownerOrgId && state.organizations[l.ownerOrgId]?.track === "outlaw"
  );
  if (!anyOutlawHolding && outlawOrgs.length > 0 && rng.next() < 0.28) {
    const playerOrgId = state.characters[state.playerCharId]?.orgId ?? null;
    const playerLocId = state.characters[state.playerCharId]?.locationId ?? null;
    const activeOutlaw = outlawOrgs.find((o) => o.leaderId && state.characters[o.leaderId]?.alive);
    const restlessTargets = Object.values(state.locations)
      .filter(
        (l) =>
          l.id !== playerLocId &&
          l.ownerOrgId !== playerOrgId &&
          (l.type === "stronghold" || l.type === "pass" || l.order <= 48) &&
          (l.order <= 58 || !l.ownerOrgId) &&
          l.totalGarrison <= 2200
      )
      .sort((a, b) => a.order - b.order || a.totalGarrison - b.totalGarrison);
    const target = restlessTargets[0];
    if (activeOutlaw && target) {
      target.ownerOrgId = activeOutlaw.id;
      target.rulerCharId = activeOutlaw.leaderId;
      target.order = clamp(Math.max(42, target.order), 0, 100);
      const rallyTroops = Math.max(750, Math.min(1400, Math.floor(target.population * 0.16)));
      target.totalGarrison = rallyTroops;
      target.garrisonTroops = {
        sword_shield: Math.round(rallyTroops * 0.6),
        crossbow: rallyTroops - Math.round(rallyTroops * 0.6),
      };
      activeOutlaw.treasury = Math.max(activeOutlaw.treasury, 1200);
      activeOutlaw.granary = Math.max(activeOutlaw.granary, 1600);
    }
  }

  // 6. Promote rising-generation legends to core status when veteran core pool thins
  promoteRisingGenerationCoreLegends(state);
}

export function promoteRisingGenerationCoreLegends(state: WorldState): void {
  const leaderSet = new Set<string>(
    Object.values(state.organizations)
      .map((o) => o.leaderId)
      .filter((id): id is string => Boolean(id))
  );
  let aliveCoreNpcs = 0;
  for (const ch of Object.values(state.characters)) {
    if (ch.alive && ch.id !== state.playerCharId && ch.isCore) {
      aliveCoreNpcs += 1;
    }
  }
  if (aliveCoreNpcs >= 24) return;

  const risingLegends = Object.values(state.characters)
    .filter(
      (c) =>
        c.alive &&
        c.id !== state.playerCharId &&
        !c.isCore &&
        (c.rank >= 4 || (leaderSet.has(c.id) && c.fame >= 240) || c.fame >= 300)
    )
    .sort((a, b) => b.rank - a.rank || b.fame - a.fame || a.id.localeCompare(b.id));

  for (const legend of risingLegends) {
    if (aliveCoreNpcs >= 24) break;
    legend.isCore = true;
    aliveCoreNpcs += 1;
  }
}

function evaluateMemoryDrivenDiplomacyAndGrudges(
  state: WorldState,
  rng: DeterministicRNG
): void {
  const orgList = Object.values(state.organizations).sort((a, b) =>
    a.id.localeCompare(b.id)
  );
  if (orgList.length < 2) return;

  // Aggregate active MemoryGraph sentiment between organizations (full bounded graph so feuds never drop out)
  const orgSentiment = new Map<string, number>();
  for (const edge of state.memoryGraph) {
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
        const courtOutlawConflict =
          (org.track === "court" && other.track === "outlaw") ||
          (org.track === "outlaw" && other.track === "court");
        const hasBloodFeud = state.memoryGraph.some((edge) => {
          if (
            (edge.type !== "slain_kin_or_master" || edge.weight < 45) &&
            (edge.type !== "betrayal" || edge.weight < 50)
          ) {
            return false;
          }
          const fc = state.characters[edge.fromCharId];
          const tc = state.characters[edge.toCharId];
          if (!fc?.alive || !tc?.alive) return false;
          return (
            (fc.orgId === org.id && tc.orgId === other.id) ||
            (fc.orgId === other.id && tc.orgId === org.id)
          );
        });
        if (
          !courtOutlawConflict &&
          !hasBloodFeud &&
          org.leaderId !== state.playerCharId &&
          other.leaderId !== state.playerCharId &&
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
          clearCharacterFactionOffice(state, officer, org.id);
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

    // Attribute uprising to the infiltrating outlaw org within the 60-day infiltration span if still active
    const infiltratorOrg =
      loc.lastInfiltratorOrgId &&
      typeof loc.lastInfiltratedDay === "number" &&
      loc.lastInfiltratedDay >= 0 &&
      state.totalDays - loc.lastInfiltratedDay <= 60
        ? state.organizations[loc.lastInfiltratorOrgId]
        : undefined;
    const infiltratorActive =
      Boolean(infiltratorOrg) &&
      infiltratorOrg!.track === "outlaw" &&
      (Boolean(infiltratorOrg!.leaderId && state.characters[infiltratorOrg!.leaderId]?.alive) ||
        Object.values(state.characters).some((c) => c.alive && c.orgId === infiltratorOrg!.id));
    const rebelOrg = infiltratorActive ? infiltratorOrg! : rng.pick(outlawOrgs);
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
      loc.garrisonTroops = state.troopTypes.dead_squad
        ? { sword_shield: 400, dead_squad: 250 }
        : { sword_shield: 650 };
      loc.totalGarrison = 650;
      if (infiltratorActive) {
        loc.lastInfiltratorOrgId = null;
        loc.lastInfiltratedDay = -999;
        const player = state.characters[state.playerCharId];
        if (player && player.alive && player.orgId === rebelOrg.id) {
          addCharacterMerit(state, player.id, 45);
        }
      }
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

  // Build road/trail adjacency map for border-aware diplomacy & war staging
  const adjLocs = new Map<string, Set<string>>();
  for (const edge of [...state.roads, ...state.trails]) {
    if (!adjLocs.has(edge.from)) adjLocs.set(edge.from, new Set());
    if (!adjLocs.has(edge.to)) adjLocs.set(edge.to, new Set());
    adjLocs.get(edge.from)!.add(edge.to);
    adjLocs.get(edge.to)!.add(edge.from);
  }

  // 1. Court / Outlaw war declarations & army dispatches (border-aware concentration)
  const militaryOrgs = orgList.filter(
    (o) => o.track === "court" || o.track === "outlaw"
  );
  for (const org of militaryOrgs) {
    if (org.leaderId === state.playerCharId) continue;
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
          loc.treasury = Math.max(0, loc.treasury - Math.round(recruitAmt * 0.55));
        }
      }
    }

    // Identify bordering rival military orgs and apply natural territorial friction
    const neighborOrgIds = new Set<string>();
    for (const loc of ownedLocs) {
      for (const nId of adjLocs.get(loc.id) ?? []) {
        const nLoc = state.locations[nId];
        if (nLoc?.ownerOrgId && nLoc.ownerOrgId !== org.id) {
          neighborOrgIds.add(nLoc.ownerOrgId);
        }
      }
    }
    for (const nOrgId of neighborOrgIds) {
      const nOrg = state.organizations[nOrgId];
      if (!nOrg || (nOrg.track !== "court" && nOrg.track !== "outlaw")) continue;
      if (org.atWarWith.includes(nOrg.id)) continue;
      if (areCoalitionPartners(state, org.id, nOrg.id)) continue;

      const nOwnedCount = locList.filter((l) => l.ownerOrgId === nOrg.id).length;
      const isGreatPowerRivalry =
        ownedLocs.length >= 6 &&
        nOwnedCount >= 6 &&
        nOrg.leaderId !== state.playerCharId;

      if (isGreatPowerRivalry) {
        const nextRel = clamp((org.relations[nOrg.id] ?? 0) - 4, -100, 100);
        org.relations[nOrg.id] = nextRel;
        nOrg.relations[org.id] = nextRel;
        if (org.allies.includes(nOrg.id) && nextRel < 25) {
          org.allies = org.allies.filter((id) => id !== nOrg.id);
          nOrg.allies = nOrg.allies.filter((id) => id !== org.id);
        }
      } else if (
        !org.allies.includes(nOrg.id) &&
        (leader.personality.hegemon >= 45 || (org.relations[nOrg.id] ?? 0) <= 10)
      ) {
        const nextRel = clamp((org.relations[nOrg.id] ?? 0) - 2, -100, 100);
        org.relations[nOrg.id] = nextRel;
        nOrg.relations[org.id] = nextRel;
      }
    }

    // Evaluate war declaration against hostile neighbors (bordering rivals prioritized)
    const hasHostileBorderRival = Array.from(neighborOrgIds).some(
      (nid) =>
        !org.allies.includes(nid) &&
        !org.atWarWith.includes(nid) &&
        !areCoalitionPartners(state, org.id, nid) &&
        (org.relations[nid] ?? 0) < -20
    );
    const baseDrive =
      ((leader.personality.hegemon + leader.personality.vengeful) / 200) * 0.22;
    const warDrive =
      Math.max(hasHostileBorderRival ? 0.1 : 0, baseDrive) * expeditionWeight;

    if (org.atWarWith.length < 2 && rng.next() < warDrive) {
      const candidates = orgList.filter(
        (other) =>
          other.id !== org.id &&
          !org.allies.includes(other.id) &&
          !org.atWarWith.includes(other.id) &&
          !areCoalitionPartners(state, org.id, other.id) &&
          (org.relations[other.id] ?? 0) < -20 &&
          locList.some((l) => l.ownerOrgId === other.id)
      );
      const borderCandidates = candidates.filter((c) => neighborOrgIds.has(c.id));
      const enemy = rng.pick(borderCandidates.length > 0 ? borderCandidates : candidates);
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

    // Dispatch concentrated border expedition against a reachable enemy location
    const activeSquadCount = Object.keys(state.squads).length;
    if (
      activeSquadCount < MAX_ACTIVE_AI_SQUADS &&
      org.atWarWith.length > 0 &&
      rng.next() < 0.42 * expeditionWeight
    ) {
      const enemyLocs = locList.filter(
        (l) =>
          l.ownerOrgId &&
          org.atWarWith.includes(l.ownerOrgId) &&
          !areCoalitionPartners(state, org.id, l.ownerOrgId)
      );
      const coalitionHegemonId =
        isCoalitionMember(state, org.id) && state.activeCoalition
          ? state.activeCoalition.targetHegemonOrgId
          : null;
      // Prefer adjacent (staging, enemyTarget) pairs where concentrated force has realistic win odds
      let staging: Location | undefined;
      let targetLoc: Location | undefined;
      let bestPairScore = -Infinity;
      for (const sLoc of ownedLocs) {
        if (sLoc.totalGarrison < 900) continue;
        const adjSet = adjLocs.get(sLoc.id) ?? new Set<string>();
        for (const eLoc of enemyLocs) {
          const isAdj = adjSet.has(eLoc.id);
          const ratio = (sLoc.totalGarrison * 0.48) / Math.max(300, eLoc.totalGarrison);
          const coalitionFocusBonus =
            coalitionHegemonId && eLoc.ownerOrgId === coalitionHegemonId ? 18 : 0;
          const score = (isAdj ? 10 : 0) + ratio * 6 + coalitionFocusBonus;
          if (score > bestPairScore) {
            bestPairScore = score;
            staging = sLoc;
            targetLoc = eLoc;
          }
        }
      }
      if (!staging || !targetLoc) {
        staging = ownedLocs
          .filter((l) => l.totalGarrison >= 1200)
          .sort((a, b) => b.totalGarrison - a.totalGarrison)[0];
        targetLoc = rng.pick(enemyLocs);
      }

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
          // Commit 48% of staging garrison (preserving 52% home defense), optionally reinforced by 1 adjacent friendly city
          const sendRatio = 0.48;
          const sentMap: Partial<Record<TroopType, number>> = {};
          let totalSent = 0;
          const drawFrom = (loc: Location, ratio: number) => {
            let drawn = 0;
            for (const key of Object.keys(loc.garrisonTroops) as TroopType[]) {
              const avail = loc.garrisonTroops[key] ?? 0;
              const take = Math.floor(avail * ratio);
              if (take > 0) {
                loc.garrisonTroops[key] = avail - take;
                sentMap[key] = (sentMap[key] ?? 0) + take;
                drawn += take;
              }
            }
            loc.totalGarrison = Math.max(0, loc.totalGarrison - drawn);
            totalSent += drawn;
          };

          drawFrom(staging, sendRatio);
          if (totalSent < targetLoc.totalGarrison * 1.05) {
            const supportLoc = ownedLocs.find(
              (l) =>
                l.id !== staging!.id &&
                l.totalGarrison >= 1200 &&
                (adjLocs.get(staging!.id)?.has(l.id) ?? false)
            );
            if (supportLoc) {
              drawFrom(supportLoc, 0.35);
            }
          }

          const sentStacks: TroopStack[] = (
            Object.entries(sentMap) as Array<[TroopType, number]>
          )
            .filter(([, count]) => count > 0)
            .map(([type, count]) => ({ type, count, morale: 86 }));

          if (totalSent > 0 && sentStacks.length > 0) {
            const marchLogisticsCost = Math.round(totalSent * 0.12);
            if (marchLogisticsCost > 0 && org.treasury > 2_400) {
              org.treasury = Math.max(
                2_200,
                org.treasury - Math.min(marchLogisticsCost, org.treasury - 2_200)
              );
            }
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
          }
        }
      }
    }
  }

  // 2. Merchant Guilds: autonomous branch/monopoly expansion & profitable caravan dispatches
  const merchantOrgs = orgList.filter((o) => o.track === "merchant");
  for (const mOrg of merchantOrgs) {
    if (mOrg.leaderId === state.playerCharId) continue;
    mOrg.branches = mOrg.branches ?? [];
    if (mOrg.treasury >= 2800 && mOrg.branches.length < 4 && rng.next() < 0.35) {
      const branchCands = locList
        .filter(
          (l) =>
            l.id !== mOrg.hqLocationId &&
            !mOrg.branches!.includes(l.id) &&
            (l.type === "city" || l.type === "port" || l.type === "ferry") &&
            l.prosperity >= 52 &&
            (!l.ownerOrgId || !mOrg.atWarWith.includes(l.ownerOrgId))
        )
        .sort((a, b) => b.prosperity - a.prosperity);
      const chosen = rng.pick(branchCands.slice(0, 4));
      if (chosen) {
        mOrg.treasury -= 600;
        mOrg.branches.push(chosen.id);
        chosen.prosperity = clamp(chosen.prosperity + 2, 0, 100);
        chosen.treasury = clamp(chosen.treasury + 180, 0, MAX_TREASURY_CAP);
      }
    } else if (mOrg.treasury >= 3400 && rng.next() < 0.25) {
      mOrg.monopolies = mOrg.monopolies ?? {};
      const openRegions = Object.values(state.regions).filter((reg) => {
        return !Object.values(state.organizations).some(
          (o) => typeof o.monopolies?.[reg.id] === "number" && o.monopolies[reg.id]! >= state.totalDays
        );
      });
      const targetReg = rng.pick(openRegions);
      if (targetReg) {
        mOrg.treasury -= 900;
        mOrg.monopolies[targetReg.id] = state.totalDays + 180;
      }
    }
  }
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
    const sLeader = sOrg.leaderId ? state.characters[sOrg.leaderId] : undefined;
    if (sOrg.leaderId !== state.playerCharId) {
      sOrg.branches = sOrg.branches ?? [];
      if (sOrg.treasury >= 2200 && sOrg.branches.length < 3 && rng.next() < 0.3) {
        const dojoCands = locList.filter(
          (l) =>
            l.id !== sOrg.hqLocationId &&
            !sOrg.branches!.includes(l.id) &&
            (l.type === "city" || l.type === "pass") &&
            (!hq || l.regionId === hq.regionId || (adjLocs.get(hq.id)?.has(l.id) ?? false)) &&
            (!l.ownerOrgId || !sOrg.atWarWith.includes(l.ownerOrgId))
        );
        const dojoLoc = rng.pick(dojoCands);
        if (dojoLoc) {
          sOrg.treasury -= 600;
          sOrg.branches.push(dojoLoc.id);
          if (sLeader && sLeader.alive) {
            sLeader.fame = clamp(sLeader.fame + 15, 0, 100_000);
          }
        }
      }
      if (sectMembers.length < 10 && rng.next() < 0.3) {
        const reachRegion = hq?.regionId;
        const branchSet = new Set(sOrg.branches);
        const prodigies = Object.values(state.characters).filter(
          (c) =>
            c.alive &&
            !c.orgId &&
            c.id !== state.playerCharId &&
            c.stats.martial >= 68 &&
            (branchSet.has(c.locationId) ||
              (reachRegion && state.locations[c.locationId]?.regionId === reachRegion))
        );
        const recruit = rng.pick(prodigies);
        if (recruit) {
          clearCharacterFactionOffice(state, recruit);
          recruit.orgId = sOrg.id;
          recruit.track = "sect";
          recruit.rank = 1;
          recruit.title = getRankTitle(state, "sect", 1);
          sectMembers.push(recruit);
          if (sLeader && sLeader.alive && recruit.age < sLeader.age) {
            recruit.masterId = recruit.masterId ?? sLeader.id;
            sLeader.discipleIds = sLeader.discipleIds ?? [];
            if (!sLeader.discipleIds.includes(recruit.id)) {
              sLeader.discipleIds.push(recruit.id);
            }
          }
        }
      }
    }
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

    // Vendetta-driven martial duel or assassin contract (scoped to this sect's members and targeted explicitly)
    if (Object.keys(state.squads).length < MAX_ACTIVE_AI_SQUADS && rng.next() < 0.2) {
      const grudgeCandidates = state.memoryGraph.filter(
        (m) =>
          (m.type === "betrayal" ||
            m.type === "crippled" ||
            m.type === "slain_kin_or_master") &&
          state.characters[m.fromCharId]?.alive &&
          state.characters[m.fromCharId]?.orgId === sOrg.id &&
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
            targetCharId: target.id,
          };
        }
      }
    }
  }
}

function runMonthlyDaYinCanonGovernanceTick(state: WorldState): void {
  const orgList = Object.values(state.organizations).sort((a, b) => a.id.localeCompare(b.id));
  const locList = Object.values(state.locations).sort((a, b) => a.id.localeCompare(b.id));
  const charList = Object.values(state.characters).sort((a, b) => a.id.localeCompare(b.id));

  // 1. Prune stale office holders and apply lightweight AI sovereign appointments
  for (const org of orgList) {
    if (org.officeHolders) {
      for (const officeKey of Object.keys(org.officeHolders) as FactionOfficeId[]) {
        const holderId = org.officeHolders[officeKey];
        const holder = holderId ? state.characters[holderId] : undefined;
        if (
          !holder ||
          !holder.alive ||
          holder.orgId !== org.id ||
          holder.id === org.leaderId
        ) {
          delete org.officeHolders[officeKey];
          if (holder && holder.factionOfficeId === officeKey) {
            holder.factionOfficeId = null;
          }
        }
      }
    }

    // Lightweight AI sovereign auto-appointment of idle top R3 court officers
    if (
      org.track === "court" &&
      org.leaderId &&
      org.leaderId !== state.playerCharId &&
      state.characters[org.leaderId]?.alive
    ) {
      org.officeHolders = org.officeHolders ?? {};
      const idleSeniorOfficers = charList.filter(
        (c) =>
          c.alive &&
          c.orgId === org.id &&
          c.id !== org.leaderId &&
          c.id !== state.playerCharId &&
          c.rank >= 3 &&
          !c.factionOfficeId
      );

      if (!org.officeHolders.chancellor && idleSeniorOfficers.length > 0) {
        const bestCivil = idleSeniorOfficers
          .slice()
          .sort(
            (a, b) =>
              b.stats.politics + b.stats.intellect - (a.stats.politics + a.stats.intellect) ||
              a.id.localeCompare(b.id)
          )[0];
        if (bestCivil) {
          org.officeHolders.chancellor = bestCivil.id;
          bestCivil.factionOfficeId = "chancellor";
          bestCivil.officeResentment = 0;
        }
      }

      if (!org.officeHolders.privy_commissioner) {
        const remaining = idleSeniorOfficers.filter((c) => !c.factionOfficeId);
        const bestMartial = remaining
          .slice()
          .sort(
            (a, b) =>
              b.stats.command + b.stats.martial - (a.stats.command + a.stats.martial) ||
              a.id.localeCompare(b.id)
          )[0];
        if (bestMartial) {
          org.officeHolders.privy_commissioner = bestMartial.id;
          bestMartial.factionOfficeId = "privy_commissioner";
          bestMartial.officeResentment = 0;
        }
      }
    }
  }

  // 2. Build governed-city set & evaluate monthly under-rewarded resentment + accolade ticks
  const governorIds = new Set<string>();
  for (const loc of locList) {
    if (loc.ownerOrgId && loc.rulerCharId) {
      governorIds.add(loc.rulerCharId);
    }
  }

  for (const ch of charList) {
    if (!ch.alive) continue;

    // Accolade monthly dividends (strictly drawn from org.treasury — 0 silver minted) & fame ticks
    const accMods = getAccoladeModifiers(ch.honoraryAccolade);
    if (accMods.monthlyDividendSilver > 0 && ch.orgId) {
      const divOrg = state.organizations[ch.orgId];
      if (divOrg && divOrg.treasury >= accMods.monthlyDividendSilver) {
        divOrg.treasury = Math.max(0, divOrg.treasury - accMods.monthlyDividendSilver);
        ch.wealth = clamp(ch.wealth + accMods.monthlyDividendSilver, 0, MAX_TREASURY_CAP);
      }
    }
    if (accMods.monthlyFameBonus > 0) {
      ch.fame = clamp(ch.fame + accMods.monthlyFameBonus, 0, 100_000);
    }

    // Monthly resentment drift for unappointed R2+ high-merit non-sovereign officers
    if (!ch.orgId) continue;
    const org = state.organizations[ch.orgId];
    if (!org || isCharacterOrgSovereign(state, ch.id)) continue;

    const maxStat = Math.max(
      ch.stats.martial,
      ch.stats.command,
      ch.stats.intellect,
      ch.stats.politics,
      ch.stats.charm
    );
    const qualifiesHighMerit =
      ch.rank >= 2 && ((ch.merit ?? 0) >= 260 || (ch.rank >= 3 && maxStat >= 82));
    const hasPostOrHonor =
      Boolean(resolveEffectiveFactionOfficeId(state, ch)) ||
      governorIds.has(ch.id) ||
      ch.grantedPurpleGold === true;

    if (qualifiesHighMerit && !hasPostOrHonor) {
      const nextResentment = clamp(
        (ch.officeResentment ?? 0) + (ch.rank >= 3 ? 14 : 9),
        0,
        100
      );
      ch.officeResentment = nextResentment;
      if (
        nextResentment >= 60 &&
        org.leaderId === state.playerCharId &&
        ch.id !== state.playerCharId
      ) {
        ch.affinityToPlayer = clamp(ch.affinityToPlayer - 4, -100, 100);
      }
    } else if (hasPostOrHonor && (ch.officeResentment ?? 0) > 0) {
      ch.officeResentment = Math.max(0, (ch.officeResentment ?? 0) - 10);
    }
  }

  // 3. Apply unique faction office monthly HQ-region order & tax yield modifiers
  for (const org of orgList) {
    const activeOffices = new Set<FactionOfficeId>();
    if (org.officeHolders) {
      for (const officeKey of Object.keys(org.officeHolders) as FactionOfficeId[]) {
        const holderId = org.officeHolders[officeKey];
        const holder = holderId ? state.characters[holderId] : undefined;
        if (holder && holder.alive && holder.orgId === org.id && holder.id !== org.leaderId) {
          activeOffices.add(officeKey);
        }
      }
    }
    for (const ch of charList) {
      const effectiveOffice = resolveEffectiveFactionOfficeId(state, ch);
      if (ch.alive && ch.orgId === org.id && effectiveOffice) {
        activeOffices.add(effectiveOffice);
      }
    }
    if (activeOffices.size === 0) continue;

    let hqRegionOrderBonus = 0;
    let monthlyTaxBonusPct = 0;
    for (const officeId of activeOffices) {
      const mods = getFactionOfficeModifiers(officeId);
      hqRegionOrderBonus += mods.hqRegionOrderMonthlyBonus;
      monthlyTaxBonusPct += mods.monthlyTaxBonusPct;
    }

    const ownedLocs = locList.filter((l) => l.ownerOrgId === org.id);
    if (hqRegionOrderBonus > 0) {
      const hq = state.locations[org.hqLocationId];
      const hqRegionId = hq?.regionId;
      for (const loc of ownedLocs) {
        if (hqRegionId ? loc.regionId === hqRegionId : loc.id === org.hqLocationId) {
          loc.order = clamp(loc.order + hqRegionOrderBonus, 0, 100);
        }
      }
    }

    if (monthlyTaxBonusPct > 0 && ownedLocs.length > 0) {
      const baseTaxProxy = ownedLocs.reduce(
        (sum, loc) => sum + Math.min(120, Math.round(loc.prosperity * 1.4)),
        0
      );
      const bonusSilver = Math.min(220, Math.round(baseTaxProxy * monthlyTaxBonusPct));
      if (bonusSilver > 0) {
        org.treasury = clamp(org.treasury + bonusSilver, 0, MAX_TREASURY_CAP);
      }
    }
  }

  // 4. Prune completed/expired/stale Black-Iron bounty contracts and refund unspent patron escrow
  if (Array.isArray(state.blackIronBounties) && state.blackIronBounties.length > 0) {
    const kept: BlackIronBountyContract[] = [];
    for (const b of state.blackIronBounties) {
      const contractorAlive = Boolean(state.characters[b.contractorCharId]?.alive);
      const targetOrgExists = Boolean(state.organizations[b.targetOrgId]);
      const shouldPrune =
        Boolean(b.completed) ||
        b.expiresDay < state.totalDays ||
        !contractorAlive ||
        !targetOrgExists;
      if (shouldPrune) {
        if (!b.completed && b.patronOrgId && (b.escrowedSilver ?? 0) > 0) {
          const patronOrg = state.organizations[b.patronOrgId];
          if (patronOrg) {
            patronOrg.treasury = clamp(
              patronOrg.treasury + (b.escrowedSilver ?? 0),
              0,
              MAX_TREASURY_CAP
            );
          }
          b.escrowedSilver = 0;
        }
        continue;
      }
      kept.push(b);
    }
    state.blackIronBounties = kept;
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

  // Bound MemoryGraph, prune unreferenced dead procedural NPCs, and GC expired cooldowns
  compactMemoryGraph(state);
  const player = state.characters[state.playerCharId];
  const protectedIds = new Set<string>([state.playerCharId]);
  if (player) {
    if (player.masterId) protectedIds.add(player.masterId);
    for (const id of player.swornSiblings ?? []) protectedIds.add(id);
    for (const id of player.heirIds ?? []) protectedIds.add(id);
    for (const id of player.discipleIds ?? []) protectedIds.add(id);
  }
  for (const id of state.playerCompanions ?? []) protectedIds.add(id);
  for (const edge of state.memoryGraph) {
    protectedIds.add(edge.fromCharId);
    protectedIds.add(edge.toCharId);
  }
  for (const sq of Object.values(state.squads)) {
    protectedIds.add(sq.ownerCharId);
  }
  for (const chId of Object.keys(state.characters)) {
    if (!chId.startsWith("char_gen_") || protectedIds.has(chId)) continue;
    const ch = state.characters[chId];
    if (ch && !ch.alive && !ch.isCore) {
      delete state.characters[chId];
      if (state.activeMissions) delete state.activeMissions[chId];
      if (state.debateScoutCache) delete state.debateScoutCache[chId];
    }
  }
  pruneExpiredCooldowns(state);
  pruneCoalitionAndAidCooldowns(state);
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
  debutAnnualRisingProdigies(state, activeRng);

  // 3. MemoryGraph-driven diplomacy, defections, vendettas, AI peace treaties & anti-hegemon coalitions
  evaluateMemoryDrivenDiplomacyAndGrudges(state, activeRng);
  resolveAiPeaceTreaties(state, activeRng);
  evaluateMonthlyCoalitionCheck(state, activeRng);

  // 3b. Living Kyushu: idle NPC roaming, visiting & quiet cultivation
  runLivingNpcRoamingAndGrowth(state, activeRng);

  // 4. Autonomous war, trade, sect, outlaw actions & monthly bounty board refresh
  runFactionMilitaryAndTradeAi(state, activeRng, narrative);
  refreshMonthlyBountyContracts(state, activeRng);

  // 5. Low-order peasant/outlaw uprisings & anti-stagnation balance
  handleUprisingsAndUnrest(state, activeRng);

  // 5b. Promote rising-generation rank-4 / high-fame legends into core hero roster
  promoteRisingGenerationCoreLegends(state);

  // 5c. Da Yin institutional canon monthly ticks (resentment, accolades, unique offices, AI appointments)
  runMonthlyDaYinCanonGovernanceTick(state);

  // 6. Final strict numerical safety clamp
  sanitizeBoundedWorld(state);

  state.rngState = activeRng.getState();
}

export const runMonthlyAiAndWorldEvolution = runMonthlyAiTick;
