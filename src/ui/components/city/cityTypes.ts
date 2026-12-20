import type { DomesticActionKind } from "../../../sim/economy";
import type { WorldState } from "../../../sim/types";

export const KNOWN_LEVERAGE_KEYS = new Set(["greed", "old_favor", "rival_fear", "manual_lust"]);

export const DOMESTIC_QUICK_SPECS: Array<{ kind: DomesticActionKind; cost: number }> = [
  { kind: "reclaim_land", cost: 200 },
  { kind: "promote_commerce", cost: 240 },
  { kind: "fortify_wall", cost: 280 },
  { kind: "patrol_order", cost: 150 },
];

export type DebateStakesKey = "discourse" | "recruit" | "alliance";

export interface NpcSpeechState {
  charId: string;
  text: string;
  tone?: "good" | "warn";
}

export type CityMutateStateFn = (updater: (draft: WorldState) => string | null) => void;
