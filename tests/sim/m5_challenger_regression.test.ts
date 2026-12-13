import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runDailyAiTick, runMonthlyAiTick } from "../../src/sim/agentAi";
import {
  BATTLE_SUMMER_FIRE_TURNS,
  completeBattle,
  deployLadder,
  endBattlePlayerTurn,
  fireAttack,
  getActiveBattle,
  getBattleTile,
  moveBattleUnit,
  startBattle,
  stepBattleAiTurn,
  syncBattleDuelCutIn,
  triggerBattleDuelCutIn,
} from "../../src/sim/battle";
import {
  changeTrack,
  closeCouncil,
  grantConcurrentTitle,
  issueDelegationPolicy,
  openCouncil,
  promoteCharacter,
} from "../../src/sim/career";
import {
  applyDuelFateChoice,
  commitStancesAndResolve,
  completeDuel,
  getActiveDuel,
  moveDuelUnit,
  playDuelCard,
  startDuel,
  stepDuelAiTurn,
  strikeDuelProp,
  type DuelStance,
} from "../../src/sim/duel";
import {
  dispatchCaravanSquad,
  executeDomesticAction,
  recalculateMarketPrices,
  settleCaravan,
} from "../../src/sim/economy";
import { startEvent, submitChoice } from "../../src/sim/interpreter/vm";
import {
  applyLegacyInheritance,
  resolveDefeatAdventure,
} from "../../src/sim/memoryGraph";
import { LocalClassicalNarrativeProvider } from "../../src/sim/narrative";
import {
  buildPackBundleFromRawFiles,
  createWorldFromPack,
  injectCustomCharacter,
} from "../../src/sim/packLoader";
import { playDebateCard, scoutDebateTarget, startDebate } from "../../src/sim/rhetoric";
import { DeterministicRNG } from "../../src/sim/rng";
import {
  deserializeSave,
  MissingPackError,
  restoreWorldFromSave,
  serializeSave,
  validateSaveCompatibility,
} from "../../src/sim/saveLoad";
import {
  getCharacterPassAccessOrgIds,
  pathfind,
  resolveInterception,
  startPlayerTravel,
  tickDay,
} from "../../src/sim/timeEngine";
import { platformBridge } from "../../src/platform/bridge";
import type { EventScript, SimHooks, WorldState } from "../../src/sim/types";

const DAYIN_PACK_DIR = path.resolve(__dirname, "../../packs/dayin-core");

function loadDayinRawFiles(): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (dir: string, relBase: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.name.endsWith(".json")) {
        files[rel] = fs.readFileSync(full, "utf8");
      }
    }
  };
  walk(DAYIN_PACK_DIR, "");
  return files;
}

const DAYIN_RAW = loadDayinRawFiles();

function makeDayinWorld(scenarioId: "epic_crack" | "shuffled_chaos", seed: number): WorldState {
  const bundle = buildPackBundleFromRawFiles(DAYIN_RAW);
  return createWorldFromPack(bundle, { scenarioId, seed });
}

function buildSyntheticModRawFiles(): Record<string, string> {
  const manifest = {
    id: "nebula-mod",
    name: "星海群雄传",
    version: "0.9.1",
    author: "Challenger",
    description: "完全独立于 dayin-core 的架空模组",
    startYear: 901,
    startMonth: 2,
    startDay: 1,
    mapWidth: 1200,
    mapHeight: 800,
    scenarios: [
      {
        id: "nebula_canon",
        name: "星海初裂",
        description: "架空正史剧本",
        mode: "canonical",
        defaultPlayerCharId: "c_neb_hero",
        initialFlags: { mod_started: true },
        initialVars: { chaos_meter: 10 },
      },
      {
        id: "nebula_chaos",
        name: "星海乱局",
        description: "架空洗牌剧本",
        mode: "shuffled",
        defaultPlayerCharId: "c_neb_hero",
      },
    ],
    seasonalParams: {
      spring: { months: [1, 2, 3], conscriptionThreshold: 300, minHarvestMultiplier: 0.7 },
      summer: { months: [4, 5, 6], movementMultiplier: 0.75, fireSpreadMultiplier: 0.25 },
      autumn: { months: [7, 8, 9], harvestMultiplier: 1.3, aiExpeditionWeight: 1.5 },
      winter: { months: [10, 11, 12], upkeepMultiplier: 2, iceCrossable: true },
    },
    eventFiles: ["events/custom_arc.json"],
    narrativeFile: "narrative.json",
  };

  const geography = {
    regions: [
      {
        id: "reg_north",
        name: "北漠星原",
        description: "北方草原",
        climateZone: "steppe",
        pigmentTheme: { primary: "#445566", secondary: "#778899", accent: "#cc9933" },
        specialties: ["it_spice"],
        baseTaxRate: 0.14,
        troopAffinity: ["heavy_cavalry", "halberd"],
      },
      {
        id: "reg_south",
        name: "南湾云泽",
        description: "南方水乡",
        climateZone: "humid",
        pigmentTheme: { primary: "#336655", secondary: "#669988", accent: "#ddaa44" },
        specialties: ["it_silk"],
        baseTaxRate: 0.18,
        troopAffinity: ["sword_shield", "crossbow"],
      },
    ],
    locations: [
      {
        id: "l_capital",
        name: "天枢城",
        regionId: "reg_north",
        type: "city",
        x: 300,
        y: 300,
        description: "北境王城",
        ownerOrgId: "o_empire",
        rulerCharId: "c_neb_emperor",
        population: 60000,
        basePopulationCap: 120000,
        prosperity: 70,
        order: 75,
        granary: 8000,
        treasury: 6000,
        garrisonTroops: { sword_shield: 1200, halberd: 800 },
        totalGarrison: 2000,
        specialtyGoods: ["it_spice"],
        marketPrices: {},
        marketStock: {},
        tags: ["imperial_capital"],
      },
      {
        id: "l_pass",
        name: "铁门关",
        regionId: "reg_north",
        type: "pass",
        x: 500,
        y: 320,
        description: "雄关",
        ownerOrgId: "o_empire",
        rulerCharId: "c_neb_hero",
        population: 18000,
        basePopulationCap: 40000,
        prosperity: 50,
        order: 65,
        granary: 4000,
        treasury: 3000,
        garrisonTroops: { halberd: 1000, crossbow: 500 },
        totalGarrison: 1500,
        specialtyGoods: ["it_spice"],
        marketPrices: {},
        marketStock: {},
        tags: ["frontier"],
      },
      {
        id: "l_port",
        name: "沧溟港",
        regionId: "reg_south",
        type: "port",
        x: 750,
        y: 450,
        description: "自由海港",
        ownerOrgId: "o_guild",
        rulerCharId: "c_neb_merchant",
        population: 45000,
        basePopulationCap: 95000,
        prosperity: 82,
        order: 70,
        granary: 5000,
        treasury: 9000,
        garrisonTroops: { sword_shield: 900 },
        totalGarrison: 900,
        specialtyGoods: ["it_silk"],
        marketPrices: {},
        marketStock: {},
        tags: ["trade_hub"],
      },
      {
        id: "l_sect",
        name: "听雪峰",
        regionId: "reg_south",
        type: "sect",
        x: 620,
        y: 560,
        description: "剑宗圣地",
        ownerOrgId: "o_sect",
        rulerCharId: "c_neb_master",
        population: 12000,
        basePopulationCap: 30000,
        prosperity: 60,
        order: 85,
        granary: 3500,
        treasury: 4000,
        garrisonTroops: { dead_squad: 400 },
        totalGarrison: 400,
        specialtyGoods: ["it_tea"],
        marketPrices: {},
        marketStock: {},
        sectManuals: ["it_manual_star"],
        tags: ["sect"],
      },
      {
        id: "l_stronghold",
        name: "黑风崖",
        regionId: "reg_north",
        type: "stronghold",
        x: 420,
        y: 180,
        description: "绿林寨",
        ownerOrgId: "o_outlaw",
        rulerCharId: "c_neb_outlaw",
        population: 14000,
        basePopulationCap: 35000,
        prosperity: 40,
        order: 45,
        granary: 3000,
        treasury: 3200,
        garrisonTroops: { dead_squad: 600, sword_shield: 400 },
        totalGarrison: 1000,
        specialtyGoods: ["it_spice"],
        marketPrices: {},
        marketStock: {},
        tags: ["outlaw"],
      },
      {
        id: "l_ferry",
        name: "寒江渡",
        regionId: "reg_south",
        type: "ferry",
        x: 600,
        y: 380,
        description: "渡口",
        ownerOrgId: "o_empire",
        rulerCharId: "c_neb_emperor",
        population: 22000,
        basePopulationCap: 50000,
        prosperity: 58,
        order: 62,
        granary: 3800,
        treasury: 2800,
        garrisonTroops: { sword_shield: 800 },
        totalGarrison: 800,
        specialtyGoods: ["it_silk"],
        marketPrices: {},
        marketStock: {},
        tags: [],
      },
    ],
    roads: [
      { id: "r_1", from: "l_capital", to: "l_pass", distance: 60, terrain: "plain" },
      { id: "r_2", from: "l_pass", to: "l_ferry", distance: 55, terrain: "river" },
      { id: "r_3", from: "l_ferry", to: "l_port", distance: 70, terrain: "coast" },
      { id: "r_4", from: "l_port", to: "l_sect", distance: 65, terrain: "mountain" },
      { id: "r_5", from: "l_capital", to: "l_stronghold", distance: 80, winterIceOnly: true, terrain: "river" },
    ],
    trails: [
      { id: "t_1", from: "l_capital", to: "l_stronghold", distance: 45, terrain: "mountain" },
      { id: "t_2", from: "l_pass", to: "l_sect", distance: 90, terrain: "forest" },
    ],
  };

  const organizations = {
    tracks: [
      {
        id: "court",
        name: "星朝军府",
        description: "朝廷官军",
        ranks: [
          { rank: 0, title: "百夫长", stipend: 40, authority: ["patrol"] },
          { rank: 1, title: "校尉", stipend: 90, authority: ["council"] },
          { rank: 2, title: "镇守", stipend: 180, authority: ["delegate_policy"] },
          { rank: 3, title: "统帅", stipend: 300, authority: ["command_army"] },
          { rank: 4, title: "天柱王", stipend: 500, authority: ["declare_war"] },
        ],
      },
      {
        id: "sect",
        name: "星辰剑阁",
        description: "江湖门派",
        ranks: [
          { rank: 0, title: "剑童", stipend: 25, authority: ["train"] },
          { rank: 1, title: "剑士", stipend: 60, authority: ["council"] },
          { rank: 2, title: "真传", stipend: 120, authority: ["delegate_policy"] },
          { rank: 3, title: "护法", stipend: 220, authority: ["recruit_disciple"] },
          { rank: 4, title: "阁主", stipend: 400, authority: ["call_alliance"] },
        ],
      },
      {
        id: "merchant",
        name: "沧溟商会",
        description: "商帮",
        ranks: [
          { rank: 0, title: "行商", stipend: 30, authority: ["trade_local"] },
          { rank: 1, title: "管事", stipend: 80, authority: ["council"] },
          { rank: 2, title: "掌柜", stipend: 170, authority: ["delegate_policy"] },
          { rank: 3, title: "大班", stipend: 320, authority: ["fund_faction"] },
          { rank: 4, title: "巨贾", stipend: 580, authority: ["control_routes"] },
        ],
      },
      {
        id: "outlaw",
        name: "黑风盟",
        description: "绿林",
        ranks: [
          { rank: 0, title: "山卒", stipend: 25, authority: ["raid"] },
          { rank: 1, title: "寨主", stipend: 70, authority: ["council"] },
          { rank: 2, title: "大当家", stipend: 150, authority: ["delegate_policy"] },
          { rank: 3, title: "副盟主", stipend: 260, authority: ["uprising"] },
          { rank: 4, title: "绿林盟主", stipend: 450, authority: ["topple_court"] },
        ],
      },
    ],
    crossTrackRules: [
      {
        id: "rule_mod_retainer",
        name: "天枢客卿",
        fromTracks: ["sect", "outlaw"],
        toTrack: "court",
        isConcurrent: true,
        description: "宗门兼职朝廷客卿",
      },
    ],
    organizations: [
      {
        id: "o_empire",
        name: "星朝",
        track: "court",
        leaderId: "c_neb_emperor",
        hqLocationId: "l_capital",
        color: "#aa3333",
        bannerSymbol: "星",
        description: "北方正统王朝",
        treasury: 10000,
        granary: 12000,
        relations: { o_outlaw: -60, o_guild: 55 },
        atWarWith: ["o_outlaw"],
        allies: ["o_guild"],
      },
      {
        id: "o_sect",
        name: "听雪剑派",
        track: "sect",
        leaderId: "c_neb_master",
        hqLocationId: "l_sect",
        color: "#336688",
        bannerSymbol: "雪",
        description: "南疆剑派",
        treasury: 5000,
        granary: 4000,
        relations: { o_empire: 20 },
        atWarWith: [],
        allies: [],
      },
      {
        id: "o_guild",
        name: "沧溟商行",
        track: "merchant",
        leaderId: "c_neb_merchant",
        hqLocationId: "l_port",
        color: "#aa8833",
        bannerSymbol: "溟",
        description: "海上商盟",
        treasury: 15000,
        granary: 5000,
        relations: { o_empire: 55 },
        atWarWith: [],
        allies: ["o_empire"],
      },
      {
        id: "o_outlaw",
        name: "黑风山寨",
        track: "outlaw",
        leaderId: "c_neb_outlaw",
        hqLocationId: "l_stronghold",
        color: "#554433",
        bannerSymbol: "风",
        description: "绿林寨主",
        treasury: 4000,
        granary: 4000,
        relations: { o_empire: -60 },
        atWarWith: ["o_empire"],
        allies: [],
      },
    ],
  };

  const makeChar = (
    id: string,
    name: string,
    track: "court" | "sect" | "merchant" | "outlaw",
    orgId: string,
    rank: number,
    locId: string,
    isCore = true
  ) => ({
    id,
    name,
    gender: "male" as const,
    age: 26,
    health: 100,
    maxHealth: 100,
    alive: true,
    isCore,
    bio: `${name}生平`,
    stats: { martial: 75, command: 72, intellect: 70, politics: 65, charm: 68 },
    arts: { combat: 3, tactics: 3, commerce: 3, governance: 3, rhetoric: 3, stealth: 3 },
    traits: [],
    personality: {
      kingly: 60,
      hegemon: 50,
      righteous: 70,
      greedy: 30,
      martial: 70,
      cautious: 40,
      vengeful: 35,
    },
    wealth: 1500,
    treasures: ["it_blade_nova"],
    innerArts: ["ia_starlight"],
    martialCards: ["mc_nova_slash", "mc_star_push", "mc_iron_guard", "mc_void_step"],
    track,
    orgId,
    rank,
    concurrentTitles: [],
    locationId: locId,
    portraitGene: {
      faceShape: 1,
      eyeStyle: 1,
      browStyle: 1,
      noseStyle: 1,
      mouthStyle: 1,
      hairStyle: 2,
      beardStyle: 0,
      skinTone: 1,
      hairColor: 0,
      outfitStyle: "court_general",
    },
    affinityToPlayer: 10,
    fame: 120,
    infamy: 10,
    swornSiblings: [],
    heirIds: [],
    discipleIds: [],
    masterId: null,
  });

  const characters = [
    {
      ...makeChar("c_neb_hero", "陆星寒", "court", "o_empire", 2, "l_pass"),
      swornSiblings: ["c_neb_ally"],
      discipleIds: ["c_neb_disciple"],
    },
    makeChar("c_neb_emperor", "萧天枢", "court", "o_empire", 4, "l_capital"),
    makeChar("c_neb_ally", "沈青崖", "court", "o_empire", 1, "l_pass"),
    makeChar("c_neb_disciple", "林初雪", "sect", "o_sect", 1, "l_sect"),
    makeChar("c_neb_master", "白听雪", "sect", "o_sect", 4, "l_sect"),
    makeChar("c_neb_merchant", "顾沧溟", "merchant", "o_guild", 4, "l_port"),
    makeChar("c_neb_outlaw", "雷黑风", "outlaw", "o_outlaw", 4, "l_stronghold"),
    makeChar("c_neb_rogue", "夜无声", "outlaw", "o_outlaw", 2, "l_ferry"),
    makeChar("c_neb_trader2", "周云帆", "merchant", "o_guild", 2, "l_ferry", false),
    makeChar("c_neb_disc2", "叶寒枝", "sect", "o_sect", 2, "l_sect", false),
  ];

  const martialWar = {
    innerArts: [
      {
        id: "ia_starlight",
        name: "星辉诀",
        qiRegen: 2,
        maxQiBonus: 3,
        passive: "stance_master",
        description: "星海内功",
        tier: 2,
      },
      {
        id: "ia_broken_star",
        name: "残星诀",
        qiRegen: 2,
        maxQiBonus: 2,
        passive: "crippled_surge",
        description: "断臂绝学心法",
        tier: 2,
      },
    ],
    martialCards: [
      {
        id: "mc_nova_slash",
        name: "星陨斩",
        apCost: 1,
        qiCost: 0,
        stance: "pojun",
        range: 1,
        damage: 20,
        knockback: 0,
        effect: "none",
        description: "基础斩击",
        tier: 1,
      },
      {
        id: "mc_star_push",
        name: "星震掌",
        apCost: 1,
        qiCost: 1,
        stance: "pojun",
        range: 1,
        damage: 18,
        knockback: 1,
        effect: "knockback",
        description: "击退",
        tier: 2,
      },
      {
        id: "mc_iron_guard",
        name: "星盾式",
        apCost: 1,
        qiCost: 0,
        stance: "xuanwu",
        range: 1,
        damage: 10,
        knockback: 0,
        effect: "guard_12",
        description: "防御",
        tier: 1,
      },
      {
        id: "mc_void_step",
        name: "虚空步",
        apCost: 1,
        qiCost: 1,
        stance: "lingshe",
        range: 2,
        damage: 16,
        knockback: 0,
        effect: "dash_bleed",
        description: "残躯突进",
        tier: 2,
      },
    ],
    troopTypes: [
      {
        id: "sword_shield",
        name: "星盾卒",
        attack: 24,
        defense: 34,
        speed: 2,
        range: 1,
        upkeep: 2,
        strongAgainst: ["crossbow"],
        weakAgainst: ["heavy_cavalry"],
        canScaleWalls: false,
        canOperateRam: true,
        canDeployLadder: false,
        description: "盾兵",
      },
      {
        id: "halberd",
        name: "星戟卫",
        attack: 28,
        defense: 28,
        speed: 2,
        range: 1,
        upkeep: 2,
        strongAgainst: ["heavy_cavalry", "dead_squad"],
        weakAgainst: ["crossbow"],
        canScaleWalls: false,
        canOperateRam: false,
        canDeployLadder: true,
        description: "长戟",
      },
      {
        id: "crossbow",
        name: "连弩营",
        attack: 30,
        defense: 15,
        speed: 2,
        range: 3,
        upkeep: 3,
        strongAgainst: ["halberd"],
        weakAgainst: ["sword_shield"],
        canScaleWalls: false,
        canOperateRam: false,
        canDeployLadder: false,
        description: "弩手",
      },
      {
        id: "heavy_cavalry",
        name: "铁星骑",
        attack: 38,
        defense: 25,
        speed: 4,
        range: 1,
        upkeep: 5,
        strongAgainst: ["sword_shield"],
        weakAgainst: ["halberd"],
        canScaleWalls: false,
        canOperateRam: false,
        canDeployLadder: false,
        description: "重骑",
      },
      {
        id: "dead_squad",
        name: "夜影死士",
        attack: 32,
        defense: 16,
        speed: 3,
        range: 1,
        upkeep: 4,
        strongAgainst: ["crossbow"],
        weakAgainst: ["halberd"],
        canScaleWalls: true,
        canOperateRam: false,
        canDeployLadder: false,
        description: "死士",
      },
    ],
    stratagems: [
      { id: "st_fire", name: "星火焚营", cost: 20, effect: "ignite_wind", description: "火攻" },
    ],
    items: [
      {
        id: "it_blade_nova",
        name: "星辰刃",
        kind: "weapon",
        basePrice: 300,
        tier: 2,
        statBonus: { martial: 6 },
        description: "模组神兵",
      },
      {
        id: "it_spice",
        name: "北漠香料",
        kind: "specialty",
        basePrice: 55,
        tier: 1,
        affinityValue: 12,
        description: "特产",
      },
      {
        id: "it_silk",
        name: "云泽素绸",
        kind: "specialty",
        basePrice: 75,
        tier: 1,
        affinityValue: 15,
        description: "特产",
      },
      {
        id: "it_tea",
        name: "听雪茶",
        kind: "gift",
        basePrice: 40,
        tier: 1,
        affinityValue: 10,
        description: "赠礼",
      },
      {
        id: "it_manual_star",
        name: "星辰剑谱",
        kind: "manual",
        basePrice: 500,
        tier: 2,
        grantsCardId: "mc_void_step",
        description: "剑谱",
      },
    ],
    traits: [
      { id: "tr_scar_neb", name: "星痕", category: "scar", description: "疤痕" },
      {
        id: "tr_imp_neb",
        name: "左腕折损",
        category: "impairment",
        statMods: { martial: -5 },
        description: "残缺",
      },
    ],
  };

  const events = {
    events: [
      {
        id: "evt_neb_start",
        title: "星海风云初起",
        category: "epic",
        once: true,
        priority: 10,
        trigger: { op: "flag_is", flag: "mod_started", value: true },
        scopes: {
          envoy: {
            target: "character",
            filter: { op: "not", clause: { op: "is_player" } },
            sortBy: "fame",
            limit: 1,
          },
        },
        steps: [
          {
            op: "dialogue",
            speakerRef: "$envoy",
            templateKey: "mod.greeting",
            params: { detail: "北境急报" },
          },
          {
            op: "choice",
            prompt: "如何回应星海变局？",
            options: [
              {
                id: "opt_accept",
                textKey: "mod.opt_accept",
                text: "整军备战，立功星朝",
                effects: [
                  { op: "set_flag", flag: "nebula_mobilized", value: true },
                  { op: "modify_stat", stat: "command", delta: 2 },
                  {
                    op: "add_memory",
                    from: "$envoy",
                    to: "player",
                    type: "mentored",
                    weight: 25,
                    noteKey: "memory.mod_pact",
                  },
                ],
              },
              {
                id: "opt_ignore",
                textKey: "mod.opt_ignore",
                text: "静观其变",
                effects: [{ op: "set_var", name: "chaos_meter", delta: 5 }],
              },
            ],
          },
          {
            op: "emit_rumor",
            category: "politics",
            templateKey: "mod.rumor_mobilized",
            params: { actor: "$player" },
          },
        ],
      },
      {
        id: "evt_neb_gov",
        title: "星朝屯垦议",
        category: "governance",
        cooldownDays: 90,
        trigger: { op: "year_gte", year: 901 },
        steps: [
          {
            op: "choice",
            prompt: "如何处置隐匿星田？",
            options: [
              {
                id: "gov_a",
                textKey: "mod.gov_a",
                text: "清丈入册",
                effects: [{ op: "modify_location", granaryDelta: 200, orderDelta: -3 }],
              },
            ],
          },
        ],
      },
    ],
  };

  const narrative = {
    templates: {
      "mod.greeting": "{speaker}拱手道：「{year}年{month}月{detail}至，愿助君一臂。」",
      "mod.rumor_mobilized": "【星海邸报】闻{location}整军经武，风云渐起。",
      "rumor.war_declared": "【星海战报】{org}兴兵伐敌，{location}烽烟骤起。",
      "rumor.caravan_arrived": "【星海商讯】商队安抵{location}，百货充盈。",
      "rumor.sect_tournament": "【剑阁飞鸿】{location}开坛论剑，{actor}拔得头筹。",
    },
  };

  return {
    "manifest.json": JSON.stringify(manifest),
    "geography.json": JSON.stringify(geography),
    "organizations.json": JSON.stringify(organizations),
    "roster.json": JSON.stringify({ characters }),
    "martial_war.json": JSON.stringify(martialWar),
    "events/custom_arc.json": JSON.stringify(events),
    "narrative.json": JSON.stringify(narrative),
  };
}

describe("M5 Gate 2 Challenger Probes & Regression Suite", () => {
  it("Probe 1: Arbitrary custom mod (zero dayin-core IDs) executes full simulation stack for 12 months with zero errors", () => {
    const raw = buildSyntheticModRawFiles();
    const bundle = buildPackBundleFromRawFiles(raw);
    const state = createWorldFromPack(bundle, {
      scenarioId: "nebula_canon",
      seed: 9001,
    });

    injectCustomCharacter(state, {
      name: "韩无极",
      gender: "male",
      age: 22,
      stats: { martial: 80, command: 70, intellect: 65, politics: 50, charm: 60 },
      arts: { combat: 4, tactics: 2, commerce: 2, governance: 2, rhetoric: 2, stealth: 3 },
      personality: {
        kingly: 40,
        hegemon: 60,
        righteous: 70,
        greedy: 20,
        martial: 85,
        cautious: 30,
        vengeful: 40,
      },
      track: "sect",
      orgId: "o_sect",
      rank: 1,
      locationId: "l_sect",
      portraitGene: {
        faceShape: 0,
        eyeStyle: 1,
        browStyle: 2,
        noseStyle: 1,
        mouthStyle: 1,
        hairStyle: 3,
        beardStyle: 0,
        skinTone: 1,
        hairColor: 0,
        outfitStyle: "sect_robe",
      },
    });

    const narrative = new LocalClassicalNarrativeProvider();
    const hooks: SimHooks = {
      onDayTick: (st, h) => runDailyAiTick(st, undefined, h, narrative),
      onMonthTick: (st, h) => runMonthlyAiTick(st, undefined, h, narrative),
    };

    for (let d = 0; d < 360; d++) {
      const ok = tickDay(state, hooks, narrative);
      expect(ok).toBe(true);
      if (state.pendingEvent) {
        submitChoice(state, 0, hooks, narrative);
      }
      if (state.pendingInterception) {
        resolveInterception(state, "avoid", hooks);
      }
      if (state.pendingCouncil) {
        const sessionRes = openCouncil(state, state.playerCharId, undefined, narrative);
        expect(sessionRes.ok).toBe(true);
        closeCouncil(state);
      }
    }

    expect(state.flags.nebula_mobilized).toBe(true);
    expect(state.year).toBe(902);
    expect(state.month).toBe(2);

    expect(promoteCharacter(state, state.playerCharId, { force: true }).ok).toBe(true);
    expect(grantConcurrentTitle(state, "c_neb_master", "o_empire", { bypassCost: true }).ok).toBe(true);
    expect(issueDelegationPolicy(state, "l_pass", "develop_economy").ok).toBe(true);

    recalculateMarketPrices(state);
    state.locations["l_port"]!.marketStock["it_silk"] = 20;
    state.organizations["o_guild"]!.treasury += 5000;
    const caravan = dispatchCaravanSquad(
      state,
      "c_neb_merchant",
      "l_port",
      "l_sect",
      { it_silk: 3 },
      { usePlayerWealth: false }
    );
    expect(caravan.ok, caravan.message).toBe(true);
    if (caravan.squad) {
      expect(settleCaravan(state, caravan.squad.id, narrative).ok).toBe(true);
    }

    expect(
      executeDomesticAction(state, "reclaim_land", "l_pass", state.playerCharId, hooks, narrative).ok
    ).toBe(true);
    if (state.pendingEvent) submitChoice(state, 0, hooks, narrative);

    expect(scoutDebateTarget(state, "c_neb_merchant").ok).toBe(true);
    startDebate(state, { targetCharId: "c_neb_merchant", topicKey: "trade_pact" }, null, undefined, narrative);
    playDebateCard(state, "bribe", hooks, narrative);
    if (state.pendingDebate) playDebateCard(state, "favor", hooks, narrative);
    if (state.pendingDebate) playDebateCard(state, "righteous", hooks, narrative);
    expect(state.pendingDebate).toBeNull();

    const duel = startDuel(state, { mode: "duel", enemyCharIds: ["c_neb_outlaw"] }, null, undefined, narrative);
    expect(duel.units.length).toBe(2);
    commitStancesAndResolve(state, "pojun", "lingshe");
    duel.units.find((u) => u.team === "enemy")!.alive = false;
    expect(
      completeDuel(state, hooks, undefined, narrative, { defaultFateOnWin: "spare" }).outcome
    ).toBe("win");

    const battle = startBattle(
      state,
      {
        attackerOrgId: "o_empire",
        defenderOrgId: "o_outlaw",
        locationId: "l_stronghold",
        isSiege: true,
        attackerCharId: state.playerCharId,
        defenderCharId: "c_neb_outlaw",
      },
      null,
      undefined,
      narrative
    );
    expect(battle.isSiege).toBe(true);
    expect(triggerBattleDuelCutIn(state).ok).toBe(true);
    getActiveDuel(state)!.units.find((u) => u.team === "enemy")!.alive = false;
    expect(syncBattleDuelCutIn(state).ok).toBe(true);
    expect(completeBattle(state, hooks, undefined, narrative).ok).toBe(true);

    expect(
      resolveDefeatAdventure(state, state.playerCharId, {
        context: "duel",
        victorCharId: "c_neb_outlaw",
      }).ok
    ).toBe(true);

    const chaosState = createWorldFromPack(bundle, { scenarioId: "nebula_chaos", seed: 77 });
    expect(Object.keys(chaosState.locations)).toHaveLength(6);
    changeTrack(chaosState, chaosState.playerCharId, "outlaw", "o_outlaw");
    expect(chaosState.characters[chaosState.playerCharId]!.track).toBe("outlaw");
  });

  it("Probe 2: Mid-VM Save/Load bit-identity across choice, pendingDebate, pendingDuel, and pendingBattle", () => {
    const makeTestEvent = (mode: "choice_only" | "debate" | "duel" | "battle"): EventScript => {
      if (mode === "choice_only") {
        return {
          id: "evt_probe_choice",
          title: "分支测试",
          category: "epic",
          once: true,
          priority: 999,
          trigger: { op: "year_gte", year: 1 },
          steps: [
            {
              op: "choice",
              prompt: "择一而行",
              options: [
                {
                  id: "a",
                  textKey: "opt_a",
                  text: "进军",
                  effects: [
                    { op: "modify_stat", stat: "martial", delta: 3 },
                    {
                      op: "if",
                      condition: { op: "rng_lt", threshold: 0.5 },
                      then: [{ op: "set_flag", flag: "lucky_half", value: true }],
                      else: [{ op: "set_flag", flag: "lucky_half", value: false }],
                    },
                  ],
                },
                {
                  id: "b",
                  textKey: "opt_b",
                  text: "蓄锐",
                  effects: [{ op: "modify_wealth", delta: 200 }],
                },
              ],
            },
            { op: "set_flag", flag: "after_choice_done", value: true },
          ],
        };
      }
      if (mode === "debate") {
        return {
          id: "evt_probe_debate",
          title: "舌战测试",
          category: "epic",
          once: true,
          priority: 999,
          trigger: { op: "year_gte", year: 1 },
          scopes: {
            npc: {
              target: "character",
              filter: { op: "not", clause: { op: "is_player" } },
              sortBy: "fame",
              limit: 1,
            },
          },
          steps: [
            {
              op: "start_debate",
              targetRef: "$npc",
              topicKey: "alliance",
              stakes: "alliance",
              onWin: [{ op: "set_flag", flag: "debate_branch_won", value: true }],
              onLose: [{ op: "set_flag", flag: "debate_branch_lost", value: true }],
            },
            { op: "set_flag", flag: "after_debate_done", value: true },
          ],
        };
      }
      if (mode === "duel") {
        return {
          id: "evt_probe_duel",
          title: "武斗测试",
          category: "epic",
          once: true,
          priority: 999,
          trigger: { op: "year_gte", year: 1 },
          scopes: {
            npc: {
              target: "character",
              filter: { op: "not", clause: { op: "is_player" } },
              sortBy: "fame",
              limit: 1,
            },
          },
          steps: [
            {
              op: "start_duel",
              enemyRef: "$npc",
              mode: "duel",
              onWin: [{ op: "set_flag", flag: "duel_branch_won", value: true }],
              onLose: [{ op: "set_flag", flag: "duel_branch_lost", value: true }],
            },
            { op: "set_flag", flag: "after_duel_done", value: true },
          ],
        };
      }
      return {
        id: "evt_probe_battle",
        title: "战局测试",
        category: "epic",
        once: true,
        priority: 999,
        trigger: { op: "year_gte", year: 1 },
        steps: [
          {
            op: "start_battle",
            attackerOrgRef: "org_dayin_court",
            defenderOrgRef: "org_shuofang_zhen",
            locationRef: "loc_taiyuan",
            isSiege: true,
            onWin: [{ op: "set_flag", flag: "battle_branch_won", value: true }],
            onLose: [{ op: "set_flag", flag: "battle_branch_lost", value: true }],
          },
          { op: "set_flag", flag: "after_battle_done", value: true },
        ],
      };
    };

    const fullHooks: SimHooks = {
      onDayTick: (st, h) => runDailyAiTick(st, undefined, h),
      onMonthTick: (st, h) => runMonthlyAiTick(st, undefined, h),
      onStartDebate: (st, spec, cont) => startDebate(st, spec, cont),
      onStartDuel: (st, spec, cont) => startDuel(st, spec, cont),
      onStartBattle: (st, spec, cont) => startBattle(st, spec, cont),
    };

    // 1. Mid-choice
    {
      const ref = makeDayinWorld("epic_crack", 55501);
      ref.events = [makeTestEvent("choice_only")];
      expect(tickDay(ref, fullHooks)).toBe(true);
      expect(ref.pendingEvent).not.toBeNull();
      const loaded = restoreWorldFromSave(deserializeSave(serializeSave(ref, "2026-12-13T00:00:00.000Z")));
      submitChoice(ref, 0, fullHooks);
      submitChoice(loaded, 0, fullHooks);
      for (let i = 0; i < 10; i++) {
        tickDay(ref, fullHooks);
        tickDay(loaded, fullHooks);
      }
      expect(loaded).toEqual(ref);
      expect(loaded.rngState).toBe(ref.rngState);
    }

    // 2. Mid-pendingDebate
    {
      const ref = makeDayinWorld("epic_crack", 55502);
      ref.events = [makeTestEvent("debate")];
      expect(tickDay(ref, fullHooks)).toBe(true);
      const firstCard =
        ref.pendingDebate!.discoveredLeverage.includes("rival_fear") ? "favor" : "intimidate";
      playDebateCard(ref, firstCard, fullHooks);
      expect(ref.pendingDebate).not.toBeNull();
      const loaded = restoreWorldFromSave(deserializeSave(serializeSave(ref, "2026-12-13T00:00:00.000Z")));
      playDebateCard(ref, "favor", fullHooks);
      playDebateCard(loaded, "favor", fullHooks);
      if (ref.pendingDebate) playDebateCard(ref, "righteous", fullHooks);
      if (loaded.pendingDebate) playDebateCard(loaded, "righteous", fullHooks);
      expect(loaded).toEqual(ref);
      expect(loaded.rngState).toBe(ref.rngState);
    }

    // 3. Mid-pendingDuel
    {
      const ref = makeDayinWorld("epic_crack", 55503);
      ref.events = [makeTestEvent("duel")];
      expect(tickDay(ref, fullHooks)).toBe(true);
      commitStancesAndResolve(ref, "pojun", "lingshe");
      const pUnitRef = getActiveDuel(ref)!.units.find((u) => u.isPlayer)!;
      moveDuelUnit(ref, pUnitRef.id, pUnitRef.x + 1, pUnitRef.y);
      stepDuelAiTurn(ref);
      const loaded = restoreWorldFromSave(deserializeSave(serializeSave(ref, "2026-12-13T00:00:00.000Z")));
      commitStancesAndResolve(ref, "xuanwu");
      commitStancesAndResolve(loaded, "xuanwu");
      stepDuelAiTurn(ref);
      stepDuelAiTurn(loaded);
      getActiveDuel(ref)!.units.find((u) => u.team === "enemy")!.alive = false;
      getActiveDuel(loaded)!.units.find((u) => u.team === "enemy")!.alive = false;
      completeDuel(ref, fullHooks, undefined, undefined, { defaultFateOnWin: "spare" });
      completeDuel(loaded, fullHooks, undefined, undefined, { defaultFateOnWin: "spare" });
      expect(loaded).toEqual(ref);
      expect(loaded.rngState).toBe(ref.rngState);
    }

    // 4. Mid-pendingBattle + mid-duel cut-in
    {
      const ref = makeDayinWorld("epic_crack", 55504);
      ref.events = [makeTestEvent("battle")];
      expect(tickDay(ref, fullHooks)).toBe(true);
      const bRef = getActiveBattle(ref)!;
      const uRef = bRef.units.find((u) => u.team === bRef.playerTeam)!;
      moveBattleUnit(ref, uRef.id, uRef.x + 1, uRef.y);
      stepBattleAiTurn(ref);
      triggerBattleDuelCutIn(ref);
      const loaded = restoreWorldFromSave(deserializeSave(serializeSave(ref, "2026-12-13T00:00:00.000Z")));
      getActiveDuel(ref)!.units.find((u) => u.team === "enemy")!.alive = false;
      getActiveDuel(loaded)!.units.find((u) => u.team === "enemy")!.alive = false;
      syncBattleDuelCutIn(ref);
      syncBattleDuelCutIn(loaded);
      completeBattle(ref, fullHooks);
      completeBattle(loaded, fullHooks);
      expect(loaded).toEqual(ref);
      expect(loaded.rngState).toBe(ref.rngState);
    }

    // 5. Missing mod rejection
    const modSave = deserializeSave(
      serializeSave(
        createWorldFromPack(buildPackBundleFromRawFiles(buildSyntheticModRawFiles()), {
          scenarioId: "nebula_canon",
          seed: 1,
        })
      )
    );
    expect(() =>
      validateSaveCompatibility(modSave, [{ id: "dayin-core", version: "1.0.0" }])
    ).toThrow(MissingPackError);
  });

  it("Probe 3: 10-year (120-month) stress fuzzing across 3 shuffled_chaos seeds and 3 epic_crack seeds", () => {
    const runStress = (scenarioId: "epic_crack" | "shuffled_chaos", seed: number) => {
      const state = makeDayinWorld(scenarioId, seed);
      const hooks: SimHooks = {
        onDayTick: (st, h) => runDailyAiTick(st, undefined, h),
        onMonthTick: (st, h) => runMonthlyAiTick(st, undefined, h),
      };

      for (let d = 0; d < 3600; d++) {
        expect(tickDay(state, hooks)).toBe(true);
        if (state.pendingEvent) submitChoice(state, 0, hooks);
        if (state.pendingInterception) resolveInterception(state, "avoid", hooks);
        if (state.pendingCouncil) closeCouncil(state);

        if (d % 30 === 29) {
          for (const loc of Object.values(state.locations)) {
            expect(Number.isFinite(loc.population)).toBe(true);
            expect(loc.population).toBeGreaterThanOrEqual(100);
            expect(loc.population).toBeLessThanOrEqual(500_000);
            expect(Number.isFinite(loc.treasury)).toBe(true);
            expect(loc.treasury).toBeGreaterThanOrEqual(0);
            expect(loc.treasury).toBeLessThanOrEqual(10_000_000);
            expect(Number.isFinite(loc.granary)).toBe(true);
            expect(loc.granary).toBeGreaterThanOrEqual(0);
            expect(loc.granary).toBeLessThanOrEqual(5_000_000);
            expect(Number.isFinite(loc.totalGarrison)).toBe(true);
            expect(loc.totalGarrison).toBeGreaterThanOrEqual(0);
            expect(loc.totalGarrison).toBeLessThanOrEqual(200_000);
          }
          const aliveNpcs = Object.values(state.characters).filter(
            (c) => c.alive && c.id !== state.playerCharId
          ).length;
          expect(aliveNpcs).toBeGreaterThanOrEqual(110);
          expect(aliveNpcs).toBeLessThanOrEqual(180);
        }
      }

      expect(state.statsCounters.warsDeclared).toBeGreaterThan(0);
      expect(state.statsCounters.caravansCompleted).toBeGreaterThan(0);
      expect(state.statsCounters.sectEvents).toBeGreaterThan(0);
      expect(state.statsCounters.memoryEdgesCreated).toBeGreaterThan(0);
    };

    for (const seed of [104729, 8675309, 2026999]) {
      runStress("shuffled_chaos", seed);
    }
    for (const seed of [7, 314159, 987654]) {
      runStress("epic_crack", seed);
    }
  }, 60_000);

  it("Probe 4: Edge-case combat & siege invariants + consecutive 2-death Legacy Inheritance chaining", () => {
    // 1. 14x10 siege WITHOUT dead_squad (including heavy_cavalry, crossbow, sword_shield, halberd)
    {
      const state = makeDayinWorld("epic_crack", 6101);
      const battle = startBattle(
        state,
        {
          attackerOrgId: "org_shuofang_zhen",
          defenderOrgId: "org_dayin_court",
          locationId: "loc_luodu",
          isSiege: true,
        },
        null,
        undefined,
        undefined,
        {
          playerTeam: "defender",
          attackerStacks: [
            { type: "heavy_cavalry", count: 800 },
            { type: "crossbow", count: 600 },
            { type: "sword_shield", count: 1200 },
            { type: "halberd", count: 1000 },
          ],
          defenderStacks: [{ type: "crossbow", count: 300 }],
        }
      );

      const defXbow = battle.units.find((u) => u.team === "defender")!;
      defXbow.x = 12;
      defXbow.y = 4;

      let turns = 0;
      while (!battle.gateOpen && battle.outcome === "ongoing" && turns < 15) {
        endBattlePlayerTurn(state);
        stepBattleAiTurn(state);
        turns += 1;
      }
      expect(battle.gateOpen).toBe(true);
      expect(battle.gateHp).toBe(0);

      // Ladder deployment without dead_squad
      const ladState = makeDayinWorld("epic_crack", 6102);
      const ladBattle = startBattle(
        ladState,
        {
          attackerOrgId: "org_shuofang_zhen",
          defenderOrgId: "org_dayin_court",
          locationId: "loc_luodu",
          isSiege: true,
        },
        null,
        undefined,
        undefined,
        {
          playerTeam: "attacker",
          attackerStacks: [
            { type: "halberd", count: 800 },
            { type: "sword_shield", count: 800 },
          ],
          defenderStacks: [{ type: "sword_shield", count: 600 }],
        }
      );
      const halberd = ladBattle.units.find((u) => u.team === "attacker" && u.troopType === "halberd")!;
      const sword = ladBattle.units.find((u) => u.team === "attacker" && u.troopType === "sword_shield")!;
      halberd.x = 8;
      halberd.y = 2;
      expect(deployLadder(ladState, halberd.id, 9, 2).ok).toBe(true);
      sword.x = 8;
      sword.y = 2;
      sword.moveBudget = 2;
      expect(moveBattleUnit(ladState, sword.id, 9, 2).ok).toBe(true);
      expect(sword.scalingWall).toBe(true);
    }

    // 2. Summer rain fire suppression
    {
      const state = makeDayinWorld("epic_crack", 6103);
      state.season = "summer";
      const battle = startBattle(
        state,
        {
          attackerOrgId: "org_shuofang_zhen",
          defenderOrgId: "org_dayin_court",
          locationId: "loc_luodu",
          isSiege: false,
        },
        null,
        undefined,
        undefined,
        { windDir: "E" }
      );
      const u = battle.units.find((x) => x.team === "attacker")!;
      let hits = 0;
      for (let i = 1; i <= 80; i++) {
        u.acted = false;
        const tile = getBattleTile(battle, 4, 4)!;
        tile.fireTurnsRemaining = 0;
        tile.scorched = false;
        tile.terrain = "plain";
        u.x = 3;
        u.y = 4;
        fireAttack(state, u.id, 4, 4, new DeterministicRNG(i * 17));
        if (getBattleTile(battle, 4, 4)!.fireTurnsRemaining > 0) {
          hits += 1;
          expect(getBattleTile(battle, 4, 4)!.fireTurnsRemaining).toBe(BATTLE_SUMMER_FIRE_TURNS);
        }
      }
      expect(hits).toBeGreaterThan(5);
      expect(hits).toBeLessThan(40);
    }

    // 3. 7x5 cliff-fall, 3x3 pillar collapse, and simultaneous stance ties
    {
      const state = makeDayinWorld("epic_crack", 6104);
      const enemy = Object.values(state.characters).find(
        (c) => c.id !== state.playerCharId && c.alive
      )!;
      const duel = startDuel(
        state,
        { mode: "duel", enemyCharIds: [enemy.id] },
        null,
        undefined,
        undefined,
        {
          customProps: [
            { kind: "pillar", x: 0, y: 0 },
            { kind: "cliff", x: 6, y: 2 },
          ],
        }
      );
      const pu = duel.units.find((u) => u.isPlayer)!;
      const eu = duel.units.find((u) => u.team === "enemy")!;
      eu.passives = [];

      for (const s of ["pojun", "lingshe", "xuanwu"] as DuelStance[]) {
        pu.guard = 7;
        eu.guard = 7;
        const tie = commitStancesAndResolve(state, s, s);
        expect(tie!.winner).toBe("tie");
        expect(tie!.guardBrokenSide).toBeNull();
      }

      pu.x = 2;
      pu.y = 0;
      eu.x = 1;
      eu.y = 1;
      const colRes = strikeDuelProp(
        state,
        pu.id,
        duel.props.find((p) => p.kind === "pillar")!.id,
        true
      );
      expect(colRes.collapsedPillar).toBe(true);
      expect(duel.rubbleTiles).toHaveLength(4);
      expect(eu.stunnedTurns).toBe(1);

      pu.x = 4;
      pu.y = 2;
      pu.ap = 2;
      pu.qi = 3;
      eu.x = 5;
      eu.y = 2;
      eu.stunnedTurns = 0;
      pu.hand = ["mc_zhentui_zhang"];
      const cliffRes = playDuelCard(state, pu.id, "mc_zhentui_zhang", eu.x, eu.y);
      expect(cliffRes.triggeredInstantKo).toBe(true);
      expect(eu.koReason).toBe("cliff_fall");
    }

    // 4. applyLegacyInheritance chaining across 2 consecutive deaths
    {
      const state = makeDayinWorld("epic_crack", 6105);
      const p1 = state.characters[state.playerCharId]!;
      const p2 =
        Object.values(state.characters).find((c) => c.id !== p1.id && c.alive && c.orgId === p1.orgId) ??
        Object.values(state.characters).find((c) => c.id !== p1.id && c.alive)!;
      const p3 = Object.values(state.characters).find(
        (c) => c.id !== p1.id && c.id !== p2.id && c.alive
      )!;
      const killer = Object.values(state.characters).find(
        (c) => c.id !== p1.id && c.id !== p2.id && c.id !== p3.id && c.alive
      )!;

      p1.treasures = ["item_yu_ding"];
      p1.wealth = 2000;
      p1.swornSiblings = [p2.id];
      p2.discipleIds = [p3.id];
      p2.wealth = 500;

      const death1 = resolveDefeatAdventure(state, p1.id, {
        context: "execution",
        victorCharId: killer.id,
      });
      expect(death1.inheritanceTriggered).toBe(true);
      expect(applyLegacyInheritance(state, p1.id, p2.id).ok).toBe(true);
      expect(state.playerCharId).toBe(p2.id);

      const p2WealthBefore = p2.wealth;
      const p3WealthBefore = p3.wealth;
      const death2 = resolveDefeatAdventure(state, p2.id, {
        context: "execution",
        victorCharId: killer.id,
      });
      expect(death2.inheritanceTriggered).toBe(true);
      expect(applyLegacyInheritance(state, p2.id, p3.id).ok).toBe(true);
      expect(state.playerCharId).toBe(p3.id);
      expect(p3.treasures).toContain("item_yu_ding");
      expect(p3.wealth).toBe(p3WealthBefore + Math.round(p2WealthBefore * 0.7));
      expect(
        state.memoryGraph.some(
          (m) => m.fromCharId === p3.id && m.toCharId === killer.id && m.type === "slain_kin_or_master"
        )
      ).toBe(true);
    }
  });

  it("Regression Bug 1: tickDay must NOT clobber rngState advancements made by hooks (onMonthTick / onStartDuel / onDayTick)", () => {
    // Case 1: onStartDuel + onDayTick inside tickDay
    const w1 = makeDayinWorld("epic_crack", 55505);
    const duelEvent: EventScript = {
      id: "evt_probe_duel_rng",
      title: "武斗RNG测试",
      category: "epic",
      once: true,
      priority: 999,
      trigger: { op: "year_gte", year: 1 },
      scopes: {
        npc: {
          target: "character",
          filter: { op: "not", clause: { op: "is_player" } },
          sortBy: "fame",
          limit: 1,
        },
      },
      steps: [{ op: "start_duel", enemyRef: "$npc", mode: "duel" }],
    };
    w1.events = [duelEvent];
    let rngAfterHook = 0;
    const spyHooks: SimHooks = {
      onStartDuel: (st, spec, cont) => {
        startDuel(st, spec, cont);
        rngAfterHook = st.rngState;
      },
      onDayTick: (st, h) => {
        runDailyAiTick(st, undefined, h);
        rngAfterHook = st.rngState;
      },
    };
    tickDay(w1, spyHooks);
    expect(w1.rngState).toBe(rngAfterHook);

    // Case 2: onMonthTick on day 30 -> 1 inside tickDay
    const w2 = makeDayinWorld("epic_crack", 55507);
    w2.events = [];
    w2.day = 30;
    let rngAfterMonthTick = 0;
    tickDay(w2, {
      onMonthTick: (st, h) => {
        runMonthlyAiTick(st, undefined, h);
        rngAfterMonthTick = st.rngState;
      },
    });
    expect(w2.rngState).toBe(rngAfterMonthTick);
  });

  it("Regression Bug 2: 14x10 -> 7x5 Duel Cut-In must NOT prematurely consume/execute an ongoing start_battle pendingContinuation", () => {
    const w = makeDayinWorld("epic_crack", 55506);
    const fullHooks: SimHooks = {
      onStartDuel: (st, spec, cont) => startDuel(st, spec, cont),
      onStartBattle: (st, spec, cont) => startBattle(st, spec, cont),
    };
    const evt: EventScript = {
      id: "evt_battle_cutin_cont",
      title: "战局叫阵延续测试",
      category: "epic",
      once: true,
      priority: 999,
      trigger: { op: "year_gte", year: 1 },
      steps: [
        {
          op: "start_battle",
          attackerOrgRef: "org_dayin_court",
          defenderOrgRef: "org_shuofang_zhen",
          locationRef: "loc_taiyuan",
          isSiege: false,
          onWin: [{ op: "set_var", name: "battle_win_count", delta: 1 }],
          onLose: [{ op: "set_var", name: "battle_lose_count", delta: 1 }],
        },
      ],
    };
    w.events = [evt];
    startEvent(w, evt, {}, fullHooks);
    expect(getActiveBattle(w)).not.toBeNull();
    expect(w.pendingContinuation?.eventId).toBe("evt_battle_cutin_cont");

    // Cut into 7x5 duel mid-battle and resolve the duel
    triggerBattleDuelCutIn(w);
    getActiveDuel(w)!.units.find((u) => u.team === "enemy")!.alive = false;
    const duelOut = applyDuelFateChoice(w, "spare", fullHooks);

    // Battle is still ongoing! Its EventContinuation must NOT have executed yet.
    expect(w.vars.battle_win_count ?? 0).toBe(0);
    expect(w.pendingContinuation?.eventId).toBe("evt_battle_cutin_cont");

    syncBattleDuelCutIn(w, duelOut);

    // Defeat opposing army on the 14x10 board so completeBattle resolves as player victory -> onWin runs once
    const battleAfterCutIn = getActiveBattle(w)!;
    for (const u of battleAfterCutIn.units) {
      if (u.team !== battleAfterCutIn.playerTeam) {
        u.troops = 0;
        u.alive = false;
      }
    }
    completeBattle(w, fullHooks);
    expect(w.vars.battle_win_count).toBe(1);
    expect(w.vars.battle_lose_count ?? 0).toBe(0);
    expect(w.pendingContinuation).toBeNull();
  });

  it("Regression Check 3: concurrentTitles (供奉客卿) grants regular pass access & extractSaveMeta extracts protagonistName from serializeSave", async () => {
    // 1. concurrentTitles ("供奉客卿") regular pass access via pathfind / startPlayerTravel
    const state = makeDayinWorld("epic_crack", 55508);
    // Find a player/character whose org is blocked at a pass owned by another org
    const player = state.characters[state.playerCharId]!;
    const passLoc = Object.values(state.locations).find(
      (l) => l.type === "pass" && l.ownerOrgId && l.ownerOrgId !== player.orgId
    )!;
    expect(passLoc).toBeDefined();
    const passOwnerOrgId = passLoc.ownerOrgId!;

    // Pick two neighbors on opposite sides of passLoc, or put player adjacent to passLoc and destination beyond it
    const adjRoads = state.roads.filter(
      (r) => (r.from === passLoc.id || r.to === passLoc.id) && !r.winterIceOnly
    );
    expect(adjRoads.length).toBeGreaterThanOrEqual(2);
    const originId = adjRoads[0]!.from === passLoc.id ? adjRoads[0]!.to : adjRoads[0]!.from;
    const destId = adjRoads[1]!.from === passLoc.id ? adjRoads[1]!.to : adjRoads[1]!.from;

    // Make passOwnerOrg hostile to player's primary org so regular path through passLoc is blocked
    if (player.orgId) {
      const pOrg = state.organizations[player.orgId]!;
      const oOrg = state.organizations[passOwnerOrgId]!;
      pOrg.allies = pOrg.allies.filter((id) => id !== passOwnerOrgId);
      oOrg.allies = oOrg.allies.filter((id) => id !== player.orgId);
      pOrg.relations[passOwnerOrgId] = -50;
      oOrg.relations[player.orgId] = -50;
      if (!pOrg.atWarWith.includes(passOwnerOrgId)) pOrg.atWarWith.push(passOwnerOrgId);
    }

    // Remove any direct non-pass bypass road between originId and destId if present, or verify passLoc is blocked
    // Specifically check pathfind without extraAllowedOrgIds across a minimal 3-node pass graph AND on world state
    const miniGraph = {
      locations: {
        origin: { ...state.locations[originId]!, id: "origin" },
        pass: { ...passLoc, id: "pass", type: "pass" as const, ownerOrgId: passOwnerOrgId },
        dest: { ...state.locations[destId]!, id: "dest" },
      },
      roads: [
        { id: "r_op", from: "origin", to: "pass", distance: 40, terrain: "plain" as const },
        { id: "r_pd", from: "pass", to: "dest", distance: 40, terrain: "plain" as const },
      ],
      trails: [],
      organizations: state.organizations,
    };
    expect(pathfind(miniGraph, "origin", "dest", "regular", "spring", player.orgId)).toBeNull();

    // Grant concurrent title ("供奉客卿") for passOwnerOrgId
    player.track = "sect";
    const concRes = grantConcurrentTitle(state, player.id, passOwnerOrgId, {
      titleName: "供奉客卿",
      bypassCost: true,
    });
    expect(concRes.ok).toBe(true);
    const allowedOrgIds = getCharacterPassAccessOrgIds(state, player.id);
    expect(allowedOrgIds).toContain(passOwnerOrgId);

    const allowedPath = pathfind(
      miniGraph,
      "origin",
      "dest",
      "regular",
      "spring",
      player.orgId,
      allowedOrgIds
    );
    expect(allowedPath).not.toBeNull();
    expect(allowedPath!.path).toEqual(["origin", "pass", "dest"]);

    // Also verify startPlayerTravel passes getCharacterPassAccessOrgIds cleanly
    player.locationId = originId;
    const travelRes = startPlayerTravel(state, passLoc.id, "regular");
    expect(travelRes).not.toBeNull();

    // 2. extractSaveMeta via platformBridge.saveSlot + listSlots on real serializeSave payload
    const payload = serializeSave(state, "2026-12-13T12:00:00.000Z");
    await platformBridge.saveSlot("challenger_meta_slot", payload);
    const slots = await platformBridge.listSlots();
    const matched = slots.find((s) => s.slotId === "challenger_meta_slot");
    expect(matched).toBeDefined();
    expect(matched!.protagonistName).toBe(player.name);
    expect(matched!.packId).toBe(state.packId);
    expect(matched!.scenarioId).toBe(state.scenarioId);
    await platformBridge.deleteSlot("challenger_meta_slot");
  });
});
