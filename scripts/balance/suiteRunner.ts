import fs from "node:fs";
import path from "node:path";
import { runDailyAiTick, runMonthlyAiTick } from "../../src/sim/agentAi";
import {
  evaluateItemEffectiveBudget,
  getBalanceConfig,
} from "../../src/sim/balanceConfig";
import {
  attackBattleUnit,
  endBattlePlayerTurn,
  moveBattleUnit,
  previewBattleAttack,
  startBattle,
  stepBattleAiTurn,
} from "../../src/sim/battle";
import {
  acceptBountyContract,
  acceptCouncilMission,
  canPromote,
  checkCouncilMissionStatus,
  closeCouncil,
  completeCouncilMission,
  executeRankZeroDuty,
  getActiveCouncilMission,
  infiltrateCityUnrest,
  openCouncil,
  promoteCharacter,
  refreshMonthlyBountyContracts,
  settleBountyContractsForDefeatedTarget,
} from "../../src/sim/career";
import {
  pickSituationalDuelFinisher,
  resolveDuelBout,
  startDuel,
  ensureSan9State,
} from "../../src/sim/duel";
import {
  calculateTradeProfit,
  dispatchCaravanSquad,
  establishRegionalIntelNetwork,
  executeDomesticAction,
  getMaxActiveCaravans,
  getMonthlyRareCatalog,
  getRareCatalogItemPrice,
  purchaseRareCatalogItem,
  recalculateMarketPrices,
  sponsorPublicReliefOrFeast,
  temperEquipmentSlot,
} from "../../src/sim/economy";
import { evaluateItemFormulaEquivalent } from "../../src/sim/economyLedger";
import {
  clamp,
  diminishingReturns,
  mitigationFactor,
  piecewiseLinear,
  softCap,
} from "../../src/sim/formulas";
import {
  buildPackBundleFromRawFiles,
  createWorldFromPack,
} from "../../src/sim/packLoader";
import {
  doesCardMatchTarget,
  playDebateCard,
  scoutDebateTarget,
  startDebate,
} from "../../src/sim/rhetoric";
import { DeterministicRNG } from "../../src/sim/rng";
import {
  buyMarketItem,
  giftResident,
  isSquadActivelyTraveling,
  restAtHome,
  startPlayerTravel,
  tickDay,
  trainCharacterArt,
  visitBlacksmith,
} from "../../src/sim/timeEngine";
import type {
  BattleFormationId,
  DebateCardType,
  DuelPolicy,
  ItemDef,
  PackBundle,
  SimHooks,
  TrackId,
  TroopType,
  WorldState,
} from "../../src/sim/types";

export interface BalanceGateCheck {
  readonly id: string;
  readonly gate: "G1" | "G2" | "G3";
  readonly label: string;
  readonly value: string;
  readonly threshold: string;
  readonly passed: boolean;
  readonly details?: string;
}

export interface ItemAuditRow {
  readonly id: string;
  readonly name: string;
  readonly kind: ItemDef["kind"];
  readonly tier: number;
  readonly basePrice: number;
  readonly ep10: number;
  readonly fep: number;
  readonly costPerFep: number;
  readonly tierMeanCostPerFep: number;
  readonly deviationPct: number;
}

export interface ItemParetoMetrics {
  readonly totalItems: number;
  readonly dominatedItems: Array<{
    readonly itemId: string;
    readonly dominatedBy: string;
    readonly category: string;
  }>;
  readonly maxSameTierCostPerFepDeviation: number;
  readonly tierMonotonicityPassed: boolean;
  readonly tierMonotonicityViolations: string[];
  readonly rows: ItemAuditRow[];
}

export interface CombatMonteCarloMetrics {
  readonly mirrorPlayerWinRate: number;
  readonly avgEqualTierDuelTtk: number;
  readonly archetypeIds: string[];
  readonly archetypeWinRates: Record<string, number>;
  readonly archetypePairMatrix: Record<string, Record<string, number>>;
  readonly maxArchetypePairWinRate: number;
  readonly innerArtWinRates: Array<{
    readonly id: string;
    readonly name: string;
    readonly tier: number;
    readonly winRate: number;
  }>;
  readonly innerArtTierMeans: { readonly t1: number; readonly t2: number; readonly t3: number };
  readonly innerArtTierOrdered: boolean;
  readonly martialCardShares: Array<{
    readonly id: string;
    readonly name: string;
    readonly stance: string;
    readonly tier: number;
    readonly share: number;
  }>;
  readonly minMartialCardTriggerShare: number;
  readonly troopIds: TroopType[];
  readonly troopFieldWinRates: Record<string, number>;
  readonly troopPairMatrix: Record<string, Record<string, number>>;
  readonly halberdVsCavalryWinRate: number;
  readonly splitStackDamageInflation3x: number;
  readonly splitStackDamageInflation6x: number;
  readonly formationCounterWinRate: number;
  readonly rhetoricBlindWinRate: number;
  readonly rhetoricScoutedWinRate: number;
}

export interface TrackTimelinePoint {
  readonly month: number;
  readonly wealth: number;
  readonly cumInflow: number;
  readonly cumSink: number;
  readonly rank: number;
  readonly orgTreasury: number;
}

export interface TrackBotMetrics {
  readonly charId: string;
  readonly rank4Month: number | null;
  readonly promotionMonths: Record<number, number>;
  readonly inflowToRealSinkRatio: number;
  readonly totalInflow: number;
  readonly totalRealSink: number;
  readonly endingWealth: number;
  readonly capDecayShare: number;
  readonly lostCaravans: number;
  readonly caravansDispatched: number;
  readonly caravansSettled: number;
  readonly timeline: TrackTimelinePoint[];
}

export interface MacroTimelinePoint {
  readonly month: number;
  readonly totalSilver: number;
  readonly inflationMult: number;
  readonly orgGini: number;
  readonly charGini: number;
  readonly minOrgTreasury: number;
}

export interface Economy60MMetrics {
  readonly tracks: Record<TrackId, TrackBotMetrics>;
  readonly greedyArbitrageBot: {
    readonly m12Wealth: number;
    readonly endingWealth: number;
    readonly dispatched: number;
    readonly settled: number;
    readonly lostCaravans: number;
    readonly timeline: Array<{ readonly month: number; readonly wealth: number }>;
  };
  readonly fourTrackWealthMaxMinRatio: number;
  readonly macroMoneySupplyMultiplier: number;
  readonly orgTreasuryGini: number;
  readonly minOrgTreasury: number;
  readonly bankruptOrgCount: number;
  readonly charWealthGini: number;
  readonly orgFinalTreasuries: Array<{
    readonly id: string;
    readonly name: string;
    readonly track: TrackId;
    readonly treasury: number;
  }>;
  readonly macroTimeline: MacroTimelinePoint[];
}

export interface FormulaCurveSamples {
  readonly trainingSuccessCurve: Array<{ readonly stat: number; readonly chance: number }>;
  readonly strikeSoftCapCurve: Array<{ readonly raw: number; readonly effective: number }>;
  readonly defenseMitigationCurve: Array<{ readonly defense: number; readonly mult: number }>;
  readonly caravanSlippageCurve: Array<{ readonly qty: number; readonly multiplier: number }>;
}

export interface BalanceSuiteResult {
  readonly passed: boolean;
  readonly durationMs: number;
  readonly generatedAt: string;
  readonly seed: number;
  readonly checks: BalanceGateCheck[];
  readonly failures: BalanceGateCheck[];
  readonly itemPareto: ItemParetoMetrics;
  readonly combatMonteCarlo: CombatMonteCarloMetrics;
  readonly economy60M: Economy60MMetrics;
  readonly curves: FormulaCurveSamples;
}

export interface RunBalanceSuiteOptions {
  readonly rootDir?: string;
  readonly combatScale?: number;
  readonly economyMonths?: number;
}

const POLICIES: readonly DuelPolicy[] = ["aggressive", "defensive", "focus", "feint"];
const DEBATE_CARDS: readonly DebateCardType[] = ["favor", "bribe", "intimidate", "righteous"];
const TROOPS: readonly TroopType[] = [
  "sword_shield",
  "halberd",
  "crossbow",
  "heavy_cavalry",
  "dead_squad",
];

let cachedPackDir = "";
let cachedBundle: PackBundle | null = null;

export function loadCorePackBundle(rootDir: string = process.cwd()): PackBundle {
  const packDir = path.resolve(rootDir, "packs/dayin-core");
  if (cachedBundle && cachedPackDir === packDir) {
    return cachedBundle;
  }
  const files: Record<string, string> = {};
  const walk = (dir: string, relBase: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile() && entry.name.endsWith(".json") && !entry.name.startsWith("__")) {
        files[rel] = fs.readFileSync(full, "utf8");
      }
    }
  };
  walk(packDir, "");
  cachedBundle = buildPackBundleFromRawFiles(files);
  cachedPackDir = packDir;
  return cachedBundle;
}

function makeWorld(
  bundle: PackBundle,
  seed: number,
  playerCharId?: string
): WorldState {
  const state = createWorldFromPack(bundle, {
    scenarioId: "epic_crack",
    seed,
    ...(playerCharId ? { playerCharId } : {}),
  });
  state.events = [];
  state.autoPauseOnCouncil = false;
  return state;
}

export function computeGini(values: readonly number[]): number {
  const sorted = values.map((v) => Math.max(0, v)).sort((a, b) => a - b);
  const n = sorted.length;
  if (n === 0) return 0;
  const total = sorted.reduce((acc, v) => acc + v, 0);
  if (total <= 0) return 0;
  let weighted = 0;
  for (let i = 0; i < n; i += 1) {
    weighted += (2 * (i + 1) - n - 1) * sorted[i]!;
  }
  return weighted / (n * total);
}

// =============================================================================
// Gate 1: Equipment / Manual / Gift+Specialty Pareto & Tier Budget Audit
// =============================================================================

export function runGate1ItemPareto(bundle: PackBundle): ItemParetoMetrics {
  const state = makeWorld(bundle, 41001);
  const allItems = Object.values(state.items).sort(
    (a, b) => a.kind.localeCompare(b.kind) || a.tier - b.tier || a.id.localeCompare(b.id)
  );

  const byKind = new Map<ItemDef["kind"], ItemDef[]>();
  for (const item of allItems) {
    const arr = byKind.get(item.kind) ?? [];
    arr.push(item);
    byKind.set(item.kind, arr);
  }

  const dominatedItems: Array<{ itemId: string; dominatedBy: string; category: string }> = [];
  const scanPareto = (
    items: readonly ItemDef[],
    scoreFn: (item: ItemDef) => number,
    category: string
  ): void => {
    for (let i = 0; i < items.length; i += 1) {
      const b = items[i]!;
      const sB = scoreFn(b);
      for (let j = 0; j < items.length; j += 1) {
        if (i === j) continue;
        const a = items[j]!;
        const sA = scoreFn(a);
        if (
          a.basePrice <= b.basePrice &&
          sA >= sB &&
          (a.basePrice < b.basePrice || sA > sB)
        ) {
          dominatedItems.push({ itemId: b.id, dominatedBy: a.id, category });
          break;
        }
      }
    }
  };

  for (const [kind, list] of byKind.entries()) {
    scanPareto(list, (it) => evaluateItemEffectiveBudget(it), `${kind}:EP10`);
    scanPareto(list, (it) => evaluateItemFormulaEquivalent(it), `${kind}:FEP`);
  }

  const giftPool = [...(byKind.get("gift") ?? []), ...(byKind.get("specialty") ?? [])];
  scanPareto(giftPool, (it) => it.affinityValue ?? 0, "gift+specialty:affinity");

  let maxSameTierCostPerFepDeviation = 0;
  const tierMonotonicityViolations: string[] = [];
  const rows: ItemAuditRow[] = [];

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
      const ratios = group.map(
        (it) => it.basePrice / Math.max(1, evaluateItemFormulaEquivalent(it))
      );
      const mean = ratios.reduce((s, r) => s + r, 0) / Math.max(1, ratios.length);
      for (let idx = 0; idx < group.length; idx += 1) {
        const it = group[idx]!;
        const ep10 = evaluateItemEffectiveBudget(it);
        const fep = evaluateItemFormulaEquivalent(it);
        const ratio = ratios[idx]!;
        const dev = mean > 0 ? Math.abs(ratio - mean) / mean : 0;
        if (dev > maxSameTierCostPerFepDeviation) {
          maxSameTierCostPerFepDeviation = dev;
        }
        rows.push({
          id: it.id,
          name: it.name,
          kind: it.kind,
          tier: it.tier,
          basePrice: it.basePrice,
          ep10,
          fep,
          costPerFep: Number(ratio.toFixed(2)),
          tierMeanCostPerFep: Number(mean.toFixed(2)),
          deviationPct: Number((dev * 100).toFixed(2)),
        });
      }
    }

    for (let tIdx = 1; tIdx < tiers.length; tIdx += 1) {
      const loTier = byTier.get(tiers[tIdx - 1]!)!;
      const hiTier = byTier.get(tiers[tIdx]!)!;
      const maxLoEp = Math.max(...loTier.map((it) => evaluateItemEffectiveBudget(it)));
      const minHiEp = Math.min(...hiTier.map((it) => evaluateItemEffectiveBudget(it)));
      if (!(minHiEp > maxLoEp)) {
        tierMonotonicityViolations.push(
          `${kind}: T${tiers[tIdx]} min EP10 (${minHiEp}) <= T${tiers[tIdx - 1]} max EP10 (${maxLoEp})`
        );
      }
    }
  }

  return {
    totalItems: allItems.length,
    dominatedItems,
    maxSameTierCostPerFepDeviation: Number(maxSameTierCostPerFepDeviation.toFixed(4)),
    tierMonotonicityPassed: tierMonotonicityViolations.length === 0,
    tierMonotonicityViolations,
    rows,
  };
}

// =============================================================================
// Gate 2: Combat / Duel / Inner Art / Martial Card / Battle / Rhetoric Matrix
// =============================================================================

function resetDuelArena(state: WorldState, enemyId: string): void {
  const p = state.characters[state.playerCharId]!;
  const e = state.characters[enemyId]!;
  for (const ch of [p, e]) {
    ch.alive = true;
    ch.health = 100;
    ch.maxHealth = 100;
    ch.stats = { martial: 78, command: 70, intellect: 72, politics: 60, charm: 65 };
    ch.arts = { combat: 3, tactics: 2, rhetoric: 2, commerce: 2, governance: 2, stealth: 2 };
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
  state.vars = {};
  state.memoryGraph = [];
  state.chronicleLog = [];
}

function pickWeightedPolicy(
  w: Record<DuelPolicy, number>,
  rng: DeterministicRNG
): DuelPolicy {
  let r = rng.next() * (w.aggressive + w.defensive + w.focus + w.feint);
  for (const k of POLICIES) {
    r -= w[k];
    if (r <= 0) return k;
  }
  return "aggressive";
}

export function runGate2CombatMonteCarlo(
  bundle: PackBundle,
  options?: { readonly scale?: number }
): CombatMonteCarloMetrics {
  const scale = clamp(options?.scale ?? 1.0, 0.2, 2.0);
  const duelState = makeWorld(bundle, 41002, "char_shen_qingqiu");
  const enemyId = "char_zhou_jin";

  // 1. Pure mirror duel: win rate [0.47, 0.53] & TTK [4.5, 7.5]
  const mirrorTrials = Math.max(80, Math.round(600 * scale));
  let mirrorPWins = 0;
  let mirrorEWins = 0;
  let boutsSum = 0;
  for (let i = 0; i < mirrorTrials; i += 1) {
    resetDuelArena(duelState, enemyId);
    const p = duelState.characters[duelState.playerCharId]!;
    const e = duelState.characters[enemyId]!;
    p.innerArts = ["ia_zixia"];
    e.innerArts = ["ia_zixia"];
    p.martialCards = ["mc_kuangdao_liuduan", "mc_zhentui_zhang", "mc_tujin_ci"];
    e.martialCards = ["mc_kuangdao_liuduan", "mc_zhentui_zhang", "mc_tujin_ci"];
    const rng = new DeterministicRNG(80000 + i * 31);
    const duel = startDuel(duelState, { mode: "duel", enemyCharIds: [enemyId] }, null, rng);
    const san9 = ensureSan9State(duel, duelState);
    while (duel.outcome === "ongoing" && san9.bout < san9.maxBouts) {
      const pol = POLICIES[Math.floor(rng.next() * POLICIES.length)]!;
      const fin = rng.next() < 0.68 ? pickSituationalDuelFinisher(duelState, rng, pol) : null;
      resolveDuelBout(duelState, { policy: pol, finisherCardId: fin }, rng);
    }
    boutsSum += san9.bout;
    if (duel.outcome === "win") mirrorPWins += 1;
    else if (duel.outcome === "lose") mirrorEWins += 1;
  }
  const mirrorPlayerWinRate = mirrorPWins / Math.max(1, mirrorPWins + mirrorEWins);
  const avgEqualTierDuelTtk = boutsSum / Math.max(1, mirrorTrials);

  // 2. 4-Archetype swapped-sides round-robin
  const archetypes: Array<{
    readonly id: string;
    readonly inner: string[];
    readonly cards: string[];
    readonly w: Record<DuelPolicy, number>;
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

  const archPerSide = Math.max(12, Math.round(32 * scale));
  const archW: Record<string, number> = Object.fromEntries(archetypes.map((a) => [a.id, 0]));
  const archN: Record<string, number> = Object.fromEntries(archetypes.map((a) => [a.id, 0]));
  const archetypePairMatrix: Record<string, Record<string, number>> = {};
  for (const a of archetypes) {
    archetypePairMatrix[a.id] = { [a.id]: 0.5 };
  }
  let maxArchetypePairWinRate = 0.5;

  for (let a = 0; a < archetypes.length; a += 1) {
    for (let b = a + 1; b < archetypes.length; b += 1) {
      let aWins = 0;
      let bWins = 0;
      for (const swap of [false, true]) {
        const A = swap ? archetypes[b]! : archetypes[a]!;
        const B = swap ? archetypes[a]! : archetypes[b]!;
        for (let i = 0; i < archPerSide; i += 1) {
          resetDuelArena(duelState, enemyId);
          duelState.characters[duelState.playerCharId]!.innerArts = A.inner;
          duelState.characters[duelState.playerCharId]!.martialCards = A.cards;
          duelState.characters[enemyId]!.innerArts = B.inner;
          duelState.characters[enemyId]!.martialCards = B.cards;
          const rng = new DeterministicRNG(120000 + a * 2000 + b * 200 + (swap ? 100 : 0) + i);
          const duel = startDuel(duelState, { mode: "duel", enemyCharIds: [enemyId] }, null, rng);
          const san9 = ensureSan9State(duel, duelState);
          while (duel.outcome === "ongoing" && san9.bout < san9.maxBouts) {
            const pol = pickWeightedPolicy(A.w, rng);
            const fin =
              rng.next() < 0.68 ? pickSituationalDuelFinisher(duelState, rng, pol) : null;
            resolveDuelBout(duelState, { policy: pol, finisherCardId: fin }, rng);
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
      const aRate = aWins / tot;
      const bRate = bWins / tot;
      const idA = archetypes[a]!.id;
      const idB = archetypes[b]!.id;
      archetypePairMatrix[idA]![idB] = Number(aRate.toFixed(4));
      archetypePairMatrix[idB]![idA] = Number(bRate.toFixed(4));
      maxArchetypePairWinRate = Math.max(maxArchetypePairWinRate, aRate, bRate);
      archW[idA]! += aWins;
      archN[idA]! += tot;
      archW[idB]! += bWins;
      archN[idB]! += tot;
    }
  }
  const archetypeWinRates: Record<string, number> = {};
  for (const arch of archetypes) {
    archetypeWinRates[arch.id] = Number(
      (archW[arch.id]! / Math.max(1, archN[arch.id]!)).toFixed(4)
    );
  }

  // 3. 9 Inner Arts swapped-sides round-robin
  const iaList = Object.values(duelState.innerArts).sort(
    (a, b) => a.tier - b.tier || a.id.localeCompare(b.id)
  );
  const iaPerSide = Math.max(6, Math.round(14 * scale));
  const iaW: Record<string, number> = Object.fromEntries(iaList.map((x) => [x.id, 0]));
  const iaN: Record<string, number> = Object.fromEntries(iaList.map((x) => [x.id, 0]));
  for (let a = 0; a < iaList.length; a += 1) {
    for (let b = a + 1; b < iaList.length; b += 1) {
      let aW = 0;
      let bW = 0;
      for (const swap of [false, true]) {
        const A = swap ? iaList[b]! : iaList[a]!;
        const B = swap ? iaList[a]! : iaList[b]!;
        for (let i = 0; i < iaPerSide; i += 1) {
          resetDuelArena(duelState, enemyId);
          duelState.characters[duelState.playerCharId]!.martialCards = [
            "mc_zhentui_zhang",
            "mc_huima_qiang",
            "mc_jiehua_fanda",
          ];
          duelState.characters[enemyId]!.martialCards = [
            "mc_zhentui_zhang",
            "mc_huima_qiang",
            "mc_jiehua_fanda",
          ];
          duelState.characters[duelState.playerCharId]!.innerArts = [A.id];
          duelState.characters[enemyId]!.innerArts = [B.id];
          const rng = new DeterministicRNG(210000 + a * 1000 + b * 100 + (swap ? 50 : 0) + i);
          const duel = startDuel(duelState, { mode: "duel", enemyCharIds: [enemyId] }, null, rng);
          const san9 = ensureSan9State(duel, duelState);
          while (duel.outcome === "ongoing" && san9.bout < san9.maxBouts) {
            const pol = POLICIES[Math.floor(rng.next() * POLICIES.length)]!;
            const fin =
              rng.next() < 0.68 ? pickSituationalDuelFinisher(duelState, rng, pol) : null;
            resolveDuelBout(duelState, { policy: pol, finisherCardId: fin }, rng);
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
  const tierBuckets: Record<number, number[]> = { 1: [], 2: [], 3: [] };
  const innerArtWinRates = iaList.map((ia) => {
    const wr = iaW[ia.id]! / Math.max(1, iaN[ia.id]!);
    tierBuckets[ia.tier]?.push(wr);
    return {
      id: ia.id,
      name: ia.name,
      tier: ia.tier,
      winRate: Number(wr.toFixed(4)),
    };
  });
  const meanOf = (arr: number[]) =>
    arr.length > 0 ? arr.reduce((s, v) => s + v, 0) / arr.length : 0;
  const innerArtTierMeans = {
    t1: Number(meanOf(tierBuckets[1]!).toFixed(4)),
    t2: Number(meanOf(tierBuckets[2]!).toFixed(4)),
    t3: Number(meanOf(tierBuckets[3]!).toFixed(4)),
  };
  const innerArtTierOrdered =
    innerArtTierMeans.t3 > innerArtTierMeans.t2 &&
    innerArtTierMeans.t2 > innerArtTierMeans.t1;

  // 4. 21 Martial Cards: trigger share >= 5% in same-stance full deck
  const allCards = Object.values(duelState.martialCards).sort(
    (a, b) =>
      (a.stance ?? "").localeCompare(b.stance ?? "") ||
      a.tier - b.tier ||
      a.id.localeCompare(b.id)
  );
  const stanceTrials = Math.max(40, Math.round(100 * scale));
  const martialCardShares: Array<{
    id: string;
    name: string;
    stance: string;
    tier: number;
    share: number;
  }> = [];
  let minMartialCardTriggerShare = 1;

  for (const stance of ["pojun", "lingshe", "xuanwu"] as const) {
    const stanceDefs = allCards.filter((c) => c.stance === stance);
    const stanceCardIds = stanceDefs.map((c) => c.id);
    const counts: Record<string, number> = Object.fromEntries(stanceCardIds.map((id) => [id, 0]));
    let totalCasts = 0;
    for (let i = 0; i < stanceTrials; i += 1) {
      resetDuelArena(duelState, enemyId);
      duelState.characters[duelState.playerCharId]!.innerArts = ["ia_taiji_tu"];
      duelState.characters[enemyId]!.innerArts = ["ia_taiji_tu"];
      duelState.characters[duelState.playerCharId]!.martialCards = stanceCardIds.slice();
      duelState.characters[enemyId]!.martialCards = stanceCardIds.slice();
      const rng = new DeterministicRNG(95000 + i * 17);
      const duel = startDuel(duelState, { mode: "duel", enemyCharIds: [enemyId] }, null, rng);
      const san9 = ensureSan9State(duel, duelState);
      while (duel.outcome === "ongoing" && san9.bout < san9.maxBouts) {
        const pol = POLICIES[Math.floor(rng.next() * POLICIES.length)]!;
        const fin = pickSituationalDuelFinisher(duelState, rng, pol);
        const r = resolveDuelBout(duelState, { policy: pol, finisherCardId: fin }, rng);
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
    for (const def of stanceDefs) {
      const share = counts[def.id]! / Math.max(1, totalCasts);
      minMartialCardTriggerShare = Math.min(minMartialCardTriggerShare, share);
      martialCardShares.push({
        id: def.id,
        name: def.name,
        stance: def.stance ?? stance,
        tier: def.tier,
        share: Number(share.toFixed(4)),
      });
    }
  }

  // 5. 14x10 Field Battle: 5 troop types + split-stack inflation + 4-formation RPS
  const battleBase = makeWorld(bundle, 41003, "char_shen_qingqiu");
  const prepareBattleState = (): WorldState => {
    const p = battleBase.characters[battleBase.playerCharId]!;
    const e = battleBase.characters["char_zhou_jin"]!;
    for (const c of [p, e]) {
      c.alive = true;
      c.health = 100;
      c.maxHealth = 100;
      c.stats = { martial: 75, command: 75, intellect: 70, politics: 65, charm: 65 };
      c.arts = { combat: 2, tactics: 3, rhetoric: 2, commerce: 2, governance: 2, stealth: 2 };
      c.traits = [];
      c.treasures = [];
      c.equippedWeaponId = undefined;
      c.equippedArmorId = undefined;
      c.equippedSteedId = undefined;
      c.equipmentMastery = undefined;
    }
    battleBase.pendingBattle = null;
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
    for (let y = 0; y < 10; y += 1) {
      for (let x = 0; x < 14; x += 1) {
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

  const troopPerSide = Math.max(4, Math.round(8 * scale));
  const troopW: Record<string, number> = Object.fromEntries(TROOPS.map((t) => [t, 0]));
  const troopN: Record<string, number> = Object.fromEntries(TROOPS.map((t) => [t, 0]));
  const troopPairMatrix: Record<string, Record<string, number>> = {};
  for (const t of TROOPS) {
    troopPairMatrix[t] = { [t]: 0.5 };
  }
  let halberdVsCavW = 0;
  let halberdVsCavN = 0;

  for (let i = 0; i < TROOPS.length; i += 1) {
    for (let j = i + 1; j < TROOPS.length; j += 1) {
      let iW = 0;
      let jW = 0;
      for (const swap of [false, true]) {
        const A = swap ? TROOPS[j]! : TROOPS[i]!;
        const B = swap ? TROOPS[i]! : TROOPS[j]!;
        for (let s = 0; s < troopPerSide; s += 1) {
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
      const tot = Math.max(1, iW + jW);
      const tI = TROOPS[i]!;
      const tJ = TROOPS[j]!;
      troopPairMatrix[tI]![tJ] = Number((iW / tot).toFixed(4));
      troopPairMatrix[tJ]![tI] = Number((jW / tot).toFixed(4));
      troopW[tI]! += iW;
      troopN[tI]! += tot;
      troopW[tJ]! += jW;
      troopN[tJ]! += tot;
      if (tI === "halberd" && tJ === "heavy_cavalry") {
        halberdVsCavW = iW;
        halberdVsCavN = tot;
      }
    }
  }
  const troopFieldWinRates: Record<string, number> = {};
  for (const t of TROOPS) {
    troopFieldWinRates[t] = Number((troopW[t]! / Math.max(1, troopN[t]!)).toFixed(4));
  }
  const halberdVsCavalryWinRate = Number(
    (halberdVsCavW / Math.max(1, halberdVsCavN)).toFixed(4)
  );

  // Split-stack inflation: 3x400 and 6x200 vs 1x1200
  const measurePureDamage = (stacks: Array<{ type: TroopType; count: number }>): number => {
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
    for (let y = 0; y < 10; y += 1) {
      for (let x = 0; x < 14; x += 1) {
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
  const d1 = Math.max(1, measurePureDamage([{ type: "sword_shield", count: 1200 }]));
  const d3 = measurePureDamage([
    { type: "sword_shield", count: 400 },
    { type: "sword_shield", count: 400 },
    { type: "sword_shield", count: 400 },
  ]);
  const d6 = measurePureDamage(
    Array.from({ length: 6 }, () => ({ type: "sword_shield" as TroopType, count: 200 }))
  );
  const splitStackDamageInflation3x = Number(((d3 - d1) / d1).toFixed(4));
  const splitStackDamageInflation6x = Number(((d6 - d1) / d1).toFixed(4));

  // 4-Formation RPS win rate gain
  const formPairs: Array<[BattleFormationId, BattleFormationId]> = [
    ["spearhead", "crane_wing"],
    ["crane_wing", "square"],
    ["square", "goose_flight"],
    ["goose_flight", "spearhead"],
  ];
  const formPerSide = Math.max(6, Math.round(12 * scale));
  let formAdvW = 0;
  let formAdvN = 0;
  for (const [winF, loseF] of formPairs) {
    for (const swap of [false, true]) {
      for (let s = 0; s < formPerSide; s += 1) {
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
  const formationCounterWinRate = Number((formAdvW / Math.max(1, formAdvN)).toFixed(4));

  // 6. 3-round Rhetoric (Debate) equal-stat blind vs scouted
  const debateBase = makeWorld(bundle, 41004, "char_shen_qingqiu");
  const debateTrials = Math.max(40, Math.round(160 * scale));
  let blindWins = 0;
  let scoutWins = 0;
  for (let i = 0; i < debateTrials; i += 1) {
    for (const scout of [false, true]) {
      const p = debateBase.characters[debateBase.playerCharId]!;
      const t = debateBase.characters["char_zhou_jin"]!;
      for (const c of [p, t]) {
        c.alive = true;
        c.stats = { martial: 70, command: 70, intellect: 75, politics: 75, charm: 75 };
        c.arts = { combat: 2, tactics: 2, rhetoric: 3, commerce: 2, governance: 2, stealth: 2 };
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
      let res: ReturnType<typeof playDebateCard> | undefined;
      while (debateBase.pendingDebate) {
        let card: DebateCardType;
        if (!scout) {
          card = DEBATE_CARDS[Math.floor(rng.next() * DEBATE_CARDS.length)]!;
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

  return {
    mirrorPlayerWinRate: Number(mirrorPlayerWinRate.toFixed(4)),
    avgEqualTierDuelTtk: Number(avgEqualTierDuelTtk.toFixed(2)),
    archetypeIds: archetypes.map((a) => a.id),
    archetypeWinRates,
    archetypePairMatrix,
    maxArchetypePairWinRate: Number(maxArchetypePairWinRate.toFixed(4)),
    innerArtWinRates,
    innerArtTierMeans,
    innerArtTierOrdered,
    martialCardShares,
    minMartialCardTriggerShare: Number(minMartialCardTriggerShare.toFixed(4)),
    troopIds: [...TROOPS],
    troopFieldWinRates,
    troopPairMatrix,
    halberdVsCavalryWinRate,
    splitStackDamageInflation3x,
    splitStackDamageInflation6x,
    formationCounterWinRate,
    rhetoricBlindWinRate: Number((blindWins / Math.max(1, debateTrials)).toFixed(4)),
    rhetoricScoutedWinRate: Number((scoutWins / Math.max(1, debateTrials)).toFixed(4)),
  };
}

// =============================================================================
// Gate 3: 60-Month 4-Track Realistic Strategy Bots + Greedy Bot + Macro Audit
// =============================================================================

function computeTotalMapSilver(state: WorldState): number {
  const locs = Object.values(state.locations).reduce((a, l) => a + Math.max(0, l.treasury), 0);
  const orgs = Object.values(state.organizations).reduce((a, o) => a + Math.max(0, o.treasury), 0);
  const chars = Object.values(state.characters)
    .filter((c) => c.alive)
    .reduce((a, c) => a + Math.max(0, c.wealth), 0);
  return locs + orgs + chars;
}

function getActiveOwnedCaravans(state: WorldState, ownerId: string): number {
  return Object.values(state.squads).filter(
    (sq) =>
      sq.id !== state.playerSquadId &&
      sq.kind === "caravan" &&
      !sq.loopPatrol &&
      sq.ownerCharId === ownerId
  ).length;
}

function tryDispatchBestCaravan(
  state: WorldState,
  ownerId: string,
  preferredDestId?: string
): { dispatched: boolean; cost: number } {
  const owner = state.characters[ownerId];
  if (!owner) return { dispatched: false, cost: 0 };
  if (getActiveOwnedCaravans(state, ownerId) >= getMaxActiveCaravans(state, ownerId)) {
    return { dispatched: false, cost: 0 };
  }
  const orig = state.locations[owner.locationId];
  if (!orig || orig.specialtyGoods.length === 0) return { dispatched: false, cost: 0 };

  const allLocs = Object.values(state.locations);
  const candidates = preferredDestId && state.locations[preferredDestId]
    ? [state.locations[preferredDestId]!, ...allLocs.filter((l) => l.id !== preferredDestId)]
    : allLocs;

  let bestDestId = "";
  let bestGoodId = "";
  let bestQty = 0;
  let bestProfit = 0;

  for (const cand of candidates) {
    if (cand.id === orig.id) continue;
    for (const gId of orig.specialtyGoods) {
      const stock = orig.marketStock[gId] ?? 0;
      if (stock < 3) continue;
      const qty = Math.min(10, stock);
      const est = calculateTradeProfit(state, orig.id, cand.id, gId, qty, ownerId);
      if (
        est.routeExists &&
        est.totalCost <= owner.wealth &&
        (preferredDestId === cand.id ? est.grossRevenue > 0 : est.netProfit > bestProfit)
      ) {
        bestProfit = est.netProfit;
        bestDestId = cand.id;
        bestGoodId = gId;
        bestQty = qty;
        if (preferredDestId === cand.id) break;
      }
    }
    if (preferredDestId === cand.id && bestDestId === cand.id) break;
  }

  if (!bestDestId || !bestGoodId || bestQty <= 0) {
    return { dispatched: false, cost: 0 };
  }
  const before = owner.wealth;
  const res = dispatchCaravanSquad(state, ownerId, orig.id, bestDestId, {
    [bestGoodId]: bestQty,
  });
  return { dispatched: res.ok, cost: Math.max(0, before - owner.wealth) };
}

function runQuickBotDuel(
  state: WorldState,
  enemyCharId: string,
  isSparring: boolean,
  rng: DeterministicRNG
): boolean {
  const player = state.characters[state.playerCharId]!;
  if (player.health < 25) return false;
  const duel = startDuel(
    state,
    {
      mode: "duel",
      enemyCharIds: [enemyCharId],
      locationId: player.locationId,
      isSparring,
    },
    null,
    rng
  );
  const san9 = ensureSan9State(duel, state);
  while (duel.outcome === "ongoing" && san9.bout < san9.maxBouts) {
    const pol = POLICIES[Math.floor(rng.next() * POLICIES.length)]!;
    const fin = pickSituationalDuelFinisher(state, rng, pol);
    resolveDuelBout(state, { policy: pol, finisherCardId: fin }, rng);
  }
  const won = duel.outcome === "win";
  state.pendingDuel = null;
  player.health = clamp(player.health - 12, 10, player.maxHealth);
  return won;
}

function runQuickBotDebate(
  state: WorldState,
  targetCharId: string,
  rng: DeterministicRNG
): boolean {
  const target = state.characters[targetCharId];
  if (!target || !target.alive) return false;
  scoutDebateTarget(state, targetCharId, rng);
  const deb = startDebate(
    state,
    { targetCharId, topicKey: "mission", stakes: "discourse" },
    null,
    rng
  );
  let won = false;
  while (state.pendingDebate) {
    const handCards = deb.hand as DebateCardType[];
    const matched = handCards.find((c) => doesCardMatchTarget(c, deb.discoveredLeverage, target));
    const res = playDebateCard(state, matched ?? handCards[0] ?? "bribe", undefined, undefined, rng);
    if (res?.won) won = true;
  }
  return won;
}

function investAspirationalSinks(
  state: WorldState,
  charId: string
): number {
  const ch = state.characters[charId];
  if (!ch || !ch.alive) return 0;
  let spent = 0;

  // 1. Acquire baseline gear if any core slot is empty
  if (!ch.equippedWeaponId && ch.wealth >= 900) {
    const cand = Object.values(state.items).find(
      (it) => it.kind === "weapon" && it.tier <= 2 && it.basePrice <= ch.wealth * 0.5
    );
    if (cand) {
      const before = ch.wealth;
      const res = visitBlacksmith(state, "buy", cand.id);
      if (res.ok) spent += Math.max(0, before - ch.wealth);
    }
  }
  if (!ch.equippedArmorId && ch.wealth >= 1200) {
    const cand = Object.values(state.items).find(
      (it) => it.kind === "armor" && it.tier <= 2 && it.basePrice <= ch.wealth * 0.45
    );
    if (cand) {
      const before = ch.wealth;
      const res = visitBlacksmith(state, "buy", cand.id);
      if (res.ok) spent += Math.max(0, before - ch.wealth);
    }
  }

  // 2. Temper equipped slots when reserve is healthy
  for (const slot of ["weapon", "armor", "steed"] as const) {
    const curStar = ch.equipmentMastery?.[slot] ?? 0;
    if (curStar === 3) continue;
    const cfg = getBalanceConfig(state);
    const nextCost = cfg.economy.sinks.temperCostByStar[curStar];
    if (nextCost !== undefined && ch.wealth >= nextCost + 3500) {
      const before = ch.wealth;
      const res = temperEquipmentSlot(state, charId, slot);
      if (res.ok) {
        spent += Math.max(0, before - ch.wealth);
        break;
      }
    }
  }

  // 3. Purchase monthly rare pavilion manuals/treasures when reserve is rich
  if (ch.wealth >= 6500) {
    const catalog = getMonthlyRareCatalog(state, ch.locationId);
    for (const itemId of catalog) {
      if (ch.treasures.includes(itemId)) continue;
      const price = getRareCatalogItemPrice(state, itemId);
      if (price > 0 && ch.wealth >= price + 4500) {
        const before = ch.wealth;
        const res = purchaseRareCatalogItem(state, charId, ch.locationId, itemId);
        if (res.ok) {
          spent += Math.max(0, before - ch.wealth);
          break;
        }
      }
    }
  }

  // 4. Seasonal public relief / feast
  if (ch.wealth >= 5500) {
    const tier: 1 | 2 | 3 = ch.wealth >= 11000 ? 3 : ch.wealth >= 7500 ? 2 : 1;
    const before = ch.wealth;
    const res = sponsorPublicReliefOrFeast(state, charId, ch.locationId, tier);
    if (res.ok) {
      spent += Math.max(0, before - ch.wealth);
    }
  }

  // 5. Regional intelligence network
  if (ch.wealth >= 5000) {
    const before = ch.wealth;
    const res = establishRegionalIntelNetwork(state, charId, ch.locationId);
    if (res.ok) {
      spent += Math.max(0, before - ch.wealth);
    }
  }

  return spent;
}

const TRACK_CONFIGS: ReadonlyArray<{
  readonly track: TrackId;
  readonly charId: string;
  readonly seed: number;
  readonly missionPriority: readonly string[];
}> = [
  {
    track: "court",
    charId: "char_zhao_mingzhe",
    seed: 41401,
    missionPriority: ["domestic", "bandit_hunt", "persuade", "expedition"],
  },
  {
    track: "sect",
    charId: "char_shen_qingqiu",
    seed: 41417,
    missionPriority: ["sect_trial", "bandit_hunt", "persuade"],
  },
  {
    track: "merchant",
    charId: "char_lu_qingshan",
    seed: 41433,
    missionPriority: ["trade", "sect_trial", "persuade"],
  },
  {
    track: "outlaw",
    charId: "char_hua_bufan",
    seed: 41449,
    missionPriority: ["espionage", "bandit_hunt", "expedition"],
  },
];

function simulateTrackBot60M(
  bundle: PackBundle,
  cfg: (typeof TRACK_CONFIGS)[number],
  months: number
): TrackBotMetrics {
  const state = makeWorld(bundle, cfg.seed, cfg.charId);
  recalculateMarketPrices(state);
  const player = state.characters[cfg.charId]!;
  const org = player.orgId ? state.organizations[player.orgId] : undefined;

  // Fresh Rank-0 start at org HQ for realistic 4-track career progression benchmark
  player.rank = 0;
  player.merit = 0;
  player.wealth = 800;
  player.health = player.maxHealth;
  if (org && state.locations[org.hqLocationId]) {
    const hq = state.locations[org.hqLocationId]!;
    player.locationId = hq.id;
    const sq = state.squads[state.playerSquadId];
    if (sq) {
      sq.path = [hq.id];
      sq.destinationId = hq.id;
      sq.pos = { x: hq.x, y: hq.y };
    }
  }

  const botRng = new DeterministicRNG(cfg.seed + 777);
  const hooks: SimHooks = {
    onDayTick: (st) => runDailyAiTick(st),
    onMonthTick: (st) => runMonthlyAiTick(st),
  };

  let totalInflow = 0;
  let totalRealSink = 0;
  let totalCapDecay = 0;
  let caravansDispatched = 0;
  let caravansSettledByPlayer = 0;
  let lostCaravans = 0;
  const activeCaravanIds = new Set<string>();
  const promotionMonths: Record<number, number> = {};
  let rank4Month: number | null = null;
  let nextMissionOpenDay = 0;
  const timeline: TrackTimelinePoint[] = [
    {
      month: 0,
      wealth: Math.round(player.wealth),
      cumInflow: 0,
      cumSink: 0,
      rank: player.rank,
      orgTreasury: Math.round(org?.treasury ?? 0),
    },
  ];

  const totalDays = months * 30;
  for (let d = 0; d < totalDays; d += 1) {
    state.pendingEvent = null;
    state.pendingInterception = null;
    state.pendingDefenseBattle = null;
    state.pendingCouncil = false;

    const currentMonth = Math.floor(d / 30) + 1;
    const wealthStartOfDay = player.wealth;
    let dayExplicitSink = 0;
    const playerSquad = state.squads[state.playerSquadId];
    const traveling = isSquadActivelyTraveling(playerSquad);

    const recordRankIfReached = (): void => {
      for (let r = 1; r <= player.rank; r += 1) {
        if (!promotionMonths[r]) promotionMonths[r] = currentMonth;
      }
      if (player.rank >= 4 && rank4Month === null) {
        rank4Month = currentMonth;
      }
    };

    // 1. Realistic rest when stamina/health is depleted
    if (!traveling && player.health < 45) {
      restAtHome(state);
    }

    // 2. Promotion check
    if (player.rank < 4 && canPromote(state, player.id).eligible) {
      const promo = promoteCharacter(state, player.id);
      if (promo.ok) {
        recordRankIfReached();
      }
    }

    // 3. Rank-0 grassroots daily duty (real stamina cost, reaches R1 in ~1 month)
    if (player.rank === 0 && !traveling && player.health >= 25) {
      executeRankZeroDuty(state, player.locationId, player.id);
      recordRankIfReached();
    }

    // 4. Rank >= 1 realistic council mission cycle (strictly NO { force: true }!)
    if (player.rank >= 1) {
      let active = getActiveCouncilMission(state, player.id);
      if (!active && !traveling && d >= nextMissionOpenDay) {
        const opened = openCouncil(state, player.id, botRng);
        closeCouncil(state);
        if (opened.ok && opened.session && opened.session.missions.length > 0) {
          let chosen = opened.session.missions[0]!;
          for (const cat of cfg.missionPriority) {
            const match = opened.session.missions.find(
              (m) => m.status === "available" && m.category === cat
            );
            if (match) {
              chosen = match;
              break;
            }
          }
          const acc = acceptCouncilMission(state, chosen.id, player.id);
          if (acc.ok) {
            active = getActiveCouncilMission(state, player.id);
          }
        }
      }

      if (active) {
        const stCheck = checkCouncilMissionStatus(state, player.id);
        if (stCheck.expired) {
          completeCouncilMission(state, player.id, active.id);
          nextMissionOpenDay = d + 15;
        } else if (stCheck.ready) {
          const comp = completeCouncilMission(state, player.id, active.id);
          if (comp.ok) {
            recordRankIfReached();
            // Realistic sandbox cadence: ~2 months per council cycle (interleaved with training/trade/travel)
            nextMissionOpenDay = d + 64;
            if (player.rank < 4 && canPromote(state, player.id).eligible) {
              const promo = promoteCharacter(state, player.id);
              if (promo.ok) {
                recordRankIfReached();
              }
            }
          }
        } else if (!traveling) {
          const targetLocId = active.targetLocationId;
          if (active.category === "trade") {
            // Dispatch a real caravan to mission destination, or travel there & trade
            const localOrig = state.locations[player.locationId];
            const alreadyCaravanToDest = Object.values(state.squads).some(
              (sq) =>
                sq.id !== state.playerSquadId &&
                sq.kind === "caravan" &&
                sq.ownerCharId === player.id &&
                sq.destinationId === targetLocId
            );
            if (alreadyCaravanToDest) {
              // Wait realistically for in-transit caravan to arrive & settle
            } else if (
              targetLocId &&
              localOrig &&
              localOrig.id !== targetLocId &&
              localOrig.specialtyGoods.length > 0
            ) {
              const disp = tryDispatchBestCaravan(state, player.id, targetLocId);
              if (disp.dispatched) {
                caravansDispatched += 1;
                for (const sq of Object.values(state.squads)) {
                  if (
                    sq.id !== state.playerSquadId &&
                    sq.kind === "caravan" &&
                    sq.ownerCharId === player.id
                  ) {
                    activeCaravanIds.add(sq.id);
                  }
                }
              } else {
                startPlayerTravel(state, targetLocId, "regular");
              }
            } else if (targetLocId && player.locationId !== targetLocId) {
              startPlayerTravel(state, targetLocId, "regular");
            } else {
              // At destination market: buy 1 local specialty item to complete trade proof
              const loc = state.locations[player.locationId];
              const gId = loc?.specialtyGoods.find((id) => (loc.marketStock[id] ?? 0) >= 1)
                ?? Object.keys(loc?.marketStock ?? {}).find((id) => (loc?.marketStock[id] ?? 0) >= 1);
              if (loc && gId) {
                const res = buyMarketItem(state, gId, 1);
                if (res.ok) dayExplicitSink += res.totalCost;
              }
            }
          } else if (targetLocId && player.locationId !== targetLocId) {
            startPlayerTravel(state, targetLocId, "regular");
          } else {
            // Arrived at target location -> execute real track action
            if (active.category === "domestic") {
              executeDomesticAction(state, "reclaim_land", player.locationId, player.id);
            } else if (active.category === "espionage") {
              const inf = infiltrateCityUnrest(state, player.locationId, player.id);
              if (inf.ok) {
                dayExplicitSink += 120;
              } else if (active.targetCharId) {
                runQuickBotDebate(state, active.targetCharId, botRng);
              }
            } else if (active.category === "persuade") {
              const tChar = active.targetCharId ? state.characters[active.targetCharId] : undefined;
              if (tChar && tChar.alive) {
                if (tChar.locationId !== player.locationId) {
                  startPlayerTravel(state, tChar.locationId, "regular");
                } else {
                  const won = runQuickBotDebate(state, tChar.id, botRng);
                  if (!won) {
                    const giftId = Object.values(state.items).find((it) => it.kind === "gift")?.id;
                    if (giftId && !player.treasures.includes(giftId) && player.wealth >= 100) {
                      player.wealth -= 90;
                      dayExplicitSink += 90;
                      player.treasures.push(giftId);
                    }
                    if (giftId && player.treasures.includes(giftId)) {
                      giftResident(state, tChar.id, { itemId: giftId });
                    }
                  }
                }
              }
            } else {
              // sect_trial / bandit_hunt / expedition -> pick an appropriately matched sparring/field opponent
              const minM = Math.max(52, player.stats.martial - 12);
              const localOpponents = Object.values(state.characters)
                .filter(
                  (c) =>
                    c.alive &&
                    c.id !== player.id &&
                    c.orgId !== player.orgId &&
                    c.stats.martial >= minM
                )
                .sort(
                  (a, b) =>
                    (a.locationId === player.locationId ? 0 : 1) -
                      (b.locationId === player.locationId ? 0 : 1) ||
                    Math.abs(a.stats.martial - player.stats.martial) -
                      Math.abs(b.stats.martial - player.stats.martial)
                );
              const rival = localOpponents[0];
              if (rival) {
                runQuickBotDuel(state, rival.id, active.category === "sect_trial", botRng);
              }
            }
          }
        }
      } else if (
        !traveling &&
        cfg.track === "merchant" &&
        org &&
        player.locationId !== org.hqLocationId &&
        (state.locations[player.locationId]?.specialtyGoods.length ?? 0) === 0
      ) {
        // Return to guild trade hub when idle at a non-specialty town
        startPlayerTravel(state, org.hqLocationId, "regular");
      }
    }

    // 5. Track-specific economic activity & realistic training/downtime
    if (!traveling && d % 18 === 6) {
      if (cfg.track === "merchant" && player.wealth >= 450) {
        const disp = tryDispatchBestCaravan(state, player.id);
        if (disp.dispatched) {
          caravansDispatched += 1;
          for (const sq of Object.values(state.squads)) {
            if (
              sq.id !== state.playerSquadId &&
              sq.kind === "caravan" &&
              sq.ownerCharId === player.id
            ) {
              activeCaravanIds.add(sq.id);
            }
          }
        }
      } else if (cfg.track === "outlaw" && d % 90 === 6) {
        refreshMonthlyBountyContracts(state, botRng);
        const bounty = (state.bountyContracts ?? []).find(
          (b) => !b.accepted && !b.completed
        );
        if (bounty) {
          acceptBountyContract(state, bounty.id, player.id);
          const t = state.characters[bounty.targetCharId];
          if (t && t.alive && player.health >= 45) {
            const won = runQuickBotDuel(state, t.id, false, botRng);
            if (won) {
              settleBountyContractsForDefeatedTarget(state, player.id, [t.id]);
            }
          }
        }
      } else if (cfg.track === "sect" && player.health >= 55) {
        trainCharacterArt(state, "combat");
      } else if (cfg.track === "court" && player.health >= 55) {
        trainCharacterArt(state, "governance");
      }
    }

    // Invest excess silver in genuine aspirational sinks every 15 days
    if (!traveling && d % 15 === 10) {
      dayExplicitSink += investAspirationalSinks(state, player.id);
    }

    // Snapshot caravans before tickDay to verify zero unexplained caravan evaporation
    const completedBeforeTick = state.statsCounters.caravansCompleted;
    const activeIdsBeforeTick = new Set(
      Object.values(state.squads)
        .filter(
          (sq) =>
            sq.id !== state.playerSquadId &&
            sq.kind === "caravan" &&
            !sq.loopPatrol &&
            sq.ownerCharId === player.id
        )
        .map((sq) => sq.id)
    );

    const wealthBeforeTick = player.wealth;
    const isMonthBoundary = state.day >= 30;
    const capCfg = getBalanceConfig(state).economy.macro.softPersonalWealthCap;
    const expectedDecay =
      isMonthBoundary && player.wealth > capCfg
        ? Math.max(
            1,
            Math.round(
              (player.wealth - capCfg) *
                clamp(0.12 + Math.min(0.28, ((player.wealth - capCfg) / capCfg) * 0.08), 0.12, 0.4)
            )
          )
        : 0;

    tickDay(state, hooks);
    recordRankIfReached();

    // Check caravan completion vs loss
    const completedDelta = state.statsCounters.caravansCompleted - completedBeforeTick;
    let disappeared = 0;
    for (const cid of activeIdsBeforeTick) {
      if (!state.squads[cid]) {
        disappeared += 1;
        activeCaravanIds.delete(cid);
      }
    }
    if (disappeared > 0) {
      const accounted = Math.min(disappeared, Math.max(0, completedDelta));
      caravansSettledByPlayer += accounted;
      if (disappeared > completedDelta) {
        lostCaravans += disappeared - Math.max(0, completedDelta);
      }
    }

    // Attribute retainer upkeep on month rollover as real sink
    if (isMonthBoundary) {
      const retainer =
        getBalanceConfig(state).economy.sinks.personalRetainerUpkeepByRank[
          clamp(player.rank, 0, 4)
        ] ?? 0;
      if (retainer > 0 && wealthBeforeTick >= retainer) {
        dayExplicitSink += retainer;
      }
      totalCapDecay += expectedDecay;
    }

    totalRealSink += dayExplicitSink;
    const grossDayInflow = player.wealth - wealthStartOfDay + dayExplicitSink + expectedDecay;
    if (grossDayInflow > 0) {
      totalInflow += grossDayInflow;
    }

    if ((d + 1) % 30 === 0) {
      const m = (d + 1) / 30;
      timeline.push({
        month: m,
        wealth: Math.round(player.wealth),
        cumInflow: Math.round(totalInflow),
        cumSink: Math.round(totalRealSink),
        rank: player.rank,
        orgTreasury: Math.round(org?.treasury ?? 0),
      });
    }
  }

  const totalOutflowAll = Math.max(1, totalRealSink + totalCapDecay);
  const inflowToRealSinkRatio = Number(
    (totalInflow / Math.max(1, totalRealSink)).toFixed(2)
  );
  const capDecayShare = Number((totalCapDecay / totalOutflowAll).toFixed(4));

  return {
    charId: cfg.charId,
    rank4Month,
    promotionMonths,
    inflowToRealSinkRatio,
    totalInflow: Math.round(totalInflow),
    totalRealSink: Math.round(totalRealSink),
    endingWealth: Math.round(player.wealth),
    capDecayShare,
    lostCaravans,
    caravansDispatched,
    caravansSettled: caravansSettledByPlayer,
    timeline,
  };
}

function simulateGreedyArbitrageBot(
  bundle: PackBundle,
  months: number
): Economy60MMetrics["greedyArbitrageBot"] {
  const state = makeWorld(bundle, 41205, "char_tang_jingzhi");
  recalculateMarketPrices(state);
  const merchant = state.characters[state.playerCharId]!;
  merchant.rank = 1;
  merchant.wealth = 1200;

  const hooks: SimHooks = {
    onDayTick: (st) => runDailyAiTick(st),
    onMonthTick: (st) => runMonthlyAiTick(st),
  };

  let dispatched = 0;
  let settled = 0;
  let lostCaravans = 0;
  let m12Wealth = merchant.wealth;
  const timeline: Array<{ month: number; wealth: number }> = [
    { month: 0, wealth: Math.round(merchant.wealth) },
  ];

  const allLocs = Object.values(state.locations);
  const totalDays = months * 30;
  for (let d = 0; d < totalDays; d += 1) {
    state.pendingEvent = null;
    state.pendingInterception = null;
    state.pendingCouncil = false;
    state.pendingDefenseBattle = null;

    if (
      getActiveOwnedCaravans(state, merchant.id) < getMaxActiveCaravans(state, merchant.id) &&
      merchant.wealth >= 300
    ) {
      const orig = state.locations[merchant.locationId];
      if (orig && orig.specialtyGoods.length > 0) {
        let bestDestId = "";
        let bestGoodId = "";
        let bestQty = 0;
        let bestProfit = 0;
        for (const gId of orig.specialtyGoods) {
          const stock = orig.marketStock[gId] ?? 0;
          if (stock < 4) continue;
          const qty = Math.min(12, stock);
          for (const cand of allLocs) {
            if (cand.id === orig.id) continue;
            const est = calculateTradeProfit(state, orig.id, cand.id, gId, qty, merchant.id);
            if (est.routeExists && est.totalCost <= merchant.wealth && est.netProfit > bestProfit) {
              bestProfit = est.netProfit;
              bestDestId = cand.id;
              bestGoodId = gId;
              bestQty = qty;
            }
          }
        }
        if (bestDestId && bestGoodId && bestQty > 0) {
          const res = dispatchCaravanSquad(state, merchant.id, orig.id, bestDestId, {
            [bestGoodId]: bestQty,
          });
          if (res.ok) dispatched += 1;
        }
      }
    }

    const activeIdsBefore = new Set(
      Object.values(state.squads)
        .filter(
          (sq) =>
            sq.id !== state.playerSquadId &&
            sq.kind === "caravan" &&
            !sq.loopPatrol &&
            sq.ownerCharId === merchant.id
        )
        .map((sq) => sq.id)
    );
    const completedBefore = state.statsCounters.caravansCompleted;

    tickDay(state, hooks);

    const completedDelta = state.statsCounters.caravansCompleted - completedBefore;
    let disappeared = 0;
    for (const cid of activeIdsBefore) {
      if (!state.squads[cid]) disappeared += 1;
    }
    if (disappeared > 0) {
      settled += Math.min(disappeared, Math.max(0, completedDelta));
      if (disappeared > completedDelta) {
        lostCaravans += disappeared - Math.max(0, completedDelta);
      }
    }

    if ((d + 1) % 30 === 0) {
      const m = (d + 1) / 30;
      if (m === 12) m12Wealth = Math.round(merchant.wealth);
      timeline.push({ month: m, wealth: Math.round(merchant.wealth) });
    }
  }

  return {
    m12Wealth,
    endingWealth: Math.round(merchant.wealth),
    dispatched,
    settled,
    lostCaravans,
    timeline,
  };
}

function simulateMacro60M(
  bundle: PackBundle,
  months: number
): {
  macroMoneySupplyMultiplier: number;
  orgTreasuryGini: number;
  minOrgTreasury: number;
  bankruptOrgCount: number;
  charWealthGini: number;
  orgFinalTreasuries: Economy60MMetrics["orgFinalTreasuries"];
  macroTimeline: MacroTimelinePoint[];
} {
  const state = makeWorld(bundle, 41201);
  const hooks: SimHooks = {
    onDayTick: (st) => runDailyAiTick(st),
    onMonthTick: (st) => runMonthlyAiTick(st),
  };

  const getActiveOrgs = (s: WorldState) =>
    Object.values(s.organizations).filter(
      (o) => o.leaderId || Object.values(s.locations).some((l) => l.ownerOrgId === o.id)
    );

  const m0Silver = computeTotalMapSilver(state);
  const initOrgs = getActiveOrgs(state);
  const initOrgTreasuries = initOrgs.map((o) => o.treasury);
  const initCharWealths = Object.values(state.characters)
    .filter((c) => c.alive)
    .map((c) => c.wealth);

  const macroTimeline: MacroTimelinePoint[] = [
    {
      month: 0,
      totalSilver: Math.round(m0Silver),
      inflationMult: 1.0,
      orgGini: Number(computeGini(initOrgTreasuries).toFixed(4)),
      charGini: Number(computeGini(initCharWealths).toFixed(4)),
      minOrgTreasury: Math.round(Math.min(...initOrgTreasuries)),
    },
  ];

  const totalDays = months * 30;
  for (let d = 0; d < totalDays; d += 1) {
    state.pendingEvent = null;
    state.pendingInterception = null;
    state.pendingCouncil = false;
    state.pendingDefenseBattle = null;
    tickDay(state, hooks);

    if ((d + 1) % 30 === 0) {
      const m = (d + 1) / 30;
      const curSilver = computeTotalMapSilver(state);
      const activeOrgs = getActiveOrgs(state);
      const orgTr = activeOrgs.map((o) => o.treasury);
      const charW = Object.values(state.characters)
        .filter((c) => c.alive)
        .map((c) => c.wealth);
      macroTimeline.push({
        month: m,
        totalSilver: Math.round(curSilver),
        inflationMult: Number((curSilver / Math.max(1, m0Silver)).toFixed(4)),
        orgGini: Number(computeGini(orgTr).toFixed(4)),
        charGini: Number(computeGini(charW).toFixed(4)),
        minOrgTreasury: Math.round(Math.min(...orgTr)),
      });
    }
  }

  const finalOrgs = getActiveOrgs(state).sort((a, b) => b.treasury - a.treasury);
  const finalTreasuries = finalOrgs.map((o) => o.treasury);
  const finalChars = Object.values(state.characters)
    .filter((c) => c.alive)
    .map((c) => c.wealth);
  const lastPoint = macroTimeline[macroTimeline.length - 1]!;

  return {
    macroMoneySupplyMultiplier: lastPoint.inflationMult,
    orgTreasuryGini: Number(computeGini(finalTreasuries).toFixed(4)),
    minOrgTreasury: Math.round(Math.min(...finalTreasuries)),
    bankruptOrgCount: finalTreasuries.filter((t) => t < 600).length,
    charWealthGini: Number(computeGini(finalChars).toFixed(4)),
    orgFinalTreasuries: finalOrgs.map((o) => ({
      id: o.id,
      name: o.name,
      track: o.track,
      treasury: Math.round(o.treasury),
    })),
    macroTimeline,
  };
}

export function runGate3EconomyAndMacro(
  bundle: PackBundle,
  options?: { readonly months?: number }
): Economy60MMetrics {
  const months = Math.max(12, Math.round(options?.months ?? 60));

  const tracks = {} as Record<TrackId, TrackBotMetrics>;
  for (const tCfg of TRACK_CONFIGS) {
    tracks[tCfg.track] = simulateTrackBot60M(bundle, tCfg, months);
  }

  const greedyArbitrageBot = simulateGreedyArbitrageBot(bundle, months);
  const macro = simulateMacro60M(bundle, months);

  const endingWealths = Object.values(tracks).map((t) => Math.max(1, t.endingWealth));
  const fourTrackWealthMaxMinRatio = Number(
    (Math.max(...endingWealths) / Math.max(1, Math.min(...endingWealths))).toFixed(2)
  );

  return {
    tracks,
    greedyArbitrageBot,
    fourTrackWealthMaxMinRatio,
    ...macro,
  };
}

// =============================================================================
// Formula Curve Sampler (for SVG Chart 01)
// =============================================================================

export function sampleFormulaCurves(): FormulaCurveSamples {
  const cfg = getBalanceConfig();

  const trainingSuccessCurve: Array<{ stat: number; chance: number }> = [];
  for (let stat = 40; stat <= 100; stat += 2) {
    trainingSuccessCurve.push({
      stat,
      chance: Number(piecewiseLinear(stat, cfg.progression.trainingGainCurveKnots).toFixed(4)),
    });
  }

  const strikeSoftCapCurve: Array<{ raw: number; effective: number }> = [];
  for (let raw = 10; raw <= 110; raw += 5) {
    strikeSoftCapCurve.push({
      raw,
      effective: Number(
        softCap(
          raw,
          cfg.duel.strikeAnchor.softCapKnee,
          cfg.duel.strikeAnchor.softCapSlope
        ).toFixed(2)
      ),
    });
  }

  const defenseMitigationCurve: Array<{ defense: number; mult: number }> = [];
  for (let defense = 0; defense <= 120; defense += 6) {
    defenseMitigationCurve.push({
      defense,
      mult: Number(
        mitigationFactor(defense, cfg.rhetoric.cardPower.intellectArmorConst, 0.2).toFixed(4)
      ),
    });
  }

  const caravanSlippageCurve: Array<{ qty: number; multiplier: number }> = [];
  const pivot = cfg.economy.caravan.bulkSlippagePivotQty;
  for (let qty = 1; qty <= 40; qty += 1) {
    const excess = Math.max(0, qty - pivot);
    const slip = excess > 0 ? 1 - diminishingReturns(excess, pivot * 1.4, 0.55) : 1;
    caravanSlippageCurve.push({
      qty,
      multiplier: Number(clamp(slip, 0.45, 1.0).toFixed(4)),
    });
  }

  return {
    trainingSuccessCurve,
    strikeSoftCapCurve,
    defenseMitigationCurve,
    caravanSlippageCurve,
  };
}

// =============================================================================
// Unified Gate Threshold Evaluator
// =============================================================================

export function evaluateBalanceChecks(
  itemPareto: ItemParetoMetrics,
  combat: CombatMonteCarloMetrics,
  economy: Economy60MMetrics
): BalanceGateCheck[] {
  const checks: BalanceGateCheck[] = [];

  // Gate 1: Equipment / Manuals / Gift+Specialty Pareto & Tier Budget
  checks.push({
    id: "g1_pareto_zero_dominated",
    gate: "G1",
    label: "Item & gift+specialty Pareto dominated count",
    value: `${itemPareto.dominatedItems.length}`,
    threshold: "=== 0",
    passed: itemPareto.dominatedItems.length === 0,
    details:
      itemPareto.dominatedItems.length > 0
        ? itemPareto.dominatedItems
            .slice(0, 5)
            .map((d) => `${d.itemId} < ${d.dominatedBy} (${d.category})`)
            .join("; ")
        : undefined,
  });
  checks.push({
    id: "g1_cost_per_fep_dispersion",
    gate: "G1",
    label: "Intra-tier silver/FEP max deviation",
    value: `${(itemPareto.maxSameTierCostPerFepDeviation * 100).toFixed(1)}%`,
    threshold: "<= 18.0%",
    passed: itemPareto.maxSameTierCostPerFepDeviation <= 0.18,
  });
  checks.push({
    id: "g1_tier_monotonicity",
    gate: "G1",
    label: "Cross-tier EP10 monotonicity (T3 > T2 > T1)",
    value: itemPareto.tierMonotonicityPassed ? "MONOTONIC" : "BROKEN",
    threshold: "true",
    passed: itemPareto.tierMonotonicityPassed,
    details: itemPareto.tierMonotonicityViolations.join("; ") || undefined,
  });

  // Gate 2: Combat / Duel / Battle / Rhetoric Monte Carlo
  checks.push({
    id: "g2_duel_mirror_wr",
    gate: "G2",
    label: "Mirror duel player win rate",
    value: `${(combat.mirrorPlayerWinRate * 100).toFixed(1)}%`,
    threshold: "[47.0%, 53.0%]",
    passed: combat.mirrorPlayerWinRate >= 0.47 && combat.mirrorPlayerWinRate <= 0.53,
  });
  checks.push({
    id: "g2_duel_ttk",
    gate: "G2",
    label: "Equal-tier mirror duel avg TTK",
    value: `${combat.avgEqualTierDuelTtk.toFixed(2)} bouts`,
    threshold: "[4.50, 7.50]",
    passed: combat.avgEqualTierDuelTtk >= 4.5 && combat.avgEqualTierDuelTtk <= 7.5,
  });

  const archRates = Object.values(combat.archetypeWinRates);
  const archMin = Math.min(...archRates);
  const archMax = Math.max(...archRates);
  checks.push({
    id: "g2_archetype_wr",
    gate: "G2",
    label: "4-archetype swapped-sides win-rate band",
    value: `${(archMin * 100).toFixed(1)}% ~ ${(archMax * 100).toFixed(1)}%`,
    threshold: "[42.0%, 58.0%]",
    passed: archMin >= 0.42 && archMax <= 0.58,
  });
  checks.push({
    id: "g2_archetype_pair_cap",
    gate: "G2",
    label: "4-archetype max single matchup win rate",
    value: `${(combat.maxArchetypePairWinRate * 100).toFixed(1)}%`,
    threshold: "<= 68.0%",
    passed: combat.maxArchetypePairWinRate <= 0.68,
  });

  const t23Rates = combat.innerArtWinRates.filter((ia) => ia.tier >= 2).map((ia) => ia.winRate);
  const t23Min = Math.min(...t23Rates);
  const t23Max = Math.max(...t23Rates);
  checks.push({
    id: "g2_inner_art_tier_order",
    gate: "G2",
    label: "9 inner arts tier mean ordering",
    value: `T1 ${(combat.innerArtTierMeans.t1 * 100).toFixed(1)}% < T2 ${(combat.innerArtTierMeans.t2 * 100).toFixed(1)}% < T3 ${(combat.innerArtTierMeans.t3 * 100).toFixed(1)}%`,
    threshold: "T3 > T2 > T1",
    passed: combat.innerArtTierOrdered,
  });
  checks.push({
    id: "g2_inner_art_t23_band",
    gate: "G2",
    label: "T2/T3 inner arts swapped-sides win-rate band",
    value: `${(t23Min * 100).toFixed(1)}% ~ ${(t23Max * 100).toFixed(1)}%`,
    threshold: "[43.0%, 58.0%]",
    passed: t23Min >= 0.43 && t23Max <= 0.58,
  });
  checks.push({
    id: "g2_martial_card_min_share",
    gate: "G2",
    label: "21 martial cards min same-stance trigger share",
    value: `${(combat.minMartialCardTriggerShare * 100).toFixed(1)}%`,
    threshold: ">= 5.0% (0 dead cards)",
    passed: combat.minMartialCardTriggerShare >= 0.05,
  });

  const troopRates = Object.values(combat.troopFieldWinRates);
  const troopMin = Math.min(...troopRates);
  const troopMax = Math.max(...troopRates);
  checks.push({
    id: "g2_troop_field_band",
    gate: "G2",
    label: "14x10 5-troop field win-rate band",
    value: `${(troopMin * 100).toFixed(1)}% ~ ${(troopMax * 100).toFixed(1)}%`,
    threshold: "[35.0%, 65.0%]",
    passed: troopMin >= 0.35 && troopMax <= 0.65,
  });
  checks.push({
    id: "g2_halberd_vs_cavalry",
    gate: "G2",
    label: "Halberd vs heavy cavalry counter win rate",
    value: `${(combat.halberdVsCavalryWinRate * 100).toFixed(1)}%`,
    threshold: ">= 58.0%",
    passed: combat.halberdVsCavalryWinRate >= 0.58,
  });
  checks.push({
    id: "g2_split_stack_inflation",
    gate: "G2",
    label: "3x400 / 6x200 split-stack damage inflation",
    value: `3x: ${(combat.splitStackDamageInflation3x * 100).toFixed(1)}% / 6x: ${(combat.splitStackDamageInflation6x * 100).toFixed(1)}%`,
    threshold: "<= +8.0%",
    passed:
      combat.splitStackDamageInflation3x <= 0.08 &&
      combat.splitStackDamageInflation6x <= 0.08,
  });
  checks.push({
    id: "g2_formation_rps",
    gate: "G2",
    label: "4-formation counter win-rate gain",
    value: `${(combat.formationCounterWinRate * 100).toFixed(1)}%`,
    threshold: "[53.0%, 62.0%]",
    passed:
      combat.formationCounterWinRate >= 0.53 && combat.formationCounterWinRate <= 0.62,
  });
  checks.push({
    id: "g2_rhetoric_blind_wr",
    gate: "G2",
    label: "3-round rhetoric equal-stat blind win rate",
    value: `${(combat.rhetoricBlindWinRate * 100).toFixed(1)}%`,
    threshold: "[42.0%, 62.0%]",
    passed: combat.rhetoricBlindWinRate >= 0.42 && combat.rhetoricBlindWinRate <= 0.62,
  });
  checks.push({
    id: "g2_rhetoric_scouted_wr",
    gate: "G2",
    label: "3-round rhetoric scouted win rate",
    value: `${(combat.rhetoricScoutedWinRate * 100).toFixed(1)}%`,
    threshold: ">= 74.0%",
    passed: combat.rhetoricScoutedWinRate >= 0.74,
  });

  // Gate 3: 60M 4-Track Strategy Bots + Greedy Bot + Macro Inflation & Gini
  const trackEntries = Object.entries(economy.tracks) as Array<[TrackId, TrackBotMetrics]>;
  const r4Summary = trackEntries
    .map(([tr, m]) => `${tr}:M${m.rank4Month ?? "N/A"}`)
    .join(" ");
  const allR4InBand = trackEntries.every(
    ([, m]) => m.rank4Month !== null && m.rank4Month >= 14 && m.rank4Month <= 42
  );
  checks.push({
    id: "g3_4track_r4_pacing",
    gate: "G3",
    label: "4-track realistic Rank-4 arrival month",
    value: r4Summary,
    threshold: "all in [M14, M42]",
    passed: allR4InBand,
  });

  const totalLostCaravans =
    trackEntries.reduce((s, [, m]) => s + m.lostCaravans, 0) +
    economy.greedyArbitrageBot.lostCaravans;
  checks.push({
    id: "g3_zero_lost_caravans",
    gate: "G3",
    label: "Lost in-transit caravans across all bots",
    value: `${totalLostCaravans}`,
    threshold: "=== 0",
    passed: totalLostCaravans === 0,
  });
  checks.push({
    id: "g3_greedy_m12_wealth",
    gate: "G3",
    label: "Greedy merchant arbitrage bot M12 wealth",
    value: `${economy.greedyArbitrageBot.m12Wealth.toLocaleString("en-US")} silver`,
    threshold: "<= 14,000",
    passed: economy.greedyArbitrageBot.m12Wealth <= 14_000,
  });
  checks.push({
    id: "g3_macro_inflation",
    gate: "G3",
    label: "60M map-wide money supply multiplier",
    value: `${economy.macroMoneySupplyMultiplier.toFixed(3)}x`,
    threshold: "[1.10x, 2.60x]",
    passed:
      economy.macroMoneySupplyMultiplier >= 1.1 &&
      economy.macroMoneySupplyMultiplier <= 2.6,
  });
  checks.push({
    id: "g3_org_treasury_gini",
    gate: "G3",
    label: "60M organization treasury Gini & zero bankruptcy",
    value: `Gini ${economy.orgTreasuryGini.toFixed(3)} (min ${economy.minOrgTreasury}, bankrupt ${economy.bankruptOrgCount})`,
    threshold: "Gini [0.22, 0.48] & 0 bankrupt",
    passed:
      economy.orgTreasuryGini >= 0.22 &&
      economy.orgTreasuryGini <= 0.48 &&
      economy.bankruptOrgCount === 0 &&
      economy.minOrgTreasury >= 1200,
  });
  checks.push({
    id: "g3_char_wealth_gini",
    gate: "G3",
    label: "60M alive character wealth Gini",
    value: `${economy.charWealthGini.toFixed(3)}`,
    threshold: "<= 0.50",
    passed: economy.charWealthGini <= 0.5,
  });

  return checks;
}

export function runBalanceSuite(options: RunBalanceSuiteOptions = {}): BalanceSuiteResult {
  const startedAt = performance.now();
  const bundle = loadCorePackBundle(options.rootDir ?? process.cwd());

  const itemPareto = runGate1ItemPareto(bundle);
  const combatMonteCarlo = runGate2CombatMonteCarlo(bundle, {
    scale: options.combatScale ?? 1.0,
  });
  const economy60M = runGate3EconomyAndMacro(bundle, {
    months: options.economyMonths ?? 60,
  });
  const curves = sampleFormulaCurves();

  const checks = evaluateBalanceChecks(itemPareto, combatMonteCarlo, economy60M);
  const failures = checks.filter((c) => !c.passed);
  const durationMs = Math.round(performance.now() - startedAt);

  return {
    passed: failures.length === 0,
    durationMs,
    generatedAt: new Date().toISOString(),
    seed: 41001,
    checks,
    failures,
    itemPareto,
    combatMonteCarlo,
    economy60M,
    curves,
  };
}

export function formatDiagnosticsTable(result: BalanceSuiteResult): string {
  const lines: string[] = [];
  lines.push("");
  lines.push("================================================================================");
  lines.push(
    `Iron Reign Numerical Balance Suite | ${result.passed ? "PASS" : "FAIL"} | ${(result.durationMs / 1000).toFixed(2)}s`
  );
  lines.push("================================================================================");
  for (const check of result.checks) {
    const icon = check.passed ? "[PASS]" : "[FAIL]";
    lines.push(
      `${icon} [${check.gate}] ${check.label.padEnd(46)} | ${check.value.padEnd(32)} | target ${check.threshold}`
    );
    if (check.details) {
      lines.push(`       -> ${check.details}`);
    }
  }
  lines.push("================================================================================");
  if (result.failures.length > 0) {
    lines.push(`FAILED GATES (${result.failures.length}): ${result.failures.map((f) => f.id).join(", ")}`);
  } else {
    lines.push(`ALL ${result.checks.length} NUMERICAL BALANCE GATES PASSED.`);
  }
  lines.push("");
  return lines.join("\n");
}
