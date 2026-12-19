import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  applyDuelFateChoice,
  completeDuel,
  ensureSan9State,
  evaluatePolicyMatchup,
  getActiveDuel,
  getSan9FinisherOptions,
  queueDuelFinisher,
  resolveDuelBout,
  startDuel,
  type DuelPolicy,
} from "../../src/sim/duel";
import { startEvent, submitChoice } from "../../src/sim/interpreter/vm";
import {
  applyBattleRecognition,
  applyLegacyInheritance,
  evaluateBattleRecognition,
  getIncomingGrudges,
  getInheritanceCandidates,
  getMemorySummaryForCharacter,
  getOutgoingGrudges,
  getRelationshipScore,
  prepareLegacyInheritance,
  recordMemoryEdge,
  resolveDefeatAdventure,
} from "../../src/sim/memoryGraph";
import { buildPackBundleFromRawFiles, createWorldFromPack } from "../../src/sim/packLoader";
import { DeterministicRNG } from "../../src/sim/rng";
import { doesCharacterFear, isCharacterImprisoned } from "../../src/sim/stateStore";
import type { EventContinuation, SimHooks, WorldState } from "../../src/sim/types";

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

function makeWorld(seed = 202603, playerCharId?: string): WorldState {
  const bundle = buildPackBundleFromRawFiles(DAYIN_RAW);
  return createWorldFromPack(bundle, {
    scenarioId: "epic_crack",
    seed,
    playerCharId,
  });
}

describe("M3 San9 Personal Duel Modes, Inner Arts, Martial Finishers, MemoryGraph, Defeat Adventures & Legacy Inheritance", () => {
  it("supports 1v1 duel, NvM gauntlet brawl, escort_vip shielding/breakout, and night_raid stealth ambush & alert reinforcements", () => {
    const state = makeWorld(3001);
    const enemies = Object.values(state.characters).filter(
      (c) => c.id !== state.playerCharId && c.alive
    );
    const enemy1 = enemies[0]!;
    const enemy2 = enemies[1]!;
    const ally1 = enemies[2]!;

    // 1. 1v1 duel setup
    const duel = startDuel(state, {
      mode: "duel",
      enemyCharIds: [enemy1.id],
    });
    expect(getActiveDuel(state)).not.toBeNull();
    expect(duel.units.filter((u) => u.team === "player")).toHaveLength(1);
    expect(duel.units.filter((u) => u.team === "enemy")).toHaveLength(1);

    // 2. NvM brawl gauntlet scales maxBouts & fires companion assist at most once
    const brawlState = makeWorld(3002);
    const brawl = startDuel(brawlState, {
      mode: "brawl",
      enemyCharIds: [enemy1.id, enemy2.id],
      companionCharIds: [ally1.id],
    });
    const brawlSan9 = ensureSan9State(brawl);
    expect(brawl.units.filter((u) => u.team === "player")).toHaveLength(2);
    expect(brawl.units.filter((u) => u.team === "enemy")).toHaveLength(2);
    expect(brawlSan9.maxBouts).toBeGreaterThan(10);

    // Defeating first wave advances activeEnemyUnitId while keeping brawl ongoing
    const bEnemy0 = brawl.units.find((u) => u.id === brawlSan9.activeEnemyUnitId)!;
    bEnemy0.hp = 1;
    resolveDuelBout(brawlState, { policy: "aggressive" });
    expect(brawlSan9.defeatedEnemyCount).toBe(1);
    expect(brawl.outcome).toBe("ongoing");

    // 3. escort_vip: defensive policy shields VIP & surviving 8 bouts achieves breakout; VIP death loses
    const escortState = makeWorld(3003);
    const escort = startDuel(
      escortState,
      { mode: "escort_vip", enemyCharIds: [enemy1.id] },
      null,
      undefined,
      undefined,
      { includeExtraGuards: false }
    );
    const vip = escort.units.find((u) => u.isVip)!;
    const ePlayer = escort.units.find((u) => u.isPlayer)!;
    const eEnemy = escort.units.find((u) => u.team === "enemy")!;
    ePlayer.hp = 600;
    ePlayer.maxHp = 600;
    eEnemy.hp = 600;
    eEnemy.maxHp = 600;
    const vipHpStart = vip.hp;
    for (let i = 0; i < 8; i++) {
      resolveDuelBout(escortState, { policy: "defensive" });
    }
    // Anti-turtle escort balance: defending 8 bouts protects VIP to breakout win, though Focus clashes can splash minor pressure
    expect(vip.hp).toBeGreaterThan(0);
    expect(vip.hp).toBeLessThanOrEqual(vipHpStart);
    expect(escort.outcome).toBe("win");

    const escortLoseState = makeWorld(3004);
    const escortLose = startDuel(escortLoseState, {
      mode: "escort_vip",
      enemyCharIds: [enemy1.id],
    });
    const vipLose = escortLose.units.find((u) => u.isVip)!;
    vipLose.hp = 0;
    vipLose.alive = false;
    const escortLoseOut = completeDuel(escortLoseState, undefined, undefined, undefined, {
      triggerDefeatAdventureOnLoss: false,
    });
    expect(escortLoseOut.outcome).toBe("lose");
    expect(escortLoseOut.vipSurvived).toBe(false);

    // 4. night_raid: stealthArt boosts opening Spirit & loud heavy finisher triggers patrol reinforcement wave
    const raidState = makeWorld(3005);
    const raidPlayer = raidState.characters[raidState.playerCharId]!;
    raidPlayer.arts.stealth = 5;
    raidPlayer.martialCards = ["mc_kuangdao_liuduan", "mc_yingge_cisha"];
    const raid = startDuel(
      raidState,
      { mode: "night_raid", enemyCharIds: [enemy1.id] },
      null,
      undefined,
      undefined,
      { alertThreshold: 45, includeExtraGuards: false }
    );
    const raidSan9 = ensureSan9State(raid);
    expect(raidSan9.playerSpirit).toBeGreaterThanOrEqual(70);
    const rEnemy = raid.units.find((u) => u.team === "enemy")!;
    rEnemy.hp = 500;
    rEnemy.maxHp = 500;

    // Loud apCost=2 finisher (mc_kuangdao_liuduan) raises alert >= 45 and spawns guard reinforcement
    raidSan9.playerSpirit = 100;
    expect(queueDuelFinisher(raidState, "mc_kuangdao_liuduan")).toBe(true);
    resolveDuelBout(raidState, { policy: "aggressive" });
    expect(raid.alertLevel).toBeGreaterThanOrEqual(45);
    expect(raid.reinforcementsSpawned).toBe(1);
    expect(raidSan9.totalEnemyCount).toBe(2);
  });

  it("maps Inner Art passives (qiRegen, maxQiBonus, bati, frost_slow, qi_leech, regen_hp, counter_guard) symmetrically", () => {
    const state = makeWorld(3020);
    const player = state.characters[state.playerCharId]!;
    const enemy = Object.values(state.characters).find(
      (c) => c.id !== state.playerCharId && c.alive
    )!;

    // Player equips Xuanming (frost_slow, +2 qiRegen, +3 maxQi) + Beiming (qi_leech, +2 qiRegen, +5 maxQi)
    player.innerArts = ["ia_xuanming", "ia_beiming"];
    player.martialCards = ["mc_duanliang_chui"]; // stun finisher
    // Enemy equips Jiuyang (bati: stun & feint-interrupt immune) + Taiji (counter_guard)
    enemy.innerArts = ["ia_jiuyang", "ia_taiji_tu"];

    const duel = startDuel(state, { mode: "duel", enemyCharIds: [enemy.id] });
    const san9 = ensureSan9State(duel);
    const pu = duel.units.find((u) => u.isPlayer)!;
    const eu = duel.units.find((u) => u.team === "enemy")!;
    pu.hp = 400;
    pu.maxHp = 400;
    eu.hp = 400;
    eu.maxHp = 400;

    expect(pu.qiRegen).toBe(5);
    expect(san9.maxPlayerSpirit).toBeGreaterThan(120);
    expect(pu.passives).toEqual(expect.arrayContaining(["frost_slow", "qi_leech"]));
    expect(eu.passives).toEqual(expect.arrayContaining(["bati", "counter_guard"]));
    expect(eu.guard).toBeGreaterThan(0);

    // Unleash stun finisher against bati enemy: bati resists stun while frost_slow & qi_leech trigger
    san9.playerSpirit = 100;
    expect(queueDuelFinisher(state, "mc_duanliang_chui")).toBe(true);
    const bout = resolveDuelBout(state, { policy: "feint" });
    expect(bout).not.toBeNull();
    expect(eu.stunnedTurns).toBe(0); // bati resisted stun!
    expect(san9.playerSpirit).toBeGreaterThan(40); // qi_leech + high qiRegen recovered huge Spirit
  });

  it("exposes full learned finisher repertoire without 3-card lockout and executes card effects (pierce_guard, poison_bleed, guard/heal)", () => {
    const state = makeWorld(3025);
    const player = state.characters[state.playerCharId]!;
    const enemy = Object.values(state.characters).find(
      (c) => c.id !== state.playerCharId && c.alive
    )!;
    player.martialCards = [
      "mc_pifeng_zhan",
      "mc_tujin_ci",
      "mc_dupo_zhen",
      "mc_potian_qiang",
      "mc_qingcheng_huajian",
      "mc_jinchuang_zhixue",
    ];
    const duel = startDuel(state, { mode: "duel", enemyCharIds: [enemy.id] });
    const san9 = ensureSan9State(duel);
    const pu = duel.units.find((u) => u.isPlayer)!;
    const eu = duel.units.find((u) => u.team === "enemy")!;
    pu.hp = 200;
    pu.maxHp = 300;
    eu.hp = 500;
    eu.maxHp = 500;

    // All 6 unique learned cards appear in finisher options (no 3-card truncation!)
    const options = getSan9FinisherOptions(state);
    expect(options).toHaveLength(6);

    // Tier-3 pierce_guard (mc_potian_qiang) strictly exceeds Tier-1 (mc_pifeng_zhan) estimated damage
    const tier3Opt = options.find((o) => o.cardId === "mc_potian_qiang")!;
    const tier1Opt = options.find((o) => o.cardId === "mc_pifeng_zhan")!;
    expect(tier3Opt.estimatedDamage).toBeGreaterThan(tier1Opt.estimatedDamage * 1.45);

    // poison_bleed (mc_dupo_zhen) inflicts bleedTurns + poisonTurns
    san9.playerSpirit = 90;
    expect(queueDuelFinisher(state, "mc_dupo_zhen")).toBe(true);
    resolveDuelBout(state, { policy: "aggressive" });
    expect(eu.bleedTurns).toBeGreaterThanOrEqual(2);
    expect(eu.poisonTurns).toBeGreaterThanOrEqual(2);

    // Heal finisher clears bleed/poison on player, restores >= 24 HP, and its +10 guard shield absorbs incoming clash damage
    pu.bleedTurns = 2;
    pu.poisonTurns = 2;
    pu.hp = 120;
    pu.guard = 0;
    san9.playerSpirit = 80;
    expect(queueDuelFinisher(state, "mc_jinchuang_zhixue")).toBe(true);
    const healBout = resolveDuelBout(state, { policy: "defensive" });
    expect(healBout!.exchanges.some((e) => e.kind === "heal" && (e.heal ?? 0) >= 24)).toBe(true);
    expect(pu.bleedTurns).toBe(0);
    expect(pu.poisonTurns).toBe(0);
    expect(pu.hp).toBeGreaterThan(125);
  });

  it("enforces symmetric 4-policy counter cycle (aggressive > feint > focus > defensive > aggressive) and awakens Crippled-Sword Mastery on victory", () => {
    const cycleCases: Array<{
      p: DuelPolicy;
      e: DuelPolicy;
      expected: "player" | "enemy" | "even";
    }> = [
      { p: "aggressive", e: "feint", expected: "player" },
      { p: "feint", e: "focus", expected: "player" },
      { p: "focus", e: "defensive", expected: "player" },
      { p: "defensive", e: "aggressive", expected: "player" },
      { p: "feint", e: "aggressive", expected: "enemy" },
      { p: "focus", e: "feint", expected: "enemy" },
      { p: "defensive", e: "focus", expected: "enemy" },
      { p: "aggressive", e: "defensive", expected: "enemy" },
      { p: "feint", e: "defensive", expected: "even" },
    ];
    for (const tc of cycleCases) {
      expect(evaluatePolicyMatchup(tc.p, tc.e).advantage).toBe(tc.expected);
    }

    // Suffering broken_arm_pivot does NOT grant broken_arm_master immediately (no lose-to-win exploit),
    // but winning a subsequent real duel awakens broken_arm_master!
    const state = makeWorld(3035);
    const player = state.characters[state.playerCharId]!;
    const foe = Object.values(state.characters).find(
      (c) => c.id !== player.id && c.alive
    )!;
    resolveDefeatAdventure(state, player.id, {
      forcedOutcome: "broken_arm_pivot",
      victorCharId: foe.id,
    });
    expect(player.traits).not.toContain("broken_arm_master");

    const rematch = startDuel(state, { mode: "duel", enemyCharIds: [foe.id] });
    rematch.units.find((u) => u.team === "enemy")!.alive = false;
    applyDuelFateChoice(state, "spare");
    expect(player.traits).toContain("broken_arm_master");
  });

  it("handles post-battle fate choices (spare, cripple, execute) and EventVM start_duel onWin/onLose continuations", () => {
    // 1. Spare: positive memory edge + learning opponent card
    const spareState = makeWorld(3040);
    const sparePlayer = spareState.characters[spareState.playerCharId]!;
    sparePlayer.stats.intellect = 100;
    const spareEnemy = Object.values(spareState.characters).find(
      (c) => c.id !== sparePlayer.id && c.alive && c.martialCards.length > 0
    )!;
    spareEnemy.martialCards = ["mc_kuangdao_liuduan"];
    sparePlayer.martialCards = sparePlayer.martialCards.filter(
      (c) => c !== "mc_kuangdao_liuduan"
    );

    const dSpare = startDuel(spareState, { mode: "duel", enemyCharIds: [spareEnemy.id] });
    dSpare.units.find((u) => u.team === "enemy")!.alive = false;
    const affBefore = spareEnemy.affinityToPlayer;
    const spareOut = applyDuelFateChoice(
      spareState,
      "spare",
      undefined,
      new DeterministicRNG(1) // deterministic low roll for card learning
    );
    expect(spareOut.ok).toBe(true);
    expect(spareOut.fate).toBe("spare");
    expect(spareEnemy.affinityToPlayer).toBeGreaterThan(affBefore);
    expect(
      spareState.memoryGraph.some(
        (m) =>
          m.fromCharId === spareEnemy.id &&
          m.toCharId === sparePlayer.id &&
          m.type === "saved_life"
      )
    ).toBe(true);
    expect(spareOut.learnedCardId).toBe("mc_kuangdao_liuduan");
    expect(sparePlayer.martialCards).toContain("mc_kuangdao_liuduan");

    // 2. Cripple: adds impairment trait, lowers martial, adds crippled vendetta
    const crippleState = makeWorld(3041);
    const cripplePlayer = crippleState.characters[crippleState.playerCharId]!;
    const crippleEnemy = Object.values(crippleState.characters).find(
      (c) => c.id !== cripplePlayer.id && c.alive
    )!;
    const martialBefore = crippleEnemy.stats.martial;
    const dCripple = startDuel(crippleState, {
      mode: "duel",
      enemyCharIds: [crippleEnemy.id],
    });
    dCripple.units.find((u) => u.team === "enemy")!.alive = false;
    const crippleOut = applyDuelFateChoice(crippleState, "cripple");
    expect(crippleOut.ok).toBe(true);
    expect(
      crippleEnemy.traits.some((t) => crippleState.traits[t]?.category === "impairment")
    ).toBe(true);
    expect(crippleEnemy.stats.martial).toBeLessThan(martialBefore);
    expect(doesCharacterFear(crippleState, crippleEnemy.id, cripplePlayer.id)).toBe(true);
    expect(
      getIncomingGrudges(crippleState, cripplePlayer.id).some(
        (m) => m.fromCharId === crippleEnemy.id && m.type === "crippled"
      )
    ).toBe(true);

    // 3. Execute: kills target, loots treasure/weapon, spawns slain_kin_or_master vendettas
    const execState = makeWorld(3042);
    const execPlayer = execState.characters[execState.playerCharId]!;
    const execEnemy = Object.values(execState.characters).find(
      (c) => c.id !== execPlayer.id && c.alive && c.orgId !== null
    )!;
    const avenger = Object.values(execState.characters).find(
      (c) => c.id !== execPlayer.id && c.id !== execEnemy.id && c.alive
    )!;
    avenger.masterId = execEnemy.id;
    execEnemy.treasures = ["item_jian_longyuan"];
    execEnemy.wealth = 500;
    const dExec = startDuel(execState, { mode: "duel", enemyCharIds: [execEnemy.id] });
    dExec.units.find((u) => u.team === "enemy")!.alive = false;
    const execOut = applyDuelFateChoice(execState, "execute");
    expect(execOut.ok).toBe(true);
    expect(execEnemy.alive).toBe(false);
    expect(execOut.lootedItems).toContain("item_jian_longyuan");
    expect(execPlayer.treasures).toContain("item_jian_longyuan");
    expect(execOut.silverLooted).toBeGreaterThan(0);
    expect(
      execState.memoryGraph.some(
        (m) =>
          m.fromCharId === avenger.id &&
          m.toCharId === execPlayer.id &&
          m.type === "slain_kin_or_master"
      )
    ).toBe(true);

    // 4. EventVM start_duel onWinBranch & onLoseBranch continuation with jianghu.json event
    const vmWinState = makeWorld(3043);
    const tavernEvent = vmWinState.events.find((e) => e.id === "evt_jianghu_tavern_sparring")!;
    expect(tavernEvent).toBeDefined();
    const challenger = Object.values(vmWinState.characters).find(
      (c) => c.id !== vmWinState.playerCharId && c.alive && c.stats.martial >= 68
    )!;

    let capturedCont: EventContinuation | null = null;
    const hooks: SimHooks = {
      onStartDuel: (s, spec, cont) => {
        capturedCont = cont;
        startDuel(s, spec, cont);
      },
    };
    const vmStart = startEvent(
      vmWinState,
      tavernEvent,
      { challenger: challenger.id },
      hooks
    );
    expect(vmStart.status).toBe("paused_choice");

    const vmChoice = submitChoice(vmWinState, 0, hooks);
    expect(vmChoice.status).toBe("suspended_hook");
    expect(capturedCont).not.toBeNull();
    expect(getActiveDuel(vmWinState)).not.toBeNull();

    // Win duel -> triggers onWinBranch (+20 affinity & generous_gift memory & rumor)
    const affWinBefore = challenger.affinityToPlayer;
    const duelWin = getActiveDuel(vmWinState)!;
    duelWin.units.find((u) => u.team === "enemy")!.alive = false;
    applyDuelFateChoice(vmWinState, "spare", hooks);
    expect(getActiveDuel(vmWinState)).toBeNull();
    expect(duelWin.isSparring).toBe(true);
    expect(challenger.affinityToPlayer).toBe(affWinBefore + 8 + 20);
    expect(
      vmWinState.memoryGraph.some(
        (m) => m.fromCharId === challenger.id && m.type === "generous_gift"
      )
    ).toBe(true);

    // Lose duel -> triggers onLoseBranch (-10 player health)
    const vmLoseState = makeWorld(3044);
    const tavernLoseEvent = vmLoseState.events.find(
      (e) => e.id === "evt_jianghu_tavern_sparring"
    )!;
    const loseChallenger = Object.values(vmLoseState.characters).find(
      (c) => c.id !== vmLoseState.playerCharId && c.alive && c.stats.martial >= 68
    )!;
    const loseHooks: SimHooks = {
      onStartDuel: (s, spec, cont) => {
        startDuel(s, spec, cont);
      },
    };
    startEvent(vmLoseState, tavernLoseEvent, { challenger: loseChallenger.id }, loseHooks);
    submitChoice(vmLoseState, 0, loseHooks);
    const duelLose = getActiveDuel(vmLoseState)!;
    duelLose.units.find((u) => u.isPlayer)!.alive = false;
    duelLose.units.find((u) => u.isPlayer)!.hp = 0;
    const playerLoseChar = vmLoseState.characters[vmLoseState.playerCharId]!;
    playerLoseChar.health = 80;
    const loseRes = completeDuel(vmLoseState, loseHooks, undefined, undefined, {
      triggerDefeatAdventureOnLoss: false,
    });
    expect(loseRes.outcome).toBe("lose");
    expect(playerLoseChar.health).toBe(70); // -10 from onLoseBranch
  });

  it("evaluates and applies MemoryGraph mid-battle recognition (stand_down & defect)", () => {
    const state = makeWorld(3050);
    const player = state.characters[state.playerCharId]!;
    const chars = Object.values(state.characters).filter(
      (c) => c.id !== player.id && c.alive
    );
    // Pick non-leader officer in a different org for defect test, and an org leader for stand_down
    const nonLeaderOfficer = chars.find((c) => {
      const org = c.orgId ? state.organizations[c.orgId] : undefined;
      return org && org.leaderId !== c.id && c.orgId !== player.orgId;
    })!;
    const orgLeader = chars.find((c) => {
      const org = c.orgId ? state.organizations[c.orgId] : undefined;
      return org && org.leaderId === c.id && c.orgId !== player.orgId;
    })!;
    const stranger = chars.find(
      (c) => c.id !== nonLeaderOfficer.id && c.id !== orgLeader.id
    )!;

    // Give player an org if none so defection target org is valid
    if (!player.orgId) {
      const someOrg = Object.values(state.organizations)[0]!;
      player.orgId = someOrg.id;
      player.track = someOrg.track;
    }

    // 1. Stranger with no high-weight gratitude -> no recognition
    const noneRec = evaluateBattleRecognition(state, stranger.id, player.id);
    expect(noneRec.recognized).toBe(false);
    expect(noneRec.action).toBe("none");

    // 2. Org leader with high mentored bond -> cannot defect, stands down
    recordMemoryEdge(state, orgLeader.id, player.id, "mentored", 50, "mem.test_mentor");
    const standDownRec = evaluateBattleRecognition(state, orgLeader.id, player.id);
    expect(standDownRec.recognized).toBe(true);
    expect(standDownRec.action).toBe("stand_down");
    expect(standDownRec.dominantEdgeType).toBe("mentored");
    expect(applyBattleRecognition(state, orgLeader.id, player.id, "stand_down")).toBe(true);

    // 3. Non-leader officer with high saved_life + righteous personality -> defects to player's org
    nonLeaderOfficer.personality.righteous = 95;
    nonLeaderOfficer.personality.cautious = 10;
    recordMemoryEdge(
      state,
      nonLeaderOfficer.id,
      player.id,
      "saved_life",
      80,
      "mem.test_saved"
    );
    const defectRec = evaluateBattleRecognition(state, nonLeaderOfficer.id, player.id);
    expect(defectRec.recognized).toBe(true);
    expect(defectRec.action).toBe("defect");
    expect(defectRec.gratitudeScore).toBeGreaterThanOrEqual(80);
    expect(applyBattleRecognition(state, nonLeaderOfficer.id, player.id, "defect")).toBe(
      true
    );
    expect(nonLeaderOfficer.orgId).toBe(player.orgId);

    // Graph queries
    const strangerGrudgesBefore = getOutgoingGrudges(state, stranger.id).length;
    recordMemoryEdge(state, stranger.id, player.id, "betrayal", 40, "mem.test_betrayal");
    expect(getRelationshipScore(state, nonLeaderOfficer.id, player.id)).toBe(80);
    expect(getOutgoingGrudges(state, stranger.id)).toHaveLength(
      strangerGrudgesBefore + 1
    );
    const summary = getMemorySummaryForCharacter(state, player.id);
    expect(summary.gratitudesCount).toBeGreaterThanOrEqual(2);
    expect(summary.grudgesCount).toBeGreaterThanOrEqual(1);
  });

  it("resolves non-save-scum Defeat Adventures without fatal game-over and executes Legacy Inheritance seamlessly on lethal death", () => {
    const victor = Object.values(makeWorld(3060).characters).find(
      (c) => c.id !== makeWorld(3060).playerCharId && c.alive
    )!;

    // 1. Unforced duel/field defeats stay non-lethal across many seeds
    for (let s = 1; s <= 12; s++) {
      const w = makeWorld(3060 + s);
      const res = resolveDefeatAdventure(w, w.playerCharId, {
        context: "duel",
        victorCharId: victor.id,
        rng: new DeterministicRNG(100 + s),
      });
      expect(res.ok).toBe(true);
      expect(res.outcome).not.toBe("death");
      expect(res.inheritanceTriggered).toBe(false);
      expect(w.characters[w.playerCharId]!.alive).toBe(true);
    }

    // 2. Test each non-fatal Defeat Adventure outcome explicitly
    // 2a. scarred
    const wScar = makeWorld(3071);
    const scarRes = resolveDefeatAdventure(wScar, wScar.playerCharId, {
      forcedOutcome: "scarred",
      victorCharId: victor.id,
    });
    expect(scarRes.outcome).toBe("scarred");
    expect(scarRes.traitAdded).toBeDefined();
    expect(wScar.characters[wScar.playerCharId]!.traits).toContain(scarRes.traitAdded);
    expect(wScar.characters[wScar.playerCharId]!.alive).toBe(true);

    // 2b. broken_arm_pivot -> impairment trait + crippled-style martial card + crippled grudge
    const wArm = makeWorld(3072);
    const armPlayer = wArm.characters[wArm.playerCharId]!;
    armPlayer.martialCards = armPlayer.martialCards.filter((c) => c !== "mc_duanbi_canyang");
    const armRes = resolveDefeatAdventure(wArm, armPlayer.id, {
      forcedOutcome: "broken_arm_pivot",
      victorCharId: victor.id,
    });
    expect(armRes.outcome).toBe("broken_arm_pivot");
    expect(armRes.cardUnlocked).toBe("mc_duanbi_canyang");
    expect(armPlayer.martialCards).toContain("mc_duanbi_canyang");
    expect(armPlayer.innerArts).toContain("ia_duanbi_jue");
    expect(armPlayer.traits.some((t) => wArm.traits[t]?.category === "impairment")).toBe(
      true
    );
    expect(
      getOutgoingGrudges(wArm, armPlayer.id).some(
        (m) => m.toCharId === victor.id && m.type === "crippled"
      )
    ).toBe(true);

    // 2c. captured_jailbreak -> imprisoned var, stealth +1, prison mentor card & mentored edge
    const wJail = makeWorld(3073);
    const jailPlayer = wJail.characters[wJail.playerCharId]!;
    const stealthBefore = jailPlayer.arts.stealth;
    const jailRes = resolveDefeatAdventure(wJail, jailPlayer.id, {
      forcedOutcome: "captured_jailbreak",
      victorCharId: victor.id,
    });
    expect(jailRes.outcome).toBe("captured_jailbreak");
    expect(jailRes.imprisoned).toBe(true);
    expect(isCharacterImprisoned(wJail, jailPlayer.id)).toBe(true);
    expect(jailPlayer.arts.stealth).toBe(Math.min(5, stealthBefore + 1));

    // 2d. exiled -> relocates to refuge, loses 20% wealth, betrayal edge
    const wExile = makeWorld(3074);
    const exilePlayer = wExile.characters[wExile.playerCharId]!;
    exilePlayer.wealth = 1000;
    const oldLoc = exilePlayer.locationId;
    const exileRes = resolveDefeatAdventure(wExile, exilePlayer.id, {
      forcedOutcome: "exiled",
      victorCharId: victor.id,
    });
    expect(exileRes.outcome).toBe("exiled");
    expect(exileRes.newLocationId).toBeDefined();
    expect(exileRes.newLocationId).not.toBe(oldLoc);
    expect(exilePlayer.locationId).toBe(exileRes.newLocationId);
    expect(exilePlayer.wealth).toBe(800);

    // 3. Lethal death -> prepareLegacyInheritance & applyLegacyInheritance
    const wLegacy = makeWorld(3080);
    const predecessor = wLegacy.characters[wLegacy.playerCharId]!;
    const successor = Object.values(wLegacy.characters).find(
      (c) => c.id !== predecessor.id && c.alive
    )!;
    const nemesis = Object.values(wLegacy.characters).find(
      (c) => c.id !== predecessor.id && c.id !== successor.id && c.alive
    )!;

    predecessor.swornSiblings = [successor.id];
    predecessor.wealth = 2000;
    predecessor.treasures = ["item_yu_ding", "item_pu_jiuyang"];
    predecessor.equippedWeaponId = "item_jian_longyuan";
    predecessor.innerArts = ["ia_jiuyang"];
    predecessor.martialCards = ["mc_potian_qiang", "mc_songyang_haoran"];
    successor.wealth = 300;
    successor.treasures = [];
    successor.martialCards = [];
    successor.innerArts = [];

    // Seed a blood-feud on predecessor toward nemesis
    recordMemoryEdge(
      wLegacy,
      predecessor.id,
      nemesis.id,
      "slain_kin_or_master",
      80,
      "mem.blood_feud"
    );

    const deathRes = resolveDefeatAdventure(wLegacy, predecessor.id, {
      context: "execution",
      victorCharId: nemesis.id,
    });
    expect(deathRes.outcome).toBe("death");
    expect(deathRes.inheritanceTriggered).toBe(true);
    expect(predecessor.alive).toBe(false);
    expect(wLegacy.pendingInheritance).not.toBeNull();
    expect(wLegacy.autoPauseReason).toBe("inheritance");

    const candidates = getInheritanceCandidates(wLegacy, predecessor.id);
    expect(candidates.length).toBeGreaterThan(0);
    expect(
      candidates.some(
        (c) => c.charId === successor.id && c.relation === "sworn_sibling"
      )
    ).toBe(true);

    // Ensure prepareLegacyInheritance works directly too
    const prepared = prepareLegacyInheritance(wLegacy, predecessor.id);
    expect(prepared?.deceasedCharId).toBe(predecessor.id);

    const inheritRes = applyLegacyInheritance(wLegacy, predecessor.id, successor.id);
    expect(inheritRes.ok).toBe(true);
    expect(inheritRes.inheritedWealth).toBe(1400); // 70% of 2000
    expect(successor.wealth).toBe(1700);
    expect(successor.treasures).toContain("item_yu_ding");
    expect(successor.treasures).toContain("item_pu_jiuyang");
    expect(successor.treasures).toContain("item_jian_longyuan");
    expect(successor.equippedWeaponId).toBe("item_jian_longyuan");
    expect(successor.innerArts).toContain("ia_jiuyang");
    expect(successor.martialCards).toContain("mc_potian_qiang");
    expect(successor.martialCards).toContain("mc_songyang_haoran");
    expect(inheritRes.inheritedGrudges).toBeGreaterThanOrEqual(1);
    expect(
      getOutgoingGrudges(wLegacy, successor.id).some((m) => m.toCharId === nemesis.id)
    ).toBe(true);
    expect(wLegacy.playerCharId).toBe(successor.id);
    expect(wLegacy.squads[wLegacy.playerSquadId]!.ownerCharId).toBe(successor.id);
    expect(wLegacy.pendingInheritance).toBeNull();
    expect(wLegacy.autoPauseReason).toBeNull();
  });

  it("keeps friendly sparring (isSparring: true) non-lethal with zero scars/crippling on defeat and XP gain", () => {
    // 1. Defeat in friendly spar -> NO scars, NO defeat adventure, +20 combat XP, +3 affinity
    const loseWorld = makeWorld(4041);
    const player = loseWorld.characters[loseWorld.playerCharId]!;
    const partner = Object.values(loseWorld.characters).find(
      (c) => c.id !== player.id && c.alive
    )!;
    const traitsBefore = [...player.traits];
    const affBefore = partner.affinityToPlayer;
    const xpBefore = player.artXp?.combat ?? 0;

    const sparLose = startDuel(loseWorld, {
      mode: "duel",
      enemyCharIds: [partner.id],
      isSparring: true,
    });
    expect(sparLose.isSparring).toBe(true);
    sparLose.units.find((u) => u.isPlayer)!.alive = false;
    sparLose.units.find((u) => u.isPlayer)!.hp = 0;

    const loseOut = completeDuel(loseWorld);
    expect(loseOut.ok).toBe(true);
    expect(loseOut.outcome).toBe("lose");
    expect(loseOut.isSparring).toBe(true);
    expect(loseOut.defeatAdventure).toBeUndefined();
    expect(loseOut.sparringXpGained).toBe(20);
    expect(player.traits).toEqual(traitsBefore);
    expect(player.traits).not.toContain("scar_face");
    expect(player.traits).not.toContain("broken_arm");
    expect(player.health).toBeGreaterThanOrEqual(65);
    expect(partner.affinityToPlayer).toBe(Math.min(100, affBefore + 3));
    expect((player.artXp?.combat ?? 0) >= xpBefore || player.arts.combat > 1).toBe(true);

    // 2. Victory in friendly spar -> partner stays alive & unscarred, +30 XP, +8 affinity
    const winWorld = makeWorld(4042);
    const wPlayer = winWorld.characters[winWorld.playerCharId]!;
    const wPartner = Object.values(winWorld.characters).find(
      (c) => c.id !== wPlayer.id && c.alive
    )!;
    const wAffBefore = wPartner.affinityToPlayer;
    const sparWin = startDuel(winWorld, {
      mode: "duel",
      enemyCharIds: [wPartner.id],
      isSparring: true,
    });
    sparWin.units.find((u) => u.team === "enemy")!.alive = false;
    sparWin.units.find((u) => u.team === "enemy")!.hp = 0;
    const winOut = applyDuelFateChoice(winWorld, "execute"); // Even if execute passed, spar stays courteous
    expect(winOut.ok).toBe(true);
    expect(winOut.isSparring).toBe(true);
    expect(winOut.sparringXpGained).toBe(30);
    expect(wPartner.alive).toBe(true);
    expect(wPartner.affinityToPlayer).toBe(Math.min(100, wAffBefore + 8));
  });
});
