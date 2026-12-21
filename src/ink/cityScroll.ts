// Immersive painted Song-dynasty 2D panoramic city/sect scroll renderer.
// Displays real mineral-pigment panoramic city/sect/port/stronghold artwork with
// animated dusk lantern glow, drifting seasonal weather, and floating gold-and-lacquer
// interactive architectural plaques.

import { t } from "../i18n/core";
import type { Location, LocationType, Season } from "../sim/types";
import { getSceneArt, resolveCityArtKey } from "./artAssets";
import { canvasFont } from "./canvasFonts";
import { hexWithAlpha, MINERAL_PIGMENTS } from "./palette";
import {
  drawInkCloudLayer,
  updateAndDrawInkTouchRipples,
  updateAndDrawWeatherParticles,
  type InkTouchRipple,
  type WeatherParticle,
} from "./paperShader";

export type CityHotspotId = "gov" | "tavern" | "market" | "dojo" | "blacksmith" | "home";

export interface CityHotspot {
  id: CityHotspotId;
  label: string;
  subtitle: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export const SCROLL_VIRTUAL_WIDTH = 1560;
export const SCROLL_VIRTUAL_HEIGHT = 460;

export function getCityHotspots(locationType: LocationType): CityHotspot[] {
  const govLabel =
    locationType === "sect"
      ? t("map:cityHotspots.govSect")
      : locationType === "stronghold" || locationType === "port"
      ? t("map:cityHotspots.govStronghold")
      : t("map:cityHotspots.govCity");
  const dojoLabel =
    locationType === "sect" ? t("map:cityHotspots.dojoSect") : t("map:cityHotspots.dojoCity");
  const homeLabel =
    locationType === "sect" ? t("map:cityHotspots.homeSect") : t("map:cityHotspots.homeCity");

  return [
    {
      id: "gov",
      label: govLabel,
      subtitle: t("map:cityHotspots.govSubtitle"),
      x: 110,
      y: 135,
      width: 210,
      height: 195,
    },
    {
      id: "tavern",
      label: t("map:cityHotspots.tavern"),
      subtitle: t("map:cityHotspots.tavernSubtitle"),
      x: 360,
      y: 175,
      width: 190,
      height: 175,
    },
    {
      id: "market",
      label: t("map:cityHotspots.market"),
      subtitle: t("map:cityHotspots.marketSubtitle"),
      x: 600,
      y: 200,
      width: 205,
      height: 155,
    },
    {
      id: "dojo",
      label: dojoLabel,
      subtitle: t("map:cityHotspots.dojoSubtitle"),
      x: 855,
      y: 155,
      width: 195,
      height: 185,
    },
    {
      id: "blacksmith",
      label: t("map:cityHotspots.blacksmith"),
      subtitle: t("map:cityHotspots.blacksmithSubtitle"),
      x: 1095,
      y: 195,
      width: 175,
      height: 155,
    },
    {
      id: "home",
      label: homeLabel,
      subtitle: t("map:cityHotspots.homeSubtitle"),
      x: 1310,
      y: 155,
      width: 180,
      height: 175,
    },
  ];
}

export interface CityHotspotBadge {
  text: string;
  tone: "jade" | "gold" | "crimson";
}

export interface CityScrollRenderOptions {
  scrollX: number;
  hoveredHotspot: CityHotspotId | null;
  selectedHotspot: CityHotspotId | null;
  isDusk: boolean;
  season: Season;
  timeSec: number;
  dtSec: number;
  particles: WeatherParticle[];
  ripples?: InkTouchRipple[];
  reducedMotion?: boolean;
  hotspotBadges?: Partial<Record<CityHotspotId, CityHotspotBadge>>;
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

// ---------------------------------------------------------------------------
// Deterministic plaque layout (QA-031): shared by renderCityScroll AND
// hitTestCityHotspot so the clickable plaque box is EXACTLY the painted box.
// Text width is estimated from glyph classes (no canvas context required), the
// plaque is capped at PLAQUE_MAX_W, and long (e.g. English) labels are scaled
// down to PLAQUE_MIN_LABEL_PX and abbreviated so neighbouring plaques never collide.
// ---------------------------------------------------------------------------

export const PLAQUE_MAX_W = 206;
export const PLAQUE_MIN_W = 114;
export const PLAQUE_TEXT_MAX_W = 186;
export const PLAQUE_H = 44;
export const PLAQUE_FLOAT_AMPLITUDE = 3;
const PLAQUE_LABEL_PX = 15;
export const PLAQUE_MIN_LABEL_PX = 12.5;
const PLAQUE_SUB_PX = 10.5;
const PLAQUE_MIN_SUB_PX = 9.5;
const PLAQUE_PADDING_X = 28;
const PLAQUE_TOP_OFFSET = 8;
const ELLIPSIS = "\u2026";

function glyphEm(ch: string): number {
  const code = ch.codePointAt(0) ?? 0;
  // CJK ideographs, kana, full-width forms and CJK punctuation are ~1em wide.
  if (
    (code >= 0x2e80 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xff00 && code <= 0xffef) ||
    (code >= 0x20000 && code <= 0x2fa1f)
  ) {
    return 1;
  }
  if (ch === " ") return 0.28;
  if (ch === "\u2026") return 0.9;
  if (/[ilj.,:;'!|]/.test(ch)) return 0.3;
  if (/[\-()\[\]/]/.test(ch)) return 0.36;
  if (/[mwMW]/.test(ch)) return 0.86;
  if (/[A-Z]/.test(ch)) return 0.7;
  if (/[0-9]/.test(ch)) return 0.56;
  if (/[a-z]/.test(ch)) return 0.55;
  return 0.62;
}

/** Deterministic, context-free text width estimate for a bold serif plaque font. */
export function estimatePlaqueTextWidth(text: string, sizePx: number): number {
  let em = 0;
  for (const ch of text) em += glyphEm(ch);
  return Math.ceil(em * sizePx * 1.04);
}

function fitPlaqueText(
  text: string,
  basePx: number,
  minPx: number,
  maxW: number
): { text: string; sizePx: number; width: number } {
  let sizePx = basePx;
  let width = estimatePlaqueTextWidth(text, sizePx);
  if (width > maxW) {
    sizePx = Math.max(minPx, Math.floor(((basePx * maxW) / width) * 10) / 10);
    width = estimatePlaqueTextWidth(text, sizePx);
  }
  if (width <= maxW) return { text, sizePx, width };
  const chars = Array.from(text);
  while (chars.length > 1) {
    chars.pop();
    const candidate = `${chars.join("").trimEnd()}${ELLIPSIS}`;
    const w = estimatePlaqueTextWidth(candidate, sizePx);
    if (w <= maxW) return { text: candidate, sizePx, width: w };
  }
  return { text: ELLIPSIS, sizePx, width: estimatePlaqueTextWidth(ELLIPSIS, sizePx) };
}

export interface CityPlaqueLayout {
  /** Plaque horizontal center in virtual scroll coordinates. */
  cx: number;
  /** Plaque left edge in virtual scroll coordinates. */
  px: number;
  /** Plaque top edge (before the ±PLAQUE_FLOAT_AMPLITUDE idle float). */
  py: number;
  plaqueW: number;
  plaqueH: number;
  labelText: string;
  labelPx: number;
  subtitleText: string;
  subtitlePx: number;
}

export function computeCityPlaqueLayout(spot: CityHotspot): CityPlaqueLayout {
  const label = fitPlaqueText(spot.label, PLAQUE_LABEL_PX, PLAQUE_MIN_LABEL_PX, PLAQUE_TEXT_MAX_W);
  const sub = fitPlaqueText(spot.subtitle, PLAQUE_SUB_PX, PLAQUE_MIN_SUB_PX, PLAQUE_TEXT_MAX_W);
  const plaqueW = Math.min(
    PLAQUE_MAX_W,
    Math.max(PLAQUE_MIN_W, Math.ceil(Math.max(label.width, sub.width)) + PLAQUE_PADDING_X)
  );
  const cx = spot.x + spot.width * 0.5;
  return {
    cx,
    px: cx - plaqueW * 0.5,
    py: spot.y + PLAQUE_TOP_OFFSET,
    plaqueW,
    plaqueH: PLAQUE_H,
    labelText: label.text,
    labelPx: label.sizePx,
    subtitleText: sub.text,
    subtitlePx: sub.sizePx,
  };
}

function drawFloatingArchitecturalPlaque(
  ctx: CanvasRenderingContext2D,
  spot: CityHotspot,
  isDusk: boolean,
  isHovered: boolean,
  isSelected: boolean,
  timeSec: number,
  reducedMotion = false,
  badge?: CityHotspotBadge
): void {
  const layout = computeCityPlaqueLayout(spot);
  const cx = layout.cx;
  const anchorY = spot.y + spot.height * 0.62;
  const floatOffset = reducedMotion
    ? 0
    : Math.sin(timeSec * 2.1 + spot.x * 0.015) * PLAQUE_FLOAT_AMPLITUDE;
  ctx.save();
  const plaqueW = layout.plaqueW;
  const plaqueH = layout.plaqueH;
  const px = layout.px;
  const py = layout.py + floatOffset;
  const textMaxW = plaqueW - 16;

  // Warm ambient lantern glow pool on the painted building below
  if (isHovered || isSelected || isDusk) {
    const glowR = isSelected || isHovered ? 72 : 44;
    const glow = ctx.createRadialGradient(cx, anchorY, 4, cx, anchorY, glowR);
    glow.addColorStop(
      0,
      isSelected
        ? "rgba(238, 178, 72, 0.45)"
        : isHovered
        ? "rgba(246, 210, 128, 0.35)"
        : "rgba(245, 168, 66, 0.22)"
    );
    glow.addColorStop(1, "rgba(245, 168, 66, 0)");
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(cx, anchorY, glowR, 0, Math.PI * 2);
    ctx.fill();
  }

  // Delicate golden pointer line from plaque to building
  ctx.strokeStyle = isSelected || isHovered ? "#f2cf84" : "rgba(232, 206, 152, 0.55)";
  ctx.lineWidth = isSelected || isHovered ? 1.8 : 1.1;
  ctx.beginPath();
  ctx.moveTo(cx, py + plaqueH);
  ctx.lineTo(cx, anchorY - 5);
  ctx.stroke();

  // Anchor diamond jewel
  ctx.fillStyle = isSelected ? "#e04838" : "#f2cf84";
  ctx.beginPath();
  ctx.arc(cx, anchorY, isSelected || isHovered ? 5.5 : 3.8, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "rgba(18, 14, 10, 0.9)";
  ctx.lineWidth = 1.2;
  ctx.stroke();

  // Carved obsidian-lacquer plaque card
  ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
  ctx.shadowBlur = 12;
  ctx.shadowOffsetY = 4;
  drawRoundedRect(ctx, px, py, plaqueW, plaqueH, 4);
  ctx.fillStyle = isSelected
    ? "rgba(148, 32, 26, 0.94)"
    : isHovered
    ? "rgba(44, 34, 24, 0.94)"
    : "rgba(18, 15, 13, 0.84)";
  ctx.fill();
  ctx.shadowColor = "transparent";

  // Double gold border
  ctx.strokeStyle = isSelected || isHovered ? "#f5d792" : "rgba(216, 190, 131, 0.65)";
  ctx.lineWidth = isSelected || isHovered ? 1.6 : 1.1;
  ctx.stroke();

  // Primary plaque title
  ctx.fillStyle = "#fbf3e3";
  ctx.font = canvasFont("700", layout.labelPx);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(layout.labelText, cx, py + 17, textMaxW);

  // Subtle subtitle inside plaque
  ctx.fillStyle = isSelected ? "rgba(255, 232, 198, 0.92)" : "rgba(220, 198, 158, 0.78)";
  ctx.font = canvasFont("500", layout.subtitlePx);
  ctx.fillText(layout.subtitleText, cx, py + 34, textMaxW);

  // Floating Song lacquer status hanging tag at top-right corner of plaque
  if (badge && badge.text.trim().length > 0) {
    const tagText = badge.text.trim();
    const tagFontPx = 9.5;
    ctx.font = canvasFont("700", tagFontPx);
    const estW = estimatePlaqueTextWidth(tagText, tagFontPx);
    const measuredW = typeof ctx.measureText === "function" ? ctx.measureText(tagText).width : estW;
    const tagW = Math.min(82, Math.max(32, Math.ceil(Math.min(measuredW, estW * 1.15)) + 12));
    const tagH = 17;
    const tagBob = reducedMotion ? 0 : Math.sin(timeSec * 2.6 + spot.x * 0.02 + 0.8) * 1.2;
    const tagX = px + plaqueW - tagW * 0.72;
    const tagY = py - 10 + tagBob;

    const tagFill =
      badge.tone === "jade"
        ? "rgba(24, 92, 72, 0.95)"
        : badge.tone === "crimson"
        ? "rgba(154, 34, 26, 0.95)"
        : "rgba(136, 94, 24, 0.95)";
    const tagBorder =
      badge.tone === "jade"
        ? "#84dcb8"
        : badge.tone === "crimson"
        ? "#f6b898"
        : "#f6d88a";
    const tagInk =
      badge.tone === "jade"
        ? "#ecfff7"
        : badge.tone === "crimson"
        ? "#fff4ec"
        : "#fff8e0";

    ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
    ctx.shadowBlur = 6;
    ctx.shadowOffsetY = 2;
    drawRoundedRect(ctx, tagX, tagY, tagW, tagH, 4);
    ctx.fillStyle = tagFill;
    ctx.fill();
    ctx.shadowColor = "transparent";

    ctx.strokeStyle = tagBorder;
    ctx.lineWidth = 1.05;
    ctx.stroke();

    // Small gilt hanging-pin jewel at tag left edge
    ctx.fillStyle = tagBorder;
    ctx.beginPath();
    ctx.arc(tagX + 4.5, tagY + tagH * 0.5, 1.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = tagInk;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(tagText, tagX + tagW * 0.5 + 2, tagY + tagH * 0.54, tagW - 10);
  }

  ctx.restore();
}

export function renderCityScroll(
  ctx: CanvasRenderingContext2D,
  location: Location,
  canvasWidth: number,
  canvasHeight: number,
  options: CityScrollRenderOptions
): void {
  ctx.save();
  ctx.fillStyle = "#161310";
  ctx.fillRect(0, 0, canvasWidth, canvasHeight);

  const scale = canvasHeight / SCROLL_VIRTUAL_HEIGHT;
  const maxScroll = Math.max(0, SCROLL_VIRTUAL_WIDTH * scale - canvasWidth);
  const clampedScrollX = Math.max(0, Math.min(maxScroll, options.scrollX));

  ctx.save();
  ctx.translate(-clampedScrollX, 0);
  ctx.scale(scale, scale);

  // 1. Full panoramic Song-dynasty painting matching location type
  const virtualSpanW = Math.ceil(
    Math.max(SCROLL_VIRTUAL_WIDTH, canvasWidth / Math.max(0.01, scale))
  );
  const artKey = resolveCityArtKey(location.type);
  const img = getSceneArt(artKey);
  if (img) {
    // Cover-fit across the full virtual/ultrawide panorama width with crisp alignment
    const imgRatio = img.naturalWidth / Math.max(1, img.naturalHeight);
    let drawW = virtualSpanW;
    let drawH = drawW / imgRatio;
    if (drawH < SCROLL_VIRTUAL_HEIGHT) {
      drawH = SCROLL_VIRTUAL_HEIGHT;
      drawW = drawH * imgRatio;
    }
    const dx = (virtualSpanW - drawW) * 0.5;
    const dy = (SCROLL_VIRTUAL_HEIGHT - drawH) * 0.42;
    ctx.drawImage(img, dx, dy, drawW, drawH);
  } else {
    const grad = ctx.createLinearGradient(0, 0, 0, SCROLL_VIRTUAL_HEIGHT);
    grad.addColorStop(0, "#3a3228");
    grad.addColorStop(1, "#1e1a16");
    ctx.fillStyle = grad;
    ctx.fillRect(-1, 0, virtualSpanW + 2, SCROLL_VIRTUAL_HEIGHT);
  }

  // 2. Dusk / seasonal lighting glaze across the entire visible & virtual panorama span
  if (options.isDusk) {
    const duskGrad = ctx.createLinearGradient(0, 0, 0, SCROLL_VIRTUAL_HEIGHT);
    duskGrad.addColorStop(0, "rgba(18, 22, 42, 0.48)");
    duskGrad.addColorStop(0.65, "rgba(42, 26, 20, 0.28)");
    duskGrad.addColorStop(1, "rgba(14, 12, 10, 0.56)");
    ctx.fillStyle = duskGrad;
    ctx.fillRect(-1, 0, virtualSpanW + 2, SCROLL_VIRTUAL_HEIGHT);
  } else {
    // Soft bottom ink vignette so lower panel transitions smoothly
    const softGrad = ctx.createLinearGradient(0, 0, 0, SCROLL_VIRTUAL_HEIGHT);
    softGrad.addColorStop(0, "rgba(18, 15, 12, 0.22)");
    softGrad.addColorStop(0.55, "rgba(18, 15, 12, 0.04)");
    softGrad.addColorStop(1, "rgba(18, 15, 12, 0.58)");
    ctx.fillStyle = softGrad;
    ctx.fillRect(-1, 0, virtualSpanW + 2, SCROLL_VIRTUAL_HEIGHT);
  }

  // 2.5 Diegetic Living City Atmosphere: chimney smoke, forge sparks, water mist, dusk lanterns & ink swallows
  const reducedMotion = Boolean(options.reducedMotion);
  const timeSec = reducedMotion ? 0 : options.timeSec;
  // Rising chimney/incense smoke wisps over tavern & forge
  for (let i = 0; i < 6; i += 1) {
    const baseX = i < 3 ? 460 + (i % 3) * 14 : 1140 + (i % 3) * 14;
    const baseY = 235;
    const cycle = ((timeSec * 0.24 + i * 0.37) % 1);
    const sx = baseX + Math.sin(timeSec * 1.1 + i * 2.1) * (10 + cycle * 14);
    const sy = baseY - cycle * 115;
    const sr = 10 + cycle * 24;
    const alpha = Math.sin(cycle * Math.PI) * (options.isDusk ? 0.16 : 0.11);
    const sg = ctx.createRadialGradient(sx, sy, 1, sx, sy, sr);
    sg.addColorStop(0, `rgba(242, 232, 214, ${alpha})`);
    sg.addColorStop(1, "rgba(242, 232, 214, 0)");
    ctx.fillStyle = sg;
    ctx.beginPath();
    ctx.arc(sx, sy, sr, 0, Math.PI * 2);
    ctx.fill();
  }

  // Blacksmith forge hearth glow & rising golden-crimson embers (static warm glow under reducedMotion)
  {
    const forgeX = 1155;
    const forgeY = 275;
    const forgePulse = reducedMotion ? 1 : 0.88 + Math.sin(timeSec * 5.6) * 0.12;
    const forgeGlowR = (options.isDusk ? 54 : 40) * forgePulse;
    const fg = ctx.createRadialGradient(forgeX, forgeY, 3, forgeX, forgeY, forgeGlowR);
    fg.addColorStop(0, `rgba(255, 168, 68, ${((options.isDusk ? 0.42 : 0.26) * forgePulse).toFixed(3)})`);
    fg.addColorStop(0.52, `rgba(218, 78, 36, ${((options.isDusk ? 0.20 : 0.11) * forgePulse).toFixed(3)})`);
    fg.addColorStop(1, "rgba(218, 78, 36, 0)");
    ctx.fillStyle = fg;
    ctx.beginPath();
    ctx.arc(forgeX, forgeY, forgeGlowR, 0, Math.PI * 2);
    ctx.fill();

    if (!reducedMotion) {
      for (let i = 0; i < 8; i += 1) {
        const cyc = (timeSec * 0.64 + i * 0.135) % 1;
        const ex = forgeX + Math.sin(timeSec * 3.1 + i * 2.3) * (6 + cyc * 14) + ((i % 3) - 1) * 5;
        const ey = forgeY - cyc * (56 + (i % 3) * 14);
        const eAlpha = Math.sin(cyc * Math.PI) * (options.isDusk ? 0.92 : 0.72);
        const eRadius = Math.max(0.9, (2.2 - cyc * 1.15) * (i % 2 === 0 ? 1.1 : 0.85));
        ctx.fillStyle =
          i % 3 === 0
            ? `rgba(255, 224, 128, ${eAlpha.toFixed(3)})`
            : `rgba(246, 114, 52, ${eAlpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(ex, ey, eRadius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // Sect waterfall / Port harbor water-mist soft luminous glow layer
  if (artKey === "city_sect" || artKey === "city_port") {
    const mistAnchors =
      artKey === "city_sect"
        ? [
            { x: 280, y: 318, rx: 96, ry: 34 },
            { x: 760, y: 342, rx: 118, ry: 38 },
            { x: 1270, y: 325, rx: 102, ry: 36 },
          ]
        : [
            { x: 320, y: 382, rx: 130, ry: 32 },
            { x: 780, y: 392, rx: 150, ry: 34 },
            { x: 1240, y: 378, rx: 135, ry: 32 },
          ];
    for (let i = 0; i < mistAnchors.length; i += 1) {
      const m = mistAnchors[i]!;
      const drift = reducedMotion ? 0 : Math.sin(timeSec * 0.55 + i * 1.8) * 16;
      const mx = m.x + drift;
      const my = m.y;
      const mg = ctx.createRadialGradient(mx, my, 4, mx, my, m.rx);
      const baseAlpha = options.isDusk ? 0.15 : 0.21;
      mg.addColorStop(
        0,
        artKey === "city_sect"
          ? `rgba(218, 240, 236, ${baseAlpha})`
          : `rgba(214, 234, 244, ${baseAlpha})`
      );
      mg.addColorStop(0.6, `rgba(196, 224, 232, ${(baseAlpha * 0.45).toFixed(3)})`);
      mg.addColorStop(1, "rgba(196, 224, 232, 0)");
      ctx.save();
      ctx.fillStyle = mg;
      ctx.beginPath();
      ctx.ellipse(mx, my, m.rx, m.ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  // Warm flickering architectural lantern pools at dusk
  if (options.isDusk) {
    const lanternSpots = [
      { x: 210, y: 290 },
      { x: 470, y: 275 },
      { x: 745, y: 315 },
      { x: 1015, y: 270 },
      { x: 1210, y: 300 },
      { x: 1410, y: 280 },
    ];
    for (let i = 0; i < lanternSpots.length; i += 1) {
      const p = lanternSpots[i]!;
      const flicker = 0.85 + Math.sin(timeSec * 4.5 + i * 1.9) * 0.15;
      const rad = 64 * flicker;
      const lg = ctx.createRadialGradient(p.x, p.y, 2, p.x, p.y, rad);
      lg.addColorStop(0, `rgba(255, 198, 92, ${0.38 * flicker})`);
      lg.addColorStop(0.5, `rgba(232, 132, 48, ${0.14 * flicker})`);
      lg.addColorStop(1, "rgba(232, 132, 48, 0)");
      ctx.fillStyle = lg;
      ctx.beginPath();
      ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Harbor water shimmer for ports
  if (artKey === "city_port") {
    ctx.save();
    ctx.strokeStyle = options.isDusk ? "rgba(248, 206, 126, 0.22)" : "rgba(240, 246, 250, 0.24)";
    ctx.lineWidth = 1.4;
    for (let i = 0; i < 8; i += 1) {
      const rx = ((i * 210 + timeSec * 18) % (virtualSpanW + 80)) - 40;
      const ry = 385 + (i % 3) * 18;
      const w = 36 + Math.sin(timeSec * 2 + i) * 10;
      ctx.beginPath();
      ctx.moveTo(rx, ry);
      ctx.lineTo(rx + w, ry);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Distant ink swallows gliding across the upper sky
  ctx.save();
  ctx.strokeStyle = options.isDusk ? "rgba(220, 210, 196, 0.32)" : "rgba(38, 32, 28, 0.45)";
  ctx.lineWidth = 1.6;
  for (let i = 0; i < 4; i += 1) {
    const bx = ((i * 390 + timeSec * (26 + i * 4)) % (virtualSpanW + 160)) - 80;
    const by = 62 + (i % 3) * 26 + Math.sin(timeSec * 1.8 + i) * 7;
    const wing = Math.sin(timeSec * 6.5 + i * 1.7) * 4;
    ctx.beginPath();
    ctx.moveTo(bx - 8, by + wing);
    ctx.quadraticCurveTo(bx - 3, by - 4, bx, by);
    ctx.quadraticCurveTo(bx + 3, by - 4, bx + 8, by + wing);
    ctx.stroke();
  }
  ctx.restore();

  // 3. Floating carved architectural hotspot plaques
  const hotspots = getCityHotspots(location.type);
  for (const spot of hotspots) {
    drawFloatingArchitecturalPlaque(
      ctx,
      spot,
      options.isDusk,
      options.hoveredHotspot === spot.id,
      options.selectedHotspot === spot.id,
      options.timeSec,
      reducedMotion,
      options.hotspotBadges?.[spot.id]
    );
  }

  ctx.restore();

  // 4. Drifting ink clouds & seasonal petals/rain/snow
  drawInkCloudLayer(ctx, canvasWidth, canvasHeight, options.timeSec, options.season, reducedMotion);
  updateAndDrawWeatherParticles(
    ctx,
    options.particles,
    canvasWidth,
    canvasHeight,
    options.season,
    options.dtSec,
    options.timeSec,
    reducedMotion
  );

  // 4.5 Subtle Golden Silk Scroll Position Indicator Bar (shows horizontal scroll affordance)
  if (maxScroll > 6) {
    const trackMargin = 18;
    const trackW = Math.max(80, canvasWidth - trackMargin * 2);
    const viewRatio = Math.min(1, Math.max(0.14, canvasWidth / (SCROLL_VIRTUAL_WIDTH * scale)));
    const thumbW = Math.max(28, trackW * viewRatio);
    const progress = clampedScrollX / Math.max(1, maxScroll);
    const thumbX = trackMargin + (trackW - thumbW) * progress;
    const trackY = canvasHeight - 6;

    ctx.fillStyle = "rgba(18, 14, 10, 0.52)";
    drawRoundedRect(ctx, trackMargin, trackY, trackW, 3, 1.5);
    ctx.fill();

    ctx.fillStyle = "rgba(242, 207, 132, 0.82)";
    drawRoundedRect(ctx, thumbX, trackY, thumbW, 3, 1.5);
    ctx.fill();
  }

  // Subtle gold inner border
  ctx.strokeStyle = hexWithAlpha(MINERAL_PIGMENTS.nijin, 0.35);
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, canvasWidth - 1, canvasHeight - 1);

  if (options.ripples) {
    updateAndDrawInkTouchRipples(ctx, options.ripples, options.dtSec, reducedMotion);
  }

  ctx.restore();
}

export function hitTestCityHotspot(
  locationType: LocationType,
  canvasWidth: number,
  canvasHeight: number,
  scrollX: number,
  clickX: number,
  clickY: number
): CityHotspot | null {
  const scale = canvasHeight / SCROLL_VIRTUAL_HEIGHT;
  const maxScroll = Math.max(0, SCROLL_VIRTUAL_WIDTH * scale - canvasWidth);
  const clampedScrollX = Math.max(0, Math.min(maxScroll, scrollX));

  const vx = (clickX + clampedScrollX) / Math.max(0.01, scale);
  const vy = clickY / Math.max(0.01, scale);

  const hotspots = getCityHotspots(locationType);
  // 1. Painted plaques take priority and use the exact rendered plaqueW (0px dead zone),
  //    including the full vertical idle-float band.
  for (const spot of hotspots) {
    const layout = computeCityPlaqueLayout(spot);
    if (
      vx >= layout.px &&
      vx <= layout.px + layout.plaqueW &&
      vy >= layout.py - PLAQUE_FLOAT_AMPLITUDE &&
      vy <= layout.py + layout.plaqueH + PLAQUE_FLOAT_AMPLITUDE
    ) {
      return spot;
    }
  }
  // 2. Fallback: the painted building footprint below each plaque.
  for (const spot of hotspots) {
    if (
      vx >= spot.x &&
      vx <= spot.x + spot.width &&
      vy >= spot.y - 10 &&
      vy <= spot.y + spot.height
    ) {
      return spot;
    }
  }
  return null;
}
