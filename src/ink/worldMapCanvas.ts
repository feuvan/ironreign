// Museum-grade 2D Song-dynasty Kyushu world map renderer.
// Layers the painted mineral-pigment Kyushu landscape painting beneath curved
// calligraphic roads, seasonal lighting & drifting mist, animated silk faction banners,
// dark-lacquer nameplates, and a live portrait medallion for the player squad.

import { formatSurnameSeal, t } from "../i18n/core";
import type { Location, Organization, Region, Season, Squad, WorldState } from "../sim/types";
import { getPortraitArtImage, getSceneArt } from "./artAssets";
import { canvasFont } from "./canvasFonts";
import { hexWithAlpha, INK_TONES, MINERAL_PIGMENTS, SEASON_PALETTES } from "./palette";
import {
  createWeatherParticles,
  DEFAULT_WORLD_MAP_PARTICLE_COUNT,
  drawFeiBaiStroke,
  drawInkCloudLayer,
  updateAndDrawInkTouchRipples,
  updateAndDrawWeatherParticles,
  type InkTouchRipple,
  type WeatherParticle,
} from "./paperShader";

export interface MapViewport {
  zoom: number;
  panX: number;
  panY: number;
}

export type LocationPosture = "self" | "ally" | "hostile" | "neutral";

export interface PreviewRouteBadge {
  label: string;
  tone: "road" | "trail" | "ice" | "blocked";
}

export interface WorldMapRenderOptions {
  viewport: MapViewport;
  hoveredLocationId?: string | null;
  selectedLocationId?: string | null;
  missionTargetLocationId?: string | null;
  previewPath?: {
    nodes: string[];
    tone: "road" | "trail" | "ice" | "blocked";
  } | null;
  previewRouteBadge?: PreviewRouteBadge | null;
  locationPostureMap?: Readonly<Record<string, LocationPosture>>;
  atWarLocationIds?: ReadonlySet<string>;
  seasonOverride?: Season;
  timeSec: number;
  dtSec: number;
  particles: WeatherParticle[];
  ripples?: InkTouchRipple[];
  reducedMotion?: boolean;
  showTrails?: boolean;
}

export type MapHitResult =
  | { kind: "location"; locationId: string; x: number; y: number }
  | { kind: "squad"; squadId: string; x: number; y: number }
  | null;

const SEASON_TINT: Record<Season, { color: string; alpha: number; vignette: string }> = {
  spring: { color: "#4d7a58", alpha: 0.08, vignette: "rgba(18, 22, 16, 0.36)" },
  summer: { color: "#1d3d5c", alpha: 0.16, vignette: "rgba(12, 20, 30, 0.44)" },
  autumn: { color: "#b56924", alpha: 0.15, vignette: "rgba(28, 18, 10, 0.42)" },
  winter: { color: "#c8dce8", alpha: 0.24, vignette: "rgba(16, 24, 34, 0.42)" },
};

export function computeFittedViewport(
  mapWidth: number,
  mapHeight: number,
  canvasWidth: number,
  canvasHeight: number
): MapViewport {
  const padX = 12;
  const padY = 12;
  const scaleX = (canvasWidth - padX * 2) / Math.max(1, mapWidth);
  const scaleY = (canvasHeight - padY * 2) / Math.max(1, mapHeight);
  // Cover-bias slightly so the painted world fills the full viewport luxuriously
  const fit = Math.min(scaleX, scaleY);
  const cover = Math.max(scaleX, scaleY);
  const zoom = Math.max(0.45, Math.min(2.0, fit * 0.85 + cover * 0.15));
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

function curvedControlPoint(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  seed: number,
  bendScale = 0.11
): { cx: number; cy: number } {
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  const dir = seed % 2 === 0 ? 1 : -1;
  const mag = Math.min(34, len * bendScale) * dir;
  return {
    cx: (ax + bx) * 0.5 + nx * mag,
    cy: (ay + by) * 0.5 + ny * mag,
  };
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

const MAP_BLEED_X = 60;
const MAP_BLEED_Y = 40;
const GLAZE_SCALE = 0.5;
const seasonalGlazeCache = new Map<string, HTMLCanvasElement>();
const MAX_GLAZE_CACHE_ENTRIES = 4;

function computeGlazeGeometryHash(state: WorldState): number {
  let h = 2166136261;
  const mix = (n: number) => {
    h ^= n | 0;
    h = Math.imul(h, 16777619);
  };
  for (const loc of Object.values(state.locations)) {
    mix(hashId(loc.id));
    mix(Math.round(loc.x));
    mix(Math.round(loc.y));
    mix(hashId(loc.type));
    const zone = state.regions[loc.regionId]?.climateZone ?? "";
    if (zone) mix(hashId(zone));
  }
  for (const road of state.roads) {
    if (!road.winterIceOnly) continue;
    mix(hashId(road.from));
    mix(hashId(road.to));
  }
  return h >>> 0;
}

const ROUTE_TONE_COLOR: Record<PreviewRouteBadge["tone"], string> = {
  ice: "#8ae0ff",
  trail: "#f0c674",
  blocked: "#e05a4f",
  road: "#78d4a4",
};

let supplementalParticlesCache: {
  key: string;
  particles: WeatherParticle[];
} | null = null;

function getSupplementalMapParticles(
  deficit: number,
  width: number,
  height: number
): WeatherParticle[] {
  if (deficit <= 0) return [];
  const key = `${deficit}:${Math.max(320, Math.round(width / 160) * 160)}x${Math.max(240, Math.round(height / 160) * 160)}`;
  if (supplementalParticlesCache?.key === key) return supplementalParticlesCache.particles;
  const particles = createWeatherParticles(deficit, width, height, 9077);
  supplementalParticlesCache = { key, particles };
  return particles;
}

function buildSeasonalGlazeOffscreen(
  state: WorldState,
  season: Season,
  bleedW: number,
  bleedH: number
): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null;
  const off = document.createElement("canvas");
  off.width = Math.max(1, Math.round(bleedW * GLAZE_SCALE));
  off.height = Math.max(1, Math.round(bleedH * GLAZE_SCALE));
  const octx = off.getContext("2d");
  if (!octx) return null;
  octx.scale(GLAZE_SCALE, GLAZE_SCALE);

  const locs = Object.values(state.locations);
  const ox = MAP_BLEED_X;
  const oy = MAP_BLEED_Y;
  const mapW = state.mapWidth;
  const mapH = state.mapHeight;

  const bloom = (wx: number, wy: number, rx: number, ry: number, rgb: string, a0: number, a1: number) => {
    octx.save();
    octx.translate(wx + ox, wy + oy);
    octx.scale(1, ry / Math.max(1, rx));
    const g = octx.createRadialGradient(0, 0, rx * 0.08, 0, 0, rx);
    g.addColorStop(0, `rgba(${rgb},${a0})`);
    g.addColorStop(0.58, `rgba(${rgb},${a1})`);
    g.addColorStop(1, `rgba(${rgb},0)`);
    octx.fillStyle = g;
    octx.beginPath();
    octx.arc(0, 0, rx, 0, Math.PI * 2);
    octx.fill();
    octx.restore();
  };

  const fillBand = (x0: number, y0: number, x1: number, y1: number, stops: ReadonlyArray<readonly [number, string]>, h = bleedH) => {
    const g = octx.createLinearGradient(x0, y0, x1, y1);
    for (const [s, c] of stops) g.addColorStop(s, c);
    octx.fillStyle = g;
    octx.fillRect(0, 0, bleedW, h);
  };

  if (season === "winter") {
    fillBand(0, 0, 0, bleedH * 0.68, [
      [0, "rgba(238,245,250,0.42)"],
      [0.55, "rgba(226,238,248,0.24)"],
      [1, "rgba(220,234,246,0)"],
    ], bleedH * 0.68);

    for (const loc of locs) {
      const zone = state.regions[loc.regionId]?.climateZone ?? "";
      if (loc.y < mapH * 0.54 || zone === "cold_steppe") {
        const rad = zone === "cold_steppe" ? 135 : 105;
        bloom(loc.x, loc.y - 12, rad, rad * 0.68, "240,247,253", 0.38, 0.2);
      } else if (zone === "mountain_basin" || loc.type === "pass" || loc.type === "sect") {
        bloom(loc.x, loc.y - 10, 76, 50, "236,244,250", 0.26, 0.12);
      }
      if (loc.type === "ferry" || (loc.type === "port" && loc.y < mapH * 0.6)) {
        bloom(loc.x, loc.y + 4, 72, 44, "190,228,246", 0.34, 0.16);
      }
    }

    for (const road of state.roads) {
      if (!road.winterIceOnly) continue;
      const a = state.locations[road.from];
      const b = state.locations[road.to];
      if (a && b) bloom((a.x + b.x) * 0.5, (a.y + b.y) * 0.5, 88, 48, "198,236,252", 0.36, 0.16);
    }

    // Calligraphic snow-ridge frost veins across northern crestlines (static in reducedMotion)
    octx.save();
    octx.lineCap = "round";
    for (let i = 0; i < 14; i++) {
      const rx = ((i * 113 + 70) % Math.max(200, mapW - 120)) + 60;
      const ry = ((i * 59 + 45) % Math.max(120, Math.round(mapH * 0.46))) + 35;
      const span = 38 + (i % 4) * 18;
      octx.strokeStyle = `rgba(246,251,255,${(0.32 + (i % 3) * 0.08).toFixed(2)})`;
      octx.lineWidth = 2.4 + (i % 2) * 1.1;
      octx.beginPath();
      octx.moveTo(rx - span + ox, ry + 8 + oy);
      octx.quadraticCurveTo(rx - span * 0.25 + ox, ry - 9 + oy, rx + ox, ry - 5 + oy);
      octx.quadraticCurveTo(rx + span * 0.35 + ox, ry - 11 + oy, rx + span + ox, ry + 6 + oy);
      octx.stroke();
    }
    octx.restore();
  } else if (season === "summer") {
    fillBand(0, bleedH * 0.28, 0, bleedH, [
      [0, "rgba(40,77,99,0.04)"],
      [0.55, "rgba(40,77,99,0.24)"],
      [1, "rgba(28,62,82,0.34)"],
    ]);
    for (const loc of locs) {
      const zone = state.regions[loc.regionId]?.climateZone ?? "";
      if (zone === "subtropical_river" || zone === "coastal_hill" || loc.type === "ferry" || loc.type === "port") {
        bloom(loc.x, loc.y, 122, 78, "42,82,104", 0.28, 0.14);
      } else if (zone === "mountain_basin") {
        bloom(loc.x, loc.y, 104, 72, "44,90,78", 0.24, 0.11);
      }
    }
  } else if (season === "autumn") {
    fillBand(0, 0, bleedW, bleedH, [
      [0, "rgba(182,118,42,0.26)"],
      [0.5, "rgba(196,150,58,0.20)"],
      [1, "rgba(148,76,44,0.22)"],
    ]);
    for (const loc of locs) {
      const zone = state.regions[loc.regionId]?.climateZone ?? "";
      if (
        zone === "mountain_basin" ||
        zone === "temperate_plain" ||
        zone === "cold_steppe" ||
        loc.type === "sect" ||
        loc.type === "pass" ||
        loc.type === "stronghold"
      ) {
        bloom(loc.x, loc.y - 6, 112, 74, hashId(loc.id) % 2 === 0 ? "176,74,42" : "206,152,52", 0.28, 0.13);
      }
    }
  } else {
    fillBand(0, bleedH, 0, 0, [
      [0, "rgba(88,146,102,0.24)"],
      [0.58, "rgba(128,174,126,0.16)"],
      [1, "rgba(224,236,208,0.08)"],
    ]);
    for (const loc of locs) {
      const zone = state.regions[loc.regionId]?.climateZone ?? "";
      if (zone === "subtropical_river" || zone === "temperate_plain") {
        bloom(loc.x, loc.y, 116, 76, "108,166,118", 0.24, 0.12);
        if (loc.type === "city" || loc.type === "sect") {
          bloom(loc.x + 14, loc.y - 12, 56, 38, "226,148,158", 0.2, 0.08);
        }
      }
    }
  }

  return off;
}

/**
 * Renders the cached offscreen regional climate seasonal glaze over the Nine Provinces map.
 * Static multi-layer mineral washes are cached at 0.5x resolution per
 * (season, packId/version, map size, geometry/climate hash) with LRU cap 4
 * so zero radial gradients are allocated per animation frame.
 */
export function drawSeasonalRegionalGlaze(
  ctx: CanvasRenderingContext2D,
  state: WorldState,
  season: Season,
  timeSec: number,
  reducedMotion = false
): void {
  const bleedW = state.mapWidth + MAP_BLEED_X * 2;
  const bleedH = state.mapHeight + MAP_BLEED_Y * 2;
  const geoHash = computeGlazeGeometryHash(state);
  const cacheKey = `${season}:${state.packId ?? ""}@${state.packVersion ?? ""}:${Math.round(bleedW)}x${Math.round(bleedH)}:${geoHash}`;

  let cached = seasonalGlazeCache.get(cacheKey);
  if (!cached) {
    const built = buildSeasonalGlazeOffscreen(state, season, bleedW, bleedH);
    if (built) {
      if (seasonalGlazeCache.size >= MAX_GLAZE_CACHE_ENTRIES) {
        const oldest = seasonalGlazeCache.keys().next().value;
        if (oldest) seasonalGlazeCache.delete(oldest);
      }
      seasonalGlazeCache.set(cacheKey, built);
      cached = built;
    }
  }

  if (cached) {
    ctx.save();
    if (season === "winter") {
      ctx.globalCompositeOperation = "screen";
      ctx.globalAlpha = 0.86;
      ctx.drawImage(cached, -MAP_BLEED_X, -MAP_BLEED_Y, bleedW, bleedH);
      // Crisp cool-ink tint pass so snowy whiteness stands out against warm parchment
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 0.28;
      ctx.drawImage(cached, -MAP_BLEED_X, -MAP_BLEED_Y, bleedW, bleedH);
    } else if (season === "autumn") {
      ctx.globalCompositeOperation = "soft-light";
      ctx.globalAlpha = 0.92;
      ctx.drawImage(cached, -MAP_BLEED_X, -MAP_BLEED_Y, bleedW, bleedH);
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 0.44;
      ctx.drawImage(cached, -MAP_BLEED_X, -MAP_BLEED_Y, bleedW, bleedH);
    } else {
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 0.9;
      ctx.drawImage(cached, -MAP_BLEED_X, -MAP_BLEED_Y, bleedW, bleedH);
    }
    ctx.restore();
  }

  // Lightweight animated summer water-ripple rings on Jiangnan/ferry waters (zero gradients, skipped in reducedMotion)
  if (season === "summer" && !reducedMotion) {
    ctx.save();
    ctx.lineWidth = 1.05;
    let rippleIdx = 0;
    for (const loc of Object.values(state.locations)) {
      const zone = state.regions[loc.regionId]?.climateZone ?? "";
      if (zone !== "subtropical_river" && loc.type !== "ferry" && loc.type !== "port") continue;
      if (rippleIdx >= 10) break;
      const cyc = (timeSec * 0.65 + rippleIdx * 0.27) % 1;
      const rx = 8 + cyc * 22;
      const ry = 3.5 + cyc * 9.5;
      const alpha = (1 - cyc) * 0.38;
      ctx.strokeStyle = `rgba(182, 224, 238, ${alpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.ellipse(
        loc.x + Math.cos(rippleIdx * 2.1) * 18,
        loc.y + 12 + Math.sin(rippleIdx * 1.7) * 8,
        rx,
        ry,
        0,
        0,
        Math.PI * 2
      );
      ctx.stroke();
      rippleIdx += 1;
    }
    ctx.restore();
  }
}

function drawLocationMarker(
  ctx: CanvasRenderingContext2D,
  loc: Location,
  org: Organization | undefined,
  region: Region | undefined,
  isPlayerHere: boolean,
  isHovered: boolean,
  isSelected: boolean,
  timeSec: number,
  posture: LocationPosture = "neutral",
  isAtWar = false,
  reducedMotion = false
): void {
  const bannerColor = org?.color ?? region?.pigmentTheme.primary ?? "#8a6d3b";
  const scale = isHovered || isSelected ? 1.15 : isPlayerHere ? 1.08 : 1.0;
  const animTime = reducedMotion ? 0 : timeSec;

  ctx.save();
  ctx.translate(loc.x, loc.y);

  // Subtle territorial ink-aura ring on ground
  const auraRadius = loc.type === "city" ? 26 : loc.type === "sect" ? 23 : 20;
  const auraColor =
    posture === "self"
      ? "#e8c474"
      : posture === "ally"
      ? "#5ea38c"
      : posture === "hostile"
      ? "#d94b3d"
      : bannerColor;
  const aura = ctx.createRadialGradient(0, 2, 2, 0, 2, auraRadius);
  aura.addColorStop(0, hexWithAlpha(auraColor, isSelected || isHovered ? 0.44 : posture !== "neutral" ? 0.28 : 0.22));
  aura.addColorStop(1, hexWithAlpha(auraColor, 0));
  ctx.fillStyle = aura;
  ctx.beginPath();
  ctx.arc(0, 2, auraRadius, 0, Math.PI * 2);
  ctx.fill();

  // Diplomatic posture territorial base rings
  if (posture === "self") {
    // Mud-gold double concentric ring (泥金双环)
    ctx.strokeStyle = "rgba(242, 206, 122, 0.88)";
    ctx.lineWidth = 1.65;
    ctx.beginPath();
    ctx.ellipse(0, 5.5, 20.5, 10.5, 0, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = "rgba(216, 174, 86, 0.62)";
    ctx.lineWidth = 1.05;
    ctx.beginPath();
    ctx.ellipse(0, 5.5, 24, 12.6, 0, 0, Math.PI * 2);
    ctx.stroke();
  } else if (posture === "ally") {
    // Azurite-jade alliance ring (石青翠玉环)
    ctx.strokeStyle = "rgba(94, 163, 140, 0.90)";
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.ellipse(0, 5.5, 21, 11, 0, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = "rgba(146, 214, 192, 0.45)";
    ctx.lineWidth = 0.95;
    ctx.beginPath();
    ctx.ellipse(0, 5.5, 23.8, 12.6, 0, 0, Math.PI * 2);
    ctx.stroke();
  } else if (posture === "hostile") {
    // Crimson breathing warning outer ring (绛红呼吸外环)
    const hostilePulse = reducedMotion ? 1 : 1 + Math.sin(animTime * 3.6 + loc.x * 0.05) * 0.08;
    const hostileAlpha = reducedMotion ? 0.82 : 0.64 + Math.sin(animTime * 3.6 + loc.x * 0.05) * 0.24;
    ctx.strokeStyle = `rgba(217, 75, 61, ${hostileAlpha.toFixed(3)})`;
    ctx.lineWidth = 1.9;
    ctx.beginPath();
    ctx.ellipse(0, 5.5, 21.5 * hostilePulse, 11.4 * hostilePulse, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Pulsing gold/vermilion focus ring for selection, hover, or player presence
  if (isSelected || isHovered || isPlayerHere) {
    const pulse = reducedMotion ? 1 : 1 + Math.sin(animTime * 3.8) * 0.09;
    ctx.strokeStyle = isPlayerHere
      ? "#e04838"
      : isSelected
      ? "#f0c86e"
      : "rgba(245, 224, 172, 0.85)";
    ctx.lineWidth = isSelected || isPlayerHere ? 2.4 : 1.6;
    ctx.beginPath();
    ctx.ellipse(0, 5, 19 * pulse, 10.5 * pulse, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.save();
  ctx.scale(scale, scale);

  // Ground drop shadow
  ctx.fillStyle = "rgba(12, 10, 8, 0.45)";
  ctx.beginPath();
  ctx.ellipse(0, 7, 15, 6, 0, 0, Math.PI * 2);
  ctx.fill();

  // Architectural icon crafted as crisp dark-lacquer & gold Song miniature
  if (loc.type === "city") {
    // Stone fortress plinth
    ctx.fillStyle = "#2b2622";
    ctx.strokeStyle = "#d9ba7b";
    ctx.lineWidth = 1.2;
    ctx.fillRect(-13, -1, 26, 8);
    ctx.strokeRect(-13, -1, 26, 8);
    // Warm gate arch
    ctx.fillStyle = "#e8a54c";
    ctx.fillRect(-3, 2, 6, 5);
    // Two-tier Song roof eaves
    ctx.fillStyle = "#1c1a18";
    ctx.beginPath();
    ctx.moveTo(-17, 0);
    ctx.quadraticCurveTo(-8, -5, 0, -9);
    ctx.quadraticCurveTo(8, -5, 17, 0);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = bannerColor;
    ctx.fillRect(-8, -11, 16, 5);
    ctx.fillStyle = "#1a1816";
    ctx.beginPath();
    ctx.moveTo(-12, -10);
    ctx.quadraticCurveTo(-5, -14, 0, -18);
    ctx.quadraticCurveTo(5, -14, 12, -10);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else if (loc.type === "pass") {
    // Double battlement frontier watchtower
    ctx.fillStyle = "#312b26";
    ctx.strokeStyle = "#d9ba7b";
    ctx.lineWidth = 1.2;
    ctx.fillRect(-15, -5, 30, 12);
    ctx.strokeRect(-15, -5, 30, 12);
    for (let cx = -13; cx <= 9; cx += 7) {
      ctx.fillStyle = "#1e1a16";
      ctx.fillRect(cx, -9, 4, 4);
    }
    ctx.fillStyle = "#c94b3c";
    ctx.fillRect(-3.5, 1, 7, 6);
  } else if (loc.type === "sect") {
    // Mountain temple pavilion
    ctx.fillStyle = "#223430";
    ctx.strokeStyle = "#9fd1b8";
    ctx.lineWidth = 1.2;
    ctx.fillRect(-9, -4, 18, 10);
    ctx.strokeRect(-9, -4, 18, 10);
    ctx.beginPath();
    ctx.moveTo(-15, -4);
    ctx.quadraticCurveTo(-6, -11, 0, -17);
    ctx.quadraticCurveTo(6, -11, 15, -4);
    ctx.closePath();
    ctx.fillStyle = "#1c3b36";
    ctx.fill();
    ctx.stroke();
  } else if (loc.type === "port") {
    // Merchant junk with billowing silk sail
    ctx.fillStyle = "#4d3420";
    ctx.strokeStyle = "#e8c47a";
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(-12, 3);
    ctx.lineTo(12, 3);
    ctx.lineTo(8, 8);
    ctx.lineTo(-8, 8);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#f2e4c4";
    ctx.beginPath();
    ctx.moveTo(-1, -15);
    ctx.quadraticCurveTo(10, -8, 1, 2);
    ctx.lineTo(-3, 2);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else if (loc.type === "stronghold") {
    // Outlaw mountain timber-palisade stronghold with raised watchtower & blazing beacon fire
    // Sharpened timber palisade fence
    ctx.fillStyle = "#3d271a";
    ctx.strokeStyle = "#d6a468";
    ctx.lineWidth = 1.0;
    for (let sx = -12; sx <= 10; sx += 4) {
      ctx.beginPath();
      ctx.moveTo(sx, 7);
      ctx.lineTo(sx, -1);
      ctx.lineTo(sx + 1.8, -3.5);
      ctx.lineTo(sx + 3.6, -1);
      ctx.lineTo(sx + 3.6, 7);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    // Raised timber watchtower pavilion behind palisade
    ctx.fillStyle = "#2b1c14";
    ctx.fillRect(-6, -10, 12, 9);
    ctx.strokeRect(-6, -10, 12, 9);
    // Swept timber-tile eaves
    ctx.fillStyle = "#6e2319";
    ctx.beginPath();
    ctx.moveTo(-10, -9);
    ctx.quadraticCurveTo(-4, -14, 0, -17);
    ctx.quadraticCurveTo(4, -14, 10, -9);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    // Warm flickering watchfire beacon glow inside tower
    const firePulse = 0.85 + Math.sin(timeSec * 6.5 + loc.x) * 0.15;
    ctx.fillStyle = `rgba(246, 146, 54, ${firePulse.toFixed(2)})`;
    ctx.beginPath();
    ctx.arc(0, -5, 2.3, 0, Math.PI * 2);
    ctx.fill();
  } else {
    // Song-dynasty riverside wooden ferry pier & stone lantern pavilion (古渡灯亭)
    // Water ripple sheen beneath pier
    ctx.strokeStyle = "rgba(186, 224, 238, 0.55)";
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.ellipse(0, 5.5, 13, 4.2, 0, 0, Math.PI * 2);
    ctx.stroke();
    // Timber jetty planks & pilings
    ctx.fillStyle = "#523823";
    ctx.strokeStyle = "#d8ba84";
    ctx.lineWidth = 0.95;
    ctx.fillRect(-11, 2, 22, 4);
    ctx.strokeRect(-11, 2, 22, 4);
    // Small stone lantern pavilion on pier
    ctx.fillStyle = "#2b3d4a";
    ctx.fillRect(-5, -6, 10, 8);
    ctx.strokeRect(-5, -6, 10, 8);
    // Curved pavilion roof
    ctx.fillStyle = "#1c2d38";
    ctx.beginPath();
    ctx.moveTo(-9, -6);
    ctx.quadraticCurveTo(-3, -10, 0, -13);
    ctx.quadraticCurveTo(3, -10, 9, -6);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    // Warm glowing ferry lantern inside pavilion
    const glow = ctx.createRadialGradient(0, -2, 0.5, 0, -2, 6);
    glow.addColorStop(0, "rgba(255, 224, 136, 0.95)");
    glow.addColorStop(1, "rgba(255, 192, 92, 0)");
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(0, -2, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#fff1bd";
    ctx.beginPath();
    ctx.arc(0, -2, 2.1, 0, Math.PI * 2);
    ctx.fill();
  }

  // Animated swaying silk faction banner
  if (org) {
    const wave = reducedMotion ? 0 : Math.sin(animTime * 3.4 + loc.x * 0.04) * 2.2;
    ctx.strokeStyle = "#e6cfa0";
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(11, 5);
    ctx.lineTo(11, -18);
    ctx.stroke();

    ctx.fillStyle = bannerColor;
    ctx.strokeStyle = "rgba(255, 238, 200, 0.72)";
    ctx.lineWidth = 0.85;
    ctx.beginPath();
    ctx.moveTo(11, -18);
    ctx.quadraticCurveTo(20, -17 + wave * 0.5, 27, -15 + wave);
    ctx.lineTo(25, -6 + wave);
    ctx.quadraticCurveTo(18, -7 + wave * 0.4, 11, -7);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#fff7e8";
    ctx.font =
      org.bannerSymbol.length > 1
        ? 'bold 7.2px "Noto Serif", Georgia, serif'
        : canvasFont("bold", 8.5);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(org.bannerSymbol, 18.5, -11.5 + wave * 0.45);
  }

  ctx.restore();

  // Rising war-front beacon smoke wisps (intensified when at war or critically low order)
  if (isAtWar || loc.order < 45) {
    const smokeCount = isAtWar ? 4 : 2;
    const smokeHeight = isAtWar ? 34 : 24;
    if (isAtWar) {
      // Subtle ember glow at beacon base
      const emberAlpha = reducedMotion ? 0.48 : 0.36 + Math.sin(animTime * 6.2 + loc.x) * 0.16;
      ctx.fillStyle = `rgba(224, 88, 42, ${emberAlpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(-5, -10, 4.2, 0, Math.PI * 2);
      ctx.fill();
    }
    for (let i = 0; i < smokeCount; i += 1) {
      const cyc = reducedMotion
        ? (i + 0.35) / smokeCount
        : (animTime * (isAtWar ? 0.44 : 0.35) + i / smokeCount) % 1;
      const sx =
        (isAtWar ? -5 : 0) +
        (reducedMotion ? (i % 2 === 0 ? -2 : 2) : Math.sin(animTime * 1.6 + i * 2.1) * (isAtWar ? 6 : 4));
      const sy = -11 - cyc * smokeHeight;
      const alpha = Math.sin(cyc * Math.PI) * (isAtWar ? 0.52 : 0.36);
      ctx.fillStyle = isAtWar
        ? `rgba(62, 50, 44, ${alpha.toFixed(3)})`
        : `rgba(92, 82, 74, ${alpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(sx, sy, (isAtWar ? 3.8 : 3) + cyc * (isAtWar ? 7.5 : 6), 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Crisp dark-lacquer nameplate with diplomatic posture styling
  ctx.font = canvasFont(isSelected || isHovered ? "700" : "600", 11.5);
  const textW = ctx.measureText(loc.name).width;
  const hasSelfSeal = posture === "self";
  const pillW = textW + (hasSelfSeal ? 20 : 14);
  const pillH = 19;
  const pillX = -pillW * 0.5;
  const pillY = 12;

  drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 3);
  ctx.fillStyle =
    isSelected || isHovered
      ? "rgba(138, 32, 26, 0.94)"
      : isPlayerHere
      ? "rgba(38, 26, 20, 0.94)"
      : posture === "self"
      ? "rgba(32, 24, 15, 0.90)"
      : posture === "ally"
      ? "rgba(16, 30, 26, 0.88)"
      : posture === "hostile"
      ? "rgba(38, 16, 15, 0.88)"
      : "rgba(18, 15, 13, 0.80)";
  ctx.fill();
  ctx.strokeStyle =
    isSelected || isHovered
      ? "#f2d394"
      : isPlayerHere
      ? "#e06c55"
      : posture === "self"
      ? "#ecc874"
      : posture === "ally"
      ? "#6dbba0"
      : posture === "hostile"
      ? "rgba(226, 92, 78, 0.88)"
      : "rgba(216, 190, 131, 0.52)";
  ctx.lineWidth = isSelected || isHovered ? 1.25 : posture !== "neutral" ? 1.05 : 0.85;
  ctx.stroke();

  // Left-edge vermilion-gold square seal motif for own territory (左缘朱金方印纹)
  if (hasSelfSeal) {
    ctx.fillStyle = "#b8312a";
    ctx.fillRect(pillX + 3, pillY + 4, 6, pillH - 8);
    ctx.strokeStyle = "#f2d38a";
    ctx.lineWidth = 0.8;
    ctx.strokeRect(pillX + 3, pillY + 4, 6, pillH - 8);
  } else if (posture === "ally") {
    // Subtle jade dot accent at left inner edge
    ctx.fillStyle = "#76c9ac";
    ctx.beginPath();
    ctx.arc(pillX + 5, pillY + pillH * 0.5, 2, 0, Math.PI * 2);
    ctx.fill();
  }

  // Top-right crossed-blades micro-emblem for hostile territory (右上交兵微纹)
  if (posture === "hostile") {
    const ex = pillX + pillW - 1;
    const ey = pillY + 1;
    ctx.fillStyle = "rgba(156, 32, 26, 0.96)";
    ctx.strokeStyle = "#f2b898";
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.arc(ex, ey, 5.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.strokeStyle = "#fff1dc";
    ctx.lineWidth = 1.05;
    ctx.beginPath();
    ctx.moveTo(ex - 2.4, ey - 2.4);
    ctx.lineTo(ex + 2.4, ey + 2.4);
    ctx.moveTo(ex + 2.4, ey - 2.4);
    ctx.lineTo(ex - 2.4, ey + 2.4);
    ctx.stroke();
  }

  ctx.fillStyle = "#f7eedc";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(loc.name, hasSelfSeal ? 3.5 : 0, pillY + pillH * 0.52);

  ctx.restore();
}

function drawPreviewRouteEtaBadge(
  ctx: CanvasRenderingContext2D,
  state: WorldState,
  nodes: readonly string[],
  badge: PreviewRouteBadge,
  nodeBoxes: ReadonlyArray<{ x0: number; x1: number; y0: number; y1: number }>
): void {
  if (nodes.length < 2 || !badge.label.trim()) return;

  // Sample curved preview polyline to find exact geometric arc-length midpoint
  const sampled: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < nodes.length - 1; i++) {
    const a = state.locations[nodes[i]!];
    const b = state.locations[nodes[i + 1]!];
    if (!a || !b) continue;
    const cp = curvedControlPoint(a.x, a.y, b.x, b.y, hashId(`${a.id}_${b.id}`), 0.08);
    const steps = 6;
    for (let s = 0; s <= steps; s++) {
      if (i > 0 && s === 0) continue;
      const u = s / steps;
      const inv = 1 - u;
      sampled.push({
        x: inv * inv * a.x + 2 * inv * u * cp.cx + u * u * b.x,
        y: inv * inv * a.y + 2 * inv * u * cp.cy + u * u * b.y,
      });
    }
  }
  if (sampled.length < 2) return;

  let totalLen = 0;
  const cumLens: number[] = [0];
  for (let i = 1; i < sampled.length; i++) {
    const prev = sampled[i - 1]!;
    const cur = sampled[i]!;
    totalLen += Math.hypot(cur.x - prev.x, cur.y - prev.y);
    cumLens.push(totalLen);
  }
  const targetLen = totalLen * 0.5;
  let midX = sampled[0]!.x;
  let midY = sampled[0]!.y;
  for (let i = 1; i < sampled.length; i++) {
    if (cumLens[i]! >= targetLen) {
      const segLen = Math.max(0.001, cumLens[i]! - cumLens[i - 1]!);
      const frac = (targetLen - cumLens[i - 1]!) / segLen;
      midX = sampled[i - 1]!.x + (sampled[i]!.x - sampled[i - 1]!.x) * frac;
      midY = sampled[i - 1]!.y + (sampled[i]!.y - sampled[i - 1]!.y) * frac;
      break;
    }
  }

  ctx.save();
  ctx.font = canvasFont("700", 11);
  const labelText = badge.label.trim();
  const textW = ctx.measureText(labelText).width;
  const badgeW = Math.max(60, Math.ceil(textW) + 22);
  const badgeH = 22;
  const halfW = badgeW * 0.5;
  const halfH = badgeH * 0.5;

  // Auto-avoid location nameplate bounding boxes (±24px candidates)
  const CANDIDATE_OFFSETS: ReadonlyArray<readonly [number, number]> = [
    [0, -14],
    [0, 16],
    [0, -24],
    [0, 24],
    [24, -18],
    [-24, -18],
    [24, 18],
    [-24, 18],
    [0, -36],
    [0, 36],
    [36, 0],
    [-36, 0],
  ];
  let bestX = midX;
  let bestY = midY - 14;
  let bestOverlap = Number.POSITIVE_INFINITY;
  for (const [ox, oy] of CANDIDATE_OFFSETS) {
    const tx = Math.max(halfW + 8, Math.min(state.mapWidth - halfW - 8, midX + ox));
    const ty = Math.max(halfH + 8, Math.min(state.mapHeight - halfH - 8, midY + oy));
    let overlap = 0;
    for (const b of nodeBoxes) {
      const ix = Math.min(tx + halfW + 4, b.x1) - Math.max(tx - halfW - 4, b.x0);
      const iy = Math.min(ty + halfH + 4, b.y1) - Math.max(ty - halfH - 4, b.y0);
      if (ix > 0 && iy > 0) overlap += ix * iy;
    }
    if (overlap < bestOverlap) {
      bestOverlap = overlap;
      bestX = tx;
      bestY = ty;
    }
    if (overlap === 0) break;
  }

  const toneColor = ROUTE_TONE_COLOR[badge.tone];

  // Delicate pointer stem when nudged away from the route line
  if (Math.hypot(bestX - midX, bestY - midY) > 10) {
    ctx.strokeStyle = hexWithAlpha(toneColor, 0.72);
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(midX, midY);
    ctx.lineTo(bestX, bestY);
    ctx.stroke();

    ctx.fillStyle = toneColor;
    ctx.beginPath();
    ctx.arc(midX, midY, 2.6, 0, Math.PI * 2);
    ctx.fill();
  }

  // Song black-lacquer gold-trimmed rounded waist-plaque (宋式黑漆描金圆角腰牌)
  const bx = bestX - halfW;
  const by = bestY - halfH;
  ctx.shadowColor = "rgba(0, 0, 0, 0.62)";
  ctx.shadowBlur = 8;
  ctx.shadowOffsetY = 2;
  drawRoundedRect(ctx, bx, by, badgeW, badgeH, 6);
  ctx.fillStyle = "rgba(16, 13, 10, 0.94)";
  ctx.fill();
  ctx.shadowColor = "transparent";

  ctx.strokeStyle = "#e8c87e";
  ctx.lineWidth = 1.25;
  ctx.stroke();

  // Inner tone hairline & diamond jewel dot
  drawRoundedRect(ctx, bx + 2, by + 2, badgeW - 4, badgeH - 4, 4.5);
  ctx.strokeStyle = hexWithAlpha(toneColor, 0.55);
  ctx.lineWidth = 0.75;
  ctx.stroke();

  const dotX = bx + 9;
  const dotY = bestY;
  ctx.fillStyle = toneColor;
  ctx.beginPath();
  ctx.moveTo(dotX, dotY - 3);
  ctx.lineTo(dotX + 3, dotY);
  ctx.lineTo(dotX, dotY + 3);
  ctx.lineTo(dotX - 3, dotY);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = "#fbf2de";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(labelText, bestX + 4, bestY + 0.5, badgeW - 18);
  ctx.restore();
}

function drawSquadMarker(
  ctx: CanvasRenderingContext2D,
  state: WorldState,
  sq: Squad,
  isPlayer: boolean,
  timeSec: number
): void {
  const leader = state.characters[sq.ownerCharId];
  const orgColor = sq.orgId ? state.organizations[sq.orgId]?.color : undefined;

  // Marching brush path for active moving squad — curved along road arcs!
  if (sq.path.length >= 2 && sq.edgeIndex < sq.path.length - 1) {
    const rawPts: Array<{ x: number; y: number }> = [{ x: sq.pos.x, y: sq.pos.y }];
    for (let i = sq.edgeIndex + 1; i < sq.path.length; i++) {
      const nextLocId = sq.path[i];
      const loc = nextLocId ? state.locations[nextLocId] : undefined;
      if (loc) rawPts.push({ x: loc.x, y: loc.y });
    }
    const pts: Array<{ x: number; y: number }> = [];
    for (let i = 0; i < rawPts.length - 1; i++) {
      const p0 = rawPts[i]!;
      const p1 = rawPts[i + 1]!;
      const cp = curvedControlPoint(p0.x, p0.y, p1.x, p1.y, (i % 2 === 0 ? 1 : -1) * 14);
      const steps = 6;
      for (let s = 0; s < steps; s++) {
        const u = s / steps;
        const inv = 1 - u;
        pts.push({
          x: inv * inv * p0.x + 2 * inv * u * cp.cx + u * u * p1.x,
          y: inv * inv * p0.y + 2 * inv * u * cp.cy + u * u * p1.y,
        });
      }
    }
    if (rawPts.length > 0) pts.push(rawPts[rawPts.length - 1]!);
    if (pts.length >= 2) {
      drawFeiBaiStroke(
        ctx,
        pts,
        isPlayer ? "#e04838" : orgColor ?? "#c8a45c",
        isPlayer ? 4.4 : 2.6,
        isPlayer ? 0.92 : 0.58
      );
    }
  }

  ctx.save();
  ctx.translate(sq.pos.x, sq.pos.y);

  if (isPlayer) {
    const bob = Math.sin(timeSec * 3.4) * 2.2;
    const pulse = 1 + Math.sin(timeSec * 4.2) * 0.08;
    const r = 16;

    // Expanding crimson-gold pulse ring
    ctx.strokeStyle = "rgba(240, 196, 108, 0.65)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, -18 + bob, (r + 5) * pulse, 0, Math.PI * 2);
    ctx.stroke();

    // Pointer tail
    ctx.fillStyle = "#9c261f";
    ctx.beginPath();
    ctx.moveTo(-5, -4 + bob);
    ctx.lineTo(5, -4 + bob);
    ctx.lineTo(0, 4 + bob);
    ctx.closePath();
    ctx.fill();

    // Circular framed real painted portrait medallion!
    ctx.save();
    ctx.beginPath();
    ctx.arc(0, -18 + bob, r, 0, Math.PI * 2);
    ctx.closePath();
    ctx.fillStyle = "#1c1814";
    ctx.fill();
    ctx.clip();

    const portraitImg = leader ? getPortraitArtImage(leader) : null;
    if (portraitImg) {
      ctx.drawImage(portraitImg, -r, -18 + bob - r, r * 2, r * 2);
    } else {
      const seal = leader
        ? formatSurnameSeal(leader.name, { explicitSurname: leader.surname })
        : null;
      const fallbackText = seal?.text || t("map:canvas.commanderGlyph");
      const charCount = Math.max(1, Array.from(fallbackText).length);
      ctx.fillStyle = "#b8312a";
      ctx.fillRect(-r, -18 + bob - r, r * 2, r * 2);
      ctx.fillStyle = "#fff5e4";
      ctx.font = seal?.isAscii
        ? `700 ${charCount >= 2 ? 10 : 12}px "Cinzel", "Noto Serif", serif`
        : canvasFont("bold", charCount >= 3 ? 8 : charCount === 2 ? 10 : 13);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(fallbackText, 0, -18 + bob);
    }
    ctx.restore();

    // Vermilion & gold double rim
    ctx.strokeStyle = "#f2cf84";
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(0, -18 + bob, r, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = "#a8241d";
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(0, -18 + bob, r + 2, 0, Math.PI * 2);
    ctx.stroke();
  } else {
    const tokenColor = orgColor ?? "#c8a45c";
    ctx.fillStyle = "rgba(20, 17, 14, 0.9)";
    ctx.strokeStyle = tokenColor;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, 0, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    const glyph =
      sq.kind === "caravan"
        ? t("map:canvas.squadGlyph.caravan")
        : sq.kind === "army"
        ? t("map:canvas.squadGlyph.army")
        : sq.kind === "assassin"
        ? t("map:canvas.squadGlyph.assassin")
        : t("map:canvas.squadGlyph.martial");
    ctx.fillStyle = "#f7ead0";
    ctx.font = canvasFont("bold", 10);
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
  const tint = SEASON_TINT[season];
  const vp = options.viewport;

  ctx.save();
  // Deep antique obsidian-parchment surround outside map bounds
  ctx.fillStyle = "#1a1714";
  ctx.fillRect(0, 0, canvasWidth, canvasHeight);

  ctx.save();
  ctx.translate(vp.panX, vp.panY);
  ctx.scale(vp.zoom, vp.zoom);

  // 1. Painted Northern Song 《千里江山图》 Kyushu cartographic painting
  const mapImg = getSceneArt("kyushu_map");
  if (mapImg) {
    // Draw slightly oversized bleed so slight pans stay lush
    ctx.drawImage(mapImg, -60, -40, state.mapWidth + 120, state.mapHeight + 80);
  } else {
    const fallbackGrad = ctx.createLinearGradient(0, 0, state.mapWidth, state.mapHeight);
    fallbackGrad.addColorStop(0, "#d7c39c");
    fallbackGrad.addColorStop(0.5, "#c5b592");
    fallbackGrad.addColorStop(1, "#9eb3a8");
    ctx.fillStyle = fallbackGrad;
    ctx.fillRect(-60, -40, state.mapWidth + 120, state.mapHeight + 80);
  }

  // Seasonal atmospheric lighting glaze & cached regional climate mineral glaze
  const reducedMotion = Boolean(options.reducedMotion);
  ctx.fillStyle = hexWithAlpha(tint.color, tint.alpha);
  ctx.fillRect(-60, -40, state.mapWidth + 120, state.mapHeight + 80);
  drawSeasonalRegionalGlaze(ctx, state, season, options.timeSec, reducedMotion);

  const locs = Object.values(state.locations);
  const regionGroups = new Map<string, Location[]>();
  for (const l of locs) {
    const arr = regionGroups.get(l.regionId) ?? [];
    arr.push(l);
    regionGroups.set(l.regionId, arr);
  }

  // 2. Subtle classical calligraphic region titles etched over terrain.
  //    QA-031: the watermark is nudged (+26~34px) away from any city node / nameplate box
  //    (e.g. loc_hanguguan / loc_luodu) so region titles never collide with city labels.
  ctx.save();
  ctx.font = canvasFont("600", 11.5);
  const nodeBoxes = locs.map((l) => {
    const halfW = Math.max(18, ctx.measureText(l.name).width * 0.5 + 9);
    return { x0: l.x - halfW, x1: l.x + halfW, y0: l.y - 24, y1: l.y + 34 };
  });
  ctx.restore();
  const WATERMARK_OFFSETS: ReadonlyArray<readonly [number, number]> = [
    [0, -18],
    [0, -50],
    [0, 16],
    [30, -48],
    [-30, -48],
    [34, 14],
    [-34, 14],
    [0, -78],
    [0, 46],
  ];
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
    ctx.font = canvasFont("700", 32);
    const wmHalfW = ctx.measureText(reg.name).width * 0.5 + 4;
    const wmHalfH = 19;
    let wx = cx;
    let wy = cy - 18;
    let bestOverlap = Number.POSITIVE_INFINITY;
    for (const [ox, oy] of WATERMARK_OFFSETS) {
      const tx = cx + ox;
      const ty = cy + oy;
      let overlap = 0;
      for (const b of nodeBoxes) {
        const ix = Math.min(tx + wmHalfW, b.x1) - Math.max(tx - wmHalfW, b.x0);
        const iy = Math.min(ty + wmHalfH, b.y1) - Math.max(ty - wmHalfH, b.y0);
        if (ix > 0 && iy > 0) overlap += ix * iy;
      }
      if (overlap < bestOverlap) {
        bestOverlap = overlap;
        wx = tx;
        wy = ty;
      }
      if (overlap === 0) break;
    }
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.strokeStyle = "rgba(245, 236, 218, 0.55)";
    ctx.lineWidth = 4;
    ctx.strokeText(reg.name, wx, wy);
    ctx.fillStyle = hexWithAlpha(INK_TONES.jiao, 0.48);
    ctx.fillText(reg.name, wx, wy);
    ctx.restore();
  }

  // 3. Off-road martial & stealth trails (curved ochre-gold dashed ink trails)
  if (options.showTrails !== false) {
    ctx.save();
    ctx.setLineDash([5, 6]);
    ctx.lineWidth = 1.8;
    for (const trail of state.trails) {
      const a = state.locations[trail.from];
      const b = state.locations[trail.to];
      if (!a || !b) continue;
      const cp = curvedControlPoint(a.x, a.y, b.x, b.y, hashId(trail.id), 0.14);
      ctx.strokeStyle = "rgba(232, 188, 108, 0.62)";
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.quadraticCurveTo(cp.cx, cp.cy, b.x, b.y);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 4. Curved calligraphic imperial roads & winter ice crossings
  for (const road of state.roads) {
    const a = state.locations[road.from];
    const b = state.locations[road.to];
    if (!a || !b) continue;
    const cp = curvedControlPoint(a.x, a.y, b.x, b.y, hashId(road.id), 0.08);

    if (road.winterIceOnly) {
      const iceActive = season === "winter";
      ctx.save();
      ctx.setLineDash(iceActive ? [8, 5] : [3, 7]);
      ctx.lineWidth = iceActive ? 3.5 : 1.6;
      ctx.strokeStyle = iceActive
        ? "#8ae0ff"
        : "rgba(240, 232, 214, 0.42)";
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.quadraticCurveTo(cp.cx, cp.cy, b.x, b.y);
      ctx.stroke();

      const mx = (a.x + b.x) * 0.25 + cp.cx * 0.5;
      const my = (a.y + b.y) * 0.25 + cp.cy * 0.5;
      ctx.setLineDash([]);
      ctx.fillStyle = iceActive ? "rgba(28, 78, 112, 0.92)" : "rgba(28, 22, 18, 0.82)";
      ctx.strokeStyle = iceActive ? "#9ee8ff" : "#c85a4a";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(mx, my, 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = iceActive ? "#eefaff" : "#f2a090";
      ctx.font = canvasFont("bold", 10);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(
        iceActive ? t("map:canvas.iceOpenGlyph") : t("map:canvas.iceClosedGlyph"),
        mx,
        my + 0.5
      );
      ctx.restore();
      continue;
    }

    ctx.save();
    ctx.lineCap = "round";
    // Warm sunlit halo underneath ink road for clarity over dark mountains
    ctx.strokeStyle = "rgba(247, 238, 216, 0.46)";
    ctx.lineWidth = road.terrain === "plain" ? 4.6 : 3.8;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.quadraticCurveTo(cp.cx, cp.cy, b.x, b.y);
    ctx.stroke();

    ctx.strokeStyle =
      road.terrain === "river"
        ? "rgba(42, 92, 128, 0.78)"
        : "rgba(38, 28, 20, 0.76)";
    ctx.lineWidth = road.terrain === "plain" ? 2.2 : 1.7;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.quadraticCurveTo(cp.cx, cp.cy, b.x, b.y);
    ctx.stroke();
    ctx.restore();
  }

  // 4b. Pre-Travel Route Preview Arc (hover or selected destination)
  if (options.previewPath && options.previewPath.nodes.length >= 2) {
    const pNodes = options.previewPath.nodes;
    const toneColor = ROUTE_TONE_COLOR[options.previewPath.tone];
    ctx.save();
    ctx.strokeStyle = hexWithAlpha(toneColor, 0.88);
    ctx.lineWidth = 3.2;
    ctx.lineCap = "round";
    ctx.setLineDash([8, 6]);
    ctx.lineDashOffset = reducedMotion ? 0 : -options.timeSec * 28;
    for (let i = 0; i < pNodes.length - 1; i++) {
      const a = state.locations[pNodes[i]!];
      const b = state.locations[pNodes[i + 1]!];
      if (!a || !b) continue;
      const cp = curvedControlPoint(a.x, a.y, b.x, b.y, hashId(`${a.id}_${b.id}`), 0.08);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.quadraticCurveTo(cp.cx, cp.cy, b.x, b.y);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 5. Locations & Faction Banners
  const player = state.characters[state.playerCharId];
  const sortedLocs = locs.slice().sort((a, b) => a.y - b.y);
  for (const loc of sortedLocs) {
    const org = loc.ownerOrgId ? state.organizations[loc.ownerOrgId] : undefined;
    const reg = state.regions[loc.regionId];
    const posture = options.locationPostureMap?.[loc.id] ?? "neutral";
    const isAtWar = Boolean(options.atWarLocationIds?.has(loc.id));
    drawLocationMarker(
      ctx,
      loc,
      org,
      reg,
      player?.locationId === loc.id,
      options.hoveredLocationId === loc.id,
      options.selectedLocationId === loc.id,
      options.timeSec,
      posture,
      isAtWar,
      reducedMotion
    );
    if (options.missionTargetLocationId && options.missionTargetLocationId === loc.id) {
      const pulse = reducedMotion ? 0.5 : 0.5 + 0.5 * Math.sin(options.timeSec * 3.8);
      ctx.save();
      ctx.beginPath();
      ctx.arc(loc.x, loc.y, 24 + pulse * 8, 0, Math.PI * 2);
      ctx.strokeStyle = hexWithAlpha("#e64b3b", 0.52 + pulse * 0.38);
      ctx.lineWidth = 2.6;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(loc.x, loc.y, 17 + pulse * 4, 0, Math.PI * 2);
      ctx.strokeStyle = hexWithAlpha("#f2cf84", 0.72);
      ctx.lineWidth = 1.6;
      ctx.stroke();

      // Floating vermilion mission seal diamond above the location
      const sealY = loc.y - 34 - pulse * 4;
      ctx.fillStyle = "#b8312a";
      ctx.strokeStyle = "#f2cf84";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(loc.x, sealY - 9);
      ctx.lineTo(loc.x + 9, sealY);
      ctx.lineTo(loc.x, sealY + 9);
      ctx.lineTo(loc.x - 9, sealY);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
  }

  // 5b. Native Canvas Preview Route ETA Waist-Plaque (drawn above markers, avoiding nodeBoxes)
  if (
    options.previewPath &&
    options.previewPath.nodes.length >= 2 &&
    options.previewRouteBadge
  ) {
    drawPreviewRouteEtaBadge(
      ctx,
      state,
      options.previewPath.nodes,
      options.previewRouteBadge,
      nodeBoxes
    );
  }

  // 6. Active Squads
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

  // 7. Drifting screen-space ink mist & seasonal weather particles (110 two-layer depth snow/weather)
  drawInkCloudLayer(ctx, canvasWidth, canvasHeight, options.timeSec, season, reducedMotion);
  updateAndDrawWeatherParticles(
    ctx,
    options.particles,
    canvasWidth,
    canvasHeight,
    season,
    options.dtSec,
    options.timeSec,
    reducedMotion
  );
  if (
    options.particles.length > 0 &&
    options.particles.length < DEFAULT_WORLD_MAP_PARTICLE_COUNT
  ) {
    const extra = getSupplementalMapParticles(
      DEFAULT_WORLD_MAP_PARTICLE_COUNT - options.particles.length,
      canvasWidth,
      canvasHeight
    );
    updateAndDrawWeatherParticles(
      ctx,
      extra,
      canvasWidth,
      canvasHeight,
      season,
      options.dtSec,
      options.timeSec,
      reducedMotion
    );
  }

  // Cinematic soft edge vignette framing the scroll
  const vignette = ctx.createRadialGradient(
    canvasWidth * 0.5,
    canvasHeight * 0.5,
    Math.min(canvasWidth, canvasHeight) * 0.36,
    canvasWidth * 0.5,
    canvasHeight * 0.5,
    Math.max(canvasWidth, canvasHeight) * 0.72
  );
  vignette.addColorStop(0, "rgba(0,0,0,0)");
  vignette.addColorStop(1, tint.vignette);
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, canvasWidth, canvasHeight);

  // Subtle golden hairline scroll trim
  ctx.strokeStyle = hexWithAlpha(MINERAL_PIGMENTS.nijin, pal.snowOpacity > 0 ? 0.35 : 0.25);
  ctx.lineWidth = 1;
  ctx.strokeRect(10, 10, canvasWidth - 20, canvasHeight - 20);

  if (options.ripples) {
    updateAndDrawInkTouchRipples(ctx, options.ripples, options.dtSec, reducedMotion);
  }

  ctx.restore();
}

export function hitTestWorldMap(
  state: WorldState,
  vp: MapViewport,
  screenX: number,
  screenY: number,
  isCoarseTouch = false
): MapHitResult {
  const world = screenToWorld(screenX, screenY, vp);

  const squadRadius = isCoarseTouch
    ? Math.max(18, 32 / Math.max(0.25, vp.zoom))
    : 18 / Math.max(0.5, vp.zoom);
  for (const sq of Object.values(state.squads)) {
    if (sq.path.length < 2) continue;
    const d = Math.hypot(world.x - sq.pos.x, world.y - sq.pos.y);
    if (d <= squadRadius) {
      return { kind: "squad", squadId: sq.id, x: sq.pos.x, y: sq.pos.y };
    }
  }

  let bestLoc: Location | null = null;
  let bestDist = Infinity;
  const hitRadius = isCoarseTouch
    ? Math.max(28, 42 / Math.max(0.25, vp.zoom))
    : 28 / Math.max(0.5, vp.zoom);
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
