import React, { useMemo, useRef, useState } from "react";
import { playCue } from "../../audio/pentatonicSynth";
import { getSceneArtUrl } from "../../ink/artAssets";
import { platformBridge, type PackSourceInfo } from "../../platform/bridge";
import { validateCustomCharacterInput } from "../../sim/interpreter/schema";
import { APP_VERSION } from "../../version";
import type {
  Character,
  CharacterArts,
  CharacterStats,
  CustomCharacterInput,
  PackBundle,
  PortraitGene,
  TrackId,
} from "../../sim/types";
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
  { value: "jade_crown", label: "碧玉冠" },
  { value: "scar", label: "面颊刀疤" },
  { value: "eyepatch", label: "独眼眼罩" },
];

function previewCustomAsCharacter(input: CustomCharacterInput): Character {
  return {
    id: input.id ?? "custom_preview",
    name: input.name || "无名豪杰",
    courtesyName: input.courtesyName,
    gender: input.gender,
    age: input.age,
    health: 100,
    maxHealth: 100,
    alive: true,
    isCore: true,
    bio: input.bio ?? "草莽起家，志在四方。",
    stats: input.stats,
    arts: input.arts,
    traits: input.traits ?? [],
    personality: input.personality,
    wealth: input.wealth ?? 600,
    treasures: [],
    innerArts: [],
    martialCards: [],
    track: input.track,
    orgId: input.orgId ?? null,
    rank: input.rank ?? 0,
    concurrentTitles: [],
    locationId: input.locationId,
    portraitGene: input.portraitGene,
    affinityToPlayer: 100,
    fame: 25,
    infamy: 0,
  };
}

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
  const [mode, setMode] = useState<"roster" | "workshop">("roster");
  const [scenarioId, setScenarioId] = useState<string>("");
  const [seedInput, setSeedInput] = useState<string>("20261213");
  const [selectedCharId, setSelectedCharId] = useState<string>("");
  const [searchText, setSearchText] = useState<string>("");
  const [trackFilter, setTrackFilter] = useState<"all" | TrackId>("all");
  const [regionFilter, setRegionFilter] = useState<string>("all");
  const [coreOnly, setCoreOnly] = useState<boolean>(false);
  const [modStatus, setModStatus] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Custom Character Workshop form state
  const defaultLocId = bundle?.geography.locations[0]?.id ?? "loc_luodu";
  const [customName, setCustomName] = useState("沈凌风");
  const [customCourtesy, setCustomCourtesy] = useState("惊鸿");
  const [customGender, setCustomGender] = useState<"male" | "female">("male");
  const [customAge, setCustomAge] = useState(24);
  const [customBio, setCustomBio] = useState("少怀大志，仗剑游历九州，欲于乱世中立不世之功。");
  const [customTrack, setCustomTrack] = useState<TrackId>("sect");
  const [customLocId, setCustomLocId] = useState<string>(defaultLocId);
  const [customStats, setCustomStats] = useState<CharacterStats>({
    martial: 76,
    command: 64,
    intellect: 70,
    politics: 58,
    charm: 72,
  });
  const [customArts, setCustomArts] = useState<CharacterArts>({
    combat: 3,
    tactics: 2,
    commerce: 2,
    governance: 2,
    rhetoric: 2,
    stealth: 3,
  });
  const [customGene, setCustomGene] = useState<PortraitGene>({
    faceShape: 1,
    eyeStyle: 2,
    browStyle: 2,
    noseStyle: 1,
    mouthStyle: 1,
    hairStyle: 4,
    beardStyle: 1,
    skinTone: 1,
    hairColor: 0,
    outfitStyle: "wandering_swordsman",
    accessory: "",
  });
  const [customTraits, setCustomTraits] = useState<string[]>([]);
  const [workshopMsg, setWorkshopMsg] = useState<string | null>(null);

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
    const check = validateCustomCharacterInput(workshopPreviewInput);
    if (!check.ok) {
      setWorkshopMsg(`自建人物校验未通过：${check.errors.map((e) => e.message).join("；")}`);
      playCue("alert");
      return;
    }
    const id = `custom_${Date.now().toString(36)}`;
    const savedInput: CustomCharacterInput = { ...workshopPreviewInput, id };
    const updated = [savedInput, ...customCharacters];
    await onSaveCustomCharacters(selectedPackId, updated);
    setSelectedCharId(id);
    setMode("roster");
    setWorkshopMsg(`已将自建豪杰「${savedInput.name}」录入当前剧本名册！`);
    playCue("seal_stamp");
  };

  const handleImportBrowserModFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    try {
      const fileMap: Record<string, string> = {};
      for (let i = 0; i < files.length; i++) {
        const f = files[i]!;
        const rel = f.webkitRelativePath
          ? f.webkitRelativePath.split("/").slice(1).join("/")
          : f.name;
        if (rel.endsWith(".json")) {
          fileMap[rel] = await f.text();
        }
      }
      const manifestRaw = fileMap["manifest.json"];
      if (!manifestRaw) {
        throw new Error("所选模组文件缺少 manifest.json");
      }
      const parsed = JSON.parse(manifestRaw) as { id?: string };
      const packId = parsed.id?.trim();
      if (!packId) {
        throw new Error("manifest.json 缺少有效的 id 字段");
      }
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

  const parsedSeed = Number.parseInt(seedInput, 10);
  const effectiveSeed = Number.isFinite(parsedSeed) ? parsedSeed >>> 0 : 20261213;

  return (
    <div className="ir-title-screen" data-testid="title-workshop">
      {/* Full-bleed animated Northern Song key art backdrop */}
      <div
        className="ir-title-hero-bg"
        style={{ backgroundImage: `url("${getSceneArtUrl("title_hero")}")` }}
        aria-hidden="true"
      />
      <div className="ir-title-hero-scrim" aria-hidden="true" />

      {/* Cinematic Top Header */}
      <div className="ir-glass-panel ir-title-banner">
        <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
          <div className="ir-title-chop" aria-hidden="true">
            铁血
          </div>
          <div>
            <div style={{ fontSize: 30, fontWeight: 700, letterSpacing: "0.16em", color: "#fbf3e3" }}>
              《铁血之治》
              <span style={{ fontSize: 13.5, color: "#d6b268", marginLeft: 12, letterSpacing: "0.14em" }}>
                IRON REIGN · 九州水墨长卷
              </span>
            </div>
            <div style={{ fontSize: 12.5, color: "rgba(235, 222, 198, 0.78)", marginTop: 3 }}>
              庙堂、宗门、商帮、绿林四轨交错 · 宋韵山河开放世界策略角色扮演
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
              borderColor: "rgba(216, 186, 124, 0.45)",
              fontSize: 12.5,
            }}
            onClick={() => {
              playCue("wood_clack");
              onOpenChangelog();
            }}
            data-testid="title-open-changelog-btn"
            title="查看版本演进与更新日志"
          >
            v{APP_VERSION} · 更新日志
          </button>
          <button
            type="button"
            className="ir-plaque-btn"
            onClick={() => {
              playCue("wood_clack");
              onOpenSaveLoad();
            }}
            data-testid="title-open-saveload-btn"
          >
            继续旧档 / 档卷管理
          </button>
          <SealStampButton
            label="开卷问鼎 · 启程"
            onClick={() => {
              if (!bundle || !activeScenarioId || !activeCharId) return;
              onStartCampaign({
                scenarioId: activeScenarioId,
                seed: effectiveSeed,
                playerCharId: activeCharId,
                customCharacters,
              });
            }}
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
        {/* Left Column: Protagonist Spotlight + Scenario & Pack */}
        <div className="ir-glass-panel" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 12 }}>
          {/* Selected Protagonist Spotlight */}
          {selectedChar && (
            <div
              style={{
                padding: 12,
                borderRadius: 6,
                background: "linear-gradient(145deg, rgba(42, 32, 24, 0.84) 0%, rgba(22, 17, 14, 0.92) 100%)",
                border: "1px solid rgba(214, 178, 104, 0.45)",
                display: "flex",
                gap: 12,
              }}
            >
              <PortraitCanvas character={selectedChar} width={104} height={126} />
              <div style={{ flex: 1, fontSize: 12, lineHeight: 1.5, minWidth: 0 }}>
                <div style={{ fontSize: 17, fontWeight: 700, color: "#fbf3e3", letterSpacing: "0.06em" }}>
                  {selectedChar.name}
                  {selectedChar.courtesyName ? (
                    <span style={{ fontSize: 12.5, color: "#d6b268", marginLeft: 6 }}>
                      字{selectedChar.courtesyName}
                    </span>
                  ) : null}
                </div>
                <div style={{ color: "#ef8272", fontWeight: 600, marginTop: 2 }}>
                  {TRACK_LABELS[selectedChar.track]} · {selectedChar.age}岁 · 现居{" "}
                  {bundle?.geography.locations.find((l) => l.id === selectedChar.locationId)?.name ??
                    selectedChar.locationId}
                </div>
                <div style={{ marginTop: 6, display: "flex", flexDirection: "column", gap: 3 }}>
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
                <div style={{ color: "rgba(235, 222, 198, 0.78)", marginTop: 6, fontSize: 11.5 }}>
                  {selectedChar.bio}
                </div>
              </div>
            </div>
          )}

          <h3 style={{ margin: "2px 0 0", fontSize: 14.5, color: "#f2cf84", letterSpacing: "0.08em" }}>
            一 · 时代剧本择定
          </h3>
          {bundle?.manifest.scenarios.map((sc) => {
            const isSel = sc.id === activeScenarioId;
            return (
              <button
                key={sc.id}
                type="button"
                className={`ir-char-card ${isSel ? "selected" : ""}`}
                style={{ flexDirection: "column", gap: 4, padding: "10px 12px" }}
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
                <div style={{ fontSize: 11.5, color: "rgba(235, 222, 198, 0.78)", lineHeight: 1.5 }}>
                  {sc.description}
                </div>
              </button>
            );
          })}

          <hr style={{ border: "none", borderTop: "1px solid rgba(216,186,124,0.22)", width: "100%", margin: "2px 0" }} />

          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <h3 style={{ margin: 0, fontSize: 13.5, color: "#d6b268", letterSpacing: "0.06em" }}>
              二 · 剧本包与天命种
            </h3>
            <button
              type="button"
              className="ir-ink-btn"
              onClick={() => {
                playCue("wood_clack");
                void onRefreshPacks();
              }}
              data-testid="refresh-packs-btn"
            >
              刷新目录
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

          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", justifyContent: "space-between" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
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
                className="ir-ink-btn"
                onClick={() => fileInputRef.current?.click()}
                data-testid="import-mod-btn"
              >
                导入外部模组 (.json)
              </button>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <label htmlFor="campaign-seed-input" style={{ fontSize: 12, color: "rgba(235,222,198,0.8)" }}>
                天命种
              </label>
              <input
                id="campaign-seed-input"
                className="ir-input"
                style={{ width: 104, padding: "4px 8px" }}
                value={seedInput}
                onChange={(e) => setSeedInput(e.target.value)}
                data-testid="seed-input"
              />
            </div>
          </div>
          <div style={{ fontSize: 11.5, color: "rgba(235, 222, 198, 0.65)" }}>
            {bundle
              ? `当前剧本：${Object.keys(bundle.geography.regions).length} 州 · ${bundle.geography.locations.length} 据点 · ${combinedCharacters.length} 人物`
              : "正在展开九州画卷…"}
          </div>
        </div>

        {/* Right Column: Painted Portrait Gallery OR Custom Character Workshop */}
        <div className="ir-glass-panel" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 12, minHeight: 0 }}>
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <div style={{ display: "flex", gap: 8 }}>
              <button
                type="button"
                className={`ir-plaque-btn ${mode === "roster" ? "active" : ""}`}
                onClick={() => {
                  playCue("wood_clack");
                  setMode("roster");
                }}
                data-testid="tab-roster-picker"
              >
                九州名将谱 ({combinedCharacters.length}人)
              </button>
              <button
                type="button"
                className={`ir-plaque-btn ${mode === "workshop" ? "active" : ""}`}
                onClick={() => {
                  playCue("wood_clack");
                  setMode("workshop");
                }}
                data-testid="tab-custom-workshop"
              >
                自建豪杰工坊
              </button>
            </div>
            <span style={{ fontSize: 12, color: "rgba(235, 222, 198, 0.72)" }}>
              择一豪杰入主九州 · 四轨身份皆可开局
            </span>
          </div>

          {mode === "roster" ? (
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
    </div>
  );
};
