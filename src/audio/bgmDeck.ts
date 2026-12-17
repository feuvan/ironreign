// Dual-deck equal-power BGM player supporting seamless looping, smooth crossfades,
// live position tracking, pause/resume/seek for Sound Room Jukebox mode, and clean disposal.

import { BGM_BY_ID, type BgmTrackId } from "./audioManifest";

export interface BgmPlaybackSnapshot {
  trackId: BgmTrackId | null;
  active: boolean;
  paused: boolean;
  currentTimeSec: number;
  durationSec: number;
}

interface DeckSlot {
  gain: GainNode;
  source: AudioBufferSourceNode | null;
  trackId: BgmTrackId | null;
  buffer: AudioBuffer | null;
  stopTimer: ReturnType<typeof setTimeout> | null;
  startedAtCtxTime: number;
  offsetAtStartSec: number;
  loop: boolean;
}

export class BgmDeck {
  private readonly ctx: AudioContext;
  private readonly slots: [DeckSlot, DeckSlot];
  private activeSlotIdx: 0 | 1 = 0;
  private paused = false;
  private pausedTrackId: BgmTrackId | null = null;
  private pausedBuffer: AudioBuffer | null = null;
  private pausedOffsetSec = 0;
  private pausedLoop = true;
  private onNaturalEnd?: (trackId: BgmTrackId) => void;

  constructor(ctx: AudioContext, destination: AudioNode) {
    this.ctx = ctx;
    const makeSlot = (): DeckSlot => {
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, ctx.currentTime);
      g.connect(destination);
      return {
        gain: g,
        source: null,
        trackId: null,
        buffer: null,
        stopTimer: null,
        startedAtCtxTime: 0,
        offsetAtStartSec: 0,
        loop: true,
      };
    };
    this.slots = [makeSlot(), makeSlot()];
  }

  public setOnNaturalEnd(cb: ((trackId: BgmTrackId) => void) | undefined): void {
    this.onNaturalEnd = cb;
  }

  private disposeSlotSource(slot: DeckSlot): void {
    if (slot.stopTimer) {
      clearTimeout(slot.stopTimer);
      slot.stopTimer = null;
    }
    if (slot.source) {
      slot.source.onended = null;
      try {
        slot.source.stop();
      } catch {
        // already stopped
      }
      try {
        slot.source.disconnect();
      } catch {
        // ignore
      }
      slot.source = null;
    }
  }

  public playBuffer(
    trackId: BgmTrackId,
    buffer: AudioBuffer,
    options: {
      fadeSec?: number;
      offsetSec?: number;
      loop?: boolean;
      forceRestart?: boolean;
    } = {}
  ): void {
    const active = this.slots[this.activeSlotIdx];
    const loop = options.loop ?? true;
    const fadeSec = Math.max(0.06, options.fadeSec ?? BGM_BY_ID[trackId]?.fadeSec ?? 1.3);
    const duration = Math.max(0.1, buffer.duration);
    const offsetSec = Math.max(0, Math.min(duration - 0.05, options.offsetSec ?? 0));

    // Already playing this exact track and not forced to restart/seek
    if (
      !options.forceRestart &&
      !this.paused &&
      active.source &&
      active.trackId === trackId &&
      active.loop === loop &&
      options.offsetSec === undefined
    ) {
      return;
    }

    this.paused = false;
    this.pausedTrackId = null;
    this.pausedBuffer = null;

    const now = this.ctx.currentTime;
    const outgoing = this.slots[this.activeSlotIdx];
    this.activeSlotIdx = this.activeSlotIdx === 0 ? 1 : 0;
    const incoming = this.slots[this.activeSlotIdx];

    // Fade out outgoing deck smoothly
    if (outgoing.source) {
      if (outgoing.stopTimer) {
        clearTimeout(outgoing.stopTimer);
        outgoing.stopTimer = null;
      }
      const outSrc = outgoing.source;
      outSrc.onended = null;
      outgoing.gain.gain.cancelScheduledValues(now);
      outgoing.gain.gain.setTargetAtTime(0.0001, now, Math.max(0.03, fadeSec / 3.2));
      outgoing.stopTimer = setTimeout(() => {
        outgoing.stopTimer = null;
        if (outgoing.source === outSrc) {
          this.disposeSlotSource(outgoing);
          outgoing.trackId = null;
          outgoing.buffer = null;
        }
      }, Math.round((fadeSec + 0.25) * 1000));
    }

    // Prepare incoming deck
    this.disposeSlotSource(incoming);
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = loop;
    src.connect(incoming.gain);

    const targetGain = BGM_BY_ID[trackId]?.gainTrim ?? 0.74;
    incoming.gain.gain.cancelScheduledValues(now);
    incoming.gain.gain.setValueAtTime(0.0001, now);
    incoming.gain.gain.setTargetAtTime(targetGain, now + 0.015, Math.max(0.03, fadeSec / 3.0));

    incoming.source = src;
    incoming.trackId = trackId;
    incoming.buffer = buffer;
    incoming.startedAtCtxTime = now;
    incoming.offsetAtStartSec = offsetSec;
    incoming.loop = loop;

    if (!loop) {
      src.onended = () => {
        if (incoming.source === src && !this.paused) {
          incoming.source = null;
          this.onNaturalEnd?.(trackId);
        }
      };
    }

    src.start(now, offsetSec);
  }

  public setLoop(loop: boolean): void {
    const active = this.slots[this.activeSlotIdx];
    if (this.paused) {
      this.pausedLoop = loop;
      return;
    }
    if (!active.source || !active.trackId || !active.buffer) return;
    if (active.loop === loop) return;
    const pos = this.getSnapshot().currentTimeSec;
    this.playBuffer(active.trackId, active.buffer, {
      fadeSec: 0.08,
      offsetSec: pos,
      loop,
      forceRestart: true,
    });
  }

  public pause(): void {
    if (this.paused) return;
    const snap = this.getSnapshot();
    const active = this.slots[this.activeSlotIdx];
    if (!active.source || !active.trackId || !active.buffer) return;

    this.paused = true;
    this.pausedTrackId = active.trackId;
    this.pausedBuffer = active.buffer;
    this.pausedOffsetSec = snap.currentTimeSec;
    this.pausedLoop = active.loop;
    this.stop(0.14);
  }

  public resume(): boolean {
    if (!this.paused || !this.pausedTrackId || !this.pausedBuffer) return false;
    const trackId = this.pausedTrackId;
    const buffer = this.pausedBuffer;
    const offset = this.pausedOffsetSec;
    const loop = this.pausedLoop;
    this.paused = false;
    this.playBuffer(trackId, buffer, {
      fadeSec: 0.2,
      offsetSec: offset,
      loop,
      forceRestart: true,
    });
    return true;
  }

  public seek(sec: number): void {
    if (this.paused && this.pausedBuffer) {
      this.pausedOffsetSec = Math.max(0, Math.min(this.pausedBuffer.duration - 0.05, sec));
      return;
    }
    const active = this.slots[this.activeSlotIdx];
    if (!active.trackId || !active.buffer) return;
    this.playBuffer(active.trackId, active.buffer, {
      fadeSec: 0.08,
      offsetSec: sec,
      loop: active.loop,
      forceRestart: true,
    });
  }

  public stop(fadeSec = 0.4): void {
    const now = this.ctx.currentTime;
    for (const slot of this.slots) {
      if (!slot.source) continue;
      if (slot.stopTimer) {
        clearTimeout(slot.stopTimer);
        slot.stopTimer = null;
      }
      const src = slot.source;
      src.onended = null;
      slot.gain.gain.cancelScheduledValues(now);
      slot.gain.gain.setTargetAtTime(0.0001, now, Math.max(0.025, fadeSec / 3.2));
      slot.stopTimer = setTimeout(() => {
        slot.stopTimer = null;
        if (slot.source === src) {
          this.disposeSlotSource(slot);
          if (!this.paused) {
            slot.trackId = null;
            slot.buffer = null;
          }
        }
      }, Math.max(40, Math.round((fadeSec + 0.14) * 1000)));
    }
  }

  public getActiveTrackId(): BgmTrackId | null {
    if (this.paused) return this.pausedTrackId;
    return this.slots[this.activeSlotIdx].trackId;
  }

  public isPlaying(): boolean {
    const active = this.slots[this.activeSlotIdx];
    return !this.paused && active.source !== null;
  }

  public getSnapshot(): BgmPlaybackSnapshot {
    if (this.paused && this.pausedTrackId && this.pausedBuffer) {
      return {
        trackId: this.pausedTrackId,
        active: false,
        paused: true,
        currentTimeSec: this.pausedOffsetSec,
        durationSec: this.pausedBuffer.duration,
      };
    }
    const active = this.slots[this.activeSlotIdx];
    if (!active.source || !active.trackId || !active.buffer) {
      return {
        trackId: null,
        active: false,
        paused: false,
        currentTimeSec: 0,
        durationSec: 0,
      };
    }
    const dur = Math.max(0.1, active.buffer.duration);
    const elapsed = Math.max(0, this.ctx.currentTime - active.startedAtCtxTime);
    const rawPos = active.offsetAtStartSec + elapsed;
    const currentTimeSec = active.loop ? rawPos % dur : Math.min(dur, rawPos);
    return {
      trackId: active.trackId,
      active: true,
      paused: false,
      currentTimeSec,
      durationSec: dur,
    };
  }
}
