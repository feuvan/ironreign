import React, { useMemo, useState } from "react";
import { playCue } from "../../../audio/pentatonicSynth";
import { useTranslation } from "../../../i18n";
import { recruitDisciple } from "../../../sim/career";
import { getEffectiveStats } from "../../../sim/characterStats";
import {
  canInitiateVoluntaryDuel,
  initiateVoluntaryDuel,
  isFriendlySparringMatch,
} from "../../../sim/duel";
import {
  getPlayerRelationBadgeKind,
  hasVerticalKinOrMentorBond,
  isSwornSiblingPair,
  type PlayerRelationBadgeKind,
} from "../../../sim/honorifics";
import { defaultNarrativeProvider } from "../../../sim/narrative";
import {
  canInitiateVoluntaryDebate,
  canScoutDebateTarget,
  getScoutedDebateLeverage,
  initiateVoluntaryDebate,
  scoutDebateTarget,
} from "../../../sim/rhetoric";
import {
  apprenticeToMaster,
  canApprenticeToMaster,
  canRecruitCompanion,
  canSwearBrotherhood,
  dismissCompanion,
  giftResident,
  hasGiftedToday,
  hasTalkedWithToday,
  hostLiteraryGathering,
  LITERARY_GATHERING_COST,
  LITERARY_GATHERING_STAMINA_COST,
  recruitCompanion,
  swearBrotherhood,
  talkToResident,
} from "../../../sim/timeEngine";
import type { Character, Location, WorldState } from "../../../sim/types";
import { DaYinTitleBadge } from "../DaYinTitleBadge";
import { PortraitCanvas } from "../PortraitCanvas";
import { SealStampButton } from "../SealStampButton";
import {
  KNOWN_LEVERAGE_KEYS,
  type CityMutateStateFn,
  type DebateStakesKey,
  type NpcSpeechState,
} from "./cityTypes";

export interface CityNpcDrawerPanelProps {
  state: WorldState;
  location: Location;
  player: Character | undefined;
  selectedNpc: Character;
  underlyingBuildingLabel: string;
  feedbackMsg: string | null;
  npcSpeech: NpcSpeechState | null;
  onSetFeedbackMsg: (msg: string | null) => void;
  onSetNpcSpeech: (speech: NpcSpeechState | null) => void;
  onBackToBuilding: () => void;
  onMutateState: CityMutateStateFn;
  onOpenMemoryGraph?: (charId?: string) => void;
}

export const CityNpcDrawerPanel: React.FC<CityNpcDrawerPanelProps> = ({
  state,
  location,
  player,
  selectedNpc,
  underlyingBuildingLabel,
  feedbackMsg,
  npcSpeech,
  onSetFeedbackMsg,
  onSetNpcSpeech,
  onBackToBuilding,
  onMutateState,
  onOpenMemoryGraph,
}) => {
  const { t } = useTranslation(["city", "common", "sim", "combat"]);
  const [giftSilverAmount, setGiftSilverAmount] = useState<number>(100);
  const [debateStakes, setDebateStakes] = useState<DebateStakesKey>("discourse");

  const giftableItems = useMemo(() => {
    if (!player) return [];
    const counts = new Map<string, number>();
    for (const tid of player.treasures) {
      const def = state.items[tid];
      if (!def || def.kind === "gift" || def.kind === "specialty" || def.kind === "treasure") {
        counts.set(tid, (counts.get(tid) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries()).map(([id, count]) => ({
      id,
      count,
      name: state.items[id]?.name ?? id,
    }));
  }, [player, state.items]);

  const cachedLeverages = getScoutedDebateLeverage(state, selectedNpc.id);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }} data-testid="npc-drawer">
      <div style={{ display: "flex", gap: 14, alignItems: "flex-start" }}>
        <PortraitCanvas character={selectedNpc} width={110} height={132} />
        <div style={{ flex: 1, fontSize: 13, lineHeight: 1.6 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <strong
              style={{
                fontSize: 17,
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                flexWrap: "wrap",
              }}
            >
              <span>
                {selectedNpc.name}
                {selectedNpc.courtesyName
                  ? t("cityScroll.npc.courtesyName", { name: selectedNpc.courtesyName })
                  : ""}
              </span>
              {(() => {
                const kind: PlayerRelationBadgeKind | null = getPlayerRelationBadgeKind(
                  player,
                  selectedNpc
                );
                if (!kind) return null;
                const label =
                  kind === "master"
                    ? t("cityScroll.phase1.relationBadges.master")
                    : kind === "disciple"
                    ? t("cityScroll.phase1.relationBadges.disciple")
                    : kind === "parent"
                    ? t("cityScroll.phase1.relationBadges.parent")
                    : kind === "child"
                    ? t("cityScroll.phase1.relationBadges.child")
                    : kind === "sworn_older_m"
                    ? t("cityScroll.phase1.relationBadges.sworn_older_m")
                    : kind === "sworn_older_f"
                    ? t("cityScroll.phase1.relationBadges.sworn_older_f")
                    : kind === "sworn_younger_m"
                    ? t("cityScroll.phase1.relationBadges.sworn_younger_m")
                    : t("cityScroll.phase1.relationBadges.sworn_younger_f");
                return (
                  <span
                    style={{
                      fontSize: 11,
                      padding: "1px 6px",
                      borderRadius: 3,
                      fontWeight: 700,
                      color: "#8F221D",
                      backgroundColor: "#f9e3d8",
                      border: "1px solid #8F221D",
                    }}
                    data-testid="npc-relation-badge"
                  >
                    {label}
                  </span>
                );
              })()}
            </strong>
            <button type="button" className="ir-ink-btn" onClick={onBackToBuilding}>
              ←{" "}
              {t("cityScroll.npc.backToSpecificBuilding", {
                building: underlyingBuildingLabel,
              })}
            </button>
          </div>
          <div
            style={{
              marginTop: 4,
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              gap: 6,
            }}
          >
            <DaYinTitleBadge
              state={state}
              charId={selectedNpc.id}
              mode="full"
              variant="paper"
              testId="npc-dayin-title-badge"
            />
            {(selectedNpc.officeResentment ?? 0) >= 60 && (
              <span
                className="ir-badge"
                style={{
                  color: "#8F221D",
                  borderColor: "#B8312A",
                  backgroundColor: "#f9e3d8",
                  fontWeight: 700,
                }}
                data-testid="npc-resentment-badge"
              >
                {t("cityScroll.npc.resentmentBadge")}
              </span>
            )}
          </div>
          <div style={{ color: "#8F221D", fontWeight: 600, marginTop: 3 }}>
            {t("cityScroll.npc.meta", {
              track: state.tracks[selectedNpc.track]?.name ?? selectedNpc.track,
              org: selectedNpc.orgId
                ? state.organizations[selectedNpc.orgId]?.name ?? t("shared.unaffiliated")
                : t("shared.unaffiliated"),
              affinity: selectedNpc.affinityToPlayer,
            })}
          </div>
          <div style={{ marginTop: 4 }}>
            {(() => {
              const eff = getEffectiveStats(state, selectedNpc);
              return t("cityScroll.npc.statsLine", {
                martial: eff.martial,
                command: eff.command,
                intellect: eff.intellect,
                politics: eff.politics,
                charm: eff.charm,
              });
            })()}
          </div>
          <div style={{ color: "#4E463D", marginTop: 4 }}>{selectedNpc.bio}</div>
        </div>
      </div>

      {/* Single Unified Contextual NPC Speech & Action Feedback Card */}
      {(() => {
        const activeSpeech =
          npcSpeech && npcSpeech.charId === selectedNpc.id ? npcSpeech : null;
        const displayLine = activeSpeech?.text ?? feedbackMsg;
        if (!displayLine) return null;
        const isWarn = activeSpeech?.tone === "warn";
        return (
          <div
            className="ir-aged-card"
            style={{
              padding: "9px 12px",
              borderLeft: `3.5px solid ${isWarn ? "#B8312A" : "#2D4C3E"}`,
              background: "linear-gradient(180deg, #fcf7ec 0%, #f1e5ce 100%)",
              fontSize: 13,
              lineHeight: 1.55,
              color: "#2B231B",
              display: "flex",
              alignItems: "flex-start",
              gap: 8,
            }}
            data-testid="city-feedback-msg"
          >
            <span style={{ flex: 1 }}>{displayLine}</span>
            <button
              type="button"
              className="ir-toast-close"
              style={{ color: "#4E463D" }}
              aria-label={t("common:actions.close")}
              onClick={() => {
                onSetNpcSpeech(null);
                onSetFeedbackMsg(null);
              }}
            >
              ×
            </button>
          </div>
        );
      })()}

      {selectedNpc.id !== state.playerCharId && (
        <div
          className="ir-aged-card"
          style={{ padding: 10, display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}
        >
          {(() => {
            const alreadyTalkedToday = hasTalkedWithToday(state, selectedNpc.id);
            const lowStamina = (player?.health ?? 0) < 10;
            return (
              <SealStampButton
                label={
                  alreadyTalkedToday
                    ? t("cityScroll.npc.talkAlready")
                    : lowStamina
                    ? t("cityScroll.npc.talkLowStamina")
                    : t("cityScroll.npc.talkBtn")
                }
                disabled={alreadyTalkedToday || lowStamina}
                onClick={() => {
                  onMutateState((draft) => {
                    const res = talkToResident(draft, selectedNpc.id);
                    playCue(res.ok ? "wood_clack" : "alert");
                    const line = res.ok
                      ? t("cityScroll.npc.talkFeedback", {
                          text: res.text,
                          cost: res.staminaCost,
                        })
                      : res.text;
                    onSetNpcSpeech({
                      charId: selectedNpc.id,
                      text: line,
                      tone: res.ok ? "good" : "warn",
                    });
                    onSetFeedbackMsg(null);
                    return null;
                  });
                }}
                testId="npc-talk-btn"
              />
            );
          })()}

          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <div style={{ display: "flex", gap: 4 }}>
              {[50, 100, 200].map((amt) => (
                <button
                  key={amt}
                  type="button"
                  className={`ir-ink-btn ${giftSilverAmount === amt ? "active" : ""}`}
                  style={{ padding: "3px 8px", fontSize: 12 }}
                  onClick={() => {
                    playCue("bamboo_tick");
                    setGiftSilverAmount(amt);
                  }}
                >
                  {t("cityScroll.npc.giftSilverOption", { amount: amt })}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="ir-plaque-btn"
              disabled={hasGiftedToday(state, selectedNpc.id)}
              title={
                hasGiftedToday(state, selectedNpc.id)
                  ? t("sim:time.giftAlreadyToday", { name: selectedNpc.name })
                  : undefined
              }
              onClick={() => {
                onMutateState((draft) => {
                  const res = giftResident(draft, selectedNpc.id, {
                    silver: giftSilverAmount,
                  });
                  playCue(res.ok ? "coin_clink" : "alert");
                  onSetNpcSpeech({
                    charId: selectedNpc.id,
                    text: res.message,
                    tone: res.ok ? "good" : "warn",
                  });
                  onSetFeedbackMsg(null);
                  return null;
                });
              }}
              data-testid="npc-gift-silver-btn"
            >
              {t("cityScroll.npc.giftSilverBtn")}
            </button>
          </div>

          <button
            type="button"
            className="ir-plaque-btn"
            style={{ borderColor: "#c89d42" }}
            title={t("cityScroll.npc.literaryGatheringHint", {
              cost: LITERARY_GATHERING_COST,
              stamina: LITERARY_GATHERING_STAMINA_COST,
            })}
            onClick={() => {
              onMutateState((draft) => {
                const res = hostLiteraryGathering(
                  draft,
                  selectedNpc.id,
                  "wine_discourse",
                  draft.playerCharId
                );
                playCue(res.ok ? "guqin_pluck" : "alert");
                onSetNpcSpeech({
                  charId: selectedNpc.id,
                  text: res.message,
                  tone: res.ok ? "good" : "warn",
                });
                onSetFeedbackMsg(null);
                return null;
              });
            }}
            data-testid="npc-literary-gathering-btn"
          >
            {t("cityScroll.npc.literaryGatheringBtn")}
          </button>

          {/* Phase 1 Social Milestones: Swear Brotherhood / Become Disciple / Invite Companion */}
          {(() => {
            const isSworn = Boolean(player && isSwornSiblingPair(player, selectedNpc));
            const verticalBond = player
              ? hasVerticalKinOrMentorBond(player, selectedNpc)
              : null;
            const isComp = Boolean((state.playerCompanions ?? []).includes(selectedNpc.id));
            const swearCheck = canSwearBrotherhood(state, selectedNpc.id);
            const masterCheck = canApprenticeToMaster(state, selectedNpc.id);
            const compCheck = canRecruitCompanion(state, selectedNpc.id);
            return (
              <div
                style={{
                  display: "flex",
                  gap: 6,
                  flexWrap: "wrap",
                  width: "100%",
                  paddingTop: 4,
                  borderTop: "1px dashed rgba(43,37,31,0.18)",
                }}
              >
                {!isSworn && verticalBond === null && selectedNpc.affinityToPlayer >= 40 && (
                  <button
                    type="button"
                    className="ir-ink-btn"
                    disabled={!swearCheck.ok}
                    title={swearCheck.reason}
                    onClick={() => {
                      onMutateState((draft) => {
                        const res = swearBrotherhood(draft, selectedNpc.id);
                        playCue(res.ok ? "seal_stamp" : "alert");
                        onSetNpcSpeech({
                          charId: selectedNpc.id,
                          text: res.message,
                          tone: res.ok ? "good" : "warn",
                        });
                        onSetFeedbackMsg(null);
                        return null;
                      });
                    }}
                    data-testid="npc-swear-btn"
                  >
                    {t("cityScroll.phase1.npcSwearBtn")}
                  </button>
                )}
                {!isSworn &&
                  player?.masterId !== selectedNpc.id &&
                  verticalBond !== "disciple" &&
                  verticalBond !== "parent" &&
                  verticalBond !== "child" &&
                  selectedNpc.affinityToPlayer >= 40 && (
                    <button
                      type="button"
                      className="ir-ink-btn"
                      disabled={!masterCheck.ok}
                      title={masterCheck.reason}
                      onClick={() => {
                        onMutateState((draft) => {
                          const res = apprenticeToMaster(draft, selectedNpc.id);
                          playCue(res.ok ? "seal_stamp" : "alert");
                          onSetNpcSpeech({
                            charId: selectedNpc.id,
                            text: res.message,
                            tone: res.ok ? "good" : "warn",
                          });
                          onSetFeedbackMsg(null);
                          return null;
                        });
                      }}
                      data-testid="npc-master-btn"
                    >
                      {t("cityScroll.phase1.npcMasterBtn")}
                    </button>
                  )}
                {isComp ? (
                  <button
                    type="button"
                    className="ir-ink-btn active"
                    onClick={() => {
                      onMutateState((draft) => {
                        const res = dismissCompanion(draft, selectedNpc.id);
                        playCue("wood_clack");
                        onSetNpcSpeech({
                          charId: selectedNpc.id,
                          text: res.message,
                          tone: "good",
                        });
                        onSetFeedbackMsg(null);
                        return null;
                      });
                    }}
                    data-testid="npc-companion-dismiss-btn"
                  >
                    {t("cityScroll.phase1.npcCompanionLeave")}
                  </button>
                ) : (
                  (isSworn || selectedNpc.affinityToPlayer >= 40) && (
                    <button
                      type="button"
                      className="ir-ink-btn"
                      disabled={!compCheck.ok}
                      title={compCheck.reason}
                      onClick={() => {
                        onMutateState((draft) => {
                          const res = recruitCompanion(draft, selectedNpc.id);
                          playCue(res.ok ? "seal_stamp" : "alert");
                          onSetNpcSpeech({
                            charId: selectedNpc.id,
                            text: res.message,
                            tone: res.ok ? "good" : "warn",
                          });
                          onSetFeedbackMsg(null);
                          return null;
                        });
                      }}
                      data-testid="npc-companion-join-btn"
                    >
                      {t("cityScroll.phase1.npcCompanionJoin")}
                    </button>
                  )
                )}
              </div>
            );
          })()}

          {giftableItems.map((gi) => {
            const giftedToday = hasGiftedToday(state, selectedNpc.id);
            return (
              <button
                key={gi.id}
                type="button"
                className="ir-ink-btn"
                disabled={giftedToday}
                title={
                  giftedToday
                    ? t("sim:time.giftAlreadyToday", { name: selectedNpc.name })
                    : undefined
                }
                onClick={() => {
                  onMutateState((draft) => {
                    const res = giftResident(draft, selectedNpc.id, { itemId: gi.id });
                    playCue(res.ok ? "seal_stamp" : "alert");
                    onSetNpcSpeech({
                      charId: selectedNpc.id,
                      text: res.message,
                      tone: res.ok ? "good" : "warn",
                    });
                    onSetFeedbackMsg(null);
                    return null;
                  });
                }}
                data-testid={`npc-gift-item-${gi.id}`}
              >
                {t("cityScroll.npc.giftItemBtn", { name: gi.name, count: gi.count })}
              </button>
            );
          })}
        </div>
      )}

      {selectedNpc.id !== state.playerCharId && (
        <div
          className="ir-aged-card"
          style={{ padding: 10, display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}
        >
          {(() => {
            const npcScoutCheck = canScoutDebateTarget(state, selectedNpc.id);
            return (
              <button
                type="button"
                className="ir-ink-btn"
                disabled={!npcScoutCheck.ok}
                title={npcScoutCheck.reason}
                onClick={() => {
                  onMutateState((draft) => {
                    const res = scoutDebateTarget(draft, selectedNpc.id, undefined, {
                      voluntary: true,
                    });
                    playCue(res.ok ? "wood_clack" : "alert");
                    onSetNpcSpeech({
                      charId: selectedNpc.id,
                      text: !res.ok
                        ? res.notes[0] ?? t("cityScroll.npc.scoutNone")
                        : res.notes.length > 0
                        ? t("cityScroll.npc.scoutFound", { notes: res.notes.join(" ") })
                        : t("cityScroll.npc.scoutNone"),
                      tone: res.ok && res.notes.length > 0 ? "good" : "warn",
                    });
                    onSetFeedbackMsg(null);
                    return null;
                  });
                }}
                data-testid="npc-scout-btn"
              >
                {t("cityScroll.npc.scoutBtn")}
              </button>
            );
          })()}
          {player &&
            (player.rank >= 3 ||
              player.arts.combat >= 4 ||
              (player.orgId && state.organizations[player.orgId]?.leaderId === player.id)) &&
            !hasVerticalKinOrMentorBond(player, selectedNpc) &&
            !isSwornSiblingPair(player, selectedNpc) && (
              <button
                type="button"
                className="ir-plaque-btn"
                disabled={selectedNpc.affinityToPlayer < 50}
                title={
                  selectedNpc.affinityToPlayer < 50
                    ? t("sim:career.discipleNeedAffinity", { min: 50 })
                    : undefined
                }
                onClick={() => {
                  onMutateState((draft) => {
                    const res = recruitDisciple(draft, selectedNpc.id, draft.playerCharId);
                    playCue(res.ok ? "seal_stamp" : "alert");
                    onSetNpcSpeech({
                      charId: selectedNpc.id,
                      text: res.message,
                      tone: res.ok ? "good" : "warn",
                    });
                    onSetFeedbackMsg(null);
                    return null;
                  });
                }}
                data-testid="npc-recruit-disciple-btn"
              >
                {t("cityScroll.npc.recruitDiscipleBtn")}
              </button>
            )}

          <div
            style={{ display: "flex", gap: 4, flexWrap: "wrap" }}
            data-testid="npc-debate-stakes-select"
          >
            {(["discourse", "recruit", "alliance"] as DebateStakesKey[]).map((stKey) => (
              <button
                key={stKey}
                type="button"
                className={`ir-ink-btn ${debateStakes === stKey ? "active" : ""}`}
                style={{ padding: "3px 8px", fontSize: 12 }}
                onClick={() => {
                  playCue("wood_clack");
                  setDebateStakes(stKey);
                }}
              >
                {t(`cityScroll.npc.stakesOption.${stKey}`)}
              </button>
            ))}
          </div>

          {(() => {
            const npcDebateCheck = canInitiateVoluntaryDebate(state, selectedNpc.id);
            return (
              <SealStampButton
                label={t("cityScroll.npc.debateBtn")}
                disabled={!npcDebateCheck.ok}
                title={npcDebateCheck.reason}
                onClick={() => {
                  onMutateState((draft) => {
                    const res = initiateVoluntaryDebate(
                      draft,
                      {
                        targetCharId: selectedNpc.id,
                        topicKey: "city_persuasion",
                        stakes: debateStakes,
                        stakeKind: debateStakes,
                      },
                      undefined,
                      defaultNarrativeProvider
                    );
                    if (!res.ok) {
                      playCue("alert");
                      onSetNpcSpeech({
                        charId: selectedNpc.id,
                        text: res.message,
                        tone: "warn",
                      });
                      onSetFeedbackMsg(null);
                    }
                    return null;
                  });
                }}
                testId="npc-debate-btn"
              />
            );
          })()}

          {cachedLeverages.map((lev) => (
            <span
              key={lev}
              className="ir-badge"
              style={{ color: "#8F221D", borderColor: "#B8312A" }}
            >
              {t("cityScroll.npc.leverageBadge", {
                label: KNOWN_LEVERAGE_KEYS.has(lev) ? t(`shared.leverage.${lev}`) : lev,
              })}
            </span>
          ))}
        </div>
      )}

      {selectedNpc.id !== state.playerCharId && (
        <div
          className="ir-aged-card"
          style={{ padding: 10, display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}
        >
          {(() => {
            const npcDuelCheck = canInitiateVoluntaryDuel(state, selectedNpc.id);
            return (
              <>
                <SealStampButton
                  label={t("cityScroll.npc.duelBtn")}
                  disabled={!npcDuelCheck.ok}
                  title={npcDuelCheck.reason}
                  onClick={() => {
                    onMutateState((draft) => {
                      const isFriendlySpar = isFriendlySparringMatch(
                        draft.characters[draft.playerCharId],
                        selectedNpc
                      );
                      const res = initiateVoluntaryDuel(
                        draft,
                        {
                          enemyCharIds: [selectedNpc.id],
                          mode: "duel",
                          locationId: location.id,
                          isSparring: isFriendlySpar,
                        },
                        undefined,
                        defaultNarrativeProvider
                      );
                      if (!res.ok) {
                        playCue("alert");
                        onSetNpcSpeech({
                          charId: selectedNpc.id,
                          text: res.message,
                          tone: "warn",
                        });
                        onSetFeedbackMsg(null);
                        return null;
                      }
                      playCue("blade_clash");
                      return null;
                    });
                  }}
                  testId="npc-duel-btn"
                />
                {selectedNpc.orgId &&
                  selectedNpc.orgId !== player?.orgId &&
                  state.organizations[selectedNpc.orgId]?.track === "sect" &&
                  state.organizations[selectedNpc.orgId]?.leaderId === selectedNpc.id && (
                    <button
                      type="button"
                      className="ir-plaque-btn"
                      style={{ borderColor: "#c89d42", color: "#5e3c11", fontWeight: 700 }}
                      disabled={!npcDuelCheck.ok}
                      title={npcDuelCheck.reason ?? t("cityScroll.npc.sectChallengeHint")}
                      onClick={() => {
                        onMutateState((draft) => {
                          const res = initiateVoluntaryDuel(
                            draft,
                            {
                              enemyCharIds: [selectedNpc.id],
                              mode: "duel",
                              locationId: location.id,
                              isSparring: false,
                            },
                            undefined,
                            defaultNarrativeProvider
                          );
                          if (!res.ok) {
                            playCue("alert");
                            onSetNpcSpeech({
                              charId: selectedNpc.id,
                              text: res.message,
                              tone: "warn",
                            });
                            onSetFeedbackMsg(null);
                            return null;
                          }
                          playCue("blade_clash");
                          return null;
                        });
                      }}
                      data-testid="npc-sect-challenge-btn"
                    >
                      {t("cityScroll.npc.sectChallengeBtn")}
                    </button>
                  )}
                <button
                  type="button"
                  className="ir-plaque-btn"
                  style={{ borderColor: "#B8312A" }}
                  disabled={!npcDuelCheck.ok}
                  title={npcDuelCheck.reason}
                  onClick={() => {
                    onMutateState((draft) => {
                      const res = initiateVoluntaryDuel(
                        draft,
                        {
                          enemyCharIds: [selectedNpc.id],
                          mode: "night_raid",
                          locationId: location.id,
                        },
                        undefined,
                        defaultNarrativeProvider
                      );
                      if (!res.ok) {
                        playCue("alert");
                        onSetNpcSpeech({
                          charId: selectedNpc.id,
                          text: res.message,
                          tone: "warn",
                        });
                        onSetFeedbackMsg(null);
                        return null;
                      }
                      playCue("blade_clash");
                      return null;
                    });
                  }}
                  data-testid="npc-assassinate-btn"
                >
                  {t("cityScroll.npc.assassinateBtn")}
                </button>
              </>
            );
          })()}
          {onOpenMemoryGraph && (
            <button
              type="button"
              className="ir-ink-btn"
              onClick={() => {
                playCue("wood_clack");
                onOpenMemoryGraph(selectedNpc.id);
              }}
              data-testid="npc-memory-btn"
            >
              {t("cityScroll.npc.memoryBtn")}
            </button>
          )}
        </div>
      )}
    </div>
  );
};
