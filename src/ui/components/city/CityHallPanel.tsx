import React, { useEffect, useMemo, useState } from "react";
import { playCue } from "../../../audio/pentatonicSynth";
import { useTranslation } from "../../../i18n";
import { canLaunchCampaign, getAdjacentLocationIds } from "../../../sim/battle";
import {
  changeTrack,
  executeRankZeroDuty,
  getCharacterMerit,
  getPromotionThreshold,
  hasExecutedRankZeroDutyToday,
  infiltrateCityUnrest,
} from "../../../sim/career";
import { getBalanceConfig } from "../../../sim/balanceConfig";
import {
  establishRegionalIntelNetwork,
  executeDomesticAction,
  hasExecutedDomesticToday,
  sponsorPublicReliefOrFeast,
} from "../../../sim/economy";
import { defaultNarrativeProvider } from "../../../sim/narrative";
import {
  getConscriptQuote,
  getRecruitableTroopTypes,
  hasConscriptedAtToday,
  playerConscriptTroops,
} from "../../../sim/timeEngine";
import type {
  Character,
  Location,
  Organization,
  SimHooks,
  TroopType,
  WorldState,
} from "../../../sim/types";
import { InkSelect } from "../InkSelect";
import { SealStampButton } from "../SealStampButton";
import { DOMESTIC_QUICK_SPECS, type CityMutateStateFn } from "./cityTypes";

export interface CityHallPanelProps {
  state: WorldState;
  location: Location;
  simHooks: SimHooks;
  player: Character | undefined;
  ownerOrg: Organization | undefined;
  ruler: Character | undefined;
  govHeadingLabel: string;
  onSetFeedbackMsg: (msg: string | null) => void;
  onMutateState: CityMutateStateFn;
  onOpenCouncil: () => void;
  onOpenMarketModal: (tab?: "trade" | "domestic") => void;
  onLaunchBattle?: (locationId: string, isSiege: boolean) => void;
}

export const CityHallPanel: React.FC<CityHallPanelProps> = ({
  state,
  location,
  simHooks,
  player,
  ownerOrg,
  ruler,
  govHeadingLabel,
  onSetFeedbackMsg,
  onMutateState,
  onOpenCouncil,
  onOpenMarketModal,
  onLaunchBattle,
}) => {
  const { t } = useTranslation(["city", "common", "sim", "combat", "map"]);
  const cfg = useMemo(() => getBalanceConfig(state), [state]);
  const [battleTargetLocId, setBattleTargetLocId] = useState<string>("");
  const [confirmOutnumberedLaunch, setConfirmOutnumberedLaunch] = useState<boolean>(false);
  const [confirmCrossTrackJoin, setConfirmCrossTrackJoin] = useState<boolean>(false);
  const [conscriptTroopType, setConscriptTroopType] = useState<TroopType>("sword_shield");

  useEffect(() => {
    setConfirmCrossTrackJoin(false);
  }, [location.id]);

  useEffect(() => {
    setConfirmOutnumberedLaunch(false);
  }, [battleTargetLocId, location.id]);

  const recruitableTroops = useMemo(
    () => getRecruitableTroopTypes(state, location.id),
    [state, location.id]
  );

  const hostileLocationTargets = useMemo(() => {
    const pOrg = player?.orgId;
    const adjSet = new Set(getAdjacentLocationIds(state, location.id));
    return Object.values(state.locations)
      .filter((l) => !(pOrg && l.ownerOrgId === pOrg) && l.rulerCharId !== state.playerCharId)
      .sort((a, b) => {
        const aAdj = adjSet.has(a.id) ? 0 : 1;
        const bAdj = adjSet.has(b.id) ? 0 : 1;
        if (aAdj !== bAdj) return aAdj - bAdj;
        const da = Math.hypot(a.x - location.x, a.y - location.y);
        const db = Math.hypot(b.x - location.x, b.y - location.y);
        return da - db;
      })
      .slice(0, 12);
  }, [state, player?.orgId, state.playerCharId, location.id, location.x, location.y]);

  const effectiveBattleTargetLocId = useMemo(() => {
    if (
      battleTargetLocId &&
      hostileLocationTargets.some((l) => l.id === battleTargetLocId)
    ) {
      return battleTargetLocId;
    }
    return hostileLocationTargets[0]?.id ?? "";
  }, [battleTargetLocId, hostileLocationTargets]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }} data-testid="hotspot-panel-gov">
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 8,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <h3 style={{ margin: 0, fontSize: 16 }}>
            {t("cityScroll.gov.heading", { label: govHeadingLabel })}
          </h3>
          <button
            type="button"
            className="ir-ink-btn"
            style={{ padding: "1px 7px", fontSize: 11.5, fontWeight: 700 }}
            title={t("map:codex.tabs.economy")}
            aria-label={t("map:codex.tabs.economy")}
            onClick={() => {
              playCue("paper_unfurl");
              window.dispatchEvent(
                new CustomEvent("ironreign:open-codex", { detail: { tab: "economy" } })
              );
            }}
            data-testid="hall-codex-btn"
          >
            [?]
          </button>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button
            type="button"
            className="ir-plaque-btn"
            onClick={() => {
              playCue("wood_clack");
              onOpenCouncil();
            }}
            data-testid="gov-open-council-btn"
          >
            {t("cityScroll.gov.openCouncilBtn")}
          </button>
          <button
            type="button"
            className="ir-ink-btn"
            onClick={() => {
              playCue("wood_clack");
              onOpenMarketModal("domestic");
            }}
            data-testid="gov-open-domestic-btn"
          >
            {t("cityScroll.gov.openDomesticBtn")}
          </button>
        </div>
      </div>
      <p style={{ margin: 0, fontSize: 13, lineHeight: 1.6, color: "#4E463D" }}>
        {location.description}
      </p>
      <div className="ir-aged-card ir-two-col-grid" style={{ padding: 10, fontSize: 13, gap: 6 }}>
        <span>
          {t("cityScroll.gov.ruler", { name: ruler?.name ?? t("cityScroll.gov.rulerNone") })}
        </span>
        <span>
          {t("cityScroll.gov.ownerOrg", {
            name: ownerOrg?.name ?? t("cityScroll.gov.ownerNeutral"),
          })}
        </span>
        <span>
          {t("cityScroll.gov.population", { value: location.population.toLocaleString() })}
        </span>
        <span>{t("cityScroll.gov.treasury", { value: location.treasury })}</span>
        <span>
          {t("cityScroll.gov.garrison", {
            value: t("cityScroll.gov.garrisonCapValue", {
              current: location.totalGarrison,
              cap: Math.floor(location.population * 0.25),
            }),
          })}
        </span>
        <span>
          {t("cityScroll.gov.specialty", {
            items: location.specialtyGoods
              .map((id) => state.items[id]?.name ?? id)
              .join(t("shared.listSeparator")),
          })}
        </span>
        <div
          style={{
            gridColumn: "1 / -1",
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: 6,
            paddingTop: 2,
            fontSize: 12,
          }}
          data-testid="gov-garrison-breakdown"
        >
          <strong style={{ color: "#4E463D" }}>
            {t("cityScroll.gov.garrisonCompositionLabel")}
          </strong>
          {(() => {
            const entries = (
              Object.entries(location.garrisonTroops) as Array<[TroopType, number]>
            )
              .filter(([, cnt]) => typeof cnt === "number" && cnt > 0)
              .sort((a, b) => b[1] - a[1]);
            if (entries.length === 0) {
              return <span style={{ color: "#7A7066" }}>{t("cityScroll.gov.garrisonEmpty")}</span>;
            }
            return entries.map(([tt, cnt]) => (
              <span
                key={tt}
                className="ir-badge"
                style={{
                  fontSize: 11.5,
                  padding: "1px 7px",
                  backgroundColor: "rgba(247,236,224,0.85)",
                }}
              >
                {t("cityScroll.gov.garrisonTroopChip", {
                  name: state.troopTypes[tt]?.name ?? tt,
                  count: cnt,
                })}
              </span>
            ));
          })()}
        </div>
        {(state.delegationPolicies[location.id] ?? location.delegationPolicy) && (
          <span style={{ gridColumn: "1 / -1", color: "#8F221D", fontWeight: 700 }}>
            {t("cityScroll.gov.delegationPolicy", {
              policy: t(
                `shared.policies.${
                  (state.delegationPolicies[location.id] ?? location.delegationPolicy)!
                }`
              ),
            })}
          </span>
        )}
      </div>
      {player && player.rank === 0 && (
        <div
          className="ir-aged-card"
          style={{
            padding: "8px 10px",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 8,
            borderLeft: `3px solid ${player.orgId ? "#2D6A4F" : "#8F221D"}`,
          }}
          data-testid="gov-rank0-duty-card"
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <strong style={{ fontSize: 12.5, color: "#2D4C3E" }}>
              {t("cityScroll.gov.rank0DutyHeading", {
                merit: getCharacterMerit(state, player.id),
                req: getPromotionThreshold(0),
              })}
            </strong>
            {!player.orgId && (
              <span style={{ fontSize: 11.5, color: "#8F221D", fontWeight: 600 }}>
                {t("cityScroll.gov.rank0NeedJoinOrg")}
              </span>
            )}
          </div>
          <SealStampButton
            label={
              !player.orgId
                ? t("cityScroll.gov.rank0DutyNeedOrgBtn")
                : hasExecutedRankZeroDutyToday(state, player.id)
                ? t("cityScroll.gov.rank0DutyDoneToday")
                : t(`cityScroll.gov.rank0DutyBtn.${player.track}`)
            }
            disabled={
              !player.orgId ||
              hasExecutedRankZeroDutyToday(state, player.id) ||
              player.health < 16
            }
            onClick={() => {
              onMutateState((draft) => {
                const res = executeRankZeroDuty(draft, location.id, draft.playerCharId);
                playCue(res.ok ? "seal_stamp" : "alert");
                onSetFeedbackMsg(res.message);
                return res.ok ? res.message : null;
              });
            }}
            testId="gov-rank0-duty-btn"
          />
        </div>
      )}
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        {!player?.orgId &&
          ownerOrg &&
          player &&
          (confirmCrossTrackJoin && ownerOrg.track !== player.track ? (
            <div
              className="ir-aged-card"
              style={{
                padding: "7px 10px",
                display: "flex",
                alignItems: "center",
                gap: 8,
                flexWrap: "wrap",
                borderColor: "#B8312A",
              }}
              data-testid="gov-join-cross-track-confirm"
            >
              <span style={{ fontSize: 12, color: "#8F221D", fontWeight: 700 }}>
                {t("cityScroll.gov.joinCrossTrackWarn", {
                  org: ownerOrg.name,
                  fromTrack: t(`common:tracks.${player.track}`),
                  toTrack: t(`common:tracks.${ownerOrg.track}`),
                })}
              </span>
              <SealStampButton
                label={t("cityScroll.gov.joinCrossTrackConfirmBtn", {
                  org: ownerOrg.name,
                })}
                onClick={() => {
                  setConfirmCrossTrackJoin(false);
                  onMutateState((draft) => {
                    const res = changeTrack(
                      draft,
                      draft.playerCharId,
                      ownerOrg.track,
                      ownerOrg.id,
                      { mode: "switch", targetRank: 0 }
                    );
                    playCue(res.ok ? "seal_stamp" : "alert");
                    onSetFeedbackMsg(res.message);
                    return res.ok ? res.message : null;
                  });
                }}
                testId="gov-join-org-confirm-btn"
              />
              <button
                type="button"
                className="ir-ink-btn"
                onClick={() => {
                  playCue("wood_clack");
                  setConfirmCrossTrackJoin(false);
                }}
                data-testid="gov-join-org-cancel-btn"
              >
                {t("common:actions.cancel")}
              </button>
            </div>
          ) : (
            <SealStampButton
              label={t("cityScroll.gov.joinOrgBtn", { org: ownerOrg.name })}
              onClick={() => {
                if (ownerOrg.track !== player.track) {
                  playCue("alert");
                  setConfirmCrossTrackJoin(true);
                  return;
                }
                onMutateState((draft) => {
                  const res = changeTrack(
                    draft,
                    draft.playerCharId,
                    ownerOrg.track,
                    ownerOrg.id,
                    { mode: "switch", targetRank: 0 }
                  );
                  playCue(res.ok ? "seal_stamp" : "alert");
                  onSetFeedbackMsg(res.message);
                  return res.ok ? res.message : null;
                });
              }}
              testId="gov-join-org-btn"
            />
          ))}
        {(() => {
          const chosenTroop = recruitableTroops.includes(conscriptTroopType)
            ? conscriptTroopType
            : "sword_shield";
          const quote = getConscriptQuote(state, location.id, 200, chosenTroop);
          const chosenDef = state.troopTypes[chosenTroop];
          const conscriptedToday = hasConscriptedAtToday(state, location.id);
          const capFull = quote.recruitableAmount <= 0;
          return (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 5,
                maxWidth: "100%",
                flex: "1 1 280px",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                <InkSelect
                  value={chosenTroop}
                  options={recruitableTroops.map((tt) => {
                    const q = getConscriptQuote(state, location.id, 200, tt);
                    return {
                      value: tt,
                      label: q.isRegionalSpecialty
                        ? t("cityScroll.gov.troopOptionSpecialty", {
                            name: q.troopName,
                            cost: q.silverCost,
                          })
                        : t("cityScroll.gov.troopOptionWithCost", {
                            name: q.troopName,
                            cost: q.silverCost,
                          }),
                    };
                  })}
                  onChange={(v) => setConscriptTroopType(v as TroopType)}
                  style={{ minWidth: 148, maxWidth: "100%" }}
                  testId="gov-conscript-troop-select"
                />
                <button
                  type="button"
                  className="ir-plaque-btn"
                  style={{ borderColor: "#c89d42" }}
                  disabled={conscriptedToday || capFull}
                  title={
                    conscriptedToday
                      ? t("sim:time.conscriptAlreadyToday", { loc: location.name })
                      : capFull
                      ? t("cityScroll.gov.conscriptFail")
                      : undefined
                  }
                  onClick={() => {
                    onMutateState((draft) => {
                      const res = playerConscriptTroops(draft, location.id, 200, chosenTroop);
                      playCue(res.ok ? "war_drum" : "alert");
                      onSetFeedbackMsg(res.message);
                      return res.ok && res.springWarning ? res.message : null;
                    });
                  }}
                  data-testid="gov-conscript-btn"
                >
                  {conscriptedToday
                    ? t("cityScroll.gov.conscriptDoneTodayBtn")
                    : capFull
                    ? t("cityScroll.gov.conscriptCapFullBtn")
                    : t("cityScroll.gov.conscriptTypedBtn", {
                        troop: quote.troopName,
                        count: quote.recruitableAmount,
                        cost: quote.silverCost,
                      })}
                </button>
                {quote.isRegionalSpecialty && (
                  <span
                    className="ir-badge"
                    style={{
                      fontSize: 11,
                      color: "#2D6A4F",
                      borderColor: "#2D6A4F",
                      backgroundColor: "#edf7f1",
                    }}
                  >
                    {t("cityScroll.gov.troopSpecialtyTag")}
                  </span>
                )}
              </div>
              {chosenDef && (
                <div
                  style={{ fontSize: 11.5, color: "#5B5146", lineHeight: 1.45 }}
                  data-testid="gov-troop-spec-hint"
                >
                  {t("cityScroll.gov.troopSpecLine", {
                    atk: chosenDef.attack,
                    def: chosenDef.defense,
                    spd: chosenDef.speed,
                    rng: chosenDef.range,
                    upkeep: chosenDef.upkeep,
                    trait: t(`cityScroll.gov.troopTrait.${chosenTroop}`),
                  })}
                </div>
              )}
            </div>
          );
        })()}
        {player &&
          (!player.orgId || location.ownerOrgId !== player.orgId) &&
          (player.track === "outlaw" || player.arts.stealth >= 3) && (
            <button
              type="button"
              className="ir-plaque-btn"
              style={{ borderColor: "#7B3F2D" }}
              onClick={() => {
                onMutateState((draft) => {
                  const res = infiltrateCityUnrest(draft, location.id, draft.playerCharId);
                  playCue(res.ok ? "wood_clack" : "alert");
                  onSetFeedbackMsg(res.message);
                  return res.ok ? res.message : null;
                });
              }}
              data-testid="gov-infiltrate-btn"
            >
              {t("cityScroll.gov.infiltrateBtn")}
            </button>
          )}
        {DOMESTIC_QUICK_SPECS.map((btn) => {
          const doneToday = hasExecutedDomesticToday(state, location.id, btn.kind);
          return (
            <button
              key={btn.kind}
              type="button"
              className="ir-plaque-btn"
              disabled={doneToday}
              title={
                doneToday
                  ? t("sim:economy.domesticAlreadyToday", { loc: location.name })
                  : undefined
              }
              onClick={() => {
                onMutateState((draft) => {
                  const res = executeDomesticAction(
                    draft,
                    btn.kind,
                    location.id,
                    draft.playerCharId,
                    simHooks,
                    defaultNarrativeProvider
                  );
                  playCue(res.ok ? "seal_stamp" : "alert");
                  onSetFeedbackMsg(res.message);
                  return null;
                });
              }}
              data-testid={`gov-domestic-${btn.kind}`}
            >
              {t("cityScroll.gov.domesticQuickBtn", {
                label: t(`shared.domesticActions.${btn.kind}.title`),
                cost: btn.cost,
              })}
            </button>
          );
        })}
      </div>

      {player && (() => {
        const currentSeasonKey = state.year * 4 + Math.floor((state.month - 1) / 3);
        const reliefDoneThisSeason =
          state.lastPublicReliefSeasonByLoc?.[location.id] === currentSeasonKey;
        const reliefCosts = cfg.economy.sinks.disasterReliefCostTiers;
        const intelExp = state.regionalIntelUntilByRegion?.[location.regionId];
        const intelActiveDays =
          typeof intelExp === "number" && intelExp >= state.totalDays
            ? intelExp - state.totalDays
            : 0;
        const intelCost = cfg.economy.sinks.regionalIntelNetworkCost;
        return (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(min(260px, 100%), 1fr))",
              gap: 10,
            }}
          >
            {/* Personal Relief & Garrison Feast Sponsorship */}
            <div
              className="ir-aged-card"
              style={{
                padding: "10px 12px",
                display: "flex",
                flexDirection: "column",
                gap: 8,
                borderColor: "rgba(45, 106, 79, 0.36)",
              }}
              data-testid="hall-relief-section"
            >
              <strong style={{ fontSize: 13, color: "#2D4C3E" }}>
                {t("hall.reliefTitle")}
              </strong>
              {reliefDoneThisSeason ? (
                <span style={{ fontSize: 12, color: "#6A5F52" }}>
                  {t("hall.reliefCooldown")}
                </span>
              ) : (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  {([1, 2, 3] as const).map((tier) => {
                    const cost = reliefCosts[tier - 1] ?? 450;
                    const canAfford = player.wealth >= cost;
                    return (
                      <button
                        key={tier}
                        type="button"
                        className="ir-plaque-btn"
                        style={{ padding: "4px 9px", fontSize: 11.5 }}
                        disabled={!canAfford}
                        onClick={() => {
                          onMutateState((draft) => {
                            const res = sponsorPublicReliefOrFeast(
                              draft,
                              draft.playerCharId,
                              location.id,
                              tier
                            );
                            playCue(res.ok ? "seal_stamp" : "alert");
                            onSetFeedbackMsg(res.message ?? null);
                            return res.ok ? (res.message ?? null) : null;
                          });
                        }}
                        data-testid={`hall-relief-tier-${tier}`}
                      >
                        {t(`hall.reliefTier${tier}`)}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Regional Informant Network */}
            <div
              className="ir-aged-card"
              style={{
                padding: "10px 12px",
                display: "flex",
                flexDirection: "column",
                justifyContent: "space-between",
                gap: 8,
                borderColor: "rgba(184, 49, 42, 0.32)",
              }}
              data-testid="hall-intel-section"
            >
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: 6,
                  }}
                >
                  <strong style={{ fontSize: 13, color: "#8F221D" }}>
                    {t("hall.intelTitle")}
                  </strong>
                  {intelActiveDays > 0 && (
                    <span
                      className="ir-badge"
                      style={{ color: "#2D6A4F", borderColor: "#4B6D5B", fontSize: 11 }}
                      data-testid="hall-intel-active-badge"
                    >
                      {t("hall.intelActiveBadge", { days: intelActiveDays })}
                    </span>
                  )}
                </div>
                <span style={{ fontSize: 11.5, color: "#5B5146", lineHeight: 1.45 }}>
                  {t("hall.intelDesc")}
                </span>
              </div>
              <button
                type="button"
                className="ir-plaque-btn"
                style={{ alignSelf: "flex-start", padding: "4px 10px", fontSize: 11.5 }}
                disabled={intelActiveDays > 0 || player.wealth < intelCost}
                onClick={() => {
                  onMutateState((draft) => {
                    const res = establishRegionalIntelNetwork(
                      draft,
                      draft.playerCharId,
                      location.id
                    );
                    playCue(res.ok ? "seal_stamp" : "alert");
                    onSetFeedbackMsg(res.message ?? null);
                    return res.ok ? (res.message ?? null) : null;
                  });
                }}
                data-testid="hall-intel-btn"
              >
                {t("hall.intelBtn", { cost: intelCost })}
              </button>
            </div>
          </div>
        );
      })()}

      {onLaunchBattle &&
        hostileLocationTargets.length > 0 &&
        (() => {
          const campaignCheck = effectiveBattleTargetLocId
            ? canLaunchCampaign(state, state.playerCharId, effectiveBattleTargetLocId)
            : null;
          const targetObj = effectiveBattleTargetLocId
            ? state.locations[effectiveBattleTargetLocId]
            : undefined;
          const isOutnumbered = Boolean(
            campaignCheck?.ok &&
              targetObj &&
              targetObj.totalGarrison > 0 &&
              campaignCheck.committedTroops / targetObj.totalGarrison < 0.4
          );
          const commitLaunch = () => {
            if (!targetObj) return;
            const isSiege =
              targetObj.type === "city" ||
              targetObj.type === "pass" ||
              targetObj.type === "stronghold";
            setConfirmOutnumberedLaunch(false);
            onLaunchBattle(targetObj.id, isSiege);
          };
          return (
            <div
              className="ir-aged-card"
              style={{
                padding: "8px 10px",
                display: "flex",
                flexDirection: "column",
                gap: 6,
              }}
            >
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                <strong style={{ fontSize: 13 }}>{t("cityScroll.gov.campaignHeading")}</strong>
                <InkSelect
                  variant="paper"
                  value={effectiveBattleTargetLocId}
                  onChange={(val) => {
                    setBattleTargetLocId(val);
                    setConfirmOutnumberedLaunch(false);
                  }}
                  testId="gov-battle-target-select"
                  options={hostileLocationTargets.map((targetLoc) => ({
                    value: targetLoc.id,
                    label: t("cityScroll.gov.battleTargetOption", {
                      name: targetLoc.name,
                      org: targetLoc.ownerOrgId
                        ? state.organizations[targetLoc.ownerOrgId]?.name ?? t("shared.neutral")
                        : t("shared.neutral"),
                      garrison: targetLoc.totalGarrison,
                    }),
                  }))}
                />
                {!confirmOutnumberedLaunch ? (
                  <SealStampButton
                    label={t("cityScroll.gov.launchBattleBtn")}
                    disabled={!effectiveBattleTargetLocId || !campaignCheck?.ok}
                    onClick={() => {
                      if (isOutnumbered) {
                        playCue("alert");
                        setConfirmOutnumberedLaunch(true);
                        return;
                      }
                      commitLaunch();
                    }}
                    testId="gov-launch-battle-btn"
                  />
                ) : (
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                    <SealStampButton
                      label={t("cityScroll.gov.confirmOutnumberedBtn")}
                      onClick={commitLaunch}
                      testId="gov-confirm-launch-battle-btn"
                    />
                    <button
                      type="button"
                      className="ir-ink-btn"
                      onClick={() => {
                        playCue("wood_clack");
                        setConfirmOutnumberedLaunch(false);
                      }}
                    >
                      {t("cityScroll.gov.cancelOutnumberedBtn")}
                    </button>
                  </div>
                )}
              </div>
              {campaignCheck && (
                <div
                  style={{
                    fontSize: 11.5,
                    color: campaignCheck.ok ? "#2D4C3E" : "#8F221D",
                    fontWeight: 600,
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    gap: 6,
                  }}
                >
                  <span>
                    {campaignCheck.ok
                      ? t("cityScroll.gov.campaignStagingReady", {
                          staging: campaignCheck.stagingLocationName ?? "",
                          troops: campaignCheck.committedTroops,
                        })
                      : campaignCheck.reason}
                  </span>
                  {isOutnumbered && targetObj && (
                    <span
                      className="ir-badge"
                      style={{
                        backgroundColor: "#fae2dc",
                        borderColor: "#B8312A",
                        color: "#8F221D",
                        fontWeight: 700,
                      }}
                      data-testid="gov-force-disparity-badge"
                    >
                      {t("cityScroll.gov.forceDisparityBadge", {
                        ours: campaignCheck.committedTroops,
                        theirs: targetObj.totalGarrison,
                      })}
                    </span>
                  )}
                  {campaignCheck.ok && campaignCheck.isWinter && (
                    <span style={{ color: "#8F221D" }}>
                      · {t("cityScroll.gov.campaignWinterWarn")}
                    </span>
                  )}
                </div>
              )}
            </div>
          );
        })()}
    </div>
  );
};
