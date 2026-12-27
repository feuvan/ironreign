// Pure deterministic runtime PackRuntimeCatalog registry, fast dynamic WorldState cloner,
// typed cooldown/notice/career-stats helpers, and v1->v2 state.vars migration utilities.
// Zero imports from React, DOM, Canvas, WebGL, Audio, or MyGo IPC.

import type {
  CouncilMission,
  CouncilSession,
  DebateLeverage,
  PackRuntimeCatalog,
  PlayerCareerStats,
  SimNotice,
  WorldCooldownStore,
  WorldState,
} from "./types";

export const PACK_CATALOG_KEYS: ReadonlyArray<keyof PackRuntimeCatalog> = [
  "regions",
  "roads",
  "trails",
  "tracks",
  "crossTrackRules",
  "items",
  "innerArts",
  "martialCards",
  "troopTypes",
  "stratagems",
  "traits",
  "events",
  "narrativeTemplates",
  "compoundSurnames",
  "locationSettlementKinds",
];

const catalogRegistry = new Map<string, PackRuntimeCatalog>();
const latestCatalogByPackId = new Map<string, PackRuntimeCatalog>();

function makeCatalogKey(packId: string, packVersion: string, locale = "default"): string {
  return `${packId}@${packVersion}:${locale}`;
}

export function registerPackCatalog(
  packId: string,
  packVersion: string,
  locale: string,
  catalog: PackRuntimeCatalog
): void {
  catalogRegistry.set(makeCatalogKey(packId, packVersion, locale), catalog);
  catalogRegistry.set(makeCatalogKey(packId, packVersion, "default"), catalog);
  latestCatalogByPackId.set(`${packId}:${locale}`, catalog);
  latestCatalogByPackId.set(packId, catalog);
}

export function getRegisteredPackCatalog(
  packId: string,
  packVersion?: string,
  locale?: string
): PackRuntimeCatalog | null {
  if (packVersion && locale) {
    const exact = catalogRegistry.get(makeCatalogKey(packId, packVersion, locale));
    if (exact) return exact;
  }
  if (packVersion) {
    const verDefault = catalogRegistry.get(makeCatalogKey(packId, packVersion, "default"));
    if (verDefault) return verDefault;
  }
  if (locale) {
    const locLatest = latestCatalogByPackId.get(`${packId}:${locale}`);
    if (locLatest) return locLatest;
  }
  return latestCatalogByPackId.get(packId) ?? null;
}

export function extractPackCatalogFromState(
  state: Partial<WorldState>
): PackRuntimeCatalog | null {
  if (
    !state.regions ||
    !Array.isArray(state.roads) ||
    !Array.isArray(state.trails) ||
    !state.tracks ||
    !state.items ||
    !state.innerArts ||
    !state.martialCards ||
    !state.troopTypes ||
    !state.stratagems ||
    !state.traits ||
    !Array.isArray(state.events) ||
    !state.narrativeTemplates
  ) {
    return null;
  }
  return {
    regions: state.regions,
    roads: state.roads,
    trails: state.trails,
    tracks: state.tracks,
    crossTrackRules: state.crossTrackRules ?? [],
    items: state.items,
    innerArts: state.innerArts,
    martialCards: state.martialCards,
    troopTypes: state.troopTypes,
    stratagems: state.stratagems,
    traits: state.traits,
    events: state.events,
    narrativeTemplates: state.narrativeTemplates,
    ...(state.compoundSurnames ? { compoundSurnames: state.compoundSurnames } : {}),
    ...(state.locationSettlementKinds
      ? { locationSettlementKinds: state.locationSettlementKinds }
      : {}),
  };
}

/**
 * Lazily backfills v0.35.0 optional WorldState, Location, and PendingBattle fields
 * with their canonical defaults so fresh worlds and migrated v0.34 saves remain bit-identical.
 */
export function ensureV035StateDefaults(state: Partial<WorldState>): void {
  if (!state || typeof state !== "object") return;
  if ("packId" in state && "locations" in state) {
    state.activeCoalition ??= null;
    state.coalitionCooldownUntilDay ??= 0;
    state.alliedAidCooldownByOrg ??= {};
    state.sowDiscordCooldownByPair ??= {};
    state.lastAnnualProdigyYear ??= 0;
    state.nemesisRegistry ??= {};
    state.lastConfidantAidDay ??= -999;
    state.nemesisChallengeCooldownDay ??= 0;
    state.confidantJailbreakBonus ??= 0;

    if (state.locations && typeof state.locations === "object") {
      for (const loc of Object.values(state.locations)) {
        if (!loc || typeof loc !== "object") continue;
        loc.lastInfiltratorOrgId ??= null;
        loc.lastInfiltratedDay ??= -999;
      }
    }

    if (state.pendingBattle && typeof state.pendingBattle === "object") {
      state.pendingBattle.attackerFormation ??= "square";
      state.pendingBattle.defenderFormation ??= "square";
      state.pendingBattle.formationSwitchedThisTurn ??= false;
      state.pendingBattle.parleyUsed ??= false;
      state.pendingBattle.pendingParley ??= null;
      state.pendingBattle.pendingAiDuelChallenge ??= null;
      state.pendingBattle.aiDuelChallengeIssued ??= false;
    }
  }
}

/**
 * Lazily backfills v0.42.0 optional Da Yin canon WorldState defaults after save checksum verification.
 */
export function ensureV042StateDefaults(state: Partial<WorldState>): void {
  if (!state || typeof state !== "object") return;
  if ("packId" in state && "locations" in state) {
    if (state.pendingCourtMemorial === undefined) {
      state.pendingCourtMemorial = null;
    }
    if (!Array.isArray(state.blackIronBounties)) {
      state.blackIronBounties = [];
    }
  }
}

/**
 * Attaches static PackRuntimeCatalog tables as non-enumerable properties on WorldState.
 * All runtime code reads `state.items`, `state.events`, `state.roads`, etc. normally,
 * while `JSON.stringify(state)` skips ~620 KB of static pack assets automatically.
 */
export function attachPackCatalog<T extends Partial<WorldState>>(
  state: T,
  catalog: PackRuntimeCatalog
): T {
  for (const key of PACK_CATALOG_KEYS) {
    const val = catalog[key];
    if (val === undefined) {
      delete (state as Record<string, unknown>)[key];
      continue;
    }
    Object.defineProperty(state, key, {
      value: val,
      enumerable: false,
      writable: true,
      configurable: true,
    });
  }
  ensureV035StateDefaults(state);
  ensureV042StateDefaults(state);
  if (catalog.locationSettlementKinds && state.locations && typeof state.locations === "object") {
    for (const [locId, loc] of Object.entries(state.locations)) {
      if (loc && typeof loc === "object" && !loc.settlementKind) {
        const kind = catalog.locationSettlementKinds[locId];
        if (kind) {
          loc.settlementKind = kind;
        }
      }
    }
  }
  return state;
}

/**
 * Shallow-patches top-level WorldState fields (e.g. speed / autoPauseReason)
 * while preserving non-enumerable PackRuntimeCatalog properties.
 */
export function shallowPatchWorldState(
  state: WorldState,
  patch?: Partial<WorldState>
): WorldState {
  const catalog =
    extractPackCatalogFromState(state) ??
    getRegisteredPackCatalog(state.packId, state.packVersion);
  const next = (patch ? { ...state, ...patch } : { ...state }) as WorldState;
  if (catalog) {
    attachPackCatalog(next, catalog);
  }
  return next;
}

export function ensurePackCatalogAttached(state: WorldState): WorldState {
  if (!state.items || !state.events || !state.roads || !state.tracks) {
    const catalog = getRegisteredPackCatalog(state.packId, state.packVersion);
    if (catalog) {
      attachPackCatalog(state, catalog);
    }
  }
  return state;
}

/**
 * Fast WorldState cloner: deep-clones only enumerable dynamic campaign fields
 * and re-attaches the non-enumerable PackRuntimeCatalog references in O(1).
 */
export function cloneWorldState(state: WorldState): WorldState {
  const catalog =
    extractPackCatalogFromState(state) ??
    getRegisteredPackCatalog(state.packId, state.packVersion);
  const cloned = JSON.parse(JSON.stringify(state)) as WorldState;
  if (catalog) {
    attachPackCatalog(cloned, catalog);
  }
  return cloned;
}

export function getCooldownStore(state: WorldState): WorldCooldownStore {
  if (!state.cooldowns) {
    state.cooldowns = {
      dailyFlags: {},
      dailyCounters: {},
      actionDays: {},
    };
  }
  return state.cooldowns;
}

export function hasDailyFlag(state: WorldState, key: string): boolean {
  const store = state.cooldowns;
  if (store?.dailyFlags[key] === state.totalDays) return true;
  if (state.vars[key] === state.totalDays) return true;
  return false;
}

export function setDailyFlag(state: WorldState, key: string): void {
  const store = getCooldownStore(state);
  store.dailyFlags[key] = state.totalDays;
  if (key in state.vars) {
    delete state.vars[key];
  }
}

export function getDailyCounter(
  state: WorldState,
  key: string,
  legacyDayVarKey?: string,
  legacyCountVarKey?: string
): number {
  const entry = state.cooldowns?.dailyCounters[key];
  if (entry && entry.day === state.totalDays) {
    return Math.max(0, entry.count);
  }
  if (
    legacyDayVarKey &&
    legacyCountVarKey &&
    state.vars[legacyDayVarKey] === state.totalDays
  ) {
    const c = Number(state.vars[legacyCountVarKey] ?? 0);
    return Number.isFinite(c) ? Math.max(0, Math.floor(c)) : 0;
  }
  return 0;
}

export function incrementDailyCounter(
  state: WorldState,
  key: string,
  legacyDayVarKey?: string,
  legacyCountVarKey?: string
): number {
  const cur = getDailyCounter(state, key, legacyDayVarKey, legacyCountVarKey);
  const next = cur + 1;
  const store = getCooldownStore(state);
  store.dailyCounters[key] = { day: state.totalDays, count: next };
  if (legacyDayVarKey && legacyDayVarKey in state.vars) delete state.vars[legacyDayVarKey];
  if (legacyCountVarKey && legacyCountVarKey in state.vars) delete state.vars[legacyCountVarKey];
  return next;
}

export function getActionDay(state: WorldState, key: string): number | undefined {
  const typed = state.cooldowns?.actionDays[key];
  if (typeof typed === "number" && Number.isFinite(typed)) return typed;
  const legacy = state.vars[key];
  if (typeof legacy === "number" && Number.isFinite(legacy)) return legacy;
  return undefined;
}

export function setActionDay(state: WorldState, key: string, day = state.totalDays): void {
  const store = getCooldownStore(state);
  store.actionDays[key] = day;
  if (key in state.vars) {
    delete state.vars[key];
  }
}

export function pruneExpiredCooldowns(state: WorldState): void {
  const store = state.cooldowns;
  if (store) {
    for (const [k, d] of Object.entries(store.dailyFlags)) {
      if (d < state.totalDays) {
        delete store.dailyFlags[k];
      }
    }
    for (const [k, entry] of Object.entries(store.dailyCounters)) {
      if (!entry || entry.day < state.totalDays) {
        delete store.dailyCounters[k];
      }
    }
    for (const [k, d] of Object.entries(store.actionDays)) {
      if (k.startsWith("intercept_cd_")) {
        const sqId = k.slice("intercept_cd_".length);
        if (!state.squads[sqId] || state.totalDays - d >= 30) {
          delete store.actionDays[k];
        }
      } else if (k.startsWith("dip_") && state.totalDays - d >= 14) {
        delete store.actionDays[k];
      }
    }
  }

  // Garbage-collect any legacy ephemeral vars left from old sessions or scripts
  for (const k of Object.keys(state.vars)) {
    if (k.startsWith("sq_target_")) {
      const sqId = k.slice("sq_target_".length);
      if (!state.squads[sqId]) delete state.vars[k];
    } else if (k.startsWith("intercept_cd_")) {
      const sqId = k.slice("intercept_cd_".length);
      const val = state.vars[k];
      if (!state.squads[sqId] || (typeof val === "number" && state.totalDays - val >= 30)) {
        delete state.vars[k];
      }
    } else if (
      (k.startsWith("talked_day_") ||
        k.startsWith("gifted_day_") ||
        k.startsWith("duel_target_day_") ||
        k.startsWith("debate_target_day_") ||
        k.startsWith("scout_day_") ||
        k.startsWith("jailbreak_day_") ||
        k === "trained_day" ||
        k === "tavern_drink_day") &&
      typeof state.vars[k] === "number" &&
      (state.vars[k] as number) < state.totalDays
    ) {
      delete state.vars[k];
    }
  }
}

export function ensurePlayerCareerStats(state: WorldState): PlayerCareerStats {
  if (!state.playerCareerStats) {
    const elapsedYears = Math.max(0, Math.floor(state.totalDays / 360));
    const startYear =
      typeof state.vars.start_year === "number"
        ? state.vars.start_year
        : Math.max(1, state.year - elapsedYears);
    state.playerCareerStats = {
      startYear,
      battlesParticipated: Number(state.vars.major_battles ?? 0) || 0,
      battlesWon: Number(state.vars.battle_win_count ?? 0) || 0,
      duelsFought: 0,
      duelsWon: Number(state.vars.duels_won ?? 0) || 0,
      debatesWon: 0,
      caravansSettled: 0,
    };
  }
  return state.playerCareerStats;
}

export function pushSimNotice(
  state: WorldState,
  text: string,
  cue?: SimNotice["cue"]
): void {
  const trimmed = text.trim();
  if (!trimmed) return;
  if (!state.recentNotices) {
    state.recentNotices = [];
  }
  state.recentNotices.push({
    id: `ntc_${state.totalDays}_${state.recentNotices.length + 1}`,
    day: state.totalDays,
    ...(cue ? { cue } : {}),
    text: trimmed,
  });
  if (state.recentNotices.length > 12) {
    state.recentNotices = state.recentNotices.slice(-12);
  }
}

export function drainSimNotices(state: WorldState): SimNotice[] {
  if (!state.recentNotices || state.recentNotices.length === 0) return [];
  const out = state.recentNotices.slice();
  state.recentNotices = [];
  return out;
}

export function isCharacterImprisoned(state: WorldState, charId: string): boolean {
  const ch = state.characters[charId];
  if (ch?.imprisoned) return true;
  if (state.vars[`imprisoned_${charId}`] === 1) return true;
  return false;
}

export const DEFAULT_IMPRISONMENT_DAYS = 45;

/**
 * Cleans up lingering non-player map squads and active interceptions belonging
 * to a character who died or ceased roaming as an independent NPC.
 */
export function cleanupCharacterWorldPresence(
  state: WorldState,
  charId: string,
  options?: { naturalDeath?: boolean }
): void {
  if (!charId) return;
  if (!options?.naturalDeath) {
    const imperialSeat = Object.values(state.locations).find((l) =>
      l.tags.includes("imperial_capital")
    );
    const seatOrg = imperialSeat?.ownerOrgId
      ? state.organizations[imperialSeat.ownerOrgId]
      : undefined;
    if (seatOrg && seatOrg.track === "court" && seatOrg.leaderId === charId) {
      state.flags.imperial_tyrant_slain = true;
    }
  }
  for (const [sqId, sq] of Object.entries(state.squads)) {
    if (sqId !== state.playerSquadId && sq.ownerCharId === charId) {
      if (state.pendingInterception?.targetSquadId === sqId) {
        state.pendingInterception = null;
      }
      delete state.squads[sqId];
    }
  }
  if (state.pendingInterception?.targetCharId === charId) {
    state.pendingInterception = null;
  }
  if (state.activeMissions && state.activeMissions[charId]) {
    delete state.activeMissions[charId];
  }
}

export function setCharacterImprisoned(
  state: WorldState,
  charId: string,
  imprisoned: boolean,
  durationDays = DEFAULT_IMPRISONMENT_DAYS
): void {
  const ch = state.characters[charId];
  if (ch) {
    if (imprisoned) {
      ch.imprisoned = true;
      ch.imprisonedUntilDay = state.totalDays + Math.max(1, Math.round(durationDays));
      if (charId === state.playerCharId) {
        const pSquad = state.squads[state.playerSquadId];
        const loc = state.locations[ch.locationId];
        if (pSquad) {
          pSquad.path = [ch.locationId];
          pSquad.edgeIndex = 0;
          pSquad.edgeProgress = 0;
          pSquad.destinationId = ch.locationId;
          if (loc) {
            pSquad.pos = { x: loc.x, y: loc.y };
          }
        }
      } else {
        for (const [sqId, sq] of Object.entries(state.squads)) {
          if (sqId !== state.playerSquadId && sq.ownerCharId === charId) {
            delete state.squads[sqId];
          }
        }
      }
    } else {
      delete ch.imprisoned;
      delete ch.imprisonedUntilDay;
    }
  }
  delete state.vars[`imprisoned_${charId}`];
}

export function getCharacterJailbreakBonus(state: WorldState, charId: string): number {
  const ch = state.characters[charId];
  if (typeof ch?.jailbreakBonus === "number") return ch.jailbreakBonus;
  const legacy = Number(state.vars[`jailbreak_bonus_${charId}`] ?? 0);
  return Number.isFinite(legacy) ? legacy : 0;
}

export function incrementCharacterJailbreakBonus(state: WorldState, charId: string): number {
  const next = getCharacterJailbreakBonus(state, charId) + 1;
  const ch = state.characters[charId];
  if (ch) {
    ch.jailbreakBonus = next;
  }
  delete state.vars[`jailbreak_bonus_${charId}`];
  return next;
}

export function getCharacterIntimidationBonus(state: WorldState, charId: string): number {
  const ch = state.characters[charId];
  if (typeof ch?.intimidationBonus === "number" && ch.intimidationBonus > 0) {
    return ch.intimidationBonus;
  }
  const legacy = Number(state.vars[`intimidation_bonus_${charId}`] ?? 0);
  return Number.isFinite(legacy) ? Math.max(0, legacy) : 0;
}

export function addCharacterIntimidationBonus(
  state: WorldState,
  charId: string,
  delta: number
): number {
  const next = Math.max(0, getCharacterIntimidationBonus(state, charId) + delta);
  const ch = state.characters[charId];
  if (ch) {
    ch.intimidationBonus = next;
  }
  delete state.vars[`intimidation_bonus_${charId}`];
  return next;
}

export function doesCharacterFear(
  state: WorldState,
  targetCharId: string,
  fearedCharId: string
): boolean {
  const target = state.characters[targetCharId];
  if (target?.fearedCharIds?.includes(fearedCharId)) return true;
  if (state.vars[`feared_${targetCharId}_${fearedCharId}`] === 1) return true;
  return false;
}

export function markCharacterFeared(
  state: WorldState,
  targetCharId: string,
  fearedCharId: string
): void {
  const target = state.characters[targetCharId];
  if (target) {
    target.fearedCharIds = target.fearedCharIds ?? [];
    if (!target.fearedCharIds.includes(fearedCharId)) {
      target.fearedCharIds.push(fearedCharId);
    }
  }
  delete state.vars[`feared_${targetCharId}_${fearedCharId}`];
}

export function nextMonotonicMemoryId(state: WorldState): string {
  const currentMax = state.nextMemoryId ?? state.memoryGraph.length;
  const next = currentMax + 1;
  state.nextMemoryId = next;
  return `mem_${state.totalDays}_${next}`;
}

function isSafeRecordKey(id: string): boolean {
  return Boolean(id) && id !== "__proto__" && id !== "constructor" && id !== "prototype";
}

/**
 * Rebuilds a scalar dictionary (`state.vars` / `state.flags`) from untrusted save/mod JSON:
 * drops `__proto__` / `constructor` / `prototype` keys and any value not matching `isAllowed`.
 */
function sanitizeScalarRecord<T>(
  input: unknown,
  isAllowed: (v: unknown) => v is T
): Record<string, T> {
  const out: Record<string, T> = {};
  if (typeof input !== "object" || input === null || Array.isArray(input)) return out;
  for (const key of Object.keys(input)) {
    if (!isSafeRecordKey(key)) continue;
    const val = (input as Record<string, unknown>)[key];
    if (isAllowed(val)) out[key] = val;
  }
  return out;
}

function isVarValue(v: unknown): v is string | number | boolean {
  return (
    typeof v === "string" ||
    typeof v === "boolean" ||
    (typeof v === "number" && Number.isFinite(v))
  );
}

function isFlagValue(v: unknown): v is boolean {
  return typeof v === "boolean";
}

/**
 * Prototype-pollution guard for migrated / deserialized saves: rebuilds `state.vars` and
 * `state.flags` without dangerous keys or non-scalar values.
 */
export function sanitizeVarsAndFlags(state: WorldState): void {
  state.vars = sanitizeScalarRecord(state.vars, isVarValue) as WorldState["vars"];
  state.flags = sanitizeScalarRecord(state.flags, isFlagValue) as WorldState["flags"];
}

function getOwnCharacter(
  state: WorldState,
  charId: string
): WorldState["characters"][string] | undefined {
  if (!isSafeRecordKey(charId)) return undefined;
  return Object.prototype.hasOwnProperty.call(state.characters, charId)
    ? state.characters[charId]
    : undefined;
}

/**
 * Migrates v1 stringly-typed `state.vars` entries into v2 typed WorldState & Character fields.
 */
export function migrateLegacyVarsIntoTypedFields(state: WorldState): void {
  sanitizeVarsAndFlags(state);
  state.councilSessions = state.councilSessions ?? {};
  state.activeMissions = state.activeMissions ?? {};
  state.debateScoutCache = state.debateScoutCache ?? {};
  getCooldownStore(state);
  ensurePlayerCareerStats(state);
  state.recentNotices = state.recentNotices ?? [];
  if (typeof state.nextMemoryId !== "number") {
    state.nextMemoryId = state.memoryGraph.length;
  }

  // v0.35.0 & v0.42.0 optional WorldState / Location / PendingBattle defaults (lazy backfill after checksum)
  ensureV035StateDefaults(state);
  ensureV042StateDefaults(state);

  for (const [key, val] of Object.entries(state.vars)) {
    if (!isSafeRecordKey(key)) {
      continue;
    }
    if (key.startsWith("merit_")) {
      const charId = key.slice("merit_".length);
      const ch = getOwnCharacter(state, charId);
      if (ch && typeof val === "number" && Number.isFinite(val)) {
        ch.merit = Math.max(0, Math.round(val));
      }
      delete state.vars[key];
    } else if (key.startsWith("council_session_") && typeof val === "string") {
      const orgId = key.slice("council_session_".length);
      if (isSafeRecordKey(orgId)) {
        try {
          const parsed = JSON.parse(val) as CouncilSession;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && parsed.orgId) {
            state.councilSessions[orgId] = parsed;
          }
        } catch {
          // Ignore malformed legacy session string
        }
      }
      delete state.vars[key];
    } else if (key.startsWith("active_mission_") && typeof val === "string") {
      const charId = key.slice("active_mission_".length);
      if (isSafeRecordKey(charId)) {
        try {
          const parsed = JSON.parse(val) as CouncilMission;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && parsed.id) {
            state.activeMissions[charId] = parsed;
          }
        } catch {
          // Ignore malformed legacy mission string
        }
      }
      delete state.vars[key];
    } else if (key.startsWith("debate_scout_") && typeof val === "string") {
      const charId = key.slice("debate_scout_".length);
      if (isSafeRecordKey(charId)) {
        try {
          const parsed = JSON.parse(val) as DebateLeverage[];
          if (Array.isArray(parsed)) {
            const ch = getOwnCharacter(state, charId);
            state.debateScoutCache[charId] = {
              leverages: parsed,
              updatedDay: state.totalDays,
              affinitySnapshot: ch?.affinityToPlayer ?? 0,
              memoryEdgeCount: state.memoryGraph.length,
            };
          }
        } catch {
          // Ignore malformed legacy scout cache
        }
      }
      delete state.vars[key];
    } else if (key.startsWith("imprisoned_")) {
      const charId = key.slice("imprisoned_".length);
      if (val === 1 && getOwnCharacter(state, charId)) {
        setCharacterImprisoned(state, charId, true);
      } else {
        delete state.vars[key];
      }
    } else if (key.startsWith("jailbreak_bonus_")) {
      const charId = key.slice("jailbreak_bonus_".length);
      const ch = getOwnCharacter(state, charId);
      if (ch && typeof val === "number" && Number.isFinite(val)) {
        ch.jailbreakBonus = Math.max(0, Math.round(val));
      }
      delete state.vars[key];
    } else if (key.startsWith("intimidation_bonus_")) {
      const charId = key.slice("intimidation_bonus_".length);
      const ch = getOwnCharacter(state, charId);
      if (ch && typeof val === "number" && Number.isFinite(val)) {
        ch.intimidationBonus = Math.max(0, Math.round(val));
      }
      delete state.vars[key];
    } else if (key.startsWith("feared_")) {
      const rest = key.slice("feared_".length);
      for (const chId of Object.keys(state.characters)) {
        if (!isSafeRecordKey(chId)) continue;
        if (rest.startsWith(`${chId}_`)) {
          const fearedId = rest.slice(chId.length + 1);
          if (val === 1 && isSafeRecordKey(fearedId)) {
            markCharacterFeared(state, chId, fearedId);
          }
          break;
        }
      }
      delete state.vars[key];
    } else if (
      (key.startsWith("dip_") || key.startsWith("intercept_cd_") || key === "last_apprentice_day") &&
      typeof val === "number"
    ) {
      setActionDay(state, key, val);
    } else if (
      (key.startsWith("talked_day_") ||
        key.startsWith("gifted_day_") ||
        key.startsWith("duel_target_day_") ||
        key.startsWith("debate_target_day_") ||
        key.startsWith("scout_day_") ||
        key.startsWith("jailbreak_day_") ||
        key === "trained_day" ||
        key === "tavern_drink_day") &&
      typeof val === "number"
    ) {
      if (val === state.totalDays) {
        setDailyFlag(state, key);
      } else {
        delete state.vars[key];
      }
    }
  }

  pruneExpiredCooldowns(state);
}
