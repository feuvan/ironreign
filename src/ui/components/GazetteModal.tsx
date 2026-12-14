import React, { useMemo, useState } from "react";
import { playCue } from "../../audio/pentatonicSynth";
import { useTranslation } from "../../i18n";
import type { GazetteEntry, WorldState } from "../../sim/types";

export interface GazetteModalProps {
  state: WorldState;
  onLocateOnMap?: (locationId: string) => void;
  onClose: () => void;
}

const CATEGORY_KEYS: Array<"all" | GazetteEntry["category"]> = [
  "all",
  "war",
  "jianghu",
  "economy",
  "politics",
  "disaster",
  "rumor",
];

export const GazetteModal: React.FC<GazetteModalProps> = ({
  state,
  onLocateOnMap,
  onClose,
}) => {
  const { t } = useTranslation("city");
  const [filter, setFilter] = useState<"all" | GazetteEntry["category"]>("all");

  const entries = useMemo(() => {
    const rev = state.gazette.slice().reverse();
    if (filter === "all") return rev;
    return rev.filter((e) => e.category === filter);
  }, [state.gazette, filter]);

  return (
    <div
      className="ir-modal-backdrop"
      role="dialog"
      aria-modal="true"
      data-testid="gazette-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          playCue("wood_clack");
          onClose();
        }
      }}
    >
      <div className="ir-woodblock-panel ir-modal-card">
        <div className="ir-modal-header">
          <h2 className="ir-modal-title">{t("gazette.title")}</h2>
          <button
            type="button"
            className="ir-ink-btn"
            onClick={() => {
              playCue("wood_clack");
              onClose();
            }}
            data-testid="gazette-close-btn"
          >
            {t("gazette.closeBtn")}
          </button>
        </div>

        <div className="ir-modal-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {CATEGORY_KEYS.map((cat) => (
              <button
                key={cat}
                type="button"
                className={`ir-ink-btn ${filter === cat ? "active" : ""}`}
                onClick={() => {
                  playCue("wood_clack");
                  setFilter(cat);
                }}
              >
                {t(`gazette.categories.${cat}`)}
              </button>
            ))}
          </div>

          {entries.length === 0 ? (
            <div className="ir-empty-scroll">
              <div
                style={{
                  width: 34,
                  height: 2,
                  background: "linear-gradient(90deg, transparent, #b8312a, transparent)",
                }}
              />
              <div>{t("gazette.empty")}</div>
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
                          {t(`gazette.categories.${entry.category}`)}
                        </span>
                        {locName && entry.locationId && onLocateOnMap ? (
                          <button
                            type="button"
                            className="ir-ink-btn"
                            style={{ padding: "1px 7px", fontSize: 11.5 }}
                            onClick={() => {
                              playCue("wood_clack");
                              onLocateOnMap(entry.locationId!);
                            }}
                          >
                            ⌖ {locName}
                          </button>
                        ) : locName ? (
                          t("gazette.locationPrefix", { location: locName })
                        ) : (
                          t("gazette.realmWide")
                        )}
                      </span>
                      <span>
                        {t("shared.dateYMD", {
                          year: entry.year,
                          month: entry.month,
                          day: entry.day,
                        })}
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
