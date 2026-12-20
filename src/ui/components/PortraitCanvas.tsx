import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { formatSurnameSeal, useTranslation } from "../../i18n";
import {
  getCachedArtImage,
  isAccessoryAllowedForGender,
  onArtAssetLoaded,
  resolvePortraitArtKey,
} from "../../ink/artAssets";
import { drawPortrait } from "../../ink/portraitGen";
import type { Character } from "../../sim/types";

export interface PortraitCanvasProps {
  character: Character;
  width?: number;
  height?: number;
  className?: string;
  /**
   * QA-031: optional deterministic accent tint (CSS color) overlaid on the portrait,
   * used when two on-screen combatants share the same portrait preset.
   */
  accentTint?: string | null;
}

function portraitVisualSignature(character: Character): string {
  const artKey = resolvePortraitArtKey(character);
  const g = character.portraitGene;
  const rawAcc = g?.accessory ?? "";
  const acc = isAccessoryAllowedForGender(rawAcc, character.gender) ? rawAcc : "";
  const preset = g?.portraitPreset ?? "";
  const inkTone = g?.skinTone ?? 0;
  const hasScarFace =
    character.traits.includes("scar_face") || acc === "scar" || acc === "scar_eyepatch";
  const hasScarCheek = character.traits.includes("scar_cheek");
  const hasBrokenArm =
    character.traits.includes("broken_arm") || character.traits.includes("broken_arm_master");
  const hasInternalWound = character.traits.includes("internal_wound");
  const hasEyepatch =
    acc === "eyepatch" || acc === "scar_eyepatch" || character.traits.includes("eyepatch");
  const elder = character.age >= 58 ? 1 : 0;
  const rankHigh = character.rank >= 3 ? 1 : 0;
  const sealKey = formatSurnameSeal(character.name, {
    explicitSurname: character.surname,
  }).text;
  return `${artKey}|${character.gender}|${preset}|${inkTone}|${character.track}|${character.isCore ? 1 : 0}|${rankHigh}|${elder}|${acc}|${hasScarFace ? 1 : 0}${hasScarCheek ? 1 : 0}${hasBrokenArm ? 1 : 0}${hasInternalWound ? 1 : 0}${hasEyepatch ? 1 : 0}|${sealKey}`;
}

const PortraitCanvasInner: React.FC<PortraitCanvasProps> = ({
  character,
  width = 100,
  height = 120,
  className = "",
  accentTint = null,
}) => {
  const { t, i18n } = useTranslation("common");
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const artKey = resolvePortraitArtKey(character);
  const portraitPath = `portraits/${artKey}.jpg`;
  const [artTick, setArtTick] = useState(0);
  const drawnWithImageRef = useRef(false);

  // Draw synchronously before browser paint and NEVER reallocate canvas backing store
  // unless dimensions actually changed (setting canvas.width unconditionally flashes blank!).
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;
    const targetW = Math.round(width * dpr);
    const targetH = Math.round(height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawnWithImageRef.current = Boolean(getCachedArtImage(portraitPath));
    drawPortrait(ctx, character, width, height);
    if (accentTint) {
      ctx.save();
      ctx.globalCompositeOperation = "source-atop";
      ctx.fillStyle = accentTint;
      ctx.fillRect(0, 0, width, height);
      ctx.restore();
    }
  }, [character, portraitPath, width, height, artTick, i18n.language, accentTint]);

  // Subscribe to asset load; if the portrait finished decoding in the narrow window
  // between useLayoutEffect (fallback monogram) and useEffect, trigger an immediate repaint.
  useEffect(() => {
    if (getCachedArtImage(portraitPath)) {
      if (!drawnWithImageRef.current) {
        setArtTick((tick) => tick + 1);
      }
      return;
    }
    return onArtAssetLoaded((loadedPath) => {
      if (loadedPath === portraitPath) {
        setArtTick((tick) => tick + 1);
      }
    });
  }, [portraitPath, artTick]);

  return (
    <canvas
      ref={canvasRef}
      className={className}
      style={{
        width: `${width}px`,
        height: `${height}px`,
        borderRadius: "3px",
        boxShadow: "0 4px 12px rgba(0, 0, 0, 0.42)",
        flexShrink: 0,
        display: "block",
        backgroundColor: "#1a1612",
      }}
      aria-label={t("character.portraitAria", { name: character.name })}
    />
  );
};

export const PortraitCanvas = React.memo(PortraitCanvasInner, (prev, next) => {
  return (
    prev.width === next.width &&
    prev.height === next.height &&
    prev.className === next.className &&
    (prev.accentTint ?? null) === (next.accentTint ?? null) &&
    prev.character.name === next.character.name &&
    portraitVisualSignature(prev.character) === portraitVisualSignature(next.character)
  );
});
