// Classical interpersonal relationship classification, honorific addressing,
// and ethical generation guards (师徒 / 血亲 / 金兰 / 君臣同门 / 长幼男女礼法).
// Zero imports from React, DOM, Canvas, WebGL, Audio, or MyGo IPC.
// Zero hardcoded character, city, sect, or scenario IDs.

import { extractSurname, getLocale, normalizeLocale, t, type AppLocale } from "../i18n/core";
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

function splitNameParts(
  state: WorldState,
  ch: Character,
  locale: AppLocale
): { surname: string; givenOrFull: string; intimateChild: string } {
  const surname = extractSurname(ch.name, {
    explicitSurname: ch.surname,
    extraCompoundSurnames: state.compoundSurnames,
  });
  const isChinese = locale === "zh-CN" || locale === "zh-TW";
  if (!isChinese) {
    return {
      surname: ch.name,
      givenOrFull: ch.name,
      intimateChild: t("sim:honorific.childMultiChar", { given: ch.name }),
    };
  }
  const hasSurnamePrefix =
    surname.length > 0 && ch.name.startsWith(surname) && ch.name.length > surname.length;
  const given = hasSurnamePrefix ? ch.name.slice(surname.length) : ch.name;
  const givenOrFull = given.length >= 2 ? given : ch.name;
  const intimateChild =
    given.length === 1
      ? t("sim:honorific.childSingleChar", { given })
      : t("sim:honorific.childMultiChar", { given });
  return {
    surname: surname || ch.name,
    givenOrFull,
    intimateChild,
  };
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
