import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  canLaunchCampaign,
  getAdjacentLocationIds,
  launchPlayerCampaign,
} from "../../src/sim/battle";
import { buildPackBundleFromRawFiles, createWorldFromPack } from "../../src/sim/packLoader";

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

function makeWorld(seed = 202640) {
  const pack = buildPackBundleFromRawFiles(loadRawPackFiles());
  return createWorldFromPack(pack, {
    scenarioId: "epic_crack",
    playerCharId: "char_shen_qingqiu",
    seed,
  });
}

describe("Phase 4: Real Strategic Campaign Validation & Garrison Dispatch", () => {
  it("blocks rank-0 non-outlaw characters from launching phantom armies", () => {
    const state = makeWorld(401);
    const player = state.characters[state.playerCharId]!;
    player.rank = 0;
    player.track = "court";
    const adj = getAdjacentLocationIds(state, player.locationId);
    const hostileAdj = adj.find(
      (id) => state.locations[id]?.ownerOrgId !== player.orgId
    )!;
    expect(hostileAdj).toBeTruthy();

    const check = canLaunchCampaign(state, player.id, hostileAdj);
    expect(check.ok).toBe(false);
    const launchRes = launchPlayerCampaign(state, hostileAdj, true);
    expect(launchRes.ok).toBe(false);
    expect(state.pendingBattle).toBeNull();
  });

  it("blocks teleport-sieging distant non-adjacent strongholds", () => {
    const state = makeWorld(402);
    const player = state.characters[state.playerCharId]!;
    const adjSet = new Set(getAdjacentLocationIds(state, player.locationId));
    const distantLoc = Object.values(state.locations).find(
      (loc) =>
        loc.id !== player.locationId &&
        loc.ownerOrgId !== player.orgId &&
        !adjSet.has(loc.id) &&
        !getAdjacentLocationIds(state, loc.id).some(
          (nid) => state.locations[nid]?.ownerOrgId === player.orgId
        )
    )!;
    expect(distantLoc).toBeTruthy();

    const check = canLaunchCampaign(state, player.id, distantLoc.id);
    expect(check.ok).toBe(false);
    const launchRes = launchPlayerCampaign(state, distantLoc.id, true);
    expect(launchRes.ok).toBe(false);
  });

  it("deducts real garrison troops from adjacent staging city when launching campaign and flags winter", () => {
    const state = makeWorld(403);
    state.season = "winter";
    const player = state.characters[state.playerCharId]!;
    const stagingLoc = state.locations[player.locationId]!;
    const adj = getAdjacentLocationIds(state, stagingLoc.id);
    const hostileAdj = adj.find(
      (id) => state.locations[id]?.ownerOrgId !== player.orgId
    )!;
    expect(hostileAdj).toBeTruthy();

    const garrisonBefore = stagingLoc.totalGarrison;
    expect(garrisonBefore).toBeGreaterThanOrEqual(100);

    const check = canLaunchCampaign(state, player.id, hostileAdj);
    expect(check.ok).toBe(true);
    expect(check.isWinter).toBe(true);
    expect(check.stagingLocationId).toBe(stagingLoc.id);
    expect(check.committedTroops).toBeGreaterThan(0);

    const launchRes = launchPlayerCampaign(state, hostileAdj, true);
    expect(launchRes.ok).toBe(true);
    expect(launchRes.battle).toBeDefined();
    expect(launchRes.committedTroops).toBeGreaterThan(0);
    expect(stagingLoc.totalGarrison).toBe(garrisonBefore - launchRes.committedTroops!);

    const deployedAttackerTroops = launchRes
      .battle!.units.filter((u) => u.team === "attacker")
      .reduce((s, u) => s + u.troops, 0);
    expect(deployedAttackerTroops).toBe(launchRes.committedTroops);
  });
});
