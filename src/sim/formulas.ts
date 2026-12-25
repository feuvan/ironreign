// Pure deterministic mathematical curve operators for Iron Reign.
// Zero external imports. Zero Math.random. Safe against NaN and Infinity.

/**
 * Clamps a numeric value to [min, max]. Falls back to min when value is non-finite.
 */
export function clamp(value: number, min: number, max: number): number {
  const safeMin = Number.isFinite(min) ? min : 0;
  const safeMax = Number.isFinite(max) ? max : safeMin;
  const lo = Math.min(safeMin, safeMax);
  const hi = Math.max(safeMin, safeMax);
  if (!Number.isFinite(value)) return lo;
  return Math.max(lo, Math.min(hi, value));
}

/**
 * Linear interpolation between a and b with t clamped to [0, 1].
 */
export function lerp(a: number, b: number, t: number): number {
  const safeA = Number.isFinite(a) ? a : 0;
  const safeB = Number.isFinite(b) ? b : safeA;
  const safeT = clamp(t, 0, 1);
  return safeA + (safeB - safeA) * safeT;
}

/**
 * Anchor-based affine scaling: clamp(baseY + (x - anchorX) * slope, min, max).
 */
export function linearScale(
  x: number,
  anchorX: number,
  baseY: number,
  slope: number,
  min?: number,
  max?: number
): number {
  const safeBase = Number.isFinite(baseY) ? baseY : 0;
  const safeAnchor = Number.isFinite(anchorX) ? anchorX : 0;
  const safeSlope = Number.isFinite(slope) ? slope : 0;
  const raw = Number.isFinite(x) ? safeBase + (x - safeAnchor) * safeSlope : safeBase;
  let out = Number.isFinite(raw) ? raw : safeBase;
  if (min !== undefined && Number.isFinite(min)) {
    out = Math.max(min, out);
  }
  if (max !== undefined && Number.isFinite(max)) {
    out = Math.min(max, out);
  }
  return out;
}

/**
 * Piecewise soft-cap curve: linear 1:1 below knee, compressed by postKneeSlope above knee,
 * optionally bounded by hardMax.
 */
export function softCap(
  x: number,
  knee: number,
  postKneeSlope: number,
  hardMax?: number
): number {
  if (!Number.isFinite(x)) return 0;
  const safeKnee = Number.isFinite(knee) ? knee : x;
  const safeSlope = Number.isFinite(postKneeSlope) ? Math.max(0, postKneeSlope) : 0;
  let out = x <= safeKnee ? x : safeKnee + (x - safeKnee) * safeSlope;
  if (hardMax !== undefined && Number.isFinite(hardMax)) {
    out = Math.min(hardMax, out);
  }
  return out;
}

/**
 * Continuous piecewise-linear curve defined by [x, y] knots.
 * Clamps to endpoint y values outside the knot domain.
 */
export function piecewiseLinear(
  x: number,
  knots: ReadonlyArray<readonly [number, number]>
): number {
  if (!knots || knots.length === 0) return 0;
  const valid: Array<readonly [number, number]> = [];
  for (const knot of knots) {
    if (Number.isFinite(knot[0]) && Number.isFinite(knot[1])) {
      valid.push(knot);
    }
  }
  if (valid.length === 0) return 0;

  let isSorted = true;
  for (let i = 1; i < valid.length; i += 1) {
    if (valid[i]![0] < valid[i - 1]![0]) {
      isSorted = false;
      break;
    }
  }
  const ordered = isSorted ? valid : valid.slice().sort((a, b) => a[0] - b[0]);

  if (!Number.isFinite(x)) return ordered[0]![1];
  if (x <= ordered[0]![0]) return ordered[0]![1];
  const last = ordered[ordered.length - 1]!;
  if (x >= last[0]) return last[1];

  for (let i = 0; i < ordered.length - 1; i += 1) {
    const [x0, y0] = ordered[i]!;
    const [x1, y1] = ordered[i + 1]!;
    if (x >= x0 && x <= x1) {
      const span = x1 - x0;
      if (span <= 0) return y1;
      return y0 + ((x - x0) / span) * (y1 - y0);
    }
  }
  return last[1];
}

/**
 * Hyperbolic diminishing returns: M * x / (x + K) for x > 0, else 0.
 */
export function diminishingReturns(
  x: number,
  halfPoint: number,
  maxAsymptote: number
): number {
  if (!Number.isFinite(x) || x <= 0) return 0;
  if (!Number.isFinite(maxAsymptote)) return 0;
  if (!Number.isFinite(halfPoint) || halfPoint <= 0) return maxAsymptote;
  const res = (maxAsymptote * x) / (x + halfPoint);
  return Number.isFinite(res) ? res : 0;
}

/**
 * Hyperbolic armor / intellect mitigation multiplier: K / (K + max(0, defense)),
 * floored at minMult and capped at 1.
 */
export function mitigationFactor(
  defense: number,
  armorConstant: number,
  minMult = 0.15
): number {
  const floor = Number.isFinite(minMult) ? clamp(minMult, 0, 1) : 0;
  if (!Number.isFinite(defense)) return 1;
  const safeDef = Math.max(0, defense);
  const k = Number.isFinite(armorConstant) && armorConstant > 0 ? armorConstant : 1;
  return clamp(k / (k + safeDef), floor, 1);
}

/**
 * Power-law scaling: coeff * max(minX, x)^exponent.
 */
export function powerScale(
  x: number,
  exponent: number,
  coeff = 1,
  minX = 0
): number {
  const safeMinX = Number.isFinite(minX) ? Math.max(0, minX) : 0;
  const base = Number.isFinite(x) ? Math.max(safeMinX, x) : safeMinX;
  const exp = Number.isFinite(exponent) ? exponent : 1;
  const c = Number.isFinite(coeff) ? coeff : 1;
  if (base === 0 && exp <= 0) return 0;
  const res = c * Math.pow(base, exp);
  return Number.isFinite(res) ? res : 0;
}

/**
 * Generalized Lanchester combat power: N^((1 + alpha) / 2) * sqrt(offense * defense).
 */
export function lanchesterPower(
  troops: number,
  unitOffense: number,
  unitDefense: number,
  alpha = 0.85
): number {
  const n = Number.isFinite(troops) ? Math.max(0, troops) : 0;
  const off = Number.isFinite(unitOffense) ? Math.max(0, unitOffense) : 0;
  const def = Number.isFinite(unitDefense) ? Math.max(0, unitDefense) : 0;
  if (n <= 0 || off <= 0 || def <= 0) return 0;
  const a = Number.isFinite(alpha) ? clamp(alpha, 0, 2) : 0.85;
  const res = Math.pow(n, (1 + a) / 2) * Math.sqrt(off * def);
  return Number.isFinite(res) ? res : 0;
}

/**
 * Exponential tier progression anchor: baseValue * growthRatio^(max(1, tier) - 1).
 */
export function exponentialTier(
  tier: number,
  baseValue: number,
  growthRatio: number
): number {
  const safeTier = Number.isFinite(tier) ? Math.max(1, tier) : 1;
  const safeBase = Number.isFinite(baseValue) ? baseValue : 0;
  const safeRatio = Number.isFinite(growthRatio) && growthRatio > 0 ? growthRatio : 1;
  const res = safeBase * Math.pow(safeRatio, safeTier - 1);
  return Number.isFinite(res) ? res : safeBase;
}

/**
 * Stepwise threshold lookup: returns the value of the highest threshold <= x, or fallback.
 */
export function stepThreshold<T>(
  x: number,
  steps: ReadonlyArray<{ readonly threshold: number; readonly value: T }>,
  fallback: T
): T {
  if (!Number.isFinite(x) || !steps || steps.length === 0) return fallback;
  let matched: { readonly threshold: number; readonly value: T } | null = null;
  for (const step of steps) {
    if (!Number.isFinite(step.threshold)) continue;
    if (x >= step.threshold && (!matched || step.threshold >= matched.threshold)) {
      matched = step;
    }
  }
  return matched ? matched.value : fallback;
}

/**
 * Numerically stable logistic win probability: P_A^k / (P_A^k + P_B^k), clamped to [minProb, maxProb].
 */
export function logisticWinProb(
  powerA: number,
  powerB: number,
  sharpness = 1.65,
  minProb = 0.02,
  maxProb = 0.98
): number {
  const lo = Number.isFinite(minProb) ? clamp(minProb, 0, 1) : 0.02;
  const hi = Number.isFinite(maxProb) ? clamp(maxProb, lo, 1) : 0.98;
  const a = Number.isFinite(powerA) ? Math.max(0, powerA) : 0;
  const b = Number.isFinite(powerB) ? Math.max(0, powerB) : 0;
  if (a === 0 && b === 0) return clamp(0.5, lo, hi);
  if (a === 0) return lo;
  if (b === 0) return hi;
  const k = Number.isFinite(sharpness) && sharpness > 0 ? sharpness : 1;
  const logOdds = clamp(k * Math.log(a / b), -60, 60);
  const prob = 1 / (1 + Math.exp(-logOdds));
  return clamp(prob, lo, hi);
}

/**
 * Standard logistic sigmoid: 1 / (1 + exp(-steepness * (x - midpoint))).
 */
export function sigmoid(x: number, midpoint = 0, steepness = 1): number {
  if (!Number.isFinite(x)) return 0.5;
  const mid = Number.isFinite(midpoint) ? midpoint : 0;
  const k = Number.isFinite(steepness) ? steepness : 1;
  const z = clamp(k * (x - mid), -60, 60);
  return 1 / (1 + Math.exp(-z));
}
