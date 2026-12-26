import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runDailyAiTick, runMonthlyAiTick } from "../../src/sim/agentAi";
import { getBalanceConfig } from "../../src/sim/balanceConfig";
import {
  acceptBountyContract,
  acceptCouncilMission,
  completeCouncilMission,
  executeMonthlyDelegations,
  getCharacterMerit,
  issueDelegationPolicy,
  openCouncil,
  refreshMonthlyBountyContracts,
  settleBountyContractsForDefeatedTarget,
} from "../../src/sim/career";
import { getEffectiveStats, resolveEquipmentPrimaryStat } from "../../src/sim/characterStats";
import {
  applyMonthlyEconomyAndUpkeep,
  calculateTradeProfit,
  dispatchCaravanSquad,
  establishRegionalIntelNetwork,
  getMaxActiveCaravans,
  getMonthlyRareCatalog,
  getRareCatalogItemPrice,
  getVisibleMarketLocationIds,
  purchaseRareCatalogItem,
  recalculateMarketPrices,
  settleCaravan,
  sponsorPublicReliefOrFeast,
  temperEquipmentSlot,
} from "../../src/sim/economy";
import { buildPackBundleFromRawFiles, createWorldFromPack } from "../../src/sim/packLoader";
import { DeterministicRNG } from "../../src/sim/rng";
import { startPlayerTravel, tickDay } from "../../src/sim/timeEngine";
import type { Location, SimHooks, WorldState } from "../../src/sim/types";

const DAYIN_PACK_DIR = path.resolve(__dirname, "../../packs/dayin-core");

function loadDayinRawFiles(): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (dir: string, relBase: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.name.endsWith(".json") && !entry.name.startsWith("__")) {
        files[rel] = fs.readFileSync(full, "utf8");
      }
    }
  };
  walk(DAYIN_PACK_DIR, "");
  return files;
}

const BUNDLE = buildPackBundleFromRawFiles(loadDayinRawFiles());

function makeWorld(seed = 41001, playerCharId?: string): WorldState {
  const state = createWorldFromPack(BUNDLE, {
    scenarioId: "epic_crack",
    seed,
    ...(playerCharId ? { playerCharId } : {}),
  });
  state.events = [];
  state.autoPauseOnCouncil = false;
  return state;
}

function computeGini(values: readonly number[]): number {
  const sorted = values.map((v) => Math.max(0, v)).sort((a, b) => a - b);
  const n = sorted.length;
  if (n === 0) return 0;
  const total = sorted.reduce((acc, v) => acc + v, 0);
  if (total <= 0) return 0;
  let weighted = 0;
  for (let i = 0; i < n; i += 1) {
    weighted += (2 * (i + 1) - n - 1) * sorted[i]!;
  }
  return weighted / (n * total);
}

function findProfitableRoute(
  state: WorldState,
  traderId: string,
  qty = 5,
  minHops = 1
): { fromLoc: Location; toLoc: Location; itemId: string } {
  for (const orig of Object.values(state.locations)) {
    for (const itemId of orig.specialtyGoods) {
      if ((orig.marketStock[itemId] ?? 0) < Math.max(qty, 8)) continue;
      for (const dest of Object.values(state.locations)) {
        if (dest.id === orig.id) continue;
        if (dest.specialtyGoods.includes(itemId)) continue;
        const est = calculateTradeProfit(state, orig.id, dest.id, itemId, qty, traderId);
        if (est.routeExists && est.netProfit > 30 && est.distance >= minHops * 60) {
          return { fromLoc: orig, toLoc: dest, itemId };
        }
      }
    }
  }
  throw new Error("No profitable route found in test pack");
}

describe("v0.41.0 Wave-1B: Caravan Bugfix, Four-Track Conservation, Aspirational Sinks & 60M Macro Balance", () => {
  it("prevents next-day player caravan evaporation and prevents player coordinate teleportation while in transit", () => {
    const state = makeWorld(41101, "char_tang_jingzhi");
    recalculateMarketPrices(state);
    const player = state.characters[state.playerCharId]!;
    player.wealth = 5000;
    player.rank = 2;

    const { fromLoc, toLoc, itemId } = findProfitableRoute(state, player.id, 5, 2);
    player.locationId = fromLoc.id;
    const playerSquad = state.squads[state.playerSquadId]!;
    playerSquad.path = [fromLoc.id];
    playerSquad.destinationId = fromLoc.id;
    playerSquad.pos = { x: fromLoc.x, y: fromLoc.y };
    fromLoc.marketStock[itemId] = 40;

    const disp = dispatchCaravanSquad(state, player.id, fromLoc.id, toLoc.id, { [itemId]: 5 });
    expect(disp.ok).toBe(true);
    const caravanId = disp.squad!.id;
    expect(disp.squad!.kind).toBe("caravan");

    const hooks: SimHooks = {
      onDayTick: (st) => runDailyAiTick(st),
      onMonthTick: (st) => runMonthlyAiTick(st),
    };

    // Tick next day: caravan MUST survive and player MUST stay stationed at fromLoc
    tickDay(state, hooks);
    expect(state.squads[caravanId]).toBeDefined();
    expect(player.locationId).toBe(fromLoc.id);

    // Also test player moving concurrently along another road: checkSquadProximity must NOT delete player's own caravan
    const neighborRoad = state.roads.find(
      (r) =>
        (r.from === fromLoc.id && r.to !== toLoc.id) ||
        (r.to === fromLoc.id && r.from !== toLoc.id)
    );
    if (neighborRoad) {
      const otherDest = neighborRoad.from === fromLoc.id ? neighborRoad.to : neighborRoad.from;
      startPlayerTravel(state, otherDest, "regular");
    }

    const completedBefore = state.statsCounters.caravansCompleted;
    const wealthAfterDispatch = player.wealth;
    let settledDay = -1;

    for (let day = 0; day < 45; day += 1) {
      state.pendingEvent = null;
      state.pendingInterception = null;
      state.pendingCouncil = false;
      state.pendingDefenseBattle = null;
      tickDay(state, hooks);
      if (!state.squads[caravanId]) {
        settledDay = day;
        break;
      }
      // Caravan should never teleport player to caravan's destination while player isn't traveling there
      if (playerSquad.destinationId !== toLoc.id) {
        expect(player.locationId).not.toBe(toLoc.id);
      }
    }

    expect(settledDay).toBeGreaterThanOrEqual(0);
    expect(state.statsCounters.caravansCompleted).toBeGreaterThan(completedBefore);
    expect(player.wealth).toBeGreaterThan(wealthAfterDispatch);
  });

  it("enforces rank-gated caravan concurrency, bulk slippage, exact preview-settlement parity, source-sink conservation & monthly trade merit cap", () => {
    const state = makeWorld(41102, "char_tang_jingzhi");
    recalculateMarketPrices(state);
    const player = state.characters[state.playerCharId]!;
    const org = state.organizations[player.orgId!]!;
    player.wealth = 30_000;

    // 1. Concurrency cap per rank: [1, 1, 2, 2, 3]
    const expectedCaps = [1, 1, 2, 2, 3];
    for (let r = 0; r <= 4; r += 1) {
      player.rank = r;
      expect(getMaxActiveCaravans(state, player.id)).toBe(expectedCaps[r]);
    }

    const { fromLoc, toLoc, itemId } = findProfitableRoute(state, player.id, 6, 1);
    fromLoc.marketStock[itemId] = 100;

    // Rank 1 allows only 1 concurrent caravan
    player.rank = 1;
    const est = calculateTradeProfit(state, fromLoc.id, toLoc.id, itemId, 6, player.id);
    expect(est.routeExists).toBe(true);
    expect(est.escortFee).toBeGreaterThan(0);
    expect(est.marketTax).toBeGreaterThan(0);
    expect(est.slippageMultiplier).toBe(1);

    const fromTreasuryBefore = fromLoc.treasury;
    const destTreasuryBefore = toLoc.treasury;
    const orgTreasuryBefore = org.treasury;
    const wealthBefore = player.wealth;

    const d1 = dispatchCaravanSquad(state, player.id, fromLoc.id, toLoc.id, { [itemId]: 6 });
    expect(d1.ok).toBe(true);
    expect(d1.expectedProfit).toBe(est.netProfit);
    expect(player.wealth).toBe(wealthBefore - est.totalCost);
    expect(fromLoc.treasury).toBe(fromTreasuryBefore + Math.round((est.escortFee ?? 0) * 0.5));

    // Second concurrent caravan blocked at Rank 1
    const dBlocked = dispatchCaravanSquad(state, player.id, fromLoc.id, toLoc.id, { [itemId]: 6 });
    expect(dBlocked.ok).toBe(false);

    // Exact preview === settlement parity and 100% tax/tithe conservation
    const settled1 = settleCaravan(state, d1.squad!.id);
    expect(settled1.ok).toBe(true);
    expect(settled1.grossRevenue).toBe(est.grossRevenue);
    expect(settled1.netProfit).toBe(est.netProfit);
    expect(player.wealth).toBe(wealthBefore - est.totalCost + settled1.grossRevenue);
    expect(toLoc.treasury).toBe(destTreasuryBefore + (est.marketTax ?? 0));
    expect(org.treasury).toBe(orgTreasuryBefore + (est.guildTithe ?? 0));

    // Rank 2 allows 2 concurrent caravans and blocks 3rd
    player.rank = 2;
    const cA = dispatchCaravanSquad(state, player.id, fromLoc.id, toLoc.id, { [itemId]: 4 });
    const cB = dispatchCaravanSquad(state, player.id, fromLoc.id, toLoc.id, { [itemId]: 4 });
    const cC = dispatchCaravanSquad(state, player.id, fromLoc.id, toLoc.id, { [itemId]: 4 });
    expect(cA.ok).toBe(true);
    expect(cB.ok).toBe(true);
    expect(cC.ok).toBe(false);
    settleCaravan(state, cA.squad!.id);
    settleCaravan(state, cB.squad!.id);

    // 2. Bulk slippage kicks in sharply above qty 10
    const estSmall = calculateTradeProfit(state, fromLoc.id, toLoc.id, itemId, 8, player.id);
    const estBulk = calculateTradeProfit(state, fromLoc.id, toLoc.id, itemId, 30, player.id);
    expect(estSmall.slippageMultiplier).toBe(1);
    expect(estBulk.slippageMultiplier).toBeLessThan(0.7);
    expect(estBulk.sellUnitPrice).toBeLessThan(estSmall.sellUnitPrice);

    // 3. Monthly trade side-merit hard-capped at <= 32/month
    for (let i = 0; i < 4; i += 1) {
      fromLoc.marketStock[itemId] = 40;
      const d = dispatchCaravanSquad(state, player.id, fromLoc.id, toLoc.id, { [itemId]: 6 });
      if (d.ok && d.squad) settleCaravan(state, d.squad.id);
    }
    expect(player.monthlySideMerit?.trade ?? 0).toBeLessThanOrEqual(
      getBalanceConfig(state).economy.caravan.monthlyMeritCap
    );
  });

  it("executes all four aspirational player silver sinks with conservation, stat gains, and fog-of-war intel", () => {
    const state = makeWorld(41103);
    const player = state.characters[state.playerCharId]!;
    const loc = state.locations[player.locationId]!;
    player.wealth = 25_000;
    player.rank = 2;

    // --- 1. Equipment Tempering (+1/+2/+3 star) ---
    const weaponDef = Object.values(state.items).find((it) => it.kind === "weapon" && it.tier >= 2)!;
    player.equippedWeaponId = undefined;
    expect(temperEquipmentSlot(state, player.id, "weapon").reasonKey).toBe(
      "sim:economy.temperNoEquippedItem"
    );

    player.treasures.push(weaponDef.id);
    player.equippedWeaponId = weaponDef.id;
    const primaryStat = resolveEquipmentPrimaryStat(weaponDef);
    const statBefore = getEffectiveStats(state, player)[primaryStat];

    const expectedCosts = [850, 2200, 4400] as const;
    const expectedBonuses = [2, 5, 9] as const;
    for (let s = 0; s < 3; s += 1) {
      const locTrBefore = loc.treasury;
      const wBefore = player.wealth;
      const res = temperEquipmentSlot(state, player.id, "weapon");
      expect(res.ok).toBe(true);
      expect(res.newStar).toBe(s + 1);
      expect(res.cost).toBe(expectedCosts[s]);
      expect(player.wealth).toBe(wBefore - expectedCosts[s]!);
      expect(loc.treasury).toBe(locTrBefore + Math.round(expectedCosts[s]! * 0.3));
      expect(getEffectiveStats(state, player)[primaryStat]).toBe(
        Math.min(120, statBefore + expectedBonuses[s]!)
      );
    }
    expect(temperEquipmentSlot(state, player.id, "weapon").reasonKey).toBe(
      "sim:economy.temperMaxStarReached"
    );

    // --- 2. Monthly Rare Pavilion Catalog (deterministic, zero RNG mutation) ---
    const rngBefore = state.rngState;
    const catalog1 = getMonthlyRareCatalog(state, loc.id);
    const catalog2 = getMonthlyRareCatalog(state, loc.id);
    expect(state.rngState).toBe(rngBefore);
    expect(catalog1).toEqual(catalog2);
    expect(catalog1.length).toBeGreaterThanOrEqual(2);
    expect(catalog1.length).toBeLessThanOrEqual(3);

    const pickItemId = catalog1[0]!;
    const pickItem = state.items[pickItemId]!;
    expect(["manual", "treasure"]).toContain(pickItem.kind);
    expect(pickItem.tier).toBeGreaterThanOrEqual(2);

    const rarePrice = getRareCatalogItemPrice(state, pickItemId);
    expect(rarePrice).toBeGreaterThan(pickItem.basePrice);
    const wealthBeforeRare = player.wealth;
    const buyRare = purchaseRareCatalogItem(state, player.id, loc.id, pickItemId);
    expect(buyRare.ok).toBe(true);
    expect(buyRare.cost).toBe(rarePrice);
    expect(player.wealth).toBe(wealthBeforeRare - rarePrice);
    expect(player.treasures).toContain(pickItemId);
    expect(purchaseRareCatalogItem(state, player.id, loc.id, pickItemId).reasonKey).toBe(
      "sim:economy.rareCatalogAlreadyOwned"
    );

    // --- 3. Public Relief / Feast (seasonal cooldown per location) ---
    loc.order = 60;
    loc.prosperity = 55;
    const fameBefore = player.fame;
    const meritBefore = getCharacterMerit(state, player.id);
    const locTrBeforeRelief = loc.treasury;
    const relief = sponsorPublicReliefOrFeast(state, player.id, loc.id, 2);
    expect(relief.ok).toBe(true);
    expect(relief.cost).toBe(950);
    expect(relief.prestigeGain).toBeGreaterThan(0);
    expect(player.fame).toBe(fameBefore + relief.prestigeGain!);
    expect(loc.order).toBe(70);
    expect(loc.prosperity).toBe(59);
    expect(loc.treasury).toBe(locTrBeforeRelief + Math.round(950 * 0.35));
    if (player.orgId) {
      expect(getCharacterMerit(state, player.id)).toBeGreaterThan(meritBefore);
    }
    // Same season repeat blocked
    expect(sponsorPublicReliefOrFeast(state, player.id, loc.id, 1).reasonKey).toBe(
      "sim:economy.reliefAlreadyThisSeason"
    );

    // --- 4. Regional Intel Network illuminates all region cities in getVisibleMarketLocationIds ---
    player.arts.commerce = 1;
    player.rank = 1;
    // Find a distant location whose region has cities not currently visible
    const initialVisible = new Set(getVisibleMarketLocationIds(state, player.id));
    const hiddenLoc = Object.values(state.locations).find((l) => !initialVisible.has(l.id));
    expect(hiddenLoc).toBeDefined();

    const wealthBeforeIntel = player.wealth;
    const intel = establishRegionalIntelNetwork(state, player.id, hiddenLoc!.id);
    expect(intel.ok).toBe(true);
    expect(intel.cost).toBe(480);
    expect(intel.expiresDay).toBe(state.totalDays + 60);
    expect(player.wealth).toBe(wealthBeforeIntel - 480);

    // Duplicate while active is rejected
    expect(establishRegionalIntelNetwork(state, player.id, hiddenLoc!.id).reasonKey).toBe(
      "sim:economy.intelAlreadyActive"
    );

    // Every location in that region is now visible
    const nextVisible = new Set(getVisibleMarketLocationIds(state, player.id));
    const regionLocs = Object.values(state.locations).filter(
      (l) => l.regionId === hiddenLoc!.regionId
    );
    expect(regionLocs.length).toBeGreaterThan(0);
    for (const rl of regionLocs) {
      expect(nextVisible.has(rl.id)).toBe(true);
    }
  });

  it("enforces delegation positive smoothing, full mission/bounty honor with treasury conservation & Rank >= 2 retainer upkeep", () => {
    const state = makeWorld(41104);
    const player = state.characters[state.playerCharId]!;
    const org = state.organizations[player.orgId!]!;

    // 1. develop_economy stays strictly positive even at low prosperity and tapers near soft cap
    const ownedLoc = Object.values(state.locations).find((l) => l.ownerOrgId === org.id)!;
    player.rank = 2;
    ownedLoc.prosperity = 10;
    ownedLoc.treasury = 500;
    issueDelegationPolicy(state, ownedLoc.id, "develop_economy", player.id);
    executeMonthlyDelegations(state);
    const lowCapGain = ownedLoc.treasury - 500;
    expect(lowCapGain).toBeGreaterThan(0);

    ownedLoc.treasury = 48_000;
    executeMonthlyDelegations(state);
    const nearCapGain = ownedLoc.treasury - 48_000;
    expect(nearCapGain).toBeGreaterThan(0);
    expect(nearCapGain).toBeLessThan(lowCapGain);

    // 2. Council mission pays 100% rewardSilver while deducting 65% from org.treasury
    org.treasury = 5000;
    const council = openCouncil(state, player.id, new DeterministicRNG(41104));
    expect(council.ok).toBe(true);
    const mission = council.session!.missions[0]!;
    acceptCouncilMission(state, mission.id, player.id);
    const pWealthBefore = player.wealth;
    const orgTrBefore = org.treasury;
    const comp = completeCouncilMission(state, player.id, mission.id, { force: true });
    expect(comp.ok).toBe(true);
    expect(player.wealth).toBe(pWealthBefore + mission.rewardSilver);
    expect(org.treasury).toBe(
      orgTrBefore - Math.round(mission.rewardSilver * getBalanceConfig(state).economy.macro.missionTreasuryDrawShare)
    );

    // 3. Outlaw bounty pays 100% rewardSilver, confiscates 30% of target wealth into outlaw org treasury, and applies 90-day target cooldown
    const outlawState = makeWorld(41105, "char_ye_wuying");
    const outlaw = outlawState.characters["char_ye_wuying"]!;
    const outlawOrg = outlawState.organizations[outlaw.orgId!]!;
    outlawOrg.treasury = 1200;
    refreshMonthlyBountyContracts(outlawState, new DeterministicRNG(41105));
    const bounty = outlawState.bountyContracts![0]!;
    acceptBountyContract(outlawState, bounty.id, outlaw.id);

    const target = outlawState.characters[bounty.targetCharId]!;
    target.wealth = 3000;
    const outlawWealthBefore = outlaw.wealth;
    const outlawOrgBefore = outlawOrg.treasury;
    const settledBounty = settleBountyContractsForDefeatedTarget(outlawState, outlaw.id, [target.id]);
    expect(settledBounty.settledCount).toBe(1);
    expect(outlaw.wealth).toBe(outlawWealthBefore + bounty.rewardSilver);
    // 30% of 3000 = 900 confiscated into outlawOrg (minus 65% issuer share if same org) -> net positive treasury growth!
    expect(outlawOrg.treasury).toBeGreaterThan(outlawOrgBefore);
    expect(target.wealth).toBeLessThan(3000);

    // Target should not be re-selected on next refresh within 90 days
    outlawState.bountyContracts = [];
    refreshMonthlyBountyContracts(outlawState, new DeterministicRNG(41106));
    expect(
      (outlawState.bountyContracts ?? []).some((b) => b.targetCharId === target.id)
    ).toBe(false);

    // 4. Monthly personal retainer upkeep: R1 pays 0, R2 pays 85 with health perk, broke R2 never goes negative
    const upkeepState = makeWorld(41107);
    const hero = upkeepState.characters[upkeepState.playerCharId]!;
    hero.rank = 2;
    hero.wealth = 1000;
    hero.health = 70;
    hero.orgId = null; // isolate from stipend
    applyMonthlyEconomyAndUpkeep(upkeepState);
    expect(hero.wealth).toBe(1000 - 85);
    expect(hero.health).toBe(78);

    hero.wealth = 20; // below 85 -> skipped, never negative
    applyMonthlyEconomyAndUpkeep(upkeepState);
    expect(hero.wealth).toBe(20);
  });

  it("keeps 60-month headless macro inflation within [1.25x, 2.35x], org Gini within [0.22, 0.48] with zero bankruptcies, and char Gini <= 0.50", () => {
    const seeds = [41201, 41202];
    const hooks: SimHooks = {
      onDayTick: (st) => runDailyAiTick(st),
      onMonthTick: (st) => runMonthlyAiTick(st),
    };

    for (const seed of seeds) {
      const state = makeWorld(seed);
      const totalSilver = (s: WorldState) => {
        const locs = Object.values(s.locations).reduce((a, l) => a + l.treasury, 0);
        const orgs = Object.values(s.organizations).reduce((a, o) => a + o.treasury, 0);
        const chars = Object.values(s.characters)
          .filter((c) => c.alive)
          .reduce((a, c) => a + c.wealth, 0);
        return locs + orgs + chars;
      };

      const m0Silver = totalSilver(state);
      for (let d = 0; d < 1800; d += 1) {
        state.pendingEvent = null;
        state.pendingInterception = null;
        state.pendingCouncil = false;
        state.pendingDefenseBattle = null;
        tickDay(state, hooks);
      }
      const m60Silver = totalSilver(state);
      const inflationMult = m60Silver / Math.max(1, m0Silver);

      const activeOrgs = Object.values(state.organizations).filter(
        (o) => o.leaderId || Object.values(state.locations).some((l) => l.ownerOrgId === o.id)
      );
      const orgTreasuries = activeOrgs.map((o) => o.treasury);
      const charWealths = Object.values(state.characters)
        .filter((c) => c.alive)
        .map((c) => c.wealth);

      const orgGini = computeGini(orgTreasuries);
      const charGini = computeGini(charWealths);
      const minOrgTreasury = Math.min(...orgTreasuries);

      expect(inflationMult).toBeGreaterThanOrEqual(1.25);
      expect(inflationMult).toBeLessThanOrEqual(2.35);
      expect(orgGini).toBeGreaterThanOrEqual(0.22);
      expect(orgGini).toBeLessThanOrEqual(0.48);
      expect(charGini).toBeLessThanOrEqual(0.5);
      expect(minOrgTreasury).toBeGreaterThanOrEqual(1500);
    }
  }, 20_000);

  it("caps greedy 12-month merchant caravan arbitrage bot below 14,000 silver with zero lost caravans", () => {
    const state = makeWorld(41205, "char_tang_jingzhi");
    recalculateMarketPrices(state);
    const merchant = state.characters[state.playerCharId]!;
    merchant.rank = 1;
    merchant.wealth = 1200;
    const hooks: SimHooks = {
      onDayTick: (st) => runDailyAiTick(st),
      onMonthTick: (st) => runMonthlyAiTick(st),
    };

    let dispatched = 0;
    const completedStart = state.statsCounters.caravansCompleted;
    const allLocs = Object.values(state.locations);

    for (let day = 0; day < 360; day += 1) {
      state.pendingEvent = null;
      state.pendingInterception = null;
      state.pendingCouncil = false;
      state.pendingDefenseBattle = null;

      // Greedy bot tries to dispatch best available caravan whenever slot is open
      const activeOwned = Object.values(state.squads).filter(
        (sq) => sq.id !== state.playerSquadId && sq.kind === "caravan" && sq.ownerCharId === merchant.id
      ).length;
      if (activeOwned < getMaxActiveCaravans(state, merchant.id) && merchant.wealth >= 300) {
        const orig = state.locations[merchant.locationId];
        if (orig && orig.specialtyGoods.length > 0) {
          let bestDestId = "";
          let bestGoodId = "";
          let bestQty = 0;
          let bestProfit = 0;
          for (const gId of orig.specialtyGoods) {
            const stock = orig.marketStock[gId] ?? 0;
            if (stock < 4) continue;
            const qty = Math.min(12, stock);
            for (const cand of allLocs) {
              if (cand.id === orig.id) continue;
              const est = calculateTradeProfit(state, orig.id, cand.id, gId, qty, merchant.id);
              if (est.routeExists && est.totalCost <= merchant.wealth && est.netProfit > bestProfit) {
                bestProfit = est.netProfit;
                bestDestId = cand.id;
                bestGoodId = gId;
                bestQty = qty;
              }
            }
          }
          if (bestDestId && bestGoodId && bestQty > 0) {
            const res = dispatchCaravanSquad(state, merchant.id, orig.id, bestDestId, {
              [bestGoodId]: bestQty,
            });
            if (res.ok) dispatched += 1;
          }
        }
      }

      tickDay(state, hooks);
    }

    const stillInTransit = Object.values(state.squads).filter(
      (sq) => sq.id !== state.playerSquadId && sq.kind === "caravan" && sq.ownerCharId === merchant.id
    ).length;
    const settledPlayerOrAi = state.statsCounters.caravansCompleted - completedStart;
    expect(dispatched).toBeGreaterThan(0);
    expect(settledPlayerOrAi + stillInTransit).toBeGreaterThanOrEqual(dispatched);
    // Eliminates the v0.40.0 63,498 silver 12-month runaway arbitrage exploit
    expect(merchant.wealth).toBeLessThanOrEqual(14_000);
  });
});
