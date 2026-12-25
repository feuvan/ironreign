import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_BALANCE_CONFIG,
  evaluateItemEffectiveBudget,
  getBalanceConfig,
  resolveCampaignStage,
  withBalanceOverride,
} from "../../src/sim/balanceConfig";
import {
  getArtNextLevelXp,
  getEffectiveArts,
  getEffectiveStats,
  getEquipmentMasteryBonus,
  getTrainingStatGainChance,
  getTravelSpeedMultiplier,
  resolveEquipmentPrimaryStat,
} from "../../src/sim/characterStats";
import {
  computeLoadoutPowerAudit,
  computeMonthlyEconomyLedger,
  evaluateItemFormulaEquivalent,
} from "../../src/sim/economyLedger";
import {
  clamp,
  diminishingReturns,
  exponentialTier,
  lanchesterPower,
  lerp,
  linearScale,
  logisticWinProb,
  mitigationFactor,
  piecewiseLinear,
  powerScale,
  sigmoid,
  softCap,
  stepThreshold,
} from "../../src/sim/formulas";
import { buildPackBundleFromRawFiles, createWorldFromPack } from "../../src/sim/packLoader";
import { deserializeSave, restoreWorldFromSave } from "../../src/sim/saveLoad";
import type { ItemDef } from "../../src/sim/types";

const DAYIN_PACK_DIR = path.resolve(__dirname, "../../packs/dayin-core");
const GOLDEN_V034_SAVE_PATH = path.resolve(__dirname, "./fixtures/v034_golden_save.json");

function loadDayinRawFiles(): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (dir: string, relBase: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.name.endsWith(".json") && !entry.name.startsWith("__")) {
        files[rel] = fs.readFileSync(full, "utf8");
      }
    }
  };
  walk(DAYIN_PACK_DIR, "");
  return files;
}

const BUNDLE = buildPackBundleFromRawFiles(loadDayinRawFiles());

describe("v0.41.0 Wave-0: Pure Formulas, BalanceConfig, CharacterStats Mastery & EconomyLedger", () => {
  describe("formulas.ts deterministic math operators", () => {
    it("guards NaN and Infinity cleanly across all operators", () => {
      expect(clamp(Number.NaN, 5, 10)).toBe(5);
      expect(clamp(Number.POSITIVE_INFINITY, 5, 10)).toBe(5);
      expect(clamp(7, 10, 5)).toBe(7);

      expect(lerp(10, 20, 0.5)).toBe(15);
      expect(lerp(10, 20, -2)).toBe(10);
      expect(lerp(10, 20, 3)).toBe(20);
      expect(lerp(10, 20, Number.NaN)).toBe(10);

      expect(linearScale(80, 50, 100, 0.5, 50, 150)).toBe(115);
      expect(linearScale(Number.NaN, 50, 100, 0.5, 50, 150)).toBe(100);

      expect(softCap(50, 60, 0.5)).toBe(50);
      expect(softCap(80, 60, 0.5)).toBe(70);
      expect(softCap(200, 60, 0.5, 100)).toBe(100);
      expect(softCap(Number.NaN, 60, 0.5)).toBe(0);

      expect(piecewiseLinear(Number.NaN, [[0, 1], [10, 0]])).toBe(1);
      expect(piecewiseLinear(5, [])).toBe(0);

      expect(diminishingReturns(0, 10, 100)).toBe(0);
      expect(diminishingReturns(-5, 10, 100)).toBe(0);
      expect(diminishingReturns(10, 10, 100)).toBeCloseTo(50, 6);
      expect(diminishingReturns(Number.NaN, 10, 100)).toBe(0);

      expect(mitigationFactor(0, 240)).toBe(1);
      expect(mitigationFactor(240, 240)).toBeCloseTo(0.5, 6);
      expect(mitigationFactor(100_000, 240, 0.15)).toBe(0.15);
      expect(mitigationFactor(Number.NaN, 240)).toBe(1);

      expect(powerScale(0, -1, 1, 0)).toBe(0);
      expect(powerScale(100, 0.5, 2)).toBeCloseTo(20, 6);
      expect(powerScale(Number.NaN, 0.85, 1, 1)).toBe(1);

      expect(lanchesterPower(0, 30, 30)).toBe(0);
      expect(lanchesterPower(Number.NaN, 30, 30)).toBe(0);
      expect(lanchesterPower(1000, 30, 30, 0.85)).toBeGreaterThan(0);

      expect(exponentialTier(1, 100, 1.5)).toBeCloseTo(100, 6);
      expect(exponentialTier(3, 100, 1.5)).toBeCloseTo(225, 6);
      expect(exponentialTier(Number.NaN, 100, 1.5)).toBeCloseTo(100, 6);

      expect(
        stepThreshold(
          Number.NaN,
          [{ threshold: 10, value: "A" }],
          "fallback"
        )
      ).toBe("fallback");

      expect(logisticWinProb(0, 0)).toBeCloseTo(0.5, 6);
      expect(logisticWinProb(100, 0, 1.65, 0.02, 0.98)).toBe(0.98);
      expect(logisticWinProb(0, 100, 1.65, 0.02, 0.98)).toBe(0.02);
      expect(logisticWinProb(1e200, 1e200)).toBeCloseTo(0.5, 6);

      expect(sigmoid(0)).toBeCloseTo(0.5, 6);
      expect(sigmoid(Number.NaN)).toBe(0.5);
    });

    it("preserves strict monotonicity on curves and probability predictors", () => {
      const knots = DEFAULT_BALANCE_CONFIG.progression.trainingGainCurveKnots;
      let prevChance = 1.0;
      for (let stat = 1; stat <= 100; stat += 1) {
        const cur = piecewiseLinear(stat, knots);
        expect(cur).toBeLessThanOrEqual(prevChance + 1e-9);
        expect(cur).toBeGreaterThanOrEqual(0);
        prevChance = cur;
      }
      expect(piecewiseLinear(78, knots)).toBeCloseTo(1.0, 6);
      expect(piecewiseLinear(85, knots)).toBeCloseTo(0.52, 6);
      expect(piecewiseLinear(100, knots)).toBeCloseTo(0.0, 6);

      let prevDr = -1;
      for (const x of [0, 5, 10, 25, 100, 500]) {
        const val = diminishingReturns(x, 10, 100);
        expect(val).toBeGreaterThan(prevDr);
        expect(val).toBeLessThan(100);
        prevDr = val;
      }

      let prevMit = 1.1;
      for (const d of [0, 40, 80, 160, 320]) {
        const val = mitigationFactor(d, 240, 0.15);
        expect(val).toBeLessThan(prevMit);
        prevMit = val;
      }

      let prevProb = 0;
      for (const ratio of [0.25, 0.5, 1.0, 2.0, 4.0]) {
        const p = logisticWinProb(100 * ratio, 100, 1.65, 0.02, 0.98);
        expect(p).toBeGreaterThan(prevProb);
        prevProb = p;
      }

      const steps = [
        { threshold: 90, value: "S" },
        { threshold: 50, value: "B" },
        { threshold: 75, value: "A" },
      ] as const;
      expect(stepThreshold(40, steps, "C")).toBe("C");
      expect(stepThreshold(50, steps, "C")).toBe("B");
      expect(stepThreshold(80, steps, "C")).toBe("A");
      expect(stepThreshold(95, steps, "C")).toBe("S");
    });
  });

  describe("balanceConfig.ts stage overrides, scoped isolation & compatibility anchors", () => {
    it("resolves early/mid/late stages and applies stage overrides cleanly", () => {
      expect(resolveCampaignStage(0)).toBe("early");
      expect(resolveCampaignStage(359)).toBe("early");
      expect(resolveCampaignStage(360)).toBe("mid");
      expect(resolveCampaignStage(1079)).toBe("mid");
      expect(resolveCampaignStage(1080)).toBe("late");

      expect(getBalanceConfig(0).duel.fieldOpEnemyScaleMultiplier).toBe(1.0);
      expect(getBalanceConfig(400).duel.fieldOpEnemyScaleMultiplier).toBe(1.06);
      expect(getBalanceConfig(1200).duel.fieldOpEnemyScaleMultiplier).toBe(1.14);
      expect(getBalanceConfig(1200).battle.siegeGateStageMult).toBe(1.15);
    });

    it("isolates withBalanceOverride cleanly even across nested scopes and exceptions", () => {
      const before = getBalanceConfig(0).duel.hpAnchor.base;
      expect(before).toBe(160);

      const innerVal = withBalanceOverride({ duel: { hpAnchor: { base: 199 } } }, () => {
        expect(getBalanceConfig(0).duel.hpAnchor.base).toBe(199);
        return withBalanceOverride({ duel: { hpAnchor: { base: 222 } } }, () => {
          return getBalanceConfig(0).duel.hpAnchor.base;
        });
      });
      expect(innerVal).toBe(222);
      expect(getBalanceConfig(0).duel.hpAnchor.base).toBe(160);

      expect(() =>
        withBalanceOverride({ duel: { hpAnchor: { base: 999 } } }, () => {
          expect(getBalanceConfig(0).duel.hpAnchor.base).toBe(999);
          throw new Error("boom");
        })
      ).toThrow("boom");
      expect(getBalanceConfig(0).duel.hpAnchor.base).toBe(160);
    });

    it("locks all mandatory v0.41.0 compatibility anchor values", () => {
      const cfg = getBalanceConfig(0);
      expect(cfg.career.meritThresholds).toEqual([100, 250, 500, 900]);
      expect(cfg.career.sideMeritMonthlySoftCap).toBe(45);
      expect(cfg.economy.caravan.monthlyMeritCap).toBe(32);

      expect(cfg.rhetoric.cardPower.matchedMult).toBe(1.45);
      expect(cfg.rhetoric.cardPower.mismatchedMult).toBe(0.85);
      expect(cfg.rhetoric.cardPower.clashWinMult).toBe(1.35);
      expect(cfg.rhetoric.cardPower.clashLoseMult).toBe(0.72);

      expect(cfg.duel.hpAnchor.vipBase).toBe(125);
      expect(cfg.duel.hpAnchor.base).toBe(160);
      expect(cfg.duel.hpAnchor.guardMookHpMult).toBe(0.85);
      expect(cfg.duel.initialSpiritSymmetric).toBe(30);
      expect(
        cfg.duel.nightRaidBaseSpirit + 5 * cfg.duel.nightRaidStealthSpiritScale
      ).toBeGreaterThanOrEqual(70);

      expect(cfg.economy.sinks.personalRetainerUpkeepByRank).toEqual([0, 0, 85, 175, 290]);
      expect(cfg.economy.macro.delegationEconomyBaseGain).toBeGreaterThan(0);
    });

    it("evaluates item EP10 structurally across all item kinds including dual-unlock manuals", () => {
      const singleManual: Pick<
        ItemDef,
        "kind" | "tier" | "statBonus" | "artBonus" | "affinityValue" | "grantsCardId" | "grantsInnerArtId"
      > = {
        kind: "manual",
        tier: 3,
        grantsCardId: "mc_sample",
      };
      const dualManual: Pick<
        ItemDef,
        "kind" | "tier" | "statBonus" | "artBonus" | "affinityValue" | "grantsCardId" | "grantsInnerArtId"
      > = {
        kind: "manual",
        tier: 3,
        grantsCardId: "mc_sample",
        grantsInnerArtId: "ia_sample",
      };
      expect(evaluateItemEffectiveBudget(dualManual)).toBeGreaterThan(
        evaluateItemEffectiveBudget(singleManual)
      );

      const zeroArtRelic: Pick<ItemDef, "kind" | "tier" | "statBonus" | "artBonus"> = {
        kind: "treasure",
        tier: 3,
        statBonus: { command: 8, politics: 5 },
      };
      const sixArtRelic: Pick<ItemDef, "kind" | "tier" | "statBonus" | "artBonus"> = {
        kind: "treasure",
        tier: 3,
        statBonus: { charm: 5, politics: 4 },
        artBonus: { commerce: 1 },
      };
      expect(evaluateItemEffectiveBudget(sixArtRelic)).toBe(19);
      expect(evaluateItemEffectiveBudget(zeroArtRelic)).toBe(13);
      expect(evaluateItemEffectiveBudget(sixArtRelic)).toBeGreaterThan(
        evaluateItemEffectiveBudget(zeroArtRelic)
      );
    });
  });

  describe("characterStats.ts EP10 passive treasure selection & equipment mastery stars", () => {
    it("prioritizes higher-EP10 Six-Arts passive treasures over higher-price zero-art treasures", () => {
      const state = createWorldFromPack(BUNDLE, { scenarioId: "epic_crack", seed: 4101 });
      const player = state.characters[state.playerCharId]!;

      // Inject 3 deterministic test treasures into catalog:
      // A: expensive 0-art relic (EP10=13, $1000)
      // B: cheaper +1 commerce relic (EP10=19, $650)
      // C: cheaper +1 stealth relic (EP10=21, $760)
      const itemsMutable = state.items as Record<string, ItemDef>;
      itemsMutable["test_relic_expensive_no_art"] = {
        id: "test_relic_expensive_no_art",
        name: "Expensive Zero-Art Relic",
        kind: "treasure",
        basePrice: 1000,
        tier: 3,
        statBonus: { command: 8, politics: 5 },
        description: "test",
      };
      itemsMutable["test_relic_commerce"] = {
        id: "test_relic_commerce",
        name: "Commerce Relic",
        kind: "treasure",
        basePrice: 650,
        tier: 3,
        statBonus: { charm: 5, politics: 4 },
        artBonus: { commerce: 1 },
        description: "test",
      };
      itemsMutable["test_relic_stealth"] = {
        id: "test_relic_stealth",
        name: "Stealth Relic",
        kind: "treasure",
        basePrice: 760,
        tier: 3,
        statBonus: { intellect: 6, martial: 5 },
        artBonus: { stealth: 1 },
        description: "test",
      };

      player.equippedWeaponId = undefined;
      player.equippedArmorId = undefined;
      player.equippedSteedId = undefined;
      player.traits = [];
      player.arts = { combat: 1, tactics: 1, commerce: 1, governance: 1, rhetoric: 1, stealth: 1 };
      player.treasures = [
        "test_relic_expensive_no_art",
        "test_relic_commerce",
        "test_relic_stealth",
      ];

      const effArts = getEffectiveArts(state, player);
      // Both Six-Arts relics (EP10=21 and EP10=19) must win the 2 active slots over the $1000 EP10=13 relic
      expect(effArts.commerce).toBe(2);
      expect(effArts.stealth).toBe(2);
    });

    it("applies +2/+5/+9 equipmentMastery bonuses to each equipped slot's primary stat with deterministic tie-breaking", () => {
      const state = createWorldFromPack(BUNDLE, { scenarioId: "epic_crack", seed: 4102 });
      const player = state.characters[state.playerCharId]!;

      // Deterministic tie-break: martial > command > intellect > politics > charm
      expect(
        resolveEquipmentPrimaryStat({ statBonus: { command: 6, martial: 6, charm: 6 } })
      ).toBe("martial");
      expect(
        resolveEquipmentPrimaryStat({ statBonus: { command: 6, intellect: 6, politics: 4 } })
      ).toBe("command");
      expect(
        resolveEquipmentPrimaryStat({ statBonus: { politics: 8, charm: 8 } })
      ).toBe("politics");

      const itemsMutable = state.items as Record<string, ItemDef>;
      itemsMutable["test_wpn_martial"] = {
        id: "test_wpn_martial",
        name: "Test Blade",
        kind: "weapon",
        basePrice: 300,
        tier: 2,
        statBonus: { martial: 7, command: 3 },
        description: "test",
      };
      itemsMutable["test_arm_command"] = {
        id: "test_arm_command",
        name: "Test Armor",
        kind: "armor",
        basePrice: 300,
        tier: 2,
        statBonus: { command: 6, martial: 4 },
        description: "test",
      };
      itemsMutable["test_steed_charm"] = {
        id: "test_steed_charm",
        name: "Test Steed",
        kind: "steed",
        basePrice: 300,
        tier: 2,
        statBonus: { charm: 5, command: 4 },
        description: "test",
      };

      player.stats = { martial: 60, command: 60, intellect: 60, politics: 60, charm: 60 };
      player.traits = [];
      player.treasures = [];
      player.equippedWeaponId = "test_wpn_martial";
      player.equippedArmorId = "test_arm_command";
      player.equippedSteedId = "test_steed_charm";

      player.equipmentMastery = { weapon: 1, armor: 2, steed: 3 };
      const bonus = getEquipmentMasteryBonus(state, player);
      expect(bonus.martial).toBe(2);
      expect(bonus.command).toBe(5);
      expect(bonus.charm).toBe(9);

      const eff = getEffectiveStats(state, player);
      expect(eff.martial).toBe(60 + 7 + 4 + 2);
      expect(eff.command).toBe(60 + 3 + 6 + 4 + 5);
      expect(eff.charm).toBe(60 + 5 + 9);

      // Unequipped slot grants zero mastery bonus
      player.equippedSteedId = undefined;
      const bonusNoSteed = getEquipmentMasteryBonus(state, player);
      expect(bonusNoSteed.charm).toBeUndefined();
    });

    it("reads steed travel speed, Six Arts XP thresholds, and training gain curve from BalanceConfig", () => {
      const state = createWorldFromPack(BUNDLE, { scenarioId: "epic_crack", seed: 4103 });
      const player = state.characters[state.playerCharId]!;
      const t2Steed = Object.values(state.items).find((i) => i.kind === "steed" && i.tier === 2);
      expect(t2Steed).toBeTruthy();
      player.equippedSteedId = t2Steed!.id;
      expect(getTravelSpeedMultiplier(state, player)).toBe(1.2);
      expect(getArtNextLevelXp(1, state)).toBe(100);
      expect(getArtNextLevelXp(2, state)).toBe(150);
      expect(getArtNextLevelXp(3, state)).toBe(220);
      expect(getArtNextLevelXp(4, state)).toBe(300);

      expect(getTrainingStatGainChance(70, state)).toBe(1);
      expect(getTrainingStatGainChance(85, state)).toBeCloseTo(0.52, 6);
      expect(getTrainingStatGainChance(100, state)).toBe(0);

      const overriddenSpeed = withBalanceOverride(
        { progression: { steedSpeedBase: 1.1, steedSpeedPerTier: 0.1 } },
        () => getTravelSpeedMultiplier(state, player)
      );
      expect(overriddenSpeed).toBe(1.3);
    });
  });

  describe("economyLedger.ts stock-flow & loadout power audit", () => {
    it("computes accurate monthly ledger snapshots for R0/R1 (0 retainer) vs R2+ (retainer active)", () => {
      const state = createWorldFromPack(BUNDLE, { scenarioId: "epic_crack", seed: 4104 });
      const player = state.characters[state.playerCharId]!;
      player.rank = 1;
      player.wealth = 2000;

      const r1Ledger = computeMonthlyEconomyLedger(state, player.id);
      expect(r1Ledger.stage).toBe("early");
      expect(r1Ledger.outflows.some((o) => o.key === "retainer_upkeep")).toBe(false);
      expect(r1Ledger.personalSoftCapHeadroom).toBe(
        DEFAULT_BALANCE_CONFIG.economy.macro.softPersonalWealthCap - 2000
      );
      expect(r1Ledger.maxConcurrentCaravans).toBe(1);
      expect(r1Ledger.locationSummary).not.toBeNull();

      player.rank = 3;
      const r3Ledger = computeMonthlyEconomyLedger(state, player.id);
      const retainerLine = r3Ledger.outflows.find((o) => o.key === "retainer_upkeep");
      expect(retainerLine?.amount).toBe(175);
      expect(r3Ledger.maxConcurrentCaravans).toBe(2);
      expect(r3Ledger.netMonthly).toBe(r3Ledger.totalInflow - r3Ledger.totalOutflow);
    });

    it("computes loadout EP10/FEP audit and temper previews cleanly", () => {
      const state = createWorldFromPack(BUNDLE, { scenarioId: "epic_crack", seed: 4105 });
      const player = state.characters[state.playerCharId]!;
      const weapon = Object.values(state.items).find((i) => i.kind === "weapon" && i.tier === 2)!;
      const armor = Object.values(state.items).find((i) => i.kind === "armor" && i.tier === 2)!;
      const treasures = Object.values(state.items).filter((i) => i.kind === "treasure");

      player.equippedWeaponId = weapon.id;
      player.equippedArmorId = armor.id;
      player.equippedSteedId = undefined;
      player.equipmentMastery = { weapon: 2, armor: 3 };
      player.treasures = treasures.map((tr) => tr.id);

      const audit = computeLoadoutPowerAudit(state, player.id);
      expect(audit.equippedSlots.weapon?.itemId).toBe(weapon.id);
      expect(audit.equippedSlots.weapon?.temperPreview?.currentStar).toBe(2);
      expect(audit.equippedSlots.weapon?.temperPreview?.nextStar).toBe(3);
      expect(audit.equippedSlots.weapon?.temperPreview?.nextCost).toBe(4400);
      expect(audit.equippedSlots.weapon?.temperPreview?.deltaBonus).toBe(4);

      expect(audit.equippedSlots.armor?.temperPreview?.currentStar).toBe(3);
      expect(audit.equippedSlots.armor?.temperPreview?.nextStar).toBeNull();
      expect(audit.equippedSlots.armor?.temperPreview?.nextCost).toBeNull();

      expect(audit.activeTreasures).toHaveLength(2);
      expect(audit.inactiveTreasures).toHaveLength(Math.max(0, treasures.length - 2));
      expect(audit.totalMasteryAttrBonus).toBe(5 + 9);
      expect(audit.totalTemperSilverInvested).toBe(850 + 2200 + 850 + 2200 + 4400);
      expect(audit.totalTemperSilverInvested + audit.remainingTemperSilverCap).toBe(
        (850 + 2200 + 4400) * 3
      );
      expect(
        evaluateItemFormulaEquivalent(weapon, 2)
      ).toBeGreaterThan(evaluateItemFormulaEquivalent(weapon, 0));
    });
  });

  describe("v0.34 golden save backwards compatibility", () => {
    it("loads tests/sim/fixtures/v034_golden_save.json with exact checksum da871a06 and runs Wave-0 helpers cleanly", () => {
      const raw = fs.readFileSync(GOLDEN_V034_SAVE_PATH, "utf8");
      const parsed = deserializeSave(raw);
      expect(parsed.checksum).toBe("da871a06");

      // Ensure pack catalog is registered for restoreWorldFromSave
      createWorldFromPack(BUNDLE, { scenarioId: "epic_crack", seed: 1 });
      const restored = restoreWorldFromSave(parsed);
      const player = restored.characters[restored.playerCharId]!;
      expect(player.equipmentMastery).toBeUndefined();

      const effStats = getEffectiveStats(restored, player);
      expect(effStats.martial).toBeGreaterThan(0);

      const ledger = computeMonthlyEconomyLedger(restored, player.id);
      expect(Number.isFinite(ledger.netMonthly)).toBe(true);
      expect(ledger.sideMerit.used).toBe(0);

      const audit = computeLoadoutPowerAudit(restored, player.id);
      expect(audit.totalMasteryAttrBonus).toBe(0);
      expect(audit.totalTemperSilverInvested).toBe(0);
    });
  });
});
