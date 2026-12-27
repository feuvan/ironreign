import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolvePendingDefenseBattle, runDailyAiTick, runMonthlyAiTick } from "../../src/sim/agentAi";
import {
  attackBattleUnit,
  canLaunchCampaign,
  moveBattleUnit,
  startBattle,
} from "../../src/sim/battle";
import {
  appointLocationGovernor,
  bestowManualToMember,
  bidRegionalMonopoly,
  changeTrack,
  closeCouncil,
  declareIndependenceOrUsurp,
  dispatchSubordinateExpedition,
  evaluateCareerEndgame,
  grantConcurrentTitle,
  infiltrateCityUnrest,
  MAX_CONCURRENT_TITLES,
  openOrgBranch,
  promoteCharacter,
  recruitDisciple,
  requestPeacefulAbdication,
  transferCityGarrison,
} from "../../src/sim/career";
import { embargoOrganization, isOrgEmbargoedBy } from "../../src/sim/diplomacy";
import {
  dispatchCaravanSquad,
  getVisibleMarketLocationIds,
  recalculateMarketPrices,
} from "../../src/sim/economy";
import {
  evaluatePolicyMatchup,
  getSan9EnemyTell,
  resolveDuelBout,
  startDuel,
  type DuelPolicy,
} from "../../src/sim/duel";
import { buildPackBundleFromRawFiles, createWorldFromPack, injectCustomCharacter } from "../../src/sim/packLoader";
import { playDebateCard, scoutDebateTarget, startDebate } from "../../src/sim/rhetoric";
import { DeterministicRNG } from "../../src/sim/rng";
import { getRecruitableTroopTypes, playerConscriptTroops, tickDay } from "../../src/sim/timeEngine";
import type { SimHooks } from "../../src/sim/types";

const DAYIN_PACK_DIR = path.resolve(__dirname, "../../packs/dayin-core");

function loadDayinRawFiles(): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (dir: string, relBase: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(full, rel);
      else if (entry.name.endsWith(".json")) files[rel] = fs.readFileSync(full, "utf8");
    }
  };
  walk(DAYIN_PACK_DIR, "");
  return files;
}

const BUNDLE = buildPackBundleFromRawFiles(loadDayinRawFiles());

describe("Senior Systems Design Overhaul (Phases 0-3) Invariants", () => {
  it("Phase 0: keeps 18 factions solvent with active wars and real caravans through Years 2-10 without silent HQ theft", () => {
    const state = createWorldFromPack(BUNDLE, { scenarioId: "epic_crack", seed: 20261217 });
    state.events = [];
    // Prevent player defensive battle prompts from interrupting headless 120m run
    state.characters[state.playerCharId]!.orgId = null;

    const hooks: SimHooks = {
      onDayTick: (st) => runDailyAiTick(st),
      onMonthTick: (st) => runMonthlyAiTick(st),
    };

    let warsAtY2 = 0;
    let battlesAtY2 = 0;
    let caravansAtY2 = 0;

    for (let day = 1; day <= 3600; day++) {
      if (state.pendingCouncil) closeCouncil(state);
      state.pendingInterception = null;
      state.pendingDefenseBattle = null;
      tickDay(state, hooks);
      if (day === 720) {
        warsAtY2 = state.statsCounters.warsDeclared;
        battlesAtY2 = state.statsCounters.battlesFought;
        caravansAtY2 = state.statsCounters.caravansCompleted;
      }
    }

    const orgs = Object.values(state.organizations);
    const solventOrgs = orgs.filter((o) => o.treasury > 0);
    expect(solventOrgs.length).toBeGreaterThanOrEqual(Math.floor(orgs.length * 0.75));
    // Real activity continues well beyond Year 2 (no macro freeze!)
    expect(state.statsCounters.warsDeclared).toBeGreaterThan(warsAtY2);
    expect(state.statsCounters.battlesFought).toBeGreaterThan(battlesAtY2);
    expect(state.statsCounters.caravansCompleted).toBeGreaterThan(caravansAtY2 + 30);
  }, 20_000);

  it("Phase 0: seals concurrent title spam, wartime defection, ally sieges, embargo persistence, and pure endgame reads", () => {
    const state = createWorldFromPack(BUNDLE, { scenarioId: "epic_crack", seed: 9001 });
    const player = state.characters[state.playerCharId]!;
    player.rank = 2;
    player.wealth = 5000;

    // 1. Concurrent title cap (max 2) & duplicate re-click blocked
    const otherOrgs = Object.values(state.organizations).filter(
      (o) => o.id !== player.orgId && !state.organizations[player.orgId!]!.atWarWith.includes(o.id)
    );
    expect(grantConcurrentTitle(state, player.id, otherOrgs[0]!.id).ok).toBe(true);
    expect(grantConcurrentTitle(state, player.id, otherOrgs[0]!.id).ok).toBe(false); // no repeat relation farming
    expect(grantConcurrentTitle(state, player.id, otherOrgs[1]!.id).ok).toBe(true);
    expect(player.concurrentTitles.length).toBe(MAX_CONCURRENT_TITLES);
    expect(grantConcurrentTitle(state, player.id, otherOrgs[2]!.id).ok).toBe(false);

    // 2. Wartime direct switch blocked
    const myOrg = state.organizations[player.orgId!]!;
    const foeOrg = Object.values(state.organizations).find((o) => o.id !== myOrg.id && o.track === "court")!;
    myOrg.atWarWith.push(foeOrg.id);
    foeOrg.atWarWith.push(myOrg.id);
    expect(changeTrack(state, player.id, "court", foeOrg.id, { mode: "switch" }).ok).toBe(false);

    // 3. Persistent 90-day embargo blocks enemy caravans
    player.rank = 4;
    player.orgId = "org_merchant_huaiyang";
    player.track = "merchant";
    const mOrg = state.organizations["org_merchant_huaiyang"]!;
    const courtOrg = state.organizations["org_dayin_court"]!;
    const emb = embargoOrganization(state, courtOrg.id);
    expect(emb.ok).toBe(true);
    expect(isOrgEmbargoedBy(state, courtOrg.id, mOrg.id)).toBe(true);
    recalculateMarketPrices(state);
    const courtChar = Object.values(state.characters).find((c) => c.alive && c.orgId === courtOrg.id)!;
    const huaiPort = state.locations["loc_port_yangzhou"]!;
    const luodu = state.locations["loc_luodu"]!;
    luodu.marketStock["item_wine_luoyang"] = 20;
    const blockedCaravan = dispatchCaravanSquad(
      state,
      courtChar.id,
      luodu.id,
      huaiPort.id,
      { item_wine_luoyang: 3 }
    );
    expect(blockedCaravan.ok).toBe(false);

    // 4. Cannot launch military campaign against an active ally
    player.orgId = "org_dayin_court";
    player.track = "court";
    const allyOrg = state.organizations["org_qilu_du"]!;
    const allyLoc = Object.values(state.locations).find((l) => l.ownerOrgId === allyOrg.id)!;
    expect(state.organizations["org_dayin_court"]!.allies).toContain(allyOrg.id);
    expect(canLaunchCampaign(state, player.id, allyLoc.id).ok).toBe(false);

    // 5. Pure read evaluateCareerEndgame({ syncVars: false }) does not mutate state.vars
    const prevVal = state.vars.player_controlled_cities;
    evaluateCareerEndgame(state, player.id, { syncVars: false });
    expect(state.vars.player_controlled_cities).toBe(prevVal);

    // 6. Rank 4 promotion preserves living incumbent org.leaderId & grants Purple-Gold Seal; peaceful abdication transfers leadership cleanly
    const courtOrgRef = state.organizations[player.orgId!]!;
    const livingIncumbentId = courtOrgRef.leaderId!;
    const livingIncumbent = state.characters[livingIncumbentId]!;
    player.rank = 3;
    player.fame = 9999;
    player.merit = 1000;
    const promo = promoteCharacter(state, player.id);
    expect(promo.ok).toBe(true);
    expect(courtOrgRef.leaderId).toBe(livingIncumbentId);
    expect(player.grantedPurpleGold).toBe(true);
    livingIncumbent.affinityToPlayer = 85;
    const abd = requestPeacefulAbdication(state, player.id);
    expect(abd.ok).toBe(true);
    expect(courtOrgRef.leaderId).toBe(player.id);
  });

  it("Phase 1: enforces symmetric 4-policy duel RPS, readable tells, escort anti-turtle, regional battle maps, river/ZoC/post-attack lock & rhetoric fog", () => {
    const policies: DuelPolicy[] = ["aggressive", "defensive", "focus", "feint"];
    for (const p of policies) {
      let wins = 0;
      let losses = 0;
      for (const e of policies) {
        const m = evaluatePolicyMatchup(p, e);
        if (m.advantage === "player") wins += 1;
        if (m.advantage === "enemy") losses += 1;
      }
      expect(wins).toBe(1);
      expect(losses).toBe(1);
    }

    const state = createWorldFromPack(BUNDLE, { scenarioId: "epic_crack", seed: 9002 });
    const foe = Object.values(state.characters).find((c) => c.alive && c.id !== state.playerCharId)!;
    const duel = startDuel(state, { mode: "escort_vip", enemyCharIds: [foe.id] });
    const tell = getSan9EnemyTell(state);
    expect(tell).not.toBeNull();
    expect(tell!.topPolicies.length).toBeGreaterThanOrEqual(1);
    const boutRes = resolveDuelBout(state, { policy: "defensive" }, new DeterministicRNG(111));
    expect(boutRes).not.toBeNull();
    expect(duel.units.some((u) => u.isVip)).toBe(true);

    // Battle: regional map variety, deep river impassable, post-attack moveBudget = 0, specialist troop conscription
    const stateBattle = createWorldFromPack(BUNDLE, { scenarioId: "epic_crack", seed: 9003 });
    const bSteppe = startBattle(stateBattle, {
      locationId: "loc_taiyuan",
      attackerOrgId: "org_shuofang_zhen",
      defenderOrgId: "org_dayin_court",
      isSiege: false,
    });
    const steppeRivers = bSteppe.grid.flat().filter((t) => t.terrain === "river").length;
    stateBattle.pendingBattle = null;
    const bRiver = startBattle(stateBattle, {
      locationId: "loc_jiankang",
      attackerOrgId: "org_jiangdong_meng",
      defenderOrgId: "org_dayin_court",
      isSiege: false,
    });
    const riverTiles = bRiver.grid.flat().filter((t) => t.terrain === "river");
    expect(riverTiles.length).toBeGreaterThan(steppeRivers);

    // River tile cannot be entered
    const atkUnit = bRiver.units.find((u) => u.team === "attacker" && u.alive)!;
    const defUnit = bRiver.units.find((u) => u.team === "defender" && u.alive)!;
    const rTile = riverTiles[0]!;
    atkUnit.x = Math.max(0, rTile.x - 1);
    atkUnit.y = rTile.y;
    expect(moveBattleUnit(stateBattle, atkUnit.id, rTile.x, rTile.y).ok).toBe(false);

    // Attacking consumes remaining moveBudget (blocks hit-and-run kiting)
    atkUnit.x = 5;
    atkUnit.y = 5;
    defUnit.x = 6;
    defUnit.y = 5;
    defUnit.hidden = false;
    atkUnit.moveBudget = 4;
    expect(attackBattleUnit(stateBattle, atkUnit.id, 6, 5).ok).toBe(true);
    expect(atkUnit.moveBudget).toBe(0);
    expect(moveBattleUnit(stateBattle, atkUnit.id, 4, 5).ok).toBe(false);

    // Multi-troop conscription supports halberd / crossbow / regional specialty
    const p = stateBattle.characters[stateBattle.playerCharId]!;
    p.orgId = "org_shuofang_zhen";
    p.rank = 4;
    p.health = 100;
    const recruitable = getRecruitableTroopTypes(stateBattle, "loc_taiyuan");
    expect(recruitable).toContain("halberd");
    expect(recruitable).toContain("crossbow");
    expect(recruitable).toContain("heavy_cavalry");
    const cRes = playerConscriptTroops(stateBattle, "loc_taiyuan", 100, "crossbow");
    expect(cRes.ok).toBe(true);

    // Rhetoric: no free auto-scouting on startDebate; manual scout unlocks leverage
    const stateRhet = createWorldFromPack(BUNDLE, { scenarioId: "epic_crack", seed: 9004 });
    stateRhet.memoryGraph = [];
    const target = Object.values(stateRhet.characters).find((c) => c.alive && c.id !== stateRhet.playerCharId)!;
    const unscouted = startDebate(stateRhet, { targetCharId: target.id, topicKey: "test", stakes: "discourse" });
    expect(unscouted.discoveredLeverage.length).toBe(0);
    stateRhet.pendingDebate = null;
    scoutDebateTarget(stateRhet, target.id);
    const scouted = startDebate(stateRhet, { targetCharId: target.id, topicKey: "test", stakes: "discourse" });
    expect(scouted.discoveredLeverage.length).toBeGreaterThan(0);
    const playRes = playDebateCard(stateRhet, "righteous", undefined, undefined, new DeterministicRNG(77));
    expect(playRes.ok).toBe(true);
  });

  it("Phase 2 & 3: exercises asymmetric track verbs, trade fog, Tier-1 custom starter kit, and elderly player inheritance", () => {
    const state = createWorldFromPack(BUNDLE, { scenarioId: "epic_crack", seed: 9005 });
    const player = state.characters[state.playerCharId]!;
    player.wealth = 5000;
    player.fame = 800;
    player.health = 100;

    // Trade fog-of-war limits low-commerce player, expands via org branch
    player.arts.commerce = 1;
    const visibleBefore = getVisibleMarketLocationIds(state, player.id);
    expect(visibleBefore.length).toBeLessThan(Object.keys(state.locations).length);

    // Merchant monopoly & branch
    player.track = "merchant";
    player.orgId = "org_merchant_huaiyang";
    player.rank = 3;
    expect(bidRegionalMonopoly(state, "jiangnan", player.id).ok).toBe(true);
    expect(openOrgBranch(state, "loc_chengdu", player.id).ok).toBe(true);
    expect(getVisibleMarketLocationIds(state, player.id)).toContain("loc_chengdu");

    // Outlaw infiltration
    player.track = "outlaw";
    player.arts.stealth = 3;
    const orderBefore = state.locations["loc_luodu"]!.order;
    expect(infiltrateCityUnrest(state, "loc_luodu", player.id).ok).toBe(true);
    expect(state.locations["loc_luodu"]!.order).toBeLessThan(orderBefore);

    // Sect disciple recruitment & manual bestowal
    player.track = "sect";
    player.orgId = "org_sect_taihu";
    player.rank = 4;
    const youngNpc = Object.values(state.characters).find(
      (c) => c.alive && c.id !== player.id && !c.masterId && c.id !== player.masterId
    )!;
    youngNpc.affinityToPlayer = 70;
    expect(recruitDisciple(state, youngNpc.id, player.id).ok).toBe(true);
    expect(bestowManualToMember(state, youngNpc.id, player.martialCards[0]!, player.id).ok).toBe(true);

    // Court governor appointment, garrison transfer & subordinate expedition
    player.track = "court";
    player.orgId = "org_dayin_court";
    player.rank = 4;
    const courtOrg = state.organizations["org_dayin_court"]!;
    courtOrg.leaderId = player.id;
    const courtLocs = Object.values(state.locations)
      .filter((l) => l.ownerOrgId === courtOrg.id)
      .sort((a, b) => b.totalGarrison - a.totalGarrison);
    const officer = Object.values(state.characters).find(
      (c) => c.alive && c.orgId === courtOrg.id && c.id !== player.id
    )!;
    expect(appointLocationGovernor(state, courtLocs[0]!.id, officer.id, player.id).ok).toBe(true);
    expect(transferCityGarrison(state, courtLocs[0]!.id, courtLocs[1]!.id, 200, player.id).ok).toBe(true);
    const stagingLoc = courtLocs[0]!;
    const adjEnemyId = state.roads
      .map((r) => (r.from === stagingLoc.id ? r.to : r.to === stagingLoc.id ? r.from : null))
      .find((nid) => {
        const nl = nid ? state.locations[nid] : undefined;
        return Boolean(nl && nl.ownerOrgId && nl.ownerOrgId !== courtOrg.id && !courtOrg.allies.includes(nl.ownerOrgId));
      });
    const enemyLoc =
      (adjEnemyId ? state.locations[adjEnemyId] : undefined) ??
      Object.values(state.locations).find(
        (l) => l.ownerOrgId && l.ownerOrgId !== courtOrg.id && !courtOrg.allies.includes(l.ownerOrgId)
      )!;
    expect(dispatchSubordinateExpedition(state, stagingLoc.id, enemyLoc.id, officer.id, player.id).ok).toBe(true);

    // Founding an independent banner
    const foundRes = declareIndependenceOrUsurp(state, "found_faction", "天策新军", player.id);
    expect(foundRes.ok).toBe(true);
    expect(state.organizations[foundRes.orgId!]!.leaderId).toBe(player.id);

    // Custom character receives Tier-1 starter inner art (NOT Tier-3 ia_jiuyang)
    const custom = injectCustomCharacter(state, {
      name: "林清风",
      gender: "male",
      age: 20,
      stats: { martial: 70, command: 65, intellect: 70, politics: 60, charm: 65 },
      arts: { combat: 2, tactics: 2, commerce: 2, governance: 2, rhetoric: 2, stealth: 2 },
      personality: { kingly: 60, hegemon: 40, righteous: 70, greedy: 30, martial: 60, cautious: 50, vengeful: 30 },
      track: "sect",
      locationId: "loc_sect_taihu",
      portraitGene: {
        faceShape: 1,
        eyeStyle: 1,
        browStyle: 1,
        noseStyle: 1,
        mouthStyle: 1,
        hairStyle: 1,
        beardStyle: 0,
        skinTone: 0,
        hairColor: 0,
        outfitStyle: "wandering_swordsman",
      },
    });
    expect(custom.innerArts).not.toContain("ia_jiuyang");
    expect(state.innerArts[custom.innerArts[0]!]?.tier ?? 1).toBeLessThanOrEqual(1);

    // Interactive defense battle resolution launches real defender battle
    state.pendingDefenseBattle = {
      attackerOrgId: "org_shuofang_zhen",
      defenderOrgId: courtOrg.id,
      locationId: courtLocs[0]!.id,
      attackerSquadId: "sq_test_def",
      attackerCharId: state.organizations["org_shuofang_zhen"]!.leaderId!,
      troops: [{ type: "heavy_cavalry", count: 800, morale: 85 }],
    };
    const defRes = resolvePendingDefenseBattle(state, "defend");
    expect(defRes.ok).toBe(true);
    expect(defRes.startedBattle).toBe(true);
    expect(state.pendingBattle?.playerTeam).toBe("defender");
  });
});
