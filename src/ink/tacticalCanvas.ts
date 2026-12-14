// Song-dynasty 2D ink-wash tactical board renderer.
// Implements 7x5 micro duel/brawl/escort/night-raid rendering, hit-testing,
// tile/prop inspection, and ink-splash slash/impact VFX.
// Structured with reusable grid metrics & VFX helpers for M4 14x10 battlefield expansion.

import { t } from "../i18n/core";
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
import { hexWithAlpha, INK_TONES, MINERAL_PIGMENTS, PAPER_SURFACES, SEASON_PALETTES } from "./palette";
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
  const cellSize = Math.max(24, Math.floor(Math.min(availW / cols, availH / rows)));
  const boardWidth = cellSize * cols;
  const boardHeight = cellSize * rows;
  const originX = Math.round((safeW - boardWidth) * 0.5);
  const originY = Math.round((safeH - boardHeight) * 0.5);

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
  ctx.fillStyle = "rgba(244, 229, 196, 0.86)";
  ctx.font = "600 11px 'Noto Serif SC', 'Songti SC', serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const colNums = t("map:tactical.colLabels").split(",");
  for (let x = 0; x < cols; x++) {
    ctx.fillText(colNums[x] ?? String(x + 1), originX + (x + 0.5) * cellWidth, originY - 14);
  }
  for (let y = 0; y < rows; y++) {
    ctx.fillText(String(y + 1), originX - 16, originY + (y + 0.5) * cellHeight);
  }

  if (particles && particles.length > 0) {
    updateAndDrawWeatherParticles(ctx, particles, canvasWidth, canvasHeight, season, dtSec, timeSec);
  }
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
  const s = cellSize * 0.38;
  ctx.save();
  ctx.translate(cx, cy);

  if (prop.kind === "table") {
    if (prop.collapsed) {
      // Splintered wood planks
      ctx.strokeStyle = hexWithAlpha(PAPER_SURFACES.plaqueWood, 0.72);
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(-s * 0.8, -s * 0.3);
      ctx.lineTo(s * 0.6, s * 0.45);
      ctx.moveTo(-s * 0.4, s * 0.55);
      ctx.lineTo(s * 0.85, -s * 0.25);
      ctx.stroke();
    } else if (prop.flipped) {
      // Flipped table barricade with mineral-blue cover arc
      ctx.fillStyle = PAPER_SURFACES.plaqueWood;
      ctx.strokeStyle = INK_TONES.jiao;
      ctx.lineWidth = 1.8;
      ctx.fillRect(-s * 0.9, -s * 0.35, s * 1.8, s * 0.7);
      ctx.strokeRect(-s * 0.9, -s * 0.35, s * 1.8, s * 0.7);

      ctx.strokeStyle = MINERAL_PIGMENTS.shiqing;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(0, 0, s * 0.95, Math.PI * 0.15, Math.PI * 0.85);
      ctx.stroke();

      ctx.fillStyle = PAPER_SURFACES.plaqueText;
      ctx.font = "700 10px 'Noto Serif SC', 'Songti SC', serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(t("map:tactical.duel.propToken.tableFlipped"), 0, 0);
    } else {
      // Upright lacquer table
      ctx.fillStyle = "#6E4A2D";
      ctx.strokeStyle = INK_TONES.jiao;
      ctx.lineWidth = 1.6;
      ctx.fillRect(-s * 0.82, -s * 0.52, s * 1.64, s * 1.04);
      ctx.strokeRect(-s * 0.82, -s * 0.52, s * 1.64, s * 1.04);
      ctx.strokeStyle = hexWithAlpha(MINERAL_PIGMENTS.nijin, 0.65);
      ctx.strokeRect(-s * 0.64, -s * 0.34, s * 1.28, s * 0.68);
      ctx.fillStyle = PAPER_SURFACES.plaqueText;
      ctx.font = "700 11px 'Noto Serif SC', 'Songti SC', serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(t("map:tactical.duel.propToken.tableUpright"), 0, 0);
    }
  } else if (prop.kind === "pillar") {
    if (prop.collapsed) {
      drawInkWashBlob(ctx, 0, 0, s * 0.9, INK_TONES.dan, 0.35, 3);
      ctx.fillStyle = INK_TONES.zhong;
      ctx.font = "600 10px 'Noto Serif SC', 'Songti SC', serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(t("map:tactical.duel.propToken.pillarCollapsed"), 0, 0);
    } else {
      // Heavy architectural pillar
      drawInkWashBlob(ctx, 2, 3, s * 0.88, INK_TONES.jiao, 0.2, 5);
      ctx.fillStyle = MINERAL_PIGMENTS.zheshi;
      ctx.strokeStyle = INK_TONES.jiao;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, s * 0.72, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.strokeStyle = MINERAL_PIGMENTS.nijin;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(0, 0, s * 0.5, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = "#FFF7E9";
      ctx.font = "700 11px 'Noto Serif SC', 'Songti SC', serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(t("map:tactical.duel.propToken.pillarIntact"), 0, 0);
    }
  } else if (prop.kind === "brazier") {
    if (prop.collapsed) {
      ctx.fillStyle = hexWithAlpha(INK_TONES.nong, 0.7);
      ctx.beginPath();
      ctx.arc(0, 0, s * 0.55, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = MINERAL_PIGMENTS.zhusha;
      ctx.font = "600 10px 'Noto Serif SC', 'Songti SC', serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(t("map:tactical.duel.propToken.brazierCollapsed"), 0, 0);
    } else {
      const flicker = 1 + Math.sin(timeSec * 8 + cx) * 0.1;
      const glow = ctx.createRadialGradient(0, 0, 2, 0, 0, s * 1.15 * flicker);
      glow.addColorStop(0, "rgba(220, 88, 42, 0.58)");
      glow.addColorStop(1, "rgba(220, 88, 42, 0)");
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(0, 0, s * 1.15 * flicker, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = "#3E3229";
      ctx.strokeStyle = INK_TONES.jiao;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(0, 0, s * 0.65, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "#F07A32";
      ctx.beginPath();
      ctx.arc(0, -1, s * 0.38 * flicker, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = "#FFF7E8";
      ctx.font = "700 10px 'Noto Serif SC', 'Songti SC', serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(t("map:tactical.duel.propToken.brazierIntact"), 0, 0);
    }
  } else {
    // cliff or parapet
    ctx.fillStyle = prop.kind === "cliff" ? hexWithAlpha(INK_TONES.jiao, 0.85) : hexWithAlpha(INK_TONES.zhong, 0.78);
    ctx.fillRect(-s * 1.08, -s * 1.08, s * 2.16, s * 2.16);
    ctx.strokeStyle = MINERAL_PIGMENTS.zhusha;
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1.6;
    ctx.strokeRect(-s * 0.92, -s * 0.92, s * 1.84, s * 1.84);
    ctx.setLineDash([]);

    ctx.fillStyle = "#F7E9D6";
    ctx.font = "700 11px 'Noto Serif SC', 'Songti SC', serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(
      prop.kind === "cliff"
        ? t("map:tactical.duel.propToken.cliff")
        : t("map:tactical.duel.propToken.parapet"),
      0,
      0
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
  const r = cellSize * 0.38;
  ctx.save();
  ctx.translate(cx, cy);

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

  // Clip painted portrait inside circular medallion
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.closePath();
  ctx.fillStyle = "#1c1814";
  ctx.fill();
  ctx.clip();

  const img = character ? getPortraitArtImage(character) : null;
  if (img) {
    ctx.drawImage(img, -r, -r, r * 2, r * 2);
  } else {
    ctx.fillStyle = rimCol;
    ctx.fillRect(-r, -r, r * 2, r * 2);
    ctx.fillStyle = "#FFF8EC";
    ctx.font = `700 ${Math.max(12, Math.round(r * 0.72))}px 'Noto Serif SC', 'Songti SC', serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const label = unit.isVip ? t("map:tactical.duel.vipGlyph") : unit.name.slice(0, 2);
    ctx.fillText(label, 0, -1);
  }

  // Subtle bottom name banner inside medallion
  ctx.fillStyle = "rgba(16, 13, 10, 0.76)";
  ctx.fillRect(-r, r * 0.35, r * 2, r * 0.65);
  ctx.fillStyle = "#fff6e5";
  ctx.font = `700 ${Math.max(9.5, Math.round(r * 0.42))}px 'Noto Serif SC', 'Songti SC', serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(unit.isVip ? t("map:tactical.duel.vipShort") : unit.name.slice(0, 2), 0, r * 0.66);
  ctx.restore();

  // Sculpted faction & gold double rim
  ctx.strokeStyle = rimCol;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = unit.isPlayer || unit.isTarget ? "#f6d88e" : "rgba(255, 240, 210, 0.55)";
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.arc(0, 0, r - 2.2, 0, Math.PI * 2);
  ctx.stroke();

  // HP Bar (top of token)
  const barW = cellSize * 0.74;
  const barH = 5;
  const barY = -r - 9;
  const hpRatio = Math.max(0, Math.min(1, unit.hp / Math.max(1, unit.maxHp)));
  ctx.fillStyle = "rgba(12, 10, 8, 0.92)";
  ctx.fillRect(-barW * 0.5 - 1, barY - 1, barW + 2, barH + 2);
  ctx.fillStyle = "#3a312a";
  ctx.fillRect(-barW * 0.5, barY, barW, barH);
  ctx.fillStyle = unit.team === "player" ? "#54b47c" : "#e04838";
  ctx.fillRect(-barW * 0.5, barY, barW * hpRatio, barH);

  // Qi Bar (bottom of token)
  const qiBarY = r + 4;
  const qiRatio = Math.max(0, Math.min(1, unit.qi / Math.max(1, unit.maxQi)));
  ctx.fillStyle = "rgba(12, 10, 8, 0.92)";
  ctx.fillRect(-barW * 0.5 - 1, qiBarY - 1, barW + 2, 4);
  ctx.fillStyle = "#312b25";
  ctx.fillRect(-barW * 0.5, qiBarY, barW, 3);
  ctx.fillStyle = "#f2cf84";
  ctx.fillRect(-barW * 0.5, qiBarY, barW * qiRatio, 3);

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

const BATTLE_BOARD_PADDING = {
  top: 26,
  right: 26,
  bottom: 32,
  left: 32,
} as const;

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
    BATTLE_BOARD_PADDING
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

  const parts: string[] = [t("map:tactical.coord", { x, y })];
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
      ctx.fillStyle = hexWithAlpha(pal.foliagePrimary, 0.2);
      ctx.fillRect(tx + 1, ty + 1, cw - 2, ch - 2);
      // Ink pine clusters
      const trees = [
        { ox: -s * 0.18, oy: s * 0.08, r: s * 0.19 },
        { ox: s * 0.16, oy: s * 0.12, r: s * 0.17 },
        { ox: 0, oy: -s * 0.12, r: s * 0.22 },
      ];
      for (const tr of trees) {
        ctx.fillStyle = hexWithAlpha(pal.foliagePrimary, 0.72);
        ctx.beginPath();
        ctx.arc(cx + tr.ox, cy + tr.oy, tr.r, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = hexWithAlpha(INK_TONES.nong, 0.58);
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      break;
    }
    case "river": {
      ctx.fillStyle = hexWithAlpha(pal.waterTint, 0.45);
      ctx.fillRect(tx, ty, cw, ch);
      ctx.strokeStyle = hexWithAlpha("#F4F8FA", 0.5);
      ctx.lineWidth = 1.2;
      const waveShift = Math.sin(timeSec * 2.2 + tile.y) * 2.5;
      ctx.beginPath();
      ctx.moveTo(tx + 4, cy - s * 0.16 + waveShift);
      ctx.quadraticCurveTo(cx, cy - s * 0.25 + waveShift, tx + cw - 4, cy - s * 0.14 + waveShift);
      ctx.moveTo(tx + 4, cy + s * 0.16 - waveShift);
      ctx.quadraticCurveTo(cx, cy + s * 0.07 - waveShift, tx + cw - 4, cy + s * 0.18 - waveShift);
      ctx.stroke();
      break;
    }
    case "ford": {
      ctx.fillStyle = hexWithAlpha(pal.waterTint, 0.3);
      ctx.fillRect(tx, ty, cw, ch);
      ctx.fillStyle = hexWithAlpha("#D7C39A", 0.78);
      ctx.fillRect(tx + 3, cy - s * 0.18, cw - 6, s * 0.36);
      ctx.strokeStyle = hexWithAlpha(INK_TONES.zhong, 0.55);
      ctx.setLineDash([3, 2]);
      ctx.strokeRect(tx + 3, cy - s * 0.18, cw - 6, s * 0.36);
      ctx.setLineDash([]);
      ctx.fillStyle = INK_TONES.nong;
      ctx.font = `700 ${Math.max(9, Math.round(s * 0.24))}px 'Noto Serif SC', serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(t("map:tactical.battle.tileGlyph.ford"), cx, cy);
      break;
    }
    case "high_ground": {
      ctx.fillStyle = hexWithAlpha(MINERAL_PIGMENTS.zheshi, 0.18);
      ctx.fillRect(tx + 1, ty + 1, cw - 2, ch - 2);
      ctx.strokeStyle = hexWithAlpha(MINERAL_PIGMENTS.zheshi, 0.68);
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.ellipse(cx, cy, s * 0.36, s * 0.26, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(cx, cy, s * 0.2, s * 0.13, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = MINERAL_PIGMENTS.zheshi;
      ctx.font = `700 ${Math.max(8, Math.round(s * 0.22))}px 'Noto Serif SC', serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(t("map:tactical.battle.tileGlyph.high"), cx, cy);
      break;
    }
    case "wall": {
      ctx.fillStyle = "#6F685F";
      ctx.fillRect(tx + 1, ty + 1, cw - 2, ch - 2);
      ctx.strokeStyle = INK_TONES.jiao;
      ctx.lineWidth = 1.8;
      ctx.strokeRect(tx + 1, ty + 1, cw - 2, ch - 2);
      // Crenellations
      ctx.fillStyle = "#3E3832";
      const toothW = Math.max(4, cw * 0.22);
      ctx.fillRect(tx + 2, ty + 2, toothW, 5);
      ctx.fillRect(tx + cw - toothW - 2, ty + 2, toothW, 5);
      ctx.fillRect(tx + 2, ty + ch - 7, toothW, 5);
      ctx.fillRect(tx + cw - toothW - 2, ty + ch - 7, toothW, 5);

      if (tile.ladderDeployed) {
        // Wooden siege ladder rungs across wall
        ctx.strokeStyle = MINERAL_PIGMENTS.tenghuang;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(tx + 4, cy - 5);
        ctx.lineTo(tx + cw - 4, cy - 5);
        ctx.moveTo(tx + 4, cy + 5);
        ctx.lineTo(tx + cw - 4, cy + 5);
        for (let r = 0.2; r <= 0.8; r += 0.2) {
          const rx = tx + cw * r;
          ctx.moveTo(rx, cy - 6);
          ctx.lineTo(rx, cy + 6);
        }
        ctx.stroke();
      }
      break;
    }
    case "gate": {
      const isOpen = Boolean(tile.gateOpen || battle.gateOpen);
      if (isOpen) {
        ctx.fillStyle = hexWithAlpha(MINERAL_PIGMENTS.shilv, 0.22);
        ctx.fillRect(tx + 1, ty + 1, cw - 2, ch - 2);
        ctx.strokeStyle = MINERAL_PIGMENTS.shilv;
        ctx.setLineDash([4, 2]);
        ctx.lineWidth = 1.5;
        ctx.strokeRect(tx + 2, ty + 2, cw - 4, ch - 4);
        ctx.setLineDash([]);
        ctx.fillStyle = MINERAL_PIGMENTS.shilv;
        ctx.font = `700 ${Math.max(9, Math.round(s * 0.26))}px 'Noto Serif SC', serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(t("map:tactical.battle.tileGlyph.gateOpen"), cx, cy);
      } else {
        ctx.fillStyle = PAPER_SURFACES.plaqueWood;
        ctx.fillRect(tx + 2, ty + 2, cw - 4, ch - 4);
        ctx.strokeStyle = INK_TONES.jiao;
        ctx.lineWidth = 2;
        ctx.strokeRect(tx + 2, ty + 2, cw - 4, ch - 4);
        // Gate HP bar
        const hp = tile.gateHp ?? battle.gateHp;
        const ratio = Math.max(0, Math.min(1, hp / 300));
        ctx.fillStyle = "#2B251F";
        ctx.fillRect(tx + 4, ty + ch - 8, cw - 8, 4);
        ctx.fillStyle = MINERAL_PIGMENTS.tenghuang;
        ctx.fillRect(tx + 4, ty + ch - 8, (cw - 8) * ratio, 4);
        ctx.fillStyle = PAPER_SURFACES.plaqueText;
        ctx.font = `700 ${Math.max(9, Math.round(s * 0.26))}px 'Noto Serif SC', serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(t("map:tactical.battle.tileGlyph.gateClosed"), cx, cy - 2);
      }
      break;
    }
    case "camp": {
      const isAtkCamp = tile.campTeam === "attacker";
      const baseColor = tile.campCut
        ? INK_TONES.zhong
        : isAtkCamp
        ? MINERAL_PIGMENTS.shiqing
        : MINERAL_PIGMENTS.zhusha;
      ctx.fillStyle = hexWithAlpha(baseColor, 0.22);
      ctx.fillRect(tx + 1, ty + 1, cw - 2, ch - 2);
      ctx.strokeStyle = baseColor;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx, ty + 4);
      ctx.lineTo(tx + cw - 3, ty + ch - 4);
      ctx.lineTo(tx + 3, ty + ch - 4);
      ctx.closePath();
      ctx.stroke();
      ctx.fillStyle = baseColor;
      ctx.font = `700 ${Math.max(7, Math.round(s * 0.2))}px 'Noto Serif SC', serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(
        tile.campCut
          ? t("map:tactical.battle.tileGlyph.campCut")
          : t("map:tactical.battle.tileGlyph.campIntact"),
        cx,
        cy + s * 0.14
      );
      break;
    }
    case "scorched": {
      drawInkWashBlob(ctx, cx, cy, s * 0.34, INK_TONES.jiao, 0.38, tile.x * 7 + tile.y);
      ctx.fillStyle = INK_TONES.zhong;
      ctx.font = `600 ${Math.max(8, Math.round(s * 0.22))}px 'Noto Serif SC', serif`;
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

  const r = cellSize * 0.23;
  ctx.save();
  ctx.translate(cx, cy);
  if (unit.hidden && unit.isPlayerTeam) {
    ctx.globalAlpha = 0.68;
  }

  if (isActive) {
    const pulse = 1 + Math.sin(timeSec * 4.5) * 0.08;
    ctx.strokeStyle = MINERAL_PIGMENTS.tenghuang;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, 0, r * 1.28 * pulse, 0, Math.PI * 2);
    ctx.stroke();
  }

  drawInkWashBlob(ctx, 1, 2, r * 0.92, INK_TONES.jiao, 0.2, 11);

  const fillCol = unit.isPlayerTeam
    ? MINERAL_PIGMENTS.shiqing
    : MINERAL_PIGMENTS.zhusha;

  // Square military banner seal for troop stacks
  ctx.fillStyle = fillCol;
  ctx.strokeStyle = unit.acted ? INK_TONES.zhong : INK_TONES.jiao;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.roundRect(-r, -r, r * 2, r * 2, 3.5);
  ctx.fill();
  ctx.stroke();

  if (unit.charId) {
    ctx.strokeStyle = MINERAL_PIGMENTS.nijin;
    ctx.lineWidth = 1;
    ctx.strokeRect(-r + 2, -r + 2, r * 2 - 4, r * 2 - 4);
  }

  // Troop type glyph
  const troopGlyph = getTroopShortGlyph(unit.troopType);
  ctx.fillStyle = "#FFF8EC";
  ctx.font = `700 ${Math.max(
    9,
    Math.round(r * (troopGlyph.length > 1 ? 0.72 : 0.92))
  )}px 'Noto Serif SC', 'Songti SC', serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(troopGlyph, 0, 0);

  // Troop strength bar strictly inside [-0.42 * cellSize, -r - 1.5]
  const barW = cellSize * 0.62;
  const barH = Math.max(2.5, Math.min(3.5, cellSize * 0.08));
  const barY = -r - barH - Math.max(1.5, cellSize * 0.035);
  const ratio = Math.max(0, Math.min(1, unit.troops / Math.max(1, unit.maxTroops)));
  ctx.fillStyle = INK_TONES.jiao;
  ctx.fillRect(-barW * 0.5 - 0.8, barY - 0.8, barW + 1.6, barH + 1.6);
  ctx.fillStyle = "#4A4038";
  ctx.fillRect(-barW * 0.5, barY, barW, barH);
  ctx.fillStyle = unit.isPlayerTeam ? "#5A8E6B" : "#C94338";
  ctx.fillRect(-barW * 0.5, barY, barW * ratio, barH);

  // Troop count pill strictly inside [r + 1.5, +0.46 * cellSize]
  const troopText = String(unit.troops);
  const pillFontSize = Math.max(7.5, Math.min(9.5, Math.round(cellSize * 0.175)));
  const pillH = Math.max(8.5, Math.min(11, cellSize * 0.2));
  const pillY = r + Math.max(1.5, cellSize * 0.03);
  ctx.font = `700 ${pillFontSize}px 'Noto Serif SC', serif`;
  const pillW = Math.max(22, troopText.length * (pillFontSize * 0.68) + 6);
  ctx.fillStyle = "rgba(18, 14, 11, 0.88)";
  ctx.fillRect(-pillW * 0.5, pillY, pillW, pillH);
  ctx.strokeStyle = "rgba(216, 190, 131, 0.55)";
  ctx.lineWidth = 0.7;
  ctx.strokeRect(-pillW * 0.5, pillY, pillW, pillH);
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
    const tw = Math.max(12, Math.ceil(ctx.measureText(tag).width) + 4);
    ctx.fillStyle = "rgba(20, 17, 14, 0.88)";
    ctx.fillRect(r - tw * 0.45, -r - 2, tw, 9);
    ctx.fillStyle = MINERAL_PIGMENTS.tenghuang;
    ctx.textBaseline = "middle";
    ctx.fillText(tag, r - tw * 0.45 + tw * 0.5, -r + 2.5);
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
    BATTLE_BOARD_PADDING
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
    for (const c of options.validTargetCells) {
      const tx = originX + c.x * cellWidth;
      const ty = originY + c.y * cellHeight;
      ctx.save();
      ctx.fillStyle = hexWithAlpha(MINERAL_PIGMENTS.zhusha, 0.18);
      ctx.fillRect(tx + 2, ty + 2, cellWidth - 4, cellHeight - 4);
      ctx.strokeStyle = hexWithAlpha(MINERAL_PIGMENTS.zhusha, 0.84);
      ctx.lineWidth = 1.8;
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

  // 5. Wind Compass Badge in bottom-right margin (clear of top column headers)
  ctx.save();
  const windText = t("map:tactical.battle.windCompass", {
    wind: getWindLabel(battle.windDir),
  });
  ctx.font = "700 11px 'Noto Serif SC', serif";
  const badgeW = Math.max(94, Math.ceil(ctx.measureText(windText).width) + 18);
  const badgeH = 20;
  const bx = originX + metrics.boardWidth - badgeW;
  const by = originY + metrics.boardHeight + 8;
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
