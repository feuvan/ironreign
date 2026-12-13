import React, { useEffect, useMemo, useState } from "react";
import { playCue } from "../../audio/pentatonicSynth";
import {
  acceptCouncilMission,
  canPromote,
  changeTrack,
  closeCouncil,
  completeCouncilMission,
  getActiveCouncilMission,
  getCharacterMerit,
  getPromotionThreshold,
  getRankTitle,
  getTotalStipend,
  grantConcurrentTitle,
  issueDelegationPolicy,
  openCouncil,
  promoteCharacter,
  type CouncilSession,
  type TrackTransitionMode,
} from "../../sim/career";
import { defaultNarrativeProvider } from "../../sim/narrative";
import type { DelegationPolicy, TrackId, WorldState } from "../../sim/types";
import { PortraitCanvas } from "./PortraitCanvas";
import { SealStampButton } from "./SealStampButton";

export interface CouncilModalProps {
  state: WorldState;
  onMutateState: (updater: (draft: WorldState) => string | null) => void;
  onClose: () => void;
}

const POLICY_OPTIONS: Array<{ id: DelegationPolicy; label: string; desc: string }> = [
  { id: "develop_economy", label: "发展农商", desc: "月增繁荣、府库与仓粮" },
  { id: "prepare_war", label: "整军备战", desc: "征训地方守卒、整饬军备" },
  { id: "recruit_talent", label: "招贤纳士", desc: "礼遇本地俊彦、提升好感" },
  { id: "maintain_order", label: "稳固治安", desc: "巡防清肃盗匪、稳固民心" },
];

const MISSION_CATEGORY_LABEL: Record<string, string> = {
  trade: "行商筹饷",
  bandit_hunt: "剿匪除恶",
  persuade: "游说纵横",
  domestic: "整饬内政",
  sect_trial: "宗门护镖",
  espionage: "密探暗杀",
  expedition: "整军征伐",
};

const TRACK_LABELS: Record<TrackId, string> = {
  court: "庙堂官军",
  sect: "武林门派",
  merchant: "天下商帮",
  outlaw: "绿林暗影",
};

export const CouncilModal: React.FC<CouncilModalProps> = ({
  state,
  onMutateState,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<"council" | "career">("council");
  const [feedback, setFeedback] = useState<string | null>(null);
  const [feedbackError, setFeedbackError] = useState<boolean>(false);

  const player = state.characters[state.playerCharId];
  const playerOrg = player?.orgId ? state.organizations[player.orgId] : undefined;
  const isLeader = Boolean(player && playerOrg && playerOrg.leaderId === player.id);

  // Ensure current month's CouncilSession is generated when opened via Day-1 auto-pause
  const session: CouncilSession | null = useMemo(() => {
    if (!playerOrg) return null;
    const raw = state.vars[`council_session_${playerOrg.id}`];
    if (typeof raw !== "string") return null;
    try {
      const parsed = JSON.parse(raw) as CouncilSession;
      if (parsed.year === state.year && parsed.month === state.month) {
        return parsed;
      }
      return null;
    } catch {
      return null;
    }
  }, [state.vars, state.year, state.month, playerOrg]);

  useEffect(() => {
    if (!player || !playerOrg) return;
    if (player.rank < 1 && !isLeader) return;
    if (!session) {
      onMutateState((draft) => {
        openCouncil(draft, draft.playerCharId, undefined, defaultNarrativeProvider);
        return null;
      });
    }
  }, [player, playerOrg, isLeader, session, onMutateState]);

  const otherOrgs = useMemo(() => {
    return Object.values(state.organizations)
      .filter((o) => o.id !== player?.orgId)
      .sort((a, b) => a.track.localeCompare(b.track) || a.name.localeCompare(b.name));
  }, [state.organizations, player?.orgId]);

  const [concurrentTargetOrgId, setConcurrentTargetOrgId] = useState<string>(
    () => otherOrgs[0]?.id ?? ""
  );
  const [targetTrack, setTargetTrack] = useState<TrackId>(() => {
    if (!player) return "court";
    const order: TrackId[] = ["court", "sect", "merchant", "outlaw"];
    return order.find((t) => t !== player.track) ?? "sect";
  });

  const targetTrackOrgs = useMemo(() => {
    return Object.values(state.organizations)
      .filter((o) => o.track === targetTrack)
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [state.organizations, targetTrack]);

  const [targetOrgId, setTargetOrgId] = useState<string>(
    () => targetTrackOrgs[0]?.id ?? ""
  );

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

  if (!player) return null;

  const merit = getCharacterMerit(state, player.id);
  const requiredMerit = getPromotionThreshold(player.rank);
  const promoCheck = canPromote(state, player.id);
  const rankTitle = getRankTitle(state, player.track, player.rank);
  const stipend = getTotalStipend(state, player.id);
  const activeMission = getActiveCouncilMission(state, player.id);

  const transitionPreviewMode: { mode: TrackTransitionMode; label: string; desc: string } = (() => {
    if (player.track === "outlaw" && targetTrack === "court") {
      return {
        mode: "zhaoan",
        label: "招安授爵",
        desc: "绿林归顺朝廷，依原阶折授官职（rank-1），所部保留为守军并消减恶名。",
      };
    }
    if (player.track === "court" && targetTrack === "sect") {
      return {
        mode: "retire",
        label: "弃官归隐",
        desc: "辞去朝廷官印入山修道，保留毕生武艺典籍，依武力折授宗门阶位。",
      };
    }
    if (targetTrack === "outlaw" && player.track !== "outlaw") {
      return {
        mode: "outlaw",
        label: "落草入影",
        desc: "改投绿林或暗影阁，依暗影造诣与恶名另起炉灶。",
      };
    }
    return {
      mode: "switch",
      label: "易帜转途",
      desc: "改投他脉势力，按才学商望重新定阶。",
    };
  })();

  const handleClose = () => {
    playCue("wood_clack");
    onMutateState((draft) => {
      closeCouncil(draft);
      return null;
    });
    onClose();
  };

  return (
    <div
      className="ir-modal-backdrop"
      role="dialog"
      aria-modal="true"
      data-testid="council-modal"
    >
      <div
        className="ir-woodblock-panel ir-modal-card"
        style={{ width: "min(960px, 96vw)", maxHeight: "90vh" }}
      >
        <div className="ir-modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <h2 className="ir-modal-title">
              评定会议 · {playerOrg ? playerOrg.name : "江湖游士"}
            </h2>
            <span className="ir-badge">
              {state.year}年{state.month}月朔日
            </span>
            <span className="ir-badge">
              {TRACK_LABELS[player.track]} · {rankTitle}（{player.rank}阶）
            </span>
          </div>
          <button
            type="button"
            className="ir-ink-btn"
            onClick={handleClose}
            data-testid="council-close-btn"
          >
            休会退席
          </button>
        </div>

        <div
          className="ir-modal-body"
          style={{ display: "flex", flexDirection: "column", gap: 12 }}
        >
          {/* Player Career Status & Promotion Banner */}
          <div
            className="ir-aged-card"
            style={{
              padding: "12px 14px",
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <PortraitCanvas character={player} width={62} height={74} />
              <div style={{ fontSize: 13, lineHeight: 1.6 }}>
                <div style={{ fontWeight: 700, fontSize: 16 }}>
                  {player.name}
                  <span style={{ color: "#8F221D", marginLeft: 8, fontSize: 13 }}>
                    {playerOrg?.name ?? "无所属"} · {rankTitle}
                  </span>
                </div>
                <div>
                  功勋：<strong>{merit}</strong>
                  {player.rank < 4 ? ` / ${requiredMerit}` : "（已达极品）"} · 月俸：
                  <strong>{stipend}</strong> 两 · 私财：<strong>{player.wealth}</strong> 两
                </div>
                {player.rank < 4 && (
                  <div
                    style={{
                      width: 240,
                      height: 7,
                      backgroundColor: "#D8CBB4",
                      border: "1px solid #4E463D",
                      marginTop: 4,
                    }}
                  >
                    <div
                      style={{
                        width: `${Math.min(100, Math.round((merit / Math.max(1, requiredMerit)) * 100))}%`,
                        height: "100%",
                        backgroundColor: promoCheck.eligible ? "#B8312A" : "#4B6D5B",
                      }}
                    />
                  </div>
                )}
              </div>
            </div>

            <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 4 }}>
              <SealStampButton
                label={
                  player.rank >= 4
                    ? "已居尊位"
                    : promoCheck.eligible
                    ? `晋升「${promoCheck.nextTitle}」`
                    : "功勋未足"
                }
                disabled={!promoCheck.eligible}
                onClick={() => {
                  onMutateState((draft) => {
                    const res = promoteCharacter(draft, draft.playerCharId);
                    setFeedbackError(!res.ok);
                    setFeedback(res.message);
                    if (!res.ok) playCue("alert");
                    return res.ok ? res.message : null;
                  });
                }}
                testId="council-promote-btn"
              />
              {!promoCheck.eligible && promoCheck.reason && (
                <span style={{ fontSize: 11, color: "#5B5146" }}>{promoCheck.reason}</span>
              )}
            </div>
          </div>

          {feedback && (
            <div
              className={feedbackError ? "ir-error-banner" : "ir-aged-card"}
              style={
                feedbackError
                  ? undefined
                  : {
                      padding: "8px 12px",
                      borderColor: "#4B6D5B",
                      color: "#2D4C3E",
                      fontSize: 13,
                      fontWeight: 600,
                    }
              }
              data-testid="council-feedback"
            >
              {feedback}
            </div>
          )}

          {/* Section Tabs */}
          <div style={{ display: "flex", gap: 8, borderBottom: "1px solid rgba(43,37,31,0.25)", paddingBottom: 8 }}>
            <button
              type="button"
              className={`ir-plaque-btn ${activeTab === "council" ? "active" : ""}`}
              onClick={() => {
                playCue("wood_clack");
                setActiveTab("council");
              }}
              data-testid="council-tab-missions"
            >
              月朔议题与委任方略
            </button>
            <button
              type="button"
              className={`ir-plaque-btn ${activeTab === "career" ? "active" : ""}`}
              onClick={() => {
                playCue("wood_clack");
                setActiveTab("career");
              }}
              data-testid="council-tab-career"
            >
              兼衔授职与跨轨转途
            </button>
          </div>

          {activeTab === "council" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              {/* Active Mission Box */}
              {activeMission && (
                <div
                  className="ir-aged-card"
                  style={{
                    padding: "12px 14px",
                    borderColor: "#B8312A",
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                  }}
                  data-testid="council-active-mission"
                >
                  <div style={{ flex: 1, minWidth: 240 }}>
                    <div style={{ fontWeight: 700, color: "#8F221D", fontSize: 14 }}>
                      【当前主命】{activeMission.title}
                    </div>
                    <div style={{ fontSize: 13, marginTop: 3 }}>{activeMission.description}</div>
                    <div style={{ fontSize: 12, color: "#5B5146", marginTop: 3 }}>
                      赏格：功勋 +{activeMission.rewardMerit} · 纹银 {activeMission.rewardSilver} 两
                    </div>
                  </div>
                  <SealStampButton
                    label="缴令交差"
                    onClick={() => {
                      onMutateState((draft) => {
                        const res = completeCouncilMission(draft, draft.playerCharId);
                        setFeedbackError(!res.ok);
                        setFeedback(res.message);
                        if (!res.ok) playCue("alert");
                        return res.ok ? res.message : null;
                      });
                    }}
                    testId="council-complete-mission-btn"
                  />
                </div>
              )}

              {/* Candidate Monthly Missions */}
              <div>
                <h3 style={{ margin: "0 0 8px 0", fontSize: 15 }}>本月评定备选任务</h3>
                {!playerOrg || (player.rank < 1 && !isLeader) ? (
                  <div className="ir-aged-card" style={{ padding: 12, fontSize: 13, color: "#5B5146" }}>
                    需入仕势力且晋至一阶以上（或为首领），方可在月朔评定中领受正堂主命。可前往「兼衔授职与跨轨转途」或积累功勋晋升。
                  </div>
                ) : !session ? (
                  <div className="ir-aged-card" style={{ padding: 12, fontSize: 13 }}>
                    正在拟定本月评定文书…
                  </div>
                ) : (
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))",
                      gap: 10,
                    }}
                  >
                    {session.missions.map((m) => {
                      const isAccepted =
                        m.status === "accepted" || activeMission?.id === m.id;
                      const isCompleted = m.status === "completed";
                      return (
                        <div
                          key={m.id}
                          className="ir-aged-card"
                          style={{
                            padding: 10,
                            display: "flex",
                            flexDirection: "column",
                            justifyContent: "space-between",
                            gap: 8,
                          }}
                          data-testid={`council-mission-${m.id}`}
                        >
                          <div>
                            <div style={{ display: "flex", justifyContent: "space-between", gap: 6 }}>
                              <strong style={{ fontSize: 14 }}>{m.title}</strong>
                              <span className="ir-badge">
                                {MISSION_CATEGORY_LABEL[m.category] ?? m.category}
                              </span>
                            </div>
                            <div style={{ fontSize: 12, color: "#4E463D", marginTop: 4, lineHeight: 1.5 }}>
                              {m.description}
                            </div>
                          </div>
                          <div
                            style={{
                              display: "flex",
                              justifyContent: "space-between",
                              alignItems: "center",
                              gap: 8,
                              paddingTop: 6,
                              borderTop: "1px solid rgba(43,37,31,0.18)",
                            }}
                          >
                            <span style={{ fontSize: 12, color: "#5B5146" }}>
                              功勋 +{m.rewardMerit} · 银 +{m.rewardSilver}
                            </span>
                            <button
                              type="button"
                              className={`ir-plaque-btn ${isAccepted ? "active" : ""}`}
                              disabled={isCompleted || isAccepted}
                              onClick={() => {
                                onMutateState((draft) => {
                                  const res = acceptCouncilMission(
                                    draft,
                                    m.id,
                                    draft.playerCharId
                                  );
                                  playCue(res.ok ? "seal_stamp" : "alert");
                                  setFeedbackError(!res.ok);
                                  setFeedback(res.message);
                                  return res.ok ? res.message : null;
                                });
                              }}
                              data-testid={`accept-mission-${m.category}`}
                            >
                              {isCompleted ? "已交差" : isAccepted ? "已领命" : "领命承办"}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Rank >= 2 Policy Delegation */}
              <div>
                <h3 style={{ margin: "0 0 8px 0", fontSize: 15 }}>
                  辖境方针委任（二阶以上 · 一键遥领）
                </h3>
                {player.rank < 2 && !isLeader ? (
                  <div className="ir-aged-card" style={{ padding: 12, fontSize: 13, color: "#5B5146" }}>
                    需晋至二阶以上（太守 / 真传 / 掌柜 / 分舵主）或为首领，方可向辖下城池分舵下达月度委任方针。
                  </div>
                ) : !session || session.ownedLocationIds.length === 0 ? (
                  <div className="ir-aged-card" style={{ padding: 12, fontSize: 13, color: "#5B5146" }}>
                    当前所属势力名下暂无直辖据点可供委任。
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {session.ownedLocationIds.map((locId) => {
                      const loc = state.locations[locId];
                      if (!loc) return null;
                      const currentPolicy =
                        state.delegationPolicies[locId] ?? loc.delegationPolicy;
                      return (
                        <div
                          key={locId}
                          className="ir-aged-card"
                          style={{
                            padding: "10px 12px",
                            display: "flex",
                            flexWrap: "wrap",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                          }}
                          data-testid={`delegation-row-${locId}`}
                        >
                          <div>
                            <strong style={{ fontSize: 14 }}>{loc.name}</strong>
                            <span style={{ fontSize: 12, color: "#5B5146", marginLeft: 8 }}>
                              繁荣 {loc.prosperity} · 治安 {loc.order} · 守军 {loc.totalGarrison}
                            </span>
                          </div>
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                            {POLICY_OPTIONS.map((pol) => (
                              <button
                                key={pol.id}
                                type="button"
                                title={pol.desc}
                                className={`ir-ink-btn ${currentPolicy === pol.id ? "active" : ""}`}
                                onClick={() => {
                                  onMutateState((draft) => {
                                    const res = issueDelegationPolicy(
                                      draft,
                                      locId,
                                      pol.id,
                                      draft.playerCharId
                                    );
                                    playCue(res.ok ? "seal_stamp" : "alert");
                                    setFeedbackError(!res.ok);
                                    setFeedback(res.message);
                                    return res.ok ? res.message : null;
                                  });
                                }}
                                data-testid={`delegate-${locId}-${pol.id}`}
                              >
                                {pol.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          ) : (
            /* Career Cross-Track Concurrent Titles & Primary Transitions */
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              {/* Active Concurrent Titles */}
              <div className="ir-aged-card" style={{ padding: 12 }}>
                <h3 style={{ margin: "0 0 8px 0", fontSize: 15 }}>已兼跨轨虚衔 / 客卿</h3>
                {player.concurrentTitles.length === 0 ? (
                  <div style={{ fontSize: 13, color: "#5B5146" }}>
                    暂未兼领他脉名分（可于下方请授「供奉客卿」或「捐官皇商」，不废原职而通商过关）。
                  </div>
                ) : (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                    {player.concurrentTitles.map((ct) => (
                      <div
                        key={`${ct.orgId}_${ct.titleName}`}
                        className="ir-woodblock-panel"
                        style={{ padding: "6px 10px", fontSize: 12 }}
                      >
                        <strong>{ct.titleName}</strong> ·{" "}
                        {state.organizations[ct.orgId]?.name ?? ct.orgId}（月俸 +{ct.stipend}两）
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
                    请授兼衔势力：
                  </label>
                  <select
                    id="concurrent-org-select"
                    className="ir-select"
                    value={concurrentTargetOrgId}
                    onChange={(e) => setConcurrentTargetOrgId(e.target.value)}
                    data-testid="council-concurrent-org-select"
                  >
                    {otherOrgs.map((org) => (
                      <option key={org.id} value={org.id}>
                        [{TRACK_LABELS[org.track]}] {org.name}
                      </option>
                    ))}
                  </select>
                  <SealStampButton
                    label={player.track === "merchant" ? "纳银捐授皇商 (600两)" : "礼聘兼授客卿"}
                    disabled={!concurrentTargetOrgId}
                    onClick={() => {
                      onMutateState((draft) => {
                        const res = grantConcurrentTitle(
                          draft,
                          draft.playerCharId,
                          concurrentTargetOrgId
                        );
                        setFeedbackError(!res.ok);
                        setFeedback(res.message);
                        if (!res.ok) playCue("alert");
                        return res.ok ? res.message : null;
                      });
                    }}
                    testId="council-grant-concurrent-btn"
                  />
                </div>
              </div>

              {/* Primary Track Transition */}
              <div className="ir-aged-card" style={{ padding: 12 }}>
                <h3 style={{ margin: "0 0 8px 0", fontSize: 15 }}>主职转轨（跨路线改易门庭）</h3>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
                  {(["court", "sect", "merchant", "outlaw"] as TrackId[]).map((tr) => (
                    <button
                      key={tr}
                      type="button"
                      className={`ir-ink-btn ${targetTrack === tr ? "active" : ""}`}
                      onClick={() => {
                        playCue("wood_clack");
                        setTargetTrack(tr);
                      }}
                      data-testid={`council-track-opt-${tr}`}
                    >
                      {TRACK_LABELS[tr]}
                    </button>
                  ))}
                </div>

                <div style={{ fontSize: 13, color: "#4E463D", marginBottom: 10 }}>
                  方式判定：<strong>{transitionPreviewMode.label}</strong> — {transitionPreviewMode.desc}
                </div>

                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
                  <label htmlFor="transition-org-select" style={{ fontSize: 13, fontWeight: 700 }}>
                    投效组织：
                  </label>
                  <select
                    id="transition-org-select"
                    className="ir-select"
                    value={targetOrgId}
                    onChange={(e) => setTargetOrgId(e.target.value)}
                    data-testid="council-transition-org-select"
                  >
                    {targetTrackOrgs.map((org) => (
                      <option key={org.id} value={org.id}>
                        {org.name}（{state.locations[org.hqLocationId]?.name ?? org.hqLocationId}）
                      </option>
                    ))}
                  </select>
                  <SealStampButton
                    label={`行「${transitionPreviewMode.label}」转轨`}
                    disabled={!targetOrgId || targetOrgId === player.orgId}
                    onClick={() => {
                      onMutateState((draft) => {
                        const res = changeTrack(
                          draft,
                          draft.playerCharId,
                          targetTrack,
                          targetOrgId
                        );
                        setFeedbackError(!res.ok);
                        setFeedback(res.message);
                        if (!res.ok) playCue("alert");
                        return res.ok ? res.message : null;
                      });
                    }}
                    testId="council-change-track-btn"
                  />
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
