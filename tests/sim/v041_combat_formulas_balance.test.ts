import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_BALANCE_CONFIG,
  evaluateItemEffectiveBudget,
} from "../../src/sim/balanceConfig";
import {
  attackBattleUnit,
  endBattlePlayerTurn,
  moveBattleUnit,
  predictBattleOutcome,
  previewBattleAttack,
  startBattle,
  stepBattleAiTurn,
} from "../../src/sim/battle";
import {
  computeFinisherCooldown,
  computeFinisherSpiritCost,
  ensureSan9State,
  pickSituationalDuelFinisher,
  resolveDuelBout,
  startDuel,
} from "../../src/sim/duel";
import { evaluateItemFormulaEquivalent } from "../../src/sim/economyLedger";
import { buildPackBundleFromRawFiles, createWorldFromPack } from "../../src/sim/packLoader";
import {
  doesCardMatchTarget,
  playDebateCard,
  previewDebateCard,
  scoutDebateTarget,
  startDebate,
} from "../../src/sim/rhetoric";
import { DeterministicRNG } from "../../src/sim/rng";
import type {
  BattleFormationId,
  DebateCardType,
  DuelPolicy,
  ItemDef,
  TroopType,
  WorldState,
} from "../../src/sim/types";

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

function makeWorld(seed: number): WorldState {
  return createWorldFromPack(BUNDLE, {
    scenarioId: "epic_crack",
    playerCharId: "char_shen_qingqiu",
    seed,
  });
}

function resetDuelists(state: WorldState, enemyId: string): void {
  const p = state.characters[state.playerCharId]!;
  const e = state.characters[enemyId]!;
  for (const ch of [p, e]) {
    ch.alive = true;
    ch.health = 100;
    ch.maxHealth = 100;
    ch.stats = { martial: 78, command: 70, intellect: 72, politics: 60, charm: 65 };
    ch.arts = { combat: 3, tactics: 2, rhetoric: 2, commerce: 2, governance: 2, stealth: 2 };
    ch.artXp = undefined;
    ch.traits = [];
    ch.treasures = [];
    ch.equippedWeaponId = undefined;
    ch.equippedArmorId = undefined;
    ch.equippedSteedId = undefined;
    ch.equipmentMastery = undefined;
    ch.innerArts = [];
    ch.martialCards = [];
  }
  state.playerCompanions = [];
  state.pendingDuel = null;
  state.autoPauseReason = null;
  state.vars = {};
  state.flags = {};
  state.memoryGraph = [];
  state.chronicleLog = [];
}

function countParetoDominated(
  items: readonly ItemDef[],
  scoreFn: (item: ItemDef) => number
): string[] {
  const dominated: string[] = [];
  for (let i = 0; i < items.length; i++) {
    const b = items[i]!;
    const sB = scoreFn(b);
    for (let j = 0; j < items.length; j++) {
      if (i === j) continue;
      const a = items[j]!;
      const sA = scoreFn(a);
      if (a.basePrice <= b.basePrice && sA >= sB && (a.basePrice < b.basePrice || sA > sB)) {
        dominated.push(`${b.id} dominated by ${a.id}`);
        break;
      }
    }
  }
  return dominated;
}

describe("v0.41.0 Combat Formula Decoupling & 52-Item Zero-Pareto Rebalance", () => {
  it("enforces zero Pareto-dominated items across all 52 pack items, <=18% intra-tier cost/FEP dispersion, cross-tier monotonicity, and #89 guards", () => {
    const state = makeWorld(41001);
    const allItems = Object.values(state.items);
    expect(allItems.length).toBe(52);

    const byKind = new Map<ItemDef["kind"], ItemDef[]>();
    for (const item of allItems) {
      const list = byKind.get(item.kind) ?? [];
      list.push(item);
      byKind.set(item.kind, list);
    }

    // 1. Zero Pareto dominance within every kind under both EP10 and FEP
    for (const [kind, list] of byKind.entries()) {
      expect(
        countParetoDominated(list, (it) => evaluateItemEffectiveBudget(it)),
        `${kind} EP10 Pareto dominated`
      ).toEqual([]);
      expect(
        countParetoDominated(list, (it) => evaluateItemFormulaEquivalent(it)),
        `${kind} FEP Pareto dominated`
      ).toEqual([]);
    }

    // 2. Zero Pareto dominance across combined 16-item gift + specialty gifting pool
    const giftPool = [...(byKind.get("gift") ?? []), ...(byKind.get("specialty") ?? [])];
    expect(giftPool.length).toBe(16);
    expect(
      countParetoDominated(giftPool, (it) => it.affinityValue ?? 0),
      "Combined gift+specialty Pareto dominated"
    ).toEqual([]);

    // 3. Intra-tier basePrice / FEP dispersion <= ±18% and cross-tier strict monotonicity T3 > T2 > T1
    const maxDispersion = DEFAULT_BALANCE_CONFIG.itemization.maxIntraTierCostDispersion;
    for (const [kind, list] of byKind.entries()) {
      const byTier = new Map<number, ItemDef[]>();
      for (const it of list) {
        const arr = byTier.get(it.tier) ?? [];
        arr.push(it);
        byTier.set(it.tier, arr);
      }
      const tiers = Array.from(byTier.keys()).sort((a, b) => a - b);
      for (const tier of tiers) {
        const group = byTier.get(tier)!;
        const ratios = group.map((it) => it.basePrice / Math.max(1, evaluateItemFormulaEquivalent(it)));
        const mean = ratios.reduce((s, r) => s + r, 0) / ratios.length;
        for (let idx = 0; idx < group.length; idx++) {
          const dev = Math.abs(ratios[idx]! - mean) / mean;
          expect(
            dev,
            `${kind} T${tier} ${group[idx]!.id} cost/FEP deviation ${(dev * 100).toFixed(1)}%`
          ).toBeLessThanOrEqual(maxDispersion);
        }
      }
      for (let tIdx = 1; tIdx < tiers.length; tIdx++) {
        const loTier = byTier.get(tiers[tIdx - 1]!)!;
        const hiTier = byTier.get(tiers[tIdx]!)!;
        const maxLoEp = Math.max(...loTier.map((it) => evaluateItemEffectiveBudget(it)));
        const minHiEp = Math.min(...hiTier.map((it) => evaluateItemEffectiveBudget(it)));
        expect(
          minHiEp,
          `${kind} T${tiers[tIdx]} min EP10 (${minHiEp}) must exceed T${tiers[tIdx - 1]} max EP10 (${maxLoEp})`
        ).toBeGreaterThan(maxLoEp);
      }
    }

    // 4. #89 Item 8 compatibility guards
    const zhaoyebai = state.items["item_ma_zhaoyebai"]!;
    expect(zhaoyebai.statBonus?.command).toBe(6);
    expect(zhaoyebai.statBonus?.charm).toBe(5);
    expect(zhaoyebai.statBonus?.martial).toBe(4);

    const yuding = state.items["item_yu_ding"]!;
    expect(yuding.statBonus?.charm).toBe(10);
    expect(yuding.statBonus?.politics).toBe(8);
    expect(yuding.artBonus?.governance).toBe(1);

    const troopUpkeeps = (
      ["sword_shield", "halberd", "crossbow", "heavy_cavalry", "dead_squad"] as TroopType[]
    ).map((id) => state.troopTypes[id]!.upkeep);
    expect(troopUpkeeps).toEqual([2, 2, 3, 5, 4]);
    expect(state.troopTypes["crossbow"]!.strongAgainst).not.toContain("dead_squad");
  });

  it("enforces symmetric duel spirit, ap+qi finisher curves, zero dead cards across 21 finishers, balanced 4 archetypes & 9 inner arts", () => {
    const base = makeWorld(41002);
    const enemyId = "char_zhou_jin";

    // Deterministic formula & #89 Item 4 checks
    const d0 = startDuel(base, { mode: "duel", enemyCharIds: [enemyId] }, null, new DeterministicRNG(11));
    const s0 = ensureSan9State(d0, base);
    expect(s0.playerSpirit).toBe(30);
    expect(s0.enemySpirit).toBe(30);

    // Finisher apCost + qiCost spirit costs and tier cooldowns
    const cT1Low = base.martialCards["mc_pifeng_zhan"]!;
    const cT2 = base.martialCards["mc_zhentui_zhang"]!;
    const cT3Fast = base.martialCards["mc_duanbi_canyang"]!;
    const cT3Heavy = base.martialCards["mc_potian_qiang"]!;
    expect(computeFinisherSpiritCost(cT1Low, base)).toBe(36);
    expect(computeFinisherSpiritCost(cT2, base)).toBe(49);
    expect(computeFinisherSpiritCost(cT3Fast, base)).toBe(62);
    expect(computeFinisherSpiritCost(cT3Heavy, base)).toBe(78);
    expect(computeFinisherCooldown(cT1Low, base)).toBe(2);
    expect(computeFinisherCooldown(cT2, base)).toBe(3);
    expect(computeFinisherCooldown(cT3Fast, base)).toBe(3);
    expect(computeFinisherCooldown(cT3Heavy, base)).toBe(4);

    // 1. Pure mirror win-rate [47%, 53%] & TTK [4.5, 7.5]
    const policies: DuelPolicy[] = ["aggressive", "defensive", "focus", "feint"];
    let pWins = 0;
    let eWins = 0;
    let boutsSum = 0;
    const mirrorTrials = 600;
    for (let i = 0; i < mirrorTrials; i++) {
      resetDuelists(base, enemyId);
      const p = base.characters[base.playerCharId]!;
      const e = base.characters[enemyId]!;
      p.innerArts = ["ia_zixia"];
      e.innerArts = ["ia_zixia"];
      p.martialCards = ["mc_kuangdao_liuduan", "mc_zhentui_zhang", "mc_tujin_ci"];
      e.martialCards = ["mc_kuangdao_liuduan", "mc_zhentui_zhang", "mc_tujin_ci"];
      const rng = new DeterministicRNG(80000 + i * 31);
      const duel = startDuel(base, { mode: "duel", enemyCharIds: [enemyId] }, null, rng);
      const san9 = ensureSan9State(duel, base);
      while (duel.outcome === "ongoing" && san9.bout < san9.maxBouts) {
        const pol = policies[Math.floor(rng.next() * policies.length)]!;
        const fin = rng.next() < 0.68 ? pickSituationalDuelFinisher(base, rng, pol) : null;
        resolveDuelBout(base, { policy: pol, finisherCardId: fin }, rng);
      }
      boutsSum += san9.bout;
      if (duel.outcome === "win") pWins += 1;
      else if (duel.outcome === "lose") eWins += 1;
    }
    const mirrorWr = pWins / Math.max(1, pWins + eWins);
    const avgTtk = boutsSum / mirrorTrials;
    expect(mirrorWr).toBeGreaterThanOrEqual(0.47);
    expect(mirrorWr).toBeLessThanOrEqual(0.53);
    expect(avgTtk).toBeGreaterThanOrEqual(4.5);
    expect(avgTtk).toBeLessThanOrEqual(7.5);

    // 2. 4-Archetype swapped-sides round-robin: [42%, 58%] overall, <= 68% per pair
    const archetypes: Array<{
      id: string;
      inner: string[];
      cards: string[];
      w: Record<DuelPolicy, number>;
    }> = [
      {
        id: "pojun_aggro",
        inner: ["ia_kuangdao_xin"],
        cards: ["mc_kuangdao_liuduan", "mc_zhentui_zhang", "mc_tujin_ci"],
        w: { aggressive: 45, feint: 20, focus: 20, defensive: 15 },
      },
      {
        id: "xuanwu_def",
        inner: ["ia_jinzhong"],
        cards: ["mc_songyang_haoran", "mc_jiehua_fanda", "mc_xuanwu_dun"],
        w: { defensive: 42, focus: 23, aggressive: 18, feint: 17 },
      },
      {
        id: "lingshe_feint",
        inner: ["ia_xuanming"],
        cards: ["mc_yuyin_jian", "mc_dupo_zhen", "mc_lingshe_chan"],
        w: { feint: 42, aggressive: 23, focus: 20, defensive: 15 },
      },
      {
        id: "zixia_focus",
        inner: ["ia_zixia"],
        cards: ["mc_potian_qiang", "mc_qingcheng_huajian", "mc_pifeng_zhan"],
        w: { focus: 40, defensive: 22, aggressive: 20, feint: 18 },
      },
    ];
    const pickWeighted = (w: Record<DuelPolicy, number>, rng: DeterministicRNG): DuelPolicy => {
      let r = rng.next() * (w.aggressive + w.defensive + w.focus + w.feint);
      for (const k of policies) {
        r -= w[k];
        if (r <= 0) return k;
      }
      return "aggressive";
    };
    const archW: Record<string, number> = Object.fromEntries(archetypes.map((a) => [a.id, 0]));
    const archN: Record<string, number> = Object.fromEntries(archetypes.map((a) => [a.id, 0]));
    for (let a = 0; a < archetypes.length; a++) {
      for (let b = a + 1; b < archetypes.length; b++) {
        let aWins = 0;
        let bWins = 0;
        for (const swap of [false, true]) {
          const A = swap ? archetypes[b]! : archetypes[a]!;
          const B = swap ? archetypes[a]! : archetypes[b]!;
          for (let i = 0; i < 40; i++) {
            resetDuelists(base, enemyId);
            base.characters[base.playerCharId]!.innerArts = A.inner;
            base.characters[base.playerCharId]!.martialCards = A.cards;
            base.characters[enemyId]!.innerArts = B.inner;
            base.characters[enemyId]!.martialCards = B.cards;
            const rng = new DeterministicRNG(120000 + a * 2000 + b * 200 + (swap ? 100 : 0) + i);
            const duel = startDuel(base, { mode: "duel", enemyCharIds: [enemyId] }, null, rng);
            const san9 = ensureSan9State(duel, base);
            while (duel.outcome === "ongoing" && san9.bout < san9.maxBouts) {
              const pol = pickWeighted(A.w, rng);
              const fin = rng.next() < 0.68 ? pickSituationalDuelFinisher(base, rng, pol) : null;
              resolveDuelBout(base, { policy: pol, finisherCardId: fin }, rng);
            }
            if (duel.outcome === "win") {
              if (swap) bWins += 1;
              else aWins += 1;
            } else if (duel.outcome === "lose") {
              if (swap) aWins += 1;
              else bWins += 1;
            }
          }
        }
        const tot = Math.max(1, aWins + bWins);
        expect(Math.max(aWins, bWins) / tot).toBeLessThanOrEqual(0.68);
        archW[archetypes[a]!.id]! += aWins;
        archN[archetypes[a]!.id]! += tot;
        archW[archetypes[b]!.id]! += bWins;
        archN[archetypes[b]!.id]! += tot;
      }
    }
    for (const arch of archetypes) {
      const wr = archW[arch.id]! / Math.max(1, archN[arch.id]!);
      expect(wr, `Archetype ${arch.id} wr=${(wr * 100).toFixed(1)}%`).toBeGreaterThanOrEqual(0.42);
      expect(wr, `Archetype ${arch.id} wr=${(wr * 100).toFixed(1)}%`).toBeLessThanOrEqual(0.58);
    }

    // 3. 9 Inner Arts swapped-sides round-robin: mean(T3) > mean(T2) > mean(T1), all T2/T3 in [43%, 58%]
    const iaList = Object.values(base.innerArts).sort(
      (a, b) => a.tier - b.tier || a.id.localeCompare(b.id)
    );
    expect(iaList.length).toBe(9);
    const iaW: Record<string, number> = Object.fromEntries(iaList.map((x) => [x.id, 0]));
    const iaN: Record<string, number> = Object.fromEntries(iaList.map((x) => [x.id, 0]));
    for (let a = 0; a < iaList.length; a++) {
      for (let b = a + 1; b < iaList.length; b++) {
        let aW = 0;
        let bW = 0;
        for (const swap of [false, true]) {
          const A = swap ? iaList[b]! : iaList[a]!;
          const B = swap ? iaList[a]! : iaList[b]!;
          for (let i = 0; i < 16; i++) {
            resetDuelists(base, enemyId);
            base.characters[base.playerCharId]!.martialCards = [
              "mc_zhentui_zhang",
              "mc_huima_qiang",
              "mc_jiehua_fanda",
            ];
            base.characters[enemyId]!.martialCards = [
              "mc_zhentui_zhang",
              "mc_huima_qiang",
              "mc_jiehua_fanda",
            ];
            base.characters[base.playerCharId]!.innerArts = [A.id];
            base.characters[enemyId]!.innerArts = [B.id];
            const rng = new DeterministicRNG(210000 + a * 1000 + b * 100 + (swap ? 50 : 0) + i);
            const duel = startDuel(base, { mode: "duel", enemyCharIds: [enemyId] }, null, rng);
            const san9 = ensureSan9State(duel, base);
            while (duel.outcome === "ongoing" && san9.bout < san9.maxBouts) {
              const pol = policies[Math.floor(rng.next() * 4)]!;
              const fin = rng.next() < 0.68 ? pickSituationalDuelFinisher(base, rng, pol) : null;
              resolveDuelBout(base, { policy: pol, finisherCardId: fin }, rng);
            }
            if (duel.outcome === "win") {
              if (swap) bW += 1;
              else aW += 1;
            } else if (duel.outcome === "lose") {
              if (swap) aW += 1;
              else bW += 1;
            }
          }
        }
        const tot = Math.max(1, aW + bW);
        iaW[iaList[a]!.id]! += aW;
        iaN[iaList[a]!.id]! += tot;
        iaW[iaList[b]!.id]! += bW;
        iaN[iaList[b]!.id]! += tot;
      }
    }
    const tierMeans: Record<number, number[]> = { 1: [], 2: [], 3: [] };
    for (const ia of iaList) {
      const wr = iaW[ia.id]! / Math.max(1, iaN[ia.id]!);
      tierMeans[ia.tier]!.push(wr);
      if (ia.tier >= 2) {
        expect(wr, `InnerArt ${ia.id} wr=${(wr * 100).toFixed(1)}%`).toBeGreaterThanOrEqual(0.43);
        expect(wr, `InnerArt ${ia.id} wr=${(wr * 100).toFixed(1)}%`).toBeLessThanOrEqual(0.58);
      }
    }
    const avg = (arr: number[]) => arr.reduce((s, v) => s + v, 0) / arr.length;
    expect(avg(tierMeans[3]!)).toBeGreaterThan(avg(tierMeans[2]!));
    expect(avg(tierMeans[2]!)).toBeGreaterThan(avg(tierMeans[1]!));

    // 4. 21 Martial Cards: >= 5.0% trigger share per card in same-stance full deck (0 dead cards)
    const allCards = Object.values(base.martialCards);
    expect(allCards.length).toBe(21);
    for (const stance of ["pojun", "lingshe", "xuanwu"] as const) {
      const stanceCards = allCards.filter((c) => c.stance === stance).map((c) => c.id);
      const counts: Record<string, number> = Object.fromEntries(stanceCards.map((id) => [id, 0]));
      let totalCasts = 0;
      for (let i = 0; i < 120; i++) {
        resetDuelists(base, enemyId);
        base.characters[base.playerCharId]!.innerArts = ["ia_taiji_tu"];
        base.characters[enemyId]!.innerArts = ["ia_taiji_tu"];
        base.characters[base.playerCharId]!.martialCards = stanceCards.slice();
        base.characters[enemyId]!.martialCards = stanceCards.slice();
        const rng = new DeterministicRNG(95000 + i * 17);
        const duel = startDuel(base, { mode: "duel", enemyCharIds: [enemyId] }, null, rng);
        const san9 = ensureSan9State(duel, base);
        while (duel.outcome === "ongoing" && san9.bout < san9.maxBouts) {
          const pol = policies[Math.floor(rng.next() * 4)]!;
          const fin = pickSituationalDuelFinisher(base, rng, pol);
          const r = resolveDuelBout(base, { policy: pol, finisherCardId: fin }, rng);
          if (r?.playerFinisherCardId && counts[r.playerFinisherCardId] !== undefined) {
            counts[r.playerFinisherCardId]! += 1;
            totalCasts += 1;
          }
          if (r?.enemyFinisherCardId && counts[r.enemyFinisherCardId] !== undefined) {
            counts[r.enemyFinisherCardId]! += 1;
            totalCasts += 1;
          }
        }
      }
      for (const cid of stanceCards) {
        const share = counts[cid]! / Math.max(1, totalCasts);
        expect(share, `Card ${cid} share=${(share * 100).toFixed(1)}%`).toBeGreaterThanOrEqual(0.05);
      }
    }
  }, 30_000);

  it("enforces 14x10 5-troop balance [35%, 65%], halberd anti-cavalry immunity, <=8% split-stack inflation, formation RPS [53%, 62%], and Lanchester auto-resolve", () => {
    const battleBase = makeWorld(41003);
    const prepareBattleState = (): WorldState => {
      const p = battleBase.characters[battleBase.playerCharId]!;
      const e = battleBase.characters["char_zhou_jin"]!;
      for (const c of [p, e]) {
        c.alive = true;
        c.health = 100;
        c.maxHealth = 100;
        c.stats = { martial: 75, command: 75, intellect: 70, politics: 65, charm: 65 };
        c.arts = { combat: 2, tactics: 3, rhetoric: 2, commerce: 2, governance: 2, stealth: 2 };
        c.artXp = undefined;
        c.traits = [];
        c.treasures = [];
        c.equippedWeaponId = undefined;
        c.equippedArmorId = undefined;
        c.equippedSteedId = undefined;
        c.equipmentMastery = undefined;
      }
      battleBase.playerCompanions = [];
      battleBase.pendingBattle = null;
      battleBase.autoPauseReason = null;
      battleBase.chronicleLog = [];
      return battleBase;
    };

    const runFieldBattle = (
      atkType: TroopType,
      defType: TroopType,
      seed: number,
      atkForm?: BattleFormationId,
      defForm?: BattleFormationId
    ) => {
      const st = prepareBattleState();
      const p = st.characters[st.playerCharId]!;
      const e = st.characters["char_zhou_jin"]!;
      const rng = new DeterministicRNG(seed * 7 + 13);
      const bat = startBattle(
        st,
        {
          attackerOrgId: "org_shuofang_zhen",
          defenderOrgId: "org_dayin_court",
          locationId: "loc_bianjing",
          isSiege: false,
          attackerCharId: p.id,
          defenderCharId: e.id,
        },
        null,
        rng,
        undefined,
        {
          playerTeam: "attacker",
          attackerStacks: [{ type: atkType, count: 800 }],
          defenderStacks: [{ type: defType, count: 800 }],
        }
      );
      for (let y = 0; y < 10; y++) {
        for (let x = 0; x < 14; x++) {
          bat.grid[y]![x]!.terrain = "plain";
          bat.grid[y]![x]!.elevation = 0;
        }
      }
      if (atkForm) bat.attackerFormation = atkForm;
      if (defForm) bat.defenderFormation = defForm;
      if (atkForm && defForm) bat.stratagemPoints = { attacker: 0, defender: 0 };

      const uA = bat.units.find((u) => u.team === "attacker")!;
      const uD = bat.units.find((u) => u.team === "defender")!;
      uA.x = 4;
      uA.y = 4;
      uD.x = 9;
      uD.y = 4;
      let guard = 0;
      while (bat.outcome === "ongoing" && guard < 25) {
        guard += 1;
        if (uA.alive && !uA.acted) {
          const range = st.troopTypes[uA.troopType]?.range ?? 1;
          let dist = Math.abs(uA.x - uD.x) + Math.abs(uA.y - uD.y);
          if (dist > range) {
            const stepX = Math.min(uA.x + uA.moveBudget, uD.x - (range === 1 ? 1 : range));
            if (stepX > uA.x) moveBattleUnit(st, uA.id, stepX, uA.y, rng);
            dist = Math.abs(uA.x - uD.x) + Math.abs(uA.y - uD.y);
          }
          if (dist <= range) attackBattleUnit(st, uA.id, uD.x, uD.y, rng);
        }
        if (bat.outcome !== "ongoing") break;
        endBattlePlayerTurn(st, rng);
        stepBattleAiTurn(st, rng);
      }
      return bat.outcome;
    };

    // 1. 5-troop swapped-sides field round-robin
    const troops: TroopType[] = [
      "sword_shield",
      "halberd",
      "crossbow",
      "heavy_cavalry",
      "dead_squad",
    ];
    const wins: Record<string, number> = Object.fromEntries(troops.map((t) => [t, 0]));
    const games: Record<string, number> = Object.fromEntries(troops.map((t) => [t, 0]));
    let halberdVsCavW = 0;
    let halberdVsCavN = 0;
    for (let i = 0; i < troops.length; i++) {
      for (let j = i + 1; j < troops.length; j++) {
        let iW = 0;
        let jW = 0;
        for (const swap of [false, true]) {
          const A = swap ? troops[j]! : troops[i]!;
          const B = swap ? troops[i]! : troops[j]!;
          for (let s = 0; s < 10; s++) {
            const out = runFieldBattle(A, B, 300000 + i * 500 + j * 50 + (swap ? 20 : 0) + s);
            if (out === "attacker_win") {
              if (swap) jW += 1;
              else iW += 1;
            } else {
              if (swap) iW += 1;
              else jW += 1;
            }
          }
        }
        const tot = iW + jW;
        wins[troops[i]!]! += iW;
        games[troops[i]!]! += tot;
        wins[troops[j]!]! += jW;
        games[troops[j]!]! += tot;
        if (troops[i] === "halberd" && troops[j] === "heavy_cavalry") {
          halberdVsCavW = iW;
          halberdVsCavN = tot;
        }
      }
    }
    for (const t of troops) {
      const wr = wins[t]! / Math.max(1, games[t]!);
      expect(wr, `Troop ${t} wr=${(wr * 100).toFixed(1)}%`).toBeGreaterThanOrEqual(0.35);
      expect(wr, `Troop ${t} wr=${(wr * 100).toFixed(1)}%`).toBeLessThanOrEqual(0.65);
    }
    expect(halberdVsCavW / Math.max(1, halberdVsCavN)).toBeGreaterThanOrEqual(0.58);

    // 2. Halberd neutralizes heavy_cavalry plain charge bonus in preview & execution
    const stCharge = prepareBattleState();
    const batCharge = startBattle(
      stCharge,
      {
        attackerOrgId: "org_shuofang_zhen",
        defenderOrgId: "org_dayin_court",
        locationId: "loc_bianjing",
        isSiege: false,
      },
      null,
      new DeterministicRNG(9),
      undefined,
      {
        playerTeam: "attacker",
        attackerStacks: [{ type: "heavy_cavalry", count: 800 }],
        defenderStacks: [{ type: "halberd", count: 800 }],
      }
    );
    for (let y = 0; y < 10; y++) {
      for (let x = 0; x < 14; x++) {
        batCharge.grid[y]![x]!.terrain = "plain";
        batCharge.grid[y]![x]!.elevation = 0;
      }
    }
    const cav = batCharge.units.find((u) => u.team === "attacker")!;
    const halb = batCharge.units.find((u) => u.team === "defender")!;
    cav.x = 4;
    cav.y = 4;
    halb.x = 7;
    halb.y = 4;
    moveBattleUnit(stCharge, cav.id, 6, 4, new DeterministicRNG(10));
    const chargePrev = previewBattleAttack(stCharge, cav.id, halb.x, halb.y)!;
    expect(chargePrev.hasChargeBonus).toBe(false);

    // 3. Split-stack inflation <= 8% for 3x400 and 6x200 vs 1x1200
    const measurePureDamage = (stacks: Array<{ type: TroopType; count: number }>) => {
      const st = prepareBattleState();
      const bat = startBattle(
        st,
        {
          attackerOrgId: "org_shuofang_zhen",
          defenderOrgId: "org_dayin_court",
          locationId: "loc_bianjing",
          isSiege: false,
        },
        null,
        new DeterministicRNG(1),
        undefined,
        {
          playerTeam: "attacker",
          attackerStacks: stacks,
          defenderStacks: [{ type: "sword_shield", count: 3000 }],
        }
      );
      for (let y = 0; y < 10; y++) {
        for (let x = 0; x < 14; x++) {
          bat.grid[y]![x]!.terrain = "plain";
          bat.grid[y]![x]!.elevation = 0;
        }
      }
      bat.attackerFormation = "square";
      bat.defenderFormation = "square";
      const def = bat.units.find((u) => u.team === "defender")!;
      def.charId = null;
      def.x = 6;
      def.y = 4;
      let sum = 0;
      for (const u of bat.units.filter((x) => x.team === "attacker")) {
        u.charId = null;
        u.x = 5;
        u.y = 4;
        sum += previewBattleAttack(st, u.id, def.x, def.y)?.expectedLoss ?? 0;
      }
      return sum;
    };
    const d1 = measurePureDamage([{ type: "sword_shield", count: 1200 }]);
    const d3 = measurePureDamage([
      { type: "sword_shield", count: 400 },
      { type: "sword_shield", count: 400 },
      { type: "sword_shield", count: 400 },
    ]);
    const d6 = measurePureDamage(
      Array.from({ length: 6 }, () => ({ type: "sword_shield" as TroopType, count: 200 }))
    );
    expect((d3 - d1) / d1).toBeLessThanOrEqual(0.08);
    expect((d6 - d1) / d1).toBeLessThanOrEqual(0.08);

    // 4. 4-Formation RPS win-rate gain in [53%, 62%]
    const formPairs: Array<[BattleFormationId, BattleFormationId]> = [
      ["spearhead", "crane_wing"],
      ["crane_wing", "square"],
      ["square", "goose_flight"],
      ["goose_flight", "spearhead"],
    ];
    let formAdvW = 0;
    let formAdvN = 0;
    for (const [winF, loseF] of formPairs) {
      for (const swap of [false, true]) {
        for (let s = 0; s < 16; s++) {
          const out = runFieldBattle(
            "sword_shield",
            "sword_shield",
            400000 + formAdvN * 7,
            swap ? loseF : winF,
            swap ? winF : loseF
          );
          if (swap ? out === "defender_win" : out === "attacker_win") formAdvW += 1;
          formAdvN += 1;
        }
      }
    }
    const formAdvWr = formAdvW / Math.max(1, formAdvN);
    expect(formAdvWr).toBeGreaterThanOrEqual(0.53);
    expect(formAdvWr).toBeLessThanOrEqual(0.62);

    // 5. Lanchester auto-resolve accurately predicts troop counters
    const stAr = prepareBattleState();
    const b1 = startBattle(
      stAr,
      {
        attackerOrgId: "org_shuofang_zhen",
        defenderOrgId: "org_dayin_court",
        locationId: "loc_bianjing",
        isSiege: false,
      },
      null,
      new DeterministicRNG(1),
      undefined,
      {
        playerTeam: "attacker",
        attackerStacks: [{ type: "halberd", count: 800 }],
        defenderStacks: [{ type: "crossbow", count: 800 }],
      }
    );
    for (const u of b1.units) u.charId = null;
    b1.attackerFormation = "square";
    b1.defenderFormation = "square";
    expect(predictBattleOutcome(stAr, b1).winProbability).toBeLessThan(0.4);

    const b2 = startBattle(
      stAr,
      {
        attackerOrgId: "org_shuofang_zhen",
        defenderOrgId: "org_dayin_court",
        locationId: "loc_bianjing",
        isSiege: false,
      },
      null,
      new DeterministicRNG(2),
      undefined,
      {
        playerTeam: "attacker",
        attackerStacks: [{ type: "halberd", count: 800 }],
        defenderStacks: [{ type: "heavy_cavalry", count: 800 }],
      }
    );
    for (const u of b2.units) u.charId = null;
    b2.attackerFormation = "square";
    b2.defenderFormation = "square";
    expect(predictBattleOutcome(stAr, b2).winProbability).toBeGreaterThan(0.65);
  }, 30_000);

  it("enforces symmetric rhetoric composure [95..155], blind win rate [42%, 60%], scouted win rate >= 74%, and #89 Item 3 guards", () => {
    const debateBase = makeWorld(41004);
    const cards: DebateCardType[] = ["favor", "bribe", "intimidate", "righteous"];
    let blindWins = 0;
    let scoutWins = 0;
    const trials = 240;

    for (let i = 0; i < trials; i++) {
      for (const scout of [false, true]) {
        const p = debateBase.characters[debateBase.playerCharId]!;
        const t = debateBase.characters["char_zhou_jin"]!;
        for (const c of [p, t]) {
          c.alive = true;
          c.health = 100;
          c.maxHealth = 100;
          c.stats = { martial: 70, command: 70, intellect: 75, politics: 75, charm: 75 };
          c.arts = { combat: 2, tactics: 2, rhetoric: 3, commerce: 2, governance: 2, stealth: 2 };
          c.artXp = undefined;
          c.wealth = 5000;
          c.fame = 200;
          c.infamy = 0;
          c.traits = [];
          c.treasures = [];
          c.equippedWeaponId = undefined;
          c.equippedArmorId = undefined;
          c.equippedSteedId = undefined;
          c.equipmentMastery = undefined;
        }
        t.affinityToPlayer = 0;
        t.personality = {
          kingly: 40,
          hegemon: 40,
          righteous: 40,
          greedy: 85,
          martial: 40,
          cautious: 50,
          vengeful: 40,
        };
        debateBase.pendingDebate = null;
        debateBase.autoPauseReason = null;
        debateBase.debateScoutCache = {};
        debateBase.memoryGraph = [];
        debateBase.vars = {};
        debateBase.chronicleLog = [];
        const rng = new DeterministicRNG(60000 + i * 13);
        if (scout) scoutDebateTarget(debateBase, t.id, rng);
        const deb = startDebate(
          debateBase,
          { targetCharId: t.id, topicKey: "test", stakes: "discourse" },
          null,
          rng
        );
        if (i === 0 && !scout) {
          expect(deb.maxComposure).toBe(deb.maxPlayerComposure);
          expect(deb.maxComposure).toBeGreaterThanOrEqual(95);
          expect(deb.maxComposure).toBeLessThanOrEqual(155);
          const prevUnmatched = previewDebateCard(debateBase, "bribe")!;
          expect(prevUnmatched.multiplier).toBe(0.85);
        }
        if (i === 0 && scout) {
          const prevMatched = previewDebateCard(debateBase, "bribe")!;
          expect(prevMatched.multiplier).toBe(1.45);
        }
        let res;
        while (debateBase.pendingDebate) {
          let card: DebateCardType;
          if (!scout) {
            card = cards[Math.floor(rng.next() * cards.length)]!;
          } else {
            const handCards = deb.hand as DebateCardType[];
            const matched = handCards.find((c) => doesCardMatchTarget(c, deb.discoveredLeverage, t));
            card = matched ?? handCards[0] ?? "bribe";
          }
          res = playDebateCard(debateBase, card, undefined, undefined, rng);
        }
        if (res?.won) {
          if (scout) scoutWins += 1;
          else blindWins += 1;
        }
      }
    }

    const blindWr = blindWins / trials;
    const scoutWr = scoutWins / trials;
    expect(blindWr).toBeGreaterThanOrEqual(0.42);
    expect(blindWr).toBeLessThanOrEqual(0.6);
    expect(scoutWr).toBeGreaterThanOrEqual(0.74);
  }, 30_000);
});
