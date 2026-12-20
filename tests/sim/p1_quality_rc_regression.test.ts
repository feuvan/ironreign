import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { setLocale } from "../../src/i18n/core";
import {
  extractJsonFilesFromZip,
  stripCommonModRootPrefix,
} from "../../src/platform/zipModReader";
import {
  maintainWorldPopulationAndRoster,
  runMonthlyAiTick,
  severDefunctOrganizationLinks,
} from "../../src/sim/agentAi";
import {
  completeBattle,
  getActiveBattle,
  launchPlayerCampaign,
  openGateFromInside,
  startBattle,
  stepBattleAiTurn,
} from "../../src/sim/battle";
import {
  acceptCouncilMission,
  changeTrack,
  completeCouncilMission,
  declareIndependenceOrUsurp,
  executeRankZeroDuty,
  grantConcurrentTitle,
  issueDelegationPolicy,
  openCouncil,
} from "../../src/sim/career";
import { applyDuelFateChoice, startDuel } from "../../src/sim/duel";
import { applyMonthlyEconomyAndUpkeep } from "../../src/sim/economy";
import { resolveEventScopes } from "../../src/sim/interpreter/scope";
import { startEvent, submitChoice } from "../../src/sim/interpreter/vm";
import {
  applyLegacyInheritance,
  getInheritanceCandidates,
} from "../../src/sim/memoryGraph";
import {
  applyPackLocaleToWorldState,
  buildPackBundleFromRawFiles,
  createWorldFromPack,
  localizePackBundle,
} from "../../src/sim/packLoader";
import { playDebateCard, startDebate } from "../../src/sim/rhetoric";
import { DeterministicRNG } from "../../src/sim/rng";
import { cleanupCharacterWorldPresence } from "../../src/sim/stateStore";
import {
  apprenticeToMaster,
  checkSquadProximity,
  conscriptTroops,
  getCharacterPassAccessOrgIds,
} from "../../src/sim/timeEngine";
import type { SimHooks } from "../../src/sim/types";

const DAYIN_DIR = path.resolve(__dirname, "../../packs/dayin-core");
const EN_LOCALE_DIR = path.resolve(__dirname, "../../src/i18n/locales/en");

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

function makeWorld(seed = 20261220, locale: "zh-CN" | "en" | "zh-TW" | "ja" = "zh-CN") {
  setLocale(locale);
  return createWorldFromPack(BUNDLE, {
    scenarioId: "epic_crack",
    seed,
    locale,
  });
}

function buildStoredZipArchive(entries: Record<string, string>): ArrayBuffer {
  const encoder = new TextEncoder();
  const fileParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;
  let count = 0;

  for (const [name, content] of Object.entries(entries)) {
    const nameBytes = encoder.encode(name);
    const dataBytes = encoder.encode(content);
    const lfh = new Uint8Array(30 + nameBytes.length + dataBytes.length);
    const lfhView = new DataView(lfh.buffer);
    lfhView.setUint32(0, 0x04034b50, true);
    lfhView.setUint16(4, 20, true);
    lfhView.setUint16(8, 0, true); // method 0 (stored)
    lfhView.setUint32(18, dataBytes.length, true);
    lfhView.setUint32(22, dataBytes.length, true);
    lfhView.setUint16(26, nameBytes.length, true);
    lfh.set(nameBytes, 30);
    lfh.set(dataBytes, 30 + nameBytes.length);
    fileParts.push(lfh);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cdView = new DataView(cd.buffer);
    cdView.setUint32(0, 0x02014b50, true);
    cdView.setUint16(4, 20, true);
    cdView.setUint16(6, 20, true);
    cdView.setUint16(10, 0, true);
    cdView.setUint32(20, dataBytes.length, true);
    cdView.setUint32(24, dataBytes.length, true);
    cdView.setUint16(28, nameBytes.length, true);
    cdView.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    cdParts.push(cd);

    offset += lfh.length;
    count += 1;
  }

  const cdSize = cdParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(8, count, true);
  eocdView.setUint16(10, count, true);
  eocdView.setUint32(12, cdSize, true);
  eocdView.setUint32(16, offset, true);

  const total = offset + cdSize + 22;
  const out = new Uint8Array(total);
  let ptr = 0;
  for (const p of fileParts) {
    out.set(p, ptr);
    ptr += p.length;
  }
  for (const p of cdParts) {
    out.set(p, ptr);
    ptr += p.length;
  }
  out.set(eocd, ptr);
  return out.buffer;
}

describe("P1 Release-Candidate Quality Regression Suite (QA-010 ~ QA-024)", () => {
  it("QA-010: blocks unaffiliated Rank-0 duty before deducting stamina, while affiliated Rank-0 earns +35 Merit", () => {
    const state = makeWorld(9101);
    const player = state.characters[state.playerCharId]!;
    player.orgId = null;
    player.rank = 0;
    player.health = 90;

    const blocked = executeRankZeroDuty(state, player.locationId, player.id);
    expect(blocked.ok).toBe(false);
    expect(blocked.meritGained).toBe(0);
    expect(player.health).toBe(90);

    // Join local organization and execute Rank-0 duty -> earns +35 merit
    const locOrgId = state.locations[player.locationId]?.ownerOrgId ?? "org_sect_taihu";
    player.orgId = locOrgId;
    const okRes = executeRankZeroDuty(state, player.locationId, player.id);
    expect(okRes.ok).toBe(true);
    expect(okRes.meritGained).toBe(35);
    expect(player.health).toBe(76);
  });

  it("QA-011: purges zombie alliances on 0-member/dead-leader orgs, replenishes wanderers, and erodes superpower hegemony peace", () => {
    const state = makeWorld(9111);
    const rng = new DeterministicRNG(9111);

    // Turn org_shuofang_zhen into a defeated 0-location, 0-member zombie org holding an alliance
    for (const loc of Object.values(state.locations)) {
      if (loc.ownerOrgId === "org_shuofang_zhen") {
        loc.ownerOrgId = "org_dayin_court";
      }
    }
    for (const ch of Object.values(state.characters)) {
      if (ch.orgId === "org_shuofang_zhen") {
        ch.alive = false;
      }
    }
    for (const [sqId, sq] of Object.entries(state.squads)) {
      if (sq.orgId === "org_shuofang_zhen") delete state.squads[sqId];
    }
    const dayin = state.organizations["org_dayin_court"]!;
    const shuofang = state.organizations["org_shuofang_zhen"]!;
    if (!dayin.allies.includes(shuofang.id)) dayin.allies.push(shuofang.id);
    if (!shuofang.allies.includes(dayin.id)) shuofang.allies.push(dayin.id);

    maintainWorldPopulationAndRoster(state, rng);
    expect(shuofang.leaderId).toBeNull();
    expect(shuofang.allies).toEqual([]);
    expect(dayin.allies.includes(shuofang.id)).toBe(false);

    // Verify free-agent replenishment works when population drops below 96
    const aliveList = Object.values(state.characters).filter(
      (c) => c.alive && c.id !== state.playerCharId
    );
    for (const c of aliveList.slice(0, 45)) {
      c.alive = false;
      cleanupCharacterWorldPresence(state, c.id);
    }
    for (let m = 0; m < 8; m++) {
      maintainWorldPopulationAndRoster(state, rng);
    }
    const wanderers = Object.values(state.characters).filter(
      (c) => c.alive && c.orgId === null
    );
    expect(wanderers.length).toBeGreaterThan(0);

    // Superpower hegemony friction: give two bordering court powers >= 6 cities and high relation + alliance
    const qilu = state.organizations["org_qilu_du"]!;
    const allCities = Object.values(state.locations).filter((l) => l.type === "city");
    for (let i = 0; i < allCities.length; i++) {
      allCities[i]!.ownerOrgId = i % 2 === 0 ? dayin.id : qilu.id;
    }
    dayin.relations[qilu.id] = 24;
    qilu.relations[dayin.id] = 24;
    dayin.allies = [qilu.id];
    qilu.allies = [dayin.id];

    runMonthlyAiTick(state, rng);
    expect(dayin.relations[qilu.id]!).toBeLessThan(24);
    expect(dayin.allies.includes(qilu.id)).toBe(false);
    severDefunctOrganizationLinks(state, shuofang.id);
  });

  it("QA-012: directs mentored edges from disciple -> master and never ranks master/elders as disciple heirs", () => {
    const state = makeWorld(9121);
    // Shen Qingqiu (23) -> Master Lu Canghai (62)
    state.playerCharId = "char_shen_qingqiu";
    const shen = state.characters["char_shen_qingqiu"]!;
    const lu = state.characters["char_lu_canghai"]!;
    expect(shen.masterId).toBe(lu.id);

    const candidates = getInheritanceCandidates(state, shen.id);
    expect(candidates.some((c) => c.charId === lu.id && c.relation === "disciple")).toBe(false);
    expect(candidates.some((c) => c.charId === lu.id)).toBe(false);

    // Also verify apprenticeToMaster creates mentored edge from disciple -> master
    const young = Object.values(state.characters).find(
      (c) =>
        c.alive &&
        c.id !== lu.id &&
        !(lu.discipleIds ?? []).includes(c.id) &&
        c.age < 35
    )!;
    state.playerCharId = young.id;
    young.locationId = lu.locationId;
    young.masterId = undefined;
    young.affinityToPlayer = 80;
    lu.affinityToPlayer = 80;
    lu.stats.martial = 98;
    young.stats.martial = 60;
    state.memoryGraph = [];
    const res = apprenticeToMaster(state, lu.id);
    expect(res.ok).toBe(true);
    expect(
      state.memoryGraph.some(
        (m) => m.type === "mentored" && m.fromCharId === young.id && m.toCharId === lu.id
      )
    ).toBe(true);
  });

  it("QA-013: resolves debate stakes identically across zh-CN and en via explicit DebateStakeKind", () => {
    for (const loc of ["zh-CN", "en"] as const) {
      const state = makeWorld(9131, loc);
      const player = state.characters[state.playerCharId]!;
      player.track = "court";
      player.orgId = "org_dayin_court";
      player.rank = 3;
      player.stats.intellect = 98;
      player.stats.charm = 98;
      player.arts.rhetoric = 5;

      const rival = state.characters["char_gao_canglan"]!;
      rival.orgId = "org_qilu_du";
      rival.personality.greedy = 95;
      state.organizations["org_dayin_court"]!.allies = [];
      state.organizations["org_qilu_du"]!.allies = [];

      const coalitionEvt = state.events.find(
        (e) => e.id === "evt_war_alliance_grand_coalition"
      )!;
      const hooks: SimHooks = {
        onStartDebate: (st, spec, cont) => {
          startDebate(st, spec, cont);
        },
      };
      startEvent(
        state,
        coalitionEvt,
        {
          rivalHegemon: rival.id,
          strategicCity: "loc_bianjing",
          rivalOrg: "org_qilu_du",
          hero: player.id,
        },
        hooks
      );
      const summitIdx = state.pendingEvent!.choices.findIndex(
        (c) => c.id === "opt_diplomatic_summit"
      );
      submitChoice(state, summitIdx, hooks);
      expect(state.pendingDebate?.stakeKind).toBe("alliance");

      let step = playDebateCard(state, "bribe", hooks);
      while (!step.finished) {
        step = playDebateCard(state, "bribe", hooks);
      }
      expect(step.won).toBe(true);
      expect(step.outcomeResult?.logs.length).toBeGreaterThan(0);
      expect(state.organizations["org_dayin_court"]!.allies).toContain("org_qilu_du");
    }

    // Outlaw amnesty debate ("招安官爵" in zh-CN) has stakeKind "scripted" and MUST NOT recruit Court Envoy into outlaw org!
    const outlawState = makeWorld(9132, "zh-CN");
    const outlawPlayer = outlawState.characters[outlawState.playerCharId]!;
    outlawPlayer.track = "outlaw";
    outlawPlayer.orgId = "org_outlaw_funiu";
    outlawPlayer.rank = 2;
    outlawPlayer.stats.intellect = 96;
    outlawPlayer.stats.charm = 96;
    outlawPlayer.arts.rhetoric = 5;
    const envoy = outlawState.characters["char_xiao_jingxuan"]!;
    envoy.orgId = "org_dayin_court";
    envoy.track = "court";
    envoy.personality.greedy = 95;

    startDebate(outlawState, {
      targetCharId: envoy.id,
      topicKey: "gov_outlaw_amnesty",
      stakes: "招安官爵",
      stakeKind: "scripted",
    });
    let stepAmnesty = playDebateCard(outlawState, "bribe");
    while (!stepAmnesty.finished) {
      stepAmnesty = playDebateCard(outlawState, "bribe");
    }
    expect(stepAmnesty.won).toBe(true);
    expect(envoy.orgId).toBe("org_dayin_court");
  });

  it("QA-014: AI continues siege/sweeping when all player units hide in forests, and openGateFromInside enforces team & action guards", () => {
    const state = makeWorld(9141);
    state.characters[state.playerCharId]!.orgId = "org_dayin_court";
    startBattle(state, {
      locationId: "loc_luodu",
      attackerOrgId: "org_qilu_du",
      defenderOrgId: "org_dayin_court",
      isSiege: true,
      attackerCharId: "char_gao_canglan",
      defenderCharId: state.playerCharId,
    });
    const bat = getActiveBattle(state)!;
    // Hide all defender units in forest
    for (const u of bat.units) {
      if (u.team === "defender") {
        u.hidden = true;
        u.x = 12;
        u.y = 1;
      }
    }
    // Defender dead_squad standing inside own gate MUST NOT be allowed to blow open own gate!
    const defUnit = bat.units.find((u) => u.team === "defender" && u.alive)!;
    defUnit.troopType = "dead_squad";
    defUnit.x = 9;
    defUnit.y = 5;
    bat.activeTeam = "defender";
    bat.stratagemPoints.defender = 90;
    expect(openGateFromInside(state, defUnit.id).ok).toBe(false);
    expect(bat.gateOpen).toBe(false);

    // Switch to AI attacker turn with all defenders hidden -> AI must advance toward gate instead of breaking out!
    defUnit.x = 12;
    defUnit.y = 1;
    const initialSumX = bat.units
      .filter((u) => u.team === "attacker" && u.alive)
      .reduce((s, u) => s + u.x, 0);
    const gateHpBefore = bat.gateHp;
    bat.activeTeam = "attacker";
    stepBattleAiTurn(state);
    const afterSumX = bat.units
      .filter((u) => u.team === "attacker" && u.alive)
      .reduce((s, u) => s + u.x, 0);
    expect(afterSumX > initialSumX || bat.gateHp < gateHpBefore).toBe(true);

    // Attacker dead_squad already acted cannot double-act with openGateFromInside
    const atkUnit = bat.units.find((u) => u.team === "attacker" && u.alive)!;
    atkUnit.troopType = "dead_squad";
    atkUnit.x = 9;
    atkUnit.y = 5;
    atkUnit.acted = true;
    bat.activeTeam = "attacker";
    bat.stratagemPoints.attacker = 90;
    expect(openGateFromInside(state, atkUnit.id).ok).toBe(false);
  });

  it("QA-015: prevents 0-garrison militia inflation, returns overflow troops to staging city, keeps conscription within post-levy cap, and avoids random war on unclaimed land", () => {
    // 1. 0-garrison militia fallback must not turn into 1,800 permanent troops on defender_win
    const militiaState = makeWorld(9151);
    const emptyCity = militiaState.locations["loc_luodu"]!;
    emptyCity.totalGarrison = 0;
    emptyCity.garrisonTroops = {};
    startBattle(militiaState, {
      locationId: emptyCity.id,
      attackerOrgId: "org_qilu_du",
      defenderOrgId: emptyCity.ownerOrgId ?? "org_dayin_court",
      isSiege: true,
    });
    const mBat = getActiveBattle(militiaState)!;
    expect(mBat.defenderIsMilitiaFallback).toBe(true);
    mBat.outcome = "defender_win";
    completeBattle(militiaState);
    expect(emptyCity.totalGarrison).toBe(0);

    // 2. Overflow elite troops return to stagingLocationId when capturing a small pass
    const overflowState = makeWorld(9152);
    const player = overflowState.characters[overflowState.playerCharId]!;
    player.track = "court";
    player.orgId = "org_dayin_court";
    player.rank = 4;
    const staging = overflowState.locations["loc_luodu"]!;
    staging.ownerOrgId = "org_dayin_court";
    staging.totalGarrison = 4000;
    staging.garrisonTroops = { sword_shield: 4000 };
    player.locationId = staging.id;

    const smallPass = Object.values(overflowState.locations).find(
      (l) => l.id !== staging.id && l.ownerOrgId !== "org_dayin_court"
    )!;
    smallPass.population = 1200; // maxGarrison = 300
    smallPass.totalGarrison = 200;
    smallPass.garrisonTroops = { sword_shield: 200 };

    // Ensure direct road for launchPlayerCampaign
    overflowState.roads.push({
      id: "road_test_overflow",
      from: staging.id,
      to: smallPass.id,
      distance: 40,
      terrain: "plain",
    });
    const launchRes = launchPlayerCampaign(overflowState, smallPass.id, true);
    expect(launchRes.ok).toBe(true);
    const stagingRemainingAfterMarch = staging.totalGarrison;

    const oBat = getActiveBattle(overflowState)!;
    oBat.outcome = "attacker_win";
    completeBattle(overflowState);
    expect(smallPass.totalGarrison).toBeLessThanOrEqual(300);
    expect(staging.totalGarrison).toBeGreaterThan(stagingRemainingAfterMarch);

    // 3. Conscription + monthly tick keeps totalGarrison & sum(garrisonTroops) strictly synchronized
    const capState = makeWorld(9153);
    const capPlayer = capState.characters[capState.playerCharId]!;
    capPlayer.track = "court";
    capPlayer.orgId = "org_dayin_court";
    capPlayer.rank = 4;
    capPlayer.wealth = 50000;
    const capLoc = capState.locations["loc_luodu"]!;
    capLoc.ownerOrgId = "org_dayin_court";
    capLoc.population = 1000;
    capLoc.totalGarrison = 210;
    capLoc.garrisonTroops = { sword_shield: 210 };
    capPlayer.locationId = capLoc.id;
    const cRes = conscriptTroops(capState, capLoc.id, 200, "sword_shield");
    expect(cRes).toBe(40);
    runMonthlyAiTick(capState, new DeterministicRNG(9153));
    const troopSumAfterMonth = Object.values(capLoc.garrisonTroops).reduce(
      (s, v) => s + (v ?? 0),
      0
    );
    expect(troopSumAfterMonth).toBe(capLoc.totalGarrison);
    expect(capLoc.totalGarrison).toBeLessThanOrEqual(Math.floor(capLoc.population * 0.25));

    // 4. Attacking an unclaimed neutral stronghold does NOT declare war on org_dayin_court
    const neutralState = makeWorld(9154);
    const nPlayer = neutralState.characters[neutralState.playerCharId]!;
    nPlayer.track = "court";
    nPlayer.orgId = "org_qilu_du";
    nPlayer.rank = 4;
    const qiluOrg = neutralState.organizations["org_qilu_du"]!;
    qiluOrg.atWarWith = [];
    const nStaging = Object.values(neutralState.locations).find(
      (l) => l.ownerOrgId === "org_qilu_du" && l.totalGarrison >= 1000
    )!;
    nPlayer.locationId = nStaging.id;
    const neutralTarget = Object.values(neutralState.locations).find(
      (l) => l.id !== nStaging.id && l.ownerOrgId !== "org_qilu_du"
    )!;
    neutralTarget.ownerOrgId = null;
    neutralTarget.rulerCharId = null;
    neutralState.roads.push({
      id: "road_test_neutral",
      from: nStaging.id,
      to: neutralTarget.id,
      distance: 35,
      terrain: "plain",
    });
    const neutralLaunch = launchPlayerCampaign(neutralState, neutralTarget.id, false);
    expect(neutralLaunch.ok).toBe(true);
    expect(qiluOrg.atWarWith).toEqual([]);
  });

  it("QA-016: purges deceased NPC squads on execution and clears successor's old NPC squad on inheritance", () => {
    const state = makeWorld(9161);
    const ambientSquad = Object.values(state.squads).find(
      (sq) => sq.id !== state.playerSquadId
    )!;
    const victimId = ambientSquad.ownerCharId;
    startDuel(state, { enemyCharIds: [victimId], mode: "duel" });
    const duel = state.pendingDuel!;
    duel.outcome = "win";
    for (const u of duel.units) {
      if (!u.isPlayer) {
        u.hp = 0;
        u.alive = false;
      }
    }
    applyDuelFateChoice(state, "execute");
    expect(state.characters[victimId]!.alive).toBe(false);
    expect(
      Object.values(state.squads).some((sq) => sq.ownerCharId === victimId)
    ).toBe(false);

    // Inheritance must remove successor's old non-player squad so they never self-intercept
    const remSquad = Object.values(state.squads).find(
      (sq) => sq.id !== state.playerSquadId && state.characters[sq.ownerCharId]?.alive
    )!;
    const successorId = remSquad.ownerCharId;
    state.memoryGraph.push({
      id: "mem_sworn_succ",
      fromCharId: successorId,
      toCharId: state.playerCharId,
      type: "saved_life",
      weight: 90,
      noteKey: "mem.inn_brawl_bond",
      createdYear: state.year,
      createdMonth: state.month,
      createdDay: state.day,
    });
    const oldPlayer = state.characters[state.playerCharId]!;
    oldPlayer.alive = false;
    const inhRes = applyLegacyInheritance(state, oldPlayer.id, successorId);
    expect(inhRes.ok).toBe(true);
    expect(state.playerCharId).toBe(successorId);
    expect(
      Object.values(state.squads).filter((sq) => sq.ownerCharId === successorId).length
    ).toBe(1);
    expect(checkSquadProximity(state)).toBeNull();
  });

  it("QA-017: voids cross-org missions on faction switch and suspends ConcurrentTitle pass/stipend/delegation during war", () => {
    const state = makeWorld(9171);
    const player = state.characters[state.playerCharId]!;
    player.track = "court";
    player.orgId = "org_dayin_court";
    player.rank = 3;
    player.locationId = "loc_luodu";

    const sessionRes = openCouncil(state, player.id);
    expect(sessionRes.ok).toBe(true);
    const firstMission = sessionRes.session!.missions[0]!;
    expect(acceptCouncilMission(state, firstMission.id, player.id).ok).toBe(true);
    state.activeMissions = state.activeMissions ?? {};
    state.activeMissions[player.id]!.progressDone = true;

    // Defect to Qilu -> old Dayin mission MUST be voided!
    changeTrack(state, player.id, "court", "org_qilu_du", { mode: "switch", targetRank: 2 });
    expect(state.activeMissions?.[player.id]).toBeUndefined();
    expect(completeCouncilMission(state, player.id).ok).toBe(false);

    // Grant ConcurrentTitle on Dayin, then declare war between Qilu and Dayin
    grantConcurrentTitle(state, player.id, "org_dayin_court", { bypassCost: true });
    expect(getCharacterPassAccessOrgIds(state, player.id)).toContain("org_dayin_court");

    // Even before war, ConcurrentTitle MUST NOT allow editing rival faction's city delegation policies!
    expect(issueDelegationPolicy(state, "loc_luodu", "develop_economy", player.id).ok).toBe(false);

    // At war: pass access AND monthly stipend from enemy ConcurrentTitle are frozen!
    state.organizations["org_qilu_du"]!.atWarWith.push("org_dayin_court");
    state.organizations["org_dayin_court"]!.atWarWith.push("org_qilu_du");
    expect(getCharacterPassAccessOrgIds(state, player.id)).not.toContain("org_dayin_court");

    const dayinTreasuryBefore = state.organizations["org_dayin_court"]!.treasury;
    applyMonthlyEconomyAndUpkeep(state, new DeterministicRNG(77));
    // Dayin should NOT pay ConcurrentTitle stipend to an enemy officer at war with Dayin
    expect(state.organizations["org_dayin_court"]!.treasury).not.toBe(dayinTreasuryBefore - 95);

    // Independence also clears stale active missions
    state.activeMissions = state.activeMissions ?? {};
    state.activeMissions[player.id] = { ...firstMission, orgId: "org_qilu_du", status: "accepted" };
    const qiluCity = Object.values(state.locations).find((l) => l.ownerOrgId === "org_qilu_du")!;
    player.locationId = qiluCity.id;
    player.rank = 3;
    player.wealth = 5000;
    const indep = declareIndependenceOrUsurp(state, "found_faction", player.id, "Test Banner");
    if (indep.ok) {
      expect(state.activeMissions?.[player.id]).toBeUndefined();
    }
  });

  it("QA-018: extracts nested mod files from .zip archives and strips wrapper folders cleanly", async () => {
    const zipBuffer = buildStoredZipArchive({
      "my-mod/manifest.json": JSON.stringify({ id: "mod_zip_test", name: "Zip Test" }),
      "my-mod/events/epic_mod.json": JSON.stringify({ events: [] }),
      "my-mod/i18n/en.json": JSON.stringify({ manifest: { name: "Zip Test EN" } }),
    });
    const extracted = await extractJsonFilesFromZip(zipBuffer);
    expect(Object.keys(extracted).sort()).toEqual([
      "events/epic_mod.json",
      "i18n/en.json",
      "manifest.json",
    ]);

    const stripped = stripCommonModRootPrefix({
      "folder_a/manifest.json": "{}",
      "folder_a/events/a.json": "{}",
    });
    expect(Object.keys(stripped).sort()).toEqual(["events/a.json", "manifest.json"]);
  });

  it("QA-022: eliminates user-facing 'Kyushu' in English locales, localizes bannerSymbol across 4 locales, and refreshes squad names live", () => {
    for (const fileName of fs.readdirSync(EN_LOCALE_DIR)) {
      if (!fileName.endsWith(".json")) continue;
      const content = fs.readFileSync(path.join(EN_LOCALE_DIR, fileName), "utf8");
      expect(content, `Found forbidden 'Kyushu' mistranslation in en/${fileName}`).not.toMatch(
        /\bKyushu\b/i
      );
    }

    const twPack = localizePackBundle(BUNDLE, "zh-TW");
    const jaPack = localizePackBundle(BUNDLE, "ja");
    const enPack = localizePackBundle(BUNDLE, "en");
    const findSymbol = (pack: typeof BUNDLE, id: string) =>
      pack.organizations.organizations.find((o) => o.id === id)?.bannerSymbol;

    expect(findSymbol(twPack, "org_qilu_du")).toBe("齊");
    expect(findSymbol(jaPack, "org_qilu_du")).toBe("斉");
    expect(findSymbol(enPack, "org_qilu_du")).toBe("QL");

    const world = makeWorld(9221, "zh-CN");
    applyPackLocaleToWorldState(world, BUNDLE, "en");
    expect(world.organizations["org_qilu_du"]!.bannerSymbol).toBe("QL");
    for (const sq of Object.values(world.squads)) {
      expect(sq.name ?? "").not.toMatch(/[\u4e00-\u9fff]/);
    }
  });

  it("QA-023: enforces faction exclusivity on war scopes, transfers pass on stealth win, aligns granary deltas, and preserves defecting NPC rank", () => {
    const state = makeWorld(9231);
    const player = state.characters[state.playerCharId]!;
    player.track = "court";
    player.orgId = "org_dayin_court";
    player.rank = 3;
    player.locationId = "loc_luodu";

    // Make Dayin's own leader have 100 command -> must NEVER be picked as $enemyGeneral!
    const ownLeader = state.characters[state.organizations["org_dayin_court"]!.leaderId!]!;
    ownLeader.stats.command = 100;
    state.organizations["org_dayin_court"]!.atWarWith = ["org_guanzhong_jun"];
    state.organizations["org_guanzhong_jun"]!.atWarWith = ["org_dayin_court"];

    const fieldClash = state.events.find((e) => e.id === "evt_war_field_clash")!;
    const bindings = resolveEventScopes(state, fieldClash, {
      actorId: player.id,
      locationId: player.locationId,
      orgId: player.orgId,
      bindings: {},
    });
    expect(bindings).not.toBeNull();
    const chosenEnemyGen = state.characters[bindings!["enemyGeneral"]!]!;
    expect(chosenEnemyGen.orgId).not.toBe(player.orgId);

    // evt_war_pass_siege stealth victory transfers pass ownership to player_org
    const passSiege = state.events.find((e) => e.id === "evt_war_pass_siege")!;
    player.arts.stealth = 4;
    const enemyPass = Object.values(state.locations).find(
      (l) => l.tags.includes("pass") && l.ownerOrgId !== player.orgId
    )!;
    const enemyWarden = Object.values(state.characters).find(
      (c) => c.alive && c.orgId === "org_guanzhong_jun"
    )!;
    const duelHooks: SimHooks = {
      onStartDuel: (s, spec, cont) => {
        startDuel(s, spec, cont);
      },
    };
    startEvent(
      state,
      passSiege,
      {
        gateWarden: enemyWarden.id,
        fortressPass: enemyPass.id,
        defenderOrg: "org_guanzhong_jun",
        hero: player.id,
      },
      duelHooks
    );
    const stealthIdx = state.pendingEvent!.choices.findIndex(
      (c) => c.id === "opt_stealth_open_gate"
    );
    submitChoice(state, stealthIdx, duelHooks);
    const activeDuel = state.pendingDuel!;
    activeDuel.outcome = "win";
    for (const u of activeDuel.units) {
      if (!u.isPlayer) {
        u.hp = 0;
        u.alive = false;
      }
    }
    applyDuelFateChoice(state, "spare", duelHooks);
    expect(enemyPass.ownerOrgId).toBe(player.orgId);

    // evt_war_memory_battlefield_defection preserves Rank >= 2 instead of demoting Rank-3 general to Rank 0
    const defState = makeWorld(9232);
    const defPlayer = defState.characters[defState.playerCharId]!;
    defPlayer.track = "court";
    defPlayer.orgId = "org_dayin_court";
    defPlayer.rank = 3;
    const oldFriend = Object.values(defState.characters).find(
      (c) => c.alive && c.orgId === "org_guanzhong_jun"
    )!;
    oldFriend.rank = 3;
    const defectEvt = defState.events.find(
      (e) => e.id === "evt_war_memory_battlefield_defection"
    )!;
    startEvent(defState, defectEvt, {
      oldAcquaintance: oldFriend.id,
      clashLoc: "loc_luodu",
      foeOrg: "org_guanzhong_jun",
    });
    submitChoice(defState, 0);
    expect(oldFriend.orgId).toBe("org_dayin_court");
    expect(oldFriend.rank).toBe(2);

    // evt_gov_granary_war_reserve applies exact -800 / +900 granary deltas matching 4-locale text
    const granState = makeWorld(9233);
    const granEvt = granState.events.find((e) => e.id === "evt_gov_granary_war_reserve")!;
    const city = granState.locations["loc_luodu"]!;
    city.granary = 2000;
    const hawk = Object.values(granState.characters).find((c) => c.id !== granState.playerCharId)!;
    startEvent(granState, granEvt, { hawkGeneral: hawk.id, famineCity: city.id });
    submitChoice(granState, 0);
    expect(city.granary).toBe(1200);

    // evt_gov_checkpoint_smuggling gives merchant travelers only traveler option (no self-confiscation!)
    const merchState = makeWorld(9234);
    const mPlayer = merchState.characters[merchState.playerCharId]!;
    mPlayer.track = "merchant";
    mPlayer.arts.rhetoric = 1; // even at rhetoric 1, merchant traveler must have opt_debate_pass unlocked!
    const smuggleEvt = merchState.events.find((e) => e.id === "evt_gov_checkpoint_smuggling")!;
    const warden = Object.values(merchState.characters).find(
      (c) => c.id !== mPlayer.id && c.track === "court"
    )!;
    startEvent(merchState, smuggleEvt, {
      passWarden: warden.id,
      chokepointPass: "loc_tongguan",
    });
    const choiceIds = merchState.pendingEvent!.choices.map((c) => c.id);
    expect(choiceIds).toEqual(["opt_debate_pass"]);
  });
});
