import type { FramingMode } from './exportPresets';
import type { AutoClipDurationPreset, CaptionLine } from '../types/studio';
import { formatShortTime } from './time';

export interface VideoMoment {
  title: string;
  startSec: number;
  endSec: number;
  reason: string;
  framingMode?: FramingMode;
  focusX?: number;
}

export class GeminiAnalysisError extends Error {
  status: number;
  isTransientBusy: boolean;

  constructor(message: string, status = 500, isTransientBusy = false) {
    super(message);
    this.name = 'GeminiAnalysisError';
    this.status = status;
    this.isTransientBusy = isTransientBusy;
  }
}

export type MomentCountOption = 'auto' | 5 | 10 | 15;

interface FrameSampleInput {
  timestampSec: number;
  mimeType: string;
  dataBase64: string;
}

const DIRECT_VIDEO_BYTE_LIMIT = 14 * 1024 * 1024;
const MAX_FRAME_SAMPLES = 64;
const MAX_FRAME_PAYLOAD_BYTES = 8 * 1024 * 1024;

export function resolveTargetMomentCount(
  option: MomentCountOption,
  durationSec: number
): number {
  if (option !== 'auto') {
    return option;
  }
  if (durationSec < 45) return 5;
  if (durationSec < 180) return 8;
  if (durationSec < 600) return 12;
  return 15;
}

export function computeAutoClipCount(
  durationSec: number,
  targetDurationSec: AutoClipDurationPreset = 30
): number {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return 1;
  return Math.min(20, Math.max(1, Math.floor(durationSec / targetDurationSec)));
}

export function generateLocal30sClips(
  durationSec: number,
  skipEdgesOnLongVideos = true,
  targetDurationSec: AutoClipDurationPreset = 30
): VideoMoment[] {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return [];

  const roundTwo = (n: number) => Math.round(n * 100) / 100;
  const trimEdgeSec = skipEdgesOnLongVideos && durationSec > 120 ? 8 : 0;
  const usableStart = roundTwo(Math.min(trimEdgeSec, Math.max(0, durationSec - 1)));
  const usableEnd = roundTwo(Math.max(usableStart + 0.5, durationSec - trimEdgeSec));
  const usableDur = Math.max(0.5, usableEnd - usableStart);

  const count = Math.min(20, Math.max(1, Math.floor(usableDur / targetDurationSec)));
  const stride = usableDur / count;
  const maxSlice = Math.round(targetDurationSec * 1.16);
  const clipLength =
    usableDur < targetDurationSec
      ? usableDur
      : usableDur <= count * maxSlice
        ? Math.min(maxSlice, stride)
        : targetDurationSec;

  const clips: VideoMoment[] = [];
  for (let i = 0; i < count; i++) {
    const startSec = roundTwo(usableStart + i * stride);
    const rawEnd =
      i === count - 1 && usableDur <= count * maxSlice ? usableEnd : startSec + clipLength;
    const endSec = roundTwo(Math.min(usableEnd, Math.max(startSec + 0.5, rawEnd)));
    if (endSec <= startSec) continue;

    clips.push({
      title: `Clip ${i + 1} (${formatShortTime(startSec)}–${formatShortTime(endSec)})`,
      startSec,
      endSec,
      reason:
        trimEdgeSec > 0
          ? `Even ~${targetDurationSec}s local slice (${trimEdgeSec}s intro/outro skipped).`
          : `Even ~${targetDurationSec}s local slice across usable video.`,
      framingMode: 'crop',
      focusX: 50,
    });
  }

  return clips;
}

export function computeKeyframeCount(
  durationSec: number,
  targetMoments: number
): number {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return 8;

  let durationDriven: number;
  if (durationSec <= 30) {
    durationDriven = Math.ceil(durationSec / 2);
  } else if (durationSec <= 180) {
    durationDriven = 15 + Math.ceil((durationSec - 30) / 10);
  } else {
    durationDriven = 30 + Math.ceil((durationSec - 180) / 30);
  }

  const momentDriven = targetMoments * 3;
  const desired = Math.max(8, durationDriven, momentDriven);
  const maxForLength = Math.max(4, Math.ceil(durationSec));
  return Math.min(MAX_FRAME_SAMPLES, desired, maxForLength);
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== 'string') {
        reject(new Error('Failed to read video file as base64.'));
        return;
      }
      const commaIndex = result.indexOf(',');
      resolve(commaIndex >= 0 ? result.slice(commaIndex + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to read video file.'));
    reader.readAsDataURL(file);
  });
}

async function sampleVideoFramesInRange(
  sourceUrl: string,
  rangeStartSec: number,
  rangeEndSec: number,
  frameCount: number,
  onProgressText?: (text: string) => void
): Promise<FrameSampleInput[]> {
  const video = document.createElement('video');
  video.src = sourceUrl;
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';

  await new Promise<void>((resolve, reject) => {
    const onLoaded = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error('Unable to decode video frames for AI analysis.'));
    };
    const cleanup = () => {
      video.removeEventListener('loadeddata', onLoaded);
      video.removeEventListener('error', onError);
    };
    video.addEventListener('loadeddata', onLoaded);
    video.addEventListener('error', onError);
  });

  const width = video.videoWidth || 640;
  const height = video.videoHeight || 360;
  const maxWidth = frameCount > 40 ? 360 : frameCount > 20 ? 400 : 480;
  const jpegQuality = frameCount > 40 ? 0.58 : frameCount > 20 ? 0.65 : 0.72;

  const targetWidth = Math.min(width, maxWidth);
  const targetHeight = Math.max(2, Math.round((height / width) * targetWidth));

  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context is unavailable for frame sampling.');
  }

  const samples: FrameSampleInput[] = [];
  const count = Math.max(4, Math.min(MAX_FRAME_SAMPLES, frameCount));
  const span = Math.max(0.1, rangeEndSec - rangeStartSec);
  const edgePad = Math.min(0.2, span * 0.03);
  const startOffset = rangeStartSec + edgePad;
  const endOffset = Math.max(startOffset, rangeEndSec - edgePad);

  let totalBase64Bytes = 0;

  for (let i = 0; i < count; i++) {
    const ratio = count === 1 ? 0.5 : i / (count - 1);
    const timestampSec = Math.round((startOffset + ratio * (endOffset - startOffset)) * 100) / 100;

    await new Promise<void>((resolve) => {
      const onSeeked = () => {
        video.removeEventListener('seeked', onSeeked);
        resolve();
      };
      video.addEventListener('seeked', onSeeked);
      video.currentTime = timestampSec;
    });

    ctx.drawImage(video, 0, 0, targetWidth, targetHeight);
    const dataUrl = canvas.toDataURL('image/jpeg', jpegQuality);
    const commaIndex = dataUrl.indexOf(',');
    const dataBase64 = commaIndex >= 0 ? dataUrl.slice(commaIndex + 1) : dataUrl;

    if (totalBase64Bytes + dataBase64.length > MAX_FRAME_PAYLOAD_BYTES && samples.length >= 6) {
      break;
    }
    totalBase64Bytes += dataBase64.length;

    samples.push({
      timestampSec,
      mimeType: 'image/jpeg',
      dataBase64,
    });

    if (i % 4 === 0 || i === count - 1) {
      onProgressText?.(`Sampling frames (${i + 1}/${count})...`);
    }
  }

  video.removeAttribute('src');
  video.load();
  return samples;
}

async function sampleVideoFrames(
  sourceUrl: string,
  durationSec: number,
  frameCount: number,
  onProgressText?: (text: string) => void
): Promise<FrameSampleInput[]> {
  return sampleVideoFramesInRange(sourceUrl, 0, durationSec, frameCount, onProgressText);
}

export async function fetchGeminiServerStatus(): Promise<{ hasServerKey: boolean }> {
  try {
    const response = await fetch('/api/gemini-status');
    if (!response.ok) return { hasServerKey: false };
    return (await response.json()) as { hasServerKey: boolean };
  } catch {
    return { hasServerKey: false };
  }
}

export interface AnalyzeMomentsParams {
  file: File;
  sourceUrl: string;
  durationSec: number;
  task?: 'moments' | 'auto-clips';
  targetClipDurationSec?: AutoClipDurationPreset;
  momentCount?: MomentCountOption;
  focusPrompt?: string;
  customApiKey?: string;
  onStatus?: (message: string) => void;
  onRetryStatus?: (message: string | null) => void;
  onProgressText?: (message: string) => void;
}

export async function analyzeVideoMoments({
  file,
  sourceUrl,
  durationSec,
  task = 'moments',
  targetClipDurationSec = 30,
  momentCount = 'auto',
  focusPrompt,
  customApiKey,
  onStatus,
  onRetryStatus,
  onProgressText,
}: AnalyzeMomentsParams): Promise<{
  moments: VideoMoment[];
  analysisMode: 'video' | 'frames';
  sampledFrames?: number;
  modelUsed?: string;
}> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const trimmedKey = customApiKey?.trim();
  if (trimmedKey) {
    headers['x-gemini-api-key'] = trimmedKey;
  }

  const targetCount =
    task === 'auto-clips'
      ? computeAutoClipCount(durationSec, targetClipDurationSec)
      : resolveTargetMomentCount(momentCount, durationSec);
  const useDirectVideo = file.size <= DIRECT_VIDEO_BYTE_LIMIT;

  let payload: Record<string, unknown>;
  let sampledFramesCount: number | undefined;

  if (useDirectVideo) {
    onStatus?.(
      task === 'auto-clips'
        ? `Preparing video to auto-generate up to ${targetCount} ~${targetClipDurationSec}s clips...`
        : `Preparing video for Gemini analysis (up to ${targetCount} moments)...`
    );
    const videoBase64 = await readFileAsBase64(file);
    payload = {
      mode: 'video',
      task,
      targetClipDurationSec,
      durationSec,
      desiredCount: momentCount,
      focusPrompt: focusPrompt?.trim() || '',
      videoMimeType: file.type || 'video/mp4',
      videoBase64,
      streamProgress: true,
    };
  } else {
    const plannedFrames = computeKeyframeCount(durationSec, targetCount);
    onStatus?.(
      `Sampling ${plannedFrames} keyframes across ${durationSec.toFixed(1)}s for Gemini analysis...`
    );
    const frames = await sampleVideoFrames(sourceUrl, durationSec, plannedFrames, onProgressText);
    sampledFramesCount = frames.length;
    payload = {
      mode: 'frames',
      task,
      targetClipDurationSec,
      durationSec,
      desiredCount: momentCount,
      focusPrompt: focusPrompt?.trim() || '',
      frames,
      streamProgress: true,
    };
  }

  onRetryStatus?.(null);
  onStatus?.(
    task === 'auto-clips'
      ? `Asking Gemini for up to ${targetCount} ~${targetClipDurationSec}s clips (skipping intros/outros/ads)...`
      : `Asking Gemini for up to ${targetCount} non-overlapping key moments...`
  );

  const response = await fetch('/api/analyze-moments', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });

  const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';

  if (contentType.includes('application/x-ndjson') && response.body) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let resultEvent: {
      moments?: VideoMoment[];
      analysisMode?: 'video' | 'frames';
      modelUsed?: string;
    } | null = null;
    let errorEvent: {
      error?: string;
      status?: number;
      isTransientBusy?: boolean;
    } | null = null;

    const processLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const evt = JSON.parse(trimmed) as {
          type?: string;
          message?: string;
          moments?: VideoMoment[];
          analysisMode?: 'video' | 'frames';
          modelUsed?: string;
          error?: string;
          status?: number;
          isTransientBusy?: boolean;
        };
        if (evt.type === 'status' && evt.message) {
          onRetryStatus?.(evt.message);
          onStatus?.(evt.message);
        } else if (evt.type === 'result') {
          resultEvent = evt;
        } else if (evt.type === 'error') {
          errorEvent = evt;
        }
      } catch {
        // Ignore malformed partial line
      }
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        processLine(line);
      }
    }
    if (buffer.trim()) {
      processLine(buffer);
    }

    onRetryStatus?.(null);

    if (errorEvent) {
      const evt = errorEvent as { error?: string; status?: number; isTransientBusy?: boolean };
      throw new GeminiAnalysisError(
        evt.error || 'Gemini analysis failed.',
        evt.status ?? 503,
        Boolean(evt.isTransientBusy ?? (evt.status === 503 || evt.status === 429))
      );
    }

    if (resultEvent) {
      const resEvt = resultEvent as {
        moments?: VideoMoment[];
        analysisMode?: 'video' | 'frames';
        modelUsed?: string;
      };
      return {
        moments: Array.isArray(resEvt.moments) ? resEvt.moments : [],
        analysisMode: resEvt.analysisMode === 'frames' ? 'frames' : 'video',
        sampledFrames: sampledFramesCount,
        modelUsed: resEvt.modelUsed,
      };
    }

    throw new GeminiAnalysisError(
      'Gemini did not return a valid result. You can generate ~30s clips locally below.',
      503,
      true
    );
  }

  const data = (await response.json().catch(() => ({}))) as {
    moments?: VideoMoment[];
    analysisMode?: 'video' | 'frames';
    modelUsed?: string;
    isTransientBusy?: boolean;
    error?: string;
  };

  onRetryStatus?.(null);

  if (!response.ok) {
    throw new GeminiAnalysisError(
      data.error || `Server error (${response.status}) during moment analysis.`,
      response.status,
      Boolean(data.isTransientBusy || response.status === 503 || response.status === 429)
    );
  }

  return {
    moments: Array.isArray(data.moments) ? data.moments : [],
    analysisMode: data.analysisMode === 'frames' ? 'frames' : 'video',
    sampledFrames: sampledFramesCount,
    modelUsed: data.modelUsed,
  };
}

export const TRANSCRIBE_MAX_CHUNK_SEC = 90;
export const TRANSCRIBE_MAX_CHUNK_BYTES = 10 * 1024 * 1024; // 10 MB

export interface TranscribeChunkRange {
  startSec: number;
  endSec: number;
}

export function splitRangeIntoTranscribeChunks(
  startSec: number,
  endSec: number,
  maxChunkSec: number = TRANSCRIBE_MAX_CHUNK_SEC
): TranscribeChunkRange[] {
  const safeStart = Math.max(0, Number.isFinite(startSec) ? startSec : 0);
  const safeEnd = Math.max(safeStart + 0.5, Number.isFinite(endSec) ? endSec : safeStart + 0.5);
  const total = safeEnd - safeStart;
  if (total <= maxChunkSec) {
    return [{ startSec: safeStart, endSec: safeEnd }];
  }
  const chunkCount = Math.ceil(total / maxChunkSec);
  const chunkDur = total / chunkCount;
  const ranges: TranscribeChunkRange[] = [];
  for (let i = 0; i < chunkCount; i++) {
    const cs = safeStart + i * chunkDur;
    const ce = i === chunkCount - 1 ? safeEnd : safeStart + (i + 1) * chunkDur;
    ranges.push({
      startSec: Number(cs.toFixed(3)),
      endSec: Number(ce.toFixed(3)),
    });
  }
  return ranges;
}

function audioExtensionFromMime(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes('mp3') || lower.includes('mpeg')) return 'mp3';
  if (lower.includes('ogg') || lower.includes('opus')) return 'ogg';
  if (lower.includes('mp4') || lower.includes('m4a') || lower.includes('aac')) return 'm4a';
  return 'wav';
}

export function remapChunkCaptionsToClip(
  captions: CaptionLine[],
  chunkStartSec: number,
  chunkEndSec: number,
  clipStartSec: number,
  clipDurationSec: number,
  idPrefix: string
): CaptionLine[] {
  const offset = Math.max(0, chunkStartSec - clipStartSec);
  const maxDur = Math.max(0.1, clipDurationSec);
  const chunkSpan = Math.max(0.1, chunkEndSec - chunkStartSec);
  const remapped: CaptionLine[] = [];

  for (let i = 0; i < captions.length; i++) {
    const line = captions[i];
    const text = (line.text ?? '').trim();
    if (!text) continue;
    const localStart = Number.isFinite(line.startSec)
      ? Math.max(0, Math.min(chunkSpan, line.startSec))
      : 0;
    const localEnd = Number.isFinite(line.endSec)
      ? Math.max(localStart + 0.1, Math.min(chunkSpan, line.endSec))
      : Math.min(chunkSpan, localStart + 2);

    const startSec = Number(Math.max(0, Math.min(maxDur, offset + localStart)).toFixed(2));
    const endSec = Number(Math.max(0, Math.min(maxDur, offset + localEnd)).toFixed(2));
    if (endSec <= startSec) continue;

    remapped.push({
      ...line,
      id: `${idPrefix}-${i}-${Date.now()}`,
      startSec,
      endSec,
      text,
    });
  }

  return remapped;
}

export async function transcribeAudioBlob(params: {
  audioBlob: Blob;
  durationSec: number;
  customApiKey?: string;
  signal?: AbortSignal;
}): Promise<{ transcript: string; captions: CaptionLine[]; modelUsed?: string }> {
  const { audioBlob, durationSec, customApiKey, signal } = params;
  if (signal?.aborted) {
    throw new DOMException('Transcription canceled', 'AbortError');
  }
  if (audioBlob.size > TRANSCRIBE_MAX_CHUNK_BYTES) {
    throw new GeminiAnalysisError(
      `Audio chunk (${(audioBlob.size / (1024 * 1024)).toFixed(1)} MB) exceeds 10 MB upload limit (HTTP 413).`,
      413,
      false
    );
  }

  const mimeType = audioBlob.type || 'audio/mp3';
  const ext = audioExtensionFromMime(mimeType);
  const audioFile = new File([audioBlob], `clip-audio.${ext}`, { type: mimeType });
  const audioBase64 = await readFileAsBase64(audioFile);
  if (signal?.aborted) {
    throw new DOMException('Transcription canceled', 'AbortError');
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const trimmedKey = customApiKey?.trim();
  if (trimmedKey) {
    headers['x-gemini-api-key'] = trimmedKey;
  }

  const response = await fetch('/api/transcribe', {
    method: 'POST',
    headers,
    signal,
    body: JSON.stringify({
      audioBase64,
      audioMimeType: mimeType,
      durationSec,
    }),
  });

  const data = (await response.json().catch(() => ({}))) as {
    transcript?: string;
    captions?: CaptionLine[];
    modelUsed?: string;
    error?: string;
    isTransientBusy?: boolean;
  };

  if (!response.ok) {
    throw new GeminiAnalysisError(
      data.error || `Transcription failed (HTTP ${response.status}).`,
      response.status,
      Boolean(data.isTransientBusy || response.status === 503 || response.status === 429)
    );
  }

  return {
    transcript: typeof data.transcript === 'string' ? data.transcript : '',
    captions: Array.isArray(data.captions) ? data.captions : [],
    modelUsed: data.modelUsed,
  };
}

export async function transcribeClipChunks(params: {
  ranges: TranscribeChunkRange[];
  initialBlobs: Blob[];
  clipStartSec: number;
  clipDurationSec: number;
  customApiKey?: string;
  signal?: AbortSignal;
  concurrency?: number;
  extractSingleRange: (startSec: number, endSec: number) => Promise<Blob>;
  onProgress?: (label: string) => void;
  onPartialCaptions?: (
    mergedCaptions: CaptionLine[],
    info: { completedChunks: number; totalChunks: number; label: string }
  ) => void;
}): Promise<{ transcript: string; captions: CaptionLine[]; modelUsed?: string }> {
  const {
    ranges,
    initialBlobs,
    clipStartSec,
    clipDurationSec,
    customApiKey,
    signal,
    concurrency = 2,
    extractSingleRange,
    onProgress,
    onPartialCaptions,
  } = params;

  const chunkCaptions: CaptionLine[][] = ranges.map(() => []);
  const chunkTranscripts: string[] = ranges.map(() => '');
  let modelUsed: string | undefined;
  let completedChunks = 0;

  const buildMergedCaptions = (): CaptionLine[] => {
    const merged: CaptionLine[] = [];
    for (let i = 0; i < chunkCaptions.length; i++) {
      if (chunkCaptions[i].length > 0) {
        merged.push(...chunkCaptions[i]);
      }
    }
    merged.sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
    return merged;
  };

  const transcribeOneWithSplitRetry = async (
    chunkIndex: number,
    blob: Blob,
    range: TranscribeChunkRange,
    label: string,
    canSplitRetry: boolean
  ): Promise<void> => {
    if (signal?.aborted) {
      throw new DOMException('Transcription canceled', 'AbortError');
    }
    const chunkDur = Math.max(0.5, range.endSec - range.startSec);

    const attemptSplitHalf = async (): Promise<void> => {
      if (!canSplitRetry || chunkDur < 2) {
        throw new GeminiAnalysisError(
          `Transcription failed (HTTP 413): ${label} is still too large after compression.`,
          413,
          false
        );
      }
      const mid = Number(((range.startSec + range.endSec) / 2).toFixed(3));
      onProgress?.(`${label} exceeded size limit (413) — splitting in half and retrying...`);

      const firstBlob = await extractSingleRange(range.startSec, mid);
      await transcribeOneWithSplitRetry(
        chunkIndex,
        firstBlob,
        { startSec: range.startSec, endSec: mid },
        `${label} (part 1/2)`,
        false
      );

      if (signal?.aborted) {
        throw new DOMException('Transcription canceled', 'AbortError');
      }

      const secondBlob = await extractSingleRange(mid, range.endSec);
      await transcribeOneWithSplitRetry(
        chunkIndex,
        secondBlob,
        { startSec: mid, endSec: range.endSec },
        `${label} (part 2/2)`,
        false
      );
    };

    if (blob.size > TRANSCRIBE_MAX_CHUNK_BYTES) {
      await attemptSplitHalf();
      return;
    }

    onProgress?.(
      ranges.length === 1 ? 'Uploading compressed audio...' : `Transcribing ${label}...`
    );
    try {
      const res = await transcribeAudioBlob({
        audioBlob: blob,
        durationSec: chunkDur,
        customApiKey,
        signal,
      });
      if (res.modelUsed) modelUsed = res.modelUsed;
      if (res.transcript.trim()) {
        chunkTranscripts[chunkIndex] = chunkTranscripts[chunkIndex]
          ? `${chunkTranscripts[chunkIndex]} ${res.transcript.trim()}`
          : res.transcript.trim();
      }
      const remapped = remapChunkCaptionsToClip(
        res.captions,
        range.startSec,
        range.endSec,
        clipStartSec,
        clipDurationSec,
        `cap-${Math.round(range.startSec * 10)}`
      );
      if (remapped.length > 0) {
        chunkCaptions[chunkIndex] = [...chunkCaptions[chunkIndex], ...remapped].sort(
          (a, b) => a.startSec - b.startSec || a.endSec - b.endSec
        );
      }
      if (onPartialCaptions && !signal?.aborted) {
        onPartialCaptions(buildMergedCaptions(), {
          completedChunks: Math.min(ranges.length, completedChunks),
          totalChunks: ranges.length,
          label,
        });
      }
    } catch (err) {
      const is413 =
        (err instanceof GeminiAnalysisError && err.status === 413) ||
        (err instanceof Error && /\b413\b/.test(err.message));
      if (is413 && canSplitRetry) {
        await attemptSplitHalf();
        return;
      }
      throw err;
    }
  };

  if (ranges.length === 1) {
    // Fast path for clips <= 90s: single compressed upload with zero splitting overhead.
    await transcribeOneWithSplitRetry(0, initialBlobs[0], ranges[0], 'Chunk 1/1', true);
    completedChunks = 1;
    onPartialCaptions?.(buildMergedCaptions(), {
      completedChunks: 1,
      totalChunks: 1,
      label: 'Chunk 1/1',
    });
  } else {
    // Bounded worker pool (default 2 in-flight uploads) streaming partial results as each chunk finishes.
    const maxWorkers = Math.max(1, Math.min(concurrency, ranges.length));
    let nextIndex = 0;
    let firstError: unknown = null;

    const runWorker = async () => {
      while (nextIndex < ranges.length && !firstError && !signal?.aborted) {
        const i = nextIndex++;
        const label = `Chunk ${i + 1}/${ranges.length}`;
        try {
          await transcribeOneWithSplitRetry(i, initialBlobs[i], ranges[i], label, true);
          completedChunks += 1;
          onPartialCaptions?.(buildMergedCaptions(), {
            completedChunks,
            totalChunks: ranges.length,
            label,
          });
          if (completedChunks < ranges.length && !signal?.aborted) {
            onProgress?.(`Transcribed ${completedChunks}/${ranges.length} chunks...`);
          }
        } catch (err) {
          if (!firstError) firstError = err;
          return;
        }
      }
    };

    await Promise.all(Array.from({ length: maxWorkers }, () => runWorker()));
    if (firstError) throw firstError;
    if (signal?.aborted) {
      throw new DOMException('Transcription canceled', 'AbortError');
    }
  }

  return {
    transcript: chunkTranscripts.filter(Boolean).join(' '),
    captions: buildMergedCaptions(),
    modelUsed,
  };
}
