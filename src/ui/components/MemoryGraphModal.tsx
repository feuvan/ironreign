import React, { useMemo, useState } from "react";
import { playCue } from "../../audio/pentatonicSynth";
import { useTranslation } from "../../i18n";
import {
  getIncomingEdges,
  getMemorySummaryForCharacter,
  getOutgoingEdges,
  isGratitudeEdge,
  isGrudgeEdge,
} from "../../sim/memoryGraph";
import type { MemoryEdge, WorldState } from "../../sim/types";
import { InkSelect } from "./InkSelect";
import { PortraitCanvas } from "./PortraitCanvas";

export interface MemoryGraphModalProps {
  state: WorldState;
  initialCharId?: string;
  onLocateOnMap?: (locationId: string) => void;
  onClose: () => void;
}

const FALLBACK_NOTE_KEYS: Record<string, string> = {
  "memory.duel_spared": "duel_spared",
  "memory.duel_crippled": "duel_crippled",
  "memory.blood_feud": "blood_feud",
  "memory.broken_arm_feud": "broken_arm_feud",
  "memory.prison_mentor": "prison_mentor",
  "memory.exiled_defeat": "exiled_defeat",
  "memory.slain_in_battle": "slain_in_battle",
  "memory.inherited_feud": "inherited_feud",
  "memory.legacy_torch": "legacy_torch",
  "memory.reinforce_ally": "reinforce_ally",
  "memory.intercept_raid": "intercept_raid",
  "memory.generous_gift": "generous_gift",
};

export const MemoryGraphModal: React.FC<MemoryGraphModalProps> = ({
  state,
  initialCharId,
  onLocateOnMap,
  onClose,
}) => {
  const { t } = useTranslation("city");
  const [selectedCharId, setSelectedCharId] = useState<string>(
    initialCharId && state.characters[initialCharId] ? initialCharId : state.playerCharId
  );

  const formatMemoryNote = (edge: MemoryEdge): string => {
    const params: Record<string, string | number> = {
      ...(edge.params ?? {}),
    };
    if (params.detail === undefined) {
      params.detail =
        state.characters[edge.toCharId]?.name ??
        state.characters[edge.fromCharId]?.name ??
        t("memoryGraph.fallbackDetail");
    }

    const scenarioTpl = state.narrativeTemplates[edge.noteKey];
    if (scenarioTpl) {
      return scenarioTpl.replace(/\{([a-zA-Z0-9_]+)\}/g, (full, k: string) => {
        const v = params[k];
        return v !== undefined ? String(v) : full;
      });
    }

    const noteSubKey = FALLBACK_NOTE_KEYS[edge.noteKey];
    if (noteSubKey) {
      return t(`memoryGraph.fallbackNotes.${noteSubKey}`, params);
    }

    return t(`memoryGraph.edgeTypes.${edge.type}`);
  };

  const inspectableChars = useMemo(() => {
    const connectedIds = new Set<string>([state.playerCharId]);
    for (const edge of state.memoryGraph) {
      connectedIds.add(edge.fromCharId);
      connectedIds.add(edge.toCharId);
    }
    return Object.values(state.characters)
      .filter((c) => connectedIds.has(c.id) || c.isCore)
      .sort((a, b) => {
        if (a.id === state.playerCharId) return -1;
        if (b.id === state.playerCharId) return 1;
        const aEdges = state.memoryGraph.filter(
          (e) => e.fromCharId === a.id || e.toCharId === a.id
        ).length;
        const bEdges = state.memoryGraph.filter(
          (e) => e.fromCharId === b.id || e.toCharId === b.id
        ).length;
        if (bEdges !== aEdges) return bEdges - aEdges;
        return b.fame - a.fame;
      });
  }, [state.characters, state.memoryGraph, state.playerCharId]);

  const targetChar = state.characters[selectedCharId] ?? state.characters[state.playerCharId];
  const targetId = targetChar?.id ?? state.playerCharId;

  const summary = useMemo(
    () => getMemorySummaryForCharacter(state, targetId),
    [state, targetId]
  );

  const outgoing = useMemo(() => getOutgoingEdges(state, targetId), [state, targetId]);
  const incoming = useMemo(() => getIncomingEdges(state, targetId), [state, targetId]);

  const gratitudeEntries = useMemo(() => {
    const out = outgoing
      .filter((e) => isGratitudeEdge(e.type))
      .map((edge) => ({ edge, direction: "outgoing" as const }));
    const inc = incoming
      .filter((e) => isGratitudeEdge(e.type))
      .map((edge) => ({ edge, direction: "incoming" as const }));
    return [...inc, ...out].sort((a, b) => b.edge.weight - a.edge.weight);
  }, [outgoing, incoming]);

  const grudgeEntries = useMemo(() => {
    const out = outgoing
      .filter((e) => isGrudgeEdge(e.type))
      .map((edge) => ({ edge, direction: "outgoing" as const }));
    const inc = incoming
      .filter((e) => isGrudgeEdge(e.type))
      .map((edge) => ({ edge, direction: "incoming" as const }));
    return [...inc, ...out].sort((a, b) => b.edge.weight - a.edge.weight);
  }, [outgoing, incoming]);

  return (
    <div
      className="ir-modal-backdrop"
      role="dialog"
      aria-modal="true"
      data-testid="memory-graph-modal"
      style={{ zIndex: 65 }}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          playCue("wood_clack");
          onClose();
        }
      }}
    >
      <div className="ir-woodblock-panel ir-modal-card" style={{ width: "min(960px, 96vw)" }}>
        <div className="ir-modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <h2 className="ir-modal-title">{t("memoryGraph.title")}</h2>
            <span className="ir-badge">
              {t("memoryGraph.totalBondsBadge", { count: state.memoryGraph.length })}
            </span>
          </div>
          <button
            type="button"
            className="ir-ink-btn"
            onClick={() => {
              playCue("wood_clack");
              onClose();
            }}
            data-testid="memory-graph-close-btn"
          >
            {t("shared.close")}
          </button>
        </div>

        <div className="ir-modal-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {/* Character Selector & Summary */}
          <div
            className="ir-aged-card"
            style={{
              padding: 10,
              display: "flex",
              flexWrap: "wrap",
              gap: 12,
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
              {targetChar && <PortraitCanvas character={targetChar} width={54} height={66} />}
              <div>
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <label htmlFor="memory-char-select" style={{ fontWeight: 700, fontSize: 13 }}>
                    {t("memoryGraph.inspectLabel")}
                  </label>
                  <InkSelect
                    id="memory-char-select"
                    variant="paper"
                    value={targetId}
                    options={inspectableChars.map((c) => ({
                      value: c.id,
                      label: `${c.name}${c.id === state.playerCharId ? t("memoryGraph.protagonistSuffix") : ""}${!c.alive ? t("memoryGraph.deceasedSuffix") : ""}`,
                    }))}
                    onChange={(v) => setSelectedCharId(v)}
                    testId="memory-char-select"
                  />
                </div>
                {targetChar && (
                  <div style={{ fontSize: 12, color: "#5B5146", marginTop: 4 }}>
                    {t("memoryGraph.charMeta", {
                      track: state.tracks[targetChar.track]?.name ?? targetChar.track,
                      org: targetChar.orgId
                        ? state.organizations[targetChar.orgId]?.name ?? t("shared.unaffiliated")
                        : t("shared.unaffiliated"),
                      fame: targetChar.fame,
                      infamy: targetChar.infamy,
                    })}
                  </div>
                )}
              </div>
            </div>

            <div style={{ display: "flex", gap: 12, fontSize: 13 }}>
              <div
                className="ir-woodblock-panel"
                style={{ padding: "6px 12px", borderColor: "#4B6D5B" }}
                data-testid="memory-gratitude-summary"
              >
                <div style={{ color: "#4B6D5B", fontWeight: 700 }}>
                  {t("memoryGraph.gratitudeSummary", { count: summary.gratitudesCount })}
                </div>
                <div style={{ fontSize: 11, color: "#4E463D" }}>
                  {t("memoryGraph.gratitudeWeight", { weight: summary.totalGratitudeWeight })}
                </div>
              </div>
              <div
                className="ir-woodblock-panel"
                style={{ padding: "6px 12px", borderColor: "#B8312A" }}
                data-testid="memory-grudge-summary"
              >
                <div style={{ color: "#B8312A", fontWeight: 700 }}>
                  {t("memoryGraph.grudgeSummary", { count: summary.grudgesCount })}
                </div>
                <div style={{ fontSize: 11, color: "#4E463D" }}>
                  {t("memoryGraph.grudgeWeight", { weight: summary.totalGrudgeWeight })}
                </div>
              </div>
            </div>
          </div>

          {/* Two-Column Split: Gratitude vs Grudge */}
          <div className="ir-two-col-grid">
            {/* Gratitude Column */}
            <section
              className="ir-aged-card"
              style={{ padding: 10, display: "flex", flexDirection: "column", gap: 8 }}
              data-testid="memory-gratitude-list"
            >
              <h3
                style={{
                  margin: 0,
                  fontSize: 15,
                  color: "#4B6D5B",
                  borderBottom: "1px solid rgba(75,109,91,0.35)",
                  paddingBottom: 6,
                }}
              >
                {t("memoryGraph.gratitudeColHeading")}
              </h3>
              {gratitudeEntries.length === 0 ? (
                <div style={{ fontSize: 12, color: "#5B5146", padding: 8 }}>
                  {t("memoryGraph.gratitudeEmpty")}
                </div>
              ) : (
                gratitudeEntries.map(({ edge, direction }) => {
                  const otherId = direction === "outgoing" ? edge.toCharId : edge.fromCharId;
                  const other = state.characters[otherId];
                  const relationDesc =
                    direction === "incoming"
                      ? t("memoryGraph.gratitudeIncoming", {
                          other: other?.name ?? otherId,
                          target: targetChar?.name ?? t("memoryGraph.fallbackPerson"),
                        })
                      : t("memoryGraph.gratitudeOutgoing", {
                          target: targetChar?.name ?? t("memoryGraph.fallbackPerson"),
                          other: other?.name ?? otherId,
                        });
                  return (
                    <div
                      key={edge.id}
                      style={{
                        padding: "8px 10px",
                        backgroundColor: "#F3ECE0",
                        borderLeft: "3px solid #4B6D5B",
                        fontSize: 12,
                        lineHeight: 1.5,
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <strong
                          style={{ cursor: other ? "pointer" : "default", textDecoration: other ? "underline" : "none" }}
                          onClick={() => {
                            if (!other) return;
                            playCue("wood_clack");
                            setSelectedCharId(otherId);
                          }}
                        >
                          {relationDesc}
                        </strong>
                        <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
                          {other && onLocateOnMap && state.locations[other.locationId] && (
                            <button
                              type="button"
                              className="ir-ink-btn"
                              style={{ padding: "0px 6px", fontSize: 10.5 }}
                              onClick={() => {
                                playCue("wood_clack");
                                onLocateOnMap(other.locationId);
                              }}
                            >
                              ⌖ {state.locations[other.locationId]?.name}
                            </button>
                          )}
                          <span className="ir-badge" style={{ color: "#4B6D5B", borderColor: "#4B6D5B" }}>
                            {t("memoryGraph.gratitudeBadge", {
                              type: t(`memoryGraph.edgeTypes.${edge.type}`),
                              weight: edge.weight,
                            })}
                          </span>
                        </div>
                      </div>
                      <div style={{ color: "#4E463D", marginTop: 3 }}>{formatMemoryNote(edge)}</div>
                      <div style={{ fontSize: 11, color: "#7A6F62", marginTop: 2 }}>
                        {t("memoryGraph.recordedOn", {
                          date: t("shared.dateYMD", {
                            year: edge.createdYear,
                            month: edge.createdMonth,
                            day: edge.createdDay,
                          }),
                        })}
                      </div>
                    </div>
                  );
                })
              )}
            </section>

            {/* Grudge Column */}
            <section
              className="ir-aged-card"
              style={{ padding: 10, display: "flex", flexDirection: "column", gap: 8 }}
              data-testid="memory-grudge-list"
            >
              <h3
                style={{
                  margin: 0,
                  fontSize: 15,
                  color: "#B8312A",
                  borderBottom: "1px solid rgba(184,49,42,0.35)",
                  paddingBottom: 6,
                }}
              >
                {t("memoryGraph.grudgeColHeading")}
              </h3>
              {grudgeEntries.length === 0 ? (
                <div style={{ fontSize: 12, color: "#5B5146", padding: 8 }}>
                  {t("memoryGraph.grudgeEmpty")}
                </div>
              ) : (
                grudgeEntries.map(({ edge, direction }) => {
                  const otherId = direction === "outgoing" ? edge.toCharId : edge.fromCharId;
                  const other = state.characters[otherId];
                  const relationDesc =
                    direction === "incoming"
                      ? t("memoryGraph.grudgeIncoming", {
                          other: other?.name ?? otherId,
                          target: targetChar?.name ?? t("memoryGraph.fallbackPerson"),
                        })
                      : t("memoryGraph.grudgeOutgoing", {
                          target: targetChar?.name ?? t("memoryGraph.fallbackPerson"),
                          other: other?.name ?? otherId,
                        });
                  return (
                    <div
                      key={edge.id}
                      style={{
                        padding: "8px 10px",
                        backgroundColor: "#F3ECE0",
                        borderLeft: "3px solid #B8312A",
                        fontSize: 12,
                        lineHeight: 1.5,
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <strong
                          style={{ cursor: other ? "pointer" : "default", textDecoration: other ? "underline" : "none" }}
                          onClick={() => {
                            if (!other) return;
                            playCue("wood_clack");
                            setSelectedCharId(otherId);
                          }}
                        >
                          {relationDesc}
                        </strong>
                        <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
                          {other && onLocateOnMap && state.locations[other.locationId] && (
                            <button
                              type="button"
                              className="ir-ink-btn"
                              style={{ padding: "0px 6px", fontSize: 10.5 }}
                              onClick={() => {
                                playCue("wood_clack");
                                onLocateOnMap(other.locationId);
                              }}
                            >
                              ⌖ {state.locations[other.locationId]?.name}
                            </button>
                          )}
                          <span className="ir-badge" style={{ color: "#B8312A", borderColor: "#B8312A" }}>
                            {t("memoryGraph.grudgeBadge", {
                              type: t(`memoryGraph.edgeTypes.${edge.type}`),
                              weight: edge.weight,
                            })}
                          </span>
                        </div>
                      </div>
                      <div style={{ color: "#4E463D", marginTop: 3 }}>{formatMemoryNote(edge)}</div>
                      <div style={{ fontSize: 11, color: "#7A6F62", marginTop: 2 }}>
                        {t("memoryGraph.recordedOn", {
                          date: t("shared.dateYMD", {
                            year: edge.createdYear,
                            month: edge.createdMonth,
                            day: edge.createdDay,
                          }),
                        })}
                      </div>
                    </div>
                  );
                })
              )}
            </section>
          </div>
        </div>
      </div>
    </div>
  );
};
