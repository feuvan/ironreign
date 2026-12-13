import React, { useMemo, useState } from "react";
import { playCue } from "../../audio/pentatonicSynth";
import type { GazetteEntry, WorldState } from "../../sim/types";

export interface GazetteModalProps {
  state: WorldState;
  onClose: () => void;
}

const CATEGORY_LABELS: Record<"all" | GazetteEntry["category"], string> = {
  all: "全部邸报",
  war: "兵戈战报",
  jianghu: "江湖侠闻",
  economy: "商贸行情",
  politics: "庙堂朝政",
  disaster: "天象灾异",
  rumor: "民间风闻",
};

export const GazetteModal: React.FC<GazetteModalProps> = ({ state, onClose }) => {
  const [filter, setFilter] = useState<"all" | GazetteEntry["category"]>("all");

  const entries = useMemo(() => {
    const rev = state.gazette.slice().reverse();
    if (filter === "all") return rev;
    return rev.filter((e) => e.category === filter);
  }, [state.gazette, filter]);

  return (
    <div className="ir-modal-backdrop" role="dialog" aria-modal="true" data-testid="gazette-modal">
      <div className="ir-woodblock-panel ir-modal-card">
        <div className="ir-modal-header">
          <h2 className="ir-modal-title">九州邸报 · 天下风闻录</h2>
          <button
            type="button"
            className="ir-ink-btn"
            onClick={() => {
              playCue("wood_clack");
              onClose();
            }}
            data-testid="gazette-close-btn"
          >
            合卷退下
          </button>
        </div>

        <div className="ir-modal-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {(Object.keys(CATEGORY_LABELS) as Array<"all" | GazetteEntry["category"]>).map(
              (cat) => (
                <button
                  key={cat}
                  type="button"
                  className={`ir-ink-btn ${filter === cat ? "active" : ""}`}
                  onClick={() => {
                    playCue("wood_clack");
                    setFilter(cat);
                  }}
                >
                  {CATEGORY_LABELS[cat]}
                </button>
              )
            )}
          </div>

          {entries.length === 0 ? (
            <div className="ir-aged-card" style={{ padding: 20, textAlign: "center", color: "#5B5146" }}>
              暂未录得此类九州风闻，时日推移后月朔自会传檄四方。
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {entries.map((entry) => {
                const locName = entry.locationId
                  ? state.locations[entry.locationId]?.name
                  : undefined;
                return (
                  <div
                    key={entry.id}
                    className="ir-aged-card"
                    style={{
                      padding: "10px 14px",
                      display: "flex",
                      flexDirection: "column",
                      gap: 4,
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        fontSize: 12,
                        color: "#5B5146",
                      }}
                    >
                      <span>
                        <span className="ir-badge" style={{ marginRight: 6 }}>
                          {CATEGORY_LABELS[entry.category]}
                        </span>
                        {locName ? `涉地：${locName}` : "九州通传"}
                      </span>
                      <span>
                        {entry.year}年{entry.month}月{entry.day}日
                      </span>
                    </div>
                    <div style={{ fontSize: 14, lineHeight: 1.65 }}>{entry.text}</div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
