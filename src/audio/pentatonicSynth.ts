// Web Audio API procedural Song-dynasty pentatonic (宫商角徵羽) synthesizer
// with OfflineAudioContext verification seam and deterministic cue telemetry.

export type CueName =
  | "seal_stamp"
  | "wood_clack"
  | "abacus"
  | "wine_cup"
  | "blade_clash"
  | "war_drum"
  | "alert";

export type PentatonicNoteName = "gong" | "shang" | "jue" | "zhi" | "yu";

// C4 pentatonic scale (宫 C, 商 D, 角 E, 徵 G, 羽 A)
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
  waveform: OscillatorType;
  noiseBurst?: boolean;
  gain: number;
}

const CUE_SPECS: Record<CueName, CueVoiceSpec> = {
  seal_stamp: {
    notes: ["gong", "zhi"],
    frequencies: [130.81, PENTATONIC_BASE_HZ.zhi],
    offsetsSec: [0, 0.015],
    durationsSec: [0.22, 0.16],
    waveform: "triangle",
    noiseBurst: true,
    gain: 0.34,
  },
  wood_clack: {
    notes: ["jue"],
    frequencies: [PENTATONIC_BASE_HZ.jue * 2],
    offsetsSec: [0],
    durationsSec: [0.09],
    waveform: "triangle",
    noiseBurst: true,
    gain: 0.24,
  },
  abacus: {
    notes: ["shang", "yu", "gong"],
    frequencies: [
      PENTATONIC_BASE_HZ.shang * 2,
      PENTATONIC_BASE_HZ.yu * 2,
      PENTATONIC_BASE_HZ.gong * 4,
    ],
    offsetsSec: [0, 0.055, 0.11],
    durationsSec: [0.05, 0.05, 0.07],
    waveform: "sine",
    gain: 0.2,
  },
  wine_cup: {
    notes: ["zhi", "yu"],
    frequencies: [PENTATONIC_BASE_HZ.zhi * 2, PENTATONIC_BASE_HZ.yu * 2],
    offsetsSec: [0, 0.06],
    durationsSec: [0.24, 0.28],
    waveform: "sine",
    gain: 0.22,
  },
  blade_clash: {
    notes: ["jue", "yu"],
    frequencies: [PENTATONIC_BASE_HZ.jue * 2, PENTATONIC_BASE_HZ.yu * 2],
    offsetsSec: [0, 0.02],
    durationsSec: [0.25, 0.3],
    waveform: "sawtooth",
    noiseBurst: true,
    gain: 0.25,
  },
  war_drum: {
    notes: ["gong", "zhi"],
    frequencies: [98.0, PENTATONIC_BASE_HZ.gong * 0.5],
    offsetsSec: [0, 0.04],
    durationsSec: [0.42, 0.38],
    waveform: "sine",
    noiseBurst: true,
    gain: 0.38,
  },
  alert: {
    notes: ["yu", "gong", "shang"],
    frequencies: [
      PENTATONIC_BASE_HZ.yu,
      PENTATONIC_BASE_HZ.gong * 2,
      PENTATONIC_BASE_HZ.shang * 2,
    ],
    offsetsSec: [0, 0.09, 0.18],
    durationsSec: [0.16, 0.16, 0.26],
    waveform: "triangle",
    gain: 0.24,
  },
};

const AMBIENT_PHRASE_NOTES: Array<{ note: PentatonicNoteName; oct: number; len: number }> = [
  { note: "gong", oct: 1, len: 0.9 },
  { note: "shang", oct: 1, len: 0.7 },
  { note: "jue", oct: 1, len: 1.1 },
  { note: "zhi", oct: 1, len: 0.8 },
  { note: "yu", oct: 1, len: 1.0 },
  { note: "zhi", oct: 1, len: 0.75 },
  { note: "jue", oct: 1, len: 0.8 },
  { note: "shang", oct: 1, len: 0.85 },
  { note: "gong", oct: 2, len: 1.2 },
  { note: "yu", oct: 1, len: 0.9 },
  { note: "zhi", oct: 1, len: 1.3 },
];

class PentatonicSynthEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private muted = false;
  private ambientTimer: ReturnType<typeof setInterval> | null = null;
  private ambientStep = 0;
  private telemetry: CueTelemetryEvent[] = [];

  private ensureContext(): AudioContext | null {
    if (typeof window === "undefined") return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      try {
        this.ctx = new AudioCtx();
        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = this.muted ? 0 : 0.75;
        this.masterGain.connect(this.ctx.destination);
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
      this.masterGain.gain.setValueAtTime(muted ? 0 : 0.75, this.ctx.currentTime);
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  private scheduleCueOnGraph(
    audioCtx: BaseAudioContext,
    destination: AudioNode,
    cueName: CueName,
    startTime: number
  ): void {
    const spec = CUE_SPECS[cueName];
    for (let i = 0; i < spec.frequencies.length; i++) {
      const freq = spec.frequencies[i]!;
      const offset = spec.offsetsSec[i] ?? 0;
      const dur = spec.durationsSec[i] ?? 0.2;
      const t0 = startTime + offset;

      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = spec.waveform;
      osc.frequency.setValueAtTime(freq, t0);
      if (cueName === "war_drum" || cueName === "seal_stamp") {
        osc.frequency.exponentialRampToValueAtTime(Math.max(40, freq * 0.62), t0 + dur);
      }

      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(spec.gain, t0 + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

      osc.connect(gain);
      gain.connect(destination);
      osc.start(t0);
      osc.stop(t0 + dur + 0.02);
    }

    if (spec.noiseBurst) {
      const sampleCount = Math.max(256, Math.floor(audioCtx.sampleRate * 0.06));
      const buffer = audioCtx.createBuffer(1, sampleCount, audioCtx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < sampleCount; i++) {
        data[i] = (Math.sin(i * 12.9898) * 43758.5453) % 1;
      }
      const src = audioCtx.createBufferSource();
      src.buffer = buffer;

      const filter = audioCtx.createBiquadFilter();
      filter.type = cueName === "war_drum" ? "lowpass" : "bandpass";
      filter.frequency.setValueAtTime(cueName === "blade_clash" ? 2600 : 480, startTime);

      const nGain = audioCtx.createGain();
      nGain.gain.setValueAtTime(0.16, startTime);
      nGain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.06);

      src.connect(filter);
      filter.connect(nGain);
      nGain.connect(destination);
      src.start(startTime);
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

    if (!this.muted) {
      const ctx = this.ensureContext();
      if (ctx && this.masterGain) {
        this.scheduleCueOnGraph(ctx, this.masterGain, cueName, ctx.currentTime);
      }
    }
    return event;
  }

  /**
   * Plays a soft plucked guqin/pipa or breathy xiao pentatonic note for ambient Song-dynasty soundscape.
   */
  private playAmbientNote(): void {
    if (this.muted) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;

    const item = AMBIENT_PHRASE_NOTES[this.ambientStep % AMBIENT_PHRASE_NOTES.length]!;
    const stepIndex = this.ambientStep;
    this.ambientStep += 1;
    const freq = PENTATONIC_BASE_HZ[item.note] * item.oct;
    const t0 = ctx.currentTime + 0.02;

    const isXiaoPhrase = stepIndex % 4 === 3;
    const osc = ctx.createOscillator();
    const overtone = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = isXiaoPhrase ? "sine" : "triangle";
    osc.frequency.setValueAtTime(freq, t0);
    overtone.type = "sine";
    overtone.frequency.setValueAtTime(isXiaoPhrase ? freq * 3 : freq * 2, t0);

    const overtoneGain = ctx.createGain();
    overtoneGain.gain.setValueAtTime(isXiaoPhrase ? 0.16 : 0.32, t0);

    filter.type = "lowpass";
    filter.frequency.setValueAtTime(isXiaoPhrase ? 1100 : 1650, t0);
    filter.frequency.exponentialRampToValueAtTime(380, t0 + item.len);

    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(isXiaoPhrase ? 0.05 : 0.07, t0 + (isXiaoPhrase ? 0.12 : 0.025));
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + item.len);

    osc.connect(filter);
    overtone.connect(overtoneGain);
    overtoneGain.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);

    osc.start(t0);
    overtone.start(t0);
    osc.stop(t0 + item.len + 0.05);
    overtone.stop(t0 + item.len + 0.05);
  }

  public startAmbient(): void {
    if (this.ambientTimer) return;
    this.ambientTimer = setInterval(() => {
      this.playAmbientNote();
    }, 1500);
  }

  public stopAmbient(): void {
    if (this.ambientTimer) {
      clearInterval(this.ambientTimer);
      this.ambientTimer = null;
    }
  }

  public getCueTelemetry(): CueTelemetryEvent[] {
    return this.telemetry.slice();
  }

  public clearCueTelemetry(): void {
    this.telemetry = [];
  }

  /**
   * OfflineAudioContext verification seam: renders a cue into a Float32Array PCM buffer
   * and measures RMS, peak, and dominant frequency.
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
      this.scheduleCueOnGraph(offline, offline.destination, cueName, 0.01);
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
          pcm[offsetSamples + i] = (pcm[offsetSamples + i] ?? 0) + Math.sin(phase) * spec.gain * env;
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
    for (const [note, base] of Object.entries(PENTATONIC_BASE_HZ) as Array<[PentatonicNoteName, number]>) {
      for (const mult of [0.25, 0.5, 1, 2, 4]) {
        pentatonicTable.push({ note, freq: Number((base * mult).toFixed(2)) });
      }
    }

    const candidateFreqs = Array.from(
      new Set([
        ...spec.frequencies,
        ...pentatonicTable.map((p) => p.freq),
      ])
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
  };
  (window as unknown as Record<string, unknown>).__ironReignAudio = audioApi;
  (window as unknown as Record<string, unknown>).__ironreignAudio = audioApi;
}
