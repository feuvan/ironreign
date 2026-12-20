// Unified Three-Bus Adaptive Audio Director for Iron Reign:
//   1. BGM Bus: 18 mastered Lyria-4 tracks (dual-deck crossfade, dynamic presence/focus filters,
//      sidechain ducking, seamless fallback to modalComposer procedural synth while loading/offline)
//   2. Ambience Bus: 7 regional/climate/dusk/combat soundscapes (separate battle_field & duel_arena)
//   3. SFX Bus: 28 hybrid sample + physical-modeling cues with silk-hall convolution reverb
// Plus built-in Sound Room ("Jukebox") audition mode with play/pause/seek/next/prev/loop & clean restore.

import { AmbienceDeck } from "./ambienceDeck";
import { AudioAssetLoader } from "./audioAssetLoader";
import {
  AMBIENCE_BY_ID,
  BGM_BY_ID,
  BGM_CATALOG,
  resolveAmbienceForContext,
  resolveBgmTrackId,
  SFX_CATALOG,
  type AmbienceId,
  type BgmTrackId,
  type CueName,
} from "./audioManifest";
import { BgmDeck } from "./bgmDeck";
import {
  createSilkHallImpulseResponse,
  scheduleBianzhongGongVoice,
  scheduleGuqinVoice,
  schedulePercussionVoice,
  schedulePipaZhengVoice,
  scheduleXiaoVoice,
  type BusTargets,
} from "./instruments";
import {
  composeAdaptiveStep,
  describeActiveScore,
  normalizeAudioScene,
  type ActiveScoreDescriptor,
  type AdaptiveAudioContext,
  type AudioScene,
  type AudioSeason,
} from "./modalComposer";
import {
  SfxBank,
  type CueTelemetryEvent,
  type OfflineCueRenderResult,
} from "./sfxBank";

const VOLUME_STORAGE_KEY_V1 = "ironreign_audio_volumes_v1";
const VOLUME_STORAGE_KEY_V2 = "ironreign_audio_volumes_v2";
const LOOKAHEAD_INTERVAL_MS = 30;
const SCHEDULE_AHEAD_SEC = 0.14;

export type PlaybackSourceKind = "mastered" | "procedural";
export type JukeboxLoopMode = "single" | "list";

export interface JukeboxState {
  active: boolean;
  trackId: BgmTrackId;
  playing: boolean;
  paused: boolean;
  loading: boolean;
  loopMode: JukeboxLoopMode;
  currentTimeSec: number;
  durationSec: number;
  source: PlaybackSourceKind;
}

export type ScoreChangeListener = (descriptor: ActiveScoreDescriptor) => void;
export type JukeboxChangeListener = (state: JukeboxState) => void;

export interface PersistedVolumes {
  music: number;
  ambience: number;
  sfx: number;
}

export function loadPersistedVolumes(storage?: Pick<Storage, "getItem"> | null): PersistedVolumes {
  const defaults: PersistedVolumes = { music: 0.68, ambience: 0.55, sfx: 0.85 };
  if (!storage) return defaults;
  try {
    const rawV2 = storage.getItem(VOLUME_STORAGE_KEY_V2);
    if (rawV2) {
      const p = JSON.parse(rawV2) as Partial<PersistedVolumes>;
      return {
        music: typeof p.music === "number" ? Math.max(0, Math.min(1, p.music)) : defaults.music,
        ambience:
          typeof p.ambience === "number"
            ? Math.max(0, Math.min(1, p.ambience))
            : defaults.ambience,
        sfx: typeof p.sfx === "number" ? Math.max(0, Math.min(1, p.sfx)) : defaults.sfx,
      };
    }
    const rawV1 = storage.getItem(VOLUME_STORAGE_KEY_V1);
    if (rawV1) {
      const p = JSON.parse(rawV1) as { music?: number; sfx?: number };
      return {
        music: typeof p.music === "number" ? Math.max(0, Math.min(1, p.music)) : defaults.music,
        ambience: defaults.ambience,
        sfx: typeof p.sfx === "number" ? Math.max(0, Math.min(1, p.sfx)) : defaults.sfx,
      };
    }
  } catch {
    // ignore storage errors
  }
  return defaults;
}

export class AudioDirector {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private masterCompressor: DynamicsCompressorNode | null = null;

  // Music bus
  private musicGain: GainNode | null = null;
  private musicDuckGain: GainNode | null = null;
  private musicFocusFilter: BiquadFilterNode | null = null;
  private musicPresenceFilter: BiquadFilterNode | null = null;
  private musicReverbInput: GainNode | null = null;
  private sceneBuses: [GainNode, GainNode] | null = null;
  private activeBusSlot: 0 | 1 = 0;
  private bgmDeck: BgmDeck | null = null;

  // Ambience bus
  private ambienceGain: GainNode | null = null;
  private ambienceDuckGain: GainNode | null = null;
  private ambienceDeck: AmbienceDeck | null = null;

  // SFX bus
  private sfxGain: GainNode | null = null;
  private sfxReverbInput: GainNode | null = null;

  private readonly loader: AudioAssetLoader;
  private readonly sfxBank: SfxBank;

  private muted = false;
  private musicVolume = 0.68;
  private ambienceVolume = 0.55;
  private sfxVolume = 0.85;

  private adaptiveCtx: AdaptiveAudioContext = {
    scene: "title",
    season: "spring",
    intensity: 0.35,
    focusDampened: false,
  };

  private schedulerTimer: ReturnType<typeof setInterval> | null = null;
  private ambientRunning = false;
  private ambientWanted = false;
  private ambientStep = 0;
  private nextNoteTime = 0;
  private gestureListenersInstalled = false;
  private visibilityListenerInstalled = false;
  private tabHidden = false;

  // Mastered BGM tracking
  private activeMasteredTrackId: BgmTrackId | null = null;
  // Asset path of the ambience bed currently pinned in the loader (protected from LRU eviction)
  private pinnedAmbiencePath: string | null = null;
  private pendingTrackRequestSeq = 0;
  private pendingAmbienceRequestSeq = 0;

  // Sound Room ("Jukebox") audition mode
  private jukeboxActive = false;
  private jukeboxTrackId: BgmTrackId = "title";
  private jukeboxLoopMode: JukeboxLoopMode = "list";
  private jukeboxLoading = false;
  private jukeboxPaused = false;

  private scoreListeners = new Set<ScoreChangeListener>();
  private jukeboxListeners = new Set<JukeboxChangeListener>();

  constructor() {
    this.loader = new AudioAssetLoader({ maxBgmEntries: 5, maxAmbienceEntries: 3 });
    this.sfxBank = new SfxBank(this.loader);

    try {
      if (typeof window !== "undefined" && window.localStorage) {
        const vols = loadPersistedVolumes(window.localStorage);
        this.musicVolume = vols.music;
        this.ambienceVolume = vols.ambience;
        this.sfxVolume = vols.sfx;
      }
    } catch {
      // Ignore storage getter restrictions in private/sandboxed browsers
    }

    this.installGestureAutoUnlock();
    this.installVisibilityListener();
  }

  private installGestureAutoUnlock(): void {
    if (typeof window === "undefined" || this.gestureListenersInstalled) return;
    this.gestureListenersInstalled = true;

    const onFirstGesture = () => {
      if (this.muted) return;
      if (this.ambientWanted || this.jukeboxActive) {
        const ctx = this.ensureContext();
        if (ctx && !this.ambientRunning) {
          this.startAmbient();
        } else if (ctx && this.ambientRunning) {
          if (this.jukeboxActive) {
            if (!this.jukeboxPaused && !this.bgmDeck?.isPlaying()) {
              this.requestBgmTrack(this.jukeboxTrackId, {
                loop: this.jukeboxLoopMode === "single",
                fadeSec: 0.45,
                isJukebox: true,
              });
            }
          } else {
            this.syncGameplayDecks();
          }
        }
      }
    };

    window.addEventListener("pointerdown", onFirstGesture, { passive: true, capture: true });
    window.addEventListener("touchend", onFirstGesture, { passive: true, capture: true });
    window.addEventListener("click", onFirstGesture, { passive: true, capture: true });
    window.addEventListener("keydown", onFirstGesture, { passive: true, capture: true });
  }

  private installVisibilityListener(): void {
    if (typeof document === "undefined" || this.visibilityListenerInstalled) return;
    this.visibilityListenerInstalled = true;

    document.addEventListener("visibilitychange", () => {
      this.tabHidden = document.hidden;
      if (!this.ctx || !this.masterGain) return;
      const now = this.ctx.currentTime;
      if (document.hidden) {
        this.masterGain.gain.cancelScheduledValues(now);
        this.masterGain.gain.setTargetAtTime(0.0001, now, 0.08);
      } else {
        const ctxState = this.ctx.state as string;
        if ((ctxState === "suspended" || ctxState === "interrupted") && !this.muted) {
          void this.ctx.resume().catch(() => {});
        }
        this.masterGain.gain.cancelScheduledValues(now);
        this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 0.85, now, 0.1);
      }
    });
  }

  private persistVolumes(): void {
    try {
      if (typeof window !== "undefined" && window.localStorage) {
        window.localStorage.setItem(
          VOLUME_STORAGE_KEY_V2,
          JSON.stringify({
            music: this.musicVolume,
            ambience: this.ambienceVolume,
            sfx: this.sfxVolume,
          })
        );
      }
    } catch {
      // ignore storage failures
    }
  }

  private notifyScoreListeners(): void {
    if (this.scoreListeners.size === 0) return;
    const desc = this.getActiveScoreDescriptor();
    for (const fn of this.scoreListeners) {
      try {
        fn(desc);
      } catch {
        // ignore
      }
    }
  }

  private notifyJukeboxListeners(): void {
    if (this.jukeboxListeners.size === 0) return;
    const snap = this.getJukeboxState();
    for (const fn of this.jukeboxListeners) {
      try {
        fn(snap);
      } catch {
        // ignore
      }
    }
  }

  public subscribeScore(listener: ScoreChangeListener): () => void {
    this.scoreListeners.add(listener);
    return () => {
      this.scoreListeners.delete(listener);
    };
  }

  public subscribeJukebox(listener: JukeboxChangeListener): () => void {
    this.jukeboxListeners.add(listener);
    return () => {
      this.jukeboxListeners.delete(listener);
    };
  }

  public getActiveScoreDescriptor(): ActiveScoreDescriptor {
    if (this.jukeboxActive) {
      const meta = BGM_BY_ID[this.jukeboxTrackId];
      return {
        scene: normalizeAudioScene(this.adaptiveCtx.scene),
        mode: meta.mode,
        season: this.adaptiveCtx.season ?? "spring",
        pieceKey: meta.pieceKey,
        ensembleKey: meta.ensembleKey,
        trackId: meta.id,
        ambienceId: null,
        playbackSource:
          this.activeMasteredTrackId === meta.id ? "mastered" : "procedural",
      };
    }
    const base = describeActiveScore(this.adaptiveCtx);
    const trackId = resolveBgmTrackId(this.adaptiveCtx);
    const ambienceId = resolveAmbienceForContext(this.adaptiveCtx);
    const isMastered =
      this.activeMasteredTrackId === trackId && Boolean(this.bgmDeck?.isPlaying());
    return {
      ...base,
      trackId,
      ambienceId,
      playbackSource: isMastered ? "mastered" : "procedural",
    };
  }

  public getAdaptiveContext(): AdaptiveAudioContext {
    return { ...this.adaptiveCtx };
  }

  private ensureContext(): AudioContext | null {
    if (typeof window === "undefined") return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      try {
        const ctx = new AudioCtx();
        this.ctx = ctx;

        // Master output + protective compressor/limiter
        this.masterGain = ctx.createGain();
        this.masterGain.gain.setValueAtTime(
          this.muted || this.tabHidden ? 0 : 0.85,
          ctx.currentTime
        );
        this.masterGain.connect(ctx.destination);

        this.masterCompressor = ctx.createDynamicsCompressor();
        this.masterCompressor.threshold.setValueAtTime(-10, ctx.currentTime);
        this.masterCompressor.knee.setValueAtTime(14, ctx.currentTime);
        this.masterCompressor.ratio.setValueAtTime(3.5, ctx.currentTime);
        this.masterCompressor.attack.setValueAtTime(0.006, ctx.currentTime);
        this.masterCompressor.release.setValueAtTime(0.22, ctx.currentTime);
        this.masterCompressor.connect(this.masterGain);

        // Music bus chain: [bgmDeck | procedural sceneBuses | musicConvolver] -> presenceShelf -> focusLPF -> duckGain -> musicGain -> compressor
        this.musicGain = ctx.createGain();
        this.musicGain.gain.setValueAtTime(this.musicVolume, ctx.currentTime);
        this.musicGain.connect(this.masterCompressor);

        this.musicDuckGain = ctx.createGain();
        this.musicDuckGain.gain.setValueAtTime(1.0, ctx.currentTime);
        this.musicDuckGain.connect(this.musicGain);

        this.musicFocusFilter = ctx.createBiquadFilter();
        this.musicFocusFilter.type = "lowpass";
        this.musicFocusFilter.frequency.setValueAtTime(
          this.adaptiveCtx.focusDampened ? 1250 : 18000,
          ctx.currentTime
        );
        this.musicFocusFilter.Q.setValueAtTime(0.7, ctx.currentTime);
        this.musicFocusFilter.connect(this.musicDuckGain);

        this.musicPresenceFilter = ctx.createBiquadFilter();
        this.musicPresenceFilter.type = "highshelf";
        this.musicPresenceFilter.frequency.setValueAtTime(2400, ctx.currentTime);
        this.musicPresenceFilter.gain.setValueAtTime(0, ctx.currentTime);
        this.musicPresenceFilter.connect(this.musicFocusFilter);

        const busA = ctx.createGain();
        const busB = ctx.createGain();
        busA.gain.setValueAtTime(0.0001, ctx.currentTime);
        busB.gain.setValueAtTime(0.0001, ctx.currentTime);
        busA.connect(this.musicPresenceFilter);
        busB.connect(this.musicPresenceFilter);
        this.sceneBuses = [busA, busB];
        this.activeBusSlot = 0;

        this.bgmDeck = new BgmDeck(ctx, this.musicPresenceFilter);
        this.bgmDeck.setOnNaturalEnd((endedId) => {
          if (this.jukeboxActive && this.jukeboxLoopMode === "list" && endedId === this.jukeboxTrackId) {
            this.nextJukeboxTrack();
          }
        });

        // Shared procedural stereo Northern Song silk-hall impulse response
        const silkIr = createSilkHallImpulseResponse(ctx, 1.85, 3.05);

        const musicConvolver = ctx.createConvolver();
        musicConvolver.buffer = silkIr;
        const musicWet = ctx.createGain();
        musicWet.gain.setValueAtTime(0.42, ctx.currentTime);
        this.musicReverbInput = ctx.createGain();
        this.musicReverbInput.gain.setValueAtTime(1.0, ctx.currentTime);
        this.musicReverbInput.connect(musicConvolver);
        musicConvolver.connect(musicWet);
        musicWet.connect(this.musicFocusFilter);

        // Ambience bus chain: ambienceDeck -> ambienceDuckGain -> ambienceGain -> compressor
        this.ambienceGain = ctx.createGain();
        this.ambienceGain.gain.setValueAtTime(this.ambienceVolume, ctx.currentTime);
        this.ambienceGain.connect(this.masterCompressor);

        this.ambienceDuckGain = ctx.createGain();
        this.ambienceDuckGain.gain.setValueAtTime(1.0, ctx.currentTime);
        this.ambienceDuckGain.connect(this.ambienceGain);

        this.ambienceDeck = new AmbienceDeck(ctx, this.ambienceDuckGain);

        // SFX bus chain + dedicated convolver sharing silkIr
        this.sfxGain = ctx.createGain();
        this.sfxGain.gain.setValueAtTime(this.sfxVolume, ctx.currentTime);
        this.sfxGain.connect(this.masterCompressor);

        const sfxConvolver = ctx.createConvolver();
        sfxConvolver.buffer = silkIr;
        const sfxWet = ctx.createGain();
        sfxWet.gain.setValueAtTime(0.28, ctx.currentTime);
        this.sfxReverbInput = ctx.createGain();
        this.sfxReverbInput.gain.setValueAtTime(1.0, ctx.currentTime);
        this.sfxReverbInput.connect(sfxConvolver);
        sfxConvolver.connect(sfxWet);
        sfxWet.connect(this.sfxGain);

        // Warm up frequent tactile UI & combat cues in the background
        this.sfxBank.warmupFrequentCues(ctx);

        ctx.addEventListener("statechange", () => {
          const st = ctx.state as string;
          if (!this.tabHidden && !this.muted && (st === "suspended" || st === "interrupted")) {
            void ctx.resume().catch(() => {});
          }
        });
      } catch {
        return null;
      }
    }
    const curState = this.ctx.state as string;
    if (curState === "suspended" || curState === "interrupted") {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setTargetAtTime(muted || this.tabHidden ? 0 : 0.85, now, 0.024);
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public getMusicVolume(): number {
    return this.musicVolume;
  }

  public getAmbienceVolume(): number {
    return this.ambienceVolume;
  }

  public getSfxVolume(): number {
    return this.sfxVolume;
  }

  public setMusicVolume(v: number): void {
    this.musicVolume = Math.max(0, Math.min(1, v));
    this.persistVolumes();
    if (this.musicGain && this.ctx) {
      const now = this.ctx.currentTime;
      this.musicGain.gain.cancelScheduledValues(now);
      this.musicGain.gain.setTargetAtTime(this.musicVolume, now, 0.025);
    }
  }

  public setAmbienceVolume(v: number): void {
    this.ambienceVolume = Math.max(0, Math.min(1, v));
    this.persistVolumes();
    if (this.ambienceGain && this.ctx) {
      const now = this.ctx.currentTime;
      this.ambienceGain.gain.cancelScheduledValues(now);
      this.ambienceGain.gain.setTargetAtTime(this.ambienceVolume, now, 0.03);
    }
  }

  public setSfxVolume(v: number): void {
    this.sfxVolume = Math.max(0, Math.min(1, v));
    this.persistVolumes();
    if (this.sfxGain && this.ctx) {
      const now = this.ctx.currentTime;
      this.sfxGain.gain.cancelScheduledValues(now);
      this.sfxGain.gain.setTargetAtTime(this.sfxVolume, now, 0.025);
    }
  }

  public setScene(scene: AudioScene, season?: AudioSeason): void {
    this.setAdaptiveContext({
      ...this.adaptiveCtx,
      scene,
      season: season ?? this.adaptiveCtx.season,
    });
  }

  public getScene(): AudioScene {
    return this.adaptiveCtx.scene;
  }

  private applyDynamicFilters(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const normScene = normalizeAudioScene(this.adaptiveCtx.scene);
    const intensity = Math.max(0, Math.min(1, this.adaptiveCtx.intensity ?? 0.38));

    if (this.musicFocusFilter) {
      const targetCutoff = this.jukeboxActive
        ? 18000
        : this.adaptiveCtx.focusDampened
        ? 1250
        : this.adaptiveCtx.isDusk && normScene === "city"
        ? 4200
        : 18000;
      this.musicFocusFilter.frequency.cancelScheduledValues(now);
      this.musicFocusFilter.frequency.setTargetAtTime(targetCutoff, now, 0.18);
    }

    if (this.musicPresenceFilter) {
      const presenceBoostDb =
        !this.jukeboxActive && (normScene === "battle" || normScene === "duel")
          ? Math.max(0, (intensity - 0.45) * 4.5)
          : 0;
      this.musicPresenceFilter.gain.cancelScheduledValues(now);
      this.musicPresenceFilter.gain.setTargetAtTime(presenceBoostDb, now, 0.25);
    }
  }

  private setProceduralBusActive(active: boolean, fadeSec = 0.45): void {
    if (!this.ctx || !this.sceneBuses) return;
    const now = this.ctx.currentTime;
    const tau = Math.max(0.04, fadeSec / 3.0);
    if (active) {
      const bus = this.sceneBuses[this.activeBusSlot];
      const other = this.sceneBuses[this.activeBusSlot === 0 ? 1 : 0];
      other.gain.cancelScheduledValues(now);
      other.gain.setTargetAtTime(0.0001, now, tau);
      bus.gain.cancelScheduledValues(now);
      bus.gain.setTargetAtTime(1.0, now, tau);
    } else {
      for (const bus of this.sceneBuses) {
        bus.gain.cancelScheduledValues(now);
        bus.gain.setTargetAtTime(0.0001, now, tau);
      }
    }
  }

  private requestBgmTrack(
    trackId: BgmTrackId,
    options: {
      loop?: boolean;
      fadeSec?: number;
      offsetSec?: number;
      forceRestart?: boolean;
      isJukebox?: boolean;
    } = {}
  ): void {
    const ctx = this.ctx;
    const deck = this.bgmDeck;
    if (!ctx || !deck) return;

    const meta = BGM_BY_ID[trackId];
    if (!meta) return;

    const reqSeq = ++this.pendingTrackRequestSeq;
    const cached = this.loader.getCached("bgm", meta.assetPath);

    if (cached) {
      if (this.activeMasteredTrackId && this.activeMasteredTrackId !== trackId) {
        this.loader.unpin(BGM_BY_ID[this.activeMasteredTrackId].assetPath);
      }
      this.loader.pin(meta.assetPath);
      this.activeMasteredTrackId = trackId;
      this.setProceduralBusActive(false, 0.35);
      deck.playBuffer(trackId, cached, {
        loop: options.loop ?? true,
        fadeSec: options.fadeSec ?? meta.fadeSec,
        offsetSec: options.offsetSec,
        forceRestart: options.forceRestart,
      });
      if (options.isJukebox) {
        this.jukeboxLoading = false;
        this.notifyJukeboxListeners();
      }
      this.notifyScoreListeners();
      if (!options.isJukebox && meta.prefetchNext.length > 0) {
        this.loader.prefetchIdle(
          ctx,
          "bgm",
          meta.prefetchNext.map((id) => BGM_BY_ID[id].assetPath)
        );
      }
      return;
    }

    if (this.loader.hasFailed(meta.assetPath)) {
      // Asset unavailable -> clean procedural fallback without interrupting gameplay
      this.clearActiveMasteredTrack();
      deck.stop(0.4);
      if (!options.isJukebox) {
        this.setProceduralBusActive(true, 0.45);
        this.nextNoteTime = ctx.currentTime + 0.04;
        this.pumpLookaheadScheduler();
      } else {
        this.jukeboxLoading = false;
        this.notifyJukeboxListeners();
      }
      this.notifyScoreListeners();
      return;
    }

    if (options.isJukebox) {
      this.jukeboxLoading = true;
      this.notifyJukeboxListeners();
    } else if (!this.bgmDeck?.isPlaying()) {
      // While the very first non-cached track decodes, keep procedural gently audible
      this.setProceduralBusActive(true, 0.3);
    }

    void this.loader.load(ctx, "bgm", meta.assetPath).then((buffer) => {
      if (reqSeq !== this.pendingTrackRequestSeq) return;
      if (!this.ctx || !this.bgmDeck) return;
      if (options.isJukebox && !this.jukeboxActive) return;
      if (!options.isJukebox && (!this.ambientRunning || this.jukeboxActive)) return;

      if (buffer) {
        if (this.activeMasteredTrackId && this.activeMasteredTrackId !== trackId) {
          this.loader.unpin(BGM_BY_ID[this.activeMasteredTrackId].assetPath);
        }
        this.loader.pin(meta.assetPath);
        this.activeMasteredTrackId = trackId;
        this.setProceduralBusActive(false, 0.5);
        this.bgmDeck.playBuffer(trackId, buffer, {
          loop: options.loop ?? true,
          fadeSec: options.fadeSec ?? meta.fadeSec,
          offsetSec: options.offsetSec,
          forceRestart: options.forceRestart,
        });
        if (!options.isJukebox && meta.prefetchNext.length > 0) {
          this.loader.prefetchIdle(
            this.ctx,
            "bgm",
            meta.prefetchNext.map((id) => BGM_BY_ID[id].assetPath)
          );
        }
      } else {
        this.clearActiveMasteredTrack();
        this.bgmDeck.stop(0.45);
        if (!options.isJukebox) {
          this.setProceduralBusActive(true, 0.45);
          this.nextNoteTime = this.ctx.currentTime + 0.04;
          this.pumpLookaheadScheduler();
        }
      }
      if (options.isJukebox) {
        this.jukeboxLoading = false;
        this.notifyJukeboxListeners();
      }
      this.notifyScoreListeners();
    });
  }

  private syncAmbienceDeck(ambienceId: AmbienceId | null): void {
    const ctx = this.ctx;
    const deck = this.ambienceDeck;
    if (!ctx || !deck) return;

    const reqSeq = ++this.pendingAmbienceRequestSeq;
    if (!ambienceId || this.jukeboxActive) {
      deck.stop(1.0);
      this.setPinnedAmbience(null);
      return;
    }

    const meta = AMBIENCE_BY_ID[ambienceId];
    const cached = this.loader.getCached("ambience", meta.assetPath);
    if (cached) {
      this.setPinnedAmbience(meta.assetPath);
      deck.playBuffer(ambienceId, cached, 2.2);
      return;
    }
    if (this.loader.hasFailed(meta.assetPath)) {
      deck.stop(1.0);
      this.setPinnedAmbience(null);
      return;
    }

    void this.loader.load(ctx, "ambience", meta.assetPath).then((buffer) => {
      if (reqSeq !== this.pendingAmbienceRequestSeq) return;
      if (!this.ambientRunning || this.jukeboxActive || !this.ambienceDeck) return;
      if (buffer) {
        this.setPinnedAmbience(meta.assetPath);
        this.ambienceDeck.playBuffer(ambienceId, buffer, 2.2);
      } else {
        this.ambienceDeck.stop(1.0);
        this.setPinnedAmbience(null);
      }
    });
  }

  // Unpin the active mastered BGM asset (if any) and clear the active track id.
  private clearActiveMasteredTrack(): void {
    if (this.activeMasteredTrackId) {
      const meta = BGM_BY_ID[this.activeMasteredTrackId];
      if (meta) this.loader.unpin(meta.assetPath);
    }
    this.activeMasteredTrackId = null;
  }

  // Pin the playing ambience bed so the LRU never evicts it; unpin the previous one.
  private setPinnedAmbience(assetPath: string | null): void {
    if (this.pinnedAmbiencePath === assetPath) return;
    if (this.pinnedAmbiencePath) this.loader.unpin(this.pinnedAmbiencePath);
    this.pinnedAmbiencePath = assetPath;
    if (assetPath) this.loader.pin(assetPath);
  }

  private syncGameplayDecks(): void {
    if (!this.ambientRunning || this.jukeboxActive || !this.ctx) return;
    const targetTrack = resolveBgmTrackId(this.adaptiveCtx);
    const targetAmb = resolveAmbienceForContext(this.adaptiveCtx);
    this.requestBgmTrack(targetTrack, { loop: true, isJukebox: false });
    this.syncAmbienceDeck(targetAmb);
  }

  public setAdaptiveContext(next: AdaptiveAudioContext): void {
    const prevNormScene = normalizeAudioScene(this.adaptiveCtx.scene);
    const nextNormScene = normalizeAudioScene(next.scene);
    const prevTrackId = resolveBgmTrackId(this.adaptiveCtx);
    const prevAmbId = resolveAmbienceForContext(this.adaptiveCtx);
    const prevDesc = describeActiveScore(this.adaptiveCtx);

    this.adaptiveCtx = {
      ...this.adaptiveCtx,
      ...next,
      season: next.season ?? this.adaptiveCtx.season ?? "spring",
    };

    const nextTrackId = resolveBgmTrackId(this.adaptiveCtx);
    const nextAmbId = resolveAmbienceForContext(this.adaptiveCtx);

    this.applyDynamicFilters();

    if (!this.jukeboxActive && this.ambientRunning && this.ctx) {
      if (prevNormScene !== nextNormScene) {
        this.ambientStep = 0;
        if (this.sceneBuses && !this.activeMasteredTrackId) {
          const now = this.ctx.currentTime;
          const outgoing = this.sceneBuses[this.activeBusSlot];
          this.activeBusSlot = this.activeBusSlot === 0 ? 1 : 0;
          const incoming = this.sceneBuses[this.activeBusSlot];
          outgoing.gain.cancelScheduledValues(now);
          outgoing.gain.setTargetAtTime(0.0001, now, 0.16);
          incoming.gain.cancelScheduledValues(now);
          incoming.gain.setValueAtTime(0.0001, now);
          incoming.gain.setTargetAtTime(1.0, now + 0.02, 0.2);
          this.nextNoteTime = now + 0.045;
        }
      }

      if (prevTrackId !== nextTrackId || !this.bgmDeck?.isPlaying()) {
        this.requestBgmTrack(nextTrackId, { loop: true, isJukebox: false });
      }
      if (prevAmbId !== nextAmbId) {
        this.syncAmbienceDeck(nextAmbId);
      }
    }

    const nextDesc = describeActiveScore(this.adaptiveCtx);
    if (
      prevDesc.pieceKey !== nextDesc.pieceKey ||
      prevDesc.mode !== nextDesc.mode ||
      prevDesc.ensembleKey !== nextDesc.ensembleKey ||
      prevAmbId !== nextAmbId
    ) {
      this.notifyScoreListeners();
    }
  }

  private triggerMusicDuck(now: number, dipGain = 0.56, recoverSec = 0.72): void {
    if (this.musicDuckGain) {
      this.musicDuckGain.gain.cancelScheduledValues(now);
      this.musicDuckGain.gain.setTargetAtTime(dipGain, now, 0.018);
      this.musicDuckGain.gain.setTargetAtTime(1.0, now + 0.16, recoverSec * 0.35);
    }
    if (this.ambienceDuckGain) {
      this.ambienceDuckGain.gain.cancelScheduledValues(now);
      this.ambienceDuckGain.gain.setTargetAtTime(0.68, now, 0.02);
      this.ambienceDuckGain.gain.setTargetAtTime(1.0, now + 0.18, recoverSec * 0.4);
    }
  }

  public playCue(cueName: CueName): CueTelemetryEvent {
    const event = this.sfxBank.recordTelemetry(cueName, this.muted);
    if (!this.muted && this.sfxVolume > 0.001) {
      const ctx = this.ensureContext();
      const dry = this.sfxGain ?? this.masterGain;
      if (ctx && dry) {
        if (SFX_CATALOG[cueName].duckMusic) {
          this.triggerMusicDuck(ctx.currentTime);
        }
        this.sfxBank.playLive(ctx, { dry, reverb: this.sfxReverbInput }, cueName);
      }
    }
    return event;
  }

  // ============================================================================
  // Sound Room ("Jukebox") Audition Mode API
  // ============================================================================
  public enterJukeboxMode(initialTrackId?: BgmTrackId): JukeboxState {
    const target = initialTrackId ?? resolveBgmTrackId(this.adaptiveCtx);
    this.jukeboxActive = true;
    this.jukeboxTrackId = target;
    this.jukeboxPaused = false;

    const ctx = this.ensureContext();
    this.applyDynamicFilters();
    this.ambienceDeck?.stop(0.6);
    this.setPinnedAmbience(null);

    if (ctx) {
      const wantLoop = this.jukeboxLoopMode === "single";
      if (this.bgmDeck?.getActiveTrackId() === target && this.bgmDeck.isPlaying()) {
        this.jukeboxLoading = false;
        this.bgmDeck.setLoop(wantLoop);
      } else {
        this.requestBgmTrack(target, {
          loop: wantLoop,
          fadeSec: 0.45,
          isJukebox: true,
        });
      }
    }
    this.notifyScoreListeners();
    this.notifyJukeboxListeners();
    return this.getJukeboxState();
  }

  public exitJukeboxMode(): void {
    if (!this.jukeboxActive) return;
    this.jukeboxActive = false;
    this.jukeboxPaused = false;
    this.jukeboxLoading = false;
    this.applyDynamicFilters();

    if (this.ambientRunning && this.ctx) {
      const targetTrack = resolveBgmTrackId(this.adaptiveCtx);
      const targetAmb = resolveAmbienceForContext(this.adaptiveCtx);
      if (this.bgmDeck?.getActiveTrackId() === targetTrack && this.bgmDeck.isPlaying()) {
        this.bgmDeck.setLoop(true);
      } else {
        this.requestBgmTrack(targetTrack, {
          loop: true,
          fadeSec: 0.9,
          isJukebox: false,
        });
      }
      this.syncAmbienceDeck(targetAmb);
    } else {
      this.bgmDeck?.stop(0.4);
      this.clearActiveMasteredTrack();
    }
    this.notifyScoreListeners();
    this.notifyJukeboxListeners();
  }

  public playJukeboxTrack(trackId: BgmTrackId, offsetSec = 0): void {
    this.jukeboxActive = true;
    this.jukeboxTrackId = trackId;
    this.jukeboxPaused = false;
    const ctx = this.ensureContext();
    this.applyDynamicFilters();
    this.ambienceDeck?.stop(0.4);
    this.setPinnedAmbience(null);
    if (ctx) {
      this.requestBgmTrack(trackId, {
        loop: this.jukeboxLoopMode === "single",
        fadeSec: 0.35,
        offsetSec,
        forceRestart: true,
        isJukebox: true,
      });
    }
    this.notifyScoreListeners();
    this.notifyJukeboxListeners();
  }

  public pauseJukebox(): void {
    if (!this.jukeboxActive) return;
    this.jukeboxPaused = true;
    this.bgmDeck?.pause();
    this.notifyJukeboxListeners();
  }

  public resumeJukebox(): void {
    if (!this.jukeboxActive) return;
    this.jukeboxPaused = false;
    const ctx = this.ensureContext();
    if (!ctx) {
      this.notifyJukeboxListeners();
      return;
    }
    const resumed = this.bgmDeck?.resume() ?? false;
    if (!resumed) {
      this.requestBgmTrack(this.jukeboxTrackId, {
        loop: this.jukeboxLoopMode === "single",
        fadeSec: 0.25,
        isJukebox: true,
      });
    }
    this.notifyJukeboxListeners();
  }

  public seekJukebox(sec: number): void {
    if (!this.jukeboxActive) return;
    this.bgmDeck?.seek(sec);
    this.notifyJukeboxListeners();
  }

  public setJukeboxLoopMode(mode: JukeboxLoopMode): void {
    this.jukeboxLoopMode = mode;
    if (this.jukeboxActive) {
      this.bgmDeck?.setLoop(mode === "single");
    }
    this.notifyJukeboxListeners();
  }

  public nextJukeboxTrack(): void {
    const idx = BGM_CATALOG.findIndex((t) => t.id === this.jukeboxTrackId);
    const next = BGM_CATALOG[(idx + 1) % BGM_CATALOG.length]!;
    this.playJukeboxTrack(next.id, 0);
  }

  public prevJukeboxTrack(): void {
    const idx = BGM_CATALOG.findIndex((t) => t.id === this.jukeboxTrackId);
    const prev = BGM_CATALOG[(idx - 1 + BGM_CATALOG.length) % BGM_CATALOG.length]!;
    this.playJukeboxTrack(prev.id, 0);
  }

  public getJukeboxState(): JukeboxState {
    const meta = BGM_BY_ID[this.jukeboxTrackId];
    const snap = this.bgmDeck?.getSnapshot();
    const sameTrack = snap && snap.trackId === this.jukeboxTrackId;
    return {
      active: this.jukeboxActive,
      trackId: this.jukeboxTrackId,
      playing: this.jukeboxActive && !this.jukeboxPaused && Boolean(sameTrack && snap.active),
      paused: this.jukeboxActive && this.jukeboxPaused,
      loading: this.jukeboxActive && this.jukeboxLoading,
      loopMode: this.jukeboxLoopMode,
      currentTimeSec: sameTrack ? snap.currentTimeSec : 0,
      durationSec: sameTrack && snap.durationSec > 0 ? snap.durationSec : meta.nominalDurationSec,
      source: this.activeMasteredTrackId === this.jukeboxTrackId ? "mastered" : "procedural",
    };
  }

  // ============================================================================
  // Procedural Fallback Scheduler (zero-interruption offline / loading bed)
  // ============================================================================
  private shouldSuppressProcedural(): boolean {
    if (this.jukeboxActive) return true;
    const targetTrack = resolveBgmTrackId(this.adaptiveCtx);
    if (this.activeMasteredTrackId === targetTrack && this.bgmDeck?.isPlaying()) {
      return true;
    }
    // Suppress while title theme is still actively loading so it never flashes synth beeps on launch
    if (
      targetTrack === "title" &&
      !this.loader.hasFailed(BGM_BY_ID.title.assetPath)
    ) {
      return true;
    }
    return false;
  }

  private scheduleComposedStepAt(stepTime: number): number {
    const plan = composeAdaptiveStep(this.ambientStep, this.adaptiveCtx);
    this.ambientStep += 1;

    if (this.muted || this.musicVolume <= 0.001) {
      return plan.advanceSec;
    }

    const ctx = this.ctx;
    const dryBus = this.sceneBuses ? this.sceneBuses[this.activeBusSlot] : this.musicGain;
    if (!ctx || !dryBus) return plan.advanceSec;

    const targets: BusTargets = {
      dry: dryBus,
      reverb: this.musicReverbInput,
    };

    for (const v of plan.voices) {
      const t0 = stepTime + v.offsetSec;
      switch (v.instrument) {
        case "guqin":
          scheduleGuqinVoice(ctx, targets, {
            freq: v.freq,
            startTime: t0,
            durationSec: v.durationSec,
            gain: v.gain,
            harmonic: v.harmonic,
            glideFromRatio: v.glideFromRatio,
            pan: v.pan,
            reverbSend: v.reverbSend,
          });
          break;
        case "xiao":
          scheduleXiaoVoice(ctx, targets, {
            freq: v.freq,
            startTime: t0,
            durationSec: v.durationSec,
            gain: v.gain,
            pan: v.pan,
            reverbSend: v.reverbSend,
          });
          break;
        case "pipa":
          schedulePipaZhengVoice(ctx, targets, {
            freq: v.freq,
            startTime: t0,
            durationSec: v.durationSec,
            gain: v.gain,
            articulation: v.articulation,
            brightness: v.brightness,
            pan: v.pan,
            reverbSend: v.reverbSend,
          });
          break;
        case "bell":
        case "gong":
          scheduleBianzhongGongVoice(ctx, targets, {
            freq: v.freq,
            startTime: t0,
            durationSec: v.durationSec,
            gain: v.gain,
            kind: v.instrument,
            pan: v.pan,
            reverbSend: v.reverbSend,
          });
          break;
      }
    }

    for (const p of plan.percussion) {
      schedulePercussionVoice(ctx, targets, {
        kind: p.kind,
        startTime: stepTime + p.offsetSec,
        gain: p.gain,
        pitchMult: p.pitchMult,
        pan: p.pan,
      });
    }

    return plan.advanceSec;
  }

  private pumpLookaheadScheduler(): void {
    if (!this.ambientRunning) return;
    const ctx = this.ctx;
    if (!ctx) return;

    if (this.shouldSuppressProcedural()) {
      this.nextNoteTime = ctx.currentTime + 0.08;
      return;
    }

    if (ctx.state === "suspended") {
      this.nextNoteTime = ctx.currentTime + 0.04;
      return;
    }

    if (ctx.currentTime - this.nextNoteTime > 0.55) {
      this.nextNoteTime = ctx.currentTime + 0.03;
    }

    let guard = 0;
    while (this.nextNoteTime < ctx.currentTime + SCHEDULE_AHEAD_SEC && guard < 6) {
      const advanceSec = this.scheduleComposedStepAt(this.nextNoteTime);
      this.nextNoteTime += Math.max(0.18, advanceSec);
      guard += 1;
    }
  }

  public startAmbient(): void {
    this.ambientWanted = true;
    if (this.ambientRunning) {
      if (this.ctx && this.ctx.state === "suspended") {
        void this.ctx.resume().catch(() => {});
      }
      if (!this.jukeboxActive) {
        this.syncGameplayDecks();
      }
      return;
    }
    const ctx = this.ensureContext();
    if (!ctx) return;

    this.ambientRunning = true;
    this.nextNoteTime = ctx.currentTime + 0.035;
    if (!this.jukeboxActive) {
      this.syncGameplayDecks();
    }
    this.schedulerTimer = setInterval(() => {
      this.pumpLookaheadScheduler();
    }, LOOKAHEAD_INTERVAL_MS);
  }

  public stopAmbient(): void {
    this.ambientWanted = false;
    this.ambientRunning = false;
    this.clearActiveMasteredTrack();
    this.bgmDeck?.stop(0.25);
    this.ambienceDeck?.stop(0.25);
    this.setPinnedAmbience(null);
    this.setProceduralBusActive(false, 0.2);
    if (this.schedulerTimer) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
  }

  /** Stop every music/ambience bed and release all loader pins so caches can be evicted. */
  public stopAll(): void {
    this.stopAmbient();
    this.loader.unpinAll();
  }

  /** Test/diagnostic hook: asset paths currently pinned in the loader. */
  public getPinnedAssetKeys(): string[] {
    return this.loader.getPinnedKeys();
  }

  public isAmbientRunning(): boolean {
    return this.ambientRunning;
  }

  public isTitleThemeActive(): boolean {
    return this.activeMasteredTrackId === "title" && Boolean(this.bgmDeck?.isPlaying());
  }

  public hasTitleThemeBuffer(): boolean {
    return this.loader.getCached("bgm", BGM_BY_ID.title.assetPath) !== null;
  }

  public getActiveAmbienceId(): AmbienceId | null {
    return this.ambienceDeck?.getActiveId() ?? null;
  }

  public getCueTelemetry(): CueTelemetryEvent[] {
    return this.sfxBank.getTelemetry();
  }

  public clearCueTelemetry(): void {
    this.sfxBank.clearTelemetry();
  }

  public renderCueOffline(cueName: CueName, durationSec = 0.5): Promise<OfflineCueRenderResult> {
    return this.sfxBank.renderCueOffline(cueName, durationSec);
  }
}

export const audioDirector = new AudioDirector();
