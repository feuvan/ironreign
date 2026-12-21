import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { playCue } from "../../audio/pentatonicSynth";
import { useTranslation } from "../../i18n";
import { artAssetUrl, resolvePortraitArtKey } from "../../ink/artAssets";
import { platformBridge, type PackSourceInfo, type SaveSlotMeta } from "../../platform/bridge";
import {
  AUTOSAVE_SLOT_IDS,
  deserializeSave,
  exportChronicleMarkdown,
  isAutosaveSlotId,
  isQuicksaveSlotId,
  MANUAL_SLOT_IDS,
  MissingPackError,
  QUICKSAVE_SLOT_ID,
  restoreWorldFromSave,
  SaveCorruptedError,
  SaveVersionTooNewError,
  serializeSave,
  sortSlotsNewestFirst,
  validateSaveCompatibility,
  validateSaveImportJson,
} from "../../sim/saveLoad";
import type { AutosaveFrequency, Character, TrackId, WorldState } from "../../sim/types";
import { invalidateAutosaveSlotCache, type AutosaveSettings } from "../autosave";
import { useModalFocusTrap } from "../hooks/useModalFocusTrap";
import { SealStampButton } from "./SealStampButton";

export interface SaveLoadModalProps {
  state: WorldState | null;
  /** True when the live session has progress newer than its last manual/quick/auto save. */
  hasUnsavedProgress?: boolean;
  /** Notified with the exact snapshot persisted by a successful manual/quick save. */
  onSaveCompleted?: (saved: WorldState) => void;
  availablePacks: PackSourceInfo[];
  autosaveSettings: AutosaveSettings;
  onChangeAutosaveSettings: (next: AutosaveSettings) => void;
  onSaveMutated?: () => void;
  onEnsurePackLoaded?: (packId: string) => Promise<void>;
  onLoadWorld: (restored: WorldState, warningMsg?: string) => void;
  onClose: () => void;
}

const MAX_IMPORT_SAVE_BYTES = 16 * 1024 * 1024;

const TRACK_COLORS: Record<TrackId, string> = {
  sect: "#2e6d8a",
  court: "#9e2d25",
  merchant: "#8f661d",
  outlaw: "#326e5a",
};

function formatRealTimestamp(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(
    d.getMinutes()
  )}`;
}

function resolveSlotPortraitUrl(slot: SaveSlotMeta): string {
  const m = slot.meta;
  const fakeChar = {
    id: m?.playerCharId || slot.slotId,
    name: slot.protagonistName || "",
    gender: m?.gender || "male",
    track: m?.track || "sect",
    age: m?.age || 25,
    portraitGene: {
      portraitPreset: m?.portraitPreset,
      outfitStyle: m?.outfitStyle || "wandering_swordsman",
    },
  } as unknown as Character;
  const artKey = resolvePortraitArtKey(fakeChar);
  return artAssetUrl(`portraits/${artKey}.jpg`);
}

export const SaveLoadModal: React.FC<SaveLoadModalProps> = ({
  state,
  hasUnsavedProgress = false,
  onSaveCompleted,
  availablePacks,
  autosaveSettings,
  onChangeAutosaveSettings,
  onSaveMutated,
  onEnsurePackLoaded,
  onLoadWorld,
  onClose,
}) => {
  const { t } = useTranslation(["city", "common"]);
  const [slots, setSlots] = useState<SaveSlotMeta[]>([]);
  const [saveNote, setSaveNote] = useState<string>("");
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState<boolean>(false);
  const [confirmOverwriteSlot, setConfirmOverwriteSlot] = useState<string | null>(null);
  const [confirmDeleteSlot, setConfirmDeleteSlot] = useState<string | null>(null);
  const [confirmLoadSlot, setConfirmLoadSlot] = useState<string | null>(null);
  const focusTrapRef = useModalFocusTrap<HTMLDivElement>();
  // QA-028: loading over a live session with unsaved progress requires a second confirmation.
  // Title-screen loads (state === null) and fully-saved sessions stay one-click.
  const requiresLoadConfirm = state !== null && hasUnsavedProgress;
  const requestLoad = (slotId: string) => {
    if (requiresLoadConfirm) {
      playCue("wood_clack");
      setConfirmOverwriteSlot(null);
      setConfirmDeleteSlot(null);
      setConfirmLoadSlot(slotId);
      return;
    }
    void handleLoad(slotId);
  };
  const [activeTab, setActiveTab] = useState<"all" | "manual" | "auto">("all");
  const [volatileStorage, setVolatileStorage] = useState<boolean>(() =>
    platformBridge.isStorageVolatile()
  );
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const refreshSlots = useCallback(async () => {
    try {
      const list = await platformBridge.listSlots();
      setSlots(list);
      setVolatileStorage(platformBridge.isStorageVolatile());
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void refreshSlots();
  }, [refreshSlots]);

  const slotMap = useMemo(() => {
    const m = new Map<string, SaveSlotMeta>();
    for (const s of slots) m.set(s.slotId, s);
    return m;
  }, [slots]);

  const latestSlot = useMemo(() => {
    const sorted = sortSlotsNewestFirst(slots);
    return sorted[0] ?? null;
  }, [slots]);

  const confirmContinueLatest = Boolean(
    latestSlot && confirmLoadSlot === latestSlot.slotId && requiresLoadConfirm
  );

  // QA-039: Two-step Escape key — cancel any active overwrite/delete/load/continue confirmation
  // and return to the slot list instead of closing the entire SaveLoadModal.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || busy) return;
      if (
        confirmOverwriteSlot !== null ||
        confirmDeleteSlot !== null ||
        confirmLoadSlot !== null ||
        confirmContinueLatest
      ) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        playCue("wood_clack");
        setConfirmOverwriteSlot(null);
        setConfirmDeleteSlot(null);
        setConfirmLoadSlot(null);
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      playCue("wood_clack");
      onClose();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    busy,
    confirmContinueLatest,
    confirmDeleteSlot,
    confirmLoadSlot,
    confirmOverwriteSlot,
    onClose,
  ]);

  const autosaveSlotsSorted = useMemo(() => {
    const existing = slots.filter((s) => isAutosaveSlotId(s.slotId));
    return sortSlotsNewestFirst(existing);
  }, [slots]);

  const quicksaveMeta = slotMap.get(QUICKSAVE_SLOT_ID) ?? null;

  const extraLegacySlotIds = useMemo(() => {
    const known = new Set<string>([
      ...MANUAL_SLOT_IDS,
      ...AUTOSAVE_SLOT_IDS,
      QUICKSAVE_SLOT_ID,
    ]);
    return slots.map((s) => s.slotId).filter((id) => !known.has(id));
  }, [slots]);

  const manualSlotIds = useMemo(
    () => [...MANUAL_SLOT_IDS, ...extraLegacySlotIds],
    [extraLegacySlotIds]
  );

  const formatSlotDisplayName = (slotId: string): string => {
    if (isQuicksaveSlotId(slotId)) return t("city:saveLoad.quickSlotName");
    const autoMatch = /^autosave_(\d+)$/.exec(slotId);
    if (autoMatch) return t("city:saveLoad.autoSlotName", { index: autoMatch[1] });
    const manualMatch = /^slot_(\d+)$/.exec(slotId);
    if (manualMatch) {
      return t("city:saveLoad.manualSlotName", {
        index: String(manualMatch[1]).padStart(2, "0"),
      });
    }
    return t("city:saveLoad.slotTitle", { slotId });
  };

  const formatReasonTag = (meta?: SaveSlotMeta["meta"]): string | null => {
    if (!meta) return null;
    if (meta.note) return meta.note;
    if (meta.reasonKey) return t(`city:saveLoad.reasons.${meta.reasonKey}`);
    return null;
  };

  const handleSave = async (slotId: string, kind: "manual" | "quick" = "manual") => {
    if (!state) return;
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    setConfirmOverwriteSlot(null);
    setConfirmDeleteSlot(null);
    setConfirmLoadSlot(null);
    try {
      const cleanId = slotId.trim();
      const existingNote = slotMap.get(cleanId)?.meta?.note;
      const resolvedNote =
        kind === "manual" ? saveNote.trim() || existingNote || undefined : undefined;
      const payload = serializeSave(state, new Date().toISOString(), {
        kind,
        note: resolvedNote,
      });
      await platformBridge.saveSlot(cleanId, payload);
      onSaveCompleted?.(state);
      playCue("seal_stamp");
      setStatusMsg(
        t("city:saveLoad.saveSuccess", { slotId: formatSlotDisplayName(cleanId) })
      );
      if (kind === "manual" && saveNote.trim()) {
        setSaveNote("");
      }
      onSaveMutated?.();
      await refreshSlots();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      playCue("alert");
    } finally {
      setBusy(false);
    }
  };

  const handleLoad = async (slotId: string) => {
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    setConfirmOverwriteSlot(null);
    setConfirmDeleteSlot(null);
    setConfirmLoadSlot(null);
    try {
      const raw = await platformBridge.loadSlot(slotId);
      const saveData = deserializeSave(raw);
      const packs = availablePacks.length > 0 ? availablePacks : await platformBridge.listPacks();
      const compat = validateSaveCompatibility(saveData, packs);
      if (onEnsurePackLoaded) {
        await onEnsurePackLoaded(saveData.packId);
      }
      const restored = restoreWorldFromSave(saveData, packs);
      playCue("seal_stamp");
      const warn = compat.versionMismatch
        ? t("city:saveLoad.loadVersionMismatch", { slotId })
        : undefined;
      onLoadWorld(restored, warn);
    } catch (err) {
      if (err instanceof MissingPackError) {
        setErrorMsg(
          t("city:saveLoad.missingPackError", {
            packId: err.packId,
            version: err.requiredVersion,
          })
        );
      } else if (err instanceof SaveVersionTooNewError) {
        setErrorMsg(
          t("common:saveLoad.versionTooNewError", {
            foundVersion: err.foundVersion,
            maxSupportedVersion: err.maxSupportedVersion,
          })
        );
      } else if (err instanceof SaveCorruptedError) {
        setErrorMsg(t("city:saveLoad.corruptedError", { message: err.message }));
      } else {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
      playCue("alert");
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (slotId: string) => {
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    setConfirmDeleteSlot(null);
    try {
      await platformBridge.deleteSlot(slotId);
      invalidateAutosaveSlotCache();
      playCue("wood_clack");
      setStatusMsg(
        t("city:saveLoad.deleteSuccess", { slotId: formatSlotDisplayName(slotId) })
      );
      onSaveMutated?.();
      await refreshSlots();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      playCue("alert");
    } finally {
      setBusy(false);
    }
  };

  const handleExportSlot = async (slotId: string) => {
    setErrorMsg(null);
    try {
      const raw = await platformBridge.loadSlot(slotId);
      const meta = slotMap.get(slotId);
      const safeHero = (meta?.protagonistName || "hero").replace(/[^\w\u4e00-\u9fff-]/g, "_");
      const filename = `ironreign-${safeHero}-${slotId}.json`;
      const out = await platformBridge.exportSaveFile(filename, raw);
      playCue("seal_stamp");
      if (out) {
        setStatusMsg(t("city:saveLoad.exportSaveSuccess", { path: out }));
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      playCue("alert");
    }
  };

  const handleImportSaveFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      if (file.size > MAX_IMPORT_SAVE_BYTES) {
        setErrorMsg(
          t("city:saveLoad.importFileTooLargeError", {
            maxMb: Math.round(MAX_IMPORT_SAVE_BYTES / (1024 * 1024)),
          })
        );
        playCue("alert");
        return;
      }
      const raw = await file.text();
      const packs = availablePacks.length > 0 ? availablePacks : await platformBridge.listPacks();
      const { saveData } = validateSaveImportJson(raw, packs);
      if (onEnsurePackLoaded) {
        await onEnsurePackLoaded(saveData.packId);
      }
      restoreWorldFromSave(saveData, packs);
      const targetSlot = MANUAL_SLOT_IDS.find((id) => !slotMap.has(id));
      if (!targetSlot) {
        setErrorMsg(t("city:saveLoad.importSlotsFullError"));
        playCue("alert");
        return;
      }
      await platformBridge.saveSlot(targetSlot, raw);
      playCue("seal_stamp");
      setStatusMsg(
        t("city:saveLoad.importSaveSuccess", {
          name: saveData.playerName,
          slotId: formatSlotDisplayName(targetSlot),
        })
      );
      onSaveMutated?.();
      await refreshSlots();
    } catch (err) {
      if (err instanceof MissingPackError) {
        setErrorMsg(
          t("city:saveLoad.missingPackError", {
            packId: err.packId,
            version: err.requiredVersion,
          })
        );
      } else if (err instanceof SaveVersionTooNewError) {
        setErrorMsg(
          t("common:saveLoad.versionTooNewError", {
            foundVersion: err.foundVersion,
            maxSupportedVersion: err.maxSupportedVersion,
          })
        );
      } else if (err instanceof SaveCorruptedError) {
        setErrorMsg(t("city:saveLoad.corruptedError", { message: err.message }));
      } else {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
      playCue("alert");
    } finally {
      e.target.value = "";
      setBusy(false);
    }
  };

  const handleExportChronicle = async () => {
    if (!state) return;
    setErrorMsg(null);
    try {
      const md = exportChronicleMarkdown(state);
      const heroName = state.characters[state.playerCharId]?.name ?? "hero";
      const outPath = await platformBridge.exportChronicle(`ironreign-${heroName}.md`, md);
      playCue("seal_stamp");
      if (outPath) {
        setStatusMsg(t("city:saveLoad.exportSuccess", { path: outPath }));
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const renderSlotCard = (
    slotId: string,
    meta: SaveSlotMeta | null,
    opts: { allowOverwrite: boolean; badgeKind: "auto" | "quick" | "manual"; isLatestAuto?: boolean }
  ) => {
    const isConfirmingOverwrite = confirmOverwriteSlot === slotId;
    const isConfirmingDelete = confirmDeleteSlot === slotId;
    const isConfirmingLoad = confirmLoadSlot === slotId && requiresLoadConfirm;
    const reasonOrNote = formatReasonTag(meta?.meta);
    const realTime = meta ? formatRealTimestamp(meta.updatedAt) : "";
    const track = meta?.meta?.track;

    return (
      <div
        key={slotId}
        className={`ir-save-card ${meta ? "occupied" : "empty"} ir-save-card--${opts.badgeKind}`}
        data-testid={`save-slot-row-${slotId}`}
      >
        <div className="ir-save-card-main">
          {meta ? (
            <img
              src={resolveSlotPortraitUrl(meta)}
              alt=""
              className="ir-save-card-portrait"
            />
          ) : (
            <div className="ir-save-card-portrait empty" aria-hidden="true">
              {opts.badgeKind === "quick" ? "F5" : opts.badgeKind === "auto" ? "A" : "·"}
            </div>
          )}

          <div className="ir-save-card-info">
            <div className="ir-save-card-title-row">
              <span className={`ir-save-kind-badge ir-save-kind-badge--${opts.badgeKind}`}>
                {formatSlotDisplayName(slotId)}
              </span>
              {opts.isLatestAuto && (
                <span className="ir-save-latest-tag">{t("city:saveLoad.latestBadge")}</span>
              )}
              {meta?.protagonistName && (
                <strong className="ir-save-hero-name">{meta.protagonistName}</strong>
              )}
              {track && (
                <span
                  className="ir-save-track-tag"
                  style={{ color: TRACK_COLORS[track], borderColor: `${TRACK_COLORS[track]}55` }}
                >
                  {t(`common:tracks.${track}`)}
                </span>
              )}
              {reasonOrNote && (
                <span className="ir-save-note-pill" title={reasonOrNote}>
                  {reasonOrNote}
                </span>
              )}
            </div>

            {meta ? (
              <div className="ir-save-card-meta-row">
                <span>
                  {t("city:shared.dateYMD", {
                    year: meta.year ?? "?",
                    month: meta.month ?? "?",
                    day: meta.day ?? "?",
                  })}
                </span>
                {meta.meta?.locationName && (
                  <>
                    <span>·</span>
                    <span>{meta.meta.locationName}</span>
                  </>
                )}
                {meta.meta?.orgName && meta.meta.orgName !== meta.meta?.locationName && (
                  <>
                    <span>·</span>
                    <span>{meta.meta.orgName}</span>
                  </>
                )}
                {typeof meta.meta?.wealth === "number" && (
                  <>
                    <span>·</span>
                    <span>{t("city:saveLoad.wealthShort", { wealth: meta.meta.wealth })}</span>
                  </>
                )}
                {realTime && (
                  <>
                    <span>·</span>
                    <span className="ir-save-real-time">{realTime}</span>
                  </>
                )}
              </div>
            ) : (
              <div className="ir-save-card-meta-row muted">{t("city:saveLoad.slotEmpty")}</div>
            )}
          </div>
        </div>

        <div className="ir-save-card-actions">
          {isConfirmingOverwrite ? (
            <>
              <button
                type="button"
                className="ir-plaque-btn"
                style={{ background: "#8F221D", borderColor: "#f2cf84", color: "#fbf3e3" }}
                disabled={busy}
                onClick={() =>
                  void handleSave(slotId, opts.badgeKind === "quick" ? "quick" : "manual")
                }
                data-testid={`confirm-overwrite-btn-${slotId}`}
              >
                {t("city:saveLoad.confirmOverwriteBtn")}
              </button>
              <button
                type="button"
                className="ir-ink-btn"
                onClick={() => setConfirmOverwriteSlot(null)}
              >
                {t("common:actions.cancel")}
              </button>
            </>
          ) : isConfirmingDelete ? (
            <>
              <button
                type="button"
                className="ir-plaque-btn"
                style={{ background: "#7a1d19", borderColor: "#e68576", color: "#fbf3e3" }}
                disabled={busy}
                onClick={() => void handleDelete(slotId)}
                data-testid={`confirm-delete-btn-${slotId}`}
              >
                {t("city:saveLoad.confirmDeleteBtn")}
              </button>
              <button
                type="button"
                className="ir-ink-btn"
                onClick={() => setConfirmDeleteSlot(null)}
              >
                {t("common:actions.cancel")}
              </button>
            </>
          ) : isConfirmingLoad ? (
            <>
              <span className="ir-save-confirm-warn" role="alert">
                {t("common:safeguard.unsavedLoadWarn")}
              </span>
              <button
                type="button"
                className="ir-plaque-btn"
                style={{ background: "#8F221D", borderColor: "#f2cf84", color: "#fbf3e3" }}
                disabled={busy}
                onClick={() => void handleLoad(slotId)}
                data-testid={`confirm-load-btn-${slotId}`}
              >
                {t("common:safeguard.confirmLoadBtn")}
              </button>
              <button
                type="button"
                className="ir-ink-btn"
                onClick={() => setConfirmLoadSlot(null)}
              >
                {t("common:actions.cancel")}
              </button>
            </>
          ) : (
            <>
              {state && opts.allowOverwrite && (
                <button
                  type="button"
                  className="ir-ink-btn"
                  disabled={busy}
                  onClick={() => {
                    playCue("wood_clack");
                    if (meta && (opts.badgeKind === "manual" || opts.badgeKind === "quick")) {
                      setConfirmDeleteSlot(null);
                      setConfirmLoadSlot(null);
                      setConfirmOverwriteSlot(slotId);
                    } else {
                      void handleSave(slotId, opts.badgeKind === "quick" ? "quick" : "manual");
                    }
                  }}
                  data-testid={`save-btn-${slotId}`}
                >
                  {meta ? t("city:saveLoad.overwriteBtn") : t("city:saveLoad.saveIntoEmptyBtn")}
                </button>
              )}
              {meta && (
                <>
                  <button
                    type="button"
                    className="ir-plaque-btn"
                    disabled={busy}
                    onClick={() => requestLoad(slotId)}
                    data-testid={`load-btn-${slotId}`}
                  >
                    {t("city:saveLoad.loadBtn")}
                  </button>
                  <button
                    type="button"
                    className="ir-ink-btn"
                    disabled={busy}
                    onClick={() => void handleExportSlot(slotId)}
                    data-testid={`export-btn-${slotId}`}
                    title={t("city:saveLoad.exportSaveTitle")}
                  >
                    {t("city:saveLoad.exportSaveBtn")}
                  </button>
                  <button
                    type="button"
                    className="ir-ink-btn"
                    disabled={busy}
                    onClick={() => {
                      playCue("wood_clack");
                      setConfirmOverwriteSlot(null);
                      setConfirmLoadSlot(null);
                      setConfirmDeleteSlot(slotId);
                    }}
                    data-testid={`delete-btn-${slotId}`}
                  >
                    {t("city:saveLoad.deleteBtn")}
                  </button>
                </>
              )}
            </>
          )}
        </div>
      </div>
    );
  };

  return (
    <div
      className="ir-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={t("common:safeguard.saveLoadAria")}
      data-testid="save-load-modal"
      style={{ zIndex: 66 }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) {
          playCue("wood_clack");
          onClose();
        }
      }}
    >
      <div
        ref={focusTrapRef}
        className="ir-woodblock-panel ir-modal-card"
        style={{ width: "min(880px, 95vw)", maxHeight: "90vh" }}
      >
        <div className="ir-modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <h2 className="ir-modal-title">{t("city:saveLoad.title")}</h2>
            <span className="ir-badge" style={{ opacity: 0.88 }}>
              {t("city:saveLoad.slotCountBadge", {
                used: slots.length,
                manualMax: MANUAL_SLOT_IDS.length,
              })}
            </span>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <input
              ref={importInputRef}
              type="file"
              accept=".json"
              style={{ display: "none" }}
              onChange={(e) => void handleImportSaveFile(e)}
            />
            <button
              type="button"
              className="ir-ink-btn"
              disabled={busy}
              onClick={() => {
                playCue("wood_clack");
                importInputRef.current?.click();
              }}
              data-testid="import-save-btn"
            >
              {t("city:saveLoad.importSaveBtn")}
            </button>
            {state && (
              <button
                type="button"
                className="ir-plaque-btn"
                onClick={handleExportChronicle}
                data-testid="export-chronicle-btn"
              >
                {t("city:saveLoad.exportChronicleBtn")}
              </button>
            )}
            <button
              type="button"
              className="ir-ink-btn"
              onClick={() => {
                playCue("wood_clack");
                onClose();
              }}
              data-testid="saveload-close-btn"
            >
              {t("city:shared.close")}
            </button>
          </div>
        </div>

        <div className="ir-modal-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {volatileStorage && (
            <div
              className="ir-aged-card"
              style={{
                padding: "8px 12px",
                borderColor: "#A66A2C",
                background: "#FDF3E4",
                color: "#734210",
                fontSize: 13,
              }}
              data-testid="saveload-volatile-warning"
            >
              {t("city:saveLoad.volatileStorageWarn")}
            </div>
          )}
          {errorMsg && (
            <div className="ir-error-banner" data-testid="saveload-error">
              {errorMsg}
            </div>
          )}
          {statusMsg && (
            <div
              className="ir-aged-card"
              style={{
                padding: "8px 12px",
                borderColor: "#4B6D5B",
                color: "#2D4C3E",
                fontSize: 13,
                fontWeight: 600,
              }}
              data-testid="saveload-status"
            >
              {statusMsg}
            </div>
          )}

          {/* Prominent Hero Banner: One-Click Resume Latest Save */}
          {latestSlot && (
            <section className="ir-save-continue-banner" data-testid="continue-latest-banner">
              <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0, flex: 1 }}>
                <img
                  src={resolveSlotPortraitUrl(latestSlot)}
                  alt=""
                  className="ir-save-continue-portrait"
                />
                <div style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 3 }}>
                  <div className="ir-save-continue-eyebrow">
                    <span>★ {t("city:saveLoad.continueLatestHeading")}</span>
                    <span className="ir-save-continue-slot-tag">
                      {formatSlotDisplayName(latestSlot.slotId)}
                    </span>
                  </div>
                  <div className="ir-save-continue-hero">
                    <span>{latestSlot.protagonistName || t("common:character.unnamedHero")}</span>
                    {latestSlot.meta?.locationName && (
                      <span className="ir-save-continue-sub">
                        · {latestSlot.meta.locationName}
                      </span>
                    )}
                  </div>
                  <div className="ir-save-continue-meta">
                    <span>
                      {t("city:shared.dateYMD", {
                        year: latestSlot.year ?? "?",
                        month: latestSlot.month ?? "?",
                        day: latestSlot.day ?? "?",
                      })}
                    </span>
                    {formatReasonTag(latestSlot.meta) && (
                      <>
                        <span>·</span>
                        <span>{formatReasonTag(latestSlot.meta)}</span>
                      </>
                    )}
                    {formatRealTimestamp(latestSlot.updatedAt) && (
                      <>
                        <span>·</span>
                        <span>{formatRealTimestamp(latestSlot.updatedAt)}</span>
                      </>
                    )}
                  </div>
                </div>
              </div>

              {confirmLoadSlot === latestSlot.slotId && requiresLoadConfirm ? (
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <span className="ir-save-confirm-warn" role="alert">
                    {t("common:safeguard.unsavedLoadWarn")}
                  </span>
                  <button
                    type="button"
                    className="ir-plaque-btn"
                    style={{ background: "#8F221D", borderColor: "#f2cf84", color: "#fbf3e3" }}
                    disabled={busy}
                    onClick={() => void handleLoad(latestSlot.slotId)}
                    data-testid="confirm-continue-latest-btn"
                  >
                    {t("common:safeguard.confirmLoadBtn")}
                  </button>
                  <button
                    type="button"
                    className="ir-ink-btn"
                    onClick={() => setConfirmLoadSlot(null)}
                  >
                    {t("common:actions.cancel")}
                  </button>
                </div>
              ) : (
                <SealStampButton
                  label={t("city:saveLoad.continueLatestBtn")}
                  onClick={() => requestLoad(latestSlot.slotId)}
                  disabled={busy}
                  testId="continue-latest-btn"
                />
              )}
            </section>
          )}

          {/* Autosave Settings + Filter Tabs Bar */}
          <div className="ir-save-toolbar" data-testid="autosave-settings-bar">
            <div className="ir-save-tabs" role="tablist">
              {(["all", "manual", "auto"] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === tab}
                  className={`ir-save-tab-btn ${activeTab === tab ? "active" : ""}`}
                  onClick={() => {
                    playCue("wood_clack");
                    setActiveTab(tab);
                  }}
                  data-testid={`saveload-tab-${tab}`}
                >
                  {t(`city:saveLoad.tabs.${tab}`, {
                    manualCount: MANUAL_SLOT_IDS.length,
                    autoCount: autosaveSlotsSorted.length + (quicksaveMeta ? 1 : 0),
                  })}
                </button>
              ))}
            </div>

            <div className="ir-autosave-controls">
              <span className="ir-autosave-label">{t("city:saveLoad.autosaveFreqLabel")}</span>
              <div className="ir-autosave-pills" role="group">
                {(["daily", "monthly", "quarterly", "off"] as AutosaveFrequency[]).map((freq) => {
                  const active = autosaveSettings.frequency === freq;
                  return (
                    <button
                      key={freq}
                      type="button"
                      className={`ir-autosave-pill ${active ? "active" : ""}`}
                      aria-pressed={active}
                      onClick={() => {
                        playCue("wood_clack");
                        onChangeAutosaveSettings({ ...autosaveSettings, frequency: freq });
                      }}
                      data-testid={`autosave-freq-${freq}`}
                    >
                      {t(`city:saveLoad.freq.${freq}`)}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                className={`ir-autosave-pill ${autosaveSettings.onMilestone ? "active" : ""}`}
                aria-pressed={autosaveSettings.onMilestone}
                onClick={() => {
                  playCue("wood_clack");
                  onChangeAutosaveSettings({
                    ...autosaveSettings,
                    onMilestone: !autosaveSettings.onMilestone,
                  });
                }}
                data-testid="autosave-milestone-toggle"
              >
                {autosaveSettings.onMilestone ? "◆ " : "◇ "}
                {t("city:saveLoad.autosaveMilestoneBtn")}
              </button>
            </div>
          </div>

          {/* Section 1: Autosave (3 Rotating Slots, Newest First) & Quick Save */}
          {(activeTab === "all" || activeTab === "auto") && (
            <section className="ir-save-section" data-testid="autosave-section">
              <div className="ir-save-section-head">
                <strong>{t("city:saveLoad.autoSectionHeading")}</strong>
                <span className="ir-save-section-hint">{t("city:saveLoad.autoSectionHint")}</span>
              </div>
              <div className="ir-save-list">
                {renderSlotCard(QUICKSAVE_SLOT_ID, quicksaveMeta, {
                  allowOverwrite: true,
                  badgeKind: "quick",
                })}
                {autosaveSlotsSorted.length > 0 ? (
                  autosaveSlotsSorted.map((s, idx) =>
                    renderSlotCard(s.slotId, s, {
                      allowOverwrite: false,
                      badgeKind: "auto",
                      isLatestAuto: idx === 0,
                    })
                  )
                ) : (
                  <div className="ir-save-empty-hint" data-testid="autosave-empty-hint">
                    {t("city:saveLoad.autoEmptyHint")}
                  </div>
                )}
              </div>
            </section>
          )}

          {/* Section 2: Manual Save Slots (10 Slots + Custom UTF-8 Note) */}
          {(activeTab === "all" || activeTab === "manual") && (
            <section className="ir-save-section" data-testid="manual-save-section">
              <div className="ir-save-section-head">
                <strong>
                  {t("city:saveLoad.manualSectionHeading", { count: MANUAL_SLOT_IDS.length })}
                </strong>
                {state && (
                  <div className="ir-save-note-bar">
                    <label htmlFor="custom-save-note-input" style={{ fontSize: 12, fontWeight: 700 }}>
                      {t("city:saveLoad.noteLabel")}
                    </label>
                    <input
                      id="custom-save-note-input"
                      className="ir-input"
                      style={{ width: "min(260px, 55vw)", padding: "4px 8px", fontSize: 12.5 }}
                      maxLength={36}
                      value={saveNote}
                      onChange={(e) => setSaveNote(e.target.value)}
                      placeholder={t("city:saveLoad.notePlaceholder")}
                      data-testid="custom-save-note-input"
                    />
                  </div>
                )}
              </div>

              <div className="ir-save-list">
                {manualSlotIds.map((slotId) =>
                  renderSlotCard(slotId, slotMap.get(slotId) ?? null, {
                    allowOverwrite: true,
                    badgeKind: "manual",
                  })
                )}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
};
