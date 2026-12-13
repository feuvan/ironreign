import React, { useCallback, useEffect, useState } from "react";
import { playCue } from "../../audio/pentatonicSynth";
import { platformBridge, type PackSourceInfo, type SaveSlotMeta } from "../../platform/bridge";
import {
  deserializeSave,
  exportChronicleMarkdown,
  MissingPackError,
  restoreWorldFromSave,
  SaveCorruptedError,
  serializeSave,
  validateSaveCompatibility,
} from "../../sim/saveLoad";
import type { WorldState } from "../../sim/types";
import { SealStampButton } from "./SealStampButton";

export interface SaveLoadModalProps {
  state: WorldState | null;
  availablePacks: PackSourceInfo[];
  onLoadWorld: (restored: WorldState) => void;
  onClose: () => void;
}

const DEFAULT_SLOTS = ["slot_1", "slot_2", "slot_3"];

export const SaveLoadModal: React.FC<SaveLoadModalProps> = ({
  state,
  availablePacks,
  onLoadWorld,
  onClose,
}) => {
  const [slots, setSlots] = useState<SaveSlotMeta[]>([]);
  const [customSlotId, setCustomSlotId] = useState("slot_1");
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refreshSlots = useCallback(async () => {
    try {
      const list = await platformBridge.listSlots();
      setSlots(list);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void refreshSlots();
  }, [refreshSlots]);

  const handleSave = async (slotId: string) => {
    if (!state) return;
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const cleanId = slotId.trim();
      const payload = serializeSave(state);
      await platformBridge.saveSlot(cleanId, payload);
      playCue("seal_stamp");
      setStatusMsg(`已将当前战局刻录至档卷「${cleanId}」。`);
      await refreshSlots();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleLoad = async (slotId: string) => {
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const raw = await platformBridge.loadSlot(slotId);
      const saveData = deserializeSave(raw);
      const packs = availablePacks.length > 0 ? availablePacks : await platformBridge.listPacks();
      const compat = validateSaveCompatibility(saveData, packs);
      const restored = restoreWorldFromSave(saveData, packs);
      playCue("seal_stamp");
      if (compat.versionMismatch) {
        setStatusMsg(`已载入档卷「${slotId}」（剧本版本略有差异）。`);
      }
      onLoadWorld(restored);
    } catch (err) {
      if (err instanceof MissingPackError) {
        setErrorMsg(
          `缺失必需剧本包/模组「${err.packId}」（需要版本 ${err.requiredVersion}），无法载入此档卷。`
        );
      } else if (err instanceof SaveCorruptedError) {
        setErrorMsg(`档卷校验失败：${err.message}`);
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
    try {
      await platformBridge.deleteSlot(slotId);
      playCue("wood_clack");
      setStatusMsg(`已销毁档卷「${slotId}」。`);
      await refreshSlots();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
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
        setStatusMsg(`人物生平列传已导出：${outPath}`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const knownSlotIds = Array.from(
    new Set([...DEFAULT_SLOTS, ...slots.map((s) => s.slotId)])
  );

  return (
    <div className="ir-modal-backdrop" role="dialog" aria-modal="true" data-testid="save-load-modal">
      <div className="ir-woodblock-panel ir-modal-card">
        <div className="ir-modal-header">
          <h2 className="ir-modal-title">档卷存读 · 九州列传</h2>
          <div style={{ display: "flex", gap: 8 }}>
            {state && (
              <button
                type="button"
                className="ir-plaque-btn"
                onClick={handleExportChronicle}
                data-testid="export-chronicle-btn"
              >
                导出列传 (.md)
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
              关闭
            </button>
          </div>
        </div>

        <div className="ir-modal-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {errorMsg && (
            <div className="ir-error-banner" data-testid="saveload-error">
              {errorMsg}
            </div>
          )}
          {statusMsg && (
            <div
              className="ir-aged-card"
              style={{ padding: "8px 12px", borderColor: "#4B6D5B", color: "#2D4C3E", fontSize: 13 }}
              data-testid="saveload-status"
            >
              {statusMsg}
            </div>
          )}

          {state && (
            <div
              className="ir-aged-card"
              style={{
                padding: "10px 12px",
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <label htmlFor="custom-slot-input" style={{ fontSize: 13, fontWeight: 700 }}>
                  指定档名：
                </label>
                <input
                  id="custom-slot-input"
                  className="ir-input"
                  value={customSlotId}
                  onChange={(e) => setCustomSlotId(e.target.value)}
                  placeholder="slot_1"
                  data-testid="custom-slot-input"
                />
              </div>
              <SealStampButton
                label="存入此档"
                onClick={() => void handleSave(customSlotId)}
                disabled={busy || !customSlotId.trim()}
                testId="save-custom-slot-btn"
              />
            </div>
          )}

          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {knownSlotIds.map((slotId) => {
              const meta = slots.find((s) => s.slotId === slotId);
              return (
                <div
                  key={slotId}
                  className="ir-aged-card"
                  style={{
                    padding: "10px 14px",
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                  }}
                  data-testid={`save-slot-row-${slotId}`}
                >
                  <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                    <div style={{ fontWeight: 700, fontSize: 14 }}>
                      档位「{slotId}」
                      {meta?.protagonistName ? ` · ${meta.protagonistName}` : ""}
                    </div>
                    <div style={{ fontSize: 12, color: "#5B5146" }}>
                      {meta
                        ? `剧本包 ${meta.packId ?? "?"} / ${meta.scenarioId ?? "?"} · ${
                            meta.year ?? "?"
                          }年${meta.month ?? "?"}月${meta.day ?? "?"}日`
                        : "尚无存录"}
                    </div>
                  </div>

                  <div style={{ display: "flex", gap: 8 }}>
                    {state && (
                      <button
                        type="button"
                        className="ir-ink-btn"
                        disabled={busy}
                        onClick={() => void handleSave(slotId)}
                        data-testid={`save-btn-${slotId}`}
                      >
                        覆写保存
                      </button>
                    )}
                    <button
                      type="button"
                      className="ir-plaque-btn"
                      disabled={busy || !meta}
                      onClick={() => void handleLoad(slotId)}
                      data-testid={`load-btn-${slotId}`}
                    >
                      读档启程
                    </button>
                    {meta && (
                      <button
                        type="button"
                        className="ir-ink-btn"
                        disabled={busy}
                        onClick={() => void handleDelete(slotId)}
                        data-testid={`delete-btn-${slotId}`}
                      >
                        删除
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
