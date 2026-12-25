import React, { useMemo, useState } from "react";
import { playCue } from "../../../audio/pentatonicSynth";
import { useTranslation } from "../../../i18n";
import { getBalanceConfig } from "../../../sim/balanceConfig";
import {
  EQUIPMENT_MASTERY_SLOTS,
  getEquipmentPreviewDelta,
  resolveEquipmentPrimaryStat,
} from "../../../sim/characterStats";
import { temperEquipmentSlot } from "../../../sim/economy";
import { clamp } from "../../../sim/formulas";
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
  const { t } = useTranslation(["city", "common", "sim", "combat", "map"]);
  const [smithFilter, setSmithFilter] = useState<"all" | "weapon" | "armor" | "steed">("all");
  const cfg = useMemo(() => getBalanceConfig(state), [state]);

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
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <h3 style={{ margin: 0, fontSize: 16 }}>{t("cityScroll.blacksmith.heading")}</h3>
          <button
            type="button"
            className="ir-ink-btn"
            style={{ padding: "1px 7px", fontSize: 11.5, fontWeight: 700 }}
            title={t("map:codex.tabs.equipment")}
            aria-label={t("map:codex.tabs.equipment")}
            onClick={() => {
              playCue("paper_unfurl");
              window.dispatchEvent(
                new CustomEvent("ironreign:open-codex", { detail: { tab: "equipment" } })
              );
            }}
            data-testid="blacksmith-codex-btn"
          >
            [?]
          </button>
        </div>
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

      {/* Masterwork Tempering (Equipped Weapon / Armor / Steed) */}
      {player && (
        <div
          className="ir-aged-card"
          style={{
            padding: "10px 12px",
            display: "flex",
            flexDirection: "column",
            gap: 8,
            borderColor: "rgba(184, 49, 42, 0.35)",
          }}
          data-testid="blacksmith-temper-section"
        >
          <strong style={{ fontSize: 13, color: "#8F221D" }}>
            {t("blacksmith.temperTitle")}
          </strong>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(min(220px, 100%), 1fr))",
              gap: 8,
            }}
          >
            {EQUIPMENT_MASTERY_SLOTS.map((slot) => {
              const equippedId =
                slot === "weapon"
                  ? player.equippedWeaponId
                  : slot === "armor"
                  ? player.equippedArmorId
                  : player.equippedSteedId;
              const item = equippedId ? state.items[equippedId] : undefined;
              const curStar = Math.round(
                clamp(player.equipmentMastery?.[slot] ?? 0, 0, 3)
              ) as 0 | 1 | 2 | 3;
              const nextStar = curStar < 3 ? ((curStar + 1) as 1 | 2 | 3) : null;
              const nextCost =
                nextStar !== null
                  ? (cfg.economy.sinks.temperCostByStar[nextStar - 1] ?? null)
                  : null;
              const curBonus =
                curStar >= 1
                  ? (cfg.economy.sinks.temperAttrBonusByStar[curStar - 1] ?? 0)
                  : 0;
              const nextBonus =
                nextStar !== null
                  ? (cfg.economy.sinks.temperAttrBonusByStar[nextStar - 1] ?? curBonus)
                  : null;
              const deltaBonus =
                nextBonus !== null ? Math.max(0, nextBonus - curBonus) : 0;
              const primaryStat = item ? resolveEquipmentPrimaryStat(item) : "martial";
              const statName = t(`common:stats.full.${primaryStat}`);
              const slotName =
                slot === "weapon"
                  ? t("cityScroll.blacksmith.filterWeapon")
                  : slot === "armor"
                  ? t("cityScroll.blacksmith.filterArmor")
                  : t("cityScroll.blacksmith.filterSteed");
              const canAffordTemper =
                nextCost !== null && player.wealth >= nextCost;

              return (
                <div
                  key={slot}
                  style={{
                    padding: "8px 10px",
                    borderRadius: 5,
                    background: "rgba(250, 243, 230, 0.72)",
                    border: "1px solid rgba(110, 88, 58, 0.3)",
                    display: "flex",
                    flexDirection: "column",
                    justifyContent: "space-between",
                    gap: 6,
                  }}
                  data-testid={`blacksmith-temper-card-${slot}`}
                >
                  <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 6,
                      }}
                    >
                      <strong style={{ fontSize: 12.5, color: "#1d1813" }}>
                        {slotName}: {item ? item.name : "—"}
                      </strong>
                      {item && curStar > 0 && (
                        <span
                          className="ir-badge"
                          style={{
                            color: "#8F221D",
                            borderColor: "#B8312A",
                            fontSize: 11,
                          }}
                        >
                          {t("blacksmith.temperStarBadge", {
                            star: curStar,
                            bonus: curBonus,
                            stat: statName,
                          })}
                        </span>
                      )}
                    </div>
                    {!item ? (
                      <span style={{ fontSize: 11.5, color: "#7A7066" }}>
                        {t("blacksmith.temperEmptySlot")}
                      </span>
                    ) : nextStar !== null && nextCost !== null ? (
                      <span style={{ fontSize: 11.5, color: "#5B5146" }}>
                        {t("blacksmith.temperCostHint", {
                          cost: nextCost,
                          stat: statName,
                          delta: deltaBonus,
                        })}
                      </span>
                    ) : (
                      <span
                        className="ir-badge"
                        style={{
                          alignSelf: "flex-start",
                          color: "#2D6A4F",
                          borderColor: "#4B6D5B",
                        }}
                      >
                        {t("blacksmith.temperMaxBadge")}
                      </span>
                    )}
                  </div>

                  {item && nextStar !== null && nextCost !== null && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                      <button
                        type="button"
                        className="ir-plaque-btn"
                        style={{ padding: "4px 8px", fontSize: 11.5 }}
                        disabled={!canAffordTemper}
                        onClick={() => {
                          onMutateState((draft) => {
                            const res = temperEquipmentSlot(
                              draft,
                              draft.playerCharId,
                              slot
                            );
                            playCue(res.ok ? "blade_clash" : "alert");
                            onSetFeedbackMsg(res.message ?? null);
                            return res.ok ? (res.message ?? null) : null;
                          });
                        }}
                        data-testid={`blacksmith-temper-${slot}`}
                      >
                        {t("blacksmith.temperBtn", {
                          star: nextStar,
                          cost: nextCost,
                        })}
                      </button>
                      {!canAffordTemper && (
                        <span style={{ fontSize: 11, color: "#B8312A", fontWeight: 600 }}>
                          {t("blacksmith.temperShortSilver", { cost: nextCost })}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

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
