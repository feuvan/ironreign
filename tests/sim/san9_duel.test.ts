import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  applyDuelFateChoice,
  completeDuel,
  ensureSan9State,
  evaluatePolicyMatchup,
  fastResolveSan9Duel,
  getActiveDuel,
  getSan9FinisherOptions,
  queueDuelFinisher,
  resolveDuelBout,
  setDuelPolicy,
  startDuel,
} from "../../src/sim/duel";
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

function makeTestWorld(seed = 202609) {
  const pack = buildPackBundleFromRawFiles(loadRawPackFiles());
  return createWorldFromPack(pack, {
    scenarioId: "epic_crack",
    playerCharId: "char_shen_qingqiu",
    seed,
  });
}

describe("RTK9 (三国志9) Style Personal Duel Deterministic Engine", () => {
  it("enforces the 4-policy tactical matrix (Assault / Guard / Focus / Feint)", () => {
    // Aggressive > Feint
    const aggVsFeint = evaluatePolicyMatchup("aggressive", "feint");
    expect(aggVsFeint.advantage).toBe("player");
    expect(aggVsFeint.playerAtkMult).toBeGreaterThan(1.2);

    // Defensive > Aggressive triggers Parry Counter
    const defVsAgg = evaluatePolicyMatchup("defensive", "aggressive");
    expect(defVsAgg.advantage).toBe("player");
    expect(defVsAgg.playerParryCounter).toBe(true);
    expect(defVsAgg.enemyAtkMult).toBeLessThan(0.7);

    // Focus > Defensive punishes passive turtling; Feint vs Defensive is an even probe
    const focusVsDef = evaluatePolicyMatchup("focus", "defensive");
    expect(focusVsDef.advantage).toBe("player");
    expect(focusVsDef.playerAtkMult).toBeGreaterThan(focusVsDef.enemyAtkMult);

    const feintVsDef = evaluatePolicyMatchup("feint", "defensive");
    expect(feintVsDef.advantage).toBe("even");
    expect(feintVsDef.playerInterrupt).toBe(false);

    // Feint > Focus triggers Guard Break / Interrupt
    const feintVsFocus = evaluatePolicyMatchup("feint", "focus");
    expect(feintVsFocus.advantage).toBe("player");
    expect(feintVsFocus.playerInterrupt).toBe(true);
  });

  it("produces bit-for-bit identical bout sequences under identical seeds", () => {
    const s1 = makeTestWorld(9001);
    const s2 = makeTestWorld(9001);

    startDuel(s1, { mode: "duel", enemyCharIds: ["char_zhou_jin"] });
    startDuel(s2, { mode: "duel", enemyCharIds: ["char_zhou_jin"] });

    setDuelPolicy(s1, "focus");
    setDuelPolicy(s2, "focus");
    const b1a = resolveDuelBout(s1);
    const b2a = resolveDuelBout(s2);
    expect(b1a).toEqual(b2a);

    setDuelPolicy(s1, "defensive");
    setDuelPolicy(s2, "defensive");
    const b1b = resolveDuelBout(s1);
    const b2b = resolveDuelBout(s2);
    expect(b1b).toEqual(b2b);
  });

  it("builds Spirit, queues and unleashes learned Martial Finishers cleanly", () => {
    const state = makeTestWorld(9002);
    const duel = startDuel(state, { mode: "duel", enemyCharIds: ["char_zhou_jin"] });
    const san9 = ensureSan9State(duel);

    // Boost spirit via focus bout or directly test finisher readiness
    san9.playerSpirit = 85;
    const finishers = getSan9FinisherOptions(state);
    expect(finishers.length).toBeGreaterThan(0);
    const dmgFinisher = finishers.find((f) => !f.isHeal && f.ready)!;
    expect(dmgFinisher).toBeDefined();

    expect(queueDuelFinisher(state, dmgFinisher.cardId)).toBe(true);
    expect(san9.queuedFinisherCardId).toBe(dmgFinisher.cardId);

    const bout = resolveDuelBout(state);
    expect(bout).not.toBeNull();
    expect(bout!.playerFinisherCardId).toBe(dmgFinisher.cardId);
    expect(bout!.exchanges.some((e) => e.kind === "finisher" && e.actor === "player")).toBe(true);
    expect(san9.queuedFinisherCardId).toBeNull();
  });

  it("progresses through multi-enemy gauntlet waves in brawl / night_raid modes", () => {
    const state = makeTestWorld(9003);
    const duel = startDuel(state, {
      mode: "brawl",
      enemyCharIds: ["char_zhou_jin", "char_shen_wanjin"],
    });
    const san9 = ensureSan9State(duel);
    expect(san9.totalEnemyCount).toBeGreaterThanOrEqual(2);
    expect(san9.defeatedEnemyCount).toBe(0);

    // Give player high martial so gauntlet sweeps cleanly
    const pUnit = duel.units.find((u) => u.isPlayer)!;
    pUnit.martial = 110;
    pUnit.hp = 400;
    pUnit.maxHp = 400;

    const finalBout = fastResolveSan9Duel(state, new DeterministicRNG(777));
    expect(finalBout).not.toBeNull();
    expect(duel.outcome).toBe("win");
    expect(san9.defeatedEnemyCount).toBe(san9.totalEnemyCount);
  });

  it("concludes sparring and lethal duels cleanly through fate/completion APIs", () => {
    const sparState = makeTestWorld(9004);
    startDuel(sparState, { mode: "duel", enemyCharIds: ["char_zhou_jin"], isSparring: true });
    fastResolveSan9Duel(sparState);
    const active = getActiveDuel(sparState)!;
    expect(active.outcome).not.toBe("ongoing");
    const outcome =
      active.outcome === "win"
        ? applyDuelFateChoice(sparState, "spare")
        : completeDuel(sparState);
    expect(outcome.ok).toBe(true);
    expect(outcome.isSparring).toBe(true);
    expect(getActiveDuel(sparState)).toBeNull();
  });
});
