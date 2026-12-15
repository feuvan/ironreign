import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { evaluateEligibleEvents, startEvent, submitChoice } from "../../src/sim/interpreter/vm";
import { buildPackBundleFromRawFiles, createWorldFromPack } from "../../src/sim/packLoader";
import {
  MissingPackError,
  SaveCorruptedError,
  deserializeSave,
  exportChronicleMarkdown,
  extractSaveSlotMeta,
  restoreWorldFromSave,
  serializeSave,
  validateSaveCompatibility,
} from "../../src/sim/saveLoad";
import {
  advanceDays,
  buyMarketItem,
  checkSquadProximity,
  conscriptTroops,
  getAiExpeditionWeight,
  getArmyUpkeepMultiplier,
  getDaysPerSecond,
  getFireSpreadMultiplier,
  getLocationGazette,
  getMovementSpeedMultiplier,
  getResidentsAtLocation,
  giftResident,
  pathfind,
  resolveInterception,
  restAtHome,
  sellMarketItem,
  startPlayerTravel,
  talkToResident,
  tickDay,
  trainCombat,
  visitBlacksmith,
} from "../../src/sim/timeEngine";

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

function makeFreshWorld(seed = 2026) {
  const bundle = buildPackBundleFromRawFiles(loadDayinRawFiles());
  return createWorldFromPack(bundle, { scenarioId: "epic_crack", seed });
}

describe("M1 Time Engine, Seasonal Rules, Dual Pathfinding, Squads, City Scroll & Save/Load", () => {
  it("handles speed multipliers, 30-day months, 12-month years, and aging", () => {
    expect(getDaysPerSecond("paused")).toBe(0);
    expect(getDaysPerSecond("1x")).toBe(1);
    expect(getDaysPerSecond("2x")).toBe(2);
    expect(getDaysPerSecond("4x")).toBe(4);

    const state = makeFreshWorld(301);
    // Clear events & squads so calendar advances cleanly without modal auto-pauses
    state.events = [];
    state.squads = {};
    const player = state.characters[state.playerCharId]!;
    player.rank = 0;
    const startAge = player.age;

    expect(state.year).toBe(1126);
    expect(state.month).toBe(1);
    expect(state.day).toBe(1);
    expect(state.season).toBe("spring");

    // 29 days -> 1126-01-30
    const adv29 = advanceDays(state, 29);
    expect(adv29).toBe(29);
    expect(state.month).toBe(1);
    expect(state.day).toBe(30);

    // 1 more day -> 1126-02-01 (30 days/month)
    advanceDays(state, 1);
    expect(state.month).toBe(2);
    expect(state.day).toBe(1);

    // Advance remaining 330 days -> 1127-01-01 (12 months/year = 360 days total)
    advanceDays(state, 330);
    expect(state.totalDays).toBe(360);
    expect(state.year).toBe(1127);
    expect(state.month).toBe(1);
    expect(state.day).toBe(1);
    expect(state.season).toBe("spring");
    expect(player.age).toBe(startAge + 1);
  });

  it("enforces all 4 seasonal rules: spring conscription harvest penalty, summer rain, autumn harvest, winter 2x upkeep", () => {
    const baseState = makeFreshWorld(401);
    baseState.events = [];
    baseState.squads = {};
    baseState.characters[baseState.playerCharId]!.rank = 0;

    const conscriptedState = makeFreshWorld(401);
    conscriptedState.events = [];
    conscriptedState.squads = {};
    conscriptedState.characters[conscriptedState.playerCharId]!.rank = 0;

    // 1. Spring: conscript above threshold (500) in loc_luodu (region_zhongzhou)
    const targetLocId = "loc_luodu";
    const loc = conscriptedState.locations[targetLocId]!;
    const recruited = conscriptTroops(conscriptedState, targetLocId, 1500);
    expect(recruited).toBeGreaterThan(500);
    const mod = conscriptedState.autumnHarvestModByRegion[loc.regionId];
    expect(mod).toBeDefined();
    expect(mod!).toBeLessThan(1.0);
    expect(mod!).toBeGreaterThanOrEqual(
      conscriptedState.seasonalParams.spring.minHarvestMultiplier
    );

    // 2. Summer (M4-M6): speed 0.75x & fireSpreadMultiplier 0.25
    advanceDays(baseState, 90); // -> Month 4 Day 1
    advanceDays(conscriptedState, 90);
    expect(baseState.month).toBe(4);
    expect(baseState.season).toBe("summer");
    expect(getMovementSpeedMultiplier(baseState)).toBe(0.75);
    expect(getFireSpreadMultiplier(baseState)).toBe(0.25);

    // Verify summer squad movement speed is 0.75x of spring
    const springSpeedState = makeFreshWorld(402);
    springSpeedState.events = [];
    const summerSpeedState = makeFreshWorld(402);
    summerSpeedState.events = [];
    summerSpeedState.season = "summer";
    // Move along long road loc_youzhou <-> loc_qingzhou (dist 318)
    springSpeedState.characters[springSpeedState.playerCharId]!.locationId = "loc_youzhou";
    summerSpeedState.characters[summerSpeedState.playerCharId]!.locationId = "loc_youzhou";
    startPlayerTravel(springSpeedState, "loc_qingzhou", "regular");
    startPlayerTravel(summerSpeedState, "loc_qingzhou", "regular");
    tickDay(springSpeedState);
    tickDay(summerSpeedState);
    const springProg = springSpeedState.squads[springSpeedState.playerSquadId]!.edgeProgress;
    const summerProg = summerSpeedState.squads[summerSpeedState.playerSquadId]!.edgeProgress;
    expect(summerProg).toBeCloseTo(springProg * 0.75, 5);

    // 3. Autumn (M7-M9): harvest yields grain/tax & AI expedition weight 1.5, spring penalty lowers harvest
    advanceDays(baseState, 90); // -> Month 7 Day 1
    advanceDays(conscriptedState, 90);
    expect(baseState.month).toBe(7);
    expect(baseState.season).toBe("autumn");
    expect(getAiExpeditionWeight(baseState)).toBe(1.5);

    // Compare autumn granary delta on an unconscripted city in the same region (loc_bianjing) vs penalized
    expect(conscriptedState.locations["loc_bianjing"]!.granary).toBeLessThan(
      baseState.locations["loc_bianjing"]!.granary
    );
    expect(baseState.locations["loc_bianjing"]!.treasury).toBeGreaterThan(0);

    // 4. Winter (M10-M12): 2x army upkeep
    advanceDays(baseState, 90); // -> Month 10 Day 1
    expect(baseState.month).toBe(10);
    expect(baseState.season).toBe("winter");
    expect(getArmyUpkeepMultiplier(baseState)).toBe(2);

    // Compare winter monthly upkeep vs summer monthly upkeep on identical garrison
    const summerUpkeepState = makeFreshWorld(403);
    summerUpkeepState.events = [];
    summerUpkeepState.squads = {};
    summerUpkeepState.characters[summerUpkeepState.playerCharId]!.rank = 0;
    summerUpkeepState.month = 4;
    summerUpkeepState.day = 30;
    summerUpkeepState.season = "summer";

    const winterUpkeepState = makeFreshWorld(403);
    winterUpkeepState.events = [];
    winterUpkeepState.squads = {};
    winterUpkeepState.characters[winterUpkeepState.playerCharId]!.rank = 0;
    winterUpkeepState.month = 10;
    winterUpkeepState.day = 30;
    winterUpkeepState.season = "winter";

    const beforeSummerGrain = summerUpkeepState.locations["loc_luodu"]!.granary;
    const beforeWinterGrain = winterUpkeepState.locations["loc_luodu"]!.granary;
    tickDay(summerUpkeepState); // -> month 5 (summer upkeep 1x)
    tickDay(winterUpkeepState); // -> month 11 (winter upkeep 2x)
    const summerCost = beforeSummerGrain - summerUpkeepState.locations["loc_luodu"]!.granary;
    const winterCost = beforeWinterGrain - winterUpkeepState.locations["loc_luodu"]!.granary;
    expect(summerCost).toBeGreaterThan(0);
    expect(winterCost).toBe(summerCost * 2);
  });

  it("enforces dual pathfinding: regular blocked by hostile passes/non-winter rivers vs winter ice vs martial trails", () => {
    const state = makeFreshWorld(501);
    const courtOrg = "org_dayin_court";

    // Regular mode in spring: blocked from loc_luodu to loc_taiyuan (hostile passes + winterIceOnly river closed)
    const regSpringTaiyuan = pathfind(state, "loc_luodu", "loc_taiyuan", "regular", "spring", courtOrg);
    expect(regSpringTaiyuan).toBeNull();

    // Regular mode in spring: blocked from loc_luodu to loc_hanzhong (hostile passes loc_tongguan/loc_jianmen/loc_baidi)
    const regSpringHanzhong = pathfind(state, "loc_luodu", "loc_hanzhong", "regular", "spring", courtOrg);
    expect(regSpringHanzhong).toBeNull();

    // Regular mode in winter: road_45 (loc_taiyuan <-> loc_luodu, winterIceOnly) opens up!
    const regWinterTaiyuan = pathfind(state, "loc_luodu", "loc_taiyuan", "regular", "winter", courtOrg);
    expect(regWinterTaiyuan).not.toBeNull();
    expect(regWinterTaiyuan!.usedWinterIce).toBe(true);
    expect(regWinterTaiyuan!.usedTrail).toBe(false);
    expect(regWinterTaiyuan!.path).toEqual(["loc_luodu", "loc_taiyuan"]);

    // Martial mode in spring: uses trails & bypasses hostile passes
    const martialSpringTaiyuan = pathfind(state, "loc_luodu", "loc_taiyuan", "martial", "spring", courtOrg);
    expect(martialSpringTaiyuan).not.toBeNull();
    expect(martialSpringTaiyuan!.usedTrail).toBe(true);
    expect(martialSpringTaiyuan!.path).toContain("loc_taiyuan");

    const martialSpringHanzhong = pathfind(state, "loc_luodu", "loc_hanzhong", "martial", "spring", courtOrg);
    expect(martialSpringHanzhong).not.toBeNull();
    expect(martialSpringHanzhong!.usedTrail).toBe(true);
    expect(martialSpringHanzhong!.path).toEqual([
      "loc_luodu",
      "loc_hangu",
      "loc_tongguan",
      "loc_hanzhong",
    ]);
  });

  it("advances Squad edge movement and triggers raid_caravan, ambush_squad, and reinforce_ally interceptions", () => {
    // 1. raid_caravan
    const raidState = makeFreshWorld(601);
    raidState.events = [];
    raidState.squads = {};
    const player = raidState.characters[raidState.playerCharId]!;
    player.locationId = "loc_luodu";
    const luodu = raidState.locations["loc_luodu"]!;
    const bianjing = raidState.locations["loc_bianjing"]!;
    raidState.squads[raidState.playerSquadId] = {
      id: raidState.playerSquadId,
      ownerCharId: player.id,
      orgId: player.orgId,
      kind: "army",
      mode: "regular",
      path: ["loc_luodu"],
      edgeIndex: 0,
      edgeProgress: 0,
      pos: { x: luodu.x, y: luodu.y },
      destinationId: "loc_luodu",
      intent: "travel",
    };

    const merchant = Object.values(raidState.characters).find(
      (c) => c.track === "merchant" && c.orgId !== player.orgId
    )!;
    const startWealth = player.wealth;
    raidState.squads["sq_target_caravan"] = {
      id: "sq_target_caravan",
      ownerCharId: merchant.id,
      orgId: merchant.orgId,
      kind: "caravan",
      mode: "regular",
      path: ["loc_bianjing", "loc_luodu"],
      edgeIndex: 0,
      edgeProgress: 0.7,
      pos: {
        x: bianjing.x + (luodu.x - bianjing.x) * 0.7,
        y: bianjing.y + (luodu.y - bianjing.y) * 0.7,
      },
      destinationId: "loc_luodu",
      cargo: { grain: 50, goods: {}, silver: 320 },
      intent: "trade",
    };

    // Force player win for deterministic skirmish test
    player.stats.martial = 98;
    player.arts.combat = 5;
    merchant.stats.martial = 15;
    merchant.arts.combat = 1;

    startPlayerTravel(raidState, "loc_bianjing", "regular");
    tickDay(raidState);
    const pSquad = raidState.squads[raidState.playerSquadId]!;
    expect(pSquad.edgeProgress).toBeGreaterThan(0);
    expect(pSquad.edgeProgress).toBeLessThan(1);
    expect(raidState.pendingInterception).not.toBeNull();
    expect(raidState.pendingInterception!.kind).toBe("raid_caravan");
    expect(raidState.speed).toBe("paused");
    expect(raidState.autoPauseReason).toBe("interception");

    const raidOutcome = resolveInterception(raidState, "engage");
    expect(raidOutcome.resolved).toBe(true);
    expect(raidOutcome.outcome).toBe("win");
    expect(player.wealth).toBe(startWealth + 320);
    expect(
      raidState.memoryGraph.some(
        (m) => m.fromCharId === merchant.id && m.toCharId === player.id && m.type === "betrayal"
      )
    ).toBe(true);

    // 2. ambush_squad on trail edge
    const ambushState = makeFreshWorld(602);
    ambushState.events = [];
    ambushState.squads = {};
    const ambushPlayer = ambushState.characters[ambushState.playerCharId]!;
    ambushPlayer.locationId = "loc_luodu";
    ambushPlayer.arts.stealth = 4;
    const hangu = ambushState.locations["loc_hangu"]!;
    const taiyuan = ambushState.locations["loc_taiyuan"]!;
    ambushState.squads[ambushState.playerSquadId] = {
      id: ambushState.playerSquadId,
      ownerCharId: ambushPlayer.id,
      orgId: ambushPlayer.orgId,
      kind: "martial",
      mode: "martial",
      path: ["loc_hangu", "loc_taiyuan"],
      edgeIndex: 0,
      edgeProgress: 0.2,
      pos: {
        x: hangu.x + (taiyuan.x - hangu.x) * 0.2,
        y: hangu.y + (taiyuan.y - hangu.y) * 0.2,
      },
      destinationId: "loc_taiyuan",
      intent: "travel",
    };
    const enemyChar = Object.values(ambushState.characters).find(
      (c) => c.orgId === "org_shuofang_zhen"
    )!;
    ambushState.squads["sq_enemy_patrol"] = {
      id: "sq_enemy_patrol",
      ownerCharId: enemyChar.id,
      orgId: enemyChar.orgId,
      kind: "army",
      mode: "regular",
      path: ["loc_taiyuan", "loc_hangu"],
      edgeIndex: 0,
      edgeProgress: 0.79,
      pos: {
        x: taiyuan.x + (hangu.x - taiyuan.x) * 0.79,
        y: taiyuan.y + (hangu.y - taiyuan.y) * 0.79,
      },
      destinationId: "loc_hangu",
      intent: "patrol",
    };

    const ambushHit = checkSquadProximity(ambushState, 28);
    expect(ambushHit).not.toBeNull();
    expect(ambushHit!.kind).toBe("ambush_squad");
    expect(typeof ambushHit!.stealthSuccess).toBe("boolean");

    // 3. reinforce_ally
    const allyState = makeFreshWorld(603);
    allyState.events = [];
    allyState.squads = {};
    const allyPlayer = allyState.characters[allyState.playerCharId]!;
    const comrade = Object.values(allyState.characters).find(
      (c) => c.id !== allyPlayer.id && c.orgId === allyPlayer.orgId
    )!;
    allyState.squads[allyState.playerSquadId] = {
      id: allyState.playerSquadId,
      ownerCharId: allyPlayer.id,
      orgId: allyPlayer.orgId,
      kind: "army",
      mode: "regular",
      path: ["loc_luodu", "loc_bianjing"],
      edgeIndex: 0,
      edgeProgress: 0.3,
      pos: { x: 500, y: 500 },
      destinationId: "loc_bianjing",
      intent: "travel",
    };
    allyState.squads["sq_ally"] = {
      id: "sq_ally",
      ownerCharId: comrade.id,
      orgId: comrade.orgId,
      kind: "army",
      mode: "regular",
      path: ["loc_bianjing", "loc_luodu"],
      edgeIndex: 0,
      edgeProgress: 0.5,
      pos: { x: 510, y: 505 },
      destinationId: "loc_luodu",
      intent: "patrol",
    };
    const affBefore = comrade.affinityToPlayer;
    const allyHit = checkSquadProximity(allyState, 28);
    expect(allyHit).not.toBeNull();
    expect(allyHit!.kind).toBe("reinforce_ally");
    const assistRes = resolveInterception(allyState, "assist");
    expect(assistRes.outcome).toBe("assisted");
    expect(comrade.affinityToPlayer).toBe(affBefore + 15);
    expect(
      allyState.memoryGraph.some(
        (m) => m.fromCharId === comrade.id && m.toCharId === allyPlayer.id && m.type === "saved_life"
      )
    ).toBe(true);
  });

  it("supports all M1 City Scroll actions: rest, talk, gift (generous_gift), train, blacksmith, market & gazette", () => {
    const state = makeFreshWorld(701);
    const player = state.characters[state.playerCharId]!;
    const locId = player.locationId;
    const loc = state.locations[locId]!;
    const residents = getResidentsAtLocation(state, locId);
    expect(residents.length).toBeGreaterThanOrEqual(2);
    const resident = residents.find((c) => c.id !== player.id)!;

    // 1. restAtHome (1A: 1st rest today is a 0-day quick breather +20; 2nd rest advances 1 day +45)
    player.health = 60;
    const dayBeforeRest = state.totalDays;
    const restRes = restAtHome(state);
    expect(restRes.healed).toBe(20);
    expect(restRes.daysAdvanced).toBe(0);
    expect(player.health).toBe(80);
    expect(state.totalDays).toBe(dayBeforeRest);

    // 2. talkToResident (consumes 8 stamina & enforces per-NPC daily cooldown + minimum health)
    const affBeforeTalk = resident.affinityToPlayer;
    const healthBeforeTalk = player.health;
    const talkRes = talkToResident(state, resident.id);
    expect(talkRes.ok).toBe(true);
    expect(talkRes.staminaCost).toBe(8);
    expect(player.health).toBe(healthBeforeTalk - 8);
    expect(talkRes.text.length).toBeGreaterThan(0);
    expect(talkRes.text).not.toMatch(/\{[a-zA-Z0-9_]+\}/);
    expect(talkRes.affinity).toBe(affBeforeTalk + 2);

    // Second talk on the same day should be rejected without extra affinity or stamina loss
    const talkRepeat = talkToResident(state, resident.id);
    expect(talkRepeat.ok).toBe(false);
    expect(talkRepeat.alreadyTalkedToday).toBe(true);
    expect(resident.affinityToPlayer).toBe(affBeforeTalk + 2);
    expect(player.health).toBe(healthBeforeTalk - 8);

    // Next day with insufficient stamina (<10) should also be rejected
    state.totalDays += 1;
    player.health = 5;
    const talkExhausted = talkToResident(state, resident.id);
    expect(talkExhausted.ok).toBe(false);
    expect(resident.affinityToPlayer).toBe(affBeforeTalk + 2);
    expect(player.health).toBe(5);
    player.health = healthBeforeTalk - 8;

    // 3. giftResident (silver + item -> generous_gift MemoryEdge)
    player.wealth = 2000;
    const affBeforeGift = resident.affinityToPlayer;
    const giftRes = giftResident(state, resident.id, { silver: 250 });
    expect(giftRes.ok).toBe(true);
    expect(giftRes.affinityDelta).toBeGreaterThan(0);
    expect(resident.affinityToPlayer).toBe(affBeforeGift + giftRes.affinityDelta);
    expect(
      state.memoryGraph.some(
        (m) =>
          m.fromCharId === resident.id &&
          m.toCharId === player.id &&
          m.type === "generous_gift"
      )
    ).toBe(true);

    // 4. trainCombat (levels combat rank at 100 XP)
    player.arts.combat = 1;
    player.artXp = { combat: 80 };
    const martialBefore = player.stats.martial;
    const trainRes = trainCombat(state);
    expect(trainRes.ok).toBe(true);
    expect(trainRes.xpGained).toBe(35);
    expect(trainRes.combatRank).toBe(2);
    expect(trainRes.martialStat).toBe(Math.min(100, martialBefore + 1));

    // 5. visitBlacksmith (buy & equip)
    const weapon = Object.values(state.items).find((it) => it.kind === "weapon")!;
    player.wealth = weapon.basePrice + 500;
    const buyGear = visitBlacksmith(state, "buy", weapon.id);
    expect(buyGear.ok).toBe(true);
    expect(player.treasures).toContain(weapon.id);
    const equipGear = visitBlacksmith(state, "equip", weapon.id);
    expect(equipGear.ok).toBe(true);
    expect(player.equippedWeaponId).toBe(weapon.id);

    // 6. buyMarketItem & sellMarketItem
    const marketItemId = Object.keys(loc.marketStock).find((id) => (loc.marketStock[id] ?? 0) >= 2)!;
    const stockBefore = loc.marketStock[marketItemId]!;
    const wealthBeforeBuy = player.wealth;
    const buyMkt = buyMarketItem(state, marketItemId, 2);
    expect(buyMkt.ok).toBe(true);
    expect(loc.marketStock[marketItemId]).toBe(stockBefore - 2);
    expect(player.wealth).toBe(wealthBeforeBuy - buyMkt.totalCost);

    const sellMkt = sellMarketItem(state, marketItemId, 1);
    expect(sellMkt.ok).toBe(true);
    expect(loc.marketStock[marketItemId]).toBe(stockBefore - 1);
    expect(player.wealth).toBe(wealthBeforeBuy - buyMkt.totalCost + sellMkt.revenue);

    // 7. Gazette & Chronicle markdown
    const gaz = getLocationGazette(state, locId);
    expect(Array.isArray(gaz)).toBe(true);
    const md = exportChronicleMarkdown(state);
    expect(md).toContain(player.name);
    expect(md).toContain("generous_gift");
  });

  it("serializes/deserializes mid-pendingEvent VM state with bit-exact resume and throws MissingPackError when pack is absent", () => {
    const stateA = makeFreshWorld(808);
    const eligible = evaluateEligibleEvents(stateA);
    const epicOpening = eligible.find((e) => e.event.id === "evt_epic_crack_opening")!;
    expect(epicOpening).toBeDefined();

    const paused = startEvent(stateA, epicOpening.event, epicOpening.scopeBindings);
    expect(paused.status).toBe("paused_choice");
    expect(stateA.pendingEvent).not.toBeNull();
    const savedRng = stateA.rngState;

    const rawSave = serializeSave(stateA, "2026-12-13T12:00:00.000Z");
    const slotMeta = extractSaveSlotMeta("slot_1", rawSave);
    expect(slotMeta?.packId).toBe("dayin-core");
    expect(slotMeta?.scenarioId).toBe("epic_crack");

    const parsedSave = deserializeSave(rawSave);
    expect(parsedSave.rngState).toBe(savedRng);

    // Compatibility check succeeds when packId is present, throws MissingPackError when absent
    expect(
      validateSaveCompatibility(parsedSave, [{ id: "dayin-core", version: "1.0.0" }])
    ).toEqual({ compatible: true, versionMismatch: false });

    expect(() =>
      validateSaveCompatibility(parsedSave, [{ id: "some-other-mod", version: "1.0.0" }])
    ).toThrow(MissingPackError);

    try {
      validateSaveCompatibility(parsedSave, []);
    } catch (err) {
      expect(err).toBeInstanceOf(MissingPackError);
      expect((err as MissingPackError).packId).toBe("dayin-core");
      expect((err as MissingPackError).requiredVersion).toBe("1.0.0");
    }

    // Checksum tampering throws SaveCorruptedError
    const tampered = rawSave.replace('"epic_crack"', '"tampered_id"');
    expect(() => deserializeSave(tampered)).toThrow(SaveCorruptedError);

    // Mid-pendingEvent resume is bit-identical between uninterrupted session and restored save
    const restoredWorld = restoreWorldFromSave(parsedSave, [
      { id: "dayin-core", version: "1.0.0" },
    ]);
    expect(restoredWorld.rngState).toBe(savedRng);
    expect(restoredWorld.pendingEvent).toEqual(stateA.pendingEvent);

    const directResult = submitChoice(stateA, 1);
    const restoredResult = submitChoice(restoredWorld, 1);

    expect(directResult.status).toBe("completed");
    expect(restoredResult.status).toBe("completed");
    expect(restoredWorld.rngState).toBe(stateA.rngState);
    expect(JSON.stringify(restoredWorld)).toBe(JSON.stringify(stateA));
  });

  it("throttles regular IronScript events with global & travel cooldown so marching never stops every day", () => {
    const state = makeFreshWorld(20261214);
    // Day 1 fires the urgent opening event (priority 100)
    tickDay(state);
    expect(state.pendingEvent?.eventId).toBe("evt_epic_crack_opening");
    submitChoice(state, 0);
    expect(state.pendingEvent).toBeNull();

    // Start a long journey across the map (Taihu -> Luodu via martial trails)
    const travelRes = startPlayerTravel(state, "loc_luodu", "martial");
    expect(travelRes).not.toBeNull();

    const eventDays: number[] = [];
    for (let d = 0; d < 60; d++) {
      state.pendingCouncil = false;
      state.pendingInterception = null;
      state.speed = "1x";
      tickDay(state);
      if (state.pendingEvent) {
        eventDays.push(state.totalDays);
        submitChoice(state, 0);
      }
      // Keep marching back and forth if arrived
      const squad = state.squads[state.playerSquadId];
      if (squad && !squad.destinationId) {
        const curLoc = state.characters[state.playerCharId]?.locationId;
        const nextDest = curLoc === "loc_luodu" ? "loc_sect_taihu" : "loc_luodu";
        startPlayerTravel(state, nextDest, "martial");
      }
    }

    // Across 60 days, regular events must be paced (~1-3 total, never daily)
    expect(eventDays.length).toBeLessThanOrEqual(4);
    for (let i = 1; i < eventDays.length; i++) {
      expect(eventDays[i]! - eventDays[i - 1]!).toBeGreaterThanOrEqual(18);
    }

    // Per-squad interception cooldown: avoiding a squad prevents re-interception on the next day
    const curLocNow = state.characters[state.playerCharId]?.locationId;
    startPlayerTravel(
      state,
      curLocNow === "loc_luodu" ? "loc_sect_taihu" : "loc_luodu",
      "martial"
    );
    const pSquad = state.squads[state.playerSquadId]!;
    state.squads["squad_nag_test"] = {
      id: "squad_nag_test",
      kind: "army",
      ownerCharId: "char_murong_lie",
      orgId: "org_shuofang",
      pos: { x: pSquad.pos.x + 4, y: pSquad.pos.y + 4 },
      path: [pSquad.path[0]!, pSquad.path[pSquad.path.length - 1]!],
      edgeIndex: 0,
      edgeProgress: 0.2,
      destinationId: pSquad.destinationId,
      mode: "regular",
      intent: "patrol",
    };
    const firstInt = checkSquadProximity(state, 28);
    expect(firstInt?.targetSquadId).toBe("squad_nag_test");
    resolveInterception(state, "avoid");
    expect(state.pendingInterception).toBeNull();
    // Next day while still within 28px -> must NOT re-intercept!
    state.totalDays += 1;
    expect(checkSquadProximity(state, 28)).toBeNull();
  });
});
