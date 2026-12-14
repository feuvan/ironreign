import React, { useEffect, useMemo, useRef, useState } from "react";
import { pentatonicSynth, playCue } from "../../audio/pentatonicSynth";
import { getSceneArtUrl, resolvePortraitArtKey } from "../../ink/artAssets";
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
  onStartCampaign: (opts: {
    scenarioId: string;
    seed: number;
    playerCharId: string;
    customCharacters: CustomCharacterInput[];
  }) => void;
}

const TRACK_LABELS: Record<TrackId, string> = {
  court: "庙堂官军",
  sect: "武林门派",
  merchant: "天下商帮",
  outlaw: "绿林暗影",
};

const TRACK_FLAVOR: Record<TrackId, { tagline: string; color: string }> = {
  sect: { tagline: "剑问江湖 · 宗门绝学", color: "#8cc4df" },
  court: { tagline: "整军经武 · 问鼎庙堂", color: "#f08575" },
  merchant: { tagline: "纵横商路 · 富甲九州", color: "#f2cf84" },
  outlaw: { tagline: "暗影奇袭 · 绿林啸聚", color: "#9fd6b0" },
};

const OUTFIT_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "sect_robe", label: "宗门道袍" },
  { value: "wandering_swordsman", label: "游侠劲装" },
  { value: "court_official", label: "朝堂儒服" },
  { value: "general_armor", label: "明光重铠" },
  { value: "merchant_silk", label: "商帮锦袍" },
  { value: "outlaw_leader", label: "绿林豪装" },
  { value: "shadow_assassin", label: "暗影夜行衣" },
];

const ACCESSORY_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "", label: "无佩饰" },
  { value: "jade_pendant", label: "温润玉佩" },
  { value: "gold_hairpin", label: "金钗步摇" },
  { value: "scar_eyepatch", label: "侠客眼罩" },
  { value: "iron_mask", label: "玄铁面具" },
];

function previewCustomAsCharacter(input: CustomCharacterInput): Character {
  return {
    id: input.id ?? "custom_preview",
    name: input.name || "无名豪杰",
    courtesyName: input.courtesyName,
    gender: input.gender,
    age: input.age,
    alive: true,
    isCore: true,
    bio: input.bio || "自建豪杰，初出茅庐。",
    stats: input.stats,
    arts: input.arts,
    personality: input.personality,
    track: input.track,
    orgId: input.orgId ?? null,
    rank: input.rank ?? 0,
    title: "布衣侠士",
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
  onStartCampaign,
}) => {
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
  const [customName, setCustomName] = useState<string>("顾长风");
  const [customCourtesy, setCustomCourtesy] = useState<string>("青崖");
  const [customGender, setCustomGender] = useState<"male" | "female">("male");
  const [customAge, setCustomAge] = useState<number>(22);
  const [customTrack, setCustomTrack] = useState<TrackId>("sect");
  const [customLocId, setCustomLocId] = useState<string>("loc_taihu");
  const [customBio, setCustomBio] = useState<string>(
    "少游九州山河，佩剑听风，誓于乱世之中开一番铁血气象。"
  );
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
    beardStyle: 0,
    skinTone: 1,
    hairStyle: 1,
    hairColor: 0,
    outfitStyle: "wandering_swordsman",
    accessory: "",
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

  const combinedCharacters = useMemo(() => {
    const roster = bundle?.roster.characters ?? [];
    const customList = customCharacters.map((cc, idx) =>
      previewCustomAsCharacter({
        ...cc,
        id: cc.id ?? `custom_${idx + 1}`,
      })
    );
    return [...customList, ...roster];
  }, [bundle, customCharacters]);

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

  const workshopPreviewInput: CustomCharacterInput = useMemo(
    () => ({
      id: `custom_${customName.trim() || "hero"}_${customCharacters.length + 1}`.replace(
        /[^a-zA-Z0-9_-]/g,
        "x"
      ),
      name: customName.trim() || "无名豪杰",
      courtesyName: customCourtesy.trim() || undefined,
      gender: customGender,
      age: customAge,
      bio: customBio.trim() || "草莽起家，志在四方。",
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
      customName,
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
    ]
  );

  const previewChar = useMemo(
    () => previewCustomAsCharacter(workshopPreviewInput),
    [workshopPreviewInput]
  );

  const handleSaveCustom = async () => {
    const valid = validateCustomCharacterInput(workshopPreviewInput);
    if (!valid.ok) {
      setWorkshopMsg(`校验未通过：${valid.errors.join("；")}`);
      playCue("alert");
      return;
    }
    const nextList = [workshopPreviewInput, ...customCharacters];
    await onSaveCustomCharacters(selectedPackId, nextList);
    setSelectedCharId(workshopPreviewInput.id ?? "");
    setWorkshopMsg(`已铸造自建豪杰「${workshopPreviewInput.name}」，可直接执剑入局！`);
    setSetupMode("legends");
    playCue("seal_stamp");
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
        setModStatus("导入失败：所选 JSON 文件中缺少 manifest.json。");
        return;
      }
      const parsed = JSON.parse(manifestRaw) as { id?: string };
      const packId = parsed.id || `mod_${Date.now()}`;
      platformBridge.importBrowserMod(packId, fileMap);
      await onRefreshPacks();
      onSelectPack(packId);
      setModStatus(`已导入外部模组「${packId}」。`);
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
      {/* Full-bleed animated Northern Song key art backdrop */}
      <div
        className="ir-title-hero-bg"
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
                    <span>{activePackMeta?.name ?? "大胤末年·九州割据"}</span>
                    <span>·</span>
                    <span>{bundle ? `胤历 ${bundle.manifest.startYear} 年` : "九州风云"}</span>
                  </span>
                  <h1 className="ir-title-brush">
                    <span className="ir-title-chop" style={{ width: 42, height: 42, fontSize: 15 }} aria-hidden="true">
                      铁血
                    </span>
                    <span>铁血之治</span>
                  </h1>
                  <div className="ir-title-subline">IRON REIGN · 九州水墨长卷</div>
                  <div className="ir-title-divider" />
                </div>

                {packError && (
                  <div className="ir-error-banner" data-testid="pack-error-banner">
                    剧本包校验失败：{packError}
                  </div>
                )}

                <nav className="ir-game-menu" aria-label="主菜单" data-testid="title-game-menu">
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
                    <span>踏入九州</span>
                    <span className="ir-menu-sub">新开征程 · 择主入局 →</span>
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
                    <span>再续前缘</span>
                    <span className="ir-menu-sub">读取旧档 · 档卷管理</span>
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
                    <span>捏将立传</span>
                    <span className="ir-menu-sub">自建豪杰 · 丹青工坊</span>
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
                    <span>剧本卷宗</span>
                    <span className="ir-menu-sub">
                      {activePackMeta ? activePackMeta.name : "剧本与模组"}
                    </span>
                  </button>
                </nav>
              </div>

              {/* Right Vertical Ink Couplet (floats cleanly in upper-right misty sky) */}
              <aside className="ir-landing-couplet" aria-hidden="true">
                <span>九州风云起乱世 · 庙堂江湖一局棋</span>
              </aside>
            </div>

            {/* Minimalist Whisper Footer */}
            <footer className="ir-landing-footer">
              <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <span>
                  {bundle
                    ? `当前卷宗：${activePackMeta?.name ?? bundle.manifest.name} · ${Object.keys(bundle.geography.regions).length} 州 ${bundle.geography.locations.length} 据点 ${combinedCharacters.length} 豪杰`
                    : "正在展开九州画卷…"}
                </span>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <button
                  type="button"
                  className="ir-whisper-btn"
                  onClick={toggleMute}
                  data-testid="title-audio-toggle-btn"
                >
                  {muted ? "雅乐：静" : "雅乐：鸣"}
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
                  v{APP_VERSION} · 更新日志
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
                ← 返回题首
              </button>
              <div className="ir-title-chop" aria-hidden="true">
                择主
              </div>
              <div>
                <div style={{ fontSize: 22, fontWeight: 700, letterSpacing: "0.14em", color: "#fbf3e3" }}>
                  九州开卷 · 择主入局
                </div>
                <div style={{ fontSize: 12, color: "rgba(235, 222, 198, 0.76)", marginTop: 1 }}>
                  {activePackMeta?.name ?? "大胤末年·九州割据"} · 择一时代剧本与豪杰身份，即刻踏入九州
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
                剧本卷宗 / 天命种
              </button>
              <SealStampButton
                label="执剑入局 · 启程"
                onClick={launchCampaign}
                disabled={!bundle || loadingPack || !activeCharId}
                testId="start-campaign-btn"
              />
            </div>
          </div>

          {packError && (
            <div className="ir-error-banner" data-testid="pack-error-banner">
              剧本包校验失败：{packError}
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

          <div className="ir-title-grid">
            {/* Left Column: Hero Spotlight + Era Scenario Cards */}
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
                            字{selectedChar.courtesyName}
                          </span>
                        ) : null}
                      </div>
                      <div
                        style={{
                          color: TRACK_FLAVOR[selectedChar.track].color,
                          fontWeight: 700,
                          marginTop: 2,
                          fontSize: 12,
                        }}
                      >
                        {TRACK_LABELS[selectedChar.track]} · {TRACK_FLAVOR[selectedChar.track].tagline}
                      </div>
                      <div style={{ color: "rgba(235, 222, 198, 0.78)", marginTop: 2, fontSize: 11.5 }}>
                        {selectedChar.age}岁 · 起始据点：
                        <strong style={{ color: "#f2cf84" }}>
                          {bundle?.geography.locations.find((l) => l.id === selectedChar.locationId)?.name ??
                            selectedChar.locationId}
                        </strong>
                      </div>
                      <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 3 }}>
                        {(
                          [
                            ["武", selectedChar.stats.martial],
                            ["统", selectedChar.stats.command],
                            ["智", selectedChar.stats.intellect],
                            ["政", selectedChar.stats.politics],
                            ["魅", selectedChar.stats.charm],
                          ] as const
                        ).map(([lbl, val]) => (
                          <div key={lbl} className="ir-stat-row">
                            <span style={{ color: "#d6b268", fontWeight: 700 }}>{lbl}</span>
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
                  时代剧本择定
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
                        <strong style={{ fontSize: 15, color: "#fbf3e3" }}>「{sc.name}」</strong>
                        <span className="ir-badge">{sc.mode === "canonical" ? "史诗定局" : "随机洗牌"}</span>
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
                    四轨传世名主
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
                    九州全谱 ({combinedCharacters.length}人)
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
                    自建豪杰工坊
                  </button>
                </div>
                <span style={{ fontSize: 12, color: "rgba(235, 222, 198, 0.72)" }}>
                  {setupMode === "legends"
                    ? "精选四轨代表人物，双击可直接启程"
                    : setupMode === "roster"
                    ? "九州百余名士皆可扮演"
                    : "丹青塑像 · 自定义五维六艺"}
                </span>
              </div>

              {setupMode === "legends" ? (
                <div className="ir-legend-grid" data-testid="curated-legends-grid">
                  {curatedLegends.map((c) => {
                    const isSel = c.id === activeCharId;
                    const flavor = TRACK_FLAVOR[c.track];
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
                                自建
                              </span>
                            )}
                          </div>
                          <div style={{ fontSize: 11.5, fontWeight: 700, color: flavor.color }}>
                            {TRACK_LABELS[c.track]} · {locName}
                          </div>
                          <div style={{ fontSize: 11, color: "rgba(235, 222, 198, 0.82)" }}>
                            {flavor.tagline}
                          </div>
                          <div style={{ fontSize: 11, color: "#f2cf84" }}>
                            武{c.stats.martial} · 统{c.stats.command} · 智{c.stats.intellect} · 魅{c.stats.charm}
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
                      placeholder="搜寻姓名、字号、平生…"
                      value={searchText}
                      onChange={(e) => setSearchText(e.target.value)}
                      style={{ width: 185 }}
                      data-testid="roster-search-input"
                    />
                    <select
                      className="ir-select"
                      value={trackFilter}
                      onChange={(e) => setTrackFilter(e.target.value as "all" | TrackId)}
                      data-testid="roster-track-filter"
                    >
                      <option value="all">四轨全录</option>
                      <option value="court">庙堂官军</option>
                      <option value="sect">武林门派</option>
                      <option value="merchant">天下商帮</option>
                      <option value="outlaw">绿林暗影</option>
                    </select>
                    <select
                      className="ir-select"
                      value={regionFilter}
                      onChange={(e) => setRegionFilter(e.target.value)}
                    >
                      <option value="all">九州全境</option>
                      {(bundle?.geography.regions ?? []).map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                    <label style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 5, color: "rgba(235,222,198,0.85)" }}>
                      <input
                        type="checkbox"
                        checked={coreOnly}
                        onChange={(e) => setCoreOnly(e.target.checked)}
                      />
                      仅看核心名士
                    </label>
                    <span style={{ fontSize: 12, color: "#d6b268", marginLeft: "auto" }}>
                      共筛选 {filteredCharacters.length} 位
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
                                  自建
                                </span>
                              )}
                            </div>
                            <div style={{ fontSize: 11, color: "#d6b268" }}>
                              {TRACK_LABELS[c.track]} · {c.age}岁
                            </div>
                            <div style={{ fontSize: 11, color: "rgba(235, 222, 198, 0.78)" }}>
                              武{c.stats.martial} · 统{c.stats.command} · 智{c.stats.intellect}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </>
              ) : (
                /* Custom Character Workshop */
                <div style={{ display: "grid", gridTemplateColumns: "220px 1fr", gap: 14, overflowY: "auto" }}>
                  <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 10 }}>
                    <PortraitCanvas character={previewChar} width={180} height={216} />
                    <div style={{ width: "100%", display: "flex", flexDirection: "column", gap: 6, fontSize: 12 }}>
                      <label>
                        衣冠形制：
                        <select
                          className="ir-select"
                          style={{ width: "100%" }}
                          value={customGene.outfitStyle}
                          onChange={(e) => setCustomGene({ ...customGene, outfitStyle: e.target.value })}
                        >
                          {OUTFIT_OPTIONS.map((o) => (
                            <option key={o.value} value={o.value}>
                              {o.label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        面容配饰：
                        <select
                          className="ir-select"
                          style={{ width: "100%" }}
                          value={customGene.accessory ?? ""}
                          onChange={(e) => setCustomGene({ ...customGene, accessory: e.target.value || undefined })}
                        >
                          {ACCESSORY_OPTIONS.map((a) => (
                            <option key={a.value} value={a.value}>
                              {a.label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4 }}>
                        <label>
                          脸型 {customGene.faceShape}
                          <input
                            type="range"
                            min={0}
                            max={4}
                            value={customGene.faceShape}
                            onChange={(e) => setCustomGene({ ...customGene, faceShape: Number(e.target.value) })}
                            style={{ width: "100%" }}
                          />
                        </label>
                        <label>
                          眉宇 {customGene.browStyle}
                          <input
                            type="range"
                            min={0}
                            max={4}
                            value={customGene.browStyle}
                            onChange={(e) => setCustomGene({ ...customGene, browStyle: Number(e.target.value) })}
                            style={{ width: "100%" }}
                          />
                        </label>
                        <label>
                          须髯 {customGene.beardStyle}
                          <input
                            type="range"
                            min={0}
                            max={3}
                            value={customGene.beardStyle}
                            onChange={(e) => setCustomGene({ ...customGene, beardStyle: Number(e.target.value) })}
                            style={{ width: "100%" }}
                          />
                        </label>
                        <label>
                          肤色 {customGene.skinTone}
                          <input
                            type="range"
                            min={0}
                            max={3}
                            value={customGene.skinTone}
                            onChange={(e) => setCustomGene({ ...customGene, skinTone: Number(e.target.value) })}
                            style={{ width: "100%" }}
                          />
                        </label>
                      </div>
                    </div>
                  </div>

                  <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 8 }}>
                      <label style={{ fontSize: 12 }}>
                        姓名 *
                        <input
                          className="ir-input"
                          style={{ width: "100%" }}
                          value={customName}
                          onChange={(e) => setCustomName(e.target.value)}
                          data-testid="custom-name-input"
                        />
                      </label>
                      <label style={{ fontSize: 12 }}>
                        表字
                        <input
                          className="ir-input"
                          style={{ width: "100%" }}
                          value={customCourtesy}
                          onChange={(e) => setCustomCourtesy(e.target.value)}
                        />
                      </label>
                      <label style={{ fontSize: 12 }}>
                        性别
                        <select
                          className="ir-select"
                          style={{ width: "100%" }}
                          value={customGender}
                          onChange={(e) => setCustomGender(e.target.value as "male" | "female")}
                        >
                          <option value="male">男</option>
                          <option value="female">女</option>
                        </select>
                      </label>
                      <label style={{ fontSize: 12 }}>
                        年龄 ({customAge}岁)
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
                        出身路线
                        <select
                          className="ir-select"
                          style={{ width: "100%" }}
                          value={customTrack}
                          onChange={(e) => setCustomTrack(e.target.value as TrackId)}
                          data-testid="custom-track-select"
                        >
                          <option value="court">庙堂官军</option>
                          <option value="sect">武林门派</option>
                          <option value="merchant">天下商帮</option>
                          <option value="outlaw">绿林暗影</option>
                        </select>
                      </label>
                      <label style={{ fontSize: 12 }}>
                        起家据点
                        <select
                          className="ir-select"
                          style={{ width: "100%" }}
                          value={effectiveWorkshopLoc}
                          onChange={(e) => setCustomLocId(e.target.value)}
                          data-testid="custom-location-select"
                        >
                          {(bundle?.geography.locations ?? []).map((l) => (
                            <option key={l.id} value={l.id}>
                              {l.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    <label style={{ fontSize: 12 }}>
                      平生列传
                      <textarea
                        className="ir-textarea"
                        rows={2}
                        style={{ width: "100%" }}
                        value={customBio}
                        onChange={(e) => setCustomBio(e.target.value)}
                      />
                    </label>

                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                      <div className="ir-aged-card" style={{ padding: 8, fontSize: 12 }}>
                        <strong>五维能力 (1–100)</strong>
                        {(
                          [
                            ["martial", "武力"],
                            ["command", "统率"],
                            ["intellect", "智谋"],
                            ["politics", "政治"],
                            ["charm", "魅力"],
                          ] as const
                        ).map(([key, label]) => (
                          <div key={key} style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 4 }}>
                            <span style={{ width: 42 }}>
                              {label} {customStats[key]}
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
                        ))}
                      </div>

                      <div className="ir-aged-card" style={{ padding: 8, fontSize: 12 }}>
                        <strong>六艺阶位 (1–5)</strong>
                        {(
                          [
                            ["combat", "武艺"],
                            ["tactics", "军学"],
                            ["commerce", "商算"],
                            ["governance", "筑政"],
                            ["rhetoric", "纵横"],
                            ["stealth", "暗影"],
                          ] as const
                        ).map(([key, label]) => (
                          <div key={key} style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 3 }}>
                            <span style={{ width: 48 }}>
                              {label} {customArts[key]}阶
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
                      <span>特征印记：</span>
                      {(
                        [
                          ["scar_face", "刀疤威慑"],
                          ["broken_arm", "独臂奇侠"],
                          ["internal_wound", "内伤宿疾"],
                        ] as const
                      ).map(([tid, label]) => (
                        <label key={tid} style={{ display: "flex", alignItems: "center", gap: 4 }}>
                          <input
                            type="checkbox"
                            checked={customTraits.includes(tid)}
                            onChange={() => handleToggleTrait(tid)}
                          />
                          {label}
                        </label>
                      ))}
                    </div>

                    <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginTop: 4 }}>
                      <SealStampButton
                        label="保存自建豪杰"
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
          aria-label="剧本卷宗与模组"
          data-testid="mods-modal"
          style={{ zIndex: 65 }}
        >
          <div
            className="ir-woodblock-panel ir-modal-card"
            style={{ width: "min(640px, 94vw)" }}
          >
            <div className="ir-modal-header">
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <h2 className="ir-modal-title">剧本卷宗 · 模组与天命种</h2>
                <span className="ir-badge">IronScript 解释器驱动</span>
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
                合卷
              </button>
            </div>

            <div className="ir-modal-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <div className="ir-aged-card" style={{ padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <strong style={{ fontSize: 14 }}>选用剧本卷宗（官方正统 / 外部模组）</strong>
                  <button
                    type="button"
                    className="ir-ink-btn"
                    onClick={() => {
                      playCue("wood_clack");
                      void onRefreshPacks();
                    }}
                    data-testid="refresh-packs-btn"
                  >
                    刷新卷宗目录
                  </button>
                </div>

                <select
                  className="ir-select"
                  value={selectedPackId}
                  onChange={(e) => {
                    playCue("wood_clack");
                    onSelectPack(e.target.value);
                  }}
                  data-testid="pack-selector"
                >
                  {packs.map((p) => (
                    <option key={p.id} value={p.id}>
                      [{p.source === "builtin" ? "正统" : "模组"}] {p.name} (v{p.version})
                    </option>
                  ))}
                </select>

                <div style={{ fontSize: 12.5, color: "#4E463D", lineHeight: 1.55 }}>
                  {bundle
                    ? `${bundle.manifest.description}（含 ${Object.keys(bundle.geography.regions).length} 州 · ${bundle.geography.locations.length} 据点 · ${combinedCharacters.length} 人物）`
                    : "正在加载剧本卷宗…"}
                </div>
              </div>

              <div className="ir-aged-card" style={{ padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
                <strong style={{ fontSize: 14 }}>导入自定义剧本模组 & 随机天命种</strong>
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
                      导入外部模组 (.json)
                    </button>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <label htmlFor="campaign-seed-input" style={{ fontSize: 13, fontWeight: 700 }}>
                      天命种：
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
                      随机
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
                  label="确认并进入择主"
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
