import React, { useEffect, useRef } from "react";
import { playCue } from "../../audio/pentatonicSynth";
import { defaultNarrativeProvider } from "../../sim/narrative";
import {
  doesCardMatchTarget,
  playDebateCard,
  type DebateCardType,
  type DebateOutcomeResult,
} from "../../sim/rhetoric";
import type { SimHooks, WorldState } from "../../sim/types";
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

const LEVERAGE_BADGE_CN: Record<string, string> = {
  greed: "破绽 · 贪财逐利",
  old_favor: "破绽 · 念旧重情",
  rival_fear: "破绽 · 忌惮强敌",
  manual_lust: "破绽 · 痴迷秘籍",
};

const CARD_META: Array<{
  type: DebateCardType;
  label: string;
  subtitle: string;
  hint: string;
}> = [
  { type: "favor", label: "人情", subtitle: "叙旧动情", hint: "克「念旧重情」与旧好者" },
  { type: "bribe", label: "利诱", subtitle: "重金奇珍", hint: "克「贪财逐利 / 痴迷秘籍」" },
  { type: "intimidate", label: "威慑", subtitle: "兵威折冲", hint: "克「忌惮强敌」审慎之人" },
  { type: "righteous", label: "大义", subtitle: "正论压席", hint: "克「王道重义」且非贪鄙者" },
];

export const RhetoricModal: React.FC<RhetoricModalProps> = ({
  state,
  simHooks,
  outcomeSummary,
  onMutateState,
  onDismissSummary,
}) => {
  const debate = state.pendingDebate;
  const playCardRef = useRef<(card: DebateCardType) => void>(() => {});

  useEffect(() => {
    if (!debate) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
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
  }, [debate]);

  if (!debate && !outcomeSummary) return null;

  const targetId = debate?.targetCharId ?? outcomeSummary?.targetCharId ?? "";
  const target = state.characters[targetId];
  const player = state.characters[state.playerCharId];

  const composure = debate ? debate.composure : outcomeSummary?.finalComposure ?? 0;
  const maxComposure = debate ? debate.maxComposure : 100;
  const composurePct = Math.max(0, Math.min(100, Math.round((composure / Math.max(1, maxComposure)) * 100)));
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
        playCue("seal_stamp");
      } else {
        playCue("wood_clack");
      }

      if (res.finished) {
        const won = Boolean(res.won);
        if (!res.matched) {
          playCue(won ? "seal_stamp" : "alert");
        }
        const summaryObj: DebateOutcomeResult = {
          ok: true,
          won,
          targetCharId: targetId,
          finalComposure: res.remainingComposure,
          finalMomentum: res.playerMomentum,
          affinityDelta: won ? 18 : -6,
          logs: [...logs, res.logEntry, won ? "三合舌战告捷，言辞折服对方！" : "未能攻破对方心防，暂且收锋。"],
          summary: won
            ? `${player?.name ?? "己方"}三合舌战折服${target?.name ?? "对方"}，正论压席！`
            : `${target?.name ?? "对方"}言锋犀利寸步不让，${player?.name ?? "己方"}只得暂退另议。`,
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

  const personalityTags = target
    ? [
        { k: "王道", v: target.personality.kingly },
        { k: "霸道", v: target.personality.hegemon },
        { k: "重义", v: target.personality.righteous },
        { k: "贪财", v: target.personality.greedy },
        { k: "嗜武", v: target.personality.martial },
        { k: "谨慎", v: target.personality.cautious },
      ]
        .sort((a, b) => b.v - a.v)
        .slice(0, 4)
    : [];

  return (
    <div
      className="ir-modal-backdrop"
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
            <h2 className="ir-modal-title">
              三合舌战 · 纵横折冲
            </h2>
            {debate ? (
              <span className="ir-badge" data-testid="rhetoric-round-badge">
                第 {debate.round}/{debate.maxRounds} 合
              </span>
            ) : (
              <span
                className="ir-badge"
                style={{
                  color: outcomeSummary?.won ? "#8de0b2" : "#ff9a88",
                  borderColor: outcomeSummary?.won ? "#6cc494" : "#e67363",
                }}
              >
                {outcomeSummary?.won ? "舌战告捷" : "舌战惜败"}
              </span>
            )}
            {debate?.stakes && (
              <span className="ir-badge">所争：{debate.stakes}</span>
            )}
          </div>
          {!debate && outcomeSummary && (
            <button
              type="button"
              className="ir-ink-btn"
              onClick={() => {
                playCue("wood_clack");
                onDismissSummary();
              }}
              data-testid="rhetoric-close-btn"
            >
              封卷退席
            </button>
          )}
        </div>

        <div
          className="ir-modal-body"
          style={{ display: "flex", flexDirection: "column", gap: 12 }}
        >
          {/* Opponent Profile, Traits, Leverage & Composure Gauge */}
          <div
            className="ir-aged-card"
            style={{
              padding: "12px 14px",
              display: "flex",
              flexWrap: "wrap",
              gap: 14,
              alignItems: "center",
            }}
          >
            {target && <PortraitCanvas character={target} width={92} height={110} />}
            <div style={{ flex: 1, minWidth: 260, display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                <strong style={{ fontSize: 16 }}>
                  {target?.name ?? "对方辩士"}
                  <span style={{ fontSize: 12, color: "#5B5146", marginLeft: 8 }}>
                    纵横 {target?.arts.rhetoric ?? 1} 阶 · 智谋 {target?.stats.intellect ?? 50} · 交情{" "}
                    {target?.affinityToPlayer ?? 0}
                  </span>
                </strong>
                <span style={{ fontSize: 12, fontWeight: 700, color: momentum >= 0 ? "#4B6D5B" : "#B8312A" }}>
                  辩势净值：{momentum >= 0 ? `+${momentum}` : momentum}
                </span>
              </div>

              {/* Personality Traits */}
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {personalityTags.map((pt) => (
                  <span key={pt.k} className="ir-badge">
                    {pt.k} {pt.v}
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
                      {LEVERAGE_BADGE_CN[lev] ?? lev}
                    </span>
                  ))}
                </div>
              )}

              {/* Composure Gauge 0..100 */}
              <div style={{ marginTop: 2 }}>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 3 }}>
                  <span>对方心防定力</span>
                  <strong data-testid="rhetoric-composure-value">
                    {composure} / {maxComposure}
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
            </div>
          </div>

          {/* 4 Playable Card Types */}
          {debate ? (
            <div>
              <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 6 }}>
                择牌立论（己方纵横 {player?.arts.rhetoric ?? 1} 阶）：
              </div>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(4, minmax(130px, 1fr))",
                  gap: 10,
                }}
              >
                {CARD_META.map((cm, idx) => {
                  const countInHand = debate.hand.filter((c) => c === cm.type).length;
                  const isMatch =
                    target !== undefined &&
                    doesCardMatchTarget(cm.type, debate.discoveredLeverage, target);
                  const playable = countInHand > 0 || debate.hand.length === 0;
                  return (
                    <button
                      key={cm.type}
                      type="button"
                      className={`ir-plaque-btn ${isMatch ? "active" : ""}`}
                      style={{
                        flexDirection: "column",
                        alignItems: "flex-start",
                        padding: "10px 12px",
                        whiteSpace: "normal",
                        textAlign: "left",
                        gap: 4,
                      }}
                      disabled={!playable}
                      onClick={() => handlePlayCard(cm.type)}
                      data-testid={`debate-card-${cm.type}`}
                    >
                      <div style={{ display: "flex", width: "100%", justifyContent: "space-between", alignItems: "center" }}>
                        <strong style={{ fontSize: 16 }}>
                          <span style={{ fontSize: 11, opacity: 0.8, marginRight: 4 }}>[{idx + 1}]</span>
                          {cm.label}
                        </strong>
                        <span
                          style={{
                            fontSize: 11,
                            fontWeight: 700,
                            color: isMatch ? "#ffdf8c" : "inherit",
                            opacity: isMatch ? 1 : 0.85,
                          }}
                        >
                          {isMatch ? "★ 2.0×破防" : `余${countInHand}`}
                        </span>
                      </div>
                      <span style={{ fontSize: 12, opacity: 0.9 }}>{cm.subtitle}</span>
                      <span style={{ fontSize: 11, opacity: 0.78 }}>{cm.hint}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            outcomeSummary && (
              <div
                className="ir-aged-card"
                style={{
                  padding: "12px 14px",
                  borderColor: outcomeSummary.won ? "#4B6D5B" : "#B8312A",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 12,
                }}
                data-testid="rhetoric-outcome-banner"
              >
                <div>
                  <strong
                    style={{
                      fontSize: 15,
                      color: outcomeSummary.won ? "#2D4C3E" : "#8F221D",
                    }}
                  >
                    {outcomeSummary.summary}
                  </strong>
                  <div style={{ fontSize: 12, color: "#4E463D", marginTop: 4 }}>
                    交情变动：{outcomeSummary.affinityDelta >= 0 ? `+${outcomeSummary.affinityDelta}` : outcomeSummary.affinityDelta}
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
                  知悉退席
                </button>
              </div>
            )
          )}

          {/* Classical-Chinese Clash Log */}
          <div>
            <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 6 }}>舌战交锋实录</div>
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
              {logs.map((line, idx) => (
                <div
                  key={idx}
                  style={{
                    borderBottom:
                      idx < logs.length - 1 ? "1px dashed rgba(43,37,31,0.22)" : "none",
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
