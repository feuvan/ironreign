import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { attackBattleUnit, previewBattleAttack, startBattle } from "../../src/sim/battle";
import { buildPackBundleFromRawFiles, createWorldFromPack } from "../../src/sim/packLoader";
import { playDebateCard, previewDebateCard, startDebate } from "../../src/sim/rhetoric";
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
    expect(preview!.counterDamage).toBe(0);

    const beforeTroops = def.troops;
    const res = attackBattleUnit(state, atk.id, def.x, def.y, new DeterministicRNG(123));
    expect(res.ok).toBe(true);
    const actualLoss = beforeTroops - def.troops;
    // Actual damage should match preview range (or cap at target's remaining troops)
    expect(actualLoss).toBeGreaterThanOrEqual(Math.min(beforeTroops, preview!.minLoss - 2));
    expect(actualLoss).toBeLessThanOrEqual(Math.min(beforeTroops, preview!.maxLoss + 2));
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
    expect(preview!.multiplier).toBeCloseTo(2.7, 2);
    expect(preview!.estDamage).toBeGreaterThan(20);

    const res = playDebateCard(state, "intimidate", undefined, undefined, new DeterministicRNG(19));
    expect(res.ok).toBe(true);
    expect(res.playerLine).toBeTruthy();
    expect(res.opponentLine).toBeTruthy();
  });
});
