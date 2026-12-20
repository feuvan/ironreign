import React from "react";
import { playCue } from "../../../audio/pentatonicSynth";
import { useTranslation } from "../../../i18n";
import { defaultNarrativeProvider } from "../../../sim/narrative";
import { hasQuickRestedToday, restAtHome } from "../../../sim/timeEngine";
import type { Character, SimHooks, WorldState } from "../../../sim/types";
import { SealStampButton } from "../SealStampButton";
import type { CityMutateStateFn } from "./cityTypes";

export interface CityHomePanelProps {
  state: WorldState;
  simHooks: SimHooks;
  player: Character | undefined;
  homeHeadingLabel: string;
  onSetFeedbackMsg: (msg: string | null) => void;
  onMutateState: CityMutateStateFn;
  onOpenSaveLoad: () => void;
}

export const CityHomePanel: React.FC<CityHomePanelProps> = ({
  state,
  simHooks,
  player,
  homeHeadingLabel,
  onSetFeedbackMsg,
  onMutateState,
  onOpenSaveLoad,
}) => {
  const { t } = useTranslation(["city", "common", "sim", "combat"]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }} data-testid="hotspot-panel-home">
      <h3 style={{ margin: 0, fontSize: 16 }}>
        {t("cityScroll.home.heading", { label: homeHeadingLabel })}
      </h3>
      <div className="ir-aged-card" style={{ padding: 10, fontSize: 13, lineHeight: 1.65 }}>
        <div>
          {t("cityScroll.home.stamina", {
            health: player?.health ?? 0,
            maxHealth: player?.maxHealth ?? 100,
          })}
        </div>
        <div>
          {t("cityScroll.home.equipment", {
            weapon: player?.equippedWeaponId
              ? state.items[player.equippedWeaponId]?.name ?? t("cityScroll.home.noWeapon")
              : t("cityScroll.home.noWeapon"),
            armor: player?.equippedArmorId
              ? state.items[player.equippedArmorId]?.name ?? t("cityScroll.home.noArmor")
              : t("cityScroll.home.noArmor"),
            steed: player?.equippedSteedId
              ? state.items[player.equippedSteedId]?.name ?? t("cityScroll.home.noSteed")
              : t("cityScroll.home.noSteed"),
          })}
        </div>
        <div>
          {t("cityScroll.home.bag", {
            items:
              (player?.treasures ?? []).length > 0
                ? player!.treasures
                    .map((id) => state.items[id]?.name ?? id)
                    .join(t("shared.listSeparator"))
                : t("cityScroll.home.bagEmpty"),
          })}
        </div>
      </div>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <SealStampButton
          label={
            hasQuickRestedToday(state)
              ? t("cityScroll.home.restDeepBtn")
              : t("cityScroll.home.restQuickBtn")
          }
          onClick={() => {
            onMutateState((draft) => {
              const res = restAtHome(draft, simHooks, defaultNarrativeProvider);
              playCue("wood_clack");
              onSetFeedbackMsg(
                res.mode === "quick"
                  ? t("cityScroll.home.restQuickFeedback", {
                      healed: res.healed,
                      health: res.health,
                    })
                  : t("cityScroll.home.restFeedback", {
                      healed: res.healed,
                      health: res.health,
                    })
              );
              return null;
            });
          }}
          testId="home-rest-btn"
        />
        <button
          type="button"
          className="ir-plaque-btn"
          onClick={onOpenSaveLoad}
          data-testid="home-saveload-btn"
        >
          {t("cityScroll.home.saveLoadBtn")}
        </button>
      </div>
    </div>
  );
};
