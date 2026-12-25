import fs from "node:fs";
import path from "node:path";
import type { BalanceSuiteResult } from "./suiteRunner";
import type { TrackId } from "../../src/sim/types";

export interface GeneratedBalanceReportFiles {
  readonly outputDir: string;
  readonly svgPaths: readonly string[];
  readonly markdownPath: string;
  readonly jsonPath: string;
}

const PALETTE = {
  bg: "#f7f3e8",
  panelBg: "#fdfbf4",
  border: "#cfc5b0",
  grid: "#e3dbc9",
  ink: "#24201c",
  muted: "#655c50",
  cinnabar: "#b43b2c",
  teal: "#276670",
  gold: "#a67521",
  jade: "#43754a",
  plum: "#6d487d",
  slate: "#4d5d73",
  safeBand: "#d8ead9",
  warnBand: "#f6dfd9",
} as const;

const TRACK_COLORS: Readonly<Record<TrackId, string>> = {
  court: PALETTE.cinnabar,
  sect: PALETTE.teal,
  merchant: PALETTE.gold,
  outlaw: PALETTE.plum,
};

function escXml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function fmtNum(n: number, digits = 1): string {
  return Number.isFinite(n) ? n.toFixed(digits) : "0";
}

function fmtPct(n: number): string {
  return `${(n * 100).toFixed(1)}%`;
}

function svgHeader(width: number, height: number, title: string, subtitle: string): string {
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" font-family="'PingFang SC','Noto Sans CJK SC','Microsoft YaHei',system-ui,sans-serif">`,
    `  <title>${escXml(title)}</title>`,
    `  <rect x="0" y="0" width="${width}" height="${height}" fill="${PALETTE.bg}"/>`,
    `  <rect x="12" y="12" width="${width - 24}" height="${height - 24}" rx="8" fill="none" stroke="${PALETTE.border}" stroke-width="1.5"/>`,
    `  <text x="32" y="44" font-size="20" font-weight="700" fill="${PALETTE.ink}">${escXml(title)}</text>`,
    `  <text x="32" y="66" font-size="12" fill="${PALETTE.muted}">${escXml(subtitle)}</text>`,
  ].join("\n");
}

function drawPanelFrame(
  x: number,
  y: number,
  w: number,
  h: number,
  title: string
): string {
  return [
    `  <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" fill="${PALETTE.panelBg}" stroke="${PALETTE.border}" stroke-width="1"/>`,
    `  <text x="${x + 14}" y="${y + 24}" font-size="13.5" font-weight="700" fill="${PALETTE.ink}">${escXml(title)}</text>`,
  ].join("\n");
}

function buildPolyline(points: ReadonlyArray<readonly [number, number]>): string {
  return points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
}

function interpolateHeatColor(winRate: number): string {
  // 0.35 -> cool blue-grey, 0.50 -> neutral parchment, 0.65 -> warm cinnabar
  const clamped = Math.max(0.25, Math.min(0.75, winRate));
  const delta = (clamped - 0.5) / 0.25; // [-1, +1]
  if (delta >= 0) {
    const r = Math.round(245 - delta * 45);
    const g = Math.round(240 - delta * 120);
    const b = Math.round(226 - delta * 130);
    return `rgb(${r},${g},${b})`;
  }
  const t = -delta;
  const r = Math.round(245 - t * 145);
  const g = Math.round(240 - t * 68);
  const b = Math.round(226 - t * 24);
  return `rgb(${r},${g},${b})`;
}

// =============================================================================
// SVG 01: Growth, Soft-Cap, Mitigation & Caravan Slippage Curves
// =============================================================================

export function renderGrowthAndDiminishingSvg(result: BalanceSuiteResult): string {
  const W = 1200;
  const H = 760;
  const parts: string[] = [
    svgHeader(
      W,
      H,
      "Iron Reign v0.41 — Growth, Combat Diminishing & Trade Slippage Curves",
      `Sampled directly from src/sim/formulas.ts & balanceConfig.ts | Generated ${result.generatedAt}`
    ),
  ];

  // Panel 1: Training Breakthrough Probability
  {
    const px = 32;
    const py = 86;
    const pw = 556;
    const ph = 310;
    parts.push(drawPanelFrame(px, py, pw, ph, "1. Stat Training Breakthrough Probability (Piecewise Knots)"));
    const ox = px + 56;
    const oy = py + 44;
    const cw = pw - 80;
    const ch = ph - 88;

    for (let i = 0; i <= 4; i += 1) {
      const y = oy + (ch * i) / 4;
      const val = 100 - i * 25;
      parts.push(`  <line x1="${ox}" y1="${y.toFixed(1)}" x2="${ox + cw}" y2="${y.toFixed(1)}" stroke="${PALETTE.grid}"/>`);
      parts.push(`  <text x="${ox - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="${PALETTE.muted}">${val}%</text>`);
    }
    const pts = result.curves.trainingSuccessCurve.map((p) => {
      const x = ox + ((p.stat - 40) / 60) * cw;
      const y = oy + (1 - p.chance) * ch;
      return [x, y] as const;
    });
    const area = `${ox},${oy + ch} ${buildPolyline(pts)} ${ox + cw},${oy + ch}`;
    parts.push(`  <polygon points="${area}" fill="${PALETTE.teal}" opacity="0.14"/>`);
    parts.push(`  <polyline points="${buildPolyline(pts)}" fill="none" stroke="${PALETTE.teal}" stroke-width="2.6"/>`);

    // Pivot annotations: stat 78, 85, 92
    for (const knot of [
      { stat: 78, chance: 1.0, label: "Pivot 78 (100%)" },
      { stat: 85, chance: 0.52, label: "85 (52%)" },
      { stat: 92, chance: 0.22, label: "92 (22%)" },
    ]) {
      const kx = ox + ((knot.stat - 40) / 60) * cw;
      const ky = oy + (1 - knot.chance) * ch;
      parts.push(`  <circle cx="${kx.toFixed(1)}" cy="${ky.toFixed(1)}" r="4.5" fill="${PALETTE.cinnabar}"/>`);
      parts.push(`  <text x="${(kx - 4).toFixed(1)}" y="${(ky - 10).toFixed(1)}" text-anchor="middle" font-size="10.5" font-weight="600" fill="${PALETTE.cinnabar}">${escXml(knot.label)}</text>`);
    }
    parts.push(`  <text x="${ox + cw / 2}" y="${py + ph - 14}" text-anchor="middle" font-size="11" fill="${PALETTE.muted}">Base Character Attribute (40 → 100)</text>`);
  }

  // Panel 2: Duel Strike Soft-Cap Curve
  {
    const px = 612;
    const py = 86;
    const pw = 556;
    const ph = 310;
    parts.push(drawPanelFrame(px, py, pw, ph, "2. Duel Strike Soft-Cap Curve (Knee = 56, Slope = 0.68)"));
    const ox = px + 56;
    const oy = py + 44;
    const cw = pw - 80;
    const ch = ph - 88;
    const maxVal = 115;

    for (let i = 0; i <= 4; i += 1) {
      const y = oy + (ch * i) / 4;
      const val = Math.round(maxVal * (1 - i / 4));
      parts.push(`  <line x1="${ox}" y1="${y.toFixed(1)}" x2="${ox + cw}" y2="${y.toFixed(1)}" stroke="${PALETTE.grid}"/>`);
      parts.push(`  <text x="${ox - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="${PALETTE.muted}">${val}</text>`);
    }
    const linPts = result.curves.strikeSoftCapCurve.map((p) => {
      const x = ox + ((p.raw - 10) / 100) * cw;
      const y = oy + (1 - p.raw / maxVal) * ch;
      return [x, y] as const;
    });
    const effPts = result.curves.strikeSoftCapCurve.map((p) => {
      const x = ox + ((p.raw - 10) / 100) * cw;
      const y = oy + (1 - p.effective / maxVal) * ch;
      return [x, y] as const;
    });
    parts.push(`  <polyline points="${buildPolyline(linPts)}" fill="none" stroke="${PALETTE.muted}" stroke-width="1.5" stroke-dasharray="5,4"/>`);
    parts.push(`  <polyline points="${buildPolyline(effPts)}" fill="none" stroke="${PALETTE.cinnabar}" stroke-width="2.6"/>`);

    const kneeX = ox + ((56 - 10) / 100) * cw;
    const kneeY = oy + (1 - 56 / maxVal) * ch;
    parts.push(`  <line x1="${kneeX.toFixed(1)}" y1="${oy}" x2="${kneeX.toFixed(1)}" y2="${oy + ch}" stroke="${PALETTE.gold}" stroke-dasharray="3,3"/>`);
    parts.push(`  <circle cx="${kneeX.toFixed(1)}" cy="${kneeY.toFixed(1)}" r="4.5" fill="${PALETTE.gold}"/>`);
    parts.push(`  <text x="${(kneeX + 8).toFixed(1)}" y="${(kneeY + 14).toFixed(1)}" font-size="10.5" font-weight="600" fill="${PALETTE.gold}">Soft-Cap Knee (56)</text>`);
    parts.push(`  <text x="${ox + cw / 2}" y="${py + ph - 14}" text-anchor="middle" font-size="11" fill="${PALETTE.muted}">Raw Pre-Cap Strike Damage (10 → 110)</text>`);
  }

  // Panel 3: Hyperbolic Defense / Intellect Mitigation
  {
    const px = 32;
    const py = 418;
    const pw = 556;
    const ph = 310;
    parts.push(drawPanelFrame(px, py, pw, ph, "3. Hyperbolic Defense / Rhetoric Mitigation K/(K+Def)"));
    const ox = px + 56;
    const oy = py + 44;
    const cw = pw - 80;
    const ch = ph - 88;

    for (let i = 0; i <= 4; i += 1) {
      const y = oy + (ch * i) / 4;
      const val = 100 - i * 25;
      parts.push(`  <line x1="${ox}" y1="${y.toFixed(1)}" x2="${ox + cw}" y2="${y.toFixed(1)}" stroke="${PALETTE.grid}"/>`);
      parts.push(`  <text x="${ox - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="${PALETTE.muted}">${val}%</text>`);
    }
    const pts = result.curves.defenseMitigationCurve.map((p) => {
      const x = ox + (p.defense / 120) * cw;
      const y = oy + (1 - p.mult) * ch;
      return [x, y] as const;
    });
    parts.push(`  <polyline points="${buildPolyline(pts)}" fill="none" stroke="${PALETTE.jade}" stroke-width="2.6"/>`);
    const p80 = result.curves.defenseMitigationCurve.find((p) => p.defense >= 78);
    if (p80) {
      const mx = ox + (p80.defense / 120) * cw;
      const my = oy + (1 - p80.mult) * ch;
      parts.push(`  <circle cx="${mx.toFixed(1)}" cy="${my.toFixed(1)}" r="4.5" fill="${PALETTE.cinnabar}"/>`);
      parts.push(`  <text x="${mx.toFixed(1)}" y="${(my - 10).toFixed(1)}" text-anchor="middle" font-size="10.5" font-weight="600" fill="${PALETTE.ink}">Def ${p80.defense} → ${fmtPct(p80.mult)} dmg taken</text>`);
    }
    parts.push(`  <text x="${ox + cw / 2}" y="${py + ph - 14}" text-anchor="middle" font-size="11" fill="${PALETTE.muted}">Defender Intellect / Armor Stat (0 → 120)</text>`);
  }

  // Panel 4: Caravan Bulk Slippage Curve
  {
    const px = 612;
    const py = 418;
    const pw = 556;
    const ph = 310;
    parts.push(drawPanelFrame(px, py, pw, ph, "4. Caravan Bulk Trade Slippage Curve (Pivot Qty = 10)"));
    const ox = px + 56;
    const oy = py + 44;
    const cw = pw - 80;
    const ch = ph - 88;

    for (let i = 0; i <= 4; i += 1) {
      const y = oy + (ch * i) / 4;
      const val = (1.0 - i * 0.15).toFixed(2);
      parts.push(`  <line x1="${ox}" y1="${y.toFixed(1)}" x2="${ox + cw}" y2="${y.toFixed(1)}" stroke="${PALETTE.grid}"/>`);
      parts.push(`  <text x="${ox - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="${PALETTE.muted}">${val}x</text>`);
    }
    const pts = result.curves.caravanSlippageCurve.map((p) => {
      const x = ox + ((p.qty - 1) / 39) * cw;
      const y = oy + ((1.0 - p.multiplier) / 0.6) * ch;
      return [x, y] as const;
    });
    parts.push(`  <polyline points="${buildPolyline(pts)}" fill="none" stroke="${PALETTE.gold}" stroke-width="2.6"/>`);
    const pivotX = ox + ((10 - 1) / 39) * cw;
    parts.push(`  <line x1="${pivotX.toFixed(1)}" y1="${oy}" x2="${pivotX.toFixed(1)}" y2="${oy + ch}" stroke="${PALETTE.cinnabar}" stroke-dasharray="4,3"/>`);
    parts.push(`  <circle cx="${pivotX.toFixed(1)}" cy="${oy.toFixed(1)}" r="4.5" fill="${PALETTE.cinnabar}"/>`);
    parts.push(`  <text x="${(pivotX + 8).toFixed(1)}" y="${(oy + 16).toFixed(1)}" font-size="10.5" font-weight="600" fill="${PALETTE.cinnabar}">Bulk Slippage Pivot (Qty 10)</text>`);
    parts.push(`  <text x="${ox + cw / 2}" y="${py + ph - 14}" text-anchor="middle" font-size="11" fill="${PALETTE.muted}">Caravan Cargo Quantity (1 → 40 Units)</text>`);
  }

  parts.push(`</svg>`);
  return parts.join("\n");
}

// =============================================================================
// SVG 02: 4-Archetype × 5-Troop Win-Rate Heatmaps + 21 Martial Card Shares
// =============================================================================

export function renderCombatMatrixSvg(result: BalanceSuiteResult): string {
  const W = 1240;
  const H = 860;
  const c = result.combatMonteCarlo;
  const parts: string[] = [
    svgHeader(
      W,
      H,
      "Iron Reign v0.41 — Combat Win-Rate Matrices & 21-Card Trigger Distribution",
      `Mirror Duel WR: ${fmtPct(c.mirrorPlayerWinRate)} | Avg TTK: ${c.avgEqualTierDuelTtk} bouts | Rhetoric Blind ${fmtPct(c.rhetoricBlindWinRate)} / Scouted ${fmtPct(c.rhetoricScoutedWinRate)}`
    ),
  ];

  // Top-Left: 4x4 Duel Archetype Matrix
  {
    const px = 32;
    const py = 86;
    const pw = 560;
    const ph = 356;
    parts.push(drawPanelFrame(px, py, pw, ph, "1. Duel 4-Archetype Swapped-Sides Win-Rate Matrix (Row vs Col)"));
    const ids = c.archetypeIds;
    const shortLabels: Record<string, string> = {
      pojun_aggro: "Pojun Aggro",
      xuanwu_def: "Xuanwu Def",
      lingshe_feint: "Lingshe Feint",
      zixia_focus: "Zixia Focus",
    };
    const cellW = 92;
    const cellH = 54;
    const ox = px + 116;
    const oy = py + 72;

    for (let j = 0; j < ids.length; j += 1) {
      const lbl = shortLabels[ids[j]!] ?? ids[j]!;
      parts.push(`  <text x="${ox + j * cellW + cellW / 2}" y="${oy - 10}" text-anchor="middle" font-size="11" font-weight="600" fill="${PALETTE.ink}">${escXml(lbl)}</text>`);
    }
    for (let i = 0; i < ids.length; i += 1) {
      const rId = ids[i]!;
      const lbl = shortLabels[rId] ?? rId;
      const ry = oy + i * cellH;
      parts.push(`  <text x="${ox - 10}" y="${ry + cellH / 2 + 4}" text-anchor="end" font-size="11" font-weight="600" fill="${PALETTE.ink}">${escXml(lbl)}</text>`);
      for (let j = 0; j < ids.length; j += 1) {
        const cId = ids[j]!;
        const wr = c.archetypePairMatrix[rId]?.[cId] ?? 0.5;
        const fill = i === j ? PALETTE.grid : interpolateHeatColor(wr);
        const rx = ox + j * cellW;
        parts.push(`  <rect x="${rx + 2}" y="${ry + 2}" width="${cellW - 4}" height="${cellH - 4}" rx="4" fill="${fill}" stroke="${PALETTE.border}"/>`);
        parts.push(`  <text x="${rx + cellW / 2}" y="${ry + cellH / 2 + 4}" text-anchor="middle" font-size="12" font-weight="${i === j ? "400" : "700"}" fill="${PALETTE.ink}">${i === j ? "—" : fmtPct(wr)}</text>`);
      }
      const overall = c.archetypeWinRates[rId] ?? 0.5;
      parts.push(`  <text x="${ox + ids.length * cellW + 10}" y="${ry + cellH / 2 + 4}" font-size="11.5" font-weight="700" fill="${PALETTE.teal}">Σ ${fmtPct(overall)}</text>`);
    }
    parts.push(`  <text x="${px + 16}" y="${py + ph - 18}" font-size="11" fill="${PALETTE.muted}">${escXml(`Gate target: overall [42%, 58%], single matchup <= 68% (observed max ${fmtPct(c.maxArchetypePairWinRate)})`)}</text>`);
  }

  // Top-Right: 5x5 Troop Type Matrix
  {
    const px = 612;
    const py = 86;
    const pw = 596;
    const ph = 356;
    parts.push(drawPanelFrame(px, py, pw, ph, "2. 14x10 Field Battle 5-Troop Win-Rate Matrix (Row vs Col)"));
    const ids = c.troopIds;
    const shortLabels: Record<string, string> = {
      sword_shield: "Sword",
      halberd: "Halberd",
      crossbow: "Crossbow",
      heavy_cavalry: "Cavalry",
      dead_squad: "DeadSq",
    };
    const cellW = 82;
    const cellH = 44;
    const ox = px + 92;
    const oy = py + 72;

    for (let j = 0; j < ids.length; j += 1) {
      const lbl = shortLabels[ids[j]!] ?? ids[j]!;
      parts.push(`  <text x="${ox + j * cellW + cellW / 2}" y="${oy - 10}" text-anchor="middle" font-size="11" font-weight="600" fill="${PALETTE.ink}">${escXml(lbl)}</text>`);
    }
    for (let i = 0; i < ids.length; i += 1) {
      const rId = ids[i]!;
      const lbl = shortLabels[rId] ?? rId;
      const ry = oy + i * cellH;
      parts.push(`  <text x="${ox - 10}" y="${ry + cellH / 2 + 4}" text-anchor="end" font-size="11" font-weight="600" fill="${PALETTE.ink}">${escXml(lbl)}</text>`);
      for (let j = 0; j < ids.length; j += 1) {
        const cId = ids[j]!;
        const wr = c.troopPairMatrix[rId]?.[cId] ?? 0.5;
        const fill = i === j ? PALETTE.grid : interpolateHeatColor(wr);
        const rx = ox + j * cellW;
        parts.push(`  <rect x="${rx + 2}" y="${ry + 2}" width="${cellW - 4}" height="${cellH - 4}" rx="4" fill="${fill}" stroke="${PALETTE.border}"/>`);
        parts.push(`  <text x="${rx + cellW / 2}" y="${ry + cellH / 2 + 4}" text-anchor="middle" font-size="11.5" font-weight="${i === j ? "400" : "700"}" fill="${PALETTE.ink}">${i === j ? "—" : fmtPct(wr)}</text>`);
      }
      const overall = c.troopFieldWinRates[rId] ?? 0.5;
      parts.push(`  <text x="${ox + ids.length * cellW + 8}" y="${ry + cellH / 2 + 4}" font-size="11.5" font-weight="700" fill="${PALETTE.teal}">Σ ${fmtPct(overall)}</text>`);
    }
    parts.push(`  <text x="${px + 16}" y="${py + ph - 18}" font-size="11" fill="${PALETTE.muted}">${escXml(`Halberd vs Cav: ${fmtPct(c.halberdVsCavalryWinRate)} (>=58%) | 3x400 Split Inflation: ${fmtPct(c.splitStackDamageInflation3x)} (<=8%) | Formation RPS: ${fmtPct(c.formationCounterWinRate)}`)}</text>`);
  }

  // Bottom: 21 Martial Cards Trigger Share Bar Chart
  {
    const px = 32;
    const py = 462;
    const pw = 1176;
    const ph = 368;
    parts.push(drawPanelFrame(px, py, pw, ph, "3. 21 Martial Cards Same-Stance Full-Deck Trigger Share (>= 5.0% Zero Dead-Card Redline)"));
    const ox = px + 56;
    const oy = py + 48;
    const cw = pw - 86;
    const ch = ph - 144;
    const cards = c.martialCardShares;
    const maxShare = Math.max(0.28, ...cards.map((x) => x.share));

    for (let i = 0; i <= 4; i += 1) {
      const y = oy + (ch * i) / 4;
      const val = maxShare * (1 - i / 4);
      parts.push(`  <line x1="${ox}" y1="${y.toFixed(1)}" x2="${ox + cw}" y2="${y.toFixed(1)}" stroke="${PALETTE.grid}"/>`);
      parts.push(`  <text x="${ox - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="10.5" fill="${PALETTE.muted}">${fmtPct(val)}</text>`);
    }

    const stanceColors: Record<string, string> = {
      pojun: PALETTE.cinnabar,
      lingshe: PALETTE.teal,
      xuanwu: PALETTE.gold,
    };
    const slotW = cw / Math.max(1, cards.length);
    const barW = Math.max(14, slotW * 0.68);
    cards.forEach((card, idx) => {
      const bx = ox + idx * slotW + (slotW - barW) / 2;
      const bh = (card.share / maxShare) * ch;
      const by = oy + ch - bh;
      const color = stanceColors[card.stance] ?? PALETTE.slate;
      parts.push(`  <rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="3" fill="${color}" opacity="0.86"/>`);
      parts.push(`  <text x="${(bx + barW / 2).toFixed(1)}" y="${(by - 5).toFixed(1)}" text-anchor="middle" font-size="9.5" font-weight="600" fill="${PALETTE.ink}">${(card.share * 100).toFixed(1)}%</text>`);
      const shortId = card.id.replace(/^mc_/, "");
      parts.push(`  <text x="${(bx + barW / 2).toFixed(1)}" y="${(oy + ch + 12).toFixed(1)}" transform="rotate(34 ${(bx + barW / 2).toFixed(1)} ${(oy + ch + 12).toFixed(1)})" font-size="9.5" fill="${PALETTE.muted}">${escXml(shortId)} (T${card.tier})</text>`);
    });

    // 5% Dead-card redline
    const redY = oy + ch - (0.05 / maxShare) * ch;
    parts.push(`  <line x1="${ox}" y1="${redY.toFixed(1)}" x2="${ox + cw}" y2="${redY.toFixed(1)}" stroke="${PALETTE.cinnabar}" stroke-width="2" stroke-dasharray="6,4"/>`);
    parts.push(`  <text x="${ox + cw - 4}" y="${(redY - 6).toFixed(1)}" text-anchor="end" font-size="11" font-weight="700" fill="${PALETTE.cinnabar}">Dead-Card Redline: 5.0% (Observed Min: ${fmtPct(c.minMartialCardTriggerShare)})</text>`);
  }

  parts.push(`</svg>`);
  return parts.join("\n");
}

// =============================================================================
// SVG 03: 60-Month 4-Track + Greedy Stress Bot Wealth & Sources/Sinks
// =============================================================================

export function renderEconomy60MSvg(result: BalanceSuiteResult): string {
  const W = 1240;
  const H = 820;
  const eco = result.economy60M;
  const tracks: TrackId[] = ["court", "sect", "merchant", "outlaw"];
  const parts: string[] = [
    svgHeader(
      W,
      H,
      "Iron Reign v0.41 — 60-Month 4-Track Economy Curves & Greedy Arbitrage Guard",
      `Greedy Bot M12: ${eco.greedyArbitrageBot.m12Wealth.toLocaleString("en-US")} silver (<= 14,000) | Lost Caravans: ${eco.greedyArbitrageBot.lostCaravans + tracks.reduce((s, t) => s + eco.tracks[t].lostCaravans, 0)} | 4-Track Max/Min Ratio: ${eco.fourTrackWealthMaxMinRatio}x`
    ),
  ];

  // Top Panel: 60M Personal Wealth Curves + R4 Promotion Markers + Greedy Bot
  {
    const px = 32;
    const py = 86;
    const pw = 1176;
    const ph = 400;
    parts.push(drawPanelFrame(px, py, pw, ph, "1. 60-Month Personal Silver Trajectory (4 Realistic Track Bots + Greedy Arbitrage Bot)"));
    const ox = px + 76;
    const oy = py + 48;
    const cw = pw - 106;
    const ch = ph - 102;

    const allWealthVals = [
      15_000,
      ...tracks.flatMap((t) => eco.tracks[t].timeline.map((pt) => pt.wealth)),
      ...eco.greedyArbitrageBot.timeline.map((pt) => pt.wealth),
    ];
    const maxW = Math.ceil(Math.max(...allWealthVals) / 5000) * 5000;
    const maxMonth = Math.max(
      12,
      ...eco.tracks.court.timeline.map((pt) => pt.month)
    );

    for (let i = 0; i <= 4; i += 1) {
      const y = oy + (ch * i) / 4;
      const val = Math.round(maxW * (1 - i / 4));
      parts.push(`  <line x1="${ox}" y1="${y.toFixed(1)}" x2="${ox + cw}" y2="${y.toFixed(1)}" stroke="${PALETTE.grid}"/>`);
      parts.push(`  <text x="${ox - 10}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="${PALETTE.muted}">${val.toLocaleString("en-US")}</text>`);
    }
    for (let m = 0; m <= maxMonth; m += 12) {
      const x = ox + (m / maxMonth) * cw;
      parts.push(`  <line x1="${x.toFixed(1)}" y1="${oy}" x2="${x.toFixed(1)}" y2="${oy + ch}" stroke="${PALETTE.grid}"/>`);
      parts.push(`  <text x="${x.toFixed(1)}" y="${oy + ch + 18}" text-anchor="middle" font-size="11" fill="${PALETTE.muted}">M${m}</text>`);
    }

    // M12 14,000 greedy arbitrage cap reference marker
    const m12X = ox + (12 / maxMonth) * cw;
    const cap14Y = oy + (1 - 14_000 / maxW) * ch;
    parts.push(`  <line x1="${ox}" y1="${cap14Y.toFixed(1)}" x2="${(m12X + 18).toFixed(1)}" y2="${cap14Y.toFixed(1)}" stroke="${PALETTE.cinnabar}" stroke-dasharray="4,3"/>`);
    parts.push(`  <text x="${(m12X + 22).toFixed(1)}" y="${(cap14Y + 4).toFixed(1)}" font-size="10.5" font-weight="600" fill="${PALETTE.cinnabar}">M12 Cap 14,000 (Greedy: ${eco.greedyArbitrageBot.m12Wealth.toLocaleString("en-US")})</text>`);

    // Greedy bot dashed curve
    const greedyPts = eco.greedyArbitrageBot.timeline.map((pt) => [
      ox + (pt.month / maxMonth) * cw,
      oy + (1 - pt.wealth / maxW) * ch,
    ] as const);
    parts.push(`  <polyline points="${buildPolyline(greedyPts)}" fill="none" stroke="${PALETTE.ink}" stroke-width="2" stroke-dasharray="6,4"/>`);

    // 4 track curves + R4 promotion dots
    tracks.forEach((tr) => {
      const tm = eco.tracks[tr];
      const color = TRACK_COLORS[tr];
      const pts = tm.timeline.map((pt) => [
        ox + (pt.month / maxMonth) * cw,
        oy + (1 - pt.wealth / maxW) * ch,
      ] as const);
      parts.push(`  <polyline points="${buildPolyline(pts)}" fill="none" stroke="${color}" stroke-width="2.6"/>`);
      if (tm.rank4Month !== null) {
        const r4Pt = tm.timeline.find((p) => p.month === tm.rank4Month);
        if (r4Pt) {
          const rx = ox + (r4Pt.month / maxMonth) * cw;
          const ry = oy + (1 - r4Pt.wealth / maxW) * ch;
          parts.push(`  <circle cx="${rx.toFixed(1)}" cy="${ry.toFixed(1)}" r="5" fill="${color}" stroke="#fff" stroke-width="1.5"/>`);
          parts.push(`  <text x="${(rx + 6).toFixed(1)}" y="${(ry - 6).toFixed(1)}" font-size="10" font-weight="700" fill="${color}">${tr} R4@M${tm.rank4Month}</text>`);
        }
      }
    });

    // Legend
    const legendItems: Array<{ label: string; color: string; dashed?: boolean }> = [
      { label: `Court (R4@M${eco.tracks.court.rank4Month ?? "-"})`, color: TRACK_COLORS.court },
      { label: `Sect (R4@M${eco.tracks.sect.rank4Month ?? "-"})`, color: TRACK_COLORS.sect },
      { label: `Merchant (R4@M${eco.tracks.merchant.rank4Month ?? "-"})`, color: TRACK_COLORS.merchant },
      { label: `Outlaw (R4@M${eco.tracks.outlaw.rank4Month ?? "-"})`, color: TRACK_COLORS.outlaw },
      { label: "Greedy Arbitrage Bot", color: PALETTE.ink, dashed: true },
    ];
    legendItems.forEach((item, idx) => {
      const lx = ox + idx * 215;
      const ly = py + ph - 16;
      parts.push(`  <line x1="${lx}" y1="${ly - 4}" x2="${lx + 22}" y2="${ly - 4}" stroke="${item.color}" stroke-width="2.5"${item.dashed ? ' stroke-dasharray="5,3"' : ""}/>`);
      parts.push(`  <text x="${lx + 28}" y="${ly}" font-size="11" fill="${PALETTE.ink}">${escXml(item.label)}</text>`);
    });
  }

  // Bottom Panel: 4-Track Cumulative Inflow vs Real Sink Bar Comparison
  {
    const px = 32;
    const py = 506;
    const pw = 1176;
    const ph = 282;
    parts.push(drawPanelFrame(px, py, pw, ph, "2. 60-Month Cumulative Sources (Inflow) vs Real Sinks & Ending Silver per Track"));
    const ox = px + 76;
    const oy = py + 48;
    const cw = pw - 106;
    const ch = ph - 96;
    const maxVal = Math.max(
      10_000,
      ...tracks.flatMap((t) => [
        eco.tracks[t].totalInflow,
        eco.tracks[t].totalRealSink,
        eco.tracks[t].endingWealth,
      ])
    );

    for (let i = 0; i <= 3; i += 1) {
      const y = oy + (ch * i) / 3;
      const val = Math.round(maxVal * (1 - i / 3));
      parts.push(`  <line x1="${ox}" y1="${y.toFixed(1)}" x2="${ox + cw}" y2="${y.toFixed(1)}" stroke="${PALETTE.grid}"/>`);
      parts.push(`  <text x="${ox - 10}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="${PALETTE.muted}">${val.toLocaleString("en-US")}</text>`);
    }

    const groupW = cw / tracks.length;
    const barW = 48;
    tracks.forEach((tr, idx) => {
      const tm = eco.tracks[tr];
      const gx = ox + idx * groupW + groupW / 2;
      const bars = [
        { val: tm.totalInflow, color: PALETTE.teal, label: "Inflow" },
        { val: tm.totalRealSink, color: PALETTE.cinnabar, label: "Sinks" },
        { val: tm.endingWealth, color: PALETTE.gold, label: "End" },
      ];
      bars.forEach((b, bIdx) => {
        const bx = gx - (barW * 1.5 + 8) + bIdx * (barW + 8);
        const bh = (b.val / maxVal) * ch;
        const by = oy + ch - bh;
        parts.push(`  <rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${barW}" height="${bh.toFixed(1)}" rx="3" fill="${b.color}" opacity="0.86"/>`);
        parts.push(`  <text x="${(bx + barW / 2).toFixed(1)}" y="${(by - 5).toFixed(1)}" text-anchor="middle" font-size="9.5" font-weight="600" fill="${PALETTE.ink}">${b.val.toLocaleString("en-US")}</text>`);
      });
      parts.push(`  <text x="${gx.toFixed(1)}" y="${oy + ch + 18}" text-anchor="middle" font-size="12" font-weight="700" fill="${TRACK_COLORS[tr]}">${tr.toUpperCase()} (Ratio ${tm.inflowToRealSinkRatio}x)</text>`);
    });
    parts.push(`  <text x="${ox}" y="${py + ph - 12}" font-size="10.5" fill="${PALETTE.muted}">Bar triad: Teal = Cumulative Inflow | Cinnabar = Real Sinks Spent | Gold = M60 Ending Wealth</text>`);
  }

  parts.push(`</svg>`);
  return parts.join("\n");
}

// =============================================================================
// SVG 04: 60-Month Macro Money Supply, Gini Convergence & 18-Org Treasury Bars
// =============================================================================

export function renderMacroInflationAndGiniSvg(result: BalanceSuiteResult): string {
  const W = 1240;
  const H = 800;
  const eco = result.economy60M;
  const parts: string[] = [
    svgHeader(
      W,
      H,
      "Iron Reign v0.41 — 60-Month Macro Inflation, Gini Convergence & Org Treasuries",
      `M60 Money Supply: ${eco.macroMoneySupplyMultiplier.toFixed(3)}x [1.10x, 2.60x] | Org Gini: ${eco.orgTreasuryGini.toFixed(3)} [0.22, 0.48] | Char Gini: ${eco.charWealthGini.toFixed(3)} (<= 0.50) | Bankruptcies: ${eco.bankruptOrgCount}`
    ),
  ];

  const maxMonth = Math.max(12, ...eco.macroTimeline.map((p) => p.month));

  // Top-Left: Money Supply Multiplier Curve
  {
    const px = 32;
    const py = 86;
    const pw = 574;
    const ph = 330;
    parts.push(drawPanelFrame(px, py, pw, ph, "1. Map-Wide Money Supply Multiplier (60-Month Safe Band [1.10x, 2.60x])"));
    const ox = px + 60;
    const oy = py + 46;
    const cw = pw - 84;
    const ch = ph - 92;
    const maxY = 3.0;

    // Safe band [1.10, 2.60]
    const bandTop = oy + (1 - 2.6 / maxY) * ch;
    const bandBot = oy + (1 - 1.1 / maxY) * ch;
    parts.push(`  <rect x="${ox}" y="${bandTop.toFixed(1)}" width="${cw}" height="${(bandBot - bandTop).toFixed(1)}" fill="${PALETTE.safeBand}" opacity="0.65"/>`);

    for (let i = 0; i <= 3; i += 1) {
      const val = i;
      const y = oy + (1 - val / maxY) * ch;
      parts.push(`  <line x1="${ox}" y1="${y.toFixed(1)}" x2="${ox + cw}" y2="${y.toFixed(1)}" stroke="${PALETTE.grid}"/>`);
      parts.push(`  <text x="${ox - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="${PALETTE.muted}">${val.toFixed(1)}x</text>`);
    }
    const pts = eco.macroTimeline.map((p) => [
      ox + (p.month / maxMonth) * cw,
      oy + (1 - Math.min(maxY, p.inflationMult) / maxY) * ch,
    ] as const);
    parts.push(`  <polyline points="${buildPolyline(pts)}" fill="none" stroke="${PALETTE.teal}" stroke-width="2.8"/>`);
    const last = pts[pts.length - 1];
    if (last) {
      parts.push(`  <circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="4.5" fill="${PALETTE.cinnabar}"/>`);
      parts.push(`  <text x="${(last[0] - 8).toFixed(1)}" y="${(last[1] - 10).toFixed(1)}" text-anchor="end" font-size="11.5" font-weight="700" fill="${PALETTE.ink}">M${maxMonth}: ${eco.macroMoneySupplyMultiplier.toFixed(3)}x</text>`);
    }
    parts.push(`  <text x="${ox + cw / 2}" y="${py + ph - 14}" text-anchor="middle" font-size="11" fill="${PALETTE.muted}">Simulation Month (M0 → M${maxMonth})</text>`);
  }

  // Top-Right: Org Gini & Char Gini Curves
  {
    const px = 634;
    const py = 86;
    const pw = 574;
    const ph = 330;
    parts.push(drawPanelFrame(px, py, pw, ph, "2. Organization Treasury Gini & Alive Character Wealth Gini Convergence"));
    const ox = px + 60;
    const oy = py + 46;
    const cw = pw - 84;
    const ch = ph - 92;
    const maxY = 0.65;

    // Org Gini safe band [0.22, 0.48]
    const bandTop = oy + (1 - 0.48 / maxY) * ch;
    const bandBot = oy + (1 - 0.22 / maxY) * ch;
    parts.push(`  <rect x="${ox}" y="${bandTop.toFixed(1)}" width="${cw}" height="${(bandBot - bandTop).toFixed(1)}" fill="${PALETTE.safeBand}" opacity="0.55"/>`);

    for (const val of [0, 0.2, 0.4, 0.6]) {
      const y = oy + (1 - val / maxY) * ch;
      parts.push(`  <line x1="${ox}" y1="${y.toFixed(1)}" x2="${ox + cw}" y2="${y.toFixed(1)}" stroke="${PALETTE.grid}"/>`);
      parts.push(`  <text x="${ox - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="${PALETTE.muted}">${val.toFixed(2)}</text>`);
    }
    const orgPts = eco.macroTimeline.map((p) => [
      ox + (p.month / maxMonth) * cw,
      oy + (1 - Math.min(maxY, p.orgGini) / maxY) * ch,
    ] as const);
    const charPts = eco.macroTimeline.map((p) => [
      ox + (p.month / maxMonth) * cw,
      oy + (1 - Math.min(maxY, p.charGini) / maxY) * ch,
    ] as const);
    parts.push(`  <polyline points="${buildPolyline(orgPts)}" fill="none" stroke="${PALETTE.cinnabar}" stroke-width="2.6"/>`);
    parts.push(`  <polyline points="${buildPolyline(charPts)}" fill="none" stroke="${PALETTE.plum}" stroke-width="2.6"/>`);
    const lim50Y = oy + (1 - 0.5 / maxY) * ch;
    parts.push(`  <line x1="${ox}" y1="${lim50Y.toFixed(1)}" x2="${ox + cw}" y2="${lim50Y.toFixed(1)}" stroke="${PALETTE.cinnabar}" stroke-dasharray="5,3"/>`);
    parts.push(`  <text x="${ox + 8}" y="${py + ph - 14}" font-size="11" fill="${PALETTE.cinnabar}">■ Org Gini: ${eco.orgTreasuryGini.toFixed(3)}</text>`);
    parts.push(`  <text x="${ox + 160}" y="${py + ph - 14}" font-size="11" fill="${PALETTE.plum}">■ Char Gini: ${eco.charWealthGini.toFixed(3)} (&lt;= 0.50)</text>`);
  }

  // Bottom: 18 Organizations Final Treasury Distribution
  {
    const px = 32;
    const py = 438;
    const pw = 1176;
    const ph = 332;
    parts.push(drawPanelFrame(px, py, pw, ph, "3. Active Organizations Final M60 Treasury Distribution (Zero Bankruptcies, Floor >= 1,200)"));
    const ox = px + 70;
    const oy = py + 46;
    const cw = pw - 96;
    const ch = ph - 134;
    const orgs = eco.orgFinalTreasuries;
    const maxT = Math.max(10_000, ...orgs.map((o) => o.treasury));

    for (let i = 0; i <= 4; i += 1) {
      const y = oy + (ch * i) / 4;
      const val = Math.round(maxT * (1 - i / 4));
      parts.push(`  <line x1="${ox}" y1="${y.toFixed(1)}" x2="${ox + cw}" y2="${y.toFixed(1)}" stroke="${PALETTE.grid}"/>`);
      parts.push(`  <text x="${ox - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="10.5" fill="${PALETTE.muted}">${val.toLocaleString("en-US")}</text>`);
    }

    const slotW = cw / Math.max(1, orgs.length);
    const barW = Math.max(16, slotW * 0.66);
    orgs.forEach((org, idx) => {
      const bx = ox + idx * slotW + (slotW - barW) / 2;
      const bh = (org.treasury / maxT) * ch;
      const by = oy + ch - bh;
      const fill = TRACK_COLORS[org.track] ?? PALETTE.slate;
      parts.push(`  <rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="3" fill="${fill}" opacity="0.86"/>`);
      parts.push(`  <text x="${(bx + barW / 2).toFixed(1)}" y="${(by - 4).toFixed(1)}" text-anchor="middle" font-size="9" fill="${PALETTE.ink}">${(org.treasury / 1000).toFixed(1)}k</text>`);
      const label = org.id.replace(/^org_/, "");
      parts.push(`  <text x="${(bx + barW / 2).toFixed(1)}" y="${(oy + ch + 12).toFixed(1)}" transform="rotate(32 ${(bx + barW / 2).toFixed(1)} ${(oy + ch + 12).toFixed(1)})" font-size="9.5" fill="${PALETTE.muted}">${escXml(label)}</text>`);
    });

    const floorY = oy + ch - (1200 / maxT) * ch;
    parts.push(`  <line x1="${ox}" y1="${floorY.toFixed(1)}" x2="${ox + cw}" y2="${floorY.toFixed(1)}" stroke="${PALETTE.cinnabar}" stroke-dasharray="5,3"/>`);
    parts.push(`  <text x="${ox + cw - 4}" y="${(floorY - 5).toFixed(1)}" text-anchor="end" font-size="10.5" font-weight="700" fill="${PALETTE.cinnabar}">Min Healthy Reserve: 1,200 (Observed Min: ${eco.minOrgTreasury.toLocaleString("en-US")})</text>`);
  }

  parts.push(`</svg>`);
  return parts.join("\n");
}

// =============================================================================
// Markdown Diagnostic Report
// =============================================================================

export function renderBalanceReportMarkdown(result: BalanceSuiteResult): string {
  const lines: string[] = [];
  const statusBadge = result.passed ? "PASS" : "FAIL";
  lines.push(`# Iron Reign (v0.41.0) Automated Numerical Balance Report`);
  lines.push("");
  lines.push(`- **Overall Verdict**: **${statusBadge}** (${result.checks.length - result.failures.length}/${result.checks.length} gates passed)`);
  lines.push(`- **Execution Time**: ${(result.durationMs / 1000).toFixed(2)}s`);
  lines.push(`- **Generated At**: ${result.generatedAt}`);
  lines.push("");

  lines.push(`## 1. Automated CI Gate Summary`);
  lines.push("");
  lines.push(`| Gate | Metric | Observed | Threshold | Status |`);
  lines.push(`| :--- | :--- | :--- | :--- | :---: |`);
  for (const ch of result.checks) {
    lines.push(
      `| ${ch.gate} | ${ch.label} | \`${ch.value}\` | \`${ch.threshold}\` | ${ch.passed ? "PASS" : "**FAIL**"} |`
    );
  }
  lines.push("");

  lines.push(`## 2. Offline Vector Curves (SVG Artifacts)`);
  lines.push("");
  lines.push(`- [01_growth_and_diminishing_curves.svg](./01_growth_and_diminishing_curves.svg) — Training probability knots, duel strike soft-cap, hyperbolic mitigation, caravan bulk slippage`);
  lines.push(`- [02_combat_winrate_matrix.svg](./02_combat_winrate_matrix.svg) — 4-archetype & 5-troop win-rate matrices, 21 martial card trigger shares`);
  lines.push(`- [03_economy_4track_60m_curves.svg](./03_economy_4track_60m_curves.svg) — 60-month 4-track & greedy arbitrage wealth trajectories and source/sink bars`);
  lines.push(`- [04_macro_inflation_and_gini.svg](./04_macro_inflation_and_gini.svg) — 60-month map money supply multiplier, Gini convergence & 18-org treasury distribution`);
  lines.push("");

  lines.push(`## 3. Gate 2 Combat & Martial Highlights`);
  lines.push("");
  lines.push(`### 9 Inner Arts Win-Rate Ranking`);
  lines.push(`| Inner Art | Tier | Win Rate |`);
  lines.push(`| :--- | :---: | ---: |`);
  for (const ia of result.combatMonteCarlo.innerArtWinRates) {
    lines.push(`| \`${ia.id}\` (${ia.name}) | T${ia.tier} | ${fmtPct(ia.winRate)} |`);
  }
  lines.push("");

  lines.push(`## 4. Gate 3 Four-Track 60-Month Economy Summary`);
  lines.push("");
  lines.push(`| Track | Char ID | R4 Month | Cum Inflow | Real Sinks | Ratio | M60 Wealth | Cap Decay Share | Lost Caravans |`);
  lines.push(`| :--- | :--- | :---: | ---: | ---: | ---: | ---: | ---: | :---: |`);
  for (const tr of ["court", "sect", "merchant", "outlaw"] as const) {
    const m = result.economy60M.tracks[tr];
    lines.push(
      `| ${tr} | \`${m.charId}\` | M${m.rank4Month ?? "N/A"} | ${m.totalInflow.toLocaleString("en-US")} | ${m.totalRealSink.toLocaleString("en-US")} | ${m.inflowToRealSinkRatio}x | ${m.endingWealth.toLocaleString("en-US")} | ${fmtPct(m.capDecayShare)} | ${m.lostCaravans} |`
    );
  }
  lines.push("");

  lines.push(`## 5. Gate 1 Full 52-Item FEP & Dispersion Audit`);
  lines.push("");
  lines.push(`| Item ID | Kind | Tier | Price | EP10 | FEP | Silver/FEP | Tier Mean | Dev % |`);
  lines.push(`| :--- | :--- | :---: | ---: | ---: | ---: | ---: | ---: | ---: |`);
  for (const row of result.itemPareto.rows) {
    lines.push(
      `| \`${row.id}\` | ${row.kind} | T${row.tier} | ${row.basePrice} | ${fmtNum(row.ep10, 1)} | ${fmtNum(row.fep, 1)} | ${fmtNum(row.costPerFep, 2)} | ${fmtNum(row.tierMeanCostPerFep, 2)} | ${fmtNum(row.deviationPct, 1)}% |`
    );
  }
  lines.push("");

  return lines.join("\n");
}

export function writeBalanceReportArtifacts(
  result: BalanceSuiteResult,
  outputDir: string
): GeneratedBalanceReportFiles {
  fs.mkdirSync(outputDir, { recursive: true });

  const svgEntries: Array<[string, string]> = [
    ["01_growth_and_diminishing_curves.svg", renderGrowthAndDiminishingSvg(result)],
    ["02_combat_winrate_matrix.svg", renderCombatMatrixSvg(result)],
    ["03_economy_4track_60m_curves.svg", renderEconomy60MSvg(result)],
    ["04_macro_inflation_and_gini.svg", renderMacroInflationAndGiniSvg(result)],
  ];

  const svgPaths: string[] = [];
  for (const [filename, content] of svgEntries) {
    const outPath = path.join(outputDir, filename);
    fs.writeFileSync(outPath, content, "utf8");
    svgPaths.push(outPath);
  }

  const markdownPath = path.join(outputDir, "balance_report.md");
  fs.writeFileSync(markdownPath, renderBalanceReportMarkdown(result), "utf8");

  const jsonPath = path.join(outputDir, "balance_metrics.json");
  fs.writeFileSync(jsonPath, JSON.stringify(result, null, 2), "utf8");

  return {
    outputDir,
    svgPaths,
    markdownPath,
    jsonPath,
  };
}
