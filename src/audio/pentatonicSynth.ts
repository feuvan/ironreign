// Web Audio API procedural Song-dynasty "Eight-Tone" pentatonic synthesizer & adaptive music director
// with hardware-clock lookahead scheduling, dual-bus crossfading, stereo silk-hall convolution reverb,
// sidechain stinger ducking, OfflineAudioContext verification seam, and deterministic cue telemetry.

import {
  createSilkHallImpulseResponse,
  getSharedPinkNoiseBuffer,
  scheduleBianzhongGongVoice,
  scheduleGuqinVoice,
  schedulePercussionVoice,
  schedulePipaZhengVoice,
  scheduleXiaoVoice,
  type BusTargets,
} from "./instruments";
import {
  composeAdaptiveStep,
  describeActiveScore,
  normalizeAudioScene,
  type ActiveScoreDescriptor,
  type AdaptiveAudioContext,
  type AudioScene,
  type AudioSeason,
  type PentatonicNoteName,
} from "./modalComposer";

export type {
  ActiveScoreDescriptor,
  AdaptiveAudioContext,
  AudioScene,
  AudioSeason,
  PentatonicNoteName,
};

export type CueName =
  | "seal_stamp"
  | "wood_clack"
  | "bamboo_tick"
  | "abacus"
  | "wine_cup"
  | "blade_clash"
  | "war_drum"
  | "alert"
  | "paper_unfurl"
  | "brush_stroke"
  | "guqin_pluck"
  | "gong_victory"
  | "xiao_defeat"
  | "fire_ignite"
  | "night_watch"
  | "requiem_bell"
  | "season_spring"
  | "season_summer"
  | "season_autumn"
  | "season_winter";

// C4 pentatonic scale (Gong C, Shang D, Jue E, Zhi G, Yu A)
export const PENTATONIC_BASE_HZ: Record<PentatonicNoteName, number> = {
  gong: 261.63,
  shang: 293.66,
  jue: 329.63,
  zhi: 392.0,
  yu: 440.0,
};

export interface CueTelemetryEvent {
  cueName: CueName;
  timestampMs: number;
  pentatonicNotes: PentatonicNoteName[];
  frequencies: number[];
  muted: boolean;
}

export interface OfflineCueRenderResult {
  cueName: CueName;
  sampleRate: number;
  length: number;
  pcm: Float32Array;
  rms: number;
  peak: number;
  peakAmplitude: number;
  dominantFreqHz: number;
  dominantHz: number;
  pentatonicMatch: boolean;
  matchedNote: PentatonicNoteName | null;
  frequencies: number[];
  usedOfflineAudioContext: boolean;
}

interface CueVoiceSpec {
  notes: PentatonicNoteName[];
  frequencies: number[];
  offsetsSec: number[];
  durationsSec: number[];
  gain: number;
  duckMusic?: boolean;
}

const CUE_SPECS: Record<CueName, CueVoiceSpec> = {
  seal_stamp: {
    notes: ["gong", "zhi"],
    frequencies: [PENTATONIC_BASE_HZ.gong * 0.5, PENTATONIC_BASE_HZ.zhi],
    offsetsSec: [0, 0.015],
    durationsSec: [0.24, 0.2],
    gain: 0.34,
    duckMusic: true,
  },
  wood_clack: {
    notes: ["jue"],
    frequencies: [PENTATONIC_BASE_HZ.jue * 2, PENTATONIC_BASE_HZ.jue],
    offsetsSec: [0, 0],
    durationsSec: [0.085, 0.055],
    gain: 0.2,
  },
  bamboo_tick: {
    notes: ["zhi", "shang"],
    frequencies: [PENTATONIC_BASE_HZ.zhi, PENTATONIC_BASE_HZ.shang],
    offsetsSec: [0, 0.012],
    durationsSec: [0.042, 0.032],
    gain: 0.12,
  },
  abacus: {
    notes: ["shang", "yu", "gong"],
    frequencies: [
      PENTATONIC_BASE_HZ.shang * 2,
      PENTATONIC_BASE_HZ.yu * 2,
      PENTATONIC_BASE_HZ.gong * 4,
    ],
    offsetsSec: [0, 0.052, 0.105],
    durationsSec: [0.08, 0.08, 0.11],
    gain: 0.2,
  },
  wine_cup: {
    notes: ["zhi", "yu"],
    frequencies: [PENTATONIC_BASE_HZ.zhi * 2, PENTATONIC_BASE_HZ.yu * 2],
    offsetsSec: [0, 0.065],
    durationsSec: [0.32, 0.42],
    gain: 0.22,
  },
  blade_clash: {
    notes: ["jue", "yu"],
    frequencies: [PENTATONIC_BASE_HZ.jue * 2, PENTATONIC_BASE_HZ.yu * 2],
    offsetsSec: [0, 0.018],
    durationsSec: [0.26, 0.32],
    gain: 0.26,
  },
  war_drum: {
    notes: ["zhi", "gong"],
    frequencies: [PENTATONIC_BASE_HZ.zhi * 0.25, PENTATONIC_BASE_HZ.gong * 0.5],
    offsetsSec: [0, 0.03],
    durationsSec: [0.42, 0.36],
    gain: 0.38,
    duckMusic: true,
  },
  alert: {
    notes: ["yu", "gong", "shang"],
    frequencies: [
      PENTATONIC_BASE_HZ.yu,
      PENTATONIC_BASE_HZ.gong * 2,
      PENTATONIC_BASE_HZ.shang * 2,
    ],
    offsetsSec: [0, 0.085, 0.17],
    durationsSec: [0.16, 0.16, 0.28],
    gain: 0.22,
  },
  paper_unfurl: {
    notes: ["shang", "yu"],
    frequencies: [PENTATONIC_BASE_HZ.shang, PENTATONIC_BASE_HZ.yu],
    offsetsSec: [0, 0.055],
    durationsSec: [0.18, 0.24],
    gain: 0.15,
  },
  brush_stroke: {
    notes: ["jue"],
    frequencies: [PENTATONIC_BASE_HZ.jue],
    offsetsSec: [0],
    durationsSec: [0.16],
    gain: 0.14,
  },
  guqin_pluck: {
    notes: ["zhi", "gong"],
    frequencies: [PENTATONIC_BASE_HZ.zhi, PENTATONIC_BASE_HZ.gong * 2],
    offsetsSec: [0, 0.04],
    durationsSec: [0.55, 0.62],
    gain: 0.24,
  },
  gong_victory: {
    notes: ["gong", "zhi", "gong"],
    frequencies: [
      PENTATONIC_BASE_HZ.gong * 0.5,
      PENTATONIC_BASE_HZ.zhi,
      PENTATONIC_BASE_HZ.gong * 2,
    ],
    offsetsSec: [0, 0.04, 0.1],
    durationsSec: [1.15, 0.95, 1.2],
    gain: 0.35,
    duckMusic: true,
  },
  xiao_defeat: {
    notes: ["yu", "zhi", "jue"],
    frequencies: [PENTATONIC_BASE_HZ.yu, PENTATONIC_BASE_HZ.zhi, PENTATONIC_BASE_HZ.jue],
    offsetsSec: [0, 0.24, 0.5],
    durationsSec: [0.42, 0.44, 0.72],
    gain: 0.24,
    duckMusic: true,
  },
  fire_ignite: {
    notes: ["shang", "zhi"],
    frequencies: [PENTATONIC_BASE_HZ.shang * 0.5, PENTATONIC_BASE_HZ.zhi * 0.5],
    offsetsSec: [0, 0.03],
    durationsSec: [0.32, 0.38],
    gain: 0.25,
  },
  night_watch: {
    notes: ["yu", "zhi"],
    frequencies: [PENTATONIC_BASE_HZ.yu * 0.5, PENTATONIC_BASE_HZ.zhi],
    offsetsSec: [0, 0.22],
    durationsSec: [0.65, 0.06],
    gain: 0.22,
  },
  requiem_bell: {
    notes: ["yu", "jue"],
    frequencies: [PENTATONIC_BASE_HZ.yu * 0.5, PENTATONIC_BASE_HZ.jue],
    offsetsSec: [0, 0.16],
    durationsSec: [1.35, 1.15],
    gain: 0.32,
    duckMusic: true,
  },
  season_spring: {
    notes: ["jue", "zhi", "yu"],
    frequencies: [
      PENTATONIC_BASE_HZ.jue * 2,
      PENTATONIC_BASE_HZ.zhi * 2,
      PENTATONIC_BASE_HZ.yu * 2,
    ],
    offsetsSec: [0, 0.18, 0.36],
    durationsSec: [0.55, 0.55, 0.85],
    gain: 0.22,
    duckMusic: true,
  },
  season_summer: {
    notes: ["zhi", "yu", "gong"],
    frequencies: [
      PENTATONIC_BASE_HZ.zhi,
      PENTATONIC_BASE_HZ.yu,
      PENTATONIC_BASE_HZ.gong * 2,
    ],
    offsetsSec: [0, 0.15, 0.31],
    durationsSec: [0.45, 0.45, 0.78],
    gain: 0.23,
    duckMusic: true,
  },
  season_autumn: {
    notes: ["yu", "zhi", "shang"],
    frequencies: [
      PENTATONIC_BASE_HZ.yu,
      PENTATONIC_BASE_HZ.zhi,
      PENTATONIC_BASE_HZ.shang,
    ],
    offsetsSec: [0, 0.24, 0.5],
    durationsSec: [0.48, 0.48, 0.88],
    gain: 0.22,
    duckMusic: true,
  },
  season_winter: {
    notes: ["yu", "gong", "yu"],
    frequencies: [
      PENTATONIC_BASE_HZ.yu * 0.5,
      PENTATONIC_BASE_HZ.gong,
      PENTATONIC_BASE_HZ.yu * 2,
    ],
    offsetsSec: [0, 0.22, 0.44],
    durationsSec: [0.95, 0.65, 1.05],
    gain: 0.22,
    duckMusic: true,
  },
};

const VOLUME_STORAGE_KEY = "ironreign_audio_volumes_v1";
const LOOKAHEAD_INTERVAL_MS = 30;
const SCHEDULE_AHEAD_SEC = 0.14;
const TITLE_THEME_BUS_GAIN = 0.68;

export const TITLE_THEME_ASSET_PATH = "audio/title_theme.mp3";

export function resolveTitleThemeUrl(baseOverride?: string): string {
  const rawBase =
    baseOverride ??
    (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ??
    "/";
  const base = rawBase.replace(/\/+$/, "");
  const clean = TITLE_THEME_ASSET_PATH.replace(/^\/+/, "");
  return `${base}/${clean}`;
}

export type ScoreChangeListener = (descriptor: ActiveScoreDescriptor) => void;

class PentatonicSynthEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private masterCompressor: DynamicsCompressorNode | null = null;

  // Dual-bus music submix + focus lowpass + sidechain ducking + stereo convolution reverb
  private musicGain: GainNode | null = null;
  private musicDuckGain: GainNode | null = null;
  private musicFocusFilter: BiquadFilterNode | null = null;
  private musicReverbInput: GainNode | null = null;
  private sceneBuses: [GainNode, GainNode] | null = null;
  private activeBusSlot: 0 | 1 = 0;

  // Mastered title-screen theme bus (routed dry into musicFocusFilter so volume, mute, focus filter & ducking apply without double-reverb)
  private titleThemeGain: GainNode | null = null;
  private titleThemeBuffer: AudioBuffer | null = null;
  private titleThemeLoadPromise: Promise<AudioBuffer | null> | null = null;
  private titleThemeLoadFailed = false;
  private titleThemeSource: AudioBufferSourceNode | null = null;
  private titleThemeStopTimer: ReturnType<typeof setTimeout> | null = null;
  private titleThemeActive = false;

  // SFX submix + shared stereo IR reverb send
  private sfxGain: GainNode | null = null;
  private sfxReverbInput: GainNode | null = null;

  private muted = false;
  private musicVolume = 0.68;
  private sfxVolume = 0.85;

  private adaptiveCtx: AdaptiveAudioContext = {
    scene: "title",
    season: "spring",
    intensity: 0.35,
    focusDampened: false,
  };

  private schedulerTimer: ReturnType<typeof setInterval> | null = null;
  private ambientRunning = false;
  private ambientWanted = false;
  private ambientStep = 0;
  private nextNoteTime = 0;
  private gestureListenersInstalled = false;

  private jitterCounter = 0;
  private telemetry: CueTelemetryEvent[] = [];
  private scoreListeners = new Set<ScoreChangeListener>();

  constructor() {
    if (typeof window !== "undefined" && window.localStorage) {
      try {
        const raw = window.localStorage.getItem(VOLUME_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as { music?: number; sfx?: number };
          if (typeof parsed.music === "number") {
            this.musicVolume = Math.max(0, Math.min(1, parsed.music));
          }
          if (typeof parsed.sfx === "number") {
            this.sfxVolume = Math.max(0, Math.min(1, parsed.sfx));
          }
        }
      } catch {
        // ignore storage failures
      }
    }
    this.installGestureAutoUnlock();
  }

  private installGestureAutoUnlock(): void {
    if (typeof window === "undefined" || this.gestureListenersInstalled) return;
    this.gestureListenersInstalled = true;

    const onFirstGesture = () => {
      if (this.muted) return;
      if (this.ambientWanted) {
        const ctx = this.ensureContext();
        if (ctx && !this.ambientRunning) {
          this.startAmbient();
        } else if (
          ctx &&
          this.ambientRunning &&
          normalizeAudioScene(this.adaptiveCtx.scene) === "title" &&
          !this.titleThemeActive &&
          !this.titleThemeLoadFailed
        ) {
          this.ensureTitleThemePlayback();
        }
      }
    };

    window.addEventListener("pointerdown", onFirstGesture, { passive: true, capture: true });
    window.addEventListener("keydown", onFirstGesture, { passive: true, capture: true });
  }

  private persistVolumes(): void {
    if (typeof window !== "undefined" && window.localStorage) {
      try {
        window.localStorage.setItem(
          VOLUME_STORAGE_KEY,
          JSON.stringify({ music: this.musicVolume, sfx: this.sfxVolume })
        );
      } catch {
        // ignore storage failures
      }
    }
  }

  private notifyScoreListeners(): void {
    if (this.scoreListeners.size === 0) return;
    const desc = this.getActiveScoreDescriptor();
    for (const fn of this.scoreListeners) {
      try {
        fn(desc);
      } catch {
        // ignore listener errors
      }
    }
  }

  public subscribeScore(listener: ScoreChangeListener): () => void {
    this.scoreListeners.add(listener);
    return () => {
      this.scoreListeners.delete(listener);
    };
  }

  public getActiveScoreDescriptor(): ActiveScoreDescriptor {
    return describeActiveScore(this.adaptiveCtx);
  }

  public getAdaptiveContext(): AdaptiveAudioContext {
    return { ...this.adaptiveCtx };
  }

  private ensureContext(): AudioContext | null {
    if (typeof window === "undefined") return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      try {
        const ctx = new AudioCtx();
        this.ctx = ctx;

        // Master output + transparent protective limiter
        this.masterGain = ctx.createGain();
        this.masterGain.gain.setValueAtTime(this.muted ? 0 : 0.85, ctx.currentTime);
        this.masterGain.connect(ctx.destination);

        this.masterCompressor = ctx.createDynamicsCompressor();
        this.masterCompressor.threshold.setValueAtTime(-10, ctx.currentTime);
        this.masterCompressor.knee.setValueAtTime(14, ctx.currentTime);
        this.masterCompressor.ratio.setValueAtTime(3.5, ctx.currentTime);
        this.masterCompressor.attack.setValueAtTime(0.006, ctx.currentTime);
        this.masterCompressor.release.setValueAtTime(0.22, ctx.currentTime);
        this.masterCompressor.connect(this.masterGain);

        // Music bus chain: [sceneBusA | sceneBusB | musicConvolver] -> focusFilter -> duckGain -> musicGain -> compressor
        this.musicGain = ctx.createGain();
        this.musicGain.gain.setValueAtTime(this.musicVolume, ctx.currentTime);
        this.musicGain.connect(this.masterCompressor);

        this.musicDuckGain = ctx.createGain();
        this.musicDuckGain.gain.setValueAtTime(1.0, ctx.currentTime);
        this.musicDuckGain.connect(this.musicGain);

        this.musicFocusFilter = ctx.createBiquadFilter();
        this.musicFocusFilter.type = "lowpass";
        this.musicFocusFilter.frequency.setValueAtTime(
          this.adaptiveCtx.focusDampened ? 1250 : 18000,
          ctx.currentTime
        );
        this.musicFocusFilter.Q.setValueAtTime(0.7, ctx.currentTime);
        this.musicFocusFilter.connect(this.musicDuckGain);

        const busA = ctx.createGain();
        const busB = ctx.createGain();
        busA.gain.setValueAtTime(1.0, ctx.currentTime);
        busB.gain.setValueAtTime(0.0001, ctx.currentTime);
        busA.connect(this.musicFocusFilter);
        busB.connect(this.musicFocusFilter);
        this.sceneBuses = [busA, busB];
        this.activeBusSlot = 0;

        this.titleThemeGain = ctx.createGain();
        this.titleThemeGain.gain.setValueAtTime(0.0001, ctx.currentTime);
        this.titleThemeGain.connect(this.musicFocusFilter);

        // Shared procedural stereo Northern Song silk-hall impulse response
        const silkIr = createSilkHallImpulseResponse(ctx, 1.85, 3.05);

        const musicConvolver = ctx.createConvolver();
        musicConvolver.buffer = silkIr;
        const musicWet = ctx.createGain();
        musicWet.gain.setValueAtTime(0.46, ctx.currentTime);
        this.musicReverbInput = ctx.createGain();
        this.musicReverbInput.gain.setValueAtTime(1.0, ctx.currentTime);
        this.musicReverbInput.connect(musicConvolver);
        musicConvolver.connect(musicWet);
        musicWet.connect(this.musicFocusFilter);

        // SFX bus chain + dedicated convolver sharing the same IR buffer so sfxVolume cleanly controls dry+wet
        this.sfxGain = ctx.createGain();
        this.sfxGain.gain.setValueAtTime(this.sfxVolume, ctx.currentTime);
        this.sfxGain.connect(this.masterCompressor);

        const sfxConvolver = ctx.createConvolver();
        sfxConvolver.buffer = silkIr;
        const sfxWet = ctx.createGain();
        sfxWet.gain.setValueAtTime(0.32, ctx.currentTime);
        this.sfxReverbInput = ctx.createGain();
        this.sfxReverbInput.gain.setValueAtTime(1.0, ctx.currentTime);
        this.sfxReverbInput.connect(sfxConvolver);
        sfxConvolver.connect(sfxWet);
        sfxWet.connect(this.sfxGain);
      } catch {
        return null;
      }
    }
    if (this.ctx.state === "suspended") {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.85, now, 0.024);
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public getMusicVolume(): number {
    return this.musicVolume;
  }

  public getSfxVolume(): number {
    return this.sfxVolume;
  }

  public setMusicVolume(v: number): void {
    this.musicVolume = Math.max(0, Math.min(1, v));
    this.persistVolumes();
    if (this.musicGain && this.ctx) {
      const now = this.ctx.currentTime;
      this.musicGain.gain.cancelScheduledValues(now);
      this.musicGain.gain.setTargetAtTime(this.musicVolume, now, 0.025);
    }
  }

  public setSfxVolume(v: number): void {
    this.sfxVolume = Math.max(0, Math.min(1, v));
    this.persistVolumes();
    if (this.sfxGain && this.ctx) {
      const now = this.ctx.currentTime;
      this.sfxGain.gain.cancelScheduledValues(now);
      this.sfxGain.gain.setTargetAtTime(this.sfxVolume, now, 0.025);
    }
  }

  public setScene(scene: AudioScene, season?: AudioSeason): void {
    this.setAdaptiveContext({
      ...this.adaptiveCtx,
      scene,
      season: season ?? this.adaptiveCtx.season,
    });
  }

  public getScene(): AudioScene {
    return this.adaptiveCtx.scene;
  }

  /**
   * Updates full gameplay-adaptive musical context.
   * Performs smooth dual-bus crossfade on primary scene transitions while preserving
   * rhythmic continuity on intra-scene climate/season/intensity shifts.
   */
  public setAdaptiveContext(next: AdaptiveAudioContext): void {
    const prevNormScene = normalizeAudioScene(this.adaptiveCtx.scene);
    const nextNormScene = normalizeAudioScene(next.scene);
    const prevDesc = describeActiveScore(this.adaptiveCtx);

    this.adaptiveCtx = {
      ...this.adaptiveCtx,
      ...next,
      season: next.season ?? this.adaptiveCtx.season ?? "spring",
    };

    if (this.musicFocusFilter && this.ctx) {
      const now = this.ctx.currentTime;
      const targetCutoff = this.adaptiveCtx.focusDampened
        ? 1250
        : this.adaptiveCtx.isDusk && nextNormScene === "city"
        ? 3400
        : 18000;
      this.musicFocusFilter.frequency.cancelScheduledValues(now);
      this.musicFocusFilter.frequency.setTargetAtTime(targetCutoff, now, 0.18);
    }

    if (prevNormScene !== nextNormScene) {
      this.ambientStep = 0;
      if (this.ambientRunning && this.ctx && this.sceneBuses) {
        const now = this.ctx.currentTime;
        const outgoing = this.sceneBuses[this.activeBusSlot];
        this.activeBusSlot = this.activeBusSlot === 0 ? 1 : 0;
        const incoming = this.sceneBuses[this.activeBusSlot];

        outgoing.gain.cancelScheduledValues(now);
        outgoing.gain.setTargetAtTime(0.0001, now, 0.16);

        const useMasteredTitleTheme =
          nextNormScene === "title" && !this.titleThemeLoadFailed;

        incoming.gain.cancelScheduledValues(now);
        incoming.gain.setValueAtTime(0.0001, now);
        incoming.gain.setTargetAtTime(
          useMasteredTitleTheme ? 0.0001 : 1.0,
          now + 0.02,
          0.2
        );

        if (useMasteredTitleTheme) {
          this.ensureTitleThemePlayback();
        } else if (prevNormScene === "title") {
          this.stopTitleThemePlayback(0.45);
        }

        // Start new scene motif immediately without waiting up to 2s for old beat
        this.nextNoteTime = now + 0.045;
      } else if (prevNormScene === "title") {
        this.stopTitleThemePlayback(0.2);
      }
    }

    const nextDesc = describeActiveScore(this.adaptiveCtx);
    if (
      prevDesc.pieceKey !== nextDesc.pieceKey ||
      prevDesc.mode !== nextDesc.mode ||
      prevDesc.ensembleKey !== nextDesc.ensembleKey
    ) {
      this.notifyScoreListeners();
    }
  }

  private triggerMusicDuck(now: number, dipGain = 0.56, recoverSec = 0.72): void {
    if (!this.musicDuckGain) return;
    this.musicDuckGain.gain.cancelScheduledValues(now);
    this.musicDuckGain.gain.setTargetAtTime(dipGain, now, 0.018);
    this.musicDuckGain.gain.setTargetAtTime(1.0, now + 0.16, recoverSec * 0.35);
  }

  private scheduleCueOnGraph(
    audioCtx: BaseAudioContext,
    targets: BusTargets,
    cueName: CueName,
    startTime: number,
    pitchMult = 1
  ): void {
    const spec = CUE_SPECS[cueName];

    switch (cueName) {
      case "wood_clack":
        schedulePercussionVoice(audioCtx, targets, {
          kind: "wood_clack",
          startTime,
          gain: spec.gain,
          pitchMult,
        });
        return;

      case "bamboo_tick":
        schedulePercussionVoice(audioCtx, targets, {
          kind: "bamboo_tick",
          startTime,
          gain: spec.gain,
          pitchMult,
        });
        return;

      case "war_drum": {
        // Anchored Zhi1 (98Hz) & Gong2 (130.81Hz) resonant drum cavity + dual-membrane thud
        schedulePercussionVoice(audioCtx, targets, {
          kind: "war_drum",
          startTime,
          gain: spec.gain * 0.82,
          pitchMult,
          reverbSend: 0.28,
        });
        const cavity = audioCtx.createOscillator();
        const cg = audioCtx.createGain();
        cavity.type = "sine";
        cavity.frequency.setValueAtTime(98.0 * pitchMult, startTime);
        cg.gain.setValueAtTime(0.0001, startTime);
        cg.gain.linearRampToValueAtTime(spec.gain * 0.65, startTime + 0.008);
        cg.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.36);
        cavity.connect(cg);
        cg.connect(targets.dry);
        cavity.start(startTime);
        cavity.stop(startTime + 0.38);
        return;
      }

      case "seal_stamp": {
        // Deep carved stone-chop impact on Gong3 (130.81Hz) + Zhi4 (392Hz) bronze/jade overtone
        const low = audioCtx.createOscillator();
        const lg = audioCtx.createGain();
        low.type = "triangle";
        low.frequency.setValueAtTime(130.81 * pitchMult, startTime);
        low.frequency.exponentialRampToValueAtTime(98.0 * pitchMult, startTime + 0.22);
        lg.gain.setValueAtTime(0.0001, startTime);
        lg.gain.linearRampToValueAtTime(spec.gain, startTime + 0.006);
        lg.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.24);
        low.connect(lg);
        lg.connect(targets.dry);
        low.start(startTime);
        low.stop(startTime + 0.26);

        scheduleBianzhongGongVoice(audioCtx, targets, {
          freq: PENTATONIC_BASE_HZ.zhi * pitchMult,
          startTime: startTime + 0.014,
          durationSec: 0.26,
          gain: spec.gain * 0.58,
          kind: "bell",
          reverbSend: 0.25,
        });

        const stampNoise = audioCtx.createBufferSource();
        stampNoise.buffer = getSharedPinkNoiseBuffer(audioCtx);
        const bp = audioCtx.createBiquadFilter();
        bp.type = "bandpass";
        bp.frequency.setValueAtTime(540, startTime);
        const ng = audioCtx.createGain();
        ng.gain.setValueAtTime(0.14, startTime);
        ng.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.048);
        stampNoise.connect(bp);
        bp.connect(ng);
        ng.connect(targets.dry);
        stampNoise.start(startTime);
        stampNoise.stop(startTime + 0.055);
        return;
      }

      case "blade_clash": {
        // Tempered steel ring anchored at Jue5 (659.26Hz) & Yu5 (880Hz) + metallic clash transient
        for (let i = 0; i < spec.frequencies.length; i++) {
          const f = spec.frequencies[i]! * pitchMult;
          const t0 = startTime + (spec.offsetsSec[i] ?? 0);
          const dur = spec.durationsSec[i] ?? 0.26;
          scheduleBianzhongGongVoice(audioCtx, targets, {
            freq: f,
            startTime: t0,
            durationSec: dur,
            gain: spec.gain * 0.72,
            kind: "bell",
            reverbSend: 0.22,
          });
        }
        const clashSrc = audioCtx.createBufferSource();
        clashSrc.buffer = getSharedPinkNoiseBuffer(audioCtx);
        const hp = audioCtx.createBiquadFilter();
        hp.type = "bandpass";
        hp.frequency.setValueAtTime(2850 * pitchMult, startTime);
        hp.Q.setValueAtTime(2.2, startTime);
        const cg = audioCtx.createGain();
        cg.gain.setValueAtTime(0.22, startTime);
        cg.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.055);
        clashSrc.connect(hp);
        hp.connect(cg);
        cg.connect(targets.dry);
        clashSrc.start(startTime);
        clashSrc.stop(startTime + 0.065);
        return;
      }

      case "gong_victory":
        scheduleBianzhongGongVoice(audioCtx, targets, {
          freq: PENTATONIC_BASE_HZ.gong * 0.5,
          startTime,
          durationSec: 1.25,
          gain: spec.gain,
          kind: "gong",
          reverbSend: 0.55,
        });
        scheduleBianzhongGongVoice(audioCtx, targets, {
          freq: PENTATONIC_BASE_HZ.zhi,
          startTime: startTime + 0.06,
          durationSec: 0.95,
          gain: spec.gain * 0.46,
          kind: "bell",
          reverbSend: 0.45,
        });
        return;

      case "xiao_defeat":
        spec.frequencies.forEach((f, idx) => {
          scheduleXiaoVoice(audioCtx, targets, {
            freq: f,
            startTime: startTime + (spec.offsetsSec[idx] ?? 0),
            durationSec: spec.durationsSec[idx] ?? 0.45,
            gain: spec.gain * (idx === 2 ? 0.92 : 0.82),
            reverbSend: 0.52,
          });
        });
        return;

      case "guqin_pluck":
        scheduleGuqinVoice(audioCtx, targets, {
          freq: PENTATONIC_BASE_HZ.zhi * pitchMult,
          startTime,
          durationSec: 0.58,
          gain: spec.gain,
          glideFromRatio: 0.92,
          reverbSend: 0.42,
        });
        scheduleGuqinVoice(audioCtx, targets, {
          freq: PENTATONIC_BASE_HZ.gong * 2 * pitchMult,
          startTime: startTime + 0.045,
          durationSec: 0.62,
          gain: spec.gain * 0.52,
          harmonic: true,
          reverbSend: 0.5,
        });
        return;

      case "abacus":
        spec.frequencies.forEach((f, idx) => {
          schedulePipaZhengVoice(audioCtx, targets, {
            freq: f * pitchMult,
            startTime: startTime + (spec.offsetsSec[idx] ?? 0),
            durationSec: spec.durationsSec[idx] ?? 0.08,
            gain: spec.gain * 0.85,
            brightness: 0.85,
            reverbSend: 0.12,
          });
        });
        return;

      case "wine_cup":
        spec.frequencies.forEach((f, idx) => {
          scheduleGuqinVoice(audioCtx, targets, {
            freq: f,
            startTime: startTime + (spec.offsetsSec[idx] ?? 0),
            durationSec: spec.durationsSec[idx] ?? 0.35,
            gain: spec.gain * 0.85,
            harmonic: true,
            reverbSend: 0.45,
          });
        });
        return;

      case "requiem_bell":
        spec.frequencies.forEach((f, idx) => {
          scheduleBianzhongGongVoice(audioCtx, targets, {
            freq: f,
            startTime: startTime + (spec.offsetsSec[idx] ?? 0),
            durationSec: spec.durationsSec[idx] ?? 1.2,
            gain: spec.gain * (idx === 0 ? 0.95 : 0.65),
            kind: "bell",
            reverbSend: 0.6,
          });
        });
        return;

      case "night_watch":
        scheduleBianzhongGongVoice(audioCtx, targets, {
          freq: PENTATONIC_BASE_HZ.yu * 0.5,
          startTime,
          durationSec: 0.75,
          gain: spec.gain * 0.8,
          kind: "bell",
          reverbSend: 0.52,
        });
        schedulePercussionVoice(audioCtx, targets, {
          kind: "bamboo_tick",
          startTime: startTime + 0.22,
          gain: spec.gain * 0.65,
          pitchMult: 0.82,
        });
        return;

      case "season_spring":
        spec.frequencies.forEach((f, idx) => {
          scheduleGuqinVoice(audioCtx, targets, {
            freq: f,
            startTime: startTime + (spec.offsetsSec[idx] ?? 0),
            durationSec: spec.durationsSec[idx] ?? 0.6,
            gain: spec.gain * 0.78,
            harmonic: true,
            reverbSend: 0.55,
          });
        });
        return;

      case "season_summer":
        spec.frequencies.forEach((f, idx) => {
          schedulePipaZhengVoice(audioCtx, targets, {
            freq: f,
            startTime: startTime + (spec.offsetsSec[idx] ?? 0),
            durationSec: spec.durationsSec[idx] ?? 0.5,
            gain: spec.gain * 0.78,
            articulation: idx === 2 ? "strum" : "pluck",
            reverbSend: 0.42,
          });
        });
        return;

      case "season_autumn":
        spec.frequencies.forEach((f, idx) => {
          scheduleXiaoVoice(audioCtx, targets, {
            freq: f,
            startTime: startTime + (spec.offsetsSec[idx] ?? 0),
            durationSec: spec.durationsSec[idx] ?? 0.55,
            gain: spec.gain * 0.82,
            reverbSend: 0.54,
          });
        });
        return;

      case "season_winter":
        scheduleGuqinVoice(audioCtx, targets, {
          freq: spec.frequencies[0]!,
          startTime,
          durationSec: 0.95,
          gain: spec.gain * 0.88,
          reverbSend: 0.56,
        });
        scheduleGuqinVoice(audioCtx, targets, {
          freq: spec.frequencies[1]!,
          startTime: startTime + 0.22,
          durationSec: 0.7,
          gain: spec.gain * 0.65,
          reverbSend: 0.52,
        });
        scheduleGuqinVoice(audioCtx, targets, {
          freq: spec.frequencies[2]!,
          startTime: startTime + 0.44,
          durationSec: 1.05,
          gain: spec.gain * 0.58,
          harmonic: true,
          reverbSend: 0.62,
        });
        return;

      default: {
        // paper_unfurl, brush_stroke, alert, fire_ignite
        for (let i = 0; i < spec.frequencies.length; i++) {
          const freq = spec.frequencies[i]! * pitchMult;
          const offset = spec.offsetsSec[i] ?? 0;
          const dur = spec.durationsSec[i] ?? 0.2;
          const t0 = startTime + offset;

          const osc = audioCtx.createOscillator();
          const filter = audioCtx.createBiquadFilter();
          const gain = audioCtx.createGain();

          osc.type = cueName === "fire_ignite" ? "sawtooth" : cueName === "alert" ? "triangle" : "sine";
          osc.frequency.setValueAtTime(freq, t0);

          filter.type = "lowpass";
          filter.frequency.setValueAtTime(cueName === "fire_ignite" ? 960 : 2100, t0);

          gain.gain.setValueAtTime(0.0001, t0);
          gain.gain.linearRampToValueAtTime(spec.gain, t0 + 0.01);
          gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

          osc.connect(filter);
          filter.connect(gain);
          gain.connect(targets.dry);
          osc.start(t0);
          osc.stop(t0 + dur + 0.02);
        }

        if (cueName === "paper_unfurl" || cueName === "brush_stroke" || cueName === "fire_ignite") {
          const src = audioCtx.createBufferSource();
          src.buffer = getSharedPinkNoiseBuffer(audioCtx);
          const filter = audioCtx.createBiquadFilter();
          filter.type = "bandpass";
          filter.frequency.setValueAtTime(
            cueName === "paper_unfurl" ? 1350 : cueName === "brush_stroke" ? 980 : 520,
            startTime
          );
          filter.Q.setValueAtTime(1.4, startTime);

          const nGain = audioCtx.createGain();
          const noiseDur = cueName === "fire_ignite" ? 0.24 : 0.11;
          nGain.gain.setValueAtTime(cueName === "fire_ignite" ? 0.2 : 0.11, startTime);
          nGain.gain.exponentialRampToValueAtTime(0.0001, startTime + noiseDur);

          src.connect(filter);
          filter.connect(nGain);
          nGain.connect(targets.dry);
          src.start(startTime);
          src.stop(startTime + noiseDur + 0.02);
        }
      }
    }
  }

  public playCue(cueName: CueName): CueTelemetryEvent {
    const spec = CUE_SPECS[cueName];
    const event: CueTelemetryEvent = {
      cueName,
      timestampMs: Date.now(),
      pentatonicNotes: spec.notes.slice(),
      frequencies: spec.frequencies.slice(),
      muted: this.muted,
    };
    this.telemetry.push(event);
    if (this.telemetry.length > 200) {
      this.telemetry.shift();
    }

    if (!this.muted && this.sfxVolume > 0.001) {
      const ctx = this.ensureContext();
      const dry = this.sfxGain ?? this.masterGain;
      if (ctx && dry) {
        const shouldJitter =
          cueName === "blade_clash" ||
          cueName === "wood_clack" ||
          cueName === "bamboo_tick" ||
          cueName === "abacus";
        this.jitterCounter = (this.jitterCounter + 1) % 7;
        const offsets = [1.0, 1.024, 0.978, 1.015, 0.972, 1.03, 0.988];
        const pitchMult = shouldJitter ? offsets[this.jitterCounter]! : 1.0;

        if (spec.duckMusic) {
          this.triggerMusicDuck(ctx.currentTime);
        }
        this.scheduleCueOnGraph(
          ctx,
          { dry, reverb: this.sfxReverbInput },
          cueName,
          ctx.currentTime,
          pitchMult
        );
      }
    }
    return event;
  }

  private scheduleComposedStepAt(stepTime: number): number {
    const plan = composeAdaptiveStep(this.ambientStep, this.adaptiveCtx);
    this.ambientStep += 1;

    if (this.muted || this.musicVolume <= 0.001) {
      return plan.advanceSec;
    }

    const ctx = this.ctx;
    const dryBus = this.sceneBuses ? this.sceneBuses[this.activeBusSlot] : this.musicGain;
    if (!ctx || !dryBus) return plan.advanceSec;

    const targets: BusTargets = {
      dry: dryBus,
      reverb: this.musicReverbInput,
    };

    for (const v of plan.voices) {
      const t0 = stepTime + v.offsetSec;
      switch (v.instrument) {
        case "guqin":
          scheduleGuqinVoice(ctx, targets, {
            freq: v.freq,
            startTime: t0,
            durationSec: v.durationSec,
            gain: v.gain,
            harmonic: v.harmonic,
            glideFromRatio: v.glideFromRatio,
            pan: v.pan,
            reverbSend: v.reverbSend,
          });
          break;
        case "xiao":
          scheduleXiaoVoice(ctx, targets, {
            freq: v.freq,
            startTime: t0,
            durationSec: v.durationSec,
            gain: v.gain,
            pan: v.pan,
            reverbSend: v.reverbSend,
          });
          break;
        case "pipa":
          schedulePipaZhengVoice(ctx, targets, {
            freq: v.freq,
            startTime: t0,
            durationSec: v.durationSec,
            gain: v.gain,
            articulation: v.articulation,
            brightness: v.brightness,
            pan: v.pan,
            reverbSend: v.reverbSend,
          });
          break;
        case "bell":
        case "gong":
          scheduleBianzhongGongVoice(ctx, targets, {
            freq: v.freq,
            startTime: t0,
            durationSec: v.durationSec,
            gain: v.gain,
            kind: v.instrument,
            pan: v.pan,
            reverbSend: v.reverbSend,
          });
          break;
      }
    }

    for (const p of plan.percussion) {
      schedulePercussionVoice(ctx, targets, {
        kind: p.kind,
        startTime: stepTime + p.offsetSec,
        gain: p.gain,
        pitchMult: p.pitchMult,
        pan: p.pan,
      });
    }

    return plan.advanceSec;
  }

  private shouldSuppressProceduralForTitle(): boolean {
    return (
      normalizeAudioScene(this.adaptiveCtx.scene) === "title" &&
      !this.titleThemeLoadFailed
    );
  }

  private loadTitleThemeBuffer(ctx: AudioContext): Promise<AudioBuffer | null> {
    if (this.titleThemeBuffer) {
      return Promise.resolve(this.titleThemeBuffer);
    }
    if (this.titleThemeLoadFailed) {
      return Promise.resolve(null);
    }
    if (this.titleThemeLoadPromise) {
      return this.titleThemeLoadPromise;
    }
    if (typeof fetch !== "function" || typeof ctx.decodeAudioData !== "function") {
      this.titleThemeLoadFailed = true;
      return Promise.resolve(null);
    }

    const url = resolveTitleThemeUrl();
    this.titleThemeLoadPromise = fetch(url)
      .then((res) => {
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        return res.arrayBuffer();
      })
      .then((arrayBuf) => ctx.decodeAudioData(arrayBuf.slice(0)))
      .then((decoded) => {
        this.titleThemeBuffer = decoded;
        return decoded;
      })
      .catch(() => {
        this.titleThemeLoadFailed = true;
        return null;
      })
      .finally(() => {
        this.titleThemeLoadPromise = null;
      });

    return this.titleThemeLoadPromise;
  }

  private startTitleThemeSource(ctx: AudioContext, buffer: AudioBuffer): void {
    if (!this.titleThemeGain) return;
    if (this.titleThemeStopTimer) {
      clearTimeout(this.titleThemeStopTimer);
      this.titleThemeStopTimer = null;
    }
    if (this.titleThemeSource && this.titleThemeActive) {
      return;
    }
    if (this.titleThemeSource) {
      try {
        this.titleThemeSource.stop();
      } catch {
        // already stopped
      }
      try {
        this.titleThemeSource.disconnect();
      } catch {
        // ignore disconnect errors
      }
      this.titleThemeSource = null;
    }

    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    src.connect(this.titleThemeGain);

    this.titleThemeGain.gain.cancelScheduledValues(now);
    this.titleThemeGain.gain.setValueAtTime(0.0001, now);
    this.titleThemeGain.gain.setTargetAtTime(TITLE_THEME_BUS_GAIN, now + 0.02, 0.28);

    // Silence any lingering procedural notes on the active scene bus
    if (this.sceneBuses) {
      for (const bus of this.sceneBuses) {
        bus.gain.cancelScheduledValues(now);
        bus.gain.setTargetAtTime(0.0001, now, 0.14);
      }
    }

    src.start(now);
    this.titleThemeSource = src;
    this.titleThemeActive = true;
  }

  private ensureTitleThemePlayback(): void {
    const ctx = this.ctx;
    if (!ctx || !this.ambientRunning) return;
    if (normalizeAudioScene(this.adaptiveCtx.scene) !== "title") return;
    if (this.titleThemeLoadFailed) return;

    if (this.titleThemeBuffer) {
      this.startTitleThemeSource(ctx, this.titleThemeBuffer);
      return;
    }

    void this.loadTitleThemeBuffer(ctx).then((buffer) => {
      if (!this.ambientRunning || !this.ctx) return;
      if (normalizeAudioScene(this.adaptiveCtx.scene) !== "title") return;
      if (buffer) {
        this.startTitleThemeSource(this.ctx, buffer);
      } else {
        // Graceful fallback to procedural pentatonic title score if asset fails to load/decode
        const now = this.ctx.currentTime;
        if (this.sceneBuses) {
          const activeBus = this.sceneBuses[this.activeBusSlot];
          activeBus.gain.cancelScheduledValues(now);
          activeBus.gain.setTargetAtTime(1.0, now, 0.2);
        }
        this.nextNoteTime = now + 0.04;
        this.pumpLookaheadScheduler();
      }
    });
  }

  private stopTitleThemePlayback(fadeSec = 0.4): void {
    this.titleThemeActive = false;
    if (this.titleThemeStopTimer) {
      clearTimeout(this.titleThemeStopTimer);
      this.titleThemeStopTimer = null;
    }
    const outgoingSrc = this.titleThemeSource;
    if (!outgoingSrc) return;

    if (this.titleThemeGain && this.ctx) {
      const now = this.ctx.currentTime;
      this.titleThemeGain.gain.cancelScheduledValues(now);
      this.titleThemeGain.gain.setTargetAtTime(
        0.0001,
        now,
        Math.max(0.03, fadeSec / 3.2)
      );
    }

    const delayMs = Math.max(40, Math.round((fadeSec + 0.12) * 1000));
    this.titleThemeStopTimer = setTimeout(() => {
      this.titleThemeStopTimer = null;
      if (this.titleThemeSource === outgoingSrc) {
        this.titleThemeSource = null;
      }
      try {
        outgoingSrc.stop();
      } catch {
        // ignore if already stopped
      }
      try {
        outgoingSrc.disconnect();
      } catch {
        // ignore disconnect errors
      }
    }, delayMs);
  }

  private pumpLookaheadScheduler(): void {
    if (!this.ambientRunning) return;
    const ctx = this.ctx;
    if (!ctx) return;

    if (this.shouldSuppressProceduralForTitle()) {
      this.nextNoteTime = ctx.currentTime + 0.08;
      return;
    }

    if (ctx.state === "suspended") {
      // Wait cleanly while browser awaits first user gesture
      this.nextNoteTime = ctx.currentTime + 0.04;
      return;
    }

    // Clamp after background tab throttling so notes never burst-clump
    if (ctx.currentTime - this.nextNoteTime > 0.55) {
      this.nextNoteTime = ctx.currentTime + 0.03;
    }

    let guard = 0;
    while (this.nextNoteTime < ctx.currentTime + SCHEDULE_AHEAD_SEC && guard < 6) {
      const advanceSec = this.scheduleComposedStepAt(this.nextNoteTime);
      this.nextNoteTime += Math.max(0.18, advanceSec);
      guard += 1;
    }
  }

  public startAmbient(): void {
    this.ambientWanted = true;
    if (this.ambientRunning) {
      if (this.ctx && this.ctx.state === "suspended") {
        void this.ctx.resume().catch(() => {});
      }
      if (normalizeAudioScene(this.adaptiveCtx.scene) === "title") {
        this.ensureTitleThemePlayback();
      }
      return;
    }
    const ctx = this.ensureContext();
    if (!ctx) return;

    this.ambientRunning = true;
    this.nextNoteTime = ctx.currentTime + 0.035;
    if (normalizeAudioScene(this.adaptiveCtx.scene) === "title" && !this.titleThemeLoadFailed) {
      this.ensureTitleThemePlayback();
    } else {
      if (this.sceneBuses) {
        const activeBus = this.sceneBuses[this.activeBusSlot];
        activeBus.gain.cancelScheduledValues(ctx.currentTime);
        activeBus.gain.setTargetAtTime(1.0, ctx.currentTime, 0.08);
      }
      this.pumpLookaheadScheduler();
    }
    this.schedulerTimer = setInterval(() => {
      this.pumpLookaheadScheduler();
    }, LOOKAHEAD_INTERVAL_MS);
  }

  public stopAmbient(): void {
    this.ambientWanted = false;
    this.ambientRunning = false;
    this.stopTitleThemePlayback(0.2);
    if (this.schedulerTimer) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
  }

  public isAmbientRunning(): boolean {
    return this.ambientRunning;
  }

  public isTitleThemeActive(): boolean {
    return this.titleThemeActive;
  }

  public hasTitleThemeBuffer(): boolean {
    return this.titleThemeBuffer !== null;
  }

  public getCueTelemetry(): CueTelemetryEvent[] {
    return this.telemetry.slice();
  }

  public clearCueTelemetry(): void {
    this.telemetry = [];
  }

  /**
   * OfflineAudioContext verification seam: renders a cue into a Float32Array PCM buffer
   * and measures RMS, peak, and dominant pentatonic frequency via Goertzel analysis.
   */
  public async renderCueOffline(
    cueName: CueName,
    durationSec = 0.5
  ): Promise<OfflineCueRenderResult> {
    const spec = CUE_SPECS[cueName];
    const sampleRate = 22050;
    const length = Math.max(512, Math.floor(sampleRate * durationSec));

    let pcm: Float32Array;
    let usedOfflineAudioContext = false;

    const OfflineCtx =
      typeof window !== "undefined"
        ? window.OfflineAudioContext ||
          (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext })
            .webkitOfflineAudioContext
        : undefined;

    if (OfflineCtx) {
      usedOfflineAudioContext = true;
      const offline = new OfflineCtx(1, length, sampleRate);
      this.scheduleCueOnGraph(offline, { dry: offline.destination }, cueName, 0.01);
      const rendered = await offline.startRendering();
      pcm = new Float32Array(rendered.getChannelData(0));
    } else {
      // Deterministic pure-JS fallback when running in headless Node without WebAudio
      pcm = new Float32Array(length);
      for (let v = 0; v < spec.frequencies.length; v++) {
        const freq = spec.frequencies[v]!;
        const offsetSamples = Math.floor((spec.offsetsSec[v] ?? 0) * sampleRate);
        const durSamples = Math.max(1, Math.floor((spec.durationsSec[v] ?? 0.2) * sampleRate));
        for (let i = 0; i < durSamples && offsetSamples + i < length; i++) {
          const env = Math.exp((-4.5 * i) / durSamples);
          const phase = (2 * Math.PI * freq * i) / sampleRate;
          pcm[offsetSamples + i] =
            (pcm[offsetSamples + i] ?? 0) + Math.sin(phase) * spec.gain * env;
        }
      }
    }

    let sumSq = 0;
    let peak = 0;
    for (let i = 0; i < pcm.length; i++) {
      const s = pcm[i] ?? 0;
      sumSq += s * s;
      const abs = Math.abs(s);
      if (abs > peak) peak = abs;
    }
    const rms = Math.sqrt(sumSq / pcm.length);

    // Measure spectral energy across candidate cue + pentatonic octave frequencies via Goertzel
    const pentatonicTable: Array<{ note: PentatonicNoteName; freq: number }> = [];
    for (const [note, base] of Object.entries(PENTATONIC_BASE_HZ) as Array<
      [PentatonicNoteName, number]
    >) {
      for (const mult of [0.25, 0.5, 1, 2, 4]) {
        pentatonicTable.push({ note, freq: Number((base * mult).toFixed(2)) });
      }
    }

    const candidateFreqs = Array.from(
      new Set([...spec.frequencies, ...pentatonicTable.map((p) => p.freq)])
    );
    let dominantFreqHz = spec.frequencies[0] ?? PENTATONIC_BASE_HZ.gong;
    let bestMag = -1;
    const analysisLen = Math.min(pcm.length, 4096);
    for (const f of candidateFreqs) {
      const omega = (2 * Math.PI * f) / sampleRate;
      const coeff = 2 * Math.cos(omega);
      let q1 = 0;
      let q2 = 0;
      for (let n = 0; n < analysisLen; n++) {
        const q0 = coeff * q1 - q2 + (pcm[n] ?? 0);
        q2 = q1;
        q1 = q0;
      }
      const mag = q1 * q1 + q2 * q2 - q1 * q2 * coeff;
      if (mag > bestMag) {
        bestMag = mag;
        dominantFreqHz = f;
      }
    }

    let matchedNote: PentatonicNoteName | null = null;
    for (const entry of pentatonicTable) {
      if (Math.abs(entry.freq - dominantFreqHz) / entry.freq <= 0.025) {
        matchedNote = entry.note;
        break;
      }
    }
    const pentatonicMatch = matchedNote !== null;

    return {
      cueName,
      sampleRate,
      length: pcm.length,
      pcm,
      rms,
      peak,
      peakAmplitude: peak,
      dominantFreqHz,
      dominantHz: dominantFreqHz,
      pentatonicMatch,
      matchedNote,
      frequencies: spec.frequencies.slice(),
      usedOfflineAudioContext,
    };
  }
}

export const pentatonicSynth = new PentatonicSynthEngine();

export function playCue(cueName: CueName): CueTelemetryEvent {
  return pentatonicSynth.playCue(cueName);
}

export function getCueTelemetry(): CueTelemetryEvent[] {
  return pentatonicSynth.getCueTelemetry();
}

export function clearCueTelemetry(): void {
  pentatonicSynth.clearCueTelemetry();
}

export function renderCueOffline(
  cueName: CueName,
  durationSec = 0.5
): Promise<OfflineCueRenderResult> {
  return pentatonicSynth.renderCueOffline(cueName, durationSec);
}

if (typeof window !== "undefined") {
  const audioApi = {
    playCue,
    getCueTelemetry,
    clearCueTelemetry,
    renderCueOffline,
    setMuted: (muted: boolean) => pentatonicSynth.setMuted(muted),
    isMuted: () => pentatonicSynth.isMuted(),
    getActiveScoreDescriptor: () => pentatonicSynth.getActiveScoreDescriptor(),
    isTitleThemeActive: () => pentatonicSynth.isTitleThemeActive(),
    hasTitleThemeBuffer: () => pentatonicSynth.hasTitleThemeBuffer(),
  };
  (window as unknown as Record<string, unknown>).__ironReignAudio = audioApi;
  (window as unknown as Record<string, unknown>).__ironreignAudio = audioApi;
}
