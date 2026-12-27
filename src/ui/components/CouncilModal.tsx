import React, { useEffect, useMemo, useState } from "react";
import { playCue } from "../../audio/pentatonicSynth";
import { useTranslation } from "../../i18n";
import { getPortraitCollisionTint, sharesPortraitArt } from "../../ink/artAssets";
import {
  abandonCouncilMission,
  acceptCouncilMission,
  canPromote,
  checkCouncilMissionStatus,
  closeCouncil,
  completeCouncilMission,
  estimateCouncilMission,
  getActiveCouncilMission,
  getCharacterMerit,
  getCurrentCouncilSession,
  getPromotionThreshold,
  getRankTitle,
  getTotalStipend,
  issueDelegationPolicy,
  openCouncil,
  promoteCharacter,
  type CouncilSession,
} from "../../sim/career";
import { resolveDaYinIdentity } from "../../sim/dayinCanon";
import {
  isCharacterOrgSovereign,
  resolveCouncilDecreeContext,
  selectCouncilPresidingCharacter,
} from "../../sim/honorifics";
import { defaultNarrativeProvider } from "../../sim/narrative";
import type { DelegationPolicy, WorldState } from "../../sim/types";
import { CouncilAppointmentsTab } from "./city/CouncilAppointmentsTab";
import { CouncilMemorialBar } from "./city/CouncilMemorialBar";
import { CouncilStrategicCommands } from "./city/CouncilStrategicCommands";
import { DaYinTitleBadge } from "./DaYinTitleBadge";
import { PortraitCanvas } from "./PortraitCanvas";
import { SealStampButton } from "./SealStampButton";

export interface CouncilModalProps {
  state: WorldState;
  onMutateState: (updater: (draft: WorldState) => string | null) => void;
  onLocateOnMap?: (locationId: string, autoTravel?: boolean) => void;
  onClose: () => void;
}

const POLICY_IDS: DelegationPolicy[] = [
  "develop_economy",
  "prepare_war",
  "recruit_talent",
  "maintain_order",
];

const KNOWN_MISSION_CATEGORIES = new Set([
  "trade",
  "bandit_hunt",
  "persuade",
  "domestic",
  "sect_trial",
  "espionage",
  "expedition",
]);

export const CouncilModal: React.FC<CouncilModalProps> = ({
  state,
  onMutateState,
  onLocateOnMap,
  onClose,
}) => {
  const { t } = useTranslation(["city", "common", "sim"]);
  const [activeTab, setActiveTab] = useState<"council" | "career">("council");
  const [feedback, setFeedback] = useState<string | null>(null);
  const [feedbackError, setFeedbackError] = useState<boolean>(false);
  const [confirmAbandon, setConfirmAbandon] = useState<boolean>(false);

  const player = state.characters[state.playerCharId];
  const playerOrg = player?.orgId ? state.organizations[player.orgId] : undefined;
  const isLeader = Boolean(player && playerOrg && playerOrg.leaderId === player.id);

  // Ensure current month's CouncilSession is generated when opened via Day-1 auto-pause
  const session: CouncilSession | null = useMemo(() => {
    if (!playerOrg) return null;
    return getCurrentCouncilSession(state, playerOrg.id);
  }, [state, playerOrg]);

  useEffect(() => {
    if (!player || !playerOrg) return;
    if (player.rank < 1 && !isLeader) return;
    if (!session) {
      onMutateState((draft) => {
        openCouncil(draft, draft.playerCharId, undefined, defaultNarrativeProvider);
        return null;
      });
    }
  }, [player, playerOrg, isLeader, session, onMutateState]);

  const ownedLocations = useMemo(() => {
    if (!playerOrg) return [];
    return Object.values(state.locations)
      .filter((l) => l.ownerOrgId === playerOrg.id)
      .sort((a, b) => b.totalGarrison - a.totalGarrison || a.id.localeCompare(b.id));
  }, [state.locations, playerOrg]);

  const orgOfficers = useMemo(() => {
    if (!playerOrg || !player) return [];
    return Object.values(state.characters)
      .filter((c) => c.alive && c.orgId === playerOrg.id && c.id !== player.id)
      .sort(
        (a, b) => b.stats.politics + b.stats.command - (a.stats.politics + a.stats.command)
      );
  }, [state.characters, playerOrg, player]);

  if (!player) return null;

  const merit = getCharacterMerit(state, player.id);
  const requiredMerit = getPromotionThreshold(player.rank);
  const promoCheck = canPromote(state, player.id);
  const rankTitle = getRankTitle(state, player.track, player.rank);
  const stipend = getTotalStipend(state, player.id);
  const activeMission = getActiveCouncilMission(state, player.id);
  const isSovereign = isCharacterOrgSovereign(state, player.id);
  const playerIdentity = resolveDaYinIdentity(state, player.id);

  const assessmentLabel =
    player.lastAssessmentGrade === "outstanding"
      ? t("sim:dayinCanon.assessment.outstanding")
      : player.lastAssessmentGrade === "diligent"
      ? t("sim:dayinCanon.assessment.diligent")
      : player.lastAssessmentGrade === "competent"
      ? t("sim:dayinCanon.assessment.competent")
      : t("council.canon.meritGradeNone");

  const handleFeedback = (msg: string, isError: boolean) => {
    setFeedbackError(isError);
    setFeedback(msg);
  };

  const handleClose = () => {
    playCue("wood_clack");
    onMutateState((draft) => {
      closeCouncil(draft);
      return null;
    });
    onClose();
  };

  return (
    <div
      className="ir-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={t("council.title", {
        org: playerOrg ? playerOrg.name : t("council.wandererFallback"),
      })}
      data-testid="council-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget && !state.pendingCouncil) {
          handleClose();
        }
      }}
    >
      <div
        className="ir-woodblock-panel ir-modal-card"
        style={{ width: "min(960px, 96vw)", maxHeight: "90vh" }}
      >
        <div className="ir-modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <h2 className="ir-modal-title">
              {t("council.title", {
                org: playerOrg ? playerOrg.name : t("council.wandererFallback"),
              })}
            </h2>
            <span className="ir-badge">
              {t("shared.dateNewMoon", { year: state.year, month: state.month })}
            </span>
            <span className="ir-badge">
              {t("council.rankBadge", {
                track: t(`shared.tracks.${player.track}`),
                rankTitle,
                rank: player.rank,
              })}
            </span>
          </div>
          <button
            type="button"
            className="ir-ink-btn"
            onClick={handleClose}
            data-testid="council-close-btn"
          >
            {t("council.closeBtn")}
          </button>
        </div>

        {feedback && (
          <div
            className={`ir-modal-feedback-bar ${
              feedbackError ? "ir-modal-feedback-bar--error" : ""
            }`}
            data-testid="council-feedback"
          >
            <span style={{ flex: 1 }}>{feedback}</span>
            <button
              type="button"
              className="ir-toast-close"
              style={{ color: feedbackError ? "#7a1c16" : "#4E463D" }}
              aria-label={t("council.closeBtn")}
              onClick={() => setFeedback(null)}
            >
              ×
            </button>
          </div>
        )}

        <div
          className="ir-modal-body"
          style={{ display: "flex", flexDirection: "column", gap: 12 }}
        >
          {/* Presiding Leader / Advisor Opening Decree Header */}
          {(() => {
            const presidingChar =
              selectCouncilPresidingCharacter(state, player.id) ?? player;
            const decreeCtx = resolveCouncilDecreeContext(state, presidingChar, player);
            const orgName = playerOrg?.name ?? t("council.wandererFallback");
            const presidingRole =
              decreeCtx.roleKind === "leader"
                ? t("council.presidingLeader")
                : decreeCtx.roleKind === "self"
                ? t("council.presidingSelf")
                : t(`council.presidingAdvisorTrack.${decreeCtx.track}`);
            const decreeLine =
              decreeCtx.mode === "memorial"
                ? t(`council.decreeMemorial.${decreeCtx.track}`, {
                    org: orgName,
                    honorific: decreeCtx.honorific,
                  })
                : decreeCtx.mode === "self"
                ? t(`council.decreeSelf.${decreeCtx.track}`, { org: orgName })
                : decreeCtx.mode === "leader_senior"
                ? t(`council.decreeSenior.${decreeCtx.track}`, {
                    org: orgName,
                    player: decreeCtx.playerAddress,
                  })
                : t(`council.decree.${decreeCtx.track}`, {
                    org: orgName,
                    player: decreeCtx.playerAddress,
                  });
            const presidingTint =
              presidingChar.id !== player.id && sharesPortraitArt(player, presidingChar)
                ? getPortraitCollisionTint(presidingChar.id)
                : null;
            return (
              <div
                style={{
                  background:
                    "linear-gradient(120deg, rgba(28,22,17,0.92), rgba(45,35,26,0.88))",
                  border: "1px solid rgba(196,154,62,0.45)",
                  borderRadius: 6,
                  padding: "10px 14px",
                  display: "flex",
                  alignItems: "center",
                  gap: 12,
                  color: "#f2e6cf",
                }}
              >
                <PortraitCanvas
                  character={presidingChar}
                  width={52}
                  height={64}
                  accentTint={presidingTint}
                />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div
                    style={{
                      fontSize: 12,
                      color: "#e5cb94",
                      fontWeight: 700,
                      marginBottom: 3,
                    }}
                  >
                    {presidingChar.name} · {presidingRole}
                  </div>
                  <div style={{ fontSize: 13, lineHeight: 1.55, color: "#efe4cf" }}>
                    「{decreeLine}」
                  </div>
                </div>
              </div>
            );
          })()}

          {/* Player Full Patent, Tiger-Tally Cap, Counsel Points & Promotion Banner */}
          <div
            className="ir-aged-card"
            style={{
              padding: "12px 14px",
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
            }}
            data-testid="council-patent-banner"
          >
            <div style={{ display: "flex", alignItems: "center", gap: 12, flex: "1 1 320px", minWidth: 0 }}>
              <PortraitCanvas character={player} width={64} height={76} />
              <div style={{ fontSize: 13, lineHeight: 1.55, minWidth: 0, flex: 1 }}>
                <div style={{ fontWeight: 700, fontSize: 16 }}>
                  {player.name}
                  <span style={{ color: "#8F221D", marginLeft: 8, fontSize: 13 }}>
                    {playerOrg?.name ?? t("council.noOrg")} · {rankTitle}
                  </span>
                </div>
                <div style={{ marginTop: 3 }}>
                  <DaYinTitleBadge
                    state={state}
                    charId={player.id}
                    mode="full"
                    variant="paper"
                    testId="council-dayin-title-badge"
                  />
                </div>
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    gap: 6,
                    marginTop: 5,
                    alignItems: "center",
                  }}
                >
                  <span
                    className="ir-badge"
                    style={{ borderColor: "#4b7a62", color: "#244736", fontWeight: 700 }}
                    data-testid="council-command-cap-badge"
                  >
                    {t("common:canonBadge.commandCap", { cap: playerIdentity.commandCap })}
                  </span>
                  <span
                    className="ir-badge"
                    style={{ borderColor: "#c89d42", color: "#6e4612", fontWeight: 700 }}
                    data-testid="council-counsel-points-badge"
                  >
                    {t("council.canon.counselPointsBadge", {
                      points: player.counselPoints ?? 0,
                    })}
                  </span>
                  <span
                    className="ir-badge"
                    style={{ borderColor: "#b8312a", color: "#8F221D", fontWeight: 700 }}
                    data-testid="council-merit-grade-badge"
                  >
                    {t("council.canon.meritGradeBadge", { grade: assessmentLabel })}
                  </span>
                </div>
                <div style={{ marginTop: 4 }}>
                  {t("council.meritLabel")}
                  <strong>{merit}</strong>
                  {player.rank < 4 ? ` / ${requiredMerit}` : t("council.meritMax")}
                  {t("council.stipendLabel")}
                  <strong>{stipend}</strong>
                  {t("council.wealthLabel")}
                  <strong>{player.wealth}</strong>
                  {t("council.taelsUnit")}
                </div>
                {player.rank < 4 && (
                  <div
                    style={{
                      width: "min(240px, 100%)",
                      height: 7,
                      backgroundColor: "#D8CBB4",
                      border: "1px solid #4E463D",
                      marginTop: 4,
                    }}
                  >
                    <div
                      style={{
                        width: `${Math.min(
                          100,
                          Math.round((merit / Math.max(1, requiredMerit)) * 100)
                        )}%`,
                        height: "100%",
                        backgroundColor: promoCheck.eligible ? "#B8312A" : "#4B6D5B",
                      }}
                    />
                  </div>
                )}
              </div>
            </div>

            <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 4 }}>
              <SealStampButton
                label={
                  player.rank >= 4
                    ? isSovereign
                      ? t("council.promoteMax")
                      : t("council.canon.promotePillarMax")
                    : promoCheck.eligible
                    ? t("council.promoteEligible", { title: promoCheck.nextTitle })
                    : t("council.promoteLocked")
                }
                disabled={!promoCheck.eligible}
                onClick={() => {
                  onMutateState((draft) => {
                    const res = promoteCharacter(draft, draft.playerCharId);
                    handleFeedback(res.message, !res.ok);
                    if (!res.ok) playCue("alert");
                    return res.ok ? res.message : null;
                  });
                }}
                testId="council-promote-btn"
              />
              {!promoCheck.eligible && promoCheck.reason && (
                <span style={{ fontSize: 11, color: "#5B5146" }}>{promoCheck.reason}</span>
              )}
            </div>
          </div>

          {/* Section Tabs */}
          <div
            style={{
              display: "flex",
              gap: 8,
              borderBottom: "1px solid rgba(43,37,31,0.25)",
              paddingBottom: 8,
            }}
          >
            <button
              type="button"
              className={`ir-plaque-btn ${activeTab === "council" ? "active" : ""}`}
              onClick={() => {
                playCue("wood_clack");
                setActiveTab("council");
              }}
              data-testid="council-tab-missions"
            >
              {t("council.tabMissions")}
            </button>
            <button
              type="button"
              className={`ir-plaque-btn ${activeTab === "career" ? "active" : ""}`}
              onClick={() => {
                playCue("wood_clack");
                setActiveTab("career");
              }}
              data-testid="council-tab-career"
            >
              {t("council.tabCareer")}
            </button>
          </div>

          {activeTab === "council" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              {/* Active Mission Box */}
              {activeMission && (
                <div
                  className="ir-aged-card"
                  style={{
                    padding: "12px 14px",
                    borderColor: "#B8312A",
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                  }}
                  data-testid="council-active-mission"
                >
                  {(() => {
                    const mStatus = checkCouncilMissionStatus(state, state.playerCharId);
                    const est = estimateCouncilMission(state, activeMission, state.playerCharId);
                    const isImpossible =
                      mStatus.expired ||
                      !est.reachableInTime ||
                      est.bestTravelDays === null ||
                      est.bestTravelDays > mStatus.daysRemaining;
                    const travelText =
                      est.bestTravelDays === 0
                        ? t("council.brief.travelLocal")
                        : est.bestTravelDays === null
                        ? t("council.brief.travelBlocked")
                        : est.requiresMartialTrail
                        ? t("council.brief.travelTrail", { days: est.bestTravelDays })
                        : t("council.brief.travelRoad", { days: est.bestTravelDays });

                    return (
                      <>
                        <div style={{ flex: 1, minWidth: 220 }}>
                          <div style={{ fontWeight: 700, color: "#8F221D", fontSize: 14 }}>
                            {isSovereign
                              ? t("council.sovereignActiveMissionTag", {
                                  title: activeMission.title,
                                })
                              : t("council.activeMissionTag", { title: activeMission.title })}
                          </div>
                          <div style={{ fontSize: 13, marginTop: 3 }}>
                            {activeMission.description}
                          </div>
                          <div style={{ fontSize: 12, color: "#4E463D", marginTop: 4 }}>
                            <strong>{t("council.brief.howToLabel")}</strong>
                            {t(`council.missionHowTo.${activeMission.category}`, {
                              defaultValue: activeMission.description,
                            })}
                          </div>
                          <div
                            style={{
                              fontSize: 12,
                              color: "#5B5146",
                              marginTop: 3,
                              display: "flex",
                              flexWrap: "wrap",
                              gap: 8,
                              alignItems: "center",
                            }}
                          >
                            <span>
                              {isSovereign
                                ? t("council.sovereignActiveMissionReward", {
                                    merit: activeMission.rewardMerit,
                                    silver: activeMission.rewardSilver,
                                  })
                                : t("council.activeMissionReward", {
                                    merit: activeMission.rewardMerit,
                                    silver: activeMission.rewardSilver,
                                  })}
                            </span>
                            <span
                              style={{
                                color: isImpossible ? "#B8312A" : "#2D4C3E",
                                fontWeight: 600,
                              }}
                            >
                              {travelText}
                            </span>
                            {onLocateOnMap && est.targetLocationId && est.targetLocationName && (
                              <>
                                <button
                                  type="button"
                                  className="ir-ink-btn"
                                  style={{ padding: "1px 7px", fontSize: 11 }}
                                  onClick={() => {
                                    playCue("wood_clack");
                                    onLocateOnMap(est.targetLocationId!, false);
                                  }}
                                  data-testid="council-locate-active-btn"
                                >
                                  ⌖{" "}
                                  {t("council.brief.locateTargetBtn", {
                                    location: est.targetLocationName,
                                  })}
                                </button>
                                {est.bestTravelDays !== null && est.bestTravelDays > 0 && (
                                  <button
                                    type="button"
                                    className="ir-plaque-btn"
                                    style={{ padding: "2px 8px", fontSize: 11 }}
                                    onClick={() => {
                                      playCue("seal_stamp");
                                      onLocateOnMap(est.targetLocationId!, true);
                                    }}
                                    data-testid="council-depart-active-btn"
                                  >
                                    {t("council.brief.departNowBtn", {
                                      days: est.bestTravelDays,
                                    })}
                                  </button>
                                )}
                              </>
                            )}
                          </div>
                          <div
                            style={{
                              fontSize: 12,
                              marginTop: 4,
                              fontWeight: 700,
                              color: mStatus.ready
                                ? "#2D6A4F"
                                : isImpossible
                                ? "#B8312A"
                                : "#8A5A1A",
                            }}
                            data-testid="council-mission-status"
                          >
                            {mStatus.ready
                              ? isSovereign
                                ? t("council.sovereignStatusReady")
                                : t("cityScroll.phase1.councilStatusReady")
                              : isImpossible
                              ? isSovereign
                                ? t("council.brief.sovereignUnreachableWarn", {
                                    days: mStatus.daysRemaining,
                                  })
                                : t("council.brief.unreachableWarn", {
                                    days: mStatus.daysRemaining,
                                  })
                              : isSovereign
                              ? t("council.sovereignStatusPending", {
                                  days: mStatus.daysRemaining,
                                })
                              : t("cityScroll.phase1.councilStatusPending", {
                                  days: mStatus.daysRemaining,
                                })}
                          </div>
                        </div>
                        <div
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            gap: 6,
                            alignItems: "flex-end",
                          }}
                        >
                          <SealStampButton
                            label={
                              isSovereign
                                ? t("council.sovereignCompleteMissionBtn")
                                : t("council.completeMissionBtn")
                            }
                            disabled={!mStatus.ready && !mStatus.expired}
                            onClick={() => {
                              setConfirmAbandon(false);
                              onMutateState((draft) => {
                                const res = completeCouncilMission(draft, draft.playerCharId);
                                const gradeText =
                                  res.ok && res.assessmentGrade
                                    ? ` · ${t("council.canon.missionGradeFeedback", {
                                        grade:
                                          res.assessmentGrade === "outstanding"
                                            ? t("sim:dayinCanon.assessment.outstanding")
                                            : res.assessmentGrade === "diligent"
                                            ? t("sim:dayinCanon.assessment.diligent")
                                            : t("sim:dayinCanon.assessment.competent"),
                                        counsel: res.counselPointsGained ?? 0,
                                      })}`
                                    : "";
                                const fullMsg = `${res.message}${gradeText}`;
                                handleFeedback(fullMsg, !res.ok);
                                if (!res.ok) playCue("alert");
                                return res.ok ? fullMsg : null;
                              });
                            }}
                            testId="council-complete-mission-btn"
                          />
                          {!confirmAbandon ? (
                            <button
                              type="button"
                              className="ir-ink-btn"
                              style={{
                                fontSize: 11.5,
                                padding: "3px 9px",
                                borderColor: "#b8312a",
                                color: "#8F221D",
                              }}
                              onClick={() => {
                                playCue("wood_clack");
                                setConfirmAbandon(true);
                              }}
                              data-testid="council-abandon-mission-btn"
                            >
                              {isImpossible
                                ? isSovereign
                                  ? t("council.sovereignAbandonBtnFree")
                                  : t("council.abandonBtnFree")
                                : isSovereign
                                ? t("council.sovereignAbandonBtn")
                                : t("council.abandonBtn")}
                            </button>
                          ) : (
                            <div style={{ display: "flex", gap: 5, alignItems: "center" }}>
                              <button
                                type="button"
                                className="ir-ink-btn"
                                style={{
                                  fontSize: 11.5,
                                  padding: "3px 9px",
                                  background: "#B8312A",
                                  color: "#fff8eb",
                                  borderColor: "#8F221D",
                                }}
                                onClick={() => {
                                  setConfirmAbandon(false);
                                  onMutateState((draft) => {
                                    const res = abandonCouncilMission(draft, draft.playerCharId);
                                    playCue(res.ok ? "wood_clack" : "alert");
                                    handleFeedback(res.message, !res.ok);
                                    return res.ok ? res.message : null;
                                  });
                                }}
                                data-testid="council-confirm-abandon-btn"
                              >
                                {isImpossible
                                  ? isSovereign
                                    ? t("council.sovereignConfirmAbandonFree")
                                    : t("council.confirmAbandonFree")
                                  : isSovereign
                                  ? t("council.sovereignConfirmAbandonPenalty")
                                  : t("council.confirmAbandonPenalty")}
                              </button>
                              <button
                                type="button"
                                className="ir-ink-btn"
                                style={{ fontSize: 11.5, padding: "3px 8px" }}
                                onClick={() => setConfirmAbandon(false)}
                              >
                                {t("council.cancelAbandon")}
                              </button>
                            </div>
                          )}
                        </div>
                      </>
                    );
                  })()}
                </div>
              )}

              {/* Subordinate Court Memorial Bar (奏疏与执笏廷辩) */}
              {!isSovereign && playerOrg && (
                <CouncilMemorialBar
                  state={state}
                  player={player}
                  playerOrg={playerOrg}
                  ownedLocations={ownedLocations}
                  onMutateState={onMutateState}
                  onFeedback={handleFeedback}
                />
              )}

              {/* Candidate Monthly Missions */}
              <div>
                <h3 style={{ margin: "0 0 8px 0", fontSize: 15 }}>
                  {isSovereign
                    ? t("council.sovereignMissionsHeading")
                    : t("council.missionsHeading")}
                </h3>
                {!playerOrg || (player.rank < 1 && !isLeader) ? (
                  <div className="ir-aged-card" style={{ padding: 12, fontSize: 13, color: "#5B5146" }}>
                    {t("council.missionsLocked")}
                  </div>
                ) : !session ? (
                  <div className="ir-aged-card" style={{ padding: 12, fontSize: 13 }}>
                    {t("council.missionsLoading")}
                  </div>
                ) : (
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))",
                      gap: 10,
                    }}
                  >
                    {session.missions.map((m) => {
                      const isAccepted =
                        m.status === "accepted" || activeMission?.id === m.id;
                      const isCompleted = m.status === "completed";
                      const isFailed = m.status === "failed";
                      const est = estimateCouncilMission(state, m, state.playerCharId);
                      const travelLabel =
                        est.bestTravelDays === 0
                          ? t("council.brief.travelLocal")
                          : est.bestTravelDays === null
                          ? t("council.brief.travelBlocked")
                          : est.requiresMartialTrail
                          ? t("council.brief.travelTrail", { days: est.bestTravelDays })
                          : t("council.brief.travelRoad", { days: est.bestTravelDays });
                      const costParts: string[] = [];
                      if (est.estimatedSilverCost > 0) {
                        costParts.push(
                          t("council.brief.costSilver", { silver: est.estimatedSilverCost })
                        );
                      }
                      if (est.estimatedStaminaCost > 0) {
                        costParts.push(
                          t("council.brief.costStamina", { stamina: est.estimatedStaminaCost })
                        );
                      }
                      const costText =
                        costParts.length > 0 ? costParts.join(" · ") : t("council.brief.costNone");

                      return (
                        <div
                          key={m.id}
                          className="ir-aged-card"
                          style={{
                            padding: "10px 12px 10px 14px",
                            display: "flex",
                            flexDirection: "column",
                            justifyContent: "space-between",
                            gap: 8,
                            borderLeft: `4px solid ${
                              isAccepted
                                ? "#B8312A"
                                : isCompleted
                                ? "#4B6D5B"
                                : isFailed
                                ? "#7a7066"
                                : "#8A6D44"
                            }`,
                            background: isAccepted ? "#fbf2e3" : undefined,
                            opacity: isFailed ? 0.72 : 1,
                          }}
                          data-testid={`council-mission-${m.id}`}
                        >
                          <div>
                            <div style={{ display: "flex", justifyContent: "space-between", gap: 6 }}>
                              <strong style={{ fontSize: 14 }}>{m.title}</strong>
                              <span className="ir-badge">
                                {KNOWN_MISSION_CATEGORIES.has(m.category)
                                  ? t(`council.missionCategories.${m.category}`)
                                  : m.category}
                              </span>
                            </div>
                            <div
                              style={{
                                fontSize: 12,
                                color: "#4E463D",
                                marginTop: 4,
                                lineHeight: 1.5,
                              }}
                            >
                              {m.description}
                            </div>

                            <div
                              style={{
                                marginTop: 7,
                                padding: "6px 8px",
                                borderRadius: 4,
                                background: "rgba(43,37,31,0.06)",
                                border: `1px solid ${
                                  est.reachableInTime
                                    ? "rgba(110,88,58,0.22)"
                                    : "rgba(184,49,42,0.45)"
                                }`,
                                fontSize: 11.5,
                                lineHeight: 1.5,
                                display: "flex",
                                flexDirection: "column",
                                gap: 2,
                              }}
                              data-testid={`mission-brief-${m.category}`}
                            >
                              <div
                                style={{
                                  display: "flex",
                                  justifyContent: "space-between",
                                  flexWrap: "wrap",
                                  gap: 4,
                                }}
                              >
                                <span>{t("council.brief.deadline", { days: m.deadlineDays })}</span>
                                <span
                                  style={{
                                    fontWeight: 700,
                                    color: est.reachableInTime ? "#2D6A4F" : "#B8312A",
                                  }}
                                >
                                  {travelLabel}
                                </span>
                              </div>
                              <div style={{ color: "#5B5146" }}>
                                {t("council.brief.costLabel")} {costText}
                              </div>
                              <div style={{ color: "#3b3229" }}>
                                <strong>{t("council.brief.howToLabel")}</strong>
                                {t(`council.missionHowTo.${m.category}`, {
                                  defaultValue: m.description,
                                })}
                              </div>
                              {onLocateOnMap && est.targetLocationId && est.targetLocationName && (
                                <div style={{ marginTop: 3 }}>
                                  <button
                                    type="button"
                                    className="ir-ink-btn"
                                    style={{ padding: "1px 7px", fontSize: 11 }}
                                    onClick={() => {
                                      playCue("wood_clack");
                                      onLocateOnMap(est.targetLocationId!, false);
                                    }}
                                  >
                                    ⌖{" "}
                                    {t("council.brief.locateTargetBtn", {
                                      location: est.targetLocationName,
                                    })}
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                          <div
                            style={{
                              display: "flex",
                              justifyContent: "space-between",
                              alignItems: "center",
                              gap: 8,
                              paddingTop: 6,
                              borderTop: "1px solid rgba(43,37,31,0.18)",
                            }}
                          >
                            <span style={{ fontSize: 12, color: "#5B5146" }}>
                              {isSovereign
                                ? t("council.sovereignMissionRewardShort", {
                                    merit: m.rewardMerit,
                                    silver: m.rewardSilver,
                                  })
                                : t("council.missionRewardShort", {
                                    merit: m.rewardMerit,
                                    silver: m.rewardSilver,
                                  })}
                            </span>
                            <button
                              type="button"
                              className={`ir-plaque-btn ${isAccepted ? "active" : ""}`}
                              disabled={
                                isCompleted ||
                                isAccepted ||
                                isFailed ||
                                Boolean(activeMission && !isAccepted)
                              }
                              onClick={() => {
                                setConfirmAbandon(false);
                                onMutateState((draft) => {
                                  const res = acceptCouncilMission(
                                    draft,
                                    m.id,
                                    draft.playerCharId
                                  );
                                  playCue(res.ok ? "seal_stamp" : "alert");
                                  handleFeedback(res.message, !res.ok);
                                  return res.ok ? res.message : null;
                                });
                              }}
                              data-testid={`accept-mission-${m.category}`}
                            >
                              {isCompleted
                                ? isSovereign
                                  ? t("council.sovereignMissionCompleted")
                                  : t("council.missionCompleted")
                                : isFailed
                                ? t("council.missionAbandonedTag")
                                : isAccepted
                                ? isSovereign
                                  ? t("council.sovereignMissionAccepted")
                                  : t("council.missionAccepted")
                                : activeMission
                                ? isSovereign
                                  ? t("council.sovereignMissionHasActive")
                                  : t("council.missionHasActive")
                                : isSovereign
                                ? t("council.sovereignMissionAcceptBtn")
                                : t("council.missionAcceptBtn")}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Rank >= 2 Policy Delegation */}
              <div>
                <h3 style={{ margin: "0 0 8px 0", fontSize: 15 }}>
                  {t("council.delegationHeading")}
                </h3>
                {player.rank < 2 && !isLeader ? (
                  <div className="ir-aged-card" style={{ padding: 12, fontSize: 13, color: "#5B5146" }}>
                    {t("council.delegationLocked")}
                  </div>
                ) : !session || session.ownedLocationIds.length === 0 ? (
                  <div className="ir-aged-card" style={{ padding: 12, fontSize: 13, color: "#5B5146" }}>
                    {t("council.delegationEmpty")}
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {session.ownedLocationIds.map((locId) => {
                      const loc = state.locations[locId];
                      if (!loc) return null;
                      const currentPolicy =
                        state.delegationPolicies[locId] ?? loc.delegationPolicy;
                      return (
                        <div
                          key={locId}
                          className="ir-aged-card"
                          style={{
                            padding: "10px 12px",
                            display: "flex",
                            flexWrap: "wrap",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                          }}
                          data-testid={`delegation-row-${locId}`}
                        >
                          <div>
                            <strong style={{ fontSize: 14 }}>{loc.name}</strong>
                            <span style={{ fontSize: 12, color: "#5B5146", marginLeft: 8 }}>
                              {t("council.delegationLocStats", {
                                prosperity: loc.prosperity,
                                order: loc.order,
                                garrison: loc.totalGarrison,
                              })}
                            </span>
                          </div>
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                            {POLICY_IDS.map((polId) => (
                              <button
                                key={polId}
                                type="button"
                                title={t(`shared.policyDescs.${polId}`)}
                                className={`ir-ink-btn ${currentPolicy === polId ? "active" : ""}`}
                                onClick={() => {
                                  onMutateState((draft) => {
                                    const res = issueDelegationPolicy(
                                      draft,
                                      locId,
                                      polId,
                                      draft.playerCharId
                                    );
                                    playCue(res.ok ? "seal_stamp" : "alert");
                                    handleFeedback(res.message, !res.ok);
                                    return res.ok ? res.message : null;
                                  });
                                }}
                                data-testid={`delegate-${locId}-${polId}`}
                              >
                                {t(`shared.policies.${polId}`)}
                              </button>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Extracted Strategic Commands */}
              <CouncilStrategicCommands
                state={state}
                player={player}
                playerOrg={playerOrg}
                isLeader={isLeader}
                ownedLocations={ownedLocations}
                orgOfficers={orgOfficers}
                onMutateState={onMutateState}
                onFeedback={handleFeedback}
              />
            </div>
          ) : (
            <CouncilAppointmentsTab
              state={state}
              player={player}
              playerOrg={playerOrg}
              isSovereign={isSovereign}
              merit={merit}
              ownedLocations={ownedLocations}
              orgOfficers={orgOfficers}
              onMutateState={onMutateState}
              onFeedback={handleFeedback}
            />
          )}
        </div>
      </div>
    </div>
  );
};
