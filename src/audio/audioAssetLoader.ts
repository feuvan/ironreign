// Lazy audio asset loader with in-flight promise deduplication, bounded BGM LRU cache,
// pinned-entry protection, failure isolation, and idle prefetch scheduling.

import { resolveAudioAssetUrl } from "./audioManifest";

export type AssetPoolKind = "bgm" | "ambience" | "sfx";

export interface AudioAssetLoaderOptions {
  maxBgmEntries?: number;
  fetcher?: (url: string) => Promise<ArrayBuffer | null>;
}

export class AudioAssetLoader {
  private readonly maxBgmEntries: number;
  private readonly customFetcher?: (url: string) => Promise<ArrayBuffer | null>;

  // Insertion-ordered Maps used as LRU caches (most recently used at the end)
  private readonly bgmCache = new Map<string, AudioBuffer>();
  private readonly ambienceCache = new Map<string, AudioBuffer>();
  private readonly sfxCache = new Map<string, AudioBuffer>();
  private readonly pinnedKeys = new Set<string>();
  private readonly inFlight = new Map<string, Promise<AudioBuffer | null>>();
  private readonly failedKeys = new Set<string>();

  constructor(options: AudioAssetLoaderOptions = {}) {
    this.maxBgmEntries = Math.max(2, options.maxBgmEntries ?? 5);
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

  public getCached(kind: AssetPoolKind, assetPath: string): AudioBuffer | null {
    const pool = this.getPool(kind);
    const hit = pool.get(assetPath);
    if (!hit) return null;
    if (kind === "bgm") {
      // Touch for LRU recency
      pool.delete(assetPath);
      pool.set(assetPath, hit);
    }
    return hit;
  }

  public hasFailed(assetPath: string): boolean {
    return this.failedKeys.has(assetPath);
  }

  public clearFailed(assetPath?: string): void {
    if (assetPath) this.failedKeys.delete(assetPath);
    else this.failedKeys.clear();
  }

  public getBgmCacheKeys(): string[] {
    return Array.from(this.bgmCache.keys());
  }

  private evictBgmIfNeeded(): void {
    while (this.bgmCache.size > this.maxBgmEntries) {
      let evicted = false;
      for (const key of this.bgmCache.keys()) {
        if (!this.pinnedKeys.has(key)) {
          this.bgmCache.delete(key);
          evicted = true;
          break;
        }
      }
      if (!evicted) {
        // All entries are pinned; cannot evict further right now
        break;
      }
    }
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
    if (this.failedKeys.has(assetPath)) {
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
      this.failedKeys.add(assetPath);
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
        const pool = this.getPool(kind);
        pool.delete(assetPath);
        pool.set(assetPath, decoded);
        if (kind === "bgm") {
          this.evictBgmIfNeeded();
        }
        return decoded;
      })
      .catch(() => {
        this.failedKeys.add(assetPath);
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
    assetPaths: ReadonlyArray<string>
  ): void {
    const pending = assetPaths.filter(
      (p) => !this.getCached(kind, p) && !this.failedKeys.has(p)
    );
    if (pending.length === 0) return;

    const run = () => {
      for (const p of pending) {
        void this.load(ctx, kind, p);
      }
    };

    if (typeof window !== "undefined") {
      const ric = (
        window as unknown as {
          requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
        }
      ).requestIdleCallback;
      if (typeof ric === "function") {
        ric(run, { timeout: 2500 });
        return;
      }
      window.setTimeout(run, 650);
    }
  }
}
