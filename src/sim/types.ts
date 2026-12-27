// Pure deterministic simulation types for Iron Reign (《铁血之治》).
// Zero imports from React, DOM, Canvas, WebGL, Audio, or MyGo IPC.

export type Season = "spring" | "summer" | "autumn" | "winter";
export type TrackId = "court" | "sect" | "merchant" | "outlaw";
export type LocationType = "city" | "pass" | "ferry" | "sect" | "port" | "stronghold";
export type SettlementKind =
  | "imperial_capital"
  | "eastern_metropolis"
  | "prefecture"
  | "state"
  | "pass"
  | "river_fort"
  | "sea_port"
  | "salt_hub"
  | "academy"
  | "sect_peak"
  | "guild_hub"
  | "water_stronghold"
  | "mountain_stronghold";
export type CourtBranch = "civil" | "martial";
export type AttireTier = "green_bronze" | "crimson_silver" | "purple_gold";
export type PeerageTier = 0 | 1 | 2 | 3 | 4;
export type AssessmentGrade = "competent" | "diligent" | "outstanding";
export type HonoraryAccoladeId =
  | "zhaowen_scholar"
  | "zichen_scholar"
  | "zichen_grand_scholar"
  | "zichen_guard"
  | "huben_commander"
  | "palace_marshal"
  | "dharma_jade_slip"
  | "guardian_grandmaster"
  | "prime_equity_seal"
  | "imperial_merchant_charter"
  | "black_eagle_banner"
  | "shadow_warrant";
export type FactionOfficeId =
  | "chancellor"
  | "privy_commissioner"
  | "finance_commissioner"
  | "censor_chief"
  | "circuit_governor"
  | "transport_commissioner"
  | "judicial_commissioner"
  | "dharma_elder"
  | "scripture_dean"
  | "discipline_elder"
  | "chief_steward"
  | "voucher_auditor"
  | "caravan_warden"
  | "hall_strategist"
  | "vanguard_marshal"
  | "shadow_scout_master";
export type MemorialKind =
  | "tiger_tally_campaign"
  | "sponsor_entry"
  | "relief_transfer"
  | "request_governorship";
export type LiteraryGatheringTheme =
  | "wine_discourse"
  | "winding_stream_poetry"
  | "military_commentary";

export interface PendingCourtMemorialState {
  id: string;
  orgId: string;
  proposerCharId: string;
  challengerCharId: string;
  kind: MemorialKind;
  title: string;
  stagingLocationId?: string;
  targetLocationId?: string;
  nomineeCharId?: string;
  targetOrgId?: string;
  counselCost: number;
  meritCost?: number;
  submittedDay: number;
}

export interface BlackIronBountyContract {
  id: string;
  patronOrgId: string | null;
  contractorCharId: string;
  targetOrgId: string;
  targetLocationId: string;
  rewardSilver: number;
  escrowedSilver?: number;
  issuedDay: number;
  expiresDay: number;
  completed?: boolean;
}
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
  equipmentMastery?: Partial<Record<"weapon" | "armor" | "steed", 1 | 2 | 3>>;
  monthlySideMerit?: { monthKey: number; trade: number; domestic: number; bounty: number };
  innerArts: string[];
  equippedInnerArts?: string[];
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
  merit?: number;
  imprisoned?: boolean;
  imprisonedUntilDay?: number;
  jailbreakBonus?: number;
  intimidationBonus?: number;
  fearedCharIds?: string[];
  swornSiblings?: string[];
  heirIds?: string[];
  discipleIds?: string[];
  masterId?: string | null;
  generatedNameIndices?: { surnameIdx: number; givenIdx: number };
  /** v0.42.0 Da Yin four-axis canon fields (all optional for v0.34 save compatibility) */
  courtBranch?: CourtBranch;
  honoraryAccolade?: HonoraryAccoladeId | null;
  factionOfficeId?: FactionOfficeId | null;
  grantedPurpleGold?: boolean;
  customHonorificPrefix?: string | null;
  counselPoints?: number;
  lastAssessmentGrade?: AssessmentGrade | null;
  officeResentment?: number;
  patronCharId?: string | null;
  saltVoucherCount?: number;
  safeConductUntilByRegion?: Record<string, number>;
  recommendationOrgIds?: string[];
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
  settlementKind?: SettlementKind;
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
  lastInfiltratorOrgId?: string | null;
  lastInfiltratedDay?: number;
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
  /** Active trade embargoes imposed by other orgs: embargoerOrgId -> expiry totalDays */
  embargoedBy?: Record<string, number>;
  /** Regional monopoly charters held by merchant orgs: regionId -> expiry totalDays */
  monopolies?: Record<string, number>;
  /** Location IDs where a merchant guild has branches or a martial sect has dojos */
  branches?: string[];
  /** v0.42.0 Da Yin peerage & unique faction office holders (all optional for v0.34 compatibility) */
  peerageTier?: PeerageTier;
  customPeeragePrefix?: string | null;
  officeHolders?: Partial<Record<FactionOfficeId, string>>;
  imperialMerchantCharId?: string | null;
  guardianGrandmasterCharId?: string | null;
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
    purchaseCost?: number;
    fundedByOrg?: boolean;
    originLocationId?: string;
  };
  troops?: TroopStack[];
  intent: "patrol" | "trade" | "raid" | "reinforce" | "assassinate" | "travel";
  speedMultiplier?: number;
  loopPatrol?: boolean;
  /** Explicit target character for vendetta / assassination squads */
  targetCharId?: string;
  /** Companion / guard char IDs escorting a caravan */
  escortCharIds?: string[];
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
  | "slain_kin_or_master"
  | "patron_protege";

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
  | { op: "not_same_entity"; leftRef?: string; rightRef: string }
  | { op: "org_track_is"; orgRef?: string; track: TrackId }
  | { op: "org_at_war"; orgRef?: string; targetOrgRef?: string }
  | {
      op: "org_relation_cmp";
      orgARef?: string;
      orgBRef: string;
      cmp: "eq" | "neq" | "gt" | "gte" | "lt" | "lte";
      value: number;
    }
  | {
      op: "char_metric_cmp";
      target?: string;
      metric: "wealth" | "fame" | "infamy" | "affinity" | "health" | "age";
      cmp: "eq" | "neq" | "gt" | "gte" | "lt" | "lte";
      value: number;
    }
  | {
      op: "location_metric_cmp";
      target?: string;
      metric:
        | "prosperity"
        | "order"
        | "treasury"
        | "granary"
        | "totalGarrison"
        | "population";
      cmp: "eq" | "neq" | "gt" | "gte" | "lt" | "lte";
      value: number;
    }
  | {
      op: "personality_gte";
      target?: string;
      trait: keyof PersonalityVector;
      value: number;
    }
  | { op: "is_imprisoned"; target?: string; value?: boolean }
  | { op: "is_traveling"; value?: boolean };

export interface ScopeSelector {
  target: "character" | "location" | "org";
  filter?: TriggerExpr;
  sameLocationAs?: string;
  maxDistance?: number;
  allowImprisoned?: boolean;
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
  | { op: "modify_health"; target?: string; delta: number; lethal?: boolean }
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
      op: "grant_concurrent_title";
      target?: string;
      orgRef?: string;
      orgId?: string;
      ruleId?: string;
      titleName?: string;
      bypassCost?: boolean;
    }
  | {
      op: "modify_org_relation";
      orgARef?: string;
      orgBRef: string;
      delta: number;
    }
  | {
      op: "modify_org_resource";
      orgRef?: string;
      treasuryDelta?: number;
      granaryDelta?: number;
    }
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
      stakeKind?: DebateStakeKind;
      onWin?: EffectStmt[];
      onLose?: EffectStmt[];
    }
  | {
      op: "start_duel";
      enemyRef: string;
      mode?: "duel" | "brawl" | "escort_vip" | "night_raid";
      companionRefs?: string[];
      isSparring?: boolean;
      onWin?: EffectStmt[];
      onLose?: EffectStmt[];
      onDraw?: EffectStmt[];
    }
  | {
      op: "set_imprisoned";
      target?: string;
      imprisoned: boolean;
      durationDays?: number;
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
  allowImprisoned?: boolean;
  allowTraveling?: boolean;
  trigger: TriggerExpr;
  scopes?: Record<string, ScopeSelector>;
  steps: EffectStmt[];
}

export interface EventFileData {
  events: EventScript[];
}

// --- SimHooks, Continuations & Pending States ---

export type DebateStakeKind =
  | "discourse"
  | "recruit"
  | "alliance"
  | "scripted"
  | "battle_parley"
  | "reconcile"
  | "court_debate";

export interface DebateSpec {
  targetCharId: string;
  topicKey: string;
  stakes?: string;
  stakeKind?: DebateStakeKind;
}

export interface DuelSpec {
  enemyCharIds: string[];
  mode: "duel" | "brawl" | "escort_vip" | "night_raid";
  companionCharIds?: string[];
  locationId?: string;
  /** Friendly dojo / martial sparring: point-to-stop, never scars/cripples/executes/exiles. */
  isSparring?: boolean;
  /** Optional world-map interception context so duel victory loots raided caravan / settles ambush. */
  interceptionSquadId?: string;
  interceptionKind?: InterceptionKind;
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
  onDrawBranch?: EffectStmt[];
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

// --- Strict Typed Subsystem States (Debate, Duel, Battle, Council) ---

export type DebateLeverage =
  | "greed"
  | "old_favor"
  | "rival_fear"
  | "manual_lust";

export type DebateCardType = "favor" | "bribe" | "intimidate" | "righteous";

export interface DebateScoutEntry {
  leverages: DebateLeverage[];
  updatedDay: number;
  affinitySnapshot: number;
  memoryEdgeCount: number;
}

export interface PendingDebateState {
  targetCharId: string;
  topicKey: string;
  stakes?: string;
  stakeKind?: DebateStakeKind;
  round: number;
  maxRounds: number;
  composure: number;
  maxComposure: number;
  playerComposure?: number;
  maxPlayerComposure?: number;
  playerMomentum: number;
  discoveredLeverage: string[];
  hand: string[];
  history: Array<{
    round: number;
    card: string;
    opponentCard?: string;
    delta: number;
    counterDelta?: number;
    matched: boolean;
  }>;
  spokenHistory?: Array<{ round: number; playerLine: string; opponentLine: string; matched?: boolean }>;
  intelNotes?: string[];
  logs?: string[];
  opponentCardHistory?: string[];
  outcome?: "ongoing" | "win" | "lose";
  continuation?: EventContinuation | null;
}

export type DuelMode = "duel" | "brawl" | "escort_vip" | "night_raid";
export type DuelStance = "pojun" | "lingshe" | "xuanwu";
export type DuelPolicy = "aggressive" | "defensive" | "focus" | "feint";
export type DuelPropKind = "table" | "pillar" | "cliff" | "parapet" | "brazier";
export type DuelFateChoice = "spare" | "cripple" | "execute";

export interface DuelBoutExchange {
  step: number;
  actor: "player" | "enemy";
  kind: "clash" | "strike" | "counter" | "parry" | "finisher" | "heal" | "guard_break" | "ko";
  skillName?: string;
  damage: number;
  heal?: number;
  crit?: boolean;
  playerHpAfter: number;
  enemyHpAfter: number;
  playerSpiritAfter: number;
  enemySpiritAfter: number;
  callout: string;
}

export interface DuelBoutResult {
  bout: number;
  playerPolicy: DuelPolicy;
  enemyPolicy: DuelPolicy;
  advantage: "player" | "enemy" | "even";
  playerFinisherCardId: string | null;
  enemyFinisherCardId: string | null;
  playerDamageDealt: number;
  enemyDamageDealt: number;
  exchanges: DuelBoutExchange[];
  summary: string;
  enemyDefeatedName?: string;
  nextEnemyName?: string;
  outcome: "ongoing" | "win" | "lose" | "draw";
}

export interface DuelSan9State {
  bout: number;
  maxBouts: number;
  playerPolicy: DuelPolicy;
  enemyPolicy: DuelPolicy;
  playerSpirit: number;
  enemySpirit: number;
  maxPlayerSpirit?: number;
  maxEnemySpirit?: number;
  momentum: number;
  activeEnemyUnitId: string;
  defeatedEnemyCount: number;
  totalEnemyCount: number;
  lastBout: DuelBoutResult | null;
  boutHistory: DuelBoutResult[];
  queuedFinisherCardId: string | null;
  companionAssistUsed?: boolean;
  playerFocusCharge?: boolean;
  enemyFocusCharge?: boolean;
  playerShield?: number;
  enemyShield?: number;
  cardCooldowns?: Record<string, number>;
  enemyCardCooldowns?: Record<string, number>;
  consecutiveDefensiveBouts?: number;
}

export interface DuelUnit {
  id: string;
  charId: string | null;
  name: string;
  team: "player" | "enemy";
  isPlayer: boolean;
  isVip?: boolean;
  isTarget?: boolean;
  isGuard?: boolean;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  ap: number;
  maxAp: number;
  qi: number;
  maxQi: number;
  qiRegen: number;
  guard: number;
  martial: number;
  command?: number;
  intellect: number;
  combatArt: number;
  stealthArt: number;
  innerArts: string[];
  passives: string[];
  drawPile: string[];
  hand: string[];
  discardPile: string[];
  stunnedTurns: number;
  bleedTurns: number;
  poisonTurns?: number;
  frostSlowTurns: number;
  alive: boolean;
  koReason?: "hp" | "cliff_fall";
}

export interface DuelProp {
  id: string;
  kind: DuelPropKind;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  collapsed: boolean;
  flipped: boolean;
  lit: boolean;
  coverDir?: "N" | "E" | "S" | "W";
}

export interface DuelBurnTile {
  x: number;
  y: number;
  turnsRemaining: number;
  damage: number;
}

export interface DuelRubbleTile {
  x: number;
  y: number;
}

export interface StanceResolution {
  turn: number;
  playerStance: DuelStance;
  aiStance: DuelStance;
  winner: "player" | "enemy" | "tie";
  damageMultiplierPlayer: number;
  damageMultiplierEnemy: number;
  guardBrokenSide: "player" | "enemy" | null;
  qiGained: number;
  clashDamageDealt: number;
  summary: string;
}

export interface PendingDuelState {
  mode: DuelMode;
  isSparring?: boolean;
  turn: number;
  activeTeam?: "player" | "enemy";
  alertLevel?: number;
  alertThreshold?: number;
  reinforcementsSpawned?: number;
  locationId?: string;
  units: DuelUnit[];
  props: DuelProp[];
  burnTiles?: DuelBurnTile[];
  rubbleTiles?: DuelRubbleTile[];
  exitTiles?: Array<{ x: number; y: number }>;
  playerStance?: DuelStance | null;
  aiStance?: DuelStance | null;
  roundStanceWinner?: "player" | "enemy" | "tie" | null;
  lastStanceResolution?: StanceResolution | null;
  deckReshuffles?: number;
  logs?: string[];
  outcome?: "ongoing" | "win" | "lose" | "draw";
  chosenFate?: DuelFateChoice;
  continuation?: EventContinuation | null;
  interceptionSquadId?: string;
  interceptionKind?: InterceptionKind;
  san9?: DuelSan9State;
}

export type BattleMode = "field" | "siege";
export type WindDirection = "N" | "E" | "S" | "W";
export type CommanderStatus = "active" | "captured" | "crippled" | "dead";
export type BattleTerrain =
  | "plain"
  | "forest"
  | "river"
  | "ford"
  | "high_ground"
  | "wall"
  | "gate"
  | "camp"
  | "scorched";

export interface BattleTile {
  x: number;
  y: number;
  terrain: BattleTerrain;
  elevation: number;
  fireTurnsRemaining: number;
  scorched: boolean;
  ladderDeployed?: boolean;
  gateHp?: number;
  gateOpen?: boolean;
  campTeam?: "attacker" | "defender";
  campCut?: boolean;
}

export interface BattleUnit {
  id: string;
  team: "attacker" | "defender";
  isPlayerTeam: boolean;
  charId: string | null;
  name: string;
  troopType: TroopType;
  troops: number;
  maxTroops: number;
  x: number;
  y: number;
  moveBudget: number;
  maxMove: number;
  acted: boolean;
  hidden: boolean;
  confusedTurns: number;
  scalingWall: boolean;
  onWall: boolean;
  morale: number;
  alive: boolean;
  fireCooldownTurns?: number;
  fireCastTurn?: number;
  ambushReady?: boolean;
  moveStepsTaken?: number;
}

export type BattleFormationId = "spearhead" | "square" | "crane_wing" | "goose_flight";
export type BattleFormationCounterTag = "advantage" | "disadvantage" | "neutral";
export type BattleBondSupportKind = "sworn" | "mentor" | "savior" | "companion";

export interface BattlePreviewTacticalMeta {
  commanderAuraApplied?: boolean;
  formationTag?: BattleFormationCounterTag;
  bondKind?: BattleBondSupportKind | null;
}

export interface AiDuelChallengePrompt {
  challengerUnitId: string;
  challengerCharId: string;
  targetUnitId: string;
  targetCharId: string;
  issuedTurn: number;
}

export interface PendingBattleParleyContext {
  attackerUnitId: string;
  targetUnitId: string;
  targetCharId: string;
}

export interface CoalitionPact {
  id: string;
  targetHegemonOrgId: string;
  leaderOrgId: string;
  memberOrgIds: string[];
  formedDay: number;
  expiresDay: number;
}

export type AlliedAidTrackKind =
  | "court_expedition"
  | "sect_strike"
  | "merchant_warchest"
  | "outlaw_sabotage";

export type NemesisKind = "blood_avenger" | "worthy_rival";

export interface NemesisEntry {
  charId: string;
  kind: NemesisKind;
  originCharId?: string;
  tier: 1 | 2 | 3;
  formedDay: number;
  lastEncounterDay: number;
  activeSquadId?: string | null;
  resolved: boolean;
}

export interface PendingBattleState {
  battleType?: BattleMode;
  locationId: string;
  isSiege: boolean;
  attackerOrgId: string;
  defenderOrgId: string;
  playerTeam?: "attacker" | "defender";
  activeTeam?: "attacker" | "defender";
  turn: number;
  maxTurns?: number;
  windDir: WindDirection;
  gateHp: number;
  gateOpen: boolean;
  attackerMorale: number;
  defenderMorale: number;
  attackerCommanderId?: string | null;
  defenderCommanderId?: string | null;
  attackerCommanderStatus?: CommanderStatus;
  defenderCommanderStatus?: CommanderStatus;
  enemyCommanderStatus?: CommanderStatus;
  deputyCharId?: string | null;
  attackerSupplyCut?: boolean;
  defenderSupplyCut?: boolean;
  awaitingDuelCutIn?: boolean;
  duelCutInUsed?: boolean;
  duelCutInContext?: {
    challengerTeam: "attacker" | "defender";
    challengerCharId: string;
    targetCharId: string;
  } | null;
  stratagemPoints?: {
    attacker: number;
    defender: number;
  };
  units: BattleUnit[];
  grid: BattleTile[][];
  logs?: string[];
  outcome?: "ongoing" | "attacker_win" | "defender_win";
  stagingLocationId?: string;
  wasRetreat?: boolean;
  deferredExileLocationId?: string | null;
  deferredPlayerDefeatTarget?: string | null;
  continuation?: EventContinuation | null;
  attackerFormation?: BattleFormationId;
  defenderFormation?: BattleFormationId;
  formationSwitchedThisTurn?: boolean;
  parleyUsed?: boolean;
  pendingParley?: PendingBattleParleyContext | null;
  pendingAiDuelChallenge?: AiDuelChallengePrompt | null;
  aiDuelChallengeIssued?: boolean;
}

export type CouncilMissionCategory =
  | "trade"
  | "bandit_hunt"
  | "persuade"
  | "domestic"
  | "sect_trial"
  | "espionage"
  | "expedition";

export interface CouncilMission {
  id: string;
  orgId: string;
  category: CouncilMissionCategory;
  title: string;
  description: string;
  targetLocationId?: string;
  targetCharId?: string;
  targetOrgId?: string;
  rewardMerit: number;
  rewardSilver: number;
  deadlineDays: number;
  acceptedDay?: number;
  progressDone?: boolean;
  progressNote?: string;
  status: "available" | "accepted" | "completed" | "failed";
  issuedYear: number;
  issuedMonth: number;
}

export interface CouncilSession {
  orgId: string;
  orgName: string;
  track: TrackId;
  year: number;
  month: number;
  participants: string[];
  missions: CouncilMission[];
  activeMission: CouncilMission | null;
  canDelegate: boolean;
  ownedLocationIds: string[];
  availablePolicies: DelegationPolicy[];
}

export interface WorldCooldownStore {
  dailyFlags: Record<string, number>;
  dailyCounters: Record<string, { day: number; count: number }>;
  actionDays: Record<string, number>;
}

export interface PlayerCareerStats {
  startYear: number;
  battlesParticipated: number;
  battlesWon: number;
  duelsFought: number;
  duelsWon: number;
  debatesWon: number;
  caravansSettled: number;
}

export interface SimNotice {
  id: string;
  day: number;
  cue?: "abacus" | "seal_stamp" | "alert" | "blade_clash" | "war_drum" | "wood_clack";
  text: string;
}

export interface PackRuntimeCatalog {
  regions: Record<string, Region>;
  roads: RoadEdge[];
  trails: TrailEdge[];
  tracks: Record<TrackId, TrackDefinition>;
  crossTrackRules: CrossTrackRule[];
  items: Record<string, ItemDef>;
  innerArts: Record<string, InnerArtDef>;
  martialCards: Record<string, MartialCardDef>;
  troopTypes: Record<TroopType, TroopTypeDef>;
  stratagems: Record<string, StratagemDef>;
  traits: Record<string, TraitDef>;
  events: EventScript[];
  narrativeTemplates: Record<string, string>;
  compoundSurnames?: string[];
  locationSettlementKinds?: Record<string, SettlementKind>;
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
  organizations?: Record<string, { name?: string; description?: string; bannerSymbol?: string }>;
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
  pendingDefenseBattle?: {
    attackerOrgId: string;
    defenderOrgId: string;
    locationId: string;
    attackerSquadId: string;
    attackerCharId: string;
    troops: TroopStack[];
  } | null;
  pendingInheritance: PendingInheritanceState | null;
  endgameResult: EndgameResult | null;
  /** True once the player dismisses EndgameScrollModal via "Continue Playing" so post-victory sandbox time resumes */
  endgameAcknowledged?: boolean;
  /** Whether Month-1 council auto-pauses map travel (default false for smoother travel; opt-in) */
  autoPauseOnCouncil?: boolean;
  /** Active outlaw bounty contracts available/accepted by player */
  bountyContracts?: Array<{
    id: string;
    issuerOrgId: string;
    targetCharId: string;
    targetLocationId: string;
    rewardSilver: number;
    rewardMerit: number;
    expiresDay: number;
    accepted?: boolean;
    completed?: boolean;
  }>;
  /** Active spy/trade intel regions discovered by player */
  knownMarketRegions?: Record<string, number>;
  /** Active regional intel networks established via outlaw/house informants: regionId -> expiry totalDays */
  regionalIntelUntilByRegion?: Record<string, number>;
  /** Last season index when player sponsored public relief / feast at a location: locationId -> seasonKey */
  lastPublicReliefSeasonByLoc?: Record<string, number>;
  delegationPolicies: Record<string, DelegationPolicy>;
  springConscriptionByRegion: Record<string, number>;
  autumnHarvestModByRegion: Record<string, number>;
  chronicleLog: Array<{ year: number; month: number; day: number; text: string }>;
  councilSessions?: Record<string, CouncilSession>;
  activeMissions?: Record<string, CouncilMission>;
  debateScoutCache?: Record<string, DebateScoutEntry>;
  cooldowns?: WorldCooldownStore;
  playerCareerStats?: PlayerCareerStats;
  nextMemoryId?: number;
  recentNotices?: SimNotice[];
  activeCoalition?: CoalitionPact | null;
  coalitionCooldownUntilDay?: number;
  alliedAidCooldownByOrg?: Record<string, number>;
  sowDiscordCooldownByPair?: Record<string, number>;
  lastAnnualProdigyYear?: number;
  nemesisRegistry?: Record<string, NemesisEntry>;
  lastConfidantAidDay?: number;
  nemesisChallengeCooldownDay?: number;
  confidantJailbreakBonus?: number;
  /** v0.42.0 Da Yin optional runtime tables & canon state */
  locationSettlementKinds?: Record<string, SettlementKind>;
  pendingCourtMemorial?: PendingCourtMemorialState | null;
  blackIronBounties?: BlackIronBountyContract[];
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
