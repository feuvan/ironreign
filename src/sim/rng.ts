// Deterministic Mulberry32 PRNG with snapshot getState() / setState().
// Zero external/DOM imports.

export class DeterministicRNG {
  private state: number;

  constructor(seed: number = 1) {
    // Coerce to unsigned 32-bit integer, avoiding 0 lock if needed (Mulberry32 handles 0 fine,
    // since it adds 0x6d2b79f5 every step).
    this.state = seed >>> 0;
  }

  public getState(): number {
    return this.state >>> 0;
  }

  public setState(state: number): void {
    this.state = state >>> 0;
  }

  /** Returns deterministic float in [0, 1). */
  public next(): number {
    this.state = (this.state + 0x6d2b79f5) | 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Returns deterministic integer in [min, max] inclusive. */
  public int(min: number, max: number): number {
    const lo = Math.ceil(Math.min(min, max));
    const hi = Math.floor(Math.max(min, max));
    if (lo === hi) return lo;
    return lo + Math.floor(this.next() * (hi - lo + 1));
  }

  /** Returns deterministic element from non-empty array, or undefined if empty. */
  public pick<T>(arr: readonly T[]): T | undefined {
    if (arr.length === 0) return undefined;
    const idx = Math.floor(this.next() * arr.length);
    return arr[idx];
  }

  /** Returns a new deterministically Fisher-Yates shuffled copy of arr. */
  public shuffle<T>(arr: readonly T[]): T[] {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(this.next() * (i + 1));
      const tmp = copy[i]!;
      copy[i] = copy[j]!;
      copy[j] = tmp;
    }
    return copy;
  }
}

export function hashStringToSeed(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
