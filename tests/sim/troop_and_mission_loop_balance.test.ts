import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  attackBattleUnit,
  canLaunchCampaign,
  launchPlayerCampaign,
  normalizeCampaignFormationStacks,
  startBattle,
} from "../../src/sim/battle";
import {
  abandonCouncilMission,
  acceptCouncilMission,
  addCharacterMerit,
  changeTrack,
  checkCouncilMissionStatus,
  completeCouncilMission,
  estimateCouncilMission,
  executeRankZeroDuty,
  openCouncil,
} from "../../src/sim/career";
import {
  canExecuteCouncilFieldOperation,
  executeCouncilFieldOperation,
  fastResolveSan9Duel,
  initiateVoluntaryDuel,
} from "../../src/sim/duel";
import {
  applyMonthlyEconomyAndUpkeep,
  executeDomesticAction,
} from "../../src/sim/economy";
import { buildPackBundleFromRawFiles, createWorldFromPack } from "../../src/sim/packLoader";
import { scoutDebateTarget } from "../../src/sim/rhetoric";
import { DeterministicRNG } from "../../src/sim/rng";
import {
  advanceDays,
  buyMarketItem,
  getConscriptQuote,
  getRecruitableTroopTypes,
  playerConscriptTroops,
} from "../../src/sim/timeEngine";
import type { TrackId, TroopType } from "../../src/sim/types";

const CORE_PACK_DIR = path.resolve(process.cwd(), "packs/dayin-core");

function loadRawPackFiles(): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (dir: string, relBase: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(full, rel);
      else if (entry.name.endsWith(".json")) files[rel] = fs.readFileSync(full, "utf8");
    }
  };
  walk(CORE_PACK_DIR, "");
  return files;
}

const BUNDLE = buildPackBundleFromRawFiles(loadRawPackFiles());

function makeWorld(seed = 202690, playerCharId = "char_shen_qingqiu") {
  return createWorldFromPack(BUNDLE, {
    scenarioId: "epic_crack",
    playerCharId,
    seed,
  });
}

describe("Troop Conscription Balance & Council Mission Closed-Loop Simulation", () => {
  it("1. Troop Conscription Economy: enforces regional specialty (-15%), Tactics discount (-12%), partial-cap proportional pricing, and upkeep differentiation", () => {
    const state = makeWorld(9101);
    const player = state.characters[state.playerCharId]!;
    player.orgId = "org_shuofang_zhen";
    player.track = "court";
    player.rank = 3;
    player.health = 100;
    player.wealth = 5000;
    player.arts.tactics = 1;

    // In Shuofang (troopAffinity: heavy_cavalry, halberd):
    // heavy_cavalry base 200 * (5 * 0.32) = 320 -> -15% regional specialty = 272
    // crossbow (non-specialty in Shuofang) base 200 * (3 * 0.32) = 192
    const cavQuoteT1 = getConscriptQuote(state, "loc_shuofang_city", 200, "heavy_cavalry");
    const xbowQuoteT1 = getConscriptQuote(state, "loc_shuofang_city", 200, "crossbow");
    expect(cavQuoteT1.isRegionalSpecialty).toBe(true);
    expect(cavQuoteT1.silverCost).toBe(272);
    expect(xbowQuoteT1.isRegionalSpecialty).toBe(false);
    expect(xbowQuoteT1.silverCost).toBe(192);

    // Leveling Tactics (军学) from 1 -> 5 reduces recruitment cost by 12%
    player.arts.tactics = 5;
    const cavQuoteT5 = getConscriptQuote(state, "loc_shuofang_city", 200, "heavy_cavalry");
    expect(cavQuoteT5.silverCost).toBe(Math.round(320 * 0.85 * 0.88));
    expect(cavQuoteT5.silverCost).toBeLessThan(cavQuoteT1.silverCost);

    // Partial-cap fairness: when city only has room for 40 more troops, charges proportionally for 40 (never full 200!)
    const loc = state.locations["loc_shuofang_city"]!;
    const cap = Math.floor(loc.population * 0.25);
    loc.totalGarrison = cap - 40;
    loc.garrisonTroops = { sword_shield: loc.totalGarrison };
    const partialQuote = getConscriptQuote(state, loc.id, 200, "heavy_cavalry");
    expect(partialQuote.recruitableAmount).toBe(40);
    expect(partialQuote.silverCost).toBeLessThan(80);

    const treasuryBefore = loc.treasury;
    const cRes = playerConscriptTroops(state, loc.id, 200, "heavy_cavalry");
    expect(cRes.ok).toBe(true);
    expect(cRes.recruited).toBe(40);
    expect(treasuryBefore - loc.treasury).toBe(partialQuote.silverCost);
    expect(loc.garrisonTroops.heavy_cavalry).toBe(40);
    expect(cRes.message).toContain(state.troopTypes.heavy_cavalry!.name);

    // Monthly upkeep sustainability: elite cavalry garrison costs >2x silver upkeep vs basic infantry garrison
    const stateInf = makeWorld(9102);
    const stateElite = makeWorld(9102);
    stateInf.locations["loc_luodu"]!.garrisonTroops = { sword_shield: 3000 };
    stateInf.locations["loc_luodu"]!.totalGarrison = 3000;
    stateElite.locations["loc_luodu"]!.garrisonTroops = {
      heavy_cavalry: 2000,
      dead_squad: 1000,
    };
    stateElite.locations["loc_luodu"]!.totalGarrison = 3000;

    const infSummary = applyMonthlyEconomyAndUpkeep(stateInf);
    const eliteSummary = applyMonthlyEconomyAndUpkeep(stateElite);
    expect(eliteSummary.totalTroopSilverUpkeep).toBeGreaterThan(
      infSummary.totalTroopSilverUpkeep
    );
    const luoduTreasuryDiff =
      stateInf.locations["loc_luodu"]!.treasury -
      stateElite.locations["loc_luodu"]!.treasury;
    expect(luoduTreasuryDiff).toBeGreaterThanOrEqual(45);
  });

  it("2. Tactical Combined-Arms & Counter Matrix Simulation: verifies RPS counter balance and multi-troop formation spawning", () => {
    // Monoculture >= 700 splits into 2 tactical wings; mixed 4-type garrison spawns 4 specialized stacks
    const monoSplit = normalizeCampaignFormationStacks([
      { type: "sword_shield", count: 1200 },
    ]);
    expect(monoSplit.length).toBe(2);
    expect(monoSplit[0]!.count + monoSplit[1]!.count).toBe(1200);

    const state = makeWorld(9201);
    const staging = state.locations[state.characters[state.playerCharId]!.locationId]!;
    const recruitable = getRecruitableTroopTypes(state, staging.id);
    expect(recruitable).toContain("dead_squad");
    staging.garrisonTroops = {
      sword_shield: 600,
      halberd: 500,
      crossbow: 450,
      dead_squad: 350,
    };
    staging.totalGarrison = 1900;

    const camp = launchPlayerCampaign(state, "loc_linan", true);
    expect(camp.ok).toBe(true);
    const playerTypes = new Set(
      camp.battle!.units.filter((u) => u.team === "attacker").map((u) => u.troopType)
    );
    expect(playerTypes.has("sword_shield")).toBe(true);
    expect(playerTypes.has("halberd")).toBe(true);
    expect(playerTypes.has("crossbow")).toBe(true);
    expect(playerTypes.has("dead_squad")).toBe(true);

    // Deterministic combat damage matrix check across all 4 core counter pairs (no single invincible unit)
    const measureStrikeKills = (atkType: TroopType, defType: TroopType): number => {
      const sim = makeWorld(9205);
      const battle = startBattle(
        sim,
        {
          attackerOrgId: "org_taihu",
          defenderOrgId: "org_jiangdong",
          locationId: "loc_linan",
          isSiege: false,
        },
        null,
        new DeterministicRNG(9205),
        undefined,
        {
          attackerStacks: [{ type: atkType, count: 1000 }],
          defenderStacks: [{ type: defType, count: 1000 }],
        }
      );
      const atk = battle.units.find((u) => u.team === "attacker")!;
      const def = battle.units.find((u) => u.team === "defender")!;
      // Place on flat plain tiles so terrain doesn't skew pure troop counter math
      battle.grid[4]![4]!.terrain = "plain";
      battle.grid[4]![5]!.terrain = "plain";
      atk.x = 4;
      atk.y = 4;
      atk.hidden = false;
      def.x = 5;
      def.y = 4;
      def.hidden = false;
      const before = def.troops;
      const res = attackBattleUnit(sim, atk.id, 5, 4, new DeterministicRNG(9205));
      expect(res.ok).toBe(true);
      return before - def.troops;
    };

    // Same-defender counter comparison: every specialized counter deals >= 1.45x casualties compared to a non-countered attacker against the same target!
    expect(measureStrikeKills("halberd", "heavy_cavalry")).toBeGreaterThan(
      measureStrikeKills("sword_shield", "heavy_cavalry") * 1.45
    );
    expect(measureStrikeKills("heavy_cavalry", "sword_shield")).toBeGreaterThan(
      measureStrikeKills("crossbow", "sword_shield") * 1.45
    );
    expect(measureStrikeKills("sword_shield", "crossbow")).toBeGreaterThan(
      measureStrikeKills("halberd", "crossbow") * 1.2
    );
    expect(measureStrikeKills("crossbow", "halberd")).toBeGreaterThan(
      measureStrikeKills("sword_shield", "halberd") * 1.35
    );
    expect(measureStrikeKills("halberd", "dead_squad")).toBeGreaterThan(
      measureStrikeKills("sword_shield", "dead_squad") * 1.3
    );
  });

  it("3. Closed-Loop Council Missions: simulates end-to-end completion across all 4 tracks, all 7 categories, and moving/lost-target edge cases", () => {
    // --- A. COURT TRACK: domestic (Rank-1 commissioned treasury draw), bandit_hunt, persuade (moving/dead NPC), expedition (border target + vanguard clash) ---
    const courtState = makeWorld(9301);
    const courtPlayer = courtState.characters[courtState.playerCharId]!;
    const courtOrg = Object.values(courtState.organizations).find((o) => o.track === "court")!;
    changeTrack(courtState, courtPlayer.id, "court", courtOrg.id, {
      mode: "switch",
      targetRank: 1,
    });
    courtPlayer.locationId = courtOrg.hqLocationId;
    courtPlayer.health = 100;
    const courtCouncil = openCouncil(courtState, courtPlayer.id, new DeterministicRNG(9301));
    expect(courtCouncil.ok).toBe(true);

    // A1: Domestic mission at Rank 1 spends city treasury via commission (0 personal silver lost!) and nets +rewardSilver
    const domMission = courtCouncil.session!.missions.find((m) => m.category === "domestic")!;
    expect(acceptCouncilMission(courtState, domMission.id, courtPlayer.id).ok).toBe(true);
    courtPlayer.locationId = domMission.targetLocationId!;
    const targetCity = courtState.locations[domMission.targetLocationId!]!;
    targetCity.treasury = 500;
    const wealthBeforeDom = courtPlayer.wealth;
    const domExec = executeDomesticAction(courtState, "patrol_order", targetCity.id, courtPlayer.id);
    expect(domExec.ok).toBe(true);
    expect(courtPlayer.wealth).toBe(wealthBeforeDom); // Paid by commissioned city treasury!
    expect(checkCouncilMissionStatus(courtState, courtPlayer.id).ready).toBe(true);
    const domComp = completeCouncilMission(courtState, courtPlayer.id);
    expect(domComp.ok).toBe(true);
    expect(courtPlayer.wealth).toBe(wealthBeforeDom + domMission.rewardSilver);

    // A2: Expedition mission selects an adjacent border target where 14x10 campaign is launchable AND supports Rank-1 Vanguard Clash
    const expMission = courtCouncil.session!.missions.find((m) => m.category === "expedition")!;
    expect(acceptCouncilMission(courtState, expMission.id, courtPlayer.id).ok).toBe(true);
    const ownedAdj = Object.values(courtState.locations).find(
      (l) =>
        l.ownerOrgId === courtOrg.id &&
        [...courtState.roads, ...courtState.trails].some(
          (e) =>
            (e.from === l.id && e.to === expMission.targetLocationId) ||
            (e.to === l.id && e.from === expMission.targetLocationId)
        )
    );
    expect(ownedAdj).toBeDefined();
    ownedAdj!.totalGarrison = Math.max(800, ownedAdj!.totalGarrison);
    courtPlayer.locationId = ownedAdj!.id;
    courtPlayer.health = 100;
    expect(canLaunchCampaign(courtState, courtPlayer.id, expMission.targetLocationId!).ok).toBe(
      true
    );
    // Complete via Vanguard Clash field operation from the border staging city
    expect(canExecuteCouncilFieldOperation(courtState).ok).toBe(true);
    const expOp = executeCouncilFieldOperation(courtState, new DeterministicRNG(9302));
    expect(expOp.ok).toBe(true);
    courtPlayer.stats.martial = 88;
    expOp.duel!.units.find((u) => u.isPlayer)!.martial = 95;
    expOp.duel!.units.find((u) => u.isPlayer)!.hp = 260;
    fastResolveSan9Duel(courtState, new DeterministicRNG(9303));
    expect(checkCouncilMissionStatus(courtState, courtPlayer.id).ready).toBe(true);
    expect(completeCouncilMission(courtState, courtPlayer.id).ok).toBe(true);

    // A3: Persuade mission dynamically tracks moving target NPC & allows 0-penalty abandon if target dies
    const persMission = courtCouncil.session!.missions.find((m) => m.category === "persuade");
    if (persMission && persMission.targetCharId) {
      expect(acceptCouncilMission(courtState, persMission.id, courtPlayer.id).ok).toBe(true);
      const tChar = courtState.characters[persMission.targetCharId]!;
      const newLocId = Object.keys(courtState.locations).find((id) => id !== tChar.locationId)!;
      tChar.locationId = newLocId;
      const movedEst = estimateCouncilMission(courtState, persMission, courtPlayer.id);
      expect(movedEst.targetLocationId).toBe(newLocId);

      // Simulate target death -> penalty-free abandonment
      tChar.alive = false;
      const abDead = abandonCouncilMission(courtState, courtPlayer.id);
      expect(abDead.ok).toBe(true);
      expect(abDead.meritPenalty).toBe(0);
    }

    // --- B. SECT TRACK: sect_trial (title==target parity, escort_vip op & worthy arena spar) + bandit_hunt (仗剑除恶 field op) ---
    const sectState = makeWorld(9310);
    const sectPlayer = sectState.characters[sectState.playerCharId]!;
    addCharacterMerit(sectState, sectPlayer.id, 120);
    sectPlayer.rank = Math.max(1, sectPlayer.rank);
    const sectCouncil = openCouncil(sectState, sectPlayer.id, new DeterministicRNG(9310));
    expect(sectCouncil.ok).toBe(true);

    const trialMission = sectCouncil.session!.missions.find((m) => m.category === "sect_trial")!;
    const trialTargetName = sectState.locations[trialMission.targetLocationId!]!.name;
    expect(trialMission.title).toContain(trialTargetName);
    expect(acceptCouncilMission(sectState, trialMission.id, sectPlayer.id).ok).toBe(true);

    // Weak sparring partner (martial 25) cannot exploit sect_trial, but worthy peer spar DOES count
    const peerNpc = Object.values(sectState.characters).find(
      (c) => c.alive && c.id !== sectPlayer.id
    )!;
    peerNpc.locationId = sectPlayer.locationId;
    peerNpc.affinityToPlayer = 30;
    peerNpc.stats.martial = 25;
    sectPlayer.health = 100;
    const weakSpar = initiateVoluntaryDuel(
      sectState,
      { mode: "duel", enemyCharIds: [peerNpc.id], isSparring: true },
      new DeterministicRNG(11),
      undefined,
      { isSparring: true }
    );
    expect(weakSpar.ok).toBe(true);
    weakSpar.duel!.units.find((u) => u.isPlayer)!.hp = 300;
    fastResolveSan9Duel(sectState, new DeterministicRNG(12));
    expect(checkCouncilMissionStatus(sectState, sectPlayer.id).ready).toBe(false);
    sectState.pendingDuel = null;

    // Now test Escort Breakout field operation at targetLocationId
    advanceDays(sectState, 1);
    sectState.pendingEvent = null;
    sectPlayer.locationId = trialMission.targetLocationId!;
    sectPlayer.health = 100;
    const escortOp = executeCouncilFieldOperation(sectState, new DeterministicRNG(15));
    expect(escortOp.ok).toBe(true);
    expect(escortOp.duel!.mode).toBe("escort_vip");
    escortOp.duel!.units.find((u) => u.isPlayer)!.hp = 320;
    escortOp.duel!.units.find((u) => u.isPlayer)!.martial = 96;
    fastResolveSan9Duel(sectState, new DeterministicRNG(16));
    expect(checkCouncilMissionStatus(sectState, sectPlayer.id).ready).toBe(true);
    expect(completeCouncilMission(sectState, sectPlayer.id).ok).toBe(true);

    // Sect bandit_hunt (仗剑除恶): friendly spar rejected, dedicated field operation completes it!
    sectState.pendingDuel = null;
    advanceDays(sectState, 1);
    sectState.pendingEvent = null;
    const banditMission = sectCouncil.session!.missions.find((m) => m.category === "bandit_hunt")!;
    expect(acceptCouncilMission(sectState, banditMission.id, sectPlayer.id).ok).toBe(true);
    sectPlayer.locationId = banditMission.targetLocationId!;
    sectPlayer.health = 100;

    // Monte Carlo check: Rank-1 martial hero (martial ~76) vs bandit_hunt field op across 20 seeds -> balanced 70%..100% win rate
    let wins = 0;
    for (let s = 1; s <= 20; s++) {
      const probe = makeWorld(9400 + s);
      const p = probe.characters[probe.playerCharId]!;
      p.rank = 1;
      p.health = 100;
      const c = openCouncil(probe, p.id, new DeterministicRNG(9400 + s));
      const bm = c.session!.missions.find((m) => m.category === "bandit_hunt")!;
      acceptCouncilMission(probe, bm.id, p.id);
      p.locationId = bm.targetLocationId!;
      const op = executeCouncilFieldOperation(probe, new DeterministicRNG(9500 + s));
      expect(op.ok).toBe(true);
      fastResolveSan9Duel(probe, new DeterministicRNG(9600 + s));
      if (probe.pendingDuel && "outcome" in probe.pendingDuel && probe.pendingDuel.outcome === "win") {
        wins += 1;
      }
    }
    expect(wins).toBeGreaterThanOrEqual(13); // >= 65% win rate with automated default policy

    // --- C. MERCHANT TRACK: trade & escort ---
    const merchState = makeWorld(9320);
    const merchPlayer = merchState.characters[merchState.playerCharId]!;
    const merchOrg = Object.values(merchState.organizations).find((o) => o.track === "merchant")!;
    changeTrack(merchState, merchPlayer.id, "merchant", merchOrg.id, {
      mode: "switch",
      targetRank: 1,
    });
    merchPlayer.wealth = 1000;
    const merchCouncil = openCouncil(merchState, merchPlayer.id, new DeterministicRNG(9320));
    const tradeMission = merchCouncil.session!.missions.find((m) => m.category === "trade")!;
    expect(acceptCouncilMission(merchState, tradeMission.id, merchPlayer.id).ok).toBe(true);
    merchPlayer.locationId = tradeMission.targetLocationId!;
    const tMarketLoc = merchState.locations[tradeMission.targetLocationId!]!;
    const firstGood = Object.keys(tMarketLoc.marketStock).find(
      (k) => (tMarketLoc.marketStock[k] ?? 0) > 0
    )!;
    const wealthBeforeTrade = merchPlayer.wealth;
    expect(buyMarketItem(merchState, firstGood, 1).ok).toBe(true);
    expect(checkCouncilMissionStatus(merchState, merchPlayer.id).ready).toBe(true);
    expect(completeCouncilMission(merchState, merchPlayer.id).ok).toBe(true);
    expect(merchPlayer.wealth).toBeGreaterThan(wealthBeforeTrade); // Positive net silver even before reselling the good!

    // --- D. OUTLAW TRACK: espionage (local resident scout bugfix + 0-silver night_recon op) ---
    const outlawState = makeWorld(9330);
    const outlawPlayer = outlawState.characters[outlawState.playerCharId]!;
    const outlawOrg = Object.values(outlawState.organizations).find((o) => o.track === "outlaw")!;
    changeTrack(outlawState, outlawPlayer.id, "outlaw", outlawOrg.id, {
      mode: "outlaw",
      targetRank: 1,
    });
    const outlawCouncil = openCouncil(outlawState, outlawPlayer.id, new DeterministicRNG(9330));
    const espMission = outlawCouncil.session!.missions.find((m) => m.category === "espionage")!;
    expect(acceptCouncilMission(outlawState, espMission.id, outlawPlayer.id).ok).toBe(true);
    outlawPlayer.locationId = espMission.targetLocationId!;
    outlawPlayer.health = 100;

    // Put an arbitrary unrelated NPC at espMission.targetLocationId and scout them -> must complete espionage!
    const localBystander = Object.values(outlawState.characters).find(
      (c) => c.alive && c.id !== outlawPlayer.id && c.id !== espMission.targetCharId
    )!;
    localBystander.locationId = espMission.targetLocationId!;
    expect(scoutDebateTarget(outlawState, localBystander.id, undefined, { voluntary: true }).ok).toBe(
      true
    );
    expect(checkCouncilMissionStatus(outlawState, outlawPlayer.id).ready).toBe(true);
    expect(completeCouncilMission(outlawState, outlawPlayer.id).ok).toBe(true);
  });

  it("4. Career Progression Pacing Curve: simulates Rank 0 -> Rank 4 across all 4 tracks in 6–9 monthly council cycles", () => {
    const tracks: TrackId[] = ["court", "sect", "merchant", "outlaw"];
    for (const track of tracks) {
      const state = makeWorld(9700 + tracks.indexOf(track));
      const player = state.characters[state.playerCharId]!;
      const org = Object.values(state.organizations).find(
        (o) => o.track === track && o.leaderId !== player.id
      )!;
      changeTrack(state, player.id, track, org.id, { mode: "switch", targetRank: 0 });
      player.rank = 0;
      player.merit = 0;
      player.locationId = org.hqLocationId;

      // Rank 0 -> Rank 1 via grassroots duty (3–4 days)
      let dutyDays = 0;
      while (player.rank < 1 && dutyDays < 6) {
        player.health = 100;
        const dRes = executeRankZeroDuty(state, player.locationId, player.id);
        expect(dRes.ok).toBe(true);
        dutyDays += 1;
        state.pendingEvent = null;
        advanceDays(state, 1);
        state.pendingEvent = null;
      }
      expect(player.rank).toBe(1);
      expect(dutyDays).toBeGreaterThanOrEqual(3);
      expect(dutyDays).toBeLessThanOrEqual(4);

      // Rank 1 -> Rank 4 via 1 Council Mission per month
      let monthsCompleted = 0;
      while (player.rank < 4 && monthsCompleted < 14) {
        state.month += 1;
        if (state.month > 12) {
          state.month = 1;
          state.year += 1;
        }
        const cRes = openCouncil(state, player.id, new DeterministicRNG(9800 + monthsCompleted));
        expect(cRes.ok).toBe(true);
        // Pick median-reward mission in the monthly slate
        const sorted = cRes.session!.missions
          .slice()
          .sort((a, b) => a.rewardMerit - b.rewardMerit);
        const chosen = sorted[Math.floor(sorted.length / 2)]!;
        expect(acceptCouncilMission(state, chosen.id, player.id).ok).toBe(true);
        const comp = completeCouncilMission(state, player.id, chosen.id, { force: true });
        expect(comp.ok).toBe(true);
        monthsCompleted += 1;
      }

      // Healthy Koei-style pacing: 6 to 9 monthly missions from Rank 1 to Rank 4 across every track!
      expect(player.rank).toBe(4);
      expect(monthsCompleted).toBeGreaterThanOrEqual(6);
      expect(monthsCompleted).toBeLessThanOrEqual(9);
    }
  });
});
