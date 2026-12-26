import React, { useEffect, useMemo, useState } from "react";
import { playCue } from "../../audio/pentatonicSynth";
import { useTranslation } from "../../i18n";
import {
  abandonCouncilMission,
  acceptCouncilMission,
  appointLocationGovernor,
  bestowManualToMember,
  bidRegionalMonopoly,
  canPromote,
  changeTrack,
  checkCouncilMissionStatus,
  closeCouncil,
  completeCouncilMission,
  declareIndependenceOrUsurp,
  dispatchSubordinateExpedition,
  estimateCouncilMission,
  getActiveCouncilMission,
  getCharacterMerit,
  getCurrentCouncilSession,
  getPromotionThreshold,
  getRankTitle,
  getTotalStipend,
  grantConcurrentTitle,
  issueDelegationPolicy,
  MAX_CONCURRENT_TITLES,
  openCouncil,
  openOrgBranch,
  previewConcurrentTitle,
  previewTrackTransition,
  promoteCharacter,
  transferCityGarrison,
  type CouncilSession,
  type TrackTransitionMode,
} from "../../sim/career";
import { getAdjacentLocationIds } from "../../sim/battle";
import { getEffectiveStats } from "../../sim/characterStats";
import { getPortraitCollisionTint, sharesPortraitArt } from "../../ink/artAssets";
import {
  isCharacterOrgSovereign,
  resolveCouncilDecreeContext,
  selectCouncilPresidingCharacter,
} from "../../sim/honorifics";
import { defaultNarrativeProvider } from "../../sim/narrative";
import type { DelegationPolicy, Location, TrackId, WorldState } from "../../sim/types";
import { PortraitCanvas } from "./PortraitCanvas";
import { InkSelect } from "./InkSelect";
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

const TRACK_IDS: TrackId[] = ["court", "sect", "merchant", "outlaw"];

export const CouncilModal: React.FC<CouncilModalProps> = ({
  state,
  onMutateState,
  onLocateOnMap,
  onClose,
}) => {
  const { t } = useTranslation("city");
  const [activeTab, setActiveTab] = useState<"council" | "career">("council");
  const [feedback, setFeedback] = useState<string | null>(null);
  const [feedbackError, setFeedbackError] = useState<boolean>(false);
  const [confirmAbandon, setConfirmAbandon] = useState<boolean>(false);
  const [confirmUsurp, setConfirmUsurp] = useState<boolean>(false);
  const [confirmTrackChange, setConfirmTrackChange] = useState<boolean>(false);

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

  const otherOrgs = useMemo(() => {
    return Object.values(state.organizations)
      .filter((o) => o.id !== player?.orgId)
      .sort((a, b) => a.track.localeCompare(b.track) || a.name.localeCompare(b.name));
  }, [state.organizations, player?.orgId]);

  const [concurrentTargetOrgId, setConcurrentTargetOrgId] = useState<string>(
    () => otherOrgs[0]?.id ?? ""
  );
  const [targetTrack, setTargetTrack] = useState<TrackId>(() => {
    if (!player) return "court";
    if (!player.orgId) return player.track;
    const order: TrackId[] = ["court", "sect", "merchant", "outlaw"];
    return order.find((t) => t !== player.track) ?? "sect";
  });

  const targetTrackOrgs = useMemo(() => {
    return Object.values(state.organizations)
      .filter((o) => o.track === targetTrack)
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [state.organizations, targetTrack]);

  const [targetOrgId, setTargetOrgId] = useState<string>(
    () => targetTrackOrgs[0]?.id ?? ""
  );

  useEffect(() => {
    if (!concurrentTargetOrgId && otherOrgs[0]) {
      setConcurrentTargetOrgId(otherOrgs[0].id);
    }
  }, [concurrentTargetOrgId, otherOrgs]);

  useEffect(() => {
    if (!targetTrackOrgs.some((o) => o.id === targetOrgId)) {
      setTargetOrgId(targetTrackOrgs[0]?.id ?? "");
    }
  }, [targetTrackOrgs, targetOrgId]);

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
        (a, b) =>
          b.stats.politics + b.stats.command - (a.stats.politics + a.stats.command)
      );
  }, [state.characters, playerOrg, player]);

  const bestowRecipients = useMemo(() => {
    if (!player) return [];
    const map = new Map<string, NonNullable<typeof player>>();
    for (const off of orgOfficers) map.set(off.id, off);
    for (const dId of player.discipleIds ?? []) {
      const ch = state.characters[dId];
      if (ch && ch.alive && ch.id !== player.id) map.set(ch.id, ch);
    }
    return Array.from(map.values());
  }, [player, orgOfficers, state.characters]);

  const allRegions = useMemo(
    () => Object.values(state.regions).sort((a, b) => a.id.localeCompare(b.id)),
    [state.regions]
  );

  const [monopolyRegionId, setMonopolyRegionId] = useState<string>("");
  const [transferFromLocId, setTransferFromLocId] = useState<string>("");
  const [transferToLocId, setTransferToLocId] = useState<string>("");
  const [transferAmount, setTransferAmount] = useState<number>(600);
  const [governorLocId, setGovernorLocId] = useState<string>("");
  const [governorOfficerId, setGovernorOfficerId] = useState<string>("");
  const [expeditionStagingLocId, setExpeditionStagingLocId] = useState<string>("");
  const [expeditionTargetLocId, setExpeditionTargetLocId] = useState<string>("");
  const [expeditionOfficerId, setExpeditionOfficerId] = useState<string>("");
  const [bestowRecipientId, setBestowRecipientId] = useState<string>("");
  const [bestowCardId, setBestowCardId] = useState<string>("");
  const [showFoundInput, setShowFoundInput] = useState<boolean>(false);
  const [foundCustomName, setFoundCustomName] = useState<string>("");

  const effectiveMonopolyRegionId =
    allRegions.some((r) => r.id === monopolyRegionId)
      ? monopolyRegionId
      : state.locations[player?.locationId ?? ""]?.regionId ?? allRegions[0]?.id ?? "";

  const effectiveTransferFromId =
    ownedLocations.some((l) => l.id === transferFromLocId)
      ? transferFromLocId
      : ownedLocations[0]?.id ?? "";
  const effectiveTransferToId =
    ownedLocations.some((l) => l.id === transferToLocId && l.id !== effectiveTransferFromId)
      ? transferToLocId
      : ownedLocations.find((l) => l.id !== effectiveTransferFromId)?.id ??
        ownedLocations[ownedLocations.length - 1]?.id ??
        "";

  const effectiveGovernorLocId =
    ownedLocations.some((l) => l.id === governorLocId)
      ? governorLocId
      : ownedLocations[0]?.id ?? "";
  const effectiveGovernorOfficerId =
    orgOfficers.some((o) => o.id === governorOfficerId)
      ? governorOfficerId
      : orgOfficers[0]?.id ?? "";

  const expeditionStagingCandidates = useMemo(
    () => ownedLocations.filter((l) => l.totalGarrison >= 600),
    [ownedLocations]
  );
  const effectiveExpeditionStagingId =
    expeditionStagingCandidates.some((l) => l.id === expeditionStagingLocId)
      ? expeditionStagingLocId
      : expeditionStagingCandidates[0]?.id ?? "";
  const expeditionTargets = useMemo(() => {
    if (!effectiveExpeditionStagingId || !playerOrg) return [];
    const out: Location[] = [];
    for (const id of getAdjacentLocationIds(state, effectiveExpeditionStagingId)) {
      const loc = state.locations[id];
      if (!loc) continue;
      if (loc.ownerOrgId === playerOrg.id) continue;
      if (loc.ownerOrgId && playerOrg.allies.includes(loc.ownerOrgId)) continue;
      out.push(loc);
    }
    return out;
  }, [state, effectiveExpeditionStagingId, playerOrg]);
  const effectiveExpeditionTargetId =
    expeditionTargets.some((l) => l.id === expeditionTargetLocId)
      ? expeditionTargetLocId
      : expeditionTargets[0]?.id ?? "";
  const expeditionGenerals = useMemo(
    () => orgOfficers.slice().sort((a, b) => b.stats.command - a.stats.command),
    [orgOfficers]
  );
  const effectiveExpeditionOfficerId =
    expeditionGenerals.some((o) => o.id === expeditionOfficerId)
      ? expeditionOfficerId
      : expeditionGenerals[0]?.id ?? "";

  const effectiveBestowRecipientId =
    bestowRecipients.some((r) => r.id === bestowRecipientId)
      ? bestowRecipientId
      : bestowRecipients[0]?.id ?? "";
  const effectiveBestowCardId =
    (player?.martialCards ?? []).includes(bestowCardId)
      ? bestowCardId
      : player?.martialCards[0] ?? "";

  if (!player) return null;

  const merit = getCharacterMerit(state, player.id);
  const requiredMerit = getPromotionThreshold(player.rank);
  const promoCheck = canPromote(state, player.id);
  const rankTitle = getRankTitle(state, player.track, player.rank);
  const stipend = getTotalStipend(state, player.id);
  const activeMission = getActiveCouncilMission(state, player.id);
  const isSovereign = isCharacterOrgSovereign(state, player.id);

  const transitionMode: TrackTransitionMode = (() => {
    if (player.track === "outlaw" && targetTrack === "court") return "zhaoan";
    if (player.track === "court" && targetTrack === "sect") return "retire";
    if (targetTrack === "outlaw" && player.track !== "outlaw") return "outlaw";
    return "switch";
  })();

  // QA-030: client-side mirror of the sim guards so disabled buttons explain themselves.
  const monopolyGuard = (() => {
    if (!playerOrg) return { reason: null as string | null, cost: 900 };
    const rankAuth =
      state.tracks[player.track]?.ranks.find((r) => r.rank === player.rank)?.authority ?? [];
    const hasAuthority =
      isLeader ||
      player.rank >= 2 ||
      rankAuth.includes("monopoly_bid") ||
      rankAuth.includes("control_routes");
    const ownExpiry = playerOrg.monopolies?.[effectiveMonopolyRegionId];
    const rivalHolds = Object.values(state.organizations).some(
      (o) =>
        o.id !== playerOrg.id &&
        typeof o.monopolies?.[effectiveMonopolyRegionId] === "number" &&
        o.monopolies[effectiveMonopolyRegionId]! >= state.totalDays
    );
    const cost = rivalHolds ? 1350 : 900;
    let reason: string | null = null;
    if (!hasAuthority) reason = t("council.guards.monopolyNeedRank");
    else if (typeof ownExpiry === "number" && ownExpiry >= state.totalDays) {
      reason = t("council.guards.monopolyAlreadyHeld");
    } else if (player.wealth < cost && playerOrg.treasury < cost) {
      reason = t("council.guards.monopolyNoFunds", {
        cost,
        wealth: player.wealth,
        treasury: playerOrg.treasury,
      });
    }
    return { reason, cost };
  })();

  const concurrentPreview = concurrentTargetOrgId
    ? previewConcurrentTitle(state, player.id, concurrentTargetOrgId)
    : null;
  const concurrentGuardReason: string | null = (() => {
    const target = concurrentTargetOrgId ? state.organizations[concurrentTargetOrgId] : undefined;
    if (!target) return t("council.guards.concurrentNoTarget");
    if (player.concurrentTitles.some((ct) => ct.orgId === target.id)) {
      return t("council.guards.concurrentHeld", { org: target.name });
    }
    if (player.concurrentTitles.length >= MAX_CONCURRENT_TITLES) {
      return t("council.guards.concurrentCap", { max: MAX_CONCURRENT_TITLES });
    }
    if (
      playerOrg &&
      (playerOrg.atWarWith.includes(target.id) || (playerOrg.relations[target.id] ?? 0) < -25)
    ) {
      return t("council.guards.concurrentHostile", { org: target.name });
    }
    const cost = concurrentPreview?.cost ?? 0;
    if (cost === 0 && player.rank < 1 && player.fame < 150) {
      return t("council.guards.concurrentNeedPrestige", { fame: 150 });
    }
    if (cost > 0 && player.wealth < cost) {
      return t("council.guards.concurrentNoFunds", { cost, wealth: player.wealth });
    }
    return null;
  })();

  const deposedLeaderName =
    playerOrg?.leaderId && playerOrg.leaderId !== player.id
      ? state.characters[playerOrg.leaderId]?.name ?? playerOrg.name
      : playerOrg?.name ?? "";

  const transitionPreviewMode = {
    mode: transitionMode,
    label: t(`council.transitions.${transitionMode}.label`),
    desc: t(`council.transitions.${transitionMode}.desc`),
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
              {t("council.title", { org: playerOrg ? playerOrg.name : t("council.wandererFallback") })}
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
            className={`ir-modal-feedback-bar ${feedbackError ? "ir-modal-feedback-bar--error" : ""}`}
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
                  background: "linear-gradient(120deg, rgba(28,22,17,0.92), rgba(45,35,26,0.88))",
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
                  <div style={{ fontSize: 12, color: "#e5cb94", fontWeight: 700, marginBottom: 3 }}>
                    {presidingChar.name} · {presidingRole}
                  </div>
                  <div style={{ fontSize: 13, lineHeight: 1.55, color: "#efe4cf" }}>
                    「{decreeLine}」
                  </div>
                </div>
              </div>
            );
          })()}

          {/* Player Career Status & Promotion Banner */}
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
          >
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <PortraitCanvas character={player} width={64} height={76} />
              <div style={{ fontSize: 13, lineHeight: 1.6 }}>
                <div style={{ fontWeight: 700, fontSize: 16 }}>
                  {player.name}
                  <span style={{ color: "#8F221D", marginLeft: 8, fontSize: 13 }}>
                    {playerOrg?.name ?? t("council.noOrg")} · {rankTitle}
                  </span>
                </div>
                <div>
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
                        width: `${Math.min(100, Math.round((merit / Math.max(1, requiredMerit)) * 100))}%`,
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
                    ? t("council.promoteMax")
                    : promoCheck.eligible
                    ? t("council.promoteEligible", { title: promoCheck.nextTitle })
                    : t("council.promoteLocked")
                }
                disabled={!promoCheck.eligible}
                onClick={() => {
                  onMutateState((draft) => {
                    const res = promoteCharacter(draft, draft.playerCharId);
                    setFeedbackError(!res.ok);
                    setFeedback(res.message);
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
          <div style={{ display: "flex", gap: 8, borderBottom: "1px solid rgba(43,37,31,0.25)", paddingBottom: 8 }}>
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
                              ? t("council.sovereignActiveMissionTag", { title: activeMission.title })
                              : t("council.activeMissionTag", { title: activeMission.title })}
                          </div>
                          <div style={{ fontSize: 13, marginTop: 3 }}>{activeMission.description}</div>
                          <div style={{ fontSize: 12, color: "#4E463D", marginTop: 4 }}>
                            <strong>{t("council.brief.howToLabel")}</strong>
                            {t(`council.missionHowTo.${activeMission.category}`, {
                              defaultValue: activeMission.description,
                            })}
                          </div>
                          <div style={{ fontSize: 12, color: "#5B5146", marginTop: 3, display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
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
                            <span style={{ color: isImpossible ? "#B8312A" : "#2D4C3E", fontWeight: 600 }}>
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
                                  ⌖ {t("council.brief.locateTargetBtn", { location: est.targetLocationName })}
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
                                    {t("council.brief.departNowBtn", { days: est.bestTravelDays })}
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
                              color: mStatus.ready ? "#2D6A4F" : isImpossible ? "#B8312A" : "#8A5A1A",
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
                        <div style={{ display: "flex", flexDirection: "column", gap: 6, alignItems: "flex-end" }}>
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
                                setFeedbackError(!res.ok);
                                setFeedback(res.message);
                                if (!res.ok) playCue("alert");
                                return res.ok ? res.message : null;
                              });
                            }}
                            testId="council-complete-mission-btn"
                          />
                          {!confirmAbandon ? (
                            <button
                              type="button"
                              className="ir-ink-btn"
                              style={{ fontSize: 11.5, padding: "3px 9px", borderColor: "#b8312a", color: "#8F221D" }}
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
                                style={{ fontSize: 11.5, padding: "3px 9px", background: "#B8312A", color: "#fff8eb", borderColor: "#8F221D" }}
                                onClick={() => {
                                  setConfirmAbandon(false);
                                  onMutateState((draft) => {
                                    const res = abandonCouncilMission(draft, draft.playerCharId);
                                    playCue(res.ok ? "wood_clack" : "alert");
                                    setFeedbackError(!res.ok);
                                    setFeedback(res.message);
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

              {/* Candidate Monthly Missions */}
              <div>
                <h3 style={{ margin: "0 0 8px 0", fontSize: 15 }}>
                  {isSovereign ? t("council.sovereignMissionsHeading") : t("council.missionsHeading")}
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
                        costParts.push(t("council.brief.costSilver", { silver: est.estimatedSilverCost }));
                      }
                      if (est.estimatedStaminaCost > 0) {
                        costParts.push(t("council.brief.costStamina", { stamina: est.estimatedStaminaCost }));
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
                            borderLeft: `4px solid ${isAccepted ? "#B8312A" : isCompleted ? "#4B6D5B" : isFailed ? "#7a7066" : "#8A6D44"}`,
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
                            <div style={{ fontSize: 12, color: "#4E463D", marginTop: 4, lineHeight: 1.5 }}>
                              {m.description}
                            </div>

                            {/* Pre-accept Time / Travel / Resource / Completion Briefing */}
                            <div
                              style={{
                                marginTop: 7,
                                padding: "6px 8px",
                                borderRadius: 4,
                                background: "rgba(43,37,31,0.06)",
                                border: `1px solid ${est.reachableInTime ? "rgba(110,88,58,0.22)" : "rgba(184,49,42,0.45)"}`,
                                fontSize: 11.5,
                                lineHeight: 1.5,
                                display: "flex",
                                flexDirection: "column",
                                gap: 2,
                              }}
                              data-testid={`mission-brief-${m.category}`}
                            >
                              <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 4 }}>
                                <span>
                                  {t("council.brief.deadline", { days: m.deadlineDays })}
                                </span>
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
                                    ⌖ {t("council.brief.locateTargetBtn", { location: est.targetLocationName })}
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
                                  setFeedbackError(!res.ok);
                                  setFeedback(res.message);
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
                                    setFeedbackError(!res.ok);
                                    setFeedback(res.message);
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

              {/* Track-Specific Strategic Authority Actions (Monopoly, Branch, Transfer, Governor, Expedition, Bestow, Usurp/Found) */}
              <div className="ir-aged-card" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 10 }}>
                <strong style={{ fontSize: 13.5, color: "#2B251F" }}>
                  {t("council.trackCommandTitle")}
                </strong>

                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                  {playerOrg && (player.track === "merchant" || player.track === "sect") && (
                    <button
                      type="button"
                      className="ir-plaque-btn"
                      onClick={() => {
                        onMutateState((draft) => {
                          const p = draft.characters[draft.playerCharId]!;
                          const res = openOrgBranch(draft, p.locationId, p.id);
                          playCue(res.ok ? "seal_stamp" : "alert");
                          setFeedbackError(!res.ok);
                          setFeedback(res.message);
                          return res.ok ? res.message : null;
                        });
                      }}
                      data-testid="council-open-branch-btn"
                    >
                      {t("council.openBranchBtn")}
                    </button>
                  )}

                  {playerOrg && player.track === "merchant" && allRegions.length > 0 && (
                    <div style={{ display: "inline-flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                      <InkSelect
                        variant="paper"
                        compact
                        value={effectiveMonopolyRegionId}
                        onChange={(val) => setMonopolyRegionId(val)}
                        testId="council-monopoly-region-select"
                        options={allRegions.map((reg) => {
                          const activeOwner = Object.values(state.organizations).find((o) => {
                            const exp = o.monopolies?.[reg.id];
                            return typeof exp === "number" && exp >= state.totalDays;
                          });
                          const status = !activeOwner
                            ? t("council.monopolyStatusOpen")
                            : activeOwner.id === playerOrg.id
                            ? t("council.monopolyStatusOurs")
                            : t("council.monopolyStatusRival", { org: activeOwner.name });
                          return {
                            value: reg.id,
                            label: t("council.monopolyRegionOption", {
                              region: reg.name,
                              status,
                            }),
                          };
                        })}
                      />
                      <button
                        type="button"
                        className="ir-plaque-btn"
                        disabled={Boolean(monopolyGuard.reason)}
                        title={
                          monopolyGuard.reason ??
                          t("council.guards.monopolyCostHint", { cost: monopolyGuard.cost })
                        }
                        aria-describedby="council-monopoly-guard"
                        onClick={() => {
                          onMutateState((draft) => {
                            const p = draft.characters[draft.playerCharId]!;
                            const res = bidRegionalMonopoly(
                              draft,
                              effectiveMonopolyRegionId,
                              p.id
                            );
                            playCue(res.ok ? "abacus" : "alert");
                            setFeedbackError(!res.ok);
                            setFeedback(res.message);
                            return res.ok ? res.message : null;
                          });
                        }}
                        data-testid="council-bid-monopoly-btn"
                      >
                        {t("council.bidMonopolyDynamicBtn")}
                      </button>
                      <span
                        id="council-monopoly-guard"
                        style={{
                          fontSize: 11,
                          color: monopolyGuard.reason ? "#8F221D" : "#5B5146",
                        }}
                        data-testid="council-monopoly-guard"
                      >
                        {monopolyGuard.reason ??
                          t("council.guards.monopolyCostHint", { cost: monopolyGuard.cost })}
                      </span>
                    </div>
                  )}
                </div>

                {playerOrg &&
                  ownedLocations.length >= 2 &&
                  (isLeader || player.rank >= 3) && (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                      <InkSelect
                        variant="paper"
                        compact
                        value={effectiveTransferFromId}
                        onChange={(val) => setTransferFromLocId(val)}
                        testId="council-transfer-from-select"
                        options={ownedLocations.map((loc) => ({
                          value: loc.id,
                          label: t("council.transferFromOption", {
                            name: loc.name,
                            garrison: loc.totalGarrison,
                          }),
                        }))}
                      />
                      <InkSelect
                        variant="paper"
                        compact
                        value={effectiveTransferToId}
                        onChange={(val) => setTransferToLocId(val)}
                        testId="council-transfer-to-select"
                        options={ownedLocations
                          .filter((loc) => loc.id !== effectiveTransferFromId)
                          .map((loc) => ({
                            value: loc.id,
                            label: t("council.transferToOption", {
                              name: loc.name,
                              garrison: loc.totalGarrison,
                            }),
                          }))}
                      />
                      <InkSelect
                        variant="paper"
                        compact
                        value={String(transferAmount)}
                        onChange={(val) => setTransferAmount(Number(val))}
                        testId="council-transfer-amount-select"
                        options={[300, 600, 1200].map((amt) => ({
                          value: String(amt),
                          label: t("council.transferAmountOption", { amount: amt }),
                        }))}
                      />
                      <button
                        type="button"
                        className="ir-plaque-btn"
                        onClick={() => {
                          onMutateState((draft) => {
                            if (!effectiveTransferFromId || !effectiveTransferToId) return null;
                            const res = transferCityGarrison(
                              draft,
                              effectiveTransferFromId,
                              effectiveTransferToId,
                              transferAmount,
                              draft.playerCharId
                            );
                            playCue(res.ok ? "war_drum" : "alert");
                            setFeedbackError(!res.ok);
                            setFeedback(res.message);
                            return res.ok ? res.message : null;
                          });
                        }}
                        data-testid="council-transfer-garrison-btn"
                      >
                        {t("council.transferGarrisonExecBtn")}
                      </button>
                    </div>
                  )}

                {playerOrg &&
                  ownedLocations.length >= 1 &&
                  orgOfficers.length >= 1 &&
                  (isLeader || player.rank >= 3) && (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                      <InkSelect
                        variant="paper"
                        compact
                        value={effectiveGovernorLocId}
                        onChange={(val) => setGovernorLocId(val)}
                        testId="council-governor-loc-select"
                        options={ownedLocations.map((loc) => ({
                          value: loc.id,
                          label: t("council.governorLocOption", {
                            name: loc.name,
                            ruler: loc.rulerCharId
                              ? state.characters[loc.rulerCharId]?.name ?? t("shared.none")
                              : t("shared.none"),
                          }),
                        }))}
                      />
                      <InkSelect
                        variant="paper"
                        compact
                        value={effectiveGovernorOfficerId}
                        onChange={(val) => setGovernorOfficerId(val)}
                        testId="council-governor-officer-select"
                        options={orgOfficers.map((off) => {
                          const eff = getEffectiveStats(state, off);
                          return {
                            value: off.id,
                            label: t("council.governorOfficerOption", {
                              name: off.name,
                              politics: eff.politics,
                              command: eff.command,
                            }),
                          };
                        })}
                      />
                      <button
                        type="button"
                        className="ir-plaque-btn"
                        onClick={() => {
                          onMutateState((draft) => {
                            const res = appointLocationGovernor(
                              draft,
                              effectiveGovernorLocId,
                              effectiveGovernorOfficerId,
                              draft.playerCharId
                            );
                            playCue(res.ok ? "seal_stamp" : "alert");
                            setFeedbackError(!res.ok);
                            setFeedback(res.message);
                            return res.ok ? res.message : null;
                          });
                        }}
                        data-testid="council-appoint-governor-btn"
                      >
                        {t("council.appointGovernorBtn")}
                      </button>
                    </div>
                  )}

                {playerOrg &&
                  (player.track === "court" || player.track === "outlaw") &&
                  expeditionStagingCandidates.length > 0 &&
                  expeditionTargets.length > 0 &&
                  expeditionGenerals.length > 0 &&
                  (isLeader || player.rank >= 3) && (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                      <InkSelect
                        variant="paper"
                        compact
                        value={effectiveExpeditionStagingId}
                        onChange={(val) => setExpeditionStagingLocId(val)}
                        testId="council-expedition-staging-select"
                        options={expeditionStagingCandidates.map((loc) => ({
                          value: loc.id,
                          label: t("council.transferFromOption", {
                            name: loc.name,
                            garrison: loc.totalGarrison,
                          }),
                        }))}
                      />
                      <InkSelect
                        variant="paper"
                        compact
                        value={effectiveExpeditionTargetId}
                        onChange={(val) => setExpeditionTargetLocId(val)}
                        testId="council-expedition-target-select"
                        options={expeditionTargets.map((loc) => ({
                          value: loc.id,
                          label: t("council.expeditionTargetOption", {
                            name: loc.name,
                            garrison: loc.totalGarrison,
                          }),
                        }))}
                      />
                      <InkSelect
                        variant="paper"
                        compact
                        value={effectiveExpeditionOfficerId}
                        onChange={(val) => setExpeditionOfficerId(val)}
                        testId="council-expedition-officer-select"
                        options={expeditionGenerals.map((off) => {
                          const eff = getEffectiveStats(state, off);
                          return {
                            value: off.id,
                            label: t("council.expeditionOfficerOption", {
                              name: off.name,
                              command: eff.command,
                              martial: eff.martial,
                            }),
                          };
                        })}
                      />
                      <button
                        type="button"
                        className="ir-plaque-btn"
                        onClick={() => {
                          onMutateState((draft) => {
                            const res = dispatchSubordinateExpedition(
                              draft,
                              effectiveExpeditionStagingId,
                              effectiveExpeditionTargetId,
                              effectiveExpeditionOfficerId,
                              draft.playerCharId
                            );
                            playCue(res.ok ? "war_drum" : "alert");
                            setFeedbackError(!res.ok);
                            setFeedback(res.message);
                            return res.ok ? res.message : null;
                          });
                        }}
                        data-testid="council-dispatch-expedition-btn"
                      >
                        {t("council.dispatchExpeditionBtn")}
                      </button>
                    </div>
                  )}

                {player.track === "sect" &&
                  player.martialCards.length > 0 &&
                  bestowRecipients.length > 0 &&
                  (isLeader || player.rank >= 3 || (player.discipleIds?.length ?? 0) > 0) && (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                      <InkSelect
                        variant="paper"
                        compact
                        value={effectiveBestowRecipientId}
                        onChange={(val) => setBestowRecipientId(val)}
                        testId="council-bestow-member-select"
                        options={bestowRecipients.map((m) => ({
                          value: m.id,
                          label: t("council.bestowMemberOption", {
                            name: m.name,
                            martial: getEffectiveStats(state, m).martial,
                          }),
                        }))}
                      />
                      <InkSelect
                        variant="paper"
                        compact
                        value={effectiveBestowCardId}
                        onChange={(val) => setBestowCardId(val)}
                        testId="council-bestow-skill-select"
                        options={player.martialCards.map((cid) => ({
                          value: cid,
                          label: t("council.bestowSkillOption", {
                            name: state.martialCards[cid]?.name ?? cid,
                          }),
                        }))}
                      />
                      <button
                        type="button"
                        className="ir-plaque-btn"
                        onClick={() => {
                          onMutateState((draft) => {
                            const res = bestowManualToMember(
                              draft,
                              effectiveBestowRecipientId,
                              effectiveBestowCardId,
                              draft.playerCharId
                            );
                            playCue(res.ok ? "guqin_pluck" : "alert");
                            setFeedbackError(!res.ok);
                            setFeedback(res.message);
                            return res.ok ? res.message : null;
                          });
                        }}
                        data-testid="council-bestow-manual-btn"
                      >
                        {t("council.bestowManualBtn")}
                      </button>
                    </div>
                  )}

                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                  {playerOrg && !isLeader && !confirmUsurp && (
                    <div style={{ display: "inline-flex", flexDirection: "column", gap: 3 }}>
                      <button
                        type="button"
                        className="ir-plaque-btn"
                        style={{ borderColor: "#B8312A" }}
                        disabled={player.rank < 3}
                        title={
                          player.rank < 3
                            ? t("council.guards.usurpLockedRank", { rank: player.rank })
                            : t("council.guards.usurpHint")
                        }
                        aria-describedby="council-usurp-hint"
                        onClick={() => {
                          playCue("wood_clack");
                          setConfirmUsurp(true);
                        }}
                        data-testid="council-usurp-btn"
                      >
                        {t("council.usurpBtn")}
                      </button>
                      <span
                        id="council-usurp-hint"
                        style={{ fontSize: 11, color: player.rank < 3 ? "#8F221D" : "#5B5146" }}
                        data-testid="council-usurp-hint"
                      >
                        {player.rank < 3
                          ? t("council.guards.usurpLockedRank", { rank: player.rank })
                          : t("council.guards.usurpHint")}
                      </span>
                    </div>
                  )}
                  {playerOrg && !isLeader && confirmUsurp && (
                    <div
                      role="alertdialog"
                      aria-label={t("council.usurpBtn")}
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        gap: 6,
                        alignItems: "center",
                        padding: "6px 8px",
                        border: "1px solid rgba(184,49,42,0.55)",
                        borderRadius: 4,
                        background: "rgba(184,49,42,0.07)",
                      }}
                      data-testid="council-usurp-confirm-box"
                    >
                      <span style={{ fontSize: 12, color: "#8F221D", fontWeight: 600, flex: "1 1 220px" }}>
                        {t("council.guards.usurpConfirmWarn", { leader: deposedLeaderName })}
                      </span>
                      <button
                        type="button"
                        className="ir-ink-btn"
                        style={{ background: "#B8312A", color: "#fff8eb", borderColor: "#8F221D" }}
                        onClick={() => {
                          setConfirmUsurp(false);
                          onMutateState((draft) => {
                            const res = declareIndependenceOrUsurp(
                              draft,
                              "usurp",
                              undefined,
                              draft.playerCharId
                            );
                            playCue(res.ok ? "seal_stamp" : "alert");
                            setFeedbackError(!res.ok);
                            setFeedback(res.message);
                            return res.ok ? res.message : null;
                          });
                        }}
                        data-testid="council-confirm-usurp-btn"
                      >
                        {t("council.guards.usurpConfirmBtn")}
                      </button>
                      <button
                        type="button"
                        className="ir-ink-btn"
                        onClick={() => {
                          playCue("wood_clack");
                          setConfirmUsurp(false);
                        }}
                        data-testid="council-cancel-usurp-btn"
                      >
                        {t("council.guards.cancelBtn")}
                      </button>
                    </div>
                  )}
                  {!isLeader && !showFoundInput && (
                    <button
                      type="button"
                      className="ir-plaque-btn"
                      style={{ borderColor: "#c89d42" }}
                      onClick={() => {
                        playCue("wood_clack");
                        setShowFoundInput(true);
                      }}
                      data-testid="council-found-faction-btn"
                    >
                      {t("council.foundFactionBtn")}
                    </button>
                  )}
                  {!isLeader && showFoundInput && (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                      <input
                        className="ir-input"
                        style={{ width: 200 }}
                        maxLength={16}
                        placeholder={t("council.foundNamePlaceholder")}
                        value={foundCustomName}
                        onChange={(e) => setFoundCustomName(e.target.value)}
                        data-testid="council-found-name-input"
                      />
                      <button
                        type="button"
                        className="ir-plaque-btn"
                        style={{ borderColor: "#c89d42" }}
                        onClick={() => {
                          onMutateState((draft) => {
                            const res = declareIndependenceOrUsurp(
                              draft,
                              "found_faction",
                              foundCustomName.trim() || undefined,
                              draft.playerCharId
                            );
                            playCue(res.ok ? "war_drum" : "alert");
                            setFeedbackError(!res.ok);
                            setFeedback(res.message);
                            if (res.ok) {
                              setShowFoundInput(false);
                              setFoundCustomName("");
                            }
                            return res.ok ? res.message : null;
                          });
                        }}
                        data-testid="council-confirm-found-faction-btn"
                      >
                        {t("council.foundConfirmBtn")}
                      </button>
                      <button
                        type="button"
                        className="ir-ink-btn"
                        onClick={() => {
                          playCue("wood_clack");
                          setShowFoundInput(false);
                        }}
                      >
                        {t("council.foundCancelBtn")}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          ) : (
            /* Career Cross-Track Concurrent Titles & Primary Transitions */
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              {/* Active Concurrent Titles */}
              <div className="ir-aged-card" style={{ padding: 12 }}>
                <h3 style={{ margin: "0 0 8px 0", fontSize: 15 }}>
                  {t("council.concurrentHeading")}
                </h3>
                {player.concurrentTitles.length === 0 ? (
                  <div style={{ fontSize: 13, color: "#5B5146" }}>
                    {t("council.concurrentEmpty")}
                  </div>
                ) : (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                    {player.concurrentTitles.map((ct) => (
                      <div
                        key={`${ct.orgId}_${ct.titleName}`}
                        className="ir-woodblock-panel"
                        style={{ padding: "6px 10px", fontSize: 12 }}
                      >
                        <strong>{ct.titleName}</strong> ·{" "}
                        {state.organizations[ct.orgId]?.name ?? ct.orgId}
                        {t("council.concurrentStipend", { stipend: ct.stipend })}
                      </div>
                    ))}
                  </div>
                )}

                <div
                  style={{
                    marginTop: 12,
                    paddingTop: 10,
                    borderTop: "1px solid rgba(43,37,31,0.2)",
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    gap: 10,
                  }}
                >
                  <label htmlFor="concurrent-org-select" style={{ fontSize: 13, fontWeight: 700 }}>
                    {t("council.concurrentOrgLabel")}
                  </label>
                  <InkSelect
                    id="concurrent-org-select"
                    variant="paper"
                    value={concurrentTargetOrgId}
                    options={otherOrgs.map((org) => ({
                      value: org.id,
                      label: `[${t(`shared.tracks.${org.track}`)}] ${org.name}`,
                    }))}
                    onChange={(v) => setConcurrentTargetOrgId(v)}
                    testId="council-concurrent-org-select"
                  />
                  {(() => {
                    const concPreview = concurrentPreview;
                    const btnLabel =
                      concPreview && concPreview.cost > 0
                        ? t("council.concurrentGrantWithCost", {
                            title: concPreview.titleName,
                            cost: concPreview.cost,
                          })
                        : player.track === "merchant"
                        ? t("council.concurrentGrantMerchant")
                        : t("council.concurrentGrantOther");
                    return (
                      <>
                      <SealStampButton
                        label={btnLabel}
                        disabled={!concurrentTargetOrgId || Boolean(concurrentGuardReason)}
                        onClick={() => {
                          onMutateState((draft) => {
                            const res = grantConcurrentTitle(
                              draft,
                              draft.playerCharId,
                              concurrentTargetOrgId
                            );
                            setFeedbackError(!res.ok);
                            setFeedback(res.message);
                            if (!res.ok) playCue("alert");
                            return res.ok ? res.message : null;
                          });
                        }}
                        testId="council-grant-concurrent-btn"
                      />
                      {concurrentGuardReason && (
                        <span
                          role="note"
                          style={{ fontSize: 11.5, color: "#8F221D", fontWeight: 600 }}
                          data-testid="council-concurrent-guard"
                        >
                          {concurrentGuardReason}
                        </span>
                      )}
                      </>
                    );
                  })()}
                </div>
              </div>

              {/* Primary Track Transition */}
              <div className="ir-aged-card" style={{ padding: 12 }}>
                <h3 style={{ margin: "0 0 8px 0", fontSize: 15 }}>
                  {t("council.transitionHeading")}
                </h3>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
                  {TRACK_IDS.map((tr) => (
                    <button
                      key={tr}
                      type="button"
                      className={`ir-ink-btn ${targetTrack === tr ? "active" : ""}`}
                      onClick={() => {
                        playCue("wood_clack");
                        setConfirmTrackChange(false);
                        setTargetTrack(tr);
                      }}
                      data-testid={`council-track-opt-${tr}`}
                    >
                      {t(`shared.tracks.${tr}`)}
                    </button>
                  ))}
                </div>

                {/* 5-Rank Career Ladder & Authority Preview for Selected Track */}
                {(() => {
                  const trackDef = state.tracks[targetTrack];
                  if (!trackDef) return null;
                  return (
                    <div
                      style={{
                        display: "grid",
                        gridTemplateColumns: "repeat(auto-fit, minmax(145px, 1fr))",
                        gap: 6,
                        marginBottom: 10,
                      }}
                    >
                      {trackDef.ranks.map((rDef) => {
                        const isCurrent = player.track === targetTrack && player.rank === rDef.rank;
                        return (
                          <div
                            key={rDef.rank}
                            style={{
                              padding: "6px 8px",
                              borderRadius: 4,
                              border: `1px solid ${isCurrent ? "#B8312A" : "rgba(110,88,58,0.3)"}`,
                              background: isCurrent ? "rgba(184,49,42,0.08)" : "rgba(255,250,240,0.6)",
                              fontSize: 11.5,
                              lineHeight: 1.45,
                            }}
                          >
                            <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700, color: isCurrent ? "#8F221D" : "#2b231b" }}>
                              <span>{rDef.title}</span>
                              <span>R{rDef.rank}</span>
                            </div>
                            <div style={{ fontSize: 10.5, color: "#6E5A3E" }}>
                              {t("council.ladderStipend", { stipend: rDef.stipend })}
                            </div>
                            <div style={{ fontSize: 10.5, color: "#4E463D", marginTop: 2 }}>
                              {rDef.authority
                                .map((a) => t(`council.authorities.${a}`, { defaultValue: a }))
                                .join(" · ")}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                })()}

                <div style={{ fontSize: 13, color: "#4E463D", marginBottom: 6 }}>
                  {t("council.transitionModeLabel")}
                  <strong>{transitionPreviewMode.label}</strong> — {transitionPreviewMode.desc}
                </div>
                {(() => {
                  const rankPrev = previewTrackTransition(state, player.id, targetTrack);
                  return (
                    <div
                      style={{
                        fontSize: 12,
                        color: rankPrev.toRank < rankPrev.fromRank ? "#8F221D" : "#2D4C3E",
                        fontWeight: 600,
                        marginBottom: 10,
                      }}
                    >
                      {t("council.transitionRankWarn", {
                        fromRank: rankPrev.fromRank,
                        toRank: rankPrev.toRank,
                        toTitle: rankPrev.toTitle,
                      })}
                    </div>
                  );
                })()}

                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
                  <label htmlFor="transition-org-select" style={{ fontSize: 13, fontWeight: 700 }}>
                    {t("council.transitionOrgLabel")}
                  </label>
                  <InkSelect
                    id="transition-org-select"
                    variant="paper"
                    value={targetOrgId}
                    options={targetTrackOrgs.map((org) => ({
                      value: org.id,
                      label: t("council.transitionOrgOption", {
                        name: org.name,
                        hq: state.locations[org.hqLocationId]?.name ?? org.hqLocationId,
                      }),
                    }))}
                    onChange={(v) => {
                      setConfirmTrackChange(false);
                      setTargetOrgId(v);
                    }}
                    testId="council-transition-org-select"
                  />
                  <SealStampButton
                    label={t("council.transitionBtn", { label: transitionPreviewMode.label })}
                    disabled={!targetOrgId || targetOrgId === player.orgId || confirmTrackChange}
                    onClick={() => {
                      playCue("wood_clack");
                      setConfirmTrackChange(true);
                    }}
                    testId="council-change-track-btn"
                  />
                </div>
                {confirmTrackChange && targetOrgId && targetOrgId !== player.orgId && (
                  <div
                    role="alertdialog"
                    aria-label={t("council.transitionBtn", { label: transitionPreviewMode.label })}
                    style={{
                      marginTop: 10,
                      display: "flex",
                      flexWrap: "wrap",
                      gap: 6,
                      alignItems: "center",
                      padding: "6px 8px",
                      border: "1px solid rgba(184,49,42,0.55)",
                      borderRadius: 4,
                      background: "rgba(184,49,42,0.07)",
                    }}
                    data-testid="council-track-confirm-box"
                  >
                    <span style={{ fontSize: 12, color: "#8F221D", fontWeight: 600, flex: "1 1 220px" }}>
                      {t("council.guards.trackConfirmWarn", {
                        org: playerOrg?.name ?? t("council.wandererFallback"),
                        merit,
                      })}
                    </span>
                    <button
                      type="button"
                      className="ir-ink-btn"
                      style={{ background: "#B8312A", color: "#fff8eb", borderColor: "#8F221D" }}
                      onClick={() => {
                        setConfirmTrackChange(false);
                        onMutateState((draft) => {
                          const res = changeTrack(
                            draft,
                            draft.playerCharId,
                            targetTrack,
                            targetOrgId
                          );
                          setFeedbackError(!res.ok);
                          setFeedback(res.message);
                          if (!res.ok) playCue("alert");
                          return res.ok ? res.message : null;
                        });
                      }}
                      data-testid="council-confirm-change-track-btn"
                    >
                      {t("council.guards.trackConfirmBtn")}
                    </button>
                    <button
                      type="button"
                      className="ir-ink-btn"
                      onClick={() => {
                        playCue("wood_clack");
                        setConfirmTrackChange(false);
                      }}
                      data-testid="council-cancel-change-track-btn"
                    >
                      {t("council.guards.cancelBtn")}
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
