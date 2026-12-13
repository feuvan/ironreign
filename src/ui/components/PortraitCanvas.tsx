import React, { useEffect, useRef } from "react";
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
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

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
  }, [character, width, height]);

  return (
    <canvas
      ref={canvasRef}
      width={width}
      height={height}
      className={className}
      style={{
        width: `${width}px`,
        height: `${height}px`,
        border: "1px solid rgba(43, 37, 31, 0.45)",
        flexShrink: 0,
        display: "block",
      }}
      aria-label={`${character.name}立绘`}
    />
  );
};
