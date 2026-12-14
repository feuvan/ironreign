// High-craft painted Song-dynasty character portrait renderer.
// Renders museum-grade ink-wash portraits from public/art/portraits/* with
// dynamic age patina, combat scar / eyepatch / broken-arm overlays, rank gold trim,
// and vermilion surname seal. Falls back cleanly to classical ink silhouette while loading.

import { formatSurnameSeal, t } from "../i18n/core";
import type { Character } from "../sim/types";
import {
  getPortraitArtImage,
  isAccessoryAllowedForGender,
  resolvePortraitArtKey,
  type PortraitArtKey,
} from "./artAssets";
import { hexWithAlpha, INK_TONES, MINERAL_PIGMENTS, PAPER_SURFACES } from "./palette";

const TRACK_ACCENT: Record<string, string> = {
  court: "#c8a45c",
  sect: "#5ea38c",
  merchant: "#d8a84a",
  outlaw: "#c94b3c",
};

interface ImgFrame {
  dx: number;
  dy: number;
  drawW: number;
  drawH: number;
}

type UV = readonly [number, number];

interface PortraitAnchor {
  eyeL: UV;
  eyeR: UV;
  noseBridge: UV;
  chin: UV;
  cheekL: UV;
  cheekR: UV;
  hairpin: UV;
  pendant: UV;
}

// Per-portrait anatomical landmarks in normalized [0..1]x[0..1] image UV space
// calibrated individually to each painted Song portrait's face center, 3/4 turn, and scale.
const PORTRAIT_ANCHORS: Record<PortraitArtKey, PortraitAnchor> = {
  shen_qingqiu: {
    eyeL: [0.438, 0.369],
    eyeR: [0.560, 0.369],
    noseBridge: [0.499, 0.406],
    chin: [0.499, 0.558],
    cheekL: [0.394, 0.436],
    cheekR: [0.602, 0.436],
    hairpin: [0.502, 0.114],
    pendant: [0.498, 0.680],
  },
  yue_yunfei: {
    eyeL: [0.415, 0.354],
    eyeR: [0.503, 0.347],
    noseBridge: [0.454, 0.386],
    chin: [0.464, 0.508],
    cheekL: [0.378, 0.410],
    cheekR: [0.556, 0.404],
    hairpin: [0.472, 0.156],
    pendant: [0.468, 0.605],
  },
  han_shuang: {
    eyeL: [0.402, 0.382],
    eyeR: [0.508, 0.374],
    noseBridge: [0.445, 0.414],
    chin: [0.466, 0.538],
    cheekL: [0.372, 0.444],
    cheekR: [0.570, 0.436],
    hairpin: [0.518, 0.132],
    pendant: [0.495, 0.655],
  },
  xiao_jingxuan: {
    eyeL: [0.372, 0.402],
    eyeR: [0.488, 0.391],
    noseBridge: [0.422, 0.435],
    chin: [0.448, 0.585],
    cheekL: [0.335, 0.474],
    cheekR: [0.578, 0.456],
    hairpin: [0.485, 0.282],
    pendant: [0.432, 0.728],
  },
  han_tieyi: {
    eyeL: [0.434, 0.340],
    eyeR: [0.554, 0.340],
    noseBridge: [0.494, 0.376],
    chin: [0.494, 0.525],
    cheekL: [0.388, 0.408],
    cheekR: [0.602, 0.408],
    hairpin: [0.495, 0.125],
    pendant: [0.494, 0.618],
  },
  lu_canghai: {
    eyeL: [0.444, 0.312],
    eyeR: [0.548, 0.312],
    noseBridge: [0.496, 0.354],
    chin: [0.496, 0.490],
    cheekL: [0.402, 0.380],
    cheekR: [0.590, 0.380],
    hairpin: [0.498, 0.128],
    pendant: [0.482, 0.648],
  },
  su_wanchun: {
    eyeL: [0.418, 0.354],
    eyeR: [0.518, 0.340],
    noseBridge: [0.460, 0.382],
    chin: [0.486, 0.510],
    cheekL: [0.386, 0.414],
    cheekR: [0.594, 0.402],
    hairpin: [0.535, 0.175],
    pendant: [0.508, 0.645],
  },
  zhou_jin: {
    eyeL: [0.494, 0.290],
    eyeR: [0.578, 0.294],
    noseBridge: [0.545, 0.326],
    chin: [0.530, 0.438],
    cheekL: [0.456, 0.346],
    cheekR: [0.608, 0.348],
    hairpin: [0.490, 0.105],
    pendant: [0.512, 0.530],
  },
  tuoba_xiong: {
    eyeL: [0.434, 0.348],
    eyeR: [0.556, 0.348],
    noseBridge: [0.494, 0.382],
    chin: [0.494, 0.518],
    cheekL: [0.386, 0.412],
    cheekR: [0.604, 0.412],
    hairpin: [0.486, 0.138],
    pendant: [0.488, 0.640],
  },
  shen_wanjin: {
    eyeL: [0.412, 0.330],
    eyeR: [0.512, 0.326],
    noseBridge: [0.452, 0.365],
    chin: [0.466, 0.502],
    cheekL: [0.372, 0.396],
    cheekR: [0.588, 0.394],
    hairpin: [0.482, 0.228],
    pendant: [0.468, 0.635],
  },
  gu_yunxi: {
    eyeL: [0.500, 0.354],
    eyeR: [0.598, 0.360],
    noseBridge: [0.558, 0.394],
    chin: [0.536, 0.518],
    cheekL: [0.438, 0.418],
    cheekR: [0.634, 0.416],
    hairpin: [0.478, 0.146],
    pendant: [0.525, 0.685],
  },
  shadow_blade: {
    eyeL: [0.412, 0.362],
    eyeR: [0.530, 0.352],
    noseBridge: [0.468, 0.392],
    chin: [0.494, 0.528],
    cheekL: [0.376, 0.412],
    cheekR: [0.594, 0.398],
    hairpin: [0.488, 0.245],
    pendant: [0.468, 0.690],
  },
};

function imgPt(frame: ImgFrame, u: number, v: number): { x: number; y: number } {
  return {
    x: frame.dx + u * frame.drawW,
    y: frame.dy + v * frame.drawH,
  };
}

/**
 * Draws a tapered, organic, multi-pass gongbi ink-wash scar ribbon along a sequence of points.
 * Tapers smoothly to razor-sharp tips at both ends with a recessed umber-crimson core,
 * soft multiply shadow halo, raised parchment highlight ridge, and delicate healed skin pucker marks.
 */
function drawPainterlyScarSegment(
  ctx: CanvasRenderingContext2D,
  pts: ReadonlyArray<{ x: number; y: number }>,
  maxHalfWidth: number,
  seed: number
): void {
  if (pts.length < 2) return;

  // Resample polyline smoothly into fine steps for seamless tapering
  const steps = 18;
  const samples: Array<{ x: number; y: number; nx: number; ny: number; t: number }> = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const scaled = t * (pts.length - 1);
    const idx = Math.min(pts.length - 2, Math.floor(scaled));
    const localT = scaled - idx;
    const p0 = pts[idx]!;
    const p1 = pts[idx + 1]!;
    // Subtle organic hand-drawn micro-jitter in middle only
    const env = Math.sin(t * Math.PI);
    const jitter = Math.sin(t * 17.3 + seed * 2.1) * maxHalfWidth * 0.22 * env;
    const tx = p1.x - p0.x;
    const ty = p1.y - p0.y;
    const len = Math.hypot(tx, ty) || 1;
    const nx = -ty / len;
    const ny = tx / len;
    samples.push({
      x: p0.x + tx * localT + nx * jitter,
      y: p0.y + ty * localT + ny * jitter,
      nx,
      ny,
      t,
    });
  }

  const buildRibbonPath = (widthScale: number, offsetX = 0, offsetY = 0) => {
    ctx.beginPath();
    for (let i = 0; i < samples.length; i += 1) {
      const s = samples[i]!;
      // Taper to razor points at ends, slightly irregular flesh width in center
      const taper = Math.pow(Math.sin(s.t * Math.PI), 0.72);
      const bulge = 0.85 + 0.25 * Math.sin(s.t * 9.4 + seed);
      const hw = maxHalfWidth * widthScale * taper * bulge;
      const px = s.x + offsetX + s.nx * hw;
      const py = s.y + offsetY + s.ny * hw;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    for (let i = samples.length - 1; i >= 0; i -= 1) {
      const s = samples[i]!;
      const taper = Math.pow(Math.sin(s.t * Math.PI), 0.72);
      const bulge = 0.85 + 0.25 * Math.sin(s.t * 9.4 + seed);
      const hw = maxHalfWidth * widthScale * taper * bulge;
      const px = s.x + offsetX - s.nx * hw;
      const py = s.y + offsetY - s.ny * hw;
      ctx.lineTo(px, py);
    }
    ctx.closePath();
  };

  // Pass 1: Soft outer skin-indentation / umber-rose shadow halo (sinks scar into skin)
  ctx.save();
  ctx.globalCompositeOperation = "multiply";
  buildRibbonPath(2.35, 0.35, 0.35);
  ctx.fillStyle = "rgba(128, 82, 64, 0.22)";
  ctx.fill();
  ctx.restore();

  // Pass 2: Raised healed-tissue pale parchment highlight ridge along upper-left edge
  ctx.save();
  buildRibbonPath(1.1, -maxHalfWidth * 0.75, -maxHalfWidth * 0.35);
  ctx.fillStyle = "rgba(248, 236, 214, 0.34)";
  ctx.fill();
  ctx.restore();

  // Pass 3: Muted gongbi umber-crimson scar body (multiply blends naturally with skin tone)
  ctx.save();
  ctx.globalCompositeOperation = "multiply";
  buildRibbonPath(1.0);
  ctx.fillStyle = "rgba(126, 62, 48, 0.48)";
  ctx.fill();

  // Pass 4: Hairline deep recessed cleft down the center
  buildRibbonPath(0.38, 0.15, 0.1);
  ctx.fillStyle = "rgba(78, 34, 26, 0.46)";
  ctx.fill();

  // Pass 5: Subtle healed skin-pucker / cross-fiber ticks (2-3 ultra-fine strokes)
  ctx.strokeStyle = "rgba(98, 50, 40, 0.22)";
  ctx.lineWidth = Math.max(0.5, maxHalfWidth * 0.34);
  ctx.lineCap = "round";
  for (const frac of [0.28, 0.52, 0.74]) {
    const s = samples[Math.round(frac * steps)];
    if (!s) continue;
    const tickLen = maxHalfWidth * 1.45;
    ctx.beginPath();
    ctx.moveTo(s.x - s.nx * tickLen, s.y - s.ny * tickLen);
    ctx.lineTo(s.x + s.nx * tickLen, s.y + s.ny * tickLen);
    ctx.stroke();
  }
  ctx.restore();
}

function drawPainterlyEyepatch(
  ctx: CanvasRenderingContext2D,
  frame: ImgFrame,
  anchor: PortraitAnchor
): void {
  const eyeL = imgPt(frame, anchor.eyeL[0], anchor.eyeL[1]);
  const eye = imgPt(frame, anchor.eyeR[0], anchor.eyeR[1]);
  const cheekR = imgPt(frame, anchor.cheekR[0], anchor.cheekR[1]);
  const eyeDist = Math.max(12, Math.hypot(eye.x - eyeL.x, eye.y - eyeL.y));

  // Diagonal strap tucks cleanly into the hairline above viewer-left brow & right temple
  const strapL = {
    x: eyeL.x - eyeDist * 0.28,
    y: eyeL.y - eyeDist * 0.72,
  };
  const strapMid = {
    x: (strapL.x + eye.x) * 0.52,
    y: (strapL.y + eye.y) * 0.52,
  };
  const strapR = {
    x: Math.min(cheekR.x, eye.x + eyeDist * 0.48),
    y: eye.y - eyeDist * 0.02,
  };
  const rx = eyeDist * 0.36;
  const ry = eyeDist * 0.23;

  ctx.save();
  // Soft cast shadow under leather strap
  ctx.strokeStyle = "rgba(22, 14, 10, 0.36)";
  ctx.lineWidth = Math.max(1.5, eyeDist * 0.09);
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(strapL.x, strapL.y + 1.2);
  ctx.quadraticCurveTo(strapMid.x, strapMid.y + 1.6, strapR.x, strapR.y + 1.2);
  ctx.stroke();

  // Dark oiled-leather diagonal cord
  ctx.strokeStyle = "#211a15";
  ctx.lineWidth = Math.max(1.15, eyeDist * 0.068);
  ctx.beginPath();
  ctx.moveTo(strapL.x, strapL.y);
  ctx.quadraticCurveTo(strapMid.x, strapMid.y, strapR.x, strapR.y);
  ctx.stroke();

  // Subtle highlight edge along upper strap
  ctx.strokeStyle = "rgba(182, 152, 110, 0.32)";
  ctx.lineWidth = Math.max(0.45, eyeDist * 0.022);
  ctx.beginPath();
  ctx.moveTo(strapL.x, strapL.y - 0.5);
  ctx.quadraticCurveTo(strapMid.x, strapMid.y - 0.5, strapR.x, strapR.y - 0.5);
  ctx.stroke();

  // Contoured shield path (follows brow ridge flat on top, cups cheekbone underneath)
  const buildShield = (ox = 0, oy = 0, s = 1) => {
    const cx = eye.x + ox;
    const cy = eye.y + oy;
    const w = rx * s;
    const h = ry * s;
    ctx.beginPath();
    ctx.moveTo(cx - w * 0.92, cy - h * 0.35);
    ctx.quadraticCurveTo(cx, cy - h * 0.92, cx + w * 0.96, cy - h * 0.28);
    ctx.quadraticCurveTo(cx + w * 0.92, cy + h * 0.85, cx + w * 0.06, cy + h * 1.05);
    ctx.quadraticCurveTo(cx - w * 0.88, cy + h * 0.82, cx - w * 0.92, cy - h * 0.35);
    ctx.closePath();
  };

  // Cast shadow onto cheekbone
  buildShield(0.8, 1.8, 1.04);
  ctx.fillStyle = "rgba(18, 12, 9, 0.42)";
  ctx.fill();

  // Oiled-leather shield gradient
  const grad = ctx.createRadialGradient(
    eye.x - rx * 0.25,
    eye.y - ry * 0.25,
    rx * 0.08,
    eye.x,
    eye.y,
    rx * 1.2
  );
  grad.addColorStop(0, "#3d3127");
  grad.addColorStop(0.58, "#221b16");
  grad.addColorStop(1, "#130f0c");
  buildShield(0, 0, 1);
  ctx.fillStyle = grad;
  ctx.fill();

  // Fine antique bronze stitched border
  ctx.strokeStyle = "rgba(172, 138, 86, 0.52)";
  ctx.lineWidth = Math.max(0.7, eyeDist * 0.032);
  ctx.stroke();
  ctx.restore();
}

function drawIronHalfMask(
  ctx: CanvasRenderingContext2D,
  frame: ImgFrame,
  anchor: PortraitAnchor
): void {
  // Sculpted Song-dynasty forged dark-iron half-face war mask calibrated to each portrait's 3/4 pose
  const nosePeak = imgPt(frame, anchor.noseBridge[0], anchor.noseBridge[1]);
  const cheekL = imgPt(frame, anchor.cheekL[0], anchor.cheekL[1]);
  const cheekR = imgPt(frame, anchor.cheekR[0], anchor.cheekR[1]);
  const chin = imgPt(frame, anchor.chin[0], anchor.chin[1]);

  const maskW = Math.max(16, cheekR.x - cheekL.x);
  const maskH = Math.max(16, chin.y - nosePeak.y);

  const underEyeL = {
    x: cheekL.x + (nosePeak.x - cheekL.x) * 0.42,
    y: nosePeak.y + (cheekL.y - nosePeak.y) * 0.45,
  };
  const underEyeR = {
    x: nosePeak.x + (cheekR.x - nosePeak.x) * 0.58,
    y: nosePeak.y + (cheekR.y - nosePeak.y) * 0.45,
  };
  const jawL = {
    x: cheekL.x + (chin.x - cheekL.x) * 0.28,
    y: cheekL.y + (chin.y - cheekL.y) * 0.62,
  };
  const jawR = {
    x: cheekR.x + (chin.x - cheekR.x) * 0.28,
    y: cheekR.y + (chin.y - cheekR.y) * 0.62,
  };
  const tieL = { x: cheekL.x - maskW * 0.07, y: cheekL.y - maskH * 0.06 };
  const tieR = { x: cheekR.x + maskW * 0.07, y: cheekR.y - maskH * 0.06 };

  const buildMaskPath = (ox = 0, oy = 0) => {
    ctx.beginPath();
    ctx.moveTo(nosePeak.x + ox, nosePeak.y + oy);
    ctx.quadraticCurveTo(underEyeL.x + ox, underEyeL.y + oy, cheekL.x + ox, cheekL.y + oy);
    ctx.lineTo(jawL.x + ox, jawL.y + oy);
    ctx.quadraticCurveTo(chin.x + ox, chin.y + oy + 1.5, chin.x + ox, chin.y + oy);
    ctx.quadraticCurveTo(chin.x + ox, chin.y + oy + 1.5, jawR.x + ox, jawR.y + oy);
    ctx.lineTo(cheekR.x + ox, cheekR.y + oy);
    ctx.quadraticCurveTo(underEyeR.x + ox, underEyeR.y + oy, nosePeak.x + ox, nosePeak.y + oy);
    ctx.closePath();
  };

  ctx.save();
  // Dark side cords tucking cleanly into hair/ears
  ctx.strokeStyle = "#1c1713";
  ctx.lineWidth = Math.max(1.1, maskW * 0.036);
  ctx.beginPath();
  ctx.moveTo(tieL.x, tieL.y);
  ctx.lineTo(cheekL.x + 1.5, cheekL.y + 1);
  ctx.moveTo(cheekR.x - 1.5, cheekR.y + 1);
  ctx.lineTo(tieR.x, tieR.y);
  ctx.stroke();

  // Cast shadow onto face under mask
  buildMaskPath(0.6, 2.0);
  ctx.fillStyle = "rgba(16, 12, 10, 0.45)";
  ctx.fill();

  // Clip inside sculpted mask silhouette for multi-plane forged-iron shading
  buildMaskPath(0, 0);
  ctx.save();
  ctx.clip();

  // Left armor plane (catches warm skylight)
  const leftGrad = ctx.createLinearGradient(cheekL.x, nosePeak.y, nosePeak.x, chin.y);
  leftGrad.addColorStop(0, "#504d49");
  leftGrad.addColorStop(0.55, "#3a3734");
  leftGrad.addColorStop(1, "#262422");
  ctx.fillStyle = leftGrad;
  ctx.fillRect(cheekL.x - 2, nosePeak.y - 2, nosePeak.x - cheekL.x + 3, maskH + 10);

  // Right armor plane (deeper gunmetal shadow)
  const rightGrad = ctx.createLinearGradient(nosePeak.x, nosePeak.y, cheekR.x, chin.y);
  rightGrad.addColorStop(0, "#343230");
  rightGrad.addColorStop(0.55, "#232120");
  rightGrad.addColorStop(1, "#161514");
  ctx.fillStyle = rightGrad;
  ctx.fillRect(nosePeak.x, nosePeak.y - 2, cheekR.x - nosePeak.x + 3, maskH + 10);

  // Sculpted angular jaw bevel highlight
  ctx.strokeStyle = "rgba(218, 198, 162, 0.24)";
  ctx.lineWidth = Math.max(0.7, maskW * 0.02);
  ctx.beginPath();
  ctx.moveTo(cheekL.x + 2, cheekL.y + 4);
  ctx.lineTo(nosePeak.x, nosePeak.y + maskH * 0.42);
  ctx.lineTo(cheekR.x - 2, cheekR.y + 4);
  ctx.stroke();

  // Subtle recessed vent slits on lower cheeks (follows left/right perspective ratio!)
  ctx.strokeStyle = "rgba(10, 8, 7, 0.72)";
  ctx.lineWidth = Math.max(0.8, maskW * 0.024);
  const leftSpan = Math.max(6, nosePeak.x - cheekL.x);
  const rightSpan = Math.max(6, cheekR.x - nosePeak.x);
  for (let k = 0; k < 2; k += 1) {
    const yBase = nosePeak.y + maskH * (0.52 + k * 0.13);
    // Viewer-left slits
    ctx.beginPath();
    ctx.moveTo(nosePeak.x - leftSpan * 0.22, yBase);
    ctx.lineTo(nosePeak.x - leftSpan * 0.56, yBase - maskH * 0.06);
    ctx.stroke();
    // Viewer-right slits
    ctx.beginPath();
    ctx.moveTo(nosePeak.x + rightSpan * 0.22, yBase);
    ctx.lineTo(nosePeak.x + rightSpan * 0.56, yBase - maskH * 0.06);
    ctx.stroke();
  }

  // Center forged spine highlight following nose bridge -> chin tilt
  ctx.strokeStyle = "rgba(226, 208, 174, 0.46)";
  ctx.lineWidth = Math.max(0.75, maskW * 0.022);
  ctx.beginPath();
  ctx.moveTo(nosePeak.x, nosePeak.y + 1.5);
  ctx.lineTo(chin.x, chin.y - 2);
  ctx.stroke();

  ctx.restore();

  // Antique gilt-bronze / dark-iron outer rim
  buildMaskPath(0, 0);
  ctx.strokeStyle = "rgba(182, 150, 98, 0.65)";
  ctx.lineWidth = Math.max(0.8, maskW * 0.024);
  ctx.stroke();
  ctx.restore();
}

function drawJadePendant(
  ctx: CanvasRenderingContext2D,
  frame: ImgFrame,
  anchor: PortraitAnchor
): void {
  // Warm celadon-jade bi-disc pendant hanging from a crimson silk knot over the collar/chest
  const knot = imgPt(frame, anchor.pendant[0], anchor.pendant[1] - 0.045);
  const disc = imgPt(frame, anchor.pendant[0], anchor.pendant[1] + 0.022);
  const r = frame.drawW * 0.042;

  ctx.save();
  // Silk suspension cords curving up toward the inner collar
  ctx.strokeStyle = "rgba(138, 34, 28, 0.85)";
  ctx.lineWidth = Math.max(0.9, frame.drawW * 0.0055);
  ctx.beginPath();
  ctx.moveTo(knot.x - r * 1.4, knot.y - r * 1.9);
  ctx.quadraticCurveTo(knot.x - r * 0.6, knot.y - r * 0.55, knot.x, knot.y);
  ctx.moveTo(knot.x + r * 1.4, knot.y - r * 1.9);
  ctx.quadraticCurveTo(knot.x + r * 0.6, knot.y - r * 0.55, knot.x, knot.y);
  ctx.stroke();

  // Crimson silk knot + bottom tassel strands
  ctx.fillStyle = "#9c2620";
  ctx.beginPath();
  ctx.arc(knot.x, knot.y, r * 0.28, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "rgba(154, 34, 26, 0.82)";
  ctx.lineWidth = Math.max(0.85, frame.drawW * 0.005);
  ctx.beginPath();
  ctx.moveTo(knot.x, knot.y);
  ctx.lineTo(disc.x, disc.y - r * 0.85);
  ctx.stroke();

  // Tassel beneath jade disc
  const tasselTopY = disc.y + r * 0.92;
  ctx.strokeStyle = "rgba(158, 36, 28, 0.85)";
  ctx.lineWidth = Math.max(0.7, frame.drawW * 0.004);
  for (const dxOff of [-2.1, -0.7, 0.7, 2.1]) {
    ctx.beginPath();
    ctx.moveTo(disc.x, tasselTopY);
    ctx.quadraticCurveTo(
      disc.x + dxOff * 0.7,
      tasselTopY + r * 0.65,
      disc.x + dxOff * 1.25,
      tasselTopY + r * 1.35
    );
    ctx.stroke();
  }

  // Soft cast shadow onto silk lapel
  ctx.fillStyle = "rgba(18, 14, 10, 0.36)";
  ctx.beginPath();
  ctx.arc(disc.x + 1.2, disc.y + 1.8, r * 1.04, 0, Math.PI * 2);
  ctx.fill();

  // Translucent celadon-jade bi-disc body
  const jadeGrad = ctx.createRadialGradient(
    disc.x - r * 0.32,
    disc.y - r * 0.32,
    r * 0.12,
    disc.x,
    disc.y,
    r * 1.1
  );
  jadeGrad.addColorStop(0, "#d6efe0");
  jadeGrad.addColorStop(0.45, "#8dc4a7");
  jadeGrad.addColorStop(0.85, "#4d866c");
  jadeGrad.addColorStop(1, "#2e5a46");
  ctx.fillStyle = jadeGrad;
  ctx.beginPath();
  ctx.arc(disc.x, disc.y, r, 0, Math.PI * 2);
  ctx.arc(disc.x, disc.y, r * 0.32, 0, Math.PI * 2, true);
  ctx.fill("evenodd");

  // Fine engraved gold inner & outer rim + specular glint
  ctx.strokeStyle = "rgba(232, 248, 236, 0.62)";
  ctx.lineWidth = Math.max(0.65, frame.drawW * 0.004);
  ctx.beginPath();
  ctx.arc(disc.x, disc.y, r * 0.94, -Math.PI * 0.85, -Math.PI * 0.15);
  ctx.stroke();
  ctx.strokeStyle = "rgba(214, 184, 118, 0.58)";
  ctx.beginPath();
  ctx.arc(disc.x, disc.y, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

function drawGoldHairpin(
  ctx: CanvasRenderingContext2D,
  frame: ImgFrame,
  anchor: PortraitAnchor
): void {
  // Ornate Song-dynasty golden phoenix/cloud hairpin with pearl-drop tassels nestled in topknot
  const hp = anchor.hairpin;
  const pinL = imgPt(frame, hp[0] - 0.105, hp[1] + 0.011);
  const pinMid = imgPt(frame, hp[0], hp[1]);
  const pinR = imgPt(frame, hp[0] + 0.118, hp[1] - 0.01);
  const ornament = imgPt(frame, hp[0] + 0.088, hp[1] - 0.006);
  const scale = frame.drawW * 0.0056;

  ctx.save();
  // Drop shadow on dark hair
  ctx.strokeStyle = "rgba(12, 8, 5, 0.48)";
  ctx.lineWidth = Math.max(1.8, scale * 2.1);
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(pinL.x, pinL.y + 1.5);
  ctx.quadraticCurveTo(pinMid.x, pinMid.y + 1.5, pinR.x, pinR.y + 1.5);
  ctx.stroke();

  // Tapered brushed-gold shaft
  const pinGrad = ctx.createLinearGradient(pinL.x, pinL.y, pinR.x, pinR.y);
  pinGrad.addColorStop(0, "#a87b30");
  pinGrad.addColorStop(0.5, "#f5d78c");
  pinGrad.addColorStop(1, "#c89840");
  ctx.strokeStyle = pinGrad;
  ctx.lineWidth = Math.max(1.3, scale * 1.65);
  ctx.beginPath();
  ctx.moveTo(pinL.x, pinL.y);
  ctx.quadraticCurveTo(pinMid.x, pinMid.y, pinR.x, pinR.y);
  ctx.stroke();

  // Filigree cloud/phoenix gold rosette ornament on right end
  const r = Math.max(3.4, scale * 4.2);
  const rosGrad = ctx.createRadialGradient(
    ornament.x - r * 0.3,
    ornament.y - r * 0.3,
    r * 0.1,
    ornament.x,
    ornament.y,
    r * 1.1
  );
  rosGrad.addColorStop(0, "#fff2c6");
  rosGrad.addColorStop(0.55, "#e6b856");
  rosGrad.addColorStop(1, "#8d621e");
  ctx.fillStyle = rosGrad;
  ctx.beginPath();
  ctx.arc(ornament.x, ornament.y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "rgba(255, 245, 210, 0.72)";
  ctx.lineWidth = 0.7;
  ctx.stroke();

  // Crimson ruby cabochon center
  ctx.fillStyle = "#b82e26";
  ctx.beginPath();
  ctx.arc(ornament.x, ornament.y, r * 0.36, 0, Math.PI * 2);
  ctx.fill();

  // Delicate step-shake (步摇) gold chains with luminous pearl drops
  for (const [dxOff, len] of [
    [-r * 0.35, r * 2.2],
    [r * 0.35, r * 2.8],
  ] as const) {
    const sx = ornament.x + dxOff;
    const sy = ornament.y + r * 0.85;
    ctx.strokeStyle = "rgba(232, 192, 102, 0.85)";
    ctx.lineWidth = Math.max(0.6, scale * 0.65);
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(sx + dxOff * 0.25, sy + len);
    ctx.stroke();

    // Warm freshwater pearl bead
    ctx.fillStyle = "#fbf3e3";
    ctx.beginPath();
    ctx.arc(sx + dxOff * 0.25, sy + len, Math.max(1.4, scale * 1.6), 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "rgba(182, 148, 92, 0.65)";
    ctx.lineWidth = 0.5;
    ctx.stroke();
  }
  ctx.restore();
}

export function drawPortrait(
  ctx: CanvasRenderingContext2D,
  character: Character,
  width: number,
  height: number
): void {
  if (width <= 0 || height <= 0) return;
  const g = character.portraitGene;
  const rawAcc = g?.accessory ?? "";
  const acc = isAccessoryAllowedForGender(rawAcc, character.gender) ? rawAcc : "";
  const inkTone = g?.skinTone ?? 0;
  const hasScarFace =
    character.traits.includes("scar_face") || acc === "scar" || acc === "scar_eyepatch";
  const hasScarCheek = character.traits.includes("scar_cheek");
  const hasBrokenArm =
    character.traits.includes("broken_arm") || character.traits.includes("broken_arm_master");
  const hasInternalWound = character.traits.includes("internal_wound");
  const hasEyepatch =
    acc === "eyepatch" || acc === "scar_eyepatch" || character.traits.includes("eyepatch");
  const hasIronMask = acc === "iron_mask";
  const hasJadePendant = acc === "jade_pendant";
  const hasGoldHairpin = acc === "gold_hairpin";
  const accent = TRACK_ACCENT[character.track] ?? "#c8a45c";

  ctx.save();

  // Warm parchment / deep obsidian backdrop while image loads
  const bg = ctx.createLinearGradient(0, 0, 0, height);
  bg.addColorStop(0, "#24201c");
  bg.addColorStop(1, "#161310");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  let frame: ImgFrame = { dx: 0, dy: 0, drawW: width, drawH: height };
  const img = getPortraitArtImage(character);
  if (img) {
    // Cover-fit with slight top bias so faces & crowns are always framed cleanly
    const imgRatio = img.naturalWidth / Math.max(1, img.naturalHeight);
    const boxRatio = width / Math.max(1, height);
    let drawW = width;
    let drawH = height;
    let dx = 0;
    let dy = 0;
    if (imgRatio > boxRatio) {
      drawH = height;
      drawW = height * imgRatio;
      dx = (width - drawW) * 0.5;
    } else {
      drawW = width;
      drawH = width / imgRatio;
      dy = (height - drawH) * 0.22;
    }
    frame = { dx, dy, drawW, drawH };

    ctx.save();
    const filters: string[] = [];
    if (hasInternalWound) {
      filters.push("saturate(0.55) contrast(1.06)");
    } else if (character.age >= 58) {
      filters.push("sepia(0.18) contrast(1.04)");
    }
    if (inkTone === 1) {
      // Warm antique silk patina (暖绢古意)
      filters.push("sepia(0.24) saturate(1.08) brightness(0.99)");
    } else if (inkTone === 2) {
      // Cool winter moonlight ink (霜雪冷墨)
      filters.push("saturate(0.74) contrast(1.08) hue-rotate(-8deg)");
    } else if (inkTone === 3) {
      // Bold iron-ink dusk contrast (苍劲焦墨)
      filters.push("contrast(1.16) saturate(1.12) brightness(0.93)");
    }
    if (filters.length > 0) {
      ctx.filter = filters.join(" ");
    }
    ctx.drawImage(img, dx, dy, drawW, drawH);
    ctx.restore();

    // Subtle dark ink vignette at bottom & corners so portrait integrates into dark lacquer UI
    const vig = ctx.createLinearGradient(0, height * 0.55, 0, height);
    vig.addColorStop(0, "rgba(18, 15, 12, 0)");
    vig.addColorStop(1, "rgba(18, 15, 12, 0.55)");
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, width, height);
  } else {
    // Crisp classical calligraphic monogram fallback before image finishes decoding
    const seal = formatSurnameSeal(character.name, { explicitSurname: character.surname });
    const glyph = seal.text || character.name.slice(0, 1);
    const charLen = Math.max(1, Array.from(glyph).length);
    const fontScale = seal.isAscii
      ? charLen >= 2
        ? 0.27
        : 0.36
      : charLen <= 1
      ? 0.4
      : charLen === 2
      ? 0.26
      : 0.18;
    ctx.fillStyle = hexWithAlpha(accent, 0.14);
    ctx.beginPath();
    ctx.arc(width * 0.5, height * 0.46, Math.min(width, height) * 0.32, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#e6d8be";
    ctx.font = seal.isAscii
      ? `700 ${Math.round(Math.min(width, height) * fontScale)}px "Cinzel", "Noto Serif", Georgia, serif`
      : `700 ${Math.round(Math.min(width, height) * fontScale)}px "Songti SC", "Noto Serif SC", serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(glyph, width * 0.5, height * 0.48);
  }

  const artKey = resolvePortraitArtKey(character);
  const anchor = PORTRAIT_ANCHORS[artKey];

  // Painterly gongbi battle scar overlay calibrated to this portrait's eye & cheekbone landmarks
  if (hasScarFace && img) {
    const eyeL = imgPt(frame, anchor.eyeL[0], anchor.eyeL[1]);
    const eyeR = imgPt(frame, anchor.eyeR[0], anchor.eyeR[1]);
    const eyeDist = Math.max(12, Math.hypot(eyeR.x - eyeL.x, eyeR.y - eyeL.y));
    const halfW = Math.max(0.72, eyeDist * 0.042);

    // Upper segment: forehead notch across outer eyebrow down to brow bone
    drawPainterlyScarSegment(
      ctx,
      [
        { x: eyeR.x - eyeDist * 0.14, y: eyeR.y - eyeDist * 0.60 },
        { x: eyeR.x - eyeDist * 0.03, y: eyeR.y - eyeDist * 0.36 },
        { x: eyeR.x + eyeDist * 0.02, y: eyeR.y - eyeDist * 0.16 },
      ],
      halfW * 0.92,
      1.3
    );
    // Subtle pale eyebrow-break notch where the old blade split the brow hair
    ctx.save();
    const notchX = eyeR.x - eyeDist * 0.02;
    const notchY = eyeR.y - eyeDist * 0.33;
    ctx.fillStyle = "rgba(232, 206, 178, 0.50)";
    ctx.beginPath();
    ctx.ellipse(notchX, notchY, halfW * 1.05, halfW * 1.85, -0.22, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Lower segment: resumes beneath lower eyelid and curves organically along cheekbone
    drawPainterlyScarSegment(
      ctx,
      [
        { x: eyeR.x + eyeDist * 0.06, y: eyeR.y + eyeDist * 0.21 },
        { x: eyeR.x + eyeDist * 0.15, y: eyeR.y + eyeDist * 0.46 },
        { x: eyeR.x + eyeDist * 0.21, y: eyeR.y + eyeDist * 0.70 },
      ],
      halfW,
      2.7
    );
  }

  if (hasScarCheek && img) {
    const eyeL = imgPt(frame, anchor.eyeL[0], anchor.eyeL[1]);
    const eyeR = imgPt(frame, anchor.eyeR[0], anchor.eyeR[1]);
    const cheekL = imgPt(frame, anchor.cheekL[0], anchor.cheekL[1]);
    const eyeDist = Math.max(12, Math.hypot(eyeR.x - eyeL.x, eyeR.y - eyeL.y));
    const halfW = Math.max(0.7, eyeDist * 0.038);
    drawPainterlyScarSegment(
      ctx,
      [
        { x: cheekL.x + eyeDist * 0.12, y: cheekL.y - eyeDist * 0.10 },
        { x: cheekL.x + eyeDist * 0.30, y: cheekL.y + eyeDist * 0.08 },
        { x: cheekL.x + eyeDist * 0.46, y: cheekL.y + eyeDist * 0.22 },
      ],
      halfW,
      4.1
    );
  }

  // Contoured oiled-leather eyepatch if equipped
  if (hasEyepatch && img) {
    drawPainterlyEyepatch(ctx, frame, anchor);
  }

  // Forged dark-iron lower half-mask if equipped
  if (hasIronMask && img) {
    drawIronHalfMask(ctx, frame, anchor);
  }

  // Warm celadon-jade pendant on collar if equipped
  if (hasJadePendant && img) {
    drawJadePendant(ctx, frame, anchor);
  }

  // Ornate golden phoenix/cloud hairpin in topknot if equipped
  if (hasGoldHairpin && img) {
    drawGoldHairpin(ctx, frame, anchor);
  }

  // Dynamic broken-arm / wounded / elder badge seal (bottom-left)
  if (hasBrokenArm || hasInternalWound) {
    const tag = hasBrokenArm
      ? t("common:character.portraitTagBrokenArm")
      : t("common:character.portraitTagWounded");
    const bx = 5;
    const by = height - 21;
    ctx.fillStyle = "rgba(148, 28, 22, 0.92)";
    ctx.fillRect(bx, by, 16, 16);
    ctx.strokeStyle = "#e8cba0";
    ctx.lineWidth = 0.8;
    ctx.strokeRect(bx, by, 16, 16);
    ctx.fillStyle = "#fff4e4";
    ctx.font = 'bold 10px "Songti SC", serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(tag, bx + 8, by + 8.5);
  }

  // Vermilion surname chop seal in bottom-right for core heroes (when portrait is large enough)
  if (character.isCore && width >= 64) {
    const seal = formatSurnameSeal(character.name, { explicitSurname: character.surname });
    if (seal.text) {
      const margin = 5;
      let sw: number;
      let sh: number;
      if (seal.layout === "vertical2") {
        sw = Math.max(15, Math.round(width * 0.158));
        sh = Math.max(27, Math.round(width * 0.295));
      } else if (seal.layout === "quad3" || seal.layout === "quad4") {
        sw = Math.max(22, Math.round(width * 0.235));
        sh = sw;
      } else if (seal.layout === "latin" && seal.text.length >= 2) {
        sw = Math.max(18, Math.round(width * 0.185));
        sh = Math.max(18, Math.round(width * 0.19));
      } else {
        sw = Math.max(15, Math.round(width * 0.16));
        sh = Math.max(18, Math.round(width * 0.19));
      }

      const sx = width - sw - margin;
      const sy = height - sh - margin;

      ctx.fillStyle = hexWithAlpha(MINERAL_PIGMENTS.zhusha, 0.92);
      ctx.fillRect(sx, sy, sw, sh);
      ctx.strokeStyle = "rgba(255, 232, 200, 0.72)";
      ctx.lineWidth = 0.8;
      ctx.strokeRect(sx + 1, sy + 1, sw - 2, sh - 2);

      ctx.fillStyle = PAPER_SURFACES.base;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";

      if (seal.layout === "vertical2") {
        const fs = Math.max(8.5, Math.round(sw * 0.57));
        ctx.font = `bold ${fs}px "Songti SC", "Noto Serif SC", serif`;
        ctx.fillText(seal.chars[0] ?? "", sx + sw * 0.5, sy + sh * 0.3);
        ctx.fillText(seal.chars[1] ?? "", sx + sw * 0.5, sy + sh * 0.72);
      } else if (seal.layout === "quad4") {
        // Traditional 4-char square chop: right column top->bottom (0,1), left column top->bottom (2,3)
        const fs = Math.max(7.5, Math.round(sw * 0.38));
        ctx.font = `bold ${fs}px "Songti SC", "Noto Serif SC", serif`;
        ctx.fillText(seal.chars[0] ?? "", sx + sw * 0.72, sy + sh * 0.3);
        ctx.fillText(seal.chars[1] ?? "", sx + sw * 0.72, sy + sh * 0.72);
        ctx.fillText(seal.chars[2] ?? "", sx + sw * 0.28, sy + sh * 0.3);
        ctx.fillText(seal.chars[3] ?? "", sx + sw * 0.28, sy + sh * 0.72);
      } else if (seal.layout === "quad3") {
        // Traditional 3-char square chop: right column top->bottom (0,1), left column centered (2)
        const fs = Math.max(7.5, Math.round(sw * 0.39));
        ctx.font = `bold ${fs}px "Songti SC", "Noto Serif SC", serif`;
        ctx.fillText(seal.chars[0] ?? "", sx + sw * 0.72, sy + sh * 0.3);
        ctx.fillText(seal.chars[1] ?? "", sx + sw * 0.72, sy + sh * 0.72);
        ctx.fillText(seal.chars[2] ?? "", sx + sw * 0.28, sy + sh * 0.52);
      } else if (seal.layout === "latin") {
        const isTwo = seal.text.length >= 2;
        const fs = Math.max(isTwo ? 8 : 9, Math.round(sw * (isTwo ? 0.44 : 0.56)));
        ctx.font = `700 ${fs}px "Cinzel", "Noto Serif", Georgia, serif`;
        ctx.fillText(seal.text, sx + sw * 0.5, sy + sh * 0.53);
      } else {
        const fs = Math.max(9, Math.round(sw * 0.62));
        ctx.font = `bold ${fs}px "Songti SC", "Noto Serif SC", serif`;
        ctx.fillText(seal.text, sx + sw * 0.5, sy + sh * 0.52);
      }
    }
  }

  // Refined antique gold / lacquer double border
  ctx.strokeStyle = hexWithAlpha(accent, character.rank >= 3 ? 0.78 : 0.42);
  ctx.lineWidth = 1.5;
  ctx.strokeRect(0.75, 0.75, width - 1.5, height - 1.5);
  ctx.strokeStyle = hexWithAlpha(INK_TONES.jiao, 0.6);
  ctx.lineWidth = 1;
  ctx.strokeRect(2.5, 2.5, width - 5, height - 5);

  ctx.restore();
}
