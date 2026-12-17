import { describe, expect, it, vi } from "vitest";
import {
  ALL_PORTRAIT_KEYS,
  getCachedArtImage,
  isOutfitAllowedForGender,
  normalizeOutfitForGender,
  onArtAssetLoaded,
  PORTRAIT_GENDER,
  PORTRAIT_OUTFIT_STYLE,
  resetArtAssetCacheForTest,
  resolvePortraitArtKey,
} from "../../src/ink/artAssets";
import type { Character, TrackId } from "../../src/sim/types";

function makeCustomChar(
  gender: "male" | "female",
  outfitStyle: string,
  track: TrackId,
  age = 24
): Character {
  return {
    id: "custom_preview",
    name: "顾长风",
    gender,
    age,
    track,
    factionId: null,
    locationId: "loc_taihu",
    stats: { martial: 78, command: 70, intellect: 74, politics: 66, charm: 76 },
    arts: { martial: 3, strategy: 2, commerce: 2, governance: 2, rhetoric: 2, stealth: 2 },
    portraitGene: {
      faceShape: 1,
      browStyle: 2,
      eyeStyle: 1,
      noseStyle: 1,
      mouthStyle: 1,
      hairStyle: 1,
      beardStyle: 0,
      skinTone: 0,
      hairColor: 0,
      outfitStyle,
    },
  } as unknown as Character;
}

describe("Portrait ↔ Outfit Style (衣冠形制) 1-to-1 Visual Alignment", () => {
  it("maps every male outfitStyle to its exact matching portrait regardless of track", () => {
    const expected: Record<string, string> = {
      sect_robe: "lu_canghai",
      wandering_swordsman: "shen_qingqiu",
      court_official: "xiao_jingxuan",
      general_armor: "yue_yunfei",
      merchant_silk: "shen_wanjin",
      outlaw_leader: "tuoba_xiong",
      shadow_assassin: "shadow_blade",
    };

    const tracks: TrackId[] = ["sect", "court", "merchant", "outlaw"];
    for (const track of tracks) {
      for (const [outfit, artKey] of Object.entries(expected)) {
        const resolved = resolvePortraitArtKey(makeCustomChar("male", outfit, track, 24));
        expect(resolved, `male track=${track} outfit=${outfit}`).toBe(artKey);
      }
    }

    // Veteran general armor (age >= 45) resolves to han_tieyi (still heavy armor)
    expect(resolvePortraitArtKey(makeCustomChar("male", "general_armor", "sect", 48))).toBe(
      "han_tieyi"
    );
  });

  it("maps every female-allowed outfitStyle to its exact matching portrait regardless of track", () => {
    const expected: Record<string, string> = {
      sect_robe: "su_wanchun",
      general_armor: "han_shuang",
      merchant_silk: "gu_yunxi",
    };

    const tracks: TrackId[] = ["sect", "court", "merchant", "outlaw"];
    for (const track of tracks) {
      for (const [outfit, artKey] of Object.entries(expected)) {
        expect(isOutfitAllowedForGender(outfit, "female")).toBe(true);
        const resolved = resolvePortraitArtKey(makeCustomChar("female", outfit, track, 24));
        expect(resolved, `female track=${track} outfit=${outfit}`).toBe(artKey);
      }
    }

    // Male-only outfits are filtered out for female characters and cleanly normalized
    for (const maleOnly of ["wandering_swordsman", "court_official", "outlaw_leader", "shadow_assassin"]) {
      expect(isOutfitAllowedForGender(maleOnly, "female")).toBe(false);
      const normalized = normalizeOutfitForGender(maleOnly, "female");
      expect(isOutfitAllowedForGender(normalized, "female")).toBe(true);
    }
  });

  it("keeps PORTRAIT_OUTFIT_STYLE consistent with every portrait's gender and art", () => {
    for (const key of ALL_PORTRAIT_KEYS) {
      const gender = PORTRAIT_GENDER[key];
      const outfit = PORTRAIT_OUTFIT_STYLE[key];
      expect(outfit, `PORTRAIT_OUTFIT_STYLE[${key}]`).toBeTruthy();
      expect(isOutfitAllowedForGender(outfit, gender)).toBe(true);
    }
  });

  it("safely resolves partial SaveLoadModal preview objects without stats or arts", () => {
    const partial = {
      id: "slot_1",
      name: "顾长风",
      gender: "male",
      track: "sect",
      age: 25,
      portraitGene: { outfitStyle: "court_official" },
    } as unknown as Character;
    expect(resolvePortraitArtKey(partial)).toBe("xiao_jingxuan");
  });

  it("automatically retries transiently failed art/portrait images with backoff instead of permanently poisoning cache", async () => {
    vi.useFakeTimers();
    const origImage = globalThis.Image;
    const created: Array<{
      src: string;
      complete: boolean;
      naturalWidth: number;
      decoding: string;
      onload: (() => void) | null;
      onerror: (() => void) | null;
      decode: () => Promise<void>;
    }> = [];

    class FakeImage {
      src = "";
      complete = false;
      naturalWidth = 0;
      decoding = "";
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      decode = () => Promise.resolve();
      constructor() {
        created.push(this);
      }
    }

    (globalThis as unknown as { Image: typeof FakeImage }).Image = FakeImage;
    resetArtAssetCacheForTest();

    const loadedPaths: string[] = [];
    const unsub = onArtAssetLoaded((relPath) => loadedPaths.push(relPath));
    try {
      // First attempt fails transiently (e.g. CDN/connection blip)
      expect(getCachedArtImage("portraits/lu_canghai.jpg")).toBeNull();
      expect(created.length).toBe(1);
      expect(created[0]!.src).toBe("/art/portraits/lu_canghai.jpg");
      created[0]!.complete = true;
      created[0]!.naturalWidth = 0;
      created[0]!.onerror?.();

      // Advance past first retry backoff (1200ms) -> cache-busted retry fires automatically
      vi.advanceTimersByTime(1300);
      expect(created.length).toBe(2);
      expect(created[1]!.src).toBe("/art/portraits/lu_canghai.jpg?r=1");

      // Second attempt succeeds and decodes
      created[1]!.complete = true;
      created[1]!.naturalWidth = 512;
      created[1]!.onload?.();
      await Promise.resolve();
      await Promise.resolve();

      expect(loadedPaths).toEqual(["portraits/lu_canghai.jpg"]);
      const recovered = getCachedArtImage("portraits/lu_canghai.jpg");
      expect(recovered).toBe(created[1]);
    } finally {
      unsub();
      resetArtAssetCacheForTest();
      (globalThis as unknown as { Image: typeof Image | undefined }).Image = origImage;
      vi.useRealTimers();
    }
  });
});
