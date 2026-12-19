import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AudioAssetLoader } from "../../src/audio/audioAssetLoader";
import {
  composeAdaptiveStep,
  describeActiveScore,
  resolveModalMode,
  type AdaptiveAudioContext,
  type AudioScene,
  type AudioSeason,
} from "../../src/audio/modalComposer";
import {
  ALL_CUE_NAMES,
  AMBIENCE_CATALOG,
  BGM_CATALOG,
  clearCueTelemetry,
  getCueTelemetry,
  loadPersistedVolumes,
  PENTATONIC_BASE_HZ,
  pentatonicSynth,
  playCue,
  renderCueOffline,
  resolveAmbienceForContext,
  resolveAudioAssetUrl,
  resolveTitleThemeUrl,
  SFX_CATALOG,
  TITLE_THEME_ASSET_PATH,
} from "../../src/audio/pentatonicSynth";
import { i18nResources, SUPPORTED_LOCALES } from "../../src/i18n/core";

function isHuangzhongPentatonicFreq(freq: number): boolean {
  for (const base of Object.values(PENTATONIC_BASE_HZ)) {
    for (const oct of [0.25, 0.5, 1, 2, 4, 8]) {
      const target = base * oct;
      if (Math.abs(freq - target) / target <= 0.015) {
        return true;
      }
    }
  }
  return false;
}

function assertValidMp3Header(fileAbs: string, minBytes: number): void {
  expect(fs.existsSync(fileAbs), `Expected ${fileAbs} to exist`).toBe(true);
  const bytes = fs.readFileSync(fileAbs);
  expect(bytes.byteLength, `${fileAbs} size`).toBeGreaterThan(minBytes);
  const hasId3 = bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33;
  const hasMpegSync = bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0;
  expect(hasId3 || hasMpegSync, `${fileAbs} should have valid ID3 or MPEG sync header`).toBe(true);
}

describe("Song-Dynasty Eight-Tone Adaptive Music Director & Three-Bus Audio Engine", () => {
  it("maps the four seasons to authentic same-gong pentatonic modes without chromatic semitone key-clash", () => {
    expect(resolveModalMode({ scene: "map", season: "spring" })).toBe("jue");
    expect(resolveModalMode({ scene: "map", season: "summer" })).toBe("zhi");
    expect(resolveModalMode({ scene: "map", season: "autumn" })).toBe("shang");
    expect(resolveModalMode({ scene: "map", season: "winter" })).toBe("yu");

    const seasons: AudioSeason[] = ["spring", "summer", "autumn", "winter"];
    for (const season of seasons) {
      for (let step = 0; step < 32; step++) {
        const plan = composeAdaptiveStep(step, { scene: "map", season });
        const downbeatVoices = plan.voices.filter((v) => v.offsetSec < 0.05);
        for (const v of downbeatVoices) {
          expect(
            isHuangzhongPentatonicFreq(v.freq),
            `Season ${season} step ${step} voice ${v.instrument} (${v.freq}Hz) must stay in C-Gong system`
          ).toBe(true);
        }
      }
    }
  });

  it("generates deterministic 32-step Qi-Cheng-Zhuan-He phrasing with multi-cycle motific variation", () => {
    const ctx: AdaptiveAudioContext = {
      scene: "battle",
      season: "autumn",
      intensity: 0.55,
    };

    const cycle0 = Array.from({ length: 32 }, (_, i) => composeAdaptiveStep(i, ctx));
    const cycle0Repeat = Array.from({ length: 32 }, (_, i) => composeAdaptiveStep(i, ctx));
    const cycle1 = Array.from({ length: 32 }, (_, i) => composeAdaptiveStep(32 + i, ctx));

    expect(cycle0).toEqual(cycle0Repeat);

    const cycleDurationSec = cycle0.reduce((acc, s) => acc + s.advanceSec, 0);
    expect(cycleDurationSec).toBeGreaterThan(14);

    const c0LeadSignature = cycle0.map((s) => s.voices[0]?.freq ?? 0).join(",");
    const c1LeadSignature = cycle1.map((s) => s.voices[0]?.freq ?? 0).join(",");
    expect(c1LeadSignature).not.toBe(c0LeadSignature);
  });

  it("adapts instrumentation, tempo, and vertical percussion layers across regions, dusk, duel momentum, and siege crisis", () => {
    const steppeStep = composeAdaptiveStep(0, {
      scene: "map",
      season: "autumn",
      climateZone: "cold_steppe",
    });
    expect(steppeStep.percussion.some((p) => p.kind === "war_drum")).toBe(true);

    const cityDay = composeAdaptiveStep(2, {
      scene: "city",
      locationType: "city",
      isDusk: false,
    });
    const cityDusk = composeAdaptiveStep(2, {
      scene: "city",
      locationType: "city",
      isDusk: true,
    });
    expect(cityDusk.mode).toBe("yu");
    expect(cityDusk.advanceSec).toBeGreaterThan(cityDay.advanceSec);

    let calmDuelHits = 0;
    let fierceDuelHits = 0;
    for (let i = 0; i < 16; i++) {
      calmDuelHits += composeAdaptiveStep(i, { scene: "duel", intensity: 0.25 }).percussion.length;
      fierceDuelHits += composeAdaptiveStep(i, { scene: "duel", intensity: 0.9 }).percussion.length;
    }
    expect(fierceDuelHits).toBeGreaterThan(calmDuelHits);

    let calmBattleHits = 0;
    let crisisBattleHits = 0;
    for (let i = 0; i < 16; i++) {
      calmBattleHits += composeAdaptiveStep(i, { scene: "battle", intensity: 0.3 }).percussion.length;
      crisisBattleHits += composeAdaptiveStep(i, { scene: "battle", intensity: 0.85 }).percussion.length;
    }
    expect(crisisBattleHits).toBeGreaterThan(calmBattleHits);
  });

  it("maps all 18 BGM anthology tracks and localized score descriptors across all 4 locales", () => {
    expect(BGM_CATALOG.length).toBe(18);
    const contexts: AdaptiveAudioContext[] = [
      { scene: "title" },
      { scene: "map", season: "spring", climateZone: "temperate_plain" },
      { scene: "map", season: "summer", climateZone: "subtropical_river" },
      { scene: "map", season: "autumn", climateZone: "cold_steppe" },
      { scene: "map", season: "winter", climateZone: "mountain_basin" },
      { scene: "city", locationType: "city", isDusk: false },
      { scene: "city", locationType: "sect", isDusk: false },
      { scene: "city", locationType: "port", isDusk: false },
      { scene: "city", locationType: "stronghold", isDusk: false },
      { scene: "city", locationType: "city", isDusk: true },
      { scene: "duel", intensity: 0.8 },
      { scene: "battle", intensity: 0.75 },
      { scene: "rhetoric", intensity: 0.6 },
      { scene: "inheritance" },
      { scene: "endgame", track: "court" },
      { scene: "endgame", track: "sect" },
      { scene: "endgame", track: "merchant" },
      { scene: "endgame", track: "outlaw" },
    ];

    for (const c of contexts) {
      const desc = describeActiveScore(c);
      const [pieceGroup, pieceName] = desc.pieceKey.split(".") as ["piece", string];
      const [ensGroup, ensName] = desc.ensembleKey.split(".") as ["ensemble", string];

      for (const locale of SUPPORTED_LOCALES) {
        const scoreDict = (
          i18nResources[locale].map as {
            settings: {
              score: Record<string, unknown> & {
                piece: Record<string, string>;
                ensemble: Record<string, string>;
              };
            };
          }
        ).settings.score;

        expect(scoreDict[`mode_${desc.mode}`], `${locale} mode_${desc.mode}`).toBeTruthy();
        expect(scoreDict[pieceGroup]?.[pieceName], `${locale} ${desc.pieceKey}`).toBeTruthy();
        expect(scoreDict[ensGroup]?.[ensName], `${locale} ${desc.ensembleKey}`).toBeTruthy();
      }
    }

    // Every Sound Room catalog entry has localized title, mode, ensemble, and chapter in all 4 locales
    for (const track of BGM_CATALOG) {
      const [, pieceName] = track.pieceKey.split(".") as ["piece", string];
      for (const locale of SUPPORTED_LOCALES) {
        const mapDict = i18nResources[locale].map as {
          settings: { score: { piece: Record<string, string> } };
          jukebox: Record<string, string>;
        };
        expect(mapDict.settings.score.piece[pieceName], `${locale} ${track.pieceKey}`).toBeTruthy();
        expect(mapDict.jukebox[`chapter_${track.chapter}`], `${locale} chapter_${track.chapter}`).toBeTruthy();
      }
    }
  });

  it("maps 7 distinct Ambience soundscapes with separate battle_field and duel_arena loops", () => {
    expect(AMBIENCE_CATALOG.length).toBe(7);
    expect(resolveAmbienceForContext({ scene: "title" })).toBeNull();
    expect(resolveAmbienceForContext({ scene: "endgame", track: "court" })).toBeNull();
    expect(resolveAmbienceForContext({ scene: "battle" })).toBe("battle_field");
    expect(resolveAmbienceForContext({ scene: "duel" })).toBe("duel_arena");
    expect(resolveAmbienceForContext({ scene: "map", season: "autumn", climateZone: "cold_steppe" })).toBe("steppe_wind");
    expect(resolveAmbienceForContext({ scene: "map", season: "spring", climateZone: "subtropical_river" })).toBe("jiangnan_rain");
    expect(resolveAmbienceForContext({ scene: "city", locationType: "sect", isDusk: false })).toBe("mountain_pines");
    expect(resolveAmbienceForContext({ scene: "city", locationType: "port", isDusk: false })).toBe("city_bustle");
    expect(resolveAmbienceForContext({ scene: "city", locationType: "city", isDusk: true })).toBe("dusk_night");

    for (const amb of AMBIENCE_CATALOG) {
      assertValidMp3Header(path.resolve(process.cwd(), "public", amb.assetPath), 50_000);
    }
  });

  it("renders all 28 pentatonic cues cleanly with valid amplitude, pentatonic pitch match, and telemetry", async () => {
    expect(ALL_CUE_NAMES.length).toBe(28);
    clearCueTelemetry();
    const scenes: AudioScene[] = [
      "title",
      "map",
      "city",
      "duel",
      "battle",
      "rhetoric",
      "inheritance",
      "endgame",
    ];
    for (const s of scenes) {
      pentatonicSynth.setAdaptiveContext({ scene: s, season: "spring" });
      expect(pentatonicSynth.getScene()).toBe(s);
    }

    for (const cue of ALL_CUE_NAMES) {
      playCue(cue);
      const rendered = await renderCueOffline(cue, 0.55);
      expect(rendered.pentatonicMatch, `${cue} pentatonicMatch`).toBe(true);
      expect(rendered.peakAmplitude, `${cue} min peak`).toBeGreaterThan(0.01);
      expect(rendered.peakAmplitude, `${cue} max peak headroom`).toBeLessThan(1.5);
    }

    expect(getCueTelemetry().length).toBe(ALL_CUE_NAMES.length);
  });

  it("enforces AudioAssetLoader bounded BGM LRU cache, pinned protection, and in-flight deduplication", async () => {
    let fetchCalls = 0;
    const loader = new AudioAssetLoader({
      maxBgmEntries: 3,
      fetcher: async () => {
        fetchCalls += 1;
        return new ArrayBuffer(16);
      },
    });
    const fakeCtx = {
      decodeAudioData: async () => ({ duration: 75 } as AudioBuffer),
    } as unknown as BaseAudioContext;

    // Concurrent calls for same URL deduplicate to 1 fetch
    const [a1, a2] = await Promise.all([
      loader.load(fakeCtx, "bgm", "audio/bgm/a.mp3"),
      loader.load(fakeCtx, "bgm", "audio/bgm/a.mp3"),
    ]);
    expect(a1).toBeTruthy();
    expect(a2).toBe(a1);
    expect(fetchCalls).toBe(1);

    // Pin a.mp3, load b, c, d -> b.mp3 should be evicted while pinned a.mp3 survives
    loader.pin("audio/bgm/a.mp3");
    await loader.load(fakeCtx, "bgm", "audio/bgm/b.mp3");
    await loader.load(fakeCtx, "bgm", "audio/bgm/c.mp3");
    await loader.load(fakeCtx, "bgm", "audio/bgm/d.mp3");

    const keys = loader.getBgmCacheKeys();
    expect(keys.length).toBe(3);
    expect(keys).toContain("audio/bgm/a.mp3");
    expect(keys).not.toContain("audio/bgm/b.mp3");
  });

  it("migrates v1 persisted volumes cleanly to v2 three-bus storage and drives Sound Room Jukebox state", () => {
    const v1Store = {
      getItem: (k: string) =>
        k === "ironreign_audio_volumes_v1" ? JSON.stringify({ music: 0.42, sfx: 0.77 }) : null,
    };
    expect(loadPersistedVolumes(v1Store)).toEqual({ music: 0.42, ambience: 0.55, sfx: 0.77 });

    const v2Store = {
      getItem: (k: string) =>
        k === "ironreign_audio_volumes_v2"
          ? JSON.stringify({ music: 0.5, ambience: 0.3, sfx: 0.9 })
          : null,
    };
    expect(loadPersistedVolumes(v2Store)).toEqual({ music: 0.5, ambience: 0.3, sfx: 0.9 });

    // Sound Room Jukebox enter/navigate/loop/exit lifecycle in headless Node
    pentatonicSynth.setAdaptiveContext({ scene: "map", season: "autumn" });
    const entered = pentatonicSynth.enterJukeboxMode("duel");
    expect(entered.active).toBe(true);
    expect(entered.trackId).toBe("duel");
    expect(entered.loopMode).toBe("list");

    pentatonicSynth.setJukeboxLoopMode("single");
    expect(pentatonicSynth.getJukeboxState().loopMode).toBe("single");
    pentatonicSynth.setJukeboxLoopMode("list");
    expect(pentatonicSynth.getJukeboxState().loopMode).toBe("list");

    pentatonicSynth.nextJukeboxTrack();
    expect(pentatonicSynth.getJukeboxState().trackId).toBe("battle");

    pentatonicSynth.prevJukeboxTrack();
    expect(pentatonicSynth.getJukeboxState().trackId).toBe("duel");

    pentatonicSynth.pauseJukebox();
    expect(pentatonicSynth.getJukeboxState().paused).toBe(true);

    pentatonicSynth.exitJukeboxMode();
    expect(pentatonicSynth.getJukeboxState().active).toBe(false);
    expect(pentatonicSynth.getActiveScoreDescriptor().pieceKey).toBe("piece.map_autumn");
  });

  it("ships all 18 mastered BGM tracks, 7 ambience loops, and 28 SFX/stingers with valid MP3 headers", () => {
    expect(TITLE_THEME_ASSET_PATH).toBe("audio/title_theme.mp3");
    expect(resolveTitleThemeUrl("/")).toBe("/audio/title_theme.mp3");
    expect(resolveTitleThemeUrl("/ironreign/")).toBe("/ironreign/audio/title_theme.mp3");
    expect(resolveTitleThemeUrl("./")).toBe("./audio/title_theme.mp3");
    expect(resolveAudioAssetUrl("audio/ambience/duel_arena.mp3", "/ironreign/")).toBe(
      "/ironreign/audio/ambience/duel_arena.mp3"
    );

    // All 18 Lyria-4 BGM tracks
    for (const track of BGM_CATALOG) {
      assertValidMp3Header(path.resolve(process.cwd(), "public", track.assetPath), 300_000);
    }

    // All 7 Ambience soundscape beds (including separate battle_field & duel_arena)
    for (const amb of AMBIENCE_CATALOG) {
      assertValidMp3Header(path.resolve(process.cwd(), "public", amb.assetPath), 50_000);
    }

    // All 28 SFX & Stinger MP3s
    for (const cueName of ALL_CUE_NAMES) {
      assertValidMp3Header(
        path.resolve(process.cwd(), "public", SFX_CATALOG[cueName].assetPath),
        1_200
      );
    }

    pentatonicSynth.setAdaptiveContext({ scene: "title", season: "spring" });
    pentatonicSynth.startAmbient();
    expect(pentatonicSynth.isTitleThemeActive()).toBe(false);
    pentatonicSynth.setAdaptiveContext({ scene: "map", season: "spring" });
    pentatonicSynth.stopAmbient();
  });

  it("forbids any automated test or CI workflow from invoking external Gemini audio generation CLI or endpoints", () => {
    const forbiddenTokens = [
      ["gemini", "-api"].join(""),
      ["generate", "_lyria4"].join(""),
      ["generativelanguage", ".googleapis.com"].join(""),
    ];
    const scanDirs = [
      path.resolve(process.cwd(), "tests"),
      path.resolve(process.cwd(), ".github", "workflows"),
    ];
    const violations: string[] = [];

    const walk = (dir: string) => {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (/\.(ts|tsx|js|mjs|yml|yaml)$/.test(entry.name)) {
          const content = fs.readFileSync(full, "utf8");
          for (const tok of forbiddenTokens) {
            if (content.includes(tok)) {
              violations.push(`${path.relative(process.cwd(), full)} contains "${tok}"`);
            }
          }
        }
      }
    };

    for (const dir of scanDirs) walk(dir);
    expect(violations, `Automated test/CI must never invoke external Gemini API:\n${violations.join("\n")}`).toEqual([]);
  });
});
