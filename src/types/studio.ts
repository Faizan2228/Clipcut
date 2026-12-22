import type { ExportSettings, FramingMode } from '../utils/exportPresets';

export type VideoSlotId = 'slot-1' | 'slot-2' | 'slot-3';

export interface VideoSlotState {
  id: VideoSlotId;
  label: string;
  file: File | null;
  url: string | null;
  duration: number;
  width: number;
  height: number;
  origin: 'file' | 'url' | null;
}

export type AutoClipDurationPreset = 10 | 20 | 30 | 45 | 60 | 90;

export const AUTO_CLIP_DURATION_PRESETS: AutoClipDurationPreset[] = [10, 20, 30, 45, 60, 90];

export function isLongDurationPreset(preset: AutoClipDurationPreset): boolean {
  return preset >= 60;
}

export type CaptionPresetId =
  | 'clean-box'
  | 'minimal-outline'
  | 'podcast-subtitle'
  | 'highlight-word'
  | 'lower-third'
  | 'karaoke';

export type CaptionDisplayMode = 'line' | 'chunked' | 'word-pop';

export type CaptionCaseMode = 'sentence' | 'title' | 'upper';

export type CaptionYPosition = 'top' | 'center' | 'below-video' | 'bottom';

export type CaptionFontSizePreset = 'sm' | 'md' | 'lg' | 'xl';

export type CaptionFontFamily = 'inter' | 'poppins' | 'georgia' | 'mono';

export interface CaptionStyleSettings {
  preset: CaptionPresetId;
  displayMode: CaptionDisplayMode;
  fontSizePreset: CaptionFontSizePreset;
  fontSizeScale: number; // 0.65 to 1.45
  fontFamily?: CaptionFontFamily;
  textCase: CaptionCaseMode;
  yPosition: CaptionYPosition;
  pillBackdrop?: boolean;
  speakerColorCoding?: boolean;
  wordEmphasis?: boolean;
}

export const SPEAKER_ACCENT_HEX = ['#38bdf8', '#4ade80', '#fbbf24', '#c084fc'] as const;

export const DEFAULT_CAPTION_STYLE: CaptionStyleSettings = {
  preset: 'podcast-subtitle',
  displayMode: 'chunked',
  fontSizePreset: 'md',
  fontSizeScale: 1,
  fontFamily: 'inter',
  textCase: 'sentence',
  yPosition: 'below-video',
  pillBackdrop: false,
  speakerColorCoding: false,
  wordEmphasis: false,
};

export interface CaptionWord {
  word: string;
  startSec: number;
  endSec: number;
}

export interface CaptionLine {
  id: string;
  startSec: number;
  endSec: number;
  text: string;
  position: CaptionYPosition;
  speakerId?: number;
  speakerLabel?: string;
  words?: CaptionWord[];
}

export interface RecentCaptionEntry {
  id: string;
  text: string;
  usedAt: number;
}

export interface SequenceVideoItem {
  id: string;
  kind: 'video';
  slotId: VideoSlotId;
  label: string;
  startSec: number;
  endSec: number;
  focusX: number;
  topFocusX?: number;
  bottomFocusX?: number;
  offsetY?: number;
  mode: FramingMode;
  duckAudio?: boolean;
  muteMainAudio?: boolean; // default true for cutaways
  insertAtSec?: number | null; // optional start offset inside main clip (0..clipDuration)
  showCaptionsDuring?: boolean; // default false: pause/suppress main captions during cutaway
  file?: File; // standalone video uploaded inside the post-generation Clip Editor
  sourceUrl?: string; // preview URL for standalone inserted clip
  sourceDuration?: number;
}

export interface SequenceImageItem {
  id: string;
  kind: 'image';
  label: string;
  file: File;
  imageUrl: string;
  durationSec: number; // default 2s, adjustable
  fitMode: 'crop' | 'blur-fit' | 'letterbox';
  duckAudio?: boolean; // legacy flag
  muteMainAudio?: boolean; // legacy flag
  insertAtSec?: number | null; // optional start offset inside main clip (0..clipDuration)
  insertAtOffsetSec?: number | null; // legacy alias
  showCaptionsDuring?: boolean; // default false: pause/suppress main captions during image cutaway
}

export type SequenceItem = SequenceVideoItem | SequenceImageItem;

export interface MergedSequenceSpec {
  items: SequenceItem[];
  duckUnderlyingAudio: boolean;
  captions: CaptionLine[];
  burnCaptions: boolean;
  captionStyle?: CaptionStyleSettings;
  settingsSnapshot: ExportSettings;
}

export type ClipInsertionPosition = 'before' | 'after';

export interface GeneratedClip {
  id: string;
  title: string;
  reason?: string;
  startSec: number;
  endSec: number;
  settings: ExportSettings;
  captions: CaptionLine[];
  burnCaptions: boolean;
  captionsAreAssembled?: boolean; // true for merged clips whose captions are already on assembled timeline
  captionStyle?: CaptionStyleSettings;
  insertions: SequenceItem[];
  insertionPlacement: ClipInsertionPosition;
  duckUnderlyingAudio: boolean;
  source: 'ai' | 'local' | 'manual' | 'batch' | 'merged';
  createdAt: number;
  updatedAt?: number;
  renderRevision?: number;
  renderedRevision?: number;
  renderedSignature?: string;
  isDirty?: boolean;
  trimIntroSec?: number;
  captionsOffsetAppliedSec?: number;
  renderEngine?: 'local' | 'worker';
  encoderUsed?: string;
  brandKitId?: string;
  outputUrl?: string;
  previewUrl?: string;
  hasStyleOverride?: boolean;
  exportResult?: {
    url: string;
    filename: string;
    size: number;
    duration: number;
    format: 'mp4' | 'webm' | 'mov' | 'mkv';
    renderRevision?: number;
    renderEngine?: 'local' | 'worker';
    encoderUsed?: string;
  };
}

/**
 * Returns a human-readable provenance badge labeling every clip clearly as
 * Draft / Local vs. Worker rev-<n> (or stale when edits exceed the last render).
 */
export function getClipOriginBadge(clip: GeneratedClip): {
  label: string;
  detail: string;
  tone: 'worker' | 'local' | 'draft' | 'stale';
} {
  const current = isClipRenderCurrent(clip);
  const hasExport = Boolean(clip.outputUrl ?? clip.exportResult?.url);
  if (!hasExport) {
    return {
      label: 'Draft',
      detail: 'Not exported yet',
      tone: 'draft',
    };
  }
  if (!current) {
    const rev = clip.renderRevision ?? 1;
    return {
      label: 'Edits saved — Re-export to update',
      detail: `Revision ${rev} waiting to render`,
      tone: 'stale',
    };
  }
  const rev = clip.renderedRevision ?? clip.exportResult?.renderRevision ?? clip.renderRevision ?? 1;
  const engine = clip.exportResult?.renderEngine ?? clip.renderEngine ?? 'local';
  if (engine === 'worker') {
    return {
      label: 'Ready · Cloud',
      detail: `Cloud export rev-${rev}`,
      tone: 'worker',
    };
  }
  return {
    label: 'Ready',
    detail: `Browser export rev-${rev}`,
    tone: 'local',
  };
}

/**
 * Returns true only when the clip has an exported output matching BOTH its
 * latest renderRevision and current edit signature (never stale -c copy/prior revs).
 */
export function isClipRenderCurrent(clip: GeneratedClip): boolean {
  const url = clip.outputUrl ?? clip.exportResult?.url;
  if (!url) return false;
  if (clip.isDirty === true) return false;
  if (typeof clip.renderRevision === 'number') {
    if (typeof clip.renderedRevision === 'number') {
      if (clip.renderedRevision !== clip.renderRevision) return false;
    } else if (clip.renderRevision > 1) {
      return false;
    }
  }
  if (
    clip.renderedSignature &&
    clip.renderedSignature !== computeClipRenderSignature(clip)
  ) {
    return false;
  }
  return true;
}

/**
 * Appends a ?rev= cache-buster to HTTP(S) URLs so browsers never replay a stale
 * cached MP4 for a new renderRevision while leaving blob:/data: URLs untouched.
 */
export function appendRevisionCacheBuster(
  url: string | null | undefined,
  renderRevision: number | undefined
): string | null {
  if (!url) return null;
  if (!renderRevision || renderRevision < 1) return url;
  if (!/^https?:\/\//i.test(url)) return url;
  try {
    const parsed = new URL(url);
    // Do not mutate presigned S3/R2 URLs (changing query params invalidates SigV4 signatures).
    if (
      parsed.searchParams.has('X-Amz-Signature') ||
      parsed.searchParams.has('x-amz-signature') ||
      parsed.searchParams.has('Signature')
    ) {
      return url;
    }
    parsed.searchParams.set('rev', String(renderRevision));
    return parsed.toString();
  } catch {
    return url;
  }
}

/**
 * Computes a deterministic signature of all visual/audio edit fields on a clip
 * so Reels Feed can tell whether exportResult/outputUrl reflects the latest edits
 * or is a stale initial quick-cut output.
 */
export function computeClipRenderSignature(clip: GeneratedClip): string {
  const s = clip.settings;
  const segSig = (s.framingSegments ?? [])
    .map(
      (seg) =>
        `${seg.startSec.toFixed(2)}-${seg.endSec.toFixed(2)}:${seg.mode}:${Math.round(seg.focusX)}:${Math.round(seg.topFocusX ?? 25)}:${Math.round(seg.bottomFocusX ?? 75)}:${Math.round(seg.offsetY ?? 0)}:${Math.round(seg.topOffsetY ?? 0)}:${Math.round(seg.bottomOffsetY ?? 0)}:z${(seg.zoom ?? 1).toFixed(2)}:tz${(seg.topZoom ?? 1).toFixed(2)}:bz${(seg.bottomZoom ?? 1).toFixed(2)}:p${seg.punchInZoom ? 1 : 0}:d${seg.splitDivider === false ? 0 : 1}:g${seg.splitGapPx ?? 0}:v${seg.cinemaVignette ? 1 : 0}:sc${seg.detectedSpeakerCount ?? ''}:sf${seg.splitForced ? 1 : 0}:cut${seg.isSceneCut ? 1 : 0}`
    )
    .join('|');
  const capSig = clip.burnCaptions
    ? clip.captions
        .filter((c) => c.text.trim().length > 0)
        .map((c) => `${c.startSec.toFixed(2)}-${c.endSec.toFixed(2)}:${c.position}:s${c.speakerId ?? ''}:${c.text.trim()}`)
        .join('|')
    : 'off';
  const style = clip.captionStyle ?? DEFAULT_CAPTION_STYLE;
  const styleSig = `${style.preset}:${style.displayMode}:${style.fontSizeScale}:${style.fontFamily ?? 'inter'}:${style.textCase}:${style.yPosition}:p${style.pillBackdrop ? 1 : 0}:sc${style.speakerColorCoding ? 1 : 0}:we${style.wordEmphasis ? 1 : 0}`;
  const insSig = clip.insertions
    .map((it) =>
      it.kind === 'image'
        ? `i:${it.id}:${it.durationSec.toFixed(2)}:${it.insertAtSec ?? it.insertAtOffsetSec ?? 'u'}:${it.fitMode}:${it.showCaptionsDuring ? 1 : 0}`
        : `v:${it.id}:${it.startSec.toFixed(2)}-${it.endSec.toFixed(2)}:${it.insertAtSec ?? 'u'}:${it.mode}:${it.showCaptionsDuring ? 1 : 0}`
    )
    .join('|');
  return [
    clip.startSec.toFixed(2),
    clip.endSec.toFixed(2),
    s.aspectRatio,
    s.framingMode,
    Math.round(s.focusX),
    Math.round(s.topFocusX ?? 25),
    Math.round(s.bottomFocusX ?? 75),
    Math.round(s.offsetY ?? 0),
    s.cueTransitionMode ?? 'step',
    s.speakerHoldSec ?? 1.8,
    s.lowConfidenceFallback ?? 'hold',
    s.punchInZoom ? 1 : 0,
    s.beatSyncPunchIn ? 1 : 0,
    s.cinemaVignette ? 1 : 0,
    s.splitGapPx ?? 0,
    s.detectedSpeakerCount ?? '',
    s.splitForced ? 1 : 0,
    s.safeZonePreset ?? 'off',
    s.stripSourceBars ? 1 : 0,
    s.lutPreset ?? 'none',
    s.loudnessNormalize ? 1 : 0,
    s.encoderPreference ?? 'auto',
    (clip.trimIntroSec ?? 0).toFixed(2),
    segSig,
    clip.burnCaptions ? 1 : 0,
    styleSig,
    capSig,
    clip.insertionPlacement,
    insSig,
  ].join(';;');
}
