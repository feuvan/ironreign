// Deterministic multi-slot Save/Load serialization, mod compatibility validation,
// and Markdown chronicle export.
// Zero imports from React, DOM, Canvas, WebGL, Audio, or MyGo IPC.

import type { PackSourceInfo, SaveData, SaveSlotMeta, WorldState } from "./types";

export const SAVE_SCHEMA_VERSION = 1;

export class MissingPackError extends Error {
  public readonly packId: string;
  public readonly requiredVersion: string;

  constructor(packId: string, requiredVersion: string) {
    super(
      `Missing required pack "${packId}" (version ${requiredVersion}) for save compatibility`
    );
    this.name = "MissingPackError";
    this.packId = packId;
    this.requiredVersion = requiredVersion;
  }
}

export class SaveCorruptedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SaveCorruptedError";
  }
}

function fnv1aHex(str: string): string {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

function computeSaveChecksum(
  packId: string,
  packVersion: string,
  scenarioId: string,
  rngState: number,
  worldStateJson: string
): string {
  return fnv1aHex(
    `${SAVE_SCHEMA_VERSION}|${packId}|${packVersion}|${scenarioId}|${rngState >>> 0}|${worldStateJson}`
  );
}

export function buildSaveData(
  state: WorldState,
  savedAtIso = new Date(0).toISOString()
): SaveData {
  const player = state.characters[state.playerCharId];
  const clonedState = JSON.parse(JSON.stringify(state)) as WorldState;
  const worldJson = JSON.stringify(clonedState);
  const rngState = clonedState.rngState >>> 0;
  const checksum = computeSaveChecksum(
    clonedState.packId,
    clonedState.packVersion,
    clonedState.scenarioId,
    rngState,
    worldJson
  );

  return {
    schemaVersion: SAVE_SCHEMA_VERSION,
    packId: clonedState.packId,
    packVersion: clonedState.packVersion,
    scenarioId: clonedState.scenarioId,
    savedAtIso,
    playerName: player?.name ?? "无名氏",
    year: clonedState.year,
    month: clonedState.month,
    day: clonedState.day,
    rngState,
    worldState: clonedState,
    checksum,
  };
}

export function serializeSave(
  state: WorldState,
  savedAtIso = new Date().toISOString()
): string {
  return JSON.stringify(buildSaveData(state, savedAtIso));
}

export function deserializeSave(rawJson: string): SaveData {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    throw new SaveCorruptedError(
      `Invalid save JSON: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new SaveCorruptedError("Save root is not an object");
  }
  const data = parsed as Partial<SaveData>;
  if (
    data.schemaVersion !== SAVE_SCHEMA_VERSION ||
    typeof data.packId !== "string" ||
    typeof data.packVersion !== "string" ||
    typeof data.scenarioId !== "string" ||
    typeof data.rngState !== "number" ||
    typeof data.checksum !== "string" ||
    typeof data.worldState !== "object" ||
    data.worldState === null
  ) {
    throw new SaveCorruptedError("Save file missing required metadata or worldState");
  }

  const worldJson = JSON.stringify(data.worldState);
  const expected = computeSaveChecksum(
    data.packId,
    data.packVersion,
    data.scenarioId,
    data.rngState,
    worldJson
  );
  if (expected !== data.checksum) {
    throw new SaveCorruptedError("Save checksum verification failed");
  }

  return data as SaveData;
}

export function extractSaveSlotMeta(
  slotId: string,
  rawJson: string
): SaveSlotMeta | null {
  try {
    const parsed = JSON.parse(rawJson) as Partial<SaveData>;
    if (
      typeof parsed.packId !== "string" ||
      typeof parsed.packVersion !== "string" ||
      typeof parsed.scenarioId !== "string" ||
      typeof parsed.playerName !== "string"
    ) {
      return null;
    }
    return {
      slotId,
      packId: parsed.packId,
      packVersion: parsed.packVersion,
      scenarioId: parsed.scenarioId,
      playerName: parsed.playerName,
      year: typeof parsed.year === "number" ? parsed.year : 0,
      month: typeof parsed.month === "number" ? parsed.month : 1,
      day: typeof parsed.day === "number" ? parsed.day : 1,
      savedAtIso: typeof parsed.savedAtIso === "string" ? parsed.savedAtIso : "",
    };
  } catch {
    return null;
  }
}

export function validateSaveCompatibility(
  saveData: SaveData,
  availablePacks: ReadonlyArray<Pick<PackSourceInfo, "id" | "version">>
): { compatible: boolean; versionMismatch: boolean } {
  const matched = availablePacks.find((p) => p.id === saveData.packId);
  if (!matched) {
    throw new MissingPackError(saveData.packId, saveData.packVersion);
  }
  return {
    compatible: true,
    versionMismatch: matched.version !== saveData.packVersion,
  };
}

export function restoreWorldFromSave(
  saveData: SaveData,
  availablePacks?: ReadonlyArray<Pick<PackSourceInfo, "id" | "version">>
): WorldState {
  if (availablePacks) {
    validateSaveCompatibility(saveData, availablePacks);
  }
  const restored = JSON.parse(JSON.stringify(saveData.worldState)) as WorldState;
  restored.rngState = saveData.rngState >>> 0;
  return restored;
}

export function exportChronicleMarkdown(state: WorldState): string {
  const player = state.characters[state.playerCharId];
  const playerOrg = player?.orgId ? state.organizations[player.orgId] : undefined;
  const playerLoc = player ? state.locations[player.locationId] : undefined;
  const trackDef = player ? state.tracks[player.track] : undefined;
  const rankTitle =
    player && trackDef
      ? trackDef.ranks.find((r) => r.rank === player.rank)?.title ?? `阶${player.rank}`
      : "";

  const lines: string[] = [];
  lines.push(`# 九州列传 · ${player?.name ?? "无名氏"}`);
  lines.push("");
  lines.push(
    `- **剧本包**: \`${state.packId}\` (${state.packVersion}) / 剧本 \`${state.scenarioId}\``
  );
  lines.push(`- **纪年**: 第 ${state.year} 年 ${state.month} 月 ${state.day} 日`);
  if (player) {
    lines.push(
      `- **身份**: ${trackDef?.name ?? player.track} · ${rankTitle}${
        playerOrg ? `（${playerOrg.name}）` : "（在野）"
      }`
    );
    lines.push(`- **行迹**: ${playerLoc?.name ?? player.locationId} · 享年/现龄 ${player.age} 岁`);
    lines.push(
      `- **五维**: 武力 ${player.stats.martial} / 统率 ${player.stats.command} / 智谋 ${player.stats.intellect} / 政治 ${player.stats.politics} / 魅力 ${player.stats.charm}`
    );
    lines.push(`- **私财**: ${player.wealth} 两`);
  }

  if (state.endgameResult) {
    lines.push("");
    lines.push(`## 终局盖棺: ${state.endgameResult.biography.endingTitle}`);
    lines.push("");
    lines.push(state.endgameResult.biography.summary);
  }

  const playerEdges = state.memoryGraph.filter(
    (m) => m.fromCharId === state.playerCharId || m.toCharId === state.playerCharId
  );
  if (playerEdges.length > 0) {
    lines.push("");
    lines.push("## 恩怨羁绊");
    lines.push("");
    for (const edge of playerEdges.slice(-30)) {
      const fromName = state.characters[edge.fromCharId]?.name ?? edge.fromCharId;
      const toName = state.characters[edge.toCharId]?.name ?? edge.toCharId;
      lines.push(
        `- [${edge.createdYear}年${edge.createdMonth}月] ${fromName} → ${toName}（${edge.type}, 权重 ${edge.weight}）`
      );
    }
  }

  if (state.chronicleLog.length > 0) {
    lines.push("");
    lines.push("## 生平纪事");
    lines.push("");
    for (const entry of state.chronicleLog.slice(-60)) {
      lines.push(`- [${entry.year}年${entry.month}月${entry.day}日] ${entry.text}`);
    }
  }

  if (state.gazette.length > 0) {
    lines.push("");
    lines.push("## 九州邸报摘录");
    lines.push("");
    for (const g of state.gazette.slice(-20)) {
      lines.push(`- [${g.year}年${g.month}月] ${g.text}`);
    }
  }

  lines.push("");
  return lines.join("\n");
}
