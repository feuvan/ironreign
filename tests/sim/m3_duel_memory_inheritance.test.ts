import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  applyDuelFateChoice,
  commitStancesAndResolve,
  completeDuel,
  discardDuelCard,
  DUEL_BASE_AP,
  DUEL_GRID_HEIGHT,
  DUEL_GRID_WIDTH,
  DUEL_HAND_REFILL_SIZE,
  DUEL_MAX_HAND_SIZE,
  endDuelPlayerTurn,
  flipDuelProp,
  getActiveDuel,
  moveDuelUnit,
  playDuelCard,
  startDuel,
  stepDuelAiTurn,
  strikeDuelProp,
  type DuelStance,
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

describe("M3 7x5 Combat, Props, Inner Energy, Stances, MemoryGraph, Defeat Adventures & Legacy Inheritance", () => {
  it("enforces 7x5 grid bounds and supports 1v1 duel, NvM brawl, escort_vip extraction, and night_raid alert reinforcements", () => {
    // 1. 1v1 duel & 7x5 grid bounds
    const state = makeWorld(3001);
    const enemies = Object.values(state.characters).filter(
      (c) => c.id !== state.playerCharId && c.alive
    );
    const enemy1 = enemies[0]!;
    const enemy2 = enemies[1]!;
    const ally1 = enemies[2]!;

    const duel = startDuel(state, {
      mode: "duel",
      enemyCharIds: [enemy1.id],
    });
    expect(DUEL_GRID_WIDTH).toBe(7);
    expect(DUEL_GRID_HEIGHT).toBe(5);
    expect(getActiveDuel(state)).not.toBeNull();
    expect(duel.units.filter((u) => u.team === "player")).toHaveLength(1);
    expect(duel.units.filter((u) => u.team === "enemy")).toHaveLength(1);

    const pUnit = duel.units.find((u) => u.isPlayer)!;
    // Out-of-bounds move rejected
    pUnit.x = 0;
    pUnit.y = 0;
    expect(moveDuelUnit(state, pUnit.id, -1, 0).ok).toBe(false);
    expect(moveDuelUnit(state, pUnit.id, 0, -1).ok).toBe(false);
    pUnit.x = 6;
    pUnit.y = 4;
    expect(moveDuelUnit(state, pUnit.id, 7, 4).ok).toBe(false);
    expect(moveDuelUnit(state, pUnit.id, 6, 5).ok).toBe(false);

    // 2. NvM brawl
    const brawlState = makeWorld(3002);
    const brawl = startDuel(brawlState, {
      mode: "brawl",
      enemyCharIds: [enemy1.id, enemy2.id],
      companionCharIds: [ally1.id],
    });
    expect(brawl.units.filter((u) => u.team === "player")).toHaveLength(2);
    expect(brawl.units.filter((u) => u.team === "enemy")).toHaveLength(2);
    // Defeating only 1 enemy keeps brawl ongoing
    const bEnemy0 = brawl.units.find((u) => u.team === "enemy")!;
    bEnemy0.hp = 0;
    bEnemy0.alive = false;
    const bPlayer = brawl.units.find((u) => u.isPlayer)!;
    bPlayer.x = 0;
    bPlayer.y = 2;
    const moveOngoing = moveDuelUnit(brawlState, bPlayer.id, 0, 3);
    expect(moveOngoing.ok).toBe(true);
    expect(brawl.outcome).toBe("ongoing");
    // Defeating remaining enemy ends brawl in win
    const bEnemy1 = brawl.units.find((u) => u.team === "enemy" && u.alive)!;
    bEnemy1.hp = 0;
    bEnemy1.alive = false;
    const outcomeBrawl = completeDuel(brawlState);
    expect(outcomeBrawl.outcome).toBe("win");

    // 3. escort_vip: reaching x === 6 wins even with enemies alive; VIP death loses
    const escortState = makeWorld(3003);
    const escort = startDuel(
      escortState,
      { mode: "escort_vip", enemyCharIds: [enemy1.id] },
      null,
      undefined,
      undefined,
      { customProps: [] }
    );
    const vip = escort.units.find((u) => u.isVip)!;
    expect(vip).toBeDefined();
    expect(vip.hp).toBeGreaterThan(0);
    vip.x = 5;
    vip.y = 2;
    const moveVipWin = moveDuelUnit(escortState, vip.id, 6, 2);
    expect(moveVipWin.ok).toBe(true);
    expect(moveVipWin.outcome).toBe("win");
    expect(escort.outcome).toBe("win");
    expect(escort.units.some((u) => u.team === "enemy" && u.alive)).toBe(true);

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

    // 4. night_raid: noisy actions raise alertLevel and spawn guard reinforcements at threshold
    const raidState = makeWorld(3005);
    const raid = startDuel(
      raidState,
      { mode: "night_raid", enemyCharIds: [enemy1.id] },
      null,
      undefined,
      undefined,
      { alertThreshold: 50, customProps: [{ kind: "pillar", x: 2, y: 2 }] }
    );
    expect(raid.alertLevel).toBe(0);
    expect(raid.reinforcementsSpawned).toBe(0);
    const initialUnits = raid.units.length;

    const rPlayer = raid.units.find((u) => u.isPlayer)!;
    rPlayer.x = 0;
    rPlayer.y = 2;
    const pillar = raid.props.find((p) => p.kind === "pillar")!;
    // Collapsing pillar at (2,2) from (0,2) avoids 3x3 self-stun and adds 45 alert
    const pillarRes = strikeDuelProp(raidState, rPlayer.id, pillar.id, true);
    expect(pillarRes.ok).toBe(true);
    expect(raid.alertLevel).toBeGreaterThanOrEqual(45);

    // Heavy 2-AP card pushes alert over 50 threshold -> spawns reinforcement guard
    rPlayer.hand = ["mc_kuangdao_liuduan"];
    rPlayer.ap = 2;
    rPlayer.qi = 4;
    const rTarget = raid.units.find((u) => u.team === "enemy" && u.alive)!;
    rTarget.x = 1;
    rTarget.y = 2;
    const heavyRes = playDuelCard(raidState, rPlayer.id, "mc_kuangdao_liuduan", 1, 2);
    expect(heavyRes.ok).toBe(true);
    expect(raid.alertLevel).toBeGreaterThanOrEqual(50);
    expect(raid.reinforcementsSpawned).toBeGreaterThanOrEqual(1);
    expect(raid.units.length).toBeGreaterThan(initialUnits);
    expect(raid.units.some((u) => u.id.startsWith("duel_reinforce_"))).toBe(true);
  });

  it("handles all 4 interactive props: table cover/flip push, pillar 3x3 collapse+stun, cliff/parapet instant-KO, and brazier 3-turn burn", () => {
    const state = makeWorld(3010);
    const enemy = Object.values(state.characters).find(
      (c) => c.id !== state.playerCharId && c.alive
    )!;

    // 1. Table blocks ranged projectile & flipDuelProp provides directional cover + pushes adjacent foe
    const duelTable = startDuel(
      state,
      { mode: "duel", enemyCharIds: [enemy.id] },
      null,
      undefined,
      undefined,
      {
        customProps: [
          { kind: "table", x: 2, y: 2 },
          { kind: "parapet", x: 4, y: 2 },
        ],
      }
    );
    const p = duelTable.units.find((u) => u.isPlayer)!;
    const e = duelTable.units.find((u) => u.team === "enemy")!;
    p.x = 1;
    p.y = 2;
    e.x = 3;
    e.y = 2;
    p.hand = ["mc_feibiao_anqi"];
    p.ap = 2;
    const blockedShot = playDuelCard(state, p.id, "mc_feibiao_anqi", e.x, e.y);
    expect(blockedShot.ok).toBe(true);
    expect(blockedShot.damageDealt).toBe(0);

    const tableProp = duelTable.props.find((pr) => pr.kind === "table")!;
    const guardBefore = p.guard;
    const flipRes = flipDuelProp(state, p.id, tableProp.id);
    expect(flipRes.ok).toBe(true);
    expect(tableProp.flipped).toBe(true);
    expect(tableProp.coverDir).toBe("E");
    expect(p.guard).toBeGreaterThan(guardBefore);
    // Enemy at (3,2) was pushed right into parapet at (4,2) -> instant-KO!
    expect(flipRes.triggeredInstantKo).toBe(true);
    expect(e.alive).toBe(false);
    expect(e.hp).toBe(0);
    expect(e.koReason).toBe("cliff_fall");

    // 2. Pillar heavy strike collapses 3x3 rubble + deals damage + 1-turn stun
    const statePillar = makeWorld(3011);
    const duelPillar = startDuel(
      statePillar,
      { mode: "duel", enemyCharIds: [enemy.id] },
      null,
      undefined,
      undefined,
      { customProps: [{ kind: "pillar", x: 3, y: 2 }] }
    );
    const pp = duelPillar.units.find((u) => u.isPlayer)!;
    const ep = duelPillar.units.find((u) => u.team === "enemy")!;
    pp.x = 1;
    pp.y = 2;
    ep.x = 4;
    ep.y = 3; // inside 3x3 of (3,2)
    const hpBefore = ep.hp;
    const pillar = duelPillar.props.find((pr) => pr.kind === "pillar")!;
    const collapseRes = strikeDuelProp(statePillar, pp.id, pillar.id, true);
    expect(collapseRes.ok).toBe(true);
    expect(collapseRes.collapsedPillar).toBe(true);
    expect(pillar.collapsed).toBe(true);
    expect(duelPillar.rubbleTiles).toHaveLength(9);
    expect(ep.hp).toBe(hpBefore - 18);
    expect(ep.stunnedTurns).toBe(1);
    expect(ep.ap).toBe(0);
    expect(moveDuelUnit(statePillar, ep.id, 4, 2).ok).toBe(false);

    // 3. Cliff knockback via martial card triggers instant-KO
    const stateCliff = makeWorld(3012);
    const duelCliff = startDuel(
      stateCliff,
      { mode: "duel", enemyCharIds: [enemy.id] },
      null,
      undefined,
      undefined,
      { customProps: [{ kind: "cliff", x: 6, y: 2 }] }
    );
    const pc = duelCliff.units.find((u) => u.isPlayer)!;
    const ec = duelCliff.units.find((u) => u.team === "enemy")!;
    ec.passives = ec.passives.filter((x) => x !== "bati");
    pc.x = 4;
    pc.y = 2;
    ec.x = 5;
    ec.y = 2;
    pc.hand = ["mc_zhentui_zhang"];
    pc.ap = 2;
    pc.qi = 3;
    const kbRes = playDuelCard(stateCliff, pc.id, "mc_zhentui_zhang", ec.x, ec.y);
    expect(kbRes.ok).toBe(true);
    expect(kbRes.triggeredInstantKo).toBe(true);
    expect(ec.alive).toBe(false);
    expect(ec.hp).toBe(0);
    expect(ec.koReason).toBe("cliff_fall");
    expect(duelCliff.outcome).toBe("win");

    // 4. Brazier strike ignites tile + cardinals for 3 turns dealing burn damage
    const stateBrazier = makeWorld(3013);
    const duelBrazier = startDuel(
      stateBrazier,
      { mode: "duel", enemyCharIds: [enemy.id] },
      null,
      undefined,
      undefined,
      { customProps: [{ kind: "brazier", x: 3, y: 2 }] }
    );
    const pb = duelBrazier.units.find((u) => u.isPlayer)!;
    const eb = duelBrazier.units.find((u) => u.team === "enemy")!;
    pb.x = 1;
    pb.y = 2;
    eb.x = 5;
    eb.y = 2;
    const brazier = duelBrazier.props.find((pr) => pr.kind === "brazier")!;
    const igniteRes = strikeDuelProp(stateBrazier, pb.id, brazier.id, true);
    expect(igniteRes.ok).toBe(true);
    expect(igniteRes.ignitedBrazier).toBe(true);
    expect(brazier.collapsed).toBe(true);
    expect(duelBrazier.burnTiles).toHaveLength(5);
    expect(duelBrazier.burnTiles.every((b) => b.turnsRemaining === 3)).toBe(true);

    // Stepping onto a burn tile deals burn damage immediately
    const ebHpBeforeStep = eb.hp;
    const stepBurn = moveDuelUnit(stateBrazier, eb.id, 4, 2); // (4,2) is east cardinal of (3,2)
    expect(stepBurn.ok).toBe(true);
    expect(eb.hp).toBe(ebHpBeforeStep - 10);

    // Burn hazard ticks down across 3 turns and expires
    stepDuelAiTurn(stateBrazier);
    expect(duelBrazier.burnTiles.every((b) => b.turnsRemaining === 2)).toBe(true);
    endDuelPlayerTurn(stateBrazier);
    stepDuelAiTurn(stateBrazier);
    expect(duelBrazier.burnTiles.every((b) => b.turnsRemaining === 1)).toBe(true);
    endDuelPlayerTurn(stateBrazier);
    stepDuelAiTurn(stateBrazier);
    expect(duelBrazier.burnTiles).toHaveLength(0);
  });

  it("enforces AP=2 limit, Inner-Energy passives (qiRegen, bati, frost_slow, qi_leech), and deterministic 6-8 card deck cycling", () => {
    const stateA = makeWorld(3020);
    const stateB = makeWorld(3020);

    for (const s of [stateA, stateB]) {
      const player = s.characters[s.playerCharId]!;
      const enemy = Object.values(s.characters).find(
        (c) => c.id !== s.playerCharId && c.alive
      )!;
      player.innerArts = ["ia_xuanming", "ia_beiming"]; // frost_slow (+2 qiRegen) + qi_leech (+2 qiRegen)
      player.martialCards = [
        "mc_pifeng_zhan",
        "mc_tujin_ci",
        "mc_xuanwu_dun",
        "mc_lingshe_chan",
        "mc_jinchuang_zhixue",
      ];
      enemy.innerArts = ["ia_jiuyang"]; // bati knockback immunity
    }

    const enemyA = Object.values(stateA.characters).find(
      (c) => c.id !== stateA.playerCharId && c.alive
    )!;
    const enemyB = Object.values(stateB.characters).find(
      (c) => c.id !== stateB.playerCharId && c.alive
    )!;

    const duelA = startDuel(
      stateA,
      { mode: "duel", enemyCharIds: [enemyA.id] },
      null,
      undefined,
      undefined,
      { customProps: [{ kind: "cliff", x: 5, y: 2 }] }
    );
    const duelB = startDuel(
      stateB,
      { mode: "duel", enemyCharIds: [enemyB.id] },
      null,
      undefined,
      undefined,
      { customProps: [{ kind: "cliff", x: 5, y: 2 }] }
    );

    const pA = duelA.units.find((u) => u.isPlayer)!;
    const eA = duelA.units.find((u) => u.team === "enemy")!;
    const pB = duelB.units.find((u) => u.isPlayer)!;

    // Initial hand size = 6 (between 6 and 8), AP = 2, qiRegen = 1 + 2 + 2 = 5
    expect(pA.ap).toBe(DUEL_BASE_AP);
    expect(pA.hand.length).toBe(DUEL_HAND_REFILL_SIZE);
    expect(pA.hand.length).toBeLessThanOrEqual(DUEL_MAX_HAND_SIZE);
    expect(pA.qiRegen).toBe(5);
    expect(pA.passives).toContain("frost_slow");
    expect(pA.passives).toContain("qi_leech");
    expect(eA.passives).toContain("bati");
    // Deterministic deck/hand equivalence for identical seed
    expect(pA.hand).toEqual(pB.hand);
    expect(pA.drawPile).toEqual(pB.drawPile);

    // AP = 2 limit enforcement: 2 orthogonal moves succeed, 3rd move fails
    pA.x = 1;
    pA.y = 2;
    expect(moveDuelUnit(stateA, pA.id, 2, 2).ok).toBe(true);
    expect(moveDuelUnit(stateA, pA.id, 3, 2).ok).toBe(true);
    expect(pA.ap).toBe(0);
    expect(moveDuelUnit(stateA, pA.id, 3, 1).ok).toBe(false);

    // Reset AP for combat passive tests: place adjacent to bati enemy next to cliff (5,2)
    pA.ap = 2;
    eA.x = 4;
    eA.y = 2;
    pA.qi = 3;
    eA.qi = 3;
    pA.hand[0] = "mc_zhentui_zhang"; // knockback: 1, apCost: 1, qiCost: 1
    const hitRes = playDuelCard(stateA, pA.id, "mc_zhentui_zhang", eA.x, eA.y);
    expect(hitRes.ok).toBe(true);
    // bati prevents knockback into cliff
    expect(hitRes.triggeredInstantKo).toBe(false);
    expect(eA.alive).toBe(true);
    expect(eA.x).toBe(4);
    // frost_slow sets frostSlowTurns = 1; qi_leech steals 1 qi (pA spent 1 then gained 1 -> 3; eA 3 -> 2)
    expect(eA.frostSlowTurns).toBe(1);
    expect(eA.qi).toBe(2);
    expect(pA.qi).toBe(3);

    // On enemy turn start, frostSlow reduces AP by 1 (from 2 to 1)
    endDuelPlayerTurn(stateA);
    expect(eA.ap).toBe(1);

    // Deck cycling through drawPile -> discardPile -> deterministic reshuffle
    for (const [s, d] of [
      [stateA, duelA],
      [stateB, duelB],
    ] as const) {
      const pu = d.units.find((u) => u.isPlayer)!;
      const eu = d.units.find((u) => u.team === "enemy")!;
      // Discard all cards in hand and drain drawPile via turns to force deterministic reshuffle
      while (pu.drawPile.length > 0 || pu.hand.length > 0) {
        if (pu.hand.length > 0) {
          discardDuelCard(s, pu.id, pu.hand[0]!);
        } else {
          pu.hp = pu.maxHp;
          eu.hp = eu.maxHp;
          endDuelPlayerTurn(s);
          stepDuelAiTurn(s);
          if (d.deckReshuffles > 0) break;
        }
      }
      if (d.deckReshuffles === 0) {
        endDuelPlayerTurn(s);
        stepDuelAiTurn(s);
      }
    }

    expect(duelA.deckReshuffles).toBeGreaterThan(0);
    expect(duelB.deckReshuffles).toBe(duelA.deckReshuffles);
    expect(duelA.units.find((u) => u.isPlayer)!.hand).toEqual(
      duelB.units.find((u) => u.isPlayer)!.hand
    );
  });

  it("resolves simultaneous 3-stance counter triangle (pojun > lingshe > xuanwu > pojun) with +35% dmg, guard break, and +1 qi", () => {
    const cases: Array<{
      p: DuelStance;
      ai: DuelStance;
      expectedWinner: "player" | "enemy" | "tie";
    }> = [
      { p: "pojun", ai: "lingshe", expectedWinner: "player" },
      { p: "lingshe", ai: "xuanwu", expectedWinner: "player" },
      { p: "xuanwu", ai: "pojun", expectedWinner: "player" },
      { p: "lingshe", ai: "pojun", expectedWinner: "enemy" },
      { p: "xuanwu", ai: "lingshe", expectedWinner: "enemy" },
      { p: "pojun", ai: "xuanwu", expectedWinner: "enemy" },
      { p: "pojun", ai: "pojun", expectedWinner: "tie" },
      { p: "lingshe", ai: "lingshe", expectedWinner: "tie" },
      { p: "xuanwu", ai: "xuanwu", expectedWinner: "tie" },
    ];

    const enemyId = Object.values(makeWorld(3030).characters).find(
      (c) => c.id !== makeWorld(3030).playerCharId && c.alive
    )!.id;

    for (const tc of cases) {
      const state = makeWorld(3031);
      const duel = startDuel(state, { mode: "duel", enemyCharIds: [enemyId] });
      const pu = duel.units.find((u) => u.isPlayer)!;
      const eu = duel.units.find((u) => u.team === "enemy")!;
      // Remove stance_master if present so base 1.35x (+35%) is verified cleanly
      pu.passives = pu.passives.filter((x) => x !== "stance_master");
      eu.passives = eu.passives.filter((x) => x !== "stance_master");
      pu.guard = 10;
      eu.guard = 10;
      pu.qi = 2;
      eu.qi = 2;

      const res = commitStancesAndResolve(state, tc.p, tc.ai);
      expect(res).not.toBeNull();
      expect(res!.winner).toBe(tc.expectedWinner);

      if (tc.expectedWinner === "player") {
        expect(res!.damageMultiplierPlayer).toBeCloseTo(1.35, 5);
        expect(res!.guardBrokenSide).toBe("enemy");
        expect(eu.guard).toBe(0);
        expect(pu.qi).toBe(3);
      } else if (tc.expectedWinner === "enemy") {
        expect(res!.damageMultiplierEnemy).toBeCloseTo(1.35, 5);
        expect(res!.guardBrokenSide).toBe("player");
        expect(pu.guard).toBe(0);
        expect(eu.qi).toBe(3);
      } else {
        expect(res!.damageMultiplierPlayer).toBe(1.0);
        expect(res!.damageMultiplierEnemy).toBe(1.0);
        expect(res!.guardBrokenSide).toBeNull();
        expect(pu.guard).toBe(10);
        expect(eu.guard).toBe(10);
      }
    }

    // Verify +35% card damage scaling when player won the stance clash
    const dmgWinState = makeWorld(3032);
    const dmgTieState = makeWorld(3032);
    for (const s of [dmgWinState, dmgTieState]) {
      const duel = startDuel(s, { mode: "duel", enemyCharIds: [enemyId] });
      const pu = duel.units.find((u) => u.isPlayer)!;
      const eu = duel.units.find((u) => u.team === "enemy")!;
      pu.passives = [];
      eu.passives = [];
      eu.guard = 0;
      pu.x = 3;
      pu.y = 2;
      eu.x = 4;
      eu.y = 2;
      pu.hand = ["mc_pifeng_zhan"];
    }
    commitStancesAndResolve(dmgWinState, "pojun", "lingshe"); // player wins (+35%)
    commitStancesAndResolve(dmgTieState, "pojun", "pojun"); // tie (1.0x)
    const dWin = getActiveDuel(dmgWinState)!;
    const dTie = getActiveDuel(dmgTieState)!;
    const cardWin = playDuelCard(
      dmgWinState,
      dWin.units.find((u) => u.isPlayer)!.id,
      "mc_pifeng_zhan",
      4,
      2
    );
    const cardTie = playDuelCard(
      dmgTieState,
      dTie.units.find((u) => u.isPlayer)!.id,
      "mc_pifeng_zhan",
      4,
      2
    );
    expect(cardWin.damageDealt!).toBe(Math.round(cardTie.damageDealt! * 1.35));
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
    expect(challenger.affinityToPlayer).toBe(affWinBefore + 15 + 20);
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
