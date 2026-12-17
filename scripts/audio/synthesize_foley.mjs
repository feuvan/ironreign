#!/usr/bin/env node
// Studio-grade 48kHz stereo procedural acoustic Foley & Ambience renderer.
// Produces:
//   - 7 pure non-musical environmental Ambience WAVs (including separate battle_field & duel_arena)
//   - 18 ultra-crisp tactile & combat Foley SFX WAVs anchored to the Song-dynasty C-Gong palette
// Outputs into .audio-staging/raw/{ambience,sfx}/ for ffmpeg seamless loop welding & mastering.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");
const SR = 48000;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeStereo(sec) {
  const n = Math.floor(SR * sec);
  return { n, L: new Float32Array(n), R: new Float32Array(n) };
}

function writeWavStereo16(outPath, L, R) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const n = L.length;
  const dataBytes = n * 4; // 2 ch * 2 bytes
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16); // PCM chunk
  buf.writeUInt16LE(1, 20); // PCM format
  buf.writeUInt16LE(2, 22); // stereo
  buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(dataBytes, 40);

  let off = 44;
  for (let i = 0; i < n; i++) {
    const sl = Math.max(-1, Math.min(1, Math.tanh(L[i])));
    const sr = Math.max(-1, Math.min(1, Math.tanh(R[i])));
    buf.writeInt16LE(Math.round(sl * 32767), off);
    buf.writeInt16LE(Math.round(sr * 32767), off + 2);
    off += 4;
  }
  fs.writeFileSync(outPath, buf);
}

// Simple 2-pole state-variable filter helper
class SVF {
  constructor(fc, q = 1.0) {
    this.lp = 0;
    this.bp = 0;
    this.set(fc, q);
  }
  set(fc, q = 1.0) {
    const clamped = Math.max(20, Math.min(SR * 0.42, fc));
    this.f = 2 * Math.sin((Math.PI * clamped) / SR);
    this.q = Math.max(0.5, q);
  }
  process(x) {
    const hp = x - this.lp - this.bp / this.q;
    this.bp += this.f * hp;
    this.lp += this.f * this.bp;
    return { lp: this.lp, bp: this.bp, hp };
  }
}

function addModalHit(L, R, startSec, durSec, partials, pan = 0, gain = 1) {
  const i0 = Math.max(0, Math.floor(startSec * SR));
  const len = Math.floor(durSec * SR);
  const gL = gain * Math.cos(((pan + 1) * Math.PI) / 4);
  const gR = gain * Math.sin(((pan + 1) * Math.PI) / 4);
  for (let i = 0; i < len && i0 + i < L.length; i++) {
    const t = i / SR;
    const atk = Math.min(1, t / 0.0025);
    let sample = 0;
    for (const p of partials) {
      const f = p.fEnd ? p.f * Math.pow(p.fEnd / p.f, Math.min(1, t / (p.pitchDur || durSec))) : p.f;
      const ph = 2 * Math.PI * f * t + (p.phase || 0);
      const env = Math.exp(-t / p.tau);
      sample += Math.sin(ph) * p.amp * env;
    }
    sample *= atk;
    L[i0 + i] += sample * gL;
    R[i0 + i] += sample * gR;
  }
}

function addFilteredNoiseBurst(L, R, startSec, durSec, fcStart, fcEnd, q, mode, gain, pan, seed) {
  const rand = mulberry32(seed);
  const i0 = Math.max(0, Math.floor(startSec * SR));
  const len = Math.floor(durSec * SR);
  const svfL = new SVF(fcStart, q);
  const svfR = new SVF(fcStart * 1.03, q);
  const gL = gain * Math.cos(((pan + 1) * Math.PI) / 4);
  const gR = gain * Math.sin(((pan + 1) * Math.PI) / 4);
  for (let i = 0; i < len && i0 + i < L.length; i++) {
    const p = i / Math.max(1, len - 1);
    const fc = fcStart + (fcEnd - fcStart) * p;
    if ((i & 31) === 0) {
      svfL.set(fc, q);
      svfR.set(fc * 1.02, q);
    }
    const env = Math.sin(Math.min(1, p * 14) * (Math.PI / 2)) * Math.exp(-3.8 * p);
    const xL = (rand() * 2 - 1);
    const xR = (rand() * 2 - 1);
    const oL = svfL.process(xL)[mode];
    const oR = svfR.process(xR)[mode];
    L[i0 + i] += oL * env * gL;
    R[i0 + i] += oR * env * gR;
  }
}

function addSimpleReverb(L, R, wet = 0.22, decay = 0.48) {
  const tapsL = [1087, 1723, 2539, 3691, 5119];
  const tapsR = [1153, 1811, 2677, 3823, 5309];
  const outL = new Float32Array(L.length);
  const outR = new Float32Array(R.length);
  for (let i = 0; i < L.length; i++) {
    let rL = 0;
    let rR = 0;
    for (let k = 0; k < tapsL.length; k++) {
      const g = Math.pow(decay, k + 1) * 0.42;
      const dL = tapsL[k];
      const dR = tapsR[k];
      if (i >= dL) rL += (L[i - dL] + outL[i - dL] * 0.45) * g;
      if (i >= dR) rR += (R[i - dR] + outR[i - dR] * 0.45) * g;
    }
    outL[i] = L[i] + rL * wet;
    outR[i] = R[i] + rR * wet;
  }
  L.set(outL);
  R.set(outR);
}

// ============================================================================
// 7 AMBIENCE SOUNDSCAPES (34s raw -> master_audio crossfade-welds to 30s loop)
// ============================================================================
function renderAmbienceSet() {
  const rawDir = path.join(ROOT, ".audio-staging/raw/ambience");
  const dur = 34;

  // 1. steppe_wind: northern cold frontier wind + distant banner flutter
  {
    const { n, L, R } = makeStereo(dur);
    const rand = mulberry32(0x57e9_01);
    const fLowL = new SVF(190, 2.2), fLowR = new SVF(205, 2.1);
    const fWhistleL = new SVF(540, 6.5), fWhistleR = new SVF(585, 6.2);
    const fFlap = new SVF(110, 1.5);
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      const gust = 0.55 + 0.35 * Math.sin(2 * Math.PI * 0.11 * t) + 0.18 * Math.sin(2 * Math.PI * 0.27 * t + 1.2);
      const whistleMod = 460 + 260 * (0.5 + 0.5 * Math.sin(2 * Math.PI * 0.08 * t + 0.4));
      if ((i & 63) === 0) {
        fLowL.set(140 + 130 * gust, 1.9);
        fLowR.set(150 + 125 * gust, 1.9);
        fWhistleL.set(whistleMod, 6.8);
        fWhistleR.set(whistleMod * 1.04, 6.5);
      }
      const nL = rand() * 2 - 1;
      const nR = rand() * 2 - 1;
      const lowL = fLowL.process(nL).bp * 0.48 * gust;
      const lowR = fLowR.process(nR).bp * 0.48 * gust;
      const whL = fWhistleL.process(nL).bp * 0.085 * Math.max(0, gust - 0.3);
      const whR = fWhistleR.process(nR).bp * 0.085 * Math.max(0, gust - 0.3);
      const flapPulse = Math.pow(0.5 + 0.5 * Math.sin(2 * Math.PI * (3.2 + 1.8 * gust) * t), 5);
      const flap = fFlap.process(nL).lp * 0.22 * flapPulse * Math.max(0, gust - 0.45);
      L[i] = lowL + whL + flap * 0.8;
      R[i] = lowR + whR + flap * 0.45;
    }
    writeWavStereo16(path.join(rawDir, "steppe_wind.wav"), L, R);
  }

  // 2. jiangnan_rain: fine misty rain, tiled roof eaves drips, soft river ripples
  {
    const { n, L, R } = makeStereo(dur);
    const rand = mulberry32(0x7a14_02);
    const rainL = new SVF(2600, 0.7), rainR = new SVF(2750, 0.7);
    const riverL = new SVF(360, 1.1), riverR = new SVF(390, 1.1);
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      const wave = 0.72 + 0.22 * Math.sin(2 * Math.PI * 0.17 * t);
      const nL = rand() * 2 - 1;
      const nR = rand() * 2 - 1;
      const rL = rainL.process(nL).bp * 0.24 + riverL.process(nL).lp * 0.26 * wave;
      const rR = rainR.process(nR).bp * 0.24 + riverR.process(nR).lp * 0.26 * wave;
      L[i] = rL;
      R[i] = rR;
    }
    // Delicate eaves droplets on pentatonic water resonance
    const dropRand = mulberry32(0x7a14_99);
    const dropFreqs = [1046.5, 1174.66, 1318.5, 1567.98, 1760.0];
    for (let d = 0; d < 95; d++) {
      const t0 = dropRand() * (dur - 0.3);
      const f = dropFreqs[Math.floor(dropRand() * dropFreqs.length)] * (0.94 + dropRand() * 0.12);
      const pan = dropRand() * 1.4 - 0.7;
      addModalHit(L, R, t0, 0.055, [{ f, fEnd: f * 1.38, pitchDur: 0.04, amp: 0.11, tau: 0.016 }], pan, 0.55);
    }
    addSimpleReverb(L, R, 0.18, 0.42);
    writeWavStereo16(path.join(rawDir, "jiangnan_rain.wav"), L, R);
  }

  // 3. mountain_pines: pine forest breeze, babbling mountain creek, sparse distant bird calls
  {
    const { n, L, R } = makeStereo(dur);
    const rand = mulberry32(0x910e_03);
    const pineL = new SVF(720, 1.4), pineR = new SVF(780, 1.4);
    const creekL = new SVF(1450, 1.8), creekR = new SVF(1580, 1.8);
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      const sway = 0.5 + 0.4 * Math.sin(2 * Math.PI * 0.13 * t) + 0.15 * Math.sin(2 * Math.PI * 0.31 * t);
      const babble = 0.5 + 0.45 * Math.sin(2 * Math.PI * 1.9 * t + Math.sin(t * 0.7) * 3);
      if ((i & 63) === 0) {
        pineL.set(520 + 480 * sway, 1.5);
        pineR.set(560 + 450 * sway, 1.5);
        creekL.set(1100 + 850 * babble, 2.2);
        creekR.set(1180 + 780 * babble, 2.2);
      }
      const xL = rand() * 2 - 1;
      const xR = rand() * 2 - 1;
      L[i] = pineL.process(xL).bp * 0.24 * sway + creekL.process(xL).bp * 0.11;
      R[i] = pineR.process(xR).bp * 0.24 * sway + creekR.process(xR).bp * 0.11;
    }
    // Sparse distant valley birds (pure soft sine chirps)
    const bRand = mulberry32(0x910e_77);
    for (let b = 0; b < 8; b++) {
      const t0 = 1.5 + b * 3.9 + bRand() * 1.2;
      if (t0 > dur - 1.0) continue;
      const pan = bRand() * 1.3 - 0.65;
      const baseF = 2400 + bRand() * 900;
      addModalHit(L, R, t0, 0.14, [{ f: baseF, fEnd: baseF * 1.18, pitchDur: 0.1, amp: 0.045, tau: 0.05 }], pan, 0.8);
      addModalHit(L, R, t0 + 0.16, 0.18, [{ f: baseF * 1.15, fEnd: baseF * 0.94, pitchDur: 0.14, amp: 0.04, tau: 0.06 }], pan, 0.8);
    }
    addSimpleReverb(L, R, 0.25, 0.5);
    writeWavStereo16(path.join(rawDir, "mountain_pines.wav"), L, R);
  }

  // 4. city_bustle: restrained Song-dynasty market murmur, wooden carts, gentle harbor life
  {
    const { n, L, R } = makeStereo(dur);
    const rand = mulberry32(0xc179_04);
    const crowd1L = new SVF(420, 2.0), crowd1R = new SVF(450, 2.0);
    const crowd2L = new SVF(980, 2.5), crowd2R = new SVF(1040, 2.5);
    const airL = new SVF(220, 0.9), airR = new SVF(240, 0.9);
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      const murmur = 0.65 + 0.25 * Math.sin(2 * Math.PI * 0.23 * t) + 0.12 * Math.sin(2 * Math.PI * 0.85 * t);
      const speechSyll = 0.6 + 0.4 * Math.sin(2 * Math.PI * 3.1 * t + Math.sin(t * 1.4) * 2.2);
      const xL = rand() * 2 - 1;
      const xR = rand() * 2 - 1;
      L[i] = airL.process(xL).lp * 0.22 + crowd1L.process(xL).bp * 0.2 * murmur + crowd2L.process(xL).bp * 0.075 * speechSyll;
      R[i] = airR.process(xR).lp * 0.22 + crowd1R.process(xR).bp * 0.2 * murmur + crowd2R.process(xR).bp * 0.075 * speechSyll;
    }
    // Distant subtle wooden cart knocks & shop chime ticks
    const cRand = mulberry32(0xc179_88);
    for (let k = 0; k < 22; k++) {
      const t0 = 0.8 + cRand() * (dur - 1.6);
      const pan = cRand() * 1.4 - 0.7;
      addModalHit(L, R, t0, 0.08, [
        { f: 329.63 * (0.9 + cRand() * 0.2), amp: 0.045, tau: 0.022 },
        { f: 659.26 * (0.9 + cRand() * 0.2), amp: 0.025, tau: 0.015 },
      ], pan, 0.7);
    }
    addSimpleReverb(L, R, 0.16, 0.38);
    writeWavStereo16(path.join(rawDir, "city_bustle.wav"), L, R);
  }

  // 5. dusk_night: tranquil evening air, soft autumn crickets, nocturnal spaciousness
  {
    const { n, L, R } = makeStereo(dur);
    const rand = mulberry32(0xd05c_05);
    const breezeL = new SVF(260, 1.2), breezeR = new SVF(280, 1.2);
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      const breath = 0.55 + 0.35 * Math.sin(2 * Math.PI * 0.09 * t);
      const xL = rand() * 2 - 1;
      const xR = rand() * 2 - 1;
      // Soft nocturnal crickets (two distant pans, gentle amplitude-modulated carrier ~4.1kHz & ~4.45kHz)
      const chirpA = Math.max(0, Math.sin(2 * Math.PI * 0.75 * t)) * Math.pow(0.5 + 0.5 * Math.sin(2 * Math.PI * 26 * t), 2);
      const chirpB = Math.max(0, Math.sin(2 * Math.PI * 0.55 * t + 2.1)) * Math.pow(0.5 + 0.5 * Math.sin(2 * Math.PI * 29 * t), 2);
      const crkL = Math.sin(2 * Math.PI * 4120 * t) * chirpA * 0.026 + Math.sin(2 * Math.PI * 4480 * t) * chirpB * 0.012;
      const crkR = Math.sin(2 * Math.PI * 4120 * t) * chirpA * 0.011 + Math.sin(2 * Math.PI * 4480 * t) * chirpB * 0.024;
      L[i] = breezeL.process(xL).lp * 0.22 * breath + crkL;
      R[i] = breezeR.process(xR).lp * 0.22 * breath + crkR;
    }
    writeWavStereo16(path.join(rawDir, "dusk_night.wav"), L, R);
  }

  // 6. battle_field: SEPARATE grand siege & field warfare bed (crackling siege fires, distant armored tumult, war banner wind)
  {
    const { n, L, R } = makeStereo(dur);
    const rand = mulberry32(0xba77_06);
    const rumbleL = new SVF(125, 1.2), rumbleR = new SVF(135, 1.2);
    const fireL = new SVF(680, 1.1), fireR = new SVF(720, 1.1);
    const tumultL = new SVF(340, 1.8), tumultR = new SVF(365, 1.8);
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      const swell = 0.65 + 0.3 * Math.sin(2 * Math.PI * 0.14 * t) + 0.15 * Math.sin(2 * Math.PI * 0.43 * t);
      const xL = rand() * 2 - 1;
      const xR = rand() * 2 - 1;
      const rL = rumbleL.process(xL).lp * 0.42 * swell;
      const rR = rumbleR.process(xR).lp * 0.42 * swell;
      const fL = fireL.process(xL).bp * 0.16;
      const fR = fireR.process(xR).bp * 0.16;
      const tL = tumultL.process(xL).bp * 0.18 * swell;
      const tR = tumultR.process(xR).bp * 0.18 * swell;
      L[i] = rL + fL + tL;
      R[i] = rR + fR + tR;
    }
    // Embers & timber fire crackles + distant low armored/banner thumps
    const eRand = mulberry32(0xba77_99);
    for (let c = 0; c < 130; c++) {
      const t0 = eRand() * (dur - 0.1);
      const pan = eRand() * 1.6 - 0.8;
      addFilteredNoiseBurst(L, R, t0, 0.018 + eRand() * 0.02, 2200 + eRand() * 2600, 1200, 2.5, "bp", 0.18, pan, 1000 + c);
    }
    for (let th = 0; th < 14; th++) {
      const t0 = 1.2 + th * 2.25 + eRand() * 0.5;
      if (t0 > dur - 0.6) continue;
      addModalHit(L, R, t0, 0.35, [{ f: 88, fEnd: 52, pitchDur: 0.22, amp: 0.14, tau: 0.12 }], eRand() * 1.2 - 0.6, 0.7);
    }
    addSimpleReverb(L, R, 0.2, 0.45);
    writeWavStereo16(path.join(rawDir, "battle_field.wav"), L, R);
  }

  // 7. duel_arena: SEPARATE focused martial duel arena atmosphere (taut solitary bamboo-grove / arena wind, crisp banner snap, clean mid-high headroom for pipa & blade clashes)
  {
    const { n, L, R } = makeStereo(dur);
    const rand = mulberry32(0xd0e1_07);
    const airL = new SVF(310, 2.8), airR = new SVF(330, 2.8);
    const bambooL = new SVF(1650, 3.4), bambooR = new SVF(1720, 3.4);
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      const sweep = 0.42 + 0.45 * Math.sin(2 * Math.PI * 0.16 * t + 0.5) + 0.18 * Math.sin(2 * Math.PI * 0.41 * t);
      if ((i & 63) === 0) {
        airL.set(240 + 210 * sweep, 3.0);
        airR.set(255 + 205 * sweep, 3.0);
      }
      const xL = rand() * 2 - 1;
      const xR = rand() * 2 - 1;
      const wL = airL.process(xL).bp * 0.28 * sweep;
      const wR = airR.process(xR).bp * 0.28 * sweep;
      const rustleL = bambooL.process(xL).bp * 0.095 * Math.max(0, sweep - 0.25);
      const rustleR = bambooR.process(xR).bp * 0.095 * Math.max(0, sweep - 0.25);
      L[i] = wL + rustleL;
      R[i] = wR + rustleR;
    }
    // Sparse taut bamboo-stalk creaks & silk-banner wind snaps
    const dRand = mulberry32(0xd0e1_55);
    for (let k = 0; k < 12; k++) {
      const t0 = 1.4 + k * 2.6 + dRand() * 0.8;
      if (t0 > dur - 0.5) continue;
      const pan = (k % 2 === 0 ? -0.55 : 0.55) + (dRand() - 0.5) * 0.25;
      addFilteredNoiseBurst(L, R, t0, 0.09, 680, 260, 2.4, "bp", 0.14, pan, 5000 + k);
    }
    addSimpleReverb(L, R, 0.22, 0.42);
    writeWavStereo16(path.join(rawDir, "duel_arena.wav"), L, R);
  }
  console.log("Synthesized 7 Ambience WAVs (including separate battle_field & duel_arena).");
}

// ============================================================================
// 18 STUDIO FOLEY & COMBAT SFX (48kHz stereo WAV -> ffmpeg mastered MP3)
// ============================================================================
function renderFoleySfxSet() {
  const rawDir = path.join(ROOT, ".audio-staging/raw/sfx");

  // 1. seal_stamp: carved stone seal thud (C3 130.8Hz) + jade/bronze resonance (G4 392Hz) + paper press
  {
    const { L, R } = makeStereo(0.65);
    addFilteredNoiseBurst(L, R, 0.0, 0.05, 780, 260, 1.5, "bp", 0.55, 0, 101);
    addModalHit(L, R, 0.0, 0.34, [
      { f: 130.81, fEnd: 98.0, pitchDur: 0.16, amp: 0.72, tau: 0.11 },
      { f: 261.63, amp: 0.28, tau: 0.08 },
    ], 0, 0.9);
    addModalHit(L, R, 0.016, 0.48, [
      { f: 392.0, amp: 0.44, tau: 0.15 },
      { f: 392.0 * 1.5, amp: 0.16, tau: 0.11 },
      { f: 392.0 * 2.41, amp: 0.1, tau: 0.08 },
    ], 0.08, 0.85);
    addSimpleReverb(L, R, 0.22, 0.44);
    writeWavStereo16(path.join(rawDir, "seal_stamp.wav"), L, R);
  }

  // 2. wood_clack: warm aged sandalwood token tap anchored on E5 (659.26Hz) + E4 body
  {
    const { L, R } = makeStereo(0.24);
    addFilteredNoiseBurst(L, R, 0.0, 0.016, 2100, 900, 2.2, "bp", 0.42, 0, 102);
    addModalHit(L, R, 0.0, 0.14, [
      { f: 659.26, amp: 0.65, tau: 0.024 },
      { f: 329.63, amp: 0.48, tau: 0.032 },
      { f: 1318.5, amp: 0.22, tau: 0.012 },
      { f: 1860, amp: 0.12, tau: 0.008 },
    ], 0, 0.92);
    addSimpleReverb(L, R, 0.1, 0.3);
    writeWavStereo16(path.join(rawDir, "wood_clack.wav"), L, R);
  }

  // 3. bamboo_tick: silky hollow bamboo slip tap (G4 -> D4 pitch inflection, zero fatigue)
  {
    const { L, R } = makeStereo(0.14);
    addFilteredNoiseBurst(L, R, 0.0, 0.01, 2600, 1400, 2.8, "bp", 0.26, 0, 103);
    addModalHit(L, R, 0.0, 0.085, [
      { f: 392.0, fEnd: 293.66, pitchDur: 0.036, amp: 0.6, tau: 0.018 },
      { f: 784.0, amp: 0.26, tau: 0.012 },
      { f: 1568.0, amp: 0.1, tau: 0.007 },
    ], 0, 0.85);
    writeWavStereo16(path.join(rawDir, "bamboo_tick.wav"), L, R);
  }

  // 4. abacus: crisp triple rosewood bead clatter ascending D5 -> A5 -> C6
  {
    const { L, R } = makeStereo(0.36);
    const notes = [
      { t: 0.0, f: 587.33, pan: -0.22 },
      { t: 0.052, f: 880.0, pan: 0.05 },
      { t: 0.106, f: 1046.5, pan: 0.24 },
    ];
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      addFilteredNoiseBurst(L, R, n.t, 0.012, 3200, 1600, 2.6, "bp", 0.38, n.pan, 104 + i);
      addModalHit(L, R, n.t, 0.12, [
        { f: n.f, amp: 0.56, tau: 0.022 },
        { f: n.f * 2.1, amp: 0.26, tau: 0.011 },
        { f: n.f * 0.5, amp: 0.2, tau: 0.025 },
      ], n.pan, 0.85);
    }
    addSimpleReverb(L, R, 0.12, 0.3);
    writeWavStereo16(path.join(rawDir, "abacus.wav"), L, R);
  }

  // 5. wine_cup: celadon porcelain cup clink (G5 784Hz + A5 880Hz crystalline shimmer)
  {
    const { L, R } = makeStereo(0.75);
    addFilteredNoiseBurst(L, R, 0.0, 0.01, 4600, 2800, 3.0, "bp", 0.24, -0.1, 105);
    addModalHit(L, R, 0.0, 0.52, [
      { f: 784.0, amp: 0.52, tau: 0.16 },
      { f: 784.0 * 2.02, amp: 0.22, tau: 0.11 },
      { f: 784.0 * 3.18, amp: 0.1, tau: 0.06 },
    ], -0.16, 0.8);
    addModalHit(L, R, 0.068, 0.62, [
      { f: 880.0, amp: 0.56, tau: 0.21 },
      { f: 880.0 * 2.01, amp: 0.24, tau: 0.14 },
      { f: 880.0 * 3.14, amp: 0.11, tau: 0.07 },
    ], 0.18, 0.82);
    addSimpleReverb(L, R, 0.24, 0.45);
    writeWavStereo16(path.join(rawDir, "wine_cup.wav"), L, R);
  }

  // 6. blade_clash: tempered steel sword parry (E5 659Hz + A5 880Hz + metallic scrape & ring)
  {
    const { L, R } = makeStereo(0.68);
    addFilteredNoiseBurst(L, R, 0.0, 0.075, 4200, 1900, 2.4, "bp", 0.68, -0.1, 106);
    addModalHit(L, R, 0.0, 0.45, [
      { f: 659.26, amp: 0.44, tau: 0.14 },
      { f: 1620, amp: 0.34, tau: 0.11 },
      { f: 2890, amp: 0.28, tau: 0.09 },
      { f: 4180, amp: 0.18, tau: 0.06 },
    ], -0.14, 0.85);
    addModalHit(L, R, 0.02, 0.52, [
      { f: 880.0, amp: 0.46, tau: 0.16 },
      { f: 2140, amp: 0.3, tau: 0.12 },
      { f: 3560, amp: 0.2, tau: 0.08 },
    ], 0.16, 0.85);
    addSimpleReverb(L, R, 0.2, 0.42);
    writeWavStereo16(path.join(rawDir, "blade_clash.wav"), L, R);
  }

  // 7. war_drum: deep Song-dynasty oxhide tanggu war drum (G2 98Hz + C3 130.8Hz dual head)
  {
    const { L, R } = makeStereo(0.95);
    addFilteredNoiseBurst(L, R, 0.0, 0.065, 520, 180, 1.3, "lp", 0.55, 0, 107);
    addModalHit(L, R, 0.0, 0.78, [
      { f: 112, fEnd: 62, pitchDur: 0.24, amp: 0.85, tau: 0.22 },
      { f: 98.0, amp: 0.65, tau: 0.28 },
      { f: 196.0, amp: 0.26, tau: 0.14 },
      { f: 294.0, amp: 0.12, tau: 0.09 },
    ], -0.06, 0.95);
    addModalHit(L, R, 0.028, 0.65, [
      { f: 130.81, fEnd: 82, pitchDur: 0.18, amp: 0.5, tau: 0.19 },
      { f: 261.63, amp: 0.16, tau: 0.1 },
    ], 0.08, 0.75);
    addSimpleReverb(L, R, 0.26, 0.48);
    writeWavStereo16(path.join(rawDir, "war_drum.wav"), L, R);
  }

  // 8. alert: clear crisp bronze warning bell triad (A4 -> C5 -> D5)
  {
    const { L, R } = makeStereo(0.62);
    const seq = [
      { t: 0.0, f: 440.0, pan: -0.15 },
      { t: 0.085, f: 523.25, pan: 0.0 },
      { t: 0.17, f: 587.33, pan: 0.15 },
    ];
    for (const s of seq) {
      addModalHit(L, R, s.t, 0.34, [
        { f: s.f, amp: 0.54, tau: 0.1 },
        { f: s.f * 2.0, amp: 0.22, tau: 0.06 },
        { f: s.f * 2.76, amp: 0.12, tau: 0.04 },
      ], s.pan, 0.82);
    }
    addSimpleReverb(L, R, 0.2, 0.4);
    writeWavStereo16(path.join(rawDir, "alert.wav"), L, R);
  }

  // 9. paper_unfurl: authentic rice-paper scroll unrolling rustle + subtle wooden roller tone
  {
    const { L, R } = makeStereo(0.45);
    addFilteredNoiseBurst(L, R, 0.0, 0.18, 1200, 2600, 1.4, "bp", 0.45, -0.35, 109);
    addFilteredNoiseBurst(L, R, 0.07, 0.28, 2200, 950, 1.3, "bp", 0.38, 0.32, 110);
    addModalHit(L, R, 0.02, 0.22, [
      { f: 293.66, amp: 0.22, tau: 0.065 },
      { f: 440.0, amp: 0.18, tau: 0.08 },
    ], 0, 0.65);
    writeWavStereo16(path.join(rawDir, "paper_unfurl.wav"), L, R);
  }

  // 10. brush_stroke: wolf-hair ink brush sweeping across xuan paper
  {
    const { L, R } = makeStereo(0.32);
    addFilteredNoiseBurst(L, R, 0.0, 0.24, 850, 1750, 1.6, "bp", 0.46, -0.2, 111);
    addModalHit(L, R, 0.01, 0.16, [{ f: 329.63, amp: 0.2, tau: 0.055 }], 0.1, 0.6);
    writeWavStereo16(path.join(rawDir, "brush_stroke.wav"), L, R);
  }

  // 11. fire_ignite: oil-jar whoosh ignition + roaring flame crackle
  {
    const { L, R } = makeStereo(0.82);
    addFilteredNoiseBurst(L, R, 0.0, 0.32, 220, 1450, 1.1, "bp", 0.72, 0, 112);
    addFilteredNoiseBurst(L, R, 0.08, 0.62, 920, 320, 0.9, "lp", 0.52, 0.1, 113);
    addModalHit(L, R, 0.0, 0.36, [
      { f: 146.83, fEnd: 98.0, pitchDur: 0.22, amp: 0.42, tau: 0.12 },
      { f: 196.0, amp: 0.28, tau: 0.14 },
    ], 0, 0.75);
    const fRand = mulberry32(114);
    for (let k = 0; k < 14; k++) {
      addFilteredNoiseBurst(L, R, 0.06 + fRand() * 0.45, 0.025, 2800 + fRand() * 1800, 1400, 2.5, "bp", 0.25, fRand() * 1.2 - 0.6, 200 + k);
    }
    addSimpleReverb(L, R, 0.2, 0.42);
    writeWavStereo16(path.join(rawDir, "fire_ignite.wav"), L, R);
  }

  // 12. [NEW] finisher_impact: wuxia ultimate martial strike / KO guard break (sub shock + blade ring + bronze chime)
  {
    const { L, R } = makeStereo(0.92);
    addFilteredNoiseBurst(L, R, 0.0, 0.09, 3600, 620, 1.5, "bp", 0.8, 0, 120);
    addModalHit(L, R, 0.0, 0.72, [
      { f: 130.81, fEnd: 48, pitchDur: 0.26, amp: 0.9, tau: 0.22 },
      { f: 261.63, amp: 0.42, tau: 0.16 },
      { f: 659.26, amp: 0.36, tau: 0.18 },
      { f: 1760.0, amp: 0.24, tau: 0.14 },
      { f: 2940, amp: 0.18, tau: 0.1 },
    ], 0, 0.95);
    addModalHit(L, R, 0.045, 0.75, [
      { f: 392.0, amp: 0.4, tau: 0.24 },
      { f: 784.0, amp: 0.24, tau: 0.18 },
    ], 0.12, 0.8);
    addSimpleReverb(L, R, 0.28, 0.5);
    writeWavStereo16(path.join(rawDir, "finisher_impact.wav"), L, R);
  }

  // 13. [NEW] siege_ram: heavy timber battering ram slamming city gate (wood splinter + iron bolt rattle + low boom)
  {
    const { L, R } = makeStereo(1.05);
    addFilteredNoiseBurst(L, R, 0.0, 0.18, 640, 140, 1.0, "lp", 0.82, 0, 121);
    addFilteredNoiseBurst(L, R, 0.02, 0.22, 1850, 520, 1.8, "bp", 0.52, -0.18, 122);
    addModalHit(L, R, 0.0, 0.85, [
      { f: 98.0, fEnd: 44, pitchDur: 0.3, amp: 0.92, tau: 0.26 },
      { f: 146.83, amp: 0.45, tau: 0.16 },
      { f: 293.66, amp: 0.24, tau: 0.1 },
    ], 0, 0.95);
    // Iron gate chain/bolt shudder
    for (let k = 0; k < 5; k++) {
      addModalHit(L, R, 0.06 + k * 0.045, 0.14, [
        { f: 1120 + k * 140, amp: 0.14, tau: 0.04 },
        { f: 2310 + k * 90, amp: 0.09, tau: 0.03 },
      ], (k % 2 ? 0.3 : -0.3), 0.7);
    }
    addSimpleReverb(L, R, 0.28, 0.5);
    writeWavStereo16(path.join(rawDir, "siege_ram.wav"), L, R);
  }

  // 14. [NEW] arrow_volley: taut bowstring release + whistling volley + wooden shield impacts
  {
    const { L, R } = makeStereo(0.88);
    // Bowstring twangs
    addModalHit(L, R, 0.0, 0.18, [
      { f: 196.0, fEnd: 146.83, pitchDur: 0.12, amp: 0.48, tau: 0.055 },
      { f: 392.0, amp: 0.28, tau: 0.04 },
    ], -0.3, 0.85);
    addModalHit(L, R, 0.035, 0.18, [
      { f: 220.0, fEnd: 164.81, pitchDur: 0.12, amp: 0.42, tau: 0.055 },
      { f: 440.0, amp: 0.24, tau: 0.04 },
    ], 0.28, 0.82);
    // Whistling arrow streaks across stereo field
    const aRand = mulberry32(124);
    for (let k = 0; k < 7; k++) {
      const t0 = 0.04 + k * 0.055 + aRand() * 0.02;
      const pan = -0.6 + k * 0.2;
      addFilteredNoiseBurst(L, R, t0, 0.17, 3600 - k * 140, 1200, 3.6, "bp", 0.36, pan, 300 + k);
    }
    // Wood impacts at landing
    for (let k = 0; k < 4; k++) {
      const t0 = 0.38 + k * 0.075;
      addModalHit(L, R, t0, 0.1, [{ f: 261.63, fEnd: 160, pitchDur: 0.05, amp: 0.32, tau: 0.03 }], (k - 1.5) * 0.35, 0.75);
    }
    addSimpleReverb(L, R, 0.18, 0.4);
    writeWavStereo16(path.join(rawDir, "arrow_volley.wav"), L, R);
  }

  // 15. [NEW] march_hooves: cavalry gallop / army departure hoof cadence on packed earth
  {
    const { L, R } = makeStereo(0.95);
    const beats = [0.0, 0.11, 0.19, 0.34, 0.45, 0.53, 0.68, 0.79];
    beats.forEach((t, idx) => {
      const pan = -0.35 + (idx / beats.length) * 0.7;
      const decay = 1.0 - idx * 0.06;
      addFilteredNoiseBurst(L, R, t, 0.065, 580, 190, 1.4, "bp", 0.52 * decay, pan, 400 + idx);
      addModalHit(L, R, t, 0.09, [
        { f: idx % 3 === 0 ? 130.81 : 146.83, fEnd: 78, pitchDur: 0.05, amp: 0.48 * decay, tau: 0.032 },
        { f: 293.66, amp: 0.18 * decay, tau: 0.02 },
      ], pan, 0.85);
    });
    addSimpleReverb(L, R, 0.16, 0.36);
    writeWavStereo16(path.join(rawDir, "march_hooves.wav"), L, R);
  }

  // 16. [NEW] coin_clink: silver sycee & bronze cash coins clinking cleanly into pouch
  {
    const { L, R } = makeStereo(0.55);
    const hits = [
      { t: 0.0, f: 1567.98, pan: -0.18 },
      { t: 0.048, f: 1760.0, pan: 0.14 },
      { t: 0.102, f: 2093.0, pan: -0.05 },
      { t: 0.155, f: 2349.3, pan: 0.2 },
    ];
    for (let i = 0; i < hits.length; i++) {
      const h = hits[i];
      addModalHit(L, R, h.t, 0.28, [
        { f: h.f, amp: 0.42, tau: 0.075 },
        { f: h.f * 1.498, amp: 0.24, tau: 0.055 },
        { f: h.f * 2.71, amp: 0.16, tau: 0.035 },
      ], h.pan, 0.82);
    }
    addSimpleReverb(L, R, 0.14, 0.32);
    writeWavStereo16(path.join(rawDir, "coin_clink.wav"), L, R);
  }

  // 17. [NEW] stealth_step: silent cloak rustle & agile rooftop footstep
  {
    const { L, R } = makeStereo(0.42);
    addFilteredNoiseBurst(L, R, 0.0, 0.22, 1600, 620, 1.5, "bp", 0.38, -0.25, 127);
    addFilteredNoiseBurst(L, R, 0.11, 0.18, 1100, 420, 1.6, "bp", 0.32, 0.25, 128);
    addModalHit(L, R, 0.04, 0.14, [
      { f: 220.0, fEnd: 164.81, pitchDur: 0.08, amp: 0.22, tau: 0.045 },
    ], 0, 0.65);
    writeWavStereo16(path.join(rawDir, "stealth_step.wav"), L, R);
  }

  // 18. [NEW] page_turn: crisp stitched-chronicle page flip
  {
    const { L, R } = makeStereo(0.3);
    addFilteredNoiseBurst(L, R, 0.0, 0.12, 1450, 3100, 1.6, "bp", 0.42, -0.22, 129);
    addFilteredNoiseBurst(L, R, 0.08, 0.14, 2400, 1150, 1.4, "bp", 0.3, 0.24, 130);
    addModalHit(L, R, 0.03, 0.1, [{ f: 329.63, amp: 0.16, tau: 0.03 }], 0, 0.55);
    writeWavStereo16(path.join(rawDir, "page_turn.wav"), L, R);
  }

  console.log("Synthesized 18 studio Foley SFX WAVs.");
}

renderAmbienceSet();
renderFoleySfxSet();
