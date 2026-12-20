import React, { useMemo, useState } from "react";
import { playCue } from "../../../audio/pentatonicSynth";
import { useTranslation } from "../../../i18n";
import { acceptBountyContract } from "../../../sim/career";
import {
  canScoutDebateTarget,
  getScoutedDebateLeverage,
  scoutDebateTarget,
} from "../../../sim/rhetoric";
import {
  getLocationGazette,
  hasDrunkInTavernToday,
  tavernDrink,
} from "../../../sim/timeEngine";
import type { Character, Location, WorldState } from "../../../sim/types";
import { InkSelect } from "../InkSelect";
import { KNOWN_LEVERAGE_KEYS, type CityMutateStateFn } from "./cityTypes";

export interface CityTavernPanelProps {
  state: WorldState;
  location: Location;
  residents: Character[];
  tavernRumor: string | null;
  tavernIntelNotes: string[];
  onSetTavernRumor: (rumor: string | null) => void;
  onSetTavernIntelNotes: (notes: string[]) => void;
  onSetFeedbackMsg: (msg: string | null) => void;
  onMutateState: CityMutateStateFn;
  onOpenFullGazette: () => void;
}

export const CityTavernPanel: React.FC<CityTavernPanelProps> = ({
  state,
  location,
  residents,
  tavernRumor,
  tavernIntelNotes,
  onSetTavernRumor,
  onSetTavernIntelNotes,
  onSetFeedbackMsg,
  onMutateState,
  onOpenFullGazette,
}) => {
  const { t } = useTranslation(["city", "common", "sim", "combat"]);
  const [scoutTargetId, setScoutTargetId] = useState<string>("");

  const localGazette = useMemo(
    () => getLocationGazette(state, location.id),
    [state, location.id]
  );

  const scoutCandidates = useMemo(() => {
    const localNonPlayer = residents.filter((r) => r.id !== state.playerCharId);
    if (localNonPlayer.length > 0) return localNonPlayer;
    return Object.values(state.characters)
      .filter((c) => c.alive && c.id !== state.playerCharId)
      .sort((a, b) => b.fame - a.fame)
      .slice(0, 15);
  }, [residents, state.characters, state.playerCharId]);

  const effectiveScoutTargetId = useMemo(() => {
    if (scoutTargetId && scoutCandidates.some((c) => c.id === scoutTargetId)) {
      return scoutTargetId;
    }
    return scoutCandidates[0]?.id ?? "";
  }, [scoutTargetId, scoutCandidates]);

  return (
    <div
      style={{ display: "flex", flexDirection: "column", gap: 10 }}
      data-testid="hotspot-panel-tavern"
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h3 style={{ margin: 0, fontSize: 16 }}>{t("cityScroll.tavern.heading")}</h3>
        <div style={{ display: "flex", gap: 8 }}>
          <button
            type="button"
            className="ir-ink-btn"
            disabled={hasDrunkInTavernToday(state)}
            onClick={() => {
              onMutateState((draft) => {
                const res = tavernDrink(draft);
                playCue(res.ok ? "wine_cup" : "alert");
                if (res.ok && res.rumor) {
                  onSetTavernRumor(res.message);
                  onSetFeedbackMsg(null);
                } else {
                  onSetFeedbackMsg(res.message);
                }
                return null;
              });
            }}
            data-testid="tavern-drink-btn"
          >
            {hasDrunkInTavernToday(state)
              ? t("cityScroll.phase1.tavernDrunkToday")
              : t("cityScroll.phase1.tavernDrinkCostBtn")}
          </button>
          <button type="button" className="ir-plaque-btn" onClick={onOpenFullGazette}>
            {t("cityScroll.tavern.openGazetteBtn")}
          </button>
        </div>
      </div>

      {/* Tavern Overheard Rumor Card */}
      {tavernRumor && (
        <div
          className="ir-aged-card"
          style={{
            padding: "8px 10px",
            fontSize: 12.5,
            borderLeft: "3px solid #C49A3E",
            background: "#faf3e3",
            color: "#33291f",
          }}
          data-testid="tavern-rumor-card"
        >
          {tavernRumor}
        </div>
      )}

      {/* Monthly Jianghu Bounty Board */}
      {(() => {
        const activeBounties = (state.bountyContracts ?? []).filter(
          (b) =>
            !b.completed &&
            b.expiresDay >= state.totalDays &&
            state.characters[b.targetCharId]?.alive
        );
        if (activeBounties.length === 0) return null;
        return (
          <div
            className="ir-aged-card"
            style={{ padding: "8px 10px", display: "flex", flexDirection: "column", gap: 6 }}
            data-testid="tavern-bounty-board"
          >
            <strong style={{ fontSize: 13, color: "#8F221D" }}>
              {t("cityScroll.tavern.bountyHeading")}
            </strong>
            {activeBounties.map((b) => {
              const bTarget = state.characters[b.targetCharId];
              const bLoc = state.locations[bTarget?.locationId ?? b.targetLocationId];
              return (
                <div
                  key={b.id}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: 8,
                    fontSize: 12,
                    paddingTop: 4,
                    borderTop: "1px dashed rgba(43,37,31,0.15)",
                  }}
                >
                  <span>
                    {t("cityScroll.tavern.bountyCardMeta", {
                      target: bTarget?.name ?? b.targetCharId,
                      loc: bLoc?.name ?? b.targetLocationId,
                      silver: b.rewardSilver,
                      merit: b.rewardMerit,
                    })}
                  </span>
                  {b.accepted ? (
                    <span className="ir-badge" style={{ color: "#2D6A4F" }}>
                      {t("cityScroll.tavern.bountyAcceptedTag")}
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="ir-ink-btn"
                      style={{ padding: "2px 8px", fontSize: 11.5 }}
                      onClick={() => {
                        onMutateState((draft) => {
                          const res = acceptBountyContract(draft, b.id, draft.playerCharId);
                          playCue(res.ok ? "seal_stamp" : "alert");
                          onSetFeedbackMsg(res.message);
                          return res.ok ? res.message : null;
                        });
                      }}
                      data-testid={`tavern-accept-bounty-${b.id}`}
                    >
                      {t("cityScroll.tavern.bountyAcceptBtn")}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        );
      })()}

      {/* Tavern Pre-debate Intel Gathering */}
      {scoutCandidates.length > 0 &&
        (() => {
          const cachedLeverages = effectiveScoutTargetId
            ? getScoutedDebateLeverage(state, effectiveScoutTargetId)
            : [];
          return (
            <div
              className="ir-aged-card"
              style={{
                padding: "8px 10px",
                display: "flex",
                flexDirection: "column",
                gap: 6,
              }}
            >
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                <span style={{ fontSize: 13, fontWeight: 700 }}>
                  {t("cityScroll.tavern.intelHeading")}
                </span>
                <InkSelect
                  variant="paper"
                  value={effectiveScoutTargetId}
                  onChange={(val) => setScoutTargetId(val)}
                  testId="tavern-scout-select"
                  options={scoutCandidates.map((c) => ({
                    value: c.id,
                    label: t("cityScroll.tavern.scoutCandidateOption", {
                      name: c.name,
                      org: state.organizations[c.orgId ?? ""]?.name ?? t("shared.unaffiliated"),
                    }),
                  }))}
                />
                {(() => {
                  const tavernScoutCheck = effectiveScoutTargetId
                    ? canScoutDebateTarget(state, effectiveScoutTargetId)
                    : { ok: false, reason: undefined };
                  return (
                    <button
                      type="button"
                      className="ir-plaque-btn"
                      disabled={!effectiveScoutTargetId || !tavernScoutCheck.ok}
                      title={tavernScoutCheck.reason}
                      onClick={() => {
                        onMutateState((draft) => {
                          const res = scoutDebateTarget(
                            draft,
                            effectiveScoutTargetId,
                            undefined,
                            { voluntary: true }
                          );
                          playCue(res.ok ? "wine_cup" : "alert");
                          if (!res.ok) {
                            onSetFeedbackMsg(res.notes[0] ?? t("cityScroll.tavern.scoutNone"));
                            return null;
                          }
                          onSetTavernIntelNotes(res.notes);
                          onSetFeedbackMsg(
                            res.notes.length > 0 ? null : t("cityScroll.tavern.scoutNone")
                          );
                          return null;
                        });
                      }}
                      data-testid="tavern-scout-btn"
                    >
                      {cachedLeverages.length > 0
                        ? t("cityScroll.tavern.reScoutBtn")
                        : t("cityScroll.tavern.scoutBtn")}
                    </button>
                  );
                })()}
              </div>
              {cachedLeverages.length > 0 && (
                <div
                  style={{ fontSize: 12, color: "#2D6A4F", fontWeight: 700 }}
                  data-testid="tavern-cached-leverages"
                >
                  {t("cityScroll.tavern.scoutedCached", {
                    leverages: cachedLeverages
                      .map((lv) =>
                        KNOWN_LEVERAGE_KEYS.has(lv) ? t(`shared.leverage.${lv}`) : lv
                      )
                      .join(t("shared.listSeparator")),
                  })}
                </div>
              )}
              {tavernIntelNotes.length > 0 && (
                <div
                  style={{ fontSize: 12, color: "#8F221D", lineHeight: 1.5 }}
                  data-testid="tavern-intel-notes"
                >
                  {tavernIntelNotes.map((n, idx) => (
                    <div key={idx}>• {n}</div>
                  ))}
                </div>
              )}
            </div>
          );
        })()}

      {localGazette.length === 0 ? (
        <div className="ir-aged-card" style={{ padding: 12, fontSize: 13 }}>
          {t("cityScroll.tavern.emptyGazette")}
        </div>
      ) : (
        localGazette.slice(0, 6).map((g) => (
          <div key={g.id} className="ir-aged-card" style={{ padding: "8px 10px", fontSize: 13 }}>
            <span style={{ color: "#5B5146", marginRight: 8 }}>
              [{t("shared.dateYM", { year: g.year, month: g.month })}]
            </span>
            {g.text}
          </div>
        ))
      )}
    </div>
  );
};
