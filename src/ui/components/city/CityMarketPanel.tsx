import React, { useMemo } from "react";
import { playCue } from "../../../audio/pentatonicSynth";
import { useTranslation } from "../../../i18n";
import {
  buyMarketItem,
  getEffectiveMarketSpotBuyPrice,
  sellMarketItem,
} from "../../../sim/timeEngine";
import type { Character, Location, WorldState } from "../../../sim/types";
import { SealStampButton } from "../SealStampButton";
import type { CityMutateStateFn } from "./cityTypes";

export interface CityMarketPanelProps {
  state: WorldState;
  location: Location;
  player: Character | undefined;
  onSetFeedbackMsg: (msg: string | null) => void;
  onMutateState: CityMutateStateFn;
  onOpenMarketModal: (tab?: "trade" | "domestic") => void;
}

export const CityMarketPanel: React.FC<CityMarketPanelProps> = ({
  state,
  location,
  player,
  onSetFeedbackMsg,
  onMutateState,
  onOpenMarketModal,
}) => {
  const { t } = useTranslation(["city", "common", "sim", "combat"]);

  const marketEntries = useMemo(() => {
    return Object.keys(location.marketPrices)
      .map((itemId) => ({
        itemId,
        def: state.items[itemId],
        price: location.marketPrices[itemId] ?? 50,
        stock: location.marketStock[itemId] ?? 0,
      }))
      .sort((a, b) => (a.def?.name ?? a.itemId).localeCompare(b.def?.name ?? b.itemId));
  }, [location.marketPrices, location.marketStock, state.items]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }} data-testid="hotspot-panel-market">
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 8,
        }}
      >
        <h3 style={{ margin: 0, fontSize: 16 }}>{t("cityScroll.market.heading")}</h3>
        <SealStampButton
          label={t("cityScroll.market.openModalBtn")}
          onClick={() => onOpenMarketModal("trade")}
          testId="market-open-modal-btn"
        />
      </div>
      <div className="ir-table-scroll">
        <table className="ir-table">
          <thead>
            <tr>
              <th>{t("cityScroll.market.colItem")}</th>
              <th>{t("cityScroll.market.colPrice")}</th>
              <th>{t("cityScroll.market.colStock")}</th>
              <th>{t("cityScroll.market.colOwned")}</th>
              <th>{t("cityScroll.market.colActions")}</th>
            </tr>
          </thead>
          <tbody>
            {marketEntries.map((row) => {
              const ownedCount = (player?.treasures ?? []).filter(
                (tid) => tid === row.itemId
              ).length;
              const effectiveBuyPrice = getEffectiveMarketSpotBuyPrice(
                state,
                row.itemId,
                location.id,
                player?.id ?? state.playerCharId
              );
              return (
                <tr key={row.itemId}>
                  <td>{row.def?.name ?? row.itemId}</td>
                  <td>{effectiveBuyPrice}</td>
                  <td>{row.stock}</td>
                  <td>{ownedCount}</td>
                  <td style={{ display: "flex", gap: 6 }}>
                    <button
                      type="button"
                      className="ir-ink-btn"
                      disabled={row.stock < 1 || (player?.wealth ?? 0) < effectiveBuyPrice}
                      onClick={() => {
                        onMutateState((draft) => {
                          const res = buyMarketItem(draft, row.itemId, 1);
                          playCue(res.ok ? "abacus" : "alert");
                          onSetFeedbackMsg(res.message);
                          return null;
                        });
                      }}
                      data-testid={`market-buy-${row.itemId}`}
                    >
                      {t("cityScroll.market.buyBtn")}
                    </button>
                    <button
                      type="button"
                      className="ir-ink-btn"
                      disabled={ownedCount < 1}
                      onClick={() => {
                        onMutateState((draft) => {
                          const res = sellMarketItem(draft, row.itemId, 1);
                          playCue(res.ok ? "abacus" : "alert");
                          onSetFeedbackMsg(res.message);
                          return null;
                        });
                      }}
                      data-testid={`market-sell-${row.itemId}`}
                    >
                      {t("cityScroll.market.sellBtn")}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
