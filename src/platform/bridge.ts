import { isMyGo } from "mygo-runtime";
import { APP_VERSION } from "../version";
import {
  AppService,
  PackService,
  SaveService,
  type AppEnv,
  type PackSourceInfo,
  type SaveSlotMeta,
} from "../mygo";

export type { AppEnv, PackSourceInfo, SaveSlotMeta };

const VALID_ID = /^[a-zA-Z0-9_-]{1,48}$/;

const SAVE_PREFIX = "ironreign:save:";
const SAVE_TS_PREFIX = "ironreign:save_ts:";
const CUSTOM_CHARS_PREFIX = "ironreign:custom_chars:";
const BROWSER_MOD_PREFIX = "ironreign:mod:";

const memoryStorage = new Map<string, string>();

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  keys(): string[];
}

function getStorage(): StorageLike {
  if (typeof globalThis !== "undefined" && "localStorage" in globalThis && globalThis.localStorage) {
    const ls = globalThis.localStorage;
    return {
      getItem: (k) => ls.getItem(k),
      setItem: (k, v) => ls.setItem(k, v),
      removeItem: (k) => ls.removeItem(k),
      keys: () => {
        const out: string[] = [];
        for (let i = 0; i < ls.length; i += 1) {
          const key = ls.key(i);
          if (key !== null) {
            out.push(key);
          }
        }
        return out;
      },
    };
  }
  return {
    getItem: (k) => memoryStorage.get(k) ?? null,
    setItem: (k, v) => {
      memoryStorage.set(k, v);
    },
    removeItem: (k) => {
      memoryStorage.delete(k);
    },
    keys: () => Array.from(memoryStorage.keys()),
  };
}

function assertValidId(kind: string, id: string): void {
  if (!VALID_ID.test(id)) {
    throw new Error(`Invalid ${kind} "${id}": must match ^[a-zA-Z0-9_-]{1,48}$`);
  }
}

function sanitizeRelPath(relPath: string): string {
  if (!relPath || relPath.includes("\0") || relPath.includes("\\") || relPath.startsWith("/")) {
    throw new Error(`Invalid pack relative path: "${relPath}"`);
  }
  if (/^[a-zA-Z]:/.test(relPath)) {
    throw new Error(`Invalid pack relative path: "${relPath}"`);
  }
  const segments = relPath.split("/").filter((s) => s.length > 0 && s !== ".");
  if (segments.length === 0 || segments.some((s) => s === "..")) {
    throw new Error(`Path traversal not allowed: "${relPath}"`);
  }
  return segments.join("/");
}

interface StoredBrowserMod {
  info: PackSourceInfo;
  files: Record<string, string>;
}

const browserPackSourceCache = new Map<string, "builtin" | "mod" | "browser-mod">();

function readBrowserMods(): StoredBrowserMod[] {
  const storage = getStorage();
  const mods: StoredBrowserMod[] = [];
  for (const key of storage.keys()) {
    if (!key.startsWith(BROWSER_MOD_PREFIX)) {
      continue;
    }
    const raw = storage.getItem(key);
    if (!raw) {
      continue;
    }
    try {
      const parsed = JSON.parse(raw) as StoredBrowserMod;
      if (parsed?.info?.id && VALID_ID.test(parsed.info.id) && parsed.files) {
        mods.push(parsed);
      }
    } catch {
      // Ignore malformed stored browser mod.
    }
  }
  return mods;
}

function webAssetUrl(relPath: string): string {
  const rawBase = (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? "/";
  const base = rawBase.replace(/\/+$/, "");
  const clean = relPath.replace(/^\/+/, "");
  return `${base}/${clean}`;
}

async function fetchJsonOrNull<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) {
      return null;
    }
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

function extractSaveMeta(slotId: string, raw: string, updatedAt: string): SaveSlotMeta {
  const meta: SaveSlotMeta = {
    slotId,
    updatedAt,
    sizeBytes: new TextEncoder().encode(raw).length,
  };
  try {
    const parsed = JSON.parse(raw) as {
      packId?: string;
      scenarioId?: string;
      playerName?: string;
      year?: number;
      month?: number;
      day?: number;
      worldState?: {
        year?: number;
        month?: number;
        day?: number;
        playerCharId?: string;
        protagonistId?: string;
        characters?: Record<string, { name?: string }>;
      };
    };
    if (typeof parsed.packId === "string") meta.packId = parsed.packId;
    if (typeof parsed.scenarioId === "string") meta.scenarioId = parsed.scenarioId;
    if (typeof parsed.worldState?.year === "number") {
      meta.year = parsed.worldState.year;
    } else if (typeof parsed.year === "number") {
      meta.year = parsed.year;
    }
    if (typeof parsed.worldState?.month === "number") {
      meta.month = parsed.worldState.month;
    } else if (typeof parsed.month === "number") {
      meta.month = parsed.month;
    }
    if (typeof parsed.worldState?.day === "number") {
      meta.day = parsed.worldState.day;
    } else if (typeof parsed.day === "number") {
      meta.day = parsed.day;
    }
    const topName = typeof parsed.playerName === "string" ? parsed.playerName.trim() : "";
    if (topName) {
      meta.protagonistName = topName;
    } else {
      const heroId = parsed.worldState?.playerCharId || parsed.worldState?.protagonistId;
      const heroName = heroId ? parsed.worldState?.characters?.[heroId]?.name?.trim() : undefined;
      if (heroName) meta.protagonistName = heroName;
    }
  } catch {
    // Allow raw non-standard payloads without failing metadata extraction.
  }
  return meta;
}

export const platformBridge = {
  isDesktop(): boolean {
    return isMyGo();
  },

  async getEnv(): Promise<AppEnv> {
    if (isMyGo()) {
      return AppService.getEnv();
    }
    return {
      platform: "web",
      appVersion: APP_VERSION,
      userDataDir: "localStorage",
      modsDir: "/mods",
      smokeTest: false,
    };
  },

  async reportSmokeResult(ok: boolean, detail: string): Promise<void> {
    if (isMyGo()) {
      await AppService.reportSmokeResult(ok, detail);
      return;
    }
    console.info(JSON.stringify({ smokeTest: false, ok, detail }));
  },

  async listSlots(): Promise<SaveSlotMeta[]> {
    if (isMyGo()) {
      return SaveService.listSlots();
    }
    const storage = getStorage();
    const out: SaveSlotMeta[] = [];
    for (const key of storage.keys()) {
      if (!key.startsWith(SAVE_PREFIX)) {
        continue;
      }
      const slotId = key.slice(SAVE_PREFIX.length);
      if (!VALID_ID.test(slotId)) {
        continue;
      }
      const raw = storage.getItem(key);
      if (raw === null) {
        continue;
      }
      const updatedAt = storage.getItem(`${SAVE_TS_PREFIX}${slotId}`) ?? new Date(0).toISOString();
      out.push(extractSaveMeta(slotId, raw, updatedAt));
    }
    out.sort((a, b) => {
      if (a.updatedAt !== b.updatedAt) {
        return a.updatedAt > b.updatedAt ? -1 : 1;
      }
      return a.slotId.localeCompare(b.slotId);
    });
    return out;
  },

  async saveSlot(slotId: string, payload: string): Promise<void> {
    assertValidId("slotId", slotId);
    if (!payload.trim()) {
      throw new Error("save payload cannot be empty");
    }
    if (isMyGo()) {
      await SaveService.saveSlot(slotId, payload);
      return;
    }
    const storage = getStorage();
    storage.setItem(`${SAVE_PREFIX}${slotId}`, payload);
    storage.setItem(`${SAVE_TS_PREFIX}${slotId}`, new Date().toISOString());
  },

  async loadSlot(slotId: string): Promise<string> {
    assertValidId("slotId", slotId);
    if (isMyGo()) {
      return SaveService.loadSlot(slotId);
    }
    const raw = getStorage().getItem(`${SAVE_PREFIX}${slotId}`);
    if (raw === null) {
      throw new Error(`Save slot "${slotId}" not found`);
    }
    return raw;
  },

  async deleteSlot(slotId: string): Promise<void> {
    assertValidId("slotId", slotId);
    if (isMyGo()) {
      await SaveService.deleteSlot(slotId);
      return;
    }
    const storage = getStorage();
    storage.removeItem(`${SAVE_PREFIX}${slotId}`);
    storage.removeItem(`${SAVE_TS_PREFIX}${slotId}`);
  },

  async exportChronicle(defaultName: string, content: string): Promise<string> {
    if (isMyGo()) {
      return SaveService.exportChronicle(defaultName, content);
    }
    const safeName = defaultName.trim().split(/[/\\]/).pop() || "ironreign-chronicle.md";
    if (typeof document !== "undefined") {
      const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = safeName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    }
    return safeName;
  },

  async listPacks(): Promise<PackSourceInfo[]> {
    if (isMyGo()) {
      return PackService.listPacks();
    }
    browserPackSourceCache.clear();
    const byId = new Map<string, PackSourceInfo>();

    const builtins = await fetchJsonOrNull<PackSourceInfo[]>(webAssetUrl("packs/index.json"));
    if (Array.isArray(builtins)) {
      for (const entry of builtins) {
        if (entry?.id && VALID_ID.test(entry.id)) {
          byId.set(entry.id, { ...entry, source: "builtin" });
          browserPackSourceCache.set(entry.id, "builtin");
        }
      }
    } else {
      const dayinManifest = await fetchJsonOrNull<{ id?: string; name?: string; version?: string }>(
        webAssetUrl("packs/dayin-core/manifest.json"),
      );
      if (dayinManifest) {
        const id = dayinManifest.id || "dayin-core";
        byId.set(id, {
          id,
          name: dayinManifest.name || id,
          version: dayinManifest.version || "0.1.0",
          source: "builtin",
          manifestJson: JSON.stringify(dayinManifest),
        });
        browserPackSourceCache.set(id, "builtin");
      }
    }

    const diskMods = await fetchJsonOrNull<PackSourceInfo[]>(webAssetUrl("mods/index.json"));
    if (Array.isArray(diskMods)) {
      for (const entry of diskMods) {
        if (entry?.id && VALID_ID.test(entry.id) && !byId.has(entry.id)) {
          byId.set(entry.id, { ...entry, source: "mod" });
          browserPackSourceCache.set(entry.id, "mod");
        }
      }
    }

    for (const storedMod of readBrowserMods()) {
      if (!byId.has(storedMod.info.id)) {
        byId.set(storedMod.info.id, { ...storedMod.info, source: "mod" });
        browserPackSourceCache.set(storedMod.info.id, "browser-mod");
      }
    }

    return Array.from(byId.values()).sort((a, b) => {
      if (a.source !== b.source) {
        return a.source === "builtin" ? -1 : 1;
      }
      return a.id.localeCompare(b.id);
    });
  },

  async listPackFiles(packId: string): Promise<string[]> {
    assertValidId("packId", packId);
    if (isMyGo()) {
      return PackService.listPackFiles(packId);
    }
    if (!browserPackSourceCache.has(packId)) {
      await this.listPacks();
    }
    const source = browserPackSourceCache.get(packId);
    if (source === "browser-mod") {
      const mod = readBrowserMods().find((m) => m.info.id === packId);
      if (!mod) {
        throw new Error(`Pack "${packId}" not found`);
      }
      return Object.keys(mod.files).sort();
    }
    const prefix = source === "mod" ? "mods" : "packs";
    const listed = await fetchJsonOrNull<string[]>(webAssetUrl(`${prefix}/${encodeURIComponent(packId)}/__files.json`));
    if (Array.isArray(listed)) {
      return listed;
    }
    const manifestText = await this.readPackFile(packId, "manifest.json");
    const manifest = JSON.parse(manifestText) as { eventFiles?: string[]; narrativeFile?: string };
    const fallbackFiles = new Set<string>([
      "manifest.json",
      "geography.json",
      "organizations.json",
      "roster.json",
      "martial_war.json",
    ]);
    if (manifest.narrativeFile) {
      fallbackFiles.add(sanitizeRelPath(manifest.narrativeFile));
    }
    for (const ef of manifest.eventFiles ?? []) {
      fallbackFiles.add(sanitizeRelPath(ef));
    }
    return Array.from(fallbackFiles).sort();
  },

  async readPackFile(packId: string, relPath: string): Promise<string> {
    assertValidId("packId", packId);
    const cleanRel = sanitizeRelPath(relPath);
    if (isMyGo()) {
      return PackService.readPackFile(packId, cleanRel);
    }
    if (!browserPackSourceCache.has(packId)) {
      await this.listPacks();
    }
    const source = browserPackSourceCache.get(packId);
    if (source === "browser-mod") {
      const mod = readBrowserMods().find((m) => m.info.id === packId);
      const content = mod?.files[cleanRel];
      if (content === undefined) {
        throw new Error(`File "${cleanRel}" not found in mod "${packId}"`);
      }
      return content;
    }
    const prefix = source === "mod" ? "mods" : "packs";
    const res = await fetch(webAssetUrl(`${prefix}/${encodeURIComponent(packId)}/${cleanRel}`));
    if (!res.ok) {
      throw new Error(`Failed to read "${cleanRel}" from pack "${packId}" (HTTP ${res.status})`);
    }
    return res.text();
  },

  async saveCustomCharacters(packId: string, charsJson: string): Promise<void> {
    assertValidId("packId", packId);
    JSON.parse(charsJson);
    if (isMyGo()) {
      await PackService.saveCustomCharacters(packId, charsJson);
      return;
    }
    getStorage().setItem(`${CUSTOM_CHARS_PREFIX}${packId}`, charsJson);
  },

  async loadCustomCharacters(packId: string): Promise<string> {
    assertValidId("packId", packId);
    if (isMyGo()) {
      return PackService.loadCustomCharacters(packId);
    }
    return getStorage().getItem(`${CUSTOM_CHARS_PREFIX}${packId}`) ?? "[]";
  },

  importBrowserMod(packId: string, files: Record<string, string>): void {
    assertValidId("packId", packId);
    const manifestJson = files["manifest.json"];
    if (!manifestJson) {
      throw new Error("Mod bundle must include manifest.json");
    }
    const parsed = JSON.parse(manifestJson) as { id?: string; name?: string; version?: string };
    const sanitizedFiles: Record<string, string> = {};
    for (const [k, v] of Object.entries(files)) {
      sanitizedFiles[sanitizeRelPath(k)] = v;
    }
    const entry: StoredBrowserMod = {
      info: {
        id: packId,
        name: parsed.name || packId,
        version: parsed.version || "0.1.0",
        source: "mod",
        manifestJson,
      },
      files: sanitizedFiles,
    };
    getStorage().setItem(`${BROWSER_MOD_PREFIX}${packId}`, JSON.stringify(entry));
    browserPackSourceCache.set(packId, "browser-mod");
  },

  removeBrowserMod(packId: string): void {
    assertValidId("packId", packId);
    getStorage().removeItem(`${BROWSER_MOD_PREFIX}${packId}`);
    browserPackSourceCache.delete(packId);
  },
};
