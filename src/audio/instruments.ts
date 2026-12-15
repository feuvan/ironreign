// Procedural Song-dynasty "Eight-Tone" (Ba-Yin: silk, bamboo, metal, stone, hide, wood)
// physical-modeling Web Audio voice library with zero external audio assets.

export interface BusTargets {
  dry: AudioNode;
  reverb?: AudioNode | null;
}

export interface GuqinVoiceParams {
  freq: number;
  startTime: number;
  durationSec: number;
  gain: number;
  harmonic?: boolean;
  glideFromRatio?: number;
  pan?: number;
  reverbSend?: number;
}

export interface XiaoVoiceParams {
  freq: number;
  startTime: number;
  durationSec: number;
  gain: number;
  vibratoDepthHz?: number;
  pan?: number;
  reverbSend?: number;
}

export type PluckedArticulation = "pluck" | "strum" | "tremolo";

export interface PipaZhengVoiceParams {
  freq: number;
  startTime: number;
  durationSec: number;
  gain: number;
  articulation?: PluckedArticulation;
  brightness?: number;
  pan?: number;
  reverbSend?: number;
}

export interface BianzhongGongVoiceParams {
  freq: number;
  startTime: number;
  durationSec: number;
  gain: number;
  kind?: "bell" | "gong";
  pan?: number;
  reverbSend?: number;
}

export type PercussionKind = "war_drum" | "bangu" | "wood_clack" | "bamboo_tick";

export interface PercussionVoiceParams {
  kind: PercussionKind;
  startTime: number;
  gain: number;
  pitchMult?: number;
  pan?: number;
  reverbSend?: number;
}

const pinkNoiseCache = new WeakMap<BaseAudioContext, AudioBuffer>();

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Cached deterministic pink-noise buffer (Paul Kellet 3-pole approximation)
 * for breath airflow, string pluck excitation, and percussion transients.
 */
export function getSharedPinkNoiseBuffer(ctx: BaseAudioContext): AudioBuffer {
  const existing = pinkNoiseCache.get(ctx);
  if (existing) return existing;

  const length = Math.max(4096, Math.floor(ctx.sampleRate * 1.5));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  const rand = mulberry32(0x1126_5180);

  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  for (let i = 0; i < length; i++) {
    const white = rand() * 2 - 1;
    b0 = 0.99765 * b0 + white * 0.099046;
    b1 = 0.963 * b1 + white * 0.2965164;
    b2 = 0.57 * b2 + white * 1.0526913;
    const pink = (b0 + b1 + b2 + white * 0.1848) * 0.22;
    data[i] = Math.max(-0.98, Math.min(0.98, pink));
  }

  pinkNoiseCache.set(ctx, buffer);
  return buffer;
}

/**
 * Generates a procedural stereo Northern Song timber-pavilion & misty-valley
 * impulse response buffer for ConvolverNode (early timber reflections + damped velvet tail).
 */
export function createSilkHallImpulseResponse(
  ctx: BaseAudioContext,
  durationSec = 1.85,
  decayRate = 3.1
): AudioBuffer {
  const sr = ctx.sampleRate;
  const length = Math.max(1024, Math.floor(sr * durationSec));
  const buffer = ctx.createBuffer(2, length, sr);
  const left = buffer.getChannelData(0);
  const right = buffer.getChannelData(1);
  const rand = mulberry32(0x5096_CAFE);

  // Discrete early pavilion reflections (ms, gainL, gainR)
  const earlyTaps: ReadonlyArray<[number, number, number]> = [
    [11, 0.34, 0.22],
    [21, 0.21, 0.33],
    [34, 0.24, 0.17],
    [49, 0.15, 0.25],
    [68, 0.16, 0.13],
    [89, 0.11, 0.15],
  ];
  for (const [ms, gl, gr] of earlyTaps) {
    const idx = Math.floor((ms / 1000) * sr);
    if (idx < length) {
      left[idx] = (left[idx] ?? 0) + gl;
      right[idx] = (right[idx] ?? 0) + gr;
    }
  }

  // Diffuse exponentially decaying tail with progressive silk/air high-frequency damping
  let lpL = 0;
  let lpR = 0;
  const startSample = Math.floor(0.014 * sr);
  for (let i = startSample; i < length; i++) {
    const progress = i / length;
    const env = Math.exp(-decayRate * progress);
    // Air absorption increases over time (alpha shrinks from 0.58 -> 0.18)
    const alpha = 0.58 - 0.4 * progress;
    const rawL = (rand() * 2 - 1) * env * 0.38;
    const rawR = (rand() * 2 - 1) * env * 0.38;
    lpL += alpha * (rawL - lpL);
    lpR += alpha * (rawR - lpR);
    left[i] = (left[i] ?? 0) + lpL;
    right[i] = (right[i] ?? 0) + lpR;
  }

  return buffer;
}

function routeWithPanAndReverb(
  ctx: BaseAudioContext,
  sourceNode: AudioNode,
  targets: BusTargets,
  pan = 0,
  reverbSend = 0.35
): void {
  let postPan: AudioNode = sourceNode;
  const clampedPan = Math.max(-0.85, Math.min(0.85, pan));
  if (
    Math.abs(clampedPan) > 0.01 &&
    typeof (ctx as AudioContext).createStereoPanner === "function"
  ) {
    try {
      const panner = (ctx as AudioContext).createStereoPanner();
      panner.pan.setValueAtTime(clampedPan, ctx.currentTime);
      sourceNode.connect(panner);
      postPan = panner;
    } catch {
      postPan = sourceNode;
    }
  }

  postPan.connect(targets.dry);
  if (targets.reverb && reverbSend > 0.005) {
    const sendGain = ctx.createGain();
    sendGain.gain.setValueAtTime(reverbSend, 0);
    postPan.connect(sendGain);
    sendGain.connect(targets.reverb);
  }
}

/**
 * Guqin (7-string zither): silk string pluck transient, paulownia wood body filter,
 * Chuo/Zhu pitch glide, Yin/Nao delayed micro-vibrato, and crystalline Fan-yin harmonics.
 */
export function scheduleGuqinVoice(
  ctx: BaseAudioContext,
  targets: BusTargets,
  params: GuqinVoiceParams
): void {
  const {
    freq,
    startTime,
    durationSec,
    gain,
    harmonic = false,
    glideFromRatio,
    pan = -0.18,
    reverbSend = harmonic ? 0.52 : 0.38,
  } = params;
  const dur = Math.max(0.18, durationSec);
  const voiceOut = ctx.createGain();
  voiceOut.gain.setValueAtTime(0.0001, startTime);
  voiceOut.gain.linearRampToValueAtTime(gain, startTime + (harmonic ? 0.014 : 0.01));
  voiceOut.gain.setTargetAtTime(gain * 0.42, startTime + 0.06, dur * 0.28);
  voiceOut.gain.exponentialRampToValueAtTime(0.0001, startTime + dur);

  routeWithPanAndReverb(ctx, voiceOut, targets, pan, reverbSend);

  if (harmonic) {
    // Fan-yin: pure bell-like silk harmonic droplets
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const g2 = ctx.createGain();
    osc1.type = "sine";
    osc2.type = "sine";
    osc1.frequency.setValueAtTime(freq, startTime);
    osc2.frequency.setValueAtTime(freq * 2, startTime);
    g2.gain.setValueAtTime(0.16, startTime);

    osc1.connect(voiceOut);
    osc2.connect(g2);
    g2.connect(voiceOut);

    osc1.start(startTime);
    osc2.start(startTime);
    osc1.stop(startTime + dur + 0.04);
    osc2.stop(startTime + dur + 0.04);
    return;
  }

  // An-yin / San-yin: silk-wood body resonance + glide + delayed vibrato
  const bodyFilter = ctx.createBiquadFilter();
  bodyFilter.type = "lowpass";
  const startCutoff = Math.min(3400, Math.max(520, freq * 6.4));
  const endCutoff = Math.max(220, freq * 1.45);
  bodyFilter.frequency.setValueAtTime(startCutoff, startTime);
  bodyFilter.frequency.exponentialRampToValueAtTime(endCutoff, startTime + dur * 0.88);
  bodyFilter.Q.setValueAtTime(1.15, startTime);

  const woodResonance = ctx.createBiquadFilter();
  woodResonance.type = "peaking";
  woodResonance.frequency.setValueAtTime(265, startTime);
  woodResonance.Q.setValueAtTime(1.4, startTime);
  woodResonance.gain.setValueAtTime(2.8, startTime);

  bodyFilter.connect(woodResonance);
  woodResonance.connect(voiceOut);

  const oscFund = ctx.createOscillator();
  const oscOct = ctx.createOscillator();
  const oscFifth = ctx.createOscillator();
  const octGain = ctx.createGain();
  const fifthGain = ctx.createGain();

  oscFund.type = "triangle";
  oscOct.type = "sine";
  oscFifth.type = "sine";

  const initFreq = glideFromRatio ? freq * glideFromRatio : freq;
  oscFund.frequency.setValueAtTime(initFreq, startTime);
  oscOct.frequency.setValueAtTime(initFreq * 2.001, startTime);
  oscFifth.frequency.setValueAtTime(initFreq * 3.002, startTime);

  if (glideFromRatio && Math.abs(glideFromRatio - 1) > 0.005) {
    const glideEnd = startTime + Math.min(0.11, dur * 0.25);
    oscFund.frequency.exponentialRampToValueAtTime(freq, glideEnd);
    oscOct.frequency.exponentialRampToValueAtTime(freq * 2.001, glideEnd);
    oscFifth.frequency.exponentialRampToValueAtTime(freq * 3.002, glideEnd);
  }

  octGain.gain.setValueAtTime(0.32, startTime);
  fifthGain.gain.setValueAtTime(0.12, startTime);

  // Delayed Yin/Nao subtle left-hand string vibrato on sustained tones
  if (dur >= 0.7) {
    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    lfo.type = "sine";
    lfo.frequency.setValueAtTime(4.6, startTime);
    lfoGain.gain.setValueAtTime(0.0001, startTime);
    lfoGain.gain.linearRampToValueAtTime(freq * 0.0075, startTime + Math.min(0.32, dur * 0.45));
    lfoGain.gain.linearRampToValueAtTime(0.0001, startTime + dur);
    lfo.connect(lfoGain);
    lfoGain.connect(oscFund.frequency);
    lfo.start(startTime + 0.14);
    lfo.stop(startTime + dur + 0.02);
  }

  // Short silk-nail pluck excitation burst
  const noiseSrc = ctx.createBufferSource();
  noiseSrc.buffer = getSharedPinkNoiseBuffer(ctx);
  const pluckBand = ctx.createBiquadFilter();
  pluckBand.type = "bandpass";
  pluckBand.frequency.setValueAtTime(Math.min(2400, freq * 3.8), startTime);
  pluckBand.Q.setValueAtTime(1.8, startTime);
  const pluckEnv = ctx.createGain();
  pluckEnv.gain.setValueAtTime(0.24, startTime);
  pluckEnv.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.024);

  noiseSrc.connect(pluckBand);
  pluckBand.connect(pluckEnv);
  pluckEnv.connect(bodyFilter);

  oscFund.connect(bodyFilter);
  oscOct.connect(octGain);
  octGain.connect(bodyFilter);
  oscFifth.connect(fifthGain);
  fifthGain.connect(bodyFilter);

  noiseSrc.start(startTime);
  noiseSrc.stop(startTime + 0.03);
  oscFund.start(startTime);
  oscOct.start(startTime);
  oscFifth.start(startTime);
  oscFund.stop(startTime + dur + 0.04);
  oscOct.stop(startTime + dur + 0.04);
  oscFifth.stop(startTime + dur + 0.04);
}

/**
 * Dongxiao (vertical end-blown bamboo flute): lip airflow breath noise,
 * odd-harmonic bamboo bore resonance, soft breath swell, and delayed abdominal vibrato.
 */
export function scheduleXiaoVoice(
  ctx: BaseAudioContext,
  targets: BusTargets,
  params: XiaoVoiceParams
): void {
  const {
    freq,
    startTime,
    durationSec,
    gain,
    vibratoDepthHz,
    pan = 0.22,
    reverbSend = 0.48,
  } = params;
  const dur = Math.max(0.25, durationSec);
  const attack = Math.min(0.18, dur * 0.28);

  const voiceOut = ctx.createGain();
  voiceOut.gain.setValueAtTime(0.0001, startTime);
  voiceOut.gain.linearRampToValueAtTime(gain, startTime + attack);
  voiceOut.gain.setValueAtTime(gain * 0.92, startTime + Math.max(attack + 0.02, dur * 0.68));
  voiceOut.gain.exponentialRampToValueAtTime(0.0001, startTime + dur);

  routeWithPanAndReverb(ctx, voiceOut, targets, pan, reverbSend);

  const boreFilter = ctx.createBiquadFilter();
  boreFilter.type = "lowpass";
  boreFilter.frequency.setValueAtTime(Math.min(2500, freq * 4.6), startTime);
  boreFilter.Q.setValueAtTime(0.85, startTime);
  boreFilter.connect(voiceOut);

  // Subtle embouchure breath pitch inflection on attack
  const osc1 = ctx.createOscillator();
  const osc2 = ctx.createOscillator();
  const osc3 = ctx.createOscillator();
  const g2 = ctx.createGain();
  const g3 = ctx.createGain();

  osc1.type = "sine";
  osc2.type = "sine";
  osc3.type = "sine";

  osc1.frequency.setValueAtTime(freq * 0.986, startTime);
  osc1.frequency.exponentialRampToValueAtTime(freq, startTime + Math.min(0.09, attack));
  osc2.frequency.setValueAtTime(freq * 2, startTime);
  osc3.frequency.setValueAtTime(freq * 3, startTime);

  g2.gain.setValueAtTime(0.08, startTime);
  g3.gain.setValueAtTime(0.18, startTime);

  // Abdominal breath vibrato (delayed onset)
  const vibDepth = vibratoDepthHz ?? freq * 0.009;
  if (dur >= 0.45 && vibDepth > 0.2) {
    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    lfo.type = "sine";
    lfo.frequency.setValueAtTime(4.9, startTime);
    lfoGain.gain.setValueAtTime(0.0001, startTime);
    lfoGain.gain.linearRampToValueAtTime(vibDepth, startTime + Math.min(0.35, dur * 0.5));
    lfo.connect(lfoGain);
    lfoGain.connect(osc1.frequency);
    lfo.start(startTime + 0.16);
    lfo.stop(startTime + dur + 0.02);
  }

  // Bamboo blowing edge airflow noise
  const breathSrc = ctx.createBufferSource();
  breathSrc.buffer = getSharedPinkNoiseBuffer(ctx);
  breathSrc.loop = true;
  const breathFilter = ctx.createBiquadFilter();
  breathFilter.type = "bandpass";
  breathFilter.frequency.setValueAtTime(Math.min(3600, freq * 2.05), startTime);
  breathFilter.Q.setValueAtTime(3.1, startTime);
  const breathGain = ctx.createGain();
  breathGain.gain.setValueAtTime(0.0001, startTime);
  breathGain.gain.linearRampToValueAtTime(0.18, startTime + attack * 0.7);
  breathGain.gain.linearRampToValueAtTime(0.09, startTime + attack + 0.08);
  breathGain.gain.exponentialRampToValueAtTime(0.0001, startTime + dur);

  breathSrc.connect(breathFilter);
  breathFilter.connect(breathGain);
  breathGain.connect(boreFilter);

  osc1.connect(boreFilter);
  osc2.connect(g2);
  g2.connect(boreFilter);
  osc3.connect(g3);
  g3.connect(boreFilter);

  breathSrc.start(startTime);
  breathSrc.stop(startTime + dur + 0.03);
  osc1.start(startTime);
  osc2.start(startTime);
  osc3.start(startTime);
  osc1.stop(startTime + dur + 0.04);
  osc2.stop(startTime + dur + 0.04);
  osc3.stop(startTime + dur + 0.04);
}

function scheduleSinglePipaPluck(
  ctx: BaseAudioContext,
  dest: AudioNode,
  freq: number,
  t0: number,
  dur: number,
  gain: number,
  brightness = 1.0
): void {
  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, t0);
  env.gain.linearRampToValueAtTime(gain, t0 + 0.004);
  env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  env.connect(dest);

  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  const topCutoff = Math.min(5400, Math.max(900, freq * 8.5 * brightness));
  filter.frequency.setValueAtTime(topCutoff, t0);
  filter.frequency.exponentialRampToValueAtTime(Math.max(300, freq * 1.9), t0 + dur * 0.75);
  filter.Q.setValueAtTime(1.3, t0);
  filter.connect(env);

  const oscMain = ctx.createOscillator();
  const oscBody = ctx.createOscillator();
  const bodyGain = ctx.createGain();
  oscMain.type = "sawtooth";
  oscBody.type = "triangle";
  oscMain.frequency.setValueAtTime(freq, t0);
  oscBody.frequency.setValueAtTime(freq * 2, t0);
  bodyGain.gain.setValueAtTime(0.28, t0);

  // Crisp plectrum/nail transient
  const pickSrc = ctx.createBufferSource();
  pickSrc.buffer = getSharedPinkNoiseBuffer(ctx);
  const pickFilter = ctx.createBiquadFilter();
  pickFilter.type = "bandpass";
  pickFilter.frequency.setValueAtTime(2450, t0);
  pickFilter.Q.setValueAtTime(2.0, t0);
  const pickGain = ctx.createGain();
  pickGain.gain.setValueAtTime(0.26, t0);
  pickGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.011);

  pickSrc.connect(pickFilter);
  pickFilter.connect(pickGain);
  pickGain.connect(filter);

  oscMain.connect(filter);
  oscBody.connect(bodyGain);
  bodyGain.connect(filter);

  pickSrc.start(t0);
  pickSrc.stop(t0 + 0.015);
  oscMain.start(t0);
  oscBody.start(t0);
  oscMain.stop(t0 + dur + 0.03);
  oscBody.stop(t0 + dur + 0.03);
}

/**
 * Pipa / Guzheng plucked lute & zither: supports single pluck, open-fifth arpeggiated strum,
 * and rapid Lun-zhi rolling tremolo for duels and dramatic rhetoric.
 */
export function schedulePipaZhengVoice(
  ctx: BaseAudioContext,
  targets: BusTargets,
  params: PipaZhengVoiceParams
): void {
  const {
    freq,
    startTime,
    durationSec,
    gain,
    articulation = "pluck",
    brightness = 1.0,
    pan = 0.08,
    reverbSend = 0.3,
  } = params;

  const bus = ctx.createGain();
  bus.gain.setValueAtTime(1.0, startTime);
  routeWithPanAndReverb(ctx, bus, targets, pan, reverbSend);

  if (articulation === "strum") {
    const chordRatios = [0.5, 1.0, 1.5];
    chordRatios.forEach((ratio, idx) => {
      scheduleSinglePipaPluck(
        ctx,
        bus,
        freq * ratio,
        startTime + idx * 0.024,
        Math.max(0.22, durationSec),
        gain * (idx === 1 ? 0.95 : 0.68),
        brightness
      );
    });
    return;
  }

  if (articulation === "tremolo") {
    const stepSec = 0.068;
    const count = Math.max(3, Math.min(10, Math.floor(durationSec / stepSec)));
    for (let i = 0; i < count; i++) {
      const progress = count > 1 ? i / (count - 1) : 1;
      const arch = 0.55 + 0.45 * Math.sin(progress * Math.PI);
      scheduleSinglePipaPluck(
        ctx,
        bus,
        freq,
        startTime + i * stepSec,
        Math.min(0.22, stepSec * 2.4),
        gain * 0.72 * arch,
        brightness * 0.95
      );
    }
    return;
  }

  scheduleSinglePipaPluck(
    ctx,
    bus,
    freq,
    startTime,
    Math.max(0.14, durationSec),
    gain,
    brightness
  );
}

/**
 * Dasheng Bianzhong (two-tone bronze ritual bell) & Victory Bronze Gong:
 * dominant pentatonic fundamental anchored with inharmonic bronze shimmer & FM bloom.
 */
export function scheduleBianzhongGongVoice(
  ctx: BaseAudioContext,
  targets: BusTargets,
  params: BianzhongGongVoiceParams
): void {
  const {
    freq,
    startTime,
    durationSec,
    gain,
    kind = "bell",
    pan = 0,
    reverbSend = 0.55,
  } = params;
  const dur = Math.max(0.35, durationSec);
  const out = ctx.createGain();
  out.gain.setValueAtTime(1.0, startTime);
  routeWithPanAndReverb(ctx, out, targets, pan, reverbSend);

  if (kind === "bell") {
    // Almond-shaped bronze bell partials: strong Sui-yin fundamental + Gu-yin minor/major third shimmer
    const partials: ReadonlyArray<{ ratio: number; amp: number; decayMult: number }> = [
      { ratio: 1.0, amp: 1.0, decayMult: 1.0 },
      { ratio: 1.005, amp: 0.24, decayMult: 0.92 },
      { ratio: 1.5, amp: 0.36, decayMult: 0.68 },
      { ratio: 2.414, amp: 0.22, decayMult: 0.48 },
      { ratio: 3.13, amp: 0.12, decayMult: 0.34 },
    ];
    for (const p of partials) {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq * p.ratio, startTime);
      const pDur = Math.max(0.18, dur * p.decayMult);
      g.gain.setValueAtTime(0.0001, startTime);
      g.gain.linearRampToValueAtTime(gain * p.amp, startTime + 0.006);
      g.gain.exponentialRampToValueAtTime(0.0001, startTime + pDur);
      osc.connect(g);
      g.connect(out);
      osc.start(startTime);
      osc.stop(startTime + pDur + 0.03);
    }
    return;
  }

  // Grand Bronze Gong: anchored pentatonic root/fifth/octave + delayed FM bronze bloom
  const coreRatios: ReadonlyArray<[number, number]> = [
    [1.0, 0.95],
    [1.5, 0.52],
    [2.0, 0.58],
  ];
  coreRatios.forEach(([ratio, amp], idx) => {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = idx === 0 ? "triangle" : "sine";
    osc.frequency.setValueAtTime(freq * ratio, startTime);
    const t0 = startTime + idx * 0.018;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(gain * amp, t0 + 0.018);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g);
    g.connect(out);
    osc.start(t0);
    osc.stop(t0 + dur + 0.04);
  });

  // FM metallic shimmer bloom
  const carrier = ctx.createOscillator();
  const mod = ctx.createOscillator();
  const modGain = ctx.createGain();
  const shimmerEnv = ctx.createGain();

  carrier.type = "sine";
  mod.type = "sine";
  carrier.frequency.setValueAtTime(freq * 2.0, startTime);
  mod.frequency.setValueAtTime(freq * 2.828, startTime);

  modGain.gain.setValueAtTime(8, startTime);
  modGain.gain.linearRampToValueAtTime(freq * 0.85, startTime + 0.09);
  modGain.gain.exponentialRampToValueAtTime(2, startTime + dur * 0.85);

  shimmerEnv.gain.setValueAtTime(0.0001, startTime);
  shimmerEnv.gain.linearRampToValueAtTime(gain * 0.24, startTime + 0.085);
  shimmerEnv.gain.exponentialRampToValueAtTime(0.0001, startTime + dur * 0.9);

  mod.connect(modGain);
  modGain.connect(carrier.frequency);
  carrier.connect(shimmerEnv);
  shimmerEnv.connect(out);

  mod.start(startTime);
  carrier.start(startTime);
  mod.stop(startTime + dur + 0.03);
  carrier.stop(startTime + dur + 0.03);
}

/**
 * Song-dynasty Percussion (War Drum, Duel Bangu, Sandalwood Clapper, Polished Bamboo Slip).
 */
export function schedulePercussionVoice(
  ctx: BaseAudioContext,
  targets: BusTargets,
  params: PercussionVoiceParams
): void {
  const {
    kind,
    startTime,
    gain,
    pitchMult = 1.0,
    pan = 0,
    reverbSend = kind === "war_drum" ? 0.28 : 0.08,
  } = params;

  const out = ctx.createGain();
  out.gain.setValueAtTime(1.0, startTime);
  routeWithPanAndReverb(ctx, out, targets, pan, reverbSend);

  if (kind === "war_drum") {
    // Dual-membrane war drum + low leather slap
    const head1 = ctx.createOscillator();
    const head2 = ctx.createOscillator();
    const g1 = ctx.createGain();
    const g2 = ctx.createGain();
    head1.type = "sine";
    head2.type = "triangle";

    const f1 = 104 * pitchMult;
    const f2 = 130.81 * pitchMult;
    head1.frequency.setValueAtTime(f1, startTime);
    head1.frequency.exponentialRampToValueAtTime(46 * pitchMult, startTime + 0.36);
    head2.frequency.setValueAtTime(f2, startTime + 0.012);
    head2.frequency.exponentialRampToValueAtTime(65.4 * pitchMult, startTime + 0.28);

    g1.gain.setValueAtTime(0.0001, startTime);
    g1.gain.linearRampToValueAtTime(gain, startTime + 0.007);
    g1.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.42);

    g2.gain.setValueAtTime(0.0001, startTime + 0.012);
    g2.gain.linearRampToValueAtTime(gain * 0.45, startTime + 0.02);
    g2.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.3);

    const slap = ctx.createBufferSource();
    slap.buffer = getSharedPinkNoiseBuffer(ctx);
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.setValueAtTime(380, startTime);
    const slapGain = ctx.createGain();
    slapGain.gain.setValueAtTime(gain * 0.35, startTime);
    slapGain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.055);

    slap.connect(lp);
    lp.connect(slapGain);
    slapGain.connect(out);
    head1.connect(g1);
    g1.connect(out);
    head2.connect(g2);
    g2.connect(out);

    slap.start(startTime);
    slap.stop(startTime + 0.065);
    head1.start(startTime);
    head2.start(startTime + 0.012);
    head1.stop(startTime + 0.45);
    head2.stop(startTime + 0.33);
    return;
  }

  if (kind === "bangu") {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(440 * pitchMult, startTime);
    osc.frequency.exponentialRampToValueAtTime(245 * pitchMult, startTime + 0.075);
    g.gain.setValueAtTime(0.0001, startTime);
    g.gain.linearRampToValueAtTime(gain, startTime + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.085);

    const snap = ctx.createBufferSource();
    snap.buffer = getSharedPinkNoiseBuffer(ctx);
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.setValueAtTime(1650 * pitchMult, startTime);
    bp.Q.setValueAtTime(2.4, startTime);
    const sg = ctx.createGain();
    sg.gain.setValueAtTime(gain * 0.42, startTime);
    sg.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.025);

    osc.connect(g);
    g.connect(out);
    snap.connect(bp);
    bp.connect(sg);
    sg.connect(out);

    osc.start(startTime);
    osc.stop(startTime + 0.095);
    snap.start(startTime);
    snap.stop(startTime + 0.035);
    return;
  }

  if (kind === "bamboo_tick") {
    // Silky hollow bamboo slip tap for high-frequency UI interactions (zero ear fatigue)
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(392.0 * pitchMult, startTime);
    osc.frequency.exponentialRampToValueAtTime(293.66 * pitchMult, startTime + 0.036);
    g.gain.setValueAtTime(0.0001, startTime);
    g.gain.linearRampToValueAtTime(gain, startTime + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.042);

    osc.connect(g);
    g.connect(out);
    osc.start(startTime);
    osc.stop(startTime + 0.05);
    return;
  }

  // wood_clack: warm sandalwood clapper anchored on Jue (E5 = 659.26Hz) + lower octave body
  const oscHi = ctx.createOscillator();
  const oscBody = ctx.createOscillator();
  const gHi = ctx.createGain();
  const gBody = ctx.createGain();

  oscHi.type = "triangle";
  oscBody.type = "sine";
  oscHi.frequency.setValueAtTime(659.26 * pitchMult, startTime);
  oscBody.frequency.setValueAtTime(329.63 * pitchMult, startTime);

  gHi.gain.setValueAtTime(0.0001, startTime);
  gHi.gain.linearRampToValueAtTime(gain * 0.85, startTime + 0.004);
  gHi.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.082);

  gBody.gain.setValueAtTime(0.0001, startTime);
  gBody.gain.linearRampToValueAtTime(gain * 0.45, startTime + 0.003);
  gBody.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.055);

  const knock = ctx.createBufferSource();
  knock.buffer = getSharedPinkNoiseBuffer(ctx);
  const bp = ctx.createBiquadFilter();
  bp.type = "bandpass";
  bp.frequency.setValueAtTime(920 * pitchMult, startTime);
  bp.Q.setValueAtTime(2.6, startTime);
  const kg = ctx.createGain();
  kg.gain.setValueAtTime(gain * 0.25, startTime);
  kg.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.022);

  oscHi.connect(gHi);
  gHi.connect(out);
  oscBody.connect(gBody);
  gBody.connect(out);
  knock.connect(bp);
  bp.connect(kg);
  kg.connect(out);

  oscHi.start(startTime);
  oscBody.start(startTime);
  knock.start(startTime);
  oscHi.stop(startTime + 0.095);
  oscBody.stop(startTime + 0.07);
  knock.stop(startTime + 0.03);
}
