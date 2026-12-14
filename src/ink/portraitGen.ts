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
  hairpinSide?: "left" | "right";
  hairpinAngle?: number;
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
    hairpin: [0.584, 0.152],
    hairpinSide: "right",
    hairpinAngle: -0.34,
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
    hairpin: [0.398, 0.212],
    hairpinSide: "left",
    hairpinAngle: 0.32,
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
    hairpin: [0.602, 0.218],
    hairpinSide: "right",
    hairpinAngle: -0.26,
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

  // Diagonal oiled-leather strap tucks cleanly into the forehead hairline & right temple
  const strapL = {
    x: eyeL.x - eyeDist * 0.22,
    y: eyeL.y - eyeDist * 0.62,
  };
  const strapMid = {
    x: (strapL.x + eye.x) * 0.52,
    y: (strapL.y + eye.y) * 0.52,
  };
  const strapR = {
    x: Math.min(cheekR.x, eye.x + eyeDist * 0.46),
    y: eye.y - eyeDist * 0.03,
  };
  const rx = eyeDist * 0.35;
  const ry = eyeDist * 0.225;

  ctx.save();
  // Soft multiply shadow under strap
  ctx.strokeStyle = "rgba(22, 14, 10, 0.36)";
  ctx.lineWidth = Math.max(1.5, eyeDist * 0.088);
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(strapL.x, strapL.y + 1.2);
  ctx.quadraticCurveTo(strapMid.x, strapMid.y + 1.5, strapR.x, strapR.y + 1.2);
  ctx.stroke();

  // Warm dark oiled-leather diagonal cord
  ctx.strokeStyle = "#281f19";
  ctx.lineWidth = Math.max(1.1, eyeDist * 0.064);
  ctx.beginPath();
  ctx.moveTo(strapL.x, strapL.y);
  ctx.quadraticCurveTo(strapMid.x, strapMid.y, strapR.x, strapR.y);
  ctx.stroke();

  // Subtle parchment-bronze upper sheen along strap
  ctx.strokeStyle = "rgba(182, 150, 108, 0.32)";
  ctx.lineWidth = Math.max(0.45, eyeDist * 0.02);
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
    ctx.moveTo(cx - w * 0.92, cy - h * 0.34);
    ctx.quadraticCurveTo(cx, cy - h * 0.90, cx + w * 0.94, cy - h * 0.26);
    ctx.quadraticCurveTo(cx + w * 0.90, cy + h * 0.84, cx + w * 0.05, cy + h * 1.02);
    ctx.quadraticCurveTo(cx - w * 0.86, cy + h * 0.80, cx - w * 0.92, cy - h * 0.34);
    ctx.closePath();
  };

  // Cast shadow onto cheekbone
  buildShield(0.8, 1.7, 1.04);
  ctx.fillStyle = "rgba(20, 14, 10, 0.40)";
  ctx.fill();

  // Hand-burnished oiled-leather shield gradient
  const grad = ctx.createRadialGradient(
    eye.x - rx * 0.26,
    eye.y - ry * 0.26,
    rx * 0.08,
    eye.x,
    eye.y,
    rx * 1.18
  );
  grad.addColorStop(0, "#4c3c2f");
  grad.addColorStop(0.55, "#2b221b");
  grad.addColorStop(1, "#18120e");
  buildShield(0, 0, 1);
  ctx.fillStyle = grad;
  ctx.fill();

  // Fine gongbi sepia-ink outer outline
  ctx.strokeStyle = "rgba(22, 16, 12, 0.86)";
  ctx.lineWidth = Math.max(0.85, eyeDist * 0.036);
  ctx.stroke();

  // Delicate antique-bronze stitched inner rim
  buildShield(0, 0, 0.83);
  ctx.setLineDash([1.6, 1.5]);
  ctx.strokeStyle = "rgba(182, 146, 94, 0.56)";
  ctx.lineWidth = Math.max(0.55, eyeDist * 0.022);
  ctx.stroke();
  ctx.setLineDash([]);

  // Small burnished bronze rivet where strap meets patch
  const rivetX = eye.x + rx * 0.72;
  const rivetY = eye.y - ry * 0.16;
  ctx.fillStyle = "#b89150";
  ctx.beginPath();
  ctx.arc(rivetX, rivetY, Math.max(0.9, eyeDist * 0.045), 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "rgba(32, 22, 14, 0.78)";
  ctx.lineWidth = 0.5;
  ctx.stroke();
  ctx.restore();
}

function drawIronHalfMask(
  ctx: CanvasRenderingContext2D,
  frame: ImgFrame,
  anchor: PortraitAnchor
): void {
  // Sculpted Song-dynasty forged dark-iron & gilt-filigree warrior half-mask (玄铁饕餮半面)
  const nosePeak = imgPt(frame, anchor.noseBridge[0], anchor.noseBridge[1]);
  const cheekL = imgPt(frame, anchor.cheekL[0], anchor.cheekL[1]);
  const cheekR = imgPt(frame, anchor.cheekR[0], anchor.cheekR[1]);
  const chin = imgPt(frame, anchor.chin[0], anchor.chin[1]);

  const maskW = Math.max(16, cheekR.x - cheekL.x);
  const maskH = Math.max(16, chin.y - nosePeak.y);

  // Tapered cheekbones hugging the face organically (less blocky than a surgical mask)
  const edgeL = {
    x: cheekL.x + maskW * 0.03,
    y: cheekL.y + maskH * 0.04,
  };
  const edgeR = {
    x: cheekR.x - maskW * 0.03,
    y: cheekR.y + maskH * 0.04,
  };
  const underEyeL = {
    x: edgeL.x + (nosePeak.x - edgeL.x) * 0.45,
    y: nosePeak.y + (edgeL.y - nosePeak.y) * 0.54,
  };
  const underEyeR = {
    x: nosePeak.x + (edgeR.x - nosePeak.x) * 0.55,
    y: nosePeak.y + (edgeR.y - nosePeak.y) * 0.54,
  };
  const jawL = {
    x: edgeL.x + (chin.x - edgeL.x) * 0.34,
    y: edgeL.y + (chin.y - edgeL.y) * 0.60,
  };
  const jawR = {
    x: edgeR.x + (chin.x - edgeR.x) * 0.34,
    y: edgeR.y + (chin.y - edgeR.y) * 0.60,
  };
  const tieL = { x: cheekL.x - maskW * 0.05, y: edgeL.y - maskH * 0.05 };
  const tieR = { x: cheekR.x + maskW * 0.05, y: edgeR.y - maskH * 0.05 };

  const buildMaskPath = (ox = 0, oy = 0) => {
    ctx.beginPath();
    ctx.moveTo(nosePeak.x + ox, nosePeak.y + oy);
    ctx.quadraticCurveTo(underEyeL.x + ox, underEyeL.y + oy, edgeL.x + ox, edgeL.y + oy);
    ctx.quadraticCurveTo(jawL.x + ox, jawL.y + oy, chin.x + ox, chin.y + oy);
    ctx.quadraticCurveTo(jawR.x + ox, jawR.y + oy, edgeR.x + ox, edgeR.y + oy);
    ctx.quadraticCurveTo(underEyeR.x + ox, underEyeR.y + oy, nosePeak.x + ox, nosePeak.y + oy);
    ctx.closePath();
  };

  ctx.save();
  // Fine dark silk/leather cords tucking into hair/ears
  ctx.strokeStyle = "#241d18";
  ctx.lineWidth = Math.max(0.95, maskW * 0.03);
  ctx.beginPath();
  ctx.moveTo(tieL.x, tieL.y);
  ctx.lineTo(edgeL.x + 1.5, edgeL.y + 1);
  ctx.moveTo(edgeR.x - 1.5, edgeR.y + 1);
  ctx.lineTo(tieR.x, tieR.y);
  ctx.stroke();

  // Soft cast shadow onto lower cheeks/chin
  buildMaskPath(0.6, 1.9);
  ctx.fillStyle = "rgba(18, 13, 10, 0.40)";
  ctx.fill();

  // Clip inside sculpted mask silhouette for warm forged iron-bronze shading
  buildMaskPath(0, 0);
  ctx.save();
  ctx.clip();

  // Left armor plane (warm antique gunmetal catching skylight)
  const leftGrad = ctx.createLinearGradient(edgeL.x, nosePeak.y, nosePeak.x, chin.y);
  leftGrad.addColorStop(0, "#59524a");
  leftGrad.addColorStop(0.52, "#3f3a34");
  leftGrad.addColorStop(1, "#292521");
  ctx.fillStyle = leftGrad;
  ctx.fillRect(edgeL.x - 2, nosePeak.y - 2, nosePeak.x - edgeL.x + 3, maskH + 10);

  // Right armor plane (deeper forged shadow)
  const rightGrad = ctx.createLinearGradient(nosePeak.x, nosePeak.y, edgeR.x, chin.y);
  rightGrad.addColorStop(0, "#38342f");
  rightGrad.addColorStop(0.55, "#25221f");
  rightGrad.addColorStop(1, "#171513");
  ctx.fillStyle = rightGrad;
  ctx.fillRect(nosePeak.x, nosePeak.y - 2, edgeR.x - nosePeak.x + 3, maskH + 10);

  // Classical Song cloud-scroll / taotie antique-gold inlay on both cheeks
  const leftSpan = Math.max(6, nosePeak.x - edgeL.x);
  const rightSpan = Math.max(6, edgeR.x - nosePeak.x);
  ctx.strokeStyle = "rgba(196, 162, 102, 0.52)";
  ctx.lineWidth = Math.max(0.6, maskW * 0.018);
  ctx.lineCap = "round";

  // Viewer-left cloud scroll
  ctx.beginPath();
  ctx.moveTo(nosePeak.x - leftSpan * 0.16, nosePeak.y + maskH * 0.36);
  ctx.quadraticCurveTo(
    nosePeak.x - leftSpan * 0.56,
    nosePeak.y + maskH * 0.24,
    nosePeak.x - leftSpan * 0.72,
    nosePeak.y + maskH * 0.44
  );
  ctx.quadraticCurveTo(
    nosePeak.x - leftSpan * 0.58,
    nosePeak.y + maskH * 0.62,
    nosePeak.x - leftSpan * 0.34,
    nosePeak.y + maskH * 0.52
  );
  ctx.stroke();

  // Viewer-right cloud scroll
  ctx.beginPath();
  ctx.moveTo(nosePeak.x + rightSpan * 0.16, nosePeak.y + maskH * 0.36);
  ctx.quadraticCurveTo(
    nosePeak.x + rightSpan * 0.56,
    nosePeak.y + maskH * 0.24,
    nosePeak.x + rightSpan * 0.72,
    nosePeak.y + maskH * 0.44
  );
  ctx.quadraticCurveTo(
    nosePeak.x + rightSpan * 0.58,
    nosePeak.y + maskH * 0.62,
    nosePeak.x + rightSpan * 0.34,
    nosePeak.y + maskH * 0.52
  );
  ctx.stroke();

  // Subtle lower cheek filigree curve
  ctx.strokeStyle = "rgba(186, 152, 94, 0.34)";
  ctx.beginPath();
  ctx.moveTo(nosePeak.x - leftSpan * 0.18, nosePeak.y + maskH * 0.68);
  ctx.quadraticCurveTo(
    nosePeak.x - leftSpan * 0.44,
    nosePeak.y + maskH * 0.74,
    nosePeak.x - leftSpan * 0.56,
    nosePeak.y + maskH * 0.64
  );
  ctx.moveTo(nosePeak.x + rightSpan * 0.18, nosePeak.y + maskH * 0.68);
  ctx.quadraticCurveTo(
    nosePeak.x + rightSpan * 0.44,
    nosePeak.y + maskH * 0.74,
    nosePeak.x + rightSpan * 0.56,
    nosePeak.y + maskH * 0.64
  );
  ctx.stroke();

  // Center forged spine highlight following nose bridge -> chin tilt
  ctx.strokeStyle = "rgba(224, 200, 156, 0.52)";
  ctx.lineWidth = Math.max(0.7, maskW * 0.02);
  ctx.beginPath();
  ctx.moveTo(nosePeak.x, nosePeak.y + 1.5);
  ctx.lineTo(chin.x, chin.y - 2);
  ctx.stroke();

  ctx.restore();

  // Gongbi sepia-ink outer rim + antique bronze inner trim
  buildMaskPath(0, 0);
  ctx.strokeStyle = "rgba(24, 18, 14, 0.88)";
  ctx.lineWidth = Math.max(1.0, maskW * 0.028);
  ctx.stroke();
  ctx.strokeStyle = "rgba(186, 152, 94, 0.62)";
  ctx.lineWidth = Math.max(0.55, maskW * 0.016);
  ctx.stroke();
  ctx.restore();
}

function drawJadePendant(
  ctx: CanvasRenderingContext2D,
  frame: ImgFrame,
  anchor: PortraitAnchor
): void {
  // Song-dynasty Hetian celadon-jade bi-disc pendant with braided panzhang silk knot & tassel
  const r = frame.drawW * 0.039;
  const disc = imgPt(frame, anchor.pendant[0], anchor.pendant[1] + 0.018);
  const knot = { x: disc.x, y: disc.y - r * 1.42 };
  const bead = { x: disc.x, y: knot.y - r * 0.52 };

  ctx.save();
  // Short tucked crimson-maroon hanger loop emerging cleanly from the collar fold (no floating V-cords!)
  ctx.strokeStyle = "rgba(96, 26, 22, 0.85)";
  ctx.lineWidth = Math.max(0.95, frame.drawW * 0.0052);
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(bead.x - r * 0.42, bead.y - r * 0.72);
  ctx.quadraticCurveTo(bead.x - r * 0.22, bead.y - r * 0.15, bead.x, bead.y);
  ctx.moveTo(bead.x + r * 0.42, bead.y - r * 0.72);
  ctx.quadraticCurveTo(bead.x + r * 0.22, bead.y - r * 0.15, bead.x, bead.y);
  ctx.stroke();

  // Small antique-gold collar bead above silk knot
  ctx.fillStyle = "#c8a054";
  ctx.beginPath();
  ctx.arc(bead.x, bead.y, r * 0.24, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "rgba(42, 28, 16, 0.78)";
  ctx.lineWidth = 0.55;
  ctx.stroke();

  // Braided crimson-maroon panzhang (盘长) silk knot
  ctx.fillStyle = "#8a2721";
  ctx.beginPath();
  ctx.moveTo(knot.x, knot.y - r * 0.34);
  ctx.lineTo(knot.x + r * 0.36, knot.y);
  ctx.lineTo(knot.x, knot.y + r * 0.34);
  ctx.lineTo(knot.x - r * 0.36, knot.y);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = "rgba(44, 18, 14, 0.78)";
  ctx.lineWidth = 0.6;
  ctx.stroke();

  // Short silk link cord from knot to jade disc
  ctx.strokeStyle = "#7c231e";
  ctx.lineWidth = Math.max(0.9, frame.drawW * 0.005);
  ctx.beginPath();
  ctx.moveTo(knot.x, knot.y + r * 0.32);
  ctx.lineTo(disc.x, disc.y - r * 0.92);
  ctx.stroke();

  // Painterly tapered silk tassel beneath jade disc (with antique gold cap)
  const capY = disc.y + r * 1.02;
  const tasselLen = r * 1.45;
  // Soft shadow under tassel
  ctx.fillStyle = "rgba(18, 12, 9, 0.32)";
  ctx.beginPath();
  ctx.moveTo(disc.x - r * 0.18 + 0.8, capY + 1);
  ctx.lineTo(disc.x + r * 0.18 + 0.8, capY + 1);
  ctx.lineTo(disc.x + r * 0.38 + 0.8, capY + tasselLen + 1);
  ctx.lineTo(disc.x - r * 0.38 + 0.8, capY + tasselLen + 1);
  ctx.closePath();
  ctx.fill();

  // Rich silk tassel body
  const tasGrad = ctx.createLinearGradient(disc.x, capY, disc.x, capY + tasselLen);
  tasGrad.addColorStop(0, "#9b2f27");
  tasGrad.addColorStop(0.65, "#74211b");
  tasGrad.addColorStop(1, "#4c1512");
  ctx.fillStyle = tasGrad;
  ctx.beginPath();
  ctx.moveTo(disc.x - r * 0.16, capY);
  ctx.lineTo(disc.x + r * 0.16, capY);
  ctx.quadraticCurveTo(disc.x + r * 0.28, capY + tasselLen * 0.55, disc.x + r * 0.34, capY + tasselLen);
  ctx.lineTo(disc.x - r * 0.34, capY + tasselLen);
  ctx.quadraticCurveTo(disc.x - r * 0.28, capY + tasselLen * 0.55, disc.x - r * 0.16, capY);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = "rgba(42, 18, 14, 0.7)";
  ctx.lineWidth = 0.55;
  ctx.stroke();

  // Fine vertical silk sheen strands inside tassel
  ctx.strokeStyle = "rgba(214, 118, 98, 0.34)";
  ctx.lineWidth = 0.45;
  for (const frac of [-0.12, 0, 0.12]) {
    ctx.beginPath();
    ctx.moveTo(disc.x + r * frac * 0.7, capY + r * 0.15);
    ctx.lineTo(disc.x + r * frac * 1.5, capY + tasselLen * 0.9);
    ctx.stroke();
  }

  // Gold tassel cap
  ctx.fillStyle = "#c9a356";
  ctx.beginPath();
  ctx.ellipse(disc.x, capY, r * 0.22, r * 0.13, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "rgba(46, 30, 16, 0.78)";
  ctx.lineWidth = 0.55;
  ctx.stroke();

  // Soft cast shadow onto silk lapel/armor under jade bi-disc
  ctx.fillStyle = "rgba(18, 14, 10, 0.36)";
  ctx.beginPath();
  ctx.arc(disc.x + 1.1, disc.y + 1.6, r * 1.03, 0, Math.PI * 2);
  ctx.arc(disc.x + 1.1, disc.y + 1.6, r * 0.31, 0, Math.PI * 2, true);
  ctx.fill("evenodd");

  // Translucent Hetian celadon-jade bi-disc body (muted mineral pigment palette)
  const jadeGrad = ctx.createRadialGradient(
    disc.x - r * 0.32,
    disc.y - r * 0.32,
    r * 0.1,
    disc.x,
    disc.y,
    r * 1.08
  );
  jadeGrad.addColorStop(0, "#dbece0");
  jadeGrad.addColorStop(0.45, "#94ba9f");
  jadeGrad.addColorStop(0.84, "#58866e");
  jadeGrad.addColorStop(1, "#355847");
  ctx.fillStyle = jadeGrad;
  ctx.beginPath();
  ctx.arc(disc.x, disc.y, r, 0, Math.PI * 2);
  ctx.arc(disc.x, disc.y, r * 0.31, 0, Math.PI * 2, true);
  ctx.fill("evenodd");

  // Engraved Song cloud-grain (谷纹) inner decorative ring
  ctx.strokeStyle = "rgba(226, 244, 232, 0.44)";
  ctx.lineWidth = Math.max(0.55, frame.drawW * 0.0034);
  ctx.setLineDash([1.6, 1.4]);
  ctx.beginPath();
  ctx.arc(disc.x, disc.y, r * 0.65, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  // Soft jade bevel specular glint
  ctx.strokeStyle = "rgba(242, 252, 245, 0.66)";
  ctx.lineWidth = Math.max(0.6, frame.drawW * 0.0038);
  ctx.beginPath();
  ctx.arc(disc.x, disc.y, r * 0.88, -Math.PI * 0.85, -Math.PI * 0.18);
  ctx.stroke();

  // Gongbi sepia-ink outer & inner contour lines + subtle antique gold rim
  ctx.strokeStyle = "rgba(38, 32, 24, 0.78)";
  ctx.lineWidth = Math.max(0.75, frame.drawW * 0.0042);
  ctx.beginPath();
  ctx.arc(disc.x, disc.y, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(disc.x, disc.y, r * 0.31, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

function drawGoldHairpin(
  ctx: CanvasRenderingContext2D,
  frame: ImgFrame,
  anchor: PortraitAnchor
): void {
  // Authentic Song-dynasty gongbi filigree gold buyao hairpin (金钗步摇):
  // Emerges diagonally from the side of the hair bun (never cuts across the front of the bun!),
  // with carved multi-petal antique-gold cloud/lotus filigree, jade pearl center,
  // and 3 staggered beaded pearl-drop step-shake tassels with fine sepia-ink outlines.
  const base = imgPt(frame, anchor.hairpin[0], anchor.hairpin[1]);
  const dir = anchor.hairpinSide === "left" ? -1 : 1;
  const angle = anchor.hairpinAngle ?? (dir > 0 ? -0.32 : 0.32);
  const unit = Math.max(1.0, frame.drawW * 0.0054);

  // Pin tip emerging outward from the side of the hair bun
  const stemLen = unit * 14.5;
  const tipX = base.x + dir * Math.cos(angle) * stemLen;
  const tipY = base.y + Math.sin(angle) * stemLen;

  // Blossom / cloud-filigree ornament nestled right where the hairpin exits the hair
  const florX = base.x + dir * Math.cos(angle) * (stemLen * 0.42);
  const florY = base.y + Math.sin(angle) * (stemLen * 0.42);

  // Drop attachment point slightly further out along the curved ruyi finial
  const dropRootX = base.x + dir * Math.cos(angle) * (stemLen * 0.74);
  const dropRootY = base.y + Math.sin(angle) * (stemLen * 0.74);

  ctx.save();

  // 1. Soft multiply shadow cast onto hair/background behind stem & filigree
  ctx.strokeStyle = "rgba(22, 14, 8, 0.38)";
  ctx.lineWidth = Math.max(1.8, unit * 1.9);
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(base.x, base.y + 1.3);
  ctx.quadraticCurveTo(
    (base.x + tipX) * 0.5,
    (base.y + tipY) * 0.5 - unit * 0.8 + 1.3,
    tipX,
    tipY + 1.3
  );
  ctx.stroke();

  // 2. Staggered beaded buyao (步摇) chains hanging naturally straight down with gentle sway
  const chains: ReadonlyArray<{ dx: number; len: number; beads: number; sway: number }> = [
    { dx: -dir * unit * 2.1, len: unit * 14.5, beads: 4, sway: -dir * unit * 0.4 },
    { dx: 0, len: unit * 19.5, beads: 5, sway: dir * unit * 0.2 },
    { dx: dir * unit * 2.2, len: unit * 16.0, beads: 4, sway: dir * unit * 0.6 },
  ];

  for (const ch of chains) {
    const sx = dropRootX + ch.dx;
    const sy = dropRootY + unit * 1.1;
    const ex = sx + ch.sway;
    const ey = sy + ch.len;

    // Fine antique-gold chain filament
    ctx.strokeStyle = "rgba(156, 118, 52, 0.88)";
    ctx.lineWidth = Math.max(0.55, unit * 0.46);
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.quadraticCurveTo((sx + ex) * 0.5, sy + ch.len * 0.55, ex, ey);
    ctx.stroke();

    // Micro gold chain beads spaced delicately along the filament
    for (let b = 1; b <= ch.beads; b += 1) {
      const t = b / (ch.beads + 1.2);
      const bx = sx + (ex - sx) * t;
      const by = sy + ch.len * t;
      ctx.fillStyle = b === ch.beads ? "#8eb89e" : "#e3c06f";
      ctx.beginPath();
      ctx.arc(bx, by, Math.max(0.65, unit * (b === ch.beads ? 0.78 : 0.52)), 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "rgba(56, 38, 18, 0.72)";
      ctx.lineWidth = 0.35;
      ctx.stroke();
    }

    // Luminous elongated teardrop freshwater pearl drop at bottom
    const dropRx = Math.max(1.05, unit * 1.12);
    const dropRy = Math.max(1.55, unit * 1.65);
    const pearlGrad = ctx.createRadialGradient(
      ex - dropRx * 0.3,
      ey - dropRy * 0.2,
      0.2,
      ex,
      ey + dropRy * 0.25,
      dropRy * 1.2
    );
    pearlGrad.addColorStop(0, "#fffdf6");
    pearlGrad.addColorStop(0.62, "#efe3c8");
    pearlGrad.addColorStop(1, "#b89f76");
    ctx.fillStyle = pearlGrad;
    ctx.beginPath();
    ctx.moveTo(ex, ey - dropRy * 0.65);
    ctx.quadraticCurveTo(ex + dropRx * 1.15, ey + dropRy * 0.45, ex, ey + dropRy);
    ctx.quadraticCurveTo(ex - dropRx * 1.15, ey + dropRy * 0.45, ex, ey - dropRy * 0.65);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "rgba(62, 44, 24, 0.78)";
    ctx.lineWidth = 0.48;
    ctx.stroke();
  }

  // 3. Emerging burnished-gold hairpin stem with scrolled ruyi cloud tip
  const stemGrad = ctx.createLinearGradient(base.x, base.y, tipX, tipY);
  stemGrad.addColorStop(0, "#855e24");
  stemGrad.addColorStop(0.45, "#e6c678");
  stemGrad.addColorStop(1, "#b6883a");
  ctx.strokeStyle = "rgba(48, 30, 14, 0.88)";
  ctx.lineWidth = Math.max(1.8, unit * 1.75);
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(base.x, base.y);
  ctx.quadraticCurveTo((base.x + tipX) * 0.5, (base.y + tipY) * 0.5 - unit * 0.8, tipX, tipY);
  ctx.stroke();

  ctx.strokeStyle = stemGrad;
  ctx.lineWidth = Math.max(1.1, unit * 1.12);
  ctx.beginPath();
  ctx.moveTo(base.x, base.y);
  ctx.quadraticCurveTo((base.x + tipX) * 0.5, (base.y + tipY) * 0.5 - unit * 0.8, tipX, tipY);
  ctx.stroke();

  // Delicate curled cloud scroll finial at the outer tip
  ctx.strokeStyle = "rgba(52, 34, 16, 0.82)";
  ctx.lineWidth = Math.max(1.3, unit * 1.25);
  ctx.beginPath();
  ctx.arc(tipX - dir * unit * 0.8, tipY - unit * 1.2, Math.max(1.4, unit * 1.5), 0, Math.PI * 1.45);
  ctx.stroke();
  ctx.strokeStyle = "#dfc074";
  ctx.lineWidth = Math.max(0.75, unit * 0.72);
  ctx.stroke();

  // 4. Multi-petal Song lotus / filigree gold blossom at the bun exit
  const petalR = Math.max(2.3, unit * 2.55);
  ctx.save();
  ctx.translate(florX, florY);
  for (let p = 0; p < 5; p += 1) {
    const a = (p * Math.PI * 2) / 5 - Math.PI * 0.5;
    const px = Math.cos(a) * petalR * 0.66;
    const py = Math.sin(a) * petalR * 0.66;
    const pGrad = ctx.createRadialGradient(px - 0.5, py - 0.5, 0.2, px, py, petalR * 0.75);
    pGrad.addColorStop(0, "#fae6ad");
    pGrad.addColorStop(0.6, "#cfa14b");
    pGrad.addColorStop(1, "#7c561d");
    ctx.fillStyle = pGrad;
    ctx.beginPath();
    ctx.ellipse(px, py, petalR * 0.52, petalR * 0.34, a, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "rgba(52, 34, 16, 0.82)";
    ctx.lineWidth = 0.5;
    ctx.stroke();
  }

  // Luminous celadon-jade / pearl cabochon center (harmonizes with Song gongbi palette)
  const coreGrad = ctx.createRadialGradient(-0.4, -0.4, 0.2, 0, 0, petalR * 0.45);
  coreGrad.addColorStop(0, "#f2faf4");
  coreGrad.addColorStop(0.55, "#8db89d");
  coreGrad.addColorStop(1, "#446e56");
  ctx.fillStyle = coreGrad;
  ctx.beginPath();
  ctx.arc(0, 0, petalR * 0.42, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "rgba(52, 34, 16, 0.82)";
  ctx.lineWidth = 0.5;
  ctx.stroke();
  ctx.restore();

  // Tiny gold connecting ring at dropRoot
  ctx.fillStyle = "#e0bd6d";
  ctx.beginPath();
  ctx.arc(dropRootX, dropRootY + unit * 0.5, Math.max(1.0, unit * 1.05), 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "rgba(52, 34, 16, 0.82)";
  ctx.lineWidth = 0.5;
  ctx.stroke();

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
