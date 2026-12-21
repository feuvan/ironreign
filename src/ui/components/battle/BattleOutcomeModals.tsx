import React, { useEffect, useMemo } from "react";
import { playCue } from "../../../audio/pentatonicSynth";
import { useTranslation } from "../../../i18n";
import { getSceneArtUrl } from "../../../ink/artAssets";
import type { BattleOutcome, BattleState } from "../../../sim/battle";
import type { AiDuelChallengePrompt, WorldState } from "../../../sim/types";
import { useModalFocusTrap } from "../../hooks/useModalFocusTrap";
import { PortraitCanvas } from "../PortraitCanvas";
import { SealStampButton } from "../SealStampButton";

export interface BattleOutcomeSummaryPanelProps {
  state: WorldState;
  outcomeSummary: BattleOutcome;
  locName: string;
  atkOrgName: string;
  defOrgName: string;
  onDismissSummary: () => void;
}

export const BattleOutcomeSummaryPanel: React.FC<BattleOutcomeSummaryPanelProps> = ({
  state,
  outcomeSummary,
  locName,
  atkOrgName,
  defOrgName,
  onDismissSummary,
}) => {
  const { t } = useTranslation(["combat", "common", "city"]);

  const summaryAttackerLeader = useMemo(() => {
    const org = state.organizations[outcomeSummary.attackerOrgId];
    if (org?.leaderId && state.characters[org.leaderId]) {
      return state.characters[org.leaderId];
    }
    const player = state.characters[state.playerCharId];
    if (player && player.orgId === outcomeSummary.attackerOrgId) return player;
    return player;
  }, [outcomeSummary, state.organizations, state.characters, state.playerCharId]);

  const summaryDefenderLeader = useMemo(() => {
    const org = state.organizations[outcomeSummary.defenderOrgId];
    if (org?.leaderId && state.characters[org.leaderId]) {
      return state.characters[org.leaderId];
    }
    const loc = state.locations[outcomeSummary.locationId];
    if (loc?.rulerCharId && state.characters[loc.rulerCharId]) {
      return state.characters[loc.rulerCharId];
    }
    return undefined;
  }, [outcomeSummary, state.organizations, state.locations, state.characters]);

  return (
    <div className="ir-modal-body ir-outcome-scroll-body" data-testid="battle-outcome-summary">
      {/* Painted Atmospheric Battlefield Victory/Defeat Banner */}
      <div className="ir-outcome-hero-banner">
        <img
          src={getSceneArtUrl("battle_field")}
          alt=""
          aria-hidden="true"
          className="ir-outcome-hero-bg"
        />
        <div
          className={`ir-outcome-side ${
            outcomeSummary.outcome !== "attacker_win" ? "defeated" : ""
          }`}
        >
          {summaryAttackerLeader && (
            <PortraitCanvas character={summaryAttackerLeader} width={78} height={94} />
          )}
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <span className="ir-outcome-side-role">
              {t("battleView.summary.attackerRole")}
            </span>
            <span className="ir-outcome-side-name">
              {summaryAttackerLeader?.name ?? atkOrgName}
            </span>
            <span className="ir-outcome-side-org">{atkOrgName}</span>
          </div>
        </div>

        <div className="ir-outcome-center">
          <div
            className={`ir-outcome-chop ${
              outcomeSummary.playerWon ? "victory" : "defeat"
            }`}
            aria-hidden="true"
          >
            {outcomeSummary.playerWon
              ? t("battleView.summary.sealWin")
              : t("battleView.summary.sealLose")}
          </div>
          <h3
            className={`ir-outcome-title ${
              outcomeSummary.playerWon ? "victory" : "defeat"
            }`}
          >
            {outcomeSummary.playerWon
              ? t("battleView.summary.titleWin")
              : t("battleView.summary.titleLose")}
          </h3>
          <div className="ir-outcome-meta">
            {t("city:shared.dateYMD", {
              year: state.year,
              month: state.month,
              day: state.day,
            })}{" "}
            · {locName}
          </div>
        </div>

        <div
          className={`ir-outcome-side ${
            outcomeSummary.outcome === "attacker_win" ? "defeated" : ""
          }`}
        >
          {summaryDefenderLeader && (
            <PortraitCanvas character={summaryDefenderLeader} width={78} height={94} />
          )}
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <span className="ir-outcome-side-role">
              {t("battleView.summary.defenderRole")}
            </span>
            <span className="ir-outcome-side-name">
              {summaryDefenderLeader?.name ?? defOrgName}
            </span>
            <span className="ir-outcome-side-org">{defOrgName}</span>
          </div>
        </div>
      </div>

      {/* Classical War Dispatch & Ledger Cards */}
      <div className="ir-outcome-content">
        <div className={`ir-outcome-dispatch ${outcomeSummary.playerWon ? "victory" : ""}`}>
          <div className="ir-outcome-dispatch-label">
            {t("battleView.summary.dispatchHeading")}
          </div>
          <div>{outcomeSummary.summary}</div>
        </div>

        <div className="ir-outcome-stat-grid">
          <div className="ir-outcome-stat-card">
            <span className="ir-outcome-stat-label">{atkOrgName}</span>
            <span className="ir-outcome-stat-val">
              {t("battleView.summary.attackerSurvivors", {
                count: outcomeSummary.attackerRemainingTroops,
              })}
            </span>
            <div className="ir-outcome-morale-bar">
              <div
                className="ir-outcome-morale-fill"
                style={{
                  width: `${Math.max(0, Math.min(100, outcomeSummary.attackerMorale))}%`,
                  backgroundColor: "#3d86b8",
                }}
              />
            </div>
            <span className="ir-outcome-stat-label">
              {t("battleView.summary.moraleLabel", {
                morale: outcomeSummary.attackerMorale,
              })}
            </span>
          </div>

          <div className="ir-outcome-stat-card">
            <span className="ir-outcome-stat-label">{defOrgName}</span>
            <span className="ir-outcome-stat-val">
              {t("battleView.summary.defenderSurvivors", {
                count: outcomeSummary.defenderRemainingTroops,
              })}
            </span>
            <div className="ir-outcome-morale-bar">
              <div
                className="ir-outcome-morale-fill"
                style={{
                  width: `${Math.max(0, Math.min(100, outcomeSummary.defenderMorale))}%`,
                  backgroundColor: "#c94438",
                }}
              />
            </div>
            <span className="ir-outcome-stat-label">
              {t("battleView.summary.moraleLabel", {
                morale: outcomeSummary.defenderMorale,
              })}
            </span>
          </div>

          <div className="ir-outcome-stat-card">
            <span className="ir-outcome-stat-label">
              {outcomeSummary.isSiege
                ? t("battleView.header.siegeBadge")
                : t("battleView.header.fieldBadge")}
            </span>
            <span className="ir-outcome-stat-val">
              {t("battleView.summary.turnsElapsed", {
                turns: outcomeSummary.turnsElapsed,
              })}
            </span>
            <span className="ir-outcome-stat-label">{locName}</span>
          </div>

          <div
            className={`ir-outcome-stat-card ${
              outcomeSummary.conquered ? "highlight" : "jade"
            }`}
          >
            <span className="ir-outcome-stat-label">
              {t("battleView.summary.territoryLabel")}
            </span>
            <span
              className="ir-outcome-stat-val"
              style={{
                color: outcomeSummary.conquered ? "#8F221D" : "#2D4C3E",
              }}
            >
              {outcomeSummary.conquered
                ? t("battleView.summary.conqueredBadge")
                : t("battleView.summary.heldBadge")}
            </span>
            <span className="ir-outcome-stat-label">
              {outcomeSummary.outcome === "attacker_win" ? atkOrgName : defOrgName}
            </span>
          </div>
        </div>

        <div className="ir-outcome-footer">
          <SealStampButton
            label={t("battleView.summary.dismissBtn")}
            onClick={onDismissSummary}
            testId="battle-dismiss-summary-btn"
          />
        </div>
      </div>
    </div>
  );
};

export interface BattleCompleteOverlayProps {
  battle: BattleState;
  onCompleteBattle: () => void;
}

export const BattleCompleteOverlay: React.FC<BattleCompleteOverlayProps> = ({
  battle,
  onCompleteBattle,
}) => {
  const { t } = useTranslation(["combat", "common", "city"]);

  return (
    <div
      className="ir-woodblock-panel"
      style={{
        position: "absolute",
        inset: "auto 18px 18px 18px",
        padding: "14px 16px",
        backgroundColor: "rgba(243, 236, 224, 0.96)",
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        gap: 12,
        zIndex: 10,
      }}
      data-testid="battle-complete-overlay"
    >
      <div>
        <strong
          style={{
            fontSize: 16,
            color:
              (battle.playerTeam === "attacker" && battle.outcome === "attacker_win") ||
              (battle.playerTeam === "defender" && battle.outcome === "defender_win")
                ? "#4B6D5B"
                : "#8F221D",
          }}
        >
          {battle.outcome === "attacker_win"
            ? t("battleView.completeOverlay.attackerWin")
            : t("battleView.completeOverlay.defenderWin")}
        </strong>
        <div style={{ fontSize: 13, color: "#4E463D", marginTop: 3 }}>
          {t("battleView.completeOverlay.desc")}
        </div>
      </div>
      <SealStampButton
        label={t("battleView.completeOverlay.concludeBtn")}
        onClick={onCompleteBattle}
        testId="battle-complete-btn"
      />
    </div>
  );
};

export interface BattleGuideModalProps {
  onCloseGuide: () => void;
}

export const BattleGuideModal: React.FC<BattleGuideModalProps> = ({ onCloseGuide }) => {
  const { t } = useTranslation(["combat", "common", "city"]);

  return (
    <div
      className="ir-tactical-guide-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          playCue("wood_clack");
          onCloseGuide();
        }
      }}
    >
      <div className="ir-tactical-guide-card" data-testid="battle-guide-card">
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 8,
            borderBottom: "1px solid rgba(114, 92, 62, 0.3)",
            paddingBottom: 6,
          }}
        >
          <strong style={{ fontSize: 15.5, color: "#8f221d" }}>
            {t("battleView.guide.modalTitle")}
          </strong>
          <button
            type="button"
            className="ir-seal-btn"
            style={{ padding: "4px 12px", fontSize: 12 }}
            onClick={() => {
              playCue("wood_clack");
              onCloseGuide();
            }}
            data-testid="battle-guide-close-btn"
          >
            {t("battleView.guide.closeBtn")}
          </button>
        </div>
        <div className="ir-tactical-guide-grid">
          <div className="ir-tactical-guide-item">
            <strong>{t("battleView.guide.step1Title")}</strong>
            {t("battleView.guide.step1Desc")}
          </div>
          <div className="ir-tactical-guide-item">
            <strong>{t("battleView.guide.step2Title")}</strong>
            {t("battleView.guide.step2Desc")}
          </div>
          <div className="ir-tactical-guide-item">
            <strong>{t("battleView.guide.step3Title")}</strong>
            {t("battleView.guide.step3Desc")}
          </div>
          <div className="ir-tactical-guide-item">
            <strong>{t("battleView.guide.step4Title")}</strong>
            {t("battleView.guide.step4Desc")}
          </div>
        </div>
        <div className="ir-tactical-legend-row">
          <span className="ir-legend-chip">
            <span className="ir-legend-swatch" style={{ backgroundColor: "#3b82c4" }} />
            {t("battleView.guide.legendBlue")}
          </span>
          <span className="ir-legend-chip">
            <span className="ir-legend-swatch" style={{ backgroundColor: "#c83b2e" }} />
            {t("battleView.guide.legendRed")}
          </span>
          <span className="ir-legend-chip">
            <span className="ir-legend-swatch" style={{ backgroundColor: "#d49b2f" }} />
            {t("battleView.guide.legendGold")}
          </span>
        </div>
        <div style={{ fontSize: 11.5, color: "#5b4f41", fontWeight: 600 }}>
          {t("battleView.guide.counters")}
        </div>
      </div>
    </div>
  );
};

export interface BattleAiDuelChallengeModalProps {
  state: WorldState;
  battle: BattleState;
  challenge: AiDuelChallengePrompt;
  onRespond: (accept: boolean) => void;
}

export const BattleAiDuelChallengeModal: React.FC<BattleAiDuelChallengeModalProps> = ({
  state,
  battle,
  challenge,
  onRespond,
}) => {
  const { t } = useTranslation(["combat", "sim"]);
  const focusTrapRef = useModalFocusTrap<HTMLDivElement>(true);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onRespond(false);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onRespond]);
  const challengerChar = state.characters[challenge.challengerCharId];
  const targetChar = state.characters[challenge.targetCharId];
  const targetUnit = battle.units.find((u) => u.id === challenge.targetUnitId);
  const challengerName = challengerChar?.name ?? t("battleView.fallback.enemyUnit");
  const targetName = targetChar?.name ?? targetUnit?.name ?? t("battleView.fallback.attacker");

  return (
    <div
      ref={focusTrapRef}
      tabIndex={-1}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="ai-duel-challenge-title"
      data-testid="battle-ai-duel-challenge-modal"
      style={{
        position: "absolute",
        inset: 0,
        zIndex: 42,
        background: "rgba(12, 9, 7, 0.72)",
        backdropFilter: "blur(3px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
      }}
    >
      <div
        style={{
          width: "min(500px, 94%)",
          padding: "20px 22px",
          background:
            "linear-gradient(180deg, rgba(28, 22, 17, 0.98) 0%, rgba(16, 12, 9, 0.99) 100%)",
          border: "2px solid #d6b268",
          boxShadow:
            "inset 0 0 0 1px rgba(242, 207, 132, 0.28), 0 18px 42px rgba(0, 0, 0, 0.75)",
          borderRadius: 4,
          color: "#f6ecd8",
          display: "flex",
          flexDirection: "column",
          gap: 14,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            borderBottom: "1px solid rgba(214, 178, 104, 0.35)",
            paddingBottom: 10,
          }}
        >
          <h3
            id="ai-duel-challenge-title"
            style={{
              margin: 0,
              fontSize: 18,
              letterSpacing: "0.14em",
              color: "#f4d48c",
            }}
          >
            {t("sim:ai_challenge.modal_title")}
          </h3>
          <span
            className="ir-badge"
            style={{
              color: "#ff9b8a",
              borderColor: "rgba(217, 75, 61, 0.65)",
              background: "rgba(143, 34, 29, 0.25)",
            }}
          >
            0 SP
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
          {challengerChar && (
            <div style={{ flexShrink: 0, textAlign: "center" }}>
              <PortraitCanvas character={challengerChar} width={64} height={78} />
            </div>
          )}
          <p
            style={{
              margin: 0,
              fontSize: 14,
              lineHeight: 1.7,
              color: "#efe2c8",
              flex: 1,
            }}
          >
            {t("sim:ai_challenge.modal_prompt", {
              challenger: challengerName,
              target: targetName,
            })}
          </p>
        </div>

        <div
          style={{
            display: "flex",
            justifyContent: "flex-end",
            gap: 10,
            flexWrap: "wrap",
            paddingTop: 6,
            borderTop: "1px solid rgba(214, 178, 104, 0.22)",
          }}
        >
          <button
            type="button"
            className="ir-ink-btn"
            onClick={() => onRespond(false)}
            data-testid="ai-challenge-decline-btn"
          >
            {t("sim:ai_challenge.btn_decline")}
          </button>
          <SealStampButton
            label={t("sim:ai_challenge.btn_accept")}
            onClick={() => onRespond(true)}
            testId="ai-challenge-accept-btn"
          />
        </div>
      </div>
    </div>
  );
};
