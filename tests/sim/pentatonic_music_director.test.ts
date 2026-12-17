import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  composeAdaptiveStep,
  describeActiveScore,
  resolveModalMode,
  type AdaptiveAudioContext,
  type AudioScene,
  type AudioSeason,
} from "../../src/audio/modalComposer";
import {
  clearCueTelemetry,
  getCueTelemetry,
  PENTATONIC_BASE_HZ,
  pentatonicSynth,
  playCue,
  renderCueOffline,
  resolveTitleThemeUrl,
  TITLE_THEME_ASSET_PATH,
  type CueName,
} from "../../src/audio/pentatonicSynth";
import { i18nResources, SUPPORTED_LOCALES } from "../../src/i18n/core";

const ALL_CUES: ReadonlyArray<CueName> = [
  "seal_stamp",
  "wood_clack",
  "bamboo_tick",
  "abacus",
  "wine_cup",
  "blade_clash",
  "war_drum",
  "alert",
  "paper_unfurl",
  "brush_stroke",
  "guqin_pluck",
  "gong_victory",
  "xiao_defeat",
  "fire_ignite",
  "night_watch",
  "requiem_bell",
  "season_spring",
  "season_summer",
  "season_autumn",
  "season_winter",
];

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

describe("Song-Dynasty Eight-Tone Adaptive Music Director", () => {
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

    // 100% deterministic for identical step & context
    expect(cycle0).toEqual(cycle0Repeat);

    // Cycle duration far exceeds the old 5.05s toy loop
    const cycleDurationSec = cycle0.reduce((acc, s) => acc + s.advanceSec, 0);
    expect(cycleDurationSec).toBeGreaterThan(14);

    // Subsequent cycle introduces organic motific variation while keeping modal tonic cadence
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

    // Duel vertical escalation with San9 momentum intensity
    let calmDuelHits = 0;
    let fierceDuelHits = 0;
    for (let i = 0; i < 16; i++) {
      calmDuelHits += composeAdaptiveStep(i, { scene: "duel", intensity: 0.25 }).percussion.length;
      fierceDuelHits += composeAdaptiveStep(i, { scene: "duel", intensity: 0.9 }).percussion.length;
    }
    expect(fierceDuelHits).toBeGreaterThan(calmDuelHits);

    // Battle vertical escalation on gate breach / low morale crisis
    let calmBattleHits = 0;
    let crisisBattleHits = 0;
    for (let i = 0; i < 16; i++) {
      calmBattleHits += composeAdaptiveStep(i, { scene: "battle", intensity: 0.3 }).percussion.length;
      crisisBattleHits += composeAdaptiveStep(i, { scene: "battle", intensity: 0.85 }).percussion.length;
    }
    expect(crisisBattleHits).toBeGreaterThan(calmBattleHits);
  });

  it("resolves localized score descriptors across all scenes, tracks, and 4 supported locales", () => {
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
  });

  it("renders all 20 pentatonic cues cleanly with valid amplitude, pentatonic pitch match, and telemetry", async () => {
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

    for (const cue of ALL_CUES) {
      playCue(cue);
      const rendered = await renderCueOffline(cue, 0.55);
      expect(rendered.pentatonicMatch, `${cue} pentatonicMatch`).toBe(true);
      expect(rendered.peakAmplitude, `${cue} min peak`).toBeGreaterThan(0.01);
      expect(rendered.peakAmplitude, `${cue} max peak headroom`).toBeLessThan(1.5);
    }

    expect(getCueTelemetry().length).toBe(ALL_CUES.length);
  });

  it("ships the Lyria-4 title theme MP3 asset and resolves URLs cleanly across base paths", () => {
    expect(TITLE_THEME_ASSET_PATH).toBe("audio/title_theme.mp3");
    expect(resolveTitleThemeUrl("/")).toBe("/audio/title_theme.mp3");
    expect(resolveTitleThemeUrl("/ironreign/")).toBe("/ironreign/audio/title_theme.mp3");
    expect(resolveTitleThemeUrl("./")).toBe("./audio/title_theme.mp3");

    const assetAbs = path.resolve(process.cwd(), "public", TITLE_THEME_ASSET_PATH);
    expect(fs.existsSync(assetAbs), `Expected ${assetAbs} to exist`).toBe(true);
    const bytes = fs.readFileSync(assetAbs);
    expect(bytes.byteLength).toBeGreaterThan(500_000);
    // Valid MP3 file either begins with ID3 tag ("ID3") or MPEG frame sync (0xFF 0xE0+)
    const hasId3 = bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33;
    const hasMpegSync = bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0;
    expect(hasId3 || hasMpegSync, "title_theme.mp3 should have valid ID3 or MPEG sync header").toBe(
      true
    );

    // Safe lifecycle in headless Node (no WebAudio window): startAmbient/scene switch/stopAmbient never throw
    pentatonicSynth.setAdaptiveContext({ scene: "title", season: "spring" });
    pentatonicSynth.startAmbient();
    expect(pentatonicSynth.isTitleThemeActive()).toBe(false);
    pentatonicSynth.setAdaptiveContext({ scene: "map", season: "spring" });
    pentatonicSynth.stopAmbient();
  });
});
