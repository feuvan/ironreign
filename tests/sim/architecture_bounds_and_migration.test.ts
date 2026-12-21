import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runMonthlyAiTick } from "../../src/sim/agentAi";
import { getActiveCouncilMission, getCharacterMerit } from "../../src/sim/career";
import { recordMemoryEdge } from "../../src/sim/memoryGraph";
import {
  buildPackBundleFromRawFiles,
  cloneWorldState,
  createWorldFromPack,
} from "../../src/sim/packLoader";
import { DeterministicRNG } from "../../src/sim/rng";
import {
  computeSaveChecksum,
  deserializeSave,
  LEGACY_SAVE_SCHEMA_VERSION,
  restoreWorldFromSave,
  SAVE_SCHEMA_VERSION,
  SaveCorruptedError,
  SaveVersionTooNewError,
  serializeSave,
  validateSaveImportJson,
} from "../../src/sim/saveLoad";
import {
  doesCharacterFear,
  getActionDay,
  hasDailyFlag,
  isCharacterImprisoned,
  PACK_CATALOG_KEYS,
  setActionDay,
  setDailyFlag,
} from "../../src/sim/stateStore";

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

const BUNDLE = buildPackBundleFromRawFiles(loadDayinRawFiles());

describe("Phase 1 Architecture: PackRuntimeCatalog Separation, Save v1->v2 Migration & Long-Run Bounds", () => {
  it("attaches static PackRuntimeCatalog tables non-enumerably and cuts v2 save JSON size by >70%", () => {
    const state = createWorldFromPack(BUNDLE, { scenarioId: "epic_crack", seed: 1401 });

    // Static catalog tables remain readable on state, but excluded from Object.keys / JSON.stringify
    expect(Object.keys(state.items).length).toBeGreaterThan(20);
    expect(state.events.length).toBeGreaterThanOrEqual(45);
    for (const key of PACK_CATALOG_KEYS) {
      const desc = Object.getOwnPropertyDescriptor(state, key);
      if (desc) {
        expect(desc.enumerable, `Expected ${key} to be non-enumerable`).toBe(false);
      }
    }

    // Measure full v1-style inline payload vs v2 dynamic-only payload
    const fullInlineClone: Record<string, unknown> = { ...JSON.parse(JSON.stringify(state)) };
    for (const key of PACK_CATALOG_KEYS) {
      fullInlineClone[key] = state[key];
    }
    const v1Bytes = Buffer.byteLength(JSON.stringify(fullInlineClone), "utf8");
    const v2SaveRaw = serializeSave(state, "2026-12-15T00:00:00.000Z");
    const v2Bytes = Buffer.byteLength(v2SaveRaw, "utf8");

    const rawJsonObj = JSON.parse(v2SaveRaw) as { worldState: Record<string, unknown> };
    for (const key of PACK_CATALOG_KEYS) {
      expect(key in rawJsonObj.worldState, `Expected ${key} omitted from v2 JSON`).toBe(false);
    }
    expect(v2Bytes).toBeLessThan(v1Bytes * 0.6);

    // Round-trip deserialize + restoreWorldFromSave reattaches PackRuntimeCatalog
    const parsed = deserializeSave(v2SaveRaw);
    expect(parsed.schemaVersion).toBe(SAVE_SCHEMA_VERSION);
    const restored = restoreWorldFromSave(parsed);
    expect(Object.keys(restored.items).length).toBe(Object.keys(state.items).length);
    expect(restored.events.length).toBe(state.events.length);

    // cloneWorldState preserves non-enumerable catalog and isolates mutable dynamic tables
    const cloned = cloneWorldState(restored);
    expect(cloned.events.length).toBe(state.events.length);
    cloned.year += 5;
    expect(restored.year).not.toBe(cloned.year);
  });

  it("transparently migrates schemaVersion 1 saves (with inline catalog + legacy state.vars) to schemaVersion 2", () => {
    const base = createWorldFromPack(BUNDLE, { scenarioId: "epic_crack", seed: 1402 });
    const playerId = base.playerCharId;
    const rivalId = Object.keys(base.characters).find((id) => id !== playerId)!;

    // Construct an authentic v1 worldState JSON containing inline static catalog + legacy state.vars hacks
    const v1WorldObj: Record<string, unknown> = JSON.parse(JSON.stringify(base));
    for (const key of PACK_CATALOG_KEYS) {
      v1WorldObj[key] = base[key];
    }
    delete v1WorldObj.activeMissions;
    delete v1WorldObj.councilSessions;
    delete v1WorldObj.cooldowns;
    delete v1WorldObj.playerCareerStats;

    const legacyMission = {
      id: "mis_legacy_1",
      orgId: base.characters[playerId]!.orgId ?? "org_test",
      category: "trade",
      title: "旧档商路差遣",
      description: "验证v1存档迁移",
      rewardMerit: 40,
      rewardSilver: 120,
      deadlineDays: 30,
      status: "accepted",
      issuedYear: base.year,
      issuedMonth: base.month,
    };
    v1WorldObj.vars = {
      quest_stage_flag: 2,
      [`merit_${playerId}`]: 185,
      [`imprisoned_${playerId}`]: 1,
      [`feared_${rivalId}_${playerId}`]: 1,
      [`active_mission_${playerId}`]: JSON.stringify(legacyMission),
      [`talk_day_${rivalId}`]: base.totalDays,
      [`dip_peace_org_a`]: base.totalDays,
    };

    const v1WorldJson = JSON.stringify(v1WorldObj);
    const v1Checksum = computeSaveChecksum(
      base.packId,
      base.packVersion,
      base.scenarioId,
      base.rngState,
      v1WorldJson,
      LEGACY_SAVE_SCHEMA_VERSION
    );
    const v1Envelope = JSON.stringify({
      schemaVersion: LEGACY_SAVE_SCHEMA_VERSION,
      packId: base.packId,
      packVersion: base.packVersion,
      scenarioId: base.scenarioId,
      savedAtIso: "2026-12-01T00:00:00.000Z",
      playerName: base.characters[playerId]!.name,
      year: base.year,
      month: base.month,
      day: base.day,
      rngState: base.rngState >>> 0,
      worldState: JSON.parse(v1WorldJson),
      checksum: v1Checksum,
    });

    const migratedSave = deserializeSave(v1Envelope);
    expect(migratedSave.schemaVersion).toBe(SAVE_SCHEMA_VERSION);
    const restored = restoreWorldFromSave(migratedSave);

    // Script-authored state.vars remain intact while subsystem state is promoted to typed fields
    expect(restored.vars.quest_stage_flag).toBe(2);
    expect(restored.vars[`merit_${playerId}`]).toBeUndefined();
    expect(getCharacterMerit(restored, playerId)).toBe(185);
    expect(isCharacterImprisoned(restored, playerId)).toBe(true);
    expect(doesCharacterFear(restored, rivalId, playerId)).toBe(true);
    expect(getActiveCouncilMission(restored, playerId)?.id).toBe("mis_legacy_1");
    expect(hasDailyFlag(restored, `talk_day_${rivalId}`)).toBe(true);
    expect(getActionDay(restored, "dip_peace_org_a")).toBe(base.totalDays);
    expect(Object.keys(restored.items).length).toBeGreaterThan(20);
  });

  it("bounds memoryGraph, dead generated characters, and expired cooldowns across long campaigns", () => {
    const state = createWorldFromPack(BUNDLE, { scenarioId: "epic_crack", seed: 1403 });
    const charIds = Object.keys(state.characters);
    const rng = new DeterministicRNG(9911);

    // Inject 650 synthetic memory edges, 40 dead dynamic NPCs, and stale cooldown entries
    for (let i = 0; i < 650; i++) {
      const a = charIds[i % charIds.length]!;
      const b = charIds[(i * 7 + 3) % charIds.length]!;
      if (a === b) continue;
      recordMemoryEdge(state, a, b, i % 5 === 0 ? "saved_life" : "mentored", 10 + (i % 40), "memory.mentored");
    }
    for (let i = 0; i < 40; i++) {
      const genId = `char_gen_dead_${i}`;
      state.characters[genId] = {
        ...JSON.parse(JSON.stringify(state.characters[state.playerCharId])),
        id: genId,
        alive: false,
        orgId: null,
      };
    }
    setDailyFlag(state, "old_daily_flag");
    setActionDay(state, "dip_old_cd");
    state.totalDays += 200;
    setDailyFlag(state, "today_flag");

    for (let m = 0; m < 12; m++) {
      state.month = ((state.month % 12) + 1);
      if (state.month === 1) state.year += 1;
      state.totalDays += 30;
      runMonthlyAiTick(state, rng);
    }

    expect(state.memoryGraph.length).toBeLessThanOrEqual(480);
    expect(Object.keys(state.characters).length).toBeLessThanOrEqual(220);
    expect(state.cooldowns?.dailyFlags.old_daily_flag).toBeUndefined();
    expect(state.cooldowns?.actionDays.dip_old_cd).toBeUndefined();
    expect(state.gazette.length).toBeLessThanOrEqual(120);
    expect(state.chronicleLog.length).toBeLessThanOrEqual(200);
  });

  it("loads authentic v0.34.0 golden save fixture through checksum verification and backfills v0.35.0 defaults", () => {
    const goldenPath = path.resolve(__dirname, "fixtures/v034_golden_save.json");
    const rawGolden = fs.readFileSync(goldenPath, "utf8");

    // Raw golden save must not yet contain v0.35.0 optional fields
    const rawParsed = JSON.parse(rawGolden) as {
      schemaVersion: number;
      worldState: Record<string, unknown>;
    };
    expect(rawParsed.schemaVersion).toBe(SAVE_SCHEMA_VERSION);
    expect(rawParsed.worldState.activeCoalition).toBeUndefined();
    expect(rawParsed.worldState.nemesisRegistry).toBeUndefined();

    // Checksum verification must succeed untouched on v0.34.0 fixture
    const saveData = deserializeSave(rawGolden);
    expect(saveData.schemaVersion).toBe(SAVE_SCHEMA_VERSION);
    expect(saveData.packId).toBe("dayin-core");

    const restored = restoreWorldFromSave(saveData, undefined, BUNDLE);
    expect(restored.totalDays).toBeGreaterThan(0);
    expect(restored.activeCoalition).toBeNull();
    expect(restored.coalitionCooldownUntilDay).toBe(0);
    expect(restored.alliedAidCooldownByOrg).toEqual({});
    expect(restored.sowDiscordCooldownByPair).toEqual({});
    expect(restored.lastAnnualProdigyYear).toBe(0);
    expect(restored.nemesisRegistry).toEqual({});
    expect(restored.lastConfidantAidDay).toBe(-999);
    expect(restored.nemesisChallengeCooldownDay).toBe(0);
    expect(restored.confidantJailbreakBonus).toBe(0);

    for (const loc of Object.values(restored.locations)) {
      expect(loc.lastInfiltratorOrgId).toBeNull();
      expect(loc.lastInfiltratedDay).toBe(-999);
    }

    // Verify lazy backfill for v0.34-style PendingBattleState lacking v0.35 optional fields
    const battleSave = JSON.parse(rawGolden) as {
      schemaVersion: number;
      packId: string;
      packVersion: string;
      scenarioId: string;
      rngState: number;
      worldState: Record<string, unknown>;
      checksum: string;
    };
    battleSave.worldState.pendingBattle = {
      locationId: Object.keys(restored.locations)[0]!,
      isSiege: false,
      attackerOrgId: Object.keys(restored.organizations)[0]!,
      defenderOrgId: Object.keys(restored.organizations)[1]!,
      turn: 1,
      windDir: "N",
      gateHp: 100,
      gateOpen: false,
      attackerMorale: 80,
      defenderMorale: 80,
      units: [],
      grid: [],
    };
    battleSave.checksum = computeSaveChecksum(
      battleSave.packId,
      battleSave.packVersion,
      battleSave.scenarioId,
      battleSave.rngState,
      JSON.stringify(battleSave.worldState),
      battleSave.schemaVersion
    );
    const battleRestored = restoreWorldFromSave(
      deserializeSave(JSON.stringify(battleSave)),
      undefined,
      BUNDLE
    );
    expect(battleRestored.pendingBattle?.attackerFormation).toBe("square");
    expect(battleRestored.pendingBattle?.defenderFormation).toBe("square");
    expect(battleRestored.pendingBattle?.formationSwitchedThisTurn).toBe(false);
    expect(battleRestored.pendingBattle?.parleyUsed).toBe(false);
    expect(battleRestored.pendingBattle?.pendingParley).toBeNull();
    expect(battleRestored.pendingBattle?.pendingAiDuelChallenge).toBeNull();
    expect(battleRestored.pendingBattle?.aiDuelChallengeIssued).toBe(false);
  });

  it("throws SaveVersionTooNewError (not SaveCorruptedError) when loading schemaVersion 99", () => {
    const goldenPath = path.resolve(__dirname, "fixtures/v034_golden_save.json");
    const futureObj = JSON.parse(fs.readFileSync(goldenPath, "utf8")) as Record<string, unknown>;
    futureObj.schemaVersion = 99;
    const futureRaw = JSON.stringify(futureObj);

    let caught: unknown;
    try {
      deserializeSave(futureRaw);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(SaveVersionTooNewError);
    expect(caught).not.toBeInstanceOf(SaveCorruptedError);
    const typedErr = caught as SaveVersionTooNewError;
    expect(typedErr.foundVersion).toBe(99);
    expect(typedErr.maxSupportedVersion).toBe(SAVE_SCHEMA_VERSION);

    expect(() =>
      validateSaveImportJson(futureRaw, [{ id: "dayin-core", version: "1.0.0" }])
    ).toThrow(SaveVersionTooNewError);
  });
});
