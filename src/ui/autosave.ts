import { platformBridge } from "../platform/bridge";
import {
  AUTOSAVE_SLOT_IDS,
  pickNextAutosaveSlot,
  QUICKSAVE_SLOT_ID,
  serializeSave,
} from "../sim/saveLoad";
import type { AutosaveFrequency, AutosaveReasonKey, WorldState } from "../sim/types";

export interface AutosaveSettings {
  frequency: AutosaveFrequency;
  onMilestone: boolean;
}

const AUTOSAVE_SETTINGS_KEY = "ironreign:autosave_settings_v1";

export const DEFAULT_AUTOSAVE_SETTINGS: AutosaveSettings = {
  frequency: "daily",
  onMilestone: true,
};

const VALID_FREQS = new Set<AutosaveFrequency>(["daily", "monthly", "quarterly", "off"]);

export function loadAutosaveSettings(): AutosaveSettings {
  try {
    if (typeof window === "undefined" || !window.localStorage) {
      return { ...DEFAULT_AUTOSAVE_SETTINGS };
    }
    const raw = window.localStorage.getItem(AUTOSAVE_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_AUTOSAVE_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<AutosaveSettings>;
    const freq =
      parsed.frequency && VALID_FREQS.has(parsed.frequency)
        ? parsed.frequency
        : DEFAULT_AUTOSAVE_SETTINGS.frequency;
    const onMilestone =
      typeof parsed.onMilestone === "boolean"
        ? parsed.onMilestone
        : DEFAULT_AUTOSAVE_SETTINGS.onMilestone;
    return { frequency: freq, onMilestone };
  } catch {
    return { ...DEFAULT_AUTOSAVE_SETTINGS };
  }
}

export function saveAutosaveSettings(settings: AutosaveSettings): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(AUTOSAVE_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage restriction errors.
  }
}

let cachedAutosaveSlots: Map<string, string> | null = null;

export function invalidateAutosaveSlotCache(): void {
  cachedAutosaveSlots = null;
}

/**
 * Writes a rotating autosave (autosave_1..3) using the oldest/empty slot.
 * Maintains an in-memory timestamp index so tick-driven autosaves never pay
 * full-database listSlots() deserialization overhead.
 * Never throws so gameplay is never interrupted.
 */
export async function performRotatingAutosave(
  state: WorldState,
  reasonKey: AutosaveReasonKey
): Promise<{ ok: boolean; slotId?: string; error?: string }> {
  try {
    if (cachedAutosaveSlots === null) {
      const existing = await platformBridge.listSlots();
      const map = new Map<string, string>();
      for (const s of existing) {
        if ((AUTOSAVE_SLOT_IDS as readonly string[]).includes(s.slotId)) {
          map.set(s.slotId, s.updatedAt || "");
        }
      }
      cachedAutosaveSlots = map;
    }
    const existingAutos = Array.from(cachedAutosaveSlots.entries()).map(([slotId, updatedAt]) => ({
      slotId,
      updatedAt,
    }));
    const slotId = pickNextAutosaveSlot(existingAutos);
    const nowIso = new Date().toISOString();
    const payload = serializeSave(state, nowIso, {
      kind: "auto",
      reasonKey,
    });
    await platformBridge.saveSlot(slotId, payload);
    cachedAutosaveSlots.set(slotId, nowIso);
    return { ok: true, slotId };
  } catch (err) {
    cachedAutosaveSlots = null;
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function performQuickSave(
  state: WorldState
): Promise<{ ok: boolean; slotId: string; error?: string }> {
  try {
    const payload = serializeSave(state, new Date().toISOString(), {
      kind: "quick",
    });
    await platformBridge.saveSlot(QUICKSAVE_SLOT_ID, payload);
    return { ok: true, slotId: QUICKSAVE_SLOT_ID };
  } catch (err) {
    return {
      ok: false,
      slotId: QUICKSAVE_SLOT_ID,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
