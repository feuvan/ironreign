// Frame-rate independent silk-scroll inertial momentum physics & pointer velocity tracker.
// Smooths pointer release velocity over a short sliding time window so finger-lift
// micro-jitter on mobile glass never cancels a flick gesture.

export interface VelocitySample {
  x: number;
  y: number;
  tsMs: number;
}

export class PointerVelocityTracker {
  private samples: VelocitySample[] = [];
  private readonly windowMs: number;
  private readonly maxSpeedPxPerSec: number;

  constructor(windowMs = 95, maxSpeedPxPerSec = 2200) {
    this.windowMs = windowMs;
    this.maxSpeedPxPerSec = maxSpeedPxPerSec;
  }

  reset(): void {
    this.samples.length = 0;
  }

  record(x: number, y: number, tsMs: number): void {
    this.samples.push({ x, y, tsMs });
    const cutoff = tsMs - this.windowMs - 35;
    while (this.samples.length > 2 && this.samples[0]!.tsMs < cutoff) {
      this.samples.shift();
    }
  }

  computeVelocity(releaseTsMs?: number): { vx: number; vy: number } {
    if (this.samples.length < 2) {
      return { vx: 0, vy: 0 };
    }
    const latest = this.samples[this.samples.length - 1]!;
    if (releaseTsMs !== undefined && releaseTsMs - latest.tsMs > 90) {
      // Finger paused stationary before lifting -> zero momentum
      return { vx: 0, vy: 0 };
    }

    let anchor = this.samples[0]!;
    for (let i = this.samples.length - 2; i >= 0; i--) {
      const s = this.samples[i]!;
      const age = latest.tsMs - s.tsMs;
      if (age >= 24 && age <= this.windowMs) {
        anchor = s;
        if (age >= 55) break;
      }
    }

    const dtSec = (latest.tsMs - anchor.tsMs) / 1000;
    if (dtSec <= 0.004) {
      return { vx: 0, vy: 0 };
    }

    let vx = (latest.x - anchor.x) / dtSec;
    let vy = (latest.y - anchor.y) / dtSec;
    const speed = Math.hypot(vx, vy);
    if (speed < 48) {
      return { vx: 0, vy: 0 };
    }
    if (speed > this.maxSpeedPxPerSec) {
      const scale = this.maxSpeedPxPerSec / speed;
      vx *= scale;
      vy *= scale;
    }
    return { vx, vy };
  }
}

export interface Inertial1DResult {
  pos: number;
  velocity: number;
  active: boolean;
}

export function stepInertial1D(
  pos: number,
  velocity: number,
  dtSec: number,
  minPos: number,
  maxPos: number,
  friction = 5.4,
  stopThreshold = 14
): Inertial1DResult {
  if (Math.abs(velocity) < stopThreshold) {
    return {
      pos: Math.max(minPos, Math.min(maxPos, pos)),
      velocity: 0,
      active: false,
    };
  }
  const dt = Math.min(0.08, Math.max(0.001, dtSec));
  const decay = Math.exp(-friction * dt);
  const avgVel = velocity * (1 + decay) * 0.5;
  const rawNext = pos + avgVel * dt;
  const clamped = Math.max(minPos, Math.min(maxPos, rawNext));
  const hitWall = clamped !== rawNext;
  const nextVel = hitWall ? 0 : velocity * decay;
  const active = Math.abs(nextVel) >= stopThreshold;
  return {
    pos: clamped,
    velocity: active ? nextVel : 0,
    active,
  };
}

export interface Inertial2DResult {
  x: number;
  y: number;
  vx: number;
  vy: number;
  active: boolean;
}

export function stepInertial2D(
  x: number,
  y: number,
  vx: number,
  vy: number,
  dtSec: number,
  friction = 5.2,
  stopThreshold = 14
): Inertial2DResult {
  const speed = Math.hypot(vx, vy);
  if (speed < stopThreshold) {
    return { x, y, vx: 0, vy: 0, active: false };
  }
  const dt = Math.min(0.08, Math.max(0.001, dtSec));
  const decay = Math.exp(-friction * dt);
  const avgScale = (1 + decay) * 0.5;
  const nextX = x + vx * avgScale * dt;
  const nextY = y + vy * avgScale * dt;
  const nextVx = vx * decay;
  const nextVy = vy * decay;
  const active = Math.hypot(nextVx, nextVy) >= stopThreshold;
  return {
    x: nextX,
    y: nextY,
    vx: active ? nextVx : 0,
    vy: active ? nextVy : 0,
    active,
  };
}
