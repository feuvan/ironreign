// High-craft painted Song-dynasty character portrait renderer.
// Renders museum-grade ink-wash portraits from public/art/portraits/* with
// dynamic age patina, combat scar / eyepatch / broken-arm overlays, rank gold trim,
// and vermilion surname seal. Falls back cleanly to classical ink silhouette while loading.

import { t } from "../i18n/core";
import type { Character } from "../sim/types";
import { getPortraitArtImage } from "./artAssets";
import { hexWithAlpha, INK_TONES, MINERAL_PIGMENTS, PAPER_SURFACES } from "./palette";

const TRACK_ACCENT: Record<string, string> = {
  court: "#c8a45c",
  sect: "#5ea38c",
  merchant: "#d8a84a",
  outlaw: "#c94b3c",
};

export function drawPortrait(
  ctx: CanvasRenderingContext2D,
  character: Character,
  width: number,
  height: number
): void {
  if (width <= 0 || height <= 0) return;
  const g = character.portraitGene;
  const hasScarFace = character.traits.includes("scar_face") || g?.accessory === "scar";
  const hasScarCheek = character.traits.includes("scar_cheek");
  const hasBrokenArm =
    character.traits.includes("broken_arm") || character.traits.includes("broken_arm_master");
  const hasInternalWound = character.traits.includes("internal_wound");
  const hasEyepatch = g?.accessory === "eyepatch" || character.traits.includes("eyepatch");
  const accent = TRACK_ACCENT[character.track] ?? "#c8a45c";

  ctx.save();

  // Warm parchment / deep obsidian backdrop while image loads
  const bg = ctx.createLinearGradient(0, 0, 0, height);
  bg.addColorStop(0, "#24201c");
  bg.addColorStop(1, "#161310");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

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

    ctx.save();
    if (hasInternalWound) {
      ctx.filter = "saturate(0.55) contrast(1.06)";
    } else if (character.age >= 58) {
      ctx.filter = "sepia(0.18) contrast(1.04)";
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
    ctx.fillStyle = hexWithAlpha(accent, 0.14);
    ctx.beginPath();
    ctx.arc(width * 0.5, height * 0.46, Math.min(width, height) * 0.32, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#e6d8be";
    ctx.font = `700 ${Math.round(Math.min(width, height) * 0.4)}px "Songti SC", "Noto Serif SC", serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(character.name.slice(0, 1), width * 0.5, height * 0.48);
  }

  // Dynamic battle scar slash overlay
  if (hasScarFace || hasScarCheek) {
    ctx.save();
    ctx.strokeStyle = "rgba(176, 36, 30, 0.88)";
    ctx.lineWidth = Math.max(1.6, width * 0.022);
    ctx.lineCap = "round";
    ctx.beginPath();
    if (hasScarFace) {
      ctx.moveTo(width * 0.56, height * 0.31);
      ctx.lineTo(width * 0.65, height * 0.50);
    } else {
      ctx.moveTo(width * 0.36, height * 0.44);
      ctx.lineTo(width * 0.44, height * 0.53);
    }
    ctx.stroke();
    ctx.restore();
  }

  // Dynamic eyepatch overlay if acquired
  if (hasEyepatch) {
    ctx.save();
    ctx.strokeStyle = "#161310";
    ctx.lineWidth = Math.max(1.5, width * 0.02);
    ctx.beginPath();
    ctx.moveTo(width * 0.25, height * 0.32);
    ctx.lineTo(width * 0.62, height * 0.48);
    ctx.stroke();
    ctx.fillStyle = "#14110e";
    ctx.beginPath();
    ctx.ellipse(width * 0.43, height * 0.39, width * 0.065, height * 0.04, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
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
    const sw = Math.max(15, Math.round(width * 0.16));
    const sh = Math.max(18, Math.round(width * 0.19));
    const sx = width - sw - 5;
    const sy = height - sh - 5;
    ctx.fillStyle = hexWithAlpha(MINERAL_PIGMENTS.zhusha, 0.9);
    ctx.fillRect(sx, sy, sw, sh);
    ctx.strokeStyle = "rgba(255, 232, 200, 0.7)";
    ctx.lineWidth = 0.8;
    ctx.strokeRect(sx + 1, sy + 1, sw - 2, sh - 2);
    ctx.fillStyle = PAPER_SURFACES.base;
    ctx.font = `bold ${Math.max(9, Math.round(sw * 0.62))}px "Songti SC", serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(character.name.slice(0, 1), sx + sw * 0.5, sy + sh * 0.52);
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
