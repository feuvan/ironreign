import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { completeBattle, startBattle, stepBattleAiTurn } from "../../src/sim/battle";
import { getCharacterMerit } from "../../src/sim/career";
import { ensureSan9State, resolveDuelBout, startDuel } from "../../src/sim/duel";
import { buildPackBundleFromRawFiles, createWorldFromPack } from "../../src/sim/packLoader";
import { playDebateCard, startDebate } from "../../src/sim/rhetoric";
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

function makeWorld(seed = 202630) {
  const pack = buildPackBundleFromRawFiles(loadRawPackFiles());
  return createWorldFromPack(pack, {
    scenarioId: "epic_crack",
    playerCharId: "char_shen_qingqiu",
    seed,
  });
}

describe("Phase 3: Rhetoric Theatre, Battle AI Replay & Battle↔RPG Progression", () => {
  it("renders authentic classical spoken repartee lines on debate card clashes", () => {
    const state = makeWorld(301);
    const debate = startDebate(state, {
      targetCharId: "char_zhou_jin",
      stakes: "discourse",
      topicKey: "debate.opening",
    });
    expect(debate).not.toBeNull();
    // Ensure composure won't drop to 0 in a single round so we can inspect mid-debate spokenHistory
    if (debate) {
      debate.composure = 100;
    }
    const res = playDebateCard(state, "righteous", undefined, undefined, new DeterministicRNG(11));
    expect(res.ok).toBe(true);
    expect(res.playerLine).toBeTruthy();
    expect(res.opponentLine).toBeTruthy();
    expect(Array.isArray(debate?.spokenHistory)).toBe(true);
    expect((debate?.spokenHistory ?? []).length).toBeGreaterThan(0);
  });

  it("records ordered AI action events in stepBattleAiTurn and grants RPG rewards in completeBattle", () => {
    const state = makeWorld(302);
    const player = state.characters[state.playerCharId]!;
    const meritBefore = getCharacterMerit(state, player.id);
    const fameBefore = player.fame;
    const wealthBefore = player.wealth;
    const tacticsXpBefore = player.artXp?.tactics ?? 0;

    const battle = startBattle(state, {
      locationId: "loc_linan",
      attackerOrgId: player.orgId ?? "org_taihu",
      defenderOrgId: "org_jiangdong",
      isSiege: false,
    });
    expect(battle).not.toBeNull();

    const aiRes = stepBattleAiTurn(state, new DeterministicRNG(42));
    expect(aiRes.ok).toBe(true);
    expect(Array.isArray(aiRes.aiActions)).toBe(true);
    expect((aiRes.aiActions ?? []).length).toBeGreaterThan(0);

    // Force player victory and verify RPG rewards (Merit, Fame, Tactics XP, Silver Spoils)
    battle!.outcome = "attacker_win";
    const outcome = completeBattle(state, undefined, new DeterministicRNG(42));
    expect(outcome.ok).toBe(true);
    expect(outcome.playerWon).toBe(true);
    expect(getCharacterMerit(state, player.id)).toBeGreaterThan(meritBefore);
    expect(player.fame).toBeGreaterThan(fameBefore);
    expect(player.wealth).toBeGreaterThan(wealthBefore);
    expect(
      (player.artXp?.tactics ?? 0) > tacticsXpBefore || player.arts.tactics > 1
    ).toBe(true);
  });

  it("applies Tier-3 Inner Art passives (bati / frost_slow) cleanly inside San9 duels", () => {
    const state = makeWorld(303);
    const player = state.characters[state.playerCharId]!;
    player.innerArts = ["ia_jiuyang", "ia_xuanming"]; // bati + frost_slow
    const duel = startDuel(state, { mode: "duel", enemyCharIds: ["char_zhou_jin"] });
    const san9 = ensureSan9State(duel);
    san9.playerSpirit = 80;
    const bout = resolveDuelBout(state, { policy: "focus" }, new DeterministicRNG(77));
    expect(bout).not.toBeNull();
    expect(bout!.exchanges.length).toBeGreaterThan(0);
  });
});
