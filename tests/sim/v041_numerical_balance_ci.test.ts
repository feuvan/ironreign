import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  renderBalanceReportMarkdown,
  renderCombatMatrixSvg,
  renderEconomy60MSvg,
  renderGrowthAndDiminishingSvg,
  renderMacroInflationAndGiniSvg,
  writeBalanceReportArtifacts,
} from "../../scripts/balance/reportGenerator";
import {
  evaluateBalanceChecks,
  loadCorePackBundle,
  runBalanceSuite,
  runGate1ItemPareto,
  runGate2CombatMonteCarlo,
  runGate3EconomyAndMacro,
} from "../../scripts/balance/suiteRunner";
import { getBalanceConfig, withBalanceOverride } from "../../src/sim/balanceConfig";

const ROOT = path.resolve(__dirname, "../..");

/**
 * Lightweight strict XML well-formedness checker for generated standalone SVGs:
 * verifies prolog, balanced tag stack, no unescaped bare '&', and no NaN/undefined tokens.
 */
function assertValidSvgXml(svg: string, name: string): void {
  expect(svg.startsWith('<?xml version="1.0" encoding="UTF-8"?>'), `${name} XML prolog`).toBe(true);
  expect(svg, `${name} svg namespace`).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
  expect(svg.trim().endsWith("</svg>"), `${name} closing </svg>`).toBe(true);
  expect(svg, `${name} zero NaN`).not.toMatch(/\bNaN\b/);
  expect(svg, `${name} zero undefined`).not.toMatch(/\bundefined\b/);
  expect(svg, `${name} zero Infinity`).not.toMatch(/\bInfinity\b/);

  // Ensure every '&' is part of a valid XML entity
  const bareAmp = svg.match(/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;)/g);
  expect(bareAmp, `${name} unescaped ampersand`).toBeNull();

  // Strip XML declaration and verify balanced element tag stack
  const body = svg.replace(/^<\?xml[^>]*\?>\s*/, "");
  const tagRe = /<\/?([A-Za-z_][\w:.-]*)(?:\s+[^<>]*?)?\s*(\/?)>/g;
  const stack: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(body)) !== null) {
    const full = match[0];
    const tagName = match[1]!;
    const selfClosing = match[2] === "/";
    if (full.startsWith("</")) {
      const popped = stack.pop();
      expect(popped, `${name} mismatched closing tag </${tagName}>`).toBe(tagName);
    } else if (!selfClosing) {
      stack.push(tagName);
    }
  }
  expect(stack, `${name} unclosed XML tags`).toEqual([]);
}

describe("v0.41.0 Wave-2B: Headless Numerical Balance CI Suite, Negative Override Detection & SVG Reports", () => {
  const bundle = loadCorePackBundle(ROOT);

  it("passes all automated balance gates cleanly under real src/sim/ modules well below the 12s budget", () => {
    const result = runBalanceSuite({
      rootDir: ROOT,
      combatScale: 1.0,
      economyMonths: 60,
    });

    expect(result.durationMs).toBeLessThan(12_000);
    expect(result.checks.length).toBeGreaterThanOrEqual(20);
    expect(result.failures).toEqual([]);
    expect(result.passed).toBe(true);

    // Gate 1 core invariants
    expect(result.itemPareto.totalItems).toBe(52);
    expect(result.itemPareto.dominatedItems).toEqual([]);
    expect(result.itemPareto.maxSameTierCostPerFepDeviation).toBeLessThanOrEqual(0.18);
    expect(result.itemPareto.tierMonotonicityPassed).toBe(true);

    // Gate 2 core invariants
    expect(result.combatMonteCarlo.mirrorPlayerWinRate).toBeGreaterThanOrEqual(0.47);
    expect(result.combatMonteCarlo.mirrorPlayerWinRate).toBeLessThanOrEqual(0.53);
    expect(result.combatMonteCarlo.avgEqualTierDuelTtk).toBeGreaterThanOrEqual(4.5);
    expect(result.combatMonteCarlo.avgEqualTierDuelTtk).toBeLessThanOrEqual(7.5);
    expect(result.combatMonteCarlo.innerArtTierOrdered).toBe(true);
    expect(result.combatMonteCarlo.minMartialCardTriggerShare).toBeGreaterThanOrEqual(0.05);
    expect(result.combatMonteCarlo.halberdVsCavalryWinRate).toBeGreaterThanOrEqual(0.58);
    expect(result.combatMonteCarlo.splitStackDamageInflation3x).toBeLessThanOrEqual(0.08);
    expect(result.combatMonteCarlo.rhetoricScoutedWinRate).toBeGreaterThanOrEqual(0.74);

    // Gate 3 core invariants
    for (const track of ["court", "sect", "merchant", "outlaw"] as const) {
      const m = result.economy60M.tracks[track];
      expect(m.rank4Month).not.toBeNull();
      expect(m.rank4Month!).toBeGreaterThanOrEqual(14);
      expect(m.rank4Month!).toBeLessThanOrEqual(42);
      expect(m.lostCaravans).toBe(0);
    }
    expect(result.economy60M.greedyArbitrageBot.lostCaravans).toBe(0);
    expect(result.economy60M.greedyArbitrageBot.m12Wealth).toBeLessThanOrEqual(14_000);
    expect(result.economy60M.macroMoneySupplyMultiplier).toBeGreaterThanOrEqual(1.1);
    expect(result.economy60M.macroMoneySupplyMultiplier).toBeLessThanOrEqual(2.6);
    expect(result.economy60M.orgTreasuryGini).toBeGreaterThanOrEqual(0.22);
    expect(result.economy60M.orgTreasuryGini).toBeLessThanOrEqual(0.48);
    expect(result.economy60M.bankruptOrgCount).toBe(0);
    expect(result.economy60M.charWealthGini).toBeLessThanOrEqual(0.5);
  }, 20_000);

  it("precisely detects overpowered combat and economy parameter injections via withBalanceOverride with zero global leakage", () => {
    const cleanItems = runGate1ItemPareto(bundle);
    const cleanEco12 = runGate3EconomyAndMacro(bundle, { months: 12 });
    const baseStrikeScale = getBalanceConfig().duel.strikeAnchor.martialScale;
    const baseMaxCap = getBalanceConfig().economy.caravan.maxSellMultiplierCap;

    // 1. Negative injection A: broken duel TTK + broken split-stack power curve
    const pollutedCombat = withBalanceOverride(
      {
        duel: {
          strikeAnchor: {
            martialScale: 3.2,
            softCapKnee: 400,
          },
        },
        battle: {
          troopPowerExponent: 0.35,
          divisionOverstackPenaltyPerExtra: 0,
        },
      },
      () => runGate2CombatMonteCarlo(bundle, { scale: 0.3 })
    );
    const combatChecks = evaluateBalanceChecks(cleanItems, pollutedCombat, cleanEco12);
    const ttkCheck = combatChecks.find((c) => c.id === "g2_duel_ttk");
    const splitCheck = combatChecks.find((c) => c.id === "g2_split_stack_inflation");
    expect(ttkCheck?.passed).toBe(false);
    expect(splitCheck?.passed).toBe(false);

    // 2. Negative injection B: uncapped greedy merchant caravan arbitrage
    const pollutedEco = withBalanceOverride(
      {
        economy: {
          caravan: {
            maxConcurrentByRank: [6, 6, 6, 6, 6],
            escortFeeRate: 0,
            distanceFeePerHop: 0,
            marketTaxRate: 0,
            guildTitheRate: 0,
            sellMultiplierSoftCapKnee: 3.0,
            sellMultiplierPostKneeSlope: 1.0,
            maxSellMultiplierCap: 3.5,
            bulkSlippagePivotQty: 100,
          },
        },
      },
      () => runGate3EconomyAndMacro(bundle, { months: 12 })
    );
    const ecoChecks = evaluateBalanceChecks(cleanItems, pollutedCombat, pollutedEco);
    const greedyCheck = ecoChecks.find((c) => c.id === "g3_greedy_m12_wealth");
    expect(pollutedEco.greedyArbitrageBot.m12Wealth).toBeGreaterThan(14_000);
    expect(greedyCheck?.passed).toBe(false);

    // 3. Verify zero global config pollution after withBalanceOverride exits
    expect(getBalanceConfig().duel.strikeAnchor.martialScale).toBe(baseStrikeScale);
    expect(getBalanceConfig().economy.caravan.maxSellMultiplierCap).toBe(baseMaxCap);
  }, 20_000);

  it("generates four well-formed offline SVG charts, Markdown report, and JSON metrics without XML errors", () => {
    const result = runBalanceSuite({
      rootDir: ROOT,
      combatScale: 0.35,
      economyMonths: 24,
    });

    const svg01 = renderGrowthAndDiminishingSvg(result);
    const svg02 = renderCombatMatrixSvg(result);
    const svg03 = renderEconomy60MSvg(result);
    const svg04 = renderMacroInflationAndGiniSvg(result);
    const md = renderBalanceReportMarkdown(result);

    assertValidSvgXml(svg01, "01_growth_and_diminishing_curves.svg");
    assertValidSvgXml(svg02, "02_combat_winrate_matrix.svg");
    assertValidSvgXml(svg03, "03_economy_4track_60m_curves.svg");
    assertValidSvgXml(svg04, "04_macro_inflation_and_gini.svg");

    expect(svg01).toContain("<polyline");
    expect(svg02).toContain("Dead-Card Redline");
    expect(svg03).toContain("M12 Cap 14,000");
    expect(svg04).toContain("Min Healthy Reserve");
    expect(md).toContain("01_growth_and_diminishing_curves.svg");
    expect(md).toContain("04_macro_inflation_and_gini.svg");

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ironreign-balance-test-"));
    try {
      const artifacts = writeBalanceReportArtifacts(result, tmpDir);
      expect(artifacts.svgPaths.length).toBe(4);
      for (const p of artifacts.svgPaths) {
        expect(fs.existsSync(p)).toBe(true);
        expect(fs.statSync(p).size).toBeGreaterThan(2000);
      }
      expect(fs.existsSync(artifacts.markdownPath)).toBe(true);
      expect(fs.existsSync(artifacts.jsonPath)).toBe(true);
      const parsedJson = JSON.parse(fs.readFileSync(artifacts.jsonPath, "utf8")) as {
        checks: unknown[];
      };
      expect(parsedJson.checks.length).toBe(result.checks.length);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 20_000);

  it("wires balance:check and balance:report into package.json, ci.yml (upload-artifact@v7), and release.yml safely", () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(ROOT, "package.json"), "utf8")
    ) as { scripts: Record<string, string> };
    expect(pkg.scripts["balance:check"]).toBe(
      "node scripts/balance/run_balance_suite.mjs --mode=check"
    );
    expect(pkg.scripts["balance:report"]).toBe(
      "node scripts/balance/run_balance_suite.mjs --mode=report"
    );

    const ciYml = fs.readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8");
    expect(ciYml).toContain("npm run balance:report");
    expect(ciYml).toContain("actions/upload-artifact@v7");
    expect(ciYml).toContain("test-results/balance/");
    expect(ciYml).toContain("if: always()");

    const releaseYml = fs.readFileSync(
      path.join(ROOT, ".github/workflows/release.yml"),
      "utf8"
    );
    expect(releaseYml).toContain("npm run balance:check");
  });
});
