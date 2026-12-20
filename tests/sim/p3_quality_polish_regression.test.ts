import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { setLocale } from "../../src/i18n/core";
import { runMonthlyAiAndWorldEvolution, runMonthlyAiTick } from "../../src/sim/agentAi";
import {
  attackBattleUnit,
  previewBattleAttack,
  startBattle,
} from "../../src/sim/battle";
import {
  applyPackLocaleToWorldState,
  buildPackBundleFromRawFiles,
  cloneWorldState,
  createWorldFromPack,
  deriveLeaderBannerSymbol,
} from "../../src/sim/packLoader";
import { DeterministicRNG } from "../../src/sim/rng";
import { tavernDrink } from "../../src/sim/timeEngine";
import type { Character } from "../../src/sim/types";

const ROOT = path.resolve(__dirname, "../..");
const DAYIN_DIR = path.join(ROOT, "packs/dayin-core");

type Locale = "zh-CN" | "en" | "zh-TW" | "ja";

function loadDayinRawFiles(): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (dir: string, prefix = "") => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(abs, rel);
      } else if (ent.isFile() && ent.name.endsWith(".json") && !ent.name.startsWith("__")) {
        files[rel] = fs.readFileSync(abs, "utf8");
      }
    }
  };
  walk(DAYIN_DIR);
  return files;
}

const RAW_FILES = loadDayinRawFiles();
const BUNDLE = buildPackBundleFromRawFiles(RAW_FILES);

function makeWorld(seed = 20261228, locale: Locale = "zh-CN", scenarioId = "epic_crack") {
  setLocale(locale);
  return createWorldFromPack(BUNDLE, { scenarioId, seed, locale });
}

describe("P3 Engineering Cleanliness, Campaign Polish & CI Hardening Regression Suite (QA-036 ~ QA-039)", () => {
  // ---------------------------------------------------------------------------
  // QA-036: Generational Hero Rumors, "Lu" Romanization & Live NPC Re-localization
  // ---------------------------------------------------------------------------
  it("QA-036 (1): rising-generation Rank-4 / high-fame NPCs earn isCore=true and Tavern hero rumors remain available after all initial pack isCore characters pass away", () => {
    const state = makeWorld(36001, "en");
    const player = state.characters[state.playerCharId]!;

    // Simulate 35+ years later: all initial pack isCore heroes (except player) have died
    for (const ch of Object.values(state.characters)) {
      if (ch.id === player.id) continue;
      if (ch.isCore) {
        ch.alive = false;
        ch.health = 0;
      }
    }

    // Pick two non-core rising-generation NPCs: one Rank 4, one high-fame (fame >= 300)
    const nonCoreAlive = Object.values(state.characters)
      .filter((c) => c.alive && !c.isCore && c.id !== player.id)
      .sort((a, b) => a.id.localeCompare(b.id));
    expect(nonCoreAlive.length).toBeGreaterThanOrEqual(2);

    const risingRank4 = nonCoreAlive[0]!;
    const risingLegend = nonCoreAlive[1]!;
    risingRank4.age = 28;
    risingRank4.rank = 4;
    risingRank4.fame = 180;
    risingLegend.age = 30;
    risingLegend.rank = 2;
    risingLegend.fame = 320;

    // Run monthly evolution: rising legends must earn isCore = true while total alive isCore < 24
    runMonthlyAiTick(state, new DeterministicRNG(36001));
    expect(risingRank4.alive).toBe(true);
    expect(risingLegend.alive).toBe(true);
    expect(risingRank4.isCore).toBe(true);
    expect(risingLegend.isCore).toBe(true);

    // Even if every alive NPC temporarily has isCore = false, high-fame / Rank-4 figures still fuel Tavern hero rumors
    for (const ch of Object.values(state.characters)) {
      if (ch.id !== player.id) ch.isCore = false;
    }
    risingLegend.fame = 280;
    risingRank4.rank = 4;

    // Strip local specialty goods so tavernDrink deterministically takes the hero-rumor branch
    const playerLoc = state.locations[player.locationId]!;
    playerLoc.specialtyGoods = [];
    player.wealth = 500;
    delete state.vars.tavern_drink_day;

    const drinkRes = tavernDrink(state, new DeterministicRNG(36002));
    expect(drinkRes.ok).toBe(true);
    expect(drinkRes.rumor).not.toBeNull();
    expect(drinkRes.rumor).toContain("MAR ");
  });

  it("QA-036 (2): en/sim.json surname pool uses standard romanization 'Lu' instead of 'Lv' while keeping 4-locale surname pool parity", () => {
    const readSurnames = (loc: Locale): string[] => {
      const p = path.join(ROOT, `src/i18n/locales/${loc}/sim.json`);
      const parsed = JSON.parse(fs.readFileSync(p, "utf8")) as {
        agentAi: { nameSurnames: string };
      };
      return parsed.agentAi.nameSurnames
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    };

    const enSurnames = readSurnames("en");
    const zhCnSurnames = readSurnames("zh-CN");
    const zhTwSurnames = readSurnames("zh-TW");
    const jaSurnames = readSurnames("ja");

    expect(enSurnames).toContain("Lu");
    expect(enSurnames).not.toContain("Lv");
    expect(enSurnames.length).toBe(zhCnSurnames.length);
    expect(zhTwSurnames.length).toBe(zhCnSurnames.length);
    expect(jaSurnames.length).toBe(zhCnSurnames.length);
  });

  it("QA-036 (3): procedural NPCs spawned during monthly evolution store generatedNameIndices and dynamically re-localize name + leader bannerSymbol across zh-CN, zh-TW, ja, and en", () => {
    const state = makeWorld(36003, "zh-CN");
    const rosterIds = new Set(BUNDLE.roster.characters.map((c) => c.id));

    // Reduce alive population below MIN_ALIVE_NPCS (110) so monthly evolution spawns procedural char_gen_* NPCs
    const expendable = Object.values(state.characters)
      .filter((c) => c.alive && c.id !== state.playerCharId && !c.isCore)
      .sort((a, b) => a.id.localeCompare(b.id));
    let aliveCount = Object.values(state.characters).filter((c) => c.alive).length;
    for (const ch of expendable) {
      if (aliveCount <= 92) break;
      ch.alive = false;
      ch.health = 0;
      aliveCount -= 1;
    }

    const preIds = new Set(Object.keys(state.characters));
    runMonthlyAiAndWorldEvolution(state, new DeterministicRNG(36003));

    const spawned = Object.values(state.characters).filter(
      (c) => !preIds.has(c.id) && !rosterIds.has(c.id) && c.alive
    );
    expect(spawned.length).toBeGreaterThan(0);

    const procLeader = spawned[0]! as Character & {
      generatedNameIndices?: { surnameIdx: number; givenIdx: number };
    };
    expect(procLeader.generatedNameIndices).toBeDefined();
    expect(typeof procLeader.generatedNameIndices?.surnameIdx).toBe("number");
    expect(typeof procLeader.generatedNameIndices?.givenIdx).toBe("number");

    // Promote procedural NPC to lead an organization so org.bannerSymbol must also track locale switches
    const org = Object.values(state.organizations).sort((a, b) => a.id.localeCompare(b.id))[0]!;
    org.leaderId = procLeader.id;
    procLeader.orgId = org.id;
    procLeader.rank = 4;
    const zhCnNameInitial = procLeader.name;
    org.bannerSymbol = deriveLeaderBannerSymbol(state, procLeader) ?? org.bannerSymbol;
    const zhCnBannerInitial = org.bannerSymbol;
    expect(/\p{Script=Han}/u.test(zhCnNameInitial)).toBe(true);
    expect(/\p{Script=Han}/u.test(zhCnBannerInitial)).toBe(true);

    // Switch to English -> Latin romanized name with space, and Latin monogram bannerSymbol
    setLocale("en");
    applyPackLocaleToWorldState(state, BUNDLE, "en");
    const enName = procLeader.name;
    expect(/\p{Script=Han}/u.test(enName)).toBe(false);
    expect(/^[A-Za-z]+ [A-Za-z]+$/.test(enName)).toBe(true);
    expect(/\p{Script=Han}/u.test(org.bannerSymbol)).toBe(false);
    expect(/^[A-Z]{1,3}$/.test(org.bannerSymbol)).toBe(true);

    // Switch to Japanese -> CJK characters without Latin letters
    setLocale("ja");
    applyPackLocaleToWorldState(state, BUNDLE, "ja");
    expect(/\p{Script=Han}/u.test(procLeader.name)).toBe(true);
    expect(/[A-Za-z]/.test(procLeader.name)).toBe(false);
    expect(/\p{Script=Han}/u.test(org.bannerSymbol)).toBe(true);

    // Switch to Traditional Chinese -> CJK characters without Latin letters
    setLocale("zh-TW");
    applyPackLocaleToWorldState(state, BUNDLE, "zh-TW");
    expect(/\p{Script=Han}/u.test(procLeader.name)).toBe(true);
    expect(/[A-Za-z]/.test(procLeader.name)).toBe(false);
    expect(/\p{Script=Han}/u.test(org.bannerSymbol)).toBe(true);

    // Round-trip back to Simplified Chinese -> exact original procedural name & bannerSymbol restored
    setLocale("zh-CN");
    applyPackLocaleToWorldState(state, BUNDLE, "zh-CN");
    expect(procLeader.name).toBe(zhCnNameInitial);
    expect(org.bannerSymbol).toBe(zhCnBannerInitial);
  });

  // ---------------------------------------------------------------------------
  // QA-037: Melee Counterattack Post-Roll Survival & Mid-Duel Quick-Save Guard
  // ---------------------------------------------------------------------------
  it("QA-037: attackBattleUnit triggers defender melee counterattack iff actual post-roll defender.troops > 0", () => {
    const base = makeWorld(37001, "en");
    const orgIds = Object.keys(base.organizations).sort();
    const locId = Object.keys(base.locations).sort()[0]!;

    startBattle(
      base,
      {
        locationId: locId,
        attackerOrgId: orgIds[0]!,
        defenderOrgId: orgIds[1]!,
        isSiege: false,
      },
      null,
      new DeterministicRNG(37001)
    );

    const battle = base.pendingBattle!;
    expect(battle).toBeDefined();
    const atkUnit = battle.units.find((u) => u.team === "attacker")!;
    const defUnit = battle.units.find((u) => u.team === "defender")!;

    // Place two melee sword_shield divisions adjacent on open plain terrain
    atkUnit.troopType = "sword_shield";
    defUnit.troopType = "sword_shield";
    atkUnit.x = 5;
    atkUnit.y = 4;
    defUnit.x = 6;
    defUnit.y = 4;
    battle.grid[4]![5]!.terrain = "plain";
    battle.grid[4]![5]!.elevation = 0;
    battle.grid[4]![6]!.terrain = "plain";
    battle.grid[4]![6]!.elevation = 0;
    atkUnit.troops = 500;
    atkUnit.maxTroops = 500;
    atkUnit.acted = false;
    atkUnit.hidden = false;
    atkUnit.ambushReady = false;
    defUnit.maxTroops = 500;
    defUnit.troops = 500;
    defUnit.confusedTurns = 0;
    defUnit.scalingWall = false;
    defUnit.hidden = false;

    const preview = previewBattleAttack(base, atkUnit.id, defUnit.x, defUnit.y);
    expect(preview).not.toBeNull();
    const expectedDmg = preview!.expectedLoss;
    expect(expectedDmg).toBeGreaterThan(30);

    // Find deterministic low-roll (variance ~0.92..0.94) and high-roll (variance ~1.065..1.08) seeds
    let lowRollSeed = -1;
    let highRollSeed = -1;
    for (let s = 1; s <= 500; s++) {
      const r = new DeterministicRNG(s).next();
      if (lowRollSeed < 0 && r < 0.12) lowRollSeed = s;
      if (highRollSeed < 0 && r > 0.92) highRollSeed = s;
      if (lowRollSeed > 0 && highRollSeed > 0) break;
    }
    expect(lowRollSeed).toBeGreaterThan(0);
    expect(highRollSeed).toBeGreaterThan(0);

    // Case A: Pre-variance expectedDmg >= defender.troops, BUT low-variance roll leaves defender alive -> MUST counterattack!
    const lowState = cloneWorldState(base);
    const lowBattle = lowState.pendingBattle!;
    const lowAtk = lowBattle.units.find((u) => u.id === atkUnit.id)!;
    const lowDef = lowBattle.units.find((u) => u.id === defUnit.id)!;
    lowDef.troops = expectedDmg; // pre-variance survivingTroops === 0!
    const atkBeforeLow = lowAtk.troops;

    const resLow = attackBattleUnit(
      lowState,
      lowAtk.id,
      lowDef.x,
      lowDef.y,
      new DeterministicRNG(lowRollSeed)
    );
    expect(resLow.ok).toBe(true);
    expect(lowDef.troops).toBeGreaterThan(0);
    expect(lowDef.alive).toBe(true);
    expect(lowAtk.troops).toBeLessThan(atkBeforeLow);

    // Case B: Pre-variance expectedDmg < defender.troops, BUT high-variance roll wipes defender to 0 -> MUST NOT counterattack!
    const highState = cloneWorldState(base);
    const highBattle = highState.pendingBattle!;
    const highAtk = highBattle.units.find((u) => u.id === atkUnit.id)!;
    const highDef = highBattle.units.find((u) => u.id === defUnit.id)!;
    highDef.troops = expectedDmg + 1; // pre-variance survivingTroops === 1 > 0, but +7% roll wipes it!
    const atkBeforeHigh = highAtk.troops;

    const resHigh = attackBattleUnit(
      highState,
      highAtk.id,
      highDef.x,
      highDef.y,
      new DeterministicRNG(highRollSeed)
    );
    expect(resHigh.ok).toBe(true);
    expect(highDef.troops).toBe(0);
    expect(highDef.alive).toBe(false);
    expect(highAtk.troops).toBe(atkBeforeHigh);
  });

  it("QA-037 (UI): quick-save blocks mid-duel / mid-debate seed peeking across all 4 locales", () => {
    const appSrc = fs.readFileSync(path.join(ROOT, "src/ui/App.tsx"), "utf8");
    const quickSaveIdx = appSrc.indexOf("handleQuickSave");
    expect(quickSaveIdx).toBeGreaterThan(-1);
    const quickSaveSlice = appSrc.slice(quickSaveIdx, quickSaveIdx + 1200);
    expect(quickSaveSlice).toContain("pendingDuel");
    expect(quickSaveSlice).toContain("pendingDebate");
    expect(quickSaveSlice).toContain("quickSaveBlockedInDuel");

    for (const loc of ["zh-CN", "zh-TW", "ja", "en"] as const) {
      const common = JSON.parse(
        fs.readFileSync(path.join(ROOT, `src/i18n/locales/${loc}/common.json`), "utf8")
      ) as { safeguard?: { quickSaveBlockedInDuel?: string } };
      expect(typeof common.safeguard?.quickSaveBlockedInDuel).toBe("string");
      expect(common.safeguard!.quickSaveBlockedInDuel!.trim().length).toBeGreaterThan(4);
    }
  });

  // ---------------------------------------------------------------------------
  // QA-038: CI/Release Command-Injection Hardening, Smoke Gate & Repo Hygiene
  // ---------------------------------------------------------------------------
  it("QA-038 (1): release.yml has zero direct workflow-input script interpolations in run blocks and runs IRONREIGN_SMOKE_TEST=1", () => {
    const releaseYml = fs.readFileSync(
      path.join(ROOT, ".github/workflows/release.yml"),
      "utf8"
    );
    expect(releaseYml).toContain("IRONREIGN_SMOKE_TEST=1");

    // Extract every `run:` scalar / block in release.yml and ensure zero `${{ inputs.` or `${{ github.event.inputs.` inside shell scripts
    const lines = releaseYml.split(/\r?\n/);
    let inRunBlock = false;
    let runIndent = 0;
    const offendingLines: string[] = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;

      const indent = line.match(/^(\s*)/)?.[1]?.length ?? 0;
      if (inRunBlock) {
        if (indent <= runIndent) {
          inRunBlock = false;
        } else {
          if (/\$\{\{\s*(inputs\.|github\.event\.inputs\.)/.test(line)) {
            offendingLines.push(`L${i + 1}: ${trimmed}`);
          }
          continue;
        }
      }

      const runMatch = /^(\s*(?:-\s+)?)run:\s*(.*)$/.exec(line);
      if (runMatch) {
        const prefix = runMatch[1]!;
        const inlineRest = runMatch[2]!.trim();
        // Key indentation of `run:` itself (accounting for `- run:`)
        runIndent = prefix.replace(/-\s+$/, "  ").length;
        if (inlineRest === "|" || inlineRest === "|-" || inlineRest === ">" || inlineRest === ">-") {
          inRunBlock = true;
        } else if (/\$\{\{\s*(inputs\.|github\.event\.inputs\.)/.test(inlineRest)) {
          offendingLines.push(`L${i + 1}: ${trimmed}`);
        }
      }
    }

    expect(offendingLines).toEqual([]);
  });

  it("QA-038 (2): deploy-pages.yml runs Playwright E2E gate before deploying Pages", () => {
    const deployPagesYml = fs.readFileSync(
      path.join(ROOT, ".github/workflows/deploy-pages.yml"),
      "utf8"
    );
    expect(deployPagesYml).toContain("playwright test");
  });

  it("QA-038 (3): public/audio/.DS_Store is removed and .gitignore ignores .DS_Store", () => {
    expect(fs.existsSync(path.join(ROOT, "public/audio/.DS_Store"))).toBe(false);
    const gitignore = fs.readFileSync(path.join(ROOT, ".gitignore"), "utf8");
    const patterns = gitignore
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"));
    expect(patterns.some((p) => p === ".DS_Store" || p === "**/.DS_Store")).toBe(true);
  });

  // ---------------------------------------------------------------------------
  // QA-039: Monolith Modularization, Dead Prop Removal & Offline Font Attribution
  // ---------------------------------------------------------------------------
  it("QA-039 (1): CityScrollView.tsx (< 1,600 lines) and BattleView.tsx (< 1,900 lines) are cleanly modularized into city/ and battle/", () => {
    const cityScrollLines = fs
      .readFileSync(path.join(ROOT, "src/ui/components/CityScrollView.tsx"), "utf8")
      .split(/\r?\n/).length;
    const battleViewLines = fs
      .readFileSync(path.join(ROOT, "src/ui/components/BattleView.tsx"), "utf8")
      .split(/\r?\n/).length;

    expect(cityScrollLines).toBeLessThan(1600);
    expect(battleViewLines).toBeLessThan(1900);

    const cityDir = path.join(ROOT, "src/ui/components/city");
    const battleDir = path.join(ROOT, "src/ui/components/battle");
    expect(fs.existsSync(cityDir)).toBe(true);
    expect(fs.existsSync(battleDir)).toBe(true);

    const cityModules = fs
      .readdirSync(cityDir)
      .filter((f) => f.endsWith(".tsx") || f.endsWith(".ts"));
    const battleModules = fs
      .readdirSync(battleDir)
      .filter((f) => f.endsWith(".tsx") || f.endsWith(".ts"));

    expect(cityModules.length).toBeGreaterThanOrEqual(3);
    expect(battleModules.length).toBeGreaterThanOrEqual(2);
  });

  it("QA-039 (2): MapHUD.tsx, CityScrollView.tsx, and App.tsx have zero _onAdvanceOneDay dead prop references", () => {
    const mapHudSrc = fs.readFileSync(
      path.join(ROOT, "src/ui/components/MapHUD.tsx"),
      "utf8"
    );
    const cityScrollSrc = fs.readFileSync(
      path.join(ROOT, "src/ui/components/CityScrollView.tsx"),
      "utf8"
    );
    const appSrc = fs.readFileSync(path.join(ROOT, "src/ui/App.tsx"), "utf8");
    expect(mapHudSrc).not.toContain("_onAdvanceOneDay");
    expect(mapHudSrc).not.toContain("onAdvanceOneDay");
    expect(cityScrollSrc).not.toContain("_onAdvanceOneDay");
    expect(cityScrollSrc).not.toContain("onAdvanceOneDay");
    expect(appSrc).not.toContain("_onAdvanceOneDay");
  });

  it("QA-039 (3): en/common.json contains zero 'Playfair Display' references and SaveLoadModal.tsx cancels active confirmation on Escape before closing", () => {
    const enCommon = fs.readFileSync(
      path.join(ROOT, "src/i18n/locales/en/common.json"),
      "utf8"
    );
    expect(enCommon).not.toContain("Playfair Display");

    const saveLoadSrc = fs.readFileSync(
      path.join(ROOT, "src/ui/components/SaveLoadModal.tsx"),
      "utf8"
    );
    expect(saveLoadSrc).toContain("confirmOverwriteSlot");
    expect(saveLoadSrc).toContain("confirmDeleteSlot");
    expect(saveLoadSrc).toContain("Escape");
  });
});
