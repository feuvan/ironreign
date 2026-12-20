import React, { useEffect, useState } from "react";
import {
  BGM_BY_ID,
  BGM_CATALOG,
  pentatonicSynth,
  playCue,
  type BgmChapterId,
  type BgmTrackMeta,
  type JukeboxState,
} from "../../audio/pentatonicSynth";
import { useTranslation } from "../../i18n";
import { isInteractiveKeyTarget, useModalFocusTrap } from "../hooks/useModalFocusTrap";

export interface MusicPlayerModalProps {
  onClose: () => void;
}

const CHAPTER_ORDER: ReadonlyArray<BgmChapterId> = [
  "overture",
  "realm",
  "cities",
  "conflict",
  "finale",
];

function formatDuration(sec: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(sec) ? sec : 0));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export const MusicPlayerModal: React.FC<MusicPlayerModalProps> = ({ onClose }) => {
  const { t } = useTranslation(["map", "common"]);
  const [jukebox, setJukebox] = useState<JukeboxState>(() => pentatonicSynth.getJukeboxState());
  const [musicVol, setMusicVol] = useState<number>(() => pentatonicSynth.getMusicVolume());
  const [muted, setMuted] = useState<boolean>(() => pentatonicSynth.isMuted());
  const focusTrapRef = useModalFocusTrap<HTMLDivElement>();

  useEffect(() => {
    const initial = pentatonicSynth.enterJukeboxMode();
    setJukebox(initial);

    const unsub = pentatonicSynth.subscribeJukebox((next) => {
      setJukebox(next);
    });

    const tick = window.setInterval(() => {
      setJukebox(pentatonicSynth.getJukeboxState());
    }, 250);

    return () => {
      window.clearInterval(tick);
      unsub();
      pentatonicSynth.exitJukeboxMode();
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) {
        return;
      }
      // QA-029: Space/Enter on a focused control activates that control (native semantics).
      if ((e.key === " " || e.key === "Enter") && isInteractiveKeyTarget(e.target)) {
        return;
      }
      if (e.key === " ") {
        e.preventDefault();
        if (pentatonicSynth.getJukeboxState().paused) {
          pentatonicSynth.resumeJukebox();
        } else {
          pentatonicSynth.pauseJukebox();
        }
      } else if (e.key === "ArrowDown" || e.key === "ArrowRight") {
        e.preventDefault();
        playCue("bamboo_tick");
        pentatonicSynth.nextJukeboxTrack();
      } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
        e.preventDefault();
        playCue("bamboo_tick");
        pentatonicSynth.prevJukeboxTrack();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const activeMeta: BgmTrackMeta = BGM_BY_ID[jukebox.trackId] ?? BGM_CATALOG[0]!;
  const isPlaying = jukebox.playing && !jukebox.paused;
  const maxDur = Math.max(1, jukebox.durationSec || activeMeta.nominalDurationSec);
  const clampedPos = Math.max(0, Math.min(maxDur, jukebox.currentTimeSec));

  const handleTogglePlayPause = () => {
    playCue("bamboo_tick");
    if (jukebox.paused || !jukebox.playing) {
      pentatonicSynth.resumeJukebox();
    } else {
      pentatonicSynth.pauseJukebox();
    }
  };

  const handleToggleLoop = () => {
    playCue("bamboo_tick");
    pentatonicSynth.setJukeboxLoopMode(jukebox.loopMode === "single" ? "list" : "single");
  };

  const handleToggleMute = () => {
    const next = !muted;
    setMuted(next);
    pentatonicSynth.setMuted(next);
    if (!next) playCue("bamboo_tick");
  };

  const handleClose = () => {
    playCue("page_turn");
    onClose();
  };

  return (
    <div
      className="ir-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={t("map:jukebox.ariaLabel")}
      data-testid="music-player-modal"
      style={{ zIndex: 74 }}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          handleClose();
        }
      }}
    >
      <div
        ref={focusTrapRef}
        className="ir-woodblock-panel ir-modal-card"
        style={{ width: "min(760px, 95vw)", maxHeight: "90vh", display: "flex", flexDirection: "column" }}
      >
        <div className="ir-modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <h2 className="ir-modal-title">{t("map:jukebox.title")}</h2>
            <span className="ir-badge" style={{ opacity: 0.9 }}>
              {t("map:jukebox.subtitle", { count: BGM_CATALOG.length })}
            </span>
          </div>
          <button
            type="button"
            className="ir-ink-btn"
            onClick={handleClose}
            data-testid="jukebox-close-btn"
          >
            {t("common:actions.closeScrollExit")}
          </button>
        </div>

        <div
          className="ir-modal-body"
          style={{ display: "flex", flexDirection: "column", gap: 14, overflow: "hidden" }}
        >
          {/* Now Playing Console */}
          <section
            className="ir-aged-card"
            data-testid="jukebox-now-playing"
            style={{
              padding: "14px 16px",
              display: "flex",
              flexDirection: "column",
              gap: 10,
              background: "linear-gradient(135deg, rgba(28, 22, 17, 0.94), rgba(44, 34, 24, 0.92))",
              color: "#f2e7d2",
              border: "1px solid rgba(214, 178, 104, 0.42)",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <span
                    style={{
                      fontSize: 11,
                      fontWeight: 700,
                      letterSpacing: "0.08em",
                      color: "#d6b268",
                      padding: "2px 7px",
                      borderRadius: 3,
                      border: "1px solid rgba(214, 178, 104, 0.45)",
                      background: "rgba(214, 178, 104, 0.12)",
                    }}
                  >
                    {String(activeMeta.trackNumber).padStart(2, "0")} / {String(BGM_CATALOG.length).padStart(2, "0")}
                  </span>
                  <h3
                    style={{
                      margin: 0,
                      fontSize: 19,
                      fontWeight: 700,
                      color: "#faf0dc",
                      letterSpacing: "0.05em",
                    }}
                    data-testid="jukebox-active-title"
                  >
                    {t(`map:settings.score.${activeMeta.pieceKey}`)}
                  </h3>
                  <span
                    style={{
                      fontSize: 11.5,
                      color: "#f6dfaa",
                      padding: "2px 8px",
                      borderRadius: 10,
                      background: "rgba(180, 56, 44, 0.34)",
                      border: "1px solid rgba(218, 102, 86, 0.45)",
                    }}
                  >
                    {t(`map:settings.score.mode_${activeMeta.mode}`)}
                  </span>
                </div>
                <div style={{ fontSize: 12, color: "rgba(232, 218, 195, 0.82)" }}>
                  {t(`map:settings.score.${activeMeta.ensembleKey}`)} · {activeMeta.bpm} BPM ·{" "}
                  {jukebox.loading
                    ? t("map:jukebox.loading")
                    : jukebox.source === "mastered"
                    ? t("map:settings.score.sourceMastered")
                    : t("map:settings.score.sourceProcedural")}
                </div>
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontSize: 11.5, color: "#cbbba0" }}>
                  {t("map:settings.musicVolLabel")}
                </span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={Math.round(musicVol * 100)}
                  onChange={(e) => {
                    const v = Number(e.target.value) / 100;
                    setMusicVol(v);
                    pentatonicSynth.setMusicVolume(v);
                  }}
                  style={{ width: 92, accentColor: "#d6b268" }}
                  data-testid="jukebox-volume-slider"
                />
                <button
                  type="button"
                  className="ir-ink-btn"
                  onClick={handleToggleMute}
                  style={{ fontSize: 11.5, padding: "4px 9px" }}
                  data-testid="jukebox-mute-btn"
                >
                  {muted ? t("common:audio.muted") : t("common:audio.music")}
                </button>
              </div>
            </div>

            {/* Progress Bar */}
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <span
                style={{ fontSize: 11.5, fontVariantNumeric: "tabular-nums", color: "#d8c7aa", minWidth: 40 }}
                data-testid="jukebox-current-time"
              >
                {formatDuration(clampedPos)}
              </span>
              <input
                type="range"
                min={0}
                max={Math.floor(maxDur)}
                step={1}
                value={Math.floor(clampedPos)}
                onChange={(e) => {
                  pentatonicSynth.seekJukebox(Number(e.target.value));
                }}
                aria-label={t("map:jukebox.progressAria")}
                style={{ flex: 1, accentColor: "#d6b268", cursor: "pointer" }}
                data-testid="jukebox-progress-slider"
              />
              <span
                style={{ fontSize: 11.5, fontVariantNumeric: "tabular-nums", color: "#d8c7aa", minWidth: 40, textAlign: "right" }}
                data-testid="jukebox-total-time"
              >
                {formatDuration(maxDur)}
              </span>
            </div>

            {/* Transport Controls */}
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <button
                  type="button"
                  className="ir-ink-btn"
                  onClick={() => {
                    playCue("bamboo_tick");
                    pentatonicSynth.prevJukeboxTrack();
                  }}
                  data-testid="jukebox-prev-btn"
                >
                  {t("map:jukebox.prevBtn")}
                </button>
                <button
                  type="button"
                  className="ir-ink-btn"
                  onClick={handleTogglePlayPause}
                  style={{
                    minWidth: 92,
                    borderColor: "rgba(214, 178, 104, 0.72)",
                    background: "rgba(180, 56, 44, 0.42)",
                    color: "#fff5e0",
                    fontWeight: 700,
                  }}
                  data-testid="jukebox-play-pause-btn"
                >
                  {isPlaying ? t("map:jukebox.pauseBtn") : t("map:jukebox.playBtn")}
                </button>
                <button
                  type="button"
                  className="ir-ink-btn"
                  onClick={() => {
                    playCue("bamboo_tick");
                    pentatonicSynth.nextJukeboxTrack();
                  }}
                  data-testid="jukebox-next-btn"
                >
                  {t("map:jukebox.nextBtn")}
                </button>
              </div>

              <button
                type="button"
                className="ir-ink-btn"
                onClick={handleToggleLoop}
                style={{ fontSize: 12 }}
                data-testid="jukebox-loop-btn"
              >
                {jukebox.loopMode === "single"
                  ? t("map:jukebox.loopSingle")
                  : t("map:jukebox.loopList")}
              </button>
            </div>
          </section>

          {/* 18-Track Anthology Scroll List */}
          <div
            style={{
              overflowY: "auto",
              maxHeight: "48vh",
              paddingRight: 4,
              display: "flex",
              flexDirection: "column",
              gap: 12,
            }}
            data-testid="jukebox-track-list"
          >
            {CHAPTER_ORDER.map((chapter) => {
              const tracks = BGM_CATALOG.filter((item) => item.chapter === chapter);
              return (
                <div key={chapter} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <div
                    style={{
                      fontSize: 11.5,
                      fontWeight: 700,
                      letterSpacing: "0.1em",
                      color: "#7a2c24",
                      paddingBottom: 3,
                      borderBottom: "1px dashed rgba(110, 88, 58, 0.28)",
                    }}
                  >
                    {t(`map:jukebox.chapter_${chapter}`)}
                  </div>
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fill, minmax(290px, 1fr))",
                      gap: 7,
                    }}
                  >
                    {tracks.map((track) => {
                      const selected = track.id === jukebox.trackId;
                      return (
                        <button
                          key={track.id}
                          type="button"
                          onClick={() => {
                            playCue("bamboo_tick");
                            pentatonicSynth.playJukeboxTrack(track.id, 0);
                          }}
                          data-testid={`jukebox-track-${track.id}`}
                          aria-pressed={selected}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                            padding: "8px 11px",
                            borderRadius: 5,
                            textAlign: "left",
                            cursor: "pointer",
                            border: selected
                              ? "1.5px solid #9d2e24"
                              : "1px solid rgba(110, 88, 58, 0.26)",
                            background: selected
                              ? "linear-gradient(135deg, rgba(157, 46, 36, 0.14), rgba(214, 178, 104, 0.18))"
                              : "rgba(247, 239, 223, 0.72)",
                            color: "#2b251f",
                            transition: "border-color 140ms ease, background 140ms ease",
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0 }}>
                            <span
                              style={{
                                fontSize: 11,
                                fontWeight: 700,
                                fontVariantNumeric: "tabular-nums",
                                color: selected ? "#9d2e24" : "#786855",
                                minWidth: 20,
                              }}
                            >
                              {String(track.trackNumber).padStart(2, "0")}
                            </span>
                            <div style={{ display: "flex", flexDirection: "column", gap: 1, minWidth: 0 }}>
                              <span
                                style={{
                                  fontSize: 13.5,
                                  fontWeight: selected ? 700 : 600,
                                  color: selected ? "#7a1f18" : "#261f18",
                                  whiteSpace: "nowrap",
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                }}
                              >
                                {t(`map:settings.score.${track.pieceKey}`)}
                              </span>
                              <span
                                style={{
                                  fontSize: 11,
                                  color: "#6b5d4c",
                                  whiteSpace: "nowrap",
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                }}
                              >
                                {t(`map:settings.score.mode_${track.mode}`)} ·{" "}
                                {t(`map:settings.score.${track.ensembleKey}`)}
                              </span>
                            </div>
                          </div>
                          <span
                            style={{
                              fontSize: 11,
                              fontVariantNumeric: "tabular-nums",
                              color: selected ? "#9d2e24" : "#7c6d5a",
                              flexShrink: 0,
                            }}
                          >
                            {formatDuration(track.nominalDurationSec)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>

          <div
            style={{
              textAlign: "center",
              fontSize: 11.5,
              color: "#6b5d4c",
              letterSpacing: "0.04em",
            }}
          >
            {t("map:jukebox.footerHint")}
          </div>
        </div>
      </div>
    </div>
  );
};
