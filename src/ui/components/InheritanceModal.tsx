import React, { useMemo, useState } from "react";
import { playCue } from "../../audio/pentatonicSynth";
import { useTranslation } from "../../i18n";
import {
  applyLegacyInheritance,
  getOutgoingGrudges,
  type LegacyInheritanceResult,
} from "../../sim/memoryGraph";
import { defaultNarrativeProvider } from "../../sim/narrative";
import type { WorldState } from "../../sim/types";
import { PortraitCanvas } from "./PortraitCanvas";
import { SealStampButton } from "./SealStampButton";

export interface InheritanceModalProps {
  state: WorldState;
  onMutateState: (
    updater: (draft: WorldState) => { notice?: string | null; result?: LegacyInheritanceResult | null }
  ) => void;
}

export const InheritanceModal: React.FC<InheritanceModalProps> = ({
  state,
  onMutateState,
}) => {
  const { t } = useTranslation("city");
  const pending = state.pendingInheritance;
  const [selectedCharId, setSelectedCharId] = useState<string>("");

  const effectiveSelectedId = useMemo(() => {
    if (!pending) return "";
    if (selectedCharId && pending.candidates.some((c) => c.charId === selectedCharId)) {
      return selectedCharId;
    }
    return pending.candidates[0]?.charId ?? "";
  }, [pending, selectedCharId]);

  if (!pending) return null;

  const deceased = state.characters[pending.deceasedCharId];
  const deceasedGrudges = deceased ? getOutgoingGrudges(state, deceased.id) : [];
  const selectedCand =
    pending.candidates.find((c) => c.charId === effectiveSelectedId) ?? pending.candidates[0];
  const selectedChar = selectedCand ? state.characters[selectedCand.charId] : undefined;

  const handleConfirmInheritance = () => {
    if (!effectiveSelectedId) return;
    onMutateState((draft) => {
      const res = applyLegacyInheritance(
        draft,
        pending.deceasedCharId,
        effectiveSelectedId,
        defaultNarrativeProvider
      );
      if (res.ok) {
        playCue("requiem_bell");
      } else {
        playCue("alert");
      }
      return {
        notice: res.message,
        result: res,
      };
    });
  };

  return (
    <div
      className="ir-modal-backdrop ir-modal-backdrop--ceremonial"
      role="dialog"
      aria-modal="true"
      data-testid="inheritance-modal"
      style={{ zIndex: 70 }}
    >
      <div className="ir-woodblock-panel ir-modal-card" style={{ width: "min(940px, 96vw)" }}>
        <div className="ir-modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
            <span
              className="ir-ceremonial-chop"
              aria-hidden="true"
              data-testid="inheritance-ceremonial-seal"
              style={{
                flexShrink: 0,
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                minWidth: 42,
                height: 42,
                padding: "0 6px",
                borderRadius: 3,
                border: "2px solid #f3cf86",
                background: "linear-gradient(155deg, #c6362b 0%, #8c1e16 100%)",
                color: "#fff6e6",
                fontWeight: 900,
                fontSize: 15,
                letterSpacing: "0.1em",
                boxShadow:
                  "0 4px 12px rgba(143, 34, 29, 0.45), inset 0 0 0 1.5px rgba(255, 232, 198, 0.45)",
              }}
            >
              {t("inheritance.ceremonialSeal")}
            </span>
            <h2 className="ir-modal-title">{t("inheritance.title")}</h2>
          </div>
          <span
            className="ir-badge"
            style={{
              background: "rgba(184, 49, 42, 0.28)",
              color: "#f6d898",
              borderColor: "rgba(240, 198, 128, 0.55)",
            }}
          >
            {t("shared.dateYMD", { year: state.year, month: state.month, day: state.day })}
          </span>
        </div>

        <div className="ir-modal-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {/* Deceased Protagonist Bio Summary */}
          <div
            className="ir-aged-card"
            style={{
              padding: 12,
              display: "flex",
              gap: 14,
              alignItems: "flex-start",
              borderColor: "#2B251F",
            }}
            data-testid="inheritance-deceased-summary"
          >
            {deceased && (
              <div style={{ filter: "grayscale(65%)", opacity: 0.9 }}>
                <PortraitCanvas character={deceased} width={96} height={116} />
              </div>
            )}
            <div style={{ flex: 1, fontSize: 13, lineHeight: 1.65 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <strong style={{ fontSize: 18 }}>{pending.deceasedName}</strong>
                <span className="ir-badge">{t("inheritance.deceasedBadge")}</span>
                {deceased && (
                  <span style={{ color: "#5B5146" }}>
                    {t("inheritance.deceasedMeta", {
                      age: deceased.age,
                      track: state.tracks[deceased.track]?.name ?? deceased.track,
                      org: deceased.orgId
                        ? state.organizations[deceased.orgId]?.name ?? t("shared.unaffiliatedJianghu")
                        : t("shared.unaffiliatedJianghu"),
                    })}
                  </span>
                )}
              </div>
              <div style={{ color: "#4E463D", marginTop: 4 }}>
                {deceased?.bio ?? t("inheritance.deceasedBioFallback")}
              </div>
              <div style={{ marginTop: 6, display: "flex", gap: 10, flexWrap: "wrap", fontSize: 12 }}>
                <span>
                  {t("inheritance.legacyWealth", { amount: selectedCand?.inheritedWealth ?? 0 })}
                </span>
                <span>
                  {t("inheritance.legacyItems", { count: selectedCand?.inheritedItems.length ?? 0 })}
                </span>
                <span>
                  {t("inheritance.legacyCards", { count: selectedCand?.inheritedCards.length ?? 0 })}
                </span>
                <span style={{ color: "#B8312A", fontWeight: 700 }}>
                  {t("inheritance.legacyGrudges", { count: deceasedGrudges.length })}
                </span>
              </div>
            </div>
          </div>

          {/* Candidate Selection List */}
          <div>
            <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 8 }}>
              {t("inheritance.selectHeading")}
            </div>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(250px, 1fr))",
                gap: 10,
              }}
            >
              {pending.candidates.map((cand) => {
                const char = state.characters[cand.charId];
                const isSelected = cand.charId === effectiveSelectedId;
                return (
                  <button
                    key={cand.charId}
                    type="button"
                    className={`ir-char-card ${isSelected ? "selected" : ""}`}
                    onClick={() => {
                      playCue("bamboo_tick");
                      setSelectedCharId(cand.charId);
                    }}
                    data-testid={`inheritance-candidate-${cand.charId}`}
                  >
                    {char && <PortraitCanvas character={char} width={64} height={78} />}
                    <div style={{ flex: 1, fontSize: 12, lineHeight: 1.45 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                        <strong style={{ fontSize: 14, color: "#fbf3e3" }}>{cand.name}</strong>
                        <span
                          className="ir-badge"
                          style={{
                            background: "rgba(164, 38, 30, 0.86)",
                            color: "#fff7e8",
                            borderColor: "rgba(244, 211, 153, 0.65)",
                          }}
                        >
                          {t(`inheritance.relations.${cand.relation}`)}
                        </span>
                      </div>
                      {char && (
                        <>
                          <div style={{ color: "#d6b268", marginTop: 2 }}>
                            {t("inheritance.candAgeLoc", {
                              age: char.age,
                              location: state.locations[char.locationId]?.name ?? char.locationId,
                            })}
                          </div>
                          <div style={{ color: "rgba(245, 235, 214, 0.9)" }}>
                            {t("inheritance.candStats", {
                              martial: char.stats.martial,
                              command: char.stats.command,
                              intellect: char.stats.intellect,
                              politics: char.stats.politics,
                            })}
                          </div>
                          <div style={{ color: "#8ecbe8" }}>
                            {t("inheritance.candTrackAffinity", {
                              track: state.tracks[char.track]?.name ?? char.track,
                              affinity: char.affinityToPlayer,
                            })}
                          </div>
                        </>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Selected Candidate Inheritance Preview */}
          {selectedCand && (
            <div
              className="ir-aged-card"
              style={{ padding: 12, fontSize: 13, lineHeight: 1.65 }}
              data-testid="inheritance-preview-box"
            >
              <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 4 }}>
                {t("inheritance.previewHeading", {
                  name: selectedCand.name,
                  relation: t(`inheritance.relations.${selectedCand.relation}`),
                })}
              </div>
              {selectedChar && <div style={{ color: "#4E463D", marginBottom: 6 }}>{selectedChar.bio}</div>}
              <div>
                {t("inheritance.previewWealthLead")}
                <strong>
                  {t("inheritance.previewWealthValue", { amount: selectedCand.inheritedWealth })}
                </strong>
                {t("inheritance.previewWealthNote")}
              </div>
              <div>
                {t("inheritance.previewItems", {
                  items:
                    selectedCand.inheritedItems.length > 0
                      ? selectedCand.inheritedItems
                          .map((id) => state.items[id]?.name ?? id)
                          .join(t("shared.listSeparator"))
                      : t("inheritance.previewItemsNone"),
                })}
              </div>
              <div>
                {t("inheritance.previewCards", {
                  cards:
                    selectedCand.inheritedCards.length > 0
                      ? selectedCand.inheritedCards
                          .map((id) => state.martialCards[id]?.name ?? id)
                          .join(t("shared.listSeparator"))
                      : t("shared.none"),
                })}
                {(deceased?.innerArts.length ?? 0) > 0 &&
                  t("inheritance.previewInnerArtsSuffix", {
                    arts: deceased!.innerArts
                      .map((id) => state.innerArts[id]?.name ?? id)
                      .join(t("shared.listSeparator")),
                  })}
              </div>
              <div>
                {t("inheritance.previewGrudges", {
                  grudges:
                    deceasedGrudges.length > 0
                      ? deceasedGrudges
                          .map((g) =>
                            t("inheritance.previewGrudgeEntry", {
                              name: state.characters[g.toCharId]?.name ?? g.toCharId,
                              weight: g.weight,
                            })
                          )
                          .join(t("shared.listSeparator"))
                      : t("inheritance.previewGrudgesNone"),
                })}
              </div>
            </div>
          )}

          <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
            <SealStampButton
              label={t("inheritance.confirmBtn")}
              onClick={handleConfirmInheritance}
              disabled={!effectiveSelectedId}
              testId="inheritance-confirm-btn"
            />
          </div>
        </div>
      </div>
    </div>
  );
};
