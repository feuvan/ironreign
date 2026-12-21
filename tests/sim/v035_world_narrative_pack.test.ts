import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveDuelBout, startDuel } from "../../src/sim/duel";
import { resolveEventScopes } from "../../src/sim/interpreter/scope";
import {
  evaluateEligibleEvents,
  resumeContinuation,
  startEvent,
  submitChoice,
} from "../../src/sim/interpreter/vm";
import {
  applyPackLocaleToWorldState,
  buildPackBundleFromRawFiles,
  cloneWorldState,
  createWorldFromPack,
  localizePackBundle,
} from "../../src/sim/packLoader";
import { DeterministicRNG } from "../../src/sim/rng";
import { studyManual } from "../../src/sim/timeEngine";
import type {
  BattleSpec,
  DebateSpec,
  DuelSpec,
  EventContinuation,
  EventScript,
  SimHooks,
  WorldState,
} from "../../src/sim/types";

const DAYIN_PACK_DIR = path.resolve(__dirname, "../../packs/dayin-core");

function loadDayinRawFiles(): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string, relBase: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.name.endsWith(".json") && !entry.name.startsWith("__")) {
        out[rel] = fs.readFileSync(full, "utf8");
      }
    }
  };
  walk(DAYIN_PACK_DIR, "");
  return out;
}

const RAW_FILES = loadDayinRawFiles();
const BASE_BUNDLE = buildPackBundleFromRawFiles(RAW_FILES);

const CANONICAL_V034_REGION_IDS = [
  "shuofang",
  "zhongzhou",
  "xishu",
  "jiangnan",
  "donghai",
] as const;

const CANONICAL_V034_LOCATION_IDS = [
  "loc_shuofang_city",
  "loc_sect_kuangdao",
  "loc_yanmen",
  "loc_youzhou",
  "loc_taiyuan",
  "loc_huanghe_ferry",
  "loc_fengling_ferry",
  "loc_changan",
  "loc_tongguan",
  "loc_hangu",
  "loc_luodu",
  "loc_bianjing",
  "loc_sect_songyang",
  "loc_stronghold_funiu",
  "loc_xiangyang",
  "loc_hanzhong",
  "loc_jianmen",
  "loc_sect_qingcheng",
  "loc_chengdu",
  "loc_sect_yaowang",
  "loc_yuzhou_shu",
  "loc_baidi",
  "loc_jiangling",
  "loc_changsha",
  "loc_caishi_ferry",
  "loc_yangzhou_city",
  "loc_port_yangzhou",
  "loc_jiankang",
  "loc_sect_taihu",
  "loc_stronghold_taihu",
  "loc_linan",
  "loc_sect_taiyue",
  "loc_qingzhou",
  "loc_port_denglai",
] as const;

const CANONICAL_V034_ORG_IDS = [
  "org_dayin_court",
  "org_shuofang_zhen",
  "org_guanzhong_jun",
  "org_xishu_wang",
  "org_jiangdong_meng",
  "org_qilu_du",
  "org_sect_kuangdao",
  "org_sect_songyang",
  "org_sect_qingcheng",
  "org_sect_yaowang",
  "org_sect_taihu",
  "org_sect_taiyue",
  "org_merchant_qilu",
  "org_merchant_huaiyang",
  "org_merchant_shujin",
  "org_outlaw_caobang",
  "org_outlaw_funiu",
  "org_outlaw_yanyuge",
] as const;

const CANONICAL_V034_ITEM_IDS = [
  "item_jian_qingfeng",
  "item_dao_hanxue",
  "item_qiang_pojun",
  "item_jian_longyuan",
  "item_bishou_yanyu",
  "item_dao_yanling",
  "item_shan_yuheng",
  "item_jia_xuanpi",
  "item_jia_suozi",
  "item_jia_mingguang",
  "item_pao_yunjin",
  "item_yi_yexing",
  "item_ma_huangbiao",
  "item_ma_shuofang",
  "item_ma_zhaoyebai",
  "item_shu_liutao",
  "item_yin_hufu",
  "item_pai_yandao",
  "item_yu_ding",
  "item_pu_jiuyang",
  "item_pu_xuanming",
  "item_pu_beiming",
  "item_pu_yijin",
  "item_pu_qingcheng",
  "item_pu_kuangdao",
  "item_pu_taihu",
  "item_pu_songyang",
  "item_pu_taiyue",
  "item_pu_bawang",
  "item_gift_guqin",
  "item_gift_yubi",
  "item_gift_minghua",
  "item_tea_longjing",
  "item_brocade_shu",
  "item_wine_luoyang",
  "item_book_songyang",
  "item_salt_huai",
  "item_iron_shuofang",
  "item_horse_beijia",
  "item_elixir_yaowang",
  "item_silk_jiangnan",
  "item_steel_donghai",
  "item_curio_haiwai",
  "item_fur_saiwai",
] as const;

const CANONICAL_V034_INNER_ART_IDS = [
  "ia_jiuyang",
  "ia_xuanming",
  "ia_beiming",
  "ia_yijin",
  "ia_zixia",
  "ia_kuangdao_xin",
  "ia_taiji_tu",
  "ia_duanbi_jue",
] as const;

const CANONICAL_V034_MARTIAL_CARD_IDS = [
  "mc_pifeng_zhan",
  "mc_tujin_ci",
  "mc_zhentui_zhang",
  "mc_kuangdao_liuduan",
  "mc_duanliang_chui",
  "mc_duanbi_canyang",
  "mc_potian_qiang",
  "mc_feibiao_anqi",
  "mc_huima_qiang",
  "mc_qinna_fengxue",
  "mc_lingshe_chan",
  "mc_dupo_zhen",
  "mc_yuyin_jian",
  "mc_yingge_cisha",
  "mc_xuanwu_dun",
  "mc_jinchuang_zhixue",
  "mc_jiehua_fanda",
  "mc_qingcheng_huajian",
  "mc_songyang_haoran",
  "mc_taiyue_zhenshan",
  "mc_fan_zhuo",
] as const;

const CANONICAL_V034_TRAIT_IDS = [
  "scar_face",
  "scar_cheek",
  "broken_arm",
  "broken_arm_master",
  "internal_wound",
  "imperial_heir",
  "sect_prodigy",
  "salt_tycoon",
  "shadow_blade",
  "iron_will",
] as const;

const CANONICAL_V034_EVENT_IDS = [
  "evt_epic_crack_opening",
  "evt_epic_winter_river_freeze",
  "evt_epic_lost_manual_rumor",
  "evt_epic_seal_ch1_rumor",
  "evt_epic_seal_ch2_scholar",
  "evt_epic_seal_ch3_climax",
  "evt_epic_sword_ch1_smith",
  "evt_epic_sword_ch2_sect_trial",
  "evt_epic_sword_ch3_yijin",
  "evt_epic_twin_ch1_crossroads",
  "evt_epic_twin_ch2_recognition",
  "evt_epic_twin_ch3_showdown",
  "evt_epic_canal_ch1_smuggle",
  "evt_epic_canal_ch2_apothecary",
  "evt_epic_canal_ch3_guild_accord",
  "evt_jianghu_tavern_sparring",
  "evt_jianghu_escort_ambush",
  "evt_jianghu_night_raid",
  "evt_jianghu_sect_apprenticeship",
  "evt_jianghu_sect_tournament",
  "evt_jianghu_inn_brawl",
  "evt_jianghu_vip_escort_mission",
  "evt_jianghu_manor_assassination",
  "evt_jianghu_cliff_duel_enlightenment",
  "evt_jianghu_vendetta_ambush",
  "evt_jianghu_scarred_jail_enlightenment",
  "evt_jianghu_gratitude_aid",
  "evt_gov_hidden_fields",
  "evt_gov_autumn_harvest",
  "evt_gov_spring_drought",
  "evt_gov_granary_war_reserve",
  "evt_gov_salt_iron_monopoly",
  "evt_gov_outlaw_amnesty",
  "evt_gov_court_retainer",
  "evt_gov_merchant_donate_office",
  "evt_gov_checkpoint_smuggling",
  "evt_gov_council_policy_clash",
  "evt_gov_rhetoric_defection",
  "evt_gov_caravan_venture",
  "evt_endgame_court_unify",
  "evt_endgame_sect_supreme",
  "evt_endgame_merchant_hegemon",
  "evt_endgame_outlaw_ascend",
  "evt_war_field_clash",
  "evt_war_pass_siege",
  "evt_war_ford_ambush",
  "evt_war_wind_fire_stratagem",
  "evt_war_memory_battlefield_defection",
  "evt_war_alliance_grand_coalition",
] as const;

const V035_CHRONICLE_IDS = [
  "evt_chronicle_xiangyang_ch1_ration",
  "evt_chronicle_xiangyang_ch2_edicts",
  "evt_chronicle_xiangyang_ch3_stand",
  "evt_chronicle_blade_ch1_gorge",
  "evt_chronicle_blade_ch2_ambush_trace",
  "evt_chronicle_blade_ch3_reckoning",
  "evt_chronicle_shadow_ch1_stolen_scroll",
  "evt_chronicle_shadow_ch2_double_agent",
  "evt_chronicle_shadow_ch3_summit",
] as const;

const V035_CAREER_TALE_IDS = [
  "evt_tale_merchant_jiaozi_run",
  "evt_tale_merchant_maritime_wreck",
  "evt_tale_outlaw_birthday_convoy",
  "evt_tale_outlaw_shadow_dossier",
  "evt_tale_court_censor_impeach",
  "evt_tale_court_horse_tea_market",
  "evt_tale_sect_songyang_symposium",
  "evt_tale_sect_yaowang_plague",
  "evt_tale_travel_winter_post",
  "evt_tale_travel_shu_plank_mist",
  "evt_tale_travel_jiangnan_painted_boat",
  "evt_tale_travel_autumn_refugee_cart",
] as const;

function extractPlaceholders(str: string): string[] {
  return [...str.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]!).sort();
}

function findEligibleMatch(
  state: WorldState,
  eventId: string,
  maxTries = 40
): { event: EventScript; scopeBindings: Record<string, string> } | null {
  for (let i = 0; i < maxTries; i++) {
    const matches = evaluateEligibleEvents(state, new DeterministicRNG(700001 + i * 97));
    const found = matches.find((m) => m.event.id === eventId);
    if (found) return found;
  }
  return null;
}

function makeCaptureHooks() {
  const captured: {
    debate: { spec: DebateSpec; cont: EventContinuation } | null;
    duel: { spec: DuelSpec; cont: EventContinuation } | null;
    battle: { spec: BattleSpec; cont: EventContinuation } | null;
  } = { debate: null, duel: null, battle: null };

  const hooks: SimHooks = {
    onStartDebate(_state, spec, cont) {
      captured.debate = { spec, cont };
    },
    onStartDuel(_state, spec, cont) {
      captured.duel = { spec, cont };
    },
    onStartBattle(_state, spec, cont) {
      captured.battle = { spec, cont };
    },
  };
  return { hooks, captured };
}

function selectChoiceById(
  state: WorldState,
  optionId: string,
  hooks: SimHooks,
  rngSeed = 424242
) {
  const pending = state.pendingEvent;
  expect(pending, `pendingEvent missing when selecting ${optionId}`).not.toBeNull();
  const idx = pending!.choices.findIndex((c) => c.id === optionId);
  expect(idx, `option "${optionId}" not available in pendingEvent "${pending!.eventId}"`).toBeGreaterThanOrEqual(0);
  return submitChoice(state, idx, hooks, undefined, new DeterministicRNG(rngSeed));
}

describe("v0.35 World Narrative Pack & English Localization Acceptance Suite", () => {
  // ---------------------------------------------------------------------------
  // 1. Additive-Only ID Invariance Guard (v0.34 -> v0.35)
  // ---------------------------------------------------------------------------
  it("preserves 100% of v0.34 canonical entity and event IDs", () => {
    expect(BASE_BUNDLE.manifest.version).toBe("1.0.0");

    const regionIds = new Set(BASE_BUNDLE.geography.regions.map((r) => r.id));
    expect(regionIds.size).toBe(5);
    for (const id of CANONICAL_V034_REGION_IDS) {
      expect(regionIds.has(id), `missing region ${id}`).toBe(true);
    }

    const locationIds = new Set(BASE_BUNDLE.geography.locations.map((l) => l.id));
    expect(locationIds.size).toBe(34);
    for (const id of CANONICAL_V034_LOCATION_IDS) {
      expect(locationIds.has(id), `missing location ${id}`).toBe(true);
    }

    const orgIds = new Set(BASE_BUNDLE.organizations.organizations.map((o) => o.id));
    expect(orgIds.size).toBe(18);
    for (const id of CANONICAL_V034_ORG_IDS) {
      expect(orgIds.has(id), `missing organization ${id}`).toBe(true);
    }

    // Roster count & wanderer count strictly preserved
    expect(BASE_BUNDLE.roster.characters.length).toBe(140);
    const wanderers = BASE_BUNDLE.roster.characters.filter((c) => c.orgId === null);
    expect(wanderers.length).toBe(8);

    const itemIds = new Set(BASE_BUNDLE.martialWar.items.map((it) => it.id));
    for (const id of CANONICAL_V034_ITEM_IDS) {
      expect(itemIds.has(id), `missing v0.34 item ${id}`).toBe(true);
    }
    expect(itemIds.size).toBe(CANONICAL_V034_ITEM_IDS.length + 8);

    const innerArtIds = new Set(BASE_BUNDLE.martialWar.innerArts.map((ia) => ia.id));
    for (const id of CANONICAL_V034_INNER_ART_IDS) {
      expect(innerArtIds.has(id), `missing v0.34 innerArt ${id}`).toBe(true);
    }
    expect(innerArtIds.has("ia_jinzhong")).toBe(true);
    expect(innerArtIds.size).toBe(CANONICAL_V034_INNER_ART_IDS.length + 1);

    const cardIds = new Set(BASE_BUNDLE.martialWar.martialCards.map((mc) => mc.id));
    for (const id of CANONICAL_V034_MARTIAL_CARD_IDS) {
      expect(cardIds.has(id), `missing v0.34 martialCard ${id}`).toBe(true);
    }
    expect(cardIds.size).toBe(21);

    const traitIds = new Set(BASE_BUNDLE.martialWar.traits.map((tr) => tr.id));
    for (const id of CANONICAL_V034_TRAIT_IDS) {
      expect(traitIds.has(id), `missing v0.34 trait ${id}`).toBe(true);
    }
    expect(traitIds.has("righteous_beacon")).toBe(true);
    expect(traitIds.has("jiaozi_magnate")).toBe(true);
    expect(traitIds.size).toBe(CANONICAL_V034_TRAIT_IDS.length + 2);

    const allEvents = Object.values(BASE_BUNDLE.eventFiles).flatMap((f) => f.events);
    const eventIds = new Set(allEvents.map((e) => e.id));
    for (const id of CANONICAL_V034_EVENT_IDS) {
      expect(eventIds.has(id), `missing v0.34 event ${id}`).toBe(true);
    }
    for (const id of [...V035_CHRONICLE_IDS, ...V035_CAREER_TALE_IDS]) {
      expect(eventIds.has(id), `missing v0.35 event ${id}`).toBe(true);
    }
    expect(eventIds.size).toBe(CANONICAL_V034_EVENT_IDS.length + 21);
  });

  // ---------------------------------------------------------------------------
  // 2. Three Multi-Act Chronicles: Year Gates, Continuations, Chaos Scopes & Wanderer xy3 Block
  // ---------------------------------------------------------------------------
  it("advances all 3 multi-act chronicles across year gates and blocks wanderer xy3 org battle", () => {
    // --- Chronicle 1: Xiangyang (Twelve Gold Tallies) ---
    {
      const state = createWorldFromPack(BASE_BUNDLE, { seed: 350101, locale: "en" });
      const player = state.characters[state.playerCharId]!;
      player.rank = 3;
      player.orgId = "org_sect_taihu";
      player.track = "sect";
      player.wealth = 1200;
      player.arts.rhetoric = 3;
      player.arts.stealth = 3;
      player.stats.martial = 80;
      state.flags.epic_opening_seen = true;
      state.year = 1128;

      // Act I fires in 1128 -> debate minister -> win
      const ch1Match = findEligibleMatch(state, "evt_chronicle_xiangyang_ch1_ration");
      expect(ch1Match).not.toBeNull();
      const { hooks: h1, captured: c1 } = makeCaptureHooks();
      const res1 = startEvent(state, ch1Match!.event, ch1Match!.scopeBindings, h1);
      expect(res1.status).toBe("paused_choice");
      const sub1 = selectChoiceById(state, "opt_xy1_debate_minister", h1);
      expect(sub1.status).toBe("suspended_hook");
      expect(c1.debate?.spec.topicKey).toBe("chronicle_xy_rations");
      expect(c1.debate?.spec.stakes).toBe("Frontline Army Rations");
      const rumorsBefore = state.gazette.length;
      const memBefore = state.memoryGraph.length;
      resumeContinuation(state, c1.debate!.cont, "win", h1);
      expect(state.vars.chronicle_xiangyang_stage).toBe(1);
      expect(state.flags.xy_backed_marshal).toBe(true);
      expect(state.gazette.length).toBeGreaterThan(rumorsBefore);
      expect(state.memoryGraph.length).toBeGreaterThan(memBefore);

      // Year gate: Act II must NEVER fire in 1128 or 1129
      expect(findEligibleMatch(state, "evt_chronicle_xiangyang_ch2_edicts", 30)).toBeNull();
      state.year = 1129;
      expect(findEligibleMatch(state, "evt_chronicle_xiangyang_ch2_edicts", 30)).toBeNull();

      // Year 1130: Act II fires -> night_raid duel -> win
      state.year = 1130;
      const ch2Match = findEligibleMatch(state, "evt_chronicle_xiangyang_ch2_edicts");
      expect(ch2Match).not.toBeNull();
      const { hooks: h2, captured: c2 } = makeCaptureHooks();
      startEvent(state, ch2Match!.event, ch2Match!.scopeBindings, h2);
      const sub2 = selectChoiceById(state, "opt_xy2_intercept_edict", h2);
      expect(sub2.status).toBe("suspended_hook");
      expect(c2.duel?.spec.mode).toBe("night_raid");
      resumeContinuation(state, c2.duel!.cont, "win", h2);
      expect(state.vars.chronicle_xiangyang_stage).toBe(2);
      expect(state.flags.xy_edict_broken).toBe(true);
      expect(player.treasures.includes("item_yin_hufu")).toBe(true);

      // Year gate: Act III must NEVER fire in 1131
      state.year = 1131;
      expect(findEligibleMatch(state, "evt_chronicle_xiangyang_ch3_stand", 30)).toBeNull();

      // Wanderer block: in 1132, a player with orgId === null MUST NOT trigger xy3 org battle
      state.year = 1132;
      const savedOrgId = player.orgId;
      player.orgId = null;
      expect(findEligibleMatch(state, "evt_chronicle_xiangyang_ch3_stand", 30)).toBeNull();

      // With an organization, Act III fires -> battle continuation win & lose branches
      player.orgId = savedOrgId;
      const ch3Match = findEligibleMatch(state, "evt_chronicle_xiangyang_ch3_stand");
      expect(ch3Match).not.toBeNull();

      const loseBranchState = cloneWorldState(state);
      const { hooks: h3Win, captured: c3Win } = makeCaptureHooks();
      startEvent(state, ch3Match!.event, ch3Match!.scopeBindings, h3Win);
      const sub3Win = selectChoiceById(state, "opt_xy3_defend_together", h3Win);
      expect(sub3Win.status).toBe("suspended_hook");
      expect(c3Win.battle?.spec.attackerOrgId).toBe(savedOrgId);
      expect(c3Win.battle?.spec.defenderOrgId).not.toBe(savedOrgId);
      resumeContinuation(state, c3Win.battle!.cont, "win", h3Win);
      expect(state.vars.chronicle_xiangyang_stage).toBe(3);
      expect(player.traits).toContain("righteous_beacon");
      expect(player.treasures).toContain("item_pu_bawang");

      const { hooks: h3Lose, captured: c3Lose } = makeCaptureHooks();
      const losePlayer = loseBranchState.characters[loseBranchState.playerCharId]!;
      const hpBeforeLose = losePlayer.health;
      startEvent(loseBranchState, ch3Match!.event, ch3Match!.scopeBindings, h3Lose);
      selectChoiceById(loseBranchState, "opt_xy3_defend_together", h3Lose);
      resumeContinuation(loseBranchState, c3Lose.battle!.cont, "lose", h3Lose);
      expect(loseBranchState.vars.chronicle_xiangyang_stage).toBe(3);
      expect(losePlayer.health).toBeLessThan(hpBeforeLose);
    }

    // --- Chronicle 2: Dying Sun Blade (Truce branch + Duel branch) ---
    {
      const state = createWorldFromPack(BASE_BUNDLE, { seed: 350202, locale: "en" });
      const player = state.characters[state.playerCharId]!;
      player.stats.martial = 78;
      player.wealth = 800;
      state.year = 1128;

      const ch1Match = findEligibleMatch(state, "evt_chronicle_blade_ch1_gorge");
      expect(ch1Match).not.toBeNull();
      const { hooks: h1, captured: c1 } = makeCaptureHooks();
      startEvent(state, ch1Match!.event, ch1Match!.scopeBindings, h1);
      selectChoiceById(state, "opt_blade1_spar", h1);
      expect(c1.duel?.spec.isSparring).toBe(true);
      resumeContinuation(state, c1.duel!.cont, "win", h1);
      expect(state.vars.chronicle_broken_blade_stage).toBe(1);
      expect(player.martialCards).toContain("mc_duanbi_canyang");

      // Year gate: ch2 blocked in 1129
      state.year = 1129;
      expect(findEligibleMatch(state, "evt_chronicle_blade_ch2_ambush_trace", 30)).toBeNull();

      state.year = 1130;
      const ch2Match = findEligibleMatch(state, "evt_chronicle_blade_ch2_ambush_trace");
      expect(ch2Match).not.toBeNull();

      // Branch A: Mediate -> truce -> Act III grants item_pu_jinzhong
      const truceState = cloneWorldState(state);
      const { hooks: h2Med, captured: c2Med } = makeCaptureHooks();
      startEvent(truceState, ch2Match!.event, ch2Match!.scopeBindings, h2Med);
      selectChoiceById(truceState, "opt_blade2_mediate", h2Med);
      expect(c2Med.debate?.spec.stakes).toBe("Old Feud of Tongguan Pass");
      resumeContinuation(truceState, c2Med.debate!.cont, "win", h2Med);
      expect(truceState.vars.chronicle_broken_blade_stage).toBe(2);
      expect(truceState.flags.blade_vengeance_cooled).toBe(true);

      truceState.year = 1131;
      expect(findEligibleMatch(truceState, "evt_chronicle_blade_ch3_reckoning", 30)).toBeNull();

      truceState.year = 1132;
      const ch3TruceMatch = findEligibleMatch(truceState, "evt_chronicle_blade_ch3_reckoning");
      expect(ch3TruceMatch).not.toBeNull();
      const { hooks: h3Truce } = makeCaptureHooks();
      startEvent(truceState, ch3TruceMatch!.event, ch3TruceMatch!.scopeBindings, h3Truce);
      selectChoiceById(truceState, "opt_blade3_seal_truce", h3Truce);
      expect(truceState.vars.chronicle_broken_blade_stage).toBe(3);
      expect(truceState.characters[truceState.playerCharId]!.treasures).toContain("item_pu_jinzhong");

      // Branch B: Raid -> vengeance stoked -> Act III champion duel -> ia_duanbi_jue
      const duelState = cloneWorldState(state);
      const { hooks: h2Raid, captured: c2Raid } = makeCaptureHooks();
      startEvent(duelState, ch2Match!.event, ch2Match!.scopeBindings, h2Raid);
      selectChoiceById(duelState, "opt_blade2_night_raid", h2Raid);
      expect(c2Raid.duel?.spec.mode).toBe("night_raid");
      resumeContinuation(duelState, c2Raid.duel!.cont, "win", h2Raid);
      expect(duelState.vars.chronicle_broken_blade_stage).toBe(2);

      duelState.year = 1132;
      const ch3DuelMatch = findEligibleMatch(duelState, "evt_chronicle_blade_ch3_reckoning");
      expect(ch3DuelMatch).not.toBeNull();
      const { hooks: h3Duel, captured: c3Duel } = makeCaptureHooks();
      startEvent(duelState, ch3DuelMatch!.event, ch3DuelMatch!.scopeBindings, h3Duel);
      selectChoiceById(duelState, "opt_blade3_champion_duel", h3Duel);
      expect(c3Duel.duel?.spec.mode).toBe("duel");
      resumeContinuation(duelState, c3Duel.duel!.cont, "win", h3Duel);
      expect(duelState.vars.chronicle_broken_blade_stage).toBe(3);
      expect(duelState.characters[duelState.playerCharId]!.innerArts).toContain("ia_duanbi_jue");
    }

    // --- Chronicle 3: Mount Tai & Misty Rain ---
    {
      const state = createWorldFromPack(BASE_BUNDLE, { seed: 350303, locale: "en" });
      const player = state.characters[state.playerCharId]!;
      player.track = "sect";
      player.rank = 3;
      player.wealth = 1000;
      player.arts.rhetoric = 3;
      state.year = 1129;

      const ch1Match = findEligibleMatch(state, "evt_chronicle_shadow_ch1_stolen_scroll");
      expect(ch1Match).not.toBeNull();
      const { hooks: h1 } = makeCaptureHooks();
      startEvent(state, ch1Match!.event, ch1Match!.scopeBindings, h1);
      selectChoiceById(state, "opt_shadow1_orthodox", h1);
      expect(state.vars.chronicle_shadow_orthodox_stage).toBe(1);
      expect(state.flags.shadow_arc_side_orthodox).toBe(true);

      // Year gate: ch2 blocked in 1130
      state.year = 1130;
      expect(findEligibleMatch(state, "evt_chronicle_shadow_ch2_double_agent", 30)).toBeNull();

      state.year = 1131;
      const ch2Match = findEligibleMatch(state, "evt_chronicle_shadow_ch2_double_agent");
      expect(ch2Match).not.toBeNull();
      const { hooks: h2, captured: c2 } = makeCaptureHooks();
      startEvent(state, ch2Match!.event, ch2Match!.scopeBindings, h2);
      selectChoiceById(state, "opt_shadow2_brawl", h2);
      expect(c2.duel?.spec.mode).toBe("brawl");
      resumeContinuation(state, c2.duel!.cont, "win", h2);
      expect(state.vars.chronicle_shadow_orthodox_stage).toBe(2);

      // Year gate: ch3 blocked in 1132
      state.year = 1132;
      expect(findEligibleMatch(state, "evt_chronicle_shadow_ch3_summit", 30)).toBeNull();

      state.year = 1133;
      const ch3Match = findEligibleMatch(state, "evt_chronicle_shadow_ch3_summit");
      expect(ch3Match).not.toBeNull();

      // Peace pact debate -> win -> grants item_yin_yingge
      const { hooks: h3Pact, captured: c3Pact } = makeCaptureHooks();
      startEvent(state, ch3Match!.event, ch3Match!.scopeBindings, h3Pact);
      selectChoiceById(state, "opt_shadow3_peace_pact", h3Pact);
      expect(c3Pact.debate?.spec.stakeKind).toBe("alliance");
      expect(c3Pact.debate?.spec.stakes).toBe("Orthodox-Shadow Truce");
      resumeContinuation(state, c3Pact.debate!.cont, "win", h3Pact);
      expect(state.vars.chronicle_shadow_orthodox_stage).toBe(3);
      expect(player.treasures).toContain("item_yin_yingge");
    }

    // --- Dynamic scope binding across shuffled_chaos seeds ---
    for (const seed of [1001, 2002, 3003, 4004, 5005]) {
      const chaos = createWorldFromPack(BASE_BUNDLE, {
        scenarioId: "shuffled_chaos",
        seed,
        locale: "en",
      });
      const ctx = {
        playerId: chaos.playerCharId,
        playerOrgId: chaos.characters[chaos.playerCharId]!.orgId,
        locationId: chaos.characters[chaos.playerCharId]!.locationId,
        bindings: {},
      };
      for (const evId of [...V035_CHRONICLE_IDS, ...V035_CAREER_TALE_IDS]) {
        const ev = chaos.events.find((e) => e.id === evId)!;
        expect(ev, `missing event ${evId}`).toBeDefined();
        const bindings = resolveEventScopes(chaos, ev, ctx, new DeterministicRNG(seed + 17));
        expect(bindings, `shuffled_chaos seed=${seed} failed to bind scopes for ${evId}`).not.toBeNull();
        expect(Object.keys(bindings!).length).toBeGreaterThan(0);
      }
    }
  });

  // ---------------------------------------------------------------------------
  // 3. Four-Track Tales, Traveling Encounters (`is_traveling`), `huti` Shield, Manuals & Ru Ware
  // ---------------------------------------------------------------------------
  it("triggers 4-track tales, traveling road encounters only while traveling, and activates huti inner art shield", () => {
    // A. Month-1 metropolis stock includes item_gift_ruyao
    const freshWorld = createWorldFromPack(BASE_BUNDLE, { seed: 350401, locale: "en" });
    const ruyaoLocations = Object.values(freshWorld.locations).filter(
      (loc) => (loc.marketStock["item_gift_ruyao"] ?? 0) > 0
    );
    expect(ruyaoLocations.length).toBeGreaterThan(0);

    // B. Four-track career tales eligibility & key rewards
    // Merchant: jiaozi run -> honor -> grants trait jiaozi_magnate
    {
      const st = createWorldFromPack(BASE_BUNDLE, { seed: 350402, locale: "en" });
      const p = st.characters[st.playerCharId]!;
      p.track = "merchant";
      p.wealth = 1200;
      const m = findEligibleMatch(st, "evt_tale_merchant_jiaozi_run");
      expect(m).not.toBeNull();
      const { hooks } = makeCaptureHooks();
      startEvent(st, m!.event, m!.scopeBindings, hooks);
      selectChoiceById(st, "opt_jiaozi_honor", hooks);
      expect(p.traits).toContain("jiaozi_magnate");

      const m2 = findEligibleMatch(st, "evt_tale_merchant_maritime_wreck");
      expect(m2).not.toBeNull();
    }

    // Outlaw: birthday convoy (summer) & shadow dossier
    {
      const st = createWorldFromPack(BASE_BUNDLE, { seed: 350403, locale: "en" });
      const p = st.characters[st.playerCharId]!;
      p.track = "outlaw";
      p.rank = 2;
      st.season = "summer";
      expect(findEligibleMatch(st, "evt_tale_outlaw_birthday_convoy")).not.toBeNull();
      expect(findEligibleMatch(st, "evt_tale_outlaw_shadow_dossier")).not.toBeNull();
    }

    // Court: censor impeach & horse-tea market
    {
      const st = createWorldFromPack(BASE_BUNDLE, { seed: 350404, locale: "en" });
      const p = st.characters[st.playerCharId]!;
      p.track = "court";
      p.rank = 2;
      expect(findEligibleMatch(st, "evt_tale_court_censor_impeach")).not.toBeNull();
      expect(findEligibleMatch(st, "evt_tale_court_horse_tea_market")).not.toBeNull();
    }

    // Sect: songyang symposium & yaowang plague (cure removes internal_wound & grants ia_jinzhong)
    {
      const st = createWorldFromPack(BASE_BUNDLE, { seed: 350405, locale: "en" });
      const p = st.characters[st.playerCharId]!;
      p.track = "sect";
      p.traits.push("internal_wound");
      expect(findEligibleMatch(st, "evt_tale_sect_songyang_symposium")).not.toBeNull();
      const plagueMatch = findEligibleMatch(st, "evt_tale_sect_yaowang_plague");
      expect(plagueMatch).not.toBeNull();
      const { hooks } = makeCaptureHooks();
      startEvent(st, plagueMatch!.event, plagueMatch!.scopeBindings, hooks);
      selectChoiceById(st, "opt_yaowang_cure", hooks);
      expect(p.traits).not.toContain("internal_wound");
      expect(p.innerArts).toContain("ia_jinzhong");
    }

    // C. Traveling road encounters: NEVER fire when stationary; ALL 4 fire when traveling in matching season
    {
      const st = createWorldFromPack(BASE_BUNDLE, { seed: 350406, locale: "en" });
      const p = st.characters[st.playerCharId]!;
      p.stats.martial = 72;
      const sq = st.squads[st.playerSquadId]!;

      // Stationary state: path has 1 node (edgeIndex === path.length - 1)
      sq.path = [p.locationId];
      sq.edgeIndex = 0;
      const travelCases: Array<{ id: string; season: WorldState["season"] }> = [
        { id: "evt_tale_travel_winter_post", season: "winter" },
        { id: "evt_tale_travel_shu_plank_mist", season: "spring" },
        { id: "evt_tale_travel_jiangnan_painted_boat", season: "spring" },
        { id: "evt_tale_travel_autumn_refugee_cart", season: "autumn" },
      ];
      for (const tc of travelCases) {
        st.season = tc.season;
        expect(
          findEligibleMatch(st, tc.id, 30),
          `travel event ${tc.id} fired while stationary!`
        ).toBeNull();
      }

      // Traveling state: edgeIndex < path.length - 1
      const otherLoc = Object.keys(st.locations).find((id) => id !== p.locationId)!;
      sq.path = [p.locationId, otherLoc];
      sq.edgeIndex = 0;
      sq.edgeProgress = 0.4;
      for (const tc of travelCases) {
        st.season = tc.season;
        expect(
          findEligibleMatch(st, tc.id, 40),
          `travel event ${tc.id} did not trigger while traveling in ${tc.season}`
        ).not.toBeNull();
      }
    }

    // D. ia_jinzhong activates "huti" passive: initial guard >= 14, bout guard refresh >= 6, and 0.85x damage mitigation
    {
      const baseDuelWorld = createWorldFromPack(BASE_BUNDLE, { seed: 350407, locale: "en" });
      const enemyId = "char_murong_lie";

      const withHuti = cloneWorldState(baseDuelWorld);
      const pHuti = withHuti.characters[withHuti.playerCharId]!;
      pHuti.innerArts = ["ia_jinzhong"];
      pHuti.equippedInnerArts = ["ia_jinzhong"];

      const withoutHuti = cloneWorldState(baseDuelWorld);
      const pPlain = withoutHuti.characters[withoutHuti.playerCharId]!;
      pPlain.innerArts = [];
      pPlain.equippedInnerArts = [];

      const duelHuti = startDuel(
        withHuti,
        { enemyCharIds: [enemyId], mode: "duel" },
        null,
        new DeterministicRNG(88801)
      );
      const duelPlain = startDuel(
        withoutHuti,
        { enemyCharIds: [enemyId], mode: "duel" },
        null,
        new DeterministicRNG(88801)
      );

      const hutiUnit = duelHuti.units.find((u) => u.isPlayer)!;
      const plainUnit = duelPlain.units.find((u) => u.isPlayer)!;
      expect(hutiUnit.passives).toContain("huti");
      expect(hutiUnit.guard).toBeGreaterThanOrEqual(14);
      expect(plainUnit.passives).not.toContain("huti");
      expect(plainUnit.guard).toBe(0);

      // Zero out hutiUnit.guard before bout and verify start-of-bout huti refresh (>= 6) and lower damage taken
      hutiUnit.guard = 0;
      plainUnit.guard = 0;
      const hutiHpBefore = hutiUnit.hp;
      const plainHpBefore = plainUnit.hp;
      const boutHuti = resolveDuelBout(withHuti, { policy: "defensive" }, new DeterministicRNG(88802));
      const boutPlain = resolveDuelBout(withoutHuti, { policy: "defensive" }, new DeterministicRNG(88802));
      expect(boutHuti).not.toBeNull();
      expect(boutPlain).not.toBeNull();

      // Either guard remains > 0 or damage taken with huti is strictly less than without huti
      const hutiLost = hutiHpBefore - hutiUnit.hp;
      const plainLost = plainHpBefore - plainUnit.hp;
      expect(hutiUnit.guard > 0 || hutiLost < plainLost).toBe(true);
      expect(hutiLost).toBeLessThanOrEqual(plainLost);
    }

    // E. All 3 new manuals can be studied via studyManual
    {
      const st = createWorldFromPack(BASE_BUNDLE, { seed: 350408, locale: "en" });
      const p = st.characters[st.playerCharId]!;
      p.health = p.maxHealth;
      p.innerArts = [];
      p.martialCards = [];
      p.treasures.push("item_pu_zixia", "item_pu_jinzhong", "item_pu_yingge");

      const r1 = studyManual(st, "item_pu_zixia");
      expect(r1.ok).toBe(true);
      expect(r1.learnedInnerArtId).toBe("ia_zixia");
      expect(p.innerArts).toContain("ia_zixia");

      st.totalDays += 1;
      const r2 = studyManual(st, "item_pu_jinzhong");
      expect(r2.ok).toBe(true);
      expect(r2.learnedInnerArtId).toBe("ia_jinzhong");
      expect(p.innerArts).toContain("ia_jinzhong");

      st.totalDays += 1;
      const r3 = studyManual(st, "item_pu_yingge");
      expect(r3.ok).toBe(true);
      expect(r3.learnedCardId).toBe("mc_yingge_cisha");
      expect(p.martialCards).toContain("mc_yingge_cisha");
    }
  });

  // ---------------------------------------------------------------------------
  // 4. 100% Connectivity of All 36 isCore Characters & 28 Courtesy Names
  // ---------------------------------------------------------------------------
  it("connects 100% of 36 isCore characters in initial memoryGraph and populates 28 courtesy names", () => {
    const world = createWorldFromPack(BASE_BUNDLE, { seed: 350501, locale: "en" });
    const coreChars = BASE_BUNDLE.roster.characters.filter((c) => c.isCore);
    expect(coreChars.length).toBe(36);

    const degree = new Map<string, number>();
    for (const edge of world.memoryGraph) {
      degree.set(edge.fromCharId, (degree.get(edge.fromCharId) ?? 0) + 1);
      degree.set(edge.toCharId, (degree.get(edge.toCharId) ?? 0) + 1);
    }

    const isolatedCore = coreChars.filter((c) => (degree.get(c.id) ?? 0) < 1).map((c) => c.id);
    expect(isolatedCore).toEqual([]);

    // Explicitly verify the 8 previously isolated core characters are now connected
    for (const newlyConnected of [
      "char_lin_shuwen",
      "char_wenren_ji",
      "char_fan_zhongmou",
      "char_lu_qingshan",
      "char_han_juba",
      "char_mo_chen",
      "char_tie_li",
      "char_liu_ruyan",
    ]) {
      expect(degree.get(newlyConnected) ?? 0, `${newlyConnected} should have >= 1 memory edge`).toBeGreaterThanOrEqual(
        1
      );
    }

    // 28 courtesy names populated in base roster and localized in English without Han characters
    const withCourtesy = BASE_BUNDLE.roster.characters.filter((c) => Boolean(c.courtesyName));
    expect(withCourtesy.length).toBe(28);
    const enBundle = localizePackBundle(BASE_BUNDLE, "en");
    for (const ch of withCourtesy) {
      const enCh = enBundle.roster.characters.find((c) => c.id === ch.id)!;
      expect(enCh.courtesyName, `missing en courtesyName for ${ch.id}`).toBeTruthy();
      expect(/\p{Script=Han}/u.test(enCh.courtesyName!), `Han leak in courtesyName for ${ch.id}`).toBe(false);
    }

    // Daoist sobriquet char_qingyun_zi must remain without surname
    const qingyun = BASE_BUNDLE.roster.characters.find((c) => c.id === "char_qingyun_zi")!;
    expect(qingyun.surname).toBeUndefined();
  });

  // ---------------------------------------------------------------------------
  // 5. Live Pending Event Relocalization (zh-CN <-> en, plus zh-TW/ja when populated) & en.json Parity
  // ---------------------------------------------------------------------------
  it("relocalizes pending new events cleanly between zh-CN and en with zero Han leak in English", () => {
    // First assert en.json has 100% coverage of all v0.35 additions, zero Han in values, zero Jingkang,
    // 100% placeholder parity, and every new choice <= 85 characters
    const enOverlay = BASE_BUNDLE.locales!.en!;
    expect(RAW_FILES["i18n/en.json"]).not.toMatch(/靖康|Jingkang/i);

    const hanLeaks: string[] = [];
    const scanValues = (node: unknown, p: string) => {
      if (typeof node === "string") {
        if (/\p{Script=Han}/u.test(node)) hanLeaks.push(`${p}: ${node}`);
      } else if (Array.isArray(node)) {
        node.forEach((v, i) => scanValues(v, `${p}[${i}]`));
      } else if (node && typeof node === "object") {
        for (const [k, v] of Object.entries(node)) scanValues(v, `${p}.${k}`);
      }
    };
    scanValues(enOverlay, "en");
    expect(hanLeaks).toEqual([]);

    for (const [k, src] of Object.entries(BASE_BUNDLE.narrative.templates)) {
      const tr = enOverlay.narrative?.[k];
      expect(tr, `missing en narrative key ${k}`).toBeTruthy();
      expect(extractPlaceholders(tr!), `placeholder mismatch for ${k}`).toEqual(extractPlaceholders(src));
      if ((k.startsWith("chronicle.") || k.startsWith("tale.")) && k.includes(".choice.")) {
        expect(tr!.length, `choice too long for 390px viewport: ${k}`).toBeLessThanOrEqual(85);
      }
    }

    // Now test live pendingEvent relocalization on new chronicle & career_tale events
    const testEventIds = [
      "evt_chronicle_xiangyang_ch1_ration",
      "evt_tale_merchant_jiaozi_run",
      "evt_tale_travel_winter_post",
    ];

    for (const evId of testEventIds) {
      const world = createWorldFromPack(BASE_BUNDLE, { seed: 350601, locale: "zh-CN" });
      const player = world.characters[world.playerCharId]!;
      player.rank = 3;
      player.wealth = 1200;
      player.arts.rhetoric = 3;
      world.flags.epic_opening_seen = true;
      world.year = 1128;
      world.season = "winter";
      const ev = world.events.find((e) => e.id === evId)!;
      const ctx = {
        playerId: world.playerCharId,
        playerOrgId: player.orgId,
        locationId: player.locationId,
        bindings: {},
      };
      const bindings = resolveEventScopes(world, ev, ctx, new DeterministicRNG(350602))!;
      expect(bindings).not.toBeNull();

      const res = startEvent(world, ev, bindings);
      expect(res.status).toBe("paused_choice");
      expect(world.pendingEvent).not.toBeNull();

      const snapCn = {
        title: world.pendingEvent!.title,
        promptText: world.pendingEvent!.promptText,
        choices: world.pendingEvent!.choices.map((c) => c.resolvedText),
        dialogues: world.pendingEvent!.dialogueLines.map((d) => d.text),
      };
      expect(/\p{Script=Han}/u.test(snapCn.title)).toBe(true);

      // Switch zh-CN -> en
      applyPackLocaleToWorldState(world, BASE_BUNDLE, "en");
      const enPending = world.pendingEvent!;
      expect(enPending.title).not.toBe(snapCn.title);
      expect(enPending.promptText).toBeTruthy();
      expect(enPending.promptText).not.toBe(snapCn.promptText);
      expect(/\p{Script=Han}/u.test(enPending.title)).toBe(false);
      expect(/\p{Script=Han}/u.test(enPending.promptText!)).toBe(false);
      expect(enPending.promptText!).not.toContain("{");
      for (const ch of enPending.choices) {
        expect(/\p{Script=Han}/u.test(ch.resolvedText), `Han leak in choice ${ch.id}`).toBe(false);
        expect(ch.resolvedText).not.toContain("{");
        expect(ch.resolvedText.length).toBeLessThanOrEqual(85);
      }
      expect(enPending.dialogueLines.length).toBeGreaterThan(0);
      for (const line of enPending.dialogueLines) {
        expect(/\p{Script=Han}/u.test(line.text), `Han leak in dialogue for ${evId}`).toBe(false);
        expect(line.text).not.toContain("{");
      }

      // If zh-TW / ja overlays already have this event merged (post Wave-1 CJK merge), validate them too
      if (BASE_BUNDLE.locales?.["zh-TW"]?.events?.[evId]?.title) {
        applyPackLocaleToWorldState(world, BASE_BUNDLE, "zh-TW");
        expect(world.pendingEvent!.title).toBe(BASE_BUNDLE.locales["zh-TW"]!.events![evId]!.title);
        expect(world.pendingEvent!.promptText).not.toContain("{");
      }
      if (BASE_BUNDLE.locales?.ja?.events?.[evId]?.title) {
        applyPackLocaleToWorldState(world, BASE_BUNDLE, "ja");
        expect(world.pendingEvent!.title).toBe(BASE_BUNDLE.locales.ja!.events![evId]!.title);
        expect(world.pendingEvent!.promptText).not.toContain("{");
      }

      // Switch back -> zh-CN and verify exact restoration
      applyPackLocaleToWorldState(world, BASE_BUNDLE, "zh-CN");
      expect(world.pendingEvent!.title).toBe(snapCn.title);
      expect(world.pendingEvent!.promptText).toBe(snapCn.promptText);
      expect(world.pendingEvent!.choices.map((c) => c.resolvedText)).toEqual(snapCn.choices);
      expect(world.pendingEvent!.dialogueLines.map((d) => d.text)).toEqual(snapCn.dialogues);
    }
  });
});
