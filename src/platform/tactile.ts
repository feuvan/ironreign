// Multimodal tactile feedback & motion accessibility preference manager.
// Maps Song-dynasty physical implements (bamboo slips, carved wooden plaques,
// vermilion seals, clashing blades, siege rams) to graded haptic waveforms
// with debounce protection and persistent user preferences.

import type { CueName } from "../audio/audioManifest";

export type HapticKind = "tick" | "clack" | "stamp" | "clash" | "heavy" | "warn";

export interface TactilePreferences {
  hapticsEnabled: boolean;
  reducedMotion: boolean;
}

const STORAGE_KEY_HAPTICS = "ironreign.hapticsEnabled";
const STORAGE_KEY_REDUCED_MOTION = "ironreign.reducedMotion";
const HAPTIC_COOLDOWN_MS = 32;

const HAPTIC_PATTERNS: Record<HapticKind, number | number[]> = {
  tick: 8,
  clack: 14,
  stamp: [18, 24, 28],
  clash: [16, 18, 22],
  heavy: [28, 28, 46],
  warn: [12, 34, 12],
};

const CUE_TO_HAPTIC: Record<CueName, HapticKind | null> = {
  seal_stamp: "stamp",
  wood_clack: "clack",
  bamboo_tick: "tick",
  abacus: "tick",
  wine_cup: "tick",
  blade_clash: "clash",
  war_drum: "stamp",
  alert: "warn",
  paper_unfurl: "tick",
  brush_stroke: "tick",
  guqin_pluck: "tick",
  gong_victory: "heavy",
  xiao_defeat: "warn",
  fire_ignite: "clash",
  night_watch: "tick",
  requiem_bell: "stamp",
  season_spring: null,
  season_summer: null,
  season_autumn: null,
  season_winter: null,
  finisher_impact: "heavy",
  siege_ram: "heavy",
  arrow_volley: "clash",
  march_hooves: "clack",
  coin_clink: "tick",
  stealth_step: "tick",
  page_turn: "tick",
  endgame_fanfare: "heavy",
};

type TactileListener = (prefs: TactilePreferences) => void;

const listeners = new Set<TactileListener>();
let initialized = false;
let lastVibrateTs = -Infinity;
let currentPrefs: TactilePreferences = {
  hapticsEnabled: true,
  reducedMotion: false,
};

function readSafeStorage(key: string): string | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage.getItem(key);
    }
  } catch {
    // Ignore storage restriction errors in sandboxed iframes or tests
  }
  return null;
}

function writeSafeStorage(key: string, val: string): void {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(key, val);
    }
  } catch {
    // Ignore storage restriction errors
  }
}

function syncDocumentMotionAttr(reduced: boolean): void {
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.setAttribute("data-reduced-motion", reduced ? "true" : "false");
  }
}

function ensureInitialized(): void {
  if (initialized) return;
  initialized = true;

  const savedHaptics = readSafeStorage(STORAGE_KEY_HAPTICS);
  const savedMotion = readSafeStorage(STORAGE_KEY_REDUCED_MOTION);
  const osPrefersReduced =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  currentPrefs = {
    hapticsEnabled: savedHaptics === null ? true : savedHaptics === "true",
    reducedMotion: savedMotion === null ? Boolean(osPrefersReduced) : savedMotion === "true",
  };
  syncDocumentMotionAttr(currentPrefs.reducedMotion);
}

function notifyListeners(): void {
  const snap = { ...currentPrefs };
  for (const fn of listeners) {
    fn(snap);
  }
}

export function getTactilePreferences(): TactilePreferences {
  ensureInitialized();
  return { ...currentPrefs };
}

export function isReducedMotionEnabled(): boolean {
  ensureInitialized();
  return currentPrefs.reducedMotion;
}

export function isHapticsEnabled(): boolean {
  ensureInitialized();
  return currentPrefs.hapticsEnabled;
}

export function setHapticsEnabled(enabled: boolean): void {
  ensureInitialized();
  currentPrefs = { ...currentPrefs, hapticsEnabled: enabled };
  writeSafeStorage(STORAGE_KEY_HAPTICS, enabled ? "true" : "false");
  notifyListeners();
  if (enabled) {
    triggerHaptic("tick", true);
  }
}

export function setReducedMotion(reduced: boolean): void {
  ensureInitialized();
  currentPrefs = { ...currentPrefs, reducedMotion: reduced };
  writeSafeStorage(STORAGE_KEY_REDUCED_MOTION, reduced ? "true" : "false");
  syncDocumentMotionAttr(reduced);
  notifyListeners();
}

export function subscribeTactilePreferences(fn: TactileListener): () => void {
  ensureInitialized();
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function triggerHaptic(kind: HapticKind, bypassCooldown = false): boolean {
  ensureInitialized();
  if (!currentPrefs.hapticsEnabled) return false;
  if (typeof navigator === "undefined" || typeof navigator.vibrate !== "function") {
    return false;
  }
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  if (!bypassCooldown && now - lastVibrateTs < HAPTIC_COOLDOWN_MS && kind !== "heavy" && kind !== "stamp") {
    return false;
  }
  lastVibrateTs = now;
  try {
    return navigator.vibrate(HAPTIC_PATTERNS[kind]);
  } catch {
    return false;
  }
}

export function triggerHapticForCue(cueName: CueName): boolean {
  const kind = CUE_TO_HAPTIC[cueName];
  if (!kind) return false;
  return triggerHaptic(kind);
}

export function resetTactileStateForTest(): void {
  initialized = false;
  lastVibrateTs = -Infinity;
}
