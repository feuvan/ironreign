import React from "react";
import { playCue } from "../../../audio/pentatonicSynth";
import { useTranslation } from "../../../i18n";
import type { BattleOutcome, BattleState } from "../../../sim/battle";
import { resolveDaYinIdentity } from "../../../sim/dayinCanon";
import type { WorldState } from "../../../sim/types";

export interface BattleHeaderBarProps {
  state?: WorldState;
  battle: BattleState | null;
  outcomeSummary: BattleOutcome | null | undefined;
  locName: string;
  atkOrgName: string;
  defOrgName: string;
  isSummer: boolean;
  enemyCmdStatus: string;
  showGuide: boolean;
  onToggleGuide: () => void;
}

export const BattleHeaderBar: React.FC<BattleHeaderBarProps> = ({
  state,
  battle,
  outcomeSummary,
  locName,
  atkOrgName,
  defOrgName,
  isSummer,
  enemyCmdStatus,
  showGuide,
  onToggleGuide,
}) => {
  const { t } = useTranslation(["combat", "common", "city"]);
  const playerCommanderId =
    battle && state
      ? (battle.playerTeam === "attacker"
          ? battle.attackerCommanderId
          : battle.defenderCommanderId) ?? state.playerCharId
      : null;
  const commanderIdentity =
    state && playerCommanderId ? resolveDaYinIdentity(state, playerCommanderId) : null;

  return (
    <div className="ir-modal-header" style={{ flexWrap: "wrap", gap: 8 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <span
          className="ir-badge"
          style={{ borderColor: "#e67363", color: "#ffb2a6", fontWeight: 700 }}
        >
          {(battle?.isSiege ?? outcomeSummary?.isSiege)
            ? t("battleView.header.siegeBadge")
            : t("battleView.header.fieldBadge")}
        </span>
        <h2 className="ir-modal-title">
          {t("battleView.header.title", {
            location: locName,
            attacker: atkOrgName,
            defender: defOrgName,
          })}
        </h2>
        {battle && (
          <>
            <span className="ir-badge" data-testid="battle-turn-badge">
              {t("battleView.header.turnBadge", {
                turn: battle.turn,
                maxTurns: battle.maxTurns ?? 20,
              })}
            </span>
            <span
              className="ir-badge"
              style={{ borderColor: "#d99b56", color: "#f6cf92" }}
              data-testid="battle-wind-badge"
            >
              {t("battleView.header.windBadge", { wind: t(`shared.wind.${battle.windDir}`) })}
            </span>
            <span
              className="ir-badge"
              style={{ borderColor: "#c49a3e", color: "#f6df9e" }}
              data-testid="battle-sp-badge"
            >
              {t("battleView.header.spBadge", {
                sp: battle.stratagemPoints?.[battle.playerTeam] ?? 0,
              })}
            </span>
            {isSummer && (
              <span
                className="ir-badge"
                style={{ borderColor: "#6caae0", color: "#b6deff" }}
                data-testid="battle-summer-rain-badge"
              >
                {t("battleView.header.summerRainBadge")}
              </span>
            )}
            {commanderIdentity && commanderIdentity.tigerTallyMoraleBonus > 0 && (
              <span
                className="ir-attire-chip ir-attire-chip--purple"
                style={{ maxWidth: "100%", whiteSpace: "normal" }}
                title={commanderIdentity.fullPatent}
                data-testid="battle-tiger-tally-badge"
              >
                {t("common:canonBadge.tigerTallyAura", {
                  morale: commanderIdentity.tigerTallyMoraleBonus,
                })}
              </span>
            )}
          </>
        )}
      </div>

      {battle && (
        <div style={{ display: "flex", alignItems: "center", gap: 14, fontSize: 12, flexWrap: "wrap" }}>
          {/* Morale Gauges */}
          <div
            style={{ display: "flex", alignItems: "center", gap: 6 }}
            data-testid="battle-morale-gauges"
          >
            <span style={{ fontWeight: 700, color: "#82c6f4" }}>
              {t("battleView.header.attackerMorale", { morale: battle.attackerMorale })}
            </span>
            <div
              style={{
                width: 64,
                height: 8,
                border: "1px solid rgba(216,186,124,0.45)",
                backgroundColor: "rgba(255,245,225,0.16)",
              }}
            >
              <div
                style={{
                  width: `${Math.max(0, Math.min(100, battle.attackerMorale))}%`,
                  height: "100%",
                  backgroundColor: "#4ea3dc",
                }}
              />
            </div>
            <span style={{ fontWeight: 700, color: "#ff9282" }}>
              {t("battleView.header.defenderMorale", { morale: battle.defenderMorale })}
            </span>
            <div
              style={{
                width: 64,
                height: 8,
                border: "1px solid rgba(216,186,124,0.45)",
                backgroundColor: "rgba(255,245,225,0.16)",
              }}
            >
              <div
                style={{
                  width: `${Math.max(0, Math.min(100, battle.defenderMorale))}%`,
                  height: "100%",
                  backgroundColor: "#df4c3e",
                }}
              />
            </div>
          </div>

          {battle.isSiege && (
            <span className="ir-badge" data-testid="battle-gate-status">
              {battle.gateOpen
                ? t("battleView.header.gateOpen")
                : t("battleView.header.gateHp", { hp: battle.gateHp })}
            </span>
          )}

          <span className="ir-badge" data-testid="battle-commander-status">
            {t("battleView.header.enemyCommander", {
              status: t(`shared.commanderStatus.${enemyCmdStatus}`),
            })}
          </span>

          <button
            type="button"
            className={`ir-tactical-help-btn ${showGuide ? "active" : ""}`}
            onClick={() => {
              playCue("wood_clack");
              onToggleGuide();
            }}
            data-testid="battle-help-btn"
          >
            {t("battleView.guide.helpBtn")}
          </button>
        </div>
      )}
    </div>
  );
};
