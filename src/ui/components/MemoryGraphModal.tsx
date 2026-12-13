import React, { useMemo, useState } from "react";
import { playCue } from "../../audio/pentatonicSynth";
import {
  getIncomingEdges,
  getMemorySummaryForCharacter,
  getOutgoingEdges,
  isGratitudeEdge,
  isGrudgeEdge,
} from "../../sim/memoryGraph";
import type { MemoryEdge, MemoryEdgeType, WorldState } from "../../sim/types";
import { PortraitCanvas } from "./PortraitCanvas";

export interface MemoryGraphModalProps {
  state: WorldState;
  initialCharId?: string;
  onClose: () => void;
}

const EDGE_TYPE_CN: Record<MemoryEdgeType, string> = {
  saved_life: "救命之恩",
  mentored: "授艺知遇",
  generous_gift: "赠礼厚谊",
  betrayal: "背信弃义",
  conquered_home: "破城夺土",
  crippled: "废功断刃",
  slain_kin_or_master: "杀亲弑师",
};

const FALLBACK_NOTE_LABELS: Record<string, string> = {
  "memory.duel_spared": "比武败北蒙 {victor} 点到为止饶命",
  "memory.duel_crippled": "遭 {victor} 废功断刃之辱",
  "memory.blood_feud": "亲故 {detail} 遭其斩杀，誓报血仇",
  "memory.broken_arm_feud": "重创断臂之恨（{detail}）",
  "memory.prison_mentor": "身陷囹圄蒙 {detail} 传功指点",
  "memory.exiled_defeat": "败走流亡之恨（{detail}）",
  "memory.slain_in_battle": "阵前力战陨落（{victim}）",
  "memory.inherited_feud": "承继先主 {predecessor} 未了血仇",
  "memory.legacy_torch": "承继 {predecessor} 薪火衣钵",
  "memory.reinforce_ally": "途遇险境蒙袍泽驰援解围",
  "memory.intercept_raid": "半途遭截道劫镖结怨",
  "memory.generous_gift": "受赠 {gift}，铭感厚谊",
};

function formatMemoryNote(state: WorldState, edge: MemoryEdge): string {
  const rawTpl =
    state.narrativeTemplates[edge.noteKey] ??
    FALLBACK_NOTE_LABELS[edge.noteKey] ??
    EDGE_TYPE_CN[edge.type];

  const params: Record<string, string | number> = {
    ...(edge.params ?? {}),
  };
  if (params.detail === undefined) {
    params.detail =
      state.characters[edge.toCharId]?.name ??
      state.characters[edge.fromCharId]?.name ??
      "江湖旧事";
  }
  return rawTpl.replace(/\{([a-zA-Z0-9_]+)\}/g, (full, k: string) => {
    const v = params[k];
    return v !== undefined ? String(v) : full;
  });
}

export const MemoryGraphModal: React.FC<MemoryGraphModalProps> = ({
  state,
  initialCharId,
  onClose,
}) => {
  const [selectedCharId, setSelectedCharId] = useState<string>(
    initialCharId && state.characters[initialCharId] ? initialCharId : state.playerCharId
  );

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
    >
      <div className="ir-woodblock-panel ir-modal-card" style={{ width: "min(960px, 96vw)" }}>
        <div className="ir-modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <h2 className="ir-modal-title">江湖恩怨图谱 · 因果簿</h2>
            <span className="ir-badge">全图谱 {state.memoryGraph.length} 桩羁绊</span>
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
            关闭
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
                    察看人物：
                  </label>
                  <select
                    id="memory-char-select"
                    className="ir-select"
                    value={targetId}
                    onChange={(e) => {
                      playCue("wood_clack");
                      setSelectedCharId(e.target.value);
                    }}
                    data-testid="memory-char-select"
                  >
                    {inspectableChars.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                        {c.id === state.playerCharId ? "（主角）" : ""}
                        {!c.alive ? "（已故）" : ""}
                      </option>
                    ))}
                  </select>
                </div>
                {targetChar && (
                  <div style={{ fontSize: 12, color: "#5B5146", marginTop: 4 }}>
                    {state.tracks[targetChar.track]?.name} ·{" "}
                    {targetChar.orgId ? state.organizations[targetChar.orgId]?.name : "散人"} · 声望{" "}
                    {targetChar.fame} · 恶名 {targetChar.infamy}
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
                  恩义羁绊：{summary.gratitudesCount} 桩
                </div>
                <div style={{ fontSize: 11, color: "#4E463D" }}>
                  总情分权重 {summary.totalGratitudeWeight}
                </div>
              </div>
              <div
                className="ir-woodblock-panel"
                style={{ padding: "6px 12px", borderColor: "#B8312A" }}
                data-testid="memory-grudge-summary"
              >
                <div style={{ color: "#B8312A", fontWeight: 700 }}>
                  血海深仇：{summary.grudgesCount} 桩
                </div>
                <div style={{ fontSize: 11, color: "#4E463D" }}>
                  总怨恨权重 {summary.totalGrudgeWeight}
                </div>
              </div>
            </div>
          </div>

          {/* Two-Column Split: 恩义羁绊 vs 血海深仇 */}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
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
                恩义羁绊（saved_life / mentored / generous_gift）
              </h3>
              {gratitudeEntries.length === 0 ? (
                <div style={{ fontSize: 12, color: "#5B5146", padding: 8 }}>
                  暂未录得深厚恩义羁绊。可藉救危驰援、师门传艺或赠礼结交积攒善缘。
                </div>
              ) : (
                gratitudeEntries.map(({ edge, direction }) => {
                  const otherId = direction === "outgoing" ? edge.toCharId : edge.fromCharId;
                  const other = state.characters[otherId];
                  const relationDesc =
                    direction === "incoming"
                      ? `${other?.name ?? otherId} 铭记 ${targetChar?.name ?? "此人"} 之恩`
                      : `${targetChar?.name ?? "此人"} 感念 ${other?.name ?? otherId} 之恩`;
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
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <strong>{relationDesc}</strong>
                        <span className="ir-badge" style={{ color: "#4B6D5B", borderColor: "#4B6D5B" }}>
                          {EDGE_TYPE_CN[edge.type]} · 权重 {edge.weight}
                        </span>
                      </div>
                      <div style={{ color: "#4E463D", marginTop: 3 }}>{formatMemoryNote(state, edge)}</div>
                      <div style={{ fontSize: 11, color: "#7A6F62", marginTop: 2 }}>
                        记于 {edge.createdYear}年{edge.createdMonth}月{edge.createdDay}日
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
                血海深仇（betrayal / conquered_home / crippled / slain_kin_or_master）
              </h3>
              {grudgeEntries.length === 0 ? (
                <div style={{ fontSize: 12, color: "#5B5146", padding: 8 }}>
                  尚无未了血海深仇。然江湖路险，败战废功或斩杀名宿皆将引来同门寻仇。
                </div>
              ) : (
                grudgeEntries.map(({ edge, direction }) => {
                  const otherId = direction === "outgoing" ? edge.toCharId : edge.fromCharId;
                  const other = state.characters[otherId];
                  const relationDesc =
                    direction === "incoming"
                      ? `${other?.name ?? otherId} 仇恨 ${targetChar?.name ?? "此人"}`
                      : `${targetChar?.name ?? "此人"} 仇视 ${other?.name ?? otherId}`;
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
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <strong>{relationDesc}</strong>
                        <span className="ir-badge" style={{ color: "#B8312A", borderColor: "#B8312A" }}>
                          {EDGE_TYPE_CN[edge.type]} · 仇重 {edge.weight}
                        </span>
                      </div>
                      <div style={{ color: "#4E463D", marginTop: 3 }}>{formatMemoryNote(state, edge)}</div>
                      <div style={{ fontSize: 11, color: "#7A6F62", marginTop: 2 }}>
                        记于 {edge.createdYear}年{edge.createdMonth}月{edge.createdDay}日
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
