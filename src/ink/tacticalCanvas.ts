// Song-dynasty 2D ink-wash tactical board renderer.
// Implements 7x5 micro duel/brawl/escort/night-raid rendering, hit-testing,
// tile/prop inspection, and ink-splash slash/impact VFX.
// Structured with reusable grid metrics & VFX helpers for M4 14x10 battlefield expansion.

import { formatSurnameSeal, t } from "../i18n/core";
import {
  BATTLE_GRID_HEIGHT,
  BATTLE_GRID_WIDTH,
  type BattleState,
  type BattleTile,
  type BattleUnit,
  type WindDirection,
} from "../sim/battle";
import {
  DUEL_GRID_HEIGHT,
  DUEL_GRID_WIDTH,
  type DuelProp,
  type DuelState,
  type DuelUnit,
} from "../sim/duel";
import type { Character, Season, TroopType, WorldState } from "../sim/types";
import { getPortraitArtImage, getSceneArt } from "./artAssets";
import { hexWithAlpha, INK_TONES, MINERAL_PIGMENTS, SEASON_PALETTES } from "./palette";
import {
  drawFeiBaiStroke,
  drawInkWashBlob,
  fillRicePaperBackdrop,
  updateAndDrawWeatherParticles,
  type WeatherParticle,
} from "./paperShader";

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

function stepCombatJuice(juice: CombatJuiceState | undefined, dtSec: number): { shakeX: number; shakeY: number } {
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
  if (juice.shakePx > 0.15) {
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
    ctx.font = "800 17px 'Noto Serif SC', 'Songti SC', serif";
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

export interface DuelRenderOptions {
  hoveredCell?: { x: number; y: number } | null;
  selectedCell?: { x: number; y: number } | null;
  validMoveCells?: Array<{ x: number; y: number }>;
  validTargetCells?: Array<{ x: number; y: number }>;
  activeUnitId?: string | null;
  seasonOverride?: Season;
  timeSec: number;
  dtSec: number;
  particles?: WeatherParticle[];
  splashes?: InkSplashEffect[];
  juice?: CombatJuiceState;
}

export interface DuelCellInspection {
  x: number;
  y: number;
  isExitTile: boolean;
  isBurnTile: boolean;
  burnTurnsRemaining: number;
  isRubbleTile: boolean;
  prop: DuelProp | null;
  unit: DuelUnit | null;
  summary: string;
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

export function hitTestDuelCell(
  canvasWidth: number,
  canvasHeight: number,
  px: number,
  py: number
): { x: number; y: number } | null {
  const metrics = computeTacticalGridMetrics(
    canvasWidth,
    canvasHeight,
    DUEL_GRID_WIDTH,
    DUEL_GRID_HEIGHT
  );
  return hitTestGridCell(metrics, px, py);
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

export function inspectDuelCell(duel: DuelState, x: number, y: number): DuelCellInspection {
  const isExitTile = duel.exitTiles.some((e) => e.x === x && e.y === y);
  const burn = duel.burnTiles.find((b) => b.x === x && b.y === y && b.turnsRemaining > 0);
  const isRubbleTile = duel.rubbleTiles.some((r) => r.x === x && r.y === y);
  const prop = duel.props.find((p) => p.x === x && p.y === y) ?? null;
  const unit = duel.units.find((u) => u.alive && u.x === x && u.y === y) ?? null;

  const parts: string[] = [t("map:tactical.coord", { x, y })];
  if (unit) {
    const roleTag = unit.isPlayer
      ? t("map:tactical.duel.role.player")
      : unit.isVip
      ? t("map:tactical.duel.role.vip")
      : unit.team === "player"
      ? t("map:tactical.duel.role.ally")
      : unit.isTarget
      ? t("map:tactical.duel.role.target")
      : t("map:tactical.duel.role.enemy");
    parts.push(
      t("map:tactical.duel.unitSummary", {
        name: unit.name,
        role: roleTag,
        hp: unit.hp,
        maxHp: unit.maxHp,
        qi: unit.qi,
        maxQi: unit.maxQi,
      })
    );
  }
  if (prop) {
    if (prop.kind === "table") {
      parts.push(
        prop.collapsed
          ? t("map:tactical.duel.prop.tableDestroyed")
          : prop.flipped
          ? t("map:tactical.duel.prop.tableFlipped")
          : t("map:tactical.duel.prop.tableUpright")
      );
    } else if (prop.kind === "pillar") {
      parts.push(
        prop.collapsed
          ? t("map:tactical.duel.prop.pillarCollapsed")
          : t("map:tactical.duel.prop.pillarIntact", { hp: prop.hp, maxHp: prop.maxHp })
      );
    } else if (prop.kind === "brazier") {
      parts.push(
        prop.collapsed
          ? t("map:tactical.duel.prop.brazierCollapsed")
          : t("map:tactical.duel.prop.brazierIntact")
      );
    } else if (prop.kind === "cliff") {
      parts.push(t("map:tactical.duel.prop.cliff"));
    } else {
      parts.push(t("map:tactical.duel.prop.parapet"));
    }
  }
  if (burn) {
    parts.push(
      t("map:tactical.duel.burnDesc", { turns: burn.turnsRemaining, damage: burn.damage })
    );
  }
  if (isRubbleTile) {
    parts.push(t("map:tactical.duel.rubbleDesc"));
  }
  if (isExitTile) {
    parts.push(
      duel.mode === "escort_vip"
        ? t("map:tactical.duel.exitEscort")
        : t("map:tactical.duel.exitStealth")
    );
  }
  if (parts.length === 1) {
    parts.push(t("map:tactical.duel.emptyTile"));
  }

  return {
    x,
    y,
    isExitTile,
    isBurnTile: Boolean(burn),
    burnTurnsRemaining: burn?.turnsRemaining ?? 0,
    isRubbleTile,
    prop,
    unit,
    summary: parts.join(" · "),
  };
}

export function drawTacticalGridBackdrop(
  ctx: CanvasRenderingContext2D,
  metrics: TacticalBoardMetrics,
  season: Season,
  timeSec: number,
  dtSec: number,
  particles?: WeatherParticle[]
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
  ctx.font = `600 ${compactAxis ? 9.5 : 11}px 'Noto Serif SC', 'Songti SC', serif`;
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
    updateAndDrawWeatherParticles(ctx, particles, canvasWidth, canvasHeight, season, dtSec, timeSec);
  }
  ctx.restore();
}

function drawPropBadge(
  ctx: CanvasRenderingContext2D,
  label: string,
  y: number,
  bg = "rgba(18, 14, 11, 0.84)",
  color = "#f6ead4",
  border = "rgba(216, 186, 124, 0.5)"
): void {
  ctx.save();
  ctx.font = "700 9.5px 'Noto Serif SC', 'Songti SC', serif";
  const tw = Math.max(24, Math.ceil(ctx.measureText(label).width) + 9);
  const h = 13;
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.roundRect(-tw * 0.5, y - h * 0.5, tw, h, 2.5);
  ctx.fill();
  ctx.strokeStyle = border;
  ctx.lineWidth = 0.75;
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, 0, y + 0.5);
  ctx.restore();
}

function drawDuelPropToken(
  ctx: CanvasRenderingContext2D,
  prop: DuelProp,
  cx: number,
  cy: number,
  cellSize: number,
  timeSec: number
): void {
  const s = cellSize * 0.4;
  ctx.save();
  ctx.translate(cx, cy);

  if (prop.kind === "table") {
    if (prop.collapsed) {
      // Splintered rosewood planks & ink dust
      drawInkWashBlob(ctx, 0, 2, s * 0.78, INK_TONES.zhong, 0.25, 19);
      const planks: Array<[number, number, number, number]> = [
        [-s * 0.72, -s * 0.28, s * 0.52, s * 0.32],
        [-s * 0.45, s * 0.42, s * 0.78, -s * 0.18],
        [-s * 0.12, -s * 0.45, s * 0.22, s * 0.52],
      ];
      for (const [x1, y1, x2, y2] of planks) {
        ctx.strokeStyle = "#4d311d";
        ctx.lineWidth = 3.2;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        ctx.strokeStyle = "rgba(218, 178, 122, 0.42)";
        ctx.lineWidth = 0.8;
        ctx.stroke();
      }
    } else if (prop.flipped) {
      // Angled flipped rosewood barricade with mineral-blue cover arc
      ctx.fillStyle = "rgba(10, 8, 6, 0.48)";
      ctx.beginPath();
      ctx.ellipse(2, 4, s * 0.96, s * 0.42, -0.06, 0, Math.PI * 2);
      ctx.fill();

      // Defensive mineral-blue cover arc
      ctx.strokeStyle = "rgba(74, 152, 196, 0.82)";
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(0, 1, s * 0.96, Math.PI * 0.12, Math.PI * 0.88);
      ctx.stroke();

      // Tilted tabletop slab
      ctx.save();
      ctx.rotate(-0.08);
      const woodGrad = ctx.createLinearGradient(-s * 0.9, -s * 0.34, s * 0.9, s * 0.34);
      woodGrad.addColorStop(0, "#70492b");
      woodGrad.addColorStop(0.5, "#50321c");
      woodGrad.addColorStop(1, "#331f12");
      ctx.fillStyle = woodGrad;
      ctx.beginPath();
      ctx.roundRect(-s * 0.88, -s * 0.32, s * 1.76, s * 0.64, 3);
      ctx.fill();
      ctx.strokeStyle = "#d8b472";
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.restore();

      drawPropBadge(
        ctx,
        t("map:tactical.duel.propToken.tableFlipped"),
        s * 0.56,
        "rgba(24, 42, 58, 0.9)",
        "#d8f0ff",
        "rgba(108, 178, 214, 0.65)"
      );
    } else {
      // Song-dynasty rosewood long table (宋式条案) with carved legs, wood grain & celadon tea cup
      ctx.fillStyle = "rgba(10, 8, 6, 0.5)";
      ctx.beginPath();
      ctx.roundRect(-s * 0.82 + 2, -s * 0.46 + 4, s * 1.64, s * 0.92, 4);
      ctx.fill();

      // Splayed dark-wood table legs visible beneath top
      ctx.fillStyle = "#2b190f";
      ctx.fillRect(-s * 0.72, s * 0.34, s * 0.16, s * 0.22);
      ctx.fillRect(s * 0.56, s * 0.34, s * 0.16, s * 0.22);

      // Polished rosewood top surface
      const topGrad = ctx.createLinearGradient(-s * 0.84, -s * 0.48, s * 0.84, s * 0.42);
      topGrad.addColorStop(0, "#855733");
      topGrad.addColorStop(0.45, "#684124");
      topGrad.addColorStop(1, "#452915");
      ctx.fillStyle = topGrad;
      ctx.beginPath();
      ctx.roundRect(-s * 0.84, -s * 0.48, s * 1.68, s * 0.88, 3.5);
      ctx.fill();
      ctx.strokeStyle = "#1f140d";
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Fine gilt-inlaid inner table frame & subtle wood-grain lines
      ctx.strokeStyle = "rgba(222, 190, 128, 0.52)";
      ctx.lineWidth = 0.9;
      ctx.strokeRect(-s * 0.7, -s * 0.34, s * 1.4, s * 0.6);

      // Tiny celadon teacup & folded scroll on table
      ctx.fillStyle = "#8dc0a6";
      ctx.beginPath();
      ctx.arc(s * 0.36, -s * 0.06, s * 0.12, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#dceee2";
      ctx.lineWidth = 0.7;
      ctx.stroke();

      ctx.fillStyle = "#ece0c6";
      ctx.fillRect(-s * 0.52, -s * 0.16, s * 0.5, s * 0.22);
      ctx.strokeStyle = "#8a6d40";
      ctx.lineWidth = 0.6;
      ctx.strokeRect(-s * 0.52, -s * 0.16, s * 0.5, s * 0.22);

      drawPropBadge(ctx, t("map:tactical.duel.propToken.tableUpright"), s * 0.64);
    }
  } else if (prop.kind === "pillar") {
    if (prop.collapsed) {
      drawInkWashBlob(ctx, 0, 2, s * 0.9, INK_TONES.zhong, 0.32, 3);
      // Cracked stone plinth rubble
      ctx.fillStyle = "#8c8274";
      ctx.strokeStyle = "#3a332b";
      ctx.lineWidth = 1;
      for (const [rx, ry, rw, rh] of [
        [-s * 0.52, -s * 0.2, s * 0.44, s * 0.3],
        [s * 0.08, -s * 0.34, s * 0.38, s * 0.28],
        [-s * 0.18, s * 0.12, s * 0.48, s * 0.28],
      ] as const) {
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeRect(rx, ry, rw, rh);
      }
      drawPropBadge(ctx, t("map:tactical.duel.propToken.pillarCollapsed"), s * 0.64);
    } else {
      // Cast shadow on stone arena floor
      ctx.fillStyle = "rgba(8, 6, 4, 0.54)";
      ctx.beginPath();
      ctx.ellipse(3, 5, s * 0.78, s * 0.66, 0, 0, Math.PI * 2);
      ctx.fill();

      // Octagonal carved white-marble plinth base (石础)
      const baseR = s * 0.74;
      ctx.beginPath();
      for (let i = 0; i < 8; i += 1) {
        const a = (Math.PI * 2 * i) / 8 + Math.PI / 8;
        const px = Math.cos(a) * baseR;
        const py = Math.sin(a) * baseR;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      const stoneGrad = ctx.createLinearGradient(-baseR, -baseR, baseR, baseR);
      stoneGrad.addColorStop(0, "#d8cebc");
      stoneGrad.addColorStop(0.55, "#9c907e");
      stoneGrad.addColorStop(1, "#5c5347");
      ctx.fillStyle = stoneGrad;
      ctx.fill();
      ctx.strokeStyle = "#2b241d";
      ctx.lineWidth = 1.4;
      ctx.stroke();

      // Vermilion-lacquer cylindrical temple column (3D shaded top-down)
      const colR = s * 0.52;
      const colGrad = ctx.createRadialGradient(-colR * 0.32, -colR * 0.32, colR * 0.1, 0, 0, colR);
      colGrad.addColorStop(0, "#d45442");
      colGrad.addColorStop(0.5, "#8f271e");
      colGrad.addColorStop(1, "#45120d");
      ctx.fillStyle = colGrad;
      ctx.beginPath();
      ctx.arc(0, -1, colR, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#e6c37a";
      ctx.lineWidth = 1.25;
      ctx.stroke();

      // Inner bronze cap ring
      ctx.strokeStyle = "rgba(255, 236, 196, 0.45)";
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.arc(0, -1, colR * 0.62, 0, Math.PI * 2);
      ctx.stroke();

      drawPropBadge(ctx, t("map:tactical.duel.propToken.pillarIntact"), s * 0.68);
    }
  } else if (prop.kind === "brazier") {
    if (prop.collapsed) {
      drawInkWashBlob(ctx, 0, 1, s * 0.72, "#241d18", 0.65, 9);
      // Scattered glowing ash embers
      for (const [ex, ey] of [
        [-s * 0.25, -s * 0.1],
        [s * 0.22, s * 0.14],
        [0, -s * 0.22],
      ] as const) {
        ctx.fillStyle = "rgba(214, 78, 36, 0.75)";
        ctx.beginPath();
        ctx.arc(ex, ey, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }
      drawPropBadge(ctx, t("map:tactical.duel.propToken.brazierCollapsed"), s * 0.64);
    } else {
      const flicker = 1 + Math.sin(timeSec * 8.4 + cx * 0.1) * 0.11;
      const sway = Math.sin(timeSec * 6.2 + cy * 0.1) * 1.8;

      // Wide warm firelight pool illuminating surrounding stone floor
      const glow = ctx.createRadialGradient(0, 0, 2, 0, 0, s * 1.38 * flicker);
      glow.addColorStop(0, "rgba(248, 124, 46, 0.56)");
      glow.addColorStop(0.5, "rgba(214, 72, 28, 0.22)");
      glow.addColorStop(1, "rgba(214, 72, 28, 0)");
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(0, 0, s * 1.38 * flicker, 0, Math.PI * 2);
      ctx.fill();

      // Three carved bronze tripod feet peeking out
      ctx.fillStyle = "#2b221a";
      for (let i = 0; i < 3; i += 1) {
        const a = (Math.PI * 2 * i) / 3 - Math.PI / 6;
        ctx.beginPath();
        ctx.arc(Math.cos(a) * s * 0.68, Math.sin(a) * s * 0.68, s * 0.14, 0, Math.PI * 2);
        ctx.fill();
      }

      // Patinated dark bronze cauldron bowl
      const bowlGrad = ctx.createRadialGradient(-s * 0.2, -s * 0.2, 2, 0, 0, s * 0.68);
      bowlGrad.addColorStop(0, "#665442");
      bowlGrad.addColorStop(0.6, "#362b21");
      bowlGrad.addColorStop(1, "#1a1410");
      ctx.fillStyle = bowlGrad;
      ctx.beginPath();
      ctx.arc(0, 0, s * 0.66, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#c9a058";
      ctx.lineWidth = 1.3;
      ctx.stroke();

      // Red-hot charcoal bed
      const coalGrad = ctx.createRadialGradient(0, 0, 1, 0, 0, s * 0.48);
      coalGrad.addColorStop(0, "#ffce54");
      coalGrad.addColorStop(0.55, "#e85422");
      coalGrad.addColorStop(1, "#4d180e");
      ctx.fillStyle = coalGrad;
      ctx.beginPath();
      ctx.arc(0, 0, s * 0.48, 0, Math.PI * 2);
      ctx.fill();

      // Dancing multi-tongue flame silhouette
      ctx.fillStyle = "rgba(255, 138, 42, 0.9)";
      ctx.beginPath();
      ctx.moveTo(-s * 0.28, s * 0.08);
      ctx.quadraticCurveTo(-s * 0.18 + sway * 0.4, -s * 0.42 * flicker, sway * 0.6, -s * 0.56 * flicker);
      ctx.quadraticCurveTo(s * 0.24 + sway * 0.4, -s * 0.34 * flicker, s * 0.28, s * 0.08);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = "#fff1b8";
      ctx.beginPath();
      ctx.moveTo(-s * 0.12, s * 0.06);
      ctx.quadraticCurveTo(sway * 0.3, -s * 0.3 * flicker, s * 0.12, s * 0.06);
      ctx.closePath();
      ctx.fill();

      drawPropBadge(
        ctx,
        t("map:tactical.duel.propToken.brazierIntact"),
        s * 0.72,
        "rgba(42, 18, 12, 0.9)",
        "#ffd89e",
        "rgba(240, 138, 66, 0.65)"
      );
    }
  } else {
    // Cliff abyss or Song stone parapet (女墙 / 悬崖)
    const half = cellSize * 0.46;
    const abyssGrad = ctx.createLinearGradient(-half, -half, half, half);
    if (prop.kind === "cliff") {
      abyssGrad.addColorStop(0, "rgba(8, 10, 12, 0.92)");
      abyssGrad.addColorStop(1, "rgba(22, 24, 28, 0.78)");
    } else {
      abyssGrad.addColorStop(0, "rgba(28, 25, 22, 0.84)");
      abyssGrad.addColorStop(1, "rgba(14, 12, 10, 0.90)");
    }
    ctx.fillStyle = abyssGrad;
    ctx.fillRect(-half, -half, half * 2, half * 2);

    // Swirling pale mountain mist wisps inside the drop-off
    const mistDrift = Math.sin(timeSec * 1.4 + cx * 0.05) * 4;
    ctx.fillStyle = "rgba(220, 214, 198, 0.14)";
    ctx.beginPath();
    ctx.ellipse(mistDrift, half * 0.15, half * 0.72, half * 0.28, -0.2, 0, Math.PI * 2);
    ctx.fill();

    // Carved Song pale-stone balustrade & corner posts along upper/left rim
    ctx.fillStyle = "#a89d8a";
    ctx.strokeStyle = "#2c261f";
    ctx.lineWidth = 1.2;
    ctx.fillRect(-half + 2, -half + 2, half * 2 - 4, 6);
    ctx.strokeRect(-half + 2, -half + 2, half * 2 - 4, 6);
    // Finial stone posts (望柱)
    for (const px of [-half + 2, half - 9]) {
      ctx.fillStyle = "#cfc3ae";
      ctx.fillRect(px, -half + 1, 7, 9);
      ctx.strokeRect(px, -half + 1, 7, 9);
    }

    // Subtle crimson hazard rim
    ctx.strokeStyle = "rgba(206, 62, 50, 0.72)";
    ctx.lineWidth = 1.4;
    ctx.strokeRect(-half + 1, -half + 1, half * 2 - 2, half * 2 - 2);

    drawPropBadge(
      ctx,
      prop.kind === "cliff"
        ? t("map:tactical.duel.propToken.cliff")
        : t("map:tactical.duel.propToken.parapet"),
      half * 0.36,
      "rgba(104, 24, 18, 0.9)",
      "#ffe6d8",
      "rgba(238, 120, 100, 0.65)"
    );
  }

  ctx.restore();
}

function drawDuelUnitToken(
  ctx: CanvasRenderingContext2D,
  unit: DuelUnit,
  cx: number,
  cy: number,
  cellSize: number,
  isActive: boolean,
  timeSec: number,
  character?: Character
): void {
  const r = cellSize * 0.36;
  ctx.save();
  ctx.translate(cx, cy - 2);

  // Active unit pulsing golden-jade chi aura
  if (isActive) {
    const pulse = 1 + Math.sin(timeSec * 4.5) * 0.08;
    const aura = ctx.createRadialGradient(0, 0, r * 0.7, 0, 0, r * 1.45 * pulse);
    aura.addColorStop(0, "rgba(242, 200, 102, 0.42)");
    aura.addColorStop(1, "rgba(242, 200, 102, 0)");
    ctx.fillStyle = aura;
    ctx.beginPath();
    ctx.arc(0, 0, r * 1.45 * pulse, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = "#f2cf84";
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(0, 0, r * 1.18 * pulse, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Deep drop shadow
  ctx.fillStyle = "rgba(0, 0, 0, 0.55)";
  ctx.beginPath();
  ctx.arc(2, 4, r * 1.02, 0, Math.PI * 2);
  ctx.fill();

  const rimCol = unit.isVip
    ? "#e6b95c"
    : unit.team === "player"
    ? "#58a8c8"
    : "#d94638";

  // Clip painted portrait cleanly inside circular medallion (face fully unobstructed!)
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.closePath();
  ctx.fillStyle = "#1c1814";
  ctx.fill();
  ctx.clip();

  const img = character ? getPortraitArtImage(character) : null;
  if (img) {
    // Slightly zoom into upper torso & face so portrait reads crisply at medallion scale
    ctx.drawImage(img, -r * 1.08, -r * 1.02, r * 2.16, r * 2.16);
  } else {
    const seal = unit.isVip
      ? null
      : formatSurnameSeal(unit.name, { explicitSurname: character?.surname });
    const label = unit.isVip
      ? t("map:tactical.duel.vipGlyph")
      : seal?.text || unit.name.slice(0, 2);
    const charLen = Math.max(1, Array.from(label).length);
    const fontScale = charLen >= 3 ? 0.44 : charLen === 2 ? 0.62 : 0.78;
    ctx.fillStyle = rimCol;
    ctx.fillRect(-r, -r, r * 2, r * 2);
    ctx.fillStyle = "#FFF8EC";
    ctx.font = seal?.isAscii
      ? `700 ${Math.max(10, Math.round(r * fontScale))}px 'Cinzel', 'Noto Serif', serif`
      : `700 ${Math.max(10, Math.round(r * fontScale))}px 'Noto Serif SC', 'Songti SC', serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, 0, -1);
  }
  ctx.restore();

  // Sculpted faction & gold double rim
  ctx.strokeStyle = rimCol;
  ctx.lineWidth = 2.8;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = unit.isPlayer || unit.isTarget ? "#f6d88e" : "rgba(255, 240, 210, 0.55)";
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  ctx.arc(0, 0, r - 2.1, 0, Math.PI * 2);
  ctx.stroke();

  // HP Bar (top of token)
  const barW = cellSize * 0.74;
  const barH = 5;
  const barY = -r - 8;
  const hpRatio = Math.max(0, Math.min(1, unit.hp / Math.max(1, unit.maxHp)));
  ctx.fillStyle = "rgba(12, 10, 8, 0.92)";
  ctx.fillRect(-barW * 0.5 - 1, barY - 1, barW + 2, barH + 2);
  ctx.fillStyle = "#3a312a";
  ctx.fillRect(-barW * 0.5, barY, barW, barH);
  ctx.fillStyle = unit.team === "player" ? "#54b47c" : "#e04838";
  ctx.fillRect(-barW * 0.5, barY, barW * hpRatio, barH);

  // Full-name gilded lacquer nameplate pill sitting cleanly across bottom edge of medallion
  const fullName = unit.isVip ? t("map:tactical.duel.vipShort") : unit.name;
  const displayLabel = fullName.length > 10 ? `${fullName.slice(0, 9)}…` : fullName;
  ctx.font = `700 ${Math.max(9.5, Math.min(11, Math.round(r * 0.4)))}px 'Noto Serif SC', 'Songti SC', serif`;
  const pillW = Math.min(cellSize * 0.96, Math.max(r * 1.45, Math.ceil(ctx.measureText(displayLabel).width) + 10));
  const pillH = 14;
  const pillY = r - 4;
  ctx.fillStyle = "rgba(18, 14, 11, 0.93)";
  ctx.beginPath();
  ctx.roundRect(-pillW * 0.5, pillY, pillW, pillH, 3);
  ctx.fill();
  ctx.strokeStyle = unit.isPlayer || unit.isTarget ? "#f0c86e" : rimCol;
  ctx.lineWidth = 0.9;
  ctx.stroke();
  ctx.fillStyle = "#fff6e5";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(displayLabel, 0, pillY + pillH * 0.52);

  // Qi Bar (sleek golden filament beneath nameplate)
  const qiBarY = pillY + pillH + 2;
  const qiRatio = Math.max(0, Math.min(1, unit.qi / Math.max(1, unit.maxQi)));
  ctx.fillStyle = "rgba(12, 10, 8, 0.92)";
  ctx.fillRect(-barW * 0.46 - 0.8, qiBarY - 0.8, barW * 0.92 + 1.6, 3.6);
  ctx.fillStyle = "#312b25";
  ctx.fillRect(-barW * 0.46, qiBarY, barW * 0.92, 2.4);
  ctx.fillStyle = "#f2cf84";
  ctx.fillRect(-barW * 0.46, qiBarY, barW * 0.92 * qiRatio, 2.4);

  // Guard / Status pips
  const badges: string[] = [];
  if (unit.guard > 0) badges.push(t("map:tactical.duel.badgeGuard", { val: unit.guard }));
  if (unit.stunnedTurns > 0) badges.push(t("map:tactical.duel.badgeStun"));
  if (unit.bleedTurns > 0) badges.push(t("map:tactical.duel.badgeBleed"));
  if (unit.frostSlowTurns > 0) badges.push(t("map:tactical.duel.badgeFrost"));
  if (badges.length > 0) {
    const tag = badges.join(" ");
    ctx.font = "700 9.5px 'Noto Serif SC', 'Songti SC', serif";
    const tw = Math.max(22, Math.ceil(ctx.measureText(tag).width) + 8);
    ctx.fillStyle = "rgba(16, 13, 10, 0.9)";
    ctx.fillRect(-tw * 0.5, barY - 14, tw, 12);
    ctx.strokeStyle = "rgba(242, 207, 132, 0.55)";
    ctx.lineWidth = 0.8;
    ctx.strokeRect(-tw * 0.5, barY - 14, tw, 12);
    ctx.fillStyle = "#f8eed9";
    ctx.fillText(tag, 0, barY - 8);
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

export function renderDuelBoard(
  ctx: CanvasRenderingContext2D,
  state: WorldState,
  duel: DuelState,
  width: number,
  height: number,
  options: DuelRenderOptions
): TacticalBoardMetrics {
  const metrics = computeTacticalGridMetrics(width, height, DUEL_GRID_WIDTH, DUEL_GRID_HEIGHT);
  const season = options.seasonOverride ?? state.season;
  const { shakeX, shakeY } = stepCombatJuice(options.juice, options.dtSec);

  ctx.save();
  ctx.translate(shakeX, shakeY);

  drawTacticalGridBackdrop(
    ctx,
    metrics,
    season,
    options.timeSec,
    options.dtSec,
    options.particles
  );

  const { originX, originY, cellWidth, cellHeight } = metrics;

  // 1. Exit / Extraction tiles (escort_vip or night_raid)
  for (const ex of duel.exitTiles) {
    const tx = originX + ex.x * cellWidth;
    const ty = originY + ex.y * cellHeight;
    ctx.save();
    ctx.fillStyle = hexWithAlpha(MINERAL_PIGMENTS.shilv, 0.22);
    ctx.fillRect(tx + 2, ty + 2, cellWidth - 4, cellHeight - 4);
    ctx.strokeStyle = hexWithAlpha(MINERAL_PIGMENTS.shilv, 0.72);
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1.4;
    ctx.strokeRect(tx + 4, ty + 4, cellWidth - 8, cellHeight - 8);
    ctx.setLineDash([]);
    ctx.fillStyle = MINERAL_PIGMENTS.shilv;
    ctx.font = "700 10px 'Noto Serif SC', 'Songti SC', serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.fillText(
      duel.mode === "escort_vip"
        ? t("map:tactical.duel.exitBreakout")
        : t("map:tactical.duel.exitExtract"),
      tx + cellWidth * 0.5,
      ty + cellHeight - 4
    );
    ctx.restore();
  }

  // 2. Rubble tiles
  for (const rub of duel.rubbleTiles) {
    const { cx, cy } = cellToCanvasCenter(metrics, rub.x, rub.y);
    ctx.save();
    drawInkWashBlob(ctx, cx, cy, cellWidth * 0.34, INK_TONES.dan, 0.34, rub.x * 11 + rub.y);
    ctx.fillStyle = INK_TONES.zhong;
    for (let k = 0; k < 5; k++) {
      const ox = ((k * 17 + rub.x * 7) % 24) - 12;
      const oy = ((k * 13 + rub.y * 5) % 20) - 10;
      ctx.fillRect(cx + ox, cy + oy, 4, 3);
    }
    ctx.restore();
  }

  // 3. Burn fire hazard tiles
  for (const burn of duel.burnTiles) {
    if (burn.turnsRemaining <= 0) continue;
    const tx = originX + burn.x * cellWidth;
    const ty = originY + burn.y * cellHeight;
    const { cx, cy } = cellToCanvasCenter(metrics, burn.x, burn.y);
    const pulse = 0.85 + Math.sin(options.timeSec * 7 + burn.x + burn.y) * 0.15;
    ctx.save();
    ctx.fillStyle = hexWithAlpha(MINERAL_PIGMENTS.zhusha, 0.24 * pulse);
    ctx.fillRect(tx + 2, ty + 2, cellWidth - 4, cellHeight - 4);
    drawInkWashBlob(ctx, cx, cy, cellWidth * 0.32 * pulse, "#E26B2B", 0.4, burn.x * 5 + burn.y);
    ctx.fillStyle = "#8F221D";
    ctx.font = "700 10px 'Noto Serif SC', 'Songti SC', serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillText(t("map:tactical.fireBadge", { turns: burn.turnsRemaining }), cx, ty + 4);
    ctx.restore();
  }

  // 4. Valid Move / Target Range Highlights
  if (options.validMoveCells) {
    for (const c of options.validMoveCells) {
      const tx = originX + c.x * cellWidth;
      const ty = originY + c.y * cellHeight;
      ctx.save();
      ctx.fillStyle = hexWithAlpha(MINERAL_PIGMENTS.shiqing, 0.18);
      ctx.fillRect(tx + 3, ty + 3, cellWidth - 6, cellHeight - 6);
      ctx.strokeStyle = hexWithAlpha(MINERAL_PIGMENTS.shiqing, 0.78);
      ctx.lineWidth = 1.6;
      ctx.strokeRect(tx + 3, ty + 3, cellWidth - 6, cellHeight - 6);
      ctx.restore();
    }
  }
  if (options.validTargetCells) {
    for (const c of options.validTargetCells) {
      const tx = originX + c.x * cellWidth;
      const ty = originY + c.y * cellHeight;
      ctx.save();
      ctx.fillStyle = hexWithAlpha(MINERAL_PIGMENTS.zhusha, 0.16);
      ctx.fillRect(tx + 3, ty + 3, cellWidth - 6, cellHeight - 6);
      ctx.strokeStyle = hexWithAlpha(MINERAL_PIGMENTS.zhusha, 0.82);
      ctx.lineWidth = 1.8;
      ctx.strokeRect(tx + 3, ty + 3, cellWidth - 6, cellHeight - 6);
      ctx.restore();
    }
  }

  // 5. Hovered / Selected Cell Ink Frame
  if (options.hoveredCell) {
    const tx = originX + options.hoveredCell.x * cellWidth;
    const ty = originY + options.hoveredCell.y * cellHeight;
    ctx.save();
    ctx.strokeStyle = hexWithAlpha(INK_TONES.jiao, 0.55);
    ctx.lineWidth = 2;
    ctx.strokeRect(tx + 2, ty + 2, cellWidth - 4, cellHeight - 4);
    ctx.restore();
  }
  if (options.selectedCell) {
    const tx = originX + options.selectedCell.x * cellWidth;
    const ty = originY + options.selectedCell.y * cellHeight;
    ctx.save();
    ctx.strokeStyle = MINERAL_PIGMENTS.tenghuang;
    ctx.lineWidth = 2.4;
    ctx.strokeRect(tx + 1, ty + 1, cellWidth - 2, cellHeight - 2);
    ctx.restore();
  }

  // 6. Props
  for (const prop of duel.props) {
    const { cx, cy } = cellToCanvasCenter(metrics, prop.x, prop.y);
    drawDuelPropToken(ctx, prop, cx, cy, Math.min(cellWidth, cellHeight), options.timeSec);
  }

  // 7. Alive Units (smoothly interpolated with attack lunges & hit-flash)
  for (const unit of duel.units) {
    if (!unit.alive) continue;
    const { cx, cy, hitFlash, movingRatio } = resolveUnitVisualCenter(
      metrics,
      options.juice,
      unit.id,
      unit.x,
      unit.y,
      options.dtSec
    );
    if (movingRatio > 0.15) {
      // Light-footwork (轻功) ink afterimage trail
      drawInkWashBlob(ctx, cx, cy, Math.min(cellWidth, cellHeight) * 0.34, "#e8d29c", movingRatio * 0.3, 19);
    }
    drawDuelUnitToken(
      ctx,
      unit,
      cx,
      cy,
      Math.min(cellWidth, cellHeight),
      options.activeUnitId === unit.id,
      options.timeSec,
      unit.charId ? state.characters[unit.charId] : undefined
    );
    if (hitFlash > 0.05) {
      ctx.save();
      ctx.fillStyle = hexWithAlpha("#ff5b45", hitFlash * 0.45);
      ctx.beginPath();
      ctx.arc(cx, cy, Math.min(cellWidth, cellHeight) * 0.38, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  // 8. Ink-Splash & Combat Juice Overlays (strike beams + floating numbers)
  if (options.splashes) {
    updateAndDrawInkSplashes(ctx, metrics, options.splashes, options.dtSec);
  }
  drawCombatJuiceOverlays(ctx, metrics, options.juice);

  ctx.restore();
  return metrics;
}

// --- M4: 14x10 Tactical & Siege Battlefield Renderer ---

export interface BattleRenderOptions {
  hoveredCell?: { x: number; y: number } | null;
  selectedCell?: { x: number; y: number } | null;
  validMoveCells?: Array<{ x: number; y: number }>;
  validTargetCells?: Array<{ x: number; y: number }>;
  targetHighlightTone?: "crimson" | "gold";
  activeUnitId?: string | null;
  seasonOverride?: Season;
  timeSec: number;
  dtSec: number;
  particles?: WeatherParticle[];
  splashes?: InkSplashEffect[];
  juice?: CombatJuiceState;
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
    return { top: 22, right: 10, bottom: 30, left: 24 };
  }
  return { top: 26, right: 26, bottom: 32, left: 32 };
}

export function hitTestBattleCell(
  canvasWidth: number,
  canvasHeight: number,
  px: number,
  py: number
): { x: number; y: number } | null {
  const metrics = computeTacticalGridMetrics(
    canvasWidth,
    canvasHeight,
    BATTLE_GRID_WIDTH,
    BATTLE_GRID_HEIGHT,
    getBattleBoardPadding(canvasWidth)
  );
  return hitTestGridCell(metrics, px, py);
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
      ctx.font = `700 ${Math.max(9, Math.round(s * 0.24))}px 'Noto Serif SC', serif`;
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
      ctx.font = `700 ${Math.max(8.5, Math.round(s * 0.22))}px 'Noto Serif SC', serif`;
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
        ctx.font = `700 ${Math.max(9, Math.round(s * 0.25))}px 'Noto Serif SC', serif`;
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
        ctx.font = `700 ${Math.max(8.5, Math.round(s * 0.24))}px 'Noto Serif SC', serif`;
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
      ctx.font = `700 ${Math.max(7.5, Math.round(s * 0.19))}px 'Noto Serif SC', serif`;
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
      ctx.font = `700 ${Math.max(8, Math.round(s * 0.22))}px 'Noto Serif SC', serif`;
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
    ctx.font = `700 ${Math.max(8, Math.round(s * 0.22))}px 'Noto Serif SC', serif`;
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
  timeSec: number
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
  ctx.font = `700 ${Math.max(
    9.5,
    Math.round(r * (troopGlyph.length > 1 ? 0.72 : 0.96))
  )}px 'Noto Serif SC', 'Songti SC', serif`;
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

  // Gilded lacquer troop count pill
  const troopText = String(unit.troops);
  const pillFontSize = Math.max(7.5, Math.min(9.5, Math.round(cellSize * 0.175)));
  const pillH = Math.max(9, Math.min(11.5, cellSize * 0.21));
  const pillY = r + Math.max(1.5, cellSize * 0.03);
  ctx.font = `700 ${pillFontSize}px 'Noto Serif SC', serif`;
  const pillW = Math.max(24, troopText.length * (pillFontSize * 0.68) + 7);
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
  ctx.fillText(troopText, 0, pillY + pillH * 0.52);

  // Compact status pip tucked onto top-right corner of the unit token
  const badges: string[] = [];
  if (unit.confusedTurns > 0) badges.push(t("map:tactical.battle.badgeConfused"));
  if (unit.hidden) badges.push(t("map:tactical.battle.badgeHidden"));
  if (unit.scalingWall) badges.push(t("map:tactical.battle.badgeLadder"));
  if (unit.onWall && !unit.scalingWall) badges.push(t("map:tactical.battle.badgeWall"));
  if (badges.length > 0) {
    const tag = badges.join("");
    ctx.font = "700 8px 'Noto Serif SC', 'Songti SC', serif";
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
  const { shakeX, shakeY } = stepCombatJuice(options.juice, options.dtSec);

  ctx.save();
  ctx.translate(shakeX, shakeY);

  drawTacticalGridBackdrop(
    ctx,
    metrics,
    season,
    options.timeSec,
    options.dtSec,
    options.particles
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

  // 2. Move & Target Highlights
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
      options.timeSec
    );
    if (hitFlash > 0.05) {
      ctx.save();
      ctx.fillStyle = hexWithAlpha("#ff5b45", hitFlash * 0.48);
      const r = Math.min(cellWidth, cellHeight) * 0.25;
      ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
      ctx.restore();
    }
  }

  // 5. Wind Compass Badge in bottom-right margin (clamped inside canvas bounds)
  ctx.save();
  const windText = t("map:tactical.battle.windCompass", {
    wind: getWindLabel(battle.windDir),
  });
  const compactBadge = width < 460;
  ctx.font = `700 ${compactBadge ? 10 : 11}px 'Noto Serif SC', serif`;
  const badgeW = Math.max(compactBadge ? 82 : 94, Math.ceil(ctx.measureText(windText).width) + 16);
  const badgeH = compactBadge ? 18 : 20;
  const bx = Math.max(6, Math.min(width - badgeW - 6, originX + metrics.boardWidth - badgeW));
  const by = Math.min(height - badgeH - 4, originY + metrics.boardHeight + 6);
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

  // 6. Ink-Splash & Combat Juice Overlays
  if (options.splashes) {
    updateAndDrawInkSplashes(ctx, metrics, options.splashes, options.dtSec);
  }
  drawCombatJuiceOverlays(ctx, metrics, options.juice);

  ctx.restore();
  return metrics;
}
