import React, { useEffect, useMemo, useRef, useState } from "react";
import { pentatonicSynth, playCue } from "../../audio/pentatonicSynth";
import {
  composeFullName,
  getAppLanguage,
  LOCALE_AUTONYMS,
  normalizeLocale,
  setAppLanguage,
  SUPPORTED_LOCALES,
  useTranslation,
} from "../../i18n";
import {
  ALL_PORTRAIT_KEYS,
  artAssetUrl,
  getSceneArtUrl,
  isAccessoryAllowedForGender,
  PORTRAIT_GENDER,
  resolvePortraitArtKey,
} from "../../ink/artAssets";
import { platformBridge, type PackSourceInfo } from "../../platform/bridge";
import { validateCustomCharacterInput } from "../../sim/interpreter/schema";
import type {
  Character,
  CharacterArts,
  CharacterStats,
  CustomCharacterInput,
  PackBundle,
  PortraitGene,
  TrackId,
} from "../../sim/types";
import { APP_VERSION } from "../../version";
import { InkSelect } from "./InkSelect";
import { PortraitCanvas } from "./PortraitCanvas";
import { SealStampButton } from "./SealStampButton";

export interface TitleWorkshopProps {
  packs: PackSourceInfo[];
  selectedPackId: string;
  bundle: PackBundle | null;
  customCharacters: CustomCharacterInput[];
  loadingPack: boolean;
  packError: string | null;
  onSelectPack: (packId: string) => void;
  onRefreshPacks: () => Promise<void>;
  onSaveCustomCharacters: (packId: string, list: CustomCharacterInput[]) => Promise<void>;
  onOpenSaveLoad: () => void;
  onOpenChangelog: () => void;
  onOpenCredits: () => void;
  onStartCampaign: (opts: {
    scenarioId: string;
    seed: number;
    playerCharId: string;
    customCharacters: CustomCharacterInput[];
  }) => void;
}

const TRACK_COLORS: Record<TrackId, string> = {
  sect: "#8cc4df",
  court: "#f08575",
  merchant: "#f2cf84",
  outlaw: "#9fd6b0",
};

const OUTFIT_VALUES = [
  "sect_robe",
  "wandering_swordsman",
  "court_official",
  "general_armor",
  "merchant_silk",
  "outlaw_leader",
  "shadow_assassin",
] as const;

const ACCESSORY_KEYS: Array<{ value: string; key: string }> = [
  { value: "", key: "none" },
  { value: "jade_pendant", key: "jade_pendant" },
  { value: "gold_hairpin", key: "gold_hairpin" },
  { value: "scar_eyepatch", key: "scar_eyepatch" },
  { value: "iron_mask", key: "iron_mask" },
];

function previewCustomAsCharacter(
  input: CustomCharacterInput,
  defaults: { name: string; bio: string; title: string }
): Character {
  return {
    id: input.id ?? "custom_preview",
    name: input.name || defaults.name,
    ...(input.surname?.trim() ? { surname: input.surname.trim() } : {}),
    courtesyName: input.courtesyName,
    gender: input.gender,
    age: input.age,
    alive: true,
    isCore: true,
    bio: input.bio || defaults.bio,
    stats: input.stats,
    arts: input.arts,
    personality: input.personality,
    track: input.track,
    orgId: input.orgId ?? null,
    rank: input.rank ?? 0,
    title: defaults.title,
    concurrentTitles: [],
    locationId: input.locationId,
    wealth: input.wealth ?? 500,
    fame: 100,
    infamy: 0,
    health: 100,
    maxHealth: 100,
    affinityToPlayer: 0,
    traits: input.traits ?? [],
    martialCards: [],
    innerArts: [],
    treasures: [],
    portraitGene: input.portraitGene,
  };
}

/**
 * Lightweight drifting golden ink-embers & mist animation for the atmospheric title landing screen.
 */
const LandingParticlesCanvas: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let rafId = 0;

    interface Ember {
      x: number;
      y: number;
      r: number;
      vx: number;
      vy: number;
      alpha: number;
      phase: number;
      kind: "ember" | "mist";
    }

    const embers: Ember[] = Array.from({ length: 42 }, (_, i) => ({
      x: ((i * 97) % 100) / 100,
      y: ((i * 53) % 100) / 100,
      r: i % 5 === 0 ? 2.6 : 1.3 + (i % 3) * 0.55,
      vx: (i % 2 === 0 ? 1 : -1) * (0.004 + (i % 4) * 0.002),
      vy: -(0.008 + (i % 5) * 0.003),
      alpha: 0.25 + (i % 4) * 0.14,
      phase: i * 0.9,
      kind: i < 8 ? "mist" : "ember",
    }));

    let lastTs = performance.now();
    const frame = (ts: number) => {
      const dt = Math.min(0.05, (ts - lastTs) / 1000);
      lastTs = ts;
      const w = window.innerWidth;
      const h = window.innerHeight;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
        canvas.width = Math.floor(w * dpr);
        canvas.height = Math.floor(h * dpr);
      }
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, h);
        const t = ts / 1000;

        for (const p of embers) {
          p.x += (p.vx + Math.sin(t * 0.5 + p.phase) * 0.003) * dt;
          p.y += p.vy * dt;
          if (p.y < -0.05) {
            p.y = 1.05;
            p.x = (p.x + 0.37) % 1;
          }
          if (p.x < -0.05) p.x = 1.05;
          if (p.x > 1.05) p.x = -0.05;

          const px = p.x * w;
          const py = p.y * h;
          if (p.kind === "mist") {
            const rad = 110 + (p.phase % 4) * 45;
            const g = ctx.createRadialGradient(px, py, 0, px, py, rad);
            g.addColorStop(0, "rgba(235, 224, 200, 0.045)");
            g.addColorStop(1, "rgba(235, 224, 200, 0)");
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(px, py, rad, 0, Math.PI * 2);
            ctx.fill();
          } else {
            const pulse = 0.55 + 0.45 * Math.sin(t * 2.1 + p.phase);
            ctx.fillStyle = `rgba(244, 209, 134, ${(p.alpha * pulse).toFixed(3)})`;
            ctx.beginPath();
            ctx.arc(px, py, p.r, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
      rafId = requestAnimationFrame(frame);
    };

    rafId = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(rafId);
  }, []);

  return <canvas ref={canvasRef} className="ir-landing-particles" aria-hidden="true" />;
};

export const TitleWorkshop: React.FC<TitleWorkshopProps> = ({
  packs,
  selectedPackId,
  bundle,
  customCharacters,
  loadingPack,
  packError,
  onSelectPack,
  onRefreshPacks,
  onSaveCustomCharacters,
  onOpenSaveLoad,
  onOpenChangelog,
  onOpenCredits,
  onStartCampaign,
}) => {
  const { t, i18n } = useTranslation(["title", "common"]);
  const [stage, setStage] = useState<"landing" | "setup">("landing");
  const [setupMode, setSetupMode] = useState<"legends" | "roster" | "workshop">("legends");
  const [showModsModal, setShowModsModal] = useState<boolean>(false);
  const [muted, setMuted] = useState<boolean>(() => pentatonicSynth.isMuted());

  const [scenarioId, setScenarioId] = useState<string>("");
  const [seedInput, setSeedInput] = useState<string>("20261213");
  const [selectedCharId, setSelectedCharId] = useState<string>("");
  const [searchText, setSearchText] = useState<string>("");
  const [trackFilter, setTrackFilter] = useState<"all" | TrackId>("all");
  const [regionFilter, setRegionFilter] = useState<string>("all");
  const [coreOnly, setCoreOnly] = useState<boolean>(false);
  const [modStatus, setModStatus] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Custom character workshop form state
  const [customSurname, setCustomSurname] = useState<string>(() =>
    t("title:workshop.defaultSurname")
  );
  const [customGivenName, setCustomGivenName] = useState<string>(() =>
    t("title:workshop.defaultGivenName")
  );
  const [customCourtesy, setCustomCourtesy] = useState<string>(() =>
    t("title:workshop.defaultCourtesy")
  );
  const [customGender, setCustomGender] = useState<"male" | "female">("male");
  const [customAge, setCustomAge] = useState<number>(22);
  const [customTrack, setCustomTrack] = useState<TrackId>("sect");
  const [customLocId, setCustomLocId] = useState<string>("loc_taihu");
  const [customBio, setCustomBio] = useState<string>(() => t("title:workshop.defaultBio"));
  const [customStats, setCustomStats] = useState<CharacterStats>({
    martial: 78,
    command: 70,
    intellect: 74,
    politics: 66,
    charm: 76,
  });
  const [customArts, setCustomArts] = useState<CharacterArts>({
    combat: 3,
    tactics: 2,
    commerce: 2,
    governance: 2,
    rhetoric: 2,
    stealth: 2,
  });
  const [customGene, setCustomGene] = useState<PortraitGene>({
    faceShape: 1,
    browStyle: 2,
    eyeStyle: 1,
    noseStyle: 1,
    mouthStyle: 1,
    hairStyle: 1,
    beardStyle: 0,
    skinTone: 0,
    hairColor: 0,
    outfitStyle: "wandering_swordsman",
    accessory: "",
    portraitPreset: undefined,
  });
  const [customTraits, setCustomTraits] = useState<string[]>([]);
  const [workshopMsg, setWorkshopMsg] = useState<string | null>(null);

  // Escape closes mods modal or returns from setup to landing
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (showModsModal) {
        setShowModsModal(false);
        return;
      }
      if (stage === "setup") {
        setStage("landing");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showModsModal, stage]);

  const activeScenarioId = useMemo(() => {
    if (!bundle) return "";
    if (scenarioId && bundle.manifest.scenarios.some((s) => s.id === scenarioId)) {
      return scenarioId;
    }
    return bundle.manifest.scenarios[0]?.id ?? "";
  }, [bundle, scenarioId]);

  const activeScenario = useMemo(
    () => bundle?.manifest.scenarios.find((s) => s.id === activeScenarioId),
    [bundle, activeScenarioId]
  );

  const locationRegionMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const loc of bundle?.geography.locations ?? []) {
      map.set(loc.id, loc.regionId);
    }
    return map;
  }, [bundle]);

  const previewDefaults = useMemo(
    () => ({
      name: t("common:character.unnamedHero"),
      bio: t("title:workshop.defaultPreviewBio"),
      title: t("title:workshop.defaultTitle"),
    }),
    [t]
  );

  const combinedCharacters = useMemo(() => {
    const roster = bundle?.roster.characters ?? [];
    const customList = customCharacters.map((cc, idx) =>
      previewCustomAsCharacter(
        {
          ...cc,
          id: cc.id ?? `custom_${idx + 1}`,
        },
        previewDefaults
      )
    );
    return [...customList, ...roster];
  }, [bundle, customCharacters, previewDefaults]);

  // Curated flagship legends across all 4 career tracks with unique portraits (2 per track)
  const curatedLegends = useMemo(() => {
    const picks: Character[] = [];
    const seenIds = new Set<string>();
    const seenArt = new Set<string>();
    const perTrackCount: Record<TrackId, number> = { sect: 0, court: 0, merchant: 0, outlaw: 0 };

    const addPick = (c: Character | undefined, enforceUniqueArt = true) => {
      if (!c || seenIds.has(c.id)) return false;
      const artKey = resolvePortraitArtKey(c);
      if (enforceUniqueArt && !c.id.startsWith("custom_") && seenArt.has(artKey)) return false;
      seenIds.add(c.id);
      seenArt.add(artKey);
      perTrackCount[c.track] += 1;
      picks.push(c);
      return true;
    };

    // 1. Always feature player's custom characters first
    for (const c of combinedCharacters) {
      if (c.id.startsWith("custom_")) addPick(c, false);
    }
    // 2. Always include scenario default hero
    if (activeScenario?.defaultPlayerCharId) {
      addPick(combinedCharacters.find((c) => c.id === activeScenario.defaultPlayerCharId), false);
    }
    // 3. Balance up to 2 iconic heroes per track with distinct portraits
    const tracksOrder: TrackId[] = ["sect", "court", "merchant", "outlaw"];
    for (const tr of tracksOrder) {
      const candidates = combinedCharacters
        .filter((c) => c.track === tr && !seenIds.has(c.id))
        .sort(
          (a, b) =>
            Number(b.isCore) - Number(a.isCore) ||
            b.stats.martial + b.stats.command + b.stats.intellect -
              (a.stats.martial + a.stats.command + a.stats.intellect)
        );
      for (const cand of candidates) {
        if (perTrackCount[tr] >= 2) break;
        addPick(cand, true);
      }
    }
    // Fallback fill up to 8 if a smaller mod pack has fewer tracks/portraits
    for (const c of combinedCharacters) {
      if (picks.length >= 8) break;
      addPick(c, false);
    }
    return picks.slice(0, 8);
  }, [combinedCharacters, activeScenario]);

  const activeCharId = useMemo(() => {
    if (selectedCharId && combinedCharacters.some((c) => c.id === selectedCharId)) {
      return selectedCharId;
    }
    const defId = activeScenario?.defaultPlayerCharId;
    if (defId && combinedCharacters.some((c) => c.id === defId)) {
      return defId;
    }
    return combinedCharacters[0]?.id ?? "";
  }, [selectedCharId, combinedCharacters, activeScenario]);

  const selectedChar = useMemo(
    () => combinedCharacters.find((c) => c.id === activeCharId) ?? null,
    [combinedCharacters, activeCharId]
  );

  const filteredCharacters = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return combinedCharacters.filter((c) => {
      if (coreOnly && !c.isCore) return false;
      if (trackFilter !== "all" && c.track !== trackFilter) return false;
      if (regionFilter !== "all" && locationRegionMap.get(c.locationId) !== regionFilter) {
        return false;
      }
      if (q) {
        const hay = `${c.name} ${c.courtesyName ?? ""} ${c.title ?? ""} ${c.bio}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [combinedCharacters, coreOnly, trackFilter, regionFilter, searchText, locationRegionMap]);

  const effectiveWorkshopLoc = useMemo(() => {
    if (!bundle) return customLocId;
    if (bundle.geography.locations.some((l) => l.id === customLocId)) {
      return customLocId;
    }
    return bundle.geography.locations[0]?.id ?? customLocId;
  }, [bundle, customLocId]);

  const composedCustomName = useMemo(
    () => composeFullName(customSurname, customGivenName, normalizeLocale(i18n.language)),
    [customSurname, customGivenName, i18n.language]
  );

  const workshopPreviewInput: CustomCharacterInput = useMemo(
    () => ({
      id: `custom_${composedCustomName || "hero"}_${customCharacters.length + 1}`.replace(
        /[^a-zA-Z0-9_-]/g,
        "x"
      ),
      name: composedCustomName || t("common:character.unnamedHero"),
      surname: customSurname.trim() || undefined,
      courtesyName: customCourtesy.trim() || undefined,
      gender: customGender,
      age: customAge,
      bio: customBio.trim() || t("title:workshop.defaultFallbackBio"),
      stats: customStats,
      arts: customArts,
      personality: {
        kingly: 60,
        hegemon: 45,
        righteous: 70,
        greedy: 30,
        martial: 75,
        cautious: 50,
        vengeful: 40,
      },
      track: customTrack,
      orgId: null,
      rank: 0,
      locationId: effectiveWorkshopLoc,
      traits: customTraits,
      wealth: 680,
      portraitGene: customGene,
    }),
    [
      composedCustomName,
      customSurname,
      customCourtesy,
      customGender,
      customAge,
      customBio,
      customStats,
      customArts,
      customTrack,
      effectiveWorkshopLoc,
      customTraits,
      customGene,
      customCharacters.length,
      t,
    ]
  );

  const previewChar = useMemo(
    () => previewCustomAsCharacter(workshopPreviewInput, previewDefaults),
    [workshopPreviewInput, previewDefaults]
  );

  const handleSaveCustom = async () => {
    const valid = validateCustomCharacterInput(workshopPreviewInput);
    if (!valid.ok) {
      setWorkshopMsg(
        t("title:workshop.validationFailed", {
          errors: valid.errors.join(t("title:workshop.errorSeparator")),
        })
      );
      playCue("alert");
      return;
    }
    const nextList = [workshopPreviewInput, ...customCharacters];
    await onSaveCustomCharacters(selectedPackId, nextList);
    setSelectedCharId(workshopPreviewInput.id ?? "");
    setWorkshopMsg(t("title:workshop.savedCustom", { name: workshopPreviewInput.name }));
    setSetupMode("legends");
    playCue("seal_stamp");
  };

  const handleSaveAndStartCustom = async () => {
    if (!bundle || !activeScenarioId) return;
    if (!customGivenName.trim()) {
      setWorkshopMsg(t("title:workshop.nameRequired"));
      playCue("alert");
      return;
    }
    const nextList = [workshopPreviewInput, ...customCharacters];
    await onSaveCustomCharacters(selectedPackId, nextList);
    const createdId = workshopPreviewInput.id ?? "";
    setSelectedCharId(createdId);
    playCue("seal_stamp");
    onStartCampaign({
      scenarioId: activeScenarioId,
      seed: effectiveSeed,
      playerCharId: createdId,
      customCharacters: nextList,
    });
  };

  const handleImportBrowserModFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    try {
      const fileMap: Record<string, string> = {};
      for (const f of Array.from(files)) {
        const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
        const normalized = rel.includes("/") ? rel.slice(rel.indexOf("/") + 1) : rel;
        fileMap[normalized] = await f.text();
      }
      const manifestRaw = fileMap["manifest.json"];
      if (!manifestRaw) {
        setModStatus(t("title:mods.missingManifest"));
        return;
      }
      const parsed = JSON.parse(manifestRaw) as { id?: string };
      const packId = parsed.id || `mod_${Date.now()}`;
      platformBridge.importBrowserMod(packId, fileMap);
      await onRefreshPacks();
      onSelectPack(packId);
      setModStatus(t("title:mods.imported", { packId }));
      playCue("seal_stamp");
    } catch (err) {
      setModStatus(err instanceof Error ? err.message : String(err));
      playCue("alert");
    } finally {
      e.target.value = "";
    }
  };

  const handleToggleTrait = (traitId: string) => {
    setCustomTraits((prev) =>
      prev.includes(traitId) ? prev.filter((t) => t !== traitId) : [...prev, traitId]
    );
  };

  const toggleMute = () => {
    const next = !muted;
    pentatonicSynth.setMuted(next);
    setMuted(next);
    if (!next) {
      playCue("wood_clack");
      pentatonicSynth.startAmbient();
    }
  };

  const parsedSeed = Number.parseInt(seedInput, 10);
  const effectiveSeed = Number.isFinite(parsedSeed) ? parsedSeed >>> 0 : 20261213;
  const activePackMeta = packs.find((p) => p.id === selectedPackId);

  const launchCampaign = () => {
    if (!bundle || !activeScenarioId || !activeCharId) return;
    onStartCampaign({
      scenarioId: activeScenarioId,
      seed: effectiveSeed,
      playerCharId: activeCharId,
      customCharacters,
    });
  };

  return (
    <div className="ir-title-screen" data-testid="title-workshop" style={stage === "landing" ? { padding: 0, overflow: "hidden" } : undefined}>
      {/* Full-bleed Northern Song key art backdrop (animated on landing, static on setup to prevent compositor flicker) */}
      <div
        className={`ir-title-hero-bg ${stage !== "landing" ? "static" : ""}`}
        style={{ backgroundImage: `url("${getSceneArtUrl("title_hero")}")` }}
        aria-hidden="true"
      />
      {stage === "landing" ? (
        <>
          <div className="ir-landing-vignette" aria-hidden="true" />
          <LandingParticlesCanvas />

          <div className="ir-landing-stage" data-testid="title-landing-stage">
            <div className="ir-landing-main">
              {/* Left Editorial Calligraphy Emblem + Vertical Game Menu */}
              <div className="ir-landing-left">
                <div className="ir-title-emblem">
                  <span className="ir-title-era-tag">
                    <span>{bundle?.manifest.name ?? activePackMeta?.name ?? t("title:landing.fallbackPackName")}</span>
                    <span>·</span>
                    <span>
                      {bundle
                        ? t("title:landing.eraYear", { year: bundle.manifest.startYear })
                        : t("title:landing.eraFallback")}
                    </span>
                  </span>
                  <h1 className="ir-title-brush">
                    {(() => {
                      const chars = Array.from(t("title:landing.chopSeal"));
                      // Traditional 4-char square seal order: right column top->bottom (0,1), left column top->bottom (2,3)
                      const ordered =
                        chars.length >= 4
                          ? [chars[2], chars[0], chars[3], chars[1]]
                          : chars;
                      return (
                        <span className="ir-title-chop-quad" aria-hidden="true">
                          {ordered.map((ch, idx) => (
                            <span key={idx}>{ch}</span>
                          ))}
                        </span>
                      );
                    })()}
                    <span>{t("title:landing.mainTitle")}</span>
                  </h1>
                  <div className="ir-title-subline">{t("title:landing.subline")}</div>
                  <div className="ir-title-divider" />
                </div>

                {packError && (
                  <div className="ir-error-banner" data-testid="pack-error-banner">
                    {t("title:packError", { error: packError })}
                  </div>
                )}

                <nav className="ir-game-menu" aria-label={t("title:landing.menuAria")} data-testid="title-game-menu">
                  <button
                    type="button"
                    className="ir-game-menu-btn primary"
                    disabled={!bundle || loadingPack}
                    onClick={() => {
                      playCue("seal_stamp");
                      pentatonicSynth.startAmbient();
                      setSetupMode("legends");
                      setStage("setup");
                    }}
                    data-testid="title-new-campaign-btn"
                  >
                    <span>{t("title:landing.newCampaign")}</span>
                    <span className="ir-menu-sub">{t("title:landing.newCampaignSub")}</span>
                  </button>

                  <button
                    type="button"
                    className="ir-game-menu-btn"
                    onClick={() => {
                      playCue("wood_clack");
                      onOpenSaveLoad();
                    }}
                    data-testid="title-open-saveload-btn"
                  >
                    <span>{t("title:landing.continueSave")}</span>
                    <span className="ir-menu-sub">{t("title:landing.continueSaveSub")}</span>
                  </button>

                  <button
                    type="button"
                    className="ir-game-menu-btn"
                    disabled={!bundle || loadingPack}
                    onClick={() => {
                      playCue("wood_clack");
                      setSetupMode("workshop");
                      setStage("setup");
                    }}
                    data-testid="title-open-workshop-btn"
                  >
                    <span>{t("title:landing.customWorkshop")}</span>
                    <span className="ir-menu-sub">{t("title:landing.customWorkshopSub")}</span>
                  </button>

                  <button
                    type="button"
                    className="ir-game-menu-btn"
                    onClick={() => {
                      playCue("wood_clack");
                      setShowModsModal(true);
                    }}
                    data-testid="title-open-mods-btn"
                  >
                    <span>{t("title:landing.modsArchive")}</span>
                    <span className="ir-menu-sub">
                      {bundle?.manifest.name ?? activePackMeta?.name ?? t("title:landing.modsArchiveFallbackSub")}
                    </span>
                  </button>
                </nav>

                <button
                  type="button"
                  className="ir-landing-dedication"
                  onClick={() => {
                    playCue("wood_clack");
                    onOpenCredits();
                  }}
                  data-testid="title-landing-dedication"
                >
                  <span className="ir-landing-dedication-dot" aria-hidden="true" />
                  <span>{t("title:landing.dedication")}</span>
                </button>
              </div>

              {/* Right Vertical Ink Couplet (floats cleanly in upper-right misty sky) */}
              <aside className="ir-landing-couplet" aria-hidden="true">
                <span>{t("title:landing.couplet")}</span>
              </aside>
            </div>

            {/* Minimalist Whisper Footer */}
            <footer className="ir-landing-footer">
              <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <span>
                  {bundle
                    ? t("title:landing.footerLoaded", {
                        packName: bundle.manifest.name ?? activePackMeta?.name,
                        regions: Object.keys(bundle.geography.regions).length,
                        locations: bundle.geography.locations.length,
                        characters: combinedCharacters.length,
                      })
                    : t("title:landing.footerLoading")}
                </span>
              </div>
              <div className="ir-landing-footer-controls" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <button
                  type="button"
                  className="ir-whisper-btn"
                  onClick={toggleMute}
                  data-testid="title-audio-toggle-btn"
                >
                  {muted ? t("common:audio.titleOff") : t("common:audio.titleOn")}
                </button>
                <div
                  className="ir-locale-bar"
                  role="group"
                  aria-label={t("common:lang.switchAria")}
                  data-testid="locale-selector"
                  data-value={getAppLanguage()}
                >
                  {SUPPORTED_LOCALES.map((loc) => {
                    const active = getAppLanguage() === loc;
                    return (
                      <button
                        key={loc}
                        type="button"
                        className={`ir-locale-pill ${active ? "active" : ""}`}
                        aria-pressed={active}
                        onClick={() => {
                          playCue("wood_clack");
                          setAppLanguage(loc);
                        }}
                        data-testid={`locale-btn-${loc}`}
                      >
                        {LOCALE_AUTONYMS[loc]}
                      </button>
                    );
                  })}
                </div>
                <button
                  type="button"
                  className="ir-whisper-btn"
                  onClick={() => {
                    playCue("wood_clack");
                    onOpenCredits();
                  }}
                  data-testid="title-open-credits-btn"
                >
                  {t("title:landing.creditsBtn")}
                </button>
                <button
                  type="button"
                  className="ir-whisper-btn"
                  onClick={() => {
                    playCue("wood_clack");
                    onOpenChangelog();
                  }}
                  data-testid="title-open-changelog-btn"
                >
                  {t("title:landing.changelogBtn", { version: APP_VERSION })}
                </button>
              </div>
            </footer>
          </div>
        </>
      ) : (
        /* ==================== GUIDED CAMPAIGN SETUP STAGE ==================== */
        <>
          <div className="ir-title-hero-scrim" aria-hidden="true" />

          {/* Clean Game Header Bar */}
          <div className="ir-glass-panel ir-title-banner" data-testid="campaign-setup-stage">
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <button
                type="button"
                className="ir-ink-btn"
                style={{
                  background: "rgba(32, 26, 20, 0.85)",
                  color: "#f2e6cc",
                  borderColor: "rgba(216, 186, 124, 0.42)",
                }}
                onClick={() => {
                  playCue("wood_clack");
                  setStage("landing");
                }}
                data-testid="setup-back-landing-btn"
              >
                {t("common:actions.backToTitle")}
              </button>
              <div className="ir-title-chop" aria-hidden="true">
                {t("title:setup.chop")}
              </div>
              <div>
                <div style={{ fontSize: 22, fontWeight: 700, letterSpacing: "0.14em", color: "#fbf3e3" }}>
                  {setupMode === "workshop" ? t("title:workshop.headerTitle") : t("title:setup.title")}
                </div>
                <div style={{ fontSize: 12, color: "rgba(235, 222, 198, 0.76)", marginTop: 1 }}>
                  {setupMode === "workshop"
                    ? t("title:workshop.headerSubtitle", {
                        packName: bundle?.manifest.name ?? activePackMeta?.name ?? t("title:landing.fallbackPackName"),
                        scenario: activeScenario?.name ?? "",
                      })
                    : t("title:setup.subtitle", {
                        packName: bundle?.manifest.name ?? activePackMeta?.name ?? t("title:landing.fallbackPackName"),
                      })}
                </div>
              </div>
            </div>

            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
              <button
                type="button"
                className="ir-ink-btn"
                style={{
                  background: "rgba(38, 30, 22, 0.85)",
                  color: "#f2cf84",
                  borderColor: "rgba(216, 186, 124, 0.42)",
                  fontSize: 12.5,
                }}
                onClick={() => {
                  playCue("wood_clack");
                  setShowModsModal(true);
                }}
                data-testid="setup-open-mods-btn"
              >
                {t("title:setup.modsBtn")}
              </button>
              <SealStampButton
                label={
                  setupMode === "workshop"
                    ? t("title:workshop.saveAndStartBtn")
                    : t("title:setup.startCampaignBtn")
                }
                onClick={() => {
                  if (setupMode === "workshop") {
                    void handleSaveAndStartCustom();
                  } else {
                    launchCampaign();
                  }
                }}
                disabled={
                  !bundle ||
                  loadingPack ||
                  (setupMode === "workshop" ? !customGivenName.trim() : !activeCharId)
                }
                testId="start-campaign-btn"
              />
            </div>
          </div>

          {packError && (
            <div className="ir-error-banner" data-testid="pack-error-banner">
              {t("title:packError", { error: packError })}
            </div>
          )}
          {modStatus && (
            <div className="ir-glass-panel" style={{ padding: "8px 14px", fontSize: 13, color: "#f2cf84" }}>
              {modStatus}
            </div>
          )}
          {workshopMsg && (
            <div className="ir-glass-panel" style={{ padding: "8px 14px", fontSize: 13, borderColor: "#5ea38c", color: "#a8e6c4" }}>
              {workshopMsg}
            </div>
          )}

          <div className={`ir-title-grid ${setupMode === "workshop" ? "ir-title-grid--workshop" : ""}`}>
            {/* Left Column: Hero Spotlight + Era Scenario Cards (hidden in workshop mode so only 1 character is on screen) */}
            {setupMode !== "workshop" && (
            <div className="ir-glass-panel" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 14 }}>
              {selectedChar && (
                <div
                  style={{
                    padding: 14,
                    borderRadius: 7,
                    background: "linear-gradient(145deg, rgba(44, 33, 24, 0.88) 0%, rgba(20, 16, 13, 0.94) 100%)",
                    border: "1px solid rgba(214, 178, 104, 0.5)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 10,
                  }}
                >
                  <div style={{ display: "flex", gap: 14 }}>
                    <PortraitCanvas character={selectedChar} width={114} height={138} />
                    <div style={{ flex: 1, fontSize: 12, lineHeight: 1.5, minWidth: 0 }}>
                      <div style={{ fontSize: 19, fontWeight: 700, color: "#fbf3e3", letterSpacing: "0.08em" }}>
                        {selectedChar.name}
                        {selectedChar.courtesyName ? (
                          <span style={{ fontSize: 12.5, color: "#d6b268", marginLeft: 6 }}>
                            {t("common:character.courtesyPrefix", { name: selectedChar.courtesyName })}
                          </span>
                        ) : null}
                      </div>
                      <div
                        style={{
                          color: TRACK_COLORS[selectedChar.track],
                          fontWeight: 700,
                          marginTop: 2,
                          fontSize: 12,
                        }}
                      >
                        {t(`common:tracks.${selectedChar.track}`)} · {t(`common:tracks.tagline.${selectedChar.track}`)}
                      </div>
                      <div style={{ color: "rgba(235, 222, 198, 0.78)", marginTop: 2, fontSize: 11.5 }}>
                        {t("title:setup.ageAndStart", { age: selectedChar.age })}
                        <strong style={{ color: "#f2cf84" }}>
                          {bundle?.geography.locations.find((l) => l.id === selectedChar.locationId)?.name ??
                            selectedChar.locationId}
                        </strong>
                      </div>
                      <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 3 }}>
                        {(
                          [
                            ["martial", selectedChar.stats.martial],
                            ["command", selectedChar.stats.command],
                            ["intellect", selectedChar.stats.intellect],
                            ["politics", selectedChar.stats.politics],
                            ["charm", selectedChar.stats.charm],
                          ] as const
                        ).map(([statKey, val]) => (
                          <div key={statKey} className="ir-stat-row">
                            <span style={{ color: "#d6b268", fontWeight: 700 }}>
                              {t(`common:stats.short.${statKey}`)}
                            </span>
                            <div className="ir-stat-track">
                              <div className="ir-stat-fill" style={{ width: `${Math.min(100, val)}%` }} />
                            </div>
                            <span style={{ textAlign: "right", color: "#fbf3e3", fontWeight: 600 }}>{val}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                  <div
                    style={{
                      color: "rgba(235, 222, 198, 0.84)",
                      fontSize: 12,
                      lineHeight: 1.6,
                      paddingTop: 8,
                      borderTop: "1px solid rgba(214, 178, 104, 0.2)",
                    }}
                  >
                    {selectedChar.bio}
                  </div>
                </div>
              )}

              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <h3 style={{ margin: 0, fontSize: 14, color: "#f2cf84", letterSpacing: "0.1em" }}>
                  {t("title:setup.scenarioHeading")}
                </h3>
                {bundle?.manifest.scenarios.map((sc) => {
                  const isSel = sc.id === activeScenarioId;
                  return (
                    <button
                      key={sc.id}
                      type="button"
                      className={`ir-char-card ${isSel ? "selected" : ""}`}
                      style={{ flexDirection: "column", gap: 4, padding: "11px 13px" }}
                      onClick={() => {
                        playCue("wood_clack");
                        setScenarioId(sc.id);
                      }}
                      data-testid={`scenario-card-${sc.id}`}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", width: "100%", alignItems: "center" }}>
                        <strong style={{ fontSize: 15, color: "#fbf3e3" }}>
                          {t("title:setup.scenarioName", { name: sc.name })}
                        </strong>
                        <span className="ir-badge">
                          {sc.mode === "canonical"
                            ? t("title:setup.modeCanonical")
                            : t("title:setup.modeShuffle")}
                        </span>
                      </div>
                      {sc.subtitle && (
                        <div style={{ fontSize: 12, color: "#f2cf84", fontWeight: 600 }}>{sc.subtitle}</div>
                      )}
                      <div style={{ fontSize: 11.5, color: "rgba(235, 222, 198, 0.8)", lineHeight: 1.5 }}>
                        {sc.description}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
            )}

            {/* Right Column: Curated Four-Track Legends / Full Roster / Custom Hero Workshop */}
            <div className="ir-glass-panel" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 12, minHeight: 0 }}>
              <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className={`ir-plaque-btn ${setupMode === "legends" ? "active" : ""}`}
                    onClick={() => {
                      playCue("wood_clack");
                      setSetupMode("legends");
                    }}
                    data-testid="tab-legends-picker"
                  >
                    {t("title:setup.tabLegends")}
                  </button>
                  <button
                    type="button"
                    className={`ir-plaque-btn ${setupMode === "roster" ? "active" : ""}`}
                    onClick={() => {
                      playCue("wood_clack");
                      setSetupMode("roster");
                    }}
                    data-testid="tab-roster-picker"
                  >
                    {t("title:setup.tabRoster", { count: combinedCharacters.length })}
                  </button>
                  <button
                    type="button"
                    className={`ir-plaque-btn ${setupMode === "workshop" ? "active" : ""}`}
                    onClick={() => {
                      playCue("wood_clack");
                      setSetupMode("workshop");
                    }}
                    data-testid="tab-custom-workshop"
                  >
                    {t("title:setup.tabWorkshop")}
                  </button>
                </div>
                <span style={{ fontSize: 12, color: "rgba(235, 222, 198, 0.72)" }}>
                  {setupMode === "legends"
                    ? t("title:setup.hintLegends")
                    : setupMode === "roster"
                    ? t("title:setup.hintRoster")
                    : t("title:setup.hintWorkshop")}
                </span>
              </div>

              {setupMode === "legends" ? (
                <div className="ir-legend-grid" data-testid="curated-legends-grid">
                  {curatedLegends.map((c) => {
                    const isSel = c.id === activeCharId;
                    const trackColor = TRACK_COLORS[c.track];
                    const locName =
                      bundle?.geography.locations.find((l) => l.id === c.locationId)?.name ??
                      c.locationId;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        className={`ir-legend-card ${isSel ? "selected" : ""}`}
                        onClick={() => {
                          playCue("wood_clack");
                          setSelectedCharId(c.id);
                        }}
                        onDoubleClick={() => {
                          setSelectedCharId(c.id);
                          if (bundle && activeScenarioId) {
                            onStartCampaign({
                              scenarioId: activeScenarioId,
                              seed: effectiveSeed,
                              playerCharId: c.id,
                              customCharacters,
                            });
                          }
                        }}
                        data-testid={`legend-pick-${c.id}`}
                      >
                        <PortraitCanvas character={c} width={74} height={90} />
                        <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", justifyContent: "center", gap: 4 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                            <strong style={{ fontSize: 16, color: "#fbf3e3" }}>{c.name}</strong>
                            {c.id.startsWith("custom_") && (
                              <span className="ir-badge" style={{ color: "#ff9b8c", borderColor: "#e05848" }}>
                                {t("title:setup.customBadge")}
                              </span>
                            )}
                          </div>
                          <div style={{ fontSize: 11.5, fontWeight: 700, color: trackColor }}>
                            {t(`common:tracks.${c.track}`)} · {locName}
                          </div>
                          <div style={{ fontSize: 11, color: "rgba(235, 222, 198, 0.82)" }}>
                            {t(`common:tracks.tagline.${c.track}`)}
                          </div>
                          <div style={{ fontSize: 11, color: "#f2cf84" }}>
                            {t("title:setup.legendStats", {
                              martial: c.stats.martial,
                              command: c.stats.command,
                              intellect: c.stats.intellect,
                              charm: c.stats.charm,
                            })}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              ) : setupMode === "roster" ? (
                <>
                  {/* Filters */}
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                    <input
                      className="ir-input"
                      placeholder={t("title:roster.searchPlaceholder")}
                      value={searchText}
                      onChange={(e) => setSearchText(e.target.value)}
                      style={{ width: "min(185px, 100%)", flex: "1 1 150px" }}
                      data-testid="roster-search-input"
                    />
                    <InkSelect
                      variant="obsidian"
                      compact
                      value={trackFilter}
                      onChange={(val) => setTrackFilter(val as "all" | TrackId)}
                      testId="roster-track-filter"
                      options={[
                        { value: "all", label: t("title:roster.allTracks") },
                        { value: "court", label: t("common:tracks.court") },
                        { value: "sect", label: t("common:tracks.sect") },
                        { value: "merchant", label: t("common:tracks.merchant") },
                        { value: "outlaw", label: t("common:tracks.outlaw") },
                      ]}
                    />
                    <InkSelect
                      variant="obsidian"
                      compact
                      value={regionFilter}
                      onChange={(val) => setRegionFilter(val)}
                      options={[
                        { value: "all", label: t("title:roster.allRegions") },
                        ...(bundle?.geography.regions ?? []).map((r) => ({
                          value: r.id,
                          label: r.name,
                        })),
                      ]}
                    />
                    <label style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 5, color: "rgba(235,222,198,0.85)" }}>
                      <input
                        type="checkbox"
                        checked={coreOnly}
                        onChange={(e) => setCoreOnly(e.target.checked)}
                      />
                      {t("title:roster.coreOnly")}
                    </label>
                    <span style={{ fontSize: 12, color: "#d6b268", marginLeft: "auto" }}>
                      {t("title:roster.filteredCount", { count: filteredCharacters.length })}
                    </span>
                  </div>

                  {/* Painted Character Grid */}
                  <div className="ir-char-grid" data-testid="character-picker-grid">
                    {filteredCharacters.map((c) => {
                      const isSel = c.id === activeCharId;
                      return (
                        <button
                          key={c.id}
                          type="button"
                          className={`ir-char-card ${isSel ? "selected" : ""}`}
                          onClick={() => {
                            playCue("wood_clack");
                            setSelectedCharId(c.id);
                          }}
                          data-testid={`char-pick-${c.id}`}
                        >
                          <PortraitCanvas character={c} width={58} height={70} />
                          <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", justifyContent: "center", gap: 3 }}>
                            <div style={{ fontWeight: 700, fontSize: 14.5, color: "#fbf3e3", display: "flex", alignItems: "center", gap: 4 }}>
                              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                {c.name}
                              </span>
                              {c.id.startsWith("custom_") && (
                                <span className="ir-badge" style={{ color: "#ff9b8c", borderColor: "#e05848" }}>
                                  {t("title:setup.customBadge")}
                                </span>
                              )}
                            </div>
                            <div style={{ fontSize: 11, color: "#d6b268" }}>
                              {t(`common:tracks.${c.track}`)} · {t("common:character.ageYears", { age: c.age })}
                            </div>
                            <div style={{ fontSize: 11, color: "rgba(235, 222, 198, 0.78)" }}>
                              {t("title:roster.cardStats", {
                                martial: c.stats.martial,
                                command: c.stats.command,
                                intellect: c.stats.intellect,
                              })}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </>
              ) : (
                /* Custom Character Workshop */
                <div className="ir-workshop-layout">
                  <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 8 }}>
                    <PortraitCanvas character={previewChar} width={180} height={216} />
                    <div style={{ width: "100%", display: "flex", flexDirection: "column", gap: 6, fontSize: 12 }}>
                      <div>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                          <span>{t("title:workshop.portraitPresetLabel")}</span>
                          {customGene.portraitPreset && (
                            <button
                              type="button"
                              className="ir-whisper-btn"
                              style={{ padding: "1px 6px", fontSize: 10.5 }}
                              onClick={() => {
                                playCue("wood_clack");
                                setCustomGene({ ...customGene, portraitPreset: undefined });
                              }}
                            >
                              {t("title:workshop.portraitAutoBtn")}
                            </button>
                          )}
                        </div>
                        <div
                          style={{
                            display: "grid",
                            gridTemplateColumns: "repeat(4, 1fr)",
                            gap: 4,
                          }}
                          data-testid="workshop-portrait-gallery"
                        >
                          {ALL_PORTRAIT_KEYS.map((key) => {
                            const activeKey = resolvePortraitArtKey(previewChar);
                            const isPicked = activeKey === key;
                            const sameGender = PORTRAIT_GENDER[key] === customGender;
                            return (
                              <button
                                key={key}
                                type="button"
                                onClick={() => {
                                  playCue("wood_clack");
                                  const nextGender = PORTRAIT_GENDER[key];
                                  setCustomGender(nextGender);
                                  setCustomGene({
                                    ...customGene,
                                    portraitPreset: key,
                                    accessory: isAccessoryAllowedForGender(
                                      customGene.accessory,
                                      nextGender
                                    )
                                      ? customGene.accessory
                                      : undefined,
                                  });
                                }}
                                style={{
                                  padding: 0,
                                  border: isPicked
                                    ? "1.5px solid #f2cf84"
                                    : sameGender
                                    ? "1px solid rgba(214, 178, 104, 0.34)"
                                    : "1px solid rgba(214, 178, 104, 0.16)",
                                  borderRadius: 3,
                                  overflow: "hidden",
                                  cursor: "pointer",
                                  aspectRatio: "1 / 1",
                                  background: "#161310",
                                  opacity: isPicked || sameGender ? 1 : 0.56,
                                  boxShadow: isPicked
                                    ? "0 0 0 1px rgba(194, 53, 44, 0.9), 0 2px 8px rgba(194, 53, 44, 0.45)"
                                    : "none",
                                }}
                                aria-label={key}
                                aria-pressed={isPicked}
                                data-testid={`workshop-portrait-${key}`}
                              >
                                <img
                                  src={artAssetUrl(`portraits/${key}.jpg`)}
                                  alt=""
                                  style={{
                                    width: "100%",
                                    height: "100%",
                                    objectFit: "cover",
                                    display: "block",
                                  }}
                                />
                              </button>
                            );
                          })}
                        </div>
                      </div>
                      <label>
                        {t("title:workshop.toneLabel")}
                        <InkSelect
                          variant="obsidian"
                          compact
                          style={{ width: "100%", marginTop: 2 }}
                          value={String(customGene.skinTone ?? 0)}
                          onChange={(val) => setCustomGene({ ...customGene, skinTone: Number(val) })}
                          testId="workshop-tone-select"
                          options={[
                            { value: "0", label: t("title:workshop.tones.0") },
                            { value: "1", label: t("title:workshop.tones.1") },
                            { value: "2", label: t("title:workshop.tones.2") },
                            { value: "3", label: t("title:workshop.tones.3") },
                          ]}
                        />
                      </label>
                      <label>
                        {t("title:workshop.accessoryLabel")}
                        <InkSelect
                          variant="obsidian"
                          compact
                          style={{ width: "100%", marginTop: 2 }}
                          value={
                            isAccessoryAllowedForGender(customGene.accessory, customGender)
                              ? customGene.accessory ?? ""
                              : ""
                          }
                          onChange={(val) =>
                            setCustomGene({ ...customGene, accessory: val || undefined })
                          }
                          testId="workshop-accessory-select"
                          options={ACCESSORY_KEYS.filter((a) =>
                            isAccessoryAllowedForGender(a.value, customGender)
                          ).map((a) => ({
                            value: a.value,
                            label: t(`title:workshop.accessories.${a.key}`),
                          }))}
                        />
                      </label>
                      <label>
                        {t("title:workshop.outfitLabel")}
                        <InkSelect
                          variant="obsidian"
                          compact
                          style={{ width: "100%", marginTop: 2 }}
                          value={customGene.outfitStyle}
                          onChange={(val) =>
                            setCustomGene({ ...customGene, outfitStyle: val, portraitPreset: undefined })
                          }
                          options={OUTFIT_VALUES.map((val) => ({
                            value: val,
                            label: t(`title:workshop.outfits.${val}`),
                          }))}
                        />
                      </label>
                    </div>
                  </div>

                  <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(124px, 1fr))", gap: 8 }}>
                      <label style={{ fontSize: 12 }}>
                        {t("title:workshop.surnameLabel")}
                        <input
                          className="ir-input"
                          style={{ width: "100%" }}
                          maxLength={12}
                          placeholder={t("title:workshop.surnamePlaceholder")}
                          value={customSurname}
                          onChange={(e) => setCustomSurname(e.target.value)}
                          data-testid="custom-surname-input"
                        />
                      </label>
                      <label style={{ fontSize: 12 }}>
                        {t("title:workshop.givenNameLabel")}
                        <input
                          className="ir-input"
                          style={{ width: "100%" }}
                          maxLength={12}
                          placeholder={t("title:workshop.givenNamePlaceholder")}
                          value={customGivenName}
                          onChange={(e) => setCustomGivenName(e.target.value)}
                          data-testid="custom-given-name-input"
                        />
                      </label>
                      <label style={{ fontSize: 12 }}>
                        {t("title:workshop.courtesyLabel")}
                        <input
                          className="ir-input"
                          style={{ width: "100%" }}
                          value={customCourtesy}
                          onChange={(e) => setCustomCourtesy(e.target.value)}
                        />
                      </label>
                      <label style={{ fontSize: 12 }}>
                        {t("title:workshop.genderLabel")}
                        <InkSelect
                          variant="obsidian"
                          compact
                          style={{ width: "100%", marginTop: 2 }}
                          value={customGender}
                          onChange={(val) => {
                            const nextGender = val as "male" | "female";
                            setCustomGender(nextGender);
                            const presetInvalid =
                              Boolean(customGene.portraitPreset) &&
                              PORTRAIT_GENDER[
                                customGene.portraitPreset as keyof typeof PORTRAIT_GENDER
                              ] !== nextGender;
                            const accessoryInvalid = !isAccessoryAllowedForGender(
                              customGene.accessory,
                              nextGender
                            );
                            if (presetInvalid || accessoryInvalid) {
                              setCustomGene({
                                ...customGene,
                                portraitPreset: presetInvalid
                                  ? undefined
                                  : customGene.portraitPreset,
                                accessory: accessoryInvalid ? undefined : customGene.accessory,
                              });
                            }
                          }}
                          testId="custom-gender-select"
                          options={[
                            { value: "male", label: t("title:workshop.genderMale") },
                            { value: "female", label: t("title:workshop.genderFemale") },
                          ]}
                        />
                      </label>
                      <label style={{ fontSize: 12 }}>
                        {t("title:workshop.ageLabel", { age: customAge })}
                        <input
                          type="range"
                          min={16}
                          max={75}
                          value={customAge}
                          onChange={(e) => setCustomAge(Number(e.target.value))}
                          style={{ width: "100%" }}
                        />
                      </label>
                      <label style={{ fontSize: 12 }}>
                        {t("title:workshop.trackLabel")}
                        <InkSelect
                          variant="obsidian"
                          compact
                          style={{ width: "100%", marginTop: 2 }}
                          value={customTrack}
                          onChange={(val) => setCustomTrack(val as TrackId)}
                          testId="custom-track-select"
                          options={[
                            { value: "court", label: t("common:tracks.court") },
                            { value: "sect", label: t("common:tracks.sect") },
                            { value: "merchant", label: t("common:tracks.merchant") },
                            { value: "outlaw", label: t("common:tracks.outlaw") },
                          ]}
                        />
                      </label>
                      <label style={{ fontSize: 12 }}>
                        {t("title:workshop.locationLabel")}
                        <InkSelect
                          variant="obsidian"
                          compact
                          style={{ width: "100%", marginTop: 2 }}
                          value={effectiveWorkshopLoc}
                          onChange={(val) => setCustomLocId(val)}
                          testId="custom-location-select"
                          options={(bundle?.geography.locations ?? []).map((l) => ({
                            value: l.id,
                            label: l.name,
                          }))}
                        />
                      </label>
                    </div>

                    <label style={{ fontSize: 12 }}>
                      {t("title:workshop.bioLabel")}
                      <textarea
                        className="ir-textarea"
                        rows={2}
                        style={{ width: "100%" }}
                        value={customBio}
                        onChange={(e) => setCustomBio(e.target.value)}
                      />
                    </label>

                    <div className="ir-two-col-grid">
                      <div className="ir-aged-card" style={{ padding: 8, fontSize: 12 }}>
                        <strong>{t("title:workshop.statsHeading")}</strong>
                        {(["martial", "command", "intellect", "politics", "charm"] as const).map(
                          (key) => (
                            <div key={key} style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 4 }}>
                              <span style={{ minWidth: 52 }}>
                                {t(`common:stats.full.${key}`)} {customStats[key]}
                              </span>
                              <input
                                type="range"
                                min={20}
                                max={95}
                                value={customStats[key]}
                                onChange={(e) =>
                                  setCustomStats({ ...customStats, [key]: Number(e.target.value) })
                                }
                                style={{ flex: 1 }}
                              />
                            </div>
                          )
                        )}
                      </div>

                      <div className="ir-aged-card" style={{ padding: 8, fontSize: 12 }}>
                        <strong>{t("title:workshop.artsHeading")}</strong>
                        {(
                          ["combat", "tactics", "commerce", "governance", "rhetoric", "stealth"] as const
                        ).map((key) => (
                          <div key={key} style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 3 }}>
                            <span style={{ minWidth: 58 }}>
                              {t(`common:arts.${key}`)}{" "}
                              {t("common:arts.tier", { tier: customArts[key] })}
                            </span>
                            <input
                              type="range"
                              min={1}
                              max={5}
                              value={customArts[key]}
                              onChange={(e) =>
                                setCustomArts({ ...customArts, [key]: Number(e.target.value) })
                              }
                              style={{ flex: 1 }}
                            />
                          </div>
                        ))}
                      </div>
                    </div>

                    <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", fontSize: 12 }}>
                      <span>{t("title:workshop.traitsLabel")}</span>
                      {(["scar_face", "broken_arm", "internal_wound"] as const).map((tid) => (
                        <label key={tid} style={{ display: "flex", alignItems: "center", gap: 4 }}>
                          <input
                            type="checkbox"
                            checked={customTraits.includes(tid)}
                            onChange={() => handleToggleTrait(tid)}
                          />
                          {t(`title:workshop.traits.${tid}`)}
                        </label>
                      ))}
                    </div>

                    <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginTop: 4 }}>
                      <SealStampButton
                        label={t("title:workshop.saveBtn")}
                        onClick={() => void handleSaveCustom()}
                        testId="save-custom-char-btn"
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {/* Dedicated Scenario Packs, External Mods & Fate Seed Scroll Modal */}
      {showModsModal && (
        <div
          className="ir-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={t("title:mods.ariaLabel")}
          data-testid="mods-modal"
          style={{ zIndex: 65 }}
        >
          <div
            className="ir-woodblock-panel ir-modal-card"
            style={{ width: "min(640px, 94vw)" }}
          >
            <div className="ir-modal-header">
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <h2 className="ir-modal-title">{t("title:mods.title")}</h2>
                <span className="ir-badge">{t("title:mods.interpreterBadge")}</span>
              </div>
              <button
                type="button"
                className="ir-ink-btn"
                onClick={() => {
                  playCue("wood_clack");
                  setShowModsModal(false);
                }}
                data-testid="mods-modal-close-btn"
              >
                {t("common:actions.closeScroll")}
              </button>
            </div>

            <div className="ir-modal-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <div className="ir-aged-card" style={{ padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <strong style={{ fontSize: 14 }}>{t("title:mods.selectPackHeading")}</strong>
                  <button
                    type="button"
                    className="ir-ink-btn"
                    onClick={() => {
                      playCue("wood_clack");
                      void onRefreshPacks();
                    }}
                    data-testid="refresh-packs-btn"
                  >
                    {t("title:mods.refreshBtn")}
                  </button>
                </div>

                <InkSelect
                  variant="paper"
                  style={{ width: "100%" }}
                  value={selectedPackId}
                  onChange={(val) => onSelectPack(val)}
                  testId="pack-selector"
                  options={packs.map((p) => ({
                    value: p.id,
                    label: t("title:mods.packOption", {
                      source:
                        p.source === "builtin"
                          ? t("title:mods.sourceBuiltin")
                          : t("title:mods.sourceMod"),
                      name: p.id === selectedPackId && bundle ? bundle.manifest.name : p.name,
                      version: p.version,
                    }),
                  }))}
                />

                <div style={{ fontSize: 12.5, color: "#4E463D", lineHeight: 1.55 }}>
                  {bundle
                    ? t("title:mods.packDescLoaded", {
                        description: bundle.manifest.description,
                        regions: Object.keys(bundle.geography.regions).length,
                        locations: bundle.geography.locations.length,
                        characters: combinedCharacters.length,
                      })
                    : t("title:mods.packDescLoading")}
                </div>
              </div>

              <div className="ir-aged-card" style={{ padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
                <strong style={{ fontSize: 14 }}>{t("title:mods.importHeading")}</strong>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
                  <div>
                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      accept=".json"
                      style={{ display: "none" }}
                      onChange={(e) => void handleImportBrowserModFiles(e)}
                    />
                    <button
                      type="button"
                      className="ir-plaque-btn"
                      onClick={() => fileInputRef.current?.click()}
                      data-testid="import-mod-btn"
                    >
                      {t("title:mods.importBtn")}
                    </button>
                  </div>

                  <div className="ir-landing-footer-controls" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <label htmlFor="campaign-seed-input" style={{ fontSize: 13, fontWeight: 700 }}>
                      {t("title:mods.seedLabel")}
                    </label>
                    <input
                      id="campaign-seed-input"
                      className="ir-input"
                      style={{ width: 120 }}
                      value={seedInput}
                      onChange={(e) => setSeedInput(e.target.value)}
                      data-testid="seed-input"
                    />
                    <button
                      type="button"
                      className="ir-ink-btn"
                      onClick={() => {
                        playCue("wood_clack");
                        setSeedInput(String(Math.floor(10000000 + Math.random() * 89999999)));
                      }}
                    >
                      {t("common:actions.random")}
                    </button>
                  </div>
                </div>
                {modStatus && (
                  <div style={{ fontSize: 12.5, color: "#8F221D", fontWeight: 600 }}>
                    {modStatus}
                  </div>
                )}
              </div>

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
                <SealStampButton
                  label={t("title:mods.confirmBtn")}
                  onClick={() => {
                    setShowModsModal(false);
                    setSetupMode("legends");
                    setStage("setup");
                  }}
                  testId="mods-confirm-setup-btn"
                />
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
