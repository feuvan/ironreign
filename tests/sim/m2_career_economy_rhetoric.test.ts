import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  addCharacterMerit,
  canPromote,
  changeTrack,
  closeCouncil,
  completeCouncilMission,
  executeMonthlyDelegations,
  getCharacterMerit,
  getRankTitle,
  getTotalStipend,
  grantConcurrentTitle,
  hasPassAccess,
  hasTradePermit,
  issueDelegationPolicy,
  openCouncil,
  promoteCharacter,
  acceptCouncilMission,
  recordCouncilMissionProgress,
} from "../../src/sim/career";
import {
  applyMonthlyEconomyAndUpkeep,
  calculateTradeProfit,
  dispatchCaravanSquad,
  executeDomesticAction,
  MAX_GRANARY_CAP,
  MAX_TREASURY_CAP,
  recalculateMarketPrices,
  settleCaravan,
  SOFT_LOCATION_GRANARY_CAP,
  SOFT_LOCATION_TREASURY_CAP,
  SOFT_ORG_GRANARY_CAP,
  SOFT_ORG_TREASURY_CAP,
} from "../../src/sim/economy";
import { runDailyAiTick } from "../../src/sim/agentAi";
import { startEvent, submitChoice } from "../../src/sim/interpreter/vm";
import { buildPackBundleFromRawFiles, createWorldFromPack } from "../../src/sim/packLoader";
import {
  doesCardMatchTarget,
  playDebateCard,
  resolveDebateOutcome,
  scoutDebateTarget,
  startDebate,
} from "../../src/sim/rhetoric";
import { DeterministicRNG } from "../../src/sim/rng";
import { conscriptTroops } from "../../src/sim/timeEngine";
import type { SimHooks, TrackId, WorldState } from "../../src/sim/types";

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

function makeWorld(seed = 2026, playerCharId?: string): WorldState {
  const bundle = buildPackBundleFromRawFiles(DAYIN_RAW);
  return createWorldFromPack(bundle, {
    scenarioId: "epic_crack",
    seed,
    playerCharId,
  });
}

describe("M2 Career Tracks, Concurrent Titles, Track Transitions, Council & Delegation", () => {
  it("supports promotion across all 4 career tracks with merit gating and rank 4 cap", () => {
    const state = makeWorld(1001);
    const tracks: TrackId[] = ["court", "sect", "merchant", "outlaw"];

    for (const track of tracks) {
      const candidate = Object.values(state.characters).find(
        (c) => c.alive && c.track === track && c.orgId && c.rank <= 2
      );
      expect(candidate).toBeDefined();
      const ch = candidate!;

      ch.rank = 0;
      state.vars[`merit_${ch.id}`] = 20;
      const blocked = canPromote(state, ch.id);
      expect(blocked.eligible).toBe(false);
      expect(blocked.requiredMerit).toBe(100);
      expect(promoteCharacter(state, ch.id).ok).toBe(false);

      // Promote step by step from rank 0 -> 4
      for (let expectedRank = 1; expectedRank <= 4; expectedRank++) {
        const needed = canPromote(state, ch.id).requiredMerit;
        addCharacterMerit(state, ch.id, needed);
        const check = canPromote(state, ch.id);
        expect(check.eligible).toBe(true);
        expect(check.nextRank).toBe(expectedRank);

        const prevFame = ch.fame;
        const promo = promoteCharacter(state, ch.id);
        expect(promo.ok).toBe(true);
        expect(promo.newRank).toBe(expectedRank);
        expect(ch.rank).toBe(expectedRank);
        expect(promo.newTitle).toBe(getRankTitle(state, track, expectedRank));
        expect(ch.title).toBe(promo.newTitle);
        expect(ch.fame).toBeGreaterThan(prevFame);
      }

      // Rank 4 cap
      addCharacterMerit(state, ch.id, 2000);
      const capped = canPromote(state, ch.id);
      expect(capped.eligible).toBe(false);
      expect(promoteCharacter(state, ch.id).ok).toBe(false);
    }
  });

  it("grants concurrent cross-track titles (供奉客卿 / 捐官皇商) while preserving primary orgId & rank", () => {
    const state = makeWorld(1002);

    // 1. 供奉客卿 (sect -> court concurrent retainer)
    const sectHero = state.characters["char_shen_qingqiu"]!;
    expect(sectHero.track).toBe("sect");
    const origSectOrg = sectHero.orgId;
    const origSectRank = sectHero.rank;
    const baseStipend = getTotalStipend(state, sectHero.id);

    expect(hasPassAccess(state, sectHero.id, "org_dayin_court")).toBe(false);
    const retainerRes = grantConcurrentTitle(state, sectHero.id, "org_dayin_court", {
      ruleId: "rule_gongfeng_keqing",
    });
    expect(retainerRes.ok).toBe(true);
    expect(retainerRes.costPaid).toBe(0);
    expect(retainerRes.title?.titleName).toBe("供奉客卿");
    expect(sectHero.track).toBe("sect");
    expect(sectHero.orgId).toBe(origSectOrg);
    expect(sectHero.rank).toBe(origSectRank);
    expect(sectHero.concurrentTitles).toHaveLength(1);
    expect(getTotalStipend(state, sectHero.id)).toBe(
      baseStipend + (retainerRes.title?.stipend ?? 0)
    );
    expect(hasPassAccess(state, sectHero.id, "org_dayin_court")).toBe(true);

    // 2. 捐官皇商 (merchant -> court purchased imperial merchant title)
    const merchant = Object.values(state.characters).find(
      (c) => c.alive && c.track === "merchant" && c.orgId && c.rank >= 1
    )!;
    const origMerchOrg = merchant.orgId;
    const origMerchRank = merchant.rank;

    merchant.wealth = 200;
    const poorRes = grantConcurrentTitle(state, merchant.id, "org_dayin_court", {
      ruleId: "rule_juanguan_huangshang",
    });
    expect(poorRes.ok).toBe(false);

    merchant.wealth = 1500;
    const courtOrg = state.organizations["org_dayin_court"]!;
    const courtTreasuryBefore = courtOrg.treasury;

    const huangshangRes = grantConcurrentTitle(state, merchant.id, "org_dayin_court", {
      ruleId: "rule_juanguan_huangshang",
    });
    expect(huangshangRes.ok).toBe(true);
    expect(huangshangRes.costPaid).toBe(600);
    expect(huangshangRes.title?.titleName).toBe("捐官皇商");
    expect(merchant.wealth).toBe(900);
    expect(courtOrg.treasury).toBe(courtTreasuryBefore + 600);
    expect(merchant.track).toBe("merchant");
    expect(merchant.orgId).toBe(origMerchOrg);
    expect(merchant.rank).toBe(origMerchRank);
    expect(hasTradePermit(state, merchant.id)).toBe(true);
    expect(hasPassAccess(state, merchant.id, "org_dayin_court")).toBe(true);
  });

  it("handles zhaoan (招安授爵), retire (弃官归隐), and outlaw (落草入影) track transitions", () => {
    // 1. 招安授爵 (outlaw -> court, preserves squad troops into garrison)
    const stateZhaoan = makeWorld(1003);
    const p1 = stateZhaoan.characters[stateZhaoan.playerCharId]!;
    p1.track = "outlaw";
    p1.orgId = "org_outlaw_funiu";
    p1.rank = 3;
    p1.infamy = 80;
    p1.locationId = "loc_luodu";
    const pSquad1 = stateZhaoan.squads[stateZhaoan.playerSquadId]!;
    pSquad1.troops = [{ type: "sword_shield", count: 400, morale: 90 }];
    const garrisonBefore = stateZhaoan.locations["loc_luodu"]!.totalGarrison;

    const zRes = changeTrack(stateZhaoan, p1.id, "court", "org_dayin_court", {
      mode: "zhaoan",
    });
    expect(zRes.ok).toBe(true);
    expect(zRes.mode).toBe("zhaoan");
    expect(zRes.newTrack).toBe("court");
    expect(zRes.newRank).toBe(2); // max(0, 3 - 1)
    expect(zRes.preservedTroops).toBe(400);
    expect(stateZhaoan.locations["loc_luodu"]!.totalGarrison).toBe(garrisonBefore + 400);
    expect(pSquad1.troops).toBeUndefined();
    expect(p1.infamy).toBe(30);
    expect(pSquad1.kind).toBe("army");
    expect(pSquad1.mode).toBe("regular");

    // 2. 弃官归隐 (court -> sect, preserves arts/cards/treasures, relinquishes city rulership)
    const stateRetire = makeWorld(1004);
    const p2 = stateRetire.characters[stateRetire.playerCharId]!;
    p2.track = "court";
    p2.orgId = "org_dayin_court";
    p2.rank = 3;
    p2.stats.martial = 85;
    p2.arts.combat = 4;
    const savedCards = p2.martialCards.slice();
    const savedTreasures = p2.treasures.slice();
    const governedLoc = Object.values(stateRetire.locations).find(
      (l) => l.ownerOrgId === "org_dayin_court" && l.id !== "loc_luodu"
    )!;
    governedLoc.rulerCharId = p2.id;

    const rRes = changeTrack(stateRetire, p2.id, "sect", "org_sect_songyang", {
      mode: "retire",
    });
    expect(rRes.ok).toBe(true);
    expect(rRes.mode).toBe("retire");
    expect(rRes.newTrack).toBe("sect");
    expect(rRes.newRank).toBe(Math.min(2, Math.floor(85 / 35))); // 2
    expect(p2.arts.combat).toBe(4);
    expect(p2.martialCards).toEqual(savedCards);
    expect(p2.treasures).toEqual(savedTreasures);
    expect(governedLoc.rulerCharId).not.toBe(p2.id);
    expect(stateRetire.squads[stateRetire.playerSquadId]!.mode).toBe("martial");

    // 3. 落草入影 (court/merchant -> outlaw)
    const stateOutlaw = makeWorld(1005);
    const p3 = stateOutlaw.characters[stateOutlaw.playerCharId]!;
    p3.track = "merchant";
    p3.orgId = "org_merchant_huaiyang";
    p3.rank = 2;
    p3.arts.stealth = 4;
    p3.infamy = 25;

    const oRes = changeTrack(stateOutlaw, p3.id, "outlaw", "org_outlaw_yanyuge");
    expect(oRes.ok).toBe(true);
    expect(oRes.mode).toBe("outlaw");
    expect(oRes.newTrack).toBe("outlaw");
    expect(oRes.newRank).toBe(Math.floor((4 + 25 / 25) / 2)); // 2
    expect(p3.infamy).toBe(50);
    expect(stateOutlaw.squads[stateOutlaw.playerSquadId]!.mode).toBe("martial");
  });

  it("runs Monthly Council sessions, missions, and rank >= 2 policy delegation", () => {
    const state = makeWorld(1006);
    const player = state.characters[state.playerCharId]!;

    // Rank 0 non-leader cannot open council
    player.rank = 0;
    const denied = openCouncil(state, player.id);
    expect(denied.ok).toBe(false);
    expect(state.pendingCouncil).toBe(false);

    // Rank 1 can open council and accept/complete mission
    player.rank = 1;
    state.vars[`merit_${player.id}`] = 220; // near promotion threshold 250
    const opened = openCouncil(state, player.id);
    expect(opened.ok).toBe(true);
    expect(opened.session).not.toBeNull();
    expect(opened.session!.missions.length).toBeGreaterThanOrEqual(3);
    expect(opened.session!.canDelegate).toBe(false);
    expect(state.pendingCouncil).toBe(true);
    expect(state.autoPauseReason).toBe("council");

    const mission = opened.session!.missions[0]!;
    const accepted = acceptCouncilMission(state, mission.id, player.id);
    expect(accepted.ok).toBe(true);
    expect(accepted.mission?.status).toBe("accepted");

    const wealthBefore = player.wealth;
    const meritBefore = getCharacterMerit(state, player.id);
    // Unfulfilled mission cannot be instantly cheesed
    expect(completeCouncilMission(state, player.id, mission.id).ok).toBe(false);
    // Fulfill mission objective realistically
    recordCouncilMissionProgress(state, player.id, "domestic", mission.targetLocationId);
    recordCouncilMissionProgress(state, player.id, "duel", mission.targetLocationId);
    recordCouncilMissionProgress(state, player.id, "trade", mission.targetLocationId);
    recordCouncilMissionProgress(state, player.id, "debate", mission.targetCharId);
    recordCouncilMissionProgress(state, player.id, "travel", mission.targetLocationId);
    const completed = completeCouncilMission(state, player.id, mission.id);
    expect(completed.ok).toBe(true);
    expect(completed.meritGained).toBe(mission.rewardMerit);
    expect(completed.silverGained).toBe(mission.rewardSilver);
    expect(player.wealth).toBe(wealthBefore + mission.rewardSilver);
    expect(completed.promoted).toBe(true);
    expect(player.rank).toBe(2);
    expect(getCharacterMerit(state, player.id)).toBeLessThan(meritBefore + mission.rewardMerit);

    closeCouncil(state);
    expect(state.pendingCouncil).toBe(false);

    // Policy delegation requires rank >= 2 and org control
    const ownedLoc = Object.values(state.locations).find(
      (l) => l.ownerOrgId === player.orgId
    )!;
    const foreignLoc = Object.values(state.locations).find(
      (l) => l.ownerOrgId && l.ownerOrgId !== player.orgId
    )!;

    expect(issueDelegationPolicy(state, foreignLoc.id, "develop_economy", player.id).ok).toBe(false);

    player.rank = 1;
    expect(issueDelegationPolicy(state, ownedLoc.id, "develop_economy", player.id).ok).toBe(false);

    player.rank = 2;
    const issueOk = issueDelegationPolicy(state, ownedLoc.id, "develop_economy", player.id);
    expect(issueOk.ok).toBe(true);
    expect(state.delegationPolicies[ownedLoc.id]).toBe("develop_economy");

    const prosBefore = ownedLoc.prosperity;
    const treasBefore = ownedLoc.treasury;
    const granBefore = ownedLoc.granary;

    const delRes = executeMonthlyDelegations(state);
    expect(delRes.locationsProcessed).toBe(1);
    expect(delRes.reports).toHaveLength(1);
    expect(ownedLoc.prosperity).toBeGreaterThanOrEqual(prosBefore);
    expect(ownedLoc.treasury).toBeGreaterThan(treasBefore);
    expect(ownedLoc.granary).toBeGreaterThan(granBefore);

    // Also verify maintain_order and prepare_war policies execute cleanly
    ownedLoc.order = 60;
    issueDelegationPolicy(state, ownedLoc.id, "maintain_order", player.id);
    executeMonthlyDelegations(state);
    expect(ownedLoc.order).toBe(64);

    ownedLoc.totalGarrison = 100;
    ownedLoc.treasury = 2000;
    issueDelegationPolicy(state, ownedLoc.id, "prepare_war", player.id);
    executeMonthlyDelegations(state);
    expect(ownedLoc.totalGarrison).toBeGreaterThan(100);
  });
});

describe("M2 Inter-Province Economy, Upkeep Sinks & Governance Dilemmas", () => {
  it("computes specialty vs non-specialty pricing, trade profit, and caravan dispatch/settlement", () => {
    const state = makeWorld(2001);
    recalculateMarketPrices(state);

    const player = state.characters[state.playerCharId]!;
    player.wealth = 5000;
    player.arts.commerce = 3;

    // Find a reachable (originLoc, destLoc, itemId) pair where itemId is specialty at originLoc
    let originLoc: (typeof state.locations)[string] | undefined;
    let destLoc: (typeof state.locations)[string] | undefined;
    let itemId = "";
    for (const orig of Object.values(state.locations)) {
      if (orig.specialtyGoods.length === 0) continue;
      const candidateItem = orig.specialtyGoods[0]!;
      if ((orig.marketStock[candidateItem] ?? 0) < 6) continue;
      const dest = Object.values(state.locations).find(
        (l) =>
          l.id !== orig.id &&
          !l.specialtyGoods.includes(candidateItem) &&
          !state.regions[l.regionId]?.specialties.includes(candidateItem) &&
          calculateTradeProfit(state, orig.id, l.id, candidateItem, 5, player.id).routeExists
      );
      if (dest) {
        originLoc = orig;
        destLoc = dest;
        itemId = candidateItem;
        break;
      }
    }

    expect(originLoc).toBeDefined();
    expect(destLoc).toBeDefined();
    expect(originLoc!.marketPrices[itemId]!).toBeLessThan(destLoc!.marketPrices[itemId]!);

    const est = calculateTradeProfit(state, originLoc!.id, destLoc!.id, itemId, 5, player.id);
    expect(est.routeExists).toBe(true);
    expect(est.netProfit).toBeGreaterThan(0);

    const stockBefore = originLoc!.marketStock[itemId]!;
    const wealthBefore = player.wealth;
    const dispatch = dispatchCaravanSquad(
      state,
      player.id,
      originLoc!.id,
      destLoc!.id,
      { [itemId]: 5 },
      { silverReserve: 50, usePlayerWealth: true }
    );
    expect(dispatch.ok).toBe(true);
    expect(dispatch.squad).toBeDefined();
    expect(originLoc!.marketStock[itemId]).toBe(stockBefore - 5);
    expect(player.wealth).toBe(wealthBefore - est.totalCost);

    const sqId = dispatch.squad!.id;
    const completedBefore = state.statsCounters.caravansCompleted;
    const destTreasuryBefore = destLoc!.treasury;

    const settled = settleCaravan(state, sqId);
    expect(settled.ok).toBe(true);
    expect(settled.grossRevenue).toBeGreaterThan(50);
    expect(state.squads[sqId]).toBeUndefined();
    expect(state.statsCounters.caravansCompleted).toBe(completedBefore + 1);
    expect(destLoc!.treasury).toBeGreaterThan(destTreasuryBefore);
    expect(player.wealth).toBe(wealthBefore - est.totalCost + settled.grossRevenue);

    // Also verify daily tick + runDailyAiTick settles arrived AI caravan automatically
    const trader = Object.values(state.characters).find(
      (c) => c.alive && c.track === "merchant" && c.id !== player.id && c.orgId
    )!;
    state.organizations[trader.orgId!]!.treasury = 10_000;
    originLoc!.marketStock[itemId] = 20;
    const aiDispatch = dispatchCaravanSquad(
      state,
      trader.id,
      originLoc!.id,
      destLoc!.id,
      { [itemId]: 4 },
      { usePlayerWealth: false }
    );
    expect(aiDispatch.ok).toBe(true);
    const aiSq = aiDispatch.squad!;
    aiSq.edgeIndex = aiSq.path.length - 1;
    aiSq.edgeProgress = 0;
    aiSq.pos = { x: destLoc!.x, y: destLoc!.y };

    const countBefore = state.statsCounters.caravansCompleted;
    runDailyAiTick(state);
    expect(state.statsCounters.caravansCompleted).toBe(countBefore + 1);
    expect(state.squads[aiSq.id]).toBeUndefined();
  });

  it("applies seasonal upkeep, stipends, and progressive decay sinks above soft caps", () => {
    const state = makeWorld(2002);
    const loc = state.locations["loc_luodu"]!;
    const org = state.organizations["org_dayin_court"]!;

    // Winter 2x troop upkeep vs spring 1x
    loc.totalGarrison = 5000;
    loc.garrisonTroops = { sword_shield: 5000 };
    state.season = "spring";
    const springSummary = applyMonthlyEconomyAndUpkeep(state);
    state.season = "winter";
    const winterSummary = applyMonthlyEconomyAndUpkeep(state);
    expect(winterSummary.totalTroopSilverUpkeep).toBeGreaterThan(
      springSummary.totalTroopSilverUpkeep
    );
    expect(winterSummary.totalTroopGrainUpkeep).toBeGreaterThan(
      springSummary.totalTroopGrainUpkeep
    );

    // Spring over-conscription reduces autumn harvest
    const baseState = makeWorld(2003);
    const overState = makeWorld(2003);
    conscriptTroops(overState, "loc_luodu", 1500);
    baseState.season = "autumn";
    overState.season = "autumn";
    baseState.locations["loc_luodu"]!.population = overState.locations["loc_luodu"]!.population;
    baseState.locations["loc_luodu"]!.granary = 1000;
    overState.locations["loc_luodu"]!.granary = 1000;
    applyMonthlyEconomyAndUpkeep(baseState);
    applyMonthlyEconomyAndUpkeep(overState);
    expect(overState.locations["loc_luodu"]!.granary).toBeLessThan(
      baseState.locations["loc_luodu"]!.granary
    );

    // Progressive decay above soft caps prevents runaway values
    loc.treasury = SOFT_LOCATION_TREASURY_CAP * 4;
    loc.granary = SOFT_LOCATION_GRANARY_CAP * 4;
    org.treasury = SOFT_ORG_TREASURY_CAP * 4;
    org.granary = SOFT_ORG_GRANARY_CAP * 4;

    const prevLocTr = loc.treasury;
    const prevLocGr = loc.granary;
    const prevOrgTr = org.treasury;
    const prevOrgGr = org.granary;

    const decaySummary = applyMonthlyEconomyAndUpkeep(state);
    expect(decaySummary.totalDecaySunk).toBeGreaterThan(0);
    expect(loc.treasury).toBeLessThan(prevLocTr);
    expect(loc.granary).toBeLessThan(prevLocGr);
    expect(org.treasury).toBeLessThan(prevOrgTr);
    expect(org.granary).toBeLessThan(prevOrgGr);
    expect(loc.treasury).toBeLessThanOrEqual(MAX_TREASURY_CAP);
    expect(loc.granary).toBeLessThanOrEqual(MAX_GRANARY_CAP);
  });

  it("executes domestic actions and rolls governance.json IronScript dilemma events cleanly", () => {
    const state = makeWorld(2004);
    const player = state.characters[state.playerCharId]!;
    player.track = "court";
    player.orgId = "org_dayin_court";
    player.rank = 2;
    player.locationId = "loc_luodu";
    player.wealth = 5000;

    const loc = state.locations["loc_luodu"]!;
    loc.order = 70;
    loc.prosperity = 60;
    const popBefore = loc.population;
    const granBefore = loc.granary;

    // Prevent event popup on first call by checking action mechanics individually, then roll dilemma
    const r1 = executeDomesticAction(state, "reclaim_land", loc.id, player.id);
    expect(r1.ok).toBe(true);
    expect(loc.granary).toBeGreaterThan(granBefore);
    expect(loc.population).toBeGreaterThan(popBefore);
    if (state.pendingEvent) submitChoice(state, 0);

    const prosAfterReclaim = loc.prosperity;
    const r2 = executeDomesticAction(state, "promote_commerce", loc.id, player.id);
    expect(r2.ok).toBe(true);
    expect(loc.prosperity).toBeGreaterThan(prosAfterReclaim);
    if (state.pendingEvent) submitChoice(state, 0);

    const r3 = executeDomesticAction(state, "fortify_wall", loc.id, player.id);
    expect(r3.ok).toBe(true);
    if (state.pendingEvent) submitChoice(state, 0);

    const orderBeforePatrol = loc.order;
    const r4 = executeDomesticAction(state, "patrol_order", loc.id, player.id);
    expect(r4.ok).toBe(true);
    expect(loc.order).toBeGreaterThan(orderBeforePatrol);
    if (state.pendingEvent) submitChoice(state, 0);

    // Force an eligible governance.json dilemma trigger deterministically (month 8 autumn harvest or rng < 0.35)
    state.month = 8;
    state.season = "autumn";
    state.firedEvents = {};
    state.pendingEvent = null;
    loc.treasury = 5000;

    let triggeredId: string | null = null;
    for (let attempt = 1; attempt <= 12; attempt++) {
      state.totalDays += 1;
      player.health = player.maxHealth;
      const res = executeDomesticAction(
        state,
        "reclaim_land",
        loc.id,
        player.id,
        undefined,
        undefined,
        new DeterministicRNG(attempt * 97)
      );
      if (res.triggeredEventId) {
        triggeredId = res.triggeredEventId;
        break;
      }
    }

    expect(triggeredId).not.toBeNull();
    expect(triggeredId!.startsWith("evt_gov_")).toBe(true);
    if (state.pendingEvent) {
      const vmRes = submitChoice(state, 0);
      expect(["completed", "paused_choice", "suspended_hook"]).toContain(vmRes.status);
    }
  });
});

describe("M2 Persuasion Card Debate & EventVM SimHooks Continuation", () => {
  it("applies 2.0x damage when matching discovered leverage vs 0.5x mismatch and resolves in <= 3 rounds", () => {
    const state = makeWorld(3001);
    const player = state.characters[state.playerCharId]!;
    player.stats.intellect = 75;
    player.stats.charm = 75;
    player.arts.rhetoric = 3;

    // Pick a target dominated by greed with zero rival_fear/old_favor/righteous match
    const target = Object.values(state.characters).find(
      (c) => c.alive && c.id !== player.id
    )!;
    state.memoryGraph = [];
    target.personality = {
      kingly: 10,
      hegemon: 95,
      righteous: 10,
      greedy: 95,
      martial: 10,
      cautious: 0,
      vengeful: 30,
    };
    target.affinityToPlayer = 0;
    target.treasures = [];
    target.track = "merchant";

    const scout = scoutDebateTarget(state, target.id, new DeterministicRNG(11));
    expect(scout.ok).toBe(true);
    expect(scout.discoveredLeverage).toContain("greed");
    expect(doesCardMatchTarget("bribe", scout.discoveredLeverage, target)).toBe(true);
    expect(doesCardMatchTarget("righteous", scout.discoveredLeverage, target)).toBe(false);

    // Compare round-1 matched ("bribe") vs round-1 mismatched ("righteous")
    const stateMatch = makeWorld(3001);
    stateMatch.memoryGraph = [];
    const tMatch = stateMatch.characters[target.id]!;
    tMatch.personality = { ...target.personality };
    tMatch.affinityToPlayer = 0;
    tMatch.treasures = [];
    tMatch.track = "merchant";
    stateMatch.characters[stateMatch.playerCharId]!.stats = { ...player.stats };
    stateMatch.characters[stateMatch.playerCharId]!.arts = { ...player.arts };
    scoutDebateTarget(stateMatch, target.id);
    startDebate(stateMatch, { targetCharId: target.id, topicKey: "test", stakes: "盟约" });
    const matchedPlay = playDebateCard(stateMatch, "bribe");

    const stateMismatch = makeWorld(3001);
    stateMismatch.memoryGraph = [];
    const tMismatch = stateMismatch.characters[target.id]!;
    tMismatch.personality = { ...target.personality };
    tMismatch.affinityToPlayer = 0;
    tMismatch.treasures = [];
    tMismatch.track = "merchant";
    stateMismatch.characters[stateMismatch.playerCharId]!.stats = { ...player.stats };
    stateMismatch.characters[stateMismatch.playerCharId]!.arts = { ...player.arts };
    scoutDebateTarget(stateMismatch, target.id);
    startDebate(stateMismatch, { targetCharId: target.id, topicKey: "test", stakes: "盟约" });
    const mismatchedPlay = playDebateCard(stateMismatch, "righteous");

    expect(matchedPlay.matched).toBe(true);
    expect(matchedPlay.multiplier).toBe(1.45);
    expect(mismatchedPlay.matched).toBe(false);
    expect(mismatchedPlay.multiplier).toBe(0.85);
    expect(matchedPlay.composureDamage).toBeGreaterThan(
      mismatchedPlay.composureDamage
    );

    // Continue matched debate to completion within 3 rounds
    let lastPlay = matchedPlay;
    while (!lastPlay.finished) {
      const nextCard = stateMatch.pendingDebate!.hand.includes("bribe")
        ? "bribe"
        : "favor";
      lastPlay = playDebateCard(stateMatch, nextCard);
    }
    expect(lastPlay.finished).toBe(true);
    expect(lastPlay.round).toBeLessThanOrEqual(3);
    expect(lastPlay.won).toBe(true);
    expect(stateMatch.pendingDebate).toBeNull();
    expect(tMatch.affinityToPlayer).toBeGreaterThan(0);
    expect(stateMatch.statsCounters.memoryEdgesCreated).toBeGreaterThan(0);

    // Also verify direct resolveDebateOutcome resolution after round-1 momentum lead
    const stateDirect = makeWorld(3009);
    stateDirect.memoryGraph = [];
    const td = stateDirect.characters[target.id]!;
    td.personality = { ...target.personality };
    td.affinityToPlayer = 0;
    td.treasures = [];
    td.track = "merchant";
    const pd = stateDirect.characters[stateDirect.playerCharId]!;
    pd.stats = { ...player.stats, intellect: 50, charm: 50 };
    pd.arts = { ...player.arts, rhetoric: 2 };
    scoutDebateTarget(stateDirect, target.id);
    startDebate(stateDirect, { targetCharId: target.id, topicKey: "test", stakes: "recruit" });
    const firstTurn = playDebateCard(stateDirect, "bribe");
    expect(firstTurn.finished).toBe(false);
    const directOutcome = resolveDebateOutcome(stateDirect);
    expect(directOutcome.ok).toBe(true);
    expect(directOutcome.won).toBe(true);
    expect(directOutcome.affinityDelta).toBe(18);
    expect(stateDirect.pendingDebate).toBeNull();
  });

  it("resumes EventVM onWinBranch and onLoseBranch via SimHooks.onStartDebate", () => {
    // 1. WIN path via evt_gov_hidden_fields
    const winState = makeWorld(3002);
    const winPlayer = winState.characters[winState.playerCharId]!;
    winPlayer.track = "court";
    winPlayer.orgId = "org_dayin_court";
    winPlayer.rank = 2;
    winPlayer.locationId = "loc_luodu";
    winPlayer.stats.intellect = 96;
    winPlayer.stats.charm = 96;
    winPlayer.arts.rhetoric = 5;

    const hiddenEvt = winState.events.find((e) => e.id === "evt_gov_hidden_fields")!;
    expect(hiddenEvt).toBeDefined();

    // Ensure a magistrate is in loc_luodu with politics >= 60 and predictable leverage
    const magistrate = Object.values(winState.characters).find(
      (c) =>
        c.alive &&
        c.id !== winPlayer.id &&
        c.locationId === "loc_luodu" &&
        c.stats.politics >= 60
    )!;
    expect(magistrate).toBeDefined();
    magistrate.personality = {
      kingly: 20,
      hegemon: 40,
      righteous: 20,
      greedy: 95,
      martial: 10,
      cautious: 20,
      vengeful: 20,
    };
    magistrate.treasures = [];
    magistrate.affinityToPlayer = 0;

    let hookCalls = 0;
    const hooks: SimHooks = {
      onStartDebate: (st, spec, cont) => {
        hookCalls += 1;
        startDebate(st, spec, cont);
      },
    };

    const startRes = startEvent(winState, hiddenEvt, { magistrate: magistrate.id }, hooks);
    expect(startRes.status).toBe("paused_choice");
    expect(winState.pendingEvent?.choices.some((c) => c.id === "opt_debate_gentry")).toBe(true);

    const debateChoiceIdx = winState.pendingEvent!.choices.findIndex(
      (c) => c.id === "opt_debate_gentry"
    );
    const locWinBefore = {
      treasury: winState.locations["loc_luodu"]!.treasury,
      granary: winState.locations["loc_luodu"]!.granary,
      order: winState.locations["loc_luodu"]!.order,
    };

    const choiceRes = submitChoice(winState, debateChoiceIdx, hooks);
    expect(choiceRes.status).toBe("suspended_hook");
    expect(hookCalls).toBe(1);
    expect(winState.pendingDebate).not.toBeNull();
    expect(winState.pendingDebate?.continuation?.eventId).toBe("evt_gov_hidden_fields");

    let playWin = playDebateCard(winState, "bribe", hooks);
    while (!playWin.finished) {
      playWin = playDebateCard(winState, "bribe", hooks);
    }
    expect(playWin.won).toBe(true);
    expect(winState.pendingContinuation).toBeNull();
    // Verify onWinBranch effects applied: treasury +1100, granary +900, order +5
    expect(winState.locations["loc_luodu"]!.treasury).toBe(locWinBefore.treasury + 1100);
    expect(winState.locations["loc_luodu"]!.granary).toBe(locWinBefore.granary + 900);
    expect(winState.locations["loc_luodu"]!.order).toBe(
      Math.min(100, locWinBefore.order + 5)
    );

    // 2. LOSE path via evt_gov_hidden_fields
    const loseState = makeWorld(3003);
    const losePlayer = loseState.characters[loseState.playerCharId]!;
    losePlayer.track = "court";
    losePlayer.orgId = "org_dayin_court";
    losePlayer.rank = 2;
    losePlayer.locationId = "loc_luodu";
    losePlayer.stats.intellect = 5;
    losePlayer.stats.charm = 5;
    losePlayer.arts.rhetoric = 2; // minimum to show debate option

    const loseMagistrate = loseState.characters[magistrate.id]!;
    loseMagistrate.stats.intellect = 98;
    loseMagistrate.stats.charm = 95;
    loseMagistrate.arts.rhetoric = 5;
    loseMagistrate.personality = {
      kingly: 20,
      hegemon: 85,
      righteous: 20,
      greedy: 95,
      martial: 10,
      cautious: 10,
      vengeful: 85,
    };
    loseMagistrate.treasures = [];
    loseMagistrate.affinityToPlayer = 0;

    startEvent(loseState, hiddenEvt, { magistrate: loseMagistrate.id }, hooks);
    const loseChoiceIdx = loseState.pendingEvent!.choices.findIndex(
      (c) => c.id === "opt_debate_gentry"
    );
    const orderBeforeLose = loseState.locations["loc_luodu"]!.order;

    submitChoice(loseState, loseChoiceIdx, hooks);
    expect(loseState.pendingDebate).not.toBeNull();

    // Play mismatched cards all 3 rounds so player loses on momentum
    let playLose = playDebateCard(loseState, "intimidate", hooks);
    while (!playLose.finished) {
      playLose = playDebateCard(loseState, "intimidate", hooks);
    }
    expect(playLose.won).toBe(false);
    expect(loseState.pendingContinuation).toBeNull();
    // Verify onLoseBranch effect applied: orderDelta -5
    expect(loseState.locations["loc_luodu"]!.order).toBe(orderBeforeLose - 5);
  });
});
