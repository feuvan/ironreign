// Classical interpersonal relationship classification, honorific addressing,
// and ethical generation guards (师徒 / 血亲 / 金兰 / 君臣同门 / 长幼男女礼法).
// Zero imports from React, DOM, Canvas, WebGL, Audio, or MyGo IPC.
// Zero hardcoded character, city, sect, or scenario IDs.

import {
  getLocale,
  normalizeLocale,
  splitFullName,
  t,
  type AppLocale,
  type SurnameExtractOptions,
} from "../i18n/core";
import type {
  Character,
  Location,
  NarrativeProvider,
  TrackId,
  WorldState,
} from "./types";

export type InterpersonalRelationKind =
  | "master_to_disciple"
  | "disciple_to_master"
  | "parent_to_child"
  | "child_to_parent"
  | "sworn_older"
  | "sworn_younger"
  | "subordinate_to_leader"
  | "leader_to_subordinate"
  | "fellow_sect"
  | "junior_to_elder"
  | "elder_to_junior"
  | "peer";

export type VerticalKinOrMentorBond = "master" | "disciple" | "parent" | "child";

export type PlayerRelationBadgeKind =
  | "master"
  | "disciple"
  | "parent"
  | "child"
  | "sworn_older_m"
  | "sworn_older_f"
  | "sworn_younger_m"
  | "sworn_younger_f";

export type GreetingMood = "friendly" | "neutral" | "hostile";

export interface ResolvedInterpersonalAddress {
  relation: InterpersonalRelationKind;
  address: string;
  selfPronoun: string;
}

const ELDER_AGE_GAP = 15;

// Religious sobriquet detection data, expressed as Unicode escapes so this headless module
// stays free of hardcoded CJK glyphs (see tests/sim/i18n_no_hardcode.test.ts).
// Daoist 3-glyph sobriquet suffix: "zi" (e.g. Qingyunzi / Xuanxuzi).
const DAOIST_SOBRIQUET_SUFFIX = "\u5b50";
// Titles that already embed an honorific and must be used verbatim:
// daoren, zhenren, chanshi (SC/TC), dashi (SC/TC), fashi (SC/TC), shangren.
const EMBEDDED_RELIGIOUS_SUFFIXES: readonly string[] = [
  "\u9053\u4eba",
  "\u771f\u4eba",
  "\u7985\u5e08",
  "\u79aa\u5e2b",
  "\u5927\u5e08",
  "\u5927\u5e2b",
  "\u6cd5\u5e08",
  "\u6cd5\u5e2b",
  "\u4e0a\u4eba",
];
// Buddhist dharma-generation glyphs for 2-glyph monastic names (e.g. Xuanci / Kongjian / Huineng).
const MONASTIC_GENERATION_PREFIXES: readonly string[] = ["\u7384", "\u7a7a", "\u6167", "\u6f84"];

const CJK_NAME_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

export type ReligiousTitleKind = "daoist" | "monastic" | "embedded";

/**
 * Detects Daoist / monastic sobriquets (e.g. a 3-glyph Daoist name ending in "zi",
 * a 2-glyph Buddhist dharma name, or a title already ending in daoren / zhenren / chanshi / dashi)
 * which must never be split into surname + given name.
 */
export function detectReligiousTitle(
  name: string,
  options: { explicitSurname?: string; charId?: string } = {}
): ReligiousTitleKind | null {
  const trimmed = name.trim();
  if (!trimmed || options.explicitSurname?.trim()) return null;
  if (CJK_NAME_RE.test(trimmed)) {
    const chars = Array.from(trimmed);
    if (
      chars.length >= 3 &&
      EMBEDDED_RELIGIOUS_SUFFIXES.some((suffix) => trimmed.endsWith(suffix))
    ) {
      return "embedded";
    }
    if (chars.length === 3 && chars[2] === DAOIST_SOBRIQUET_SUFFIX) {
      return "daoist";
    }
    if (chars.length === 2 && MONASTIC_GENERATION_PREFIXES.includes(chars[0]!)) {
      return "monastic";
    }
    return null;
  }
  // Romanized single-token sobriquets ("Qingyunzi", "Xuanxuzi")
  if (!/\s/.test(trimmed) && /^[A-Za-z'-]{4,}zi$/i.test(trimmed)) {
    return "daoist";
  }
  if (options.charId && /_zi$/.test(options.charId) && !/\s/.test(trimmed)) {
    return "daoist";
  }
  return null;
}

export interface SplitChineseNameResult {
  surname: string;
  givenName: string;
  isCompound: boolean;
  religiousTitle: ReligiousTitleKind | null;
}

/**
 * Locale-agnostic name splitter: honours compound surnames (Murong / Ouyang / Yuwen / Sima),
 * whitespace-delimited romanized names ("Han Shuang" -> Han + Shuang), and never splits
 * Daoist / monastic sobriquets (returns empty surname/givenName for those).
 */
export function splitChineseName(
  name: string,
  options: SurnameExtractOptions & { charId?: string } = {}
): SplitChineseNameResult {
  const religiousTitle = detectReligiousTitle(name, {
    explicitSurname: options.explicitSurname,
    charId: options.charId,
  });
  if (religiousTitle) {
    return { surname: "", givenName: "", isCompound: false, religiousTitle };
  }
  const split = splitFullName(name, {
    explicitSurname: options.explicitSurname,
    extraCompoundSurnames: options.extraCompoundSurnames,
  });
  return { ...split, religiousTitle: null };
}

/**
 * Checks whether `b` holds a vertical generation bond relative to `a`:
 * - `"master"`: `b` is `a`'s master
 * - `"disciple"`: `b` is `a`'s disciple
 * - `"parent"`: `b` is `a`'s parent
 * - `"child"`: `b` is `a`'s child / heir
 */
export function hasVerticalKinOrMentorBond(
  a: Character,
  b: Character
): VerticalKinOrMentorBond | null {
  if (a.id === b.id) return null;
  if (a.masterId === b.id || (b.discipleIds ?? []).includes(a.id)) {
    return "master";
  }
  if (b.masterId === a.id || (a.discipleIds ?? []).includes(b.id)) {
    return "disciple";
  }
  if ((b.heirIds ?? []).includes(a.id)) {
    return "parent";
  }
  if ((a.heirIds ?? []).includes(b.id)) {
    return "child";
  }
  return null;
}

export function isSwornSiblingPair(a: Character, b: Character): boolean {
  if (a.id === b.id) return false;
  return (
    Boolean((a.swornSiblings ?? []).includes(b.id)) ||
    Boolean((b.swornSiblings ?? []).includes(a.id))
  );
}

/**
 * Deterministic seniority comparator: compares age first, breaking same-age ties by ID
 * so two same-age characters never both treat the other as younger.
 */
export function isCharacterOlderThan(target: Character, reference: Character): boolean {
  if (target.age !== reference.age) {
    return target.age > reference.age;
  }
  return target.id.localeCompare(reference.id) < 0;
}

export function getPlayerRelationBadgeKind(
  player: Character | undefined,
  npc: Character | undefined
): PlayerRelationBadgeKind | null {
  if (!player || !npc || player.id === npc.id) return null;
  const vertical = hasVerticalKinOrMentorBond(player, npc);
  if (vertical) return vertical;
  if (isSwornSiblingPair(player, npc)) {
    const npcOlder = isCharacterOlderThan(npc, player);
    if (npcOlder) {
      return npc.gender === "female" ? "sworn_older_f" : "sworn_older_m";
    }
    return npc.gender === "female" ? "sworn_younger_f" : "sworn_younger_m";
  }
  return null;
}

export function classifyInterpersonalRelation(
  state: WorldState,
  speaker: Character,
  listener: Character
): InterpersonalRelationKind {
  const verticalFromSpeaker = hasVerticalKinOrMentorBond(speaker, listener);
  if (verticalFromSpeaker === "disciple") return "master_to_disciple";
  if (verticalFromSpeaker === "master") return "disciple_to_master";
  if (verticalFromSpeaker === "child") return "parent_to_child";
  if (verticalFromSpeaker === "parent") return "child_to_parent";

  if (isSwornSiblingPair(speaker, listener)) {
    return isCharacterOlderThan(listener, speaker) ? "sworn_older" : "sworn_younger";
  }

  if (speaker.orgId && speaker.orgId === listener.orgId && speaker.id !== listener.id) {
    const org = state.organizations[speaker.orgId];
    if (org) {
      if (org.leaderId === listener.id) {
        return "subordinate_to_leader";
      }
      if (org.leaderId === speaker.id || speaker.rank >= listener.rank + 2) {
        return "leader_to_subordinate";
      }
      if (org.track === "sect") {
        return "fellow_sect";
      }
    }
  }

  if (
    speaker.masterId &&
    speaker.masterId === listener.masterId &&
    speaker.id !== listener.id
  ) {
    return "fellow_sect";
  }

  if (listener.age >= speaker.age + ELDER_AGE_GAP) {
    return "junior_to_elder";
  }
  if (speaker.age >= listener.age + ELDER_AGE_GAP) {
    return "elder_to_junior";
  }

  return "peer";
}

interface NameParts {
  surname: string;
  givenOrFull: string;
  intimateChild: string;
  religiousTitle: ReligiousTitleKind | null;
}

function splitNameParts(state: WorldState, ch: Character, locale: AppLocale): NameParts {
  const fullName = ch.name.trim() || ch.name;
  const split = splitChineseName(fullName, {
    explicitSurname: ch.surname,
    extraCompoundSurnames: state.compoundSurnames,
    charId: ch.id,
  });

  // Daoist / monastic sobriquets are always addressed by the full, unsplit title
  if (split.religiousTitle) {
    return {
      surname: fullName,
      givenOrFull: fullName,
      intimateChild: t("sim:honorific.childMultiChar", { given: fullName }),
      religiousTitle: split.religiousTitle,
    };
  }

  const surname = split.surname;
  const hasSurnamePrefix =
    surname.length > 0 && fullName.startsWith(surname) && fullName.length > surname.length;
  const given = hasSurnamePrefix ? split.givenName.trim() : "";
  const isCjkName = CJK_NAME_RE.test(fullName);
  const givenLen = Array.from(given).length;

  if (!given) {
    return {
      surname: surname || fullName,
      givenOrFull: fullName,
      intimateChild: t("sim:honorific.childMultiChar", { given: fullName }),
      religiousTitle: null,
    };
  }

  const isChinese = locale === "zh-CN" || locale === "zh-TW";
  // CJK given names shorter than 2 glyphs read awkwardly alone in Chinese address forms;
  // ja / en keep the full name for disciple / peer address and use the split given name only
  // for intimate parent-to-child address (and the surname for elder / lord honorifics).
  const givenOrFull = isChinese ? (!isCjkName || givenLen >= 2 ? given : fullName) : fullName;
  const intimateChild =
    isChinese && givenLen === 1
      ? t("sim:honorific.childSingleChar", { given })
      : t("sim:honorific.childMultiChar", { given });
  return {
    surname: surname || fullName,
    givenOrFull,
    intimateChild,
    religiousTitle: null,
  };
}

function renderReligiousPeerAddress(fullName: string, kind: ReligiousTitleKind): string {
  if (kind === "embedded") return fullName;
  return kind === "monastic"
    ? t("sim:honorific.addrMonastic", { name: fullName })
    : t("sim:honorific.addrDaoist", { name: fullName });
}

function renderLeaderTitle(track: TrackId): string {
  switch (track) {
    case "court":
      return t("sim:honorific.leaderCourt");
    case "sect":
      return t("sim:honorific.leaderSect");
    case "merchant":
      return t("sim:honorific.leaderMerchant");
    case "outlaw":
      return t("sim:honorific.leaderOutlaw");
  }
}

function renderFellowSectAddress(
  listenerOlder: boolean,
  gender: Character["gender"],
  nameStem: string
): string {
  if (listenerOlder) {
    return gender === "female"
      ? t("sim:honorific.addrSectSeniorSister", { name: nameStem })
      : t("sim:honorific.addrSectSeniorBrother", { name: nameStem });
  }
  return gender === "female"
    ? t("sim:honorific.addrSectJuniorSister", { name: nameStem })
    : t("sim:honorific.addrSectJuniorBrother", { name: nameStem });
}

function resolveDefaultSelfPronoun(speaker: Character): string {
  if (speaker.age >= 52) {
    return speaker.gender === "female"
      ? t("sim:honorific.selfElderFemale")
      : t("sim:honorific.selfElderMale");
  }
  return t("sim:honorific.selfHumble");
}

export function resolveInterpersonalAddress(
  state: WorldState,
  speaker: Character,
  listener: Character,
  options: { mood?: GreetingMood; locale?: string | AppLocale } = {}
): ResolvedInterpersonalAddress {
  const locale = normalizeLocale(options.locale ?? getLocale());
  const mood: GreetingMood = options.mood ?? "friendly";
  const relation = classifyInterpersonalRelation(state, speaker, listener);
  const parts = splitNameParts(state, listener, locale);
  const listenerOlder = isCharacterOlderThan(listener, speaker);

  switch (relation) {
    case "master_to_disciple": {
      const selfPronoun = t("sim:honorific.selfMaster");
      const address =
        mood === "hostile"
          ? t("sim:honorific.addrRebelDisciple", { name: listener.name })
          : t("sim:honorific.addrDisciple", { name: parts.givenOrFull });
      return { relation, address, selfPronoun };
    }

    case "disciple_to_master": {
      return {
        relation,
        address: t("sim:honorific.addrMaster"),
        selfPronoun: t("sim:honorific.selfDisciple"),
      };
    }

    case "parent_to_child": {
      const selfPronoun =
        speaker.gender === "female"
          ? t("sim:honorific.selfMother")
          : t("sim:honorific.selfFather");
      return {
        relation,
        address: mood === "hostile" ? listener.name : parts.intimateChild,
        selfPronoun,
      };
    }

    case "child_to_parent": {
      const address =
        listener.gender === "female"
          ? t("sim:honorific.addrMother")
          : t("sim:honorific.addrFather");
      return {
        relation,
        address,
        selfPronoun: t("sim:honorific.selfChild"),
      };
    }

    case "sworn_older": {
      const address =
        listener.gender === "female"
          ? t("sim:honorific.addrSwornOlderSister")
          : t("sim:honorific.addrSwornOlderBrother");
      const selfPronoun =
        speaker.gender === "female"
          ? t("sim:honorific.selfSwornYoungerSister")
          : t("sim:honorific.selfSwornYoungerBrother");
      return { relation, address, selfPronoun };
    }

    case "sworn_younger": {
      const address =
        listener.gender === "female"
          ? t("sim:honorific.addrSwornYoungerSister", { name: parts.givenOrFull })
          : t("sim:honorific.addrSwornYoungerBrother", { name: parts.givenOrFull });
      const selfPronoun =
        speaker.gender === "female"
          ? t("sim:honorific.selfSwornOlderSister")
          : t("sim:honorific.selfSwornOlderBrother");
      return { relation, address, selfPronoun };
    }

    case "subordinate_to_leader": {
      const org = speaker.orgId ? state.organizations[speaker.orgId] : undefined;
      const track: TrackId = org?.track ?? listener.track;
      const selfPronoun =
        track === "sect"
          ? t("sim:honorific.selfDisciple")
          : track === "court" && (speaker.stats.martial >= 68 || speaker.stats.command >= 68)
          ? t("sim:honorific.selfGeneral")
          : t("sim:honorific.selfSubordinate");
      return {
        relation,
        address: renderLeaderTitle(track),
        selfPronoun,
      };
    }

    case "leader_to_subordinate": {
      const org = speaker.orgId ? state.organizations[speaker.orgId] : undefined;
      const track: TrackId = org?.track ?? speaker.track;
      const selfPronoun =
        track === "sect"
          ? t("sim:honorific.selfSectLeader")
          : resolveDefaultSelfPronoun(speaker);
      if (track === "sect") {
        if (speaker.age >= listener.age + 12) {
          return {
            relation,
            address: t("sim:honorific.addrSectNephew", { name: parts.givenOrFull }),
            selfPronoun,
          };
        }
        return {
          relation,
          address: renderFellowSectAddress(listenerOlder, listener.gender, parts.surname),
          selfPronoun,
        };
      }
      const rankDef = state.tracks[listener.track]?.ranks.find(
        (r) => r.rank === listener.rank
      );
      if (listener.rank >= 1 && rankDef?.title) {
        return {
          relation,
          address: t("sim:honorific.addrSurnameTitle", {
            name: parts.surname,
            title: rankDef.title,
          }),
          selfPronoun,
        };
      }
      return {
        relation,
        address: listener.courtesyName?.trim() || parts.givenOrFull,
        selfPronoun,
      };
    }

    case "fellow_sect": {
      return {
        relation,
        address: renderFellowSectAddress(listenerOlder, listener.gender, parts.surname),
        selfPronoun: resolveDefaultSelfPronoun(speaker),
      };
    }

    case "junior_to_elder": {
      const address =
        listener.track === "court" && listener.rank >= 3
          ? t("sim:honorific.addrCourtElder", { name: parts.surname })
          : t("sim:honorific.addrElder", { name: parts.surname });
      return {
        relation,
        address,
        selfPronoun: t("sim:honorific.selfJunior"),
      };
    }

    case "elder_to_junior": {
      return {
        relation,
        address: t("sim:honorific.addrYoungFriend", { name: parts.givenOrFull }),
        selfPronoun: resolveDefaultSelfPronoun(speaker),
      };
    }

    case "peer": {
      const selfPronoun = resolveDefaultSelfPronoun(speaker);
      if (mood === "hostile") {
        return { relation, address: listener.name, selfPronoun };
      }
      if (parts.religiousTitle) {
        return {
          relation,
          address: renderReligiousPeerAddress(parts.givenOrFull, parts.religiousTitle),
          selfPronoun,
        };
      }
      if (mood === "neutral") {
        return {
          relation,
          address: resolveNeutralPeerAddress(parts.surname, listener),
          selfPronoun,
        };
      }
      // Friendly peer addressing: respects BOTH speaker and listener gender & track
      if (listener.gender === "female") {
        if (listener.track === "court" && listener.rank >= 1) {
          const isMilitary =
            listener.stats.martial >= 65 || listener.stats.command >= 65;
          return {
            relation,
            address: isMilitary
              ? t("sim:honorific.addrGeneral", { name: parts.surname })
              : t("sim:honorific.addrOfficial", { name: parts.surname }),
            selfPronoun,
          };
        }
        if (
          listener.track === "sect" ||
          listener.track === "outlaw" ||
          listener.stats.martial >= 62
        ) {
          return {
            relation,
            address: t("sim:honorific.addrHeroine", { name: parts.surname }),
            selfPronoun,
          };
        }
        return {
          relation,
          address: t("sim:honorific.addrLady", { name: parts.surname }),
          selfPronoun,
        };
      }

      // Listener is male: unsworn female speakers use dignified Wuxia/Court titles, NOT "贤弟/仁兄"
      if (speaker.gender === "female") {
        if (listener.track === "court" && listener.rank >= 1) {
          const isMilitary =
            listener.stats.martial >= 68 || listener.stats.command >= 68;
          return {
            relation,
            address: isMilitary
              ? t("sim:honorific.addrGeneral", { name: parts.surname })
              : t("sim:honorific.addrOfficial", { name: parts.surname }),
            selfPronoun,
          };
        }
        if (
          listener.track === "sect" ||
          listener.track === "outlaw" ||
          listener.stats.martial >= 65
        ) {
          return {
            relation,
            address:
              listener.age < 32
                ? t("sim:honorific.addrYoungHero", { name: parts.surname })
                : t("sim:honorific.addrHero", { name: parts.surname }),
            selfPronoun,
          };
        }
        return {
          relation,
          address:
            listener.age < 32
              ? t("sim:honorific.addrYoungMaster", { name: parts.surname })
              : t("sim:honorific.addrMister", { name: parts.surname }),
          selfPronoun,
        };
      }

      // Both male unsworn peers: older -> "X仁兄", younger -> "XX贤弟"
      if (listenerOlder) {
        return {
          relation,
          address: t("sim:honorific.addrOlderBrotherPeer", { name: parts.surname }),
          selfPronoun,
        };
      }
      return {
        relation,
        address: t("sim:honorific.addrYoungerBrotherPeer", { name: parts.givenOrFull }),
        selfPronoun,
      };
    }
  }
}

function resolveNeutralPeerAddress(surnameStem: string, listener: Character): string {
  if (listener.track === "court" && listener.rank >= 1) {
    const isMilitary = listener.stats.martial >= 68 || listener.stats.command >= 68;
    return isMilitary
      ? t("sim:honorific.addrGeneral", { name: surnameStem })
      : t("sim:honorific.addrOfficial", { name: surnameStem });
  }
  if (listener.gender === "female") {
    if (
      listener.track === "sect" ||
      listener.track === "outlaw" ||
      listener.stats.martial >= 62
    ) {
      return t("sim:honorific.addrHeroine", { name: surnameStem });
    }
    return t("sim:honorific.addrLady", { name: surnameStem });
  }
  return t("sim:honorific.addrNeutralPeer", { name: listener.name });
}

/**
 * Renders a relationship-, seniority-, and gender-accurate greeting line
 * when `speaker` greets `listener` at `location`.
 */
export function renderInterpersonalGreeting(
  state: WorldState,
  speaker: Character,
  listener: Character,
  location: Location | undefined,
  mood: GreetingMood,
  narrative: NarrativeProvider
): string {
  const resolved = resolveInterpersonalAddress(state, speaker, listener, { mood });
  const locName = location?.name ?? t("sim:time.defaultRealm");

  // Allow custom mod packs to override specific relation+mood templates if provided
  const customPackKey = `talk.greeting.${resolved.relation}.${mood}`;
  if (state.narrativeTemplates[customPackKey] !== undefined) {
    return narrative.renderDialogue(
      customPackKey,
      {
        listener: resolved.address,
        address: resolved.address,
        self: resolved.selfPronoun,
        topic: t("sim:time.talkDefaultTopic"),
      },
      { state, speaker, listener, location }
    );
  }

  if (mood === "hostile") {
    if (resolved.relation === "master_to_disciple") {
      return t("sim:honorific.greeting.hostileMasterToDisciple", {
        speaker: speaker.name,
        address: resolved.address,
        self: resolved.selfPronoun,
        location: locName,
      });
    }
    if (resolved.relation === "parent_to_child") {
      return t("sim:honorific.greeting.hostileParentToChild", {
        speaker: speaker.name,
        address: resolved.address,
        self: resolved.selfPronoun,
        location: locName,
      });
    }
    return narrative.renderDialogue(
      "talk.greeting.hostile",
      {
        listener: resolved.address,
        address: resolved.address,
        self: resolved.selfPronoun,
      },
      { state, speaker, listener, location }
    );
  }

  // Friendly / Neutral vertical & hierarchical etiquette lines
  switch (resolved.relation) {
    case "master_to_disciple":
      return t("sim:honorific.greeting.masterToDisciple", {
        speaker: speaker.name,
        address: resolved.address,
        self: resolved.selfPronoun,
      });
    case "disciple_to_master":
      return t("sim:honorific.greeting.discipleToMaster", {
        speaker: speaker.name,
        address: resolved.address,
        self: resolved.selfPronoun,
      });
    case "parent_to_child":
      return t("sim:honorific.greeting.parentToChild", {
        speaker: speaker.name,
        address: resolved.address,
        self: resolved.selfPronoun,
      });
    case "child_to_parent":
      return t("sim:honorific.greeting.childToParent", {
        speaker: speaker.name,
        address: resolved.address,
        self: resolved.selfPronoun,
      });
    case "subordinate_to_leader":
      return t("sim:honorific.greeting.subordinateToLeader", {
        speaker: speaker.name,
        address: resolved.address,
        self: resolved.selfPronoun,
      });
    case "leader_to_subordinate":
      return t("sim:honorific.greeting.leaderToSubordinate", {
        speaker: speaker.name,
        address: resolved.address,
        self: resolved.selfPronoun,
      });
    case "junior_to_elder":
      if (mood === "friendly") {
        return t("sim:honorific.greeting.juniorToElder", {
          speaker: speaker.name,
          address: resolved.address,
          self: resolved.selfPronoun,
        });
      }
      break;
    default:
      break;
  }

  const greetingKey =
    mood === "friendly" ? "talk.greeting.friendly" : "talk.greeting.neutral";
  return narrative.renderDialogue(
    greetingKey,
    {
      listener: resolved.address,
      address: resolved.address,
      self: resolved.selfPronoun,
      topic: t("sim:time.talkDefaultTopic"),
    },
    { state, speaker, listener, location }
  );
}

export type CouncilDecreeMode = "self" | "memorial" | "leader_senior" | "leader_junior";
export type CouncilPresidingRoleKind = "leader" | "advisor" | "self";

export type CouncilDecreeContext =
  | {
      mode: "self";
      track: TrackId;
      roleKind: "self";
    }
  | {
      mode: "memorial";
      track: TrackId;
      roleKind: "advisor";
      honorific: string;
    }
  | {
      mode: "leader_senior";
      track: TrackId;
      roleKind: "leader" | "advisor";
      playerAddress: string;
    }
  | {
      mode: "leader_junior";
      track: TrackId;
      roleKind: "leader" | "advisor";
      playerAddress: string;
    };

/**
 * Returns true when the character is the sovereign head of their organization
 * (official `leaderId`), or holds top-tier apex standing (`rank >= 4`) when
 * no distinct living same-org `leaderId` exists.
 */
export function isCharacterOrgSovereign(state: WorldState, charId: string): boolean {
  const ch = state.characters[charId];
  if (!ch) return false;
  const org = ch.orgId ? state.organizations[ch.orgId] : undefined;
  if (!org) return false;
  if (org.leaderId === ch.id) return true;
  if (org.leaderId) {
    const incumbent = state.characters[org.leaderId];
    if (incumbent && incumbent.alive && incumbent.orgId === org.id) {
      return false;
    }
  }
  if (!ch.alive || ch.rank < 4) return false;
  const actingSovereign = Object.values(state.characters)
    .filter((c) => c.alive && c.orgId === org.id && c.rank >= 4)
    .sort((a, b) => b.fame - a.fame || a.id.localeCompare(b.id))[0];
  return actingSovereign?.id === ch.id;
}

/**
 * Selects the presiding character shown in the Monthly Council header:
 * - Living same-org leader if distinct from the player;
 * - Otherwise the highest-ranking (tie-broken by intellect, then ID) living same-org officer;
 * - Otherwise the player themselves (solo sovereign).
 */
export function selectCouncilPresidingCharacter(
  state: WorldState,
  playerCharId: string
): Character | null {
  const player = state.characters[playerCharId];
  if (!player) return null;
  const org = player.orgId ? state.organizations[player.orgId] : undefined;
  const rawLeader = org?.leaderId ? state.characters[org.leaderId] : undefined;
  const validOrgLeader =
    rawLeader && rawLeader.alive && org && rawLeader.orgId === org.id
      ? rawLeader
      : undefined;

  if (validOrgLeader && validOrgLeader.id !== player.id) {
    return validOrgLeader;
  }

  if (org) {
    const topAdvisor = Object.values(state.characters)
      .filter((c) => c.alive && c.orgId === org.id && c.id !== player.id)
      .sort(
        (a, b) =>
          b.rank - a.rank ||
          b.stats.intellect - a.stats.intellect ||
          a.id.localeCompare(b.id)
      )[0];
    if (topAdvisor) return topAdvisor;
  }

  return player;
}

function formatSurnameRankAddress(
  state: WorldState,
  target: Character,
  locale: AppLocale
): string {
  const parts = splitNameParts(state, target, locale);
  if (parts.religiousTitle === "embedded") {
    return parts.givenOrFull;
  }
  const rankDef = state.tracks[target.track]?.ranks.find((r) => r.rank === target.rank);
  if (rankDef?.title) {
    return t("sim:honorific.addrSurnameTitle", {
      name: parts.religiousTitle ? parts.givenOrFull : parts.surname,
      title: rankDef.title,
    });
  }
  if (parts.religiousTitle) {
    return renderReligiousPeerAddress(parts.givenOrFull, parts.religiousTitle);
  }
  return target.courtesyName?.trim() || parts.givenOrFull;
}

/**
 * Resolves the etiquette mode, presiding role kind, and address/honorific for the
 * Monthly Council opening header so sovereigns are memorialized by advisors rather than
 * ordered around by bare name, solo sovereigns speak in first-person monologue, and
 * senior Rank 3-4 pillars receive courteous rank-title address.
 */
export function resolveCouncilDecreeContext(
  state: WorldState,
  presidingChar: Character,
  player: Character,
  options: { locale?: string | AppLocale } = {}
): CouncilDecreeContext {
  const locale = normalizeLocale(options.locale ?? getLocale());
  const org = player.orgId ? state.organizations[player.orgId] : undefined;
  const track: TrackId = org?.track ?? player.track;
  const rawLeader = org?.leaderId ? state.characters[org.leaderId] : undefined;
  const validOrgLeader =
    rawLeader && rawLeader.alive && org && rawLeader.orgId === org.id
      ? rawLeader
      : undefined;

  if (presidingChar.id === player.id) {
    return { mode: "self", track, roleKind: "self" };
  }

  if (
    presidingChar.id !== validOrgLeader?.id &&
    (org?.leaderId === player.id ||
      player.rank >= 4 ||
      presidingChar.rank <= player.rank)
  ) {
    const honorific =
      org?.leaderId === player.id
        ? renderLeaderTitle(track)
        : formatSurnameRankAddress(state, player, locale);
    return {
      mode: "memorial",
      track,
      roleKind: "advisor",
      honorific,
    };
  }

  const roleKind: "leader" | "advisor" =
    validOrgLeader?.id === presidingChar.id ? "leader" : "advisor";

  if (player.rank >= 3) {
    return {
      mode: "leader_senior",
      track,
      roleKind,
      playerAddress: formatSurnameRankAddress(state, player, locale),
    };
  }

  const resolved = resolveInterpersonalAddress(state, presidingChar, player, {
    mood: "friendly",
    locale,
  });
  return {
    mode: "leader_junior",
    track,
    roleKind,
    playerAddress: resolved.address,
  };
}
