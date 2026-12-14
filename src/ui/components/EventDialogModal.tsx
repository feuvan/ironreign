import React from "react";
import { useTranslation } from "../../i18n";
import type { WorldState } from "../../sim/types";
import { PortraitCanvas } from "./PortraitCanvas";
import { SealStampButton } from "./SealStampButton";

export interface EventDialogModalProps {
  state: WorldState;
  onSelectChoice: (choiceIndex: number) => void;
}

export const EventDialogModal: React.FC<EventDialogModalProps> = ({
  state,
  onSelectChoice,
}) => {
  const { t } = useTranslation("city");
  const pending = state.pendingEvent;
  if (!pending) return null;

  const firstSpeakerLine = pending.dialogueLines.find((l) => l.speakerId);
  const speakerChar = firstSpeakerLine?.speakerId
    ? state.characters[firstSpeakerLine.speakerId]
    : state.characters[state.playerCharId];

  return (
    <div
      className="ir-modal-backdrop"
      role="dialog"
      aria-modal="true"
      data-testid="event-dialog-modal"
    >
      <div className="ir-woodblock-panel ir-modal-card" style={{ maxWidth: 700 }}>
        <div className="ir-modal-header">
          <h2 className="ir-modal-title">{t("eventDialog.titlePrefix", { title: pending.title })}</h2>
          <span className="ir-badge">
            {t("shared.dateYMD", { year: state.year, month: state.month, day: state.day })}
          </span>
        </div>

        <div className="ir-modal-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div style={{ display: "flex", gap: 14, alignItems: "flex-start" }}>
            {speakerChar && (
              <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 4 }}>
                <PortraitCanvas character={speakerChar} width={110} height={132} />
                <span style={{ fontSize: 12, fontWeight: 700 }}>{speakerChar.name}</span>
              </div>
            )}

            <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 10 }}>
              {pending.dialogueLines.map((line, idx) => (
                <div
                  key={idx}
                  className="ir-aged-card"
                  style={{ padding: "10px 12px", lineHeight: 1.7, fontSize: 14 }}
                >
                  {line.speakerName && (
                    <div style={{ fontWeight: 700, color: "#8F221D", marginBottom: 4 }}>
                      {line.speakerName}
                    </div>
                  )}
                  <div>{line.text}</div>
                </div>
              ))}

              {pending.promptText && (
                <div style={{ fontWeight: 700, fontSize: 14, color: "#4E463D" }}>
                  {pending.promptText}
                </div>
              )}
            </div>
          </div>

          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 8,
              borderTop: "1px solid rgba(43, 37, 31, 0.25)",
              paddingTop: 12,
            }}
          >
            {pending.choices.length > 0 ? (
              pending.choices.map((ch, idx) => (
                <div key={ch.id} style={{ display: "flex", justifyContent: "flex-end" }}>
                  <SealStampButton
                    label={ch.resolvedText}
                    onClick={() => onSelectChoice(idx)}
                    testId={`event-choice-${idx}`}
                    className="ir-event-choice-btn"
                  />
                </div>
              ))
            ) : (
              <div style={{ display: "flex", justifyContent: "flex-end" }}>
                <SealStampButton
                  label={t("eventDialog.defaultDismissBtn")}
                  onClick={() => onSelectChoice(0)}
                  testId="event-choice-0"
                />
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
