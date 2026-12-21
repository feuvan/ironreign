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
  getReachableBattleCells,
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

  it("computeEnemyZocCells aligns with entersEnemyZoC, hidden concealment, and dead_squad halberd denial", () => {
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
    const zocKeys = new Set(zocNormal.map((c) => `${c.x},${c.y}`));
    expect(zocKeys).toEqual(new Set(["5,5", "7,5", "6,4", "6,6"]));
    expect(zocNormal.every((c) => !c.lethal)).toBe(true);

    // Confirm getReachableBattleCells halts expansion through ZoC cell (5,5)
    const reachable = getReachableBattleCells(state, ally.id);
    expect(reachable.some((c) => c.x === 5 && c.y === 5)).toBe(true);

    // Hidden enemy does not project ZoC
    enemy.hidden = true;
    expect(computeEnemyZocCells(state, battle, ally)).toEqual([]);

    // dead_squad is exempt from non-halberd ZoC, but receives lethal denial from non-confused halberd
    enemy.hidden = false;
    ally.troopType = "dead_squad";
    expect(computeEnemyZocCells(state, battle, ally)).toEqual([]);

    enemy.troopType = "halberd";
    const zocHalberd = computeEnemyZocCells(state, battle, ally);
    expect(new Set(zocHalberd.map((c) => `${c.x},${c.y}`))).toEqual(
      new Set(["5,5", "7,5", "6,4", "6,6"])
    );
    expect(zocHalberd.every((c) => c.lethal === true)).toBe(true);

    // Confused halberd no longer blocks dead_squad
    enemy.confusedTurns = 1;
    expect(computeEnemyZocCells(state, battle, ally)).toEqual([]);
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
});
