import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { findCharacters, findLocations, findOrgs } from "../../src/sim/interpreter/scope";
import {
  SchemaValidationException,
  validateCustomCharacterInput,
  validateEventFileData,
  validateNarrativeBank,
  validatePackBundle,
} from "../../src/sim/interpreter/schema";
import { evaluateTrigger } from "../../src/sim/interpreter/trigger";
import {
  evaluateEligibleEvents,
  resumeContinuation,
  startEvent,
  submitChoice,
} from "../../src/sim/interpreter/vm";
import {
  buildPackBundleFromRawFiles,
  createWorldFromPack,
  injectCustomCharacter,
} from "../../src/sim/packLoader";
import { DeterministicRNG } from "../../src/sim/rng";
import type { CustomCharacterInput, EventScript, PackBundle, SimHooks } from "../../src/sim/types";

const DAYIN_PACK_DIR = path.resolve(__dirname, "../../packs/dayin-core");

function loadDayinRawFiles(): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (dir: string, relBase: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.name.endsWith(".json")) {
        files[rel] = fs.readFileSync(full, "utf8");
      }
    }
  };
  walk(DAYIN_PACK_DIR, "");
  return files;
}

function makeSyntheticModRawFiles(): Record<string, string> {
  const makeGene = (seed: number) => ({
    faceShape: seed % 4,
    eyeStyle: seed % 4,
    browStyle: seed % 4,
    noseStyle: seed % 4,
    mouthStyle: seed % 4,
    hairStyle: seed % 5,
    beardStyle: seed % 4,
    skinTone: seed % 3,
    hairColor: seed % 3,
    outfitStyle: "knight_robe",
  });

  const manifest = {
    id: "mod_eastern_sea",
    name: "东海群岛列传",
    version: "0.2.0",
    description: "Synthetic mod pack for schema & IronScript parity testing.",
    startYear: 1130,
    startMonth: 4,
    startDay: 1,
    mapWidth: 1200,
    mapHeight: 800,
    scenarios: [
      {
        id: "mod_canonical",
        name: "海疆风云",
        description: "Synthetic mod canonical scenario",
        mode: "canonical",
        defaultPlayerCharId: "mod_hero",
        initialFlags: { mod_started: true },
        initialVars: { fame_gate: 10 },
      },
    ],
    seasonalParams: {
      spring: { months: [1, 2, 3], conscriptionThreshold: 300, minHarvestMultiplier: 0.7 },
      summer: { months: [4, 5, 6], movementMultiplier: 0.75, fireSpreadMultiplier: 0.25 },
      autumn: { months: [7, 8, 9], harvestMultiplier: 1.25, aiExpeditionWeight: 1.5 },
      winter: { months: [10, 11, 12], upkeepMultiplier: 2, iceCrossable: true },
    },
    eventFiles: ["events/mod_main.json"],
    narrativeFile: "narrative.json",
  };

  const geography = {
    regions: [
      {
        id: "reg_island",
        name: "东海沧溟",
        description: "Synthetic island region",
        climateZone: "maritime",
        pigmentTheme: { primary: "#2c5a6c", secondary: "#7aa095", accent: "#c85a32" },
        specialties: ["mod_pearl"],
        baseTaxRate: 0.08,
        troopAffinity: ["crossbow", "sword_shield"],
      },
    ],
    locations: [
      {
        id: "loc_harbor",
        name: "沧溟港",
        regionId: "reg_island",
        type: "port",
        x: 300,
        y: 400,
        description: "Port",
        ownerOrgId: "org_guild",
        rulerCharId: "mod_hero",
        population: 12000,
        basePopulationCap: 30000,
        prosperity: 70,
        order: 80,
        granary: 4000,
        treasury: 3000,
        garrisonTroops: { sword_shield: 400 },
        totalGarrison: 400,
        specialtyGoods: ["mod_pearl"],
        marketPrices: {},
        marketStock: {},
        tags: ["harbor"],
      },
      {
        id: "loc_cliff_sect",
        name: "潮音崖",
        regionId: "reg_island",
        type: "sect",
        x: 620,
        y: 350,
        description: "Cliff sect",
        ownerOrgId: "org_sect",
        rulerCharId: "mod_elder",
        population: 3000,
        basePopulationCap: 10000,
        prosperity: 55,
        order: 90,
        granary: 1500,
        treasury: 1200,
        garrisonTroops: { dead_squad: 100 },
        totalGarrison: 100,
        specialtyGoods: [],
        marketPrices: {},
        marketStock: {},
        sectManuals: ["mod_card_wave"],
        tags: ["sect_hq"],
      },
    ],
    roads: [
      { id: "mod_road_1", from: "loc_harbor", to: "loc_cliff_sect", distance: 120, terrain: "coast" },
    ],
    trails: [
      { id: "mod_trail_1", from: "loc_harbor", to: "loc_cliff_sect", distance: 90, terrain: "cliff" },
    ],
  };

  const organizations = {
    tracks: [
      { id: "court", name: "朝堂", description: "Court", ranks: [{ rank: 0, title: "卒", stipend: 10, authority: [] }] },
      { id: "sect", name: "宗门", description: "Sect", ranks: [{ rank: 0, title: "徒", stipend: 5, authority: [] }] },
      { id: "merchant", name: "商帮", description: "Merchant", ranks: [{ rank: 0, title: "伙计", stipend: 15, authority: [] }] },
      { id: "outlaw", name: "绿林", description: "Outlaw", ranks: [{ rank: 0, title: "游侠", stipend: 5, authority: [] }] },
    ],
    crossTrackRules: [],
    organizations: [
      {
        id: "org_guild",
        name: "海商盟",
        track: "merchant",
        leaderId: "mod_hero",
        hqLocationId: "loc_harbor",
        color: "#2c5a6c",
        bannerSymbol: "商",
        description: "Maritime guild",
        treasury: 5000,
        granary: 2000,
        relations: { org_sect: 40 },
        atWarWith: [],
        allies: [],
      },
      {
        id: "org_sect",
        name: "潮音派",
        track: "sect",
        leaderId: "mod_elder",
        hqLocationId: "loc_cliff_sect",
        color: "#4a775f",
        bannerSymbol: "剑",
        description: "Cliff sect",
        treasury: 2000,
        granary: 1500,
        relations: { org_guild: 40 },
        atWarWith: [],
        allies: [],
      },
    ],
  };

  const roster = {
    characters: [
      {
        id: "mod_hero",
        name: "林沧海",
        gender: "male",
        age: 26,
        health: 100,
        maxHealth: 100,
        alive: true,
        isCore: true,
        bio: "海商盟少主",
        stats: { martial: 75, command: 65, intellect: 78, politics: 72, charm: 80 },
        arts: { combat: 3, tactics: 2, commerce: 4, governance: 2, rhetoric: 3, stealth: 2 },
        traits: [],
        personality: { kingly: 50, hegemon: 30, righteous: 70, greedy: 40, martial: 60, cautious: 55, vengeful: 25 },
        wealth: 1000,
        treasures: [],
        innerArts: ["mod_inner_tide"],
        martialCards: ["mod_card_wave"],
        track: "merchant",
        orgId: "org_guild",
        rank: 2,
        concurrentTitles: [],
        locationId: "loc_harbor",
        portraitGene: makeGene(1),
        affinityToPlayer: 0,
        fame: 45,
        infamy: 0,
      },
      {
        id: "mod_elder",
        name: "苏潮音",
        gender: "female",
        age: 52,
        health: 95,
        maxHealth: 100,
        alive: true,
        isCore: true,
        bio: "潮音派掌门",
        stats: { martial: 88, command: 70, intellect: 82, politics: 60, charm: 74 },
        arts: { combat: 4, tactics: 3, commerce: 1, governance: 2, rhetoric: 3, stealth: 3 },
        traits: [],
        personality: { kingly: 40, hegemon: 20, righteous: 85, greedy: 10, martial: 80, cautious: 70, vengeful: 30 },
        wealth: 600,
        treasures: [],
        innerArts: ["mod_inner_tide"],
        martialCards: ["mod_card_wave"],
        track: "sect",
        orgId: "org_sect",
        rank: 4,
        concurrentTitles: [],
        locationId: "loc_harbor",
        portraitGene: makeGene(2),
        affinityToPlayer: 20,
        fame: 75,
        infamy: 0,
      },
    ],
    initialMemoryEdges: [],
  };

  const martialWar = {
    innerArts: [
      { id: "mod_inner_tide", name: "沧溟潮汐功", qiRegen: 2, maxQiBonus: 2, passive: "flow", description: "Inner art", tier: 2 },
    ],
    martialCards: [
      { id: "mod_card_wave", name: "惊涛一剑", apCost: 1, qiCost: 1, stance: "pojun", range: 1, damage: 22, description: "Strike", tier: 2 },
    ],
    troopTypes: [
      { id: "sword_shield", name: "海防刀盾", attack: 12, defense: 14, speed: 3, range: 1, upkeep: 2, strongAgainst: ["crossbow"], weakAgainst: ["heavy_cavalry"], canOperateRam: true, description: "Infantry" },
    ],
    stratagems: [],
    items: [
      { id: "mod_pearl", name: "东海明珠", kind: "specialty", basePrice: 120, tier: 2, affinityValue: 15, description: "Pearl" },
    ],
    traits: [],
  };

  const narrative = {
    templates: {
      "mod.event.line": "{speaker}于{location}相逢，笑道：「海阔天空，正可共谋大事。」",
      "mod.event.choice_accept": "欣然结盟，赠其东海明珠",
      "mod.event.rumor": "【九州邸报 · {year}年{month}月】闻{location}贤士与{actor}结为挚友。",
    },
  };

  const events = {
    events: [
      {
        id: "evt_mod_dynamic_meeting",
        title: "沧溟遇贤",
        category: "jianghu",
        once: true,
        priority: 90,
        trigger: {
          op: "flag_is",
          flag: "mod_started",
          value: true,
        },
        scopes: {
          guest: {
            target: "character",
            sameLocationAs: "player",
            filter: {
              op: "all",
              clauses: [
                { op: "not", clause: { op: "is_player" } },
                { op: "stat_gte", stat: "martial", value: 85 },
              ],
            },
            sortBy: "martial",
            sortOrder: "desc",
            limit: 1,
          },
        },
        steps: [
          { op: "dialogue", speakerRef: "$guest", templateKey: "mod.event.line" },
          {
            op: "choice",
            prompt: "如何回应此位异人？",
            options: [
              {
                id: "opt_ally",
                textKey: "mod.event.choice_accept",
                effects: [
                  { op: "set_flag", flag: "mod_allied", value: true },
                  { op: "modify_stat", target: "player", stat: "martial", delta: 4 },
                  { op: "add_memory", from: "$guest", to: "player", type: "saved_life", weight: 45, noteKey: "mod_bond" },
                  { op: "emit_rumor", category: "jianghu", templateKey: "mod.event.rumor", params: { actor: "$guest" }, locationRef: "player_location" },
                ],
              },
            ],
          },
        ],
      },
    ],
  };

  return {
    "manifest.json": JSON.stringify(manifest),
    "geography.json": JSON.stringify(geography),
    "organizations.json": JSON.stringify(organizations),
    "roster.json": JSON.stringify(roster),
    "martial_war.json": JSON.stringify(martialWar),
    "narrative.json": JSON.stringify(narrative),
    "events/mod_main.json": JSON.stringify(events),
  };
}

describe("M1 Pack Validation, Shuffled Chaos, Mods & IronScript VM", () => {
  it("validates packs/dayin-core/ schema counts, scenarios, events, and narrative templates", () => {
    const rawFiles = loadDayinRawFiles();
    const bundle = buildPackBundleFromRawFiles(rawFiles);
    const check = validatePackBundle(bundle);
    expect(check.ok, check.errors.map((e) => `${e.path}: ${e.message}`).join("; ")).toBe(true);

    // 5 regions
    expect(bundle.geography.regions).toHaveLength(5);

    // 34 locations: 24 city/pass/ferry + 6 sect + 4 port/stronghold
    expect(bundle.geography.locations).toHaveLength(34);
    const cityPassFerry = bundle.geography.locations.filter((l) =>
      ["city", "pass", "ferry"].includes(l.type)
    );
    const sects = bundle.geography.locations.filter((l) => l.type === "sect");
    const portsStrongholds = bundle.geography.locations.filter((l) =>
      ["port", "stronghold"].includes(l.type)
    );
    expect(cityPassFerry).toHaveLength(24);
    expect(sects).toHaveLength(6);
    expect(portsStrongholds).toHaveLength(4);

    // 120-150 characters with 30-40 core + archetype remainder
    const chars = bundle.roster.characters;
    expect(chars.length).toBeGreaterThanOrEqual(120);
    expect(chars.length).toBeLessThanOrEqual(150);
    const coreCount = chars.filter((c) => c.isCore).length;
    expect(coreCount).toBeGreaterThanOrEqual(30);
    expect(coreCount).toBeLessThanOrEqual(40);
    expect(chars.length - coreCount).toBeGreaterThanOrEqual(80);

    // Scenarios: epic_crack & shuffled_chaos
    const epicScenario = bundle.manifest.scenarios.find((s) => s.id === "epic_crack");
    const shuffledScenario = bundle.manifest.scenarios.find((s) => s.id === "shuffled_chaos");
    expect(epicScenario?.mode).toBe("canonical");
    expect(shuffledScenario?.mode).toBe("shuffled");

    // eventFiles + narrativeFile
    expect(bundle.manifest.eventFiles.length).toBeGreaterThanOrEqual(4);
    for (const ef of bundle.manifest.eventFiles) {
      const evCheck = validateEventFileData(bundle.eventFiles[ef], ef);
      expect(evCheck.ok).toBe(true);
      expect(bundle.eventFiles[ef]!.events.length).toBeGreaterThan(0);
    }
    expect(bundle.manifest.narrativeFile).toBe("narrative.json");
    expect(validateNarrativeBank(bundle.narrative).ok).toBe(true);
  });

  it("keeps 34-location geography intact in shuffled_chaos while deterministically shuffling territories/leaders/manuals/memories across seeds", () => {
    const bundle = buildPackBundleFromRawFiles(loadDayinRawFiles());
    const canonical = createWorldFromPack(bundle, { scenarioId: "epic_crack", seed: 777 });
    const shuffledA1 = createWorldFromPack(bundle, { scenarioId: "shuffled_chaos", seed: 1001 });
    const shuffledA2 = createWorldFromPack(bundle, { scenarioId: "shuffled_chaos", seed: 1001 });
    const shuffledB = createWorldFromPack(bundle, { scenarioId: "shuffled_chaos", seed: 2025 });

    // Bit-identical for identical seed
    expect(JSON.stringify(shuffledA1)).toBe(JSON.stringify(shuffledA2));

    // Geography topology & coordinates intact
    expect(Object.keys(shuffledA1.locations).sort()).toEqual(
      Object.keys(canonical.locations).sort()
    );
    expect(shuffledA1.roads).toEqual(canonical.roads);
    expect(shuffledA1.trails).toEqual(canonical.trails);
    for (const id of Object.keys(canonical.locations)) {
      const cLoc = canonical.locations[id]!;
      const sLoc = shuffledA1.locations[id]!;
      expect(sLoc.x).toBe(cLoc.x);
      expect(sLoc.y).toBe(cLoc.y);
      expect(sLoc.type).toBe(cLoc.type);
      expect(sLoc.regionId).toBe(cLoc.regionId);
    }

    // Territories, leaders, manuals, and memory edges differ across seeds / vs canonical
    const ownerSig = (w: typeof canonical) =>
      Object.keys(w.locations)
        .sort()
        .map((id) => `${id}:${w.locations[id]!.ownerOrgId ?? "none"}`)
        .join("|");
    const leaderSig = (w: typeof canonical) =>
      Object.keys(w.organizations)
        .sort()
        .map((id) => `${id}:${w.organizations[id]!.leaderId ?? "none"}`)
        .join("|");
    const manualSig = (w: typeof canonical) =>
      Object.keys(w.locations)
        .sort()
        .map((id) => `${id}:${(w.locations[id]!.sectManuals ?? []).join(",")}`)
        .join("|");
    const memSig = (w: typeof canonical) =>
      w.memoryGraph.map((m) => `${m.fromCharId}->${m.toCharId}:${m.type}`).join("|");

    expect(ownerSig(shuffledA1)).not.toBe(ownerSig(canonical));
    expect(ownerSig(shuffledA1)).not.toBe(ownerSig(shuffledB));
    expect(leaderSig(shuffledA1)).not.toBe(leaderSig(canonical));
    expect(leaderSig(shuffledA1)).not.toBe(leaderSig(shuffledB));
    expect(manualSig(shuffledA1)).not.toBe(manualSig(shuffledB));
    expect(memSig(shuffledA1)).not.toBe(memSig(canonical));
    expect(memSig(shuffledA1)).not.toBe(memSig(shuffledB));
  });

  it("loads synthetic external mod packs and custom character injections identically to dayin-core", () => {
    const modBundle: PackBundle = buildPackBundleFromRawFiles(makeSyntheticModRawFiles());
    const customHero: CustomCharacterInput = {
      id: "custom_wandering_blade",
      name: "萧无名",
      courtesyName: "沧澜",
      gender: "male",
      age: 24,
      stats: { martial: 92, command: 60, intellect: 75, politics: 55, charm: 70 },
      arts: { combat: 4, tactics: 2, commerce: 1, governance: 1, rhetoric: 2, stealth: 3 },
      personality: {
        kingly: 30,
        hegemon: 40,
        righteous: 85,
        greedy: 10,
        martial: 90,
        cautious: 50,
        vengeful: 35,
      },
      track: "outlaw",
      locationId: "loc_harbor",
      wealth: 500,
      portraitGene: {
        faceShape: 1,
        eyeStyle: 2,
        browStyle: 1,
        noseStyle: 0,
        mouthStyle: 2,
        hairStyle: 3,
        beardStyle: 0,
        skinTone: 1,
        hairColor: 0,
        outfitStyle: "wanderer_cloak",
      },
    };
    expect(validateCustomCharacterInput(customHero).ok).toBe(true);

    const modWorld = createWorldFromPack(modBundle, {
      seed: 42,
      customCharacter: customHero,
      playerCharId: "mod_hero",
    });

    expect(modWorld.packId).toBe("mod_eastern_sea");
    expect(modWorld.characters["custom_wandering_blade"]).toBeDefined();
    expect(modWorld.characters["custom_wandering_blade"]!.isCore).toBe(true);

    // Dynamic ScopeSelector in mod event should pick custom_wandering_blade (martial 92 > mod_elder 88)
    const eligible = evaluateEligibleEvents(modWorld);
    expect(eligible.length).toBe(1);
    expect(eligible[0]!.event.id).toBe("evt_mod_dynamic_meeting");
    expect(eligible[0]!.scopeBindings.guest).toBe("custom_wandering_blade");

    const startRes = startEvent(modWorld, eligible[0]!.event, eligible[0]!.scopeBindings);
    expect(startRes.status).toBe("paused_choice");
    expect(startRes.dialogueLines[0]!.speakerId).toBe("custom_wandering_blade");
    expect(startRes.dialogueLines[0]!.text).toContain("萧无名");

    const choiceRes = submitChoice(modWorld, 0);
    expect(choiceRes.status).toBe("completed");
    expect(modWorld.flags.mod_allied).toBe(true);
    expect(modWorld.characters["mod_hero"]!.stats.martial).toBe(79);
    expect(
      modWorld.memoryGraph.some(
        (m) => m.fromCharId === "custom_wandering_blade" && m.toCharId === "mod_hero"
      )
    ).toBe(true);

    // Also verify injectCustomCharacter directly on dayin-core
    const dayinBundle = buildPackBundleFromRawFiles(loadDayinRawFiles());
    const dayinWorld = createWorldFromPack(dayinBundle, { scenarioId: "epic_crack", seed: 55 });
    const targetLocId = Object.keys(dayinWorld.locations)[0]!;
    const injected = injectCustomCharacter(dayinWorld, {
      ...customHero,
      id: undefined,
      locationId: targetLocId,
      stats: { martial: 99, command: 85, intellect: 95, politics: 70, charm: 80 },
    });
    expect(dayinWorld.characters[injected.id]).toBeDefined();

    // Dynamic selector on dayin-core should discover the newly injected custom hero
    const topMartial = findCharacters(
      dayinWorld,
      {
        target: "character",
        filter: { op: "stat_gte", stat: "martial", value: 98 },
        sortBy: "martial",
        sortOrder: "desc",
        limit: 1,
      },
      { actorId: dayinWorld.playerCharId, bindings: {} }
    );
    expect(topMartial[0]?.id).toBe(injected.id);

    // Invalid custom character location throws SchemaValidationException
    expect(() =>
      injectCustomCharacter(dayinWorld, { ...customHero, locationId: "nonexistent_loc" })
    ).toThrow(SchemaValidationException);
  });

  it("evaluates TriggerExpr, ScopeSelector, SimHooks continuations, and EventVM with bit-exact determinism", () => {
    const bundle = buildPackBundleFromRawFiles(loadDayinRawFiles());

    const runPipeline = () => {
      const state = createWorldFromPack(bundle, { scenarioId: "epic_crack", seed: 8888 });
      const player = state.characters[state.playerCharId]!;
      const ally = Object.values(state.characters).find(
        (c) => c.id !== player.id && c.locationId === player.locationId
      )!;
      player.treasures.push("item_jian_qingfeng");
      player.traits.push("scar_face");
      state.vars.test_counter = 5;
      state.memoryGraph.push({
        id: "mem_test_1",
        fromCharId: ally.id,
        toCharId: player.id,
        type: "saved_life",
        weight: 50,
        noteKey: "test",
        createdYear: state.year,
        createdMonth: state.month,
        createdDay: state.day,
      });

      const ctx = {
        actorId: player.id,
        locationId: player.locationId,
        orgId: player.orgId,
        bindings: { ally: ally.id },
      };

      // Exercise TriggerExpr predicates & combinators
      const exprResult = evaluateTrigger(
        state,
        {
          op: "all",
          clauses: [
            { op: "season_in", seasons: ["spring"] },
            { op: "month_eq", month: 1 },
            { op: "year_gte", year: 1126 },
            { op: "flag_is", flag: "scenario_canonical", value: true },
            { op: "stat_gte", target: "player", stat: "martial", value: 1 },
            { op: "art_gte", target: "player", art: "combat", value: 1 },
            { op: "track_is", target: "player", track: player.track },
            { op: "rank_gte", target: "player", rank: 0 },
            { op: "has_trait", target: "player", trait: "scar_face" },
            { op: "has_item", target: "player", itemId: "item_jian_qingfeng" },
            { op: "same_location", a: "player", b: "$ally" },
            { op: "memory_exists", from: "$ally", to: "player", edgeType: "saved_life", minWeight: 40 },
            { op: "var_cmp", name: "test_counter", cmp: "gte", value: 5 },
            { op: "is_player", target: "player" },
            { op: "alive", target: "$ally" },
            { op: "personality_gte", target: "player", trait: "kingly", value: 0 },
            {
              op: "any",
              clauses: [
                { op: "not", clause: { op: "flag_is", flag: "never_set", value: true } },
              ],
            },
          ],
        },
        ctx,
        new DeterministicRNG(state.rngState)
      );
      expect(exprResult).toBe(true);

      // Exercise ScopeSelector queries
      const nearbyLocs = findLocations(
        state,
        { target: "location", sameLocationAs: "player", maxDistance: 250, sortBy: "population", sortOrder: "desc", limit: 5 },
        ctx
      );
      expect(nearbyLocs.length).toBeGreaterThanOrEqual(1);
      const richOrgs = findOrgs(
        state,
        { target: "org", sortBy: "treasury", sortOrder: "desc", limit: 3 },
        ctx
      );
      expect(richOrgs).toHaveLength(3);

      // Exercise EventVM choice + SimHooks suspension + resumeContinuation
      const customEvent: EventScript = {
        id: "evt_vm_determinism_probe",
        title: "宿命抉择",
        category: "epic",
        once: true,
        trigger: { op: "rng_lt", threshold: 1.0 },
        scopes: {
          foe: {
            target: "character",
            filter: { op: "not", clause: { op: "is_player" } },
            sortBy: "martial",
            sortOrder: "desc",
            limit: 1,
          },
        },
        steps: [
          {
            op: "bind_scope",
            as: "richestLoc",
            selector: { target: "location", sortBy: "treasury", sortOrder: "desc", limit: 1 },
          },
          {
            op: "if",
            condition: { op: "var_cmp", name: "test_counter", cmp: "eq", value: 5 },
            then: [{ op: "set_var", name: "branch_hit", value: "yes" }],
            else: [{ op: "set_var", name: "branch_hit", value: "no" }],
          },
          {
            op: "choice",
            prompt: "迎战还是罢兵？",
            options: [
              {
                id: "opt_duel",
                textKey: "迎战",
                effects: [
                  {
                    op: "start_duel",
                    enemyRef: "$foe",
                    mode: "duel",
                    onWin: [
                      { op: "modify_wealth", target: "player", delta: 250 },
                      { op: "set_flag", flag: "duel_hook_won", value: true },
                    ],
                    onLose: [{ op: "modify_health", target: "player", delta: -10 }],
                  },
                ],
              },
            ],
          },
          { op: "set_flag", flag: "post_duel_step_ran", value: true },
        ],
      };

      state.events.push(customEvent);

      let capturedHookDuel = false;
      const hooks: SimHooks = {
        onStartDuel: () => {
          capturedHookDuel = true;
        },
      };

      const matches = evaluateEligibleEvents(state);
      const probeMatch = matches.find((m) => m.event.id === "evt_vm_determinism_probe")!;
      expect(probeMatch).toBeDefined();

      const res1 = startEvent(state, probeMatch.event, probeMatch.scopeBindings, hooks);
      expect(res1.status).toBe("paused_choice");
      expect(state.vars.branch_hit).toBe("yes");

      const res2 = submitChoice(state, 0, hooks);
      expect(res2.status).toBe("suspended_hook");
      expect(capturedHookDuel).toBe(true);
      expect(state.pendingContinuation).not.toBeNull();

      const res3 = resumeContinuation(state, state.pendingContinuation!, "win", hooks);
      expect(res3.status).toBe("completed");
      expect(state.flags.duel_hook_won).toBe(true);
      expect(state.flags.post_duel_step_ran).toBe(true);

      return state;
    };

    const runA = runPipeline();
    const runB = runPipeline();

    expect(runA.rngState).toBe(runB.rngState);
    expect(JSON.stringify(runA)).toBe(JSON.stringify(runB));
  });
});
