import React from "react";
import { playCue } from "../../audio/pentatonicSynth";
import { useTranslation } from "../../i18n";
import { APP_VERSION } from "../../version";

export interface CreditsModalProps {
  onClose: () => void;
}

const REPO_URL = "https://github.com/feuvan/ironreign";

export const CreditsModal: React.FC<CreditsModalProps> = ({ onClose }) => {
  const { t } = useTranslation("common");

  const entries = [
    { role: t("credits.roleCreator"), value: t("credits.roleCreatorValue") },
    { role: t("credits.roleEngine"), value: t("credits.roleEngineValue") },
    { role: t("credits.roleArt"), value: t("credits.roleArtValue") },
    { role: t("credits.roleTech"), value: t("credits.roleTechValue") },
  ];

  return (
    <div
      className="ir-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={t("credits.ariaLabel")}
      data-testid="credits-modal"
      style={{ zIndex: 72 }}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          playCue("wood_clack");
          onClose();
        }
      }}
    >
      <div
        className="ir-woodblock-panel ir-modal-card"
        style={{ width: "min(680px, 94vw)", maxHeight: "88vh" }}
      >
        <div className="ir-modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <h2 className="ir-modal-title">{t("credits.title")}</h2>
            <span className="ir-badge" style={{ opacity: 0.88 }}>
              {t("credits.subtitle")}
            </span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <a
              href={REPO_URL}
              target="_blank"
              rel="noreferrer"
              className="ir-ink-btn"
              style={{ textDecoration: "none", fontSize: 12 }}
            >
              {t("credits.githubRepo")}
            </a>
            <button
              type="button"
              className="ir-ink-btn"
              onClick={() => {
                playCue("wood_clack");
                onClose();
              }}
              data-testid="credits-close-btn"
            >
              {t("actions.closeScrollExit")}
            </button>
          </div>
        </div>

        <div
          className="ir-modal-body"
          style={{ display: "flex", flexDirection: "column", gap: 16 }}
        >
          {/* Heartfelt Memorial Dedication Plaque */}
          <section
            className="ir-credits-dedication"
            data-testid="credits-dedication-plaque"
          >
            <div className="ir-credits-dedication-seal" aria-hidden="true">
              {t("credits.dedicationSeal")}
            </div>
            <h3 className="ir-credits-dedication-title">
              {t("credits.dedicationTitle")}
            </h3>
            <div className="ir-credits-dedication-rule" aria-hidden="true" />
            <p className="ir-credits-dedication-body">
              {t("credits.dedicationBody")}
            </p>
          </section>

          {/* Production & Craft Credits */}
          <section
            className="ir-aged-card"
            style={{
              padding: "14px 16px",
              display: "flex",
              flexDirection: "column",
              gap: 12,
            }}
          >
            {entries.map((item, idx) => (
              <div
                key={idx}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 3,
                  paddingBottom: idx < entries.length - 1 ? 10 : 0,
                  borderBottom:
                    idx < entries.length - 1
                      ? "1px dashed rgba(110, 88, 58, 0.24)"
                      : "none",
                }}
              >
                <span
                  style={{
                    fontSize: 11.5,
                    fontWeight: 700,
                    letterSpacing: "0.1em",
                    color: "#7a2c24",
                  }}
                >
                  {item.role}
                </span>
                <span
                  style={{
                    fontSize: 13.5,
                    color: "#2b251f",
                    lineHeight: 1.6,
                  }}
                >
                  {item.value}
                </span>
              </div>
            ))}
          </section>

          <div
            style={{
              textAlign: "center",
              fontSize: 12,
              color: "#6b5d4c",
              letterSpacing: "0.06em",
              paddingBottom: 2,
            }}
          >
            {t("credits.footerNote", { version: APP_VERSION })}
          </div>
        </div>
      </div>
    </div>
  );
};
