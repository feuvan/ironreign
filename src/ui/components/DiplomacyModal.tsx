import React, { useMemo, useState } from "react";
import { playCue } from "../../audio/pentatonicSynth";
import { useTranslation } from "../../i18n";
import {
  breakAlliance,
  canExecuteDiplomacy,
  canRequestAlliedAid,
  canSowDiscord,
  declareWar,
  embargoOrganization,
  evaluateDiplomacyAcceptance,
  fundOrganization,
  getEligibleAlliedAidTargets,
  isOrgEmbargoedBy,
  proposeAlliance,
  proposePeace,
  requestAlliedAid,
  sowDiscordBetweenOrgs,
} from "../../sim/diplomacy";
import type { WorldState } from "../../sim/types";
import { useModalFocusTrap } from "../hooks/useModalFocusTrap";
import { PortraitCanvas } from "./PortraitCanvas";

export interface DiplomacyModalProps {
  state: WorldState;
  onMutateState: (updater: (draft: WorldState) => string | null) => void;
  onLocateOnMap?: (locationId: string) => void;
  onClose: () => void;
}

type DiplomacyFilter = "all" | "ally" | "war" | "neutral";

type DiplomacyConfirmAction = { orgId: string; kind: "war" | "break" } | null;
type DiplomacyAuxAction =
  | { orgId: string; kind: "aid"; targetLocId: string }
  | { orgId: string; kind: "discord"; partnerOrgId: string }
  | null;

export const DiplomacyModal: React.FC<DiplomacyModalProps> = ({
  state,
  onMutateState,
  onLocateOnMap,
  onClose,
}) => {
  const { t } = useTranslation("city");
  const [filter, setFilter] = useState<DiplomacyFilter>("all");
  const [feedback, setFeedback] = useState<string | null>(null);
  const [feedbackError, setFeedbackError] = useState(false);
  // QA-028: irreversible diplomatic acts (declare war / break alliance) need a second click.
  const [confirmAction, setConfirmAction] = useState<DiplomacyConfirmAction>(null);
  const [auxAction, setAuxAction] = useState<DiplomacyAuxAction>(null);
  const focusTrapRef = useModalFocusTrap<HTMLDivElement>();

  const player = state.characters[state.playerCharId];
  const myOrg = player?.orgId ? state.organizations[player.orgId] : undefined;

  const otherOrgs = useMemo(() => {
    const list = Object.values(state.organizations)
      .filter((o) => o.id !== myOrg?.id)
      .sort((a, b) => {
        const aWar = myOrg?.atWarWith.includes(a.id) ? 0 : 1;
        const bWar = myOrg?.atWarWith.includes(b.id) ? 0 : 1;
        if (aWar !== bWar) return aWar - bWar;
        const aAlly = myOrg?.allies.includes(a.id) ? 0 : 1;
        const bAlly = myOrg?.allies.includes(b.id) ? 0 : 1;
        if (aAlly !== bAlly) return aAlly - bAlly;
        return a.name.localeCompare(b.name);
      });

    if (filter === "ally") return list.filter((o) => myOrg?.allies.includes(o.id));
    if (filter === "war") return list.filter((o) => myOrg?.atWarWith.includes(o.id));
    if (filter === "neutral") {
      return list.filter(
        (o) => !myOrg?.allies.includes(o.id) && !myOrg?.atWarWith.includes(o.id)
      );
    }
    return list;
  }, [state.organizations, myOrg, filter]);

  if (!player) return null;

  return (
    <div
      className="ir-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={t("common:safeguard.diplomacyAria")}
      data-testid="diplomacy-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          playCue("wood_clack");
          onClose();
        }
      }}
    >
      <div
        ref={focusTrapRef}
        className="ir-woodblock-panel ir-modal-card"
        style={{ width: "min(960px, 96vw)", maxHeight: "90vh" }}
      >
        <div className="ir-modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <h2 className="ir-modal-title">{t("diplomacy.title")}</h2>
            {myOrg && (
              <>
                <span className="ir-badge">{myOrg.name}</span>
                <span className="ir-badge" style={{ color: "#9adcb3" }}>
                  {t("diplomacy.allyCount", { count: myOrg.allies.length })}
                </span>
                <span className="ir-badge" style={{ color: "#ff9b8b" }}>
                  {t("diplomacy.warCount", { count: myOrg.atWarWith.length })}
                </span>
              </>
            )}
          </div>
          <button
            type="button"
            className="ir-ink-btn"
            onClick={() => {
              playCue("wood_clack");
              onClose();
            }}
            data-testid="diplomacy-close-btn"
          >
            {t("diplomacy.closeBtn")}
          </button>
        </div>

        {feedback && (
          <div
            className={`ir-modal-feedback-bar ${feedbackError ? "ir-modal-feedback-bar--error" : ""}`}
            data-testid="diplomacy-feedback"
          >
            <span style={{ flex: 1 }}>{feedback}</span>
            <button
              type="button"
              className="ir-toast-close"
              style={{ color: feedbackError ? "#7a1c16" : "#4E463D" }}
              aria-label={t("diplomacy.closeBtn")}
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
          {state.activeCoalition && (() => {
            const pact = state.activeCoalition;
            const hegemon = state.organizations[pact.targetHegemonOrgId];
            const leader = state.organizations[pact.leaderOrgId];
            const daysLeft = Math.max(1, pact.expiresDay - state.totalDays);
            return (
              <div
                className="ir-aged-card"
                style={{
                  padding: "10px 12px",
                  borderLeft: "4px solid #8F221D",
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                }}
                data-testid="diplomacy-coalition-banner"
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    flexWrap: "wrap",
                    minWidth: 0,
                  }}
                >
                  <span
                    className="ir-badge"
                    style={{
                      color: "#8F221D",
                      borderColor: "rgba(143,34,29,0.55)",
                      fontWeight: 700,
                    }}
                  >
                    {t("sim:coalition.banner_title")}
                  </span>
                  <span
                    style={{
                      fontSize: 12.5,
                      color: "#2B251F",
                      fontWeight: 600,
                      overflowWrap: "anywhere",
                      minWidth: 0,
                      flex: "1 1 200px",
                    }}
                  >
                    {t("sim:coalition.banner_desc", {
                      leader: leader?.name ?? pact.leaderOrgId,
                      count: pact.memberOrgIds.length,
                      hegemon: hegemon?.name ?? pact.targetHegemonOrgId,
                      days: daysLeft,
                    })}
                  </span>
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                  {pact.memberOrgIds.map((mId) => {
                    const mOrg = state.organizations[mId];
                    return (
                      <span
                        key={mId}
                        className="ir-badge"
                        style={{
                          fontSize: 11,
                          color: "#3F352B",
                          borderColor: "rgba(138,109,68,0.45)",
                        }}
                      >
                        {mOrg?.name ?? mId}
                      </span>
                    );
                  })}
                </div>
              </div>
            );
          })()}

          {!myOrg ? (
            <div className="ir-aged-card" style={{ padding: 14, fontSize: 13.5, color: "#5B5146" }}>
              {t("diplomacy.noOrgBanner")}
            </div>
          ) : (
            <>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 8,
                }}
              >
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {(["all", "war", "ally", "neutral"] as DiplomacyFilter[]).map((f) => (
                    <button
                      key={f}
                      type="button"
                      className={`ir-ink-btn ${filter === f ? "active" : ""}`}
                      onClick={() => {
                        playCue("wood_clack");
                        setFilter(f);
                      }}
                      data-testid={`diplomacy-filter-${f}`}
                    >
                      {t(`diplomacy.filters.${f}`)}
                    </button>
                  ))}
                </div>
                <span style={{ fontSize: 12, color: "#5B5146" }}>
                  {t("diplomacy.playerSilver", { wealth: player.wealth, treasury: myOrg.treasury })}
                </span>
              </div>

              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fill, minmax(min(290px, 100%), 1fr))",
                  gap: 10,
                }}
              >
                {otherOrgs.map((org) => {
                  const isWar = myOrg.atWarWith.includes(org.id);
                  const isAlly = myOrg.allies.includes(org.id);
                  const rel = myOrg.relations[org.id] ?? 0;
                  const leader = org.leaderId ? state.characters[org.leaderId] : undefined;
                  const hqName = state.locations[org.hqLocationId]?.name ?? org.hqLocationId;

                  const warCheck = canExecuteDiplomacy(state, player.id, org.id, "declare_war");
                  const peaceCheck = canExecuteDiplomacy(state, player.id, org.id, "propose_peace");
                  const allyCheck = canExecuteDiplomacy(state, player.id, org.id, "propose_alliance");
                  const breakCheck = canExecuteDiplomacy(state, player.id, org.id, "break_alliance");
                  const fundCheck = canExecuteDiplomacy(state, player.id, org.id, "fund_org");
                  const embargoCheck = canExecuteDiplomacy(state, player.id, org.id, "embargo_org");
                  const aidTargets = isAlly ? getEligibleAlliedAidTargets(state, org.id, player.id) : [];
                  const aidCheck = isAlly
                    ? canRequestAlliedAid(state, org.id, aidTargets[0]?.id, player.id)
                    : null;
                  const discordPartners = Object.values(state.organizations)
                    .filter((cand) => cand.id !== org.id && cand.id !== myOrg.id)
                    .sort((a, b) => {
                      const aCoal = state.activeCoalition?.memberOrgIds.includes(a.id) ? 0 : 1;
                      const bCoal = state.activeCoalition?.memberOrgIds.includes(b.id) ? 0 : 1;
                      if (aCoal !== bCoal) return aCoal - bCoal;
                      const aAlly = org.allies.includes(a.id) ? 0 : 1;
                      const bAlly = org.allies.includes(b.id) ? 0 : 1;
                      if (aAlly !== bAlly) return aAlly - bAlly;
                      return a.name.localeCompare(b.name);
                    });
                  const defaultDiscordPartnerId = discordPartners[0]?.id ?? "";
                  const discordCheck = defaultDiscordPartnerId
                    ? canSowDiscord(state, org.id, defaultDiscordPartnerId, player.id)
                    : null;
                  const treatyEval = !isAlly
                    ? evaluateDiplomacyAcceptance(
                        state,
                        myOrg.id,
                        org.id,
                        isWar ? "propose_peace" : "propose_alliance",
                        player.id
                      )
                    : null;
                  const embargoExpiry = org.embargoedBy?.[myOrg.id];
                  const embargoDaysLeft =
                    isOrgEmbargoedBy(state, org.id, myOrg.id) && typeof embargoExpiry === "number"
                      ? Math.max(1, embargoExpiry - state.totalDays)
                      : 0;

                  const relPct = Math.round(((rel + 100) / 200) * 100);

                  return (
                    <div
                      key={org.id}
                      className="ir-aged-card"
                      style={{
                        padding: "10px 12px",
                        display: "flex",
                        flexDirection: "column",
                        gap: 8,
                        borderLeft: `4px solid ${isWar ? "#B8312A" : isAlly ? "#2D6A4F" : "#8A6D44"}`,
                      }}
                      data-testid={`diplomacy-org-${org.id}`}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        {leader && <PortraitCanvas character={leader} width={44} height={54} />}
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                            <strong style={{ fontSize: 14, color: "#1d1813" }}>{org.name}</strong>
                            <span
                              className="ir-badge"
                              style={{
                                color: isWar ? "#B8312A" : isAlly ? "#2D6A4F" : "#5B5146",
                                borderColor: isWar ? "#B8312A" : isAlly ? "#2D6A4F" : undefined,
                              }}
                            >
                              {isWar
                                ? t("diplomacy.statusWar")
                                : isAlly
                                ? t("diplomacy.statusAlly")
                                : t("diplomacy.statusNeutral")}
                            </span>
                          </div>
                          <div style={{ fontSize: 11.5, color: "#5B5146", marginTop: 2, display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            <span>
                              {t(`shared.tracks.${org.track}`)} · {leader?.name ?? "—"}
                            </span>
                            {onLocateOnMap && state.locations[org.hqLocationId] ? (
                              <button
                                type="button"
                                className="ir-ink-btn"
                                style={{ padding: "0px 6px", fontSize: 11 }}
                                onClick={() => {
                                  playCue("wood_clack");
                                  onLocateOnMap(org.hqLocationId);
                                }}
                              >
                                ⌖ {hqName}
                              </button>
                            ) : (
                              <span>· {hqName}</span>
                            )}
                          </div>
                          <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 4 }}>
                            <div
                              style={{
                                flex: 1,
                                height: 5,
                                background: "rgba(91,81,70,0.2)",
                                borderRadius: 3,
                                overflow: "hidden",
                              }}
                            >
                              <div
                                style={{
                                  width: `${relPct}%`,
                                  height: "100%",
                                  background: rel >= 25 ? "#2D6A4F" : rel <= -30 ? "#B8312A" : "#C49A3E",
                                }}
                              />
                            </div>
                            <span style={{ fontSize: 11, fontWeight: 700, color: "#4E463D" }}>
                              {rel >= 0 ? `+${rel}` : rel}
                            </span>
                          </div>
                          {(treatyEval || embargoDaysLeft > 0) && (
                            <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 5 }}>
                              {treatyEval && (
                                <span
                                  className="ir-badge"
                                  style={{
                                    fontSize: 10.5,
                                    color: treatyEval.accepted ? "#2D6A4F" : "#7A3B2E",
                                    borderColor: treatyEval.accepted
                                      ? "rgba(45,106,79,0.5)"
                                      : "rgba(184,49,42,0.4)",
                                  }}
                                  data-testid={`diplomacy-eval-${org.id}`}
                                >
                                  {treatyEval.hasBloodFeud
                                    ? t("diplomacy.evalBloodFeud")
                                    : !isWar && treatyEval.courtOutlawConflict
                                    ? t("diplomacy.evalCourtOutlaw")
                                    : isWar
                                    ? t(
                                        treatyEval.accepted
                                          ? "diplomacy.evalPeaceOk"
                                          : "diplomacy.evalPeaceNo",
                                        {
                                          score: Math.round(treatyEval.score),
                                          req: Math.round(treatyEval.requiredScore),
                                        }
                                      )
                                    : t(
                                        treatyEval.accepted
                                          ? "diplomacy.evalAllyOk"
                                          : "diplomacy.evalAllyNo",
                                        {
                                          score: Math.round(treatyEval.score),
                                          req: Math.round(treatyEval.requiredScore),
                                        }
                                      )}
                                </span>
                              )}
                              {embargoDaysLeft > 0 && (
                                <span
                                  className="ir-badge"
                                  style={{
                                    fontSize: 10.5,
                                    color: "#8F221D",
                                    borderColor: "rgba(184,49,42,0.5)",
                                  }}
                                  data-testid={`diplomacy-embargo-badge-${org.id}`}
                                >
                                  {t("diplomacy.embargoActiveBadge", { days: embargoDaysLeft })}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </div>

                      <div
                        style={{
                          display: "flex",
                          flexWrap: "wrap",
                          gap: 5,
                          paddingTop: 6,
                          borderTop: "1px dashed rgba(43,37,31,0.16)",
                        }}
                      >
                        {isWar ? (
                          <button
                            type="button"
                            className="ir-plaque-btn"
                            aria-disabled={!peaceCheck.ok}
                            style={!peaceCheck.ok ? { opacity: 0.6 } : undefined}
                            title={peaceCheck.reason}
                            onClick={() => {
                              if (!peaceCheck.ok) {
                                playCue("alert");
                                setFeedbackError(true);
                                setFeedback(peaceCheck.reason ?? "");
                                return;
                              }
                              onMutateState((draft) => {
                                const res = proposePeace(draft, org.id);
                                playCue(res.ok ? "seal_stamp" : "alert");
                                setFeedbackError(!res.ok);
                                setFeedback(res.message);
                                return res.ok ? res.message : null;
                              });
                            }}
                            data-testid={`diplomacy-peace-${org.id}`}
                          >
                            {peaceCheck.costSilver > 0
                              ? t("diplomacy.btnPeaceCost", { cost: peaceCheck.costSilver })
                              : t("diplomacy.btnPeace")}
                          </button>
                        ) : (
                          <>
                            {isAlly ? (
                              <button
                                type="button"
                                className="ir-ink-btn"
                                aria-disabled={!breakCheck.ok}
                                style={!breakCheck.ok ? { opacity: 0.6 } : undefined}
                                title={breakCheck.reason}
                                onClick={() => {
                                  if (!breakCheck.ok) {
                                    playCue("alert");
                                    setFeedbackError(true);
                                    setFeedback(breakCheck.reason ?? "");
                                    return;
                                  }
                                  playCue("alert");
                                  setConfirmAction({ orgId: org.id, kind: "break" });
                                }}
                                data-testid={`diplomacy-break-${org.id}`}
                              >
                                {t("diplomacy.btnBreakAlly")}
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="ir-plaque-btn"
                                aria-disabled={!allyCheck.ok}
                                style={!allyCheck.ok ? { opacity: 0.6 } : undefined}
                                title={allyCheck.reason}
                                onClick={() => {
                                  if (!allyCheck.ok) {
                                    playCue("alert");
                                    setFeedbackError(true);
                                    setFeedback(allyCheck.reason ?? "");
                                    return;
                                  }
                                  onMutateState((draft) => {
                                    const res = proposeAlliance(draft, org.id);
                                    playCue(res.ok ? "seal_stamp" : "alert");
                                    setFeedbackError(!res.ok);
                                    setFeedback(res.message);
                                    return res.ok ? res.message : null;
                                  });
                                }}
                                data-testid={`diplomacy-ally-${org.id}`}
                              >
                                {allyCheck.costSilver > 0
                                  ? t("diplomacy.btnAllyCost", { cost: allyCheck.costSilver })
                                  : t("diplomacy.btnAlly")}
                              </button>
                            )}
                            <button
                              type="button"
                              className="ir-ink-btn"
                              style={{
                                borderColor: "#b8312a",
                                color: "#8f221d",
                                ...(!warCheck.ok ? { opacity: 0.6 } : {}),
                              }}
                              aria-disabled={!warCheck.ok}
                              title={warCheck.reason}
                              onClick={() => {
                                if (!warCheck.ok) {
                                  playCue("alert");
                                  setFeedbackError(true);
                                  setFeedback(warCheck.reason ?? "");
                                  return;
                                }
                                playCue("alert");
                                setConfirmAction({ orgId: org.id, kind: "war" });
                              }}
                              data-testid={`diplomacy-war-${org.id}`}
                            >
                              {t("diplomacy.btnWar")}
                            </button>
                          </>
                        )}

                        <button
                          type="button"
                          className="ir-ink-btn"
                          aria-disabled={!fundCheck.ok}
                          style={!fundCheck.ok ? { opacity: 0.6 } : undefined}
                          title={fundCheck.reason}
                          onClick={() => {
                            if (!fundCheck.ok) {
                              playCue("alert");
                              setFeedbackError(true);
                              setFeedback(fundCheck.reason ?? "");
                              return;
                            }
                            onMutateState((draft) => {
                              const res = fundOrganization(draft, org.id);
                              playCue(res.ok ? "abacus" : "alert");
                              setFeedbackError(!res.ok);
                              setFeedback(res.message);
                              return res.ok ? res.message : null;
                            });
                          }}
                          data-testid={`diplomacy-fund-${org.id}`}
                        >
                          {t("diplomacy.btnFund")}
                        </button>

                        <button
                          type="button"
                          className="ir-ink-btn"
                          aria-disabled={!embargoCheck.ok}
                          style={!embargoCheck.ok ? { opacity: 0.6 } : undefined}
                          title={embargoCheck.reason}
                          onClick={() => {
                            if (!embargoCheck.ok) {
                              playCue("alert");
                              setFeedbackError(true);
                              setFeedback(embargoCheck.reason ?? "");
                              return;
                            }
                            onMutateState((draft) => {
                              const res = embargoOrganization(draft, org.id);
                              playCue(res.ok ? "wood_clack" : "alert");
                              setFeedbackError(!res.ok);
                              setFeedback(res.message);
                              return res.ok ? res.message : null;
                            });
                          }}
                          data-testid={`diplomacy-embargo-${org.id}`}
                        >
                          {embargoCheck.costSilver > 0
                            ? t("diplomacy.btnEmbargoCost", { cost: embargoCheck.costSilver })
                            : t("diplomacy.btnEmbargo")}
                        </button>

                        {isAlly && (
                          <button
                            type="button"
                            className="ir-plaque-btn"
                            aria-disabled={!aidCheck?.ok}
                            style={!aidCheck?.ok ? { opacity: 0.6 } : undefined}
                            title={aidCheck?.reason}
                            onClick={() => {
                              if (!aidCheck?.ok) {
                                playCue("alert");
                                setFeedbackError(true);
                                setFeedback(aidCheck?.reason ?? t("sim:allied_aid.reason_invalid_target"));
                                return;
                              }
                              playCue("wood_clack");
                              setConfirmAction(null);
                              setAuxAction(
                                auxAction?.orgId === org.id && auxAction.kind === "aid"
                                  ? null
                                  : {
                                      orgId: org.id,
                                      kind: "aid",
                                      targetLocId: aidTargets[0]?.id ?? "",
                                    }
                              );
                            }}
                            data-testid={`diplomacy-aid-${org.id}`}
                          >
                            {t("sim:allied_aid.btn_request")}
                          </button>
                        )}

                        {discordPartners.length > 0 && (
                          <button
                            type="button"
                            className="ir-ink-btn"
                            aria-disabled={!discordCheck?.ok}
                            style={!discordCheck?.ok ? { opacity: 0.6 } : undefined}
                            title={discordCheck?.reason}
                            onClick={() => {
                              playCue("wood_clack");
                              setConfirmAction(null);
                              setAuxAction(
                                auxAction?.orgId === org.id && auxAction.kind === "discord"
                                  ? null
                                  : {
                                      orgId: org.id,
                                      kind: "discord",
                                      partnerOrgId: defaultDiscordPartnerId,
                                    }
                              );
                            }}
                            data-testid={`diplomacy-discord-${org.id}`}
                          >
                            {t("sim:sow_discord.btn_label")}
                          </button>
                        )}
                      </div>

                      {auxAction?.orgId === org.id && auxAction.kind === "aid" && (
                        <div
                          className="ir-inline-confirm-row"
                          style={{ flexWrap: "wrap", gap: 6, alignItems: "center" }}
                          data-testid={`diplomacy-aid-panel-${org.id}`}
                        >
                          <select
                            className="ir-ink-btn"
                            style={{ flex: "1 1 150px", minWidth: 0, maxWidth: "100%" }}
                            value={auxAction.targetLocId}
                            onChange={(e) =>
                              setAuxAction({
                                orgId: org.id,
                                kind: "aid",
                                targetLocId: e.target.value,
                              })
                            }
                            data-testid={`diplomacy-aid-select-${org.id}`}
                          >
                            {aidTargets.map((loc) => {
                              const ownerName = loc.ownerOrgId
                                ? state.organizations[loc.ownerOrgId]?.name ?? loc.ownerOrgId
                                : "—";
                              return (
                                <option key={loc.id} value={loc.id}>
                                  {loc.name} · {ownerName}
                                </option>
                              );
                            })}
                          </select>
                          <button
                            type="button"
                            className="ir-plaque-btn"
                            onClick={() => {
                              const locId = auxAction.targetLocId;
                              setAuxAction(null);
                              onMutateState((draft) => {
                                const res = requestAlliedAid(draft, org.id, locId);
                                playCue(res.ok ? "war_drum" : "alert");
                                setFeedbackError(!res.ok);
                                setFeedback(res.message);
                                return res.ok ? res.message : null;
                              });
                            }}
                            data-testid={`diplomacy-aid-confirm-${org.id}`}
                          >
                            {t("sim:allied_aid.btn_request")}
                          </button>
                          <button
                            type="button"
                            className="ir-ink-btn"
                            onClick={() => {
                              playCue("wood_clack");
                              setAuxAction(null);
                            }}
                          >
                            {t("common:actions.cancel")}
                          </button>
                        </div>
                      )}

                      {auxAction?.orgId === org.id && auxAction.kind === "discord" && (
                        <div
                          className="ir-inline-confirm-row"
                          style={{ flexWrap: "wrap", gap: 6, alignItems: "center" }}
                          data-testid={`diplomacy-discord-panel-${org.id}`}
                        >
                          <select
                            className="ir-ink-btn"
                            style={{ flex: "1 1 150px", minWidth: 0, maxWidth: "100%" }}
                            value={auxAction.partnerOrgId}
                            onChange={(e) =>
                              setAuxAction({
                                orgId: org.id,
                                kind: "discord",
                                partnerOrgId: e.target.value,
                              })
                            }
                            data-testid={`diplomacy-discord-select-${org.id}`}
                          >
                            {discordPartners.map((cand) => (
                              <option key={cand.id} value={cand.id}>
                                {cand.name}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            className="ir-plaque-btn"
                            onClick={() => {
                              const partnerId = auxAction.partnerOrgId;
                              setAuxAction(null);
                              onMutateState((draft) => {
                                const res = sowDiscordBetweenOrgs(draft, org.id, partnerId);
                                playCue(res.ok && res.succeeded ? "seal_stamp" : "alert");
                                setFeedbackError(!res.ok || !res.succeeded);
                                setFeedback(res.message);
                                return res.ok ? res.message : null;
                              });
                            }}
                            data-testid={`diplomacy-discord-confirm-${org.id}`}
                          >
                            {t("sim:sow_discord.btn_label")}
                          </button>
                          <button
                            type="button"
                            className="ir-ink-btn"
                            onClick={() => {
                              playCue("wood_clack");
                              setAuxAction(null);
                            }}
                          >
                            {t("common:actions.cancel")}
                          </button>
                        </div>
                      )}
                      {confirmAction?.orgId === org.id && (
                        <div
                          className="ir-inline-confirm-row"
                          role="alert"
                          data-testid={`diplomacy-confirm-${confirmAction.kind}-row-${org.id}`}
                        >
                          <span className="ir-inline-confirm-warn" style={{ flex: "1 1 160px" }}>
                            {confirmAction.kind === "war"
                              ? t("common:safeguard.confirmWarPrompt", { name: org.name })
                              : t("common:safeguard.confirmBreakPrompt", { name: org.name })}
                          </span>
                          <button
                            type="button"
                            className="ir-plaque-btn"
                            style={{ background: "#8F221D", borderColor: "#f2cf84", color: "#fbf3e3" }}
                            onClick={() => {
                              const kind = confirmAction.kind;
                              setConfirmAction(null);
                              onMutateState((draft) => {
                                const res =
                                  kind === "war" ? declareWar(draft, org.id) : breakAlliance(draft, org.id);
                                playCue(res.ok ? (kind === "war" ? "war_drum" : "wood_clack") : "alert");
                                setFeedbackError(!res.ok);
                                setFeedback(res.message);
                                return res.ok ? res.message : null;
                              });
                            }}
                            data-testid={`diplomacy-confirm-${confirmAction.kind}-${org.id}`}
                          >
                            {confirmAction.kind === "war"
                              ? t("common:safeguard.confirmWarBtn")
                              : t("common:safeguard.confirmBreakBtn")}
                          </button>
                          <button
                            type="button"
                            className="ir-ink-btn"
                            onClick={() => {
                              playCue("wood_clack");
                              setConfirmAction(null);
                            }}
                          >
                            {t("common:actions.cancel")}
                          </button>
                        </div>
                      )}
                      {(() => {
                        const primaryLock = isWar
                          ? peaceCheck.reason
                          : isAlly
                          ? breakCheck.reason
                          : allyCheck.reason;
                        return primaryLock ? (
                          <div style={{ fontSize: 11, color: "#8F221D", lineHeight: 1.4 }}>
                            {primaryLock}
                          </div>
                        ) : null;
                      })()}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
