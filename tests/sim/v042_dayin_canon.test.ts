import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { setLocale, SUPPORTED_LOCALES } from "../../src/i18n/core";
import { runMonthlyAiTick } from "../../src/sim/agentAi";
import { startBattle } from "../../src/sim/battle";
import { evaluateUnitBondSupport } from "../../src/sim/battleTactics";
import {
  acceptBlackIronBountyContract,
  advanceFactionPeerage,
  appointFactionOffice,
  bestowTreasureToSubordinate,
  changeTrack,
  claimImperialMerchantCharter,
  completeCouncilMission,
  getCharacterMerit,
  grantCustomHonorific,
  grantDharmaJadeSlip,
  grantHonoraryAccolade,
  grantOrRequestAutonomousFief,
  grantPurpleGoldAttire,
  holdNineProvincesSwordSummit,
  issueSafeConductBanner,
  previewRelieveCommandCompliance,
  promoteCharacter,
  relieveOfficerCommandWithPeerage,
  requestPeacefulAbdication,
  settleBlackIronBountiesAtLocation,
  sponsorSubordinatePromotion,
  supplyBorderGrainForSaltVoucher,
} from "../../src/sim/career";
import {
  COALITION_MIN_LOCATIONS,
  evaluateMonthlyCoalitionCheck,
} from "../../src/sim/coalition";
import {
  formatCharacterCanonIdentity,
  getCharacterCommandCap,
  getTigerTallyOpeningMoraleBonus,
  isImperialCourtOrg,
  isSpecialPurpleGrant,
  resolveAttireTier,
  resolveDaYinIdentity,
  resolveEffectiveFactionOfficeId,
  resolveLocationSettlementKind,
  resolveSettlementPostTitle,
} from "../../src/sim/dayinCanon";
import { evaluatePoachCharacter, poachCharacter } from "../../src/sim/diplomacy";
import { startDuel } from "../../src/sim/duel";
import { getCaravanBanditHazardRate, sellTradeGood } from "../../src/sim/economy";
import { isCharacterOrgSovereign } from "../../src/sim/honorifics";
import {
  applyPackLocaleToWorldState,
  buildPackBundleFromRawFiles,
  buildPackCatalogFromBundle,
  cloneWorldState,
  createWorldFromPack,
  localizePackBundle,
} from "../../src/sim/packLoader";
import {
  playDebateCard,
  startDebate,
  submitMemorialWithCourtDebate,
  syncCourtMemorialDebateOutcome,
} from "../../src/sim/rhetoric";
import { DeterministicRNG } from "../../src/sim/rng";
import { deserializeSave, restoreWorldFromSave } from "../../src/sim/saveLoad";
import { attachPackCatalog } from "../../src/sim/stateStore";
import {
  buyMarketItem,
  getMaxDiscipleCap,
  hostLiteraryGathering,
  sellMarketItem,
} from "../../src/sim/timeEngine";
import type {
  BattleUnit,
  CouncilMission,
  PendingBattleState,
  TrackId,
  WorldState,
} from "../../src/sim/types";

const DAYIN_PACK_DIR = path.resolve(__dirname, "../../packs/dayin-core");
const LOCALES_DIR = path.resolve(__dirname, "../../src/i18n/locales");
const GOLDEN_V034_SAVE_PATH = path.resolve(__dirname, "./fixtures/v034_golden_save.json");

function readJsonFilesRecursively(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (cur: string, relBase: string) => {
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.name.endsWith(".json") && !entry.name.startsWith("__")) {
        out[rel] = fs.readFileSync(full, "utf8");
      }
    }
  };
  walk(dir, "");
  return out;
}

function collectJsonStringValues(node: unknown, out: string[]): void {
  if (typeof node === "string") {
    out.push(node);
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectJsonStringValues(item, out);
    return;
  }
  if (node && typeof node === "object") {
    for (const val of Object.values(node)) {
      collectJsonStringValues(val, out);
    }
  }
}

// Hoist pack parsing & base WorldState creation once for < 1.5s CI execution
const DAYIN_RAW_FILES = readJsonFilesRecursively(DAYIN_PACK_DIR);
const BASE_BUNDLE = buildPackBundleFromRawFiles(DAYIN_RAW_FILES);
const BASE_CATALOG = buildPackCatalogFromBundle(BASE_BUNDLE);
const BASE_STATE = createWorldFromPack(BASE_BUNDLE, {
  scenarioId: "epic_crack",
  seed: 4201,
});

function freshState(): WorldState {
  return cloneWorldState(BASE_STATE);
}

describe("v0.42.0《大胤典章》Historical Canon & 3-Phase Simulation Verification", () => {
  afterEach(() => {
    setLocale("zh-CN");
  });

  afterAll(() => {
    setLocale("zh-CN");
  });

  // =========================================================================
  // Suite 1: Four-Axis Da Yin Identity & All 34 Locations Across 4 Locales
  // =========================================================================
  describe("1. Four-Axis Da Yin Identity, Attire Progression & All 34 Locations (4 Locales)", () => {
    it("resolves civil vs martial court, academy vs sword sect, merchant, and outlaw identities cleanly", () => {
      setLocale("zh-CN");
      const state = freshState();

      // Civil Imperial Court sovereign: 萧敬轩
      const xiao = formatCharacterCanonIdentity(state, "char_xiao_jingxuan");
      expect(resolveDaYinIdentity(state, "char_xiao_jingxuan")).toEqual(xiao);
      expect(xiao.track).toBe("court");
      expect(xiao.courtBranch).toBe("civil");
      expect(xiao.attireTier).toBe("purple_gold");
      expect(xiao.isSpecialPurpleGrant).toBe(false);
      expect(xiao.peerageTitle).toBe("大胤中枢");
      expect(xiao.gradeTitle).toBe("开府仪同三司");
      expect(xiao.realPostTitle).toBe("洛都留守");
      expect(xiao.compactPost).toBe("洛都留守");
      expect(xiao.fullPatent).toContain("大胤中枢");
      expect(xiao.fullPatent).toContain("开府仪同三司");
      expect(xiao.fullPatent).toContain("洛都留守");

      // Civil Court governor: 林疏文 (R3 -> crimson_silver)
      const lin = formatCharacterCanonIdentity(state, "char_lin_shuwen");
      expect(lin.courtBranch).toBe("civil");
      expect(lin.attireTier).toBe("crimson_silver");
      expect(lin.gradeTitle).toBe("光禄大夫");
      expect(lin.realPostTitle).toBe("汴京府尹");

      // Martial Court governor: 岳云飞 (R3 -> crimson_silver)
      const yue = formatCharacterCanonIdentity(state, "char_yue_yunfei");
      expect(yue.courtBranch).toBe("martial");
      expect(yue.attireTier).toBe("crimson_silver");
      expect(yue.gradeTitle).toBe("镇国上将军");
      expect(yue.realPostTitle).toBe("襄阳知府");

      // Academy sect variant: 嵩阳书院 (程浩然 & junior scholar)
      const cheng = formatCharacterCanonIdentity(state, "char_cheng_haoran");
      expect(cheng.track).toBe("sect");
      expect(cheng.gradeTitle).toBe("太上祭酒");
      expect(cheng.realPostTitle).toBe("嵩阳书院山长");

      const academyJunior = Object.values(state.characters).find(
        (c) => c.orgId === "org_sect_songyang" && c.id !== "char_cheng_haoran"
      )!;
      const academyJuniorId = formatCharacterCanonIdentity(state, academyJunior.id);
      expect(academyJuniorId.gradeTitle).not.toBe(
        formatCharacterCanonIdentity(state, "char_duan_cangshan").gradeTitle
      );

      // Sword sect variant: 青城剑宗 & 太湖剑庐
      const qingyun = formatCharacterCanonIdentity(state, "char_qingyun_zi");
      expect(qingyun.track).toBe("sect");
      expect(qingyun.gradeTitle).toBe("太上法主");
      expect(qingyun.realPostTitle).toBe("青城剑宗掌门");

      const duan = formatCharacterCanonIdentity(state, "char_duan_cangshan");
      expect(duan.gradeTitle).toBe("护法宗师");

      // Merchant track: 顾云溪 (扬州盐埠) & 唐景之 (渝州城)
      const gu = formatCharacterCanonIdentity(state, "char_gu_yunxi");
      expect(gu.track).toBe("merchant");
      expect(gu.gradeTitle).toBe("九州钱引大东家");
      expect(gu.realPostTitle).toBe("扬州盐铁榷务提领");

      const tang = formatCharacterCanonIdentity(state, "char_tang_jingzhi");
      expect(tang.realPostTitle).toBe("渝州执印大掌柜");

      // Outlaw track: 裴浪 (太湖漕帮水寨) & 燕破天 (伏牛水寨)
      const pei = formatCharacterCanonIdentity(state, "char_pei_lang");
      expect(pei.track).toBe("outlaw");
      expect(pei.gradeTitle).toBe("绿林总瓢把子");
      expect(pei.realPostTitle).toBe("太湖水寨主");

      const yan = formatCharacterCanonIdentity(state, "char_yan_potian");
      expect(yan.realPostTitle).toBe("伏牛山寨主");
    });

    it("resolves all 34 locations across zh-CN, zh-TW, ja, en with zero double-suffixes and zero Han glyphs in en", () => {
      const doubleSuffixRe =
        /(府府|城城|州州|关关|關關|寨寨|港港|皇城留守|盐埠盐铁|鹽埠鹽鐵|塩埠塩鉄|水寨水寨|Prefecture\s+of\s+.*Prefecture|City\s+of\s+.*City|Pass\s+.*Pass|Stronghold\s+.*Stronghold)/i;

      const canonicalZhCnExpected: Record<
        string,
        { track: TrackId; isSovereign: boolean; title: string }
      > = {
        loc_luodu: { track: "court", isSovereign: true, title: "洛都留守" },
        loc_bianjing: { track: "court", isSovereign: false, title: "汴京府尹" },
        loc_taiyuan: { track: "court", isSovereign: true, title: "太原知府" },
        loc_shuofang_city: { track: "court", isSovereign: false, title: "朔方刺史" },
        loc_yanmen: { track: "court", isSovereign: false, title: "雁门关守捉使" },
        loc_port_denglai: { track: "merchant", isSovereign: true, title: "登莱市舶提举" },
        loc_port_yangzhou: { track: "merchant", isSovereign: true, title: "扬州盐铁榷务提领" },
        loc_sect_songyang: { track: "sect", isSovereign: true, title: "嵩阳书院山长" },
        loc_yuzhou_shu: { track: "merchant", isSovereign: true, title: "渝州执印大掌柜" },
        loc_stronghold_taihu: { track: "outlaw", isSovereign: true, title: "太湖水寨主" },
      };

      for (const locale of SUPPORTED_LOCALES) {
        setLocale(locale);
        const locState = freshState();
        if (locale !== "zh-CN") {
          applyPackLocaleToWorldState(locState, BASE_BUNDLE, locale);
        }
        const locations = Object.values(locState.locations);
        expect(locations.length).toBe(34);

        for (const loc of locations) {
          const ownerOrg = loc.ownerOrgId ? locState.organizations[loc.ownerOrgId] : undefined;
          const track: TrackId = ownerOrg?.track ?? "court";
          const isSov = Boolean(ownerOrg && loc.rulerCharId && ownerOrg.leaderId === loc.rulerCharId);

          const post = resolveSettlementPostTitle(loc, track, isSov);
          expect(post.length, `${locale} ${loc.id} empty post`).toBeGreaterThan(0);
          expect(post, `${locale} ${loc.id} uninterpolated`).not.toContain("{{");
          expect(post, `${locale} ${loc.id} double-suffix: ${post}`).not.toMatch(doubleSuffixRe);

          if (locale === "en") {
            expect(/\p{Script=Han}/u.test(post), `EN Han leak in ${loc.id}: ${post}`).toBe(false);
          }

          // Also exercise secondary track / non-sovereign variants for multi-branch settlements
          const kind = resolveLocationSettlementKind(loc);
          if (kind === "academy" || kind === "sect_peak") {
            const officerPost = resolveSettlementPostTitle(loc, "sect", false);
            expect(officerPost.length).toBeGreaterThan(0);
            expect(officerPost).not.toMatch(doubleSuffixRe);
            if (locale === "en") {
              expect(/\p{Script=Han}/u.test(officerPost)).toBe(false);
            }
          } else if (kind === "guild_hub" || kind === "water_stronghold" || kind === "mountain_stronghold") {
            const courtPost = resolveSettlementPostTitle(loc, "court", false);
            expect(courtPost.length).toBeGreaterThan(0);
            expect(courtPost).not.toMatch(doubleSuffixRe);
            if (locale === "en") {
              expect(/\p{Script=Han}/u.test(courtPost)).toBe(false);
            }
          }

          if (locale === "zh-CN" && canonicalZhCnExpected[loc.id]) {
            const exp = canonicalZhCnExpected[loc.id]!;
            expect(resolveSettlementPostTitle(loc, exp.track, exp.isSovereign)).toBe(exp.title);
          }
        }
      }
    });

    it("progresses AttireTier (green_bronze -> crimson_silver -> purple_gold) and handles grantPurpleGoldAttire", () => {
      const state = freshState();
      const org = state.organizations["org_dayin_court"]!;
      const sov = state.characters[org.leaderId!]!;
      const officer = state.characters["char_zhao_mingzhe"]!;

      officer.orgId = org.id;
      officer.grantedPurpleGold = false;
      officer.honoraryAccolade = null;
      org.treasury = 5000;

      // R0 & R1 -> green_bronze
      officer.rank = 0;
      expect(resolveAttireTier(state, officer)).toBe("green_bronze");
      officer.rank = 1;
      expect(resolveAttireTier(state, officer)).toBe("green_bronze");

      // R2 & R3 -> crimson_silver
      officer.rank = 2;
      expect(resolveAttireTier(state, officer)).toBe("crimson_silver");
      officer.rank = 3;
      expect(resolveAttireTier(state, officer)).toBe("crimson_silver");
      expect(isSpecialPurpleGrant(state, officer)).toBe(false);

      // Sovereign grants special purple-gold attire to R3 subordinate
      const grantRes = grantPurpleGoldAttire(state, officer.id, sov.id);
      expect(grantRes.ok).toBe(true);
      expect(grantRes.costPaid).toBe(300);
      expect(officer.grantedPurpleGold).toBe(true);
      expect(resolveAttireTier(state, officer)).toBe("purple_gold");
      expect(isSpecialPurpleGrant(state, officer)).toBe(true);
      expect(formatCharacterCanonIdentity(state, officer.id).isSpecialPurpleGrant).toBe(true);

      // Duplicate grant rejected
      expect(grantPurpleGoldAttire(state, officer.id, sov.id).ok).toBe(false);

      // Once promoted to R4, attire remains purple_gold and isSpecialPurpleGrant becomes false
      officer.rank = 4;
      expect(resolveAttireTier(state, officer)).toBe("purple_gold");
      expect(isSpecialPurpleGrant(state, officer)).toBe(false);
    });
  });

  // =========================================================================
  // Suite 2: Cultural Redline Static Audit Across All 4 Locale Catalogs
  // =========================================================================
  describe("2. Cultural Redline Static Audit (i18n Locales & dayin-core Pack)", () => {
    const BANNED_SENGOKU_TERMS = [
      "印可状",
      "印可狀",
      "皆传",
      "皆傳",
      "暖帘分",
      "暖簾分",
      "番头",
      "番頭",
      "御用商人",
      "城主",
      "国主",
      "國主",
      "帆别钱",
      "帆別錢",
      "发言力",
      "發言力",
      "茶席",
    ] as const;

    const BANNED_SONG_MEMES = [
      "杯酒释兵权",
      "杯酒釋兵權",
      "龙图阁",
      "龍圖閣",
      "天章阁",
      "天章閣",
      "开封府",
      "開封府",
      "祠禄官",
      "祠祿官",
      "崇福宫",
      "崇福宮",
      "皇城司",
      "熙宁将兵法",
      "熙寧將兵法",
    ] as const;

    it("contains 0 Japanese Sengoku leaks across zh-CN and zh-TW UI & pack catalogs", () => {
      const zhTargets: Array<{ source: string; values: string[] }> = [];

      for (const locale of ["zh-CN", "zh-TW"] as const) {
        const localeFiles = readJsonFilesRecursively(path.join(LOCALES_DIR, locale));
        for (const [rel, raw] of Object.entries(localeFiles)) {
          const vals: string[] = [];
          collectJsonStringValues(JSON.parse(raw), vals);
          zhTargets.push({ source: `src/i18n/locales/${locale}/${rel}`, values: vals });
        }
      }

      for (const [rel, raw] of Object.entries(DAYIN_RAW_FILES)) {
        if (rel === "i18n/ja.json" || rel === "i18n/en.json") continue;
        const vals: string[] = [];
        collectJsonStringValues(JSON.parse(raw), vals);
        zhTargets.push({ source: `packs/dayin-core/${rel}`, values: vals });
      }

      const violations: string[] = [];
      for (const target of zhTargets) {
        for (const val of target.values) {
          for (const term of BANNED_SENGOKU_TERMS) {
            if (val.includes(term)) {
              violations.push(`${target.source} contains "${term}" in "${val.slice(0, 60)}"`);
            }
          }
        }
      }
      expect(violations).toEqual([]);
    });

    it("contains 0 banned overly-literal Song memes across all 4 locales and dayin-core pack", () => {
      const allTargets: Array<{ source: string; values: string[] }> = [];

      for (const locale of SUPPORTED_LOCALES) {
        const localeFiles = readJsonFilesRecursively(path.join(LOCALES_DIR, locale));
        for (const [rel, raw] of Object.entries(localeFiles)) {
          const vals: string[] = [];
          collectJsonStringValues(JSON.parse(raw), vals);
          allTargets.push({ source: `src/i18n/locales/${locale}/${rel}`, values: vals });
        }
      }

      for (const [rel, raw] of Object.entries(DAYIN_RAW_FILES)) {
        const vals: string[] = [];
        collectJsonStringValues(JSON.parse(raw), vals);
        allTargets.push({ source: `packs/dayin-core/${rel}`, values: vals });
      }

      const violations: string[] = [];
      for (const target of allTargets) {
        for (const val of target.values) {
          for (const term of BANNED_SONG_MEMES) {
            if (val.includes(term)) {
              violations.push(`${target.source} contains "${term}" in "${val.slice(0, 60)}"`);
            }
          }
        }
      }
      expect(violations).toEqual([]);
    });
  });

  // =========================================================================
  // Suite 3: R4 Non-Hijack Guard & Three Legitimacy / Power-Struggle Transitions
  // =========================================================================
  describe("3. R4 Non-Hijack Guard & Three Explicit Legitimacy / Power-Struggle Transitions", () => {
    it("prevents R4 promotion from hijacking living org.leaderId, grants Purple-Gold, and supports peaceful abdication", () => {
      const state = freshState();
      const player = state.characters[state.playerCharId]!;
      const courtOrg = state.organizations["org_dayin_court"]!;
      const incumbentId = courtOrg.leaderId!;
      const incumbent = state.characters[incumbentId]!;

      player.orgId = courtOrg.id;
      player.track = "court";
      player.rank = 3;
      player.fame = 9500;
      player.merit = 1200;
      player.grantedPurpleGold = false;

      const promo = promoteCharacter(state, player.id);
      expect(promo.ok).toBe(true);
      expect(player.rank).toBe(4);
      expect(courtOrg.leaderId).toBe(incumbentId);
      expect(player.grantedPurpleGold).toBe(true);
      expect(isCharacterOrgSovereign(state, player.id)).toBe(false);
      expect(resolveAttireTier(state, player)).toBe("purple_gold");

      // Peaceful abdication rejected on low affinity
      incumbent.affinityToPlayer = 35;
      const denied = requestPeacefulAbdication(state, player.id);
      expect(denied.ok).toBe(false);
      expect(courtOrg.leaderId).toBe(incumbentId);

      // Peaceful abdication succeeds when affinity and standing are met
      incumbent.affinityToPlayer = 86;
      const accepted = requestPeacefulAbdication(state, player.id);
      expect(accepted.ok).toBe(true);
      expect(accepted.previousLeaderId).toBe(incumbentId);
      expect(courtOrg.leaderId).toBe(player.id);
      expect(isCharacterOrgSovereign(state, player.id)).toBe(true);
      expect(state.locations[courtOrg.hqLocationId]!.rulerCharId).toBe(player.id);
      expect(incumbent.grantedPurpleGold).toBe(true);
      expect(incumbent.customHonorificPrefix).toBeTruthy();
    });

    it("spawns an allied autonomous march on grantOrRequestAutonomousFief (授节分藩)", () => {
      const state = freshState();
      const courtOrg = state.organizations["org_dayin_court"]!;
      const sov = state.characters[courtOrg.leaderId!]!;
      const yue = state.characters["char_yue_yunfei"]!;
      const xiangyang = state.locations["loc_xiangyang"]!;

      expect(xiangyang.ownerOrgId).toBe(courtOrg.id);
      expect(yue.orgId).toBe(courtOrg.id);
      expect(yue.rank).toBeGreaterThanOrEqual(3);

      const parentTreasuryBefore = courtOrg.treasury;
      const parentGranaryBefore = courtOrg.granary;

      const fiefRes = grantOrRequestAutonomousFief(
        state,
        xiangyang.id,
        yue.id,
        "襄汉节度使司",
        sov.id
      );
      expect(fiefRes.ok).toBe(true);
      expect(fiefRes.newOrgId).toBeTruthy();

      const newOrg = state.organizations[fiefRes.newOrgId!]!;
      // Strict conservation: fief seed treasury & granary are deducted from parent org (0 minted)
      expect(courtOrg.treasury + newOrg.treasury).toBe(parentTreasuryBefore);
      expect(courtOrg.granary + newOrg.granary).toBe(parentGranaryBefore);
      expect(newOrg.treasury).toBeGreaterThan(0);
      expect(newOrg.granary).toBeGreaterThan(0);
      expect(newOrg.peerageTier).toBe(1);
      expect(newOrg.leaderId).toBe(yue.id);
      expect(newOrg.hqLocationId).toBe(xiangyang.id);
      expect(newOrg.allies).toContain(courtOrg.id);
      expect(courtOrg.allies).toContain(newOrg.id);
      expect(newOrg.relations[courtOrg.id]).toBeGreaterThanOrEqual(70);
      expect(courtOrg.relations[newOrg.id]).toBeGreaterThanOrEqual(70);
      expect(newOrg.atWarWith.length).toBe(0);
      expect(xiangyang.ownerOrgId).toBe(newOrg.id);
      expect(yue.orgId).toBe(newOrg.id);
      expect(yue.rank).toBe(4);

      const bond = state.memoryGraph.find(
        (m) =>
          m.fromCharId === yue.id &&
          m.toCharId === sov.id &&
          m.type === "patron_protege"
      );
      expect(bond).toBeDefined();
    });

    it("deterministically triggers loyal handover (奉诏交符) vs defiant rebellion (抗命据城自立) in relieveOfficerCommandWithPeerage", () => {
      // Branch A: Loyal handover
      const loyalState = freshState();
      const courtOrgA = loyalState.organizations["org_dayin_court"]!;
      const playerA = loyalState.characters[loyalState.playerCharId]!;
      courtOrgA.leaderId = playerA.id;
      playerA.orgId = courtOrgA.id;
      playerA.track = "court";
      playerA.rank = 4;
      courtOrgA.treasury = 10_000;

      const lin = loyalState.characters["char_lin_shuwen"]!;
      const bianjing = loyalState.locations["loc_bianjing"]!;
      bianjing.ownerOrgId = courtOrgA.id;
      bianjing.rulerCharId = lin.id;
      lin.personality = {
        ...lin.personality,
        kingly: 88,
        righteous: 90,
        cautious: 85,
        hegemon: 15,
        martial: 35,
      };
      lin.affinityToPlayer = 80;
      lin.officeResentment = 0;

      const loyalPreview = previewRelieveCommandCompliance(loyalState, lin.id, 1200);
      expect(loyalPreview.riskBand).toBe("loyal");
      expect(loyalPreview.score).toBeGreaterThanOrEqual(30);

      const loyalRes = relieveOfficerCommandWithPeerage(loyalState, lin.id, 1200, playerA.id);
      expect(loyalRes.ok).toBe(true);
      expect(loyalRes.complied).toBe(true);
      expect(loyalRes.rebelOrgId).toBeUndefined();
      expect(bianjing.ownerOrgId).toBe(courtOrgA.id);
      expect(bianjing.rulerCharId).toBe(playerA.id);
      expect(lin.locationId).toBe(courtOrgA.hqLocationId);
      expect(lin.rank).toBe(4);
      expect(lin.grantedPurpleGold).toBe(true);
      expect(lin.honoraryAccolade).toBe("zichen_grand_scholar");
      expect(lin.officeResentment).toBe(0);

      // Branch B: Defiant rebellion by high-hegemon resentful warlord
      const rebelState = freshState();
      const courtOrgB = rebelState.organizations["org_dayin_court"]!;
      const playerB = rebelState.characters[rebelState.playerCharId]!;
      courtOrgB.leaderId = playerB.id;
      playerB.orgId = courtOrgB.id;
      playerB.track = "court";
      playerB.rank = 4;

      const warlord = rebelState.characters["char_yue_yunfei"]!;
      const xiangyang = rebelState.locations["loc_xiangyang"]!;
      xiangyang.ownerOrgId = courtOrgB.id;
      xiangyang.rulerCharId = warlord.id;
      warlord.personality = {
        ...warlord.personality,
        kingly: 10,
        righteous: 10,
        cautious: 10,
        hegemon: 96,
        martial: 95,
      };
      warlord.affinityToPlayer = -50;
      warlord.officeResentment = 85;

      const defiantPreview = previewRelieveCommandCompliance(rebelState, warlord.id, 0);
      expect(defiantPreview.riskBand).toBe("defiant");
      expect(defiantPreview.score).toBeLessThan(16);

      const rebelRes = relieveOfficerCommandWithPeerage(rebelState, warlord.id, 0, playerB.id);
      expect(rebelRes.ok).toBe(true);
      expect(rebelRes.complied).toBe(false);
      expect(rebelRes.rebelOrgId).toBeTruthy();

      const rebelOrg = rebelState.organizations[rebelRes.rebelOrgId!]!;
      expect(rebelOrg.leaderId).toBe(warlord.id);
      expect(rebelOrg.atWarWith).toContain(courtOrgB.id);
      expect(courtOrgB.atWarWith).toContain(rebelOrg.id);
      expect(rebelOrg.relations[courtOrgB.id]).toBeLessThanOrEqual(-80);
      expect(xiangyang.ownerOrgId).toBe(rebelOrg.id);
      expect(warlord.orgId).toBe(rebelOrg.id);
    });
  });

  // =========================================================================
  // Suite 4: Sovereign Appointments, 久屈下僚, Custom Honorifics, 当堂赐宝, Peerage & Coalition
  // =========================================================================
  describe("4. Sovereign Appointments, 久屈下僚 Resentment, Custom Honorifics, 当堂赐宝 & Peerage Coalition", () => {
    it("enforces 1-holder office uniqueness, sanitizes custom honorifics, and transfers treasures with favor memory", () => {
      const state = freshState();
      const org = state.organizations["org_dayin_court"]!;
      const sov = state.characters[org.leaderId!]!;
      const officerA = state.characters["char_lin_shuwen"]!;
      const officerB = state.characters["char_yue_yunfei"]!;

      // 1-holder office uniqueness
      const apptA = appointFactionOffice(state, officerA.id, "chancellor", sov.id);
      expect(apptA.ok).toBe(true);
      expect(org.officeHolders?.chancellor).toBe(officerA.id);
      expect(officerA.factionOfficeId).toBe("chancellor");

      const apptB = appointFactionOffice(state, officerB.id, "chancellor", sov.id);
      expect(apptB.ok).toBe(true);
      expect(org.officeHolders?.chancellor).toBe(officerB.id);
      expect(officerB.factionOfficeId).toBe("chancellor");
      expect(officerA.factionOfficeId).toBeNull();

      // Cross-track office rejected
      expect(appointFactionOffice(state, officerA.id, "dharma_elder", sov.id).ok).toBe(false);

      // Custom honorific sanitization (1-2 CJK chars valid, >2 CJK rejected, punctuation stripped)
      const validHonor = grantCustomHonorific(state, officerB.id, "  忠武！ ", sov.id);
      expect(validHonor.ok).toBe(true);
      expect(validHonor.prefix).toBe("忠武");
      expect(officerB.customHonorificPrefix).toBe("忠武");
      expect(formatCharacterCanonIdentity(state, officerB.id).realPostTitle).toContain("忠武");

      expect(grantCustomHonorific(state, officerB.id, "大胤忠武侯", sov.id).ok).toBe(false);
      expect(grantCustomHonorific(state, officerB.id, "!!!", sov.id).ok).toBe(false);
      expect(grantCustomHonorific(state, officerB.id, null, sov.id).prefix).toBeNull();

      // Bestow treasure to subordinate (当堂赐宝)
      const weaponId = Object.values(state.items).find((it) => it.kind === "weapon")!.id;
      sov.treasures.push(weaponId);
      officerA.officeResentment = 72;
      const beforeAff = officerA.affinityToPlayer;

      const bestow = bestowTreasureToSubordinate(state, officerA.id, weaponId, sov.id);
      expect(bestow.ok).toBe(true);
      expect(sov.treasures).not.toContain(weaponId);
      expect(officerA.treasures).toContain(weaponId);
      expect(officerA.officeResentment).toBe(0);
      expect(officerA.affinityToPlayer).toBeGreaterThan(beforeAff);

      const favorEdge = state.memoryGraph.find(
        (m) =>
          m.fromCharId === officerA.id &&
          m.toCharId === sov.id &&
          m.type === "generous_gift"
      );
      expect(favorEdge).toBeDefined();
    });

    it("accumulates monthly 久屈下僚 resentment >= 60 on unappointed R3 officers, lowers poach resistance, and resets on appointment", () => {
      const state = freshState();
      const org = state.organizations["org_dayin_court"]!;
      const player = state.characters[state.playerCharId]!;
      // Make player sovereign so AI auto-appointment skips player's org
      org.leaderId = player.id;
      player.orgId = org.id;
      player.track = "court";
      player.rank = 4;

      // Pick a high-merit R3 officer and strip all posts/governorships/purple-gold
      const officer = state.characters["char_yue_yunfei"]!;
      officer.orgId = org.id;
      officer.rank = 3;
      officer.merit = 420;
      officer.factionOfficeId = null;
      officer.grantedPurpleGold = false;
      officer.officeResentment = 0;
      for (const loc of Object.values(state.locations)) {
        if (loc.rulerCharId === officer.id) {
          loc.rulerCharId = player.id;
        }
      }

      const rivalEnvoy = state.characters["char_han_tieyi"]!;
      const baselineEval = evaluatePoachCharacter(state, officer.id, rivalEnvoy.id);
      expect(baselineEval.ok).toBe(true);
      expect(baselineEval.resentmentDiscount).toBe(0);

      // Run 5 monthly AI ticks (+14/month for R3 -> 70 >= 60)
      const rng = new DeterministicRNG(4202);
      for (let m = 0; m < 5; m++) {
        state.totalDays += 30;
        runMonthlyAiTick(state, rng);
      }

      expect(officer.officeResentment ?? 0).toBeGreaterThanOrEqual(60);

      const resentfulEval = evaluatePoachCharacter(state, officer.id, rivalEnvoy.id);
      expect(resentfulEval.ok).toBe(true);
      expect(resentfulEval.resentmentDiscount).toBe(12);
      expect(resentfulEval.resistance).toBe(baselineEval.resistance - 12);

      // Appointing to an office clears resentment immediately and strengthens poach defense
      const appt = appointFactionOffice(state, officer.id, "privy_commissioner", player.id);
      expect(appt.ok).toBe(true);
      expect(officer.officeResentment).toBe(0);
      const appointedEval = evaluatePoachCharacter(state, officer.id, rivalEnvoy.id);
      expect(appointedEval.resentmentDiscount).toBe(0);
      expect(appointedEval.resistance).toBeGreaterThan(baselineEval.resistance);
    });

    it("advances peerageTier (0 -> 4) via advanceFactionPeerage and lowers coalition threshold for non-imperial kings while sparing Imperial Court", () => {
      // 1. Peerage progression 0 -> 1 -> 2 -> 3 -> 4 on non-imperial court org
      const state = freshState();
      const vassalOrg = state.organizations["org_shuofang_zhen"]!;
      const leader = state.characters[vassalOrg.leaderId!]!;
      vassalOrg.peerageTier = 0;
      vassalOrg.treasury = 50_000;
      leader.fame = 2000;

      // Grant 9 cities so all tier 1..4 minLocations (2,3,5,8) are satisfied
      const extraLocs = Object.values(state.locations)
        .filter((l) => l.ownerOrgId !== vassalOrg.id && l.id !== "loc_luodu")
        .slice(0, 5);
      for (const l of extraLocs) {
        l.ownerOrgId = vassalOrg.id;
      }

      for (const expectedTier of [1, 2, 3, 4] as const) {
        const res = advanceFactionPeerage(
          state,
          expectedTier === 4 ? "镇北" : undefined,
          leader.id
        );
        expect(res.ok).toBe(true);
        expect(res.newTier).toBe(expectedTier);
        expect(vassalOrg.peerageTier).toBe(expectedTier);
      }
      expect(vassalOrg.customPeeragePrefix).toBe("镇北");

      // Imperial Court cannot call advanceFactionPeerage (already central imperial authority)
      const imperialOrg = state.organizations["org_dayin_court"]!;
      expect(isImperialCourtOrg(state, imperialOrg.id)).toBe(true);
      expect(advanceFactionPeerage(state, undefined, imperialOrg.leaderId!).ok).toBe(false);

      // 2. Coalition threshold test at exactly 9 cities (< baseline 11, >= tier-4 lowered 8)
      const setupHegemonAt9Cities = (targetOrgId: string, tier: 0 | 4): WorldState => {
        const s = freshState();
        s.totalDays = 200;
        s.coalitionCooldownUntilDay = 0;
        s.activeCoalition = null;
        const targetOrg = s.organizations[targetOrgId]!;
        targetOrg.peerageTier = tier;
        targetOrg.allies = [];
        for (const o of Object.values(s.organizations)) {
          if (o.id !== targetOrg.id) {
            o.allies = o.allies.filter((id) => id !== targetOrg.id);
          }
        }

        // Assign exactly 9 cities to targetOrg, leaving neighboring orgs intact with >=2 bordering factions
        const currentOwned = Object.values(s.locations).filter(
          (l) => l.ownerOrgId === targetOrg.id
        );
        const candidates = Object.values(s.locations).filter(
          (l) =>
            l.ownerOrgId !== targetOrg.id &&
            l.id !== "loc_luodu" &&
            l.id !== "loc_changan" &&
            l.id !== "loc_jiankang" &&
            l.id !== "loc_chengdu"
        );
        while (currentOwned.length < COALITION_MIN_LOCATIONS - 2 && candidates.length > 0) {
          const picked = candidates.shift()!;
          picked.ownerOrgId = targetOrg.id;
          currentOwned.push(picked);
        }
        // Ensure targetOrg has dominant troop count (> 1.35x runner-up)
        for (const loc of Object.values(s.locations)) {
          if (loc.ownerOrgId === targetOrg.id) {
            loc.totalGarrison = 6000;
            loc.garrisonTroops = { sword_shield: 6000 };
          } else if (loc.totalGarrison > 1200) {
            loc.totalGarrison = 1200;
            loc.garrisonTroops = { sword_shield: 1200 };
          }
        }
        return s;
      };

      // Non-imperial at tier 0 with 9 cities -> no coalition
      const stateTier0 = setupHegemonAt9Cities("org_shuofang_zhen", 0);
      evaluateMonthlyCoalitionCheck(stateTier0, new DeterministicRNG(4203));
      expect(stateTier0.activeCoalition).toBeNull();

      // Non-imperial at tier 4 (诸侯王) with 9 cities -> coalition triggers!
      const stateTier4 = setupHegemonAt9Cities("org_shuofang_zhen", 4);
      evaluateMonthlyCoalitionCheck(stateTier4, new DeterministicRNG(4203));
      expect(stateTier4.activeCoalition).not.toBeNull();
      expect(stateTier4.activeCoalition!.targetHegemonOrgId).toBe("org_shuofang_zhen");

      // Imperial Court at 9 cities (even with peerageTier = 4) -> spared!
      const stateImperial = setupHegemonAt9Cities("org_dayin_court", 4);
      evaluateMonthlyCoalitionCheck(stateImperial, new DeterministicRNG(4203));
      expect(stateImperial.activeCoalition).toBeNull();
    });
  });

  // =========================================================================
  // Suite 5: Tiger-Tally Command Cap, Campaign Morale, Accolades, 岁考卓异, 执笏廷辩 & 推毂连坐
  // =========================================================================
  describe("5. Tiger-Tally Caps, Campaign Morale Separation, Accolades, 岁考卓异, 执笏廷辩 & 推毂保举连坐", () => {
    it("scales getCharacterCommandCap monotonically (R0 < R1 < R2 < R3 < R4 < R4 Sovereign) and separates campaign vs synthetic battle morale", () => {
      const state = freshState();
      const org = state.organizations["org_shuofang_zhen"]!;
      const cmd = state.characters["char_han_shuang"]!;
      cmd.orgId = org.id;
      cmd.factionOfficeId = null;
      cmd.honoraryAccolade = null;
      cmd.treasures = [];

      const caps: number[] = [];
      for (const r of [0, 1, 2, 3, 4]) {
        cmd.rank = r;
        caps.push(getCharacterCommandCap(state, cmd.id));
      }
      org.leaderId = cmd.id;
      const sovereignCap = getCharacterCommandCap(state, cmd.id);

      expect(caps[0]!).toBeLessThan(caps[1]!);
      expect(caps[1]!).toBeLessThan(caps[2]!);
      expect(caps[2]!).toBeLessThan(caps[3]!);
      expect(caps[3]!).toBeLessThan(caps[4]!);
      expect(caps[4]!).toBeLessThan(sovereignCap);

      // Campaign morale aura vs explicit synthetic stack baseline
      const grantAcc = grantHonoraryAccolade(state, cmd.id, "palace_marshal", cmd.id);
      expect(grantAcc.ok).toBe(true);
      const expectedBonus = getTigerTallyOpeningMoraleBonus(state, cmd.id);
      expect(expectedBonus).toBeGreaterThanOrEqual(10);

      // Real campaign battle (no explicit attackerStacks/defenderStacks): morale receives Tiger-Tally aura
      const campaignState = cloneWorldState(state);
      const campaignBattle = startBattle(
        campaignState,
        {
          locationId: "loc_luodu",
          attackerOrgId: org.id,
          defenderOrgId: "org_dayin_court",
          attackerCharId: cmd.id,
          isSiege: false,
        },
        null,
        new DeterministicRNG(4208)
      );
      const campaignAtkMorales = campaignBattle.units
        .filter((u) => u.team === "attacker")
        .map((u) => u.morale);
      expect(campaignAtkMorales.length).toBeGreaterThan(0);

      // Compare against identical campaign battle with applyCanonCommandAura: false
      const noAuraState = cloneWorldState(state);
      const noAuraBattle = startBattle(
        noAuraState,
        {
          locationId: "loc_luodu",
          attackerOrgId: org.id,
          defenderOrgId: "org_dayin_court",
          attackerCharId: cmd.id,
          isSiege: false,
        },
        null,
        new DeterministicRNG(4208),
        undefined,
        { applyCanonCommandAura: false }
      );
      const noAuraAtkMorales = noAuraBattle.units
        .filter((u) => u.team === "attacker")
        .map((u) => u.morale);
      expect(campaignAtkMorales[0]!).toBeGreaterThan(noAuraAtkMorales[0]!);

      // Synthetic explicit-stack battle: stays at exact baseline morale (70)
      const synthState = cloneWorldState(state);
      const synthBattle = startBattle(
        synthState,
        {
          locationId: "loc_luodu",
          attackerOrgId: org.id,
          defenderOrgId: "org_dayin_court",
          attackerCharId: cmd.id,
          isSiege: false,
        },
        null,
        new DeterministicRNG(4208),
        undefined,
        {
          attackerStacks: [{ type: "sword_shield", count: 1000, morale: 70 }],
          defenderStacks: [{ type: "sword_shield", count: 1000, morale: 70 }],
        }
      );
      const synthAtkUnit = synthBattle.units.find((u) => u.team === "attacker")!;
      expect(synthAtkUnit.morale).toBe(70);
    });

    it("applies scholar accolade heartDefense bonus in debates and martial accolade opening spirit bonus in duels", () => {
      // Scholar accolade -> rhetoric maxPlayerComposure (heart defense) +20
      const dBase = freshState();
      const playerBase = dBase.characters[dBase.playerCharId]!;
      playerBase.honoraryAccolade = null;
      const debateBase = startDebate(
        dBase,
        { targetCharId: "char_lin_shuwen", topicKey: "policy", stakes: "discourse" },
        null,
        new DeterministicRNG(4204)
      );

      const dAcc = freshState();
      const playerAcc = dAcc.characters[dAcc.playerCharId]!;
      playerAcc.honoraryAccolade = "zichen_grand_scholar";
      const debateAcc = startDebate(
        dAcc,
        { targetCharId: "char_lin_shuwen", topicKey: "policy", stakes: "discourse" },
        null,
        new DeterministicRNG(4204)
      );
      expect(debateAcc.maxPlayerComposure! - debateBase.maxPlayerComposure!).toBe(20);

      // Martial accolade -> duel opening spirit +12
      const duelBaseState = freshState();
      duelBaseState.characters[duelBaseState.playerCharId]!.honoraryAccolade = null;
      const duelBase = startDuel(duelBaseState, {
        mode: "duel",
        enemyCharIds: ["char_yue_yunfei"],
      });

      const duelAccState = freshState();
      duelAccState.characters[duelAccState.playerCharId]!.honoraryAccolade = "palace_marshal";
      const duelAcc = startDuel(duelAccState, {
        mode: "duel",
        enemyCharIds: ["char_yue_yunfei"],
      });
      expect(duelAcc.san9!.playerSpirit - duelBase.san9!.playerSpirit).toBe(12);
    });

    it("awards 岁考卓异 ('outstanding') and +3 counselPoints for fast mission completion", () => {
      const state = freshState();
      const player = state.characters[state.playerCharId]!;
      player.orgId = "org_dayin_court";
      player.track = "court";
      player.rank = 2;
      player.counselPoints = 0;

      const fastMission: CouncilMission = {
        id: "mis_fast_01",
        orgId: "org_dayin_court",
        category: "domestic",
        title: "整饬洛都农桑",
        description: "速办民务",
        targetLocationId: "loc_luodu",
        rewardMerit: 45,
        rewardSilver: 120,
        deadlineDays: 30,
        status: "accepted",
        issuedYear: state.year,
        issuedMonth: state.month,
        acceptedDay: state.totalDays,
      };
      state.activeMissions = state.activeMissions ?? {};
      state.activeMissions[player.id] = fastMission;
      state.totalDays += 6; // 6 / 30 = 0.20 <= 0.55 -> outstanding

      const res = completeCouncilMission(state, player.id, fastMission.id, { force: true });
      expect(res.ok).toBe(true);
      expect(res.assessmentGrade).toBe("outstanding");
      expect(res.counselPointsGained).toBe(3);
      expect(player.lastAssessmentGrade).toBe("outstanding");
      expect(player.counselPoints).toBe(3);

      // Slow completion -> competent (+1 counselPoint)
      const slowMission: CouncilMission = {
        ...fastMission,
        id: "mis_slow_02",
        acceptedDay: state.totalDays,
      };
      state.activeMissions[player.id] = slowMission;
      state.totalDays += 28; // 28 / 30 = 0.93 > 0.85 -> competent
      const slowRes = completeCouncilMission(state, player.id, slowMission.id, { force: true });
      expect(slowRes.ok).toBe(true);
      expect(slowRes.assessmentGrade).toBe("competent");
      expect(slowRes.counselPointsGained).toBe(1);
      expect(player.counselPoints).toBe(4);
    });

    it("runs 执笏廷辩 3-round court debate when challenged, executing memorial on win and deducting merit on loss", () => {
      const setupOpposedMemorialState = (): WorldState => {
        const s = freshState();
        const player = s.characters[s.playerCharId]!;
        const org = s.organizations["org_dayin_court"]!;
        const leader = s.characters[org.leaderId!]!;
        const censor = s.characters["char_lin_shuwen"]!;

        player.orgId = org.id;
        player.track = "court";
        player.rank = 2;
        player.counselPoints = 6;
        player.merit = 200;
        player.stats.politics = 60;
        player.stats.charm = 55;
        leader.affinityToPlayer = 10;

        // Censor chief strongly opposes player's memorial
        censor.factionOfficeId = "censor_chief";
        org.officeHolders = { ...(org.officeHolders ?? {}), censor_chief: censor.id };
        censor.affinityToPlayer = -35;
        censor.stats.intellect = 92;
        censor.stats.politics = 94;
        return s;
      };

      // Win path: request_governorship of loc_bianjing
      const winState = setupOpposedMemorialState();
      const winPlayer = winState.characters[winState.playerCharId]!;
      const winSubmit = submitMemorialWithCourtDebate(
        winState,
        { kind: "request_governorship", targetLocationId: "loc_bianjing" },
        new DeterministicRNG(4205)
      );
      expect(winSubmit.ok).toBe(true);
      expect(winSubmit.approvedImmediately).toBe(false);
      expect(winSubmit.challengerCharId).toBe("char_lin_shuwen");
      expect(winSubmit.debate).not.toBeNull();
      expect(winSubmit.debate!.stakeKind).toBe("court_debate");
      expect(winSubmit.debate!.maxRounds).toBe(3);
      expect(winState.pendingCourtMemorial).not.toBeNull();

      const meritBeforeWin = getCharacterMerit(winState, winPlayer.id);
      winState.pendingDebate!.composure = 1;
      winPlayer.stats.intellect = 98;
      winPlayer.stats.charm = 98;
      const winPlay = playDebateCard(
        winState,
        "righteous",
        undefined,
        undefined,
        new DeterministicRNG(4206)
      );
      expect(winPlay.finished).toBe(true);
      expect(winPlay.won).toBe(true);
      expect(winPlay.outcomeResult?.won).toBe(true);
      expect(winState.pendingCourtMemorial).toBeNull();
      expect(winState.locations["loc_bianjing"]!.rulerCharId).toBe(winPlayer.id);
      // Debate win awards +28 rhetoric merit and court memorial settlement awards +30 merit
      expect(getCharacterMerit(winState, winPlayer.id)).toBe(meritBeforeWin + 28 + 30);

      // Idempotent sync guard does not double-apply
      const idempotentSync = syncCourtMemorialDebateOutcome(winState, { won: true });
      expect(idempotentSync.applied).toBe(false);

      // Lose path: memorial rejected, merit deducted (-15), ruler unchanged
      const loseState = setupOpposedMemorialState();
      const losePlayer = loseState.characters[loseState.playerCharId]!;
      const prevRuler = loseState.locations["loc_bianjing"]!.rulerCharId;
      const loseSubmit = submitMemorialWithCourtDebate(
        loseState,
        { kind: "request_governorship", targetLocationId: "loc_bianjing" },
        new DeterministicRNG(4205)
      );
      expect(loseSubmit.ok).toBe(true);
      expect(loseSubmit.debate?.stakeKind).toBe("court_debate");

      const meritBeforeLose = getCharacterMerit(loseState, losePlayer.id);
      loseState.pendingDebate!.playerComposure = 1;
      loseState.pendingDebate!.composure = 999;
      loseState.pendingDebate!.round = 3;
      const losePlay = playDebateCard(
        loseState,
        "righteous",
        undefined,
        undefined,
        new DeterministicRNG(4207)
      );
      expect(losePlay.finished).toBe(true);
      expect(losePlay.won).toBe(false);
      expect(losePlay.outcomeResult?.won).toBe(false);
      expect(loseState.pendingCourtMemorial).toBeNull();
      expect(loseState.locations["loc_bianjing"]!.rulerCharId).toBe(prevRuler);
      expect(getCharacterMerit(loseState, losePlayer.id)).toBe(meritBeforeLose - 15);
    });

    it("enforces 推毂保举连坐 patronage bond and co-liability (-150 merit, -120 wealth, -1 rank) on poach betrayal and rebellion", () => {
      // Case A: Patron sponsors junior to R2 -> junior gets poached -> patron hit with co-liability
      const state = freshState();
      const courtOrg = state.organizations["org_dayin_court"]!;
      const patron = state.characters["char_lin_shuwen"]!;
      const junior = state.characters["char_npc_012"]!;

      patron.orgId = courtOrg.id;
      patron.rank = 3;
      patron.counselPoints = 6;
      patron.merit = 400;
      patron.wealth = 500;

      junior.orgId = courtOrg.id;
      junior.track = "court";
      junior.rank = 1;
      junior.factionOfficeId = null;

      const sponsorRes = sponsorSubordinatePromotion(state, junior.id, patron.id);
      expect(sponsorRes.ok).toBe(true);
      expect(sponsorRes.newRank).toBe(2);
      expect(junior.rank).toBe(2);
      expect(junior.patronCharId).toBe(patron.id);
      expect(patron.counselPoints).toBe(3);

      const patronBond = state.memoryGraph.find(
        (m) =>
          m.fromCharId === junior.id &&
          m.toCharId === patron.id &&
          m.type === "patron_protege"
      );
      expect(patronBond).toBeDefined();

      // Rival org poaches the R2 protege
      const rivalEnvoy = state.characters["char_xie_qingyan"]!;
      rivalEnvoy.stats.charm = 98;
      rivalEnvoy.stats.intellect = 96;
      rivalEnvoy.stats.politics = 96;
      junior.affinityToPlayer = 90;
      junior.officeResentment = 80;

      const poachOrgTreasuryBefore = courtOrg.treasury;
      const poachRes = poachCharacter(state, junior.id, rivalEnvoy.id);
      expect(poachRes.ok).toBe(true);
      expect(poachRes.poached).toBe(true);
      expect(poachRes.patronPenalizedId).toBe(patron.id);
      expect(patron.merit).toBe(250); // 400 - 150
      expect(patron.wealth).toBe(380); // 500 - 120
      expect(courtOrg.treasury).toBe(poachOrgTreasuryBefore + 120); // conserved fine -> org treasury
      expect(patron.rank).toBe(2); // 3 - 1 because traitor was R2+

      // Case B: Co-liability also triggers on defiant rebellion in relieveOfficerCommandWithPeerage
      const rebelState = freshState();
      const orgB = rebelState.organizations["org_dayin_court"]!;
      const sovB = rebelState.characters[orgB.leaderId!]!;
      const patronB = rebelState.characters["char_lin_shuwen"]!;
      const traitorB = rebelState.characters["char_yue_yunfei"]!;

      patronB.rank = 3;
      patronB.merit = 350;
      patronB.wealth = 400;
      traitorB.patronCharId = patronB.id;
      traitorB.rank = 3;
      traitorB.personality = {
        ...traitorB.personality,
        kingly: 5,
        righteous: 5,
        cautious: 5,
        hegemon: 98,
        martial: 95,
      };
      traitorB.affinityToPlayer = -60;
      traitorB.officeResentment = 90;
      rebelState.locations["loc_xiangyang"]!.ownerOrgId = orgB.id;
      rebelState.locations["loc_xiangyang"]!.rulerCharId = traitorB.id;

      const relRes = relieveOfficerCommandWithPeerage(rebelState, traitorB.id, 0, sovB.id);
      expect(relRes.ok).toBe(true);
      expect(relRes.complied).toBe(false);
      expect(patronB.merit).toBe(200); // 350 - 150
      expect(patronB.wealth).toBe(280); // 400 - 120
      expect(patronB.rank).toBe(2); // 3 - 1
    });
  });

  // =========================================================================
  // Suite 6: Four-Track Specials, 煮酒雅集 / 尺牍荐书 & v034_golden_save Compatibility
  // =========================================================================
  describe("6. Four-Track Specials, 煮酒雅集 / 尺牍荐书 & v034_golden_save.json Compatibility", () => {
    it("verifies Merchant border-grain salt vouchers (+22% & 0 slippage) and Imperial Merchant Charter", () => {
      const state = freshState();
      const merchant = state.characters["char_gu_yunxi"]!;
      const merchantOrg = state.organizations[merchant.orgId!]!;
      const frontier = state.locations["loc_yanmen"]!;
      const granaryBefore = frontier.granary;

      merchant.rank = 4;
      merchant.wealth = 10_000;
      merchant.saltVoucherCount = 0;
      merchant.honoraryAccolade = null;
      merchant.grantedPurpleGold = false;
      merchantOrg.granary = 5000;

      // Supply 1600 grain -> 4 salt vouchers
      const grainRes = supplyBorderGrainForSaltVoucher(state, frontier.id, 1600, merchant.id);
      expect(grainRes.ok).toBe(true);
      expect(grainRes.vouchersGained).toBe(4);
      expect(grainRes.grainSupplied).toBe(1600);
      expect(frontier.granary).toBe(granaryBefore + 1600);
      expect(merchant.saltVoucherCount).toBe(4);

      // Compare sellTradeGood preview without voucher vs actual sale with voucher on bulk salt (qty 20)
      const qty = 20;
      const noVoucherState = cloneWorldState(state);
      const noVoucherMerchant = noVoucherState.characters[merchant.id]!;
      noVoucherMerchant.saltVoucherCount = 0;
      const noVoucherPreview = sellTradeGood(
        noVoucherState,
        "loc_luodu",
        "item_salt_huai",
        qty,
        merchant.id,
        { previewOnly: true }
      );
      expect(noVoucherPreview.ok).toBe(true);
      expect(noVoucherPreview.slippageMultiplier).toBeLessThan(1);

      for (let i = 0; i < qty; i++) {
        merchant.treasures.push("item_salt_huai");
      }
      const voucherSale = sellTradeGood(state, "loc_luodu", "item_salt_huai", qty, merchant.id);
      expect(voucherSale.ok).toBe(true);
      expect(voucherSale.voucherConsumed).toBe(true);
      expect(voucherSale.slippageMultiplier).toBe(1);
      expect(voucherSale.unitPrice).toBeGreaterThan(
        Math.round(noVoucherPreview.unitPrice * 1.2)
      );
      expect(merchant.saltVoucherCount).toBe(3);

      // Claim Imperial Merchant Charter (consumes 3 vouchers + 1500 silver)
      const charterRes = claimImperialMerchantCharter(
        state,
        "org_dayin_court",
        1500,
        merchant.id
      );
      expect(charterRes.ok).toBe(true);
      expect(charterRes.costPaid).toBe(1500);
      expect(merchant.saltVoucherCount).toBe(0);
      expect(merchant.honoraryAccolade).toBe("imperial_merchant_charter");
      expect(merchant.grantedPurpleGold).toBe(true);
      expect(state.organizations["org_dayin_court"]!.imperialMerchantCharId).toBe(merchant.id);

      // Tariff exemption active on subsequent sale
      const exemptPreview = sellTradeGood(
        state,
        "loc_luodu",
        "item_salt_huai",
        5,
        merchant.id,
        { previewOnly: true }
      );
      expect(exemptPreview.tariffExempt).toBe(true);
      expect(exemptPreview.marketTax).toBe(0);
    });

    it("verifies Sect grantDharmaJadeSlip (disciple cap 4 -> 6 & 2-tile battle bond support) and holdNineProvincesSwordSummit", () => {
      const state = freshState();
      const master = state.characters["char_qingyun_zi"]!;
      const disciple = state.characters["char_duan_cangshan"]!;
      master.honoraryAccolade = null;
      disciple.honoraryAccolade = null;
      disciple.masterId = master.id;
      master.discipleIds = [disciple.id];

      expect(getMaxDiscipleCap(disciple)).toBe(4);
      // Self-grant of Dharma Jade Slip is rejected
      expect(grantDharmaJadeSlip(state, master.id, master.id).ok).toBe(false);

      const slipRes = grantDharmaJadeSlip(state, disciple.id, master.id);
      expect(slipRes.ok).toBe(true);
      expect(disciple.honoraryAccolade).toBe("dharma_jade_slip");
      expect(getMaxDiscipleCap(disciple)).toBe(6);

      // 2-tile battle bond support check via evaluateUnitBondSupport
      const makeUnit = (
        id: string,
        charId: string,
        team: "attacker" | "defender",
        x: number,
        y: number
      ): BattleUnit => ({
        id,
        team,
        isPlayerTeam: team === "attacker",
        charId,
        name: state.characters[charId]!.name,
        troopType: "sword_shield",
        troops: 1000,
        maxTroops: 1000,
        x,
        y,
        moveBudget: 4,
        maxMove: 4,
        acted: false,
        hidden: false,
        confusedTurns: 0,
        scalingWall: false,
        onWall: false,
        morale: 85,
        alive: true,
      });

      const atkUnit = makeUnit("u_atk", master.id, "attacker", 0, 0);
      const defUnit = makeUnit("u_def", "char_han_tieyi", "defender", 1, 0);
      // Bonded disciple (holding dharma_jade_slip) placed at Manhattan distance 2 from defender (3, 0)
      const bondedPartner = makeUnit("u_disciple", disciple.id, "attacker", 3, 0);
      const mockBattle = {
        units: [atkUnit, defUnit, bondedPartner],
      } as unknown as PendingBattleState;

      // With dharma_jade_slip -> 2-tile pincer bond activates
      const withSlipSupport = evaluateUnitBondSupport(state, mockBattle, atkUnit, defUnit);
      expect(withSlipSupport.pincerPartnerUnitId).toBe(bondedPartner.id);
      expect(withSlipSupport.bondKind).toBe("mentor");

      // Without dharma_jade_slip -> out of 1-tile range
      disciple.honoraryAccolade = null;
      const withoutSlipSupport = evaluateUnitBondSupport(state, mockBattle, atkUnit, defUnit);
      expect(withoutSlipSupport.pincerPartnerUnitId).toBeNull();

      // Nine Provinces Sword Summit
      master.stats.martial = 99;
      master.arts.combat = 5;
      master.health = 100;
      const fameBefore = master.fame;
      const wealthBefore = master.wealth;

      const summit = holdNineProvincesSwordSummit(state, master.id);
      expect(summit.ok).toBe(true);
      expect(summit.won).toBe(true);
      expect(summit.fameGained).toBe(45);
      expect(summit.silverGained).toBe(300);
      expect(master.honoraryAccolade).toBe("guardian_grandmaster");
      expect(master.grantedPurpleGold).toBe(true);
      expect(master.fame).toBe(fameBefore + 45);
      expect(master.wealth).toBe(wealthBefore + 300);

      // 90-day cooldown prevents immediate repeat
      expect(holdNineProvincesSwordSummit(state, master.id).ok).toBe(false);
    });

    it("verifies Outlaw black-iron bounty contract settlement and safe-conduct banner caravan immunity", () => {
      const state = freshState();
      const outlaw = state.characters["char_ye_wuying"]!;
      const patronOrg = state.organizations["org_shuofang_zhen"]!;
      const targetOrg = state.organizations["org_dayin_court"]!;
      const targetLoc = state.locations["loc_bianjing"]!;

      const warsBefore = [...patronOrg.atWarWith];
      const wealthBefore = outlaw.wealth;
      const patronTreasuryBefore = patronOrg.treasury;

      // Self-patron (patronOrgId === actor.orgId) rejected
      expect(
        acceptBlackIronBountyContract(state, targetOrg.id, targetLoc.id, outlaw.orgId, outlaw.id).ok
      ).toBe(false);

      const contractRes = acceptBlackIronBountyContract(
        state,
        targetOrg.id,
        targetLoc.id,
        patronOrg.id,
        outlaw.id
      );
      expect(contractRes.ok).toBe(true);
      expect(contractRes.contract).toBeDefined();
      expect(contractRes.contract!.rewardSilver).toBeGreaterThanOrEqual(650);
      expect(contractRes.contract!.rewardSilver).toBeLessThanOrEqual(1200);
      // Patron treasury escrowed up front (0 silver minted)
      expect(patronOrg.treasury).toBe(patronTreasuryBefore - contractRes.contract!.rewardSilver);

      // Duplicate contract on same city rejected
      expect(
        acceptBlackIronBountyContract(state, targetOrg.id, targetLoc.id, patronOrg.id, outlaw.id).ok
      ).toBe(false);

      // Defeating an unaffiliated bandit (defeatedOrgId: null) must NOT settle an anti-faction contract
      const wrongOrgSettle = settleBlackIronBountiesAtLocation(state, outlaw.id, targetLoc.id, {
        defeatedOrgId: null,
      });
      expect(wrongOrgSettle.settledCount).toBe(0);
      expect(wrongOrgSettle.totalSilver).toBe(0);

      const settleRes = settleBlackIronBountiesAtLocation(state, outlaw.id, targetLoc.id, {
        defeatedOrgId: targetOrg.id,
      });
      expect(settleRes.settledCount).toBe(1);
      expect(settleRes.totalSilver).toBe(contractRes.contract!.rewardSilver);
      expect(settleRes.contractIds).toContain(contractRes.contract!.id);
      expect(outlaw.wealth).toBe(wealthBefore + settleRes.totalSilver);
      // Strict conservation: patronTreasury + outlawWealth delta === 0
      expect(patronOrg.treasury + outlaw.wealth).toBe(patronTreasuryBefore + wealthBefore);
      // Covert settlement does not trigger open war
      expect(patronOrg.atWarWith).toEqual(warsBefore);

      // 30-day per-target-location cooldown blocks immediate re-accept
      expect(
        acceptBlackIronBountyContract(state, targetOrg.id, targetLoc.id, patronOrg.id, outlaw.id).ok
      ).toBe(false);

      // Safe-conduct banner eliminates regional caravan bandit hazard for 60 days
      const trader = state.characters["char_gu_yunxi"]!;
      trader.wealth = 1000;
      const regionId = targetLoc.regionId;
      expect(getCaravanBanditHazardRate(state, trader.id, regionId)).toBeGreaterThan(0);

      const bannerRes = issueSafeConductBanner(state, regionId, 240, trader.id);
      expect(bannerRes.ok).toBe(true);
      expect(bannerRes.feePaid).toBe(240);
      expect(bannerRes.expiresDay).toBe(state.totalDays + 60);
      expect(getCaravanBanditHazardRate(state, trader.id, regionId)).toBe(0);

      // After 61 days, immunity expires
      state.totalDays += 61;
      expect(getCaravanBanditHazardRate(state, trader.id, regionId)).toBeGreaterThan(0);
    });

    it("verifies hostLiteraryGathering awards 尺牍荐书 (fast-track changeTrack entry) and 六艺兵书手札 (+1 stat)", () => {
      const state = freshState();
      const player = state.characters[state.playerCharId]!;
      const yue = state.characters["char_yue_yunfei"]!;

      // Place player as wanderer in same city as 岳云飞 (rank 3, command 96, org_dayin_court)
      player.orgId = null;
      player.track = "court";
      player.rank = 0;
      player.wealth = 500;
      player.health = 100;
      player.fame = 320; // >= 280 -> recommendation fast-tracks to R2
      player.stats.command = 65;
      player.locationId = yue.locationId;
      yue.affinityToPlayer = 60;

      const gatherRes = hostLiteraryGathering(
        state,
        yue.id,
        "military_commentary",
        player.id
      );
      expect(gatherRes.ok).toBe(true);
      expect(gatherRes.affinityDelta).toBeGreaterThanOrEqual(12);
      expect(gatherRes.grantedRecommendationOrgId).toBe("org_dayin_court");
      expect(player.recommendationOrgIds).toContain("org_dayin_court");
      expect(gatherRes.boostedStat).toBe("command");
      expect(player.stats.command).toBe(66);

      // Fast-track entry into org_dayin_court consumes recommendation letter and skips R0
      const switchRes = changeTrack(state, player.id, "court", "org_dayin_court", {
        mode: "switch",
      });
      expect(switchRes.ok).toBe(true);
      expect(player.orgId).toBe("org_dayin_court");
      expect(player.rank).toBe(2);
      expect(player.recommendationOrgIds).not.toContain("org_dayin_court");
    });

    it("loads v034_golden_save.json with exact checksum and hydrates valid DaYinCanonIdentity for every character", () => {
      const raw = fs.readFileSync(GOLDEN_V034_SAVE_PATH, "utf8");
      const parsed = deserializeSave(raw);
      expect(parsed.checksum).toBe("da871a06");

      const restored = restoreWorldFromSave(parsed);
      attachPackCatalog(restored, BASE_CATALOG);

      expect(restored.pendingCourtMemorial).toBeNull();
      expect(Array.isArray(restored.blackIronBounties)).toBe(true);

      // All 34 locations hydrated with explicit settlementKind
      const restoredLocs = Object.values(restored.locations);
      expect(restoredLocs.length).toBe(34);
      for (const loc of restoredLocs) {
        expect(loc.settlementKind, `Missing hydrated settlementKind on ${loc.id}`).toBeTruthy();
      }

      // Every character resolves a complete, valid DaYinCanonIdentity
      const allChars = Object.values(restored.characters);
      expect(allChars.length).toBeGreaterThan(50);
      for (const ch of allChars) {
        const id = formatCharacterCanonIdentity(restored, ch.id);
        expect(id.gradeTitle.length).toBeGreaterThan(0);
        expect(id.realPostTitle.length).toBeGreaterThan(0);
        expect(id.compactPost).toBe(id.realPostTitle);
        expect(id.fullPatent.length).toBeGreaterThan(0);
        expect(["green_bronze", "crimson_silver", "purple_gold"]).toContain(id.attireTier);
        expect(Number.isFinite(id.commandCap)).toBe(true);
        expect(id.commandCap).toBeGreaterThanOrEqual(800);
      }

      // Also verify localized pack bundle resolves cleanly on golden save
      const enBundle = localizePackBundle(BASE_BUNDLE, "en");
      expect(enBundle.geography.locations.length).toBe(34);
    });
  });

  // =========================================================================
  // Suite 7: v0.42 Economy Conservation & State-Integrity Regression Guards
  // =========================================================================
  describe("7. Economy Conservation, Anti-Arbitrage & State-Integrity Regressions", () => {
    it("enforces 20-unit salt voucher cap, zero same-city buy->sell-back arbitrage, and sellTradeGood gear rejection", () => {
      const state = freshState();
      const player = state.characters[state.playerCharId]!;
      player.locationId = "loc_port_yangzhou";
      player.wealth = 50_000;
      player.saltVoucherCount = 3;
      const loc = state.locations["loc_port_yangzhou"]!;
      loc.marketStock["item_salt_huai"] = 100;
      loc.marketPrices["item_salt_huai"] = 50;

      // Same-city buy -> sell-back with salt vouchers yields strictly <= 0 profit and does not waste vouchers
      const wealthBefore = player.wealth;
      const buyRes = buyMarketItem(state, "item_salt_huai", 20);
      expect(buyRes.ok).toBe(true);
      const sellRes = sellMarketItem(state, "item_salt_huai", 20);
      expect(sellRes.ok).toBe(true);
      expect(player.wealth).toBeLessThanOrEqual(wealthBefore);
      expect(sellRes.revenue).toBeLessThanOrEqual(buyRes.totalCost);
      expect(player.saltVoucherCount).toBe(3);

      // 20-unit cap per voucher in sellTradeGood: 45 units with 1 voucher leaves 25 units with standard slippage
      player.saltVoucherCount = 1;
      for (let i = 0; i < 45; i++) {
        player.treasures.push("item_salt_huai");
      }
      const oneSlipSale = sellTradeGood(state, "loc_luodu", "item_salt_huai", 45, player.id);
      expect(oneSlipSale.ok).toBe(true);
      expect(oneSlipSale.voucherConsumed).toBe(true);
      expect(oneSlipSale.slippageMultiplier).toBeLessThan(1);
      expect(player.saltVoucherCount).toBe(0);

      // 45 units with 4 vouchers consumes ceil(45 / 20) = 3 vouchers
      player.saltVoucherCount = 4;
      for (let i = 0; i < 45; i++) {
        player.treasures.push("item_salt_huai");
      }
      const multiSlipSale = sellTradeGood(state, "loc_luodu", "item_salt_huai", 45, player.id);
      expect(multiSlipSale.ok).toBe(true);
      expect(multiSlipSale.slippageMultiplier).toBe(1);
      expect(player.saltVoucherCount).toBe(1);

      // sellTradeGood rejects weapons / armor / relics so gear resale caps cannot be bypassed
      const weaponId = Object.values(state.items).find((it) => it.kind === "weapon")!.id;
      player.treasures.push(weaponId);
      const gearReject = sellTradeGood(state, "loc_luodu", weaponId, 1, player.id);
      expect(gearReject.ok).toBe(false);
    });

    it("prevents non-sovereigns from draining org treasury/granary and guards free accolade grants & prime_equity_seal dividends", () => {
      const state = freshState();
      const merchantOrg = state.organizations["org_merchant_huaiyang"]!;
      const sov = state.characters[merchantOrg.leaderId!]!;
      const junior = Object.values(state.characters).find(
        (c) => c.alive && c.orgId === merchantOrg.id && c.id !== sov.id
      )!;
      merchantOrg.treasury = 10_000;
      merchantOrg.granary = 10_000;
      junior.rank = 1;
      junior.wealth = 0;
      junior.saltVoucherCount = 0;

      // Non-sovereign merchant with 0 wealth cannot drain org granary or treasury
      const grainAttempt = supplyBorderGrainForSaltVoucher(state, "loc_yanmen", 400, junior.id);
      expect(grainAttempt.ok).toBe(false);
      expect(merchantOrg.granary).toBe(10_000);
      expect(merchantOrg.treasury).toBe(10_000);

      const bannerAttempt = issueSafeConductBanner(state, "zhongzhou", 240, junior.id);
      expect(bannerAttempt.ok).toBe(false);
      expect(merchantOrg.treasury).toBe(10_000);

      // Charter/quest-only accolades cannot be freely granted by sovereign
      expect(grantHonoraryAccolade(state, junior.id, "imperial_merchant_charter", sov.id).ok).toBe(
        false
      );
      const sectOrg = state.organizations["org_sect_qingcheng"]!;
      const sectSov = state.characters[sectOrg.leaderId!]!;
      const sectOfficer = Object.values(state.characters).find(
        (c) => c.alive && c.orgId === sectOrg.id && c.id !== sectSov.id
      )!;
      expect(
        grantHonoraryAccolade(state, sectOfficer.id, "guardian_grandmaster", sectSov.id).ok
      ).toBe(false);
      expect(
        grantHonoraryAccolade(state, sectOfficer.id, "dharma_jade_slip", sectSov.id).ok
      ).toBe(false);

      // prime_equity_seal requires R2, costs 400 silver, and pays monthly +45 dividend from org.treasury (0 minted)
      expect(grantHonoraryAccolade(state, junior.id, "prime_equity_seal", sov.id).ok).toBe(false);
      junior.rank = 2;
      const orgTreasBefore = merchantOrg.treasury;
      const sealRes = grantHonoraryAccolade(state, junior.id, "prime_equity_seal", sov.id);
      expect(sealRes.ok).toBe(true);
      expect(merchantOrg.treasury).toBe(orgTreasBefore - 400);

      // Max 2 holders per org for prime_equity_seal
      const extraMerchants = Object.values(state.characters).filter(
        (c) => c.alive && c.orgId === merchantOrg.id && c.id !== junior.id
      );
      if (extraMerchants.length >= 2) {
        const m2 = extraMerchants[0]!;
        const m3 = extraMerchants[1]!;
        m2.rank = Math.max(m2.rank, 2);
        m3.rank = Math.max(m3.rank, 2);
        merchantOrg.treasury = 5000;
        expect(grantHonoraryAccolade(state, m2.id, "prime_equity_seal", sov.id).ok).toBe(true);
        expect(grantHonoraryAccolade(state, m3.id, "prime_equity_seal", sov.id).ok).toBe(false);
      }

      // Exact monthly dividend conservation: total silver (org.treasury + holder.wealth) delta === 0
      const divControl = cloneWorldState(state);
      for (const ch of Object.values(divControl.characters)) {
        if (ch.orgId === merchantOrg.id && ch.honoraryAccolade === "prime_equity_seal") {
          ch.honoraryAccolade = null;
        }
      }
      const divWithSeal = cloneWorldState(state);
      for (const ch of Object.values(divWithSeal.characters)) {
        if (ch.orgId === merchantOrg.id && ch.id !== junior.id) {
          ch.honoraryAccolade = null;
        }
      }
      runMonthlyAiTick(divControl, new DeterministicRNG(4299));
      runMonthlyAiTick(divWithSeal, new DeterministicRNG(4299));
      expect(
        divWithSeal.characters[junior.id]!.wealth - divControl.characters[junior.id]!.wealth
      ).toBe(45);
      expect(
        divControl.organizations[merchantOrg.id]!.treasury -
          divWithSeal.organizations[merchantOrg.id]!.treasury
      ).toBe(45);
      expect(
        divWithSeal.organizations[merchantOrg.id]!.treasury +
          divWithSeal.characters[junior.id]!.wealth
      ).toBe(
        divControl.organizations[merchantOrg.id]!.treasury +
          divControl.characters[junior.id]!.wealth
      );
      expect(orgTreasBefore).toBeGreaterThanOrEqual(400);
    });

    it("prevents landless defiant officers from spawning 0-land orgs at HQ, enforces single vacant-throne sovereign, and validates active officeHolders", () => {
      const state = freshState();
      const courtOrg = state.organizations["org_dayin_court"]!;
      const sov = state.characters[courtOrg.leaderId!]!;
      const officer = state.characters["char_zhao_mingzhe"]!;

      officer.orgId = courtOrg.id;
      officer.rank = 3;
      officer.locationId = courtOrg.hqLocationId;
      // Ensure officer governs 0 cities and holds only a military office
      for (const loc of Object.values(state.locations)) {
        if (loc.rulerCharId === officer.id) {
          loc.rulerCharId = sov.id;
        }
      }
      expect(appointFactionOffice(state, officer.id, "privy_commissioner", sov.id).ok).toBe(true);
      officer.personality = {
        ...officer.personality,
        kingly: 5,
        righteous: 5,
        cautious: 5,
        hegemon: 98,
        martial: 95,
      };
      officer.affinityToPlayer = -70;
      officer.officeResentment = 90;

      const orgCountBefore = Object.keys(state.organizations).length;
      const relRes = relieveOfficerCommandWithPeerage(state, officer.id, 0, sov.id);
      expect(relRes.ok).toBe(true);
      expect(relRes.complied).toBe(false);
      expect(relRes.rebelOrgId).toBeUndefined();
      expect(Object.keys(state.organizations).length).toBe(orgCountBefore);
      expect(state.locations[courtOrg.hqLocationId]!.ownerOrgId).toBe(courtOrg.id);
      expect(officer.orgId).toBeNull();
      expect(officer.factionOfficeId).toBeNull();

      // Vacant throne: only the single top deterministic R4 (fame, then id) is acting sovereign
      const vacantState = freshState();
      const vOrg = vacantState.organizations["org_dayin_court"]!;
      const oldLeader = vacantState.characters[vOrg.leaderId!]!;
      oldLeader.alive = false;
      const r4High = vacantState.characters["char_lin_shuwen"]!;
      const r4Low = vacantState.characters["char_yue_yunfei"]!;
      r4High.orgId = vOrg.id;
      r4High.rank = 4;
      r4High.fame = 9000;
      r4Low.orgId = vOrg.id;
      r4Low.rank = 4;
      r4Low.fame = 1000;
      expect(isCharacterOrgSovereign(vacantState, r4High.id)).toBe(true);
      expect(isCharacterOrgSovereign(vacantState, r4Low.id)).toBe(false);

      // Stale factionOfficeId without matching org.officeHolders yields null & 0 command cap bonus
      r4Low.factionOfficeId = "privy_commissioner";
      const capWithStale = getCharacterCommandCap(vacantState, r4Low.id);
      expect(resolveEffectiveFactionOfficeId(vacantState, r4Low)).toBeNull();
      r4Low.factionOfficeId = null;
      expect(getCharacterCommandCap(vacantState, r4Low.id)).toBe(capWithStale);
    });

    it("prunes expired black-iron bounties with escrow refund, grades legacy missions without acceptedDay as competent, and keeps 幕府 out of i18n locales", () => {
      const state = freshState();
      const outlaw = state.characters["char_ye_wuying"]!;
      const patronOrg = state.organizations["org_shuofang_zhen"]!;
      const targetOrg = state.organizations["org_dayin_court"]!;
      const targetLoc = state.locations["loc_bianjing"]!;

      const treasBefore = patronOrg.treasury;
      const acceptRes = acceptBlackIronBountyContract(
        state,
        targetOrg.id,
        targetLoc.id,
        patronOrg.id,
        outlaw.id
      );
      expect(acceptRes.ok).toBe(true);
      expect(patronOrg.treasury).toBe(treasBefore - acceptRes.contract!.rewardSilver);

      // Expire the contract and run monthly tick -> pruned and exact escrow refunded
      const refundExpected = acceptRes.contract!.rewardSilver;
      state.totalDays = acceptRes.contract!.expiresDay + 5;
      const contractId = acceptRes.contract!.id;
      const controlNoBounty = cloneWorldState(state);
      controlNoBounty.blackIronBounties = [];
      runMonthlyAiTick(state, new DeterministicRNG(4300));
      runMonthlyAiTick(controlNoBounty, new DeterministicRNG(4300));
      expect((state.blackIronBounties ?? []).some((b) => b.id === contractId)).toBe(false);
      expect(
        state.organizations[patronOrg.id]!.treasury -
          controlNoBounty.organizations[patronOrg.id]!.treasury
      ).toBe(refundExpected);

      // Legacy mission without acceptedDay grades as competent (not outstanding)
      const player = state.characters[state.playerCharId]!;
      player.orgId = "org_dayin_court";
      player.track = "court";
      player.rank = 2;
      const legacyMission: CouncilMission = {
        id: "mis_legacy_no_day",
        orgId: "org_dayin_court",
        category: "domestic",
        title: "Legacy Mission",
        description: "Legacy",
        targetLocationId: "loc_luodu",
        rewardMerit: 30,
        rewardSilver: 80,
        deadlineDays: 30,
        status: "accepted",
        issuedYear: state.year,
        issuedMonth: state.month,
      };
      state.activeMissions = state.activeMissions ?? {};
      state.activeMissions[player.id] = legacyMission;
      const legRes = completeCouncilMission(state, player.id, legacyMission.id, { force: true });
      expect(legRes.ok).toBe(true);
      expect(legRes.assessmentGrade).toBe("competent");

      // Zero 幕府 in src/i18n/locales across all 4 locales
      for (const locale of SUPPORTED_LOCALES) {
        const localeFiles = readJsonFilesRecursively(path.join(LOCALES_DIR, locale));
        for (const [rel, raw] of Object.entries(localeFiles)) {
          expect(raw, `src/i18n/locales/${locale}/${rel} contains 幕府`).not.toContain("幕府");
        }
      }
    });

    it("caps active black-iron bounties per contractor at 3 and requires hostile non-allied auto-patron", () => {
      const state = freshState();
      const outlaw = state.characters["char_ye_wuying"]!;
      const targetOrg = state.organizations["org_dayin_court"]!;
      const courtLocs = Object.values(state.locations).filter(
        (l) => l.ownerOrgId === targetOrg.id
      );
      expect(courtLocs.length).toBeGreaterThanOrEqual(4);

      // Neutralize/ally every third-party org relative to targetOrg so none is hostile
      const thirdPartyTreasuriesBefore: Record<string, number> = {};
      for (const org of Object.values(state.organizations)) {
        if (org.id === targetOrg.id || org.id === outlaw.orgId) continue;
        org.atWarWith = org.atWarWith.filter((id) => id !== targetOrg.id);
        targetOrg.atWarWith = targetOrg.atWarWith.filter((id) => id !== org.id);
        org.relations[targetOrg.id] = 25;
        targetOrg.relations[org.id] = 25;
        thirdPartyTreasuriesBefore[org.id] = org.treasury;
      }

      // Auto-select patron with no hostile third party -> falls back to target-treasury raid bounty
      const fallbackRes = acceptBlackIronBountyContract(
        state,
        targetOrg.id,
        courtLocs[0]!.id,
        null,
        outlaw.id
      );
      expect(fallbackRes.ok).toBe(true);
      expect(fallbackRes.contract!.patronOrgId).toBeNull();
      expect(fallbackRes.contract!.escrowedSilver).toBe(0);
      for (const [orgId, before] of Object.entries(thirdPartyTreasuriesBefore)) {
        expect(state.organizations[orgId]!.treasury).toBe(before);
      }

      // Allied org even with negative relation must never be auto-picked as patron
      const shuofang = state.organizations["org_shuofang_zhen"]!;
      shuofang.allies = Array.from(new Set([...shuofang.allies, targetOrg.id]));
      shuofang.relations[targetOrg.id] = -40;
      const alliedTreasBefore = shuofang.treasury;
      const alliedSkipRes = acceptBlackIronBountyContract(
        state,
        targetOrg.id,
        courtLocs[1]!.id,
        null,
        outlaw.id
      );
      expect(alliedSkipRes.ok).toBe(true);
      expect(alliedSkipRes.contract!.patronOrgId).toBeNull();
      expect(shuofang.treasury).toBe(alliedTreasBefore);

      // Hostile non-allied org IS auto-picked as patron
      shuofang.allies = shuofang.allies.filter((id) => id !== targetOrg.id);
      targetOrg.allies = targetOrg.allies.filter((id) => id !== shuofang.id);
      shuofang.treasury = 5000;
      const hostileRes = acceptBlackIronBountyContract(
        state,
        targetOrg.id,
        courtLocs[2]!.id,
        null,
        outlaw.id
      );
      expect(hostileRes.ok).toBe(true);
      expect(hostileRes.contract!.patronOrgId).toBe(shuofang.id);
      expect(hostileRes.contract!.escrowedSilver).toBeGreaterThan(0);

      // 4th simultaneous active contract for same contractor must be rejected (cap <= 3)
      const fourthRes = acceptBlackIronBountyContract(
        state,
        targetOrg.id,
        courtLocs[3]!.id,
        null,
        outlaw.id
      );
      expect(fourthRes.ok).toBe(false);
    });
  });
});
