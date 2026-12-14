// Deterministic multi-slot Save/Load serialization, mod compatibility validation,
// and Markdown chronicle export.
// Zero imports from React, DOM, Canvas, WebGL, Audio, or MyGo IPC.

import { t } from "../i18n/core";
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
    playerName: player?.name ?? t("sim:saveLoad.nameless"),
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
      ? trackDef.ranks.find((r) => r.rank === player.rank)?.title ??
        t("sim:saveLoad.rankFallback", { rank: player.rank })
      : "";

  const lines: string[] = [];
  lines.push(t("sim:saveLoad.mdTitle", { name: player?.name ?? t("sim:saveLoad.nameless") }));
  lines.push("");
  lines.push(
    t("sim:saveLoad.mdPack", {
      packId: state.packId,
      packVersion: state.packVersion,
      scenarioId: state.scenarioId,
    })
  );
  lines.push(
    t("sim:saveLoad.mdDate", {
      year: state.year,
      month: state.month,
      day: state.day,
    })
  );
  if (player) {
    lines.push(
      t("sim:saveLoad.mdIdentity", {
        track: trackDef?.name ?? player.track,
        rank: rankTitle,
        org: playerOrg
          ? t("sim:saveLoad.mdOrgAffiliated", { org: playerOrg.name })
          : t("sim:saveLoad.mdOrgUnaffiliated"),
      })
    );
    lines.push(
      t("sim:saveLoad.mdWhereabouts", {
        loc: playerLoc?.name ?? player.locationId,
        age: player.age,
      })
    );
    lines.push(
      t("sim:saveLoad.mdStats", {
        martial: player.stats.martial,
        command: player.stats.command,
        intellect: player.stats.intellect,
        politics: player.stats.politics,
        charm: player.stats.charm,
      })
    );
    lines.push(t("sim:saveLoad.mdWealth", { wealth: player.wealth }));
  }

  if (state.endgameResult) {
    lines.push("");
    lines.push(
      t("sim:saveLoad.mdEndgameHeading", {
        title: state.endgameResult.biography.endingTitle,
      })
    );
    lines.push("");
    lines.push(state.endgameResult.biography.summary);
  }

  const playerEdges = state.memoryGraph.filter(
    (m) => m.fromCharId === state.playerCharId || m.toCharId === state.playerCharId
  );
  if (playerEdges.length > 0) {
    lines.push("");
    lines.push(t("sim:saveLoad.mdBondsHeading"));
    lines.push("");
    for (const edge of playerEdges.slice(-30)) {
      const fromName = state.characters[edge.fromCharId]?.name ?? edge.fromCharId;
      const toName = state.characters[edge.toCharId]?.name ?? edge.toCharId;
      lines.push(
        t("sim:saveLoad.mdBondEntry", {
          year: edge.createdYear,
          month: edge.createdMonth,
          from: fromName,
          to: toName,
          type: edge.type,
          weight: edge.weight,
        })
      );
    }
  }

  if (state.chronicleLog.length > 0) {
    lines.push("");
    lines.push(t("sim:saveLoad.mdChronicleHeading"));
    lines.push("");
    for (const entry of state.chronicleLog.slice(-60)) {
      lines.push(
        t("sim:saveLoad.mdChronicleEntry", {
          year: entry.year,
          month: entry.month,
          day: entry.day,
          text: entry.text,
        })
      );
    }
  }

  if (state.gazette.length > 0) {
    lines.push("");
    lines.push(t("sim:saveLoad.mdGazetteHeading"));
    lines.push("");
    for (const g of state.gazette.slice(-20)) {
      lines.push(
        t("sim:saveLoad.mdGazetteEntry", {
          year: g.year,
          month: g.month,
          text: g.text,
        })
      );
    }
  }

  lines.push("");
  return lines.join("\n");
}
