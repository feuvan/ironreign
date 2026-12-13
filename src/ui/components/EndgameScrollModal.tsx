import React, { useMemo, useState } from "react";
import { playCue } from "../../audio/pentatonicSynth";
import { platformBridge } from "../../platform/bridge";
import { generateBiographyScroll } from "../../sim/memoryGraph";
import { exportChronicleMarkdown } from "../../sim/saveLoad";
import type { TrackId, WorldState } from "../../sim/types";
import { PortraitCanvas } from "./PortraitCanvas";
import { SealStampButton } from "./SealStampButton";

export interface EndgameScrollModalProps {
  state: WorldState;
  onClose: () => void;
  onReturnTitle?: () => void;
}

const TRACK_LABEL_CN: Record<TrackId, string> = {
  court: "庙堂官军",
  sect: "武林门派",
  merchant: "天下商帮",
  outlaw: "绿林暗影",
};

const SEAL_TEXT_BY_TRACK: Record<TrackId, string> = {
  court: "受命定鼎",
  sect: "止戈剑圣",
  merchant: "九州金令",
  outlaw: "义旗翻天",
};

export const EndgameScrollModal: React.FC<EndgameScrollModalProps> = ({
  state,
  onClose,
  onReturnTitle,
}) => {
  const endgame = state.endgameResult;
  const [exportNotice, setExportNotice] = useState<string | null>(null);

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
        `## 生平列传长卷 · ${detailedBio.endingTitle}`,
        "",
        `- **传主**: ${detailedBio.championName}（${detailedBio.finalTitle}）`,
        `- **仕途脉络**: ${TRACK_LABEL_CN[detailedBio.careerTrack]}`,
        `- **纪年**: 第 ${detailedBio.startYear} 年 — 第 ${detailedBio.endYear} 年（享寿/历年 ${detailedBio.yearsLived} 岁）`,
        `- **战功**: 沙场大战 ${detailedBio.majorBattles} 阵 · 阵前武斗 ${detailedBio.duelsWon} 胜`,
        "",
        detailedBio.summaryText,
        "",
        "### 功业纪要",
        ...detailedBio.achievements.map((a) => `- ${a}`),
      ];
      const fullContent = `${baseMd}\n${extraLines.join("\n")}\n`;
      const defaultName = `ironreign-chronicle-${detailedBio.championName}.md`;
      const savedPath = await platformBridge.exportChronicle(defaultName, fullContent);
      playCue("seal_stamp");
      setExportNotice(`生平列传已导出：${savedPath}`);
    } catch (err) {
      playCue("alert");
      setExportNotice(`导出失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <div
      className="ir-modal-backdrop"
      role="dialog"
      aria-modal="true"
      data-testid="endgame-scroll-modal"
      style={{ zIndex: 80 }}
    >
      <div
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
              style={{ borderColor: "#B8312A", color: "#8F221D", fontWeight: 700 }}
            >
              九州史馆 · 生平列传长卷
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
            封卷暂退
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
            <div style={{ display: "flex", gap: 14, alignItems: "center", flex: 1, minWidth: 280 }}>
              {champion && <PortraitCanvas character={champion} width={96} height={116} />}
              <div style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <strong style={{ fontSize: 22 }}>{detailedBio.championName}</strong>
                  <span className="ir-badge" style={{ color: "#8F221D", borderColor: "#B8312A" }}>
                    {detailedBio.finalTitle}
                  </span>
                </div>
                <div style={{ color: "#4E463D" }}>
                  主脉：<strong>{TRACK_LABEL_CN[detailedBio.careerTrack]}</strong> · 历年：第{" "}
                  {detailedBio.startYear} 年至第 {detailedBio.endYear} 年（{detailedBio.yearsLived} 岁）
                </div>
                <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 4 }}>
                  <span className="ir-badge">大战 {detailedBio.majorBattles} 场</span>
                  <span className="ir-badge">单挑 {detailedBio.duelsWon} 胜</span>
                  <span className="ir-badge" style={{ color: "#4B6D5B" }}>
                    恩义 {detailedBio.gratitudesCount} 桩
                  </span>
                  <span className="ir-badge" style={{ color: "#B8312A" }}>
                    宿怨 {detailedBio.grudgesCount} 桩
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
              {SEAL_TEXT_BY_TRACK[detailedBio.careerTrack]}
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
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
            <section className="ir-aged-card" style={{ padding: 12 }}>
              <h3 style={{ margin: "0 0 8px 0", fontSize: 15, color: "#8F221D" }}>
                一生功业录
              </h3>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, lineHeight: 1.7 }}>
                {detailedBio.achievements.map((ach, idx) => (
                  <li key={idx}>{ach}</li>
                ))}
              </ul>
            </section>

            <section className="ir-aged-card" style={{ padding: 12 }}>
              <h3 style={{ margin: "0 0 8px 0", fontSize: 15, color: "#2E5B88" }}>
                生平恩怨故人 ({detailedBio.keyBonds.length})
              </h3>
              {detailedBio.keyBonds.length === 0 ? (
                <div style={{ fontSize: 13, color: "#5B5146" }}>
                  独行九州，不留牵绊。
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
                        <strong>{bond.name}</strong>（{bond.edgeType}）
                      </span>
                      <span
                        style={{
                          color: bond.relationKind === "gratitude" ? "#4B6D5B" : "#B8312A",
                          fontWeight: 700,
                        }}
                      >
                        {bond.relationKind === "gratitude" ? "恩义" : "宿怨"} · {bond.weight}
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
              label="导出列传长卷 (.md)"
              onClick={() => {
                void handleExportMarkdown();
              }}
              testId="endgame-export-btn"
            />
            <div style={{ display: "flex", gap: 8 }}>
              <button
                type="button"
                className="ir-plaque-btn"
                onClick={() => {
                  playCue("wood_clack");
                  onClose();
                }}
                data-testid="endgame-continue-btn"
              >
                留存九州沙盘继续游历
              </button>
              {onReturnTitle && (
                <button
                  type="button"
                  className="ir-ink-btn"
                  onClick={() => {
                    playCue("wood_clack");
                    onReturnTitle();
                  }}
                  data-testid="endgame-return-title-btn"
                >
                  返回题首
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
