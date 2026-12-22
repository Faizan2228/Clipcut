export const MAX_ZIP_BYTES = 350 * 1024 * 1024; // 350 MB safety threshold
export const STAGGER_DOWNLOAD_DELAY_MS = 1500;
const CRC_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MB chunks for low-memory CRC-32

export interface StoreZipEntry {
  filename: string;
  url: string;
  expectedSize?: number;
}

export interface StoreZipProgress {
  index: number;
  total: number;
  filename: string;
  bytesAdded: number;
}

export class ZipLimitExceededError extends Error {
  public readonly totalBytes: number;
  constructor(totalBytes: number) {
    super(
      `Total size (${(totalBytes / (1024 * 1024)).toFixed(1)} MB) exceeds the 350 MB ZIP limit.`
    );
    this.name = 'ZipLimitExceededError';
    this.totalBytes = totalBytes;
  }
}

// Precompute CRC-32 lookup table (IEEE 802.3 polynomial)
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function updateCrc32(crc: number, bytes: Uint8Array): number {
  let c = crc;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return c;
}

async function computeBlobCrc32(blob: Blob, signal?: AbortSignal): Promise<number> {
  let crc = 0xffffffff;
  let offset = 0;
  while (offset < blob.size) {
    if (signal?.aborted) {
      throw new DOMException('ZIP creation canceled', 'AbortError');
    }
    const end = Math.min(blob.size, offset + CRC_CHUNK_BYTES);
    const buffer = await blob.slice(offset, end).arrayBuffer();
    crc = updateCrc32(crc, new Uint8Array(buffer));
    offset = end;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function getDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, date.getFullYear());
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);
  return {
    dosTime: ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f),
    dosDate: (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f),
  };
}

function sanitizeZipFilename(raw: string, usedNames: Set<string>): string {
  const base = raw
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim() || 'clip.mp4';
  if (!usedNames.has(base)) {
    usedNames.add(base);
    return base;
  }
  const dotIdx = base.lastIndexOf('.');
  const stem = dotIdx > 0 ? base.slice(0, dotIdx) : base;
  const ext = dotIdx > 0 ? base.slice(dotIdx) : '';
  let counter = 2;
  let candidate = `${stem}_${counter}${ext}`;
  while (usedNames.has(candidate)) {
    counter++;
    candidate = `${stem}_${counter}${ext}`;
  }
  usedNames.add(candidate);
  return candidate;
}

/**
 * Builds an uncompressed STORE (level 0 / method 0) ZIP archive incrementally.
 * Appends each file Blob directly without duplicating bytes in JS heap.
 */
export async function buildStoreZipBlob(
  entries: StoreZipEntry[],
  options: {
    maxBytes?: number;
    signal?: AbortSignal;
    onProgress?: (progress: StoreZipProgress) => void;
  } = {}
): Promise<{ blob: Blob; totalBytes: number; fileCount: number }> {
  const maxBytes = options.maxBytes ?? MAX_ZIP_BYTES;
  const signal = options.signal;
  const encoder = new TextEncoder();
  const { dosTime, dosDate } = getDosDateTime(new Date());

  // Fast pre-flight check using known clip sizes
  const estimatedTotal = entries.reduce((sum, e) => sum + (e.expectedSize ?? 0), 0);
  if (estimatedTotal > maxBytes) {
    throw new ZipLimitExceededError(estimatedTotal);
  }

  const localParts: BlobPart[] = [];
  const centralParts: Uint8Array<ArrayBuffer>[] = [];
  const usedNames = new Set<string>();
  let localOffset = 0;
  let totalFileBytes = 0;

  for (let i = 0; i < entries.length; i++) {
    if (signal?.aborted) {
      throw new DOMException('ZIP creation canceled', 'AbortError');
    }

    const entry = entries[i];
    const safeName = sanitizeZipFilename(entry.filename, usedNames);
    const nameBytes = encoder.encode(safeName);

    const response = await fetch(entry.url, { signal });
    if (!response.ok) {
      throw new Error(`Could not read clip "${safeName}" (HTTP ${response.status}).`);
    }
    const blob = await response.blob();
    const size = blob.size;

    totalFileBytes += size;
    if (totalFileBytes > maxBytes) {
      throw new ZipLimitExceededError(totalFileBytes);
    }

    const crc = await computeBlobCrc32(blob, signal);

    // Local file header (30 bytes + UTF-8 filename)
    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true); // Local file header signature
    lv.setUint16(4, 20, true); // Version needed (2.0)
    lv.setUint16(6, 0x0800, true); // General purpose flag: UTF-8 filename
    lv.setUint16(8, 0, true); // Compression method: 0 (STORE / zero compression)
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true); // Compressed size
    lv.setUint32(22, size, true); // Uncompressed size
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true); // Extra field length
    localHeader.set(nameBytes, 30);

    // Central directory header (46 bytes + UTF-8 filename)
    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true); // Central directory signature
    cv.setUint16(4, 20, true); // Version made by
    cv.setUint16(6, 20, true); // Version needed
    cv.setUint16(8, 0x0800, true); // UTF-8 filename
    cv.setUint16(10, 0, true); // Compression method: 0 (STORE)
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true); // Extra length
    cv.setUint16(32, 0, true); // Comment length
    cv.setUint16(34, 0, true); // Disk number start
    cv.setUint16(36, 0, true); // Internal attrs
    cv.setUint32(38, 0, true); // External attrs
    cv.setUint32(42, localOffset, true); // Relative offset of local header
    centralHeader.set(nameBytes, 46);

    localParts.push(localHeader, blob);
    centralParts.push(centralHeader);
    localOffset += localHeader.byteLength + size;

    options.onProgress?.({
      index: i + 1,
      total: entries.length,
      filename: safeName,
      bytesAdded: totalFileBytes,
    });
  }

  let centralDirSize = 0;
  for (const part of centralParts) {
    centralDirSize += part.byteLength;
    localParts.push(part);
  }

  // End of central directory record (22 bytes)
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true); // Disk number
  ev.setUint16(6, 0, true); // Disk with CD
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralDirSize, true);
  ev.setUint32(16, localOffset, true);
  ev.setUint16(20, 0, true); // Comment length
  localParts.push(eocd);

  return {
    blob: new Blob(localParts, { type: 'application/zip' }),
    totalBytes: totalFileBytes,
    fileCount: entries.length,
  };
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // Release archive URL asynchronously so browser download manager finishes reading it
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function triggerExistingUrlDownload(url: string, filename: string): void {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

export function waitWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Download canceled', 'AbortError'));
      return;
    }
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException('Download canceled', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function runStaggeredDownloads(
  entries: StoreZipEntry[],
  options: {
    delayMs?: number;
    signal?: AbortSignal;
    onProgress?: (index: number, total: number, filename: string) => void;
  } = {}
): Promise<number> {
  const delayMs = options.delayMs ?? STAGGER_DOWNLOAD_DELAY_MS;
  let downloaded = 0;
  for (let i = 0; i < entries.length; i++) {
    if (options.signal?.aborted) {
      break;
    }
    const entry = entries[i];
    triggerExistingUrlDownload(entry.url, entry.filename);
    downloaded++;
    options.onProgress?.(downloaded, entries.length, entry.filename);
    if (i < entries.length - 1) {
      try {
        await waitWithAbort(delayMs, options.signal);
      } catch {
        break;
      }
    }
  }
  return downloaded;
}
