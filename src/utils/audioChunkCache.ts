/**
 * Two-tier cache (in-memory LRU + IndexedDB) for extracted mono 16 kHz audio chunks.
 * Keyed by source fingerprint + rounded [startSec, endSec] so re-opening a clip or
 * running overlap seeding never re-runs FFmpeg audio extraction.
 */

export interface AudioChunkCacheEntry {
  key: string;
  sourceId: string;
  startSec: number;
  endSec: number;
  blob: Blob;
  mimeType: string;
  sizeBytes: number;
  savedAt: number;
}

const DB_NAME = 'clipcut_audio_cache_v1';
const STORE_NAME = 'chunks';
const DB_VERSION = 1;

const MAX_MEMORY_BYTES = 64 * 1024 * 1024; // 64 MB in-memory cap
const MAX_IDB_ENTRIES = 120;

const memoryCache = new Map<string, AudioChunkCacheEntry>();
let memoryBytes = 0;

function roundTenth(sec: number): number {
  return Math.round(Math.max(0, sec) * 10) / 10;
}

export function buildSourceId(file: File): string {
  return `${file.name}:${file.size}:${file.lastModified}`;
}

export function buildAudioCacheKey(sourceId: string, startSec: number, endSec: number): string {
  const s = roundTenth(startSec).toFixed(1);
  const e = roundTenth(endSec).toFixed(1);
  return `${sourceId}|${s}-${e}`;
}

function setMemoryEntry(entry: AudioChunkCacheEntry): void {
  const existing = memoryCache.get(entry.key);
  if (existing) {
    memoryBytes = Math.max(0, memoryBytes - existing.sizeBytes);
    memoryCache.delete(entry.key);
  }
  if (entry.sizeBytes > MAX_MEMORY_BYTES / 2) {
    // Skip caching single oversized blobs in RAM; IDB may still hold them.
    return;
  }
  memoryCache.set(entry.key, entry);
  memoryBytes += entry.sizeBytes;

  // Evict least-recently-used entries until under cap.
  while (memoryBytes > MAX_MEMORY_BYTES && memoryCache.size > 0) {
    const oldestKey = memoryCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = memoryCache.get(oldestKey);
    memoryCache.delete(oldestKey);
    if (oldest) {
      memoryBytes = Math.max(0, memoryBytes - oldest.sizeBytes);
    }
  }
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'key' });
          store.createIndex('savedAt', 'savedAt', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

  return dbPromise;
}

export async function getCachedAudioChunk(
  sourceId: string,
  startSec: number,
  endSec: number
): Promise<Blob | null> {
  const key = buildAudioCacheKey(sourceId, startSec, endSec);
  const mem = memoryCache.get(key);
  if (mem) {
    // Touch LRU order.
    memoryCache.delete(key);
    memoryCache.set(key, mem);
    return mem.blob;
  }

  // Fuzzy hit check (±0.25s) in RAM to skip redundant FFmpeg extraction after slight rounding.
  for (const entry of memoryCache.values()) {
    if (
      entry.sourceId === sourceId &&
      Math.abs(entry.startSec - startSec) <= 0.25 &&
      Math.abs(entry.endSec - endSec) <= 0.25
    ) {
      return entry.blob;
    }
  }

  const db = await openCacheDb();
  if (!db) return null;

  return new Promise<Blob | null>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => {
        const record = req.result as AudioChunkCacheEntry | undefined;
        if (!record || !(record.blob instanceof Blob) || record.blob.size === 0) {
          resolve(null);
          return;
        }
        setMemoryEntry(record);
        resolve(record.blob);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function setCachedAudioChunk(
  sourceId: string,
  startSec: number,
  endSec: number,
  blob: Blob
): Promise<void> {
  if (!blob || blob.size === 0) return;

  const entry: AudioChunkCacheEntry = {
    key: buildAudioCacheKey(sourceId, startSec, endSec),
    sourceId,
    startSec: roundTenth(startSec),
    endSec: roundTenth(endSec),
    blob,
    mimeType: blob.type || 'audio/mp3',
    sizeBytes: blob.size,
    savedAt: Date.now(),
  };

  setMemoryEntry(entry);

  const db = await openCacheDb();
  if (!db) return;

  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(entry);

      // Best-effort pruning if the store grows past MAX_IDB_ENTRIES.
      const countReq = store.count();
      countReq.onsuccess = () => {
        const overflow = countReq.result - MAX_IDB_ENTRIES;
        if (overflow > 0) {
          const idx = store.index('savedAt');
          const cursorReq = idx.openCursor();
          let deleted = 0;
          cursorReq.onsuccess = () => {
            const cursor = cursorReq.result;
            if (cursor && deleted < overflow) {
              cursor.delete();
              deleted += 1;
              cursor.continue();
            }
          };
        }
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // Ignore quota or privacy-mode storage failures; memory cache still works.
  }
}

export function buildFullAudioCacheKey(sourceId: string): string {
  return `${sourceId}|FULL_AUDIO`;
}

export async function getCachedFullAudio(sourceId: string): Promise<Blob | null> {
  const key = buildFullAudioCacheKey(sourceId);
  const mem = memoryCache.get(key);
  if (mem) {
    memoryCache.delete(key);
    memoryCache.set(key, mem);
    return mem.blob;
  }

  const db = await openCacheDb();
  if (!db) return null;

  return new Promise<Blob | null>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => {
        const record = req.result as AudioChunkCacheEntry | undefined;
        if (!record || !(record.blob instanceof Blob) || record.blob.size === 0) {
          resolve(null);
          return;
        }
        setMemoryEntry(record);
        resolve(record.blob);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function setCachedFullAudio(sourceId: string, blob: Blob): Promise<void> {
  if (!blob || blob.size === 0) return;

  const entry: AudioChunkCacheEntry = {
    key: buildFullAudioCacheKey(sourceId),
    sourceId,
    startSec: 0,
    endSec: -1,
    blob,
    mimeType: blob.type || 'audio/mp3',
    sizeBytes: blob.size,
    savedAt: Date.now(),
  };

  setMemoryEntry(entry);

  const db = await openCacheDb();
  if (!db) return;

  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // Ignore quota or privacy-mode storage failures; memory cache still works.
  }
}

export async function clearAudioChunkCache(): Promise<void> {
  memoryCache.clear();
  memoryBytes = 0;
  const db = await openCacheDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Ignore
  }
}
