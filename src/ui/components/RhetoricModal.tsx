import React, { useEffect, useRef, useState } from "react";
import { playCue } from "../../audio/pentatonicSynth";
import { useTranslation } from "../../i18n";
import { getPortraitCollisionTint, sharesPortraitArt } from "../../ink/artAssets";
import { triggerHaptic } from "../../platform/tactile";
import { defaultNarrativeProvider } from "../../sim/narrative";
import {
  canForfeitDebate,
  doesCardMatchTarget,
  forfeitDebate,
  playDebateCard,
  previewDebateCard,
  type DebateCardType,
  type DebateOutcomeResult,
} from "../../sim/rhetoric";
import type { DebateStakeKind, SimHooks, WorldState } from "../../sim/types";
import { PortraitCanvas } from "./PortraitCanvas";

export interface RhetoricModalProps {
  state: WorldState;
  simHooks: SimHooks;
  outcomeSummary?: DebateOutcomeResult | null;
  onMutateState: (
    updater: (draft: WorldState) => { notice?: string | null; outcome?: DebateOutcomeResult | null }
  ) => void;
  onDismissSummary: () => void;
}

const KNOWN_LEVERAGE_KEYS = new Set(["greed", "old_favor", "rival_fear", "manual_lust"]);
const KNOWN_STAKES_KEYS = new Set(["discourse", "recruit", "alliance"]);
const CARD_TYPES: DebateCardType[] = ["favor", "bribe", "intimidate", "righteous"];

export const RhetoricModal: React.FC<RhetoricModalProps> = ({
  state,
  simHooks,
  outcomeSummary,
  onMutateState,
  onDismissSummary,
}) => {
  const { t } = useTranslation(["city", "sim"]);
  const debate = state.pendingDebate;
  const lastStakeKindRef = useRef<DebateStakeKind | undefined>(undefined);
  if (debate?.stakeKind) {
    lastStakeKindRef.current = debate.stakeKind;
  } else if (!debate && !outcomeSummary) {
    lastStakeKindRef.current = undefined;
  }
  const effectiveStakeKind: DebateStakeKind | undefined =
    debate?.stakeKind ??
    (state.pendingBattle?.pendingParley ? "battle_parley" : lastStakeKindRef.current);
  const isBattleParley = effectiveStakeKind === "battle_parley";
  const isReconcile = effectiveStakeKind === "reconcile";
  const isCourtDebate = effectiveStakeKind === "court_debate";
  const overlayZIndex =
    isBattleParley || isCourtDebate || Boolean(state.pendingBattle)
      ? 1120
      : isReconcile
      ? 1100
      : undefined;
  const playCardRef = useRef<(card: DebateCardType) => void>(() => {});
  const [confirmForfeit, setConfirmForfeit] = useState(false);
  const [composureHitFlash, setComposureHitFlash] = useState(false);
  const flashTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (flashTimerRef.current !== null && typeof window !== "undefined") {
        window.clearTimeout(flashTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setConfirmForfeit(false);
  }, [debate?.targetCharId, debate?.round, Boolean(outcomeSummary)]);

  useEffect(() => {
    if (!debate && !outcomeSummary) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (!debate && outcomeSummary) {
        if (e.code === "Space" || e.key === "Enter") {
          e.preventDefault();
          playCue("wood_clack");
          onDismissSummary();
        }
        return;
      }
      if (!debate) return;
      const map: Record<string, DebateCardType> = {
        "1": "favor",
        "2": "bribe",
        "3": "intimidate",
        "4": "righteous",
      };
      const picked = map[e.key];
      if (!picked) return;
      const countInHand = debate.hand.filter((c) => c === picked).length;
      if (countInHand > 0 || debate.hand.length === 0) {
        e.preventDefault();
        playCardRef.current(picked);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [debate, outcomeSummary, onDismissSummary]);

  if (!debate && !outcomeSummary) return null;

  const targetId = debate?.targetCharId ?? outcomeSummary?.targetCharId ?? "";
  const target = state.characters[targetId];
  const player = state.characters[state.playerCharId];

  const composure = debate ? debate.composure : outcomeSummary?.finalComposure ?? 0;
  const maxComposure = debate ? debate.maxComposure : 100;
  const composurePct = Math.max(0, Math.min(100, Math.round((composure / Math.max(1, maxComposure)) * 100)));
  const playerComposure = debate ? debate.playerComposure ?? 100 : 100;
  const maxPlayerComposure = debate ? debate.maxPlayerComposure ?? 100 : 100;
  const playerComposurePct = Math.max(
    0,
    Math.min(100, Math.round((playerComposure / Math.max(1, maxPlayerComposure)) * 100))
  );
  const momentum = debate ? debate.playerMomentum : outcomeSummary?.finalMomentum ?? 0;
  const logs: string[] = debate
    ? Array.isArray(debate.logs)
      ? (debate.logs as string[])
      : []
    : outcomeSummary?.logs ?? [];

  const handlePlayCard = (card: DebateCardType) => {
    if (!debate) return;
    onMutateState((draft) => {
      const res = playDebateCard(draft, card, simHooks, defaultNarrativeProvider);
      if (res.matched) {
        triggerHaptic("clash", true);
        playCue("guqin_pluck");
        setComposureHitFlash(true);
        if (flashTimerRef.current !== null && typeof window !== "undefined") {
          window.clearTimeout(flashTimerRef.current);
        }
        if (typeof window !== "undefined") {
          flashTimerRef.current = window.setTimeout(() => setComposureHitFlash(false), 420);
        }
      } else {
        playCue("bamboo_tick");
      }

      if (res.finished) {
        const won = Boolean(res.won);
        playCue(won ? "seal_stamp" : "xiao_defeat");
        const summaryObj: DebateOutcomeResult = res.outcomeResult ?? {
          ok: true,
          won,
          targetCharId: targetId,
          finalComposure: res.remainingComposure,
          finalMomentum: res.playerMomentum,
          affinityDelta: won ? 18 : -6,
          logs: [...logs, res.logEntry, won ? t("rhetoric.logWon") : t("rhetoric.logLost")],
          summary: won
            ? t("rhetoric.summaryWon", {
                player: player?.name ?? t("rhetoric.fallbackPlayer"),
                target: target?.name ?? t("rhetoric.fallbackTarget"),
              })
            : t("rhetoric.summaryLost", {
                target: target?.name ?? t("rhetoric.fallbackTarget"),
                player: player?.name ?? t("rhetoric.fallbackPlayer"),
              }),
          lastSpoken:
            res.playerLine && res.opponentLine
              ? { round: res.round, playerLine: res.playerLine, opponentLine: res.opponentLine }
              : null,
        };
        return {
          notice: summaryObj.summary,
          outcome: draft.pendingEvent ? null : summaryObj,
        };
      }

      return { notice: null, outcome: null };
    });
  };
  playCardRef.current = handlePlayCard;

  const spokenHistory: Array<{ round: number; playerLine: string; opponentLine: string }> =
    debate && Array.isArray(debate.spokenHistory)
      ? (debate.spokenHistory as Array<{ round: number; playerLine: string; opponentLine: string }>)
      : [];
  const latestSpoken = spokenHistory[spokenHistory.length - 1] ?? outcomeSummary?.lastSpoken ?? null;

  const temperamentSeals = target
    ? (() => {
        const seals: string[] = [];
        if (target.personality.greedy >= 60) seals.push("greedy");
        if (target.personality.righteous >= 60) seals.push("righteous");
        if (target.personality.cautious >= 60) seals.push("cautious");
        if (target.personality.hegemon >= 60) seals.push("proud");
        if (target.personality.kingly >= 60) seals.push("benevolent");
        return seals.length > 0 ? seals : ["cautious"];
      })()
    : [];

  const resolvedStakes = isBattleParley
    ? t("sim:parley.btn_label")
    : isReconcile
    ? t("sim:nemesis.btn_reconcile")
    : isCourtDebate
    ? debate?.topicKey && debate.topicKey !== "court_debate"
      ? debate.topicKey
      : t("rhetoric.courtDebateStakes")
    : debate?.stakes
    ? KNOWN_STAKES_KEYS.has(debate.stakes)
      ? t(`shared.debateStakes.${debate.stakes}`)
      : debate.stakes
    : "";

  const modalTitle = isBattleParley
    ? t("sim:parley.modal_banner")
    : isReconcile
    ? t("sim:nemesis.btn_reconcile")
    : isCourtDebate
    ? t("rhetoric.courtDebateTitle")
    : t("rhetoric.title");

  return (
    <div
      className="ir-modal-backdrop"
      style={overlayZIndex ? { zIndex: overlayZIndex } : undefined}
      role="dialog"
      aria-modal="true"
      data-testid="rhetoric-modal"
    >
      <div
        className="ir-woodblock-panel ir-modal-card"
        style={{ width: "min(860px, 95vw)", maxHeight: "90vh" }}
      >
        <div className="ir-modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <h2 className="ir-modal-title">{modalTitle}</h2>
            {debate ? (
              <span className="ir-badge" data-testid="rhetoric-round-badge">
                {t("rhetoric.roundBadge", { round: debate.round, maxRounds: debate.maxRounds })}
              </span>
            ) : (
              <span
                className="ir-badge"
                style={{
                  color: outcomeSummary?.won ? "#8de0b2" : "#ff9a88",
                  borderColor: outcomeSummary?.won ? "#6cc494" : "#e67363",
                }}
              >
                {outcomeSummary?.won ? t("rhetoric.wonBadge") : t("rhetoric.lostBadge")}
              </span>
            )}
            {resolvedStakes && (
              <span className="ir-badge">
                {t("rhetoric.stakesBadge", { stakes: resolvedStakes })}
              </span>
            )}
          </div>
          {debate && canForfeitDebate(state) ? (
            <button
              type="button"
              className="ir-ink-btn"
              style={
                confirmForfeit
                  ? { background: "#9e2822", borderColor: "#f2cf84", color: "#fff8eb" }
                  : undefined
              }
              onClick={() => {
                if (!confirmForfeit) {
                  playCue("wood_clack");
                  setConfirmForfeit(true);
                  return;
                }
                setConfirmForfeit(false);
                onMutateState((draft) => {
                  const res = forfeitDebate(draft);
                  playCue("alert");
                  return {
                    notice: res?.summary ?? null,
                    outcome: res,
                  };
                });
              }}
              data-testid={confirmForfeit ? "rhetoric-forfeit-confirm-btn" : "rhetoric-forfeit-btn"}
            >
              {confirmForfeit ? t("rhetoric.forfeitConfirm") : t("rhetoric.forfeitBtn")}
            </button>
          ) : !debate && outcomeSummary ? (
            <button
              type="button"
              className="ir-ink-btn"
              onClick={() => {
                playCue("wood_clack");
                onDismissSummary();
              }}
              data-testid="rhetoric-close-btn"
            >
              {t("rhetoric.closeBtn")}
            </button>
          ) : null}
        </div>

        <div
          className="ir-modal-body"
          style={{ display: "flex", flexDirection: "column", gap: 12 }}
        >
          {/* Dual-Portrait Classical Confrontation Stage */}
          <div className="ir-aged-card ir-rhetoric-stage">
            {player && (
              <div className="ir-rhetoric-portrait ir-rhetoric-portrait--player">
                <PortraitCanvas character={player} width={76} height={92} />
                <span style={{ fontSize: 11.5, fontWeight: 700, color: "#2D4C3E" }}>
                  {player.name}
                </span>
              </div>
            )}

            <div className="ir-rhetoric-info">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                <strong style={{ fontSize: 16 }}>
                  {target?.name ?? t("rhetoric.fallbackDebater")}
                  <span style={{ fontSize: 12, color: "#5B5146", marginLeft: 8 }}>
                    {t("rhetoric.opponentStats", {
                      rhetoric: target?.arts.rhetoric ?? 1,
                      intellect: target?.stats.intellect ?? 50,
                      affinity: target?.affinityToPlayer ?? 0,
                    })}
                  </span>
                </strong>
                <span style={{ fontSize: 12, fontWeight: 700, color: momentum >= 0 ? "#4B6D5B" : "#B8312A" }}>
                  {t("rhetoric.momentum", { value: momentum >= 0 ? `+${momentum}` : momentum })}
                </span>
              </div>

              {/* Diegetic Temperament Seals & 4-Stance Rhetoric Counter Cycle */}
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                <span
                  className="ir-badge"
                  style={{
                    borderColor: "rgba(45,76,62,0.5)",
                    color: "#2D4C3E",
                    background: "rgba(45,76,62,0.08)",
                    fontWeight: 700,
                  }}
                  data-testid="rhetoric-counter-ring"
                >
                  {t("rhetoric.theatre.counterCycleHint")}
                </span>
                {temperamentSeals.map((sealKey) => (
                  <span
                    key={sealKey}
                    className="ir-badge"
                    style={{ borderColor: "rgba(138, 90, 26, 0.55)", color: "#6e4612", background: "#f9efdb" }}
                  >
                    {t(`rhetoric.theatre.temperament.${sealKey}`)}
                  </span>
                ))}
              </div>

              {/* Discovered Leverage Tags */}
              {debate && (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }} data-testid="rhetoric-leverage-tags">
                  {debate.discoveredLeverage.map((lev) => (
                    <span
                      key={lev}
                      className="ir-badge"
                      style={{
                        backgroundColor: "#F6E7D7",
                        borderColor: "#B8312A",
                        color: "#8F221D",
                        fontWeight: 700,
                      }}
                      data-testid={`leverage-tag-${lev}`}
                    >
                      {KNOWN_LEVERAGE_KEYS.has(lev)
                        ? t("rhetoric.leverageBadge", { label: t(`shared.leverage.${lev}`) })
                        : lev}
                    </span>
                  ))}
                </div>
              )}

              {/* Dual Composure Gauges (Target & Player) */}
              <div style={{ marginTop: 2, display: "grid", gridTemplateColumns: debate ? "1fr 1fr" : "1fr", gap: 10 }}>
                <div>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 3 }}>
                    <span>{t("rhetoric.composureLabel")}</span>
                    <strong data-testid="rhetoric-composure-value">
                      {composure} / {maxComposure}
                    </strong>
                  </div>
                  <div
                    className={composureHitFlash ? "ir-composure-track ir-composure-track--hit" : "ir-composure-track"}
                    style={{
                      width: "100%",
                      height: 12,
                      backgroundColor: "#D8CBB4",
                      border: "1.5px solid #2B251F",
                    }}
                  >
                    <div
                      style={{
                        width: `${composurePct}%`,
                        height: "100%",
                        background:
                          composurePct > 50
                            ? "linear-gradient(90deg, #2E5B88, #4B6D5B)"
                            : "linear-gradient(90deg, #B8312A, #C49A3E)",
                        transition: "width 0.25s ease",
                      }}
                    />
                  </div>
                </div>
                {debate && (
                  <div>
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 3 }}>
                      <span>{t("rhetoric.playerComposureLabel")}</span>
                      <strong data-testid="rhetoric-player-composure-value">
                        {playerComposure} / {maxPlayerComposure}
                      </strong>
                    </div>
                    <div
                      style={{
                        width: "100%",
                        height: 12,
                        backgroundColor: "#D8CBB4",
                        border: "1.5px solid #2B251F",
                      }}
                    >
                      <div
                        style={{
                          width: `${playerComposurePct}%`,
                          height: "100%",
                          background:
                            playerComposurePct > 45
                              ? "linear-gradient(90deg, #3D7A5A, #6EB48E)"
                              : "linear-gradient(90deg, #9E2822, #D95B43)",
                          transition: "width 0.25s ease",
                        }}
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>

            {target && (
              <div className="ir-rhetoric-portrait ir-rhetoric-portrait--target">
                <PortraitCanvas
                  character={target}
                  width={76}
                  height={92}
                  accentTint={
                    sharesPortraitArt(player, target)
                      ? getPortraitCollisionTint(target.id)
                      : null
                  }
                />
                <span style={{ fontSize: 11.5, fontWeight: 700, color: "#8F221D" }}>
                  {target.name}
                </span>
              </div>
            )}
          </div>

          {/* Live Classical Spoken Repartee Exchange */}
          {latestSpoken && (
            <div
              className="ir-aged-card"
              style={{
                padding: "9px 12px",
                background: "linear-gradient(180deg, #fcf6e8 0%, #f0e3c8 100%)",
                display: "flex",
                flexDirection: "column",
                gap: 6,
                fontSize: 12.5,
                lineHeight: 1.55,
              }}
              data-testid="rhetoric-spoken-exchange"
            >
              <div>
                <strong style={{ color: "#2D4C3E" }}>
                  {t("rhetoric.theatre.playerSpeaks", { name: player?.name ?? "" })}
                </strong>{" "}
                <span>{latestSpoken.playerLine}</span>
              </div>
              <div style={{ borderTop: "1px dashed rgba(43,37,31,0.18)", paddingTop: 5 }}>
                <strong style={{ color: "#8F221D" }}>
                  {t("rhetoric.theatre.opponentSpeaks", { name: target?.name ?? "" })}
                </strong>{" "}
                <span>{latestSpoken.opponentLine}</span>
              </div>
            </div>
          )}

          {/* 4 Playable Card Types */}
          {debate ? (
            <div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 6, marginBottom: 6 }}>
                <span style={{ fontSize: 13, fontWeight: 700 }}>
                  {t("rhetoric.chooseCardPrompt", { rhetoric: player?.arts.rhetoric ?? 1 })}
                </span>
                <span style={{ fontSize: 11.5, color: "#5B5146" }}>
                  {t("rhetoric.winRuleHint")}
                </span>
              </div>
              <div className="ir-rhetoric-cards-grid">
                {CARD_TYPES.map((cardType, idx) => {
                  const countInHand = debate.hand.filter((c) => c === cardType).length;
                  const preview = previewDebateCard(state, cardType);
                  const isMatch =
                    preview?.matched ??
                    (target !== undefined &&
                      doesCardMatchTarget(cardType, debate.discoveredLeverage, target));
                  const playable = countInHand > 0 || debate.hand.length === 0;
                  const highlightMatch = isMatch && playable;
                  const matchReasonLabel = preview?.matchedLeverage
                    ? t("rhetoric.matchLeverageReason", {
                        leverage: t(`shared.leverage.${preview.matchedLeverage}`),
                        mult: preview.multiplier.toFixed(1),
                      })
                    : preview?.hasScarFearBoost
                    ? t("rhetoric.matchScarReason", { mult: preview.multiplier.toFixed(1) })
                    : t("rhetoric.matchTraitReason", {
                        mult: (preview?.multiplier ?? 2).toFixed(1),
                      });

                  return (
                    <button
                      key={cardType}
                      type="button"
                      className="ir-plaque-btn"
                      style={{
                        flexDirection: "column",
                        alignItems: "flex-start",
                        padding: "10px 12px",
                        whiteSpace: "normal",
                        textAlign: "left",
                        gap: 4,
                        borderColor: highlightMatch ? "#f2cf84" : undefined,
                        boxShadow: highlightMatch
                          ? "0 0 0 1.5px rgba(242,207,132,0.85), 0 6px 16px rgba(184,49,42,0.42)"
                          : undefined,
                        background: highlightMatch
                          ? "linear-gradient(180deg, rgba(138,40,32,0.94) 0%, rgba(74,24,20,0.96) 100%)"
                          : undefined,
                      }}
                      disabled={!playable}
                      onClick={() => handlePlayCard(cardType)}
                      data-testid={`debate-card-${cardType}`}
                    >
                      <div style={{ display: "flex", width: "100%", justifyContent: "space-between", alignItems: "center", gap: 4 }}>
                        <strong style={{ fontSize: 16 }}>
                          <span className="ir-kbd-hint" style={{ fontSize: 11, opacity: 0.8, marginRight: 4 }}>[{idx + 1}]</span>
                          {t(`rhetoric.cards.${cardType}.label`)}
                        </strong>
                        <span
                          className="ir-badge"
                          style={{
                            fontSize: 10.5,
                            color: playable ? "#f6dfaa" : "#c0b29e",
                            borderColor: playable ? "rgba(242,207,132,0.45)" : "rgba(180,165,140,0.25)",
                          }}
                        >
                          {playable
                            ? t("rhetoric.cardCountTag", { count: countInHand })
                            : t("rhetoric.cardDepletedTag")}
                        </span>
                      </div>
                      {highlightMatch && (
                        <div
                          style={{
                            fontSize: 11,
                            fontWeight: 800,
                            color: "#ffe49e",
                            background: "rgba(242,207,132,0.16)",
                            padding: "1px 6px",
                            borderRadius: 3,
                          }}
                        >
                          ★ {matchReasonLabel}
                        </div>
                      )}
                      {preview && playable && (
                        <div style={{ fontSize: 11, color: highlightMatch ? "#a6e6bf" : "#e5c39c", fontWeight: 600 }}>
                          {t("rhetoric.cardClashRange", {
                            dmg: preview.estDamage,
                            min: preview.minClashDamage,
                            max: preview.maxClashDamage,
                          })}
                        </div>
                      )}
                      {cardType === "bribe" && preview?.silverCost !== undefined && playable && (
                        <div
                          style={{
                            fontSize: 10.5,
                            fontWeight: 700,
                            color: preview.shortSilverPenalty ? "#ff9d8f" : "#f4cf7a",
                          }}
                          data-testid="debate-bribe-cost-tag"
                        >
                          {preview.shortSilverPenalty
                            ? t("rhetoric.cardBribeShortWarn", { cost: preview.silverCost })
                            : t("rhetoric.cardBribeCost", { cost: preview.silverCost })}
                        </div>
                      )}
                      <span style={{ fontSize: 12, opacity: 0.9 }}>
                        {t(`rhetoric.cards.${cardType}.subtitle`)}
                      </span>
                      <span style={{ fontSize: 11, opacity: 0.78 }}>
                        {t(`rhetoric.cards.${cardType}.hint`)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            outcomeSummary && (
              <div
                className={`ir-outcome-dispatch ${outcomeSummary.won ? "victory" : ""}`}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 14,
                  padding: "14px 16px",
                }}
                data-testid="rhetoric-outcome-banner"
              >
                <div style={{ display: "flex", alignItems: "center", gap: 14, flex: 1, minWidth: 220 }}>
                  <div
                    className={`ir-outcome-chop ${outcomeSummary.won ? "victory" : "defeat"}`}
                    style={{ width: 44, height: 44, fontSize: 20, flexShrink: 0 }}
                    aria-hidden="true"
                  >
                    {outcomeSummary.won ? t("rhetoric.sealWin") : t("rhetoric.sealLose")}
                  </div>
                  <div>
                    <strong
                      style={{
                        fontSize: 15.5,
                        color: outcomeSummary.won ? "#2D4C3E" : "#8F221D",
                        display: "block",
                        lineHeight: 1.5,
                      }}
                    >
                      {outcomeSummary.summary}
                    </strong>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 6 }}>
                      <span
                        className="ir-badge"
                        style={{
                          color: outcomeSummary.won ? "#2D4C3E" : "#8F221D",
                          borderColor: outcomeSummary.won
                            ? "rgba(75, 109, 91, 0.5)"
                            : "rgba(184, 49, 42, 0.5)",
                        }}
                      >
                        {t("rhetoric.affinityChange", {
                          delta:
                            outcomeSummary.affinityDelta >= 0
                              ? `+${outcomeSummary.affinityDelta}`
                              : outcomeSummary.affinityDelta,
                        })}
                      </span>
                      {isBattleParley && (
                        <span
                          className="ir-badge"
                          style={{
                            color: outcomeSummary.won ? "#2D4C3E" : "#8F221D",
                            borderColor: outcomeSummary.won
                              ? "rgba(75, 109, 91, 0.55)"
                              : "rgba(184, 49, 42, 0.55)",
                          }}
                          data-testid="rhetoric-parley-outcome-badge"
                        >
                          {t("sim:parley.modal_banner")}
                        </span>
                      )}
                      {isReconcile && (
                        <span
                          className="ir-badge"
                          style={{
                            color: outcomeSummary.won ? "#2D4C3E" : "#8F221D",
                            borderColor: outcomeSummary.won
                              ? "rgba(75, 109, 91, 0.55)"
                              : "rgba(184, 49, 42, 0.55)",
                          }}
                          data-testid="rhetoric-reconcile-outcome-badge"
                        >
                          {t("sim:nemesis.btn_reconcile")}
                        </span>
                      )}
                      {isCourtDebate && (
                        <span
                          className="ir-badge"
                          style={{
                            color: outcomeSummary.won ? "#2D4C3E" : "#8F221D",
                            borderColor: outcomeSummary.won
                              ? "rgba(75, 109, 91, 0.55)"
                              : "rgba(184, 49, 42, 0.55)",
                            fontWeight: 700,
                          }}
                          data-testid="rhetoric-court-outcome-badge"
                        >
                          {outcomeSummary.won
                            ? t("rhetoric.courtDebateApprovedBadge")
                            : t("rhetoric.courtDebateRejectedBadge")}
                        </span>
                      )}
                    </div>
                    {isReconcile && (
                      <div
                        style={{ fontSize: 12, marginTop: 6, color: "#5B5146", lineHeight: 1.5 }}
                        data-testid="rhetoric-reconcile-outcome-note"
                      >
                        {outcomeSummary.won
                          ? t("sim:nemesis.reconcile_win_log", {
                              name: target?.name ?? t("rhetoric.fallbackTarget"),
                            })
                          : t("sim:nemesis.reconcile_lose_log", {
                              name: target?.name ?? t("rhetoric.fallbackTarget"),
                            })}
                      </div>
                    )}
                    {isBattleParley && !outcomeSummary.won && (
                      <div
                        style={{ fontSize: 12, marginTop: 6, color: "#8F221D", lineHeight: 1.5 }}
                        data-testid="rhetoric-parley-lose-note"
                      >
                        {t("sim:parley.lose_log", {
                          target: target?.name ?? t("rhetoric.fallbackTarget"),
                          attacker: player?.name ?? t("rhetoric.fallbackPlayer"),
                        })}
                      </div>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  className="ir-seal-btn"
                  onClick={() => {
                    playCue("seal_stamp");
                    onDismissSummary();
                  }}
                  data-testid="rhetoric-finish-btn"
                >
                  {t("rhetoric.finishBtn")}
                </button>
              </div>
            )
          )}

          {/* Classical-Chinese Clash Log */}
          <div>
            <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 6 }}>
              {t("rhetoric.clashLogHeading")}
            </div>
            <div
              className="ir-aged-card"
              style={{
                padding: "10px 12px",
                maxHeight: 200,
                overflowY: "auto",
                display: "flex",
                flexDirection: "column",
                gap: 6,
                fontSize: 13,
                lineHeight: 1.6,
              }}
              data-testid="rhetoric-clash-log"
            >
              {logs
                .slice()
                .reverse()
                .map((line, idx) => (
                  <div
                    key={idx}
                    style={{
                      borderBottom:
                        idx < logs.length - 1 ? "1px dashed rgba(43,37,31,0.22)" : "none",
                      borderLeft: idx === 0 ? "3px solid #B8312A" : "none",
                      paddingLeft: idx === 0 ? 8 : 0,
                      paddingBottom: idx < logs.length - 1 ? 5 : 0,
                    }}
                  >
                    {line}
                  </div>
                ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
