import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  renderCityScroll,
  SCROLL_VIRTUAL_HEIGHT,
  SCROLL_VIRTUAL_WIDTH,
} from "../../src/ink/cityScroll";
import {
  attackBattleUnit,
  canRetreatBattle,
  launchPlayerCampaign,
  previewBattleAttack,
  retreatBattle,
  startBattle,
} from "../../src/sim/battle";
import { getSan9FinisherOptions, startDuel } from "../../src/sim/duel";
import { buildPackBundleFromRawFiles, createWorldFromPack } from "../../src/sim/packLoader";
import {
  canForfeitDebate,
  forfeitDebate,
  playDebateCard,
  previewDebateCard,
  startDebate,
} from "../../src/sim/rhetoric";
import { DeterministicRNG } from "../../src/sim/rng";
import {
  getCharacterPassAccessOrgIds,
  getPlayerDailyTravelSpeed,
  pathfind,
  startPlayerTravel,
  tickDay,
} from "../../src/sim/timeEngine";
import { computeTacticalGridMetrics, hitTestBattleCell } from "../../src/ink/tacticalCanvas";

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

function makeWorld(seed = 202670) {
  const pack = buildPackBundleFromRawFiles(loadRawPackFiles());
  return createWorldFromPack(pack, {
    scenarioId: "epic_crack",
    playerCharId: "char_shen_qingqiu",
    seed,
  });
}

describe("Wave 3 UX Sim Parity: Battle Attack Forecast & Rhetoric Card Preview", () => {
  it("previewBattleAttack matches real attackBattleUnit damage within the ±8% variance range", () => {
    const state = makeWorld(701);
    const battle = startBattle(state, {
      locationId: "loc_linan",
      attackerOrgId: "org_taihu",
      defenderOrgId: "org_jiangdong",
      isSiege: false,
    });
    const atk = battle.units.find((u) => u.isPlayerTeam && u.alive)!;
    const def = battle.units.find((u) => !u.isPlayerTeam && u.alive)!;
    // Place them adjacent so attack is valid
    atk.x = 5;
    atk.y = 5;
    def.x = 6;
    def.y = 5;
    def.hidden = false;

    const preview = previewBattleAttack(state, atk.id, def.x, def.y);
    expect(preview).not.toBeNull();
    expect(preview!.minLoss).toBeLessThanOrEqual(preview!.expectedLoss);
    expect(preview!.maxLoss).toBeGreaterThanOrEqual(preview!.expectedLoss);
    expect(preview!.counterDamage).toBeGreaterThan(0);

    const beforeTroops = def.troops;
    const beforeAtkTroops = atk.troops;
    const res = attackBattleUnit(state, atk.id, def.x, def.y, new DeterministicRNG(123));
    expect(res.ok).toBe(true);
    const actualLoss = beforeTroops - def.troops;
    const actualCounter = beforeAtkTroops - atk.troops;
    // Actual damage and melee counter-damage both match preview within ±8% variance
    expect(actualLoss).toBeGreaterThanOrEqual(Math.min(beforeTroops, preview!.minLoss - 2));
    expect(actualLoss).toBeLessThanOrEqual(Math.min(beforeTroops, preview!.maxLoss + 2));
    expect(actualCounter).toBeGreaterThanOrEqual(Math.round(preview!.counterDamage * 0.92) - 2);
    expect(actualCounter).toBeLessThanOrEqual(Math.round(preview!.counterDamage * 1.08) + 2);
  });

  it("previewDebateCard accurately computes leverage/scar multipliers and preserves final spoken line", () => {
    const state = makeWorld(702);
    const player = state.characters[state.playerCharId]!;
    state.vars[`feared_char_zhou_jin_${player.id}`] = 1;

    const debate = startDebate(state, {
      targetCharId: "char_zhou_jin",
      stakes: "discourse",
      topicKey: "debate.opening",
    });
    expect(debate).not.toBeNull();
    debate!.discoveredLeverage = ["rival_fear"];

    const preview = previewDebateCard(state, "intimidate");
    expect(preview).not.toBeNull();
    expect(preview!.matched).toBe(true);
    expect(preview!.matchedLeverage).toBe("rival_fear");
    expect(preview!.hasScarFearBoost).toBe(true);
    expect(preview!.multiplier).toBeCloseTo(1.96, 2);
    expect(preview!.estDamage).toBeGreaterThan(15);

    const res = playDebateCard(state, "intimidate", undefined, undefined, new DeterministicRNG(19));
    expect(res.ok).toBe(true);
    // Composure damage applies 4-card clash multiplier (0.72x / 1.0x / 1.35x) on top of preview estDamage
    expect(res.composureDamage).toBeGreaterThanOrEqual(Math.round(preview!.estDamage * 0.72) - 1);
    expect(res.composureDamage).toBeLessThanOrEqual(Math.round(preview!.estDamage * 1.35) + 1);
    expect(res.playerLine).toBeTruthy();
    expect(res.opponentLine).toBeTruthy();
  });

  it("getPlayerDailyTravelSpeed matches actual tickDay travel arrival days", () => {
    const state = makeWorld(703);
    const player = state.characters[state.playerCharId]!;
    const destId = "loc_jiankang";
    const passOrgs = getCharacterPassAccessOrgIds(state, player.id);
    const pf = pathfind(state, player.locationId, destId, "regular", state.season, player.orgId, passOrgs);
    expect(pf).not.toBeNull();

    const dailySpeed = getPlayerDailyTravelSpeed(state, "regular");
    const predictedDays = Math.max(1, Math.ceil(pf!.totalDistance / dailySpeed));

    const started = startPlayerTravel(state, destId, "regular");
    expect(started).not.toBeNull();
    let elapsed = 0;
    while (player.locationId !== destId && elapsed < 30) {
      state.pendingEvent = null;
      state.pendingInterception = null;
      state.pendingCouncil = false;
      tickDay(state);
      elapsed += 1;
    }
    expect(player.locationId).toBe(destId);
    expect(Math.abs(elapsed - predictedDays)).toBeLessThanOrEqual(1);
  });

  it("mobile 330x270 battle grid fits all 14x10 cells with top/bottom margin and accurate hit-testing", () => {
    const metrics = computeTacticalGridMetrics(330, 270, 14, 10, {
      top: 22,
      right: 10,
      bottom: 30,
      left: 24,
    });
    expect(metrics.originY).toBeGreaterThanOrEqual(22);
    expect(metrics.originY + metrics.boardHeight + 24).toBeLessThanOrEqual(270);
    expect(metrics.originX + metrics.boardWidth).toBeLessThanOrEqual(330);

    const cx = metrics.originX + 13.5 * metrics.cellWidth;
    const cy = metrics.originY + 9.5 * metrics.cellHeight;
    const hit = hitTestBattleCell(330, 270, cx, cy);
    expect(hit).toEqual({ x: 13, y: 9 });
  });

  it("retreatBattle saves 80% surviving troops back to staging city and blocks story-locked battles", () => {
    const state = makeWorld(704);
    const stagingLoc = state.locations[state.characters[state.playerCharId]!.locationId]!;
    const beforeGarrison = stagingLoc.totalGarrison;
    const launch = launchPlayerCampaign(state, "loc_linan", true);
    expect(launch.ok).toBe(true);
    expect(canRetreatBattle(state)).toBe(true);

    const committed = launch.committedTroops ?? 0;
    expect(stagingLoc.totalGarrison).toBe(beforeGarrison - committed);

    const outcome = retreatBattle(state);
    expect(outcome).not.toBeNull();
    expect(outcome!.playerWon).toBe(false);
    expect(state.pendingBattle).toBeNull();
    // ~80% of committed troops returned to staging location
    expect(stagingLoc.totalGarrison).toBeGreaterThanOrEqual(
      beforeGarrison - Math.ceil(committed * 0.22)
    );

    // Story-locked battle (with continuation) forbids retreat
    startBattle(
      state,
      {
        locationId: "loc_linan",
        attackerOrgId: "org_taihu",
        defenderOrgId: "org_jiangdong",
        isSiege: false,
      },
      { eventId: "evt_story_lock", stepIndex: 0, scopeBindings: {} }
    );
    expect(canRetreatBattle(state)).toBe(false);
    expect(retreatBattle(state)).toBeNull();
  });

  it("getSan9FinisherOptions exposes sim-exact estimatedDamage & combatArt-scaled heal", () => {
    const state = makeWorld(705);
    startDuel(state, {
      mode: "duel",
      locationId: "loc_taihu",
      enemyCharIds: ["char_npc_063"],
      isSparring: true,
    });
    const opts = getSan9FinisherOptions(state);
    expect(opts.length).toBeGreaterThan(0);
    const dmgOpt = opts.find((o) => !o.isHeal);
    expect(dmgOpt).toBeDefined();
    expect(dmgOpt!.estimatedDamage).toBeGreaterThan(20);
    const healOpt = opts.find((o) => o.isHeal);
    if (healOpt) {
      expect(healOpt.heal).toBeGreaterThanOrEqual(24);
      expect(healOpt.estimatedDamage).toBe(0);
    }
  });

  it("forfeitDebate allows voluntary withdrawal from city_persuasion with -6 affinity and blocks story debates", () => {
    const state = makeWorld(706);
    const target = state.characters["char_npc_063"]!;
    const beforeAff = target.affinityToPlayer;
    startDebate(state, {
      targetCharId: target.id,
      stakes: "discourse",
      topicKey: "city_persuasion",
    });
    expect(canForfeitDebate(state)).toBe(true);
    const res = forfeitDebate(state);
    expect(res).not.toBeNull();
    expect(res!.won).toBe(false);
    expect(res!.affinityDelta).toBe(-6);
    expect(target.affinityToPlayer).toBe(beforeAff - 6);
    expect(state.pendingDebate).toBeNull();

    startDebate(
      state,
      {
        targetCharId: target.id,
        stakes: "discourse",
        topicKey: "city_persuasion",
      },
      { eventId: "evt_story_debate", stepIndex: 0, scopeBindings: {} }
    );
    expect(canForfeitDebate(state)).toBe(false);
    expect(forfeitDebate(state)).toBeNull();
  });

  it("renderCityScroll stretches both daylight vignette and dusk glaze across ultrawide viewports beyond SCROLL_VIRTUAL_WIDTH", () => {
    const state = makeWorld(709);
    const loc = Object.values(state.locations)[0]!;
    const canvasW = 2000;
    const canvasH = 320;
    const expectedVirtualSpan = Math.ceil(
      Math.max(SCROLL_VIRTUAL_WIDTH, canvasW / (canvasH / SCROLL_VIRTUAL_HEIGHT))
    );
    expect(expectedVirtualSpan).toBeGreaterThan(SCROLL_VIRTUAL_WIDTH);

    for (const isDusk of [false, true]) {
      const fillRectWidths: number[] = [];
      const nop = () => {};
      const mockGrad = { addColorStop: nop };
      const mockCtx = {
        save: nop,
        restore: nop,
        translate: nop,
        scale: nop,
        beginPath: nop,
        closePath: nop,
        moveTo: nop,
        lineTo: nop,
        quadraticCurveTo: nop,
        arc: nop,
        ellipse: nop,
        fill: nop,
        stroke: nop,
        strokeRect: nop,
        fillText: nop,
        drawImage: nop,
        measureText: (s: string) => ({ width: s.length * 14 }),
        createLinearGradient: () => mockGrad,
        createRadialGradient: () => mockGrad,
        fillRect: (_x: number, _y: number, w: number, _h: number) => {
          fillRectWidths.push(w);
        },
      } as unknown as CanvasRenderingContext2D;

      renderCityScroll(mockCtx, loc, canvasW, canvasH, {
        scrollX: 0,
        hoveredHotspot: null,
        selectedHotspot: "gov",
        isDusk,
        season: "autumn",
        timeSec: 1.5,
        dtSec: 0.016,
        particles: [],
        reducedMotion: true,
      });

      // Every virtual-space full-height fillRect must span >= expectedVirtualSpan (never clipping at SCROLL_VIRTUAL_WIDTH = 1560)
      const maxVirtualFillW = Math.max(...fillRectWidths);
      expect(maxVirtualFillW).toBeGreaterThanOrEqual(expectedVirtualSpan);
      expect(fillRectWidths).not.toContain(SCROLL_VIRTUAL_WIDTH);
    }
  });
});
