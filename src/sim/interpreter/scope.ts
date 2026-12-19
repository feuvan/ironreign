// IronScript dynamic ScopeContext & selector queries (findCharacters, findLocations, findOrgs).
// Zero imports from React, DOM, Canvas, WebGL, Audio, or MyGo IPC.

import { DeterministicRNG } from "../rng";
import { isCharacterImprisoned } from "../stateStore";
import type {
  Character,
  EventScript,
  Location,
  Organization,
  ScopeSelector,
  WorldState,
} from "../types";
import {
  evaluateTrigger,
  resolveLocation,
  resolveLocationId,
  type ScopeContext,
} from "./trigger";

export type { ScopeContext } from "./trigger";

function euclideanDistance(a: Location, b: Location): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}

function getCharacterSortMetric(c: Character, sortBy: string): number {
  switch (sortBy) {
    case "martial":
    case "command":
    case "intellect":
    case "politics":
    case "charm":
      return c.stats[sortBy];
    case "combat":
    case "tactics":
    case "commerce":
    case "governance":
    case "rhetoric":
    case "stealth":
      return c.arts[sortBy];
    case "wealth":
      return c.wealth;
    case "fame":
      return c.fame;
    case "infamy":
      return c.infamy;
    case "affinityToPlayer":
      return c.affinityToPlayer;
    case "age":
      return c.age;
    case "rank":
      return c.rank;
    case "health":
      return c.health;
    default:
      return 0;
  }
}

function getLocationSortMetric(l: Location, sortBy: string): number {
  switch (sortBy) {
    case "population":
      return l.population;
    case "prosperity":
      return l.prosperity;
    case "order":
      return l.order;
    case "granary":
      return l.granary;
    case "treasury":
      return l.treasury;
    case "totalGarrison":
      return l.totalGarrison;
    default:
      return 0;
  }
}

function getOrgSortMetric(o: Organization, sortBy: string): number {
  switch (sortBy) {
    case "treasury":
      return o.treasury;
    case "granary":
      return o.granary;
    default:
      return 0;
  }
}

export function findCharacters(
  state: WorldState,
  selector: ScopeSelector,
  ctx: ScopeContext,
  rng?: DeterministicRNG
): Character[] {
  const sameLocId = selector.sameLocationAs
    ? resolveLocationId(state, selector.sameLocationAs, ctx)
    : undefined;
  const originLoc =
    selector.maxDistance !== undefined
      ? resolveLocation(state, selector.sameLocationAs ?? "this", ctx)
      : undefined;

  let list = Object.values(state.characters)
    .slice()
    .sort((a, b) => a.id.localeCompare(b.id))
    .filter(
      (ch) =>
        ch.alive &&
        (selector.allowImprisoned === true || !isCharacterImprisoned(state, ch.id))
    );

  if (selector.sameLocationAs) {
    if (!sameLocId) return [];
    list = list.filter((ch) => ch.locationId === sameLocId);
  }

  if (selector.maxDistance !== undefined) {
    if (!originLoc) return [];
    const maxDist = selector.maxDistance;
    list = list.filter((ch) => {
      const chLoc = state.locations[ch.locationId];
      return chLoc ? euclideanDistance(originLoc, chLoc) <= maxDist : false;
    });
  }

  if (selector.filter) {
    const expr = selector.filter;
    list = list.filter((ch) =>
      evaluateTrigger(
        state,
        expr,
        {
          actorId: ch.id,
          locationId: ch.locationId,
          orgId: ch.orgId,
          focusKind: "character",
          bindings: ctx.bindings,
        },
        rng
      )
    );
  }

  if (selector.sortBy) {
    const key = selector.sortBy;
    const asc = selector.sortOrder === "asc";
    list.sort((a, b) => {
      const va = getCharacterSortMetric(a, key);
      const vb = getCharacterSortMetric(b, key);
      if (va !== vb) return asc ? va - vb : vb - va;
      return a.id.localeCompare(b.id);
    });
  }

  if (selector.limit !== undefined && selector.limit >= 0) {
    list = list.slice(0, selector.limit);
  }

  return list;
}

export function findLocations(
  state: WorldState,
  selector: ScopeSelector,
  ctx: ScopeContext,
  rng?: DeterministicRNG
): Location[] {
  const sameLocId = selector.sameLocationAs
    ? resolveLocationId(state, selector.sameLocationAs, ctx)
    : undefined;
  const originLoc =
    selector.maxDistance !== undefined
      ? resolveLocation(state, selector.sameLocationAs ?? "this", ctx)
      : undefined;

  let list = Object.values(state.locations)
    .slice()
    .sort((a, b) => a.id.localeCompare(b.id));

  if (selector.sameLocationAs) {
    if (!sameLocId) return [];
    list = list.filter((loc) => loc.id === sameLocId);
  }

  if (selector.maxDistance !== undefined) {
    if (!originLoc) return [];
    const maxDist = selector.maxDistance;
    list = list.filter((loc) => euclideanDistance(originLoc, loc) <= maxDist);
  }

  if (selector.filter) {
    const expr = selector.filter;
    list = list.filter((loc) =>
      evaluateTrigger(
        state,
        expr,
        {
          actorId: loc.rulerCharId ?? ctx.actorId ?? state.playerCharId,
          locationId: loc.id,
          orgId: loc.ownerOrgId,
          focusKind: "location",
          bindings: ctx.bindings,
        },
        rng
      )
    );
  }

  if (selector.sortBy) {
    const key = selector.sortBy;
    const asc = selector.sortOrder === "asc";
    list.sort((a, b) => {
      const va = getLocationSortMetric(a, key);
      const vb = getLocationSortMetric(b, key);
      if (va !== vb) return asc ? va - vb : vb - va;
      return a.id.localeCompare(b.id);
    });
  }

  if (selector.limit !== undefined && selector.limit >= 0) {
    list = list.slice(0, selector.limit);
  }

  return list;
}

export function findOrgs(
  state: WorldState,
  selector: ScopeSelector,
  ctx: ScopeContext,
  rng?: DeterministicRNG
): Organization[] {
  let list = Object.values(state.organizations)
    .slice()
    .sort((a, b) => a.id.localeCompare(b.id));

  if (selector.filter) {
    const expr = selector.filter;
    list = list.filter((org) =>
      evaluateTrigger(
        state,
        expr,
        {
          actorId: org.leaderId ?? ctx.actorId ?? state.playerCharId,
          locationId: org.hqLocationId,
          orgId: org.id,
          focusKind: "org",
          bindings: ctx.bindings,
        },
        rng
      )
    );
  }

  if (selector.sortBy) {
    const key = selector.sortBy;
    const asc = selector.sortOrder === "asc";
    list.sort((a, b) => {
      const va = getOrgSortMetric(a, key);
      const vb = getOrgSortMetric(b, key);
      if (va !== vb) return asc ? va - vb : vb - va;
      return a.id.localeCompare(b.id);
    });
  }

  if (selector.limit !== undefined && selector.limit >= 0) {
    list = list.slice(0, selector.limit);
  }

  return list;
}

export function resolveSelectorFirstId(
  state: WorldState,
  selector: ScopeSelector,
  ctx: ScopeContext,
  rng?: DeterministicRNG
): string | undefined {
  if (selector.target === "character") {
    return findCharacters(state, selector, ctx, rng)[0]?.id;
  }
  if (selector.target === "location") {
    return findLocations(state, selector, ctx, rng)[0]?.id;
  }
  return findOrgs(state, selector, ctx, rng)[0]?.id;
}

export function resolveEventScopes(
  state: WorldState,
  event: EventScript,
  ctx: ScopeContext,
  rng?: DeterministicRNG
): Record<string, string> | null {
  const bindings: Record<string, string> = { ...ctx.bindings };
  if (!event.scopes) return bindings;

  for (const [alias, selector] of Object.entries(event.scopes)) {
    const id = resolveSelectorFirstId(
      state,
      selector,
      { ...ctx, bindings },
      rng
    );
    if (!id) {
      return null;
    }
    bindings[alias] = id;
  }
  return bindings;
}
