// Data-driven 2D Canvas Kyushu map renderer reading exclusively from WorldState
// (locations, regions, roads, trails, organizations, squads).
// Zero hardcoded coordinates, city names, or sect IDs.

import type { Location, Organization, Region, Season, Squad, WorldState } from "../sim/types";
import { hexWithAlpha, INK_TONES, MINERAL_PIGMENTS, PAPER_SURFACES, SEASON_PALETTES } from "./palette";
import {
  drawFeiBaiStroke,
  drawInkCloudLayer,
  drawInkWashBlob,
  fillRicePaperBackdrop,
  updateAndDrawWeatherParticles,
  type WeatherParticle,
} from "./paperShader";

export interface MapViewport {
  zoom: number;
  panX: number;
  panY: number;
}

export interface WorldMapRenderOptions {
  viewport: MapViewport;
  hoveredLocationId?: string | null;
  selectedLocationId?: string | null;
  seasonOverride?: Season;
  timeSec: number;
  dtSec: number;
  particles: WeatherParticle[];
  showTrails?: boolean;
}

export type MapHitResult =
  | { kind: "location"; locationId: string; x: number; y: number }
  | { kind: "squad"; squadId: string; x: number; y: number }
  | null;

export function computeFittedViewport(
  mapWidth: number,
  mapHeight: number,
  canvasWidth: number,
  canvasHeight: number
): MapViewport {
  const pad = 36;
  const scaleX = (canvasWidth - pad * 2) / Math.max(1, mapWidth);
  const scaleY = (canvasHeight - pad * 2) / Math.max(1, mapHeight);
  const zoom = Math.max(0.35, Math.min(2.0, Math.min(scaleX, scaleY)));
  const panX = (canvasWidth - mapWidth * zoom) * 0.5;
  const panY = (canvasHeight - mapHeight * zoom) * 0.5;
  return { zoom, panX, panY };
}

export function worldToScreen(
  wx: number,
  wy: number,
  vp: MapViewport
): { x: number; y: number } {
  return {
    x: wx * vp.zoom + vp.panX,
    y: wy * vp.zoom + vp.panY,
  };
}

export function screenToWorld(
  sx: number,
  sy: number,
  vp: MapViewport
): { x: number; y: number } {
  return {
    x: (sx - vp.panX) / Math.max(0.01, vp.zoom),
    y: (sy - vp.panY) / Math.max(0.01, vp.zoom),
  };
}

function hashId(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function drawMountainCluster(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  scale: number,
  washColor: string,
  snowOpacity: number,
  seed: number
): void {
  ctx.save();
  ctx.translate(cx, cy);

  // Soft back ridge wash
  ctx.fillStyle = hexWithAlpha(washColor, 0.24);
  ctx.beginPath();
  ctx.moveTo(-42 * scale, 18 * scale);
  ctx.quadraticCurveTo(-18 * scale, -28 * scale, 0, -34 * scale);
  ctx.quadraticCurveTo(20 * scale, -24 * scale, 44 * scale, 18 * scale);
  ctx.closePath();
  ctx.fill();

  // Foreground ink peaks
  const peaks = [
    { ox: -18 * scale, oy: 4 * scale, w: 28 * scale, h: 28 * scale },
    { ox: 12 * scale, oy: 6 * scale, w: 26 * scale, h: 24 * scale },
    { ox: (seed % 7) - 3, oy: 2 * scale, w: 34 * scale, h: 36 * scale },
  ];

  for (const p of peaks) {
    const grad = ctx.createLinearGradient(p.ox, p.oy - p.h, p.ox, p.oy + 8 * scale);
    grad.addColorStop(0, hexWithAlpha(INK_TONES.zhong, 0.42));
    grad.addColorStop(0.55, hexWithAlpha(washColor, 0.22));
    grad.addColorStop(1, hexWithAlpha(washColor, 0));
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(p.ox - p.w, p.oy + 8 * scale);
    ctx.quadraticCurveTo(p.ox - p.w * 0.35, p.oy - p.h * 0.65, p.ox, p.oy - p.h);
    ctx.quadraticCurveTo(p.ox + p.w * 0.38, p.oy - p.h * 0.6, p.ox + p.w, p.oy + 8 * scale);
    ctx.closePath();
    ctx.fill();

    // Ridge ink contour stroke
    ctx.strokeStyle = hexWithAlpha(INK_TONES.nong, 0.48);
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(p.ox - p.w * 0.75, p.oy + 4 * scale);
    ctx.quadraticCurveTo(p.ox - p.w * 0.28, p.oy - p.h * 0.72, p.ox, p.oy - p.h);
    ctx.quadraticCurveTo(p.ox + p.w * 0.25, p.oy - p.h * 0.65, p.ox + p.w * 0.6, p.oy + 2 * scale);
    ctx.stroke();

    // Winter snow cap
    if (snowOpacity > 0.1) {
      ctx.fillStyle = `rgba(252, 253, 255, ${snowOpacity * 0.78})`;
      ctx.beginPath();
      ctx.moveTo(p.ox - p.w * 0.25, p.oy - p.h * 0.56);
      ctx.quadraticCurveTo(p.ox, p.oy - p.h * 1.02, p.ox + p.w * 0.26, p.oy - p.h * 0.52);
      ctx.quadraticCurveTo(p.ox, p.oy - p.h * 0.44, p.ox - p.w * 0.25, p.oy - p.h * 0.56);
      ctx.fill();
    }
  }
  ctx.restore();
}

function drawRiverWaterway(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  waterColor: string,
  isWinter: boolean
): void {
  const mx = (x1 + x2) * 0.5;
  const my = (y1 + y2) * 0.5;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const nx = (-dy / len) * 22;
  const ny = (dx / len) * 22;

  ctx.save();
  ctx.lineCap = "round";
  ctx.strokeStyle = hexWithAlpha(isWinter ? MINERAL_PIGMENTS.iceBlue : waterColor, isWinter ? 0.36 : 0.24);
  ctx.lineWidth = 14;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.quadraticCurveTo(mx + nx, my + ny, x2, y2);
  ctx.stroke();

  ctx.strokeStyle = hexWithAlpha(INK_TONES.dan, 0.22);
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.quadraticCurveTo(mx + nx, my + ny, x2, y2);
  ctx.stroke();
  ctx.restore();
}

function drawLocationIcon(
  ctx: CanvasRenderingContext2D,
  loc: Location,
  org: Organization | undefined,
  region: Region | undefined,
  isPlayerHere: boolean,
  isHovered: boolean,
  isSelected: boolean,
  season: Season,
  timeSec: number
): void {
  const pal = SEASON_PALETTES[season];
  const color = org?.color ?? region?.pigmentTheme.primary ?? INK_TONES.zhong;
  const baseRadius =
    loc.type === "city"
      ? loc.tags.includes("imperial_capital") || loc.tags.includes("capital_tier")
        ? 15
        : 12
      : loc.type === "sect"
      ? 11
      : 10;

  ctx.save();
  ctx.translate(loc.x, loc.y);

  // Subtle ink wash aura
  drawInkWashBlob(ctx, 0, 0, baseRadius * 1.9, color, isHovered ? 0.26 : 0.14, hashId(loc.id));

  // Hover or selection halo
  if (isHovered || isSelected || isPlayerHere) {
    const pulse = 1 + Math.sin(timeSec * 4) * 0.08;
    ctx.strokeStyle = isPlayerHere
      ? MINERAL_PIGMENTS.zhusha
      : isSelected
      ? MINERAL_PIGMENTS.tenghuang
      : INK_TONES.jiao;
    ctx.lineWidth = isPlayerHere ? 2.4 : 1.6;
    ctx.beginPath();
    ctx.arc(0, 0, (baseRadius + 7) * pulse, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Architectural icon silhouette by location.type
  ctx.fillStyle = PAPER_SURFACES.base;
  ctx.strokeStyle = INK_TONES.jiao;
  ctx.lineWidth = 1.8;

  if (loc.type === "city") {
    // Song walled battlement square + upturned eaves
    const s = baseRadius;
    ctx.fillRect(-s * 0.72, -s * 0.55, s * 1.44, s * 1.15);
    ctx.strokeRect(-s * 0.72, -s * 0.55, s * 1.44, s * 1.15);
    // Upturned pagoda roof
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(-s * 1.0, -s * 0.45);
    ctx.quadraticCurveTo(0, -s * 1.25, s * 1.0, -s * 0.45);
    ctx.lineTo(s * 0.68, -s * 0.28);
    ctx.lineTo(-s * 0.68, -s * 0.28);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else if (loc.type === "pass") {
    // Twin pass towers + archway
    ctx.fillStyle = INK_TONES.zhong;
    ctx.fillRect(-10, -8, 6, 15);
    ctx.fillRect(4, -8, 6, 15);
    ctx.fillStyle = color;
    ctx.fillRect(-11, -11, 22, 5);
    ctx.strokeRect(-11, -11, 22, 5);
  } else if (loc.type === "ferry") {
    // Boat & river wave glyph
    ctx.strokeStyle = season === "winter" ? MINERAL_PIGMENTS.iceBlue : pal.waterTint;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-12, 6);
    ctx.quadraticCurveTo(-4, 2, 0, 6);
    ctx.quadraticCurveTo(4, 10, 12, 6);
    ctx.stroke();
    ctx.fillStyle = PAPER_SURFACES.plaqueWood;
    ctx.beginPath();
    ctx.moveTo(-9, 1);
    ctx.lineTo(9, 1);
    ctx.lineTo(6, 5);
    ctx.lineTo(-6, 5);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = INK_TONES.jiao;
    ctx.lineWidth = 1.2;
    ctx.stroke();
  } else if (loc.type === "sect") {
    // Two-tier mountain pavilion diamond
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(0, -13);
    ctx.lineTo(11, -3);
    ctx.lineTo(6, -3);
    ctx.lineTo(6, 7);
    ctx.lineTo(-6, 7);
    ctx.lineTo(-6, -3);
    ctx.lineTo(-11, -3);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else if (loc.type === "port") {
    // Merchant junk sail
    ctx.fillStyle = MINERAL_PIGMENTS.tenghuang;
    ctx.beginPath();
    ctx.moveTo(-2, -12);
    ctx.lineTo(9, 2);
    ctx.lineTo(-2, 4);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = PAPER_SURFACES.plaqueWood;
    ctx.fillRect(-9, 4, 18, 4);
  } else {
    // Stronghold palisade triangle/bastion
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(0, -11);
    ctx.lineTo(10, 7);
    ctx.lineTo(-10, 7);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  // Fluttering faction banner pole
  if (org) {
    const wave = Math.sin(timeSec * 3.2 + loc.x * 0.05) * 2.2;
    const bx = baseRadius * 0.72;
    const by = -baseRadius * 0.45;
    ctx.strokeStyle = INK_TONES.jiao;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(bx, by + 9);
    ctx.lineTo(bx, by - 16);
    ctx.stroke();

    ctx.fillStyle = org.color;
    ctx.beginPath();
    ctx.moveTo(bx, by - 16);
    ctx.quadraticCurveTo(bx + 9, by - 14 + wave, bx + 16, by - 13 - wave * 0.6);
    ctx.lineTo(bx + 14, by - 3 - wave * 0.5);
    ctx.quadraticCurveTo(bx + 7, by - 4 + wave, bx, by - 4);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = INK_TONES.jiao;
    ctx.lineWidth = 0.8;
    ctx.stroke();

    ctx.fillStyle = PAPER_SURFACES.plaqueText;
    ctx.font = 'bold 9px "Songti SC", "Noto Serif SC", serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(org.bannerSymbol.slice(0, 1), bx + 7.5, by - 9.5 + wave * 0.3);
  }

  // City / Location calligraphic nameplate
  const labelY = baseRadius + 13;
  ctx.font =
    loc.type === "city"
      ? 'bold 12px "Songti SC", "Noto Serif SC", serif'
      : '11px "Songti SC", "Noto Serif SC", serif';
  const textWidth = ctx.measureText(loc.name).width;
  ctx.fillStyle = "rgba(243, 236, 224, 0.86)";
  ctx.fillRect(-textWidth * 0.5 - 5, labelY - 7, textWidth + 10, 15);
  ctx.strokeStyle = hexWithAlpha(INK_TONES.zhong, 0.35);
  ctx.lineWidth = 0.8;
  ctx.strokeRect(-textWidth * 0.5 - 5, labelY - 7, textWidth + 10, 15);

  ctx.fillStyle = isHovered ? MINERAL_PIGMENTS.zhusha : INK_TONES.jiao;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(loc.name, 0, labelY + 0.5);

  ctx.restore();
}

function drawSquadMarker(
  ctx: CanvasRenderingContext2D,
  state: WorldState,
  sq: Squad,
  isPlayer: boolean,
  timeSec: number
): void {
  // Draw FeiBai movement trail along planned path
  if (sq.path.length >= 2) {
    const pts: Array<{ x: number; y: number }> = [];
    const curLoc = state.locations[sq.path[sq.edgeIndex] ?? ""];
    if (curLoc) {
      pts.push({
        x: curLoc.x + (sq.pos.x - curLoc.x) * 0.25,
        y: curLoc.y + (sq.pos.y - curLoc.y) * 0.25,
      });
    }
    pts.push({ x: sq.pos.x, y: sq.pos.y });

    const trailColor = isPlayer
      ? MINERAL_PIGMENTS.zhusha
      : sq.orgId
      ? state.organizations[sq.orgId]?.color ?? INK_TONES.zhong
      : INK_TONES.zhong;

    drawFeiBaiStroke(ctx, pts, trailColor, isPlayer ? 4.2 : 2.6, isPlayer ? 0.82 : 0.45);

    // For player squad, also draw subtle dotted remaining route to destination
    if (isPlayer && sq.edgeIndex < sq.path.length - 1) {
      ctx.save();
      ctx.strokeStyle = hexWithAlpha(MINERAL_PIGMENTS.zhusha, 0.65);
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 5]);
      ctx.beginPath();
      ctx.moveTo(sq.pos.x, sq.pos.y);
      for (let idx = sq.edgeIndex + 1; idx < sq.path.length; idx++) {
        const node = state.locations[sq.path[idx] ?? ""];
        if (node) ctx.lineTo(node.x, node.y);
      }
      ctx.stroke();
      ctx.restore();
    }
  }

  // Only draw off-node squad token when moving or when player
  const isAtNode = sq.path.length <= 1 || sq.edgeIndex >= sq.path.length - 1;
  if (!isPlayer && isAtNode) return;

  ctx.save();
  ctx.translate(sq.pos.x, sq.pos.y);

  const pulse = isPlayer ? 1 + Math.sin(timeSec * 5) * 0.1 : 1;
  const orgColor = sq.orgId ? state.organizations[sq.orgId]?.color : undefined;

  if (isPlayer) {
    // Vermilion seal stamp token for protagonist
    ctx.fillStyle = MINERAL_PIGMENTS.zhusha;
    ctx.strokeStyle = PAPER_SURFACES.base;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, -14, 9 * pulse, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = PAPER_SURFACES.base;
    ctx.font = 'bold 10px "Songti SC", "Noto Serif SC", serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("帅", 0, -14);
  } else {
    // Ambient squad token (caravan/army/martial)
    const tokenColor = orgColor ?? INK_TONES.zhong;
    ctx.fillStyle = PAPER_SURFACES.aged;
    ctx.strokeStyle = tokenColor;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, 0, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    const glyph =
      sq.kind === "caravan"
        ? "商"
        : sq.kind === "army"
        ? "军"
        : sq.kind === "assassin"
        ? "影"
        : "侠";
    ctx.fillStyle = tokenColor;
    ctx.font = 'bold 9px "Songti SC", "Noto Serif SC", serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(glyph, 0, 0.5);
  }

  ctx.restore();
}

export function renderWorldMap(
  ctx: CanvasRenderingContext2D,
  state: WorldState,
  canvasWidth: number,
  canvasHeight: number,
  options: WorldMapRenderOptions
): void {
  const season = options.seasonOverride ?? state.season;
  const pal = SEASON_PALETTES[season];
  const vp = options.viewport;

  ctx.save();
  fillRicePaperBackdrop(ctx, canvasWidth, canvasHeight, season);

  ctx.save();
  ctx.translate(vp.panX, vp.panY);
  ctx.scale(vp.zoom, vp.zoom);

  const locs = Object.values(state.locations);

  // 1. Regional mineral pigment washes (computed from member locations)
  const regionGroups = new Map<string, Location[]>();
  for (const l of locs) {
    const arr = regionGroups.get(l.regionId) ?? [];
    arr.push(l);
    regionGroups.set(l.regionId, arr);
  }

  for (const [regionId, group] of regionGroups.entries()) {
    const reg = state.regions[regionId];
    if (!reg || group.length === 0) continue;
    let sx = 0;
    let sy = 0;
    for (const l of group) {
      sx += l.x;
      sy += l.y;
    }
    const cx = sx / group.length;
    const cy = sy / group.length;

    let maxR = 140;
    for (const l of group) {
      maxR = Math.max(maxR, Math.hypot(l.x - cx, l.y - cy) + 85);
    }
    drawInkWashBlob(ctx, cx, cy, maxR, reg.pigmentTheme.secondary, 0.18, hashId(regionId));
    drawInkWashBlob(ctx, cx + 24, cy - 16, maxR * 0.72, reg.pigmentTheme.primary, 0.11, hashId(regionId) + 7);
  }

  // 2. River washes derived from river-terrain roads
  for (const road of state.roads) {
    if (road.terrain !== "river") continue;
    const a = state.locations[road.from];
    const b = state.locations[road.to];
    if (!a || !b) continue;
    drawRiverWaterway(ctx, a.x, a.y, b.x, b.y, pal.waterTint, season === "winter");
  }

  // 3. Layered ink mountains derived from mountain/cliff/pass locations
  for (const loc of locs) {
    const isMountainish =
      loc.type === "pass" ||
      loc.type === "sect" ||
      loc.tags.includes("mountain");
    if (!isMountainish) continue;
    const seed = hashId(loc.id);
    const offsetX = ((seed % 30) - 15) * 1.4;
    const offsetY = -26 - (seed % 14);
    drawMountainCluster(
      ctx,
      loc.x + offsetX,
      loc.y + offsetY,
      loc.type === "pass" ? 1.1 : 0.9,
      pal.mountainWash,
      pal.snowOpacity,
      seed
    );
  }

  // 4. Region calligraphic watermarks
  for (const [regionId, group] of regionGroups.entries()) {
    const reg = state.regions[regionId];
    if (!reg || group.length === 0) continue;
    let sx = 0;
    let sy = 0;
    for (const l of group) {
      sx += l.x;
      sy += l.y;
    }
    const cx = sx / group.length;
    const cy = sy / group.length;
    ctx.save();
    ctx.fillStyle = hexWithAlpha(reg.pigmentTheme.primary, 0.28);
    ctx.font = 'bold 28px "Songti SC", "Noto Serif SC", serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(reg.name, cx, cy - 12);
    ctx.restore();
  }

  // 5. Off-road trails (dashed mountain/forest links)
  if (options.showTrails !== false) {
    ctx.save();
    ctx.setLineDash([4, 6]);
    ctx.lineWidth = 1.6;
    for (const trail of state.trails) {
      const a = state.locations[trail.from];
      const b = state.locations[trail.to];
      if (!a || !b) continue;
      ctx.strokeStyle = hexWithAlpha(MINERAL_PIGMENTS.zheshi, 0.55);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      const mx = (a.x + b.x) * 0.5 + ((hashId(trail.id) % 24) - 12);
      const my = (a.y + b.y) * 0.5 + (((hashId(trail.id) >> 4) % 24) - 12);
      ctx.quadraticCurveTo(mx, my, b.x, b.y);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 6. Roads & Winter Ice Crossing indicators
  for (const road of state.roads) {
    const a = state.locations[road.from];
    const b = state.locations[road.to];
    if (!a || !b) continue;

    if (road.winterIceOnly) {
      const iceActive = season === "winter";
      ctx.save();
      ctx.setLineDash(iceActive ? [8, 5] : [3, 7]);
      ctx.lineWidth = iceActive ? 3.2 : 1.5;
      ctx.strokeStyle = iceActive
        ? MINERAL_PIGMENTS.iceBlue
        : hexWithAlpha(INK_TONES.qing, 0.55);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();

      // Midpoint ice-crossing badge
      const mx = (a.x + b.x) * 0.5;
      const my = (a.y + b.y) * 0.5;
      ctx.setLineDash([]);
      ctx.fillStyle = iceActive ? "#E6F3FA" : "rgba(234, 224, 206, 0.88)";
      ctx.strokeStyle = iceActive ? MINERAL_PIGMENTS.shiqing : MINERAL_PIGMENTS.zhusha;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.arc(mx, my, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = iceActive ? MINERAL_PIGMENTS.shiqing : MINERAL_PIGMENTS.zhusha;
      ctx.font = 'bold 10px "Songti SC", "Noto Serif SC", serif';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(iceActive ? "冰" : "✕", mx, my + 0.5);
      ctx.restore();
      continue;
    }

    // Standard road ink line
    ctx.save();
    ctx.lineCap = "round";
    ctx.strokeStyle = hexWithAlpha(INK_TONES.zhong, 0.7);
    ctx.lineWidth = road.terrain === "plain" ? 2.4 : 2.0;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.restore();
  }

  // 7. Locations & Faction Banners
  const player = state.characters[state.playerCharId];
  const sortedLocs = locs.slice().sort((a, b) => a.y - b.y);
  for (const loc of sortedLocs) {
    const org = loc.ownerOrgId ? state.organizations[loc.ownerOrgId] : undefined;
    const reg = state.regions[loc.regionId];
    drawLocationIcon(
      ctx,
      loc,
      org,
      reg,
      player?.locationId === loc.id,
      options.hoveredLocationId === loc.id,
      options.selectedLocationId === loc.id,
      season,
      options.timeSec
    );
  }

  // 8. Active Squads (non-player first, player on top)
  const squads = Object.values(state.squads);
  for (const sq of squads) {
    if (sq.id === state.playerSquadId) continue;
    drawSquadMarker(ctx, state, sq, false, options.timeSec);
  }
  const pSquad = state.squads[state.playerSquadId];
  if (pSquad) {
    drawSquadMarker(ctx, state, pSquad, true, options.timeSec);
  }

  ctx.restore();

  // 9. Screen-space drifting ink-cloud borders & seasonal weather particles
  drawInkCloudLayer(ctx, canvasWidth, canvasHeight, options.timeSec, season);
  updateAndDrawWeatherParticles(
    ctx,
    options.particles,
    canvasWidth,
    canvasHeight,
    season,
    options.dtSec,
    options.timeSec
  );

  // Subtle Song woodblock double inner frame
  ctx.strokeStyle = hexWithAlpha(INK_TONES.nong, 0.55);
  ctx.lineWidth = 2;
  ctx.strokeRect(8, 8, canvasWidth - 16, canvasHeight - 16);
  ctx.strokeStyle = hexWithAlpha(INK_TONES.zhong, 0.35);
  ctx.lineWidth = 1;
  ctx.strokeRect(13, 13, canvasWidth - 26, canvasHeight - 26);

  ctx.restore();
}

export function hitTestWorldMap(
  state: WorldState,
  vp: MapViewport,
  screenX: number,
  screenY: number
): MapHitResult {
  const world = screenToWorld(screenX, screenY, vp);

  // Check moving squads first
  for (const sq of Object.values(state.squads)) {
    if (sq.id === state.playerSquadId) continue;
    if (sq.path.length < 2) continue;
    const d = Math.hypot(world.x - sq.pos.x, world.y - sq.pos.y);
    if (d <= 16 / Math.max(0.5, vp.zoom)) {
      return { kind: "squad", squadId: sq.id, x: sq.pos.x, y: sq.pos.y };
    }
  }

  // Check locations
  let bestLoc: Location | null = null;
  let bestDist = Infinity;
  const hitRadius = 24 / Math.max(0.5, vp.zoom);
  for (const loc of Object.values(state.locations)) {
    const d = Math.hypot(world.x - loc.x, world.y - loc.y);
    if (d <= hitRadius && d < bestDist) {
      bestDist = d;
      bestLoc = loc;
    }
  }
  if (bestLoc) {
    return { kind: "location", locationId: bestLoc.id, x: bestLoc.x, y: bestLoc.y };
  }
  return null;
}
