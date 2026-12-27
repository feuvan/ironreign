import React, { useMemo, useState } from "react";
import { playCue } from "../../../audio/pentatonicSynth";
import { useTranslation } from "../../../i18n";
import { getAdjacentLocationIds } from "../../../sim/battle";
import {
  appointLocationGovernor,
  bestowManualToMember,
  bidRegionalMonopoly,
  declareIndependenceOrUsurp,
  dispatchSubordinateExpedition,
  openOrgBranch,
  transferCityGarrison,
} from "../../../sim/career";
import { getEffectiveStats } from "../../../sim/characterStats";
import { getCharacterCommandCap } from "../../../sim/dayinCanon";
import type { Character, Location, Organization, WorldState } from "../../../sim/types";
import { InkSelect } from "../InkSelect";

export interface CouncilStrategicCommandsProps {
  state: WorldState;
  player: Character;
  playerOrg: Organization | undefined;
  isLeader: boolean;
  ownedLocations: Location[];
  orgOfficers: Character[];
  onMutateState: (updater: (draft: WorldState) => string | null) => void;
  onFeedback: (message: string, isError: boolean) => void;
}

export const CouncilStrategicCommands: React.FC<CouncilStrategicCommandsProps> = ({
  state,
  player,
  playerOrg,
  isLeader,
  ownedLocations,
  orgOfficers,
  onMutateState,
  onFeedback,
}) => {
  const { t } = useTranslation("city");
  const [confirmUsurp, setConfirmUsurp] = useState<boolean>(false);
  const [monopolyRegionId, setMonopolyRegionId] = useState<string>("");
  const [transferFromLocId, setTransferFromLocId] = useState<string>("");
  const [transferToLocId, setTransferToLocId] = useState<string>("");
  const [transferAmount, setTransferAmount] = useState<number>(600);
  const [governorLocId, setGovernorLocId] = useState<string>("");
  const [governorOfficerId, setGovernorOfficerId] = useState<string>("");
  const [expeditionStagingLocId, setExpeditionStagingLocId] = useState<string>("");
  const [expeditionTargetLocId, setExpeditionTargetLocId] = useState<string>("");
  const [expeditionOfficerId, setExpeditionOfficerId] = useState<string>("");
  const [bestowRecipientId, setBestowRecipientId] = useState<string>("");
  const [bestowCardId, setBestowCardId] = useState<string>("");
  const [showFoundInput, setShowFoundInput] = useState<boolean>(false);
  const [foundCustomName, setFoundCustomName] = useState<string>("");

  const allRegions = useMemo(
    () => Object.values(state.regions).sort((a, b) => a.id.localeCompare(b.id)),
    [state.regions]
  );

  const bestowRecipients = useMemo(() => {
    const map = new Map<string, Character>();
    for (const off of orgOfficers) map.set(off.id, off);
    for (const dId of player.discipleIds ?? []) {
      const ch = state.characters[dId];
      if (ch && ch.alive && ch.id !== player.id) map.set(ch.id, ch);
    }
    return Array.from(map.values());
  }, [player, orgOfficers, state.characters]);

  const effectiveMonopolyRegionId = allRegions.some((r) => r.id === monopolyRegionId)
    ? monopolyRegionId
    : state.locations[player.locationId]?.regionId ?? allRegions[0]?.id ?? "";

  const effectiveTransferFromId = ownedLocations.some((l) => l.id === transferFromLocId)
    ? transferFromLocId
    : ownedLocations[0]?.id ?? "";
  const effectiveTransferToId = ownedLocations.some(
    (l) => l.id === transferToLocId && l.id !== effectiveTransferFromId
  )
    ? transferToLocId
    : ownedLocations.find((l) => l.id !== effectiveTransferFromId)?.id ??
      ownedLocations[ownedLocations.length - 1]?.id ??
      "";

  const effectiveGovernorLocId = ownedLocations.some((l) => l.id === governorLocId)
    ? governorLocId
    : ownedLocations[0]?.id ?? "";
  const effectiveGovernorOfficerId = orgOfficers.some((o) => o.id === governorOfficerId)
    ? governorOfficerId
    : orgOfficers[0]?.id ?? "";

  const expeditionStagingCandidates = useMemo(
    () => ownedLocations.filter((l) => l.totalGarrison >= 600),
    [ownedLocations]
  );
  const effectiveExpeditionStagingId = expeditionStagingCandidates.some(
    (l) => l.id === expeditionStagingLocId
  )
    ? expeditionStagingLocId
    : expeditionStagingCandidates[0]?.id ?? "";

  const expeditionTargets = useMemo(() => {
    if (!effectiveExpeditionStagingId || !playerOrg) return [];
    const out: Location[] = [];
    for (const id of getAdjacentLocationIds(state, effectiveExpeditionStagingId)) {
      const loc = state.locations[id];
      if (!loc) continue;
      if (loc.ownerOrgId === playerOrg.id) continue;
      if (loc.ownerOrgId && playerOrg.allies.includes(loc.ownerOrgId)) continue;
      out.push(loc);
    }
    return out;
  }, [state, effectiveExpeditionStagingId, playerOrg]);

  const effectiveExpeditionTargetId = expeditionTargets.some(
    (l) => l.id === expeditionTargetLocId
  )
    ? expeditionTargetLocId
    : expeditionTargets[0]?.id ?? "";

  const expeditionGenerals = useMemo(
    () => orgOfficers.slice().sort((a, b) => b.stats.command - a.stats.command),
    [orgOfficers]
  );
  const effectiveExpeditionOfficerId = expeditionGenerals.some(
    (o) => o.id === expeditionOfficerId
  )
    ? expeditionOfficerId
    : expeditionGenerals[0]?.id ?? "";

  const effectiveBestowRecipientId = bestowRecipients.some(
    (r) => r.id === bestowRecipientId
  )
    ? bestowRecipientId
    : bestowRecipients[0]?.id ?? "";
  const effectiveBestowCardId = player.martialCards.includes(bestowCardId)
    ? bestowCardId
    : player.martialCards[0] ?? "";

  const monopolyGuard = (() => {
    if (!playerOrg) return { reason: null as string | null, cost: 900 };
    const rankAuth =
      state.tracks[player.track]?.ranks.find((r) => r.rank === player.rank)?.authority ?? [];
    const hasAuthority =
      isLeader ||
      player.rank >= 2 ||
      rankAuth.includes("monopoly_bid") ||
      rankAuth.includes("control_routes");
    const ownExpiry = playerOrg.monopolies?.[effectiveMonopolyRegionId];
    const rivalHolds = Object.values(state.organizations).some(
      (o) =>
        o.id !== playerOrg.id &&
        typeof o.monopolies?.[effectiveMonopolyRegionId] === "number" &&
        o.monopolies[effectiveMonopolyRegionId]! >= state.totalDays
    );
    const cost = rivalHolds ? 1350 : 900;
    let reason: string | null = null;
    if (!hasAuthority) reason = t("council.guards.monopolyNeedRank");
    else if (typeof ownExpiry === "number" && ownExpiry >= state.totalDays) {
      reason = t("council.guards.monopolyAlreadyHeld");
    } else if (player.wealth < cost && playerOrg.treasury < cost) {
      reason = t("council.guards.monopolyNoFunds", {
        cost,
        wealth: player.wealth,
        treasury: playerOrg.treasury,
      });
    }
    return { reason, cost };
  })();

  const deposedLeaderName =
    playerOrg?.leaderId && playerOrg.leaderId !== player.id
      ? state.characters[playerOrg.leaderId]?.name ?? playerOrg.name
      : playerOrg?.name ?? "";

  return (
    <div
      className="ir-aged-card"
      style={{ padding: 12, display: "flex", flexDirection: "column", gap: 10 }}
    >
      <strong style={{ fontSize: 13.5, color: "#2B251F" }}>
        {t("council.trackCommandTitle")}
      </strong>

      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        {playerOrg && (player.track === "merchant" || player.track === "sect") && (
          <button
            type="button"
            className="ir-plaque-btn"
            onClick={() => {
              onMutateState((draft) => {
                const p = draft.characters[draft.playerCharId]!;
                const res = openOrgBranch(draft, p.locationId, p.id);
                playCue(res.ok ? "seal_stamp" : "alert");
                onFeedback(res.message, !res.ok);
                return res.ok ? res.message : null;
              });
            }}
            data-testid="council-open-branch-btn"
          >
            {t("council.openBranchBtn")}
          </button>
        )}

        {playerOrg && player.track === "merchant" && allRegions.length > 0 && (
          <div style={{ display: "inline-flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
            <InkSelect
              variant="paper"
              compact
              value={effectiveMonopolyRegionId}
              onChange={(val) => setMonopolyRegionId(val)}
              testId="council-monopoly-region-select"
              options={allRegions.map((reg) => {
                const activeOwner = Object.values(state.organizations).find((o) => {
                  const exp = o.monopolies?.[reg.id];
                  return typeof exp === "number" && exp >= state.totalDays;
                });
                const status = !activeOwner
                  ? t("council.monopolyStatusOpen")
                  : activeOwner.id === playerOrg.id
                  ? t("council.monopolyStatusOurs")
                  : t("council.monopolyStatusRival", { org: activeOwner.name });
                return {
                  value: reg.id,
                  label: t("council.monopolyRegionOption", {
                    region: reg.name,
                    status,
                  }),
                };
              })}
            />
            <button
              type="button"
              className="ir-plaque-btn"
              disabled={Boolean(monopolyGuard.reason)}
              title={
                monopolyGuard.reason ??
                t("council.guards.monopolyCostHint", { cost: monopolyGuard.cost })
              }
              aria-describedby="council-monopoly-guard"
              onClick={() => {
                onMutateState((draft) => {
                  const p = draft.characters[draft.playerCharId]!;
                  const res = bidRegionalMonopoly(draft, effectiveMonopolyRegionId, p.id);
                  playCue(res.ok ? "abacus" : "alert");
                  onFeedback(res.message, !res.ok);
                  return res.ok ? res.message : null;
                });
              }}
              data-testid="council-bid-monopoly-btn"
            >
              {t("council.bidMonopolyDynamicBtn")}
            </button>
            <span
              id="council-monopoly-guard"
              style={{
                fontSize: 11,
                color: monopolyGuard.reason ? "#8F221D" : "#5B5146",
              }}
              data-testid="council-monopoly-guard"
            >
              {monopolyGuard.reason ??
                t("council.guards.monopolyCostHint", { cost: monopolyGuard.cost })}
            </span>
          </div>
        )}
      </div>

      {playerOrg && ownedLocations.length >= 2 && (isLeader || player.rank >= 3) && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
          <InkSelect
            variant="paper"
            compact
            value={effectiveTransferFromId}
            onChange={(val) => setTransferFromLocId(val)}
            testId="council-transfer-from-select"
            options={ownedLocations.map((loc) => ({
              value: loc.id,
              label: t("council.transferFromOption", {
                name: loc.name,
                garrison: loc.totalGarrison,
              }),
            }))}
          />
          <InkSelect
            variant="paper"
            compact
            value={effectiveTransferToId}
            onChange={(val) => setTransferToLocId(val)}
            testId="council-transfer-to-select"
            options={ownedLocations
              .filter((loc) => loc.id !== effectiveTransferFromId)
              .map((loc) => ({
                value: loc.id,
                label: t("council.transferToOption", {
                  name: loc.name,
                  garrison: loc.totalGarrison,
                }),
              }))}
          />
          <InkSelect
            variant="paper"
            compact
            value={String(transferAmount)}
            onChange={(val) => setTransferAmount(Number(val))}
            testId="council-transfer-amount-select"
            options={[300, 600, 1200].map((amt) => ({
              value: String(amt),
              label: t("council.transferAmountOption", { amount: amt }),
            }))}
          />
          <button
            type="button"
            className="ir-plaque-btn"
            onClick={() => {
              onMutateState((draft) => {
                if (!effectiveTransferFromId || !effectiveTransferToId) return null;
                const res = transferCityGarrison(
                  draft,
                  effectiveTransferFromId,
                  effectiveTransferToId,
                  transferAmount,
                  draft.playerCharId
                );
                playCue(res.ok ? "war_drum" : "alert");
                onFeedback(res.message, !res.ok);
                return res.ok ? res.message : null;
              });
            }}
            data-testid="council-transfer-garrison-btn"
          >
            {t("council.transferGarrisonExecBtn")}
          </button>
        </div>
      )}

      {playerOrg &&
        ownedLocations.length >= 1 &&
        orgOfficers.length >= 1 &&
        (isLeader || player.rank >= 3) && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
            <InkSelect
              variant="paper"
              compact
              value={effectiveGovernorLocId}
              onChange={(val) => setGovernorLocId(val)}
              testId="council-governor-loc-select"
              options={ownedLocations.map((loc) => ({
                value: loc.id,
                label: t("council.governorLocOption", {
                  name: loc.name,
                  ruler: loc.rulerCharId
                    ? state.characters[loc.rulerCharId]?.name ?? t("shared.none")
                    : t("shared.none"),
                }),
              }))}
            />
            <InkSelect
              variant="paper"
              compact
              value={effectiveGovernorOfficerId}
              onChange={(val) => setGovernorOfficerId(val)}
              testId="council-governor-officer-select"
              options={orgOfficers.map((off) => {
                const eff = getEffectiveStats(state, off);
                const cap = getCharacterCommandCap(state, off.id);
                const resentTag =
                  (off.officeResentment ?? 0) >= 60 ? ` ${t("council.canon.resentmentTag")}` : "";
                return {
                  value: off.id,
                  label: `${t("council.governorOfficerOption", {
                    name: off.name,
                    politics: eff.politics,
                    command: eff.command,
                  })} · ${t("council.canon.capShort", { cap })}${resentTag}`,
                };
              })}
            />
            <button
              type="button"
              className="ir-plaque-btn"
              onClick={() => {
                onMutateState((draft) => {
                  const res = appointLocationGovernor(
                    draft,
                    effectiveGovernorLocId,
                    effectiveGovernorOfficerId,
                    draft.playerCharId
                  );
                  playCue(res.ok ? "seal_stamp" : "alert");
                  onFeedback(res.message, !res.ok);
                  return res.ok ? res.message : null;
                });
              }}
              data-testid="council-appoint-governor-btn"
            >
              {t("council.appointGovernorBtn")}
            </button>
          </div>
        )}

      {playerOrg &&
        (player.track === "court" || player.track === "outlaw") &&
        expeditionStagingCandidates.length > 0 &&
        expeditionTargets.length > 0 &&
        expeditionGenerals.length > 0 &&
        (isLeader || player.rank >= 3) && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
            <InkSelect
              variant="paper"
              compact
              value={effectiveExpeditionStagingId}
              onChange={(val) => setExpeditionStagingLocId(val)}
              testId="council-expedition-staging-select"
              options={expeditionStagingCandidates.map((loc) => ({
                value: loc.id,
                label: t("council.transferFromOption", {
                  name: loc.name,
                  garrison: loc.totalGarrison,
                }),
              }))}
            />
            <InkSelect
              variant="paper"
              compact
              value={effectiveExpeditionTargetId}
              onChange={(val) => setExpeditionTargetLocId(val)}
              testId="council-expedition-target-select"
              options={expeditionTargets.map((loc) => ({
                value: loc.id,
                label: t("council.expeditionTargetOption", {
                  name: loc.name,
                  garrison: loc.totalGarrison,
                }),
              }))}
            />
            <InkSelect
              variant="paper"
              compact
              value={effectiveExpeditionOfficerId}
              onChange={(val) => setExpeditionOfficerId(val)}
              testId="council-expedition-officer-select"
              options={expeditionGenerals.map((off) => {
                const eff = getEffectiveStats(state, off);
                const cap = getCharacterCommandCap(state, off.id);
                const resentTag =
                  (off.officeResentment ?? 0) >= 60 ? ` ${t("council.canon.resentmentTag")}` : "";
                return {
                  value: off.id,
                  label: `${t("council.expeditionOfficerOption", {
                    name: off.name,
                    command: eff.command,
                    martial: eff.martial,
                  })} · ${t("council.canon.capShort", { cap })}${resentTag}`,
                };
              })}
            />
            <button
              type="button"
              className="ir-plaque-btn"
              onClick={() => {
                onMutateState((draft) => {
                  const res = dispatchSubordinateExpedition(
                    draft,
                    effectiveExpeditionStagingId,
                    effectiveExpeditionTargetId,
                    effectiveExpeditionOfficerId,
                    draft.playerCharId
                  );
                  playCue(res.ok ? "war_drum" : "alert");
                  onFeedback(res.message, !res.ok);
                  return res.ok ? res.message : null;
                });
              }}
              data-testid="council-dispatch-expedition-btn"
            >
              {t("council.dispatchExpeditionBtn")}
            </button>
          </div>
        )}

      {player.track === "sect" &&
        player.martialCards.length > 0 &&
        bestowRecipients.length > 0 &&
        (isLeader || player.rank >= 3 || (player.discipleIds?.length ?? 0) > 0) && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
            <InkSelect
              variant="paper"
              compact
              value={effectiveBestowRecipientId}
              onChange={(val) => setBestowRecipientId(val)}
              testId="council-bestow-member-select"
              options={bestowRecipients.map((m) => ({
                value: m.id,
                label: t("council.bestowMemberOption", {
                  name: m.name,
                  martial: getEffectiveStats(state, m).martial,
                }),
              }))}
            />
            <InkSelect
              variant="paper"
              compact
              value={effectiveBestowCardId}
              onChange={(val) => setBestowCardId(val)}
              testId="council-bestow-skill-select"
              options={player.martialCards.map((cid) => ({
                value: cid,
                label: t("council.bestowSkillOption", {
                  name: state.martialCards[cid]?.name ?? cid,
                }),
              }))}
            />
            <button
              type="button"
              className="ir-plaque-btn"
              onClick={() => {
                onMutateState((draft) => {
                  const res = bestowManualToMember(
                    draft,
                    effectiveBestowRecipientId,
                    effectiveBestowCardId,
                    draft.playerCharId
                  );
                  playCue(res.ok ? "guqin_pluck" : "alert");
                  onFeedback(res.message, !res.ok);
                  return res.ok ? res.message : null;
                });
              }}
              data-testid="council-bestow-manual-btn"
            >
              {t("council.bestowManualBtn")}
            </button>
          </div>
        )}

      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        {playerOrg && !isLeader && !confirmUsurp && (
          <div style={{ display: "inline-flex", flexDirection: "column", gap: 3 }}>
            <button
              type="button"
              className="ir-plaque-btn"
              style={{ borderColor: "#B8312A" }}
              disabled={player.rank < 3}
              title={
                player.rank < 3
                  ? t("council.guards.usurpLockedRank", { rank: player.rank })
                  : t("council.guards.usurpHint")
              }
              aria-describedby="council-usurp-hint"
              onClick={() => {
                playCue("wood_clack");
                setConfirmUsurp(true);
              }}
              data-testid="council-usurp-btn"
            >
              {t("council.usurpBtn")}
            </button>
            <span
              id="council-usurp-hint"
              style={{ fontSize: 11, color: player.rank < 3 ? "#8F221D" : "#5B5146" }}
              data-testid="council-usurp-hint"
            >
              {player.rank < 3
                ? t("council.guards.usurpLockedRank", { rank: player.rank })
                : t("council.guards.usurpHint")}
            </span>
          </div>
        )}
        {playerOrg && !isLeader && confirmUsurp && (
          <div
            role="alertdialog"
            aria-label={t("council.usurpBtn")}
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: 6,
              alignItems: "center",
              padding: "6px 8px",
              border: "1px solid rgba(184,49,42,0.55)",
              borderRadius: 4,
              background: "rgba(184,49,42,0.07)",
            }}
            data-testid="council-usurp-confirm-box"
          >
            <span style={{ fontSize: 12, color: "#8F221D", fontWeight: 600, flex: "1 1 220px" }}>
              {t("council.guards.usurpConfirmWarn", { leader: deposedLeaderName })}
            </span>
            <button
              type="button"
              className="ir-ink-btn"
              style={{ background: "#B8312A", color: "#fff8eb", borderColor: "#8F221D" }}
              onClick={() => {
                setConfirmUsurp(false);
                onMutateState((draft) => {
                  const res = declareIndependenceOrUsurp(
                    draft,
                    "usurp",
                    undefined,
                    draft.playerCharId
                  );
                  playCue(res.ok ? "seal_stamp" : "alert");
                  onFeedback(res.message, !res.ok);
                  return res.ok ? res.message : null;
                });
              }}
              data-testid="council-confirm-usurp-btn"
            >
              {t("council.guards.usurpConfirmBtn")}
            </button>
            <button
              type="button"
              className="ir-ink-btn"
              onClick={() => {
                playCue("wood_clack");
                setConfirmUsurp(false);
              }}
              data-testid="council-cancel-usurp-btn"
            >
              {t("council.guards.cancelBtn")}
            </button>
          </div>
        )}
        {!isLeader && !showFoundInput && (
          <button
            type="button"
            className="ir-plaque-btn"
            style={{ borderColor: "#c89d42" }}
            onClick={() => {
              playCue("wood_clack");
              setShowFoundInput(true);
            }}
            data-testid="council-found-faction-btn"
          >
            {t("council.foundFactionBtn")}
          </button>
        )}
        {!isLeader && showFoundInput && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
            <input
              className="ir-input"
              style={{ width: 200 }}
              maxLength={16}
              placeholder={t("council.foundNamePlaceholder")}
              value={foundCustomName}
              onChange={(e) => setFoundCustomName(e.target.value)}
              data-testid="council-found-name-input"
            />
            <button
              type="button"
              className="ir-plaque-btn"
              style={{ borderColor: "#c89d42" }}
              onClick={() => {
                onMutateState((draft) => {
                  const res = declareIndependenceOrUsurp(
                    draft,
                    "found_faction",
                    foundCustomName.trim() || undefined,
                    draft.playerCharId
                  );
                  playCue(res.ok ? "war_drum" : "alert");
                  onFeedback(res.message, !res.ok);
                  if (res.ok) {
                    setShowFoundInput(false);
                    setFoundCustomName("");
                  }
                  return res.ok ? res.message : null;
                });
              }}
              data-testid="council-confirm-found-faction-btn"
            >
              {t("council.foundConfirmBtn")}
            </button>
            <button
              type="button"
              className="ir-ink-btn"
              onClick={() => {
                playCue("wood_clack");
                setShowFoundInput(false);
              }}
            >
              {t("council.foundCancelBtn")}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
