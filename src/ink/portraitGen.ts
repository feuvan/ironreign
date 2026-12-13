// Dynamic layered Song-dynasty ink-wash half-body portrait synthesizer.
// Driven by Character.portraitGene, age, gender, track, rank, and traits.

import type { Character } from "../sim/types";
import { hexWithAlpha, INK_TONES, MINERAL_PIGMENTS, PAPER_SURFACES } from "./palette";
import { drawInkWashBlob, getRicePaperTile } from "./paperShader";

const SKIN_PALETTE = ["#F3DFCC", "#EAD0B8", "#DFC0A3", "#D2AE8E"] as const;
const HAIR_INK_PALETTE = ["#191614", "#27221E", "#3A332D", "#6B6763"] as const;

function resolveSkinColor(skinTone: number, hasInternalWound: boolean): string {
  const base = SKIN_PALETTE[Math.abs(Math.floor(skinTone)) % SKIN_PALETTE.length] ?? SKIN_PALETTE[0];
  if (!hasInternalWound) return base;
  // Pale/ashen tint for internal_wound trait
  return "#E5E2DC";
}

function resolveHairColor(hairColorGene: number, age: number): string {
  if (age >= 60) return "#D8D6D2";
  if (age >= 48) return "#7E7B77";
  return HAIR_INK_PALETTE[Math.abs(Math.floor(hairColorGene)) % HAIR_INK_PALETTE.length] ?? "#191614";
}

function getOutfitPalette(char: Character): {
  kind: "armor" | "court" | "sect" | "merchant" | "outlaw";
  primary: string;
  secondary: string;
  trim: string;
} {
  const os = char.portraitGene.outfitStyle;
  if (os.includes("armor") || os.includes("general")) {
    return {
      kind: "armor",
      primary: "#3D4249",
      secondary: "#7B3328",
      trim: MINERAL_PIGMENTS.nijin,
    };
  }
  if (os.includes("court") || os.includes("royal") || os.includes("scholar")) {
    return {
      kind: "court",
      primary: os.includes("chancellor") || os.includes("royal") ? "#7A2824" : "#2D4C6E",
      secondary: "#EDE2CE",
      trim: MINERAL_PIGMENTS.tenghuang,
    };
  }
  if (os.includes("merchant")) {
    return {
      kind: "merchant",
      primary: "#9F7632",
      secondary: "#3A5F6B",
      trim: MINERAL_PIGMENTS.nijin,
    };
  }
  if (os.includes("outlaw") || os.includes("shadow")) {
    return {
      kind: "outlaw",
      primary: os.includes("shadow") ? "#25262E" : "#4E3A2D",
      secondary: "#6C2E26",
      trim: INK_TONES.dan,
    };
  }

  // Fallback by track
  switch (char.track) {
    case "court":
      return char.rank >= 2
        ? { kind: "armor", primary: "#3E444B", secondary: "#843528", trim: MINERAL_PIGMENTS.nijin }
        : { kind: "court", primary: "#2E4F72", secondary: "#EAE0CE", trim: MINERAL_PIGMENTS.tenghuang };
    case "merchant":
      return { kind: "merchant", primary: "#A37835", secondary: "#395D68", trim: MINERAL_PIGMENTS.nijin };
    case "outlaw":
      return { kind: "outlaw", primary: "#2F3038", secondary: "#723128", trim: INK_TONES.dan };
    case "sect":
    default:
      return {
        kind: "sect",
        primary: os.includes("apothecary") ? "#436B61" : "#345C63",
        secondary: "#EFE6D5",
        trim: MINERAL_PIGMENTS.shiqing,
      };
  }
}

export function drawPortrait(
  ctx: CanvasRenderingContext2D,
  character: Character,
  width: number,
  height: number
): void {
  if (width <= 0 || height <= 0) return;
  const g = character.portraitGene;
  const hasScarFace = character.traits.includes("scar_face") || g.accessory === "scar";
  const hasScarCheek = character.traits.includes("scar_cheek");
  const hasBrokenArm =
    character.traits.includes("broken_arm") || character.traits.includes("broken_arm_master");
  const hasInternalWound = character.traits.includes("internal_wound");
  const hasEyepatch = g.accessory === "eyepatch" || character.traits.includes("eyepatch");
  const hasJadeCrown = g.accessory === "jade_crown";

  const skin = resolveSkinColor(g.skinTone, hasInternalWound);
  const hairColor = resolveHairColor(g.hairColor, character.age);
  const outfit = getOutfitPalette(character);

  ctx.save();
  // Normalize drawing space to 200x240 logical coordinates
  const scale = Math.min(width / 200, height / 240);
  const offsetX = (width - 200 * scale) * 0.5;
  const offsetY = (height - 240 * scale) * 0.5;

  // Background Xuan paper wash
  ctx.fillStyle = PAPER_SURFACES.base;
  ctx.fillRect(0, 0, width, height);
  const tile = getRicePaperTile();
  if (tile) {
    const pattern = ctx.createPattern(tile, "repeat");
    if (pattern) {
      ctx.globalAlpha = 0.45;
      ctx.fillStyle = pattern;
      ctx.fillRect(0, 0, width, height);
      ctx.globalAlpha = 1;
    }
  }

  ctx.translate(offsetX, offsetY);
  ctx.scale(scale, scale);

  // Subtle backdrop wash aura matching track/outfit
  drawInkWashBlob(ctx, 100, 112, 84, outfit.primary, 0.16, character.age + g.faceShape * 17);

  // 1. Back Hair layer (for long hair or female styles)
  if (character.gender === "female" || g.hairStyle % 3 === 0) {
    ctx.fillStyle = hairColor;
    ctx.beginPath();
    ctx.moveTo(64, 72);
    ctx.quadraticCurveTo(50, 118, 56, 152);
    ctx.lineTo(144, 152);
    ctx.quadraticCurveTo(150, 118, 136, 72);
    ctx.closePath();
    ctx.fill();
  }

  // 2. Torso & Identity Attire
  ctx.save();
  ctx.fillStyle = outfit.primary;
  ctx.strokeStyle = INK_TONES.jiao;
  ctx.lineWidth = 2.2;

  ctx.beginPath();
  ctx.moveTo(22, 238);
  ctx.quadraticCurveTo(28, 162, 66, 148);
  ctx.lineTo(134, 148);
  ctx.quadraticCurveTo(172, 162, 178, 238);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  if (outfit.kind === "armor") {
    // Ming-Guang breastplate & bright central mirror disc (护心镜)
    ctx.fillStyle = "#5B626B";
    ctx.beginPath();
    ctx.moveTo(54, 156);
    ctx.lineTo(146, 156);
    ctx.lineTo(154, 234);
    ctx.lineTo(46, 234);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Shoulder pauldrons
    ctx.fillStyle = outfit.secondary;
    ctx.beginPath();
    ctx.ellipse(50, 166, 22, 12, -0.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(150, 166, 22, 12, 0.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Central round bright mirror plate
    ctx.fillStyle = outfit.trim;
    ctx.beginPath();
    ctx.arc(100, 192, 16, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#E8E3D6";
    ctx.beginPath();
    ctx.arc(100, 192, 11, 0, Math.PI * 2);
    ctx.fill();
  } else if (outfit.kind === "court") {
    // Crossed Song court robe lapel + jade belt rank emblem
    ctx.fillStyle = outfit.secondary;
    ctx.beginPath();
    ctx.moveTo(76, 148);
    ctx.lineTo(100, 196);
    ctx.lineTo(124, 148);
    ctx.lineTo(114, 148);
    ctx.lineTo(100, 178);
    ctx.lineTo(86, 148);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Rank chest square (补子)
    if (character.rank >= 1) {
      ctx.fillStyle = outfit.trim;
      ctx.fillRect(84, 196, 32, 24);
      ctx.strokeRect(84, 196, 32, 24);
    }
  } else if (outfit.kind === "outlaw") {
    // High-collar dark cloak & diagonal strap
    ctx.fillStyle = outfit.secondary;
    ctx.beginPath();
    ctx.moveTo(64, 150);
    ctx.lineTo(148, 236);
    ctx.lineTo(132, 238);
    ctx.lineTo(56, 162);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else {
    // Sect / Merchant diagonal Y-collar robe
    ctx.fillStyle = outfit.secondary;
    ctx.beginPath();
    ctx.moveTo(74, 148);
    ctx.lineTo(108, 210);
    ctx.lineTo(126, 148);
    ctx.lineTo(116, 148);
    ctx.lineTo(103, 188);
    ctx.lineTo(84, 148);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    if (outfit.kind === "merchant") {
      // Gold coin / jade waist medallion
      ctx.fillStyle = outfit.trim;
      ctx.beginPath();
      ctx.arc(100, 214, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }

  // Empty pinned-up sleeve if broken_arm trait is present
  if (hasBrokenArm) {
    ctx.fillStyle = outfit.primary;
    ctx.strokeStyle = INK_TONES.jiao;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(146, 168);
    ctx.quadraticCurveTo(164, 188, 152, 210);
    ctx.lineTo(132, 204);
    ctx.quadraticCurveTo(134, 184, 134, 166);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Pinned fold lines & sash knot
    ctx.strokeStyle = MINERAL_PIGMENTS.zhusha;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(136, 198);
    ctx.lineTo(148, 206);
    ctx.moveTo(144, 194);
    ctx.lineTo(138, 210);
    ctx.stroke();
  }
  ctx.restore();

  // 3. Neck & Collar Shadow
  ctx.fillStyle = skin;
  ctx.strokeStyle = INK_TONES.nong;
  ctx.lineWidth = 1.6;
  ctx.fillRect(85, 126, 30, 28);
  ctx.strokeRect(85, 126, 30, 28);

  // 4. Head & Face Shape
  const jawWidth = character.gender === "female" ? 28 : 32 + (g.faceShape % 3) * 2.5;
  const chinSharp = character.gender === "female" ? 137 : 134 + (g.faceShape % 2) * 3;
  ctx.fillStyle = skin;
  ctx.strokeStyle = INK_TONES.jiao;
  ctx.lineWidth = 2.1;

  // Ears
  ctx.beginPath();
  ctx.ellipse(100 - jawWidth - 2, 96, 5, 10, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.ellipse(100 + jawWidth + 2, 96, 5, 10, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Face silhouette
  ctx.beginPath();
  ctx.moveTo(100 - jawWidth, 74);
  ctx.quadraticCurveTo(100 - jawWidth - 2, 114, 100 - jawWidth * 0.55, chinSharp - 6);
  ctx.quadraticCurveTo(100, chinSharp + 6, 100 + jawWidth * 0.55, chinSharp - 6);
  ctx.quadraticCurveTo(100 + jawWidth + 2, 114, 100 + jawWidth, 74);
  ctx.quadraticCurveTo(100, 44, 100 - jawWidth, 74);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // 5. Eyes & Brows
  const eyeY = 91;
  const eyeSpread = 14.5;
  const browTilt = ((g.browStyle % 5) - 2) * 1.4;

  // Eyebrows
  ctx.strokeStyle = hairColor;
  ctx.lineWidth = character.gender === "female" ? 2.1 : 3.0;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(100 - eyeSpread - 9, eyeY - 9 - browTilt);
  ctx.quadraticCurveTo(100 - eyeSpread, eyeY - 12, 100 - eyeSpread + 8, eyeY - 8 + browTilt * 0.6);
  ctx.moveTo(100 + eyeSpread + 9, eyeY - 9 - browTilt);
  ctx.quadraticCurveTo(100 + eyeSpread, eyeY - 12, 100 + eyeSpread - 8, eyeY - 8 + browTilt * 0.6);
  ctx.stroke();

  // Eyes (left eye may have eyepatch)
  for (const side of [-1, 1] as const) {
    const ex = 100 + side * eyeSpread;
    if (side === -1 && hasEyepatch) {
      // Diagonal eyepatch strap + patch
      ctx.strokeStyle = INK_TONES.jiao;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(64, 72);
      ctx.lineTo(116, 106);
      ctx.stroke();
      ctx.fillStyle = INK_TONES.jiao;
      ctx.beginPath();
      ctx.ellipse(ex, eyeY, 9, 6.5, 0, 0, Math.PI * 2);
      ctx.fill();
      continue;
    }

    // Sclera & ink iris
    ctx.fillStyle = "#FAF6EE";
    ctx.strokeStyle = INK_TONES.jiao;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(ex - 7.5, eyeY);
    ctx.quadraticCurveTo(ex, eyeY - 4.5, ex + 7.5, eyeY);
    ctx.quadraticCurveTo(ex, eyeY + 3.5, ex - 7.5, eyeY);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = INK_TONES.jiao;
    ctx.beginPath();
    ctx.arc(ex, eyeY, 2.8, 0, Math.PI * 2);
    ctx.fill();
  }

  // Age lines if mature/elder
  if (character.age >= 42) {
    ctx.strokeStyle = hexWithAlpha(INK_TONES.dan, 0.45);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(80, 104);
    ctx.quadraticCurveTo(75, 114, 78, 120);
    ctx.moveTo(120, 104);
    ctx.quadraticCurveTo(125, 114, 122, 120);
    ctx.stroke();
  }

  // 6. Nose & Mouth
  ctx.strokeStyle = INK_TONES.nong;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(100, 93);
  ctx.lineTo(98.5, 109);
  ctx.lineTo(102.5, 110);
  ctx.stroke();

  const mouthCurve = (g.mouthStyle % 3) - 1;
  ctx.strokeStyle = character.gender === "female" ? "#A6443E" : INK_TONES.nong;
  ctx.lineWidth = character.gender === "female" ? 2 : 1.6;
  ctx.beginPath();
  ctx.moveTo(91, 121);
  ctx.quadraticCurveTo(100, 121 + mouthCurve * 2.5, 109, 121);
  ctx.stroke();

  // 7. Scars (scar_face / scar_cheek)
  if (hasScarFace || hasScarCheek) {
    ctx.strokeStyle = "#9C2F28";
    ctx.lineWidth = hasScarFace ? 2.2 : 1.6;
    ctx.beginPath();
    if (hasScarFace) {
      ctx.moveTo(108, 76);
      ctx.lineTo(124, 116);
      ctx.moveTo(112, 92);
      ctx.lineTo(118, 90);
    } else {
      ctx.moveTo(76, 103);
      ctx.lineTo(88, 116);
    }
    ctx.stroke();
  }

  // 8. Beard (male age >= 26 or beardStyle > 0)
  if (character.gender === "male" && (g.beardStyle > 0 || character.age >= 38)) {
    const beardLen =
      character.age >= 50 ? 28 : g.beardStyle >= 2 ? 20 : 12;
    ctx.fillStyle = hairColor;
    ctx.strokeStyle = INK_TONES.jiao;
    ctx.lineWidth = 1;
    // Mustache
    ctx.beginPath();
    ctx.moveTo(86, 118);
    ctx.quadraticCurveTo(100, 113, 114, 118);
    ctx.quadraticCurveTo(100, 119, 86, 118);
    ctx.fill();
    // Chin beard
    ctx.beginPath();
    ctx.moveTo(89, 130);
    ctx.quadraticCurveTo(100, 134 + beardLen, 111, 130);
    ctx.quadraticCurveTo(100, 136 + beardLen * 0.7, 89, 130);
    ctx.fill();
  }

  // 9. Front Hair & Headgear (Song Futou / Jade Crown / Topknot)
  ctx.fillStyle = hairColor;
  ctx.strokeStyle = INK_TONES.jiao;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(100 - jawWidth - 1, 84);
  ctx.quadraticCurveTo(100 - jawWidth * 0.7, 50, 100, 50);
  ctx.quadraticCurveTo(100 + jawWidth * 0.7, 50, 100 + jawWidth + 1, 84);
  ctx.quadraticCurveTo(100 + jawWidth * 0.5, 64, 100, 62);
  ctx.quadraticCurveTo(100 - jawWidth * 0.5, 64, 100 - jawWidth - 1, 84);
  ctx.closePath();
  ctx.fill();

  if (outfit.kind === "court" && character.rank >= 2) {
    // Song dynasty winged official cap (展脚幞头)
    ctx.fillStyle = "#1E1C1A";
    ctx.fillRect(69, 44, 62, 16);
    ctx.fillRect(82, 34, 36, 14);
    // Long horizontal cap wings
    ctx.fillRect(22, 46, 156, 5);
  } else {
    // Topknot / Hair bun
    ctx.fillStyle = hairColor;
    ctx.beginPath();
    ctx.ellipse(100, 44, 14, 11, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    if (hasJadeCrown || character.rank >= 3) {
      // Jade coronet / hairpin
      ctx.fillStyle = MINERAL_PIGMENTS.shilv;
      ctx.fillRect(90, 39, 20, 8);
      ctx.strokeRect(90, 39, 20, 8);
      ctx.strokeStyle = MINERAL_PIGMENTS.nijin;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(76, 43);
      ctx.lineTo(124, 43);
      ctx.stroke();
    }
  }

  // Vermilion seal stamp in bottom-right corner if core character
  if (character.isCore) {
    ctx.fillStyle = hexWithAlpha(MINERAL_PIGMENTS.zhusha, 0.85);
    ctx.fillRect(172, 206, 18, 22);
    ctx.fillStyle = PAPER_SURFACES.base;
    ctx.font = 'bold 11px "Songti SC", serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(character.name.slice(0, 1), 181, 217);
  }

  ctx.restore();
}
