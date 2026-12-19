/**
 * Zero-dependency browser-native ZIP reader for local PMX/VMD packages.
 * Supports Store (0) and Deflate (8 via native DecompressionStream('deflate-raw')).
 * Smartly decodes UTF-8, Shift-JIS (Japanese MMD packs), and GBK (Chinese packs) filenames.
 */

const utf8Fatal = new TextDecoder("utf-8", { fatal: true });
let sjisDecoder = null;
let gbkDecoder = null;
try { sjisDecoder = new TextDecoder("shift_jis"); } catch {}
try { gbkDecoder = new TextDecoder("gbk"); } catch {}

function decodeZipFilename(bytes, isUtf8Flag) {
  if (isUtf8Flag) {
    try { return utf8Fatal.decode(bytes); } catch {}
  }
  // Try strict UTF-8 first
  try {
    return utf8Fatal.decode(bytes);
  } catch {
    // Non-UTF-8 legacy zip (common in Japanese/Chinese MMD archives)
    // Prefer Shift-JIS if valid Japanese MMD markers appear, else GBK
    const sjis = sjisDecoder ? sjisDecoder.decode(bytes) : "";
    const gbk = gbkDecoder ? gbkDecoder.decode(bytes) : "";
    if (sjis && !sjis.includes("\uFFFD")) {
      return sjis;
    }
    if (gbk && !gbk.includes("\uFFFD")) {
      return gbk;
    }
    return sjis || gbk || new TextDecoder().decode(bytes);
  }
}

async function inflateRaw(compressedBytes) {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("此瀏覽器不支援原生 ZIP 解壓縮（請使用較新版 Chrome / Edge / Safari / Firefox，或直接拖入解壓後的資料夾）");
  }
  const ds = new DecompressionStream("deflate-raw");
  const writer = ds.writable.getWriter();
  const writePromise = writer.write(compressedBytes).then(() => writer.close());
  const reader = ds.readable.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  await writePromise;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Extracts all non-directory files from a ZIP ArrayBuffer.
 * @param {ArrayBuffer} buffer
 * @returns {Promise<Array<{path: string, name: string, data: Uint8Array}>>}
 */
export async function extractZipEntries(buffer) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const len = bytes.byteLength;

  // Locate End of Central Directory (EOCD) signature 0x06054b50 from the end
  let eocdOffset = -1;
  const minOffset = Math.max(0, len - 65557);
  for (let i = len - 22; i >= minOffset; i--) {
    if (
      bytes[i] === 0x50 &&
      bytes[i + 1] === 0x4b &&
      bytes[i + 2] === 0x05 &&
      bytes[i + 3] === 0x06
    ) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error("無法解析 ZIP 壓縮檔（找不到中央目錄結尾標記）");
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (cdOffset >= len) {
    throw new Error("ZIP 檔案結構損壞或超出大小限制（不支援 ZIP64 超大壓縮檔）");
  }

  const entries = [];
  let cursor = cdOffset;

  for (let idx = 0; idx < totalEntries && cursor + 46 <= len; idx++) {
    const sig = view.getUint32(cursor, true);
    if (sig !== 0x02014b50) break;

    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const compSize = view.getUint32(cursor + 20, true);
    const uncompSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLen);
    const rawPath = decodeZipFilename(nameBytes, (flags & 0x0800) !== 0)
      .replace(/\\/g, "/")
      .replace(/^\/+/, "");

    cursor += 46 + nameLen + extraLen + commentLen;

    // Skip directories and macOS resource forks
    if (!rawPath || rawPath.endsWith("/") || rawPath.startsWith("__MACOSX/") || rawPath.includes("/._")) {
      continue;
    }

    // Read local file header to find exact payload offset
    if (localHeaderOffset + 30 > len) continue;
    const localSig = view.getUint32(localHeaderOffset, true);
    if (localSig !== 0x04034b50) continue;
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > len) continue;

    const slice = bytes.subarray(dataStart, dataEnd);
    let data;
    if (method === 0) {
      data = slice.slice();
    } else if (method === 8) {
      data = await inflateRaw(slice);
    } else {
      continue; // Skip unsupported compression method
    }

    const parts = rawPath.split("/");
    const fileName = parts[parts.length - 1] || rawPath;
    entries.push({
      path: rawPath,
      name: fileName,
      size: uncompSize || data.byteLength,
      data,
    });
  }

  return entries;
}
