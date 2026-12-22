import type {
  CaptionCaseMode,
  CaptionDisplayMode,
  CaptionFontFamily,
  CaptionFontSizePreset,
  CaptionPresetId,
  CaptionWord,
  CaptionYPosition,
} from './studio';
import type {
  AspectRatioOption,
  CueTransitionMode,
  ExportFormat,
  ExportQuality,
  ExportResolution,
  FramingMode,
  SafeZonePlatform,
} from '../utils/exportPresets';
import type { SourceCropBounds } from '../utils/letterboxDetect';

export type PrivacyMode = 'local-only' | 'ephemeral-cloud' | 'local-helper';

export type ManifestSegmentKind = 'main' | 'image_cutaway' | 'video_cutaway';

export type ManifestAudioMode = 'original' | 'cutaway' | 'silence';

export interface ManifestSegment {
  kind: ManifestSegmentKind;
  startSec: number;
  endSec: number;
  durationSec: number;
  audioMode: ManifestAudioMode;
  assetKey?: string;
  label?: string;
  framingMode?: FramingMode;
  focusX?: number;
  topFocusX?: number;
  bottomFocusX?: number;
  offsetY?: number;
}

export type ShotContentType =
  | 'talking_head'
  | 'two_person'
  | 'slides_or_chart'
  | 'no_face_broll'
  | 'glitch_intro';

export type LutPresetId = 'none' | 'warm-cinema' | 'cool-studio' | 'crisp-podcast' | 'high-contrast';

export type EncoderPreference = 'auto' | 'nvenc' | 'libx264';

export interface ManifestCaption {
  startSec: number;
  endSec: number;
  text: string;
  position?: CaptionYPosition;
  speakerId?: number;
  speakerLabel?: string;
  words?: CaptionWord[];
}

export interface ManifestCaptionStyle {
  preset: CaptionPresetId;
  displayMode: CaptionDisplayMode;
  fontSizePreset: CaptionFontSizePreset;
  fontSizeScale: number;
  fontFamily: CaptionFontFamily;
  textCase: CaptionCaseMode;
  yPosition: CaptionYPosition;
  pillBackdrop?: boolean;
  speakerColorCoding?: boolean;
  wordEmphasis?: boolean;
}

export interface ManifestFramingKeyframe {
  startSec: number;
  endSec: number;
  mode: FramingMode;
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
  confidence?: number;
  detectedSpeakerCount?: number;
  splitForced?: boolean;
  isSceneCut?: boolean;
  shotType?: ShotContentType;
}

export interface ManifestFraming {
  mode: FramingMode;
  offsetY: number;
  topOffsetY?: number;
  bottomOffsetY?: number;
  zoom?: number;
  topZoom?: number;
  bottomZoom?: number;
  punchInZoom?: boolean;
  beatSyncPunchIn?: boolean;
  splitDivider?: boolean;
  splitGapPx?: number;
  cinemaVignette?: boolean;
  headroomPct?: number;
  detectedSpeakerCount?: number;
  splitForced?: boolean;
  easingMode?: CueTransitionMode;
  speakerHoldSec?: number;
  lowConfidenceFallback?: 'hold' | 'blur-fit';
  safeZone: SafeZonePlatform;
  aspectRatio: AspectRatioOption;
  resolution: ExportResolution;
  quality: ExportQuality;
  format: ExportFormat;
  focusX: number;
  topFocusX: number;
  bottomFocusX: number;
  stripSourceBars: boolean;
  sourceCropRect: SourceCropBounds | null;
  loudnessNormalize?: boolean;
  lutPreset?: LutPresetId;
  encoderPreference?: EncoderPreference;
  keyframes?: ManifestFramingKeyframe[];
}

export type ShotPlanLayout = 'solo_track' | 'two_up' | 'blur_fit' | 'screen_plus_face';

export interface ShotPlanEntry {
  id: string;
  startSec: number;
  endSec: number;
  layout: ShotPlanLayout;
  shotType?: ShotContentType;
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
  isSceneCut?: boolean;
  isManualOverride?: boolean;
  confidence?: number;
  detectedSpeakerCount?: number;
}

export interface ShotPlan {
  version: 1;
  clipId: string;
  renderRevision: number;
  keepOverride: boolean;
  easingMode: CueTransitionMode;
  speakerHoldSec: number;
  lowConfidenceFallback: 'hold' | 'blur-fit';
  shots: ShotPlanEntry[];
}

/**
 * Shared contract consumed identically by local ffmpeg.wasm exports,
 * Ephemeral Cloud jobs, and the optional Local Helper daemon.
 */
export interface ClipManifest {
  version: 1;
  clipId: string;
  title: string;
  fps: 30;
  audioHz: 48000;
  totalDurationSec: number;
  burnCaptions: boolean;
  segments: ManifestSegment[];
  captions: ManifestCaption[];
  captionStyle?: ManifestCaptionStyle;
  framing: ManifestFraming;
  shotPlan?: ShotPlan;
  audioCacheKey?: string;
  brandKitId?: string;
}
