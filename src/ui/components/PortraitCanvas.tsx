import React, { useEffect, useRef, useState } from "react";
import { useTranslation } from "../../i18n";
import { onArtAssetLoaded } from "../../ink/artAssets";
import { drawPortrait } from "../../ink/portraitGen";
import type { Character } from "../../sim/types";

export interface PortraitCanvasProps {
  character: Character;
  width?: number;
  height?: number;
  className?: string;
}

export const PortraitCanvas: React.FC<PortraitCanvasProps> = ({
  character,
  width = 100,
  height = 120,
  className = "",
}) => {
  const { t, i18n } = useTranslation("common");
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [artTick, setArtTick] = useState(0);

  useEffect(() => {
    return onArtAssetLoaded(() => {
      setArtTick((t) => t + 1);
    });
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawPortrait(ctx, character, width, height);
  }, [character, width, height, artTick, i18n.language]);

  return (
    <canvas
      ref={canvasRef}
      width={width}
      height={height}
      className={className}
      style={{
        width: `${width}px`,
        height: `${height}px`,
        borderRadius: "3px",
        boxShadow: "0 4px 12px rgba(0, 0, 0, 0.42)",
        flexShrink: 0,
        display: "block",
      }}
      aria-label={t("character.portraitAria", { name: character.name })}
    />
  );
};
