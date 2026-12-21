// Song-dynasty 2D ink-wash tactical board renderer.
// Implements 14x10 battlefield rendering, hit-testing, tile/unit inspection,
// and reusable ink-splash / combat-juice VFX helpers.

import { t } from "../i18n/core";
import {
  BATTLE_GRID_HEIGHT,
  BATTLE_GRID_WIDTH,
  type BattleState,
  type BattleTile,
  type BattleUnit,
  type WindDirection,
} from "../sim/battle";
import type { Season, TroopType, WorldState } from "../sim/types";
import { getSceneArt } from "./artAssets";
import { canvasFont } from "./canvasFonts";
import { hexWithAlpha, INK_TONES, MINERAL_PIGMENTS, SEASON_PALETTES } from "./palette";
import {
  drawFeiBaiStroke,
  drawInkWashBlob,
  fillRicePaperBackdrop,
  updateAndDrawInkTouchRipples,
  updateAndDrawWeatherParticles,
  type InkTouchRipple,
  type WeatherParticle,
} from "./paperShader";

/**
 * QA-031: troop badge text. On tiny (<28px) mobile tiles, 4+ digit troop counts are
 * abbreviated (`1250` -> `1.3k`, `12400` -> `12k`) so the pill fits inside its own cell.
 */
export function formatTroopBadgeText(troops: number, cellSize: number): string {
  const n = Math.max(0, Math.round(troops));
  if (cellSize >= 28 || n < 1000) return String(n);
  if (n >= 10000) return `${Math.round(n / 1000)}k`;
  const k = (n / 1000).toFixed(1).replace(/\.0$/, "");
  return `${k}k`;
}

export interface TacticalCamera {
  zoom: number;
  panX: number;
  panY: number;
}

export function clampTacticalCamera(
  camera: TacticalCamera,
  canvasWidth: number,
  canvasHeight: number
): TacticalCamera {
  const zoom = Math.max(1, Math.min(1.85, camera.zoom));
  if (zoom <= 1.01) {
    return { zoom: 1, panX: 0, panY: 0 };
  }
  const scaledW = canvasWidth * zoom;
  const scaledH = canvasHeight * zoom;
  const margin = 12;
  const minPanX = canvasWidth - scaledW - margin;
  const maxPanX = margin;
  const minPanY = canvasHeight - scaledH - margin;
  const maxPanY = margin;
  return {
    zoom,
    panX: Math.max(minPanX, Math.min(maxPanX, camera.panX)),
    panY: Math.max(minPanY, Math.min(maxPanY, camera.panY)),
  };
}

export function focusTacticalCameraOnCell(
  canvasWidth: number,
  canvasHeight: number,
  cellX: number,
  cellY: number,
  zoom = 1.5
): TacticalCamera {
  const metrics = computeTacticalGridMetrics(
    canvasWidth,
    canvasHeight,
    BATTLE_GRID_WIDTH,
    BATTLE_GRID_HEIGHT,
    getBattleBoardPadding(canvasWidth)
  );
  const center = cellToCanvasCenter(metrics, cellX, cellY);
  const z = Math.max(1, Math.min(1.85, zoom));
  return clampTacticalCamera(
    {
      zoom: z,
      panX: canvasWidth * 0.5 - center.cx * z,
      panY: canvasHeight * 0.5 - center.cy * z,
    },
    canvasWidth,
    canvasHeight
  );
}

export interface TacticalBoardMetrics {
  cols: number;
  rows: number;
  canvasWidth: number;
  canvasHeight: number;
  originX: number;
  originY: number;
  cellWidth: number;
  cellHeight: number;
  boardWidth: number;
  boardHeight: number;
}

export type InkSplashKind = "slash" | "impact" | "fire" | "stance" | "collapse" | "heal";

export interface InkSplashEffect {
  id: number;
  gridX: number;
  gridY: number;
  kind: InkSplashKind;
  colorHex: string;
  ageSec: number;
  durationSec: number;
  angleRad: number;
  seed: number;
}

export interface FloatingCombatText {
  id: number;
  gridX: number;
  gridY: number;
  text: string;
  color: string;
  ageSec: number;
  durationSec: number;
  scale: number;
}

export interface UnitLungeAnim {
  unitId: string;
  dirX: number;
  dirY: number;
  ageSec: number;
  durationSec: number;
}

export interface HitFlashAnim {
  unitId: string;
  ageSec: number;
  durationSec: number;
}

export interface StrikeBeamAnim {
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  color: string;
  ageSec: number;
  durationSec: number;
}

export interface CombatJuiceState {
  unitVisualPos: Map<string, { x: number; y: number }>;
  lunges: UnitLungeAnim[];
  flashes: HitFlashAnim[];
  floaters: FloatingCombatText[];
  strikeBeams: StrikeBeamAnim[];
  shakePx: number;
}

export function createCombatJuice(): CombatJuiceState {
  return {
    unitVisualPos: new Map(),
    lunges: [],
    flashes: [],
    floaters: [],
    strikeBeams: [],
    shakePx: 0,
  };
}

let nextFloaterSeq = 1;

export function spawnFloatingText(
  juice: CombatJuiceState,
  gridX: number,
  gridY: number,
  text: string,
  color = "#ffd98a",
  scale = 1.0
): void {
  juice.floaters.push({
    id: nextFloaterSeq++,
    gridX,
    gridY,
    text,
    color,
    ageSec: 0,
    durationSec: 1.05,
    scale,
  });
  if (juice.floaters.length > 28) {
    juice.floaters.splice(0, juice.floaters.length - 28);
  }
}

export function triggerBoardShake(juice: CombatJuiceState, magnitudePx: number): void {
  juice.shakePx = Math.min(14, Math.max(juice.shakePx, magnitudePx));
}

export function triggerCombatStrike(
  juice: CombatJuiceState,
  opts: {
    attackerId?: string;
    targetId?: string;
    fromX: number;
    fromY: number;
    toX: number;
    toY: number;
    beamColor?: string;
    shakePx?: number;
    floatingText?: string;
    floatingColor?: string;
    floatingScale?: number;
  }
): void {
  const dx = opts.toX - opts.fromX;
  const dy = opts.toY - opts.fromY;
  const dist = Math.hypot(dx, dy) || 1;
  if (opts.attackerId && (dx !== 0 || dy !== 0)) {
    juice.lunges.push({
      unitId: opts.attackerId,
      dirX: dx / dist,
      dirY: dy / dist,
      ageSec: 0,
      durationSec: 0.24,
    });
  }
  if (opts.targetId) {
    juice.flashes.push({
      unitId: opts.targetId,
      ageSec: 0,
      durationSec: 0.26,
    });
  }
  if (dx !== 0 || dy !== 0) {
    juice.strikeBeams.push({
      fromX: opts.fromX,
      fromY: opts.fromY,
      toX: opts.toX,
      toY: opts.toY,
      color: opts.beamColor ?? "#f5d388",
      ageSec: 0,
      durationSec: 0.28,
    });
  }
  if (opts.shakePx && opts.shakePx > 0) {
    triggerBoardShake(juice, opts.shakePx);
  }
  if (opts.floatingText) {
    spawnFloatingText(
      juice,
      opts.toX,
      opts.toY,
      opts.floatingText,
      opts.floatingColor ?? "#ff8e7b",
      opts.floatingScale ?? 1.1
    );
  }
}

function stepCombatJuice(
  juice: CombatJuiceState | undefined,
  dtSec: number,
  reducedMotion = false
): { shakeX: number; shakeY: number } {
  if (!juice) return { shakeX: 0, shakeY: 0 };
  const dt = Math.min(0.08, Math.max(0.001, dtSec));

  for (let i = juice.lunges.length - 1; i >= 0; i--) {
    juice.lunges[i]!.ageSec += dt;
    if (juice.lunges[i]!.ageSec >= juice.lunges[i]!.durationSec) {
      juice.lunges.splice(i, 1);
    }
  }
  for (let i = juice.flashes.length - 1; i >= 0; i--) {
    juice.flashes[i]!.ageSec += dt;
    if (juice.flashes[i]!.ageSec >= juice.flashes[i]!.durationSec) {
      juice.flashes.splice(i, 1);
    }
  }
  for (let i = juice.strikeBeams.length - 1; i >= 0; i--) {
    juice.strikeBeams[i]!.ageSec += dt;
    if (juice.strikeBeams[i]!.ageSec >= juice.strikeBeams[i]!.durationSec) {
      juice.strikeBeams.splice(i, 1);
    }
  }
  for (let i = juice.floaters.length - 1; i >= 0; i--) {
    juice.floaters[i]!.ageSec += dt;
    if (juice.floaters[i]!.ageSec >= juice.floaters[i]!.durationSec) {
      juice.floaters.splice(i, 1);
    }
  }

  let shakeX = 0;
  let shakeY = 0;
  if (!reducedMotion && juice.shakePx > 0.15) {
    const angle = performance.now() * 0.085;
    shakeX = Math.cos(angle) * juice.shakePx;
    shakeY = Math.sin(angle * 1.4) * juice.shakePx * 0.7;
    juice.shakePx = Math.max(0, juice.shakePx - dt * 32);
  } else {
    juice.shakePx = 0;
  }
  return { shakeX, shakeY };
}

function resolveUnitVisualCenter(
  metrics: TacticalBoardMetrics,
  juice: CombatJuiceState | undefined,
  unitId: string,
  targetX: number,
  targetY: number,
  dtSec: number
): { cx: number; cy: number; hitFlash: number; movingRatio: number } {
  if (!juice) {
    const c = cellToCanvasCenter(metrics, targetX, targetY);
    return { cx: c.cx, cy: c.cy, hitFlash: 0, movingRatio: 0 };
  }
  const dt = Math.min(0.08, Math.max(0.001, dtSec));
  let cur = juice.unitVisualPos.get(unitId);
  if (!cur) {
    cur = { x: targetX, y: targetY };
    juice.unitVisualPos.set(unitId, cur);
  }
  const dx = targetX - cur.x;
  const dy = targetY - cur.y;
  const dist = Math.hypot(dx, dy);
  const lerp = Math.min(1, dt * 16);
  if (dist < 0.015) {
    cur.x = targetX;
    cur.y = targetY;
  } else {
    cur.x += dx * lerp;
    cur.y += dy * lerp;
  }

  let lungeOx = 0;
  let lungeOy = 0;
  for (const lg of juice.lunges) {
    if (lg.unitId !== unitId) continue;
    const p = lg.ageSec / lg.durationSec;
    const wave = Math.sin(p * Math.PI);
    lungeOx += lg.dirX * wave * metrics.cellWidth * 0.42;
    lungeOy += lg.dirY * wave * metrics.cellHeight * 0.42;
  }

  let hitFlash = 0;
  for (const fl of juice.flashes) {
    if (fl.unitId !== unitId) continue;
    hitFlash = Math.max(hitFlash, 1 - fl.ageSec / fl.durationSec);
  }

  const base = cellToCanvasCenter(metrics, cur.x, cur.y);
  const recoilX = hitFlash > 0 ? Math.sin(hitFlash * 24) * 3.5 : 0;
  return {
    cx: base.cx + lungeOx + recoilX,
    cy: base.cy + lungeOy,
    hitFlash,
    movingRatio: Math.min(1, dist),
  };
}

function drawCombatJuiceOverlays(
  ctx: CanvasRenderingContext2D,
  metrics: TacticalBoardMetrics,
  juice: CombatJuiceState | undefined
): void {
  if (!juice) return;

  // 1. Directional calligraphy strike beams (sword/spear/arrow trails)
  for (const b of juice.strikeBeams) {
    const t = b.ageSec / b.durationSec;
    const alpha = Math.max(0, 1 - t);
    const a = cellToCanvasCenter(metrics, b.fromX, b.fromY);
    const z = cellToCanvasCenter(metrics, b.toX, b.toY);
    const mx = (a.cx + z.cx) * 0.5 + (a.cy - z.cy) * 0.14;
    const my = (a.cy + z.cy) * 0.5 + (z.cx - a.cx) * 0.14;

    ctx.save();
    ctx.lineCap = "round";
    ctx.strokeStyle = hexWithAlpha(b.color, alpha * 0.92);
    ctx.lineWidth = Math.max(1.8, 7.5 * (1 - t * 0.7));
    ctx.beginPath();
    ctx.moveTo(a.cx, a.cy);
    ctx.quadraticCurveTo(mx, my, z.cx, z.cy);
    ctx.stroke();

    ctx.strokeStyle = hexWithAlpha("#ffffff", alpha * 0.85);
    ctx.lineWidth = Math.max(1, 2.8 * (1 - t * 0.8));
    ctx.beginPath();
    ctx.moveTo(a.cx, a.cy);
    ctx.quadraticCurveTo(mx, my, z.cx, z.cy);
    ctx.stroke();
    ctx.restore();
  }

  // 2. Calligraphic Floating Combat Numbers
  for (const f of juice.floaters) {
    const t = f.ageSec / f.durationSec;
    const alpha = t < 0.72 ? 1 : Math.max(0, 1 - (t - 0.72) / 0.28);
    const popScale = t < 0.15 ? 0.65 + (t / 0.15) * 0.55 : 1.2 - Math.min(0.2, (t - 0.15) * 0.6);
    const { cx, cy } = cellToCanvasCenter(metrics, f.gridX, f.gridY);
    const riseY = cy - metrics.cellHeight * 0.35 - t * 38;

    ctx.save();
    ctx.translate(cx, riseY);
    ctx.scale(popScale * f.scale, popScale * f.scale);
    ctx.globalAlpha = alpha;
    ctx.font = canvasFont("800", 17);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.strokeStyle = "rgba(12, 10, 8, 0.94)";
    ctx.lineWidth = 4;
    ctx.strokeText(f.text, 0, 0);
    ctx.fillStyle = f.color;
    ctx.fillText(f.text, 0, 0);
    ctx.restore();
  }
}

let nextSplashSeq = 1;

export function computeTacticalGridMetrics(
  canvasWidth: number,
  canvasHeight: number,
  cols: number,
  rows: number,
  padding = { top: 26, right: 26, bottom: 26, left: 32 }
): TacticalBoardMetrics {
  const safeW = Math.max(240, canvasWidth);
  const safeH = Math.max(180, canvasHeight);
  const availW = Math.max(100, safeW - padding.left - padding.right);
  const availH = Math.max(100, safeH - padding.top - padding.bottom);
  const cellSize = Math.max(16, Math.floor(Math.min(availW / cols, availH / rows)));
  const boardWidth = cellSize * cols;
  const boardHeight = cellSize * rows;
  const extraX = Math.max(0, availW - boardWidth);
  const extraY = Math.max(0, availH - boardHeight);
  const originX = Math.round(padding.left + extraX * 0.5);
  const originY = Math.round(padding.top + extraY * 0.5);

  return {
    cols,
    rows,
    canvasWidth: safeW,
    canvasHeight: safeH,
    originX,
    originY,
    cellWidth: cellSize,
    cellHeight: cellSize,
    boardWidth,
    boardHeight,
  };
}

export function hitTestGridCell(
  metrics: TacticalBoardMetrics,
  px: number,
  py: number
): { x: number; y: number } | null {
  const rx = px - metrics.originX;
  const ry = py - metrics.originY;
  if (rx < 0 || ry < 0 || rx >= metrics.boardWidth || ry >= metrics.boardHeight) {
    return null;
  }
  const gx = Math.floor(rx / metrics.cellWidth);
  const gy = Math.floor(ry / metrics.cellHeight);
  if (gx < 0 || gx >= metrics.cols || gy < 0 || gy >= metrics.rows) {
    return null;
  }
  return { x: gx, y: gy };
}

export function cellToCanvasCenter(
  metrics: TacticalBoardMetrics,
  gx: number,
  gy: number
): { cx: number; cy: number } {
  return {
    cx: metrics.originX + (gx + 0.5) * metrics.cellWidth,
    cy: metrics.originY + (gy + 0.5) * metrics.cellHeight,
  };
}

export function spawnInkSplash(
  splashes: InkSplashEffect[],
  gridX: number,
  gridY: number,
  kind: InkSplashKind = "slash",
  colorHex?: string
): InkSplashEffect {
  const resolvedColor =
    colorHex ??
    (kind === "fire"
      ? MINERAL_PIGMENTS.zhusha
      : kind === "heal"
      ? MINERAL_PIGMENTS.shilv
      : kind === "stance"
      ? MINERAL_PIGMENTS.tenghuang
      : kind === "collapse"
      ? MINERAL_PIGMENTS.zheshi
      : INK_TONES.jiao);

  const fx: InkSplashEffect = {
    id: nextSplashSeq++,
    gridX,
    gridY,
    kind,
    colorHex: resolvedColor,
    ageSec: 0,
    durationSec: kind === "collapse" || kind === "stance" ? 0.72 : 0.55,
    angleRad: ((nextSplashSeq * 1.17) % Math.PI) - Math.PI * 0.5,
    seed: nextSplashSeq * 37,
  };
  splashes.push(fx);
  if (splashes.length > 36) {
    splashes.splice(0, splashes.length - 36);
  }
  return fx;
}

export function drawTacticalGridBackdrop(
  ctx: CanvasRenderingContext2D,
  metrics: TacticalBoardMetrics,
  season: Season,
  timeSec: number,
  dtSec: number,
  particles?: WeatherParticle[],
  reducedMotion = false
): void {
  const { canvasWidth, canvasHeight, originX, originY, boardWidth, boardHeight, cols, rows, cellWidth, cellHeight } =
    metrics;

  ctx.save();
  ctx.fillStyle = "#14110e";
  ctx.fillRect(0, 0, canvasWidth, canvasHeight);

  // Paint museum-grade arena / battlefield artwork full-bleed
  const sceneKey = cols <= 8 ? "duel_arena" : "battle_field";
  const art = getSceneArt(sceneKey);
  if (art) {
    const imgRatio = art.naturalWidth / Math.max(1, art.naturalHeight);
    const boxRatio = canvasWidth / Math.max(1, canvasHeight);
    let dw = canvasWidth;
    let dh = canvasHeight;
    let dx = 0;
    let dy = 0;
    if (imgRatio > boxRatio) {
      dh = canvasHeight;
      dw = dh * imgRatio;
      dx = (canvasWidth - dw) * 0.5;
    } else {
      dw = canvasWidth;
      dh = dw / imgRatio;
      dy = (canvasHeight - dh) * 0.5;
    }
    ctx.drawImage(art, dx, dy, dw, dh);
    // Subtle dark atmospheric glaze outside board to focus eyes on the combat floor
    ctx.fillStyle = cols <= 8 ? "rgba(14, 11, 9, 0.24)" : "rgba(16, 14, 11, 0.20)";
    ctx.fillRect(0, 0, canvasWidth, canvasHeight);
  } else {
    fillRicePaperBackdrop(ctx, canvasWidth, canvasHeight, season);
  }

  // Translucent tactical surface inside board boundaries
  ctx.fillStyle = cols <= 8 ? "rgba(18, 14, 11, 0.22)" : "rgba(22, 18, 14, 0.16)";
  ctx.fillRect(originX, originY, boardWidth, boardHeight);

  // Ultra-subtle checker contrast so cells stay readable without hiding artwork
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const cx = originX + x * cellWidth;
      const cy = originY + y * cellHeight;
      if ((x + y) % 2 === 0) {
        ctx.fillStyle = "rgba(255, 245, 224, 0.05)";
        ctx.fillRect(cx, cy, cellWidth, cellHeight);
      } else {
        ctx.fillStyle = "rgba(10, 8, 6, 0.08)";
        ctx.fillRect(cx, cy, cellWidth, cellHeight);
      }
    }
  }

  // Delicate antique-gold & ink grid hairlines
  ctx.strokeStyle = "rgba(242, 222, 178, 0.24)";
  ctx.lineWidth = 1;
  for (let x = 1; x < cols; x++) {
    const px = originX + x * cellWidth;
    ctx.beginPath();
    ctx.moveTo(px, originY);
    ctx.lineTo(px, originY + boardHeight);
    ctx.stroke();
  }
  for (let y = 1; y < rows; y++) {
    const py = originY + y * cellHeight;
    ctx.beginPath();
    ctx.moveTo(originX, py);
    ctx.lineTo(originX + boardWidth, py);
    ctx.stroke();
  }

  // Sculpted double gold-and-ink frame
  ctx.strokeStyle = "rgba(216, 190, 131, 0.72)";
  ctx.lineWidth = 2;
  ctx.strokeRect(originX - 1, originY - 1, boardWidth + 2, boardHeight + 2);
  ctx.strokeStyle = "rgba(18, 14, 10, 0.85)";
  ctx.lineWidth = 1;
  ctx.strokeRect(originX - 4, originY - 4, boardWidth + 8, boardHeight + 8);

  // Column & Row classical coordinate markers in luminous gold-ivory
  const compactAxis = cellWidth < 24;
  ctx.fillStyle = "rgba(244, 229, 196, 0.88)";
  ctx.font = canvasFont("600", compactAxis ? 9.5 : 11);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const colNums = t("map:tactical.colLabels").split(",");
  const colLabelOffset = compactAxis ? 11 : 14;
  const rowLabelOffset = compactAxis ? 13 : 16;
  for (let x = 0; x < cols; x++) {
    ctx.fillText(colNums[x] ?? String(x + 1), originX + (x + 0.5) * cellWidth, originY - colLabelOffset);
  }
  for (let y = 0; y < rows; y++) {
    ctx.fillText(String(y + 1), originX - rowLabelOffset, originY + (y + 0.5) * cellHeight);
  }

  if (particles && particles.length > 0) {
    updateAndDrawWeatherParticles(ctx, particles, canvasWidth, canvasHeight, season, dtSec, timeSec, reducedMotion);
  }
  ctx.restore();
}

export function updateAndDrawInkSplashes(
  ctx: CanvasRenderingContext2D,
  metrics: TacticalBoardMetrics,
  splashes: InkSplashEffect[],
  dtSec: number
): void {
  if (splashes.length === 0) return;
  const dt = Math.min(0.1, Math.max(0.001, dtSec));

  for (let i = splashes.length - 1; i >= 0; i--) {
    const fx = splashes[i]!;
    fx.ageSec += dt;
    if (fx.ageSec >= fx.durationSec) {
      splashes.splice(i, 1);
      continue;
    }

    const t = fx.ageSec / fx.durationSec;
    const alpha = Math.max(0, 1 - t);
    const { cx, cy } = cellToCanvasCenter(metrics, fx.gridX, fx.gridY);
    const baseR = Math.min(metrics.cellWidth, metrics.cellHeight) * 0.45;

    ctx.save();
    if (fx.kind === "slash") {
      // Sweeping feibai brush slash + ink-splash droplets
      const r = baseR * (0.72 + t * 0.62);
      const pts = [
        { x: cx - Math.cos(fx.angleRad) * r, y: cy - Math.sin(fx.angleRad) * r },
        { x: cx + Math.sin(fx.angleRad) * r * 0.25, y: cy - Math.cos(fx.angleRad) * r * 0.25 },
        { x: cx + Math.cos(fx.angleRad) * r, y: cy + Math.sin(fx.angleRad) * r },
      ];
      drawFeiBaiStroke(ctx, pts, fx.colorHex, 7.2 * (1 - t * 0.45), alpha * 0.95);
      drawInkWashBlob(ctx, cx, cy, baseR * (0.55 + t * 0.55), MINERAL_PIGMENTS.zhusha, alpha * 0.42, fx.seed);
      // Ink splatter droplets
      for (let d = 0; d < 6; d++) {
        const ang = fx.angleRad + (d - 2.5) * 0.55;
        const dist = baseR * (0.4 + t * 1.15) * (0.75 + (d % 3) * 0.22);
        const dx = cx + Math.cos(ang) * dist;
        const dy = cy + Math.sin(ang) * dist;
        ctx.fillStyle = hexWithAlpha(d % 2 === 0 ? fx.colorHex : MINERAL_PIGMENTS.zhusha, alpha * 0.8);
        ctx.beginPath();
        ctx.arc(dx, dy, Math.max(1.2, 3.4 * (1 - t)), 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (fx.kind === "impact") {
      drawInkWashBlob(ctx, cx, cy, baseR * (0.7 + t * 0.9), fx.colorHex, alpha * 0.45, fx.seed);
      ctx.strokeStyle = hexWithAlpha(INK_TONES.jiao, alpha * 0.72);
      ctx.lineWidth = 2.4 * (1 - t * 0.5);
      ctx.beginPath();
      ctx.arc(cx, cy, baseR * (0.4 + t * 0.9), 0, Math.PI * 2);
      ctx.stroke();
      for (let d = 0; d < 5; d++) {
        const ang = (d / 5) * Math.PI * 2 + fx.seed;
        const dist = baseR * (0.35 + t * 0.95);
        ctx.fillStyle = hexWithAlpha(INK_TONES.nong, alpha * 0.75);
        ctx.beginPath();
        ctx.arc(cx + Math.cos(ang) * dist, cy + Math.sin(ang) * dist, 2.2 * (1 - t * 0.6), 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (fx.kind === "fire") {
      drawInkWashBlob(ctx, cx, cy, baseR * (0.7 + t * 0.85), "#E86A2A", alpha * 0.52, fx.seed);
      for (let e = 0; e < 6; e++) {
        const ox = Math.sin(fx.seed + e * 2.1) * baseR * 0.6;
        const oy = -t * baseR * (0.65 + (e % 3) * 0.28);
        ctx.fillStyle = hexWithAlpha(e % 2 === 0 ? "#F2A83B" : MINERAL_PIGMENTS.zhusha, alpha * 0.88);
        ctx.beginPath();
        ctx.arc(cx + ox, cy + oy, Math.max(1.2, 2.8 * (1 - t * 0.5)), 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (fx.kind === "stance") {
      ctx.strokeStyle = hexWithAlpha(fx.colorHex, alpha * 0.88);
      ctx.lineWidth = 3 * (1 - t * 0.5);
      ctx.beginPath();
      ctx.arc(cx, cy, baseR * (0.55 + t * 0.95), 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = hexWithAlpha(MINERAL_PIGMENTS.nijin, alpha * 0.65);
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(cx, cy, baseR * (0.35 + t * 0.7), 0, Math.PI * 2);
      ctx.stroke();
    } else if (fx.kind === "collapse") {
      drawInkWashBlob(ctx, cx, cy, baseR * (0.95 + t * 1.45), INK_TONES.jiao, alpha * 0.48, fx.seed);
      ctx.strokeStyle = hexWithAlpha(MINERAL_PIGMENTS.zheshi, alpha * 0.85);
      ctx.lineWidth = 2.6;
      ctx.strokeRect(
        cx - baseR * (1 + t * 1.2),
        cy - baseR * (1 + t * 1.2),
        baseR * 2 * (1 + t * 1.2),
        baseR * 2 * (1 + t * 1.2)
      );
    } else {
      drawInkWashBlob(ctx, cx, cy, baseR * (0.65 + t * 0.85), fx.colorHex, alpha * 0.48, fx.seed);
      ctx.strokeStyle = hexWithAlpha(MINERAL_PIGMENTS.shilv, alpha * 0.72);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy, baseR * (0.45 + t * 0.7), 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }
}

// --- M4: 14x10 Tactical & Siege Battlefield Renderer ---

export interface BattleCounterBadge {
  glyph: string;
  tone: "advantage" | "disadvantage";
}

export interface BattleRenderOptions {
  hoveredCell?: { x: number; y: number } | null;
  selectedCell?: { x: number; y: number } | null;
  touchPreviewCell?: { x: number; y: number } | null;
  touchPreviewTone?: "move" | "attack" | "gold";
  validMoveCells?: Array<{ x: number; y: number }>;
  validTargetCells?: Array<{ x: number; y: number }>;
  targetHighlightTone?: "crimson" | "gold";
  zocCells?: ReadonlyArray<{ x: number; y: number; lethal?: boolean }>;
  enemyThreatCells?: ReadonlyArray<{ x: number; y: number }>;
  fireSplashCells?: ReadonlyArray<{ x: number; y: number }>;
  unitCounterBadges?: Readonly<Record<string, BattleCounterBadge>>;
  activeUnitId?: string | null;
  camera?: TacticalCamera;
  seasonOverride?: Season;
  timeSec: number;
  dtSec: number;
  particles?: WeatherParticle[];
  splashes?: InkSplashEffect[];
  ripples?: InkTouchRipple[];
  juice?: CombatJuiceState;
  reducedMotion?: boolean;
}

export interface BattleCellInspection {
  x: number;
  y: number;
  tile: BattleTile | null;
  unit: BattleUnit | null;
  summary: string;
}

function getTroopShortGlyph(troopType: TroopType): string {
  return t(`map:tactical.battle.troopGlyph.${troopType}`, {
    defaultValue: t("map:tactical.battle.troopGlyph.default"),
  });
}

function getTerrainLabel(terrain: BattleTile["terrain"]): string {
  return t(`map:tactical.battle.terrain.${terrain}`);
}

function getWindLabel(windDir: WindDirection): string {
  return t(`map:tactical.battle.wind.${windDir}`);
}

function getBattleBoardPadding(canvasWidth: number): {
  top: number;
  right: number;
  bottom: number;
  left: number;
} {
  if (canvasWidth < 460) {
    return { top: 17, right: 6, bottom: 22, left: 19 };
  }
  return { top: 26, right: 26, bottom: 32, left: 32 };
}

export function hitTestBattleCell(
  canvasWidth: number,
  canvasHeight: number,
  px: number,
  py: number,
  camera?: TacticalCamera
): { x: number; y: number } | null {
  const metrics = computeTacticalGridMetrics(
    canvasWidth,
    canvasHeight,
    BATTLE_GRID_WIDTH,
    BATTLE_GRID_HEIGHT,
    getBattleBoardPadding(canvasWidth)
  );
  const bx = camera ? (px - camera.panX) / Math.max(0.1, camera.zoom) : px;
  const by = camera ? (py - camera.panY) / Math.max(0.1, camera.zoom) : py;
  return hitTestGridCell(metrics, bx, by);
}

export function inspectBattleCell(
  state: WorldState,
  battle: BattleState,
  x: number,
  y: number
): BattleCellInspection {
  const tile = battle.grid[y]?.[x] ?? null;
  const rawUnit = battle.units.find((u) => u.alive && u.x === x && u.y === y) ?? null;
  // Hide enemy dead_squad concealed in forest
  const visibleUnit =
    rawUnit && rawUnit.hidden && !rawUnit.isPlayerTeam ? null : rawUnit;

  const parts: string[] = [t("map:tactical.coord", { x: x + 1, y: y + 1 })];
  if (tile) {
    let terrainDesc = getTerrainLabel(tile.terrain);
    if (tile.terrain === "gate") {
      terrainDesc =
        tile.gateOpen || battle.gateOpen
          ? t("map:tactical.battle.gateOpenDesc")
          : t("map:tactical.battle.gateClosedDesc", { hp: tile.gateHp ?? battle.gateHp });
    } else if (tile.terrain === "wall") {
      terrainDesc = tile.ladderDeployed
        ? t("map:tactical.battle.wallLadderDesc")
        : getTerrainLabel("wall");
    } else if (tile.terrain === "camp") {
      const side =
        tile.campTeam === "attacker"
          ? t("map:tactical.battle.sideAttacker")
          : t("map:tactical.battle.sideDefender");
      terrainDesc = tile.campCut
        ? t("map:tactical.battle.campCutDesc", { side })
        : t("map:tactical.battle.campIntactDesc", { side });
    }
    parts.push(terrainDesc);
    if (tile.fireTurnsRemaining > 0) {
      parts.push(t("map:tactical.battle.fireDesc", { turns: tile.fireTurnsRemaining }));
    }
  }

  if (visibleUnit) {
    const troopName = state.troopTypes[visibleUnit.troopType]?.name ?? visibleUnit.troopType;
    const teamTag = visibleUnit.isPlayerTeam
      ? t("map:tactical.battle.teamAlly")
      : t("map:tactical.battle.teamEnemy");
    const statusTags: string[] = [];
    if (visibleUnit.confusedTurns > 0) {
      statusTags.push(t("map:tactical.battle.statusConfused", { turns: visibleUnit.confusedTurns }));
    }
    if (visibleUnit.hidden) statusTags.push(t("map:tactical.battle.statusHidden"));
    if (visibleUnit.scalingWall) statusTags.push(t("map:tactical.battle.statusScaling"));
    if (visibleUnit.onWall) statusTags.push(t("map:tactical.battle.statusOnWall"));
    parts.push(
      t("map:tactical.battle.unitSummary", {
        name: visibleUnit.name,
        team: teamTag,
        troop: troopName,
        troops: visibleUnit.troops,
        maxTroops: visibleUnit.maxTroops,
      }) +
        (statusTags.length > 0
          ? t("map:tactical.battle.unitStatusWrap", {
              statuses: statusTags.join(t("map:tactical.battle.statusJoin")),
            })
          : "")
    );
  }

  return {
    x,
    y,
    tile,
    unit: visibleUnit,
    summary: parts.join(" · "),
  };
}

function drawSongPineTree(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  scale: number,
  primary: string,
  secondary: string
): void {
  // Ground shadow
  ctx.fillStyle = "rgba(14, 18, 14, 0.3)";
  ctx.beginPath();
  ctx.ellipse(x + 1, y + scale * 0.42, scale * 0.58, scale * 0.22, 0, 0, Math.PI * 2);
  ctx.fill();

  // Dark gnarled pine trunk
  ctx.strokeStyle = "#2d2219";
  ctx.lineWidth = Math.max(1.4, scale * 0.16);
  ctx.beginPath();
  ctx.moveTo(x, y + scale * 0.42);
  ctx.lineTo(x, y - scale * 0.12);
  ctx.stroke();

  // Layered ink-wash pine needle boughs (3 tiered tapered crowns — authentic Song brush strokes!)
  const tiers: Array<[number, number, number, string]> = [
    [y + scale * 0.14, scale * 0.66, scale * 0.28, primary],
    [y - scale * 0.1, scale * 0.52, scale * 0.25, secondary],
    [y - scale * 0.34, scale * 0.36, scale * 0.22, primary],
  ];
  for (const [ty, w, h, col] of tiers) {
    ctx.fillStyle = hexWithAlpha(col, 0.88);
    ctx.beginPath();
    ctx.moveTo(x, ty - h);
    ctx.quadraticCurveTo(x + w * 0.45, ty - h * 0.2, x + w, ty + h * 0.35);
    ctx.quadraticCurveTo(x, ty + h * 0.08, x - w, ty + h * 0.35);
    ctx.quadraticCurveTo(x - w * 0.45, ty - h * 0.2, x, ty - h);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "rgba(22, 26, 20, 0.62)";
    ctx.lineWidth = 0.8;
    ctx.stroke();
  }
}

function drawBattleTerrainTile(
  ctx: CanvasRenderingContext2D,
  tile: BattleTile,
  battle: BattleState,
  tx: number,
  ty: number,
  cw: number,
  ch: number,
  season: Season,
  timeSec: number
): void {
  const pal = SEASON_PALETTES[season];
  const cx = tx + cw * 0.5;
  const cy = ty + ch * 0.5;
  const s = Math.min(cw, ch);

  ctx.save();
  switch (tile.terrain) {
    case "forest": {
      // Soft mineral-green undergrowth wash
      const moss = ctx.createRadialGradient(cx, cy, 2, cx, cy, s * 0.55);
      moss.addColorStop(0, hexWithAlpha(pal.foliagePrimary, 0.34));
      moss.addColorStop(1, hexWithAlpha(pal.foliagePrimary, 0.06));
      ctx.fillStyle = moss;
      ctx.fillRect(tx + 1, ty + 1, cw - 2, ch - 2);
      // 3 layered Song ink-wash pine trees (replaces Mickey-Mouse circles!)
      drawSongPineTree(ctx, cx - s * 0.2, cy + s * 0.08, s * 0.34, pal.foliagePrimary, pal.foliageSecondary);
      drawSongPineTree(ctx, cx + s * 0.2, cy + s * 0.12, s * 0.3, pal.foliageSecondary, pal.foliagePrimary);
      drawSongPineTree(ctx, cx, cy - s * 0.08, s * 0.38, pal.foliagePrimary, pal.foliageSecondary);
      break;
    }
    case "river": {
      const waterGrad = ctx.createLinearGradient(tx, ty, tx + cw, ty + ch);
      waterGrad.addColorStop(0, hexWithAlpha(pal.waterTint, 0.54));
      waterGrad.addColorStop(0.5, hexWithAlpha("#32586c", 0.42));
      waterGrad.addColorStop(1, hexWithAlpha(pal.waterTint, 0.52));
      ctx.fillStyle = waterGrad;
      ctx.fillRect(tx, ty, cw, ch);
      ctx.strokeStyle = "rgba(242, 248, 250, 0.48)";
      ctx.lineWidth = 1.1;
      const waveShift = Math.sin(timeSec * 2.2 + tile.y * 0.9) * 2.4;
      ctx.beginPath();
      ctx.moveTo(tx + 4, cy - s * 0.16 + waveShift);
      ctx.quadraticCurveTo(cx, cy - s * 0.25 + waveShift, tx + cw - 4, cy - s * 0.14 + waveShift);
      ctx.moveTo(tx + 4, cy + s * 0.16 - waveShift);
      ctx.quadraticCurveTo(cx, cy + s * 0.07 - waveShift, tx + cw - 4, cy + s * 0.18 - waveShift);
      ctx.stroke();
      break;
    }
    case "ford": {
      ctx.fillStyle = hexWithAlpha(pal.waterTint, 0.36);
      ctx.fillRect(tx, ty, cw, ch);
      // Timber plank pontoon bridge / shallow sandbar across water
      const plankGrad = ctx.createLinearGradient(tx + 3, cy - s * 0.2, tx + 3, cy + s * 0.2);
      plankGrad.addColorStop(0, "#d4bc8c");
      plankGrad.addColorStop(1, "#a6895a");
      ctx.fillStyle = plankGrad;
      ctx.beginPath();
      ctx.roundRect(tx + 3, cy - s * 0.2, cw - 6, s * 0.4, 2);
      ctx.fill();
      ctx.strokeStyle = "#4b3822";
      ctx.lineWidth = 1.1;
      ctx.stroke();
      // Plank dividers
      for (let i = 1; i <= 4; i += 1) {
        const px = tx + 3 + ((cw - 6) * i) / 5;
        ctx.beginPath();
        ctx.moveTo(px, cy - s * 0.2);
        ctx.lineTo(px, cy + s * 0.2);
        ctx.stroke();
      }
      ctx.fillStyle = "#2b1d12";
      ctx.font = canvasFont("700", Math.max(9, Math.round(s * 0.24)));
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(t("map:tactical.battle.tileGlyph.ford"), cx, cy);
      break;
    }
    case "high_ground": {
      // Shaded ochre hillside ridge with Song ink cliff hatching
      const hillGrad = ctx.createRadialGradient(cx - 2, cy - 3, 2, cx, cy, s * 0.48);
      hillGrad.addColorStop(0, "rgba(214, 184, 132, 0.45)");
      hillGrad.addColorStop(0.65, "rgba(148, 108, 66, 0.32)");
      hillGrad.addColorStop(1, "rgba(92, 66, 42, 0.06)");
      ctx.fillStyle = hillGrad;
      ctx.fillRect(tx + 1, ty + 1, cw - 2, ch - 2);

      // Stepped plateau contour
      ctx.strokeStyle = "rgba(116, 78, 42, 0.72)";
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.ellipse(cx, cy, s * 0.37, s * 0.27, -0.1, 0, Math.PI * 2);
      ctx.stroke();
      // Dry-brush slope hachures along lower ridge
      ctx.lineWidth = 0.85;
      for (let a = 0.25; a <= Math.PI - 0.25; a += 0.48) {
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * s * 0.34, cy + Math.sin(a) * s * 0.24);
        ctx.lineTo(cx + Math.cos(a) * s * 0.44, cy + Math.sin(a) * s * 0.34);
        ctx.stroke();
      }
      ctx.fillStyle = "#52351b";
      ctx.font = canvasFont("700", Math.max(8.5, Math.round(s * 0.22)));
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(t("map:tactical.battle.tileGlyph.high"), cx, cy - 1);
      break;
    }
    case "wall": {
      // Weathered Song blue-grey stone fortress masonry with staggered brick courses & sculpted merlons
      const wallGrad = ctx.createLinearGradient(tx, ty, tx + cw, ty);
      wallGrad.addColorStop(0, "#7c7468");
      wallGrad.addColorStop(0.22, "#92897a");
      wallGrad.addColorStop(0.78, "#6a6257");
      wallGrad.addColorStop(1, "#4c463e");
      ctx.fillStyle = wallGrad;
      ctx.fillRect(tx + 1, ty, cw - 2, ch);

      // Subtle staggered ashlar brick seams
      ctx.strokeStyle = "rgba(32, 28, 24, 0.42)";
      ctx.lineWidth = 0.75;
      const rows = 4;
      const rowH = ch / rows;
      for (let r = 1; r < rows; r += 1) {
        const ry = ty + r * rowH;
        ctx.beginPath();
        ctx.moveTo(tx + 2, ry);
        ctx.lineTo(tx + cw - 2, ry);
        ctx.stroke();
        const midX = tx + cw * (r % 2 === 0 ? 0.38 : 0.62);
        ctx.beginPath();
        ctx.moveTo(midX, ry - rowH);
        ctx.lineTo(midX, ry);
        ctx.stroke();
      }

      // Outer bevelled parapet edge (lit west battlements, shadowed east inner rim)
      ctx.strokeStyle = "rgba(232, 222, 200, 0.55)";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(tx + 2, ty + 1);
      ctx.lineTo(tx + 2, ty + ch - 1);
      ctx.stroke();

      ctx.strokeStyle = "#26211c";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(tx + 1, ty + 0.5, cw - 2, ch - 1);

      // Sculpted battlements (垛口) facing attacker side (left/west edge)
      const merlonW = Math.max(4.5, cw * 0.16);
      const merlonH = Math.max(6, ch * 0.28);
      for (const my of [ty + ch * 0.14, ty + ch * 0.58]) {
        ctx.fillStyle = "#3c362f";
        ctx.fillRect(tx + 2.5, my + 1, merlonW, merlonH);
        ctx.fillStyle = "#b5aa98";
        ctx.fillRect(tx + 1.5, my, merlonW - 0.5, merlonH - 1);
        ctx.strokeStyle = "#26211c";
        ctx.lineWidth = 0.8;
        ctx.strokeRect(tx + 1.5, my, merlonW - 0.5, merlonH - 1);
      }

      if (tile.ladderDeployed) {
        // Wooden siege ladder with twin side rails, shadow & iron hooks
        ctx.strokeStyle = "rgba(18, 12, 8, 0.45)";
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(tx + 3, cy - 4);
        ctx.lineTo(tx + cw - 3, cy - 4);
        ctx.moveTo(tx + 3, cy + 6);
        ctx.lineTo(tx + cw - 3, cy + 6);
        ctx.stroke();

        ctx.strokeStyle = "#e6b856";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(tx + 3, cy - 5);
        ctx.lineTo(tx + cw - 3, cy - 5);
        ctx.moveTo(tx + 3, cy + 5);
        ctx.lineTo(tx + cw - 3, cy + 5);
        for (let r = 0.18; r <= 0.82; r += 0.16) {
          const rx = tx + cw * r;
          ctx.moveTo(rx, cy - 5.5);
          ctx.lineTo(rx, cy + 5.5);
        }
        ctx.stroke();
      }
      break;
    }
    case "gate": {
      const isOpen = Boolean(tile.gateOpen || battle.gateOpen);
      if (isOpen) {
        // Breached open archway with emerald-jade passage indicator
        ctx.fillStyle = "rgba(44, 96, 72, 0.24)";
        ctx.fillRect(tx + 1, ty + 1, cw - 2, ch - 2);
        ctx.strokeStyle = "#5ea38c";
        ctx.lineWidth = 1.6;
        ctx.strokeRect(tx + 2, ty + 2, cw - 4, ch - 4);
        // Swung-open wooden gate leaves
        ctx.fillStyle = "#5a321e";
        ctx.fillRect(tx + 2, ty + 2, cw - 4, 4);
        ctx.fillRect(tx + 2, ty + ch - 6, cw - 4, 4);
        ctx.fillStyle = "#2b6b50";
        ctx.font = canvasFont("700", Math.max(9, Math.round(s * 0.25)));
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(t("map:tactical.battle.tileGlyph.gateOpen"), cx, cy);
      } else {
        // Heavy Song vermilion-lacquer iron-studded fortress gatehouse (朱漆铜钉城门)
        ctx.fillStyle = "#4b443b";
        ctx.fillRect(tx + 1, ty, cw - 2, ch);

        const doorGrad = ctx.createLinearGradient(tx + 3, ty + 3, tx + cw - 3, ty + ch - 3);
        doorGrad.addColorStop(0, "#7c2a20");
        doorGrad.addColorStop(0.5, "#5a1e16");
        doorGrad.addColorStop(1, "#3b130e");
        ctx.fillStyle = doorGrad;
        ctx.fillRect(tx + 3, ty + 3, cw - 6, ch - 6);
        ctx.strokeStyle = "#d8b46a";
        ctx.lineWidth = 1.3;
        ctx.strokeRect(tx + 3, ty + 3, cw - 6, ch - 6);

        // Center double-door seam
        ctx.strokeStyle = "#220c08";
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(cx, ty + 3);
        ctx.lineTo(cx, ty + ch - 9);
        ctx.stroke();

        // Gilt bronze door studs (门钉)
        ctx.fillStyle = "#e6c06e";
        for (const sx of [tx + 7, tx + cw - 7]) {
          for (const sy of [ty + 7, ty + 13]) {
            ctx.beginPath();
            ctx.arc(sx, sy, 1.2, 0, Math.PI * 2);
            ctx.fill();
          }
        }

        // Gate durability bar
        const hp = tile.gateHp ?? battle.gateHp;
        const ratio = Math.max(0, Math.min(1, hp / 300));
        ctx.fillStyle = "#1c1510";
        ctx.fillRect(tx + 4, ty + ch - 8, cw - 8, 4);
        ctx.fillStyle = "#e6b856";
        ctx.fillRect(tx + 4, ty + ch - 8, (cw - 8) * ratio, 4);

        ctx.fillStyle = "#fff4df";
        ctx.font = canvasFont("700", Math.max(8.5, Math.round(s * 0.24)));
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(t("map:tactical.battle.tileGlyph.gateClosed"), cx, cy - 2);
      }
      break;
    }
    case "camp": {
      const isAtkCamp = tile.campTeam === "attacker";
      const baseColor = tile.campCut
        ? "#6b6156"
        : isAtkCamp
        ? "#2f648e"
        : "#b8362a";
      const roofLight = tile.campCut
        ? "#8f8578"
        : isAtkCamp
        ? "#528db8"
        : "#dc5848";

      // Ground camp perimeter aura
      const aura = ctx.createRadialGradient(cx, cy + 2, 2, cx, cy + 2, s * 0.5);
      aura.addColorStop(0, hexWithAlpha(baseColor, 0.34));
      aura.addColorStop(1, hexWithAlpha(baseColor, 0));
      ctx.fillStyle = aura;
      ctx.beginPath();
      ctx.arc(cx, cy + 2, s * 0.5, 0, Math.PI * 2);
      ctx.fill();

      // Pitched Song military silk command tent (中军大帐)
      ctx.fillStyle = "rgba(16, 12, 8, 0.38)";
      ctx.beginPath();
      ctx.ellipse(cx + 1, cy + s * 0.24, s * 0.38, s * 0.14, 0, 0, Math.PI * 2);
      ctx.fill();

      const tentGrad = ctx.createLinearGradient(cx, ty + 6, cx, ty + ch - 6);
      tentGrad.addColorStop(0, roofLight);
      tentGrad.addColorStop(1, baseColor);
      ctx.fillStyle = tentGrad;
      ctx.beginPath();
      ctx.moveTo(cx, ty + 7);
      ctx.quadraticCurveTo(cx + s * 0.24, cy - 1, tx + cw - 5, cy + s * 0.18);
      ctx.lineTo(tx + 5, cy + s * 0.18);
      ctx.quadraticCurveTo(cx - s * 0.24, cy - 1, cx, ty + 7);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = "#f2d699";
      ctx.lineWidth = 1;
      ctx.stroke();

      // Swaying pennant atop tent pole
      if (!tile.campCut) {
        const wave = Math.sin(timeSec * 4 + tile.x) * 1.8;
        ctx.strokeStyle = "#e8cf96";
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(cx, ty + 7);
        ctx.lineTo(cx, ty + 2);
        ctx.stroke();
        ctx.fillStyle = baseColor;
        ctx.beginPath();
        ctx.moveTo(cx, ty + 2);
        ctx.lineTo(cx + 9, ty + 4 + wave * 0.5);
        ctx.lineTo(cx, ty + 6.5);
        ctx.closePath();
        ctx.fill();
      }

      // Crisp small camp label pill
      ctx.font = canvasFont("700", Math.max(7.5, Math.round(s * 0.19)));
      const campLbl = tile.campCut
        ? t("map:tactical.battle.tileGlyph.campCut")
        : t("map:tactical.battle.tileGlyph.campIntact");
      const cwLbl = Math.max(22, Math.ceil(ctx.measureText(campLbl).width) + 6);
      ctx.fillStyle = "rgba(18, 14, 11, 0.88)";
      ctx.beginPath();
      ctx.roundRect(cx - cwLbl * 0.5, cy + s * 0.14, cwLbl, 11, 2);
      ctx.fill();
      ctx.strokeStyle = hexWithAlpha(roofLight, 0.85);
      ctx.lineWidth = 0.7;
      ctx.stroke();
      ctx.fillStyle = "#fff6e5";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(campLbl, cx, cy + s * 0.14 + 5.6);
      break;
    }
    case "scorched": {
      drawInkWashBlob(ctx, cx, cy, s * 0.36, INK_TONES.jiao, 0.44, tile.x * 7 + tile.y);
      ctx.fillStyle = "#3a322a";
      ctx.font = canvasFont("700", Math.max(8, Math.round(s * 0.22)));
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(t("map:tactical.battle.tileGlyph.scorched"), cx, cy);
      break;
    }
    default:
      break;
  }

  // Active Fire Overlay
  if (tile.fireTurnsRemaining > 0) {
    const pulse = 0.85 + Math.sin(timeSec * 8 + tile.x + tile.y) * 0.15;
    ctx.fillStyle = hexWithAlpha(MINERAL_PIGMENTS.zhusha, 0.28 * pulse);
    ctx.fillRect(tx + 1, ty + 1, cw - 2, ch - 2);
    drawInkWashBlob(ctx, cx, cy, s * 0.3 * pulse, "#EA6A28", 0.45, tile.x * 13 + tile.y);
    ctx.fillStyle = "#8F221D";
    ctx.font = canvasFont("700", Math.max(8, Math.round(s * 0.22)));
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillText(t("map:tactical.fireBadge", { turns: tile.fireTurnsRemaining }), cx, ty + 2);
  }
  ctx.restore();
}

function drawBattleUnitToken(
  ctx: CanvasRenderingContext2D,
  unit: BattleUnit,
  cx: number,
  cy: number,
  cellSize: number,
  isActive: boolean,
  timeSec: number,
  counterBadge?: BattleCounterBadge
): void {
  // Conceal enemy hidden units in forest
  if (unit.hidden && !unit.isPlayerTeam) {
    return;
  }

  const r = cellSize * 0.245;
  ctx.save();
  ctx.translate(cx, cy);
  if (unit.hidden && unit.isPlayerTeam) {
    ctx.globalAlpha = 0.72;
  }

  if (isActive) {
    const pulse = 1 + Math.sin(timeSec * 4.5) * 0.08;
    const aura = ctx.createRadialGradient(0, 0, r * 0.5, 0, 0, r * 1.55 * pulse);
    aura.addColorStop(0, "rgba(242, 204, 114, 0.46)");
    aura.addColorStop(1, "rgba(242, 204, 114, 0)");
    ctx.fillStyle = aura;
    ctx.beginPath();
    ctx.arc(0, 0, r * 1.55 * pulse, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = "#f2cf84";
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(0, 0, r * 1.32 * pulse, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Soft ground shadow
  ctx.fillStyle = "rgba(10, 8, 6, 0.45)";
  ctx.beginPath();
  ctx.ellipse(1.5, r * 0.85, r * 1.05, r * 0.42, 0, 0, Math.PI * 2);
  ctx.fill();

  // Carved Song military shield plaque (pointed war-pennant silhouette with metallic bevel)
  const buildShield = (scale = 1) => {
    const sw = r * 1.04 * scale;
    const sh = r * 1.04 * scale;
    ctx.beginPath();
    ctx.moveTo(-sw, -sh * 0.92);
    ctx.lineTo(sw, -sh * 0.92);
    ctx.lineTo(sw, sh * 0.42);
    ctx.quadraticCurveTo(sw * 0.6, sh * 0.92, 0, sh * 1.12);
    ctx.quadraticCurveTo(-sw * 0.6, sh * 0.92, -sw, sh * 0.42);
    ctx.closePath();
  };

  const shieldGrad = ctx.createLinearGradient(-r, -r, r, r);
  if (unit.isPlayerTeam) {
    if (unit.acted) {
      ctx.globalAlpha = 0.64;
      shieldGrad.addColorStop(0, "#566875");
      shieldGrad.addColorStop(0.55, "#3a4954");
      shieldGrad.addColorStop(1, "#242e36");
    } else {
      shieldGrad.addColorStop(0, "#467fa6");
      shieldGrad.addColorStop(0.55, "#264e70");
      shieldGrad.addColorStop(1, "#163047");
    }
  } else {
    shieldGrad.addColorStop(0, "#d44b3c");
    shieldGrad.addColorStop(0.55, "#9c281e");
    shieldGrad.addColorStop(1, "#5e1510");
  }

  buildShield(1);
  ctx.fillStyle = shieldGrad;
  ctx.fill();
  ctx.strokeStyle = unit.acted ? "#7d7163" : "#e8c47a";
  ctx.lineWidth = unit.charId ? 1.5 : 1.15;
  ctx.stroke();

  // Inner gilt commander filigree rim for hero-led divisions
  if (unit.charId) {
    buildShield(0.82);
    ctx.strokeStyle = "rgba(248, 224, 162, 0.62)";
    ctx.lineWidth = 0.75;
    ctx.stroke();
  }

  // Troop type calligraphic glyph
  const troopGlyph = getTroopShortGlyph(unit.troopType);
  ctx.fillStyle = "#FFF8EC";
  ctx.font = canvasFont(
    "700",
    Math.max(9.5, Math.round(r * (troopGlyph.length > 1 ? 0.72 : 0.96)))
  );
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(troopGlyph, 0, -0.5);

  // Troop strength bar strictly inside [-0.42 * cellSize, -r - 1.5]
  const barW = cellSize * 0.64;
  const barH = Math.max(2.6, Math.min(3.6, cellSize * 0.08));
  const barY = -r - barH - Math.max(1.5, cellSize * 0.03);
  const ratio = Math.max(0, Math.min(1, unit.troops / Math.max(1, unit.maxTroops)));
  ctx.fillStyle = "rgba(12, 10, 8, 0.92)";
  ctx.fillRect(-barW * 0.5 - 0.8, barY - 0.8, barW + 1.6, barH + 1.6);
  ctx.fillStyle = "#3f362e";
  ctx.fillRect(-barW * 0.5, barY, barW, barH);
  ctx.fillStyle = unit.isPlayerTeam ? "#5db87e" : "#df4d3f";
  ctx.fillRect(-barW * 0.5, barY, barW * ratio, barH);

  // Gilded lacquer troop count pill (QA-031: compact `1.2k` badge on tiny mobile tiles
  // so 4-digit troop counts never bleed into neighbouring cells)
  const compactPill = cellSize < 28;
  const troopText = formatTroopBadgeText(unit.troops, cellSize);
  const pillFontSize = Math.max(7.5, Math.min(9.5, Math.round(cellSize * 0.175)));
  const pillH = Math.max(9, Math.min(11.5, cellSize * 0.21));
  const pillY = r + Math.max(1.5, cellSize * 0.03);
  ctx.font = canvasFont("700", pillFontSize);
  const pillW = compactPill
    ? Math.min(cellSize - 1, Math.max(12, Math.ceil(ctx.measureText(troopText).width) + 4))
    : Math.max(24, troopText.length * (pillFontSize * 0.68) + 7);
  ctx.fillStyle = "rgba(18, 14, 11, 0.92)";
  ctx.beginPath();
  ctx.roundRect(-pillW * 0.5, pillY, pillW, pillH, 2.5);
  ctx.fill();
  ctx.strokeStyle = "rgba(222, 194, 132, 0.62)";
  ctx.lineWidth = 0.75;
  ctx.stroke();
  ctx.fillStyle = "#f9f0dc";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  if (compactPill) {
    ctx.fillText(troopText, 0, pillY + pillH * 0.52, Math.max(4, pillW - 2));
  } else {
    ctx.fillText(troopText, 0, pillY + pillH * 0.52);
  }

  // Compact status pip tucked onto top-right corner of the unit token
  const badges: string[] = [];
  if (unit.confusedTurns > 0) badges.push(t("map:tactical.battle.badgeConfused"));
  if (unit.hidden) badges.push(t("map:tactical.battle.badgeHidden"));
  if (unit.scalingWall) badges.push(t("map:tactical.battle.badgeLadder"));
  if (unit.onWall && !unit.scalingWall) badges.push(t("map:tactical.battle.badgeWall"));
  if (badges.length > 0) {
    const tag = badges.join("");
    ctx.font = canvasFont("700", 8);
    const tw = Math.max(12, Math.ceil(ctx.measureText(tag).width) + 5);
    ctx.fillStyle = "rgba(20, 17, 14, 0.92)";
    ctx.beginPath();
    ctx.roundRect(r - tw * 0.45, -r - 3, tw, 10, 2);
    ctx.fill();
    ctx.strokeStyle = "rgba(230, 184, 86, 0.65)";
    ctx.lineWidth = 0.6;
    ctx.stroke();
    ctx.fillStyle = "#f4cf7a";
    ctx.textBaseline = "middle";
    ctx.fillText(tag, r - tw * 0.45 + tw * 0.5, -r + 2);
  }

  // Troop counter round seal tucked onto top-left corner of enemy shield
  if (counterBadge && counterBadge.glyph.trim().length > 0) {
    const glyph = counterBadge.glyph.trim();
    const isAdv = counterBadge.tone === "advantage";
    const multiChar = glyph.length > 1;
    const bx = -r * 0.94;
    const by = -r * 0.78;
    const badgeFontPx = Math.max(7, Math.min(9.2, cellSize * (multiChar ? 0.145 : 0.195)));
    ctx.font = canvasFont("800", badgeFontPx);

    const fillCol = isAdv ? "#1d6e52" : "#8c4a1c";
    const rimCol = isAdv ? "#f2cf84" : "#edb366";
    const textCol = isAdv ? "#f2fff8" : "#fff3d8";

    if (multiChar) {
      const bw = Math.min(cellSize * 0.56, Math.max(18, Math.ceil(ctx.measureText(glyph).width) + 6));
      const bh = Math.max(10.5, Math.min(13, cellSize * 0.25));
      ctx.fillStyle = fillCol;
      ctx.beginPath();
      ctx.roundRect(bx - bw * 0.32, by - bh * 0.5, bw, bh, bh * 0.5);
      ctx.fill();
      ctx.strokeStyle = rimCol;
      ctx.lineWidth = 1.05;
      ctx.stroke();

      ctx.fillStyle = textCol;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(glyph, bx - bw * 0.32 + bw * 0.5, by + 0.5, bw - 4);
    } else {
      const br = Math.max(5.8, Math.min(8.2, cellSize * 0.165));
      ctx.fillStyle = fillCol;
      ctx.beginPath();
      ctx.arc(bx, by, br, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = rimCol;
      ctx.lineWidth = 1.1;
      ctx.stroke();

      ctx.fillStyle = textCol;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(glyph, bx, by + 0.5);
    }
  }

  ctx.restore();
}

function drawTouchPreviewReticleAndArc(
  ctx: CanvasRenderingContext2D,
  metrics: TacticalBoardMetrics,
  fromCell: { x: number; y: number } | null,
  targetCell: { x: number; y: number },
  tone: "move" | "attack" | "gold",
  timeSec: number,
  reducedMotion = false
): void {
  const { originX, originY, cellWidth, cellHeight } = metrics;
  const tx = originX + targetCell.x * cellWidth;
  const ty = originY + targetCell.y * cellHeight;
  const pulse = reducedMotion ? 1 : 1 + Math.sin(timeSec * 7.2) * 0.12;
  const primary =
    tone === "attack"
      ? "#ff6b57"
      : tone === "gold"
      ? "#f6cf78"
      : "#68b5e8";

  ctx.save();

  // 1. Curved calligraphic FeiBai trajectory arc from active unit to target cell
  if (fromCell && (fromCell.x !== targetCell.x || fromCell.y !== targetCell.y)) {
    const a = cellToCanvasCenter(metrics, fromCell.x, fromCell.y);
    const b = cellToCanvasCenter(metrics, targetCell.x, targetCell.y);
    const dx = b.cx - a.cx;
    const dy = b.cy - a.cy;
    const dist = Math.hypot(dx, dy) || 1;
    const lift = Math.min(28, dist * 0.18);
    const ctrlX = (a.cx + b.cx) * 0.5 - (dy / dist) * lift * 0.35;
    const ctrlY = (a.cy + b.cy) * 0.5 - Math.abs(dx / dist) * lift - 6;

    const arcPts: Array<{ x: number; y: number }> = [];
    const steps = 10;
    for (let i = 0; i <= steps; i++) {
      const u = i / steps;
      const inv = 1 - u;
      arcPts.push({
        x: inv * inv * a.cx + 2 * inv * u * ctrlX + u * u * b.cx,
        y: inv * inv * a.cy + 2 * inv * u * ctrlY + u * u * b.cy,
      });
    }
    drawFeiBaiStroke(ctx, arcPts, primary, Math.max(2.2, cellWidth * 0.11), 0.88);

    // Crisp arrowhead tip pointing into target cell center
    const prev = arcPts[arcPts.length - 2]!;
    const end = arcPts[arcPts.length - 1]!;
    const ang = Math.atan2(end.y - prev.y, end.x - prev.x);
    const headLen = Math.max(5.5, cellWidth * 0.24);
    ctx.fillStyle = primary;
    ctx.beginPath();
    ctx.moveTo(end.x, end.y);
    ctx.lineTo(
      end.x - Math.cos(ang - 0.52) * headLen,
      end.y - Math.sin(ang - 0.52) * headLen
    );
    ctx.lineTo(
      end.x - Math.cos(ang + 0.52) * headLen,
      end.y - Math.sin(ang + 0.52) * headLen
    );
    ctx.closePath();
    ctx.fill();
  }

  // 2. Luminous pulsing target wash + 4-corner Song lacquer brackets
  ctx.fillStyle = hexWithAlpha(primary, 0.22 * pulse);
  ctx.fillRect(tx + 1.5, ty + 1.5, cellWidth - 3, cellHeight - 3);

  const inset = Math.max(0.5, 1.5 / pulse);
  const arm = Math.max(5, Math.min(cellWidth, cellHeight) * 0.3);
  const x0 = tx + inset;
  const y0 = ty + inset;
  const x1 = tx + cellWidth - inset;
  const y1 = ty + cellHeight - inset;

  ctx.strokeStyle = "rgba(14, 11, 8, 0.9)";
  ctx.lineWidth = 3.4;
  const drawBrackets = () => {
    ctx.beginPath();
    ctx.moveTo(x0, y0 + arm);
    ctx.lineTo(x0, y0);
    ctx.lineTo(x0 + arm, y0);
    ctx.moveTo(x1 - arm, y0);
    ctx.lineTo(x1, y0);
    ctx.lineTo(x1, y0 + arm);
    ctx.moveTo(x0, y1 - arm);
    ctx.lineTo(x0, y1);
    ctx.lineTo(x0 + arm, y1);
    ctx.moveTo(x1 - arm, y1);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x1, y1 - arm);
    ctx.stroke();
  };
  drawBrackets();

  ctx.strokeStyle = primary;
  ctx.lineWidth = 2.0;
  drawBrackets();

  ctx.restore();
}

export function renderBattleBoard(
  ctx: CanvasRenderingContext2D,
  state: WorldState,
  battle: BattleState,
  width: number,
  height: number,
  options: BattleRenderOptions
): TacticalBoardMetrics {
  const metrics = computeTacticalGridMetrics(
    width,
    height,
    BATTLE_GRID_WIDTH,
    BATTLE_GRID_HEIGHT,
    getBattleBoardPadding(width)
  );
  const season = options.seasonOverride ?? state.season;
  const reducedMotion = Boolean(options.reducedMotion);
  const { shakeX, shakeY } = stepCombatJuice(options.juice, options.dtSec, reducedMotion);
  const cam = options.camera;

  ctx.save();
  if (cam && cam.zoom > 1.005) {
    ctx.fillStyle = "#14110e";
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(cam.panX + shakeX, cam.panY + shakeY);
    ctx.scale(cam.zoom, cam.zoom);
  } else {
    ctx.save();
    ctx.translate(shakeX, shakeY);
  }

  drawTacticalGridBackdrop(
    ctx,
    metrics,
    season,
    options.timeSec,
    options.dtSec,
    options.particles,
    reducedMotion
  );

  const { originX, originY, cellWidth, cellHeight } = metrics;

  // 1. Terrain & active fire tiles
  for (let y = 0; y < BATTLE_GRID_HEIGHT; y++) {
    for (let x = 0; x < BATTLE_GRID_WIDTH; x++) {
      const tile = battle.grid[y]?.[x];
      if (!tile) continue;
      drawBattleTerrainTile(
        ctx,
        tile,
        battle,
        originX + x * cellWidth,
        originY + y * cellHeight,
        cellWidth,
        cellHeight,
        season,
        options.timeSec
      );
    }
  }

  // 2. Move, ZoC, Threat, Fire-Splash & Target Highlights
  const activeObj = options.activeUnitId
    ? battle.units.find((u) => u.alive && u.id === options.activeUnitId) ?? null
    : null;

  if (options.validMoveCells) {
    for (const c of options.validMoveCells) {
      const tx = originX + c.x * cellWidth;
      const ty = originY + c.y * cellHeight;
      ctx.save();
      ctx.fillStyle = hexWithAlpha(MINERAL_PIGMENTS.shiqing, 0.18);
      ctx.fillRect(tx + 2, ty + 2, cellWidth - 4, cellHeight - 4);
      ctx.strokeStyle = hexWithAlpha(MINERAL_PIGMENTS.shiqing, 0.78);
      ctx.lineWidth = 1.5;
      ctx.strokeRect(tx + 2, ty + 2, cellWidth - 4, cellHeight - 4);
      ctx.restore();
    }
  }

  // 2a. Enemy ZoC lock-step corner hooks (淡绛红宋式锁步角纹; intensified if halberd counters active dead_squad)
  if (options.zocCells && options.zocCells.length > 0) {
    const activeIsDeadSquad = activeObj?.troopType === "dead_squad";
    const arm = Math.max(4.5, Math.min(cellWidth, cellHeight) * 0.24);
    const barb = Math.max(2, arm * 0.32);
    ctx.save();
    for (const c of options.zocCells) {
      const tx = originX + c.x * cellWidth;
      const ty = originY + c.y * cellHeight;
      const isLethal =
        Boolean(c.lethal) ||
        (activeIsDeadSquad &&
          battle.units.some(
            (u) =>
              u.alive &&
              !u.isPlayerTeam &&
              !u.hidden &&
              u.troopType === "halberd" &&
              Math.abs(u.x - c.x) + Math.abs(u.y - c.y) === 1
          ));
      const inset = 3;
      const x0 = tx + inset;
      const y0 = ty + inset;
      const x1 = tx + cellWidth - inset;
      const y1 = ty + cellHeight - inset;

      ctx.fillStyle = isLethal ? "rgba(212, 58, 46, 0.16)" : "rgba(212, 75, 60, 0.09)";
      ctx.fillRect(x0, y0, x1 - x0, y1 - y0);

      ctx.strokeStyle = isLethal ? "rgba(232, 68, 52, 0.78)" : "rgba(212, 75, 60, 0.48)";
      ctx.lineWidth = isLethal ? 1.85 : 1.35;
      ctx.beginPath();
      for (const [cx, cy, sx, sy] of [
        [x0, y0, 1, 1],
        [x1, y0, -1, 1],
        [x0, y1, 1, -1],
        [x1, y1, -1, -1],
      ] as const) {
        ctx.moveTo(cx, cy + sy * arm);
        ctx.lineTo(cx, cy);
        ctx.lineTo(cx + sx * arm, cy);
        ctx.moveTo(cx + sx * barb, cy + sy * barb);
        ctx.lineTo(cx + sx * arm * 0.65, cy + sy * barb);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  // 2b. Hovered/selected enemy ranged & charge threat range net (暗朱砂远程威胁虚线框)
  if (options.enemyThreatCells && options.enemyThreatCells.length > 0) {
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1.45;
    for (const c of options.enemyThreatCells) {
      const tx = originX + c.x * cellWidth;
      const ty = originY + c.y * cellHeight;
      ctx.fillStyle = "rgba(168, 42, 34, 0.14)";
      ctx.fillRect(tx + 2, ty + 2, cellWidth - 4, cellHeight - 4);
      ctx.strokeStyle = "rgba(218, 72, 58, 0.72)";
      ctx.strokeRect(tx + 2.5, ty + 2.5, cellWidth - 5, cellHeight - 5);
    }
    ctx.restore();
  }

  if (options.validTargetCells) {
    const targetColor =
      options.targetHighlightTone === "gold"
        ? MINERAL_PIGMENTS.tenghuang
        : MINERAL_PIGMENTS.zhusha;
    for (const c of options.validTargetCells) {
      const tx = originX + c.x * cellWidth;
      const ty = originY + c.y * cellHeight;
      ctx.save();
      ctx.fillStyle = hexWithAlpha(targetColor, 0.2);
      ctx.fillRect(tx + 2, ty + 2, cellWidth - 4, cellHeight - 4);
      ctx.strokeStyle = hexWithAlpha(targetColor, 0.88);
      ctx.lineWidth = 1.9;
      ctx.strokeRect(tx + 2, ty + 2, cellWidth - 4, cellHeight - 4);
      ctx.restore();
    }
  }

  // 2c. Downwind fire-attack dual-stage preview (浓朱砂主燃格 + 藤黄飞白下风蔓延虚框与风向小箭头)
  if (options.fireSplashCells && options.fireSplashCells.length > 0) {
    const windDx = battle.windDir === "E" ? 1 : battle.windDir === "W" ? -1 : 0;
    const windDy = battle.windDir === "S" ? 1 : battle.windDir === "N" ? -1 : 0;
    const windAng = Math.atan2(windDy, windDx);
    const firePulse = reducedMotion ? 1 : 0.88 + Math.sin(options.timeSec * 6.4) * 0.12;

    const primaryFireCell = options.touchPreviewCell ?? options.hoveredCell ?? null;
    if (
      primaryFireCell &&
      (!options.validTargetCells ||
        options.validTargetCells.some(
          (v) => v.x === primaryFireCell.x && v.y === primaryFireCell.y
        ))
    ) {
      const px = originX + primaryFireCell.x * cellWidth;
      const py = originY + primaryFireCell.y * cellHeight;
      ctx.save();
      ctx.fillStyle = `rgba(196, 46, 32, ${(0.34 * firePulse).toFixed(3)})`;
      ctx.fillRect(px + 1.5, py + 1.5, cellWidth - 3, cellHeight - 3);
      ctx.strokeStyle = "#e84a36";
      ctx.lineWidth = 2.4;
      ctx.strokeRect(px + 2, py + 2, cellWidth - 4, cellHeight - 4);
      ctx.strokeStyle = "rgba(255, 212, 132, 0.82)";
      ctx.lineWidth = 1.0;
      ctx.strokeRect(px + 4.5, py + 4.5, cellWidth - 9, cellHeight - 9);
      ctx.restore();
    }

    ctx.save();
    for (const c of options.fireSplashCells) {
      const tx = originX + c.x * cellWidth;
      const ty = originY + c.y * cellHeight;
      const cx = tx + cellWidth * 0.5;
      const cy = ty + cellHeight * 0.5;
      const s = Math.min(cellWidth, cellHeight);

      ctx.fillStyle = `rgba(216, 154, 48, ${(0.24 * firePulse).toFixed(3)})`;
      ctx.fillRect(tx + 2, ty + 2, cellWidth - 4, cellHeight - 4);

      // Gamboge FeiBai dashed flame perimeter
      ctx.setLineDash([5, 3]);
      ctx.lineDashOffset = reducedMotion ? 0 : -options.timeSec * 14;
      ctx.strokeStyle = "#f4c458";
      ctx.lineWidth = 1.85;
      ctx.strokeRect(tx + 2.5, ty + 2.5, cellWidth - 5, cellHeight - 5);

      // Subtle ivory-gold inner dry-brush shimmer line
      ctx.setLineDash([2.5, 5.5]);
      ctx.strokeStyle = "rgba(255, 242, 200, 0.72)";
      ctx.lineWidth = 0.9;
      ctx.strokeRect(tx + 4.5, ty + 4.5, cellWidth - 9, cellHeight - 9);
      ctx.setLineDash([]);

      // Downwind directional chevron arrow
      const arrowLen = Math.max(4.5, s * 0.22);
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(windAng);
      ctx.strokeStyle = "rgba(24, 14, 8, 0.86)";
      ctx.lineWidth = 3.2;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(-arrowLen * 0.7, 0);
      ctx.lineTo(arrowLen * 0.75, 0);
      ctx.moveTo(arrowLen * 0.15, -arrowLen * 0.55);
      ctx.lineTo(arrowLen * 0.78, 0);
      ctx.lineTo(arrowLen * 0.15, arrowLen * 0.55);
      ctx.stroke();

      ctx.strokeStyle = "#ffe59c";
      ctx.lineWidth = 1.65;
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
  }

  // 3. Hover & Selection Frames
  if (options.hoveredCell) {
    const tx = originX + options.hoveredCell.x * cellWidth;
    const ty = originY + options.hoveredCell.y * cellHeight;
    ctx.save();
    ctx.strokeStyle = hexWithAlpha(INK_TONES.jiao, 0.6);
    ctx.lineWidth = 1.8;
    ctx.strokeRect(tx + 1.5, ty + 1.5, cellWidth - 3, cellHeight - 3);
    ctx.restore();
  }
  if (options.selectedCell) {
    const tx = originX + options.selectedCell.x * cellWidth;
    const ty = originY + options.selectedCell.y * cellHeight;
    ctx.save();
    ctx.strokeStyle = MINERAL_PIGMENTS.tenghuang;
    ctx.lineWidth = 2.2;
    ctx.strokeRect(tx + 1, ty + 1, cellWidth - 2, cellHeight - 2);
    ctx.restore();
  }

  // 3.5 Touch 2-Tap Tactical Reticle & Calligraphic Marching/Strike Arc
  if (options.touchPreviewCell) {
    drawTouchPreviewReticleAndArc(
      ctx,
      metrics,
      activeObj ? { x: activeObj.x, y: activeObj.y } : null,
      options.touchPreviewCell,
      options.touchPreviewTone ?? "move",
      options.timeSec,
      reducedMotion
    );
  }

  // 4. Units (smoothly gliding banners with charge lunges & hit-flash)
  for (const unit of battle.units) {
    if (!unit.alive) continue;
    const { cx, cy, hitFlash } = resolveUnitVisualCenter(
      metrics,
      options.juice,
      unit.id,
      unit.x,
      unit.y,
      options.dtSec
    );
    drawBattleUnitToken(
      ctx,
      unit,
      cx,
      cy,
      Math.min(cellWidth, cellHeight),
      options.activeUnitId === unit.id,
      options.timeSec,
      options.unitCounterBadges?.[unit.id]
    );
    if (hitFlash > 0.05) {
      ctx.save();
      ctx.fillStyle = hexWithAlpha("#ff5b45", hitFlash * 0.48);
      const r = Math.min(cellWidth, cellHeight) * 0.25;
      ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
      ctx.restore();
    }
  }

  // 5. Ink-Splash & Combat Juice Overlays (in board space)
  if (options.splashes) {
    updateAndDrawInkSplashes(ctx, metrics, options.splashes, options.dtSec);
  }
  drawCombatJuiceOverlays(ctx, metrics, options.juice);

  ctx.restore();

  // 6. Screen-Space Wind Compass Badge & Xuan-Paper Touch Ripples
  ctx.save();
  const windText = t("map:tactical.battle.windCompass", {
    wind: getWindLabel(battle.windDir),
  });
  const compactBadge = width < 460;
  ctx.font = canvasFont("700", compactBadge ? 10 : 11);
  const badgeW = Math.max(compactBadge ? 82 : 94, Math.ceil(ctx.measureText(windText).width) + 16);
  const badgeH = compactBadge ? 18 : 20;
  const bx = Math.max(6, Math.min(width - badgeW - 6, originX + metrics.boardWidth - badgeW));
  const by = Math.min(height - badgeH - 4, originY + metrics.boardHeight + 3);
  ctx.fillStyle = "rgba(18, 15, 12, 0.90)";
  ctx.strokeStyle = "rgba(216, 186, 124, 0.65)";
  ctx.lineWidth = 1.2;
  ctx.fillRect(bx, by, badgeW, badgeH);
  ctx.strokeRect(bx, by, badgeW, badgeH);
  ctx.fillStyle = "#f2cf84";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(windText, bx + badgeW * 0.5, by + badgeH * 0.5);
  ctx.restore();

  if (options.ripples) {
    updateAndDrawInkTouchRipples(ctx, options.ripples, options.dtSec, reducedMotion);
  }

  ctx.restore();
  return metrics;
}
