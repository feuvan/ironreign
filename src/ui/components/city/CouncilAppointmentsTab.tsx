import React, { useEffect, useMemo, useState } from "react";
import { playCue } from "../../../audio/pentatonicSynth";
import { useTranslation } from "../../../i18n";
import {
  acceptBlackIronBountyContract,
  advanceFactionPeerage,
  appointFactionOffice,
  bestowTreasureToSubordinate,
  changeTrack,
  claimImperialMerchantCharter,
  grantConcurrentTitle,
  grantCustomHonorific,
  grantDharmaJadeSlip,
  grantHonoraryAccolade,
  grantOrRequestAutonomousFief,
  grantPurpleGoldAttire,
  holdNineProvincesSwordSummit,
  issueSafeConductBanner,
  MAX_CONCURRENT_TITLES,
  previewConcurrentTitle,
  previewRelieveCommandCompliance,
  previewTrackTransition,
  relieveOfficerCommandWithPeerage,
  requestPeacefulAbdication,
  sponsorSubordinatePromotion,
  supplyBorderGrainForSaltVoucher,
  type TrackTransitionMode,
} from "../../../sim/career";
import {
  ACCOLADES_BY_TRACK,
  FACTION_OFFICES_BY_TRACK,
  getAccoladeModifiers,
  getCharacterCommandCap,
  getFactionOfficeModifiers,
  isImperialCourtOrg,
  isSovereignGrantableAccolade,
  PEERAGE_REQUIREMENTS,
  resolveAccoladeTitle,
  resolveEffectiveFactionOfficeId,
  resolveFactionOfficeTitle,
  resolveLocationSettlementKind,
  resolvePeerageTitle,
} from "../../../sim/dayinCanon";
import type {
  Character,
  FactionOfficeId,
  HonoraryAccoladeId,
  Location,
  Organization,
  PeerageTier,
  TrackId,
  WorldState,
} from "../../../sim/types";
import { InkSelect } from "../InkSelect";
import { SealStampButton } from "../SealStampButton";

export interface CouncilAppointmentsTabProps {
  state: WorldState;
  player: Character;
  playerOrg: Organization | undefined;
  isSovereign: boolean;
  merit: number;
  ownedLocations: Location[];
  orgOfficers: Character[];
  onMutateState: (updater: (draft: WorldState) => string | null) => void;
  onFeedback: (message: string, isError: boolean) => void;
}

const TRACK_IDS: TrackId[] = ["court", "sect", "merchant", "outlaw"];

export const CouncilAppointmentsTab: React.FC<CouncilAppointmentsTabProps> = ({
  state,
  player,
  playerOrg,
  isSovereign,
  merit,
  ownedLocations,
  orgOfficers,
  onMutateState,
  onFeedback,
}) => {
  const { t } = useTranslation("city");

  // Sovereign appointment & patronage state
  const [peeragePrefixInput, setPeeragePrefixInput] = useState<string>("");
  const [selectedOfficerId, setSelectedOfficerId] = useState<string>("");
  const [selectedOfficeId, setSelectedOfficeId] = useState<string>("");
  const [selectedAccoladeId, setSelectedAccoladeId] = useState<string>("");
  const [customPrefixInput, setCustomPrefixInput] = useState<string>("");
  const [selectedSubordinateId, setSelectedSubordinateId] = useState<string>("");
  const [selectedTreasureId, setSelectedTreasureId] = useState<string>("");
  const [relieveStipend, setRelieveStipend] = useState<number>(600);
  const [confirmRelieve, setConfirmRelieve] = useState<boolean>(false);

  // Non-sovereign pillar state
  const [sponsorTargetId, setSponsorTargetId] = useState<string>("");
  const [fiefLocationId, setFiefLocationId] = useState<string>("");

  // Four-track specials state
  const [frontierLocId, setFrontierLocId] = useState<string>("");
  const [imperialCourtOrgId, setImperialCourtOrgId] = useState<string>("");
  const [dharmaRecipientId, setDharmaRecipientId] = useState<string>("");
  const [bountyTargetLocId, setBountyTargetLocId] = useState<string>("");
  const [safeConductRegionId, setSafeConductRegionId] = useState<string>("");

  // Preserved concurrent titles & track transitions state
  const [confirmTrackChange, setConfirmTrackChange] = useState<boolean>(false);

  const otherOrgs = useMemo(() => {
    return Object.values(state.organizations)
      .filter((o) => o.id !== player.orgId)
      .sort((a, b) => a.track.localeCompare(b.track) || a.name.localeCompare(b.name));
  }, [state.organizations, player.orgId]);

  const [concurrentTargetOrgId, setConcurrentTargetOrgId] = useState<string>(
    () => otherOrgs[0]?.id ?? ""
  );
  const [targetTrack, setTargetTrack] = useState<TrackId>(() => {
    if (!player.orgId) return player.track;
    return TRACK_IDS.find((tr) => tr !== player.track) ?? "sect";
  });

  const targetTrackOrgs = useMemo(() => {
    return Object.values(state.organizations)
      .filter((o) => o.track === targetTrack)
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [state.organizations, targetTrack]);

  const [targetOrgId, setTargetOrgId] = useState<string>(() => targetTrackOrgs[0]?.id ?? "");

  useEffect(() => {
    if (!concurrentTargetOrgId && otherOrgs[0]) {
      setConcurrentTargetOrgId(otherOrgs[0].id);
    }
  }, [concurrentTargetOrgId, otherOrgs]);

  useEffect(() => {
    if (!targetTrackOrgs.some((o) => o.id === targetOrgId)) {
      setTargetOrgId(targetTrackOrgs[0]?.id ?? "");
    }
  }, [targetTrackOrgs, targetOrgId]);

  const allSameOrgMembers = useMemo(() => {
    if (!playerOrg) return [];
    return [player, ...orgOfficers];
  }, [player, playerOrg, orgOfficers]);

  const effectiveOfficerId = allSameOrgMembers.some((c) => c.id === selectedOfficerId)
    ? selectedOfficerId
    : orgOfficers[0]?.id ?? player.id;
  const selectedOfficer = state.characters[effectiveOfficerId] ?? player;

  const trackOffices = playerOrg ? FACTION_OFFICES_BY_TRACK[playerOrg.track] : [];
  const effectiveOfficeId =
    selectedOfficeId === "" || trackOffices.includes(selectedOfficeId as FactionOfficeId)
      ? selectedOfficeId
      : trackOffices[0] ?? "";

  const trackAccolades = playerOrg
    ? ACCOLADES_BY_TRACK[playerOrg.track].filter(isSovereignGrantableAccolade)
    : [];
  const effectiveAccoladeId =
    selectedAccoladeId === "" ||
    trackAccolades.includes(selectedAccoladeId as HonoraryAccoladeId)
      ? selectedAccoladeId
      : trackAccolades[0] ?? "";

  const effectiveSubordinateId = orgOfficers.some((c) => c.id === selectedSubordinateId)
    ? selectedSubordinateId
    : orgOfficers[0]?.id ?? "";
  const selectedSubordinate = effectiveSubordinateId
    ? state.characters[effectiveSubordinateId]
    : undefined;

  const uniquePlayerTreasures = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{ id: string; name: string }> = [];
    for (const id of player.treasures) {
      if (seen.has(id)) continue;
      seen.add(id);
      list.push({ id, name: state.items[id]?.name ?? id });
    }
    return list;
  }, [player.treasures, state.items]);

  const effectiveTreasureId = uniquePlayerTreasures.some((it) => it.id === selectedTreasureId)
    ? selectedTreasureId
    : uniquePlayerTreasures[0]?.id ?? "";

  const relievePreview = selectedSubordinate
    ? previewRelieveCommandCompliance(state, selectedSubordinate.id, relieveStipend)
    : null;

  // Non-sovereign sponsor candidates
  const sponsorCandidates = useMemo(() => {
    if (!playerOrg) return [];
    const maxRank = Math.max(0, player.rank - 2);
    return Object.values(state.characters)
      .filter((c) => {
        if (!c.alive || c.id === player.id) return false;
        if (!c.orgId) return c.locationId === player.locationId;
        return c.orgId === playerOrg.id && c.rank <= maxRank && c.rank < 3;
      })
      .sort((a, b) => b.affinityToPlayer - a.affinityToPlayer || a.id.localeCompare(b.id));
  }, [state.characters, player.id, player.locationId, player.rank, playerOrg]);

  const effectiveSponsorTargetId = sponsorCandidates.some((c) => c.id === sponsorTargetId)
    ? sponsorTargetId
    : sponsorCandidates[0]?.id ?? "";

  // Autonomous fief candidates (non-HQ owned cities)
  const fiefCandidates = useMemo(() => {
    if (!playerOrg) return [];
    return ownedLocations
      .filter((l) => l.id !== playerOrg.hqLocationId)
      .sort((a, b) => {
        const aSelf = a.rulerCharId === player.id ? 0 : 1;
        const bSelf = b.rulerCharId === player.id ? 0 : 1;
        if (aSelf !== bSelf) return aSelf - bSelf;
        return a.id.localeCompare(b.id);
      });
  }, [ownedLocations, playerOrg, player.id]);

  const effectiveFiefLocationId = fiefCandidates.some((l) => l.id === fiefLocationId)
    ? fiefLocationId
    : fiefCandidates[0]?.id ?? "";

  // Four-track special targets
  const frontierCourtLocations = useMemo(() => {
    return Object.values(state.locations)
      .filter((loc) => {
        const owner = loc.ownerOrgId ? state.organizations[loc.ownerOrgId] : undefined;
        if (owner?.track !== "court") return false;
        const kind = resolveLocationSettlementKind(loc);
        return (
          kind === "pass" ||
          kind === "state" ||
          kind === "river_fort" ||
          loc.type === "pass" ||
          loc.type === "ferry" ||
          loc.tags.includes("frontier") ||
          loc.tags.includes("border") ||
          loc.tags.includes("fortress")
        );
      })
      .sort((a, b) => a.id.localeCompare(b.id));
  }, [state.locations, state.organizations]);

  const effectiveFrontierLocId = frontierCourtLocations.some((l) => l.id === frontierLocId)
    ? frontierLocId
    : frontierCourtLocations[0]?.id ?? "";

  const courtOrgs = useMemo(
    () =>
      Object.values(state.organizations)
        .filter((o) => o.track === "court" && (!playerOrg || !o.atWarWith.includes(playerOrg.id)))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [state.organizations, playerOrg]
  );

  const effectiveImperialCourtOrgId = courtOrgs.some((o) => o.id === imperialCourtOrgId)
    ? imperialCourtOrgId
    : courtOrgs[0]?.id ?? "";

  const dharmaCandidates = useMemo(() => {
    const map = new Map<string, Character>();
    for (const off of orgOfficers) map.set(off.id, off);
    for (const dId of player.discipleIds ?? []) {
      const ch = state.characters[dId];
      if (ch && ch.alive && ch.id !== player.id) map.set(ch.id, ch);
    }
    return Array.from(map.values());
  }, [orgOfficers, player.discipleIds, player.id, state.characters]);

  const effectiveDharmaRecipientId = dharmaCandidates.some((c) => c.id === dharmaRecipientId)
    ? dharmaRecipientId
    : dharmaCandidates[0]?.id ?? "";

  const bountyTargetLocations = useMemo(() => {
    return Object.values(state.locations)
      .filter((l) => l.ownerOrgId && l.ownerOrgId !== player.orgId)
      .sort((a, b) => b.prosperity - a.prosperity || a.id.localeCompare(b.id));
  }, [state.locations, player.orgId]);

  const effectiveBountyTargetLocId = bountyTargetLocations.some(
    (l) => l.id === bountyTargetLocId
  )
    ? bountyTargetLocId
    : bountyTargetLocations[0]?.id ?? "";

  const allRegions = useMemo(
    () => Object.values(state.regions).sort((a, b) => a.id.localeCompare(b.id)),
    [state.regions]
  );

  const effectiveSafeConductRegionId = allRegions.some((r) => r.id === safeConductRegionId)
    ? safeConductRegionId
    : state.locations[player.locationId]?.regionId ?? allRegions[0]?.id ?? "";

  // Concurrent titles & track transition helpers
  const transitionMode: TrackTransitionMode = (() => {
    if (player.track === "outlaw" && targetTrack === "court") return "zhaoan";
    if (player.track === "court" && targetTrack === "sect") return "retire";
    if (targetTrack === "outlaw" && player.track !== "outlaw") return "outlaw";
    return "switch";
  })();

  const transitionPreviewMode = {
    mode: transitionMode,
    label: t(`council.transitions.${transitionMode}.label`),
    desc: t(`council.transitions.${transitionMode}.desc`),
  };

  const concurrentPreview = concurrentTargetOrgId
    ? previewConcurrentTitle(state, player.id, concurrentTargetOrgId)
    : null;
  const concurrentGuardReason: string | null = (() => {
    const target = concurrentTargetOrgId ? state.organizations[concurrentTargetOrgId] : undefined;
    if (!target) return t("council.guards.concurrentNoTarget");
    if (player.concurrentTitles.some((ct) => ct.orgId === target.id)) {
      return t("council.guards.concurrentHeld", { org: target.name });
    }
    if (player.concurrentTitles.length >= MAX_CONCURRENT_TITLES) {
      return t("council.guards.concurrentCap", { max: MAX_CONCURRENT_TITLES });
    }
    if (
      playerOrg &&
      (playerOrg.atWarWith.includes(target.id) || (playerOrg.relations[target.id] ?? 0) < -25)
    ) {
      return t("council.guards.concurrentHostile", { org: target.name });
    }
    const cost = concurrentPreview?.cost ?? 0;
    if (cost === 0 && player.rank < 1 && player.fame < 150) {
      return t("council.guards.concurrentNeedPrestige", { fame: 150 });
    }
    if (cost > 0 && player.wealth < cost) {
      return t("council.guards.concurrentNoFunds", { cost, wealth: player.wealth });
    }
    return null;
  })();

  const currentPeerageTier = Math.max(
    0,
    Math.min(4, Math.round(playerOrg?.peerageTier ?? 0))
  ) as PeerageTier;
  const nextPeerageTier = (
    currentPeerageTier < 4 ? currentPeerageTier + 1 : 4
  ) as PeerageTier;
  const nextPeerageReq = PEERAGE_REQUIREMENTS[nextPeerageTier];
  const isImperialOrg = Boolean(playerOrg && isImperialCourtOrg(state, playerOrg.id));
  const peerageBlocked =
    !playerOrg ||
    isImperialOrg ||
    currentPeerageTier >= 4 ||
    ownedLocations.length < nextPeerageReq.minLocations ||
    player.fame < nextPeerageReq.minFame ||
    (playerOrg.treasury < nextPeerageReq.silverCost && player.wealth < nextPeerageReq.silverCost);

  const effectivePlayerOfficeId = resolveEffectiveFactionOfficeId(state, player);
  const playerAccoladeMods = getAccoladeModifiers(player.honoraryAccolade);
  const playerOfficeMods = getFactionOfficeModifiers(effectivePlayerOfficeId);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {/* 1. Sovereign Section: Peerage, Unique Offices, Accolades, Custom Prefix, Rewards & Recall */}
      {isSovereign && playerOrg && (
        <div
          className="ir-aged-card"
          style={{ padding: 12, display: "flex", flexDirection: "column", gap: 12 }}
          data-testid="council-sovereign-appointments"
        >
          <h3 style={{ margin: 0, fontSize: 15, color: "#8F221D" }}>
            {t("council.canon.sovereignHeading")}
          </h3>

          {/* Peerage Petition (藩爵与劝进表) */}
          <div
            style={{
              padding: "9px 11px",
              borderRadius: 4,
              background: "rgba(43, 37, 31, 0.05)",
              border: "1px solid rgba(196, 154, 62, 0.45)",
              display: "flex",
              flexDirection: "column",
              gap: 7,
            }}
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
              <strong style={{ fontSize: 13.5 }}>
                {t("council.canon.peerageTitle", {
                  current: resolvePeerageTitle(state, playerOrg) || t("shared.none"),
                })}
              </strong>
              <span style={{ fontSize: 12, color: "#5B5146" }}>
                {t("council.canon.peerageHoldings", {
                  owned: ownedLocations.length,
                  fame: player.fame,
                })}
              </span>
            </div>
            {!isImperialOrg && currentPeerageTier < 4 ? (
              <>
                <div style={{ fontSize: 12, color: "#4E463D" }}>
                  {t("council.canon.peerageNextReq", {
                    locations: nextPeerageReq.minLocations,
                    fame: nextPeerageReq.minFame,
                    cost: nextPeerageReq.silverCost,
                    capBonus: nextPeerageReq.sovereignCommandCapBonus,
                  })}
                </div>
                {nextPeerageTier >= 3 && (
                  <div style={{ fontSize: 11.5, color: "#8F221D", fontWeight: 600 }}>
                    {t("council.canon.peerageCoalitionWarn")}
                  </div>
                )}
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                  <input
                    className="ir-input"
                    style={{ width: 150 }}
                    maxLength={12}
                    placeholder={t("council.canon.peeragePrefixPlaceholder")}
                    value={peeragePrefixInput}
                    onChange={(e) => setPeeragePrefixInput(e.target.value)}
                    data-testid="council-peerage-prefix-input"
                  />
                  <SealStampButton
                    label={t("council.canon.advancePeerageBtn")}
                    disabled={peerageBlocked}
                    onClick={() => {
                      onMutateState((draft) => {
                        const res = advanceFactionPeerage(
                          draft,
                          peeragePrefixInput.trim() || undefined,
                          draft.playerCharId
                        );
                        playCue(res.ok ? "seal_stamp" : "alert");
                        onFeedback(res.message, !res.ok);
                        if (res.ok) setPeeragePrefixInput("");
                        return res.ok ? res.message : null;
                      });
                    }}
                    testId="council-advance-peerage-btn"
                  />
                </div>
              </>
            ) : (
              <div style={{ fontSize: 12, color: "#2D4C3E", fontWeight: 600 }}>
                {isImperialOrg
                  ? t("council.canon.peerageImperialNote")
                  : t("council.canon.peerageMaxNote")}
              </div>
            )}
          </div>

          {/* Unique Faction Offices, Accolades & Custom 1-2 Char Honorific */}
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 8,
              paddingTop: 4,
              borderTop: "1px dashed rgba(43,37,31,0.2)",
            }}
          >
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
              <strong style={{ fontSize: 13 }}>{t("council.canon.officeAppointHeading")}</strong>
              <InkSelect
                variant="paper"
                compact
                value={effectiveOfficerId}
                onChange={(v) => setSelectedOfficerId(v)}
                testId="council-office-officer-select"
                options={allSameOrgMembers.map((m) => {
                  const cap = getCharacterCommandCap(state, m.id);
                  const resent =
                    (m.officeResentment ?? 0) >= 60 ? ` ${t("council.canon.resentmentTag")}` : "";
                  return {
                    value: m.id,
                    label: `${m.name} (R${m.rank} · ${t("council.canon.capShort", { cap })})${resent}`,
                  };
                })}
              />
              {(selectedOfficer.officeResentment ?? 0) >= 60 && (
                <span
                  className="ir-badge"
                  style={{
                    color: "#8F221D",
                    borderColor: "#B8312A",
                    backgroundColor: "#f9e3d8",
                    fontWeight: 700,
                  }}
                  data-testid={`officer-resentment-badge-${selectedOfficer.id}`}
                >
                  {t("council.canon.resentmentChip")}
                </span>
              )}
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
              <InkSelect
                variant="paper"
                compact
                value={effectiveOfficeId}
                onChange={(v) => setSelectedOfficeId(v)}
                testId="council-office-select"
                options={[
                  { value: "", label: t("council.canon.revokeOfficeOption") },
                  ...trackOffices.map((oid) => {
                    const holderId = playerOrg.officeHolders?.[oid];
                    const holderName = holderId ? state.characters[holderId]?.name : null;
                    return {
                      value: oid,
                      label: holderName
                        ? `${resolveFactionOfficeTitle(oid, playerOrg.track)} (${holderName})`
                        : resolveFactionOfficeTitle(oid, playerOrg.track),
                    };
                  }),
                ]}
              />
              <button
                type="button"
                className="ir-plaque-btn"
                onClick={() => {
                  onMutateState((draft) => {
                    const res = appointFactionOffice(
                      draft,
                      effectiveOfficerId,
                      effectiveOfficeId ? (effectiveOfficeId as FactionOfficeId) : null,
                      draft.playerCharId
                    );
                    playCue(res.ok ? "seal_stamp" : "alert");
                    onFeedback(res.message, !res.ok);
                    return res.ok ? res.message : null;
                  });
                }}
                data-testid="council-appoint-office-btn"
              >
                {t("council.canon.appointOfficeBtn")}
              </button>

              <InkSelect
                variant="paper"
                compact
                value={effectiveAccoladeId}
                onChange={(v) => setSelectedAccoladeId(v)}
                testId="council-accolade-select"
                options={[
                  { value: "", label: t("council.canon.revokeAccoladeOption") },
                  ...trackAccolades.map((aid) => ({
                    value: aid,
                    label: resolveAccoladeTitle(aid),
                  })),
                ]}
              />
              <button
                type="button"
                className="ir-plaque-btn"
                onClick={() => {
                  onMutateState((draft) => {
                    const res = grantHonoraryAccolade(
                      draft,
                      effectiveOfficerId,
                      effectiveAccoladeId ? (effectiveAccoladeId as HonoraryAccoladeId) : null,
                      draft.playerCharId
                    );
                    playCue(res.ok ? "seal_stamp" : "alert");
                    onFeedback(res.message, !res.ok);
                    return res.ok ? res.message : null;
                  });
                }}
                data-testid="council-grant-accolade-btn"
              >
                {t("council.canon.grantAccoladeBtn")}
              </button>
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
              <input
                className="ir-input"
                style={{ width: 170 }}
                maxLength={12}
                placeholder={t("council.canon.customPrefixPlaceholder")}
                value={customPrefixInput}
                onChange={(e) => setCustomPrefixInput(e.target.value)}
                data-testid="council-custom-prefix-input"
              />
              <button
                type="button"
                className="ir-ink-btn"
                onClick={() => {
                  onMutateState((draft) => {
                    const res = grantCustomHonorific(
                      draft,
                      effectiveOfficerId,
                      customPrefixInput.trim() || null,
                      draft.playerCharId
                    );
                    playCue(res.ok ? "seal_stamp" : "alert");
                    onFeedback(res.message, !res.ok);
                    if (res.ok) setCustomPrefixInput("");
                    return res.ok ? res.message : null;
                  });
                }}
                data-testid="council-grant-prefix-btn"
              >
                {t("council.canon.grantPrefixBtn")}
              </button>
              <button
                type="button"
                className="ir-plaque-btn"
                style={{ borderColor: "#e6c16c" }}
                disabled={selectedOfficer.grantedPurpleGold === true}
                onClick={() => {
                  onMutateState((draft) => {
                    const res = grantPurpleGoldAttire(
                      draft,
                      effectiveOfficerId,
                      draft.playerCharId
                    );
                    playCue(res.ok ? "seal_stamp" : "alert");
                    onFeedback(res.message, !res.ok);
                    return res.ok ? res.message : null;
                  });
                }}
                data-testid="council-grant-purple-btn"
              >
                {t("council.canon.grantPurpleBtn")}
              </button>
            </div>
          </div>

          {/* Bestow Treasure & Recall Command with Peerage (当堂赐宝 / 召入京华·释符晋爵) */}
          {orgOfficers.length > 0 && (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 8,
                paddingTop: 8,
                borderTop: "1px dashed rgba(43,37,31,0.2)",
              }}
            >
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                <strong style={{ fontSize: 13 }}>{t("council.canon.graceAndRecallHeading")}</strong>
                <InkSelect
                  variant="paper"
                  compact
                  value={effectiveSubordinateId}
                  onChange={(v) => {
                    setSelectedSubordinateId(v);
                    setConfirmRelieve(false);
                  }}
                  testId="council-subordinate-select"
                  options={orgOfficers.map((o) => ({
                    value: o.id,
                    label: `${o.name} (R${o.rank}${
                      (o.officeResentment ?? 0) >= 60 ? ` ${t("council.canon.resentmentTag")}` : ""
                    })`,
                  }))}
                />
                {uniquePlayerTreasures.length > 0 && (
                  <>
                    <InkSelect
                      variant="paper"
                      compact
                      value={effectiveTreasureId}
                      onChange={(v) => setSelectedTreasureId(v)}
                      testId="council-treasure-select"
                      options={uniquePlayerTreasures.map((it) => ({
                        value: it.id,
                        label: it.name,
                      }))}
                    />
                    <button
                      type="button"
                      className="ir-plaque-btn"
                      onClick={() => {
                        onMutateState((draft) => {
                          const res = bestowTreasureToSubordinate(
                            draft,
                            effectiveSubordinateId,
                            effectiveTreasureId,
                            draft.playerCharId
                          );
                          playCue(res.ok ? "seal_stamp" : "alert");
                          onFeedback(res.message, !res.ok);
                          return res.ok ? res.message : null;
                        });
                      }}
                      data-testid="council-bestow-treasure-btn"
                    >
                      {t("council.canon.bestowTreasureBtn")}
                    </button>
                  </>
                )}
              </div>

              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                <InkSelect
                  variant="paper"
                  compact
                  value={String(relieveStipend)}
                  onChange={(v) => setRelieveStipend(Number(v))}
                  testId="council-relieve-stipend-select"
                  options={[300, 600, 1000].map((amt) => ({
                    value: String(amt),
                    label: t("council.canon.relieveStipendOption", { amount: amt }),
                  }))}
                />
                {relievePreview && (
                  <span
                    className="ir-badge"
                    style={{
                      color:
                        relievePreview.riskBand === "loyal"
                          ? "#244736"
                          : relievePreview.riskBand === "wavering"
                          ? "#8A5A1A"
                          : "#8F221D",
                      borderColor:
                        relievePreview.riskBand === "loyal"
                          ? "#4b7a62"
                          : relievePreview.riskBand === "wavering"
                          ? "#c89d42"
                          : "#b8312a",
                    }}
                    data-testid="council-relieve-risk-badge"
                  >
                    {relievePreview.riskBand === "loyal"
                      ? t("council.canon.relieveRiskLoyal")
                      : relievePreview.riskBand === "wavering"
                      ? t("council.canon.relieveRiskWavering")
                      : t("council.canon.relieveRiskDefiant")}
                  </span>
                )}
                {!confirmRelieve ? (
                  <button
                    type="button"
                    className="ir-plaque-btn"
                    style={{ borderColor: "#B8312A" }}
                    onClick={() => {
                      playCue("wood_clack");
                      setConfirmRelieve(true);
                    }}
                    data-testid="council-relieve-command-btn"
                  >
                    {t("council.canon.relieveCommandBtn")}
                  </button>
                ) : (
                  <div style={{ display: "inline-flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="ir-ink-btn"
                      style={{ background: "#B8312A", color: "#fff8eb", borderColor: "#8F221D" }}
                      onClick={() => {
                        setConfirmRelieve(false);
                        onMutateState((draft) => {
                          const res = relieveOfficerCommandWithPeerage(
                            draft,
                            effectiveSubordinateId,
                            relieveStipend,
                            draft.playerCharId
                          );
                          playCue(res.ok && res.complied ? "seal_stamp" : "war_drum");
                          onFeedback(res.message, !res.ok || !res.complied);
                          return res.ok ? res.message : null;
                        });
                      }}
                      data-testid="council-confirm-relieve-btn"
                    >
                      {t("council.canon.confirmRelieveBtn")}
                    </button>
                    <button
                      type="button"
                      className="ir-ink-btn"
                      onClick={() => setConfirmRelieve(false)}
                    >
                      {t("council.guards.cancelBtn")}
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* 2. Non-Sovereign Pillar Section: Sponsor, Autonomous Fief & Peaceful Abdication */}
      {!isSovereign && playerOrg && (
        <div
          className="ir-aged-card"
          style={{ padding: 12, display: "flex", flexDirection: "column", gap: 10 }}
          data-testid="council-pillar-actions"
        >
          <h3 style={{ margin: 0, fontSize: 15, color: "#2D4C3E" }}>
            {t("council.canon.pillarHeading")}
          </h3>

          {/* Co-Liable Patronage (推毂保举) */}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
            <InkSelect
              variant="paper"
              compact
              value={effectiveSponsorTargetId}
              onChange={(v) => setSponsorTargetId(v)}
              testId="council-sponsor-target-select"
              options={sponsorCandidates.map((c) => ({
                value: c.id,
                label: `${c.name} (${c.orgId === playerOrg.id ? `R${c.rank}` : t("shared.unaffiliated")})`,
              }))}
            />
            <button
              type="button"
              className="ir-plaque-btn"
              disabled={player.rank < 3 || !effectiveSponsorTargetId}
              title={
                player.rank < 3
                  ? t("council.canon.sponsorNeedRankHint")
                  : t("council.canon.sponsorCoLiabilityHint")
              }
              onClick={() => {
                onMutateState((draft) => {
                  const res = sponsorSubordinatePromotion(
                    draft,
                    effectiveSponsorTargetId,
                    draft.playerCharId
                  );
                  playCue(res.ok ? "seal_stamp" : "alert");
                  onFeedback(res.message, !res.ok);
                  return res.ok ? res.message : null;
                });
              }}
              data-testid="council-sponsor-promo-btn"
            >
              {t("council.canon.sponsorPromoBtn")}
            </button>
            <span style={{ fontSize: 11.5, color: "#5B5146" }}>
              {t("council.canon.sponsorCoLiabilityHint")}
            </span>
          </div>

          {/* Autonomous Fief & Peaceful Abdication */}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
            {fiefCandidates.length > 0 && (
              <InkSelect
                variant="paper"
                compact
                value={effectiveFiefLocationId}
                onChange={(v) => setFiefLocationId(v)}
                testId="council-fief-location-select"
                options={fiefCandidates.map((l) => ({
                  value: l.id,
                  label: t("council.governorLocOption", {
                    name: l.name,
                    ruler: l.rulerCharId
                      ? state.characters[l.rulerCharId]?.name ?? t("shared.none")
                      : t("shared.none"),
                  }),
                }))}
              />
            )}
            <button
              type="button"
              className="ir-plaque-btn"
              disabled={player.rank < 3 || !effectiveFiefLocationId}
              title={t("council.canon.requestFiefHint")}
              onClick={() => {
                onMutateState((draft) => {
                  const res = grantOrRequestAutonomousFief(
                    draft,
                    effectiveFiefLocationId,
                    draft.playerCharId,
                    undefined,
                    draft.playerCharId
                  );
                  playCue(res.ok ? "seal_stamp" : "alert");
                  onFeedback(res.message, !res.ok);
                  return res.ok ? res.message : null;
                });
              }}
              data-testid="council-request-fief-btn"
            >
              {t("council.canon.requestFiefBtn")}
            </button>

            <button
              type="button"
              className="ir-plaque-btn"
              style={{ borderColor: "#c89d42" }}
              disabled={player.rank < 4}
              title={t("council.canon.peacefulAbdicationHint")}
              onClick={() => {
                onMutateState((draft) => {
                  const res = requestPeacefulAbdication(draft, draft.playerCharId);
                  playCue(res.ok ? "seal_stamp" : "alert");
                  onFeedback(res.message, !res.ok);
                  return res.ok ? res.message : null;
                });
              }}
              data-testid="council-peaceful-abdication-btn"
            >
              {t("council.canon.peacefulAbdicationBtn")}
            </button>
          </div>
        </div>
      )}

      {/* 3. Four-Track Da Yin Specials (四脉专属大胤行规) */}
      <div
        className="ir-aged-card"
        style={{ padding: 12, display: "flex", flexDirection: "column", gap: 9 }}
        data-testid="council-track-specials"
      >
        <h3 style={{ margin: 0, fontSize: 15 }}>{t("council.canon.trackSpecialsHeading")}</h3>

        {player.track === "merchant" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ fontSize: 12, color: "#4E463D" }}>
              {t("council.canon.merchantVoucherStatus", {
                count: player.saltVoucherCount ?? 0,
              })}
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
              <InkSelect
                variant="paper"
                compact
                value={effectiveFrontierLocId}
                onChange={(v) => setFrontierLocId(v)}
                testId="council-frontier-loc-select"
                options={frontierCourtLocations.map((l) => ({
                  value: l.id,
                  label: l.name,
                }))}
              />
              <button
                type="button"
                className="ir-plaque-btn"
                disabled={!effectiveFrontierLocId}
                onClick={() => {
                  onMutateState((draft) => {
                    const res = supplyBorderGrainForSaltVoucher(
                      draft,
                      effectiveFrontierLocId,
                      400,
                      draft.playerCharId
                    );
                    playCue(res.ok ? "abacus" : "alert");
                    onFeedback(res.message, !res.ok);
                    return res.ok ? res.message : null;
                  });
                }}
                data-testid="council-border-grain-voucher-btn"
              >
                {t("council.canon.borderGrainVoucherBtn")}
              </button>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
              <InkSelect
                variant="paper"
                compact
                value={effectiveImperialCourtOrgId}
                onChange={(v) => setImperialCourtOrgId(v)}
                testId="council-imperial-court-select"
                options={courtOrgs.map((o) => ({
                  value: o.id,
                  label: o.name,
                }))}
              />
              <button
                type="button"
                className="ir-plaque-btn"
                style={{ borderColor: "#e6c16c" }}
                disabled={!effectiveImperialCourtOrgId}
                onClick={() => {
                  onMutateState((draft) => {
                    const res = claimImperialMerchantCharter(
                      draft,
                      effectiveImperialCourtOrgId,
                      1500,
                      draft.playerCharId
                    );
                    playCue(res.ok ? "seal_stamp" : "alert");
                    onFeedback(res.message, !res.ok);
                    return res.ok ? res.message : null;
                  });
                }}
                data-testid="council-imperial-merchant-btn"
              >
                {t("council.canon.imperialMerchantBtn")}
              </button>
            </div>
          </div>
        )}

        {player.track === "sect" && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
            {dharmaCandidates.length > 0 && (
              <InkSelect
                variant="paper"
                compact
                value={effectiveDharmaRecipientId}
                onChange={(v) => setDharmaRecipientId(v)}
                testId="council-dharma-recipient-select"
                options={dharmaCandidates.map((c) => ({
                  value: c.id,
                  label: `${c.name} (R${c.rank})`,
                }))}
              />
            )}
            <button
              type="button"
              className="ir-plaque-btn"
              disabled={!effectiveDharmaRecipientId}
              onClick={() => {
                onMutateState((draft) => {
                  const res = grantDharmaJadeSlip(
                    draft,
                    effectiveDharmaRecipientId,
                    draft.playerCharId
                  );
                  playCue(res.ok ? "seal_stamp" : "alert");
                  onFeedback(res.message, !res.ok);
                  return res.ok ? res.message : null;
                });
              }}
              data-testid="council-dharma-slip-btn"
            >
              {t("council.canon.dharmaSlipBtn")}
            </button>
            <button
              type="button"
              className="ir-plaque-btn"
              style={{ borderColor: "#c89d42" }}
              onClick={() => {
                onMutateState((draft) => {
                  const res = holdNineProvincesSwordSummit(draft, draft.playerCharId);
                  playCue(res.ok && res.won ? "seal_stamp" : "blade_clash");
                  onFeedback(res.message, !res.ok);
                  return res.ok ? res.message : null;
                });
              }}
              data-testid="council-sword-summit-btn"
            >
              {t("council.canon.swordSummitBtn")}
            </button>
          </div>
        )}

        {player.track === "outlaw" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
              <InkSelect
                variant="paper"
                compact
                value={effectiveBountyTargetLocId}
                onChange={(v) => setBountyTargetLocId(v)}
                testId="council-black-iron-loc-select"
                options={bountyTargetLocations.map((l) => ({
                  value: l.id,
                  label: `${l.name} (${state.organizations[l.ownerOrgId ?? ""]?.name ?? ""})`,
                }))}
              />
              <button
                type="button"
                className="ir-plaque-btn"
                style={{ borderColor: "#B8312A" }}
                disabled={!effectiveBountyTargetLocId}
                onClick={() => {
                  onMutateState((draft) => {
                    const targetLoc = draft.locations[effectiveBountyTargetLocId];
                    if (!targetLoc?.ownerOrgId) return null;
                    const res = acceptBlackIronBountyContract(
                      draft,
                      targetLoc.ownerOrgId,
                      targetLoc.id,
                      null,
                      draft.playerCharId
                    );
                    playCue(res.ok ? "seal_stamp" : "alert");
                    onFeedback(res.message, !res.ok);
                    return res.ok ? res.message : null;
                  });
                }}
                data-testid="council-black-iron-bounty-btn"
              >
                {t("council.canon.blackIronBountyBtn")}
              </button>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
              <InkSelect
                variant="paper"
                compact
                value={effectiveSafeConductRegionId}
                onChange={(v) => setSafeConductRegionId(v)}
                testId="council-safe-conduct-region-select"
                options={allRegions.map((r) => ({
                  value: r.id,
                  label: r.name,
                }))}
              />
              <button
                type="button"
                className="ir-plaque-btn"
                style={{ borderColor: "#c89d42" }}
                disabled={!effectiveSafeConductRegionId}
                onClick={() => {
                  onMutateState((draft) => {
                    const res = issueSafeConductBanner(
                      draft,
                      effectiveSafeConductRegionId,
                      240,
                      draft.playerCharId
                    );
                    playCue(res.ok ? "seal_stamp" : "alert");
                    onFeedback(res.message, !res.ok);
                    return res.ok ? res.message : null;
                  });
                }}
                data-testid="council-safe-conduct-banner-btn"
              >
                {t("council.canon.safeConductBannerBtn")}
              </button>
            </div>
          </div>
        )}

        {player.track === "court" && (
          <div style={{ fontSize: 12.5, color: "#4E463D", lineHeight: 1.55 }}>
            {t("council.canon.courtAccoladeSummary", {
              accolade: resolveAccoladeTitle(player.honoraryAccolade) || t("shared.none"),
              office:
                resolveFactionOfficeTitle(effectivePlayerOfficeId, player.track) ||
                t("shared.none"),
              rhetoricDef: playerAccoladeMods.rhetoricDefenseBonus,
              duelSpirit: playerAccoladeMods.duelOpeningSpiritBonus,
              morale: playerAccoladeMods.campaignMoraleBonus,
              capBonus:
                playerAccoladeMods.commandCapBonus + playerOfficeMods.commandCapBonus,
            })}
          </div>
        )}
      </div>

      {/* 4. Preserved Cross-Track Concurrent Titles */}
      <div className="ir-aged-card" style={{ padding: 12 }}>
        <h3 style={{ margin: "0 0 8px 0", fontSize: 15 }}>{t("council.concurrentHeading")}</h3>
        {player.concurrentTitles.length === 0 ? (
          <div style={{ fontSize: 13, color: "#5B5146" }}>{t("council.concurrentEmpty")}</div>
        ) : (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {player.concurrentTitles.map((ct) => (
              <div
                key={`${ct.orgId}_${ct.titleName}`}
                className="ir-woodblock-panel"
                style={{ padding: "6px 10px", fontSize: 12 }}
              >
                <strong>{ct.titleName}</strong> ·{" "}
                {state.organizations[ct.orgId]?.name ?? ct.orgId}
                {t("council.concurrentStipend", { stipend: ct.stipend })}
              </div>
            ))}
          </div>
        )}

        <div
          style={{
            marginTop: 12,
            paddingTop: 10,
            borderTop: "1px solid rgba(43,37,31,0.2)",
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: 10,
          }}
        >
          <label htmlFor="concurrent-org-select" style={{ fontSize: 13, fontWeight: 700 }}>
            {t("council.concurrentOrgLabel")}
          </label>
          <InkSelect
            id="concurrent-org-select"
            variant="paper"
            value={concurrentTargetOrgId}
            options={otherOrgs.map((org) => ({
              value: org.id,
              label: `[${t(`shared.tracks.${org.track}`)}] ${org.name}`,
            }))}
            onChange={(v) => setConcurrentTargetOrgId(v)}
            testId="council-concurrent-org-select"
          />
          {(() => {
            const concPreview = concurrentPreview;
            const btnLabel =
              concPreview && concPreview.cost > 0
                ? t("council.concurrentGrantWithCost", {
                    title: concPreview.titleName,
                    cost: concPreview.cost,
                  })
                : player.track === "merchant"
                ? t("council.concurrentGrantMerchant")
                : t("council.concurrentGrantOther");
            return (
              <>
                <SealStampButton
                  label={btnLabel}
                  disabled={!concurrentTargetOrgId || Boolean(concurrentGuardReason)}
                  onClick={() => {
                    onMutateState((draft) => {
                      const res = grantConcurrentTitle(
                        draft,
                        draft.playerCharId,
                        concurrentTargetOrgId
                      );
                      onFeedback(res.message, !res.ok);
                      if (!res.ok) playCue("alert");
                      return res.ok ? res.message : null;
                    });
                  }}
                  testId="council-grant-concurrent-btn"
                />
                {concurrentGuardReason && (
                  <span
                    role="note"
                    style={{ fontSize: 11.5, color: "#8F221D", fontWeight: 600 }}
                    data-testid="council-concurrent-guard"
                  >
                    {concurrentGuardReason}
                  </span>
                )}
              </>
            );
          })()}
        </div>
      </div>

      {/* 5. Preserved Primary Track Transition */}
      <div className="ir-aged-card" style={{ padding: 12 }}>
        <h3 style={{ margin: "0 0 8px 0", fontSize: 15 }}>{t("council.transitionHeading")}</h3>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
          {TRACK_IDS.map((tr) => (
            <button
              key={tr}
              type="button"
              className={`ir-ink-btn ${targetTrack === tr ? "active" : ""}`}
              onClick={() => {
                playCue("wood_clack");
                setConfirmTrackChange(false);
                setTargetTrack(tr);
              }}
              data-testid={`council-track-opt-${tr}`}
            >
              {t(`shared.tracks.${tr}`)}
            </button>
          ))}
        </div>

        {(() => {
          const trackDef = state.tracks[targetTrack];
          if (!trackDef) return null;
          return (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(145px, 1fr))",
                gap: 6,
                marginBottom: 10,
              }}
            >
              {trackDef.ranks.map((rDef) => {
                const isCurrent = player.track === targetTrack && player.rank === rDef.rank;
                return (
                  <div
                    key={rDef.rank}
                    style={{
                      padding: "6px 8px",
                      borderRadius: 4,
                      border: `1px solid ${isCurrent ? "#B8312A" : "rgba(110,88,58,0.3)"}`,
                      background: isCurrent
                        ? "rgba(184,49,42,0.08)"
                        : "rgba(255,250,240,0.6)",
                      fontSize: 11.5,
                      lineHeight: 1.45,
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        fontWeight: 700,
                        color: isCurrent ? "#8F221D" : "#2b231b",
                      }}
                    >
                      <span>{rDef.title}</span>
                      <span>R{rDef.rank}</span>
                    </div>
                    <div style={{ fontSize: 10.5, color: "#6E5A3E" }}>
                      {t("council.ladderStipend", { stipend: rDef.stipend })}
                    </div>
                    <div style={{ fontSize: 10.5, color: "#4E463D", marginTop: 2 }}>
                      {rDef.authority
                        .map((a) => t(`council.authorities.${a}`, { defaultValue: a }))
                        .join(" · ")}
                    </div>
                  </div>
                );
              })}
            </div>
          );
        })()}

        <div style={{ fontSize: 13, color: "#4E463D", marginBottom: 6 }}>
          {t("council.transitionModeLabel")}
          <strong>{transitionPreviewMode.label}</strong> — {transitionPreviewMode.desc}
        </div>
        {(() => {
          const rankPrev = previewTrackTransition(state, player.id, targetTrack);
          return (
            <div
              style={{
                fontSize: 12,
                color: rankPrev.toRank < rankPrev.fromRank ? "#8F221D" : "#2D4C3E",
                fontWeight: 600,
                marginBottom: 10,
              }}
            >
              {t("council.transitionRankWarn", {
                fromRank: rankPrev.fromRank,
                toRank: rankPrev.toRank,
                toTitle: rankPrev.toTitle,
              })}
            </div>
          );
        })()}

        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
          <label htmlFor="transition-org-select" style={{ fontSize: 13, fontWeight: 700 }}>
            {t("council.transitionOrgLabel")}
          </label>
          <InkSelect
            id="transition-org-select"
            variant="paper"
            value={targetOrgId}
            options={targetTrackOrgs.map((org) => ({
              value: org.id,
              label: t("council.transitionOrgOption", {
                name: org.name,
                hq: state.locations[org.hqLocationId]?.name ?? org.hqLocationId,
              }),
            }))}
            onChange={(v) => {
              setConfirmTrackChange(false);
              setTargetOrgId(v);
            }}
            testId="council-transition-org-select"
          />
          <SealStampButton
            label={t("council.transitionBtn", { label: transitionPreviewMode.label })}
            disabled={!targetOrgId || targetOrgId === player.orgId || confirmTrackChange}
            onClick={() => {
              playCue("wood_clack");
              setConfirmTrackChange(true);
            }}
            testId="council-change-track-btn"
          />
        </div>
        {confirmTrackChange && targetOrgId && targetOrgId !== player.orgId && (
          <div
            role="alertdialog"
            aria-label={t("council.transitionBtn", { label: transitionPreviewMode.label })}
            style={{
              marginTop: 10,
              display: "flex",
              flexWrap: "wrap",
              gap: 6,
              alignItems: "center",
              padding: "6px 8px",
              border: "1px solid rgba(184,49,42,0.55)",
              borderRadius: 4,
              background: "rgba(184,49,42,0.07)",
            }}
            data-testid="council-track-confirm-box"
          >
            <span style={{ fontSize: 12, color: "#8F221D", fontWeight: 600, flex: "1 1 220px" }}>
              {t("council.guards.trackConfirmWarn", {
                org: playerOrg?.name ?? t("council.wandererFallback"),
                merit,
              })}
            </span>
            <button
              type="button"
              className="ir-ink-btn"
              style={{ background: "#B8312A", color: "#fff8eb", borderColor: "#8F221D" }}
              onClick={() => {
                setConfirmTrackChange(false);
                onMutateState((draft) => {
                  const res = changeTrack(draft, draft.playerCharId, targetTrack, targetOrgId);
                  onFeedback(res.message, !res.ok);
                  if (!res.ok) playCue("alert");
                  return res.ok ? res.message : null;
                });
              }}
              data-testid="council-confirm-change-track-btn"
            >
              {t("council.guards.trackConfirmBtn")}
            </button>
            <button
              type="button"
              className="ir-ink-btn"
              onClick={() => {
                playCue("wood_clack");
                setConfirmTrackChange(false);
              }}
              data-testid="council-cancel-change-track-btn"
            >
              {t("council.guards.cancelBtn")}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
