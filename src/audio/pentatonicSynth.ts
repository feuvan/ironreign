// Web Audio API procedural Song-dynasty pentatonic (宫商角徵羽) synthesizer
// with OfflineAudioContext verification seam and deterministic cue telemetry.

export type CueName =
  | "seal_stamp"
  | "wood_clack"
  | "abacus"
  | "wine_cup"
  | "blade_clash"
  | "war_drum"
  | "alert"
  | "paper_unfurl"
  | "brush_stroke"
  | "gong_victory"
  | "xiao_defeat"
  | "fire_ignite";

export type AudioScene = "title" | "map" | "city" | "combat";
export type AudioSeason = "spring" | "summer" | "autumn" | "winter";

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
  paper_unfurl: {
    notes: ["shang", "jue"],
    frequencies: [PENTATONIC_BASE_HZ.shang * 1.5, PENTATONIC_BASE_HZ.jue * 1.5],
    offsetsSec: [0, 0.05],
    durationsSec: [0.16, 0.22],
    waveform: "sine",
    noiseBurst: true,
    gain: 0.16,
  },
  brush_stroke: {
    notes: ["jue"],
    frequencies: [PENTATONIC_BASE_HZ.jue],
    offsetsSec: [0],
    durationsSec: [0.14],
    waveform: "sine",
    noiseBurst: true,
    gain: 0.15,
  },
  gong_victory: {
    notes: ["gong", "zhi", "gong"],
    frequencies: [130.81, PENTATONIC_BASE_HZ.zhi, PENTATONIC_BASE_HZ.gong * 2],
    offsetsSec: [0, 0.05, 0.12],
    durationsSec: [0.75, 0.65, 0.85],
    waveform: "triangle",
    gain: 0.34,
  },
  xiao_defeat: {
    notes: ["yu", "zhi", "jue"],
    frequencies: [PENTATONIC_BASE_HZ.yu, PENTATONIC_BASE_HZ.zhi, PENTATONIC_BASE_HZ.jue],
    offsetsSec: [0, 0.2, 0.42],
    durationsSec: [0.35, 0.38, 0.55],
    waveform: "sine",
    gain: 0.22,
  },
  fire_ignite: {
    notes: ["shang", "zhi"],
    frequencies: [146.83, PENTATONIC_BASE_HZ.zhi * 0.5],
    offsetsSec: [0, 0.03],
    durationsSec: [0.3, 0.35],
    waveform: "sawtooth",
    noiseBurst: true,
    gain: 0.24,
  },
};

const SCENE_PHRASES: Record<AudioScene, Array<{ note: PentatonicNoteName | "rest"; oct: number; len: number; gapMs: number }>> = {
  title: [
    { note: "yu", oct: 0.5, len: 1.8, gapMs: 2100 },
    { note: "gong", oct: 1, len: 1.4, gapMs: 1700 },
    { note: "rest", oct: 1, len: 0.5, gapMs: 1200 },
    { note: "zhi", oct: 1, len: 1.6, gapMs: 1950 },
    { note: "jue", oct: 1, len: 1.3, gapMs: 1650 },
    { note: "shang", oct: 1, len: 1.5, gapMs: 2200 },
    { note: "rest", oct: 1, len: 0.5, gapMs: 1400 },
  ],
  map: [
    { note: "gong", oct: 1, len: 1.1, gapMs: 1400 },
    { note: "shang", oct: 1, len: 0.85, gapMs: 1050 },
    { note: "jue", oct: 1, len: 1.25, gapMs: 1650 },
    { note: "rest", oct: 1, len: 0.4, gapMs: 950 },
    { note: "zhi", oct: 1, len: 1.0, gapMs: 1350 },
    { note: "yu", oct: 1, len: 1.15, gapMs: 1550 },
    { note: "zhi", oct: 1, len: 0.85, gapMs: 1100 },
    { note: "gong", oct: 2, len: 1.45, gapMs: 2000 },
    { note: "rest", oct: 1, len: 0.5, gapMs: 1200 },
  ],
  city: [
    { note: "jue", oct: 1, len: 0.85, gapMs: 1000 },
    { note: "zhi", oct: 1, len: 0.75, gapMs: 900 },
    { note: "yu", oct: 1, len: 0.95, gapMs: 1250 },
    { note: "gong", oct: 2, len: 1.1, gapMs: 1450 },
    { note: "rest", oct: 1, len: 0.4, gapMs: 900 },
    { note: "zhi", oct: 1, len: 0.8, gapMs: 950 },
    { note: "shang", oct: 1, len: 0.9, gapMs: 1200 },
    { note: "gong", oct: 1, len: 1.2, gapMs: 1600 },
  ],
  combat: [
    { note: "yu", oct: 0.5, len: 0.55, gapMs: 650 },
    { note: "gong", oct: 1, len: 0.45, gapMs: 550 },
    { note: "yu", oct: 1, len: 0.65, gapMs: 750 },
    { note: "zhi", oct: 1, len: 0.5, gapMs: 600 },
    { note: "yu", oct: 0.5, len: 0.55, gapMs: 650 },
    { note: "jue", oct: 1, len: 0.6, gapMs: 750 },
    { note: "shang", oct: 1, len: 0.5, gapMs: 600 },
    { note: "rest", oct: 1, len: 0.3, gapMs: 500 },
  ],
};

const SEASON_TRANSPOSE: Record<AudioSeason, number> = {
  spring: 1.0,
  summer: 1.0595, // +1 semitone brighter
  autumn: 0.9439, // -1 semitone wistful
  winter: 0.8909, // -2 semitones solemn
};

const VOLUME_STORAGE_KEY = "ironreign_audio_volumes_v1";

class PentatonicSynthEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private reverbInput: GainNode | null = null;
  private muted = false;
  private musicVolume = 0.68;
  private sfxVolume = 0.85;
  private scene: AudioScene = "map";
  private season: AudioSeason = "spring";
  private ambientTimer: ReturnType<typeof setTimeout> | null = null;
  private ambientRunning = false;
  private ambientStep = 0;
  private jitterCounter = 0;
  private telemetry: CueTelemetryEvent[] = [];

  constructor() {
    if (typeof window !== "undefined" && window.localStorage) {
      try {
        const raw = window.localStorage.getItem(VOLUME_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as { music?: number; sfx?: number };
          if (typeof parsed.music === "number") this.musicVolume = Math.max(0, Math.min(1, parsed.music));
          if (typeof parsed.sfx === "number") this.sfxVolume = Math.max(0, Math.min(1, parsed.sfx));
        }
      } catch {
        // ignore storage failures
      }
    }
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
        this.masterGain.gain.value = this.muted ? 0 : 0.82;
        this.masterGain.connect(this.ctx.destination);

        this.musicGain = this.ctx.createGain();
        this.musicGain.gain.value = this.musicVolume;
        this.musicGain.connect(this.masterGain);

        this.sfxGain = this.ctx.createGain();
        this.sfxGain.gain.value = this.sfxVolume;
        this.sfxGain.connect(this.masterGain);

        // Warm silk-hall feedback delay reverb bus for acoustic resonance
        const delay = this.ctx.createDelay(1.0);
        delay.delayTime.value = 0.27;
        const damp = this.ctx.createBiquadFilter();
        damp.type = "lowpass";
        damp.frequency.value = 1450;
        const feedback = this.ctx.createGain();
        feedback.gain.value = 0.26;
        const wet = this.ctx.createGain();
        wet.gain.value = 0.32;

        this.reverbInput = this.ctx.createGain();
        this.reverbInput.gain.value = 1;
        this.reverbInput.connect(delay);
        delay.connect(damp);
        damp.connect(feedback);
        feedback.connect(delay);
        damp.connect(wet);
        wet.connect(this.musicGain);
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
      this.masterGain.gain.setValueAtTime(muted ? 0 : 0.82, this.ctx.currentTime);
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
      this.musicGain.gain.setValueAtTime(this.musicVolume, this.ctx.currentTime);
    }
  }

  public setSfxVolume(v: number): void {
    this.sfxVolume = Math.max(0, Math.min(1, v));
    this.persistVolumes();
    if (this.sfxGain && this.ctx) {
      this.sfxGain.gain.setValueAtTime(this.sfxVolume, this.ctx.currentTime);
    }
  }

  public setScene(scene: AudioScene, season?: AudioSeason): void {
    const changed = this.scene !== scene || (season !== undefined && this.season !== season);
    this.scene = scene;
    if (season) this.season = season;
    if (changed && this.ambientRunning) {
      this.ambientStep = 0;
    }
  }

  public getScene(): AudioScene {
    return this.scene;
  }

  private scheduleCueOnGraph(
    audioCtx: BaseAudioContext,
    destination: AudioNode,
    cueName: CueName,
    startTime: number,
    pitchMult = 1
  ): void {
    const spec = CUE_SPECS[cueName];
    for (let i = 0; i < spec.frequencies.length; i++) {
      const freq = spec.frequencies[i]! * pitchMult;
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
      filter.frequency.setValueAtTime(
        cueName === "blade_clash" ? 2600 * pitchMult : cueName === "paper_unfurl" ? 1300 : 480,
        startTime
      );

      const nGain = audioCtx.createGain();
      nGain.gain.setValueAtTime(cueName === "paper_unfurl" ? 0.11 : 0.16, startTime);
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

    if (!this.muted && this.sfxVolume > 0.001) {
      const ctx = this.ensureContext();
      const dest = this.sfxGain ?? this.masterGain;
      if (ctx && dest) {
        // Subtle deterministic ±4% micro-pitch variation on repeated tactile SFX
        const shouldJitter =
          cueName === "blade_clash" || cueName === "wood_clack" || cueName === "abacus";
        this.jitterCounter = (this.jitterCounter + 1) % 7;
        const offsets = [1.0, 1.032, 0.972, 1.018, 0.964, 1.04, 0.986];
        const pitchMult = shouldJitter ? offsets[this.jitterCounter]! : 1.0;
        this.scheduleCueOnGraph(ctx, dest, cueName, ctx.currentTime, pitchMult);
      }
    }
    return event;
  }

  private playAmbientNote(): number {
    const phrase = SCENE_PHRASES[this.scene] ?? SCENE_PHRASES.map;
    const item = phrase[this.ambientStep % phrase.length]!;
    const stepIndex = this.ambientStep;
    this.ambientStep += 1;

    if (this.muted || this.musicVolume <= 0.001 || item.note === "rest") {
      return item.gapMs;
    }
    const ctx = this.ensureContext();
    const dest = this.musicGain ?? this.masterGain;
    if (!ctx || !dest) return item.gapMs;

    const transpose = this.scene === "map" ? SEASON_TRANSPOSE[this.season] : 1.0;
    const freq = PENTATONIC_BASE_HZ[item.note] * item.oct * transpose;
    const t0 = ctx.currentTime + 0.02;

    const isXiaoPhrase = this.scene !== "combat" && stepIndex % 4 === 3;
    const osc = ctx.createOscillator();
    const overtone = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = isXiaoPhrase ? "sine" : this.scene === "combat" ? "sawtooth" : "triangle";
    osc.frequency.setValueAtTime(freq, t0);
    overtone.type = "sine";
    overtone.frequency.setValueAtTime(isXiaoPhrase ? freq * 3 : freq * 2, t0);

    const overtoneGain = ctx.createGain();
    overtoneGain.gain.setValueAtTime(isXiaoPhrase ? 0.14 : 0.26, t0);

    filter.type = "lowpass";
    filter.frequency.setValueAtTime(
      this.scene === "combat" ? 950 : isXiaoPhrase ? 1050 : 1650,
      t0
    );
    filter.frequency.exponentialRampToValueAtTime(340, t0 + item.len);

    const peak = this.scene === "combat" ? 0.055 : isXiaoPhrase ? 0.045 : 0.062;
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(peak, t0 + (isXiaoPhrase ? 0.14 : 0.02));
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + item.len);

    osc.connect(filter);
    overtone.connect(overtoneGain);
    overtoneGain.connect(filter);
    filter.connect(gain);
    gain.connect(dest);
    if (this.reverbInput) {
      gain.connect(this.reverbInput);
    }

    osc.start(t0);
    overtone.start(t0);
    osc.stop(t0 + item.len + 0.05);
    overtone.stop(t0 + item.len + 0.05);

    // Subtle combat war-drum heartbeat on even steps OR soft low guqin drone on phrase starts
    if (this.scene === "combat" && stepIndex % 2 === 0) {
      const drum = ctx.createOscillator();
      const dGain = ctx.createGain();
      drum.type = "sine";
      drum.frequency.setValueAtTime(92, t0);
      drum.frequency.exponentialRampToValueAtTime(46, t0 + 0.24);
      dGain.gain.setValueAtTime(0.0001, t0);
      dGain.gain.linearRampToValueAtTime(0.11, t0 + 0.01);
      dGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.26);
      drum.connect(dGain);
      dGain.connect(dest);
      drum.start(t0);
      drum.stop(t0 + 0.28);
    } else if (stepIndex % phrase.length === 0) {
      const drone = ctx.createOscillator();
      const drGain = ctx.createGain();
      drone.type = "sine";
      drone.frequency.setValueAtTime(PENTATONIC_BASE_HZ.gong * 0.5 * transpose, t0);
      drGain.gain.setValueAtTime(0.0001, t0);
      drGain.gain.linearRampToValueAtTime(0.032, t0 + 0.35);
      drGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 2.4);
      drone.connect(drGain);
      drGain.connect(dest);
      drone.start(t0);
      drone.stop(t0 + 2.5);
    }

    return item.gapMs;
  }

  private scheduleNextAmbient(): void {
    if (!this.ambientRunning) return;
    const delayMs = this.playAmbientNote();
    this.ambientTimer = setTimeout(() => {
      this.scheduleNextAmbient();
    }, delayMs);
  }

  public startAmbient(): void {
    if (this.ambientRunning) return;
    this.ambientRunning = true;
    this.scheduleNextAmbient();
  }

  public stopAmbient(): void {
    this.ambientRunning = false;
    if (this.ambientTimer) {
      clearTimeout(this.ambientTimer);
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
