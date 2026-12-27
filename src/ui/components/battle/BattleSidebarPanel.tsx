import React from "react";
import { playCue } from "../../../audio/pentatonicSynth";
import { useTranslation } from "../../../i18n";
import {
  resolveBattleRecognition,
  type BattleRecognitionOffer,
  type BattleState,
  type BattleUnit,
} from "../../../sim/battle";
import { resolveDaYinIdentity } from "../../../sim/dayinCanon";
import type { WorldState } from "../../../sim/types";
import { getAttireDotClass } from "../DaYinTitleBadge";
import type { BattleMutateStateFn } from "./battleTypes";

export interface BattleUnitsSidebarProps {
  state: WorldState;
  playerUnits: BattleUnit[];
  enemyUnits: BattleUnit[];
  activeUnit: BattleUnit | null;
  recognitionOffers: BattleRecognitionOffer[];
  selectedCell: { x: number; y: number } | null;
  onSelectUnit: (unitId: string) => void;
  onHoverCell: (cell: { x: number; y: number } | null) => void;
  onFocusEnemyCell: (cell: { x: number; y: number }) => void;
  onSetActionHint: (hint: string | null) => void;
  onMutateState: BattleMutateStateFn;
}

export const BattleUnitsSidebar: React.FC<BattleUnitsSidebarProps> = ({
  state,
  playerUnits,
  enemyUnits,
  activeUnit,
  recognitionOffers,
  selectedCell,
  onSelectUnit,
  onHoverCell,
  onFocusEnemyCell,
  onSetActionHint,
  onMutateState,
}) => {
  const { t } = useTranslation(["combat", "common", "city"]);

  return (
    <aside
      className="ir-aged-card"
      style={{
        padding: 10,
        display: "flex",
        flexDirection: "column",
        gap: 10,
        overflowY: "auto",
      }}
    >
      <div>
        <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 6 }}>
          {t("battleView.sidebar.alliesTitle", { count: playerUnits.length })}
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
          {playerUnits.map((u) => {
            const isSel = activeUnit?.id === u.id;
            const troopDef = state.troopTypes[u.troopType];
            const unitIdentity = u.charId ? resolveDaYinIdentity(state, u.charId) : null;
            return (
              <button
                key={u.id}
                type="button"
                className={`ir-ink-btn ${isSel ? "active" : ""}`}
                style={{
                  flexDirection: "column",
                  alignItems: "flex-start",
                  padding: "6px 8px",
                  fontSize: 12,
                  textAlign: "left",
                }}
                onClick={() => {
                  playCue("bamboo_tick");
                  onSelectUnit(u.id);
                }}
                data-testid={`battle-unit-${u.id}`}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 6,
                    width: "100%",
                    minWidth: 0,
                  }}
                >
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 5,
                      minWidth: 0,
                      flex: 1,
                    }}
                    title={unitIdentity?.fullPatent}
                  >
                    {unitIdentity && (
                      <span
                        className={getAttireDotClass(unitIdentity.attireTier)}
                        aria-hidden="true"
                      />
                    )}
                    <strong style={{ whiteSpace: "nowrap" }}>{u.name}</strong>
                    {unitIdentity && (
                      <span
                        style={{
                          fontSize: 10.5,
                          opacity: 0.78,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        · {unitIdentity.compactPost}
                      </span>
                    )}
                  </span>
                  <span style={{ flexShrink: 0 }}>
                    {unitIdentity
                      ? `${u.troops}/${unitIdentity.commandCap}`
                      : t("battleView.sidebar.troopCount", { count: u.troops })}
                  </span>
                </div>
                <div style={{ fontSize: 11, opacity: 0.85 }}>
                  {t("battleView.sidebar.unitMeta", {
                    troop: troopDef?.name ?? u.troopType,
                    move: u.moveBudget,
                    maxMove: u.maxMove,
                    acted: u.acted
                      ? t("battleView.sidebar.statusActed")
                      : t("battleView.sidebar.statusReady"),
                  })}
                  {u.hidden ? t("battleView.sidebar.tagHidden") : ""}
                  {u.confusedTurns > 0 ? t("battleView.sidebar.tagConfused") : ""}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* MemoryGraph Mid-Battle Recognition Offer */}
      {recognitionOffers.length > 0 && (
        <div
          className="ir-woodblock-panel"
          style={{
            padding: 8,
            borderColor: "#4B6D5B",
            backgroundColor: "#EDF3EC",
            display: "flex",
            flexDirection: "column",
            gap: 6,
          }}
          data-testid="battle-recognition-panel"
        >
          <strong style={{ fontSize: 12, color: "#385932" }}>
            {t("battleView.sidebar.recognitionTitle")}
          </strong>
          {recognitionOffers.map((offer) => (
            <div key={offer.officerCharId} style={{ fontSize: 11, lineHeight: 1.45 }}>
              <div style={{ fontWeight: 700 }}>{offer.officerName}</div>
              <div style={{ color: "#4E463D", margin: "2px 0 5px" }}>
                {offer.recognition.message}
              </div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="ir-plaque-btn"
                  style={{ fontSize: 11, padding: "3px 7px" }}
                  onClick={() => {
                    onMutateState((draft) => {
                      const res = resolveBattleRecognition(
                        draft,
                        offer.officerCharId,
                        "stand_down"
                      );
                      playCue(res.ok ? "seal_stamp" : "alert");
                      onSetActionHint(res.message);
                      return {};
                    });
                  }}
                  data-testid={`battle-rec-standdown-${offer.officerCharId}`}
                >
                  {t("battleView.sidebar.recStandDownBtn")}
                </button>
                {offer.recognition.action === "defect" && (
                  <button
                    type="button"
                    className="ir-seal-btn"
                    style={{ fontSize: 11, padding: "3px 8px" }}
                    onClick={() => {
                      onMutateState((draft) => {
                        const res = resolveBattleRecognition(
                          draft,
                          offer.officerCharId,
                          "defect"
                        );
                        playCue(res.ok ? "war_drum" : "alert");
                        onSetActionHint(res.message);
                        return {};
                      });
                    }}
                    data-testid={`battle-rec-defect-${offer.officerCharId}`}
                  >
                    {t("battleView.sidebar.recDefectBtn")}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Enemy Summary (Interactive: click/hover to focus on board & preview counters) */}
      <div style={{ borderTop: "1px solid rgba(43,37,31,0.2)", paddingTop: 8 }}>
        <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 6 }}>
          {t("battleView.sidebar.enemiesTitle", { count: enemyUnits.length })}
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          {enemyUnits.map((e) => {
            const eDef = state.troopTypes[e.troopType];
            const strongNames = (eDef?.strongAgainst ?? [])
              .map((tt) => state.troopTypes[tt]?.name ?? tt)
              .slice(0, 2)
              .join("/");
            const isFocused =
              !e.hidden && selectedCell?.x === e.x && selectedCell?.y === e.y;
            return (
              <button
                key={e.id}
                type="button"
                disabled={e.hidden}
                className={`ir-battle-enemy-btn ${isFocused ? "active" : ""}`}
                onMouseEnter={() => {
                  if (!e.hidden) onHoverCell({ x: e.x, y: e.y });
                }}
                onMouseLeave={() => {
                  if (!e.hidden) onHoverCell(null);
                }}
                onClick={() => {
                  if (e.hidden) return;
                  playCue("bamboo_tick");
                  onFocusEnemyCell({ x: e.x, y: e.y });
                }}
                data-testid={`battle-enemy-${e.id}`}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    width: "100%",
                    fontWeight: 700,
                  }}
                >
                  <span>
                    {e.hidden ? t("battleView.sidebar.hiddenEnemyName") : e.name}
                  </span>
                  <span>
                    {e.hidden
                      ? t("battleView.sidebar.hiddenEnemyTroops")
                      : t("battleView.sidebar.troopCount", { count: e.troops })}
                  </span>
                </div>
                {!e.hidden && (
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      width: "100%",
                      color: "#5B5146",
                      gap: 4,
                      flexWrap: "wrap",
                    }}
                  >
                    <span>
                      {t("battleView.sidebar.coords", { x: e.x + 1, y: e.y + 1 })}
                      {e.confusedTurns > 0 ? t("battleView.sidebar.tagConfused") : ""}
                      {e.onWall ? t("battleView.sidebar.tagOnWall") : ""}
                    </span>
                    {strongNames && (
                      <span style={{ color: "#8F221D", fontWeight: 600 }}>
                        {t("battleView.sidebar.countersShort", { targets: strongNames })}
                      </span>
                    )}
                  </div>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </aside>
  );
};

export interface BattleCombatLogSidebarProps {
  battle: BattleState;
}

export const BattleCombatLogSidebar: React.FC<BattleCombatLogSidebarProps> = ({ battle }) => {
  const { t } = useTranslation(["combat", "common", "city"]);

  return (
    <aside
      className="ir-aged-card"
      style={{
        padding: 10,
        display: "flex",
        flexDirection: "column",
        gap: 6,
        overflowY: "auto",
      }}
      data-testid="battle-combat-log"
    >
      <strong
        style={{
          fontSize: 14,
          borderBottom: "1px solid rgba(43,37,31,0.25)",
          paddingBottom: 4,
        }}
      >
        {t("battleView.log.title")}
      </strong>
      <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12, lineHeight: 1.55 }}>
        {battle.logs
          .slice()
          .reverse()
          .map((line, idx) => (
            <div
              key={idx}
              style={{
                padding: "5px 7px",
                backgroundColor: idx === 0 ? "#F7EFE1" : "#F3ECE0",
                borderLeft: idx === 0 ? "3px solid #B8312A" : "2px solid #84796B",
              }}
            >
              {line}
            </div>
          ))}
      </div>
    </aside>
  );
};
