// Procedural rice-paper fiber grain texture, ink wash diffusion/bleed helpers,
// drifting ink-cloud fog-of-war layers, and seasonal atmospheric particle system.

import type { Season } from "../sim/types";
import { hexWithAlpha, PAPER_SURFACES, SEASON_PALETTES } from "./palette";

let cachedPaperPatternCanvas: HTMLCanvasElement | null = null;

function createSeededRandom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s += 0x6d2b79f5;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generates and caches a tileable 256x256 aged Xuan rice-paper fiber texture.
 */
export function getRicePaperTile(): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null;
  if (cachedPaperPatternCanvas) return cachedPaperPatternCanvas;

  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.fillStyle = PAPER_SURFACES.base;
  ctx.fillRect(0, 0, size, size);

  const rand = createSeededRandom(112601);

  // Soft warm tea-wash mottling blotches (aged sizing variation)
  for (let i = 0; i < 48; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 20 + rand() * 48;
    const g = ctx.createRadialGradient(x, y, 2, x, y, r);
    g.addColorStop(
      0,
      i % 3 === 0
        ? "rgba(206, 186, 154, 0.19)"
        : i % 3 === 1
        ? "rgba(255, 250, 240, 0.22)"
        : "rgba(222, 206, 178, 0.16)"
    );
    g.addColorStop(1, "rgba(234, 224, 206, 0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Fine Xuan hemp & mulberry fiber strands (wrapped across tile edges)
  ctx.lineWidth = 0.65;
  for (let i = 0; i < 520; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const len = 4 + rand() * 16;
    const angle = rand() * Math.PI * 2;
    const dx = Math.cos(angle) * len;
    const dy = Math.sin(angle) * len;
    const isLight = rand() > 0.42;
    ctx.strokeStyle = isLight
      ? "rgba(255, 252, 246, 0.38)"
      : "rgba(164, 145, 118, 0.16)";
    for (const ox of [-size, 0, size]) {
      for (const oy of [-size, 0, size]) {
        if (
          x + ox + len < 0 ||
          x + ox - len > size ||
          y + oy + len < 0 ||
          y + oy - len > size
        ) {
          continue;
        }
        ctx.beginPath();
        ctx.moveTo(x + ox, y + oy);
        ctx.quadraticCurveTo(
          x + ox + dx * 0.5 + (rand() - 0.5) * 3.2,
          y + oy + dy * 0.5 + (rand() - 0.5) * 3.2,
          x + ox + dx,
          y + oy + dy
        );
        ctx.stroke();
      }
    }
  }

  // Subtle mineral & mica flecks
  for (let i = 0; i < 200; i++) {
    const x = rand() * size;
    const y = rand() * size;
    ctx.fillStyle =
      i % 5 === 0
        ? "rgba(216, 190, 131, 0.18)"
        : rand() > 0.5
        ? "rgba(120, 102, 80, 0.13)"
        : "rgba(180, 165, 140, 0.15)";
    ctx.fillRect(x, y, 1.2, 1.2);
  }

  cachedPaperPatternCanvas = canvas;
  return canvas;
}

export function fillRicePaperBackdrop(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  season: Season
): void {
  const pal = SEASON_PALETTES[season];
  ctx.save();
  ctx.fillStyle = pal.paperTint;
  ctx.fillRect(0, 0, width, height);

  const tile = getRicePaperTile();
  if (tile) {
    const pattern = ctx.createPattern(tile, "repeat");
    if (pattern) {
      ctx.globalAlpha = 0.62;
      ctx.fillStyle = pattern;
      ctx.fillRect(0, 0, width, height);
    }
  }

  // Seasonal subtle mineral-pigment atmosphere wash
  ctx.globalAlpha = 1;
  ctx.fillStyle = pal.atmosphereTint;
  ctx.fillRect(0, 0, width, height);

  // Subtle Song-scroll silk margin wash along top & bottom edges
  const topBand = ctx.createLinearGradient(0, 0, 0, Math.min(36, height * 0.1));
  topBand.addColorStop(0, "rgba(128, 106, 78, 0.16)");
  topBand.addColorStop(1, "rgba(128, 106, 78, 0)");
  ctx.fillStyle = topBand;
  ctx.fillRect(0, 0, width, Math.min(36, height * 0.1));

  // Aged tea-wash vignette around scroll corners
  const vignette = ctx.createRadialGradient(
    width * 0.5,
    height * 0.5,
    Math.min(width, height) * 0.34,
    width * 0.5,
    height * 0.5,
    Math.max(width, height) * 0.74
  );
  vignette.addColorStop(0, "rgba(234, 224, 206, 0)");
  vignette.addColorStop(0.7, "rgba(166, 142, 108, 0.08)");
  vignette.addColorStop(1, "rgba(116, 94, 68, 0.28)");
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, width, height);
  ctx.restore();
}

/**
 * Draws an organic ink-wash bleed / diffusion halo (破墨/泼墨效果).
 */
export function drawInkWashBlob(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  colorHex: string,
  opacity = 0.22,
  seed = 1
): void {
  ctx.save();
  const rand = createSeededRandom(seed + Math.round(x * 13 + y * 7));
  const lobes = 6;
  for (let i = 0; i < lobes; i++) {
    const angle = (i / lobes) * Math.PI * 2 + rand() * 0.75;
    const dist = radius * (0.1 + rand() * 0.28);
    const lx = x + Math.cos(angle) * dist;
    const ly = y + Math.sin(angle) * dist;
    const lr = radius * (0.62 + rand() * 0.48);
    const grad = ctx.createRadialGradient(lx, ly, lr * 0.08, lx, ly, lr);
    grad.addColorStop(0, hexWithAlpha(colorHex, opacity));
    grad.addColorStop(0.55, hexWithAlpha(colorHex, opacity * 0.58));
    grad.addColorStop(0.88, hexWithAlpha(colorHex, opacity * 0.22));
    grad.addColorStop(1, hexWithAlpha(colorHex, 0));
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(lx, ly, lr, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

/**
 * Draws a tapered Chinese calligraphy brush stroke with dry-brush "飞白" streaks.
 */
export function drawFeiBaiStroke(
  ctx: CanvasRenderingContext2D,
  points: ReadonlyArray<{ x: number; y: number }>,
  colorHex: string,
  baseWidth: number,
  alpha = 0.85
): void {
  if (points.length < 2) return;
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  const total = points.length - 1;
  for (let i = 0; i < total; i++) {
    const p0 = points[i]!;
    const p1 = points[i + 1]!;
    const t = (i + 1) / total;
    // Taper from tail (0) to head (1)
    const width = Math.max(0.8, baseWidth * (0.25 + 0.85 * t));

    ctx.strokeStyle = hexWithAlpha(colorHex, alpha * (0.35 + 0.65 * t));
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y);
    ctx.lineTo(p1.x, p1.y);
    ctx.stroke();

    // Parallel dry-brush hairline offset for "飞白" texture
    if (i % 2 === 0 && baseWidth >= 2.2) {
      const dx = p1.x - p0.x;
      const dy = p1.y - p0.y;
      const len = Math.hypot(dx, dy) || 1;
      const nx = (-dy / len) * (width * 0.45);
      const ny = (dx / len) * (width * 0.45);
      ctx.strokeStyle = hexWithAlpha(colorHex, alpha * 0.35 * t);
      ctx.lineWidth = Math.max(0.6, width * 0.25);
      ctx.beginPath();
      ctx.moveTo(p0.x + nx, p0.y + ny);
      ctx.lineTo(p1.x + nx, p1.y + ny);
      ctx.stroke();
    }
  }
  ctx.restore();
}

/**
 * Renders drifting ink-cloud borders / fog-of-war layers around map margins & unexplored peaks.
 */
export function drawInkCloudLayer(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  timeSec: number,
  season: Season,
  reducedMotion = false
): void {
  ctx.save();
  const animTime = reducedMotion ? 0 : timeSec;
  const cloudColor =
    season === "winter"
      ? "#EEF5FA"
      : season === "autumn"
      ? "#D5C0A0"
      : season === "summer"
      ? "#9BB8C2"
      : "#B8CEBE";
  const edgeOpacity = season === "winter" ? 0.38 : season === "summer" ? 0.26 : 0.23;

  const cloudNodes = [
    { bx: 0.06, by: 0.08, r: 185, speed: 9 },
    { bx: 0.94, by: 0.1, r: 205, speed: -7 },
    { bx: 0.1, by: 0.91, r: 195, speed: 6 },
    { bx: 0.9, by: 0.89, r: 220, speed: -8 },
    { bx: 0.5, by: 0.03, r: 165, speed: 5 },
    { bx: 0.5, by: 0.97, r: 175, speed: -6 },
    { bx: 0.03, by: 0.5, r: 145, speed: 4 },
    { bx: 0.97, by: 0.5, r: 145, speed: -4 },
  ];

  for (let i = 0; i < cloudNodes.length; i++) {
    const c = cloudNodes[i]!;
    const cx = c.bx * width + Math.sin(animTime * 0.24 + i * 1.4) * c.speed * 3.2;
    const cy = c.by * height + Math.cos(animTime * 0.18 + i * 2.1) * 11;
    const grad = ctx.createRadialGradient(cx, cy, c.r * 0.12, cx, cy, c.r);
    grad.addColorStop(0, hexWithAlpha(cloudColor, edgeOpacity));
    grad.addColorStop(0.55, hexWithAlpha(cloudColor, edgeOpacity * 0.48));
    grad.addColorStop(1, hexWithAlpha(cloudColor, 0));
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.ellipse(cx, cy, c.r * 1.45, c.r * 0.78, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

export const DEFAULT_WORLD_MAP_PARTICLE_COUNT = 110;

export interface WeatherParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  angle: number;
  spin: number;
  alpha: number;
}

export function createWeatherParticles(
  count: number,
  width: number,
  height: number,
  seed = 777
): WeatherParticle[] {
  const rand = createSeededRandom(seed);
  const out: WeatherParticle[] = [];
  for (let i = 0; i < count; i++) {
    out.push({
      x: rand() * width,
      y: rand() * height,
      vx: (rand() - 0.5) * 20,
      vy: 20 + rand() * 45,
      size: 2 + rand() * 4,
      angle: rand() * Math.PI * 2,
      spin: (rand() - 0.5) * 2.2,
      alpha: 0.35 + rand() * 0.45,
    });
  }
  return out;
}

export function updateAndDrawWeatherParticles(
  ctx: CanvasRenderingContext2D,
  particles: WeatherParticle[],
  width: number,
  height: number,
  season: Season,
  dtSec: number,
  timeSec: number,
  reducedMotion = false
): void {
  if (particles.length === 0) return;

  // Under reducedMotion, render serene stationary seasonal accents with zero displacement/flicker
  if (reducedMotion) {
    if (season !== "winter" && season !== "spring") return;
    ctx.save();
    for (let i = 0; i < particles.length; i += 2) {
      const p = particles[i]!;
      const px = ((p.x % width) + width) % width;
      const py = ((p.y % height) + height) % height;
      if (season === "winter") {
        const isNear = i % 6 === 0;
        ctx.fillStyle = isNear
          ? `rgba(255, 255, 255, ${(p.alpha * 0.62).toFixed(3)})`
          : `rgba(232, 244, 252, ${(p.alpha * 0.44).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(px, py, isNear ? p.size * 0.52 : p.size * 0.34, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(p.angle);
        ctx.fillStyle =
          i % 4 === 0 ? "rgba(222, 142, 152, 0.34)" : "rgba(128, 172, 120, 0.28)";
        ctx.beginPath();
        ctx.ellipse(0, 0, p.size * 0.62, p.size * 0.28, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }
    ctx.restore();
    return;
  }

  ctx.save();
  const dt = Math.min(0.1, Math.max(0.001, dtSec));

  for (let i = 0; i < particles.length; i++) {
    const p = particles[i]!;
    if (season === "summer") {
      // Heavy slanted monsoon rain streaks + Jiangnan water-surface ripple rings
      const speedScale = 0.85 + (p.size / 6) * 0.45;
      p.x -= 105 * speedScale * dt;
      p.y += 400 * speedScale * dt;
      if (p.y > height + 20 || p.x < -20) {
        p.x = ((p.x % width) + width) % width + 40;
        p.y = -15;
      }
      ctx.strokeStyle = `rgba(68, 118, 142, ${(p.alpha * 0.62).toFixed(3)})`;
      ctx.lineWidth = i % 3 === 0 ? 1.4 : 0.95;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x - 8, p.y + 21 * speedScale);
      ctx.stroke();

      if (i % 5 === 0 && p.y > height * 0.52) {
        const rip = (Math.sin(timeSec * 3.8 + i) * 0.5 + 0.5);
        ctx.strokeStyle = `rgba(116, 168, 188, ${(p.alpha * (0.34 - rip * 0.16)).toFixed(3)})`;
        ctx.lineWidth = 0.85;
        ctx.beginPath();
        ctx.ellipse(p.x - 4, p.y + 18, 3.5 + rip * 5.2, 1.4 + rip * 2.0, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
    } else if (season === "winter") {
      // Dual-depth snowfall: far-field fine snow (65%) + near-field luminous crystalline flakes (35%)
      const isNear = i % 3 === 0;
      const depthSpeed = isNear ? 1.32 : 0.72;
      const swayAmp = isNear ? 24 : 13;
      p.x += (Math.sin(timeSec * (isNear ? 1.45 : 0.95) + i * 0.8) * swayAmp - (isNear ? 12 : 6)) * dt;
      p.y += (20 + p.size * 5.0) * depthSpeed * dt;
      if (p.y > height + 10) {
        p.y = -8;
        p.x = ((i * 73 + Math.round(timeSec * 19)) % Math.max(1, width));
      }
      if (p.x < -10) p.x += width + 20;
      if (p.x > width + 10) p.x -= width + 20;

      if (isNear) {
        ctx.fillStyle = `rgba(222, 238, 250, ${(p.alpha * 0.34).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * 1.18, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = `rgba(255, 255, 255, ${(Math.min(1, p.alpha * 0.96)).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * 0.62, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillStyle = `rgba(236, 246, 255, ${(p.alpha * 0.74).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, Math.max(1.05, p.size * 0.36), 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (season === "autumn") {
      // Tumbling ochre/vermilion/gamboge autumn leaves
      p.x += (Math.sin(timeSec * 1.7 + i * 0.7) * 28 - 16) * dt;
      p.y += (22 + p.size * 4.2) * dt;
      p.angle += p.spin * dt;
      if (p.y > height + 12) {
        p.y = -10;
        p.x = (i * 101) % Math.max(1, width);
      }
      if (p.x < -15) p.x += width + 30;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.angle);
      ctx.fillStyle =
        i % 4 === 0
          ? "rgba(188, 52, 40, 0.62)"
          : i % 4 === 1
          ? "rgba(212, 162, 58, 0.60)"
          : "rgba(148, 78, 46, 0.62)";
      ctx.beginPath();
      ctx.ellipse(0, 0, p.size * 0.95, p.size * 0.44, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "rgba(62, 38, 22, 0.32)";
      ctx.lineWidth = 0.6;
      ctx.beginPath();
      ctx.moveTo(-p.size * 0.75, 0);
      ctx.lineTo(p.size * 0.75, 0);
      ctx.stroke();
      ctx.restore();
    } else {
      // Spring willow wisps & rosy peach-blossom petals
      p.x += (Math.cos(timeSec * 1.15 + i) * 24 + 13) * dt;
      p.y += (14 + p.size * 2.6) * dt;
      p.angle += p.spin * dt;
      if (p.y > height + 12) {
        p.y = -10;
        p.x = (i * 89) % Math.max(1, width);
      }
      if (p.x > width + 15) p.x -= width + 30;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.angle);
      ctx.fillStyle =
        i % 2 === 0 ? "rgba(226, 142, 154, 0.62)" : "rgba(122, 168, 114, 0.52)";
      ctx.beginPath();
      ctx.ellipse(0, 0, p.size * 0.82, p.size * 0.38, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  ctx.restore();
}

export type InkRippleTone = "gold" | "ink" | "vermilion";

export interface InkTouchRipple {
  x: number;
  y: number;
  ageSec: number;
  durationSec: number;
  maxRadius: number;
  tone: InkRippleTone;
}

export function spawnInkTouchRipple(
  ripples: InkTouchRipple[],
  x: number,
  y: number,
  tone: InkRippleTone = "gold",
  maxRadius = 32
): void {
  ripples.push({
    x,
    y,
    ageSec: 0,
    durationSec: 0.44,
    maxRadius,
    tone,
  });
  if (ripples.length > 8) {
    ripples.splice(0, ripples.length - 8);
  }
}

export function updateAndDrawInkTouchRipples(
  ctx: CanvasRenderingContext2D,
  ripples: InkTouchRipple[],
  dtSec: number,
  reducedMotion = false
): void {
  if (ripples.length === 0) return;
  if (reducedMotion) {
    ripples.length = 0;
    return;
  }
  const dt = Math.min(0.08, Math.max(0.001, dtSec));
  ctx.save();
  for (let i = ripples.length - 1; i >= 0; i--) {
    const r = ripples[i]!;
    r.ageSec += dt;
    if (r.ageSec >= r.durationSec) {
      ripples.splice(i, 1);
      continue;
    }
    const p = r.ageSec / r.durationSec;
    const ease = 1 - Math.pow(1 - p, 2.4);
    const alpha = Math.max(0, (1 - p) * 0.78);
    const rad = 5 + ease * r.maxRadius;
    const color =
      r.tone === "vermilion"
        ? "#d94b3d"
        : r.tone === "ink"
        ? "#2c251e"
        : "#f2cf84";

    const wash = ctx.createRadialGradient(r.x, r.y, 1, r.x, r.y, rad * 0.85);
    wash.addColorStop(0, hexWithAlpha(color, alpha * 0.24));
    wash.addColorStop(1, hexWithAlpha(color, 0));
    ctx.fillStyle = wash;
    ctx.beginPath();
    ctx.arc(r.x, r.y, rad * 0.85, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = hexWithAlpha(color, alpha);
    ctx.lineWidth = Math.max(0.9, 2.2 * (1 - p * 0.65));
    ctx.beginPath();
    ctx.arc(r.x, r.y, rad, 0, Math.PI * 2);
    ctx.stroke();

    if (p > 0.14) {
      const p2 = (p - 0.14) / 0.86;
      const rad2 = 3 + (1 - Math.pow(1 - p2, 2)) * r.maxRadius * 0.64;
      ctx.strokeStyle = hexWithAlpha(color, alpha * 0.55);
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.arc(r.x, r.y, rad2, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  ctx.restore();
}
