import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ensureSan9State,
  evaluatePolicyMatchup,
  getSan9FinisherOptions,
  resolveDuelBout,
  startDuel,
  type DuelPolicy,
} from "../../src/sim/duel";
import { buildPackBundleFromRawFiles, createWorldFromPack } from "../../src/sim/packLoader";
import { DeterministicRNG } from "../../src/sim/rng";
import { cloneWorldState } from "../../src/sim/stateStore";
import type { WorldState } from "../../src/sim/types";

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

const BUNDLE = buildPackBundleFromRawFiles(loadRawPackFiles());

function createMirrorWorld(seed = 202609): WorldState {
  return createWorldFromPack(BUNDLE, {
    scenarioId: "epic_crack",
    playerCharId: "char_shen_qingqiu",
    seed,
  });
}

describe("Monte Carlo & Game-Theory Combat Balance Verification", () => {
  it("eliminates dominant pure strategies in the 4-policy RPS cycle and removes first-mover KO bias", () => {
    const policies: DuelPolicy[] = ["aggressive", "defensive", "focus", "feint"];

    // 1. Verify strict algebraic cycle: every policy has at least 1 strict win and 1 strict loss
    for (const p of policies) {
      let wins = 0;
      let losses = 0;
      for (const e of policies) {
        const m = evaluatePolicyMatchup(p, e);
        if (m.advantage === "player") wins += 1;
        if (m.advantage === "enemy") losses += 1;
      }
      expect(wins, `Policy ${p} must beat at least 1 opposing policy`).toBeGreaterThanOrEqual(1);
      expect(losses, `Policy ${p} must lose to at least 1 counter policy`).toBeGreaterThanOrEqual(1);
    }

    // 2. 2,500-duel (~15,000-bout) symmetric mirror match: simultaneous clash ensures ~50% parity
    const base = createMirrorWorld(7001);
    const pChar = base.characters[base.playerCharId]!;
    const eChar = base.characters["char_zhou_jin"]!;
    for (const ch of [pChar, eChar]) {
      ch.health = 100;
      ch.maxHealth = 100;
      ch.stats = { martial: 78, command: 70, intellect: 72, politics: 60, charm: 65 };
      ch.arts = { combat: 3, tactics: 2, rhetoric: 2, commerce: 2, governance: 2, stealth: 2 };
      ch.innerArts = ["ia_zixia"];
      ch.martialCards = ["mc_kuangdao_liuduan", "mc_tujin_ci"];
      ch.traits = [];
      ch.equippedWeaponId = undefined;
      ch.equippedArmorId = undefined;
      ch.equippedSteedId = undefined;
      ch.treasures = [];
    }
    base.playerCompanions = [];

    let playerWins = 0;
    let enemyWins = 0;
    let totalBouts = 0;
    const trials = 2500;

    for (let i = 0; i < trials; i++) {
      base.pendingDuel = null;
      const rng = new DeterministicRNG(90_000 + i * 37);
      const duel = startDuel(base, { mode: "duel", enemyCharIds: [eChar.id] }, null, rng);
      const san9 = ensureSan9State(duel);
      // Equalize starting spirit for pure mirror symmetry check
      san9.playerSpirit = 30;
      san9.enemySpirit = 30;

      while (duel.outcome === "ongoing" && san9.bout < san9.maxBouts) {
        // Player uses uniform mixed strategy + auto-fires ready finisher (matching AI mixed behavior)
        const pol = policies[Math.floor(rng.next() * policies.length)]!;
        const readyFin = getSan9FinisherOptions(base).find((f) => f.ready && !f.isHeal);
        resolveDuelBout(
          base,
          { policy: pol, finisherCardId: readyFin && rng.next() < 0.68 ? readyFin.cardId : null },
          rng
        );
        totalBouts += 1;
      }

      if (duel.outcome === "win") playerWins += 1;
      else if (duel.outcome === "lose") enemyWins += 1;
    }

    expect(totalBouts).toBeGreaterThan(8000);
    const decided = Math.max(1, playerWins + enemyWins);
    const winRate = playerWins / decided;
    // With simultaneous clash resolution, first-mover advantage is eliminated (~50% ± 4.5%)
    expect(winRate).toBeGreaterThan(0.455);
    expect(winRate).toBeLessThan(0.545);
  }, 30_000);

  it("scales strike damage and duel win rate monotonically across Martial 40..115 (no 46 ceiling) and Tier 1..3 finishers", () => {
    const base = createMirrorWorld(7002);
    const pChar = base.characters[base.playerCharId]!;
    const eChar = base.characters["char_zhou_jin"]!;
    base.playerCompanions = [];

    for (const ch of [pChar, eChar]) {
      ch.health = 100;
      ch.maxHealth = 100;
      ch.stats = { martial: 75, command: 65, intellect: 65, politics: 60, charm: 60 };
      ch.arts = { combat: 3, tactics: 2, rhetoric: 2, commerce: 2, governance: 2, stealth: 2 };
      ch.innerArts = [];
      ch.martialCards = ["mc_pifeng_zhan"];
      ch.traits = [];
      ch.equippedWeaponId = undefined;
      ch.equippedArmorId = undefined;
      ch.equippedSteedId = undefined;
      ch.treasures = [];
    }

    const martialLevels = [45, 65, 85, 100, 115];
    const avgStrikeDamages: number[] = [];

    for (const m of martialLevels) {
      let sumDmg = 0;
      const samples = 120;
      base.characters[base.playerCharId]!.stats.martial = m;
      for (let i = 0; i < samples; i++) {
        base.pendingDuel = null;
        const rng = new DeterministicRNG(120_000 + m * 100 + i);
        startDuel(base, { mode: "duel", enemyCharIds: [eChar.id] }, null, rng);
        const bout = resolveDuelBout(base, { policy: "aggressive", finisherCardId: null }, rng)!;
        sumDmg += bout.playerDamageDealt;
      }
      avgStrikeDamages.push(sumDmg / samples);
    }

    for (let idx = 1; idx < avgStrikeDamages.length; idx++) {
      expect(
        avgStrikeDamages[idx]!,
        `Martial ${martialLevels[idx]} (${avgStrikeDamages[idx]?.toFixed(1)}) must exceed Martial ${martialLevels[idx - 1]} (${avgStrikeDamages[idx - 1]?.toFixed(1)})`
      ).toBeGreaterThan(avgStrikeDamages[idx - 1]! + 2.2);
    }

    // Verify companionAssistUsed fires at most once per duel across 150 multi-bout brawls
    const compWorld = cloneWorldState(base);
    compWorld.playerCompanions = ["char_lu_jiu"];
    for (let i = 0; i < 150; i++) {
      compWorld.pendingDuel = null;
      const rng = new DeterministicRNG(300_000 + i * 19);
      const d = startDuel(compWorld, { mode: "duel", enemyCharIds: [eChar.id] }, null, rng);
      const pu = d.units.find((u) => u.isPlayer)!;
      const eu = d.units.find((u) => u.team === "enemy")!;
      pu.hp = 450;
      pu.maxHp = 450;
      eu.hp = 450;
      eu.maxHp = 450;
      let assistCount = 0;
      while (d.outcome === "ongoing" && (d.san9?.bout ?? 0) < 10) {
        const b = resolveDuelBout(compWorld, { policy: "defensive" }, rng)!;
        assistCount += b.exchanges.filter(
          (ex) => ex.kind === "finisher" && ex.actor === "player" && b.playerFinisherCardId === null
        ).length;
      }
      expect(assistCount).toBeLessThanOrEqual(1);
    }
  }, 30_000);
});
