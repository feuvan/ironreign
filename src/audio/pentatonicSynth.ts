// Backwards-compatible public audio facade for Iron Reign.
// Delegates to the modular three-bus AudioDirector (18 BGM tracks, 7 Ambience beds,
// 28 hybrid SFX/Stingers, Sound Room Jukebox mode, and procedural pentatonic fallback).

import {
  audioDirector,
  loadPersistedVolumes,
  type JukeboxChangeListener,
  type JukeboxLoopMode,
  type JukeboxState,
  type PersistedVolumes,
  type PlaybackSourceKind,
  type ScoreChangeListener,
} from "./audioDirector";
import {
  ALL_CUE_NAMES,
  AMBIENCE_BY_ID,
  AMBIENCE_CATALOG,
  BGM_BY_ID,
  BGM_CATALOG,
  resolveAmbienceForContext,
  resolveAudioAssetUrl,
  resolveBgmTrackId,
  resolveTitleThemeUrl,
  SFX_CATALOG,
  TITLE_THEME_ASSET_PATH,
  type AmbienceId,
  type AmbienceMeta,
  type BgmChapterId,
  type BgmTrackId,
  type BgmTrackMeta,
  type CueName,
  type SfxAssetMeta,
} from "./audioManifest";
import type {
  ActiveScoreDescriptor,
  AdaptiveAudioContext,
  AudioScene,
  AudioSeason,
  PentatonicNoteName,
} from "./modalComposer";
import {
  PENTATONIC_BASE_HZ,
  type CueTelemetryEvent,
  type OfflineCueRenderResult,
} from "./sfxBank";
import { triggerHapticForCue } from "../platform/tactile";

export {
  ALL_CUE_NAMES,
  AMBIENCE_BY_ID,
  AMBIENCE_CATALOG,
  audioDirector,
  BGM_BY_ID,
  BGM_CATALOG,
  loadPersistedVolumes,
  PENTATONIC_BASE_HZ,
  resolveAmbienceForContext,
  resolveAudioAssetUrl,
  resolveBgmTrackId,
  resolveTitleThemeUrl,
  SFX_CATALOG,
  TITLE_THEME_ASSET_PATH,
};

export type {
  ActiveScoreDescriptor,
  AdaptiveAudioContext,
  AmbienceId,
  AmbienceMeta,
  AudioScene,
  AudioSeason,
  BgmChapterId,
  BgmTrackId,
  BgmTrackMeta,
  CueName,
  CueTelemetryEvent,
  JukeboxChangeListener,
  JukeboxLoopMode,
  JukeboxState,
  OfflineCueRenderResult,
  PentatonicNoteName,
  PersistedVolumes,
  PlaybackSourceKind,
  ScoreChangeListener,
  SfxAssetMeta,
};

export const pentatonicSynth = audioDirector;

export function playCue(cueName: CueName): CueTelemetryEvent {
  triggerHapticForCue(cueName);
  return audioDirector.playCue(cueName);
}

export function getCueTelemetry(): CueTelemetryEvent[] {
  return audioDirector.getCueTelemetry();
}

export function clearCueTelemetry(): void {
  audioDirector.clearCueTelemetry();
}

export function renderCueOffline(
  cueName: CueName,
  durationSec = 0.5
): Promise<OfflineCueRenderResult> {
  return audioDirector.renderCueOffline(cueName, durationSec);
}

if (typeof window !== "undefined") {
  const audioApi = {
    playCue,
    getCueTelemetry,
    clearCueTelemetry,
    renderCueOffline,
    setMuted: (muted: boolean) => audioDirector.setMuted(muted),
    isMuted: () => audioDirector.isMuted(),
    getActiveScoreDescriptor: () => audioDirector.getActiveScoreDescriptor(),
    isTitleThemeActive: () => audioDirector.isTitleThemeActive(),
    hasTitleThemeBuffer: () => audioDirector.hasTitleThemeBuffer(),
    getActiveAmbienceId: () => audioDirector.getActiveAmbienceId(),
    getJukeboxState: () => audioDirector.getJukeboxState(),
  };
  (window as unknown as Record<string, unknown>).__ironReignAudio = audioApi;
  (window as unknown as Record<string, unknown>).__ironreignAudio = audioApi;
}
