import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  attackBattleUnit,
  autoResolveBattle,
  BATTLE_DEFAULT_GATE_HP,
  BATTLE_FIRE_MORALE_LOSS,
  BATTLE_FIRE_TROOP_ATTRITION_RATE,
  BATTLE_GRID_HEIGHT,
  BATTLE_GRID_WIDTH,
  BATTLE_MAX_FIRE_TURNS,
  BATTLE_SUMMER_FIRE_TURNS,
  BATTLE_SUPPLY_CUT_MORALE_LOSS,
  completeBattle,
  deployLadder,
  endBattlePlayerTurn,
  fireAttack,
  getActiveBattle,
  getBattleTile,
  inspectBattleRecognition,
  moveBattleUnit,
  openGateFromInside,
  predictBattleOutcome,
  ramGate,
  resolveBattleRecognition,
  startBattle,
  stepBattleAiTurn,
  syncBattleDuelCutIn,
  triggerBattleDuelCutIn,
} from "../../src/sim/battle";
import {
  evaluateCareerEndgame,
  MERCHANT_ENDGAME_WEALTH_THRESHOLD,
  triggerCareerEndgame,
} from "../../src/sim/career";
import { applyDuelFateChoice, getActiveDuel } from "../../src/sim/duel";
import { evaluateEligibleEvents, startEvent, submitChoice } from "../../src/sim/interpreter/vm";
import { generateBiographyScroll, recordMemoryEdge } from "../../src/sim/memoryGraph";
import { buildPackBundleFromRawFiles, createWorldFromPack } from "../../src/sim/packLoader";
import { DeterministicRNG } from "../../src/sim/rng";
import { ensurePlayerCareerStats } from "../../src/sim/stateStore";
import type { EndgameSpec, SimHooks, TrackId, WorldState } from "../../src/sim/types";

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

function makeWorld(seed = 202604, playerCharId?: string): WorldState {
  const bundle = buildPackBundleFromRawFiles(DAYIN_RAW);
  return createWorldFromPack(bundle, {
    scenarioId: "epic_crack",
    seed,
    playerCharId,
  });
}

function findBattleContext(state: WorldState) {
  const orgs = Object.values(state.organizations);
  const atkOrg = orgs.find((o) => o.track === "court") ?? orgs[0]!;
  const defOrg = orgs.find((o) => o.id !== atkOrg.id && o.track === "court") ?? orgs[1]!;
  const loc =
    Object.values(state.locations).find(
      (l) => l.ownerOrgId === defOrg.id && l.type === "city"
    ) ?? Object.values(state.locations)[0]!;
  const atkChar =
    Object.values(state.characters).find((c) => c.alive && c.orgId === atkOrg.id) ??
    state.characters[state.playerCharId]!;
  const defChar =
    Object.values(state.characters).find(
      (c) => c.alive && c.orgId === defOrg.id && c.id !== atkChar.id
    ) ?? Object.values(state.characters).find((c) => c.alive && c.id !== atkChar.id)!;
  return { atkOrg, defOrg, loc, atkChar, defChar };
}

describe("M4 14x10 Battlefield, Siege Breaching, Fire/Wind, Duel Cut-In, Endgames & Biography Scroll", () => {
  it("enforces 14x10 grid bounds and applies 5-troop RPS and terrain modifiers", () => {
    const state = makeWorld(4001);
    const { atkOrg, defOrg, loc, atkChar, defChar } = findBattleContext(state);

    // Clear commander leadership variability for crisp troop/terrain comparison
    atkChar.stats.command = 60;
    defChar.stats.command = 60;

    const battle = startBattle(
      state,
      {
        attackerOrgId: atkOrg.id,
        defenderOrgId: defOrg.id,
        locationId: loc.id,
        isSiege: false,
        attackerCharId: atkChar.id,
        defenderCharId: defChar.id,
      },
      null,
      undefined,
      undefined,
      {
        playerTeam: "attacker",
        windDir: "E",
        attackerStacks: [
          { type: "halberd", count: 600 },
          { type: "sword_shield", count: 600 },
          { type: "crossbow", count: 600 },
          { type: "heavy_cavalry", count: 600 },
          { type: "dead_squad", count: 600 },
        ],
        defenderStacks: [
          { type: "heavy_cavalry", count: 800 },
          { type: "sword_shield", count: 800 },
        ],
      }
    );

    expect(BATTLE_GRID_WIDTH).toBe(14);
    expect(BATTLE_GRID_HEIGHT).toBe(10);
    expect(battle.grid).toHaveLength(10);
    expect(battle.grid[0]).toHaveLength(14);
    expect(battle.gateOpen).toBe(true);
    expect(getActiveBattle(state)).not.toBeNull();

    const halberd = battle.units.find((u) => u.team === "attacker" && u.troopType === "halberd")!;
    const sword = battle.units.find((u) => u.team === "attacker" && u.troopType === "sword_shield")!;
    const xbow = battle.units.find((u) => u.team === "attacker" && u.troopType === "crossbow")!;
    const cav = battle.units.find((u) => u.team === "attacker" && u.troopType === "heavy_cavalry")!;
    const defCav = battle.units.find((u) => u.team === "defender" && u.troopType === "heavy_cavalry")!;
    const defSword = battle.units.find((u) => u.team === "defender" && u.troopType === "sword_shield")!;

    // Out-of-bounds move rejected
    halberd.x = 0;
    halberd.y = 0;
    expect(moveBattleUnit(state, halberd.id, -1, 0).ok).toBe(false);
    expect(moveBattleUnit(state, halberd.id, 0, -1).ok).toBe(false);

    // Halberd vs Heavy Cavalry beats Sword vs Heavy Cavalry (1.3x vs 1.0x+higher base atk)
    halberd.x = 2;
    halberd.y = 4;
    sword.x = 2;
    sword.y = 6;
    defCav.x = 2;
    defCav.y = 5;
    defCav.troops = 5000;
    defCav.maxTroops = 5000;
    const halberdHit = attackBattleUnit(state, halberd.id, 2, 5, new DeterministicRNG(11));
    const swordHit = attackBattleUnit(state, sword.id, 2, 5, new DeterministicRNG(11));
    expect(halberdHit.ok).toBe(true);
    expect(swordHit.ok).toBe(true);
    expect(halberdHit.damageDealt!).toBeGreaterThan(swordHit.damageDealt!);

    // Crossbow range 2-3 & high_ground bonus
    // In default field grid: (5,5) is high_ground, (5,6) is plain
    xbow.x = 5;
    xbow.y = 6;
    defSword.x = 9;
    defSword.y = 6; // distance 4 -> out of range (max 3)
    expect(attackBattleUnit(state, xbow.id, 9, 6).ok).toBe(false);
    defSword.x = 8;
    defSword.y = 6; // distance 3 -> in range
    const xbowPlain = attackBattleUnit(state, xbow.id, 8, 6, new DeterministicRNG(22));
    expect(xbowPlain.ok).toBe(true);
    xbow.acted = false;
    xbow.x = 5;
    xbow.y = 5; // high_ground
    defSword.x = 8;
    defSword.y = 5;
    defSword.troops = 5000;
    const xbowHigh = attackBattleUnit(state, xbow.id, 8, 5, new DeterministicRNG(22));
    expect(xbowHigh.ok).toBe(true);
    expect(xbowHigh.damageDealt!).toBeGreaterThan(xbowPlain.damageDealt!);

    // Heavy cavalry plain charge bonus vs forest penalty
    cav.x = 1;
    cav.y = 1; // plain
    defSword.x = 3;
    defSword.y = 1; // plain, move cav to (2,1) for charge
    expect(moveBattleUnit(state, cav.id, 2, 1).ok).toBe(true);
    const cavPlainCharge = attackBattleUnit(state, cav.id, 3, 1, new DeterministicRNG(33));
    expect(cavPlainCharge.ok).toBe(true);

    // Now test cav attacking from forest (4,2) to plain (4,1)
    cav.acted = false;
    cav.x = 4;
    cav.y = 2; // forest in default field grid
    cav.moveBudget = cav.maxMove;
    defSword.x = 4;
    defSword.y = 1; // plain
    defSword.troops = 5000;
    const cavForest = attackBattleUnit(state, cav.id, 4, 1, new DeterministicRNG(33));
    expect(cavForest.ok).toBe(true);
    expect(cavPlainCharge.damageDealt!).toBeGreaterThan(cavForest.damageDealt!);
  });

  it("guarantees no-deadlock siege breaching via battering_ram, siege_ladder (-50% def), and dead_squad wall_climb + openGateFromInside (halberd blocks)", () => {
    // 1. Battering ram reduces gateHp 300 -> 0 and opens gate
    const stateRam = makeWorld(4010);
    const ctxRam = findBattleContext(stateRam);
    const siegeRam = startBattle(
      stateRam,
      {
        attackerOrgId: ctxRam.atkOrg.id,
        defenderOrgId: ctxRam.defOrg.id,
        locationId: ctxRam.loc.id,
        isSiege: true,
      },
      null,
      undefined,
      undefined,
      {
        playerTeam: "attacker",
        attackerStacks: [{ type: "sword_shield", count: 900 }],
        defenderStacks: [{ type: "crossbow", count: 400 }],
      }
    );
    expect(siegeRam.isSiege).toBe(true);
    expect(siegeRam.gateHp).toBe(BATTLE_DEFAULT_GATE_HP);
    expect(siegeRam.gateOpen).toBe(false);

    const ramUnit = siegeRam.units.find((u) => u.team === "attacker")!;
    const defWall = siegeRam.units.find((u) => u.team === "defender")!;
    defWall.x = 12;
    defWall.y = 5;
    ramUnit.x = 8;
    ramUnit.y = 4; // adjacent to gate (9,4)
    // Gate blocks movement before breach
    expect(moveBattleUnit(stateRam, ramUnit.id, 9, 4).ok).toBe(false);

    let hits = 0;
    while (!siegeRam.gateOpen && hits < 5) {
      ramUnit.acted = false;
      const res = ramGate(stateRam, ramUnit.id, 9, 4);
      expect(res.ok).toBe(true);
      hits += 1;
    }
    expect(siegeRam.gateHp).toBe(0);
    expect(siegeRam.gateOpen).toBe(true);
    expect(getBattleTile(siegeRam, 9, 4)!.gateOpen).toBe(true);
    // Gate now passable
    expect(moveBattleUnit(stateRam, ramUnit.id, 9, 4).ok).toBe(true);

    // 2. Siege ladder deployment & -50% defense while scaling
    const stateLadder = makeWorld(4011);
    const ctxLad = findBattleContext(stateLadder);
    const siegeLad = startBattle(
      stateLadder,
      {
        attackerOrgId: ctxLad.atkOrg.id,
        defenderOrgId: ctxLad.defOrg.id,
        locationId: ctxLad.loc.id,
        isSiege: true,
      },
      null,
      undefined,
      undefined,
      {
        playerTeam: "attacker",
        attackerStacks: [
          { type: "halberd", count: 700 },
          { type: "sword_shield", count: 800 },
        ],
        defenderStacks: [{ type: "crossbow", count: 600 }],
      }
    );
    const ladHalberd = siegeLad.units.find((u) => u.team === "attacker" && u.troopType === "halberd")!;
    const ladSword = siegeLad.units.find((u) => u.team === "attacker" && u.troopType === "sword_shield")!;
    const ladXbow = siegeLad.units.find((u) => u.team === "defender")!;

    // Plain sword_shield cannot enter wall (9,3) before ladder
    ladSword.x = 8;
    ladSword.y = 3;
    expect(moveBattleUnit(stateLadder, ladSword.id, 9, 3).ok).toBe(false);

    // Halberd deploys ladder at (9,3)
    ladHalberd.x = 8;
    ladHalberd.y = 2;
    const ladRes = deployLadder(stateLadder, ladHalberd.id, 9, 3);
    expect(ladRes.ok).toBe(true);
    expect(getBattleTile(siegeLad, 9, 3)!.ladderDeployed).toBe(true);

    // Measure baseline damage on plain vs scalingWall
    ladXbow.x = 11;
    ladXbow.y = 3;
    const dmgPlain = attackBattleUnit(stateLadder, ladXbow.id, 8, 3, new DeterministicRNG(44));
    expect(dmgPlain.ok).toBe(true);

    ladXbow.acted = false;
    ladSword.troops = 800;
    ladSword.moveBudget = 2;
    expect(moveBattleUnit(stateLadder, ladSword.id, 9, 3).ok).toBe(true);
    expect(ladSword.onWall).toBe(true);
    expect(ladSword.scalingWall).toBe(true);
    const dmgScaling = attackBattleUnit(stateLadder, ladXbow.id, 9, 3, new DeterministicRNG(44));
    expect(dmgScaling.ok).toBe(true);
    // Scaling wall gives -50% defense (+50% dmg) vs plain (+0%), though wall gives 0.8x?
    // Wait: in computeUnitDamage, wall cover is skipped when `defender.scalingWall` is true, and `dmg *= 1.5`!
    expect(dmgScaling.damageDealt!).toBeGreaterThan(dmgPlain.damageDealt!);

    // 3. Dead squad wall climb + halberd block + openGateFromInside
    const stateDead = makeWorld(4012);
    const ctxDead = findBattleContext(stateDead);
    const siegeDead = startBattle(
      stateDead,
      {
        attackerOrgId: ctxDead.atkOrg.id,
        defenderOrgId: ctxDead.defOrg.id,
        locationId: ctxDead.loc.id,
        isSiege: true,
      },
      null,
      undefined,
      undefined,
      {
        playerTeam: "attacker",
        attackerStacks: [{ type: "dead_squad", count: 400 }],
        defenderStacks: [{ type: "halberd", count: 500 }],
      }
    );
    const deadSquad = siegeDead.units.find((u) => u.team === "attacker")!;
    const defHalberd = siegeDead.units.find((u) => u.team === "defender")!;

    // Heavy cavalry cannot scale walls (verify in same/another siege)
    // Halberd guarding adjacent to (9,2) blocks dead_squad wall-climb
    deadSquad.x = 8;
    deadSquad.y = 2;
    defHalberd.x = 10;
    defHalberd.y = 2;
    expect(moveBattleUnit(stateDead, deadSquad.id, 9, 2).ok).toBe(false);

    // Move halberd away -> dead_squad scales wall (9,2) and moves to (9,3) near gate (9,4)
    defHalberd.x = 12;
    defHalberd.y = 8;
    expect(moveBattleUnit(stateDead, deadSquad.id, 9, 2).ok).toBe(true);
    expect(deadSquad.onWall).toBe(true);
    expect(deadSquad.scalingWall).toBe(false);
    deadSquad.moveBudget = 2;
    expect(moveBattleUnit(stateDead, deadSquad.id, 9, 3).ok).toBe(true);
    const openRes = openGateFromInside(stateDead, deadSquad.id);
    expect(openRes.ok).toBe(true);
    expect(siegeDead.gateHp).toBe(0);
    expect(siegeDead.gateOpen).toBe(true);
    expect(getBattleTile(siegeDead, 9, 4)!.gateOpen).toBe(true);
  });

  it("applies forest ambush confusion, ford +35% damage, supply cut drain, and bounded wind-driven fire with summer-rain attenuation", () => {
    const state = makeWorld(4020);
    state.season = "autumn";
    const { atkOrg, defOrg, loc, atkChar, defChar } = findBattleContext(state);

    const battle = startBattle(
      state,
      {
        attackerOrgId: atkOrg.id,
        defenderOrgId: defOrg.id,
        locationId: loc.id,
        isSiege: false,
        attackerCharId: atkChar.id,
        defenderCharId: defChar.id,
      },
      null,
      undefined,
      undefined,
      {
        playerTeam: "attacker",
        windDir: "E",
        attackerStacks: [
          { type: "dead_squad", count: 500 },
          { type: "crossbow", count: 600 },
        ],
        defenderStacks: [
          { type: "sword_shield", count: 900 },
          { type: "sword_shield", count: 900 },
        ],
      }
    );

    const dead = battle.units.find((u) => u.team === "attacker" && u.troopType === "dead_squad")!;
    const xbow = battle.units.find((u) => u.team === "attacker" && u.troopType === "crossbow")!;
    const def1 = battle.units.find((u) => u.team === "defender")!;
    const def2 = battle.units.filter((u) => u.team === "defender")[1]!;

    // 1. Forest ambush: dead_squad moves into forest (4,2) and hides; def1 steps onto (4,2) -> confused 2 turns
    dead.x = 3;
    dead.y = 2;
    expect(moveBattleUnit(state, dead.id, 4, 2).ok).toBe(true);
    expect(dead.hidden).toBe(true);

    def1.x = 5;
    def1.y = 2;
    def1.moveBudget = 2;
    const ambushRes = moveBattleUnit(state, def1.id, 4, 2);
    expect(ambushRes.ok).toBe(true);
    expect(ambushRes.ambushTriggered).toBe(true);
    expect(def1.confusedTurns).toBe(2);
    expect(def1.x).toBe(5);
    expect(def1.y).toBe(2);

    // 2. Ford (+35% incoming damage) vs Plain
    def2.troops = 5000;
    def2.maxTroops = 5000;
    xbow.x = 5;
    xbow.y = 7; // plain
    def2.x = 6;
    def2.y = 7; // plain
    const dmgOnPlain = attackBattleUnit(state, xbow.id, 6, 7, new DeterministicRNG(55));
    expect(dmgOnPlain.ok).toBe(true);

    xbow.acted = false;
    def2.x = 7;
    def2.y = 7; // ford in default field grid
    const dmgOnFord = attackBattleUnit(state, xbow.id, 7, 7, new DeterministicRNG(55));
    expect(dmgOnFord.ok).toBe(true);
    expect(dmgOnFord.damageDealt!).toBeGreaterThanOrEqual(
      Math.round(dmgOnPlain.damageDealt! * 1.3)
    );

    // 3. Supply line cut (-12 morale/turn) & wind-driven fire (3 turns -> scorched, 10% attrition, -8 morale)
    // Put dead_squad at (12,5) and step into defender camp (13,5)
    dead.x = 12;
    dead.y = 5;
    dead.moveBudget = 2;
    expect(moveBattleUnit(state, dead.id, 13, 5).ok).toBe(true);
    expect(battle.defenderSupplyCut).toBe(true);

    // Fire attack onto (10,4) with windDir="E" -> ignites (10,4) and (11,4)
    xbow.acted = false;
    xbow.x = 8;
    xbow.y = 4;
    xbow.troops = 5000;
    xbow.maxTroops = 5000;
    def1.troops = 5000;
    def1.maxTroops = 5000;
    def2.x = 10;
    def2.y = 4; // plain
    def2.troops = 1000;
    def2.maxTroops = 1000;
    battle.defenderMorale = 95;
    const fireRes = fireAttack(state, xbow.id, 10, 4, new DeterministicRNG(1));
    expect(fireRes.ok).toBe(true);
    expect(fireRes.ignitedTiles!).toBeGreaterThanOrEqual(1);
    const fireTile = getBattleTile(battle, 10, 4)!;
    expect(fireTile.fireTurnsRemaining).toBe(BATTLE_MAX_FIRE_TURNS);

    const defMoraleBefore = battle.defenderMorale;
    const defTroopsBefore = def2.troops;
    // Place xbow adjacent at (10,3) so def2 does not move off (10,4) during AI turn
    const windTurn1 = battle.windDir;
    endBattlePlayerTurn(state);
    xbow.x = 10;
    xbow.y = 3;
    stepBattleAiTurn(state); // turn 1 -> 2
    expect(def2.troops).toBe(
      defTroopsBefore - Math.round(def2.maxTroops * BATTLE_FIRE_TROOP_ATTRITION_RATE)
    );
    expect(battle.defenderMorale).toBeLessThanOrEqual(
      defMoraleBefore - BATTLE_FIRE_MORALE_LOSS - BATTLE_SUPPLY_CUT_MORALE_LOSS
    );
    expect(fireTile.fireTurnsRemaining).toBe(2);

    // Tick 2 (turn 2 -> 3)
    endBattlePlayerTurn(state);
    stepBattleAiTurn(state);
    expect(fireTile.fireTurnsRemaining).toBe(1);

    // Tick 3 (turn 3 -> 4): fire expires -> scorched; windDir shifts on turn 4!
    endBattlePlayerTurn(state);
    stepBattleAiTurn(state);
    expect(battle.turn).toBe(4);
    expect(battle.outcome).toBe("ongoing");
    expect(fireTile.fireTurnsRemaining).toBe(0);
    expect(fireTile.scorched).toBe(true);
    expect(fireTile.terrain).toBe("scorched");
    expect(battle.windDir).not.toBe(windTurn1);

    // Scorched tile cannot be re-ignited
    xbow.acted = false;
    const reIgnite = fireAttack(state, xbow.id, 10, 4, new DeterministicRNG(1));
    expect(reIgnite.ok).toBe(true);
    expect(getBattleTile(battle, 10, 4)!.fireTurnsRemaining).toBe(0);

    // 4. Summer rain attenuation: 1-turn cap and 0.25x ignition probability
    const summerState = makeWorld(4021);
    summerState.season = "summer";
    const ctxSum = findBattleContext(summerState);
    const sumBattle = startBattle(
      summerState,
      {
        attackerOrgId: ctxSum.atkOrg.id,
        defenderOrgId: ctxSum.defOrg.id,
        locationId: ctxSum.loc.id,
        isSiege: false,
      },
      null,
      undefined,
      undefined,
      {
        windDir: "E",
        attackerStacks: [{ type: "crossbow", count: 500 }],
        defenderStacks: [{ type: "sword_shield", count: 500 }],
      }
    );
    const sumUnit = sumBattle.units.find((u) => u.team === "attacker")!;
    sumUnit.x = 2;
    sumUnit.y = 4;
    // Find a deterministic RNG whose first roll is < 0.25 so at least 1 tile ignites with 1-turn cap
    let seedHit = 1;
    while (new DeterministicRNG(seedHit).next() >= 0.25) seedHit += 1;
    const sumFire = fireAttack(summerState, sumUnit.id, 3, 4, new DeterministicRNG(seedHit));
    expect(sumFire.ok).toBe(true);
    expect(sumFire.ignitedTiles!).toBeGreaterThanOrEqual(1);
    expect(getBattleTile(sumBattle, 3, 4)!.fireTurnsRemaining).toBe(BATTLE_SUMMER_FIRE_TURNS);
  });

  it("supports Advisor Auto-Resolve (predictBattleOutcome + autoResolveBattle) and MemoryGraph mid-battle recognition", () => {
    // 1. Advisor Auto-Resolve
    const state = makeWorld(4030);
    const { atkOrg, defOrg, loc, atkChar, defChar } = findBattleContext(state);
    const battle = startBattle(
      state,
      {
        attackerOrgId: atkOrg.id,
        defenderOrgId: defOrg.id,
        locationId: loc.id,
        isSiege: false,
        attackerCharId: atkChar.id,
        defenderCharId: defChar.id,
      },
      null,
      undefined,
      undefined,
      {
        playerTeam: "attacker",
        attackerStacks: [{ type: "heavy_cavalry", count: 4000 }],
        defenderStacks: [{ type: "crossbow", count: 300 }],
      }
    );
    const pred = predictBattleOutcome(state, battle);
    expect(pred.winProbability).toBeGreaterThan(0.8);
    expect(pred.predictedWinner).toBe("attacker");
    expect(pred.attackerPower).toBeGreaterThan(pred.defenderPower);
    expect(pred.advisorSummary.length).toBeGreaterThan(0);

    const battlesBefore = state.statsCounters.battlesFought;
    const resolved = autoResolveBattle(state, undefined, new DeterministicRNG(1));
    expect(resolved.ok).toBe(true);
    expect(resolved.outcome).toBe("attacker_win");
    expect(resolved.playerWon).toBe(true);
    expect(loc.ownerOrgId).toBe(atkOrg.id);
    expect(state.statsCounters.battlesFought).toBe(battlesBefore + 1);
    expect(getActiveBattle(state)).toBeNull();

    // 2. MemoryGraph mid-battle recognition (stand_down & defect)
    const recState = makeWorld(4031);
    const rCtx = findBattleContext(recState);
    const player = recState.characters[recState.playerCharId]!;
    player.orgId = rCtx.atkOrg.id;
    player.track = rCtx.atkOrg.track;

    const enemyOfficers = Object.values(recState.characters).filter(
      (c) => c.alive && c.orgId === rCtx.defOrg.id && c.id !== rCtx.defOrg.leaderId
    );
    const defector = enemyOfficers[0]!;
    const standDownOfficer = recState.characters[rCtx.defOrg.leaderId!] ?? enemyOfficers[1]!;

    defector.personality.righteous = 95;
    defector.personality.cautious = 10;
    recordMemoryEdge(recState, defector.id, player.id, "saved_life", 80, "mem.saved");
    recordMemoryEdge(
      recState,
      standDownOfficer.id,
      player.id,
      "mentored",
      50,
      "mem.mentored"
    );

    const rBattle = startBattle(
      recState,
      {
        attackerOrgId: rCtx.atkOrg.id,
        defenderOrgId: rCtx.defOrg.id,
        locationId: rCtx.loc.id,
        isSiege: false,
        attackerCharId: player.id,
        defenderCharId: standDownOfficer.id,
      },
      null,
      undefined,
      undefined,
      {
        playerTeam: "attacker",
        attackerStacks: [{ type: "sword_shield", count: 800 }],
        defenderStacks: [
          { type: "sword_shield", count: 600 },
          { type: "halberd", count: 600 },
        ],
      }
    );
    // Ensure unit[1] belongs to defector
    const defUnit1 = rBattle.units.filter((u) => u.team === "defender")[1]!;
    defUnit1.charId = defector.id;

    const offers = inspectBattleRecognition(recState, player.id);
    expect(offers.length).toBeGreaterThanOrEqual(2);

    const defMoraleBefore = rBattle.defenderMorale;
    const standRes = resolveBattleRecognition(
      recState,
      standDownOfficer.id,
      "stand_down",
      player.id
    );
    expect(standRes.ok).toBe(true);
    expect(rBattle.defenderMorale).toBe(defMoraleBefore - 10);
    expect(
      rBattle.units.find((u) => u.charId === standDownOfficer.id)!.alive
    ).toBe(false);

    const atkMoraleBefore = rBattle.attackerMorale;
    const defectRes = resolveBattleRecognition(recState, defector.id, "defect", player.id);
    expect(defectRes.ok).toBe(true);
    expect(defector.orgId).toBe(player.orgId);
    expect(rBattle.attackerMorale).toBe(atkMoraleBefore + 10);
    expect(defUnit1.team).toBe("attacker");
    expect(defUnit1.isPlayerTeam).toBe(true);
  });

  it("synchronizes bidirectional 14x10 <-> 7x5 Duel Cut-In for win (execute/cripple/spare), defeat (deputy vs rout), and draw", () => {
    // 1. Player wins: execute (-45 morale, dead), cripple (-35, crippled), spare (-25, captured + saved_life)
    for (const fateCase of [
      { fate: "execute" as const, expectedStatus: "dead" as const, shock: 45 },
      { fate: "cripple" as const, expectedStatus: "crippled" as const, shock: 35 },
      { fate: "spare" as const, expectedStatus: "captured" as const, shock: 25 },
    ]) {
      const s = makeWorld(4040);
      const { atkOrg, defOrg, loc, atkChar, defChar } = findBattleContext(s);
      const b = startBattle(
        s,
        {
          attackerOrgId: atkOrg.id,
          defenderOrgId: defOrg.id,
          locationId: loc.id,
          isSiege: false,
          attackerCharId: atkChar.id,
          defenderCharId: defChar.id,
        },
        null,
        undefined,
        undefined,
        { playerTeam: "attacker" }
      );
      const moraleBefore = b.defenderMorale;
      const cut = triggerBattleDuelCutIn(s, {
        challengerCharId: atkChar.id,
        targetCharId: defChar.id,
      });
      expect(cut.ok).toBe(true);
      expect(b.awaitingDuelCutIn).toBe(true);
      expect(getActiveBattle(s)).not.toBeNull();
      expect(getActiveDuel(s)).not.toBeNull();

      // Win the 7x5 duel with chosen fate
      const duel = getActiveDuel(s)!;
      duel.units.find((u) => u.team === "enemy")!.alive = false;
      const duelOut = applyDuelFateChoice(s, fateCase.fate);

      const syncRes = syncBattleDuelCutIn(s, duelOut);
      expect(syncRes.ok).toBe(true);
      expect(syncRes.enemyCommanderStatus).toBe(fateCase.expectedStatus);
      expect(b.defenderCommanderStatus).toBe(fateCase.expectedStatus);
      expect(b.defenderMorale).toBe(moraleBefore - fateCase.shock);
      expect(b.awaitingDuelCutIn).toBe(false);
      if (fateCase.fate === "execute") {
        expect(defChar.alive).toBe(false);
      } else if (fateCase.fate === "spare") {
        expect(
          s.memoryGraph.some(
            (m) =>
              m.fromCharId === defChar.id &&
              m.toCharId === atkChar.id &&
              m.type === "saved_life"
          )
        ).toBe(true);
      }
    }

    // 2. Player defeat with morale > 0 remaining -> -40 morale + defeat adventure + deputy continuation
    const sDefCont = makeWorld(4041);
    const ctxCont = findBattleContext(sDefCont);
    const bCont = startBattle(
      sDefCont,
      {
        attackerOrgId: ctxCont.atkOrg.id,
        defenderOrgId: ctxCont.defOrg.id,
        locationId: ctxCont.loc.id,
        isSiege: false,
        attackerCharId: ctxCont.atkChar.id,
        defenderCharId: ctxCont.defChar.id,
      },
      null,
      undefined,
      undefined,
      {
        playerTeam: "attacker",
        attackerStacks: [
          { type: "sword_shield", count: 800 },
          { type: "halberd", count: 600 },
        ],
      }
    );
    expect(bCont.outcome).toBe("ongoing");
    triggerBattleDuelCutIn(sDefCont, {
      challengerCharId: ctxCont.atkChar.id,
      targetCharId: ctxCont.defChar.id,
    });
    const duelCont = getActiveDuel(sDefCont)!;
    duelCont.units.find((u) => u.isPlayer)!.alive = false;
    duelCont.units.find((u) => u.isPlayer)!.hp = 0;

    const syncCont = syncBattleDuelCutIn(sDefCont, undefined, new DeterministicRNG(7));
    expect(syncCont.ok).toBe(true);
    expect(syncCont.duelOutcome).toBe("lose");
    expect(syncCont.attackerMorale).toBe(45); // 85 - 40
    expect(syncCont.defeatAdventure).toBeDefined();
    expect(syncCont.defeatAdventure!.outcome).not.toBe("death");
    expect(syncCont.battleOutcome).toBe("ongoing");

    // 3. Player defeat with morale <= 40 -> immediate rout (defender_win)
    const sDefRout = makeWorld(4042);
    const ctxRout = findBattleContext(sDefRout);
    const bRout = startBattle(
      sDefRout,
      {
        attackerOrgId: ctxRout.atkOrg.id,
        defenderOrgId: ctxRout.defOrg.id,
        locationId: ctxRout.loc.id,
        isSiege: false,
        attackerCharId: ctxRout.atkChar.id,
        defenderCharId: ctxRout.defChar.id,
      },
      null,
      undefined,
      undefined,
      { playerTeam: "attacker" }
    );
    bRout.attackerMorale = 35;
    triggerBattleDuelCutIn(sDefRout, {
      challengerCharId: ctxRout.atkChar.id,
      targetCharId: ctxRout.defChar.id,
    });
    const duelRout = getActiveDuel(sDefRout)!;
    duelRout.units.find((u) => u.isPlayer)!.alive = false;
    duelRout.units.find((u) => u.isPlayer)!.hp = 0;
    const syncRout = syncBattleDuelCutIn(sDefRout, undefined, new DeterministicRNG(7));
    expect(syncRout.attackerMorale).toBe(0);
    expect(syncRout.battleOutcome).toBe("defender_win");

    // 4. Draw -> -10 morale both sides
    const sDraw = makeWorld(4043);
    const ctxDraw = findBattleContext(sDraw);
    const bDraw = startBattle(
      sDraw,
      {
        attackerOrgId: ctxDraw.atkOrg.id,
        defenderOrgId: ctxDraw.defOrg.id,
        locationId: ctxDraw.loc.id,
        isSiege: false,
        attackerCharId: ctxDraw.atkChar.id,
        defenderCharId: ctxDraw.defChar.id,
      },
      null,
      undefined,
      undefined,
      { playerTeam: "attacker" }
    );
    triggerBattleDuelCutIn(sDraw, {
      challengerCharId: ctxDraw.atkChar.id,
      targetCharId: ctxDraw.defChar.id,
    });
    const syncDraw = syncBattleDuelCutIn(sDraw, {
      ok: true,
      outcome: "draw",
      mode: "duel",
      enemyCharIds: [ctxDraw.defChar.id],
      defeatedEnemyIds: [],
      lootedItems: [],
      silverLooted: 0,
      vipSurvived: true,
      turnsElapsed: 3,
      summary: "平手收兵",
    });
    expect(syncDraw.duelOutcome).toBe("draw");
    expect(bDraw.attackerMorale).toBe(75);
    expect(bDraw.defenderMorale).toBe(75);
    expect(syncDraw.battleOutcome).toBe("ongoing");
  });

  it("evaluates and triggers all 4 career endgames, executes endgame.json VM triggers, and generates detailed BiographyScroll", () => {
    const tracks: TrackId[] = ["court", "sect", "merchant", "outlaw"];

    for (const track of tracks) {
      const state = makeWorld(4050);
      const player = state.characters[state.playerCharId]!;
      const org = Object.values(state.organizations).find((o) => o.track === track)!;
      player.track = track;
      player.orgId = org.id;
      player.rank = 4;

      if (track === "court") {
        const locs = Object.values(state.locations);
        for (const l of locs.slice(0, 20)) {
          l.ownerOrgId = org.id;
        }
      } else if (track === "sect") {
        for (const o of Object.values(state.organizations)) {
          if (o.track === "sect") {
            state.flags[`sect_defeated_${o.id}`] = true;
          }
        }
        for (const l of Object.values(state.locations)) {
          if (l.type === "sect" || l.tags.includes("sect")) {
            l.ownerOrgId = org.id;
          }
        }
      } else if (track === "merchant") {
        player.wealth = MERCHANT_ENDGAME_WEALTH_THRESHOLD + 5000;
        for (const l of Object.values(state.locations)) {
          if (
            l.type === "port" ||
            l.tags.includes("merchant_hub") ||
            l.tags.includes("trade_hub") ||
            l.tags.includes("river_port")
          ) {
            l.ownerOrgId = org.id;
          }
        }
      } else {
        state.flags.imperial_authority_toppled = true;
        for (const l of Object.values(state.locations)) {
          if (
            l.type === "stronghold" ||
            l.tags.includes("outlaw") ||
            l.tags.includes("shadow_hub") ||
            l.tags.includes("imperial_capital") ||
            l.tags.includes("capital_tier") ||
            l.tags.includes("ancient_capital")
          ) {
            l.ownerOrgId = org.id;
          }
        }
      }

      const evalRes = evaluateCareerEndgame(state, player.id);
      expect(evalRes.achieved).toBe(true);
      expect(evalRes.bestTrack).toBe(track);
      expect(evalRes.tracks[track].eligible).toBe(true);

      // Verify corresponding endgame.json IronScript event triggers & invokes onTriggerEndgame
      const eligible = evaluateEligibleEvents(state);
      const expectedEvtId: Record<TrackId, string> = {
        court: "evt_endgame_court_unify",
        sect: "evt_endgame_sect_supreme",
        merchant: "evt_endgame_merchant_hegemon",
        outlaw: "evt_endgame_outlaw_ascend",
      };
      const evtMatch = eligible.find((m) => m.event.id === expectedEvtId[track]);
      expect(evtMatch).toBeDefined();

      let hookedEndgame: EndgameSpec | null = null;
      const hooks: SimHooks = {
        onTriggerEndgame: (_s, spec) => {
          hookedEndgame = spec;
        },
      };
      const vmRes = startEvent(state, evtMatch!.event, evtMatch!.scopeBindings, hooks);
      expect(vmRes.status).toBe("endgame");
      expect(hookedEndgame).not.toBeNull();
      expect(hookedEndgame!.track).toBe(track);

      // Trigger career endgame & generate BiographyScroll (AI statsCounters must not pollute player's bio)
      state.statsCounters.battlesFought = 99;
      ensurePlayerCareerStats(state).battlesParticipated = 7;
      ensurePlayerCareerStats(state).duelsWon = 5;
      const buddy = Object.values(state.characters).find(
        (c) => c.id !== player.id && c.alive
      )!;
      recordMemoryEdge(state, buddy.id, player.id, "saved_life", 60, "mem.bio_test");

      const endRes = triggerCareerEndgame(state, track);
      expect(endRes.track).toBe(track);
      expect(state.endgameResult).toEqual(endRes);
      expect(state.autoPauseReason).toBe("endgame");

      const bio = generateBiographyScroll(state, player.id, track);
      expect(bio.championCharId).toBe(player.id);
      expect(bio.careerTrack).toBe(track);
      expect(bio.yearsLived).toBeGreaterThan(0);
      expect(bio.majorBattles).toBe(7);
      expect(bio.duelsWon).toBe(5);
      expect(bio.keyBonds.length).toBeGreaterThan(0);
      expect(bio.achievements.length).toBeGreaterThan(0);
      expect(bio.summaryText).toContain(player.name);
      expect(bio.summaryText).toContain(endRes.biography.endingTitle);
    }

    // Verify endgame.json start_battle event continuation (evt_war_field_clash)
    const vmBattleState = makeWorld(4060);
    const vmPlayer = vmBattleState.characters[vmBattleState.playerCharId]!;
    vmPlayer.track = "court";
    vmPlayer.rank = 3;
    const fieldEvt = vmBattleState.events.find((e) => e.id === "evt_war_field_clash")!;
    expect(fieldEvt).toBeDefined();

    const { defOrg, loc, defChar } = findBattleContext(vmBattleState);
    const battleHooks: SimHooks = {
      onStartBattle: (s, spec, cont) => {
        startBattle(s, spec, cont);
      },
    };
    const startRes = startEvent(
      vmBattleState,
      fieldEvt,
      {
        enemyGeneral: defChar.id,
        battlefield: loc.id,
        enemyOrg: defOrg.id,
        hero: vmPlayer.id,
      },
      battleHooks
    );
    expect(startRes.status).toBe("paused_choice");
    const choiceRes = submitChoice(vmBattleState, 0, battleHooks);
    expect(choiceRes.status).toBe("suspended_hook");
    const activeBat = getActiveBattle(vmBattleState)!;
    expect(activeBat).not.toBeNull();

    const cmdBefore = vmPlayer.stats.command;
    const wealthBefore = vmPlayer.wealth;
    activeBat.outcome = "attacker_win";
    const completeOut = completeBattle(vmBattleState, battleHooks);
    expect(completeOut.playerWon).toBe(true);
    expect(vmPlayer.stats.command).toBe(cmdBefore + 4);
    expect(vmPlayer.wealth).toBe(wealthBefore + 800 + (completeOut.silverSpoils ?? 0));
  });
});
