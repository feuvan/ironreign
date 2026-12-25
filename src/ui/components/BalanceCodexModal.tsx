import React, { useEffect, useMemo, useState } from "react";
import { playCue } from "../../audio/pentatonicSynth";
import { useTranslation } from "../../i18n";
import {
  evaluateItemEffectiveBudget,
  getBalanceConfig,
} from "../../sim/balanceConfig";
import {
  ALL_BATTLE_FORMATIONS,
  computeFormationModifiers,
} from "../../sim/battleTactics";
import {
  EQUIPMENT_MASTERY_SLOTS,
  getEffectiveStats,
  type EquipmentMasterySlot,
} from "../../sim/characterStats";
import {
  getMonthlyRareCatalog,
  getRareCatalogItemPrice,
} from "../../sim/economy";
import {
  computeLoadoutPowerAudit,
  computeMonthlyEconomyLedger,
  evaluateItemFormulaEquivalent,
  type LoadoutItemAuditEntry,
} from "../../sim/economyLedger";
import {
  clamp,
  diminishingReturns,
  mitigationFactor,
  piecewiseLinear,
} from "../../sim/formulas";
import type {
  BattleFormationId,
  DuelPolicy,
  TroopType,
  WorldState,
} from "../../sim/types";
import { useModalFocusTrap } from "../hooks/useModalFocusTrap";

export type BalanceCodexTab = "economy" | "curves" | "equipment" | "tactics";

export interface BalanceCodexModalProps {
  state: WorldState;
  initialTab?: BalanceCodexTab;
  onClose: () => void;
}

const CODEX_TABS: readonly BalanceCodexTab[] = [
  "economy",
  "curves",
  "equipment",
  "tactics",
];

const DUEL_POLICIES: readonly DuelPolicy[] = [
  "aggressive",
  "defensive",
  "focus",
  "feint",
];

const SVG_W = 360;
const SVG_H = 170;
const PAD_L = 42;
const PAD_R = 16;
const PAD_T = 18;
const PAD_B = 30;
const PLOT_W = SVG_W - PAD_L - PAD_R;
const PLOT_H = SVG_H - PAD_T - PAD_B;

function mapX(val: number, minX: number, maxX: number): number {
  const ratio = clamp((val - minX) / Math.max(1e-6, maxX - minX), 0, 1);
  return Number((PAD_L + ratio * PLOT_W).toFixed(2));
}

function mapY(val: number, minY: number, maxY: number): number {
  const ratio = clamp((val - minY) / Math.max(1e-6, maxY - minY), 0, 1);
  return Number((PAD_T + (1 - ratio) * PLOT_H).toFixed(2));
}

function buildPolylinePoints(
  points: ReadonlyArray<readonly [number, number]>,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number
): string {
  return points
    .map(([x, y]) => `${mapX(x, minX, maxX)},${mapY(y, minY, maxY)}`)
    .join(" ");
}

function buildAreaPath(
  points: ReadonlyArray<readonly [number, number]>,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number
): string {
  if (points.length === 0) return "";
  const baseY = mapY(minY, minY, maxY);
  const coords = points.map(
    ([x, y]) => `${mapX(x, minX, maxX)},${mapY(y, minY, maxY)}`
  );
  const firstX = mapX(points[0]![0], minX, maxX);
  const lastX = mapX(points[points.length - 1]![0], minX, maxX);
  return `M ${firstX},${baseY} L ${coords.join(" L ")} L ${lastX},${baseY} Z`;
}

function formatStars(star: number): string {
  if (star <= 0) return "—";
  return "★".repeat(Math.min(3, Math.max(0, Math.round(star))));
}

function ratingBadgeColors(rating: LoadoutItemAuditEntry["valueRating"]): {
  bg: string;
  fg: string;
  border: string;
} {
  switch (rating) {
    case "S":
      return {
        bg: "rgba(184, 49, 42, 0.14)",
        fg: "#8F221D",
        border: "#B8312A",
      };
    case "A":
      return {
        bg: "rgba(45, 106, 79, 0.14)",
        fg: "#2D6A4F",
        border: "#4B6D5B",
      };
    case "B":
      return {
        bg: "rgba(180, 134, 45, 0.14)",
        fg: "#6E4E1E",
        border: "#A88238",
      };
    default:
      return {
        bg: "rgba(78, 70, 61, 0.1)",
        fg: "#4E463D",
        border: "rgba(78, 70, 61, 0.4)",
      };
  }
}

export const BalanceCodexModal: React.FC<BalanceCodexModalProps> = ({
  state,
  initialTab = "economy",
  onClose,
}) => {
  const { t } = useTranslation(["map", "city", "sim", "combat", "common"]);
  const [activeTab, setActiveTab] = useState<BalanceCodexTab>(initialTab);
  const dialogRef = useModalFocusTrap<HTMLDivElement>(true);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        playCue("wood_clack");
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  const cfg = useMemo(() => getBalanceConfig(state), [state]);
  const player = state.characters[state.playerCharId];
  const playerEffStats = useMemo(
    () => (player ? getEffectiveStats(state, player) : null),
    [state, player]
  );

  const ledger = useMemo(
    () => computeMonthlyEconomyLedger(state, state.playerCharId),
    [state]
  );

  // Exclude player's own main squad (merchant hero squad has kind="caravan") and loop patrols
  const activePlayerCaravans = useMemo(
    () =>
      Object.values(state.squads).filter(
        (sq) =>
          sq.ownerCharId === state.playerCharId &&
          sq.id !== state.playerSquadId &&
          sq.kind === "caravan" &&
          !sq.loopPatrol
      ),
    [state.squads, state.playerCharId, state.playerSquadId]
  );

  const loadoutAudit = useMemo(
    () => computeLoadoutPowerAudit(state, state.playerCharId),
    [state]
  );

  const currentLocId = player?.locationId ?? "";
  const rareCatalogItems = useMemo(() => {
    if (!currentLocId || !state.locations[currentLocId]) return [];
    return getMonthlyRareCatalog(state, currentLocId)
      .map((itemId) => {
        const def = state.items[itemId];
        if (!def) return null;
        return {
          def,
          price: getRareCatalogItemPrice(state, itemId),
          ep10: evaluateItemEffectiveBudget(def, cfg),
          fep: evaluateItemFormulaEquivalent(def, 0, cfg),
          owned: Boolean(player?.treasures.includes(itemId)),
        };
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  }, [state, currentLocId, cfg, player?.treasures]);

  // Live Curve 1: Training stat gain probability (piecewiseLinear from formulas.ts)
  const trainingCurve = useMemo(() => {
    const knots = cfg.progression.trainingGainCurveKnots;
    const pts: Array<readonly [number, number]> = [];
    for (let x = 20; x <= 100; x += 2) {
      pts.push([x, piecewiseLinear(x, knots) * 100]);
    }
    const baseStats = player?.stats;
    const curStat = baseStats
      ? Math.max(
          baseStats.martial,
          baseStats.command,
          baseStats.intellect,
          baseStats.politics,
          baseStats.charm
        )
      : 60;
    const clampedStat = clamp(curStat, 20, 100);
    const curPct = Math.round(piecewiseLinear(clampedStat, knots) * 100);
    const pivotX = knots[1]?.[0] ?? 78;
    return { pts, curStat: Math.round(curStat), clampedStat, curPct, pivotX };
  }, [cfg, player?.stats]);

  // Live Curve 2: Hyperbolic defense / intellect mitigation (mitigationFactor from formulas.ts)
  const mitigationCurve = useMemo(() => {
    const intConst = cfg.rhetoric.cardPower.intellectArmorConst;
    const battleScale = cfg.battle.defenseArmorScale;
    const intPts: Array<readonly [number, number]> = [];
    const fieldPts: Array<readonly [number, number]> = [];
    for (let d = 0; d <= 120; d += 3) {
      intPts.push([d, mitigationFactor(d, intConst, 0.15) * 100]);
      fieldPts.push([d, mitigationFactor(d * battleScale, 100, 0.15) * 100]);
    }
    const curVal = playerEffStats
      ? Math.round((playerEffStats.command + playerEffStats.intellect) / 2)
      : 60;
    const clampedVal = clamp(curVal, 0, 120);
    const curTakenPct = Math.round(
      mitigationFactor(clampedVal * battleScale, 100, 0.15) * 100
    );
    const pivotX = cfg.duel.strikeAnchor.softCapKnee;
    return { intPts, fieldPts, curVal, clampedVal, curTakenPct, pivotX };
  }, [cfg, playerEffStats]);

  // Live Curve 3: Bulk caravan slippage & soft-cap ceiling (diminishingReturns from formulas.ts)
  const slippageCurve = useMemo(() => {
    const pivot = cfg.economy.caravan.bulkSlippagePivotQty;
    const pts: Array<readonly [number, number]> = [];
    const evalPct = (q: number) => {
      if (q <= pivot || q <= 0) return 100;
      const effQty = pivot + diminishingReturns(q - pivot, pivot, pivot);
      return clamp((effQty / q) * 100, 35, 100);
    };
    for (let q = 1; q <= 40; q += 1) {
      pts.push([q, evalPct(q)]);
    }
    let sampleQty = pivot;
    if (activePlayerCaravans.length > 0) {
      const totalGoods = activePlayerCaravans.reduce((acc, sq) => {
        const units = sq.cargo
          ? Object.values(sq.cargo.goods).reduce((s, n) => s + n, 0)
          : 0;
        return acc + units;
      }, 0);
      sampleQty = Math.max(1, Math.round(totalGoods / activePlayerCaravans.length));
    }
    const clampedQty = clamp(sampleQty, 1, 40);
    const curYieldPct = Math.round(evalPct(clampedQty));
    return {
      pts,
      pivot,
      sampleQty,
      clampedQty,
      curYieldPct,
      maxMultCap: cfg.economy.caravan.maxSellMultiplierCap,
    };
  }, [cfg, activePlayerCaravans]);

  // Tab 4: Live matrices derived from balanceConfig, state.troopTypes, and computeFormationModifiers
  const duelMatrixRows = useMemo(() => {
    return DUEL_POLICIES.map((actor) => {
      const row = cfg.duel.policyMatrix[actor];
      const strongVs = DUEL_POLICIES.filter((opp) => row[opp].advantage === "self");
      const weakVs = DUEL_POLICIES.filter((opp) => row[opp].advantage === "opp");
      const peakMult = Math.max(...DUEL_POLICIES.map((opp) => row[opp].atkMult));
      const lowMult = Math.min(...DUEL_POLICIES.map((opp) => row[opp].atkMult));
      return {
        actor,
        strongVs,
        weakVs,
        peakMult,
        lowMult,
      };
    });
  }, [cfg.duel.policyMatrix]);

  const troopRows = useMemo(() => {
    const order: readonly TroopType[] = [
      "sword_shield",
      "halberd",
      "crossbow",
      "heavy_cavalry",
      "dead_squad",
    ];
    const ordered = order
      .map((tt) => state.troopTypes[tt])
      .filter((def): def is NonNullable<typeof def> => Boolean(def));
    const seen = new Set(ordered.map((d) => d.id));
    for (const def of Object.values(state.troopTypes)) {
      if (!seen.has(def.id)) ordered.push(def);
    }
    return ordered;
  }, [state.troopTypes]);

  const formationRows = useMemo(() => {
    return ALL_BATTLE_FORMATIONS.map((f: BattleFormationId) => {
      const strongVs = ALL_BATTLE_FORMATIONS.filter(
        (opp) =>
          computeFormationModifiers(f, opp, "sword_shield", undefined, state)
            .counterTag === "advantage"
      );
      const weakVs = ALL_BATTLE_FORMATIONS.filter(
        (opp) =>
          computeFormationModifiers(f, opp, "sword_shield", undefined, state)
            .counterTag === "disadvantage"
      );
      return {
        id: f,
        strongVs,
        weakVs,
      };
    });
  }, [state]);

  const slotLabel = (slot: EquipmentMasterySlot | "treasure"): string => {
    if (slot === "weapon") return t("city:cityScroll.blacksmith.filterWeapon");
    if (slot === "armor") return t("city:cityScroll.blacksmith.filterArmor");
    if (slot === "steed") return t("city:cityScroll.blacksmith.filterSteed");
    return t("map:codex.equipment.passiveActiveBadge");
  };

  const renderLedgerRow = (
    label: string,
    amount: number,
    sign: "+" | "-" | "net"
  ) => {
    const formatted =
      sign === "+"
        ? `+${amount}`
        : sign === "-"
        ? `-${amount}`
        : amount >= 0
        ? `+${amount}`
        : `${amount}`;
    const color =
      sign === "+"
        ? "#2D6A4F"
        : sign === "-"
        ? "#B8312A"
        : amount >= 0
        ? "#2D6A4F"
        : "#B8312A";
    return (
      <div
        key={`${label}_${sign}`}
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
          fontSize: 12.5,
          padding: "4px 0",
          borderBottom: "1px dashed rgba(43,37,31,0.14)",
        }}
      >
        <span style={{ color: "#3B3229", overflowWrap: "anywhere" }}>{label}</span>
        <strong style={{ color, whiteSpace: "nowrap" }}>{formatted}</strong>
      </div>
    );
  };

  const renderStockFlowSvg = () => {
    const maxFlow = Math.max(100, ledger.totalInflow, ledger.totalOutflow);
    const inflowW = Math.round((ledger.totalInflow / maxFlow) * 230);
    const outflowW = Math.round((ledger.totalOutflow / maxFlow) * 230);
    const capPct = clamp(ledger.personalSoftCapUsagePct, 0, 100);
    const capW = Math.round((capPct / 100) * 230);
    const sidePct = clamp(
      (ledger.sideMerit.used / Math.max(1, ledger.sideMerit.softCap)) * 100,
      0,
      100
    );
    const sideW = Math.round((sidePct / 100) * 230);

    return (
      <svg
        viewBox={`0 0 ${SVG_W} ${SVG_H}`}
        width="100%"
        role="img"
        aria-label={t("map:codex.economy.personalTitle")}
        data-testid="codex-svg-stockflow"
        style={{
          display: "block",
          width: "100%",
          height: "auto",
          background: "rgba(250, 243, 230, 0.88)",
          borderRadius: 6,
          border: "1px solid rgba(110,88,58,0.3)",
        }}
      >
        {/* Subtle parchment grid */}
        {[80, 155, 230, 305].map((gx) => (
          <line
            key={gx}
            x1={gx}
            y1={14}
            x2={gx}
            y2={156}
            stroke="rgba(91,81,70,0.12)"
            strokeDasharray="3 3"
          />
        ))}

        {/* Bar 1: Monthly Inflow */}
        <text x={12} y={32} fontSize="10.5" fill="#2D4C3E" fontWeight="700">
          {t("map:codex.economy.inflowsTitle")}
        </text>
        <rect x={12} y={38} width={230} height={14} rx={3} fill="rgba(45,106,79,0.12)" />
        <rect x={12} y={38} width={Math.max(4, inflowW)} height={14} rx={3} fill="#2D6A4F" />
        <text x={250} y={49} fontSize="11" fill="#2D6A4F" fontWeight="700">
          +{ledger.totalInflow}
        </text>

        {/* Bar 2: Monthly Outflow */}
        <text x={12} y={70} fontSize="10.5" fill="#8F221D" fontWeight="700">
          {t("map:codex.economy.outflowsTitle")}
        </text>
        <rect x={12} y={76} width={230} height={14} rx={3} fill="rgba(184,49,42,0.12)" />
        <rect x={12} y={76} width={Math.max(ledger.totalOutflow > 0 ? 4 : 0, outflowW)} height={14} rx={3} fill="#B8312A" />
        <text x={250} y={87} fontSize="11" fill="#B8312A" fontWeight="700">
          -{ledger.totalOutflow}
        </text>

        {/* Bar 3: Soft Cap Usage */}
        <text x={12} y={108} fontSize="10.5" fill="#5B4628" fontWeight="700">
          {t("map:codex.headroomLabel", {
            amount: ledger.personalSoftCapHeadroom.toLocaleString(),
            pct: ledger.personalSoftCapUsagePct,
          })}
        </text>
        <rect x={12} y={114} width={230} height={11} rx={3} fill="rgba(168,130,56,0.16)" />
        <rect
          x={12}
          y={114}
          width={Math.max(capPct > 0 ? 3 : 0, capW)}
          height={11}
          rx={3}
          fill={capPct >= 85 ? "#B8312A" : "#C49A3E"}
        />
        <text x={250} y={123} fontSize="10.5" fill="#5B4628" fontWeight="700">
          {ledger.personalSoftCapUsagePct}%
        </text>

        {/* Bar 4: Monthly Side Merit Cap */}
        <text x={12} y={142} fontSize="10.5" fill="#2E4C66" fontWeight="700">
          {t("map:codex.economy.sideMeritTitle")}
        </text>
        <rect x={12} y={148} width={230} height={11} rx={3} fill="rgba(46,91,136,0.14)" />
        <rect x={12} y={148} width={Math.max(sidePct > 0 ? 3 : 0, sideW)} height={11} rx={3} fill="#2E5B88" />
        <text x={250} y={157} fontSize="10.5" fill="#2E4C66" fontWeight="700">
          {ledger.sideMerit.used}/{ledger.sideMerit.softCap}
        </text>
      </svg>
    );
  };

  const renderCurveSvg = (opts: {
    testId: string;
    ariaLabel: string;
    points: ReadonlyArray<readonly [number, number]>;
    secondaryPoints?: ReadonlyArray<readonly [number, number]>;
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    markerX: number;
    markerY: number;
    pivotX: number;
    xAxisLabel: string;
    yAxisLabel: string;
    xTicks: readonly number[];
    yTicks: readonly number[];
    strokeColor: string;
    fillColor: string;
  }) => {
    const mx = mapX(opts.markerX, opts.minX, opts.maxX);
    const my = mapY(opts.markerY, opts.minY, opts.maxY);
    const px = mapX(opts.pivotX, opts.minX, opts.maxX);
    const poly = buildPolylinePoints(
      opts.points,
      opts.minX,
      opts.maxX,
      opts.minY,
      opts.maxY
    );
    const area = buildAreaPath(
      opts.points,
      opts.minX,
      opts.maxX,
      opts.minY,
      opts.maxY
    );
    const secPoly = opts.secondaryPoints
      ? buildPolylinePoints(
          opts.secondaryPoints,
          opts.minX,
          opts.maxX,
          opts.minY,
          opts.maxY
        )
      : null;

    return (
      <svg
        viewBox={`0 0 ${SVG_W} ${SVG_H}`}
        width="100%"
        role="img"
        aria-label={opts.ariaLabel}
        data-testid={opts.testId}
        style={{
          display: "block",
          width: "100%",
          height: "auto",
          background: "rgba(250, 243, 230, 0.9)",
          borderRadius: 6,
          border: "1px solid rgba(110,88,58,0.32)",
        }}
      >
        {/* Horizontal gridlines & Y ticks */}
        {opts.yTicks.map((yt) => {
          const gy = mapY(yt, opts.minY, opts.maxY);
          return (
            <g key={`y-${yt}`}>
              <line
                x1={PAD_L}
                y1={gy}
                x2={SVG_W - PAD_R}
                y2={gy}
                stroke="rgba(78,70,61,0.16)"
                strokeDasharray="3 3"
              />
              <text
                x={PAD_L - 6}
                y={gy + 3.5}
                textAnchor="end"
                fontSize="9.5"
                fill="#5B5146"
              >
                {yt}%
              </text>
            </g>
          );
        })}

        {/* Vertical X ticks */}
        {opts.xTicks.map((xt) => {
          const gx = mapX(xt, opts.minX, opts.maxX);
          return (
            <g key={`x-${xt}`}>
              <line
                x1={gx}
                y1={PAD_T}
                x2={gx}
                y2={SVG_H - PAD_B}
                stroke="rgba(78,70,61,0.1)"
              />
              <text
                x={gx}
                y={SVG_H - PAD_B + 12}
                textAnchor="middle"
                fontSize="9.5"
                fill="#5B5146"
              >
                {xt}
              </text>
            </g>
          );
        })}

        {/* Axes */}
        <line
          x1={PAD_L}
          y1={PAD_T}
          x2={PAD_L}
          y2={SVG_H - PAD_B}
          stroke="#4E463D"
          strokeWidth="1.2"
        />
        <line
          x1={PAD_L}
          y1={SVG_H - PAD_B}
          x2={SVG_W - PAD_R}
          y2={SVG_H - PAD_B}
          stroke="#4E463D"
          strokeWidth="1.2"
        />

        {/* Soft-cap pivot vertical guide */}
        <line
          x1={px}
          y1={PAD_T}
          x2={px}
          y2={SVG_H - PAD_B}
          stroke="#A87424"
          strokeWidth="1.2"
          strokeDasharray="4 3"
        />

        {/* Shaded area under primary curve */}
        <path d={area} fill={opts.fillColor} />

        {/* Secondary curve (if provided) */}
        {secPoly && (
          <polyline
            fill="none"
            stroke="#2E5B88"
            strokeWidth="1.6"
            strokeDasharray="4 3"
            points={secPoly}
          />
        )}

        {/* Primary ink brush curve */}
        <polyline
          fill="none"
          stroke={opts.strokeColor}
          strokeWidth="2.4"
          strokeLinejoin="round"
          strokeLinecap="round"
          points={poly}
        />

        {/* Player current coordinate crimson seal dot */}
        <line
          x1={mx}
          y1={my}
          x2={mx}
          y2={SVG_H - PAD_B}
          stroke="rgba(184,49,42,0.45)"
          strokeDasharray="2 2"
        />
        <circle
          cx={mx}
          cy={my}
          r="6.5"
          fill="rgba(184,49,42,0.22)"
        />
        <circle
          cx={mx}
          cy={my}
          r="3.8"
          fill="#B8312A"
          stroke="#fbf3e3"
          strokeWidth="1.3"
        />

        {/* Axis labels */}
        <text
          x={PAD_L + 4}
          y={11}
          fontSize="9.5"
          fontWeight="700"
          fill="#4E463D"
        >
          {opts.yAxisLabel}
        </text>
        <text
          x={SVG_W - PAD_R}
          y={SVG_H - 4}
          textAnchor="end"
          fontSize="9.5"
          fontWeight="700"
          fill="#4E463D"
        >
          {opts.xAxisLabel}
        </text>
      </svg>
    );
  };

  return (
    <div
      className="ir-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="balance-codex-title"
      data-testid="balance-codex-modal"
      style={{ zIndex: 1065 }}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          playCue("wood_clack");
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        className="ir-woodblock-panel ir-modal-card"
        style={{
          width: "min(920px, calc(100vw - 16px))",
          maxWidth: "calc(100vw - 16px)",
          maxHeight: "90vh",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          boxSizing: "border-box",
        }}
      >
        {/* Header */}
        <div
          className="ir-modal-header"
          style={{ flexWrap: "wrap", gap: 8, alignItems: "center" }}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <h2
                id="balance-codex-title"
                className="ir-modal-title"
                style={{ margin: 0, overflowWrap: "anywhere" }}
              >
                {t("map:codex.title")}
              </h2>
              <span
                className="ir-badge"
                style={{ color: "#f2cf84", borderColor: "rgba(214,178,104,0.55)" }}
              >
                {t(`map:codex.stage.${ledger.stage}`)}
              </span>
              <span className="ir-badge" style={{ fontSize: 11 }}>
                {t("map:codex.hotkeyHint")}
              </span>
            </div>
            <div
              style={{
                fontSize: 11.5,
                color: "rgba(235, 222, 198, 0.82)",
                overflowWrap: "anywhere",
              }}
            >
              {t("map:codex.subtitle")}
            </div>
          </div>
          <button
            type="button"
            className="ir-ink-btn"
            onClick={() => {
              playCue("wood_clack");
              onClose();
            }}
            data-testid="codex-close-btn"
          >
            {t("map:codex.closeBtn")}
          </button>
        </div>

        {/* Horizontally scrollable 4-tab pill bar (390px mobile safe) */}
        <div
          role="tablist"
          aria-label={t("map:codex.title")}
          data-testid="codex-tab-strip"
          style={{
            display: "flex",
            gap: 6,
            padding: "10px 14px 8px",
            borderBottom: "1px solid rgba(43,37,31,0.22)",
            overflowX: "auto",
            flexWrap: "nowrap",
            WebkitOverflowScrolling: "touch",
            flexShrink: 0,
          }}
        >
          {CODEX_TABS.map((tab) => {
            const active = activeTab === tab;
            return (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={active}
                className={`ir-plaque-btn ${active ? "active" : ""}`}
                style={{
                  whiteSpace: "nowrap",
                  flexShrink: 0,
                  padding: "5px 12px",
                  fontSize: 12.5,
                }}
                onClick={() => {
                  playCue("bamboo_tick");
                  setActiveTab(tab);
                }}
                data-testid={`codex-tab-${tab}`}
              >
                {t(`map:codex.tabs.${tab}`)}
              </button>
            );
          })}
        </div>

        {/* Scrollable Body */}
        <div
          className="ir-modal-body"
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 12,
            overflowY: "auto",
            overflowX: "hidden",
            minHeight: 0,
            padding: "12px 14px 16px",
            boxSizing: "border-box",
          }}
          data-testid={`codex-panel-${activeTab}`}
        >
          {/* TAB 1: ECONOMY & UPKEEP */}
          {activeTab === "economy" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              {ledger.deficitWarning && (
                <div
                  className="ir-aged-card"
                  style={{
                    padding: "8px 12px",
                    borderColor: "#B8312A",
                    background: "rgba(184,49,42,0.1)",
                    color: "#8F221D",
                    fontSize: 12.5,
                    fontWeight: 700,
                  }}
                >
                  {t("map:codex.deficitWarn")}
                </div>
              )}

              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(min(280px, 100%), 1fr))",
                  gap: 12,
                }}
              >
                {/* Left: Ink-Wash Stock-Flow Visual */}
                <div
                  className="ir-aged-card"
                  style={{
                    padding: 12,
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                    minWidth: 0,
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
                    <strong style={{ fontSize: 14, color: "#1d1813" }}>
                      {t("map:codex.economy.personalTitle")}
                    </strong>
                    <span
                      className="ir-badge"
                      style={{
                        color: ledger.netMonthly >= 0 ? "#2D6A4F" : "#B8312A",
                        borderColor: ledger.netMonthly >= 0 ? "#4B6D5B" : "#B8312A",
                      }}
                    >
                      {t("map:codex.netMonthly", {
                        amount:
                          ledger.netMonthly >= 0
                            ? `+${ledger.netMonthly}`
                            : `${ledger.netMonthly}`,
                      })}
                    </span>
                  </div>
                  {renderStockFlowSvg()}
                  <div
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      gap: 8,
                      fontSize: 12,
                      color: "#4E463D",
                    }}
                  >
                    <span>
                      {t("map:codex.economy.caravanCapacity", {
                        active: activePlayerCaravans.length,
                        max: ledger.maxConcurrentCaravans,
                      })}
                    </span>
                    <span>·</span>
                    <span>
                      {t("map:codex.economy.sideMeritProgress", {
                        used: ledger.sideMerit.used,
                        cap: ledger.sideMerit.softCap,
                        remaining: ledger.sideMerit.remaining,
                      })}
                    </span>
                  </div>
                </div>

                {/* Right: Personal Line-Item Breakdown */}
                <div
                  className="ir-aged-card"
                  style={{
                    padding: 12,
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                    minWidth: 0,
                  }}
                >
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: "#2D6A4F" }}>
                    {t("map:codex.faucetTotal", { amount: ledger.totalInflow })}
                  </div>
                  {ledger.inflows.length > 0 ? (
                    ledger.inflows.map((item) =>
                      renderLedgerRow(t(item.labelKey), item.amount, "+")
                    )
                  ) : (
                    <div style={{ fontSize: 12, color: "#7A7066" }}>—</div>
                  )}

                  <div
                    style={{
                      fontSize: 12.5,
                      fontWeight: 700,
                      color: "#B8312A",
                      marginTop: 6,
                    }}
                  >
                    {t("map:codex.sinkTotal", { amount: ledger.totalOutflow })}
                  </div>
                  {ledger.outflows.length > 0 ? (
                    ledger.outflows.map((item) =>
                      renderLedgerRow(t(item.labelKey), item.amount, "-")
                    )
                  ) : (
                    <div style={{ fontSize: 12, color: "#7A7066" }}>—</div>
                  )}
                </div>
              </div>

              {/* Org & Location Ledgers */}
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(min(280px, 100%), 1fr))",
                  gap: 12,
                }}
              >
                <div
                  className="ir-aged-card"
                  style={{
                    padding: 12,
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                    minWidth: 0,
                  }}
                >
                  <strong style={{ fontSize: 13.5, color: "#1d1813" }}>
                    {t("map:codex.economy.orgTitle")}
                    {ledger.orgSummary ? ` · ${ledger.orgSummary.orgName}` : ""}
                  </strong>
                  {ledger.orgSummary ? (
                    <>
                      <div style={{ fontSize: 12, color: "#5B5146" }}>
                        {t("map:ledgerModal.statTreasury", {
                          count: ledger.orgSummary.treasury,
                        })}{" "}
                        ·{" "}
                        {t("map:ledgerModal.statCities", {
                          count: ledger.orgSummary.ownedLocationCount,
                        })}
                      </div>
                      <div style={{ fontSize: 11.5, color: "#6E4E1E" }}>
                        {t("map:codex.headroomLabel", {
                          amount: ledger.orgSummary.softCapHeadroom.toLocaleString(),
                          pct: Math.round(
                            (ledger.orgSummary.treasury /
                              Math.max(1, ledger.orgSummary.softCap)) *
                              100
                          ),
                        })}
                      </div>
                      {renderLedgerRow(
                        t("map:codex.economy.locTribute"),
                        ledger.orgSummary.estMonthlyTaxTribute,
                        "+"
                      )}
                      {renderLedgerRow(
                        t("map:codex.economy.orgNativeIncome"),
                        ledger.orgSummary.estMonthlyNativeIncome,
                        "+"
                      )}
                      {renderLedgerRow(
                        t("map:codex.economy.orgStipendBill"),
                        ledger.orgSummary.estMonthlyStipendBill,
                        "-"
                      )}
                      {renderLedgerRow(
                        t("map:codex.netMonthly", {
                          amount:
                            ledger.orgSummary.estMonthlyNet >= 0
                              ? `+${ledger.orgSummary.estMonthlyNet}`
                              : `${ledger.orgSummary.estMonthlyNet}`,
                        }),
                        ledger.orgSummary.estMonthlyNet,
                        "net"
                      )}
                    </>
                  ) : (
                    <div style={{ fontSize: 12, color: "#6A5F52" }}>
                      {t("map:codex.economy.noOrgHint")}
                    </div>
                  )}
                </div>

                <div
                  className="ir-aged-card"
                  style={{
                    padding: 12,
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                    minWidth: 0,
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
                    <strong style={{ fontSize: 13.5, color: "#1d1813" }}>
                      {t("map:codex.economy.locationTitle")}
                      {ledger.locationSummary
                        ? ` · ${ledger.locationSummary.locationName}`
                        : ""}
                    </strong>
                    {ledger.locationSummary &&
                      ledger.locationSummary.winterUpkeepMult > 1 && (
                        <span
                          className="ir-badge"
                          style={{ color: "#2E5B88", borderColor: "#2E5B88" }}
                        >
                          {t("map:codex.economy.winterMultiplier", {
                            mult: ledger.locationSummary.winterUpkeepMult.toFixed(2),
                          })}
                        </span>
                      )}
                  </div>
                  {ledger.locationSummary ? (
                    <>
                      <div style={{ fontSize: 11.5, color: "#6E4E1E" }}>
                        {t("map:codex.headroomLabel", {
                          amount:
                            ledger.locationSummary.softCapHeadroom.toLocaleString(),
                          pct: Math.round(
                            (ledger.locationSummary.treasury /
                              Math.max(1, ledger.locationSummary.softCap)) *
                              100
                          ),
                        })}
                      </div>
                      {renderLedgerRow(
                        t("map:codex.economy.locTax"),
                        ledger.locationSummary.estMonthlyTax,
                        "+"
                      )}
                      {renderLedgerRow(
                        t("map:codex.economy.locTribute"),
                        ledger.locationSummary.estMonthlyTributeOut,
                        "-"
                      )}
                      {renderLedgerRow(
                        t("map:codex.economy.locTroopSilver"),
                        ledger.locationSummary.estMonthlyTroopSilverUpkeep,
                        "-"
                      )}
                      {renderLedgerRow(
                        t("map:codex.economy.locTroopGrain"),
                        ledger.locationSummary.estMonthlyTroopGrainUpkeep,
                        "-"
                      )}
                      {renderLedgerRow(
                        t("map:codex.economy.locFortMaint"),
                        ledger.locationSummary.estMonthlyFortMaintenance,
                        "-"
                      )}
                    </>
                  ) : (
                    <div style={{ fontSize: 12, color: "#6A5F52" }}>
                      {t("map:codex.economy.noLocHint")}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: SCALING & DIMINISHING CURVES */}
          {activeTab === "curves" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div
                style={{
                  fontSize: 12,
                  color: "#8F221D",
                  fontWeight: 700,
                  padding: "6px 10px",
                  borderRadius: 4,
                  background: "rgba(184,49,42,0.08)",
                  border: "1px solid rgba(184,49,42,0.24)",
                }}
              >
                ● {t("map:codex.curves.pivotNote")}
              </div>

              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(min(280px, 100%), 1fr))",
                  gap: 12,
                }}
              >
                {/* Curve 1: Training Gain Curve */}
                <div
                  className="ir-aged-card"
                  style={{
                    padding: 12,
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                    minWidth: 0,
                  }}
                >
                  <strong style={{ fontSize: 13.5, color: "#1d1813" }}>
                    {t("map:codex.curves.trainingTitle")}
                  </strong>
                  <div style={{ fontSize: 11.5, color: "#5B5146", lineHeight: 1.45 }}>
                    {t("map:codex.curves.trainingDesc")}
                  </div>
                  {renderCurveSvg({
                    testId: "codex-svg-training",
                    ariaLabel: t("map:codex.curves.trainingTitle"),
                    points: trainingCurve.pts,
                    minX: 20,
                    maxX: 100,
                    minY: 0,
                    maxY: 100,
                    markerX: trainingCurve.clampedStat,
                    markerY: trainingCurve.curPct,
                    pivotX: trainingCurve.pivotX,
                    xAxisLabel: t("map:codex.curves.xAxisStat"),
                    yAxisLabel: t("map:codex.curves.yAxisChance"),
                    xTicks: [20, 40, 60, 78, 92, 100],
                    yTicks: [0, 25, 50, 75, 100],
                    strokeColor: "#2D6A4F",
                    fillColor: "rgba(45,106,79,0.12)",
                  })}
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      flexWrap: "wrap",
                      gap: 6,
                      fontSize: 11.5,
                    }}
                  >
                    <span style={{ color: "#B8312A", fontWeight: 700 }}>
                      ●{" "}
                      {t("map:codex.currentMarker", {
                        value: trainingCurve.curStat,
                        eff: trainingCurve.curPct,
                      })}
                    </span>
                    <span style={{ color: "#6E4E1E", fontWeight: 600 }}>
                      {t("map:codex.softCapPivot", {
                        pivot: trainingCurve.pivotX,
                      })}
                    </span>
                  </div>
                </div>

                {/* Curve 2: Combat / Intellect Mitigation Curve */}
                <div
                  className="ir-aged-card"
                  style={{
                    padding: 12,
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                    minWidth: 0,
                  }}
                >
                  <strong style={{ fontSize: 13.5, color: "#1d1813" }}>
                    {t("map:codex.curves.combatMitigationTitle")}
                  </strong>
                  <div style={{ fontSize: 11.5, color: "#5B5146", lineHeight: 1.45 }}>
                    {t("map:codex.curves.combatMitigationDesc")}
                  </div>
                  {renderCurveSvg({
                    testId: "codex-svg-mitigation",
                    ariaLabel: t("map:codex.curves.combatMitigationTitle"),
                    points: mitigationCurve.fieldPts,
                    secondaryPoints: mitigationCurve.intPts,
                    minX: 0,
                    maxX: 120,
                    minY: 0,
                    maxY: 100,
                    markerX: mitigationCurve.clampedVal,
                    markerY: mitigationCurve.curTakenPct,
                    pivotX: mitigationCurve.pivotX,
                    xAxisLabel: t("map:codex.curves.xAxisDef"),
                    yAxisLabel: t("map:codex.curves.yAxisMitigation"),
                    xTicks: [0, 30, 56, 90, 120],
                    yTicks: [0, 25, 50, 75, 100],
                    strokeColor: "#2B251F",
                    fillColor: "rgba(43,37,31,0.1)",
                  })}
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      flexWrap: "wrap",
                      gap: 6,
                      fontSize: 11.5,
                    }}
                  >
                    <span style={{ color: "#B8312A", fontWeight: 700 }}>
                      ●{" "}
                      {t("map:codex.currentMarker", {
                        value: mitigationCurve.curVal,
                        eff: mitigationCurve.curTakenPct,
                      })}
                    </span>
                    <span style={{ color: "#6E4E1E", fontWeight: 600 }}>
                      {t("map:codex.softCapPivot", {
                        pivot: mitigationCurve.pivotX,
                      })}
                    </span>
                  </div>
                </div>

                {/* Curve 3: Bulk Caravan Slippage Curve */}
                <div
                  className="ir-aged-card"
                  style={{
                    padding: 12,
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                    minWidth: 0,
                  }}
                >
                  <strong style={{ fontSize: 13.5, color: "#1d1813" }}>
                    {t("map:codex.curves.tradeSlippageTitle")}
                  </strong>
                  <div style={{ fontSize: 11.5, color: "#5B5146", lineHeight: 1.45 }}>
                    {t("map:codex.curves.tradeSlippageDesc")}
                  </div>
                  {renderCurveSvg({
                    testId: "codex-svg-slippage",
                    ariaLabel: t("map:codex.curves.tradeSlippageTitle"),
                    points: slippageCurve.pts,
                    minX: 1,
                    maxX: 40,
                    minY: 30,
                    maxY: 100,
                    markerX: slippageCurve.clampedQty,
                    markerY: slippageCurve.curYieldPct,
                    pivotX: slippageCurve.pivot,
                    xAxisLabel: t("map:codex.curves.xAxisQty"),
                    yAxisLabel: t("map:codex.curves.yAxisMult"),
                    xTicks: [1, 10, 20, 30, 40],
                    yTicks: [30, 50, 75, 100],
                    strokeColor: "#8A5A1E",
                    fillColor: "rgba(196,154,62,0.16)",
                  })}
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      flexWrap: "wrap",
                      gap: 6,
                      fontSize: 11.5,
                    }}
                  >
                    <span style={{ color: "#B8312A", fontWeight: 700 }}>
                      ●{" "}
                      {t("map:codex.currentMarker", {
                        value: slippageCurve.sampleQty,
                        eff: slippageCurve.curYieldPct,
                      })}
                    </span>
                    <span style={{ color: "#6E4E1E", fontWeight: 600 }}>
                      {t("map:codex.softCapPivot", {
                        pivot: `${slippageCurve.pivot} · ${slippageCurve.maxMultCap.toFixed(2)}×`,
                      })}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: EQUIPMENT & MANUALS FEP AUDIT */}
          {activeTab === "equipment" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div
                className="ir-aged-card"
                style={{
                  padding: "9px 12px",
                  fontSize: 13,
                  fontWeight: 700,
                  color: "#2D4C3E",
                }}
              >
                {t("map:codex.equipment.totalSummary", {
                  ep10: loadoutAudit.totalEquippedEp10,
                  fep: loadoutAudit.totalEquippedFep,
                  mastery: loadoutAudit.totalMasteryAttrBonus,
                })}
              </div>

              {/* Equipped Gear & Active Treasures */}
              <div
                className="ir-aged-card"
                style={{ padding: 12, display: "flex", flexDirection: "column", gap: 8 }}
              >
                <strong style={{ fontSize: 13.5, color: "#1d1813" }}>
                  {t("map:codex.equipment.loadoutTitle")}
                </strong>
                <div style={{ overflowX: "auto", maxWidth: "100%" }}>
                  <table
                    style={{
                      width: "100%",
                      borderCollapse: "collapse",
                      fontSize: 12,
                      minWidth: 460,
                    }}
                  >
                    <thead>
                      <tr
                        style={{
                          borderBottom: "1px solid rgba(43,37,31,0.28)",
                          color: "#5B5146",
                          textAlign: "left",
                        }}
                      >
                        <th style={{ padding: "5px 6px" }}>{t("map:codex.equipment.colSlot")}</th>
                        <th style={{ padding: "5px 6px" }}>{t("map:codex.equipment.colItem")}</th>
                        <th style={{ padding: "5px 6px" }}>{t("map:codex.equipment.colTier")}</th>
                        <th style={{ padding: "5px 6px" }}>{t("map:codex.equipment.colEp10")}</th>
                        <th style={{ padding: "5px 6px" }}>{t("map:codex.equipment.colFep")}</th>
                        <th style={{ padding: "5px 6px" }}>{t("map:codex.equipment.colRating")}</th>
                        <th style={{ padding: "5px 6px" }}>{t("map:codex.equipment.colMastery")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {EQUIPMENT_MASTERY_SLOTS.map((slot) => {
                        const entry = loadoutAudit.equippedSlots[slot];
                        if (!entry) {
                          return (
                            <tr
                              key={slot}
                              style={{ borderBottom: "1px dashed rgba(43,37,31,0.16)" }}
                            >
                              <td style={{ padding: "6px", fontWeight: 700 }}>
                                {slotLabel(slot)}
                              </td>
                              <td colSpan={6} style={{ padding: "6px", color: "#7A7066" }}>
                                {t("map:codex.equipment.emptySlot")}
                              </td>
                            </tr>
                          );
                        }
                        const badge = ratingBadgeColors(entry.valueRating);
                        const tp = entry.temperPreview;
                        return (
                          <tr
                            key={slot}
                            style={{ borderBottom: "1px dashed rgba(43,37,31,0.16)" }}
                          >
                            <td style={{ padding: "6px", fontWeight: 700, whiteSpace: "nowrap" }}>
                              {slotLabel(slot)}
                            </td>
                            <td style={{ padding: "6px", fontWeight: 700, color: "#1d1813" }}>
                              {entry.name}
                            </td>
                            <td style={{ padding: "6px" }}>T{entry.tier}</td>
                            <td style={{ padding: "6px" }}>{entry.ep10}</td>
                            <td style={{ padding: "6px", fontWeight: 700 }}>{entry.fep}</td>
                            <td style={{ padding: "6px" }}>
                              <span
                                className="ir-badge"
                                style={{
                                  background: badge.bg,
                                  color: badge.fg,
                                  borderColor: badge.border,
                                  fontWeight: 800,
                                }}
                              >
                                {entry.valueRating}
                              </span>
                            </td>
                            <td style={{ padding: "6px", fontSize: 11.5 }}>
                              <div style={{ color: "#B8312A", fontWeight: 700 }}>
                                {formatStars(entry.masteryStar)}
                              </div>
                              {tp && (
                                <div style={{ color: "#5B5146" }}>
                                  {tp.nextStar !== null && tp.nextCost !== null
                                    ? t("map:codex.equipment.temperPreview", {
                                        star: tp.nextStar,
                                        stat: t(`common:stats.full.${tp.primaryStat}`),
                                        delta: tp.deltaBonus,
                                        cost: tp.nextCost,
                                      })
                                    : t("map:codex.equipment.temperMaxed")}
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                      {loadoutAudit.activeTreasures.map((entry) => {
                        const badge = ratingBadgeColors(entry.valueRating);
                        return (
                          <tr
                            key={entry.itemId}
                            style={{ borderBottom: "1px dashed rgba(43,37,31,0.16)" }}
                          >
                            <td style={{ padding: "6px", whiteSpace: "nowrap" }}>
                              <span
                                className="ir-badge"
                                style={{ color: "#2D6A4F", borderColor: "#4B6D5B" }}
                              >
                                {t("map:codex.equipment.passiveActiveBadge")}
                              </span>
                            </td>
                            <td style={{ padding: "6px", fontWeight: 700, color: "#1d1813" }}>
                              {entry.name}
                            </td>
                            <td style={{ padding: "6px" }}>T{entry.tier}</td>
                            <td style={{ padding: "6px" }}>{entry.ep10}</td>
                            <td style={{ padding: "6px", fontWeight: 700 }}>{entry.fep}</td>
                            <td style={{ padding: "6px" }}>
                              <span
                                className="ir-badge"
                                style={{
                                  background: badge.bg,
                                  color: badge.fg,
                                  borderColor: badge.border,
                                  fontWeight: 800,
                                }}
                              >
                                {entry.valueRating}
                              </span>
                            </td>
                            <td style={{ padding: "6px", color: "#5B5146" }}>
                              {entry.costPerEp10}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Backpack Candidates & Reserve Relics */}
              {(loadoutAudit.backpackCandidates.length > 0 ||
                loadoutAudit.inactiveTreasures.length > 0) && (
                <div
                  className="ir-aged-card"
                  style={{ padding: 12, display: "flex", flexDirection: "column", gap: 8 }}
                >
                  <strong style={{ fontSize: 13.5, color: "#1d1813" }}>
                    {t("map:codex.equipment.backpackTitle")}
                  </strong>
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns:
                        "repeat(auto-fit, minmax(min(240px, 100%), 1fr))",
                      gap: 8,
                    }}
                  >
                    {[...loadoutAudit.backpackCandidates, ...loadoutAudit.inactiveTreasures].map(
                      (entry) => {
                        const badge = ratingBadgeColors(entry.valueRating);
                        return (
                          <div
                            key={entry.itemId}
                            style={{
                              padding: "8px 10px",
                              borderRadius: 5,
                              background: "rgba(43,37,31,0.05)",
                              border: "1px solid rgba(110,88,58,0.28)",
                              display: "flex",
                              flexDirection: "column",
                              gap: 4,
                              fontSize: 12,
                            }}
                          >
                            <div
                              style={{
                                display: "flex",
                                justifyContent: "space-between",
                                alignItems: "center",
                                gap: 6,
                              }}
                            >
                              <strong style={{ color: "#1d1813" }}>{entry.name}</strong>
                              <span
                                className="ir-badge"
                                style={{
                                  background: badge.bg,
                                  color: badge.fg,
                                  borderColor: badge.border,
                                }}
                              >
                                {entry.valueRating}
                              </span>
                            </div>
                            <div style={{ color: "#5B5146", fontSize: 11.5 }}>
                              T{entry.tier} · {t("map:codex.equipment.colEp10")} {entry.ep10} ·{" "}
                              {t("map:codex.equipment.colFep")} {entry.fep} ·{" "}
                              {t("map:codex.equipment.colPrice")} {entry.basePrice}
                            </div>
                            {entry.kind === "treasure" && (
                              <span style={{ fontSize: 11, color: "#7A7066" }}>
                                {t("map:codex.equipment.passiveInactiveBadge")}
                              </span>
                            )}
                          </div>
                        );
                      }
                    )}
                  </div>
                </div>
              )}

              {/* Monthly Rare Pavilion Preview at Current Location */}
              <div
                className="ir-aged-card"
                style={{ padding: 12, display: "flex", flexDirection: "column", gap: 8 }}
              >
                <strong style={{ fontSize: 13.5, color: "#8F221D" }}>
                  {t("city:market.rareCatalogTitle")}
                </strong>
                {rareCatalogItems.length === 0 ? (
                  <div style={{ fontSize: 12, color: "#6A5F52" }}>
                    {t("city:market.rareCatalogEmpty")}
                  </div>
                ) : (
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns:
                        "repeat(auto-fit, minmax(min(240px, 100%), 1fr))",
                      gap: 8,
                    }}
                  >
                    {rareCatalogItems.map((entry) => (
                      <div
                        key={entry.def.id}
                        style={{
                          padding: "8px 10px",
                          borderRadius: 5,
                          background: "rgba(250,242,226,0.72)",
                          border: "1px solid rgba(184,49,42,0.28)",
                          display: "flex",
                          flexDirection: "column",
                          gap: 4,
                          fontSize: 12,
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            gap: 6,
                          }}
                        >
                          <strong style={{ color: "#1d1813" }}>{entry.def.name}</strong>
                          <span className="ir-badge">T{entry.def.tier}</span>
                        </div>
                        <div style={{ fontSize: 11.5, color: "#5B5146", lineHeight: 1.4 }}>
                          {entry.def.description}
                        </div>
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            fontSize: 11.5,
                            color: "#6E4E1E",
                            fontWeight: 700,
                          }}
                        >
                          <span>
                            {t("map:codex.equipment.colEp10")} {entry.ep10} ·{" "}
                            {t("map:codex.equipment.colFep")} {entry.fep}
                          </span>
                          <span>
                            {t("city:cityScroll.blacksmith.priceValue", {
                              price: entry.price,
                            })}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 4: COMBAT COUNTERS & TACTICS */}
          {activeTab === "tactics" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              {/* Duel 4-Policy Counter Matrix */}
              <div
                className="ir-aged-card"
                style={{ padding: 12, display: "flex", flexDirection: "column", gap: 8 }}
              >
                <strong style={{ fontSize: 13.5, color: "#1d1813" }}>
                  {t("map:codex.tactics.duelPolicyTitle")}
                </strong>
                <div style={{ fontSize: 12, color: "#5B5146" }}>
                  {t("map:codex.tactics.duelPolicyDesc")}
                </div>
                <div style={{ overflowX: "auto", maxWidth: "100%" }}>
                  <table
                    style={{
                      width: "100%",
                      borderCollapse: "collapse",
                      fontSize: 12,
                      minWidth: 440,
                    }}
                  >
                    <thead>
                      <tr
                        style={{
                          borderBottom: "1px solid rgba(43,37,31,0.28)",
                          color: "#5B5146",
                          textAlign: "left",
                        }}
                      >
                        <th style={{ padding: "5px 6px" }}>{t("map:codex.tactics.colActor")}</th>
                        <th style={{ padding: "5px 6px" }}>{t("map:codex.tactics.colStrongAgainst")}</th>
                        <th style={{ padding: "5px 6px" }}>{t("map:codex.tactics.colWeakAgainst")}</th>
                        <th style={{ padding: "5px 6px" }}>{t("map:codex.tactics.colMult")}</th>
                        <th style={{ padding: "5px 6px" }}>{t("map:codex.tactics.colNotes")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {duelMatrixRows.map((row) => (
                        <tr
                          key={row.actor}
                          style={{ borderBottom: "1px dashed rgba(43,37,31,0.16)" }}
                        >
                          <td style={{ padding: "6px", fontWeight: 700, color: "#1d1813" }}>
                            {t(`combat:duelView.policies.${row.actor}.short`)}
                          </td>
                          <td style={{ padding: "6px", color: "#2D6A4F", fontWeight: 600 }}>
                            {row.strongVs
                              .map((p) => t(`combat:duelView.policies.${p}.short`))
                              .join(" / ") || "—"}
                          </td>
                          <td style={{ padding: "6px", color: "#B8312A", fontWeight: 600 }}>
                            {row.weakVs
                              .map((p) => t(`combat:duelView.policies.${p}.short`))
                              .join(" / ") || "—"}
                          </td>
                          <td style={{ padding: "6px", whiteSpace: "nowrap" }}>
                            ×{row.lowMult.toFixed(2)} ~ ×{row.peakMult.toFixed(2)}
                          </td>
                          <td style={{ padding: "6px", color: "#4E463D" }}>
                            {t(`combat:duelView.policies.${row.actor}.desc`)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div
                  style={{
                    fontSize: 11.5,
                    color: "#8F221D",
                    fontWeight: 600,
                    paddingTop: 4,
                  }}
                >
                  ★ {t("map:codex.tactics.resonanceNote")} (×
                  {cfg.duel.resonanceMult.toFixed(2)}, +{cfg.duel.spiritGain.resonanceRefund})
                </div>
              </div>

              {/* 5-Troop Counter Matrix */}
              <div
                className="ir-aged-card"
                style={{ padding: 12, display: "flex", flexDirection: "column", gap: 8 }}
              >
                <strong style={{ fontSize: 13.5, color: "#1d1813" }}>
                  {t("map:codex.tactics.troopCounterTitle")}
                </strong>
                <div style={{ fontSize: 12, color: "#5B5146" }}>
                  {t("map:codex.tactics.troopCounterDesc")}
                </div>
                <div style={{ overflowX: "auto", maxWidth: "100%" }}>
                  <table
                    style={{
                      width: "100%",
                      borderCollapse: "collapse",
                      fontSize: 12,
                      minWidth: 460,
                    }}
                  >
                    <thead>
                      <tr
                        style={{
                          borderBottom: "1px solid rgba(43,37,31,0.28)",
                          color: "#5B5146",
                          textAlign: "left",
                        }}
                      >
                        <th style={{ padding: "5px 6px" }}>{t("map:codex.tactics.colActor")}</th>
                        <th style={{ padding: "5px 6px" }}>{t("map:codex.tactics.colStrongAgainst")}</th>
                        <th style={{ padding: "5px 6px" }}>{t("map:codex.tactics.colWeakAgainst")}</th>
                        <th style={{ padding: "5px 6px" }}>{t("map:codex.tactics.colMult")}</th>
                        <th style={{ padding: "5px 6px" }}>{t("map:codex.tactics.colNotes")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {troopRows.map((def) => (
                        <tr
                          key={def.id}
                          style={{ borderBottom: "1px dashed rgba(43,37,31,0.16)" }}
                        >
                          <td style={{ padding: "6px", fontWeight: 700, color: "#1d1813" }}>
                            {def.name}
                          </td>
                          <td style={{ padding: "6px", color: "#2D6A4F", fontWeight: 600 }}>
                            {def.strongAgainst
                              .map((id) => state.troopTypes[id]?.name ?? id)
                              .join(" / ") || "—"}
                          </td>
                          <td style={{ padding: "6px", color: "#B8312A", fontWeight: 600 }}>
                            {def.weakAgainst
                              .map((id) => state.troopTypes[id]?.name ?? id)
                              .join(" / ") || "—"}
                          </td>
                          <td style={{ padding: "6px", whiteSpace: "nowrap" }}>
                            ×{cfg.battle.counterStrongMult.toFixed(2)} / ×
                            {cfg.battle.counterWeakMult.toFixed(2)}
                          </td>
                          <td style={{ padding: "6px", color: "#4E463D" }}>
                            {t(`city:cityScroll.gov.troopTrait.${def.id}`)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* 4-Formation Counter Cycle */}
              <div
                className="ir-aged-card"
                style={{ padding: 12, display: "flex", flexDirection: "column", gap: 8 }}
              >
                <strong style={{ fontSize: 13.5, color: "#1d1813" }}>
                  {t("map:codex.tactics.formationTitle")}
                </strong>
                <div style={{ fontSize: 12, color: "#5B5146" }}>
                  {t("map:codex.tactics.formationDesc")}
                </div>
                <div style={{ overflowX: "auto", maxWidth: "100%" }}>
                  <table
                    style={{
                      width: "100%",
                      borderCollapse: "collapse",
                      fontSize: 12,
                      minWidth: 440,
                    }}
                  >
                    <thead>
                      <tr
                        style={{
                          borderBottom: "1px solid rgba(43,37,31,0.28)",
                          color: "#5B5146",
                          textAlign: "left",
                        }}
                      >
                        <th style={{ padding: "5px 6px" }}>{t("map:codex.tactics.colActor")}</th>
                        <th style={{ padding: "5px 6px" }}>{t("map:codex.tactics.colStrongAgainst")}</th>
                        <th style={{ padding: "5px 6px" }}>{t("map:codex.tactics.colWeakAgainst")}</th>
                        <th style={{ padding: "5px 6px" }}>{t("map:codex.tactics.colMult")}</th>
                        <th style={{ padding: "5px 6px" }}>{t("map:codex.tactics.colNotes")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {formationRows.map((row) => (
                        <tr
                          key={row.id}
                          style={{ borderBottom: "1px dashed rgba(43,37,31,0.16)" }}
                        >
                          <td style={{ padding: "6px", fontWeight: 700, color: "#1d1813" }}>
                            {t(`sim:formation.${row.id}`)}
                          </td>
                          <td style={{ padding: "6px", color: "#2D6A4F", fontWeight: 600 }}>
                            {row.strongVs.map((f) => t(`sim:formation.${f}`)).join(" / ") || "—"}
                          </td>
                          <td style={{ padding: "6px", color: "#B8312A", fontWeight: 600 }}>
                            {row.weakVs.map((f) => t(`sim:formation.${f}`)).join(" / ") || "—"}
                          </td>
                          <td style={{ padding: "6px", whiteSpace: "nowrap" }}>
                            ×{cfg.battle.formationAdvMult.toFixed(2)} / ×
                            {cfg.battle.formationDisadvMult.toFixed(2)}
                          </td>
                          <td style={{ padding: "6px", color: "#4E463D" }}>
                            {t(`sim:formation.desc.${row.id}`)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default BalanceCodexModal;
