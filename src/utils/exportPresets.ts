import type { EncoderPreference, LutPresetId, ShotContentType } from '../types/manifest';
import type { SourceCropBounds } from './letterboxDetect';

export type ExportResolution = 'original' | '1080p' | '720p' | '480p' | '360p';
export type ExportQuality = 'high' | 'medium' | 'low';
export type ExportFormat = 'mp4' | 'webm' | 'mov' | 'mkv';
export type AspectRatioOption = 'original' | '9:16' | '4:5' | '1:1';
export type FramingMode = 'crop' | 'blur-fit' | 'letterbox' | 'split';
export type CueTransitionMode = 'smooth' | 'step' | 'ease-in-out';
export type SafeZonePlatform = 'off' | 'shorts' | 'reels' | 'tiktok';
export type BestFramingPresetId = 'podcast-2up' | 'solo-speaker' | 'screen-plus-face';
export type LowConfidenceFallback = 'hold' | 'blur-fit';

export const MIN_HEADROOM_PCT = 15;
export const MIN_SPLIT_SEPARATION_PCT = 18;
export const HORIZONTAL_SAFE_MARGIN_PCT = 10;
export const DEFAULT_SPEAKER_HOLD_SEC = 1.8;

export interface FramingSegment {
  id: string;
  startSec: number;
  endSec: number;
  focusX: number; // 0-100 horizontal percentage
  topFocusX?: number; // 0-100 default 25 for split-screen top half
  bottomFocusX?: number; // 0-100 default 75 for split-screen bottom half
  offsetY?: number; // -100 (top edge) to +100 (bottom edge), 0 = centered
  topOffsetY?: number; // -100..100 vertical bias for split top pane
  bottomOffsetY?: number; // -100..100 vertical bias for split bottom pane
  zoom?: number; // 1.0..1.35 crop zoom
  topZoom?: number; // 1.0..1.35 split top pane zoom
  bottomZoom?: number; // 1.0..1.35 split bottom pane zoom
  punchInZoom?: boolean; // gentle 1.0x -> 1.08x hook emphasis
  splitDivider?: boolean; // crisp divider line on split mode
  splitGapPx?: number; // 0..12px gap/shadow separation on split mode
  cinemaVignette?: boolean; // subtle vignette on blur-fit mode
  confidence?: number; // 0..1 speaker detection confidence
  detectedSpeakerCount?: number; // distinct speakers/faces detected on this cut
  splitForced?: boolean; // true only when the user explicitly forced Split manually
  isSceneCut?: boolean; // true when a hard scene cut starts this segment (resets pan interpolation)
  shotType?: ShotContentType;
  mode: FramingMode;
}

export interface ExportSettings {
  resolution: ExportResolution;
  quality: ExportQuality;
  format: ExportFormat;
  aspectRatio: AspectRatioOption;
  framingMode: FramingMode;
  focusX: number;
  topFocusX?: number;
  bottomFocusX?: number;
  offsetY?: number; // -100..100 default 0
  topOffsetY?: number;
  bottomOffsetY?: number;
  zoom?: number;
  topZoom?: number;
  bottomZoom?: number;
  punchInZoom?: boolean;
  splitDivider?: boolean;
  splitGapPx?: number;
  cinemaVignette?: boolean;
  headroomPct?: number; // 15..28% safe headroom above detected faces
  detectedSpeakerCount?: number;
  splitForced?: boolean;
  framingSegments: FramingSegment[];
  cueTransitionMode?: CueTransitionMode;
  speakerHoldSec?: number; // 0.6..4.0s hold window before switching speakers
  lowConfidenceFallback?: LowConfidenceFallback; // behavior when face confidence drops
  safeZonePreset?: SafeZonePlatform;
  stripSourceBars?: boolean;
  sourceCropRect?: SourceCropBounds | null;
  beatSyncPunchIn?: boolean;
  loudnessNormalize?: boolean;
  lutPreset?: LutPresetId;
  encoderPreference?: EncoderPreference;
}

export interface EvaluatedFraming {
  framingMode: FramingMode;
  focusX: number;
  topFocusX: number;
  bottomFocusX: number;
  offsetY: number;
  topOffsetY: number;
  bottomOffsetY: number;
  zoom: number;
  effectiveZoom: number; // includes live punch-in zoom curve
  topZoom: number;
  bottomZoom: number;
  punchInZoom: boolean;
  splitDivider: boolean;
  splitGapPx: number;
  cinemaVignette: boolean;
  confidence?: number;
  detectedSpeakerCount?: number;
  splitForced?: boolean;
  splitAutoDowngraded?: boolean;
  cropPositionPct: number;
  activeSegmentId: string | null;
  isDynamic: boolean;
}

export interface BestFramingPreset {
  id: BestFramingPresetId;
  label: string;
  description: string;
  aspectRatio: AspectRatioOption;
  framingMode: FramingMode;
  focusX: number;
  topFocusX: number;
  bottomFocusX: number;
  offsetY: number;
  topOffsetY: number;
  bottomOffsetY: number;
  zoom: number;
  topZoom: number;
  bottomZoom: number;
  punchInZoom: boolean;
  splitDivider: boolean;
  splitGapPx: number;
  cinemaVignette: boolean;
  headroomPct: number;
  safeZonePreset: SafeZonePlatform;
  cueTransitionMode: CueTransitionMode;
  splitForced?: boolean;
}

export const BEST_FRAMING_PRESETS: BestFramingPreset[] = [
  {
    id: 'podcast-2up',
    label: 'Podcast 2-Up',
    description: 'Editorial split · Divider + subtle gap · Dual pane zoom',
    aspectRatio: '9:16',
    framingMode: 'split',
    focusX: 50,
    topFocusX: 25,
    bottomFocusX: 75,
    offsetY: 0,
    topOffsetY: -6,
    bottomOffsetY: -6,
    zoom: 1,
    topZoom: 1.06,
    bottomZoom: 1.06,
    punchInZoom: false,
    splitDivider: true,
    splitGapPx: 4,
    cinemaVignette: false,
    headroomPct: 16,
    safeZonePreset: 'reels',
    cueTransitionMode: 'ease-in-out',
    splitForced: true,
  },
  {
    id: 'solo-speaker',
    label: 'Solo Speaker',
    description: 'Smart crop · Gentle 1.0→1.08× hook zoom · Headroom guard',
    aspectRatio: '9:16',
    framingMode: 'crop',
    focusX: 50,
    topFocusX: 25,
    bottomFocusX: 75,
    offsetY: -6,
    topOffsetY: 0,
    bottomOffsetY: 0,
    zoom: 1,
    topZoom: 1,
    bottomZoom: 1,
    punchInZoom: true,
    splitDivider: false,
    splitGapPx: 0,
    cinemaVignette: false,
    headroomPct: 16,
    safeZonePreset: 'reels',
    cueTransitionMode: 'ease-in-out',
    splitForced: false,
  },
  {
    id: 'screen-plus-face',
    label: 'Screen + Face',
    description: 'Cinema blur-fit · Vignette backdrop · Shorts safe-zone',
    aspectRatio: '9:16',
    framingMode: 'blur-fit',
    focusX: 50,
    topFocusX: 25,
    bottomFocusX: 75,
    offsetY: -10,
    topOffsetY: 0,
    bottomOffsetY: 0,
    zoom: 1,
    topZoom: 1,
    bottomZoom: 1,
    punchInZoom: false,
    splitDivider: false,
    splitGapPx: 0,
    cinemaVignette: true,
    headroomPct: 15,
    safeZonePreset: 'shorts',
    cueTransitionMode: 'smooth',
    splitForced: false,
  },
];

export interface ExportPreset {
  id: string;
  label: string;
  description: string;
  settings: Pick<ExportSettings, 'resolution' | 'quality' | 'format' | 'aspectRatio' | 'framingMode'>;
}

export const ASPECT_RATIO_OPTIONS: {
  value: AspectRatioOption;
  label: string;
  shortLabel: string;
  ratio: number | null;
}[] = [
  { value: 'original', label: '16:9 / Original', shortLabel: 'Original', ratio: null },
  { value: '9:16', label: '9:16 Shorts / Reels', shortLabel: '9:16', ratio: 9 / 16 },
  { value: '4:5', label: '4:5 Portrait', shortLabel: '4:5', ratio: 4 / 5 },
  { value: '1:1', label: '1:1 Square', shortLabel: '1:1', ratio: 1 },
];

export const EXPORT_PRESETS: ExportPreset[] = [
  {
    id: 'balanced-mp4',
    label: 'Balanced MP4',
    description: 'Original frame · Medium quality · H.264',
    settings: {
      resolution: 'original',
      quality: 'medium',
      format: 'mp4',
      aspectRatio: 'original',
      framingMode: 'crop',
    },
  },
  {
    id: 'draft-720p',
    label: '720p Draft (Fast)',
    description: '9:16 vertical · 720×1280 · Fast local',
    settings: {
      resolution: '720p',
      quality: 'low',
      format: 'mp4',
      aspectRatio: '9:16',
      framingMode: 'crop',
    },
  },
  {
    id: 'shorts-reels-916',
    label: 'Shorts / Reels 9:16',
    description: '9:16 vertical · 1080×1920 · MP4',
    settings: {
      resolution: '1080p',
      quality: 'medium',
      format: 'mp4',
      aspectRatio: '9:16',
      framingMode: 'crop',
    },
  },
  {
    id: 'high-quality-mp4',
    label: 'High Quality',
    description: 'Original frame · High quality · H.264',
    settings: {
      resolution: 'original',
      quality: 'high',
      format: 'mp4',
      aspectRatio: 'original',
      framingMode: 'crop',
    },
  },
  {
    id: 'compact-480p',
    label: 'Compact 480p',
    description: '480p max · Small file · MP4',
    settings: {
      resolution: '480p',
      quality: 'low',
      format: 'mp4',
      aspectRatio: 'original',
      framingMode: 'crop',
    },
  },
  {
    id: 'webm-stream',
    label: 'WebM (VP8)',
    description: '720p max · Medium quality · WebM',
    settings: {
      resolution: '720p',
      quality: 'medium',
      format: 'webm',
      aspectRatio: 'original',
      framingMode: 'crop',
    },
  },
];

export const RESOLUTION_OPTIONS: { value: ExportResolution; label: string }[] = [
  { value: 'original', label: 'Original Resolution' },
  { value: '1080p', label: '1080p (Full HD)' },
  { value: '720p', label: '720p (HD)' },
  { value: '480p', label: '480p (SD)' },
  { value: '360p', label: '360p (Compact)' },
];

export const QUALITY_OPTIONS: { value: ExportQuality; label: string; hint: string }[] = [
  { value: 'high', label: 'High', hint: 'Larger file, sharper detail' },
  { value: 'medium', label: 'Medium', hint: 'Balanced size & clarity' },
  { value: 'low', label: 'Low', hint: 'Smallest file, faster encode' },
];

export const FORMAT_OPTIONS: { value: ExportFormat; label: string; mimeType: string }[] = [
  { value: 'mp4', label: 'MP4 (H.264 / AAC)', mimeType: 'video/mp4' },
  { value: 'webm', label: 'WebM (VP8 / Vorbis)', mimeType: 'video/webm' },
  { value: 'mov', label: 'MOV (QuickTime)', mimeType: 'video/quicktime' },
  { value: 'mkv', label: 'MKV (Matroska)', mimeType: 'video/x-matroska' },
];

function clampPct(value: number): number {
  return Math.min(100, Math.max(0, Number.isFinite(value) ? value : 50));
}

function clampOffsetY(value: number | undefined): number {
  return Math.min(100, Math.max(-100, Number.isFinite(value) ? Number(value) : 0));
}

export function clampZoom(value: number | undefined): number {
  return Math.min(1.35, Math.max(1, Number.isFinite(value) ? Number(value) : 1));
}

export function clampGapPx(value: number | undefined): number {
  return Math.min(12, Math.max(0, Number.isFinite(value) ? Math.round(Number(value)) : 0));
}

export function clampHeadroomPct(value: number | undefined): number {
  return Math.min(28, Math.max(MIN_HEADROOM_PCT, Number.isFinite(value) ? Math.round(Number(value)) : 16));
}

export function clampSpeakerHoldSec(value: number | undefined): number {
  if (!Number.isFinite(value)) return DEFAULT_SPEAKER_HOLD_SEC;
  return Math.round(Math.min(4, Math.max(0.6, Number(value))) * 10) / 10;
}

/**
 * Clamps solo-crop focusX inside [marginPct, 100 - marginPct] so a speaker's
 * nose, chin, or mic never hugs the left/right frame border.
 */
export function clampCropFocusXWithSafeMargin(
  value: number,
  marginPct = HORIZONTAL_SAFE_MARGIN_PCT
): number {
  const safe = clampPct(value);
  const margin = Math.min(25, Math.max(0, marginPct));
  return Math.round(Math.min(100 - margin, Math.max(margin, safe)));
}

/**
 * Ensures Editorial Split panes never collapse onto the exact same horizontal/vertical crop.
 */
export function clampSplitPaneSeparation(
  topFocusX: number,
  bottomFocusX: number,
  topOffsetY = 0,
  bottomOffsetY = 0
): { topFocusX: number; bottomFocusX: number } {
  const safeTop = Math.round(clampPct(topFocusX));
  const safeBot = Math.round(clampPct(bottomFocusX));
  const dx = Math.abs(safeBot - safeTop);
  const dy = Math.abs(clampOffsetY(bottomOffsetY) - clampOffsetY(topOffsetY));
  if (dx >= MIN_SPLIT_SEPARATION_PCT || dy >= 14) {
    return { topFocusX: safeTop, bottomFocusX: safeBot };
  }
  const mid = (safeTop + safeBot) / 2;
  const halfGap = MIN_SPLIT_SEPARATION_PCT / 2;
  const left = Math.round(Math.max(0, Math.min(100 - MIN_SPLIT_SEPARATION_PCT, mid - halfGap)));
  const right = Math.round(Math.min(100, left + MIN_SPLIT_SEPARATION_PCT));
  return safeTop <= safeBot
    ? { topFocusX: left, bottomFocusX: right }
    : { topFocusX: right, bottomFocusX: left };
}

/**
 * Strict Split Gate shared across Edit Clip, Reels Feed, ClipManifest, and FFmpeg export.
 * Never allows Editorial Split unless at least 2 distinct speakers are detected OR the user
 * explicitly forced Split manually. Also guards legacy degenerate split configs where both
 * panes overlap identically.
 */
export function resolveEffectiveFramingMode(opts: {
  requestedMode: FramingMode;
  topFocusX: number;
  bottomFocusX: number;
  topOffsetY?: number;
  bottomOffsetY?: number;
  detectedSpeakerCount?: number;
  splitForced?: boolean;
}): { mode: FramingMode; splitAutoDowngraded: boolean } {
  if (opts.requestedMode !== 'split') {
    return { mode: opts.requestedMode, splitAutoDowngraded: false };
  }
  if (opts.splitForced === true) {
    return { mode: 'split', splitAutoDowngraded: false };
  }
  if (opts.detectedSpeakerCount !== undefined && opts.detectedSpeakerCount < 2) {
    return { mode: 'crop', splitAutoDowngraded: true };
  }
  const dx = Math.abs(clampPct(opts.bottomFocusX) - clampPct(opts.topFocusX));
  const dy = Math.abs(clampOffsetY(opts.bottomOffsetY) - clampOffsetY(opts.topOffsetY));
  if (dx < MIN_SPLIT_SEPARATION_PCT && dy < 12) {
    return { mode: 'crop', splitAutoDowngraded: true };
  }
  return { mode: 'split', splitAutoDowngraded: false };
}

function roundTwo(value: number): number {
  return Math.round(value * 100) / 100;
}

export function findMatchingPresetId(settings: ExportSettings): string | null {
  const match = EXPORT_PRESETS.find(
    (p) =>
      p.settings.resolution === settings.resolution &&
      p.settings.quality === settings.quality &&
      p.settings.format === settings.format &&
      p.settings.aspectRatio === settings.aspectRatio
  );
  return match ? match.id : null;
}

export function getMimeTypeForFormat(format: ExportFormat): string {
  return FORMAT_OPTIONS.find((f) => f.value === format)?.mimeType ?? 'video/mp4';
}

export function getTargetDimensions(
  aspectRatio: AspectRatioOption,
  resolution: ExportResolution
): { width: number; height: number } | null {
  if (aspectRatio === 'original') return null;

  const baseWidthMap: Record<ExportResolution, number> = {
    original: 1080,
    '1080p': 1080,
    '720p': 720,
    '480p': 480,
    '360p': 360,
  };
  const width = baseWidthMap[resolution];

  const makeEven = (n: number) => Math.max(2, Math.floor(n / 2) * 2);

  if (aspectRatio === '9:16') {
    return { width, height: makeEven((width * 16) / 9) };
  }
  if (aspectRatio === '4:5') {
    return { width, height: makeEven((width * 5) / 4) };
  }
  return { width, height: width };
}

export function focusXToCropPositionPct(
  focusX: number,
  videoWidth: number,
  videoHeight: number,
  aspectRatio: AspectRatioOption
): number {
  const safeFocus = clampPct(focusX);
  if (aspectRatio === 'original' || videoWidth <= 0 || videoHeight <= 0) {
    return Math.round(safeFocus);
  }
  const targetRatio = ASPECT_RATIO_OPTIONS.find((opt) => opt.value === aspectRatio)?.ratio;
  if (!targetRatio) return Math.round(safeFocus);

  const sourceRatio = videoWidth / videoHeight;
  if (sourceRatio <= targetRatio + 0.005) {
    return 50;
  }

  const cropWidthRatio = targetRatio / sourceRatio;
  const focusRatio = safeFocus / 100;
  const panRatio = Math.min(
    1,
    Math.max(0, (focusRatio - cropWidthRatio / 2) / (1 - cropWidthRatio))
  );
  return Math.round(panRatio * 100);
}

/**
 * Converts a split-pane horizontal focus center (0..100) into CSS object-position X%
 * matching FFmpeg buildSplitHalfFilter and SplitScreenPreview exactly.
 */
export function splitFocusXToCropPositionPct(
  focusX: number,
  videoWidth: number,
  videoHeight: number,
  aspectRatio: AspectRatioOption
): number {
  const safeFocus = clampPct(focusX);
  if (aspectRatio === 'original' || videoWidth <= 0 || videoHeight <= 0) {
    return Math.round(safeFocus);
  }
  const targetRatio = ASPECT_RATIO_OPTIONS.find((opt) => opt.value === aspectRatio)?.ratio;
  if (!targetRatio) return Math.round(safeFocus);

  const halfPaneRatio = targetRatio * 2;
  const sourceRatio = videoWidth / videoHeight;
  if (sourceRatio <= halfPaneRatio + 0.005) {
    return 50;
  }

  const paneWidthRatio = halfPaneRatio / sourceRatio;
  const focusRatio = safeFocus / 100;
  const panRatio = Math.min(
    1,
    Math.max(0, (focusRatio - paneWidthRatio / 2) / (1 - paneWidthRatio))
  );
  return Math.round(panRatio * 100);
}

export function fitSegmentsToTrimRange(
  segments: FramingSegment[],
  trimStart: number,
  trimEnd: number,
  fallbackFocusX = 50,
  fallbackMode: FramingMode = 'crop',
  fallbackOffsetY = 0
): FramingSegment[] {
  const safeStart = roundTwo(Math.max(0, trimStart));
  const safeEnd = roundTwo(Math.max(safeStart, trimEnd));
  if (safeEnd <= safeStart) return [];

  if (!segments || segments.length === 0) {
    return [
      {
        id: 'seg-1',
        startSec: safeStart,
        endSec: safeEnd,
        focusX: Math.round(clampPct(fallbackFocusX)),
        topFocusX: 25,
        bottomFocusX: 75,
        offsetY: Math.round(clampOffsetY(fallbackOffsetY)),
        mode: fallbackMode,
      },
    ];
  }

  if (segments.length === 1) {
    return [
      {
        ...segments[0],
        startSec: safeStart,
        endSec: safeEnd,
        focusX: Math.round(clampPct(segments[0].focusX)),
        topFocusX: Math.round(clampPct(segments[0].topFocusX ?? 25)),
        bottomFocusX: Math.round(clampPct(segments[0].bottomFocusX ?? 75)),
        offsetY: Math.round(clampOffsetY(segments[0].offsetY)),
      },
    ];
  }

  const sorted = [...segments]
    .sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec)
    .map((seg) => ({
      ...seg,
      startSec: roundTwo(Math.max(safeStart, Math.min(safeEnd, seg.startSec))),
      endSec: roundTwo(Math.max(safeStart, Math.min(safeEnd, seg.endSec))),
      focusX: Math.round(clampPct(seg.focusX)),
      topFocusX: Math.round(clampPct(seg.topFocusX ?? 25)),
      bottomFocusX: Math.round(clampPct(seg.bottomFocusX ?? 75)),
      offsetY: Math.round(clampOffsetY(seg.offsetY)),
    }))
    .filter((seg) => seg.endSec - seg.startSec >= 0.05);

  if (sorted.length === 0) {
    return [
      {
        id: 'seg-1',
        startSec: safeStart,
        endSec: safeEnd,
        focusX: Math.round(clampPct(fallbackFocusX)),
        mode: fallbackMode,
      },
    ];
  }

  const contiguous: FramingSegment[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const curr = sorted[i];
    const startSec = i === 0 ? safeStart : contiguous[i - 1].endSec;
    const endSec = i === sorted.length - 1 ? safeEnd : Math.max(startSec + 0.05, curr.endSec);
    if (endSec - startSec >= 0.05) {
      contiguous.push({
        ...curr,
        startSec: roundTwo(startSec),
        endSec: roundTwo(Math.min(safeEnd, endSec)),
      });
    }
  }

  if (contiguous.length === 0) {
    return [
      {
        id: 'seg-1',
        startSec: safeStart,
        endSec: safeEnd,
        focusX: Math.round(clampPct(fallbackFocusX)),
        mode: fallbackMode,
      },
    ];
  }

  contiguous[0] = { ...contiguous[0], startSec: safeStart };
  contiguous[contiguous.length - 1] = {
    ...contiguous[contiguous.length - 1],
    endSec: safeEnd,
  };

  return contiguous;
}

export function evaluateFramingAtTime(
  timeSec: number,
  settings: ExportSettings,
  videoWidth = 0,
  videoHeight = 0
): EvaluatedFraming {
  const segments = settings.framingSegments;
  const safeTime = Number.isFinite(timeSec) ? timeSec : 0;

  if (!segments || segments.length === 0) {
    const rawFocusX = Math.round(clampPct(settings.focusX));
    const rawTopX = Math.round(clampPct(settings.topFocusX ?? 25));
    const rawBotX = Math.round(clampPct(settings.bottomFocusX ?? 75));
    const offsetY = Math.round(clampOffsetY(settings.offsetY));
    const topOffsetY = Math.round(clampOffsetY(settings.topOffsetY));
    const bottomOffsetY = Math.round(clampOffsetY(settings.bottomOffsetY));
    const resolved = resolveEffectiveFramingMode({
      requestedMode: settings.framingMode,
      topFocusX: rawTopX,
      bottomFocusX: rawBotX,
      topOffsetY,
      bottomOffsetY,
      detectedSpeakerCount: settings.detectedSpeakerCount,
      splitForced: settings.splitForced,
    });
    const focusX =
      resolved.mode === 'crop' && settings.aspectRatio !== 'original'
        ? clampCropFocusXWithSafeMargin(rawFocusX)
        : rawFocusX;
    const separated =
      resolved.mode === 'split'
        ? clampSplitPaneSeparation(rawTopX, rawBotX, topOffsetY, bottomOffsetY)
        : { topFocusX: rawTopX, bottomFocusX: rawBotX };
    const zoom = clampZoom(settings.zoom);
    const punchInZoom = Boolean(settings.punchInZoom);
    const punchFactor = punchInZoom ? 1 + 0.08 * Math.min(1, Math.max(0, safeTime / 2.2)) : 1;
    return {
      framingMode: resolved.mode,
      focusX,
      topFocusX: separated.topFocusX,
      bottomFocusX: separated.bottomFocusX,
      offsetY,
      topOffsetY,
      bottomOffsetY,
      zoom,
      effectiveZoom: Math.min(1.38, zoom * punchFactor),
      topZoom: clampZoom(settings.topZoom),
      bottomZoom: clampZoom(settings.bottomZoom),
      punchInZoom,
      splitDivider: settings.splitDivider ?? true,
      splitGapPx: clampGapPx(settings.splitGapPx ?? (resolved.mode === 'split' ? 4 : 0)),
      cinemaVignette: Boolean(settings.cinemaVignette),
      detectedSpeakerCount: settings.detectedSpeakerCount,
      splitForced: settings.splitForced,
      splitAutoDowngraded: resolved.splitAutoDowngraded,
      cropPositionPct: focusXToCropPositionPct(focusX, videoWidth, videoHeight, settings.aspectRatio),
      activeSegmentId: null,
      isDynamic: false,
    };
  }

  const sorted = [...segments].sort((a, b) => a.startSec - b.startSec);
  const transitionMode: CueTransitionMode = settings.cueTransitionMode ?? 'step';

  let active = sorted[0];
  if (safeTime >= sorted[sorted.length - 1].startSec) {
    active = sorted[sorted.length - 1];
  } else {
    for (let i = 0; i < sorted.length; i++) {
      const seg = sorted[i];
      if (safeTime >= seg.startSec && safeTime < seg.endSec) {
        active = seg;
        break;
      }
    }
  }

  const rawTopX = Math.round(clampPct(active.topFocusX ?? settings.topFocusX ?? 25));
  const rawBotX = Math.round(clampPct(active.bottomFocusX ?? settings.bottomFocusX ?? 75));
  const topOffsetY = Math.round(clampOffsetY(active.topOffsetY ?? settings.topOffsetY));
  const bottomOffsetY = Math.round(clampOffsetY(active.bottomOffsetY ?? settings.bottomOffsetY));
  const activeSpeakerCount = active.detectedSpeakerCount ?? settings.detectedSpeakerCount;
  const activeSplitForced = active.splitForced ?? settings.splitForced;
  const resolved = resolveEffectiveFramingMode({
    requestedMode: active.mode,
    topFocusX: rawTopX,
    bottomFocusX: rawBotX,
    topOffsetY,
    bottomOffsetY,
    detectedSpeakerCount: activeSpeakerCount,
    splitForced: activeSplitForced,
  });
  const separated =
    resolved.mode === 'split'
      ? clampSplitPaneSeparation(rawTopX, rawBotX, topOffsetY, bottomOffsetY)
      : { topFocusX: rawTopX, bottomFocusX: rawBotX };

  let focusX = clampPct(active.focusX);

  if (
    (transitionMode === 'smooth' || transitionMode === 'ease-in-out') &&
    sorted.length > 1 &&
    resolved.mode === 'crop'
  ) {
    const activeIdx = sorted.findIndex((s) => s.id === active.id);
    const next = activeIdx >= 0 && activeIdx < sorted.length - 1 ? sorted[activeIdx + 1] : null;
    if (next && !next.isSceneCut && Math.abs(next.focusX - active.focusX) < 18) {
      const nextResolved = resolveEffectiveFramingMode({
        requestedMode: next.mode,
        topFocusX: next.topFocusX ?? settings.topFocusX ?? 25,
        bottomFocusX: next.bottomFocusX ?? settings.bottomFocusX ?? 75,
        topOffsetY: next.topOffsetY ?? settings.topOffsetY,
        bottomOffsetY: next.bottomOffsetY ?? settings.bottomOffsetY,
        detectedSpeakerCount: next.detectedSpeakerCount ?? settings.detectedSpeakerCount,
        splitForced: next.splitForced ?? settings.splitForced,
      });
      if (nextResolved.mode === 'crop') {
        const segLen = active.endSec - active.startSec;
        const transitionWindow = Math.min(0.85, segLen * 0.42);
        const rampStart = active.endSec - transitionWindow;
        if (safeTime > rampStart && transitionWindow >= 0.05) {
          const rawAlpha = Math.min(1, Math.max(0, (safeTime - rampStart) / transitionWindow));
          const alpha =
            transitionMode === 'ease-in-out'
              ? rawAlpha * rawAlpha * (3 - 2 * rawAlpha)
              : rawAlpha;
          focusX = clampPct(active.focusX + (next.focusX - active.focusX) * alpha);
        }
      }
    }
  }

  const zoom = clampZoom(active.zoom ?? settings.zoom);
  const punchInZoom = Boolean(active.punchInZoom ?? settings.punchInZoom);
  const localT = Math.max(0, safeTime - active.startSec);
  const segSpan = Math.max(0.5, active.endSec - active.startSec);
  const punchRampDur = Math.min(2.4, Math.max(0.8, segSpan * 0.65));
  const punchRaw = Math.min(1, localT / punchRampDur);
  const punchEased = 1 - Math.pow(1 - punchRaw, 2); // gentle ease-out 1.00 -> 1.08
  const punchFactor = punchInZoom ? 1 + 0.08 * punchEased : 1;

  const roundedFocusX =
    resolved.mode === 'crop' && settings.aspectRatio !== 'original'
      ? clampCropFocusXWithSafeMargin(focusX)
      : Math.round(focusX);
  return {
    framingMode: resolved.mode,
    focusX: roundedFocusX,
    topFocusX: separated.topFocusX,
    bottomFocusX: separated.bottomFocusX,
    offsetY: Math.round(clampOffsetY(active.offsetY ?? settings.offsetY)),
    topOffsetY,
    bottomOffsetY,
    zoom,
    effectiveZoom: Math.min(1.38, zoom * punchFactor),
    topZoom: clampZoom(active.topZoom ?? settings.topZoom),
    bottomZoom: clampZoom(active.bottomZoom ?? settings.bottomZoom),
    punchInZoom,
    splitDivider: active.splitDivider ?? settings.splitDivider ?? true,
    splitGapPx: clampGapPx(
      active.splitGapPx ?? settings.splitGapPx ?? (resolved.mode === 'split' ? 4 : 0)
    ),
    cinemaVignette: Boolean(active.cinemaVignette ?? settings.cinemaVignette),
    confidence: active.confidence,
    detectedSpeakerCount: activeSpeakerCount,
    splitForced: activeSplitForced,
    splitAutoDowngraded: resolved.splitAutoDowngraded,
    cropPositionPct: focusXToCropPositionPct(
      roundedFocusX,
      videoWidth,
      videoHeight,
      settings.aspectRatio
    ),
    activeSegmentId: active.id,
    isDynamic: sorted.length > 1,
  };
}

interface RelativeSegment {
  relStart: number;
  relEnd: number;
  mode: FramingMode;
  focusRatio: number;
  topFocusRatio: number;
  bottomFocusRatio: number;
  offsetYNorm: number; // -1..1
  topOffsetYNorm: number;
  bottomOffsetYNorm: number;
  zoom: number;
  topZoom: number;
  bottomZoom: number;
  punchInZoom: boolean;
  splitDivider: boolean;
  splitGapPx: number;
  cinemaVignette: boolean;
  isSceneCut?: boolean;
}

function buildRelativeSegments(
  startSeconds: number,
  durationSeconds: number,
  settings: ExportSettings
): RelativeSegment[] {
  const clipEnd = startSeconds + durationSeconds;
  const raw = settings.framingSegments ?? [];

  if (raw.length === 0) {
    const rawTopX = clampPct(settings.topFocusX ?? 25);
    const rawBotX = clampPct(settings.bottomFocusX ?? 75);
    const resolved = resolveEffectiveFramingMode({
      requestedMode: settings.framingMode,
      topFocusX: rawTopX,
      bottomFocusX: rawBotX,
      topOffsetY: settings.topOffsetY,
      bottomOffsetY: settings.bottomOffsetY,
      detectedSpeakerCount: settings.detectedSpeakerCount,
      splitForced: settings.splitForced,
    });
    const sep =
      resolved.mode === 'split'
        ? clampSplitPaneSeparation(rawTopX, rawBotX, settings.topOffsetY, settings.bottomOffsetY)
        : { topFocusX: rawTopX, bottomFocusX: rawBotX };
    return [
      {
        relStart: 0,
        relEnd: durationSeconds,
        mode: resolved.mode,
        focusRatio:
          (resolved.mode === 'crop' && settings.aspectRatio !== 'original'
            ? clampCropFocusXWithSafeMargin(settings.focusX)
            : clampPct(settings.focusX)) / 100,
        topFocusRatio: sep.topFocusX / 100,
        bottomFocusRatio: sep.bottomFocusX / 100,
        offsetYNorm: clampOffsetY(settings.offsetY) / 100,
        topOffsetYNorm: clampOffsetY(settings.topOffsetY) / 100,
        bottomOffsetYNorm: clampOffsetY(settings.bottomOffsetY) / 100,
        zoom: clampZoom(settings.zoom),
        topZoom: clampZoom(settings.topZoom),
        bottomZoom: clampZoom(settings.bottomZoom),
        punchInZoom: Boolean(settings.punchInZoom),
        splitDivider: settings.splitDivider ?? true,
        splitGapPx: clampGapPx(settings.splitGapPx ?? (resolved.mode === 'split' ? 4 : 0)),
        cinemaVignette: Boolean(settings.cinemaVignette),
      },
    ];
  }

  const sorted = [...raw]
    .sort((a, b) => a.startSec - b.startSec)
    .map((seg) => {
      const rawTopX = clampPct(seg.topFocusX ?? settings.topFocusX ?? 25);
      const rawBotX = clampPct(seg.bottomFocusX ?? settings.bottomFocusX ?? 75);
      const topOff = clampOffsetY(seg.topOffsetY ?? settings.topOffsetY);
      const botOff = clampOffsetY(seg.bottomOffsetY ?? settings.bottomOffsetY);
      const resolved = resolveEffectiveFramingMode({
        requestedMode: seg.mode,
        topFocusX: rawTopX,
        bottomFocusX: rawBotX,
        topOffsetY: topOff,
        bottomOffsetY: botOff,
        detectedSpeakerCount: seg.detectedSpeakerCount ?? settings.detectedSpeakerCount,
        splitForced: seg.splitForced ?? settings.splitForced,
      });
      const sep =
        resolved.mode === 'split'
          ? clampSplitPaneSeparation(rawTopX, rawBotX, topOff, botOff)
          : { topFocusX: rawTopX, bottomFocusX: rawBotX };
      return {
        relStart: Math.max(0, Math.min(durationSeconds, seg.startSec - startSeconds)),
        relEnd: Math.max(0, Math.min(durationSeconds, seg.endSec - startSeconds)),
        mode: resolved.mode,
        focusRatio:
          (resolved.mode === 'crop' && settings.aspectRatio !== 'original'
            ? clampCropFocusXWithSafeMargin(seg.focusX)
            : clampPct(seg.focusX)) / 100,
        topFocusRatio: sep.topFocusX / 100,
        bottomFocusRatio: sep.bottomFocusX / 100,
        offsetYNorm: clampOffsetY(seg.offsetY ?? settings.offsetY) / 100,
        topOffsetYNorm: topOff / 100,
        bottomOffsetYNorm: botOff / 100,
        zoom: clampZoom(seg.zoom ?? settings.zoom),
        topZoom: clampZoom(seg.topZoom ?? settings.topZoom),
        bottomZoom: clampZoom(seg.bottomZoom ?? settings.bottomZoom),
        punchInZoom: Boolean(seg.punchInZoom ?? settings.punchInZoom),
        splitDivider: seg.splitDivider ?? settings.splitDivider ?? true,
        splitGapPx: clampGapPx(
          seg.splitGapPx ?? settings.splitGapPx ?? (resolved.mode === 'split' ? 4 : 0)
        ),
        cinemaVignette: Boolean(seg.cinemaVignette ?? settings.cinemaVignette),
        ...(seg.isSceneCut ? { isSceneCut: true } : {}),
      };
    })
    .filter((seg) => seg.relEnd - seg.relStart >= 0.04);

  if (sorted.length === 0) {
    const fallback = raw.find((s) => startSeconds >= s.startSec && startSeconds <= s.endSec) ?? raw[0];
    const rawTopX = clampPct(fallback ? (fallback.topFocusX ?? settings.topFocusX ?? 25) : 25);
    const rawBotX = clampPct(fallback ? (fallback.bottomFocusX ?? settings.bottomFocusX ?? 75) : 75);
    const topOff = clampOffsetY(fallback?.topOffsetY ?? settings.topOffsetY);
    const botOff = clampOffsetY(fallback?.bottomOffsetY ?? settings.bottomOffsetY);
    const resolved = resolveEffectiveFramingMode({
      requestedMode: fallback ? fallback.mode : settings.framingMode,
      topFocusX: rawTopX,
      bottomFocusX: rawBotX,
      topOffsetY: topOff,
      bottomOffsetY: botOff,
      detectedSpeakerCount: fallback?.detectedSpeakerCount ?? settings.detectedSpeakerCount,
      splitForced: fallback?.splitForced ?? settings.splitForced,
    });
    const sep =
      resolved.mode === 'split'
        ? clampSplitPaneSeparation(rawTopX, rawBotX, topOff, botOff)
        : { topFocusX: rawTopX, bottomFocusX: rawBotX };
    return [
      {
        relStart: 0,
        relEnd: durationSeconds,
        mode: resolved.mode,
        focusRatio:
          (resolved.mode === 'crop' && settings.aspectRatio !== 'original'
            ? clampCropFocusXWithSafeMargin(fallback ? fallback.focusX : settings.focusX)
            : clampPct(fallback ? fallback.focusX : settings.focusX)) / 100,
        topFocusRatio: sep.topFocusX / 100,
        bottomFocusRatio: sep.bottomFocusX / 100,
        offsetYNorm: clampOffsetY(fallback?.offsetY ?? settings.offsetY) / 100,
        topOffsetYNorm: topOff / 100,
        bottomOffsetYNorm: botOff / 100,
        zoom: clampZoom(fallback?.zoom ?? settings.zoom),
        topZoom: clampZoom(fallback?.topZoom ?? settings.topZoom),
        bottomZoom: clampZoom(fallback?.bottomZoom ?? settings.bottomZoom),
        punchInZoom: Boolean(fallback?.punchInZoom ?? settings.punchInZoom),
        splitDivider: fallback?.splitDivider ?? settings.splitDivider ?? true,
        splitGapPx: clampGapPx(
          fallback?.splitGapPx ?? settings.splitGapPx ?? (resolved.mode === 'split' ? 4 : 0)
        ),
        cinemaVignette: Boolean(fallback?.cinemaVignette ?? settings.cinemaVignette),
      },
    ];
  }

  sorted[0].relStart = 0;
  for (let i = 1; i < sorted.length; i++) {
    sorted[i].relStart = sorted[i - 1].relEnd;
  }
  sorted[sorted.length - 1].relEnd = Math.max(sorted[sorted.length - 1].relStart, durationSeconds);

  void clipEnd;
  return sorted;
}

function buildDynamicOffsetYExpr(segments: RelativeSegment[]): string {
  const isConstant = segments.every(
    (s) => Math.abs(s.offsetYNorm - segments[0].offsetYNorm) < 0.001
  );
  if (segments.length <= 1 || isConstant) {
    return segments[0].offsetYNorm.toFixed(4);
  }
  let expr = segments[segments.length - 1].offsetYNorm.toFixed(4);
  for (let i = segments.length - 2; i >= 0; i--) {
    const boundary = segments[i].relEnd.toFixed(3);
    expr = `if(lt(t,${boundary}),${segments[i].offsetYNorm.toFixed(4)},${expr})`;
  }
  return `min(1,max(-1,${expr}))`;
}

function buildDynamicFocusExpr(
  segments: RelativeSegment[],
  transitionMode: CueTransitionMode,
  field: 'focusRatio' | 'topFocusRatio' | 'bottomFocusRatio' = 'focusRatio',
  requiredMode: FramingMode = 'crop'
): string {
  const isConstant = segments.every(
    (s) => Math.abs(s[field] - segments[0][field]) < 0.001
  );
  if (segments.length <= 1 || isConstant) {
    return segments[0][field].toFixed(4);
  }

  const segExprs: string[] = [];
  for (let i = 0; i < segments.length - 1; i++) {
    const curr = segments[i];
    const next = segments[i + 1];
    const segLen = curr.relEnd - curr.relStart;
    const delta = next[field] - curr[field];

    if (
      !next.isSceneCut &&
      Math.abs(delta) < 0.18 &&
      (transitionMode === 'smooth' || transitionMode === 'ease-in-out') &&
      curr.mode === requiredMode &&
      next.mode === requiredMode &&
      Math.abs(delta) >= 0.001 &&
      segLen >= 0.15
    ) {
      const rampDur = Math.min(0.85, segLen * 0.42);
      const rampStart = curr.relEnd - rampDur;
      const sign = delta >= 0 ? '+' : '-';
      const uExpr = `min(1,max(0,(t-${rampStart.toFixed(3)})/${rampDur.toFixed(3)}))`;
      const easeExpr =
        transitionMode === 'ease-in-out'
          ? `(${uExpr})*(${uExpr})*(3-2*(${uExpr}))`
          : uExpr;
      segExprs.push(
        `if(lt(t,${rampStart.toFixed(3)}),${curr[field].toFixed(4)},(${curr[field].toFixed(
          4
        )}${sign}${Math.abs(delta).toFixed(4)}*(${easeExpr})))`
      );
    } else {
      segExprs.push(curr[field].toFixed(4));
    }
  }

  let expr = segments[segments.length - 1][field].toFixed(4);
  for (let i = segments.length - 2; i >= 0; i--) {
    const boundary = segments[i].relEnd.toFixed(3);
    expr = `if(lt(t,${boundary}),${segExprs[i]},${expr})`;
  }

  return `min(1,max(0,${expr}))`;
}

function buildModeEnableExpr(segments: RelativeSegment[], targetMode: FramingMode): string {
  const runs: { start: number; end: number | null }[] = [];

  for (let i = 0; i < segments.length; i++) {
    const curr = segments[i];
    const isLast = i === segments.length - 1;
    const endT = isLast ? null : curr.relEnd;
    if (curr.mode !== targetMode) continue;

    const prevRun = runs[runs.length - 1];
    if (prevRun && prevRun.end !== null && Math.abs(prevRun.end - curr.relStart) < 0.01) {
      prevRun.end = endT;
    } else {
      runs.push({ start: curr.relStart, end: endT });
    }
  }

  if (runs.length === 0) return '0';

  const clauses = runs.map((run) => {
    if (run.start <= 0.001 && run.end === null) return '1';
    if (run.start <= 0.001 && run.end !== null) return `lt(t,${run.end.toFixed(3)})`;
    if (run.end === null) return `gte(t,${run.start.toFixed(3)})`;
    return `gte(t,${run.start.toFixed(3)})*lt(t,${run.end.toFixed(3)})`;
  });

  return clauses.join('+');
}

const SMOOTH_AUDIO_ARGS = [
  '-af',
  'asetpts=PTS-STARTPTS,aresample=async=1:first_pts=0',
  '-ac',
  '2',
  '-ar',
  '48000',
  '-c:a',
  'aac',
  '-b:a',
  '128k',
] as const;

function buildSmoothVideoArgs(quality: ExportQuality, format: ExportFormat): string[] {
  if (format === 'webm') {
    const vp8Config: Record<ExportQuality, { crf: string; bitrate: string }> = {
      high: { crf: '10', bitrate: '2500k' },
      medium: { crf: '20', bitrate: '1200k' },
      low: { crf: '32', bitrate: '600k' },
    };
    const { crf, bitrate } = vp8Config[quality];
    return [
      '-sws_flags',
      'fast_bilinear',
      '-c:v',
      'libvpx',
      '-crf',
      crf,
      '-b:v',
      bitrate,
      '-r',
      '30',
      '-vsync',
      '1',
      '-g',
      '60',
      '-deadline',
      'realtime',
      '-cpu-used',
      '6',
      '-c:a',
      'libvorbis',
      '-ac',
      '2',
      '-ar',
      '48000',
    ];
  }

  const crfMap: Record<ExportQuality, string> = {
    high: '18',
    medium: '23',
    low: '28',
  };

  return [
    '-sws_flags',
    'fast_bilinear',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-crf',
    crfMap[quality],
    '-r',
    '30',
    '-vsync',
    '1',
    '-g',
    '60',
    '-keyint_min',
    '30',
    '-sc_threshold',
    '0',
    '-pix_fmt',
    'yuv420p',
    '-video_track_timescale',
    '15360',
  ];
}

function buildFramingChains(
  inputStream: string,
  startSeconds: number,
  durationSeconds: number,
  settings: ExportSettings,
  targetW: number,
  targetH: number
): { chains: string[]; outLabel: string } {
  const maxHeightMap: Record<Exclude<ExportResolution, 'original'>, number> = {
    '1080p': 1080,
    '720p': 720,
    '480p': 480,
    '360p': 360,
  };

  const ratioFractionMap: Record<Exclude<AspectRatioOption, 'original'>, { num: number; den: number }> = {
    '9:16': { num: 9, den: 16 },
    '4:5': { num: 4, den: 5 },
    '1:1': { num: 1, den: 1 },
  };

  const preCrop =
    settings.stripSourceBars &&
    settings.sourceCropRect &&
    (settings.sourceCropRect.width < settings.sourceCropRect.srcWidth ||
      settings.sourceCropRect.height < settings.sourceCropRect.srcHeight)
      ? `crop=${settings.sourceCropRect.width}:${settings.sourceCropRect.height}:${settings.sourceCropRect.x}:${settings.sourceCropRect.y}`
      : null;

  if (settings.aspectRatio === 'original') {
    const scaleFilter =
      settings.resolution === 'original'
        ? 'scale=trunc(iw/2)*2:trunc(ih/2)*2:flags=fast_bilinear'
        : `scale=-2:'trunc(min(ih,${maxHeightMap[settings.resolution]})/2)*2':flags=fast_bilinear`;
    const vf = `${preCrop ? `${preCrop},` : ''}${scaleFilter},setsar=1,fps=30,format=yuv420p`;
    return { chains: [`${inputStream}${vf}[base_v]`], outLabel: '[base_v]' };
  }

  const w = Math.max(2, Math.floor(targetW / 2) * 2);
  const h = Math.max(2, Math.floor(targetH / 2) * 2);
  const halfH = Math.max(2, Math.floor(h / 4) * 2);
  const blurW = Math.max(64, Math.floor(w / 8) * 2);
  const blurH = Math.max(64, Math.floor(h / 8) * 2);
  const relativeSegments = buildRelativeSegments(startSeconds, durationSeconds, settings);
  const hasCrop = relativeSegments.some((s) => s.mode === 'crop');
  const hasBlur = relativeSegments.some((s) => s.mode === 'blur-fit');
  const hasLetterbox = relativeSegments.some((s) => s.mode === 'letterbox');
  const hasSplit = relativeSegments.some((s) => s.mode === 'split');
  const transitionMode: CueTransitionMode = settings.cueTransitionMode ?? 'step';

  const { num, den } = ratioFractionMap[settings.aspectRatio];
  const focusExpr = buildDynamicFocusExpr(relativeSegments, transitionMode, 'focusRatio', 'crop');
  const topFocusExpr = buildDynamicFocusExpr(relativeSegments, transitionMode, 'topFocusRatio', 'split');
  const bottomFocusExpr = buildDynamicFocusExpr(
    relativeSegments,
    transitionMode,
    'bottomFocusRatio',
    'split'
  );

  const primaryCropSeg = relativeSegments.find((s) => s.mode === 'crop') ?? relativeSegments[0];
  const primarySplitSeg = relativeSegments.find((s) => s.mode === 'split') ?? relativeSegments[0];
  const hasCinemaVignette = relativeSegments.some((s) => s.mode === 'blur-fit' && s.cinemaVignette);
  const cropZoom = clampZoom(primaryCropSeg?.zoom ?? settings.zoom);
  const hasPunchIn = relativeSegments.some((s) => s.mode === 'crop' && s.punchInZoom);
  const effectiveCropZoom = Math.min(1.35, cropZoom * (hasPunchIn ? 1.06 : 1));
  const offsetYExpr = buildDynamicOffsetYExpr(relativeSegments);
  const cropOffsetYNorm = primaryCropSeg?.offsetYNorm ?? clampOffsetY(settings.offsetY) / 100;

  const cropYExpr = `trunc(min(ih-oh,max(0,((ih-oh)/2)*(1+(${cropOffsetYNorm.toFixed(4)}))))/2)*2`;
  const cropFilter = `crop=w='trunc(min(iw,ih*${num}/${den})/2/${effectiveCropZoom.toFixed(3)})*2':h='trunc(min(ih,iw*${den}/${num})/2/${effectiveCropZoom.toFixed(3)})*2':x='trunc(min(iw-ow,max(0,iw*(${focusExpr})-ow/2))/2)*2':y='${cropYExpr}'`;

  const padYExpr = `max(0,min(oh-ih,((oh-ih)/2)*(1+(${offsetYExpr}))))`;
  const overlayYExpr = `max(0,min(H-h,((H-h)/2)*(1+(${offsetYExpr}))))`;
  const letterboxFilter = `scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=fast_bilinear,setsar=1,pad=${w}:${h}:(ow-iw)/2:'${padYExpr}':black,setsar=1`;

  const buildSplitHalfFilter = (expr: string, paneZoom: number, paneOffsetYNorm: number) => {
    const safeZ = clampZoom(paneZoom).toFixed(3);
    const yNorm = Math.max(-1, Math.min(1, paneOffsetYNorm)).toFixed(4);
    return `crop=w='trunc(min(iw,ih*${w}/${halfH})/2/${safeZ})*2':h='trunc(min(ih,iw*${halfH}/${w})/2/${safeZ})*2':x='trunc(min(iw-ow,max(0,iw*(${expr})-ow/2))/2)*2':y='trunc(min(ih-oh,max(0,((ih-oh)/2)*(1+(${yNorm}))))/2)*2',scale=${w}:${halfH}:flags=fast_bilinear,setsar=1`;
  };
  const topPaneZoom = clampZoom(primarySplitSeg?.topZoom ?? settings.topZoom);
  const bottomPaneZoom = clampZoom(primarySplitSeg?.bottomZoom ?? settings.bottomZoom);
  const topPaneOffsetY = primarySplitSeg?.topOffsetYNorm ?? clampOffsetY(settings.topOffsetY) / 100;
  const bottomPaneOffsetY = primarySplitSeg?.bottomOffsetYNorm ?? clampOffsetY(settings.bottomOffsetY) / 100;
  const splitGap = clampGapPx(primarySplitSeg?.splitGapPx ?? settings.splitGapPx ?? 4);
  const showSplitDivider = primarySplitSeg?.splitDivider ?? settings.splitDivider ?? true;
  const splitDividerFilter =
    showSplitDivider && splitGap > 0
      ? `,drawbox=x=0:y=${Math.max(0, halfH - Math.ceil(splitGap / 2))}:w=${w}:h=${splitGap}:color=black@0.85:t=fill,drawbox=x=0:y=${halfH}:w=${w}:h=1:color=white@0.45:t=fill`
      : showSplitDivider
        ? `,drawbox=x=0:y=${halfH}:w=${w}:h=2:color=white@0.55:t=fill`
        : '';
  const splitPostStack = `${halfH * 2 === h ? 'setsar=1' : `scale=${w}:${h}:flags=fast_bilinear,setsar=1`}${splitDividerFilter}`;
  const blurFilterSuffix = hasCinemaVignette ? ',vignette=PI/4' : '';
  const srcPrefix = preCrop ? `${inputStream}${preCrop}[src_active];[src_active]` : inputStream;

  if (hasLetterbox && !hasCrop && !hasBlur && !hasSplit) {
    return {
      chains: [`${srcPrefix}${letterboxFilter},fps=30,format=yuv420p[base_v]`],
      outLabel: '[base_v]',
    };
  }
  if (hasCrop && !hasBlur && !hasLetterbox && !hasSplit) {
    return {
      chains: [`${srcPrefix}${cropFilter},scale=${w}:${h}:flags=fast_bilinear,setsar=1,fps=30,format=yuv420p[base_v]`],
      outLabel: '[base_v]',
    };
  }
  if (hasBlur && !hasCrop && !hasLetterbox && !hasSplit) {
    return {
      chains: [
        `${srcPrefix}split=2[bg][fg]`,
        `[bg]scale=${blurW}:${blurH}:force_original_aspect_ratio=increase:flags=fast_bilinear,crop=${blurW}:${blurH},boxblur=6:2,scale=${w}:${h}:flags=fast_bilinear,setsar=1${blurFilterSuffix}[bgblur]`,
        `[fg]scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=fast_bilinear,setsar=1[fgscaled]`,
        `[bgblur][fgscaled]overlay=(W-w)/2:'${overlayYExpr}',setsar=1,fps=30,format=yuv420p[base_v]`,
      ],
      outLabel: '[base_v]',
    };
  }
  if (hasSplit && !hasCrop && !hasBlur && !hasLetterbox) {
    return {
      chains: [
        `${srcPrefix}split=2[sp_top_in][sp_bot_in]`,
        `[sp_top_in]${buildSplitHalfFilter(topFocusExpr, topPaneZoom, topPaneOffsetY)}[sp_top]`,
        `[sp_bot_in]${buildSplitHalfFilter(bottomFocusExpr, bottomPaneZoom, bottomPaneOffsetY)}[sp_bot]`,
        `[sp_top][sp_bot]vstack=inputs=2,${splitPostStack},fps=30,format=yuv420p[base_v]`,
      ],
      outLabel: '[base_v]',
    };
  }

  const splitLabels: string[] = [];
  const chains: string[] = [];
  if (hasCrop) splitLabels.push('[crop_in]');
  if (hasBlur) splitLabels.push('[bg_in]', '[fg_in]');
  if (hasLetterbox) splitLabels.push('[lb_in]');
  if (hasSplit) splitLabels.push('[sp_top_in]', '[sp_bot_in]');

  chains.push(`${srcPrefix}split=${splitLabels.length}${splitLabels.join('')}`);

  if (hasCrop) {
    chains.push(
      `[crop_in]${cropFilter},scale=${w}:${h}:flags=fast_bilinear,setsar=1,fps=30,format=yuv420p[crop_out]`
    );
  }
  if (hasBlur) {
    chains.push(
      `[bg_in]scale=${blurW}:${blurH}:force_original_aspect_ratio=increase:flags=fast_bilinear,crop=${blurW}:${blurH},boxblur=6:2,scale=${w}:${h}:flags=fast_bilinear,setsar=1${blurFilterSuffix}[bgblur]`,
      `[fg_in]scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=fast_bilinear,setsar=1[fgscaled]`,
      `[bgblur][fgscaled]overlay=(W-w)/2:'${overlayYExpr}',setsar=1,fps=30,format=yuv420p[blur_out]`
    );
  }
  if (hasLetterbox) {
    chains.push(`[lb_in]${letterboxFilter},fps=30,format=yuv420p[lb_out]`);
  }
  if (hasSplit) {
    chains.push(
      `[sp_top_in]${buildSplitHalfFilter(topFocusExpr, topPaneZoom, topPaneOffsetY)}[sp_top]`,
      `[sp_bot_in]${buildSplitHalfFilter(bottomFocusExpr, bottomPaneZoom, bottomPaneOffsetY)}[sp_bot]`,
      `[sp_top][sp_bot]vstack=inputs=2,${splitPostStack},fps=30,format=yuv420p[split_out]`
    );
  }

  const candidates: { stream: string; mode: FramingMode; active: boolean }[] = [
    { stream: '[crop_out]', mode: 'crop', active: hasCrop },
    { stream: '[blur_out]', mode: 'blur-fit', active: hasBlur },
    { stream: '[lb_out]', mode: 'letterbox', active: hasLetterbox },
    { stream: '[split_out]', mode: 'split', active: hasSplit },
  ];
  const activeLayers = candidates.filter((c) => c.active);
  let currentStream = activeLayers[0].stream;
  const overlays = activeLayers.slice(1);

  overlays.forEach((layer, idx) => {
    const enableExpr = buildModeEnableExpr(relativeSegments, layer.mode);
    const outLabel = idx === overlays.length - 1 ? '[base_v]' : `[mix_${idx + 1}]`;
    chains.push(
      `${currentStream}${layer.stream}overlay=0:0:enable='${enableExpr}':shortest=0${outLabel}`
    );
    currentStream = outLabel;
  });

  return { chains, outLabel: '[base_v]' };
}

export interface TimedOverlaySpec {
  path: string;
  startSec: number;
  endSec: number;
  fitMode: 'crop' | 'blur-fit' | 'letterbox';
  muteMainAudio: boolean;
  duckMainAudio?: boolean;
}

export interface SinglePassClipOptions {
  inputName: string;
  outputName: string;
  startSeconds: number;
  durationSeconds: number;
  settings: ExportSettings;
  targetW: number;
  targetH: number;
  skipFraming?: boolean; // true when inputName is already normalized to targetW×targetH
  timedImages?: TimedOverlaySpec[];
  extraMuteIntervals?: string[]; // e.g. ['between(t,1.000,3.000)']
  extraDuckIntervals?: string[];
  captionConcatPath?: string | null; // ffconcat version 1.0 transparent PNG timeline (emoji/fallback only)
  captionOverlayY?: number; // vertical offset when captionConcatPath uses a cropped horizontal band
  captionAssPath?: string | null; // ASS subtitle script rendered natively via libass (fast path)
  captionFontsDir?: string | null; // MEMFS directory containing bundled TTF fonts for libass
}

function escapeAssFilterPath(filePath: string): string {
  return filePath
    .replace(/\\/g, '\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'");
}

/**
 * Builds a single-pass FFmpeg command that combines framing, timed image cutaways,
 * fast libass ASS subtitles (or cropped-band transparent PNG concat fallback),
 * mute/duck audio filtering, CFR 30fps, GOP keyframes (-g 60), yuv420p, +faststart,
 * and async audio resampling into ONE encode.
 */
export function buildSinglePassClipArgs(opts: SinglePassClipOptions): string[] {
  const {
    inputName,
    outputName,
    startSeconds,
    durationSeconds,
    settings,
    targetW,
    targetH,
    skipFraming = false,
    timedImages = [],
    extraMuteIntervals = [],
    extraDuckIntervals = [],
    captionConcatPath = null,
    captionOverlayY = 0,
    captionAssPath = null,
    captionFontsDir = null,
  } = opts;

  const w = Math.max(2, Math.floor(targetW / 2) * 2);
  const h = Math.max(2, Math.floor(targetH / 2) * 2);
  const startArg = Math.max(0, startSeconds).toFixed(3);
  const durArg = Math.max(0.1, durationSeconds).toFixed(3);

  const inputArgs: string[] = [];
  if (startSeconds > 0.001) {
    inputArgs.push('-ss', startArg, '-i', inputName);
  } else {
    inputArgs.push('-i', inputName);
  }

  let nextInputIdx = 1;
  const imgInputIndices: number[] = [];
  for (const img of timedImages) {
    imgInputIndices.push(nextInputIdx++);
    inputArgs.push('-i', img.path);
  }

  let captionInputIdx: number | null = null;
  if (!captionAssPath && captionConcatPath) {
    captionInputIdx = nextInputIdx++;
    inputArgs.push('-f', 'concat', '-safe', '0', '-i', captionConcatPath);
  }

  const filterChains: string[] = [];
  let currentV = '[0:v]';

  if (skipFraming) {
    filterChains.push(`[0:v]fps=30,format=yuv420p[base_v]`);
    currentV = '[base_v]';
  } else {
    const framing = buildFramingChains(
      '[0:v]',
      startSeconds,
      durationSeconds,
      settings,
      w,
      h
    );
    filterChains.push(...framing.chains);
    currentV = framing.outLabel;
  }

  const muteIntervals = [...extraMuteIntervals];
  const duckIntervals = [...extraDuckIntervals];

  // Composite timed image cutaways directly inside the same filter graph
  timedImages.forEach((img, idx) => {
    const inIdx = imgInputIndices[idx];
    const scaledLabel = `[img_sc_${idx}]`;
    const outLabel = `[ov_img_${idx}]`;
    const s = Math.max(0, img.startSec).toFixed(3);
    const e = Math.max(img.startSec + 0.1, img.endSec).toFixed(3);

    if (img.fitMode === 'crop') {
      filterChains.push(
        `[${inIdx}:v]scale=${w}:${h}:force_original_aspect_ratio=increase:flags=fast_bilinear,crop=${w}:${h},setsar=1,format=rgba${scaledLabel}`
      );
    } else {
      filterChains.push(
        `[${inIdx}:v]scale=${w}:${h}:force_original_aspect_ratio=decrease:flags=fast_bilinear,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,format=rgba${scaledLabel}`
      );
    }
    filterChains.push(
      `${currentV}${scaledLabel}overlay=0:0:enable='between(t,${s},${e})':shortest=0${outLabel}`
    );
    currentV = outLabel;

    if (img.muteMainAudio) {
      muteIntervals.push(`between(t,${s},${e})`);
    } else if (img.duckMainAudio) {
      duckIntervals.push(`between(t,${s},${e})`);
    }
  });

  // Lock video PTS to 30fps zero-based timeline BEFORE burning ASS subtitles or overlays
  if (captionAssPath) {
    const fontsPart = captionFontsDir
      ? `:fontsdir='${escapeAssFilterPath(captionFontsDir)}'`
      : '';
    filterChains.push(
      `${currentV}fps=30,setpts=PTS-STARTPTS,ass='${escapeAssFilterPath(captionAssPath)}'${fontsPart},setsar=1,format=yuv420p[vout]`
    );
    currentV = '[vout]';
  } else if (captionInputIdx !== null) {
    const overlayY = Math.max(0, Math.min(h - 2, Math.round(captionOverlayY)));
    filterChains.push(
      `[${captionInputIdx}:v]fps=30,setpts=PTS-STARTPTS,format=rgba[cap_stream]`,
      `${currentV}fps=30,setpts=PTS-STARTPTS[cap_base]`,
      `[cap_base][cap_stream]overlay=0:${overlayY}:shortest=0:eof_action=pass:repeatlast=0,setsar=1,fps=30,setpts=PTS-STARTPTS,format=yuv420p[vout]`
    );
    currentV = '[vout]';
  } else {
    filterChains.push(`${currentV}setsar=1,fps=30,setpts=PTS-STARTPTS,format=yuv420p[vout]`);
    currentV = '[vout]';
  }

  const audioFilterParts: string[] = [];
  if (muteIntervals.length > 0) {
    audioFilterParts.push(`volume=enable='${muteIntervals.join('+')}':volume=0`);
  }
  if (duckIntervals.length > 0) {
    audioFilterParts.push(`volume=enable='${duckIntervals.join('+')}':volume=0.22`);
  }
  audioFilterParts.push('asetpts=PTS-STARTPTS', 'aresample=async=1:first_pts=0');

  const containerFlags =
    settings.format === 'mp4' || settings.format === 'mov' ? ['-movflags', '+faststart'] : [];

  const codecArgs = buildSmoothVideoArgs(settings.quality, settings.format);
  const audioArgs =
    settings.format === 'webm'
      ? ['-af', audioFilterParts.join(',')]
      : [
          '-af',
          audioFilterParts.join(','),
          '-ac',
          '2',
          '-ar',
          '48000',
          '-c:a',
          'aac',
          '-b:a',
          '128k',
        ];

  return [
    ...inputArgs,
    '-t',
    durArg,
    '-filter_complex',
    filterChains.join(';'),
    '-map',
    currentV,
    '-map',
    '0:a?',
    ...codecArgs,
    ...audioArgs,
    ...containerFlags,
    outputName,
  ];
}

export function buildFfmpegArgs(
  inputName: string,
  outputName: string,
  startSeconds: number,
  durationSeconds: number,
  settings: ExportSettings
): string[] {
  const dims = resolveCanvasDimensions(settings, 1280, 720);
  return buildSinglePassClipArgs({
    inputName,
    outputName,
    startSeconds,
    durationSeconds,
    settings,
    targetW: dims.width,
    targetH: dims.height,
  });
}

export function canUseFastStreamCopy(
  settings: ExportSettings,
  hasBurnedCaptions = false,
  hasInsertions = false
): boolean {
  if (hasBurnedCaptions || hasInsertions) return false;
  if (settings.aspectRatio !== 'original') return false;
  if (settings.resolution !== 'original') return false;
  if (
    settings.stripSourceBars &&
    settings.sourceCropRect &&
    (settings.sourceCropRect.width < settings.sourceCropRect.srcWidth ||
      settings.sourceCropRect.height < settings.sourceCropRect.srcHeight)
  ) {
    return false;
  }
  return settings.format === 'mp4' || settings.format === 'mov' || settings.format === 'mkv';
}

export function buildFastCopyArgs(
  inputName: string,
  outputName: string,
  startSeconds: number,
  durationSeconds: number,
  format: ExportFormat
): string[] {
  const startArg = Math.max(0, startSeconds).toFixed(3);
  const durationArg = Math.max(0.1, durationSeconds).toFixed(3);
  const containerFlags =
    format === 'mp4' || format === 'mov' ? ['-movflags', '+faststart'] : [];

  return [
    '-ss',
    startArg,
    '-i',
    inputName,
    '-t',
    durationArg,
    '-c',
    'copy',
    '-avoid_negative_ts',
    'make_zero',
    ...containerFlags,
    outputName,
  ];
}

export function resolveCanvasDimensions(
  settings: ExportSettings,
  sourceWidth = 1280,
  sourceHeight = 720
): { width: number; height: number } {
  const explicit = getTargetDimensions(settings.aspectRatio, settings.resolution);
  if (explicit) return explicit;

  const makeEven = (n: number) => Math.max(2, Math.floor(n / 2) * 2);
  const maxHeightMap: Record<Exclude<ExportResolution, 'original'>, number> = {
    '1080p': 1080,
    '720p': 720,
    '480p': 480,
    '360p': 360,
  };

  if (settings.resolution === 'original') {
    return { width: makeEven(sourceWidth || 1280), height: makeEven(sourceHeight || 720) };
  }

  const maxH = maxHeightMap[settings.resolution];
  const ratio = sourceHeight > 0 ? sourceWidth / sourceHeight : 16 / 9;
  const h = makeEven(Math.min(sourceHeight || maxH, maxH));
  const w = makeEven(h * ratio);
  return { width: w, height: h };
}

/**
 * Builds FFmpeg args to normalize a single video segment to a uniform container/codec
 * (target canvas W×H, setsar=1, CFR 30fps, -g 60, yuv420p, async 48kHz stereo AAC) so
 * cached segments concatenate cleanly via `-c copy` without timestamp drift.
 */
export function buildNormalizedVideoArgs(
  inputPath: string,
  outputPath: string,
  startSeconds: number,
  durationSeconds: number,
  targetW: number,
  targetH: number,
  mode: FramingMode,
  focusX: number,
  topFocusX: number,
  bottomFocusX: number,
  stripCropRect: { x: number; y: number; width: number; height: number; srcWidth: number; srcHeight: number } | null,
  includeSilentAudioFallback = false,
  offsetY = 0
): string[] {
  const startArg = Math.max(0, startSeconds).toFixed(3);
  const durArg = Math.max(0.1, durationSeconds).toFixed(3);
  const w = Math.max(2, Math.floor(targetW / 2) * 2);
  const h = Math.max(2, Math.floor(targetH / 2) * 2);
  const halfH = Math.max(2, Math.floor(h / 4) * 2);
  const blurW = Math.max(64, Math.floor(w / 8) * 2);
  const blurH = Math.max(64, Math.floor(h / 8) * 2);
  const focusRatio = Math.min(1, Math.max(0, focusX / 100)).toFixed(4);
  const topRatio = Math.min(1, Math.max(0, topFocusX / 100)).toFixed(4);
  const botRatio = Math.min(1, Math.max(0, bottomFocusX / 100)).toFixed(4);
  const offsetNorm = (clampOffsetY(offsetY) / 100).toFixed(4);
  const padYExpr = `max(0,min(oh-ih,((oh-ih)/2)*(1+(${offsetNorm}))))`;
  const overlayYExpr = `max(0,min(H-h,((H-h)/2)*(1+(${offsetNorm}))))`;

  const preCrop =
    stripCropRect &&
    (stripCropRect.width < stripCropRect.srcWidth || stripCropRect.height < stripCropRect.srcHeight)
      ? `crop=${stripCropRect.width}:${stripCropRect.height}:${stripCropRect.x}:${stripCropRect.y}`
      : null;

  const inputArgs = includeSilentAudioFallback
    ? ['-ss', startArg, '-i', inputPath, '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', durArg]
    : ['-ss', startArg, '-i', inputPath, '-t', durArg];

  const srcPrefix = preCrop ? `[0:v]${preCrop}[src_a];[src_a]` : '[0:v]';
  let videoFilterArgs: string[];

  if (mode === 'letterbox') {
    const vf = `${preCrop ? `${preCrop},` : ''}scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=fast_bilinear,setsar=1,pad=${w}:${h}:(ow-iw)/2:'${padYExpr}':black,setsar=1,fps=30,format=yuv420p`;
    videoFilterArgs = ['-vf', vf, '-map', '0:v:0'];
  } else if (mode === 'blur-fit') {
    const fc = [
      `${srcPrefix}split=2[bg][fg]`,
      `[bg]scale=${blurW}:${blurH}:force_original_aspect_ratio=increase:flags=fast_bilinear,crop=${blurW}:${blurH},boxblur=4:1,scale=${w}:${h}:flags=fast_bilinear,setsar=1[bgb]`,
      `[fg]scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=fast_bilinear,setsar=1[fgs]`,
      `[bgb][fgs]overlay=(W-w)/2:'${overlayYExpr}':shortest=0,setsar=1,fps=30,format=yuv420p[vout]`,
    ].join(';');
    videoFilterArgs = ['-filter_complex', fc, '-map', '[vout]'];
  } else if (mode === 'split') {
    const buildHalf = (ratio: string) =>
      `crop=w='trunc(min(iw,ih*${w}/${halfH})/2)*2':h='trunc(min(ih,iw*${halfH}/${w})/2)*2':x='trunc(min(iw-ow,max(0,iw*${ratio}-ow/2))/2)*2':y='trunc((ih-oh)/4)*2',scale=${w}:${halfH}:flags=fast_bilinear,setsar=1`;
    const post = halfH * 2 === h ? 'setsar=1' : `scale=${w}:${h}:flags=fast_bilinear,setsar=1`;
    const fc = [
      `${srcPrefix}split=2[st][sb]`,
      `[st]${buildHalf(topRatio)}[sto]`,
      `[sb]${buildHalf(botRatio)}[sbo]`,
      `[sto][sbo]vstack=inputs=2,${post},fps=30,format=yuv420p[vout]`,
    ].join(';');
    videoFilterArgs = ['-filter_complex', fc, '-map', '[vout]'];
  } else {
    const vf = `${preCrop ? `${preCrop},` : ''}crop=w='trunc(min(iw,ih*${w}/${h})/2)*2':h='trunc(min(ih,iw*${h}/${w})/2)*2':x='trunc(min(iw-ow,max(0,iw*${focusRatio}-ow/2))/2)*2':y='trunc((ih-oh)/4)*2',scale=${w}:${h}:flags=fast_bilinear,setsar=1,fps=30,format=yuv420p`;
    videoFilterArgs = ['-vf', vf, '-map', '0:v:0'];
  }

  const audioMap = includeSilentAudioFallback ? ['-map', '1:a:0', '-shortest'] : ['-map', '0:a:0'];

  return [
    ...inputArgs,
    ...videoFilterArgs,
    ...audioMap,
    ...buildSmoothVideoArgs('medium', 'mp4'),
    ...SMOOTH_AUDIO_ARGS,
    '-avoid_negative_ts',
    'make_zero',
    '-movflags',
    '+faststart',
    outputPath,
  ];
}

/**
 * Builds FFmpeg args to convert a still image cutaway into a normalized video segment
 * matching target canvas W×H, setsar=1, CFR 30fps, -g 60, yuv420p, and silent 48kHz stereo AAC.
 */
export function buildNormalizedImageArgs(
  imagePath: string,
  outputPath: string,
  durationSeconds: number,
  targetW: number,
  targetH: number,
  fitMode: 'crop' | 'blur-fit' | 'letterbox'
): string[] {
  const durArg = Math.max(0.5, durationSeconds).toFixed(3);
  const w = Math.max(2, Math.floor(targetW / 2) * 2);
  const h = Math.max(2, Math.floor(targetH / 2) * 2);
  const blurW = Math.max(64, Math.floor(w / 8) * 2);
  const blurH = Math.max(64, Math.floor(h / 8) * 2);

  let videoFilterArgs: string[];
  if (fitMode === 'letterbox') {
    videoFilterArgs = [
      '-vf',
      `scale=${w}:${h}:force_original_aspect_ratio=decrease:flags=fast_bilinear,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=30,format=yuv420p`,
      '-map',
      '0:v:0',
    ];
  } else if (fitMode === 'blur-fit') {
    const fc = [
      `[0:v]split=2[bg][fg]`,
      `[bg]scale=${blurW}:${blurH}:force_original_aspect_ratio=increase:flags=fast_bilinear,crop=${blurW}:${blurH},boxblur=4:1,scale=${w}:${h}:flags=fast_bilinear,setsar=1[bgb]`,
      `[fg]scale=${w}:${h}:force_original_aspect_ratio=decrease:flags=fast_bilinear,setsar=1[fgs]`,
      `[bgb][fgs]overlay=(W-w)/2:(H-h)/2:shortest=0,fps=30,format=yuv420p[vout]`,
    ].join(';');
    videoFilterArgs = ['-filter_complex', fc, '-map', '[vout]'];
  } else {
    videoFilterArgs = [
      '-vf',
      `scale=${w}:${h}:force_original_aspect_ratio=increase:flags=fast_bilinear,crop=${w}:${h},setsar=1,fps=30,format=yuv420p`,
      '-map',
      '0:v:0',
    ];
  }

  return [
    '-loop',
    '1',
    '-framerate',
    '30',
    '-t',
    durArg,
    '-i',
    imagePath,
    '-f',
    'lavfi',
    '-t',
    durArg,
    '-i',
    'anullsrc=r=48000:cl=stereo',
    ...videoFilterArgs,
    '-map',
    '1:a:0',
    '-shortest',
    ...buildSmoothVideoArgs('medium', 'mp4'),
    ...SMOOTH_AUDIO_ARGS,
    '-avoid_negative_ts',
    'make_zero',
    '-movflags',
    '+faststart',
    outputPath,
  ];
}
