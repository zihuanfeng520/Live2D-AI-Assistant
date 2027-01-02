/**
 * Zero-dependency browser-native ZIP reader for local PMX/VMD packages.
 * Supports Store (0) and Deflate (8 via native DecompressionStream('deflate-raw')).
 * Smartly decodes UTF-8, Shift-JIS (Japanese MMD packs), and GBK (Chinese packs) filenames.
 */

const utf8Fatal = new TextDecoder("utf-8", { fatal: true });
const _legacyDecoders = [];
for (const [enc, label] of [
  ["gb18030", "gb18030"],
  ["gbk", "gb18030"],
  ["big5", "big5"],
  ["shift_jis", "cp932"],
  ["euc-kr", "cp949"],
  ["windows-1252", "cp1252"],
]) {
  if (_legacyDecoders.some((d) => d.kind === label)) continue;
  try {
    _legacyDecoders.push({ kind: label, dec: new TextDecoder(enc, { fatal: true }) });
  } catch {}
}

function scoreDecodedFilename(bytes, kind, text) {
  let score = 0;
  let nonAscii = 0;
  let cjkCount = 0;
  let kanaCount = 0;
  let hangulCount = 0;
  for (let i = 0; i < text.length; i++) {
    const cp = text.codePointAt(i);
    if (cp > 0xffff) i++;
    if (cp === 0xfffd || cp < 0x20) return -1e6;
    if (cp <= 0x7e) { score += 1; continue; }
    nonAscii++;
    if ((cp >= 0x3041 && cp <= 0x30fa) || cp === 0x30fc) { kanaCount++; score += 10; }
    else if (cp >= 0xac00 && cp <= 0xd7a3) { hangulCount++; score += 7; }
    else if (cp >= 0x4e00 && cp <= 0x9fff) { cjkCount++; score += 5; }
    else if ((cp >= 0x00c0 && cp <= 0x024f) || (cp >= 0x0400 && cp <= 0x04ff)) { score += 4; }
    else if ((cp >= 0x3000 && cp <= 0x303f) || (cp >= 0xff01 && cp <= 0xff5e)) { score += 2; }
    else { score -= 10; }
  }
  if (!nonAscii) return score;
  if (kind === "gb18030") {
    let i = 0, lv1 = 0, other = 0;
    while (i < bytes.length) {
      const b = bytes[i];
      if (b < 0x80) i++;
      else if (i + 1 < bytes.length) {
        const b2 = bytes[i + 1];
        if (b >= 0xb0 && b <= 0xd7 && b2 >= 0xa1 && b2 <= 0xfe) lv1++;
        else other++;
        i += 2;
      } else i++;
    }
    score += lv1 * 6 - other * 4;
  } else if (kind === "big5") {
    let i = 0, lv1 = 0, lv2 = 0;
    while (i < bytes.length) {
      const b = bytes[i];
      if (b < 0x80) i++;
      else if (i + 1 < bytes.length) {
        const code = (b << 8) | bytes[i + 1];
        if (code >= 0xa440 && code <= 0xc67e) lv1++;
        else lv2++;
        i += 2;
      } else i++;
    }
    score += lv1 * 5 - lv2 * 5;
  } else if (kind === "cp932") {
    score += kanaCount > 0 ? kanaCount * 6 : -6;
  } else if (kind === "cp949") {
    if (cjkCount > 0 && hangulCount > 0) score -= cjkCount * 12 + hangulCount * 4;
    else if (hangulCount > 0) score += hangulCount * 6;
    else score -= 10;
  } else if (kind === "cp1252") {
    let highPairs = 0;
    for (let j = 0; j < bytes.length - 1; j++) {
      if (bytes[j] >= 0x80 && bytes[j + 1] >= 0x80) highPairs++;
    }
    score -= highPairs * 8;
  }
  return score;
}

function decodeZipFilename(bytes, isUtf8Flag) {
  if (isUtf8Flag) {
    try { return utf8Fatal.decode(bytes).normalize("NFC"); } catch {}
  }
  try {
    return utf8Fatal.decode(bytes).normalize("NFC");
  } catch {
    let best = "";
    let bestScore = -Infinity;
    for (const { kind, dec } of _legacyDecoders) {
      try {
        const cand = dec.decode(bytes);
        const sc = scoreDecodedFilename(bytes, kind, cand);
        if (sc > bestScore) {
          bestScore = sc;
          best = cand;
        }
      } catch {}
    }
    return (best || new TextDecoder().decode(bytes)).normalize("NFC");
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
