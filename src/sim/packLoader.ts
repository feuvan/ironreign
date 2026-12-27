// Manifest-driven pack/mod loader, shuffled_chaos shuffler, and custom character injector.
// Zero imports from React, DOM, Canvas, WebGL, Audio, or MyGo IPC.
// Zero hardcoded character, city, sect, or scenario IDs.

import { getLocale, normalizeLocale, t, type AppLocale } from "../i18n/core";
import { formatSurnameSeal } from "../i18n/surnames";
import { splitChineseName } from "./honorifics";
import {
  SchemaValidationException,
  validateCustomCharacterInput,
  validatePackBundle,
} from "./interpreter/schema";
import { defaultNarrativeProvider } from "./narrative";
import { DeterministicRNG } from "./rng";
import {
  attachPackCatalog,
  cloneWorldState,
  registerPackCatalog,
} from "./stateStore";
import type {
  Character,
  CustomCharacterInput,
  EventScript,
  Location,
  Organization,
  PackBundle,
  PackLocaleOverlay,
  PackRuntimeCatalog,
  Season,
  SettlementKind,
  Squad,
  TrackDefinition,
  TrackId,
  TroopType,
  TroopTypeDef,
  WorldState,
} from "./types";

export { cloneWorldState };

export interface NewWorldOptions {
  scenarioId?: string;
  seed?: number;
  playerCharId?: string;
  customCharacter?: CustomCharacterInput;
  customCharacters?: CustomCharacterInput[];
  locale?: AppLocale;
}

function deepClone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

/** Keys that must never be merged from untrusted mod JSON (prototype-pollution guard). */
const DANGEROUS_OBJECT_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

export function isDangerousObjectKey(key: string): boolean {
  return DANGEROUS_OBJECT_KEYS.has(key);
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v) as unknown;
  return proto === Object.prototype || proto === null;
}

function makeSafeRecord<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

/** Sanitizes a flat `Record<string, string>` overlay map (drops dangerous keys and non-string values). */
function sanitizeStringMap(input: unknown): Record<string, string> | undefined {
  if (!isPlainRecord(input)) return undefined;
  const out = makeSafeRecord<string>();
  for (const [k, v] of Object.entries(input)) {
    if (isDangerousObjectKey(k) || typeof v !== "string") continue;
    out[k] = v;
  }
  return out;
}

/** Sanitizes an `id -> { field: string | string[] }` overlay map. */
function sanitizeEntityMap(
  input: unknown,
  stringFields: readonly string[],
  stringArrayFields: readonly string[] = []
): Record<string, Record<string, string | string[]>> | undefined {
  if (!isPlainRecord(input)) return undefined;
  const out = makeSafeRecord<Record<string, string | string[]>>();
  for (const [id, entry] of Object.entries(input)) {
    if (isDangerousObjectKey(id) || !isPlainRecord(entry)) continue;
    const clean = makeSafeRecord<string | string[]>();
    for (const field of stringFields) {
      const v = entry[field];
      if (typeof v === "string") clean[field] = v;
    }
    for (const field of stringArrayFields) {
      const v = entry[field];
      if (Array.isArray(v) && v.every((x) => typeof x === "string")) {
        clean[field] = (v as string[]).slice();
      }
    }
    out[id] = clean;
  }
  return out;
}

/**
 * Validates and sanitizes an untrusted pack/mod `i18n/<locale>.json` overlay:
 * strips `__proto__` / `constructor` / `prototype` keys at every level, keeps only known sections,
 * and coerces every sub-map into a null-prototype plain object of strings.
 */
export function sanitizePackLocaleOverlay(input: unknown): PackLocaleOverlay | null {
  if (!isPlainRecord(input)) return null;
  const out: PackLocaleOverlay = {};

  if (isPlainRecord(input.manifest)) {
    const m = input.manifest;
    const manifest: NonNullable<PackLocaleOverlay["manifest"]> = {};
    if (typeof m.name === "string") manifest.name = m.name;
    if (typeof m.description === "string") manifest.description = m.description;
    const scenarios = sanitizeEntityMap(m.scenarios, ["name", "subtitle", "description"]);
    if (scenarios) {
      manifest.scenarios = scenarios as NonNullable<typeof manifest.scenarios>;
    }
    out.manifest = manifest;
  }

  const nameDesc = ["name", "description"] as const;
  const assignEntity = <K extends keyof PackLocaleOverlay>(
    key: K,
    fields: readonly string[],
    arrayFields: readonly string[] = []
  ) => {
    const sanitized = sanitizeEntityMap(input[key as string], fields, arrayFields);
    if (sanitized) out[key] = sanitized as unknown as PackLocaleOverlay[K];
  };
  assignEntity("regions", nameDesc);
  assignEntity("locations", nameDesc);
  assignEntity("tracks", nameDesc, ["rankTitles"]);
  assignEntity("crossTrackRules", nameDesc);
  assignEntity("organizations", [...nameDesc, "bannerSymbol"]);
  assignEntity("characters", ["name", "courtesyName", "title", "bio"]);
  assignEntity("items", nameDesc);
  assignEntity("innerArts", nameDesc);
  assignEntity("martialCards", nameDesc);
  assignEntity("troopTypes", nameDesc);
  assignEntity("stratagems", nameDesc);
  assignEntity("traits", nameDesc);
  assignEntity("events", ["title"]);

  const eventPrompts = sanitizeStringMap(input.eventPrompts);
  if (eventPrompts) out.eventPrompts = eventPrompts;
  const eventStakes = sanitizeStringMap(input.eventStakes);
  if (eventStakes) out.eventStakes = eventStakes;
  const memoryDetails = sanitizeStringMap(input.memoryDetails);
  if (memoryDetails) out.memoryDetails = memoryDetails;
  const narrative = sanitizeStringMap(input.narrative);
  if (narrative) out.narrative = narrative;

  return out;
}

export function resolveSeasonForMonth(
  month: number,
  seasonalParams: WorldState["seasonalParams"]
): Season {
  if (seasonalParams.spring.months.includes(month)) return "spring";
  if (seasonalParams.summer.months.includes(month)) return "summer";
  if (seasonalParams.autumn.months.includes(month)) return "autumn";
  return "winter";
}

export function buildPackBundleFromRawFiles(
  rawFiles: Record<string, string>
): PackBundle {
  const parseJson = (path: string): unknown => {
    const raw = rawFiles[path];
    if (raw === undefined) {
      throw new SchemaValidationException(`Missing required pack file "${path}"`, [
        { path, message: "file not found" },
      ]);
    }
    try {
      return JSON.parse(raw) as unknown;
    } catch (err) {
      throw new SchemaValidationException(`Invalid JSON in "${path}"`, [
        { path, message: err instanceof Error ? err.message : String(err) },
      ]);
    }
  };

  const manifest = parseJson("manifest.json") as {
    eventFiles?: string[];
    narrativeFile?: string;
  };
  const narrativePath = manifest.narrativeFile ?? "narrative.json";
  const eventFilesObj: Record<string, unknown> = {};
  if (Array.isArray(manifest.eventFiles)) {
    for (const ef of manifest.eventFiles) {
      eventFilesObj[ef] = parseJson(ef);
    }
  }

  const candidate = {
    manifest,
    geography: parseJson("geography.json"),
    organizations: parseJson("organizations.json"),
    roster: parseJson("roster.json"),
    martialWar: parseJson("martial_war.json"),
    narrative:
      rawFiles[narrativePath] !== undefined
        ? parseJson(narrativePath)
        : { templates: {} },
    eventFiles: eventFilesObj,
  };

  const result = validatePackBundle(candidate);
  if (!result.ok || !result.data) {
    throw new SchemaValidationException("Pack bundle failed schema validation", result.errors);
  }

  // Optional zero-hardcode pack localization overlays under i18n/<locale>.json
  const locales: Record<string, PackLocaleOverlay> = {};
  for (const [relPath, rawText] of Object.entries(rawFiles)) {
    const match = /^i18n\/([A-Za-z0-9_-]+)\.json$/.exec(relPath);
    if (!match || !match[1]) continue;
    try {
      const parsed = JSON.parse(rawText, (key: string, value: unknown) =>
        isDangerousObjectKey(key) ? undefined : value
      ) as unknown;
      const sanitized = sanitizePackLocaleOverlay(parsed);
      const localeKey = match[1];
      if (sanitized && !isDangerousObjectKey(localeKey)) {
        locales[localeKey] = sanitized;
      }
    } catch (err) {
      throw new SchemaValidationException(`Invalid locale JSON in "${relPath}"`, [
        { path: relPath, message: err instanceof Error ? err.message : String(err) },
      ]);
    }
  }
  if (Object.keys(locales).length > 0) {
    result.data.locales = locales;
  }
  return result.data;
}

function localizeStatementsInPlace(
  stmts: unknown,
  eventPrompts?: Record<string, string>,
  eventStakes?: Record<string, string>
): void {
  if (!Array.isArray(stmts)) return;
  for (const raw of stmts) {
    if (!raw || typeof raw !== "object") continue;
    const stmt = raw as Record<string, unknown>;
    if (typeof stmt.prompt === "string" && eventPrompts?.[stmt.prompt]) {
      stmt.prompt = eventPrompts[stmt.prompt];
    }
    if (typeof stmt.stakes === "string" && eventStakes?.[stmt.stakes]) {
      stmt.stakes = eventStakes[stmt.stakes];
    }
    if (Array.isArray(stmt.then)) {
      localizeStatementsInPlace(stmt.then, eventPrompts, eventStakes);
    }
    if (Array.isArray(stmt.else)) {
      localizeStatementsInPlace(stmt.else, eventPrompts, eventStakes);
    }
    if (Array.isArray(stmt.onWin)) {
      localizeStatementsInPlace(stmt.onWin, eventPrompts, eventStakes);
    }
    if (Array.isArray(stmt.onLose)) {
      localizeStatementsInPlace(stmt.onLose, eventPrompts, eventStakes);
    }
    if (Array.isArray(stmt.options)) {
      for (const opt of stmt.options) {
        if (opt && typeof opt === "object") {
          localizeStatementsInPlace(
            (opt as Record<string, unknown>).effects,
            eventPrompts,
            eventStakes
          );
        }
      }
    }
  }
}

/**
 * Returns a localized copy of a PackBundle for the requested AppLocale.
 * Falls back gracefully to the pack's base (zh-CN) text for any omitted keys.
 */
export function localizePackBundle(
  baseBundle: PackBundle,
  localeInput: string | AppLocale = getLocale()
): PackBundle {
  const locale = normalizeLocale(localeInput);
  const overlay = baseBundle.locales?.[locale];
  if (!overlay) return baseBundle;

  const localized = deepClone(baseBundle);

  if (overlay.manifest) {
    if (overlay.manifest.name) localized.manifest.name = overlay.manifest.name;
    if (overlay.manifest.description) localized.manifest.description = overlay.manifest.description;
    if (overlay.manifest.scenarios) {
      for (const sc of localized.manifest.scenarios) {
        const scOv = overlay.manifest.scenarios[sc.id];
        if (!scOv) continue;
        if (scOv.name) sc.name = scOv.name;
        if (scOv.subtitle !== undefined) sc.subtitle = scOv.subtitle;
        if (scOv.description) sc.description = scOv.description;
      }
    }
  }

  if (overlay.regions) {
    for (const r of localized.geography.regions) {
      const ov = overlay.regions[r.id];
      if (!ov) continue;
      if (ov.name) r.name = ov.name;
      if (ov.description) r.description = ov.description;
    }
  }

  if (overlay.locations) {
    for (const l of localized.geography.locations) {
      const ov = overlay.locations[l.id];
      if (!ov) continue;
      if (ov.name) l.name = ov.name;
      if (ov.description) l.description = ov.description;
    }
  }

  if (overlay.tracks) {
    for (const tr of localized.organizations.tracks) {
      const ov = overlay.tracks[tr.id];
      if (!ov) continue;
      if (ov.name) tr.name = ov.name;
      if (ov.description) tr.description = ov.description;
      if (Array.isArray(ov.rankTitles) && ov.rankTitles.length === tr.ranks.length) {
        tr.ranks = tr.ranks.map((rk, i) => ({
          ...rk,
          title: ov.rankTitles?.[i] ?? rk.title,
        }));
      }
    }
  }

  const crossTrackNameMap = new Map<string, string>();
  if (overlay.crossTrackRules) {
    for (const rule of localized.organizations.crossTrackRules) {
      const baseName = rule.name;
      const ov = overlay.crossTrackRules[rule.id];
      if (!ov) continue;
      if (ov.name) {
        rule.name = ov.name;
        crossTrackNameMap.set(baseName, ov.name);
      }
      if (ov.description) rule.description = ov.description;
    }
  }

  if (overlay.organizations) {
    for (const o of localized.organizations.organizations) {
      const ov = overlay.organizations[o.id];
      if (!ov) continue;
      if (ov.name) o.name = ov.name;
      if (ov.description) o.description = ov.description;
      if (ov.bannerSymbol) o.bannerSymbol = ov.bannerSymbol;
    }
  }

  for (const c of localized.roster.characters) {
    const ov = overlay.characters?.[c.id];
    if (ov) {
      if (ov.name) c.name = ov.name;
      if (ov.courtesyName !== undefined) c.courtesyName = ov.courtesyName;
      if (ov.title !== undefined) c.title = ov.title;
      if (ov.bio) c.bio = ov.bio;
    }
    if (c.concurrentTitles && crossTrackNameMap.size > 0) {
      for (const ct of c.concurrentTitles) {
        const mapped = crossTrackNameMap.get(ct.titleName);
        if (mapped) ct.titleName = mapped;
      }
    }
  }

  if (overlay.memoryDetails && Array.isArray(localized.roster.initialMemoryEdges)) {
    for (const edge of localized.roster.initialMemoryEdges) {
      const detail = edge.params?.detail;
      if (typeof detail === "string" && overlay.memoryDetails[detail]) {
        edge.params = { ...edge.params, detail: overlay.memoryDetails[detail] };
      }
    }
  }

  if (overlay.items) {
    for (const it of localized.martialWar.items) {
      const ov = overlay.items[it.id];
      if (!ov) continue;
      if (ov.name) it.name = ov.name;
      if (ov.description) it.description = ov.description;
    }
  }

  if (overlay.innerArts) {
    for (const ia of localized.martialWar.innerArts) {
      const ov = overlay.innerArts[ia.id];
      if (!ov) continue;
      if (ov.name) ia.name = ov.name;
      if (ov.description) ia.description = ov.description;
    }
  }

  if (overlay.martialCards) {
    for (const mc of localized.martialWar.martialCards) {
      const ov = overlay.martialCards[mc.id];
      if (!ov) continue;
      if (ov.name) mc.name = ov.name;
      if (ov.description) mc.description = ov.description;
    }
  }

  if (overlay.troopTypes) {
    for (const tt of localized.martialWar.troopTypes) {
      const ov = overlay.troopTypes[tt.id];
      if (!ov) continue;
      if (ov.name) tt.name = ov.name;
      if (ov.description) tt.description = ov.description;
    }
  }

  if (overlay.stratagems) {
    for (const st of localized.martialWar.stratagems) {
      const ov = overlay.stratagems[st.id];
      if (!ov) continue;
      if (ov.name) st.name = ov.name;
      if (ov.description) st.description = ov.description;
    }
  }

  if (overlay.traits) {
    for (const tr of localized.martialWar.traits) {
      const ov = overlay.traits[tr.id];
      if (!ov) continue;
      if (ov.name) tr.name = ov.name;
      if (ov.description) tr.description = ov.description;
    }
  }

  if (overlay.events || overlay.eventPrompts || overlay.eventStakes) {
    for (const file of Object.values(localized.eventFiles)) {
      for (const ev of file.events) {
        const ov = overlay.events?.[ev.id];
        if (ov?.title) ev.title = ov.title;
        if (overlay.eventPrompts || overlay.eventStakes) {
          localizeStatementsInPlace(ev.steps, overlay.eventPrompts, overlay.eventStakes);
        }
      }
    }
  }

  if (overlay.narrative) {
    for (const [k, v] of Object.entries(overlay.narrative)) {
      if (typeof v === "string" && v.length > 0) {
        localized.narrative.templates[k] = v;
      }
    }
  }

  return localized;
}

export function buildPackCatalogFromBundle(localized: PackBundle): PackRuntimeCatalog {
  const regions: WorldState["regions"] = {};
  for (const r of localized.geography.regions) regions[r.id] = deepClone(r);

  const tracks = {} as Record<TrackId, TrackDefinition>;
  for (const tr of localized.organizations.tracks) tracks[tr.id] = deepClone(tr);

  const items: WorldState["items"] = {};
  for (const it of localized.martialWar.items) items[it.id] = deepClone(it);

  const innerArts: WorldState["innerArts"] = {};
  for (const ia of localized.martialWar.innerArts) innerArts[ia.id] = deepClone(ia);

  const martialCards: WorldState["martialCards"] = {};
  for (const mc of localized.martialWar.martialCards) martialCards[mc.id] = deepClone(mc);

  const troopTypes = {} as Record<TroopType, TroopTypeDef>;
  for (const tt of localized.martialWar.troopTypes) troopTypes[tt.id] = deepClone(tt);

  const stratagems: WorldState["stratagems"] = {};
  for (const st of localized.martialWar.stratagems) stratagems[st.id] = deepClone(st);

  const traits: WorldState["traits"] = {};
  for (const tr of localized.martialWar.traits) traits[tr.id] = deepClone(tr);

  const events: EventScript[] = [];
  for (const filePath of localized.manifest.eventFiles) {
    const fileData = localized.eventFiles[filePath];
    if (fileData) {
      events.push(...deepClone(fileData.events));
    }
  }

  const locationSettlementKinds: Record<string, SettlementKind> = {};
  for (const loc of localized.geography.locations) {
    if (loc.settlementKind) {
      locationSettlementKinds[loc.id] = loc.settlementKind;
    }
  }

  return {
    regions,
    roads: deepClone(localized.geography.roads),
    trails: deepClone(localized.geography.trails),
    tracks,
    crossTrackRules: deepClone(localized.organizations.crossTrackRules),
    items,
    innerArts,
    martialCards,
    troopTypes,
    stratagems,
    traits,
    events,
    narrativeTemplates: { ...localized.narrative.templates },
    ...(localized.roster.compoundSurnames && localized.roster.compoundSurnames.length > 0
      ? { compoundSurnames: localized.roster.compoundSurnames.slice() }
      : {}),
    ...(Object.keys(locationSettlementKinds).length > 0
      ? { locationSettlementKinds }
      : {}),
  };
}

export function registerPackBundle(
  baseBundle: PackBundle,
  localeInput: string | AppLocale = getLocale()
): PackRuntimeCatalog {
  const locale = normalizeLocale(localeInput);
  const localized = localizePackBundle(baseBundle, locale);
  const catalog = buildPackCatalogFromBundle(localized);
  registerPackCatalog(localized.manifest.id, localized.manifest.version, locale, catalog);
  return catalog;
}

/**
 * Updates all pack-defined text fields inside an active WorldState when switching languages live,
 * while preserving dynamic campaign progress and player-created custom character names/bios.
 */
export function applyPackLocaleToWorldState(
  state: WorldState,
  baseBundle: PackBundle,
  localeInput: string | AppLocale = getLocale()
): void {
  const targetLocale = normalizeLocale(localeInput);
  const localized = localizePackBundle(baseBundle, targetLocale);
  const catalog = buildPackCatalogFromBundle(localized);
  registerPackCatalog(localized.manifest.id, localized.manifest.version, targetLocale, catalog);
  attachPackCatalog(state, catalog);

  for (const l of localized.geography.locations) {
    const target = state.locations[l.id];
    if (target) {
      target.name = l.name;
      target.description = l.description;
      if (l.settlementKind && !target.settlementKind) {
        target.settlementKind = l.settlementKind;
      }
    }
  }

  // Build reverse maps across all known locales so mid-game switching works bidirectionally
  const crossTitleToTarget = new Map<string, string>();
  for (const baseRule of baseBundle.organizations.crossTrackRules) {
    const targetRule = localized.organizations.crossTrackRules.find((r) => r.id === baseRule.id);
    if (!targetRule) continue;
    crossTitleToTarget.set(baseRule.name, targetRule.name);
    if (baseBundle.locales) {
      for (const locOv of Object.values(baseBundle.locales)) {
        const alias = locOv.crossTrackRules?.[baseRule.id]?.name;
        if (alias) crossTitleToTarget.set(alias, targetRule.name);
      }
    }
  }

  const memDetailToTarget = new Map<string, string>();
  const targetOverlay = baseBundle.locales?.[targetLocale];
  if (Array.isArray(baseBundle.roster.initialMemoryEdges)) {
    for (const edge of baseBundle.roster.initialMemoryEdges) {
      const baseDetail = edge.params?.detail;
      if (typeof baseDetail !== "string") continue;
      const targetDetail = targetOverlay?.memoryDetails?.[baseDetail] ?? baseDetail;
      memDetailToTarget.set(baseDetail, targetDetail);
      if (baseBundle.locales) {
        for (const locOv of Object.values(baseBundle.locales)) {
          const alias = locOv.memoryDetails?.[baseDetail];
          if (alias) memDetailToTarget.set(alias, targetDetail);
        }
      }
    }
  }

  const isShuffledScenario =
    baseBundle.manifest.scenarios.find((s) => s.id === state.scenarioId)?.mode === "shuffled";

  for (const o of localized.organizations.organizations) {
    const target = state.organizations[o.id];
    if (target) {
      target.name = o.name;
      target.description = o.description;
      // Shuffled banners are re-derived from the (re-localized) leader name below
      if (!isShuffledScenario && o.bannerSymbol) {
        target.bannerSymbol = o.bannerSymbol;
      }
    }
  }

  const rosterCharIds = new Set(localized.roster.characters.map((c) => c.id));
  for (const c of localized.roster.characters) {
    const target = state.characters[c.id];
    if (target) {
      target.name = c.name;
      if (c.courtesyName !== undefined) target.courtesyName = c.courtesyName;
      if (isShuffledScenario) {
        const org = target.orgId ? state.organizations[target.orgId] : undefined;
        const rankTitle = resolveTrackRankTitle(state, org?.track ?? target.track, target.rank);
        if (rankTitle) target.title = rankTitle;
      } else if (c.title !== undefined) {
        target.title = c.title;
      }
      target.bio = c.bio;
    }
  }

  const proceduralRenamedIds = new Set<string>();
  for (const ch of Object.values(state.characters)) {
    if (rosterCharIds.has(ch.id) || !ch.generatedNameIndices) continue;
    const resolved = resolveProceduralNpcName(ch.generatedNameIndices, targetLocale);
    if (resolved.name) {
      ch.name = resolved.name;
      if (resolved.surname) ch.surname = resolved.surname;
      proceduralRenamedIds.add(ch.id);
    }
  }

  for (const org of Object.values(state.organizations)) {
    if (!isShuffledScenario && !(org.leaderId && proceduralRenamedIds.has(org.leaderId))) {
      continue;
    }
    const leader = org.leaderId ? state.characters[org.leaderId] : undefined;
    const symbol = deriveLeaderBannerSymbol(state, leader);
    if (symbol) org.bannerSymbol = symbol;
  }

  if (crossTitleToTarget.size > 0) {
    for (const ch of Object.values(state.characters)) {
      if (!ch.concurrentTitles) continue;
      for (const ct of ch.concurrentTitles) {
        const mapped = crossTitleToTarget.get(ct.titleName);
        if (mapped) ct.titleName = mapped;
      }
    }
  }

  if (memDetailToTarget.size > 0) {
    for (const edge of state.memoryGraph) {
      const detail = edge.params?.detail;
      if (typeof detail === "string") {
        const mapped = memDetailToTarget.get(detail);
        if (mapped) {
          edge.params = { ...edge.params, detail: mapped };
        }
      }
    }
  }

  // Build bidirectional reverse maps for inline event prompts & debate stakes
  const basePrompts = new Set<string>();
  const baseStakes = new Set<string>();
  const collectStmtStrings = (stmts: unknown) => {
    if (!Array.isArray(stmts)) return;
    for (const raw of stmts) {
      if (!raw || typeof raw !== "object") continue;
      const st = raw as Record<string, unknown>;
      if (typeof st.prompt === "string") basePrompts.add(st.prompt);
      if (typeof st.stakes === "string") baseStakes.add(st.stakes);
      collectStmtStrings(st.then);
      collectStmtStrings(st.else);
      collectStmtStrings(st.onWin);
      collectStmtStrings(st.onLose);
      if (Array.isArray(st.options)) {
        for (const opt of st.options) {
          if (opt && typeof opt === "object") {
            collectStmtStrings((opt as Record<string, unknown>).effects);
          }
        }
      }
    }
  };
  for (const file of Object.values(baseBundle.eventFiles)) {
    for (const ev of file.events) {
      collectStmtStrings(ev.steps);
    }
  }

  const promptToTarget = new Map<string, string>();
  for (const bp of basePrompts) {
    const tp = targetOverlay?.eventPrompts?.[bp] ?? bp;
    promptToTarget.set(bp, tp);
    if (baseBundle.locales) {
      for (const locOv of Object.values(baseBundle.locales)) {
        const alias = locOv.eventPrompts?.[bp];
        if (alias) promptToTarget.set(alias, tp);
      }
    }
  }

  const stakeToTarget = new Map<string, string>();
  for (const bs of baseStakes) {
    const ts = targetOverlay?.eventStakes?.[bs] ?? bs;
    stakeToTarget.set(bs, ts);
    if (baseBundle.locales) {
      for (const locOv of Object.values(baseBundle.locales)) {
        const alias = locOv.eventStakes?.[bs];
        if (alias) stakeToTarget.set(alias, ts);
      }
    }
  }

  // Re-localize active pendingEvent (title, prompt, choices, dialogue lines)
  if (state.pendingEvent) {
    const pending = state.pendingEvent;
    const localizedEvt =
      catalog.events.find((e) => e.id === pending.eventId) ??
      state.events.find((e) => e.id === pending.eventId);
    if (localizedEvt) {
      pending.title = localizedEvt.title;
    }
    const renderBindings: Record<string, string | number> = {
      season: t(`sim:narrative.season.${state.season}`, { lng: targetLocale }),
    };
    for (const [k, v] of Object.entries(pending.scopeBindings)) {
      renderBindings[k] =
        state.characters[v]?.name ??
        state.locations[v]?.name ??
        state.organizations[v]?.name ??
        v;
    }
    if (pending.promptText) {
      const mappedPrompt = promptToTarget.get(pending.promptText);
      if (mappedPrompt) pending.promptText = mappedPrompt;
    }
    const choiceStmt =
      pending.activeBranch && pending.branchStepIndex !== undefined
        ? pending.activeBranch[pending.branchStepIndex]
        : localizedEvt?.steps[pending.stepIndex];
    if (choiceStmt && choiceStmt.op === "choice") {
      if (choiceStmt.promptKey && state.narrativeTemplates[choiceStmt.promptKey] !== undefined) {
        pending.promptText = defaultNarrativeProvider.renderDialogue(
          choiceStmt.promptKey,
          renderBindings,
          { state }
        );
      } else if (choiceStmt.prompt) {
        pending.promptText = promptToTarget.get(choiceStmt.prompt) ?? choiceStmt.prompt;
      }
    }
    for (const chOpt of pending.choices) {
      if (chOpt.textKey && state.narrativeTemplates[chOpt.textKey] !== undefined) {
        chOpt.resolvedText = defaultNarrativeProvider.renderDialogue(
          chOpt.textKey,
          renderBindings,
          { state }
        );
      }
    }
    if (!pending.activeBranch && localizedEvt) {
      const refreshedLines: typeof pending.dialogueLines = [];
      for (let idx = 0; idx < pending.stepIndex && idx < localizedEvt.steps.length; idx++) {
        const st = localizedEvt.steps[idx];
        if (!st || st.op !== "dialogue") continue;
        const rawRef = st.speakerRef;
        const cleanRef = rawRef?.startsWith("$") ? rawRef.slice(1) : rawRef;
        const speakerId =
          rawRef === "player"
            ? state.playerCharId
            : cleanRef
            ? pending.scopeBindings[cleanRef] ?? (state.characters[cleanRef] ? cleanRef : null)
            : state.playerCharId;
        const speaker = speakerId ? state.characters[speakerId] : undefined;
        const lineParams: Record<string, string | number> = { ...renderBindings };
        if (st.params) {
          for (const [pk, pv] of Object.entries(st.params)) {
            if (typeof pv === "string" && pv.startsWith("$")) {
              const boundId = pending.scopeBindings[pv.slice(1)];
              lineParams[pk] = boundId
                ? state.characters[boundId]?.name ??
                  state.locations[boundId]?.name ??
                  state.organizations[boundId]?.name ??
                  pv
                : pv;
            } else {
              lineParams[pk] = pv;
            }
          }
        }
        const hasTpl = state.narrativeTemplates[st.templateKey] !== undefined;
        const text =
          hasTpl || !st.text
            ? defaultNarrativeProvider.renderDialogue(st.templateKey, lineParams, {
                state,
                speaker,
                location: speaker ? state.locations[speaker.locationId] : undefined,
              })
            : st.text;
        refreshedLines.push({
          speakerId: speaker?.id ?? null,
          speakerName: speaker?.name ?? t("sim:vm.narrator", { lng: targetLocale }),
          text,
        });
      }
      if (refreshedLines.length === pending.dialogueLines.length) {
        pending.dialogueLines = refreshedLines;
      } else {
        for (const dl of pending.dialogueLines) {
          dl.speakerName = dl.speakerId
            ? state.characters[dl.speakerId]?.name ?? dl.speakerName
            : t("sim:vm.narrator", { lng: targetLocale });
        }
      }
    } else {
      for (const dl of pending.dialogueLines) {
        dl.speakerName = dl.speakerId
          ? state.characters[dl.speakerId]?.name ?? dl.speakerName
          : t("sim:vm.narrator", { lng: targetLocale });
      }
    }
  }

  if (state.pendingDebate?.stakes) {
    const mappedStake = stakeToTarget.get(state.pendingDebate.stakes);
    if (mappedStake) state.pendingDebate.stakes = mappedStake;
  }

  if (state.pendingDuel) {
    for (const u of state.pendingDuel.units) {
      if (u.charId && state.characters[u.charId]) {
        u.name = state.characters[u.charId]!.name;
      }
    }
  }

  if (state.pendingBattle) {
    for (const u of state.pendingBattle.units) {
      if (u.charId && state.characters[u.charId]) {
        u.name = state.characters[u.charId]!.name;
      } else if (state.troopTypes[u.troopType]) {
        u.name = state.troopTypes[u.troopType].name;
      }
    }
  }

  for (const sq of Object.values(state.squads)) {
    const owner = state.characters[sq.ownerCharId];
    const org = sq.orgId ? state.organizations[sq.orgId] : undefined;
    if (!owner) continue;
    if (sq.id === state.playerSquadId) {
      sq.name = t("sim:packLoader.playerSquadName", { name: owner.name, lng: targetLocale });
    } else if (sq.kind === "assassin") {
      sq.name = t("sim:agentAi.vendettaSquadName", { name: owner.name, lng: targetLocale });
    } else if (sq.kind === "army" && sq.intent === "raid" && org) {
      sq.name = t("sim:agentAi.armySquadName", { org: org.name, lng: targetLocale });
    } else if (sq.kind === "caravan" && !sq.loopPatrol) {
      sq.name = t("sim:economy.caravanSquadName", { owner: owner.name, lng: targetLocale });
    } else {
      sq.name = t("sim:packLoader.ambientSquadName", { name: owner.name, lng: targetLocale });
    }
  }
}

export function injectCustomCharacter(
  state: WorldState,
  input: CustomCharacterInput
): Character {
  const validation = validateCustomCharacterInput(input);
  if (!validation.ok || !validation.data) {
    throw new SchemaValidationException("Invalid custom character input", validation.errors);
  }

  const d = validation.data;
  if (!state.locations[d.locationId]) {
    throw new SchemaValidationException("Invalid custom character location", [
      { path: "customCharacter.locationId", message: `Unknown location "${d.locationId}"` },
    ]);
  }

  let charId = d.id && d.id.trim().length > 0 ? d.id.trim() : `custom_${Object.keys(state.characters).length + 1}`;
  if (state.characters[charId] && !d.id) {
    let suffix = 1;
    while (state.characters[`${charId}_${suffix}`]) suffix += 1;
    charId = `${charId}_${suffix}`;
  }

  // Assign balanced Tier-1 starter martial kit purely from pack catalog (mod-agnostic, no Day-1 Tier-3 supreme arts)
  const tier1Inner =
    Object.values(state.innerArts).find((ia) => (ia.tier ?? 1) <= 1)?.id ??
    Object.keys(state.innerArts).slice(-1)[0];
  const defaultInner = tier1Inner ? [tier1Inner] : [];
  const tier1Cards = Object.values(state.martialCards)
    .filter((mc) => (mc.tier ?? 1) <= 1)
    .sort((a, b) => a.id.localeCompare(b.id));
  const trackOrderOffset: Record<TrackId, number> = {
    court: 0,
    sect: 1,
    merchant: 2,
    outlaw: 3,
  };
  const offset = trackOrderOffset[d.track] ?? 0;
  const defaultCards: string[] = [];
  if (tier1Cards.length > 0) {
    for (let i = 0; i < Math.min(2, tier1Cards.length); i++) {
      defaultCards.push(tier1Cards[(offset + i) % tier1Cards.length]!.id);
    }
  } else {
    defaultCards.push(...Object.keys(state.martialCards).slice(0, 2));
  }

  const character: Character = {
    id: charId,
    name: d.name,
    ...(d.surname?.trim() ? { surname: d.surname.trim() } : {}),
    courtesyName: d.courtesyName,
    gender: d.gender,
    age: d.age,
    health: 100,
    maxHealth: 100,
    alive: true,
    isCore: true,
    bio: d.bio ?? t("sim:packLoader.defaultCustomBio"),
    stats: { ...d.stats },
    arts: { ...d.arts },
    traits: d.traits ? d.traits.slice() : [],
    personality: { ...d.personality },
    wealth: d.wealth ?? 600,
    treasures: d.treasures ? d.treasures.slice() : [],
    innerArts: d.innerArts && d.innerArts.length > 0 ? d.innerArts.slice() : defaultInner,
    martialCards:
      d.martialCards && d.martialCards.length > 0 ? d.martialCards.slice() : defaultCards,
    track: d.track,
    orgId: d.orgId !== undefined ? d.orgId : null,
    rank: d.rank ?? 0,
    concurrentTitles: [],
    locationId: d.locationId,
    homeLocationId: d.locationId,
    portraitGene: { ...d.portraitGene },
    affinityToPlayer: 0,
    fame: 25,
    infamy: 0,
    swornSiblings: [],
    heirIds: [],
    discipleIds: [],
    masterId: null,
  };

  state.characters[character.id] = character;
  return character;
}

function computeLeaderTrackAptitude(c: Character, track: TrackId): number {
  switch (track) {
    case "sect":
      return c.stats.martial * 1.15 + c.arts.combat * 14 + c.stats.intellect * 0.25;
    case "merchant":
      return (
        c.stats.politics * 0.75 +
        c.stats.charm * 0.55 +
        c.arts.commerce * 18 +
        c.arts.rhetoric * 5
      );
    case "court":
      return (
        c.stats.command * 0.8 +
        c.stats.politics * 0.65 +
        c.arts.tactics * 9 +
        c.arts.governance * 6
      );
    case "outlaw":
      return (
        c.stats.martial * 0.75 +
        c.stats.command * 0.55 +
        c.arts.stealth * 11 +
        c.arts.combat * 7
      );
  }
}

function matchesOrgHqArchetype(loc: Location, track: TrackId): boolean {
  if (track === "sect") return loc.type === "sect" || loc.tags.includes("sect");
  if (track === "outlaw") {
    return loc.type === "stronghold" || loc.tags.includes("stronghold");
  }
  if (track === "merchant") {
    return (
      loc.type === "port" ||
      loc.tags.includes("port") ||
      loc.tags.includes("trade_hub") ||
      loc.tags.includes("merchant_hub")
    );
  }
  return loc.type === "city" || loc.tags.includes("walled_city") || loc.type === "pass";
}

function applyShuffledChaos(state: WorldState, rng: DeterministicRNG): void {
  const allLocs = Object.values(state.locations).sort((a, b) => a.id.localeCompare(b.id));
  const allOrgs = Object.values(state.organizations).sort((a, b) => a.id.localeCompare(b.id));
  const allChars = Object.values(state.characters).sort((a, b) => a.id.localeCompare(b.id));

  // 1. Guarantee 1-to-1 unique hqLocationId across all organizations & track-matched HQs
  const sectLocs = allLocs.filter((l) => l.type === "sect");
  const secularLocs = allLocs.filter((l) => l.type !== "sect");

  const sectOrgs = rng.shuffle(allOrgs.filter((o) => o.track === "sect"));
  const outlawOrgs = rng.shuffle(allOrgs.filter((o) => o.track === "outlaw"));
  const merchantOrgs = rng.shuffle(allOrgs.filter((o) => o.track === "merchant"));
  const courtOrgs = rng.shuffle(allOrgs.filter((o) => o.track === "court"));

  const usedHqIds = new Set<string>();

  // Shuffle sect manuals evenly among sect locations & assign unique sect HQs
  if (sectLocs.length > 0) {
    const shuffledSectLocs = rng.shuffle(sectLocs);
    const manualsPool = rng.shuffle(sectLocs.flatMap((l) => l.sectManuals ?? []));
    for (const l of sectLocs) {
      l.sectManuals = [];
      l.ownerOrgId = null;
    }
    for (let i = 0; i < manualsPool.length; i++) {
      const targetLoc = shuffledSectLocs[i % shuffledSectLocs.length]!;
      targetLoc.sectManuals = targetLoc.sectManuals ?? [];
      targetLoc.sectManuals.push(manualsPool[i]!);
    }
    for (const org of sectOrgs) {
      const availableSect = shuffledSectLocs.find((l) => !usedHqIds.has(l.id));
      const chosen =
        availableSect ??
        rng.shuffle(allLocs).find((l) => !usedHqIds.has(l.id)) ??
        shuffledSectLocs[0]!;
      usedHqIds.add(chosen.id);
      org.hqLocationId = chosen.id;
      chosen.ownerOrgId = org.id;
    }
    // Any extra sect locations beyond sectOrgs count are assigned to shuffled sectOrgs
    if (sectOrgs.length > 0) {
      let extraIdx = 0;
      for (const l of shuffledSectLocs) {
        if (!usedHqIds.has(l.id)) {
          l.ownerOrgId = sectOrgs[extraIdx % sectOrgs.length]!.id;
          extraIdx += 1;
        }
      }
    }
  }

  // Reserve 1 unique track-archetype HQ for every secular org (specialized tracks first: outlaw -> merchant -> court)
  const shuffledSecularPool = rng.shuffle(secularLocs);
  const orderedSecularOrgs = [...outlawOrgs, ...merchantOrgs, ...courtOrgs];
  for (const org of orderedSecularOrgs) {
    const preferred = shuffledSecularPool.find(
      (l) => !usedHqIds.has(l.id) && matchesOrgHqArchetype(l, org.track)
    );
    const fallback =
      preferred ??
      shuffledSecularPool.find((l) => !usedHqIds.has(l.id)) ??
      allLocs.find((l) => !usedHqIds.has(l.id));
    if (fallback) {
      usedHqIds.add(fallback.id);
      org.hqLocationId = fallback.id;
      fallback.ownerOrgId = org.id;
    }
  }

  // Distribute remaining non-HQ secular territories across secular orgs (weighted toward court states)
  const remainingSecularLocs = shuffledSecularPool.filter((l) => !usedHqIds.has(l.id));
  if (remainingSecularLocs.length > 0 && orderedSecularOrgs.length > 0) {
    const expansionOwnerPool: Organization[] = [];
    for (const cOrg of courtOrgs) {
      expansionOwnerPool.push(cOrg, cOrg, cOrg);
    }
    for (const oOrg of outlawOrgs) {
      expansionOwnerPool.push(oOrg);
    }
    for (const mOrg of merchantOrgs) {
      expansionOwnerPool.push(mOrg);
    }
    const activePool = expansionOwnerPool.length > 0 ? expansionOwnerPool : orderedSecularOrgs;
    const shuffledExpansion = rng.shuffle(activePool);
    for (let i = 0; i < remainingSecularLocs.length; i++) {
      const loc = remainingSecularLocs[i]!;
      if (loc.type === "stronghold" && outlawOrgs.length > 0) {
        loc.ownerOrgId = rng.pick(outlawOrgs)!.id;
      } else {
        const pickedOrg =
          courtOrgs.length > 0 && (loc.type === "city" || loc.type === "pass")
            ? courtOrgs[i % courtOrgs.length]!
            : shuffledExpansion[i % shuffledExpansion.length]!;
        loc.ownerOrgId = pickedOrg.id;
      }
    }
  }

  // 2. Demote displaced Rank-4 characters to Rank 3, then elect track-aptitude leaders
  for (const ch of allChars) {
    if (ch.rank >= 4) {
      ch.rank = 3;
    }
  }

  const eligiblePool = allChars.filter((c) => c.isCore && c.alive);
  const candidatePool = eligiblePool.length >= allOrgs.length ? eligiblePool : allChars.filter((c) => c.alive);
  const assignedLeaders = new Set<string>();
  const orgElectionOrder = rng.shuffle(allOrgs);

  for (const org of orgElectionOrder) {
    let bestCandidate: Character | undefined;
    let bestScore = -Infinity;
    for (const cand of candidatePool) {
      if (assignedLeaders.has(cand.id)) continue;
      const jitter = rng.next() * 18;
      const score = computeLeaderTrackAptitude(cand, org.track) + jitter;
      if (score > bestScore) {
        bestScore = score;
        bestCandidate = cand;
      }
    }
    if (!bestCandidate) continue;
    assignedLeaders.add(bestCandidate.id);
    org.leaderId = bestCandidate.id;
    bestCandidate.orgId = org.id;
    bestCandidate.track = org.track;
    bestCandidate.rank = 4;
    bestCandidate.merit = Math.max(bestCandidate.merit ?? 0, 900);
    bestCandidate.locationId = org.hqLocationId;
    bestCandidate.homeLocationId = org.hqLocationId;
    if (org.track === "sect" && bestCandidate.arts.combat < 3) {
      bestCandidate.arts.combat = 3;
    } else if (org.track === "merchant" && bestCandidate.arts.commerce < 3) {
      bestCandidate.arts.commerce = 3;
    } else if (org.track === "court" && bestCandidate.arts.tactics < 2) {
      bestCandidate.arts.tactics = 2;
    } else if (org.track === "outlaw" && bestCandidate.arts.stealth < 2 && bestCandidate.arts.combat < 3) {
      bestCandidate.arts.stealth = 2;
    }
    const hq = state.locations[org.hqLocationId];
    if (hq) hq.rulerCharId = bestCandidate.id;
  }

  // Sync non-leader org members' track & relocate them to an org-owned location deterministically
  const ownedLocsByOrg = new Map<string, Location[]>();
  for (const loc of allLocs) {
    if (!loc.ownerOrgId) continue;
    const list = ownedLocsByOrg.get(loc.ownerOrgId) ?? [];
    list.push(loc);
    ownedLocsByOrg.set(loc.ownerOrgId, list);
  }

  for (const ch of allChars) {
    if (!ch.orgId) continue;
    const org = state.organizations[ch.orgId];
    if (!org) continue;
    if (org.leaderId === ch.id) continue;
    ch.track = org.track;
    if (ch.rank >= 4) ch.rank = 3;
    const orgLocs = ownedLocsByOrg.get(org.id) ?? [];
    if (orgLocs.length > 0) {
      const chosen = rng.pick(orgLocs);
      if (chosen) {
        ch.locationId = chosen.id;
        ch.homeLocationId = chosen.id;
      }
    } else {
      ch.locationId = org.hqLocationId;
      ch.homeLocationId = org.hqLocationId;
    }
  }

  // Ensure every owned location has a valid ruler from its owning org
  for (const loc of allLocs) {
    if (!loc.ownerOrgId) {
      loc.rulerCharId = null;
      continue;
    }
    const org = state.organizations[loc.ownerOrgId];
    if (!org) continue;
    if (loc.id === org.hqLocationId) {
      loc.rulerCharId = org.leaderId;
    } else {
      const resident = allChars.find(
        (c) => c.alive && c.orgId === org.id && c.locationId === loc.id
      );
      loc.rulerCharId = resident?.id ?? org.leaderId;
    }
  }

  // 2b. Refresh stale canonical titles & banner glyphs so no pre-shuffle office or clan symbol survives
  refreshShuffledTitlesAndBanners(state);

  // 3. Re-derive initial relations, border wars, and alliances from shuffled geography
  for (const org of allOrgs) {
    org.relations = {};
    org.atWarWith = [];
    org.allies = [];
  }
  const borderPairs = new Set<string>();
  const allEdges = [...state.roads, ...state.trails];
  for (const edge of allEdges) {
    const ownerA = state.locations[edge.from]?.ownerOrgId;
    const ownerB = state.locations[edge.to]?.ownerOrgId;
    if (ownerA && ownerB && ownerA !== ownerB) {
      const key = ownerA < ownerB ? `${ownerA}|${ownerB}` : `${ownerB}|${ownerA}`;
      borderPairs.add(key);
    }
  }
  const sortedBorderPairs = rng.shuffle(Array.from(borderPairs).sort());
  let initialWarsCreated = 0;
  let initialAlliancesCreated = 0;

  for (const pairKey of sortedBorderPairs) {
    const [idA, idB] = pairKey.split("|");
    if (!idA || !idB) continue;
    const orgA = state.organizations[idA];
    const orgB = state.organizations[idB];
    if (!orgA || !orgB) continue;

    const isCourtOutlaw =
      (orgA.track === "court" && orgB.track === "outlaw") ||
      (orgA.track === "outlaw" && orgB.track === "court");
    const bothCourt = orgA.track === "court" && orgB.track === "court";

    if (isCourtOutlaw) {
      const rel = -55 - Math.floor(rng.next() * 30);
      orgA.relations[idB] = rel;
      orgB.relations[idA] = rel;
      if (initialWarsCreated < 2) {
        orgA.atWarWith.push(idB);
        orgB.atWarWith.push(idA);
        initialWarsCreated += 1;
      }
    } else if (bothCourt) {
      if (initialAlliancesCreated < 1 && rng.next() < 0.35) {
        const rel = 45 + Math.floor(rng.next() * 20);
        orgA.relations[idB] = rel;
        orgB.relations[idA] = rel;
        orgA.allies.push(idB);
        orgB.allies.push(idA);
        initialAlliancesCreated += 1;
      } else {
        const rel = -45 + Math.floor(rng.next() * 55);
        orgA.relations[idB] = rel;
        orgB.relations[idA] = rel;
        if (initialWarsCreated < 1 && rel <= -30) {
          orgA.atWarWith.push(idB);
          orgB.atWarWith.push(idA);
          initialWarsCreated += 1;
        }
      }
    } else {
      const rel = -15 + Math.floor(rng.next() * 60);
      orgA.relations[idB] = rel;
      orgB.relations[idA] = rel;
    }
  }

  // 4. Shuffle initial MemoryGraph edges & strip canonical params.detail so no stale names leak
  if (state.memoryGraph.length > 0 && allChars.length >= 2) {
    const charIds = allChars.map((c) => c.id);
    const shuffledFrom = rng.shuffle(charIds);
    const shuffledTo = rng.shuffle(charIds);
    state.memoryGraph = state.memoryGraph.map((edge, idx) => {
      const fromId = shuffledFrom[idx % shuffledFrom.length]!;
      let toId = shuffledTo[(idx + 1) % shuffledTo.length]!;
      if (toId === fromId) {
        toId = shuffledTo[(idx + 2) % shuffledTo.length]!;
      }
      const rest = { ...edge };
      delete rest.params;
      return {
        ...rest,
        fromCharId: fromId,
        toCharId: toId,
      };
    });

    // Prune mentorship edges whose master & disciple now serve warring / irreconcilable camps
    state.memoryGraph = state.memoryGraph.filter(
      (edge) => edge.type !== "mentored" || !areShuffledCampsIrreconcilable(state, edge.fromCharId, edge.toCharId)
    );
  }
}

function resolveTrackRankTitle(state: WorldState, track: TrackId, rank: number): string | undefined {
  const r = Math.max(0, Math.min(4, Math.floor(rank)));
  return state.tracks[track]?.ranks.find((entry) => entry.rank === r)?.title;
}

function splitLocalePool(key: string, locale: AppLocale): string[] {
  return t(key, { lng: locale })
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Deterministically derives a procedural NPC's localized full name and surname from
 * stored `generatedNameIndices` across `zh-CN`, `zh-TW`, `ja`, and `en`.
 */
export function resolveProceduralNpcName(
  indices: { surnameIdx: number; givenIdx: number },
  localeInput: string | AppLocale = getLocale()
): { name: string; surname: string } {
  const locale = normalizeLocale(localeInput);
  const surnames = splitLocalePool("sim:agentAi.nameSurnames", locale);
  const compoundSurnames = splitLocalePool("sim:agentAi.nameCompoundSurnames", locale);
  const givenFirst = splitLocalePool("sim:agentAi.nameGivenFirst", locale);
  const givenSecond = splitLocalePool("sim:agentAi.nameGivenSecond", locale);

  const totalSurnames = surnames.length + compoundSurnames.length;
  let surname = "";
  if (totalSurnames > 0) {
    const rawS = Number.isFinite(indices.surnameIdx) ? Math.floor(indices.surnameIdx) : 0;
    const normS = ((rawS % totalSurnames) + totalSurnames) % totalSurnames;
    surname =
      normS < surnames.length
        ? surnames[normS] ?? ""
        : compoundSurnames[normS - surnames.length] ?? "";
  }

  const secondLen = givenSecond.length;
  const firstLen = givenFirst.length;
  const totalGiven = secondLen + firstLen * secondLen;
  if (totalGiven <= 0 || secondLen <= 0) {
    return { name: surname, surname };
  }

  const rawG = Number.isFinite(indices.givenIdx) ? Math.floor(indices.givenIdx) : 0;
  const normG = ((rawG % totalGiven) + totalGiven) % totalGiven;
  if (normG < secondLen) {
    const rawG2 = givenSecond[normG] ?? "";
    const g2Cap = rawG2.length > 0 ? rawG2.charAt(0).toUpperCase() + rawG2.slice(1) : rawG2;
    const given = locale === "en" ? g2Cap : rawG2;
    const name = locale === "en" ? `${surname} ${given}`.trim() : `${surname}${given}`;
    return { name, surname };
  }

  const pairIdx = normG - secondLen;
  const g1 = firstLen > 0 ? givenFirst[Math.floor(pairIdx / secondLen) % firstLen] ?? "" : "";
  const g2 = givenSecond[pairIdx % secondLen] ?? "";
  const given = `${g1}${g2}`;
  const name = locale === "en" ? `${surname} ${given}`.trim() : `${surname}${given}`;
  return { name, surname };
}

/** Derives an organization banner glyph from its leader's (possibly compound) surname. */
export function deriveLeaderBannerSymbol(
  state: WorldState,
  leader: Character | undefined
): string | undefined {
  if (!leader) return undefined;
  const name = leader.name.trim();
  if (!name) return undefined;
  const split = splitChineseName(name, {
    explicitSurname: leader.surname,
    extraCompoundSurnames: state.compoundSurnames,
    charId: leader.id,
  });
  if (!/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(name)) {
    // Romanized names: compact Latin monogram (e.g. "MR" for Murong, "S" for Shen)
    const seal = formatSurnameSeal(split.surname || name, {
      extraCompoundSurnames: state.compoundSurnames,
    });
    return seal.text || name.slice(0, 1).toUpperCase();
  }
  return split.surname || Array.from(name)[0];
}

function refreshShuffledTitlesAndBanners(state: WorldState): void {
  for (const ch of Object.values(state.characters)) {
    const org = ch.orgId ? state.organizations[ch.orgId] : undefined;
    const track = org?.track ?? ch.track;
    const title = resolveTrackRankTitle(state, track, ch.rank);
    if (title) ch.title = title;
  }
  for (const org of Object.values(state.organizations)) {
    const leader = org.leaderId ? state.characters[org.leaderId] : undefined;
    const symbol = deriveLeaderBannerSymbol(state, leader);
    if (symbol) org.bannerSymbol = symbol;
  }
}

function areShuffledCampsIrreconcilable(state: WorldState, aId: string, bId: string): boolean {
  const a = state.characters[aId];
  const b = state.characters[bId];
  if (!a || !b) return true;
  const orgA = a.orgId ? state.organizations[a.orgId] : undefined;
  const orgB = b.orgId ? state.organizations[b.orgId] : undefined;
  if (!orgA || !orgB || orgA.id === orgB.id) return false;
  if (orgA.atWarWith.includes(orgB.id) || orgB.atWarWith.includes(orgA.id)) return true;
  const courtVsOutlaw =
    (orgA.track === "court" && orgB.track === "outlaw") ||
    (orgA.track === "outlaw" && orgB.track === "court");
  return courtVsOutlaw && (orgA.relations[orgB.id] ?? 0) <= -50;
}

function ensureShuffledPlayerMemoryBond(
  state: WorldState,
  rng: DeterministicRNG
): void {
  const playerId = state.playerCharId;
  if (!playerId || !state.characters[playerId]) return;
  const hasPlayerBond = state.memoryGraph.some(
    (e) => e.fromCharId === playerId || e.toCharId === playerId
  );
  if (hasPlayerBond) return;

  const player = state.characters[playerId]!;
  const peers = Object.values(state.characters)
    .filter((c) => c.alive && c.id !== playerId)
    .sort((a, b) => a.id.localeCompare(b.id));
  if (peers.length === 0) return;

  const sameOrgPeers = player.orgId
    ? peers.filter((c) => c.orgId === player.orgId)
    : [];
  const partner =
    (sameOrgPeers.length > 0 ? rng.pick(sameOrgPeers) : rng.pick(peers)) ??
    peers[0]!;

  if (state.memoryGraph.length > 0) {
    const first = state.memoryGraph[0]!;
    delete first.params;
    first.fromCharId = partner.id;
    first.toCharId = playerId;
  } else {
    state.nextMemoryId = (state.nextMemoryId ?? 0) + 1;
    state.memoryGraph.push({
      id: `mem_init_${state.nextMemoryId}`,
      fromCharId: partner.id,
      toCharId: playerId,
      type: "mentored",
      weight: 65,
      noteKey: "mem.mentored_by_master",
      createdYear: state.year,
      createdMonth: state.month,
      createdDay: state.day,
    });
  }
}

const GIFT_HUB_TAGS: readonly string[] = [
  "imperial_capital",
  "ancient_capital",
  "capital_tier",
  "scholar_hub",
  "trade_hub",
];

/** True for prosperous capitals / scholar / trade hubs that stock refined gifts from Month 1. */
export function isGiftMarketHub(loc: Location): boolean {
  return loc.prosperity >= 70 || loc.tags.some((tag) => GIFT_HUB_TAGS.includes(tag));
}

/**
 * Guarantees every refined `gift` item has a valid price and a small non-zero stock (2~4,
 * scarcer for higher tiers) in high-prosperity capital / scholar / trade cities on Day 1.
 */
function seedInitialGiftMarkets(state: WorldState): void {
  const giftItems = Object.values(state.items)
    .filter((it) => it.kind === "gift")
    .sort((a, b) => a.id.localeCompare(b.id));
  if (giftItems.length === 0) return;
  for (const loc of Object.values(state.locations)) {
    if (!isGiftMarketHub(loc)) continue;
    loc.marketPrices = loc.marketPrices ?? {};
    loc.marketStock = loc.marketStock ?? {};
    for (const gift of giftItems) {
      const price = loc.marketPrices[gift.id];
      if (typeof price !== "number" || !Number.isFinite(price) || price <= 0) {
        loc.marketPrices[gift.id] = Math.max(10, Math.round(gift.basePrice * 1.12));
      }
      const stock = loc.marketStock[gift.id];
      if (typeof stock !== "number" || !Number.isFinite(stock) || stock <= 0) {
        const tier = Math.max(1, Math.min(3, Math.floor(gift.tier ?? 1)));
        loc.marketStock[gift.id] = 5 - tier;
      }
    }
  }
}

function initializeLocationsAndMarkets(state: WorldState, bundle: PackBundle): void {
  const itemList = Object.values(state.items);
  const commodityItems = itemList
    .filter((it) => it.kind === "specialty" || it.kind === "gift")
    .sort((a, b) => a.id.localeCompare(b.id));

  for (const loc of Object.values(state.locations)) {
    if (Object.keys(loc.marketPrices).length === 0) {
      const region = state.regions[loc.regionId];
      for (const goodId of loc.specialtyGoods) {
        const item = state.items[goodId];
        const base = item ? item.basePrice : 50;
        loc.marketPrices[goodId] = Math.max(10, Math.round(base * 0.75));
        loc.marketStock[goodId] = loc.marketStock[goodId] ?? 45;
      }
      for (const item of commodityItems) {
        if (loc.marketPrices[item.id] === undefined) {
          const isRegionSpec = Boolean(region?.specialties.includes(item.id));
          loc.marketPrices[item.id] = Math.max(
            10,
            Math.round(item.basePrice * (isRegionSpec ? 0.9 : 1.12))
          );
          loc.marketStock[item.id] = loc.marketStock[item.id] ?? (isRegionSpec ? 22 : 14);
        }
      }
    }

    const troopSum = Object.values(loc.garrisonTroops).reduce(
      (sum, n) => sum + (n ?? 0),
      0
    );
    if (troopSum === 0 && loc.totalGarrison > 0) {
      loc.garrisonTroops.sword_shield = loc.totalGarrison;
    } else if (troopSum > 0) {
      loc.totalGarrison = troopSum;
    }
  }

  seedInitialGiftMarkets(state);

  if (bundle.roster.initialMemoryEdges) {
    state.memoryGraph = bundle.roster.initialMemoryEdges.map((e, idx) => ({
      id: `mem_init_${idx + 1}`,
      fromCharId: e.fromCharId,
      toCharId: e.toCharId,
      type: e.type,
      weight: e.weight,
      noteKey: e.noteKey,
      params: e.params ? { ...e.params } : undefined,
      createdYear: state.year,
      createdMonth: state.month,
      createdDay: state.day,
    }));
  }
}

function spawnInitialAmbientSquads(state: WorldState, rng: DeterministicRNG): void {
  if (state.roads.length === 0) return;
  const nonPlayerChars = Object.values(state.characters)
    .filter((c) => c.id !== state.playerCharId && c.alive)
    .sort((a, b) => a.id.localeCompare(b.id));

  const merchantCandidates = nonPlayerChars.filter((c) => c.track === "merchant");
  const martialCandidates = nonPlayerChars.filter(
    (c) => c.track === "sect" || c.track === "outlaw"
  );
  const courtCandidates = nonPlayerChars.filter((c) => c.track === "court");

  const roadByFrom = new Map<string, string[]>();
  for (const r of state.roads) {
    const a = roadByFrom.get(r.from) ?? [];
    a.push(r.to);
    roadByFrom.set(r.from, a);
    const b = roadByFrom.get(r.to) ?? [];
    b.push(r.from);
    roadByFrom.set(r.to, b);
  }

  const trySpawn = (
    ch: Character | undefined,
    kind: Squad["kind"],
    intent: Squad["intent"]
  ) => {
    if (!ch) return;
    const neighbors = roadByFrom.get(ch.locationId);
    if (!neighbors || neighbors.length === 0) return;
    const destId = rng.pick(neighbors);
    if (!destId) return;
    const fromLoc = state.locations[ch.locationId];
    if (!fromLoc) return;
    const squadId = `sq_init_${ch.id}`;
    state.squads[squadId] = {
      id: squadId,
      name: t("sim:packLoader.ambientSquadName", { name: ch.name }),
      ownerCharId: ch.id,
      orgId: ch.orgId,
      kind,
      mode: kind === "martial" || kind === "assassin" ? "martial" : "regular",
      path: [fromLoc.id, destId],
      edgeIndex: 0,
      edgeProgress: rng.next() * 0.35,
      pos: { x: fromLoc.x, y: fromLoc.y },
      destinationId: destId,
      cargo:
        kind === "caravan"
          ? { grain: 80, goods: {}, silver: 240 }
          : undefined,
      troops:
        kind === "army"
          ? [{ type: "sword_shield", count: 300, morale: 85 }]
          : undefined,
      intent,
      loopPatrol: true,
    };
  };

  trySpawn(merchantCandidates[0], "caravan", "trade");
  trySpawn(merchantCandidates[1], "caravan", "trade");
  trySpawn(courtCandidates[0], "army", "patrol");
  trySpawn(martialCandidates[0], "martial", "patrol");
}

export function createWorldFromPack(
  rawBundle: PackBundle,
  options: NewWorldOptions = {}
): WorldState {
  const validation = validatePackBundle(rawBundle);
  if (!validation.ok || !validation.data) {
    throw new SchemaValidationException("Invalid PackBundle", validation.errors);
  }
  const resolvedLocale = normalizeLocale(options.locale ?? getLocale());
  const bundle = deepClone(localizePackBundle(validation.data, resolvedLocale));
  const manifest = bundle.manifest;
  const catalog = buildPackCatalogFromBundle(bundle);
  registerPackCatalog(manifest.id, manifest.version, resolvedLocale, catalog);

  const scenario =
    (options.scenarioId
      ? manifest.scenarios.find((s) => s.id === options.scenarioId)
      : manifest.scenarios[0]) ?? manifest.scenarios[0]!;

  const seed = (options.seed ?? 20261213) >>> 0;
  const rng = new DeterministicRNG(seed);

  const locations: WorldState["locations"] = {};
  for (const l of bundle.geography.locations) locations[l.id] = l;

  const organizations: Record<string, Organization> = {};
  for (const o of bundle.organizations.organizations) organizations[o.id] = o;

  const characters: Record<string, Character> = {};
  for (const c of bundle.roster.characters) {
    if (typeof c.merit !== "number") {
      c.merit = c.rank * 40;
    }
    characters[c.id] = c;
  }

  const season = resolveSeasonForMonth(manifest.startMonth, manifest.seasonalParams);

  const state = {
    packId: manifest.id,
    packVersion: manifest.version,
    scenarioId: scenario.id,
    seed,
    rngState: rng.getState(),
    year: manifest.startYear,
    month: manifest.startMonth,
    day: manifest.startDay,
    totalDays: 0,
    season,
    seasonalParams: manifest.seasonalParams,
    mapWidth: manifest.mapWidth,
    mapHeight: manifest.mapHeight,
    speed: "paused",
    autoPauseReason: null,
    playerCharId: "",
    playerSquadId: "player_squad",
    locations,
    organizations,
    characters,
    squads: {},
    memoryGraph: [],
    gazette: [],
    flags: { ...(scenario.initialFlags ?? {}) },
    vars: { ...(scenario.initialVars ?? {}) },
    firedEvents: {},
    pendingEvent: null,
    pendingContinuation: null,
    pendingInterception: null,
    pendingCouncil: false,
    pendingDebate: null,
    pendingDuel: null,
    pendingBattle: null,
    pendingInheritance: null,
    endgameResult: null,
    delegationPolicies: {},
    springConscriptionByRegion: {},
    autumnHarvestModByRegion: {},
    chronicleLog: [],
    councilSessions: {},
    activeMissions: {},
    debateScoutCache: {},
    cooldowns: {
      dailyFlags: {},
      dailyCounters: {},
      actionDays: {},
    },
    playerCareerStats: {
      startYear: manifest.startYear,
      battlesParticipated: 0,
      battlesWon: 0,
      duelsFought: 0,
      duelsWon: 0,
      debatesWon: 0,
      caravansSettled: 0,
    },
    nextMemoryId: 0,
    recentNotices: [],
    statsCounters: {
      warsDeclared: 0,
      caravansCompleted: 0,
      sectEvents: 0,
      memoryEdgesCreated: 0,
      battlesFought: 0,
      duelsFought: 0,
    },
  } as unknown as WorldState;

  attachPackCatalog(state, catalog);

  initializeLocationsAndMarkets(state, bundle);
  state.nextMemoryId = state.memoryGraph.length;

  if (scenario.mode === "shuffled") {
    applyShuffledChaos(state, rng);
  }

  // Inject any saved custom characters for this pack
  if (options.customCharacters) {
    for (const cc of options.customCharacters) {
      injectCustomCharacter(state, cc);
    }
  }

  let customCreated: Character | undefined;
  if (options.customCharacter) {
    customCreated = injectCustomCharacter(state, options.customCharacter);
  }

  const chosenPlayerId =
    options.playerCharId ??
    customCreated?.id ??
    scenario.defaultPlayerCharId ??
    Object.keys(state.characters).sort()[0]!;

  if (!state.characters[chosenPlayerId]) {
    throw new SchemaValidationException("Selected player character does not exist", [
      { path: "playerCharId", message: `Unknown character "${chosenPlayerId}"` },
    ]);
  }
  state.playerCharId = chosenPlayerId;

  if (scenario.mode === "shuffled") {
    ensureShuffledPlayerMemoryBond(state, rng);
  }

  const player = state.characters[chosenPlayerId]!;
  const playerLoc = state.locations[player.locationId]!;
  state.squads[state.playerSquadId] = {
    id: state.playerSquadId,
    name: t("sim:packLoader.playerSquadName", { name: player.name }),
    ownerCharId: player.id,
    orgId: player.orgId,
    kind:
      player.track === "merchant"
        ? "caravan"
        : player.track === "court"
        ? "army"
        : "martial",
    mode:
      player.track === "sect" || player.track === "outlaw"
        ? "martial"
        : "regular",
    path: [player.locationId],
    edgeIndex: 0,
    edgeProgress: 0,
    pos: { x: playerLoc.x, y: playerLoc.y },
    destinationId: player.locationId,
    cargo: { grain: 20, goods: {}, silver: player.wealth },
    intent: "travel",
  };

  spawnInitialAmbientSquads(state, rng);
  state.rngState = rng.getState();

  return state;
}
