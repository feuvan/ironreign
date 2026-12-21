import type { BattleOutcome } from "../../../sim/battle";
import type { WorldState } from "../../../sim/types";

export type BattleActionMode = "move" | "attack" | "ram" | "ladder" | "fire" | "parley";

/** QA-030: exact Stratagem Point (SP) costs surfaced on the command buttons. */
export const FIRE_ATTACK_SP_COST = 20;
export const OPEN_GATE_SP_COST = 25;
export const DUEL_CUTIN_SP_COST = 10;

export interface BattleForecastTag {
  text: string;
  tone: "good" | "bad" | "neutral";
}

export interface BattleForecastData {
  attackerName: string;
  targetName: string;
  targetTroops: number;
  targetX: number;
  estLoss: number;
  minLoss: number;
  maxLoss: number;
  willWipe: boolean;
  tags: BattleForecastTag[];
}

export type BattleMutateStateFn = (
  updater: (draft: WorldState) => { notice?: string | null; outcome?: BattleOutcome | null }
) => void;
