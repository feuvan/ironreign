import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  attackBattleUnit,
  endBattlePlayerTurn,
  fireAttack,
  getEnemyZocCells,
  getReachableBattleCells,
  previewBattleAttack,
  previewFireSpreadCells,
  startBattle,
  stepBattleAiTurn,
  syncBattleDuelCutIn,
} from "../../src/sim/battle";
import {
  AI_DUEL_DECLINE_MORALE_FLOOR,
  BOND_RALLY_TURN_CAP,
  canTriggerBattleParley,
  computeCombinedTacticalAttackMultiplier,
  computeFormationModifiers,
  evaluateAiProactiveDuelChallenge,
  evaluateUnitBondSupport,
  FORMATION_SWITCH_SP_COST,
  getFormationCounterTag,
  getUnlockedFormations,
  NEW_SYSTEM_ATTACK_MULTIPLIER_CAP,
  PARLEY_DEFECT_TROOP_CAP,
  PARLEY_SP_COST,
  respondToAiDuelChallenge,
  switchBattleFormation,
  syncBattleParleyCutIn,
  triggerBattleParleyCutIn,
} from "../../src/sim/battleTactics";
import { applyDuelFateChoice, getActiveDuel } from "../../src/sim/duel";
import { recordMemoryEdge } from "../../src/sim/memoryGraph";
import { buildPackBundleFromRawFiles, createWorldFromPack } from "../../src/sim/packLoader";
import { DeterministicRNG } from "../../src/sim/rng";
import { cloneWorldState } from "../../src/sim/stateStore";
import type { BattleFormationId, WorldState } from "../../src/sim/types";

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

function makeWorld(seed = 35001): WorldState {
  return createWorldFromPack(BUNDLE, {
    scenarioId: "epic_crack",
    playerCharId: "char_shen_qingqiu",
    seed,
  });
}

describe("v0.35.0 Battle Formations, Bond Support, Parley Cut-In & AI Proactive Duel", () => {
  it("enforces 4-formation counter cycle, Tactics unlock tiers, 12-SP per-turn switch limit, AI adaptation, and <=1.30x cap", () => {
    const state = makeWorld(35010);
    const player = state.characters[state.playerCharId]!;
    player.traits = [];
    player.treasures = [];
    player.equippedWeaponId = undefined;
    player.equippedArmorId = undefined;
    player.equippedSteedId = undefined;

    // 1. Tactics unlock progression (Rank 1 -> 20, Rank 2 -> 40 >= 35, Rank 3 -> 60 >= 60)
    player.arts.tactics = 1;
    expect(getUnlockedFormations(state, player)).toEqual(["spearhead", "square"]);
    player.arts.tactics = 2;
    expect(getUnlockedFormations(state, player)).toEqual(["spearhead", "square", "crane_wing"]);
    player.arts.tactics = 3;
    expect(getUnlockedFormations(state, player)).toEqual([
      "spearhead",
      "square",
      "crane_wing",
      "goose_flight",
    ]);

    // 2. Exact 4-way RPS counter cycle: spearhead -> crane_wing -> square -> goose_flight -> spearhead (+12%)
    const cycle: Array<[BattleFormationId, BattleFormationId]> = [
      ["spearhead", "crane_wing"],
      ["crane_wing", "square"],
      ["square", "goose_flight"],
      ["goose_flight", "spearhead"],
    ];
    for (const [winner, loser] of cycle) {
      expect(getFormationCounterTag(winner, loser)).toBe("advantage");
      expect(getFormationCounterTag(loser, winner)).toBe("disadvantage");
      expect(getFormationCounterTag(winner, winner)).toBe("neutral");
      expect(computeFormationModifiers(winner, loser).atkMult).toBeCloseTo(1.12, 4);
      expect(computeFormationModifiers(loser, winner).atkMult).toBeCloseTo(0.92, 4);
    }

    // 3. Combined new-system attack multiplier ceiling <= 1.30
    const maxForm = computeFormationModifiers("goose_flight", "spearhead", "crossbow");
    expect(computeCombinedTacticalAttackMultiplier(maxForm.atkMult, 1.22)).toBeLessThanOrEqual(
      NEW_SYSTEM_ATTACK_MULTIPLIER_CAP
    );
    expect(computeCombinedTacticalAttackMultiplier(1.12, 1.22)).toBe(1.3);

    // 4. Switch formation costs 12 SP, respects Tactics unlock & once-per-turn cap, and AI adapts on its turn
    player.arts.tactics = 1;
    const enemyCmd = state.characters["char_zhou_jin"]!;
    enemyCmd.arts.tactics = 5;
    const battle = startBattle(
      state,
      {
        attackerOrgId: "org_shuofang_zhen",
        defenderOrgId: "org_dayin_court",
        locationId: "loc_luodu",
        isSiege: false,
        attackerCharId: player.id,
        defenderCharId: enemyCmd.id,
      },
      null,
      new DeterministicRNG(35011),
      undefined,
      {
        playerTeam: "attacker",
        attackerStacks: [{ type: "sword_shield", count: 800 }],
        defenderStacks: [{ type: "sword_shield", count: 800 }],
      }
    );

    // Locked formation rejected
    battle.attackerFormation = "square";
    battle.stratagemPoints.attacker = 40;
    expect(switchBattleFormation(state, "attacker", "crane_wing").ok).toBe(false);
    expect(battle.stratagemPoints.attacker).toBe(40);

    // Same formation rejected
    expect(switchBattleFormation(state, "attacker", "square").ok).toBe(false);

    // Valid switch to spearhead spends 12 SP and locks further switch this turn
    const sw = switchBattleFormation(state, "attacker", "spearhead");
    expect(sw.ok).toBe(true);
    expect(battle.attackerFormation).toBe("spearhead");
    expect(battle.stratagemPoints.attacker).toBe(40 - FORMATION_SWITCH_SP_COST);
    expect(battle.formationSwitchedThisTurn).toBe(true);
    expect(switchBattleFormation(state, "attacker", "square").ok).toBe(false);

    // AI adapts to counter player's spearhead -> goose_flight (unlocked by Zhou Jin's Tactics 5)
    battle.defenderFormation = "square";
    battle.stratagemPoints.defender = 50;
    endBattlePlayerTurn(state, new DeterministicRNG(35012));
    stepBattleAiTurn(state, new DeterministicRNG(35013));
    expect(battle.defenderFormation).toBe("goose_flight");
    // Turn returns to player -> formation switch unlocked again
    expect(battle.formationSwitchedThisTurn).toBe(false);
  });

  it("computes bonded pincer/guard/rally with per-turn +6 morale cap, preview=execution parity, and ZoC/fire exports", () => {
    const state = makeWorld(35020);
    const player = state.characters[state.playerCharId]!;
    const allyCandidates = Object.values(state.characters).filter(
      (c) => c.alive && c.id !== player.id && c.id !== "char_zhou_jin"
    );
    const swornChar = allyCandidates[0]!;
    const mentorChar = allyCandidates[1]!;
    const saviorChar = allyCandidates[2]!;
    const companionChar = allyCandidates[3]!;

    player.swornSiblings = [swornChar.id];
    player.masterId = mentorChar.id;
    recordMemoryEdge(state, saviorChar.id, player.id, "saved_life", 45, "memory.test_savior");
    state.playerCompanions = [companionChar.id];

    const battle = startBattle(
      state,
      {
        attackerOrgId: "org_shuofang_zhen",
        defenderOrgId: "org_dayin_court",
        locationId: "loc_luodu",
        isSiege: false,
        attackerCharId: player.id,
        defenderCharId: "char_zhou_jin",
      },
      null,
      new DeterministicRNG(35021),
      undefined,
      {
        playerTeam: "attacker",
        windDir: "E",
        attackerStacks: [
          { type: "sword_shield", count: 800 },
          { type: "halberd", count: 600 },
          { type: "dead_squad", count: 400 },
        ],
        defenderStacks: [
          { type: "sword_shield", count: 700 },
          { type: "crossbow", count: 120 },
          { type: "halberd", count: 120 },
        ],
      }
    );

    const atkMain = battle.units.find((u) => u.id === "bat_atk_1")!;
    const atkPartner = battle.units.find((u) => u.id === "bat_atk_2")!;
    const atkDead = battle.units.find((u) => u.id === "bat_atk_3")!;
    const def1 = battle.units.find((u) => u.id === "bat_def_1")!;
    const def2 = battle.units.find((u) => u.id === "bat_def_2")!;
    const def3 = battle.units.find((u) => u.id === "bat_def_3")!;

    // Place on clean plains away from river/forest/high ground
    atkMain.x = 3;
    atkMain.y = 5;
    atkMain.charId = player.id;
    def1.x = 4;
    def1.y = 5;
    atkPartner.x = 5;
    atkPartner.y = 5; // adjacent to def1 -> pincer!
    atkDead.x = 1;
    atkDead.y = 1;
    def2.x = 11;
    def2.y = 8;
    def3.x = 12;
    def3.y = 8;

    // 1. Verify all 4 bond tiers in evaluateUnitBondSupport (#9 frozen multipliers: 1.22 / 1.15 / 1.10 / 1.10)
    atkPartner.charId = swornChar.id;
    expect(evaluateUnitBondSupport(state, battle, atkMain, def1)).toMatchObject({
      bondKind: "sworn",
      pincerAtkMult: 1.22,
    });
    atkPartner.charId = mentorChar.id;
    expect(evaluateUnitBondSupport(state, battle, atkMain, def1)).toMatchObject({
      bondKind: "mentor",
      pincerAtkMult: 1.15,
    });
    atkPartner.charId = saviorChar.id;
    expect(evaluateUnitBondSupport(state, battle, atkMain, def1)).toMatchObject({
      bondKind: "savior",
      pincerAtkMult: 1.1,
    });
    atkPartner.charId = companionChar.id;
    expect(evaluateUnitBondSupport(state, battle, atkMain, def1)).toMatchObject({
      bondKind: "companion",
      pincerAtkMult: 1.1,
    });

    // 2. Verify adjacent guard 0.85x reduces counterattack damage
    atkPartner.charId = swornChar.id;
    atkPartner.x = 0;
    atkPartner.y = 0; // far away -> baseline counter damage
    battle.attackerFormation = "spearhead";
    battle.defenderFormation = "crane_wing";
    const previewNoGuard = previewBattleAttack(state, atkMain.id, def1.x, def1.y)!;
    expect(previewNoGuard.commanderAuraApplied).toBe(true);
    expect(previewNoGuard.formationTag).toBe("advantage");
    expect(previewNoGuard.bondKind).toBeNull();

    atkPartner.x = 2;
    atkPartner.y = 5; // adjacent to atkMain -> 0.85x guard on counterattack!
    expect(evaluateUnitBondSupport(state, battle, atkMain, def1).counterGuardMult).toBe(0.85);
    const previewWithGuard = previewBattleAttack(state, atkMain.id, def1.x, def1.y)!;
    expect(previewWithGuard.counterDamage).toBeLessThan(previewNoGuard.counterDamage);

    // 3. Exact Preview = Execution parity (same RNG seed => exact damage & exact counterattack equality)
    const counterParityState = cloneWorldState(state);
    const cpPreview = previewBattleAttack(counterParityState, atkMain.id, def1.x, def1.y)!;
    const cpMinFloor = Math.max(4, Math.min(15, Math.ceil(atkMain.troops * 0.35)));
    let exactSeed = 1;
    for (let s = 1; s < 5000; s++) {
      const v = 0.92 + new DeterministicRNG(s).next() * 0.16;
      if (Math.max(cpMinFloor, Math.round(cpPreview.expectedLoss * v)) === cpPreview.expectedLoss) {
        exactSeed = s;
        break;
      }
    }
    const exactVar = 0.92 + new DeterministicRNG(exactSeed).next() * 0.16;
    const cpRes = attackBattleUnit(
      counterParityState,
      atkMain.id,
      def1.x,
      def1.y,
      new DeterministicRNG(exactSeed)
    );
    expect(cpRes.ok).toBe(true);
    expect(cpRes.damageDealt).toBe(
      Math.max(cpMinFloor, Math.round(cpPreview.expectedLoss * exactVar))
    );
    expect(cpRes.counterDamageTaken).toBe(Math.max(4, Math.round(cpPreview.counterDamage * exactVar)));

    // Also verify exact formula parity with sworn pincer + formation on seed 77
    atkPartner.x = 5;
    atkPartner.y = 5;
    const previewPincer = previewBattleAttack(state, atkMain.id, def1.x, def1.y)!;
    expect(previewPincer.bondKind).toBe("sworn");
    expect(previewPincer.expectedLoss).toBeGreaterThan(previewNoGuard.expectedLoss);
    const variance77 = 0.92 + new DeterministicRNG(77).next() * 0.16;
    const minFloor77 = Math.max(4, Math.min(15, Math.ceil(atkMain.troops * 0.35)));
    const execRes = attackBattleUnit(state, atkMain.id, def1.x, def1.y, new DeterministicRNG(77));
    expect(execRes.ok).toBe(true);
    expect(execRes.damageDealt).toBe(
      Math.max(minFloor77, Math.round(previewPincer.expectedLoss * variance77))
    );

    // 4. Per-turn morale rally cap (+6 max per turn even across cloneWorldState and multiple kills)
    let cloned = cloneWorldState(state);
    const b2 = cloned.pendingBattle!;
    b2.attackerMorale = 70;
    const a1 = b2.units.find((u) => u.id === "bat_atk_1")!;
    const a2 = b2.units.find((u) => u.id === "bat_atk_2")!;
    const e2 = b2.units.find((u) => u.id === "bat_def_2")!;
    a1.acted = false;
    a2.acted = false;
    a1.x = 10;
    a1.y = 8;
    a2.x = 11;
    a2.y = 7; // adjacent to e2 (11,8) -> sworn pincer (+4 morale)
    e2.troops = 30;
    attackBattleUnit(cloned, a1.id, e2.x, e2.y, new DeterministicRNG(88));
    expect(b2.attackerMorale).toBe(74);

    // Clone again and score a second sworn pincer kill same turn (+4 raw -> clamped to +2 remaining = +6 cap!)
    cloned = cloneWorldState(cloned);
    const b3 = cloned.pendingBattle!;
    const a1b = b3.units.find((u) => u.id === "bat_atk_1")!;
    const a2b = b3.units.find((u) => u.id === "bat_atk_2")!;
    const e3b = b3.units.find((u) => u.id === "bat_def_3")!;
    a1b.acted = false;
    a2b.acted = false;
    a1b.x = 11;
    a1b.y = 8;
    a2b.x = 12;
    a2b.y = 7; // adjacent to e3 (12,8)
    e3b.troops = 30;
    attackBattleUnit(cloned, a1b.id, e3b.x, e3b.y, new DeterministicRNG(89));
    expect(b3.attackerMorale).toBe(70 + BOND_RALLY_TURN_CAP);

    // 5. ZoC & fire spread single-source exports
    const zocRegular = getEnemyZocCells(state, battle, atkMain);
    expect(zocRegular.some((c) => c.x === 3 && c.y === 5)).toBe(true);
    expect(zocRegular.every((c) => !c.lethal)).toBe(true);
    expect(getEnemyZocCells(state, battle, atkDead)).toEqual([]); // field map has no walls -> dead_squad unaffected

    const fireCells = previewFireSpreadCells(battle, 2, 5);
    expect(fireCells).toEqual([
      { x: 2, y: 5 },
      { x: 3, y: 5 },
      { x: 4, y: 5 },
    ]);
    // River tile is excluded from wind fire spread
    battle.grid[5]![3]!.terrain = "river";
    const fireWithRiver = previewFireSpreadCells(battle, 2, 5);
    expect(fireWithRiver.some((c) => c.x === 3 && c.y === 5)).toBe(false);
    // And actual fireAttack never ignites the river tile
    atkMain.acted = false;
    atkMain.x = 1;
    atkMain.y = 5;
    battle.stratagemPoints.attacker = 50;
    state.season = "autumn";
    fireAttack(state, atkMain.id, 2, 5, new DeterministicRNG(123));
    expect(battle.grid[5]![3]!.fireTurnsRemaining).toBe(0);
  });

  it("aligns getEnemyZocCells lethal wall blocking 1:1 with getReachableBattleCells across plain and siege boards", () => {
    // 1. Plain field board: regular unit stopped by ZoC; dead_squad passes freely past enemy halberd
    const fieldState = makeWorld(35025);
    const fieldBattle = startBattle(
      fieldState,
      {
        attackerOrgId: "org_shuofang_zhen",
        defenderOrgId: "org_dayin_court",
        locationId: "loc_luodu",
        isSiege: false,
        attackerCharId: fieldState.playerCharId,
        defenderCharId: "char_zhou_jin",
      },
      null,
      new DeterministicRNG(35026),
      undefined,
      {
        playerTeam: "attacker",
        attackerStacks: [
          { type: "sword_shield", count: 700 },
          { type: "dead_squad", count: 400 },
        ],
        defenderStacks: [{ type: "halberd", count: 700 }],
      }
    );
    const fSword = fieldBattle.units.find((u) => u.troopType === "sword_shield")!;
    const fDead = fieldBattle.units.find((u) => u.troopType === "dead_squad")!;
    const fHalberd = fieldBattle.units.find((u) => u.team === "defender")!;
    for (let y = 3; y <= 6; y++) {
      for (let x = 2; x <= 6; x++) {
        fieldBattle.grid[y]![x]!.terrain = "plain";
      }
    }
    fSword.x = 2;
    fSword.y = 5;
    fSword.moveBudget = 4;
    fDead.x = 2;
    fDead.y = 4;
    fDead.moveBudget = 4;
    fHalberd.x = 4;
    fHalberd.y = 5;

    // Regular sword_shield: ZoC includes (3,5) without lethal, and halts traversal directly through ZoC
    const swordZoc = getEnemyZocCells(fieldState, fieldBattle, fSword);
    expect(swordZoc.some((c) => c.x === 3 && c.y === 5 && !c.lethal)).toBe(true);
    const swordReach = getReachableBattleCells(fieldState, fSword.id);
    expect(swordReach.some((c) => c.x === 3 && c.y === 5)).toBe(true);
    expect(swordReach.some((c) => c.x === 5 && c.y === 5)).toBe(false);

    // Dead squad on plain: zero ZoC cells returned, and can pass right past halberd at (4,5) to reach (5,4)
    expect(getEnemyZocCells(fieldState, fieldBattle, fDead)).toEqual([]);
    const deadPlainReach = getReachableBattleCells(fieldState, fDead.id);
    expect(deadPlainReach.some((c) => c.x === 5 && c.y === 4)).toBe(true);

    // 2. Siege wall board: halberd guarding wall blocks wall tiles within dist <= 1 (lethal: true)
    const siegeState = makeWorld(35027);
    const siegeBattle = startBattle(
      siegeState,
      {
        attackerOrgId: "org_shuofang_zhen",
        defenderOrgId: "org_dayin_court",
        locationId: "loc_luodu",
        isSiege: true,
        attackerCharId: siegeState.playerCharId,
        defenderCharId: "char_zhou_jin",
      },
      null,
      new DeterministicRNG(35028),
      undefined,
      {
        playerTeam: "attacker",
        attackerStacks: [{ type: "dead_squad", count: 400 }],
        defenderStacks: [{ type: "halberd", count: 700 }],
      }
    );
    const sDead = siegeBattle.units.find((u) => u.team === "attacker")!;
    const sHalberd = siegeBattle.units.find((u) => u.team === "defender")!;
    sDead.x = 8;
    sDead.y = 2;
    sDead.moveBudget = 4;
    sHalberd.x = 10;
    sHalberd.y = 2; // adjacent to wall tile (9,2) only

    const guardZoc = getEnemyZocCells(siegeState, siegeBattle, sDead);
    expect(guardZoc).toEqual([{ x: 9, y: 2, lethal: true }]);
    const guardReach = getReachableBattleCells(siegeState, sDead.id);
    expect(guardReach.some((c) => c.x === 9 && c.y === 2)).toBe(false);
    expect(guardReach.some((c) => c.x === 9 && c.y === 1)).toBe(true);
    expect(guardReach.some((c) => c.x === 9 && c.y === 3)).toBe(true);

    // 3. Dead squad standing adjacent (dist === 1) to non-confused enemy halberd -> ALL wall tiles blocked!
    sHalberd.x = 8;
    sHalberd.y = 3; // dist 1 from sDead (8,2)
    const pinnedZoc = getEnemyZocCells(siegeState, siegeBattle, sDead);
    const allWallTiles = siegeBattle.grid.flat().filter((tile) => tile.terrain === "wall");
    expect(pinnedZoc.length).toBe(allWallTiles.length);
    expect(pinnedZoc.every((c) => c.lethal === true)).toBe(true);
    const pinnedReach = getReachableBattleCells(siegeState, sDead.id);
    expect(pinnedReach.some((c) => siegeBattle.grid[c.y]?.[c.x]?.terrain === "wall")).toBe(false);

    // 4. Confused enemy halberd no longer blocks dead_squad wall scaling
    sHalberd.confusedTurns = 1;
    expect(getEnemyZocCells(siegeState, siegeBattle, sDead)).toEqual([]);
    const unpinnedReach = getReachableBattleCells(siegeState, sDead.id);
    expect(unpinnedReach.some((c) => c.x === 9 && c.y === 2)).toBe(true);
  });

  it("gates and resolves mid-battle Field Parley (defect <=900 cap, rout with nearby shock, lose +8 enemy morale)", () => {
    const base = makeWorld(35030);
    const enemyOfficers = Object.values(base.characters).filter(
      (c) => c.alive && c.id !== base.playerCharId && c.id !== "char_zhou_jin" && c.orgId === "org_dayin_court"
    );
    const subOfficer = enemyOfficers.find((c) => c.id !== base.organizations["org_dayin_court"]?.leaderId)!;
    subOfficer.rank = 1;
    subOfficer.personality.righteous = 40;
    subOfficer.affinityToPlayer = 55;

    const battle = startBattle(
      base,
      {
        attackerOrgId: "org_shuofang_zhen",
        defenderOrgId: "org_dayin_court",
        locationId: "loc_luodu",
        isSiege: false,
        attackerCharId: base.playerCharId,
        defenderCharId: "char_zhou_jin",
      },
      null,
      new DeterministicRNG(35031),
      undefined,
      {
        playerTeam: "attacker",
        attackerStacks: [{ type: "sword_shield", count: 800 }],
        defenderStacks: [
          { type: "sword_shield", count: 800 },
          { type: "halberd", count: 1400 },
          { type: "crossbow", count: 500 },
        ],
      }
    );

    const atk = battle.units.find((u) => u.id === "bat_atk_1")!;
    const defLeader = battle.units.find((u) => u.id === "bat_def_1")!;
    const defSub = battle.units.find((u) => u.id === "bat_def_2")!;
    const defNear = battle.units.find((u) => u.id === "bat_def_3")!;
    defSub.charId = subOfficer.id;
    atk.x = 4;
    atk.y = 5;
    defLeader.x = 5;
    defLeader.y = 5;
    defSub.x = 9;
    defSub.y = 5;
    defNear.x = 6;
    defNear.y = 6;

    // 1. Leader is immune
    battle.defenderMorale = 50;
    expect(canTriggerBattleParley(base, atk.id, defLeader.id).ok).toBe(false);

    // 2. Range > 2 rejected
    expect(canTriggerBattleParley(base, atk.id, defSub.id).ok).toBe(false);

    // 3. Move within range 2, test high morale & >55% troops rejected
    defSub.x = 6;
    defSub.y = 5;
    battle.defenderMorale = 85;
    defSub.morale = 85;
    defSub.troops = 1200; // 1200 / 1400 > 55%
    expect(canTriggerBattleParley(base, atk.id, defSub.id).ok).toBe(false);

    // 4. Blood feud >= 60 blocks parley even when low morale
    defSub.morale = 50;
    const feudState = cloneWorldState(base);
    recordMemoryEdge(feudState, subOfficer.id, feudState.playerCharId, "slain_kin_or_master", 65, "memory.feud");
    expect(canTriggerBattleParley(feudState, atk.id, defSub.id).ok).toBe(false);

    // 5. SP < 22 blocked
    const lowSpState = cloneWorldState(base);
    lowSpState.pendingBattle!.stratagemPoints!.attacker = PARLEY_SP_COST - 1;
    expect(canTriggerBattleParley(lowSpState, atk.id, defSub.id).ok).toBe(false);

    // 6. Branch A: Win + low loyalty + high affinity -> defection retains 60% capped at 900, morale = 68
    // 6a: 1200 troops -> floor(1200 * 0.6) = 720 (< 900 cap), morale = 68
    const defectState720 = cloneWorldState(base);
    defectState720.pendingBattle!.stratagemPoints!.attacker = 40;
    const trigA = triggerBattleParleyCutIn(defectState720, atk.id, defSub.id, new DeterministicRNG(35032));
    expect(trigA.ok).toBe(true);
    expect(trigA.debate?.stakeKind).toBe("battle_parley");
    expect(defectState720.pendingBattle!.stratagemPoints!.attacker).toBe(40 - PARLEY_SP_COST);
    expect(defectState720.pendingBattle!.parleyUsed).toBe(true);
    const syncDefect720 = syncBattleParleyCutIn(defectState720, { won: true });
    expect(syncDefect720.ok).toBe(true);
    expect(syncDefect720.resultKind).toBe("defect");
    const converted720 = defectState720.pendingBattle!.units.find((u) => u.id === defSub.id)!;
    expect(converted720.team).toBe("attacker");
    expect(converted720.isPlayerTeam).toBe(true);
    expect(converted720.troops).toBe(720);
    expect(converted720.morale).toBe(68);

    // 6b: 1800 troops -> floor(1800 * 0.6) = 1080 -> capped at 900
    const defectStateCap = cloneWorldState(base);
    defectStateCap.pendingBattle!.stratagemPoints!.attacker = 40;
    defectStateCap.pendingBattle!.units.find((u) => u.id === defSub.id)!.troops = 1800;
    defectStateCap.pendingBattle!.units.find((u) => u.id === defSub.id)!.maxTroops = 1800;
    expect(triggerBattleParleyCutIn(defectStateCap, atk.id, defSub.id).ok).toBe(true);
    const syncDefectCap = syncBattleParleyCutIn(defectStateCap, { won: true });
    expect(syncDefectCap.resultKind).toBe("defect");
    expect(defectStateCap.pendingBattle!.units.find((u) => u.id === defSub.id)!.troops).toBe(
      PARLEY_DEFECT_TROOP_CAP
    );

    // 7. Branch B: Win + low affinity -> rout & adjacent (dist 1) enemy morale drops by -10 (dist 2 unaffected)
    const routState = cloneWorldState(base);
    routState.characters[subOfficer.id]!.affinityToPlayer = -10;
    routState.pendingBattle!.stratagemPoints!.attacker = 40;
    const nearUnit = routState.pendingBattle!.units.find((u) => u.id === defNear.id)!;
    nearUnit.x = 6;
    nearUnit.y = 6; // dist 1 from defSub (6,5)
    const leaderUnit = routState.pendingBattle!.units.find((u) => u.id === defLeader.id)!;
    leaderUnit.x = 8;
    leaderUnit.y = 5; // dist 2 from defSub (6,5) -> unaffected
    const nearMoraleBefore = nearUnit.morale;
    const leaderMoraleBefore = leaderUnit.morale;
    expect(triggerBattleParleyCutIn(routState, atk.id, defSub.id).ok).toBe(true);
    const syncRout = syncBattleParleyCutIn(routState, { won: true });
    expect(syncRout.resultKind).toBe("rout");
    expect(routState.pendingBattle!.units.find((u) => u.id === defSub.id)!.alive).toBe(false);
    expect(nearUnit.morale).toBe(nearMoraleBefore - 10);
    expect(leaderUnit.morale).toBe(leaderMoraleBefore);

    // 8. Branch C: Lose -> enemy morale surges +8
    const loseState = cloneWorldState(base);
    loseState.pendingBattle!.stratagemPoints!.attacker = 40;
    loseState.pendingBattle!.defenderMorale = 50;
    expect(triggerBattleParleyCutIn(loseState, atk.id, defSub.id).ok).toBe(true);
    const syncLose = syncBattleParleyCutIn(loseState, { won: false });
    expect(syncLose.resultKind).toBe("lose");
    expect(loseState.pendingBattle!.defenderMorale).toBe(58);
  });

  it("triggers AI proactive duel challenge once per battle (martial >= 78 adjacent), supports 0-SP accept and >=10 morale-floor decline", () => {
    const base = makeWorld(35040);
    const enemyChar = base.characters["char_zhou_jin"]!;
    enemyChar.stats.martial = 86;

    const battle = startBattle(
      base,
      {
        attackerOrgId: "org_shuofang_zhen",
        defenderOrgId: "org_dayin_court",
        locationId: "loc_luodu",
        isSiege: false,
        attackerCharId: base.playerCharId,
        defenderCharId: enemyChar.id,
      },
      null,
      new DeterministicRNG(35041),
      undefined,
      {
        playerTeam: "attacker",
        attackerStacks: [{ type: "sword_shield", count: 800 }],
        defenderStacks: [{ type: "sword_shield", count: 800 }],
      }
    );

    const pUnit = battle.units.find((u) => u.id === "bat_atk_1")!;
    const eUnit = battle.units.find((u) => u.id === "bat_def_1")!;
    pUnit.x = 4;
    pUnit.y = 5;
    eUnit.x = 7;
    eUnit.y = 5;

    // Not adjacent -> no challenge
    expect(evaluateAiProactiveDuelChallenge(base, battle)).toBeNull();

    // Adjacent but martial < 78 -> no challenge
    eUnit.x = 5;
    enemyChar.stats.martial = 70;
    expect(evaluateAiProactiveDuelChallenge(base, battle)).toBeNull();

    // Adjacent and martial >= 78 -> triggers once
    enemyChar.stats.martial = 86;
    const prompt = evaluateAiProactiveDuelChallenge(base, battle);
    expect(prompt).not.toBeNull();
    expect(prompt!.challengerCharId).toBe(enemyChar.id);
    expect(prompt!.targetCharId).toBe(base.playerCharId);
    expect(battle.aiDuelChallengeIssued).toBe(true);

    // Branch A1: Decline at normal morale -> unit -8, army -4
    const declineNormal = cloneWorldState(base);
    declineNormal.pendingBattle!.attackerMorale = 80;
    declineNormal.pendingBattle!.units.find((u) => u.id === pUnit.id)!.morale = 80;
    const decNormal = respondToAiDuelChallenge(declineNormal, false);
    expect(decNormal.ok).toBe(true);
    expect(decNormal.accepted).toBe(false);
    expect(declineNormal.pendingBattle!.attackerMorale).toBe(76);
    expect(declineNormal.pendingBattle!.units.find((u) => u.id === pUnit.id)!.morale).toBe(72);

    // Branch A2: Decline when morale is already low (12) -> floored at >= 10!
    const declineState = cloneWorldState(base);
    declineState.pendingBattle!.attackerMorale = 12;
    declineState.pendingBattle!.units.find((u) => u.id === pUnit.id)!.morale = 12;
    const decRes = respondToAiDuelChallenge(declineState, false);
    expect(decRes.ok).toBe(true);
    expect(decRes.accepted).toBe(false);
    expect(declineState.pendingBattle!.attackerMorale).toBe(AI_DUEL_DECLINE_MORALE_FLOOR);
    expect(declineState.pendingBattle!.units.find((u) => u.id === pUnit.id)!.morale).toBe(
      AI_DUEL_DECLINE_MORALE_FLOOR
    );
    // Once-per-battle flag prevents re-triggering
    expect(evaluateAiProactiveDuelChallenge(declineState, declineState.pendingBattle!)).toBeNull();

    // Branch B: Accept costs 0 SP and cuts into duel cleanly, syncing back via syncBattleDuelCutIn
    const acceptState = cloneWorldState(base);
    acceptState.pendingBattle!.stratagemPoints!.attacker = 0; // 0 SP still works!
    const accRes = respondToAiDuelChallenge(acceptState, true, new DeterministicRNG(35042));
    expect(accRes.ok).toBe(true);
    expect(accRes.accepted).toBe(true);
    expect(accRes.duel).not.toBeNull();
    expect(acceptState.pendingBattle!.stratagemPoints!.attacker).toBe(0);
    expect(acceptState.pendingBattle!.awaitingDuelCutIn).toBe(true);

    // Resolve duel victory and sync back to 14x10 battle
    getActiveDuel(acceptState)!.units.find((u) => u.team === "enemy")!.alive = false;
    const duelOut = applyDuelFateChoice(acceptState, "spare");
    const syncOut = syncBattleDuelCutIn(acceptState, duelOut);
    expect(syncOut.ok).toBe(true);
    expect(syncOut.enemyCommanderStatus).toBe("captured");
    expect(acceptState.pendingBattle!.awaitingDuelCutIn).toBe(false);
  });
});
