import React, { useEffect, useMemo, useState } from "react";
import { playCue } from "../../audio/pentatonicSynth";
import { useTranslation } from "../../i18n";
import { platformBridge } from "../../platform/bridge";
import { generateBiographyScroll } from "../../sim/memoryGraph";
import { exportChronicleMarkdown } from "../../sim/saveLoad";
import type { WorldState } from "../../sim/types";
import { useModalFocusTrap } from "../hooks/useModalFocusTrap";
import { PortraitCanvas } from "./PortraitCanvas";
import { SealStampButton } from "./SealStampButton";

export interface EndgameScrollModalProps {
  state: WorldState;
  onClose: () => void;
  onReturnTitle?: () => void;
  /** When true, Return to Title requires an inline second confirmation (QA-028). */
  hasUnsavedProgress?: boolean;
}

export const EndgameScrollModal: React.FC<EndgameScrollModalProps> = ({
  state,
  onClose,
  onReturnTitle,
  hasUnsavedProgress = false,
}) => {
  const { t } = useTranslation("city");
  const endgame = state.endgameResult;
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [confirmReturnTitle, setConfirmReturnTitle] = useState(false);
  const focusTrapRef = useModalFocusTrap<HTMLDivElement>();

  useEffect(() => {
    if (endgame) {
      playCue("endgame_fanfare");
    }
  }, [endgame]);

  const detailedBio = useMemo(() => {
    if (!endgame) return null;
    return generateBiographyScroll(state, endgame.championCharId, endgame.track, {
      endingKey: endgame.endingKey,
      endingTitle: endgame.biography.endingTitle,
    });
  }, [state, endgame]);

  if (!endgame || !detailedBio) return null;

  const champion =
    state.characters[endgame.championCharId] ?? state.characters[state.playerCharId];

  const handleExportMarkdown = async () => {
    try {
      const baseMd = exportChronicleMarkdown(state);
      const extraLines = [
        "",
        t("endgame.mdHeading", { title: detailedBio.endingTitle }),
        "",
        t("endgame.mdChampion", {
          name: detailedBio.championName,
          finalTitle: detailedBio.finalTitle,
        }),
        t("endgame.mdTrack", { track: t(`shared.tracks.${detailedBio.careerTrack}`) }),
        t("endgame.mdYears", {
          startYear: detailedBio.startYear,
          endYear: detailedBio.endYear,
          yearsLived: detailedBio.yearsLived,
        }),
        t("endgame.mdBattles", {
          battles: detailedBio.majorBattles,
          duels: detailedBio.duelsWon,
        }),
        "",
        detailedBio.summaryText,
        "",
        t("endgame.mdAchievementsHeading"),
        ...detailedBio.achievements.map((a) => `- ${a}`),
      ];
      const fullContent = `${baseMd}\n${extraLines.join("\n")}\n`;
      const defaultName = `ironreign-chronicle-${detailedBio.championName}.md`;
      const savedPath = await platformBridge.exportChronicle(defaultName, fullContent);
      playCue("seal_stamp");
      setExportNotice(t("endgame.exportSuccess", { path: savedPath }));
    } catch (err) {
      playCue("alert");
      setExportNotice(
        t("endgame.exportFail", {
          message: err instanceof Error ? err.message : String(err),
        })
      );
    }
  };

  return (
    <div
      className="ir-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={t("common:safeguard.endgameAria")}
      data-testid="endgame-scroll-modal"
      style={{ zIndex: 80 }}
    >
      <div
        ref={focusTrapRef}
        className="ir-woodblock-panel ir-modal-card"
        style={{
          width: "min(980px, 96vw)",
          background: "linear-gradient(180deg, #F6EFE2 0%, #EADEC8 100%)",
          borderWidth: 3,
        }}
      >
        <div className="ir-modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span
              className="ir-badge"
              style={{
                background: "rgba(184, 49, 42, 0.30)",
                borderColor: "rgba(240, 201, 136, 0.65)",
                color: "#ffe4be",
                fontWeight: 700,
              }}
            >
              {t("endgame.archiveBadge")}
            </span>
            <h2 className="ir-modal-title">{detailedBio.endingTitle}</h2>
          </div>
          <button
            type="button"
            className="ir-ink-btn"
            onClick={() => {
              playCue("wood_clack");
              onClose();
            }}
            data-testid="endgame-close-btn"
          >
            {t("endgame.closeBtn")}
          </button>
        </div>

        <div className="ir-modal-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {/* Hero Header & Vermilion Seal */}
          <div
            className="ir-aged-card"
            style={{
              padding: 16,
              display: "flex",
              gap: 18,
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              borderColor: "#2B251F",
            }}
          >
            <div style={{ display: "flex", gap: 14, alignItems: "center", flex: 1, minWidth: 0 }}>
              {champion && <PortraitCanvas character={champion} width={96} height={116} />}
              <div style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <strong style={{ fontSize: 22 }}>{detailedBio.championName}</strong>
                  <span className="ir-badge" style={{ color: "#8F221D", borderColor: "#B8312A" }}>
                    {detailedBio.finalTitle}
                  </span>
                </div>
                <div style={{ color: "#4E463D" }}>
                  {t("endgame.trackLabel")}
                  <strong>{t(`shared.tracks.${detailedBio.careerTrack}`)}</strong>
                  {t("endgame.yearsSpan", {
                    startYear: detailedBio.startYear,
                    endYear: detailedBio.endYear,
                    yearsLived: detailedBio.yearsLived,
                  })}
                </div>
                <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 4 }}>
                  <span className="ir-badge">
                    {t("endgame.statBattles", { count: detailedBio.majorBattles })}
                  </span>
                  <span className="ir-badge">
                    {t("endgame.statDuels", { count: detailedBio.duelsWon })}
                  </span>
                  <span className="ir-badge" style={{ color: "#4B6D5B" }}>
                    {t("endgame.statGratitudes", { count: detailedBio.gratitudesCount })}
                  </span>
                  <span className="ir-badge" style={{ color: "#B8312A" }}>
                    {t("endgame.statGrudges", { count: detailedBio.grudgesCount })}
                  </span>
                </div>
              </div>
            </div>

            {/* Traditional Vermilion Square Seal Stamp */}
            <div
              aria-hidden="true"
              style={{
                width: 82,
                height: 82,
                border: "3px solid #B8312A",
                backgroundColor: "rgba(184, 49, 42, 0.08)",
                color: "#B8312A",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                textAlign: "center",
                fontWeight: 800,
                fontSize: 18,
                lineHeight: 1.2,
                letterSpacing: "0.14em",
                padding: 6,
                transform: "rotate(-4deg)",
                boxShadow: "inset 0 0 0 1px rgba(184, 49, 42, 0.35)",
              }}
              data-testid="endgame-vermilion-seal"
            >
              {t(`endgame.sealText.${detailedBio.careerTrack}`)}
            </div>
          </div>

          {/* Classical-Chinese Biography Narrative */}
          <div
            className="ir-woodblock-panel"
            style={{
              padding: "14px 18px",
              fontSize: 15,
              lineHeight: 1.85,
              backgroundColor: "#FBF7EE",
            }}
            data-testid="endgame-summary-text"
          >
            {detailedBio.summaryText}
          </div>

          {/* Two-Column Breakdown: Achievements & Key Bonds */}
          <div className="ir-two-col-grid">
            <section className="ir-aged-card" style={{ padding: 12 }}>
              <h3 style={{ margin: "0 0 8px 0", fontSize: 15, color: "#8F221D" }}>
                {t("endgame.achievementsHeading")}
              </h3>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, lineHeight: 1.7 }}>
                {detailedBio.achievements.map((ach, idx) => (
                  <li key={idx}>{ach}</li>
                ))}
              </ul>
            </section>

            <section className="ir-aged-card" style={{ padding: 12 }}>
              <h3 style={{ margin: "0 0 8px 0", fontSize: 15, color: "#2E5B88" }}>
                {t("endgame.keyBondsHeading", { count: detailedBio.keyBonds.length })}
              </h3>
              {detailedBio.keyBonds.length === 0 ? (
                <div style={{ fontSize: 13, color: "#5B5146" }}>
                  {t("endgame.keyBondsEmpty")}
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12 }}>
                  {detailedBio.keyBonds.map((bond, idx) => (
                    <div
                      key={`${bond.charId}_${idx}`}
                      style={{
                        padding: "5px 8px",
                        backgroundColor: "#F3ECE0",
                        borderLeft:
                          bond.relationKind === "gratitude"
                            ? "3px solid #4B6D5B"
                            : "3px solid #B8312A",
                        display: "flex",
                        justifyContent: "space-between",
                      }}
                    >
                      <span>
                        <strong>{bond.name}</strong>
                        {t("endgame.bondTypeParen", { edgeType: bond.edgeType })}
                      </span>
                      <span
                        style={{
                          color: bond.relationKind === "gratitude" ? "#4B6D5B" : "#B8312A",
                          fontWeight: 700,
                        }}
                      >
                        {bond.relationKind === "gratitude"
                          ? t("endgame.bondGratitude", { weight: bond.weight })
                          : t("endgame.bondGrudge", { weight: bond.weight })}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          {exportNotice && (
            <div
              className="ir-aged-card"
              style={{ padding: "8px 12px", fontSize: 13, color: "#385932", borderColor: "#4B6D5B" }}
              data-testid="endgame-export-notice"
            >
              {exportNotice}
            </div>
          )}

          {/* Footer Actions */}
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
            <SealStampButton
              label={t("endgame.exportBtn")}
              onClick={() => {
                void handleExportMarkdown();
              }}
              testId="endgame-export-btn"
            />
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <button
                type="button"
                className="ir-plaque-btn"
                onClick={() => {
                  playCue("wood_clack");
                  onClose();
                }}
                data-testid="endgame-continue-btn"
              >
                {t("endgame.continueBtn")}
              </button>
              {onReturnTitle && confirmReturnTitle && hasUnsavedProgress ? (
                <div className="ir-inline-confirm-row" role="alert" style={{ width: "auto" }}>
                  <span className="ir-inline-confirm-warn">
                    {t("common:safeguard.returnTitleUnsavedWarn")}
                  </span>
                  <button
                    type="button"
                    className="ir-plaque-btn"
                    style={{ background: "#8F221D", borderColor: "#f2cf84", color: "#fbf3e3" }}
                    onClick={() => {
                      playCue("wood_clack");
                      setConfirmReturnTitle(false);
                      onReturnTitle();
                    }}
                    data-testid="endgame-confirm-return-title-btn"
                  >
                    {t("common:safeguard.confirmReturnTitleBtn")}
                  </button>
                  <button
                    type="button"
                    className="ir-ink-btn"
                    onClick={() => {
                      playCue("wood_clack");
                      setConfirmReturnTitle(false);
                    }}
                  >
                    {t("common:actions.cancel")}
                  </button>
                </div>
              ) : (
                onReturnTitle && (
                  <button
                    type="button"
                    className="ir-ink-btn"
                    onClick={() => {
                      if (hasUnsavedProgress) {
                        playCue("alert");
                        setConfirmReturnTitle(true);
                        return;
                      }
                      playCue("wood_clack");
                      onReturnTitle();
                    }}
                    data-testid="endgame-return-title-btn"
                  >
                    {t("endgame.returnTitleBtn")}
                  </button>
                )
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
