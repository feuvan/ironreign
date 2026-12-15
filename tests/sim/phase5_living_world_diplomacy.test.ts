import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runMonthlyAiTick } from "../../src/sim/agentAi";
import {
  breakAlliance,
  declareWar,
  embargoOrganization,
  fundOrganization,
  proposeAlliance,
  proposePeace,
  resolveAiPeaceTreaties,
} from "../../src/sim/diplomacy";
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

function makeWorld(seed = 202650) {
  const pack = buildPackBundleFromRawFiles(loadRawPackFiles());
  return createWorldFromPack(pack, {
    scenarioId: "epic_crack",
    playerCharId: "char_shen_qingqiu",
    seed,
  });
}

describe("Phase 5: Living Kyushu Roaming NPCs & Grand Diplomacy", () => {
  it("supports full diplomatic lifecycle: war, peace, alliance, break alliance, fund & embargo", () => {
    const state = makeWorld(501);
    const player = state.characters[state.playerCharId]!;
    player.wealth = 3000;
    player.rank = 4;
    const myOrg = state.organizations[player.orgId!]!;
    const targetOrg = Object.values(state.organizations).find(
      (o) => o.id !== myOrg.id && o.track !== "outlaw"
    )!;

    // Declare war
    const warRes = declareWar(state, targetOrg.id);
    expect(warRes.ok).toBe(true);
    expect(myOrg.atWarWith).toContain(targetOrg.id);
    expect(targetOrg.atWarWith).toContain(myOrg.id);
    expect(myOrg.relations[targetOrg.id]).toBeLessThanOrEqual(-60);

    // Propose peace
    const peaceRes = proposePeace(state, targetOrg.id);
    expect(peaceRes.ok).toBe(true);
    expect(myOrg.atWarWith).not.toContain(targetOrg.id);
    expect(targetOrg.atWarWith).not.toContain(myOrg.id);

    // Fund organization boosts relation & target treasury (build goodwill across days before alliance)
    const targetTreasuryBefore = targetOrg.treasury;
    const relBeforeFund = myOrg.relations[targetOrg.id] ?? 0;
    const fundRes = fundOrganization(state, targetOrg.id);
    expect(fundRes.ok).toBe(true);
    expect(targetOrg.treasury).toBe(targetTreasuryBefore + 250);
    expect(myOrg.relations[targetOrg.id]).toBeGreaterThan(relBeforeFund);

    state.totalDays += 1;
    fundOrganization(state, targetOrg.id);
    state.totalDays += 1;
    fundOrganization(state, targetOrg.id);

    // Form alliance once goodwill threshold is met
    const allyRes = proposeAlliance(state, targetOrg.id);
    expect(allyRes.ok).toBe(true);
    expect(myOrg.allies).toContain(targetOrg.id);
    expect(targetOrg.allies).toContain(myOrg.id);

    // Break alliance
    const breakRes = breakAlliance(state, targetOrg.id);
    expect(breakRes.ok).toBe(true);
    expect(myOrg.allies).not.toContain(targetOrg.id);

    // Trade embargo drains target treasury & lowers relation
    const treasuryBeforeEmbargo = targetOrg.treasury;
    const embRes = embargoOrganization(state, targetOrg.id);
    expect(embRes.ok).toBe(true);
    expect(targetOrg.treasury).toBeLessThan(treasuryBeforeEmbargo);
  });

  it("roams idle NPCs organically across Kyushu over monthly ticks and resolves AI peace treaties", () => {
    const state = makeWorld(502);
    const initialLocations = new Map<string, string>();
    for (const c of Object.values(state.characters)) {
      if (c.alive && c.id !== state.playerCharId) {
        initialLocations.set(c.id, c.locationId);
      }
    }

    const rng = new DeterministicRNG(502);
    for (let m = 0; m < 6; m++) {
      state.totalDays += 30;
      runMonthlyAiTick(state, rng);
    }

    let movedCount = 0;
    for (const [id, origLoc] of initialLocations.entries()) {
      const ch = state.characters[id];
      if (ch && ch.alive && ch.locationId !== origLoc) {
        movedCount += 1;
      }
    }
    expect(movedCount).toBeGreaterThan(0);

    // Verify AI peace treaties dynamically resolve ongoing wars between exhausted factions
    const orgs = Object.values(state.organizations);
    const a = orgs[0]!;
    const b = orgs[1]!;
    a.treasury = 200;
    b.treasury = 200;
    if (!a.atWarWith.includes(b.id)) a.atWarWith.push(b.id);
    if (!b.atWarWith.includes(a.id)) b.atWarWith.push(a.id);

    let resolved = false;
    const peaceRng = new DeterministicRNG(777);
    for (let i = 0; i < 20; i++) {
      if (resolveAiPeaceTreaties(state, peaceRng) > 0 && !a.atWarWith.includes(b.id)) {
        resolved = true;
        break;
      }
    }
    expect(resolved).toBe(true);
  });
});
