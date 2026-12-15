// Pure deterministic grand diplomacy engine (Player & AI):
// War declaration, peace treaties, alliances, funding & trade embargoes.
// Zero imports from React, DOM, Canvas, WebGL, Audio, or MyGo IPC.
// Zero hardcoded pack/character/city/sect IDs or names.

import { t } from "../i18n/core";
import { appendChronicle, getEffectiveStats, hasRankAuthority } from "./characterStats";
import { DeterministicRNG } from "./rng";
import { getActionDay, setActionDay } from "./stateStore";
import type { Organization, WorldState } from "./types";

export type DiplomacyActionKind =
  | "declare_war"
  | "propose_peace"
  | "propose_alliance"
  | "break_alliance"
  | "fund_org"
  | "embargo_org";

export interface DiplomacyCheckResult {
  ok: boolean;
  reason?: string;
  costSilver: number;
}

export interface DiplomacyActionResult {
  ok: boolean;
  action: DiplomacyActionKind;
  targetOrgId: string;
  message: string;
  relationAfter?: number;
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

function syncRelation(a: Organization, b: Organization, nextVal: number): number {
  const clamped = Math.round(clamp(nextVal, -100, 100));
  a.relations[b.id] = clamped;
  b.relations[a.id] = clamped;
  return clamped;
}

function removeFromList(arr: string[], id: string): void {
  const idx = arr.indexOf(id);
  if (idx >= 0) arr.splice(idx, 1);
}

function addUnique(arr: string[], id: string): void {
  if (!arr.includes(id)) arr.push(id);
}

export function canExecuteDiplomacy(
  state: WorldState,
  actorCharId: string,
  targetOrgId: string,
  action: DiplomacyActionKind
): DiplomacyCheckResult {
  const actor = state.characters[actorCharId];
  if (!actor || !actor.orgId) {
    return { ok: false, reason: t("sim:diplomacy.noOrg"), costSilver: 0 };
  }
  const myOrg = state.organizations[actor.orgId];
  const targetOrg = state.organizations[targetOrgId];
  if (!myOrg || !targetOrg || myOrg.id === targetOrg.id) {
    return { ok: false, reason: t("sim:diplomacy.invalidTarget"), costSilver: 0 };
  }

  const isLeader = myOrg.leaderId === actor.id;
  const hasStatecraftAuthority =
    isLeader ||
    actor.rank >= 2 ||
    hasRankAuthority(state, actor, "diplomacy") ||
    hasRankAuthority(state, actor, "declare_war") ||
    hasRankAuthority(state, actor, "call_alliance");

  const atWar = myOrg.atWarWith.includes(targetOrg.id);
  const allied = myOrg.allies.includes(targetOrg.id);
  const rel = myOrg.relations[targetOrg.id] ?? 0;

  // Prevent same-day / rapid treaty ping-pong exploits (e.g. free ally <-> break alliance fame farming)
  if (actorCharId === state.playerCharId) {
    const cooldownKey = `dip_${action}_day_${targetOrg.id}`;
    const lastDay = getActionDay(state, cooldownKey);
    const isTreatyAction =
      action === "declare_war" ||
      action === "propose_peace" ||
      action === "propose_alliance" ||
      action === "break_alliance";
    const cooldownDays = isTreatyAction ? 7 : 1;
    if (typeof lastDay === "number" && state.totalDays - lastDay < cooldownDays) {
      const remaining = cooldownDays - (state.totalDays - lastDay);
      return {
        ok: false,
        reason: isTreatyAction
          ? t("sim:diplomacy.treatyCooldownDays", { days: remaining })
          : t("sim:diplomacy.actionCooldownToday"),
        costSilver: 0,
      };
    }
  }

  if (action === "declare_war") {
    if (!hasStatecraftAuthority) {
      return { ok: false, reason: t("sim:diplomacy.needRank2"), costSilver: 0 };
    }
    if (atWar) {
      return { ok: false, reason: t("sim:diplomacy.alreadyAtWar"), costSilver: 0 };
    }
    return { ok: true, costSilver: 0 };
  }

  if (action === "propose_peace") {
    if (!hasStatecraftAuthority) {
      return { ok: false, reason: t("sim:diplomacy.needRank2"), costSilver: 0 };
    }
    if (!atWar) {
      return { ok: false, reason: t("sim:diplomacy.notAtWar"), costSilver: 0 };
    }
    const eff = getEffectiveStats(state, actor);
    const costSilver = rel < -30 && eff.charm < 85 ? 200 : 0;
    if (actor.wealth < costSilver && myOrg.treasury < costSilver) {
      return {
        ok: false,
        reason: t("sim:diplomacy.insufficientSilver", { cost: costSilver }),
        costSilver,
      };
    }
    return { ok: true, costSilver };
  }

  if (action === "propose_alliance") {
    if (!hasStatecraftAuthority) {
      return { ok: false, reason: t("sim:diplomacy.needRank2"), costSilver: 0 };
    }
    if (atWar) {
      return { ok: false, reason: t("sim:diplomacy.cannotAllyAtWar"), costSilver: 0 };
    }
    if (allied) {
      return { ok: false, reason: t("sim:diplomacy.alreadyAllied"), costSilver: 0 };
    }
    const costSilver = rel >= 25 ? 0 : 300;
    if (actor.wealth < costSilver && myOrg.treasury < costSilver) {
      return {
        ok: false,
        reason: t("sim:diplomacy.insufficientSilver", { cost: costSilver }),
        costSilver,
      };
    }
    return { ok: true, costSilver };
  }

  if (action === "break_alliance") {
    if (!hasStatecraftAuthority) {
      return { ok: false, reason: t("sim:diplomacy.needRank2"), costSilver: 0 };
    }
    if (!allied) {
      return { ok: false, reason: t("sim:diplomacy.notAllied"), costSilver: 0 };
    }
    return { ok: true, costSilver: 0 };
  }

  if (action === "fund_org") {
    const costSilver = 250;
    if (actor.wealth < costSilver) {
      return {
        ok: false,
        reason: t("sim:diplomacy.insufficientSilver", { cost: costSilver }),
        costSilver,
      };
    }
    return { ok: true, costSilver };
  }

  // embargo_org
  const canEmbargo =
    hasStatecraftAuthority ||
    actor.track === "merchant" ||
    hasRankAuthority(state, actor, "embargo");
  if (!canEmbargo) {
    return { ok: false, reason: t("sim:diplomacy.needEmbargoAuth"), costSilver: 150 };
  }
  const costSilver = 150;
  if (actor.wealth < costSilver) {
    return {
      ok: false,
      reason: t("sim:diplomacy.insufficientSilver", { cost: costSilver }),
      costSilver,
    };
  }
  return { ok: true, costSilver };
}

function deductSilver(actor: { wealth: number }, org: Organization, amount: number): void {
  if (amount <= 0) return;
  if (actor.wealth >= amount) {
    actor.wealth -= amount;
  } else {
    org.treasury = Math.max(0, org.treasury - amount);
  }
}

export function declareWar(
  state: WorldState,
  targetOrgId: string,
  actorCharId: string = state.playerCharId
): DiplomacyActionResult {
  const check = canExecuteDiplomacy(state, actorCharId, targetOrgId, "declare_war");
  if (!check.ok) {
    return { ok: false, action: "declare_war", targetOrgId, message: check.reason ?? "" };
  }
  const actor = state.characters[actorCharId]!;
  const myOrg = state.organizations[actor.orgId!]!;
  const targetOrg = state.organizations[targetOrgId]!;

  removeFromList(myOrg.allies, targetOrg.id);
  removeFromList(targetOrg.allies, myOrg.id);
  addUnique(myOrg.atWarWith, targetOrg.id);
  addUnique(targetOrg.atWarWith, myOrg.id);

  const relAfter = syncRelation(myOrg, targetOrg, Math.min(-60, (myOrg.relations[targetOrg.id] ?? 0) - 45));
  state.statsCounters.warsDeclared += 1;
  setActionDay(state, `dip_declare_war_day_${targetOrg.id}`, state.totalDays);

  const msg = t("sim:diplomacy.warDeclared", { org: myOrg.name, target: targetOrg.name });
  appendChronicle(state, msg);
  state.gazette.push({
    id: `gaz_dip_war_${state.totalDays}_${state.gazette.length + 1}`,
    year: state.year,
    month: state.month,
    day: state.day,
    category: "war",
    templateKey: "diplomacy.war",
    params: { org: myOrg.name, target: targetOrg.name },
    text: msg,
  });

  return { ok: true, action: "declare_war", targetOrgId, message: msg, relationAfter: relAfter };
}

export function proposePeace(
  state: WorldState,
  targetOrgId: string,
  actorCharId: string = state.playerCharId
): DiplomacyActionResult {
  const check = canExecuteDiplomacy(state, actorCharId, targetOrgId, "propose_peace");
  if (!check.ok) {
    return { ok: false, action: "propose_peace", targetOrgId, message: check.reason ?? "" };
  }
  const actor = state.characters[actorCharId]!;
  const myOrg = state.organizations[actor.orgId!]!;
  const targetOrg = state.organizations[targetOrgId]!;

  deductSilver(actor, myOrg, check.costSilver);
  if (check.costSilver > 0) {
    targetOrg.treasury = clamp(targetOrg.treasury + check.costSilver, 0, 2_000_000);
  }

  removeFromList(myOrg.atWarWith, targetOrg.id);
  removeFromList(targetOrg.atWarWith, myOrg.id);
  const relAfter = syncRelation(myOrg, targetOrg, Math.max(-15, (myOrg.relations[targetOrg.id] ?? -50) + 35));
  setActionDay(state, `dip_propose_peace_day_${targetOrg.id}`, state.totalDays);

  const msg = t("sim:diplomacy.peaceSigned", { org: myOrg.name, target: targetOrg.name });
  appendChronicle(state, msg);
  state.gazette.push({
    id: `gaz_dip_peace_${state.totalDays}_${state.gazette.length + 1}`,
    year: state.year,
    month: state.month,
    day: state.day,
    category: "politics",
    templateKey: "diplomacy.peace",
    params: { org: myOrg.name, target: targetOrg.name },
    text: msg,
  });

  return { ok: true, action: "propose_peace", targetOrgId, message: msg, relationAfter: relAfter };
}

export function proposeAlliance(
  state: WorldState,
  targetOrgId: string,
  actorCharId: string = state.playerCharId
): DiplomacyActionResult {
  const check = canExecuteDiplomacy(state, actorCharId, targetOrgId, "propose_alliance");
  if (!check.ok) {
    return { ok: false, action: "propose_alliance", targetOrgId, message: check.reason ?? "" };
  }
  const actor = state.characters[actorCharId]!;
  const myOrg = state.organizations[actor.orgId!]!;
  const targetOrg = state.organizations[targetOrgId]!;

  deductSilver(actor, myOrg, check.costSilver);
  if (check.costSilver > 0) {
    targetOrg.treasury = clamp(targetOrg.treasury + check.costSilver, 0, 2_000_000);
  }

  addUnique(myOrg.allies, targetOrg.id);
  addUnique(targetOrg.allies, myOrg.id);
  const relAfter = syncRelation(myOrg, targetOrg, Math.max(65, (myOrg.relations[targetOrg.id] ?? 0) + 25));
  actor.fame = clamp(actor.fame + 25, 0, 100_000);
  setActionDay(state, `dip_propose_alliance_day_${targetOrg.id}`, state.totalDays);

  const msg = t("sim:diplomacy.allianceFormed", { org: myOrg.name, target: targetOrg.name });
  appendChronicle(state, msg);
  state.gazette.push({
    id: `gaz_dip_ally_${state.totalDays}_${state.gazette.length + 1}`,
    year: state.year,
    month: state.month,
    day: state.day,
    category: "politics",
    templateKey: "diplomacy.alliance",
    params: { org: myOrg.name, target: targetOrg.name },
    text: msg,
  });

  return { ok: true, action: "propose_alliance", targetOrgId, message: msg, relationAfter: relAfter };
}

export function breakAlliance(
  state: WorldState,
  targetOrgId: string,
  actorCharId: string = state.playerCharId
): DiplomacyActionResult {
  const check = canExecuteDiplomacy(state, actorCharId, targetOrgId, "break_alliance");
  if (!check.ok) {
    return { ok: false, action: "break_alliance", targetOrgId, message: check.reason ?? "" };
  }
  const actor = state.characters[actorCharId]!;
  const myOrg = state.organizations[actor.orgId!]!;
  const targetOrg = state.organizations[targetOrgId]!;

  removeFromList(myOrg.allies, targetOrg.id);
  removeFromList(targetOrg.allies, myOrg.id);
  const relAfter = syncRelation(myOrg, targetOrg, (myOrg.relations[targetOrg.id] ?? 40) - 45);
  actor.fame = Math.max(0, actor.fame - 15);
  setActionDay(state, `dip_break_alliance_day_${targetOrg.id}`, state.totalDays);

  const msg = t("sim:diplomacy.allianceBroken", { org: myOrg.name, target: targetOrg.name });
  appendChronicle(state, msg);
  return { ok: true, action: "break_alliance", targetOrgId, message: msg, relationAfter: relAfter };
}

export function fundOrganization(
  state: WorldState,
  targetOrgId: string,
  actorCharId: string = state.playerCharId
): DiplomacyActionResult {
  const check = canExecuteDiplomacy(state, actorCharId, targetOrgId, "fund_org");
  if (!check.ok) {
    return { ok: false, action: "fund_org", targetOrgId, message: check.reason ?? "" };
  }
  const actor = state.characters[actorCharId]!;
  const myOrg = state.organizations[actor.orgId!]!;
  const targetOrg = state.organizations[targetOrgId]!;

  actor.wealth = Math.max(0, actor.wealth - check.costSilver);
  targetOrg.treasury = clamp(targetOrg.treasury + check.costSilver, 0, 2_000_000);
  const relAfter = syncRelation(myOrg, targetOrg, (myOrg.relations[targetOrg.id] ?? 0) + 22);
  actor.fame = clamp(actor.fame + 15, 0, 100_000);
  setActionDay(state, `dip_fund_org_day_${targetOrg.id}`, state.totalDays);

  const msg = t("sim:diplomacy.orgFunded", {
    actor: actor.name,
    target: targetOrg.name,
    silver: check.costSilver,
  });
  appendChronicle(state, msg);
  return { ok: true, action: "fund_org", targetOrgId, message: msg, relationAfter: relAfter };
}

export function embargoOrganization(
  state: WorldState,
  targetOrgId: string,
  actorCharId: string = state.playerCharId
): DiplomacyActionResult {
  const check = canExecuteDiplomacy(state, actorCharId, targetOrgId, "embargo_org");
  if (!check.ok) {
    return { ok: false, action: "embargo_org", targetOrgId, message: check.reason ?? "" };
  }
  const actor = state.characters[actorCharId]!;
  const myOrg = state.organizations[actor.orgId!]!;
  const targetOrg = state.organizations[targetOrgId]!;

  actor.wealth = Math.max(0, actor.wealth - check.costSilver);
  const loss = Math.min(targetOrg.treasury, 220);
  targetOrg.treasury = Math.max(0, targetOrg.treasury - loss);
  const relAfter = syncRelation(myOrg, targetOrg, (myOrg.relations[targetOrg.id] ?? 0) - 20);
  setActionDay(state, `dip_embargo_org_day_${targetOrg.id}`, state.totalDays);

  const msg = t("sim:diplomacy.orgEmbargoed", {
    org: myOrg.name,
    target: targetOrg.name,
    loss,
  });
  appendChronicle(state, msg);
  state.gazette.push({
    id: `gaz_dip_emb_${state.totalDays}_${state.gazette.length + 1}`,
    year: state.year,
    month: state.month,
    day: state.day,
    category: "economy",
    templateKey: "diplomacy.embargo",
    params: { org: myOrg.name, target: targetOrg.name },
    text: msg,
  });

  return { ok: true, action: "embargo_org", targetOrgId, message: msg, relationAfter: relAfter };
}

export function resolveAiPeaceTreaties(state: WorldState, rng: DeterministicRNG): number {
  const orgs = Object.values(state.organizations).sort((a, b) => a.id.localeCompare(b.id));
  const seenPairs = new Set<string>();
  let treatiesSigned = 0;

  for (const a of orgs) {
    for (const enemyId of a.atWarWith.slice()) {
      const b = state.organizations[enemyId];
      if (!b) continue;
      const pairKey = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);

      const exhausted = a.treasury < 650 || b.treasury < 650;
      const peaceChance = exhausted ? 0.28 : 0.12;
      if (rng.next() < peaceChance) {
        removeFromList(a.atWarWith, b.id);
        removeFromList(b.atWarWith, a.id);
        syncRelation(a, b, Math.max(-20, (a.relations[b.id] ?? -60) + 30));
        treatiesSigned += 1;

        const text = t("sim:diplomacy.aiPeaceTreaty", { orgA: a.name, orgB: b.name });
        state.gazette.push({
          id: `gaz_ai_peace_${state.totalDays}_${state.gazette.length + 1}`,
          year: state.year,
          month: state.month,
          day: state.day,
          category: "politics",
          templateKey: "diplomacy.ai_peace",
          params: { orgA: a.name, orgB: b.name },
          text,
        });
      }
    }
  }

  return treatiesSigned;
}
