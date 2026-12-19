import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { platformBridge } from "../../src/platform/bridge";
import { runDailyAiTick, runMonthlyAiTick } from "../../src/sim/agentAi";
import {
  canLaunchCampaign,
  completeBattle,
  getActiveBattle,
  startBattle,
  syncBattleDuelCutIn,
  triggerBattleDuelCutIn,
} from "../../src/sim/battle";
import {
  acknowledgeCareerEndgame,
  openCouncil,
  triggerCareerEndgame,
} from "../../src/sim/career";
import { canExecuteDiplomacy, resolveAiPeaceTreaties } from "../../src/sim/diplomacy";
import {
  applyDuelFateChoice,
  canInitiateVoluntaryDuel,
  completeDuel,
  getActiveDuel,
  startDuel,
} from "../../src/sim/duel";
import { executeDomesticAction } from "../../src/sim/economy";
import { evaluateEligibleEvents, startEvent, submitChoice } from "../../src/sim/interpreter/vm";
import { applyLegacyInheritance, prepareLegacyInheritance } from "../../src/sim/memoryGraph";
import { buildPackBundleFromRawFiles, createWorldFromPack } from "../../src/sim/packLoader";
import { DeterministicRNG } from "../../src/sim/rng";
import {
  computeSaveChecksum,
  deserializeSave,
  restoreWorldFromSave,
  SAVE_SCHEMA_VERSION,
  SaveCorruptedError,
  serializeSave,
} from "../../src/sim/saveLoad";
import {
  DEFAULT_IMPRISONMENT_DAYS,
  isCharacterImprisoned,
  migrateLegacyVarsIntoTypedFields,
  setCharacterImprisoned,
} from "../../src/sim/stateStore";
import {
  restInPrisonDay,
  startPlayerTravel,
  talkToResident,
  tickDay,
  trainCharacterArt,
} from "../../src/sim/timeEngine";
import type { EventScript, SimHooks } from "../../src/sim/types";

function loadDayinBundle() {
  const root = path.resolve(__dirname, "../../packs/dayin-core");
  const rawFiles: Record<string, string> = {};
  const walk = (dir: string, relBase: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(full, rel);
      else if (entry.name.endsWith(".json") && !entry.name.startsWith("__")) {
        rawFiles[rel] = fs.readFileSync(full, "utf8");
      }
    }
  };
  walk(root, "");
  return buildPackBundleFromRawFiles(rawFiles);
}

describe("P0 Release-Blocker Regressions (QA-001 ~ QA-009)", () => {
  const bundle = loadDayinBundle();

  it("QA-001: allows continuing the chronicle after acknowledging Career Endgame", () => {
    const state = createWorldFromPack(bundle, { seed: 9101, locale: "zh-CN" });
    triggerCareerEndgame(state, "sect");
    expect(state.endgameResult).not.toBeNull();
    expect(state.endgameAcknowledged).toBe(false);

    // Before player acknowledges the endgame scroll, tickDay remains paused
    const daysBefore = state.totalDays;
    expect(tickDay(state)).toBe(false);
    expect(state.totalDays).toBe(daysBefore);

    // Acknowledging ("继续乱世长卷") unblocks time progression while preserving biography scroll
    acknowledgeCareerEndgame(state);
    expect(state.endgameAcknowledged).toBe(true);
    expect(state.endgameResult).not.toBeNull();
    expect(tickDay(state)).toBe(true);
    expect(state.totalDays).toBe(daysBefore + 1);
  });

  it("QA-002: preserves faction leadership & city governorships for the player's chosen heir upon natural death", () => {
    const state = createWorldFromPack(bundle, { seed: 9102, locale: "zh-CN" });
    const player = state.characters[state.playerCharId]!;
    const courtOrg = Object.values(state.organizations).find((o) => o.track === "court")!;
    const ownedCities = Object.values(state.locations)
      .filter((l) => l.ownerOrgId === courtOrg.id)
      .slice(0, 2);
    expect(ownedCities.length).toBeGreaterThan(0);

    player.track = "court";
    player.orgId = courtOrg.id;
    player.rank = 4;
    courtOrg.leaderId = player.id;
    for (const loc of ownedCities) {
      loc.rulerCharId = player.id;
    }

    // Designate a specific sworn sibling in the same faction (who is NOT the highest-stat NPC)
    const chosenHeir = Object.values(state.characters).find(
      (c) =>
        c.alive &&
        c.id !== player.id &&
        c.orgId !== courtOrg.id &&
        c.stats.command < 75
    )!;
    chosenHeir.orgId = courtOrg.id;
    chosenHeir.track = "court";
    chosenHeir.rank = 1;
    player.swornSiblings = [chosenHeir.id];
    chosenHeir.swornSiblings = [player.id];

    // Force year-end natural aging death at month 12 -> month 1 boundary
    state.month = 12;
    state.day = 30;
    player.age = 120; // guaranteed mortality check pass

    tickDay(state, {
      onMonthTick: (s) => runMonthlyAiTick(s),
    });

    expect(player.alive).toBe(false);
    expect(state.pendingInheritance).not.toBeNull();
    // AI ensureSuccessorsAndRulers MUST NOT usurp org.leaderId or loc.rulerCharId before heir choice!
    expect(courtOrg.leaderId).toBe(player.id);
    for (const loc of ownedCities) {
      expect(loc.rulerCharId).toBe(player.id);
    }

    const res = applyLegacyInheritance(state, player.id, chosenHeir.id);
    expect(res.ok).toBe(true);
    expect(state.playerCharId).toBe(chosenHeir.id);
    expect(courtOrg.leaderId).toBe(chosenHeir.id);
    expect(chosenHeir.rank).toBe(4);
    for (const loc of ownedCities) {
      expect(loc.rulerCharId).toBe(chosenHeir.id);
    }
  });

  it("QA-003: prevents AI from signing peace, stripping 48% garrisons, or forging alliances for a player-led faction", () => {
    const state = createWorldFromPack(bundle, { seed: 9103, locale: "zh-CN" });
    const player = state.characters[state.playerCharId]!;
    const courtOrgs = Object.values(state.organizations).filter((o) => o.track === "court");
    const playerOrg = courtOrgs[0]!;
    const rivalOrg = courtOrgs[1]!;

    player.track = "court";
    player.orgId = playerOrg.id;
    player.rank = 4;
    playerOrg.leaderId = player.id;

    // Put playerOrg and rivalOrg at war under conditions where AI peace would normally fire
    if (!playerOrg.atWarWith.includes(rivalOrg.id)) playerOrg.atWarWith.push(rivalOrg.id);
    if (!rivalOrg.atWarWith.includes(playerOrg.id)) rivalOrg.atWarWith.push(playerOrg.id);
    playerOrg.relations[rivalOrg.id] = 10;
    rivalOrg.relations[playerOrg.id] = 10;
    playerOrg.treasury = 50;
    rivalOrg.treasury = 50;

    const peaceCount = resolveAiPeaceTreaties(state, new DeterministicRNG(state.rngState));
    expect(peaceCount).toBe(0);
    expect(playerOrg.atWarWith).toContain(rivalOrg.id);

    // Give playerOrg huge treasury & garrison so AI expedition would normally strip 48% of garrison
    playerOrg.treasury = 50_000;
    playerOrg.granary = 50_000;
    const hq = state.locations[playerOrg.hqLocationId]!;
    hq.ownerOrgId = playerOrg.id;
    const garrisonBefore = hq.totalGarrison;
    const squadsBefore = Object.values(state.squads).filter(
      (sq) => sq.orgId === playerOrg.id && sq.id !== state.playerSquadId
    ).length;

    for (let m = 0; m < 6; m += 1) {
      runMonthlyAiTick(state);
      runDailyAiTick(state);
    }

    const squadsAfter = Object.values(state.squads).filter(
      (sq) => sq.orgId === playerOrg.id && sq.id !== state.playerSquadId
    ).length;
    expect(squadsAfter).toBe(squadsBefore);
    expect(hq.totalGarrison).toBeGreaterThanOrEqual(garrisonBefore);
    expect(playerOrg.atWarWith).toContain(rivalOrg.id);
  });

  it("QA-004: silences dead NPC speakers in duel continuations and routes duel draws away from onWinBranch", () => {
    const state = createWorldFromPack(bundle, { seed: 9104, locale: "zh-CN" });
    const npc = Object.values(state.characters).find(
      (c) => c.alive && c.id !== state.playerCharId
    )!;

    // 1. Non-sparring custom event where player executes opponent, yet onWin has NPC dialogue & affinity
    const customFatalEvt: EventScript = {
      id: "evt_test_dead_speaker",
      title: "Test Dead Speaker",
      category: "jianghu",
      once: true,
      priority: 50,
      trigger: { op: "alive", target: "player" },
      steps: [
        {
          op: "start_duel",
          enemyRef: "$foe",
          mode: "duel",
          onWin: [
            {
              op: "dialogue",
              speakerRef: "$foe",
              text: "I should never speak after being executed!",
              templateKey: "missing.tpl",
            },
            {
              op: "modify_affinity",
              target: "$foe",
              delta: 25,
            },
            {
              op: "modify_wealth",
              target: "player",
              delta: 111,
            },
          ],
          onLose: [
            {
              op: "modify_wealth",
              target: "player",
              delta: -50,
            },
          ],
        },
      ],
    };
    state.events = [...state.events, customFatalEvt];

    const hooks: SimHooks = {
      onStartDuel: (s, spec, cont) => {
        startDuel(s, spec, cont);
      },
    };

    const affBefore = npc.affinityToPlayer;
    const logCountBefore = state.chronicleLog.length;
    startEvent(state, customFatalEvt, { foe: npc.id }, hooks);
    const duel = getActiveDuel(state)!;
    expect(duel).not.toBeNull();
    duel.units.find((u) => u.team === "enemy")!.alive = false;

    applyDuelFateChoice(state, "execute", hooks);
    expect(npc.alive).toBe(false);
    expect(npc.affinityToPlayer).toBe(affBefore);
    const recentLogs = state.chronicleLog.slice(logCountBefore).map((l) => l.text);
    expect(recentLogs.some((txt) => txt.includes("I should never speak"))).toBe(false);

    // 2. Duel ending in "draw" MUST NOT award onWinBranch
    const drawState = createWorldFromPack(bundle, { seed: 9105, locale: "zh-CN" });
    const drawFoe = Object.values(drawState.characters).find(
      (c) => c.alive && c.id !== drawState.playerCharId
    )!;
    const drawEvt: EventScript = {
      id: "evt_test_draw_branch",
      title: "Test Draw Branch",
      category: "jianghu",
      once: true,
      priority: 50,
      trigger: { op: "alive", target: "player" },
      steps: [
        {
          op: "start_duel",
          enemyRef: "$foe",
          mode: "duel",
          isSparring: true,
          onWin: [{ op: "set_flag", flag: "undeserved_win_reward", value: true }],
          onLose: [{ op: "set_flag", flag: "draw_fallback_branch", value: true }],
        },
      ],
    };
    drawState.events = [...drawState.events, drawEvt];
    startEvent(drawState, drawEvt, { foe: drawFoe.id }, hooks);
    const activeDrawDuel = getActiveDuel(drawState)!;
    activeDrawDuel.outcome = "draw";
    const drawOutcome = completeDuel(drawState, hooks);
    expect(drawOutcome.outcome).toBe("draw");
    expect(drawState.flags.undeserved_win_reward).toBeUndefined();
    expect(drawState.flags.draw_fallback_branch).toBe(true);
  });

  it("QA-005: resolves battle before legacy inheritance when player commander dies in a duel cut-in, and frees captured commander upon army victory", () => {
    // Part A: Player slain in mid-battle duel cut-in -> battle concludes cleanly with no zombie unit
    const stateDeath = createWorldFromPack(bundle, { seed: 9106, locale: "zh-CN" });
    const player = stateDeath.characters[stateDeath.playerCharId]!;
    const orgs = Object.values(stateDeath.organizations).filter((o) => o.track === "court");
    const attOrg = orgs[0]!;
    const defOrg = orgs[1]!;
    player.orgId = attOrg.id;
    player.track = "court";
    const enemyGen = Object.values(stateDeath.characters).find(
      (c) => c.alive && c.orgId === defOrg.id && c.id !== player.id
    )!;

    startBattle(stateDeath, {
      attackerOrgId: attOrg.id,
      defenderOrgId: defOrg.id,
      locationId: defOrg.hqLocationId,
      isSiege: false,
      attackerCharId: player.id,
      defenderCharId: enemyGen.id,
    });
    const cutIn = triggerBattleDuelCutIn(stateDeath, {
      challengerCharId: player.id,
      targetCharId: enemyGen.id,
    });
    expect(cutIn.ok).toBe(true);

    // Simulate lethal defeat of player in the cut-in duel
    const duel = getActiveDuel(stateDeath)!;
    duel.outcome = "lose";
    player.alive = false;
    player.health = 0;
    prepareLegacyInheritance(stateDeath, player.id);
    stateDeath.pendingDuel = null;

    syncBattleDuelCutIn(stateDeath, {
      ok: true,
      outcome: "lose",
      mode: "duel",
      enemyCharIds: [enemyGen.id],
      defeatedEnemyIds: [],
      lootedItems: [],
      silverLooted: 0,
      vipSurvived: true,
      turnsElapsed: 3,
      summary: "slain",
    });

    // Pending battle MUST already be concluded so heir is not dropped into a dead commander's battle!
    expect(stateDeath.pendingBattle).toBeNull();
    expect(stateDeath.pendingInheritance).not.toBeNull();

    // Part B: Player captured in mid-battle duel cut-in, but remaining army wins -> player rescued!
    const stateRescue = createWorldFromPack(bundle, { seed: 9107, locale: "zh-CN" });
    const p2 = stateRescue.characters[stateRescue.playerCharId]!;
    p2.orgId = attOrg.id;
    p2.track = "court";
    const e2 = Object.values(stateRescue.characters).find(
      (c) => c.alive && c.orgId === defOrg.id && c.id !== p2.id
    )!;

    startBattle(stateRescue, {
      attackerOrgId: attOrg.id,
      defenderOrgId: defOrg.id,
      locationId: defOrg.hqLocationId,
      isSiege: false,
      attackerCharId: p2.id,
      defenderCharId: e2.id,
    });
    triggerBattleDuelCutIn(stateRescue, {
      challengerCharId: p2.id,
      targetCharId: e2.id,
    });
    setCharacterImprisoned(stateRescue, p2.id, true);
    stateRescue.pendingDuel = null;

    syncBattleDuelCutIn(stateRescue, {
      ok: true,
      outcome: "lose",
      mode: "duel",
      enemyCharIds: [e2.id],
      defeatedEnemyIds: [],
      lootedItems: [],
      silverLooted: 0,
      vipSurvived: true,
      turnsElapsed: 4,
      summary: "captured",
    });

    const battle = getActiveBattle(stateRescue)!;
    const formerPlayerUnit = battle.units.find((u) => u.team === "attacker");
    expect(battle.units.some((u) => u.charId === p2.id)).toBe(false);
    expect(formerPlayerUnit).toBeDefined();

    // Remaining allied troops wipe out enemy army -> completeBattle rescues the captured protagonist
    for (const u of battle.units) {
      if (u.team === "defender") {
        u.troops = 0;
        u.alive = false;
      }
    }
    const bOut = completeBattle(stateRescue);
    expect(bOut.outcome).toBe("attacker_win");
    expect(isCharacterImprisoned(stateRescue, p2.id)).toBe(false);
  });

  it("QA-006: rejects structurally corrupted worldState saves and blocks __proto__ pollution in legacy var migration", () => {
    const state = createWorldFromPack(bundle, { seed: 9108, locale: "zh-CN" });
    const raw = serializeSave(state, "2026-12-20T00:00:00.000Z");
    const parsed = JSON.parse(raw) as Record<string, unknown>;

    // Forged save with valid recalculated checksum but missing/corrupt characters table
    const badWorld = {
      ...(parsed.worldState as Record<string, unknown>),
      characters: null,
    };
    const badWorldJson = JSON.stringify(badWorld);
    const forgedChecksum = computeSaveChecksum(
      String(parsed.packId),
      String(parsed.packVersion),
      String(parsed.scenarioId),
      Number(parsed.rngState),
      badWorldJson,
      SAVE_SCHEMA_VERSION
    );
    const forgedRaw = JSON.stringify({
      ...parsed,
      worldState: badWorld,
      checksum: forgedChecksum,
    });
    expect(() => deserializeSave(forgedRaw)).toThrow(SaveCorruptedError);

    // Forged save with __proto__ own property in worldState.vars
    const protoJson =
      `{"schemaVersion":2,"packId":"${state.packId}","packVersion":"${state.packVersion}",` +
      `"scenarioId":"${state.scenarioId}","savedAtIso":"2026-12-20T00:00:00.000Z","playerName":"Hero",` +
      `"year":1126,"month":1,"day":1,"rngState":1,"worldState":`;
    const worldWithProto = JSON.stringify(parsed.worldState).replace(
      '"vars":{',
      '"vars":{"__proto__":{"polluted":1},'
    );
    const protoChecksum = computeSaveChecksum(
      state.packId,
      state.packVersion,
      state.scenarioId,
      1,
      worldWithProto,
      SAVE_SCHEMA_VERSION
    );
    const fullProtoSave = `${protoJson}${worldWithProto},"checksum":"${protoChecksum}"}`;
    expect(() => deserializeSave(fullProtoSave)).toThrow(SaveCorruptedError);

    // Legacy vars migration ignores active_mission___proto__ and council_session_constructor
    state.vars["active_mission___proto__"] = JSON.stringify({ id: "evil" });
    state.vars["council_session_constructor"] = JSON.stringify({ orgId: "evil" });
    migrateLegacyVarsIntoTypedFields(state);
    expect(({} as Record<string, unknown>).id).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(state.activeMissions, "__proto__")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(state.councilSessions, "constructor")).toBe(false);
  });

  it("QA-007: degrades cleanly to volatile memory storage when localStorage & indexedDB getters throw SecurityError", async () => {
    const origLs = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const origIdb = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");

    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("SecurityError: localStorage blocked");
      },
    });
    Object.defineProperty(globalThis, "indexedDB", {
      configurable: true,
      get() {
        throw new Error("SecurityError: indexedDB blocked");
      },
    });

    try {
      const state = createWorldFromPack(bundle, { seed: 9109, locale: "zh-CN" });
      const payload = serializeSave(state, "2026-12-20T00:00:00.000Z");
      await expect(platformBridge.saveSlot("slot_9", payload)).resolves.toBeUndefined();
      expect(platformBridge.isStorageVolatile()).toBe(true);

      const loaded = await platformBridge.loadSlot("slot_9");
      const restored = restoreWorldFromSave(deserializeSave(loaded));
      expect(restored.playerCharId).toBe(state.playerCharId);
      await platformBridge.deleteSlot("slot_9");
    } finally {
      if (origLs) {
        Object.defineProperty(globalThis, "localStorage", origLs);
      } else {
        delete (globalThis as Record<string, unknown>).localStorage;
      }
      if (origIdb) {
        Object.defineProperty(globalThis, "indexedDB", origIdb);
      } else {
        delete (globalThis as Record<string, unknown>).indexedDB;
      }
    }
  });

  it("QA-008: ensures zero third-party IP trademarks (三国志9 / 三國志9 / RTK9) appear in any locale resource", () => {
    const localesDir = path.resolve(__dirname, "../../src/i18n/locales");
    const forbidden = /三国志9|三國志9|三国誌9|RTK9|Romance of the Three Kingdoms/i;
    for (const locale of ["zh-CN", "zh-TW", "ja", "en"]) {
      const dir = path.join(localesDir, locale);
      for (const file of fs.readdirSync(dir)) {
        if (!file.endsWith(".json")) continue;
        const content = fs.readFileSync(path.join(dir, file), "utf8");
        expect(content).not.toMatch(forbidden);
      }
    }
  });

  it("QA-009: locks free-world actions while imprisoned, enables jail enlightenment & breakout, and auto-releases after sentence term", () => {
    const state = createWorldFromPack(bundle, { seed: 9110, locale: "zh-CN" });
    const player = state.characters[state.playerCharId]!;
    setCharacterImprisoned(state, player.id, true);
    expect(isCharacterImprisoned(state, player.id)).toBe(true);
    expect(player.imprisonedUntilDay).toBe(state.totalDays + DEFAULT_IMPRISONMENT_DAYS);

    // Free-roaming actions are strictly blocked while imprisoned
    const otherLoc = Object.keys(state.locations).find((id) => id !== player.locationId)!;
    expect(startPlayerTravel(state, otherLoc, "regular")).toBeNull();
    expect(trainCharacterArt(state, "combat").ok).toBe(false);
    expect(openCouncil(state, player.id).ok).toBe(false);
    expect(canInitiateVoluntaryDuel(state).ok).toBe(false);
    expect(canLaunchCampaign(state, player.id, otherLoc).ok).toBe(false);
    expect(executeDomesticAction(state, "patrol_order", player.locationId).ok).toBe(false);
    const anyOrg = Object.keys(state.organizations).find((id) => id !== player.orgId)!;
    expect(canExecuteDiplomacy(state, player.id, anyOrg, "fund_org").ok).toBe(false);
    const localNpc = Object.values(state.characters).find(
      (c) => c.alive && c.id !== player.id && c.locationId === player.locationId
    );
    if (localNpc) {
      expect(talkToResident(state, localNpc.id).ok).toBe(false);
    }

    // Ordinary non-prison events are suppressed while evt_jianghu_scarred_jail_enlightenment CAN fire
    player.rank = 2;
    if (!player.traits.includes("broken_arm")) {
      player.traits.push("broken_arm");
    }
    const eligibleInJail = evaluateEligibleEvents(state);
    expect(eligibleInJail.every((m) => m.event.allowImprisoned === true)).toBe(true);

    // Executing evt_jianghu_scarred_jail_enlightenment breakout option clears imprisonment & sets memory direction from player -> elderPrisoner
    const jailEvt = state.events.find(
      (e) => e.id === "evt_jianghu_scarred_jail_enlightenment"
    )!;
    const elder = Object.values(state.characters).find(
      (c) => c.alive && c.id !== player.id && c.stats.martial >= 75
    )!;
    startEvent(state, jailEvt, { elderPrisoner: elder.id });
    submitChoice(state, 1); // opt_heal_and_breakout
    expect(isCharacterImprisoned(state, player.id)).toBe(false);
    expect(
      state.memoryGraph.some(
        (m) =>
          m.fromCharId === player.id &&
          m.toCharId === elder.id &&
          m.type === "saved_life"
      )
    ).toBe(true);

    // Re-imprison with low stamina (<20) and zero silver -> restInPrisonDay recovers stamina & sentence expiry releases automatically
    setCharacterImprisoned(state, player.id, true, 3);
    player.wealth = 0;
    player.health = 10;
    const rest1 = restInPrisonDay(state);
    expect(rest1.healed).toBeGreaterThanOrEqual(35);
    expect(rest1.released).toBe(false);
    restInPrisonDay(state);
    const rest3 = restInPrisonDay(state);
    expect(rest3.released).toBe(true);
    expect(isCharacterImprisoned(state, player.id)).toBe(false);
  });
});
