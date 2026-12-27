// Runtime schema validators for Iron Reign data packs, mods, custom characters, and IronScript AST.
// Zero imports from React, DOM, Canvas, WebGL, Audio, or MyGo IPC.

import type {
  Character,
  CharacterArts,
  CharacterStats,
  CustomCharacterInput,
  EventFileData,
  EventScript,
  GeographyData,
  InitialMemoryEdgeDef,
  LocationType,
  MartialWarData,
  MemoryEdgeType,
  NarrativeBank,
  OrganizationsData,
  PackBundle,
  PackManifest,
  PersonalityVector,
  RosterData,
  Season,
  SettlementKind,
  TrackId,
  TroopType,
} from "../types";

export interface SchemaValidationError {
  path: string;
  message: string;
}

export interface ValidationResult<T> {
  ok: boolean;
  data?: T;
  errors: SchemaValidationError[];
}

export class SchemaValidationException extends Error {
  public readonly errors: SchemaValidationError[];

  constructor(message: string, errors: SchemaValidationError[]) {
    super(
      `${message}: ${errors
        .slice(0, 8)
        .map((e) => `${e.path}: ${e.message}`)
        .join("; ")}`
    );
    this.name = "SchemaValidationException";
    this.errors = errors;
  }
}

const SEASONS: readonly Season[] = ["spring", "summer", "autumn", "winter"];
const TRACKS: readonly TrackId[] = ["court", "sect", "merchant", "outlaw"];
const LOCATION_TYPES: readonly LocationType[] = [
  "city",
  "pass",
  "ferry",
  "sect",
  "port",
  "stronghold",
];
const SETTLEMENT_KINDS: readonly SettlementKind[] = [
  "imperial_capital",
  "eastern_metropolis",
  "prefecture",
  "state",
  "pass",
  "river_fort",
  "sea_port",
  "salt_hub",
  "academy",
  "sect_peak",
  "guild_hub",
  "water_stronghold",
  "mountain_stronghold",
];
const TROOP_TYPES: readonly TroopType[] = [
  "sword_shield",
  "halberd",
  "crossbow",
  "heavy_cavalry",
  "dead_squad",
];
const MEMORY_TYPES: readonly MemoryEdgeType[] = [
  "saved_life",
  "mentored",
  "generous_gift",
  "betrayal",
  "conquered_home",
  "crippled",
  "slain_kin_or_master",
  "patron_protege",
];
const STATS_KEYS: readonly (keyof CharacterStats)[] = [
  "martial",
  "command",
  "intellect",
  "politics",
  "charm",
];
const ARTS_KEYS: readonly (keyof CharacterArts)[] = [
  "combat",
  "tactics",
  "commerce",
  "governance",
  "rhetoric",
  "stealth",
];
const PERSONALITY_KEYS: readonly (keyof PersonalityVector)[] = [
  "kingly",
  "hegemon",
  "righteous",
  "greedy",
  "martial",
  "cautious",
  "vengeful",
];
const ITEM_KINDS = [
  "weapon",
  "armor",
  "steed",
  "treasure",
  "manual",
  "gift",
  "specialty",
] as const;
const ROAD_TERRAINS = ["plain", "mountain", "river", "coast", "forest"] as const;
const TRAIL_TERRAINS = ["mountain", "forest", "cliff"] as const;
const EVENT_CATEGORIES = ["epic", "jianghu", "governance", "endgame", "ambient"] as const;

type Dict = Record<string, unknown>;

/** Maximum nesting depth of recursive IronScript TriggerExpr / EffectStmt nodes (all/any/not/if/choice/...). */
export const MAX_AST_DEPTH = 24;

const DANGEROUS_KEYS: readonly string[] = ["__proto__", "constructor", "prototype"];

function isDangerousKey(v: unknown): boolean {
  return typeof v === "string" && DANGEROUS_KEYS.includes(v);
}

function isRecord(v: unknown): v is Dict {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0;
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function inRange(v: unknown, min: number, max: number): v is number {
  return isFiniteNumber(v) && v >= min && v <= max;
}

function isOneOf<T extends string>(v: unknown, allowed: readonly T[]): v is T {
  return typeof v === "string" && (allowed as readonly string[]).includes(v);
}

function pushErr(errors: SchemaValidationError[], path: string, message: string): void {
  errors.push({ path, message });
}

function validateStringArray(
  v: unknown,
  path: string,
  errors: SchemaValidationError[],
  required = true
): void {
  if (v === undefined) {
    if (required) pushErr(errors, path, "expected string array");
    return;
  }
  if (!Array.isArray(v)) {
    pushErr(errors, path, "expected array");
    return;
  }
  for (let i = 0; i < v.length; i++) {
    if (typeof v[i] !== "string") {
      pushErr(errors, `${path}[${i}]`, "expected string");
    }
  }
}

function validateStats(v: unknown, path: string, errors: SchemaValidationError[]): void {
  if (!isRecord(v)) {
    pushErr(errors, path, "expected stats object");
    return;
  }
  for (const key of STATS_KEYS) {
    if (!inRange(v[key], 1, 100)) {
      pushErr(errors, `${path}.${key}`, "expected number in [1, 100]");
    }
  }
}

function validateArts(v: unknown, path: string, errors: SchemaValidationError[]): void {
  if (!isRecord(v)) {
    pushErr(errors, path, "expected arts object");
    return;
  }
  for (const key of ARTS_KEYS) {
    if (!inRange(v[key], 1, 5)) {
      pushErr(errors, `${path}.${key}`, "expected number in [1, 5]");
    }
  }
}

function validatePersonality(v: unknown, path: string, errors: SchemaValidationError[]): void {
  if (!isRecord(v)) {
    pushErr(errors, path, "expected personality object");
    return;
  }
  for (const key of PERSONALITY_KEYS) {
    if (!inRange(v[key], 0, 100)) {
      pushErr(errors, `${path}.${key}`, "expected number in [0, 100]");
    }
  }
}

function validatePortraitGene(v: unknown, path: string, errors: SchemaValidationError[]): void {
  if (!isRecord(v)) {
    pushErr(errors, path, "expected portraitGene object");
    return;
  }
  const numFields = [
    "faceShape",
    "eyeStyle",
    "browStyle",
    "noseStyle",
    "mouthStyle",
    "hairStyle",
    "beardStyle",
    "skinTone",
    "hairColor",
  ] as const;
  for (const f of numFields) {
    if (!isFiniteNumber(v[f])) {
      pushErr(errors, `${path}.${f}`, "expected finite number");
    }
  }
  if (!isNonEmptyString(v.outfitStyle)) {
    pushErr(errors, `${path}.outfitStyle`, "expected non-empty string");
  }
  if (v.accessory !== undefined && typeof v.accessory !== "string") {
    pushErr(errors, `${path}.accessory`, "expected string");
  }
}

/**
 * Validates `spawn_squad.troops`: either a `TroopStack[]` (`{ type, count, morale? }`) or a compact
 * `Record<TroopType, number>`; every count / morale must be a finite non-negative number.
 */
function validateSpawnTroops(v: unknown, path: string, errors: SchemaValidationError[]): void {
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) {
      const stack = v[i];
      const p = `${path}[${i}]`;
      if (!isRecord(stack)) {
        pushErr(errors, p, "expected TroopStack object");
        continue;
      }
      if (!isOneOf(stack.type, TROOP_TYPES)) pushErr(errors, `${p}.type`, "invalid troop type");
      if (!isFiniteNumber(stack.count) || stack.count < 0) {
        pushErr(errors, `${p}.count`, "expected finite non-negative number");
      }
      if (stack.morale !== undefined && (!isFiniteNumber(stack.morale) || stack.morale < 0)) {
        pushErr(errors, `${p}.morale`, "expected finite non-negative number");
      }
    }
    return;
  }
  if (!isRecord(v)) {
    pushErr(errors, path, "expected TroopStack[] or Record<TroopType, number>");
    return;
  }
  for (const [key, count] of Object.entries(v)) {
    if (isDangerousKey(key) || !isOneOf(key, TROOP_TYPES)) {
      pushErr(errors, `${path}.${key}`, "invalid troop type key");
      continue;
    }
    if (!isFiniteNumber(count) || count < 0) {
      pushErr(errors, `${path}.${key}`, "expected finite non-negative number");
    }
  }
}

export function validateTriggerExpr(
  input: unknown,
  path = "trigger",
  depth = 0
): SchemaValidationError[] {
  const errors: SchemaValidationError[] = [];
  if (depth > MAX_AST_DEPTH) {
    pushErr(errors, path, `AST nesting exceeds MAX_AST_DEPTH (${MAX_AST_DEPTH})`);
    return errors;
  }
  if (!isRecord(input)) {
    pushErr(errors, path, "expected trigger object");
    return errors;
  }
  const op = input.op;
  if (!isNonEmptyString(op)) {
    pushErr(errors, `${path}.op`, "expected non-empty trigger op");
    return errors;
  }

  switch (op) {
    case "all":
    case "any": {
      if (!Array.isArray(input.clauses)) {
        pushErr(errors, `${path}.clauses`, "expected array of TriggerExpr");
      } else {
        for (let i = 0; i < input.clauses.length; i++) {
          errors.push(...validateTriggerExpr(input.clauses[i], `${path}.clauses[${i}]`, depth + 1));
        }
      }
      break;
    }
    case "not": {
      errors.push(...validateTriggerExpr(input.clause, `${path}.clause`, depth + 1));
      break;
    }
    case "season_in": {
      if (!Array.isArray(input.seasons) || input.seasons.length === 0) {
        pushErr(errors, `${path}.seasons`, "expected non-empty Season[]");
      } else {
        for (let i = 0; i < input.seasons.length; i++) {
          if (!isOneOf(input.seasons[i], SEASONS)) {
            pushErr(errors, `${path}.seasons[${i}]`, "invalid season");
          }
        }
      }
      break;
    }
    case "month_eq": {
      if (!inRange(input.month, 1, 12)) {
        pushErr(errors, `${path}.month`, "expected month in [1, 12]");
      }
      break;
    }
    case "year_gte": {
      if (!isFiniteNumber(input.year)) {
        pushErr(errors, `${path}.year`, "expected finite number");
      }
      break;
    }
    case "flag_is": {
      if (!isNonEmptyString(input.flag)) {
        pushErr(errors, `${path}.flag`, "expected flag name");
      }
      if (typeof input.value !== "boolean") {
        pushErr(errors, `${path}.value`, "expected boolean");
      }
      break;
    }
    case "stat_gte": {
      if (!isOneOf(input.stat, STATS_KEYS)) {
        pushErr(errors, `${path}.stat`, "invalid stat name");
      }
      if (!isFiniteNumber(input.value)) {
        pushErr(errors, `${path}.value`, "expected finite number");
      }
      break;
    }
    case "art_gte": {
      if (!isOneOf(input.art, ARTS_KEYS)) {
        pushErr(errors, `${path}.art`, "invalid art name");
      }
      if (!isFiniteNumber(input.value)) {
        pushErr(errors, `${path}.value`, "expected finite number");
      }
      break;
    }
    case "track_is": {
      if (!isOneOf(input.track, TRACKS)) {
        pushErr(errors, `${path}.track`, "invalid track");
      }
      break;
    }
    case "rank_gte": {
      if (!inRange(input.rank, 0, 4)) {
        pushErr(errors, `${path}.rank`, "expected rank in [0, 4]");
      }
      break;
    }
    case "has_trait": {
      if (!isNonEmptyString(input.trait)) {
        pushErr(errors, `${path}.trait`, "expected trait id");
      }
      break;
    }
    case "has_item": {
      if (!isNonEmptyString(input.itemId)) {
        pushErr(errors, `${path}.itemId`, "expected itemId");
      }
      break;
    }
    case "location_tag": {
      if (!isNonEmptyString(input.tag)) {
        pushErr(errors, `${path}.tag`, "expected tag");
      }
      break;
    }
    case "memory_exists": {
      if (!isOneOf(input.edgeType, MEMORY_TYPES)) {
        pushErr(errors, `${path}.edgeType`, "invalid memory edgeType");
      }
      if (input.minWeight !== undefined && !isFiniteNumber(input.minWeight)) {
        pushErr(errors, `${path}.minWeight`, "expected finite number");
      }
      break;
    }
    case "var_cmp": {
      if (!isNonEmptyString(input.name)) {
        pushErr(errors, `${path}.name`, "expected var name");
      }
      if (!isOneOf(input.cmp, ["eq", "neq", "gt", "gte", "lt", "lte"] as const)) {
        pushErr(errors, `${path}.cmp`, "invalid cmp operator");
      }
      if (typeof input.value !== "number" && typeof input.value !== "string") {
        pushErr(errors, `${path}.value`, "expected number or string");
      }
      break;
    }
    case "rng_lt": {
      if (!inRange(input.threshold, 0, 1)) {
        pushErr(errors, `${path}.threshold`, "expected number in [0, 1]");
      }
      break;
    }
    case "is_player":
    case "alive":
      break;
    case "same_location": {
      if (!isNonEmptyString(input.b)) {
        pushErr(errors, `${path}.b`, "expected target reference b");
      }
      break;
    }
    case "not_same_entity": {
      if (input.leftRef !== undefined && !isNonEmptyString(input.leftRef)) {
        pushErr(errors, `${path}.leftRef`, "expected non-empty leftRef");
      }
      if (!isNonEmptyString(input.rightRef)) {
        pushErr(errors, `${path}.rightRef`, "expected non-empty rightRef");
      }
      break;
    }
    case "org_track_is": {
      if (input.orgRef !== undefined && !isNonEmptyString(input.orgRef)) {
        pushErr(errors, `${path}.orgRef`, "expected non-empty orgRef");
      }
      if (!isOneOf(input.track, TRACKS)) {
        pushErr(errors, `${path}.track`, "invalid track");
      }
      break;
    }
    case "org_at_war": {
      if (input.orgRef !== undefined && !isNonEmptyString(input.orgRef)) {
        pushErr(errors, `${path}.orgRef`, "expected non-empty orgRef");
      }
      if (input.targetOrgRef !== undefined && !isNonEmptyString(input.targetOrgRef)) {
        pushErr(errors, `${path}.targetOrgRef`, "expected non-empty targetOrgRef");
      }
      break;
    }
    case "org_relation_cmp": {
      if (input.orgARef !== undefined && !isNonEmptyString(input.orgARef)) {
        pushErr(errors, `${path}.orgARef`, "expected non-empty orgARef");
      }
      if (!isNonEmptyString(input.orgBRef)) {
        pushErr(errors, `${path}.orgBRef`, "expected non-empty orgBRef");
      }
      if (!isOneOf(input.cmp, ["eq", "neq", "gt", "gte", "lt", "lte"] as const)) {
        pushErr(errors, `${path}.cmp`, "invalid cmp operator");
      }
      if (!isFiniteNumber(input.value)) {
        pushErr(errors, `${path}.value`, "expected finite number");
      }
      break;
    }
    case "char_metric_cmp": {
      if (
        !isOneOf(
          input.metric,
          ["wealth", "fame", "infamy", "affinity", "health", "age"] as const
        )
      ) {
        pushErr(errors, `${path}.metric`, "invalid character metric");
      }
      if (!isOneOf(input.cmp, ["eq", "neq", "gt", "gte", "lt", "lte"] as const)) {
        pushErr(errors, `${path}.cmp`, "invalid cmp operator");
      }
      if (!isFiniteNumber(input.value)) {
        pushErr(errors, `${path}.value`, "expected finite number");
      }
      break;
    }
    case "location_metric_cmp": {
      if (
        !isOneOf(
          input.metric,
          [
            "prosperity",
            "order",
            "treasury",
            "granary",
            "totalGarrison",
            "population",
          ] as const
        )
      ) {
        pushErr(errors, `${path}.metric`, "invalid location metric");
      }
      if (!isOneOf(input.cmp, ["eq", "neq", "gt", "gte", "lt", "lte"] as const)) {
        pushErr(errors, `${path}.cmp`, "invalid cmp operator");
      }
      if (!isFiniteNumber(input.value)) {
        pushErr(errors, `${path}.value`, "expected finite number");
      }
      break;
    }
    case "personality_gte": {
      if (!isOneOf(input.trait, PERSONALITY_KEYS)) {
        pushErr(errors, `${path}.trait`, "invalid personality trait");
      }
      if (!isFiniteNumber(input.value)) {
        pushErr(errors, `${path}.value`, "expected finite number");
      }
      break;
    }
    case "is_imprisoned": {
      if (input.target !== undefined && !isNonEmptyString(input.target)) {
        pushErr(errors, `${path}.target`, "expected target ref");
      }
      if (input.value !== undefined && typeof input.value !== "boolean") {
        pushErr(errors, `${path}.value`, "expected boolean");
      }
      break;
    }
    case "is_traveling": {
      if (input.value !== undefined && typeof input.value !== "boolean") {
        pushErr(errors, `${path}.value`, "expected boolean");
      }
      break;
    }
    default:
      pushErr(errors, `${path}.op`, `unsupported trigger op "${op}"`);
  }
  return errors;
}

export function validateScopeSelector(
  input: unknown,
  path = "scope",
  depth = 0
): SchemaValidationError[] {
  const errors: SchemaValidationError[] = [];
  if (depth > MAX_AST_DEPTH) {
    pushErr(errors, path, `AST nesting exceeds MAX_AST_DEPTH (${MAX_AST_DEPTH})`);
    return errors;
  }
  if (!isRecord(input)) {
    pushErr(errors, path, "expected ScopeSelector object");
    return errors;
  }
  if (!isOneOf(input.target, ["character", "location", "org"] as const)) {
    pushErr(errors, `${path}.target`, 'expected "character" | "location" | "org"');
  }
  if (input.filter !== undefined) {
    errors.push(...validateTriggerExpr(input.filter, `${path}.filter`, depth + 1));
  }
  if (input.sameLocationAs !== undefined && !isNonEmptyString(input.sameLocationAs)) {
    pushErr(errors, `${path}.sameLocationAs`, "expected non-empty ref string");
  }
  if (input.maxDistance !== undefined && !isFiniteNumber(input.maxDistance)) {
    pushErr(errors, `${path}.maxDistance`, "expected finite number");
  }
  if (input.allowImprisoned !== undefined && typeof input.allowImprisoned !== "boolean") {
    pushErr(errors, `${path}.allowImprisoned`, "expected boolean");
  }
  if (input.limit !== undefined && (!isFiniteNumber(input.limit) || input.limit < 1)) {
    pushErr(errors, `${path}.limit`, "expected positive number");
  }
  return errors;
}

export function validateEffectStmt(
  input: unknown,
  path = "step",
  depth = 0
): SchemaValidationError[] {
  const errors: SchemaValidationError[] = [];
  if (depth > MAX_AST_DEPTH) {
    pushErr(errors, path, `AST nesting exceeds MAX_AST_DEPTH (${MAX_AST_DEPTH})`);
    return errors;
  }
  if (!isRecord(input)) {
    pushErr(errors, path, "expected EffectStmt object");
    return errors;
  }
  const op = input.op;
  if (!isNonEmptyString(op)) {
    pushErr(errors, `${path}.op`, "expected non-empty effect op");
    return errors;
  }

  switch (op) {
    case "set_flag": {
      if (!isNonEmptyString(input.flag)) pushErr(errors, `${path}.flag`, "expected flag");
      else if (isDangerousKey(input.flag)) pushErr(errors, `${path}.flag`, "forbidden flag name");
      if (typeof input.value !== "boolean") pushErr(errors, `${path}.value`, "expected boolean");
      break;
    }
    case "set_var": {
      if (!isNonEmptyString(input.name)) pushErr(errors, `${path}.name`, "expected var name");
      else if (isDangerousKey(input.name)) pushErr(errors, `${path}.name`, "forbidden var name");
      if (
        input.value === undefined &&
        !isFiniteNumber(input.delta)
      ) {
        pushErr(errors, path, "expected value or numeric delta");
      }
      if (
        input.value !== undefined &&
        typeof input.value !== "string" &&
        typeof input.value !== "boolean" &&
        !isFiniteNumber(input.value)
      ) {
        pushErr(errors, `${path}.value`, "expected string | finite number | boolean");
      }
      if (input.delta !== undefined && !isFiniteNumber(input.delta)) {
        pushErr(errors, `${path}.delta`, "expected finite number");
      }
      break;
    }
    case "modify_stat": {
      if (!isOneOf(input.stat, STATS_KEYS)) pushErr(errors, `${path}.stat`, "invalid stat");
      if (!isFiniteNumber(input.delta)) pushErr(errors, `${path}.delta`, "expected finite number");
      break;
    }
    case "modify_art": {
      if (!isOneOf(input.art, ARTS_KEYS)) pushErr(errors, `${path}.art`, "invalid art");
      if (!isFiniteNumber(input.delta)) pushErr(errors, `${path}.delta`, "expected finite number");
      break;
    }
    case "modify_health": {
      if (!isFiniteNumber(input.delta)) pushErr(errors, `${path}.delta`, "expected finite number");
      if (input.lethal !== undefined && typeof input.lethal !== "boolean") {
        pushErr(errors, `${path}.lethal`, "expected boolean");
      }
      break;
    }
    case "modify_wealth":
    case "modify_affinity": {
      if (!isFiniteNumber(input.delta)) pushErr(errors, `${path}.delta`, "expected finite number");
      break;
    }
    case "modify_location": {
      const deltas = [
        "populationDelta",
        "prosperityDelta",
        "granaryDelta",
        "orderDelta",
        "treasuryDelta",
      ] as const;
      for (const d of deltas) {
        if (input[d] !== undefined && !isFiniteNumber(input[d])) {
          pushErr(errors, `${path}.${d}`, "expected finite number");
        }
      }
      break;
    }
    case "add_trait":
    case "remove_trait": {
      if (!isNonEmptyString(input.trait)) pushErr(errors, `${path}.trait`, "expected trait");
      break;
    }
    case "grant_item":
    case "remove_item": {
      if (!isNonEmptyString(input.itemId)) pushErr(errors, `${path}.itemId`, "expected itemId");
      break;
    }
    case "grant_card": {
      if (!isNonEmptyString(input.cardId)) pushErr(errors, `${path}.cardId`, "expected cardId");
      break;
    }
    case "grant_inner_art": {
      if (!isNonEmptyString(input.innerArtId)) {
        pushErr(errors, `${path}.innerArtId`, "expected innerArtId");
      }
      break;
    }
    case "add_memory": {
      if (!isNonEmptyString(input.to)) pushErr(errors, `${path}.to`, "expected target ref");
      if (!isOneOf(input.type, MEMORY_TYPES)) pushErr(errors, `${path}.type`, "invalid memory type");
      if (!isFiniteNumber(input.weight)) pushErr(errors, `${path}.weight`, "expected weight");
      if (!isNonEmptyString(input.noteKey)) pushErr(errors, `${path}.noteKey`, "expected noteKey");
      break;
    }
    case "change_track": {
      if (!isOneOf(input.track, TRACKS)) pushErr(errors, `${path}.track`, "invalid track");
      break;
    }
    case "promote_rank": {
      if (input.delta !== undefined && !isFiniteNumber(input.delta)) {
        pushErr(errors, `${path}.delta`, "expected finite number");
      }
      break;
    }
    case "grant_concurrent_title": {
      if (input.orgRef === undefined && input.orgId === undefined) {
        pushErr(errors, path, "grant_concurrent_title requires orgRef or orgId");
      }
      if (input.orgRef !== undefined && !isNonEmptyString(input.orgRef)) {
        pushErr(errors, `${path}.orgRef`, "expected non-empty orgRef");
      }
      if (input.orgId !== undefined && !isNonEmptyString(input.orgId)) {
        pushErr(errors, `${path}.orgId`, "expected non-empty orgId");
      }
      if (input.ruleId !== undefined && !isNonEmptyString(input.ruleId)) {
        pushErr(errors, `${path}.ruleId`, "expected non-empty ruleId");
      }
      if (input.bypassCost !== undefined && typeof input.bypassCost !== "boolean") {
        pushErr(errors, `${path}.bypassCost`, "expected boolean");
      }
      break;
    }
    case "modify_org_relation": {
      if (!isNonEmptyString(input.orgBRef)) {
        pushErr(errors, `${path}.orgBRef`, "expected non-empty orgBRef");
      }
      if (!isFiniteNumber(input.delta)) {
        pushErr(errors, `${path}.delta`, "expected finite number");
      }
      break;
    }
    case "modify_org_resource": {
      if (input.treasuryDelta !== undefined && !isFiniteNumber(input.treasuryDelta)) {
        pushErr(errors, `${path}.treasuryDelta`, "expected finite number");
      }
      if (input.granaryDelta !== undefined && !isFiniteNumber(input.granaryDelta)) {
        pushErr(errors, `${path}.granaryDelta`, "expected finite number");
      }
      break;
    }
    case "emit_rumor": {
      if (!isNonEmptyString(input.templateKey)) {
        pushErr(errors, `${path}.templateKey`, "expected templateKey");
      }
      break;
    }
    case "move_actor":
      break;
    case "spawn_squad": {
      if (!isOneOf(input.kind, ["army", "caravan", "martial", "assassin"] as const)) {
        pushErr(errors, `${path}.kind`, "invalid squad kind");
      }
      if (!isNonEmptyString(input.toRef)) pushErr(errors, `${path}.toRef`, "expected toRef");
      if (input.troops !== undefined) {
        validateSpawnTroops(input.troops, `${path}.troops`, errors);
      }
      break;
    }
    case "dialogue": {
      if (!isNonEmptyString(input.templateKey) && !isNonEmptyString(input.text)) {
        pushErr(errors, path, "dialogue requires templateKey or text");
      }
      break;
    }
    case "choice": {
      if (!Array.isArray(input.options) || input.options.length === 0) {
        pushErr(errors, `${path}.options`, "choice requires non-empty options array");
      } else {
        for (let i = 0; i < input.options.length; i++) {
          const opt = input.options[i];
          if (!isRecord(opt)) {
            pushErr(errors, `${path}.options[${i}]`, "expected choice option object");
            continue;
          }
          if (!isNonEmptyString(opt.id)) {
            pushErr(errors, `${path}.options[${i}].id`, "expected option id");
          }
          if (!isNonEmptyString(opt.textKey) && !isNonEmptyString(opt.text)) {
            pushErr(errors, `${path}.options[${i}]`, "expected textKey or text");
          }
          if (opt.condition !== undefined) {
            errors.push(...validateTriggerExpr(opt.condition, `${path}.options[${i}].condition`, depth + 1));
          }
          if (!Array.isArray(opt.effects)) {
            pushErr(errors, `${path}.options[${i}].effects`, "expected effects array");
          } else {
            for (let j = 0; j < opt.effects.length; j++) {
              errors.push(
                ...validateEffectStmt(opt.effects[j], `${path}.options[${i}].effects[${j}]`, depth + 1)
              );
            }
          }
        }
      }
      break;
    }
    case "start_debate": {
      if (!isNonEmptyString(input.targetRef)) pushErr(errors, `${path}.targetRef`, "expected targetRef");
      if (!isNonEmptyString(input.topicKey)) pushErr(errors, `${path}.topicKey`, "expected topicKey");
      if (
        input.stakeKind !== undefined &&
        !isOneOf(
          input.stakeKind,
          ["discourse", "recruit", "alliance", "scripted", "battle_parley", "reconcile", "court_debate"] as const
        )
      ) {
        pushErr(errors, `${path}.stakeKind`, "invalid debate stakeKind");
      }
      if (Array.isArray(input.onWin)) {
        for (let i = 0; i < input.onWin.length; i++) {
          errors.push(...validateEffectStmt(input.onWin[i], `${path}.onWin[${i}]`, depth + 1));
        }
      }
      if (Array.isArray(input.onLose)) {
        for (let i = 0; i < input.onLose.length; i++) {
          errors.push(...validateEffectStmt(input.onLose[i], `${path}.onLose[${i}]`, depth + 1));
        }
      }
      break;
    }
    case "start_duel": {
      if (!isNonEmptyString(input.enemyRef)) pushErr(errors, `${path}.enemyRef`, "expected enemyRef");
      if (input.isSparring !== undefined && typeof input.isSparring !== "boolean") {
        pushErr(errors, `${path}.isSparring`, "expected boolean");
      }
      if (Array.isArray(input.onWin)) {
        for (let i = 0; i < input.onWin.length; i++) {
          errors.push(...validateEffectStmt(input.onWin[i], `${path}.onWin[${i}]`, depth + 1));
        }
      }
      if (Array.isArray(input.onLose)) {
        for (let i = 0; i < input.onLose.length; i++) {
          errors.push(...validateEffectStmt(input.onLose[i], `${path}.onLose[${i}]`, depth + 1));
        }
      }
      if (Array.isArray(input.onDraw)) {
        for (let i = 0; i < input.onDraw.length; i++) {
          errors.push(...validateEffectStmt(input.onDraw[i], `${path}.onDraw[${i}]`, depth + 1));
        }
      }
      break;
    }
    case "set_imprisoned": {
      if (input.target !== undefined && !isNonEmptyString(input.target)) {
        pushErr(errors, `${path}.target`, "expected target ref");
      }
      if (typeof input.imprisoned !== "boolean") {
        pushErr(errors, `${path}.imprisoned`, "expected boolean");
      }
      if (input.durationDays !== undefined && (!isFiniteNumber(input.durationDays) || input.durationDays < 1)) {
        pushErr(errors, `${path}.durationDays`, "expected positive finite number");
      }
      break;
    }
    case "start_battle": {
      if (Array.isArray(input.onWin)) {
        for (let i = 0; i < input.onWin.length; i++) {
          errors.push(...validateEffectStmt(input.onWin[i], `${path}.onWin[${i}]`, depth + 1));
        }
      }
      if (Array.isArray(input.onLose)) {
        for (let i = 0; i < input.onLose.length; i++) {
          errors.push(...validateEffectStmt(input.onLose[i], `${path}.onLose[${i}]`, depth + 1));
        }
      }
      break;
    }
    case "trigger_endgame": {
      if (!isOneOf(input.track, TRACKS)) pushErr(errors, `${path}.track`, "invalid track");
      if (!isNonEmptyString(input.endingKey)) pushErr(errors, `${path}.endingKey`, "expected endingKey");
      break;
    }
    case "bind_scope": {
      if (!isNonEmptyString(input.as)) pushErr(errors, `${path}.as`, "expected binding alias");
      errors.push(...validateScopeSelector(input.selector, `${path}.selector`, depth + 1));
      break;
    }
    case "if": {
      errors.push(...validateTriggerExpr(input.condition, `${path}.condition`, depth + 1));
      if (!Array.isArray(input.then)) {
        pushErr(errors, `${path}.then`, "expected then EffectStmt[]");
      } else {
        for (let i = 0; i < input.then.length; i++) {
          errors.push(...validateEffectStmt(input.then[i], `${path}.then[${i}]`, depth + 1));
        }
      }
      if (input.else !== undefined) {
        if (!Array.isArray(input.else)) {
          pushErr(errors, `${path}.else`, "expected else EffectStmt[]");
        } else {
          for (let i = 0; i < input.else.length; i++) {
            errors.push(...validateEffectStmt(input.else[i], `${path}.else[${i}]`, depth + 1));
          }
        }
      }
      break;
    }
    default:
      pushErr(errors, `${path}.op`, `unsupported effect op "${op}"`);
  }

  return errors;
}

export function validatePackManifest(input: unknown): ValidationResult<PackManifest> {
  const errors: SchemaValidationError[] = [];
  if (!isRecord(input)) {
    pushErr(errors, "manifest", "expected object");
    return { ok: false, errors };
  }
  if (!isNonEmptyString(input.id) || !/^[a-zA-Z0-9_-]{1,48}$/.test(input.id)) {
    pushErr(errors, "manifest.id", "expected id matching ^[a-zA-Z0-9_-]{1,48}$");
  }
  if (!isNonEmptyString(input.name)) pushErr(errors, "manifest.name", "expected non-empty string");
  if (!isNonEmptyString(input.version)) pushErr(errors, "manifest.version", "expected version string");
  if (typeof input.description !== "string") pushErr(errors, "manifest.description", "expected string");
  if (!isFiniteNumber(input.startYear)) pushErr(errors, "manifest.startYear", "expected finite number");
  if (!inRange(input.startMonth, 1, 12)) pushErr(errors, "manifest.startMonth", "expected 1..12");
  if (!inRange(input.startDay, 1, 30)) pushErr(errors, "manifest.startDay", "expected 1..30");
  if (!inRange(input.mapWidth, 100, 10000)) pushErr(errors, "manifest.mapWidth", "expected positive width");
  if (!inRange(input.mapHeight, 100, 10000)) pushErr(errors, "manifest.mapHeight", "expected positive height");

  if (!Array.isArray(input.scenarios) || input.scenarios.length === 0) {
    pushErr(errors, "manifest.scenarios", "expected non-empty ScenarioDef[]");
  } else {
    for (let i = 0; i < input.scenarios.length; i++) {
      const s = input.scenarios[i];
      if (!isRecord(s)) {
        pushErr(errors, `manifest.scenarios[${i}]`, "expected object");
        continue;
      }
      if (!isNonEmptyString(s.id)) pushErr(errors, `manifest.scenarios[${i}].id`, "expected id");
      if (!isNonEmptyString(s.name)) pushErr(errors, `manifest.scenarios[${i}].name`, "expected name");
      if (!isOneOf(s.mode, ["canonical", "shuffled"] as const)) {
        pushErr(errors, `manifest.scenarios[${i}].mode`, 'expected "canonical" | "shuffled"');
      }
    }
  }

  if (!isRecord(input.seasonalParams)) {
    pushErr(errors, "manifest.seasonalParams", "expected seasonalParams object");
  } else {
    for (const season of SEASONS) {
      if (!isRecord(input.seasonalParams[season])) {
        pushErr(errors, `manifest.seasonalParams.${season}`, "expected season config object");
      }
    }
  }

  validateStringArray(input.eventFiles, "manifest.eventFiles", errors, true);
  if (input.narrativeFile !== undefined && !isNonEmptyString(input.narrativeFile)) {
    pushErr(errors, "manifest.narrativeFile", "expected non-empty path string");
  }

  return errors.length === 0
    ? { ok: true, data: input as unknown as PackManifest, errors }
    : { ok: false, errors };
}

export function validateGeographyData(input: unknown): ValidationResult<GeographyData> {
  const errors: SchemaValidationError[] = [];
  if (!isRecord(input)) {
    pushErr(errors, "geography", "expected object");
    return { ok: false, errors };
  }

  const regionIds = new Set<string>();
  if (!Array.isArray(input.regions) || input.regions.length === 0) {
    pushErr(errors, "geography.regions", "expected non-empty Region[]");
  } else {
    for (let i = 0; i < input.regions.length; i++) {
      const r = input.regions[i];
      const p = `geography.regions[${i}]`;
      if (!isRecord(r)) {
        pushErr(errors, p, "expected object");
        continue;
      }
      if (!isNonEmptyString(r.id)) pushErr(errors, `${p}.id`, "expected id");
      else regionIds.add(r.id);
      if (!isNonEmptyString(r.name)) pushErr(errors, `${p}.name`, "expected name");
      if (!isNonEmptyString(r.climateZone)) pushErr(errors, `${p}.climateZone`, "expected climateZone");
      if (!isRecord(r.pigmentTheme)) {
        pushErr(errors, `${p}.pigmentTheme`, "expected pigmentTheme");
      } else {
        if (!isNonEmptyString(r.pigmentTheme.primary)) pushErr(errors, `${p}.pigmentTheme.primary`, "expected color");
        if (!isNonEmptyString(r.pigmentTheme.secondary)) pushErr(errors, `${p}.pigmentTheme.secondary`, "expected color");
        if (!isNonEmptyString(r.pigmentTheme.accent)) pushErr(errors, `${p}.pigmentTheme.accent`, "expected color");
      }
      validateStringArray(r.specialties, `${p}.specialties`, errors, true);
      if (!inRange(r.baseTaxRate, 0, 1)) pushErr(errors, `${p}.baseTaxRate`, "expected 0..1");
      if (!Array.isArray(r.troopAffinity)) {
        pushErr(errors, `${p}.troopAffinity`, "expected TroopType[]");
      } else {
        for (let j = 0; j < r.troopAffinity.length; j++) {
          if (!isOneOf(r.troopAffinity[j], TROOP_TYPES)) {
            pushErr(errors, `${p}.troopAffinity[${j}]`, "invalid troop type");
          }
        }
      }
    }
  }

  const locationIds = new Set<string>();
  if (!Array.isArray(input.locations) || input.locations.length === 0) {
    pushErr(errors, "geography.locations", "expected non-empty Location[]");
  } else {
    for (let i = 0; i < input.locations.length; i++) {
      const loc = input.locations[i];
      const p = `geography.locations[${i}]`;
      if (!isRecord(loc)) {
        pushErr(errors, p, "expected object");
        continue;
      }
      if (!isNonEmptyString(loc.id)) pushErr(errors, `${p}.id`, "expected id");
      else locationIds.add(loc.id);
      if (!isNonEmptyString(loc.name)) pushErr(errors, `${p}.name`, "expected name");
      if (!isNonEmptyString(loc.regionId) || (regionIds.size > 0 && !regionIds.has(loc.regionId))) {
        pushErr(errors, `${p}.regionId`, "unknown or empty regionId");
      }
      if (!isOneOf(loc.type, LOCATION_TYPES)) pushErr(errors, `${p}.type`, "invalid LocationType");
      if (loc.settlementKind !== undefined && !isOneOf(loc.settlementKind, SETTLEMENT_KINDS)) {
        pushErr(errors, `${p}.settlementKind`, "invalid SettlementKind");
      }
      if (!isFiniteNumber(loc.x)) pushErr(errors, `${p}.x`, "expected finite x");
      if (!isFiniteNumber(loc.y)) pushErr(errors, `${p}.y`, "expected finite y");
      if (!isFiniteNumber(loc.population) || loc.population < 0) {
        pushErr(errors, `${p}.population`, "expected non-negative population");
      }
      if (!isFiniteNumber(loc.basePopulationCap) || loc.basePopulationCap < 100) {
        pushErr(errors, `${p}.basePopulationCap`, "expected basePopulationCap >= 100");
      }
      if (!inRange(loc.prosperity, 0, 100)) pushErr(errors, `${p}.prosperity`, "expected 0..100");
      if (!inRange(loc.order, 0, 100)) pushErr(errors, `${p}.order`, "expected 0..100");
      if (!isFiniteNumber(loc.granary) || loc.granary < 0) pushErr(errors, `${p}.granary`, "expected >= 0");
      if (!isFiniteNumber(loc.treasury) || loc.treasury < 0) pushErr(errors, `${p}.treasury`, "expected >= 0");
      if (!isFiniteNumber(loc.totalGarrison) || loc.totalGarrison < 0) {
        pushErr(errors, `${p}.totalGarrison`, "expected >= 0");
      }
      validateStringArray(loc.specialtyGoods, `${p}.specialtyGoods`, errors, true);
      validateStringArray(loc.tags, `${p}.tags`, errors, true);
    }
  }

  if (!Array.isArray(input.roads)) {
    pushErr(errors, "geography.roads", "expected RoadEdge[]");
  } else {
    for (let i = 0; i < input.roads.length; i++) {
      const e = input.roads[i];
      const p = `geography.roads[${i}]`;
      if (!isRecord(e)) {
        pushErr(errors, p, "expected object");
        continue;
      }
      if (!isNonEmptyString(e.id)) pushErr(errors, `${p}.id`, "expected id");
      if (!isNonEmptyString(e.from) || (locationIds.size > 0 && !locationIds.has(e.from))) {
        pushErr(errors, `${p}.from`, "invalid from locationId");
      }
      if (!isNonEmptyString(e.to) || (locationIds.size > 0 && !locationIds.has(e.to))) {
        pushErr(errors, `${p}.to`, "invalid to locationId");
      }
      if (!isFiniteNumber(e.distance) || e.distance <= 0) {
        pushErr(errors, `${p}.distance`, "expected positive distance");
      }
      if (!isOneOf(e.terrain, ROAD_TERRAINS)) pushErr(errors, `${p}.terrain`, "invalid road terrain");
    }
  }

  if (!Array.isArray(input.trails)) {
    pushErr(errors, "geography.trails", "expected TrailEdge[]");
  } else {
    for (let i = 0; i < input.trails.length; i++) {
      const e = input.trails[i];
      const p = `geography.trails[${i}]`;
      if (!isRecord(e)) {
        pushErr(errors, p, "expected object");
        continue;
      }
      if (!isNonEmptyString(e.id)) pushErr(errors, `${p}.id`, "expected id");
      if (!isNonEmptyString(e.from) || (locationIds.size > 0 && !locationIds.has(e.from))) {
        pushErr(errors, `${p}.from`, "invalid from locationId");
      }
      if (!isNonEmptyString(e.to) || (locationIds.size > 0 && !locationIds.has(e.to))) {
        pushErr(errors, `${p}.to`, "invalid to locationId");
      }
      if (!isFiniteNumber(e.distance) || e.distance <= 0) {
        pushErr(errors, `${p}.distance`, "expected positive distance");
      }
      if (!isOneOf(e.terrain, TRAIL_TERRAINS)) pushErr(errors, `${p}.terrain`, "invalid trail terrain");
    }
  }

  return errors.length === 0
    ? { ok: true, data: input as unknown as GeographyData, errors }
    : { ok: false, errors };
}

export function validateOrganizationsData(input: unknown): ValidationResult<OrganizationsData> {
  const errors: SchemaValidationError[] = [];
  if (!isRecord(input)) {
    pushErr(errors, "organizations", "expected object");
    return { ok: false, errors };
  }

  if (!Array.isArray(input.tracks) || input.tracks.length === 0) {
    pushErr(errors, "organizations.tracks", "expected TrackDefinition[]");
  } else {
    for (let i = 0; i < input.tracks.length; i++) {
      const t = input.tracks[i];
      const p = `organizations.tracks[${i}]`;
      if (!isRecord(t)) {
        pushErr(errors, p, "expected object");
        continue;
      }
      if (!isOneOf(t.id, TRACKS)) pushErr(errors, `${p}.id`, "invalid TrackId");
      if (!isNonEmptyString(t.name)) pushErr(errors, `${p}.name`, "expected name");
      if (!Array.isArray(t.ranks) || t.ranks.length === 0) {
        pushErr(errors, `${p}.ranks`, "expected non-empty RankDefinition[]");
      }
    }
  }

  if (!Array.isArray(input.crossTrackRules)) {
    pushErr(errors, "organizations.crossTrackRules", "expected CrossTrackRule[]");
  }

  if (!Array.isArray(input.organizations) || input.organizations.length === 0) {
    pushErr(errors, "organizations.organizations", "expected non-empty Organization[]");
  } else {
    for (let i = 0; i < input.organizations.length; i++) {
      const org = input.organizations[i];
      const p = `organizations.organizations[${i}]`;
      if (!isRecord(org)) {
        pushErr(errors, p, "expected object");
        continue;
      }
      if (!isNonEmptyString(org.id)) pushErr(errors, `${p}.id`, "expected id");
      if (!isNonEmptyString(org.name)) pushErr(errors, `${p}.name`, "expected name");
      if (!isOneOf(org.track, TRACKS)) pushErr(errors, `${p}.track`, "invalid track");
      if (!isNonEmptyString(org.hqLocationId)) pushErr(errors, `${p}.hqLocationId`, "expected hqLocationId");
      if (!isNonEmptyString(org.color)) pushErr(errors, `${p}.color`, "expected color");
      if (!isFiniteNumber(org.treasury)) pushErr(errors, `${p}.treasury`, "expected treasury number");
      if (!isFiniteNumber(org.granary)) pushErr(errors, `${p}.granary`, "expected granary number");
    }
  }

  return errors.length === 0
    ? { ok: true, data: input as unknown as OrganizationsData, errors }
    : { ok: false, errors };
}

function validateCharacterRecord(
  c: unknown,
  path: string,
  errors: SchemaValidationError[]
): void {
  if (!isRecord(c)) {
    pushErr(errors, path, "expected character object");
    return;
  }
  if (!isNonEmptyString(c.id)) pushErr(errors, `${path}.id`, "expected id");
  if (!isNonEmptyString(c.name)) pushErr(errors, `${path}.name`, "expected name");
  if (c.surname !== undefined && typeof c.surname !== "string") {
    pushErr(errors, `${path}.surname`, "expected string");
  }
  if (!isOneOf(c.gender, ["male", "female"] as const)) {
    pushErr(errors, `${path}.gender`, 'expected "male" | "female"');
  }
  if (!inRange(c.age, 12, 120)) pushErr(errors, `${path}.age`, "expected age in [12, 120]");
  if (!inRange(c.health, 0, 100)) pushErr(errors, `${path}.health`, "expected health in [0, 100]");
  if (!inRange(c.maxHealth, 1, 100)) pushErr(errors, `${path}.maxHealth`, "expected maxHealth in [1, 100]");
  if (typeof c.alive !== "boolean") pushErr(errors, `${path}.alive`, "expected boolean");
  if (typeof c.isCore !== "boolean") pushErr(errors, `${path}.isCore`, "expected boolean");
  if (typeof c.bio !== "string") pushErr(errors, `${path}.bio`, "expected string");

  validateStats(c.stats, `${path}.stats`, errors);
  validateArts(c.arts, `${path}.arts`, errors);
  validatePersonality(c.personality, `${path}.personality`, errors);
  validatePortraitGene(c.portraitGene, `${path}.portraitGene`, errors);

  validateStringArray(c.traits, `${path}.traits`, errors, true);
  validateStringArray(c.treasures, `${path}.treasures`, errors, true);
  validateStringArray(c.innerArts, `${path}.innerArts`, errors, true);
  validateStringArray(c.martialCards, `${path}.martialCards`, errors, true);

  if (!isFiniteNumber(c.wealth) || c.wealth < 0) pushErr(errors, `${path}.wealth`, "expected >= 0");
  if (!isOneOf(c.track, TRACKS)) pushErr(errors, `${path}.track`, "invalid track");
  if (c.orgId !== null && !isNonEmptyString(c.orgId)) {
    pushErr(errors, `${path}.orgId`, "expected string or null");
  }
  if (!inRange(c.rank, 0, 4)) pushErr(errors, `${path}.rank`, "expected rank in [0, 4]");
  if (!Array.isArray(c.concurrentTitles)) {
    pushErr(errors, `${path}.concurrentTitles`, "expected ConcurrentTitle[]");
  }
  if (!isNonEmptyString(c.locationId)) pushErr(errors, `${path}.locationId`, "expected locationId");
  if (!inRange(c.affinityToPlayer, -100, 100)) {
    pushErr(errors, `${path}.affinityToPlayer`, "expected -100..100");
  }
}

export function validateRosterData(input: unknown): ValidationResult<RosterData> {
  const errors: SchemaValidationError[] = [];
  if (!isRecord(input)) {
    pushErr(errors, "roster", "expected object");
    return { ok: false, errors };
  }
  if (!Array.isArray(input.characters) || input.characters.length === 0) {
    pushErr(errors, "roster.characters", "expected non-empty Character[]");
  } else {
    const ids = new Set<string>();
    for (let i = 0; i < input.characters.length; i++) {
      const c = input.characters[i];
      validateCharacterRecord(c, `roster.characters[${i}]`, errors);
      if (isRecord(c) && isNonEmptyString(c.id)) {
        if (ids.has(c.id)) {
          pushErr(errors, `roster.characters[${i}].id`, `duplicate character id "${c.id}"`);
        }
        ids.add(c.id);
      }
    }
  }

  if (input.initialMemoryEdges !== undefined) {
    if (!Array.isArray(input.initialMemoryEdges)) {
      pushErr(errors, "roster.initialMemoryEdges", "expected array");
    } else {
      for (let i = 0; i < input.initialMemoryEdges.length; i++) {
        const edge = input.initialMemoryEdges[i] as Partial<InitialMemoryEdgeDef>;
        const p = `roster.initialMemoryEdges[${i}]`;
        if (!isRecord(edge)) {
          pushErr(errors, p, "expected object");
          continue;
        }
        if (!isNonEmptyString(edge.fromCharId)) pushErr(errors, `${p}.fromCharId`, "expected string");
        if (!isNonEmptyString(edge.toCharId)) pushErr(errors, `${p}.toCharId`, "expected string");
        if (!isOneOf(edge.type, MEMORY_TYPES)) pushErr(errors, `${p}.type`, "invalid MemoryEdgeType");
        if (!isFiniteNumber(edge.weight)) pushErr(errors, `${p}.weight`, "expected weight");
        if (!isNonEmptyString(edge.noteKey)) pushErr(errors, `${p}.noteKey`, "expected noteKey");
      }
    }
  }

  if (input.compoundSurnames !== undefined) {
    validateStringArray(input.compoundSurnames, "roster.compoundSurnames", errors, false);
  }

  return errors.length === 0
    ? { ok: true, data: input as unknown as RosterData, errors }
    : { ok: false, errors };
}

export function validateMartialWarData(input: unknown): ValidationResult<MartialWarData> {
  const errors: SchemaValidationError[] = [];
  if (!isRecord(input)) {
    pushErr(errors, "martialWar", "expected object");
    return { ok: false, errors };
  }

  if (!Array.isArray(input.innerArts)) pushErr(errors, "martialWar.innerArts", "expected array");
  if (!Array.isArray(input.martialCards)) pushErr(errors, "martialWar.martialCards", "expected array");
  if (!Array.isArray(input.troopTypes) || input.troopTypes.length === 0) {
    pushErr(errors, "martialWar.troopTypes", "expected non-empty TroopTypeDef[]");
  } else {
    for (let i = 0; i < input.troopTypes.length; i++) {
      const t = input.troopTypes[i];
      if (!isRecord(t) || !isOneOf(t.id, TROOP_TYPES)) {
        pushErr(errors, `martialWar.troopTypes[${i}].id`, "invalid TroopType");
      }
    }
  }
  if (!Array.isArray(input.stratagems)) pushErr(errors, "martialWar.stratagems", "expected array");
  if (!Array.isArray(input.items)) {
    pushErr(errors, "martialWar.items", "expected array");
  } else {
    for (let i = 0; i < input.items.length; i++) {
      const it = input.items[i];
      const p = `martialWar.items[${i}]`;
      if (!isRecord(it)) {
        pushErr(errors, p, "expected object");
        continue;
      }
      if (!isNonEmptyString(it.id)) pushErr(errors, `${p}.id`, "expected id");
      if (!isNonEmptyString(it.name)) pushErr(errors, `${p}.name`, "expected name");
      if (!isOneOf(it.kind, ITEM_KINDS)) pushErr(errors, `${p}.kind`, "invalid item kind");
      if (!isFiniteNumber(it.basePrice) || it.basePrice < 0) {
        pushErr(errors, `${p}.basePrice`, "expected >= 0");
      }
    }
  }
  if (!Array.isArray(input.traits)) pushErr(errors, "martialWar.traits", "expected array");

  return errors.length === 0
    ? { ok: true, data: input as unknown as MartialWarData, errors }
    : { ok: false, errors };
}

export function validateNarrativeBank(input: unknown): ValidationResult<NarrativeBank> {
  const errors: SchemaValidationError[] = [];
  if (!isRecord(input) || !isRecord(input.templates)) {
    pushErr(errors, "narrative.templates", "expected Record<string, string>");
    return { ok: false, errors };
  }
  for (const [k, v] of Object.entries(input.templates)) {
    if (typeof v !== "string") {
      pushErr(errors, `narrative.templates.${k}`, "expected string template");
    }
  }
  return errors.length === 0
    ? { ok: true, data: input as unknown as NarrativeBank, errors }
    : { ok: false, errors };
}

export function validateCustomCharacterInput(
  input: unknown
): ValidationResult<CustomCharacterInput> {
  const errors: SchemaValidationError[] = [];
  if (!isRecord(input)) {
    pushErr(errors, "customCharacter", "expected object");
    return { ok: false, errors };
  }
  if (!isNonEmptyString(input.name)) pushErr(errors, "customCharacter.name", "expected name");
  if (input.surname !== undefined && typeof input.surname !== "string") {
    pushErr(errors, "customCharacter.surname", "expected string");
  }
  if (!isOneOf(input.gender, ["male", "female"] as const)) {
    pushErr(errors, "customCharacter.gender", 'expected "male" | "female"');
  }
  if (!inRange(input.age, 16, 80)) pushErr(errors, "customCharacter.age", "expected age in [16, 80]");
  validateStats(input.stats, "customCharacter.stats", errors);
  validateArts(input.arts, "customCharacter.arts", errors);
  validatePersonality(input.personality, "customCharacter.personality", errors);
  validatePortraitGene(input.portraitGene, "customCharacter.portraitGene", errors);
  if (!isOneOf(input.track, TRACKS)) pushErr(errors, "customCharacter.track", "invalid track");
  if (!isNonEmptyString(input.locationId)) {
    pushErr(errors, "customCharacter.locationId", "expected locationId");
  }
  return errors.length === 0
    ? { ok: true, data: input as unknown as CustomCharacterInput, errors }
    : { ok: false, errors };
}

export function validateEventScript(input: unknown, path = "event"): ValidationResult<EventScript> {
  const errors: SchemaValidationError[] = [];
  if (!isRecord(input)) {
    pushErr(errors, path, "expected EventScript object");
    return { ok: false, errors };
  }
  if (!isNonEmptyString(input.id)) pushErr(errors, `${path}.id`, "expected id");
  if (!isNonEmptyString(input.title)) pushErr(errors, `${path}.title`, "expected title");
  if (!isOneOf(input.category, EVENT_CATEGORIES)) {
    pushErr(errors, `${path}.category`, "invalid event category");
  }
  if (input.allowImprisoned !== undefined && typeof input.allowImprisoned !== "boolean") {
    pushErr(errors, `${path}.allowImprisoned`, "expected boolean");
  }
  if (input.allowTraveling !== undefined && typeof input.allowTraveling !== "boolean") {
    pushErr(errors, `${path}.allowTraveling`, "expected boolean");
  }
  errors.push(...validateTriggerExpr(input.trigger, `${path}.trigger`));
  if (input.scopes !== undefined) {
    if (!isRecord(input.scopes)) {
      pushErr(errors, `${path}.scopes`, "expected Record<string, ScopeSelector>");
    } else {
      for (const [alias, sel] of Object.entries(input.scopes)) {
        errors.push(...validateScopeSelector(sel, `${path}.scopes.${alias}`));
      }
    }
  }
  if (!Array.isArray(input.steps) || input.steps.length === 0) {
    pushErr(errors, `${path}.steps`, "expected non-empty EffectStmt[]");
  } else {
    for (let i = 0; i < input.steps.length; i++) {
      errors.push(...validateEffectStmt(input.steps[i], `${path}.steps[${i}]`));
    }
  }
  return errors.length === 0
    ? { ok: true, data: input as unknown as EventScript, errors }
    : { ok: false, errors };
}

export function validateEventFileData(
  input: unknown,
  fileName = "eventFile"
): ValidationResult<EventFileData> {
  const errors: SchemaValidationError[] = [];
  if (!isRecord(input) || !Array.isArray(input.events)) {
    pushErr(errors, `${fileName}.events`, "expected { events: EventScript[] }");
    return { ok: false, errors };
  }
  for (let i = 0; i < input.events.length; i++) {
    const res = validateEventScript(input.events[i], `${fileName}.events[${i}]`);
    errors.push(...res.errors);
  }
  return errors.length === 0
    ? { ok: true, data: input as unknown as EventFileData, errors }
    : { ok: false, errors };
}

export function validatePackBundle(input: unknown): ValidationResult<PackBundle> {
  const errors: SchemaValidationError[] = [];
  if (!isRecord(input)) {
    pushErr(errors, "bundle", "expected PackBundle object");
    return { ok: false, errors };
  }

  const mRes = validatePackManifest(input.manifest);
  const gRes = validateGeographyData(input.geography);
  const oRes = validateOrganizationsData(input.organizations);
  const rRes = validateRosterData(input.roster);
  const mwRes = validateMartialWarData(input.martialWar);
  const nRes = validateNarrativeBank(input.narrative);

  errors.push(...mRes.errors, ...gRes.errors, ...oRes.errors, ...rRes.errors, ...mwRes.errors, ...nRes.errors);

  if (!isRecord(input.eventFiles)) {
    pushErr(errors, "bundle.eventFiles", "expected Record<string, EventFileData>");
  } else if (mRes.ok && mRes.data) {
    for (const filePath of mRes.data.eventFiles) {
      const fileData = input.eventFiles[filePath];
      if (fileData === undefined) {
        pushErr(errors, `bundle.eventFiles["${filePath}"]`, "missing declared eventFile");
      } else {
        errors.push(...validateEventFileData(fileData, filePath).errors);
      }
    }
  }

  // Referential integrity checks (zero hardcoded IDs)
  if (gRes.ok && gRes.data && oRes.ok && oRes.data && rRes.ok && rRes.data) {
    const locIds = new Set(gRes.data.locations.map((l) => l.id));
    const orgIds = new Set(oRes.data.organizations.map((o) => o.id));
    const charIds = new Set((rRes.data.characters as Character[]).map((c) => c.id));

    for (let i = 0; i < oRes.data.organizations.length; i++) {
      const org = oRes.data.organizations[i]!;
      if (!locIds.has(org.hqLocationId)) {
        pushErr(errors, `organizations[${i}].hqLocationId`, `unknown location "${org.hqLocationId}"`);
      }
      if (org.leaderId !== null && !charIds.has(org.leaderId)) {
        pushErr(errors, `organizations[${i}].leaderId`, `unknown character "${org.leaderId}"`);
      }
    }

    for (let i = 0; i < rRes.data.characters.length; i++) {
      const ch = rRes.data.characters[i]!;
      if (!locIds.has(ch.locationId)) {
        pushErr(errors, `roster.characters[${i}].locationId`, `unknown location "${ch.locationId}"`);
      }
      if (ch.orgId !== null && !orgIds.has(ch.orgId)) {
        pushErr(errors, `roster.characters[${i}].orgId`, `unknown org "${ch.orgId}"`);
      }
    }

    if (rRes.data.initialMemoryEdges) {
      for (let i = 0; i < rRes.data.initialMemoryEdges.length; i++) {
        const edge = rRes.data.initialMemoryEdges[i]!;
        if (!charIds.has(edge.fromCharId)) {
          pushErr(errors, `roster.initialMemoryEdges[${i}].fromCharId`, `unknown char "${edge.fromCharId}"`);
        }
        if (!charIds.has(edge.toCharId)) {
          pushErr(errors, `roster.initialMemoryEdges[${i}].toCharId`, `unknown char "${edge.toCharId}"`);
        }
      }
    }
  }

  return errors.length === 0
    ? { ok: true, data: input as unknown as PackBundle, errors }
    : { ok: false, errors };
}
