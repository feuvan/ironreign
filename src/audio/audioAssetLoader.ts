// Lazy audio asset loader with in-flight promise deduplication, bounded BGM/ambience LRU caches,
// pinned-entry protection, failure isolation, and idle prefetch scheduling.

import { resolveAudioAssetUrl } from "./audioManifest";

export type AssetPoolKind = "bgm" | "ambience" | "sfx";

export interface AudioAssetLoaderOptions {
  maxBgmEntries?: number;
  /** Max decoded ambience beds kept in memory (default 3, min 1). Pinned entries are never evicted. */
  maxAmbienceEntries?: number;
  fetcher?: (url: string) => Promise<ArrayBuffer | null>;
}

const FAILED_COOLDOWN_MS = 15_000;

export class AudioAssetLoader {
  private readonly maxBgmEntries: number;
  private readonly maxAmbienceEntries: number;
  private readonly customFetcher?: (url: string) => Promise<ArrayBuffer | null>;

  // Insertion-ordered Maps used as LRU caches (most recently used at the end)
  private readonly bgmCache = new Map<string, AudioBuffer>();
  private readonly ambienceCache = new Map<string, AudioBuffer>();
  private readonly sfxCache = new Map<string, AudioBuffer>();
  private readonly pinnedKeys = new Set<string>();
  private readonly inFlight = new Map<string, Promise<AudioBuffer | null>>();
  private readonly failedUntil = new Map<string, number>();

  constructor(options: AudioAssetLoaderOptions = {}) {
    this.maxBgmEntries = Math.max(2, options.maxBgmEntries ?? 5);
    this.maxAmbienceEntries = Math.max(1, Math.floor(options.maxAmbienceEntries ?? 3));
    this.customFetcher = options.fetcher;
  }

  private getPool(kind: AssetPoolKind): Map<string, AudioBuffer> {
    if (kind === "bgm") return this.bgmCache;
    if (kind === "ambience") return this.ambienceCache;
    return this.sfxCache;
  }

  public pin(assetPath: string): void {
    this.pinnedKeys.add(assetPath);
  }

  public unpin(assetPath: string): void {
    this.pinnedKeys.delete(assetPath);
  }

  /** Unpin every pinned key, or only the pinned keys currently held in the given pool. */
  public unpinAll(kind?: AssetPoolKind): void {
    if (!kind) {
      this.pinnedKeys.clear();
      return;
    }
    const pool = this.getPool(kind);
    for (const key of Array.from(this.pinnedKeys)) {
      if (pool.has(key)) this.pinnedKeys.delete(key);
    }
  }

  public getPinnedKeys(): string[] {
    return Array.from(this.pinnedKeys);
  }

  public getCached(kind: AssetPoolKind, assetPath: string): AudioBuffer | null {
    const pool = this.getPool(kind);
    const hit = pool.get(assetPath);
    if (!hit) return null;
    if (kind === "bgm" || kind === "ambience") {
      // Touch for LRU recency
      pool.delete(assetPath);
      pool.set(assetPath, hit);
    }
    return hit;
  }

  public hasFailed(assetPath: string): boolean {
    const until = this.failedUntil.get(assetPath);
    if (until === undefined) return false;
    if (Date.now() >= until) {
      this.failedUntil.delete(assetPath);
      return false;
    }
    return true;
  }

  public clearFailed(assetPath?: string): void {
    if (assetPath) this.failedUntil.delete(assetPath);
    else this.failedUntil.clear();
  }

  public getBgmCacheKeys(): string[] {
    return Array.from(this.bgmCache.keys());
  }

  public getAmbienceCacheKeys(): string[] {
    return Array.from(this.ambienceCache.keys());
  }

  // Evict least-recently-used unpinned entries (never the just-inserted key) until size <= cap.
  private evictPoolIfNeeded(
    pool: Map<string, AudioBuffer>,
    cap: number,
    protectKey?: string
  ): void {
    while (pool.size > cap) {
      let evicted = false;
      for (const key of pool.keys()) {
        if (key !== protectKey && !this.pinnedKeys.has(key)) {
          pool.delete(key);
          evicted = true;
          break;
        }
      }
      if (!evicted) {
        // All remaining entries are pinned; cannot evict further right now
        break;
      }
    }
  }

  private evictBgmIfNeeded(): void {
    this.evictPoolIfNeeded(this.bgmCache, this.maxBgmEntries);
  }

  public load(
    ctx: BaseAudioContext,
    kind: AssetPoolKind,
    assetPath: string
  ): Promise<AudioBuffer | null> {
    const cached = this.getCached(kind, assetPath);
    if (cached) {
      return Promise.resolve(cached);
    }
    if (this.hasFailed(assetPath)) {
      return Promise.resolve(null);
    }
    const flightKey = `${kind}:${assetPath}`;
    const existing = this.inFlight.get(flightKey);
    if (existing) {
      return existing;
    }

    if (
      !this.customFetcher &&
      (typeof fetch !== "function" || typeof ctx.decodeAudioData !== "function")
    ) {
      this.failedUntil.set(assetPath, Date.now() + FAILED_COOLDOWN_MS);
      return Promise.resolve(null);
    }

    const url = resolveAudioAssetUrl(assetPath);
    const rawFetch: Promise<ArrayBuffer | null> = this.customFetcher
      ? this.customFetcher(url)
      : fetch(url).then((res) => {
          if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
          }
          return res.arrayBuffer();
        });

    const promise = rawFetch
      .then((arrayBuf) => {
        if (!arrayBuf || arrayBuf.byteLength === 0) {
          throw new Error("Empty audio payload");
        }
        return ctx.decodeAudioData(arrayBuf.slice(0));
      })
      .then((decoded) => {
        this.failedUntil.delete(assetPath);
        const pool = this.getPool(kind);
        pool.delete(assetPath);
        pool.set(assetPath, decoded);
        if (kind === "bgm") {
          this.evictBgmIfNeeded();
        } else if (kind === "ambience") {
          this.evictPoolIfNeeded(this.ambienceCache, this.maxAmbienceEntries, assetPath);
        }
        return decoded;
      })
      .catch(() => {
        this.failedUntil.set(assetPath, Date.now() + FAILED_COOLDOWN_MS);
        return null;
      })
      .finally(() => {
        this.inFlight.delete(flightKey);
      });

    this.inFlight.set(flightKey, promise);
    return promise;
  }

  public prefetchIdle(
    ctx: BaseAudioContext,
    kind: AssetPoolKind,
    assetPaths: ReadonlyArray<string>,
    initialDelayMs = 650
  ): void {
    const pending = assetPaths.filter(
      (p) => !this.getCached(kind, p) && !this.hasFailed(p)
    );
    if (pending.length === 0) return;

    // Fetch background prefetches serially so they never compete with visual artwork
    const runSerially = async () => {
      for (const p of pending) {
        if (this.getCached(kind, p) || this.hasFailed(p)) continue;
        await this.load(ctx, kind, p);
      }
    };

    if (typeof window !== "undefined") {
      window.setTimeout(() => {
        const ric = (
          window as unknown as {
            requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
          }
        ).requestIdleCallback;
        if (typeof ric === "function") {
          ric(() => {
            void runSerially();
          }, { timeout: 3000 });
          return;
        }
        void runSerially();
      }, Math.max(0, initialDelayMs));
    }
  }
}
