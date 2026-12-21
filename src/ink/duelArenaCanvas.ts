// Romance of the Three Kingdoms IX (三国志9) style side-by-side ink-wash duel arena renderer.
// Pure presentation-layer Canvas2D renderer — reads state from src/sim/duel.ts without mutating sim.

import type { DuelBoutExchange, DuelMode, DuelPolicy } from "../sim/duel";
import type { Character } from "../sim/types";
import { getSceneArt, resolvePortraitArtKey } from "./artAssets";
import { canvasFont } from "./canvasFonts";
import { drawFeiBaiStroke } from "./paperShader";

export interface San9ShockwaveRing {
  cx: number;
  cy: number;
  maxRadius: number;
  color: string;
  life: number;
  maxLife: number;
}

export interface San9Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  color: string;
  size: number;
}

export interface San9SlashArc {
  cx: number;
  cy: number;
  angle: number;
  radius: number;
  color: string;
  life: number;
  maxLife: number;
  heavy: boolean;
}

export interface San9PopupText {
  x: number;
  y: number;
  vy: number;
  text: string;
  subtext?: string;
  color: string;
  life: number;
  maxLife: number;
  scale: number;
}

export interface San9ArenaAnimState {
  playerLunge: number; // 0..1 forward lunge
  enemyLunge: number;  // 0..1 forward lunge
  playerRecoil: number; // 0..1 hit knockback
  enemyRecoil: number;  // 0..1 hit knockback
  playerFlash: number;  // 0..1 hit flash
  enemyFlash: number;   // 0..1 hit flash
  shake: number;        // pixels of camera shake
  hitstopSec: number;   // freeze-frame duration on heavy impact
  finisherBanner: {
    actor: "player" | "enemy";
    skillName: string;
    life: number;
    maxLife: number;
  } | null;
  clashSeal: {
    text: string;
    tone: "gold" | "crimson";
    life: number;
    maxLife: number;
  } | null;
  shockwaves: San9ShockwaveRing[];
  sparks: San9Spark[];
  slashes: San9SlashArc[];
  popups: San9PopupText[];
}

export function createSan9ArenaAnimState(): San9ArenaAnimState {
  return {
    playerLunge: 0,
    enemyLunge: 0,
    playerRecoil: 0,
    enemyRecoil: 0,
    playerFlash: 0,
    enemyFlash: 0,
    shake: 0,
    hitstopSec: 0,
    finisherBanner: null,
    clashSeal: null,
    shockwaves: [],
    sparks: [],
    slashes: [],
    popups: [],
  };
}

export function triggerSan9ExchangeVfx(
  anim: San9ArenaAnimState,
  ex: DuelBoutExchange,
  width: number,
  height: number,
  labels: {
    critPrefix: string;
    counterTag: string;
    guardBreakTag: string;
    healTag: string;
    clashCounterSeal?: string;
    clashBreakSeal?: string;
  },
  reducedMotion = false
): void {
  const cy = height * 0.54;
  const cx = width * 0.5;
  const leftX = width * 0.28;
  const rightX = width * 0.72;

  if (ex.kind === "heal") {
    anim.popups.push({
      x: ex.actor === "player" ? leftX : rightX,
      y: cy - 42,
      vy: -28,
      text: `+${ex.heal ?? 0}`,
      subtext: ex.skillName ?? labels.healTag,
      color: "#5eead4",
      life: 0,
      maxLife: 1.15,
      scale: 1.15,
    });
    for (let i = 0; i < 16; i += 1) {
      const a = (Math.PI * 2 * i) / 16;
      anim.sparks.push({
        x: ex.actor === "player" ? leftX : rightX,
        y: cy,
        vx: Math.cos(a) * (40 + (i % 4) * 18),
        vy: Math.sin(a) * (40 + (i % 3) * 16) - 25,
        life: 0,
        maxLife: 0.65,
        color: i % 2 === 0 ? "#6ee7b7" : "#f4d388",
        size: 3.5,
      });
    }
    return;
  }

  if (ex.kind === "ko") {
    anim.shake = reducedMotion ? 0 : 13;
    anim.hitstopSec = reducedMotion ? 0 : 0.08;
    anim.shockwaves.push({
      cx,
      cy: cy - 6,
      maxRadius: Math.min(135, width * 0.28),
      color: "#ef4444",
      life: 0,
      maxLife: 0.48,
    });
    return;
  }

  const isPlayerActor = ex.actor === "player";
  if (isPlayerActor) {
    anim.playerLunge = 1;
    anim.enemyRecoil = ex.kind === "finisher" ? 1 : 0.72;
    anim.enemyFlash = 1;
  } else {
    anim.enemyLunge = 1;
    anim.playerRecoil = ex.kind === "finisher" ? 1 : 0.72;
    anim.playerFlash = 1;
  }

  const isHeavy = ex.kind === "finisher" || Boolean(ex.crit) || ex.kind === "guard_break" || ex.kind === "counter";
  anim.shake = reducedMotion ? 0 : ex.kind === "finisher" ? 12 : isHeavy ? 7.5 : 4;
  if (!reducedMotion) {
    if (ex.kind === "finisher") {
      anim.hitstopSec = Math.max(anim.hitstopSec, 0.076);
    } else if (isHeavy) {
      anim.hitstopSec = Math.max(anim.hitstopSec, 0.046);
    }
  }

  const hitX = isPlayerActor ? cx + width * 0.14 : cx - width * 0.14;
  anim.shockwaves.push({
    cx: hitX,
    cy: cy - 6,
    maxRadius: ex.kind === "finisher" ? 112 : isHeavy ? 76 : 48,
    color: ex.kind === "finisher" ? "#f6c963" : isPlayerActor ? "#f2cf84" : "#f87171",
    life: 0,
    maxLife: ex.kind === "finisher" ? 0.46 : 0.32,
  });
  if (ex.kind === "counter" && labels.clashCounterSeal) {
    anim.clashSeal = {
      text: labels.clashCounterSeal,
      tone: isPlayerActor ? "gold" : "crimson",
      life: 0,
      maxLife: 0.78,
    };
  } else if (ex.kind === "guard_break" && labels.clashBreakSeal) {
    anim.clashSeal = {
      text: labels.clashBreakSeal,
      tone: isPlayerActor ? "gold" : "crimson",
      life: 0,
      maxLife: 0.78,
    };
  }
  const slashColor =
    ex.kind === "finisher"
      ? "#f6c963"
      : ex.kind === "counter"
      ? "#7dd3fc"
      : ex.kind === "guard_break"
      ? "#c084fc"
      : isPlayerActor
      ? "#f5e6c4"
      : "#f87171";

  anim.slashes.push({
    cx: hitX,
    cy: cy - 8,
    angle: isPlayerActor ? -0.55 : Math.PI + 0.55,
    radius: ex.kind === "finisher" ? 96 : 66,
    color: slashColor,
    life: 0,
    maxLife: ex.kind === "finisher" ? 0.52 : 0.36,
    heavy: isHeavy,
  });
  if (isHeavy) {
    anim.slashes.push({
      cx: hitX,
      cy: cy + 6,
      angle: isPlayerActor ? 0.45 : Math.PI - 0.45,
      radius: ex.kind === "finisher" ? 84 : 52,
      color: "#c2352c",
      life: 0,
      maxLife: 0.42,
      heavy: true,
    });
  }

  const sparkCount = ex.kind === "finisher" ? 28 : isHeavy ? 18 : 12;
  for (let i = 0; i < sparkCount; i += 1) {
    const spread = ((i / sparkCount) - 0.5) * Math.PI * 1.4;
    const baseDir = isPlayerActor ? 0 : Math.PI;
    const speed = (ex.kind === "finisher" ? 190 : 125) + (i % 5) * 32;
    anim.sparks.push({
      x: cx + (isPlayerActor ? 22 : -22),
      y: cy - 8 + ((i % 3) - 1) * 14,
      vx: Math.cos(baseDir + spread) * speed,
      vy: Math.sin(baseDir + spread) * speed - 35,
      life: 0,
      maxLife: 0.38 + (i % 4) * 0.08,
      color:
        i % 3 === 0 ? "#fde68a" : i % 3 === 1 ? "#ef4444" : "#f8fafc",
      size: ex.kind === "finisher" ? 4 : 2.8,
    });
  }

  const willShowFinisherBanner = ex.kind === "finisher" && Boolean(ex.skillName);
  const subtext =
    ex.kind === "finisher"
      ? willShowFinisherBanner
        ? undefined
        : ex.skillName
      : ex.kind === "counter"
      ? labels.counterTag
      : ex.kind === "guard_break"
      ? labels.guardBreakTag
      : undefined;

  anim.popups.push({
    x: isPlayerActor ? rightX - 14 : leftX + 14,
    y: cy - 58,
    vy: -34,
    text: ex.crit ? `${labels.critPrefix}-${ex.damage}` : `-${ex.damage}`,
    subtext,
    color: ex.kind === "finisher" ? "#fde047" : ex.crit ? "#ffb35c" : "#ffc2b8",
    life: 0,
    maxLife: 1.05,
    scale: ex.kind === "finisher" ? 1.38 : ex.crit ? 1.2 : 1.0,
  });

  if (ex.kind === "finisher" && ex.skillName) {
    anim.finisherBanner = {
      actor: ex.actor,
      skillName: ex.skillName,
      life: 0,
      maxLife: 0.95,
    };
  }
}

export function stepSan9ArenaAnim(anim: San9ArenaAnimState, dtSec: number): void {
  const dt = Math.min(0.05, Math.max(0.001, dtSec));
  const decay = (v: number, rate: number) => Math.max(0, v - dt * rate);

  if (anim.hitstopSec > 0) {
    anim.hitstopSec = Math.max(0, anim.hitstopSec - dt);
    // Keep camera micro-vibration alive during hitstop while locking pose & blade flash at peak!
    return;
  }

  anim.playerLunge = decay(anim.playerLunge, 4.2);
  anim.enemyLunge = decay(anim.enemyLunge, 4.2);
  anim.playerRecoil = decay(anim.playerRecoil, 3.6);
  anim.enemyRecoil = decay(anim.enemyRecoil, 3.6);
  anim.playerFlash = decay(anim.playerFlash, 4.5);
  anim.enemyFlash = decay(anim.enemyFlash, 4.5);
  anim.shake = decay(anim.shake, 28);

  if (anim.finisherBanner) {
    anim.finisherBanner.life += dt;
    if (anim.finisherBanner.life >= anim.finisherBanner.maxLife) {
      anim.finisherBanner = null;
    }
  }

  if (anim.clashSeal) {
    anim.clashSeal.life += dt;
    if (anim.clashSeal.life >= anim.clashSeal.maxLife) {
      anim.clashSeal = null;
    }
  }

  for (let i = anim.shockwaves.length - 1; i >= 0; i -= 1) {
    const sw = anim.shockwaves[i]!;
    sw.life += dt;
    if (sw.life >= sw.maxLife) anim.shockwaves.splice(i, 1);
  }

  for (let i = anim.sparks.length - 1; i >= 0; i -= 1) {
    const s = anim.sparks[i]!;
    s.life += dt;
    s.x += s.vx * dt;
    s.y += s.vy * dt;
    s.vy += 260 * dt;
    if (s.life >= s.maxLife) anim.sparks.splice(i, 1);
  }

  for (let i = anim.slashes.length - 1; i >= 0; i -= 1) {
    const sl = anim.slashes[i]!;
    sl.life += dt;
    if (sl.life >= sl.maxLife) anim.slashes.splice(i, 1);
  }

  for (let i = anim.popups.length - 1; i >= 0; i -= 1) {
    const p = anim.popups[i]!;
    p.life += dt;
    p.y += p.vy * dt;
    p.vy *= 0.96;
    if (p.life >= p.maxLife) anim.popups.splice(i, 1);
  }
}

/** QA-031: true when both combatants would render the exact same painted portrait. */
export function sharesDuelPortrait(
  a: Character | null | undefined,
  b: Character | null | undefined
): boolean {
  if (!a || !b || a.id === b.id) return false;
  return resolvePortraitArtKey(a) === resolvePortraitArtKey(b);
}

/**
 * QA-031: deterministic, character-specific accent tint (CSS rgba string) used to
 * visually differentiate two combatants that share the same portrait preset.
 */
export function getDuelPortraitAccent(charId: string): string {
  let h = 2166136261;
  for (let i = 0; i < charId.length; i += 1) {
    h ^= charId.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const hue = (h >>> 0) % 360;
  return `hsla(${hue}, 62%, 46%, 0.26)`;
}

const POLICY_AURA: Record<DuelPolicy, string> = {
  aggressive: "#d94b3d",
  defensive: "#3b9b7d",
  focus: "#e5b84b",
  feint: "#a77cf0",
};

export interface RenderSan9ArenaOptions {
  width: number;
  height: number;
  timeSec: number;
  mode: DuelMode;
  isBattleCutIn: boolean;
  playerName: string;
  enemyName: string;
  playerPolicy: DuelPolicy;
  enemyPolicy: DuelPolicy;
  playerPolicyLabel: string;
  enemyPolicyLabel: string;
  momentumPlayerLabel?: string;
  momentumEnemyLabel?: string;
  playerImg: HTMLImageElement | null;
  enemyImg: HTMLImageElement | null;
  /** Optional deterministic tint overlays (set when both fighters share a portrait preset). */
  playerTint?: string | null;
  enemyTint?: string | null;
  momentum: number; // -100..+100
  bout: number;
  playerHpRatio?: number;
  enemyHpRatio?: number;
  reducedMotion?: boolean;
  anim: San9ArenaAnimState;
}

function drawPortraitMedallion(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  img: HTMLImageElement | null,
  name: string,
  auraColor: string,
  facingRight: boolean,
  flash: number,
  lunge: number,
  recoil: number,
  policyLabel: string,
  timeSec: number,
  tint: string | null = null
): void {
  ctx.save();
  ctx.translate(x, y);
  const tiltDir = facingRight ? 1 : -1;
  const tiltRad =
    Math.sin(lunge * Math.PI) * 0.115 * tiltDir -
    Math.sin(recoil * Math.PI) * 0.085 * tiltDir;
  const dynScale = 1 + Math.sin(lunge * Math.PI) * 0.065;
  ctx.scale(dynScale, dynScale);

  // Outer pulsing aura
  const pulse = 0.85 + Math.sin(timeSec * 3.4) * 0.15;
  const grad = ctx.createRadialGradient(0, 0, r * 0.72, 0, 0, r * 1.44);
  grad.addColorStop(0, `${auraColor}66`);
  grad.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(0, 0, r * 1.44 * pulse, 0, Math.PI * 2);
  ctx.fill();

  // Dynamic ink-brush weapon arc extending toward center
  ctx.save();
  ctx.rotate(tiltRad);
  ctx.strokeStyle = auraColor;
  ctx.lineWidth = 4 + lunge * 2;
  ctx.globalAlpha = 0.78;
  ctx.beginPath();
  if (facingRight) {
    ctx.arc(r * 0.25, 0, r * 1.14, -0.78, 0.78);
  } else {
    ctx.arc(-r * 0.25, 0, r * 1.14, Math.PI - 0.78, Math.PI + 0.78);
  }
  ctx.stroke();

  // Portrait circle clip
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.closePath();
  ctx.fillStyle = "#1c1713";
  ctx.fill();
  ctx.clip();

  if (img && img.complete && img.naturalWidth > 0) {
    const scale = Math.max((r * 2) / img.naturalWidth, (r * 2) / img.naturalHeight);
    const dw = img.naturalWidth * scale;
    const dh = img.naturalHeight * scale;
    if (!facingRight) {
      // QA-031: mirror the right-side opponent so both fighters face the centre line.
      ctx.save();
      ctx.scale(-1, 1);
      ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
      ctx.restore();
    } else {
      ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
    }
  } else {
    ctx.fillStyle = "#f2e5cf";
    ctx.font = canvasFont("700", Math.round(r * 0.65));
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(name.slice(0, 1), 0, 0);
  }

  if (tint) {
    ctx.save();
    ctx.globalCompositeOperation = "source-atop";
    ctx.fillStyle = tint;
    ctx.fillRect(-r, -r, r * 2, r * 2);
    ctx.restore();
  }

  if (flash > 0.02) {
    ctx.fillStyle = `rgba(255, 224, 185, ${flash * 0.68})`;
    ctx.fillRect(-r, -r, r * 2, r * 2);
  }
  ctx.restore();

  // Double gold & obsidian frame
  ctx.strokeStyle = "#d9b773";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = auraColor;
  ctx.lineWidth = 1.7;
  ctx.beginPath();
  ctx.arc(0, 0, r + 4.5, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // Policy seal badge below portrait (stays upright)
  const badgeW = Math.max(66, policyLabel.length * 14 + 22);
  const badgeH = 22;
  const bx = -badgeW / 2;
  const by = r + 10;
  ctx.fillStyle = "rgba(18, 14, 11, 0.88)";
  ctx.strokeStyle = auraColor;
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.roundRect(bx, by, badgeW, badgeH, 4);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = "#f5ead6";
  ctx.font = canvasFont("700", 11.5);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(policyLabel, 0, by + badgeH / 2 + 0.5);

  ctx.restore();
}

export function renderSan9DuelArena(
  ctx: CanvasRenderingContext2D,
  opts: RenderSan9ArenaOptions
): void {
  const { width, height, timeSec, anim, momentum } = opts;
  ctx.save();
  ctx.clearRect(0, 0, width, height);

  // Camera shake offset (suppressed under reducedMotion)
  if (!opts.reducedMotion && anim.shake > 0.2) {
    const sx = Math.sin(timeSec * 92) * anim.shake;
    const sy = Math.cos(timeSec * 76) * anim.shake * 0.55;
    ctx.translate(sx, sy);
  }

  // 1. Backdrop painted arena art
  const bg = getSceneArt(opts.isBattleCutIn ? "battle_field" : "duel_arena");
  if (bg && bg.complete && bg.naturalWidth > 0) {
    const scale = Math.max(width / bg.naturalWidth, height / bg.naturalHeight);
    const dw = bg.naturalWidth * scale;
    const dh = bg.naturalHeight * scale;
    ctx.drawImage(bg, (width - dw) / 2, (height - dh) / 2, dw, dh);
  } else {
    const fallback = ctx.createLinearGradient(0, 0, 0, height);
    fallback.addColorStop(0, "#231d18");
    fallback.addColorStop(1, "#3b3025");
    ctx.fillStyle = fallback;
    ctx.fillRect(0, 0, width, height);
  }

  // Atmospheric ink vignette & mode tint
  const veil = ctx.createLinearGradient(0, 0, 0, height);
  if (opts.mode === "night_raid") {
    veil.addColorStop(0, "rgba(10, 14, 28, 0.72)");
    veil.addColorStop(0.55, "rgba(14, 18, 34, 0.42)");
    veil.addColorStop(1, "rgba(8, 10, 20, 0.85)");
  } else if (opts.isBattleCutIn) {
    veil.addColorStop(0, "rgba(28, 14, 10, 0.62)");
    veil.addColorStop(0.55, "rgba(24, 16, 12, 0.34)");
    veil.addColorStop(1, "rgba(18, 12, 10, 0.82)");
  } else {
    veil.addColorStop(0, "rgba(20, 16, 12, 0.56)");
    veil.addColorStop(0.55, "rgba(24, 19, 14, 0.28)");
    veil.addColorStop(1, "rgba(16, 12, 9, 0.78)");
  }
  ctx.fillStyle = veil;
  ctx.fillRect(0, 0, width, height);

  // Subtle low-HP crimson peril pulse on either side
  if ((opts.playerHpRatio ?? 1) < 0.32 && !opts.reducedMotion) {
    const perilPulse = 0.16 + Math.sin(timeSec * 5.2) * 0.08;
    const g = ctx.createLinearGradient(0, 0, width * 0.42, 0);
    g.addColorStop(0, `rgba(188, 32, 24, ${perilPulse})`);
    g.addColorStop(1, "rgba(188, 32, 24, 0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, width * 0.42, height);
  }
  if ((opts.enemyHpRatio ?? 1) < 0.32 && !opts.reducedMotion) {
    const perilPulse = 0.16 + Math.sin(timeSec * 5.2 + 1.4) * 0.08;
    const g = ctx.createLinearGradient(width, 0, width * 0.58, 0);
    g.addColorStop(0, `rgba(188, 32, 24, ${perilPulse})`);
    g.addColorStop(1, "rgba(188, 32, 24, 0)");
    ctx.fillStyle = g;
    ctx.fillRect(width * 0.58, 0, width * 0.42, height);
  }

  // 2. Ground duel floor horizon & Momentum Tug-of-War Ink Ribbon
  const floorY = height * 0.84;
  ctx.strokeStyle = "rgba(214, 178, 104, 0.35)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(28, floorY);
  ctx.lineTo(width - 28, floorY);
  ctx.stroke();

  const barW = Math.min(340, width * 0.52);
  const barX = (width - barW) / 2;
  const barY = floorY + 9;
  const ratio = (momentum + 100) / 200; // 0..1
  ctx.fillStyle = "rgba(18, 14, 11, 0.82)";
  ctx.fillRect(barX, barY, barW, 6);
  ctx.fillStyle = "#d99b38";
  ctx.fillRect(barX, barY, barW * ratio, 6);
  ctx.fillStyle = "#b93832";
  ctx.fillRect(barX + barW * ratio, barY, barW * (1 - ratio), 6);
  // Center midpoint tick
  ctx.fillStyle = "rgba(255, 245, 219, 0.55)";
  ctx.fillRect(barX + barW * 0.5 - 0.75, barY - 2, 1.5, 10);
  // Active momentum marker
  const markerX = barX + barW * ratio;
  ctx.fillStyle = "#fff5db";
  ctx.beginPath();
  ctx.arc(markerX, barY + 3, 4.5, 0, Math.PI * 2);
  ctx.fill();

  if (opts.momentumPlayerLabel || opts.momentumEnemyLabel) {
    ctx.save();
    ctx.font = canvasFont("700", 10.5);
    ctx.textBaseline = "middle";
    if (opts.momentumPlayerLabel) {
      ctx.fillStyle = "#f2cf7a";
      ctx.textAlign = "right";
      ctx.fillText(opts.momentumPlayerLabel, barX - 8, barY + 3);
    }
    if (opts.momentumEnemyLabel) {
      ctx.fillStyle = "#f8a69a";
      ctx.textAlign = "left";
      ctx.fillText(opts.momentumEnemyLabel, barX + barW + 8, barY + 3);
    }
    ctx.restore();
  }

  // 3. Drifting ambient ink-ash particles
  const ambientTime = opts.reducedMotion ? 0 : timeSec;
  ctx.fillStyle = opts.mode === "night_raid" ? "rgba(180,210,255,0.28)" : "rgba(242,208,136,0.24)";
  for (let i = 0; i < 14; i += 1) {
    const px = ((i * 97 + ambientTime * (14 + (i % 4) * 5)) % (width + 40)) - 20;
    const py = ((i * 53 + Math.sin(ambientTime + i) * 18) % (height * 0.78)) + 16;
    ctx.beginPath();
    ctx.arc(px, py, 1.3 + (i % 2) * 0.9, 0, Math.PI * 2);
    ctx.fill();
  }

  // 4. Center crossed swords subtle emblem
  const centerX = width * 0.5;
  const centerY = height * 0.46;
  ctx.save();
  ctx.translate(centerX, centerY);
  ctx.strokeStyle = "rgba(229, 188, 110, 0.22)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(-22, -22);
  ctx.lineTo(22, 22);
  ctx.moveTo(22, -22);
  ctx.lineTo(-22, 22);
  ctx.stroke();
  ctx.restore();

  // 5. Left & Right Warrior Medallions with lunge / recoil kinematics
  const radius = Math.max(36, Math.min(58, Math.min(width * 0.105, height * 0.24)));
  const shift = (momentum / 100) * Math.min(28, width * 0.04);
  const idleBob = opts.reducedMotion ? 0 : Math.sin(timeSec * 2.6) * 2.5;
  const dashDist = Math.min(110, width * 0.19);

  const leftX =
    width * 0.25 +
    shift +
    Math.sin(anim.playerLunge * Math.PI) * dashDist -
    Math.sin(anim.playerRecoil * Math.PI) * 24;
  const rightX =
    width * 0.75 +
    shift -
    Math.sin(anim.enemyLunge * Math.PI) * dashDist +
    Math.sin(anim.enemyRecoil * Math.PI) * 24;
  const leftY = height * 0.46 + idleBob;
  const rightY = height * 0.46 - idleBob;

  drawPortraitMedallion(
    ctx,
    leftX,
    leftY,
    radius,
    opts.playerImg,
    opts.playerName,
    POLICY_AURA[opts.playerPolicy],
    true,
    anim.playerFlash,
    anim.playerLunge,
    anim.playerRecoil,
    opts.playerPolicyLabel,
    timeSec,
    opts.playerTint ?? null
  );

  drawPortraitMedallion(
    ctx,
    rightX,
    rightY,
    radius,
    opts.enemyImg,
    opts.enemyName,
    POLICY_AURA[opts.enemyPolicy],
    false,
    anim.enemyFlash,
    anim.enemyLunge,
    anim.enemyRecoil,
    opts.enemyPolicyLabel,
    timeSec + 1.2,
    opts.enemyTint ?? null
  );

  // 5.5 Clash Shockwave Rings
  for (const sw of anim.shockwaves) {
    const p = sw.life / sw.maxLife;
    const ease = 1 - Math.pow(1 - p, 2.5);
    const alpha = Math.max(0, (1 - p) * 0.82);
    const rad = 10 + ease * sw.maxRadius;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = sw.color;
    ctx.lineWidth = Math.max(1.2, 4.2 * (1 - p * 0.7));
    ctx.beginPath();
    ctx.arc(sw.cx, sw.cy, rad, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // 6. Tapered FeiBai Calligraphic Blade Slash Arcs
  for (const sl of anim.slashes) {
    const tNorm = sl.life / sl.maxLife;
    const alpha = Math.max(0, 1 - tNorm);
    const dynRad = sl.radius * (0.78 + tNorm * 0.34);
    const pts: Array<{ x: number; y: number }> = [];
    const segs = 12;
    const sweepStart = -1.02;
    const sweepEnd = 1.02;
    for (let i = 0; i <= segs; i++) {
      const a = sl.angle + sweepStart + ((sweepEnd - sweepStart) * i) / segs;
      pts.push({
        x: sl.cx + Math.cos(a) * dynRad,
        y: sl.cy + Math.sin(a) * dynRad,
      });
    }
    // Dark ink under-wash for Song brush depth
    drawFeiBaiStroke(
      ctx,
      pts,
      "#16120e",
      (sl.heavy ? 12.5 : 8) * (1 - tNorm * 0.45),
      alpha * 0.55
    );
    // Luminous blade core stroke
    drawFeiBaiStroke(
      ctx,
      pts,
      sl.color,
      (sl.heavy ? 8.5 : 5.2) * (1 - tNorm * 0.45),
      alpha
    );
  }

  // 7. Metallic sparks & ink droplets
  for (const s of anim.sparks) {
    const alpha = Math.max(0, 1 - s.life / s.maxLife);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = s.color;
    ctx.beginPath();
    ctx.arc(s.x, s.y, s.size * alpha + 0.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // 8. Dramatic Finisher Calligraphy Top Lacquer Scroll (0px portrait forehead overlap)
  if (anim.finisherBanner) {
    const b = anim.finisherBanner;
    const p = b.life / b.maxLife;
    const alpha = p < 0.15 ? p / 0.15 : p > 0.78 ? (1 - p) / 0.22 : 1;
    const bandY = 6;
    const bandH = 30;
    const title = `【${b.skillName}】`;
    let fontSize = width < 420 ? 17 : width < 560 ? 18 : 19;

    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));

    // Measure text and adaptively fit within 17..19px range before applying maxWidth
    ctx.font = canvasFont("900", fontSize);
    const maxTextW = Math.max(120, width - 56);
    while (fontSize > 17 && ctx.measureText(title).width > maxTextW) {
      fontSize -= 1;
      ctx.font = canvasFont("900", fontSize);
    }
    const textW = Math.min(maxTextW, ctx.measureText(title).width);
    const scrollW = Math.min(width - 16, Math.max(textW + 58, width * 0.56));
    const scrollX = (width - scrollW) * 0.5;

    // Black-lacquer tapered scroll band with subtle actor crimson-gold core glow
    const grad = ctx.createLinearGradient(scrollX, bandY, scrollX + scrollW, bandY);
    if (b.actor === "player") {
      grad.addColorStop(0, "rgba(18, 13, 10, 0)");
      grad.addColorStop(0.14, "rgba(22, 16, 12, 0.94)");
      grad.addColorStop(0.5, "rgba(116, 28, 22, 0.96)");
      grad.addColorStop(0.86, "rgba(22, 16, 12, 0.94)");
      grad.addColorStop(1, "rgba(18, 13, 10, 0)");
    } else {
      grad.addColorStop(0, "rgba(18, 13, 10, 0)");
      grad.addColorStop(0.14, "rgba(20, 14, 14, 0.94)");
      grad.addColorStop(0.5, "rgba(82, 20, 24, 0.96)");
      grad.addColorStop(0.86, "rgba(20, 14, 14, 0.94)");
      grad.addColorStop(1, "rgba(18, 13, 10, 0)");
    }
    ctx.fillStyle = grad;
    ctx.fillRect(scrollX, bandY, scrollW, bandH);

    // Tapered mud-gold top & bottom stele hairlines
    const borderGrad = ctx.createLinearGradient(scrollX, bandY, scrollX + scrollW, bandY);
    borderGrad.addColorStop(0, "rgba(242, 206, 124, 0)");
    borderGrad.addColorStop(0.18, "rgba(242, 206, 124, 0.88)");
    borderGrad.addColorStop(0.5, "rgba(255, 228, 162, 0.96)");
    borderGrad.addColorStop(0.82, "rgba(242, 206, 124, 0.88)");
    borderGrad.addColorStop(1, "rgba(242, 206, 124, 0)");
    ctx.strokeStyle = borderGrad;
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(scrollX, bandY);
    ctx.lineTo(scrollX + scrollW, bandY);
    ctx.moveTo(scrollX, bandY + bandH);
    ctx.lineTo(scrollX + scrollW, bandY + bandH);
    ctx.stroke();

    // Subtle flanking Song gold diamond finials
    const midY = bandY + bandH * 0.5;
    const finialOffset = Math.min(scrollW * 0.5 - 12, textW * 0.5 + 16);
    if (finialOffset > textW * 0.5 + 6) {
      ctx.fillStyle = "#f4cf7a";
      for (const side of [-1, 1]) {
        const fx = width * 0.5 + side * finialOffset;
        ctx.beginPath();
        ctx.moveTo(fx, midY - 3.2);
        ctx.lineTo(fx + 3.2, midY);
        ctx.lineTo(fx, midY + 3.2);
        ctx.lineTo(fx - 3.2, midY);
        ctx.closePath();
        ctx.fill();
      }
    }

    ctx.fillStyle = "#fff5d8";
    ctx.font = canvasFont("900", fontSize);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.shadowColor = "rgba(0, 0, 0, 0.9)";
    ctx.shadowBlur = 5;
    ctx.fillText(title, width * 0.5, midY + 0.5, maxTextW);
    ctx.restore();
  }

  // 8.5 Center Counter / Guard-Break Vermilion Seal Callout
  if (anim.clashSeal && !anim.finisherBanner) {
    const cs = anim.clashSeal;
    const p = cs.life / cs.maxLife;
    const alpha = p < 0.12 ? p / 0.12 : p > 0.72 ? (1 - p) / 0.28 : 1;
    const popScale = p < 0.16 ? 1.28 - (p / 0.16) * 0.28 : 1;
    ctx.save();
    ctx.translate(width * 0.5, height * 0.2);
    ctx.scale(popScale, popScale);
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    ctx.font = canvasFont("800", 13.5);
    const tw = Math.max(76, Math.ceil(ctx.measureText(cs.text).width) + 22);
    const th = 26;
    ctx.fillStyle = cs.tone === "gold" ? "rgba(154, 34, 26, 0.94)" : "rgba(38, 22, 18, 0.94)";
    ctx.strokeStyle = cs.tone === "gold" ? "#f6d58e" : "#f89b8e";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.roundRect(-tw * 0.5, -th * 0.5, tw, th, 4);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#fff6e5";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(cs.text, 0, 0.5);
    ctx.restore();
  }

  // 9. Floating damage / parry / heal callout numbers
  for (const pop of anim.popups) {
    const tNorm = pop.life / pop.maxLife;
    const alpha = tNorm > 0.7 ? (1 - tNorm) / 0.3 : 1;
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.shadowColor = "rgba(0,0,0,0.92)";
    ctx.shadowBlur = 5;
    ctx.lineJoin = "round";
    ctx.font = canvasFont("900", Math.round(22 * pop.scale));
    ctx.strokeStyle = "rgba(14, 10, 8, 0.96)";
    ctx.lineWidth = 4.5;
    ctx.strokeText(pop.text, pop.x, pop.y);
    ctx.fillStyle = pop.color;
    ctx.fillText(pop.text, pop.x, pop.y);
    if (pop.subtext) {
      ctx.font = canvasFont("700", 12);
      ctx.lineWidth = 3.2;
      ctx.strokeText(pop.subtext, pop.x, pop.y - 21);
      ctx.fillStyle = "#fff2d4";
      ctx.fillText(pop.subtext, pop.x, pop.y - 21);
    }
    ctx.restore();
  }

  ctx.restore();
}
