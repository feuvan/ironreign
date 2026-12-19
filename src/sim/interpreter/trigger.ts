// IronScript boolean TriggerExpr AST evaluator and reference resolver.
// Zero imports from React, DOM, Canvas, WebGL, Audio, or MyGo IPC.

import { DeterministicRNG } from "../rng";
import { isCharacterImprisoned } from "../stateStore";
import type {
  Character,
  Location,
  Organization,
  TriggerExpr,
  WorldState,
} from "../types";

export interface ScopeContext {
  actorId?: string;
  locationId?: string;
  orgId?: string | null;
  focusKind?: "character" | "location" | "org";
  bindings: Record<string, string>;
}

export function resolveCharId(
  state: WorldState,
  ref: string | undefined,
  ctx: ScopeContext
): string | undefined {
  if (!ref || ref === "this" || ref === "actor" || ref === "root") {
    return ctx.actorId ?? state.playerCharId;
  }
  if (ref === "player") {
    return state.playerCharId;
  }
  const clean = ref.startsWith("$") ? ref.slice(1) : ref;
  const bound = ctx.bindings[clean] ?? ctx.bindings[ref];
  if (bound && state.characters[bound]) {
    return bound;
  }
  if (state.characters[ref]) {
    return ref;
  }
  return bound;
}

export function resolveChar(
  state: WorldState,
  ref: string | undefined,
  ctx: ScopeContext
): Character | undefined {
  const id = resolveCharId(state, ref, ctx);
  return id ? state.characters[id] : undefined;
}

export function resolveLocationId(
  state: WorldState,
  ref: string | undefined,
  ctx: ScopeContext
): string | undefined {
  if (!ref || ref === "this" || ref === "current") {
    if (ctx.locationId && state.locations[ctx.locationId]) return ctx.locationId;
    const actor = resolveChar(state, undefined, ctx);
    return actor?.locationId;
  }
  if (ref === "player" || ref === "player_location") {
    return state.characters[state.playerCharId]?.locationId;
  }
  const clean = ref.startsWith("$") ? ref.slice(1) : ref;
  const bound = ctx.bindings[clean] ?? ctx.bindings[ref];
  if (bound) {
    if (state.locations[bound]) return bound;
    const boundChar = state.characters[bound];
    if (boundChar) return boundChar.locationId;
    const boundOrg = state.organizations[bound];
    if (boundOrg) return boundOrg.hqLocationId;
  }
  if (state.locations[ref]) return ref;
  const asChar = state.characters[ref];
  if (asChar) return asChar.locationId;
  const asOrg = state.organizations[ref];
  if (asOrg) return asOrg.hqLocationId;
  return undefined;
}

export function resolveLocation(
  state: WorldState,
  ref: string | undefined,
  ctx: ScopeContext
): Location | undefined {
  const id = resolveLocationId(state, ref, ctx);
  return id ? state.locations[id] : undefined;
}

export function resolveOrgId(
  state: WorldState,
  ref: string | undefined,
  ctx: ScopeContext
): string | null {
  if (!ref || ref === "this") {
    if (ctx.orgId !== undefined) return ctx.orgId;
    return resolveChar(state, undefined, ctx)?.orgId ?? null;
  }
  if (ref === "player" || ref === "player_org") {
    return state.characters[state.playerCharId]?.orgId ?? null;
  }
  const clean = ref.startsWith("$") ? ref.slice(1) : ref;
  const bound = ctx.bindings[clean] ?? ctx.bindings[ref];
  if (bound) {
    if (state.organizations[bound]) return bound;
    const boundChar = state.characters[bound];
    if (boundChar) return boundChar.orgId;
    const boundLoc = state.locations[bound];
    if (boundLoc) return boundLoc.ownerOrgId;
  }
  if (state.organizations[ref]) return ref;
  const asChar = state.characters[ref];
  if (asChar) return asChar.orgId;
  const asLoc = state.locations[ref];
  if (asLoc) return asLoc.ownerOrgId;
  return null;
}

export function resolveOrg(
  state: WorldState,
  ref: string | undefined,
  ctx: ScopeContext
): Organization | undefined {
  const id = resolveOrgId(state, ref, ctx);
  return id ? state.organizations[id] : undefined;
}

function compareNumbers(
  actual: number,
  cmp: "eq" | "neq" | "gt" | "gte" | "lt" | "lte",
  target: number
): boolean {
  switch (cmp) {
    case "eq":
      return actual === target;
    case "neq":
      return actual !== target;
    case "gt":
      return actual > target;
    case "gte":
      return actual >= target;
    case "lt":
      return actual < target;
    case "lte":
      return actual <= target;
  }
}

function inferEntityDomain(
  state: WorldState,
  ref: string | undefined,
  ctx: ScopeContext
): "character" | "location" | "org" {
  if (!ref || ref === "this") {
    return ctx.focusKind ?? "character";
  }
  if (ref === "player" || ref === "actor" || ref === "root") return "character";
  if (ref === "player_org") return "org";
  if (ref === "player_location" || ref === "current") return "location";
  const clean = ref.startsWith("$") ? ref.slice(1) : ref;
  const bound = ctx.bindings[clean] ?? ctx.bindings[ref];
  const probe = bound ?? ref;
  if (state.organizations[probe]) return "org";
  if (state.locations[probe]) return "location";
  if (state.characters[probe]) return "character";
  return ctx.focusKind ?? "character";
}

export function resolveEntityIdByDomain(
  state: WorldState,
  ref: string | undefined,
  domain: "character" | "location" | "org",
  ctx: ScopeContext
): string | null | undefined {
  if (domain === "org") return resolveOrgId(state, ref, ctx);
  if (domain === "location") return resolveLocationId(state, ref, ctx);
  return resolveCharId(state, ref, ctx);
}

export function evaluateTrigger(
  state: WorldState,
  expr: TriggerExpr,
  ctx: ScopeContext,
  rng?: DeterministicRNG
): boolean {
  switch (expr.op) {
    case "all":
      return expr.clauses.every((c) => evaluateTrigger(state, c, ctx, rng));
    case "any":
      return expr.clauses.some((c) => evaluateTrigger(state, c, ctx, rng));
    case "not":
      return !evaluateTrigger(state, expr.clause, ctx, rng);
    case "season_in":
      return expr.seasons.includes(state.season);
    case "month_eq":
      return state.month === expr.month;
    case "year_gte":
      return state.year >= expr.year;
    case "flag_is":
      return Boolean(state.flags[expr.flag]) === expr.value;
    case "stat_gte": {
      const ch = resolveChar(state, expr.target, ctx);
      return ch ? ch.stats[expr.stat] >= expr.value : false;
    }
    case "art_gte": {
      const ch = resolveChar(state, expr.target, ctx);
      return ch ? ch.arts[expr.art] >= expr.value : false;
    }
    case "track_is": {
      if ((!expr.target || expr.target === "this") && ctx.focusKind === "org") {
        const org = resolveOrg(state, undefined, ctx);
        return org ? org.track === expr.track : false;
      }
      if (expr.target && inferEntityDomain(state, expr.target, ctx) === "org") {
        const org = resolveOrg(state, expr.target, ctx);
        return org ? org.track === expr.track : false;
      }
      const ch = resolveChar(state, expr.target, ctx);
      return ch ? ch.track === expr.track : false;
    }
    case "rank_gte": {
      const ch = resolveChar(state, expr.target, ctx);
      return ch ? ch.rank >= expr.rank : false;
    }
    case "has_trait": {
      const ch = resolveChar(state, expr.target, ctx);
      return ch ? ch.traits.includes(expr.trait) : false;
    }
    case "has_item": {
      const ch = resolveChar(state, expr.target, ctx);
      if (!ch) return false;
      return (
        ch.treasures.includes(expr.itemId) ||
        ch.equippedWeaponId === expr.itemId ||
        ch.equippedArmorId === expr.itemId ||
        ch.equippedSteedId === expr.itemId
      );
    }
    case "location_tag": {
      const loc = resolveLocation(state, expr.target, ctx);
      return loc ? loc.tags.includes(expr.tag) : false;
    }
    case "memory_exists": {
      const fromId = resolveCharId(state, expr.from, ctx);
      if (!fromId) return false;
      const toId = expr.to ? resolveCharId(state, expr.to, ctx) : undefined;
      const minW = expr.minWeight ?? 0;
      return state.memoryGraph.some(
        (m) =>
          m.fromCharId === fromId &&
          (toId === undefined || m.toCharId === toId) &&
          m.type === expr.edgeType &&
          m.weight >= minW
      );
    }
    case "var_cmp": {
      const actual = state.vars[expr.name] ?? 0;
      const target = expr.value;
      switch (expr.cmp) {
        case "eq":
          return actual === target;
        case "neq":
          return actual !== target;
        case "gt":
          return Number(actual) > Number(target);
        case "gte":
          return Number(actual) >= Number(target);
        case "lt":
          return Number(actual) < Number(target);
        case "lte":
          return Number(actual) <= Number(target);
      }
      return false;
    }
    case "rng_lt": {
      const activeRng = rng ?? new DeterministicRNG(state.rngState);
      return activeRng.next() < expr.threshold;
    }
    case "is_player": {
      const id = resolveCharId(state, expr.target, ctx);
      return id === state.playerCharId;
    }
    case "alive": {
      const ch = resolveChar(state, expr.target, ctx);
      return Boolean(ch && ch.alive);
    }
    case "same_location": {
      const locA = resolveLocationId(state, expr.a, ctx);
      const locB = resolveLocationId(state, expr.b, ctx);
      return Boolean(locA && locB && locA === locB);
    }
    case "not_same_entity": {
      const domain = inferEntityDomain(state, expr.rightRef, ctx);
      const rightId = resolveEntityIdByDomain(state, expr.rightRef, domain, ctx);
      if (!rightId) return true;
      const leftId = resolveEntityIdByDomain(state, expr.leftRef, domain, ctx);
      return leftId !== rightId;
    }
    case "org_track_is": {
      const org = resolveOrg(state, expr.orgRef, ctx);
      return org ? org.track === expr.track : false;
    }
    case "org_at_war": {
      const org = resolveOrg(state, expr.orgRef, ctx);
      if (!org) return false;
      if (expr.targetOrgRef) {
        const targetId = resolveOrgId(state, expr.targetOrgRef, ctx);
        if (!targetId) return false;
        const targetOrg = state.organizations[targetId];
        return (
          org.atWarWith.includes(targetId) ||
          Boolean(targetOrg?.atWarWith.includes(org.id))
        );
      }
      return org.atWarWith.length > 0;
    }
    case "org_relation_cmp": {
      const orgA = resolveOrg(state, expr.orgARef, ctx);
      const orgBId = resolveOrgId(state, expr.orgBRef, ctx);
      if (!orgA || !orgBId) return false;
      const rel = orgA.id === orgBId ? 100 : (orgA.relations[orgBId] ?? 0);
      return compareNumbers(rel, expr.cmp, expr.value);
    }
    case "char_metric_cmp": {
      const ch = resolveChar(state, expr.target, ctx);
      if (!ch) return false;
      const val =
        expr.metric === "wealth"
          ? ch.wealth
          : expr.metric === "fame"
          ? ch.fame
          : expr.metric === "infamy"
          ? ch.infamy
          : expr.metric === "affinity"
          ? ch.affinityToPlayer
          : expr.metric === "health"
          ? ch.health
          : ch.age;
      return compareNumbers(val, expr.cmp, expr.value);
    }
    case "location_metric_cmp": {
      const loc = resolveLocation(state, expr.target, ctx);
      if (!loc) return false;
      return compareNumbers(loc[expr.metric], expr.cmp, expr.value);
    }
    case "personality_gte": {
      const ch = resolveChar(state, expr.target, ctx);
      return ch ? ch.personality[expr.trait] >= expr.value : false;
    }
    case "is_imprisoned": {
      const ch = resolveChar(state, expr.target, ctx);
      if (!ch) return false;
      const expected = expr.value ?? true;
      return isCharacterImprisoned(state, ch.id) === expected;
    }
    case "is_traveling": {
      const sq = state.squads[state.playerSquadId];
      const traveling = Boolean(sq && sq.path.length >= 2 && sq.edgeIndex < sq.path.length - 1);
      const expected = expr.value ?? true;
      return traveling === expected;
    }
  }
}
