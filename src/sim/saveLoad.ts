// Deterministic multi-slot Save/Load serialization, mod compatibility validation,
// and Markdown chronicle export.
// Zero imports from React, DOM, Canvas, WebGL, Audio, or MyGo IPC.

import { t } from "../i18n/core";
import { validateEventScript } from "./interpreter/schema";
import {
  attachPackCatalog,
  extractPackCatalogFromState,
  getRegisteredPackCatalog,
  migrateLegacyVarsIntoTypedFields,
  PACK_CATALOG_KEYS,
  registerPackCatalog,
} from "./stateStore";
import type {
  AutosaveFrequency,
  AutosaveReasonKey,
  PackBundle,
  PackRuntimeCatalog,
  PackSourceInfo,
  SaveData,
  SaveKind,
  SaveSlotMeta,
  SaveSnapshotMeta,
  WorldState,
} from "./types";

export const SAVE_SCHEMA_VERSION = 2;
export const LEGACY_SAVE_SCHEMA_VERSION = 1;

export const AUTOSAVE_SLOT_IDS = ["autosave_1", "autosave_2", "autosave_3"] as const;
export const QUICKSAVE_SLOT_ID = "quicksave" as const;
export const MANUAL_SLOT_IDS = [
  "slot_1",
  "slot_2",
  "slot_3",
  "slot_4",
  "slot_5",
  "slot_6",
  "slot_7",
  "slot_8",
  "slot_9",
  "slot_10",
] as const;

export interface BuildSaveOptions {
  kind?: SaveKind;
  note?: string;
  reasonKey?: AutosaveReasonKey;
}

export class MissingPackError extends Error {
  public readonly packId: string;
  public readonly requiredVersion: string;

  constructor(packId: string, requiredVersion: string) {
    super(
      `Missing required pack "${packId}" (version ${requiredVersion}) for save compatibility`
    );
    this.name = "MissingPackError";
    this.packId = packId;
    this.requiredVersion = requiredVersion;
  }
}

export class SaveCorruptedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SaveCorruptedError";
  }
}

export class SaveVersionTooNewError extends Error {
  public readonly foundVersion: number;
  public readonly maxSupportedVersion: number;

  constructor(foundVersion: number, maxSupportedVersion = SAVE_SCHEMA_VERSION) {
    super(
      `Save schemaVersion ${foundVersion} is newer than max supported version ${maxSupportedVersion}`
    );
    this.name = "SaveVersionTooNewError";
    this.foundVersion = foundVersion;
    this.maxSupportedVersion = maxSupportedVersion;
  }
}

const UNSAFE_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertFiniteNum(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new SaveCorruptedError(`Invalid numeric field "${label}" in save worldState`);
  }
  return value;
}

function assertNoUnsafeOwnKeys(rec: Record<string, unknown>, label: string): void {
  for (const key of Object.getOwnPropertyNames(rec)) {
    if (UNSAFE_OBJECT_KEYS.has(key)) {
      throw new SaveCorruptedError(`Unsafe prototype key "${key}" detected in ${label}`);
    }
  }
}

function validateInlineEventsList(events: unknown, label: string): void {
  if (events === undefined) return;
  if (!Array.isArray(events)) {
    throw new SaveCorruptedError(`${label} must be an array of EventScript entries`);
  }
  for (let i = 0; i < events.length; i += 1) {
    const res = validateEventScript(events[i], `${label}[${i}]`);
    if (!res.ok) {
      const first = res.errors[0];
      throw new SaveCorruptedError(
        `Invalid inline EventScript at ${first?.path ?? `${label}[${i}]`}: ${
          first?.message ?? "schema error"
        }`
      );
    }
  }
}

/**
 * Validates runtime structural invariants of a deserialized `WorldState` before
 * migrating, registering catalogs, or mounting into the simulation / React UI.
 */
export function validateWorldStateStructure(ws: unknown): asserts ws is WorldState {
  if (!isPlainRecord(ws)) {
    throw new SaveCorruptedError("Save worldState is not a plain object");
  }
  assertNoUnsafeOwnKeys(ws, "worldState");

  if (typeof ws.packId !== "string" || !ws.packId) {
    throw new SaveCorruptedError("Save worldState missing packId");
  }
  if (typeof ws.scenarioId !== "string" || !ws.scenarioId) {
    throw new SaveCorruptedError("Save worldState missing scenarioId");
  }

  const year = assertFiniteNum(ws.year, "year");
  const month = assertFiniteNum(ws.month, "month");
  const day = assertFiniteNum(ws.day, "day");
  const totalDays = assertFiniteNum(ws.totalDays, "totalDays");
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    throw new SaveCorruptedError("Save worldState has out-of-range year/month");
  }
  if (!Number.isInteger(day) || day < 1 || day > 30 || !Number.isInteger(totalDays) || totalDays < 0) {
    throw new SaveCorruptedError("Save worldState has out-of-range day/totalDays");
  }

  const requiredRecords = [
    "characters",
    "locations",
    "organizations",
    "squads",
    "vars",
    "flags",
    "firedEvents",
  ] as const;
  for (const field of requiredRecords) {
    const table = ws[field];
    if (!isPlainRecord(table)) {
      throw new SaveCorruptedError(`Save worldState.${field} is missing or not an object`);
    }
    assertNoUnsafeOwnKeys(table, `worldState.${field}`);
  }

  const requiredArrays = ["memoryGraph", "chronicleLog", "gazette"] as const;
  for (const field of requiredArrays) {
    if (!Array.isArray(ws[field])) {
      throw new SaveCorruptedError(`Save worldState.${field} is missing or not an array`);
    }
  }

  const characters = ws.characters as Record<string, unknown>;
  const locations = ws.locations as Record<string, unknown>;
  const organizations = ws.organizations as Record<string, unknown>;
  if (Object.keys(characters).length === 0 || Object.keys(locations).length === 0) {
    throw new SaveCorruptedError("Save worldState must contain non-empty characters and locations");
  }

  if (
    typeof ws.playerCharId !== "string" ||
    !ws.playerCharId ||
    UNSAFE_OBJECT_KEYS.has(ws.playerCharId) ||
    !Object.prototype.hasOwnProperty.call(characters, ws.playerCharId)
  ) {
    throw new SaveCorruptedError("Save worldState playerCharId does not reference a valid character");
  }

  for (const [locId, rawLoc] of Object.entries(locations)) {
    if (!isPlainRecord(rawLoc) || typeof rawLoc.id !== "string" || typeof rawLoc.name !== "string") {
      throw new SaveCorruptedError(`Corrupted location entry "${locId}" in save worldState`);
    }
    assertNoUnsafeOwnKeys(rawLoc, `worldState.locations.${locId}`);
    assertFiniteNum(rawLoc.x, `locations.${locId}.x`);
    assertFiniteNum(rawLoc.y, `locations.${locId}.y`);
    assertFiniteNum(rawLoc.population, `locations.${locId}.population`);
    assertFiniteNum(rawLoc.prosperity, `locations.${locId}.prosperity`);
    assertFiniteNum(rawLoc.order, `locations.${locId}.order`);
    assertFiniteNum(rawLoc.treasury, `locations.${locId}.treasury`);
    assertFiniteNum(rawLoc.granary, `locations.${locId}.granary`);
    assertFiniteNum(rawLoc.totalGarrison, `locations.${locId}.totalGarrison`);
  }

  for (const [charId, rawChar] of Object.entries(characters)) {
    if (
      !isPlainRecord(rawChar) ||
      typeof rawChar.id !== "string" ||
      typeof rawChar.name !== "string" ||
      typeof rawChar.locationId !== "string" ||
      !isPlainRecord(rawChar.stats) ||
      !isPlainRecord(rawChar.arts)
    ) {
      throw new SaveCorruptedError(`Corrupted character entry "${charId}" in save worldState`);
    }
    assertNoUnsafeOwnKeys(rawChar, `worldState.characters.${charId}`);
    assertFiniteNum(rawChar.health, `characters.${charId}.health`);
    assertFiniteNum(rawChar.maxHealth, `characters.${charId}.maxHealth`);
    assertFiniteNum(rawChar.wealth, `characters.${charId}.wealth`);
    assertFiniteNum(rawChar.age, `characters.${charId}.age`);
    assertFiniteNum(rawChar.rank, `characters.${charId}.rank`);
  }

  const player = characters[ws.playerCharId] as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(locations, String(player.locationId))) {
    throw new SaveCorruptedError("Protagonist locationId does not exist in worldState.locations");
  }

  for (const [orgId, rawOrg] of Object.entries(organizations)) {
    if (!isPlainRecord(rawOrg) || typeof rawOrg.id !== "string" || typeof rawOrg.name !== "string") {
      throw new SaveCorruptedError(`Corrupted organization entry "${orgId}" in save worldState`);
    }
    assertNoUnsafeOwnKeys(rawOrg, `worldState.organizations.${orgId}`);
    assertFiniteNum(rawOrg.treasury, `organizations.${orgId}.treasury`);
    assertFiniteNum(rawOrg.granary, `organizations.${orgId}.granary`);
  }

  if (Object.prototype.hasOwnProperty.call(ws, "events")) {
    validateInlineEventsList(ws.events, "worldState.events");
  }
}

function fnv1aHex(str: string): string {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

export function computeSaveChecksum(
  packId: string,
  packVersion: string,
  scenarioId: string,
  rngState: number,
  worldStateJson: string,
  schemaVersion = SAVE_SCHEMA_VERSION
): string {
  return fnv1aHex(
    `${schemaVersion}|${packId}|${packVersion}|${scenarioId}|${rngState >>> 0}|${worldStateJson}`
  );
}

function buildSaveSnapshotMeta(
  state: WorldState,
  options?: BuildSaveOptions
): { playerName: string; meta: SaveSnapshotMeta } {
  const player = state.characters[state.playerCharId];
  const playerLoc = player ? state.locations[player.locationId] : undefined;
  const playerOrg = player?.orgId ? state.organizations[player.orgId] : undefined;
  const cleanNote = options?.note?.trim();
  const meta: SaveSnapshotMeta = {
    kind: options?.kind ?? "manual",
    ...(cleanNote ? { note: cleanNote } : {}),
    ...(options?.reasonKey ? { reasonKey: options.reasonKey } : {}),
    track: player?.track,
    locationId: player?.locationId,
    locationName: playerLoc?.name,
    orgName: playerOrg?.name,
    wealth: player?.wealth,
    age: player?.age,
    totalDays: state.totalDays,
    playerCharId: player?.id,
    gender: player?.gender,
    portraitPreset: player?.portraitGene?.portraitPreset,
    outfitStyle: player?.portraitGene?.outfitStyle,
  };
  return {
    playerName: player?.name ?? t("sim:saveLoad.nameless"),
    meta,
  };
}

function stringifyWorldStateWithCatalogOverrides(state: WorldState): string {
  const registered = getRegisteredPackCatalog(state.packId, state.packVersion);
  if (!registered) {
    return JSON.stringify(state);
  }
  const overriddenKeys: Array<keyof PackRuntimeCatalog> = [];
  for (const key of PACK_CATALOG_KEYS) {
    const val = state[key];
    if (val !== undefined && val !== registered[key]) {
      overriddenKeys.push(key);
    }
  }
  if (overriddenKeys.length === 0) {
    return JSON.stringify(state);
  }
  const prevDescs = overriddenKeys.map(
    (k) => [k, Object.getOwnPropertyDescriptor(state, k)] as const
  );
  try {
    for (const [k] of prevDescs) {
      Object.defineProperty(state, k, {
        value: state[k],
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
    return JSON.stringify(state);
  } finally {
    for (const [k, desc] of prevDescs) {
      Object.defineProperty(
        state,
        k,
        desc ?? {
          value: state[k],
          writable: true,
          enumerable: false,
          configurable: true,
        }
      );
    }
  }
}

export function buildSaveData(
  state: WorldState,
  savedAtIso = new Date(0).toISOString(),
  options?: BuildSaveOptions
): SaveData {
  const worldJson = stringifyWorldStateWithCatalogOverrides(state);
  const clonedState = JSON.parse(worldJson) as WorldState;
  const catalog =
    extractPackCatalogFromState(state) ??
    getRegisteredPackCatalog(state.packId, state.packVersion);
  if (catalog) {
    attachPackCatalog(clonedState, catalog);
  }
  const rngState = state.rngState >>> 0;
  const checksum = computeSaveChecksum(
    state.packId,
    state.packVersion,
    state.scenarioId,
    rngState,
    worldJson,
    SAVE_SCHEMA_VERSION
  );
  const { playerName, meta } = buildSaveSnapshotMeta(state, options);

  return {
    schemaVersion: SAVE_SCHEMA_VERSION,
    packId: state.packId,
    packVersion: state.packVersion,
    scenarioId: state.scenarioId,
    savedAtIso,
    playerName,
    year: state.year,
    month: state.month,
    day: state.day,
    rngState,
    worldState: clonedState,
    checksum,
    meta,
  };
}

export function serializeSave(
  state: WorldState,
  savedAtIso = new Date().toISOString(),
  options?: BuildSaveOptions
): string {
  const worldJson = stringifyWorldStateWithCatalogOverrides(state);
  const rngState = state.rngState >>> 0;
  const checksum = computeSaveChecksum(
    state.packId,
    state.packVersion,
    state.scenarioId,
    rngState,
    worldJson,
    SAVE_SCHEMA_VERSION
  );
  const { playerName, meta } = buildSaveSnapshotMeta(state, options);
  const headerJson = JSON.stringify({
    schemaVersion: SAVE_SCHEMA_VERSION,
    packId: state.packId,
    packVersion: state.packVersion,
    scenarioId: state.scenarioId,
    savedAtIso,
    playerName,
    year: state.year,
    month: state.month,
    day: state.day,
    rngState,
  });
  const footerJson = JSON.stringify({
    checksum,
    meta,
  });
  return `${headerJson.slice(0, -1)},"worldState":${worldJson},${footerJson.slice(1)}`;
}

/**
 * Migrates a validated v1 SaveData payload to v2 in-place:
 * extracts and registers any inline static PackRuntimeCatalog, strips static tables
 * from enumerable worldState fields, and promotes stringly-typed `state.vars` entries.
 */
export function migrateSaveDataToLatest(saveData: SaveData): SaveData {
  validateWorldStateStructure(saveData.worldState);
  const ws = saveData.worldState;
  const inlineCatalog = extractPackCatalogFromState(ws);
  if (inlineCatalog) {
    validateInlineEventsList(inlineCatalog.events, "inlineCatalog.events");
    if (!getRegisteredPackCatalog(saveData.packId, saveData.packVersion)) {
      registerPackCatalog(saveData.packId, saveData.packVersion, "migrated", inlineCatalog);
    }
    for (const key of PACK_CATALOG_KEYS) {
      delete (ws as unknown as Record<string, unknown>)[key];
    }
  }

  migrateLegacyVarsIntoTypedFields(ws);

  const resolvedCatalog =
    getRegisteredPackCatalog(saveData.packId, saveData.packVersion) ?? inlineCatalog;
  if (resolvedCatalog) {
    attachPackCatalog(ws, resolvedCatalog);
  }

  if (saveData.schemaVersion !== SAVE_SCHEMA_VERSION) {
    const worldJson = JSON.stringify(ws);
    saveData.schemaVersion = SAVE_SCHEMA_VERSION;
    saveData.checksum = computeSaveChecksum(
      saveData.packId,
      saveData.packVersion,
      saveData.scenarioId,
      saveData.rngState >>> 0,
      worldJson,
      SAVE_SCHEMA_VERSION
    );
  }
  return saveData;
}

export function deserializeSave(rawJson: string): SaveData {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    throw new SaveCorruptedError(
      `Invalid save JSON: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new SaveCorruptedError("Save root is not an object");
  }
  const data = parsed as Partial<SaveData>;
  if (
    typeof data.schemaVersion === "number" &&
    Number.isFinite(data.schemaVersion) &&
    data.schemaVersion > SAVE_SCHEMA_VERSION
  ) {
    throw new SaveVersionTooNewError(data.schemaVersion, SAVE_SCHEMA_VERSION);
  }
  const isSupportedVersion =
    data.schemaVersion === SAVE_SCHEMA_VERSION ||
    data.schemaVersion === LEGACY_SAVE_SCHEMA_VERSION;
  if (
    !isSupportedVersion ||
    typeof data.packId !== "string" ||
    typeof data.packVersion !== "string" ||
    typeof data.scenarioId !== "string" ||
    typeof data.rngState !== "number" ||
    typeof data.checksum !== "string" ||
    typeof data.worldState !== "object" ||
    data.worldState === null
  ) {
    throw new SaveCorruptedError("Save file missing required metadata or worldState");
  }

  const worldJson = JSON.stringify(data.worldState);
  const expected = computeSaveChecksum(
    data.packId,
    data.packVersion,
    data.scenarioId,
    data.rngState,
    worldJson,
    data.schemaVersion
  );
  if (expected !== data.checksum) {
    throw new SaveCorruptedError("Save checksum verification failed");
  }

  const validData = data as SaveData;
  validateWorldStateStructure(validData.worldState);
  if (validData.schemaVersion === LEGACY_SAVE_SCHEMA_VERSION) {
    return migrateSaveDataToLatest(validData);
  }
  const catalog =
    getRegisteredPackCatalog(validData.packId, validData.packVersion) ??
    extractPackCatalogFromState(validData.worldState);
  if (catalog) {
    const inlineOverrides: Partial<PackRuntimeCatalog> = {};
    const wsRec = validData.worldState as unknown as Record<string, unknown>;
    for (const key of PACK_CATALOG_KEYS) {
      if (Object.prototype.hasOwnProperty.call(wsRec, key) && wsRec[key] !== undefined) {
        if (key === "events") {
          validateInlineEventsList(wsRec[key], "worldState.events");
        }
        (inlineOverrides as Record<string, unknown>)[key] = wsRec[key];
      }
      delete wsRec[key];
    }
    attachPackCatalog(
      validData.worldState,
      Object.keys(inlineOverrides).length > 0 ? { ...catalog, ...inlineOverrides } : catalog
    );
  }
  return validData;
}

export function extractSaveSlotMeta(
  slotId: string,
  rawJson: string
): SaveSlotMeta | null {
  try {
    const parsed = JSON.parse(rawJson) as Partial<SaveData>;
    if (
      typeof parsed.packId !== "string" ||
      typeof parsed.packVersion !== "string" ||
      typeof parsed.scenarioId !== "string" ||
      typeof parsed.playerName !== "string"
    ) {
      return null;
    }
    return {
      slotId,
      packId: parsed.packId,
      packVersion: parsed.packVersion,
      scenarioId: parsed.scenarioId,
      playerName: parsed.playerName,
      year: typeof parsed.year === "number" ? parsed.year : 0,
      month: typeof parsed.month === "number" ? parsed.month : 1,
      day: typeof parsed.day === "number" ? parsed.day : 1,
      savedAtIso: typeof parsed.savedAtIso === "string" ? parsed.savedAtIso : "",
      ...(parsed.meta && typeof parsed.meta === "object" ? { meta: parsed.meta } : {}),
    };
  } catch {
    return null;
  }
}

export function isAutosaveSlotId(slotId: string): boolean {
  return (AUTOSAVE_SLOT_IDS as readonly string[]).includes(slotId);
}

export function isQuicksaveSlotId(slotId: string): boolean {
  return slotId === QUICKSAVE_SLOT_ID;
}

/**
 * Picks the next rotating autosave slot from autosave_1..3:
 * fills any empty slot first, otherwise replaces the oldest updatedAt slot.
 */
export function pickNextAutosaveSlot(
  existingSlots: ReadonlyArray<{ slotId: string; updatedAt?: string; savedAtIso?: string }>,
  slotIds: readonly string[] = AUTOSAVE_SLOT_IDS
): string {
  const byId = new Map<string, string>();
  for (const s of existingSlots) {
    if (slotIds.includes(s.slotId)) {
      byId.set(s.slotId, s.updatedAt || s.savedAtIso || "");
    }
  }
  for (const id of slotIds) {
    if (!byId.has(id)) {
      return id;
    }
  }
  let oldestId = slotIds[0]!;
  let oldestTs = byId.get(oldestId) ?? "";
  for (let i = 1; i < slotIds.length; i += 1) {
    const id = slotIds[i]!;
    const ts = byId.get(id) ?? "";
    if (ts < oldestTs) {
      oldestTs = ts;
      oldestId = id;
    }
  }
  return oldestId;
}

/**
 * Sorts autosave slots strictly in reverse chronological order (newest first).
 */
export function sortSlotsNewestFirst<
  T extends { slotId: string; updatedAt?: string; savedAtIso?: string }
>(slots: ReadonlyArray<T>): T[] {
  return [...slots].sort((a, b) => {
    const ta = a.updatedAt || a.savedAtIso || "";
    const tb = b.updatedAt || b.savedAtIso || "";
    if (ta !== tb) {
      return ta > tb ? -1 : 1;
    }
    return a.slotId.localeCompare(b.slotId);
  });
}

export function shouldTriggerTimeAutosave(
  prev: Pick<WorldState, "year" | "month" | "day" | "totalDays">,
  next: Pick<WorldState, "year" | "month" | "day" | "totalDays">,
  frequency: AutosaveFrequency
): AutosaveReasonKey | null {
  if (frequency === "off") return null;
  if (
    prev.year === next.year &&
    prev.month === next.month &&
    prev.day === next.day &&
    prev.totalDays === next.totalDays
  ) {
    return null;
  }
  if (frequency === "daily") {
    return next.month !== prev.month || next.year !== prev.year ? "month_start" : "daily_tick";
  }
  if (frequency === "monthly") {
    return next.month !== prev.month || next.year !== prev.year ? "month_start" : null;
  }
  if (frequency === "quarterly") {
    const prevQ = Math.floor((prev.month - 1) / 3);
    const nextQ = Math.floor((next.month - 1) / 3);
    return next.year !== prev.year || nextQ !== prevQ ? "quarter_start" : null;
  }
  return null;
}

export interface AutosavePolicyConfig {
  frequency: AutosaveFrequency;
  onMilestone: boolean;
}

export interface AutosaveTransitionSnapshot {
  year: number;
  month: number;
  day: number;
  totalDays: number;
  hasBattle: boolean;
  hasLethalDuel: boolean;
  hasInheritance: boolean;
  playerCharId: string;
}

export interface AutosaveDecision {
  reasonKey: AutosaveReasonKey;
  usePreviousSnapshot: boolean;
  showToast: boolean;
}

export function extractAutosaveSnapshot(state: WorldState): AutosaveTransitionSnapshot {
  return {
    year: state.year,
    month: state.month,
    day: state.day,
    totalDays: state.totalDays,
    hasBattle: Boolean(state.pendingBattle),
    hasLethalDuel: Boolean(state.pendingDuel && !state.pendingDuel.isSparring),
    hasInheritance: Boolean(state.pendingInheritance),
    playerCharId: state.playerCharId,
  };
}

/**
 * Pure deterministic autosave transition evaluator (zero React/DOM dependency).
 * Determines whether a state transition should write an autosave, which snapshot to save
 * (pre-battle/pre-duel saves the clean pre-combat snapshot), and whether to show a toast.
 */
export function evaluateAutosaveTransition(
  prev: AutosaveTransitionSnapshot,
  next: WorldState,
  policy: AutosavePolicyConfig
): AutosaveDecision | null {
  const cur = extractAutosaveSnapshot(next);

  if (policy.onMilestone) {
    if (cur.hasBattle && !prev.hasBattle) {
      return { reasonKey: "pre_battle", usePreviousSnapshot: true, showToast: true };
    }
    if (cur.hasLethalDuel && !prev.hasLethalDuel) {
      return { reasonKey: "pre_duel", usePreviousSnapshot: true, showToast: true };
    }
    if (!cur.hasInheritance && prev.hasInheritance && cur.playerCharId !== prev.playerCharId) {
      return { reasonKey: "inheritance", usePreviousSnapshot: false, showToast: true };
    }
  }

  if (
    !cur.hasBattle &&
    !cur.hasLethalDuel &&
    !cur.hasInheritance &&
    cur.totalDays > prev.totalDays
  ) {
    const timeReason = shouldTriggerTimeAutosave(prev, cur, policy.frequency);
    if (timeReason) {
      const isFastRunning = next.speed === "2x" || next.speed === "4x";
      return {
        reasonKey: timeReason,
        usePreviousSnapshot: false,
        showToast: timeReason !== "daily_tick" || !isFastRunning,
      };
    }
  }

  return null;
}

export function validateSaveImportJson(
  rawJson: string,
  availablePacks: ReadonlyArray<Pick<PackSourceInfo, "id" | "version">>
): { saveData: SaveData; versionMismatch: boolean } {
  const saveData = deserializeSave(rawJson);
  const compat = validateSaveCompatibility(saveData, availablePacks);
  return { saveData, versionMismatch: compat.versionMismatch };
}

export function validateSaveCompatibility(
  saveData: SaveData,
  availablePacks: ReadonlyArray<Pick<PackSourceInfo, "id" | "version">>
): { compatible: boolean; versionMismatch: boolean } {
  const matched = availablePacks.find((p) => p.id === saveData.packId);
  if (!matched) {
    throw new MissingPackError(saveData.packId, saveData.packVersion);
  }
  return {
    compatible: true,
    versionMismatch: matched.version !== saveData.packVersion,
  };
}

export function restoreWorldFromSave(
  saveData: SaveData,
  availablePacks?: ReadonlyArray<Pick<PackSourceInfo, "id" | "version">>,
  fallbackCatalogOrBundle?: PackRuntimeCatalog | PackBundle
): WorldState {
  if (availablePacks) {
    validateSaveCompatibility(saveData, availablePacks);
  }
  validateWorldStateStructure(saveData.worldState);
  const restored = JSON.parse(JSON.stringify(saveData.worldState)) as WorldState;
  restored.rngState = saveData.rngState >>> 0;
  migrateLegacyVarsIntoTypedFields(restored);

  const inlineOverrides: Partial<PackRuntimeCatalog> = {};
  const restoredRecord = restored as unknown as Record<string, unknown>;
  for (const key of PACK_CATALOG_KEYS) {
    if (
      Object.prototype.hasOwnProperty.call(restoredRecord, key) &&
      restoredRecord[key] !== undefined
    ) {
      if (key === "events") {
        validateInlineEventsList(restoredRecord[key], "restored.events");
      }
      (inlineOverrides as Record<string, unknown>)[key] = restoredRecord[key];
      delete restoredRecord[key];
    }
  }

  let catalog: PackRuntimeCatalog | null =
    extractPackCatalogFromState(saveData.worldState) ??
    getRegisteredPackCatalog(saveData.packId, saveData.packVersion);
  if (!catalog && fallbackCatalogOrBundle) {
    if ("manifest" in fallbackCatalogOrBundle) {
      // Lazy fallback if caller passed raw PackBundle
      const b = fallbackCatalogOrBundle;
      const regions: WorldState["regions"] = {};
      for (const r of b.geography.regions) regions[r.id] = r;
      const tracks = {} as WorldState["tracks"];
      for (const tr of b.organizations.tracks) tracks[tr.id] = tr;
      const items: WorldState["items"] = {};
      for (const it of b.martialWar.items) items[it.id] = it;
      const innerArts: WorldState["innerArts"] = {};
      for (const ia of b.martialWar.innerArts) innerArts[ia.id] = ia;
      const martialCards: WorldState["martialCards"] = {};
      for (const mc of b.martialWar.martialCards) martialCards[mc.id] = mc;
      const troopTypes = {} as WorldState["troopTypes"];
      for (const tt of b.martialWar.troopTypes) troopTypes[tt.id] = tt;
      const stratagems: WorldState["stratagems"] = {};
      for (const st of b.martialWar.stratagems) stratagems[st.id] = st;
      const traits: WorldState["traits"] = {};
      for (const tr of b.martialWar.traits) traits[tr.id] = tr;
      const events = b.manifest.eventFiles.flatMap((ef) => b.eventFiles[ef]?.events ?? []);
      catalog = {
        regions,
        roads: b.geography.roads,
        trails: b.geography.trails,
        tracks,
        crossTrackRules: b.organizations.crossTrackRules,
        items,
        innerArts,
        martialCards,
        troopTypes,
        stratagems,
        traits,
        events,
        narrativeTemplates: { ...b.narrative.templates },
        ...(b.roster.compoundSurnames ? { compoundSurnames: b.roster.compoundSurnames } : {}),
      };
    } else {
      catalog = fallbackCatalogOrBundle;
    }
  }
  if (catalog) {
    const merged =
      Object.keys(inlineOverrides).length > 0
        ? { ...catalog, ...inlineOverrides }
        : catalog;
    attachPackCatalog(restored, merged);
  }
  return restored;
}

export function exportChronicleMarkdown(state: WorldState): string {
  const player = state.characters[state.playerCharId];
  const playerOrg = player?.orgId ? state.organizations[player.orgId] : undefined;
  const playerLoc = player ? state.locations[player.locationId] : undefined;
  const trackDef = player ? state.tracks?.[player.track] : undefined;
  const rankTitle =
    player && trackDef
      ? trackDef.ranks.find((r) => r.rank === player.rank)?.title ??
        t("sim:saveLoad.rankFallback", { rank: player.rank })
      : "";

  const lines: string[] = [];
  lines.push(t("sim:saveLoad.mdTitle", { name: player?.name ?? t("sim:saveLoad.nameless") }));
  lines.push("");
  lines.push(
    t("sim:saveLoad.mdPack", {
      packId: state.packId,
      packVersion: state.packVersion,
      scenarioId: state.scenarioId,
    })
  );
  lines.push(
    t("sim:saveLoad.mdDate", {
      year: state.year,
      month: state.month,
      day: state.day,
    })
  );
  if (player) {
    lines.push(
      t("sim:saveLoad.mdIdentity", {
        track: trackDef?.name ?? player.track,
        rank: rankTitle,
        org: playerOrg
          ? t("sim:saveLoad.mdOrgAffiliated", { org: playerOrg.name })
          : t("sim:saveLoad.mdOrgUnaffiliated"),
      })
    );
    lines.push(
      t("sim:saveLoad.mdWhereabouts", {
        loc: playerLoc?.name ?? player.locationId,
        age: player.age,
      })
    );
    lines.push(
      t("sim:saveLoad.mdStats", {
        martial: player.stats.martial,
        command: player.stats.command,
        intellect: player.stats.intellect,
        politics: player.stats.politics,
        charm: player.stats.charm,
      })
    );
    lines.push(t("sim:saveLoad.mdWealth", { wealth: player.wealth }));
  }

  if (state.endgameResult) {
    lines.push("");
    lines.push(
      t("sim:saveLoad.mdEndgameHeading", {
        title: state.endgameResult.biography.endingTitle,
      })
    );
    lines.push("");
    lines.push(state.endgameResult.biography.summary);
  }

  const playerEdges = state.memoryGraph.filter(
    (m) => m.fromCharId === state.playerCharId || m.toCharId === state.playerCharId
  );
  if (playerEdges.length > 0) {
    lines.push("");
    lines.push(t("sim:saveLoad.mdBondsHeading"));
    lines.push("");
    for (const edge of playerEdges.slice(-30)) {
      const fromName = state.characters[edge.fromCharId]?.name ?? edge.fromCharId;
      const toName = state.characters[edge.toCharId]?.name ?? edge.toCharId;
      lines.push(
        t("sim:saveLoad.mdBondEntry", {
          year: edge.createdYear,
          month: edge.createdMonth,
          from: fromName,
          to: toName,
          type: edge.type,
          weight: edge.weight,
        })
      );
    }
  }

  if (state.chronicleLog.length > 0) {
    lines.push("");
    lines.push(t("sim:saveLoad.mdChronicleHeading"));
    lines.push("");
    for (const entry of state.chronicleLog.slice(-60)) {
      lines.push(
        t("sim:saveLoad.mdChronicleEntry", {
          year: entry.year,
          month: entry.month,
          day: entry.day,
          text: entry.text,
        })
      );
    }
  }

  if (state.gazette.length > 0) {
    lines.push("");
    lines.push(t("sim:saveLoad.mdGazetteHeading"));
    lines.push("");
    for (const g of state.gazette.slice(-20)) {
      lines.push(
        t("sim:saveLoad.mdGazetteEntry", {
          year: g.year,
          month: g.month,
          text: g.text,
        })
      );
    }
  }

  lines.push("");
  return lines.join("\n");
}
