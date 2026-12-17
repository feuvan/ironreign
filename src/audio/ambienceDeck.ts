// Dual-deck environmental ambience player with slow 2.2s equal-power crossfading.
// Keeps `battle_field` and `duel_arena` completely independent from map/city soundscapes.

import { AMBIENCE_BY_ID, type AmbienceId } from "./audioManifest";

interface AmbienceSlot {
  gain: GainNode;
  source: AudioBufferSourceNode | null;
  id: AmbienceId | null;
  stopTimer: ReturnType<typeof setTimeout> | null;
}

export class AmbienceDeck {
  private readonly ctx: AudioContext;
  private readonly slots: [AmbienceSlot, AmbienceSlot];
  private activeSlotIdx: 0 | 1 = 0;

  constructor(ctx: AudioContext, destination: AudioNode) {
    this.ctx = ctx;
    const makeSlot = (): AmbienceSlot => {
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, ctx.currentTime);
      g.connect(destination);
      return { gain: g, source: null, id: null, stopTimer: null };
    };
    this.slots = [makeSlot(), makeSlot()];
  }

  private disposeSlot(slot: AmbienceSlot): void {
    if (slot.stopTimer) {
      clearTimeout(slot.stopTimer);
      slot.stopTimer = null;
    }
    if (slot.source) {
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

  public playBuffer(id: AmbienceId, buffer: AudioBuffer, fadeSec = 2.2): void {
    const active = this.slots[this.activeSlotIdx];
    if (active.source && active.id === id) {
      return;
    }

    const now = this.ctx.currentTime;
    const outgoing = this.slots[this.activeSlotIdx];
    this.activeSlotIdx = this.activeSlotIdx === 0 ? 1 : 0;
    const incoming = this.slots[this.activeSlotIdx];

    if (outgoing.source) {
      if (outgoing.stopTimer) {
        clearTimeout(outgoing.stopTimer);
        outgoing.stopTimer = null;
      }
      const outSrc = outgoing.source;
      outgoing.gain.gain.cancelScheduledValues(now);
      outgoing.gain.gain.setTargetAtTime(0.0001, now, Math.max(0.05, fadeSec / 3.0));
      outgoing.stopTimer = setTimeout(() => {
        outgoing.stopTimer = null;
        if (outgoing.source === outSrc) {
          this.disposeSlot(outgoing);
          outgoing.id = null;
        }
      }, Math.round((fadeSec + 0.35) * 1000));
    }

    this.disposeSlot(incoming);
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    src.connect(incoming.gain);

    const targetGain = AMBIENCE_BY_ID[id]?.gainTrim ?? 0.72;
    incoming.gain.gain.cancelScheduledValues(now);
    incoming.gain.gain.setValueAtTime(0.0001, now);
    incoming.gain.gain.setTargetAtTime(targetGain, now + 0.02, Math.max(0.05, fadeSec / 3.0));

    incoming.source = src;
    incoming.id = id;
    src.start(now);
  }

  public stop(fadeSec = 1.2): void {
    const now = this.ctx.currentTime;
    for (const slot of this.slots) {
      if (!slot.source) continue;
      if (slot.stopTimer) {
        clearTimeout(slot.stopTimer);
        slot.stopTimer = null;
      }
      const src = slot.source;
      slot.gain.gain.cancelScheduledValues(now);
      slot.gain.gain.setTargetAtTime(0.0001, now, Math.max(0.04, fadeSec / 3.0));
      slot.stopTimer = setTimeout(() => {
        slot.stopTimer = null;
        if (slot.source === src) {
          this.disposeSlot(slot);
          slot.id = null;
        }
      }, Math.max(60, Math.round((fadeSec + 0.25) * 1000)));
    }
  }

  public getActiveId(): AmbienceId | null {
    return this.slots[this.activeSlotIdx].id;
  }
}
