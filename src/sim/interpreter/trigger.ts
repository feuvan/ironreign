// IronScript boolean TriggerExpr AST evaluator and reference resolver.
// Zero imports from React, DOM, Canvas, WebGL, Audio, or MyGo IPC.

import { DeterministicRNG } from "../rng";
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
    case "personality_gte": {
      const ch = resolveChar(state, expr.target, ctx);
      return ch ? ch.personality[expr.trait] >= expr.value : false;
    }
  }
}
