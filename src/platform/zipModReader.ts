// Zero-dependency ZIP reader for IronScript scenario mod archives (.zip).
// Preserves nested relative paths (e.g. events/*.json, i18n/*.json) across Web & Desktop.

const EOCD_SIGNATURE = 0x06054b50;
const CEN_SIGNATURE = 0x02014b50;
const LFH_SIGNATURE = 0x04034b50;
const MAX_MOD_ARCHIVE_BYTES = 48 * 1024 * 1024;
const MAX_MOD_UNCOMPRESSED_BYTES = 48 * 1024 * 1024;

async function inflateRawBytes(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("Browser does not support DecompressionStream for compressed .zip mods");
  }
  const ds = new DecompressionStream("deflate-raw");
  const writer = ds.writable.getWriter();
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  void writer.write(copy).then(() => writer.close());

  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > MAX_MOD_UNCOMPRESSED_BYTES) {
        throw new Error("Mod archive exceeds maximum uncompressed size limit (48MB)");
      }
      chunks.push(value);
    }
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

export function stripCommonModRootPrefix(rawMap: Record<string, string>): Record<string, string> {
  const entries = Object.entries(rawMap).map(([k, v]) => [
    k.replace(/\\/g, "/").replace(/^\/+/, ""),
    v,
  ] as const);
  if (entries.some(([k]) => k === "manifest.json")) {
    return Object.fromEntries(entries);
  }
  const manifestEntry = entries.find(([k]) => k.endsWith("/manifest.json"));
  if (!manifestEntry) {
    return Object.fromEntries(entries);
  }
  const prefix = manifestEntry[0].slice(0, manifestEntry[0].length - "manifest.json".length);
  const stripped: Record<string, string> = {};
  for (const [k, v] of entries) {
    if (k.startsWith(prefix)) {
      const rel = k.slice(prefix.length);
      if (rel) stripped[rel] = v;
    }
  }
  return stripped;
}

export async function extractJsonFilesFromZip(buffer: ArrayBuffer): Promise<Record<string, string>> {
  if (buffer.byteLength > MAX_MOD_ARCHIVE_BYTES) {
    throw new Error("Mod archive exceeds 48MB limit");
  }
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);

  // Locate End of Central Directory (EOCD) record scanning backwards
  const minEocdOffset = Math.max(0, bytes.byteLength - 65557);
  let eocdOffset = -1;
  for (let i = bytes.byteLength - 22; i >= minEocdOffset; i--) {
    if (view.getUint32(i, true) === EOCD_SIGNATURE) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error("Invalid .zip mod archive: End of Central Directory not found");
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (cdOffset + cdSize > bytes.byteLength) {
    throw new Error("Corrupted .zip mod archive: Central Directory out of bounds");
  }

  const decoder = new TextDecoder("utf-8");
  const rawFiles: Record<string, string> = {};
  let totalUncompressed = 0;
  let ptr = cdOffset;

  for (let idx = 0; idx < totalEntries; idx++) {
    if (ptr + 46 > bytes.byteLength || view.getUint32(ptr, true) !== CEN_SIGNATURE) {
      throw new Error("Corrupted .zip mod archive: invalid Central Directory entry");
    }
    const flags = view.getUint16(ptr + 8, true);
    if ((flags & 0x01) !== 0) {
      throw new Error("Encrypted .zip mod archives are not supported");
    }
    const method = view.getUint16(ptr + 10, true);
    const compSize = view.getUint32(ptr + 20, true);
    const uncompSize = view.getUint32(ptr + 24, true);
    const nameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const lfhOffset = view.getUint32(ptr + 42, true);

    const entryName = decoder
      .decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen))
      .replace(/\\/g, "/");
    ptr += 46 + nameLen + extraLen + commentLen;

    if (
      entryName.endsWith("/") ||
      entryName.includes("__MACOSX/") ||
      entryName.split("/").some((seg) => seg.startsWith(".")) ||
      !entryName.toLowerCase().endsWith(".json")
    ) {
      continue;
    }

    totalUncompressed += uncompSize;
    if (totalUncompressed > MAX_MOD_UNCOMPRESSED_BYTES) {
      throw new Error("Mod archive exceeds maximum uncompressed size limit (48MB)");
    }

    if (lfhOffset + 30 > bytes.byteLength || view.getUint32(lfhOffset, true) !== LFH_SIGNATURE) {
      throw new Error(`Corrupted .zip local header for "${entryName}"`);
    }
    const lfhNameLen = view.getUint16(lfhOffset + 26, true);
    const lfhExtraLen = view.getUint16(lfhOffset + 28, true);
    const dataStart = lfhOffset + 30 + lfhNameLen + lfhExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > bytes.byteLength) {
      throw new Error(`Corrupted .zip entry payload for "${entryName}"`);
    }

    const slice = bytes.subarray(dataStart, dataEnd);
    let fileBytes: Uint8Array;
    if (method === 0) {
      fileBytes = slice;
    } else if (method === 8) {
      fileBytes = await inflateRawBytes(slice);
    } else {
      throw new Error(`Unsupported .zip compression method (${method}) on "${entryName}"`);
    }

    rawFiles[entryName] = decoder.decode(fileBytes).replace(/^\uFEFF/, "");
  }

  return stripCommonModRootPrefix(rawFiles);
}
