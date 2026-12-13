// 2D horizontal ink-wash city/sect scroll renderer.
// Adapts architecture & scenery by location.type (city, pass, ferry, sect, port, stronghold),
// day/dusk lantern glow, seasonal weather overlay, and 6 clickable architectural hotspots.

import type { Location, LocationType, Season } from "../sim/types";
import { hexWithAlpha, INK_TONES, MINERAL_PIGMENTS, PAPER_SURFACES, SEASON_PALETTES } from "./palette";
import {
  drawInkWashBlob,
  fillRicePaperBackdrop,
  updateAndDrawWeatherParticles,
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
    locationType === "sect" ? "山门正殿" : locationType === "stronghold" || locationType === "port" ? "总舵议事堂" : "官署";
  const dojoLabel = locationType === "sect" ? "藏经阁" : "武馆";
  const homeLabel = locationType === "sect" ? "静室 / 客栈" : "自宅 / 客栈";

  return [
    {
      id: "gov",
      label: govLabel,
      subtitle: "军政文书 · 辖境巡视",
      x: 110,
      y: 170,
      width: 210,
      height: 175,
    },
    {
      id: "tavern",
      label: "酒楼",
      subtitle: "九州邸报 · 江湖风闻",
      x: 360,
      y: 195,
      width: 185,
      height: 150,
    },
    {
      id: "market",
      label: "市集",
      subtitle: "奇货盐茶 · 礼物采买",
      x: 590,
      y: 210,
      width: 210,
      height: 135,
    },
    {
      id: "dojo",
      label: dojoLabel,
      subtitle: "演武修习 · 参悟剑谱",
      x: 845,
      y: 180,
      width: 195,
      height: 165,
    },
    {
      id: "blacksmith",
      label: "铁匠铺",
      subtitle: "百炼兵甲 · 佩挂整备",
      x: 1085,
      y: 205,
      width: 175,
      height: 140,
    },
    {
      id: "home",
      label: homeLabel,
      subtitle: "休养生息 · 行囊档卷",
      x: 1300,
      y: 190,
      width: 180,
      height: 155,
    },
  ];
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
}

function drawPagodaRoof(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  roofColor: string
): void {
  ctx.fillStyle = roofColor;
  ctx.strokeStyle = INK_TONES.jiao;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x - 16, y + h);
  ctx.quadraticCurveTo(x + w * 0.25, y + h * 0.55, x + w * 0.5, y);
  ctx.quadraticCurveTo(x + w * 0.75, y + h * 0.55, x + w + 16, y + h);
  ctx.lineTo(x + w, y + h + 6);
  ctx.lineTo(x, y + h + 6);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Ridge ornament
  ctx.fillStyle = MINERAL_PIGMENTS.nijin;
  ctx.beginPath();
  ctx.arc(x + w * 0.5, y - 3, 4, 0, Math.PI * 2);
  ctx.fill();
}

function drawLantern(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  isDusk: boolean,
  timeSec: number
): void {
  const sway = Math.sin(timeSec * 2.3 + x * 0.03) * 1.8;
  ctx.save();
  ctx.strokeStyle = INK_TONES.jiao;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(x, y - 10);
  ctx.lineTo(x + sway, y);
  ctx.stroke();

  if (isDusk) {
    const glow = ctx.createRadialGradient(x + sway, y + 6, 2, x + sway, y + 6, 26);
    glow.addColorStop(0, "rgba(246, 178, 72, 0.72)");
    glow.addColorStop(1, "rgba(246, 178, 72, 0)");
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(x + sway, y + 6, 26, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.fillStyle = isDusk ? "#E85D3F" : MINERAL_PIGMENTS.zhusha;
  ctx.strokeStyle = INK_TONES.jiao;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.ellipse(x + sway, y + 6, 5, 7, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawSceneryBackdrop(
  ctx: CanvasRenderingContext2D,
  location: Location,
  season: Season,
  isDusk: boolean,
  timeSec: number
): void {
  const pal = SEASON_PALETTES[season];

  // Distant mountain ink wash silhouette across scroll
  ctx.save();
  for (let i = 0; i < 6; i++) {
    const px = 120 + i * 260;
    const py = 125 + (i % 2) * 18;
    const w = 220;
    const h = location.type === "sect" || location.type === "pass" ? 105 : 75;
    const grad = ctx.createLinearGradient(px, py - h, px, py + 20);
    grad.addColorStop(0, hexWithAlpha(pal.mountainWash, 0.34));
    grad.addColorStop(1, hexWithAlpha(pal.mountainWash, 0));
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(px - w, py + 20);
    ctx.quadraticCurveTo(px - w * 0.3, py - h, px, py - h);
    ctx.quadraticCurveTo(px + w * 0.35, py - h * 0.7, px + w, py + 20);
    ctx.closePath();
    ctx.fill();
  }

  // Type-specific atmospheric elements
  if (location.type === "ferry" || location.type === "port") {
    // Broad river or harbor water band at bottom
    const waterY = 360;
    const wg = ctx.createLinearGradient(0, waterY, 0, SCROLL_VIRTUAL_HEIGHT);
    wg.addColorStop(0, hexWithAlpha(pal.waterTint, 0.35));
    wg.addColorStop(1, hexWithAlpha(pal.waterTint, 0.15));
    ctx.fillStyle = wg;
    ctx.fillRect(0, waterY, SCROLL_VIRTUAL_WIDTH, SCROLL_VIRTUAL_HEIGHT - waterY);

    // Gentle boat silhouette
    const bx = 480 + Math.sin(timeSec * 0.5) * 18;
    ctx.fillStyle = PAPER_SURFACES.plaqueWood;
    ctx.beginPath();
    ctx.moveTo(bx - 40, waterY + 26);
    ctx.lineTo(bx + 42, waterY + 26);
    ctx.lineTo(bx + 28, waterY + 38);
    ctx.lineTo(bx - 28, waterY + 38);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = PAPER_SURFACES.base;
    ctx.strokeStyle = INK_TONES.zhong;
    ctx.beginPath();
    ctx.moveTo(bx - 4, waterY + 26);
    ctx.lineTo(bx - 4, waterY - 22);
    ctx.lineTo(bx + 24, waterY + 14);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else if (location.type === "city" || location.type === "pass") {
    // Background city wall crenellations
    ctx.fillStyle = hexWithAlpha(INK_TONES.dan, 0.25);
    ctx.fillRect(0, 290, SCROLL_VIRTUAL_WIDTH, 55);
    for (let x = 20; x < SCROLL_VIRTUAL_WIDTH; x += 34) {
      ctx.fillRect(x, 278, 18, 12);
    }
  } else if (location.type === "sect") {
    // Pine trees & stone stairway
    for (let x = 60; x < SCROLL_VIRTUAL_WIDTH; x += 210) {
      drawInkWashBlob(ctx, x, 195, 42, pal.foliagePrimary, 0.28, x);
    }
  } else if (location.type === "stronghold") {
    // Timber stockade stakes
    ctx.strokeStyle = hexWithAlpha(PAPER_SURFACES.plaqueWood, 0.45);
    ctx.lineWidth = 4;
    for (let x = 16; x < SCROLL_VIRTUAL_WIDTH; x += 22) {
      ctx.beginPath();
      ctx.moveTo(x, 285);
      ctx.lineTo(x, 345);
      ctx.stroke();
    }
  }

  // Paved stone street band
  ctx.fillStyle = hexWithAlpha(INK_TONES.qing, 0.35);
  ctx.fillRect(0, 340, SCROLL_VIRTUAL_WIDTH, 38);
  ctx.strokeStyle = hexWithAlpha(INK_TONES.zhong, 0.4);
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(0, 340);
  ctx.lineTo(SCROLL_VIRTUAL_WIDTH, 340);
  ctx.stroke();

  if (isDusk) {
    ctx.fillStyle = "rgba(32, 24, 38, 0.24)";
    ctx.fillRect(0, 0, SCROLL_VIRTUAL_WIDTH, SCROLL_VIRTUAL_HEIGHT);
  }
  ctx.restore();
}

function drawBuildingHotspot(
  ctx: CanvasRenderingContext2D,
  spot: CityHotspot,
  season: Season,
  isDusk: boolean,
  isHovered: boolean,
  isSelected: boolean,
  timeSec: number
): void {
  const pal = SEASON_PALETTES[season];
  ctx.save();

  if (isHovered || isSelected) {
    drawInkWashBlob(
      ctx,
      spot.x + spot.width * 0.5,
      spot.y + spot.height * 0.5,
      spot.width * 0.65,
      isSelected ? MINERAL_PIGMENTS.zhusha : MINERAL_PIGMENTS.tenghuang,
      0.22,
      spot.x
    );
  }

  const bx = spot.x + 12;
  const bw = spot.width - 24;
  const bottom = spot.y + spot.height;

  // Base plinth
  ctx.fillStyle = PAPER_SURFACES.aged;
  ctx.strokeStyle = INK_TONES.nong;
  ctx.lineWidth = 1.6;
  ctx.fillRect(bx - 6, bottom - 12, bw + 12, 12);
  ctx.strokeRect(bx - 6, bottom - 12, bw + 12, 12);

  if (spot.id === "gov") {
    // Grand two-tier hall
    ctx.fillStyle = PAPER_SURFACES.base;
    ctx.fillRect(bx + 10, bottom - 95, bw - 20, 83);
    ctx.strokeRect(bx + 10, bottom - 95, bw - 20, 83);
    // Crimson pillars
    ctx.fillStyle = MINERAL_PIGMENTS.zhusha;
    for (let px = bx + 20; px <= bx + bw - 26; px += 36) {
      ctx.fillRect(px, bottom - 92, 6, 80);
    }
    drawPagodaRoof(ctx, bx + 4, bottom - 134, bw - 8, 40, MINERAL_PIGMENTS.shiqing);
    drawPagodaRoof(ctx, bx + 26, bottom - 165, bw - 52, 32, INK_TONES.zhong);
  } else if (spot.id === "tavern") {
    // Two-story timber winehouse + banner flag
    ctx.fillStyle = "#E5D3B3";
    ctx.fillRect(bx + 12, bottom - 102, bw - 24, 90);
    ctx.strokeRect(bx + 12, bottom - 102, bw - 24, 90);
    drawPagodaRoof(ctx, bx + 6, bottom - 138, bw - 12, 36, INK_TONES.zhong);
    // Warm paper windows
    ctx.fillStyle = isDusk ? "#F2A949" : "#DFC99B";
    ctx.fillRect(bx + 30, bottom - 86, 36, 28);
    ctx.fillRect(bx + bw - 66, bottom - 86, 36, 28);
    // Wine flag "酒"
    ctx.fillStyle = MINERAL_PIGMENTS.zhusha;
    ctx.fillRect(bx + bw - 22, bottom - 126, 22, 30);
    ctx.fillStyle = PAPER_SURFACES.base;
    ctx.font = 'bold 13px "Songti SC", serif';
    ctx.textAlign = "center";
    ctx.fillText("酒", bx + bw - 11, bottom - 107);
    drawLantern(ctx, bx + 20, bottom - 90, isDusk, timeSec);
  } else if (spot.id === "market") {
    // Twin merchant awnings & crates
    for (let i = 0; i < 2; i++) {
      const sx = bx + i * (bw * 0.52);
      const sw = bw * 0.45;
      ctx.fillStyle = i === 0 ? MINERAL_PIGMENTS.tenghuang : MINERAL_PIGMENTS.shiqing;
      ctx.beginPath();
      ctx.moveTo(sx - 6, bottom - 54);
      ctx.lineTo(sx + sw + 6, bottom - 54);
      ctx.lineTo(sx + sw, bottom - 76);
      ctx.lineTo(sx, bottom - 76);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = PAPER_SURFACES.plaqueWood;
      ctx.fillRect(sx + 6, bottom - 54, 4, 42);
      ctx.fillRect(sx + sw - 10, bottom - 54, 4, 42);
      ctx.fillStyle = "#D4B88A";
      ctx.fillRect(sx + 10, bottom - 30, sw - 20, 18);
      ctx.strokeRect(sx + 10, bottom - 30, sw - 20, 18);
    }
  } else if (spot.id === "dojo") {
    // Martial pavilion / Sutra library
    ctx.fillStyle = PAPER_SURFACES.aged;
    ctx.fillRect(bx + 14, bottom - 98, bw - 28, 86);
    ctx.strokeRect(bx + 14, bottom - 98, bw - 28, 86);
    drawPagodaRoof(ctx, bx + 6, bottom - 138, bw - 12, 42, pal.mountainWash);
    // Weapon rack silhouette
    ctx.strokeStyle = INK_TONES.jiao;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(bx + bw * 0.35, bottom - 48);
    ctx.lineTo(bx + bw * 0.35, bottom - 12);
    ctx.moveTo(bx + bw * 0.65, bottom - 48);
    ctx.lineTo(bx + bw * 0.65, bottom - 12);
    ctx.moveTo(bx + bw * 0.3, bottom - 36);
    ctx.lineTo(bx + bw * 0.7, bottom - 36);
    ctx.stroke();
  } else if (spot.id === "blacksmith") {
    // Open forge shed & glowing hearth
    ctx.fillStyle = "#CBBCA2";
    ctx.fillRect(bx + 14, bottom - 78, bw - 28, 66);
    ctx.strokeRect(bx + 14, bottom - 78, bw - 28, 66);
    drawPagodaRoof(ctx, bx + 6, bottom - 108, bw - 12, 32, INK_TONES.nong);
    // Forge fire glow
    const fireGlow = ctx.createRadialGradient(
      bx + bw * 0.5,
      bottom - 34,
      3,
      bx + bw * 0.5,
      bottom - 34,
      26
    );
    fireGlow.addColorStop(0, "#FF8A3D");
    fireGlow.addColorStop(1, "rgba(255, 110, 40, 0)");
    ctx.fillStyle = fireGlow;
    ctx.beginPath();
    ctx.arc(bx + bw * 0.5, bottom - 34, 26, 0, Math.PI * 2);
    ctx.fill();
  } else {
    // Courtyard home / inn with willow/bamboo & lantern
    ctx.fillStyle = PAPER_SURFACES.base;
    ctx.fillRect(bx + 14, bottom - 84, bw - 28, 72);
    ctx.strokeRect(bx + 14, bottom - 84, bw - 28, 72);
    drawPagodaRoof(ctx, bx + 8, bottom - 118, bw - 16, 36, MINERAL_PIGMENTS.shilv);
    drawLantern(ctx, bx + 26, bottom - 74, isDusk, timeSec);
    drawLantern(ctx, bx + bw - 26, bottom - 74, isDusk, timeSec);
  }

  // Hanging wooden plaque label above building
  const plaqueW = Math.max(88, spot.label.length * 18 + 26);
  const plaqueX = spot.x + spot.width * 0.5 - plaqueW * 0.5;
  const plaqueY = spot.y - 8;
  ctx.fillStyle = isSelected || isHovered ? MINERAL_PIGMENTS.zhusha : PAPER_SURFACES.plaqueWood;
  ctx.strokeStyle = MINERAL_PIGMENTS.nijin;
  ctx.lineWidth = 1.5;
  ctx.fillRect(plaqueX, plaqueY, plaqueW, 28);
  ctx.strokeRect(plaqueX, plaqueY, plaqueW, 28);

  ctx.fillStyle = PAPER_SURFACES.plaqueText;
  ctx.font = 'bold 14px "Songti SC", "Noto Serif SC", serif';
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(spot.label, spot.x + spot.width * 0.5, plaqueY + 14.5);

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
  fillRicePaperBackdrop(ctx, canvasWidth, canvasHeight, options.season);

  const scale = canvasHeight / SCROLL_VIRTUAL_HEIGHT;
  const maxScroll = Math.max(0, SCROLL_VIRTUAL_WIDTH * scale - canvasWidth);
  const clampedScrollX = Math.max(0, Math.min(maxScroll, options.scrollX));

  ctx.save();
  ctx.translate(-clampedScrollX, 0);
  ctx.scale(scale, scale);

  drawSceneryBackdrop(ctx, location, options.season, options.isDusk, options.timeSec);

  const hotspots = getCityHotspots(location.type);
  for (const spot of hotspots) {
    drawBuildingHotspot(
      ctx,
      spot,
      options.season,
      options.isDusk,
      options.hoveredHotspot === spot.id,
      options.selectedHotspot === spot.id,
      options.timeSec
    );
  }

  ctx.restore();

  updateAndDrawWeatherParticles(
    ctx,
    options.particles,
    canvasWidth,
    canvasHeight,
    options.season,
    options.dtSec,
    options.timeSec
  );

  // Scroll frame border
  ctx.strokeStyle = hexWithAlpha(INK_TONES.nong, 0.65);
  ctx.lineWidth = 2;
  ctx.strokeRect(6, 6, canvasWidth - 12, canvasHeight - 12);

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
  for (const spot of hotspots) {
    if (
      vx >= spot.x &&
      vx <= spot.x + spot.width &&
      vy >= spot.y - 14 &&
      vy <= spot.y + spot.height
    ) {
      return spot;
    }
  }
  return null;
}
