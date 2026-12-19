import { describe, expect, it, vi } from "vitest";
import {
  createSan9ArenaAnimState,
  stepSan9ArenaAnim,
  triggerSan9ExchangeVfx,
} from "../../src/ink/duelArenaCanvas";
import {
  PointerVelocityTracker,
  stepInertial1D,
  stepInertial2D,
} from "../../src/ink/scrollPhysics";
import {
  cellToCanvasCenter,
  clampTacticalCamera,
  computeTacticalGridMetrics,
  focusTacticalCameraOnCell,
  hitTestBattleCell,
} from "../../src/ink/tacticalCanvas";
import { hitTestWorldMap } from "../../src/ink/worldMapCanvas";
import {
  getTactilePreferences,
  resetTactileStateForTest,
  setHapticsEnabled,
  setReducedMotion,
  triggerHaptic,
} from "../../src/platform/tactile";
import { BATTLE_GRID_HEIGHT, BATTLE_GRID_WIDTH } from "../../src/sim/battle";
import type { WorldState } from "../../src/sim/types";

describe("Mobile Game Feel Systems (Inertial Physics, Tactical Camera, Duel Hitstop & Tactile)", () => {
  it("extracts smooth flick velocity, ignores stationary pauses, and damps 1D/2D inertia cleanly", () => {
    const tracker = new PointerVelocityTracker(95, 2000);
    tracker.record(100, 200, 0);
    tracker.record(135, 190, 30);
    tracker.record(190, 170, 60);

    const vel = tracker.computeVelocity(68);
    expect(vel.vx).toBeGreaterThan(1000);
    expect(vel.vy).toBeLessThan(-300);

    // Pausing finger > 90ms before lifting yields zero flick momentum
    const paused = tracker.computeVelocity(200);
    expect(paused).toEqual({ vx: 0, vy: 0 });

    // 1D inertial scroll decays monotonically and stops cleanly at wall boundary
    let pos = 200;
    let v = 900;
    for (let i = 0; i < 40; i++) {
      const next = stepInertial1D(pos, v, 1 / 60, 0, 260);
      pos = next.pos;
      v = next.velocity;
    }
    expect(pos).toBe(260);
    expect(v).toBe(0);

    // 2D inertial pan converges smoothly to rest
    let s2 = { x: 0, y: 0, vx: 600, vy: -400, active: true };
    let frames = 0;
    while (s2.active && frames < 180) {
      s2 = stepInertial2D(s2.x, s2.y, s2.vx, s2.vy, 1 / 60);
      frames += 1;
    }
    expect(s2.active).toBe(false);
    expect(s2.x).toBeGreaterThan(80);
    expect(s2.y).toBeLessThan(-50);
  });

  it("unprojects zoomed & panned 14x10 tactical camera coordinates accurately", () => {
    const w = 370;
    const h = 300;
    const cam = focusTacticalCameraOnCell(w, h, 10, 5, 1.55);
    expect(cam.zoom).toBeCloseTo(1.55, 2);

    const metrics = computeTacticalGridMetrics(w, h, BATTLE_GRID_WIDTH, BATTLE_GRID_HEIGHT, {
      top: 17,
      right: 6,
      bottom: 22,
      left: 19,
    });
    const boardCenter = cellToCanvasCenter(metrics, 10, 5);
    const screenX = boardCenter.cx * cam.zoom + cam.panX;
    const screenY = boardCenter.cy * cam.zoom + cam.panY;

    const hit = hitTestBattleCell(w, h, screenX, screenY, cam);
    expect(hit).toEqual({ x: 10, y: 5 });

    // Zoom <= 1.01 snaps back to clean centered overview
    expect(clampTacticalCamera({ zoom: 1.0, panX: -120, panY: 80 }, w, h)).toEqual({
      zoom: 1,
      panX: 0,
      panY: 0,
    });
  });

  it("expands world map node touch magnetism to >= 42px screen radius at zoomed-out mobile scale", () => {
    const mockState = {
      squads: {},
      locations: {
        taihu: {
          id: "taihu",
          name: "Taihu",
          x: 500,
          y: 400,
        },
      },
    } as unknown as WorldState;

    const vp = { zoom: 0.45, panX: 0, panY: 0 };
    // City screen center is (225, 180). Tap 36px away on screen -> 80 world units away!
    const tapX = 225 + 36;
    const tapY = 180;

    // Fine desktop mouse radius is 28 / 0.5 = 56 world units -> misses at 80 world units
    expect(hitTestWorldMap(mockState, vp, tapX, tapY, false)).toBeNull();
    // Coarse touch magnetism guarantees 42px screen-space radius (93.3 world units) -> hits!
    expect(hitTestWorldMap(mockState, vp, tapX, tapY, true)).toEqual({
      kind: "location",
      locationId: "taihu",
      x: 500,
      y: 400,
    });
  });

  it("injects hitstop freeze-frames, shockwaves, and counter seals in San9 duel VFX (and respects reducedMotion)", () => {
    const anim = createSan9ArenaAnimState();
    triggerSan9ExchangeVfx(
      anim,
      {
        step: 1,
        actor: "player",
        kind: "finisher",
        damage: 118,
        crit: true,
        skillName: "Taihu Slash",
        callout: "Taihu Slash!",
        playerHpAfter: 240,
        enemyHpAfter: 80,
        playerSpiritAfter: 10,
        enemySpiritAfter: 45,
      },
      360,
      220,
      {
        critPrefix: "CRIT ",
        counterTag: "COUNTER",
        guardBreakTag: "BREAK",
        healTag: "HEAL",
        clashCounterSeal: "COUNTER!",
        clashBreakSeal: "GUARD BROKEN",
      },
      false
    );

    expect(anim.hitstopSec).toBeGreaterThan(0.06);
    expect(anim.shockwaves.length).toBe(1);
    expect(anim.playerLunge).toBe(1);

    // During hitstop window, pose & lunge stay locked at peak impact (1.0)
    stepSan9ArenaAnim(anim, 0.03);
    expect(anim.playerLunge).toBe(1);
    expect(anim.hitstopSec).toBeGreaterThan(0);

    // Once hitstop elapses, normal decay resumes
    stepSan9ArenaAnim(anim, 0.05);
    stepSan9ArenaAnim(anim, 0.03);
    expect(anim.playerLunge).toBeLessThan(1);

    // Reduced motion suppresses hitstop & camera shake
    const calmAnim = createSan9ArenaAnimState();
    triggerSan9ExchangeVfx(
      calmAnim,
      {
        step: 2,
        actor: "enemy",
        kind: "counter",
        damage: 42,
        callout: "Counter!",
        playerHpAfter: 198,
        enemyHpAfter: 80,
        playerSpiritAfter: 20,
        enemySpiritAfter: 55,
      },
      360,
      220,
      {
        critPrefix: "CRIT ",
        counterTag: "COUNTER",
        guardBreakTag: "BREAK",
        healTag: "HEAL",
        clashCounterSeal: "COUNTER!",
      },
      true
    );
    expect(calmAnim.hitstopSec).toBe(0);
    expect(calmAnim.shake).toBe(0);
    expect(calmAnim.clashSeal?.text).toBe("COUNTER!");
  });

  it("manages haptics & reduced-motion preferences and dispatches navigator.vibrate patterns", () => {
    resetTactileStateForTest();
    const vibrateSpy = vi.fn(() => true);
    vi.stubGlobal("navigator", { vibrate: vibrateSpy });

    expect(getTactilePreferences().hapticsEnabled).toBe(true);
    expect(triggerHaptic("stamp", true)).toBe(true);
    expect(vibrateSpy).toHaveBeenCalledWith([18, 24, 28]);

    setHapticsEnabled(false);
    vibrateSpy.mockClear();
    expect(triggerHaptic("heavy", true)).toBe(false);
    expect(vibrateSpy).not.toHaveBeenCalled();

    setReducedMotion(true);
    expect(getTactilePreferences().reducedMotion).toBe(true);
    setReducedMotion(false);
    setHapticsEnabled(true);
    vi.unstubAllGlobals();
  });
});
