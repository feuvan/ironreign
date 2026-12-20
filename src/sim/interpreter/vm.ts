// Deterministic IronScript EventVM: evaluates eligible events, executes atomic effects,
// suspends/resumes choices and SimHooks continuations.
// Zero imports from React, DOM, Canvas, WebGL, Audio, or MyGo IPC.

import { t } from "../../i18n/core";
import { getRankTitle, grantConcurrentTitle } from "../career";
import { prepareLegacyInheritance } from "../memoryGraph";
import { defaultNarrativeProvider } from "../narrative";
import { DeterministicRNG } from "../rng";
import {
  cleanupCharacterWorldPresence,
  isCharacterImprisoned,
  nextMonotonicMemoryId,
  pushSimNotice,
  setCharacterImprisoned,
} from "../stateStore";
import { getCharacterPassAccessOrgIds, pathfind } from "../timeEngine";
import type {
  BattleSpec,
  DebateSpec,
  DuelSpec,
  EffectStmt,
  EventContinuation,
  EventScript,
  NarrativeProvider,
  PendingEventChoice,
  SimHooks,
  Squad,
  WorldState,
} from "../types";
import { resolveEventScopes, resolveSelectorFirstId } from "./scope";
import {
  evaluateTrigger,
  resolveChar,
  resolveCharId,
  resolveLocation,
  resolveLocationId,
  resolveOrg,
  resolveOrgId,
  type ScopeContext,
} from "./trigger";

export interface EligibleEventMatch {
  event: EventScript;
  scopeBindings: Record<string, string>;
}

export interface VMRunResult {
  status: "completed" | "paused_choice" | "suspended_hook" | "endgame";
  dialogueLines: Array<{ speakerId: string | null; speakerName: string; text: string }>;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function isUnsafeStateKey(key: string): boolean {
  return key === "__proto__" || key === "constructor" || key === "prototype";
}

/** Accepts `TroopStack[]` or a compact `Record<TroopType, number>` and returns sanitized stacks. */
function normalizeSpawnTroops(raw: unknown): Squad["troops"] {
  if (raw === undefined || raw === null) return undefined;
  const out: NonNullable<Squad["troops"]> = [];
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (!entry || typeof entry !== "object") continue;
      const stack = entry as { type?: unknown; count?: unknown; morale?: unknown };
      const count = Number(stack.count);
      if (typeof stack.type !== "string" || !Number.isFinite(count) || count < 0) continue;
      const morale = Number(stack.morale);
      out.push({
        type: stack.type as NonNullable<Squad["troops"]>[number]["type"],
        count: Math.floor(count),
        ...(stack.morale !== undefined && Number.isFinite(morale) && morale >= 0 ? { morale } : {}),
      });
    }
  } else if (typeof raw === "object") {
    for (const [type, value] of Object.entries(raw as Record<string, unknown>)) {
      const count = Number(value);
      if (isUnsafeStateKey(type) || !Number.isFinite(count) || count < 0) continue;
      out.push({ type: type as NonNullable<Squad["troops"]>[number]["type"], count: Math.floor(count) });
    }
  }
  return out.length > 0 ? out : undefined;
}

function makeCtx(state: WorldState, bindings: Record<string, string>): ScopeContext {
  const player = state.characters[state.playerCharId];
  return {
    actorId: state.playerCharId,
    locationId: player?.locationId,
    orgId: player?.orgId ?? null,
    bindings,
  };
}

export function evaluateEligibleEvents(
  state: WorldState,
  rng?: DeterministicRNG
): EligibleEventMatch[] {
  const player = state.characters[state.playerCharId];
  if (!player || !player.alive) {
    return [];
  }
  const playerImprisoned = isCharacterImprisoned(state, player.id);
  const playerSquad = state.squads[state.playerSquadId];
  const playerTraveling = Boolean(
    playerSquad &&
      playerSquad.path.length >= 2 &&
      playerSquad.edgeIndex < playerSquad.path.length - 1
  );

  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  const ctx = makeCtx(state, {});

  const sorted = state.events.slice().sort((a, b) => {
    const pa = a.priority ?? 0;
    const pb = b.priority ?? 0;
    if (pa !== pb) return pb - pa;
    return a.id.localeCompare(b.id);
  });

  const matches: EligibleEventMatch[] = [];
  for (const event of sorted) {
    if (playerImprisoned && !event.allowImprisoned) continue;
    if (playerTraveling && event.allowTraveling === false) continue;
    const lastFired = state.firedEvents[event.id];
    if (event.once && lastFired !== undefined) continue;
    if (
      event.cooldownDays !== undefined &&
      lastFired !== undefined &&
      state.totalDays - lastFired < event.cooldownDays
    ) {
      continue;
    }

    if (!evaluateTrigger(state, event.trigger, ctx, activeRng)) {
      continue;
    }

    const scopeBindings = resolveEventScopes(state, event, ctx, activeRng);
    if (scopeBindings === null) continue;

    matches.push({ event, scopeBindings });
  }

  state.rngState = activeRng.getState();
  return matches;
}

/** Size of the priority-ordered candidate pool sampled for regular (non-urgent) daily events. */
export const EVENT_CANDIDATE_POOL_SIZE = 6;

/**
 * Picks one event from the top `poolSize` priority-ordered eligible matches with linearly
 * decreasing rank weights (poolSize, poolSize-1, ..., 1): higher-priority events stay more likely,
 * yet a handful of always-eligible ambient events can no longer monopolize decades of play.
 * Consumes exactly one `rng.next()` draw.
 */
export function pickWeightedEventCandidate(
  eligible: readonly EligibleEventMatch[],
  rng: DeterministicRNG,
  poolSize: number = EVENT_CANDIDATE_POOL_SIZE
): EligibleEventMatch | undefined {
  if (eligible.length === 0) return undefined;
  const size = Math.max(1, Math.min(Math.floor(poolSize), eligible.length));
  const totalWeight = (size * (size + 1)) / 2;
  let roll = rng.next() * totalWeight;
  for (let i = 0; i < size; i++) {
    roll -= size - i;
    if (roll < 0) return eligible[i];
  }
  return eligible[size - 1] ?? eligible[0];
}

function renderParamsWithBindings(
  state: WorldState,
  params: Record<string, string | number> | undefined,
  ctx: ScopeContext
): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(ctx.bindings)) {
    const ch = state.characters[v];
    if (ch) {
      out[k] = ch.name;
      continue;
    }
    const loc = state.locations[v];
    if (loc) {
      out[k] = loc.name;
      continue;
    }
    const org = state.organizations[v];
    if (org) {
      out[k] = org.name;
      continue;
    }
    out[k] = v;
  }
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (typeof v === "string" && v.startsWith("$")) {
        const refId = ctx.bindings[v.slice(1)];
        if (refId) {
          out[k] =
            state.characters[refId]?.name ??
            state.locations[refId]?.name ??
            state.organizations[refId]?.name ??
            v;
          continue;
        }
      }
      out[k] = v;
    }
  }
  return out;
}

function runStepQueue(
  state: WorldState,
  event: EventScript,
  queue: EffectStmt[],
  queueIndex: number,
  topLevelResumeIndex: number,
  isTopLevel: boolean,
  ctx: ScopeContext,
  dialogueLines: Array<{ speakerId: string | null; speakerName: string; text: string }>,
  hooks: SimHooks | undefined,
  narrative: NarrativeProvider,
  rng: DeterministicRNG
): VMRunResult {
  let i = queueIndex;
  while (i < queue.length) {
    const stmt = queue[i]!;
    const currentTopIndex = isTopLevel ? i : topLevelResumeIndex;

    switch (stmt.op) {
      case "set_flag": {
        if (isUnsafeStateKey(stmt.flag)) break;
        state.flags[stmt.flag] = stmt.value;
        break;
      }
      case "set_var": {
        if (isUnsafeStateKey(stmt.name)) break;
        if (stmt.delta !== undefined) {
          const prev = Number(state.vars[stmt.name] ?? 0);
          state.vars[stmt.name] = prev + stmt.delta;
        } else if (stmt.value !== undefined) {
          state.vars[stmt.name] = stmt.value;
        }
        break;
      }
      case "modify_stat": {
        const ch = resolveChar(state, stmt.target, ctx);
        if (ch) {
          ch.stats[stmt.stat] = clamp(ch.stats[stmt.stat] + stmt.delta, 1, 100);
        }
        break;
      }
      case "modify_art": {
        const ch = resolveChar(state, stmt.target, ctx);
        if (ch) {
          ch.arts[stmt.art] = clamp(ch.arts[stmt.art] + stmt.delta, 1, 5);
        }
        break;
      }
      case "modify_health": {
        const ch = resolveChar(state, stmt.target, ctx);
        if (ch) {
          const minFloor = stmt.lethal === true || !ch.alive ? 0 : 1;
          ch.health = clamp(ch.health + stmt.delta, minFloor, ch.maxHealth);
          if (stmt.lethal === true && ch.health <= 0 && ch.alive) {
            ch.alive = false;
            cleanupCharacterWorldPresence(state, ch.id);
            if (ch.id === state.playerCharId) {
              prepareLegacyInheritance(state, ch.id, rng);
              state.pendingEvent = null;
              state.pendingContinuation = null;
              state.rngState = rng.getState();
              return { status: "completed", dialogueLines };
            }
          }
        }
        break;
      }
      case "modify_wealth": {
        const ch = resolveChar(state, stmt.target, ctx);
        if (ch) {
          ch.wealth = clamp(ch.wealth + stmt.delta, 0, 10_000_000);
        }
        break;
      }
      case "modify_affinity": {
        const ch = resolveChar(state, stmt.target, ctx);
        if (ch && ch.alive) {
          ch.affinityToPlayer = clamp(ch.affinityToPlayer + stmt.delta, -100, 100);
        }
        break;
      }
      case "modify_location": {
        const loc = resolveLocation(state, stmt.target, ctx);
        if (loc) {
          if (stmt.populationDelta !== undefined) {
            loc.population = clamp(loc.population + stmt.populationDelta, 100, 500_000);
          }
          if (stmt.prosperityDelta !== undefined) {
            loc.prosperity = clamp(loc.prosperity + stmt.prosperityDelta, 0, 100);
          }
          if (stmt.granaryDelta !== undefined) {
            loc.granary = clamp(loc.granary + stmt.granaryDelta, 0, 5_000_000);
          }
          if (stmt.orderDelta !== undefined) {
            loc.order = clamp(loc.order + stmt.orderDelta, 0, 100);
          }
          if (stmt.treasuryDelta !== undefined) {
            loc.treasury = clamp(loc.treasury + stmt.treasuryDelta, 0, 10_000_000);
          }
          if (stmt.ownerOrgRef !== undefined) {
            loc.ownerOrgId = resolveOrgId(state, stmt.ownerOrgRef, ctx);
          } else if (stmt.ownerOrgId !== undefined) {
            loc.ownerOrgId = stmt.ownerOrgId;
          }
        }
        break;
      }
      case "add_trait": {
        const ch = resolveChar(state, stmt.target, ctx);
        if (ch && !ch.traits.includes(stmt.trait)) {
          ch.traits.push(stmt.trait);
        }
        break;
      }
      case "remove_trait": {
        const ch = resolveChar(state, stmt.target, ctx);
        if (ch) {
          ch.traits = ch.traits.filter((t) => t !== stmt.trait);
        }
        break;
      }
      case "grant_item": {
        const ch = resolveChar(state, stmt.target, ctx);
        if (ch) {
          ch.treasures.push(stmt.itemId);
        }
        break;
      }
      case "remove_item": {
        const ch = resolveChar(state, stmt.target, ctx);
        if (ch) {
          const idx = ch.treasures.indexOf(stmt.itemId);
          if (idx >= 0) ch.treasures.splice(idx, 1);
        }
        break;
      }
      case "grant_card": {
        const ch = resolveChar(state, stmt.target, ctx);
        if (ch && !ch.martialCards.includes(stmt.cardId)) {
          ch.martialCards.push(stmt.cardId);
        }
        break;
      }
      case "grant_inner_art": {
        const ch = resolveChar(state, stmt.target, ctx);
        if (ch && !ch.innerArts.includes(stmt.innerArtId)) {
          ch.innerArts.push(stmt.innerArtId);
        }
        break;
      }
      case "add_memory": {
        const fromId = resolveCharId(state, stmt.from, ctx);
        const toId = resolveCharId(state, stmt.to, ctx);
        if (fromId && toId && fromId !== toId) {
          const fromChar = state.characters[fromId];
          const isGratitude =
            stmt.type === "saved_life" ||
            stmt.type === "mentored" ||
            stmt.type === "generous_gift";
          if (fromChar && !fromChar.alive && isGratitude) {
            break;
          }
          state.memoryGraph.push({
            id: nextMonotonicMemoryId(state),
            fromCharId: fromId,
            toCharId: toId,
            type: stmt.type,
            weight: stmt.weight,
            noteKey: stmt.noteKey,
            createdYear: state.year,
            createdMonth: state.month,
            createdDay: state.day,
          });
          state.statsCounters.memoryEdgesCreated += 1;
        }
        break;
      }
      case "set_imprisoned": {
        const ch = resolveChar(state, stmt.target, ctx);
        if (ch) {
          setCharacterImprisoned(state, ch.id, stmt.imprisoned, stmt.durationDays);
        }
        break;
      }
      case "change_track": {
        const ch = resolveChar(state, stmt.target, ctx);
        if (ch) {
          const prevRank = ch.rank;
          const prevOrgId = ch.orgId;
          const nextOrgId =
            stmt.orgRef !== undefined
              ? resolveOrgId(state, stmt.orgRef, ctx)
              : stmt.orgId !== undefined
              ? stmt.orgId
              : ch.orgId;
          const nextOrg = nextOrgId ? state.organizations[nextOrgId] : undefined;
          const resolvedTrack = nextOrg ? nextOrg.track : stmt.track;
          if (stmt.mode === "recruit") {
            ch.track = resolvedTrack;
            ch.orgId = nextOrgId;
            ch.rank = clamp(Math.max(0, prevRank - 1), 0, 4);
          } else if (stmt.mode === "retire") {
            ch.track = resolvedTrack;
            ch.orgId = nextOrgId;
            ch.rank = clamp(Math.min(2, Math.floor(ch.stats.martial / 35)), 0, 4);
          } else if (stmt.mode === "outlaw") {
            ch.track = resolvedTrack;
            ch.orgId = nextOrgId;
            ch.rank = clamp(
              Math.floor((ch.arts.stealth + ch.infamy / 25) / 2),
              0,
              4
            );
          } else {
            ch.track = resolvedTrack;
            ch.orgId = nextOrgId;
            const fallbackRank =
              stmt.rank !== undefined
                ? stmt.rank
                : ch.id !== state.playerCharId && prevRank >= 1
                ? Math.max(1, prevRank - 1)
                : 0;
            ch.rank = clamp(fallbackRank, 0, 4);
          }
          ch.title = getRankTitle(state, ch.track, ch.rank);

          if (prevOrgId !== nextOrgId) {
            if (state.activeMissions && state.activeMissions[ch.id]?.orgId !== nextOrgId) {
              delete state.activeMissions[ch.id];
            }
            if (nextOrgId && ch.concurrentTitles?.length) {
              ch.concurrentTitles = ch.concurrentTitles.filter((ct) => ct.orgId !== nextOrgId);
            }
          }

          if (prevOrgId && prevOrgId !== nextOrgId) {
            const prevOrg = state.organizations[prevOrgId];
            if (prevOrg && prevOrg.leaderId === ch.id) {
              const successor = Object.values(state.characters)
                .filter((c) => c.alive && c.orgId === prevOrgId && c.id !== ch.id)
                .sort((a, b) => b.rank - a.rank || b.fame - a.fame || a.id.localeCompare(b.id))[0];
              prevOrg.leaderId = successor ? successor.id : null;
              if (successor && successor.rank < 4) {
                successor.rank = 4;
                successor.title = getRankTitle(state, prevOrg.track, 4);
              }
            }
          }
        }
        break;
      }
      case "promote_rank": {
        const ch = resolveChar(state, stmt.target, ctx);
        if (ch) {
          ch.rank = clamp(ch.rank + (stmt.delta ?? 1), 0, 4);
        }
        break;
      }
      case "grant_concurrent_title": {
        const ch = resolveChar(state, stmt.target, ctx);
        const targetOrgId =
          stmt.orgRef !== undefined
            ? resolveOrgId(state, stmt.orgRef, ctx)
            : stmt.orgId ?? null;
        if (ch && targetOrgId) {
          grantConcurrentTitle(state, ch.id, targetOrgId, {
            ruleId: stmt.ruleId,
            titleName: stmt.titleName,
            bypassCost: stmt.bypassCost ?? true,
          });
        }
        break;
      }
      case "modify_org_relation": {
        const orgAId = resolveOrgId(state, stmt.orgARef, ctx);
        const orgBId = resolveOrgId(state, stmt.orgBRef, ctx);
        if (orgAId && orgBId && orgAId !== orgBId) {
          const orgA = state.organizations[orgAId];
          const orgB = state.organizations[orgBId];
          if (orgA && orgB) {
            const nextAB = clamp((orgA.relations[orgBId] ?? 0) + stmt.delta, -100, 100);
            const nextBA = clamp((orgB.relations[orgAId] ?? 0) + stmt.delta, -100, 100);
            orgA.relations[orgBId] = nextAB;
            orgB.relations[orgAId] = nextBA;
          }
        }
        break;
      }
      case "modify_org_resource": {
        const org = resolveOrg(state, stmt.orgRef, ctx);
        if (org) {
          if (stmt.treasuryDelta !== undefined) {
            org.treasury = clamp(org.treasury + stmt.treasuryDelta, 0, 10_000_000);
          }
          if (stmt.granaryDelta !== undefined) {
            org.granary = clamp(org.granary + stmt.granaryDelta, 0, 10_000_000);
          }
        }
        break;
      }
      case "emit_rumor": {
        const loc = stmt.locationRef
          ? resolveLocation(state, stmt.locationRef, ctx)
          : resolveLocation(state, undefined, ctx);
        const regionId = stmt.regionRef ?? loc?.regionId;
        const params = renderParamsWithBindings(state, stmt.params, ctx);
        const text = narrative.renderRumor(stmt.templateKey, params, {
          state,
          location: loc,
        });
        state.gazette.push({
          id: `gaz_${state.totalDays}_${state.gazette.length + 1}`,
          year: state.year,
          month: state.month,
          day: state.day,
          regionId,
          locationId: loc?.id,
          category: stmt.category ?? "rumor",
          templateKey: stmt.templateKey,
          params,
          text,
        });
        break;
      }
      case "move_actor": {
        const ch = resolveChar(state, stmt.target, ctx);
        const destId = stmt.locationRef
          ? resolveLocationId(state, stmt.locationRef, ctx)
          : stmt.locationId;
        if (ch && destId && state.locations[destId]) {
          ch.locationId = destId;
          if (ch.id === state.playerCharId) {
            const pSquad = state.squads[state.playerSquadId];
            const destLoc = state.locations[destId]!;
            if (pSquad) {
              pSquad.path = [destId];
              pSquad.edgeIndex = 0;
              pSquad.edgeProgress = 0;
              pSquad.destinationId = destId;
              pSquad.pos = { x: destLoc.x, y: destLoc.y };
            }
          }
        }
        break;
      }
      case "spawn_squad": {
        const resolvedOwner = resolveChar(state, stmt.ownerRef, ctx);
        const fromLoc =
          resolveLocation(state, stmt.fromRef, ctx) ??
          (resolvedOwner ? state.locations[resolvedOwner.locationId] : undefined);
        const toLoc = resolveLocation(state, stmt.toRef, ctx);
        if (resolvedOwner && fromLoc && toLoc) {
          let owner = resolvedOwner;
          if (owner.id === state.playerCharId && stmt.kind === "caravan") {
            const fallbackCourier =
              Object.values(ctx.bindings)
                .map((id) => state.characters[id])
                .find((c): c is NonNullable<typeof c> => Boolean(c && c.alive && c.id !== state.playerCharId)) ??
              Object.values(state.characters)
                .filter((c) => c.alive && c.id !== state.playerCharId)
                .sort((a, b) => a.id.localeCompare(b.id))[0];
            if (fallbackCourier) {
              owner = fallbackCourier;
            }
          }
          const mode =
            stmt.mode ??
            (stmt.kind === "martial" || stmt.kind === "assassin" ? "martial" : "regular");
          let squadPath: string[];
          if (fromLoc.id === toLoc.id) {
            squadPath = [fromLoc.id];
          } else {
            const passOrgs = getCharacterPassAccessOrgIds(state, owner.id);
            const found =
              pathfind(state, fromLoc.id, toLoc.id, mode, state.season, owner.orgId, passOrgs) ??
              pathfind(
                state,
                fromLoc.id,
                toLoc.id,
                mode,
                state.season,
                owner.orgId,
                Object.keys(state.organizations)
              ) ??
              pathfind(
                state,
                fromLoc.id,
                toLoc.id,
                "martial",
                state.season,
                owner.orgId,
                Object.keys(state.organizations)
              );
            squadPath = found && found.path.length >= 2 ? found.path : [fromLoc.id, toLoc.id];
          }
          let caravanCargo: Squad["cargo"] | undefined;
          if (stmt.kind === "caravan") {
            const goodId =
              fromLoc.specialtyGoods[0] ?? Object.keys(fromLoc.marketPrices ?? {})[0];
            if (goodId) {
              const unitPrice = Math.max(
                10,
                fromLoc.marketPrices?.[goodId] ?? state.items[goodId]?.basePrice ?? 40
              );
              const qty = Math.max(2, Math.min(6, Math.floor(180 / unitPrice)));
              const purchaseCost = unitPrice * qty;
              caravanCargo = {
                grain: 60,
                goods: { [goodId]: qty },
                silver: Math.max(40, 220 - purchaseCost),
                purchaseCost,
                originLocationId: fromLoc.id,
              };
            } else {
              caravanCargo = {
                grain: 60,
                goods: {},
                silver: 200,
                originLocationId: fromLoc.id,
              };
            }
          }
          const squadId = `sq_${state.totalDays}_${Object.keys(state.squads).length + 1}`;
          const newSquad: Squad = {
            id: squadId,
            name: t("sim:vm.spawnSquadName", { name: owner.name }),
            ownerCharId: owner.id,
            orgId: owner.orgId,
            kind: stmt.kind,
            mode,
            path: squadPath,
            edgeIndex: 0,
            edgeProgress: 0,
            pos: { x: fromLoc.x, y: fromLoc.y },
            destinationId: toLoc.id,
            cargo: caravanCargo,
            troops: normalizeSpawnTroops(stmt.troops),
            intent: stmt.intent ?? "patrol",
          };
          state.squads[squadId] = newSquad;
        }
        break;
      }
      case "dialogue": {
        const speaker = stmt.speakerRef
          ? resolveChar(state, stmt.speakerRef, ctx)
          : resolveChar(state, undefined, ctx);
        // Never allow an explicitly named dead NPC (e.g. executed in a preceding duel) to speak living dialogue
        if (stmt.speakerRef && (!speaker || !speaker.alive)) {
          break;
        }
        const params = renderParamsWithBindings(state, stmt.params, ctx);
        const loc = speaker ? state.locations[speaker.locationId] : undefined;
        const hasTpl = state.narrativeTemplates[stmt.templateKey] !== undefined;
        const text =
          hasTpl || !stmt.text
            ? narrative.renderDialogue(stmt.templateKey, params, {
                state,
                speaker,
                location: loc,
              })
            : stmt.text;
        dialogueLines.push({
          speakerId: speaker?.id ?? null,
          speakerName: speaker?.name ?? t("sim:vm.narrator"),
          text,
        });
        state.chronicleLog.push({
          year: state.year,
          month: state.month,
          day: state.day,
          text: speaker
            ? t("sim:vm.speakerDialogue", { speaker: speaker.name, text })
            : text,
        });
        break;
      }
      case "choice": {
        const visibleChoices: PendingEventChoice[] = [];
        const filteredOptionIndices: number[] = [];
        for (let idx = 0; idx < stmt.options.length; idx++) {
          const opt = stmt.options[idx]!;
          if (opt.condition && !evaluateTrigger(state, opt.condition, ctx, rng)) {
            continue;
          }
          const resolvedText =
            opt.textKey && state.narrativeTemplates[opt.textKey] !== undefined
              ? narrative.renderDialogue(
                  opt.textKey,
                  renderParamsWithBindings(state, undefined, ctx),
                  { state }
                )
              : opt.text ?? opt.textKey;
          visibleChoices.push({
            id: opt.id,
            textKey: opt.textKey,
            resolvedText,
          });
          filteredOptionIndices.push(idx);
        }

        if (visibleChoices.length === 0) {
          break;
        }

        const promptText =
          stmt.promptKey && state.narrativeTemplates[stmt.promptKey] !== undefined
            ? narrative.renderDialogue(
                stmt.promptKey,
                renderParamsWithBindings(state, undefined, ctx),
                { state }
              )
            : stmt.prompt;

        state.pendingEvent = {
          eventId: event.id,
          title: event.title,
          stepIndex: isTopLevel ? i : topLevelResumeIndex,
          scopeBindings: { ...ctx.bindings },
          dialogueLines: dialogueLines.slice(),
          promptText,
          choices: visibleChoices,
          filteredOptionIndices,
          activeBranch: isTopLevel ? undefined : queue.slice(),
          branchStepIndex: isTopLevel ? undefined : i,
        };
        state.speed = "paused";
        state.autoPauseReason = "event";
        state.rngState = rng.getState();
        return { status: "paused_choice", dialogueLines };
      }
      case "start_debate": {
        const targetId = resolveCharId(state, stmt.targetRef, ctx);
        if (targetId) {
          const remainingBranch = isTopLevel ? [] : queue.slice(i + 1);
          const cont: EventContinuation = {
            eventId: event.id,
            stepIndex: isTopLevel ? i + 1 : topLevelResumeIndex,
            scopeBindings: { ...ctx.bindings },
            onWinBranch: [...(stmt.onWin ?? []), ...remainingBranch],
            onLoseBranch: [...(stmt.onLose ?? []), ...remainingBranch],
          };
          const spec: DebateSpec = {
            targetCharId: targetId,
            topicKey: stmt.topicKey,
            stakes: stmt.stakes,
            stakeKind: stmt.stakeKind ?? "scripted",
          };
          if (hooks?.onStartDebate) {
            state.pendingContinuation = cont;
            state.pendingEvent = null;
            state.speed = "paused";
            state.autoPauseReason = "debate";
            state.rngState = rng.getState();
            hooks.onStartDebate(state, spec, cont);
            return { status: "suspended_hook", dialogueLines };
          }
          // Unmounted hook safe fallback in M1: resolve cleanly without hanging
        }
        break;
      }
      case "start_duel": {
        const enemyId = resolveCharId(state, stmt.enemyRef, ctx);
        if (enemyId) {
          const companionCharIds = (stmt.companionRefs ?? [])
            .map((r) => resolveCharId(state, r, ctx))
            .filter((x): x is string => Boolean(x));
          const remainingBranch = isTopLevel ? [] : queue.slice(i + 1);
          const cont: EventContinuation = {
            eventId: event.id,
            stepIndex: isTopLevel ? i + 1 : topLevelResumeIndex,
            scopeBindings: { ...ctx.bindings },
            onWinBranch: [...(stmt.onWin ?? []), ...remainingBranch],
            onLoseBranch: [...(stmt.onLose ?? []), ...remainingBranch],
            onDrawBranch: [...(stmt.onDraw ?? stmt.onLose ?? []), ...remainingBranch],
          };
          const spec: DuelSpec = {
            enemyCharIds: [enemyId],
            mode: stmt.mode ?? "duel",
            companionCharIds,
            locationId: ctx.locationId,
            ...(stmt.isSparring ? { isSparring: true } : {}),
          };
          if (hooks?.onStartDuel) {
            state.pendingContinuation = cont;
            state.pendingEvent = null;
            state.speed = "paused";
            state.autoPauseReason = "duel";
            state.rngState = rng.getState();
            hooks.onStartDuel(state, spec, cont);
            return { status: "suspended_hook", dialogueLines };
          }
        }
        break;
      }
      case "start_battle": {
        const locId =
          resolveLocationId(state, stmt.locationRef, ctx) ??
          state.characters[state.playerCharId]?.locationId;
        const attackerOrgId =
          resolveOrgId(state, stmt.attackerOrgRef, ctx) ??
          state.characters[state.playerCharId]?.orgId ??
          "";
        let defenderOrgId =
          resolveOrgId(state, stmt.defenderOrgRef, ctx) ??
          (locId ? state.locations[locId]?.ownerOrgId ?? "" : "");
        if (attackerOrgId && defenderOrgId === attackerOrgId) {
          const locOwner = locId ? state.locations[locId]?.ownerOrgId ?? "" : "";
          if (locOwner && locOwner !== attackerOrgId) {
            defenderOrgId = locOwner;
          } else {
            const rivalFallback = Object.values(state.organizations)
              .filter(
                (o) =>
                  o.id !== attackerOrgId &&
                  (o.track === "court" || o.track === "outlaw")
              )
              .sort((a, b) => b.treasury - a.treasury || a.id.localeCompare(b.id))[0];
            defenderOrgId = rivalFallback?.id ?? "";
          }
        }
        if (locId && (!attackerOrgId || defenderOrgId !== attackerOrgId)) {
          const remainingBranch = isTopLevel ? [] : queue.slice(i + 1);
          const cont: EventContinuation = {
            eventId: event.id,
            stepIndex: isTopLevel ? i + 1 : topLevelResumeIndex,
            scopeBindings: { ...ctx.bindings },
            onWinBranch: [...(stmt.onWin ?? []), ...remainingBranch],
            onLoseBranch: [...(stmt.onLose ?? []), ...remainingBranch],
          };
          const spec: BattleSpec = {
            attackerOrgId,
            defenderOrgId,
            locationId: locId,
            isSiege: stmt.isSiege ?? false,
            attackerCharId: state.playerCharId,
            defenderCharId: state.locations[locId]?.rulerCharId ?? undefined,
          };
          if (hooks?.onStartBattle) {
            state.pendingContinuation = cont;
            state.pendingEvent = null;
            state.speed = "paused";
            state.autoPauseReason = "battle";
            state.rngState = rng.getState();
            hooks.onStartBattle(state, spec, cont);
            return { status: "suspended_hook", dialogueLines };
          }
        }
        break;
      }
      case "trigger_endgame": {
        state.pendingEvent = null;
        state.speed = "paused";
        state.autoPauseReason = "endgame";
        state.rngState = rng.getState();
        hooks?.onTriggerEndgame?.(state, {
          track: stmt.track,
          endingKey: stmt.endingKey,
          championCharId: state.playerCharId,
        });
        return { status: "endgame", dialogueLines };
      }
      case "bind_scope": {
        const boundId = resolveSelectorFirstId(state, stmt.selector, ctx, rng);
        if (boundId) {
          ctx.bindings[stmt.as] = boundId;
        }
        break;
      }
      case "if": {
        const branch = evaluateTrigger(state, stmt.condition, ctx, rng)
          ? stmt.then
          : stmt.else ?? [];
        if (branch.length > 0) {
          const rest = isTopLevel ? [] : queue.slice(i + 1);
          const combined = [...branch, ...rest];
          const res = runStepQueue(
            state,
            event,
            combined,
            0,
            isTopLevel ? i + 1 : currentTopIndex,
            false,
            ctx,
            dialogueLines,
            hooks,
            narrative,
            rng
          );
          // The nested run already executed `rest` (sub-branch) and resumed the remaining
          // top-level steps (or suspended on a choice/hook), so never re-run them here.
          return res;
        }
        break;
      }
    }

    i += 1;
  }

  // If we were inside a sub-branch, resume top-level steps
  if (!isTopLevel && topLevelResumeIndex < event.steps.length) {
    return runStepQueue(
      state,
      event,
      event.steps,
      topLevelResumeIndex,
      event.steps.length,
      true,
      ctx,
      dialogueLines,
      hooks,
      narrative,
      rng
    );
  }

  state.pendingEvent = null;
  state.rngState = rng.getState();
  return { status: "completed", dialogueLines };
}

export function startEvent(
  state: WorldState,
  event: EventScript,
  scopeBindings: Record<string, string> = {},
  hooks?: SimHooks,
  narrative: NarrativeProvider = defaultNarrativeProvider,
  rng?: DeterministicRNG
): VMRunResult {
  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  state.firedEvents[event.id] = state.totalDays;
  const ctx = makeCtx(state, { ...scopeBindings });
  const dialogueLines: Array<{ speakerId: string | null; speakerName: string; text: string }> = [];

  return runStepQueue(
    state,
    event,
    event.steps,
    0,
    event.steps.length,
    true,
    ctx,
    dialogueLines,
    hooks,
    narrative,
    activeRng
  );
}

export function submitChoice(
  state: WorldState,
  choiceIndex: number,
  hooks?: SimHooks,
  narrative: NarrativeProvider = defaultNarrativeProvider,
  rng?: DeterministicRNG
): VMRunResult {
  const pending = state.pendingEvent;
  if (!pending) {
    throw new Error("submitChoice called with no pendingEvent");
  }
  const event = state.events.find((e) => e.id === pending.eventId);
  if (!event) {
    throw new Error(`Event "${pending.eventId}" not found in WorldState.events`);
  }
  const originalIdx = pending.filteredOptionIndices[choiceIndex];
  if (originalIdx === undefined) {
    throw new Error(`Invalid choiceIndex ${choiceIndex}`);
  }

  const choiceStmt =
    pending.activeBranch && pending.branchStepIndex !== undefined
      ? pending.activeBranch[pending.branchStepIndex]
      : event.steps[pending.stepIndex];

  if (!choiceStmt || choiceStmt.op !== "choice") {
    throw new Error(`Pending step is not a choice node in event "${event.id}"`);
  }
  const selectedOpt = choiceStmt.options[originalIdx];
  if (!selectedOpt) {
    throw new Error(`Option index ${originalIdx} missing in event "${event.id}"`);
  }

  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  const ctx = makeCtx(state, { ...pending.scopeBindings });

  let remainingInBranch: EffectStmt[] = [];
  let topLevelResumeIndex = pending.stepIndex + 1;
  if (pending.activeBranch && pending.branchStepIndex !== undefined) {
    remainingInBranch = pending.activeBranch.slice(pending.branchStepIndex + 1);
    topLevelResumeIndex = pending.stepIndex;
  }

  const combined = [...selectedOpt.effects, ...remainingInBranch];
  state.pendingEvent = null;

  return runStepQueue(
    state,
    event,
    combined,
    0,
    topLevelResumeIndex,
    false,
    ctx,
    [],
    hooks,
    narrative,
    activeRng
  );
}

export function resumeContinuation(
  state: WorldState,
  cont: EventContinuation,
  outcome: "win" | "lose" | "draw",
  hooks?: SimHooks,
  narrative: NarrativeProvider = defaultNarrativeProvider,
  rng?: DeterministicRNG
): VMRunResult {
  const event = state.events.find((e) => e.id === cont.eventId);
  if (!event) {
    state.pendingContinuation = null;
    return { status: "completed", dialogueLines: [] };
  }
  state.pendingContinuation = null;
  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  const ctx = makeCtx(state, { ...cont.scopeBindings });
  const branch =
    outcome === "win"
      ? cont.onWinBranch ?? []
      : outcome === "draw"
      ? cont.onDrawBranch ?? cont.onLoseBranch ?? []
      : cont.onLoseBranch ?? [];

  const res = runStepQueue(
    state,
    event,
    branch,
    0,
    cont.stepIndex,
    false,
    ctx,
    [],
    hooks,
    narrative,
    activeRng
  );
  if (res.status === "completed" && res.dialogueLines.length > 0) {
    const tail = res.dialogueLines[res.dialogueLines.length - 1]!;
    const noticeText = tail.speakerId
      ? t("sim:vm.speakerDialogue", { speaker: tail.speakerName, text: tail.text })
      : tail.text;
    pushSimNotice(state, noticeText, "wood_clack");
  }
  return res;
}
