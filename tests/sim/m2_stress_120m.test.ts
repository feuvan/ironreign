import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runDailyAiTick, runMonthlyAiTick } from "../../src/sim/agentAi";
import { closeCouncil } from "../../src/sim/career";
import { submitChoice } from "../../src/sim/interpreter/vm";
import { buildPackBundleFromRawFiles, createWorldFromPack } from "../../src/sim/packLoader";
import { resolveInterception, tickDay } from "../../src/sim/timeEngine";
import type { SimHooks, WorldState } from "../../src/sim/types";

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

function assertAllNumbersFinite(obj: unknown, label: string): void {
  if (typeof obj === "number") {
    if (!Number.isFinite(obj)) {
      throw new Error(`Non-finite number at ${label}: ${String(obj)}`);
    }
    return;
  }
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) {
      assertAllNumbersFinite(obj[i], `${label}[${i}]`);
    }
    return;
  }
  if (obj !== null && typeof obj === "object") {
    for (const [key, val] of Object.entries(obj)) {
      assertAllNumbersFinite(val, `${label}.${key}`);
    }
  }
}

function assertWorldInvariantsAtMonth(state: WorldState, monthIndex: number): void {
  const context = `scenario=${state.scenarioId} month=${monthIndex} (Y${state.year}M${state.month}D${state.day})`;

  // 1. Finite numeric fields across all locations, organizations, and characters
  for (const loc of Object.values(state.locations)) {
    assertAllNumbersFinite(loc, `${context} location.${loc.id}`);
    expect(loc.population, `${context} ${loc.id}.population`).toBeGreaterThanOrEqual(100);
    expect(loc.population, `${context} ${loc.id}.population`).toBeLessThanOrEqual(500_000);
    expect(loc.treasury, `${context} ${loc.id}.treasury`).toBeGreaterThanOrEqual(0);
    expect(loc.treasury, `${context} ${loc.id}.treasury`).toBeLessThanOrEqual(10_000_000);
    expect(loc.granary, `${context} ${loc.id}.granary`).toBeGreaterThanOrEqual(0);
    expect(loc.granary, `${context} ${loc.id}.granary`).toBeLessThanOrEqual(5_000_000);
    expect(loc.totalGarrison, `${context} ${loc.id}.totalGarrison`).toBeGreaterThanOrEqual(0);
    expect(loc.totalGarrison, `${context} ${loc.id}.totalGarrison`).toBeLessThanOrEqual(200_000);
    for (const [troopType, count] of Object.entries(loc.garrisonTroops)) {
      if (count !== undefined) {
        expect(count, `${context} ${loc.id}.garrisonTroops.${troopType}`).toBeGreaterThanOrEqual(0);
        expect(count, `${context} ${loc.id}.garrisonTroops.${troopType}`).toBeLessThanOrEqual(200_000);
      }
    }
  }

  for (const org of Object.values(state.organizations)) {
    assertAllNumbersFinite(org, `${context} org.${org.id}`);
    expect(org.treasury, `${context} ${org.id}.treasury`).toBeGreaterThanOrEqual(0);
    expect(org.treasury, `${context} ${org.id}.treasury`).toBeLessThanOrEqual(10_000_000);
    expect(org.granary, `${context} ${org.id}.granary`).toBeGreaterThanOrEqual(0);
    expect(org.granary, `${context} ${org.id}.granary`).toBeLessThanOrEqual(5_000_000);
  }

  let aliveNpcCount = 0;
  for (const ch of Object.values(state.characters)) {
    assertAllNumbersFinite(ch, `${context} char.${ch.id}`);
    if (ch.alive && ch.id !== state.playerCharId) {
      aliveNpcCount += 1;
    }
  }

  expect(aliveNpcCount, `${context} aliveNpcCount`).toBeGreaterThanOrEqual(110);
  expect(aliveNpcCount, `${context} aliveNpcCount`).toBeLessThanOrEqual(180);
}

function run120MonthSimulation(scenarioId: "epic_crack" | "shuffled_chaos", seed: number): WorldState {
  const bundle = buildPackBundleFromRawFiles(DAYIN_RAW);
  const state = createWorldFromPack(bundle, { scenarioId, seed });

  const hooks: SimHooks = {
    onDayTick: (st) => runDailyAiTick(st),
    onMonthTick: (st) => runMonthlyAiTick(st),
  };

  let monthsElapsed = 0;

  for (let d = 0; d < 3600; d++) {
    const prevMonth = state.month;
    const prevYear = state.year;

    const advanced = tickDay(state, hooks);
    expect(advanced, `tickDay halted unexpectedly at day ${d} (${state.autoPauseReason})`).toBe(true);

    // Resolve any modal auto-pauses cleanly in headless simulation
    if (state.pendingEvent) {
      submitChoice(state, 0, hooks);
    }
    if (state.pendingInterception) {
      resolveInterception(state, "avoid", hooks);
    }
    if (state.pendingCouncil) {
      closeCouncil(state);
    }

    if (state.month !== prevMonth || state.year !== prevYear) {
      monthsElapsed += 1;
      assertWorldInvariantsAtMonth(state, monthsElapsed);
    }
  }

  expect(state.totalDays).toBe(3600);
  expect(monthsElapsed).toBe(120);
  assertWorldInvariantsAtMonth(state, 120);

  return state;
}

describe("M2 10-Year (120-Month = 3,600-Day) Headless World Simulation Stress Test", () => {
  it("completes 120 months in epic_crack with bounded finite numbers and living-world activity", () => {
    const state = run120MonthSimulation("epic_crack", 20261213);

    expect(state.statsCounters.warsDeclared).toBeGreaterThan(0);
    expect(state.statsCounters.caravansCompleted).toBeGreaterThan(0);
    expect(state.statsCounters.sectEvents).toBeGreaterThan(0);
    expect(state.statsCounters.memoryEdgesCreated).toBeGreaterThan(0);
    expect(state.statsCounters.battlesFought).toBeGreaterThan(0);
    expect(state.gazette.length).toBeGreaterThan(0);
  }, 30_000);

  it("completes 120 months in shuffled_chaos with bounded finite numbers and living-world activity", () => {
    const state = run120MonthSimulation("shuffled_chaos", 99887766);

    expect(state.statsCounters.warsDeclared).toBeGreaterThan(0);
    expect(state.statsCounters.caravansCompleted).toBeGreaterThan(0);
    expect(state.statsCounters.sectEvents).toBeGreaterThan(0);
    expect(state.statsCounters.memoryEdgesCreated).toBeGreaterThan(0);
    expect(state.statsCounters.battlesFought).toBeGreaterThan(0);
    expect(state.gazette.length).toBeGreaterThan(0);
  }, 30_000);
});
