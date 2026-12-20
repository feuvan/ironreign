import React, { useMemo, useState } from "react";
import { playCue } from "../../../audio/pentatonicSynth";
import { useTranslation } from "../../../i18n";
import { getEquipmentPreviewDelta } from "../../../sim/characterStats";
import { getBlacksmithItemPrice, visitBlacksmith } from "../../../sim/timeEngine";
import type { Character, Location, WorldState } from "../../../sim/types";
import type { CityMutateStateFn } from "./cityTypes";

export interface CityBlacksmithPanelProps {
  state: WorldState;
  location: Location;
  player: Character | undefined;
  onSetFeedbackMsg: (msg: string | null) => void;
  onMutateState: CityMutateStateFn;
}

export const CityBlacksmithPanel: React.FC<CityBlacksmithPanelProps> = ({
  state,
  location,
  player,
  onSetFeedbackMsg,
  onMutateState,
}) => {
  const { t } = useTranslation(["city", "common", "sim", "combat"]);
  const [smithFilter, setSmithFilter] = useState<"all" | "weapon" | "armor" | "steed">("all");

  const smithItems = useMemo(() => {
    return Object.values(state.items)
      .filter((it) => it.kind === "weapon" || it.kind === "armor" || it.kind === "steed")
      .sort((a, b) => a.tier - b.tier || a.basePrice - b.basePrice);
  }, [state.items]);

  return (
    <div
      style={{ display: "flex", flexDirection: "column", gap: 10 }}
      data-testid="hotspot-panel-blacksmith"
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 6,
        }}
      >
        <h3 style={{ margin: 0, fontSize: 16 }}>{t("cityScroll.blacksmith.heading")}</h3>
        <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
          {(
            [
              ["all", "filterAll"],
              ["weapon", "filterWeapon"],
              ["armor", "filterArmor"],
              ["steed", "filterSteed"],
            ] as const
          ).map(([kind, labelKey]) => (
            <button
              key={kind}
              type="button"
              className={`ir-ink-btn ${smithFilter === kind ? "active" : ""}`}
              style={{ padding: "2px 8px", fontSize: 11.5 }}
              onClick={() => {
                playCue("wood_clack");
                setSmithFilter(kind);
              }}
              data-testid={`blacksmith-filter-${kind}`}
            >
              {t(`cityScroll.blacksmith.${labelKey}`)}
            </button>
          ))}
        </div>
      </div>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(235px, 1fr))",
          gap: 10,
        }}
      >
        {smithItems
          .filter((it) => smithFilter === "all" || it.kind === smithFilter)
          .map((it) => {
            const owned = player?.treasures.includes(it.id) ?? false;
            const equipped =
              player?.equippedWeaponId === it.id ||
              player?.equippedArmorId === it.id ||
              player?.equippedSteedId === it.id;
            const smithQuote = getBlacksmithItemPrice(state, it.id, location.id);
            const displayPrice = smithQuote.price;
            const canAfford = (player?.wealth ?? 0) >= displayPrice;
            const shortDiff = Math.max(0, displayPrice - (player?.wealth ?? 0));
            const delta = player
              ? getEquipmentPreviewDelta(state, player, it.id)
              : { stats: {}, arts: {} };
            const deltaBadges: Array<{ label: string; positive: boolean }> = [];
            for (const [k, v] of Object.entries(delta.stats)) {
              if (typeof v === "number" && v !== 0) {
                deltaBadges.push({
                  label: `${t(`common:stats.full.${k}`)}${v > 0 ? `+${v}` : v}`,
                  positive: v > 0,
                });
              }
            }
            for (const [k, v] of Object.entries(delta.arts)) {
              if (typeof v === "number" && v !== 0) {
                deltaBadges.push({
                  label: `${t(`common:arts.${k}`)}${v > 0 ? `+${v}` : v}`,
                  positive: v > 0,
                });
              }
            }
            return (
              <div
                key={it.id}
                className="ir-aged-card"
                style={{
                  padding: "10px 12px",
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "space-between",
                  gap: 8,
                  borderColor: equipped ? "#B8312A" : "rgba(110,88,58,0.42)",
                  borderLeft: `4px solid ${
                    equipped ? "#B8312A" : owned ? "#4B6D5B" : "#8A6D44"
                  }`,
                }}
              >
                <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 6,
                    }}
                  >
                    <strong style={{ fontSize: 14, color: "#1d1813" }}>{it.name}</strong>
                    <span className="ir-badge">
                      {t("cityScroll.blacksmith.tierValue", { tier: it.tier })}
                    </span>
                  </div>
                  <div style={{ fontSize: 11.5, color: "#5B5146", lineHeight: 1.5 }}>
                    {it.description}
                  </div>
                  {deltaBadges.length > 0 && !equipped && (
                    <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                      {deltaBadges.map((b, i) => (
                        <span
                          key={i}
                          style={{
                            fontSize: 11,
                            fontWeight: 700,
                            padding: "1px 6px",
                            borderRadius: 3,
                            background: b.positive
                              ? "rgba(45,106,79,0.12)"
                              : "rgba(184,49,42,0.12)",
                            color: b.positive ? "#2D6A4F" : "#B8312A",
                          }}
                        >
                          {b.label}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    paddingTop: 6,
                    borderTop: "1px dashed rgba(43,37,31,0.18)",
                  }}
                >
                  <strong style={{ fontSize: 12.5, color: "#6E4E1E" }}>
                    {t("cityScroll.blacksmith.priceValue", { price: displayPrice })}
                  </strong>
                  {equipped ? (
                    <span className="ir-badge" style={{ color: "#B8312A", borderColor: "#B8312A" }}>
                      {t("cityScroll.blacksmith.equippedBadge")}
                    </span>
                  ) : owned ? (
                    <button
                      type="button"
                      className="ir-plaque-btn"
                      onClick={() => {
                        onMutateState((draft) => {
                          const res = visitBlacksmith(draft, "equip", it.id);
                          playCue(res.ok ? "blade_clash" : "alert");
                          onSetFeedbackMsg(res.message);
                          return null;
                        });
                      }}
                    >
                      {t("cityScroll.blacksmith.equipBtn")}
                    </button>
                  ) : !smithQuote.available ? (
                    <span
                      className="ir-badge"
                      style={{ color: "#8F221D", borderColor: "#B8312A" }}
                      title={smithQuote.reason}
                    >
                      {smithQuote.soldOut
                        ? t("cityScroll.blacksmith.soldOutBadge")
                        : t("cityScroll.blacksmith.cityOnlyBadge")}
                    </span>
                  ) : (
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 5,
                        flexWrap: "wrap",
                        justifyContent: "flex-end",
                      }}
                    >
                      {!canAfford && (
                        <span style={{ fontSize: 11, color: "#B8312A", fontWeight: 700 }}>
                          {t("cityScroll.blacksmith.shortSilver", { diff: shortDiff })}
                        </span>
                      )}
                      <button
                        type="button"
                        className="ir-plaque-btn"
                        style={{ padding: "3px 8px", fontSize: 11.5 }}
                        disabled={!canAfford}
                        onClick={() => {
                          onMutateState((draft) => {
                            const buyRes = visitBlacksmith(draft, "buy", it.id);
                            if (!buyRes.ok) {
                              playCue("alert");
                              onSetFeedbackMsg(buyRes.message);
                              return null;
                            }
                            const eqRes = visitBlacksmith(draft, "equip", it.id);
                            playCue("blade_clash");
                            onSetFeedbackMsg(eqRes.ok ? eqRes.message : buyRes.message);
                            return null;
                          });
                        }}
                        data-testid={`blacksmith-buy-equip-${it.id}`}
                      >
                        {t("cityScroll.blacksmith.buyAndEquipBtn")}
                      </button>
                      <button
                        type="button"
                        className="ir-ink-btn"
                        style={{ padding: "3px 7px", fontSize: 11.5 }}
                        disabled={!canAfford}
                        onClick={() => {
                          onMutateState((draft) => {
                            const res = visitBlacksmith(draft, "buy", it.id);
                            playCue(res.ok ? "abacus" : "alert");
                            onSetFeedbackMsg(res.message);
                            return null;
                          });
                        }}
                      >
                        {t("cityScroll.blacksmith.buyBtn")}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
      </div>
    </div>
  );
};
