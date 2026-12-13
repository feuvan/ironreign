import React, { useMemo, useState } from "react";
import { playCue } from "../../audio/pentatonicSynth";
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

const RELATION_LABEL_CN: Record<"sworn_sibling" | "heir" | "disciple", string> = {
  sworn_sibling: "结义手足",
  heir: "嫡脉嗣子",
  disciple: "衣钵弟子",
};

export const InheritanceModal: React.FC<InheritanceModalProps> = ({
  state,
  onMutateState,
}) => {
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
        playCue("war_drum");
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
      className="ir-modal-backdrop"
      role="dialog"
      aria-modal="true"
      data-testid="inheritance-modal"
      style={{ zIndex: 70 }}
    >
      <div className="ir-woodblock-panel ir-modal-card" style={{ width: "min(940px, 96vw)" }}>
        <div className="ir-modal-header">
          <h2 className="ir-modal-title">薪火衣钵传承 · 遗志永续</h2>
          <span className="ir-badge" style={{ color: "#8F221D", borderColor: "#B8312A" }}>
            {state.year}年{state.month}月{state.day}日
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
                <span className="ir-badge">故去先主</span>
                {deceased && (
                  <span style={{ color: "#5B5146" }}>
                    享年 {deceased.age} 岁 ·{" "}
                    {state.tracks[deceased.track]?.name ?? deceased.track} ·{" "}
                    {deceased.orgId ? state.organizations[deceased.orgId]?.name : "江湖散人"}
                  </span>
                )}
              </div>
              <div style={{ color: "#4E463D", marginTop: 4 }}>
                {deceased?.bio ?? "斯人已逝，生平所学秘籍、奇珍重宝与江湖血仇尽待后人承接。"}
              </div>
              <div style={{ marginTop: 6, display: "flex", gap: 10, flexWrap: "wrap", fontSize: 12 }}>
                <span>传世银两：约 {selectedCand?.inheritedWealth ?? 0} 两</span>
                <span>遗留宝物：{selectedCand?.inheritedItems.length ?? 0} 件</span>
                <span>秘籍招式：{selectedCand?.inheritedCards.length ?? 0} 门</span>
                <span style={{ color: "#B8312A", fontWeight: 700 }}>
                  待续血海深仇：{deceasedGrudges.length} 桩
                </span>
              </div>
            </div>
          </div>

          {/* Candidate Selection List */}
          <div>
            <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 8 }}>
              择定继位传人（结义 / 嗣子 / 弟子）：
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
                      playCue("wood_clack");
                      setSelectedCharId(cand.charId);
                    }}
                    data-testid={`inheritance-candidate-${cand.charId}`}
                  >
                    {char && <PortraitCanvas character={char} width={64} height={78} />}
                    <div style={{ flex: 1, fontSize: 12, lineHeight: 1.45 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <strong style={{ fontSize: 14 }}>{cand.name}</strong>
                        <span className="ir-badge" style={{ color: "#8F221D", borderColor: "#B8312A" }}>
                          {RELATION_LABEL_CN[cand.relation]}
                        </span>
                      </div>
                      {char && (
                        <>
                          <div style={{ color: "#5B5146", marginTop: 2 }}>
                            {char.age}岁 · {state.locations[char.locationId]?.name ?? char.locationId}
                          </div>
                          <div>
                            武{char.stats.martial} 统{char.stats.command} 智{char.stats.intellect} 政
                            {char.stats.politics}
                          </div>
                          <div style={{ color: "#2E5B88" }}>
                            {state.tracks[char.track]?.name} · 交情 {char.affinityToPlayer}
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
                承继明细 — {selectedCand.name}（{RELATION_LABEL_CN[selectedCand.relation]}）
              </div>
              {selectedChar && <div style={{ color: "#4E463D", marginBottom: 6 }}>{selectedChar.bio}</div>}
              <div>
                • 遗财拨付：<strong>{selectedCand.inheritedWealth} 两</strong>（先主私产七成）
              </div>
              <div>
                • 传承器物：
                {selectedCand.inheritedItems.length > 0
                  ? selectedCand.inheritedItems.map((id) => state.items[id]?.name ?? id).join("、")
                  : "无随身重宝"}
              </div>
              <div>
                • 承袭招式：
                {selectedCand.inheritedCards.length > 0
                  ? selectedCand.inheritedCards
                      .map((id) => state.martialCards[id]?.name ?? id)
                      .join("、")
                  : "无"}
                {(deceased?.innerArts.length ?? 0) > 0 &&
                  ` · 内功心法：${deceased!.innerArts
                    .map((id) => state.innerArts[id]?.name ?? id)
                    .join("、")}`}
              </div>
              <div>
                • 铭记旧仇：
                {deceasedGrudges.length > 0
                  ? deceasedGrudges
                      .map((g) => `${state.characters[g.toCharId]?.name ?? g.toCharId}（仇重${g.weight}）`)
                      .join("、")
                  : "先主生前并无未了血仇"}
              </div>
            </div>
          )}

          <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
            <SealStampButton
              label="执印承续衣钵 · 再入九州"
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
