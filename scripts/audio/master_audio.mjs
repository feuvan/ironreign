#!/usr/bin/env node
// Automated ffmpeg / ffprobe audio mastering & quality-assurance pipeline:
//   - BGM (18 tracks): silence trim -> phrase trim -> equal-power seamless loop weld -> 2-pass EBU R128 loudnorm (-16 LUFS) -> MP3
//   - Ambience (7 beds): equal-power seamless loop weld (30s) -> 2-pass loudnorm (-26 LUFS) -> 64kbps MP3
//   - Stingers (10 Lyria-4 acoustic cues): onset trim -> max duration + tail fade -> loudnorm (-14..-16 LUFS) -> MP3
//   - Foley SFX (18 tactile/combat cues): onset trim -> loudnorm (-16 LUFS) -> MP3
// Supports: --audit-only, --category bgm|ambience|stingers|foley|all, --only id1,id2

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");
const PROMPTS_PATH = path.join(__dirname, "prompts.json");

const AMBIENCE_SPECS = [
  { id: "steppe_wind", rawFile: ".audio-staging/raw/ambience/steppe_wind.wav", targetFile: "public/audio/ambience/steppe_wind.mp3" },
  { id: "jiangnan_rain", rawFile: ".audio-staging/raw/ambience/jiangnan_rain.wav", targetFile: "public/audio/ambience/jiangnan_rain.mp3" },
  { id: "mountain_pines", rawFile: ".audio-staging/raw/ambience/mountain_pines.wav", targetFile: "public/audio/ambience/mountain_pines.mp3" },
  { id: "city_bustle", rawFile: ".audio-staging/raw/ambience/city_bustle.wav", targetFile: "public/audio/ambience/city_bustle.mp3" },
  { id: "dusk_night", rawFile: ".audio-staging/raw/ambience/dusk_night.wav", targetFile: "public/audio/ambience/dusk_night.mp3" },
  { id: "battle_field", rawFile: ".audio-staging/raw/ambience/battle_field.wav", targetFile: "public/audio/ambience/battle_field.mp3" },
  { id: "duel_arena", rawFile: ".audio-staging/raw/ambience/duel_arena.wav", targetFile: "public/audio/ambience/duel_arena.mp3" },
];

const FOLEY_SPECS = [
  { id: "seal_stamp", targetLufs: -15, bitrateKbps: 80 },
  { id: "wood_clack", targetLufs: -17, bitrateKbps: 80 },
  { id: "bamboo_tick", targetLufs: -18, bitrateKbps: 64 },
  { id: "abacus", targetLufs: -16, bitrateKbps: 80 },
  { id: "wine_cup", targetLufs: -16, bitrateKbps: 80 },
  { id: "blade_clash", targetLufs: -15, bitrateKbps: 96 },
  { id: "war_drum", targetLufs: -14, bitrateKbps: 96 },
  { id: "alert", targetLufs: -16, bitrateKbps: 80 },
  { id: "paper_unfurl", targetLufs: -18, bitrateKbps: 80 },
  { id: "brush_stroke", targetLufs: -18, bitrateKbps: 80 },
  { id: "fire_ignite", targetLufs: -15, bitrateKbps: 96 },
  { id: "finisher_impact", targetLufs: -14, bitrateKbps: 96 },
  { id: "siege_ram", targetLufs: -14, bitrateKbps: 96 },
  { id: "arrow_volley", targetLufs: -15, bitrateKbps: 96 },
  { id: "march_hooves", targetLufs: -15, bitrateKbps: 96 },
  { id: "coin_clink", targetLufs: -16, bitrateKbps: 80 },
  { id: "stealth_step", targetLufs: -18, bitrateKbps: 80 },
  { id: "page_turn", targetLufs: -18, bitrateKbps: 80 },
].map((s) => ({
  ...s,
  rawFile: `.audio-staging/raw/sfx/${s.id}.wav`,
  targetFile: `public/audio/sfx/${s.id}.mp3`,
}));

function parseArgs(argv) {
  const opts = { auditOnly: false, category: "all", only: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--audit-only") opts.auditOnly = true;
    else if (a === "--category" && argv[i + 1]) opts.category = argv[++i];
    else if (a === "--only" && argv[i + 1]) {
      opts.only = new Set(argv[++i].split(",").map((s) => s.trim()).filter(Boolean));
    }
  }
  return opts;
}

function ffprobeInfo(filePath) {
  const raw = execFileSync(
    "ffprobe",
    ["-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", filePath],
    { encoding: "utf8" }
  );
  const j = JSON.parse(raw);
  const stream = j.streams?.[0] || {};
  return {
    duration: Number(j.format?.duration || stream.duration || 0),
    sizeBytes: Number(j.format?.size || fs.statSync(filePath).size),
    sampleRate: Number(stream.sample_rate || 0),
    channels: Number(stream.channels || 0),
    bitRate: Number(j.format?.bit_rate || stream.bit_rate || 0),
    codec: stream.codec_name || "",
  };
}

function measureLoudnorm(filePath, targetLufs, truePeak) {
  const stderr = execFileSync(
    "ffmpeg",
    [
      "-hide_banner",
      "-i",
      filePath,
      "-af",
      `loudnorm=I=${targetLufs}:TP=${truePeak}:LRA=11:print_format=json`,
      "-f",
      "null",
      "-",
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
  );
  // ffmpeg prints loudnorm JSON to stderr; capture via child_process error or stderr
  return stderr;
}

function runFfmpegCaptureStderr(args) {
  // execFileSync returns stdout; to reliably capture stderr we merge via spawnSync or shell-free wrapper
  const res = execFileSync(
    "node",
    [
      "-e",
      `const { spawnSync } = require("node:child_process"); const r = spawnSync("ffmpeg", JSON.parse(process.argv[1]), { encoding: "utf8" }); process.stdout.write(r.stderr || ""); process.exit(r.status ?? 1);`,
      JSON.stringify(args),
    ],
    { encoding: "utf8" }
  );
  return res;
}

function probeLoudness(filePath, targetLufs = -16, truePeak = -1.5) {
  const stderr = runFfmpegCaptureStderr([
    "-hide_banner",
    "-i",
    filePath,
    "-af",
    `loudnorm=I=${targetLufs}:TP=${truePeak}:LRA=11:print_format=json`,
    "-f",
    "null",
    "-",
  ]);
  const match = stderr.match(/\{[\s\S]*"input_i"[\s\S]*?\}/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]);
  } catch {
    return null;
  }
}

function masterSeamlessLoop(rawAbs, outAbs, targetDurationSec, crossfadeSec, targetLufs, truePeak, bitrateKbps) {
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  const tmpClean = `${outAbs}.clean.wav`;
  const tmpLoop = `${outAbs}.loop.wav`;

  try {
    // 1. Trim leading silence and normalize sample rate to 48kHz stereo working WAV
    execFileSync("ffmpeg", [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-i",
      rawAbs,
      "-af",
      "silenceremove=start_periods=1:start_duration=0.02:start_threshold=-55dB,aresample=48000",
      "-ac",
      "2",
      "-c:a",
      "pcm_s24le",
      tmpClean,
    ]);

    const info = ffprobeInfo(tmpClean);
    const xf = Math.min(crossfadeSec, Math.max(1.2, info.duration * 0.12));
    // Keep body + tail overlap so acrossfade produces a seamless loop of targetDurationSec
    const desiredTotal = Math.min(info.duration, targetDurationSec + xf);
    const bodyLen = Math.max(4, desiredTotal - xf);

    // 2. Seamless loop weld: tail [bodyLen .. bodyLen+xf] equal-power crossfaded into head [0 .. xf]
    //    Resulting track begins smoothly from the welded seam and ends cleanly ready to wrap back to t=0!
    const fc = [
      `[0:a]atrim=start=0:end=${xf.toFixed(4)},asetpts=PTS-STARTPTS[head]`,
      `[0:a]atrim=start=${xf.toFixed(4)}:end=${bodyLen.toFixed(4)},asetpts=PTS-STARTPTS[mid]`,
      `[0:a]atrim=start=${bodyLen.toFixed(4)}:end=${(bodyLen + xf).toFixed(4)},asetpts=PTS-STARTPTS[tail]`,
      `[tail][head]acrossfade=d=${xf.toFixed(4)}:c1=qsin:c2=qsin[seam]`,
      `[mid][seam]concat=n=2:v=0:a=1[out]`,
    ].join(";");

    execFileSync("ffmpeg", [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-i",
      tmpClean,
      "-filter_complex",
      fc,
      "-map",
      "[out]",
      "-c:a",
      "pcm_s24le",
      tmpLoop,
    ]);

    // 3. Two-pass EBU R128 loudnorm + encode 44.1kHz stereo MP3
    const stats = probeLoudness(tmpLoop, targetLufs, truePeak);
    const loudFilter =
      stats && Number.isFinite(Number(stats.input_i))
        ? `loudnorm=I=${targetLufs}:TP=${truePeak}:LRA=11:measured_I=${stats.input_i}:measured_TP=${stats.input_tp}:measured_LRA=${stats.input_lra}:measured_thresh=${stats.input_thresh}:offset=${stats.target_offset}:linear=true:print_format=summary`
        : `loudnorm=I=${targetLufs}:TP=${truePeak}:LRA=11`;

    execFileSync("ffmpeg", [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-i",
      tmpLoop,
      "-af",
      `${loudFilter},aresample=44100`,
      "-ac",
      "2",
      "-c:a",
      "libmp3lame",
      "-b:a",
      `${bitrateKbps}k`,
      "-write_xing",
      "0",
      outAbs,
    ]);
  } finally {
    if (fs.existsSync(tmpClean)) fs.unlinkSync(tmpClean);
    if (fs.existsSync(tmpLoop)) fs.unlinkSync(tmpLoop);
  }
}

function masterOneShot(rawAbs, outAbs, maxDurationSec, fadeOutSec, targetLufs, truePeak, bitrateKbps) {
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  const tmpWav = `${outAbs}.shot.wav`;
  try {
    // Trim leading silence sharply (<10ms onset) and cap duration with natural fade-out tail
    const trimArgs = [
      "silenceremove=start_periods=1:start_duration=0.005:start_threshold=-48dB",
      `atrim=start=0:end=${maxDurationSec.toFixed(3)}`,
      "asetpts=PTS-STARTPTS",
    ];
    execFileSync("ffmpeg", [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-i",
      rawAbs,
      "-af",
      trimArgs.join(","),
      "-ac",
      "2",
      "-ar",
      "48000",
      "-c:a",
      "pcm_s24le",
      tmpWav,
    ]);

    const info = ffprobeInfo(tmpWav);
    const actualDur = Math.max(0.08, info.duration);
    const fadeStart = Math.max(0.02, actualDur - Math.min(fadeOutSec, actualDur * 0.45));
    const fadeDur = Math.max(0.015, actualDur - fadeStart);

    // Peak-safe normalization for short one-shots (loudnorm works best on >=0.4s; for ultra-short UI ticks use dynaudnorm/alimiter + volume)
    let normFilter;
    if (actualDur >= 0.45) {
      const stats = probeLoudness(tmpWav, targetLufs, truePeak);
      normFilter =
        stats && Number.isFinite(Number(stats.input_i)) && Number(stats.input_i) > -60
          ? `loudnorm=I=${targetLufs}:TP=${truePeak}:LRA=11:measured_I=${stats.input_i}:measured_TP=${stats.input_tp}:measured_LRA=${stats.input_lra}:measured_thresh=${stats.input_thresh}:offset=${stats.target_offset}:linear=true`
          : `alimiter=limit=-1.2dB:level=true`;
    } else {
      normFilter = `alimiter=limit=-1.5dB:level=false`;
    }

    const af = `afade=t=in:st=0:d=0.004,afade=t=out:st=${fadeStart.toFixed(4)}:d=${fadeDur.toFixed(4)},${normFilter},aresample=44100`;
    execFileSync("ffmpeg", [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-i",
      tmpWav,
      "-af",
      af,
      "-ac",
      "2",
      "-c:a",
      "libmp3lame",
      "-b:a",
      `${bitrateKbps}k`,
      "-write_xing",
      "0",
      outAbs,
    ]);
  } finally {
    if (fs.existsSync(tmpWav)) fs.unlinkSync(tmpWav);
  }
}

function auditAll(cfg) {
  const rows = [];
  const allTargets = [
    ...cfg.bgm.map((b) => ({ group: "bgm", id: b.id, targetFile: b.targetFile, targetLufs: b.targetLufs })),
    ...AMBIENCE_SPECS.map((a) => ({ group: "ambience", id: a.id, targetFile: a.targetFile, targetLufs: -26 })),
    ...cfg.stingers.map((s) => ({ group: "stinger", id: s.id, targetFile: s.targetFile, targetLufs: s.targetLufs })),
    ...FOLEY_SPECS.map((f) => ({ group: "foley", id: f.id, targetFile: f.targetFile, targetLufs: f.targetLufs })),
  ];

  let totalBytes = 0;
  let errors = 0;
  for (const item of allTargets) {
    const abs = path.resolve(ROOT, item.targetFile);
    if (!fs.existsSync(abs)) {
      console.error(`[MISSING] ${item.group}/${item.id} -> ${item.targetFile}`);
      errors++;
      continue;
    }
    const bytes = fs.readFileSync(abs);
    const hasId3 = bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33;
    const hasSync = bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0;
    const info = ffprobeInfo(abs);
    const loud = info.duration >= 0.45 ? probeLoudness(abs, item.targetLufs, -1.0) : null;
    totalBytes += bytes.byteLength;
    const ok = (hasId3 || hasSync) && info.duration > 0.05 && info.codec === "mp3";
    if (!ok) errors++;
    rows.push({
      group: item.group,
      id: item.id,
      dur: `${info.duration.toFixed(1)}s`,
      kb: `${(bytes.byteLength / 1024).toFixed(0)}KB`,
      kbps: `${Math.round(info.bitRate / 1000)}k`,
      lufs: loud?.input_i ? `${Number(loud.input_i).toFixed(1)}` : "short",
      tp: loud?.input_tp ? `${Number(loud.input_tp).toFixed(1)}` : "-",
      ok: ok ? "OK" : "FAIL",
    });
  }

  console.table(rows);
  const totalMb = (totalBytes / (1024 * 1024)).toFixed(2);
  console.log(`Total audio assets: ${rows.length}/${allTargets.length} | Total size: ${totalMb} MB | Errors: ${errors}`);
  if (errors > 0) process.exit(1);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const cfg = JSON.parse(fs.readFileSync(PROMPTS_PATH, "utf8"));

  if (opts.auditOnly) {
    auditAll(cfg);
    return;
  }

  if (opts.category === "all" || opts.category === "bgm") {
    for (const item of cfg.bgm) {
      if (opts.only && !opts.only.has(item.id)) continue;
      const rawAbs = path.resolve(ROOT, item.rawFile);
      const outAbs = path.resolve(ROOT, item.targetFile);
      if (!fs.existsSync(rawAbs)) {
        console.warn(`[WARN] Raw BGM missing, skipping: ${item.rawFile}`);
        continue;
      }
      console.log(`[MASTER BGM] ${item.id} -> ${item.targetFile} (${item.targetDurationSec}s loop @ ${item.bitrateKbps}k, ${item.targetLufs} LUFS)`);
      masterSeamlessLoop(
        rawAbs,
        outAbs,
        item.targetDurationSec,
        item.crossfadeSec,
        item.targetLufs,
        item.truePeak,
        item.bitrateKbps
      );
    }
  }

  if (opts.category === "all" || opts.category === "ambience") {
    for (const item of AMBIENCE_SPECS) {
      if (opts.only && !opts.only.has(item.id)) continue;
      const rawAbs = path.resolve(ROOT, item.rawFile);
      const outAbs = path.resolve(ROOT, item.targetFile);
      if (!fs.existsSync(rawAbs)) {
        console.warn(`[WARN] Raw Ambience missing, skipping: ${item.rawFile}`);
        continue;
      }
      console.log(`[MASTER AMB] ${item.id} -> ${item.targetFile} (30s loop @ 64k, -26 LUFS)`);
      masterSeamlessLoop(rawAbs, outAbs, 30, 3.0, -26, -3.0, 64);
    }
  }

  if (opts.category === "all" || opts.category === "stingers") {
    for (const item of cfg.stingers) {
      if (opts.only && !opts.only.has(item.id)) continue;
      const rawAbs = path.resolve(ROOT, item.rawFile);
      const outAbs = path.resolve(ROOT, item.targetFile);
      if (!fs.existsSync(rawAbs)) {
        console.warn(`[WARN] Raw Stinger missing, skipping: ${item.rawFile}`);
        continue;
      }
      console.log(`[MASTER STINGER] ${item.id} -> ${item.targetFile} (<= ${item.maxDurationSec}s @ ${item.bitrateKbps}k)`);
      masterOneShot(
        rawAbs,
        outAbs,
        item.maxDurationSec,
        item.fadeOutSec,
        item.targetLufs,
        -1.0,
        item.bitrateKbps
      );
    }
  }

  if (opts.category === "all" || opts.category === "foley") {
    for (const item of FOLEY_SPECS) {
      if (opts.only && !opts.only.has(item.id)) continue;
      const rawAbs = path.resolve(ROOT, item.rawFile);
      const outAbs = path.resolve(ROOT, item.targetFile);
      if (!fs.existsSync(rawAbs)) {
        console.warn(`[WARN] Raw Foley missing, skipping: ${item.rawFile}`);
        continue;
      }
      console.log(`[MASTER FOLEY] ${item.id} -> ${item.targetFile}`);
      masterOneShot(rawAbs, outAbs, 1.4, 0.08, item.targetLufs, -1.2, item.bitrateKbps);
    }
  }

  console.log("Mastering run finished.");
}

main();
