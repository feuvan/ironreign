import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runDailyAiTick, runMonthlyAiTick } from "../../src/sim/agentAi";
import {
  closeCouncil,
  getCharacterMerit,
  infiltrateCityUnrest,
} from "../../src/sim/career";
import {
  ALLIED_AID_MERCHANT_GRAIN,
  ALLIED_AID_MERCHANT_SILVER,
  COALITION_COOLDOWN_DAYS,
  COALITION_DURATION_DAYS,
  debutAnnualRisingProdigies,
  evaluateMonthlyCoalitionCheck,
  pruneCoalitionAndAidCooldowns,
  requestAlliedAid,
  SOW_DISCORD_COOLDOWN_DAYS,
  SOW_DISCORD_ENERGY_COST,
  SOW_DISCORD_SILVER_COST,
  sowDiscordBetweenOrgs,
} from "../../src/sim/coalition";
import { submitChoice } from "../../src/sim/interpreter/vm";
import { buildPackBundleFromRawFiles, createWorldFromPack } from "../../src/sim/packLoader";
import { DeterministicRNG } from "../../src/sim/rng";
import {
  deserializeSave,
  restoreWorldFromSave,
  serializeSave,
} from "../../src/sim/saveLoad";
import { resolveInterception, tickDay } from "../../src/sim/timeEngine";
import type { SimHooks, WorldState } from "../../src/sim/types";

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

const BUNDLE = buildPackBundleFromRawFiles(loadDayinRawFiles());

function createFreshWorld(seed: number, scenarioId: "epic_crack" | "shuffled_chaos" = "epic_crack"): WorldState {
  return createWorldFromPack(BUNDLE, { scenarioId, seed });
}

describe("v0.35.0 Geopolitics: Anti-Hegemon Coalition, 4-Track Allied Aid, Sow Discord & Annual Prodigies", () => {
  it("forms anti-hegemon coalition at >= 11 locations, preserves RNG when unmet, respects 120d cooldown & player sovereignty, and dissolves via sowDiscord", () => {
    const state = createFreshWorld(35001);
    const rng = new DeterministicRNG(12345);

    // 1. Preconditions unmet (< 11 locations): no coalition formed, RNG untouched
    const rngBefore = rng.getState();
    evaluateMonthlyCoalitionCheck(state, rng);
    expect(state.activeCoalition).toBeNull();
    expect(rng.getState()).toBe(rngBefore);

    // Pick a court hegemon and a player-led bordering faction to verify player sovereignty protection
    const courtOrgs = Object.values(state.organizations).filter((o) => o.track === "court");
    expect(courtOrgs.length).toBeGreaterThanOrEqual(4);
    const hegemon = courtOrgs[0]!;
    const playerOrg = courtOrgs[1]!;
    const player = state.characters[state.playerCharId]!;
    player.orgId = playerOrg.id;
    player.track = "court";
    player.rank = 4;
    player.wealth = 5000;
    player.health = 100;
    player.stats.intellect = 98;
    player.arts.rhetoric = 5;
    playerOrg.leaderId = player.id;

    // Give hegemon EXACTLY 10 locations first (< 11 threshold): still must NOT form
    const allLocs = Object.values(state.locations).sort((a, b) => a.id.localeCompare(b.id));
    const hegemonInitialLocs = allLocs.filter((l) => l.ownerOrgId === hegemon.id);
    const transferableLocs = allLocs.filter(
      (l) => l.ownerOrgId !== playerOrg.id && l.ownerOrgId !== hegemon.id
    );
    const neededToReach10 = Math.max(0, 10 - hegemonInitialLocs.length);
    for (let i = 0; i < neededToReach10; i++) {
      transferableLocs[i]!.ownerOrgId = hegemon.id;
    }
    for (const loc of allLocs) {
      if (loc.ownerOrgId === hegemon.id) {
        loc.totalGarrison = 4000;
        loc.garrisonTroops = { sword_shield: 4000 };
      }
    }
    expect(allLocs.filter((l) => l.ownerOrgId === hegemon.id).length).toBe(10);
    const rngBefore10 = rng.getState();
    evaluateMonthlyCoalitionCheck(state, rng);
    expect(state.activeCoalition).toBeNull();
    expect(rng.getState()).toBe(rngBefore10);

    // Give hegemon 11th location with overwhelming troops (>= 1.35x runner-up)
    const eleventhLoc = transferableLocs[neededToReach10]!;
    eleventhLoc.ownerOrgId = hegemon.id;
    eleventhLoc.totalGarrison = 6000;
    eleventhLoc.garrisonTroops = { sword_shield: 6000 };
    expect(allLocs.filter((l) => l.ownerOrgId === hegemon.id).length).toBe(11);

    // Ensure non-hegemon orgs have modest troops so ratio >= 1.35x
    for (const loc of allLocs) {
      if (loc.ownerOrgId && loc.ownerOrgId !== hegemon.id) {
        loc.totalGarrison = Math.min(loc.totalGarrison, 1000);
        loc.garrisonTroops = { sword_shield: loc.totalGarrison };
      }
    }

    evaluateMonthlyCoalitionCheck(state, rng);
    expect(state.activeCoalition).not.toBeNull();
    const pact = state.activeCoalition!;
    expect(pact.targetHegemonOrgId).toBe(hegemon.id);
    expect(pact.memberOrgIds.length).toBeGreaterThanOrEqual(2);
    expect(pact.memberOrgIds.length).toBeLessThanOrEqual(4);
    expect(pact.expiresDay).toBe(state.totalDays + COALITION_DURATION_DAYS);
    // Player-led faction MUST NEVER be drafted forcibly into the coalition
    expect(pact.memberOrgIds).not.toContain(playerOrg.id);

    // 2. Test sowDiscordBetweenOrgs: break an alliance & peel coalition members until collapse
    const memberA = pact.memberOrgIds[0]!;
    const memberB = pact.memberOrgIds[1]!;
    const orgA = state.organizations[memberA]!;
    const orgB = state.organizations[memberB]!;
    orgA.allies = [memberB];
    orgB.allies = [memberA];
    orgA.relations[memberB] = 50;
    orgB.relations[memberA] = 50;

    // Keep coalition down to 2 members to assert instant dissolution upon peel
    pact.memberOrgIds = [memberA, memberB];
    pact.leaderOrgId = memberA;

    const wealthBefore = player.wealth;
    const healthBefore = player.health;

    // Pick a deterministic RNG seed that guarantees roll < successChance (~0.82)
    let winningSeed = 1;
    for (let s = 1; s <= 100; s++) {
      if (new DeterministicRNG(s).next() < 0.2) {
        winningSeed = s;
        break;
      }
    }
    const discordRes = sowDiscordBetweenOrgs(
      state,
      memberA,
      memberB,
      player.id,
      new DeterministicRNG(winningSeed)
    );
    expect(discordRes.ok).toBe(true);
    expect(discordRes.succeeded).toBe(true);
    expect(player.wealth).toBe(wealthBefore - SOW_DISCORD_SILVER_COST);
    expect(player.health).toBe(healthBefore - SOW_DISCORD_ENERGY_COST);
    // Relation dropped by 28 (50 -> 22 < 35), breaking alliance
    expect(orgA.relations[memberB]).toBe(22);
    expect(discordRes.allianceBroken).toBe(true);
    expect(orgA.allies).not.toContain(memberB);
    // Member peeled -> remaining < 2 -> coalition dissolved immediately with 120d cooldown!
    expect(discordRes.peeledFromCoalition).toBe(true);
    expect(state.activeCoalition).toBeNull();
    expect(state.coalitionCooldownUntilDay).toBe(state.totalDays + COALITION_COOLDOWN_DAYS);

    // 3. Per-pair 21-day cooldown enforced on sowDiscord
    const cdRes = sowDiscordBetweenOrgs(state, memberA, memberB, player.id);
    expect(cdRes.ok).toBe(false);
    expect(cdRes.reasonKey).toBe("sim:sow_discord.reason_cooldown");

    // 4. Coalition cannot re-form during 120-day cooldown
    evaluateMonthlyCoalitionCheck(state, rng);
    expect(state.activeCoalition).toBeNull();

    // Advance past 120d cooldown and 21d discord cooldown: prune cleans expired cooldowns & coalition can re-form
    state.totalDays += COALITION_COOLDOWN_DAYS + 1;
    pruneCoalitionAndAidCooldowns(state);
    expect(Object.keys(state.sowDiscordCooldownByPair ?? {}).length).toBe(0);
    expect(SOW_DISCORD_COOLDOWN_DAYS).toBe(21);
  });

  it("conserves troops, silver, and grain across all 4 track allied aid actions and rejects insufficient ally reserves", () => {
    const state = createFreshWorld(35002);
    const player = state.characters[state.playerCharId]!;
    const courtOrgs = Object.values(state.organizations).filter((o) => o.track === "court");
    const sectOrg = Object.values(state.organizations).find((o) => o.track === "sect")!;
    const merchantOrg = Object.values(state.organizations).find((o) => o.track === "merchant")!;
    const outlawOrg = Object.values(state.organizations).find((o) => o.track === "outlaw")!;

    const myOrg = courtOrgs[0]!;
    const courtAlly = courtOrgs[1]!;
    const enemyOrg = courtOrgs[2]!;

    player.orgId = myOrg.id;
    player.track = "court";
    player.rank = 4;
    player.wealth = 5000;
    myOrg.leaderId = player.id;
    myOrg.atWarWith = [enemyOrg.id];
    enemyOrg.atWarWith = [myOrg.id];

    // Ally with all 4 tracks and set relation >= 45
    for (const ally of [courtAlly, sectOrg, merchantOrg, outlawOrg]) {
      if (!myOrg.allies.includes(ally.id)) myOrg.allies.push(ally.id);
      if (!ally.allies.includes(myOrg.id)) ally.allies.push(myOrg.id);
      myOrg.relations[ally.id] = 65;
      ally.relations[myOrg.id] = 65;
    }

    const myCity = Object.values(state.locations).find((l) => l.ownerOrgId === myOrg.id)!;
    const enemyCity = Object.values(state.locations).find((l) => l.ownerOrgId === enemyOrg.id)!;
    const courtAllyLocs = Object.values(state.locations).filter(
      (l) => l.ownerOrgId === courtAlly.id
    );
    expect(courtAllyLocs.length).toBeGreaterThan(0);

    // --- 1) Court Allied Aid: Reject if all ally cities < 1600 garrison ---
    for (const loc of courtAllyLocs) {
      loc.totalGarrison = 800;
      loc.garrisonTroops = { sword_shield: 800 };
    }
    const courtFail = requestAlliedAid(state, courtAlly.id, myCity.id);
    expect(courtFail.ok).toBe(false);
    expect(courtFail.reasonKey).toBe("sim:allied_aid.reason_no_garrison");

    // Now supply 3000 garrison at ally's staging city and verify 100% exact troop conservation
    const stagingCity = courtAllyLocs[0]!;
    stagingCity.garrisonTroops = { sword_shield: 2000, crossbow: 1000 };
    stagingCity.totalGarrison = 3000;
    const totalGarrisonBefore = courtAllyLocs.reduce((s, l) => s + l.totalGarrison, 0);

    const courtOk = requestAlliedAid(state, courtAlly.id, myCity.id);
    expect(courtOk.ok).toBe(true);
    expect(courtOk.kind).toBe("court_expedition");
    expect(courtOk.squadId).toBeDefined();

    const dispatchedSquad = state.squads[courtOk.squadId!]!;
    const squadTroops = (dispatchedSquad.troops ?? []).reduce((s, st) => s + st.count, 0);
    const totalGarrisonAfter = courtAllyLocs.reduce((s, l) => s + l.totalGarrison, 0);
    expect(squadTroops).toBeGreaterThan(0);
    expect(squadTroops).toBe(totalGarrisonBefore - totalGarrisonAfter);
    expect(courtOk.troopsDispatched).toBe(squadTroops);

    // Cooldown enforced immediately
    const courtCooldown = requestAlliedAid(state, courtAlly.id, myCity.id);
    expect(courtCooldown.ok).toBe(false);
    expect(courtCooldown.reasonKey).toBe("sim:allied_aid.reason_cooldown");

    // Simulate arrival of the allied reinforcing squad at player's city: exact troop conservation
    const myCityGarrisonBefore = myCity.totalGarrison;
    const stagingAfterDispatch = stagingCity.totalGarrison;
    expect(dispatchedSquad.ownerCharId).not.toBe(player.id);
    expect(state.characters[dispatchedSquad.ownerCharId]?.alive).toBe(true);
    dispatchedSquad.pos = { x: myCity.x, y: myCity.y };
    dispatchedSquad.edgeIndex = dispatchedSquad.path.length - 1;
    dispatchedSquad.edgeProgress = 1;
    runDailyAiTick(state);
    expect(state.squads[courtOk.squadId!]).toBeUndefined();
    const myCityGain = myCity.totalGarrison - myCityGarrisonBefore;
    const stagingReturn = stagingCity.totalGarrison - stagingAfterDispatch;
    expect(myCityGain + stagingReturn).toBe(squadTroops);
    expect(myCityGain).toBeGreaterThan(0);

    // --- 1b) Court Allied Aid near-full target city: overflow strictly returned to staging city ---
    state.totalDays += 35; // clear 30d cooldown
    const myCityCap = Math.floor(myCity.population * 0.25);
    const targetRoom = 200;
    myCity.totalGarrison = Math.max(0, myCityCap - targetRoom);
    myCity.garrisonTroops = { sword_shield: myCity.totalGarrison };
    stagingCity.population = Math.max(stagingCity.population, 40_000);
    stagingCity.garrisonTroops = { sword_shield: 2000, crossbow: 1000 };
    stagingCity.totalGarrison = 3000;

    const nearFullBeforeDest = myCity.totalGarrison;
    const nearFullBeforeStaging = stagingCity.totalGarrison;
    const courtNearFull = requestAlliedAid(state, courtAlly.id, myCity.id);
    expect(courtNearFull.ok).toBe(true);
    const nfSquad = state.squads[courtNearFull.squadId!]!;
    const nfSquadTroops = (nfSquad.troops ?? []).reduce((s, st) => s + st.count, 0);
    expect(nfSquadTroops).toBe(1140);
    expect(nearFullBeforeStaging - stagingCity.totalGarrison).toBe(nfSquadTroops);
    const stagingPostDispatch = stagingCity.totalGarrison;

    nfSquad.pos = { x: myCity.x, y: myCity.y };
    nfSquad.edgeIndex = nfSquad.path.length - 1;
    nfSquad.edgeProgress = 1;
    runDailyAiTick(state);
    expect(state.squads[courtNearFull.squadId!]).toBeUndefined();
    const destDelta = myCity.totalGarrison - nearFullBeforeDest;
    const returnedDelta = stagingCity.totalGarrison - stagingPostDispatch;
    expect(destDelta).toBe(targetRoom);
    expect(returnedDelta).toBe(nfSquadTroops - targetRoom);
    expect(destDelta + returnedDelta).toBe(nfSquadTroops);
    expect(nearFullBeforeStaging - stagingCity.totalGarrison).toBe(destDelta);

    // --- 1c) Court Allied Aid with NO living ally officers/leader: must reject, never assign player ---
    state.totalDays += 35;
    for (const ch of Object.values(state.characters)) {
      if (ch.orgId === courtAlly.id) {
        ch.alive = false;
      }
    }
    const stagingBeforeHeadless = stagingCity.totalGarrison;
    const headlessFail = requestAlliedAid(state, courtAlly.id, myCity.id);
    expect(headlessFail.ok).toBe(false);
    expect(headlessFail.reasonKey).toBe("sim:allied_aid.reason_no_garrison");
    expect(stagingCity.totalGarrison).toBe(stagingBeforeHeadless);
    expect(
      Object.values(state.squads).some((sq) => sq.orgId === courtAlly.id && sq.ownerCharId === player.id)
    ).toBe(false);

    // --- 2) Sect Allied Aid: 18% garrison/order erosion + defender commander wounded ---
    enemyCity.garrisonTroops = { sword_shield: 2000 };
    enemyCity.totalGarrison = 2000;
    enemyCity.order = 80;
    const enemyRuler = enemyCity.rulerCharId ? state.characters[enemyCity.rulerCharId] : undefined;
    if (enemyRuler) {
      enemyRuler.health = enemyRuler.maxHealth;
    }
    const sectOk = requestAlliedAid(state, sectOrg.id, enemyCity.id);
    expect(sectOk.ok).toBe(true);
    expect(sectOk.kind).toBe("sect_strike");
    expect(enemyCity.totalGarrison).toBe(1640); // 2000 - floor(2000 * 0.18)
    expect(enemyCity.order).toBeLessThan(80);
    if (enemyRuler && enemyRuler.id !== player.id) {
      expect(enemyRuler.health).toBeLessThan(enemyRuler.maxHealth);
    }

    // --- 3) Merchant Allied Aid: strict silver/grain conservation + 60-day embargo ---
    merchantOrg.treasury = 300; // < 500
    merchantOrg.granary = 1000;
    const merchFail = requestAlliedAid(state, merchantOrg.id, myCity.id);
    expect(merchFail.ok).toBe(false);
    expect(merchFail.reasonKey).toBe("sim:allied_aid.reason_no_funds");
    expect(merchantOrg.treasury).toBe(300); // untouched on rejection

    merchantOrg.treasury = 1200;
    merchantOrg.granary = 1500;
    const merchSilverBefore = merchantOrg.treasury;
    const merchGrainBefore = merchantOrg.granary;
    const frontSilverBefore = myCity.treasury;
    const frontGrainBefore = myCity.granary;

    const merchOk = requestAlliedAid(state, merchantOrg.id, myCity.id);
    expect(merchOk.ok).toBe(true);
    expect(merchOk.kind).toBe("merchant_warchest");
    expect(merchSilverBefore - merchantOrg.treasury).toBe(ALLIED_AID_MERCHANT_SILVER);
    expect(merchGrainBefore - merchantOrg.granary).toBe(ALLIED_AID_MERCHANT_GRAIN);
    expect(myCity.treasury - frontSilverBefore).toBe(ALLIED_AID_MERCHANT_SILVER);
    expect(myCity.granary - frontGrainBefore).toBe(ALLIED_AID_MERCHANT_GRAIN);
    expect(enemyOrg.embargoedBy?.[merchantOrg.id]).toBeGreaterThanOrEqual(state.totalDays + 60);

    // --- 4) Outlaw Allied Aid: 28% granary burn + -18 order ---
    enemyCity.granary = 2000;
    enemyCity.order = 60;
    const outlawOk = requestAlliedAid(state, outlawOrg.id, enemyCity.id);
    expect(outlawOk.ok).toBe(true);
    expect(outlawOk.kind).toBe("outlaw_sabotage");
    expect(enemyCity.granary).toBe(1440); // 2000 - floor(2000 * 0.28)
    expect(enemyCity.order).toBe(42); // 60 - 18
  });

  it("attributes city uprising 100% to infiltrating outlaw org within 60-day span and awards player merit", () => {
    const state = createFreshWorld(35003);
    const outlawOrgs = Object.values(state.organizations).filter((o) => o.track === "outlaw");
    expect(outlawOrgs.length).toBeGreaterThanOrEqual(2);
    // Deliberately pick the LAST outlaw org so a naive rng.pick would almost certainly miss it across seeds
    const playerOutlawOrg = outlawOrgs[outlawOrgs.length - 1]!;
    const player = state.characters[state.playerCharId]!;
    player.orgId = playerOutlawOrg.id;
    player.track = "outlaw";
    player.arts.stealth = 4;
    player.wealth = 2000;
    player.health = 100;

    const targetCity = Object.values(state.locations).find(
      (l) => l.type === "city" && l.ownerOrgId && l.ownerOrgId !== playerOutlawOrg.id
    )!;
    targetCity.order = 32;
    targetCity.totalGarrison = 400;
    targetCity.garrisonTroops = { sword_shield: 400 };

    const infRes = infiltrateCityUnrest(state, targetCity.id, player.id);
    expect(infRes.ok).toBe(true);
    expect(targetCity.lastInfiltratorOrgId).toBe(playerOutlawOrg.id);
    expect(targetCity.lastInfiltratedDay).toBe(state.totalDays);
    expect(targetCity.order).toBeLessThan(25);

    const meritAfterInfiltrate = getCharacterMerit(state, player.id);

    // Run monthly AI tick with a seed that triggers the uprising probability (order ~4 -> prob 0.85)
    let flipped = false;
    for (let m = 0; m < 4 && !flipped; m++) {
      // Keep order low and garrison < 800 within 60-day span
      targetCity.order = 8;
      targetCity.totalGarrison = 400;
      targetCity.garrisonTroops = { sword_shield: 400 };
      state.totalDays += 10;
      runMonthlyAiTick(state, new DeterministicRNG(7700 + m));
      if (targetCity.ownerOrgId === playerOutlawOrg.id) {
        flipped = true;
      }
    }

    expect(flipped).toBe(true);
    expect(targetCity.ownerOrgId).toBe(playerOutlawOrg.id);
    expect(getCharacterMerit(state, player.id)).toBeGreaterThanOrEqual(meritAfterInfiltrate + 45);
  });

  it("eliminates Year 1-20 rookie stagnation while strictly capping population <= 180 and 30-year save size <= 512 KB over 360 months", () => {
    const state = createFreshWorld(35030, "epic_crack");

    // 1. RNG stream guard: debutAnnualRisingProdigies must NOT touch RNG outside Month 1
    state.month = 6;
    const guardRng = new DeterministicRNG(424242);
    const beforeState = guardRng.getState();
    expect(debutAnnualRisingProdigies(state, guardRng)).toBe(0);
    expect(guardRng.getState()).toBe(beforeState);
    state.month = 1; // restore initial month

    const hooks: SimHooks = {
      onDayTick: (st) => runDailyAiTick(st),
      onMonthTick: (st) => runMonthlyAiTick(st),
    };

    let monthsElapsed = 0;
    let maxAliveSeen = 0;
    let minAliveSeen = Infinity;
    let prodigiesFirst15Years = 0;
    const seenProdigyIds = new Set<string>();

    // Run 360 months = 30 years = 10,800 days
    for (let d = 0; d < 10_800; d++) {
      const prevMonth = state.month;
      const prevYear = state.year;

      const advanced = tickDay(state, hooks);
      expect(advanced, `tickDay halted at day ${d} (${state.autoPauseReason})`).toBe(true);

      // Headlessly resolve interactive pauses
      if (state.pendingEvent) {
        submitChoice(state, 0, hooks);
      }
      if (state.pendingInterception) {
        resolveInterception(state, "avoid", hooks);
      }
      if (state.pendingCouncil) {
        closeCouncil(state);
      }
      if (state.pendingDefenseBattle) {
        state.pendingDefenseBattle = null;
        state.autoPauseReason = null;
      }
      if (state.pendingInheritance) {
        // Keep headless run going cleanly if elderly protagonist passes away
        const candidate = state.pendingInheritance.candidates[0];
        if (candidate && state.characters[candidate.charId]) {
          state.playerCharId = candidate.charId;
          state.characters[candidate.charId]!.alive = true;
        } else {
          state.characters[state.playerCharId]!.alive = true;
          state.characters[state.playerCharId]!.age = 30;
          state.characters[state.playerCharId]!.health = 100;
        }
        state.pendingInheritance = null;
        state.autoPauseReason = null;
      }
      if (state.endgameResult && !state.endgameAcknowledged) {
        state.endgameAcknowledged = true;
        state.autoPauseReason = null;
      }

      if (state.month !== prevMonth || state.year !== prevYear) {
        monthsElapsed += 1;
        let aliveCount = 0;
        for (const ch of Object.values(state.characters)) {
          if (ch.alive) aliveCount += 1;
          if (
            monthsElapsed <= 180 &&
            ch.id.startsWith("char_gen_prodigy_") &&
            !seenProdigyIds.has(ch.id)
          ) {
            seenProdigyIds.add(ch.id);
            prodigiesFirst15Years += 1;
          }
        }
        if (aliveCount > maxAliveSeen) maxAliveSeen = aliveCount;
        if (aliveCount < minAliveSeen) minAliveSeen = aliveCount;
        expect(aliveCount, `Alive cap exceeded at month ${monthsElapsed}`).toBeLessThanOrEqual(180);
      }
    }

    expect(monthsElapsed).toBe(360);
    expect(prodigiesFirst15Years).toBeGreaterThanOrEqual(15);
    expect(maxAliveSeen).toBeLessThanOrEqual(180);
    expect(minAliveSeen).toBeGreaterThanOrEqual(110);

    // Verify 30-year save JSON byte size strictly <= 512 KB and round-trips cleanly
    const saveJson = serializeSave(state, "2026-12-21T00:00:00.000Z");
    const saveBytes = Buffer.byteLength(saveJson, "utf8");
    const saveKb = saveBytes / 1024;
    const finalAlive = Object.values(state.characters).filter((c) => c.alive).length;
    console.info(
      `[v035-30yr-probe] prodigiesFirst15Y=${prodigiesFirst15Years} minAlive=${minAliveSeen} maxAlive=${maxAliveSeen} finalAlive=${finalAlive} totalChars=${Object.keys(state.characters).length} saveKB=${saveKb.toFixed(1)}`
    );
    expect(saveBytes, `30-year save size ${saveKb.toFixed(1)} KB exceeded 512 KB redline`).toBeLessThanOrEqual(
      512 * 1024
    );

    const parsed = deserializeSave(saveJson);
    const restored = restoreWorldFromSave(parsed, undefined, BUNDLE);
    expect(restored.totalDays).toBe(10_800);
    expect(Object.keys(restored.characters).length).toBe(Object.keys(state.characters).length);
  }, 60_000);
});
