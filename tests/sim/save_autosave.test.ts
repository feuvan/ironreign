import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isFriendlySparringMatch, selectQuickSparOpponent } from "../../src/sim/duel";
import { buildPackBundleFromRawFiles, createWorldFromPack } from "../../src/sim/packLoader";
import {
  AUTOSAVE_SLOT_IDS,
  buildSaveData,
  deserializeSave,
  evaluateAutosaveTransition,
  extractAutosaveSnapshot,
  MANUAL_SLOT_IDS,
  MissingPackError,
  pickNextAutosaveSlot,
  SaveCorruptedError,
  serializeSave,
  shouldTriggerTimeAutosave,
  sortSlotsNewestFirst,
  validateSaveImportJson,
} from "../../src/sim/saveLoad";
import { hasTalkedWithToday, talkToResident } from "../../src/sim/timeEngine";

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

describe("Autosave & Manual Save Architecture", () => {
  const bundle = loadDayinBundle();

  it("exposes 10 manual slots and 3 rotating autosave slots", () => {
    expect(MANUAL_SLOT_IDS).toHaveLength(10);
    expect(MANUAL_SLOT_IDS[0]).toBe("slot_1");
    expect(MANUAL_SLOT_IDS[9]).toBe("slot_10");
    expect(AUTOSAVE_SLOT_IDS).toEqual(["autosave_1", "autosave_2", "autosave_3"]);
  });

  it("embeds rich UTF-8 metadata in SaveData while preserving legacy checksum compatibility", () => {
    const world = createWorldFromPack(bundle, { seed: 20261214, locale: "zh-CN" });
    const raw = serializeSave(world, "2026-12-14T14:00:00.000Z", {
      kind: "manual",
      note: "攻打临安府之前",
    });
    const parsed = deserializeSave(raw);
    expect(parsed.meta?.kind).toBe("manual");
    expect(parsed.meta?.note).toBe("攻打临安府之前");
    expect(parsed.meta?.locationName).toBeTruthy();
    expect(parsed.meta?.track).toBe("sect");
    expect(typeof parsed.meta?.wealth).toBe("number");

    // Strip meta to simulate a v0.7.0 legacy save and verify checksum still validates identically
    const legacyObj = JSON.parse(raw) as Record<string, unknown>;
    delete legacyObj.meta;
    const legacyParsed = deserializeSave(JSON.stringify(legacyObj));
    expect(legacyParsed.checksum).toBe(parsed.checksum);
    expect(legacyParsed.meta).toBeUndefined();
  });

  it("rotates 3 autosave slots cleanly and sorts them newest-first", () => {
    expect(pickNextAutosaveSlot([])).toBe("autosave_1");
    expect(
      pickNextAutosaveSlot([{ slotId: "autosave_1", updatedAt: "2026-12-14T10:00:00Z" }])
    ).toBe("autosave_2");
    expect(
      pickNextAutosaveSlot([
        { slotId: "autosave_1", updatedAt: "2026-12-14T10:00:00Z" },
        { slotId: "autosave_2", updatedAt: "2026-12-14T10:05:00Z" },
      ])
    ).toBe("autosave_3");

    // All 3 occupied -> overwrites oldest (autosave_2 at 09:00)
    const full = [
      { slotId: "autosave_1", updatedAt: "2026-12-14T10:10:00Z" },
      { slotId: "autosave_2", updatedAt: "2026-12-14T09:00:00Z" },
      { slotId: "autosave_3", updatedAt: "2026-12-14T10:20:00Z" },
    ];
    expect(pickNextAutosaveSlot(full)).toBe("autosave_2");

    // Reverse chronological sort (newest first)
    const sorted = sortSlotsNewestFirst(full);
    expect(sorted.map((s) => s.slotId)).toEqual(["autosave_3", "autosave_1", "autosave_2"]);
  });

  it("evaluates daily, monthly, quarterly, and off autosave frequency rules accurately", () => {
    const day1 = { year: 1126, month: 1, day: 1, totalDays: 0 };
    const day2 = { year: 1126, month: 1, day: 2, totalDays: 1 };
    const month2 = { year: 1126, month: 2, day: 1, totalDays: 30 };
    const month4 = { year: 1126, month: 4, day: 1, totalDays: 90 };

    expect(shouldTriggerTimeAutosave(day1, day1, "daily")).toBeNull();
    expect(shouldTriggerTimeAutosave(day1, day2, "daily")).toBe("daily_tick");
    expect(shouldTriggerTimeAutosave(day2, month2, "daily")).toBe("month_start");

    expect(shouldTriggerTimeAutosave(day1, day2, "monthly")).toBeNull();
    expect(shouldTriggerTimeAutosave(day2, month2, "monthly")).toBe("month_start");

    expect(shouldTriggerTimeAutosave(day2, month2, "quarterly")).toBeNull();
    expect(shouldTriggerTimeAutosave(month2, month4, "quarterly")).toBe("quarter_start");

    expect(shouldTriggerTimeAutosave(day1, month4, "off")).toBeNull();
  });

  it("validates imported save JSON and catches corruption or missing packs", () => {
    const world = createWorldFromPack(bundle, { seed: 99, locale: "zh-CN" });
    const raw = serializeSave(world, "2026-12-14T14:00:00.000Z", { kind: "manual" });
    const packs = [{ id: bundle.manifest.id, version: bundle.manifest.version }];

    const ok = validateSaveImportJson(raw, packs);
    expect(ok.versionMismatch).toBe(false);
    expect(ok.saveData.packId).toBe(bundle.manifest.id);

    // Tampered payload fails checksum
    const tampered = buildSaveData(world, "2026-12-14T14:00:00.000Z");
    tampered.worldState.year = 9999;
    expect(() => validateSaveImportJson(JSON.stringify(tampered), packs)).toThrow(
      SaveCorruptedError
    );

    // Missing pack fails with MissingPackError
    expect(() => validateSaveImportJson(raw, [{ id: "other-pack", version: "1.0.0" }])).toThrow(
      MissingPackError
    );
  });

  it("deterministically evaluates autosave transitions, sparring rules, opponent matching, and daily talk state", () => {
    const world = createWorldFromPack(bundle, { seed: 20261214, locale: "zh-CN" });
    const policy = { frequency: "daily" as const, onMilestone: true };
    const snap0 = extractAutosaveSnapshot(world);

    // Friendly sparring duel does NOT trigger pre_duel milestone autosave
    const sparWorld = JSON.parse(JSON.stringify(world));
    sparWorld.pendingDuel = { id: "d1", isSparring: true };
    expect(evaluateAutosaveTransition(snap0, sparWorld, policy)).toBeNull();

    // Lethal duel DOES trigger pre_duel using previous pre-combat snapshot
    const lethalWorld = JSON.parse(JSON.stringify(world));
    lethalWorld.pendingDuel = { id: "d2", isSparring: false };
    expect(evaluateAutosaveTransition(snap0, lethalWorld, policy)).toEqual({
      reasonKey: "pre_duel",
      usePreviousSnapshot: true,
      showToast: true,
    });

    // Battle triggers pre_battle using previous snapshot
    const battleWorld = JSON.parse(JSON.stringify(world));
    battleWorld.pendingBattle = { locationId: "loc_linan" };
    expect(evaluateAutosaveTransition(snap0, battleWorld, policy)).toEqual({
      reasonKey: "pre_battle",
      usePreviousSnapshot: true,
      showToast: true,
    });

    // Fast-forward 4x daily tick suppresses toast; manual/1x shows toast
    const nextDay = JSON.parse(JSON.stringify(world));
    nextDay.day += 1;
    nextDay.totalDays += 1;
    nextDay.speed = "4x";
    expect(evaluateAutosaveTransition(snap0, nextDay, policy)).toEqual({
      reasonKey: "daily_tick",
      usePreviousSnapshot: false,
      showToast: false,
    });
    nextDay.speed = "1x";
    expect(evaluateAutosaveTransition(snap0, nextDay, policy)?.showToast).toBe(true);

    // Pure sparring classification & deterministic quick-spar opponent matching
    const player = world.characters[world.playerCharId]!;
    const opp1 = selectQuickSparOpponent(world);
    const opp2 = selectQuickSparOpponent(world);
    expect(opp1).not.toBeNull();
    expect(opp1?.id).toBe(opp2?.id);
    expect(isFriendlySparringMatch(player, { orgId: player.orgId, affinityToPlayer: -50 })).toBe(
      true
    );
    expect(isFriendlySparringMatch(player, { orgId: "org_other", affinityToPlayer: -40 })).toBe(
      false
    );

    // Pure daily talk check decoupled from UI
    expect(hasTalkedWithToday(world, opp1!.id)).toBe(false);
    talkToResident(world, opp1!.id);
    expect(hasTalkedWithToday(world, opp1!.id)).toBe(true);
  });
});
