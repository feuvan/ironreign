import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { applyDuelFateChoice, completeDuel, startDuel } from "../../src/sim/duel";
import {
  getActiveNemesisEntries,
  getRelationshipScore,
  hasIrreconcilableBloodFeud,
  recordMemoryEdge,
} from "../../src/sim/memoryGraph";
import {
  CHALLENGE_COOLDOWN_DAYS,
  CHALLENGE_ENERGY_COST,
  CONFIDANT_AID_COOLDOWN_DAYS,
  CONFIDANT_PRISON_ENERGY_RESTORE,
  CONFIDANT_PRISON_JAILBREAK_BONUS,
  CONFIDANT_SCHOLAR_XP_GAIN,
  CONFIDANT_SILVER_RELIEF_AMOUNT,
  MAX_ACTIVE_NEMESES,
  MAX_NEMESIS_REGISTRY_ENTRIES,
  NEMESIS_ENCOUNTER_COOLDOWN_DAYS,
  NEMESIS_PROTECTION_DAYS,
  RECONCILE_ENERGY_COST,
  RECONCILE_SILVER_COST,
  evaluateMonthlyConfidantCrisisAid,
  issueNemesisChallenge,
  processMonthlyNemesisEvolutionAndPursuit,
  reconcileMemoryGrudge,
  registerNemesisFromDuelDisposition,
  syncReconcileDebateOutcome,
} from "../../src/sim/nemesis";
import { buildPackBundleFromRawFiles, createWorldFromPack } from "../../src/sim/packLoader";
import { resolveDebateOutcome } from "../../src/sim/rhetoric";
import { DeterministicRNG } from "../../src/sim/rng";
import { setCharacterImprisoned } from "../../src/sim/stateStore";
import { resolveImprisonment, resolveInterception, tickDay } from "../../src/sim/timeEngine";
import type { Character, WorldState } from "../../src/sim/types";

const DAYIN_PACK_DIR = path.resolve(__dirname, "../../packs/dayin-core");

function loadDayinRawFiles(): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (dir: string, relBase: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.name.endsWith(".json")) {
        files[rel] = fs.readFileSync(full, "utf8");
      }
    }
  };
  walk(DAYIN_PACK_DIR, "");
  return files;
}

const DAYIN_RAW = loadDayinRawFiles();

function makeWorld(seed = 20260350): WorldState {
  const bundle = buildPackBundleFromRawFiles(DAYIN_RAW);
  return createWorldFromPack(bundle, {
    scenarioId: "epic_crack",
    seed,
  });
}

function pickDistinctNpcs(state: WorldState, count: number): Character[] {
  return Object.values(state.characters)
    .filter((c) => c.alive && c.id !== state.playerCharId)
    .sort((a, b) => a.id.localeCompare(b.id))
    .slice(0, count);
}

describe("v0.35.0 Nemesis Registry, Interactive Memory Actions & Confidant Crisis Aid", () => {
  it("registers blood_avenger on execute/cripple and worthy_rival on spare while enforcing MAX_ACTIVE_NEMESES = 3 and registry cap <= 8", () => {
    const state = makeWorld(3501);
    const rng = new DeterministicRNG(state.rngState);
    const player = state.characters[state.playerCharId]!;
    const npcs = pickDistinctNpcs(state, 16);

    // 1. Execute victim with two sworn siblings -> picks highest martial (>= 62) as blood_avenger
    const victim1 = npcs[0]!;
    const weakBro = npcs[1]!;
    const strongBro = npcs[2]!;
    weakBro.stats.martial = 64;
    strongBro.stats.martial = 84;
    victim1.swornSiblings = [weakBro.id, strongBro.id];
    victim1.alive = false;

    const avenger1 = registerNemesisFromDuelDisposition(state, victim1.id, "execute", rng);
    expect(avenger1).not.toBeNull();
    expect(avenger1!.charId).toBe(strongBro.id);
    expect(avenger1!.kind).toBe("blood_avenger");
    expect(avenger1!.originCharId).toBe(victim1.id);
    expect(avenger1!.tier).toBe(1);
    expect(avenger1!.resolved).toBe(false);

    // 2. Cripple victim2 -> picks surviving disciple as blood_avenger
    const victim2 = npcs[3]!;
    const disciple2 = npcs[4]!;
    disciple2.stats.martial = 70;
    victim2.discipleIds = [disciple2.id];
    const avenger2 = registerNemesisFromDuelDisposition(state, victim2.id, "cripple", rng);
    expect(avenger2).not.toBeNull();
    expect(avenger2!.charId).toBe(disciple2.id);
    expect(avenger2!.kind).toBe("blood_avenger");

    // 3. Spare proud/martial warrior (>= 72 martial, not close confidant) -> worthy_rival
    const proudWarrior = npcs[5]!;
    proudWarrior.stats.martial = 80;
    proudWarrior.personality.martial = 75;
    proudWarrior.affinityToPlayer = 10;
    const rival = registerNemesisFromDuelDisposition(state, proudWarrior.id, "spare", rng);
    expect(rival).not.toBeNull();
    expect(rival!.charId).toBe(proudWarrior.id);
    expect(rival!.kind).toBe("worthy_rival");

    expect(getActiveNemesisEntries(state).length).toBe(MAX_ACTIVE_NEMESES);

    // 4. Attempting to register a 4th active nemesis is strictly blocked
    const fourthWarrior = npcs[6]!;
    fourthWarrior.stats.martial = 88;
    fourthWarrior.personality.martial = 85;
    fourthWarrior.affinityToPlayer = 0;
    const blocked = registerNemesisFromDuelDisposition(state, fourthWarrior.id, "spare", rng);
    expect(blocked).toBeNull();
    expect(getActiveNemesisEntries(state).length).toBe(MAX_ACTIVE_NEMESES);

    // 5. Evict oldest resolved entries so total registry size stays strictly <= 8
    for (let i = 0; i < 8; i++) {
      const resolvedChar = npcs[7 + i]!;
      state.nemesisRegistry![resolvedChar.id] = {
        charId: resolvedChar.id,
        kind: "worthy_rival",
        tier: 1,
        formedDay: i,
        lastEncounterDay: i,
        activeSquadId: null,
        resolved: true,
      };
    }
    // Resolve one active and register another to trigger pruning
    state.nemesisRegistry![disciple2.id]!.resolved = true;
    const fifthWarrior = npcs[15]!;
    fifthWarrior.stats.martial = 85;
    fifthWarrior.personality.martial = 80;
    fifthWarrior.affinityToPlayer = 0;
    fifthWarrior.swornSiblings = [];
    player.swornSiblings = [];
    const addedAfterPrune = registerNemesisFromDuelDisposition(state, fifthWarrior.id, "spare", rng);
    expect(addedAfterPrune).not.toBeNull();
    expect(Object.keys(state.nemesisRegistry!).length).toBeLessThanOrEqual(
      MAX_NEMESIS_REGISTRY_ENTRIES
    );
    expect(getActiveNemesisEntries(state).length).toBeLessThanOrEqual(MAX_ACTIVE_NEMESES);
  });

  it("evolves active nemeses through tier 1->3 with cumulative martial gain <= +9, stat cap <= 100, and zero RNG drain when empty", () => {
    const state = makeWorld(3502);
    const rng = new DeterministicRNG(state.rngState);

    // Zero RNG consumption when there are no active nemeses
    const rngBeforeEmpty = rng.getState();
    processMonthlyNemesisEvolutionAndPursuit(state, rng);
    expect(rng.getState()).toBe(rngBeforeEmpty);

    const [normalNpc, nearCapNpc] = pickDistinctNpcs(state, 2);
    normalNpc!.stats.martial = 76;
    nearCapNpc!.stats.martial = 98;
    const beforeNormal = normalNpc!.stats.martial;

    state.nemesisRegistry = {
      [normalNpc!.id]: {
        charId: normalNpc!.id,
        kind: "blood_avenger",
        tier: 1,
        formedDay: 1,
        lastEncounterDay: 1,
        activeSquadId: null,
        resolved: false,
      },
      [nearCapNpc!.id]: {
        charId: nearCapNpc!.id,
        kind: "worthy_rival",
        tier: 1,
        formedDay: 1,
        lastEncounterDay: 1,
        activeSquadId: null,
        resolved: false,
      },
    };

    // Simulate 10 monthly ticks across 300 days
    for (let m = 1; m <= 10; m++) {
      state.totalDays = m * 30;
      processMonthlyNemesisEvolutionAndPursuit(state, rng);
    }

    expect(state.nemesisRegistry[normalNpc!.id]!.tier).toBe(3);
    expect(state.nemesisRegistry[nearCapNpc!.id]!.tier).toBe(3);

    const martialDelta = normalNpc!.stats.martial - beforeNormal;
    expect(martialDelta).toBeGreaterThan(0);
    expect(martialDelta).toBeLessThanOrEqual(9);
    expect(normalNpc!.stats.martial).toBeLessThanOrEqual(100);
    expect(nearCapNpc!.stats.martial).toBeLessThanOrEqual(100);
  });

  it("enforces 45-day protection/cooldown, single nemesis squad cap, avoid retreat option, and non-lethal nemesis defeat", () => {
    const state = makeWorld(3503);
    const rng = new DeterministicRNG(state.rngState);
    const player = state.characters[state.playerCharId]!;
    const [avengerA, avengerB] = pickDistinctNpcs(state, 2);

    const distantLocId = Object.keys(state.locations).find((id) => id !== player.locationId)!;
    avengerA!.locationId = distantLocId;
    avengerB!.locationId = distantLocId;
    avengerA!.stats.martial = 85;
    avengerB!.stats.martial = 78;

    state.nemesisRegistry = {
      [avengerA!.id]: {
        charId: avengerA!.id,
        kind: "blood_avenger",
        tier: 2,
        formedDay: 1,
        lastEncounterDay: 1,
        activeSquadId: null,
        resolved: false,
      },
      [avengerB!.id]: {
        charId: avengerB!.id,
        kind: "blood_avenger",
        tier: 1,
        formedDay: 1,
        lastEncounterDay: 1,
        activeSquadId: null,
        resolved: false,
      },
    };

    // During 45-day protection period: no pursuit squad dispatched
    state.totalDays = NEMESIS_PROTECTION_DAYS - 5;
    processMonthlyNemesisEvolutionAndPursuit(state, rng);
    expect(Object.keys(state.squads).filter((id) => id.startsWith("sq_nemesis_")).length).toBe(0);

    // After 45-day protection & 45-day cooldown: exactly 1 nemesis pursuit squad dispatched
    state.totalDays = NEMESIS_PROTECTION_DAYS + NEMESIS_ENCOUNTER_COOLDOWN_DAYS;
    processMonthlyNemesisEvolutionAndPursuit(state, rng);
    const nemesisSquads1 = Object.keys(state.squads).filter((id) => id.startsWith("sq_nemesis_"));
    expect(nemesisSquads1.length).toBe(1);

    // Second monthly tick while squad is still in transit: strictly capped at 1 squad
    state.totalDays += 30;
    processMonthlyNemesisEvolutionAndPursuit(state, rng);
    const nemesisSquads2 = Object.keys(state.squads).filter((id) => id.startsWith("sq_nemesis_"));
    expect(nemesisSquads2.length).toBe(1);

    // Move squad to arrival at player's city and tickDay -> triggers PendingInterception with avoid option
    const sqId = nemesisSquads2[0]!;
    const sq = state.squads[sqId]!;
    const destLoc = state.locations[player.locationId]!;
    sq.destinationId = player.locationId;
    sq.path = [player.locationId];
    sq.edgeIndex = 0;
    sq.edgeProgress = 0;
    sq.pos = { x: destLoc.x, y: destLoc.y };
    state.pendingEvent = null;
    state.pendingInterception = null;

    tickDay(state);
    expect(state.pendingInterception).not.toBeNull();
    expect(state.pendingInterception!.kind).toBe("duel_encounter");
    expect(state.pendingInterception!.targetCharId).toBe(sq.ownerCharId);

    // Choosing "avoid" must succeed cleanly and reset nemesis encounter cooldown
    const healthBeforeAvoid = player.health;
    const avoidRes = resolveInterception(state, "avoid");
    expect(avoidRes.resolved).toBe(true);
    expect(avoidRes.outcome).toBe("avoided");
    expect(state.pendingInterception).toBeNull();
    expect(player.alive).toBe(true);
    expect(player.health).toBeLessThanOrEqual(healthBeforeAvoid);
    expect(state.nemesisRegistry[sq.ownerCharId]!.lastEncounterDay).toBe(state.totalDays);

    // Even under extreme infamy + Tier-3 blood feud, losing a duel to a nemesis NEVER kills player (Game Over)
    const nemId = avengerA!.id;
    state.nemesisRegistry[nemId]!.tier = 3;
    player.infamy = 500;
    player.wealth = 500;
    player.fame = 100;
    recordMemoryEdge(state, nemId, player.id, "slain_kin_or_master", 85, "memory.blood_feud");

    for (let trial = 0; trial < 20; trial++) {
      player.health = player.maxHealth;
      const duel = startDuel(state, {
        enemyCharIds: [nemId],
        mode: "duel",
        locationId: player.locationId,
        isSparring: false,
      });
      duel.outcome = "lose";
      const out = completeDuel(state, undefined, new DeterministicRNG(7000 + trial));
      expect(out.outcome).toBe("lose");
      expect(player.alive).toBe(true);
      expect(state.pendingInheritance).toBeNull();
      expect(player.health).toBeGreaterThanOrEqual(10);
      expect(state.nemesisRegistry[nemId]!.lastEncounterDay).toBe(state.totalDays);
    }
  });

  it("blocks Tier-3 slain_kin_or_master >= 75 blood feuds in reconcileMemoryGrudge and resolves reconcilable grudges via 3-round debate", () => {
    const state = makeWorld(3504);
    const player = state.characters[state.playerCharId]!;
    const [bloodFeudTarget, normalGrudgeTarget, loseTarget] = pickDistinctNpcs(state, 3);
    const otherLocId = Object.keys(state.locations).find((id) => id !== player.locationId)!;

    // 1. Different city rejected
    normalGrudgeTarget!.locationId = otherLocId;
    recordMemoryEdge(state, normalGrudgeTarget!.id, player.id, "betrayal", 60, "memory.duel_crippled");
    const diffCity = reconcileMemoryGrudge(state, normalGrudgeTarget!.id);
    expect(diffCity.ok).toBe(false);
    expect(diffCity.reasonKey).toBe("sim:nemesis.reason_not_same_city");

    // 2. Tier-3 blood_avenger with slain_kin_or_master >= 75 strictly rejected
    bloodFeudTarget!.locationId = player.locationId;
    player.wealth = 1000;
    player.health = player.maxHealth;
    state.nemesisRegistry = {
      [bloodFeudTarget!.id]: {
        charId: bloodFeudTarget!.id,
        kind: "blood_avenger",
        tier: 3,
        formedDay: 1,
        lastEncounterDay: 1,
        activeSquadId: null,
        resolved: false,
      },
      [normalGrudgeTarget!.id]: {
        charId: normalGrudgeTarget!.id,
        kind: "blood_avenger",
        tier: 2,
        formedDay: 1,
        lastEncounterDay: 1,
        activeSquadId: null,
        resolved: false,
      },
    };
    recordMemoryEdge(
      state,
      bloodFeudTarget!.id,
      player.id,
      "slain_kin_or_master",
      75,
      "memory.blood_feud"
    );
    expect(hasIrreconcilableBloodFeud(state, bloodFeudTarget!.id, player.id)).toBe(true);
    const blockedFeud = reconcileMemoryGrudge(state, bloodFeudTarget!.id);
    expect(blockedFeud.ok).toBe(false);
    expect(blockedFeud.debateStarted).toBe(false);
    expect(blockedFeud.reasonKey).toBe("sim:nemesis.reason_irreconcilable_blood_feud");

    // 3. Reconcilable grudge in same city deducts 200 silver + 12 energy and starts reconcile debate
    normalGrudgeTarget!.locationId = player.locationId;
    normalGrudgeTarget!.affinityToPlayer = -30;
    const silverBefore = player.wealth;
    const healthBefore = player.health;
    const started = reconcileMemoryGrudge(state, normalGrudgeTarget!.id);
    expect(started.ok).toBe(true);
    expect(started.debateStarted).toBe(true);
    expect(player.wealth).toBe(silverBefore - RECONCILE_SILVER_COST);
    expect(player.health).toBe(healthBefore - RECONCILE_ENERGY_COST);
    expect(state.pendingDebate).not.toBeNull();
    expect(state.pendingDebate!.stakeKind).toBe("reconcile");
    expect(state.pendingDebate!.maxRounds).toBe(3);

    // Simulate winning via resolveDebateOutcome + syncReconcileDebateOutcome
    state.pendingDebate!.composure = 0;
    state.pendingDebate!.playerMomentum = 25;
    const debateRes = resolveDebateOutcome(state);
    expect(debateRes.won).toBe(true);
    expect(state.pendingDebate).toBeNull();

    const affinityBeforeSync = normalGrudgeTarget!.affinityToPlayer;
    syncReconcileDebateOutcome(state);

    const remainingGrudgeWeight = state.memoryGraph
      .filter((e) => e.fromCharId === normalGrudgeTarget!.id && e.toCharId === player.id)
      .filter((e) => e.type === "betrayal")
      .reduce((s, e) => s + e.weight, 0);
    // >= 70% attenuation on weight 60 => <= 18
    expect(remainingGrudgeWeight).toBeLessThanOrEqual(Math.floor(60 * 0.3));
    expect(normalGrudgeTarget!.affinityToPlayer).toBe(affinityBeforeSync + 25);
    expect(state.nemesisRegistry[normalGrudgeTarget!.id]!.resolved).toBe(true);

    // 4. Losing reconciliation debate applies -8 affinity penalty
    loseTarget!.locationId = player.locationId;
    loseTarget!.affinityToPlayer = 0;
    recordMemoryEdge(state, loseTarget!.id, player.id, "crippled", 50, "memory.duel_crippled");
    const startedLose = reconcileMemoryGrudge(state, loseTarget!.id);
    expect(startedLose.ok).toBe(true);
    state.pendingDebate!.outcome = "lose";
    syncReconcileDebateOutcome(state);
    expect(loseTarget!.affinityToPlayer).toBe(-8);
    expect(state.pendingDebate).toBeNull();
  });

  it("issues nemesis challenges in same city (converting spared worthy_rival into confidant) and distant city with 20-day cooldown", () => {
    const state = makeWorld(3505);
    const player = state.characters[state.playerCharId]!;
    const [rival, distantAvenger] = pickDistinctNpcs(state, 2);
    const distantLocId = Object.keys(state.locations).find((id) => id !== player.locationId)!;

    rival!.locationId = player.locationId;
    rival!.affinityToPlayer = 5;
    distantAvenger!.locationId = distantLocId;

    state.nemesisRegistry = {
      [rival!.id]: {
        charId: rival!.id,
        kind: "worthy_rival",
        tier: 2,
        formedDay: 1,
        lastEncounterDay: 1,
        activeSquadId: null,
        resolved: false,
      },
      [distantAvenger!.id]: {
        charId: distantAvenger!.id,
        kind: "blood_avenger",
        tier: 1,
        formedDay: 1,
        lastEncounterDay: 1,
        activeSquadId: null,
        resolved: false,
      },
    };

    player.health = player.maxHealth;
    const healthBefore = player.health;

    // 1. Same-city challenge immediately launches reckoning duel
    const challengeRes = issueNemesisChallenge(state, rival!.id);
    expect(challengeRes.ok).toBe(true);
    expect(challengeRes.immediateDuel).toBe(true);
    expect(player.health).toBe(healthBefore - CHALLENGE_ENERGY_COST);
    expect(state.pendingDuel).not.toBeNull();

    // Win and choose "spare" -> worthy_rival is won over (resolved = true, +50 affinity, high-weight saved_life edge)
    state.pendingDuel!.outcome = "win";
    const affinityBefore = rival!.affinityToPlayer;
    const fateRes = applyDuelFateChoice(state, "spare");
    expect(fateRes.ok).toBe(true);
    expect(state.nemesisRegistry[rival!.id]!.resolved).toBe(true);
    expect(rival!.affinityToPlayer).toBeGreaterThanOrEqual(affinityBefore + 50);
    const gratitudeSum = getRelationshipScore(state, rival!.id, player.id);
    expect(gratitudeSum).toBeGreaterThanOrEqual(65);

    // 2. Cooldown blocks immediate second challenge within 20 days
    const cdBlocked = issueNemesisChallenge(state, distantAvenger!.id);
    expect(cdBlocked.ok).toBe(false);
    expect(cdBlocked.reasonKey).toBe("sim:nemesis.reason_cooldown");

    // 3. After 20-day cooldown, distant challenge summons nemesis squad toward player's city
    state.totalDays += CHALLENGE_COOLDOWN_DAYS;
    player.health = player.maxHealth;
    const distantRes = issueNemesisChallenge(state, distantAvenger!.id);
    expect(distantRes.ok).toBe(true);
    expect(distantRes.immediateDuel).toBe(false);
    expect(distantRes.summonedSquadId).toBeDefined();
    const summonedSq = state.squads[distantRes.summonedSquadId!]!;
    expect(summonedSq).toBeDefined();
    expect(summonedSq.ownerCharId).toBe(distantAvenger!.id);
    expect(summonedSq.destinationId).toBe(player.locationId);
  });

  it("evaluates confidant crisis aid with 60-day cooldown, jailbreak bonus consumption, strict silver conservation, and scholar XP", () => {
    const state = makeWorld(3506);
    const rng = new DeterministicRNG(state.rngState);
    const player = state.characters[state.playerCharId]!;
    const [confidant] = pickDistinctNpcs(state, 1);

    // 1. No confidants -> no trigger and zero RNG consumption
    state.memoryGraph = [];
    player.masterId = null;
    player.swornSiblings = [];
    player.discipleIds = [];
    player.heirIds = [];
    for (const c of Object.values(state.characters)) {
      if (c.masterId === player.id) c.masterId = null;
      if (c.swornSiblings) c.swornSiblings = c.swornSiblings.filter((id) => id !== player.id);
      if (c.discipleIds) c.discipleIds = c.discipleIds.filter((id) => id !== player.id);
      if (c.heirIds) c.heirIds = c.heirIds.filter((id) => id !== player.id);
    }
    const rngBefore = rng.getState();
    const noneRes = evaluateMonthlyConfidantCrisisAid(state, rng);
    expect(noneRes.triggered).toBe(false);
    expect(rng.getState()).toBe(rngBefore);

    // Establish confidant via saved_life >= 55
    recordMemoryEdge(state, confidant!.id, player.id, "saved_life", 65, "memory.duel_spared");

    // 2. Prison Rescue Aid: +24 stamina & confidantJailbreakBonus = 15, consumed on jailbreak check
    setCharacterImprisoned(state, player.id, true, 30);
    player.health = 40;
    state.totalDays = 100;
    const prisonRes = evaluateMonthlyConfidantCrisisAid(state, rng);
    expect(prisonRes.triggered).toBe(true);
    expect(prisonRes.aidKind).toBe("prison_rescue");
    expect(prisonRes.helperCharId).toBe(confidant!.id);
    expect(player.health).toBe(40 + CONFIDANT_PRISON_ENERGY_RESTORE);
    expect(state.confidantJailbreakBonus).toBe(CONFIDANT_PRISON_JAILBREAK_BONUS);

    // Jailbreak check consumes and zeroes confidantJailbreakBonus
    resolveImprisonment(state, "jailbreak", new DeterministicRNG(12345));
    expect(state.confidantJailbreakBonus).toBe(0);
    setCharacterImprisoned(state, player.id, false);

    // Without confidant bonus (confidantJailbreakBonus = 0), max-stat jailbreak cap remains strictly 0.92
    state.totalDays += 1;
    setCharacterImprisoned(state, player.id, true, 30);
    state.confidantJailbreakBonus = 0;
    player.health = player.maxHealth;
    player.arts.stealth = 5;
    player.stats.martial = 100;
    player.jailbreakBonus = 5;
    let seedBetween92And95 = -1;
    for (let s = 1; s < 5000; s++) {
      const val = new DeterministicRNG(s).next();
      if (val > 0.92 && val < 0.95) {
        seedBetween92And95 = s;
        break;
      }
    }
    expect(seedBetween92And95).toBeGreaterThan(0);
    const cappedRes = resolveImprisonment(
      state,
      "jailbreak",
      new DeterministicRNG(seedBetween92And95)
    );
    expect(cappedRes.ok).toBe(true);
    expect(cappedRes.escaped).toBe(false);
    setCharacterImprisoned(state, player.id, false);

    // Cooldown prevents re-trigger within 60 days
    state.totalDays += CONFIDANT_AID_COOLDOWN_DAYS - 10;
    player.wealth = 10;
    confidant!.wealth = 500;
    expect(evaluateMonthlyConfidantCrisisAid(state, rng).triggered).toBe(false);

    // 3. Silver Relief Aid: strict 100% wealth conservation (-160 helper, +160 player)
    state.totalDays += 15;
    player.wealth = 20;
    confidant!.wealth = 400;
    const totalWealthBefore = player.wealth + confidant!.wealth;
    const reliefRes = evaluateMonthlyConfidantCrisisAid(state, rng);
    expect(reliefRes.triggered).toBe(true);
    expect(reliefRes.aidKind).toBe("silver_relief");
    expect(player.wealth).toBe(20 + CONFIDANT_SILVER_RELIEF_AMOUNT);
    expect(confidant!.wealth).toBe(400 - CONFIDANT_SILVER_RELIEF_AMOUNT);
    expect(player.wealth + confidant!.wealth).toBe(totalWealthBefore);

    // 4. Routine Scholar Guidance after another 60 days -> primary art XP +25
    state.totalDays += CONFIDANT_AID_COOLDOWN_DAYS;
    player.wealth = 500;
    player.artXp = { combat: 0, tactics: 0, commerce: 0, governance: 0, rhetoric: 0, stealth: 0 };
    const beforeXpTotal = Object.values(player.artXp).reduce((s, v) => s + (v ?? 0), 0);
    const beforeArtSum = Object.values(player.arts).reduce((s, v) => s + v, 0);

    const scholarRes = evaluateMonthlyConfidantCrisisAid(state, rng);
    expect(scholarRes.triggered).toBe(true);
    expect(scholarRes.aidKind).toBe("scholar_guidance");

    const afterXpTotal = Object.values(player.artXp ?? {}).reduce((s, v) => s + (v ?? 0), 0);
    const afterArtSum = Object.values(player.arts).reduce((s, v) => s + v, 0);
    expect(afterXpTotal > beforeXpTotal || afterArtSum > beforeArtSum).toBe(true);
    if (afterArtSum === beforeArtSum) {
      expect(afterXpTotal - beforeXpTotal).toBe(CONFIDANT_SCHOLAR_XP_GAIN);
    }
  });
});
