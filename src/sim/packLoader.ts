// Manifest-driven pack/mod loader, shuffled_chaos shuffler, and custom character injector.
// Zero imports from React, DOM, Canvas, WebGL, Audio, or MyGo IPC.
// Zero hardcoded character, city, sect, or scenario IDs.

import { t } from "../i18n/core";
import {
  SchemaValidationException,
  validateCustomCharacterInput,
  validatePackBundle,
} from "./interpreter/schema";
import { DeterministicRNG } from "./rng";
import type {
  Character,
  CustomCharacterInput,
  EventScript,
  Location,
  Organization,
  PackBundle,
  Season,
  Squad,
  TrackDefinition,
  TrackId,
  TroopType,
  TroopTypeDef,
  WorldState,
} from "./types";

export interface NewWorldOptions {
  scenarioId?: string;
  seed?: number;
  playerCharId?: string;
  customCharacter?: CustomCharacterInput;
  customCharacters?: CustomCharacterInput[];
}

function deepClone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

export function resolveSeasonForMonth(
  month: number,
  seasonalParams: WorldState["seasonalParams"]
): Season {
  if (seasonalParams.spring.months.includes(month)) return "spring";
  if (seasonalParams.summer.months.includes(month)) return "summer";
  if (seasonalParams.autumn.months.includes(month)) return "autumn";
  return "winter";
}

export function buildPackBundleFromRawFiles(
  rawFiles: Record<string, string>
): PackBundle {
  const parseJson = (path: string): unknown => {
    const raw = rawFiles[path];
    if (raw === undefined) {
      throw new SchemaValidationException(`Missing required pack file "${path}"`, [
        { path, message: "file not found" },
      ]);
    }
    try {
      return JSON.parse(raw) as unknown;
    } catch (err) {
      throw new SchemaValidationException(`Invalid JSON in "${path}"`, [
        { path, message: err instanceof Error ? err.message : String(err) },
      ]);
    }
  };

  const manifest = parseJson("manifest.json") as {
    eventFiles?: string[];
    narrativeFile?: string;
  };
  const narrativePath = manifest.narrativeFile ?? "narrative.json";
  const eventFilesObj: Record<string, unknown> = {};
  if (Array.isArray(manifest.eventFiles)) {
    for (const ef of manifest.eventFiles) {
      eventFilesObj[ef] = parseJson(ef);
    }
  }

  const candidate = {
    manifest,
    geography: parseJson("geography.json"),
    organizations: parseJson("organizations.json"),
    roster: parseJson("roster.json"),
    martialWar: parseJson("martial_war.json"),
    narrative:
      rawFiles[narrativePath] !== undefined
        ? parseJson(narrativePath)
        : { templates: {} },
    eventFiles: eventFilesObj,
  };

  const result = validatePackBundle(candidate);
  if (!result.ok || !result.data) {
    throw new SchemaValidationException("Pack bundle failed schema validation", result.errors);
  }
  return result.data;
}

export function injectCustomCharacter(
  state: WorldState,
  input: CustomCharacterInput
): Character {
  const validation = validateCustomCharacterInput(input);
  if (!validation.ok || !validation.data) {
    throw new SchemaValidationException("Invalid custom character input", validation.errors);
  }

  const d = validation.data;
  if (!state.locations[d.locationId]) {
    throw new SchemaValidationException("Invalid custom character location", [
      { path: "customCharacter.locationId", message: `Unknown location "${d.locationId}"` },
    ]);
  }

  let charId = d.id && d.id.trim().length > 0 ? d.id.trim() : `custom_${Object.keys(state.characters).length + 1}`;
  if (state.characters[charId] && !d.id) {
    let suffix = 1;
    while (state.characters[`${charId}_${suffix}`]) suffix += 1;
    charId = `${charId}_${suffix}`;
  }

  const defaultCards = Object.keys(state.martialCards).slice(0, 4);
  const defaultInner = Object.keys(state.innerArts).slice(0, 1);

  const character: Character = {
    id: charId,
    name: d.name,
    ...(d.surname?.trim() ? { surname: d.surname.trim() } : {}),
    courtesyName: d.courtesyName,
    gender: d.gender,
    age: d.age,
    health: 100,
    maxHealth: 100,
    alive: true,
    isCore: true,
    bio: d.bio ?? t("sim:packLoader.defaultCustomBio"),
    stats: { ...d.stats },
    arts: { ...d.arts },
    traits: d.traits ? d.traits.slice() : [],
    personality: { ...d.personality },
    wealth: d.wealth ?? 600,
    treasures: d.treasures ? d.treasures.slice() : [],
    innerArts: d.innerArts && d.innerArts.length > 0 ? d.innerArts.slice() : defaultInner,
    martialCards:
      d.martialCards && d.martialCards.length > 0 ? d.martialCards.slice() : defaultCards,
    track: d.track,
    orgId: d.orgId !== undefined ? d.orgId : null,
    rank: d.rank ?? 0,
    concurrentTitles: [],
    locationId: d.locationId,
    homeLocationId: d.locationId,
    portraitGene: { ...d.portraitGene },
    affinityToPlayer: 0,
    fame: 25,
    infamy: 0,
    swornSiblings: [],
    heirIds: [],
    discipleIds: [],
    masterId: null,
  };

  state.characters[character.id] = character;
  return character;
}

function applyShuffledChaos(state: WorldState, rng: DeterministicRNG): void {
  const allLocs = Object.values(state.locations).sort((a, b) => a.id.localeCompare(b.id));
  const allOrgs = Object.values(state.organizations).sort((a, b) => a.id.localeCompare(b.id));
  const allChars = Object.values(state.characters).sort((a, b) => a.id.localeCompare(b.id));

  // 1. Shuffle organization territories (preserving sect vs non-sect structural role)
  const sectLocs = allLocs.filter((l) => l.type === "sect");
  const secularLocs = allLocs.filter((l) => l.type !== "sect");

  const sectOrgs = allOrgs.filter((o) => o.track === "sect");
  const secularOrgs = allOrgs.filter((o) => o.track !== "sect");

  // Shuffle sect HQs and sect manuals among sect locations
  if (sectLocs.length > 0 && sectOrgs.length > 0) {
    const shuffledSectLocs = rng.shuffle(sectLocs);
    const manualsPool = rng.shuffle(
      sectLocs.flatMap((l) => l.sectManuals ?? [])
    );
    for (const l of sectLocs) {
      l.sectManuals = [];
    }
    for (let i = 0; i < manualsPool.length; i++) {
      const targetLoc = shuffledSectLocs[i % shuffledSectLocs.length]!;
      targetLoc.sectManuals = targetLoc.sectManuals ?? [];
      targetLoc.sectManuals.push(manualsPool[i]!);
    }
    for (let i = 0; i < sectOrgs.length; i++) {
      const org = sectOrgs[i]!;
      const loc = shuffledSectLocs[i % shuffledSectLocs.length]!;
      org.hqLocationId = loc.id;
      loc.ownerOrgId = org.id;
    }
  }

  // Shuffle secular territory ownership across secular orgs
  if (secularLocs.length > 0 && secularOrgs.length > 0) {
    const originalOwners = secularLocs.map((l) => l.ownerOrgId);
    const shuffledOwners = rng.shuffle(originalOwners);
    const orgOwnedLocs = new Map<string, Location[]>();
    for (let i = 0; i < secularLocs.length; i++) {
      const loc = secularLocs[i]!;
      const newOwner = shuffledOwners[i] ?? null;
      loc.ownerOrgId = newOwner;
      if (newOwner) {
        const arr = orgOwnedLocs.get(newOwner) ?? [];
        arr.push(loc);
        orgOwnedLocs.set(newOwner, arr);
      }
    }
    for (const org of secularOrgs) {
      const owned = orgOwnedLocs.get(org.id);
      if (owned && owned.length > 0) {
        org.hqLocationId = owned[0]!.id;
      } else {
        const fallback = rng.pick(secularLocs);
        if (fallback) {
          fallback.ownerOrgId = org.id;
          org.hqLocationId = fallback.id;
        }
      }
    }
  }

  // 2. Shuffle organization leaders among core/eligible characters
  const leaderCandidates = rng.shuffle(
    allChars.filter((c) => c.isCore && c.alive)
  );
  if (leaderCandidates.length >= allOrgs.length) {
    for (let i = 0; i < allOrgs.length; i++) {
      const org = allOrgs[i]!;
      const newLeader = leaderCandidates[i]!;
      org.leaderId = newLeader.id;
      newLeader.orgId = org.id;
      newLeader.track = org.track;
      newLeader.rank = 4;
      newLeader.locationId = org.hqLocationId;
      const hq = state.locations[org.hqLocationId];
      if (hq) hq.rulerCharId = newLeader.id;
    }
  }

  // Relocate non-leader org members to an org-owned location deterministically
  for (const ch of allChars) {
    if (!ch.orgId) continue;
    const org = state.organizations[ch.orgId];
    if (!org) continue;
    if (org.leaderId === ch.id) continue;
    const orgLocs = allLocs.filter((l) => l.ownerOrgId === org.id);
    if (orgLocs.length > 0) {
      const chosen = rng.pick(orgLocs);
      if (chosen) ch.locationId = chosen.id;
    } else {
      ch.locationId = org.hqLocationId;
    }
  }

  // Ensure every owned location has a ruler if org has members
  for (const loc of allLocs) {
    if (!loc.ownerOrgId) {
      loc.rulerCharId = null;
      continue;
    }
    const org = state.organizations[loc.ownerOrgId];
    if (!org) continue;
    if (loc.id === org.hqLocationId) {
      loc.rulerCharId = org.leaderId;
    } else {
      const resident = allChars.find((c) => c.orgId === org.id && c.locationId === loc.id);
      loc.rulerCharId = resident?.id ?? org.leaderId;
    }
  }

  // 3. Shuffle initial MemoryGraph edges while preserving types & weights
  if (state.memoryGraph.length > 0 && allChars.length >= 2) {
    const charIds = allChars.map((c) => c.id);
    const shuffledFrom = rng.shuffle(charIds);
    const shuffledTo = rng.shuffle(charIds);
    state.memoryGraph = state.memoryGraph.map((edge, idx) => {
      const fromId = shuffledFrom[idx % shuffledFrom.length]!;
      let toId = shuffledTo[(idx + 1) % shuffledTo.length]!;
      if (toId === fromId) {
        toId = shuffledTo[(idx + 2) % shuffledTo.length]!;
      }
      return {
        ...edge,
        fromCharId: fromId,
        toCharId: toId,
      };
    });
  }
}

function initializeLocationsAndMarkets(state: WorldState, bundle: PackBundle): void {
  const itemList = Object.values(state.items);
  const giftOrSpecialty = itemList.filter(
    (it) => it.kind === "specialty" || it.kind === "gift" || it.kind === "weapon"
  );

  for (const loc of Object.values(state.locations)) {
    if (Object.keys(loc.marketPrices).length === 0) {
      for (const goodId of loc.specialtyGoods) {
        const item = state.items[goodId];
        const base = item ? item.basePrice : 50;
        loc.marketPrices[goodId] = Math.max(10, Math.round(base * 0.85));
        loc.marketStock[goodId] = loc.marketStock[goodId] ?? 40;
      }
      for (const item of giftOrSpecialty.slice(0, 6)) {
        if (loc.marketPrices[item.id] === undefined) {
          loc.marketPrices[item.id] = item.basePrice;
          loc.marketStock[item.id] = loc.marketStock[item.id] ?? 12;
        }
      }
    }

    const troopSum = Object.values(loc.garrisonTroops).reduce(
      (sum, n) => sum + (n ?? 0),
      0
    );
    if (troopSum === 0 && loc.totalGarrison > 0) {
      loc.garrisonTroops.sword_shield = loc.totalGarrison;
    } else if (troopSum > 0) {
      loc.totalGarrison = troopSum;
    }
  }

  if (bundle.roster.initialMemoryEdges) {
    state.memoryGraph = bundle.roster.initialMemoryEdges.map((e, idx) => ({
      id: `mem_init_${idx + 1}`,
      fromCharId: e.fromCharId,
      toCharId: e.toCharId,
      type: e.type,
      weight: e.weight,
      noteKey: e.noteKey,
      params: e.params ? { ...e.params } : undefined,
      createdYear: state.year,
      createdMonth: state.month,
      createdDay: state.day,
    }));
  }
}

function spawnInitialAmbientSquads(state: WorldState, rng: DeterministicRNG): void {
  if (state.roads.length === 0) return;
  const nonPlayerChars = Object.values(state.characters)
    .filter((c) => c.id !== state.playerCharId && c.alive)
    .sort((a, b) => a.id.localeCompare(b.id));

  const merchantCandidates = nonPlayerChars.filter((c) => c.track === "merchant");
  const martialCandidates = nonPlayerChars.filter(
    (c) => c.track === "sect" || c.track === "outlaw"
  );
  const courtCandidates = nonPlayerChars.filter((c) => c.track === "court");

  const roadByFrom = new Map<string, string[]>();
  for (const r of state.roads) {
    const a = roadByFrom.get(r.from) ?? [];
    a.push(r.to);
    roadByFrom.set(r.from, a);
    const b = roadByFrom.get(r.to) ?? [];
    b.push(r.from);
    roadByFrom.set(r.to, b);
  }

  const trySpawn = (
    ch: Character | undefined,
    kind: Squad["kind"],
    intent: Squad["intent"]
  ) => {
    if (!ch) return;
    const neighbors = roadByFrom.get(ch.locationId);
    if (!neighbors || neighbors.length === 0) return;
    const destId = rng.pick(neighbors);
    if (!destId) return;
    const fromLoc = state.locations[ch.locationId];
    if (!fromLoc) return;
    const squadId = `sq_init_${ch.id}`;
    state.squads[squadId] = {
      id: squadId,
      name: t("sim:packLoader.ambientSquadName", { name: ch.name }),
      ownerCharId: ch.id,
      orgId: ch.orgId,
      kind,
      mode: kind === "martial" || kind === "assassin" ? "martial" : "regular",
      path: [fromLoc.id, destId],
      edgeIndex: 0,
      edgeProgress: rng.next() * 0.35,
      pos: { x: fromLoc.x, y: fromLoc.y },
      destinationId: destId,
      cargo:
        kind === "caravan"
          ? { grain: 80, goods: {}, silver: 240 }
          : undefined,
      troops:
        kind === "army"
          ? [{ type: "sword_shield", count: 300, morale: 85 }]
          : undefined,
      intent,
    };
  };

  trySpawn(merchantCandidates[0], "caravan", "trade");
  trySpawn(merchantCandidates[1], "caravan", "trade");
  trySpawn(courtCandidates[0], "army", "patrol");
  trySpawn(martialCandidates[0], "martial", "patrol");
}

export function createWorldFromPack(
  rawBundle: PackBundle,
  options: NewWorldOptions = {}
): WorldState {
  const validation = validatePackBundle(rawBundle);
  if (!validation.ok || !validation.data) {
    throw new SchemaValidationException("Invalid PackBundle", validation.errors);
  }
  const bundle = deepClone(validation.data);
  const manifest = bundle.manifest;

  const scenario =
    (options.scenarioId
      ? manifest.scenarios.find((s) => s.id === options.scenarioId)
      : manifest.scenarios[0]) ?? manifest.scenarios[0]!;

  const seed = (options.seed ?? 20261213) >>> 0;
  const rng = new DeterministicRNG(seed);

  const regions: WorldState["regions"] = {};
  for (const r of bundle.geography.regions) regions[r.id] = r;

  const locations: WorldState["locations"] = {};
  for (const l of bundle.geography.locations) locations[l.id] = l;

  const tracks = {} as Record<TrackId, TrackDefinition>;
  for (const t of bundle.organizations.tracks) tracks[t.id] = t;

  const organizations: Record<string, Organization> = {};
  for (const o of bundle.organizations.organizations) organizations[o.id] = o;

  const characters: Record<string, Character> = {};
  for (const c of bundle.roster.characters) characters[c.id] = c;

  const items: WorldState["items"] = {};
  for (const it of bundle.martialWar.items) items[it.id] = it;

  const innerArts: WorldState["innerArts"] = {};
  for (const ia of bundle.martialWar.innerArts) innerArts[ia.id] = ia;

  const martialCards: WorldState["martialCards"] = {};
  for (const mc of bundle.martialWar.martialCards) martialCards[mc.id] = mc;

  const troopTypes = {} as Record<TroopType, TroopTypeDef>;
  for (const tt of bundle.martialWar.troopTypes) troopTypes[tt.id] = tt;

  const stratagems: WorldState["stratagems"] = {};
  for (const st of bundle.martialWar.stratagems) stratagems[st.id] = st;

  const traits: WorldState["traits"] = {};
  for (const tr of bundle.martialWar.traits) traits[tr.id] = tr;

  const events: EventScript[] = [];
  for (const filePath of manifest.eventFiles) {
    const fileData = bundle.eventFiles[filePath];
    if (fileData) {
      events.push(...fileData.events);
    }
  }

  const season = resolveSeasonForMonth(manifest.startMonth, manifest.seasonalParams);

  const state: WorldState = {
    packId: manifest.id,
    packVersion: manifest.version,
    scenarioId: scenario.id,
    seed,
    rngState: rng.getState(),
    year: manifest.startYear,
    month: manifest.startMonth,
    day: manifest.startDay,
    totalDays: 0,
    season,
    seasonalParams: manifest.seasonalParams,
    mapWidth: manifest.mapWidth,
    mapHeight: manifest.mapHeight,
    speed: "paused",
    autoPauseReason: null,
    playerCharId: "",
    playerSquadId: "player_squad",
    regions,
    locations,
    roads: bundle.geography.roads,
    trails: bundle.geography.trails,
    tracks,
    crossTrackRules: bundle.organizations.crossTrackRules,
    organizations,
    characters,
    ...(bundle.roster.compoundSurnames && bundle.roster.compoundSurnames.length > 0
      ? { compoundSurnames: bundle.roster.compoundSurnames.slice() }
      : {}),
    squads: {},
    memoryGraph: [],
    gazette: [],
    items,
    innerArts,
    martialCards,
    troopTypes,
    stratagems,
    traits,
    events,
    narrativeTemplates: { ...bundle.narrative.templates },
    flags: { ...(scenario.initialFlags ?? {}) },
    vars: { ...(scenario.initialVars ?? {}) },
    firedEvents: {},
    pendingEvent: null,
    pendingContinuation: null,
    pendingInterception: null,
    pendingCouncil: false,
    pendingDebate: null,
    pendingDuel: null,
    pendingBattle: null,
    pendingInheritance: null,
    endgameResult: null,
    delegationPolicies: {},
    springConscriptionByRegion: {},
    autumnHarvestModByRegion: {},
    chronicleLog: [],
    statsCounters: {
      warsDeclared: 0,
      caravansCompleted: 0,
      sectEvents: 0,
      memoryEdgesCreated: 0,
      battlesFought: 0,
      duelsFought: 0,
    },
  };

  initializeLocationsAndMarkets(state, bundle);

  if (scenario.mode === "shuffled") {
    applyShuffledChaos(state, rng);
  }

  // Inject any saved custom characters for this pack
  if (options.customCharacters) {
    for (const cc of options.customCharacters) {
      injectCustomCharacter(state, cc);
    }
  }

  let customCreated: Character | undefined;
  if (options.customCharacter) {
    customCreated = injectCustomCharacter(state, options.customCharacter);
  }

  const chosenPlayerId =
    options.playerCharId ??
    customCreated?.id ??
    scenario.defaultPlayerCharId ??
    Object.keys(state.characters).sort()[0]!;

  if (!state.characters[chosenPlayerId]) {
    throw new SchemaValidationException("Selected player character does not exist", [
      { path: "playerCharId", message: `Unknown character "${chosenPlayerId}"` },
    ]);
  }
  state.playerCharId = chosenPlayerId;

  const player = state.characters[chosenPlayerId]!;
  const playerLoc = state.locations[player.locationId]!;
  state.squads[state.playerSquadId] = {
    id: state.playerSquadId,
    name: t("sim:packLoader.playerSquadName", { name: player.name }),
    ownerCharId: player.id,
    orgId: player.orgId,
    kind:
      player.track === "merchant"
        ? "caravan"
        : player.track === "court"
        ? "army"
        : "martial",
    mode:
      player.track === "sect" || player.track === "outlaw"
        ? "martial"
        : "regular",
    path: [player.locationId],
    edgeIndex: 0,
    edgeProgress: 0,
    pos: { x: playerLoc.x, y: playerLoc.y },
    destinationId: player.locationId,
    cargo: { grain: 20, goods: {}, silver: player.wealth },
    intent: "travel",
  };

  spawnInitialAmbientSquads(state, rng);
  state.rngState = rng.getState();

  return state;
}
