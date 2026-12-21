import fs from "node:fs";
import path from "node:path";
import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";
import { getLocale, setLocale, SUPPORTED_LOCALES, t as i18nT } from "../../src/i18n/core";
import {
  BATTLE_GRID_HEIGHT,
  BATTLE_GRID_WIDTH,
  fireAttack,
  getBattleTile,
  getEnemyZocCells,
  getReachableBattleCells,
  previewFireSpreadCells,
  startBattle,
  type BattleState,
  type WindDirection,
} from "../../src/sim/battle";
import { buildPackBundleFromRawFiles, createWorldFromPack } from "../../src/sim/packLoader";
import { DeterministicRNG } from "../../src/sim/rng";
import { cloneWorldState } from "../../src/sim/stateStore";
import type { WorldState } from "../../src/sim/types";
import {
  computeBattleForecast,
  computeEnemyCounterBadges,
  computeEnemyZocCells,
  computeFireWindSplashCells,
  computeHoveredEnemyThreatCells,
  computeValidTargetCells,
} from "../../src/ui/components/battle/battleTacticalHelpers";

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

function makeWorld(seed = 202635): WorldState {
  const pack = buildPackBundleFromRawFiles(loadRawPackFiles());
  return createWorldFromPack(pack, {
    scenarioId: "epic_crack",
    playerCharId: "char_shen_qingqiu",
    seed,
  });
}

function createOpenFieldBattle(
  state: WorldState,
  windDir: WindDirection,
  seed = 777
): BattleState {
  state.season = "autumn"; // non-summer so fireAttack rainMult = 1.0
  const battle = startBattle(
    state,
    {
      locationId: "loc_linan",
      attackerOrgId: "org_taihu",
      defenderOrgId: "org_jiangdong",
      isSiege: false,
    },
    null,
    new DeterministicRNG(seed),
    undefined,
    { windDir }
  );
  // Normalize every tile to plain so tests control terrain deterministically
  for (let y = 0; y < BATTLE_GRID_HEIGHT; y++) {
    for (let x = 0; x < BATTLE_GRID_WIDTH; x++) {
      const tile = battle.grid[y]![x]!;
      tile.terrain = "plain";
      tile.elevation = 0;
      tile.fireTurnsRemaining = 0;
      tile.scorched = false;
      tile.ladderDeployed = false;
      tile.gateOpen = false;
    }
  }
  battle.stratagemPoints[battle.playerTeam] = 100;
  return battle;
}

describe("v0.35 Tactical UI Helpers Parity with battle.ts", () => {
  it("computeFireWindSplashCells matches actual fireAttack ignited downwind tiles across N/E/S/W and terrain barriers", () => {
    const directions: ReadonlyArray<{
      windDir: WindDirection;
      expectedDx: number;
      expectedDy: number;
    }> = [
      { windDir: "N", expectedDx: 0, expectedDy: -1 },
      { windDir: "E", expectedDx: 1, expectedDy: 0 },
      { windDir: "S", expectedDx: 0, expectedDy: 1 },
      { windDir: "W", expectedDx: -1, expectedDy: 0 },
    ];

    for (const { windDir, expectedDx, expectedDy } of directions) {
      const target = { x: 6, y: 5 };
      const state = makeWorld(1001);
      const battle = createOpenFieldBattle(state, windDir, 1001);
      const caster = battle.units.find((u) => u.isPlayerTeam && u.alive)!;
      caster.troopType = "crossbow";
      caster.x = 5;
      caster.y = 5;
      caster.acted = false;
      caster.fireCooldownTurns = 0;

      const splash = computeFireWindSplashCells(battle, target);
      const simSpread = previewFireSpreadCells(battle, target.x, target.y).filter(
        (c) => c.x !== target.x || c.y !== target.y
      );
      expect(splash).toEqual(simSpread);
      expect(splash).toEqual([
        { x: target.x + expectedDx, y: target.y + expectedDy },
        { x: target.x + expectedDx * 2, y: target.y + expectedDy * 2 },
      ]);

      // Run real fireAttack across deterministic seeds to observe the exact union of ignited downwind tiles
      const actuallyIgnitedDownwind = new Set<string>();
      for (let seed = 1; seed <= 12; seed++) {
        const cloned = cloneWorldState(state);
        const res = fireAttack(
          cloned,
          caster.id,
          target.x,
          target.y,
          new DeterministicRNG(seed * 31)
        );
        expect(res.ok).toBe(true);
        const postBattle = cloned.pendingBattle!;
        for (let y = 0; y < BATTLE_GRID_HEIGHT; y++) {
          for (let x = 0; x < BATTLE_GRID_WIDTH; x++) {
            if (postBattle.grid[y]![x]!.fireTurnsRemaining > 0) {
              if (x !== target.x || y !== target.y) {
                actuallyIgnitedDownwind.add(`${x},${y}`);
              }
            }
          }
        }
      }

      const helperKeys = new Set(splash.map((c) => `${c.x},${c.y}`));
      expect(actuallyIgnitedDownwind).toEqual(helperKeys);
    }

    // Verify river, ford, scorched, and board-edge filtering matches fireAttack
    const stateBarrier = makeWorld(1002);
    const battleBarrier = createOpenFieldBattle(stateBarrier, "E", 1002);
    const caster = battleBarrier.units.find((u) => u.isPlayerTeam && u.alive)!;
    caster.troopType = "crossbow";
    caster.x = 4;
    caster.y = 5;
    // Step 1 (7,5) is river (non-ignitable), step 2 (8,5) is plain (ignitable)
    getBattleTile(battleBarrier, 7, 5)!.terrain = "river";
    const splashOverRiver = computeFireWindSplashCells(battleBarrier, { x: 6, y: 5 });
    expect(splashOverRiver).toEqual([{ x: 8, y: 5 }]);

    // Confirm real fireAttack skips river at (7,5) and can still ignite (8,5)
    let ignitedStep2 = false;
    for (let seed = 1; seed <= 12; seed++) {
      const cloned = cloneWorldState(stateBarrier);
      fireAttack(cloned, caster.id, 6, 5, new DeterministicRNG(seed * 17));
      expect(cloned.pendingBattle!.grid[5]![7]!.fireTurnsRemaining).toBe(0);
      if (cloned.pendingBattle!.grid[5]![8]!.fireTurnsRemaining > 0) {
        ignitedStep2 = true;
      }
    }
    expect(ignitedStep2).toBe(true);

    // Scorched / ford primary or downwind tiles are excluded
    getBattleTile(battleBarrier, 8, 5)!.scorched = true;
    expect(computeFireWindSplashCells(battleBarrier, { x: 6, y: 5 })).toEqual([]);
    getBattleTile(battleBarrier, 6, 5)!.terrain = "ford";
    expect(computeFireWindSplashCells(battleBarrier, { x: 6, y: 5 })).toEqual([]);

    // Board edge clipping (East wind at rightmost column)
    expect(computeFireWindSplashCells(battleBarrier, { x: BATTLE_GRID_WIDTH - 1, y: 5 })).toEqual([]);
  });

  it("computeEnemyZocCells aligns with entersEnemyZoC, hidden concealment, and dead_squad wall-only halberd denial", () => {
    const state = makeWorld(2001);
    const battle = createOpenFieldBattle(state, "N", 2001);
    const ally = battle.units.find((u) => u.isPlayerTeam && u.alive)!;
    const enemies = battle.units.filter((u) => !u.isPlayerTeam && u.alive);
    for (const e of enemies) {
      e.alive = false;
    }
    const enemy = enemies[0]!;
    enemy.alive = true;
    enemy.hidden = false;
    enemy.troopType = "sword_shield";
    enemy.x = 6;
    enemy.y = 5;
    enemy.confusedTurns = 0;

    ally.troopType = "sword_shield";
    ally.x = 4;
    ally.y = 5;
    ally.moveBudget = 4;
    ally.acted = false;

    const zocNormal = computeEnemyZocCells(state, battle, ally);
    expect(zocNormal).toEqual(getEnemyZocCells(state, battle, ally));
    const zocKeys = new Set(zocNormal.map((c) => `${c.x},${c.y}`));
    expect(zocKeys).toEqual(new Set(["5,5", "7,5", "6,4", "6,6"]));
    expect(zocNormal.every((c) => !c.lethal)).toBe(true);

    // Confirm getReachableBattleCells can step into ZoC cell (5,5)
    const reachableNormal = getReachableBattleCells(state, ally.id);
    expect(reachableNormal.some((c) => c.x === 5 && c.y === 5)).toBe(true);

    // Hidden enemy does not project ZoC
    enemy.hidden = true;
    expect(computeEnemyZocCells(state, battle, ally)).toEqual([]);

    // Scenario A (Plain ground): dead_squad is completely exempt from ZoC, even next to an enemy halberd
    enemy.hidden = false;
    enemy.troopType = "halberd";
    ally.troopType = "dead_squad";
    ally.x = 5;
    ally.y = 5;
    ally.moveBudget = 3;
    expect(computeEnemyZocCells(state, battle, ally)).toEqual([]);
    const reachablePlainDeadSquad = getReachableBattleCells(state, ally.id);
    // dead_squad can walk right past the halberd on plain tiles (e.g. (5,5)->(5,4)->(6,4)->(7,4))
    expect(reachablePlainDeadSquad.some((c) => c.x === 7 && c.y === 4)).toBe(true);
    expect(reachablePlainDeadSquad.some((c) => c.x === 6 && c.y === 4)).toBe(true);

    // Scenario B (Wall tiles): halberd at (7,5) guards wall at (6,5); remote wall at (6,2) is unguarded
    enemy.x = 7;
    enemy.y = 5;
    ally.x = 5;
    ally.y = 5; // distance 2 from halberd (not pinned)
    ally.moveBudget = 4;
    getBattleTile(battle, 6, 5)!.terrain = "wall";
    getBattleTile(battle, 6, 2)!.terrain = "wall";

    const zocWallGuard = computeEnemyZocCells(state, battle, ally);
    expect(zocWallGuard).toEqual([{ x: 6, y: 5, lethal: true }]);
    const reachableWallGuard = getReachableBattleCells(state, ally.id);
    // Guarded wall (6,5) is blocked, unguarded wall (6,2) and adjacent plain (6,4) remain reachable
    expect(reachableWallGuard.some((c) => c.x === 6 && c.y === 5)).toBe(false);
    expect(reachableWallGuard.some((c) => c.x === 6 && c.y === 2)).toBe(true);
    expect(reachableWallGuard.some((c) => c.x === 6 && c.y === 4)).toBe(true);

    // Scenario C (dead_squad pinned within <= 1 of halberd): all wall tiles are blocked, plain tiles remain open
    ally.x = 7;
    ally.y = 4; // distance 1 from halberd at (7,5)
    ally.moveBudget = 4;
    const zocPinned = computeEnemyZocCells(state, battle, ally);
    expect(new Set(zocPinned.map((c) => `${c.x},${c.y}`))).toEqual(new Set(["6,5", "6,2"]));
    expect(zocPinned.every((c) => c.lethal === true)).toBe(true);
    const reachablePinned = getReachableBattleCells(state, ally.id);
    expect(reachablePinned.some((c) => c.x === 6 && c.y === 5)).toBe(false);
    expect(reachablePinned.some((c) => c.x === 6 && c.y === 2)).toBe(false);
    expect(reachablePinned.some((c) => c.x === 6 && c.y === 4)).toBe(true);

    // Scenario D (Confused halberd): no longer blocks dead_squad on walls
    enemy.confusedTurns = 1;
    expect(computeEnemyZocCells(state, battle, ally)).toEqual([]);
    const reachableConfused = getReachableBattleCells(state, ally.id);
    expect(reachableConfused.some((c) => c.x === 6 && c.y === 5)).toBe(true);
    expect(reachableConfused.some((c) => c.x === 6 && c.y === 2)).toBe(true);
  });

  it("computeHoveredEnemyThreatCells returns full movement + range threat envelope and respects terrain", () => {
    const state = makeWorld(3001);
    const battle = createOpenFieldBattle(state, "N", 3001);
    const enemies = battle.units.filter((u) => !u.isPlayerTeam && u.alive);
    for (const e of enemies) e.alive = false;
    const archer = enemies[0]!;
    archer.alive = true;
    archer.hidden = false;
    archer.troopType = "crossbow";
    archer.maxMove = 2;
    archer.x = 7;
    archer.y = 5;

    // Empty cell or hidden enemy returns no threat cells
    expect(computeHoveredEnemyThreatCells(state, battle, { x: 0, y: 0 })).toEqual([]);
    const threat = computeHoveredEnemyThreatCells(state, battle, { x: 7, y: 5 });
    expect(threat.length).toBeGreaterThan(15);
    expect(threat.some((c) => c.x === 7 && c.y === 5)).toBe(false);
    // Max manhattan reach for maxMove=2 + range=3 is 5
    expect(threat.some((c) => c.x === 2 && c.y === 5)).toBe(true);

    archer.hidden = true;
    expect(computeHoveredEnemyThreatCells(state, battle, { x: 7, y: 5 })).toEqual([]);
  });

  it("computeEnemyCounterBadges resolves localized adv/dis glyphs across all 4 locales", () => {
    const state = makeWorld(4001);
    const battle = createOpenFieldBattle(state, "N", 4001);
    const ally = battle.units.find((u) => u.isPlayerTeam && u.alive)!;
    ally.troopType = "sword_shield"; // strongAgainst: crossbow, weakAgainst: heavy_cavalry
    const enemies = battle.units.filter((u) => !u.isPlayerTeam && u.alive);
    expect(enemies.length).toBeGreaterThanOrEqual(2);
    enemies[0]!.troopType = "crossbow";
    enemies[0]!.hidden = false;
    enemies[1]!.troopType = "heavy_cavalry";
    enemies[1]!.hidden = false;

    const prevLocale = getLocale();
    const fakeT = ((key: string, opts?: Record<string, unknown>) =>
      i18nT(key, opts)) as unknown as TFunction;
    try {
      for (const locale of SUPPORTED_LOCALES) {
        setLocale(locale);
        const badges = computeEnemyCounterBadges(state, battle, ally, fakeT);
        expect(badges[enemies[0]!.id]).toEqual({
          glyph: i18nT("combat:battleView.counterBadge.adv"),
          tone: "advantage",
        });
        expect(badges[enemies[1]!.id]).toEqual({
          glyph: i18nT("combat:battleView.counterBadge.dis"),
          tone: "disadvantage",
        });
      }
    } finally {
      setLocale(prevLocale);
    }
  });

  it("computeBattleForecast displays commanderAuraTag when active commander provides aura", () => {
    const state = makeWorld(5001);
    const battle = createOpenFieldBattle(state, "N", 5001);
    const ally = battle.units.find((u) => u.isPlayerTeam && u.alive)!;
    const enemy = battle.units.find((u) => !u.isPlayerTeam && u.alive)!;
    ally.x = 5;
    ally.y = 5;
    ally.acted = false;
    enemy.x = 6;
    enemy.y = 5;
    enemy.hidden = false;

    const cmdId =
      ally.team === "attacker" ? battle.attackerCommanderId : battle.defenderCommanderId;
    if (cmdId && state.characters[cmdId]) {
      state.characters[cmdId]!.stats.command = 82;
    }

    const fakeT = ((key: string, opts?: Record<string, unknown>) =>
      i18nT(key, opts)) as unknown as TFunction;

    const forecastWithAura = computeBattleForecast({
      state,
      battle,
      activeUnit: ally,
      actionMode: "attack",
      inspectCell: { x: enemy.x, y: enemy.y },
      enemyUnits: [enemy],
      t: fakeT,
    });
    expect(forecastWithAura).not.toBeNull();
    expect(
      forecastWithAura!.tags.some(
        (tag) => tag.text === i18nT("combat:battleView.forecast.commanderAuraTag")
      )
    ).toBe(true);

    // When commander is dead, commanderAuraTag is omitted
    if (ally.team === "attacker") {
      battle.attackerCommanderStatus = "dead";
    } else {
      battle.defenderCommanderStatus = "dead";
    }
    const forecastNoAura = computeBattleForecast({
      state,
      battle,
      activeUnit: ally,
      actionMode: "attack",
      inspectCell: { x: enemy.x, y: enemy.y },
      enemyUnits: [enemy],
      t: fakeT,
    });
    expect(forecastNoAura).not.toBeNull();
    expect(
      forecastNoAura!.tags.some(
        (tag) => tag.text === i18nT("combat:battleView.forecast.commanderAuraTag")
      )
    ).toBe(false);
  });

  it("computeBattleForecast surfaces formationTag (advantage/disadvantage) and bondKind from sim preview", () => {
    const state = makeWorld(5002);
    const battle = createOpenFieldBattle(state, "N", 5002);
    const playerUnits = battle.units.filter((u) => u.isPlayerTeam && u.alive);
    const ally = playerUnits[0]!;
    const enemy = battle.units.find((u) => !u.isPlayerTeam && u.alive)!;

    ally.x = 5;
    ally.y = 5;
    ally.acted = false;
    enemy.x = 6;
    enemy.y = 5;
    enemy.hidden = false;

    // Pair ally with a second bonded friendly unit adjacent to enemy for sworn pincer
    const partner = playerUnits[1];
    expect(partner).toBeDefined();
    partner!.x = 6;
    partner!.y = 4;
    partner!.confusedTurns = 0;
    const allyCharId = ally.charId ?? state.playerCharId;
    ally.charId = allyCharId;
    const partnerCharId =
      partner!.charId ??
      Object.keys(state.characters).find((id) => id !== allyCharId && state.characters[id]?.alive)!;
    partner!.charId = partnerCharId;
    state.characters[allyCharId]!.swornSiblings = [
      ...(state.characters[allyCharId]!.swornSiblings ?? []),
      partnerCharId,
    ];

    // spearhead counters crane_wing -> advantage
    if (ally.team === "attacker") {
      battle.attackerFormation = "spearhead";
      battle.defenderFormation = "crane_wing";
    } else {
      battle.defenderFormation = "spearhead";
      battle.attackerFormation = "crane_wing";
    }

    const fakeT = ((key: string, opts?: Record<string, unknown>) =>
      i18nT(key, opts)) as unknown as TFunction;

    const advForecast = computeBattleForecast({
      state,
      battle,
      activeUnit: ally,
      actionMode: "attack",
      inspectCell: { x: enemy.x, y: enemy.y },
      enemyUnits: [enemy],
      t: fakeT,
    });
    expect(advForecast).not.toBeNull();
    expect(
      advForecast!.tags.some(
        (tag) =>
          tag.tone === "good" &&
          tag.text ===
            i18nT("sim:formation.counter_badge", { tag: i18nT("sim:formation.counter_advantage") })
      )
    ).toBe(true);
    expect(
      advForecast!.tags.some(
        (tag) => tag.tone === "good" && tag.text === i18nT("sim:bond_combat.sworn")
      )
    ).toBe(true);

    // spearhead is countered by goose_flight -> disadvantage
    if (ally.team === "attacker") {
      battle.attackerFormation = "spearhead";
      battle.defenderFormation = "goose_flight";
    } else {
      battle.defenderFormation = "spearhead";
      battle.attackerFormation = "goose_flight";
    }

    const disForecast = computeBattleForecast({
      state,
      battle,
      activeUnit: ally,
      actionMode: "attack",
      inspectCell: { x: enemy.x, y: enemy.y },
      enemyUnits: [enemy],
      t: fakeT,
    });
    expect(disForecast).not.toBeNull();
    expect(
      disForecast!.tags.some(
        (tag) =>
          tag.tone === "bad" &&
          tag.text ===
            i18nT("sim:formation.counter_badge", {
              tag: i18nT("sim:formation.counter_disadvantage"),
            })
      )
    ).toBe(true);
  });

  it("computeValidTargetCells highlights eligible parley enemies within range <= 2", () => {
    const state = makeWorld(5003);
    const battle = createOpenFieldBattle(state, "N", 5003);
    const ally = battle.units.find((u) => u.isPlayerTeam && u.alive)!;
    const enemyCmdId =
      battle.playerTeam === "attacker" ? battle.defenderCommanderId : battle.attackerCommanderId;
    const enemyOrgId =
      battle.playerTeam === "attacker" ? battle.defenderOrgId : battle.attackerOrgId;
    const enemyLeaderId = state.organizations[enemyOrgId]?.leaderId;
    const nonLeaderEnemy = battle.units.find(
      (u) => !u.isPlayerTeam && u.alive && u.charId !== enemyCmdId && u.charId !== enemyLeaderId
    );
    expect(nonLeaderEnemy).toBeDefined();
    if (!nonLeaderEnemy!.charId) {
      const officerChar = Object.values(state.characters).find(
        (c) =>
          c.alive &&
          c.id !== state.playerCharId &&
          c.id !== enemyCmdId &&
          c.id !== enemyLeaderId
      );
      expect(officerChar).toBeDefined();
      nonLeaderEnemy!.charId = officerChar!.id;
    }

    ally.x = 5;
    ally.y = 5;
    ally.acted = false;
    nonLeaderEnemy!.x = 7;
    nonLeaderEnemy!.y = 5; // distance 2
    nonLeaderEnemy!.hidden = false;
    nonLeaderEnemy!.morale = 40;
    battle.parleyUsed = false;
    battle.stratagemPoints[battle.playerTeam] = 40;

    const cells = computeValidTargetCells(state, battle, ally, "parley", [nonLeaderEnemy!]);
    expect(cells).toEqual([{ x: 7, y: 5 }]);

    nonLeaderEnemy!.x = 8; // distance 3 -> out of range
    expect(computeValidTargetCells(state, battle, ally, "parley", [nonLeaderEnemy!])).toEqual([]);
  });
});
