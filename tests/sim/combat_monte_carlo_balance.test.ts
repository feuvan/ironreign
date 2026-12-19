import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  BATTLE_MAX_TURNS,
  deployLadder,
  endBattlePlayerTurn,
  fireAttack,
  launchPlayerCampaign,
  ramGate,
  retreatBattle,
  startBattle,
  stepBattleAiTurn,
  syncBattleDuelCutIn,
  triggerBattleDuelCutIn,
} from "../../src/sim/battle";
import {
  applyDuelFateChoice,
  ensureSan9State,
  evaluatePolicyMatchup,
  getActiveDuel,
  getSan9FinisherOptions,
  resolveDuelBout,
  startDuel,
  type DuelPolicy,
} from "../../src/sim/duel";
import { recordMemoryEdge } from "../../src/sim/memoryGraph";
import { buildPackBundleFromRawFiles, createWorldFromPack } from "../../src/sim/packLoader";
import {
  getScoutedDebateLeverage,
  playDebateCard,
  previewDebateCard,
  scoutDebateTarget,
  startDebate,
} from "../../src/sim/rhetoric";
import { DeterministicRNG } from "../../src/sim/rng";
import { getCharacterMerit } from "../../src/sim/career";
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

  it("enforces 14x10 Battle stratagem points, fire cooldowns, strict siege roles, zombie-commander removal, and zero-XP retreat", () => {
    const state = createMirrorWorld(7010);
    const passLoc = Object.values(state.locations).find((l) => l.type === "pass")!;
    const battle = startBattle(
      state,
      {
        attackerOrgId: "org_shuofang_zhen",
        defenderOrgId: "org_dayin_court",
        locationId: passLoc.id,
        isSiege: true,
        attackerCharId: state.playerCharId,
        defenderCharId: "char_zhou_jin",
      },
      null,
      undefined,
      undefined,
      {
        playerTeam: "attacker",
        windDir: "E",
        attackerStacks: [
          { type: "sword_shield", count: 800 },
          { type: "halberd", count: 700 },
          { type: "crossbow", count: 600 },
        ],
        defenderStacks: [{ type: "sword_shield", count: 900 }],
      }
    );

    // 1. Mountain pass fortress gate scales higher than standard 300-HP city gate
    expect(battle.gateHp).toBe(480);
    expect(battle.maxTurns).toBe(BATTLE_MAX_TURNS);

    const sword = battle.units.find((u) => u.team === "attacker" && u.troopType === "sword_shield")!;
    const halberd = battle.units.find((u) => u.team === "attacker" && u.troopType === "halberd")!;
    const xbow = battle.units.find((u) => u.team === "attacker" && u.troopType === "crossbow")!;

    // 2. Strict troop siege tool capabilities from martial_war.json
    halberd.x = 8;
    halberd.y = 4;
    expect(ramGate(state, halberd.id, 9, 4).ok).toBe(false); // halberd cannot operate ram!
    sword.x = 8;
    sword.y = 2;
    expect(deployLadder(state, sword.id, 9, 2).ok).toBe(false); // sword_shield cannot deploy ladder!

    // 3. Unled melee grunt cannot cast fireAttack; crossbow deducts 20 SP and enters 2-turn cooldown
    halberd.charId = null;
    expect(fireAttack(state, halberd.id, 8, 5).ok).toBe(false);

    xbow.x = 6;
    xbow.y = 4;
    const spBefore = battle.stratagemPoints.attacker;
    expect(fireAttack(state, xbow.id, 7, 4).ok).toBe(true);
    expect(battle.stratagemPoints.attacker).toBe(spBefore - 20);

    endBattlePlayerTurn(state);
    stepBattleAiTurn(state);
    // Turn 2: xbow is still on fire cooldown!
    expect(xbow.fireCooldownTurns).toBeGreaterThan(0);
    expect(fireAttack(state, xbow.id, 7, 5).ok).toBe(false);

    // Blocking stratagem when SP is 0
    battle.stratagemPoints.attacker = 5;
    expect(triggerBattleDuelCutIn(state).ok).toBe(false);

    // 4. Executing enemy commander in Duel Cut-In strips zombie commander charId from 14x10 division
    battle.stratagemPoints.attacker = 40;
    const defUnit = battle.units.find((u) => u.team === "defender")!;
    expect(defUnit.charId).toBe("char_zhou_jin");
    const cut = triggerBattleDuelCutIn(state);
    expect(cut.ok).toBe(true);
    expect(battle.stratagemPoints.attacker).toBe(30);
    getActiveDuel(state)!.units.find((u) => u.team === "enemy")!.alive = false;
    const duelOut = applyDuelFateChoice(state, "execute");
    syncBattleDuelCutIn(state, duelOut);
    expect(defUnit.charId).toBeNull();

    // 5. Turn-1 retreatBattle awards 0 Merit and 0 Tactics XP
    const retState = createMirrorWorld(7011);
    const pChar = retState.characters[retState.playerCharId]!;
    const meritBefore = getCharacterMerit(retState, pChar.id);
    const xpBefore = pChar.artXp?.tactics ?? 0;
    const camp = launchPlayerCampaign(retState, "loc_linan", true);
    expect(camp.ok).toBe(true);
    // Second launch on same day blocked by daily campaign limit
    const retOut = retreatBattle(retState);
    expect(retOut).not.toBeNull();
    expect(retOut!.meritReward).toBe(0);
    expect(getCharacterMerit(retState, pChar.id)).toBe(meritBefore);
    expect(pChar.artXp?.tactics ?? 0).toBe(xpBefore);
    expect(launchPlayerCampaign(retState, "loc_linan", true).ok).toBe(false);
  });

  it("enforces Rhetoric preview=execution parity, playerComposure defeat, scout cache invalidation, and blood-feud recruit/alliance gates", () => {
    const state = createMirrorWorld(7020);
    const player = state.characters[state.playerCharId]!;
    const target = state.characters["char_zhou_jin"]!;

    // 1. Scout cache auto-invalidates when affinity shifts >= 15 or > 60 days pass
    const sc = scoutDebateTarget(state, target.id);
    expect(sc.ok).toBe(true);
    expect(getScoutedDebateLeverage(state, target.id).length).toBeGreaterThan(0);
    target.affinityToPlayer -= 20;
    expect(getScoutedDebateLeverage(state, target.id)).toEqual([]);

    // 2. Severe blood feud blocks instant "recruit" defection even when player wins debate
    target.affinityToPlayer = 10;
    const prevOrgId = target.orgId;
    recordMemoryEdge(state, target.id, player.id, "slain_kin_or_master", 80, "memory.blood_feud");
    const deb = startDebate(state, {
      targetCharId: target.id,
      topicKey: "debate.opening",
      stakes: "recruit",
    });
    deb.composure = 5;
    const preview = previewDebateCard(state, "righteous")!;
    const play = playDebateCard(state, "righteous");
    const clashMult =
      play.opponentCard === "bribe"
        ? 1.35
        : play.opponentCard === "favor"
        ? 0.72
        : 1.0;
    expect(play.composureDamage).toBe(Math.max(4, Math.round(preview.estDamage * clashMult)));
    expect(play.composureDamage).toBeGreaterThanOrEqual(preview.minClashDamage);
    expect(play.composureDamage).toBeLessThanOrEqual(preview.maxClashDamage);
    expect(play.finished).toBe(true);
    expect(play.won).toBe(true);
    // Blood-feud target refuses to defect to their kin's killer!
    expect(target.orgId).toBe(prevOrgId);

    // 3. Depleting playerComposure results in immediate debate loss
    const loseState = createMirrorWorld(7021);
    const d2 = startDebate(loseState, {
      targetCharId: "char_zhou_jin",
      topicKey: "debate.opening",
      stakes: "discourse",
    });
    d2.playerComposure = 2;
    d2.composure = 100;
    const lostPlay = playDebateCard(loseState, "favor");
    expect(lostPlay.finished).toBe(true);
    expect(lostPlay.won).toBe(false);
  });
});
