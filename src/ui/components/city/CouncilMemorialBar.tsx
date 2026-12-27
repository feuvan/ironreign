import React, { useMemo, useState } from "react";
import { playCue } from "../../../audio/pentatonicSynth";
import { useTranslation } from "../../../i18n";
import { getAdjacentLocationIds } from "../../../sim/battle";
import { getCharacterMerit } from "../../../sim/career";
import { defaultNarrativeProvider } from "../../../sim/narrative";
import { submitMemorialWithCourtDebate } from "../../../sim/rhetoric";
import { getActionDay } from "../../../sim/stateStore";
import type {
  Character,
  Location,
  MemorialKind,
  Organization,
  WorldState,
} from "../../../sim/types";
import { InkSelect } from "../InkSelect";
import { SealStampButton } from "../SealStampButton";

export interface CouncilMemorialBarProps {
  state: WorldState;
  player: Character;
  playerOrg: Organization;
  ownedLocations: Location[];
  onMutateState: (updater: (draft: WorldState) => string | null) => void;
  onFeedback: (message: string, isError: boolean) => void;
}

const MEMORIAL_KINDS: readonly MemorialKind[] = [
  "tiger_tally_campaign",
  "sponsor_entry",
  "relief_transfer",
  "request_governorship",
];

function getMemorialCounselCost(kind: MemorialKind): number {
  switch (kind) {
    case "tiger_tally_campaign":
      return 4;
    case "sponsor_entry":
      return 3;
    case "relief_transfer":
      return 2;
    case "request_governorship":
      return 3;
  }
}

export const CouncilMemorialBar: React.FC<CouncilMemorialBarProps> = ({
  state,
  player,
  playerOrg,
  ownedLocations,
  onMutateState,
  onFeedback,
}) => {
  const { t } = useTranslation(["city", "sim"]);
  const [kind, setKind] = useState<MemorialKind>("tiger_tally_campaign");
  const [stagingLocId, setStagingLocId] = useState<string>("");
  const [targetLocId, setTargetLocId] = useState<string>("");
  const [nomineeId, setNomineeId] = useState<string>("");

  const stagingCandidates = useMemo(() => {
    const withGarrison = ownedLocations.filter((l) => l.totalGarrison >= 600);
    return withGarrison.length > 0 ? withGarrison : ownedLocations;
  }, [ownedLocations]);

  const effectiveStagingId = stagingCandidates.some((l) => l.id === stagingLocId)
    ? stagingLocId
    : stagingCandidates[0]?.id ?? "";

  const campaignTargets = useMemo(() => {
    const adjIds = effectiveStagingId
      ? new Set(getAdjacentLocationIds(state, effectiveStagingId))
      : new Set<string>();
    return Object.values(state.locations)
      .filter((loc) => {
        if (loc.ownerOrgId === playerOrg.id) return false;
        if (loc.ownerOrgId && playerOrg.allies.includes(loc.ownerOrgId)) return false;
        return true;
      })
      .sort((a, b) => {
        const aAdj = adjIds.has(a.id) ? 0 : 1;
        const bAdj = adjIds.has(b.id) ? 0 : 1;
        if (aAdj !== bAdj) return aAdj - bAdj;
        return a.totalGarrison - b.totalGarrison || a.id.localeCompare(b.id);
      });
  }, [state, effectiveStagingId, playerOrg]);

  const governorshipTargets = useMemo(
    () =>
      ownedLocations.filter(
        (l) => l.id !== playerOrg.hqLocationId && l.rulerCharId !== player.id
      ),
    [ownedLocations, playerOrg.hqLocationId, player.id]
  );

  const nomineeCandidates = useMemo(() => {
    return Object.values(state.characters)
      .filter((c) => {
        if (!c.alive || c.id === player.id) return false;
        if (!c.orgId) return true;
        return c.orgId === playerOrg.id && c.rank < 3;
      })
      .sort((a, b) => {
        const aLocal = a.locationId === player.locationId ? 0 : 1;
        const bLocal = b.locationId === player.locationId ? 0 : 1;
        if (aLocal !== bLocal) return aLocal - bLocal;
        return b.affinityToPlayer - a.affinityToPlayer || a.id.localeCompare(b.id);
      });
  }, [state.characters, player.id, player.locationId, playerOrg.id]);

  const activeTargetList =
    kind === "tiger_tally_campaign"
      ? campaignTargets
      : kind === "relief_transfer"
      ? ownedLocations
      : kind === "request_governorship"
      ? governorshipTargets
      : [];

  const effectiveTargetLocId = activeTargetList.some((l) => l.id === targetLocId)
    ? targetLocId
    : activeTargetList[0]?.id ?? "";

  const effectiveNomineeId = nomineeCandidates.some((c) => c.id === nomineeId)
    ? nomineeId
    : nomineeCandidates[0]?.id ?? "";

  const counselPoints = player.counselPoints ?? 0;
  const counselCost = getMemorialCounselCost(kind);
  const merit = getCharacterMerit(state, player.id);
  const lastDay = getActionDay(state, `memorial_cd_${player.id}`);
  const cdDaysLeft =
    typeof lastDay === "number" && state.totalDays - lastDay < 15
      ? Math.max(1, 15 - (state.totalDays - lastDay))
      : 0;

  const isRankLocked = player.rank < 1;
  const hasFunds = counselPoints >= counselCost || merit >= 80;
  const hasSelection =
    kind === "sponsor_entry"
      ? Boolean(effectiveNomineeId)
      : kind === "tiger_tally_campaign"
      ? Boolean(effectiveStagingId && effectiveTargetLocId)
      : Boolean(effectiveTargetLocId);

  const submitDisabled =
    isRankLocked ||
    Boolean(state.pendingCourtMemorial) ||
    cdDaysLeft > 0 ||
    !hasFunds ||
    !hasSelection;

  const kindLabel = (k: MemorialKind): string => {
    switch (k) {
      case "tiger_tally_campaign":
        return t("council.memorial.kinds.tiger_tally_campaign");
      case "sponsor_entry":
        return t("council.memorial.kinds.sponsor_entry");
      case "relief_transfer":
        return t("council.memorial.kinds.relief_transfer");
      case "request_governorship":
        return t("council.memorial.kinds.request_governorship");
    }
  };

  const kindDesc = (k: MemorialKind): string => {
    switch (k) {
      case "tiger_tally_campaign":
        return t("council.memorial.descs.tiger_tally_campaign");
      case "sponsor_entry":
        return t("council.memorial.descs.sponsor_entry");
      case "relief_transfer":
        return t("council.memorial.descs.relief_transfer");
      case "request_governorship":
        return t("council.memorial.descs.request_governorship");
    }
  };

  return (
    <div
      className="ir-aged-card"
      style={{
        padding: 12,
        display: "flex",
        flexDirection: "column",
        gap: 9,
        borderColor: "rgba(184, 49, 42, 0.45)",
      }}
      data-testid="council-memorial-bar"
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
        <strong style={{ fontSize: 14, color: "#8F221D" }}>
          {t("council.memorial.heading")}
        </strong>
        <span style={{ fontSize: 11.5, color: "#5B5146" }}>
          {t("council.memorial.costHint", {
            counsel: counselCost,
            current: counselPoints,
            merit: 80,
          })}
        </span>
      </div>

      {isRankLocked ? (
        <div style={{ fontSize: 12.5, color: "#5B5146" }}>
          {t("council.memorial.lockedHint")}
        </div>
      ) : (
        <>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {MEMORIAL_KINDS.map((k) => (
              <button
                key={k}
                type="button"
                className={`ir-ink-btn ${kind === k ? "active" : ""}`}
                style={{ fontSize: 12, padding: "4px 9px" }}
                onClick={() => {
                  playCue("wood_clack");
                  setKind(k);
                }}
                data-testid={`council-memorial-kind-${k}`}
              >
                {kindLabel(k)}
              </button>
            ))}
          </div>

          <div style={{ fontSize: 12, color: "#4E463D" }}>{kindDesc(kind)}</div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
            {kind === "tiger_tally_campaign" && (
              <>
                <InkSelect
                  variant="paper"
                  compact
                  value={effectiveStagingId}
                  onChange={(v) => setStagingLocId(v)}
                  testId="council-memorial-staging-select"
                  options={stagingCandidates.map((loc) => ({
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
                  value={effectiveTargetLocId}
                  onChange={(v) => setTargetLocId(v)}
                  testId="council-memorial-target-select"
                  options={campaignTargets.map((loc) => ({
                    value: loc.id,
                    label: t("council.expeditionTargetOption", {
                      name: loc.name,
                      garrison: loc.totalGarrison,
                    }),
                  }))}
                />
              </>
            )}

            {kind === "sponsor_entry" && (
              <InkSelect
                variant="paper"
                compact
                value={effectiveNomineeId}
                onChange={(v) => setNomineeId(v)}
                testId="council-memorial-nominee-select"
                options={nomineeCandidates.map((c) => ({
                  value: c.id,
                  label: t("council.memorial.nomineeOption", {
                    name: c.name,
                    rank: c.orgId === playerOrg.id ? c.rank : 0,
                    affinity: c.affinityToPlayer,
                  }),
                }))}
              />
            )}

            {(kind === "relief_transfer" || kind === "request_governorship") && (
              <InkSelect
                variant="paper"
                compact
                value={effectiveTargetLocId}
                onChange={(v) => setTargetLocId(v)}
                testId="council-memorial-target-select"
                options={activeTargetList.map((loc) => ({
                  value: loc.id,
                  label: t("council.governorLocOption", {
                    name: loc.name,
                    ruler: loc.rulerCharId
                      ? state.characters[loc.rulerCharId]?.name ?? t("shared.none")
                      : t("shared.none"),
                  }),
                }))}
              />
            )}

            <SealStampButton
              label={t("council.memorial.submitBtn")}
              disabled={submitDisabled}
              onClick={() => {
                onMutateState((draft) => {
                  const res = submitMemorialWithCourtDebate(
                    draft,
                    {
                      kind,
                      ...(kind === "tiger_tally_campaign"
                        ? {
                            stagingLocationId: effectiveStagingId,
                            targetLocationId: effectiveTargetLocId,
                          }
                        : kind === "sponsor_entry"
                        ? { nomineeCharId: effectiveNomineeId }
                        : { targetLocationId: effectiveTargetLocId }),
                    },
                    undefined,
                    defaultNarrativeProvider
                  );
                  playCue(
                    res.ok ? (res.approvedImmediately ? "seal_stamp" : "war_drum") : "alert"
                  );
                  onFeedback(res.message, !res.ok);
                  return res.ok ? res.message : null;
                });
              }}
              testId="council-submit-memorial-btn"
            />
          </div>

          {cdDaysLeft > 0 && (
            <div style={{ fontSize: 11.5, color: "#8F221D" }}>
              {t("sim:career.memorialCooldown", { days: cdDaysLeft })}
            </div>
          )}
          {!hasFunds && cdDaysLeft === 0 && (
            <div style={{ fontSize: 11.5, color: "#8F221D" }}>
              {t("sim:career.memorialNeedCounselOrMerit", {
                counsel: counselCost,
                merit: 80,
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
};
