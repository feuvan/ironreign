import React from "react";
import { playCue } from "../../../audio/pentatonicSynth";
import { useTranslation } from "../../../i18n";
import {
  canRetreatBattle,
  type BattlePrediction,
  type BattleState,
  type BattleUnit,
} from "../../../sim/battle";
import {
  ALL_BATTLE_FORMATIONS,
  FORMATION_SWITCH_SP_COST,
  FORMATION_UNLOCK_TACTICS,
  getFormationCounterTag,
  getUnlockedFormations,
  PARLEY_SP_COST,
} from "../../../sim/battleTactics";
import type {
  BattleFormationCounterTag,
  BattleFormationId,
  WorldState,
} from "../../../sim/types";
import { SealStampButton } from "../SealStampButton";
import {
  DUEL_CUTIN_SP_COST,
  FIRE_ATTACK_SP_COST,
  OPEN_GATE_SP_COST,
  type BattleActionMode,
  type BattleForecastData,
} from "./battleTypes";

export interface BattleCommandToolbarProps {
  state: WorldState;
  battle: BattleState;
  activeUnit: BattleUnit | null;
  playerUnits: BattleUnit[];
  actionMode: BattleActionMode;
  isAiAnimating: boolean;
  isTouchEnv: boolean;
  playerSp: number;
  canAffordFire: boolean;
  canAffordOpenGate: boolean;
  canAffordDuelCutIn: boolean;
  canCastAmbushNow: boolean;
  canCastHalfFordNow: boolean;
  canCastSupplyRaidNow: boolean;
  availableTacticsCount: number;
  isTacticsDrawerExpanded: boolean;
  enemyCmdStatus: string;
  showAdvisorPreview: boolean;
  prediction: BattlePrediction | null;
  confirmRetreat: boolean;
  confirmEndTurn: boolean;
  unactedCount: number;
  onSetActionMode: (mode: BattleActionMode) => void;
  onToggleTacticsDrawer: () => void;
  onOpenGateFromInside: () => void;
  onCastForestAmbush: () => void;
  onCastHalfFord: () => void;
  onCastSupplyRaid: () => void;
  onDuelCutIn: () => void;
  onToggleAdvisorPreview: () => void;
  onAutoResolve: () => void;
  onRetreatBattle: () => void;
  onCycleNextUnit: () => void;
  onEndTurn: () => void;
  unlockedFormations?: BattleFormationId[];
  currentFormation?: BattleFormationId;
  enemyFormation?: BattleFormationId;
  formationCounterTag?: BattleFormationCounterTag;
  formationSwitchedThisTurn?: boolean;
  onSwitchFormation?: (formation: BattleFormationId) => void;
  canParleyNow?: boolean;
  parleyDisabledReason?: string;
  onParleyCutIn?: () => void;
}

export const BattleCommandToolbar: React.FC<BattleCommandToolbarProps> = ({
  state,
  battle,
  activeUnit,
  playerUnits,
  actionMode,
  isAiAnimating,
  isTouchEnv,
  playerSp,
  canAffordFire,
  canAffordOpenGate,
  canAffordDuelCutIn,
  canCastAmbushNow,
  canCastHalfFordNow,
  canCastSupplyRaidNow,
  availableTacticsCount,
  isTacticsDrawerExpanded,
  enemyCmdStatus,
  showAdvisorPreview,
  prediction,
  confirmRetreat,
  confirmEndTurn,
  unactedCount,
  onSetActionMode,
  onToggleTacticsDrawer,
  onOpenGateFromInside,
  onCastForestAmbush,
  onCastHalfFord,
  onCastSupplyRaid,
  onDuelCutIn,
  onToggleAdvisorPreview,
  onAutoResolve,
  onRetreatBattle,
  onCycleNextUnit,
  onEndTurn,
  unlockedFormations,
  currentFormation,
  enemyFormation,
  formationCounterTag: formationCounterTagProp,
  formationSwitchedThisTurn,
  onSwitchFormation,
  canParleyNow,
  parleyDisabledReason,
  onParleyCutIn,
}) => {
  const { t } = useTranslation(["combat", "common", "city", "sim"]);
  const spShortTitle = (cost: number) =>
    t("battleView.toolbar.spInsufficient", { cost, sp: playerSp });
  const canRetreat = canRetreatBattle(state);

  const playerCmdId =
    battle.playerTeam === "attacker" ? battle.attackerCommanderId : battle.defenderCommanderId;
  const playerCmd = playerCmdId ? state.characters[playerCmdId] : undefined;
  const resolvedUnlocked = unlockedFormations ?? getUnlockedFormations(state, playerCmd);
  const resolvedFormation: BattleFormationId =
    currentFormation ??
    (battle.playerTeam === "attacker" ? battle.attackerFormation : battle.defenderFormation) ??
    "square";
  const resolvedEnemyFormation: BattleFormationId =
    enemyFormation ??
    (battle.playerTeam === "attacker" ? battle.defenderFormation : battle.attackerFormation) ??
    "square";
  const resolvedFormationSwitched =
    formationSwitchedThisTurn ?? Boolean(battle.formationSwitchedThisTurn);
  const formationCounterTag =
    formationCounterTagProp ??
    getFormationCounterTag(resolvedFormation, resolvedEnemyFormation);
  const isActionLocked =
    battle.outcome !== "ongoing" ||
    battle.awaitingDuelCutIn ||
    Boolean(battle.pendingParley) ||
    Boolean(battle.pendingAiDuelChallenge) ||
    isAiAnimating;

  return (
    <>
      {/* Action Mode Toolbar */}
      <div
        className="ir-aged-card ir-battle-command-card"
        style={{
          padding: "6px 8px",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 6,
        }}
      >
        <div
          className="ir-battle-primary-modes"
          style={{ display: "flex", gap: 5, flexWrap: "wrap", alignItems: "center" }}
        >
          <button
            type="button"
            className={`ir-ink-btn ${actionMode === "move" ? "active" : ""}`}
            disabled={battle.outcome !== "ongoing" || battle.awaitingDuelCutIn || isAiAnimating}
            onClick={() => {
              playCue("bamboo_tick");
              onSetActionMode("move");
            }}
            data-testid="battle-mode-move"
          >
            <span className="ir-dock-kbd" style={{ marginLeft: 0, marginRight: 2 }} aria-hidden="true">
              1
            </span>
            {t("battleView.toolbar.move")}
          </button>
          <button
            type="button"
            className={`ir-ink-btn ${actionMode === "attack" ? "active" : ""}`}
            disabled={battle.outcome !== "ongoing" || battle.awaitingDuelCutIn || isAiAnimating}
            onClick={() => {
              playCue("bamboo_tick");
              onSetActionMode("attack");
            }}
            data-testid="battle-mode-attack"
          >
            <span className="ir-dock-kbd" style={{ marginLeft: 0, marginRight: 2 }} aria-hidden="true">
              2
            </span>
            {t("battleView.toolbar.attack")}
          </button>
          <button
            type="button"
            className={`ir-ink-btn ${actionMode === "fire" ? "active" : ""}`}
            disabled={
              battle.outcome !== "ongoing" ||
              battle.awaitingDuelCutIn ||
              isAiAnimating ||
              !canAffordFire
            }
            title={!canAffordFire ? spShortTitle(FIRE_ATTACK_SP_COST) : undefined}
            onClick={() => {
              playCue("bamboo_tick");
              onSetActionMode("fire");
            }}
            data-testid="battle-mode-fire"
          >
            <span className="ir-dock-kbd" style={{ marginLeft: 0, marginRight: 2 }} aria-hidden="true">
              3
            </span>
            {t("battleView.toolbar.fireWithCost", { cost: FIRE_ATTACK_SP_COST })}
          </button>

          <button
            type="button"
            className={`ir-ink-btn ir-battle-tactics-toggle ${
              isTacticsDrawerExpanded ? "active" : ""
            } ${availableTacticsCount > 0 ? "has-ready" : ""}`}
            disabled={battle.outcome !== "ongoing" || battle.awaitingDuelCutIn || isAiAnimating}
            onClick={() => {
              playCue("bamboo_tick");
              onToggleTacticsDrawer();
            }}
            data-testid="battle-tactics-drawer-toggle"
          >
            {availableTacticsCount > 0
              ? t("battleView.toolbar.tacticsDrawerCount", { count: availableTacticsCount })
              : t("battleView.toolbar.tacticsDrawer")}
            <span aria-hidden="true" style={{ fontSize: 10 }}>
              {isTacticsDrawerExpanded ? "▴" : "▾"}
            </span>
          </button>

          <div className={`ir-battle-tactics-drawer ${isTacticsDrawerExpanded ? "open" : ""}`}>
            {battle.isSiege && (
              <>
                <button
                  type="button"
                  className={`ir-ink-btn ${actionMode === "ram" ? "active" : ""}`}
                  disabled={
                    battle.outcome !== "ongoing" ||
                    battle.gateOpen ||
                    battle.awaitingDuelCutIn ||
                    isAiAnimating ||
                    activeUnit?.troopType !== "sword_shield"
                  }
                  onClick={() => {
                    playCue("wood_clack");
                    onSetActionMode("ram");
                  }}
                  data-testid="battle-mode-ram"
                >
                  <span className="ir-dock-kbd" style={{ marginLeft: 0, marginRight: 2 }} aria-hidden="true">
                    4
                  </span>
                  {t("battleView.toolbar.ram")}
                </button>
                <button
                  type="button"
                  className={`ir-ink-btn ${actionMode === "ladder" ? "active" : ""}`}
                  disabled={
                    battle.outcome !== "ongoing" ||
                    battle.awaitingDuelCutIn ||
                    isAiAnimating ||
                    activeUnit?.troopType !== "halberd"
                  }
                  onClick={() => {
                    playCue("wood_clack");
                    onSetActionMode("ladder");
                  }}
                  data-testid="battle-mode-ladder"
                >
                  <span className="ir-dock-kbd" style={{ marginLeft: 0, marginRight: 2 }} aria-hidden="true">
                    5
                  </span>
                  {t("battleView.toolbar.ladder")}
                </button>
                <button
                  type="button"
                  className="ir-plaque-btn"
                  disabled={
                    battle.outcome !== "ongoing" ||
                    battle.gateOpen ||
                    battle.awaitingDuelCutIn ||
                    isAiAnimating ||
                    battle.activeTeam !== battle.playerTeam ||
                    activeUnit?.troopType !== "dead_squad" ||
                    activeUnit?.team !== "attacker" ||
                    Boolean(activeUnit?.acted) ||
                    !canAffordOpenGate
                  }
                  title={!canAffordOpenGate ? spShortTitle(OPEN_GATE_SP_COST) : undefined}
                  onClick={onOpenGateFromInside}
                  data-testid="battle-open-gate-btn"
                >
                  <span className="ir-dock-kbd" style={{ marginLeft: 0, marginRight: 2 }} aria-hidden="true">
                    6
                  </span>
                  {t("battleView.toolbar.openGateWithCost", { cost: OPEN_GATE_SP_COST })}
                </button>
              </>
            )}
            <button
              type="button"
              className="ir-ink-btn"
              disabled={!canCastAmbushNow}
              title={t("battleSim.ambushNeedForest")}
              onClick={onCastForestAmbush}
              data-testid="battle-strat-ambush-btn"
            >
              {t("battleView.toolbar.stratAmbush")}
            </button>
            <button
              type="button"
              className="ir-ink-btn"
              disabled={!canCastHalfFordNow}
              title={t("battleSim.halfFordNoTarget")}
              onClick={onCastHalfFord}
              data-testid="battle-strat-halfford-btn"
            >
              {t("battleView.toolbar.stratHalfFord")}
            </button>
            <button
              type="button"
              className="ir-ink-btn"
              disabled={!canCastSupplyRaidNow}
              title={t("battleSim.supplyRaidNeedRaider")}
              onClick={onCastSupplyRaid}
              data-testid="battle-strat-supply-btn"
            >
              {t("battleView.toolbar.stratSupplyRaid")}
            </button>
          </div>
        </div>

        <div
          className="ir-battle-exec-row"
          style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}
        >
          {onParleyCutIn && (
            <button
              type="button"
              className={`ir-plaque-btn ${actionMode === "parley" ? "active" : ""}`}
              style={{
                borderColor: actionMode === "parley" ? "#f2cf84" : "#2D5B4E",
                boxShadow:
                  actionMode === "parley"
                    ? "0 0 0 1.5px rgba(242,207,132,0.8)"
                    : undefined,
              }}
              disabled={
                isActionLocked ||
                Boolean(battle.parleyUsed) ||
                (actionMode !== "parley" && canParleyNow === false) ||
                playerSp < PARLEY_SP_COST
              }
              title={
                parleyDisabledReason ??
                (battle.parleyUsed
                  ? t("sim:parley.reason_used")
                  : playerSp < PARLEY_SP_COST
                  ? t("sim:parley.reason_no_sp", { cost: PARLEY_SP_COST })
                  : t("sim:parley.modal_banner"))
              }
              onClick={() => {
                playCue("guqin_pluck");
                onParleyCutIn();
              }}
              data-testid="battle-parley-btn"
            >
              {t("sim:parley.btn_label")}
            </button>
          )}
          <button
            type="button"
            className="ir-plaque-btn"
            style={{ borderColor: "#B8312A" }}
            disabled={
              battle.outcome !== "ongoing" ||
              battle.awaitingDuelCutIn ||
              Boolean(battle.duelCutInUsed) ||
              isAiAnimating ||
              enemyCmdStatus !== "active" ||
              !canAffordDuelCutIn
            }
            title={
              battle.duelCutInUsed
                ? t("battleSim.duelAlreadyIssued")
                : !canAffordDuelCutIn
                ? spShortTitle(DUEL_CUTIN_SP_COST)
                : undefined
            }
            onClick={onDuelCutIn}
            data-testid="battle-duel-cutin-btn"
          >
            {t("battleView.toolbar.duelCutInWithCost", { cost: DUEL_CUTIN_SP_COST })}
          </button>
          <button
            type="button"
            className={`ir-ink-btn ${showAdvisorPreview ? "active" : ""}`}
            disabled={battle.outcome !== "ongoing" || battle.awaitingDuelCutIn || isAiAnimating}
            onClick={() => {
              playCue("wood_clack");
              onToggleAdvisorPreview();
            }}
            data-testid="battle-advisor-btn"
          >
            {t("battleView.toolbar.advisor")}
          </button>
          <button
            type="button"
            className="ir-ink-btn"
            style={
              confirmRetreat
                ? { background: "#B8312A", color: "#fff8eb", borderColor: "#8F221D" }
                : { borderColor: "rgba(184,49,42,0.5)", color: "#8F221D" }
            }
            disabled={
              battle.outcome !== "ongoing" ||
              battle.awaitingDuelCutIn ||
              isAiAnimating ||
              !canRetreat
            }
            title={!canRetreat ? t("battleView.toolbar.retreatStoryLocked") : undefined}
            onClick={onRetreatBattle}
            data-testid={confirmRetreat ? "battle-retreat-confirm-btn" : "battle-retreat-btn"}
          >
            {confirmRetreat
              ? t("battleView.toolbar.retreatConfirm")
              : t("battleView.toolbar.retreatBtn")}
          </button>
          <button
            type="button"
            className="ir-ink-btn"
            disabled={
              battle.outcome !== "ongoing" ||
              battle.awaitingDuelCutIn ||
              isAiAnimating ||
              unactedCount === 0
            }
            onClick={onCycleNextUnit}
            data-testid="battle-next-unit-btn"
          >
            {isTouchEnv
              ? t("battleView.toolbar.nextUnitTouchBtn")
              : t("battleView.toolbar.nextUnitBtn")}
          </button>
          <SealStampButton
            label={
              confirmEndTurn
                ? t("battleView.toolbar.confirmEndTurn", { count: unactedCount })
                : unactedCount > 0
                ? t("battleView.toolbar.endTurnPending", { count: unactedCount })
                : t("battleView.toolbar.endTurn")
            }
            disabled={battle.outcome !== "ongoing" || battle.awaitingDuelCutIn || isAiAnimating}
            onClick={onEndTurn}
            testId="battle-end-turn-btn"
          />
        </div>
      </div>

      {/* v0.35.0 Formation Switch Strip (4-formation cycle + live counter badge) */}
      {onSwitchFormation && (
        <div
          className="ir-aged-card"
          style={{
            padding: "4px 8px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 6,
          }}
          data-testid="battle-formation-bar"
        >
          <div style={{ display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
            <span style={{ fontSize: 11.5, fontWeight: 700, color: "#5B5146", marginRight: 2 }}>
              {t("sim:formation.label")}
            </span>
            {ALL_BATTLE_FORMATIONS.map((fId) => {
              const isCurrent = fId === resolvedFormation;
              const isUnlocked = resolvedUnlocked.includes(fId);
              const noSp = playerSp < FORMATION_SWITCH_SP_COST;
              const disabled =
                isActionLocked ||
                isCurrent ||
                !isUnlocked ||
                resolvedFormationSwitched ||
                noSp;
              const desc = t(`sim:formation.desc.${fId}`);
              const reason = !isUnlocked
                ? t("sim:formation.reason_locked", { req: FORMATION_UNLOCK_TACTICS[fId] })
                : isCurrent
                ? t("sim:formation.reason_same")
                : resolvedFormationSwitched
                ? t("sim:formation.already_switched")
                : noSp
                ? t("sim:formation.reason_no_sp", { cost: FORMATION_SWITCH_SP_COST })
                : "";
              const tooltip = reason ? `${desc} (${reason})` : desc;
              return (
                <button
                  key={fId}
                  type="button"
                  className={`ir-ink-btn ${isCurrent ? "active" : ""}`}
                  style={{ padding: "2px 8px", fontSize: 11.5 }}
                  disabled={disabled}
                  title={tooltip}
                  onClick={() => {
                    playCue("wood_clack");
                    onSwitchFormation(fId);
                  }}
                  data-testid={`battle-formation-${fId}`}
                >
                  {t(`sim:formation.${fId}`)}
                </button>
              );
            })}
          </div>
          <span
            className="ir-badge"
            style={{
              fontSize: 11,
              fontWeight: 700,
              color:
                formationCounterTag === "advantage"
                  ? "#2D5B4E"
                  : formationCounterTag === "disadvantage"
                  ? "#8F221D"
                  : "#5B5146",
              borderColor:
                formationCounterTag === "advantage"
                  ? "rgba(45,91,78,0.55)"
                  : formationCounterTag === "disadvantage"
                  ? "rgba(184,49,42,0.55)"
                  : "rgba(91,81,70,0.4)",
            }}
            data-testid="battle-formation-counter"
          >
            {t("sim:formation.counter_badge", {
              tag: t(`sim:formation.counter_${formationCounterTag}`),
            })}
          </span>
        </div>
      )}

      {/* Advisor Auto-Resolve Drawer */}
      {showAdvisorPreview && prediction && battle.outcome === "ongoing" && (
        <div
          className="ir-woodblock-panel ir-battle-advisor-drawer"
          style={{
            padding: "8px 12px",
            backgroundColor: "#EFE5D2",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 10,
            flexWrap: "wrap",
          }}
          data-testid="battle-advisor-preview"
        >
          <div style={{ fontSize: 12, lineHeight: 1.5, flex: 1 }}>
            <strong>{prediction.advisorSummary}</strong>
            <div style={{ color: "#5B5146" }}>
              {t("battleView.advisor.estMorale", {
                attacker: prediction.estimatedAttackerMorale,
                defender: prediction.estimatedDefenderMorale,
              })}
            </div>
          </div>
          <SealStampButton
            label={t("battleView.advisor.autoResolveBtn")}
            onClick={onAutoResolve}
            testId="battle-auto-resolve-btn"
          />
        </div>
      )}

      {/* Live 4-Step Tactical Command Strip + Inline Troop Counter Reference */}
      <div className="ir-tactical-stepper" data-testid="battle-tactical-stepper">
        <span className={`ir-tactical-step-pill ${!activeUnit ? "active" : ""}`}>
          {t("battleView.guide.step1Short")}
        </span>
        <span className="ir-tactical-step-sep">→</span>
        <span
          className={`ir-tactical-step-pill ${
            Boolean(activeUnit) &&
            !activeUnit?.acted &&
            (actionMode === "move" || actionMode === "attack")
              ? "active"
              : ""
          }`}
        >
          {t("battleView.guide.step2Short")}
        </span>
        <span className="ir-tactical-step-sep">→</span>
        <span
          className={`ir-tactical-step-pill ${
            actionMode === "ram" ||
            actionMode === "ladder" ||
            actionMode === "fire" ||
            actionMode === "parley"
              ? "active"
              : ""
          }`}
        >
          {t("battleView.guide.step3Short")}
        </span>
        <span className="ir-tactical-step-sep">→</span>
        <span
          className={`ir-tactical-step-pill ${
            playerUnits.length > 0 && playerUnits.every((u) => u.acted) ? "active" : ""
          }`}
        >
          {t("battleView.guide.step4Short")}
        </span>
        <span className="ir-battle-counter-inline" aria-hidden="true">
          {t("battleView.guide.counters")}
        </span>
      </div>
    </>
  );
};

export interface BattleForecastOverlayProps {
  battleForecast: BattleForecastData;
}

export const BattleForecastOverlay: React.FC<BattleForecastOverlayProps> = ({
  battleForecast,
}) => {
  const { t } = useTranslation(["combat", "common", "city"]);

  return (
    <div
      className="ir-tactical-forecast"
      style={
        battleForecast.targetX < 7
          ? { left: "auto", right: 10 }
          : { left: 10, right: "auto" }
      }
      data-testid="battle-damage-forecast"
    >
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <strong style={{ color: "#f2cf84" }}>{battleForecast.attackerName}</strong>
        <span>→ {battleForecast.targetName}</span>
      </div>
      <div style={{ marginTop: 2 }}>
        {t("battleView.forecast.estLossLabel")}
        <strong style={{ color: "#ff8c78", fontSize: 13.5 }}>
          {t("battleView.forecast.estLossRange", {
            min: battleForecast.minLoss,
            max: battleForecast.maxLoss,
          })}
        </strong>
        {battleForecast.willWipe ? (
          <span style={{ marginLeft: 6, color: "#ffdf78", fontWeight: 800 }}>
            {t("battleView.forecast.willWipe")}
          </span>
        ) : (
          <span style={{ marginLeft: 6, color: "rgba(235,222,198,0.8)" }}>
            {t("battleView.forecast.remaining", {
              left: Math.max(0, battleForecast.targetTroops - battleForecast.estLoss),
            })}
          </span>
        )}
      </div>
      {battleForecast.tags.length > 0 && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 3 }}>
          {battleForecast.tags.map((tag, idx) => (
            <span
              key={idx}
              style={{
                fontSize: 10.5,
                fontWeight: 700,
                color: tag.tone === "good" ? "#96e0b4" : "#ff9a88",
              }}
            >
              {tag.text}
            </span>
          ))}
        </div>
      )}
      <div style={{ fontSize: 10.5, color: "rgba(235,222,198,0.7)", marginTop: 2 }}>
        {t("battleView.forecast.clickToAttack")}
      </div>
    </div>
  );
};
