// Pure deterministic grand diplomacy engine (Player & AI):
// War declaration, peace treaties, alliances, funding & trade embargoes.
// Zero imports from React, DOM, Canvas, WebGL, Audio, or MyGo IPC.
// Zero hardcoded pack/character/city/sect IDs or names.

import { t } from "../i18n/core";
import { appendChronicle, getEffectiveStats, hasRankAuthority } from "./characterStats";
import {
  areCoalitionPartners,
  canRequestAlliedAid,
  canSowDiscord,
  getEligibleAlliedAidTargets,
  peelOrgFromCoalition,
  requestAlliedAid,
  sowDiscordBetweenOrgs,
} from "./coalition";
import { getAccoladeModifiers, getFactionOfficeModifiers } from "./dayinCanon";
import { isCharacterOrgSovereign } from "./honorifics";
import { DeterministicRNG } from "./rng";
import { getActionDay, isCharacterImprisoned, setActionDay } from "./stateStore";
import type { Character, FactionOfficeId, Organization, WorldState } from "./types";

export {
  canRequestAlliedAid,
  canSowDiscord,
  getEligibleAlliedAidTargets,
  requestAlliedAid,
  sowDiscordBetweenOrgs,
};
export type {
  AlliedAidCheckResult,
  AlliedAidResult,
  SowDiscordCheckResult,
  SowDiscordResult,
} from "./coalition";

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

export interface DiplomacyAcceptanceEvaluation {
  accepted: boolean;
  score: number;
  requiredScore: number;
  costSilver: number;
  powerRatio: number;
  hasBloodFeud: boolean;
  courtOutlawConflict: boolean;
  reason?: string;
}

function computeOrgStrategicPower(state: WorldState, orgId: string): number {
  const org = state.organizations[orgId];
  if (!org) return 1000;
  let garrisonSum = 0;
  let locCount = 0;
  for (const loc of Object.values(state.locations)) {
    if (loc.ownerOrgId === orgId) {
      garrisonSum += loc.totalGarrison;
      locCount += 1;
    }
  }
  const leader = org.leaderId ? state.characters[org.leaderId] : undefined;
  const trackPrestige =
    org.track === "sect"
      ? 2400 + (leader ? leader.stats.martial * 22 + leader.fame * 2 : 1200)
      : org.track === "merchant"
      ? 2200 + Math.round(org.treasury * 0.65)
      : org.track === "outlaw"
      ? 1600 + (leader ? leader.stats.martial * 15 : 800)
      : 800;
  return Math.max(
    600,
    garrisonSum + Math.round(org.treasury * 0.2) + locCount * 240 + trackPrestige
  );
}

function hasSevereOrgBloodFeud(
  state: WorldState,
  actorId: string,
  myOrg: Organization,
  targetOrg: Organization
): boolean {
  const myPrincipals = new Set<string>([actorId]);
  if (myOrg.leaderId) myPrincipals.add(myOrg.leaderId);
  const targetPrincipals = new Set<string>();
  if (targetOrg.leaderId) targetPrincipals.add(targetOrg.leaderId);
  for (const ch of Object.values(state.characters)) {
    if (ch.alive && ch.orgId === targetOrg.id && ch.rank >= 4) {
      targetPrincipals.add(ch.id);
    }
  }
  if (targetPrincipals.size === 0) return false;

  return state.memoryGraph.some(
    (e) =>
      (e.type === "slain_kin_or_master" || (e.type === "betrayal" && e.weight >= 50)) &&
      e.weight >= 45 &&
      ((targetPrincipals.has(e.fromCharId) && myPrincipals.has(e.toCharId)) ||
        (myPrincipals.has(e.fromCharId) && targetPrincipals.has(e.toCharId)))
  );
}

function getEnvoyDiplomacyBonus(state: WorldState, envoy: Character | undefined): number {
  if (!envoy) return 0;
  const accoladeBonus = envoy.honoraryAccolade
    ? getAccoladeModifiers(envoy.honoraryAccolade).diplomacyPersuasionBonus
    : 0;
  let officeWeight = envoy.factionOfficeId
    ? getFactionOfficeModifiers(envoy.factionOfficeId).diplomacyWeightBonus
    : 0;
  const org = envoy.orgId ? state.organizations[envoy.orgId] : undefined;
  if (org?.officeHolders) {
    for (const [officeId, holderId] of Object.entries(org.officeHolders)) {
      if (!holderId) continue;
      const holder = state.characters[holderId];
      if (holder && holder.alive && holder.orgId === org.id) {
        officeWeight = Math.max(
          officeWeight,
          getFactionOfficeModifiers(officeId as FactionOfficeId).diplomacyWeightBonus
        );
      }
    }
  }
  return accoladeBonus + officeWeight;
}

export function evaluateDiplomacyAcceptance(
  state: WorldState,
  myOrgId: string,
  targetOrgId: string,
  action: "propose_peace" | "propose_alliance",
  actorCharId: string = state.playerCharId
): DiplomacyAcceptanceEvaluation {
  const myOrg = state.organizations[myOrgId];
  const targetOrg = state.organizations[targetOrgId];
  const actor = state.characters[actorCharId];
  if (!myOrg || !targetOrg) {
    return {
      accepted: false,
      score: 0,
      requiredScore: 0,
      costSilver: 0,
      powerRatio: 1,
      hasBloodFeud: false,
      courtOutlawConflict: false,
      reason: t("sim:diplomacy.invalidTarget"),
    };
  }

  const rel = myOrg.relations[targetOrg.id] ?? 0;
  const myPower = computeOrgStrategicPower(state, myOrg.id);
  const targetPower = computeOrgStrategicPower(state, targetOrg.id);
  const powerRatio = myPower / Math.max(100, targetPower);
  const hasBloodFeud = hasSevereOrgBloodFeud(state, actorCharId, myOrg, targetOrg);
  const courtOutlawConflict =
    (myOrg.track === "court" && targetOrg.track === "outlaw") ||
    (myOrg.track === "outlaw" && targetOrg.track === "court");
  const targetLeader = targetOrg.leaderId ? state.characters[targetOrg.leaderId] : undefined;
  const eff = actor ? getEffectiveStats(state, actor) : { charm: 60, politics: 60 };
  const envoyCanonBonus = getEnvoyDiplomacyBonus(state, actor);

  if (action === "propose_alliance") {
    if (hasBloodFeud) {
      return {
        accepted: false,
        score: -100,
        requiredScore: 22,
        costSilver: 0,
        powerRatio,
        hasBloodFeud: true,
        courtOutlawConflict,
        reason: t("sim:diplomacy.rejectBloodFeud", { target: targetOrg.name }),
      };
    }
    if (courtOutlawConflict) {
      return {
        accepted: false,
        score: -80,
        requiredScore: 22,
        costSilver: 0,
        powerRatio,
        hasBloodFeud: false,
        courtOutlawConflict: true,
        reason: t("sim:diplomacy.rejectCourtOutlaw", { target: targetOrg.name }),
      };
    }

    const powerTerm = clamp(Math.round((powerRatio - 1) * 16), -8, 20);
    const charmTerm = Math.round((eff.charm - 60) * 0.35);
    const personalityTerm = Math.round(
      (((targetLeader?.personality.kingly ?? 50) -
        (targetLeader?.personality.hegemon ?? 50)) *
        0.12)
    );
    const overextensionPenalty = targetOrg.allies.length * 4;
    const score =
      rel + powerTerm + charmTerm + personalityTerm + envoyCanonBonus - overextensionPenalty;
    const requiredScore = 15;
    const greedySurcharge = (targetLeader?.personality.greedy ?? 40) >= 65 ? 100 : 0;
    const costSilver =
      rel >= 35 ? 0 : rel >= 20 ? 200 + greedySurcharge : 350 + greedySurcharge;

    if (rel < 12 || score < requiredScore) {
      return {
        accepted: false,
        score,
        requiredScore,
        costSilver,
        powerRatio,
        hasBloodFeud: false,
        courtOutlawConflict: false,
        reason: t("sim:diplomacy.rejectLowRelation", { target: targetOrg.name, rel }),
      };
    }
    return {
      accepted: true,
      score,
      requiredScore,
      costSilver,
      powerRatio,
      hasBloodFeud: false,
      courtOutlawConflict: false,
    };
  }

  // propose_peace
  if (hasBloodFeud && powerRatio < 1.15 && targetOrg.treasury >= 600) {
    return {
      accepted: false,
      score: -100,
      requiredScore: 0,
      costSilver: 0,
      powerRatio,
      hasBloodFeud: true,
      courtOutlawConflict,
      reason: t("sim:diplomacy.rejectBloodFeud", { target: targetOrg.name }),
    };
  }

  if (
    powerRatio < 0.22 &&
    rel <= -85 &&
    targetOrg.treasury > 3000 &&
    (targetLeader?.personality.hegemon ?? 50) >= 85
  ) {
    return {
      accepted: false,
      score: -40,
      requiredScore: 0,
      costSilver: 0,
      powerRatio,
      hasBloodFeud,
      courtOutlawConflict,
      reason: t("sim:diplomacy.rejectHegemonAdvantage", { target: targetOrg.name }),
    };
  }

  let costSilver = 0;
  if (!(powerRatio >= 1.35 && rel >= -40)) {
    const rawIndemnity =
      200 +
      Math.max(0, -rel - 25) * 4 +
      Math.max(0, 1 - powerRatio) * 340 -
      Math.max(0, eff.charm - 70) * 3;
    costSilver = Math.round(clamp(rawIndemnity, 150, 900));
    if (rel >= -20 && powerRatio >= 1.0 && eff.charm >= 80) {
      costSilver = 0;
    }
  }

  const peaceScore = Math.round(
    rel +
      (powerRatio - 1) * 45 +
      (eff.charm - 60) * 0.35 +
      envoyCanonBonus +
      (costSilver >= 300 ? 25 : 0)
  );
  const requiredPeaceScore = -70;
  if (peaceScore < requiredPeaceScore) {
    return {
      accepted: false,
      score: peaceScore,
      requiredScore: requiredPeaceScore,
      costSilver,
      powerRatio,
      hasBloodFeud,
      courtOutlawConflict,
      reason: t("sim:diplomacy.rejectHegemonAdvantage", { target: targetOrg.name }),
    };
  }

  return {
    accepted: true,
    score: peaceScore,
    requiredScore: requiredPeaceScore,
    costSilver,
    powerRatio,
    hasBloodFeud,
    courtOutlawConflict,
  };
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
  if (isCharacterImprisoned(state, actor.id)) {
    return { ok: false, reason: t("sim:time.imprisonActionLocked"), costSilver: 0 };
  }
  const myOrg = state.organizations[actor.orgId];
  const targetOrg = state.organizations[targetOrgId];
  if (!myOrg || !targetOrg || myOrg.id === targetOrg.id) {
    return { ok: false, reason: t("sim:diplomacy.invalidTarget"), costSilver: 0 };
  }

  const isLeader = myOrg.leaderId === actor.id;
  const canDeclareWar =
    isLeader ||
    actor.rank >= 4 ||
    hasRankAuthority(state, actor, "declare_war") ||
    hasRankAuthority(state, actor, "challenge_sect") ||
    hasRankAuthority(state, actor, "uprising") ||
    hasRankAuthority(state, actor, "topple_court");
  const canNegotiateTreaty =
    isLeader ||
    actor.rank >= 3 ||
    hasRankAuthority(state, actor, "diplomacy") ||
    hasRankAuthority(state, actor, "call_alliance") ||
    hasRankAuthority(state, actor, "control_routes");
  const canFundFaction =
    isLeader ||
    actor.rank >= 2 ||
    hasRankAuthority(state, actor, "fund_faction") ||
    hasRankAuthority(state, actor, "diplomacy");

  const atWar = myOrg.atWarWith.includes(targetOrg.id);
  const allied = myOrg.allies.includes(targetOrg.id);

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
    if (!canDeclareWar) {
      return { ok: false, reason: t("sim:diplomacy.needWarAuth"), costSilver: 0 };
    }
    if (atWar) {
      return { ok: false, reason: t("sim:diplomacy.alreadyAtWar"), costSilver: 0 };
    }
    return { ok: true, costSilver: 0 };
  }

  if (action === "propose_peace") {
    if (!canNegotiateTreaty) {
      return { ok: false, reason: t("sim:diplomacy.needTreatyAuth"), costSilver: 0 };
    }
    if (!atWar) {
      return { ok: false, reason: t("sim:diplomacy.notAtWar"), costSilver: 0 };
    }
    const evalPeace = evaluateDiplomacyAcceptance(
      state,
      myOrg.id,
      targetOrg.id,
      "propose_peace",
      actor.id
    );
    if (!evalPeace.accepted) {
      return {
        ok: false,
        reason: evalPeace.reason,
        costSilver: evalPeace.costSilver,
      };
    }
    const costSilver = evalPeace.costSilver;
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
    if (!canNegotiateTreaty) {
      return { ok: false, reason: t("sim:diplomacy.needTreatyAuth"), costSilver: 0 };
    }
    if (atWar) {
      return { ok: false, reason: t("sim:diplomacy.cannotAllyAtWar"), costSilver: 0 };
    }
    if (allied) {
      return { ok: false, reason: t("sim:diplomacy.alreadyAllied"), costSilver: 0 };
    }
    const evalAlly = evaluateDiplomacyAcceptance(
      state,
      myOrg.id,
      targetOrg.id,
      "propose_alliance",
      actor.id
    );
    if (!evalAlly.accepted) {
      return {
        ok: false,
        reason: evalAlly.reason,
        costSilver: evalAlly.costSilver,
      };
    }
    const costSilver = evalAlly.costSilver;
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
    if (!canNegotiateTreaty) {
      return { ok: false, reason: t("sim:diplomacy.needTreatyAuth"), costSilver: 0 };
    }
    if (!allied) {
      return { ok: false, reason: t("sim:diplomacy.notAllied"), costSilver: 0 };
    }
    return { ok: true, costSilver: 0 };
  }

  if (action === "fund_org") {
    if (!canFundFaction) {
      return { ok: false, reason: t("sim:diplomacy.needFundAuth"), costSilver: 250 };
    }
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
    canNegotiateTreaty ||
    hasRankAuthority(state, actor, "embargo") ||
    (actor.track === "merchant" && actor.rank >= 2);
  const embargoCost = 220;
  if (!canEmbargo) {
    return { ok: false, reason: t("sim:diplomacy.needEmbargoAuth"), costSilver: embargoCost };
  }
  if (isOrgEmbargoedBy(state, targetOrg.id, myOrg.id)) {
    const remDays = Math.max(
      1,
      (targetOrg.embargoedBy?.[myOrg.id] ?? state.totalDays) - state.totalDays
    );
    return {
      ok: false,
      reason: t("sim:diplomacy.alreadyEmbargoed", { target: targetOrg.name, days: remDays }),
      costSilver: embargoCost,
    };
  }
  if (actor.wealth < embargoCost && myOrg.treasury < embargoCost) {
    return {
      ok: false,
      reason: t("sim:diplomacy.insufficientSilver", { cost: embargoCost }),
      costSilver: embargoCost,
    };
  }
  return { ok: true, costSilver: embargoCost };
}

export function isOrgEmbargoedBy(
  state: WorldState,
  targetOrgId: string,
  byOrgId: string
): boolean {
  const targetOrg = state.organizations[targetOrgId];
  const expiry = targetOrg?.embargoedBy?.[byOrgId];
  return typeof expiry === "number" && expiry >= state.totalDays;
}

function deductSilver(
  actor: { wealth: number },
  org: Organization,
  amount: number,
  preferOrgTreasury = false
): void {
  if (amount <= 0) return;
  if (preferOrgTreasury) {
    if (org.treasury >= amount) {
      org.treasury = Math.max(0, org.treasury - amount);
      return;
    }
    const fromOrg = Math.max(0, org.treasury);
    org.treasury = 0;
    actor.wealth = Math.max(0, actor.wealth - (amount - fromOrg));
    return;
  }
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
  if (areCoalitionPartners(state, myOrg.id, targetOrg.id)) {
    peelOrgFromCoalition(state, myOrg.id);
  }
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

  deductSilver(actor, myOrg, check.costSilver, true);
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

  deductSilver(actor, myOrg, check.costSilver, true);
  if (check.costSilver > 0) {
    targetOrg.treasury = clamp(targetOrg.treasury + check.costSilver, 0, 2_000_000);
  }

  addUnique(myOrg.allies, targetOrg.id);
  addUnique(targetOrg.allies, myOrg.id);
  if (state.activeCoalition) {
    if (
      state.activeCoalition.targetHegemonOrgId === myOrg.id &&
      state.activeCoalition.memberOrgIds.includes(targetOrg.id)
    ) {
      peelOrgFromCoalition(state, targetOrg.id);
    } else if (
      state.activeCoalition.targetHegemonOrgId === targetOrg.id &&
      state.activeCoalition.memberOrgIds.includes(myOrg.id)
    ) {
      peelOrgFromCoalition(state, myOrg.id);
    }
  }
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
  const prevRel = myOrg.relations[targetOrg.id] ?? 0;
  const relGain = prevRel >= 25 ? 8 : prevRel < -25 ? 12 : 15;
  const relAfter = syncRelation(myOrg, targetOrg, prevRel + relGain);
  actor.fame = clamp(actor.fame + 6, 0, 100_000);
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

  deductSilver(actor, myOrg, check.costSilver, true);
  const loss = Math.min(targetOrg.treasury, 220);
  targetOrg.treasury = Math.max(0, targetOrg.treasury - loss);
  targetOrg.embargoedBy = targetOrg.embargoedBy ?? {};
  targetOrg.embargoedBy[myOrg.id] = state.totalDays + 90;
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

export interface PoachEvaluation {
  ok: boolean;
  accepted: boolean;
  persuasionScore: number;
  resistance: number;
  resentmentDiscount: number;
  reason?: string;
}

export interface PoachCharacterResult {
  ok: boolean;
  poached: boolean;
  targetCharId: string;
  previousOrgId: string | null;
  newOrgId: string | null;
  patronPenalizedId: string | null;
  persuasionScore: number;
  resistance: number;
  message: string;
}

export function evaluatePoachCharacter(
  state: WorldState,
  targetCharId: string,
  envoyCharId: string = state.playerCharId
): PoachEvaluation {
  const envoy = state.characters[envoyCharId];
  const target = state.characters[targetCharId];
  if (!envoy || !envoy.alive || !envoy.orgId) {
    return {
      ok: false,
      accepted: false,
      persuasionScore: 0,
      resistance: 0,
      resentmentDiscount: 0,
      reason: t("sim:diplomacy.noOrg"),
    };
  }
  const myOrg = state.organizations[envoy.orgId];
  if (!myOrg || !target || !target.alive || target.id === envoy.id || target.orgId === envoy.orgId) {
    return {
      ok: false,
      accepted: false,
      persuasionScore: 0,
      resistance: 0,
      resentmentDiscount: 0,
      reason: t("sim:diplomacy.invalidTarget"),
    };
  }
  if (isCharacterImprisoned(state, envoy.id) || isCharacterImprisoned(state, target.id)) {
    return {
      ok: false,
      accepted: false,
      persuasionScore: 0,
      resistance: 0,
      resentmentDiscount: 0,
      reason: t("sim:time.imprisonActionLocked"),
    };
  }
  const targetOrg = target.orgId ? state.organizations[target.orgId] : undefined;
  if (targetOrg && (targetOrg.leaderId === target.id || isCharacterOrgSovereign(state, target.id))) {
    return {
      ok: false,
      accepted: false,
      persuasionScore: 0,
      resistance: 100,
      resentmentDiscount: 0,
      reason: t("sim:diplomacy.invalidTarget"),
    };
  }
  const hasSevereBloodFeud = state.memoryGraph.some(
    (m) =>
      m.fromCharId === target.id &&
      m.toCharId === envoy.id &&
      m.type === "slain_kin_or_master" &&
      m.weight >= 50
  );
  if (hasSevereBloodFeud) {
    return {
      ok: false,
      accepted: false,
      persuasionScore: -100,
      resistance: 100,
      resentmentDiscount: 0,
      reason: t("sim:diplomacy.rejectBloodFeud", { target: target.name }),
    };
  }

  const effEnvoy = getEffectiveStats(state, envoy);
  const envoyCanonBonus = getEnvoyDiplomacyBonus(state, envoy);
  const affinityTerm = clamp(Math.round(target.affinityToPlayer * 0.5), -20, 40);
  const persuasionScore = Math.round(
    effEnvoy.charm * 0.45 +
      effEnvoy.intellect * 0.2 +
      effEnvoy.politics * 0.15 +
      envoy.rank * 4 +
      affinityTerm +
      envoyCanonBonus
  );

  const baseResistance = Math.round(
    40 +
      target.rank * 10 +
      (target.personality.righteous + target.personality.kingly) * 0.18 +
      (target.factionOfficeId ? 10 : 0)
  );
  const resentmentDiscount = (target.officeResentment ?? 0) >= 60 ? 12 : 0;
  const resistance = Math.max(0, baseResistance - resentmentDiscount);
  const accepted = persuasionScore >= resistance;

  return {
    ok: true,
    accepted,
    persuasionScore,
    resistance,
    resentmentDiscount,
    ...(accepted ? {} : { reason: t("sim:rhetoric.debateLoseSummary", { target: target.name, player: envoy.name }) }),
  };
}

export function poachCharacter(
  state: WorldState,
  targetCharId: string,
  envoyCharId: string = state.playerCharId
): PoachCharacterResult {
  const evalRes = evaluatePoachCharacter(state, targetCharId, envoyCharId);
  const envoy = state.characters[envoyCharId];
  const target = state.characters[targetCharId];
  if (!evalRes.ok || !envoy || !envoy.orgId || !target) {
    return {
      ok: false,
      poached: false,
      targetCharId,
      previousOrgId: target?.orgId ?? null,
      newOrgId: envoy?.orgId ?? null,
      patronPenalizedId: null,
      persuasionScore: evalRes.persuasionScore,
      resistance: evalRes.resistance,
      message: evalRes.reason ?? t("sim:diplomacy.invalidTarget"),
    };
  }

  if (!evalRes.accepted) {
    return {
      ok: true,
      poached: false,
      targetCharId: target.id,
      previousOrgId: target.orgId,
      newOrgId: target.orgId,
      patronPenalizedId: null,
      persuasionScore: evalRes.persuasionScore,
      resistance: evalRes.resistance,
      message: evalRes.reason ?? t("sim:rhetoric.debateLoseSummary", { target: target.name, player: envoy.name }),
    };
  }

  const myOrg = state.organizations[envoy.orgId]!;
  const prevOrgId = target.orgId;
  const prevOrg = prevOrgId ? state.organizations[prevOrgId] : undefined;
  const prevRank = target.rank;
  const prevPatronId = target.patronCharId ?? null;

  if (prevOrg?.officeHolders && target.factionOfficeId) {
    if (prevOrg.officeHolders[target.factionOfficeId] === target.id) {
      delete prevOrg.officeHolders[target.factionOfficeId];
    }
  }
  if (prevOrgId) {
    for (const loc of Object.values(state.locations)) {
      if (loc.ownerOrgId === prevOrgId && loc.rulerCharId === target.id) {
        loc.rulerCharId = prevOrg?.leaderId ?? null;
      }
    }
  }

  target.orgId = myOrg.id;
  target.track = myOrg.track;
  target.rank = Math.min(2, target.rank);
  target.patronCharId = null;
  target.factionOfficeId = null;
  target.officeResentment = 0;
  target.concurrentTitles = (target.concurrentTitles ?? []).filter(
    (ct) => ct.orgId !== myOrg.id
  );
  if (state.activeMissions && state.activeMissions[target.id]) {
    delete state.activeMissions[target.id];
  }

  // Co-liability penalty on living non-sovereign patron still serving in previous org
  let patronPenalizedId: string | null = null;
  if (prevOrgId && prevPatronId) {
    const patron = state.characters[prevPatronId];
    if (
      patron &&
      patron.alive &&
      patron.orgId === prevOrgId &&
      !isCharacterOrgSovereign(state, patron.id)
    ) {
      patron.merit = Math.max(0, (patron.merit ?? 0) - 150);
      patron.wealth = Math.max(0, patron.wealth - 120);
      if (prevRank >= 2 && patron.rank > 0) {
        patron.rank -= 1;
      }
      patronPenalizedId = patron.id;
    }
  }

  const msg = t("sim:rhetoric.debateRecruited", {
    target: target.name,
    player: envoy.name,
  });
  appendChronicle(state, msg);

  return {
    ok: true,
    poached: true,
    targetCharId: target.id,
    previousOrgId: prevOrgId,
    newOrgId: myOrg.id,
    patronPenalizedId,
    persuasionScore: evalRes.persuasionScore,
    resistance: evalRes.resistance,
    message: msg,
  };
}

export function resolveAiPeaceTreaties(state: WorldState, rng: DeterministicRNG): number {
  const orgs = Object.values(state.organizations).sort((a, b) => a.id.localeCompare(b.id));
  const seenPairs = new Set<string>();
  let treatiesSigned = 0;
  const player = state.characters[state.playerCharId];
  const playerMission = state.activeMissions?.[state.playerCharId];

  for (const a of orgs) {
    for (const enemyId of a.atWarWith.slice()) {
      const b = state.organizations[enemyId];
      if (!b) continue;
      const pairKey = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);

      // Never sign unilateral AI peace behind the player's back when the player leads either faction,
      // or when the player is actively executing a war/conquest mission or battle between these factions.
      if (a.leaderId === state.playerCharId || b.leaderId === state.playerCharId) {
        continue;
      }
      // Hold the line while an active anti-hegemon coalition binds this member against the hegemon
      if (
        state.activeCoalition &&
        ((state.activeCoalition.targetHegemonOrgId === a.id &&
          state.activeCoalition.memberOrgIds.includes(b.id)) ||
          (state.activeCoalition.targetHegemonOrgId === b.id &&
            state.activeCoalition.memberOrgIds.includes(a.id)))
      ) {
        continue;
      }
      if (player?.orgId === a.id || player?.orgId === b.id) {
        const rivalId = player?.orgId === a.id ? b.id : a.id;
        const activeBattleVsRival =
          state.pendingBattle &&
          ((state.pendingBattle.attackerOrgId === player?.orgId &&
            state.pendingBattle.defenderOrgId === rivalId) ||
            (state.pendingBattle.defenderOrgId === player?.orgId &&
              state.pendingBattle.attackerOrgId === rivalId));
        const missionTargetOwner =
          playerMission?.targetLocationId
            ? state.locations[playerMission.targetLocationId]?.ownerOrgId
            : null;
        if (activeBattleVsRival || missionTargetOwner === rivalId) {
          continue;
        }
      }

      const exhausted = a.treasury < 650 || b.treasury < 650;
      const peaceChance = exhausted ? 0.24 : 0.11;
      if (rng.next() < peaceChance) {
        removeFromList(a.atWarWith, b.id);
        removeFromList(b.atWarWith, a.id);
        // Settle into an uneasy truce (-26) so future border friction can reignite wars organically
        syncRelation(a, b, Math.max(-26, (a.relations[b.id] ?? -60) + 26));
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
