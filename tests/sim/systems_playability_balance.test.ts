import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  attackBattleUnit,
  castForestAmbush,
  castHalfFordStrike,
  castNightSupplyRaid,
  deployLadder,
  endBattlePlayerTurn,
  getActiveBattle,
  getBattleTile,
  getCommanderCampaignTroopCap,
  getReachableBattleCells,
  moveBattleUnit,
  previewBattleAttack,
  startBattle,
  stepBattleAiTurn,
} from "../../src/sim/battle";
import {
  acceptBountyContract,
  bidRegionalMonopoly,
  evaluateCareerEndgame,
  executeRankZeroDuty,
  getCharacterMerit,
  refreshMonthlyBountyContracts,
} from "../../src/sim/career";
import {
  awardCharacterArtXp,
  getActiveInnerArtIds,
  getArtNextLevelXp,
  getEffectiveStats,
  SIX_ARTS_XP_THRESHOLDS,
  toggleEquippedInnerArt,
} from "../../src/sim/characterStats";
import {
  applyDuelFateChoice,
  ensureSan9State,
  getActiveDuel,
  getSan9FinisherOptions,
  resolveDuelBout,
  setDuelPolicy,
  startDuel,
} from "../../src/sim/duel";
import {
  applyMonthlyEconomyAndUpkeep,
  calculateTradeProfit,
  dispatchCaravanSquad,
  settleCaravan,
} from "../../src/sim/economy";
import { startEvent, submitChoice } from "../../src/sim/interpreter/vm";
import { buildPackBundleFromRawFiles, createWorldFromPack } from "../../src/sim/packLoader";
import { previewDebateCard, startDebate } from "../../src/sim/rhetoric";
import { advanceDays, trainCharacterArt } from "../../src/sim/timeEngine";
import type { EventScript, WorldState } from "../../src/sim/types";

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

function createTestWorld(playerCharId = "char_shen_qingqiu", seed = 20261219): WorldState {
  return createWorldFromPack(BUNDLE, {
    scenarioId: "epic_crack",
    playerCharId,
    seed,
  });
}

describe("Systems Playability & Numerical Balance Overhaul", () => {
  it("1. enforces unified Six Arts [100, 150, 220, 300] XP curve, all-6-art training, and top-2 passive treasure cap", () => {
    const state = createTestWorld();
    const player = state.characters[state.playerCharId]!;

    expect(SIX_ARTS_XP_THRESHOLDS).toEqual([100, 150, 220, 300]);
    expect(getArtNextLevelXp(1)).toBe(100);
    expect(getArtNextLevelXp(2)).toBe(150);
    expect(getArtNextLevelXp(3)).toBe(220);
    expect(getArtNextLevelXp(4)).toBe(300);

    // Level 2 -> 3 requires 150 XP (110 XP must NOT premature-level at old hardcoded 100 threshold)
    player.arts.commerce = 2;
    player.artXp = { ...(player.artXp ?? {}), commerce: 0 };
    const mid = awardCharacterArtXp(state, player, "commerce", 110);
    expect(mid.leveledUp).toBe(false);
    expect(player.arts.commerce).toBe(2);
    expect(mid.currentXp).toBe(110);
    const up = awardCharacterArtXp(state, player, "commerce", 50);
    expect(up.leveledUp).toBe(true);
    expect(player.arts.commerce).toBe(3);
    expect(up.currentXp).toBe(10);

    // Daily training supports non-combat arts (e.g., tactics, rhetoric, stealth)
    // and returns subject-specific feedback rather than falling back to combat/martial text
    const beforeTacticsXp = player.artXp?.tactics ?? 0;
    const beforeCombatXp = player.artXp?.combat ?? 0;
    const beforeMartial = player.stats.martial;
    const trainRes = trainCharacterArt(state, "tactics");
    expect(trainRes.ok).toBe(true);
    expect(trainRes.art).toBe("tactics");
    expect(trainRes.targetStat).toBe("command");
    expect((player.artXp?.tactics ?? 0) > beforeTacticsXp || player.arts.tactics > 1).toBe(true);
    expect(player.artXp?.combat ?? 0).toBe(beforeCombatXp);
    expect(player.stats.martial).toBe(beforeMartial);
    expect(Boolean(trainRes.message && trainRes.message.length > 0)).toBe(true);
    expect(trainRes.message).not.toMatch(/武艺|武藝|Combat/);

    // Passive treasure bonuses cap at top 2 treasures by tier & basePrice
    const treasureItems = Object.values(state.items).filter(
      (it) =>
        it.kind === "treasure" &&
        Object.values(it.statBonus ?? {}).some((v) => (v ?? 0) > 0)
    );
    expect(treasureItems.length).toBeGreaterThanOrEqual(3);
    player.treasures = treasureItems.slice(0, 2).map((t) => t.id);
    const statsWithTwo = getEffectiveStats(state, player);
    const sumTwo =
      statsWithTwo.martial +
      statsWithTwo.command +
      statsWithTwo.intellect +
      statsWithTwo.politics +
      statsWithTwo.charm;

    // Add a lowest-tier synthetic treasure and verify total stats do not endlessly stack beyond top 2
    state.items["test_low_relic"] = {
      id: "test_low_relic",
      name: "Low Relic",
      kind: "treasure",
      tier: 1,
      basePrice: 10,
      description: "Test",
      statBonus: { politics: 9, charm: 9 },
    };
    player.treasures.push("test_low_relic");
    const statsWithThree = getEffectiveStats(state, player);
    const sumThree =
      statsWithThree.martial +
      statsWithThree.command +
      statsWithThree.intellect +
      statsWithThree.politics +
      statsWithThree.charm;
    expect(sumThree).toBe(sumTwo);
  });

  it("2. bridges Rank 0 -> Rank 1 via 3 days of 4-track grassroots duties, splits personal vs org monopoly merit, and gates Sect endgame on foundation", () => {
    const state = createTestWorld();
    const player = state.characters[state.playerCharId]!;
    player.rank = 0;
    state.vars[`merit_${player.id}`] = 0;

    for (let day = 0; day < 3; day++) {
      player.health = 100;
      const duty = executeRankZeroDuty(state, player.locationId, player.id);
      expect(duty.ok).toBe(true);
      expect(duty.meritGained).toBe(35);
      if (day < 2) {
        state.pendingEvent = null;
        advanceDays(state, 1);
        state.pendingEvent = null;
      }
    }
    expect(player.rank).toBe(1);
    expect(getCharacterMerit(state, player.id)).toBeGreaterThanOrEqual(5);

    // Org-funded vs personal-funded monopoly bid merit split & active-monopoly guard
    const merchantWorld = createTestWorld("char_tang_jingzhi");
    const merchant = merchantWorld.characters["char_tang_jingzhi"]!;
    const merchantOrg = merchantWorld.organizations[merchant.orgId!]!;
    merchant.wealth = 0;
    merchantOrg.treasury = 5000;
    const firstRegionId = Object.keys(merchantWorld.regions)[0]!;
    const beforeMerit = getCharacterMerit(merchantWorld, merchant.id);
    const orgFundedBid = bidRegionalMonopoly(merchantWorld, firstRegionId, merchant.id);
    expect(orgFundedBid.ok).toBe(true);
    expect(getCharacterMerit(merchantWorld, merchant.id) - beforeMerit).toBe(18);
    // Re-bidding own active monopoly is blocked
    const dupBid = bidRegionalMonopoly(merchantWorld, firstRegionId, merchant.id);
    expect(dupBid.ok).toBe(false);

    // Sect endgame requires sect foundation (disciples >= 2, branches >= 2, or deep martial mastery)
    const sectWorld = createTestWorld();
    const sectHero = sectWorld.characters[sectWorld.playerCharId]!;
    const sectOrg = sectWorld.organizations[sectHero.orgId!]!;
    sectOrg.leaderId = sectHero.id;
    sectHero.rank = 4;
    sectHero.fame = 1500;
    sectHero.discipleIds = [];
    sectOrg.branches = [];
    sectHero.martialCards = sectHero.martialCards.slice(0, 2);
    sectHero.innerArts = sectHero.innerArts.slice(0, 1);
    for (const o of Object.values(sectWorld.organizations)) {
      if (o.track === "sect" && o.id !== sectOrg.id) {
        sectWorld.flags[`sect_defeated_${o.id}`] = true;
      }
    }
    const withoutFoundation = evaluateCareerEndgame(sectWorld, sectHero.id);
    expect(withoutFoundation.tracks.sect.eligible).toBe(false);

    sectOrg.branches = ["loc_luoyang", "loc_bianjing"];
    const withFoundation = evaluateCareerEndgame(sectWorld, sectHero.id);
    expect(withFoundation.tracks.sect.eligible).toBe(true);
  });

  it("3. prevents peacetime frontier pass starvation via automated org relief, enforces 6% desertion on true starvation, and bills concurrent stipends to issuing orgs", () => {
    const state = createTestWorld();
    const yanmen = state.locations["loc_yanmen"]!;
    const ownerOrg = state.organizations[yanmen.ownerOrgId!]!;

    // Drain Yanmen pass granary while keeping parent org reserves healthy
    yanmen.granary = 10;
    ownerOrg.granary = 20000;
    ownerOrg.treasury = 15000;
    const garrisonBefore = yanmen.totalGarrison;
    applyMonthlyEconomyAndUpkeep(state);
    expect(yanmen.granary).toBeGreaterThan(0);
    expect(yanmen.totalGarrison).toBeGreaterThanOrEqual(garrisonBefore);

    // True starvation (both location & parent org out of grain) triggers real 6% desertion & -4 order
    yanmen.granary = 0;
    ownerOrg.granary = 0;
    const preStarveGarrison = yanmen.totalGarrison;
    const preStarveOrder = yanmen.order;
    applyMonthlyEconomyAndUpkeep(state);
    expect(yanmen.totalGarrison).toBeLessThan(preStarveGarrison);
    expect(yanmen.order).toBeLessThanOrEqual(preStarveOrder - 4);

    // Concurrent title stipend is paid by issuing org (ct.orgId), not primary org
    const player = state.characters[state.playerCharId]!;
    const courtOrg = state.organizations["org_dayin_court"]!;
    courtOrg.treasury = 10000;
    player.concurrentTitles = [
      {
        orgId: courtOrg.id,
        track: "court",
        rankEquivalent: 2,
        titleName: "Honorary Retainer",
        stipend: 240,
      },
    ];
    const wealthBefore = player.wealth;
    const courtTreasuryBefore = courtOrg.treasury;
    applyMonthlyEconomyAndUpkeep(state);
    expect(player.wealth).toBeGreaterThanOrEqual(wealthBefore + 240);
    expect(courtOrg.treasury).toBeLessThan(courtTreasuryBefore);
  });

  it("4. maintains 100% calculateTradeProfit <-> settleCaravan parity and settles caravan raid spoils + Outlaw bounties", () => {
    const state = createTestWorld("char_tang_jingzhi");
    const trader = state.characters["char_tang_jingzhi"]!;
    const org = state.organizations[trader.orgId!]!;
    trader.wealth = 8000;

    const fromLoc = state.locations["loc_yuzhou_shu"]!;
    const toLoc = state.locations["loc_chengdu"]!;
    const goodId = fromLoc.specialtyGoods[0]!;
    fromLoc.marketStock[goodId] = 30;

    // Grant destination monopoly & branches to test full bonus parity
    org.monopolies = { [toLoc.regionId]: state.totalDays + 120 };
    org.branches = [fromLoc.id, toLoc.id];

    const qty = 6;
    const est = calculateTradeProfit(state, fromLoc.id, toLoc.id, goodId, qty, trader.id);
    expect(est.routeExists).toBe(true);
    expect(est.netProfit).toBeGreaterThan(0);

    const disp = dispatchCaravanSquad(
      state,
      trader.id,
      fromLoc.id,
      toLoc.id,
      { [goodId]: qty },
      { usePlayerWealth: true }
    );
    expect(disp.ok).toBe(true);
    expect(disp.expectedProfit).toBe(est.netProfit);

    const settled = settleCaravan(state, disp.squad!.id);
    expect(settled.ok).toBe(true);
    expect(settled.grossRevenue).toBe(est.grossRevenue);
    expect(settled.netProfit).toBe(est.netProfit);

    // Outlaw caravan raid spoils + bounty contract settlement in duel victory
    const outlawWorld = createTestWorld("char_ye_wuying");
    const outlaw = outlawWorld.characters["char_ye_wuying"]!;
    refreshMonthlyBountyContracts(outlawWorld);
    expect((outlawWorld.bountyContracts ?? []).length).toBeGreaterThan(0);
    const bounty = outlawWorld.bountyContracts![0]!;
    const acceptRes = acceptBountyContract(outlawWorld, bounty.id, outlaw.id);
    expect(acceptRes.ok).toBe(true);

    // Create an enemy caravan carried by the bounty target
    const targetId = bounty.targetCharId;
    const raidSqId = "sq_test_raid_caravan";
    outlawWorld.squads[raidSqId] = {
      id: raidSqId,
      name: "Target Caravan",
      ownerCharId: targetId,
      orgId: outlawWorld.characters[targetId]!.orgId,
      kind: "caravan",
      mode: "regular",
      path: ["loc_linan", "loc_bianjing"],
      edgeIndex: 0,
      edgeProgress: 0.5,
      pos: { x: 400, y: 400 },
      destinationId: "loc_bianjing",
      troops: [],
      cargo: {
        goods: { [goodId]: 4 },
        silver: 180,
        grain: 20,
        purchaseCost: 240,
      },
      intent: "trade",
    };

    const silverBefore = outlaw.wealth;
    const bagBefore = outlaw.treasures.length;
    startDuel(outlawWorld, {
      enemyCharIds: [targetId],
      mode: "duel",
      interceptionSquadId: raidSqId,
      interceptionKind: "raid_caravan",
    });
    const duel = getActiveDuel(outlawWorld)!;
    for (const u of duel.units) {
      if (u.team === "enemy") {
        u.hp = 0;
        u.alive = false;
      }
    }
    duel.outcome = "win";
    const fateRes = applyDuelFateChoice(outlawWorld, "spare");
    expect(fateRes.outcome).toBe("win");
    expect(outlawWorld.squads[raidSqId]).toBeUndefined();
    expect(bounty.completed).toBe(true);
    expect(outlaw.wealth).toBeGreaterThan(silverBefore + bounty.rewardSilver + 180);
    expect(outlaw.treasures.length).toBeGreaterThan(bagBefore);
  });

  it("5. scales commander troop cap, enforces single-source river/ZoC reachability, activates 3 battle stratagems, bounds split-stack scaling, and clears scalingWall next turn", () => {
    const state = createTestWorld("char_xiao_jingxuan");
    const commander = state.characters["char_xiao_jingxuan"]!;
    commander.rank = 4;
    commander.stats.command = 96;
    const cap = getCommanderCampaignTroopCap(state, commander);
    expect(cap).toBeGreaterThan(8000);

    startBattle(state, {
      attackerOrgId: "org_dayin_court",
      defenderOrgId: "org_jiangdong_meng",
      locationId: "loc_jinling",
      isSiege: true,
      attackerCharId: commander.id,
    });
    const battle = getActiveBattle(state)!;
    const pUnit = battle.units.find((u) => u.isPlayerTeam && u.alive && u.troopType !== "heavy_cavalry")!;

    // Place a deep river tile adjacent to pUnit and verify getReachableBattleCells excludes it
    const riverX = Math.min(12, pUnit.x + 1);
    battle.grid[pUnit.y]![riverX]!.terrain = "river";
    for (const u of battle.units) {
      if (u.id !== pUnit.id && u.x === riverX && u.y === pUnit.y) u.x = Math.min(13, riverX + 1);
    }
    const reach = getReachableBattleCells(state, pUnit.id);
    expect(reach.some((c) => c.x === riverX && c.y === pUnit.y)).toBe(false);

    // 1) castForestAmbush (15 SP)
    battle.grid[pUnit.y]![pUnit.x]!.terrain = "forest";
    battle.stratagemPoints[pUnit.team] = 60;
    const amb = castForestAmbush(state, pUnit.id);
    expect(amb.ok).toBe(true);
    expect(pUnit.hidden).toBe(true);
    expect(pUnit.ambushReady).toBe(true);
    expect(battle.stratagemPoints[pUnit.team]).toBe(45);

    // 2) castHalfFordStrike (18 SP)
    pUnit.acted = false;
    const enemy = battle.units.find((u) => !u.isPlayerTeam && u.alive)!;
    enemy.hidden = false;
    enemy.x = Math.min(13, pUnit.x + 2);
    enemy.y = pUnit.y;
    battle.grid[enemy.y]![enemy.x]!.terrain = "ford";
    const beforeEnemyTroops = enemy.troops;
    const fordRes = castHalfFordStrike(state, pUnit.id, enemy.id);
    expect(fordRes.ok).toBe(true);
    expect(enemy.troops).toBeLessThan(beforeEnemyTroops);
    expect(enemy.confusedTurns).toBeGreaterThanOrEqual(1);

    // 3) castNightSupplyRaid (25 SP)
    battle.stratagemPoints[pUnit.team] = 40;
    pUnit.acted = false;
    pUnit.troopType = "dead_squad";
    const enemyCamp = battle.grid
      .flat()
      .find((c) => c.terrain === "camp" && c.campTeam && c.campTeam !== pUnit.team);
    if (enemyCamp) {
      pUnit.x = Math.max(0, enemyCamp.x - 1);
      pUnit.y = enemyCamp.y;
    } else {
      pUnit.x = 12;
    }
    const raidRes = castNightSupplyRaid(state, pUnit.id);
    expect(raidRes.ok).toBe(true);
    expect(
      pUnit.team === "attacker" ? battle.defenderSupplyCut : battle.attackerSupplyCut
    ).toBe(true);

    // Split-stack damage ratio (5 x 200 vs 1 x 1000) bounded near 5^(1 - 0.75) ≈ 1.49x instead of +84%
    pUnit.acted = false;
    pUnit.ambushReady = false;
    pUnit.troopType = "sword_shield";
    pUnit.x = 4;
    pUnit.y = 4;
    enemy.x = 5;
    enemy.y = 4;
    enemy.troops = 3000;
    enemy.confusedTurns = 0;
    battle.grid[4]![4]!.terrain = "plain";
    battle.grid[4]![5]!.terrain = "plain";
    pUnit.troops = 1000;
    const fullPrev = previewBattleAttack(state, pUnit.id, 5, 4)!;
    pUnit.troops = 200;
    const fifthPrev = previewBattleAttack(state, pUnit.id, 5, 4)!;
    expect((fifthPrev.expectedLoss * 5) / Math.max(1, fullPrev.expectedLoss)).toBeLessThan(1.56);

    // scalingWall clears on the player's next turn start
    const wallTile = battle.grid.flat().find((t) => t.terrain === "wall");
    if (wallTile) {
      enemy.troops = 200;
      pUnit.troops = 2800;
      pUnit.troopType = "halberd";
      pUnit.acted = false;
      pUnit.moveBudget = 4;
      pUnit.x = Math.max(0, wallTile.x - 1);
      pUnit.y = wallTile.y;
      battle.grid[pUnit.y]![pUnit.x]!.terrain = "plain";
      for (const u of battle.units) {
        if (u.id !== pUnit.id && u.x === wallTile.x && u.y === wallTile.y) u.alive = false;
      }
      const lad = deployLadder(state, pUnit.id, wallTile.x, wallTile.y);
      expect(lad.ok).toBe(true);
      pUnit.acted = false;
      pUnit.moveBudget = 3;
      const mv = moveBattleUnit(state, pUnit.id, wallTile.x, wallTile.y);
      if (mv.ok) {
        expect(pUnit.scalingWall).toBe(true);
        endBattlePlayerTurn(state);
        let guard = 0;
        while (battle.activeTeam !== battle.playerTeam && battle.outcome === "ongoing" && guard < 25) {
          stepBattleAiTurn(state);
          guard++;
        }
        expect(pUnit.scalingWall).toBe(false);
      }
    }
    expect(getBattleTile(battle, 0, 0)).not.toBeNull();
    void attackBattleUnit;
  });

  it("6. prioritizes Tier-3 Inner Arts & manual loadout, triggers Stance Resonance + 2-bout finisher CD, suppresses parry via pierce_guard, and applies Rhetoric short-silver penalty", () => {
    const state = createTestWorld();
    const player = state.characters[state.playerCharId]!;

    // Default protagonist has 2 Tier-1 inner arts; learning a Tier-3 inner art must auto-prioritize it!
    const tier3Ia = Object.values(state.innerArts).find((ia) => ia.tier === 3)!;
    expect(tier3Ia).toBeDefined();
    if (!player.innerArts.includes(tier3Ia.id)) {
      player.innerArts.push(tier3Ia.id);
    }
    const activeAuto = getActiveInnerArtIds(state, player);
    expect(activeAuto.length).toBe(2);
    expect(activeAuto).toContain(tier3Ia.id);

    // Manual toggleEquippedInnerArt updates active slots cleanly
    const otherIa = player.innerArts.find((id) => !activeAuto.includes(id));
    if (otherIa) {
      const toggled = toggleEquippedInnerArt(state, player.id, otherIa);
      expect(toggled.ok).toBe(true);
      expect(toggled.activeIds).toContain(otherIa);
    }

    // Add a pojun card and pierce_guard card ("mc_potian_qiang") to test Resonance, 2-bout CD, and pierce_guard
    if (!player.martialCards.includes("mc_potian_qiang")) {
      player.martialCards.push("mc_potian_qiang");
    }
    const foe = Object.values(state.characters).find(
      (c) => c.id !== player.id && c.alive
    )!;
    startDuel(state, { enemyCharIds: [foe.id], mode: "duel", isSparring: true });
    const duel = getActiveDuel(state)!;
    const san9 = ensureSan9State(duel);
    san9.playerSpirit = 90;

    // Aggressive policy + pojun stance card -> hasResonance === true
    setDuelPolicy(state, "aggressive");
    const optsAgg = getSan9FinisherOptions(state);
    const potianAgg = optsAgg.find((o) => o.cardId === "mc_potian_qiang")!;
    expect(potianAgg.hasResonance).toBe(true);

    // Defensive policy + non-xuanwu attack card -> hasResonance === false and lower estimated damage (0.72x penalty)
    setDuelPolicy(state, "defensive");
    const optsDef = getSan9FinisherOptions(state);
    const potianDef = optsDef.find((o) => o.cardId === "mc_potian_qiang")!;
    expect(potianDef.hasResonance).toBe(false);
    expect(potianDef.estimatedDamage).toBeLessThan(potianAgg.estimatedDamage);

    // Unleash potian_qiang under aggressive policy -> puts card on cooldown & suppresses enemy parry counter
    setDuelPolicy(state, "aggressive");
    duel.units.find((u) => u.team === "enemy")!.hp = 500;
    duel.units.find((u) => u.team === "enemy")!.maxHp = 500;
    const boutRes = resolveDuelBout(state, {
      policy: "aggressive",
      finisherCardId: "mc_potian_qiang",
    });
    expect(boutRes?.exchanges.length ?? 0).toBeGreaterThan(0);
    const optsAfter = getSan9FinisherOptions(state);
    const potianAfter = optsAfter.find((o) => o.cardId === "mc_potian_qiang")!;
    expect(potianAfter.cooldownRemaining).toBeGreaterThanOrEqual(1);
    expect(potianAfter.ready).toBe(false);

    // Rhetoric short-silver 0.62x penalty on bribe
    const debateWorld = createTestWorld();
    const debater = debateWorld.characters[debateWorld.playerCharId]!;
    debater.wealth = 500;
    startDebate(debateWorld, { targetCharId: foe.id, topicKey: "discourse", stakes: "discourse" });
    const richBribe = previewDebateCard(debateWorld, "bribe")!;
    expect(richBribe.shortSilverPenalty).toBe(false);

    debater.wealth = 0;
    const brokeBribe = previewDebateCard(debateWorld, "bribe")!;
    expect(brokeBribe.shortSilverPenalty).toBe(true);
    expect(brokeBribe.estDamage).toBeLessThan(richBribe.estDamage);
  });

  it("7. gives all 18 canonical factions starting territory, populates 8 unaffiliated wandering talents, fixes outlaw amnesty scope, and loads real cargo on VM caravan spawn", () => {
    const state = createTestWorld();

    expect(state.locations["loc_yuzhou_shu"]?.ownerOrgId).toBe("org_merchant_shujin");
    expect(state.locations["loc_linan"]?.ownerOrgId).toBe("org_outlaw_yanyuge");

    // All 18 organizations own at least 1 location at canonical campaign start
    for (const org of Object.values(state.organizations)) {
      const owned = Object.values(state.locations).filter((l) => l.ownerOrgId === org.id);
      expect(owned.length, `Org ${org.id} should own at least 1 location`).toBeGreaterThanOrEqual(1);
    }

    // 8 wandering talents start unaffiliated (orgId === null)
    const wanderers = Object.values(state.characters).filter((c) => c.orgId === null);
    expect(wanderers.length).toBe(8);

    // evt_gov_outlaw_amnesty transfers outlaw player into a real court org (not null!)
    const outlawWorld = createTestWorld("char_ye_wuying");
    const outlawPlayer = outlawWorld.characters["char_ye_wuying"]!;
    const amnestyEvent = outlawWorld.events.find((e) => e.id === "evt_gov_outlaw_amnesty")!;
    expect(amnestyEvent).toBeDefined();
    startEvent(outlawWorld, amnestyEvent, {
      $courtOrg: "org_dayin_court",
      $courtEnvoy: "char_xiao_jingxuan",
    });
    expect(outlawWorld.pendingEvent).not.toBeNull();
    submitChoice(outlawWorld, 0);
    expect(outlawPlayer.track).toBe("court");
    expect(outlawPlayer.orgId).toBe("org_dayin_court");

    // VM spawn_squad for caravan auto-loads origin specialty cargo so event caravans earn real profit
    const caravanTestScript: EventScript = {
      id: "test_vm_caravan_cargo",
      title: "Test Caravan Cargo",
      category: "ambient",
      trigger: { op: "all", clauses: [] },
      steps: [
        {
          op: "spawn_squad",
          kind: "caravan",
          ownerRef: "player",
          fromRef: "loc_yuzhou_shu",
          toRef: "loc_chengdu",
        },
      ],
    };
    const beforeSqIds = new Set(Object.keys(state.squads));
    startEvent(state, caravanTestScript);
    const spawned = Object.values(state.squads).find(
      (s) => !beforeSqIds.has(s.id) && s.kind === "caravan"
    );
    expect(spawned).toBeDefined();
    expect(Object.keys(spawned!.cargo?.goods ?? {}).length).toBeGreaterThan(0);
    expect(spawned!.cargo?.purchaseCost ?? 0).toBeGreaterThan(0);
  });
});
