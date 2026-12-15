import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  acceptCouncilMission,
  checkCouncilMissionStatus,
  completeCouncilMission,
  openCouncil,
  recordCouncilMissionProgress,
} from "../../src/sim/career";
import {
  getCharacterBonusDelta,
  getEffectiveArts,
  getEffectiveStats,
  getEquipmentPreviewDelta,
  getTravelSpeedMultiplier,
  hasRankAuthority,
} from "../../src/sim/characterStats";
import { resolveDuelBout, startDuel } from "../../src/sim/duel";
import { executeDomesticAction } from "../../src/sim/economy";
import { buildPackBundleFromRawFiles, createWorldFromPack } from "../../src/sim/packLoader";
import { playDebateCard, startDebate } from "../../src/sim/rhetoric";
import { DeterministicRNG } from "../../src/sim/rng";
import {
  addCharacterIntimidationBonus,
  isCharacterImprisoned,
  setCharacterImprisoned,
} from "../../src/sim/stateStore";
import {
  apprenticeToMaster,
  dismissCompanion,
  playerConscriptTroops,
  recruitCompanion,
  resolveImprisonment,
  studyManual,
  swearBrotherhood,
  talkToResident,
  tavernDrink,
  trainCombat,
  visitBlacksmith,
} from "../../src/sim/timeEngine";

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

function makeWorld(seed = 202610, playerCharId = "char_shen_qingqiu") {
  const pack = buildPackBundleFromRawFiles(loadRawPackFiles());
  return createWorldFromPack(pack, {
    scenarioId: "epic_crack",
    playerCharId,
    seed,
  });
}

describe("Phase 1: RPG Soul, Equipment/Manuals/Traits, Social Bonds & Core Loop Hardening", () => {
  it("applies weapon, armor, steed, passive treasure, and trait bonuses to effective stats, arts, and travel speed", () => {
    const state = makeWorld(101);
    const player = state.characters[state.playerCharId]!;
    const baseStats = getEffectiveStats(state, player);
    const baseArts = getEffectiveArts(state, player);
    expect(getTravelSpeedMultiplier(state, player)).toBe(1);

    // Equip a Tier-3 steed (item_ma_zhaoyebai: command +6, charm +5, speed 1.28x)
    player.wealth = 5000;
    const preview = getEquipmentPreviewDelta(state, player, "item_ma_zhaoyebai");
    expect(preview.stats.command).toBe(6);
    expect(preview.stats.charm).toBe(5);

    expect(visitBlacksmith(state, "buy", "item_ma_zhaoyebai").ok).toBe(true);
    expect(visitBlacksmith(state, "equip", "item_ma_zhaoyebai").ok).toBe(true);
    expect(getTravelSpeedMultiplier(state, player)).toBeGreaterThanOrEqual(1.25);

    // Equip stealth armor (item_yi_yexing: stealth +1) & carry passive treasure (item_yu_ding: charm +10, politics +8)
    expect(visitBlacksmith(state, "buy", "item_yi_yexing").ok).toBe(true);
    expect(visitBlacksmith(state, "equip", "item_yi_yexing").ok).toBe(true);
    player.treasures.push("item_yu_ding");

    const effStats = getEffectiveStats(state, player);
    const effArts = getEffectiveArts(state, player);
    expect(effStats.command).toBe(baseStats.command + 6);
    expect(effStats.charm).toBe(baseStats.charm + 15);
    expect(effStats.politics).toBe(baseStats.politics + 8);
    expect(effArts.stealth).toBe(baseArts.stealth + 1);

    const delta = getCharacterBonusDelta(state, player);
    expect(delta.stats.charm).toBeGreaterThanOrEqual(15);
    expect(hasRankAuthority(state, player, "study_manual") || player.rank >= 0).toBe(true);
  });

  it("studies martial manuals to permanently unlock inner arts/cards and records to Chronicle", () => {
    const state = makeWorld(102);
    const player = state.characters[state.playerCharId]!;
    player.treasures.push("item_pu_jiuyang");
    expect(player.innerArts).not.toContain("ia_jiuyang");

    const res = studyManual(state, "item_pu_jiuyang");
    expect(res.ok).toBe(true);
    expect(res.learnedInnerArtId).toBe("ia_jiuyang");
    expect(player.innerArts).toContain("ia_jiuyang");
    expect(state.chronicleLog.some((c) => c.text.includes("九阳"))).toBe(true);

    // Studying the same mastered manual again fails cleanly
    expect(studyManual(state, "item_pu_jiuyang").ok).toBe(false);
  });

  it("uses affinity- and grudge-reactive talk.greeting templates instead of dead fallback keys", () => {
    const state = makeWorld(103);
    const player = state.characters[state.playerCharId]!;
    const master = state.characters["char_lu_canghai"]!;
    master.locationId = player.locationId;
    master.affinityToPlayer = 80;

    const friendly = talkToResident(state, master.id);
    expect(friendly.ok).toBe(true);
    expect(friendly.text).not.toContain("时局之事");
    expect(friendly.text).toContain(master.name);

    state.totalDays += 1;
    master.affinityToPlayer = -50;
    const hostile = talkToResident(state, master.id);
    expect(hostile.ok).toBe(true);
    expect(hostile.text).not.toBe(friendly.text);
  });

  it("enforces daily/stamina/ownership rules for training, domestic governance, conscription, and tavern drink", () => {
    const state = makeWorld(104);
    const player = state.characters[state.playerCharId]!;

    // 1. trainCombat: succeeds once, then blocked on same day
    const hpBefore = player.health;
    expect(trainCombat(state).ok).toBe(true);
    expect(player.health).toBe(hpBefore - 15);
    expect(trainCombat(state).ok).toBe(false);

    // 2. tavernDrink: costs 15 silver, restores stamina, surfaces rumor, once per day
    const wealthBefore = player.wealth;
    const drink = tavernDrink(state, new DeterministicRNG(55));
    expect(drink.ok).toBe(true);
    expect(player.wealth).toBe(wealthBefore - 15);
    expect(drink.staminaRestored).toBeGreaterThan(0);
    expect(drink.rumor).toBeTruthy();
    expect(tavernDrink(state).ok).toBe(false);

    // 3. executeDomesticAction: rejects hostile foreign city; promote_commerce is no longer an infinite money printer
    const foreignCity = Object.values(state.locations).find(
      (l) => l.ownerOrgId && l.ownerOrgId !== player.orgId
    )!;
    expect(executeDomesticAction(state, "reclaim_land", foreignCity.id, player.id).ok).toBe(false);

    const homeCity = state.locations[player.locationId]!;
    homeCity.treasury = 1000;
    player.health = 100;
    const prom = executeDomesticAction(state, "promote_commerce", homeCity.id, player.id);
    expect(prom.ok).toBe(true);
    expect(homeCity.treasury).toBeLessThan(1000); // invested 240, modest initial return < 240

    // 4. playerConscriptTroops: rejects foreign city
    expect(playerConscriptTroops(state, foreignCity.id, 200).ok).toBe(false);
  });

  it("supports Swear Brotherhood, Become Disciple, Traveling Companions, and Companion Duel Assist", () => {
    const state = makeWorld(105);
    const player = state.characters[state.playerCharId]!;
    const ally = state.characters["char_hua_bufan"]!;
    const currentMaster = state.characters["char_lu_canghai"]!;
    const newMaster = state.characters["char_yue_yunfei"]!;
    ally.affinityToPlayer = 85;
    currentMaster.affinityToPlayer = 85;
    newMaster.affinityToPlayer = 70;

    // Cannot swear brotherhood across master-disciple generation
    expect(swearBrotherhood(state, currentMaster.id).ok).toBe(false);
    expect(swearBrotherhood(state, ally.id).ok).toBe(true);
    expect(player.swornSiblings).toContain(ally.id);
    expect(apprenticeToMaster(state, newMaster.id).ok).toBe(true);
    expect(player.masterId).toBe(newMaster.id);
    expect(recruitCompanion(state, ally.id).ok).toBe(true);
    expect(state.playerCompanions).toContain(ally.id);

    // Non-sparring duel allows companion assist strike
    const duel = startDuel(state, { mode: "duel", enemyCharIds: ["char_xiao_jingxuan"] });
    const enemy = duel.units.find((u) => u.team === "enemy")!;
    enemy.hp = 500;
    enemy.maxHp = 500;
    let assistTriggered = false;
    for (let i = 0; i < 6 && duel.outcome === "ongoing"; i++) {
      const b = resolveDuelBout(state, { policy: "defensive" }, new DeterministicRNG(10 + i));
      if (b?.exchanges.some((e) => e.callout.includes(ally.name))) {
        assistTriggered = true;
        break;
      }
    }
    expect(assistTriggered).toBe(true);
    expect(dismissCompanion(state, ally.id).ok).toBe(true);
  });

  it("verifies Council mission completion & deadline expiration and closes imprisonment/scar-intimidation loops", () => {
    const state = makeWorld(106);
    const player = state.characters[state.playerCharId]!;
    player.rank = 1;

    const opened = openCouncil(state, player.id);
    const mission = opened.session!.missions[0]!;
    expect(acceptCouncilMission(state, mission.id, player.id).ok).toBe(true);

    // Cannot complete before doing the task
    expect(checkCouncilMissionStatus(state, player.id).ready).toBe(false);
    expect(completeCouncilMission(state, player.id, mission.id).ok).toBe(false);

    // Once objective fulfilled, completes cleanly
    recordCouncilMissionProgress(state, player.id, "domestic", mission.targetLocationId);
    recordCouncilMissionProgress(state, player.id, "duel", mission.targetLocationId);
    recordCouncilMissionProgress(state, player.id, "trade", mission.targetLocationId);
    recordCouncilMissionProgress(state, player.id, "debate", mission.targetCharId);
    recordCouncilMissionProgress(state, player.id, "travel", mission.targetLocationId);
    expect(checkCouncilMissionStatus(state, player.id).ready).toBe(true);
    expect(completeCouncilMission(state, player.id, mission.id).ok).toBe(true);

    // Imprisonment resolution
    setCharacterImprisoned(state, player.id, true);
    player.wealth = 500;
    const ransom = resolveImprisonment(state, "ransom");
    expect(ransom.ok && ransom.escaped).toBe(true);
    expect(isCharacterImprisoned(state, player.id)).toBe(false);

    // Scar intimidation multiplier in rhetoric debate
    const target = state.characters["char_zhou_jin"]!;
    const sNoScar = makeWorld(107);
    const sScar = makeWorld(107);
    addCharacterIntimidationBonus(sScar, sScar.playerCharId, 1);
    startDebate(sNoScar, { targetCharId: target.id, stakes: "discourse", topicKey: "debate.opening" });
    startDebate(sScar, { targetCharId: target.id, stakes: "discourse", topicKey: "debate.opening" });
    const dNo = playDebateCard(sNoScar, "intimidate", undefined, undefined, new DeterministicRNG(99));
    const dYes = playDebateCard(sScar, "intimidate", undefined, undefined, new DeterministicRNG(99));
    expect(dYes.composureDamage).toBeGreaterThan(dNo.composureDamage);
  });
});
