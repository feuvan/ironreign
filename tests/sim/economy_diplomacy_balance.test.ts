import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runMonthlyAiTick } from "../../src/sim/agentAi";
import {
  acceptCouncilMission,
  checkCouncilMissionStatus,
  evaluateCareerEndgame,
  MERCHANT_ENDGAME_WEALTH_THRESHOLD,
  openCouncil,
  recordCouncilMissionProgress,
} from "../../src/sim/career";
import {
  canExecuteDiplomacy,
  declareWar,
  evaluateDiplomacyAcceptance,
  proposeAlliance,
} from "../../src/sim/diplomacy";
import {
  calculateTradeProfit,
  dispatchCaravanSquad,
  executeDomesticAction,
  recalculateMarketPrices,
  settleCaravan,
} from "../../src/sim/economy";
import { recordMemoryEdge } from "../../src/sim/memoryGraph";
import { buildPackBundleFromRawFiles, createWorldFromPack } from "../../src/sim/packLoader";
import {
  buyMarketItem,
  DEEP_REST_HEAL,
  getBlacksmithItemPrice,
  isSquadActivelyTraveling,
  playerConscriptTroops,
  QUICK_REST_HEAL,
  restAtHome,
  sellMarketItem,
  startPlayerTravel,
  studyManual,
  tickDay,
  visitBlacksmith,
} from "../../src/sim/timeEngine";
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

describe("Phase 2: Time/Stamina 1A Loop, Unified Economy, Anti-Arbitrage & 3A Diplomacy/Endgame", () => {
  it("enforces 1A restAtHome loop (+20 0-day quick breather, then +45 1-day deep rest) and accurate stationary isTraveling", () => {
    const state = createWorldFromPack(BUNDLE, { scenarioId: "epic_crack", seed: 2201 });
    state.events = [];
    const player = state.characters[state.playerCharId]!;
    player.health = 20;
    const startDays = state.totalDays;

    // Stationary at campaign start: player squad is NOT actively traveling
    expect(isSquadActivelyTraveling(state.squads[state.playerSquadId])).toBe(false);

    // 1st rest today: +20 stamina, 0 days elapsed
    const r1 = restAtHome(state);
    expect(r1.mode).toBe("quick");
    expect(r1.healed).toBe(QUICK_REST_HEAL);
    expect(r1.daysAdvanced).toBe(0);
    expect(player.health).toBe(40);
    expect(state.totalDays).toBe(startDays);

    // 2nd rest on the same day: advances 1 day via tickDay and heals +45
    const r2 = restAtHome(state);
    expect(r2.mode).toBe("deep");
    expect(r2.daysAdvanced).toBe(1);
    expect(r2.healed).toBe(DEEP_REST_HEAL);
    expect(player.health).toBe(85);
    expect(state.totalDays).toBe(startDays + 1);

    // On the new day, 1st rest is once again a quick breather
    const r3 = restAtHome(state);
    expect(r3.mode).toBe("quick");
    expect(r3.daysAdvanced).toBe(0);
    expect(player.health).toBe(100);

    // Starting travel makes isSquadActivelyTraveling true until arrival
    const neighbor = state.roads.find((r) => r.from === player.locationId || r.to === player.locationId);
    if (neighbor) {
      const destId = neighbor.from === player.locationId ? neighbor.to : neighbor.from;
      const pf = startPlayerTravel(state, destId, "martial");
      expect(pf).not.toBeNull();
      expect(isSquadActivelyTraveling(state.squads[state.playerSquadId])).toBe(true);
    }
  });

  it("eliminates double monthly harvest/upkeep when onMonthTick is mounted and enforces caravan silver conservation", () => {
    const stateSingle = createWorldFromPack(BUNDLE, { scenarioId: "epic_crack", seed: 2202 });
    stateSingle.events = [];
    stateSingle.squads = {};
    stateSingle.characters[stateSingle.playerCharId]!.rank = 0;
    stateSingle.month = 6;
    stateSingle.day = 30;
    stateSingle.season = "summer";

    const hooks: SimHooks = {
      onMonthTick: (st) => runMonthlyAiTick(st),
    };

    const luoduBefore = stateSingle.locations.loc_luodu!.granary;
    const refDirect = createWorldFromPack(BUNDLE, { scenarioId: "epic_crack", seed: 2202 });
    refDirect.events = [];
    refDirect.squads = {};
    refDirect.characters[refDirect.playerCharId]!.rank = 0;
    refDirect.month = 7;
    refDirect.day = 1;
    refDirect.season = "autumn";
    runMonthlyAiTick(refDirect);

    tickDay(stateSingle, hooks); // crosses into Month 7 (Autumn)
    expect(stateSingle.month).toBe(7);
    expect(stateSingle.locations.loc_luodu!.granary).toBe(refDirect.locations.loc_luodu!.granary);
    expect(stateSingle.locations.loc_luodu!.granary).not.toBe(luoduBefore);

    // Caravan conservation: no free +80 conjured silver on zero-margin route; org-funded caravans return principal to org
    recalculateMarketPrices(stateSingle);
    expect(stateSingle.items.item_wine_luoyang?.kind).toBe("specialty");
    // All 12 specialty items are priced on every city's shelf (no alphabetical .slice(0,8) omission)
    const luoduPrices = stateSingle.locations.loc_luodu!.marketPrices;
    expect(luoduPrices.item_fur_saiwai).toBeGreaterThan(0);
    expect(luoduPrices.item_wine_luoyang).toBeGreaterThan(0);
    expect(luoduPrices.item_jian_longyuan).toBeUndefined();

    const player = stateSingle.characters[stateSingle.playerCharId]!;
    player.track = "merchant";
    player.orgId = "org_merchant_huaiyang";
    player.wealth = 2000;
    let orig = stateSingle.locations.loc_luodu!;
    let dest = stateSingle.locations.loc_luodu!;
    let goodId = "item_wine_luoyang";
    for (const candidateOrig of Object.values(stateSingle.locations)) {
      if (candidateOrig.specialtyGoods.length === 0) continue;
      const candidateGood = candidateOrig.specialtyGoods[0]!;
      candidateOrig.marketStock[candidateGood] = 25;
      const foundDest = Object.values(stateSingle.locations).find(
        (l) =>
          l.id !== candidateOrig.id &&
          !l.specialtyGoods.includes(candidateGood) &&
          calculateTradeProfit(stateSingle, candidateOrig.id, l.id, candidateGood, 5, player.id)
            .routeExists
      );
      if (foundDest) {
        orig = candidateOrig;
        dest = foundDest;
        goodId = candidateGood;
        break;
      }
    }
    const est = calculateTradeProfit(stateSingle, orig.id, dest.id, goodId, 5, player.id);
    expect(est.routeExists).toBe(true);

    // Equip commerce +1 treasure (item_pai_yandao) and verify effective commerce art boosts trade revenue
    player.treasures.push("item_pai_yandao");
    const estBoosted = calculateTradeProfit(stateSingle, orig.id, dest.id, goodId, 5, player.id);
    expect(estBoosted.grossRevenue).toBeGreaterThan(est.grossRevenue);

    const wealthStart = player.wealth;
    const disp = dispatchCaravanSquad(stateSingle, player.id, orig.id, dest.id, { [goodId]: 5 });
    expect(disp.ok).toBe(true);
    const settled = settleCaravan(stateSingle, disp.squad!.id);
    expect(settled.ok).toBe(true);
    expect(settled.netProfit).toBe(settled.grossRevenue - estBoosted.totalCost);
    expect(player.wealth).toBe(wealthStart + settled.netProfit);

    // Org-funded caravan returns principal + 80% profit to org.treasury instead of draining org into owner.wealth
    const org = stateSingle.organizations[player.orgId]!;
    org.treasury = 5000;
    const trader = Object.values(stateSingle.characters).find(
      (c) => c.alive && c.orgId === org.id && c.id !== player.id
    )!;
    const orgBefore = org.treasury;
    orig.marketStock[goodId] = 20;
    const aiDisp = dispatchCaravanSquad(
      stateSingle,
      trader.id,
      orig.id,
      dest.id,
      { [goodId]: 4 },
      { usePlayerWealth: false }
    );
    expect(aiDisp.ok).toBe(true);
    expect(org.treasury).toBeLessThan(orgBefore);
    const aiSettled = settleCaravan(stateSingle, aiDisp.squad!.id);
    expect(aiSettled.ok).toBe(true);
    if (aiSettled.netProfit >= 0) {
      expect(org.treasury).toBeGreaterThanOrEqual(orgBefore);
    }
  });

  it("closes Blacksmith -> Market infinite arbitrage, restricts Tier-3 uniqueness, and gates daily city actions by rank", () => {
    const state = createWorldFromPack(BUNDLE, { scenarioId: "epic_crack", seed: 2203 });
    const player = state.characters[state.playerCharId]!;
    player.wealth = 5000;

    // Move to a major sect/city and buy a Tier-3 weapon once
    player.locationId = "loc_luodu";
    const quote1 = getBlacksmithItemPrice(state, "item_jian_longyuan", "loc_luodu");
    expect(quote1.available).toBe(true);
    const buy1 = visitBlacksmith(state, "buy", "item_jian_longyuan");
    expect(buy1.ok).toBe(true);
    expect(visitBlacksmith(state, "equip", "item_jian_longyuan").ok).toBe(true);
    expect(player.equippedWeaponId).toBe("item_jian_longyuan");

    // Second purchase of the same Tier-3 masterwork is sold out
    expect(visitBlacksmith(state, "buy", "item_jian_longyuan").ok).toBe(false);

    // Selling equipped weapon at market un-equips it AND yields strictly less than purchase price (zero arbitrage)
    const sellGear = sellMarketItem(state, "item_jian_longyuan", 1);
    expect(sellGear.ok).toBe(true);
    expect(sellGear.revenue).toBeLessThan(buy1.pricePaid!);
    expect(player.equippedWeaponId).toBeUndefined();

    // Same-city commodity buy -> sell never profits
    const mktBuy = buyMarketItem(state, "item_wine_luoyang", 1);
    expect(mktBuy.ok).toBe(true);
    const mktSell = sellMarketItem(state, "item_wine_luoyang", 1);
    expect(mktSell.ok).toBe(true);
    expect(mktSell.revenue).toBeLessThan(mktBuy.totalCost);

    // Rank 0 recruit cannot conscript or run public domestic edicts; Rank 2 can run once/day per action
    player.orgId = "org_dayin_court";
    player.track = "court";
    player.rank = 0;
    expect(playerConscriptTroops(state, "loc_luodu", 100).ok).toBe(false);
    expect(executeDomesticAction(state, "patrol_order", "loc_luodu", player.id).ok).toBe(false);

    player.rank = 2;
    player.health = 100;
    expect(playerConscriptTroops(state, "loc_luodu", 100).ok).toBe(true);
    expect(playerConscriptTroops(state, "loc_luodu", 100).ok).toBe(false); // 1/day per city
    expect(executeDomesticAction(state, "patrol_order", "loc_luodu", player.id).ok).toBe(true);
    expect(executeDomesticAction(state, "patrol_order", "loc_luodu", player.id).ok).toBe(false); // 1/day per edict

    // Manual study capped at 1 manual per day
    player.treasures.push("item_pu_jiuyang", "item_pu_beiming");
    player.health = 100;
    expect(studyManual(state, "item_pu_jiuyang").ok).toBe(true);
    expect(studyManual(state, "item_pu_beiming").ok).toBe(false);
  });

  it("enforces 3A diplomatic authorities, blood-feud & Court-vs-Outlaw vetoes, real mission actions, and allied endgame caps", () => {
    const state = createWorldFromPack(BUNDLE, { scenarioId: "epic_crack", seed: 2204 });
    const player = state.characters[state.playerCharId]!;
    player.orgId = "org_dayin_court";
    player.track = "court";
    player.wealth = 10_000;

    // Rank 2 governor cannot unilaterally declare war or sign alliances
    player.rank = 2;
    expect(canExecuteDiplomacy(state, player.id, "org_sect_taihu", "declare_war").ok).toBe(false);
    expect(declareWar(state, "org_sect_taihu").ok).toBe(false);
    expect(canExecuteDiplomacy(state, player.id, "org_sect_taihu", "propose_alliance").ok).toBe(false);

    // Rank 4 lord can conduct diplomacy, but Court <-> Outlaw alliance is vetoed
    player.rank = 4;
    const outlawOrg = Object.values(state.organizations).find((o) => o.track === "outlaw")!;
    state.organizations.org_dayin_court!.relations[outlawOrg.id] = 80;
    outlawOrg.relations.org_dayin_court = 80;
    const courtOutlawEval = evaluateDiplomacyAcceptance(
      state,
      "org_dayin_court",
      outlawOrg.id,
      "propose_alliance",
      player.id
    );
    expect(courtOutlawEval.accepted).toBe(false);
    expect(courtOutlawEval.courtOutlawConflict).toBe(true);
    expect(proposeAlliance(state, outlawOrg.id).ok).toBe(false);

    // Cold relations (< 10) reject alliance until goodwill is built
    const sectOrg = state.organizations.org_sect_taihu!;
    state.organizations.org_dayin_court!.relations[sectOrg.id] = 0;
    sectOrg.relations.org_dayin_court = 0;
    expect(proposeAlliance(state, sectOrg.id).ok).toBe(false);

    // Warm relations allow alliance unless blocked by a blood feud
    state.organizations.org_dayin_court!.relations[sectOrg.id] = 55;
    sectOrg.relations.org_dayin_court = 55;
    recordMemoryEdge(
      state,
      sectOrg.leaderId!,
      player.id,
      "slain_kin_or_master",
      80,
      "memory.blood_feud"
    );
    expect(proposeAlliance(state, sectOrg.id).ok).toBe(false);

    // Council missions no longer complete for free merely by walking into targetLocationId
    const council = openCouncil(state, player.id);
    const nonDomestic = council.session!.missions.find((m) => m.category !== "domestic")!;
    acceptCouncilMission(state, nonDomestic.id, player.id);
    if (nonDomestic.targetLocationId) {
      player.locationId = nonDomestic.targetLocationId;
      recordCouncilMissionProgress(state, player.id, "travel", nonDomestic.targetLocationId);
    }
    expect(checkCouncilMissionStatus(state, player.id).ready).toBe(false);

    // 3A Endgame allied cap: allying every sect without defeating/controlling >= 2/3 does NOT grant Sect Supreme
    const sectState = createWorldFromPack(BUNDLE, { scenarioId: "epic_crack", seed: 2205 });
    const sectPlayer = sectState.characters[sectState.playerCharId]!;
    sectPlayer.track = "sect";
    sectPlayer.orgId = "org_sect_taihu";
    sectPlayer.rank = 4;
    const mySect = sectState.organizations.org_sect_taihu!;
    for (const o of Object.values(sectState.organizations)) {
      if (o.track === "sect" && o.id !== mySect.id) {
        mySect.allies.push(o.id);
        o.allies.push(mySect.id);
        mySect.relations[o.id] = 85;
        o.relations[mySect.id] = 85;
      }
    }
    expect(evaluateCareerEndgame(sectState, sectPlayer.id).tracks.sect.eligible).toBe(false);

    // Merchant endgame is blocked below Rank 4 even with 60k wealth + AI caravans
    const merchState = createWorldFromPack(BUNDLE, { scenarioId: "epic_crack", seed: 2206 });
    const merchPlayer = merchState.characters[merchState.playerCharId]!;
    merchPlayer.track = "merchant";
    merchPlayer.orgId = "org_merchant_huaiyang";
    merchPlayer.rank = 2;
    merchPlayer.wealth = MERCHANT_ENDGAME_WEALTH_THRESHOLD + 10_000;
    merchState.statsCounters.caravansCompleted = 50;
    expect(evaluateCareerEndgame(merchState, merchPlayer.id).tracks.merchant.eligible).toBe(false);
  });
});
