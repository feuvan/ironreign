import { platformBridge } from "../platform/bridge";
import {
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

/**
 * Writes a rotating autosave (autosave_1..3) using the oldest/empty slot.
 * Never throws so gameplay is never interrupted.
 */
export async function performRotatingAutosave(
  state: WorldState,
  reasonKey: AutosaveReasonKey
): Promise<{ ok: boolean; slotId?: string; error?: string }> {
  try {
    const existing = await platformBridge.listSlots();
    const slotId = pickNextAutosaveSlot(existing);
    const payload = serializeSave(state, new Date().toISOString(), {
      kind: "auto",
      reasonKey,
    });
    await platformBridge.saveSlot(slotId, payload);
    return { ok: true, slotId };
  } catch (err) {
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
