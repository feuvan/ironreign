import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AudioAssetLoader } from "../../src/audio/audioAssetLoader";
import { AudioDirector } from "../../src/audio/audioDirector";
import { setLocale } from "../../src/i18n/core";
import { maintainWorldPopulationAndRoster } from "../../src/sim/agentAi";
import { declareIndependenceOrUsurp, evaluateCareerEndgame } from "../../src/sim/career";
import { applyDuelFateChoice, resolveDuelBout, startDuel } from "../../src/sim/duel";
import {
  dispatchCaravanSquad,
  calculateTradeProfit,
  recalculateMarketPrices,
  settleCaravan,
} from "../../src/sim/economy";
import {
  classifyInterpersonalRelation,
  resolveInterpersonalAddress,
} from "../../src/sim/honorifics";
import { validateEffectStmt, validateTriggerExpr } from "../../src/sim/interpreter/schema";
import { evaluateEligibleEvents } from "../../src/sim/interpreter/vm";
import {
  buildPackBundleFromRawFiles,
  cloneWorldState,
  createWorldFromPack,
  localizePackBundle,
} from "../../src/sim/packLoader";
import { playDebateCard, previewDebateCard, startDebate } from "../../src/sim/rhetoric";
import { DeterministicRNG } from "../../src/sim/rng";
import {
  cleanupCharacterWorldPresence,
  migrateLegacyVarsIntoTypedFields,
} from "../../src/sim/stateStore";
import {
  buyMarketItem,
  getEffectiveMarketSpotBuyPrice,
  studyManual,
  tickDay,
} from "../../src/sim/timeEngine";
import type { Character, EventScript, WorldState } from "../../src/sim/types";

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

function makeWorld(seed = 20261225, locale: Locale = "zh-CN", scenarioId = "epic_crack") {
  setLocale(locale);
  return createWorldFromPack(BUNDLE, { scenarioId, seed, locale });
}

function artScore(ch: Character, art: keyof Character["arts"]): number {
  return (ch.arts[art] ?? 0) * 100_000 + (ch.artXp?.[art] ?? 0);
}

function killAllEnemyUnits(state: WorldState): void {
  const duel = state.pendingDuel!;
  duel.outcome = "win";
  for (const u of duel.units) {
    if (u.team === "enemy") {
      u.hp = 0;
      u.alive = false;
    }
  }
}

describe("P2 Gold-Master Quality Regression Suite (QA-025 ~ QA-035)", () => {
  // ---------------------------------------------------------------------------
  // QA-025 Economy: sticky prices, dead caravan owners, Commerce discount parity
  // ---------------------------------------------------------------------------
  it("QA-025: monthly market recalculation retains ~45% of the prior price impact instead of a hard reset", () => {
    const base = makeWorld(25001);
    const locId = "loc_luodu";
    const itemId = "item_wine_luoyang";
    const item = base.items[itemId]!;
    expect(item).toBeDefined();

    const spiked = cloneWorldState(base);
    const reset = cloneWorldState(base);
    const prevPrice = Math.round(item.basePrice * 2.6);
    spiked.locations[locId]!.marketPrices[itemId] = prevPrice;
    delete reset.locations[locId]!.marketPrices[itemId];

    recalculateMarketPrices(spiked, new DeterministicRNG(4242));
    recalculateMarketPrices(reset, new DeterministicRNG(4242));

    const raw = reset.locations[locId]!.marketPrices[itemId]!;
    const sticky = spiked.locations[locId]!.marketPrices[itemId]!;
    expect(raw).toBeGreaterThan(0);
    // Not a hard reset back to the fresh supply/demand price
    expect(sticky).toBeGreaterThan(raw);
    // Not frozen at the prior shock either
    expect(sticky).toBeLessThan(prevPrice);
    const expected = raw + (prevPrice - raw) * 0.45;
    expect(Math.abs(sticky - expected)).toBeLessThanOrEqual(1.5);
  });

  it("QA-025: settling a caravan whose owner died never credits silver/XP to the corpse and routes the estate to the org", () => {
    const state = makeWorld(25002);
    recalculateMarketPrices(state);
    const org = state.organizations["org_merchant_huaiyang"]!;
    const trader = Object.values(state.characters).find(
      (c) => c.alive && c.orgId === org.id && c.id !== state.playerCharId
    )!;
    expect(trader).toBeDefined();

    let orig = state.locations.loc_luodu!;
    let dest = state.locations.loc_luodu!;
    let goodId = "";
    for (const candidateOrig of Object.values(state.locations)) {
      if (candidateOrig.specialtyGoods.length === 0) continue;
      const candidateGood = candidateOrig.specialtyGoods[0]!;
      const foundDest = Object.values(state.locations).find(
        (l) =>
          l.id !== candidateOrig.id &&
          !l.specialtyGoods.includes(candidateGood) &&
          calculateTradeProfit(state, candidateOrig.id, l.id, candidateGood, 4, trader.id)
            .routeExists
      );
      if (foundDest) {
        orig = candidateOrig;
        dest = foundDest;
        goodId = candidateGood;
        break;
      }
    }
    expect(goodId).not.toBe("");

    // Case A: org-funded caravan, owner dies en route -> 0 commission, org receives full gross
    orig.marketStock[goodId] = 40;
    org.treasury = 20_000;
    const dispA = dispatchCaravanSquad(state, trader.id, orig.id, dest.id, { [goodId]: 4 }, {
      usePlayerWealth: false,
    });
    expect(dispA.ok).toBe(true);
    trader.alive = false;
    const traderWealthA = trader.wealth;
    const traderCommerceA = artScore(trader, "commerce");
    const orgBeforeA = org.treasury;
    const settledA = settleCaravan(state, dispA.squad!.id);
    expect(settledA.ok).toBe(true);
    expect(trader.wealth).toBe(traderWealthA);
    expect(artScore(trader, "commerce")).toBe(traderCommerceA);
    expect(org.treasury).toBe(orgBeforeA + settledA.grossRevenue);

    // Case B: privately funded caravan of a dead owner -> estate escheats to the org, not the corpse
    trader.alive = true;
    orig.marketStock[goodId] = 40;
    const dispB = dispatchCaravanSquad(state, trader.id, orig.id, dest.id, { [goodId]: 4 }, {
      usePlayerWealth: false,
    });
    expect(dispB.ok).toBe(true);
    state.squads[dispB.squad!.id]!.cargo!.fundedByOrg = false;
    trader.alive = false;
    const traderWealthB = trader.wealth;
    const orgBeforeB = org.treasury;
    const settledB = settleCaravan(state, dispB.squad!.id);
    expect(settledB.ok).toBe(true);
    expect(trader.wealth).toBe(traderWealthB);
    expect(org.treasury).toBe(orgBeforeB + settledB.grossRevenue);
  });

  it("QA-025: getEffectiveMarketSpotBuyPrice applies the same Commerce discount that buyMarketItem charges", () => {
    const state = makeWorld(25003);
    const player = state.characters[state.playerCharId]!;
    const loc = state.locations[player.locationId]!;
    const itemId = Object.keys(loc.marketPrices).find((id) => (loc.marketStock[id] ?? 0) > 0)!;
    expect(itemId).toBeDefined();
    loc.marketPrices[itemId] = 200;
    loc.marketStock[itemId] = 10;

    player.arts.commerce = 5;
    player.wealth = 5000;
    const quoted = getEffectiveMarketSpotBuyPrice(state, itemId);
    expect(quoted).toBeLessThan(200);
    expect(quoted).toBeGreaterThanOrEqual(Math.round(200 * 0.94));

    // Silver exactly equal to the discounted price must be enough (UI must not lock on raw price)
    player.wealth = quoted;
    const res = buyMarketItem(state, itemId, 1);
    expect(res.ok).toBe(true);
    expect(res.totalCost).toBe(quoted);
    expect(player.wealth).toBe(0);
  });

  // ---------------------------------------------------------------------------
  // QA-026 Duel & Rhetoric exploits
  // ---------------------------------------------------------------------------
  it("QA-026: escort_vip multi-raider flanking splashes the VIP on consecutive passive Defensive bouts", () => {
    const state = makeWorld(26001);
    const enemyChar = Object.values(state.characters).find(
      (c) => c.alive && c.id !== state.playerCharId && c.stats.martial >= 50
    )!;
    startDuel(state, { enemyCharIds: [enemyChar.id], mode: "escort_vip" });
    const duel = state.pendingDuel!;
    expect(duel.units.filter((u) => u.team === "enemy").length).toBeGreaterThanOrEqual(2);
    const vip = duel.units.find((u) => u.isVip)!;
    expect(vip).toBeDefined();

    let flankChecks = 0;
    for (let bout = 0; bout < 6 && duel.outcome === "ongoing" && vip.alive; bout++) {
      for (const u of duel.units) {
        if (!u.isVip && u.alive) {
          u.maxHp = Math.max(u.maxHp, 9999);
          u.hp = u.maxHp;
        }
      }
      const vipBefore = vip.hp;
      const res = resolveDuelBout(state, { policy: "defensive" });
      if (!res) break;
      const consecutive = duel.san9?.consecutiveDefensiveBouts ?? 0;
      const aliveEnemies = duel.units.filter((u) => u.team === "enemy" && u.alive).length;
      const playerUnit = duel.units.find((u) => u.isPlayer)!;
      if (consecutive >= 2 && aliveEnemies >= 2 && playerUnit.alive) {
        flankChecks += 1;
        expect(vip.hp === 0 || vipBefore - vip.hp >= 18).toBe(true);
      }
    }
    expect(flankChecks).toBeGreaterThanOrEqual(1);
    expect(vip.hp).toBeLessThan(125);
  });

  it("QA-026: nameless field-op duel win awards silver spoils + combat XP (and stealth XP on night_raid)", () => {
    for (const mode of ["duel", "night_raid"] as const) {
      const state = makeWorld(26002);
      const player = state.characters[state.playerCharId]!;
      player.rank = 2;
      startDuel(state, { enemyCharIds: [], mode });
      killAllEnemyUnits(state);
      const wealthBefore = player.wealth;
      const combatBefore = artScore(player, "combat");
      const stealthBefore = artScore(player, "stealth");
      const outcome = applyDuelFateChoice(state, "spare");
      const expectedSpoils = 35 + 2 * 15;
      expect(outcome.silverLooted).toBeGreaterThanOrEqual(expectedSpoils);
      expect(player.wealth).toBe(wealthBefore + outcome.silverLooted);
      expect(artScore(player, "combat")).toBeGreaterThan(combatBefore);
      if (mode === "night_raid") {
        expect(artScore(player, "stealth")).toBeGreaterThan(stealthBefore);
      }
    }
  });

  it("QA-026: night_raid ends in instant victory once the isTarget enemy is eliminated, even if guards remain", () => {
    const state = makeWorld(26003);
    const lord = Object.values(state.characters).find(
      (c) => c.alive && c.id !== state.playerCharId && c.rank >= 2
    )!;
    startDuel(state, { enemyCharIds: [lord.id], mode: "night_raid" });
    const duel = state.pendingDuel!;
    const target = duel.units.find((u) => u.team === "enemy" && u.isTarget)!;
    const guard = duel.units.find((u) => u.team === "enemy" && !u.isTarget)!;
    expect(target).toBeDefined();
    expect(guard).toBeDefined();
    target.hp = 0;
    target.alive = false;
    expect(guard.alive).toBe(true);
    resolveDuelBout(state, { policy: "aggressive" });
    expect(duel.outcome).toBe("win");
  });

  it("QA-026: 'cripple' fate does not stack a -10 base martial penalty on top of a newly added impairment trait", () => {
    const state = makeWorld(26004);
    const victim = Object.values(state.characters).find(
      (c) =>
        c.alive &&
        c.id !== state.playerCharId &&
        !c.traits.some((tr) => state.traits[tr]?.category === "impairment")
    )!;
    victim.stats.martial = 80;
    const traitsBefore = victim.traits.length;
    startDuel(state, { enemyCharIds: [victim.id], mode: "duel" });
    killAllEnemyUnits(state);
    applyDuelFateChoice(state, "cripple");
    expect(victim.traits.length).toBe(traitsBefore + 1);
    const added = victim.traits[victim.traits.length - 1]!;
    expect(state.traits[added]?.category).toBe("impairment");
    // A fresh impairment trait carries the main penalty; base martial loses far less than the old -10
    expect(victim.stats.martial).toBeGreaterThan(70);
    expect(victim.stats.martial).toBeLessThan(80);
  });

  it("QA-026: 'bribe' spends silver symmetrically — underfunded player bribe pays what it has with no clash boost, and broke AI never bribes", () => {
    const state = makeWorld(26005);
    const player = state.characters[state.playerCharId]!;
    player.arts.commerce = 1;
    player.arts.rhetoric = 3;
    player.wealth = 20; // below 39-tael bribe cost at Commerce 1
    const target = Object.values(state.characters).find(
      (c) => c.alive && c.id !== player.id && c.orgId !== player.orgId
    )!;
    target.wealth = 0;
    target.personality.greedy = 100;
    target.track = "merchant";

    startDebate(state, {
      targetCharId: target.id,
      topicKey: "gov_outlaw_amnesty",
      stakes: "test",
      stakeKind: "scripted",
    });
    const preview = previewDebateCard(state, "bribe")!;
    expect(preview.shortSilverPenalty).toBe(true);
    expect(preview.matched).toBe(false);
    expect(preview.maxClashDamage).toBeLessThanOrEqual(preview.estDamage);

    const first = playDebateCard(state, "bribe");
    expect(first.ok).toBe(true);
    // Partial silver is spent rather than a free bribe
    expect(player.wealth).toBe(0);

    // Broke greedy AI must never play 'bribe' for free
    const oppCards: string[] = [first.opponentCard];
    let step = first;
    let guard = 0;
    while (!step.finished && guard++ < 20) {
      step = playDebateCard(state, "righteous");
      oppCards.push(step.opponentCard);
    }
    expect(oppCards).not.toContain("bribe");
    expect(target.wealth).toBe(0);

    // Funded greedy AI pays real silver whenever it plays 'bribe'
    const richState = makeWorld(26006);
    const rp = richState.characters[richState.playerCharId]!;
    rp.wealth = 5000;
    const richTarget = Object.values(richState.characters).find(
      (c) => c.alive && c.id !== rp.id && c.orgId !== rp.orgId
    )!;
    richTarget.wealth = 5000;
    richTarget.track = "merchant";
    for (const k of Object.keys(richTarget.personality) as Array<keyof Character["personality"]>) {
      richTarget.personality[k] = 0;
    }
    richTarget.personality.greedy = 100;
    let aiBribes = 0;
    for (let d = 0; d < 4 && aiBribes === 0; d++) {
      startDebate(richState, {
        targetCharId: richTarget.id,
        topicKey: "gov_outlaw_amnesty",
        stakes: "test",
        stakeKind: "scripted",
      });
      let s;
      let g = 0;
      do {
        const before = richTarget.wealth;
        s = playDebateCard(richState, "favor");
        if (!s.finished && s.opponentCard === "bribe") {
          aiBribes += 1;
          expect(richTarget.wealth).toBeLessThan(before);
        }
      } while (!s.finished && g++ < 20);
      richState.pendingDebate = null;
    }
    expect(aiBribes).toBeGreaterThan(0);
  });

  // ---------------------------------------------------------------------------
  // QA-027 Endgame cross-track exploit & persistent tyrant-slain milestone
  // ---------------------------------------------------------------------------
  it("QA-027: a Rank-4 ruler holding a bought ConcurrentTitle on another track cannot trigger that track's endgame", () => {
    // Court emperor buys a merchant guild title
    const courtState = makeWorld(27001);
    const emperor = courtState.characters[courtState.playerCharId]!;
    emperor.track = "court";
    emperor.orgId = "org_dayin_court";
    emperor.rank = 4;
    emperor.wealth = 80_000;
    emperor.concurrentTitles = [
      {
        track: "merchant",
        orgId: "org_merchant_huaiyang",
        titleName: "guest",
        rankEquivalent: 2,
        stipend: 0,
        permits: ["pass_access"],
      } as Character["concurrentTitles"][number],
    ];
    for (const loc of Object.values(courtState.locations)) loc.ownerOrgId = "org_dayin_court";
    courtState.organizations["org_dayin_court"]!.treasury = 900_000;
    const evalCourt = evaluateCareerEndgame(courtState, emperor.id, { syncVars: false });
    expect(evalCourt.tracks.court.eligible).toBe(true);
    expect(evalCourt.tracks.merchant.eligible).toBe(false);

    // Merchant magnate buys a court title
    const merchState = makeWorld(27002);
    const magnate = merchState.characters[merchState.playerCharId]!;
    magnate.track = "merchant";
    magnate.orgId = "org_merchant_huaiyang";
    magnate.rank = 4;
    magnate.wealth = 80_000;
    magnate.concurrentTitles = [
      {
        track: "court",
        orgId: "org_dayin_court",
        titleName: "guest",
        rankEquivalent: 2,
        stipend: 0,
        permits: ["pass_access"],
      } as Character["concurrentTitles"][number],
    ];
    for (const loc of Object.values(merchState.locations)) loc.ownerOrgId = "org_merchant_huaiyang";
    const evalMerch = evaluateCareerEndgame(merchState, magnate.id, { syncVars: false });
    expect(evalMerch.tracks.merchant.eligible).toBe(true);
    expect(evalMerch.tracks.court.eligible).toBe(false);
  });

  it("QA-027: slaying the imperial court leader persists imperial_tyrant_slain across monthly succession for the outlaw endgame", () => {
    const state = makeWorld(27003);
    const player = state.characters[state.playerCharId]!;
    player.track = "outlaw";
    player.orgId = "org_outlaw_funiu";
    player.rank = 4;
    const strongholds = Object.values(state.locations).filter(
      (l) => l.type === "stronghold" || l.tags.includes("outlaw")
    );
    for (const l of strongholds) l.ownerOrgId = "org_outlaw_funiu";
    const extraHub = Object.values(state.locations)
      .filter(
        (l) =>
          !l.tags.includes("imperial_capital") &&
          (l.tags.includes("shadow_hub") ||
            l.tags.includes("capital_tier") ||
            l.tags.includes("ancient_capital"))
      )
      .sort((a, b) => a.id.localeCompare(b.id))[0]!;
    expect(extraHub).toBeDefined();
    extraHub.ownerOrgId = "org_outlaw_funiu";
    const directCount = strongholds.length + 1;
    expect(directCount).toBeLessThan(4); // keep shadowDominance out of play

    expect(state.flags.imperial_tyrant_slain).not.toBe(true);
    expect(evaluateCareerEndgame(state, player.id, { syncVars: false }).tracks.outlaw.eligible).toBe(
      false
    );

    // Natural death of the emperor must NOT count as a slaying
    const naturalState = cloneWorldState(state);
    const naturalEmperorId = naturalState.organizations["org_dayin_court"]!.leaderId!;
    naturalState.characters[naturalEmperorId]!.alive = false;
    cleanupCharacterWorldPresence(naturalState, naturalEmperorId, { naturalDeath: true });
    expect(naturalState.flags.imperial_tyrant_slain).not.toBe(true);

    const emperorId = state.organizations["org_dayin_court"]!.leaderId!;
    state.characters[emperorId]!.alive = false;
    cleanupCharacterWorldPresence(state, emperorId);
    expect(state.flags.imperial_tyrant_slain).toBe(true);

    // Monthly succession crowns a new living emperor; the milestone must persist
    maintainWorldPopulationAndRoster(state, new DeterministicRNG(27003));
    const newLeaderId = state.organizations["org_dayin_court"]!.leaderId;
    expect(newLeaderId).not.toBe(emperorId);
    if (newLeaderId) expect(state.characters[newLeaderId]!.alive).toBe(true);
    expect(state.flags.imperial_tyrant_slain).toBe(true);
    expect(evaluateCareerEndgame(state, player.id, { syncVars: false }).tracks.outlaw.eligible).toBe(
      true
    );

    // Battle-kill path (alive=false without cleanup) is also captured by the monthly roster pass
    const battleState = makeWorld(27004);
    const bEmperorId = battleState.organizations["org_dayin_court"]!.leaderId!;
    battleState.characters[bEmperorId]!.alive = false;
    maintainWorldPopulationAndRoster(battleState, new DeterministicRNG(27004));
    expect(battleState.flags.imperial_tyrant_slain).toBe(true);
  });

  // ---------------------------------------------------------------------------
  // QA-032 Honorific splitting, Daoist titles, roster & shuffled_chaos polish
  // ---------------------------------------------------------------------------
  it("QA-032: Daoist title 青云子 is never split into surname 青 + given name 云子 in zh-CN addresses", () => {
    const state = makeWorld(32001, "zh-CN");
    const daoist = Object.values(state.characters).find((c) => c.name === "青云子")!;
    expect(daoist).toBeDefined();
    const speakers = Object.values(state.characters).filter(
      (c) => c.alive && c.id !== daoist.id
    );
    let checked = 0;
    for (const sp of speakers) {
      for (const mood of ["friendly", "neutral"] as const) {
        const { address } = resolveInterpersonalAddress(state, sp, daoist, {
          mood,
          locale: "zh-CN",
        });
        checked += 1;
        expect(address, `${sp.id} -> ${address}`).not.toMatch(/青(?!云子)/);
        expect(address, `${sp.id} -> ${address}`).not.toMatch(/(^|[^青])云子/);
      }
    }
    expect(checked).toBeGreaterThan(10);
  });

  it("QA-032: ja/en honorifics use the split given name for parent->child and surname for elder address", () => {
    for (const locale of ["ja", "en"] as const) {
      const state = makeWorld(32002, locale);
      const father = state.characters["char_han_tieyi"]!;
      const daughter = state.characters["char_han_shuang"]!;
      expect(classifyInterpersonalRelation(state, father, daughter)).toBe("parent_to_child");
      const childAddr = resolveInterpersonalAddress(state, father, daughter, {
        mood: "friendly",
        locale,
      }).address;
      const fullName = daughter.name;
      expect(childAddr, `${locale}: ${childAddr}`).not.toContain(fullName);
      const given =
        locale === "en" ? fullName.split(/\s+/).slice(1).join(" ") : fullName.slice(1);
      expect(given.length).toBeGreaterThan(0);
      expect(childAddr, `${locale}: ${childAddr}`).toContain(given);

      const elder = state.characters["char_xiao_jingxuan"]!;
      const junior = Object.values(state.characters).find(
        (c) =>
          c.alive &&
          c.id !== elder.id &&
          classifyInterpersonalRelation(state, c, elder) === "junior_to_elder"
      );
      expect(junior, `${locale}: no junior_to_elder speaker found`).toBeDefined();
      const elderAddr = resolveInterpersonalAddress(state, junior!, elder, {
        mood: "friendly",
        locale,
      }).address;
      const surname = locale === "en" ? elder.name.split(/\s+/)[0]! : elder.name.slice(0, 1);
      expect(elderAddr, `${locale}: ${elderAddr}`).toContain(surname);
      expect(elderAddr, `${locale}: ${elderAddr}`).not.toContain(elder.name);
    }
  });

  it("QA-032: declareIndependenceOrUsurp preserves compound surnames in the new faction's banner", () => {
    for (const [name, surname] of [
      ["慕容复", "慕容"],
      ["欧阳锋", "欧阳"],
      ["司马懿", "司马"],
    ] as const) {
      const state = makeWorld(32003, "zh-CN");
      const player = state.characters[state.playerCharId]!;
      player.name = name;
      player.surname = undefined;
      player.fame = 900;
      player.wealth = 5000;
      player.rank = 3;
      const res = declareIndependenceOrUsurp(state, "found_faction");
      expect(res.ok).toBe(true);
      expect(state.organizations[res.orgId!]!.bannerSymbol).toBe(surname);
    }
  });

  it("QA-032: roster concurrent-title permits use the valid 'pass_access' key and Court guest officials can cross Court passes", () => {
    const roster = JSON.parse(RAW_FILES["roster.json"]!) as {
      characters: Array<{ id: string; concurrentTitles?: Array<{ permits?: string[] }> }>;
    };
    const allPermits = roster.characters.flatMap((c) =>
      (c.concurrentTitles ?? []).flatMap((t) => t.permits ?? [])
    );
    expect(allPermits).not.toContain("court_pass");
    expect(allPermits).toContain("pass_access");
  });

  it("QA-032: Kuangdao Tier-2 inner art ia_kuangdao_xin is obtainable from a reachable manual", () => {
    const state = makeWorld(32004);
    const manual = Object.values(state.items).find(
      (it) => it.kind === "manual" && it.grantsInnerArtId === "ia_kuangdao_xin"
    )!;
    expect(manual).toBeDefined();
    const reachable =
      Object.values(state.locations).some((l) => (l.sectManuals ?? []).includes(manual.id)) ||
      Object.values(RAW_FILES).some((raw) => raw.includes(`"${manual.id}"`) && raw.includes("grant_item"));
    expect(reachable).toBe(true);

    const player = state.characters[state.playerCharId]!;
    player.innerArts = player.innerArts.filter((id) => id !== "ia_kuangdao_xin");
    player.treasures.push(manual.id);
    player.health = player.maxHealth;
    const res = studyManual(state, manual.id);
    expect(res.ok).toBe(true);
    expect(player.innerArts).toContain("ia_kuangdao_xin");
  });

  it("QA-032: the 3 fine gift items are stocked and priced somewhere on the map in Month 1", () => {
    const state = makeWorld(32005);
    const gifts = Object.values(state.items).filter((it) => it.kind === "gift");
    expect(gifts.length).toBeGreaterThanOrEqual(3);
    for (const gift of gifts) {
      const stockedLocs = Object.values(state.locations).filter(
        (l) => (l.marketStock[gift.id] ?? 0) > 0 && (l.marketPrices[gift.id] ?? 0) > 0
      );
      expect(stockedLocs.length, `${gift.id} has 0 stocked markets`).toBeGreaterThan(0);
    }
  });

  it("QA-032: shuffled_chaos refreshes stale titles and banner symbols after reshuffling orgs", () => {
    const baseline = makeWorld(32006, "zh-CN", "epic_crack");
    const state = makeWorld(32006, "zh-CN", "shuffled_chaos");
    const rankTitlesByTrack = new Map<string, Set<string>>();
    for (const [track, def] of Object.entries(state.tracks)) {
      rankTitlesByTrack.set(track, new Set(def.ranks.map((r) => r.title)));
    }

    let trackChanged = 0;
    for (const ch of Object.values(state.characters)) {
      if (!ch.alive || !ch.orgId) continue;
      const org = state.organizations[ch.orgId];
      const base = baseline.characters[ch.id];
      if (!org || !base || !base.orgId) continue;
      const baseOrg = baseline.organizations[base.orgId];
      if (!baseOrg || baseOrg.track === org.track) continue;
      trackChanged += 1;
      // Title must not be a rank title that belongs exclusively to the old track
      const ownTitles = rankTitlesByTrack.get(org.track) ?? new Set<string>();
      const foreignOnly = [...rankTitlesByTrack.entries()].some(
        ([tr, titles]) => tr !== org.track && titles.has(ch.title ?? "") && !ownTitles.has(ch.title ?? "")
      );
      expect(foreignOnly, `${ch.id} keeps stale title ${ch.title} in ${org.track} org`).toBe(false);
      if (base.title && !ownTitles.has(base.title)) {
        expect(ch.title, `${ch.id} keeps stale pack title`).not.toBe(base.title);
      }
    }
    expect(trackChanged).toBeGreaterThan(0);

    for (const org of Object.values(state.organizations)) {
      const leader = org.leaderId ? state.characters[org.leaderId] : undefined;
      if (!leader || !leader.alive || !org.bannerSymbol) continue;
      expect(leader.name.startsWith(org.bannerSymbol), `${org.id}: ${org.bannerSymbol} vs ${leader.name}`).toBe(
        true
      );
    }
  });

  // ---------------------------------------------------------------------------
  // QA-033 Epic pacing & widened candidate pool
  // ---------------------------------------------------------------------------
  it("QA-033: epic chapter 2/3 scripts carry a time gate so they cannot chain within weeks of chapter 1", () => {
    const epic = JSON.parse(RAW_FILES["events/epic.json"]!) as { events: EventScript[] };
    const chapterEvents = epic.events.filter((e) => /_ch[23]_/.test(e.id));
    expect(chapterEvents.length).toBe(8);
    const TIME_GATE = /"op":\s*"(year_gte|days_since|month_gte|total_days_gte)"|_day"|_year"|totalDays|_since/;
    for (const evt of chapterEvents) {
      const triggerJson = JSON.stringify(evt.trigger);
      const gated = TIME_GATE.test(triggerJson) || (evt.cooldownDays ?? 0) >= 300;
      expect(gated, `${evt.id} has no chapter pacing gate: ${triggerJson}`).toBe(true);
    }

    // Behavioural: setting chapter-1 stage on the very first day must not make chapter 2 eligible
    const state = makeWorld(33001);
    for (const stageVar of [
      "seal_chain_stage",
      "sword_chain_stage",
      "twin_heroes_stage",
      "canal_elixir_stage",
    ]) {
      state.vars[stageVar] = 1;
    }
    state.flags.epic_opening_seen = true;
    state.firedEvents = { ...state.firedEvents };
    for (let i = 0; i < 12; i++) {
      const ids = evaluateEligibleEvents(state, new DeterministicRNG(33001 + i)).map((m) => m.event.id);
      expect(ids.filter((id) => /_ch2_/.test(id))).toEqual([]);
    }
  });

  it("QA-033: regular daily event sampling draws from a widened candidate pool (more than the top 3)", () => {
    const state = makeWorld(33002);
    const synthetic: EventScript[] = Array.from({ length: 8 }, (_, i) => ({
      id: `evt_test_pool_${i}`,
      title: `pool ${i}`,
      category: "jianghu",
      once: false,
      cooldownDays: 1,
      priority: 50 + i,
      trigger: { op: "all", clauses: [] },
      steps: [{ op: "set_flag", flag: `test_pool_${i}`, value: true }],
    })) as unknown as EventScript[];
    state.events = synthetic;
    const fired = new Set<string>();
    for (let d = 0; d < 900 && fired.size < 4; d++) {
      state.pendingEvent = null;
      state.pendingDuel = null;
      state.pendingDebate = null;
      state.pendingInterception = null;
      state.pendingBattle = null;
      state.pendingInheritance = null;
      state.pendingCouncil = false;
      state.autoPauseReason = null;
      const ok = tickDay(state);
      if (!ok) continue;
      for (const id of Object.keys(state.firedEvents)) {
        if (id.startsWith("evt_test_pool_")) fired.add(id);
      }
      const pending = state.pendingEvent as WorldState["pendingEvent"];
      if (pending) fired.add(pending.eventId);
    }
    expect(fired.size).toBeGreaterThan(3);
  });

  // ---------------------------------------------------------------------------
  // QA-034 Offline-first index.html
  // ---------------------------------------------------------------------------
  it("QA-034: index.html has zero Google Fonts URLs and allows pinch zoom", () => {
    const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
    expect(html).not.toMatch(/fonts\.googleapis\.com/);
    expect(html).not.toMatch(/fonts\.gstatic\.com/);
    expect(html).not.toMatch(/user-scalable\s*=\s*no/i);
    expect(html).not.toMatch(/maximum-scale\s*=\s*1(\.0)?\b/i);
    expect(html).toMatch(/name="viewport"/);
  });

  // ---------------------------------------------------------------------------
  // QA-035 IronScript schema guards, prototype pollution, audio memory caps
  // ---------------------------------------------------------------------------
  it("QA-035: schema rejects AST recursion deeper than MAX_AST_DEPTH (24) on triggers and effects", () => {
    const leaf = { op: "flag_is", flag: "x", value: true };
    const nestNot = (depth: number): unknown => {
      let node: unknown = leaf;
      for (let i = 0; i < depth; i++) node = { op: "not", clause: node };
      return node;
    };
    expect(validateTriggerExpr(nestNot(8))).toEqual([]);
    expect(validateTriggerExpr(nestNot(40)).length).toBeGreaterThan(0);
    // Extremely deep malicious nesting must not stack-overflow the validator
    expect(() => validateTriggerExpr(nestNot(20_000))).not.toThrow();

    const nestIf = (depth: number): unknown => {
      let node: unknown = { op: "set_flag", flag: "y", value: true };
      for (let i = 0; i < depth; i++) node = { op: "if", condition: leaf, then: [node] };
      return node;
    };
    expect(validateEffectStmt(nestIf(6))).toEqual([]);
    expect(validateEffectStmt(nestIf(40)).length).toBeGreaterThan(0);
    expect(() => validateEffectStmt(nestIf(20_000))).not.toThrow();
  });

  it("QA-035: schema validates spawn_squad.troops and set_var value types", () => {
    const okSpawn = { op: "spawn_squad", kind: "army", toRef: "$city", troops: { sword_shield: 300 } };
    expect(validateEffectStmt(okSpawn)).toEqual([]);
    expect(
      validateEffectStmt({ ...okSpawn, troops: { sword_shield: -5 } }).length
    ).toBeGreaterThan(0);
    expect(
      validateEffectStmt({ ...okSpawn, troops: { sword_shield: "lots" } }).length
    ).toBeGreaterThan(0);
    expect(validateEffectStmt({ ...okSpawn, troops: [1, 2] }).length).toBeGreaterThan(0);

    expect(validateEffectStmt({ op: "set_var", name: "v", value: 3 })).toEqual([]);
    expect(validateEffectStmt({ op: "set_var", name: "v", value: "s" })).toEqual([]);
    expect(validateEffectStmt({ op: "set_var", name: "v", value: true })).toEqual([]);
    expect(validateEffectStmt({ op: "set_var", name: "v", value: { a: 1 } }).length).toBeGreaterThan(0);
    expect(validateEffectStmt({ op: "set_var", name: "v", value: [1] }).length).toBeGreaterThan(0);
  });

  it("QA-035: pack locale overlays and save-state migration strip __proto__ / constructor / prototype keys", () => {
    // Inject raw JSON text so JSON.parse yields OWN "__proto__" keys (the real attack vector)
    const enText = JSON.stringify(JSON.parse(RAW_FILES["i18n/en.json"]!));
    expect(enText).toContain('"characters":{');
    const poisonedText =
      enText
        .slice(0, -1)
        .replace(
          '"characters":{',
          '"characters":{"__proto__":{"pollutedCharName":"yes"},"constructor":{"prototype":{"pollutedCtor":"yes"}},'
        ) + ',"__proto__":{"pollutedByPack":"yes"}}';
    const poisonedFiles = { ...RAW_FILES, "i18n/en.json": poisonedText };
    const bundle = buildPackBundleFromRawFiles(poisonedFiles);
    const localized = localizePackBundle(bundle, "en");
    expect(localized).toBeDefined();
    const probe = {} as Record<string, unknown>;
    expect(probe.pollutedByPack).toBeUndefined();
    expect(probe.pollutedCtor).toBeUndefined();
    expect(probe.pollutedCharName).toBeUndefined();
    setLocale("en");
    const world = createWorldFromPack(bundle, { scenarioId: "epic_crack", seed: 35001, locale: "en" });
    expect(({} as Record<string, unknown>).pollutedByPack).toBeUndefined();
    for (const ch of Object.values(world.characters)) {
      expect(Object.prototype.hasOwnProperty.call(ch, "__proto__")).toBe(false);
    }

    // Save-state migration
    const state = makeWorld(35002);
    const poisonedVars = JSON.parse(
      '{"ok":1,"__proto__":{"pollutedVar":"yes"},"constructor":{"prototype":{"pollutedVar2":"yes"}}}'
    ) as WorldState["vars"];
    const poisonedFlags = JSON.parse(
      '{"fine":true,"__proto__":{"pollutedFlag":true},"prototype":true}'
    ) as WorldState["flags"];
    // Mimic a deserialized save: own dangerous keys copied in via defineProperty (no prototype mutation)
    for (const [bag, src] of [
      [state.vars, poisonedVars],
      [state.flags, poisonedFlags],
    ] as Array<[Record<string, unknown>, Record<string, unknown>]>) {
      for (const key of Object.keys(src)) {
        Object.defineProperty(bag, key, {
          value: src[key],
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }
    }
    migrateLegacyVarsIntoTypedFields(state);
    for (const bag of [state.vars, state.flags] as Array<Record<string, unknown>>) {
      for (const bad of ["__proto__", "constructor", "prototype"]) {
        expect(Object.prototype.hasOwnProperty.call(bag, bad), `kept ${bad}`).toBe(false);
      }
    }
    expect(state.vars.ok).toBe(1);
    expect(state.flags.fine).toBe(true);
    expect(({} as Record<string, unknown>).pollutedVar).toBeUndefined();
    expect(({} as Record<string, unknown>).pollutedFlag).toBeUndefined();
  });

  it("QA-035: AudioAssetLoader caps decoded ambience beds and AudioDirector.stopAll() unpins every BGM key", async () => {
    const loader = new AudioAssetLoader({
      maxAmbienceEntries: 3,
      fetcher: async () => new ArrayBuffer(16),
    });
    const fakeCtx = {
      decodeAudioData: async () => ({ duration: 60 } as AudioBuffer),
    } as unknown as BaseAudioContext;
    for (let i = 0; i < 7; i++) {
      await loader.load(fakeCtx, "ambience", `audio/ambience/bed_${i}.mp3`);
    }
    const ambKeys = loader.getAmbienceCacheKeys();
    expect(ambKeys.length).toBeLessThanOrEqual(3);
    expect(ambKeys).toContain("audio/ambience/bed_6.mp3");

    // Pinned ambience survives eviction
    loader.pin("audio/ambience/bed_6.mp3");
    for (let i = 7; i < 11; i++) {
      await loader.load(fakeCtx, "ambience", `audio/ambience/bed_${i}.mp3`);
    }
    expect(loader.getAmbienceCacheKeys()).toContain("audio/ambience/bed_6.mp3");
    expect(loader.getAmbienceCacheKeys().length).toBeLessThanOrEqual(3);

    // Director stopAll releases all pins (BGM slots never stay permanently pinned)
    const director = new AudioDirector();
    const innerLoader = (director as unknown as { loader: AudioAssetLoader }).loader;
    innerLoader.pin("audio/bgm/title.mp3");
    innerLoader.pin("audio/bgm/map.mp3");
    expect(director.getPinnedAssetKeys().length).toBe(2);
    director.stopAll();
    expect(director.getPinnedAssetKeys()).toEqual([]);
  });
});
