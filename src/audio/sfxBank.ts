// Hybrid SFX & Stinger Bank for Iron Reign (28 cues: 20 core + 8 fine-grained cues).
// Sample-first playback with Round-Robin micro-variation & voice-capping, seamless zero-latency
// physical-modeling fallback, and deterministic OfflineAudioContext pentatonic verification seam.

import { AudioAssetLoader } from "./audioAssetLoader";
import { SFX_CATALOG, type CueName } from "./audioManifest";
import {
  getSharedPinkNoiseBuffer,
  scheduleBianzhongGongVoice,
  scheduleGuqinVoice,
  schedulePercussionVoice,
  schedulePipaZhengVoice,
  scheduleXiaoVoice,
  type BusTargets,
} from "./instruments";
import type { PentatonicNoteName } from "./modalComposer";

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

export const CUE_SPECS: Record<CueName, CueVoiceSpec> = {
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
  // 8 newly introduced fine-grained cues
  finisher_impact: {
    notes: ["gong", "jue", "zhi"],
    frequencies: [
      PENTATONIC_BASE_HZ.gong * 0.5,
      PENTATONIC_BASE_HZ.jue * 2,
      PENTATONIC_BASE_HZ.zhi,
    ],
    offsetsSec: [0, 0.015, 0.045],
    durationsSec: [0.48, 0.36, 0.52],
    gain: 0.38,
    duckMusic: true,
  },
  siege_ram: {
    notes: ["zhi", "shang"],
    frequencies: [PENTATONIC_BASE_HZ.zhi * 0.25, PENTATONIC_BASE_HZ.shang * 0.5],
    offsetsSec: [0, 0.025],
    durationsSec: [0.55, 0.42],
    gain: 0.4,
    duckMusic: true,
  },
  arrow_volley: {
    notes: ["zhi", "yu"],
    frequencies: [PENTATONIC_BASE_HZ.zhi, PENTATONIC_BASE_HZ.yu],
    offsetsSec: [0, 0.04],
    durationsSec: [0.22, 0.24],
    gain: 0.24,
  },
  march_hooves: {
    notes: ["gong", "shang"],
    frequencies: [PENTATONIC_BASE_HZ.gong * 0.5, PENTATONIC_BASE_HZ.shang * 0.5],
    offsetsSec: [0, 0.11],
    durationsSec: [0.16, 0.16],
    gain: 0.24,
  },
  coin_clink: {
    notes: ["zhi", "yu", "gong"],
    frequencies: [
      PENTATONIC_BASE_HZ.zhi * 4,
      PENTATONIC_BASE_HZ.yu * 4,
      PENTATONIC_BASE_HZ.gong * 4,
    ],
    offsetsSec: [0, 0.05, 0.1],
    durationsSec: [0.18, 0.18, 0.22],
    gain: 0.2,
  },
  stealth_step: {
    notes: ["yu", "jue"],
    frequencies: [PENTATONIC_BASE_HZ.yu * 0.5, PENTATONIC_BASE_HZ.jue * 0.5],
    offsetsSec: [0, 0.09],
    durationsSec: [0.16, 0.16],
    gain: 0.16,
  },
  page_turn: {
    notes: ["jue", "shang"],
    frequencies: [PENTATONIC_BASE_HZ.jue, PENTATONIC_BASE_HZ.shang],
    offsetsSec: [0, 0.06],
    durationsSec: [0.14, 0.14],
    gain: 0.15,
  },
  endgame_fanfare: {
    notes: ["gong", "zhi", "gong"],
    frequencies: [
      PENTATONIC_BASE_HZ.gong * 0.5,
      PENTATONIC_BASE_HZ.zhi,
      PENTATONIC_BASE_HZ.gong * 2,
    ],
    offsetsSec: [0, 0.05, 0.12],
    durationsSec: [1.35, 1.15, 1.4],
    gain: 0.36,
    duckMusic: true,
  },
};

const PITCH_JITTER_TABLE = [1.0, 1.024, 0.978, 1.015, 0.972, 1.03, 0.988];
const PAN_JITTER_TABLE = [0, 0.09, -0.08, 0.06, -0.11, 0.05, -0.05];

export class SfxBank {
  private readonly loader: AudioAssetLoader;
  private jitterCounter = 0;
  private telemetry: CueTelemetryEvent[] = [];
  private activeVoiceCounts = new Map<CueName, number>();

  constructor(loader: AudioAssetLoader) {
    this.loader = loader;
  }

  public warmupFrequentCues(ctx: AudioContext): void {
    const frequent: CueName[] = [
      "wood_clack",
      "bamboo_tick",
      "seal_stamp",
      "paper_unfurl",
      "page_turn",
      "alert",
      "blade_clash",
      "war_drum",
      "abacus",
      "coin_clink",
    ];
    // Delay & serialize SFX warmup so startup artwork/portraits always win HTTP connection slots first
    this.loader.prefetchIdle(
      ctx,
      "sfx",
      frequent.map((id) => SFX_CATALOG[id].assetPath),
      1800
    );
  }

  public recordTelemetry(cueName: CueName, muted: boolean): CueTelemetryEvent {
    const spec = CUE_SPECS[cueName];
    const event: CueTelemetryEvent = {
      cueName,
      timestampMs: Date.now(),
      pentatonicNotes: spec.notes.slice(),
      frequencies: spec.frequencies.slice(),
      muted,
    };
    this.telemetry.push(event);
    if (this.telemetry.length > 200) {
      this.telemetry.shift();
    }
    return event;
  }

  public getTelemetry(): CueTelemetryEvent[] {
    return this.telemetry.slice();
  }

  public clearTelemetry(): void {
    this.telemetry = [];
  }

  public playLive(ctx: AudioContext, targets: BusTargets, cueName: CueName): void {
    const meta = SFX_CATALOG[cueName];
    const currentVoices = this.activeVoiceCounts.get(cueName) ?? 0;
    if (currentVoices >= meta.maxConcurrent) {
      return;
    }

    this.jitterCounter = (this.jitterCounter + 1) % PITCH_JITTER_TABLE.length;
    const pitchMult = meta.jitter ? PITCH_JITTER_TABLE[this.jitterCounter]! : 1.0;
    const panOffset = meta.jitter ? PAN_JITTER_TABLE[this.jitterCounter]! : 0;

    const cached = this.loader.getCached("sfx", meta.assetPath);
    if (cached) {
      this.playSampleBuffer(ctx, targets, cueName, cached, meta.gainTrim, meta.reverbSend, pitchMult, panOffset);
      return;
    }

    // Trigger lazy decode for subsequent calls while playing zero-latency physical synthesis immediately
    if (!this.loader.hasFailed(meta.assetPath)) {
      void this.loader.load(ctx, "sfx", meta.assetPath);
    }
    this.scheduleCueOnGraph(ctx, targets, cueName, ctx.currentTime, pitchMult);
  }

  private playSampleBuffer(
    ctx: AudioContext,
    targets: BusTargets,
    cueName: CueName,
    buffer: AudioBuffer,
    gainTrim: number,
    reverbSend: number,
    pitchMult: number,
    panOffset: number
  ): void {
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.setValueAtTime(pitchMult, ctx.currentTime);

    const g = ctx.createGain();
    g.gain.setValueAtTime(gainTrim, ctx.currentTime);
    src.connect(g);

    let outNode: AudioNode = g;
    let panner: StereoPannerNode | null = null;
    if (Math.abs(panOffset) > 0.01 && typeof ctx.createStereoPanner === "function") {
      try {
        const p = ctx.createStereoPanner();
        p.pan.setValueAtTime(panOffset, ctx.currentTime);
        g.connect(p);
        panner = p;
        outNode = p;
      } catch {
        panner = null;
        outNode = g;
      }
    }

    outNode.connect(targets.dry);
    let send: GainNode | null = null;
    if (targets.reverb && reverbSend > 0.005) {
      send = ctx.createGain();
      send.gain.setValueAtTime(reverbSend, ctx.currentTime);
      outNode.connect(send);
      send.connect(targets.reverb);
    }

    const prev = this.activeVoiceCounts.get(cueName) ?? 0;
    this.activeVoiceCounts.set(cueName, prev + 1);
    src.onended = () => {
      const cur = this.activeVoiceCounts.get(cueName) ?? 1;
      if (cur <= 1) this.activeVoiceCounts.delete(cueName);
      else this.activeVoiceCounts.set(cueName, cur - 1);
      try {
        src.disconnect();
      } catch {
        // ignore
      }
      // Tear down the per-voice graph so every node becomes GC-able
      try {
        g.disconnect();
      } catch {
        // ignore
      }
      if (panner) {
        try {
          panner.disconnect();
        } catch {
          // ignore
        }
      }
      if (send) {
        try {
          send.disconnect();
        } catch {
          // ignore
        }
      }
    };
    src.start(ctx.currentTime);
  }

  public scheduleCueOnGraph(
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

      case "war_drum":
      case "siege_ram": {
        schedulePercussionVoice(audioCtx, targets, {
          kind: "war_drum",
          startTime,
          gain: spec.gain * 0.85,
          pitchMult: cueName === "siege_ram" ? pitchMult * 0.9 : pitchMult,
          reverbSend: 0.3,
        });
        const cavity = audioCtx.createOscillator();
        const cg = audioCtx.createGain();
        cavity.type = "sine";
        cavity.frequency.setValueAtTime(98.0 * pitchMult, startTime);
        cg.gain.setValueAtTime(0.0001, startTime);
        cg.gain.linearRampToValueAtTime(spec.gain * 0.65, startTime + 0.008);
        cg.gain.exponentialRampToValueAtTime(0.0001, startTime + (cueName === "siege_ram" ? 0.46 : 0.36));
        cavity.connect(cg);
        cg.connect(targets.dry);
        cavity.start(startTime);
        cavity.stop(startTime + 0.48);
        return;
      }

      case "seal_stamp": {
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

      case "blade_clash":
      case "finisher_impact": {
        if (cueName === "finisher_impact") {
          schedulePercussionVoice(audioCtx, targets, {
            kind: "war_drum",
            startTime,
            gain: spec.gain * 0.72,
            pitchMult,
            reverbSend: 0.28,
          });
        }
        for (let i = 0; i < spec.frequencies.length; i++) {
          const f = spec.frequencies[i]! * pitchMult;
          const t0 = startTime + (spec.offsetsSec[i] ?? 0);
          const dur = spec.durationsSec[i] ?? 0.26;
          scheduleBianzhongGongVoice(audioCtx, targets, {
            freq: f,
            startTime: t0,
            durationSec: dur,
            gain: spec.gain * 0.68,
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
        cg.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.06);
        clashSrc.connect(hp);
        hp.connect(cg);
        cg.connect(targets.dry);
        clashSrc.start(startTime);
        clashSrc.stop(startTime + 0.07);
        return;
      }

      case "gong_victory":
      case "endgame_fanfare":
        scheduleBianzhongGongVoice(audioCtx, targets, {
          freq: PENTATONIC_BASE_HZ.gong * 0.5,
          startTime,
          durationSec: cueName === "endgame_fanfare" ? 1.4 : 1.25,
          gain: spec.gain,
          kind: "gong",
          reverbSend: 0.55,
        });
        scheduleBianzhongGongVoice(audioCtx, targets, {
          freq: PENTATONIC_BASE_HZ.zhi,
          startTime: startTime + 0.06,
          durationSec: 1.0,
          gain: spec.gain * 0.48,
          kind: "bell",
          reverbSend: 0.45,
        });
        if (cueName === "endgame_fanfare") {
          scheduleBianzhongGongVoice(audioCtx, targets, {
            freq: PENTATONIC_BASE_HZ.gong * 2,
            startTime: startTime + 0.14,
            durationSec: 1.1,
            gain: spec.gain * 0.36,
            kind: "bell",
            reverbSend: 0.52,
          });
        }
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

      case "coin_clink":
        spec.frequencies.forEach((f, idx) => {
          scheduleBianzhongGongVoice(audioCtx, targets, {
            freq: f * pitchMult,
            startTime: startTime + (spec.offsetsSec[idx] ?? 0),
            durationSec: spec.durationsSec[idx] ?? 0.2,
            gain: spec.gain * 0.72,
            kind: "bell",
            reverbSend: 0.16,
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
        // paper_unfurl, brush_stroke, alert, fire_ignite, arrow_volley, march_hooves, stealth_step, page_turn
        for (let i = 0; i < spec.frequencies.length; i++) {
          const freq = spec.frequencies[i]! * pitchMult;
          const offset = spec.offsetsSec[i] ?? 0;
          const dur = spec.durationsSec[i] ?? 0.2;
          const t0 = startTime + offset;

          const osc = audioCtx.createOscillator();
          const filter = audioCtx.createBiquadFilter();
          const gain = audioCtx.createGain();

          osc.type =
            cueName === "fire_ignite"
              ? "sawtooth"
              : cueName === "alert" || cueName === "arrow_volley"
              ? "triangle"
              : "sine";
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

        if (
          cueName === "paper_unfurl" ||
          cueName === "brush_stroke" ||
          cueName === "fire_ignite" ||
          cueName === "arrow_volley" ||
          cueName === "march_hooves" ||
          cueName === "stealth_step" ||
          cueName === "page_turn"
        ) {
          const src = audioCtx.createBufferSource();
          src.buffer = getSharedPinkNoiseBuffer(audioCtx);
          const filter = audioCtx.createBiquadFilter();
          filter.type = "bandpass";
          const fc =
            cueName === "arrow_volley"
              ? 2400
              : cueName === "paper_unfurl" || cueName === "page_turn"
              ? 1450
              : cueName === "brush_stroke" || cueName === "stealth_step"
              ? 980
              : 460;
          filter.frequency.setValueAtTime(fc, startTime);
          filter.Q.setValueAtTime(1.5, startTime);

          const nGain = audioCtx.createGain();
          const noiseDur =
            cueName === "fire_ignite" || cueName === "arrow_volley" ? 0.24 : 0.12;
          nGain.gain.setValueAtTime(cueName === "fire_ignite" ? 0.2 : 0.12, startTime);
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
