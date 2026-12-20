import React, { useMemo, useState } from "react";
import { playCue } from "../../../audio/pentatonicSynth";
import { useTranslation } from "../../../i18n";
import {
  getActiveInnerArtIds,
  getArtNextLevelXp,
  getCharacterBonusDelta,
  getEffectiveStats,
  toggleEquippedInnerArt,
} from "../../../sim/characterStats";
import {
  canInitiateVoluntaryDuel,
  hasDueledTargetToday,
  initiateVoluntaryDuel,
} from "../../../sim/duel";
import { defaultNarrativeProvider } from "../../../sim/narrative";
import {
  getPrimaryStatForArt,
  hasStudiedManualToday,
  hasTrainedToday,
  studyManual,
  TRAIN_MIN_HEALTH,
  trainCharacterArt,
} from "../../../sim/timeEngine";
import type { Character, CharacterArts, Location, WorldState } from "../../../sim/types";
import { InkSelect } from "../InkSelect";
import { SealStampButton } from "../SealStampButton";
import type { CityMutateStateFn } from "./cityTypes";

export interface CityDojoPanelProps {
  state: WorldState;
  location: Location;
  player: Character | undefined;
  residents: Character[];
  dojoHeadingLabel: string;
  onSetFeedbackMsg: (msg: string | null) => void;
  onJumpHome: () => void;
  onMutateState: CityMutateStateFn;
}

export const CityDojoPanel: React.FC<CityDojoPanelProps> = ({
  state,
  location,
  player,
  residents,
  dojoHeadingLabel,
  onSetFeedbackMsg,
  onJumpHome,
  onMutateState,
}) => {
  const { t } = useTranslation(["city", "common", "sim", "combat"]);
  const [dojoOpponentId, setDojoOpponentId] = useState<string>("");
  const [selectedTrainArt, setSelectedTrainArt] = useState<keyof CharacterArts>("combat");

  const localSparringCandidates = useMemo(
    () => residents.filter((r) => r.id !== state.playerCharId),
    [residents, state.playerCharId]
  );

  const effectiveDojoOpponentId = useMemo(() => {
    if (dojoOpponentId && localSparringCandidates.some((c) => c.id === dojoOpponentId)) {
      return dojoOpponentId;
    }
    const martialSort = localSparringCandidates
      .slice()
      .sort((a, b) => {
        const aDueled = hasDueledTargetToday(state, a.id) ? 1 : 0;
        const bDueled = hasDueledTargetToday(state, b.id) ? 1 : 0;
        if (aDueled !== bDueled) return aDueled - bDueled;
        return b.stats.martial - a.stats.martial;
      });
    return martialSort[0]?.id ?? "";
  }, [dojoOpponentId, localSparringCandidates, state]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }} data-testid="hotspot-panel-dojo">
      <h3 style={{ margin: 0, fontSize: 16 }}>
        {t("cityScroll.dojo.heading", { label: dojoHeadingLabel })}
      </h3>
      <div className="ir-aged-card" style={{ padding: 10, fontSize: 13 }}>
        <div>
          {t("cityScroll.dojo.martialLabel")}
          <strong>{player ? getEffectiveStats(state, player).martial : 0}</strong>
          {player && getCharacterBonusDelta(state, player).stats.martial !== 0 && (
            <span
              style={{
                marginLeft: 4,
                fontSize: 11.5,
                fontWeight: 700,
                color:
                  getCharacterBonusDelta(state, player).stats.martial > 0
                    ? "#2D6A4F"
                    : "#B8312A",
              }}
            >
              ({getCharacterBonusDelta(state, player).stats.martial > 0 ? "+" : ""}
              {getCharacterBonusDelta(state, player).stats.martial})
            </span>
          )}
          {t("cityScroll.dojo.combatRankLabel")}
          <strong>
            {t("cityScroll.dojo.combatRankValue", { rank: player?.arts.combat ?? 1 })}
          </strong>
          {t("cityScroll.dojo.xpProgressStep", {
            xp: player?.artXp?.combat ?? 0,
            next: getArtNextLevelXp(player?.arts.combat ?? 1),
          })}
        </div>
        {player &&
          selectedTrainArt !== "combat" &&
          (() => {
            const selLv = player.arts[selectedTrainArt] ?? 1;
            const selXp = player.artXp?.[selectedTrainArt] ?? 0;
            const selNext = getArtNextLevelXp(selLv);
            const selStatKey = getPrimaryStatForArt(selectedTrainArt, state.totalDays);
            const selStatVal = getEffectiveStats(state, player)[selStatKey];
            return (
              <div
                style={{ marginTop: 4, color: "#7A1F1B", fontWeight: 600 }}
                data-testid="dojo-selected-art-status"
              >
                {t("cityScroll.dojo.selectedArtStatus", {
                  art: t(`cityScroll.dojo.arts.${selectedTrainArt}`),
                  rank: selLv,
                  xp: selXp,
                  next: selNext,
                  stat: t(`common:stats.full.${selStatKey}`),
                  statVal: selStatVal,
                })}
              </div>
            );
          })()}
        <div style={{ marginTop: 6 }}>
          {t("cityScroll.dojo.innerArts", {
            list:
              (player?.innerArts ?? [])
                .map((id) => state.innerArts[id]?.name ?? id)
                .join(t("shared.listSeparator")) || t("shared.none"),
          })}
        </div>
        {player &&
          player.innerArts.length > 0 &&
          (() => {
            const activeIa = getActiveInnerArtIds(state, player);
            return (
              <div
                style={{
                  marginTop: 6,
                  display: "flex",
                  flexWrap: "wrap",
                  gap: 6,
                  alignItems: "center",
                }}
                data-testid="dojo-inner-arts-loadout"
              >
                <span style={{ fontSize: 12, fontWeight: 700, color: "#2E5B88" }}>
                  {t("cityScroll.dojo.activeInnerArtsLabel")}
                </span>
                {player.innerArts.map((iaId) => {
                  const iaDef = state.innerArts[iaId];
                  if (!iaDef) return null;
                  const isActive = activeIa.includes(iaId);
                  return (
                    <button
                      key={iaId}
                      type="button"
                      className={`ir-ink-btn ${isActive ? "active" : ""}`}
                      style={{ padding: "2px 8px", fontSize: 11.5 }}
                      aria-pressed={isActive}
                      onClick={() => {
                        onMutateState((draft) => {
                          toggleEquippedInnerArt(draft, draft.playerCharId, iaId);
                          playCue("guqin_pluck");
                          return null;
                        });
                      }}
                      data-testid={`dojo-inner-art-chip-${iaId}`}
                    >
                      {isActive ? "★ " : ""}
                      {t("cityScroll.dojo.innerArtTierTag", {
                        name: iaDef.name,
                        tier: iaDef.tier,
                      })}
                    </button>
                  );
                })}
              </div>
            );
          })()}
        <div style={{ marginTop: 4 }}>
          {t("cityScroll.dojo.martialCards", {
            list:
              (player?.martialCards ?? [])
                .map((id) => state.martialCards[id]?.name ?? id)
                .join(t("shared.listSeparator")) || t("shared.none"),
          })}
        </div>
        {location.sectManuals && location.sectManuals.length > 0 && (
          <div style={{ marginTop: 4, color: "#8F221D" }}>
            {t("cityScroll.dojo.sectManuals", {
              list: location.sectManuals
                .map((id) => state.items[id]?.name ?? id)
                .join(t("shared.listSeparator")),
            })}
          </div>
        )}
      </div>

      {/* Studyable Manuals (Owned + Sect Vault Manuals) */}
      {(() => {
        const candidateIds = Array.from(
          new Set([
            ...(player?.treasures ?? []).filter((id) => state.items[id]?.kind === "manual"),
            ...(location.sectManuals ?? []),
          ])
        );
        if (candidateIds.length === 0) return null;
        const studiedToday = hasStudiedManualToday(state);
        return (
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {candidateIds.map((mid) => {
              const def = state.items[mid];
              if (!def) return null;
              return (
                <button
                  key={mid}
                  type="button"
                  className="ir-ink-btn"
                  disabled={studiedToday}
                  title={studiedToday ? t("sim:time.manualAlreadyToday") : undefined}
                  onClick={() => {
                    onMutateState((draft) => {
                      const res = studyManual(draft, mid);
                      playCue(res.ok ? "guqin_pluck" : "alert");
                      onSetFeedbackMsg(res.message);
                      return null;
                    });
                  }}
                  data-testid={`dojo-study-${mid}`}
                >
                  {studiedToday
                    ? t("cityScroll.phase1.studyDoneToday")
                    : t("cityScroll.phase1.studyManualBtn", { name: def.name })}
                </button>
              );
            })}
          </div>
        );
      })()}

      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
        <span style={{ fontSize: 12, fontWeight: 700, color: "#4E463D" }}>
          {t("cityScroll.dojo.sixArtsHeading")}
        </span>
        {(
          ["combat", "tactics", "rhetoric", "commerce", "governance", "stealth"] as const
        ).map((artKey) => {
          const lv = player?.arts[artKey] ?? 1;
          return (
            <button
              key={artKey}
              type="button"
              className={`ir-ink-btn ${selectedTrainArt === artKey ? "active" : ""}`}
              style={{ padding: "2px 8px", fontSize: 11.5 }}
              onClick={() => {
                playCue("bamboo_tick");
                setSelectedTrainArt(artKey);
              }}
              data-testid={`dojo-art-subject-${artKey}`}
            >
              {t(`cityScroll.dojo.arts.${artKey}`)} ·{" "}
              {t("cityScroll.dojo.combatRankValue", { rank: lv })}
            </button>
          );
        })}
      </div>

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
        <SealStampButton
          label={
            hasTrainedToday(state)
              ? t("cityScroll.phase1.trainDoneToday")
              : t("cityScroll.dojo.trainArtBtn", {
                  art: t(`cityScroll.dojo.arts.${selectedTrainArt}`),
                  xp: player?.artXp?.[selectedTrainArt] ?? 0,
                  next: getArtNextLevelXp(player?.arts[selectedTrainArt] ?? 1),
                })
          }
          disabled={hasTrainedToday(state) || (player?.health ?? 0) < TRAIN_MIN_HEALTH}
          onClick={() => {
            onMutateState((draft) => {
              const res = trainCharacterArt(draft, selectedTrainArt);
              playCue(res.ok ? "blade_clash" : "alert");
              onSetFeedbackMsg(
                res.message
                  ? res.message
                  : res.ok
                  ? t("cityScroll.dojo.trainFeedback", {
                      rank: res.artRank,
                      martial: res.effectiveStatValue ?? res.martialStat,
                    })
                  : ""
              );
              return null;
            });
          }}
          testId="dojo-train-btn"
        />

        {!hasTrainedToday(state) && (player?.health ?? 0) < TRAIN_MIN_HEALTH && (
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <span style={{ fontSize: 12, color: "#B8312A", fontWeight: 600 }}>
              {t("cityScroll.dojo.lowStaminaHint")}
            </span>
            <button
              type="button"
              className="ir-ink-btn"
              onClick={() => {
                playCue("wood_clack");
                onJumpHome();
              }}
              data-testid="dojo-go-rest-btn"
            >
              {t("cityScroll.dojo.goRestBtn")}
            </button>
          </div>
        )}

        {localSparringCandidates.length > 0 ? (
          <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
            <InkSelect
              variant="paper"
              value={effectiveDojoOpponentId}
              onChange={(val) => setDojoOpponentId(val)}
              testId="dojo-sparring-select"
              options={localSparringCandidates.map((c) => ({
                value: c.id,
                label: t("cityScroll.dojo.sparringOption", {
                  name: c.name,
                  martial: c.stats.martial,
                }),
              }))}
            />
            {(() => {
              const dojoDuelCheck = effectiveDojoOpponentId
                ? canInitiateVoluntaryDuel(state, effectiveDojoOpponentId)
                : { ok: false, reason: undefined };
              return (
                <SealStampButton
                  label={t("cityScroll.dojo.sparringBtn")}
                  disabled={!effectiveDojoOpponentId || !dojoDuelCheck.ok}
                  title={dojoDuelCheck.reason}
                  onClick={() => {
                    if (!effectiveDojoOpponentId) return;
                    onMutateState((draft) => {
                      const res = initiateVoluntaryDuel(
                        draft,
                        {
                          enemyCharIds: [effectiveDojoOpponentId],
                          mode: "duel",
                          locationId: location.id,
                          isSparring: true,
                        },
                        undefined,
                        defaultNarrativeProvider
                      );
                      if (!res.ok) {
                        playCue("alert");
                        onSetFeedbackMsg(res.message);
                        return null;
                      }
                      setDojoOpponentId("");
                      playCue("blade_clash");
                      return null;
                    });
                  }}
                  testId="dojo-sparring-btn"
                />
              );
            })()}
          </div>
        ) : (
          <div
            className="ir-aged-card"
            style={{ padding: "6px 10px", fontSize: 12, color: "#5B5146" }}
            data-testid="dojo-no-local-opponent"
          >
            {t("cityScroll.dojo.noLocalOpponent")}
          </div>
        )}
      </div>
    </div>
  );
};
