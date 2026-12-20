import { isMyGo } from "mygo-runtime";
import { APP_VERSION } from "../version";
import { buildPackBundleFromRawFiles } from "../sim/packLoader";
import type { SaveSnapshotMeta, TrackId } from "../sim/types";
import {
  AppService,
  PackService,
  SaveService,
  type AppEnv,
  type PackSourceInfo,
  type SaveSlotMeta as MyGoSaveSlotMeta,
} from "../mygo";

export interface SaveSlotMeta extends MyGoSaveSlotMeta {
  meta?: SaveSnapshotMeta;
}

export type { AppEnv, PackSourceInfo };

const VALID_ID = /^[a-zA-Z0-9_-]{1,48}$/;

const SAVE_PREFIX = "ironreign:save:";
const SAVE_TS_PREFIX = "ironreign:save_ts:";
const CUSTOM_CHARS_PREFIX = "ironreign:custom_chars:";
const BROWSER_MOD_PREFIX = "ironreign:mod:";

const IDB_NAME = "ironreign_saves_v1";
const IDB_STORE = "saves";
const IDB_MODS_DB_NAME = "ironreign_mods_v1";
const IDB_MODS_STORE = "mods";

interface IdbSaveRecord {
  slotId: string;
  payload: string;
  updatedAt: string;
}

interface IdbModRecord {
  packId: string;
  info: PackSourceInfo;
  files: Record<string, string>;
}

let idbPromise: Promise<IDBDatabase | null> | null = null;
let idbModsPromise: Promise<IDBDatabase | null> | null = null;
let idbAvailableState: boolean | null = null;
let webIdbMetaCache: Map<string, SaveSlotMeta> | null = null;

function getSafeIndexedDb(): IDBFactory | null {
  try {
    if (typeof globalThis !== "undefined" && "indexedDB" in globalThis && globalThis.indexedDB) {
      return globalThis.indexedDB;
    }
  } catch {
    // Restricted iframe or browser privacy policy blocking indexedDB getter
  }
  return null;
}

function openSavesDb(): Promise<IDBDatabase | null> {
  const idb = getSafeIndexedDb();
  if (!idb) {
    idbAvailableState = false;
    return Promise.resolve(null);
  }
  if (idbPromise) return idbPromise;
  idbPromise = new Promise<IDBDatabase | null>((resolve) => {
    let settled = false;
    const finish = (db: IDBDatabase | null) => {
      if (settled) return;
      settled = true;
      if (db) {
        idbAvailableState = true;
      } else {
        idbAvailableState = false;
        idbPromise = null;
      }
      resolve(db);
    };
    const blockedTimer = setTimeout(() => finish(null), 2500);
    try {
      const req = idb.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: "slotId" });
        }
      };
      req.onsuccess = () => {
        clearTimeout(blockedTimer);
        finish(req.result);
      };
      req.onerror = () => {
        clearTimeout(blockedTimer);
        finish(null);
      };
      req.onblocked = () => {
        clearTimeout(blockedTimer);
        finish(null);
      };
    } catch {
      clearTimeout(blockedTimer);
      finish(null);
    }
  });
  return idbPromise;
}

async function idbGetAll(): Promise<IdbSaveRecord[] | null> {
  const db = await openSavesDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).getAll();
      req.onsuccess = () => resolve((req.result as IdbSaveRecord[]) ?? []);
      req.onerror = () => resolve(null);
      tx.onabort = () => resolve(null);
      tx.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGet(slotId: string): Promise<IdbSaveRecord | null> {
  const db = await openSavesDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).get(slotId);
      req.onsuccess = () => resolve((req.result as IdbSaveRecord | undefined) ?? null);
      req.onerror = () => resolve(null);
      tx.onabort = () => resolve(null);
      tx.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbPut(record: IdbSaveRecord): Promise<boolean> {
  const db = await openSavesDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put(record);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

async function idbDelete(slotId: string): Promise<boolean> {
  const db = await openSavesDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).delete(slotId);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

function openModsDb(): Promise<IDBDatabase | null> {
  const idb = getSafeIndexedDb();
  if (!idb) return Promise.resolve(null);
  if (idbModsPromise) return idbModsPromise;
  idbModsPromise = new Promise<IDBDatabase | null>((resolve) => {
    let settled = false;
    const finish = (db: IDBDatabase | null) => {
      if (settled) return;
      settled = true;
      if (!db) idbModsPromise = null;
      resolve(db);
    };
    const blockedTimer = setTimeout(() => finish(null), 2500);
    try {
      const req = idb.open(IDB_MODS_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_MODS_STORE)) {
          db.createObjectStore(IDB_MODS_STORE, { keyPath: "packId" });
        }
      };
      req.onsuccess = () => {
        clearTimeout(blockedTimer);
        finish(req.result);
      };
      req.onerror = () => {
        clearTimeout(blockedTimer);
        finish(null);
      };
      req.onblocked = () => {
        clearTimeout(blockedTimer);
        finish(null);
      };
    } catch {
      clearTimeout(blockedTimer);
      finish(null);
    }
  });
  return idbModsPromise;
}

async function idbModsGetAll(): Promise<IdbModRecord[] | null> {
  const db = await openModsDb();
  if (!db || !db.objectStoreNames.contains(IDB_MODS_STORE)) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_MODS_STORE, "readonly");
      const req = tx.objectStore(IDB_MODS_STORE).getAll();
      req.onsuccess = () => resolve((req.result as IdbModRecord[]) ?? []);
      req.onerror = () => resolve(null);
      tx.onabort = () => resolve(null);
      tx.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbModPut(record: IdbModRecord): Promise<boolean> {
  const db = await openModsDb();
  if (!db || !db.objectStoreNames.contains(IDB_MODS_STORE)) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_MODS_STORE, "readwrite");
      tx.objectStore(IDB_MODS_STORE).put(record);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

async function idbModDelete(packId: string): Promise<boolean> {
  const db = await openModsDb();
  if (!db || !db.objectStoreNames.contains(IDB_MODS_STORE)) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_MODS_STORE, "readwrite");
      tx.objectStore(IDB_MODS_STORE).delete(packId);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

/**
 * Migrates any legacy localStorage saves (`ironreign:save:*`) into IndexedDB
 * so existing player saves (or external injections) are preserved seamlessly.
 */
async function syncLegacyLocalStorageToIdb(): Promise<void> {
  const storage = getStorage();
  const legacyKeys = storage.keys().filter((k) => k.startsWith(SAVE_PREFIX));
  if (legacyKeys.length === 0) return;
  const db = await openSavesDb();
  if (!db) return;

  for (const key of legacyKeys) {
    const slotId = key.slice(SAVE_PREFIX.length);
    if (!VALID_ID.test(slotId)) continue;
    const raw = storage.getItem(key);
    if (!raw) continue;
    const updatedAt = storage.getItem(`${SAVE_TS_PREFIX}${slotId}`) ?? new Date().toISOString();
    const existing = await idbGet(slotId);
    if (!existing || updatedAt >= existing.updatedAt) {
      const ok = await idbPut({ slotId, payload: raw, updatedAt });
      if (ok) {
        webIdbMetaCache?.set(slotId, extractSaveMeta(slotId, raw, updatedAt));
        storage.removeItem(key);
        storage.removeItem(`${SAVE_TS_PREFIX}${slotId}`);
      }
    } else {
      storage.removeItem(key);
      storage.removeItem(`${SAVE_TS_PREFIX}${slotId}`);
    }
  }
}

const memoryStorage = new Map<string, string>();

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  keys(): string[];
}

function getSafeLocalStorage(): Storage | null {
  try {
    if (
      typeof globalThis !== "undefined" &&
      "localStorage" in globalThis &&
      globalThis.localStorage
    ) {
      return globalThis.localStorage;
    }
  } catch {
    // SecurityError when cookies/site-data are blocked
  }
  return null;
}

function canWriteLocalStorage(): boolean {
  const ls = getSafeLocalStorage();
  if (!ls) return false;
  try {
    const probeKey = "__ironreign_storage_probe__";
    ls.setItem(probeKey, "1");
    ls.removeItem(probeKey);
    return true;
  } catch {
    return false;
  }
}

function getStorage(): StorageLike {
  const ls = getSafeLocalStorage();
  if (ls) {
    return {
      getItem: (k) => {
        if (memoryStorage.has(k)) {
          return memoryStorage.get(k) ?? null;
        }
        try {
          return ls.getItem(k);
        } catch {
          return memoryStorage.get(k) ?? null;
        }
      },
      setItem: (k, v) => {
        try {
          ls.setItem(k, v);
          memoryStorage.delete(k);
        } catch {
          memoryStorage.set(k, v);
        }
      },
      removeItem: (k) => {
        memoryStorage.delete(k);
        try {
          ls.removeItem(k);
        } catch {
          // Ignore storage restriction errors
        }
      },
      keys: () => {
        const keySet = new Set<string>(memoryStorage.keys());
        try {
          for (let i = 0; i < ls.length; i += 1) {
            const key = ls.key(i);
            if (key !== null) {
              keySet.add(key);
            }
          }
        } catch {
          // Ignore storage restriction errors
        }
        return Array.from(keySet);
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
const browserModMemoryCache = new Map<string, StoredBrowserMod>();
let idbModsHydrated = false;

function readBrowserModsSync(): StoredBrowserMod[] {
  const byId = new Map<string, StoredBrowserMod>(browserModMemoryCache);
  const storage = getStorage();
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
        byId.set(parsed.info.id, parsed);
      }
    } catch {
      // Ignore malformed stored browser mod.
    }
  }
  return Array.from(byId.values());
}

async function readBrowserModsAsync(): Promise<StoredBrowserMod[]> {
  if (!idbModsHydrated) {
    const idbRecords = await idbModsGetAll();
    if (idbRecords) {
      for (const rec of idbRecords) {
        if (rec?.packId && VALID_ID.test(rec.packId) && rec.info && rec.files) {
          browserModMemoryCache.set(rec.packId, { info: rec.info, files: rec.files });
        }
      }
      idbModsHydrated = true;
    }
  }
  return readBrowserModsSync();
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
      meta?: SaveSnapshotMeta;
      worldState?: {
        year?: number;
        month?: number;
        day?: number;
        totalDays?: number;
        playerCharId?: string;
        protagonistId?: string;
        locations?: Record<string, { name?: string }>;
        organizations?: Record<string, { name?: string }>;
        characters?: Record<
          string,
          {
            id?: string;
            name?: string;
            track?: TrackId;
            locationId?: string;
            orgId?: string;
            wealth?: number;
            age?: number;
            gender?: "male" | "female";
            portraitGene?: { portraitPreset?: string; outfitStyle?: string };
          }
        >;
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
    const heroId = parsed.worldState?.playerCharId || parsed.worldState?.protagonistId;
    const hero = heroId ? parsed.worldState?.characters?.[heroId] : undefined;
    const topName = typeof parsed.playerName === "string" ? parsed.playerName.trim() : "";
    if (topName) {
      meta.protagonistName = topName;
    } else if (hero?.name?.trim()) {
      meta.protagonistName = hero.name.trim();
    }

    if (parsed.meta && typeof parsed.meta === "object") {
      meta.meta = { ...parsed.meta };
    } else {
      const inferredKind =
        slotId.startsWith("autosave_")
          ? "auto"
          : slotId === "quicksave"
          ? "quick"
          : "manual";
      const locName = hero?.locationId
        ? parsed.worldState?.locations?.[hero.locationId]?.name
        : undefined;
      const orgName = hero?.orgId
        ? parsed.worldState?.organizations?.[hero.orgId]?.name
        : undefined;
      meta.meta = {
        kind: inferredKind,
        track: hero?.track,
        locationId: hero?.locationId,
        locationName: locName,
        orgName,
        wealth: hero?.wealth,
        age: hero?.age,
        totalDays: parsed.worldState?.totalDays,
        playerCharId: hero?.id ?? heroId,
        gender: hero?.gender,
        portraitPreset: hero?.portraitGene?.portraitPreset,
        outfitStyle: hero?.portraitGene?.outfitStyle,
      };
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

  isStorageVolatile(): boolean {
    if (isMyGo()) {
      return false;
    }
    if (idbAvailableState === true) {
      return false;
    }
    if (canWriteLocalStorage()) {
      return false;
    }
    if (idbAvailableState === false || getSafeIndexedDb() === null) {
      return true;
    }
    return false;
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
      return (await SaveService.listSlots()) as SaveSlotMeta[];
    }
    await syncLegacyLocalStorageToIdb();
    if (webIdbMetaCache !== null) {
      const cachedOut = Array.from(webIdbMetaCache.values());
      cachedOut.sort((a, b) => {
        if (a.updatedAt !== b.updatedAt) {
          return a.updatedAt > b.updatedAt ? -1 : 1;
        }
        return a.slotId.localeCompare(b.slotId);
      });
      return cachedOut;
    }

    const idbRecords = await idbGetAll();
    const out: SaveSlotMeta[] = [];

    if (idbRecords !== null) {
      const nextCache = new Map<string, SaveSlotMeta>();
      for (const rec of idbRecords) {
        if (!VALID_ID.test(rec.slotId)) continue;
        const meta = extractSaveMeta(rec.slotId, rec.payload, rec.updatedAt);
        nextCache.set(rec.slotId, meta);
        out.push(meta);
      }
      webIdbMetaCache = nextCache;
    } else {
      const storage = getStorage();
      for (const key of storage.keys()) {
        if (!key.startsWith(SAVE_PREFIX)) continue;
        const slotId = key.slice(SAVE_PREFIX.length);
        if (!VALID_ID.test(slotId)) continue;
        const raw = storage.getItem(key);
        if (raw === null) continue;
        const updatedAt = storage.getItem(`${SAVE_TS_PREFIX}${slotId}`) ?? new Date(0).toISOString();
        out.push(extractSaveMeta(slotId, raw, updatedAt));
      }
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
    const updatedAt = new Date().toISOString();
    const savedInIdb = await idbPut({ slotId, payload, updatedAt });
    const storage = getStorage();
    if (savedInIdb) {
      if (webIdbMetaCache !== null) {
        webIdbMetaCache.set(slotId, extractSaveMeta(slotId, payload, updatedAt));
      }
      // Remove any stale legacy copy to keep localStorage free
      storage.removeItem(`${SAVE_PREFIX}${slotId}`);
      storage.removeItem(`${SAVE_TS_PREFIX}${slotId}`);
      return;
    }
    const ls = getSafeLocalStorage();
    if (ls) {
      const dataKey = `${SAVE_PREFIX}${slotId}`;
      const tsKey = `${SAVE_TS_PREFIX}${slotId}`;
      const prevData = (() => {
        try {
          return ls.getItem(dataKey);
        } catch {
          return null;
        }
      })();
      const prevTs = (() => {
        try {
          return ls.getItem(tsKey);
        } catch {
          return null;
        }
      })();
      try {
        ls.setItem(dataKey, payload);
        ls.setItem(tsKey, updatedAt);
        memoryStorage.delete(dataKey);
        memoryStorage.delete(tsKey);
        return;
      } catch {
        // Roll back partial localStorage write so payload & timestamp never tear
        try {
          if (prevData === null) ls.removeItem(dataKey);
          else ls.setItem(dataKey, prevData);
          if (prevTs === null) ls.removeItem(tsKey);
          else ls.setItem(tsKey, prevTs);
        } catch {
          // Ignore rollback failure under full quota
        }
        throw new Error(
          "Local storage quota exceeded — delete unused save slots or export a backup file."
        );
      }
    }
    storage.setItem(`${SAVE_PREFIX}${slotId}`, payload);
    storage.setItem(`${SAVE_TS_PREFIX}${slotId}`, updatedAt);
  },

  async loadSlot(slotId: string): Promise<string> {
    assertValidId("slotId", slotId);
    if (isMyGo()) {
      return SaveService.loadSlot(slotId);
    }
    await syncLegacyLocalStorageToIdb();
    const idbRec = await idbGet(slotId);
    if (idbRec !== null) {
      return idbRec.payload;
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
    await idbDelete(slotId);
    webIdbMetaCache?.delete(slotId);
    const storage = getStorage();
    storage.removeItem(`${SAVE_PREFIX}${slotId}`);
    storage.removeItem(`${SAVE_TS_PREFIX}${slotId}`);
  },

  async exportSaveFile(defaultName: string, content: string): Promise<string> {
    if (isMyGo()) {
      return SaveService.exportSaveFile(defaultName, content);
    }
    const safeName = defaultName.trim().split(/[/\\]/).pop() || "ironreign-save.json";
    if (typeof document !== "undefined") {
      const blob = new Blob([content], { type: "application/json;charset=utf-8" });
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

    for (const storedMod of await readBrowserModsAsync()) {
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
      const mod = (await readBrowserModsAsync()).find((m) => m.info.id === packId);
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
      const mod = (await readBrowserModsAsync()).find((m) => m.info.id === packId);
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
    const sanitizedFiles: Record<string, string> = {};
    for (const [k, v] of Object.entries(files)) {
      sanitizedFiles[sanitizeRelPath(k)] = v;
    }
    const manifestJson = sanitizedFiles["manifest.json"];
    if (!manifestJson) {
      throw new Error("Mod bundle must include manifest.json");
    }
    const parsed = JSON.parse(manifestJson) as { id?: string; name?: string; version?: string };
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
    browserModMemoryCache.set(packId, entry);
    browserPackSourceCache.set(packId, "browser-mod");
    void idbModPut({ packId, info: entry.info, files: sanitizedFiles }).then((ok) => {
      if (ok) {
        getStorage().removeItem(`${BROWSER_MOD_PREFIX}${packId}`);
      } else {
        getStorage().setItem(`${BROWSER_MOD_PREFIX}${packId}`, JSON.stringify(entry));
      }
    });
  },

  removeBrowserMod(packId: string): void {
    assertValidId("packId", packId);
    browserModMemoryCache.delete(packId);
    getStorage().removeItem(`${BROWSER_MOD_PREFIX}${packId}`);
    browserPackSourceCache.delete(packId);
    void idbModDelete(packId);
  },

  async importMod(packId: string, files: Record<string, string>): Promise<void> {
    assertValidId("packId", packId);
    const sanitizedFiles: Record<string, string> = {};
    for (const [k, v] of Object.entries(files)) {
      sanitizedFiles[sanitizeRelPath(k)] = v;
    }
    const manifestJson = sanitizedFiles["manifest.json"];
    if (!manifestJson) {
      throw new Error("Mod bundle must include manifest.json");
    }
    // Validate full IronScript pack schema & referential integrity BEFORE persisting!
    const validatedBundle = buildPackBundleFromRawFiles(sanitizedFiles);
    if (isMyGo()) {
      await PackService.importModFiles(packId, sanitizedFiles);
      return;
    }
    const entry: StoredBrowserMod = {
      info: {
        id: packId,
        name: validatedBundle.manifest.name || packId,
        version: validatedBundle.manifest.version || "0.1.0",
        source: "mod",
        manifestJson,
      },
      files: sanitizedFiles,
    };
    browserModMemoryCache.set(packId, entry);
    browserPackSourceCache.set(packId, "browser-mod");
    const savedIdb = await idbModPut({ packId, info: entry.info, files: sanitizedFiles });
    if (savedIdb) {
      getStorage().removeItem(`${BROWSER_MOD_PREFIX}${packId}`);
    } else {
      getStorage().setItem(`${BROWSER_MOD_PREFIX}${packId}`, JSON.stringify(entry));
    }
  },

  async removeMod(packId: string): Promise<void> {
    assertValidId("packId", packId);
    if (isMyGo()) {
      await PackService.removeMod(packId);
      return;
    }
    browserModMemoryCache.delete(packId);
    browserPackSourceCache.delete(packId);
    getStorage().removeItem(`${BROWSER_MOD_PREFIX}${packId}`);
    await idbModDelete(packId);
  },
};
