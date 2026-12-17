// Song-dynasty Same-Gong (C-Gong Huangzhong) Five-Mode Adaptive Composition Engine.
// Eliminates chromatic semitone key-clash with C-pentatonic SFX while providing
// 32-step Qi-Cheng-Zhuan-He form, regional climate orchestration, and vertical combat layering.

import type { PercussionKind, PluckedArticulation } from "./instruments";

export type PentatonicNoteName = "gong" | "shang" | "jue" | "zhi" | "yu";
export type PassingColorNoteName = "qingjue" | "biangong";
export type ScaleNoteName = PentatonicNoteName | PassingColorNoteName;

export type AudioScene =
  | "title"
  | "map"
  | "city"
  | "combat"
  | "duel"
  | "battle"
  | "rhetoric"
  | "inheritance"
  | "endgame";

export type AudioSeason = "spring" | "summer" | "autumn" | "winter";

export interface AdaptiveAudioContext {
  scene: AudioScene;
  season?: AudioSeason;
  climateZone?: string;
  locationType?: string;
  hotspot?: string;
  track?: string;
  isDusk?: boolean;
  intensity?: number;
  focusDampened?: boolean;
}

export interface ActiveScoreDescriptor {
  scene: Exclude<AudioScene, "combat">;
  mode: PentatonicNoteName;
  season: AudioSeason;
  pieceKey: string;
  ensembleKey: string;
  trackId?: string;
  ambienceId?: string | null;
  playbackSource?: "mastered" | "procedural";
}

export type MelodicInstrumentKind = "guqin" | "xiao" | "pipa" | "bell" | "gong";

export interface ScheduledMelodicNote {
  instrument: MelodicInstrumentKind;
  note: ScaleNoteName;
  freq: number;
  offsetSec: number;
  durationSec: number;
  gain: number;
  harmonic?: boolean;
  glideFromRatio?: number;
  articulation?: PluckedArticulation;
  brightness?: number;
  pan?: number;
  reverbSend?: number;
}

export interface ScheduledPercussionHit {
  kind: PercussionKind;
  offsetSec: number;
  gain: number;
  pitchMult?: number;
  pan?: number;
}

export interface ComposedStepPlan {
  stepIndex: number;
  advanceSec: number;
  mode: PentatonicNoteName;
  voices: ScheduledMelodicNote[];
  percussion: ScheduledPercussionHit[];
}

// C4 Huangzhong same-gong system (Hz)
export const SCALE_BASE_HZ: Record<ScaleNoteName, number> = {
  gong: 261.63,     // C4
  shang: 293.66,    // D4
  jue: 329.63,      // E4
  qingjue: 349.23,  // F4 (passing color degree only)
  zhi: 392.0,       // G4
  yu: 440.0,        // A4
  biangong: 493.88, // B4 (passing color degree only)
};

// Ordered modal scale ladders (5 degrees from modal tonic across 2 octaves)
interface ModalLadderEntry {
  note: PentatonicNoteName;
  oct: number;
}

const MODAL_LADDERS: Record<PentatonicNoteName, ReadonlyArray<ModalLadderEntry>> = {
  // Gong mode (C D E G A | C5 D5 E5): stately imperial & vast horizon
  gong: [
    { note: "yu", oct: 0.5 },
    { note: "gong", oct: 1 },
    { note: "shang", oct: 1 },
    { note: "jue", oct: 1 },
    { note: "zhi", oct: 1 },
    { note: "yu", oct: 1 },
    { note: "gong", oct: 2 },
    { note: "shang", oct: 2 },
  ],
  // Jue mode (E G A C5 D5): Spring vitality, mountain sect clarity
  jue: [
    { note: "shang", oct: 1 },
    { note: "jue", oct: 1 },
    { note: "zhi", oct: 1 },
    { note: "yu", oct: 1 },
    { note: "gong", oct: 2 },
    { note: "shang", oct: 2 },
    { note: "jue", oct: 2 },
    { note: "zhi", oct: 2 },
  ],
  // Zhi mode (G A C5 D5 E5 | lower G3 A3 C4 D4 E4): Summer expanse, bustling ports, heroic march
  zhi: [
    { note: "zhi", oct: 0.5 },
    { note: "yu", oct: 0.5 },
    { note: "gong", oct: 1 },
    { note: "shang", oct: 1 },
    { note: "jue", oct: 1 },
    { note: "zhi", oct: 1 },
    { note: "yu", oct: 1 },
    { note: "gong", oct: 2 },
  ],
  // Shang mode (D E G A C5): Autumn Qingshang poignancy, frontier grit, rhetoric dialectic
  shang: [
    { note: "yu", oct: 0.5 },
    { note: "shang", oct: 1 },
    { note: "jue", oct: 1 },
    { note: "zhi", oct: 1 },
    { note: "yu", oct: 1 },
    { note: "gong", oct: 2 },
    { note: "shang", oct: 2 },
    { note: "jue", oct: 2 },
  ],
  // Yu mode (A3 C4 D4 E4 G4 A4 C5): Winter solitude, blade-edge duel, elegiac requiem
  yu: [
    { note: "zhi", oct: 0.5 },
    { note: "yu", oct: 0.5 },
    { note: "gong", oct: 1 },
    { note: "shang", oct: 1 },
    { note: "jue", oct: 1 },
    { note: "zhi", oct: 1 },
    { note: "yu", oct: 1 },
    { note: "gong", oct: 2 },
  ],
};

// 32-step Qi (0..7) - Cheng (8..15) - Zhuan (16..23) - He (24..31) degree contours
// Values index into MODAL_LADDERS[mode] (1 = modal tonic, -1 = intentional breathing rest)
const FORM_CONTOURS: Record<Exclude<AudioScene, "combat">, ReadonlyArray<number>> = {
  title: [
    1, -1, 4, 3, 2, -1, 1, -1,
    2, 3, 5, 4, 3, 2, -1, 0,
    4, 5, 6, -1, 5, 4, 3, -1,
    4, 3, 2, 0, 1, -1, -1, -1,
  ],
  map: [
    1, 2, 3, -1, 4, 3, 2, -1,
    1, 3, 4, 5, 4, -1, 3, -1,
    4, 5, 6, 5, 4, 3, 5, -1,
    4, 3, 2, 3, 1, -1, 0, -1,
  ],
  city: [
    1, 2, 4, 3, -1, 2, 1, -1,
    3, 4, 5, 4, 3, 2, 3, -1,
    5, 6, 5, 4, -1, 5, 3, 2,
    3, 4, 2, 0, 1, -1, 1, -1,
  ],
  rhetoric: [
    1, -1, 3, 2, 4, -1, 1, -1,
    2, 4, 3, 5, -1, 4, 2, -1,
    4, 6, 5, 3, 4, 5, 2, -1,
    3, 2, 4, 0, 1, -1, -1, -1,
  ],
  duel: [
    1, 3, 4, 1, 5, 4, 3, 2,
    1, 4, 5, 3, 6, 5, 4, -1,
    5, 6, 7, 5, 6, 4, 5, 3,
    4, 5, 3, 2, 1, 4, 1, -1,
  ],
  battle: [
    1, 1, 4, 3, 1, -1, 2, 0,
    1, 3, 4, 5, 4, 3, 1, -1,
    4, 5, 6, 4, 5, 6, 7, 5,
    6, 4, 5, 3, 2, 0, 1, -1,
  ],
  inheritance: [
    1, -1, -1, 2, 3, -1, 1, -1,
    0, -1, 2, 4, 3, -1, -1, -1,
    4, -1, 5, 3, 2, -1, 0, -1,
    2, 1, 0, -1, 1, -1, -1, -1,
  ],
  endgame: [
    1, 4, 5, -1, 4, 3, 4, -1,
    1, 3, 4, 6, 5, 4, 5, -1,
    5, 6, 7, -1, 6, 5, 4, 3,
    4, 5, 3, 4, 1, -1, 1, -1,
  ],
};

function deterministicHash(a: number, b: number, c: number): number {
  let h = (a * 374761393 + b * 668265263 + c * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function normalizeAudioScene(scene: AudioScene): Exclude<AudioScene, "combat"> {
  return scene === "combat" ? "battle" : scene;
}

export function resolveModalMode(ctx: AdaptiveAudioContext): PentatonicNoteName {
  const scene = normalizeAudioScene(ctx.scene);
  const season = ctx.season ?? "spring";

  switch (scene) {
    case "title":
      return "gong";
    case "map":
      if (season === "spring") return "jue";
      if (season === "summer") return "zhi";
      if (season === "autumn") return "shang";
      return "yu";
    case "city":
      if (ctx.isDusk) return "yu";
      if (ctx.locationType === "sect" || ctx.track === "sect") return "jue";
      if (ctx.locationType === "port" || ctx.track === "merchant") return "zhi";
      if (
        ctx.locationType === "stronghold" ||
        ctx.locationType === "pass" ||
        ctx.track === "outlaw"
      ) {
        return "shang";
      }
      return "gong";
    case "rhetoric":
      return "shang";
    case "duel":
      return "yu";
    case "battle":
      return (ctx.intensity ?? 0.45) >= 0.68 ? "yu" : "zhi";
    case "inheritance":
      return "yu";
    case "endgame":
      if (ctx.track === "sect") return "jue";
      if (ctx.track === "merchant" || ctx.track === "outlaw") return "zhi";
      return "gong";
  }
}

export function describeActiveScore(ctx: AdaptiveAudioContext): ActiveScoreDescriptor {
  const scene = normalizeAudioScene(ctx.scene);
  const season = ctx.season ?? "spring";
  const mode = resolveModalMode(ctx);

  let pieceKey = `piece.${scene}`;
  if (scene === "map") {
    pieceKey = `piece.map_${season}`;
  } else if (scene === "city") {
    if (ctx.isDusk) pieceKey = "piece.city_dusk";
    else if (ctx.locationType === "sect") pieceKey = "piece.city_sect";
    else if (ctx.locationType === "port") pieceKey = "piece.city_port";
    else if (ctx.locationType === "stronghold" || ctx.locationType === "pass") {
      pieceKey = "piece.city_frontier";
    } else {
      pieceKey = "piece.city_court";
    }
  } else if (scene === "endgame") {
    pieceKey =
      ctx.track === "sect" || ctx.track === "merchant" || ctx.track === "outlaw"
        ? `piece.endgame_${ctx.track}`
        : "piece.endgame_court";
  }

  let ensembleKey = "ensemble.qin_xiao";
  if (scene === "duel") {
    ensembleKey = "ensemble.pipa_bangu";
  } else if (scene === "battle") {
    ensembleKey = "ensemble.drum_bianzhong";
  } else if (scene === "rhetoric") {
    ensembleKey = "ensemble.solo_guqin";
  } else if (scene === "inheritance") {
    ensembleKey = "ensemble.elegy_xiao";
  } else if (scene === "endgame") {
    ensembleKey = "ensemble.grand_yayue";
  } else if (scene === "map") {
    if (ctx.climateZone === "cold_steppe") ensembleKey = "ensemble.frontier_xiao";
    else if (ctx.climateZone === "subtropical_river") ensembleKey = "ensemble.jiangnan_silk";
    else if (ctx.climateZone === "mountain_basin") ensembleKey = "ensemble.valley_harmonics";
    else if (ctx.climateZone === "temperate_plain") ensembleKey = "ensemble.imperial_bells";
  } else if (scene === "city" && (ctx.locationType === "port" || ctx.hotspot === "tavern")) {
    ensembleKey = "ensemble.jiangnan_silk";
  }

  return {
    scene,
    mode,
    season,
    pieceKey,
    ensembleKey,
  };
}

function chooseLeadInstrument(
  scene: Exclude<AudioScene, "combat">,
  ctx: AdaptiveAudioContext,
  sectionIdx: number,
  stepInSection: number,
  roll: number
): {
  instrument: MelodicInstrumentKind;
  harmonic: boolean;
  articulation: PluckedArticulation;
  reverbSend: number;
} {
  const intensity = Math.max(0, Math.min(1, ctx.intensity ?? 0.4));

  if (scene === "duel") {
    const tremolo = intensity >= 0.65 && (stepInSection === 2 || stepInSection === 6);
    const strum = stepInSection === 0 && (sectionIdx === 2 || intensity >= 0.5);
    return {
      instrument: "pipa",
      harmonic: false,
      articulation: tremolo ? "tremolo" : strum ? "strum" : "pluck",
      reverbSend: 0.24,
    };
  }

  if (scene === "battle") {
    if (sectionIdx === 2 && stepInSection % 2 === 0) {
      return {
        instrument: intensity >= 0.6 ? "pipa" : "guqin",
        harmonic: false,
        articulation: intensity >= 0.65 ? "strum" : "pluck",
        reverbSend: 0.32,
      };
    }
    return {
      instrument: stepInSection % 4 === 2 ? "xiao" : "pipa",
      harmonic: false,
      articulation: intensity >= 0.7 && stepInSection === 4 ? "tremolo" : "pluck",
      reverbSend: 0.34,
    };
  }

  if (scene === "rhetoric") {
    return {
      instrument: "guqin",
      harmonic: sectionIdx === 2 && stepInSection % 3 === 1,
      articulation: "pluck",
      reverbSend: 0.36,
    };
  }

  if (scene === "inheritance") {
    return {
      instrument: stepInSection === 0 && sectionIdx >= 2 ? "guqin" : "xiao",
      harmonic: sectionIdx === 3,
      articulation: "pluck",
      reverbSend: 0.58,
    };
  }

  if (scene === "endgame") {
    if (ctx.track === "sect") {
      return {
        instrument: sectionIdx % 2 === 0 ? "guqin" : "xiao",
        harmonic: stepInSection === 6,
        articulation: "pluck",
        reverbSend: 0.52,
      };
    }
    if (ctx.track === "merchant") {
      return {
        instrument: stepInSection % 3 === 2 ? "xiao" : "pipa",
        harmonic: false,
        articulation: stepInSection === 0 ? "strum" : "pluck",
        reverbSend: 0.44,
      };
    }
    return {
      instrument: stepInSection % 4 === 0 ? "bell" : sectionIdx === 1 ? "xiao" : "guqin",
      harmonic: false,
      articulation: "pluck",
      reverbSend: 0.54,
    };
  }

  if (scene === "title") {
    const useXiao = sectionIdx === 1 || (sectionIdx === 2 && stepInSection >= 4);
    return {
      instrument: useXiao ? "xiao" : "guqin",
      harmonic: !useXiao && (stepInSection === 4 || (sectionIdx === 3 && roll > 0.45)),
      articulation: "pluck",
      reverbSend: 0.52,
    };
  }

  if (scene === "city") {
    if (ctx.isDusk) {
      return {
        instrument: stepInSection % 2 === 0 ? "xiao" : "guqin",
        harmonic: stepInSection === 4,
        articulation: "pluck",
        reverbSend: 0.5,
      };
    }
    if (ctx.locationType === "port" || ctx.hotspot === "tavern" || ctx.track === "merchant") {
      return {
        instrument: stepInSection % 4 === 3 ? "xiao" : "pipa",
        harmonic: false,
        articulation: stepInSection === 0 && roll > 0.55 ? "strum" : "pluck",
        reverbSend: 0.34,
      };
    }
    if (ctx.locationType === "sect" || ctx.hotspot === "academy") {
      return {
        instrument: sectionIdx === 1 ? "xiao" : "guqin",
        harmonic: stepInSection === 2 || stepInSection === 6,
        articulation: "pluck",
        reverbSend: 0.48,
      };
    }
    if (
      ctx.locationType === "stronghold" ||
      ctx.locationType === "pass" ||
      ctx.hotspot === "dojo"
    ) {
      return {
        instrument: stepInSection % 3 === 1 ? "xiao" : "pipa",
        harmonic: false,
        articulation: "pluck",
        reverbSend: 0.36,
      };
    }
    return {
      instrument: sectionIdx % 2 === 1 && stepInSection >= 2 ? "xiao" : "guqin",
      harmonic: stepInSection === 6 && roll > 0.5,
      articulation: "pluck",
      reverbSend: 0.42,
    };
  }

  // Map scene: colored by season & regional climateZone
  const climate = ctx.climateZone ?? "";
  const season = ctx.season ?? "spring";
  if (climate === "cold_steppe") {
    return {
      instrument: stepInSection % 3 === 0 ? "guqin" : "xiao",
      harmonic: season === "winter" && stepInSection === 4,
      articulation: "pluck",
      reverbSend: 0.54,
    };
  }
  if (climate === "subtropical_river") {
    return {
      instrument: sectionIdx === 1 ? "xiao" : "pipa",
      harmonic: false,
      articulation: stepInSection === 0 && roll > 0.6 ? "strum" : "pluck",
      reverbSend: 0.44,
    };
  }
  if (climate === "mountain_basin") {
    return {
      instrument: stepInSection % 3 === 2 ? "xiao" : "guqin",
      harmonic: stepInSection % 2 === 0 && roll > 0.38,
      articulation: "pluck",
      reverbSend: 0.58,
    };
  }
  if (climate === "coastal_hill") {
    return {
      instrument: stepInSection % 2 === 0 ? "pipa" : "guqin",
      harmonic: false,
      articulation: stepInSection === 0 ? "strum" : "pluck",
      reverbSend: 0.48,
    };
  }

  // Default / temperate_plain
  const winterHarmonic = season === "winter" && (stepInSection === 2 || stepInSection === 6);
  const autumnXiao = season === "autumn" && stepInSection % 2 === 1;
  const summerPluck = season === "summer" && sectionIdx === 2;
  return {
    instrument: autumnXiao || sectionIdx === 1 ? "xiao" : summerPluck ? "pipa" : "guqin",
    harmonic: winterHarmonic || (season === "spring" && stepInSection === 6 && roll > 0.4),
    articulation: "pluck",
    reverbSend: season === "winter" ? 0.54 : 0.45,
  };
}

function computeBaseStepSec(
  scene: Exclude<AudioScene, "combat">,
  ctx: AdaptiveAudioContext,
  sectionIdx: number,
  stepInSection: number
): number {
  const intensity = Math.max(0, Math.min(1, ctx.intensity ?? 0.4));
  const season = ctx.season ?? "spring";
  let baseSec = 0.92;

  switch (scene) {
    case "title":
      baseSec = 1.28;
      break;
    case "map":
      baseSec =
        season === "summer"
          ? 0.94
          : season === "spring"
          ? 1.04
          : season === "autumn"
          ? 1.18
          : 1.34;
      break;
    case "city":
      baseSec = ctx.isDusk ? 1.18 : ctx.locationType === "port" ? 0.84 : 0.96;
      break;
    case "rhetoric":
      baseSec = 0.96 - intensity * 0.24;
      break;
    case "duel":
      baseSec = 0.44 - intensity * 0.12;
      break;
    case "battle":
      baseSec = 0.58 - intensity * 0.14;
      break;
    case "inheritance":
      baseSec = 1.46;
      break;
    case "endgame":
      baseSec = 1.16;
      break;
  }

  // Classical rubato breathing (San-ban stretch at section cadences)
  if (stepInSection === 7) {
    return baseSec * (scene === "duel" || scene === "battle" ? 1.08 : 1.28);
  }
  if (sectionIdx === 3 && stepInSection >= 5 && scene !== "duel" && scene !== "battle") {
    return baseSec * 1.18;
  }
  return baseSec;
}

/**
 * Composes one deterministic, variation-rich musical frame in the 32-step Qi-Cheng-Zhuan-He form.
 */
export function composeAdaptiveStep(
  stepIndex: number,
  ctx: AdaptiveAudioContext
): ComposedStepPlan {
  const scene = normalizeAudioScene(ctx.scene);
  const mode = resolveModalMode(ctx);
  const ladder = MODAL_LADDERS[mode];
  const contour = FORM_CONTOURS[scene];

  const cycleIdx = Math.floor(stepIndex / 32);
  const posInCycle = stepIndex % 32;
  const sectionIdx = Math.floor(posInCycle / 8); // 0:Qi, 1:Cheng, 2:Zhuan, 3:He
  const stepInSection = posInCycle % 8;

  const sceneSalt = scene.charCodeAt(0) * 31 + scene.length * 17;
  const roll = deterministicHash(cycleIdx, posInCycle, sceneSalt);
  const ornamentRoll = deterministicHash(cycleIdx + 11, posInCycle, sceneSalt ^ 0x5a);

  const advanceSec = computeBaseStepSec(scene, ctx, sectionIdx, stepInSection);
  const intensity = Math.max(0, Math.min(1, ctx.intensity ?? 0.4));

  const voices: ScheduledMelodicNote[] = [];
  const percussion: ScheduledPercussionHit[] = [];

  // 1. Determine melodic degree with motific variation on subsequent cycles
  let degreeIdx = contour[posInCycle] ?? -1;
  if (cycleIdx > 0 && degreeIdx >= 0 && posInCycle !== 0 && posInCycle !== 28) {
    // Preserve Qi opening & He final modal cadence, gently vary interior phrasing
    if (roll < 0.18 && scene !== "duel" && scene !== "battle") {
      // Poetic ink-wash negative space variation
      degreeIdx = -1;
    } else if (roll > 0.72) {
      const neighborShift = ornamentRoll > 0.5 ? 1 : -1;
      degreeIdx = Math.max(0, Math.min(ladder.length - 1, degreeIdx + neighborShift));
    }
  }

  // Winter / Dusk sparse negative space; high-intensity Duel/Battle fills rests
  if (
    degreeIdx < 0 &&
    (scene === "duel" || scene === "battle") &&
    intensity >= 0.72 &&
    stepInSection % 2 === 1
  ) {
    degreeIdx = 1;
  }

  // 2. Schedule primary melodic voice (+ optional classical grace / passing ornament)
  if (degreeIdx >= 0) {
    const entry = ladder[Math.min(ladder.length - 1, degreeIdx)]!;
    const leadSpec = chooseLeadInstrument(scene, ctx, sectionIdx, stepInSection, roll);
    const registerMult = leadSpec.harmonic ? 2.0 : 1.0;
    const freq = SCALE_BASE_HZ[entry.note] * entry.oct * registerMult;

    const noteDur =
      leadSpec.instrument === "xiao"
        ? advanceSec * 1.32
        : leadSpec.instrument === "bell"
        ? advanceSec * 1.9
        : scene === "duel"
        ? advanceSec * 0.95
        : advanceSec * 1.45;

    const baseGain =
      leadSpec.instrument === "xiao"
        ? 0.056
        : leadSpec.instrument === "bell"
        ? 0.052
        : leadSpec.instrument === "pipa"
        ? 0.062
        : 0.068;

    const glideFromRatio =
      !leadSpec.harmonic &&
      leadSpec.instrument === "guqin" &&
      (sectionIdx === 1 || sectionIdx === 2) &&
      ornamentRoll > 0.62
        ? ornamentRoll > 0.8
          ? 0.89
          : 1.12
        : undefined;

    voices.push({
      instrument: leadSpec.instrument,
      note: entry.note,
      freq,
      offsetSec: 0,
      durationSec: noteDur,
      gain: baseGain * (0.88 + 0.22 * ornamentRoll),
      harmonic: leadSpec.harmonic,
      glideFromRatio,
      articulation: leadSpec.articulation,
      brightness: ctx.isDusk ? 0.72 : 1.0 + intensity * 0.25,
      pan: leadSpec.instrument === "xiao" ? 0.22 : leadSpec.instrument === "pipa" ? 0.1 : -0.18,
      reverbSend: leadSpec.reverbSend,
    });

    // Subtle Song-dynasty Yanyue passing grace ornament (Biangong / Qingjue or pentatonic neighbor)
    if (
      ornamentRoll > 0.84 &&
      advanceSec >= 0.78 &&
      leadSpec.instrument !== "bell" &&
      !leadSpec.harmonic
    ) {
      const useAutumnColor =
        (mode === "shang" || scene === "inheritance") && ornamentRoll > 0.91;
      const graceNote: ScaleNoteName = useAutumnColor
        ? mode === "shang"
          ? "biangong"
          : "qingjue"
        : ladder[Math.min(ladder.length - 1, degreeIdx + 1)]!.note;
      const graceOct = useAutumnColor ? 1 : entry.oct;
      voices.push({
        instrument: leadSpec.instrument === "xiao" ? "xiao" : "guqin",
        note: graceNote,
        freq: SCALE_BASE_HZ[graceNote] * graceOct,
        offsetSec: advanceSec * 0.62,
        durationSec: advanceSec * 0.52,
        gain: baseGain * 0.54,
        pan: leadSpec.instrument === "xiao" ? 0.26 : -0.12,
        reverbSend: leadSpec.reverbSend,
      });
    }
  }

  // 3. Harmonic Drone / Bianzhong Ritual Cadence / Counter-Melody Layer
  const tonicEntry = ladder[1]!; // Modal tonic
  if (posInCycle % 8 === 0) {
    // Modal root open-string silk drone or ritual bronze bell anchor on section starts
    const lowRootFreq =
      SCALE_BASE_HZ[tonicEntry.note] * (tonicEntry.oct >= 2 ? 0.5 : tonicEntry.oct * 0.5);
    const useBellAnchor =
      scene === "endgame" ||
      (scene === "title" && sectionIdx === 0) ||
      (scene === "battle" && (sectionIdx === 2 || intensity >= 0.6)) ||
      (scene === "city" && ctx.locationType === "city" && !ctx.isDusk && sectionIdx === 0) ||
      (scene === "map" && ctx.climateZone === "temperate_plain" && sectionIdx === 0);

    voices.push({
      instrument: useBellAnchor ? "bell" : "guqin",
      note: tonicEntry.note,
      freq: useBellAnchor ? lowRootFreq * 2 : Math.max(98, lowRootFreq),
      offsetSec: 0.01,
      durationSec: Math.min(3.4, advanceSec * 2.7),
      gain: useBellAnchor ? 0.044 : 0.042,
      pan: useBellAnchor ? 0.05 : -0.28,
      reverbSend: 0.56,
    });
  } else if (
    sectionIdx === 2 &&
    stepInSection === 4 &&
    (scene === "title" || scene === "map" || scene === "city" || scene === "rhetoric")
  ) {
    // Zhuan climax crystalline Guqin Fan-yin answer in upper octave
    const fifthEntry = ladder[4]!;
    voices.push({
      instrument: "guqin",
      note: fifthEntry.note,
      freq: SCALE_BASE_HZ[fifthEntry.note] * Math.min(2, fifthEntry.oct * 2),
      offsetSec: advanceSec * 0.48,
      durationSec: advanceSec * 1.4,
      gain: 0.036,
      harmonic: true,
      pan: 0.3,
      reverbSend: 0.62,
    });
  }

  // 4. Adaptive Percussion & Dramatic Vertical Layering
  if (scene === "battle") {
    // Marching war drum pulse + high-intensity siege double-beats & bronze bell crisis layer
    if (stepInSection % 2 === 0) {
      percussion.push({
        kind: "war_drum",
        offsetSec: 0,
        gain: 0.12 + intensity * 0.06,
        pitchMult: stepInSection === 0 ? 0.94 : 1.0,
        pan: -0.08,
      });
    }
    if (intensity >= 0.5 && (stepInSection === 3 || stepInSection === 7)) {
      percussion.push({
        kind: "war_drum",
        offsetSec: advanceSec * 0.5,
        gain: 0.085 + intensity * 0.04,
        pitchMult: 1.08,
        pan: 0.1,
      });
    }
    if (intensity >= 0.72 && stepInSection === 4) {
      voices.push({
        instrument: "bell",
        note: tonicEntry.note,
        freq: SCALE_BASE_HZ[tonicEntry.note],
        offsetSec: 0,
        durationSec: advanceSec * 1.8,
        gain: 0.048,
        pan: 0.25,
        reverbSend: 0.5,
      });
    }
  } else if (scene === "duel") {
    // Agile Wuxia Bangu wood-drum pulse escalating with San9 momentum
    if (stepInSection % 2 === 0) {
      percussion.push({
        kind: stepInSection === 0 ? "war_drum" : "bangu",
        offsetSec: 0,
        gain: stepInSection === 0 ? 0.1 : 0.075 + intensity * 0.045,
        pitchMult: 1.0,
        pan: stepInSection === 0 ? 0 : 0.16,
      });
    }
    if (intensity >= 0.55 && stepInSection % 2 === 1) {
      percussion.push({
        kind: "bangu",
        offsetSec: advanceSec * 0.5,
        gain: 0.055 + intensity * 0.035,
        pitchMult: 1.12,
        pan: -0.14,
      });
    }
  } else if (scene === "rhetoric" && intensity >= 0.55 && stepInSection === 0) {
    // Subtle bamboo tap marking debate round tension
    percussion.push({
      kind: "bamboo_tick",
      offsetSec: 0,
      gain: 0.06,
      pitchMult: 0.92,
    });
  } else if (scene === "city" && ctx.isDusk && posInCycle === 0) {
    // Evening watchman distant bamboo double-tap (Da-Geng)
    percussion.push(
      { kind: "bamboo_tick", offsetSec: 0.05, gain: 0.055, pitchMult: 0.78, pan: -0.35 },
      { kind: "bamboo_tick", offsetSec: 0.27, gain: 0.042, pitchMult: 0.78, pan: -0.35 }
    );
  } else if (
    scene === "map" &&
    ctx.climateZone === "cold_steppe" &&
    posInCycle % 16 === 0
  ) {
    // Distant frontier garrison drum across the northern steppe
    percussion.push({
      kind: "war_drum",
      offsetSec: 0.02,
      gain: 0.058,
      pitchMult: 0.86,
      pan: -0.3,
    });
  } else if (scene === "endgame" && posInCycle === 0) {
    // Ceremonial celebratory bronze gong wash at cycle opening
    voices.push({
      instrument: "gong",
      note: "gong",
      freq: SCALE_BASE_HZ.gong * 0.5,
      offsetSec: 0,
      durationSec: 2.8,
      gain: 0.048,
      pan: 0,
      reverbSend: 0.65,
    });
  }

  return {
    stepIndex,
    advanceSec,
    mode,
    voices,
    percussion,
  };
}
