// Pure deterministic simulation types for Iron Reign (《铁血之治》).
// Zero imports from React, DOM, Canvas, WebGL, Audio, or MyGo IPC.

export type Season = "spring" | "summer" | "autumn" | "winter";
export type TrackId = "court" | "sect" | "merchant" | "outlaw";
export type LocationType = "city" | "pass" | "ferry" | "sect" | "port" | "stronghold";
export type TroopType =
  | "sword_shield"
  | "halberd"
  | "crossbow"
  | "heavy_cavalry"
  | "dead_squad";
export type GameSpeed = "paused" | "1x" | "2x" | "4x";
export type MovementMode = "regular" | "martial";

export interface CharacterStats {
  martial: number;   // 武力 1..100
  command: number;   // 统率 1..100
  intellect: number; // 智谋 1..100
  politics: number;  // 政治 1..100
  charm: number;     // 魅力 1..100
}

export interface CharacterArts {
  combat: number;     // 武艺 1..5
  tactics: number;    // 军学 1..5
  commerce: number;   // 商算 1..5
  governance: number; // 筑政 1..5
  rhetoric: number;   // 纵横 1..5
  stealth: number;    // 暗影 1..5
}

export interface PersonalityVector {
  kingly: number;    // 王道 0..100
  hegemon: number;   // 霸道 0..100
  righteous: number; // 重义 0..100
  greedy: number;    // 贪财 0..100
  martial: number;   // 嗜武 0..100
  cautious: number;  // 谨慎 0..100
  vengeful: number;  // 复仇 0..100
}

export interface ConcurrentTitle {
  track: TrackId;
  orgId: string;
  titleName: string;
  rankEquivalent: number;
  stipend: number;
  permits?: string[];
}

export interface PortraitGene {
  faceShape: number;
  eyeStyle: number;
  browStyle: number;
  noseStyle: number;
  mouthStyle: number;
  hairStyle: number;
  beardStyle: number;
  skinTone: number;
  hairColor: number;
  outfitStyle: string;
  accessory?: string;
  portraitPreset?: string;
}

export interface Character {
  id: string;
  name: string;
  surname?: string;
  courtesyName?: string;
  title?: string;
  gender: "male" | "female";
  age: number;
  health: number;
  maxHealth: number;
  alive: boolean;
  isCore: boolean;
  bio: string;
  stats: CharacterStats;
  arts: CharacterArts;
  artXp?: Partial<Record<keyof CharacterArts, number>>;
  traits: string[];
  personality: PersonalityVector;
  wealth: number;
  treasures: string[];
  equippedWeaponId?: string;
  equippedArmorId?: string;
  equippedSteedId?: string;
  innerArts: string[];
  martialCards: string[];
  track: TrackId;
  orgId: string | null;
  rank: number; // 0..4
  concurrentTitles: ConcurrentTitle[];
  locationId: string;
  homeLocationId?: string;
  portraitGene: PortraitGene;
  affinityToPlayer: number; // -100..100
  fame: number;
  infamy: number;
  swornSiblings?: string[];
  heirIds?: string[];
  discipleIds?: string[];
  masterId?: string | null;
}

export interface CustomCharacterInput {
  id?: string;
  name: string;
  surname?: string;
  courtesyName?: string;
  gender: "male" | "female";
  age: number;
  bio?: string;
  stats: CharacterStats;
  arts: CharacterArts;
  personality: PersonalityVector;
  track: TrackId;
  orgId?: string | null;
  rank?: number;
  locationId: string;
  traits?: string[];
  innerArts?: string[];
  martialCards?: string[];
  treasures?: string[];
  wealth?: number;
  portraitGene: PortraitGene;
}

export interface PigmentTheme {
  primary: string;
  secondary: string;
  accent: string;
}

export interface Region {
  id: string;
  name: string;
  description: string;
  climateZone: string;
  pigmentTheme: PigmentTheme;
  specialties: string[];
  baseTaxRate: number;
  troopAffinity: TroopType[];
}

export type DelegationPolicy =
  | "develop_economy"
  | "prepare_war"
  | "recruit_talent"
  | "maintain_order";

export interface Location {
  id: string;
  name: string;
  regionId: string;
  type: LocationType;
  x: number;
  y: number;
  description: string;
  ownerOrgId: string | null;
  rulerCharId: string | null;
  population: number;
  basePopulationCap: number;
  prosperity: number; // 0..100
  order: number;      // 0..100
  granary: number;
  treasury: number;
  garrisonTroops: Partial<Record<TroopType, number>>;
  totalGarrison: number;
  specialtyGoods: string[];
  marketPrices: Record<string, number>;
  marketStock: Record<string, number>;
  sectManuals?: string[];
  tags: string[];
  delegationPolicy?: DelegationPolicy;
}

export interface RoadEdge {
  id: string;
  from: string;
  to: string;
  distance: number;
  winterIceOnly?: boolean;
  terrain: "plain" | "mountain" | "river" | "coast" | "forest";
}

export interface TrailEdge {
  id: string;
  from: string;
  to: string;
  distance: number;
  terrain: "mountain" | "forest" | "cliff";
}

export interface GeographyData {
  regions: Region[];
  locations: Location[];
  roads: RoadEdge[];
  trails: TrailEdge[];
}

export interface RankDefinition {
  rank: number;
  title: string;
  stipend: number;
  authority: string[];
}

export interface TrackDefinition {
  id: TrackId;
  name: string;
  description: string;
  ranks: RankDefinition[];
}

export interface CrossTrackRule {
  id: string;
  name: string;
  fromTracks: TrackId[];
  toTrack: TrackId;
  isConcurrent: boolean;
  description: string;
}

export interface Organization {
  id: string;
  name: string;
  track: TrackId;
  leaderId: string | null;
  hqLocationId: string;
  color: string;
  bannerSymbol: string;
  description: string;
  treasury: number;
  granary: number;
  relations: Record<string, number>;
  atWarWith: string[];
  allies: string[];
  policy?: DelegationPolicy;
}

export interface OrganizationsData {
  tracks: TrackDefinition[];
  crossTrackRules: CrossTrackRule[];
  organizations: Organization[];
}

export interface InitialMemoryEdgeDef {
  fromCharId: string;
  toCharId: string;
  type: MemoryEdgeType;
  weight: number;
  noteKey: string;
  params?: Record<string, string | number>;
}

export interface RosterData {
  characters: Character[];
  initialMemoryEdges?: InitialMemoryEdgeDef[];
  compoundSurnames?: string[];
}

export interface InnerArtDef {
  id: string;
  name: string;
  qiRegen: number;
  maxQiBonus: number;
  passive: string;
  description: string;
  tier: number;
}

export interface MartialCardDef {
  id: string;
  name: string;
  apCost: number;
  qiCost: number;
  stance?: "pojun" | "lingshe" | "xuanwu";
  range: number;
  damage: number;
  knockback?: number;
  effect?: string;
  description: string;
  tier: number;
}

export interface TroopTypeDef {
  id: TroopType;
  name: string;
  attack: number;
  defense: number;
  speed: number;
  range: number;
  upkeep: number;
  strongAgainst: TroopType[];
  weakAgainst: TroopType[];
  canScaleWalls?: boolean;
  canOperateRam?: boolean;
  canDeployLadder?: boolean;
  description: string;
}

export interface StratagemDef {
  id: string;
  name: string;
  cost: number;
  effect: string;
  description: string;
}

export interface ItemDef {
  id: string;
  name: string;
  kind: "weapon" | "armor" | "steed" | "treasure" | "manual" | "gift" | "specialty";
  basePrice: number;
  tier: number;
  statBonus?: Partial<CharacterStats>;
  artBonus?: Partial<CharacterArts>;
  grantsCardId?: string;
  grantsInnerArtId?: string;
  affinityValue?: number;
  description: string;
}

export interface TraitDef {
  id: string;
  name: string;
  category: "scar" | "impairment" | "title" | "blessing";
  statMods?: Partial<CharacterStats>;
  artMods?: Partial<CharacterArts>;
  description: string;
}

export interface MartialWarData {
  innerArts: InnerArtDef[];
  martialCards: MartialCardDef[];
  troopTypes: TroopTypeDef[];
  stratagems: StratagemDef[];
  items: ItemDef[];
  traits: TraitDef[];
}

export interface NarrativeBank {
  templates: Record<string, string>;
}

export interface TroopStack {
  type: TroopType;
  count: number;
  morale?: number;
}

export interface Squad {
  id: string;
  name?: string;
  ownerCharId: string;
  orgId: string | null;
  kind: "army" | "caravan" | "martial" | "assassin";
  mode: MovementMode;
  path: string[];
  edgeIndex: number;
  edgeProgress: number; // 0..1
  pos: { x: number; y: number };
  destinationId: string;
  cargo?: {
    grain: number;
    goods: Record<string, number>;
    silver: number;
  };
  troops?: TroopStack[];
  intent: "patrol" | "trade" | "raid" | "reinforce" | "assassinate" | "travel";
  speedMultiplier?: number;
}

export type InterceptionKind =
  | "raid_caravan"
  | "ambush_squad"
  | "reinforce_ally"
  | "duel_encounter";

export interface PendingInterception {
  id: string;
  kind: InterceptionKind;
  playerSquadId: string;
  targetSquadId: string;
  targetCharId: string;
  pos: { x: number; y: number };
  locationId?: string;
  stealthSuccess?: boolean;
  summaryKey: string;
}

export type MemoryEdgeType =
  | "saved_life"
  | "mentored"
  | "generous_gift"
  | "betrayal"
  | "conquered_home"
  | "crippled"
  | "slain_kin_or_master";

export interface MemoryEdge {
  id: string;
  fromCharId: string;
  toCharId: string;
  type: MemoryEdgeType;
  weight: number;
  noteKey: string;
  params?: Record<string, string | number>;
  createdYear: number;
  createdMonth: number;
  createdDay: number;
}

export interface GazetteEntry {
  id: string;
  year: number;
  month: number;
  day: number;
  regionId?: string;
  locationId?: string;
  category: "war" | "jianghu" | "economy" | "politics" | "disaster" | "rumor";
  templateKey: string;
  params: Record<string, string | number>;
  text: string;
}

// --- IronScript AST ---

export type TriggerExpr =
  | { op: "all"; clauses: TriggerExpr[] }
  | { op: "any"; clauses: TriggerExpr[] }
  | { op: "not"; clause: TriggerExpr }
  | { op: "season_in"; seasons: Season[] }
  | { op: "month_eq"; month: number }
  | { op: "year_gte"; year: number }
  | { op: "flag_is"; flag: string; value: boolean }
  | { op: "stat_gte"; target?: string; stat: keyof CharacterStats; value: number }
  | { op: "art_gte"; target?: string; art: keyof CharacterArts; value: number }
  | { op: "track_is"; target?: string; track: TrackId }
  | { op: "rank_gte"; target?: string; rank: number }
  | { op: "has_trait"; target?: string; trait: string }
  | { op: "has_item"; target?: string; itemId: string }
  | { op: "location_tag"; target?: string; tag: string }
  | {
      op: "memory_exists";
      from?: string;
      to?: string;
      edgeType: MemoryEdgeType;
      minWeight?: number;
    }
  | {
      op: "var_cmp";
      name: string;
      cmp: "eq" | "neq" | "gt" | "gte" | "lt" | "lte";
      value: number | string;
    }
  | { op: "rng_lt"; threshold: number }
  | { op: "is_player"; target?: string }
  | { op: "alive"; target?: string }
  | { op: "same_location"; a?: string; b: string }
  | {
      op: "personality_gte";
      target?: string;
      trait: keyof PersonalityVector;
      value: number;
    };

export interface ScopeSelector {
  target: "character" | "location" | "org";
  filter?: TriggerExpr;
  sameLocationAs?: string;
  maxDistance?: number;
  sortBy?: string;
  sortOrder?: "asc" | "desc";
  limit?: number;
}

export interface ChoiceOption {
  id: string;
  textKey: string;
  text?: string;
  condition?: TriggerExpr;
  effects: EffectStmt[];
}

export type EffectStmt =
  | { op: "set_flag"; flag: string; value: boolean }
  | { op: "set_var"; name: string; value?: number | string; delta?: number }
  | { op: "modify_stat"; target?: string; stat: keyof CharacterStats; delta: number }
  | { op: "modify_art"; target?: string; art: keyof CharacterArts; delta: number }
  | { op: "modify_health"; target?: string; delta: number }
  | { op: "modify_wealth"; target?: string; delta: number }
  | { op: "modify_affinity"; target?: string; delta: number }
  | {
      op: "modify_location";
      target?: string;
      populationDelta?: number;
      prosperityDelta?: number;
      granaryDelta?: number;
      orderDelta?: number;
      treasuryDelta?: number;
      ownerOrgId?: string | null;
      ownerOrgRef?: string;
    }
  | { op: "add_trait"; target?: string; trait: string }
  | { op: "remove_trait"; target?: string; trait: string }
  | { op: "grant_item"; target?: string; itemId: string }
  | { op: "remove_item"; target?: string; itemId: string }
  | { op: "grant_card"; target?: string; cardId: string }
  | { op: "grant_inner_art"; target?: string; innerArtId: string }
  | {
      op: "add_memory";
      from?: string;
      to: string;
      type: MemoryEdgeType;
      weight: number;
      noteKey: string;
    }
  | {
      op: "change_track";
      target?: string;
      track: TrackId;
      orgId?: string | null;
      orgRef?: string;
      rank?: number;
      mode?: "recruit" | "retire" | "outlaw" | "direct";
    }
  | { op: "promote_rank"; target?: string; delta?: number }
  | {
      op: "emit_rumor";
      category?: GazetteEntry["category"];
      templateKey: string;
      params?: Record<string, string | number>;
      regionRef?: string;
      locationRef?: string;
    }
  | { op: "move_actor"; target?: string; locationId?: string; locationRef?: string }
  | {
      op: "spawn_squad";
      ownerRef?: string;
      kind: Squad["kind"];
      mode?: MovementMode;
      fromRef?: string;
      toRef: string;
      intent?: Squad["intent"];
      troops?: TroopStack[];
    }
  | {
      op: "dialogue";
      speakerRef?: string;
      templateKey: string;
      text?: string;
      params?: Record<string, string | number>;
    }
  | {
      op: "choice";
      promptKey?: string;
      prompt?: string;
      options: ChoiceOption[];
    }
  | {
      op: "start_debate";
      targetRef: string;
      topicKey: string;
      stakes?: string;
      onWin?: EffectStmt[];
      onLose?: EffectStmt[];
    }
  | {
      op: "start_duel";
      enemyRef: string;
      mode?: "duel" | "brawl" | "escort_vip" | "night_raid";
      companionRefs?: string[];
      onWin?: EffectStmt[];
      onLose?: EffectStmt[];
    }
  | {
      op: "start_battle";
      attackerOrgRef?: string;
      defenderOrgRef?: string;
      locationRef?: string;
      isSiege?: boolean;
      onWin?: EffectStmt[];
      onLose?: EffectStmt[];
    }
  | { op: "trigger_endgame"; track: TrackId; endingKey: string }
  | { op: "bind_scope"; as: string; selector: ScopeSelector }
  | { op: "if"; condition: TriggerExpr; then: EffectStmt[]; else?: EffectStmt[] };

export interface EventScript {
  id: string;
  title: string;
  category: "epic" | "jianghu" | "governance" | "endgame" | "ambient";
  once?: boolean;
  cooldownDays?: number;
  priority?: number;
  trigger: TriggerExpr;
  scopes?: Record<string, ScopeSelector>;
  steps: EffectStmt[];
}

export interface EventFileData {
  events: EventScript[];
}

// --- SimHooks, Continuations & Pending States ---

export interface DebateSpec {
  targetCharId: string;
  topicKey: string;
  stakes?: string;
}

export interface DuelSpec {
  enemyCharIds: string[];
  mode: "duel" | "brawl" | "escort_vip" | "night_raid";
  companionCharIds?: string[];
  locationId?: string;
  /** Friendly dojo / martial sparring: point-to-stop, never scars/cripples/executes/exiles. */
  isSparring?: boolean;
}

export interface BattleSpec {
  attackerOrgId: string;
  defenderOrgId: string;
  locationId: string;
  isSiege: boolean;
  attackerCharId?: string;
  defenderCharId?: string;
}

export interface EndgameSpec {
  track: TrackId;
  endingKey: string;
  championCharId: string;
}

export interface EventContinuation {
  eventId: string;
  stepIndex: number;
  scopeBindings: Record<string, string>;
  onWinBranch?: EffectStmt[];
  onLoseBranch?: EffectStmt[];
}

export interface SimHooks {
  onDayTick?: (state: WorldState, hooks: SimHooks) => void;
  onMonthTick?: (state: WorldState, hooks: SimHooks) => void;
  onStartDebate?: (state: WorldState, spec: DebateSpec, cont: EventContinuation) => void;
  onStartDuel?: (state: WorldState, spec: DuelSpec, cont: EventContinuation) => void;
  onStartBattle?: (state: WorldState, spec: BattleSpec, cont: EventContinuation) => void;
  onTriggerEndgame?: (state: WorldState, spec: EndgameSpec) => void;
}

export interface PendingEventChoice {
  id: string;
  textKey: string;
  resolvedText: string;
}

export interface PendingEventState {
  eventId: string;
  title: string;
  stepIndex: number;
  scopeBindings: Record<string, string>;
  dialogueLines: Array<{
    speakerId: string | null;
    speakerName: string;
    text: string;
  }>;
  promptText?: string;
  choices: PendingEventChoice[];
  filteredOptionIndices: number[];
  activeBranch?: EffectStmt[];
  branchStepIndex?: number;
}

// Forward-compatible typed slots for M2-M4 subsystems
export interface PendingDebateState {
  targetCharId: string;
  topicKey: string;
  stakes?: string;
  round: number;
  maxRounds: number;
  composure: number;
  maxComposure: number;
  playerMomentum: number;
  discoveredLeverage: string[];
  hand: string[];
  history: Array<{ round: number; card: string; delta: number; matched: boolean }>;
  spokenHistory?: Array<{ round: number; playerLine: string; opponentLine: string; matched?: boolean }>;
  continuation?: EventContinuation | null;
  [key: string]: unknown;
}

export interface PendingDuelState {
  mode: "duel" | "brawl" | "escort_vip" | "night_raid";
  turn: number;
  alertLevel?: number;
  alertThreshold?: number;
  locationId?: string;
  units: unknown[];
  props: unknown[];
  outcome?: "ongoing" | "win" | "lose" | "draw";
  continuation?: EventContinuation | null;
  [key: string]: unknown;
}

export interface PendingBattleState {
  locationId: string;
  isSiege: boolean;
  attackerOrgId: string;
  defenderOrgId: string;
  turn: number;
  windDir: "N" | "E" | "S" | "W";
  gateHp: number;
  gateOpen: boolean;
  attackerMorale: number;
  defenderMorale: number;
  units: unknown[];
  grid: unknown;
  outcome?: "ongoing" | "attacker_win" | "defender_win";
  continuation?: EventContinuation | null;
  [key: string]: unknown;
}

export interface PendingInheritanceState {
  deceasedCharId: string;
  deceasedName: string;
  candidates: Array<{
    charId: string;
    relation: "sworn_sibling" | "heir" | "disciple";
    name: string;
    inheritedWealth: number;
    inheritedItems: string[];
    inheritedCards: string[];
  }>;
}

export interface BiographyScroll {
  championCharId: string;
  championName: string;
  track: TrackId;
  endingKey: string;
  endingTitle: string;
  yearsLived: number;
  startYear: number;
  endYear: number;
  majorBattles: number;
  duelsWon: number;
  gratitudesCount: number;
  grudgesCount: number;
  summary: string;
  highlights: string[];
}

export interface EndgameResult {
  track: TrackId;
  endingKey: string;
  championCharId: string;
  year: number;
  month: number;
  biography: BiographyScroll;
}

// --- Pack Manifest, Bundle, WorldState & SaveData ---

export interface ScenarioDef {
  id: string;
  name: string;
  subtitle?: string;
  description: string;
  mode: "canonical" | "shuffled";
  defaultPlayerCharId?: string;
  initialFlags?: Record<string, boolean>;
  initialVars?: Record<string, number | string>;
}

export interface SeasonalParams {
  spring: { months: number[]; conscriptionThreshold: number; minHarvestMultiplier: number };
  summer: { months: number[]; movementMultiplier: number; fireSpreadMultiplier: number };
  autumn: { months: number[]; harvestMultiplier: number; aiExpeditionWeight: number };
  winter: { months: number[]; upkeepMultiplier: number; iceCrossable: boolean };
}

export interface PackManifest {
  id: string;
  name: string;
  version: string;
  author?: string;
  description: string;
  startYear: number;
  startMonth: number;
  startDay: number;
  mapWidth: number;
  mapHeight: number;
  scenarios: ScenarioDef[];
  seasonalParams: SeasonalParams;
  eventFiles: string[];
  narrativeFile?: string;
}

export interface PackLocaleOverlay {
  manifest?: {
    name?: string;
    description?: string;
    scenarios?: Record<string, { name?: string; subtitle?: string; description?: string }>;
  };
  regions?: Record<string, { name?: string; description?: string }>;
  locations?: Record<string, { name?: string; description?: string }>;
  tracks?: Record<string, { name?: string; description?: string; rankTitles?: string[] }>;
  crossTrackRules?: Record<string, { name?: string; description?: string }>;
  organizations?: Record<string, { name?: string; description?: string }>;
  characters?: Record<
    string,
    { name?: string; courtesyName?: string; title?: string; bio?: string }
  >;
  items?: Record<string, { name?: string; description?: string }>;
  innerArts?: Record<string, { name?: string; description?: string }>;
  martialCards?: Record<string, { name?: string; description?: string }>;
  troopTypes?: Record<string, { name?: string; description?: string }>;
  stratagems?: Record<string, { name?: string; description?: string }>;
  traits?: Record<string, { name?: string; description?: string }>;
  events?: Record<string, { title?: string }>;
  eventPrompts?: Record<string, string>;
  eventStakes?: Record<string, string>;
  memoryDetails?: Record<string, string>;
  narrative?: Record<string, string>;
}

export interface PackBundle {
  manifest: PackManifest;
  geography: GeographyData;
  organizations: OrganizationsData;
  roster: RosterData;
  martialWar: MartialWarData;
  narrative: NarrativeBank;
  eventFiles: Record<string, EventFileData>;
  locales?: Record<string, PackLocaleOverlay>;
}

export interface PackSourceInfo {
  id: string;
  name: string;
  version: string;
  source: "builtin" | "mod";
  manifestJson: string;
}

export interface WorldState {
  packId: string;
  packVersion: string;
  scenarioId: string;
  seed: number;
  rngState: number;
  year: number;
  month: number;
  day: number;
  totalDays: number;
  season: Season;
  seasonalParams: SeasonalParams;
  mapWidth: number;
  mapHeight: number;
  speed: GameSpeed;
  autoPauseReason: string | null;
  playerCharId: string;
  playerSquadId: string;
  playerCompanions?: string[];
  regions: Record<string, Region>;
  locations: Record<string, Location>;
  roads: RoadEdge[];
  trails: TrailEdge[];
  tracks: Record<TrackId, TrackDefinition>;
  crossTrackRules: CrossTrackRule[];
  organizations: Record<string, Organization>;
  characters: Record<string, Character>;
  compoundSurnames?: string[];
  squads: Record<string, Squad>;
  memoryGraph: MemoryEdge[];
  gazette: GazetteEntry[];
  items: Record<string, ItemDef>;
  innerArts: Record<string, InnerArtDef>;
  martialCards: Record<string, MartialCardDef>;
  troopTypes: Record<TroopType, TroopTypeDef>;
  stratagems: Record<string, StratagemDef>;
  traits: Record<string, TraitDef>;
  events: EventScript[];
  narrativeTemplates: Record<string, string>;
  flags: Record<string, boolean>;
  vars: Record<string, number | string>;
  firedEvents: Record<string, number>;
  pendingEvent: PendingEventState | null;
  pendingContinuation: EventContinuation | null;
  pendingInterception: PendingInterception | null;
  pendingCouncil: boolean;
  pendingDebate: PendingDebateState | null;
  pendingDuel: PendingDuelState | null;
  pendingBattle: PendingBattleState | null;
  pendingInheritance: PendingInheritanceState | null;
  endgameResult: EndgameResult | null;
  delegationPolicies: Record<string, DelegationPolicy>;
  springConscriptionByRegion: Record<string, number>;
  autumnHarvestModByRegion: Record<string, number>;
  chronicleLog: Array<{ year: number; month: number; day: number; text: string }>;
  statsCounters: {
    warsDeclared: number;
    caravansCompleted: number;
    sectEvents: number;
    memoryEdgesCreated: number;
    battlesFought: number;
    duelsFought: number;
  };
}

export type SaveKind = "manual" | "auto" | "quick";

export type AutosaveFrequency = "daily" | "monthly" | "quarterly" | "off";

export type AutosaveReasonKey =
  | "daily_tick"
  | "month_start"
  | "quarter_start"
  | "campaign_start"
  | "pre_battle"
  | "pre_duel"
  | "inheritance";

export interface SaveSnapshotMeta {
  kind: SaveKind;
  note?: string;
  reasonKey?: AutosaveReasonKey;
  track?: TrackId;
  locationId?: string;
  locationName?: string;
  orgName?: string;
  wealth?: number;
  age?: number;
  totalDays?: number;
  playerCharId?: string;
  gender?: "male" | "female";
  portraitPreset?: string;
  outfitStyle?: string;
}

export interface SaveData {
  schemaVersion: number;
  packId: string;
  packVersion: string;
  scenarioId: string;
  savedAtIso: string;
  playerName: string;
  year: number;
  month: number;
  day: number;
  rngState: number;
  worldState: WorldState;
  checksum: string;
  meta?: SaveSnapshotMeta;
}

export interface SaveSlotMeta {
  slotId: string;
  packId: string;
  packVersion: string;
  scenarioId: string;
  playerName: string;
  year: number;
  month: number;
  day: number;
  savedAtIso: string;
  meta?: SaveSnapshotMeta;
}

export interface NarrativeContext {
  state: WorldState;
  speaker?: Character;
  listener?: Character;
  location?: Location;
  org?: Organization;
}

export interface NarrativeProvider {
  renderDialogue(
    templateKey: string,
    params: Record<string, string | number>,
    ctx: NarrativeContext
  ): string;
  renderRumor(
    rumorType: string,
    params: Record<string, string | number>,
    ctx: NarrativeContext
  ): string;
  renderDispatch(
    kind: "council" | "debate" | "duel" | "battle" | "biography",
    key: string,
    params: Record<string, string | number>,
    ctx?: NarrativeContext
  ): string;
}
