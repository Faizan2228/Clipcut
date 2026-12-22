import { useCallback, useEffect, useRef, useState } from 'react';
import { FFmpeg, FFFSType } from '@ffmpeg/ffmpeg';
import { fetchFile, toBlobURL } from '@ffmpeg/util';
import {
  CaptionLine,
  CaptionStyleSettings,
  DEFAULT_CAPTION_STYLE,
  SequenceItem,
  VideoSlotId,
  VideoSlotState,
} from '../types/studio';
import type { ClipManifest } from '../types/manifest';
import {
  buildAssFromCaptions,
  captionsContainEmoji,
  loadBundledAssFonts,
} from '../utils/assBuilder';
import {
  computeCaptionOverlayBand,
  expandCaptionDisplaySegments,
  renderBlankTransparentPng,
  renderCaptionBandPng,
  renderCaptionOverlayPng,
  sanitizeAndClampCaptions,
} from '../utils/captionCanvas';
import { normalizeCaptionsForClip } from '../utils/captionTiming';
import {
  buildFastCopyArgs,
  buildNormalizedImageArgs,
  buildNormalizedVideoArgs,
  buildSinglePassClipArgs,
  canUseFastStreamCopy,
  ExportFormat,
  ExportSettings,
  getMimeTypeForFormat,
  resolveCanvasDimensions,
} from '../utils/exportPresets';
import { buildClipFilename, formatBytes, getFileExtension } from '../utils/time';
import {
  buildSourceId,
  getCachedAudioChunk,
  getCachedFullAudio,
  setCachedAudioChunk,
  setCachedFullAudio,
} from '../utils/audioChunkCache';

export type LogLevel = 'info' | 'ffmpeg' | 'success' | 'error';

export interface LogEntry {
  id: number;
  timestamp: string;
  level: LogLevel;
  message: string;
}

export interface ClipResult {
  url: string;
  filename: string;
  size: number;
  duration: number;
  format: ExportFormat;
  renderRevision?: number;
  renderEngine?: 'local' | 'worker';
  encoderUsed?: string;
}

export interface BatchRenderJob {
  id: string;
  title: string;
  startSec: number;
  endSec: number;
  settings: ExportSettings;
  sequenceItems?: SequenceItem[];
  duckUnderlyingAudio?: boolean;
  captions?: CaptionLine[];
  burnCaptions?: boolean;
  captionStyle?: CaptionStyleSettings;
  expectedDurationSec?: number;
  trimIntroSec?: number;
  captionsOffsetAppliedSec?: number;
  captionsAreAssembled?: boolean;
}

export interface RunBatchPoolOptions {
  file: File;
  slotsById: Record<VideoSlotId, VideoSlotState>;
  concurrency: number;
  signal?: AbortSignal;
  pullNextJob: () => BatchRenderJob | null;
  onJobStart: (jobId: string) => void;
  onJobProgress: (jobId: string, pct: number) => void;
  onJobSuccess: (jobId: string, result: ClipResult) => void;
  onJobError: (jobId: string, message: string) => void;
  onJobAborted: (jobId: string) => void;
}

interface CachedNormalizedSegment {
  blob: Blob;
  byteSize: number;
  duration: number;
  key: string;
}

export interface CacheStats {
  count: number;
  bytes: number;
}

const LOCAL_CORE_BASE = '/ffmpeg';
const CDN_CORE_BASE = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm';
const MAX_CACHE_BYTES = 180 * 1024 * 1024; // 180MB soft cap to stay crash-safe in browser RAM

let sharedCoreUrlsPromise: Promise<{ coreURL: string; wasmURL: string }> | null = null;

async function getSharedCoreUrls(
  onLog?: (level: LogLevel, msg: string) => void
): Promise<{ coreURL: string; wasmURL: string }> {
  if (!sharedCoreUrlsPromise) {
    sharedCoreUrlsPromise = (async () => {
      const fetchPair = async (base: string) => {
        const coreURL = await toBlobURL(`${base}/ffmpeg-core.js`, 'text/javascript');
        const wasmURL = await toBlobURL(`${base}/ffmpeg-core.wasm`, 'application/wasm');
        return { coreURL, wasmURL };
      };

      try {
        onLog?.('info', `Loading FFmpeg core from ${LOCAL_CORE_BASE}...`);
        return await fetchPair(LOCAL_CORE_BASE);
      } catch (localErr) {
        const msg = localErr instanceof Error ? localErr.message : String(localErr);
        onLog?.('info', `Local core load failed (${msg}); falling back to CDN...`);
        return await fetchPair(CDN_CORE_BASE);
      }
    })().catch((err) => {
      sharedCoreUrlsPromise = null;
      throw err;
    });
  }
  return sharedCoreUrlsPromise;
}

export function getRecommendedBatchConcurrency(
  _fileSize: number,
  _pendingCount: number,
  _hasLongClipOrSequence = false
): number {
  // Always run FFmpeg WebAssembly exports one at a time for crash-safe memory usage and responsive UI scrolling.
  return 1;
}

interface PreparedSource {
  file: File;
  inputPath: string;
  mode: 'workerfs' | 'memfs';
  cleanup: () => Promise<void>;
}

async function prepareSourceInput(
  ffmpeg: FFmpeg,
  file: File,
  workerTag: string,
  onLog?: (level: LogLevel, msg: string) => void
): Promise<PreparedSource> {
  const ext = getFileExtension(file.name);
  const safeFilename = `source_${workerTag}.${ext}`;
  const mountDir = `/wfs_${workerTag}`;

  try {
    const safeFile = new File([file], safeFilename, {
      type: file.type,
      lastModified: file.lastModified,
    });
    try {
      await ffmpeg.createDir(mountDir);
    } catch {
      // Directory may already exist
    }
    const mounted = await ffmpeg.mount(FFFSType.WORKERFS, { files: [safeFile] }, mountDir);
    if (mounted) {
      return {
        file,
        inputPath: `${mountDir}/${safeFilename}`,
        mode: 'workerfs',
        cleanup: async () => {
          try {
            await ffmpeg.unmount(mountDir);
          } catch {
            // Ignore unmount error
          }
          try {
            await ffmpeg.deleteDir(mountDir);
          } catch {
            // Ignore rmdir error
          }
        },
      };
    }
  } catch {
    // Fall back to cached MEMFS below
  }

  onLog?.(
    'info',
    `WORKERFS unavailable; caching source "${file.name}" (${file.size.toLocaleString()} bytes) in MEMFS...`
  );
  const memfsPath = `cached_${workerTag}.${ext}`;
  const fileData = await fetchFile(file);
  await ffmpeg.writeFile(memfsPath, fileData);

  return {
    file,
    inputPath: memfsPath,
    mode: 'memfs',
    cleanup: async () => {
      try {
        await ffmpeg.deleteFile(memfsPath);
      } catch {
        // Ignore cleanup error
      }
    },
  };
}

async function safeDeleteFile(ffmpeg: FFmpeg, path: string): Promise<void> {
  if (!ffmpeg.loaded) return;
  try {
    await ffmpeg.deleteFile(path);
  } catch {
    // Ignore missing file errors during cleanup
  }
}

async function probeOutputDurationSec(
  url: string,
  timeoutMs = 2500
): Promise<number | null> {
  if (typeof document === 'undefined') return null;
  return new Promise<number | null>((resolve) => {
    const v = document.createElement('video');
    let settled = false;
    const finish = (dur: number | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      v.removeAttribute('src');
      v.load();
      resolve(dur);
    };
    const timer = window.setTimeout(() => finish(null), timeoutMs);
    v.preload = 'metadata';
    v.muted = true;
    v.onloadedmetadata = () => {
      const d = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : null;
      finish(d);
    };
    v.onerror = () => finish(null);
    v.src = url;
  });
}

type ExportStage = 'extract' | 'normalize' | 'overlay' | 'concat' | 'mux';

function stageTimeoutMsForDuration(durationSec: number, floorMs = 120_000): number {
  const safe = Number.isFinite(durationSec) ? Math.max(1, durationSec) : 30;
  return Math.max(floorMs, Math.min(480_000, Math.ceil(safe * 8_000)));
}

async function execWithStageGuard(
  ffmpeg: FFmpeg,
  args: string[],
  options: {
    stage: ExportStage;
    timeoutMs: number;
    signal?: AbortSignal;
    label?: string;
    onTimeout?: () => void;
  }
): Promise<number> {
  const { stage, timeoutMs, signal, label, onTimeout } = options;
  const stageController = new AbortController();
  let timedOut = false;

  const forwardAbort = () => {
    stageController.abort();
  };
  if (signal?.aborted) {
    throw new DOMException(`Export canceled during [${stage}].`, 'AbortError');
  }
  signal?.addEventListener('abort', forwardAbort, { once: true });

  const timer = window.setTimeout(() => {
    timedOut = true;
    stageController.abort();
    onTimeout?.();
    try {
      ffmpeg.terminate();
    } catch {
      // Ignore terminate error on timeout
    }
  }, timeoutMs);

  try {
    const code = await ffmpeg.exec(args, undefined, { signal: stageController.signal });
    if (timedOut) {
      throw new Error(
        `[stage: ${stage}]${label ? ` "${label}"` : ''} timed out after ${Math.round(timeoutMs / 1000)}s.`
      );
    }
    if (signal?.aborted) {
      throw new DOMException(`Export canceled during [${stage}].`, 'AbortError');
    }
    return code;
  } catch (err) {
    if (timedOut) {
      throw new Error(
        `[stage: ${stage}]${label ? ` "${label}"` : ''} timed out after ${Math.round(timeoutMs / 1000)}s.`
      );
    }
    if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
      throw new DOMException(`Export canceled during [${stage}].`, 'AbortError');
    }
    const baseMsg = err instanceof Error ? err.message : String(err);
    throw new Error(
      baseMsg.startsWith('[stage:')
        ? baseMsg
        : `[stage: ${stage}]${label ? ` "${label}"` : ''} ${baseMsg}`
    );
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener('abort', forwardAbort);
  }
}

function nowTimestamp(): string {
  const now = new Date();
  return now.toTimeString().slice(0, 8);
}

function buildItemCacheKey(
  item: SequenceItem,
  slotFile: File | null,
  targetW: number,
  targetH: number,
  stripSourceBars: boolean
): string {
  if (item.kind === 'image') {
    return [
      'v2-img',
      item.file.name,
      item.file.size,
      item.file.lastModified,
      item.durationSec.toFixed(2),
      `${targetW}x${targetH}`,
      item.fitMode,
    ].join('|');
  }
  const f = item.file ?? slotFile;
  return [
    'v2-vid',
    item.file ? item.id : item.slotId,
    f?.name ?? 'none',
    f?.size ?? 0,
    f?.lastModified ?? 0,
    item.startSec.toFixed(2),
    item.endSec.toFixed(2),
    `${targetW}x${targetH}`,
    item.mode,
    Math.round(item.focusX),
    Math.round(item.topFocusX ?? 25),
    Math.round(item.bottomFocusX ?? 75),
    Math.round(item.offsetY ?? 0),
    stripSourceBars ? 'strip' : 'raw',
  ].join('|');
}

const ASS_FONTS_DIR = '/fonts';
const loadedFontInstances = new WeakSet<FFmpeg>();

async function ensureBundledFontsInMemfs(
  ffmpeg: FFmpeg,
  onLog?: (level: LogLevel, msg: string) => void
): Promise<string | null> {
  if (loadedFontInstances.has(ffmpeg)) {
    return ASS_FONTS_DIR;
  }
  try {
    const fonts = await loadBundledAssFonts();
    try {
      await ffmpeg.createDir(ASS_FONTS_DIR);
    } catch {
      // Directory may already exist
    }
    for (const font of fonts) {
      await ffmpeg.writeFile(`${ASS_FONTS_DIR}/${font.filename}`, font.bytes.slice());
    }
    loadedFontInstances.add(ffmpeg);
    onLog?.('info', `[libass] Mounted ${fonts.length} bundled TTF font(s) in ${ASS_FONTS_DIR}.`);
    return ASS_FONTS_DIR;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    onLog?.('info', `[libass] Could not mount bundled fonts (${msg}); falling back to PNG captions.`);
    return null;
  }
}

async function prepareAssCaptionBurnIn(
  ffmpeg: FFmpeg,
  captions: CaptionLine[],
  clipDuration: number,
  canvasW: number,
  canvasH: number,
  tempFilesToClean: string[],
  stamp: string,
  onLog?: (level: LogLevel, msg: string) => void,
  options?: {
    captionStyle?: CaptionStyleSettings;
    safeZone?: ExportSettings['safeZonePreset'];
    clipStartSec?: number;
    trimIntroSec?: number;
    captionsOffsetAppliedSec?: number;
    captionsAreAssembled?: boolean;
    signal?: AbortSignal;
  }
): Promise<{ assPath: string; fontsDir: string } | null> {
  if (options?.signal?.aborted) {
    throw new DOMException('Export canceled.', 'AbortError');
  }
  const { captions: normalized, appliedShiftSec } = normalizeCaptionsForClip(captions, {
    clipStartSec: options?.clipStartSec,
    trimIntroSec: options?.trimIntroSec,
    captionsOffsetAppliedSec: options?.captionsOffsetAppliedSec,
    clipDuration,
    captionsAreAssembled: options?.captionsAreAssembled,
  });
  if (normalized.length === 0) return null;

  if (captionsContainEmoji(normalized)) {
    onLog?.('info', '[captions] Emoji detected — using compact PNG caption band for color glyphs.');
    return null;
  }

  const fontsDir = await ensureBundledFontsInMemfs(ffmpeg, onLog);
  if (!fontsDir) return null;
  if (options?.signal?.aborted) {
    throw new DOMException('Export canceled.', 'AbortError');
  }

  // Pass captionsOffsetAppliedSec equal to trimIntroSec so buildAssFromCaptions never double-shifts.
  const assText = buildAssFromCaptions(normalized, canvasW, canvasH, options?.captionStyle, {
    clipDuration,
    safeZone: options?.safeZone,
    captionsAreAssembled: true,
  });
  const assPath = `cap_${stamp}.ass`;
  await ffmpeg.writeFile(assPath, new TextEncoder().encode(assText));
  tempFilesToClean.push(assPath);

  onLog?.(
    'info',
    `[libass] Prepared native ASS subtitles (${normalized.length} lines across ${clipDuration.toFixed(1)}s at ${canvasW}×${canvasH}, 30fps PTS-locked${
      appliedShiftSec > 0 ? `, shifted -${appliedShiftSec.toFixed(2)}s once` : ''
    }).`
  );
  return { assPath, fontsDir };
}

/**
 * Fallback caption overlay using slim horizontal cropped-band RGBA PNGs (when captions contain
 * color emojis or libass fails), linked by an ffconcat version 1.0 manifest.
 * Yields to the browser event loop frequently so Cancel Export remains responsive.
 */
async function prepareCaptionConcatOverlay(
  ffmpeg: FFmpeg,
  captions: CaptionLine[],
  clipDuration: number,
  canvasW: number,
  canvasH: number,
  tempFilesToClean: string[],
  stamp: string,
  onLog?: (level: LogLevel, msg: string) => void,
  options?: {
    captionStyle?: CaptionStyleSettings;
    sourceWidth?: number;
    sourceHeight?: number;
    offsetY?: number;
    clipStartSec?: number;
    trimIntroSec?: number;
    captionsOffsetAppliedSec?: number;
    captionsAreAssembled?: boolean;
    signal?: AbortSignal;
  }
): Promise<{ listPath: string; segmentCount: number; overlayY: number } | null> {
  const safeDur = Math.max(0.1, Number.isFinite(clipDuration) ? clipDuration : 0.1);
  const style = options?.captionStyle ?? DEFAULT_CAPTION_STYLE;
  const { captions: normalizedCaps } = normalizeCaptionsForClip(captions, {
    clipStartSec: options?.clipStartSec,
    trimIntroSec: options?.trimIntroSec,
    captionsOffsetAppliedSec: options?.captionsOffsetAppliedSec,
    clipDuration: safeDur,
    captionsAreAssembled: options?.captionsAreAssembled,
  });
  const segments = expandCaptionDisplaySegments(
    normalizedCaps,
    style.displayMode,
    style.preset,
    180,
    safeDur
  );
  if (segments.length === 0) return null;

  const uniquePositions = new Set(segments.map((s) => s.position || style.yPosition));
  const useSlimBand = uniquePositions.size === 1;
  const onlyPos = uniquePositions.values().next().value ?? style.yPosition;
  const band = useSlimBand
    ? computeCaptionOverlayBand(
        canvasW,
        canvasH,
        onlyPos,
        options?.sourceWidth ?? 0,
        options?.sourceHeight ?? 0,
        options?.offsetY ?? 0
      )
    : { width: canvasW, height: canvasH, y: 0 };

  onLog?.(
    'info',
    `Preparing ${useSlimBand ? 'slim-band' : 'full-frame'} PNG caption fallback (${segments.length} segments, ${band.width}×${band.height} at y=${band.y})...`
  );

  const blankPath = `blank_${stamp}.png`;
  const blankBytes = await renderBlankTransparentPng(band.width, band.height);
  if (options?.signal?.aborted) {
    throw new DOMException('Export canceled.', 'AbortError');
  }
  await ffmpeg.writeFile(blankPath, blankBytes);
  tempFilesToClean.push(blankPath);

  const lines: string[] = ['ffconcat version 1.0'];
  const pngCache = new Map<string, string>();
  let cursor = 0;
  let lastFile = blankPath;
  let emittedCount = 0;

  for (let i = 0; i < segments.length; i++) {
    if (options?.signal?.aborted) {
      throw new DOMException('Export canceled.', 'AbortError');
    }
    if (i > 0 && i % 6 === 0) {
      await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      if (options?.signal?.aborted) {
        throw new DOMException('Export canceled.', 'AbortError');
      }
    }
    const seg = segments[i];
    const segStart = Math.max(cursor, Math.min(safeDur, seg.startSec));
    const segEnd = Math.max(segStart, Math.min(safeDur, seg.endSec));
    if (segEnd - segStart < 0.04) continue;

    const gap = segStart - cursor;
    if (gap >= 0.02) {
      lines.push(`file '${blankPath}'`);
      lines.push(`duration ${gap.toFixed(3)}`);
      lastFile = blankPath;
    }

    const dedupKey = `${seg.position}|${seg.text}|${seg.highlightWordIdx ?? ''}|${seg.revealCount ?? ''}`;
    let pngPath = pngCache.get(dedupKey);
    if (!pngPath) {
      const pngBytes = useSlimBand
        ? await renderCaptionBandPng(
            { text: seg.text, position: seg.position },
            canvasW,
            canvasH,
            band,
            style,
            {
              sourceWidth: options?.sourceWidth,
              sourceHeight: options?.sourceHeight,
              offsetY: options?.offsetY ?? 0,
              highlightWordIdx: seg.highlightWordIdx,
              revealCount: seg.revealCount,
            }
          )
        : await renderCaptionOverlayPng(
            { text: seg.text, position: seg.position },
            canvasW,
            canvasH,
            style,
            {
              sourceWidth: options?.sourceWidth,
              sourceHeight: options?.sourceHeight,
              offsetY: options?.offsetY ?? 0,
              highlightWordIdx: seg.highlightWordIdx,
              revealCount: seg.revealCount,
            }
          );
      pngPath = `cap_${stamp}_${i}.png`;
      await ffmpeg.writeFile(pngPath, pngBytes);
      tempFilesToClean.push(pngPath);
      pngCache.set(dedupKey, pngPath);
    }

    lines.push(`file '${pngPath}'`);
    lines.push(`duration ${(segEnd - segStart).toFixed(3)}`);
    lastFile = pngPath;
    cursor = segEnd;
    emittedCount++;
  }

  if (emittedCount === 0) return null;

  const trailing = safeDur - cursor;
  if (trailing >= 0.02) {
    lines.push(`file '${blankPath}'`);
    lines.push(`duration ${trailing.toFixed(3)}`);
    lastFile = blankPath;
  }

  lines.push(`file '${lastFile}'`);

  const listPath = `caplist_${stamp}.txt`;
  await ffmpeg.writeFile(listPath, new TextEncoder().encode(lines.join('\n')));
  tempFilesToClean.push(listPath);

  return { listPath, segmentCount: emittedCount, overlayY: band.y };
}

export function useFfmpegClipper() {
  const ffmpegRef = useRef<FFmpeg | null>(null);
  const cachedSingleSourceRef = useRef<PreparedSource | null>(null);
  const normalizedCacheRef = useRef<Map<string, CachedNormalizedSegment>>(new Map());
  const logIdRef = useRef(1);
  const clipDurationRef = useRef(0);
  const activeFormatRef = useRef<ExportFormat>('mp4');
  const outputUrlRef = useRef<string | null>(null);
  const activeJobLockRef = useRef(false);
  const activeJobIdempotencyKeyRef = useRef<string | null>(null);
  const activeAbortRef = useRef<AbortController | null>(null);
  const audioExtractAbortRef = useRef<{
    controller: AbortController;
    worker: FFmpeg | null;
    reason: 'cancel' | 'timeout' | null;
  } | null>(null);
  const pendingLogsRef = useRef<LogEntry[]>([]);
  const logFlushTimerRef = useRef<number | null>(null);
  const lastProgressFlushRef = useRef<{ time: number; pct: number }>({ time: 0, pct: -1 });

  const [isCoreLoaded, setIsCoreLoaded] = useState(false);
  const [isLoadingCore, setIsLoadingCore] = useState(false);
  const [isRendering, setIsRendering] = useState(false);
  const [isCanceling, setIsCanceling] = useState(false);
  const [isTranscribingAudio, setIsTranscribingAudio] = useState(false);
  const [progress, setProgress] = useState(0);
  const [statusMessage, setStatusMessage] = useState('Ready — drop a video file or paste a video link');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [clipResult, setClipResult] = useState<ClipResult | null>(null);
  const [cacheStats, setCacheStats] = useState<CacheStats>({ count: 0, bytes: 0 });
  const [logs, setLogs] = useState<LogEntry[]>(() => {
    const isolated = typeof window !== 'undefined' ? window.crossOriginIsolated : false;
    return [
      {
        id: 0,
        timestamp: nowTimestamp(),
        level: 'info',
        message: `Environment check: window.crossOriginIsolated = ${String(isolated)} (${
          isolated ? 'SharedArrayBuffer available' : 'parallel Web Workers ready'
        })`,
      },
    ];
  });

  const syncCacheStats = useCallback(() => {
    let bytes = 0;
    for (const entry of normalizedCacheRef.current.values()) {
      bytes += entry.byteSize;
    }
    setCacheStats({ count: normalizedCacheRef.current.size, bytes });
  }, []);

  const storeNormalizedInCache = useCallback(
    (key: string, blob: Blob, duration: number) => {
      const cache = normalizedCacheRef.current;
      if (cache.has(key)) {
        cache.delete(key);
      }
      cache.set(key, { key, blob, byteSize: blob.size, duration });

      let totalBytes = 0;
      for (const entry of cache.values()) {
        totalBytes += entry.byteSize;
      }
      while (totalBytes > MAX_CACHE_BYTES && cache.size > 1) {
        const oldestKey = cache.keys().next().value;
        if (!oldestKey) break;
        const removed = cache.get(oldestKey);
        if (removed) totalBytes -= removed.byteSize;
        cache.delete(oldestKey);
      }
      syncCacheStats();
    },
    [syncCacheStats]
  );

  const clearNormalizedCache = useCallback(() => {
    normalizedCacheRef.current.clear();
    syncCacheStats();
  }, [syncCacheStats]);

  const flushPendingLogs = useCallback(() => {
    if (logFlushTimerRef.current !== null) {
      window.clearTimeout(logFlushTimerRef.current);
      logFlushTimerRef.current = null;
    }
    if (pendingLogsRef.current.length === 0) return;
    const batch = pendingLogsRef.current;
    pendingLogsRef.current = [];
    setLogs((prev) => [...prev, ...batch].slice(-250));
  }, []);

  const appendLog = useCallback(
    (level: LogLevel, message: string) => {
      const trimmed = message.trim();
      if (!trimmed) return;
      // Suppress Emscripten teardown noise ("Aborted()", "Aborted(native code called abort())")
      if (/^Aborted\(.*\)$/i.test(trimmed) || trimmed === 'Aborted()' || /^Program terminated with exit/i.test(trimmed)) {
        return;
      }
      const entry: LogEntry = {
        id: logIdRef.current++,
        timestamp: nowTimestamp(),
        level,
        message: trimmed,
      };
      pendingLogsRef.current.push(entry);
      if (pendingLogsRef.current.length > 100) {
        pendingLogsRef.current = pendingLogsRef.current.slice(-100);
      }
      if (level === 'error' || level === 'success') {
        flushPendingLogs();
        return;
      }
      if (logFlushTimerRef.current === null) {
        logFlushTimerRef.current = window.setTimeout(flushPendingLogs, 200);
      }
    },
    [flushPendingLogs]
  );

  const clearLogs = useCallback(() => {
    pendingLogsRef.current = [];
    if (logFlushTimerRef.current !== null) {
      window.clearTimeout(logFlushTimerRef.current);
      logFlushTimerRef.current = null;
    }
    setLogs([]);
  }, []);

  const clearResult = useCallback(() => {
    if (outputUrlRef.current) {
      URL.revokeObjectURL(outputUrlRef.current);
      outputUrlRef.current = null;
    }
    setClipResult(null);
  }, []);

  const clearVirtualFs = useCallback(async () => {
    const cached = cachedSingleSourceRef.current;
    cachedSingleSourceRef.current = null;
    if (cached) {
      await cached.cleanup();
    }
    const ffmpeg = ffmpegRef.current;
    if (ffmpeg && ffmpeg.loaded) {
      try {
        await ffmpeg.terminate();
      } catch {
        // Ignore terminate error
      }
    }
    ffmpegRef.current = null;
    setIsCoreLoaded(false);
    appendLog('info', 'Cleared FFmpeg virtual filesystem and reset core state.');
  }, [appendLog]);

  const cancelActiveExport = useCallback(() => {
    const controller = activeAbortRef.current;
    if (!controller) return;
    setIsCanceling(true);
    setStatusMessage('Canceling export...');
    appendLog('info', 'Export cancellation requested...');
    controller.abort();
    const ffmpeg = ffmpegRef.current;
    if (ffmpeg) {
      try {
        ffmpeg.terminate();
      } catch {
        // Ignore terminate error
      }
      ffmpegRef.current = null;
      cachedSingleSourceRef.current = null;
      setIsCoreLoaded(false);
    }
  }, [appendLog]);

  useEffect(() => {
    return () => {
      if (logFlushTimerRef.current !== null) {
        window.clearTimeout(logFlushTimerRef.current);
      }
      if (outputUrlRef.current) {
        URL.revokeObjectURL(outputUrlRef.current);
      }
      if (ffmpegRef.current) {
        try {
          ffmpegRef.current.terminate();
        } catch {
          // Ignore termination errors on unmount
        }
      }
    };
  }, []);

  const ensureFfmpegLoaded = useCallback(async (): Promise<FFmpeg> => {
    if (ffmpegRef.current && ffmpegRef.current.loaded) {
      return ffmpegRef.current;
    }

    setIsLoadingCore(true);
    setProgress(0);
    setErrorMessage(null);
    setStatusMessage('Loading FFmpeg WebAssembly core...');
    appendLog('info', 'Initializing FFmpeg core...');

    const ffmpeg = ffmpegRef.current ?? new FFmpeg();
    ffmpegRef.current = ffmpeg;

    ffmpeg.on('log', ({ message }) => {
      appendLog('ffmpeg', message);
    });

    ffmpeg.on('progress', ({ progress: ratio, time }) => {
      const targetDur = clipDurationRef.current;
      let pct = 0;
      if (targetDur > 0 && time > 0) {
        pct = Math.round((time / 1_000_000 / targetDur) * 100);
      } else if (Number.isFinite(ratio)) {
        pct = Math.round(ratio * 100);
      }
      const bounded = Math.min(99, Math.max(0, pct));
      const now = performance.now();
      const prev = lastProgressFlushRef.current;
      if (now - prev.time < 150 && Math.abs(bounded - prev.pct) < 3 && bounded < 99) {
        return;
      }
      lastProgressFlushRef.current = { time: now, pct: bounded };
      setProgress(bounded);
      setStatusMessage(`Rendering ${activeFormatRef.current.toUpperCase()} clip (${bounded}%)...`);
    });

    try {
      const { coreURL, wasmURL } = await getSharedCoreUrls(appendLog);
      await ffmpeg.load({ coreURL, wasmURL });

      setIsCoreLoaded(true);
      setStatusMessage('FFmpeg core loaded');
      appendLog('success', 'FFmpeg WebAssembly core ready.');
      return ffmpeg;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to load FFmpeg WebAssembly core.';
      setErrorMessage(message);
      setStatusMessage('Failed to load FFmpeg core');
      appendLog('error', message);
      throw err;
    } finally {
      setIsLoadingCore(false);
    }
  }, [appendLog]);

  const cancelAudioExtraction = useCallback(() => {
    const active = audioExtractAbortRef.current;
    if (!active) return;
    active.reason = 'cancel';
    active.controller.abort();
    if (active.worker) {
      try {
        active.worker.terminate();
      } catch {
        // Ignore terminate error
      }
    }
    setIsTranscribingAudio(false);
    appendLog('info', 'Audio extraction canceled by user.');
  }, [appendLog]);

  const extractClipAudioWav = useCallback(
    async (file: File, startSeconds: number, endSeconds: number): Promise<Blob> => {
      const sourceId = buildSourceId(file);
      const cached = await getCachedAudioChunk(sourceId, startSeconds, endSeconds);
      if (cached) {
        appendLog(
          'info',
          `[cache] Reused cached audio (${startSeconds.toFixed(1)}s–${endSeconds.toFixed(1)}s, ${formatBytes(cached.size)}) — skipped FFmpeg extraction.`
        );
        return cached;
      }

      // Abort any previous extraction cleanly
      if (audioExtractAbortRef.current) {
        audioExtractAbortRef.current.reason = 'cancel';
        audioExtractAbortRef.current.controller.abort();
        try {
          audioExtractAbortRef.current.worker?.terminate();
        } catch {
          // Ignore terminate error
        }
      }

      const dur = Math.max(0.5, endSeconds - startSeconds);
      const stamp = `${Date.now()}_${Math.floor(Math.random() * 1000)}`;
      const worker = new FFmpeg();
      const controller = new AbortController();
      const extractState: {
        controller: AbortController;
        worker: FFmpeg | null;
        reason: 'cancel' | 'timeout' | null;
      } = { controller, worker, reason: null };
      audioExtractAbortRef.current = extractState;
      let prepared: PreparedSource | null = null;
      let terminated = false;

      const timeoutMs = Math.max(45000, Math.min(120000, Math.ceil(dur * 1500) + 20000));
      const timer = window.setTimeout(() => {
        extractState.reason = 'timeout';
        controller.abort();
        terminated = true;
        try {
          worker.terminate();
        } catch {
          // Ignore terminate error
        }
      }, timeoutMs);

      const safeTerminate = () => {
        if (terminated) return;
        terminated = true;
        try {
          worker.terminate();
        } catch {
          // Ignore terminate error
        }
      };

      const encodeCompressedRange = async (
        inputPath: string,
        rangeStart: number,
        rangeDur: number,
        outTag: string
      ): Promise<Blob> => {
        const profiles: Array<{
          label: string;
          ext: string;
          mime: string;
          codecArgs: string[];
        }> = [
          {
            label: 'MP3 32k mono 16kHz',
            ext: 'mp3',
            mime: 'audio/mp3',
            codecArgs: ['-c:a', 'libmp3lame', '-b:a', '32k', '-ac', '1', '-ar', '16000'],
          },
          {
            label: 'Opus 24k mono 16kHz',
            ext: 'ogg',
            mime: 'audio/ogg',
            codecArgs: ['-c:a', 'libopus', '-b:a', '24k', '-application', 'voip', '-ac', '1', '-ar', '16000'],
          },
          {
            label: 'AAC 32k mono 16kHz',
            ext: 'm4a',
            mime: 'audio/mp4',
            codecArgs: ['-c:a', 'aac', '-b:a', '32k', '-ac', '1', '-ar', '16000'],
          },
        ];

        let lastExitCode = -1;
        for (const profile of profiles) {
          if (controller.signal.aborted) {
            throw new DOMException('Audio extraction aborted', 'AbortError');
          }
          const candidatePath = `audio_${outTag}.${profile.ext}`;
          try {
            const exitCode = await worker.exec(
              [
                '-ss',
                rangeStart.toFixed(3),
                '-i',
                inputPath,
                '-t',
                rangeDur.toFixed(3),
                '-vn',
                ...profile.codecArgs,
                candidatePath,
              ],
              undefined,
              { signal: controller.signal }
            );
            lastExitCode = exitCode;
            if (controller.signal.aborted) {
              throw new DOMException('Audio extraction aborted', 'AbortError');
            }
            if (exitCode !== 0) {
              appendLog('info', `Codec ${profile.label} unavailable (code ${exitCode}), trying backup...`);
              continue;
            }
            const data = await worker.readFile(candidatePath);
            if (typeof data === 'string' || data.byteLength === 0) {
              continue;
            }
            appendLog(
              'info',
              `Compressed audio chunk (${rangeStart.toFixed(1)}s–${(rangeStart + rangeDur).toFixed(1)}s) using ${profile.label}: ${formatBytes(data.byteLength)}`
            );
            return new Blob([new Uint8Array(data)], { type: profile.mime });
          } finally {
            if (!terminated) {
              await safeDeleteFile(worker, candidatePath);
            }
          }
        }

        throw new Error(
          `Could not extract compressed audio track (FFmpeg code ${lastExitCode}). Ensure the video contains audio.`
        );
      };

      setIsTranscribingAudio(true);
      const cachedFullAudio = await getCachedFullAudio(sourceId);
      appendLog(
        'info',
        cachedFullAudio
          ? `Slicing cached compressed audio (${startSeconds.toFixed(1)}s–${endSeconds.toFixed(1)}s)...`
          : `Extracting compressed audio (${startSeconds.toFixed(1)}s–${endSeconds.toFixed(1)}s) for transcription...`
      );

      let fullAudioPath: string | null = null;
      try {
        const { coreURL, wasmURL } = await getSharedCoreUrls(appendLog);
        if (controller.signal.aborted) {
          throw new Error(
            extractState.reason === 'timeout'
              ? `Audio extraction timed out after ${Math.round(timeoutMs / 1000)}s. Try a shorter clip or add captions manually.`
              : 'Audio extraction canceled.'
          );
        }
        await worker.load({ coreURL, wasmURL });
        if (controller.signal.aborted) {
          throw new Error(
            extractState.reason === 'timeout'
              ? `Audio extraction timed out after ${Math.round(timeoutMs / 1000)}s. Try a shorter clip or add captions manually.`
              : 'Audio extraction canceled.'
          );
        }

        let blob: Blob | null = null;
        if (cachedFullAudio) {
          const ext = cachedFullAudio.type.includes('ogg')
            ? 'ogg'
            : cachedFullAudio.type.includes('mp4') || cachedFullAudio.type.includes('m4a')
              ? 'm4a'
              : 'mp3';
          fullAudioPath = `full_cached_${stamp}.${ext}`;
          const outPath = `slice_${stamp}.${ext}`;
          await worker.writeFile(fullAudioPath, new Uint8Array(await cachedFullAudio.arrayBuffer()));
          try {
            const copyCode = await worker.exec(
              [
                '-ss',
                startSeconds.toFixed(3),
                '-i',
                fullAudioPath,
                '-t',
                dur.toFixed(3),
                '-c',
                'copy',
                outPath,
              ],
              undefined,
              { signal: controller.signal }
            );
            if (copyCode === 0) {
              const data = await worker.readFile(outPath);
              if (typeof data !== 'string' && data.byteLength > 0) {
                blob = new Blob([new Uint8Array(data)], {
                  type: cachedFullAudio.type || 'audio/mp3',
                });
              }
            }
          } finally {
            if (!terminated) {
              await safeDeleteFile(worker, outPath);
            }
          }
          if (!blob) {
            blob = await encodeCompressedRange(fullAudioPath, startSeconds, dur, stamp);
          }
        } else {
          prepared = await prepareSourceInput(worker, file, `aud_${stamp}`, appendLog);
          blob = await encodeCompressedRange(prepared.inputPath, startSeconds, dur, stamp);
        }

        void setCachedAudioChunk(sourceId, startSeconds, endSeconds, blob);
        return blob;
      } catch (err) {
        if (extractState.reason === 'timeout') {
          const msg = `[stage: extract] Audio extraction timed out after ${Math.round(timeoutMs / 1000)}s. Try a shorter clip or add caption lines manually.`;
          appendLog('error', msg);
          throw new Error(msg);
        }
        if (
          extractState.reason === 'cancel' ||
          (err instanceof DOMException && err.name === 'AbortError')
        ) {
          throw new Error('[stage: extract] Audio extraction canceled.');
        }
        const raw = err instanceof Error ? err.message : String(err);
        throw new Error(raw.startsWith('[stage:') ? raw : `[stage: extract] ${raw}`);
      } finally {
        window.clearTimeout(timer);
        if (audioExtractAbortRef.current === extractState) {
          audioExtractAbortRef.current = null;
        }
        setIsTranscribingAudio(false);
        if (!terminated && fullAudioPath) {
          await safeDeleteFile(worker, fullAudioPath);
        }
        if (!terminated && prepared) {
          try {
            await prepared.cleanup();
          } catch {
            // Ignore cleanup failure
          }
        }
        safeTerminate();
      }
    },
    [appendLog]
  );

  const extractClipAudioChunks = useCallback(
    async (
      file: File,
      ranges: Array<{ startSec: number; endSec: number }>,
      options?: {
        onChunkExtracted?: (index: number, total: number, blob: Blob) => void;
      }
    ): Promise<Blob[]> => {
      if (ranges.length === 0) return [];
      const sourceId = buildSourceId(file);

      // Fast path: check cache for every range before touching FFmpeg Wasm.
      const cachedBlobs: Array<Blob | null> = await Promise.all(
        ranges.map((r) => getCachedAudioChunk(sourceId, r.startSec, r.endSec))
      );
      const missingIndices: number[] = [];
      for (let i = 0; i < ranges.length; i++) {
        if (!cachedBlobs[i]) {
          missingIndices.push(i);
        } else {
          options?.onChunkExtracted?.(i, ranges.length, cachedBlobs[i] as Blob);
        }
      }

      if (missingIndices.length === 0) {
        appendLog(
          'info',
          `[cache] Reused all ${ranges.length}/${ranges.length} cached audio chunk(s) — skipped FFmpeg extraction.`
        );
        return cachedBlobs as Blob[];
      }

      if (ranges.length === 1) {
        const single = await extractClipAudioWav(file, ranges[0].startSec, ranges[0].endSec);
        options?.onChunkExtracted?.(0, 1, single);
        return [single];
      }

      if (missingIndices.length === 1) {
        const onlyIdx = missingIndices[0];
        const r = ranges[onlyIdx];
        const single = await extractClipAudioWav(file, r.startSec, r.endSec);
        cachedBlobs[onlyIdx] = single;
        options?.onChunkExtracted?.(onlyIdx, ranges.length, single);
        return cachedBlobs as Blob[];
      }

      if (audioExtractAbortRef.current) {
        audioExtractAbortRef.current.reason = 'cancel';
        audioExtractAbortRef.current.controller.abort();
        try {
          audioExtractAbortRef.current.worker?.terminate();
        } catch {
          // Ignore terminate error
        }
      }

      const totalDur = ranges.reduce((sum, r) => sum + Math.max(0.5, r.endSec - r.startSec), 0);
      const stamp = `${Date.now()}_${Math.floor(Math.random() * 1000)}`;
      const worker = new FFmpeg();
      const controller = new AbortController();
      const extractState: {
        controller: AbortController;
        worker: FFmpeg | null;
        reason: 'cancel' | 'timeout' | null;
      } = { controller, worker, reason: null };
      audioExtractAbortRef.current = extractState;
      let prepared: PreparedSource | null = null;
      let terminated = false;

      const timeoutMs = Math.max(60000, Math.min(240000, Math.ceil(totalDur * 1500) + 30000));
      const timer = window.setTimeout(() => {
        extractState.reason = 'timeout';
        controller.abort();
        terminated = true;
        try {
          worker.terminate();
        } catch {
          // Ignore terminate error
        }
      }, timeoutMs);

      const safeTerminate = () => {
        if (terminated) return;
        terminated = true;
        try {
          worker.terminate();
        } catch {
          // Ignore terminate error
        }
      };

      const profiles: Array<{
        label: string;
        ext: string;
        mime: string;
        codecArgs: string[];
      }> = [
        {
          label: 'MP3 32k mono 16kHz',
          ext: 'mp3',
          mime: 'audio/mp3',
          codecArgs: ['-c:a', 'libmp3lame', '-b:a', '32k', '-ac', '1', '-ar', '16000'],
        },
        {
          label: 'Opus 24k mono 16kHz',
          ext: 'ogg',
          mime: 'audio/ogg',
          codecArgs: ['-c:a', 'libopus', '-b:a', '24k', '-application', 'voip', '-ac', '1', '-ar', '16000'],
        },
        {
          label: 'AAC 32k mono 16kHz',
          ext: 'm4a',
          mime: 'audio/mp4',
          codecArgs: ['-c:a', 'aac', '-b:a', '32k', '-ac', '1', '-ar', '16000'],
        },
      ];

      setIsTranscribingAudio(true);
      appendLog(
        'info',
        missingIndices.length === ranges.length
          ? `Extracting ${ranges.length} compressed audio chunk(s) (mono 16kHz, 24–32 kbps)...`
          : `Extracting ${missingIndices.length} uncached of ${ranges.length} audio chunk(s) (reusing ${ranges.length - missingIndices.length} cached)...`
      );

      try {
        const { coreURL, wasmURL } = await getSharedCoreUrls(appendLog);
        if (controller.signal.aborted) {
          throw new DOMException('Audio extraction aborted', 'AbortError');
        }
        await worker.load({ coreURL, wasmURL });
        if (controller.signal.aborted) {
          throw new DOMException('Audio extraction aborted', 'AbortError');
        }
        prepared = await prepareSourceInput(worker, file, `audc_${stamp}`, appendLog);

        let preferredProfileIdx = 0;
        const blobs: Array<Blob | null> = [...cachedBlobs];

        for (let m = 0; m < missingIndices.length; m++) {
          const i = missingIndices[m];
          if (controller.signal.aborted) {
            throw new DOMException('Audio extraction aborted', 'AbortError');
          }
          const r = ranges[i];
          const dur = Math.max(0.5, r.endSec - r.startSec);
          let chunkBlob: Blob | null = null;
          let lastExit = -1;

          for (let pIdx = preferredProfileIdx; pIdx < profiles.length; pIdx++) {
            const profile = profiles[pIdx];
            const outPath = `audio_${stamp}_${i}.${profile.ext}`;
            try {
              const code = await worker.exec(
                [
                  '-ss',
                  r.startSec.toFixed(3),
                  '-i',
                  prepared.inputPath,
                  '-t',
                  dur.toFixed(3),
                  '-vn',
                  ...profile.codecArgs,
                  outPath,
                ],
                undefined,
                { signal: controller.signal }
              );
              lastExit = code;
              if (controller.signal.aborted) {
                throw new DOMException('Audio extraction aborted', 'AbortError');
              }
              if (code !== 0) continue;
              const data = await worker.readFile(outPath);
              if (typeof data === 'string' || data.byteLength === 0) continue;
              preferredProfileIdx = pIdx;
              chunkBlob = new Blob([new Uint8Array(data)], { type: profile.mime });
              appendLog(
                'info',
                `Extracted audio chunk ${i + 1}/${ranges.length} (${r.startSec.toFixed(1)}s–${r.endSec.toFixed(1)}s, ${profile.label}): ${formatBytes(data.byteLength)}`
              );
              break;
            } finally {
              if (!terminated) {
                await safeDeleteFile(worker, outPath);
              }
            }
          }

          if (!chunkBlob) {
            throw new Error(
              `Could not extract audio chunk ${i + 1}/${ranges.length} (FFmpeg code ${lastExit}).`
            );
          }

          void setCachedAudioChunk(sourceId, r.startSec, r.endSec, chunkBlob);
          blobs[i] = chunkBlob;
          options?.onChunkExtracted?.(i, ranges.length, chunkBlob);
        }

        return blobs as Blob[];
      } catch (err) {
        if (extractState.reason === 'timeout') {
          const msg = `[stage: extract] Chunked audio extraction timed out after ${Math.round(timeoutMs / 1000)}s.`;
          appendLog('error', msg);
          throw new Error(msg);
        }
        if (
          extractState.reason === 'cancel' ||
          (err instanceof DOMException && err.name === 'AbortError')
        ) {
          throw new Error('[stage: extract] Audio extraction canceled.');
        }
        const raw = err instanceof Error ? err.message : String(err);
        throw new Error(raw.startsWith('[stage:') ? raw : `[stage: extract] ${raw}`);
      } finally {
        window.clearTimeout(timer);
        if (audioExtractAbortRef.current === extractState) {
          audioExtractAbortRef.current = null;
        }
        setIsTranscribingAudio(false);
        if (!terminated && prepared) {
          try {
            await prepared.cleanup();
          } catch {
            // Ignore cleanup failure
          }
        }
        safeTerminate();
      }
    },
    [appendLog, extractClipAudioWav]
  );

  const extractAudioBatchSinglePass = useCallback(
    async (
      file: File,
      ranges: Array<{ startSec: number; endSec: number }>,
      options?: {
        onStageChange?: (label: string) => void;
        onChunkExtracted?: (index: number, total: number, blob: Blob) => void;
      }
    ): Promise<Blob[]> => {
      if (ranges.length === 0) return [];
      const sourceId = buildSourceId(file);

      // 1. Reuse any already-cached range chunks before touching FFmpeg.
      const blobs: Array<Blob | null> = await Promise.all(
        ranges.map((r) => getCachedAudioChunk(sourceId, r.startSec, r.endSec))
      );
      const missingIndices: number[] = [];
      for (let i = 0; i < ranges.length; i++) {
        if (!blobs[i]) {
          missingIndices.push(i);
        } else {
          options?.onChunkExtracted?.(i, ranges.length, blobs[i] as Blob);
        }
      }

      if (missingIndices.length === 0) {
        appendLog(
          'info',
          `[cache] Reused all ${ranges.length}/${ranges.length} cached audio chunk(s) — skipped FFmpeg extraction.`
        );
        return blobs as Blob[];
      }

      if (missingIndices.length === 1 && !(await getCachedFullAudio(sourceId))) {
        const onlyIdx = missingIndices[0];
        const r = ranges[onlyIdx];
        options?.onStageChange?.('Extracting compressed audio...');
        const single = await extractClipAudioWav(file, r.startSec, r.endSec);
        blobs[onlyIdx] = single;
        options?.onChunkExtracted?.(onlyIdx, ranges.length, single);
        return blobs as Blob[];
      }

      if (audioExtractAbortRef.current) {
        audioExtractAbortRef.current.reason = 'cancel';
        audioExtractAbortRef.current.controller.abort();
        try {
          audioExtractAbortRef.current.worker?.terminate();
        } catch {
          // Ignore terminate error
        }
      }

      const cachedFull = await getCachedFullAudio(sourceId);
      const stamp = `${Date.now()}_${Math.floor(Math.random() * 1000)}`;
      const worker = new FFmpeg();
      const controller = new AbortController();
      const extractState: {
        controller: AbortController;
        worker: FFmpeg | null;
        reason: 'cancel' | 'timeout' | null;
      } = { controller, worker, reason: null };
      audioExtractAbortRef.current = extractState;
      let prepared: PreparedSource | null = null;
      let fullAudioPath: string | null = null;
      let terminated = false;

      const maxEnd = ranges.reduce((m, r) => Math.max(m, r.endSec), 10);
      const timeoutMs = Math.max(90000, Math.min(300000, Math.ceil(maxEnd * 600) + 45000));
      const timer = window.setTimeout(() => {
        extractState.reason = 'timeout';
        controller.abort();
        terminated = true;
        try {
          worker.terminate();
        } catch {
          // Ignore terminate error
        }
      }, timeoutMs);

      const safeTerminate = () => {
        if (terminated) return;
        terminated = true;
        try {
          worker.terminate();
        } catch {
          // Ignore terminate error
        }
      };

      const profiles: Array<{
        label: string;
        ext: string;
        mime: string;
        codecArgs: string[];
      }> = [
        {
          label: 'MP3 32k mono 16kHz',
          ext: 'mp3',
          mime: 'audio/mp3',
          codecArgs: ['-c:a', 'libmp3lame', '-b:a', '32k', '-ac', '1', '-ar', '16000'],
        },
        {
          label: 'Opus 24k mono 16kHz',
          ext: 'ogg',
          mime: 'audio/ogg',
          codecArgs: ['-c:a', 'libopus', '-b:a', '24k', '-application', 'voip', '-ac', '1', '-ar', '16000'],
        },
        {
          label: 'AAC 32k mono 16kHz',
          ext: 'm4a',
          mime: 'audio/mp4',
          codecArgs: ['-c:a', 'aac', '-b:a', '32k', '-ac', '1', '-ar', '16000'],
        },
      ];

      setIsTranscribingAudio(true);

      try {
        const { coreURL, wasmURL } = await getSharedCoreUrls(appendLog);
        if (controller.signal.aborted) {
          throw new DOMException('Audio extraction aborted', 'AbortError');
        }
        await worker.load({ coreURL, wasmURL });
        if (controller.signal.aborted) {
          throw new DOMException('Audio extraction aborted', 'AbortError');
        }

        let activeProfile = profiles[0];
        if (cachedFull) {
          const ext = cachedFull.type.includes('ogg')
            ? 'ogg'
            : cachedFull.type.includes('mp4') || cachedFull.type.includes('m4a')
              ? 'm4a'
              : 'mp3';
          activeProfile = profiles.find((p) => p.ext === ext) ?? profiles[0];
          fullAudioPath = `full_audio_${stamp}.${ext}`;
          options?.onStageChange?.(
            `Slicing ${missingIndices.length} chunk(s) from cached source audio...`
          );
          appendLog(
            'info',
            `[cache] Reusing cached full source audio (${formatBytes(cachedFull.size)}) to slice ${missingIndices.length} chunk(s).`
          );
          await worker.writeFile(fullAudioPath, new Uint8Array(await cachedFull.arrayBuffer()));
        } else {
          options?.onStageChange?.('Extracting main video audio once (mono 16kHz)...');
          appendLog(
            'info',
            `Single-pass audio extraction for ${missingIndices.length} uncached chunk(s) (reusing ${ranges.length - missingIndices.length} cached)...`
          );
          prepared = await prepareSourceInput(worker, file, `audfull_${stamp}`, appendLog);

          let extractedFull = false;
          let lastExit = -1;
          for (const profile of profiles) {
            if (controller.signal.aborted) {
              throw new DOMException('Audio extraction aborted', 'AbortError');
            }
            const candidatePath = `full_audio_${stamp}.${profile.ext}`;
            const code = await worker.exec(
              ['-i', prepared.inputPath, '-vn', ...profile.codecArgs, candidatePath],
              undefined,
              { signal: controller.signal }
            );
            lastExit = code;
            if (controller.signal.aborted) {
              throw new DOMException('Audio extraction aborted', 'AbortError');
            }
            if (code !== 0) {
              if (!terminated) await safeDeleteFile(worker, candidatePath);
              continue;
            }
            const data = await worker.readFile(candidatePath);
            if (typeof data === 'string' || data.byteLength === 0) {
              if (!terminated) await safeDeleteFile(worker, candidatePath);
              continue;
            }
            activeProfile = profile;
            fullAudioPath = candidatePath;
            const fullBlob = new Blob([new Uint8Array(data)], { type: profile.mime });
            void setCachedFullAudio(sourceId, fullBlob);
            appendLog(
              'info',
              `Extracted full source audio once (${profile.label}): ${formatBytes(data.byteLength)}`
            );
            extractedFull = true;
            break;
          }

          if (!extractedFull || !fullAudioPath) {
            throw new Error(
              `Could not extract source audio track (FFmpeg code ${lastExit}). Ensure the video contains audio.`
            );
          }

          // Release the large source video mount before slicing chunks.
          try {
            await prepared.cleanup();
          } catch {
            // Ignore cleanup failure
          }
          prepared = null;
        }

        // 2. Fast -c copy slice for every missing range directly from fullAudioPath.
        for (let m = 0; m < missingIndices.length; m++) {
          if (controller.signal.aborted) {
            throw new DOMException('Audio extraction aborted', 'AbortError');
          }
          const i = missingIndices[m];
          const r = ranges[i];
          const dur = Math.max(0.5, r.endSec - r.startSec);
          const outPath = `slice_${stamp}_${i}.${activeProfile.ext}`;
          options?.onStageChange?.(
            `Slicing audio chunk ${m + 1}/${missingIndices.length}...`
          );

          let chunkBlob: Blob | null = null;
          try {
            const copyCode = await worker.exec(
              [
                '-ss',
                r.startSec.toFixed(3),
                '-i',
                fullAudioPath,
                '-t',
                dur.toFixed(3),
                '-c',
                'copy',
                outPath,
              ],
              undefined,
              { signal: controller.signal }
            );
            if (copyCode === 0) {
              const data = await worker.readFile(outPath);
              if (typeof data !== 'string' && data.byteLength > 0) {
                chunkBlob = new Blob([new Uint8Array(data)], { type: activeProfile.mime });
              }
            }

            if (!chunkBlob) {
              await safeDeleteFile(worker, outPath);
              const reencCode = await worker.exec(
                [
                  '-ss',
                  r.startSec.toFixed(3),
                  '-i',
                  fullAudioPath,
                  '-t',
                  dur.toFixed(3),
                  '-vn',
                  ...activeProfile.codecArgs,
                  outPath,
                ],
                undefined,
                { signal: controller.signal }
              );
              if (reencCode === 0) {
                const data = await worker.readFile(outPath);
                if (typeof data !== 'string' && data.byteLength > 0) {
                  chunkBlob = new Blob([new Uint8Array(data)], { type: activeProfile.mime });
                }
              }
            }
          } finally {
            if (!terminated) {
              await safeDeleteFile(worker, outPath);
            }
          }

          if (!chunkBlob) {
            throw new Error(`Could not slice audio chunk ${i + 1}/${ranges.length}.`);
          }

          void setCachedAudioChunk(sourceId, r.startSec, r.endSec, chunkBlob);
          blobs[i] = chunkBlob;
          options?.onChunkExtracted?.(i, ranges.length, chunkBlob);
        }

        return blobs as Blob[];
      } catch (err) {
        if (extractState.reason === 'timeout') {
          const msg = `[stage: extract] Single-pass audio extraction timed out after ${Math.round(timeoutMs / 1000)}s.`;
          appendLog('error', msg);
          throw new Error(msg);
        }
        if (
          extractState.reason === 'cancel' ||
          (err instanceof DOMException && err.name === 'AbortError')
        ) {
          throw new Error('[stage: extract] Audio extraction canceled.');
        }
        const raw = err instanceof Error ? err.message : String(err);
        throw new Error(raw.startsWith('[stage:') ? raw : `[stage: extract] ${raw}`);
      } finally {
        window.clearTimeout(timer);
        if (audioExtractAbortRef.current === extractState) {
          audioExtractAbortRef.current = null;
        }
        setIsTranscribingAudio(false);
        if (!terminated && fullAudioPath) {
          await safeDeleteFile(worker, fullAudioPath);
        }
        if (!terminated && prepared) {
          try {
            await prepared.cleanup();
          } catch {
            // Ignore cleanup failure
          }
        }
        safeTerminate();
      }
    },
    [appendLog, extractClipAudioWav]
  );

  const normalizeSequenceItem = useCallback(
    async (
      ffmpeg: FFmpeg,
      item: SequenceItem,
      slotsById: Record<VideoSlotId, VideoSlotState>,
      settings: ExportSettings,
      mountedSources: Map<VideoSlotId, PreparedSource>,
      tempFilesToClean: string[],
      stamp: string,
      idx: number,
      onLog?: (level: LogLevel, msg: string) => void,
      signal?: AbortSignal
    ): Promise<CachedNormalizedSegment> => {
      const mainSlot = slotsById['slot-1'];
      const { width: targetW, height: targetH } = resolveCanvasDimensions(
        settings,
        mainSlot?.width || 1280,
        mainSlot?.height || 720
      );

      const slotFile = item.kind === 'video' ? item.file ?? slotsById[item.slotId]?.file ?? null : null;
      const stripBars =
        item.kind === 'video' &&
        !item.file &&
        item.slotId === 'slot-1' &&
        Boolean(settings.stripSourceBars && settings.sourceCropRect);
      const cacheKey = buildItemCacheKey(item, slotFile, targetW, targetH, stripBars);

      const existing = normalizedCacheRef.current.get(cacheKey);
      if (existing) {
        onLog?.('info', `[normalize] Cache hit for "${item.label}" — skipping re-encode.`);
        return existing;
      }

      const outName = `norm_${stamp}_${idx}.mp4`;
      tempFilesToClean.push(outName);

      if (item.kind === 'image') {
        const imgExt = getFileExtension(item.file.name || 'image.png');
        const imgPath = `img_${stamp}_${idx}.${imgExt}`;
        tempFilesToClean.push(imgPath);
        const imgBytes = await fetchFile(item.file);
        await ffmpeg.writeFile(imgPath, imgBytes);

        const args = buildNormalizedImageArgs(
          imgPath,
          outName,
          item.durationSec,
          targetW,
          targetH,
          item.fitMode
        );
        onLog?.(
          'info',
          `[normalize] Image cutaway "${item.label}" (${item.durationSec.toFixed(1)}s, 30fps, silent 48kHz stereo AAC)...`
        );
        const code = await execWithStageGuard(ffmpeg, args, {
          stage: 'normalize',
          timeoutMs: stageTimeoutMsForDuration(item.durationSec, 90_000),
          signal,
          label: item.label,
        });
        if (code !== 0) {
          throw new Error(
            `[stage: normalize] Image cutaway "${item.label}" failed (FFmpeg code ${code}).`
          );
        }

        const data = await ffmpeg.readFile(outName);
        if (typeof data === 'string') {
          throw new Error('[stage: normalize] Unexpected string output normalizing image cutaway.');
        }
        const blob = new Blob([new Uint8Array(data)], { type: 'video/mp4' });
        await safeDeleteFile(ffmpeg, outName);
        await safeDeleteFile(ffmpeg, imgPath);
        storeNormalizedInCache(cacheKey, blob, item.durationSec);
        return { key: cacheKey, blob, byteSize: blob.size, duration: item.durationSec };
      }

      const sourceFile = item.file ?? slotsById[item.slotId]?.file ?? null;
      if (!sourceFile) {
        throw new Error(`[stage: normalize] Source video missing for "${item.label}".`);
      }
      const mountKey = (item.file ? item.id : item.slotId) as VideoSlotId;

      let prepared = mountedSources.get(mountKey);
      if (!prepared || prepared.file !== sourceFile) {
        prepared = await prepareSourceInput(
          ffmpeg,
          sourceFile,
          `${stamp}_${item.file ? `ins_${idx}` : item.slotId}`,
          onLog
        );
        mountedSources.set(mountKey, prepared);
      }

      const clipDur = Math.max(0.2, item.endSec - item.startSec);
      const cropRect = stripBars ? settings.sourceCropRect ?? null : null;

      onLog?.(
        'info',
        `[normalize] "${item.label}" (${targetW}×${targetH}, 30fps CFR, yuv420p, 48kHz stereo AAC)...`
      );
      let exitCode = await execWithStageGuard(
        ffmpeg,
        buildNormalizedVideoArgs(
          prepared.inputPath,
          outName,
          item.startSec,
          clipDur,
          targetW,
          targetH,
          item.mode,
          item.focusX,
          item.topFocusX ?? 25,
          item.bottomFocusX ?? 75,
          cropRect,
          false,
          item.offsetY ?? settings.offsetY ?? 0
        ),
        {
          stage: 'normalize',
          timeoutMs: stageTimeoutMsForDuration(clipDur),
          signal,
          label: item.label,
        }
      );

      // Retry with silent stereo audio track if source clip lacks an audio stream
      if (exitCode !== 0 && !signal?.aborted) {
        onLog?.('info', `[normalize] Retrying "${item.label}" with silent 48kHz stereo audio track...`);
        await safeDeleteFile(ffmpeg, outName);
        exitCode = await execWithStageGuard(
          ffmpeg,
          buildNormalizedVideoArgs(
            prepared.inputPath,
            outName,
            item.startSec,
            clipDur,
            targetW,
            targetH,
            item.mode,
            item.focusX,
            item.topFocusX ?? 25,
            item.bottomFocusX ?? 75,
            cropRect,
            true,
            item.offsetY ?? settings.offsetY ?? 0
          ),
          {
            stage: 'normalize',
            timeoutMs: stageTimeoutMsForDuration(clipDur),
            signal,
            label: item.label,
          }
        );
      }

      if (exitCode !== 0) {
        throw new Error(
          `[stage: normalize] Video segment "${item.label}" failed (FFmpeg code ${exitCode}).`
        );
      }

      const data = await ffmpeg.readFile(outName);
      if (typeof data === 'string') {
        throw new Error('[stage: normalize] Unexpected string output normalizing video segment.');
      }
      const blob = new Blob([new Uint8Array(data)], { type: 'video/mp4' });
      await safeDeleteFile(ffmpeg, outName);
      storeNormalizedInCache(cacheKey, blob, clipDur);
      return { key: cacheKey, blob, byteSize: blob.size, duration: clipDur };
    },
    [storeNormalizedInCache]
  );

  const executeSequenceMerge = useCallback(
    async (
      ffmpeg: FFmpeg,
      items: SequenceItem[],
      slotsById: Record<VideoSlotId, VideoSlotState>,
      settings: ExportSettings,
      duckUnderlyingAudio: boolean,
      captions: CaptionLine[],
      burnCaptions: boolean,
      titleLabel: string,
      onProgressPct?: (pct: number) => void,
      onLog?: (level: LogLevel, msg: string) => void,
      captionStyle?: CaptionStyleSettings,
      signal?: AbortSignal
    ): Promise<ClipResult> => {
      if (items.length === 0) {
        throw new Error('Sequence has no items to export.');
      }

      const stamp = `${Date.now()}_${Math.floor(Math.random() * 1000)}`;
      const mountedSources = new Map<VideoSlotId, PreparedSource>();
      const tempFilesToClean: string[] = [];

      const mainSlot = slotsById['slot-1'];
      const srcW = mainSlot?.width || 1280;
      const srcH = mainSlot?.height || 720;
      const { width: targetW, height: targetH } = resolveCanvasDimensions(settings, srcW, srcH);
      const hasCaptions = Boolean(burnCaptions && captions.some((c) => c.text.trim().length > 0));
      const activeSegOffsetY = settings.framingSegments[0]?.offsetY ?? settings.offsetY ?? 0;

      try {
        // FAST SINGLE-PASS PATH: Only a single main clip segment (no cutaways / no pair merge)
        const onlyMainVideoItem =
          items.length === 1 &&
          items[0].kind === 'video' &&
          items[0].slotId === 'slot-1' &&
          !items[0].file
            ? items[0]
            : null;

        let workingVideo: string;
        let totalDuration: number;

        if (onlyMainVideoItem && mainSlot?.file) {
          const clipStart = onlyMainVideoItem.startSec;
          const clipDur = Math.max(0.2, onlyMainVideoItem.endSec - onlyMainVideoItem.startSec);
          totalDuration = clipDur;

          const prepared = await prepareSourceInput(
            ffmpeg,
            mainSlot.file,
            `${stamp}_main`,
            onLog
          );
          mountedSources.set('slot-1', prepared);
          onProgressPct?.(15);

          let assInfo: { assPath: string; fontsDir: string } | null = null;
          let captionConcatPath: string | null = null;
          let captionOverlayY = 0;
          if (hasCaptions) {
            assInfo = await prepareAssCaptionBurnIn(
              ffmpeg,
              captions,
              clipDur,
              targetW,
              targetH,
              tempFilesToClean,
              stamp,
              onLog,
              { captionStyle, safeZone: settings.safeZonePreset, signal }
            );
            if (!assInfo) {
              const capOverlay = await prepareCaptionConcatOverlay(
                ffmpeg,
                captions,
                clipDur,
                targetW,
                targetH,
                tempFilesToClean,
                stamp,
                onLog,
                {
                  captionStyle,
                  sourceWidth: srcW,
                  sourceHeight: srcH,
                  offsetY: activeSegOffsetY,
                  signal,
                }
              );
              captionConcatPath = capOverlay?.listPath ?? null;
              captionOverlayY = capOverlay?.overlayY ?? 0;
            }
          }
          onProgressPct?.(28);

          const singleOut = `singlepass_${stamp}.mp4`;
          tempFilesToClean.push(singleOut);
          const singleSettings: ExportSettings = { ...settings, format: 'mp4' };
          let args = buildSinglePassClipArgs({
            inputName: prepared.inputPath,
            outputName: singleOut,
            startSeconds: clipStart,
            durationSeconds: clipDur,
            settings: singleSettings,
            targetW,
            targetH,
            skipFraming: false,
            captionConcatPath,
            captionOverlayY,
            captionAssPath: assInfo?.assPath ?? null,
            captionFontsDir: assInfo?.fontsDir ?? null,
          });
          onLog?.(
            'info',
            `Single-pass render (framing${
              assInfo ? ' + ASS captions' : captionConcatPath ? ' + PNG captions' : ''
            }, ${targetW}×${targetH}, 30fps CFR, 48kHz stereo AAC)...`
          );
          let exitCode = await execWithStageGuard(ffmpeg, args, {
            stage: assInfo || captionConcatPath ? 'overlay' : 'mux',
            timeoutMs: stageTimeoutMsForDuration(clipDur),
            signal,
            label: titleLabel,
          });
          if (exitCode !== 0 && assInfo && !signal?.aborted) {
            onLog?.('info', '[libass] ASS burn-in returned non-zero; retrying with compact PNG caption band...');
            await safeDeleteFile(ffmpeg, singleOut);
            const capOverlay = await prepareCaptionConcatOverlay(
              ffmpeg,
              captions,
              clipDur,
              targetW,
              targetH,
              tempFilesToClean,
              `${stamp}_fb`,
              onLog,
              {
                captionStyle,
                sourceWidth: srcW,
                sourceHeight: srcH,
                offsetY: activeSegOffsetY,
                signal,
              }
            );
            captionConcatPath = capOverlay?.listPath ?? null;
            captionOverlayY = capOverlay?.overlayY ?? 0;
            args = buildSinglePassClipArgs({
              inputName: prepared.inputPath,
              outputName: singleOut,
              startSeconds: clipStart,
              durationSeconds: clipDur,
              settings: singleSettings,
              targetW,
              targetH,
              skipFraming: false,
              captionConcatPath,
              captionOverlayY,
            });
            exitCode = await execWithStageGuard(ffmpeg, args, {
              stage: captionConcatPath ? 'overlay' : 'mux',
              timeoutMs: stageTimeoutMsForDuration(clipDur),
              signal,
              label: titleLabel,
            });
          }
          if (exitCode !== 0) {
            throw new Error(
              `[stage: ${assInfo || captionConcatPath ? 'overlay' : 'mux'}] Single-pass render failed (FFmpeg code ${exitCode}).`
            );
          }
          workingVideo = singleOut;
          onProgressPct?.(92);
        } else {
          // TRUE PAUSE-SPLICE CONCAT PATH:
          // Normalize every part (main slice partA, silent image cutaway, inserted video with
          // normalized audio or silence fallback, main slice partB, etc.) to 30fps CFR, yuv420p,
          // 48kHz stereo AAC, and concatenate seamlessly — extending duration by each cutaway.
          void duckUnderlyingAudio;
          const normalizedSegments: CachedNormalizedSegment[] = [];
          for (let i = 0; i < items.length; i++) {
            if (signal?.aborted) {
              throw new DOMException('Export canceled.', 'AbortError');
            }
            const seg = await normalizeSequenceItem(
              ffmpeg,
              items[i],
              slotsById,
              settings,
              mountedSources,
              tempFilesToClean,
              stamp,
              i,
              onLog,
              signal
            );
            normalizedSegments.push(seg);
            onProgressPct?.(Math.min(62, Math.round(((i + 1) / items.length) * 62)));
          }

          totalDuration = normalizedSegments.reduce((sum, s) => sum + s.duration, 0);

          if (normalizedSegments.length === 1) {
            const singleName = `cat_${stamp}_0.mp4`;
            tempFilesToClean.push(singleName);
            await ffmpeg.writeFile(
              singleName,
              new Uint8Array(await normalizedSegments[0].blob.arrayBuffer())
            );
            workingVideo = singleName;
          } else {
            const listLines: string[] = [];
            for (let i = 0; i < normalizedSegments.length; i++) {
              const segName = `cat_${stamp}_${i}.mp4`;
              tempFilesToClean.push(segName);
              await ffmpeg.writeFile(
                segName,
                new Uint8Array(await normalizedSegments[i].blob.arrayBuffer())
              );
              listLines.push(`file '${segName}'`);
            }

            const listFile = `list_${stamp}.txt`;
            tempFilesToClean.push(listFile);
            await ffmpeg.writeFile(listFile, new TextEncoder().encode(listLines.join('\n')));

            const mergedMp4 = `merged_${stamp}.mp4`;
            tempFilesToClean.push(mergedMp4);

            onLog?.(
              'info',
              `[concat] Splicing ${normalizedSegments.length} normalized segment(s) (${totalDuration.toFixed(1)}s total, 30fps CFR, 48kHz stereo AAC)...`
            );
            let concatExit = await execWithStageGuard(
              ffmpeg,
              [
                '-f',
                'concat',
                '-safe',
                '0',
                '-i',
                listFile,
                '-c',
                'copy',
                '-fflags',
                '+genpts',
                '-movflags',
                '+faststart',
                mergedMp4,
              ],
              {
                stage: 'concat',
                timeoutMs: 90_000,
                signal,
                label: titleLabel,
              }
            );
            if (concatExit !== 0 && !signal?.aborted) {
              onLog?.(
                'info',
                `[concat] Stream-copy join returned code ${concatExit}; retrying safe re-encode concat (30fps CFR, 48kHz stereo)...`
              );
              await safeDeleteFile(ffmpeg, mergedMp4);
              concatExit = await execWithStageGuard(
                ffmpeg,
                [
                  '-f',
                  'concat',
                  '-safe',
                  '0',
                  '-i',
                  listFile,
                  '-r',
                  '30',
                  '-vsync',
                  '1',
                  '-pix_fmt',
                  'yuv420p',
                  '-vf',
                  'setsar=1,fps=30,format=yuv420p',
                  '-af',
                  'aresample=async=1:first_pts=0',
                  '-c:v',
                  'libx264',
                  '-preset',
                  'ultrafast',
                  '-crf',
                  '23',
                  '-c:a',
                  'aac',
                  '-ac',
                  '2',
                  '-ar',
                  '48000',
                  '-b:a',
                  '128k',
                  '-movflags',
                  '+faststart',
                  mergedMp4,
                ],
                {
                  stage: 'concat',
                  timeoutMs: stageTimeoutMsForDuration(totalDuration),
                  signal,
                  label: titleLabel,
                }
              );
            }
            if (concatExit !== 0) {
              throw new Error(`[stage: concat] Segment join failed (FFmpeg code ${concatExit}).`);
            }
            workingVideo = mergedMp4;
          }
          onProgressPct?.(72);

          // Single final composite pass ONLY when burned captions are present (strictly clamped to [0, totalDuration])
          if (hasCaptions) {
            const clampedCaptions = sanitizeAndClampCaptions(captions, totalDuration);
            const assInfo = await prepareAssCaptionBurnIn(
              ffmpeg,
              clampedCaptions,
              totalDuration,
              targetW,
              targetH,
              tempFilesToClean,
              stamp,
              onLog,
              { captionStyle, safeZone: settings.safeZonePreset, signal }
            );
            let capOverlay: { listPath: string; segmentCount: number; overlayY: number } | null = null;
            if (!assInfo) {
              capOverlay = await prepareCaptionConcatOverlay(
                ffmpeg,
                clampedCaptions,
                totalDuration,
                targetW,
                targetH,
                tempFilesToClean,
                stamp,
                onLog,
                {
                  captionStyle,
                  sourceWidth: srcW,
                  sourceHeight: srcH,
                  offsetY: activeSegOffsetY,
                  signal,
                }
              );
            }
            if (assInfo || capOverlay?.listPath) {
              const finalOut = `final_${stamp}.mp4`;
              tempFilesToClean.push(finalOut);
              const finalSettings: ExportSettings = { ...settings, format: 'mp4' };
              let args = buildSinglePassClipArgs({
                inputName: workingVideo,
                outputName: finalOut,
                startSeconds: 0,
                durationSeconds: totalDuration,
                settings: finalSettings,
                targetW,
                targetH,
                skipFraming: true,
                captionConcatPath: capOverlay?.listPath ?? null,
                captionOverlayY: capOverlay?.overlayY ?? 0,
                captionAssPath: assInfo?.assPath ?? null,
                captionFontsDir: assInfo?.fontsDir ?? null,
              });
              onLog?.(
                'info',
                assInfo
                  ? `[libass] Burning ASS captions across ${totalDuration.toFixed(1)}s (${targetW}×${targetH})...`
                  : `[overlay] Compositing ${capOverlay?.segmentCount ?? 0} caption band(s) across ${totalDuration.toFixed(1)}s...`
              );
              let finalExit = await execWithStageGuard(ffmpeg, args, {
                stage: 'overlay',
                timeoutMs: stageTimeoutMsForDuration(totalDuration),
                signal,
                label: titleLabel,
              });
              if (finalExit !== 0 && assInfo && !signal?.aborted) {
                onLog?.('info', '[libass] ASS burn-in returned non-zero; retrying with compact PNG caption band...');
                await safeDeleteFile(ffmpeg, finalOut);
                capOverlay = await prepareCaptionConcatOverlay(
                  ffmpeg,
                  clampedCaptions,
                  totalDuration,
                  targetW,
                  targetH,
                  tempFilesToClean,
                  `${stamp}_fb`,
                  onLog,
                  {
                    captionStyle,
                    sourceWidth: srcW,
                    sourceHeight: srcH,
                    offsetY: activeSegOffsetY,
                    signal,
                  }
                );
                if (capOverlay?.listPath) {
                  args = buildSinglePassClipArgs({
                    inputName: workingVideo,
                    outputName: finalOut,
                    startSeconds: 0,
                    durationSeconds: totalDuration,
                    settings: finalSettings,
                    targetW,
                    targetH,
                    skipFraming: true,
                    captionConcatPath: capOverlay.listPath,
                    captionOverlayY: capOverlay.overlayY,
                  });
                  finalExit = await execWithStageGuard(ffmpeg, args, {
                    stage: 'overlay',
                    timeoutMs: stageTimeoutMsForDuration(totalDuration),
                    signal,
                    label: titleLabel,
                  });
                }
              }
              if (finalExit !== 0) {
                throw new Error(
                  `[stage: overlay] Final caption composite failed (FFmpeg code ${finalExit}).`
                );
              }
              workingVideo = finalOut;
            }
          }
          onProgressPct?.(92);
        }

        const data = await ffmpeg.readFile(workingVideo);
        if (typeof data === 'string') {
          throw new Error('[stage: mux] Unexpected string output reading merged sequence.');
        }

        const mimeType = getMimeTypeForFormat('mp4');
        const blob = new Blob([new Uint8Array(data)], { type: mimeType });
        if (blob.size === 0) {
          throw new Error('[stage: mux] Rendered sequence output is empty (0 bytes).');
        }

        // Explicitly delete temp files & unmount WORKERFS BEFORE returning the blob
        if (ffmpeg.loaded) {
          for (const tempPath of tempFilesToClean) {
            await safeDeleteFile(ffmpeg, tempPath);
          }
          tempFilesToClean.length = 0;
          for (const src of mountedSources.values()) {
            await src.cleanup();
          }
          mountedSources.clear();
        }

        const url = URL.createObjectURL(blob);
        const measuredDur = await probeOutputDurationSec(url);
        const finalDuration = measuredDur ?? totalDuration;
        if (measuredDur !== null && Math.abs(measuredDur - totalDuration) > 1.5) {
          onLog?.(
            'info',
            `[manifest] Duration check: output ${measuredDur.toFixed(1)}s vs manifest ${totalDuration.toFixed(1)}s.`
          );
        }

        const safeBase = titleLabel
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
          .slice(0, 32);
        const filename = `${safeBase || 'clipcut-sequence'}.mp4`;

        onProgressPct?.(100);
        return {
          url,
          filename,
          size: blob.size,
          duration: finalDuration,
          format: 'mp4',
        };
      } finally {
        if (ffmpeg.loaded) {
          for (const tempPath of tempFilesToClean) {
            await safeDeleteFile(ffmpeg, tempPath);
          }
          for (const src of mountedSources.values()) {
            await src.cleanup();
          }
        }
      }
    },
    [normalizeSequenceItem]
  );

  const exportSequence = useCallback(
    async (
      items: SequenceItem[],
      slotsById: Record<VideoSlotId, VideoSlotState>,
      settings: ExportSettings,
      duckUnderlyingAudio: boolean,
      captions: CaptionLine[],
      burnCaptions: boolean,
      titleLabel = 'merged-sequence',
      captionStyle?: CaptionStyleSettings,
      manifest?: ClipManifest
    ) => {
      if (activeJobLockRef.current || items.length === 0) return null;
      const idempotencyKey = `seq:${titleLabel}:${items.map((it) => it.id).join(',')}:${burnCaptions ? 'cap' : 'nocap'}`;
      if (activeJobIdempotencyKeyRef.current === idempotencyKey) {
        appendLog('info', `Duplicate export skipped for "${titleLabel}" (already in progress).`);
        return null;
      }

      clearResult();
      const controller = new AbortController();
      activeAbortRef.current = controller;
      activeJobLockRef.current = true;
      activeJobIdempotencyKeyRef.current = idempotencyKey;
      setIsCanceling(false);
      setIsRendering(true);
      setProgress(0);
      lastProgressFlushRef.current = { time: 0, pct: -1 };
      setErrorMessage(null);
      activeFormatRef.current = 'mp4';

      try {
        if (manifest) {
          appendLog(
            'info',
            `[manifest] Local render (${manifest.fps}fps, ${manifest.audioHz}Hz, ${manifest.segments.length} seg, ${manifest.captions.length} cap, mode=${manifest.framing.mode}, y=${manifest.framing.offsetY})`
          );
        }
        const ffmpeg = await ensureFfmpegLoaded();
        if (controller.signal.aborted) {
          throw new DOMException('Export canceled.', 'AbortError');
        }
        setStatusMessage(`Exporting sequence (${items.length} items)...`);
        const result = await executeSequenceMerge(
          ffmpeg,
          items,
          slotsById,
          settings,
          duckUnderlyingAudio,
          captions,
          burnCaptions,
          titleLabel,
          (pct) => {
            const now = performance.now();
            if (now - lastProgressFlushRef.current.time < 150 && pct < 100) return;
            lastProgressFlushRef.current = { time: now, pct };
            setProgress(pct);
            setStatusMessage(`Exporting sequence (${pct}%)...`);
          },
          appendLog,
          captionStyle,
          controller.signal
        );

        if (controller.signal.aborted) {
          URL.revokeObjectURL(result.url);
          throw new DOMException('Export canceled.', 'AbortError');
        }

        outputUrlRef.current = result.url;
        setClipResult(result);
        setProgress(100);
        setStatusMessage(`Sequence ready — ${result.filename}`);
        appendLog('success', `Sequence exported: ${result.filename} (${result.size.toLocaleString()} bytes).`);
        return result;
      } catch (err) {
        if (
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === 'AbortError')
        ) {
          setStatusMessage('Export canceled');
          appendLog('info', 'Sequence export canceled by user.');
          return null;
        }
        const msg = err instanceof Error ? err.message : '[stage: mux] Sequence export failed.';
        setErrorMessage(msg);
        setStatusMessage('Sequence export failed');
        appendLog('error', msg);
        return null;
      } finally {
        activeJobLockRef.current = false;
        activeJobIdempotencyKeyRef.current = null;
        if (activeAbortRef.current === controller) {
          activeAbortRef.current = null;
        }
        // Reset core reference if a timeout terminated it
        if (ffmpegRef.current && !ffmpegRef.current.loaded) {
          ffmpegRef.current = null;
          cachedSingleSourceRef.current = null;
          setIsCoreLoaded(false);
        }
        setIsCanceling(false);
        setIsRendering(false);
      }
    },
    [appendLog, clearResult, ensureFfmpegLoaded, executeSequenceMerge]
  );

  const clipVideo = useCallback(
    async (
      file: File,
      startSeconds: number,
      endSeconds: number,
      settings: ExportSettings,
      options?: {
        captions?: CaptionLine[];
        burnCaptions?: boolean;
        captionStyle?: CaptionStyleSettings;
        sourceWidth?: number;
        sourceHeight?: number;
        manifest?: ClipManifest;
        trimIntroSec?: number;
        captionsOffsetAppliedSec?: number;
        captionsAreAssembled?: boolean;
      }
    ) => {
      if (activeJobLockRef.current) return null;
      const clipDuration = endSeconds - startSeconds;
      if (clipDuration <= 0) return null;

      const idempotencyKey = `clip:${file.name}:${startSeconds.toFixed(2)}:${endSeconds.toFixed(2)}:${settings.format}:${settings.aspectRatio}:${options?.burnCaptions ? 'cap' : 'nocap'}`;
      if (activeJobIdempotencyKeyRef.current === idempotencyKey) {
        appendLog('info', 'Duplicate clip export ignored (already in progress).');
        return null;
      }

      clearResult();
      const controller = new AbortController();
      activeAbortRef.current = controller;
      activeJobLockRef.current = true;
      activeJobIdempotencyKeyRef.current = idempotencyKey;
      setIsCanceling(false);
      setIsRendering(true);
      setProgress(0);
      lastProgressFlushRef.current = { time: 0, pct: -1 };
      setErrorMessage(null);
      clipDurationRef.current = clipDuration;
      activeFormatRef.current = settings.format;

      const stamp = `${Date.now()}_${Math.floor(Math.random() * 1000)}`;
      const outputName = `output_${stamp}.${settings.format}`;
      const tempFiles: string[] = [outputName];
      const hasBurnedCaptions = Boolean(
        options?.burnCaptions && options.captions && options.captions.some((c) => c.text.trim())
      );

      try {
        if (options?.manifest) {
          appendLog(
            'info',
            `[manifest] Local render (${options.manifest.fps}fps, ${options.manifest.audioHz}Hz, ${options.manifest.segments.length} seg, ${options.manifest.captions.length} cap, mode=${options.manifest.framing.mode}, y=${options.manifest.framing.offsetY})`
          );
        }
        const ffmpeg = await ensureFfmpegLoaded();
        if (controller.signal.aborted) {
          throw new DOMException('Export canceled.', 'AbortError');
        }

        let prepared = cachedSingleSourceRef.current;
        if (!prepared || prepared.file !== file) {
          if (prepared) {
            await prepared.cleanup();
            cachedSingleSourceRef.current = null;
          }
          setStatusMessage(`Mounting "${file.name}"...`);
          prepared = await prepareSourceInput(ffmpeg, file, `single_${Date.now()}`, appendLog);
          cachedSingleSourceRef.current = prepared;
          appendLog(
            'info',
            `Source attached via ${prepared.mode.toUpperCase()} (${prepared.inputPath}).`
          );
        }

        let exitCode = -1;
        if (canUseFastStreamCopy(settings, hasBurnedCaptions, false)) {
          const copyArgs = buildFastCopyArgs(
            prepared.inputPath,
            outputName,
            startSeconds,
            clipDuration,
            settings.format
          );
          setStatusMessage(`Fast-cutting ${settings.format.toUpperCase()} clip (stream copy)...`);
          appendLog('info', `[mux] Fast stream-copy cut: ffmpeg ${copyArgs.join(' ')}`);
          exitCode = await execWithStageGuard(ffmpeg, copyArgs, {
            stage: 'mux',
            timeoutMs: 90_000,
            signal: controller.signal,
            label: file.name,
          });
          if (exitCode !== 0 && !controller.signal.aborted) {
            appendLog('info', '[mux] Stream copy unavailable for this clip; falling back to single-pass encode.');
            await safeDeleteFile(ffmpeg, outputName);
          }
        }

        if (exitCode !== 0) {
          if (controller.signal.aborted) {
            throw new DOMException('Export canceled.', 'AbortError');
          }
          const srcW = options?.sourceWidth || 1280;
          const srcH = options?.sourceHeight || 720;
          const { width: targetW, height: targetH } = resolveCanvasDimensions(settings, srcW, srcH);

          let assInfo: { assPath: string; fontsDir: string } | null = null;
          let captionConcatPath: string | null = null;
          let captionOverlayY = 0;
          const activeSegOffsetY = settings.framingSegments[0]?.offsetY ?? settings.offsetY ?? 0;
          if (hasBurnedCaptions && options?.captions) {
            assInfo = await prepareAssCaptionBurnIn(
              ffmpeg,
              options.captions,
              clipDuration,
              targetW,
              targetH,
              tempFiles,
              stamp,
              appendLog,
              {
                captionStyle: options.captionStyle,
                safeZone: settings.safeZonePreset,
                clipStartSec: startSeconds,
                trimIntroSec: options.trimIntroSec,
                captionsOffsetAppliedSec: options.captionsOffsetAppliedSec,
                captionsAreAssembled: options.captionsAreAssembled,
                signal: controller.signal,
              }
            );
            if (!assInfo) {
              const capOverlay = await prepareCaptionConcatOverlay(
                ffmpeg,
                options.captions,
                clipDuration,
                targetW,
                targetH,
                tempFiles,
                stamp,
                appendLog,
                {
                  captionStyle: options.captionStyle,
                  sourceWidth: srcW,
                  sourceHeight: srcH,
                  offsetY: activeSegOffsetY,
                  clipStartSec: startSeconds,
                  trimIntroSec: options.trimIntroSec,
                  captionsOffsetAppliedSec: options.captionsOffsetAppliedSec,
                  captionsAreAssembled: options.captionsAreAssembled,
                  signal: controller.signal,
                }
              );
              captionConcatPath = capOverlay?.listPath ?? null;
              captionOverlayY = capOverlay?.overlayY ?? 0;
            }
          }

          let args = buildSinglePassClipArgs({
            inputName: prepared.inputPath,
            outputName,
            startSeconds,
            durationSeconds: clipDuration,
            settings,
            targetW,
            targetH,
            skipFraming: false,
            captionConcatPath,
            captionOverlayY,
            captionAssPath: assInfo?.assPath ?? null,
            captionFontsDir: assInfo?.fontsDir ?? null,
          });
          setStatusMessage(`Rendering ${settings.format.toUpperCase()} clip (0%)...`);
          appendLog(
            'info',
            `[${assInfo ? 'libass' : captionConcatPath ? 'overlay' : 'mux'}] Single-pass encode (${targetW}×${targetH}): ffmpeg ${args.join(' ')}`
          );
          exitCode = await execWithStageGuard(ffmpeg, args, {
            stage: assInfo || captionConcatPath ? 'overlay' : 'mux',
            timeoutMs: stageTimeoutMsForDuration(clipDuration),
            signal: controller.signal,
            label: file.name,
          });
          if (exitCode !== 0 && assInfo && !controller.signal.aborted && options?.captions) {
            appendLog('info', '[libass] ASS burn-in returned non-zero; retrying with compact PNG caption band...');
            await safeDeleteFile(ffmpeg, outputName);
            const capOverlay = await prepareCaptionConcatOverlay(
              ffmpeg,
              sanitizeAndClampCaptions(options.captions, clipDuration),
              clipDuration,
              targetW,
              targetH,
              tempFiles,
              `${stamp}_fb`,
              appendLog,
              {
                captionStyle: options.captionStyle,
                sourceWidth: srcW,
                sourceHeight: srcH,
                offsetY: activeSegOffsetY,
                signal: controller.signal,
              }
            );
            captionConcatPath = capOverlay?.listPath ?? null;
            captionOverlayY = capOverlay?.overlayY ?? 0;
            args = buildSinglePassClipArgs({
              inputName: prepared.inputPath,
              outputName,
              startSeconds,
              durationSeconds: clipDuration,
              settings,
              targetW,
              targetH,
              skipFraming: false,
              captionConcatPath,
              captionOverlayY,
            });
            exitCode = await execWithStageGuard(ffmpeg, args, {
              stage: captionConcatPath ? 'overlay' : 'mux',
              timeoutMs: stageTimeoutMsForDuration(clipDuration),
              signal: controller.signal,
              label: file.name,
            });
          }
        }

        if (controller.signal.aborted) {
          throw new DOMException('Export canceled.', 'AbortError');
        }
        if (exitCode !== 0) {
          throw new Error(
            `[stage: ${hasBurnedCaptions ? 'overlay' : 'mux'}] FFmpeg exited with code ${exitCode}. Check the logs for details.`
          );
        }

        setStatusMessage(`Finalizing ${settings.format.toUpperCase()} download...`);
        const data = await ffmpeg.readFile(outputName);
        if (typeof data === 'string') {
          throw new Error('[stage: mux] Unexpected string output returned from FFmpeg.');
        }

        const mimeType = getMimeTypeForFormat(settings.format);
        const blob = new Blob([new Uint8Array(data)], { type: mimeType });

        // Clean virtual FS temp files BEFORE creating and returning the blob URL
        if (ffmpeg.loaded) {
          for (const temp of tempFiles) {
            await safeDeleteFile(ffmpeg, temp);
          }
          tempFiles.length = 0;
        }

        const url = URL.createObjectURL(blob);
        const filename = buildClipFilename(file.name, startSeconds, endSeconds, settings.format);

        const result: ClipResult = {
          url,
          filename,
          size: blob.size,
          duration: clipDuration,
          format: settings.format,
        };

        outputUrlRef.current = result.url;
        setClipResult(result);
        setProgress(100);
        setStatusMessage(`Clip ready — ${filename}`);
        appendLog('success', `Rendered ${filename} (${blob.size.toLocaleString()} bytes).`);
        return result;
      } catch (err) {
        if (
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === 'AbortError')
        ) {
          setStatusMessage('Export canceled');
          appendLog('info', 'Export canceled by user.');
          return null;
        }
        const message =
          err instanceof Error ? err.message : '[stage: mux] Unexpected error while clipping the video.';
        setErrorMessage(message);
        setStatusMessage('Render failed');
        appendLog('error', message);
        return null;
      } finally {
        activeJobLockRef.current = false;
        activeJobIdempotencyKeyRef.current = null;
        if (activeAbortRef.current === controller) {
          activeAbortRef.current = null;
        }
        const ffmpeg = ffmpegRef.current;
        if (ffmpeg && ffmpeg.loaded) {
          for (const temp of tempFiles) {
            await safeDeleteFile(ffmpeg, temp);
          }
        } else if (ffmpeg && !ffmpeg.loaded) {
          ffmpegRef.current = null;
          cachedSingleSourceRef.current = null;
          setIsCoreLoaded(false);
        }
        setIsCanceling(false);
        setIsRendering(false);
      }
    },
    [appendLog, clearResult, ensureFfmpegLoaded]
  );

  const runBatchPool = useCallback(
    async ({
      file,
      slotsById,
      concurrency,
      signal,
      pullNextJob,
      onJobStart,
      onJobProgress,
      onJobSuccess,
      onJobError,
      onJobAborted,
    }: RunBatchPoolOptions): Promise<void> => {
      if (activeJobLockRef.current) {
        appendLog('info', 'Another FFmpeg export is already running; skipping duplicate batch start.');
        return;
      }

      activeJobLockRef.current = true;
      activeJobIdempotencyKeyRef.current = `batch:${file.name}`;
      setIsRendering(true);

      const workerCount = Math.max(1, Math.min(1, concurrency));
      appendLog('info', 'Starting sequential single-pass FFmpeg batch worker...');
      setStatusMessage('Preparing sequential batch export...');

      try {
        const { coreURL, wasmURL } = await getSharedCoreUrls(appendLog);
        setIsCoreLoaded(true);

        const batchStamp = Date.now();

        const runSingleWorker = async (workerIdx: number) => {
          const worker = new FFmpeg();
          let currentJobId: string | null = null;
          let currentJobDuration = 0;
          let prepared: PreparedSource | null = null;

          const onAbort = () => {
            try {
              worker.terminate();
            } catch {
              // Ignore worker termination error
            }
          };
          signal?.addEventListener('abort', onAbort, { once: true });

          let lastWorkerProgress = { time: 0, pct: -1 };
          worker.on('progress', ({ progress: ratio, time }) => {
            if (!currentJobId) return;
            let pct = 0;
            if (currentJobDuration > 0 && time > 0) {
              pct = Math.round((time / 1_000_000 / currentJobDuration) * 100);
            } else if (Number.isFinite(ratio)) {
              pct = Math.round(ratio * 100);
            }
            const bounded = Math.min(99, Math.max(0, pct));
            const now = performance.now();
            if (now - lastWorkerProgress.time < 180 && Math.abs(bounded - lastWorkerProgress.pct) < 4) {
              return;
            }
            lastWorkerProgress = { time: now, pct: bounded };
            onJobProgress(currentJobId, bounded);
          });

          try {
            if (signal?.aborted) return;
            await worker.load({ coreURL, wasmURL });
            if (signal?.aborted) return;

            prepared = await prepareSourceInput(
              worker,
              file,
              `b${workerIdx}_${batchStamp}`,
              workerIdx === 0 ? appendLog : undefined
            );

            let seq = 0;
            while (!signal?.aborted) {
              const job = pullNextJob();
              if (!job) break;

              currentJobId = job.id;
              lastWorkerProgress = { time: 0, pct: -1 };
              onJobStart(job.id);

              const jobTempFiles: string[] = [];
              try {
                if (job.sequenceItems && job.sequenceItems.length > 0) {
                  const res = await executeSequenceMerge(
                    worker,
                    job.sequenceItems,
                    slotsById,
                    job.settings,
                    Boolean(job.duckUnderlyingAudio),
                    job.captions ?? [],
                    Boolean(job.burnCaptions),
                    job.title,
                    (pct) => onJobProgress(job.id, pct),
                    workerIdx === 0 ? appendLog : undefined,
                    job.captionStyle,
                    signal
                  );
                  if (signal?.aborted) {
                    URL.revokeObjectURL(res.url);
                    onJobAborted(job.id);
                    break;
                  }
                  onJobSuccess(job.id, res);
                  appendLog(
                    'success',
                    `Finished "${job.title}" (${res.size.toLocaleString()} bytes).`
                  );
                  continue;
                }

                const clipDuration = job.endSec - job.startSec;
                if (clipDuration <= 0) {
                  onJobError(job.id, 'End time must be greater than start time.');
                  continue;
                }
                currentJobDuration = clipDuration;

                const jobSeq = seq++;
                const outputName = `batch_${workerIdx}_${jobSeq}.${job.settings.format}`;
                jobTempFiles.push(outputName);
                const hasBurnedCaptions = Boolean(
                  job.burnCaptions && job.captions && job.captions.some((c) => c.text.trim())
                );

                let exitCode = -1;
                if (canUseFastStreamCopy(job.settings, hasBurnedCaptions, false)) {
                  const copyArgs = buildFastCopyArgs(
                    prepared.inputPath,
                    outputName,
                    job.startSec,
                    clipDuration,
                    job.settings.format
                  );
                  appendLog('info', `[mux] Fast stream-copy cut for "${job.title}"...`);
                  exitCode = await execWithStageGuard(worker, copyArgs, {
                    stage: 'mux',
                    timeoutMs: 90_000,
                    signal,
                    label: job.title,
                  });
                  if (exitCode !== 0 && !signal?.aborted) {
                    appendLog('info', `[mux] Stream copy unavailable for "${job.title}"; single-pass re-encoding.`);
                    await safeDeleteFile(worker, outputName);
                  }
                }

                if (exitCode !== 0) {
                  if (signal?.aborted) {
                    onJobAborted(job.id);
                    break;
                  }
                  const mainSlot = slotsById['slot-1'];
                  const srcW = mainSlot?.width || 1280;
                  const srcH = mainSlot?.height || 720;
                  const { width: targetW, height: targetH } = resolveCanvasDimensions(
                    job.settings,
                    srcW,
                    srcH
                  );

                  let assInfo: { assPath: string; fontsDir: string } | null = null;
                  let captionConcatPath: string | null = null;
                  let captionOverlayY = 0;
                  const batchOffsetY =
                    job.settings.framingSegments[0]?.offsetY ?? job.settings.offsetY ?? 0;
                  if (hasBurnedCaptions && job.captions) {
                    assInfo = await prepareAssCaptionBurnIn(
                      worker,
                      job.captions,
                      clipDuration,
                      targetW,
                      targetH,
                      jobTempFiles,
                      `b${workerIdx}_${jobSeq}_${batchStamp}`,
                      workerIdx === 0 ? appendLog : undefined,
                      {
                        captionStyle: job.captionStyle,
                        safeZone: job.settings.safeZonePreset,
                        clipStartSec: job.startSec,
                        trimIntroSec: job.trimIntroSec,
                        captionsOffsetAppliedSec: job.captionsOffsetAppliedSec,
                        captionsAreAssembled: job.captionsAreAssembled,
                        signal,
                      }
                    );
                    if (!assInfo) {
                      const capOverlay = await prepareCaptionConcatOverlay(
                        worker,
                        job.captions,
                        clipDuration,
                        targetW,
                        targetH,
                        jobTempFiles,
                        `b${workerIdx}_${jobSeq}_${batchStamp}`,
                        workerIdx === 0 ? appendLog : undefined,
                        {
                          captionStyle: job.captionStyle,
                          sourceWidth: srcW,
                          sourceHeight: srcH,
                          offsetY: batchOffsetY,
                          clipStartSec: job.startSec,
                          trimIntroSec: job.trimIntroSec,
                          captionsOffsetAppliedSec: job.captionsOffsetAppliedSec,
                          captionsAreAssembled: job.captionsAreAssembled,
                          signal,
                        }
                      );
                      captionConcatPath = capOverlay?.listPath ?? null;
                      captionOverlayY = capOverlay?.overlayY ?? 0;
                    }
                  }

                  let args = buildSinglePassClipArgs({
                    inputName: prepared.inputPath,
                    outputName,
                    startSeconds: job.startSec,
                    durationSeconds: clipDuration,
                    settings: job.settings,
                    targetW,
                    targetH,
                    skipFraming: false,
                    captionConcatPath,
                    captionOverlayY,
                    captionAssPath: assInfo?.assPath ?? null,
                    captionFontsDir: assInfo?.fontsDir ?? null,
                  });

                  appendLog(
                    'info',
                    `[${assInfo ? 'libass' : captionConcatPath ? 'overlay' : 'mux'}] Single-pass render "${job.title}" (${targetW}×${targetH}, ${job.startSec.toFixed(1)}s–${job.endSec.toFixed(1)}s${
                      assInfo ? ' + ASS captions' : captionConcatPath ? ' + PNG captions' : ''
                    })...`
                  );

                  exitCode = await execWithStageGuard(worker, args, {
                    stage: assInfo || captionConcatPath ? 'overlay' : 'mux',
                    timeoutMs: stageTimeoutMsForDuration(clipDuration),
                    signal,
                    label: job.title,
                  });
                  if (exitCode !== 0 && assInfo && !signal?.aborted && job.captions) {
                    appendLog('info', `[libass] ASS burn-in failed for "${job.title}"; retrying with compact PNG caption band...`);
                    await safeDeleteFile(worker, outputName);
                    const capOverlay = await prepareCaptionConcatOverlay(
                      worker,
                      sanitizeAndClampCaptions(job.captions, clipDuration),
                      clipDuration,
                      targetW,
                      targetH,
                      jobTempFiles,
                      `b${workerIdx}_${jobSeq}_${batchStamp}_fb`,
                      workerIdx === 0 ? appendLog : undefined,
                      {
                        captionStyle: job.captionStyle,
                        sourceWidth: srcW,
                        sourceHeight: srcH,
                        offsetY: batchOffsetY,
                        signal,
                      }
                    );
                    captionConcatPath = capOverlay?.listPath ?? null;
                    captionOverlayY = capOverlay?.overlayY ?? 0;
                    args = buildSinglePassClipArgs({
                      inputName: prepared.inputPath,
                      outputName,
                      startSeconds: job.startSec,
                      durationSeconds: clipDuration,
                      settings: job.settings,
                      targetW,
                      targetH,
                      skipFraming: false,
                      captionConcatPath,
                      captionOverlayY,
                    });
                    exitCode = await execWithStageGuard(worker, args, {
                      stage: captionConcatPath ? 'overlay' : 'mux',
                      timeoutMs: stageTimeoutMsForDuration(clipDuration),
                      signal,
                      label: job.title,
                    });
                  }
                }

                if (signal?.aborted) {
                  onJobAborted(job.id);
                  break;
                }
                if (exitCode !== 0) {
                  throw new Error(
                    `[stage: ${hasBurnedCaptions ? 'overlay' : 'mux'}] FFmpeg exited with code ${exitCode}.`
                  );
                }

                const data = await worker.readFile(outputName);
                if (typeof data === 'string') {
                  throw new Error('[stage: mux] Unexpected string output returned from FFmpeg.');
                }

                const mimeType = getMimeTypeForFormat(job.settings.format);
                const blob = new Blob([new Uint8Array(data)], { type: mimeType });
                if (blob.size === 0) {
                  throw new Error('[stage: mux] Rendered clip output is empty (0 bytes).');
                }

                // Clean job temp files from virtual FS before delivering blob URL
                if (worker.loaded) {
                  for (const temp of jobTempFiles) {
                    await safeDeleteFile(worker, temp);
                  }
                  jobTempFiles.length = 0;
                }

                const url = URL.createObjectURL(blob);
                const expectedDur = job.expectedDurationSec ?? clipDuration;
                const measuredDur = await probeOutputDurationSec(url);
                const verifiedDur = measuredDur ?? expectedDur;
                if (measuredDur !== null && Math.abs(measuredDur - expectedDur) > 1.5) {
                  appendLog(
                    'info',
                    `[manifest] "${job.title}" duration check: output ${measuredDur.toFixed(1)}s vs manifest ${expectedDur.toFixed(1)}s.`
                  );
                }

                const filename = buildClipFilename(
                  file.name,
                  job.startSec,
                  job.endSec,
                  job.settings.format
                );

                onJobProgress(job.id, 100);
                onJobSuccess(job.id, {
                  url,
                  filename,
                  size: blob.size,
                  duration: verifiedDur,
                  format: job.settings.format,
                });
                appendLog(
                  'success',
                  `Finished "${job.title}" (${verifiedDur.toFixed(1)}s · ${blob.size.toLocaleString()} bytes).`
                );
              } catch (jobErr) {
                if (
                  signal?.aborted ||
                  (jobErr instanceof DOMException && jobErr.name === 'AbortError')
                ) {
                  onJobAborted(job.id);
                  break;
                }
                const msg =
                  jobErr instanceof Error ? jobErr.message : '[stage: mux] Batch clip render failed.';
                onJobError(job.id, msg);
                appendLog('error', `"${job.title}": ${msg}`);
              } finally {
                currentJobId = null;
                currentJobDuration = 0;
                if (worker.loaded) {
                  for (const temp of jobTempFiles) {
                    await safeDeleteFile(worker, temp);
                  }
                }
              }
            }
          } finally {
            signal?.removeEventListener('abort', onAbort);
            if (currentJobId && signal?.aborted) {
              onJobAborted(currentJobId);
            }
            if (prepared && worker.loaded) {
              await prepared.cleanup();
            }
            try {
              worker.terminate();
            } catch {
              // Ignore worker terminate error
            }
          }
        };

        await Promise.all(Array.from({ length: workerCount }, (_, idx) => runSingleWorker(idx)));
      } finally {
        activeJobLockRef.current = false;
        activeJobIdempotencyKeyRef.current = null;
        setIsRendering(false);
      }
    },
    [appendLog, executeSequenceMerge]
  );

  return {
    isCoreLoaded,
    isLoadingCore,
    isRendering,
    isCanceling,
    isTranscribingAudio,
    progress,
    statusMessage,
    errorMessage,
    clipResult,
    logs,
    cacheStats,
    appendLog,
    clearLogs,
    clearResult,
    clearVirtualFs,
    clearNormalizedCache,
    cancelActiveExport,
    cancelAudioExtraction,
    extractClipAudioWav,
    extractClipAudioChunks,
    extractAudioBatchSinglePass,
    clipVideo,
    exportSequence,
    runBatchPool,
    setStatusMessage,
  };
}
