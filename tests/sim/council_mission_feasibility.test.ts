import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  abandonCouncilMission,
  acceptCouncilMission,
  addCharacterMerit,
  estimateCouncilMission,
  getActiveCouncilMission,
  getCharacterMerit,
  openCouncil,
} from "../../src/sim/career";
import { buildPackBundleFromRawFiles, createWorldFromPack } from "../../src/sim/packLoader";
import { DeterministicRNG } from "../../src/sim/rng";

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

function makeWorld(seed = 202660) {
  const pack = buildPackBundleFromRawFiles(loadRawPackFiles());
  return createWorldFromPack(pack, {
    scenarioId: "epic_crack",
    playerCharId: "char_shen_qingqiu",
    seed,
  });
}

describe("Council Mission Feasibility, Pre-Accept Estimation & Abandonment", () => {
  it("generates reachable nearby missions for Taihu with realistic travel-adjusted deadlines", () => {
    const state = makeWorld(601);
    const res = openCouncil(state, state.playerCharId, new DeterministicRNG(601));
    expect(res.ok).toBe(true);
    expect(res.session).not.toBeNull();
    expect(res.session!.missions.length).toBeGreaterThan(0);

    for (const m of res.session!.missions) {
      const est = estimateCouncilMission(state, m, state.playerCharId);
      expect(est.bestTravelDays).not.toBeNull();
      expect(est.reachableInTime).toBe(true);
      expect(m.deadlineDays).toBeGreaterThan(est.bestTravelDays!);
    }
  });

  it("allows penalty-free abandonment of unreachable/overdue missions and applies -15 merit for feasible ones", () => {
    const state = makeWorld(602);
    const player = state.characters[state.playerCharId]!;
    addCharacterMerit(state, player.id, 100);
    const councilRes = openCouncil(state, player.id, new DeterministicRNG(602));
    const mission = councilRes.session!.missions[0]!;
    acceptCouncilMission(state, mission.id, player.id);

    // Case 1: Feasible mission abandoned voluntarily -> -15 merit
    const meritBefore = getCharacterMerit(state, player.id);
    const abRes1 = abandonCouncilMission(state, player.id);
    expect(abRes1.ok).toBe(true);
    expect(abRes1.meritPenalty).toBe(15);
    expect(getCharacterMerit(state, player.id)).toBe(meritBefore - 15);
    expect(getActiveCouncilMission(state, player.id)).toBeNull();

    // Case 2: Impossible/overdue cross-map mission (e.g. Taihu -> Shuofang with 2 days left) -> 0 penalty
    const mission2 = councilRes.session!.missions[1]!;
    acceptCouncilMission(state, mission2.id, player.id);
    const active = getActiveCouncilMission(state, player.id)!;
    active.targetLocationId = "loc_shuofang_city";
    active.deadlineDays = 2;
    state.vars[`active_mission_${player.id}`] = JSON.stringify(active);

    const meritBefore2 = getCharacterMerit(state, player.id);
    const abRes2 = abandonCouncilMission(state, player.id);
    expect(abRes2.ok).toBe(true);
    expect(abRes2.meritPenalty).toBe(0);
    expect(getCharacterMerit(state, player.id)).toBe(meritBefore2);
    expect(getActiveCouncilMission(state, player.id)).toBeNull();
  });
});
