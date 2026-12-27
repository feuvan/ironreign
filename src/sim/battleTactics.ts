// v0.35.0 14x10 Battlefield Tactical Extensions:
// Four-formation counter cycle, AI formation selection, bonded unit pincer/guard/rally,
// mid-battle field parley (3-round rhetoric cut-in), and AI proactive duel challenges.
// Zero imports from React, DOM, Canvas, WebGL, Audio, or MyGo IPC.
// Zero hardcoded pack/character/city/sect IDs or names.

import { t } from "../i18n/core";
import { DEFAULT_BALANCE_CONFIG, getBalanceConfig } from "./balanceConfig";
import { getEffectiveArts, getEffectiveStats } from "./characterStats";
import { getAccoladeModifiers } from "./dayinCanon";
import { getActiveDuel, startDuel, type DuelState } from "./duel";
import { clamp } from "./formulas";
import { defaultNarrativeProvider } from "./narrative";
import { startDebate, type DebateOutcomeResult } from "./rhetoric";
import { DeterministicRNG } from "./rng";
import type {
  AiDuelChallengePrompt,
  BattleBondSupportKind,
  BattleFormationCounterTag,
  BattleFormationId,
  BattleUnit,
  Character,
  NarrativeProvider,
  PendingBattleState,
  PendingDebateState,
  TroopType,
  WorldState,
} from "./types";

export const FORMATION_SWITCH_SP_COST = 12;
export const PARLEY_SP_COST = 22;
export const PARLEY_MAX_RANGE = 2;
export const PARLEY_MORALE_THRESHOLD = 58;
export const PARLEY_TROOP_RATIO_THRESHOLD = 0.55;
export const PARLEY_BLOOD_FEUD_WEIGHT = 60;
export const PARLEY_DEFECT_TROOP_CAP = 900;
export const AI_DUEL_CHALLENGE_MIN_MARTIAL = 78;
export const AI_DUEL_DECLINE_MORALE_FLOOR = 10;
export const BOND_RALLY_TURN_CAP = 6;
export const NEW_SYSTEM_ATTACK_MULTIPLIER_CAP = DEFAULT_BALANCE_CONFIG.battle.combinedTacticalCap;

export const ALL_BATTLE_FORMATIONS: readonly BattleFormationId[] = [
  "spearhead",
  "square",
  "crane_wing",
  "goose_flight",
];

export const FORMATION_UNLOCK_TACTICS: Record<BattleFormationId, number> = {
  spearhead: 0,
  square: 0,
  crane_wing: 35,
  goose_flight: 60,
};

/**
 * 4-formation RPS counter cycle:
 * spearhead -> crane_wing -> square -> goose_flight -> spearhead (+12%).
 */
const FORMATION_COUNTERS: Record<BattleFormationId, BattleFormationId> = {
  spearhead: "crane_wing",
  crane_wing: "square",
  square: "goose_flight",
  goose_flight: "spearhead",
};

const FORMATION_COUNTERED_BY: Record<BattleFormationId, BattleFormationId> = {
  crane_wing: "spearhead",
  square: "crane_wing",
  goose_flight: "square",
  spearhead: "goose_flight",
};

export interface FormationModifiers {
  atkMult: number;
  defMult: number;
  counterTag: BattleFormationCounterTag;
  attackerFormation: BattleFormationId;
  defenderFormation: BattleFormationId;
}

export interface FormationSwitchResult {
  ok: boolean;
  formation?: BattleFormationId;
  spSpent?: number;
  message: string;
}

export interface UnitBondSupportResult {
  bondKind: BattleBondSupportKind | null;
  pincerAtkMult: number;
  pincerPartnerUnitId: string | null;
  pincerPartnerName: string | null;
  counterGuardMult: number;
  counterGuardPartnerUnitId: string | null;
  counterGuardPartnerName: string | null;
  counterGuardBondKind: BattleBondSupportKind | null;
  defenderGuardMult: number;
  defenderGuardPartnerUnitId: string | null;
  defenderGuardPartnerName: string | null;
  defenderGuardBondKind: BattleBondSupportKind | null;
  killRallyMorale: number;
}

export interface BattleParleyCheckResult {
  ok: boolean;
  reason?: string;
}

export interface BattleParleyTriggerResult {
  ok: boolean;
  debate: PendingDebateState | null;
  spSpent?: number;
  message: string;
}

export interface BattleParleySyncResult {
  ok: boolean;
  resultKind: "defect" | "rout" | "lose" | "none";
  targetUnitId?: string;
  troopsConverted?: number;
  enemyMoraleDelta?: number;
  battleOutcome?: PendingBattleState["outcome"];
  message: string;
}

export interface AiDuelChallengeResponseResult {
  ok: boolean;
  accepted: boolean;
  duel: DuelState | null;
  message: string;
}

function manhattan(ax: number, ay: number, bx: number, by: number): number {
  return Math.abs(ax - bx) + Math.abs(ay - by);
}

function getTeamCommanderForTactics(
  state: WorldState,
  battle: PendingBattleState,
  team: "attacker" | "defender"
): Character | undefined {
  const status =
    team === "attacker" ? battle.attackerCommanderStatus : battle.defenderCommanderStatus;
  if (status === "dead" || status === "captured") {
    return undefined;
  }
  const cmdId = team === "attacker" ? battle.attackerCommanderId : battle.defenderCommanderId;
  const cmd = cmdId ? state.characters[cmdId] : undefined;
  return cmd && cmd.alive ? cmd : undefined;
}

/**
 * Converts a commander's Tactics art (1..6) onto the 0..100 mastery scale referenced by
 * formation unlock requirements (Rank 1 = 20, Rank 2 = 40 >= 35, Rank 3+ = 60..120 >= 60).
 */
export function getCommanderTacticsScore(
  state: WorldState,
  commander?: Character | null
): number {
  if (!commander) return 20;
  const effArts = getEffectiveArts(state, commander);
  return effArts.tactics * 20;
}

export function getUnlockedFormations(
  state: WorldState,
  commander?: Character | null
): BattleFormationId[] {
  const score = getCommanderTacticsScore(state, commander);
  return ALL_BATTLE_FORMATIONS.filter((f) => score >= FORMATION_UNLOCK_TACTICS[f]);
}

export function getFormationCounterTag(
  attackerFormation: BattleFormationId,
  defenderFormation: BattleFormationId
): BattleFormationCounterTag {
  if (FORMATION_COUNTERS[attackerFormation] === defenderFormation) {
    return "advantage";
  }
  if (FORMATION_COUNTERS[defenderFormation] === attackerFormation) {
    return "disadvantage";
  }
  return "neutral";
}

export function computeFormationModifiers(
  attackerFormation: BattleFormationId,
  defenderFormation: BattleFormationId,
  attackerTroopType?: TroopType,
  _defenderTroopType?: TroopType,
  state?: WorldState
): FormationModifiers {
  const bCfg = getBalanceConfig(state).battle;
  const counterTag = getFormationCounterTag(attackerFormation, defenderFormation);
  let atkMult =
    counterTag === "advantage"
      ? bCfg.formationAdvMult
      : counterTag === "disadvantage"
      ? bCfg.formationDisadvMult
      : 1.0;

  // Modest troop-type synergy when troop type is supplied (total combined attack mult still capped <= combinedTacticalCap)
  if (attackerTroopType) {
    if (
      attackerFormation === "spearhead" &&
      (attackerTroopType === "heavy_cavalry" || attackerTroopType === "dead_squad")
    ) {
      atkMult *= 1.03;
    } else if (
      attackerFormation === "crane_wing" &&
      (attackerTroopType === "halberd" || attackerTroopType === "sword_shield")
    ) {
      atkMult *= 1.03;
    } else if (
      attackerFormation === "goose_flight" &&
      attackerTroopType === "crossbow"
    ) {
      atkMult *= 1.04;
    }
  }

  // Square phalanx offers defensive poise unless broken by its counter (crane_wing)
  const defMult =
    defenderFormation === "square" && counterTag !== "advantage" ? bCfg.squareDefMult : 1.0;

  return {
    atkMult: Number(atkMult.toFixed(4)),
    defMult,
    counterTag,
    attackerFormation,
    defenderFormation,
  };
}

/**
 * Enforces the v0.35.0 numerical balance ceiling:
 * combined attack multiplier from Formation (x1.12) and Bond Pincer (1.10..1.22) never exceeds combinedTacticalCap (1.30).
 */
export function computeCombinedTacticalAttackMultiplier(
  formationAtkMult: number,
  bondAtkMult: number,
  state?: WorldState
): number {
  const cap = getBalanceConfig(state).battle.combinedTacticalCap;
  return Math.min(cap, formationAtkMult * bondAtkMult);
}

/**
 * Deterministic initial formation selection based solely on own army composition,
 * commander Tactics unlock tier, and siege role (symmetric for player and AI).
 */
export function chooseInitialFormation(
  state: WorldState,
  units: readonly BattleUnit[],
  commander: Character | undefined,
  isSiege: boolean,
  isDefender: boolean
): BattleFormationId {
  const unlocked = getUnlockedFormations(state, commander);
  if (isSiege && isDefender) {
    return "square";
  }

  let totalTroops = 0;
  let shockTroops = 0;
  let rangedTroops = 0;
  let lineInfantry = 0;
  for (const u of units) {
    if (!u.alive || u.troops <= 0) continue;
    totalTroops += u.troops;
    if (u.troopType === "heavy_cavalry" || u.troopType === "dead_squad") {
      shockTroops += u.troops;
    } else if (u.troopType === "crossbow") {
      rangedTroops += u.troops;
    } else if (u.troopType === "sword_shield" || u.troopType === "halberd") {
      lineInfantry += u.troops;
    }
  }
  if (totalTroops <= 0) return "square";

  if (rangedTroops / totalTroops >= 0.35 && unlocked.includes("goose_flight")) {
    return "goose_flight";
  }
  if (shockTroops / totalTroops >= 0.35 && unlocked.includes("spearhead")) {
    return "spearhead";
  }
  if (lineInfantry / totalTroops >= 0.55 && units.length >= 3 && unlocked.includes("crane_wing")) {
    return "crane_wing";
  }
  return isDefender ? "square" : "spearhead";
}

export function switchBattleFormation(
  state: WorldState,
  team: "attacker" | "defender",
  targetFormation: BattleFormationId
): FormationSwitchResult {
  const battle = state.pendingBattle;
  if (!battle || battle.outcome !== "ongoing") {
    return { ok: false, message: t("combat:battleSim.noActiveBattle") };
  }
  const currentFormation: BattleFormationId =
    (team === "attacker" ? battle.attackerFormation : battle.defenderFormation) ?? "square";
  if (currentFormation === targetFormation) {
    return { ok: false, message: t("sim:formation.reason_same") };
  }
  if (battle.activeTeam === team && battle.formationSwitchedThisTurn) {
    return { ok: false, message: t("sim:formation.already_switched") };
  }

  const commander = getTeamCommanderForTactics(state, battle, team);
  const unlocked = getUnlockedFormations(state, commander);
  if (!unlocked.includes(targetFormation)) {
    return {
      ok: false,
      message: t("sim:formation.reason_locked", {
        req: FORMATION_UNLOCK_TACTICS[targetFormation],
      }),
    };
  }

  battle.stratagemPoints = battle.stratagemPoints ?? { attacker: 50, defender: 50 };
  const availSp = battle.stratagemPoints[team] ?? 0;
  if (availSp < FORMATION_SWITCH_SP_COST) {
    return {
      ok: false,
      message: t("sim:formation.reason_no_sp", { cost: FORMATION_SWITCH_SP_COST }),
    };
  }

  battle.stratagemPoints[team] = Math.max(0, availSp - FORMATION_SWITCH_SP_COST);
  if (team === "attacker") {
    battle.attackerFormation = targetFormation;
  } else {
    battle.defenderFormation = targetFormation;
  }
  if (battle.activeTeam === team) {
    battle.formationSwitchedThisTurn = true;
  }

  const orgId = team === "attacker" ? battle.attackerOrgId : battle.defenderOrgId;
  const sideName =
    state.organizations[orgId]?.name ??
    (team === "attacker"
      ? t("combat:battleSim.fallbackAttackerOrg")
      : t("combat:battleSim.fallbackDefenderOrg"));
  const logLine = t("sim:formation.switched_log", {
    side: sideName,
    formation: t(`sim:formation.${targetFormation}`),
    cost: FORMATION_SWITCH_SP_COST,
  });
  battle.logs = battle.logs ?? [];
  battle.logs.push(logLine);

  return {
    ok: true,
    formation: targetFormation,
    spSpent: FORMATION_SWITCH_SP_COST,
    message: logLine,
  };
}

/**
 * AI formation evaluation called at the start of AI's turn.
 * AI counters the opponent's active formation when unlocked and SP allows,
 * or escapes a disadvantaged matchup into a neutral unlocked formation.
 */
export function evaluateAiFormationSwitch(
  state: WorldState,
  battle: PendingBattleState,
  aiTeam: "attacker" | "defender"
): FormationSwitchResult | null {
  if (battle.outcome !== "ongoing") return null;
  const availSp = battle.stratagemPoints?.[aiTeam] ?? 0;
  // Keep a small SP reserve so AI doesn't starve fire/ford stratagems
  if (availSp < FORMATION_SWITCH_SP_COST + 10) return null;

  const oppTeam = aiTeam === "attacker" ? "defender" : "attacker";
  const aiFormation: BattleFormationId =
    (aiTeam === "attacker" ? battle.attackerFormation : battle.defenderFormation) ?? "square";
  const oppFormation: BattleFormationId =
    (oppTeam === "attacker" ? battle.attackerFormation : battle.defenderFormation) ?? "square";

  const currentTag = getFormationCounterTag(aiFormation, oppFormation);
  if (currentTag === "advantage") {
    return null;
  }

  const aiCmd = getTeamCommanderForTactics(state, battle, aiTeam);
  const unlocked = getUnlockedFormations(state, aiCmd);
  const directCounter = FORMATION_COUNTERED_BY[oppFormation];

  if (directCounter !== aiFormation && unlocked.includes(directCounter)) {
    return switchBattleFormation(state, aiTeam, directCounter);
  }

  // If currently countered and cannot unlock direct counter, shift to a neutral unlocked formation
  if (currentTag === "disadvantage") {
    const neutralChoice = unlocked.find(
      (f) => f !== aiFormation && getFormationCounterTag(f, oppFormation) === "neutral"
    );
    if (neutralChoice) {
      return switchBattleFormation(state, aiTeam, neutralChoice);
    }
  }

  return null;
}

// --- Bonded Unit Combat Support ---

export function resolveCharacterBondKind(
  state: WorldState,
  charAId: string | null,
  charBId: string | null
): BattleBondSupportKind | null {
  if (!charAId || !charBId || charAId === charBId) return null;
  const charA = state.characters[charAId];
  const charB = state.characters[charBId];
  if (!charA || !charB) return null;

  if (
    charA.swornSiblings?.includes(charBId) ||
    charB.swornSiblings?.includes(charAId) ||
    charA.heirIds?.includes(charBId) ||
    charB.heirIds?.includes(charAId)
  ) {
    return "sworn";
  }

  if (
    charA.masterId === charBId ||
    charB.masterId === charAId ||
    charA.discipleIds?.includes(charBId) ||
    charB.discipleIds?.includes(charAId) ||
    state.memoryGraph.some(
      (m) =>
        m.type === "mentored" &&
        m.weight >= 30 &&
        ((m.fromCharId === charAId && m.toCharId === charBId) ||
          (m.fromCharId === charBId && m.toCharId === charAId))
    )
  ) {
    return "mentor";
  }

  if (
    state.memoryGraph.some(
      (m) =>
        m.type === "saved_life" &&
        ((m.fromCharId === charAId && m.toCharId === charBId) ||
          (m.fromCharId === charBId && m.toCharId === charAId))
    )
  ) {
    return "savior";
  }

  const companionParty = new Set<string>([
    state.playerCharId,
    ...(state.playerCompanions ?? []),
  ]);
  if (companionParty.has(charAId) && companionParty.has(charBId)) {
    return "companion";
  }

  return null;
}

function findBestBondedPartnerAdjacentTo(
  state: WorldState,
  battle: PendingBattleState,
  actor: BattleUnit,
  anchorX: number,
  anchorY: number
): { partner: BattleUnit; kind: BattleBondSupportKind } | null {
  if (!actor.charId) return null;
  const actorChar = state.characters[actor.charId];
  const actorRangeBonus = actorChar?.honoraryAccolade
    ? getAccoladeModifiers(actorChar.honoraryAccolade).bondSupportRangeBonus
    : 0;
  let best: { partner: BattleUnit; kind: BattleBondSupportKind } | null = null;
  for (const ally of battle.units) {
    if (
      !ally.alive ||
      ally.troops <= 0 ||
      ally.team !== actor.team ||
      ally.id === actor.id ||
      ally.confusedTurns > 0 ||
      !ally.charId
    ) {
      continue;
    }
    const allyChar = state.characters[ally.charId];
    const allyRangeBonus = allyChar?.honoraryAccolade
      ? getAccoladeModifiers(allyChar.honoraryAccolade).bondSupportRangeBonus
      : 0;
    const maxDist = 1 + Math.max(actorRangeBonus, allyRangeBonus);
    const dist = manhattan(ally.x, ally.y, anchorX, anchorY);
    if (dist < 1 || dist > maxDist) continue;
    const kind = resolveCharacterBondKind(state, actor.charId, ally.charId);
    if (!kind) continue;
    const bondMults = getBalanceConfig(state).battle.bondMultipliers;
    if (
      !best ||
      bondMults[kind].priority > bondMults[best.kind].priority ||
      (bondMults[kind].priority === bondMults[best.kind].priority &&
        ally.id.localeCompare(best.partner.id) < 0)
    ) {
      best = { partner: ally, kind };
    }
  }
  return best;
}

export function evaluateUnitBondSupport(
  state: WorldState,
  battle: PendingBattleState,
  attacker: BattleUnit,
  defender: BattleUnit
): UnitBondSupportResult {
  const pincer = findBestBondedPartnerAdjacentTo(state, battle, attacker, defender.x, defender.y);
  const counterGuard = findBestBondedPartnerAdjacentTo(
    state,
    battle,
    attacker,
    attacker.x,
    attacker.y
  );
  const defenderGuard = findBestBondedPartnerAdjacentTo(
    state,
    battle,
    defender,
    defender.x,
    defender.y
  );

  const bondMults = getBalanceConfig(state).battle.bondMultipliers;
  const pincerCfg = pincer ? bondMults[pincer.kind] : null;
  return {
    bondKind: pincer?.kind ?? null,
    pincerAtkMult: pincerCfg ? pincerCfg.pincer : 1.0,
    pincerPartnerUnitId: pincer?.partner.id ?? null,
    pincerPartnerName: pincer?.partner.name ?? null,
    counterGuardMult: counterGuard ? 0.85 : 1.0,
    counterGuardPartnerUnitId: counterGuard?.partner.id ?? null,
    counterGuardPartnerName: counterGuard?.partner.name ?? null,
    counterGuardBondKind: counterGuard?.kind ?? null,
    defenderGuardMult: defenderGuard ? 0.85 : 1.0,
    defenderGuardPartnerUnitId: defenderGuard?.partner.id ?? null,
    defenderGuardPartnerName: defenderGuard?.partner.name ?? null,
    defenderGuardBondKind: defenderGuard?.kind ?? null,
    killRallyMorale: pincerCfg ? pincerCfg.rally : 0,
  };
}

// --- Mid-Battle Field Parley (Rhetoric Cut-In) ---

export function canTriggerBattleParley(
  state: WorldState,
  attackerUnitId: string,
  targetUnitId: string
): BattleParleyCheckResult {
  const battle = state.pendingBattle;
  if (!battle || battle.outcome !== "ongoing") {
    return { ok: false, reason: t("combat:battleSim.noActiveBattle") };
  }
  if (battle.parleyUsed) {
    return { ok: false, reason: t("sim:parley.reason_used") };
  }
  if (battle.awaitingDuelCutIn || battle.pendingParley || state.pendingDebate) {
    return { ok: false, reason: t("sim:parley.reason_used") };
  }

  const attacker = battle.units.find((u) => u.id === attackerUnitId && u.alive && u.troops > 0);
  const target = battle.units.find((u) => u.id === targetUnitId && u.alive && u.troops > 0);
  if (!attacker || !target || attacker.team === target.team || target.hidden || attacker.acted) {
    return { ok: false, reason: t("sim:parley.reason_range") };
  }
  if (!target.charId || !state.characters[target.charId]?.alive) {
    return { ok: false, reason: t("sim:parley.reason_morale_high") };
  }

  // Non-leader check (enemy commander or faction leader is immune)
  const enemyCmdId =
    target.team === "attacker" ? battle.attackerCommanderId : battle.defenderCommanderId;
  const enemyOrgId =
    target.team === "attacker" ? battle.attackerOrgId : battle.defenderOrgId;
  const enemyOrg = state.organizations[enemyOrgId];
  if (target.charId === enemyCmdId || target.charId === enemyOrg?.leaderId) {
    return { ok: false, reason: t("sim:parley.reason_leader_immune") };
  }

  // Range <= 2
  if (manhattan(attacker.x, attacker.y, target.x, target.y) > PARLEY_MAX_RANGE) {
    return { ok: false, reason: t("sim:parley.reason_range") };
  }

  // Blood feud check (weight >= 60 against player or speaking officer)
  const actorIds = new Set<string>([state.playerCharId]);
  if (attacker.charId) actorIds.add(attacker.charId);
  const hasBloodFeud = state.memoryGraph.some(
    (m) =>
      m.fromCharId === target.charId &&
      actorIds.has(m.toCharId) &&
      m.type === "slain_kin_or_master" &&
      m.weight >= PARLEY_BLOOD_FEUD_WEIGHT
  );
  if (hasBloodFeud) {
    return { ok: false, reason: t("sim:parley.reason_blood_feud") };
  }

  // Morale <= 58 or troops <= 55%.
  // Intentionally checks both unit morale and army-level morale because regular combat attrition
  // in battle.ts primarily reduces battle.attackerMorale / battle.defenderMorale while unit.morale
  // stays at its initial 85 unless shaken by parley or challenge.
  const enemyTeamMorale =
    target.team === "attacker" ? battle.attackerMorale : battle.defenderMorale;
  const troopRatio = target.troops / Math.max(1, target.maxTroops);
  if (
    target.morale > PARLEY_MORALE_THRESHOLD &&
    enemyTeamMorale > PARLEY_MORALE_THRESHOLD &&
    troopRatio > PARLEY_TROOP_RATIO_THRESHOLD
  ) {
    return { ok: false, reason: t("sim:parley.reason_morale_high") };
  }

  const availSp = battle.stratagemPoints?.[attacker.team] ?? 0;
  if (availSp < PARLEY_SP_COST) {
    return { ok: false, reason: t("sim:parley.reason_no_sp", { cost: PARLEY_SP_COST }) };
  }

  return { ok: true };
}

export function triggerBattleParleyCutIn(
  state: WorldState,
  attackerUnitId: string,
  targetUnitId: string,
  rng?: DeterministicRNG,
  narrative: NarrativeProvider = defaultNarrativeProvider
): BattleParleyTriggerResult {
  const check = canTriggerBattleParley(state, attackerUnitId, targetUnitId);
  if (!check.ok) {
    return {
      ok: false,
      debate: null,
      message: check.reason ?? t("sim:parley.reason_morale_high"),
    };
  }

  const battle = state.pendingBattle!;
  const attacker = battle.units.find((u) => u.id === attackerUnitId)!;
  const target = battle.units.find((u) => u.id === targetUnitId)!;

  battle.stratagemPoints = battle.stratagemPoints ?? { attacker: 50, defender: 50 };
  battle.stratagemPoints[attacker.team] = Math.max(
    0,
    (battle.stratagemPoints[attacker.team] ?? 0) - PARLEY_SP_COST
  );
  attacker.acted = true;
  attacker.moveBudget = 0;
  battle.parleyUsed = true;
  battle.pendingParley = {
    attackerUnitId: attacker.id,
    targetUnitId: target.id,
    targetCharId: target.charId!,
  };

  const activeRng = rng ?? new DeterministicRNG(state.rngState);
  const debate = startDebate(
    state,
    {
      targetCharId: target.charId!,
      topicKey: "battle_parley",
      stakes: "battle_parley",
      stakeKind: "battle_parley",
    },
    null,
    activeRng,
    narrative
  );

  return {
    ok: true,
    debate,
    spSpent: PARLEY_SP_COST,
    message: t("sim:parley.modal_banner"),
  };
}

function refreshBattleOutcomeAfterTactics(battle: PendingBattleState): PendingBattleState["outcome"] {
  const aliveAtk = battle.units.some((u) => u.team === "attacker" && u.alive && u.troops > 0);
  const aliveDef = battle.units.some((u) => u.team === "defender" && u.alive && u.troops > 0);
  if (!aliveAtk || battle.attackerMorale <= 0) {
    battle.outcome = "defender_win";
  } else if (!aliveDef || battle.defenderMorale <= 0) {
    battle.outcome = "attacker_win";
  } else {
    battle.outcome = "ongoing";
  }
  return battle.outcome;
}

export function syncBattleParleyCutIn(
  state: WorldState,
  debateOutcome: Pick<DebateOutcomeResult, "won"> & Partial<DebateOutcomeResult>
): BattleParleySyncResult {
  const battle = state.pendingBattle;
  const ctx = battle?.pendingParley;
  if (!battle || !ctx) {
    return { ok: false, resultKind: "none", message: "" };
  }

  battle.pendingParley = null;
  const attacker = battle.units.find((u) => u.id === ctx.attackerUnitId);
  const target = battle.units.find((u) => u.id === ctx.targetUnitId && u.alive);
  const targetChar = state.characters[ctx.targetCharId];
  battle.logs = battle.logs ?? [];

  if (!target) {
    const outcome = refreshBattleOutcomeAfterTactics(battle);
    return { ok: true, resultKind: "none", battleOutcome: outcome, message: "" };
  }

  const attackerName = attacker?.name ?? state.characters[state.playerCharId]?.name ?? "";
  const targetName = target.name;
  const enemyTeam = target.team;
  const playerTeam = attacker?.team ?? battle.playerTeam ?? "attacker";

  if (debateOutcome.won) {
    const isLowLoyaltyHighAffinity =
      Boolean(targetChar) &&
      targetChar!.affinityToPlayer >= 35 &&
      targetChar!.rank <= 2 &&
      targetChar!.personality.righteous < 75;

    if (isLowLoyaltyHighAffinity) {
      target.team = playerTeam;
      target.isPlayerTeam = playerTeam === (battle.playerTeam ?? "attacker");
      const keptTroops = Math.min(Math.floor(target.troops * 0.6), PARLEY_DEFECT_TROOP_CAP);
      target.troops = Math.max(1, keptTroops);
      target.maxTroops = Math.min(target.maxTroops, Math.max(target.troops, PARLEY_DEFECT_TROOP_CAP));
      target.acted = true;
      target.moveBudget = 0;
      target.morale = 68;

      if (enemyTeam === "attacker") {
        battle.attackerMorale = clamp(battle.attackerMorale - 12, 0, 100);
        battle.defenderMorale = clamp(battle.defenderMorale + 5, 0, 100);
      } else {
        battle.defenderMorale = clamp(battle.defenderMorale - 12, 0, 100);
        battle.attackerMorale = clamp(battle.attackerMorale + 5, 0, 100);
      }

      const msg = t("sim:parley.win_defect_log", {
        attacker: attackerName,
        target: targetName,
        troops: target.troops,
      });
      battle.logs.push(msg);
      const outcome = refreshBattleOutcomeAfterTactics(battle);
      if (outcome === "ongoing") {
        state.autoPauseReason = "battle";
      }
      return {
        ok: true,
        resultKind: "defect",
        targetUnitId: target.id,
        troopsConverted: target.troops,
        enemyMoraleDelta: -12,
        battleOutcome: outcome,
        message: msg,
      };
    }

    // Standard victory: enemy division routs and shakes adjacent foes
    target.troops = 0;
    target.alive = false;
    if (enemyTeam === "attacker") {
      battle.attackerMorale = clamp(battle.attackerMorale - 14, 0, 100);
    } else {
      battle.defenderMorale = clamp(battle.defenderMorale - 14, 0, 100);
    }
    for (const nearby of battle.units) {
      if (
        nearby.alive &&
        nearby.team === enemyTeam &&
        nearby.id !== target.id &&
        manhattan(nearby.x, nearby.y, target.x, target.y) === 1
      ) {
        nearby.morale = clamp(nearby.morale - 10, 10, 100);
      }
    }

    const msg = t("sim:parley.win_rout_log", {
      attacker: attackerName,
      target: targetName,
    });
    battle.logs.push(msg);
    const outcome = refreshBattleOutcomeAfterTactics(battle);
    if (outcome === "ongoing") {
      state.autoPauseReason = "battle";
    }
    return {
      ok: true,
      resultKind: "rout",
      targetUnitId: target.id,
      enemyMoraleDelta: -14,
      battleOutcome: outcome,
      message: msg,
    };
  }

  // Parley failed: enemy morale surges +8
  if (enemyTeam === "attacker") {
    battle.attackerMorale = clamp(battle.attackerMorale + 8, 0, 100);
  } else {
    battle.defenderMorale = clamp(battle.defenderMorale + 8, 0, 100);
  }
  target.morale = clamp(target.morale + 8, 10, 100);

  const msg = t("sim:parley.lose_log", {
    target: targetName,
    attacker: attackerName,
  });
  battle.logs.push(msg);
  const outcome = refreshBattleOutcomeAfterTactics(battle);
  if (outcome === "ongoing") {
    state.autoPauseReason = "battle";
  }
  return {
    ok: true,
    resultKind: "lose",
    targetUnitId: target.id,
    enemyMoraleDelta: 8,
    battleOutcome: outcome,
    message: msg,
  };
}

// --- AI Proactive Duel Challenge ---

export function evaluateAiProactiveDuelChallenge(
  state: WorldState,
  battle: PendingBattleState
): AiDuelChallengePrompt | null {
  if (
    battle.outcome !== "ongoing" ||
    battle.aiDuelChallengeIssued ||
    battle.pendingAiDuelChallenge ||
    battle.awaitingDuelCutIn ||
    battle.pendingParley ||
    state.pendingDuel ||
    state.pendingDebate
  ) {
    return null;
  }

  const playerTeam = battle.playerTeam ?? "attacker";
  const aiTeam = playerTeam === "attacker" ? "defender" : "attacker";
  const playerCmdId =
    playerTeam === "attacker" ? battle.attackerCommanderId : battle.defenderCommanderId;

  const candidates: Array<{
    challenger: BattleUnit;
    challengerMartial: number;
    target: BattleUnit;
    targetIsCmd: boolean;
  }> = [];

  for (const aiUnit of battle.units) {
    if (
      !aiUnit.alive ||
      aiUnit.troops <= 0 ||
      aiUnit.team !== aiTeam ||
      aiUnit.confusedTurns > 0 ||
      aiUnit.hidden ||
      !aiUnit.charId
    ) {
      continue;
    }
    const aiChar = state.characters[aiUnit.charId];
    if (!aiChar || !aiChar.alive) continue;
    const effMartial = getEffectiveStats(state, aiChar).martial;
    if (effMartial < AI_DUEL_CHALLENGE_MIN_MARTIAL) continue;

    for (const pUnit of battle.units) {
      if (
        !pUnit.alive ||
        pUnit.troops <= 0 ||
        pUnit.team !== playerTeam ||
        pUnit.hidden ||
        !pUnit.charId
      ) {
        continue;
      }
      const pChar = state.characters[pUnit.charId];
      if (!pChar || !pChar.alive) continue;
      if (manhattan(aiUnit.x, aiUnit.y, pUnit.x, pUnit.y) !== 1) continue;

      candidates.push({
        challenger: aiUnit,
        challengerMartial: effMartial,
        target: pUnit,
        targetIsCmd: pUnit.charId === playerCmdId,
      });
    }
  }

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    if (b.challengerMartial !== a.challengerMartial) {
      return b.challengerMartial - a.challengerMartial;
    }
    if (a.targetIsCmd !== b.targetIsCmd) {
      return a.targetIsCmd ? -1 : 1;
    }
    return (
      a.challenger.id.localeCompare(b.challenger.id) ||
      a.target.id.localeCompare(b.target.id)
    );
  });

  const best = candidates[0]!;
  const prompt: AiDuelChallengePrompt = {
    challengerUnitId: best.challenger.id,
    challengerCharId: best.challenger.charId!,
    targetUnitId: best.target.id,
    targetCharId: best.target.charId!,
    issuedTurn: battle.turn,
  };
  battle.pendingAiDuelChallenge = prompt;
  battle.aiDuelChallengeIssued = true;
  return prompt;
}

export function respondToAiDuelChallenge(
  state: WorldState,
  accept: boolean,
  rng?: DeterministicRNG,
  narrative: NarrativeProvider = defaultNarrativeProvider
): AiDuelChallengeResponseResult {
  const battle = state.pendingBattle;
  const prompt = battle?.pendingAiDuelChallenge;
  if (!battle || !prompt || battle.outcome !== "ongoing") {
    return { ok: false, accepted: false, duel: null, message: "" };
  }

  battle.pendingAiDuelChallenge = null;
  battle.logs = battle.logs ?? [];

  const challengerChar = state.characters[prompt.challengerCharId];
  const targetChar = state.characters[prompt.targetCharId];
  const targetUnit = battle.units.find((u) => u.id === prompt.targetUnitId);
  const challengerName = challengerChar?.name ?? "";
  const targetName = targetChar?.name ?? targetUnit?.name ?? "";

  if (accept) {
    if (getActiveDuel(state)) {
      return {
        ok: false,
        accepted: false,
        duel: getActiveDuel(state),
        message: t("combat:battleSim.duelAlreadyActive"),
      };
    }

    const activeRng = rng ?? new DeterministicRNG(state.rngState);
    const playerTeam = battle.playerTeam ?? "attacker";
    const aiTeam = playerTeam === "attacker" ? "defender" : "attacker";

    // Zero SP cost for answering an enemy's proactive challenge;
    // challengerCharId = player-side officer, targetCharId = enemy challenger (matches syncBattleDuelCutIn)
    battle.awaitingDuelCutIn = true;
    battle.duelCutInUsed = true;
    battle.duelCutInContext = {
      challengerTeam: aiTeam,
      challengerCharId: prompt.targetCharId,
      targetCharId: prompt.challengerCharId,
    };

    const duel = startDuel(
      state,
      {
        mode: "duel",
        enemyCharIds: [prompt.challengerCharId],
        locationId: battle.locationId,
      },
      null,
      activeRng,
      narrative
    );

    const msg = t("sim:ai_challenge.accepted_log", {
      target: targetName,
      challenger: challengerName,
    });
    battle.logs.push(msg);
    state.rngState = activeRng.getState();

    return {
      ok: true,
      accepted: true,
      duel,
      message: msg,
    };
  }

  // Declining drops unit & army morale with a strict floor >= 10 (never causes instant morale rout)
  const applyFlooredMoraleDrop = (current: number, drop: number): number => {
    if (current <= AI_DUEL_DECLINE_MORALE_FLOOR) return current;
    return Math.max(AI_DUEL_DECLINE_MORALE_FLOOR, current - drop);
  };

  if (targetUnit && targetUnit.alive) {
    targetUnit.morale = applyFlooredMoraleDrop(targetUnit.morale, 8);
  }
  const playerTeam = battle.playerTeam ?? "attacker";
  if (playerTeam === "attacker") {
    battle.attackerMorale = applyFlooredMoraleDrop(battle.attackerMorale, 4);
  } else {
    battle.defenderMorale = applyFlooredMoraleDrop(battle.defenderMorale, 4);
  }

  const msg = t("sim:ai_challenge.declined_log", { target: targetName });
  battle.logs.push(msg);
  return {
    ok: true,
    accepted: false,
    duel: null,
    message: msg,
  };
}
