import React, { useEffect, useRef } from "react";
import { playCue } from "../../audio/pentatonicSynth";
import { useTranslation } from "../../i18n";
import { getSceneArtUrl, resolveCityArtKey } from "../../ink/artAssets";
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
  const openedAtRef = useRef<number>(Date.now());

  useEffect(() => {
    openedAtRef.current = Date.now();
  }, [pending?.eventId, pending?.stepIndex]);

  // Keyboard hotkeys [1]–[4] for narrative event choices (with 350ms open-grace debounce)
  useEffect(() => {
    if (!pending) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (Date.now() - openedAtRef.current < 350) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      const idx = Number(e.key) - 1;
      if (idx >= 0 && idx < pending.choices.length) {
        e.preventDefault();
        playCue("brush_stroke");
        onSelectChoice(idx);
      } else if (pending.choices.length === 0 && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        playCue("brush_stroke");
        onSelectChoice(0);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pending, onSelectChoice]);

  if (!pending) return null;

  const firstSpeakerLine = pending.dialogueLines.find((l) => l.speakerId);
  const speakerChar = firstSpeakerLine?.speakerId
    ? state.characters[firstSpeakerLine.speakerId]
    : state.characters[state.playerCharId];
  const playerLoc = state.locations[state.characters[state.playerCharId]?.locationId ?? ""];
  const headerSceneArt = playerLoc ? resolveCityArtKey(playerLoc.type) : "kyushu_map";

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

        <div className="ir-event-scene-strip" aria-hidden="true">
          <img src={getSceneArtUrl(headerSceneArt)} alt="" />
          <div style={{ position: "relative", zIndex: 2, display: "flex", alignItems: "center", gap: 10 }}>
            <span
              className="ir-badge"
              style={{
                background: "rgba(184, 49, 42, 0.36)",
                borderColor: "rgba(242, 207, 132, 0.65)",
                color: "#fae5ba",
              }}
            >
              {state.locations[state.characters[state.playerCharId]?.locationId ?? ""]?.name ?? ""}
            </span>
            {speakerChar?.orgId && state.organizations[speakerChar.orgId] && (
              <span style={{ fontSize: 12, color: "rgba(242, 224, 186, 0.9)" }}>
                {state.organizations[speakerChar.orgId]?.name}
              </span>
            )}
          </div>
        </div>

        <div className="ir-modal-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div style={{ display: "flex", gap: 14, alignItems: "flex-start", flexWrap: "wrap" }}>
            {speakerChar && (
              <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 5 }}>
                <PortraitCanvas character={speakerChar} width={110} height={132} />
                <span style={{ fontSize: 13, fontWeight: 800, color: "#241e18" }}>
                  {speakerChar.name}
                </span>
                {speakerChar.title && (
                  <span style={{ fontSize: 11, color: "#6e5c45", textAlign: "center", maxWidth: 112 }}>
                    {speakerChar.title}
                  </span>
                )}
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
                    label={`[${idx + 1}] ${ch.resolvedText}`}
                    onClick={() => {
                      playCue("brush_stroke");
                      onSelectChoice(idx);
                    }}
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
